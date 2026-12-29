import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { z } from 'zod'
import type { Ctx } from './identity'

/** Lỗi HTTP với thân `{ code }`; frontend dịch thông báo theo `code`. */
export function httpError(status: ContentfulStatusCode, code: string): HTTPException {
  return new HTTPException(status, { res: Response.json({ code }, { status }) })
}

export async function readBody<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) throw httpError(400, 'INVALID_INPUT')
  return parsed.data
}

export const clientIp = (c: Ctx): string => c.req.header('cf-connecting-ip') ?? ''
