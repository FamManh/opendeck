/**
 * Off while the backend has no way to send mail (see `send_email` in apps/backend/wrangler.jsonc).
 * Before turning it on, the reset page must send a stretched password like Login and Register do; that needs
 * the account's email, which the reset link does not carry yet.
 */
export const PASSWORD_RESET_ENABLED: boolean = false
