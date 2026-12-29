import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createTestHarness } from 'wrangler'

/** Bundle đã build (`pnpm build`) chạy trên workerd với wrangler.jsonc thật; D1 và Durable Object riêng cho mỗi lần gọi. */
export async function createTestApp({ mail = false } = {}) {
  let configPath = new URL('../../wrangler.jsonc', import.meta.url)
  if (mail) {
    // Bật mail đúng như hướng dẫn trong wrangler.jsonc: bỏ comment dòng send_email.
    const text = readFileSync(configPath, 'utf8').replace('// "send_email"', '"send_email"')
    configPath = new URL(`../../.wrangler-mail-${process.pid}.jsonc`, import.meta.url)
    writeFileSync(configPath, text)
  }
  const server = createTestHarness({
    workers: [{
      configPath,
      prebuiltWorkerDir: new URL('../../dist', import.meta.url),
      // `secrets` thắng cả .env trên máy dev, nên test không phụ thuộc vào file đó.
      secrets: { COOKIE_SECRET: 'test-secret', APP_URL: 'http://app.test', MAIL_FROM: 'no-reply@app.test' },
    }],
  })
  const { url } = await server.listen()
  const worker = server.getWorker()
  await worker.applyD1Migrations('DB')
  const { DB } = await worker.getEnv()
  return {
    server, url: url.origin,
    db: <T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]> =>
      DB.prepare(sql).bind(...args).all().then((r: { results: T[] }) => r.results),
    roomDb: (slug: string) => worker.getDurableObjectStorage('RoomObject', { name: slug }),
    /** Xoá object khỏi bộ nhớ: 'hibernate' giữ socket (như khi ngủ), 'close' cắt socket (như khi sập). */
    evict: (slug: string, webSockets: 'hibernate' | 'close') => worker.evictDurableObject('RoomObject', { name: slug, webSockets }),
    /** Tua đồng hồ của các luật tính giờ trong D1 bằng cách lùi mọi mốc đã ghi. */
    async advance(ms: number) {
      await DB.batch([
        DB.prepare('UPDATE auth_sessions SET expiresAt = expiresAt - ?').bind(ms),
        DB.prepare('UPDATE password_resets SET expiresAt = expiresAt - ?').bind(ms),
        DB.prepare('UPDATE attempts SET at = at - ?').bind(ms),
      ])
    },
    async close() {
      await server.close()
      if (mail) rmSync(configPath)
    },
  }
}
export type TestApp = Awaited<ReturnType<typeof createTestApp>>
