import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BlockedAddressError, ipv6Groups, isPublicAddress, safeGet } from './safeFetch.js'

/** The address the way safeGet sees it: through Node's URL, brackets off. */
function hostOf(link: string): string {
  return new URL(link).hostname.replace(/^\[|\]$/g, '')
}

test('IPv4-mapped IPv6 in the hex form Node writes is judged as its IPv4 (#1418)', () => {
  // Node turns the dotted form into hex, which the old text match missed.
  assert.equal(hostOf('http://[::ffff:127.0.0.1]/'), '::ffff:7f00:1')
  for (const link of [
    'http://[::ffff:7f00:1]/',          // loopback
    'http://[::ffff:127.0.0.1]:8610/',  // loopback, dotted
    'http://[::ffff:a9fe:a9fe]/',       // 169.254.169.254, metadata
    'http://[::ffff:ac1e:1]:8610/',     // 172.30.0.1, the AI broker
    'http://[::ffff:c0a8:101]/',        // 192.168.1.1, the LAN
    'http://[0:0:0:0:0:ffff:7f00:1]/',  // spelled out
    'http://[::7f00:1]/',               // IPv4-compatible
    'http://[::1]/',
    'http://[::]/',
  ]) {
    assert.equal(isPublicAddress(hostOf(link)), false, link)
  }
})

test('mapped and compatible forms of a public IPv4 stay public', () => {
  assert.equal(isPublicAddress('::ffff:8.8.8.8'), true)
  assert.equal(isPublicAddress('::ffff:808:808'), true)
})

test('NAT64, 6to4, Teredo, and other non-global IPv6 are refused', () => {
  for (const ip of [
    '64:ff9b::7f00:1', '64:ff9b::808:808', '64:ff9b:1::1',
    '2002:7f00:1::', '2002:808:808::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '2001:db8::1',
    'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1', '100::1',
    'fe80::1%eth0',
  ]) {
    assert.equal(isPublicAddress(ip), false, ip)
  }
})

test('global unicast IPv6 and public IPv4 are allowed', () => {
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true)
  assert.equal(isPublicAddress('2a00:1450:4009:81f::200e'), true)
  assert.equal(isPublicAddress('8.8.8.8'), true)
  assert.equal(isPublicAddress('127.0.0.1'), false)
  assert.equal(isPublicAddress('172.30.0.1'), false)
  assert.equal(isPublicAddress('not an ip'), false)
})

test('ipv6Groups expands every spelling to eight groups', () => {
  assert.deepEqual(ipv6Groups('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
  assert.deepEqual(ipv6Groups('::ffff:7f00:1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
  assert.deepEqual(ipv6Groups('2001:db8::'), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(ipv6Groups('1:2:3:4:5:6:7:8'), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(ipv6Groups('127.0.0.1'), null)
})

test('safeGet refuses a hex-mapped loopback link before connecting', async () => {
  for (const link of ['http://[::ffff:7f00:1]:1/', 'http://[::ffff:ac1e:1]:8610/', 'http://[::1]:1/', 'http://[::ffff:a9fe:a9fe]/']) {
    await assert.rejects(safeGet(new URL(link), {}, AbortSignal.timeout(2000)), BlockedAddressError, link)
  }
})
