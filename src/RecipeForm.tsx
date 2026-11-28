import { useState } from 'react'
import { db } from './db'
import { parseManualIngredients } from './recipes'
import { newMethodId, settleMethods } from './methods'
import { Sheet } from './Sheet'
import { Field } from './Field'
import { Icon } from './Icon'

/** A method as typed into the form (#1029). */
type MethodText = { id: string; name: string; pros: string; cons: string; ingredients: string; instructions: string }

const blank = (instructions = ''): MethodText => ({
  id: newMethodId(),
  name: '',
  pros: '',
  cons: '',
  ingredients: '',
  instructions,
})

export function RecipeForm({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [servings, setServings] = useState('')
  const [ingredients, setIngredients] = useState('')
  const [instructions, setInstructions] = useState('')
  const [methods, setMethods] = useState<MethodText[]>([])

  const canSave = title.trim() && (ingredients.trim() || methods.some((m) => m.ingredients.trim()))

  const patch = (id: string, p: Partial<MethodText>) =>
    setMethods((ms) => ms.map((m) => (m.id === id ? { ...m, ...p } : m)))
  const move = (id: string, by: -1 | 1) =>
    setMethods((ms) => {
      const i = ms.findIndex((m) => m.id === id)
      const j = i + by
      if (i < 0 || j < 0 || j >= ms.length) return ms
      const next = [...ms]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  // The last method removed goes back into the plain form, as a save would
  // fold it, so its steps and lines are not lost.
  const removeMethod = (id: string) => {
    const last = methods.length === 1 ? methods[0] : null
    if (last?.id === id) {
      setIngredients((t) => [t, last.ingredients].filter((x) => x.trim()).join('\n'))
      setInstructions(last.instructions)
      setMethods([])
    } else setMethods((ms) => ms.filter((x) => x.id !== id))
  }
  // The steps typed so far become the first method's.
  const split = () => {
    setMethods([blank(instructions), blank()])
    setInstructions('')
  }

  const save = async () => {
    if (!canSave) return
    await db.recipes.add({
      title: title.trim(),
      servings: servings.trim() ? Number(servings) || 0 : 0,
      ...settleMethods({
        ingredients: parseManualIngredients(ingredients),
        instructions,
        methods: methods.map((m) => ({
          id: m.id,
          name: m.name,
          pros: m.pros,
          cons: m.cons,
          ingredients: parseManualIngredients(m.ingredients),
          instructions: m.instructions,
        })),
      }),
      createdAt: Date.now(),
    })
    onClose()
  }

  return (
    <Sheet className="recipe-form" label="Recipe" onClose={onClose}>
      <h3 className="sheet-title">New Recipe</h3>
      <Field id="rf-title" label="Name">
        {(p) => (
          <input
            {...p}
            className="field name-field"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <Field id="rf-servings" label="Servings (optional)" className="rf-gap">
        {(p) => (
          <input
            {...p}
            className="field"
            inputMode="numeric"
            value={servings}
            onChange={(e) => setServings(e.target.value)}
          />
        )}
      </Field>
      <Field
        id="rf-ingredients"
        label={methods.length ? 'Ingredients every method uses, one per line' : 'Ingredients, one per line'}
        hint="Example: 2 cup flour"
        className="rf-gap"
      >
        {(p) => (
          <textarea
            {...p}
            className="field textarea"
            value={ingredients}
            onChange={(e) => setIngredients(e.target.value)}
          />
        )}
      </Field>
      {methods.length === 0 ? (
        <>
          <Field id="rf-steps" label="Instructions (optional)" className="rf-gap">
            {(p) => (
              <textarea
                {...p}
                className="field textarea"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            )}
          </Field>
          <button className="ghost ed-add" onClick={split}>
            <Icon name="plus" size={16} /> Split Into Methods
          </button>
          <p className="ed-note">For one dish cooked more than one way.</p>
        </>
      ) : (
        <>
          {methods.map((m, n) => (
            <section key={m.id} className="ed-method" aria-label={m.name.trim() || `Method ${n + 1}`}>
              <div className="ed-method-bar">
                <span className="ed-method-num">Method {n + 1}</span>
                <button className="ed-method-btn" onClick={() => move(m.id, -1)} disabled={n === 0}>
                  Move Up
                </button>
                <button className="ed-method-btn" onClick={() => move(m.id, 1)} disabled={n === methods.length - 1}>
                  Move Down
                </button>
                <button
                  className="ed-method-btn danger"
                  onClick={() => removeMethod(m.id)}
                >
                  Remove
                </button>
              </div>
              <Field id={`rf-m-name-${m.id}`} label="Method name">
                {(p) => (
                  <input {...p} className="field" value={m.name} onChange={(e) => patch(m.id, { name: e.target.value })} />
                )}
              </Field>
              <Field id={`rf-m-pros-${m.id}`} label="Pros (optional)" className="rf-gap">
                {(p) => (
                  <input {...p} className="field" value={m.pros} onChange={(e) => patch(m.id, { pros: e.target.value })} />
                )}
              </Field>
              <Field id={`rf-m-cons-${m.id}`} label="Cons (optional)" className="rf-gap">
                {(p) => (
                  <input {...p} className="field" value={m.cons} onChange={(e) => patch(m.id, { cons: e.target.value })} />
                )}
              </Field>
              <Field id={`rf-m-ing-${m.id}`} label="Ingredients only this method uses, one per line" className="rf-gap">
                {(p) => (
                  <textarea
                    {...p}
                    className="field textarea"
                    value={m.ingredients}
                    onChange={(e) => patch(m.id, { ingredients: e.target.value })}
                  />
                )}
              </Field>
              <Field id={`rf-m-steps-${m.id}`} label="Instructions" className="rf-gap">
                {(p) => (
                  <textarea
                    {...p}
                    className="field textarea"
                    value={m.instructions}
                    onChange={(e) => patch(m.id, { instructions: e.target.value })}
                  />
                )}
              </Field>
            </section>
          ))}
          {methods.length === 1 && (
            <p className="ed-note">With one method, this saves as a plain recipe.</p>
          )}
          <button className="ghost ed-add" onClick={() => setMethods((ms) => [...ms, blank()])}>
            <Icon name="plus" size={16} /> Add a Method
          </button>
        </>
      )}
      <button className="primary" onClick={save} disabled={!canSave} style={{ marginTop: 12 }}>
        Save Recipe
      </button>
    </Sheet>
  )
}
