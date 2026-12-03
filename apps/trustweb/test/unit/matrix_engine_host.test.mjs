// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: lazy load, one engine per browser profile (Web Locks), fallback, sign-out. Stub engine, no SDK, no wasm. */
import { createEngineHost } from '../../src/ext/matrix/matrix_engine_host.ts'

const S = { hs: 'https://hs.example.test', token: 'tok-invented', userId: '@ada:example.test', deviceId: 'DEV1' }

const stubEngine = (over = {}) => {
  const calls = []
  const e = { calls, start: async () => { calls.push('start') }, stop: () => { calls.push('stop') }, signOut: async () => { calls.push('signOut') }, ...over }
  return e
}
/** A tiny Web Locks: one holder per name; ifAvailable gives null while held; a plain request waits its turn (and can be aborted by its signal). */
const fakeLocks = () => {
  const held = new Set()
  const queue = []
  const run = async (name, cb) => {
    held.add(name)
    try { return await cb({ name }) } finally { held.delete(name); queue.shift()?.() }
  }
  return { held, request: async (name, o, cb) => {
    if (o.ifAvailable) return held.has(name) ? cb(null) : run(name, cb)
    if (!held.has(name)) return run(name, cb)
    return new Promise((ok, no) => {
      const go = () => run(name, cb).then(ok, no)
      queue.push(go)
      o.signal?.addEventListener('abort', () => { queue.splice(queue.indexOf(go), 1); no(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
    })
  } }
}
const deferred = () => { let ok; const promise = new Promise((r) => { ok = r }); return { promise, ok } }
const settle = () => new Promise((r) => setTimeout(r, 0))
const mk = (over = {}) => {
  const engine = stubEngine()
  const saved = []
  const wiped = []
  const deps = { load: async () => ({ createEngine: (_s, save, out) => { engine.save = save; engine.out = out; return engine } }), locks: fakeLocks(), saveDeviceId: (id) => saved.push(id), wipe: async () => { wiped.push(1) }, stale: () => false, wanted: () => true, ...over }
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

describe('c31 M3: start, stop and sign-out are one state machine', () => {
  const slow = () => {
    const gate = deferred()
    const engine = stubEngine({ start: async () => { engine.calls.push('start'); await gate.promise; engine.calls.push('started') } })
    return { gate, engine }
  }
  it('stop() during a running start aborts it: no engine, the engine is stopped, the lock is free, no note', async () => {
    const { gate, engine } = slow()
    const { host, deps } = mk({ load: async () => ({ createEngine: () => engine }) })
    const p = host.start(S)
    await settle()
    host.stop()
    gate.ok()
    await p
    expect(host.engine()).toBeNull()
    expect(host.note()).toBeNull()
    expect(engine.calls).toContain('stop')
    await settle()
    expect(deps.locks.held.size).toBe(0)
  })
  it('sign-out during a running start waits for the start, THEN wipes, and logs out through REST', async () => {
    const order = []
    const gate = deferred()
    const engine = stubEngine({ start: async () => { await gate.promise; order.push('started') } })
    const { host } = mk({ load: async () => ({ createEngine: () => engine }), wipe: async () => { order.push('wipe') } })
    const p = host.start(S)
    await settle()
    const out = host.signOut(S, async () => { order.push('rest') })
    await settle()
    expect(engine.calls).toContain('stop') // the start is told to give up at once
    expect(order).toEqual([]) // but nothing is wiped while the start is still opening the store
    gate.ok(); await p; await out
    expect(order).toEqual(['started', 'wipe', 'rest'])
    expect(host.engine()).toBeNull()
  })
  it('a start that was aborted never sets the failed note when it throws', async () => {
    const gate = deferred()
    const engine = stubEngine({ start: async () => { await gate.promise; throw new Error('closed') } })
    const { host } = mk({ load: async () => ({ createEngine: () => engine }) })
    const p = host.start(S)
    await settle(); host.stop(); gate.ok(); await p
    expect(host.note()).toBeNull()
  })
  it('a new start after stop() works (the old one is gone)', async () => {
    const { host, engine } = mk()
    await host.start(S); host.stop(); await settle()
    await host.start(S)
    expect(host.engine()).toBe(engine)
  })
})

describe('c31 M4: local wipe first, boot cleanup', () => {
  it('sign-out wipes this device BEFORE it tells the server', async () => {
    const order = []
    const engine = stubEngine({ signOut: async () => { order.push('server') } })
    const { host } = mk({ load: async () => ({ createEngine: () => engine }), wipe: async () => { order.push('wipe') } })
    await host.start(S)
    await host.signOut(S, async () => { order.push('rest') })
    expect(order).toEqual(['wipe', 'server'])
  })
  it('sign-out without an engine: wipe first, then the REST logout', async () => {
    const order = []
    const { host } = mk({ wipe: async () => { order.push('wipe') } })
    await host.signOut(S, async () => { order.push('rest') })
    expect(order).toEqual(['wipe', 'rest'])
  })
  it('a crypto store that belongs to another user/device is wiped before the engine is built', async () => {
    const order = []
    const { host } = mk({ stale: () => true, wipe: async () => { order.push('wipe') }, load: async () => { order.push('load'); return { createEngine: () => stubEngine() } } })
    await host.start(S)
    expect(order).toEqual(['wipe', 'load'])
  })
  it('a store that matches the session is kept', async () => {
    const { host, wiped } = mk({ stale: () => false })
    await host.start(S)
    expect(wiped).toEqual([])
  })
  it('reset() (no session at boot, or Reset this phone) stops what runs and wipes', async () => {
    const { host, engine, wiped } = mk()
    await host.start(S)
    await host.reset()
    expect(engine.calls).toContain('stop')
    expect(wiped.length).toBe(1)
    expect(host.engine()).toBeNull()
  })
})

describe('c31 m7: the other tab takes over when the first one closes', () => {
  it('waits for the lock in the background and starts when the other tab lets go; one change event', async () => {
    const locks = fakeLocks()
    const a = mk({ locks }); const b = mk({ locks })
    await a.host.start(S)
    let changes = 0
    b.host.onChange(() => { changes++ })
    await b.host.start(S)
    expect(b.host.note()).toBe('other-tab')
    a.host.stop()
    await settle(); await settle()
    expect(b.host.engine()).toBe(b.engine)
    expect(b.host.note()).toBeNull()
    expect(b.engine.calls).toEqual(['start'])
    expect(changes).toBeGreaterThan(0)
  })
  it('stop() cancels the wait: closing the first tab later starts nothing', async () => {
    const locks = fakeLocks()
    const a = mk({ locks }); const b = mk({ locks })
    await a.host.start(S)
    await b.host.start(S)
    b.host.stop()
    a.host.stop()
    await settle(); await settle()
    expect(b.host.engine()).toBeNull()
    expect(b.engine.calls).toEqual([])
  })
  it('the other tab signed out or switched "read here" off while this one waited: the takeover starts nothing', async () => {
    const locks = fakeLocks()
    let wanted = true
    const a = mk({ locks }); const b = mk({ locks, wanted: () => wanted })
    await a.host.start(S)
    await b.host.start(S)
    let changes = 0
    b.host.onChange(() => { changes++ })
    wanted = false
    a.host.stop()
    await settle(); await settle()
    expect(b.engine.calls).toEqual([])
    expect(b.host.engine()).toBeNull()
    expect(b.host.note()).toBeNull()
    expect(changes).toBeGreaterThan(0)
  })
  it('start() again after "failed" retries (the "Try again" control)', async () => {
    let n = 0
    const engine = stubEngine()
    const { host } = mk({ load: async () => { if (++n === 1) throw new Error('wasm'); return { createEngine: () => engine } } })
    await host.start(S)
    expect(host.note()).toBe('failed')
    await host.start(S)
    expect(host.engine()).toBe(engine)
    expect(host.note()).toBeNull()
  })
})

describe('c31 M4: a start after reset() waits for the wipe', () => {
  it('reset() then start() (the SSO return path): load only after the wipe is done', async () => {
    const order = []
    const gate = deferred()
    const { host } = mk({ wipe: async () => { order.push('wipe-start'); await gate.promise; order.push('wipe-end') }, load: async () => { order.push('load'); return { createEngine: () => stubEngine() } } })
    const r = host.reset()
    const st = host.start(S)
    await settle()
    expect(order).toEqual(['wipe-start'])
    gate.ok(); await r; await st
    expect(order).toEqual(['wipe-start', 'wipe-end', 'load'])
  })
})

describe('c31 m9: the lock is released only after the crypto store is closed', () => {
  it('stop() keeps the lock until the engine says it is closed', async () => {
    const closed = deferred()
    const engine = stubEngine({ stop: () => closed.promise })
    const { host, deps } = mk({ load: async () => ({ createEngine: () => engine }) })
    await host.start(S)
    host.stop()
    await settle()
    expect(deps.locks.held.size).toBe(1)
    closed.ok()
    await settle()
    expect(deps.locks.held.size).toBe(0)
  })
})

describe('c31 m6 + M1: the host tells the view', () => {
  it('a revoked token stops the engine, wipes this device and leaves the signed-out note', async () => {
    const { host, engine, wiped } = mk()
    let changes = 0
    host.onChange(() => { changes++ })
    await host.start(S)
    changes = 0
    engine.out()
    await settle(); await settle()
    expect(engine.calls).toContain('stop')
    expect(wiped.length).toBe(1)
    expect(host.engine()).toBeNull()
    expect(host.note()).toBe('signed-out')
    expect(changes).toBeGreaterThan(0)
  })
  it('a start that finishes in the background fires one change', async () => {
    const { host } = mk()
    let changes = 0
    host.onChange(() => { changes++ })
    await host.start(S)
    expect(changes).toBe(1)
  })
  it('unsubscribe works', async () => {
    const { host } = mk()
    let changes = 0
    host.onChange(() => { changes++ })()
    await host.start(S)
    expect(changes).toBe(0)
  })
})

