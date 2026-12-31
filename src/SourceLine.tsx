import { sourceLink } from './sourceLink'

/** "From seriouseats.com", a link to the page the recipe came from (#1122).
 *  Nothing for a recipe with no link, or one that isn't http(s). */
export function SourceLine({ source }: { source: unknown }) {
  const from = sourceLink(source)
  if (!from) return null
  return (
    <p className="source-line">
      <a href={from.url} target="_blank" rel="noopener noreferrer">
        From {from.site}
      </a>
    </p>
  )
}
