// @vitest-environment jsdom
// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c31 matrix-review-fixes (M7): matrix_engine.ts against a STUBBED matrix-js-sdk (one vi.mock of the one import). No wasm, no network, invented people. */
import { createEngine } from '../../src/ext/matrix/matrix_engine.ts'

const w = vi.hoisted(() => {
  const world = { clients: [], cfg: {}, gate: null, rooms: [] }
  const reset = () => {
    world.clients = []; world.rooms = []; world.gate = null
    world.cfg = {
      crossStatus: { publicKeysOnDevice: true, privateKeysInSecretStorage: true, privateKeysCachedLocally: { masterKey: false, selfSigningKey: false, userSigningKey: false } },
      serverHasKeys: true, defaultKeyId: 'KEYB', secrets: { 'm.cross_signing.master': 'M', 'm.cross_signing.self_signing': 'S', 'm.cross_signing.user_signing': 'U' },
      manualSync: false, getError: null, bootstrapError: null, signed: false, restoreError: null, restoreSteps: [{ stage: 'load_keys', successes: 3, failures: 1, total: 7 }], imported: 7,
    }
  }
  class FakeClient {
    constructor(opts) {
      this.opts = opts; this.calls = []; this.h = new Map()
      const log = (n) => (...a) => { this.calls.push([n, ...a]) }
      this.secretStorage = {
        getDefaultKeyId: async () => world.cfg.defaultKeyId,
        get: async (name) => {
          this.calls.push(['ss.get', name])
          const got = await this.opts.cryptoCallbacks.getSecretStorageKey({ keys: { KEYA: {}, KEYB: {} } }, name)
          this.lastKeyId = got?.[0]
          if (!got) throw new Error('getSecretStorageKey callback returned falsey')
          if (world.cfg.getError) throw world.cfg.getError
          return world.cfg.secrets[name]
        },
      }
      this.crypto = {
        getCrossSigningStatus: async () => world.cfg.crossStatus,
        userHasCrossSigningKeys: async (u, download) => { this.calls.push(['userHasCrossSigningKeys', u, download]); return download ? world.cfg.serverHasKeys : false },
        bootstrapCrossSigning: async (o) => { this.calls.push(['bootstrapCrossSigning', o]); if (world.cfg.bootstrapError) throw world.cfg.bootstrapError },
        getDeviceVerificationStatus: async () => ({ crossSigningVerified: world.cfg.signed }),
        crossSignDevice: async (d) => { this.calls.push(['crossSignDevice', d]); world.cfg.signed = true },
        loadSessionBackupPrivateKeyFromSecretStorage: async () => { this.calls.push(['loadBackupKey']) },
        checkKeyBackupAndEnable: async () => { this.calls.push(['checkKeyBackupAndEnable']) },
        restoreKeyBackup: async (o) => { this.calls.push(['restoreKeyBackup']); if (world.cfg.restoreError) throw world.cfg.restoreError; for (const s of world.cfg.restoreSteps) o?.progressCallback?.(s); return { imported: world.cfg.imported } },
        getKeyBackupInfo: async () => null, getActiveSessionBackupVersion: async () => null,
        setupNewCrossSigning: log('FORBIDDEN setupNewCrossSigning'), createSecretStorageKey: log('FORBIDDEN createSecretStorageKey'), bootstrapSecretStorage: log('FORBIDDEN bootstrapSecretStorage'),
      }
    }
    on(e, f) { if (!this.h.has(e)) this.h.set(e, new Set()); this.h.get(e).add(f); return this }
    off(e, f) { this.h.get(e)?.delete(f); return this }
    emit(e, ...a) { for (const f of [...(this.h.get(e) ?? [])]) f(...a) }
    count() { let n = 0; for (const s of this.h.values()) n += s.size; return n }
    names() { return this.calls.map((c) => (Array.isArray(c) ? c[0] : c)) }
    async whoami() { this.calls.push('whoami'); return { device_id: 'WHO1' } }
    async initRustCrypto(o) { this.calls.push(['initRustCrypto', o]); await world.gate?.promise }
    async startClient(o) { this.calls.push(['startClient', o]); if (!world.cfg.manualSync) queueMicrotask(() => this.emit('sync', 'PREPARED')) }
    stopClient() { this.calls.push('stopClient') }
    async clearStores() { this.calls.push('clearStores') }
    async logout(stop) { this.calls.push(['logout', stop]) }
    getCrypto() { return this.crypto }
    getRooms() { return world.rooms }
    getRoom(id) { return world.rooms.find((r) => r.roomId === id) }
    getAccountData() { return null }
  }
  world.reset = reset
  world.create = (o) => { const c = new FakeClient(o); world.clients.push(c); return c }
  reset()
  return world
})

vi.mock('matrix-js-sdk', () => ({
  ClientEvent: { Sync: 'sync', Room: 'Room', AccountData: 'accountData' },
  RoomEvent: { Timeline: 'Room.timeline', Name: 'Room.name' },
  MatrixEventEvent: { Decrypted: 'Event.decrypted' },
  HttpApiEvent: { SessionLoggedOut: 'Session.logged_out' },
  MemoryStore: class MemoryStore {},
  createClient: (o) => w.create(o),
}))
vi.mock('matrix-js-sdk/lib/logger', () => ({ logger: { setLevel: () => {}, methodFactory: null } }))
vi.mock('matrix-js-sdk/lib/crypto-api/recovery-key', () => ({ decodeRecoveryKey: (k) => { if (k.includes('BAD')) throw new Error('bad'); return new Uint8Array(32).fill(7) } }))
vi.mock('../../src/ext/matrix/matrix_engine_key.ts', () => ({ storageKey: async () => new Uint8Array(32).fill(1) }))

const S = { hs: 'https://hs.example.test', token: 'tok-invented', userId: '@ada:example.test', deviceId: 'DEV1' }
const mk = (s = S) => { const saved = []; const out = []; const e = createEngine(s, (id) => saved.push(id), () => out.push(1)); return { e, saved, out, c: () => w.clients[w.clients.length - 1] } }
const started = async (s) => { const m = mk(s); await m.e.start(); return m }
const tick = () => new Promise((r) => setTimeout(r, 0))
const KEY = 'EsTc 1234 abcd'

beforeEach(() => { w.reset(); localStorage.clear(); vi.useRealTimers() })

describe('start', () => {
  it('creates the client with the session, a MemoryStore, a quiet logger and starts crypto + sync with the c30 options', async () => {
    const { c } = await started()
    const o = c().opts
    expect([o.baseUrl, o.accessToken, o.userId, o.deviceId]).toEqual([S.hs, S.token, S.userId, 'DEV1'])
    expect(o.store.constructor.name).toBe('MemoryStore')
    expect(typeof o.logger.warn).toBe('function')
    const init = c().calls.find((x) => x[0] === 'initRustCrypto')[1]
    expect(init.cryptoDatabasePrefix).toBe('trustweb.matrix')
    expect(init.storageKey).toHaveLength(32)
    expect(c().calls.find((x) => x[0] === 'startClient')[1]).toEqual({ lazyLoadMembers: true, initialSyncLimit: 8 })
  })
  it('M1: start() resolves before the first sync; synced() flips to true when the first sync is in; one change event follows', async () => {
    vi.useFakeTimers()
    w.cfg.manualSync = true
    const { e, c } = mk()
    await e.start()
    expect(e.synced()).toBe(false)
    let fired = 0
    e.onChange(() => { fired++ })
    c().emit('sync', 'PREPARED')
    vi.advanceTimersByTime(300)
    expect(e.synced()).toBe(true)
    expect(fired).toBe(1)
  })
  it('M1: a sync ERROR is not a failure and nothing times the first sync out', async () => {
    vi.useFakeTimers()
    w.cfg.manualSync = true
    const { e, c } = mk()
    await e.start()
    c().emit('sync', 'ERROR')
    vi.advanceTimersByTime(10 * 60_000)
    expect(c().names()).not.toContain('stopClient')
    expect(e.synced()).toBe(false)
    c().emit('sync', 'SYNCING')
    expect(e.synced()).toBe(true)
  })
  it('A6: a session without a device id asks whoami once and hands the id back', async () => {
    const { saved, c } = await started({ ...S, deviceId: undefined })
    expect(saved).toEqual(['WHO1'])
    expect(c().opts.deviceId).toBe('WHO1')
  })
  it('M4: records which user/device the crypto store belongs to', async () => {
    await started()
    expect(localStorage.getItem('trustweb.matrix.crypto-owner')).toBe('@ada:example.test|DEV1')
  })
})

describe('m1 loggers', () => {
  it('the logger handed to the SDK drops debug/info and scrubs ids from warn and error (child loggers too)', async () => {
    const { c } = await started()
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lg = c().opts.logger.getChild('sync')
    const out = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    lg.debug('room !abc:example.test'); lg.info('@robin:example.test'); lg.trace('x')
    expect(out).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled()
    lg.warn('bad room !abc:example.test from @robin:example.test event $AbCdEfGhIjKlMnOpQrSt12345 alias #x:example.test')
    lg.error(new Error('lost !r1:example.test'))
    const text = [...spy.mock.calls, ...err.mock.calls].flat().join(' ')
    expect(text).toContain('bad room')
    expect(text).not.toMatch(/!abc|@robin|\$AbCd|#x:|!r1/)
  })
})

describe('M2 verify never creates or overwrites keys', () => {
  const noWrites = (c) => {
    const n = c.names()
    for (const bad of ['bootstrapCrossSigning', 'crossSignDevice', 'restoreKeyBackup', 'checkKeyBackupAndEnable', 'FORBIDDEN setupNewCrossSigning', 'FORBIDDEN createSecretStorageKey', 'FORBIDDEN bootstrapSecretStorage']) expect(n).not.toContain(bad)
  }
  it('secret storage without all three private keys -> no-recovery, nothing written', async () => {
    const { e, c } = await started()
    w.cfg.crossStatus = { ...w.cfg.crossStatus, privateKeysInSecretStorage: false }
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'no-recovery' })
    noWrites(c())
  })
  it('one of the three secrets unreadable (user signing missing) -> no-recovery, nothing written', async () => {
    const { e, c } = await started()
    delete w.cfg.secrets['m.cross_signing.user_signing']
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'no-recovery' })
    noWrites(c())
  })
  it('no public cross-signing keys on the server -> no-recovery, nothing written', async () => {
    const { e, c } = await started()
    w.cfg.serverHasKeys = false
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'no-recovery' })
    expect(c().calls).toContainEqual(['userHasCrossSigningKeys', S.userId, true])
    noWrites(c())
  })
  it('a malformed key never reaches the server', async () => {
    const { e, c } = await started()
    expect(await e.verifyWithRecoveryKey('BAD')).toEqual({ ok: false, reason: 'bad-key' })
    expect(c().names()).not.toContain('ss.get')
  })
})

describe('verify results', () => {
  it('success: reads all three secrets, imports through bootstrapCrossSigning({}), signs the device, restores the backup with progress', async () => {
    const { e, c } = await started()
    const seen = []
    expect(await e.verifyWithRecoveryKey(KEY, (n, total) => seen.push([n, total]))).toEqual({ ok: true, restored: 7 })
    const n = c().names()
    expect(n.filter((x) => x === 'ss.get')).toHaveLength(3)
    expect(n.indexOf('bootstrapCrossSigning')).toBeGreaterThan(n.lastIndexOf('ss.get'))
    expect(c().calls).toContainEqual(['bootstrapCrossSigning', {}])
    expect(c().calls).toContainEqual(['crossSignDevice', 'DEV1'])
    expect(n.indexOf('restoreKeyBackup')).toBeGreaterThan(n.indexOf('crossSignDevice'))
    expect(seen).toEqual([[4, 7]])
  })
  it('m4: the key id offered to secret storage is the account\'s default key', async () => {
    const { e, c } = await started()
    await e.verifyWithRecoveryKey(KEY)
    expect(c().lastKeyId).toBe('KEYB')
  })
  it('H5: the key is served only while verify runs', async () => {
    const { e, c } = await started()
    const cb = c().opts.cryptoCallbacks.getSecretStorageKey
    expect(await cb({ keys: { KEYB: {} } }, 'x')).toBeNull()
    await e.verifyWithRecoveryKey(KEY)
    expect(await cb({ keys: { KEYB: {} } }, 'x')).toBeNull()
  })
  it('wrong key (secret storage cannot decrypt) -> bad-key', async () => {
    const { e } = await started()
    w.cfg.getError = new Error('bad MAC')
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'bad-key' })
  })
  it('connection failure while reading secrets -> network, server errors too', async () => {
    const { e } = await started()
    w.cfg.getError = Object.assign(new Error('x'), { name: 'ConnectionError' })
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'network' })
    w.cfg.getError = Object.assign(new Error('x'), { httpStatus: 502 })
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'network' })
  })
  it('m5: the key was right, a later step fails -> never "bad-key"', async () => {
    const { e } = await started()
    w.cfg.bootstrapError = new Error('importCrossSigningKeys failed to import the keys')
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'failed' })
  })
  it('an account without a key backup is verified all the same (restored 0)', async () => {
    const { e } = await started()
    w.cfg.restoreError = new Error('no backup')
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: true, restored: 0 })
  })
  it('a connection failure during the backup restore is a network error', async () => {
    const { e } = await started()
    w.cfg.restoreError = Object.assign(new Error('x'), { name: 'ConnectionError' })
    expect(await e.verifyWithRecoveryKey(KEY)).toEqual({ ok: false, reason: 'network' })
  })
})

describe('M4 sign-out order, M3 abort, listeners', () => {
  it('sign-out: stop, clear the local stores, THEN tell the server', async () => {
    const { e, c } = await started()
    await e.signOut()
    const n = c().names()
    expect(n.indexOf('stopClient')).toBeGreaterThan(-1)
    expect(n.indexOf('clearStores')).toBeGreaterThan(n.indexOf('stopClient'))
    expect(n.indexOf('logout')).toBeGreaterThan(n.indexOf('clearStores'))
  })
  it('sign-out still wipes when the server logout fails', async () => {
    const { e, c } = await started()
    c().logout = async () => { throw new Error('offline') }
    await expect(e.signOut()).resolves.toBeUndefined()
    expect(c().names()).toContain('clearStores')
  })
  it('M3: stop() while the crypto store opens -> no sync starts and the crypto store is closed afterwards', async () => {
    let open
    w.gate = { promise: new Promise((r) => { open = r }) }
    w.cfg.manualSync = true
    const { e, c } = mk()
    const p = e.start()
    await tick()
    e.stop()
    open()
    await p
    expect(c().names()).not.toContain('startClient')
    expect(c().names().filter((x) => x === 'stopClient').length).toBeGreaterThanOrEqual(2) // once at stop(), once after initRustCrypto returned
    expect(localStorage.getItem('trustweb.matrix.crypto-owner')).toBeNull()
  })
  it('stop() removes every SDK listener and silences the change callbacks', async () => {
    vi.useFakeTimers()
    const { e, c } = await started()
    let fired = 0
    e.onChange(() => { fired++ })
    expect(c().count()).toBeGreaterThan(0)
    e.stop()
    expect(c().count()).toBe(0)
    c().emit('sync', 'SYNCING'); vi.advanceTimersByTime(500)
    expect(fired).toBe(0)
  })
  it('stop() twice is harmless', async () => {
    const { e } = await started()
    e.stop(); expect(() => e.stop()).not.toThrow()
  })
})

describe('m6 token revoked', () => {
  it('the server ending the session tells the host once', async () => {
    const { c, out } = await started()
    c().emit('Session.logged_out', { errcode: 'M_UNKNOWN_TOKEN' })
    c().emit('Session.logged_out', { errcode: 'M_UNKNOWN_TOKEN' })
    expect(out).toHaveLength(1)
  })
})

const msgEv = (id, body, failed) => ({
  failed,
  getEffectiveEvent: () => ({ event_id: id, type: 'm.room.message', sender: '@robin:example.test', origin_server_ts: 5, content: { msgtype: 'm.text', body } }),
  isDecryptionFailure() { return this.failed }, isBeingDecrypted: () => false, status: null,
})
const room = (id, over = {}) => ({
  roomId: id, name: id.toUpperCase(), events: [], tomb: null, space: false, membership: 'join', encrypted: true, bridge: [],
  getMyMembership() { return this.membership }, isSpaceRoom() { return this.space }, hasEncryptionStateEvent() { return this.encrypted },
  getLastActiveTimestamp: () => 9, getUnreadNotificationCount: () => 0, getMember: () => ({ name: 'Robin Example' }),
  currentState: { getStateEvents: (t, k) => (k === undefined ? [] : t === 'm.room.tombstone' ? over.tomb ?? null : null) },
  getLiveTimeline() { return { getEvents: () => this.events } },
  ...over,
})

describe('rooms and timeline', () => {
  it('UTD then key: a message that could not be decrypted reads as text after the Decrypted event and a change fires', async () => {
    vi.useFakeTimers()
    const ev = msgEv('$e1', 'hello', true)
    const r = room('!r1:example.test', { events: [ev] })
    w.rooms = [r]
    const { e, c } = await started()
    let fired = 0
    e.onChange(() => { fired++ })
    expect(e.timeline('!r1:example.test')[0].kind).toBe('undecryptable')
    ev.failed = false
    c().emit('Event.decrypted', ev)
    vi.advanceTimersByTime(300)
    expect(fired).toBe(1)
    expect(e.timeline('!r1:example.test')[0]).toMatchObject({ kind: 'text', text: 'hello' })
  })
  it('m8/m14: spaces, tombstoned and left rooms are not chats; encryption comes from hasEncryptionStateEvent', async () => {
    w.rooms = [room('!chat:example.test'), room('!space:example.test', { space: true }), room('!old:example.test', { tomb: { getContent: () => ({ replacement_room: '!new:example.test' }) } }), room('!gone:example.test', { membership: 'leave' }), room('!plain:example.test', { encrypted: false })]
    const { e } = await started()
    const got = e.rooms()
    expect(got.map((r) => r.id).sort()).toEqual(['!chat:example.test', '!plain:example.test'])
    expect(got.find((r) => r.id === '!plain:example.test').encrypted).toBe(false)
    expect(got.find((r) => r.id === '!chat:example.test').encrypted).toBe(true)
  })
})
