// @vitest-environment jsdom
// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: the Matrix messenger source with a STUB engine host (no SDK, no wasm, no network). Invented people only. */
import { matrixMessenger } from '../../src/ext/matrix/matrix_view.ts'

const SESSION_KEY = 'trustweb.matrix.session'
const READ_HERE_KEY = 'trustweb.matrix.read-here'
const LAST_HS_KEY = 'trustweb.matrix.last-hs'
const session = { hs: 'https://hs.example.test', token: 'tok-invented', userId: '@ada:example.test', deviceId: 'DEV1' }

const stubHost = (over = {}) => {
  const calls = []
  return { calls, start: async () => { calls.push('start') }, stop: () => { calls.push('stop') }, engine: () => null, note: () => null, signOut: async (s) => { calls.push(['signOut', s.userId]) }, ...over }
}
const mkHooks = () => {
  const pages = []
  return { pages, toasts: [], h: { state: () => ({ people: [] }), boot: { search: '', hash: '' }, redraw: () => {}, toast: function (m) { this.toasts?.push(m) }, page: (title, body, mark) => pages.push({ title, body, mark }) } }
}
const mk = (host) => { const k = mkHooks(); return { ...k, host, src: matrixMessenger(k.h, host) } }
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('engine start', () => {
  it('starts with a session and "read here" on, once the thread list is asked for', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }))
    const { host, src } = mk(stubHost())
    expect(host.calls).toEqual([])
    await src.threads()
    expect(host.calls).toEqual(['start'])
  })
  it('does not start without "read here" or without a session', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }))
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const a = mk(stubHost()); await a.src.threads(); expect(a.host.calls).toEqual([])
    localStorage.clear(); localStorage.setItem(READ_HERE_KEY, '1')
    const b = mk(stubHost()); await b.src.threads(); expect(b.host.calls).toEqual([])
  })
})

describe('notes', () => {
  const noteText = (src) => src.extra().map((n) => n.textContent ?? '').join(' ')
  it('a second tab gets one plain line', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { src } = mk(stubHost({ note: () => 'other-tab' }))
    expect(src.extra().some((n) => n.getAttribute?.('data-matrix-engine-note') === 'other-tab')).toBe(true)
  })
  it('a failed engine gets one plain line saying why encrypted messages stay shut', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { src } = mk(stubHost({ note: () => 'failed' }))
    expect(src.extra().some((n) => n.getAttribute?.('data-matrix-engine-note') === 'failed')).toBe(true)
    expect(noteText(src)).toMatch(/encrypted/i)
  })
  it('no note while the engine is fine', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { src } = mk(stubHost())
    expect(src.extra().some((n) => n.hasAttribute?.('data-matrix-engine-note'))).toBe(false)
  })
})

describe('switches and sign-out', () => {
  const click = (root, sel) => { root.querySelector(sel).click() }
  it('switching "read here" off stops the engine', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    const { host, src } = mk(stubHost())
    const box = src.extra()[0]
    const cb = box.querySelector('[data-matrix-read-here]')
    cb.checked = false; cb.dispatchEvent(new Event('change'))
    expect(host.calls).toContain('stop')
    expect(localStorage.getItem(READ_HERE_KEY)).toBeNull()
  })
  it('sign out goes through the host (server logout + crypto store) and drops the session', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    const { host, src } = mk(stubHost())
    click(src.extra()[0], '[data-matrix-logout]')
    await flush()
    expect(host.calls).toContainEqual(['signOut', '@ada:example.test'])
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })
  it('the "switch Matrix off" button stops the engine too', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { host, src } = mk(stubHost())
    click(src.extra()[0], '[data-matrix-off]')
    expect(host.calls).toContain('stop')
  })
})

describe('sign-in', () => {
  const reply = (body, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => body })
  const fetchStub = () => vi.fn(async (url, init) => {
    if (url.includes('well-known')) return reply({}, false)
    if (url.endsWith('/login') && init?.method !== 'POST') return reply({ flows: [{ type: 'm.login.password' }] })
    return reply({ access_token: 'tok-new', user_id: '@robin:example.test', device_id: 'DEV2' })
  })
  const signIn = async (hsText) => {
    vi.stubGlobal('fetch', fetchStub())
    const { src, pages } = mk(stubHost())
    const hist = vi.spyOn(history, 'back').mockImplementation(() => {})
    src.setup()
    const root = document.createElement('div'); root.append(...pages[0].body)
    if (hsText) { const f = root.querySelector('[data-matrix-server]'); f.value = hsText }
    root.querySelector('[data-matrix-check]').click(); await flush(); await flush()
    root.querySelector('[data-matrix-user]').value = 'robin'
    root.querySelector('[data-matrix-password]').value = 'pw-invented'
    root.querySelector('[data-matrix-login]').click(); await flush(); await flush()
    hist.mockRestore()
    return root
  }
  it('a new sign-in turns "read here" on', async () => {
    await signIn('https://hs.example.test')
    expect(localStorage.getItem(READ_HERE_KEY)).toBe('1')
    expect(JSON.parse(localStorage.getItem(SESSION_KEY)).deviceId).toBe('DEV2')
  })
  it('the last server that worked is the next prefill; the default stays matrix.org', async () => {
    const fresh = mk(stubHost()); fresh.src.setup()
    const f0 = document.createElement('div'); f0.append(...fresh.pages[0].body)
    expect(f0.querySelector('[data-matrix-server]').value).toBe('https://matrix.org')
    await signIn('https://hs.example.test')
    expect(localStorage.getItem(LAST_HS_KEY)).toBe('https://hs.example.test')
    const again = mk(stubHost()); again.src.setup()
    const f1 = document.createElement('div'); f1.append(...again.pages[0].body)
    expect(f1.querySelector('[data-matrix-server]').value).toBe('https://hs.example.test')
  })
  it('a failed sign-in stores no server', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (url.includes('well-known') ? reply({}, false) : url.endsWith('/login') && init?.method !== 'POST' ? reply({ flows: [{ type: 'm.login.password' }] }) : reply({}, false))))
    const { src, pages } = mk(stubHost())
    src.setup()
    const root = document.createElement('div'); root.append(...pages[0].body)
    root.querySelector('[data-matrix-server]').value = 'https://hs.example.test'
    root.querySelector('[data-matrix-check]').click(); await flush(); await flush()
    root.querySelector('[data-matrix-login]').click(); await flush(); await flush()
    expect(localStorage.getItem(LAST_HS_KEY)).toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })
})

/* c30 matrix-rooms-live */
import { chatView } from '../../src/messenger_combined_view.ts'

const room = (id, title, lastAt, extra = {}) => ({ id, title, lastAt, unread: 0, encrypted: true, ...extra })
const engineStub = (rooms) => {
  let cb = null
  return { rooms: () => rooms, onChange: (f) => { cb = f; return () => { cb = null } }, fire: () => cb?.(), get listening() { return cb !== null } }
}
const withEngine = (rooms, hostOver = {}) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
  const engine = engineStub(rooms)
  let up = !hostOver.start // a host with its own start() only has the engine once started
  const host = stubHost({ engine: () => (up ? engine : null), ...hostOver, ...(hostOver.start ? { start: async () => { up = true; await hostOver.start() } } : {}) })
  const k = mkHooks()
  k.h.state = () => ({ people: [{ id: 'p1', peerId: 'peer-robin', channels: { matrix: '@robin:example.test' } }] })
  return { engine, host, ...k, src: matrixMessenger(k.h, host) }
}

describe('thread list from the engine', () => {
  it('rooms newest first, with the bridge network as its display name, unread and the matching person', async () => {
    const { src } = withEngine([
      room('!a:example.test', 'Old group', 100),
      room('!b:example.test', 'Robin Example', 300, { network: 'whatsapp', dmUserId: '@robin:example.test', unread: 2 }),
      room('!c:example.test', 'Book club', 200, { network: 'signal' }),
    ])
    const t = await src.threads()
    expect(t.map((x) => x.title)).toEqual(['Robin Example', 'Book club', 'Old group'])
    expect(t[0]).toMatchObject({ id: '!b:example.test', unread: 2, network: 'WhatsApp', peerId: 'peer-robin' })
    expect(t[1].network).toBe('Signal')
    expect(t[2]).not.toHaveProperty('network')
  })
  it('waits for the engine to come up before listing (start is awaited)', async () => {
    const order = []
    const { src } = withEngine([room('!a:example.test', 'One', 1)], { start: async () => { order.push('start') } })
    await src.threads(); order.push('listed')
    expect(order).toEqual(['start', 'listed'])
  })
  it('a refused engine falls back to the REST list and keeps the note', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ rooms: { join: { '!r:example.test': { state: { events: [{ type: 'm.room.name', content: { name: 'Via REST' } }] } } } } }) }))
    const { src } = withEngine([], { engine: () => null, note: () => 'failed' })
    const t = await src.threads()
    expect(t.map((x) => x.title)).toEqual(['Via REST'])
  })
})

describe('engine changes', () => {
  it('redraw the Chat list, but only while a merged list is on screen', async () => {
    const { src, engine, h } = withEngine([room('!a:example.test', 'One', 1)])
    let redraws = 0
    h.redraw = () => { redraws++ }
    await src.threads()
    expect(engine.listening).toBe(true)
    const box = document.createElement('div'); box.setAttribute('data-msg-merged', ''); document.body.append(box)
    engine.fire(); expect(redraws).toBe(0) // a tick with the same rooms changes nothing the list shows
    engine.rooms = () => [room('!a:example.test', 'One', 2)]
    box.remove()
    engine.fire(); expect(redraws).toBe(0) // changed rooms, but no merged list on screen
    document.body.append(box)
    engine.fire(); expect(redraws).toBe(1)
    box.remove()
  })
  it('subscribe once however often the list is asked for', async () => {
    const { src, engine } = withEngine([room('!a:example.test', 'One', 1)])
    let subs = 0
    const orig = engine.onChange
    engine.onChange = (f) => { subs++; return orig(f) }
    await src.threads(); await src.threads(); await src.threads()
    expect(subs).toBe(1)
  })
})

describe('combined list row', () => {
  it('shows the bridge network as a second label, none for a plain room', async () => {
    const { src } = withEngine([room('!b:example.test', 'Robin Example', 300, { network: 'whatsapp' }), room('!c:example.test', 'Plain', 200)])
    localStorage.setItem('trustweb.ui.chatSources', JSON.stringify(['trustweb', 'matrix']))
    const v = chatView({ sources: [src], trustweb: () => [], openTrustweb: () => {}, dndSince: () => undefined, redraw: () => {} })
    await flush(); await flush()
    const rows = Array.from(v.body.querySelectorAll('.src-row'))
    expect(rows.map((r) => r.getAttribute('data-msg-thread'))).toEqual(['!b:example.test', '!c:example.test'])
    expect(rows[0].querySelector('.src-net')?.textContent).toBe('WhatsApp')
    expect(rows[1].querySelector('.src-net')).toBeNull()
  })
})
