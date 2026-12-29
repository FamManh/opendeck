import request from 'supertest'
import { RoomConnection, roomSocketUrl } from '../../../frontend/src/realtime/socket'

let seq = 0
const SERVER_EVENTS = ['state', 'events', 'approval:pending', 'approval:request', 'conn:error', 'kicked', 'left', 'rejected', 'fx:reactions', 'fx:thrown', 'fx:spun']

export interface Frame { event: string; args: unknown[] }
export interface Peer {
  socket: RoomConnection
  frames: Frame[]
  state(): any
  /** Chờ frame (kể cả đã đến trước đó chưa đọc) thoả điều kiện. */
  waitFor(event: string, pred?: (arg: any) => boolean, ms?: number): Promise<any>
  cmd(body: unknown): Promise<{ ok: boolean; code?: string }>
  close(): void
}

/** Node cho phép đặt header cho WebSocket; trình duyệt tự gửi cookie. */
export const openSocket = (url: string, slug: string, headers: Record<string, string>): WebSocket =>
  new WebSocket(roomSocketUrl(url, slug), { headers } as never)

export type World = ReturnType<typeof createWorld>
export function createWorld(url: string) {
  const http = () => request(url)
  const cookiesOf = (res: request.Response) =>
    ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? []).map(c => c.split(';')[0]).join('; ')
  const join = (a: string, b: string) => [a, b].filter(Boolean).join('; ')

  return {
    http, url, cookiesOf,
    async user(name = `U${++seq}`) {
      const res = await http().post('/api/auth/register').send({ email: `u${++seq}-${Date.now()}@x.io`, password: 'password1', displayName: name }).expect(201)
      return { id: res.body.user.id as string, pid: `u:${res.body.user.id}`, cookie: cookiesOf(res) }
    },
    async guest(name = `G${++seq}`) {
      const res = await http().post('/api/guests').send({ name, avatar: 'dog' }).expect(201)
      return { id: res.body.guest.id as string, pid: `g:${res.body.guest.id}`, cookie: cookiesOf(res) }
    },
    async room(host: { cookie: string }, body: Record<string, unknown> = {}): Promise<string> {
      const res = await http().post('/api/rooms').set('Cookie', host.cookie).send({ name: 'Sprint', scaleId: 'fibonacci', ...body }).expect(201)
      return res.body.slug
    },
    async ticket(slug: string, who: { cookie: string }, password?: string): Promise<string> {
      const res = await http().post(`/api/rooms/${slug}/join`).set('Cookie', who.cookie).send(password === undefined ? {} : { password }).expect(204)
      return join(who.cookie, cookiesOf(res))
    },
    connect(slug: string, cookie: string): Promise<Peer> {
      const socket = new RoomConnection(() => openSocket(url, slug, { cookie }), false)
      const frames: Frame[] = []
      const waiters: Array<() => void> = []
      const wake = () => waiters.splice(0).forEach(f => f())
      const peer: Peer = {
        socket, frames,
        state: () => frames.filter(f => f.event === 'state').at(-1)?.args[0],
        async waitFor(event, pred = () => true, ms = 3000) {
          const deadline = Date.now() + ms
          for (;;) {
            const hit = frames.find(f => f.event === event && pred(f.args[0]))
            if (hit) return hit.args[0]
            const left = deadline - Date.now()
            if (left <= 0) throw new Error(`timeout waiting for ${event}; got ${frames.map(f => f.event).join(',')}`)
            await new Promise<void>(r => { waiters.push(r); setTimeout(r, left) })
          }
        },
        cmd: body => new Promise(r => socket.emit('cmd', body, r)),
        close: () => { socket.disconnect() },
      }
      // Chờ tới khi server trả lời đầu tiên hoặc đóng kết nối.
      return new Promise<Peer>(resolve => {
        for (const event of SERVER_EVENTS) socket.on(event, (...args) => { frames.push({ event, args }); wake() })
        for (const ev of ['state', 'approval:pending', 'conn:error', 'disconnect', 'connect_error']) socket.on(ev, () => { wake(); resolve(peer) })
      })
    },
  }
}
