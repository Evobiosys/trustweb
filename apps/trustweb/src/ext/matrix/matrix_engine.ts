// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-engine: the ONE file that imports matrix-js-sdk (Apache-2.0; it brings the Rust crypto as wasm). It is reached only
 * through `await import('./matrix_engine')` (matrix_engine_host.ts), so the SDK and the wasm are a lazy chunk fetched after a
 * signed-in person opens Chat with "read here" on. Keys at rest: the crypto IndexedDB store (encrypted with a random key that a
 * non-extractable WebCrypto key wraps) and nothing else; the sync data is in memory. The recovery key is held for one call (H5).
 */
import { ClientEvent, HttpApiEvent, MatrixEventEvent, MemoryStore, RoomEvent, createClient, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk'
import { decodeRecoveryKey } from 'matrix-js-sdk/lib/crypto-api/recovery-key'
import { logger } from 'matrix-js-sdk/lib/logger'
import { storageKey } from './matrix_engine_key'
import { quietLogger, quietMethodFactory } from './matrix_engine_log'
import { bridgeNetwork, mapEvent, normalizeRecoveryKey, type RawEvent } from './matrix_engine_map'
import { CRYPTO_PREFIX, OWNER_KEY, cryptoOwner } from './matrix_engine_names'
import type { EngineModule, EngineMsg, EngineRoom, EngineSession, MatrixEngine, VerifyResult, VerifyState } from './matrix_engine_types'

const CHANGE_MS = 250
const PAGE = 30
const BRIDGE_EVENTS = ['m.bridge', 'uk.half-shot.bridge']
const CROSS_SIGNING_SECRETS = ['m.cross_signing.master', 'm.cross_signing.self_signing', 'm.cross_signing.user_signing']

const isNetwork = (e: unknown): boolean => {
  const x = e as { name?: string; httpStatus?: number } | null
  return x?.name === 'ConnectionError' || (e instanceof TypeError && /fetch|network/i.test(e.message)) || x?.httpStatus === 0
}
/** The server answered with an error status (or did not answer): the person's key is not the problem. */
const isServerSide = (e: unknown): boolean => isNetwork(e) || typeof (e as { httpStatus?: unknown } | null)?.httpStatus === 'number'

class Engine implements MatrixEngine {
  private client: MatrixClient | null = null
  private listeners = new Set<() => void>()
  private bound: [string, (...a: never[]) => void][] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The recovery key, in memory, only while verifyWithRecoveryKey runs. */
  private pendingKey: Uint8Array<ArrayBuffer> | null = null
  private deviceId = ''
  private stopped = false
  private ready = false
  private lostSession = false

  constructor(private s: EngineSession, private saveDeviceId: (id: string) => void, private onSignedOut: () => void) {}

  private fire = (): void => {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { for (const cb of [...this.listeners]) cb() }, CHANGE_MS)
  }

  /** M_UNKNOWN_TOKEN / "sign out other sessions": the host clears the session (once). */
  private lost = (): void => { if (!this.lostSession) { this.lostSession = true; this.onSignedOut() } }

  private bind(c: MatrixClient, ev: string, fn: (...a: never[]) => void): void {
    c.on(ev as never, fn as never)
    this.bound.push([ev, fn])
  }

  async start(): Promise<void> {
    // Silent below WARN for the SDK's own root logger; the client gets a scrubbing logger (matrix_engine_log.ts). Never message bodies or ids in the console.
    const root = logger as unknown as { methodFactory: unknown; setLevel(level: string): void }
    root.methodFactory = quietMethodFactory
    root.setLevel('warn')
    // A session from before this module had keys may lack its device id: ask the server, keep it, and the same device uploads its keys now (A6).
    const deviceId = this.s.deviceId ?? (await this.whoami())
    if (!deviceId) throw new Error('matrix: no device id')
    if (this.stopped) return
    if (!this.s.deviceId) this.saveDeviceId(deviceId)
    this.deviceId = deviceId
    const c = createClient({
      baseUrl: this.s.hs, accessToken: this.s.token, userId: this.s.userId, deviceId, store: new MemoryStore(), logger: quietLogger() as never,
      cryptoCallbacks: {
        getSecretStorageKey: async ({ keys }) => {
          if (!this.pendingKey) return null
          const def = await this.client?.secretStorage.getDefaultKeyId().catch(() => null) // m4: the key the account names as its default
          return [def && def in keys ? def : Object.keys(keys)[0], this.pendingKey]
        },
      },
    })
    this.client = c
    this.bind(c, HttpApiEvent.SessionLoggedOut, this.lost)
    await c.initRustCrypto({ cryptoDatabasePrefix: CRYPTO_PREFIX, storageKey: await storageKey() })
    if (this.stopped) { c.stopClient(); return } // stop() ran while the crypto store opened: close it now
    localStorage.setItem(OWNER_KEY, cryptoOwner({ userId: this.s.userId, deviceId }))
    for (const ev of [ClientEvent.Room, ClientEvent.AccountData, RoomEvent.Timeline, RoomEvent.Name, MatrixEventEvent.Decrypted]) this.bind(c, ev, this.fire)
    this.bind(c, ClientEvent.Sync, (state: string) => { if (state === 'PREPARED' || state === 'SYNCING') this.ready = true; this.fire() })
    await c.startClient({ lazyLoadMembers: true, initialSyncLimit: 8 })
    if (this.stopped) c.stopClient()
  }

  private async whoami(): Promise<string> {
    const t = createClient({ baseUrl: this.s.hs, accessToken: this.s.token, userId: this.s.userId, logger: quietLogger() as never })
    t.on(HttpApiEvent.SessionLoggedOut as never, this.lost as never)
    return (await t.whoami()).device_id ?? ''
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.listeners.clear()
    const c = this.client
    if (!c) return
    for (const [ev, fn] of this.bound) c.off(ev as never, fn as never)
    this.bound = []
    c.stopClient() // closes the crypto store (synchronously)
  }

  synced(): boolean { return this.ready && !this.stopped }

  private rawOf = (e: MatrixEvent): RawEvent => ({ ...(e.getEffectiveEvent() as RawEvent), ...(e.isDecryptionFailure() || e.isBeingDecrypted() ? { type: 'm.room.encrypted' } : {}), status: e.status })

  rooms(): EngineRoom[] {
    const c = this.client
    if (!c || this.stopped) return []
    const direct = (c.getAccountData('m.direct' as never)?.getContent() ?? {}) as Record<string, string[]>
    const dmOf = new Map<string, string>()
    for (const [user, ids] of Object.entries(direct)) for (const id of ids) dmOf.set(id, user)
    // m8: joined chats only: no spaces (bridges keep a personal space), no rooms replaced by an upgrade
    return c.getRooms().filter((r: Room) => r.getMyMembership() === 'join' && !r.isSpaceRoom() && !r.currentState.getStateEvents('m.room.tombstone', '')).map((r: Room): EngineRoom => {
      const network = bridgeNetwork(BRIDGE_EVENTS.flatMap((t) => r.currentState.getStateEvents(t).map((e) => e.getContent())))
      const dm = dmOf.get(r.roomId)
      return {
        id: r.roomId, title: r.name || r.roomId, lastAt: r.getLastActiveTimestamp(), unread: r.getUnreadNotificationCount(),
        encrypted: r.hasEncryptionStateEvent(), ...(network ? { network } : {}), ...(dm ? { dmUserId: dm } : {}),
      }
    })
  }

  timeline(roomId: string): EngineMsg[] {
    const room = this.stopped ? undefined : this.client?.getRoom(roomId)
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

  async verifyWithRecoveryKey(raw: string, onProgress?: (done: number, total: number) => void): Promise<VerifyResult> {
    const c = this.client
    const crypto = c?.getCrypto()
    if (!c || !crypto || this.stopped) return { ok: false, reason: 'network' }
    let key: Uint8Array<ArrayBuffer>
    try { key = decodeRecoveryKey(normalizeRecoveryKey(raw)) } catch { return { ok: false, reason: 'bad-key' } }
    try {
      // M2: nothing is created or overwritten. All three private cross-signing keys must already sit in secret storage and the public keys on the server;
      // anything less is "no recovery", before a single write. (bootstrapCrossSigning below only imports; it generates keys solely when one of these is missing.)
      if (!(await crypto.getCrossSigningStatus()).privateKeysInSecretStorage || !(await crypto.userHasCrossSigningKeys(this.s.userId, true))) return { ok: false, reason: 'no-recovery' }
      this.pendingKey = key
      let secrets: (string | undefined)[]
      try { secrets = await Promise.all(CROSS_SIGNING_SECRETS.map((n) => c.secretStorage.get(n))) } // decrypting is the key test; a wrong key throws here, before anything changes
      catch (e) { return { ok: false, reason: isServerSide(e) ? 'network' : 'bad-key' } }
      if (secrets.some((x) => !x)) return { ok: false, reason: 'no-recovery' }
      await crypto.bootstrapCrossSigning({})
      if (!(await crypto.getDeviceVerificationStatus(this.s.userId, this.deviceId))?.crossSigningVerified) await crypto.crossSignDevice(this.deviceId)
      let restored = 0
      try {
        await crypto.loadSessionBackupPrivateKeyFromSecretStorage()
        await crypto.checkKeyBackupAndEnable()
        restored = (await crypto.restoreKeyBackup({ progressCallback: (p) => { if (p.stage === 'load_keys') onProgress?.(p.successes + p.failures, p.total) } })).imported
      } catch (e) { if (isNetwork(e)) throw e /* no backup on the account: the device is verified all the same */ }
      this.fire()
      return { ok: true, restored }
    } catch (e) {
      return { ok: false, reason: isServerSide(e) ? 'network' : 'failed' } // m5: the key was right at this point
    } finally { this.pendingKey = null; key.fill(0) }
  }

  async send(): Promise<void> { throw new Error('matrix: sending is not built') }

  /** M4: this device's stores go first, then the server is told (best effort). */
  async signOut(): Promise<void> {
    const c = this.client
    this.stop()
    if (c) {
      await c.clearStores({ cryptoDatabasePrefix: CRYPTO_PREFIX }).catch(() => undefined)
      await c.logout(true).catch(() => undefined)
    }
  }
}

export const createEngine: EngineModule['createEngine'] = (s, saveDeviceId, onSignedOut) => new Engine(s, saveDeviceId, onSignedOut)
