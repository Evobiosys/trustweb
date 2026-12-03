// @vitest-environment jsdom
// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: the Matrix messenger source with a STUB engine host (no SDK, no wasm, no network). Invented people only. */
import { matrixMessenger } from '../../src/ext/matrix/matrix_view.ts'
import { S } from '../../src/strings.ts'

const SESSION_KEY = 'trustweb.matrix.session'
const READ_HERE_KEY = 'trustweb.matrix.read-here'
const LAST_HS_KEY = 'trustweb.matrix.last-hs'
const session = { hs: 'https://hs.example.test', token: 'tok-invented', userId: '@ada:example.test', deviceId: 'DEV1' }

const stubHost = (over = {}) => {
  const calls = []
  return { calls, start: async () => { calls.push('start') }, stop: () => { calls.push('stop') }, engine: () => null, note: () => null, onChange: () => () => {}, reset: async () => { calls.push('reset') }, signOut: async (s) => { calls.push(['signOut', s.userId]) }, ...over }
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
    const a = mk(stubHost()); await a.src.threads(); expect(a.host.calls).not.toContain('start')
    localStorage.clear(); localStorage.setItem(READ_HERE_KEY, '1')
    const b = mk(stubHost()); await b.src.threads(); expect(b.host.calls).not.toContain('start')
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
  return { synced: () => true, rooms: () => rooms, onChange: (f) => { cb = f; return () => { cb = null } }, fire: () => cb?.(), get listening() { return cb !== null } }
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
  it('M1: the list never waits for the engine: the REST rows come at once while the engine starts in the background', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ rooms: { join: { '!r:example.test': { state: { events: [{ type: 'm.room.name', content: { name: 'Via REST' } }] } } } } }) }))
    let release
    const started = []
    const { src, engine } = withEngine([room('!a:example.test', 'One', 1)], { start: () => new Promise((r) => { started.push(1); release = r }) })
    engine.synced = () => false
    const t = await src.threads() // resolves although start() is still pending
    expect(t.map((x) => x.title)).toEqual(['Via REST'])
    expect(started).toHaveLength(1)
    release()
  })
  it('M1: the engine rows replace the REST rows only once the first sync is in', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ rooms: { join: { '!r:example.test': { state: { events: [{ type: 'm.room.name', content: { name: 'Via REST' } }] } } } } }) }))
    const { src, engine } = withEngine([room('!a:example.test', 'One', 1)])
    let synced = false
    engine.synced = () => synced
    expect((await src.threads()).map((x) => x.title)).toEqual(['Via REST'])
    synced = true
    expect((await src.threads()).map((x) => x.title)).toEqual(['One'])
  })
  it('a refused engine falls back to the REST list and keeps the note', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ rooms: { join: { '!r:example.test': { state: { events: [{ type: 'm.room.name', content: { name: 'Via REST' } }] } } } } }) }))
    const { src } = withEngine([], { engine: () => null, note: () => 'failed' })
    const t = await src.threads()
    expect(t.map((x) => x.title)).toEqual(['Via REST'])
  })
})

describe('engine changes (M6: in place, throttled)', () => {
  const ids = (box) => Array.from(box.querySelectorAll('.src-row')).map((r) => r.getAttribute('data-msg-thread'))
  const onScreen = async (rooms, { synced = true } = {}) => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ rooms: { join: { '!rest:example.test': { state: { events: [{ type: 'm.room.name', content: { name: 'Via REST' } }] } } } } }) }))
    const w = withEngine(rooms)
    const state = { synced }
    w.engine.synced = () => state.synced
    w.state = state
    localStorage.setItem('trustweb.ui.chatSources', JSON.stringify(['trustweb', 'matrix']))
    const redraws = { n: 0 }
    w.h.redraw = () => { redraws.n++; void w.src.threads() } // the real redraw asks the list again
    const v = chatView({ sources: [w.src], trustweb: () => [], openTrustweb: () => {}, dndSince: () => undefined, redraw: () => {} })
    document.body.append(v.body)
    await flush(); await flush()
    return { ...w, redraws, box: v.body }
  }
  afterEach(() => { document.body.replaceChildren(); vi.useRealTimers() })
  it('a new message in a room that stays in place patches that row only: no redraw', async () => {
    const { engine, redraws, box } = await onScreen([room('!a:example.test', 'One', 300), room('!b:example.test', 'Two', 200)])
    const rowA = box.querySelector('[data-msg-thread="!a:example.test"]')
    engine.rooms = () => [room('!a:example.test', 'One renamed', 400, { unread: 3 }), room('!b:example.test', 'Two', 200)]
    engine.fire()
    expect(redraws.n).toBe(0)
    expect(box.querySelector('[data-msg-thread="!a:example.test"]')).toBe(rowA) // the same node, updated
    expect(rowA.querySelector('.who b').textContent).toBe('One renamed')
    expect(rowA.querySelector('.dot')).not.toBeNull()
  })
  it('a read room drops its unread dot in place', async () => {
    const { engine, redraws, box } = await onScreen([room('!a:example.test', 'One', 300, { unread: 2 })])
    expect(box.querySelector('.dot')).not.toBeNull()
    engine.rooms = () => [room('!a:example.test', 'One', 300, { unread: 0 })]
    engine.fire()
    expect(redraws.n).toBe(0)
    expect(box.querySelector('.dot')).toBeNull()
  })
  it('a changed set or order redraws, at most once a second', async () => {
    const { engine, redraws } = await onScreen([room('!a:example.test', 'One', 300), room('!b:example.test', 'Two', 200)])
    vi.useFakeTimers()
    engine.rooms = () => [room('!a:example.test', 'One', 300), room('!b:example.test', 'Two', 400)] // order changed
    engine.fire(); expect(redraws.n).toBe(1)
    engine.rooms = () => [room('!a:example.test', 'One', 500), room('!b:example.test', 'Two', 400)]
    engine.fire(); engine.fire(); expect(redraws.n).toBe(1) // the second change inside a second waits
    vi.advanceTimersByTime(999); expect(redraws.n).toBe(1)
    vi.advanceTimersByTime(2); expect(redraws.n).toBe(2)
    engine.rooms = () => [room('!a:example.test', 'One', 500), room('!b:example.test', 'Two', 400), room('!c:example.test', 'New', 1)] // a new room
    engine.fire(); expect(redraws.n).toBe(2)
    vi.advanceTimersByTime(1001); expect(redraws.n).toBe(3)
  })
  it('an open "Matrix account" or source menu is never snapped shut: the redraw waits until it is closed', async () => {
    const { engine, redraws, box, state } = await onScreen([room('!a:example.test', 'One', 1)], { synced: false })
    const details = document.createElement('details'); details.setAttribute('data-matrix-account', ''); details.open = true; box.append(details)
    vi.useFakeTimers()
    state.synced = true
    engine.fire()
    expect(redraws.n).toBe(0)
    vi.advanceTimersByTime(3000); expect(redraws.n).toBe(0) // still open: still waiting
    details.open = false
    vi.advanceTimersByTime(1100); expect(redraws.n).toBe(1)
    const pill = document.createElement('button'); pill.setAttribute('data-chat-source-pill', ''); pill.setAttribute('aria-expanded', 'true'); document.body.append(pill)
    engine.rooms = () => [room('!a:example.test', 'One', 1), room('!b:example.test', 'Two', 2)]
    vi.advanceTimersByTime(1100); engine.fire()
    expect(redraws.n).toBe(1)
    pill.setAttribute('aria-expanded', 'false')
    vi.advanceTimersByTime(1100); expect(redraws.n).toBe(2)
  })
  it('no merged list on screen: nothing redraws', async () => {
    const { engine, redraws, box } = await onScreen([room('!a:example.test', 'One', 1)])
    box.remove()
    engine.rooms = () => [room('!a:example.test', 'One', 1), room('!b:example.test', 'Two', 2)]
    engine.fire()
    expect(redraws.n).toBe(0)
  })
  it('subscribe once however often the list is asked for', async () => {
    const { src, engine } = withEngine([room('!a:example.test', 'One', 1)])
    let subs = 0
    const orig = engine.onChange
    engine.onChange = (f) => { subs++; return orig(f) }
    await src.threads(); await src.threads(); await src.threads()
    expect(subs).toBe(1)
  })
  it('the first sync arriving redraws once (the REST rows give way to the engine rows); ticks before it change nothing', async () => {
    const { engine, redraws, box, state } = await onScreen([room('!a:example.test', 'One', 1)], { synced: false })
    expect(ids(box)).toEqual(['!rest:example.test'])
    engine.fire(); engine.fire()
    expect(redraws.n).toBe(0)
    state.synced = true
    engine.fire()
    expect(redraws.n).toBe(1)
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

/* c30 matrix-room-read */
const msg = (id, at, over = {}) => ({ id, sender: '@robin:example.test', senderName: 'Robin Example', at, kind: 'text', text: `text ${id}`, mine: false, ...over })
const roomEngine = (initial, over = {}) => {
  let cb = null
  let list = initial
  const e = {
    synced: () => true,
    rooms: () => [room('!r:example.test', 'Book club', 5, { encrypted: true })],
    timeline: () => list,
    set: (l) => { list = l },
    loadEarlier: vi.fn(async () => false),
    verifyState: async () => ({ crossSigningOnAccount: true, deviceVerified: false, backup: 'available' }),
    onChange: (f) => { cb = f; return () => { cb = null } },
    fire: () => cb?.(),
    get listening() { return cb !== null },
    ...over,
  }
  return e
}
const openRoom = async (engine) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
  const k = mkHooks()
  const host = stubHost({ engine: () => engine })
  const src = matrixMessenger(k.h, host)
  await src.threads()
  src.open('!r:example.test')
  const page = k.pages.at(-1)
  const root = document.createElement('div'); root.append(...page.body); document.body.append(root)
  await flush()
  return { page, root, src, host }
}
const lines = (root) => Array.from(root.querySelectorAll('.msg-line'))

describe('room page from the engine', () => {
  afterEach(() => { document.body.replaceChildren() })
  it('shows the decrypted timeline oldest first, with sender names and own messages marked', async () => {
    const e = roomEngine([msg('$1', 1), msg('$2', 2, { sender: '@ada:example.test', senderName: 'Ada Example', mine: true, text: 'reply' })])
    const { root, page } = await openRoom(e)
    expect(page.mark).toBe('matrix-room')
    expect(page.title).toBe('Book club')
    const l = lines(root)
    expect(l.map((n) => n.textContent)).toEqual(['Robin Example text $1', 'Ada Example reply'])
    expect(l[0].classList.contains('mine')).toBe(false)
    expect(l[1].classList.contains('mine')).toBe(true)
  })
  it('media is a labelled placeholder, a notice is quiet, an unreadable message is the encrypted italic', async () => {
    const e = roomEngine([msg('$1', 1, { kind: 'media', text: 'IMG_1.jpg' }), msg('$2', 2, { kind: 'notice', text: 'bridge connected' }), msg('$3', 3, { kind: 'undecryptable', text: '' })])
    const { root } = await openRoom(e)
    const l = lines(root)
    expect(l[0].textContent).toContain('IMG_1.jpg')
    expect(l[0].querySelector('a')).toBeNull()
    expect(l[1].querySelector('i')?.textContent).toBe('bridge connected')
    expect(l[2].querySelector('i')?.textContent).toBe(S.matrix.encrypted)
  })
  it('the verify hint shows only while something is unreadable AND this device is not verified', async () => {
    const hint = (root) => { const n = root.querySelector('.verify-hint'); return n && !n.hidden ? n : null }
    const unread = [msg('$1', 1, { kind: 'undecryptable', text: '' })]
    expect(hint((await openRoom(roomEngine(unread))).root)).not.toBeNull()
    document.body.replaceChildren()
    const verified = roomEngine(unread, { verifyState: async () => ({ crossSigningOnAccount: true, deviceVerified: true, backup: 'restored' }) })
    expect(hint((await openRoom(verified)).root)).toBeNull()
    document.body.replaceChildren()
    expect(hint((await openRoom(roomEngine([msg('$1', 1)]))).root)).toBeNull()
  })
  it('"Earlier messages" loads more and goes away when nothing is left', async () => {
    const e = roomEngine([msg('$1', 1)], { loadEarlier: vi.fn(async () => false) })
    const { root } = await openRoom(e)
    const btn = root.querySelector('.earlier-btn')
    expect(btn).not.toBeNull()
    btn.click(); await flush()
    expect(e.loadEarlier).toHaveBeenCalledWith('!r:example.test')
    expect(root.querySelector('.earlier-btn')).toBeNull()
  })
  it('"Earlier messages" stays while more are left', async () => {
    const e = roomEngine([msg('$1', 1)], { loadEarlier: vi.fn(async () => true) })
    const { root } = await openRoom(e)
    root.querySelector('.earlier-btn').click(); await flush()
    expect(root.querySelector('.earlier-btn')).not.toBeNull()
  })
  it('a new message appears without a reload; the subscription ends with the page', async () => {
    const e = roomEngine([msg('$1', 1)])
    const { root } = await openRoom(e)
    expect(lines(root)).toHaveLength(1)
    e.set([msg('$1', 1), msg('$2', 2, { text: 'hello 2' })]); e.fire(); await flush()
    expect(lines(root).map((n) => n.textContent)).toEqual(['Robin Example text $1', 'Robin Example hello 2'])
    root.remove()
    e.fire(); await flush()
    expect(e.listening).toBe(false)
  })
  it('scroll: stays at the bottom when it was at the bottom, keeps its place otherwise', async () => {
    const e = roomEngine([msg('$1', 1)])
    const { root } = await openRoom(e)
    const sc = root.querySelector('.scroll')
    const height = () => 900 + 100 * root.querySelectorAll('.msg-line').length // each line is 100 px tall
    Object.defineProperty(sc, 'scrollHeight', { get: height, configurable: true })
    Object.defineProperty(sc, 'clientHeight', { value: 500, configurable: true })
    sc.scrollTop = height() - 500 // at the bottom
    e.set([msg('$1', 1), msg('$2', 2)]); e.fire(); await flush()
    expect(sc.scrollTop).toBe(height())
    sc.scrollTop = 100 // reading older text
    e.set([msg('$1', 1), msg('$2', 2), msg('$3', 3)]); e.fire(); await flush()
    expect(sc.scrollTop).toBe(100)
  })
  it('without the engine the room page stays the REST one', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ chunk: [] }) }))
    const k = mkHooks()
    const src = matrixMessenger(k.h, stubHost({ note: () => 'failed' }))
    src.open('!r:example.test')
    expect(k.pages.at(-1).mark).toBe('matrix-room')
    const root = document.createElement('div'); root.append(...k.pages.at(-1).body)
    await flush(); await flush()
    expect(root.querySelector('.earlier-btn')).toBeNull()
    expect(root.textContent).toContain(S.matrix.noText)
  })
})

/* c30 matrix-verify */
const KEY = 'EsTc 1Fgh Jk2m NpQr StUv WxYz 3456 789A BCDE FGHJ'
const verifyEngine = (over = {}) => {
  let state = { crossSigningOnAccount: true, deviceVerified: false, backup: 'available' }
  return {
    synced: () => true, rooms: () => [], timeline: () => [], onChange: () => () => {}, verifyState: async () => state,
    verifyWithRecoveryKey: vi.fn(async () => { state = { ...state, deviceVerified: true, backup: 'restored' }; return { ok: true, restored: 42 } }),
    ...over,
  }
}
const details = async (engine) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
  const k = mkHooks()
  const src = matrixMessenger(k.h, stubHost({ engine: () => engine }))
  const root = document.createElement('div'); root.append(...src.extra()); document.body.append(root)
  await flush()
  return { root, src }
}
const q = (root, name) => root.querySelector(`.${name}`)
const type = (root, v) => { q(root, 'verify-key').value = v }

describe('verify this device', () => {
  afterEach(() => { document.body.replaceChildren() })
  it('states whether this device is verified', async () => {
    const a = await details(verifyEngine())
    expect(q(a.root, 'verify-state').textContent).toBe(S.matrix.verifyNo)
    document.body.replaceChildren()
    const b = await details(verifyEngine({ verifyState: async () => ({ crossSigningOnAccount: true, deviceVerified: true, backup: 'restored' }) }))
    expect(q(b.root, 'verify-state').textContent).toBe(S.matrix.verifyYes)
  })
  it('the key field is no password-manager or spell-check target', async () => {
    const { root } = await details(verifyEngine())
    const f = q(root, 'verify-key')
    expect(f.getAttribute('autocomplete')).toBe('off')
    expect(f.getAttribute('spellcheck')).toBe('false')
    expect(f.getAttribute('autocapitalize')).toBe('none')
    expect(f.getAttribute('autocorrect')).toBe('off')
    expect(f.getAttribute('data-lpignore')).toBe('true')
    expect(f.hasAttribute('data-1p-ignore')).toBe(true)
    expect(f.hasAttribute('data-bwignore')).toBe(true)
    expect(f.hasAttribute('name')).toBe(false)
  })
  it('m10: the key is masked, with a Show toggle; it is cleared when the page is left', async () => {
    const { root } = await details(verifyEngine())
    const f = q(root, 'verify-key')
    expect(f.type).toBe('password')
    const toggle = root.querySelector('[data-matrix-verify-show]')
    expect(toggle.textContent).toBe(S.matrix.verifyShow)
    toggle.click(); expect(f.type).toBe('text'); expect(toggle.textContent).toBe(S.matrix.verifyHide)
    toggle.click(); expect(f.type).toBe('password')
    f.value = KEY
    window.dispatchEvent(new Event('pagehide'))
    expect(f.value).toBe('')
  })
  it('a good key verifies, shows the count, clears the field, and is stored nowhere', async () => {
    const e = verifyEngine()
    const { root } = await details(e)
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(e.verifyWithRecoveryKey).toHaveBeenCalledWith(KEY, expect.any(Function))
    expect(q(root, 'verify-key').value).toBe('')
    expect(q(root, 'verify-state').textContent).toBe(S.matrix.verifyYes)
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyRestored(42))
    const dump = JSON.stringify([{ ...localStorage }, { ...sessionStorage }])
    expect(dump).not.toContain('EsTc')
    expect(dump).not.toContain('FGHJ')
  })
  it('a wrong key: plain error, state unchanged, field cleared', async () => {
    const e = verifyEngine({ verifyWithRecoveryKey: vi.fn(async () => ({ ok: false, reason: 'bad-key' })) })
    const { root } = await details(e)
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyBadKey)
    expect(q(root, 'verify-state').textContent).toBe(S.matrix.verifyNo)
    expect(q(root, 'verify-key').value).toBe('')
  })
  it('an account without recovery points to Element first, with a link', async () => {
    const { root } = await details(verifyEngine({ verifyWithRecoveryKey: vi.fn(async () => ({ ok: false, reason: 'no-recovery' })) }))
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(q(root, 'verify-result').textContent).toContain(S.matrix.verifyNoRecovery)
    expect(q(root, 'verify-result').querySelector('a')?.getAttribute('href')).toMatch(/^https:\/\/element\.io\//)
  })
  it('m5: a later step failing is its own plain line, never "wrong key"', async () => {
    const { root } = await details(verifyEngine({ verifyWithRecoveryKey: vi.fn(async () => ({ ok: false, reason: 'failed' })) }))
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyFailed)
    expect(S.matrix.verifyFailed).not.toBe(S.matrix.verifyBadKey)
  })
  it('m11: a large backup shows its progress count while it restores', async () => {
    let report, release
    const e = verifyEngine({ verifyWithRecoveryKey: vi.fn((_k, onProgress) => new Promise((r) => { report = onProgress; release = r })) })
    const { root } = await details(e)
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush()
    report(120, 560)
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyProgress(120, 560))
    expect(S.matrix.verifyProgress(120, 560)).toContain('120')
    release({ ok: true, restored: 560 }); await flush(); await flush()
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyRestored(560))
  })
  it('m13: the no-recovery link says what it opens (a download page)', async () => {
    const { root } = await details(verifyEngine({ verifyWithRecoveryKey: vi.fn(async () => ({ ok: false, reason: 'no-recovery' })) }))
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    const a = q(root, 'verify-result').querySelector('a')
    expect(a.getAttribute('href')).toMatch(/element\.io\/download/)
    expect(a.textContent).toMatch(/download/i)
    expect(a.textContent).not.toMatch(/^open/i)
  })
  it('no connection: its own plain error', async () => {
    const { root } = await details(verifyEngine({ verifyWithRecoveryKey: vi.fn(async () => ({ ok: false, reason: 'network' })) }))
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyNetwork)
  })
  it('an empty field asks for the key and calls nothing', async () => {
    const e = verifyEngine()
    const { root } = await details(e)
    q(root, 'verify-btn').click(); await flush()
    expect(e.verifyWithRecoveryKey).not.toHaveBeenCalled()
    expect(q(root, 'verify-result').textContent).toBe(S.matrix.verifyEmpty)
  })
  it('the button is off while the check runs', async () => {
    let release
    const e = verifyEngine({ verifyWithRecoveryKey: vi.fn(() => new Promise((r) => { release = r })) })
    const { root } = await details(e)
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush()
    expect(q(root, 'verify-btn').disabled).toBe(true)
    q(root, 'verify-btn').click()
    expect(e.verifyWithRecoveryKey).toHaveBeenCalledTimes(1)
    release({ ok: false, reason: 'network' }); await flush(); await flush()
    expect(q(root, 'verify-btn').disabled).toBe(false)
  })
  it('the info button says what the key is and that TrustWeb never stores it', async () => {
    const { root } = await details(verifyEngine())
    const hint = q(root, 'verify-info')
    expect(hint.hidden).toBe(true)
    q(root, 'verify-info-btn').click()
    expect(hint.hidden).toBe(false)
    expect(hint.textContent).toBe(S.matrix.verifyInfo)
    expect(S.matrix.verifyInfo).toMatch(/never stores/i)
  })
  it('nothing to verify with while the engine is not running', async () => {
    const { root } = await details(null)
    expect(q(root, 'verify-key')).toBeNull()
  })
})

describe('verify as the last setup step', () => {
  const reply = (body, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => body })
  const drive = async (host) => {
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (url.includes('well-known')) return reply({}, false)
      if (url.endsWith('/login') && init?.method !== 'POST') return reply({ flows: [{ type: 'm.login.password' }] })
      return reply({ access_token: 'tok-new', user_id: '@robin:example.test', device_id: 'DEV2' })
    }))
    const k = mkHooks()
    const src = matrixMessenger(k.h, host)
    const back = vi.spyOn(history, 'back').mockImplementation(() => {})
    src.setup()
    const root = document.createElement('div'); root.append(...k.pages[0].body)
    root.querySelector('.field').value = 'https://hs.example.test'
    root.querySelector('.btn').click(); await flush(); await flush()
    root.querySelector('input[autocomplete=username]').value = 'robin'
    root.querySelector('input[type=password]').value = 'pw-invented'
    Array.from(root.querySelectorAll('.btn')).find((b) => b.hasAttribute('data-matrix-login')).click()
    await flush(); await flush(); await flush()
    return { root, back }
  }
  it('after sign-in the engine starts and the verify field shows, with Done', async () => {
    let up = false
    const engine = verifyEngine()
    const host = stubHost({ start: async () => { up = true }, engine: () => (up ? engine : null) })
    const { root, back } = await drive(host)
    expect(q(root, 'verify-key')).not.toBeNull()
    expect(back).not.toHaveBeenCalled()
    Array.from(root.querySelectorAll('.btn')).find((b) => b.hasAttribute('data-matrix-done')).click()
    expect(back).toHaveBeenCalled()
  })
  it('an engine that cannot start skips the step: back to Chat as before', async () => {
    const { root, back } = await drive(stubHost({ note: () => 'failed' }))
    expect(q(root, 'verify-key')).toBeNull()
    expect(back).toHaveBeenCalled()
  })
})


/* c31 matrix-review-fixes */
describe('c31 notes: loading, other tab, failed, signed out', () => {
  const noteOf = (src, kind) => src.extra().find((n) => n.getAttribute?.('data-matrix-engine-note') === kind)
  it('M1: while the first sync runs one quiet line says so; it is gone once synced', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    let synced = false
    const engine = { synced: () => synced, rooms: () => [], timeline: () => [], onChange: () => () => {}, verifyState: async () => ({ crossSigningOnAccount: true, deviceVerified: false, backup: 'none' }) }
    const { src } = mk(stubHost({ engine: () => engine }))
    expect(noteOf(src, 'loading')?.textContent).toBe(S.matrix.noteLoading)
    synced = true
    expect(noteOf(src, 'loading')).toBeUndefined()
  })
  it('m7: a failed reader offers one "Try again" control that starts it again', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    const { src, host } = mk(stubHost({ note: () => 'failed' }))
    const note = noteOf(src, 'failed')
    const retry = note.querySelector('[data-matrix-retry]')
    expect(retry.textContent).toBe(S.matrix.retry)
    retry.click(); await flush()
    expect(host.calls).toContain('start')
  })
  it('m7: the other-tab note needs no control (this tab takes over by itself)', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { src } = mk(stubHost({ note: () => 'other-tab' }))
    expect(noteOf(src, 'other-tab').querySelector('[data-matrix-retry]')).toBeNull()
  })
  it('m6: the server ending the session clears it locally, says so in one line and offers to sign in again', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session)); localStorage.setItem(READ_HERE_KEY, '1')
    let note = null, cb = null
    const k = mkHooks()
    const host = stubHost({ note: () => note, onChange: (f) => { cb = f; return () => {} } })
    const src = matrixMessenger(k.h, host)
    note = 'signed-out'; cb()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(src.status()).toBe('needs-setup')
    const line = noteOf(src, 'signed-out')
    expect(line.textContent).toContain(S.matrix.noteSignedOut)
    expect(S.matrix.noteSignedOut).toBe('Signed out by the server. Sign in again.')
    line.querySelector('[data-matrix-signin-again]').click()
    expect(k.pages.at(-1).mark).toBe('matrix-setup')
  })
  it('a host change redraws Chat only while the merged list is on screen', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    let cb = null
    const k = mkHooks(); let n = 0; k.h.redraw = () => { n++ }
    matrixMessenger(k.h, stubHost({ onChange: (f) => { cb = f; return () => {} } }))
    cb(); expect(n).toBe(0)
    const box = document.createElement('div'); box.setAttribute('data-msg-merged', ''); document.body.append(box)
    cb(); expect(n).toBe(1)
    box.remove()
  })
})

describe('c31 M4/M5: boot cleanup', () => {
  it('no stored session at start: whatever crypto is left on this device is wiped', () => {
    const { host } = mk(stubHost())
    expect(host.calls).toContain('reset')
  })
  it('a stored session: nothing is wiped at start', () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    const { host } = mk(stubHost())
    expect(host.calls).not.toContain('reset')
  })
})

describe('c31 M3: read-here off', () => {
  it('threads() does not start an engine while read here is off', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }))
    const { host, src } = mk(stubHost())
    await src.threads()
    expect(host.calls).not.toContain('start')
  })
})
