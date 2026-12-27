/**
 * The pure parts of the /api/* door: who may call what, and how many times a
 * day each person may call. Kept apart from index.ts (which starts a server on
 * import) so they can be tested without one.
 */

/** Today as a UTC date string, the cap's day boundary. */
export type Clock = () => string

const utcDay: Clock = () => new Date().toISOString().slice(0, 10)

/** A cap from the environment: a whole number >= 0, else the fallback (NaN would switch the cap off). */
export function capFrom(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

/**
 * A daily call cap kept PER PERSON, under a ceiling for everyone together.
 *
 * It used to be one global counter, so a friend with the AI grant could spend
 * the whole day's allowance and lock the owner out. Each caller now has their
 * own count, keyed by email (lowercased: two spellings of one address must not
 * get two allowances).
 *
 * The ceiling is the old backstop's job: if the gateway token ever leaked, a
 * caller could forge a new email per request and get a fresh per-person
 * allowance each time, so the total is capped too. It also bounds the map. The
 * counts are dropped when the day rolls over.
 */
export function createCallCap(limit: number, today: Clock = utcDay, ceiling = limit * 5) {
  let day = ''
  let total = 0
  const counts = new Map<string, number>()

  return {
    /** Spend one call for `user`. False when they, or everyone together, are at the cap. */
    take(user: string): boolean {
      const d = today()
      if (d !== day) {
        day = d
        total = 0
        counts.clear()
      }
      const key = user.trim().toLowerCase()
      const n = counts.get(key) ?? 0
      if (n >= limit || total >= ceiling) return false
      counts.set(key, n + 1)
      total += 1
      return true
    },
    /** Calls left today for `user`, without spending one. */
    remaining(user: string): number {
      if (today() !== day) return Math.min(limit, ceiling)
      const own = limit - (counts.get(user.trim().toLowerCase()) ?? 0)
      return Math.max(0, Math.min(own, ceiling - total))
    },
  }
}

export interface Denial {
  status: 403
  error: string
}

/**
 * Who may reach a route, once the door has said who they are.
 *
 * - /api/status describes how this server is wired (broker address, auth mode,
 *   model, cap). That is the owner's business, so it needs the platform's
 *   admin group. It makes no model call and spends none of anyone's cap.
 * - Every other route makes a model call. Those need the app's AI, which the
 *   gateway states as X-Platform-Variant: full (derived from the per-person
 *   `ai` capability, #627). A blank variant is no AI, and the Access fallback
 *   carries no variant, so it gets nothing.
 *
 * Both only count when the request came through the gateway, which is the one
 * door that sets those headers unconditionally.
 */
export function authorize(
  path: string,
  viaGateway: boolean,
  headers: { variant?: string; groups?: string },
): Denial | null {
  if (isStatus(path)) {
    return viaGateway && isAdmin(headers.groups)
      ? null
      : { status: 403, error: 'Only the owner can see how Mise is set up.' }
  }
  const variant = viaGateway ? (headers.variant ?? '').trim() : ''
  return variant === 'full'
    ? null
    : { status: 403, error: 'AI features are part of Plus. You can still type items in by hand.' }
}

/**
 * Hono routes `/api/status/` to the same handler as `/api/status`, so a plain
 * string compare would take the slashed spelling for a model route and wave a
 * non-admin through to the config. Every status check goes through here.
 */
export function isStatus(path: string): boolean {
  return path.replace(/\/+$/, '') === '/api/status'
}

/** X-Platform-Groups is a comma list of group slugs; the admin group is `admin`. */
/**
 * The platform's owner marker (devondoes #900), never `admin`: every
 * administrator has that one. The owner's own calls skip the daily call cap
 * (devondoes #1573). Only worth reading on a request that came through the
 * gateway, which is the one door that sets the header.
 */
export function isOwner(viaGateway: boolean, groups: string | undefined): boolean {
  return viaGateway && (groups ?? '').split(',').some((g) => g.trim() === 'owner')
}

export function isAdmin(groups: string | undefined): boolean {
  return (groups ?? '')
    .split(',')
    .map((g) => g.trim())
    .includes('admin')
}

/**
 * What to tell the person (and which status to send) when the broker fails.
 *
 * The broker's own detail ("could not reach the parser: connect ECONNREFUSED
 * 172.30.0.1:8610", a model name, a budget figure) goes to the journal, not to
 * whoever holds the phone. `what` completes "Mise couldn't ___".
 */
const REFUSED: Record<string, string> = {
  parse: 'Mise couldn\'t make sense of that one. Try rewording it, or add it as typed.',
  price: 'Mise couldn\'t price that one. Try rewording it.',
  refine: 'Mise couldn\'t tidy that one up. Try rewording it.',
}

export function brokerFailure(
  err: { status: number; code: string },
  what: string,
  verb: string,
): { status: 422 | 429 | 502 | 504; error: string } {
  if (err.code === 'model_refused') {
    return { status: 422, error: REFUSED[verb] ?? `Mise couldn't ${what}. Try rewording it.` }
  }
  if (err.code === 'budget_exceeded') {
    return { status: 429, error: 'AI features are paused until next month. Your lists and recipes work as usual.' }
  }
  if (err.status === 429) {
    return { status: 429, error: 'You have used your AI allowance for now. Try again later.' }
  }
  if (err.status === 504) {
    return { status: 504, error: `Mise took too long to ${what}. Try again in a moment.` }
  }
  return { status: 502, error: `Mise couldn't ${what} just now. Try again in a moment.` }
}

/** The same, for an error that is not the broker's at all. */
export function unexpectedFailure(what: string): { status: 500; error: string } {
  return { status: 500, error: `Mise couldn't ${what} just now. Try again in a moment.` }
}

/** Largest /api/parse body: an image the model takes (5 MB) as base64, plus room. */
export const MAX_PARSE_BODY = 8 * 1024 * 1024
/** Largest body for every other /api route: text only (an Ask recipe is at most 24,000 characters). */
export const MAX_BODY = 1024 * 1024

/**
 * Whether a write to /api/* came from somewhere other than Mise's own page
 * (#1418). Every estate app shares the site devondoes.dev, so the session
 * cookie rides along on a POST from rumpus or settle, and a text/plain body
 * needs no preflight. A write must carry `x-mise: 1` (a custom header forces
 * a preflight, which CORS answers without it) or the browser's own
 * Sec-Fetch-Site: same-origin. The second keeps installed builds from before
 * the header working. Returns the refusal, or null to let it through.
 */
export function crossSiteWrite(
  method: string,
  h: { mise?: string; fetchSite?: string },
): string | null {
  const m = method.toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null
  if (h.mise === '1') return null
  if (h.fetchSite === 'same-origin') return null
  return 'Open Mise to do that.'
}

/** What a page from Mise may load: its own files, the hub's images, and the platform. */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  // The estate bar and share sheet draw emblems and avatars from the hub; a
  // picked photo previews as a data: URL.
  "img-src 'self' data: blob: https://devondoes.dev",
  "font-src 'self'",
  // Sync, live updates and friends go straight to the platform (sync.ts ENDPOINT).
  "connect-src 'self' https://id.devondoes.dev https://devondoes.dev",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ')

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
}
