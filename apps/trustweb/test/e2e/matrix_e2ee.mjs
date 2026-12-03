// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-e2ee proof (headless): TrustWeb signs in as "Ada Example" on a NEW device against a throwaway Synapse, reads a bridged,
 * end-to-end encrypted room, verifies itself with the recovery key and signs out. Counterparty = test/e2e/lib/matrix_counterparty.mjs
 * (Robin Example + Ada's first device). Never a real homeserver or account: MATRIX_E2E_HS must be the local test server.
 *
 *   test/e2e/lib/matrix_e2e_hs.sh up
 *   MATRIX_E2E_HS=http://127.0.0.1:18008 PORT=5461 SHOTS=<dir> EXE=<chromium> PLAYWRIGHT_PACKAGE=<playwright-core index.mjs> node matrix_e2ee.mjs
 *
 * PORT = a stock server (TW_STOCK=1 dev server or a static dist). Without MATRIX_E2E_HS the spec skips itself (exit 0), like the transport suites.
 */
if (!process.env.MATRIX_E2E_HS) { console.log('skipped: MATRIX_E2E_HS is not set (no homeserver given)'); process.exit(0) }

const { chromium } = await import(process.env.PLAYWRIGHT_PACKAGE ?? process.env.PW ?? 'playwright-core')
const cp = await import('./lib/matrix_counterparty.mjs')

const HS = process.env.MATRIX_E2E_HS
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(HS)) { console.log('refused: MATRIX_E2E_HS must be a local test server'); process.exit(2) }
const URL = `http://127.0.0.1:${process.env.PORT ?? 5461}/`
const SHOTS = process.env.SHOTS ?? '/tmp'
const T = 3 // playwright timeouts x3: the machine is shared
const NETWORK = 'signal'

let failed = false
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed = true }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- the other side: Ada's first device, Robin, an encrypted room that a bridge marks as Signal, "hello 1" in Ada's key backup
const suffix = Date.now().toString(36)
const adaName = `ada${suffix}`
const adaPw = 'pw-invented-ada'
const ada = await cp.register(HS, adaName, adaPw, "Ada's Element")
const robin = await cp.register(HS, `robin${suffix}`, 'pw-invented-robin', 'Robin phone')
let recoveryKey = null
const adaC = await cp.startClient(HS, ada, () => null)
recoveryKey = await cp.bootstrapAdaFirstDevice(adaC, adaName, adaPw)
const robinC = await cp.startClient(HS, robin)
const roomId = await cp.createBridgedRoom(adaC, robinC, 'Book club', NETWORK)
await cp.send(robinC, roomId, 'hello 1')
await cp.waitForBackupKeys(HS, ada.token, 1)
const wrongKey = cp.randomRecoveryKey()

/** Is this device signed by Ada's self-signing key (what makes Element list it as verified)? */
async function deviceSigned(deviceId) {
  const r = await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/keys/query`, { method: 'POST', headers: { Authorization: `Bearer ${ada.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ device_keys: { [ada.userId]: [] } }) })
  const ssk = Object.keys(r.body.self_signing_keys?.[ada.userId]?.keys ?? {})[0]
  const dev = r.body.device_keys?.[ada.userId]?.[deviceId]
  return Boolean(ssk && dev?.signatures?.[ada.userId]?.[ssk])
}
const deviceHasKeys = async (deviceId) => {
  const r = await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/keys/query`, { method: 'POST', headers: { Authorization: `Bearer ${ada.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ device_keys: { [ada.userId]: [] } }) })
  return Boolean(r.body.device_keys?.[ada.userId]?.[deviceId]?.keys)
}
const devicesOf = async () => (await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/devices`, { headers: { Authorization: `Bearer ${ada.token}` } })).body.devices?.map((d) => d.device_id) ?? []

const browser = await chromium.launch({ headless: true, executablePath: process.env.EXE, args: ['--use-mock-keychain', '--password-store=basic'] })
const leaks = []
const watch = (page, wasm) => {
  page.on('console', (m) => leaks.push(m.text()))
  page.on('pageerror', (e) => leaks.push(String(e)))
  page.on('request', (r) => { if (/\.wasm(\?|$)/.test(r.url())) wasm.push(r.url()) })
}
const record = { v: 1, me: { id: 'me1', displayName: 'Ada Example' }, peers: [], log: [], inventory: [], people: [] }
const sel = (n) => `[data-${n}]`
/** Chat > source pill > Matrix, tolerant of a slow screen: the list redraws while the reader loads (REST rows -> engine rows) and a redraw closes an open menu, so tap the option inside the retry loop. */
const pickMatrix = async (pg) => {
  for (let i = 0; i < 6; i++) {
    await pg.locator(sel('chat-source-pill')).waitFor({ timeout: 30000 * T })
    await pg.locator(sel('chat-source-pill')).click()
    if (await pg.locator('[data-chat-source-open="matrix"]').click({ timeout: 8000 * T }).then(() => true, () => false)) return
  }
  throw new Error('the Matrix option of the source menu never stayed open')
}
const openMatrix = async (pg) => {
  await pg.locator('[data-go="chat"]').first().click()
  await pickMatrix(pg)
}
/** The pill menu is already reachable (no Chat tap needed): pick Matrix. */
const openChatMatrixOnly = pickMatrix
/** The app's boot sometimes stalls on its "Loading..." splash while the machine is busy: one reload, then go on. */
const ready = async (page) => {
  await page.addStyleTag({ content: '.twf, .twf-ok { display: none !important }' }).catch(() => undefined)
  if (await page.locator('[data-go="chat"]').first().waitFor({ timeout: 20000 * T }).then(() => true, () => false)) return
  await page.reload()
  await page.addStyleTag({ content: '.twf, .twf-ok { display: none !important }' })
  await page.locator('[data-go="chat"]').first().waitFor({ timeout: 40000 * T })
}

try {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  ctx.setDefaultTimeout(30000 * T)
  const page = await ctx.newPage()
  const wasm1 = []
  watch(page, wasm1)
  await page.goto(URL); await page.waitForTimeout(1500)
  await page.evaluate((rec) => localStorage.setItem('trustweb.v1.me', JSON.stringify(rec)), record)
  await page.reload(); await ready(page)

  // ---- 1: sign in as Ada on a new device; no wasm before that
  await openMatrix(page); await page.waitForTimeout(500)
  check('1 no .wasm request before sign-in', wasm1.length === 0)
  await page.locator(sel('matrix-server')).fill(HS)
  await page.locator(sel('matrix-check')).click()
  await page.locator(sel('matrix-user')).fill(adaName)
  await page.locator(sel('matrix-password')).fill(adaPw)
  await page.locator(sel('matrix-login')).click()
  await page.locator('.verify-key').waitFor({ timeout: 90000 * T })
  check('1 the reader (wasm) loaded after sign-in', wasm1.length > 0)
  const session = await page.evaluate(() => JSON.parse(localStorage.getItem('trustweb.matrix.session')))
  check('1 sign-in kept a device id and turned "read here" on', Boolean(session.deviceId) && (await page.evaluate(() => localStorage.getItem('trustweb.matrix.read-here'))) === '1')
  await page.waitForFunction(() => (document.querySelector('.verify-state')?.textContent ?? '').length > 0, null, { timeout: 30000 * T })
  check('1 the last-step state line says: not verified', (await page.locator('.verify-state').textContent()).includes('not verified'))
  await page.screenshot({ path: `${SHOTS}/matrix-engine-360.png` })

  // ---- 9: a wrong key (well-formed, not Ada's) and a junk string: plain error, state unchanged
  await page.locator('.verify-key').fill(wrongKey)
  await page.locator('.verify-btn').click()
  await page.waitForFunction(() => { const r = document.querySelector('.verify-result')?.textContent ?? ''; return r.length > 0 && !r.startsWith('Checking') }, null, { timeout: 60000 * T })
  check('9 wrong recovery key: plain error', (await page.locator('.verify-result').textContent()).includes('did not match'))
  check('9 wrong key: state unchanged (page and server)', (await page.locator('.verify-state').textContent()).includes('not verified') && !(await deviceSigned(session.deviceId)))
  check('9 wrong key: field cleared', (await page.locator('.verify-key').inputValue()) === '')
  await page.locator('.verify-key').fill('not a key at all')
  await page.locator('.verify-btn').click()
  await page.waitForFunction(() => (document.querySelector('.verify-result')?.textContent ?? '').includes('did not match'), null, { timeout: 60000 * T })
  check('9 junk text: the same plain error', true)

  // ---- back to Chat, Matrix alone: the room is listed by name, with its bridge network
  await page.locator(sel('matrix-done')).click(); await page.waitForTimeout(500)
  await page.locator(sel('chat-source-pill')).waitFor({ timeout: 30000 * T })
  await openChatMatrixOnly(page)
  await page.getByText('Book club').first().waitFor({ timeout: 60000 * T })
  check('1 the room is listed by name', (await page.getByText('Book club').count()) >= 1)
  check('1 its bridge network shows as a second label', (await page.locator('.src-net').first().textContent()) === 'Signal')
  await page.screenshot({ path: `${SHOTS}/matrix-rooms-live-360.png` })

  // ---- 2: room page: hello 1 is shut, with the verify hint
  await page.getByText('Book club').first().click()
  await page.locator(sel('matrix-room')).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.msg-line').length > 0, null, { timeout: 60000 * T })
  const room = await page.locator(sel('matrix-room')).textContent()
  check('2 "hello 1" shows as encrypted, not as text', !room.includes('hello 1') && room.includes('Encrypted'))
  await page.locator('.verify-hint').waitFor({ state: 'visible', timeout: 30000 * T }).catch(() => undefined)
  check('2 the verify hint is shown', await page.locator('.verify-hint').isVisible())

  // ---- 3: Robin sends hello 2: readable without a reload, device still unverified
  await cp.send(robinC, roomId, 'hello 2')
  await page.waitForFunction(() => document.querySelector('[data-matrix-room]')?.textContent?.includes('hello 2'), null, { timeout: 90000 * T })
  check('3 "hello 2" appears readable without a reload', true)
  check('3 the device is still unverified on the server', !(await deviceSigned(session.deviceId)))
  await page.screenshot({ path: `${SHOTS}/matrix-room-read-360.png` })

  // ---- 4: the recovery key in the account details
  await page.goBack(); await page.waitForTimeout(800)
  await page.locator(`${sel('matrix-account')} summary`).click()
  check('4 account details state: not verified', (await page.locator('.verify-state').textContent()).includes('not verified'))
  await page.locator('.verify-key').fill(recoveryKey)
  await page.locator('.verify-btn').click()
  await page.waitForFunction(() => (document.querySelector('.verify-state')?.textContent ?? '').includes('is verified'), null, { timeout: 120000 * T })
  check('4 state: verified', true)
  check('4 /keys/query: the TrustWeb device is signed by Ada\'s self-signing key', await deviceSigned(session.deviceId))
  const resultText = await page.locator('.verify-result').textContent()
  check('4 the restored-key count is shown', /key(s)? restored/.test(resultText))
  if (!/key(s)? restored/.test(resultText)) console.log('INFO  result line:', resultText)
  check('4 the key field is empty', (await page.locator('.verify-key').inputValue()) === '')
  await page.screenshot({ path: `${SHOTS}/matrix-verify-360.png` })
  await page.getByText('Book club').first().click()
  await page.waitForFunction(() => document.querySelector('[data-matrix-room]')?.textContent?.includes('hello 1'), null, { timeout: 90000 * T })
  check('4 "hello 1" is readable after verifying', true)
  const flat = recoveryKey.replace(/\s+/g, '')
  const dump = await page.evaluate(async () => {
    const out = { local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), idb: [] }
    for (const d of (await indexedDB.databases?.()) ?? []) {
      const db = await new Promise((ok, no) => { const r = indexedDB.open(d.name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
      for (const name of Array.from(db.objectStoreNames)) {
        const rows = await new Promise((ok) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => ok([]) })
        out.idb.push(JSON.stringify(rows, (_k, v) => (v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)).join(',') : ArrayBuffer.isView(v) ? Array.from(v).join(',') : v)))
      }
      db.close()
    }
    return out
  })
  const all = [dump.local, dump.session, ...dump.idb].join('\n')
  check('4 the recovery key is in no localStorage, sessionStorage or IndexedDB', !all.includes(flat) && !all.includes(recoveryKey) && !all.includes(flat.slice(0, 16)))

  // ---- 6: a second tab of the same profile: a note, no second crypto start; the first keeps working
  const page2 = await ctx.newPage()
  const wasm2 = []
  watch(page2, wasm2)
  await page2.goto(URL); await ready(page2)
  await openMatrix(page2)
  await page2.locator(sel('matrix-engine-note')).waitFor({ timeout: 60000 * T })
  check('6 second tab: the "open in another tab" note', (await page2.locator(sel('matrix-engine-note')).getAttribute('data-matrix-engine-note')) === 'other-tab')
  check('6 second tab: no second crypto start (no .wasm request)', wasm2.length === 0)
  await cp.send(robinC, roomId, 'hello 3')
  await page.waitForFunction(() => document.querySelector('[data-matrix-room]')?.textContent?.includes('hello 3'), null, { timeout: 90000 * T })
  check('6 first tab keeps working ("hello 3" arrives)', true)
  await page2.close()

  // ---- 7: reload: still signed in, verified, readable (the crypto store persisted)
  await page.reload(); await ready(page)
  await openMatrix(page)
  await page.getByText('Book club').first().click()
  await page.waitForFunction(() => ['hello 1', 'hello 2', 'hello 3'].every((t) => document.querySelector('[data-matrix-room]')?.textContent?.includes(t)), null, { timeout: 90000 * T }).catch(() => undefined)
  const after = await page.locator(sel('matrix-room')).textContent()
  if (!(after.includes('hello 1') && after.includes('hello 2') && after.includes('hello 3'))) console.log('INFO  after reload the room shows:', after.replace(/hello (\d)/g, 'hello $1').length, 'chars;', ['hello 1', 'hello 2', 'hello 3'].map((t) => `${t}:${after.includes(t)}`).join(' '))
  check('7 reload: signed in and the room reads ("hello 1", "hello 2", "hello 3")', after.includes('hello 1') && after.includes('hello 2') && after.includes('hello 3'))
  await page.goBack(); await page.waitForTimeout(600)
  await page.locator(`${sel('matrix-account')} summary`).click()
  await page.waitForFunction(() => (document.querySelector('.verify-state')?.textContent ?? '').includes('is verified'), null, { timeout: 60000 * T })
  check('7 reload: still verified', true)

  // ---- 8: sign out: the device leaves the server, the crypto databases and the session leave this browser
  await page.locator(sel('matrix-logout')).click()
  await page.waitForTimeout(3000)
  const left = await devicesOf()
  check('8 /devices no longer lists the TrustWeb device', !left.includes(session.deviceId))
  const rest = await page.evaluate(async () => ({
    dbs: ((await indexedDB.databases?.()) ?? []).map((d) => d.name).filter((n) => n?.startsWith('trustweb.matrix')),
    session: localStorage.getItem('trustweb.matrix.session'),
  }))
  check('8 the crypto IndexedDB databases are gone', rest.dbs.length === 0)
  check('8 the stored session is gone', rest.session === null)

  // ---- A6: a session from before this module (REST login, no crypto yet) upgrades in place, with and without a stored device id
  for (const keepDeviceId of [true, false]) {
    const before = await devicesOf()
    const login = await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'm.login.password', identifier: { type: 'm.id.user', user: adaName }, password: adaPw, initial_device_display_name: 'TrustWeb' }) })
    const old = { hs: HS, token: login.body.access_token, userId: login.body.user_id, ...(keepDeviceId ? { deviceId: login.body.device_id } : {}) }
    const c2 = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })
    c2.setDefaultTimeout(30000 * T)
    const p2 = await c2.newPage()
    watch(p2, [])
    await p2.goto(URL); await p2.waitForTimeout(1500)
    await p2.evaluate(([rec, ses]) => { localStorage.setItem('trustweb.v1.me', JSON.stringify(rec)); localStorage.setItem('trustweb.matrix.session', JSON.stringify(ses)); localStorage.setItem('trustweb.matrix.read-here', '1') }, [record, old])
    await p2.reload(); await ready(p2)
    await openMatrix(p2)
    await p2.getByText('Book club').first().waitFor({ timeout: 90000 * T })
    // c31 M1: the list no longer waits for the reader, so the device's key upload is polled for
    for (let i = 0; i < 60 && !(await deviceHasKeys(login.body.device_id)); i++) await sleep(1000)
    const kept = await p2.evaluate(() => JSON.parse(localStorage.getItem('trustweb.matrix.session')).deviceId)
    const after = await devicesOf()
    check(`A6 existing session (${keepDeviceId ? 'with' : 'without'} device id): the same device uploaded its keys and the encrypted room lists`, await deviceHasKeys(login.body.device_id))
    check(`A6 (${keepDeviceId ? 'with' : 'without'} device id): the device id is kept and no extra device appeared`, kept === login.body.device_id && after.length === before.length + 1 && after.includes(login.body.device_id))
    await c2.close()
    await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/logout`, { method: 'POST', headers: { Authorization: `Bearer ${login.body.access_token}`, 'Content-Type': 'application/json' }, body: '{}' })
  }

  // ---- c31 helpers: a fresh REST-login session of Ada (a new device each time), opened in its own browser context
  const freshSession = async () => {
    const login = await cp.fetchJsonUrl(`${HS}/_matrix/client/v3/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'm.login.password', identifier: { type: 'm.id.user', user: adaName }, password: adaPw, initial_device_display_name: 'TrustWeb' }) })
    return { hs: HS, token: login.body.access_token, userId: login.body.user_id, deviceId: login.body.device_id }
  }
  const dropSession = (ses) => cp.fetchJsonUrl(`${HS}/_matrix/client/v3/logout`, { method: 'POST', headers: { Authorization: `Bearer ${ses.token}`, 'Content-Type': 'application/json' }, body: '{}' })
  const openCtx = async (ses) => {
    const c = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })
    c.setDefaultTimeout(30000 * T)
    const p = await c.newPage()
    const wasm = []
    watch(p, wasm)
    await p.goto(URL); await p.waitForTimeout(1500)
    await p.evaluate(([rec, s]) => { localStorage.setItem('trustweb.v1.me', JSON.stringify(rec)); localStorage.setItem('trustweb.matrix.session', JSON.stringify(s)); localStorage.setItem('trustweb.matrix.read-here', '1') }, [record, ses])
    await p.reload(); await ready(p)
    return { c, p, wasm }
  }
  const lockHeld = (pg) => pg.waitForFunction(async () => (await navigator.locks.query()).held.some((l) => l.name === 'trustweb.matrix.engine'), null, { timeout: 90000 * T })

  // ---- M1: Chat never waits for the reader's first sync: the REST rows show at once, one quiet line says Matrix still loads, the engine rows replace them
  {
    const ses = await freshSession()
    const { c, p } = await openCtx(ses)
    const held = []
    let hold = true
    await p.route('**/_matrix/client/v3/sync**', async (route) => { // the reader's sync (a filter id), not the list's own REST call (an inline JSON filter)
      if (hold && !/filter=(%7B|\{)/.test(route.request().url())) await new Promise((ok) => held.push(ok))
      await route.continue().catch(() => undefined)
    })
    await openMatrix(p)
    await p.getByText('Book club').first().waitFor({ timeout: 90000 * T })
    await p.locator('[data-matrix-engine-note="loading"]').waitFor({ timeout: 90000 * T })
    check('M1 the list shows while the reader\'s first sync is still held back', (await p.getByText('Book club').count()) >= 1)
    check('M1 one quiet line says Matrix is still loading the chats', (await p.locator('[data-matrix-engine-note="loading"]').textContent()).includes('still loading'))
    hold = false; held.forEach((ok) => ok())
    await p.locator('[data-matrix-engine-note="loading"]').waitFor({ state: 'detached', timeout: 90000 * T })
    check('M1 after the first sync the line is gone and the list stays', (await p.getByText('Book club').count()) >= 1)
    await c.close(); await dropSession(ses)
  }

  // ---- M3/M4: signing out while the reader is still starting leaves no crypto database behind
  {
    const ses = await freshSession()
    const { c, p } = await openCtx(ses)
    let release
    const gate = new Promise((ok) => { release = ok })
    await p.route('**/*.wasm', async (route) => { await gate; await route.continue().catch(() => undefined) })
    const seen = p.waitForRequest((r) => /\.wasm(\?|$)/.test(r.url()), { timeout: 90000 * T })
    await openMatrix(p)
    await seen
    await p.locator(`${sel('matrix-account')} summary`).click()
    await p.locator(sel('matrix-logout')).click()
    release()
    await p.waitForTimeout(6000)
    const rest = await p.evaluate(async () => ({
      dbs: ((await indexedDB.databases?.()) ?? []).map((d) => d.name).filter((n) => n?.startsWith('trustweb.matrix')),
      session: localStorage.getItem('trustweb.matrix.session'),
      owner: localStorage.getItem('trustweb.matrix.crypto-owner'),
    }))
    check('M3/M4 sign-out mid-start: no trustweb.matrix IndexedDB database appears afterwards', rest.dbs.length === 0)
    check('M3/M4 sign-out mid-start: session and owner mark are gone', rest.session === null && rest.owner === null)
    check('M3/M4 sign-out mid-start: the device left the server', !(await devicesOf()).includes(ses.deviceId))
    await c.close()
  }

  // ---- m7: the second tab takes over by itself when the first one closes
  {
    const ses = await freshSession()
    const { c, p: pa } = await openCtx(ses)
    await openMatrix(pa)
    await lockHeld(pa)
    const pb = await c.newPage()
    const wasmB = []
    watch(pb, wasmB)
    await pb.goto(URL); await ready(pb)
    await openMatrix(pb)
    await pb.locator('[data-matrix-engine-note="other-tab"]').waitFor({ timeout: 60000 * T })
    check('m7 second tab shows the note while the first holds the reader', wasmB.length === 0)
    await pa.close()
    await pb.locator('[data-matrix-engine-note="other-tab"]').waitFor({ state: 'detached', timeout: 90000 * T })
    await lockHeld(pb)
    check('m7 the second tab took over after the first closed (reader loaded, note gone)', wasmB.length > 0)
    await pb.getByText('Book club').first().waitFor({ timeout: 90000 * T })
    check('m7 the list still shows after the takeover', true)
    await c.close(); await dropSession(ses)
  }

  // ---- m1: no room id or user id reached the console
  check('m1 no room id or user id in the console', !leaks.join('\n').includes(roomId) && !leaks.join('\n').includes(ada.userId))

  // ---- H1/H5/H6: nothing sensitive in the console
  const text = leaks.join('\n')
  check('no message body, recovery key or access token in the console', !/hello [123]/.test(text) && !text.includes(flat.slice(0, 16)) && !text.includes(session.token ?? '\u0000') && !text.includes(ada.token))
} catch (e) {
  console.log('FAIL  spec error: ' + String(e).split('\n').slice(0, 3).join(' | '))
  failed = true
  await browser.contexts()[0]?.pages().at(-1)?.screenshot({ path: `${SHOTS}/matrix-e2ee-failure.png` }).catch(() => undefined)
} finally {
  cp.stop(adaC); cp.stop(robinC)
  await browser.close()
}
await sleep(100)
process.exit(failed ? 1 : 0)
