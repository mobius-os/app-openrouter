import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRotateCw, Check, Clock, Key, Plus, Warning } from '@openai/apps-sdk-ui/components/Icon'
import { KeySpot } from './KeySetup.jsx'
import { entryFromCatalog, MAKERS, usable } from './Models.jsx'
import { useErrorSignal } from './signal.js'
import { borrow, VAULT_KEY } from './vault.js'

// OpenRouter's Data API (openrouter.ai/docs/cookbook/administration/data-api):
// the public rankings behind openrouter.ai/rankings. It takes the same key,
// on two more addresses the owner allows once (KEY_REQUEST in index.jsx).
const BASE = '/api/v1/datasets'
export const RANKING_PATHS = ['/api/v1/datasets/rankings-daily', '/api/v1/datasets/app-rankings']

const RANGES = [{ id: 'week', label: 'This week', days: 7 }, { id: 'month', label: 'This month', days: 30 }]
const TOP = 20
export const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
export const pct = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
const whole = new Intl.NumberFormat(undefined)

const iso = (d) => d.toISOString().slice(0, 10)
const daysAgo = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - n); return d }

// The Data API allows 500 requests a day per account: keep each answer for an
// hour, across visits to this page.
const cache = new Map()
const HOUR = 3600_000

class Refused extends Error {}
async function getJson(path, token) {
  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < HOUR) return hit.body
  const res = await borrow(VAULT_KEY, path, token)
  if (!res) throw new Refused('not allowed')
  if (res.status === 429) throw new Error('OpenRouter allows 500 rankings requests a day. Try again later.')
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
  const body = await res.json()
  cache.set(path, { at: Date.now(), body })
  return body
}

export const RANKINGS_CSS = `
  .or-rk-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .or-rk-range { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 9px; }
  .or-rk-range button { min-height: 28px; padding: 0 10px; border: 0; border-radius: 7px; background: none; color: var(--muted);
    font: 500 13px var(--font); cursor: pointer; }
  .or-rk-range button[aria-pressed="true"] { background: var(--sel-fill, var(--surface-2)); color: var(--text); font-weight: 600; }
  .or-rk-range button:focus-visible { outline: 2px solid var(--or-ring); outline-offset: -2px; }
  .or-rk-head .or-btn { width: 34px; padding: 0; }
  .or-rk-card { display: grid; gap: 2px; align-content: start; }
  .or-rk-card h2 { margin: 0; font-size: 14.5px; font-weight: 600; }
  .or-rk-card > p { margin: 0 0 6px; max-width: 780px; color: var(--muted); font-size: 13px; line-height: 1.45; }
  .or-rk-list { list-style: none; margin: 0; padding: 0; display: grid; }
  .or-rk-row { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 5px 10px; align-items: center; padding: 9px 0;
    border-top: 1px solid var(--or-hair); }
  .or-rk-row:first-child { border-top: 0; }
  .or-rk-n { color: var(--muted); font-size: 12.5px; font-variant-numeric: tabular-nums; text-align: right; }
  .or-rk-name { min-width: 0; display: flex; align-items: baseline; gap: 1px 7px; flex-wrap: wrap; font-weight: 500; font-size: 14px; overflow-wrap: anywhere; }
  .or-rk-maker { color: var(--muted); font-weight: 400; font-size: 12.5px; }
  .or-rk-val { display: flex; align-items: baseline; justify-content: flex-end; gap: 8px; font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .or-rk-val small { color: var(--muted); font-size: 12px; }
  .or-rk-bar { grid-column: 2 / -1; height: 3px; border-radius: 3px; background: color-mix(in srgb, var(--text) 8%, transparent); overflow: hidden; }
  .or-rk-bar span { display: block; height: 100%; border-radius: 3px; background: color-mix(in srgb, var(--text) 50%, var(--bg)); }
  /* The picker action sits at the end of its row, in a column of its own so the numbers line up. */
  .or-rk-list.has-acts .or-rk-row { grid-template-columns: 20px minmax(0, 1fr) auto 84px; min-height: 47px; }
  .or-rk-list.has-acts .or-rk-val small { min-width: 78px; text-align: right; }
  .or-rk-list.has-acts .or-rk-bar { grid-column: 2 / 4; }
  .or-rk-acts { grid-column: 4; grid-row: 1 / span 2; display: flex; justify-content: flex-end; align-items: center; }
  .or-rk-more { justify-self: start; margin-top: 4px; }
  .or-rk-source { color: var(--muted); font-size: 12.5px; line-height: 1.5; margin: 0 2px; }
  .or-rk-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 14px; align-items: start; }
  .or-rk-skel { height: 220px; border-radius: 8px; background: var(--surface-2); animation: or-pulse 1.6s ease-in-out infinite; }
  @media (pointer: coarse) { .or-rk-range button { min-height: 44px; } .or-rk-head .or-btn { width: 44px; } .or-rk-list.has-acts .or-rk-row { min-height: 58px; } }
  @container or-main (max-width: 640px) {
    .or-rk-list.has-acts .or-rk-val small { min-width: 0; }
    .or-rk-val { flex-direction: column; align-items: flex-end; gap: 0; }
    .or-rk-list.has-acts .or-rk-row { grid-template-columns: 18px minmax(0, 1fr) auto 76px; gap: 5px 8px; }
  }
  @media (prefers-reduced-motion: reduce) { .or-rk-skel { animation: none; } }
`

function Change({ now, before }) {
  // The dataset names only each day's top 50 models, so no earlier rows means
  // the model wasn't in the top 50 then, not that it had no usage.
  if (!before) return <small className="or-rk-new" aria-label="not in the daily top 50 in the period before">new in top 50</small>
  const c = (now - before) / before
  if (Math.abs(c) < 0.005) return <small>no change</small>
  // Past +900% a multiple reads better than a five-digit percentage.
  const up = c >= 9 ? `${Math.round(c + 1)}×` : pct.format(c)
  return c > 0
    ? <small className="or-rk-up" aria-label={`up ${up}`}>▲ {up}</small>
    : <small className="or-rk-down" aria-label={`down ${pct.format(-c)}`}>▼ {pct.format(-c)}</small>
}

export function RankingsPage({ token, catalog, pickedIds, connected, canPick, full, saving, onAdd, askKey, onConnect }) {
  const [range, setRange] = useState('week')
  const [state, setState] = useState('loading')   // loading | ok | needed | pending | denied | error
  // Results and failures carry the period they were read for, and only the
  // latest request may write them: a slower answer for a period the owner
  // has left is dropped, and rows never show under another period's label.
  const [result, setResult] = useState(null)      // { days, rows, curStart, apps, asOf }
  const [failure, setFailure] = useState(null)    // { days, message }
  const latest = useRef(0)
  const [showAll, setShowAll] = useState(false)
  const pollRef = useRef(null)
  const days = RANGES.find((r) => r.id === range).days

  const load = useCallback(async () => {
    const request = ++latest.current
    setFailure(null)
    const end = daysAgo(1)
    const start = daysAgo(days * 2)    // this period and the one before, for the change
    const curStart = iso(daysAgo(days))
    try {
      const [rk, ap] = await Promise.all([
        getJson(`${BASE}/rankings-daily?start_date=${iso(start)}&end_date=${iso(end)}`, token),
        getJson(`${BASE}/app-rankings?sort=popular&limit=${TOP}&start_date=${curStart}&end_date=${iso(end)}`, token),
      ])
      if (request !== latest.current) return
      setResult({ days, rows: rk.data || [], curStart, apps: ap.data || [], asOf: rk.meta?.as_of || '' })
      setState('ok')
    } catch (e) {
      if (request !== latest.current) return
      if (e instanceof Refused) { setState((s) => (s === 'pending' ? s : 'needed')); return }
      setFailure({ days, message: e.message }); setState('error')
    }
  }, [days, token])
  // An answer that arrives after an await (the owner allowing the rankings)
  // reads the period on screen then, never the one it started on.
  const current = useRef({ load, days })
  current.current = { load, days }
  // Only what was read for the period on screen is shown.
  const daily = result?.days === days ? result : null
  const apps = daily?.apps || null
  const asOf = daily?.asOf || ''
  const failed = state === 'error' && failure?.days === days ? failure.message : ''

  useEffect(() => { if (connected) load() }, [connected, load])
  useErrorSignal('rankings', failed)

  // Ask the vault for the two rankings addresses; asking again is how the
  // page learns the owner's answer.
  const allow = useCallback(async () => {
    try {
      const body = await askKey()
      const answer = body.sites_request || (body.status === 'granted' ? 'granted' : body.status)
      if (answer === 'granted') { setState('loading'); await current.current.load() }
      else setState(answer === 'pending' ? 'pending' : 'denied')
    } catch (e) { setFailure({ days: current.current.days, message: e.message }); setState('error') }
  }, [askKey])

  useEffect(() => {
    clearInterval(pollRef.current)
    if (state !== 'pending') return
    pollRef.current = setInterval(() => { if (window.mobius?.visible !== false) allow() }, 4000)
    return () => clearInterval(pollRef.current)
  }, [state, allow])

  // permaslugs (openai/gpt-4o-2024-05-13, …:free) → catalogue rows.
  const bySlug = useMemo(() => {
    const map = new Map()
    for (const m of catalog) {
      map.set(m.id, m)
      // :batch and :tee versions share the plain model's canonical slug; the
      // slug means the plain model, and a ranked variant names itself (slug:variant).
      if (m.canonical_slug && !m.id.includes(':')) map.set(m.canonical_slug, m)
    }
    return map
  }, [catalog])
  // A ranked slug → `m`, the catalogue row it names exactly (or null), and
  // `base`, the plain model's row. A variant with no exact row (`…:batch`)
  // keeps its own slug and no picker state: the plain model is used only for
  // the maker.
  const resolve = (slug) => {
    const [plainSlug, variant] = slug.split(':')
    const base = bySlug.get(plainSlug) || null
    const m = bySlug.get(slug)
      || (variant ? base && bySlug.get(`${base.id.split(':')[0]}:${variant}`) : base)
      || null
    return { m, base: m || base }
  }
  const makerOf = (slug, m) => {
    const key = (m?.id || slug).split('/')[0].replace(/^~/, '')
    return { key, label: MAKERS[key] || (m && /^[^:]{1,40}:/.test(m.name || '') ? m.name.split(':')[0].trim() : key) }
  }

  const ranked = useMemo(() => {
    if (!daily) return null
    const now = new Map(), before = new Map()
    let total = 0, other = 0
    for (const r of daily.rows) {
      const n = Number(r.total_tokens) || 0
      const into = r.date >= daily.curStart ? now : before
      if (r.date >= daily.curStart) { total += n; if (r.model_permaslug === 'other') other += n }
      if (r.model_permaslug !== 'other') into.set(r.model_permaslug, (into.get(r.model_permaslug) || 0) + n)
    }
    const models = [...now.entries()].map(([slug, n]) => {
      const { m, base } = resolve(slug)
      return { slug, n, before: before.get(slug) || 0, m, maker: makerOf(slug, base) }
    }).sort((a, b) => b.n - a.n)
    const makers = new Map()
    for (const x of models) {
      const cur = makers.get(x.maker.key) || { ...x.maker, n: 0 }
      cur.n += x.n; makers.set(x.maker.key, cur)
    }
    return { models, total, other, makers: [...makers.values()].sort((a, b) => b.n - a.n) }
  }, [daily, bySlug])

  if (!connected) {
    return (
      <div className="or-wrap">
        <Head range={range} setRange={setRange} />
        <div className="or-empty">
          <div>Connect your OpenRouter key to see the rankings.</div>
          <button type="button" className="or-btn is-strong" onClick={onConnect}>Go to connection</button>
        </div>
      </div>
    )
  }

  if (state === 'needed' || state === 'pending' || state === 'denied') {
    return (
      <div className="or-wrap">
        <Head range={range} setRange={setRange} />
        <section className="or-card or-status" aria-live="polite">
          <div className="or-status-top">
            <span className={`or-dot ${state === 'pending' ? 'is-wait' : state === 'denied' ? 'is-bad' : ''}`} aria-hidden="true" />
            <div>
              <div className="or-status-title">{state === 'pending' ? 'Waiting for you' : state === 'denied' ? 'Rankings not allowed' : 'Allow the rankings'}</div>
              <div className="or-status-sub">
                {state === 'pending'
                  ? 'Allow the two rankings addresses in the Möbius card. This page updates by itself.'
                  : state === 'denied'
                    ? 'The request was declined. To be asked again, press “Let it ask again” in Settings › Keys, then “Allow rankings” here.'
                    : 'Rankings come from OpenRouter\'s Data API with the same key. Your key isn\'t allowed there yet: Möbius asks you once to add the two rankings addresses. Nothing is spent; the rankings are free.'}
              </div>
            </div>
          </div>
          <KeySpot name={VAULT_KEY} onAnswered={() => state === 'pending' ? allow() : load()} />
          <div className="or-actions">
            <button type="button" className="or-btn is-strong" onClick={allow} disabled={state === 'pending'}>
              {state === 'pending' ? <Clock width={16} height={16} /> : <Key width={16} height={16} />}
              {state === 'pending' ? 'Waiting for your OK…' : 'Allow rankings'}
            </button>
          </div>
        </section>
      </div>
    )
  }

  const shown = ranked ? (showAll ? ranked.models : ranked.models.slice(0, TOP)) : []
  const topN = ranked?.models[0]?.n || 1
  const topMaker = ranked?.makers[0]?.n || 1
  const topApp = Number(apps?.[0]?.total_tokens) || 1
  const asOfText = asOf ? new Date(asOf).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''

  const retry = () => { setState('loading'); load() }

  return (
    <div className="or-wrap is-wide">
      <Head range={range} setRange={(r) => { setRange(r); setShowAll(false) }} onRefresh={() => { cache.clear(); retry() }} />
      {failed && (
        <section className="or-card or-status" role="alert">
          <div className="or-note is-bad"><Warning width={16} height={16} /> Couldn't load the rankings for the last {days} days. {failed}</div>
          <div className="or-actions">
            <button type="button" className="or-btn" onClick={retry}><ArrowRotateCw width={16} height={16} /> Try again</button>
          </div>
        </section>
      )}

      {/* A failed period with nothing read for it shows only the failure, never another period's rows. */}
      {!(failed && !daily) && <>
      <section className="or-card or-rk-card" aria-labelledby="or-rk-models">
        <h2 id="or-rk-models">Top models</h2>
        <p>By tokens processed on OpenRouter over the last {days} days{ranked ? `: ${compact.format(ranked.total)} in all` : ''}. OpenRouter names only each day's top 50 models, so each model counts the days it was in the top 50, and the change compares those days with the {days} days before.</p>
        {!ranked ? <div className="or-rk-skel" aria-label="Loading rankings" /> : (
          <>
            <ol className="or-rk-list has-acts">
              {shown.map((x, i) => {
                const label = x.m ? entryFromCatalog(x.m).label : x.slug
                const addable = canPick && x.m && usable(x.m)
                const picked = x.m && pickedIds.has(x.m.id)
                return (
                  <li className="or-rk-row" key={x.slug}>
                    <span className="or-rk-n">{i + 1}</span>
                    <span className="or-rk-name">{label} <span className="or-rk-maker">{x.maker.label}</span></span>
                    <span className="or-rk-val">{compact.format(x.n)} <Change now={x.n} before={x.before} /></span>
                    <div className="or-rk-bar" title={`${whole.format(x.n)} tokens · ${pct.format(x.n / ranked.total)} of all`}>
                      <span style={{ width: `${Math.max(1, (x.n / topN) * 100)}%` }} />
                    </div>
                    {(picked || addable) && (
                      <div className="or-rk-acts">
                        {picked ? <span className="or-picked-tag"><Check width={12} height={12} aria-hidden="true" /> In picker</span>
                          : <button type="button" className="or-chip" onClick={() => onAdd(x.m)} disabled={full || saving} aria-label={`Add ${label} to your picker`}>
                            <Plus width={14} height={14} /> {full ? 'Picker full' : 'Add'}
                          </button>}
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
            {ranked.models.length > TOP && (
              <button type="button" className="or-more or-rk-more" onClick={() => setShowAll((v) => !v)}>
                {showAll ? 'Show top 20' : `Show all ${ranked.models.length}`}
              </button>
            )}
          </>
        )}
      </section>

      <div className="or-rk-grid">
        <section className="or-card or-rk-card" aria-labelledby="or-rk-makers">
          <h2 id="or-rk-makers">Market share</h2>
          <p>Each maker's share of all tokens over the last {days} days, from its models' days in the daily top 50. Tokens outside the top 50 are under Other models and aren't credited to a maker, so a maker's full share can be higher.</p>
          {!ranked ? <div className="or-rk-skel" aria-label="Loading market share" /> : (
            <ol className="or-rk-list">
              {ranked.makers.slice(0, 10).map((mk, i) => (
                <li className="or-rk-row" key={mk.key}>
                  <span className="or-rk-n">{i + 1}</span>
                  <span className="or-rk-name">{mk.label}</span>
                  <span className="or-rk-val">{pct.format(mk.n / ranked.total)}<small>{compact.format(mk.n)}</small></span>
                  <div className="or-rk-bar" title={`${whole.format(mk.n)} tokens`}><span style={{ width: `${Math.max(1, (mk.n / topMaker) * 100)}%` }} /></div>
                </li>
              ))}
              {ranked.other > 0 && (
                <li className="or-rk-row">
                  <span className="or-rk-n" />
                  <span className="or-rk-name">Other models <span className="or-rk-maker">outside each day's top 50</span></span>
                  <span className="or-rk-val">{pct.format(ranked.other / ranked.total)}<small>{compact.format(ranked.other)}</small></span>
                  <div className="or-rk-bar"><span style={{ width: `${Math.max(1, (ranked.other / topMaker) * 100)}%` }} /></div>
                </li>
              )}
            </ol>
          )}
        </section>

        <section className="or-card or-rk-card" aria-labelledby="or-rk-apps">
          <h2 id="or-rk-apps">Top apps</h2>
          <p>Public apps using OpenRouter the most over the last {days} days.</p>
          {!apps ? <div className="or-rk-skel" aria-label="Loading top apps" /> : !apps.length ? <div className="or-empty">No apps listed for this period.</div> : (
            <ol className="or-rk-list">
              {apps.map((a, i) => {
                const n = Number(a.total_tokens) || 0
                return (
                  <li className="or-rk-row" key={a.app_id ?? i}>
                    <span className="or-rk-n">{a.rank ?? i + 1}</span>
                    <span className="or-rk-name">{a.app_name || 'Unnamed app'}</span>
                    <span className="or-rk-val">{compact.format(n)}{a.total_requests != null && <small>{compact.format(Number(a.total_requests))} requests</small>}</span>
                    <div className="or-rk-bar" title={`${whole.format(n)} tokens`}><span style={{ width: `${Math.max(1, (n / topApp) * 100)}%` }} /></div>
                  </li>
                )
              })}
            </ol>
          )}
        </section>
      </div>
      </>}

      <p className="or-rk-source">
        Source: OpenRouter (<a className="or-link" href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer">openrouter.ai/rankings</a>){asOfText ? `, as of ${asOfText}` : ''}. Tokens are prompt plus completion tokens. Licensed CC BY 4.0.
      </p>
    </div>
  )
}

function Head({ range, setRange, onRefresh }) {
  return (
    <header className="or-page-head or-rk-head">
      <div>
        <h1>Rankings</h1>
        <p>Which models and apps people use most on OpenRouter, by tokens processed.</p>
      </div>
      <div className="or-actions">
        <div className="or-rk-range" role="group" aria-label="Period">
          {RANGES.map((r) => (
            <button key={r.id} type="button" aria-pressed={range === r.id} onClick={() => setRange(r.id)}>{r.label}</button>
          ))}
        </div>
        {onRefresh && <button type="button" className="or-btn is-ghost" onClick={onRefresh} aria-label="Refresh rankings"><ArrowRotateCw width={16} height={16} /></button>}
      </div>
    </header>
  )
}
