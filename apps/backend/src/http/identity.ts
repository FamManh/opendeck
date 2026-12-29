import { createHash, randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from 'hono/cookie'
import type { Env } from '../env'

export type Ctx = Context<{ Bindings: Env }>
export interface User { id: string; email: string; passwordHash: string; displayName: string; avatar: string | null }
export interface Guest { id: string; name: string; avatar: string }
export interface Identity { pid: string; userId: string | null; name: string; avatar: string }

export const DEFAULT_AVATAR = 'cat'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000
const YEAR_SEC = 365 * 24 * 60 * 60
const TICKET_TTL_SEC = 7 * 24 * 60 * 60
const SID = 'sid'
const GID = 'gid'
const ticketName = (slug: string) => `rj_${slug}`

export const newToken = (): string => randomBytes(32).toString('base64url')
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

const cookieOptions = (c: Ctx) => ({ httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', path: '/' }) as const

export async function startSession(c: Ctx, userId: string): Promise<void> {
  const token = newToken()
  const expiresAt = Date.now() + SESSION_TTL_MS
  await c.env.DB.prepare('INSERT INTO auth_sessions (id, userId, expiresAt) VALUES (?, ?, ?)').bind(hashToken(token), userId, expiresAt).run()
  setCookie(c, SID, token, { ...cookieOptions(c), expires: new Date(expiresAt) })
}

export async function endSession(c: Ctx): Promise<void> {
  const token = getCookie(c, SID)
  if (token) await c.env.DB.prepare('DELETE FROM auth_sessions WHERE id = ?').bind(hashToken(token)).run()
  deleteCookie(c, SID, cookieOptions(c))
}

export async function currentUser(c: Ctx): Promise<User | null> {
  const token = getCookie(c, SID)
  if (!token) return null
  return c.env.DB.prepare('SELECT u.id, u.email, u.passwordHash, u.displayName, u.avatar FROM auth_sessions s JOIN users u ON u.id = s.userId WHERE s.id = ? AND s.expiresAt > ?')
    .bind(hashToken(token), Date.now()).first<User>()
}

export async function currentGuest(c: Ctx): Promise<Guest | null> {
  const id = await getSignedCookie(c, c.env.COOKIE_SECRET, GID)
  return id ? c.env.DB.prepare('SELECT id, name, avatar FROM guests WHERE id = ?').bind(id).first<Guest>() : null
}

export const setGuestCookie = (c: Ctx, id: string): Promise<void> =>
  setSignedCookie(c, GID, id, c.env.COOKIE_SECRET, { ...cookieOptions(c), maxAge: YEAR_SEC, expires: new Date(Date.now() + YEAR_SEC * 1000) })

/** Tài khoản (`sid`) ưu tiên hơn khách (`gid` đã ký). */
export async function currentIdentity(c: Ctx): Promise<Identity | null> {
  const user = await currentUser(c)
  if (user) return { pid: `u:${user.id}`, userId: user.id, name: user.displayName, avatar: user.avatar ?? DEFAULT_AVATAR }
  const guest = await currentGuest(c)
  return guest && { pid: `g:${guest.id}`, userId: null, name: guest.name, avatar: guest.avatar }
}

/** Vé vào phòng. Slug nằm trong phần được ký, nên đổi tên cookie không dùng được vé cho phòng khác. */
export const grantTicket = (c: Ctx, slug: string, pid: string): Promise<void> =>
  setSignedCookie(c, ticketName(slug), `${slug}|${pid}`, c.env.COOKIE_SECRET, { ...cookieOptions(c), maxAge: TICKET_TTL_SEC, expires: new Date(Date.now() + TICKET_TTL_SEC * 1000) })

export const hasTicket = async (c: Ctx, slug: string, pid: string): Promise<boolean> =>
  (await getSignedCookie(c, c.env.COOKIE_SECRET, ticketName(slug))) === `${slug}|${pid}`
