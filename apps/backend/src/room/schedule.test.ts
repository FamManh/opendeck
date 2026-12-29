import { applyCommand, HOST_OFFLINE_MS, type Command } from '../domain'
import { T0, guest, room, run } from '../domain/room/testing'
import { nextTickAt } from './schedule'

const voting: Command[] = [
  { type: 'join', participant: guest('a') },
  { type: 'addItems', pid: 'H', items: [{ title: 'S' }] },
  { type: 'startRound', pid: 'H', itemId: 'i1', timerSec: 90 },
]

test('nothing to wait for in an idle room', () => {
  expect(nextTickAt(room())).toBeNull()
})

test('wakes at the round deadline, and that tick reveals', () => {
  const s = run(room(), voting).state
  const at = nextTickAt(s)!
  expect(at).toBe(T0 + 90_000)
  const after = applyCommand(s, { type: 'tick' }, at).state
  expect(after.current?.status).toBe('revealed')
  expect(nextTickAt(after)).toBeNull()
})

test('wakes when the host has been away too long, and that tick hands over', () => {
  const s = run(room(), [{ type: 'join', participant: guest('a') }, { type: 'disconnect', pid: 'H' }]).state
  const at = nextTickAt(s)!
  expect(at).toBe(T0 + HOST_OFFLINE_MS + 1)
  const after = applyCommand(s, { type: 'tick' }, at).state
  expect(after.hostId).toBeNull()
  expect(nextTickAt(after)).toBeNull()
})

test('the earlier of two reasons wins; an empty room sleeps', () => {
  const s = run(room(), [...voting, { type: 'disconnect', pid: 'H' }]).state
  expect(nextTickAt(s)).toBe(T0 + HOST_OFFLINE_MS + 1)
  expect(nextTickAt(run(s, [{ type: 'disconnect', pid: 'a' }]).state)).toBeNull()
})
