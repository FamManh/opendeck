import { RoomConnection } from './socket'

class FakeWs {
  static all: FakeWs[] = []
  sent: string[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number }) => void
  closed = false
  constructor() { FakeWs.all.push(this) }
  send(f: string) { this.sent.push(f) }
  close() { this.closed = true }
  push(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }) }
}
const last = () => FakeWs.all.at(-1)!

function connect() {
  const c = new RoomConnection(() => new FakeWs() as unknown as WebSocket)
  const log: string[] = []
  for (const e of ['connect', 'disconnect', 'connect_error']) c.on(e, (x?: unknown) => log.push(typeof x === 'string' ? `${e}:${x}` : e))
  return { c, log }
}

beforeEach(() => { vi.useFakeTimers(); FakeWs.all = [] })
afterEach(() => { vi.useRealTimers() })

test('queues frames until open and routes acks by id', () => {
  const { c } = connect()
  const acks: unknown[] = []
  c.emit('cmd', { type: 'reveal' }, a => acks.push(a))
  expect(last().sent).toEqual([])
  last().onopen!()
  expect(JSON.parse(last().sent[0]!)).toEqual({ id: 1, event: 'cmd', data: { type: 'reveal' } })
  last().push({ ack: 1, data: { ok: true } })
  expect(acks).toEqual([{ ok: true }])
})

test('a dropped connection is retried; a final close is not', () => {
  const { log } = connect()
  last().onopen!()
  last().onclose!({ code: 1006 })
  vi.advanceTimersByTime(1500)
  expect(FakeWs.all).toHaveLength(2)
  last().onopen!()
  last().onclose!({ code: 4000 })
  vi.advanceTimersByTime(60_000)
  expect(FakeWs.all).toHaveLength(2)
  expect(log).toEqual(['connect', 'disconnect:transport close', 'connect', 'disconnect:io server disconnect'])
})

test('hangs up by itself after a final event', () => {
  const { c, log } = connect()
  const kicked = vi.fn()
  c.on('kicked', kicked)
  last().onopen!()
  last().push({ event: 'kicked', data: { banned: true } })
  expect(kicked).toHaveBeenCalledWith({ banned: true })
  expect(last().closed).toBe(true)
  vi.advanceTimersByTime(60_000)
  expect(FakeWs.all).toHaveLength(1)
  expect(log.at(-1)).toBe('disconnect:io server disconnect')
})

test('failed handshakes keep retrying with a capped delay', () => {
  const { log } = connect()
  for (let i = 0; i < 5; i++) { last().onclose!({ code: 1006 }); vi.advanceTimersByTime(7500) }
  expect(FakeWs.all).toHaveLength(6)
  expect(new Set(log)).toEqual(new Set(['connect_error']))
})

test('a silent connection is dropped after an unanswered ping', () => {
  const { log } = connect()
  last().onopen!()
  vi.advanceTimersByTime(25_000)
  expect(last().sent).toEqual(['ping'])
  last().onmessage!({ data: 'pong' })
  vi.advanceTimersByTime(25_000)
  expect(log).toEqual(['connect'])
  vi.advanceTimersByTime(25_000)
  expect(log).toEqual(['connect', 'disconnect:ping timeout'])
})
