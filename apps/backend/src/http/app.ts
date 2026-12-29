import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import type { Env } from '../env'
import { authRoutes, meRoutes } from './auth.routes'
import { httpError } from './errors'
import { guestRoutes } from './guests.routes'
import { roomRoutes } from './rooms.routes'

export const app = new Hono<{ Bindings: Env }>().basePath('/api')

app.use(async (c, next) => {
  if (!c.env.COOKIE_SECRET) throw new Error('COOKIE_SECRET is required')
  await next()
})
app.use(bodyLimit({ maxSize: 100 * 1024, onError: () => { throw httpError(413, 'BODY_TOO_LARGE') } }))

app.get('/health', async c => {
  try {
    await c.env.DB.prepare('SELECT 1').first()
  } catch {
    return c.json({ status: 'error', db: 'down' }, 503)
  }
  return c.json({ status: 'ok', db: 'up' })
})
app.route('/auth', authRoutes)
app.route('/me', meRoutes)
app.route('/guests', guestRoutes)
app.route('/rooms', roomRoutes)

app.notFound(c => c.json({ code: 'NOT_FOUND' }, 404))
app.onError((e, c) => {
  if (e instanceof HTTPException) return e.getResponse()
  console.error({ message: 'request failed', path: c.req.path, error: e.stack ?? String(e) })
  return c.json({ code: 'INTERNAL' }, 500)
})
