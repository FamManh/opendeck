import { z } from 'zod'
import { PRESET_SCALES, SPECIAL_IDS, TIMER_MAX_SEC, type SpecialId } from '../domain'

const name = z.string().trim().min(1).max(40)
const avatar = z.string().trim().min(1).max(32)
const email = z.string().trim().toLowerCase().max(254).pipe(z.email())
const newPassword = z.string().min(8).max(200)
const roomPassword = z.string().min(1).max(128)

export const Register = z.strictObject({ email, password: newPassword, displayName: name, avatar: avatar.nullish() })
export const Login = z.strictObject({ email, password: z.string().max(200) })
export const UpdateMe = z.strictObject({ displayName: name.nullish(), avatar: avatar.nullish() })
export const Forgot = z.strictObject({ email })
export const Reset = z.strictObject({ token: z.string().min(1).max(200), password: newPassword })

export const CreateGuest = z.strictObject({ name, avatar })
export const UpdateGuest = z.strictObject({ name: name.nullish(), avatar: avatar.nullish() })

export const CreateRoom = z.strictObject({
  name: z.string().trim().min(1).max(80),
  scaleId: z.enum(Object.keys(PRESET_SCALES) as (keyof typeof PRESET_SCALES)[]).nullish(),
  customScale: z.strictObject({ name, labels: z.array(z.string().max(16)).max(30) }).nullish(),
  enabledSpecials: z.array(z.enum(SPECIAL_IDS as SpecialId[])).nullish(),
  password: roomPassword.nullish(),
  requireApproval: z.boolean().nullish(),
  revealRule: z.strictObject({ onAllVoted: z.boolean(), timerSec: z.int().min(1).max(TIMER_MAX_SEC).nullable() }).nullish(),
})
export type CreateRoomInput = z.infer<typeof CreateRoom>
/** password: chuỗi = đặt mới, null = gỡ, bỏ qua = giữ nguyên. */
export const UpdateRoom = z.strictObject({ password: roomPassword.nullish(), locked: z.boolean().nullish(), requireApproval: z.boolean().nullish() })
export const JoinRoom = z.strictObject({ password: z.string().max(128).nullish() })
