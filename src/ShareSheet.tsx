import { useCallback, useRef } from 'react'
import type { ListKind, Recipe, RecipeMethod } from './db'
import { Icon } from './Icon'
import { recipeText, smsHref } from './recipeText'
import { copyText, encodeShare, recipePageUrl, shareLink, shareListPayload, shareRecipePayload } from './share'
import { SharePeople } from './SharePeople'
import { Sheet } from './Sheet'
import { titleCase } from './titleCase'

export type ShareTarget =
  | { t: 'list'; listId: number; uid: string | null; name: string; kind: ListKind }
  | {
      t: 'recipe'
      recipe: Recipe
      /** The method and scale on screen: what the text carries. A link and a
       *  copy carry the whole recipe. */
      view: Recipe & { method?: RecipeMethod }
      factor: number
      /** "for 8 servings", "×2", or nothing. */
      scale: string
    }

/**
 * Every way to share a list or a recipe (#1046): to a friend by name, as a
 * link, or (a recipe) as text. One sheet, so each action has one name, and
 * Send a Link is still there when friends can't load.
 *
 * Friends come first on purpose. The sheet hangs from the bottom of a phone,
 * so when they arrive it grows upward and the rows under a thumb stay put.
 */
export function ShareSheet({
  what, onClose, onToast, onMoved,
}: {
  what: ShareTarget
  onClose: () => void
  onToast: (s: string) => void
  onMoved?: (listId: number, uid: string) => void
}) {
  // Stable, so a re-render of the screen behind doesn't pull focus back to the
  // first control (useDialog runs again when its handler changes).
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const close = useCallback(() => closeRef.current(), [])

  const recipe = what.t === 'recipe' ? what : null
  const name = what.t === 'list' ? what.name : what.recipe.title
  const shown = what.t === 'list' ? what.name : titleCase(what.recipe.title)
  const payload = async () =>
    what.t === 'list' ? shareListPayload(what.listId, what.name, what.kind) : shareRecipePayload(what.recipe)

  // A list's link opens the app, which sits behind the sign-in wall, so it only
  // works for somebody who has Mise. A recipe has a page anyone can open
  // (share.ts, recipePageUrl). Null, and a word why, when there is nothing to send.
  const link = async (): Promise<string | null> => {
    const p = await payload()
    if (p.t === 'recipe') return recipePageUrl(p)
    if (p.items.length) return encodeShare(p)
    onToast('This list is empty. Add something first.')
    return null
  }

  // Straight to Messages with the body filled in and nobody picked yet, which
  // is quicker than the phone's own share sheet.
  const text = (body: string) => {
    location.href = smsHref(body)
  }

  const textLink = async () => {
    const url = await link()
    close()
    if (url) text(`${name}\n${url}`)
  }
  const sendLink = async () => {
    const url = await link()
    close()
    if (!url) return
    const how = await shareLink(url, name, recipe ? name : undefined)
    if (how === 'copied') onToast('Copied the link.')
    else if (how === 'failed') onToast('Couldn’t share the link. Try again.')
  }
  const copy = async (kind: 'recipe' | 'link', value: string | null) => {
    close()
    if (value == null) return
    onToast((await copyText(value)) ? `Copied the ${kind}.` : 'Couldn’t copy that. Try again.')
  }

  const canShare = typeof navigator.share === 'function'

  return (
    <Sheet className="share-sheet" label={`Share ${shown}`} onClose={close}>
      <h3 className="sheet-title">Share “{shown}”</h3>

      <SharePeople
        what={what.t === 'list' ? what : { t: 'recipe', name, shown }}
        payload={payload}
        onClose={close}
        onToast={onToast}
        onMoved={onMoved}
      />

      <section className="share-part">
        <h4 className="steps-head">{recipe ? 'Link Anyone Can Open' : 'Link for People With Mise'}</h4>
        <button className="menu-item" onClick={() => void sendLink()}>
          <Icon name="share" size={20} />
          <span className="menu-item-body">
            Send a Link
            <span className="menu-item-sub">
              {canShare ? 'Pick an app or a person' : 'Copies the link so you can paste it anywhere'}
            </span>
          </span>
        </button>
        {recipe && (
          <button className="menu-item" onClick={() => void textLink()}>
            <Icon name="link" size={20} />
            Text a Link
          </button>
        )}
        {/* Without the phone's share sheet, Send a Link is the copy. */}
        {canShare && (
          <button className="menu-item" onClick={() => void link().then((u) => copy('link', u))}>
            <Icon name="clipboard" size={20} />
            Copy the Link
          </button>
        )}
      </section>

      {recipe && (
        <section className="share-part">
          <h4 className="steps-head">Ingredients and Steps as Text</h4>
          <button
            className="menu-item"
            onClick={() => {
              close()
              text(recipeText(recipe.view, recipe.factor))
            }}
          >
            <Icon name="message" size={20} />
            <span className="menu-item-body">
              Text the Recipe
              {recipe.scale && <span className="menu-item-sub">{recipe.scale}</span>}
            </span>
          </button>
          <button className="menu-item" onClick={() => void copy('recipe', recipeText(recipe.view, recipe.factor))}>
            <Icon name="copy" size={20} />
            Copy the Recipe
          </button>
        </section>
      )}
    </Sheet>
  )
}
