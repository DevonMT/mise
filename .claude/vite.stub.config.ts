// Dev server for browser tests of sync and sharing (#719) that must never
// reach the real platform: rewrites the sync ENDPOINT to an in-memory stub
// served by this same dev server (same origin, so no CORS). The stub follows
// devondoes platform/src/mise.ts for POST /state, /health, /friends, /shares
// and POST /lists/:uid/share and /unshare. One account, one friend ("Sam"),
// who shares one list with it (Sam’s Party). Its state is
// gone when the server stops; GET /stub/api/mise/_dump shows it.
// POST /_friends {"mode":"down"|"none"|"many"|"one"} sets what /friends answers
// (#1046), {"send":false} makes /send fail; /send files a handoff that /inbox
// then offers back to this same account.
import { defineConfig, mergeConfig, type Plugin } from 'vite'
import base from '../vite.config'

type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const records = new Map<string, Rec>()
const tombs = new Map<string, Tomb>()
const shares = new Map<string, string>()
// A list Sam owns and shares with this account (#1560), seeded like the
// platform files it: under the owner, sent to the viewer while the share holds.
const SAM_LIST = 'sam-groceries'
const samRecords = new Map<string, Rec>()
let samShares = true
// Lists that stopped being shared with this account (#1561), as /state's `left`.
const left = new Set<string>()
{
  const at = Date.now()
  const put = (r: Rec) => samRecords.set(`${r.kind}|${r.uid}`, r)
  put({ kind: 'list', uid: SAM_LIST, updatedAt: at, body: { name: 'Sam’s Party', kind: 'grocery', createdAt: at } })
  for (const [uid, name, section] of [['sam-1', 'tortilla chips', 'Snacks'], ['sam-2', 'salsa', 'Pantry'], ['sam-3', 'limes', 'Produce']]) {
    put({ kind: 'item', uid, updatedAt: at, body: { listUid: SAM_LIST, displayName: name, canonicalKey: name, quantity: null, unit: null, section, checked: false, backlog: false, createdAt: at } })
  }
}
const onSam = (r: { kind: string; uid: string; body?: Record<string, unknown> }) =>
  (r.kind === 'list' && r.uid === SAM_LIST) || (r.kind === 'item' && r.body?.listUid === SAM_LIST)
let friendsMode = 'one'
let sendWorks = true
const sent: Array<{ id: string; label: string; payload: unknown }> = []
const SAM = { id: 'sam', name: 'Sam', email: 'sam@example.com' }
const MANY = [SAM, { id: 'pri', name: 'Priyanka Venkataraman-Oduya', email: 'pri@example.com' }, { id: 'lee', name: null, email: 'lee.longaddress@example.com' }]
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`
const ROOT = '/stub/api/mise'

function postState(body: { records?: Rec[]; tombstones?: Tomb[] }) {
  for (const r of body.records ?? []) {
    // While Sam shares it, a write to his list is filed under him, as the platform does.
    // After he stops, or you leave, it is dropped (#1561).
    if (!samShares && onSam(r)) continue
    const into = samShares && onSam(r) ? samRecords : records
    const cur = into.get(key(r))
    if (into === samRecords) {
      if (!cur || r.updatedAt > cur.updatedAt) samRecords.set(key(r), r)
      continue
    }
    if (!cur || r.updatedAt > cur.updatedAt) records.set(key(r), r)
  }
  for (const t of body.tombstones ?? []) {
    if (t.uid.startsWith('default:')) continue
    tombs.set(key(t), { ...t, deletedAt: Math.max(tombs.get(key(t))?.deletedAt ?? 0, t.deletedAt) })
  }
  for (const [k, t] of tombs) {
    const r = records.get(k)
    if (r && t.deletedAt >= r.updatedAt) records.delete(k)
    const sr = samShares ? samRecords.get(k) : undefined
    if (sr && t.deletedAt >= sr.updatedAt) samRecords.delete(k)
  }
  return { records: [...records.values(), ...(samShares ? samRecords.values() : [])], tombstones: [...tombs.values()], variant: 'full', account: 'stub-user', left: [...left] }
}

const stubPlatform: Plugin = {
  name: 'stub-platform',
  enforce: 'pre',
  transform(code, id) {
    if (!id.replace(/\\/g, '/').endsWith('/src/sync.ts')) return null
    return code.replace("'https://id.devondoes.dev/api/mise'", `'${ROOT}'`)
  },
  configureServer(server) {
    server.middlewares.use(ROOT, (req, res) => {
      const path = (req.url ?? '').split('?')[0]
      const send = (body: unknown, status = 200) => {
        res.statusCode = status
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(body))
      }
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
        if (path === '/state') return send(postState(body))
        if (path === '/health') return send({ variant: 'full', account: 'stub-user' })
        if (path === '/_friends') {
          if (typeof body.mode === 'string') friendsMode = body.mode
          if (typeof body.send === 'boolean') sendWorks = body.send
          return send({ friendsMode, sendWorks })
        }
        if (path === '/friends') {
          if (friendsMode === 'down') return send({}, 401)
          return send({ friends: friendsMode === 'none' ? [] : friendsMode === 'many' ? MANY : [SAM] })
        }
        if (path === '/send') {
          if (!sendWorks) return send({}, 500)
          sent.push({ id: `h${sent.length + 1}`, label: String(body.label), payload: body.payload })
          return send({ ok: true })
        }
        if (path === '/inbox') return send({ waiting: sent.map((h) => ({ id: h.id, from_id: 'sam', label: h.label, name: 'Sam', email: SAM.email })) })
        const h = /^\/inbox\/([^/]+)\/(claim|dismiss)$/.exec(path)
        if (h) {
          const i = sent.findIndex((x) => x.id === h[1])
          return i < 0 ? send({}, 404) : send({ ok: true, payload: sent.splice(i, 1)[0].payload })
        }
        if (path === '/_dump') {
          return send({ records: [...records.values()], tombstones: [...tombs.values()], shares: [...shares],
                        sam: { sharing: samShares, records: [...samRecords.values()] } })
        }
        if (path === '/shares') {
          const out = [...shares].map(([list_uid, id]) => ({ list_uid, mine: true, id, name: 'Sam', email: 'sam@example.com' }))
          if (samShares) out.push({ list_uid: SAM_LIST, mine: false, id: 'sam', name: 'Sam', email: 'sam@example.com' })
          return send({ shares: out })
        }
        const u = /^\/lists\/([^/]+)\/unshare$/.exec(path)
        if (u) {
          const uid = decodeURIComponent(u[1])
          // Either side may end it: you stop sharing, or you leave Sam's list.
          if (uid === SAM_LIST) {
            const had = samShares
            samShares = false
            left.add(uid)
            return send({ ok: had })
          }
          return send({ ok: shares.delete(uid) })
        }
        const m = /^\/lists\/([^/]+)\/share$/.exec(path)
        if (m) {
          const uid = decodeURIComponent(m[1])
          if (uid.startsWith('default:')) return send({ error: 'Every account has its own copy of this list.' }, 409)
          if (!records.has(`list|${uid}`)) return send({ error: 'That is not one of your lists.' }, 404)
          shares.set(uid, String(body.to ?? ''))
          return send({ ok: true })
        }
        send({}, 404)
      })
    })
  },
}

export default mergeConfig(base, defineConfig({ plugins: [stubPlatform], server: { port: 5175, strictPort: true } }))
