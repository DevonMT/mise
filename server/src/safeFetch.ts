/**
 * Fetch a page for the link importer without letting the link reach anything
 * private.
 *
 * Mise runs on the mini itself, so a plain fetch() of a user's link can reach
 * 127.0.0.1, the LAN, the docker bridge (the AI broker at 172.30.0.1:8610)
 * and the platform. With one user that was Devon pointing at his own house;
 * with a friend on the Full tier it is a way in, and the page text comes back
 * to them through the parsed items.
 *
 * The check runs in the socket's own DNS lookup, so the address that is
 * checked is the address that is connected to. Checking first and then
 * calling fetch() would resolve twice, and a hostile DNS server can answer
 * "public" to the check and "127.0.0.1" to the connect. Redirects are
 * followed by hand for the same reason: every hop goes through the same
 * lookup.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { pipeline } from 'node:stream'
import zlib from 'node:zlib'

const MAX_REDIRECTS = 5
const MAX_BYTES = 3 * 1024 * 1024

export class BlockedAddressError extends Error {}

/**
 * An IPv6 address as its eight 16-bit groups, or null when it is not one.
 * Handles "::" and a trailing dotted quad ("::ffff:127.0.0.1"). A zone id
 * ("fe80::1%eth0") is refused: only link-local addresses carry one.
 */
export function ipv6Groups(ip: string): number[] | null {
  if (isIP(ip) !== 6 || ip.includes('%')) return null
  let v = ip.toLowerCase()
  const quad = v.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (quad) {
    const [a, b, c, d] = quad.slice(1).map(Number)
    v = v.slice(0, quad.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16)
  }
  const halves = v.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0) return null
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => parseInt(g, 16))
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) return null
  return groups
}

/** Whether an address is somewhere on the public internet. */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return false          // this-net, private, loopback
    if (a === 100 && b >= 64 && b <= 127) return false           // carrier-grade NAT
    if (a === 169 && b === 254) return false                     // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false            // private, incl. the docker bridges
    if (a === 192 && b === 168) return false                     // private, the LAN
    const c = Number(ip.split('.')[2])
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false // IETF assignments, documentation (192.0.78.x is WordPress.com)
    if (a === 198 && (b === 18 || b === 19)) return false        // benchmarking
    if (a >= 224) return false                                   // multicast, reserved, broadcast
    return true
  }
  // Judged on the parsed groups, never on the text: Node's URL writes
  // [::ffff:127.0.0.1] as [::ffff:7f00:1], and a text match on the dotted form
  // let that reach loopback (#1418).
  const g = ipv6Groups(ip)
  if (!g) return false
  const v4 = () => `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`
  if (g.slice(0, 5).every((x) => x === 0)) {
    // IPv4-mapped (::ffff:a.b.c.d) is judged as the IPv4 it carries. The
    // rest of ::/80 (::, ::1, the deprecated IPv4-compatible ::a.b.c.d) is
    // never public.
    return g[5] === 0xffff && isPublicAddress(v4())
  }
  // Only global unicast (2000::/3) is public. This leaves out unique local
  // (fc00::/7), link-local and site-local (fe80::/9), multicast (ff00::/8),
  // discard (100::/64), and the NAT64 prefixes (64:ff9b::/96, 64:ff9b:1::/48),
  // which a translator on the path would turn into any IPv4 at all.
  if ((g[0] & 0xe000) !== 0x2000) return false
  if (g[0] === 0x2002) return false                              // 6to4: carries an IPv4
  if (g[0] === 0x2001 && g[1] === 0) return false                // Teredo: carries an IPv4
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false           // documentation
  return true
}

/** dns.lookup, refusing to hand back any address that is not public. */
function guardedLookup(
  hostname: string,
  options: object,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  // IPv4 only. The mini has global IPv6 addresses, and an address inside its
  // own /64 (its own, or a neighbor's router or NAS) looks public by range
  // but is the LAN. Recipe sites all answer on IPv4.
  dnsLookup(hostname, { ...options, family: 4, all: true }, (err, addresses) => {
    if (err) return callback(err, '')
    const list = addresses as LookupAddress[]
    // Every answer must be public, not just the first: the socket may try any.
    const bad = list.find((a) => !isPublicAddress(a.address))
    if (!list.length || bad) {
      return callback(new BlockedAddressError(`${hostname} is not a public address`), '')
    }
    if ((options as { all?: boolean }).all) return callback(null, list)
    callback(null, list[0].address, list[0].family)
  })
}

export type SafeResponse = { status: number; contentType: string; body: string }

function once(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<http.IncomingMessage> {
  // A literal IP skips DNS entirely, so it is checked here instead.
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // An IPv6 literal is refused outright, for the reason guardedLookup asks
  // for IPv4 only.
  if (isIP(host) === 6 || (isIP(host) && !isPublicAddress(host))) {
    return Promise.reject(new BlockedAddressError(`${host} is not a public address`))
  }
  const mod = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = mod.request(url, {
      method: 'GET', headers, signal, lookup: guardedLookup as never,
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

function readBody(res: http.IncomingMessage): Promise<string> {
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase()
  const decoder =
    enc === 'gzip' ? zlib.createGunzip()
    : enc === 'deflate' ? zlib.createInflate()
    : enc === 'br' ? zlib.createBrotliDecompress()
    : null
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (err: Error | null) => {
      if (done) return
      done = true
      if (err) reject(err)
      else resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onData = (c: Buffer) => {
      if (done) return
      size += c.length
      // A recipe page is never megabytes; a stream that is gets cut off.
      if (size > MAX_BYTES) { finish(null); res.destroy(); return }
      chunks.push(c)
    }
    // pipeline, not pipe: an abort (the 12 s timeout) or a dropped socket
    // must reach the decoder too, or a compressed body never settles.
    if (decoder) {
      decoder.on('data', onData)
      pipeline(res, decoder, (err) => finish(err ?? null))
    } else {
      res.on('data', onData)
      res.on('end', () => finish(null))
      res.on('error', finish)
      res.on('close', () => { if (!res.complete) finish(new Error('the connection closed early')) })
    }
  })
}

/** GET a public http(s) URL, following up to five redirects, each one checked. */
export async function safeGet(start: URL, headers: Record<string, string>, signal: AbortSignal): Promise<SafeResponse> {
  let url = start
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BlockedAddressError('only http/https links work')
    }
    const res = await once(url, { ...headers, 'accept-encoding': 'gzip, deflate, br' }, signal)
    const status = res.statusCode ?? 0
    const loc = res.headers.location
    if (status >= 300 && status < 400 && loc) {
      res.resume()
      url = new URL(loc, url)
      continue
    }
    return { status, contentType: String(res.headers['content-type'] ?? ''), body: await readBody(res) }
  }
  throw new Error('the link redirected too many times')
}
/** For tests only. */
export const readBodyForTest = readBody
