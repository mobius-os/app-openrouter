import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRotateCw, ArrowUpRight, BarChart, Brain, Clock, Cube, Home, Key, ShieldCheck, TrophyTop, Warning, X } from '@openai/apps-sdk-ui/components/Icon'
import { entryFromCatalog, MAX_MODELS, ModelsPage, MODELS_CSS, newestModels, refreshEfforts, usable, useRetention, useStats } from './Models.jsx'
import { RankingsPage, RANKINGS_CSS, RANKING_PATHS } from './Rankings.jsx'
import { ACTIVITY_REQUEST, ActivityPage, Credits, DASHBOARD_CSS } from './Dashboard.jsx'
import { HeldRequests, KeySpot } from './KeySetup.jsx'
import { MANAGE_CSS, MANAGE_REQUEST } from './manage.jsx'
import { RulesPage } from './Rules.jsx'
import { signal, useErrorSignal } from './signal.js'
import { borrow, HOST, VAULT_KEY as KEY } from './vault.js'
import manifest from './mobius.json'

const KEY_REQUEST = {
  key: KEY,
  reason: 'Sends your Möbius chats to the OpenRouter models you pick, and shows this key\'s spending, model prices and OpenRouter\'s public rankings.',
  sites: [
    // What the model relay calls: without it the models stay unavailable.
    { host: HOST, methods: ['POST'], paths: ['/api/v1/responses'] },
    // What this screen reads: the key's spending and live model prices.
    { host: HOST, methods: ['GET'], paths: ['/api/v1/key', '/api/v1/models'] },
    // The Rankings page: OpenRouter's public usage rankings (its Data API).
    { host: HOST, methods: ['GET'], paths: RANKING_PATHS },
  ],
  inject: { type: 'header', name: 'Authorization', prefix: 'Bearer ' },
}
// A page that needs one more read asks for just that read, so allowing it
// never widens what the key may do elsewhere (the vault asks the owner only
// for the sites the app doesn't have yet). Inference stays in KEY_REQUEST.
// These pages only show once the key is connected, so the ask names sites
// only: the vault stores a request for more sites without the sending recipe,
// and an ask that repeats the recipe while it waits is refused (409).
const readRequest = (reason, paths) => ({ key: KEY, reason, sites: [{ host: HOST, methods: ['GET'], paths }] })
const CATALOG_REQUEST = readRequest('Shows OpenRouter\'s model list with live prices. Read-only; nothing is spent.', ['/api/v1/models'])
const RANKINGS_REQUEST = readRequest('Shows OpenRouter\'s public rankings of models and apps. Read-only; nothing is spent.', RANKING_PATHS)

// The file Möbius reads the owner's pick from: `model_provider.chosen_models`
// in mobius.json. Its shape and rules are the manifest's own model list
// (MODEL-PROVIDERS.md, Owner-chosen models); an invalid file is ignored there.
// Without that declaration Möbius offers only the manifest's models, so the
// picker controls stay hidden and the pages only browse.
const CHOSEN_FILE = manifest.model_provider?.chosen_models
const CAN_PICK = Boolean(CHOSEN_FILE)

// One request for the saved pick. A `version` is the file's ETag; a proxy may
// mark it weak (W/), which If-Match never accepts.
const callPick = (appId, auth, init) => fetch(`/api/storage/apps/${appId}/${CHOSEN_FILE}`,
  { cache: 'no-store', signal: AbortSignal.timeout(15_000), headers: auth, ...init })
const putPick = (appId, auth, body, headers) => callPick(appId, auth, { method: 'PUT', headers: { ...auth, ...headers }, body })
const versionOf = (res) => (res.headers.get('ETag') || '').replace(/^W\//, '')
const indexById = (rows) => Object.fromEntries(rows.map((m) => [m.id, m]))
const parsePick = (text) => { try { return JSON.parse(text) } catch { return {} } }

const REFUSED = 'Möbius didn\'t accept the new list, most likely because another provider already offers one of its models'
// The saved pick itself can't be used, so every edit of it would fail the same way.
class UnusablePick extends Error {
  constructor(problem, pick) { super(`${problem}. Start over replaces it with the models in your picker now`); this.pick = pick }
}

// Changes the saved pick on the server, or throws. Nothing waits to sync later.
// `change` gets the pick (null when none is saved) and returns the new one, or
// null to leave it; it runs again on the newer pick when another window saved
// first. A change that replaces saved rows with OpenRouter's data must read the
// catalogue itself (`freshCatalog`), so every try's catalogue is newer than the
// pick it replaces and an old window never undoes a newer one's save.
// This goes to the storage route directly because window.mobius.storage queues a
// failed write and replaces it with the next one to the same file: an unsynced
// pick would be lost unseen. Resolves to what it saved, as which version, and
// the file it replaced; or to null.
async function updatePick(appId, auth, change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = await callPick(appId, auth)
    if (!read.ok && read.status !== 404) throw new Error(`Möbius answered ${read.status}. Try again in a moment`)
    // Nothing is written unless the saved file was read whole, so whatever is
    // replaced can be put back.
    const file = read.ok ? await read.blob().catch(() => { throw new Error('your saved list couldn\'t be read, so nothing was changed. Try again in a moment') }) : null
    // Only a 404 or a saved `null` (see `settle`) means no pick. A damaged file is
    // `{}`: edits refuse it and the starter list never replaces it.
    const pick = file && parsePick(await file.text())
    const next = await change(pick)
    if (!next) return null
    const write = await putPick(appId, auth, JSON.stringify(next),
      { 'Content-Type': 'application/json', ...(file ? { 'If-Match': versionOf(read) } : { 'If-None-Match': '*' }) })
    if (write.ok) return { next, version: versionOf(write), before: file || 'null' }
    if (write.status !== 412) throw new Error(`Möbius answered ${write.status}. Try again in a moment`)
  }
  throw new Error('they keep changing in another window')
}

// The window's pages, in menu order: a side menu on wide windows, and below
// 980px one segmented bar of views under the header.
const PAGES = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'activity', label: 'Activity', Icon: BarChart },
  { id: 'models', label: 'Models', Icon: Cube },
  { id: 'rankings', label: 'Rankings', Icon: TrophyTop },
  { id: 'rules', label: 'Rules', Icon: ShieldCheck },
]
const KEY_NAMES = [KEY, ACTIVITY_REQUEST.key, MANAGE_REQUEST.key]

// The page, and model, last shown here, if Möbius kept it across a reload.
function savedPlace() {
  const { page, model } = window.mobius?.nav?.location || {}
  if (!PAGES.some(({ id }) => id === page)) return { page: 'home', model: null }
  return { page, model: page === 'models' && typeof model === 'string' ? model : null }
}

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })

const CSS = `
  * { box-sizing: border-box; }
  .or-root { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); color: var(--text); font-family: var(--font);
    --or-panel: color-mix(in srgb, var(--surface) 45%, var(--bg)); --or-hair: var(--border-light, var(--border)); --or-ring: var(--focus-edge, var(--accent)); }
  .or-sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
  .or-header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 52px;
    padding: max(8px, env(safe-area-inset-top)) 24px 8px; border-bottom: 1px solid var(--or-hair); }
  .or-brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
  .or-brand-name { font-size: 14.5px; font-weight: 600; letter-spacing: -.01em; white-space: nowrap; }
  .or-logo { width: 22px; height: 22px; flex: none; }
  .or-conn { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); font-size: 13px; white-space: nowrap; }
  .or-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 200px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
    gap: 28px; padding-left: 14px; }
  .or-main { min-width: 0; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 20px 28px 48px 0; container: or-main / inline-size; }
  .or-rail { min-height: 0; overflow-y: auto; display: flex; flex-direction: column; padding: 14px 0 12px; }
  .or-rail-views { display: flex; flex-direction: column; gap: 1px; }
  .or-rail-item { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 34px; padding: 4px 10px;
    border: 0; border-radius: 9px; background: none; color: color-mix(in srgb, var(--text) 78%, var(--bg)); font: 400 14px var(--font);
    text-align: left; cursor: pointer; text-decoration: none; }
  @media (hover: hover) { .or-rail-item:hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-rail-item[aria-current] { background: color-mix(in srgb, var(--surface-2) 70%, transparent); color: var(--text); font-weight: 600; }
  .or-rail-item svg { color: var(--muted); flex: none; }
  .or-rail-item[aria-current] svg { color: var(--text); }
  .or-rail-item:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -2px; }
  .or-rail-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .or-rail-total { flex: none; color: var(--muted); font: 400 12px/18px var(--font); font-variant-numeric: tabular-nums; }
  .or-seg-bar { display: none; position: sticky; top: 0; z-index: 5; margin: 0 0 12px; padding: 10px 0 6px; background: var(--bg); }
  .or-seg { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 10px; }
  .or-seg button { flex: 1 1 0; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 34px; padding: 0 6px; border: 0; border-radius: 8px; background: none; color: var(--muted); font: 500 13px var(--font); cursor: pointer; }
  .or-seg button[aria-current] { background: var(--sel-fill, var(--surface-2)); color: var(--text); font-weight: 600; }
  .or-seg button:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -2px; }
  @media (max-width: 980px) {
    .or-layout { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 0; }
    .or-main { padding: 0 16px 48px; scroll-padding-top: calc(56px + var(--or-tap, 0px)); }   /* clear of the menu */
    .or-rail { display: none; }
    .or-seg-bar { display: block; }
    .or-header { padding: max(8px, env(safe-area-inset-top)) 16px 8px; }
  }

  .or-wrap { max-width: 760px; display: grid; gap: 14px; }
  .or-wrap.is-wide { max-width: 1040px; }
  .or-page-head h1 { font-size: 18px; margin: 0 0 3px; font-weight: 600; letter-spacing: -.015em; }
  .or-page-head p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  .or-card { background: var(--or-panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .or-status { display: grid; gap: 14px; }
  .or-status-top { display: flex; align-items: flex-start; gap: 11px; }
  .or-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--muted); }
  .or-status-top > div { flex: 1; min-width: 0; }
  .or-home-head { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; margin-top: 6px; }
  .or-home-head h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.01em; }
  .or-checked { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .or-checked .or-btn { min-height: 32px; padding: 0 12px; font-size: 13px; }
  .or-status-top .or-dot { margin: 6px 1px 0; }
  /* Stands in for a card that is loading. Usage's is as tall as its card, so nothing moves when it arrives. */
  .or-wait { height: 96px; border-radius: 12px; background: var(--surface-2); animation: or-pulse 1.6s ease-in-out infinite; }
  .or-wait.is-usage { height: calc(240px + var(--or-tap, 0px)); }
  @container or-main (max-width: 560px) { .or-wait.is-usage { height: calc(277.5px + var(--or-tap, 0px)); } }
  /* Out of the flow until Möbius gives it its card's height, so an empty one adds no gap. */
  .or-card, .or-empty, .or-spend-row { position: relative; }
  .or-key-spot { position: absolute; width: 100%; }
  .or-key-spot[style*="height"]:not([style*="height: 0px"]) { position: static; flex: 0 0 100%; }
  .or-spend-row > .or-key-spot { margin: 8px 0; }
  .or-dot.is-on { background: var(--green); }
  .or-dot.is-wait { background: var(--warning); animation: or-pulse 1.6s ease-in-out infinite; }
  .or-dot.is-bad { background: var(--danger); }
  .or-conn .or-dot { width: 7px; height: 7px; }
  @keyframes or-pulse { 50% { opacity: 0.35; } }
  .or-status-title { font-weight: 600; font-size: 14.5px; line-height: 20px; }
  .or-status-sub { color: var(--muted); font-size: 13px; line-height: 1.45; margin-top: 1px; }
  .or-steps { margin: 0; padding-left: 20px; font-size: 13.5px; line-height: 1.55; }
  .or-steps li + li { margin-top: 4px; }
  .or-link { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
  .or-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .or-btn { min-height: 34px; padding: 0 13px; border-radius: 8px; font: 600 13.5px var(--font); display: inline-flex; align-items: center; justify-content: center; gap: 7px; cursor: pointer;
    background: var(--btn-fill, var(--surface-2)); border: 1px solid var(--btn-edge, var(--border)); color: var(--text); text-decoration: none; white-space: nowrap; }
  .or-btn svg { flex: none; }
  @media (hover: hover) { .or-btn:hover { background: var(--btn-fill-hover, var(--surface-2)); } }
  .or-btn.is-strong { background: var(--strong-fill, var(--text)); color: var(--strong-fg, var(--bg)); border-color: transparent; }
  .or-btn.is-ghost { background: transparent; border-color: var(--border); font-weight: 500; }
  @media (hover: hover) { .or-btn.is-ghost:hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-btn.is-ghost svg { color: var(--muted); }
  .or-btn:disabled { opacity: 0.5; cursor: default; }
  .or-btn:focus-visible, .or-link:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 2px; }
  .or-spend { display: grid; gap: 7px; }
  .or-spend-row { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 16px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .or-spend-row strong { color: var(--text); font-size: 18px; font-weight: 600; letter-spacing: -.01em; }
  .or-spend-bar { height: 5px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--text) 12%, var(--bg)); }
  .or-spend-fill { height: 100%; border-radius: inherit; background: var(--accent); transition: width .3s ease; }
  .or-spend-fill.is-high { background: var(--warning); }
  .or-spend-fill.is-out { background: var(--danger); }
  .or-spend-note { color: var(--muted); font-size: 12.5px; }
  .or-note { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: var(--muted); line-height: 1.45; }
  .or-note svg { flex: none; margin-top: 2px; }
  .or-note.is-bad { color: var(--danger-text); }
  .or-toast { position: sticky; bottom: 12px; z-index: 6; max-width: 720px; margin: 18px auto 0; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 5px 5px 5px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); box-shadow: 0 6px 20px rgb(0 0 0 / .28); }
  .or-foot { color: var(--muted); font-size: 12.5px; line-height: 1.5; margin: 0 2px; }
  .or-chip { position: relative; min-height: 28px; padding: 0 10px; border-radius: 7px; font: 500 13px var(--font); display: inline-flex; align-items: center; gap: 5px; cursor: pointer;
    background: transparent; border: 1px solid var(--border); color: var(--text); white-space: nowrap; }
  .or-chip svg { color: var(--muted); }
  @media (hover: hover) { .or-chip:hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-chip:disabled { opacity: 0.5; cursor: default; }
  .or-chip:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 2px; }
  .or-search { display: flex; align-items: center; gap: 8px; background: transparent; border: 1px solid var(--border); border-radius: 8px; padding: 0 3px 0 11px; }
  .or-search:focus-within { border-color: var(--or-ring); }
  .or-search > svg { color: var(--muted); flex: none; }
  .or-search input { flex: 1; min-width: 0; min-height: 34px; padding: 0; border: 0; background: transparent; color: var(--text); font: 400 16px var(--font); outline: none; }
  @media (hover: hover) and (pointer: fine) { .or-search input { font-size: 14px; } }
  .or-search input::placeholder { color: var(--muted); opacity: 1; }
  .or-search input::-webkit-search-cancel-button { display: none; }
  .or-search-clear { flex: none; width: 30px; height: 30px; border: 0; border-radius: 7px; background: none; color: var(--muted); display: grid; place-items: center; cursor: pointer; }
  .or-search-clear:focus-visible { outline: 2px solid var(--or-ring); }
  /* A thumb gets full-size controls; a mouse gets Möbius's compact ones. */
  @media (pointer: coarse) {
    .or-wait, .or-main { --or-tap: 10px; }   /* a button's extra height */
    .or-seg button, .or-btn, .or-checked .or-btn, .or-rail-item, .or-search input { min-height: 44px; }
    .or-search-clear { width: 44px; height: 44px; }
    .or-chip { min-height: 34px; }
    .or-chip::after { content: ''; position: absolute; inset: -6px 0; }
  }
  @media (prefers-reduced-motion: reduce) { .or-dot.is-wait, .or-wait { animation: none; } .or-spend-fill { transition: none; } }
`

function Logo() {
  return (
    // OpenRouter's own glyph (openrouter.ai/brand/v2) in its lime on a navy
    // rounded tile, matching icon.png in every theme: brand identity, not chrome.
    <svg className="or-logo" viewBox="-90.9 -144.65 583 583" role="img" aria-label="OpenRouter logo">
      <rect x="-90.9" y="-144.65" width="583" height="583" rx="127.5" fill="#252140" />
      <path fill="#C8FF00" d="M303.9475,17.19926c42.79734,0,77.48933,34.69327,77.48933,77.48933s-34.69199,77.48933-77.48933,77.48933l76.86166,76.86244c9.76367,9.76313,2.84903,26.45667-10.95697,26.45667h-220.88335c-71.32686,0-129.14889-57.82202-129.14889-129.14889S77.64197,17.19926,148.96884,17.19926h154.97866ZM148.96884,68.85881c-42.79607,0-77.48933,34.69327-77.48933,77.48933s34.69327,77.48933,77.48933,77.48933,77.48933-34.69327,77.48933-77.48933-34.69327-77.48933-77.48933-77.48933Z" />
    </svg>
  )
}

// When the key was last read, worded as in Möbius Settings: "24th Dec 2026, 15:56".
const checkedLabel = (ms) => {
  const at = new Date(ms), day = at.getDate()
  const suffix = day > 10 && day < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] || 'th'
  const part = (options) => at.toLocaleString('en-GB', options)
  return `Checked ${day}${suffix} ${part({ month: 'short' }).slice(0, 3)} ${part({ year: 'numeric' })}, ${part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`
}

const RESET_WINDOWS = { daily: 'today', weekly: 'this week', monthly: 'this month' }

// The key's spending against its limit. `usage` is all-time while a limit can
// reset daily, weekly or monthly, so the bar follows what the limit has left.
function Spending({ account }) {
  const { limit, limit_reset: reset } = account
  const total = account.usage || 0
  if (limit == null) {
    return <div className="or-spend-row"><span><strong>{usd.format(total)}</strong> spent</span><span>No limit on this key</span></div>
  }
  const left = account.limit_remaining
  const spent = limit - left
  const percent = limit > 0 ? (spent / limit) * 100 : 100
  const level = left <= 0 ? ' is-out' : percent >= 80 ? ' is-high' : ''
  return (
    <div className="or-spend">
      <div className="or-spend-row">
        <span><strong>{usd.format(spent)}</strong> spent{RESET_WINDOWS[reset] ? ` ${RESET_WINDOWS[reset]}` : ''}</span>
        <span>{usd.format(left)} left of {usd.format(limit)}</span>
      </div>
      <div className="or-spend-bar" role="meter" aria-label="Key limit used" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(percent)} aria-valuetext={`${usd.format(spent)} of ${usd.format(limit)} spent`}>
        <div className={`or-spend-fill${level}`} style={{ width: `${percent}%`, minWidth: percent > 0 ? 10 : 0 }} />
      </div>
      {RESET_WINDOWS[reset] && <div className="or-spend-note">Resets {reset} · {usd.format(total)} spent in total</div>}
    </div>
  )
}

export default function App({ appId, token }) {
  const auth = { Authorization: `Bearer ${token}` }
  const [saved] = useState(savedPlace)
  const [page, setPage] = useState(saved.page)
  const mainRef = useRef(null)
  // The model whose own screen is open on the Models page. Back closes it, to
  // the same place in the list with that model's row focused again.
  const [modelId, setModelId] = useState(null)
  const modelNav = useRef(null)
  const listPlace = useRef({ top: 0, id: null })
  const [reopen, setReopen] = useState(saved.model)   // a model to open again once the lists are in
  const closeModel = useCallback(() => { modelNav.current?.close(); modelNav.current = null; setModelId(null) }, [])
  const openModel = async (id) => {
    setReopen(null)
    const place = { top: mainRef.current?.scrollTop || 0, id }
    const show = () => { listPlace.current = place; setPage('models'); setModelId(id) }
    if (!window.mobius?.nav) { show(); return }
    modelNav.current?.close()
    const handle = window.mobius.nav.open('or-model', {
      onBack: () => { modelNav.current = null; setModelId(null) },
      onForward: () => { modelNav.current = handle; show() },
    })
    modelNav.current = handle
    const { status } = await handle.outcome
    if (modelNav.current !== handle) handle.close()
    else if (status === 'owned') show()
    else modelNav.current = null
  }
  useLayoutEffect(() => {
    const main = mainRef.current, { top, id } = listPlace.current
    if (!main || !id) return
    main.scrollTop = modelId ? 0 : top
    const target = modelId ? main.querySelector('#or-detail-h') : [...main.querySelectorAll('[data-model]')].find((el) => el.dataset.model === id)
    target?.focus({ preventScroll: true })
  }, [modelId])
  const go = useCallback((id) => { listPlace.current = { top: 0, id: null }; closeModel(); setReopen(null); setPage(id); mainRef.current?.scrollTo?.(0, 0) }, [closeModel])
  const [models, setModels] = useState(null)      // this provider's rows from Möbius's model list
  const [defaultModel, setDefaultModel] = useState(null)
  const [modelsError, setModelsError] = useState('')
  // The key as the vault and OpenRouter see it: checking | none | rejected | ok,
  // or failed when the check itself could not finish (keyError says why).
  const [keyState, setKeyState] = useState('checking')
  const [keyError, setKeyError] = useState('')
  const [request, setRequest] = useState(null)     // last vault answer: granted | pending | denied | paused
  const [busy, setBusy] = useState(false)
  const [account, setAccount] = useState(null)
  const [checkedAt, setCheckedAt] = useState(0)
  // The key as last seen working, so Rules still knows which one Möbius
  // uses, and its workspace, once it is turned off.
  const lastAccount = useRef(null)
  if (account) lastAccount.current = account
  const [error, setError] = useState('')
  // The failed edit that found the saved pick unusable: its message, while shown, offers to start over.
  const [unusable, setUnusable] = useState(null)   // { error, pick }
  const pollRef = useRef(null)
  const [catalog, setCatalog] = useState([])        // OpenRouter's live catalogue
  // refused: the vault won't let this app read the catalogue (a missing
  // site, not a passing failure); catalogAsk is the state of the app's ask.
  const [catalogState, setCatalogState] = useState('idle')   // idle | loading | ok | error | refused
  const [catalogError, setCatalogError] = useState('')
  const [catalogAsk, setCatalogAsk] = useState('')          // '' | pending | denied | paused
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  const providerId = `app-${appId}`
  const connected = keyState === 'ok'
  const checking = keyState === 'checking' && !error
  const retention = useRetention(token, page === 'models' || page === 'rules')
  const [stats, askStats] = useStats(token, page === 'models')

  // Möbius's model list says which models this app adds (its `available`
  // flag tracks the engine, not the key), so the UI never copies the list.
  // Each read below keeps its own outcome, so one failure never holds up
  // another and every failure is shown where it appears, with a retry.
  const loadModels = useCallback(async () => {
    try {
      const res = await fetch('/api/models', { headers: auth })
      if (!res.ok) throw new Error(`Möbius answered ${res.status}`)
      const data = await res.json()
      setModels(data.providers?.[providerId] || [])
      setDefaultModel(data.defaults?.[providerId] || null)
      setModelsError('')
    } catch (e) { setModelsError(e.message) }
  }, [providerId, token])

  // Borrowing the key for OpenRouter's own key details is the connection
  // check: the vault refuses until the owner allows the key, and OpenRouter
  // answers 401 for a key it does not accept.
  const checkKey = useCallback(async () => {
    try {
      const res = await borrow(KEY, '/api/v1/key', token)
      if (!res) { setKeyState('none'); setAccount(null); return false }
      if (res.status === 401 || res.status === 403) { setKeyState('rejected'); setAccount(null); return false }
      if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
      setAccount((await res.json()).data || null); setCheckedAt(Date.now())
      setKeyState('ok'); setKeyError('')
      return true
    } catch (e) {
      setKeyState('failed'); setKeyError(e.message); setAccount(null)
      return false
    }
  }, [token])

  // OpenRouter's catalogue, or null when the vault refuses the read.
  const readCatalog = async (signal) => {
    const res = await borrow(KEY, '/api/v1/models', token, { signal })
    if (!res) return null
    if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
    return (await res.json()).data || []
  }
  // The catalogue as it is now, for a change that saves from it (see updatePick).
  const freshCatalog = async () => {
    const rows = await readCatalog(AbortSignal.timeout(30_000))
    if (!rows) throw new Error('Möbius isn\'t letting this app read OpenRouter\'s model list')
    return rows
  }

  // Only the latest catalogue read counts: starting one cancels the read before
  // it, so an older answer that arrives late never replaces a newer one, on
  // screen or in what this window saves.
  const catalogRead = useRef(null)
  const loadCatalog = useCallback(async () => {
    catalogRead.current?.abort()
    const { signal } = catalogRead.current = new AbortController()
    setCatalogState('loading')
    try {
      const rows = await readCatalog(signal)
      signal.throwIfAborted()
      if (!rows) { setCatalogState('refused'); return }
      setCatalog(rows)
      setCatalogState('ok'); setCatalogError(''); setCatalogAsk('')
    } catch (e) {
      if (!signal.aborted) { setCatalogState('error'); setCatalogError(e.message) }
    }
  }, [token])

  const byId = indexById(catalog)

  useEffect(() => { window.mobius?.nav?.setLocation?.({ page, model: modelId || reopen }) }, [page, modelId, reopen])
  useEffect(() => {
    if (!reopen) return
    if (models?.some((m) => m.id === reopen) || (byId[reopen] && usable(byId[reopen]))) openModel(reopen)
    else if (catalogState === 'ok') setReopen(null)
  }, [reopen, models, catalogState])

  // Changes the saved pick, one change at a time. A save counts only once Möbius
  // offers it; otherwise it is undone. Resolves to whether the change went through.
  // `auto` names a change the app makes by itself, as the start of its message
  // if it fails.
  const changes = useRef(Promise.resolve())
  const changePick = (change, { auto = '' } = {}) => {
    const failed = auto || 'Couldn\'t save your models'
    const run = async () => {
      setSaving(true); setNotice('')
      // An automatic change clears only its own message, never one about an edit.
      setError((shown) => auto && !shown.startsWith(failed) ? shown : '')
      try {
        await settle()   // an earlier save whose undo failed: never build on it
        const save = unsettled.current = await updatePick(appId, auth, change)
        const problem = await settle()
        if (problem) {
          // Was it only this change, or is the list it came from refused too?
          const saved = problem === REFUSED && parsePick(await new Response(save.before).text())
          if (saved && await showPick(saved) === REFUSED) {
            throw new UnusablePick('Möbius can\'t use your saved list, most likely because another provider offers one of its models', saved)
          }
          throw new Error(`${problem}, so the change was undone`)
        }
      } catch (e) {
        const message = `${failed}: ${e.message}.`
        setError(message)
        setUnusable(e instanceof UnusablePick ? { error: message, pick: e.pick } : null)
        await loadModels()
        setSaving(false)
        return false
      }
      setSaving(false)
      return true
    }
    changes.current = changes.current.then(run)
    return changes.current
  }
  // Shows the list Möbius offers after a save. Resolves to why the save doesn't
  // count, or '' when Möbius offers it. Möbius sets a whole list aside when
  // another provider already has one of its models.
  const showPick = async (pick) => {
    let problem
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 700))
      problem = 'Möbius couldn\'t confirm the new list'
      try {
        const res = await fetch('/api/models', { headers: auth })
        if (!res.ok) continue
        const data = await res.json()
        const rows = data.providers?.[providerId] || [], offered = data.defaults?.[providerId] || null
        if (!rows.length) { problem = 'Möbius isn\'t offering OpenRouter models right now'; continue }
        if (offered === pick.default_model && rows.length === pick.models.length && rows.every((row, i) => row.id === pick.models[i].id)) {
          setModels(rows); setDefaultModel(offered)
          return ''
        }
        problem = REFUSED
      } catch { /* not confirmed */ }
    }
    return problem
  }
  // This window's last save, until Möbius offers it or it is undone. The undo puts
  // the replaced file back as it was, but only over the exact version this window
  // saved: any later save stands, even one with the same models. With no pick
  // before, a saved `null` means none again (Möbius offers the manifest's list),
  // because deleting the file can't be tied to a version. Resolves to why the
  // save was undone, or ''.
  const unsettled = useRef(null)
  const settle = async () => {
    if (!unsettled.current) return ''
    const { next, version, before } = unsettled.current
    const problem = await showPick(next)
    if (problem) {
      const undo = await putPick(appId, auth, before, { 'Content-Type': 'application/octet-stream', 'If-Match': version }).catch(() => null)
      if (undo?.status !== 412 && !undo?.ok) throw new Error(`${problem}, and the change couldn't be undone. Try again in a moment`)
      if (undo.status === 412) {
        unsettled.current = null
        await loadModels()
        setNotice('Your models were also changed in another window, and that change was kept.')
        return ''
      }
    }
    unsettled.current = null
    return problem
  }

  // Every edit starts from the saved pick (the manifest's list only when there
  // is none), never from the list on screen, which can lag behind it, and leaves
  // the saved rows as they are: this window's catalogue may be old. `edit`
  // returns the new rows, and runs again on a newer pick. Möbius needs one fallback
  // model (`default_model`): it stays the same until removed, then the first
  // model takes over. The app has no control for it.
  const editPick = (edit) => changePick((pick) => {
    if (pick && !pick.models?.length) throw new UnusablePick('your saved list is damaged', pick)
    const base = pick || manifest.model_provider
    const rows = edit(base), kept = base.default_model
    if (rows.length > MAX_MODELS) throw new Error(`your picker is full (${MAX_MODELS} models)`)
    if (!rows.length) throw new Error('Möbius needs at least one')
    return {
      models: rows,
      default_model: rows.some((row) => row.id === kept) ? kept : rows[0].id,
    }
  })
  const addModel = async (m) => {
    if (m && await editPick((base) => base.models.some((row) => row.id === m.id) ? base.models : [...base.models, entryFromCatalog(m)])) signal('item_created', { type: 'model' })
  }
  const removeModel = async (id) => {
    if (await editPick((base) => base.models.filter((row) => row.id !== id))) signal('item_deleted', { type: 'model' })
  }
  // Replaces an unusable pick with the manifest's own list, which Möbius is
  // offering meanwhile and never refuses for a clash. Only that pick: one saved
  // since by another window may be fine.
  const startOver = () => changePick((pick) => {
    if (JSON.stringify(pick) !== JSON.stringify(unusable.pick)) throw new Error('your saved list has changed since, so it was kept')
    const { models, default_model } = manifest.model_provider
    return { models, default_model }
  })
  // A fresh install's first pick, or null until a catalogue read has given
  // enough models for it.
  const newest = catalogState === 'ok' ? newestModels(catalog) : null
  const starter = newest && { models: newest.map(entryFromCatalog), default_model: newest[0].id }

  // Ask the vault; asking again is also how the app checks the answer. `ask` is
  // for the key that runs models, whose answer Home's connection follows.
  const askVault = useCallback(async (keyRequest) => {
    const res = await fetch('/api/keys/requests', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(keyRequest),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.detail || `Key request answered ${res.status}`)
    return body
  }, [token])
  const ask = useCallback(async (keyRequest = KEY_REQUEST) => {
    const body = await askVault(keyRequest)
    setRequest(body.status)
    return body
  }, [askVault])
  const askActivity = useCallback(() => askVault(ACTIVITY_REQUEST), [askVault])
  const askManage = useCallback(() => askVault(MANAGE_REQUEST), [askVault])
  const [activityVersion, setActivityVersion] = useState(0)   // a new one reads it afresh

  const refresh = useCallback(async () => {
    setError('')
    await Promise.all([
      loadModels(),
      (async () => { if (await checkKey()) { setRequest('granted'); await loadCatalog() } })(),
    ])
  }, [loadModels, checkKey, loadCatalog])

  const checkAgain = async () => {
    setBusy(true); setKeyState('checking')
    await refresh()
    setBusy(false)
  }

  const refreshActivity = () => setActivityVersion((n) => n + 1)
  const refreshHome = async () => {
    setBusy(true); refreshActivity()
    await refresh()
    setBusy(false)
  }

  useEffect(() => { refresh() }, [refresh])

  // A fresh install starts with the newest models: the first time the
  // catalogue lists enough of them and no pick is saved yet, save the newest as
  // the pick. Once saved, the owner's adds and removals are never replaced. A
  // save that fails is tried again the next time the catalogue loads.
  const starterSettled = useRef(false)
  useEffect(() => {
    if (!CAN_PICK || !starter || starterSettled.current) return
    starterSettled.current = true
    changePick((pick) => pick ? null : starter, { auto: 'Couldn\'t set up your starting models' })
      .then((settled) => { starterSettled.current = settled })
  }, [catalogState, catalog])

  // Picked models keep the effort levels OpenRouter lists for them: each time
  // the catalogue loads, the saved pick takes any changed levels (a model
  // picked before the app read them had only low, medium and high). Nothing is
  // written when they already match. When they don't, either side may be the old
  // one, so the levels saved come from a fresh read. A failed save is tried at
  // the next load.
  const effortsChecked = useRef(null)
  useEffect(() => {
    if (!CAN_PICK || catalogState !== 'ok' || !catalog.length || effortsChecked.current === catalog) return
    effortsChecked.current = catalog
    changePick(async (pick) => refreshEfforts(pick, byId) && refreshEfforts(pick, indexById(await freshCatalog())), { auto: 'Couldn\'t update your models\' effort levels' })
  }, [catalogState, catalog])

  // While the owner is answering the key card, re-check every few seconds.
  useEffect(() => {
    clearInterval(pollRef.current)
    if (request !== 'pending') return
    const tick = async () => {
      if (window.mobius && window.mobius.visible === false) return
      try {
        if ((await ask()).status === 'granted') await refresh()
      } catch (e) { setError(e.message) }
    }
    pollRef.current = setInterval(tick, 4000)
    return () => clearInterval(pollRef.current)
  }, [request, ask, refresh])

  // The first time the key's state and the models are both in.
  const ready = useRef(false)
  useEffect(() => {
    if (ready.current || keyState === 'checking' || !(models || modelsError)) return
    ready.current = true
    signal('app_ready', { item_count: models?.length || 0, connected })
  }, [keyState, models, modelsError])
  useErrorSignal('app', error)
  useErrorSignal('key', keyState === 'failed' ? keyError : '')
  useErrorSignal('models', modelsError)
  useErrorSignal('catalogue', catalogState === 'error' ? catalogError : '')

  const askRankings = useCallback(() => ask(RANKINGS_REQUEST), [ask])

  // Ask for the catalogue read alone; asking again is how the app learns the answer.
  const allowCatalog = useCallback(async () => {
    try {
      const body = await ask(CATALOG_REQUEST)
      const answer = body.sites_request || body.status
      // Stop asking once it is granted: another grant would restart this read.
      if (answer === 'granted') { setCatalogAsk(''); await loadCatalog() }
      else setCatalogAsk(answer)
    } catch (e) { setCatalogState('error'); setCatalogError(e.message) }
  }, [ask, loadCatalog])

  useEffect(() => {
    if (catalogAsk !== 'pending') return
    const id = setInterval(() => { if (window.mobius?.visible !== false) allowCatalog() }, 4000)
    return () => clearInterval(id)
  }, [catalogAsk, allowCatalog])

  const connect = async () => {
    setBusy(true); setError('')
    try {
      if ((await ask()).status === 'granted') await refresh()
    } catch (e) { setError(e.message) }
    setBusy(false)
  }

  // Möbius's own sheet over the app: which of these models its picker shows and
  // which one runs background tasks. An older Möbius has these in Settings instead.
  const hasControls = typeof window.mobius?.modelControls?.open === 'function'
  // A key that couldn't be checked, or that OpenRouter rejected, is still allowed
  // in Möbius, so background work may still be going to it: keep the way to move it.
  const showControls = hasControls && (connected || keyState === 'failed' || keyState === 'rejected')
  // Settles when the sheet closes; until then another press would only be refused.
  const controlsOpen = useRef(false)
  const openControls = async () => {
    if (controlsOpen.current) return
    controlsOpen.current = true
    setError('')
    try { await window.mobius.modelControls.open() } catch (e) { setError(e.message) } finally { controlsOpen.current = false }
  }

  let dot = '', title, sub
  if (checking) dot = ''   // the card is a placeholder until the answer is in
  else if (keyState === 'failed') { dot = 'is-bad'; title = 'Couldn\'t check your connection'; sub = `${keyError}. Your key may be fine: check again in a moment.` }
  else if (connected) { dot = 'is-on'; title = 'Connected'; sub = `Pick an OpenRouter model from the model picker in any chat, or for ${hasControls ? 'background work in Model settings' : 'helpers and background work in Settings'}.` }
  else if (request === 'pending') { dot = 'is-wait'; title = 'Waiting for your key'; sub = 'Paste your OpenRouter key in the Möbius card and allow it. This screen updates by itself.' }
  else if (keyState === 'rejected') { dot = 'is-bad'; title = 'OpenRouter rejected the key'; sub = 'The key may be deleted or disabled. Make a new one and replace it in Settings › Keys › openrouter.' }
  else if (request === 'granted') { dot = 'is-wait'; title = 'Key allowed — checking it'; sub = 'If this stays, press Check again.' }
  else if (request === 'denied') { dot = 'is-bad'; title = 'Not connected'; sub = 'The key request was declined. To be asked again, press “Let it ask again” in Settings › Keys, then “Connect OpenRouter” here.' }
  else if (request === 'paused') { dot = 'is-bad'; title = 'Paused'; sub = 'This app is switched off on the key\'s page in Settings › Keys. Switch it back on there.' }
  else { title = 'Not connected'; sub = 'Connect an OpenRouter key to use these models in Möbius.' }

  // Home shows errors in its own card. The other pages are long lists, so a
  // failed change is shown over them, wherever the button was.
  const toast = page === 'home' ? '' : error || notice
  const counts = { models: models?.length ? models.length : null }
  const startOverButton = error && error === unusable?.error && (
    <button type="button" className="or-btn" onClick={startOver} disabled={saving}>Start over</button>
  )

  return (
    <div className="or-root">
      <style>{CSS + MODELS_CSS + RANKINGS_CSS + DASHBOARD_CSS + MANAGE_CSS}</style>
      <HeldRequests names={KEY_NAMES} />
      <header className="or-header">
        <div className="or-brand">
          <Logo />
          <span className="or-brand-name">OpenRouter</span>
        </div>
        <span className="or-conn" role="status">
          <span className={`or-dot ${dot}`} aria-hidden="true" />
          <span className="or-conn-word">{checking ? 'Checking…' : connected ? 'Connected' : keyState === 'failed' ? 'Not checked' : 'Not connected'}</span>
        </span>
      </header>
      <div className="or-layout">
        <aside className="or-rail">
          <nav className="or-rail-views" aria-label="OpenRouter">
            {PAGES.map(({ id, label, Icon }) => (
              <button key={id} type="button" className="or-rail-item" aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>
                <Icon width={16} height={16} aria-hidden="true" />
                <span className="or-rail-label">{label}</span>
                {counts[id] ? <span className="or-rail-total">{counts[id]}</span> : null}
              </button>
            ))}
          </nav>
        </aside>
        <main className="or-main" ref={mainRef}>
          <div className="or-seg-bar">
            <nav className="or-seg" aria-label="OpenRouter">
              {PAGES.map(({ id, label, Icon }) => (
                <button key={id} type="button" aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>
                  <Icon width={16} height={16} aria-hidden="true" /> {label}
                </button>
              ))}
            </nav>
          </div>

          {page === 'rankings' ? (
            <RankingsPage token={token} catalog={catalog} pickedIds={new Set((models || []).map((m) => m.id))} connected={connected}
              canPick={CAN_PICK} full={(models?.length || 0) >= MAX_MODELS} saving={saving} onAdd={addModel} askKey={askRankings} onConnect={() => go('home')} />
          ) : page === 'models' ? (
            <ModelsPage catalog={catalog} models={models} defaultModel={defaultModel} connected={connected} canPick={CAN_PICK} saving={saving}
              modelsError={modelsError} onRetryModels={loadModels} catalogState={catalogState} catalogError={catalogError} onRetryCatalog={loadCatalog}
              catalogAsk={catalogAsk} onAllowCatalog={allowCatalog}
              onAdd={addModel} onRemove={removeModel} onConnect={() => go('home')}
              openId={modelId} onOpen={openModel} onBack={closeModel} retention={retention} stats={stats} askStats={askStats} />
          ) : page === 'activity' ? (
            <ActivityPage token={token} catalog={catalog} version={activityVersion} onRefresh={refreshActivity} askKey={askActivity} />
          ) : page === 'rules' ? (
            <RulesPage token={token} keyState={keyState} account={lastAccount.current} models={models || []} retention={retention} askKey={askManage} askVault={askVault}
              onChanged={() => { checkKey(); if (connected) loadCatalog() }} onCheck={checkAgain} onConnect={() => go('home')} />
          ) : (
            <div className="or-wrap is-wide">
              <header className="or-page-head">
                <h1>Home</h1>
                <p>One key, models from every major lab — right in your Möbius model picker.</p>
              </header>

              {(connected || checking) && (
                <div className="or-home-head">
                  <h2 id="or-usage-h">Usage</h2>
                  <div className="or-checked">
                    <span>{checking ? 'Checking…' : checkedLabel(checkedAt)}</span>
                    <button type="button" className="or-btn is-ghost" onClick={refreshHome} disabled={busy || checking}>{busy ? 'Refreshing…' : 'Refresh'}</button>
                  </div>
                </div>
              )}
              {checking && <div className="or-wait is-usage" role="status" aria-label="Loading your usage" />}
              {!checking && <section className="or-card or-status" aria-live="polite" aria-labelledby={connected ? 'or-usage-h' : undefined}>
                <div className="or-status-top">
                  <span className={`or-dot ${dot}`} aria-hidden="true" />
                  <div>
                    <div className="or-status-title">{title}</div>
                    {sub && <div className="or-status-sub">{sub}</div>}
                  </div>
                </div>

                {!connected && keyState !== 'checking' && keyState !== 'failed' && (
                  <ol className="or-steps">
                    <li>Create a key on <a className="or-link" href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">OpenRouter's Keys page</a>. A spending limit on the key is a good idea.</li>
                    <li>Press <strong>Connect OpenRouter</strong> and paste the key into the Möbius card. It goes straight to your key vault; this app never sees it.</li>
                  </ol>
                )}

                {!connected && <KeySpot name={KEY} onAnswered={request === 'pending' ? connect : checkAgain} />}
                {connected && account && <Spending account={account} />}
                {connected && <Credits token={token} version={activityVersion} askVault={askVault} onActivity={() => go('activity')} />}

                {error && <div className="or-note is-bad"><Warning width={16} height={16} /> {error}</div>}
                {connected && catalogState === 'refused' && (
                  <div className="or-note"><Warning width={16} height={16} />
                    <span>Möbius isn't letting this app read OpenRouter's model list yet. <button type="button" className="or-more" onClick={() => go('models')}>Allow it on Models</button></span>
                  </div>
                )}

                <div className="or-actions">
                  {startOverButton}
                  {keyState === 'failed' && (
                    <button className="or-btn is-strong" onClick={checkAgain} disabled={busy}><ArrowRotateCw width={16} height={16} /> Check again</button>
                  )}
                  {!connected && keyState !== 'failed' && (
                    <button className="or-btn is-strong" onClick={connect} disabled={busy || keyState === 'checking' || request === 'pending'}>
                      {request === 'pending' ? <Clock width={16} height={16} /> : <Key width={16} height={16} />}
                      {request === 'pending' ? 'Waiting for the key…' : request === 'granted' ? 'Check again' : 'Connect OpenRouter'}
                    </button>
                  )}
                  {showControls && (
                    <button className="or-btn" onClick={openControls} aria-haspopup="dialog"><Brain width={16} height={16} /> Model settings</button>
                  )}
                  <a className="or-btn is-ghost" href="https://openrouter.ai/settings/credits" target="_blank" rel="noopener noreferrer">
                    Add credits on OpenRouter <ArrowUpRight width={14} height={14} aria-hidden="true" /><span className="or-sr">(opens in a new tab)</span>
                  </a>
                </div>
              </section>}

              <p className="or-foot">
                You pay OpenRouter directly; Möbius doesn't record costs for these models. Each chat you run on them is sent to
                OpenRouter and the model's provider. Prices come live from OpenRouter once you're connected.
              </p>
            </div>
          )}
          {toast && (
            <div className="or-toast" role={error ? 'alert' : 'status'}>
              <div className={`or-note${error ? ' is-bad' : ''}`}><Warning width={16} height={16} aria-hidden="true" /> <span>{toast}</span></div>
              {startOverButton}
              <button type="button" className="or-search-clear" onClick={() => { setError(''); setNotice('') }} aria-label="Dismiss"><X width={16} height={16} /></button>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
