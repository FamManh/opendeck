import { Hono } from 'hono'
import type { Env } from '../env'
import { LOGIN_RULE, clearAttempts, takeAttempt } from './attempts'
import { clientIp, httpError, readBody } from './errors'
import { currentUser, endSession, hashToken, newToken, startSession, type Ctx, type User } from './identity'
import { hashPassword, verifyPassword } from './password'
import { Forgot, Login, Register, Reset, UpdateMe } from './schemas'

export const RESET_TTL_MS = 30 * 60_000

const publicUser = (u: Omit<User, 'passwordHash'>) => ({ id: u.id, email: u.email, displayName: u.displayName, avatar: u.avatar })
const findByEmail = (c: Ctx, email: string) =>
  c.env.DB.prepare('SELECT id, email, passwordHash, displayName, avatar FROM users WHERE email = ?').bind(email).first<User>()

export async function requireUser(c: Ctx): Promise<User> {
  const user = await currentUser(c)
  if (!user) throw httpError(401, 'UNAUTHENTICATED')
  return user
}

export const authRoutes = new Hono<{ Bindings: Env }>()

authRoutes.post('/register', async c => {
  const dto = await readBody(c, Register)
  if (await findByEmail(c, dto.email)) throw httpError(409, 'EMAIL_TAKEN')
  const user = { id: crypto.randomUUID(), email: dto.email, displayName: dto.displayName, avatar: dto.avatar ?? null }
  // Hai request cùng email chạy đua: UNIQUE giữ lại đúng một.
  const { meta } = await c.env.DB.prepare('INSERT INTO users (id, email, passwordHash, displayName, avatar, createdAt) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING')
    .bind(user.id, user.email, await hashPassword(dto.password), user.displayName, user.avatar, Date.now()).run()
  if (meta.changes === 0) throw httpError(409, 'EMAIL_TAKEN')
  await startSession(c, user.id)
  return c.json({ user: publicUser(user) }, 201)
})

authRoutes.post('/login', async c => {
  const dto = await readBody(c, Login)
  const key = `login|${dto.email}|${clientIp(c)}`
  if (!(await takeAttempt(c.env.DB, key, LOGIN_RULE))) throw httpError(429, 'TOO_MANY_ATTEMPTS')
  const user = await findByEmail(c, dto.email)
  if (!user || !(await verifyPassword(user.passwordHash, dto.password))) throw httpError(401, 'INVALID_CREDENTIALS')
  await clearAttempts(c.env.DB, key)
  await startSession(c, user.id)
  return c.json({ user: publicUser(user) })
})

authRoutes.post('/logout', async c => {
  await endSession(c)
  return c.body(null, 204)
})

for (const path of ['/forgot', '/reset'])
  authRoutes.use(path, async (c, next) => {
    if (!c.env.EMAIL) throw httpError(503, 'PASSWORD_RESET_DISABLED')
    await next()
  })

/** Luôn trả 204 để không lộ email nào có tài khoản. */
authRoutes.post('/forgot', async c => {
  const { email } = await readBody(c, Forgot)
  const user = await findByEmail(c, email)
  if (!user) return c.body(null, 204)
  const token = newToken()
  await c.env.DB.prepare('INSERT INTO password_resets (tokenHash, userId, expiresAt) VALUES (?, ?, ?)').bind(hashToken(token), user.id, Date.now() + RESET_TTL_MS).run()
  const link = `${c.env.APP_URL ?? new URL(c.req.url).origin}/reset?token=${token}`
  try {
    await c.env.EMAIL!.send({
      from: { email: c.env.MAIL_FROM!, name: 'Planning Poker' }, to: user.email,
      subject: 'OpenDeck — Đặt lại mật khẩu / Reset your password',
      text: `Mở link sau trong 30 phút để đặt lại mật khẩu.\nOpen this link within 30 minutes to reset your password.\n\n${link}\n`,
    })
  } catch (e) {
    console.error({ message: 'reset mail failed', userId: user.id, error: String(e) })
  }
  return c.body(null, 204)
})

authRoutes.post('/reset', async c => {
  const dto = await readBody(c, Reset)
  const tokenHash = hashToken(dto.token)
  const now = Date.now()
  const OWNER = 'SELECT userId FROM password_resets WHERE tokenHash = ? AND usedAt IS NULL AND expiresAt > ?'
  const { DB } = c.env
  if (!(await DB.prepare(OWNER).bind(tokenHash, now).first())) throw httpError(400, 'RESET_TOKEN_INVALID')
  const passwordHash = await hashPassword(dto.password)
  // batch là một transaction và câu nào cũng kiểm lại token, nên hai request cùng token chỉ một cái có tác dụng.
  const [updated] = await DB.batch([
    DB.prepare(`UPDATE users SET passwordHash = ? WHERE id = (${OWNER})`).bind(passwordHash, tokenHash, now),
    DB.prepare(`DELETE FROM auth_sessions WHERE userId = (${OWNER})`).bind(tokenHash, now),
    DB.prepare(`UPDATE password_resets SET usedAt = ? WHERE usedAt IS NULL AND userId = (${OWNER})`).bind(now, tokenHash, now),
  ])
  if (updated!.meta.changes === 0) throw httpError(400, 'RESET_TOKEN_INVALID')
  return c.body(null, 204)
})

export const meRoutes = new Hono<{ Bindings: Env }>()

meRoutes.get('/', async c => c.json({ user: publicUser(await requireUser(c)) }))

meRoutes.patch('/', async c => {
  const user = await requireUser(c)
  const dto = await readBody(c, UpdateMe)
  const next = { ...user, displayName: dto.displayName ?? user.displayName, avatar: dto.avatar ?? user.avatar }
  await c.env.DB.prepare('UPDATE users SET displayName = ?, avatar = ? WHERE id = ?').bind(next.displayName, next.avatar, user.id).run()
  return c.json({ user: publicUser(next) })
})
