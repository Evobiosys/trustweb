// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: the IndexedDB names and localStorage keys this device uses for Matrix. SDK-free, so sign-out and "Reset this phone" can wipe them without loading the SDK. */
export const CRYPTO_PREFIX = 'trustweb.matrix'
export const KEYS_DB = 'trustweb.matrix.keys'

export const SESSION_KEY = 'trustweb.matrix.session'
export const PENDING_KEY = 'trustweb.matrix.sso-hs'
export const READ_HERE_KEY = 'trustweb.matrix.read-here'
export const LAST_HS_KEY = 'trustweb.matrix.last-hs' // c30 matrix-engine: the server that last signed in, the next prefill
/** c31 (M4): "<user>|<device>" the crypto store was created for; a store that belongs to someone else is wiped before any engine start. */
export const OWNER_KEY = 'trustweb.matrix.crypto-owner'

export const cryptoOwner = (s: { userId: string; deviceId?: string }): string => `${s.userId}|${s.deviceId ?? ''}`

/** True when a crypto store exists for another user or device than this session (a session without a device id yet matches any device of its user). */
export function staleCrypto(s: { userId: string; deviceId?: string }, ls: Pick<Storage, 'getItem'> = localStorage): boolean {
  const mark = ls.getItem(OWNER_KEY)
  if (mark === null) return false
  const [user, device] = mark.split('|')
  return user !== s.userId || (!!s.deviceId && device !== s.deviceId)
}

/** The stored session is still this one (same token) and "read here" is on. */
export function sessionWanted(s: { token: string }, ls: Pick<Storage, 'getItem'> = localStorage): boolean {
  try { return (JSON.parse(ls.getItem(SESSION_KEY) ?? 'null') as { token?: string } | null)?.token === s.token && ls.getItem(READ_HERE_KEY) === '1' } catch { return false }
}

/** Every database this module owns (the SDK's `<prefix>::matrix-sdk-crypto*` and the key wrapper), and the owner mark. */
export async function wipeLocalCrypto(idb: Pick<IDBFactory, 'databases' | 'deleteDatabase'> = indexedDB): Promise<void> {
  const names = new Set([KEYS_DB, `${CRYPTO_PREFIX}::matrix-sdk-crypto`, `${CRYPTO_PREFIX}::matrix-sdk-crypto-meta`])
  try { for (const d of (await idb.databases?.()) ?? []) if (d.name?.startsWith(CRYPTO_PREFIX)) names.add(d.name) } catch { /* no databases(): the fixed names above */ }
  await Promise.all([...names].map((n) => new Promise<void>((ok) => { const r = idb.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => ok() })))
  localStorage.removeItem(OWNER_KEY)
}

/** c31 (M5): "Reset this phone" forgets Matrix on this device: session, token, read-here, last server, crypto databases and the wrapping key. No server call. */
export async function wipeMatrixDevice(): Promise<void> {
  for (const k of [SESSION_KEY, PENDING_KEY, READ_HERE_KEY, LAST_HS_KEY, OWNER_KEY]) localStorage.removeItem(k)
  await wipeLocalCrypto().catch(() => undefined)
}
