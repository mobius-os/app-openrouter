import { useMemo, useState } from 'react'
import { ArrowRotateCw, Warning } from '@openai/apps-sdk-ui/components/Icon'
import { AskLine, KeySetup, NEEDS_KEY, useVaultRead } from './KeySetup.jsx'
import { perMillion } from './Models.jsx'
import { compact, pct } from './Rankings.jsx'
import { ApiError, callApi, HOST, Refused } from './vault.js'

// The owner's own OpenRouter activity, a page of its own, from its Analytics API
// (openrouter.ai/docs/api/api-reference/analytics). That API refuses the key
// that runs models and takes a management key, so the app asks for a second
// vault key and may send it only to these read-only addresses.
const KEY = 'openrouter-activity'
const PATH = '/api/v1/analytics/query'
const CREDITS_PATH = '/api/v1/credits'
const CREDITS_SITE = { host: HOST, methods: ['GET'], paths: [CREDITS_PATH] }
export const ACTIVITY_REQUEST = {
  key: KEY,
  reason: 'Shows your OpenRouter activity and credits left: spending, requests, tokens and cache use. Use a read-only management key.',
  sites: [{ host: HOST, methods: ['POST'], paths: [PATH] }, CREDITS_SITE],
  inject: { type: 'header', name: 'Authorization', prefix: 'Bearer ' },
}

// For a key allowed before the app showed credits. It names the site only: see
// `readRequest` in index.jsx.
const CREDITS_REQUEST = { key: KEY, reason: 'Shows how many OpenRouter credits you have left. Read-only; nothing is spent.', sites: [CREDITS_SITE] }

const RANGES = [{ days: 7, label: '7 days' }, { days: 30, label: '30 days' }]
const DAY = 86_400_000
const TOP = 5
const SHADES = ['#4c9be8', 'var(--green)', 'var(--warning)', '#d879b4', 'var(--accent)']
const REST = 'color-mix(in srgb, var(--muted) 45%, var(--bg))'

const num = (v) => Number(v) || 0      // counts arrive as strings
export const spend = (v) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 1 ? 4 : 2 }).format(v)
const dayName = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
// The API takes whole seconds.
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`

async function query(token, body) {
  const { data } = await callApi(KEY, PATH, token, { method: 'POST', body }).catch((e) => {
    throw e instanceof ApiError && e.status === 403 ? new Refused('rejected') : e
  })
  if (data.metadata?.truncated) throw new Error('OpenRouter sent only part of your activity')
  return data.data
}

const TOTALS = ['total_usage', 'request_count', 'tokens_total', 'cache_hit_rate']
const figures = (row = {}) => {
  const usage = num(row.total_usage), tokens = num(row.tokens_total), requests = num(row.request_count)
  return { usage, requests, tokens, cache: requests ? num(row.cache_hit_rate) : null, blended: tokens ? usage / tokens : null }
}

// `days` UTC days ending now, compared with the same stretch just before.
async function readActivity(token, days) {
  const now = Date.now(), start = Math.floor(now / DAY) * DAY - (days - 1) * DAY
  const time_range = { start: stamp(start), end: stamp(now) }
  const top = (dimension) => query(token, { metrics: ['tokens_total', 'request_count', 'total_usage'], dimensions: [dimension], time_range,
    order_by: { field: 'tokens_total', direction: 'desc' }, limit: 1000 })
  // In two rounds: the vault runs at most eight requests at once for an app.
  const [total, before, daily] = await Promise.all([
    query(token, { metrics: TOTALS, time_range }),
    query(token, { metrics: TOTALS, time_range: { start: stamp(start - days * DAY), end: stamp(now - days * DAY) } }),
    query(token, { metrics: TOTALS, granularity: 'day', time_range, limit: 100 }),
  ])
  const [models, keys, apps, modelDays] = await Promise.all([top('model'), top('api_key_id'), top('app'),
    query(token, { metrics: ['tokens_total'], dimensions: ['model'], granularity: 'day', time_range, limit: 10_000 })])
  const dates = Array.from({ length: days }, (_, i) => isoDay(start + i * DAY))
  const byDate = Object.fromEntries(daily.map((row) => [String(row.date__day).slice(0, 10), row]))
  const rank = (rows, dimension) => rows.map((row) => ({ name: String(row[dimension] ?? 'Unknown'), ...figures(row) })).filter((x) => x.requests)
  return {
    days, dates, total: figures(total[0]), before: figures(before[0]), daily: dates.map((d) => figures(byDate[d])),
    models: rank(models, 'model'), keys: rank(keys, 'api_key_id'), apps: rank(apps, 'app'),
    modelDays: modelDays.map((row) => ({ date: String(row.date__day).slice(0, 10), name: String(row.model ?? 'Unknown'), tokens: num(row.tokens_total) })),
  }
}

// Kept for five minutes across visits to the page; Refresh starts a new version.
const kept = new Map()
function activity(token, days, version) {
  const id = `${token} ${days} ${version}`, hit = kept.get(id)
  if (hit && Date.now() - hit.at < 300_000) return hit.answer
  const answer = readActivity(token, days)
  kept.set(id, { at: Date.now(), answer })
  answer.catch(() => kept.delete(id))
  return answer
}

export const DASHBOARD_CSS = `
  .or-credits, .or-scope { align-items: center; }
  .or-credits { min-height: 40px; padding-top: 12px; border-top: 1px solid var(--or-hair); }
  .or-credits .or-more, .or-scope .or-more { margin: -8px 0; }   /* a full-size target that doesn't make the line taller */
  .or-credits .is-low { color: var(--warning-text, var(--warning)); }
  .or-credits .is-out { color: var(--danger-text, var(--danger)); }
  .or-dash { display: grid; gap: 14px; container: or-dash / inline-size; }
  .or-dash-tools { flex: none; display: flex; align-items: center; gap: 8px; }
  .or-dash-tools > .or-btn { min-width: 108px; justify-content: center; }   /* fits its longer busy label, so nothing moves */
  .or-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
  .or-stat { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 8px; padding: 12px 14px; }
  .or-stat h2 { grid-column: 1 / -1; margin: 0; font-size: 13px; font-weight: 400; color: var(--muted); }
  .or-stat strong { font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .or-stat small { grid-column: 1 / -1; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .or-spark { width: 56px; height: 24px; overflow: visible; fill: none; stroke: color-mix(in srgb, var(--text) 60%, var(--bg)); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .or-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .or-panel h2 { margin: 0 0 4px; font-size: 14.5px; font-weight: 600; }
  .or-panel .or-rk-row { grid-template-columns: 20px minmax(0, 1fr) auto; }
  .or-panel .or-rk-name { flex-wrap: nowrap; }
  .or-swatch { display: inline-block; width: 8px; height: 8px; border-radius: 50%; align-self: center; margin-right: 2px; flex: none; }
  .or-chart-head { display: flex; justify-content: space-between; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; margin-bottom: 12px; }
  .or-chart-head h2 { margin: 0; }
  .or-chart-head span { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .or-bars { display: flex; align-items: stretch; height: 160px; border-bottom: 1px solid var(--border); }
  .or-day { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; padding: 0 min(3px, 12%); }
  .or-day.is-on { background: var(--hover-wash, var(--surface-2)); }
  .or-day i { display: block; flex: none; }
  .or-day i:first-child { border-radius: 3px 3px 0 0; }
  .or-axis { display: flex; justify-content: space-between; margin: 5px 0 6px; color: var(--muted); font-size: 12px; }
  @container or-dash (max-width: 860px) { .or-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @container or-dash (max-width: 560px) {
    .or-page-row { flex-direction: column; }
    .or-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .or-stat:last-child { grid-column: 1 / -1; }
    .or-pair { grid-template-columns: minmax(0, 1fr); }
  }
  @container or-dash (max-width: 330px) { .or-spark { display: none; } }
`

function Spark({ values }) {
  const max = Math.max(...values)
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 56).toFixed(1)},${(22 - (max ? v / max : 0) * 20).toFixed(1)}`)
  return <svg className="or-spark" viewBox="0 0 56 24" aria-hidden="true"><polyline points={points.join(' ')} /></svg>
}

function Stat({ label, value, now, before, values, days }) {
  const change = before && now != null ? (now - before) / before : null
  return (
    <section className="or-card or-stat">
      <h2>{label}</h2>
      <strong>{value}</strong>
      <Spark values={values} />
      <small>{change == null ? 'No prior data' : Math.abs(change) < 0.005 ? 'No change'
        : <span title={`Compared with the ${days} days before`}>{change > 0 ? '▲' : '▼'} {pct.format(Math.abs(change))}</span>}</small>
    </section>
  )
}

function TopList({ title, rows, children }) {
  return (
    <section className="or-card or-panel">
      {title && <h2>{title}</h2>}
      {children}
      <ol className="or-rk-list">
        {rows.map((x, i) => (
          <li key={x.name} className="or-rk-row">
            <span className="or-rk-n">{i + 1}</span>
            <span className="or-rk-name">{x.shade && <span className="or-swatch" style={{ background: x.shade }} aria-hidden="true" />}{x.label || x.name}</span>
            <span className="or-rk-val">{compact.format(x.tokens)} tokens
              <small>{compact.format(x.requests)} {x.requests === 1 ? 'request' : 'requests'} · {spend(x.usage)}</small></span>
          </li>
        ))}
      </ol>
    </section>
  )
}

// Tokens per day, stacked by model. The list below it holds the same models as
// text, so the bars themselves are one image to a screen reader.
function ModelChart({ data, models }) {
  const [on, setOn] = useState(null)
  const shades = Object.fromEntries(models.map((x) => [x.name, x.shade]))
  const days = data.dates.map((date) => {
    const parts = models.map((x) => ({ name: x.name, tokens: 0 })), rest = { name: null, tokens: 0 }
    for (const row of data.modelDays) if (row.date === date) (parts.find((p) => p.name === row.name) || rest).tokens += row.tokens
    const all = [rest, ...parts.reverse()].filter((p) => p.tokens > 0)
    return { date, parts: all, tokens: all.reduce((sum, p) => sum + p.tokens, 0) }
  })
  const max = Math.max(1, ...days.map((d) => d.tokens))
  const named = (date) => dayName.format(new Date(`${date}T00:00:00Z`))
  const shown = days[on]
  return (
    <>
      <div className="or-chart-head">
        <h2>Usage by model</h2>
        <span>{shown ? `${named(shown.date)}: ${compact.format(shown.tokens)} tokens` : 'Tokens per day'}</span>
      </div>
      <div className="or-bars" role="img" aria-label={`Tokens per day for the last ${data.days} days, ${compact.format(data.total.tokens)} in total`} onPointerLeave={() => setOn(null)}>
        {days.map((d, i) => (
          <div key={d.date} className={`or-day${on === i ? ' is-on' : ''}`} onPointerEnter={() => setOn(i)} onPointerDown={() => setOn(i)}>
            {d.parts.map((p) => <i key={p.name ?? 'rest'} style={{ height: `${(p.tokens / max) * 100}%`, background: shades[p.name] || REST }} />)}
          </div>
        ))}
      </div>
      <div className="or-axis" aria-hidden="true"><span>{named(data.dates[0])}</span><span>Today</span></div>
    </>
  )
}

// Below this many dollars the card warns. At zero only free models still work, and
// below it none do (openrouter.ai/docs/api/reference/limits).
const LOW_CREDITS = 5

// What's left, or why it can't be shown. It uses Activity's key. A key allowed
// before the app showed credits lacks only that permission (`site`), which can be
// asked for right here; without a working key, the Activity page explains how to
// connect one. The vault answers both alike, so a one-number query tells them apart.
async function readCredits(token) {
  try { return (await callApi(KEY, CREDITS_PATH, token)).data } catch (e) {
    if (e.state !== 'needed') throw e
    const now = Date.now()
    await query(token, { metrics: ['request_count'], time_range: { start: stamp(now - DAY), end: stamp(now) } })
    throw new Refused('site')
  }
}

// The credits line in Home's Usage card. Every state is one line where there is
// room, so the card keeps its height while this loads.
export function Credits({ token, version, askVault, onActivity }) {
  const read = useMemo(() => () => readCredits(token), [token, version])
  const askKey = useMemo(() => () => askVault(CREDITS_REQUEST), [askVault])
  const credits = useVaultRead(read, askKey), { state, data } = credits
  if (data && (state === 'ok' || state === 'loading')) {
    const left = data.total_credits - data.total_usage
    return (
      <div className="or-spend-row or-credits">
        <span><strong>{spend(left)}</strong> credits left</span>
        {left < 0 ? <span className="is-out">Below zero. OpenRouter chats stop until you add credits.</span>
          : left === 0 ? <span className={data.total_credits ? 'is-out' : undefined}>Only free models work</span>
          : left < LOW_CREDITS ? <span className="is-low">Running low. Paid models stop when credits run out.</span>
          : <span>{spend(data.total_usage)} used of {spend(data.total_credits)}</span>}
      </div>
    )
  }
  return (
    <div className="or-spend-row or-credits">
      {state === 'needed' || state === 'rejected'
        ? <><span>Connect your activity to see your credits.</span><button type="button" className="or-more" onClick={onActivity}>Open Activity</button></>
        : <AskLine read={credits} name={KEY} what="your credits" offer="See how many credits you have left." button="Show credits left" />}
    </div>
  )
}

// The Activity page. `onRefresh` moves on to a new `version`, which is read afresh.
export function ActivityPage({ token, catalog, version, onRefresh, askKey }) {
  const [days, setDays] = useState(30)
  const read = useMemo(() => () => activity(token, days, version), [token, days, version])
  const { state, data, message, ask, retry, wait, answered } = useVaultRead(read, askKey)

  const names = useMemo(() => {
    const map = new Map()
    for (const m of catalog) {
      const label = (m.name || m.id).replace(/^[^:]{1,40}:\s*/, '')
      for (const key of [m.id, m.name]) if (key) map.set(key, label)
      if (m.canonical_slug && !m.id.includes(':')) map.set(m.canonical_slug, label)
    }
    return map
  }, [catalog])

  const shown = data?.days === days ? data : null
  const top = shown?.models.slice(0, TOP).map((x, i) => ({ ...x, label: names.get(x.name), shade: SHADES[i] }))
  const stat = (label, key, format) => (
    <Stat label={label} value={shown.total[key] == null ? '—' : format(shown.total[key])} now={shown.total[key]} before={shown.before[key]}
      values={shown.daily.map((d) => d[key] || 0)} days={days} />
  )
  return (
    <div className="or-wrap is-wide or-dash">
      <div className="or-page-row">
        <header className="or-page-head">
          <h1>Activity</h1>
          <p>What you spend and use on OpenRouter, with every key.</p>
        </header>
        {!NEEDS_KEY.has(state) && (
          <div className="or-dash-tools">
            <div className="or-rk-range" role="group" aria-label="Period">
              {RANGES.map((r) => <button key={r.days} type="button" aria-pressed={days === r.days} onClick={() => { wait(); setDays(r.days) }}>{r.label}</button>)}
            </div>
            <button type="button" className="or-btn is-ghost" onClick={() => { wait(); onRefresh() }} disabled={state === 'loading'}>{state === 'loading' ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        )}
      </div>
      {NEEDS_KEY.has(state) ? (
        <KeySetup state={state} name={KEY} what="activity" onAsk={ask} onRetry={retry} onAnswered={answered}
          why="See your spending, requests, tokens and top models here, and your credits left on Home. OpenRouter shows these only to a management key, which is separate from the one that runs your models."
          make={<>and choose <strong>Read only</strong>. It can't run models or change anything.</>}
          rejected="It has to be a management key that can read analytics; the key that runs models can't." />
      )
        : state === 'error' ? (
          <section className="or-card or-status" role="alert">
            <div className="or-note is-bad"><Warning width={16} height={16} aria-hidden="true" /> <span>Couldn't load your activity. {message}.</span></div>
            <div className="or-actions"><button type="button" className="or-btn" onClick={retry}><ArrowRotateCw width={16} height={16} /> Try again</button></div>
          </section>
        ) : !shown ? <div className="or-wait" role="status" aria-label="Loading your activity" />
        : (
          <>
            <div className="or-stats">
              {stat('Total spend', 'usage', spend)}
              {stat('Requests', 'requests', (v) => compact.format(v))}
              {stat('Tokens', 'tokens', (v) => compact.format(v))}
              {stat('Cache hit rate', 'cache', (v) => pct.format(v))}
              {stat('Average per 1M', 'blended', perMillion)}
            </div>
            {!shown.total.requests ? <div className="or-empty">No OpenRouter activity in the last {days} days.</div> : (
              <>
                <TopList rows={top}><ModelChart data={shown} models={top} /></TopList>
                <div className="or-pair">
                  <TopList title="Top keys" rows={shown.keys.slice(0, TOP)} />
                  <TopList title="Top apps" rows={shown.apps.slice(0, TOP)} />
                </div>
              </>
            )}
          </>
        )}
    </div>
  )
}
