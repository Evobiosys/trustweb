// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: the IndexedDB names this device uses for Matrix crypto. SDK-free, so sign-out can wipe them without loading the SDK. */
export const CRYPTO_PREFIX = 'trustweb.matrix'
export const KEYS_DB = 'trustweb.matrix.keys'

/** Every database this module owns (the SDK's `<prefix>::matrix-sdk-crypto*` and the key wrapper). */
export async function wipeLocalCrypto(idb: Pick<IDBFactory, 'databases' | 'deleteDatabase'> = indexedDB): Promise<void> {
  const names = new Set([KEYS_DB, `${CRYPTO_PREFIX}::matrix-sdk-crypto`, `${CRYPTO_PREFIX}::matrix-sdk-crypto-meta`])
  try { for (const d of (await idb.databases?.()) ?? []) if (d.name?.startsWith(CRYPTO_PREFIX)) names.add(d.name) } catch { /* no databases(): the fixed names above */ }
  await Promise.all([...names].map((n) => new Promise<void>((ok) => { const r = idb.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => ok() })))
}
