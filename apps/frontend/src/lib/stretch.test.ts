import { stretchPassword } from './stretch'

test('fixed output for a fixed input: changing it would lock existing accounts out', async () => {
  expect(await stretchPassword(' Ann@X.io ', 'password1')).toBe('Ds/aKtGY9AVY2C6008l+kSh0gH6G6pDLr0Z0Tdmh3hU=')
})

test('same password, different account → different value', async () => {
  expect(await stretchPassword('bob@x.io', 'password1')).not.toBe(await stretchPassword('ann@x.io', 'password1'))
})
