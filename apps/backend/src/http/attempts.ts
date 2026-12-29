export interface AttemptRule { max: number; windowMs: number }
export const LOGIN_RULE: AttemptRule = { max: 5, windowMs: 15 * 60_000 }
export const JOIN_RULE: AttemptRule = { max: 5, windowMs: 10 * 60_000 }

/**
 * Giữ chỗ một lần thử trước khi so mật khẩu; false = đã hết lượt trong cửa sổ trượt.
 * Đếm và ghi trong cùng một câu lệnh nên các request song song không vượt được giới hạn.
 */
export async function takeAttempt(db: D1Database, key: string, rule: AttemptRule): Promise<boolean> {
  const now = Date.now()
  const [, taken] = await db.batch([
    db.prepare('DELETE FROM attempts WHERE at <= ?').bind(now - Math.max(LOGIN_RULE.windowMs, JOIN_RULE.windowMs)),
    db.prepare('INSERT INTO attempts (key, at) SELECT ?1, ?2 WHERE (SELECT count(*) FROM attempts WHERE key = ?1 AND at > ?3) < ?4')
      .bind(key, now, now - rule.windowMs, rule.max),
  ])
  return taken!.meta.changes > 0
}

/** Mật khẩu đúng: xoá các lần thử của key. */
export async function clearAttempts(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run()
}
