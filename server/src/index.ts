import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import * as jose from 'jose'
import { askStructured, BrokerError } from './broker.js'
import { BlockedAddressError, safeGet, type SafeResponse } from './safeFetch.js'
import {
  PARSE_SCHEMA,
  parseSystem,
  PRICES_SCHEMA,
  pricesSystem,
  PLACE_RULE,
  STORE_REF,
  shopperLine,
  REFINE_SCHEMA,
  refineSystem,
  refineLines,
  alignRefine,
  STANDARDIZE_SCHEMA,
  STANDARDIZE_SYSTEM,
  standardizePrompt,
  standardizeRequest,
  parseReply,
  standardizeReply,
  SPLIT_SCHEMA,
  SPLIT_SYSTEM,
  splitPrompt,
  splitReply,
  splitRequest,
} from './parseContract.js'
import { ASK_MAX_TOKENS, ASK_SCHEMA, ASK_SYSTEM, askPrompt, askReply, askRequest } from './askContract.js'
import { authorize, brokerFailure, capFrom, createCallCap, crossSiteWrite, isOwner, MAX_BODY, MAX_PARSE_BODY, SECURITY_HEADERS, unexpectedFailure } from './guard.js'
import { timingSafeEqual } from 'node:crypto'

const IMAGE_MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
type ImageMedia = (typeof IMAGE_MEDIA)[number]

// Load server/.env if present (Node 20.12+/24 built-in — no dotenv needed).
try {
  process.loadEnvFile()
} catch {
  /* no .env file — rely on the ambient environment */
}

const PORT = Number(process.env.PORT ?? 8787)
// Production binds to the host's address on the host_gateway Docker network
// (172.30.21.1, set in mise.service), so only the gateway can reach it. Unset in
// development, where every interface is fine.
const HOST = process.env.HOST || undefined
// No Anthropic client and no key here: every model call goes to the ai-broker.
const BROKER_URL = (process.env.BROKER_URL ?? 'http://172.30.0.1:8610').replace(/\/+$/, '')

// This server used to be tailnet-only, so "no auth" was safe: Tailscale WAS
// the auth. It is now reachable from the internet via Cloudflare Tunnel at
// mise.devondoes.dev, so it needs its own door.
//
// Cloudflare Access cannot be that door: the PWA is served from
// devontroedel.com and calls this cross-origin, and Access answers an
// unauthenticated request with a 302 to an interactive login page — which an
// XHR cannot complete. So the check lives here, and the key is entered by hand
// in Settings (localStorage) rather than shipped in the public bundle.
// Preferred door: Cloudflare Access. The app is served from this same origin
// (mise.devondoes.dev), so the browser sends the Access cookie automatically and
// Cloudflare hands us a signed JWT. We verify it here rather than trusting the
// header, because :8787 is still reachable on the LAN and over the tailnet —
// the edge is not the only way in.
const ACCESS_TEAM_DOMAIN = (process.env.ACCESS_TEAM_DOMAIN ?? '').trim()
const ACCESS_AUD = (process.env.ACCESS_AUD ?? '').trim()
const JWKS =
  ACCESS_TEAM_DOMAIN
    ? jose.createRemoteJWKSet(
        new URL(`https://${ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`),
      )
    : null

/** Verified Access email, or null. Never throws. */
async function accessEmail(token: string | undefined): Promise<string | null> {
  if (!token || !JWKS || !ACCESS_AUD) return null
  try {
    const { payload } = await jose.jwtVerify(token, JWKS, {
      issuer: `https://${ACCESS_TEAM_DOMAIN}`,
      audience: ACCESS_AUD,
    })
    return (payload.email as string | undefined) ?? 'unknown'
  } catch {
    return null
  }
}

/**
 * The platform gateway's door.
 *
 * Two headers, and both are required. X-Platform-User carries the email and the
 * gateway sets it unconditionally, so a browser cannot smuggle its own value
 * through. But :8787 is reachable from every container on the Docker bridge,
 * and any of them could send that header directly -- so X-Gateway-Token is a
 * shared secret proving the request actually came through the gateway. Without
 * it, trusting the identity header would mean trusting every container on the
 * network to be honest about who it claims to be.
 *
 * Compared byte-for-byte in constant time, like any other secret here.
 */
const GATEWAY_TOKEN = (process.env.GATEWAY_TOKEN ?? '').trim()

function gatewayEmail(
  token: string | undefined,
  user: string | undefined,
): string | null {
  if (!GATEWAY_TOKEN || !token) return null
  const a = Buffer.from(token, 'utf8')
  const b = Buffer.from(GATEWAY_TOKEN, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  const email = user?.trim()
  return email ? email : null
}

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
// Backstop: if the key ever leaks, this caps the damage at a known number of
// calls per day instead of an unbounded API bill. Per person (see guard.ts), so
// one user cannot use up another's day, under a ceiling for everyone together.
const DAILY_CALL_CAP = capFrom(process.env.DAILY_CALL_CAP, 200)

type Vars = { caller: string; owner: boolean }
const app = new Hono<{ Variables: Vars }>()

// Security headers on every answer, the page and the API alike (#1418). The
// session cookie is scoped to all of .devondoes.dev, so script running here
// could reach every estate app: the CSP allows only this origin's scripts.
app.use('*', async (c, next) => {
  await next()
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v)
})

// A POST from another estate host (same site, so the cookie rides along) must
// not reach a model on the caller's allowance. See crossSiteWrite in guard.ts.
app.use('/api/*', async (c, next) => {
  const refused = crossSiteWrite(c.req.method, {
    mise: c.req.header('x-mise'),
    fetchSite: c.req.header('sec-fetch-site'),
  })
  if (refused) return c.json({ error: refused }, 403)
  return next()
})


app.use(
  '/api/*',
  cors({
    // No allow-list configured -> stay permissive, so a LAN/dev setup still
    // works. With one configured, only those origins may call.
    origin: (origin) =>
      !origin || ALLOWED_ORIGINS.length === 0
        ? origin || '*'
        : ALLOWED_ORIGINS.includes(origin)
          ? origin
          : null,
    // x-mise is what marks a write as Mise's own (crossSiteWrite, guard.ts),
    // so only a listed origin may send it. With no list (open CORS) any page
    // could, so it stays off: a dev build on another port then needs
    // ALLOWED_ORIGINS=http://localhost:5173 in server/.env.
    allowHeaders: ALLOWED_ORIGINS.length ? ['content-type', 'x-mise'] : ['content-type'],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
  }),
)

const callCap = createCallCap(DAILY_CALL_CAP, undefined, capFrom(process.env.GLOBAL_DAILY_CAP, DAILY_CALL_CAP * 5))

/** Spend one of the caller's calls; a 429 Response when they are out, else null. Called just before a model call, so a bad request or a dead link spends nothing. The owner has no cap and uses up nobody else's (devondoes #1573). */
function overCap(c: Context<{ Variables: Vars }>) {
  return c.get('owner') || callCap.take(c.get('caller'))
    ? null
    : c.json({ error: "You have used today's AI allowance. Try again tomorrow." }, 429)
}

app.use('/api/*', async (c, next) => {
  // /api/health stays open: it is the tunnel's and Mission Control's probe and
  // it reveals nothing but liveness.
  if (c.req.path === '/api/health' || c.req.method === 'OPTIONS') return next()

  // The gateway is checked first: it is the door this service is meant to be
  // behind now, and Access remains only until its application is removed.
  const viaGateway = gatewayEmail(c.req.header('x-gateway-token'), c.req.header('x-platform-user'))
  const email = viaGateway ?? await accessEmail(c.req.header('cf-access-jwt-assertion'))
  if (!email) {
    // Fail closed. With no door at all this is a deployment mistake, and saying
    // so is more useful than a 401 that reads like a rejected password.
    if (!JWKS && !GATEWAY_TOKEN) {
      return c.json(
        { error: 'Server misconfigured: neither GATEWAY_TOKEN nor Access is set.' },
        503,
      )
    }
    return c.json({ error: 'Sign in to use the AI features.' }, 401)
  }

  // Carried to the broker so a per-person allowance can bite and the ledger can
  // say who spent what. Not an authorization input — the door above already
  // decided that.
  c.set('caller', email)
  c.set('owner', isOwner(Boolean(viaGateway), c.req.header('x-platform-groups')))

  // WHO MAY CALL WHAT, ENFORCED HERE (rules and reasons in guard.ts). Lite ("no
  // AI features") used to be a promise the app kept by hiding three buttons;
  // anyone with a Lite grant could still post to /api/parse with curl. Devon's
  // rule: nobody but him reaches a model unless AI is deliberately turned on
  // for them, which the gateway states as the `full` variant. /api/status, which
  // describes how this server is wired, is the owner's only.
  const denied = authorize(c.req.path, Boolean(viaGateway), {
    variant: c.req.header('x-platform-variant'),
    groups: c.req.header('x-platform-groups'),
  })
  if (denied) return c.json({ error: denied.error }, denied.status)

  return next()
})

// After the door, so an unsigned caller never gets a body read into memory.
// The gateway lets 50 MB through. A photo is the biggest thing Mise is sent:
// the model takes an image up to 5 MB, which is about 6.7 MB as base64.
const tooLarge = (c: Context) => c.json({ error: 'That is too large to send. Try a smaller photo or less text.' }, 413)
app.use('/api/parse', bodyLimit({ maxSize: MAX_PARSE_BODY, onError: tooLarge }))
app.use('/api/*', async (c, next) =>
  c.req.path === '/api/parse' ? next() : bodyLimit({ maxSize: MAX_BODY, onError: tooLarge })(c, next),
)

// Public (Access bypass) so the tunnel and Mission Control can probe it.
// Liveness ONLY — anything about how this server is configured belongs behind
// the door, not in an unauthenticated response.
app.get('/api/health', (c) => c.json({ ok: true }))

// The detail that /api/health used to leak. Sits under /api/* so it is covered
// by the auth middleware.
app.get('/api/status', (c) =>
  c.json({
    ok: true,
    // This server holds no key; the broker does. What matters here is
    // whether the broker is reachable at all, which /api/parse reports.
    broker: BROKER_URL,
    locked: Boolean(GATEWAY_TOKEN) || Boolean(JWKS),
    auth: GATEWAY_TOKEN ? 'gateway' : JWKS ? 'access' : 'none',
    model: 'claude-sonnet-5',
    dailyCap: DAILY_CALL_CAP,
  }),
)

/**
 * POST /api/parse
 * body: { type: 'text' | 'url', content: string }
 * -> the parse contract (sourceType, recipeTitle, servings, items[])
 */
app.post('/api/parse', async (c) => {
  let body: { type?: string; content?: string; mediaType?: string; estimates?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }

  const type =
    body.type === 'url' ? 'url' : body.type === 'image' ? 'image' : 'text'
  const raw = (body.content ?? '').trim()
  if (!raw) return c.json({ error: 'Empty content.' }, 400)

  let userContent: string
  // Images travel beside the prompt rather than inside it: the broker builds
  // the provider-shaped message, so this file no longer has to know that shape.
  let images: { media_type: string; data: string }[] = []

  if (type === 'image') {
    const img = parseImage(raw, body.mediaType)
    if (!img) return c.json({ error: 'Unsupported or malformed image.' }, 400)
    images = [{ media_type: img.media, data: img.data }]
    userContent =
      'This is a photo of a handwritten or whiteboard grocery list, or a recipe. Read every item and parse it.'
  } else if (type === 'url') {
    let text: string
    try {
      text = await fetchReadable(raw)
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      // One journal line per failed import (`journalctl -u mise`): the host and
      // why, never the full URL (paths and queries can carry tokens).
      console.warn(`link import failed: host=${linkHost(raw)} reason="${why}"${causeCode(e)}`)
      return c.json(
        { error: `Couldn't read that link — ${why}. Try copying the recipe text and pasting it instead.` },
        502,
      )
    }
    userContent = `The following text was extracted from a recipe web page. Parse it.\n\n${text}`
  } else {
    userContent = raw
  }

  const capped = overCap(c)
  if (capped) return capped

  // Estimates only for a client that stores their flags (#774).
  const estimates = body.estimates === true
  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: userContent,
      schema: PARSE_SCHEMA,
      system: parseSystem(estimates),
      images,
    })
    // Said back, so the client knows the model really was asked for estimates.
    return c.json(parseReply(data, estimates))
  } catch (e) {
    console.error('parse error:', e)
    // Keep the broker's status. A refusal (422) and an exhausted budget (429)
    // are not server faults, and flattening them to 500 tells the person
    // holding the phone the wrong thing about what to do next.
    // The broker's own detail stays in the journal (logged above), never in
    // what the person sees.
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'parse that', 'parse')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('parse that')
    return c.json({ error: f.error }, f.status)
  }
})

/**
 * POST /api/prices
 * body: { store: string, area?: string, items: [{canonicalKey, displayName, unit?}] }
 * -> { prices: [{canonicalKey, price}] }
 */
app.post('/api/prices', async (c) => {
  let body: { store?: string; area?: string; items?: Array<{ canonicalKey: string; displayName: string; unit?: string }> }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }
  const shopper = shopperLine(body.store, body.area)
  const items = (body.items ?? []).slice(0, 300)
  if (items.length === 0) return c.json({ prices: [] })

  const list = items
    .map((i) => `- ${i.canonicalKey}: ${i.displayName}${i.unit ? ` (${i.unit})` : ''}`)
    .join('\n')

  const capped = overCap(c)
  if (capped) return capped

  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: `${shopper}\n\nPrice these items:\n${list}`,
      schema: PRICES_SCHEMA,
      system: pricesSystem(STORE_REF) + PLACE_RULE,
    })
    return c.json(data)
  } catch (e) {
    console.error('prices error:', e)
    // Keep the broker's status. A refusal (422) and an exhausted budget (429)
    // are not server faults, and flattening them to 500 tells the person
    // holding the phone the wrong thing about what to do next.
    // The broker's own detail stays in the journal (logged above), never in
    // what the person sees.
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'price those items', 'price')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('price those items')
    return c.json({ error: f.error }, f.status)
  }
})

/**
 * POST /api/refine
 * body: { store: string, area?: string, items: [{canonicalKey, displayName, unit?, quantity?}] }
 *   quantity (#811): what a recipe needs, so the counts cover it.
 * -> { items: [{canonicalKey, options: [{label, brand, count, sizeAmount, sizeUnit, packaging, price, section}]}] }
 */
app.post('/api/refine', async (c) => {
  let body: { store?: string; area?: string; items?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }
  const shopper = shopperLine(body.store, body.area)
  const { keys, names, text: list } = refineLines(body.items)
  if (keys.length === 0) return c.json({ items: [] })

  const capped = overCap(c)
  if (capped) return capped

  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: `${shopper}\n\nGive options for these items:\n${list}`,
      schema: REFINE_SCHEMA,
      system: refineSystem(STORE_REF) + PLACE_RULE,
    })
    // The client files options under its own keys: map the answer back onto them.
    const { items, realigned } = alignRefine(data, { keys, names })
    if (realigned || items.length < keys.length) {
      console.warn(`refine: ${realigned} answer(s) realigned, ${items.length}/${keys.length} matched`)
    }
    return c.json({ items })
  } catch (e) {
    console.error('refine error:', e)
    // Keep the broker's status. A refusal (422) and an exhausted budget (429)
    // are not server faults, and flattening them to 500 tells the person
    // holding the phone the wrong thing about what to do next.
    // The broker's own detail stays in the journal (logged above), never in
    // what the person sees.
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'refine those items', 'refine')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('refine those items')
    return c.json({ error: f.error }, f.status)
  }
})

/**
 * POST /api/standardize (#774)
 * body: { title?: string, servings?: number, lines: [{index, displayName, quantity, unit}] }
 * -> { lines: [{index, quantity, unit, buyCount, sizeAmount, sizeUnit, packaging}] }
 *
 * The second pass of a recipe's Standardize button, for the lines the client's
 * pack-size table could not fill. The client merges the answer into gaps only.
 * Gated like every model route (guard.ts: the `full` variant) and capped.
 */
app.post('/api/standardize', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }
  const req = standardizeRequest(body)
  // Nothing worth asking: no model call, and `asked` empty so nothing is marked tried.
  if (!req) return c.json(standardizeReply(null, null))

  const capped = overCap(c)
  if (capped) return capped

  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: standardizePrompt(req),
      schema: STANDARDIZE_SCHEMA,
      system: STANDARDIZE_SYSTEM,
    })
    return c.json(standardizeReply(data, req))
  } catch (e) {
    console.error('standardize error:', e)
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'fill in those sizes', 'size')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('fill in those sizes')
    return c.json({ error: f.error }, f.status)
  }
})

// Steps cut into one action each (#1002). Only proposes: the client checks
// every answer against its step and the cook accepts it before it is saved.
app.post('/api/split-steps', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }
  const req = splitRequest(body)
  // Nothing worth asking: no model call and nothing spent.
  if (!req) return c.json(splitReply(null))

  const capped = overCap(c)
  if (capped) return capped

  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: splitPrompt(req),
      schema: SPLIT_SCHEMA,
      system: SPLIT_SYSTEM,
      // The cook closed Split Steps: stop waiting on the broker.
      signal: c.req.raw.signal,
    })
    return c.json(splitReply(data))
  } catch (e) {
    if (c.req.raw.signal.aborted) {
      console.warn('split-steps: the phone went away before the answer')
      return c.json({ error: 'Cancelled.' }, 400)
    }
    console.error('split-steps error:', e)
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'split those steps', 'split')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('split those steps')
    return c.json({ error: f.error }, f.status)
  }
})

/**
 * POST /api/ask (#1003)
 * body: { question: string, recipe: { title, method?, servings?, scale, ingredients: [{text, optional?}], steps: string[], step, tips? } }
 * -> { answer: string }
 *
 * A question asked in Cook Mode, with the recipe the cook is on as context.
 * Gated like every model route (guard.ts: the `full` variant) and capped. The
 * body holds the recipe and the question only; nothing else about the person
 * reaches the model (the broker's `user` is for the ledger, not the prompt).
 */
app.post('/api/ask', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400)
  }
  const parsed = askRequest(body)
  if (!parsed.req) return c.json({ error: parsed.error }, 400)
  const req = parsed.req

  const capped = overCap(c)
  if (capped) return capped

  try {
    const data = await askStructured<unknown>({
      user: c.get('caller'),
      assertion: c.req.header('x-platform-assertion'),
      prompt: askPrompt(req),
      schema: ASK_SCHEMA,
      system: ASK_SYSTEM,
      // A backstop only; the prompt's word budget keeps answers short (see
      // ASK_MAX_TOKENS for why it sits well above the budget).
      maxTokens: ASK_MAX_TOKENS,
      // The cook closed Ask or moved on: stop waiting on the broker. Whether
      // the broker then stops the model call is the broker's business.
      signal: c.req.raw.signal,
    })
    const reply = askReply(data)
    if (!reply) {
      const f = unexpectedFailure('answer that')
      return c.json({ error: f.error }, 502)
    }
    return c.json(reply)
  } catch (e) {
    if (c.req.raw.signal.aborted) {
      // Nobody is waiting for this reply; it only needs to end the request.
      console.warn('ask: the phone went away before the answer')
      return c.json({ error: 'Cancelled.' }, 400)
    }
    console.error('ask error:', e)
    if (e instanceof BrokerError) {
      const f = brokerFailure(e, 'answer that', 'answer')
      return c.json({ error: f.error }, f.status)
    }
    const f = unexpectedFailure('answer that')
    return c.json({ error: f.error }, f.status)
  }
})

/** Accept either a data URL (data:image/jpeg;base64,XXXX) or raw base64 + mediaType. */
function parseImage(
  content: string,
  mediaType?: string,
): { media: ImageMedia; data: string } | null {
  const m = content.match(/^data:(image\/[a-z+]+);base64,(.+)$/is)
  const media = (m ? m[1] : mediaType)?.toLowerCase() as ImageMedia | undefined
  const data = m ? m[2] : content
  if (!media || !IMAGE_MEDIA.includes(media)) return null
  return { media, data }
}

/** Hostname only, for logs; anything unparseable is reported as such, never echoed. */
function linkHost(url: string): string {
  try {
    return new URL(url).hostname || 'unknown'
  } catch {
    return 'invalid-url'
  }
}

/** The low-level network code (ENOTFOUND, ECONNRESET, ...) behind a fetch failure, if any. */
function causeCode(e: unknown): string {
  const code = (e instanceof Error ? (e.cause as { code?: unknown } | undefined)?.code : undefined)
  return typeof code === 'string' ? ` code=${code}` : ''
}

/** Fetch a URL and crudely reduce HTML to readable text, truncated.
 *  Uses a real browser UA (recipe sites 403 obvious bots) and a hard timeout
 *  (a hanging site must fail fast, or the phone's request drops → NetworkError). */
async function fetchReadable(url: string): Promise<string> {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new Error("that doesn't look like a valid link")
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('only http/https links work')
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12_000)
  let res: SafeResponse
  try {
    // safeGet, not fetch: this runs on the mini, and a link must never reach
    // the LAN, loopback or the docker bridges (see safeFetch.ts).
    res = await safeGet(target, {
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
    }, ctrl.signal)
  } catch (e) {
    if (e instanceof BlockedAddressError) throw new Error("that link points somewhere private, so Mise won't open it")
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error('the site took too long to respond')
    }
    if (e instanceof Error && e.message === 'the link redirected too many times') throw e
    throw new Error('the site could not be reached', { cause: e })
  } finally {
    clearTimeout(timer)
  }

  if (res.status < 200 || res.status >= 300) throw new Error(`the site returned HTTP ${res.status}`)

  const ctype = res.contentType
  if (ctype && !/html|xml|json|text/i.test(ctype)) {
    throw new Error(`that link is ${ctype.split(';')[0].trim()}, not a recipe page`)
  }

  const html = res.body

  // Prefer JSON-LD recipe blocks if present — they're clean and structured.
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1].trim())
    .join('\n')

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const combined = `${ld}\n\n${stripped}`.trim()
  if (!combined) throw new Error('no readable text on that page')
  return combined.slice(0, 16000)
}

// Serve the built PWA from this same origin. Same-origin is the whole point:
// it means the browser sends the Access cookie on every /api fetch, so there is
// no CORS and no key for the user to paste.
// Paths are relative to the service's WorkingDirectory (server/), which must
// stay there so process.loadEnvFile() still finds server/.env.
const STATIC_ROOT = process.env.STATIC_DIR ?? '../dist'

/**
 * Cache headers, which this server was sending none of.
 *
 * That is worse here than it sounds. With no Cache-Control, no ETag and no
 * Last-Modified, a browser falls back to heuristic caching — and it applied to
 * `sw.js` as well as the page. A cacheable service worker means the update
 * check can itself be answered from cache, so `registerType: 'autoUpdate'`
 * never fires and the old precache keeps serving the old app indefinitely. A
 * deploy would land on the server and simply not arrive.
 *
 * The split is the standard one and depends only on whether the filename
 * carries a content hash:
 *
 *   /assets/*  Vite hashes these, so the name changes whenever the bytes do.
 *              Immutable for a year; a stale one can never be wrong.
 *   everything else  index.html, sw.js, the manifest, the icons — fixed names
 *              whose contents change. `no-cache` does not mean "do not store",
 *              it means "revalidate before use", so these stay fast on a 304
 *              while never being served blind.
 */
app.use('/*', async (c, next) => {
  await next()
  if (c.res.headers.has('cache-control')) return
  const path = new URL(c.req.url).pathname
  c.header(
    'Cache-Control',
    path.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  )
})

app.use('/*', serveStatic({ root: STATIC_ROOT }))
// SPA fallback so deep links and the PWA start_url resolve.
app.get('*', serveStatic({ path: `${STATIC_ROOT}/index.html` }))

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`Mise parse server on http://${HOST ?? 'localhost'}:${info.port}`)
    console.log(`AI: via ai-broker at ${BROKER_URL} (no key held here)`)
  const doors = [GATEWAY_TOKEN ? 'platform gateway' : null, JWKS && ACCESS_AUD ? 'Access' : null].filter(Boolean)
  console.log(
    doors.length
      ? `Auth: ${doors.join(' + ')} (daily cap ${DAILY_CALL_CAP})`
      : 'Auth: NONE CONFIGURED — /api/* will 503',
  )
  console.log(`CORS: ${ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(', ') : 'any origin (no allow-list)'}`)
  console.log(JWKS ? `Access: ${ACCESS_TEAM_DOMAIN} (aud ${ACCESS_AUD.slice(0, 8)}…)` : 'Access: not configured')
})
