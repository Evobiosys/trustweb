// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/**
 * c30 matrix-e2ee: the other side of the encrypted-room test, in Node with the same matrix-js-sdk TrustWeb ships. It plays
 * "Robin Example" and Ada's first device ("Ada's Element") against a throwaway Synapse. The recovery key it makes goes to the
 * test only. Invented names, a local server, in-memory crypto stores: nothing here touches a real account.
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SDK = pathToFileURL(path.resolve(here, '../../../../demo/node_modules/matrix-js-sdk/lib/index.js')).href
const sdk = await import(SDK)
const { encodeRecoveryKey } = await import(pathToFileURL(path.resolve(here, '../../../../demo/node_modules/matrix-js-sdk/lib/crypto-api/recovery-key.js')).href)
const { logger } = await import(pathToFileURL(path.resolve(here, '../../../../demo/node_modules/matrix-js-sdk/lib/logger.js')).href)
logger.setLevel('error') // the SDK's chatter stays out of the test output

const fetchJson = async (url, init) => { const r = await fetch(url, init); return { status: r.status, body: await r.json().catch(() => ({})) } }

/** Register a fresh account (the throwaway server allows it without verification). */
export async function register(hs, username, password, displayName) {
  const first = await fetchJson(`${hs}/_matrix/client/v3/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) })
  const session = first.body.session
  const r = await fetchJson(`${hs}/_matrix/client/v3/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password, auth: { type: 'm.login.dummy', ...(session ? { session } : {}) }, initial_device_display_name: displayName }) })
  if (!r.body.access_token) throw new Error(`register ${username}: ${r.status}`)
  return { userId: r.body.user_id, token: r.body.access_token, deviceId: r.body.device_id }
}

/** A running client with in-memory Rust crypto. `getKey` serves the recovery key to secret storage when asked. */
export async function startClient(hs, acct, getKey) {
  const client = sdk.createClient({
    baseUrl: hs, accessToken: acct.token, userId: acct.userId, deviceId: acct.deviceId,
    cryptoCallbacks: { getSecretStorageKey: async ({ keys }) => (getKey?.() ? [Object.keys(keys)[0], getKey()] : null) },
  })
  await client.initRustCrypto({ useIndexedDB: false })
  await client.startClient({ initialSyncLimit: 10 })
  await new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('first sync timed out')), 60000)
    client.on(sdk.ClientEvent.Sync, (state) => { if (state === 'PREPARED' || state === 'SYNCING') { clearTimeout(t); ok() } })
  })
  return client
}

/** Ada's first device: cross-signing, secret storage with a recovery key, key backup. Returns the encoded recovery key. */
export async function bootstrapAdaFirstDevice(client, username, password) {
  const crypto = client.getCrypto()
  let generated
  const keyHolder = { key: null }
  client.cryptoCallbacks.getSecretStorageKey = async ({ keys }) => (keyHolder.key ? [Object.keys(keys)[0], keyHolder.key] : null)
  await crypto.bootstrapCrossSigning({
    setupNewCrossSigning: true,
    authUploadDeviceSigningKeys: async (makeRequest) => { await makeRequest({ type: 'm.login.password', identifier: { type: 'm.id.user', user: username }, password }) },
  })
  await crypto.bootstrapSecretStorage({
    setupNewSecretStorage: true, setupNewKeyBackup: true,
    createSecretStorageKey: async () => { generated = await crypto.createRecoveryKeyFromPassphrase(); keyHolder.key = generated.privateKey; return generated },
  })
  return generated.encodedPrivateKey
}

/** Poll a condition; no sleeping on a guess. */
export async function waitFor(fn, what, timeoutMs = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)) }
  throw new Error('timed out: ' + what)
}

/** Ada creates an encrypted room with Robin and a bridge marker (protocol id), Robin joins. */
export async function createBridgedRoom(ada, robin, name, protocolId) {
  const { room_id: roomId } = await ada.createRoom({
    name, invite: [robin.getUserId()], preset: 'trusted_private_chat', is_direct: false,
    initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
  })
  await ada.sendStateEvent(roomId, 'uk.half-shot.bridge', { bridgebot: '@bot:hs.local', creator: ada.getUserId(), protocol: { id: protocolId, displayname: protocolId }, channel: { id: 'chan-1' } }, 'example-bridge')
  await robin.joinRoom(roomId)
  await waitFor(async () => (await robin.getCrypto().isEncryptionEnabledInRoom(roomId)) && robin.getRoom(roomId)?.getMember(ada.getUserId()) != null, 'Robin sees the encrypted room')
  return roomId
}

/** Poll until the account's key backup holds at least `n` keys (no sleeping on a guess). */
export async function waitForBackupKeys(hs, token, n, timeoutMs = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = await fetchJson(`${hs}/_matrix/client/v3/room_keys/version`, { headers: { Authorization: `Bearer ${token}` } })
    if (v.body.version) {
      const k = await fetchJson(`${hs}/_matrix/client/v3/room_keys/keys?version=${encodeURIComponent(v.body.version)}`, { headers: { Authorization: `Bearer ${token}` } })
      const count = Object.values(k.body.rooms ?? {}).reduce((a, r) => a + Object.keys(r.sessions ?? {}).length, 0)
      if (count >= n) return count
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('backup never held the key')
}

/** Robin waits for the next text message in a room and returns its decrypted body. */
export function nextText(client, roomId, from, timeoutMs = 30000) {
  return new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('no message from ' + from)), timeoutMs)
    const on = async (event, room) => {
      if (room?.roomId !== roomId || event.getSender() !== from) return
      await client.decryptEventIfNeeded(event)
      if (event.getType() === 'm.room.message') { clearTimeout(t); client.off(sdk.RoomEvent.Timeline, on); ok(event.getContent().body) }
    }
    client.on(sdk.RoomEvent.Timeline, on)
  })
}

export const send = (client, roomId, body) => client.sendTextMessage(roomId, body)
export const stop = (client) => client.stopClient()
export const fetchJsonUrl = fetchJson

/** A well-formed recovery key that is nobody's. */
export const randomRecoveryKey = () => encodeRecoveryKey(crypto.getRandomValues(new Uint8Array(32)))
