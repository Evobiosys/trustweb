// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-engine: owns the lazy load of the SDK chunk, the one-engine-per-browser-profile lock (two writers corrupt the crypto
 * store) and the fallback. SDK-free: the chunk comes in through `load`, so unit tests stub it and never see wasm.
 */
import { sessionWanted, staleCrypto, wipeLocalCrypto } from './matrix_engine_names'
import type { EngineModule, EngineSession, MatrixEngine } from './matrix_engine_types'

/** other-tab: the lock is held by another tab (this tab takes over when it closes). failed: the chunk, IndexedDB or the sync did not work. signed-out: the server ended the session. */
export type EngineNote = 'other-tab' | 'failed' | 'signed-out'

export interface LockLike { request(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<void>): Promise<unknown> }
export interface HostDeps {
  load: () => Promise<EngineModule>
  locks: LockLike | null
  saveDeviceId: (id: string) => void
  wipe: () => Promise<void>
  /** A crypto store exists for another user or device than this session (M4). */
  stale: (s: EngineSession) => boolean
  /** The session still exists on this device with "read here" on (another tab may have signed out or switched off while this one waited for the lock). */
  wanted: (s: EngineSession) => boolean
}

export interface EngineHost {
  start(s: EngineSession): Promise<void>
  /** Aborts a start in flight; the engine stops and the lock frees once the crypto store is closed. */
  stop(): void
  engine(): MatrixEngine | null
  note(): EngineNote | null
  /** c31 M4: this device is wiped first (crypto databases, wrapping key), then the server is told (the engine's, else `restLogout`). Never throws. */
  signOut(s: EngineSession, restLogout: () => Promise<void>): Promise<void>
  /** Stops everything and wipes the crypto databases (boot without a session, Reset this phone). Never throws. */
  reset(): Promise<void>
  /** The engine, the note or the lock changed in the background (a start finished, another tab let go, the server ended the session). Returns the unsubscribe. */
  onChange(cb: () => void): () => void
}

const LOCK = 'trustweb.matrix.engine'

export function createEngineHost(d: HostDeps): EngineHost {
  let engine: MatrixEngine | null = null
  let building: MatrixEngine | null = null // the engine whose start() is still running
  let note: EngineNote | null = null
  let starting: Promise<void> | null = null
  let release: (() => void) | null = null
  let waiter: AbortController | null = null
  let resetting: Promise<void> = Promise.resolve() // the last reset(); a start that begins after it waits for it
  let gen = 0 // a start belongs to the generation it began in; stop/sign-out/reset begin a new one, which aborts it
  const listeners = new Set<() => void>()
  const emit = (): void => { for (const cb of [...listeners]) cb() }

  const boot = async (s: EngineSession, g: number): Promise<void> => {
    if (d.stale(s)) await d.wipe().catch(() => undefined)
    if (g !== gen) return
    const e = await d.load().then((m) => m.createEngine(s, d.saveDeviceId, () => lost(g))).catch(() => null)
    if (g !== gen) { await Promise.resolve(e?.stop()).catch(() => undefined); return }
    if (!e) { note = 'failed'; return }
    building = e
    try { await e.start() } catch { if (g === gen) note = 'failed'; await Promise.resolve(e.stop()).catch(() => undefined); building = null; return }
    building = null
    if (g !== gen) { await Promise.resolve(e.stop()).catch(() => undefined); return } // aborted while it started: closed again, never installed
    engine = e
  }

  /** The lock callback: hold it while the engine runs. */
  const hold = async (s: EngineSession, g: number, then: () => void): Promise<void> => {
    await boot(s, g)
    then()
    if (engine && g === gen) await new Promise<void>((r) => { release = r }) // the lock stays held while the engine runs
  }

  const run = async (s: EngineSession, g: number): Promise<void> => {
    note = null
    await resetting
    if (!d.locks) { await boot(s, g); return }
    await new Promise<void>((done) => {
      d.locks!.request(LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) { note = 'other-tab'; done(); takeOver(s, g); return }
        await hold(s, g, done)
      }).catch(() => { note = note ?? 'failed'; done() })
    })
  }

  /** m7: the other tab closes -> this one starts, no reload needed. */
  const takeOver = (s: EngineSession, g: number): void => {
    const ac = new AbortController()
    waiter = ac
    d.locks!.request(LOCK, { signal: ac.signal }, async () => {
      if (waiter === ac) waiter = null
      note = null
      if (g !== gen || !d.wanted(s)) { emit(); return } // the other tab signed out or switched "read here" off: nothing to start
      await hold(s, g, emit)
    }).catch(() => undefined) // aborted by stop()
  }

  const halt = async (): Promise<void> => {
    const running = starting // only the start that was running when the halt began (a later one belongs to the new generation)
    gen++
    waiter?.abort(); waiter = null
    note = null
    const e = engine ?? building
    engine = null
    const rel = release; release = null
    await Promise.resolve(e?.stop()).catch(() => undefined)
    rel?.() // the lock frees only after the crypto store is closed (m9)
    await running
  }

  const lost = (g: number): void => {
    if (g !== gen) return
    void halt().then(() => d.wipe()).catch(() => undefined).then(() => { note = 'signed-out'; emit() })
  }

  return {
    start: (s) => engine ? Promise.resolve() : (starting ??= (waiter?.abort(), waiter = null, run(s, gen)).finally(() => { starting = null; emit() })),
    stop: () => { void halt() },
    engine: () => engine,
    note: () => note,
    async signOut(_s, restLogout) {
      const e = engine
      await halt()
      await d.wipe().catch(() => undefined)
      await (e ? e.signOut() : restLogout()).catch(() => undefined)
    },
    reset: () => (resetting = (async () => { await halt(); await d.wipe().catch(() => undefined) })()),
    onChange: (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
  }
}

/** The real wiring: the SDK chunk behind `import()`, Web Locks where the browser has them, the IndexedDB wipe. */
export const browserEngineHost = (saveDeviceId: (id: string) => void): EngineHost =>
  createEngineHost({ load: () => import('./matrix_engine'), locks: typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks as unknown as LockLike) : null, saveDeviceId, wipe: wipeLocalCrypto, stale: (s) => staleCrypto(s), wanted: (s) => sessionWanted(s) })
