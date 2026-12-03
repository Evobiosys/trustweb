// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-engine: owns the lazy load of the SDK chunk, the one-engine-per-browser-profile lock (two writers corrupt the crypto
 * store) and the fallback. SDK-free: the chunk comes in through `load`, so unit tests stub it and never see wasm.
 */
import { wipeLocalCrypto } from './matrix_engine_names'
import type { EngineModule, EngineSession, MatrixEngine } from './matrix_engine_types'

/** other-tab: the lock is held by another tab. failed: the chunk, IndexedDB or the first sync did not work. */
export type EngineNote = 'other-tab' | 'failed'

export interface LockLike { request(name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void>): Promise<unknown> }
export interface HostDeps { load: () => Promise<EngineModule>; locks: LockLike | null; saveDeviceId: (id: string) => void; wipe: () => Promise<void> }

export interface EngineHost {
  start(s: EngineSession): Promise<void>
  stop(): void
  engine(): MatrixEngine | null
  note(): EngineNote | null
  /** Server logout (the engine's, else `restLogout`), then this device's crypto store goes. Never throws. */
  signOut(s: EngineSession, restLogout: () => Promise<void>): Promise<void>
}

const LOCK = 'trustweb.matrix.engine'

export function createEngineHost(d: HostDeps): EngineHost {
  let engine: MatrixEngine | null = null
  let note: EngineNote | null = null
  let starting: Promise<void> | null = null
  let release: (() => void) | null = null

  const boot = async (s: EngineSession): Promise<void> => {
    const e = await d.load().then((m) => m.createEngine(s, d.saveDeviceId)).catch(() => null)
    if (!e) { note = 'failed'; return }
    try { await e.start(); engine = e } catch { e.stop(); note = 'failed' }
  }

  const run = async (s: EngineSession): Promise<void> => {
    note = null
    if (!d.locks) { await boot(s); return }
    await new Promise<void>((done) => {
      d.locks!.request(LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) { note = 'other-tab'; done(); return }
        await boot(s)
        done()
        if (engine) await new Promise<void>((r) => { release = r }) // the lock stays held while the engine runs
      }).catch(() => { note = note ?? 'failed'; done() })
    })
  }

  const stop = (): void => { engine?.stop(); engine = null; note = null; release?.(); release = null }

  return {
    start: (s) => engine ? Promise.resolve() : (starting ??= run(s).finally(() => { starting = null })),
    stop,
    engine: () => engine,
    note: () => note,
    async signOut(_s, restLogout) {
      await (engine ? engine.signOut() : restLogout()).catch(() => undefined)
      stop()
      await d.wipe().catch(() => undefined)
    },
  }
}

/** The real wiring: the SDK chunk behind `import()`, Web Locks where the browser has them, the IndexedDB wipe. */
export const browserEngineHost = (saveDeviceId: (id: string) => void): EngineHost =>
  createEngineHost({ load: () => import('./matrix_engine'), locks: typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks as unknown as LockLike) : null, saveDeviceId, wipe: wipeLocalCrypto })
