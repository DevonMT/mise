import { titleCase } from './titleCase'

/**
 * "You already have it" (#1115): shown in place of a sheet's content when a
 * link or a paste would save a recipe under a title you already have. Nothing
 * is written until a button is tapped; Cancel goes back with nothing changed.
 */
export interface SameTitleQuestion {
  /** The saved recipe Replace Mine would rewrite. */
  id: number
  title: string
  /** What Keep Both would call the new one: "Banana Bread (2)". */
  copyTitle: string
}

export function SameTitleAsk({
  ask,
  busy,
  onReplace,
  onKeepBoth,
  onCancel,
}: {
  ask: SameTitleQuestion
  busy: boolean
  onReplace: () => void
  onKeepBoth: () => void
  onCancel: () => void
}) {
  return (
    <>
      <h3 className="sheet-title">You Already Have “{titleCase(ask.title)}”</h3>
      <p className="review-hint">
        Replace Mine puts this one in its place, and your changes to yours are lost. Keep Both saves this one
        as “{titleCase(ask.copyTitle)}”.
      </p>
      <button className="primary" onClick={onKeepBoth} disabled={busy}>
        Keep Both
      </button>
      <button className="ghost" style={{ marginTop: 10, width: '100%' }} onClick={onReplace} disabled={busy}>
        Replace Mine
      </button>
      <button className="ghost" style={{ marginTop: 10, width: '100%' }} onClick={onCancel} disabled={busy}>
        Cancel
      </button>
    </>
  )
}
