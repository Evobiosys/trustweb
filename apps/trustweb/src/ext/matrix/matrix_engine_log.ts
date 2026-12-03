// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c31 matrix-review-fixes (m1): the logger handed to the SDK. Silent below WARN; WARN and ERROR lines lose room ids, user ids, aliases
 * and event ids before they reach the console. SDK-free (the SDK's Logger shape is restated), so it is unit-tested without the SDK.
 */
export interface QuietLogger {
  trace(...a: unknown[]): void; debug(...a: unknown[]): void; info(...a: unknown[]): void; log(...a: unknown[]): void
  warn(...a: unknown[]): void; error(...a: unknown[]): void
  getChild(name: string): QuietLogger
}

const MATRIX_ID = /[!@#][^\s:,;()[\]'"<>]+:[^\s,;()[\]'"<>]+/g
const EVENT_ID = /\$[A-Za-z0-9_+/=-]{10,}/g
const ROOM_ID_NO_SERVER = /![A-Za-z0-9_+/=-]{20,}/g // room version 12 ids carry no server part
export const scrub = (s: string): string => s.replace(MATRIX_ID, '[id]').replace(EVENT_ID, '[id]').replace(ROOM_ID_NO_SERVER, '[id]')

/** A line's arguments, reduced to scrubbed text: errors keep name + message (no stack), other objects are not printed. */
export const scrubArgs = (args: unknown[]): string[] =>
  args.map((a) => (typeof a === 'string' ? scrub(a) : a instanceof Error ? scrub(`${a.name}: ${a.message}`) : a !== null && typeof a === 'object' ? '[object]' : String(a)))

const noop = (): void => undefined

export function quietLogger(): QuietLogger {
  const l: QuietLogger = {
    trace: noop, debug: noop, info: noop, log: noop,
    warn: (...a) => console.warn(...scrubArgs(a)),
    error: (...a) => console.error(...scrubArgs(a)),
    getChild: () => l,
  }
  return l
}

/** loglevel's methodFactory for the SDK's module-level root logger (children created from it copy this factory). */
export const quietMethodFactory = (name: string): ((...a: unknown[]) => void) =>
  name === 'warn' ? (...a) => console.warn(...scrubArgs(a)) : name === 'error' ? (...a) => console.error(...scrubArgs(a)) : noop
