// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-engine: the ONE file that imports matrix-js-sdk (Apache-2.0; it brings the Rust crypto as wasm). It is reached only
 * through `await import('./matrix_engine')` (matrix_engine_host.ts), so the SDK and the wasm are a lazy chunk fetched after a
 * signed-in person opens Chat with "read here" on. Keys at rest: the crypto IndexedDB store (encrypted with a random key that a
 * non-extractable WebCrypto key wraps) and nothing else; the sync data is in memory. The recovery key is held for one call (H5).
 */
import { ClientEvent, MatrixEventEvent, MemoryStore, RoomEvent, createClient, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk'
import { decodeRecoveryKey } from 'matrix-js-sdk/lib/crypto-api/recovery-key'
import { logger } from 'matrix-js-sdk/lib/logger'
import { bridgeNetwork, mapEvent, normalizeRecoveryKey, type RawEvent } from './matrix_engine_map'
import { CRYPTO_PREFIX, KEYS_DB } from './matrix_engine_names'
import type { EngineModule, EngineMsg, EngineRoom, EngineSession, MatrixEngine, VerifyResult, VerifyState } from './matrix_engine_types'

const CHANGE_MS = 250
const FIRST_SYNC_MS = 45_000
const PAGE = 30
const BRIDGE_EVENTS = ['m.bridge', 'uk.half-shot.bridge']

/** Element's "pickle key" pattern: 32 random bytes encrypt the crypto store; a non-extractable AES-GCM key (never readable by script) wraps them, both in IndexedDB. */
async function storageKey(): Promise<Uint8Array> {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open(KEYS_DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore('k')
    r.onsuccess = () => ok(r.result)
    r.onerror = () => no(r.error)
  })
  const store = (mode: IDBTransactionMode): IDBObjectStore => db.transaction('k', mode).objectStore('k')
  const get = <T>(k: string): Promise<T | undefined> => new Promise((ok, no) => { const r = store('readonly').get(k); r.onsuccess = () => ok(r.result as T | undefined); r.onerror = () => no(r.error) })
  try {
    const wrap = await get<CryptoKey>('wrap')
    const blob = await get<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>('sk')
    if (wrap && blob) return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.iv }, wrap, blob.data))
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, fresh, raw)
    await new Promise<void>((ok, no) => {
      const tx = db.transaction('k', 'readwrite')
      tx.objectStore('k').put(fresh, 'wrap'); tx.objectStore('k').put({ iv, data }, 'sk')
      tx.oncomplete = () => ok(); tx.onerror = () => no(tx.error)
    })
    return raw
  } finally { db.close() }
}

const isNetwork = (e: unknown): boolean => {
  const x = e as { name?: string; httpStatus?: number } | null
  return x?.name === 'ConnectionError' || (e instanceof TypeError && /fetch|network/i.test(e.message)) || x?.httpStatus === 0
}

class Engine implements MatrixEngine {
  private client: MatrixClient | null = null
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The recovery key, in memory, only while verifyWithRecoveryKey runs. */
  private pendingKey: Uint8Array<ArrayBuffer> | null = null
  private deviceId = ''

  constructor(private s: EngineSession, private saveDeviceId: (id: string) => void) {}

  private fire = (): void => {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { for (const cb of [...this.listeners]) cb() }, CHANGE_MS)
  }

  async start(): Promise<void> {
    (logger as unknown as { setLevel(level: string): void }).setLevel('warn') // never message bodies in the console
    // A session from before this module had keys may lack its device id: ask the server, keep it, and the same device uploads its keys now (A6).
    const deviceId = this.s.deviceId ?? ((await createClient({ baseUrl: this.s.hs, accessToken: this.s.token, userId: this.s.userId }).whoami()).device_id ?? '')
    if (!deviceId) throw new Error('matrix: no device id')
    if (!this.s.deviceId) this.saveDeviceId(deviceId)
    this.deviceId = deviceId
    const c = createClient({
      baseUrl: this.s.hs, accessToken: this.s.token, userId: this.s.userId, deviceId, store: new MemoryStore(),
      cryptoCallbacks: { getSecretStorageKey: async ({ keys }) => (this.pendingKey ? [Object.keys(keys)[0], this.pendingKey] : null) },
    })
    this.client = c
    await c.initRustCrypto({ cryptoDatabasePrefix: CRYPTO_PREFIX, storageKey: await storageKey() })
    for (const ev of [ClientEvent.Sync, ClientEvent.Room, ClientEvent.AccountData, RoomEvent.Timeline, RoomEvent.Name, MatrixEventEvent.Decrypted] as const) c.on(ev as never, this.fire as never)
    const synced = new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error('matrix: first sync timed out')), FIRST_SYNC_MS)
      const on = (state: string): void => {
        if (state === 'PREPARED' || state === 'SYNCING') { clearTimeout(t); c.off(ClientEvent.Sync, on); ok() }
        else if (state === 'ERROR') { clearTimeout(t); c.off(ClientEvent.Sync, on); no(new Error('matrix: sync failed')) }
      }
      c.on(ClientEvent.Sync, on)
    })
    await c.startClient({ lazyLoadMembers: true, initialSyncLimit: 8 })
    await synced
  }

  stop(): void {
    clearTimeout(this.timer)
    this.listeners.clear()
    this.client?.stopClient()
    this.client = null
  }

  private rawOf = (e: MatrixEvent): RawEvent => ({ ...(e.getEffectiveEvent() as RawEvent), ...(e.isDecryptionFailure() || e.isBeingDecrypted() ? { type: 'm.room.encrypted' } : {}), status: e.status })

  rooms(): EngineRoom[] {
    const c = this.client
    if (!c) return []
    const direct = (c.getAccountData('m.direct' as never)?.getContent() ?? {}) as Record<string, string[]>
    const dmOf = new Map<string, string>()
    for (const [user, ids] of Object.entries(direct)) for (const id of ids) dmOf.set(id, user)
    return c.getRooms().filter((r: Room) => r.getMyMembership() === 'join').map((r: Room): EngineRoom => {
      const network = bridgeNetwork(BRIDGE_EVENTS.flatMap((t) => r.currentState.getStateEvents(t).map((e) => e.getContent())))
      const dm = dmOf.get(r.roomId)
      return {
        id: r.roomId, title: r.name || r.roomId, lastAt: r.getLastActiveTimestamp(), unread: r.getUnreadNotificationCount(),
        encrypted: c.isRoomEncrypted(r.roomId), ...(network ? { network } : {}), ...(dm ? { dmUserId: dm } : {}),
      }
    }).sort((a, b) => b.lastAt - a.lastAt)
  }

  timeline(roomId: string): EngineMsg[] {
    const room = this.client?.getRoom(roomId)
    if (!room) return []
    const ctx = { me: this.s.userId, nameOf: (id: string): string => room.getMember(id)?.name ?? '' }
    return room.getLiveTimeline().getEvents().flatMap((e) => { const m = mapEvent(this.rawOf(e), ctx); return m ? [m] : [] })
  }

  async loadEarlier(roomId: string): Promise<boolean> {
    const room = this.client?.getRoom(roomId)
    if (!this.client || !room) return false
    return this.client.paginateEventTimeline(room.getLiveTimeline(), { backwards: true, limit: PAGE })
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  async verifyState(): Promise<VerifyState> {
    const crypto = this.client?.getCrypto()
    if (!this.client || !crypto) return { crossSigningOnAccount: false, deviceVerified: false, backup: 'none' }
    const [on, status, info, active] = await Promise.all([
      crypto.userHasCrossSigningKeys(this.s.userId, true), crypto.getDeviceVerificationStatus(this.s.userId, this.deviceId),
      crypto.getKeyBackupInfo(), crypto.getActiveSessionBackupVersion(),
    ])
    return { crossSigningOnAccount: on, deviceVerified: status?.crossSigningVerified ?? false, backup: active ? 'restored' : info ? 'available' : 'none' }
  }

  async verifyWithRecoveryKey(raw: string): Promise<VerifyResult> {
    const c = this.client
    const crypto = c?.getCrypto()
    if (!c || !crypto) return { ok: false, reason: 'network' }
    let key: Uint8Array<ArrayBuffer>
    try { key = decodeRecoveryKey(normalizeRecoveryKey(raw)) } catch { return { ok: false, reason: 'bad-key' } }
    try {
      const st = await crypto.getSecretStorageStatus()
      // Never let bootstrapCrossSigning create NEW keys: it does so when the account stored none.
      if (!st.defaultKeyId || !st.secretStorageKeyValidityMap?.['m.cross_signing.master']) return { ok: false, reason: 'no-recovery' }
      this.pendingKey = key
      await c.secretStorage.get('m.cross_signing.master') // throws on a wrong key, before anything is changed
      await crypto.bootstrapCrossSigning({})
      if (!(await crypto.getDeviceVerificationStatus(this.s.userId, this.deviceId))?.crossSigningVerified) await crypto.crossSignDevice(this.deviceId)
      let restored = 0
      try {
        await crypto.loadSessionBackupPrivateKeyFromSecretStorage()
        await crypto.checkKeyBackupAndEnable()
        restored = (await crypto.restoreKeyBackup()).imported
      } catch (e) { if (isNetwork(e)) throw e /* no backup on the account: the device is verified all the same */ }
      this.fire()
      return { ok: true, restored }
    } catch (e) {
      return { ok: false, reason: isNetwork(e) ? 'network' : 'bad-key' }
    } finally { this.pendingKey = null; key.fill(0) }
  }

  async send(): Promise<void> { throw new Error('matrix: sending is not built') }

  async signOut(): Promise<void> {
    const c = this.client
    this.stop()
    if (c) {
      await c.logout(true).catch(() => undefined)
      await c.clearStores({ cryptoDatabasePrefix: CRYPTO_PREFIX }).catch(() => undefined)
    }
  }
}

export const createEngine: EngineModule['createEngine'] = (s, saveDeviceId) => new Engine(s, saveDeviceId)
