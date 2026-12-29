import { CLOSE_FINAL, FINAL_EVENTS, PING, PING_INTERVAL_MS, PONG, type ClientFrame, type ServerFrame } from '../../../backend/src/room/protocol'

/** The slice of the room connection the store relies on (lets tests inject a fake). */
export interface RoomSocket {
  on(event: string, handler: (...args: any[]) => void): unknown
  emit(event: string, ...args: any[]): unknown
  disconnect(): unknown
}

export type SocketFactory = (slug: string) => RoomSocket

const RETRY_MIN_MS = 1000
const RETRY_MAX_MS = 5000

/**
 * JSON-over-WebSocket client for a room. Local events: `connect`, `disconnect` (reason) and `connect_error`;
 * everything else comes from the server. Reconnects by itself unless the server closed for good.
 * Frames emitted while offline are queued and sent once the connection is back.
 */
export class RoomConnection implements RoomSocket {
  connected = false
  private ws: WebSocket | null = null
  private readonly handlers = new Map<string, Set<(...args: any[]) => void>>()
  private readonly acks = new Map<number, (ack: any) => void>()
  private queue: string[] = []
  private seq = 0
  private retries = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined

  constructor(private readonly open: () => WebSocket, private readonly reconnect = true) {
    this.start()
  }

  on(event: string, handler: (...args: any[]) => void): this {
    const set = this.handlers.get(event) ?? new Set()
    this.handlers.set(event, set.add(handler))
    return this
  }

  emit(event: string, data?: unknown, ack?: (reply: any) => void): void {
    const id = ++this.seq
    if (ack) this.acks.set(id, ack)
    const frame = JSON.stringify({ id, event, data } satisfies ClientFrame)
    if (this.connected) this.ws!.send(frame)
    else this.queue.push(frame)
  }

  disconnect(): void {
    clearTimeout(this.retryTimer)
    const ws = this.ws
    if (!ws) return
    this.drop('io client disconnect')
    ws.close(1000)
  }

  private start(): void {
    const ws = this.open()
    this.ws = ws
    let heard = true
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.connected = true
      this.retries = 0
      this.queue.splice(0).forEach(f => ws.send(f))
      this.pingTimer = setInterval(() => {
        // Nothing at all since the last ping: the network is gone even if the browser has not noticed.
        if (!heard) { this.lost(ws, 'ping timeout'); ws.close(); return }
        heard = false
        ws.send(PING)
      }, PING_INTERVAL_MS)
      this.fire('connect')
    }
    ws.onmessage = e => {
      heard = true
      if (this.ws !== ws || e.data === PONG) return
      const frame = JSON.parse(e.data as string) as ServerFrame
      if ('event' in frame) {
        this.fire(frame.event, frame.data)
        if (FINAL_EVENTS.has(frame.event)) { this.lost(ws, 'io server disconnect'); ws.close() }
        return
      }
      const ack = this.acks.get(frame.ack)
      this.acks.delete(frame.ack)
      ack?.(frame.data)
    }
    ws.onclose = e => this.lost(ws, e.code === CLOSE_FINAL ? 'io server disconnect' : 'transport close')
  }

  private lost(ws: WebSocket, reason: string): void {
    if (this.ws !== ws) return
    const wasConnected = this.connected
    this.drop(wasConnected ? reason : null)
    if (!wasConnected) this.fire('connect_error', new Error('websocket error'))
    if (!this.reconnect || reason === 'io server disconnect') return
    const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** this.retries++) * (0.5 + Math.random())
    this.retryTimer = setTimeout(() => this.start(), delay)
  }

  private drop(reason: string | null): void {
    this.ws = null
    this.connected = false
    this.acks.clear()
    clearInterval(this.pingTimer)
    if (reason !== null) this.fire('disconnect', reason)
  }

  private fire(event: string, ...args: unknown[]): void {
    this.handlers.get(event)?.forEach(h => h(...args))
  }
}

export const roomSocketUrl = (origin: string, slug: string): string =>
  `${origin.replace(/^http/, 'ws')}/api/rooms/${encodeURIComponent(slug)}/ws`

// Cookies carry the identity and room ticket.
export const createRoomSocket: SocketFactory = slug => new RoomConnection(() => new WebSocket(roomSocketUrl(location.origin, slug)))
