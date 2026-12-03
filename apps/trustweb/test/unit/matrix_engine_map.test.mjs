// SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
/** c30 matrix-engine: the pure mappers. Invented people ("Ada Example", "Robin Example"), no SDK, no network. */
import { bridgeNetwork, mapEvent, mediaLabel, networkLabel, normalizeRecoveryKey } from '../../src/ext/matrix/matrix_engine_map.ts'

const ctx = { me: '@ada:example.test', nameOf: (id) => ({ '@ada:example.test': 'Ada Example', '@robin:example.test': 'Robin Example' })[id] ?? '' }
const ev = (type, content, extra = {}) => ({ type, event_id: '$e1', sender: '@robin:example.test', origin_server_ts: 1700000000000, content, ...extra })

describe('mapEvent', () => {
  it('text from another person', () => {
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.text', body: 'hello 1' }), ctx)).toEqual({
      id: '$e1', sender: '@robin:example.test', senderName: 'Robin Example', at: 1700000000000, kind: 'text', text: 'hello 1', mine: false,
    })
  })
  it('own message is marked, name falls back to the id', () => {
    const m = mapEvent(ev('m.room.message', { msgtype: 'm.text', body: 'x' }, { sender: '@ada:example.test' }), ctx)
    expect(m.mine).toBe(true)
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.text', body: 'x' }, { sender: '@zed:example.test' }), ctx).senderName).toBe('@zed:example.test')
  })
  it('notice and emote', () => {
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.notice', body: 'bridge connected' }), ctx)).toMatchObject({ kind: 'notice', text: 'bridge connected' })
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.emote', body: 'waves' }), ctx)).toMatchObject({ kind: 'text', text: '* Robin Example waves' })
  })
  it('media becomes a label, never a url', () => {
    const m = mapEvent(ev('m.room.message', { msgtype: 'm.image', body: 'IMG_1.jpg', url: 'mxc://example.test/abc' }), ctx)
    expect(m).toMatchObject({ kind: 'media', text: 'IMG_1.jpg' })
    expect(JSON.stringify(m)).not.toContain('mxc')
    expect(mediaLabel({ msgtype: 'm.file', body: 'caption', filename: 'plan.pdf' })).toBe('plan.pdf')
    expect(mapEvent(ev('m.sticker', { body: 'wave' }), ctx)).toMatchObject({ kind: 'media', text: 'wave' })
  })
  it('an event the keys do not open', () => {
    expect(mapEvent(ev('m.room.encrypted', { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'zzz' }), ctx)).toMatchObject({ kind: 'undecryptable', text: '' })
  })
  it('local echo states', () => {
    const c = { msgtype: 'm.text', body: 'reply' }
    expect(mapEvent(ev('m.room.message', c, { status: 'sending' }), ctx).pending).toBe(true)
    expect(mapEvent(ev('m.room.message', c, { status: 'not_sent' }), ctx).failed).toBe(true)
    expect(mapEvent(ev('m.room.message', c, { status: null }), ctx)).not.toHaveProperty('pending')
  })
  it('skips state, reactions, edits, redacted', () => {
    expect(mapEvent(ev('m.room.member', { membership: 'join' }), ctx)).toBeNull()
    expect(mapEvent(ev('m.reaction', { 'm.relates_to': { key: '+1' } }), ctx)).toBeNull()
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.text', body: '* fixed', 'm.relates_to': { rel_type: 'm.replace', event_id: '$e0' } }), ctx)).toBeNull()
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.text', body: 'gone' }, { unsigned: { redacted_because: {} } }), ctx)).toBeNull()
    expect(mapEvent(ev('m.room.message', { msgtype: 'm.text' }), ctx)).toBeNull()
  })
})

describe('bridgeNetwork', () => {
  it('reads the protocol id of m.bridge and uk.half-shot.bridge', () => {
    expect(bridgeNetwork([{ bridgebot: '@bot:example.test', protocol: { id: 'whatsapp', displayname: 'WhatsApp' } }])).toBe('whatsapp')
    expect(bridgeNetwork([{}, { protocol: { id: 'Signal' } }])).toBe('signal')
    expect(bridgeNetwork([{ protocol: { id: 'telegram' } }])).toBe('telegram')
  })
  it('none without a bridge', () => {
    expect(bridgeNetwork([])).toBeUndefined()
    expect(bridgeNetwork([{ protocol: {} }, null, 'x'])).toBeUndefined()
  })
})

describe('normalizeRecoveryKey', () => {
  const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let seed = 7
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  const key = () => Array.from({ length: 48 }, () => ALPHA[rnd(ALPHA.length)]).join('')
  const SPACES = [' ', '\n', '\r\n', '\t', ' ', '  ', ' ']
  const spaced = (k, every) => (k.match(new RegExp(`.{1,${every}}`, 'g')) ?? []).map((g) => g + SPACES[rnd(SPACES.length)]).join('')

  it('any spacing gives the same key back (generated)', () => {
    for (let i = 0; i < 200; i++) {
      const k = key()
      expect(normalizeRecoveryKey(spaced(k, 1 + rnd(8)))).toBe(k)
      expect(normalizeRecoveryKey('  ' + spaced(k, 4) + '\n')).toBe(k)
    }
  })
  it('base58 is case sensitive: a flipped case never equals the key (generated)', () => {
    for (let i = 0; i < 200; i++) {
      const k = key()
      const flipped = k.replace(/[A-Za-z]/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
      if (flipped === k) continue
      expect(normalizeRecoveryKey(spaced(flipped, 4))).not.toBe(k)
      expect(normalizeRecoveryKey(spaced(k, 4)).toLowerCase()).not.toBe(normalizeRecoveryKey(spaced(k, 4)))
    }
  })
  it('zero-width marks from a paste go too', () => {
    expect(normalizeRecoveryKey('EsTc​ 1Fgh‍ ﻿xyz')).toBe('EsTc1Fghxyz')
  })
})

/* c30 matrix-rooms-live */
describe('networkLabel', () => {
  it('names the bridged networks the way their apps write them', () => {
    expect(networkLabel('whatsapp')).toBe('WhatsApp')
    expect(networkLabel('signal')).toBe('Signal')
    expect(networkLabel('telegram')).toBe('Telegram')
  })
  it('any other protocol id: capitalised, never empty', () => {
    expect(networkLabel('discord')).toBe('Discord')
    expect(networkLabel('gmessages')).toBe('Gmessages')
    expect(networkLabel('')).toBe('')
  })
})
