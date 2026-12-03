// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: lazy load, one engine per browser profile (Web Locks), fallback, sign-out. Stub engine, no SDK, no wasm. */
import { createEngineHost } from '../../src/ext/matrix/matrix_engine_host.ts'

const S = { hs: 'https://hs.example.test', token: 'tok-invented', userId: '@ada:example.test', deviceId: 'DEV1' }

const stubEngine = (over = {}) => {
  const calls = []
  const e = { calls, start: async () => { calls.push('start') }, stop: () => { calls.push('stop') }, signOut: async () => { calls.push('signOut') }, ...over }
  return e
}
/** A tiny Web Locks: one holder per name, ifAvailable gives null while held. */
const fakeLocks = () => {
  const held = new Set()
  return { held, request: async (name, _o, cb) => {
    if (held.has(name)) return cb(null)
    held.add(name)
    try { return await cb({ name }) } finally { held.delete(name) }
  } }
}
const mk = (over = {}) => {
  const engine = stubEngine()
  const saved = []
  const wiped = []
  const deps = { load: async () => ({ createEngine: (_s, save) => { engine.save = save; return engine } }), locks: fakeLocks(), saveDeviceId: (id) => saved.push(id), wipe: async () => { wiped.push(1) }, ...over }
  return { host: createEngineHost(deps), engine, saved, wiped, deps }
}

describe('engine host', () => {
  it('starts one engine and keeps the lock while it runs', async () => {
    const { host, engine, deps } = mk()
    await host.start(S)
    expect(host.engine()).toBe(engine)
    expect(host.note()).toBeNull()
    expect(engine.calls).toEqual(['start'])
    expect(deps.locks.held.has('trustweb.matrix.engine')).toBe(true)
    host.stop()
    expect(engine.calls).toEqual(['start', 'stop'])
    expect(host.engine()).toBeNull()
    await new Promise((r) => setTimeout(r, 0))
    expect(deps.locks.held.size).toBe(0)
  })
  it('a second tab does not start crypto and says so', async () => {
    const locks = fakeLocks()
    const a = mk({ locks })
    const b = mk({ locks })
    await a.host.start(S)
    await b.host.start(S)
    expect(b.host.engine()).toBeNull()
    expect(b.host.note()).toBe('other-tab')
    expect(b.engine.calls).toEqual([])
    expect(a.host.engine()).toBe(a.engine)
  })
  it('no Web Locks API counts as a single tab', async () => {
    const { host, engine } = mk({ locks: null })
    await host.start(S)
    expect(host.engine()).toBe(engine)
  })
  it('a load that fails leaves the fallback note, never a throw', async () => {
    const { host, deps } = mk({ load: async () => { throw new Error('wasm blocked') } })
    await expect(host.start(S)).resolves.toBeUndefined()
    expect(host.engine()).toBeNull()
    expect(host.note()).toBe('failed')
    await new Promise((r) => setTimeout(r, 0))
    expect(deps.locks.held.size).toBe(0)
  })
  it('an engine that fails to start is stopped and falls back', async () => {
    const engine = stubEngine({ start: async () => { throw new Error('no indexeddb') } })
    const { host } = mk({ load: async () => ({ createEngine: () => engine }) })
    await host.start(S)
    expect(host.engine()).toBeNull()
    expect(host.note()).toBe('failed')
    expect(engine.calls).toContain('stop')
  })
  it('hands the device id the engine learned to the caller', async () => {
    const { host, engine, saved } = mk()
    await host.start({ ...S, deviceId: undefined })
    engine.save('DEV9')
    expect(saved).toEqual(['DEV9'])
  })
  it('start twice does not make a second engine', async () => {
    let made = 0
    const { host } = mk({ load: async () => ({ createEngine: () => { made++; return stubEngine() } }) })
    await Promise.all([host.start(S), host.start(S)])
    await host.start(S)
    expect(made).toBe(1)
  })
  it('sign-out with an engine uses its signOut, wipes the store, frees the lock', async () => {
    const { host, engine, wiped, deps } = mk()
    let rest = 0
    await host.start(S)
    await host.signOut(S, async () => { rest++ })
    expect(engine.calls).toContain('signOut')
    expect(rest).toBe(0)
    expect(wiped.length).toBe(1)
    expect(host.engine()).toBeNull()
    await new Promise((r) => setTimeout(r, 0))
    expect(deps.locks.held.size).toBe(0)
  })
  it('sign-out without an engine logs out through REST and still wipes', async () => {
    const { host, wiped } = mk()
    let rest = 0
    await host.signOut(S, async () => { rest++ })
    expect(rest).toBe(1)
    expect(wiped.length).toBe(1)
  })
  it('sign-out survives a failing logout', async () => {
    const { host, wiped } = mk()
    await host.signOut(S, async () => { throw new Error('offline') })
    expect(wiped.length).toBe(1)
  })
})
