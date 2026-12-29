import { DurableObject } from 'cloudflare:workers'
import {
  DomainError, applyCommand, buildSummary, toCsv, toPublicState,
  type Command, type CommandResult, type DomainEvent, type RoomAccess, type RoomState,
} from '../domain'
import type { Env } from '../env'
import { CmdRateLimiter } from './cmd-rate-limiter'
import { FX_FLUSH_MS, FxService } from './fx.service'
import { CLOSE_FINAL, CLOSE_STALE, PING, PONG, encodeAck, encodeEvent, type ClientFrame } from './protocol'
import { nextTickAt } from './schedule'

/** Worker gắn danh tính đã xác thực vào header này; chỉ Worker gọi được object. */
export const WHO_HEADER = 'x-room-identity'
export interface RoomIdentity { pid: string; userId: string | null; name: string; avatar: string }
export type CmdAck = { ok: true } | { ok: false; code: string }

/** Đính kèm từng socket; sống qua lúc object ngủ. */
interface Seat { id: string; pid: string; connectedAt: number; pendingNotified: boolean }

/** Lệnh client được phép gửi; join/disconnect/tick do server tự phát. */
const CLIENT_CMDS = new Set<Command['type']>([
  'rename', 'setRole', 'transferHost', 'setSuccessor', 'kick', 'leave', 'approve', 'reject', 'setAccess',
  'addItems', 'startRound', 'vote', 'reveal', 'revote', 'reason', 'finalize',
  'setRevealRule', 'editItem', 'deleteItem', 'startSession', 'ask', 'answerQuestion', 'addNote',
])
const SERVER_ONLY = new Set(['join', 'disconnect', 'tick'])
const MAX_FRAME_CHARS = 1_000_000
const SWEEP_MS = 60_000
/** Tab nền bị trình duyệt bóp timer còn 1 lần/phút, nên phải rộng hơn hẳn 2 nhịp như vậy. */
const STALE_MS = 150_000
const SYNC_RETRY_MS = 30_000
const FX_ROOM = 'room'

const seatOf = (ws: WebSocket) => ws.deserializeAttachment() as Seat | null
const failed = (code: string): CmdAck => ({ ok: false, code })

/**
 * Một phòng = một object: nguồn sự thật của phòng và là nơi giữ mọi WebSocket của phòng.
 * Lệnh chạy đồng bộ (không await giữa đọc và ghi) nên luôn tuần tự; ghi storage trước, cập nhật bộ nhớ sau.
 */
export class RoomObject extends DurableObject<Env> {
  private state: RoomState | undefined
  private alarmAt: number | null = null
  private readonly limiter = new CmdRateLimiter()
  private readonly fx = new FxService()
  private flushing = false
  private syncing: Promise<boolean> | undefined

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
    void ctx.blockConcurrencyWhile(async () => {
      // Kho lưu lâu dài: còn lại cả sau khi host bắt đầu phiên mới (phiên mới xoá items khỏi state).
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, source TEXT NOT NULL, externalRef TEXT, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS votes (itemId TEXT NOT NULL, participantKey TEXT NOT NULL, round INTEGER NOT NULL, cardId TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (itemId, participantKey, round));
        CREATE TABLE IF NOT EXISTS outcomes (itemId TEXT PRIMARY KEY, value TEXT NOT NULL, note TEXT NOT NULL, decidedBy TEXT NOT NULL, decidedAt INTEGER NOT NULL);
      `)
      this.state = ctx.storage.kv.get<RoomState>('state')
      const spun = ctx.storage.kv.get<string>('spun')
      if (spun) this.fx.spun.set(FX_ROOM, spun)
      this.alarmAt = await ctx.storage.getAlarm()
      this.reconcilePresence()
    })
  }

  // ---- RPC cho Worker ----

  /** Tạo phòng; false nếu slug đã có chủ. */
  init(slug: string, state: RoomState): boolean {
    if (this.state) return false
    this.ctx.storage.kv.put('slug', slug)
    this.save(state)
    this.ctx.storage.kv.put('synced', this.listing())
    return true
  }

  /** Chủ phòng đổi quyền truy cập qua HTTP: chạy như lệnh của host hiện tại; phòng không host thì sửa trực tiếp. */
  async setAccess(patch: Partial<RoomAccess>): Promise<RoomAccess> {
    this.exec((s, now): CommandResult => {
      if (s.hostId) return applyCommand(s, { type: 'setAccess', pid: s.hostId, ...patch }, now)
      const next = structuredClone(s)
      Object.assign(next.access, patch)
      return { state: next, events: [{ type: 'accessChanged', ...next.access }] }
    })
    await this.syncListing()
    return this.room().access
  }

  /** null = người này không ở trong phòng. */
  csv(pid: string): string | null {
    const s = this.room()
    return s.participants[pid] ? toCsv(buildSummary(s).rows) : null
  }

  // ---- WebSocket ----

  override fetch(req: Request): Response {
    const who = JSON.parse(decodeURIComponent(req.headers.get(WHO_HEADER)!)) as RoomIdentity
    const { 0: client, 1: ws } = new WebSocketPair()
    this.ctx.acceptWebSocket(ws)
    const seat: Seat = { id: crypto.randomUUID(), pid: who.pid, connectedAt: Date.now(), pendingNotified: false }
    ws.serializeAttachment(seat)
    try {
      this.dispatch({ type: 'join', participant: { id: who.pid, userId: who.userId, name: who.name, avatar: who.avatar, role: 'voter' } })
    } catch (e) {
      if (!(e instanceof DomainError)) console.error({ message: 'join failed', error: String(e) })
      ws.serializeAttachment(null)
      this.send(ws, encodeEvent('conn:error', { code: e instanceof DomainError ? (e.code === 'KICKED' ? 'banned' : e.code) : 'INTERNAL' }))
      ws.close(CLOSE_FINAL, 'refused')
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const seat = seatOf(ws)
    if (!seat || ws.readyState !== WebSocket.OPEN) return
    if (typeof raw !== 'string' || raw.length > MAX_FRAME_CHARS) return ws.close(1009, 'frame too large')
    let frame: Partial<ClientFrame> | null
    try { frame = JSON.parse(raw) as Partial<ClientFrame> | null } catch { return }
    if (typeof frame?.id !== 'number') return
    const ack = this.handle(seat, frame.event, frame.data)
    this.send(ws, encodeAck(frame.id, ack))
  }

  override webSocketClose(ws: WebSocket): void {
    this.gone(ws)
  }

  override webSocketError(ws: WebSocket): void {
    this.gone(ws)
  }

  override async alarm(): Promise<void> {
    this.alarmAt = null
    const now = Date.now()
    for (const ws of this.ctx.getWebSockets()) {
      const seen = Math.max(seatOf(ws)?.connectedAt ?? 0, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0)
      if (ws.readyState !== WebSocket.OPEN || now - seen <= STALE_MS) continue
      ws.close(CLOSE_STALE, 'no ping')
      this.gone(ws)
    }
    if (!this.state) return
    const due = nextTickAt(this.state)
    if (due !== null && due <= now) this.dispatch({ type: 'tick' })
    const synced = await this.syncListing()
    this.schedule(synced ? null : Date.now() + SYNC_RETRY_MS)
  }

  private handle(seat: Seat, event: unknown, body: unknown): CmdAck {
    switch (event) {
      case 'cmd': return this.onCmd(seat, body)
      case 'fx:react': return this.onReact(seat, body)
      case 'fx:throw': return this.onThrow(seat, body)
      case 'fx:spin': return this.onSpin(seat)
      default: return failed('UNKNOWN_CMD')
    }
  }

  private onCmd(seat: Seat, body: unknown): CmdAck {
    if (!this.limiter.allow(seat.id)) return failed('RATE_LIMITED')
    const type = (body as { type?: unknown } | null)?.type
    if (typeof type !== 'string') return failed('BAD_COMMAND')
    if (SERVER_ONLY.has(type)) return failed('FORBIDDEN_CMD')
    if (!CLIENT_CMDS.has(type as Command['type'])) return failed('UNKNOWN_CMD')
    try {
      // pid luôn lấy từ danh tính đã xác thực, không tin giá trị client gửi.
      this.dispatch({ ...(body as object), pid: seat.pid } as Command)
      return { ok: true }
    } catch (e) {
      if (e instanceof DomainError) return failed(e.code)
      if (e instanceof TypeError) return failed('BAD_COMMAND')
      console.error({ message: 'command failed', type, error: String(e) })
      return failed('INTERNAL')
    }
  }

  private onReact(seat: Seat, body: unknown): CmdAck {
    const r = this.fx.react(FX_ROOM, seat.pid, (body as { emoji?: unknown } | null)?.emoji)
    if (!r.ok) return r
    // Gộp reaction theo lô 250ms.
    if (!this.flushing) {
      this.flushing = true
      setTimeout(() => {
        this.flushing = false
        this.sendAll('fx:reactions', { items: this.fx.drain(FX_ROOM) })
      }, FX_FLUSH_MS)
    }
    return { ok: true }
  }

  private onThrow(seat: Seat, body: unknown): CmdAck {
    const b = (body ?? {}) as { target?: unknown; kind?: unknown }
    const r = this.fx.throwAt(FX_ROOM, this.room(), seat.pid, b.target, b.kind)
    if (!r.ok) return r
    this.sendAll('fx:thrown', { from: seat.pid, target: b.target, kind: b.kind })
    return { ok: true }
  }

  private onSpin(seat: Seat): CmdAck {
    const r = this.fx.spin(FX_ROOM, this.room(), seat.pid)
    if (!r.ok) return r
    this.ctx.storage.kv.put('spun', this.fx.spun.get(FX_ROOM))
    this.sendAll('fx:spun', r.value)
    return { ok: true }
  }

  // ---- State ----

  private room(): RoomState {
    if (!this.state) throw new DomainError('ROOM_NOT_FOUND')
    return this.state
  }

  private dispatch(cmd: Command): void {
    this.exec((s, now) => applyCommand(s, cmd, now))
  }

  /** `fn` ném lỗi, hoặc ghi storage hỏng, thì state giữ nguyên. */
  private exec(fn: (s: RoomState, now: number) => CommandResult): void {
    const { state, events } = fn(this.room(), Date.now())
    this.ctx.storage.transactionSync(() => {
      this.archive(state, events)
      this.ctx.storage.kv.put('state', state)
    })
    this.state = state
    this.broadcast(state, events)
    this.schedule()
    this.ctx.waitUntil(this.syncListing())
  }

  private save(state: RoomState): void {
    this.ctx.storage.kv.put('state', state)
    this.state = state
  }

  private archive(s: RoomState, events: DomainEvent[]): void {
    const { sql } = this.ctx.storage
    const saveItem = (id: string) => {
      const it = s.items.find(i => i.id === id)
      if (it) sql.exec('INSERT OR REPLACE INTO items (id, source, externalRef, title, description, status) VALUES (?, ?, ?, ?, ?, ?)', it.id, it.source, it.externalRef, it.title, it.description, it.status)
    }
    for (const e of events) {
      if (e.type === 'itemsAdded' || e.type === 'itemsChanged') e.ids.forEach(saveItem)
      else if (e.type === 'itemDeleted') sql.exec('DELETE FROM items WHERE id = ?', e.id)
      else if (e.type === 'revealed') {
        for (const [pid, cardId] of Object.entries(s.current?.votes ?? {}))
          sql.exec('INSERT OR IGNORE INTO votes (itemId, participantKey, round, cardId, createdAt) VALUES (?, ?, ?, ?, ?)', e.itemId, pid, e.number, cardId, Date.now())
      } else if (e.type === 'finalized') {
        const o = s.outcomes.find(x => x.itemId === e.itemId)
        if (o) sql.exec('INSERT OR REPLACE INTO outcomes (itemId, value, note, decidedBy, decidedAt) VALUES (?, ?, ?, ?, ?)', o.itemId, o.value, o.note, o.decidedBy, o.decidedAt)
        saveItem(e.itemId)
      }
    }
  }

  /** Object vừa dựng lại: ai không còn socket thì coi như đã rời đi (deploy hoặc sự cố làm rớt kết nối). */
  private reconcilePresence(): void {
    if (!this.state) return
    const live = new Set(this.openSeats().map(([, seat]) => seat.pid))
    const s = structuredClone(this.state)
    let changed = false
    for (const p of Object.values(s.participants)) if (p.online && !live.has(p.id)) { p.online = false; p.offlineSince = Date.now(); changed = true }
    for (const pid of Object.keys(s.pending)) if (!live.has(pid)) { delete s.pending[pid]; changed = true }
    if (!changed) return
    this.save(s)
    this.broadcast(s, [])
    this.schedule()
  }

  /** Một alarm cho mọi việc hẹn giờ: hết giờ vote, host vắng, quét socket chết, ghi lại D1. */
  private schedule(retryAt: number | null = null): void {
    const wants = [retryAt, this.state ? nextTickAt(this.state) : null, this.openSeats().length > 0 ? Date.now() + SWEEP_MS : null].filter(t => t !== null)
    if (wants.length === 0) return
    const at = Math.min(...wants)
    if (this.alarmAt !== null && this.alarmAt <= at) return
    this.alarmAt = at
    this.ctx.waitUntil(this.ctx.storage.setAlarm(at))
  }

  // ---- Bản sao cho danh sách phòng trong D1 ----

  private listing(): string {
    const { access, items } = this.room()
    return JSON.stringify([access.locked ? 1 : 0, access.requireApproval ? 1 : 0, items.length, items.filter(i => i.status === 'done').length])
  }

  /** Ghi các cột của danh sách phòng khi chúng đổi; false = D1 lỗi, alarm sẽ thử lại. */
  private syncListing(): Promise<boolean> {
    return this.syncing ??= this.writeListing().finally(() => { this.syncing = undefined })
  }

  private async writeListing(): Promise<boolean> {
    const { kv } = this.ctx.storage
    // Lặp vì state có thể đổi tiếp trong lúc chờ D1.
    for (let want = this.listing(); want !== kv.get('synced'); want = this.listing()) {
      try {
        await this.env.DB.prepare('UPDATE rooms SET locked = ?, requireApproval = ?, itemsTotal = ?, itemsDone = ? WHERE slug = ?')
          .bind(...(JSON.parse(want) as number[]), kv.get<string>('slug')).run()
      } catch (e) {
        console.error({ message: 'room listing sync failed', error: String(e) })
        this.schedule(Date.now() + SYNC_RETRY_MS)
        return false
      }
      kv.put('synced', want)
    }
    return true
  }

  // ---- Gửi tới client ----

  private openSeats(): [WebSocket, Seat][] {
    return this.ctx.getWebSockets().flatMap((ws): [WebSocket, Seat][] => {
      const seat = ws.readyState === WebSocket.OPEN ? seatOf(ws) : null
      return seat ? [[ws, seat]] : []
    })
  }

  /** Hai tab cùng một người: chỉ offline khi tab cuối đóng. */
  private gone(ws: WebSocket): void {
    const seat = seatOf(ws)
    if (!seat) return
    ws.serializeAttachment(null)
    this.limiter.forget(seat.id)
    const s = this.state
    if (!s || (!s.participants[seat.pid]?.online && !s.pending[seat.pid])) return
    if (this.openSeats().some(([other, o]) => other !== ws && o.pid === seat.pid)) return
    this.dispatch({ type: 'disconnect', pid: seat.pid })
  }

  private send(ws: WebSocket, frame: string): void {
    try { ws.send(frame) } catch { /* socket vừa đóng; webSocketClose sẽ dọn */ }
  }

  private sendAll(event: string, data: unknown): void {
    const frame = encodeEvent(event, data)
    for (const [ws] of this.openSeats()) this.send(ws, frame)
  }

  private broadcast(state: RoomState, events: DomainEvent[]): void {
    const shared = events.filter(e => e.type !== 'approvalRequested')
    const sharedFrame = shared.length > 0 ? encodeEvent('events', shared) : null
    const views = new Map<string, string>()
    const view = (pid: string) => {
      const frame = views.get(pid) ?? encodeEvent('state', toPublicState(state, pid))
      views.set(pid, frame)
      return frame
    }
    for (const [ws, seat] of this.openSeats()) this.deliver(ws, seat, state, events, sharedFrame, view)
  }

  private deliver(ws: WebSocket, seat: Seat, state: RoomState, events: DomainEvent[], sharedFrame: string | null, view: (pid: string) => string): void {
    // Bị kick, bị từ chối hoặc tự rời: báo cho mọi tab của người đó rồi cắt kết nối.
    const own = events.find(e => (e.type === 'kicked' || e.type === 'left' || e.type === 'rejected') && e.pid === seat.pid)
    if (own) {
      this.send(ws, encodeEvent(own.type, own.type === 'kicked' ? { banned: own.banned } : undefined))
      ws.close(CLOSE_FINAL, own.type)
      return
    }
    if (state.participants[seat.pid]) {
      this.send(ws, view(seat.pid))
      if (sharedFrame) this.send(ws, sharedFrame)
      if (state.hostId !== seat.pid) return
      for (const e of events)
        if (e.type === 'approvalRequested') this.send(ws, encodeEvent('approval:request', { pid: e.pid, name: e.name, avatar: state.pending[e.pid]?.avatar ?? null }))
    } else if (state.pending[seat.pid] && !seat.pendingNotified) {
      ws.serializeAttachment({ ...seat, pendingNotified: true } satisfies Seat)
      this.send(ws, encodeEvent('approval:pending'))
    }
  }
}
