export const HOST = 'openrouter.ai'
// The vault key Möbius's model relay sends to OpenRouter. It must match
// `model_provider.secret_name` in mobius.json.
export const VAULT_KEY = 'openrouter'

// Asks OpenRouter through the vault, which adds the key named `key`. Null when the
// vault says this app may not. It marks its other failures the same way (OpenRouter
// can't be reached, a locked key): those throw its reason, like any failed request,
// with its `status`. Below 500 it refused before anything was sent.
export async function borrow(key, path, token, { headers, ...options } = {}) {
  const res = await fetch(`/api/keys/use/${key}/${HOST}${path}`, { headers: { Authorization: `Bearer ${token}`, ...headers }, ...options })
  if (!res.headers.get('X-Vault-Denied')) return res
  if (res.status === 403 || res.status === 404) return null
  const { reason } = await res.json().catch(() => ({}))
  const message = res.status === 423 ? 'Your key is locked. Unlock it in Settings › Keys' : reason?.replace(/\.$/, '') || `Möbius answered ${res.status}`
  throw Object.assign(new Error(message), { status: res.status })
}

// Why a key can't be used: `needed` (none, or not allowed) and `rejected` (one
// OpenRouter won't take here) need the owner.
export class Refused extends Error { constructor(state) { super(state); this.state = state } }

// OpenRouter answered, and said no.
export class ApiError extends Error {
  constructor(status, reason) { super(reason ? `OpenRouter says: ${reason.replace(/\.$/, '')}` : `OpenRouter answered ${status}`); this.status = status }
}

// One JSON request to OpenRouter with the key named `key`.
export async function callApi(key, path, token, { method = 'GET', body } = {}) {
  const res = await borrow(key, path, token, {
    method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!res) throw new Refused('needed')
  if (res.status === 401) throw new Refused('rejected')
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error?.message)
  return res.json()
}
