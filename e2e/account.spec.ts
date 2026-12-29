import { expect, test } from '@playwright/test'

test('register, come back and log in through the forms; password reset is hidden', async ({ page, context }) => {
  await context.addInitScript(() => localStorage.setItem('opendeck.lang', 'en'))
  const email = `form-${Date.now()}@example.com`
  const sent: string[] = []
  page.on('request', r => { if (r.url().includes('/api/auth/')) sent.push(r.postData() ?? '') })

  await page.goto('/register')
  await page.locator('#displayName').fill('Form')
  await page.locator('#email').fill(email)
  await page.locator('#password').fill('correct-horse-9')
  await page.locator('form button[type=submit]').click()
  await page.waitForURL('/')

  await context.clearCookies()
  await page.goto('/login')
  await expect(page.locator('a[href="/forgot"]')).toHaveCount(0)
  await page.locator('#email').fill(email.toUpperCase())
  await page.locator('#password').fill('wrong-horse-9')
  await page.locator('form button[type=submit]').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.locator('#password').fill('correct-horse-9')
  await page.locator('form button[type=submit]').click()
  await page.waitForURL('/')
  expect((await context.request.get('/api/me')).ok()).toBe(true)

  expect(sent).toHaveLength(3)
  expect(sent.join()).not.toContain('horse')
})
