// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: what the view sees of the encrypted Matrix client. No SDK import here: the view and its tests stub this. */

export interface EngineRoom {
  id: string
  title: string
  lastAt: number
  unread: number
  encrypted: boolean
  /** Bridge protocol id from the room's m.bridge state: 'whatsapp' | 'signal' | 'telegram' | whatever the bridge names itself. */
  network?: string
  /** The other person's Matrix id in a direct chat. */
  dmUserId?: string
}

export interface EngineMsg {
  id: string
  sender: string
  senderName: string
  at: number
  kind: 'text' | 'media' | 'undecryptable' | 'notice'
  /** media: a human label (file name), never a download. undecryptable: empty. */
  text: string
  mine: boolean
  pending?: boolean
  failed?: boolean
}

export interface VerifyState {
  crossSigningOnAccount: boolean
  deviceVerified: boolean
  backup: 'none' | 'available' | 'restored'
}

export type VerifyResult = { ok: true; restored: number } | { ok: false; reason: 'bad-key' | 'no-recovery' | 'network' }

export interface MatrixEngine {
  start(): Promise<void>
  stop(): void
  rooms(): EngineRoom[]
  timeline(roomId: string): EngineMsg[]
  /** true while older messages remain. */
  loadEarlier(roomId: string): Promise<boolean>
  /** Debounced (>= 250 ms). Returns the unsubscribe. */
  onChange(cb: () => void): () => void
  verifyState(): Promise<VerifyState>
  /** The key lives in memory for this one call only (H5). */
  verifyWithRecoveryKey(key: string): Promise<VerifyResult>
  send(roomId: string, text: string): Promise<void>
  /** Server logout, then the crypto store, the key wrapper and the sync data are gone from this device. */
  signOut(): Promise<void>
}

/** What the engine needs of a stored session (matrix.ts MatrixSession, restated so this file imports nothing). */
export interface EngineSession { hs: string; token: string; userId: string; deviceId?: string }

/** The one export of the lazy chunk (matrix_engine.ts). `saveDeviceId` is called when an older session had no device id and whoami supplied it. */
export interface EngineModule {
  createEngine(session: EngineSession, saveDeviceId: (id: string) => void): MatrixEngine
}
