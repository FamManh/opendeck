import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type request from 'supertest'
import { createTestApp, type TestApp } from './support/test-app'
import { createWorld, type World } from './support/world'

let t: TestApp, w: World
beforeAll(async () => { t = await createTestApp({ mail: true }); w = createWorld(t.url) })
afterAll(() => t.close())

const post = (path: string, body: object = {}) => w.http().post(`/api/auth/${path}`).send(body)
const register = (email: string, password = 'password1') => post('register', { email, password, displayName: 'U' }).expect(201)
const login = (email: string, password: string) => post('login', { email, password })
const me = (cookie: string) => w.http().get('/api/me').set('Cookie', cookie)
const sidOf = (res: request.Response) => w.cookiesOf(res)

/** Ở local binding EMAIL không gửi thư: nó in người nhận và đường dẫn file nội dung ra console. */
const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
const sentMail = () => printed.mock.calls.map(c => c.join(' ')).filter(l => l.includes('send_email binding called'))

async function forgot(email: string): Promise<{ token: string; to: string; from: string; body: string }> {
  printed.mockClear()
  await post('forgot', { email }).expect(204)
  const line = await vi.waitFor(() => { expect(sentMail()).toHaveLength(1); return sentMail()[0]! })
  const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(line)![1]!
  const body = readFileSync(field('Text'), 'utf8')
  return { body, to: field('To'), from: field('From'), token: /token=([A-Za-z0-9_-]+)/.exec(body)![1]! }
}

describe('accounts', () => {
  test('health', async () => {
    await w.http().get('/api/health').expect(200, { status: 'ok', db: 'up' })
    await w.http().get('/api/nope').expect(404)
  })

  test('register → 201 + httpOnly sid cookie → /me returns the user', async () => {
    const res = await post('register', { email: ' Ann@X.io ', password: 'password1', displayName: ' Ann ' }).expect(201)
    expect(res.body.user).toEqual({ id: expect.any(String), email: 'ann@x.io', displayName: 'Ann', avatar: null })
    const setCookie = String(res.headers['set-cookie'])
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/SameSite=Lax/i)
    expect((await me(sidOf(res)).expect(200)).body.user.email).toBe('ann@x.io')
    const patched = await w.http().patch('/api/me').set('Cookie', sidOf(res)).send({ avatar: 'fox' }).expect(200)
    expect(patched.body.user).toMatchObject({ displayName: 'Ann', avatar: 'fox' })
  })

  test('DB holds a salted PBKDF2 hash and only the sha256 of the session token', async () => {
    const res = await register('hash@x.io')
    await register('hash2@x.io')
    const rows = await t.db<{ passwordHash: string }>("SELECT passwordHash FROM users WHERE email LIKE 'hash%'")
    expect(rows.every(r => r.passwordHash.startsWith('$pbkdf2-sha256$i=10000$'))).toBe(true)
    expect(rows[0]!.passwordHash).not.toBe(rows[1]!.passwordHash)
    const token = sidOf(res).slice('sid='.length)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const sessions = await t.db<{ id: string }>('SELECT id FROM auth_sessions WHERE userId = ?', res.body.user.id)
    expect(sessions.map(s => s.id)).toEqual([createHash('sha256').update(token).digest('hex')])
  })

  test('duplicate email (case-insensitive) → 409, also when two requests race', async () => {
    await register('dup@x.io')
    expect((await post('register', { email: 'DUP@x.io', password: 'password1', displayName: 'D' }).expect(409)).body.code).toBe('EMAIL_TAKEN')
    const race = await Promise.all([1, 2].map(() => post('register', { email: 'race@x.io', password: 'password1', displayName: 'R' })))
    expect(race.map(r => r.status).sort()).toEqual([201, 409])
  })

  test.each([
    [{ email: 'short@x.io', password: '1234567', displayName: 'S' }],
    [{ email: 'not-an-email', password: 'password1', displayName: 'S' }],
    [{ email: 'blank@x.io', password: 'password1', displayName: '   ' }],
    [{ email: 'extra@x.io', password: 'password1', displayName: 'S', isAdmin: true }],
  ])('register validation → 400 (%o)', async body => {
    await post('register', body).expect(400)
  })

  test('login ok sets cookie; wrong password or unknown email → 401', async () => {
    await register('log@x.io')
    const ok = await login('LOG@x.io', 'password1').expect(200)
    await me(sidOf(ok)).expect(200)
    expect((await login('log@x.io', 'nope-nope').expect(401)).body.code).toBe('INVALID_CREDENTIALS')
    await login('ghost@x.io', 'password1').expect(401)
  })

  test('5 wrong logins → 429 even with the right password; unblocks after 15 min', async () => {
    await register('rl@x.io')
    for (let i = 0; i < 5; i++) await login('rl@x.io', 'wrong-pass').expect(401)
    expect((await login('rl@x.io', 'password1').expect(429)).body.code).toBe('TOO_MANY_ATTEMPTS')
    await t.advance(15 * 60_000 + 1)
    await login('rl@x.io', 'password1').expect(200)
  })

  test('parallel guesses cannot exceed the limit', async () => {
    await register('burst@x.io')
    const tries = await Promise.all(Array.from({ length: 12 }, () => login('burst@x.io', 'wrong-pass')))
    expect(tries.filter(r => r.status === 401)).toHaveLength(5)
    expect(tries.filter(r => r.status === 429)).toHaveLength(7)
  })

  test('successful login resets the failure counter', async () => {
    await register('reset@x.io')
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) await login('reset@x.io', 'wrong-pass').expect(401)
      await login('reset@x.io', 'password1').expect(200)
    }
  })

  test('sessions end on logout and after 30 days', async () => {
    const sid = sidOf(await register('out@x.io'))
    const out = await w.http().post('/api/auth/logout').set('Cookie', sid).expect(204)
    expect(String(out.headers['set-cookie'])).toMatch(/sid=;/)
    expect((await me(sid).expect(401)).body.code).toBe('UNAUTHENTICATED')
    await post('logout').expect(204)
    const old = sidOf(await login('out@x.io', 'password1').expect(200))
    await t.advance(30 * 24 * 60 * 60_000 + 1)
    await me(old).expect(401)
  })
})

describe('password reset', () => {
  test('unknown email → 204 and no mail', async () => {
    printed.mockClear()
    await post('forgot', { email: 'ghost@x.io' }).expect(204)
    expect(await t.db('SELECT 1 FROM password_resets')).toEqual([])
    expect(sentMail()).toEqual([])
  })

  test('mail goes to the account with an app link; DB stores only sha256(token)', async () => {
    await register('f1@x.io')
    const { token, to, from, body } = await forgot('F1@X.io')
    expect(to).toBe('f1@x.io')
    expect(from).toContain('<no-reply@app.test>')
    expect(body).toContain(`http://app.test/reset?token=${token}`)
    const hashes = (await t.db<{ tokenHash: string }>('SELECT tokenHash FROM password_resets')).map(r => r.tokenHash)
    expect(hashes).toContain(createHash('sha256').update(token).digest('hex'))
    expect(hashes).not.toContain(token)
  })

  test('reset sets the new password, revokes sessions, and burns every outstanding token', async () => {
    const sid = sidOf(await register('f2@x.io'))
    const a = await forgot('f2@x.io'), b = await forgot('f2@x.io')
    await post('reset', { token: b.token, password: 'new-password' }).expect(204)
    await me(sid).expect(401)
    await login('f2@x.io', 'password1').expect(401)
    await login('f2@x.io', 'new-password').expect(200)
    for (const { token } of [a, b])
      expect((await post('reset', { token, password: 'other-pass1' }).expect(400)).body.code).toBe('RESET_TOKEN_INVALID')
  })

  test('two resets racing on one token: exactly one wins', async () => {
    await register('f3@x.io')
    const { token } = await forgot('f3@x.io')
    const res = await Promise.all(['first-pass', 'second-pass'].map(password => post('reset', { token, password })))
    expect(res.map(r => r.status).sort()).toEqual([204, 400])
    await login('f3@x.io', res[0]!.status === 204 ? 'first-pass' : 'second-pass').expect(200)
  })

  test('token valid just before 30 min, invalid after; garbage and short passwords → 400', async () => {
    await register('f4@x.io')
    const one = await forgot('f4@x.io')
    await t.advance(29 * 60_000)
    await post('reset', { token: one.token, password: 'short' }).expect(400)
    await post('reset', { token: one.token, password: 'new-password' }).expect(204)
    const two = await forgot('f4@x.io')
    await t.advance(30 * 60_000 + 1)
    await post('reset', { token: two.token, password: 'new-password' }).expect(400)
    await post('reset', { token: 'garbage', password: 'new-password' }).expect(400)
  })
})
