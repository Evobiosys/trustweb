// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: pure mappers, plain event JSON in. No SDK import, so unit tests need no wasm. */
import type { EngineMsg } from './matrix_engine_types'

export interface RawEvent {
  type?: string
  event_id?: string
  sender?: string
  origin_server_ts?: number
  content?: Record<string, unknown>
  unsigned?: { redacted_because?: unknown }
  /** The SDK's local echo state: 'sending' | 'encrypting' | 'queued' | 'not_sent' | null once sent. */
  status?: string | null
}

export interface MapCtx { me: string; nameOf: (userId: string) => string }

/** Recovery keys are base58: case carries information. Only whitespace (spaces, line breaks, NBSP) and zero-width marks go. */
export function normalizeRecoveryKey(raw: string): string {
  return raw.replace(/[\s\u200b-\u200d\u2060\ufeff]+/g, '')
}

/** The protocol id a bridge names in its m.bridge / uk.half-shot.bridge state event(s); the first one that has one. */
export function bridgeNetwork(contents: readonly unknown[]): string | undefined {
  for (const c of contents) {
    const id = (c as { protocol?: { id?: unknown } } | null)?.protocol?.id
    if (typeof id === 'string' && id.trim()) return id.trim().toLowerCase()
  }
  return undefined
}

const MEDIA = new Set(['m.image', 'm.video', 'm.audio', 'm.file'])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** What a media message is called: its file name, else its body. */
export function mediaLabel(content: Record<string, unknown>): string {
  return str(content.filename) || str(content.body)
}

/** One timeline event -> a line, or null for what the room page does not show (state, reactions, edits, redacted). */
export function mapEvent(e: RawEvent, ctx: MapCtx): EngineMsg | null {
  if (e.unsigned?.redacted_because) return null
  const sender = e.sender ?? ''
  const base = {
    id: e.event_id ?? '', sender, senderName: ctx.nameOf(sender) || sender, at: e.origin_server_ts ?? 0, mine: sender === ctx.me,
    ...(e.status === 'sending' || e.status === 'encrypting' || e.status === 'queued' ? { pending: true } : {}),
    ...(e.status === 'not_sent' ? { failed: true } : {}),
  }
  if (e.type === 'm.room.encrypted') return { ...base, kind: 'undecryptable', text: '' }
  const c = e.content ?? {}
  if (e.type === 'm.sticker') return { ...base, kind: 'media', text: str(c.body) }
  if (e.type !== 'm.room.message') return null
  if ((c['m.relates_to'] as { rel_type?: unknown } | undefined)?.rel_type === 'm.replace') return null
  const msgtype = str(c.msgtype)
  if (MEDIA.has(msgtype)) return { ...base, kind: 'media', text: mediaLabel(c) }
  if (typeof c.body !== 'string') return null
  if (msgtype === 'm.notice') return { ...base, kind: 'notice', text: c.body }
  return { ...base, kind: 'text', text: msgtype === 'm.emote' ? `* ${base.senderName} ${c.body}` : c.body }
}

const NETWORKS: Record<string, string> = { whatsapp: 'WhatsApp', signal: 'Signal', telegram: 'Telegram' }

/** The display name of a bridge protocol id: the three known networks as their apps write them, anything else capitalised. */
export const networkLabel = (id: string): string => NETWORKS[id] ?? id.charAt(0).toUpperCase() + id.slice(1)
