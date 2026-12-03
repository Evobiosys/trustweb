// TrustWeb build config. Plain object, no `import { defineConfig } from 'vite'`:
// this app has no node_modules of its own and is built with apps/demo's Vite
// (it imports apps/demo's modules directly), so a bare 'vite' import would not
// resolve from here. Build and dev:
//
//   ../demo/node_modules/.bin/vite build          (from apps/trustweb/); Vite 8 now: ../crm/node_modules/.bin/vite
//   ../demo/node_modules/.bin/vite                (dev server, :5190)
//
// ABSOLUTE base, like apps/demo (see its vite.config.ts): a relative base
// 404s every asset when the page is opened without its trailing slash.
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { matchesReply } from './vite_matches.mjs'
import { editStreamReply, liveRecordReply, mcpEventsReply, mcpInfoReply } from './vite_dev_record.mjs'
import { approveMergeRoute, diagnosticsFor, fixConflictRoute, ghBin, jobQueue, launchError, opsDevlogRoot, readyToGo, verdictArgs } from './dev_preview_rules.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
// execFile ignores `stdio`, so stdin stays an open pipe: close it, a command that reads stdin (a git/gh prompt) gets EOF instead of waiting out its timeout.
const execClosed = (cmd, args, o) => { const pr = promisify(execFile)(cmd, args, o); pr.child.stdin?.end(); return pr }
const repo = path.resolve(here, '../..')
const crm = path.resolve(here, '../crm')

// The Web Curator (apps/crm, Svelte 5) is mounted as a tab of this app. This app has no node_modules, so the Svelte plugin
// is loaded from the Curator's own, by path. css 'injected': the component styles travel with the lazy chunk (into its shadow root).
const { svelte } = await import(pathToFileURL(path.join(crm, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js')).href)

// The install files (wave 1733, item 5): the web app manifest and its icons,
// kept in pwa/ and served at the app's root under fixed names, in dev and in
// the build alike. Not through publicDir: tests point TW_PUBLIC_DIR elsewhere.
// Fixed names, not hashed: the live server sends no-cache for everything
// outside /assets/, so a changed icon is picked up (only /assets/ is immutable).
// No CACHING service worker: the app had stale-cache trouble before, and Chromium's
// install prompt no longer needs one. Wave 11 adds sw.js for PUSH ALONE (src/sw/sw.ts: no fetch handler, no cache), built
// below as its own bundle at the root under a fixed name (no-cache like every root file), and the Android app's
// .well-known/assetlinks.json (android/, the Trusted Web Activity's proof that the APK and this origin belong together).
const PWA_DIR = path.resolve(here, 'pwa')
const PWA_FILES = {
  'manifest.json': 'application/manifest+json',
  'icons/icon-192.png': 'image/png',
  'icons/icon-512.png': 'image/png',
  'icons/icon-maskable-512.png': 'image/png',
  'icons/apple-touch-icon.png': 'image/png',
  '.well-known/assetlinks.json': 'application/json',
}
const SW_ENTRY = path.resolve(here, 'src/sw/sw.ts')
const SW_FILE = 'sw.js'

// The worker bundle: a second Vite build (library mode, one IIFE file) from the Curator's Vite, loaded by path like its Svelte plugin.
async function buildWorker(outDir) {
  const { build } = await import(pathToFileURL(path.join(crm, 'node_modules/vite/dist/node/index.js')).href)
  await build({
    configFile: false, logLevel: 'warn', root: here, publicDir: false, define: { 'import.meta.env.BASE_URL': '"/"' },
    build: {
      outDir, emptyOutDir: false, target: 'es2020', sourcemap: false, copyPublicDir: false,
      lib: { entry: SW_ENTRY, formats: ['iife'], name: 'TrustWebWorker', fileName: () => SW_FILE },
    },
  })
}
let devWorker = null // dev: built once per server start, on the first request

function pwaFiles() {
  return {
    name: 'trustweb-pwa-files',
    configResolved(config) { resolvedOutDir = path.resolve(config.root, config.build.outDir) },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = (req.url ?? '').split('?')[0].replace(/^\//, '')
        if (file === SW_FILE) {
          const dir = path.join(os.tmpdir(), 'trustweb-sw-' + process.pid)
          devWorker ??= buildWorker(dir).then(() => path.join(dir, SW_FILE))
          devWorker.then((f) => {
            res.setHeader('Content-Type', 'text/javascript')
            res.setHeader('Cache-Control', 'no-cache')
            res.end(readFileSync(f))
          }, (err) => { res.statusCode = 500; res.end(String(err)) })
          return
        }
        const type = Object.hasOwn(PWA_FILES, file) ? PWA_FILES[file] : null
        if (!type) { next(); return }
        res.setHeader('Content-Type', type)
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(path.join(PWA_DIR, file)))
      })
    },
    generateBundle() {
      for (const file of Object.keys(PWA_FILES)) {
        this.emitFile({ type: 'asset', fileName: file, source: readFileSync(path.join(PWA_DIR, file)) })
      }
    },
    async closeBundle() {
      if (this.meta?.watchMode) return
      await buildWorker(resolvedOutDir)
    },
  }
}
// `git status` refreshes (writes) the index: never while the preview assembly merges into it ("Unable to write index", 2026-11-07).
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
let resolvedOutDir = path.resolve(here, 'dist')


// Settings > About shows "App version <git short sha>, data format v1" (wave 2, P20).
// A tree with uncommitted changes says so ("-dirty"); no git at all: "dev".
function appVersion() {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: here, encoding: 'utf8', env: GIT_ENV }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain', '--', '.'], { cwd: here, encoding: 'utf8', env: GIT_ENV }).trim() !== ''
    return /^[0-9a-f]{4,40}$/.test(sha) ? sha + (dirty ? '-dirty' : '') : 'dev'
  } catch {
    return 'dev'
  }
}

// The release identifier a deploy's health check compares with the commit it meant to ship, and the running app with the published one
// (src/app_update.ts). TW_RELEASE (CI: the full commit sha) wins over git.
function releaseId() {
  let release = process.env.TW_RELEASE ?? ''
  if (!release) {
    try { release = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: here, encoding: 'utf8', env: GIT_ENV }).trim() } catch { release = 'dev' }
    if (appVersion().endsWith('-dirty')) release += '-dirty'
  }
  return release
}
const BUILT_AT = new Date().toISOString()

// dist/release.json, outside /assets/, so the server sends it no-cache.
function releaseFile() {
  return {
    name: 'trustweb-release-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ release: releaseId(), built_at: BUILT_AT }) + '\n' })
    },
  }
}

// Dev only (scripts/tw_dev.sh): a record file every fresh preview origin opens with, instead of the welcome screen. Never in a build.
/** Dev only: the notes bridge's token from ~/.config/trustweb/notes-bridge.json (apps/crm/scripts/notes_bridge.mjs init), so the Curator in a personal preview needs no paste. */
function notesToken() {
  try {
    const file = path.join(process.env.XDG_CONFIG_HOME ?? path.join(process.env.HOME ?? '', '.config'), 'trustweb', 'notes-bridge.json')
    return JSON.parse(readFileSync(file, 'utf8')).token ?? null
  } catch { return null }
}

function devRecord(command) {
  const file = process.env.TW_DEV_RECORD
  return command === 'serve' && file && !process.env.TW_STOCK ? JSON.stringify({ file: path.basename(file), text: readFileSync(file, 'utf8') }) : 'null'
}

// Dev only: dev-events.json next to the dev record (events and per-person event tags, src/dev_events.ts); empty while the file is absent,
// null (no code path at all in a build) without a dev record. Same gate as the record.
const devEventsPath = () => (process.env.TW_DEV_RECORD && !process.env.TW_STOCK ? path.join(path.dirname(process.env.TW_DEV_RECORD), 'dev-events.json') : '')
function devEvents(command) {
  const file = devEventsPath()
  if (command !== 'serve' || !file) return 'null'
  return existsSync(file) ? readFileSync(file, 'utf8') : '{"events":[],"people":{}}'
}

// Dev only: POST /__tw/events writes dev-events.json atomically (tmp + rename), only { events, people }.
function eventsApi() {
  const loopback = (req) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') && (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host)
  return {
    name: 'trustweb-events-api',
    configureServer(server) {
      const file = devEventsPath()
      if (!file) return
      server.middlewares.use('/__tw/events', (req, res) => {
        if (req.method !== 'POST' || !loopback(req)) { res.statusCode = req.method !== 'POST' ? 405 : 403; res.end(); return }
        let text = ''
        req.on('data', (c) => { text += c })
        req.on('end', () => {
          try {
            const b = JSON.parse(text)
            if (!Array.isArray(b?.events) || !b.people || typeof b.people !== 'object') throw new Error('bad body')
            const tmp = file + '.tmp'
            writeFileSync(tmp, JSON.stringify({ events: b.events, people: b.people }, null, 1) + '\n')
            renameSync(tmp, file)
            res.statusCode = 204
          } catch { res.statusCode = 400 }
          res.end()
        })
      })
    },
  }
}

// Dev only: GET /__tw/matches?from=<n> streams the lines of dev-matches.jsonl next to the dev record (src/dev_matches.ts); null in a build.
const devMatches = (command) => (command === 'serve' && process.env.TW_DEV_RECORD && !process.env.TW_STOCK ? 'true' : 'null')
function matchesApi() {
  return {
    name: 'trustweb-matches-api',
    configureServer(server) {
      if (devMatches('serve') !== 'true') return
      const dir = path.dirname(process.env.TW_DEV_RECORD)
      server.middlewares.use('/__tw/matches', (req, res) => {
        const r = req.method === 'GET' ? matchesReply(dir, req.url ?? '/', req.headers) : { code: 405, body: null }
        res.statusCode = r.code
        if (r.body) res.setHeader('Content-Type', 'application/json')
        res.end(r.body ? JSON.stringify(r.body) : undefined)
      })
    },
  }
}

// Dev only: every personal preview shares one record (src/dev_record_live.ts): GET/POST /__tw/dev-record <-> dev-record.live.json. The stock twin has neither route nor define.
const devLive = (command) => (command === 'serve' && process.env.TW_DEV_RECORD && !process.env.TW_STOCK ? 'true' : 'null')
function devRecordLiveApi() {
  return {
    name: 'trustweb-dev-record-live-api',
    configureServer(server) {
      if (devLive('serve') !== 'true') return
      const file = process.env.TW_DEV_LIVE ?? path.join(os.homedir(), '.cache/trustweb-dev/dev-record.live.json')
      server.middlewares.use('/__tw/dev-edits', (req, res) => {
        const r = editStreamReply(file, req.method ?? '', req.headers, { remote: req.socket.remoteAddress })
        res.statusCode = r.code
        if (r.body) res.setHeader('Content-Type', 'application/json')
        res.end(r.body)
      })
      server.middlewares.use('/__tw/mcp-info', (req, res) => {
        const r = mcpInfoReply(req.method ?? '', req.headers, { serverPath: path.resolve(here, '../mcp/src/server.ts'), recordFile: process.env.TW_DEV_LIVE ? file : undefined, remote: req.socket.remoteAddress })
        res.statusCode = r.code
        if (r.body) res.setHeader('Content-Type', 'application/json')
        res.end(r.body)
      })
      server.middlewares.use('/__tw/mcp-events', (req, res) => {
        const r = mcpEventsReply(file, req.method ?? '', req.headers, (req.url ?? '').split('?')[1] ?? '', { remote: req.socket.remoteAddress })
        res.statusCode = r.code
        res.setHeader('Cache-Control', 'no-store')
        if (r.body) res.setHeader('Content-Type', 'application/json')
        res.end(r.body)
      })
      server.middlewares.use('/__tw/dev-record', (req, res) => {
        let text = ''
        req.on('data', (c) => { text += c })
        req.on('end', () => {
          const r = liveRecordReply(file, req.method ?? '', req.headers, text, { remote: req.socket.remoteAddress })
          res.statusCode = r.code
          for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v)
          res.end(r.body)
        })
      })
    },
  }
}

// Dev only (scripts/tw_dev.sh, feature.json): the feature overlay text. Never in a build.
const devFeature = (command) => (command === 'serve' && process.env.TW_FEATURE ? process.env.TW_FEATURE : 'null')

const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
const CACHE = path.join(os.homedir(), '.cache/trustweb-dev')
const slug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, '-')
const approvalFile = (branch, sha) => path.join(CACHE, 'approvals', `${slug(branch)}-${sha}.txt`)

// Dev only: the build counter of this branch, up by one at every serve start (the overlay shows it as "NEW <n>").
function bumpBuildCounter(branch) {
  const file = path.join(CACHE, `build-counter-${slug(branch)}`)
  const n = (Number(existsSync(file) ? readFileSync(file, 'utf8') : 0) || 0) + 1
  mkdirSync(CACHE, { recursive: true })
  writeFileSync(file, n + '\n')
  return n
}

// Dev only: "HH:MM" when this branch at this commit was approved in the overlay, else null.
const approvedAt = (branch, sha) => (existsSync(approvalFile(branch, sha)) ? readFileSync(approvalFile(branch, sha), 'utf8').trim().split(' ').pop() : null)

// Dev only: POST /__tw/approve (the overlay's amber button) writes the approval note, then starts the whole check flow detached
// (O/bin/tw_approve_local.sh: tag, push task/<name>, PR, CI, slot); GET /__tw/status is that flow's progress for this branch.
function approveApi() {
  const loopback = (req) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') && (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host)
  return {
    name: 'trustweb-approve-api',
    configureServer(server) {
      const git = (...a) => execFileSync('git', a, { cwd: here, encoding: 'utf8', env: GIT_ENV }).trim()
      const json = (res, o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)) }
      server.middlewares.use('/__tw/status', (req, res) => {
        if (!loopback(req)) { res.statusCode = 403; res.end(); return }
        const file = path.join(CACHE, 'approvals', slug(git('rev-parse', '--abbrev-ref', 'HEAD')) + '.json')
        json(res, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { step: 'none' })
      })
      server.middlewares.use('/__tw/approve-merge', approveMergeRoute({
        loopback, branch: () => git('rev-parse', '--abbrev-ref', 'HEAD'), cache: CACHE, ops: process.env.TW_OPS ?? '', wt: path.join(here, '../..'),
        exists: existsSync, read: (f) => readFileSync(f, 'utf8'),
        spawn: (cmd, args) => { spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref() },
      }))
      server.middlewares.use('/__tw/approve', (req, res) => {
        if (req.method !== 'POST' || !loopback(req)) { res.statusCode = req.method !== 'POST' ? 405 : 403; res.end(); return }
        const [branch, sha] = [git('rev-parse', '--abbrev-ref', 'HEAD'), git('rev-parse', '--short', 'HEAD')]
        const at = hhmm(new Date())
        mkdirSync(path.dirname(approvalFile(branch, sha)), { recursive: true })
        writeFileSync(approvalFile(branch, sha), `approved personal preview ${branch} @ ${sha} ${at}\n`)
        spawn(path.join(process.env.TW_OPS ?? '', 'bin/tw_approve_local.sh'), [path.join(here, '../..')], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
        json(res, { at })
      })
    },
  }
}

// Dev only (the `preview` CLI, previews-interface.txt): TW_PREVIEW is the registry file <id>.json of this preview. Never in a build.
const previewFile = () => process.env.TW_PREVIEW ?? ''
const readPreview = () => JSON.parse(readFileSync(previewFile(), 'utf8'))
function devPreview(command) {
  try { return command === 'serve' && previewFile() ? JSON.stringify(readPreview()) : 'null' } catch { return 'null' }
}

// Dev only: GET/POST /__tw/preview* (the preview panel, src/dev_preview.ts) drive the `preview` CLI: $TW_PREVIEW_BIN, else $TW_OPS/bin/preview, else PATH.
const serverStarted = Date.now()

// The waiting page: self-contained (no module imports), so it needs nothing from vite while vite restarts. Polls /__tw/preview and goes to `to`
// once readyToGo (three 200s in a row from a server started after `since`).
function waitPage(id) {
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>restarting</title>
<style>body{margin:0;min-height:100vh;display:grid;place-content:center;gap:10px;text-align:center;background:#241b2e;color:#fff;font:15px system-ui}
b{font:700 18px ui-monospace,monospace;color:#4fd7a0}i{width:22px;height:22px;margin:auto;border:3px solid #4fd7a0;border-right-color:transparent;border-radius:50%;animation:s .8s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
button{font:600 14px system-ui;border:0;border-radius:6px;padding:8px 14px;background:#4fd7a0;color:#241b2e}</style>
<b id=id></b><i id=spin></i><div id=msg></div>
<script>
const readyToGo = ${readyToGo.toString()}
const q = new URLSearchParams(location.search), since = Number(q.get('since')) || 0, t0 = Date.now()
const to = /^\\/(?!\\/)/.test(q.get('to') ?? '') ? q.get('to') : '/'
document.getElementById('id').textContent = ${JSON.stringify(id).replace(/</g, '\\u003c')}
const msg = document.getElementById('msg'), answers = []
async function poll() {
  const s = Math.floor((Date.now() - t0) / 1000)
  if (s >= 120) {
    document.getElementById('spin').remove()
    msg.textContent = 'server did not come back '
    const b = msg.appendChild(document.createElement('button')); b.textContent = 'Retry'; b.onclick = () => location.reload()
    return
  }
  msg.textContent = 'server restarting... ' + s + ' s'
  try {
    const r = await fetch('/__tw/preview', { cache: 'no-store' })
    answers.push({ status: r.status, serverStarted: r.ok ? (await r.json()).serverStarted : undefined })
  } catch { answers.push({ status: 0 }) }
  if (readyToGo(answers, since)) { location.replace(to); return }
  setTimeout(poll, 500)
}
poll()
</script>`
}

function previewApi() {
  const loopback = (req) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') && (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host)
  const bin = () => process.env.TW_PREVIEW_BIN ?? (process.env.TW_OPS ? path.join(process.env.TW_OPS, 'bin/preview') : 'preview')
  const body = (req) => new Promise((resolve) => {
    let text = ''
    req.on('data', (c) => { text += c })
    req.on('end', () => { try { resolve(JSON.parse(text)) } catch { resolve(null) } })
  })
  return {
    name: 'trustweb-preview-api',
    configureServer(server) {
      if (!previewFile()) return
      const json = (res, o, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)) }
      // Async and one at a time (wave 33): the CLI calls used to block this server (execFileSync), so the panel's reads and the page itself hung while a verdict ran.
      // A client that timed out leaves its job running; an identical new request shares it (jobQueue), and GET reports `queued` so the panel re-reads when the queue empties.
      const queue = jobQueue(async (args) => {
        try {
          await execClosed(bin(), [readPreview().id, ...args], { encoding: 'utf8', timeout: 120000 })
          return null
        } catch (e) { return String(e.stderr || e.message).trim().slice(-600) }
      })
      const run = queue.run
      // Wave 42 B01: while an assembly shows a conflict, the ops gate (`preview <id> gate`, JSON on stdout, exit 1 when closed) may say why (kind/action); cached per assembly, absent on an older ops build.
      let gateSeen = { key: '', gate: null }
      const gateOf = async (pv) => {
        if (!pv.assembled?.error) return null
        const key = `${pv.assembled.sha}|${pv.assembled.at}|${pv.pending}`
        if (gateSeen.key === key) return gateSeen.gate
        let out = ''
        try { out = (await execClosed(bin(), [pv.id, 'gate'], { encoding: 'utf8', timeout: 20000 })).stdout } catch (e) { out = String(e.stdout ?? '') }
        let gate = null
        try { const j = JSON.parse(out.trim().split('\n').pop()); gate = { ok: j.ok, hint: j.hint, kind: j.kind, action: j.action } } catch { /* no gate answer */ }
        gateSeen = { key, gate }
        return gate
      }
      server.middlewares.use('/__tw/wait', (req, res) => {
        if (!loopback(req)) { res.statusCode = 403; res.end(); return }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(waitPage(readPreview().id))
      })
      // GET /__tw/ci/diagnostics?pr=n: the failed jobs + error lines of the PR head's latest run; GET /__tw/ci/devlog: the newest wave folder of DEVLOG.
      server.middlewares.use('/__tw/ci', async (req, res) => {
        const text = (s, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end(s) }
        const fail = (error, code) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error })) }
        if (req.method !== 'GET' || !loopback(req)) { text('', 403); return }
        const [sub, query] = (req.url ?? '/').split('?')
        if (sub === '/devlog') {
          const root = process.env.TW_DEVLOG ?? path.resolve(here, '../../../../../DEVLOG')
          try { text(path.join(root, readdirSync(root).filter((n) => /^wave\d+$/.test(n)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))).pop() ?? '')) } catch { text('no DEVLOG folder', 404) }
          return
        }
        const pr = /^pr=(\d+)$/.exec(query ?? '')?.[1]
        if (sub !== '/diagnostics' || !pr) { fail('bad request', 400); return }
        const run = async (bin, a) => (await execClosed(bin, a, { encoding: 'utf8', maxBuffer: 50e6, timeout: 60000, env: { ...process.env, HOME: process.env.HOME || os.homedir() } })).stdout
        try { text(await diagnosticsFor(pr, ghBin(process.env, existsSync), run)) } catch (e) { fail(e.message, 500) }
      })
      // POST /__tw/preview/fix-conflict {id, key} (B16): a conflict brief in DEVLOG/<newest wave>/conflict-<key>.txt, then a background Sonnet session on it (pi_new_session.sh).
      server.middlewares.use('/__tw/preview/fix-conflict', fixConflictRoute({
        loopback, preview: readPreview, readBody: body,
        // Review wave 42: the ops repo's DEVLOG (newest wave), never web-of-trust/DEVLOG (stale at wave20, where the first brief landed).
        devlog: () => { const root = opsDevlogRoot(here, existsSync, process.env.TW_DEVLOG); if (!root) throw new Error('trustweb-ops/DEVLOG not found (set TW_DEVLOG)'); return path.join(root, readdirSync(root).filter((n) => /^wave\d+$/.test(n)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))).pop() ?? '') },
        mergeTree: async (wt, ours, branch) => { try { return (await execClosed('git', ['-C', wt, 'merge-tree', '--write-tree', ours, branch], { encoding: 'utf8', timeout: 60000 })).stdout } catch (e) { return String(e.stdout || e.message) } },   // exit 1 = conflicts: the output is the point
        write: (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) },
        launch: async (file, task) => {
          const script = process.env.TW_NEW_SESSION ?? path.join(os.homedir(), '.pi/scripts/pi_new_session.sh')
          try {
            const out = (await execClosed(script, [file, '--task', task, '--model', 'claude-bridge/claude-sonnet-5-5', '--thinking', 'medium'], { encoding: 'utf8', timeout: 120000 })).stdout
            return { window: /LAUNCHED window (\S+)/.exec(out)?.[1] ?? '' }
          } catch (e) { throw launchError(e) }   // exit 3 = another session of the project is busy: 409 with a sentence (dev_preview_rules.mjs)
        },
      }))
      server.middlewares.use('/__tw/preview', async (req, res) => {
        if (!loopback(req)) { res.statusCode = 403; res.end(); return }
        const sub = (req.url ?? '/').split('?')[0]
        if (req.method === 'GET' && sub === '/') { const pv = readPreview(); json(res, { ...pv, serverStarted, queued: queue.size(), gate: (await gateOf(pv)) ?? pv.gate ?? null }); return }
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
        // /rerun-failed (review wave 42, ops gate kind ci-failed): `preview <id> rerun-failed`, the same set again; the failed CI jobs re-run once.
        if (sub === '/pr' || sub === '/test' || sub === '/apply' || sub === '/rerun-failed') {   // /apply = `preview <id> apply`: assemble the approved set (the panel's "Reload with approved")
          spawn(bin(), [readPreview().id, sub.slice(1)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
          json(res, { started: true })
          return
        }
        const b = await body(req)
        let args = null
        if (sub === '/' && typeof b?.feature === 'string' && typeof b.checked === 'boolean' && readPreview().features.some((f) => f.key === b.feature)) args = ['toggle', b.feature, b.checked ? 'on' : 'off']
        const keys = readPreview().features.map((f) => f.key)
        if (sub === '/' && b?.set && keys.length === Object.keys(b.set).length && keys.every((k) => typeof b.set[k] === 'boolean')) args = ['set', keys.map((k) => `${k}=${b.set[k] ? 'on' : 'off'}`).join(',')]
        if (sub === '/verdict') args = verdictArgs(b, keys)   // wave44 answers-44b: with the optional note
        if (sub === '/mode' && (b?.mode === 'personal' || b?.mode === 'stock')) args = ['mode', b.mode]
        if (sub === '/mark-merged' && typeof b?.feature === 'string' && readPreview().features.some((f) => f.key === b.feature)) args = ['mark-merged', b.feature]   // wave 42 B01: the row is already in main (ops gate.action "mark-merged <key>")
        if (!args) { json(res, { error: 'bad request' }, 400); return }
        const error = await run(args)
        if (error !== null) json(res, { error }, 500)
        else json(res, readPreview())
      })
    },
  }
}

// Dev only: where the overlay is built from (git at serve start), personal or stock, and the stock twin's URL.
function devBuild(command) {
  if (command !== 'serve') return 'null'
  const git = (...a) => { try { return execFileSync('git', a, { cwd: here, encoding: 'utf8', env: GIT_ENV }).trim() } catch { return '?' } }
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  const sha = git('rev-parse', '--short', 'HEAD')
  return JSON.stringify({ branch, sha, time: hhmm(new Date()), n: bumpBuildCounter(branch), approved: approvedAt(branch, sha), mode: process.env.TW_STOCK ? 'stock' : 'personal', stockUrl: process.env.TW_STOCK_URL ?? '' })
}

// Dev only: ring-suggestions.json next to the dev record (the Curator's sort cards), else null.
function devSuggestions(command) {
  const file = process.env.TW_DEV_RECORD && !process.env.TW_STOCK && path.join(path.dirname(process.env.TW_DEV_RECORD), 'ring-suggestions.json')
  return command === 'serve' && file && existsSync(file) ? readFileSync(file, 'utf8') : null
}

export default ({ command }) => ({
  // c30: matrix-js-sdk lives in apps/demo/node_modules (this app has none); only src/ext/matrix/matrix_engine.ts imports it.
  resolve: { alias: { '@web-curator': path.join(crm, 'src/embed.ts'), 'matrix-js-sdk': path.resolve(here, '../demo/node_modules/matrix-js-sdk') } },
  // Svelte lives in apps/crm/node_modules: pre-bundled it would be a second runtime next to the one the Curator's own modules import.
  optimizeDeps: { exclude: ['svelte'] },
  define: {
    // The Curator's build-time hooks (apps/crm/vite.config.ts): its record is this app's (src/curator.ts), so no record file of its own.
    __TW_RECORD__: 'null',
    __TW_SUGGESTIONS__: JSON.stringify(devSuggestions(command)),
    __TW_TANA_TOKEN__: JSON.stringify(command === 'serve' ? (process.env.TW_CRM_TANA_TOKEN ?? null) : null), __TW_NOTES_TOKEN__: JSON.stringify(command === 'serve' ? notesToken() : null), __APP_VERSION__: JSON.stringify(appVersion()), __TW_RELEASE__: JSON.stringify(releaseId()), __TW_BUILT_AT__: JSON.stringify(BUILT_AT), __TW_DEV_RECORD__: devRecord(command), __TW_DEV_EVENTS__: devEvents(command), __TW_DEV_MATCHES__: devMatches(command), __TW_DEV_LIVE__: devLive(command), __TW_FEATURE__: devFeature(command), __TW_PREVIEW__: devPreview(command), __TW_BUILD__: devBuild(command) },
  plugins: [svelte({ configFile: false, compilerOptions: { css: 'injected' } }), pwaFiles(), releaseFile(), ...(command === 'serve' ? [approveApi(), previewApi(), eventsApi(), matchesApi(), devRecordLiveApi()] : [])],
  base: command === 'build' ? (process.env.TW_BASE ?? '/trustweb/') : '/',
  // No public/ directory of its own (nothing extra is ever copied into dist/).
  // Tests point TW_PUBLIC_DIR at a scratch directory to serve demo-peer.json,
  // the demo inventory peer's card (services/trustweb-peer), next to the app.
  publicDir: process.env.TW_PUBLIC_DIR ?? false,
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: path.resolve(here, 'index.html'),
        solo: path.resolve(here, 'solo.html'),
        organizer: path.resolve(here, 'organizer.html'),
        styleguide: path.resolve(here, 'styleguide.html'),
        // Three demo-context entries, one build, context chosen by path
        // (solo.ts detectContext() reads location.pathname at runtime; all
        // three load the same compiled src/solo.ts, deduped by Rollup).
        // Each lives at its own directory so it lands at dist/<name>/index.html
        // and is reachable at app.idea2.site/trustweb/<name> (Caddy's
        // file_server canonical_uris 308s the bare path to the trailing
        // slash and serves that index.html -- see /wot/demo1 for the same
        // pattern already live).
        demo: path.resolve(here, 'demo/index.html'),
        emergentDemo: path.resolve(here, 'emergent-demo/index.html'),
        eaDemo: path.resolve(here, 'ea-demo/index.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.TW_PORT ?? 5190),
    fs: { allow: [repo] },
    // Dev/test proxies, all same-origin so no CORS and no Origin exception:
    //   /relay     -> a RelayServer (TW_RELAY_PROXY; see test/e2e/acceptance.mjs)
    //   /api       -> the live AI-subscription API (TW_API_PROXY, e.g. https://app.trustweb.one): the sign-up screen and the AI relay work
    //                 from a local preview; Origin is set to the target's own, so questhub's allowlist stays unchanged.
    //   /backup    -> services/trustweb-backup (TW_BACKUP_PROXY, e.g. http://127.0.0.1:8960)
    //   /talkweave -> a local TalkWeave (TW_TALKWEAVE_PROXY, e.g. http://127.0.0.1:8990),
    //                 prefix stripped and Origin dropped, so TalkWeave's own
    //                 "reject any Origin" rule for local services stays intact.
    proxy: {
      ...(process.env.TW_RELAY_PROXY
        ? { '/relay': { target: process.env.TW_RELAY_PROXY, ws: true, changeOrigin: true } }
        : {}),
      ...(process.env.TW_API_PROXY
        ? { '^/api/(subscribe|ai/)': { target: process.env.TW_API_PROXY, changeOrigin: true, secure: true, configure: (proxy) => { proxy.on('proxyReq', (req) => req.setHeader('origin', process.env.TW_API_PROXY)) } } }
        : {}),
      // The same server answers the hosted recordings, transcription and feedback (wave 1733 round B),
      // same-origin as on app.idea2.site, so the app sends no Origin the server would refuse.
      ...(process.env.TW_BACKUP_PROXY
        // Origin dropped (dev only, loopback): the service's own-host gate wants https + its own hostname, which a local http origin never is.
        ? Object.fromEntries(['/backup', '/hosted', '/transcribe', '/feedback', '/notes/relay', '^/org(/|$)'].map((prefix) => [prefix, { target: process.env.TW_BACKUP_PROXY, changeOrigin: true, configure: (proxy) => { proxy.on('proxyReq', (req) => req.removeHeader('origin')) } }]))
        : {}),
      // Only the mic routes and the availability probe: TalkWeave's other
      // routes (sessions, ask) have no auth and must not be reachable here.
      ...(process.env.TW_TALKWEAVE_PROXY
        ? Object.fromEntries(['/talkweave/api/mic/', '/talkweave/api/whisper/available'].map((prefix) => [prefix, {
            target: process.env.TW_TALKWEAVE_PROXY,
            changeOrigin: true,
            rewrite: (p) => p.replace(/^\/talkweave/, ''),
            configure: (proxy) => { proxy.on('proxyReq', (req) => req.removeHeader('origin')) },
          }]))
        : {}),
    },
  },
})
