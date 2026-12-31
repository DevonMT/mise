/**
 * The page a recipe came from (#1122). `Recipe.source` is outside input: it is
 * typed or pasted, and a share link, a sync answer or a backup file can carry
 * anything there. So it is read through `sourceLink` every time it is saved,
 * shared or shown, and only an http or https address gets through.
 * public/r/page.js has its own copy (`sourceOf`), held to this one by the test.
 */
export interface SourceLink {
  url: string
  /** The site as shown: the host the link really opens, without "www.". */
  site: string
}

/** Past this an address isn't a recipe page, and it would swell every share link. */
const MAX = 2048

export function sourceLink(raw: unknown): SourceLink | null {
  if (typeof raw !== 'string' || raw.length > MAX) return null
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  // A sign-in written into the address never travels with the recipe.
  u.username = ''
  u.password = ''
  // Measured as saved too: percent-encoding can make it far longer than typed.
  if (u.href.length > MAX) return null
  return { url: u.href, site: u.host.replace(/^www\./, '') }
}
