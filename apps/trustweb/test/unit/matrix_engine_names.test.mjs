// @vitest-environment jsdom
// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c31 matrix-review-fixes: the local wipe (M4/M5), the owner mark of the crypto store, the log scrubber (m1). No SDK. */
import { readFileSync } from 'node:fs'
import { OWNER_KEY, SESSION_KEY, PENDING_KEY, READ_HERE_KEY, LAST_HS_KEY, sessionWanted, staleCrypto, wipeLocalCrypto, wipeMatrixDevice } from '../../src/ext/matrix/matrix_engine_names.ts'
import { quietLogger, scrub, scrubArgs } from '../../src/ext/matrix/matrix_engine_log.ts'

const fakeIdb = (existing = []) => {
  const deleted = []
  return { deleted, databases: async () => existing.map((name) => ({ name })), deleteDatabase: (n) => { deleted.push(n); const r = {}; queueMicrotask(() => r.onsuccess?.()); return r } }
}

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('wipeLocalCrypto', () => {
  it('deletes the key wrapper, the SDK crypto databases (found by prefix) and the owner mark', async () => {
    localStorage.setItem(OWNER_KEY, '@ada:example.test|DEV1')
    const idb = fakeIdb(['trustweb.matrix::matrix-sdk-crypto', 'trustweb.matrix::extra', 'someone.else'])
    await wipeLocalCrypto(idb)
    expect(idb.deleted).toEqual(expect.arrayContaining(['trustweb.matrix.keys', 'trustweb.matrix::matrix-sdk-crypto', 'trustweb.matrix::matrix-sdk-crypto-meta', 'trustweb.matrix::extra']))
    expect(idb.deleted).not.toContain('someone.else')
    expect(localStorage.getItem(OWNER_KEY)).toBeNull()
  })
})

describe('M5 wipeMatrixDevice ("Reset this phone")', () => {
  it('removes session, token, read-here, last server, SSO pending, owner mark and the crypto databases; touches nothing else', async () => {
    for (const k of [SESSION_KEY, PENDING_KEY, READ_HERE_KEY, LAST_HS_KEY, OWNER_KEY]) localStorage.setItem(k, 'x')
    localStorage.setItem('trustweb.other', 'keep')
    const idb = fakeIdb(['trustweb.matrix::matrix-sdk-crypto'])
    vi.stubGlobal('indexedDB', idb)
    await wipeMatrixDevice()
    for (const k of [SESSION_KEY, PENDING_KEY, READ_HERE_KEY, LAST_HS_KEY, OWNER_KEY]) expect(localStorage.getItem(k)).toBeNull()
    expect(localStorage.getItem('trustweb.other')).toBe('keep')
    expect(idb.deleted).toContain('trustweb.matrix.keys')
  })
  it('does not throw where IndexedDB is missing', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expect(wipeMatrixDevice()).resolves.toBeUndefined()
  })
  it('main.ts calls it in the Reset-this-phone path', () => {
    const src = readFileSync(`${__dirname}/../../src/main.ts`, 'utf8')
    const at = src.indexOf('S.resetPhone')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at - 900, at)).toContain('wipeMatrixDevice()')
    expect(src).toMatch(/import \{ wipeMatrixDevice \} from '\.\/ext\/matrix\/matrix_engine_names'/)
  })
})

describe('M4 staleCrypto', () => {
  it('no mark: nothing to be stale', () => { expect(staleCrypto({ userId: '@ada:example.test', deviceId: 'D1' })).toBe(false) })
  it('same user and device: kept', () => {
    localStorage.setItem(OWNER_KEY, '@ada:example.test|D1')
    expect(staleCrypto({ userId: '@ada:example.test', deviceId: 'D1' })).toBe(false)
  })
  it('another device or another user: stale', () => {
    localStorage.setItem(OWNER_KEY, '@ada:example.test|D1')
    expect(staleCrypto({ userId: '@ada:example.test', deviceId: 'D2' })).toBe(true)
    expect(staleCrypto({ userId: '@robin:example.test', deviceId: 'D1' })).toBe(true)
  })
  it('a session that has no device id yet matches any device of its user', () => {
    localStorage.setItem(OWNER_KEY, '@ada:example.test|D1')
    expect(staleCrypto({ userId: '@ada:example.test' })).toBe(false)
    expect(staleCrypto({ userId: '@robin:example.test' })).toBe(true)
  })
})

describe('sessionWanted (takeover guard)', () => {
  it('true only for the same token with "read here" on', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ hs: 'x', token: 't1', userId: '@a:b.c' })); localStorage.setItem(READ_HERE_KEY, '1')
    expect(sessionWanted({ token: 't1' })).toBe(true)
    expect(sessionWanted({ token: 't2' })).toBe(false)
    localStorage.removeItem(READ_HERE_KEY)
    expect(sessionWanted({ token: 't1' })).toBe(false)
    localStorage.setItem(READ_HERE_KEY, '1'); localStorage.removeItem(SESSION_KEY)
    expect(sessionWanted({ token: 't1' })).toBe(false)
    localStorage.setItem(SESSION_KEY, '{not json')
    expect(sessionWanted({ token: 't1' })).toBe(false)
  })
})

describe('m1 scrub', () => {
  it('drops room ids, user ids, aliases and event ids, keeps the words', () => {
    const out = scrub('Failed in !AbC123:hs.example.test for @ada:hs.example.test (#room:hs.example.test) at $Zm9vYmFyYmF6cXV4MTIzNDU')
    expect(out).toBe('Failed in [id] for [id] ([id]) at [id]')
  })
  it('room version 12 ids have no server part: they go too', () => {
    expect(scrub('Error decrypting event (id=$AbCdEfGhIjKlMnOpQrSt room=!wZipdXlF2jq4Fd_ijQ2fb1W-5frJ3B6WUcl2d_Q3uYo ts=1)')).toBe('Error decrypting event (id=[id] room=[id] ts=1)')
    expect(scrub('wow! really')).toBe('wow! really')
  })
  it('an Error keeps name and message but no stack; objects are not printed', () => {
    const e = new Error('lost !r:hs.example.test')
    expect(scrubArgs([e, { body: 'secret message' }, 5, null])).toEqual(['Error: lost [id]', '[object]', '5', 'null'])
  })
  it('the quiet logger prints only warn and error, children included', () => {
    const w = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const e = vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const l = vi.spyOn(console, 'log').mockImplementation(() => {})
    const i = vi.spyOn(console, 'info').mockImplementation(() => {})
    const lg = quietLogger().getChild('sync')
    lg.debug('x'); lg.info('x'); lg.log('x'); lg.trace('x')
    expect([d, l, i].every((m) => m.mock.calls.length === 0)).toBe(true)
    lg.warn('w @a:b.c'); lg.error('e !r:s.t')
    expect(w.mock.calls[0]).toEqual(['w [id]'])
    expect(e.mock.calls[0]).toEqual(['e [id]'])
  })
})
