import { useEffect, useState } from 'react'
import { Sheet } from './Sheet'
import * as people from './people'
import type { SharePayload } from './share'
import { inboxIsMine } from './sync'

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


/**
 * Sending a list to somebody, or keeping one in step with them.
 *
 * TWO DIFFERENT THINGS, said as two different things rather than one control
 * with a mode. "Send a copy" is a snapshot: they get it as it is now and it is
 * theirs. "Keep in step" is a subscription: one list, both of you, edits either
 * way. Collapsing them into one button is how somebody shares a shopping list
 * expecting it to update and finds out on the way home that it did not.
 */
export function SharePeople({
  listUid, listName, payload, onClose, onToast,
}: {
  listUid: string | null
  listName: string
  payload: SharePayload | null
  onClose: () => void
  onToast: (s: string) => void
}) {
  // A seeded list has the same uid in every account, so the platform cannot
  // tell your copy from theirs and refuses to keep one in step (#682). Not
  // offered, rather than offered and refused.
  const inStep = !!listUid && !listUid.startsWith('default:')
  const [friends, setFriends] = useState<people.Person[] | null>(null)
  // The platform could not be asked: not the same as having nobody (#617).
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    void people.friends().then((f) => {
      if (f) setFriends(f)
      else setFailed(true)
    })
  }, [])

  const send = async (p: people.Person) => {
    if (!payload) return
    setBusy(p.id)
    const ok = await people.sendTo(p.id, listName, payload)
    setBusy(null)
    onToast(ok ? `Sent “${listName}” to ${p.name || p.email}` : 'Couldn’t send that. Try again.')
    if (ok) onClose()
  }

  const keep = async (p: people.Person) => {
    if (!listUid) return
    setBusy(p.id)
    const r = await people.subscribe(listUid, p.id)
    setBusy(null)
    const ok = 'ok' in r
    onToast(ok
      ? `${p.name || p.email} is on “${listName}” now`
      : r.error ?? 'Couldn’t share that list. Try again.')
    if (ok) onClose()
  }

  return (
    <Sheet className="people-sheet" label={`Share ${listName}`} onClose={onClose}>
        <h3 className="sheet-title">Share “{listName}”</h3>

        {friends === null && !failed && <p className="hint">Looking…</p>}

        {failed && (
          <p className="hint">
            Mise couldn’t load your friends. Check that you’re online and signed in, then
            try again.
          </p>
        )}

        {friends?.length === 0 && (
          <p className="hint">
            No friends to share with yet. Add them on{' '}
            <a href="https://devondoes.dev/people?tab=friends">devondoes.dev</a> and
            they show up here.
          </p>
        )}

        {friends?.map((p) => (
          <div className="person" key={p.id}>
            <Avatar id={p.id} />
            <span className="person-name">{p.name || p.email}</span>
            <button className="mini ghost" disabled={busy === p.id}
                    onClick={() => void send(p)}>Send a Copy</button>
            {inStep && (
              <button className="mini" disabled={busy === p.id}
                      onClick={() => void keep(p)}>Edit Together</button>
            )}
          </div>
        ))}

        {!!friends?.length && (inStep ? (
          <p className="hint">
            Send a Copy gives them the list as it is now, to keep. Edit Together makes it one
            list you both edit.
          </p>
        ) : (
          <p className="hint">
            Send a Copy gives them the list as it is now, to keep. Everyone has their own
            “{listName}”, so you can’t edit it together. Make a new list for that.
          </p>
        ))}
    </Sheet>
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
