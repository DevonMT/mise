// Dev server for browser tests of sync and sharing (#719) that must never
// reach the real platform: rewrites the sync ENDPOINT to an in-memory stub
// served by this same dev server (same origin, so no CORS). The stub follows
// devondoes platform/src/mise.ts for POST /state, /health, /friends, /shares
// and POST /lists/:uid/share. One account, one friend ("Sam"). Its state is
// gone when the server stops; GET /stub/api/mise/_dump shows it.
import { defineConfig, mergeConfig, type Plugin } from 'vite'
import base from '../vite.config'

type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const records = new Map<string, Rec>()
const tombs = new Map<string, Tomb>()
const shares = new Map<string, string>()
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`
const ROOT = '/stub/api/mise'

function postState(body: { records?: Rec[]; tombstones?: Tomb[] }) {
  for (const r of body.records ?? []) {
    const cur = records.get(key(r))
    if (!cur || r.updatedAt > cur.updatedAt) records.set(key(r), r)
  }
  for (const t of body.tombstones ?? []) {
    if (t.uid.startsWith('default:')) continue
    tombs.set(key(t), { ...t, deletedAt: Math.max(tombs.get(key(t))?.deletedAt ?? 0, t.deletedAt) })
  }
  for (const [k, t] of tombs) {
    const r = records.get(k)
    if (r && t.deletedAt >= r.updatedAt) records.delete(k)
  }
  return { records: [...records.values()], tombstones: [...tombs.values()], variant: 'full', account: 'stub-user' }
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
        if (path === '/friends') return send({ friends: [{ id: 'sam', name: 'Sam', email: 'sam@example.com' }] })
        if (path === '/inbox') return send({ waiting: [] })
        if (path === '/_dump') return send({ records: [...records.values()], tombstones: [...tombs.values()], shares: [...shares] })
        if (path === '/shares') {
          return send({ shares: [...shares].map(([list_uid, id]) => ({ list_uid, mine: true, id, name: 'Sam', email: 'sam@example.com' })) })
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
