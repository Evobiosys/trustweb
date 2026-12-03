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

/* c30 matrix-room-read */
const msg = (id, at, over = {}) => ({ id, sender: '@robin:example.test', senderName: 'Robin Example', at, kind: 'text', text: `text ${id}`, mine: false, ...over })
const roomEngine = (initial, over = {}) => {
  let cb = null
  let list = initial
  const e = {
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
    rooms: () => [], timeline: () => [], onChange: () => () => {}, verifyState: async () => state,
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
    expect(f.type).toBe('text')
  })
  it('a good key verifies, shows the count, clears the field, and is stored nowhere', async () => {
    const e = verifyEngine()
    const { root } = await details(e)
    type(root, KEY)
    q(root, 'verify-btn').click(); await flush(); await flush()
    expect(e.verifyWithRecoveryKey).toHaveBeenCalledWith(KEY)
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
