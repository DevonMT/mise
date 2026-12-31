import { useEffect, useRef, useState } from 'react'
import * as people from './people'
import type { SharePayload } from './share'
import { inboxIsMine, sync, syncEnabled } from './sync'
import { isMainList, shareMainList } from './shareMain'

/**
 * One person, one picture.
 *
 * Just an <img>. The platform decides between a photograph, a symbol badge and
 * a monogram badge, so nothing here knows that rule — which means somebody
 * changing their picture changes it in Mise without Mise shipping.
 */
function Avatar({ id, sm }: { id: string; sm?: boolean }) {
  return <img className={`avatar${sm ? ' sm' : ''}`} alt=""
              src={`https://devondoes.dev/avatar/u/${encodeURIComponent(id)}`} />
}

/** What the friends rows are for: a list can also be edited together. */
export type FriendsShare =
  | { t: 'list'; listId: number; uid: string | null; name: string }
  /** `name` is stored and sent as typed; `shown` is how Mise writes it. */
  | { t: 'recipe'; name: string; shown: string }

/**
 * The Friends part of the Share sheet (ShareSheet.tsx).
 *
 * TWO DIFFERENT THINGS, said as two different things rather than one control
 * with a mode. "Send a Copy" is a snapshot: they get it as it is now and it is
 * theirs. "Edit Together" is a subscription: one list, both of you, edits
 * either way. Collapsing them into one button is how somebody shares a
 * shopping list expecting it to update and finds out on the way home that it
 * did not. A recipe has only the first.
 */
export function SharePeople({
  what, payload, onClose, onToast, onMoved,
}: {
  what: FriendsShare
  /** Built on the tap, so a copy is the thing as it is then. */
  payload: () => Promise<SharePayload>
  onClose: () => void
  onToast: (s: string) => void
  /** The main list's items went to a new list (#719): open that one. */
  onMoved?: (listId: number, uid: string) => void
}) {
  const { name } = what
  const listUid = what.t === 'list' ? what.uid : null
  // A seeded list has the same uid in every account, so the platform cannot
  // tell your copy from theirs and refuses to keep one in step (#682). The
  // main list gets around that by moving its items to a list with a uid of
  // its own (shareMain.ts, #719). The pantry is not offered, rather than
  // offered and refused.
  const main = isMainList(listUid)
  const inStep = !!listUid && (main || !listUid.startsWith('default:'))
  // 'failed': the platform could not be asked, not the same as nobody (#617).
  const [friends, setFriends] = useState<people.Person[] | 'failed' | null>(null)
  const [trying, setTrying] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  // Said in the sheet: a toast sits under an open sheet, where nobody sees it.
  // Closed while a request ran, there is no sheet to say it in: then a toast.
  const [problem, setProblem] = useState('')
  const open = useRef(false)
  const fail = (msg: string) => (open.current ? setProblem(msg) : onToast(msg))
  const section = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    open.current = true
    void people.friends().then((f) => live && setFriends(f ?? 'failed'))
    return () => {
      live = false
      open.current = false
    }
  }, [])

  const tryAgain = async () => {
    // Not `disabled` while it runs: that would drop the focus on the button.
    if (trying) return
    setTrying(true)
    const f = await people.friends()
    setTrying(false)
    if (!f) return
    setFriends(f)
    // The button is about to go, and focus with it.
    section.current?.focus()
  }

  const send = async (p: people.Person) => {
    setBusy(p.id)
    setProblem('')
    const ok = await people.sendTo(p.id, name, await payload())
    setBusy(null)
    if (!ok) {
      fail('Couldn’t send that. Try again.')
      return
    }
    onToast(`Sent “${what.t === 'recipe' ? what.shown : name}” to ${p.name || p.email}`)
    onClose()
  }

  const keep = async (p: people.Person) => {
    if (what.t !== 'list' || !listUid) return
    setBusy(p.id)
    setProblem('')
    if (main) {
      const m = await shareMainList(what.listId, p.id)
      setBusy(null)
      // Moved even when the share itself failed: this sheet and the app now
      // stand on the new list, where Edit Together is the ordinary kind.
      const moved = m.ok ? m : m.moved
      if (moved) onMoved?.(moved.listId, moved.uid)
      if (!m.ok) {
        fail(m.message)
        return
      }
      const who = p.name || p.email
      onToast(m.reused
        ? `Moved your items to “${m.name}”. ${who} is on it now.`
        : `Moved your items to a new “${m.name}”. ${who} is on it now.`)
      onClose()
      return
    }
    // The platform only shares a list it holds, and a list made a moment ago
    // may not have been sent yet.
    if (syncEnabled()) {
      const s = await sync()
      if (!s.ok) {
        setBusy(null)
        fail(s.message)
        return
      }
    }
    const r = await people.subscribe(listUid, p.id)
    setBusy(null)
    if (!('ok' in r)) {
      fail(r.error ?? 'Couldn’t share that list. Try again.')
      return
    }
    onToast(`${p.name || p.email} is on “${name}” now`)
    onClose()
  }

  return (
    <section className="share-part">
      <h4 className="steps-head">Friends on Mise</h4>
      <div className="share-friends" ref={section} tabIndex={-1} role="group" aria-label="Friends on Mise">
        {friends === null && <p className="hint">Loading your friends…</p>}

        {friends === 'failed' && (
          <div className="share-failed">
            <p className="hint" role="status">
              {trying
                ? 'Loading your friends…'
                : 'Mise couldn’t load your friends. Check that you’re online and signed in, or send a link below.'}
            </p>
            <button className="mini" onClick={() => void tryAgain()}>Try Again</button>
          </div>
        )}

        {Array.isArray(friends) && friends.length === 0 && (
          <p className="hint">
            No friends to share with yet. Add them on{' '}
            <a href="https://devondoes.dev/people?tab=friends">devondoes.dev</a> and
            they show up here.
          </p>
        )}

        {Array.isArray(friends) && friends.map((p) => (
          <div className="person" key={p.id}>
            <Avatar id={p.id} />
            <span className="person-name">{p.name || p.email}</span>
            <span className="person-acts">
              <button className="mini ghost" disabled={busy !== null}
                      onClick={() => void send(p)}>Send a Copy</button>
              {inStep && (
                <button className="mini" disabled={busy !== null}
                        onClick={() => void keep(p)}>Edit Together</button>
              )}
            </span>
          </div>
        ))}

        {problem && <p className="err-text" role="alert">{problem}</p>}

        {Array.isArray(friends) && friends.length > 0 && (what.t === 'recipe' ? (
          <p className="hint">
            Send a Copy gives them the recipe as it is now, to keep. They see it the next time
            they open Mise.
          </p>
        ) : main ? (
          <p className="hint">
            Send a Copy gives them the list as it is now, to keep. Edit Together moves these
            items to a new “{name}” list that you both edit. The “{name}” you have
            now stays in Your Lists, empty.
          </p>
        ) : inStep ? (
          <p className="hint">
            Send a Copy gives them the list as it is now, to keep. Edit Together makes it one
            list you both edit.
          </p>
        ) : (
          <p className="hint">
            Send a Copy gives them the list as it is now, to keep. Everyone has their own
            “{name}”, so you can’t edit it together. Make a new list for that.
          </p>
        ))}
      </div>
    </section>
  )
}

/**
 * Something somebody sent you.
 *
 * Shown on open, because a list that arrives silently is a list you find in
 * three weeks. Claiming makes an independent copy — the sender's changes after
 * this do not reach you, which is exactly what "a copy" means and is why the
 * other option exists.
 */
export function Handoffs({ onTake, onToast }: {
  onTake: (p: SharePayload) => void
  onToast: (s: string) => void
}) {
  const [waiting, setWaiting] = useState<people.Waiting[]>([])

  useEffect(() => {
    let live = true
    // Only the signed-in account's inbox over its own lists (#725).
    void inboxIsMine().then(async (mine) => {
      if (!mine) return
      const got = await people.inbox()
      if (live) setWaiting(got)
    })
    return () => {
      live = false
    }
  }, [])

  if (!waiting.length) return null

  const take = async (w: people.Waiting) => {
    const got = await people.claim(w.id)
    setWaiting((ws) => ws.filter((x) => x.id !== w.id))
    if (got?.payload) onTake(got.payload as SharePayload)
    else onToast('That one was already opened.')
  }

  const drop = async (w: people.Waiting) => {
    await people.dismiss(w.id)
    setWaiting((ws) => ws.filter((x) => x.id !== w.id))
  }

  return (
    <div className="handoffs">
      {waiting.map((w) => (
        <div className="handoff" key={w.id}>
          <Avatar id={w.from_id} />
          <span className="grow">
            <strong>{w.name || w.email}</strong> sent you “{w.label}”
          </span>
          <button className="mini" onClick={() => void take(w)}>Open</button>
          <button className="mini ghost" onClick={() => void drop(w)}>Dismiss</button>
        </div>
      ))}
    </div>
  )
}
