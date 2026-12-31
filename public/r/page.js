// The public recipe reader. See the note in index.html; the rule that matters
// is that nothing from the fragment is ever parsed as markup.

// A second recipe link opened while this one is showing changes only the hash,
// which is not a new page — so it kept showing the first recipe. Start over.
addEventListener('hashchange', () => location.reload())

;(async () => {
  const $ = (id) => document.getElementById(id)
  const body = location.hash.slice(1)

  const b64urlToBytes = (s) => {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }

  // Same wire format as the app's share links (src/share.ts): "g." gzip or
  // "r." raw, then base64url JSON.
  const decode = async (b) => {
    const dot = b.indexOf('.')
    if (dot < 0) return null
    const mode = b.slice(0, dot)
    const bytes = b64urlToBytes(b.slice(dot + 1))
    const json =
      mode === 'g'
        ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
        : new TextDecoder().decode(bytes)
    const p = JSON.parse(json)
    return p && p.v === 1 && p.t === 'recipe' && Array.isArray(p.ingredients) ? p : null
  }

  let recipe = null
  try {
    recipe = await decode(body)
  } catch {
    recipe = null
  }
  if (!recipe) {
    $('broken').hidden = false
    return
  }

  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
  const FRACTIONS = [[1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'],
    [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞']]
  const kitchen = (n) => {
    const whole = Math.floor(n)
    const rest = n - whole
    if (rest < 0.02) return String(whole)
    if (rest > 0.98) return String(whole + 1)
    const hit = FRACTIONS.find(([v]) => Math.abs(v - rest) < 0.02)
    if (!hit) return String(Math.round(n * 100) / 100)
    return whole ? whole + hit[1] : hit[1]
  }
  const amount = (i) => {
    if (typeof i.q !== 'number') return ''
    const unit = i.u && i.u !== 'whole' ? ' ' + str(i.u) : ''
    return kitchen(i.q) + unit
  }
  // The pack to grab, as the app's formatBuy() writes it: "15 oz can", "2 × 10 oz can".
  const pack = (i) => {
    const size = typeof i.a === 'number' && i.z ? kitchen(i.a) + ' ' + str(i.z) : ''
    const label = [size, str(i.p).trim()].filter(Boolean).join(' ')
    if (!label) return ''
    return typeof i.b === 'number' && i.b > 1 ? kitchen(i.b) + ' × ' + label : label
  }
  const named = (i) => str(i.n) + (pack(i) ? ' (' + pack(i) + ')' : '')
  // The other choice of an "or" line (#1084): "or 1½ tsp onion powder".
  const orOf = (i) => (i.or && typeof i.or === 'object' && str(i.or.n).trim() ? i.or : null)
  const orText = (i) => {
    const o = orOf(i)
    return o ? 'or ' + (amount(o) ? amount(o) + ' ' : '') + named(o) : ''
  }

  const fill = (listId, items) => fillList($(listId), items)
  const fillList = (ul, items) => {
    for (const i of items) {
      const li = document.createElement('li')
      const a = amount(i)
      if (a) {
        const q = document.createElement('span')
        q.className = 'qty'
        q.textContent = a
        li.append(q)
      }
      li.append(document.createTextNode(named(i)))
      if (orOf(i)) {
        const o = document.createElement('span')
        o.className = 'or'
        o.textContent = orText(i)
        li.append(document.createTextNode(' '), o)
      }
      ul.append(li)
    }
  }

  const title = str(recipe.title) || 'A recipe'
  document.title = title
  $('title').textContent = title
  if (recipe.servings) $('serves').textContent = 'Serves ' + kitchen(Number(recipe.servings))

  // The page it came from (#1122), somebody else's text: only an http(s)
  // address becomes a link. Same rules as src/sourceLink.ts, which tests this copy.
  const sourceOf = (raw) => {
    if (typeof raw !== 'string' || raw.length > 2048) return null
    let u
    try {
      u = new URL(raw.trim())
    } catch {
      return null
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    u.username = ''
    u.password = ''
    if (u.href.length > 2048) return null
    return { url: u.href, site: u.host.replace(/^www\./, '') }
  }
  const from = sourceOf(recipe.source)
  if (from) {
    $('from-link').href = from.url
    $('from-link').textContent = 'From ' + from.site
    $('from').hidden = false
  }

  const required = recipe.ingredients.filter((i) => !i.x)
  const optional = recipe.ingredients.filter((i) => i.x)
  fill('ingredients', required)
  if (optional.length) {
    fill('optional', optional)
    $('optional-block').hidden = false
  }

  // Steps were captured as one block of text, usually numbered "1. …" per
  // line. Split on lines and drop the numbers the <ol> supplies itself.
  const toSteps = (text) =>
    str(text)
      .split(/\n+/)
      .map((s) => s.replace(/^\s*\d+[.)]\s*/, '').trim())
      .filter(Boolean)

  // Methods (#1029): one dish, several ways. With two or more, `instructions`
  // is only a text copy of them for older readers, so each method shows on
  // its own instead.
  const isLine = (i) => i && typeof i === 'object' && typeof i.n === 'string'
  const methods = (Array.isArray(recipe.methods) ? recipe.methods : [])
    .filter((m) => m && typeof m === 'object' && str(m.name).trim() && Array.isArray(m.ingredients))
    .map((m) => ({
      name: str(m.name).trim(),
      pros: str(m.pros).trim(),
      cons: str(m.cons).trim(),
      ingredients: m.ingredients.filter(isLine),
      steps: toSteps(m.instructions),
      tips: Array.isArray(m.tips) ? m.tips.map(str).filter(Boolean) : [],
    }))
  const hasMethods = methods.length >= 2
  if (hasMethods) {
    $('ing-head').textContent = 'Ingredients for Every Method'
    const box = $('methods')
    // Shared tips go above the methods, or they read as the last method's.
    box.before($('tips-block'))
    $('tips-block').querySelector('h2').textContent = 'Tips for Every Method'
    const el = (tag, text) => {
      const e = document.createElement(tag)
      if (text != null) e.textContent = text
      return e
    }
    for (const m of methods) {
      const sec = el('section')
      sec.className = 'method'
      sec.append(el('h2', m.name))
      if (m.pros) sec.append(el('p', 'Pros: ' + m.pros))
      if (m.cons) sec.append(el('p', 'Cons: ' + m.cons))
      if (m.ingredients.length) {
        sec.append(el('h3', 'Ingredients'))
        const ul = el('ul')
        fillList(ul, m.ingredients)
        sec.append(ul)
      }
      if (m.steps.length) {
        sec.append(el('h3', 'Steps'))
        const ol = el('ol')
        for (const st of m.steps) ol.append(el('li', st))
        sec.append(ol)
      }
      if (m.tips.length) {
        sec.append(el('h3', 'Tips'))
        const ul = el('ul')
        for (const t of m.tips) ul.append(el('li', t))
        sec.append(ul)
      }
      box.append(sec)
    }
    box.hidden = false
  }

  const steps = hasMethods ? [] : toSteps(recipe.instructions)
  if (steps.length) {
    const ol = $('steps')
    for (const s of steps) {
      const li = document.createElement('li')
      li.textContent = s
      ol.append(li)
    }
    $('steps-block').hidden = false
  }

  const tips = Array.isArray(recipe.tips) ? recipe.tips.map(str).filter(Boolean) : []
  if (tips.length) {
    fill('tips', tips.map((t) => ({ n: t })))
    $('tips-block').hidden = false
  }

  // Into the app's own import flow. Signed-out people get the sign-in page,
  // which is the right answer for them anyway.
  $('import').href = '/#i=' + body

  const asText = () => {
    const line = (i) => '• ' + (amount(i) ? amount(i) + ' ' : '') + named(i) + (orOf(i) ? ', ' + orText(i) : '')
    const out = [title]
    if (recipe.servings) out.push('Serves ' + kitchen(Number(recipe.servings)))
    out.push('', 'INGREDIENTS', ...required.map(line))
    if (optional.length) out.push('', 'OPTIONAL', ...optional.map(line))
    if (steps.length) out.push('', 'STEPS', ...steps.map((s, n) => n + 1 + '. ' + s))
    for (const m of hasMethods ? methods : []) {
      out.push('', m.name.toUpperCase())
      if (m.pros) out.push('Pros: ' + m.pros)
      if (m.cons) out.push('Cons: ' + m.cons)
      out.push(...m.ingredients.map(line))
      out.push(...m.steps.map((s, n) => n + 1 + '. ' + s))
      out.push(...m.tips.map((t) => '• ' + t))
    }
    if (tips.length) out.push('', 'TIPS', ...tips.map((t) => '• ' + t))
    return out.join('\n')
  }
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(asText())
      $('status').textContent = 'Copied.'
    } catch {
      $('status').textContent = 'Could not copy. Select the text instead.'
    }
  })

  $('recipe').hidden = false
})()
