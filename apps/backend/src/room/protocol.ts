// Khung JSON trên WebSocket phòng, dùng chung với client (apps/frontend/src/realtime/socket.ts).
//   client → server: { id, event, data }      server → client: { ack: id, data } hoặc { event, data }
// "ping"/"pong" là chuỗi trần để runtime tự trả lời mà không đánh thức object đang ngủ.
export const PING = 'ping'
export const PONG = 'pong'
export const PING_INTERVAL_MS = 25_000
/** Server chủ động kết thúc (bị kick, rời phòng, không được vào): client không kết nối lại. */
export const CLOSE_FINAL = 4000
/** Không thấy ping quá lâu: client còn sống thì kết nối lại. */
export const CLOSE_STALE = 4001

/**
 * Sau các sự kiện này kết nối coi như đã xong. Client tự đóng ngay, vì frame đóng của socket
 * hibernation có thể tới trễ nhiều giây.
 */
export const FINAL_EVENTS: ReadonlySet<string> = new Set(['kicked', 'left', 'rejected', 'conn:error'])

export interface ClientFrame { id: number; event: string; data: unknown }
export type ServerFrame = { ack: number; data: unknown } | { event: string; data: unknown }

export const encodeEvent = (event: string, data?: unknown): string => JSON.stringify({ event, data })
export const encodeAck = (id: number, data: unknown): string => JSON.stringify({ ack: id, data })
