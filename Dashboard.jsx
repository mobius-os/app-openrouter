import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRotateCw, Clock, Key, Warning } from '@openai/apps-sdk-ui/components/Icon'
import { perMillion } from './Models.jsx'
import { compact, pct } from './Rankings.jsx'

// The owner's own OpenRouter activity on Home, from its Analytics API
// (openrouter.ai/docs/api/api-reference/analytics). That API refuses the key
// that runs models and takes a management key, so the app asks for a second
// vault key and may send it to this one read-only address.
const KEY = 'openrouter-activity'
const HOST = 'openrouter.ai'
const PATH = '/api/v1/analytics/query'
export const ACTIVITY_REQUEST = {
  key: KEY,
  reason: 'Shows your OpenRouter activity on Home: spending, requests, tokens and cache use. Use a read-only management key.',
  sites: [{ host: HOST, methods: ['POST'], paths: [PATH] }],
  inject: { type: 'header', name: 'Authorization', prefix: 'Bearer ' },
}

const RANGES = [{ days: 7, label: '7 days' }, { days: 30, label: '30 days' }]
const DAY = 86_400_000
const TOP = 5
const SHADES = ['#4c9be8', 'var(--green)', 'var(--warning)', '#d879b4', 'var(--accent)']
const REST = 'color-mix(in srgb, var(--muted) 45%, var(--bg))'

const num = (v) => Number(v) || 0      // counts arrive as strings
const spend = (v) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 1 ? 4 : 2 }).format(v)
const dayName = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
// The API takes whole seconds.
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`

// Why the activity can't be shown: `needed` (no key, or not allowed) and
// `rejected` (a key OpenRouter won't take here) need the owner.
class Refused extends Error { constructor(state) { super(state); this.state = state } }

async function query(token, body) {
  const res = await fetch(`/api/keys/use/${KEY}/${HOST}${PATH}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (res.status === 423) throw new Error('Your key vault is locked. Unlock it in Settings › Keys')
  if (res.headers.get('X-Vault-Denied')) throw new Refused('needed')
  if (res.status === 401 || res.status === 403) throw new Refused('rejected')
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
  const { data } = await res.json()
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

// Kept for five minutes across visits to Home; Refresh starts a new version.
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
  .or-dash { display: grid; gap: 14px; container: or-dash / inline-size; }
  /* As tall as its period buttons, so the heading stays put when they appear. */
  .or-dash .or-home-head { min-height: 34px; }
  @media (pointer: coarse) { .or-dash .or-home-head { min-height: 50px; } }
  .or-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
  .or-stat { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 8px; padding: 12px 14px; }
  .or-stat h3 { grid-column: 1 / -1; margin: 0; font-size: 13px; font-weight: 400; color: var(--muted); }
  .or-stat strong { font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .or-stat small { grid-column: 1 / -1; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .or-spark { width: 56px; height: 24px; overflow: visible; fill: none; stroke: color-mix(in srgb, var(--text) 60%, var(--bg)); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .or-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .or-panel h3 { margin: 0 0 4px; font-size: 14.5px; font-weight: 600; }
  .or-panel .or-rk-row { grid-template-columns: 20px minmax(0, 1fr) auto; }
  .or-panel .or-rk-name { flex-wrap: nowrap; }
  .or-swatch { display: inline-block; width: 8px; height: 8px; border-radius: 50%; align-self: center; margin-right: 2px; flex: none; }
  .or-chart-head { display: flex; justify-content: space-between; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; margin-bottom: 12px; }
  .or-chart-head h3 { margin: 0; }
  .or-chart-head span { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .or-bars { display: flex; align-items: stretch; height: 160px; border-bottom: 1px solid var(--border); }
  .or-day { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; padding: 0 min(3px, 12%); }
  .or-day.is-on { background: var(--hover-wash, var(--surface-2)); }
  .or-day i { display: block; flex: none; }
  .or-day i:first-child { border-radius: 3px 3px 0 0; }
  .or-axis { display: flex; justify-content: space-between; margin: 5px 0 6px; color: var(--muted); font-size: 12px; }
  @container or-dash (max-width: 860px) { .or-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @container or-dash (max-width: 560px) {
    .or-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .or-stat:last-child { grid-column: 1 / -1; }
    .or-pair { grid-template-columns: minmax(0, 1fr); }
  }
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
      <h3>{label}</h3>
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
      {title && <h3>{title}</h3>}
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
        <h3>Usage by model</h3>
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

const SETUP = {
  needed: ['Connect your activity', null],
  pending: ['Waiting for your key', 'Paste the management key in the Möbius card and allow it. This updates by itself.'],
  denied: ['Activity not connected', 'The key request was declined. You can ask again whenever you like.'],
  paused: ['Activity paused', `This app is switched off on the key's page in Settings › Keys › ${KEY}. Switch it back on there, then check again.`],
  rejected: ['OpenRouter refused the key', `It has to be a management key that can read analytics; the key that runs models can't. Make a new one and replace it in Settings › Keys › ${KEY}.`],
}

function Connect({ state, onAsk, onRetry }) {
  const [title, text] = SETUP[state]
  const retry = state === 'rejected' || state === 'paused'
  return (
    <section className="or-card or-status" aria-live="polite">
      <div>
        <div className="or-status-title">{title}</div>
        <div className="or-status-sub">{text || 'See your spending, requests, tokens and top models here. OpenRouter shows these only to a management key, which is separate from the one that runs your models.'}</div>
      </div>
      {state !== 'pending' && state !== 'paused' && (
        <ol className="or-steps">
          <li>Create a key on <a className="or-link" href="https://openrouter.ai/settings/management-keys" target="_blank" rel="noopener noreferrer">OpenRouter's Management Keys page</a> and choose <strong>Read only</strong>. It can't run models or change anything.</li>
          <li>{state === 'rejected' ? <>Replace the old key with it in Settings › Keys, then press <strong>Check again</strong>.</>
            : <>Press <strong>Connect activity</strong> and paste the key into the Möbius card. It goes straight to your key vault; this app never sees it.</>}</li>
        </ol>
      )}
      <div className="or-actions">
        <button type="button" className="or-btn" onClick={retry ? onRetry : onAsk} disabled={state === 'pending'}>
          {state === 'pending' ? <Clock width={16} height={16} /> : retry ? <ArrowRotateCw width={16} height={16} /> : <Key width={16} height={16} />}
          {state === 'pending' ? 'Waiting for the key…' : retry ? 'Check again' : 'Connect activity'}
        </button>
      </div>
    </section>
  )
}

// Until `ready`, when the connection is still being checked, it only holds its place.
export function Dashboard({ ready, token, catalog, version, askKey }) {
  const [days, setDays] = useState(30)
  const [state, setState] = useState('loading')   // loading | ok | error | a key of SETUP
  const [data, setData] = useState(null)
  const [message, setMessage] = useState('')
  const [tries, setTries] = useState(0)
  const latest = useRef(0)

  // Only the latest read may show its answer; the last one stays up meanwhile.
  useEffect(() => {
    if (!ready) return
    const read = ++latest.current
    activity(token, days, version).then(
      (answer) => { if (read === latest.current) { setData(answer); setState('ok') } },
      (e) => { if (read === latest.current) { setMessage(e.message); setState(e instanceof Refused ? e.state : 'error') } })
    return () => { latest.current++ }
  }, [ready, token, days, version, tries])
  const retry = () => { setState('loading'); setTries((n) => n + 1) }

  // Asking again is how the app learns the owner's answer.
  const ask = useCallback(async () => {
    try {
      const body = await askKey(), answer = body.sites_request || body.status
      if (answer === 'granted') retry()
      else setState(answer)
    } catch (e) { setMessage(e.message); setState('error') }
  }, [askKey])
  useEffect(() => {
    if (state !== 'pending') return
    const id = setInterval(() => { if (window.mobius?.visible !== false) ask() }, 4000)
    return () => clearInterval(id)
  }, [state, ask])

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
    <section className="or-dash" aria-labelledby="or-dash-h">
      <div className="or-home-head">
        <h2 id="or-dash-h">Activity</h2>
        {data && (
          <div className="or-rk-range" role="group" aria-label="Period">
            {RANGES.map((r) => <button key={r.days} type="button" aria-pressed={days === r.days} onClick={() => { setState('loading'); setDays(r.days) }}>{r.label}</button>)}
          </div>
        )}
      </div>
      {SETUP[state] ? <Connect state={state} onAsk={ask} onRetry={retry} />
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
    </section>
  )
}
