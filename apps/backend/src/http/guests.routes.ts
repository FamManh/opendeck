import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import type { Env } from '../env'
import { httpError, readBody } from './errors'
import { currentGuest, setGuestCookie, type Ctx, type Guest } from './identity'
import { CreateGuest, UpdateGuest } from './schemas'

async function save(c: Ctx, g: Guest): Promise<Guest> {
  await c.env.DB.prepare('INSERT INTO guests (id, name, avatar, createdAt) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar')
    .bind(g.id, g.name, g.avatar, Date.now()).run()
  return g
}

async function requireGuest(c: Ctx): Promise<Guest> {
  const guest = await currentGuest(c)
  if (!guest) throw httpError(401, 'NO_GUEST')
  return guest
}

export const guestRoutes = new Hono<{ Bindings: Env }>()

/** Đã có cookie `gid` hợp lệ thì cập nhật hồ sơ và giữ nguyên danh tính (ghế cũ). */
guestRoutes.post('/', async c => {
  const dto = await readBody(c, CreateGuest)
  const id = (await currentGuest(c))?.id ?? randomBytes(16).toString('hex')
  const guest = await save(c, { id, ...dto })
  await setGuestCookie(c, id)
  return c.json({ guest }, 201)
})

guestRoutes.get('/me', async c => c.json({ guest: await requireGuest(c) }))

guestRoutes.patch('/me', async c => {
  const dto = await readBody(c, UpdateGuest)
  const g = await requireGuest(c)
  return c.json({ guest: await save(c, { id: g.id, name: dto.name ?? g.name, avatar: dto.avatar ?? g.avatar }) })
})
