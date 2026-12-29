import { timingSafeEqual } from 'node:crypto'

// Workers Free chỉ cho 10 ms CPU mỗi request (scrypt nhẹ nhất cũng tốn 17–29 ms trên bản thật), nên lớp này cố ý nhẹ.
// Với tài khoản, phần chống dò nằm ở trình duyệt: `password` nhận được đã qua PBKDF2 600.000 vòng
// (apps/frontend/src/lib/stretch.ts). Mật khẩu phòng thì chỉ có lớp này.
// Số vòng lưu kèm từng hash, nên tăng lên sau này không làm hỏng mật khẩu cũ.
const ITERATIONS = 10_000

async function derive(plain: string, salt: Uint8Array, iterations: number): Promise<Buffer> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(plain), 'PBKDF2', false, ['deriveBits'])
  return Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}

export async function hashPassword(plain: string): Promise<string> {
  const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16)))
  const key = await derive(plain, salt, ITERATIONS)
  return `$pbkdf2-sha256$i=${ITERATIONS}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  const m = /^\$pbkdf2-sha256\$i=(\d+)\$([^$]+)\$([^$]+)$/.exec(hash)
  if (!m) return false
  const expected = Buffer.from(m[3]!, 'base64')
  const key = await derive(plain, Buffer.from(m[2]!, 'base64'), Number(m[1]))
  return key.length === expected.length && timingSafeEqual(key, expected)
}
