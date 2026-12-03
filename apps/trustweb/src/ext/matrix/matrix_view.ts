// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** Matrix module (wave 27, msg-matrix): the messenger source, the one setup page and the read-only room page. DOM + localStorage. */
import { el } from '../../../../demo/src/ui/dom'
import { ICONS } from '../../icons'
import { browserOpenEnv, openLocalFirst } from '../../messenger_links'
import { patchThreadRow, setSourceOff } from '../../messenger_combined_view'
import { S } from '../../strings'
import type { ExtHooks, MessengerSource, ThreadSummary } from '../registry'
import { DEFAULT_HOMESERVER, ELEMENT_LINK, elementXUri, loginTokenFrom, matchPeer, normalizeHomeserver, parseMessages, parseSession, parseSync, pickLogin, ssoRedirectUrl, type MatrixSession } from './matrix'
import { createClient } from './matrix_io'
import { browserEngineHost, type EngineHost } from './matrix_engine_host' // c30 matrix-engine
import { networkLabel } from './matrix_engine_map' // c30 matrix-rooms-live
import { LAST_HS_KEY, PENDING_KEY, READ_HERE_KEY, SESSION_KEY } from './matrix_engine_names' // c31: the keys live with the wipe (M5)
import type { EngineMsg, MatrixEngine } from './matrix_engine_types' // c30 matrix-rooms-live

const REDRAW_MS = 1000 // c31 M6: the Chat list redraws at most once a second
/** Where Element X is installed from, for servers whose login TrustWeb can't do. */
const ELEMENT_X_LINK = 'https://element.io/download'

const T = S.matrix
const client = createClient((url, init) => fetch(url, init))

const loadSession = (): MatrixSession | null => parseSession(localStorage.getItem(SESSION_KEY))
const keepSession = (s: MatrixSession): void => localStorage.setItem(SESSION_KEY, JSON.stringify(s))

function info(text: string, label: string, hintClass = '', btnClass = ''): Node[] {
  const hint = el('p', { class: ('info-hint ' + hintClass).trim(), hidden: true }, [text])
  const btn = el('button', { class: ('info ' + btnClass).trim(), type: 'button', 'aria-label': label, onclick: (e: Event) => { e.preventDefault(); hint.hidden = !hint.hidden } })
  btn.innerHTML = ICONS.info
  return [btn, hint]
}

/** The code Element X takes (a matrix: address), readable and one tap to copy, for when the button cannot open the app. */
function codeField(target: string, toast: (m: string) => void): HTMLElement {
  const box = el('input', { class: 'field', readonly: '', value: elementXUri(target), 'aria-label': T.code, 'data-matrix-code': '' }) as HTMLInputElement
  return el('div', { class: 'row' }, [box, el('button', { class: 'btn btn-ghost btn-sm', 'data-matrix-copy': '', onclick: () => { void navigator.clipboard?.writeText(box.value).then(() => toast(T.copied), () => { box.select(); toast(box.value) }) } }, [T.copy])])
}

/** c30 matrix-engine: a new sign-in is why one signs in now, so reading here is on; the server is remembered for the next prefill. Existing sessions keep their setting. */
const adopt = (s: MatrixSession): void => { keepSession(s); localStorage.setItem(READ_HERE_KEY, '1'); localStorage.setItem(LAST_HS_KEY, s.hs) }

export function matrixMessenger(h: ExtHooks, host: EngineHost = browserEngineHost((id) => { const cur = loadSession(); if (cur) keepSession({ ...cur, deviceId: id }) })): MessengerSource {
  let cache: ThreadSummary[] = []

  /** Back from the SSO page: ?loginToken=... plus the server we sent them to. */
  const token = loginTokenFrom(h.boot.search)
  const pendingHs = localStorage.getItem(PENDING_KEY)
  if (token && pendingHs) {
    localStorage.removeItem(PENDING_KEY)
    const u = new URL(location.href); u.searchParams.delete('loginToken')
    history.replaceState(history.state, '', u.pathname + u.search + u.hash)
    void client.loginToken(pendingHs, token).then((s) => { adopt(s); h.redraw() }, () => h.toast(T.signInFailed))
  }

  const chatOn = (): boolean => !!document.querySelector('[data-msg-merged]')
  const fromEngine = (e: MatrixEngine): ThreadSummary[] => e.rooms().map((r) => { const peerId = r.dmUserId ? matchPeer(r.dmUserId, h.state().people) : undefined; return { id: r.id, title: r.title, lastAt: r.lastAt, unread: r.unread, ...(peerId ? { peerId } : {}), ...(r.network ? { network: networkLabel(r.network) } : {}) } }).sort((a, b) => b.lastAt - a.lastAt)

  /** c30 matrix-rooms-live: one subscription per engine. c31 M6: the whole list redraws only when the SET or ORDER of rooms changes, at most once a second;
   * a new message in a room that stays where it is patches that row in place. Nothing happens before the first sync (the REST rows are on screen until then). */
  let watched: MatrixEngine | null = null
  let unwatch: (() => void) | null = null
  let shown = ''
  let lastRedraw = 0
  let redrawTimer: ReturnType<typeof setTimeout> | undefined
  const orderOf = (e: MatrixEngine): string => (e.synced() ? fromEngine(e).map((t) => t.id).join('\n') : '')
  /** An open "Matrix account" or source menu would snap shut (and a verify result line vanish) on a redraw: wait until they are closed. */
  const busy = (): boolean => !!document.querySelector('[data-matrix-account][open], [data-chat-source-pill][aria-expanded="true"]')
  const redrawList = (): void => {
    if (redrawTimer) return
    const go = (): void => {
      redrawTimer = undefined
      if (!chatOn()) return
      if (busy()) { redrawTimer = setTimeout(go, REDRAW_MS); return }
      lastRedraw = Date.now(); h.redraw()
    }
    const wait = lastRedraw + REDRAW_MS - Date.now()
    if (wait <= 0) go(); else redrawTimer = setTimeout(go, wait)
  }
  const watch = (e: MatrixEngine): void => {
    shown = orderOf(e)
    if (watched === e) return
    unwatch?.()
    watched = e
    unwatch = e.onChange(() => {
      if (!chatOn() || !e.synced()) return
      if (orderOf(e) !== shown) { redrawList(); return }
      cache = fromEngine(e)
      for (const t of cache) patchThreadRow(document, 'matrix', t)
    })
  }
  /** c31: the host changed in the background (a start finished, another tab let go, the server ended the session). */
  host.onChange(() => {
    if (host.note() === 'signed-out') localStorage.removeItem(SESSION_KEY) // m6: the session is gone locally
    const e = host.engine()
    if (e) watch(e)
    redrawList()
  })
  if (!loadSession()) void host.reset() // M4: no session, so no crypto database may linger on this device

  /** c30 matrix-verify: state line, one field for the recovery key, one button. The key is read from the field for the one call and the field is cleared after it (H5); it is never stored. */
  const verifyBlock = (engine: MatrixEngine): HTMLElement => {
    const state = el('p', { class: 'meta verify-state', 'data-matrix-verify-state': '' })
    const result = el('p', { class: 'meta verify-result', role: 'status', 'data-matrix-verify-result': '' })
    // m10: masked (a Show toggle), no password-manager target (no name attribute either), cleared after every attempt and when the page is left.
    const field = el('input', { class: 'field verify-key', type: 'password', 'aria-label': T.verifyKey, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'none', autocorrect: 'off', 'data-lpignore': 'true', 'data-1p-ignore': '', 'data-bwignore': '', 'data-form-type': 'other', 'data-matrix-verify-key': '' }) as HTMLInputElement
    const show = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-matrix-verify-show': '', onclick: () => { const on = field.type === 'password'; field.type = on ? 'text' : 'password'; show.textContent = on ? T.verifyHide : T.verifyShow } }, [T.verifyShow])
    const clear = (): void => { field.value = ''; if (!field.isConnected) { window.removeEventListener('pagehide', clear); document.removeEventListener('visibilitychange', onHide) } }
    const onHide = (): void => { if (document.visibilityState === 'hidden') clear() }
    window.addEventListener('pagehide', clear)
    document.addEventListener('visibilitychange', onHide)
    const btn = el('button', { class: 'btn verify-btn', 'data-matrix-verify': '' }, [T.verifyBtn]) as HTMLButtonElement
    const refresh = (): void => { void engine.verifyState().then((v) => { state.textContent = v.deviceVerified ? T.verifyYes : T.verifyNo }, () => { state.textContent = '' }) }
    btn.addEventListener('click', () => {
      if (btn.disabled) return
      const key = field.value
      if (!key.trim()) { result.textContent = T.verifyEmpty; return }
      btn.disabled = true; result.textContent = T.checking
      void engine.verifyWithRecoveryKey(key, (done, total) => { result.textContent = T.verifyProgress(done, total) }).then((r) => {
        result.replaceChildren(...(r.ok ? [T.verifyRestored(r.restored)] : r.reason === 'no-recovery' ? [T.verifyNoRecovery + ' ', el('a', { href: ELEMENT_X_LINK, target: '_blank', rel: 'noopener', 'data-matrix-element-x': '' }, [T.elementX])] : [r.reason === 'network' ? T.verifyNetwork : r.reason === 'failed' ? T.verifyFailed : T.verifyBadKey]))
      }, () => { result.textContent = T.verifyNetwork }).finally(() => { field.value = ''; btn.disabled = false; refresh() })
    })
    refresh()
    return el('div', { class: 'matrix-verify', 'data-matrix-verify-block': '' }, [state, el('p', {}, [T.verifyKey, ...info(T.verifyInfo, T.verifyInfoLabel, 'verify-info', 'verify-info-btn')]), el('div', { class: 'row' }, [field, show]), btn, result])
  }

  /** c30 matrix-room-read: the decrypted timeline, oldest first, live; the scroll stays where the reader is. */
  const readEngineRoom = (engine: MatrixEngine, id: string, scroller: HTMLElement, list: HTMLElement): void => {
    const hint = el('p', { class: 'meta verify-hint', 'data-matrix-verify-hint': '', hidden: true }, [T.verifyHint])
    const earlier = scroller.querySelector('.earlier-btn') as HTMLElement
    const line = (m: EngineMsg): HTMLElement => el('p', { class: 'msg-line' + (m.mine ? ' mine' : '') + (m.failed ? ' failed' : ''), 'data-matrix-msg': m.id }, [
      el('b', {}, [m.senderName + ' ']),
      m.kind === 'undecryptable' ? el('i', {}, [T.encrypted]) : m.kind === 'notice' ? el('i', {}, [m.text]) : m.kind === 'media' ? T.attachment(m.text) : m.text,
    ])
    const paint = (keep: 'bottom' | 'place' | null): void => {
      const ms = engine.timeline(id)
      const wasBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40
      const above = scroller.scrollHeight - scroller.scrollTop
      list.replaceChildren(...(ms.length ? ms.map(line) : [el('p', { class: 'empty' }, [engine.synced() ? T.noText : S.msgLoading])]))
      if (keep === 'bottom' || (keep === null && wasBottom)) scroller.scrollTop = scroller.scrollHeight
      else if (keep === 'place') scroller.scrollTop = scroller.scrollHeight - above
      void engine.verifyState().then((v) => { hint.hidden = v.deviceVerified || !ms.some((m) => m.kind === 'undecryptable') })
    }
    scroller.insertBefore(hint, list)
    earlier.addEventListener('click', () => { void engine.loadEarlier(id).then((more) => { if (!more) earlier.remove(); paint('place') }, () => paint('place')) })
    const off = engine.onChange(() => { if (!list.isConnected) off(); else paint(null) })
    paint('bottom')
  }

  const readRoom = (s: MatrixSession, id: string): void => {
    const list = el('div', { class: 'msg-room', 'data-matrix-room': '' }, [el('p', { class: 'meta' }, [S.msgLoading])])
    const title = cache.find((t) => t.id === id)?.title ?? T.roomTitle
    const engine = host.engine() // c30 matrix-room-read
    const scroller = el('div', { class: 'scroll' }, [
        el('p', { class: 'meta' }, [el('a', { href: ELEMENT_LINK(id), target: '_blank', rel: 'noopener', 'data-matrix-open-element': '', onclick: (e: Event) => { e.preventDefault(); openElementX(id) } }, [T.openElement]), ...info(T.roomHint, T.roomInfo)]),
        el('p', { class: 'meta' }, [T.code, ...info(T.codeHint, T.code)]),
        codeField(id, h.toast),
        ...(engine ? [el('button', { class: 'btn btn-ghost btn-sm earlier-btn', 'data-matrix-earlier': '' }, [T.earlier])] : []),
        list,
      ])
    h.page(title, [scroller], 'matrix-room')
    if (engine) { readEngineRoom(engine, id, scroller, list); return } // c30 matrix-room-read
    void client.messages(s, id).then((body) => {
      const ms = parseMessages(body)
      list.replaceChildren(...(ms.length ? ms.map((m) => el('p', { class: 'msg-line', 'data-matrix-msg': m.id }, [
        el('b', {}, [m.sender + ' ']), m.encrypted ? el('i', {}, [T.encrypted]) : m.text,
      ])) : [el('p', { class: 'empty' }, [T.noText])]))
    }, () => list.replaceChildren(el('p', { class: 'empty' }, [S.msgUnreachable(T.label)])))
  }

  const openElementX = (id: string): void => openLocalFirst(elementXUri(id), ELEMENT_LINK(id), browserOpenEnv())

  const setup = (): void => {
    const hsField = el('input', { class: 'field', value: localStorage.getItem(LAST_HS_KEY) ?? DEFAULT_HOMESERVER, 'aria-label': T.server, autocomplete: 'off', inputmode: 'url', 'data-matrix-server': '' }) as HTMLInputElement
    const out = el('div', { 'data-matrix-signin': '' })
    const note = el('p', { class: 'meta', role: 'status', 'data-matrix-note': '' })
    const leave = (): void => { history.back(); h.redraw() }
    /** c30 matrix-verify: signed in -> the reader starts -> the last step offers verification; a reader that cannot start skips it. */
    const finish = (s: MatrixSession): void => {
      adopt(s)
      note.textContent = T.checking
      void host.start(s).then(() => {
        const engine = host.engine()
        if (!engine) { leave(); return }
        note.textContent = ''
        out.replaceChildren(el('b', {}, [T.stepVerify]), verifyBlock(engine), el('button', { class: 'btn btn-ghost', 'data-matrix-done': '', onclick: leave }, [T.done]))
      })
    }
    const check = async (): Promise<void> => {
      const typed = normalizeHomeserver(hsField.value)
      if (!typed) { note.textContent = T.badServer; return }
      note.textContent = T.checking
      out.replaceChildren()
      try {
        const hs = await client.discover(typed)
        const flows = pickLogin(await client.flows(hs))
        note.textContent = ''
        if (flows.none) {
          out.append(el('p', {}, [T.unsupported + ' ', el('a', { href: ELEMENT_X_LINK, target: '_blank', rel: 'noopener', 'data-matrix-element-x': '' }, [T.elementX])]))
          return
        }
        out.append(el('b', {}, [T.step2]))
        if (flows.password) {
          const user = el('input', { class: 'field', 'aria-label': T.user, autocomplete: 'username', autocapitalize: 'none', 'data-matrix-user': '' }) as HTMLInputElement
          const pw = el('input', { class: 'field', type: 'password', 'aria-label': T.password, autocomplete: 'current-password', 'data-matrix-password': '' }) as HTMLInputElement
          out.append(user, pw, el('button', { class: 'btn', 'data-matrix-login': '', onclick: () => {
            note.textContent = T.checking
            void client.loginPassword(hs, user.value.trim(), pw.value).then(finish, () => { note.textContent = T.signInFailed })
          } }, [T.signIn]))
        }
        if (flows.sso) {
          out.append(el('button', { class: 'btn', 'data-matrix-sso': '', onclick: () => {
            localStorage.setItem(PENDING_KEY, hs)
            location.href = ssoRedirectUrl(hs, location.origin + location.pathname)
          } }, [T.signInSso]))
        }
      } catch { note.textContent = T.unreachable }
    }
    h.page(T.setupTitle, [
      el('div', { class: 'scroll', 'data-matrix-setup': '' }, [
        el('b', {}, [T.step1]),
        el('p', {}, [T.server, ...info(T.serverHint, T.serverInfo)]),
        hsField,
        el('button', { class: 'btn', 'data-matrix-check': '', onclick: () => void check() }, [T.check]),
        note,
        out,
        el('p', {}, [el('b', {}, [T.step3]), ...info(T.privacy, T.privacyInfo)]),
        el('button', { class: 'btn btn-ghost', 'data-matrix-notnow': '', onclick: () => history.back() }, [T.notNow]),
      ]),
    ], 'matrix-setup')
  }

  const open = (id: string): void => {
    const s = loadSession()
    if (s && localStorage.getItem(READ_HERE_KEY) === '1') readRoom(s, id)
    else openElementX(id)
  }

  /** One plain line per state of the reader. failed: one "Try again" control (m7). signed-out: one control to sign in again (m6). loading: the first sync is still running (M1). */
  const engineNotes = (signedIn: boolean): HTMLElement[] => {
    const note = host.note()
    const mark = (kind: string, text: string, ...more: (Node | null)[]): HTMLElement => el('p', { class: 'meta', 'data-matrix-engine-note': kind }, [text, ...more.filter((n): n is Node => n !== null)])
    if (note === 'other-tab') return [mark('other-tab', T.noteOtherTab)]
    if (note === 'failed') return [mark('failed', T.noteFailed + ' ', el('button', { class: 'link-btn', type: 'button', 'data-matrix-retry': '', onclick: () => { const cur = loadSession(); if (cur) void host.start(cur) } }, [T.retry]))]
    if (note === 'signed-out') return [mark('signed-out', T.noteSignedOut + ' ', el('button', { class: 'link-btn', type: 'button', 'data-matrix-signin-again': '', onclick: setup }, [T.signInAgain]))]
    const e = host.engine()
    return signedIn && e && !e.synced() ? [mark('loading', T.noteLoading)] : []
  }

  return {
    id: 'matrix',
    label: T.label,
    icon: ICONS.chat,
    status: () => (loadSession() ? 'live' : 'needs-setup'),
    threads: async () => {
      const s = loadSession()
      if (!s) return []
      // c31 M1: Chat never waits for Matrix. With "read here" on the encrypted reader starts in the background (lazy chunk); the REST rows below show at once
      // and give way to the engine's rooms when its first sync is in (the host's change redraws). A refusal leaves one plain line (matrix_engine_host.ts).
      if (localStorage.getItem(READ_HERE_KEY) === '1' && !host.engine() && !host.note()) void host.start(s)
      const engine = host.engine()
      if (engine) watch(engine)
      if (engine?.synced()) { cache = fromEngine(engine); return cache } // c30 matrix-rooms-live: the engine's rooms, as Element names them
      cache = parseSync(await client.sync(s), h.state().people)
      return cache
    },
    open,
    setup,
    extra: () => {
      const s = loadSession()
      if (!s && host.note() === 'signed-out') return engineNotes(false) // m6
      const readHere = el('input', { type: 'checkbox', 'data-matrix-read-here': '' }) as HTMLInputElement
      readHere.checked = localStorage.getItem(READ_HERE_KEY) === '1'
      readHere.addEventListener('change', () => { if (readHere.checked) localStorage.setItem(READ_HERE_KEY, '1'); else { localStorage.removeItem(READ_HERE_KEY); host.stop() } })
      return [
        el('details', { class: 'meta', 'data-matrix-account': '' }, [
          el('summary', {}, [T.account]),
          el('p', {}, [T.signedIn(s?.userId ?? '')]),
          el('label', {}, [readHere, ' ' + T.readHere]),
          host.engine() ? verifyBlock(host.engine() as MatrixEngine) : null, // c30 matrix-verify
          el('p', {}, [T.roomHint]),
          s?.userId ? codeField('@' + s.userId.replace(/^@/, ''), h.toast) : null,
          el('button', { class: 'btn btn-ghost btn-sm', 'data-matrix-off': '', onclick: () => { host.stop(); setSourceOff('matrix', true); h.redraw() } }, [T.switchOff]),
          el('button', { class: 'btn btn-ghost btn-sm', 'data-matrix-logout': '', onclick: () => {
            const cur = loadSession()
            localStorage.removeItem(SESSION_KEY)
            if (cur) void host.signOut(cur, () => client.logout(cur)) // c30 matrix-engine: server logout, then the crypto store on this device goes
            h.toast(T.signedOut); h.redraw()
          } }, [T.signOut]),
        ]),
        ...engineNotes(!!s), // c30 matrix-engine
      ]
    },
  }
}
