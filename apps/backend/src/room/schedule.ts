import { HOST_OFFLINE_MS, type RoomState } from '../domain'

/**
 * Mốc sớm nhất mà lệnh `tick` có việc để làm (hết giờ vote, host vắng quá lâu); null = không có gì để chờ.
 * Phòng không còn ai online thì đứng yên, như bản cũ: có người vào lại mới xử lý.
 */
export function nextTickAt(s: RoomState): number | null {
  if (!Object.values(s.participants).some(p => p.online)) return null
  const due: number[] = []
  if (s.current?.status === 'voting' && s.current.deadline !== null) due.push(s.current.deadline)
  if (s.hostId !== null) {
    const host = s.participants[s.hostId]
    if (!host) due.push(0)
    else if (!host.online && host.offlineSince !== null) due.push(host.offlineSince + HOST_OFFLINE_MS + 1)
  }
  return due.length > 0 ? Math.min(...due) : null
}
