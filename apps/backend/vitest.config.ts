import { defineConfig } from 'vitest/config'

// `src`: unit test thuần. `test`: chạy bundle thật trên workerd qua Miniflare (cần `pnpm build` trước).
export default defineConfig({
  test: { globals: true, include: ['**/*.test.ts'], testTimeout: 20_000, hookTimeout: 20_000 },
})
