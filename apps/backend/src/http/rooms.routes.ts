import { Hono } from 'hono'
import { customAlphabet } from 'nanoid'
import { DomainError, PRESET_SCALES, createCustomScale, createRoom, type Scale } from '../domain'
import type { Env } from '../env'
import { CLOSE_FINAL, encodeEvent } from '../room/protocol'
import { WHO_HEADER, type RoomIdentity } from '../room/room-object'
import { JOIN_RULE, clearAttempts, takeAttempt } from './attempts'
import { requireUser } from './auth.routes'
import { clientIp, httpError, readBody } from './errors'
import { DEFAULT_AVATAR, currentIdentity, grantTicket, hasTicket, type Ctx, type Identity } from './identity'
import { hashPassword, verifyPassword } from './password'
import { CreateRoom, JoinRoom, UpdateRoom, type CreateRoomInput } from './schemas'

const slugId = customAlphabet('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 10)

interface RoomRow {
  slug: string; ownerId: string; name: string; passwordHash: string | null
  locked: number; requireApproval: number; itemsTotal: number; itemsDone: number; createdAt: number
}

const toInfo = (r: RoomRow) => ({ name: r.name, hasPassword: r.passwordHash !== null, requireApproval: r.requireApproval === 1, locked: r.locked === 1 })

const findRoom = (c: Ctx, slug: string) => c.env.DB.prepare('SELECT * FROM rooms WHERE slug = ?').bind(slug).first<RoomRow>()

async function requireRoom(c: Ctx, slug: string): Promise<RoomRow> {
  const room = await findRoom(c, slug)
  if (!room) throw httpError(404, 'ROOM_NOT_FOUND')
  return room
}

async function requireIdentity(c: Ctx): Promise<Identity> {
  const who = await currentIdentity(c)
  if (!who) throw httpError(401, 'IDENTITY_REQUIRED')
  return who
}

function scaleOf(dto: CreateRoomInput): Scale {
  if (!dto.scaleId === !dto.customScale) throw httpError(400, 'SCALE_REQUIRED')
  try {
    return dto.scaleId ? PRESET_SCALES[dto.scaleId] : createCustomScale(dto.customScale!.name, dto.customScale!.labels)
  } catch (e) {
    if (e instanceof DomainError) throw httpError(400, e.code)
    throw e
  }
}

export const roomRoutes = new Hono<{ Bindings: Env }>()

roomRoutes.post('/', async c => {
  const user = await requireUser(c)
  const dto = await readBody(c, CreateRoom)
  const scale = scaleOf(dto)
  const passwordHash = dto.password ? await hashPassword(dto.password) : null
  const now = Date.now()
  const pid = `u:${user.id}`
  const state = createRoom({
    id: crypto.randomUUID(), scale, now,
    ...(dto.enabledSpecials && { enabledSpecials: dto.enabledSpecials }),
    ...(dto.revealRule && { revealRule: dto.revealRule }),
    access: { requireApproval: dto.requireApproval ?? false },
    owner: { id: pid, userId: user.id, name: user.displayName, avatar: user.avatar ?? DEFAULT_AVATAR, role: 'voter' },
  })
  // Chủ phòng chưa kết nối: không để ghế host "online" vĩnh viễn.
  Object.assign(state.participants[pid]!, { online: false, offlineSince: now })

  // Object trước, D1 sau: hỏng giữa chừng chỉ để lại object không ai trỏ tới, không có phòng "ma" trong danh sách.
  let slug = slugId()
  while (!(await c.env.ROOMS.getByName(slug).init(slug, state))) slug = slugId()
  await c.env.DB.prepare('INSERT INTO rooms (slug, ownerId, name, passwordHash, requireApproval, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(slug, user.id, dto.name, passwordHash, state.access.requireApproval ? 1 : 0, now).run()
  return c.json({ slug }, 201)
})

roomRoutes.get('/mine', async c => {
  const user = await requireUser(c)
  const { results } = await c.env.DB.prepare('SELECT * FROM rooms WHERE ownerId = ? ORDER BY createdAt DESC').bind(user.id).all<RoomRow>()
  return c.json({ rooms: results.map(r => ({ ...toInfo(r), slug: r.slug, createdAt: new Date(r.createdAt).toISOString(), itemsTotal: r.itemsTotal, itemsDone: r.itemsDone })) })
})

roomRoutes.get('/:slug', async c => c.json(toInfo(await requireRoom(c, c.req.param('slug')))))

/** Kiểm mật khẩu phòng (chủ phòng được miễn) rồi cấp vé để mở WebSocket. */
roomRoutes.post('/:slug/join', async c => {
  const dto = await readBody(c, JoinRoom)
  const who = await requireIdentity(c)
  const room = await requireRoom(c, c.req.param('slug'))
  if (room.passwordHash && who.userId !== room.ownerId) {
    const key = `join|${room.slug}|${clientIp(c)}`
    if (!(await takeAttempt(c.env.DB, key, JOIN_RULE))) throw httpError(429, 'TOO_MANY_ATTEMPTS')
    if (dto.password == null || !(await verifyPassword(room.passwordHash, dto.password))) throw httpError(403, 'WRONG_PASSWORD')
    await clearAttempts(c.env.DB, key)
  }
  await grantTicket(c, room.slug, who.pid)
  return c.body(null, 204)
})

roomRoutes.patch('/:slug', async c => {
  const user = await requireUser(c)
  const dto = await readBody(c, UpdateRoom)
  const room = await requireRoom(c, c.req.param('slug'))
  if (room.ownerId !== user.id) throw httpError(403, 'NOT_OWNER')
  if (dto.password !== undefined) {
    room.passwordHash = dto.password === null ? null : await hashPassword(dto.password)
    await c.env.DB.prepare('UPDATE rooms SET passwordHash = ? WHERE slug = ?').bind(room.passwordHash, room.slug).run()
  }
  if (dto.locked != null || dto.requireApproval != null) {
    const access = await c.env.ROOMS.getByName(room.slug).setAccess({
      ...(dto.locked != null && { locked: dto.locked }), ...(dto.requireApproval != null && { requireApproval: dto.requireApproval }),
    })
    room.locked = access.locked ? 1 : 0
    room.requireApproval = access.requireApproval ? 1 : 0
  }
  return c.json(toInfo(room))
})

roomRoutes.get('/:slug/summary.csv', async c => {
  const who = await requireIdentity(c)
  const { slug } = await requireRoom(c, c.req.param('slug'))
  const csv = await c.env.ROOMS.getByName(slug).csv(who.pid)
  if (csv === null) throw httpError(403, 'NOT_MEMBER')
  return c.body(csv, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${slug}.csv"` })
})

/** Trình duyệt không đọc được thân của handshake bị từ chối, nên báo lỗi bằng một frame rồi đóng. */
function refuse(code: string): Response {
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.send(encodeEvent('conn:error', { code }))
  server.close(CLOSE_FINAL, code)
  return new Response(null, { status: 101, webSocket: client })
}

roomRoutes.get('/:slug/ws', async c => {
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') throw httpError(426, 'WEBSOCKET_REQUIRED')
  // CORS không áp dụng cho WebSocket: tự chặn trang khác origin mượn cookie của người dùng.
  const origin = c.req.header('origin')
  if (origin && origin !== c.env.APP_URL && origin !== new URL(c.req.url).origin) throw httpError(403, 'BAD_ORIGIN')

  const slug = c.req.param('slug')
  const [who, room] = await Promise.all([currentIdentity(c), findRoom(c, slug)])
  if (!who) return refuse('UNAUTHENTICATED')
  if (!room) return refuse('ROOM_NOT_FOUND')
  if (who.userId !== room.ownerId && !(await hasTicket(c, slug, who.pid))) return refuse('NO_TICKET')
  const identity: RoomIdentity = who
  // Request dựng mới: object chỉ thấy danh tính đã xác thực, không thấy cookie hay header của client.
  return c.env.ROOMS.getByName(slug).fetch('https://room/ws', { headers: { upgrade: 'websocket', [WHO_HEADER]: encodeURIComponent(JSON.stringify(identity)) } })
})
