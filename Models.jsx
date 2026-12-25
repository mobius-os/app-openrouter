import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowRotateCw, ArrowUp, ArrowUpRight, Check, ChevronDown, Clock, Key, Filter, Plus, Search, Trash, Warning, X } from '@openai/apps-sdk-ui/components/Icon'
import { KeySpot } from './KeySetup.jsx'
import { MakerLogo } from './Logos.jsx'
import { VAULT_KEY } from './vault.js'

// Shared model helpers: index.jsx uses them to save the owner's pick.

export const MAX_MODELS = 32
const WIRE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

export const MAKERS = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', deepseek: 'DeepSeek',
  qwen: 'Qwen', moonshotai: 'Moonshot AI', 'z-ai': 'Z.ai', 'x-ai': 'xAI',
  minimax: 'MiniMax', mistralai: 'Mistral', nvidia: 'NVIDIA', meta: 'Meta', 'meta-llama': 'Meta Llama',
  amazon: 'Amazon', cohere: 'Cohere', openrouter: 'OpenRouter',
}

export const isFree = (id, pricing) => id.endsWith(':free') || (pricing && Number(pricing.prompt) === 0 && Number(pricing.completion) === 0)
export const perMillion = (v) => {
  const n = Number(v) * 1e6
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n < 1 ? 4 : 2, minimumFractionDigits: 2 }).format(n)
}
const tokens = (n) => !n ? '—' : n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : `${Math.round(n / 1000)}K`
const released = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const windowOf = (m) => Math.min(m.context_length || 0, m.top_provider?.context_length || m.context_length || 0)

// Only models that can call tools run in Möbius chats, and only through the
// address its relay calls: batch versions take bulk jobs alone (`/api/v1/batches`).
const CHAT_ENDPOINT = '/api/v1/responses'
export const usable = (m) => (m.supported_parameters || []).includes('tools') && WIRE_ID.test(m.id)
  && (!Array.isArray(m.endpoints) || m.endpoints.includes(CHAT_ENDPOINT))

// The makers whose newest models a fresh install starts with.
const STARTER_MAKERS = new Set(['openai', 'anthropic', 'google', 'deepseek', 'qwen', 'moonshotai', 'z-ai', 'x-ai', 'minimax', 'mistralai', 'nvidia'])
const STARTER_COUNT = 3

// The newest tool-capable models from those makers, newest first. Variants
// (`:free`, `:batch`…) and `~` always-latest aliases are left out, so each
// pick is a distinct model. Null when the catalogue lists too few.
export function newestModels(catalog) {
  const newest = catalog
    .filter((m) => usable(m) && !m.id.includes(':') && STARTER_MAKERS.has(m.id.split('/')[0]))
    .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
    .slice(0, STARTER_COUNT)
  return newest.length === STARTER_COUNT ? newest : null
}

// The effort levels Möbius takes for a Responses model, lowest first: the
// order its effort stepper shows them in. `none` (reasoning off) is left out
// for a model that reasons: Möbius starts a model at medium, or at its lowest
// level when it has no medium, so offering `none` would turn reasoning off by
// default for models such as DeepSeek's (none, low, high, max).
const EFFORT_SCALE = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const BASIC_EFFORTS = ['low', 'medium', 'high']

// The levels one model accepts. OpenRouter lists them per model as
// `reasoning.supported_efforts` (Claude Opus lists low to max).
// A model that lists none of them (no `reasoning`, or `null`, meaning every
// gateway level) keeps the basic three; one that can't reason takes only `none`.
export function effortLevels(m) {
  if (!(m.supported_parameters || []).includes('reasoning')) return ['none']
  const listed = m.reasoning?.supported_efforts
  if (!Array.isArray(listed)) return BASIC_EFFORTS
  const levels = EFFORT_SCALE.filter((level) => listed.includes(level))
  return levels.length ? levels : BASIC_EFFORTS
}

const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])

// The saved pick with each model's effort levels as OpenRouter lists them now,
// or null when nothing changed. Models missing from the catalogue keep theirs.
export function refreshEfforts(pick, byId) {
  if (!pick?.models?.length) return null
  let changed = false
  const models = pick.models.map((row) => {
    const m = byId[row.id]
    if (!m) return row
    const levels = effortLevels(m)
    if (sameList(row.effort_levels, levels)) return row
    changed = true
    return { ...row, effort_levels: levels }
  })
  return changed ? { ...pick, models } : null
}

// One OpenRouter catalogue row as a Möbius model entry.
export function entryFromCatalog(m) {
  const windowSize = windowOf(m)
  const entry = {
    id: m.id,
    label: (m.name || m.id).replace(/^[^:]{1,40}:\s*/, '').slice(0, 100) || m.id,
    // Responses takes `none` for a model without reasoning.
    effort_levels: effortLevels(m),
    input_modalities: m.architecture?.input_modalities?.includes('image') ? ['text', 'image'] : ['text'],
  }
  if (windowSize >= 1024 && windowSize <= 10_000_000) entry.context_window = windowSize
  return entry
}

// "~google/…" ids are OpenRouter's always-latest aliases of the same maker.
const makerKey = (id) => id.split('/')[0].replace(/^~/, '')
const makerName = (m) => MAKERS[makerKey(m.id)] || (/^[^:]{1,40}:/.test(m.name || '') ? m.name.split(':')[0].trim() : makerKey(m.id))
const plain = (s) => (s || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()

// A price per token, or NaN when there is none to show: OpenRouter lists its
// routers (openrouter/auto…) at -1, because the price depends on the model used.
const priceOf = (v) => { const n = Number(v ?? NaN); return n >= 0 ? n : NaN }

// OpenRouter's public lists need no key, so they never add a site to the vault ask.
export async function readPublic(path, token, signal) {
  const res = await fetch(`/api/proxy?url=${encodeURIComponent(`https://openrouter.ai/api/${path}`)}`,
    { headers: { Authorization: `Bearer ${token}` }, signal })
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
  return (await res.json()).data
}

const NO_PROVIDERS = { strict: new Set(), safety: new Set() }

// Which providers keep no prompts, per model id: `strict` ones keep nothing,
// `safety` ones may keep prompts only to prevent abuse. Read again each time
// Models opens; a failed read leaves the last good answer in place.
export function useRetention(token, active) {
  const [retention, setRetention] = useState({ state: 'loading', byModel: new Map() })
  useEffect(() => {
    if (!active) return
    const read = new AbortController()
    readPublic('v1/endpoints/zdr', token, read.signal).then((rows) => {
      if (!rows?.length) throw new Error('OpenRouter sent no list')
      const byModel = new Map()
      for (const row of rows) {
        if (!byModel.has(row.model_id)) byModel.set(row.model_id, { strict: new Set(), safety: new Set() })
        byModel.get(row.model_id)[row.safety_retention === false ? 'strict' : 'safety'].add(row.provider_name)
      }
      if (!read.signal.aborted) setRetention({ state: 'ok', byModel })
    }).catch(() => {
      if (!read.signal.aborted) setRetention((last) => last.state === 'ok' ? last : { ...last, state: 'failed' })
    })
    return () => read.abort()
  }, [token, active])
  return retention
}

// What one provider does with a model's prompts, for a model outside the list
// above. Null when it contradicts that list, so nothing is claimed.
function policyLevel({ data_policy: policy, provider_info: provider }) {
  if (!policy || provider?.isProvisional) return 'unreported'
  if (policy.training) return 'trains'
  if (policy.retainsPrompts == null) return 'unreported'
  return policy.retainsPrompts ? 'logs' : null
}

function policyOf(rows) {
  const levels = rows.map(policyLevel)
  const level = levels.includes(null) ? null : ['logs', 'trains', 'unreported'].find((l) => levels.includes(l))
  const names = (list) => new Set(list.map((row) => row.provider_name)).size
  return level ? { level, count: names(rows.filter((_, i) => levels[i] === level)), total: names(rows) } : null
}

// The average of [value, weight] pairs, evenly when nothing has weight yet;
// NaN without any value.
function average(pairs) {
  const known = pairs.filter(([value]) => value != null)
  if (!known.length) return NaN
  const total = known.reduce((sum, [, weight]) => sum + weight, 0)
  return known.reduce((sum, [value, weight]) => sum + value * (total ? weight / total : 1 / known.length), 0)
}

// What a typical request to a model gets. OpenRouter picks the provider, so its
// providers count by the requests each answered in the last 30 minutes: an idle
// one that is slow or down changes nothing. `feed` or `listing` is undefined
// when it couldn't be read.
function statsOf(feed, listing) {
  const requests = new Map(), listed = new Map()
  for (const { provider_name: name, stats } of feed || []) requests.set(name, (requests.get(name) || 0) + (stats?.request_count || 0))
  for (const { provider_name: name } of listing || []) listed.set(name, (listed.get(name) || 0) + 1)
  return {
    policy: feed ? policyOf(feed) : null,
    speed: average((feed || []).map(({ stats }) => [stats?.p50_throughput, stats?.throughput_request_count || 0])),
    uptime: average((listing || []).map((row) => [row.uptime_last_1d, (requests.get(row.provider_name) || 0) / listed.get(row.provider_name)])),
    providers: listed.size,
    failed: !feed || !listing,
  }
}

// Speed, uptime and what providers do with prompts, one model at a time: ask
// only for models on screen, or for all of them when the owner sorts or filters
// by it. Uptime is in OpenRouter's documented API. Speed, logging and training
// aren't, and a provider's general policy can differ from the one for a model,
// so those come from the feed behind its own model pages, which may change
// without notice. A failed read claims nothing. Failed and old reads are made
// again when Models is opened again.
const STATS_AT_ONCE = 6, STATS_FRESH_MS = 10 * 60_000
export function useStats(token, active) {
  const [stats, setStats] = useState(() => new Map())
  const reads = useRef({ asked: new Map(), queue: [], running: 0 }).current
  const latestToken = useRef(token)
  latestToken.current = token
  useEffect(() => active ? () => {
    for (const [id, at] of reads.asked) if (Date.now() - at > STATS_FRESH_MS) reads.asked.delete(id)
  } : undefined, [active])
  const askStats = useCallback((models) => {
    const read = (path) => readPublic(path, latestToken.current, AbortSignal.timeout(20_000))
    const next = () => {
      while (reads.running < STATS_AT_ONCE && reads.queue.length) {
        const { id, slug } = reads.queue.shift()
        const query = new URLSearchParams({ permaslug: slug, variant: id.split(':')[1] || 'standard' })
        reads.running++
        Promise.allSettled([read(`frontend/v1/stats/endpoint?${query}`), read(`v1/models/${id}/endpoints`)]).then(([feed, model]) => {
          const answer = statsOf(Array.isArray(feed.value) ? feed.value : undefined, model.value?.endpoints)
          if (answer.failed) reads.asked.set(id, 0)
          setStats((last) => new Map(last).set(id, answer))
          reads.running--
          next()
        })
      }
    }
    for (const model of models) {
      if (reads.asked.has(model.id)) continue
      reads.asked.set(model.id, Date.now())
      reads.queue.push(model)
    }
    next()
  }, [])
  return [stats, askStats]
}

// A model's privacy, from the best of its providers. Which provider answers a
// chat is OpenRouter's choice, so this says what is available, not what is used.
function privacyOf(id, { state, byModel }, policy) {
  const providers = byModel.get(id) || NO_PROVIDERS
  const level = providers.strict.size ? 'strict' : providers.safety.size ? 'safety' : policy?.level || 'none'
  return { state, level, providers, policy }
}

// A card with what is read apart from the catalogue; `stats` is undefined until read.
function withLive(card, retention, allStats) {
  const stats = allStats.get(card.id)
  return { ...card, stats, speed: stats?.speed ?? NaN, uptime: stats?.uptime ?? NaN, privacy: privacyOf(card.id, retention, stats?.policy) }
}

// One shape for both a live catalogue row and a picker row Möbius offers
// without catalogue details (before the key is connected).
function cardModel(m, row) {
  if (m) {
    const inputs = m.architecture?.input_modalities || ['text']
    return {
      id: m.id, slug: m.canonical_slug, label: entryFromCatalog(m).label, maker: makerName(m), makerKey: makerKey(m.id),
      description: plain(m.description), created: m.created || 0, context: windowOf(m),
      price: priceOf(m.pricing?.prompt), out: priceOf(m.pricing?.completion), cached: priceOf(m.pricing?.input_cache_read), cacheWrite: priceOf(m.pricing?.input_cache_write),
      longPrompts: (m.pricing?.overrides || []).filter((o) => o.min_prompt_tokens > 0)
        .map((o) => ({ from: o.min_prompt_tokens, price: priceOf(o.prompt), out: priceOf(o.completion) })),
      maxOutput: m.top_provider?.max_completion_tokens || 0, efforts: effortLevels(m),
      varies: Number(m.pricing?.prompt) < 0,
      free: isFree(m.id, m.pricing), inputs, outputs: m.architecture?.output_modalities || ['text'],
      params: m.supported_parameters || [], open: !!m.is_open_weight, known: true,
    }
  }
  return {
    id: row.id, label: row.label, maker: MAKERS[makerKey(row.id)] || makerKey(row.id), makerKey: makerKey(row.id),
    description: '', created: 0, context: row.context_window || 0, price: NaN, out: NaN, cached: NaN, cacheWrite: NaN, varies: false,
    longPrompts: [], maxOutput: 0, efforts: row.effort_levels || [],
    free: row.id.endsWith(':free'), inputs: row.input_modalities || ['text'], outputs: ['text'],
    params: (row.effort_levels || []).some((e) => e !== 'none') ? ['reasoning'] : [], open: false, known: false,
  }
}

const INPUTS = [
  { id: 'image', label: 'Image' }, { id: 'file', label: 'File' },
  { id: 'audio', label: 'Audio' }, { id: 'video', label: 'Video' },
]
const FEATURES = [
  { id: 'reasoning', label: 'Reasoning', test: (c) => c.params.includes('reasoning') },
  { id: 'structured', label: 'Structured outputs', test: (c) => c.params.includes('structured_outputs') },
  { id: 'open', label: 'Open weights', test: (c) => c.open },
]
const CONTEXT_STOPS = [0, 32_000, 128_000, 200_000, 400_000, 1_000_000]
const contextStopLabel = (i) => i === 0 ? 'Any' : CONTEXT_STOPS[i] >= 1e6 ? '1M+' : `${CONTEXT_STOPS[i] / 1000}K+`
const PRICE_STOPS = [0, 0.1, 0.5, 1, 3, 10, Infinity]  // most per million input tokens
const priceStopLabel = (i) => i === 0 ? 'Free' : i === PRICE_STOPS.length - 1 ? 'Any' : `$${PRICE_STOPS[i]}`
// The table's columns. `dir` is the direction a first press sorts in, and
// `orders` names both directions for the menu narrow windows use instead.
const COLUMNS = [
  { key: 'name', label: 'Model', dir: 1, orders: ['Name A–Z', 'Name Z–A'] },
  { key: 'input', label: 'Input', unit: '/M', hint: 'US dollars per million tokens', dir: 1, value: (c) => c.price, orders: ['Input price: low to high', 'Input price: high to low'] },
  { key: 'output', label: 'Output', unit: '/M', hint: 'US dollars per million tokens', dir: 1, value: (c) => c.out, orders: ['Output price: low to high', 'Output price: high to low'] },
  { key: 'speed', label: 'Speed', unit: 'tok/s', hint: 'Tokens per second a typical request got in the last 30 minutes', live: true, dir: -1, value: (c) => c.speed, orders: ['Slowest first', 'Fastest first'] },
  { key: 'uptime', label: 'Uptime', hint: 'Uptime over the last day, by the providers that answer the most requests', live: true, dir: -1, value: (c) => c.uptime, orders: ['Lowest uptime first', 'Highest uptime first'] },
  { key: 'context', label: 'Context', wide: true, dir: -1, value: (c) => c.context || NaN, orders: ['Context: smallest first', 'Context: largest first'] },
  { key: 'released', label: 'Released', wide: true, dir: -1, value: (c) => c.created || NaN, orders: ['Oldest', 'Newest'] },
]
const NEWEST = { key: 'released', dir: -1 }
const byName = (a, b) => a.label.localeCompare(b.label)
// Models without a value for the column come last in both directions.
function comparator({ key, dir }) {
  const { value } = COLUMNS.find((col) => col.key === key)
  if (!value) return (a, b) => dir * byName(a, b)
  return (a, b) => {
    const x = value(a), y = value(b)
    return Number.isNaN(x) - Number.isNaN(y) || (Number.isNaN(x) ? 0 : dir * (x - y)) || byName(a, b)
  }
}
const PAGE_SIZE = 40
const ROOMY = 860   // the page width from which the `live` columns fit beside the others
const NO_FILTERS = { inputs: [], features: [], makers: [], context: 0, price: PRICE_STOPS.length - 1 }

export const MODELS_CSS = `
  .or-mhead p { max-width: 640px; }
  .or-tab-n { font-size: 12.5px; font-weight: 400; color: var(--muted); font-variant-numeric: tabular-nums; }
  .or-mtools { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .or-mtools .or-search { flex: 1 1 220px; }
  .or-shields { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 9px; }
  .or-shields button { display: grid; padding: 0; border: 0; border-radius: 7px; background: none; cursor: pointer; }
  .or-shields .or-shield { place-items: center; width: 34px; height: 28px; }
  .or-shields:has([aria-pressed="true"]) button[aria-pressed="false"]:not(:hover) { opacity: .45; }
  .or-shields button[aria-pressed="true"] { background: var(--sel-fill, var(--surface-2)); }
  .or-shields button:disabled { opacity: .5; cursor: default; }
  .or-shields button:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -2px; }
  @media (hover: hover) { .or-shields button:not(:disabled, [aria-pressed="true"]):hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-switch { padding: 0 10px 0 12px; }
  .or-track { flex: none; width: 28px; height: 16px; padding: 2px; border-radius: 999px; background: color-mix(in srgb, var(--text) 24%, var(--bg)); transition: background .15s; }
  .or-track::before { content: ''; display: block; width: 12px; height: 12px; border-radius: 50%; background: var(--bg); transition: transform .15s; }
  .or-switch[aria-checked="true"] .or-track { background: var(--strong-fill, var(--text)); }
  .or-switch[aria-checked="true"] .or-track::before { transform: translateX(12px); background: var(--strong-fg, var(--bg)); }
  .or-select { position: relative; display: inline-flex; align-items: center; }
  .or-select select { appearance: none; min-height: 30px; padding: 0 28px 0 10px; border-radius: 8px; border: 1px solid var(--border);
    background: transparent; color: var(--text); font: 500 13px var(--font); cursor: pointer; }
  .or-select option { background: var(--surface); color: var(--text); }
  .or-select select:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 1px; }
  .or-select svg { position: absolute; right: 9px; pointer-events: none; color: var(--muted); }
  .or-filter-toggle .or-tab-n { color: var(--text); }
  .or-fgroup { display: grid; gap: 4px; align-content: start; }
  .or-fgroup-title { font-size: 13px; font-weight: 500; color: var(--muted); margin: 0 0 2px;
    display: flex; justify-content: space-between; align-items: baseline; }
  .or-fgroup-title span { color: var(--text); font-weight: 500; font-size: 13px; }
  .or-check { display: flex; align-items: center; gap: 9px; min-height: 30px; padding: 0 8px; margin: 0 -8px; border-radius: 7px;
    cursor: pointer; font-size: 13.5px; }
  @media (hover: hover) { .or-check:hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-check input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .or-box { width: 16px; height: 16px; border-radius: 5px; border: 1.5px solid color-mix(in srgb, var(--muted) 75%, var(--bg)); flex: none; display: grid; place-items: center; }
  .or-check input:checked + .or-box { background: var(--strong-fill, var(--text)); border-color: var(--strong-fill, var(--text)); color: var(--strong-fg, var(--bg)); }
  .or-check input:focus-visible + .or-box { outline: 2px solid var(--or-ring); outline-offset: 2px; }
  .or-check-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .or-check-n { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .or-range { width: 100%; margin: 0; accent-color: var(--accent); min-height: 28px; cursor: pointer; }
  .or-range-ends { display: flex; justify-content: space-between; color: var(--muted); font-size: 12px; margin-top: -4px; }
  .or-more { justify-self: start; border: 0; background: none; color: var(--text); font: 500 13px var(--font); padding: 5px 0; cursor: pointer;
    text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--text) 35%, transparent); text-underline-offset: 3px; }
  .or-more:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 2px; border-radius: 4px; }
  .or-results-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .or-active { min-height: 28px; padding: 0 7px 0 10px; border-radius: 7px; border: 0; background: var(--sel-fill, var(--surface-2));
    color: var(--text); font: 500 13px var(--font); display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .or-active svg { color: var(--muted); }
  .or-active:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 1px; }
  /* Models are a table, like OpenRouter's own lists: one line each, numbers on
     the right. A row opens that model's own screen. */
  .or-table-wrap { border: 1px solid var(--border); border-radius: 12px; background: var(--or-panel); overflow: hidden; }
  .or-table { width: 100%; border-collapse: collapse; font-size: 14px; }
  .or-table th, .or-table td { height: 44px; padding: 0 14px; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .or-table th { font-weight: 400; font-size: 13.5px; color: var(--muted); }
  .or-table tbody tr { border-top: 1px solid var(--or-hair); }
  .or-table .or-c-name { width: 100%; text-align: left; white-space: normal; }
  .or-table .is-dim { color: var(--muted); }
  .or-table .or-c-acts { padding-left: 0; padding-right: 10px; }
  .or-unit { font-size: 12px; }
  .or-sort { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  .or-sort:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 3px; border-radius: 4px; }
  @media (hover: hover) { .or-sort:hover { color: var(--text); } }
  .or-row { position: relative; }
  @media (hover: hover) { .or-row:hover { background: var(--hover-wash, var(--surface-2)); } }
  .or-model { display: flex; align-items: center; gap: 10px; padding: 6px 0; }
  .or-row-open { display: inline-flex; align-items: center; gap: 10px; min-width: 0; padding: 0; border: 0; background: none; color: var(--text);
    font: 500 14px/19px var(--font); text-align: left; overflow-wrap: anywhere; cursor: pointer; }
  /* The whole row opens the model; its own buttons sit above this. */
  .or-row-open::after { content: ''; position: absolute; inset: 0; }
  .or-row-open:focus-visible { outline: none; }
  .or-row-open:focus-visible::after { outline: 2px solid var(--or-ring); outline-offset: -2px; border-radius: 6px; }
  .or-logo-tile { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--or-hair);
    background: var(--bg); color: var(--text); font: 600 12px/1 var(--font); }
  .or-acts { position: relative; z-index: 1; display: flex; gap: 2px; justify-content: flex-end; }
  .or-act { position: relative; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: none; color: var(--muted); display: grid; place-items: center; cursor: pointer; }
  @media (hover: hover) { .or-act:hover:not(:disabled) { background: var(--btn-fill, var(--surface-2)); color: var(--text); } }
  .or-act:disabled { opacity: .4; cursor: default; }
  .or-act:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -1px; }
  .or-narrow { display: none !important; }
  /* Above the row's own press area, so its explanation shows on hover. */
  .or-shield { position: relative; z-index: 1; flex: none; display: inline-grid; }
  .or-shield.is-strict { color: var(--green-text); }
  .or-shield.is-logs { color: var(--warning-text, var(--warning)); }
  .or-tip { position: fixed; inset: auto; margin: 0; padding: 9px 12px; border: 1px solid var(--border); border-radius: 10px; overflow: visible;
    background: var(--surface); color: var(--muted); box-shadow: 0 6px 20px rgb(0 0 0 / .28); pointer-events: none;
    font: 400 12.5px/1.45 var(--font); text-align: left; white-space: normal; }
  .or-tip strong { display: block; color: var(--text); font-weight: 600; font-size: 13px; }
  .or-shield.is-trains { color: var(--danger-text, var(--danger)); }
  .or-facts dd .or-shield { margin-right: 6px; vertical-align: -3px; }
  .or-facts dd .or-more { display: inline-block; }
  .or-free-tag { flex: none; font-size: 12px; font-weight: 500; line-height: 18px; padding: 0 6px; border-radius: 5px;
    background: color-mix(in srgb, var(--green) 18%, transparent); color: var(--green-text); }
  .or-picked-tag { flex: none; display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; line-height: 18px; padding: 0 6px; border-radius: 5px;
    background: var(--surface-2); color: var(--muted); }
  .or-empty { padding: 26px 18px; text-align: center; color: var(--muted); font-size: 13.5px; line-height: 1.5;
    border: 1px solid var(--border); border-radius: 12px; display: grid; gap: 12px; justify-items: center; }
  .or-showmore { width: 100%; border: 0; border-top: 1px solid var(--or-hair); border-radius: 0; background: none; font-weight: 500; min-height: 44px; }
  .or-showmore:focus-visible { outline-offset: -2px; }
  .or-section { display: grid; gap: 8px; }
  .or-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
  .or-section h2 { margin: 0; font: inherit; }
  .or-section-title { display: inline-flex; align-items: center; gap: 7px; margin: 0; padding: 0; border: 0; background: none; color: var(--text);
    font: 600 14.5px var(--font); letter-spacing: -.005em; cursor: pointer; min-height: 30px; }
  .or-section-title:focus-visible { outline: 2px solid var(--or-ring); outline-offset: 2px; border-radius: 6px; }
  .or-section-title svg { color: var(--muted); transition: transform .15s; }
  .or-section-title[aria-expanded="false"] svg { transform: rotate(-90deg); }
  /* One model's own screen. */
  .or-detail { display: grid; gap: 16px; }
  .or-back { justify-self: start; margin-left: -8px; padding: 0 10px 0 8px; border-color: transparent !important; color: var(--muted); }
  .or-detail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 14px; }
  .or-detail-head .or-logo-tile { width: 44px; height: 44px; border-radius: 10px; font-size: 18px; }
  .or-detail-head .or-logo-tile svg { width: 26px; height: 26px; }
  .or-detail-title { flex: 1 1 220px; min-width: 0; }
  .or-detail-title h1 { display: inline; margin: 0 8px 0 0; font-size: 18px; line-height: 24px; font-weight: 600; letter-spacing: -.015em; overflow-wrap: anywhere; outline: none; }
  .or-detail-title > span { vertical-align: 2px; }
  .or-detail-title p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.45; }
  .or-detail-title code { font-family: var(--mono, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
  .or-detail-desc { margin: 0; max-width: 760px; font-size: 14px; line-height: 1.55; }
  .or-detail-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .or-facts { padding: 0; overflow: hidden; }
  .or-facts h2 { margin: 0; padding: 12px 14px; font-size: 13.5px; font-weight: 400; color: var(--muted); }
  .or-facts dl { margin: 0; }
  .or-facts dl > div { display: flex; justify-content: space-between; gap: 16px; padding: 11px 14px; border-top: 1px solid var(--or-hair); font-size: 14px; line-height: 20px; }
  .or-facts dt { flex: none; color: var(--muted); }
  .or-facts dd { margin: 0; min-width: 0; text-align: right; font-variant-numeric: tabular-nums; }
  /* Filters pop-up: centred on wide screens, a bottom sheet on phones. */
  .or-fsheet { width: min(620px, calc(100% - 32px)); max-width: none; max-height: min(86dvh, 780px); margin: auto; padding: 0;
    border: 1px solid var(--border); border-radius: 14px; background: var(--surface); color: var(--text); overflow: hidden;
    box-shadow: 0 18px 48px rgba(0, 0, 0, .35); }
  .or-fsheet[open] { display: flex; flex-direction: column; }
  .or-fsheet::backdrop { background: rgba(0, 0, 0, .5); }
  .or-fsheet-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 8px 8px 18px; border-bottom: 1px solid var(--border); }
  .or-fsheet-head h2 { margin: 0; font-size: 14.5px; font-weight: 600; }
  .or-icon-btn { width: 32px; height: 32px; border: 0; border-radius: 8px; background: none; color: var(--muted); display: grid; place-items: center; cursor: pointer; }
  @media (hover: hover) { .or-icon-btn:hover { background: var(--hover-wash, var(--surface-2)); color: var(--text); } }
  .or-icon-btn:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -2px; }
  .or-fsheet-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 16px 18px;
    display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 18px 32px; align-content: start; }
  .or-fsheet-body .or-fgroup.is-wide { grid-column: 1 / -1; }
  .or-maker-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); column-gap: 24px; }
  .or-fsheet-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 18px max(10px, var(--mobius-safe-bottom, 0px)); border-top: 1px solid var(--border); }
  @media (max-width: 600px) {
    .or-fsheet { width: 100%; max-height: 88dvh; margin: auto auto 0; border-radius: 14px 14px 0 0; border-bottom: 0; }
    .or-fsheet-body { padding: 14px 16px; }
  }
  @media (pointer: coarse) {
    .or-check, .or-select select, .or-section-title, .or-active { min-height: 44px; }
    .or-icon-btn { width: 44px; height: 44px; }
    .or-more { padding: 12px 0; }
    .or-select select { font-size: 16px; }
    .or-shields .or-shield { width: 44px; height: 44px; }
    .or-sort { min-height: 44px; }
    .or-act { width: 44px; height: 44px; }
  }
  @container or-main (max-width: 640px) {
    .or-wide { display: none !important; }
    .or-narrow { display: inline-flex !important; }
    .or-table th, .or-table td { padding: 0 6px; font-size: 13px; }
    .or-table .or-c-name { padding-left: 10px; }
    .or-table .or-c-acts { padding: 0 4px 0 0; }
    .or-model { flex-wrap: wrap; gap: 2px 8px; }
    .or-row-open { gap: 8px; font-size: 13.5px; }
    .or-model > .or-free-tag { margin-left: 32px; }
    .or-detail-cards { grid-template-columns: minmax(0, 1fr); }
    .or-detail-head > .or-actions { width: 100%; }
  }
  @media (prefers-reduced-motion: reduce) { .or-section-title svg, .or-track, .or-track::before { transition: none; } }
`

export function Check3({ checked, onChange, label, count }) {
  return (
    <label className="or-check">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="or-box" aria-hidden="true">{checked && <Check width={12} height={12} />}</span>
      <span className="or-check-label">{label}</span>
      {count != null && <span className="or-check-n">{count}</span>}
    </label>
  )
}

const sameFilters = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// The vault refuses the catalogue read: retrying can't help, so ask the owner
// for that one read (or point to where they allow it themselves).
function CatalogRefused({ ask, onAllow, onRetry }) {
  const pending = ask === 'pending'
  return (
    <div className="or-empty" role="status">
      <div>{pending
        ? 'Allow the model list in the Möbius card. This list updates by itself.'
        : ask === 'denied' ? 'The request to read OpenRouter\'s model list was declined. To be asked again, press “Let it ask again” in Settings › Keys, then “Allow the model list” here.'
        : 'Möbius isn\'t letting this app read OpenRouter\'s model list yet. It\'s a read-only list; nothing is spent.'}</div>
      <KeySpot name={VAULT_KEY} onAnswered={pending ? onAllow : onRetry} />
      <button type="button" className="or-btn is-strong" onClick={onAllow} disabled={pending}>
        {pending ? <Clock width={16} height={16} /> : <Key width={16} height={16} />}
        {pending ? 'Waiting for your OK…' : 'Allow the model list'}
      </button>
      <div className="or-foot">You can also allow it in Settings › Keys › openrouter, under Used by.</div>
    </div>
  )
}

// A read that failed, where its content would be, with a way to try again.
export function Failed({ message, onRetry }) {
  return (
    <div className="or-empty" role="alert">
      <div className="or-note is-bad"><Warning width={16} height={16} aria-hidden="true" /> {message}</div>
      <button type="button" className="or-btn" onClick={onRetry}><ArrowRotateCw width={16} height={16} /> Try again</button>
    </div>
  )
}

// A pop-up: centred on wide screens, a bottom sheet on phones. Back, Escape, the
// close button and a tap outside all close it. `children` gets `close`. Mount it to open it.
export function Sheet({ title, onClose, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current, opener = document.activeElement
    dialog.showModal()
    let back = window.mobius?.nav?.open('or-sheet', { onBack: () => { back = null; dialog.close() } })
    return () => { back?.close(); opener?.focus?.() }
  }, [])
  const close = () => ref.current.close()
  return (
    <dialog ref={ref} className="or-fsheet" aria-labelledby="or-fsheet-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="or-fsheet-head">
        <h2 id="or-fsheet-title">{title}</h2>
        <button type="button" className="or-icon-btn" onClick={close} aria-label={`Close ${title.toLowerCase()}`}><X width={18} height={18} /></button>
      </div>
      {children(close)}
    </dialog>
  )
}

// The filter pop-up. Filters apply as they change; the footer shows the result.
function FilterSheet({ open, onClose, filters, setFilters, toggle, pool, makers, shown }) {
  const [showAllMakers, setShowAllMakers] = useState(false)
  if (!open) return null
  const countIn = (test) => pool.filter(test).length
  const shownMakers = showAllMakers ? makers : makers.slice(0, 12)
  return (
    <Sheet title="Filters" onClose={onClose}>{(close) => <>
      <div className="or-fsheet-body">
        <div className="or-fgroup" role="group" aria-labelledby="or-f-in">
          <h3 className="or-fgroup-title" id="or-f-in">Reads</h3>
          {INPUTS.map((i) => (
            <Check3 key={i.id} label={i.label} count={countIn((c) => c.inputs.includes(i.id))}
              checked={filters.inputs.includes(i.id)} onChange={() => toggle('inputs', i.id)} />
          ))}
        </div>
        <div className="or-fgroup" role="group" aria-labelledby="or-f-feat">
          <h3 className="or-fgroup-title" id="or-f-feat">Features</h3>
          {FEATURES.map((x) => (
            <Check3 key={x.id} label={x.label} count={countIn(x.test)}
              checked={filters.features.includes(x.id)} onChange={() => toggle('features', x.id)} />
          ))}
        </div>
        <div className="or-fgroup">
          <h3 className="or-fgroup-title"><label htmlFor="or-f-ctx">Context</label><span>{contextStopLabel(filters.context)}</span></h3>
          <input id="or-f-ctx" className="or-range" type="range" min={0} max={CONTEXT_STOPS.length - 1} step={1} value={filters.context}
            aria-valuetext={filters.context ? `At least ${contextStopLabel(filters.context)}` : 'Any size'}
            onChange={(e) => setFilters((f) => ({ ...f, context: Number(e.target.value) }))} />
          <div className="or-range-ends" aria-hidden="true"><span>Any</span><span>1M+</span></div>
        </div>
        <div className="or-fgroup">
          <h3 className="or-fgroup-title"><label htmlFor="or-f-price">Input price / 1M</label><span>{priceStopLabel(filters.price)}</span></h3>
          <input id="or-f-price" className="or-range" type="range" min={0} max={PRICE_STOPS.length - 1} step={1} value={filters.price}
            aria-valuetext={filters.price === 0 ? 'Free only' : filters.price === PRICE_STOPS.length - 1 ? 'Any price' : `Up to ${priceStopLabel(filters.price)} per million`}
            onChange={(e) => setFilters((f) => ({ ...f, price: Number(e.target.value) }))} />
          <div className="or-range-ends" aria-hidden="true"><span>Free</span><span>Any</span></div>
        </div>
        <div className="or-fgroup is-wide" role="group" aria-labelledby="or-f-maker">
          <h3 className="or-fgroup-title" id="or-f-maker">Makers</h3>
          <div className="or-maker-list">
            {shownMakers.map((m) => (
              <Check3 key={m.key} label={m.label} count={m.n}
                checked={filters.makers.includes(m.key)} onChange={() => toggle('makers', m.key)} />
            ))}
          </div>
          {makers.length > 12 && (
            <button type="button" className="or-more" onClick={() => setShowAllMakers((v) => !v)}>
              {showAllMakers ? 'Show fewer' : `Show all ${makers.length}`}
            </button>
          )}
        </div>
      </div>
      <div className="or-fsheet-foot">
        <button type="button" className="or-btn is-ghost" onClick={() => setFilters(NO_FILTERS)} disabled={sameFilters(filters, NO_FILTERS)}>Clear all</button>
        <button type="button" className="or-btn" onClick={close}>
          Show {shown} {shown === 1 ? 'model' : 'models'}
        </button>
      </div>
    </>}</Sheet>
  )
}

export function ModelsPage({ catalog, models, defaultModel, connected, canPick, saving, modelsError, onRetryModels, catalogState, catalogError, onRetryCatalog,
  catalogAsk, onAllowCatalog, onAdd, onRemove, onConnect,
  openId, onOpen, onBack, retention, stats, askStats }) {
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [sort, setSort] = useState(NEWEST)
  const [filters, setFilters] = useState(NO_FILTERS)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [freeOnly, setFreeOnly] = useState(false)
  const [privacy, setPrivacy] = useState('')   // a shield's level, or '' for any
  const [mineOpen, setMineOpen] = useState(true)
  const [mineSort, setMineSort] = useState(null)   // null: the picker's order
  const [moreOpen, setMoreOpen] = useState(true)
  const [limit, setLimit] = useState(PAGE_SIZE)

  const byId = useMemo(() => Object.fromEntries(catalog.map((m) => [m.id, m])), [catalog])
  const picked = models || []
  const pickedIds = useMemo(() => new Set(picked.map((m) => m.id)), [picked])
  const full = picked.length >= MAX_MODELS

  const [roomy, setRoomy] = useState(false)
  const widthWatch = useRef(null)
  const watchWidth = useCallback((page) => {
    widthWatch.current?.disconnect()
    widthWatch.current = page && window.ResizeObserver ? new ResizeObserver(([entry]) => setRoomy(entry.contentRect.width >= ROOMY)) : null
    widthWatch.current?.observe(page)
  }, [])
  const columns = roomy ? COLUMNS : COLUMNS.filter((col) => !col.live)
  // Sorting by a column that no longer fits would order the list by something unseen.
  const fits = (by) => columns.some((col) => col.key === by?.key)
  const order = fits(sort) ? sort : NEWEST
  const mineOrder = fits(mineSort) ? mineSort : null

  const plainCards = useMemo(() => catalog.filter(usable).map((m) => cardModel(m)), [catalog])
  const allCards = useMemo(() => plainCards.map((c) => withLive(c, retention, stats)), [plainCards, retention, stats])
  const pickedCards = useMemo(() => picked.map((row) => withLive(cardModel(byId[row.id], row), retention, stats)), [picked, byId, retention, stats])
  // What the filters act on and count: the catalogue minus your models,
  // which the filters never narrow.
  const pool = useMemo(() => allCards.filter((c) => !pickedIds.has(c.id)), [allCards, pickedIds])

  const makers = useMemo(() => {
    const counts = new Map()
    for (const c of pool) {
      const cur = counts.get(c.makerKey) || { key: c.makerKey, label: c.maker, n: 0 }
      cur.n += 1; counts.set(c.makerKey, cur)
    }
    return [...counts.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
  }, [pool])

  const tokenKey = deferredQuery.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ')
  // The search covers both sections; the filters only the catalogue.
  const matchesSearch = useMemo(() => {
    const tokens = tokenKey ? tokenKey.split(' ') : []
    return (c) => !tokens.length || tokens.every((t) => `${c.label} ${c.id} ${c.maker}`.toLowerCase().includes(t))
  }, [tokenKey])
  const matches = useMemo(() => {
    const f = filters
    const maxPrice = PRICE_STOPS[f.price]
    return (c) => {
      if (!matchesSearch(c)) return false
      if (freeOnly && !c.free) return false
      if (privacy && c.privacy.level !== privacy) return false
      if (f.inputs.some((i) => !c.inputs.includes(i))) return false
      if (f.features.some((id) => !FEATURES.find((x) => x.id === id).test(c))) return false
      if (f.makers.length && !f.makers.includes(c.makerKey)) return false
      if (f.context && c.context < CONTEXT_STOPS[f.context]) return false
      if (maxPrice !== Infinity && !(c.free || (!Number.isNaN(c.price) && c.price * 1e6 <= maxPrice))) return false
      return true
    }
  }, [matchesSearch, filters, freeOnly, privacy])

  // Unsorted, your models keep the picker's order, after the one Möbius falls back to.
  const mine = useMemo(() => pickedCards.filter(matchesSearch)
    .sort(mineOrder ? comparator(mineOrder) : (a, b) => (b.id === defaultModel) - (a.id === defaultModel)), [pickedCards, matchesSearch, defaultModel, mineOrder])
  const others = useMemo(() => {
    return allCards.filter((c) => !pickedIds.has(c.id) && matches(c)).sort(comparator(order))
  }, [allCards, pickedIds, matches, order])
  const otherTotal = allCards.filter((c) => !pickedIds.has(c.id)).length

  // A new search, filter or sort shows its results from the top.
  useEffect(() => { setLimit(PAGE_SIZE); setMoreOpen(true) }, [deferredQuery, filters, freeOnly, privacy, sort])

  const toggle = (key, value) => setFilters((f) => ({ ...f, [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value] }))
  const active = [
    ...filters.inputs.map((i) => ({ label: `Reads ${INPUTS.find((x) => x.id === i).label.toLowerCase()}`, clear: () => toggle('inputs', i) })),
    ...filters.features.map((id) => ({ label: FEATURES.find((x) => x.id === id).label, clear: () => toggle('features', id) })),
    ...filters.makers.map((k) => ({ label: makers.find((m) => m.key === k)?.label || k, clear: () => toggle('makers', k) })),
    ...(filters.context ? [{ label: `${contextStopLabel(filters.context)} context`, clear: () => setFilters((f) => ({ ...f, context: 0 })) }] : []),
    ...(filters.price !== NO_FILTERS.price ? [{ label: filters.price === 0 ? 'Free input' : `Input up to ${priceStopLabel(filters.price)}/M`, clear: () => setFilters((f) => ({ ...f, price: NO_FILTERS.price })) }] : []),
  ]
  const narrowed = tokenKey !== '' || active.length > 0 || freeOnly || privacy !== ''
  const clearAll = () => { setQuery(''); setFreeOnly(false); setPrivacy(''); setFilters(NO_FILTERS) }

  const table = (rows, label, sorting) => (
    <ModelTable label={label} columns={columns} {...sorting}>
      {rows.map((c) => (
        <ModelRow key={c.id} c={c} roomy={roomy} picked={pickedIds.has(c.id)}
          editable={connected && canPick} saving={saving} full={full} onlyOne={picked.length <= 1}
          onOpen={() => onOpen(c.id)} onAdd={() => onAdd(byId[c.id])} onRemove={() => onRemove(c.id)} />
      ))}
    </ModelTable>
  )

  // An open model takes the list's place; this page keeps its search, filters
  // and sort meanwhile. One that is no longer listed anywhere goes back.
  const opened = openId ? pickedCards.find((c) => c.id === openId) || allCards.find((c) => c.id === openId) : null
  // Prices and zero retention are known for every model at once; the rest is read
  // model by model, so only sorting or filtering by it asks about them all.
  const sortsLive = columns.some((col) => col.live && col.key === order.key)
  const filtersLive = privacy === 'logs' || privacy === 'trains'
  const unshielded = (c) => retention.state === 'ok' && c.privacy.level === 'none'
  const visible = [...(mineOpen ? mine : []), ...(moreOpen ? others.slice(0, limit) : [])]
  const wanted = opened ? [opened] : [
    ...(roomy ? visible : visible.filter(unshielded)),
    ...(sortsLive ? others : []),
    ...(filtersLive ? pool.filter(unshielded) : []),
  ]
  const asking = [...new Set(wanted)].filter((c) => c.slug && !c.varies)
  const askingIds = asking.map((c) => c.id).join(' ')
  useEffect(() => { if (askingIds) askStats(asking) }, [askingIds, askStats])
  const checking = sortsLive || filtersLive ? asking.filter((c) => !c.stats).length : 0
  const unchecked = sortsLive || filtersLive ? asking.filter((c) => c.stats?.failed).length : 0
  const gone = Boolean(openId && !opened)
  useEffect(() => { if (gone) onBack() }, [gone])
  if (opened) {
    return (
      <ModelDetail key={openId} c={opened} picked={pickedIds.has(openId)}
        editable={connected && canPick} saving={saving} full={full} onlyOne={picked.length <= 1} onBack={onBack}
        onAdd={() => onAdd(byId[openId])} onRemove={() => onRemove(openId)} />
    )
  }

  return (
    <div className="or-wrap is-wide" ref={watchWidth}>
      <header className="or-page-head or-mhead">
        <h1>Models</h1>
        <p>{canPick
          ? `Your Möbius model picker holds up to ${MAX_MODELS} OpenRouter models. Search the catalogue to add more; only models that can use tools are listed, since Möbius chats need them.`
          : 'These OpenRouter models are in your Möbius model picker. Browse the rest of the catalogue below; only models that can use tools are listed, since Möbius chats need them.'}</p>
      </header>

      <div className="or-mtools">
        <label className="or-search">
          <Search width={16} height={16} aria-hidden="true" />
          <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
            placeholder="Search models, makers or ids" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search models" />
          {query && <button type="button" className="or-search-clear" onClick={() => setQuery('')} aria-label="Clear search"><X width={16} height={16} /></button>}
        </label>
        <button type="button" className="or-btn is-ghost or-switch" role="switch" aria-checked={freeOnly} disabled={!connected}
          onClick={() => setFreeOnly((on) => !on)}>
          Free <span className="or-track" aria-hidden="true" />
        </button>
        {/* One shield at a time; pressing it again shows every model. */}
        <div className="or-shields" role="group" aria-label="Data retention"
          title={retention.state === 'failed' ? 'Couldn\'t load OpenRouter\'s privacy list' : undefined}>
          {Object.entries(SHIELDS).map(([level, { name }]) => (
            <button key={level} type="button" aria-label={name} aria-pressed={privacy === level} disabled={!connected || retention.state !== 'ok'}
              onClick={() => setPrivacy((on) => on === level ? '' : level)}><Shield level={level} /></button>
          ))}
        </div>
        <button type="button" className="or-btn or-filter-toggle" aria-haspopup="dialog" aria-pressed={active.length > 0}
          onClick={() => setFiltersOpen(true)} aria-label={active.length ? `Filters, ${active.length} on` : 'Filters'}>
          <Filter width={16} height={16} /> Filters {active.length > 0 && <span className="or-tab-n">{active.length}</span>}
        </button>
      </div>
      {active.length > 0 && (
        <div className="or-results-head">
          {active.map((a) => (
            <button key={a.label} type="button" className="or-active" onClick={a.clear} aria-label={`Remove filter ${a.label}`}>
              {a.label} <X width={14} height={14} aria-hidden="true" />
            </button>
          ))}
          {active.length > 1 && <button type="button" className="or-more" onClick={() => setFilters(NO_FILTERS)}>Clear all</button>}
        </div>
      )}

      <section className="or-section" aria-labelledby="or-mine-h">
        <div className="or-section-head">
          <h2><button type="button" id="or-mine-h" className="or-section-title" aria-expanded={mineOpen} aria-controls="or-mine" onClick={() => setMineOpen((v) => !v)}>
            <ChevronDown width={14} height={14} aria-hidden="true" /> My models
            {models && <span className="or-tab-n">{tokenKey ? `${mine.length} of ${picked.length}` : canPick ? `${picked.length} of ${MAX_MODELS}` : picked.length}</span>}
          </button></h2>
          {connected && canPick && mineOpen && picked.length > 1 && <SortMenu label="Sort my models" columns={columns} sort={mineOrder} onSort={setMineSort} unsorted="Picker order" />}
        </div>
        {mineOpen && (
          <div id="or-mine" className="or-section">
            {modelsError && <Failed message={`Couldn't read your Möbius model list. ${modelsError}`} onRetry={onRetryModels} />}
            {!models ? (!modelsError && <div className="or-empty" role="status">Loading your models…</div>)
              : !picked.length ? <div className="or-empty">No OpenRouter models are in your Möbius model picker.</div>
              : mine.length ? <div className="or-table-wrap">{table(mine, 'My models', { sort: mineOrder, onSort: setMineSort, resets: true })}</div>
              : <div className="or-empty">None of your models match.</div>}
          </div>
        )}
      </section>

      <section className="or-section" aria-labelledby="or-all-h">
        <div className="or-section-head">
          <h2><button type="button" id="or-all-h" className="or-section-title" aria-expanded={moreOpen} aria-controls="or-all" onClick={() => setMoreOpen((v) => !v)}>
            <ChevronDown width={14} height={14} aria-hidden="true" /> More on OpenRouter
            {connected && catalog.length > 0 && <span className="or-tab-n">{narrowed ? `${others.length} of ${otherTotal}` : otherTotal}</span>}
          </button></h2>
          {connected && moreOpen && (
            <SortMenu label="Sort models" columns={columns} sort={order} onSort={setSort} />
          )}
        </div>
        {moreOpen && (
          <div id="or-all" className="or-section">
            {(checking > 0 || unchecked > 0) && (
              <div className="or-foot" role="status">
                {checking > 0 ? `Checking ${checking} more ${checking === 1 ? 'model' : 'models'}…`
                  : `${unchecked} ${unchecked === 1 ? 'model' : 'models'} couldn't be checked, so this list may be incomplete.`}
              </div>
            )}
            {!connected ? (
              <div className="or-empty">
                <div>Connect your OpenRouter key to search all of OpenRouter's models.</div>
                <button type="button" className="or-btn is-strong" onClick={onConnect}>Go to connection</button>
              </div>
            ) : catalogState === 'refused' ? (
              <CatalogRefused ask={catalogAsk} onAllow={onAllowCatalog} onRetry={onRetryCatalog} />
            ) : catalogState === 'error' ? (
              <Failed message={`Couldn't load OpenRouter's models. ${catalogError}`} onRetry={onRetryCatalog} />
            ) : catalogState !== 'ok' ? (
              <div className="or-empty" role="status">Loading OpenRouter's models…</div>
            ) : !catalog.length ? (
              <div className="or-empty">
                <div>OpenRouter listed no models.</div>
                <button type="button" className="or-btn" onClick={onRetryCatalog}><ArrowRotateCw width={16} height={16} /> Try again</button>
              </div>
            ) : !others.length && checking > 0 ? null : !others.length ? (
              <div className="or-empty">
                <div>No models match{query ? ` “${query.trim()}”` : ''}{active.length || freeOnly || privacy ? ' with these filters' : ''}.</div>
                {narrowed && <button type="button" className="or-btn" onClick={clearAll}>Clear search and filters</button>}
              </div>
            ) : (
              <div className="or-table-wrap">
                {table(others.slice(0, limit), 'More on OpenRouter', { sort: order, onSort: setSort })}
                {others.length > limit && (
                  <button type="button" className="or-btn or-showmore" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                    Show {Math.min(PAGE_SIZE, others.length - limit)} more
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <FilterSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} setFilters={setFilters} toggle={toggle}
        pool={pool} makers={makers} shown={others.length} />
    </div>
  )
}

// Sorting on narrow windows, where not every column has a heading to press.
// `unsorted` names the list's own order, for a list that has one.
function SortMenu({ label, columns, sort, onSort, unsorted }) {
  return (
    <label className="or-select or-narrow">
      <select value={sort ? `${sort.key} ${sort.dir}` : ''} aria-label={label}
        onChange={(e) => { const [key, dir] = e.target.value.split(' '); onSort(key ? { key, dir: Number(dir) } : null) }}>
        {unsorted && <option value="">{unsorted}</option>}
        {[...columns].reverse().flatMap(({ key, dir, orders }) => [dir, -dir].map((d) => (
          <option key={`${key} ${d}`} value={`${key} ${d}`}>{orders[d > 0 ? 0 : 1]}</option>
        )))}
      </select>
      <ChevronDown width={14} height={14} aria-hidden="true" />
    </label>
  )
}

// The column headings over model rows; they sort the list. A list with an order
// of its own (`resets`) returns to it on the third press of one heading.
function ModelTable({ label, columns, sort, onSort, resets, children }) {
  return (
    <table className="or-table" aria-label={label}>
      <thead>
        <tr>
          {columns.map((col) => {
            const on = sort?.key === col.key
            const Arrow = on && sort.dir > 0 ? ArrowUp : ArrowDown
            const text = <span>{col.label}{col.unit && <span className="or-unit"> {col.unit}</span>}</span>
            return (
              <th key={col.key} scope="col" className={col.key === 'name' ? 'or-c-name' : col.wide ? 'or-wide' : undefined}
                title={col.hint} aria-sort={on ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                <button type="button" className="or-sort"
                  onClick={() => onSort(resets && on && sort.dir !== col.dir ? null : { key: col.key, dir: on ? -sort.dir : col.dir })}>
                  {on && <Arrow width={14} height={14} aria-hidden="true" />}{text}
                </button>
              </th>
            )
          })}
          <th scope="col" className="or-c-acts"><span className="or-sr">Actions</span></th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  )
}

const money = (c, v) => !Number.isNaN(v) ? perMillion(v) : c.varies ? 'Varies' : '—'
const releasedOn = (c) => c.created ? released.format(c.created * 1000) : undefined
// Days ago within a month, months ago within a year, then the date itself.
function releasedAgo(c) {
  if (!c.created) return '—'
  const then = new Date(c.created * 1000), now = new Date()
  const months = (now.getFullYear() - then.getFullYear()) * 12 + now.getMonth() - then.getMonth() - (now.getDate() < then.getDate() ? 1 : 0)
  if (months >= 12) return releasedOn(c)
  if (months >= 1) return `${months} m ago`
  const midnight = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000)
  return days > 0 ? `${days} d ago` : 'Today'
}

// A model whose best providers keep prompts only to prevent abuse has no shield;
// its Privacy line says so.
const SHIELDS = {
  strict: { name: 'Zero data retention', text: 'At least one provider doesn\'t keep your prompts or train on them.' },
  logs: { name: 'Prompts may be kept', text: 'Providers may keep your prompts, but at least one doesn\'t train on them.' },
  trains: { name: 'May train on prompts', text: 'Your prompts may be used for training. Avoid sending anything private.' },
}

// OpenRouter's privacy mark: a plain shield, or one with an exclamation mark
// where prompts are logged or trained on. The icon set only has shields with
// a sign inside, and the one with a check means "Verified" on OpenRouter.
// Pointing at it explains it; the explanation is in the browser's top layer
// because the table clips what sticks out of it.
const TIP_WIDTH = 250, TIP_ROOM = 120
function Shield({ level }) {
  const [place, setPlace] = useState(null)
  const tip = useRef(null)
  useLayoutEffect(() => { if (place) tip.current?.showPopover?.() }, [place])
  const shield = SHIELDS[level]
  if (!shield) return null
  const show = (e) => {
    if (e.pointerType === 'touch') return   // a tap opens the model, whose Privacy line explains it
    const box = e.currentTarget.getBoundingClientRect()
    const left = Math.max(8, Math.min(box.left + box.width / 2 - TIP_WIDTH / 2, window.innerWidth - TIP_WIDTH - 8))
    setPlace(box.bottom + TIP_ROOM > window.innerHeight
      ? { left, bottom: window.innerHeight - box.top + 8 }
      : { left, top: box.bottom + 8 })
  }
  return (
    <span className={`or-shield is-${level}`} role="img" aria-label={`${shield.name}. ${shield.text}`}
      onPointerEnter={show} onPointerLeave={() => setPlace(null)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l7.5 2.6v6c0 4.6-3.1 7.9-7.5 9.6-4.4-1.7-7.5-5-7.5-9.6v-6z" />
        {(level === 'logs' || level === 'trains') && <path d="M12 8v4.5M12 16v.01" strokeLinecap="round" />}
      </svg>
      {place && (
        <span ref={tip} className="or-tip" popover="manual" style={{ width: TIP_WIDTH, ...place }}>
          <strong>{shield.name}</strong>{shield.text}
        </span>
      )}
    </span>
  )
}

// A figure read apart from the catalogue: '…' until it is, '—' when there is none.
const live = (c, value, show) => !Number.isNaN(value) ? show(value) : c.stats || c.varies || !c.slug ? '—' : '…'
// Rounded down, so only a day without a failure reads 100%.
const percent = (v) => `${Math.floor(v * 10 + 1e-6) / 10}%`

function ModelRow({ c, roomy, picked, editable, saving, full, onlyOne, onOpen, onAdd, onRemove }) {
  const dimmed = (v) => Number.isNaN(v) ? 'is-dim' : undefined
  return (
    <tr className="or-row">
      <td className="or-c-name">
        <div className="or-model">
          <button type="button" className="or-row-open" data-model={c.id} onClick={onOpen}>
            <MakerLogo makerKey={c.makerKey} maker={c.maker} />
            <span>{c.label}</span>
            <Shield level={c.privacy.level} />
          </button>
          {c.free && <span className="or-free-tag">Free</span>}
        </div>
      </td>
      <td className={dimmed(c.price)}>{money(c, c.price)}</td>
      <td className={dimmed(c.out)}>{money(c, c.out)}</td>
      {roomy && <td className={dimmed(c.speed)}>{live(c, c.speed, Math.round)}</td>}
      {roomy && <td className={dimmed(c.uptime)}>{live(c, c.uptime, percent)}</td>}
      <td className="or-wide is-dim">{tokens(c.context)}</td>
      <td className="or-wide is-dim" title={releasedOn(c)}>{releasedAgo(c)}</td>
      <td className="or-c-acts">
        <div className="or-acts">
          {editable && picked && (
            <button type="button" className="or-act" onClick={onRemove} disabled={saving || onlyOne} title="Remove" aria-label={`Remove ${c.label} from your picker`}>
              <Trash width={16} height={16} />
            </button>
          )}
          {editable && !picked && (
            <button type="button" className="or-act" onClick={onAdd} disabled={full || saving || !c.known} title={full ? 'Picker full' : 'Add'} aria-label={`Add ${c.label} to your picker`}>
              <Plus width={16} height={16} />
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

function Facts({ title, rows }) {
  return (
    <section className="or-card or-facts" aria-label={title}>
      <h2>{title}</h2>
      <dl>{rows.filter(Boolean).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    </section>
  )
}

const EFFORT_NAMES = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
const KIND_NAMES = { text: 'Text', image: 'Images', file: 'Files', audio: 'Audio', video: 'Video' }
const kinds = (list) => Object.keys(KIND_NAMES).filter((k) => list.includes(k)).map((k) => KIND_NAMES[k]).join(', ')

// How many of a model's providers keep nothing, with a way to insist on them.
function Privacy({ c }) {
  const { state, level, providers, policy } = c.privacy
  const listed = providers[level]?.size || 0
  const counted = listed || policy?.count || 0
  const total = (listed ? c.stats?.providers : policy?.total) || 0   // 0 until known; the line reads fine without it
  const some = `${counted}${total >= counted ? ` of ${total}` : ''} ${(total >= counted ? total : counted) === 1 ? 'provider' : 'providers'}`
  const text = c.varies ? 'Depends on the model used'
    : state === 'loading' ? 'Checking…'
    : state === 'failed' ? 'Couldn\'t be checked'
    : level === 'strict' ? `Zero data retention at ${some}`
    : level === 'safety' ? `No zero data retention. Kept only to prevent abuse at ${some}`
    : level === 'logs' ? `Prompts may be kept, but not used for training, at ${some}`
    : level === 'trains' ? `Prompts may be used for training at ${some}`
    : level === 'unreported' ? 'Its providers haven\'t reported what they do with prompts'
    : 'No provider listed with zero data retention'
  return (
    <>
      <Shield level={level} />{text}
      <br />
      <a className="or-more" href="https://openrouter.ai/settings/privacy" target="_blank" rel="noopener noreferrer">Privacy settings on OpenRouter</a>
    </>
  )
}

// One model's own screen: everything the app knows about it, and its actions.
function ModelDetail({ c, picked, editable, saving, full, onlyOne, onBack, onAdd, onRemove }) {
  const efforts = c.efforts.filter((level) => EFFORT_NAMES[level])
  const recent = (value, show) => !Number.isNaN(value) ? show(value)
    : c.varies ? 'Depends on the model used' : c.stats || !c.slug ? 'No recent figures' : 'Checking…'
  const features = [c.params.includes('structured_outputs') && 'Structured outputs', c.open && 'Open weights'].filter(Boolean)
  return (
    <article className="or-wrap or-detail" aria-labelledby="or-detail-h">
      <button type="button" className="or-btn is-ghost or-back" onClick={onBack}><ArrowLeft width={16} height={16} /> Models</button>
      <header className="or-detail-head">
        <MakerLogo makerKey={c.makerKey} maker={c.maker} />
        <div className="or-detail-title">
          <h1 id="or-detail-h" tabIndex={-1}>{c.label}</h1>
          {c.free && <span className="or-free-tag">Free</span>}
          <p>{c.maker} · <code>{c.id}</code></p>
        </div>
        <div className="or-actions">
          {editable && !picked && (
            <button type="button" className="or-btn" onClick={onAdd} disabled={full || saving || !c.known}><Plus width={16} height={16} /> {full ? 'Picker full' : 'Add'}</button>
          )}
          {editable && picked && (
            <button type="button" className="or-btn is-ghost" onClick={onRemove} disabled={saving || onlyOne}><Trash width={16} height={16} /> Remove</button>
          )}
          <a className="or-btn is-ghost" href={`https://openrouter.ai/${c.id}`} target="_blank" rel="noopener noreferrer">OpenRouter <ArrowUpRight width={14} height={14} /></a>
        </div>
      </header>
      {c.description && <p className="or-detail-desc">{c.description}</p>}
      <div className="or-detail-cards">
        <Facts title="Price per million tokens" rows={[
          ['Input', money(c, c.price)],
          ['Output', money(c, c.out)],
          !Number.isNaN(c.cached) && ['Cached input', perMillion(c.cached)],
          !Number.isNaN(c.cacheWrite) && ['Saving to cache', perMillion(c.cacheWrite)],
          // Some models cost more once the prompt passes a size.
          ...c.longPrompts.map((o) => [`Prompts over ${tokens(o.from)}`, `${money(c, o.price)} in, ${money(c, o.out)} out`]),
        ]} />
        <Facts title="About this model" rows={[
          ['Speed', recent(c.speed, (v) => `${Math.round(v)} tokens per second`)],
          ['Uptime', recent(c.uptime, (v) => `${percent(v)} over the last day`)],
          ['Context', c.context ? `${tokens(c.context)} tokens` : '—'],
          c.maxOutput > 0 && ['Longest reply', `${tokens(c.maxOutput)} tokens`],
          c.created > 0 && ['Released', <span title={releasedOn(c)}>{releasedAgo(c)}</span>],
          ['Reads', kinds(c.inputs)],
          c.known && ['Writes', kinds(c.outputs)],
          ['Reasoning', efforts.length ? efforts.map((level) => EFFORT_NAMES[level]).join(', ') : 'No'],
          features.length > 0 && ['Also', features.join(', ')],
          ['Privacy', <Privacy c={c} />],
        ]} />
      </div>
    </article>
  )
}
