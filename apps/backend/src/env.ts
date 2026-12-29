import type { RoomObject } from './room/room-object'

export interface Env {
  DB: D1Database
  ROOMS: DurableObjectNamespace<RoomObject>
  /** Không có binding này thì tính năng quên mật khẩu tắt. */
  EMAIL?: SendEmail
  /** Khoá ký cookie `gid` và `rj_<slug>`. */
  COOKIE_SECRET: string
  MAIL_FROM?: string
  /** Chỉ cần khi frontend chạy ở origin khác Worker (Vite dev). */
  APP_URL?: string
}
