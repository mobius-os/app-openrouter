import { useMemo } from 'react'
import { AskLine, KeySetup, useVaultRead } from './KeySetup.jsx'
import { ApiError, callApi, HOST, Refused } from './vault.js'

// Everything that changes the OpenRouter account, for the Rules page. It uses its
// own vault key, a management key that can write, so the read-only one behind
// Activity stays read-only. OpenRouter never lets a management key run models.
const KEY = 'openrouter-manage'
const site = (methods, paths) => ({ host: HOST, methods, paths })
const SCOPE_SITE = site(['GET'], ['/api/v1/workspaces'])
export const MANAGE_REQUEST = {
  key: KEY,
  reason: 'Lets you set spending limits, for the key Möbius uses and its workspace, and choose privacy and model rules. Nothing changes until you press a button for it.',
  sites: [
    site(['GET'], ['/api/v1/keys']),
    site(['PATCH'], ['/api/v1/keys/*']),
    SCOPE_SITE,
    site(['GET'], ['/api/v1/workspaces/*']),
    site(['PUT', 'DELETE'], ['/api/v1/workspaces/*/budgets/*']),
    site(['GET', 'PATCH'], ['/api/v1/guardrails/*']),
  ],
  inject: { type: 'header', name: 'Authorization', prefix: 'Bearer ' },
}

// For a key allowed before the app checked its scope. It names the site only: see
// `readRequest` in index.jsx.
const SCOPE_REQUEST = { key: KEY, reason: 'Checks whether your management key covers your whole OpenRouter account or one workspace. Read-only; nothing changes.', sites: [SCOPE_SITE] }

const call = (token, path, options) => callApi(KEY, `/api/v1${path}`, token, options)

// A change, with OpenRouter's refusal explained. `unsure` marks one that may have
// gone through all the same: no answer came back. A `Refused` key or a status below
// 500, OpenRouter's or the vault's, means it did not.
async function change(token, path, options) {
  try { return await call(token, path, options) } catch (e) {
    if (e instanceof ApiError && e.status === 403) e.message += '. This management key may be read-only or limited to one workspace; OpenRouter fixes that when a key is made, so you\'d need a new one'
    else if (!(e instanceof Refused || e.status < 500)) e.unsure = true
    throw e
  }
}

// ---- The key Möbius uses ----

const PAGE = 100

// The workspace's key that `account` describes, or null. OpenRouter tells a key its
// label but not the id a change needs, so this looks it up. One that can't be told
// apart from another is not guessed.
async function findKey(token, { label, workspace_id: workspace }) {
  const rows = new Map()
  for (let offset = 0; ; offset += PAGE) {
    const query = new URLSearchParams({ include_disabled: true, offset, workspace_id: workspace })
    const { data } = await call(token, `/keys?${query}`)
    for (const row of data) if (row.label === label) rows.set(row.hash, row)
    if (data.length < PAGE) return rows.size === 1 ? [...rows.values()][0] : null
  }
}

export const updateKey = async (token, hash, fields) => (await change(token, `/keys/${hash}`, { method: 'PATCH', body: fields })).data

// ---- Rules and workspace limits ----

export const INTERVALS = ['daily', 'weekly', 'monthly', 'lifetime']

// The limit of the key Möbius uses, the workspace's own rules (its default guardrail,
// which applies to every key in it) and its budgets. Each can fail alone, for a
// management key allowed only some of them. `account` has to name the workspace: in a
// guessed one, a change would cover other keys and not the one Möbius uses.
export async function readRules(token, account) {
  const ref = account.workspace_id
  const part = (read) => read.catch((e) => { if (e instanceof ApiError) return { error: e.message }; throw e })
  const guardrail = async () => {
    const { data: { name, default_guardrail_id: id } } = await call(token, `/workspaces/${ref}`)
    // A workspace whose default was never changed may have none stored yet; the first change makes it.
    const values = await readGuardrail(token, id).catch((e) => { if (e.status === 404) return {}; throw e })
    return { name, id, values }
  }
  const [key, rules, budgets] = await Promise.all([
    part(findKey(token, account)),
    part(guardrail()),
    part(call(token, `/workspaces/${ref}/budgets`).then(({ data }) => ({
      limits: Object.fromEntries(data.map((row) => [row.reset_interval || 'lifetime', row.limit_usd])),
    }))),
  ])
  return { key, rules, budgets }
}

export const readGuardrail = async (token, id) => (await call(token, `/guardrails/${id}`)).data
export const updateGuardrail = async (token, id, fields) => (await change(token, `/guardrails/${id}`, { method: 'PATCH', body: fields })).data
export const setBudget = (token, workspace, interval, limit_usd) => change(token, `/workspaces/${workspace}/budgets/${interval}`,
  limit_usd == null ? { method: 'DELETE' } : { method: 'PUT', body: { limit_usd } })

// ---- What the key can reach ----

// OpenRouter names no key's scope. Only a key for the whole account may list
// workspaces, and its refusal of a key for one says so. Any other refusal is a
// Custom key without that grant, whose scope stays unknown. Nor can this tell a
// read-only key: OpenRouter has no check for that which is sure to change nothing.
// Resolves to account | workspace | unknown.
const readScope = (token) => call(token, '/workspaces?limit=1').then(() => 'account', (e) => {
  if (!(e instanceof ApiError) || e.status !== 403) throw e
  return /scoped to a workspace/i.test(e.message) ? 'workspace' : 'unknown'
})
const SCOPES = {
  account: 'Your management key covers your whole account.',
  workspace: 'Your management key covers only this workspace.',
  unknown: 'OpenRouter won\'t say what your management key covers. It\'s probably a Custom key.',
}

// The scope of the management key, read each time the page `loaded` with it: it may be a new key.
export function useScope(token, loaded, askVault) {
  const read = useMemo(() => loaded ? () => readScope(token) : null, [token, loaded])
  const askKey = useMemo(() => () => askVault(SCOPE_REQUEST), [askVault])
  return useVaultRead(read, askKey)
}
export const ScopeLine = ({ scope }) => (
  <div className="or-spend-row or-scope" role="status">
    {scope.state === 'ok' ? <span>{SCOPES[scope.data]}</span>
      : <AskLine read={scope} name={KEY} what="what your management key covers" offer="See what your management key covers." button="Check key scope" />}
  </div>
)

// ---- Amounts and the key itself ----

// Dollars as typed, or NaN. A comma may be the decimal mark; "1,000" could mean one
// or a thousand, so it is not accepted.
export function parseAmount(text) {
  const typed = text.replace(/[\s$]/g, '')
  if (!/^(\d+([.,]\d+)?|[.,]\d+)$/.test(typed) || /,\d{3}$/.test(typed)) return NaN
  const n = Number(typed.replace(',', '.'))
  return n > 0 && n < 1_000_000 ? n : NaN
}
export const AMOUNT_HELP = 'Enter dollars above 0, like 20 or 7.50'

export const ManageSetup = (props) => (
  <KeySetup {...props} name={KEY} what="management key"
    why="Setting limits and changing rules takes an OpenRouter management key that can make changes. It's separate from the key that runs your models and from the read-only one for Activity."
    make={<>with <strong>Read/write</strong> access and an expiry date. Anyone who has this key can create keys and spend your credits.</>}
    rejected="It may have expired, or it isn't a management key." />
)

export const MANAGE_CSS = `
  .or-page-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .or-page-row .or-btn { flex: none; }
  .or-list { margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: 12px; background: var(--or-panel); overflow: hidden; }
  .or-list > li + li { border-top: 1px solid var(--or-hair); }
  .or-line { display: flex; align-items: center; justify-content: space-between; gap: 6px 16px; min-height: 56px; padding: 10px 14px; }
  .or-line-main { flex: 1 1 0; min-width: 0; }
  .or-line-title { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 8px; font-size: 14px; font-weight: 500; line-height: 20px; overflow-wrap: anywhere; }
  .or-line-sub { color: var(--muted); font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
  .or-line-side { flex: none; max-width: 50%; text-align: right; color: var(--muted); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
  .or-line-go { flex: none; margin: 0 -4px 0 -8px; color: var(--muted); }
  .or-line-side strong { color: var(--text); font-weight: 500; font-size: 14px; }
  .or-line-side .or-spend-bar { width: 120px; margin: 5px 0 1px auto; }
  .or-line .or-track { width: 36px; height: 20px; }
  .or-line .or-track::before { width: 16px; height: 16px; }
  .or-toggle { flex: none; display: grid; place-items: center; width: 44px; height: 44px; margin: -6px -4px -6px 0; padding: 0; border: 0; border-radius: 10px; background: none; cursor: pointer; }
  .or-toggle[aria-checked="true"] .or-track { background: var(--strong-fill, var(--text)); }
  .or-toggle[aria-checked="true"] .or-track::before { transform: translateX(16px); background: var(--strong-fg, var(--bg)); }
  .or-toggle:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -4px; }
  .or-toggle:disabled { opacity: .5; cursor: default; }
  .or-group { display: grid; gap: 8px; margin-top: 8px; }
  .or-group > h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.01em; }
  .or-group > p { margin: -4px 0 2px; color: var(--muted); font-size: 13px; line-height: 1.5; }
  .or-note.is-warn { color: var(--text); }
  .or-note.is-warn svg { color: var(--warning); }
  .or-form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .or-form-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: grid; gap: 14px; align-content: start; padding: 16px 18px; }
  .or-field { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
  .or-field input, .or-field select { width: 100%; min-height: 44px; padding: 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); font: 400 16px var(--font); outline: none; }
  .or-field input:focus, .or-field select:focus-visible { border-color: var(--or-ring); }
  .or-field .or-select { display: grid; }
  .or-form-foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 10px 18px max(10px, var(--mobius-safe-bottom, 0px)); border-top: 1px solid var(--border); }
  .or-form-foot .is-start { margin-right: auto; }
  .or-form-foot .or-note { flex: 1 1 100%; }
  .or-options { display: grid; }
  .or-options .or-check { min-height: 40px; }
  .or-options .or-check-label small { display: block; color: var(--muted); font-size: 12px; line-height: 15px; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 560px) { .or-line-side { max-width: 46%; } .or-line-side .or-spend-bar { width: 88px; }
    .or-seg button svg { display: none; } .or-seg button { flex: 1 1 auto; padding: 0 4px; } }
`
