// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
import { KEYS_DB } from './matrix_engine_names'

/** Element's "pickle key" pattern: 32 random bytes encrypt the crypto store; a non-extractable AES-GCM key (never readable by script) wraps them, both in IndexedDB. */
export async function storageKey(): Promise<Uint8Array> {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open(KEYS_DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore('k')
    r.onsuccess = () => ok(r.result)
    r.onerror = () => no(r.error)
  })
  const store = (mode: IDBTransactionMode): IDBObjectStore => db.transaction('k', mode).objectStore('k')
  const get = <T>(k: string): Promise<T | undefined> => new Promise((ok, no) => { const r = store('readonly').get(k); r.onsuccess = () => ok(r.result as T | undefined); r.onerror = () => no(r.error) })
  try {
    const wrap = await get<CryptoKey>('wrap')
    const blob = await get<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>('sk')
    if (wrap && blob) return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.iv }, wrap, blob.data))
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, fresh, raw)
    await new Promise<void>((ok, no) => {
      const tx = db.transaction('k', 'readwrite')
      tx.objectStore('k').put(fresh, 'wrap'); tx.objectStore('k').put({ iv, data }, 'sk')
      tx.oncomplete = () => ok(); tx.onerror = () => no(tx.error)
    })
    return raw
  } finally { db.close() }
}
