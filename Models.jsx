import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRotateCw, Check, ChevronDown, Clock, Key, Filter, Plus, Search, Star, StarFilled, Trash, Undo, Warning, X } from '@openai/apps-sdk-ui/components/Icon'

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
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: n < 10 ? 2 : 0 }).format(n)
}
export const contextLabel = (n) => !n ? '' : n >= 1e6 ? `${Math.round(n / 1e5) / 10}M context` : `${Math.round(n / 1000)}K context`
const windowOf = (m) => Math.min(m.context_length || 0, m.top_provider?.context_length || m.context_length || 0)

// Only models that can call tools run in Möbius chats.
export const usable = (m) => (m.supported_parameters || []).includes('tools') && WIRE_ID.test(m.id)

// The makers whose newest models a fresh install starts with.
const STARTER_MAKERS = new Set(['openai', 'anthropic', 'google', 'deepseek', 'qwen', 'moonshotai', 'z-ai', 'x-ai', 'minimax', 'mistralai', 'nvidia'])
export const STARTER_COUNT = 3

// The newest tool-capable models from those makers, newest first. Variants
// (`:free`, `:batch`…) and `~` always-latest aliases are left out, so each
// pick is a distinct model.
export function newestModels(catalog, count = STARTER_COUNT) {
  return catalog
    .filter((m) => usable(m) && !m.id.includes(':') && STARTER_MAKERS.has(m.id.split('/')[0]))
    .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
    .slice(0, count)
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

// One shape for both a live catalogue row and a picker row Möbius offers
// without catalogue details (before the key is connected).
function cardModel(m, row) {
  if (m) {
    const inputs = m.architecture?.input_modalities || ['text']
    return {
      id: m.id, label: entryFromCatalog(m).label, maker: makerName(m), makerKey: makerKey(m.id),
      description: plain(m.description), created: m.created || 0, context: windowOf(m),
      price: Number(m.pricing?.prompt ?? NaN), out: Number(m.pricing?.completion ?? NaN), pricing: m.pricing,
      free: isFree(m.id, m.pricing), inputs, outputs: m.architecture?.output_modalities || ['text'],
      params: m.supported_parameters || [], open: !!m.is_open_weight, known: true,
    }
  }
  return {
    id: row.id, label: row.label, maker: MAKERS[makerKey(row.id)] || makerKey(row.id), makerKey: makerKey(row.id),
    description: '', created: 0, context: row.context_window || 0, price: NaN, out: NaN, pricing: null,
    free: row.id.endsWith(':free'), inputs: row.input_modalities || ['text'], outputs: ['text'],
    params: (row.effort_levels || []).some((e) => e !== 'none') ? ['reasoning'] : [], open: false, known: false,
  }
}

const INPUTS = [
  { id: 'image', label: 'Image' }, { id: 'file', label: 'File' },
  { id: 'audio', label: 'Audio' }, { id: 'video', label: 'Video' },
]
const FEATURES = [
  { id: 'free', label: 'Free', test: (c) => c.free },
  { id: 'reasoning', label: 'Reasoning', test: (c) => c.params.includes('reasoning') },
  { id: 'structured', label: 'Structured outputs', test: (c) => c.params.includes('structured_outputs') },
  { id: 'open', label: 'Open weights', test: (c) => c.open },
]
const CONTEXT_STOPS = [0, 32_000, 128_000, 200_000, 400_000, 1_000_000]
const contextStopLabel = (i) => i === 0 ? 'Any' : CONTEXT_STOPS[i] >= 1e6 ? '1M+' : `${CONTEXT_STOPS[i] / 1000}K+`
const PRICE_STOPS = [0, 0.1, 0.5, 1, 3, 10, Infinity]  // most per million input tokens
const priceStopLabel = (i) => i === 0 ? 'Free' : i === PRICE_STOPS.length - 1 ? 'Any' : `$${PRICE_STOPS[i]}`
const SORTS = [
  { id: 'newest', label: 'Newest' },
  { id: 'price-asc', label: 'Price: low to high' },
  { id: 'price-desc', label: 'Price: high to low' },
  { id: 'context', label: 'Context: largest first' },
  { id: 'name', label: 'Name A–Z' },
]
const PAGE_SIZE = 40
const NO_FILTERS = { inputs: [], features: [], makers: [], context: 0, price: PRICE_STOPS.length - 1 }

const priceKey = (c, dir) => Number.isNaN(c.price) ? (dir > 0 ? Infinity : -Infinity) : c.price

export const MODELS_CSS = `
  .or-mhead p { margin: 0; color: var(--muted); font-size: 15px; line-height: 1.5; max-width: 640px; }
  .or-tabs { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .or-tab-n { font-size: 12px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
  .or-mtools { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .or-mtools .or-search { flex: 1 1 260px; }
  .or-select { position: relative; display: inline-flex; align-items: center; }
  .or-select select { appearance: none; min-height: 46px; padding: 0 36px 0 12px; border-radius: 12px; border: 1px solid var(--border);
    background: var(--surface-2); color: var(--text); font: 500 15px var(--font); cursor: pointer; }
  .or-select select:focus-visible { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: 1px; }
  .or-select svg { position: absolute; right: 10px; pointer-events: none; color: var(--muted); }
  .or-filter-toggle .or-tab-n { color: var(--text); }
  .or-fgroup { display: grid; gap: 8px; }
  .or-fgroup-title { font-size: 12px; font-weight: 650; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; margin: 0;
    display: flex; justify-content: space-between; align-items: baseline; }
  .or-fgroup-title span { text-transform: none; letter-spacing: 0; color: var(--text); font-weight: 600; font-size: 13px; }
  .or-check { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 8px; margin: 0 -8px; border-radius: 9px;
    cursor: pointer; font-size: 14px; }
  @media (hover: hover) { .or-check:hover { background: var(--surface-2); } }
  .or-check input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .or-box { width: 18px; height: 18px; border-radius: 5px; border: 1.5px solid var(--muted); flex: none; display: grid; place-items: center; }
  .or-check input:checked + .or-box { background: var(--strong-fill, var(--text)); border-color: var(--strong-fill, var(--text)); color: var(--strong-fg, var(--bg)); }
  .or-check input:focus-visible + .or-box { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: 2px; }
  .or-check-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .or-check-n { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .or-range { width: 100%; accent-color: var(--accent); min-height: 28px; cursor: pointer; }
  .or-range-ends { display: flex; justify-content: space-between; color: var(--muted); font-size: 12px; margin-top: -4px; }
  .or-more { justify-self: start; border: 0; background: none; color: var(--text); font: 600 13px var(--font); padding: 6px 0; cursor: pointer;
    text-decoration: underline; text-underline-offset: 2px; }
  .or-more:focus-visible { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: 2px; border-radius: 4px; }
  .or-results-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 36px; margin-bottom: 10px; }
  .or-results-count { font-size: 14px; color: var(--muted); margin-right: 4px; font-variant-numeric: tabular-nums; }
  .or-results-count strong { color: var(--text); }
  .or-active { min-height: 32px; padding: 0 8px 0 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface);
    color: var(--text); font: 500 13px var(--font); display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .or-active:focus-visible { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: 1px; }
  .or-cards { display: grid; gap: 8px; }
  .or-mcard { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; padding: 14px 16px; border-radius: 14px;
    background: var(--surface); border: 1px solid var(--border); }
  .or-mcard.is-picked { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
  .or-mcard-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .or-mcard-name { font-weight: 650; font-size: 16px; letter-spacing: -.005em; }
  .or-mcard-sub { grid-column: 1; color: var(--muted); font-size: 13px; display: flex; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .or-mcard-sub code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; }
  .or-mcard-desc { grid-column: 1 / -1; margin: 2px 0 0; color: var(--muted); font-size: 14px; line-height: 1.45;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .or-mcard-stats { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .or-mcard-stats strong { color: var(--text); font-weight: 620; }
  .or-mcard-acts { grid-column: 2; grid-row: 1 / span 2; display: flex; gap: 6px; align-items: flex-start; justify-content: flex-end; flex-wrap: wrap; }
  .or-picked-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
    background: var(--sel-fill, var(--surface-2)); color: var(--text); }
  .or-empty { padding: 32px 18px; text-align: center; color: var(--muted); font-size: 15px; line-height: 1.5;
    border: 1px dashed var(--border); border-radius: 14px; display: grid; gap: 12px; justify-items: center; }
  .or-showmore { justify-self: center; margin-top: 6px; }
  .or-filter-toggle[aria-pressed="true"] { border-color: var(--focus-edge, var(--accent)); }
  .or-section { display: grid; gap: 10px; }
  .or-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-top: 4px; }
  .or-section-title { display: inline-flex; align-items: center; gap: 8px; margin: 0; padding: 0; border: 0; background: none; color: var(--text);
    font: 650 18px var(--font); letter-spacing: -.01em; cursor: pointer; min-height: 40px; }
  .or-section-title:focus-visible { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: 2px; border-radius: 6px; }
  .or-section-title svg { color: var(--muted); transition: transform .15s; }
  .or-section-title[aria-expanded="false"] svg { transform: rotate(-90deg); }
  .or-section-title .or-tab-n { font-size: 14px; font-weight: 550; }
  h2.or-section-title { cursor: default; }
  .or-mcard.is-compact .or-mcard-desc { display: none; }
  /* Filters pop-up: centred on wide screens, a bottom sheet on phones. */
  .or-fsheet { width: min(680px, calc(100% - 32px)); max-width: none; max-height: min(86dvh, 780px); margin: auto; padding: 0;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); color: var(--text); overflow: hidden;
    box-shadow: 0 18px 48px rgba(0, 0, 0, .35); }
  .or-fsheet[open] { display: flex; flex-direction: column; }
  .or-fsheet::backdrop { background: rgba(0, 0, 0, .5); }
  .or-fsheet-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 14px 12px 22px; border-bottom: 1px solid var(--border); }
  .or-fsheet-head h2 { margin: 0; font-size: 18px; font-weight: 650; }
  .or-icon-btn { width: 44px; height: 44px; border: 0; border-radius: 12px; background: none; color: var(--muted); display: grid; place-items: center; cursor: pointer; }
  @media (hover: hover) { .or-icon-btn:hover { background: var(--surface-2); color: var(--text); } }
  .or-icon-btn:focus-visible { outline: 2px solid var(--focus-edge, var(--accent)); outline-offset: -2px; }
  .or-fsheet-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 18px 22px;
    display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 22px 32px; align-content: start; }
  .or-fsheet-body .or-fgroup.is-wide { grid-column: 1 / -1; }
  .or-maker-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); column-gap: 24px; }
  .or-fsheet-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 12px 22px max(14px, var(--mobius-safe-bottom, 0px)); border-top: 1px solid var(--border); }
  .or-fsheet.is-confirm { width: min(440px, calc(100% - 32px)); }
  .or-confirm-inner { padding: 22px; }
  .or-confirm-inner h2 { margin: 0 0 10px; font-size: 18px; font-weight: 650; }
  .or-confirm-inner p { margin: 0; color: var(--muted); font-size: 15px; line-height: 1.5; }
  .or-confirm-inner strong { color: var(--text); }
  .or-confirm-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 22px; flex-wrap: wrap; }
  @media (max-width: 600px) {
    .or-fsheet { width: 100%; max-height: 88dvh; margin: auto auto 0; border-radius: 18px 18px 0 0; border-bottom: 0; }
    .or-fsheet-body { padding: 16px 18px; }
    .or-fsheet.is-confirm { margin: auto; border-radius: 18px; border-bottom: 1px solid var(--border); }
  }
  @container or-main (max-width: 640px) {
    .or-mcard { grid-template-columns: minmax(0, 1fr); }
    .or-mcard-acts { grid-column: 1; grid-row: auto; justify-content: flex-start; }
  }
  @media (prefers-reduced-motion: reduce) { .or-section-title svg { transition: none; } }
`

function Check3({ checked, onChange, label, count }) {
  return (
    <label className="or-check">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="or-box" aria-hidden="true">{checked && <Check width={14} height={14} />}</span>
      <span className="or-check-label">{label}</span>
      {count != null && <span className="or-check-n">{count}</span>}
    </label>
  )
}

// Asks before removing every model but the default: Möbius needs at least one,
// and an empty list would quietly bring back the manifest's models.
function ConfirmRemoveAll({ open, onClose, onConfirm, ids, keep }) {
  const count = ids.length - 1
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    const opener = document.activeElement
    dialog.showModal()
    let back = window.mobius?.nav?.open('or-remove-all', { onBack: () => { back = null; dialog.close() } })
    return () => { back?.close(); opener?.focus?.() }
  }, [open])
  if (!open) return null
  return (
    <dialog ref={ref} className="or-fsheet is-confirm" aria-labelledby="or-ra-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
      <div className="or-confirm-inner">
        <h2 id="or-ra-title">Remove all models?</h2>
        <p>This removes {count} {count === 1 ? 'model' : 'models'} from your Möbius model picker. <strong>{keep?.label}</strong> stays, because Möbius needs at least one OpenRouter model. You can add models back at any time.</p>
        <div className="or-confirm-actions">
          <button type="button" className="or-btn" onClick={() => ref.current.close()}>Cancel</button>
          <button type="button" className="or-btn is-strong" onClick={() => { ref.current.close(); onConfirm({ ids, keep: keep.id }) }}>
            <Trash width={18} height={18} /> Remove {count}
          </button>
        </div>
      </div>
    </dialog>
  )
}

const sameFilters = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// The vault refuses the catalogue read: retrying can't help, so ask the owner
// for that one read (or point to where they allow it themselves).
function CatalogRefused({ ask, onAllow }) {
  const pending = ask === 'pending'
  return (
    <div className="or-empty" role="status">
      <div>{pending
        ? 'Allow the model list in the Möbius card. This list updates by itself.'
        : ask === 'denied' ? 'The request to read OpenRouter\'s model list was declined.'
        : 'Möbius isn\'t letting this app read OpenRouter\'s model list yet. It\'s a read-only list; nothing is spent.'}</div>
      <button type="button" className="or-btn is-strong" onClick={onAllow} disabled={pending}>
        {pending ? <Clock width={18} height={18} /> : <Key width={18} height={18} />}
        {pending ? 'Waiting for your OK…' : ask === 'denied' ? 'Ask again' : 'Allow the model list'}
      </button>
      <div className="or-foot">You can also allow it in Settings › Keys › openrouter, under Used by.</div>
    </div>
  )
}

// A read that failed, where its content would be, with a way to try again.
function Failed({ message, onRetry }) {
  return (
    <div className="or-empty" role="alert">
      <div className="or-note is-bad"><Warning width={16} height={16} aria-hidden="true" /> {message}</div>
      <button type="button" className="or-btn" onClick={onRetry}><ArrowRotateCw width={18} height={18} /> Try again</button>
    </div>
  )
}

// The filter pop-up. Filters apply as they change; the footer shows the result.
function FilterSheet({ open, onClose, filters, setFilters, toggle, pool, makers, shown }) {
  const ref = useRef(null)
  const [showAllMakers, setShowAllMakers] = useState(false)
  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    const opener = document.activeElement
    dialog.showModal()
    // Back closes the pop-up, like Escape and a tap outside it.
    let back = window.mobius?.nav?.open('or-filters', { onBack: () => { back = null; dialog.close() } })
    return () => { back?.close(); opener?.focus?.() }
  }, [open])
  if (!open) return null
  const countIn = (test) => pool.filter(test).length
  const shownMakers = showAllMakers ? makers : makers.slice(0, 12)
  return (
    <dialog ref={ref} className="or-fsheet" aria-labelledby="or-fsheet-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
      <div className="or-fsheet-head">
        <h2 id="or-fsheet-title">Filters</h2>
        <button type="button" className="or-icon-btn" onClick={() => ref.current.close()} aria-label="Close filters"><X width={20} height={20} /></button>
      </div>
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
        <button type="button" className="or-btn is-strong" onClick={() => ref.current.close()}>
          Show {shown} {shown === 1 ? 'model' : 'models'}
        </button>
      </div>
    </dialog>
  )
}

export function ModelsPage({ catalog, models, defaultModel, connected, canPick, canReset, saving, modelsError, onRetryModels, catalogState, catalogError, onRetryCatalog,
  catalogAsk, onAllowCatalog, onAdd, onRemove, onDefault, onReset, onRemoveAll, onConnect }) {
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [sort, setSort] = useState('newest')
  const [filters, setFilters] = useState(NO_FILTERS)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [mineOpen, setMineOpen] = useState(true)
  const [confirmingRemoveAll, setConfirmingRemoveAll] = useState(false)
  const [limit, setLimit] = useState(PAGE_SIZE)

  const byId = useMemo(() => Object.fromEntries(catalog.map((m) => [m.id, m])), [catalog])
  const picked = models || []
  const pickedIds = useMemo(() => new Set(picked.map((m) => m.id)), [picked])
  const full = picked.length >= MAX_MODELS

  const allCards = useMemo(() => catalog.filter(usable).map((m) => cardModel(m)), [catalog])
  const pickedCards = useMemo(() => picked.map((row) => cardModel(byId[row.id], row)), [picked, byId])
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
      if (f.inputs.some((i) => !c.inputs.includes(i))) return false
      if (f.features.some((id) => !FEATURES.find((x) => x.id === id).test(c))) return false
      if (f.makers.length && !f.makers.includes(c.makerKey)) return false
      if (f.context && c.context < CONTEXT_STOPS[f.context]) return false
      if (maxPrice !== Infinity && !(c.free || (!Number.isNaN(c.price) && c.price * 1e6 <= maxPrice))) return false
      return true
    }
  }, [matchesSearch, filters])

  // Your models keep the picker's order, default first; the rest follow the sort.
  const mine = useMemo(() => pickedCards.filter(matchesSearch)
    .sort((a, b) => (b.id === defaultModel) - (a.id === defaultModel)), [pickedCards, matchesSearch, defaultModel])
  const others = useMemo(() => {
    const by = {
      newest: (a, b) => b.created - a.created || a.label.localeCompare(b.label),
      'price-asc': (a, b) => priceKey(a, 1) - priceKey(b, 1) || a.label.localeCompare(b.label),
      'price-desc': (a, b) => priceKey(b, -1) - priceKey(a, -1) || a.label.localeCompare(b.label),
      context: (a, b) => b.context - a.context || a.label.localeCompare(b.label),
      name: (a, b) => a.label.localeCompare(b.label),
    }[sort]
    return allCards.filter((c) => !pickedIds.has(c.id) && matches(c)).sort(by)
  }, [allCards, pickedIds, matches, sort])
  const otherTotal = allCards.filter((c) => !pickedIds.has(c.id)).length

  // A new search, filter or sort starts the list from the top.
  useEffect(() => { setLimit(PAGE_SIZE) }, [deferredQuery, filters, sort])

  const toggle = (key, value) => setFilters((f) => ({ ...f, [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value] }))
  const active = [
    ...filters.inputs.map((i) => ({ label: `Reads ${INPUTS.find((x) => x.id === i).label.toLowerCase()}`, clear: () => toggle('inputs', i) })),
    ...filters.features.map((id) => ({ label: FEATURES.find((x) => x.id === id).label, clear: () => toggle('features', id) })),
    ...filters.makers.map((k) => ({ label: makers.find((m) => m.key === k)?.label || k, clear: () => toggle('makers', k) })),
    ...(filters.context ? [{ label: `${contextStopLabel(filters.context)} context`, clear: () => setFilters((f) => ({ ...f, context: 0 })) }] : []),
    ...(filters.price !== NO_FILTERS.price ? [{ label: filters.price === 0 ? 'Free input' : `Input up to ${priceStopLabel(filters.price)}/M`, clear: () => setFilters((f) => ({ ...f, price: NO_FILTERS.price })) }] : []),
  ]
  const narrowed = tokenKey !== '' || active.length > 0
  const clearAll = () => { setQuery(''); setFilters(NO_FILTERS) }

  // Why "Use the newest 3" is off, pointing at the control below that fixes it.
  // Nothing while the catalogue loads: the button just comes on.
  const resetBlocked = !connected || !canPick || !models || canReset ? ''
    : catalogState === 'refused' ? `“Use the newest ${STARTER_COUNT}” needs OpenRouter's model list. Allow it under More on OpenRouter below.`
    : catalogState === 'error' || (catalogState === 'ok' && !catalog.length) ? `“Use the newest ${STARTER_COUNT}” needs OpenRouter's model list. Press Try again under More on OpenRouter below.`
    : catalogState === 'ok' ? `“Use the newest ${STARTER_COUNT}” is off: OpenRouter's list has fewer than ${STARTER_COUNT} models to start with right now.`
    : ''

  const card = (c, compact) => (
    <ModelCard key={c.id} c={c} compact={compact} picked={pickedIds.has(c.id)} isDefault={c.id === defaultModel}
      editable={connected && canPick} saving={saving} full={full} onlyOne={picked.length <= 1}
      onAdd={() => onAdd(byId[c.id])} onRemove={() => onRemove(c.id)} onDefault={() => onDefault(c.id)} />
  )

  return (
    <div className="or-wrap is-wide">
      <header className="or-page-head or-mhead">
        <h1>Models</h1>
        <p>{canPick
          ? `Your Möbius model picker holds up to ${MAX_MODELS} OpenRouter models. Search the catalogue to add more; only models that can use tools are listed, since Möbius chats need them.`
          : 'These OpenRouter models are in your Möbius model picker. Browse the rest of the catalogue below; only models that can use tools are listed, since Möbius chats need them.'}</p>
      </header>

      <div className="or-mtools">
        <label className="or-search">
          <Search width={18} height={18} aria-hidden="true" />
          <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
            placeholder="Search models, makers or ids" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search models" />
          {query && <button type="button" className="or-search-clear" onClick={() => setQuery('')} aria-label="Clear search"><X width={16} height={16} /></button>}
        </label>
        <button type="button" className="or-btn or-filter-toggle" aria-haspopup="dialog" aria-pressed={active.length > 0}
          onClick={() => setFiltersOpen(true)} aria-label={active.length ? `Filters, ${active.length} on` : 'Filters'}>
          <Filter width={18} height={18} /> Filters {active.length > 0 && <span className="or-tab-n">{active.length}</span>}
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
          <button type="button" id="or-mine-h" className="or-section-title" aria-expanded={mineOpen} aria-controls="or-mine" onClick={() => setMineOpen((v) => !v)}>
            <ChevronDown width={18} height={18} aria-hidden="true" /> My models
            {models && <span className="or-tab-n">{tokenKey ? `${mine.length} of ${picked.length}` : canPick ? `${picked.length} of ${MAX_MODELS}` : picked.length}</span>}
          </button>
          {connected && canPick && models && (
            <div className="or-actions">
              <button type="button" className="or-btn is-ghost" onClick={onReset} disabled={saving || !canReset}
                aria-describedby={resetBlocked ? 'or-reset-why' : undefined}>
                <Undo width={18} height={18} /> Use the newest {STARTER_COUNT}
              </button>
              <button type="button" className="or-btn is-ghost" onClick={() => setConfirmingRemoveAll(true)} disabled={saving || picked.length <= 1}>
                <Trash width={18} height={18} /> Remove all
              </button>
            </div>
          )}
        </div>
        {resetBlocked && <div id="or-reset-why" className="or-note"><Warning width={16} height={16} aria-hidden="true" /> <span>{resetBlocked}</span></div>}
        {mineOpen && (
          <div id="or-mine" className="or-cards">
            {modelsError && <Failed message={`Couldn't read your Möbius model list. ${modelsError}`} onRetry={onRetryModels} />}
            {!models ? (!modelsError && <div className="or-empty" role="status">Loading your models…</div>)
              : !picked.length ? <div className="or-empty">No OpenRouter models are in your Möbius model picker.</div>
              : mine.length ? mine.map((c) => card(c, true))
              : <div className="or-empty">None of your models match.</div>}
          </div>
        )}
      </section>

      <section className="or-section" aria-labelledby="or-all-h">
        <div className="or-section-head">
          <h2 id="or-all-h" className="or-section-title">
            More on OpenRouter
            {connected && catalog.length > 0 && <span className="or-tab-n">{narrowed ? `${others.length} of ${otherTotal}` : otherTotal}</span>}
          </h2>
          {connected && (
            <label className="or-select">
              <span className="or-sr">Sort</span>
              <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort models">
                {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <ChevronDown width={16} height={16} aria-hidden="true" />
            </label>
          )}
        </div>
        {!connected ? (
          <div className="or-empty">
            <div>Connect your OpenRouter key to search all of OpenRouter's models.</div>
            <button type="button" className="or-btn is-strong" onClick={onConnect}>Go to connection</button>
          </div>
        ) : catalogState === 'refused' ? (
          <CatalogRefused ask={catalogAsk} onAllow={onAllowCatalog} />
        ) : catalogState === 'error' ? (
          <Failed message={`Couldn't load OpenRouter's models. ${catalogError}`} onRetry={onRetryCatalog} />
        ) : catalogState !== 'ok' ? (
          <div className="or-empty" role="status">Loading OpenRouter's models…</div>
        ) : !catalog.length ? (
          <div className="or-empty">
            <div>OpenRouter listed no models.</div>
            <button type="button" className="or-btn" onClick={onRetryCatalog}><ArrowRotateCw width={18} height={18} /> Try again</button>
          </div>
        ) : !others.length ? (
          <div className="or-empty">
            <div>No models match{query ? ` “${query.trim()}”` : ''}{active.length ? ' with these filters' : ''}.</div>
            {narrowed && <button type="button" className="or-btn" onClick={clearAll}>Clear search and filters</button>}
          </div>
        ) : (
          <div className="or-cards">
            {others.slice(0, limit).map((c) => card(c, false))}
            {others.length > limit && (
              <button type="button" className="or-btn or-showmore" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                Show {Math.min(PAGE_SIZE, others.length - limit)} more
              </button>
            )}
          </div>
        )}
      </section>

      <ConfirmRemoveAll open={confirmingRemoveAll} onClose={() => setConfirmingRemoveAll(false)} onConfirm={onRemoveAll}
        ids={picked.map((m) => m.id)} keep={pickedCards.find((c) => c.id === defaultModel) || pickedCards[0]} />
      <FilterSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} setFilters={setFilters} toggle={toggle}
        pool={pool} makers={makers} shown={others.length} />
    </div>
  )
}

function ModelCard({ c, compact, picked, isDefault, editable, saving, full, onlyOne, onAdd, onRemove, onDefault }) {
  const reads = c.inputs.map((i) => i[0].toUpperCase() + i.slice(1)).join(', ')
  return (
    <article className={`or-mcard${picked ? ' is-picked' : ''}${compact ? ' is-compact' : ''}`} aria-label={c.label}>
      <div className="or-mcard-title">
        <span className="or-mcard-name">{c.label}</span>
        {isDefault ? <span className="or-picked-tag"><StarFilled width={12} height={12} aria-hidden="true" /> Default</span>
          : null}
      </div>
      <div className="or-mcard-acts">
        {editable && !picked && (
          <button type="button" className="or-chip" onClick={onAdd} disabled={full || saving || !c.known} aria-label={`Add ${c.label} to your picker`}>
            <Plus width={14} height={14} /> {full ? 'Picker full' : 'Add'}
          </button>
        )}
        {editable && picked && !isDefault && (
          <button type="button" className="or-chip" onClick={onDefault} disabled={saving} aria-label={`Make ${c.label} the default`}>
            <Star width={14} height={14} /> Make default
          </button>
        )}
        {editable && picked && (
          <button type="button" className="or-chip" onClick={onRemove} disabled={saving || onlyOne} aria-label={`Remove ${c.label} from your picker`}>
            <Trash width={14} height={14} /> Remove
          </button>
        )}
      </div>
      <div className="or-mcard-sub"><span>{c.maker}</span><span aria-hidden="true">·</span><code>{c.id}</code></div>
      {c.description && <p className="or-mcard-desc">{c.description}</p>}
      <div className="or-mcard-stats">
        {c.context > 0 && <span>{contextLabel(c.context)}</span>}
        {c.free ? <span><strong>Free</strong></span>
          : !Number.isNaN(c.price) && <>
            <span><strong>{perMillion(c.pricing.prompt)}</strong>/M input</span>
            <span><strong>{perMillion(c.pricing.completion)}</strong>/M output</span>
          </>}
        <span>Reads {reads.toLowerCase()}</span>
        {c.params.includes('reasoning') && <span>Reasoning</span>}
      </div>
    </article>
  )
}
