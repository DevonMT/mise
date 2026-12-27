import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authorize, brokerFailure, capFrom, createCallCap, isAdmin, isOwner, isStatus, unexpectedFailure } from './guard.js'

function clock(start = '2026-11-04') {
  const c = { day: start, now: () => c.day }
  return c
}

test('the cap is per person: one caller at the limit does not block another', () => {
  const cap = createCallCap(2, clock().now)
  assert.equal(cap.take('friend@example.com'), true)
  assert.equal(cap.take('friend@example.com'), true)
  assert.equal(cap.take('friend@example.com'), false)
  // the owner still has the whole day
  assert.equal(cap.take('devon@example.com'), true)
  assert.equal(cap.remaining('devon@example.com'), 1)
})

test('one address in two spellings shares one allowance', () => {
  const cap = createCallCap(1, clock().now)
  assert.equal(cap.take('Friend@Example.com'), true)
  assert.equal(cap.take(' friend@example.com '), false)
})

test('the count resets when the day rolls over', () => {
  const c = clock()
  const cap = createCallCap(1, c.now)
  assert.equal(cap.take('a@x.com'), true)
  assert.equal(cap.take('a@x.com'), false)
  c.day = '2026-11-05'
  assert.equal(cap.take('a@x.com'), true)
})

test('remaining() reads without spending', () => {
  const cap = createCallCap(3, clock().now)
  cap.take('a@x.com')
  assert.equal(cap.remaining('a@x.com'), 2)
  assert.equal(cap.remaining('a@x.com'), 2)
  assert.equal(cap.remaining('nobody@x.com'), 3)
})


test('only the platform’s owner marker, through the gateway, is the owner', () => {
  assert.equal(isOwner(true, 'admin, owner'), true)
  assert.equal(isOwner(false, 'admin,owner'), false)
  for (const groups of [undefined, '', 'admin', 'owners', 'co-owner,family']) assert.equal(isOwner(true, groups), false)
})

const asOwner = { variant: 'full', groups: 'admin,family' }
const asFriend = { variant: 'full', groups: 'family' }
const noAi = { variant: '', groups: 'family' }

test('/api/status is admin-only, even for someone who holds the AI', () => {
  assert.equal(authorize('/api/status', true, asOwner), null)
  assert.equal(authorize('/api/status', true, asFriend)?.status, 403)
  assert.equal(authorize('/api/status', true, noAi)?.status, 403)
})

test('/api/status needs the gateway: a forged groups header through Access is nothing', () => {
  assert.equal(authorize('/api/status', false, asOwner)?.status, 403)
})

test('an admin without the AI still reads status but not the model routes', () => {
  const adminNoAi = { variant: '', groups: 'admin' }
  assert.equal(authorize('/api/status', true, adminNoAi), null)
  assert.equal(authorize('/api/parse', true, adminNoAi)?.status, 403)
})

test('the trailing-slash spelling of status gets the same gate', () => {
  assert.equal(isStatus('/api/status/'), true)
  assert.equal(authorize('/api/status/', true, asFriend)?.status, 403)
  assert.equal(authorize('/api/status//', true, asOwner), null)
})

test('model routes need the full variant through the gateway', () => {
  for (const path of ['/api/parse', '/api/prices', '/api/refine']) {
    assert.equal(authorize(path, true, asFriend), null)
    assert.equal(authorize(path, true, noAi)?.status, 403)
    assert.equal(authorize(path, false, asFriend)?.status, 403)
  }
})

test('isAdmin matches the whole slug, not a substring', () => {
  assert.equal(isAdmin('admin'), true)
  assert.equal(isAdmin('family, admin'), true)
  assert.equal(isAdmin('administrators,not-admin'), false)
  assert.equal(isAdmin(undefined), false)
  assert.equal(isAdmin(''), false)
})

test('broker failures become plain sentences with none of the broker detail', () => {
  const detail = 'could not reach the parser: connect ECONNREFUSED 172.30.0.1:8610'
  const f = brokerFailure({ status: 504, code: '' }, 'parse that', 'parse')
  const g = brokerFailure({ status: 500, code: 'upstream' }, 'parse that', 'parse')
  for (const x of [f, g]) {
    assert.ok(!x.error.includes('ECONNREFUSED') && !x.error.includes('172.30') && !x.error.includes(detail))
    assert.ok(!x.error.startsWith('Parse failed'))
    assert.match(x.error, /^[A-Z].*\.$/)
  }
  assert.equal(f.status, 504)
  assert.equal(g.status, 502)
})

test('refusals and budgets keep their meaning, and the verb reads right', () => {
  assert.deepEqual(brokerFailure({ status: 422, code: 'model_refused' }, 'price those items', 'price'), {
    status: 422,
    error: 'Mise couldn\'t price that one. Try rewording it.',
  })
  assert.equal(brokerFailure({ status: 429, code: 'budget_exceeded' }, 'x', 'x').status, 429)
  assert.equal(brokerFailure({ status: 429, code: 'user_limit' }, 'x', 'x').status, 429)
  // a broker 401 is OUR fault, and must not look like the person signed out
  assert.equal(brokerFailure({ status: 401, code: '' }, 'x', 'x').status, 502)
})

test('a non-broker error is a plain sentence too', () => {
  const f = unexpectedFailure('refine those items')
  assert.equal(f.status, 500)
  assert.equal(f.error, "Mise couldn't refine those items just now. Try again in a moment.")
})

test('a ceiling for everyone together stops forged identities, each with a fresh allowance', () => {
  const cap = createCallCap(2, clock().now, 3)
  assert.equal(cap.take('a@x.com'), true)
  assert.equal(cap.take('b@x.com'), true)
  assert.equal(cap.take('c@x.com'), true)
  assert.equal(cap.take('d@x.com'), false)
  assert.equal(cap.remaining('d@x.com'), 0)
})

test('the ceiling resets with the day', () => {
  const c = clock()
  const cap = createCallCap(5, c.now, 1)
  assert.equal(cap.take('a@x.com'), true)
  assert.equal(cap.take('b@x.com'), false)
  c.day = '2026-11-05'
  assert.equal(cap.take('b@x.com'), true)
})

test('a bad cap value falls back instead of switching the cap off', () => {
  assert.equal(capFrom('200/day', 200), 200)
  assert.equal(capFrom('-1', 200), 200)
  assert.equal(capFrom('', 200), 200)
  assert.equal(capFrom(undefined, 200), 200)
  assert.equal(capFrom('50', 200), 50)
  assert.equal(capFrom('0', 200), 0)
})

test('a write to /api needs x-mise or a same-origin fetch (#1418)', async () => {
  const { crossSiteWrite } = await import('./guard.js')
  assert.equal(crossSiteWrite('GET', {}), null)
  assert.equal(crossSiteWrite('OPTIONS', {}), null)
  assert.equal(crossSiteWrite('POST', { mise: '1' }), null)
  assert.equal(crossSiteWrite('POST', { fetchSite: 'same-origin' }), null)
  // rumpus.devondoes.dev posting text/plain on the shared cookie
  assert.ok(crossSiteWrite('POST', { fetchSite: 'same-site' }))
  assert.ok(crossSiteWrite('POST', { fetchSite: 'cross-site' }))
  assert.ok(crossSiteWrite('post', {}))
  assert.ok(crossSiteWrite('POST', { mise: 'yes' }))
})

test('the CSP allows only this origin to run script', async () => {
  const { CSP } = await import('./guard.js')
  assert.match(CSP, /script-src 'self';/)
  assert.doesNotMatch(CSP, /unsafe-inline|unsafe-eval/)
  assert.match(CSP, /frame-ancestors 'none'/)
})
