const ITERATIONS = 600_000

/**
 * The slow half of password hashing, done here because the server only gets 10 ms of CPU per request.
 * The result replaces the password on the wire; the server salts and hashes it again.
 * Changing anything here locks every existing account out.
 */
export async function stretchPassword(email: string, password: string): Promise<string> {
  const utf8 = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits'])
  const salt = utf8.encode(`opendeck|${email.trim().toLowerCase()}`)
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256)
  return btoa(String.fromCharCode(...new Uint8Array(bits)))
}
