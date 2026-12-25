export const HOST = 'openrouter.ai'

// Asks OpenRouter through the vault, which adds the key named `key`. Null when the
// vault says this app may not. It marks its other failures the same way (OpenRouter
// can't be reached, a locked key): those throw its reason, like any failed request.
export async function borrow(key, path, token, { headers, ...options } = {}) {
  const res = await fetch(`/api/keys/use/${key}/${HOST}${path}`, { headers: { Authorization: `Bearer ${token}`, ...headers }, ...options })
  if (!res.headers.get('X-Vault-Denied')) return res
  if (res.status === 403 || res.status === 404) return null
  if (res.status === 423) throw new Error('Your key is locked. Unlock it in Settings › Keys')
  const { reason } = await res.json().catch(() => ({}))
  throw new Error(reason?.replace(/\.$/, '') || `Möbius answered ${res.status}`)
}
