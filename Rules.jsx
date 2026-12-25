import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Search, Warning } from '@openai/apps-sdk-ui/components/Icon'
import { spend } from './Dashboard.jsx'
import { NEEDS_KEY, useVaultRead } from './KeySetup.jsx'
import { AMOUNT_HELP, INTERVALS, ManageSetup, parseAmount, readGuardrail, readRules, ScopeLine, setBudget, updateGuardrail, updateKey, useScope } from './manage.jsx'
import { Check3, Failed, readPublic, Sheet } from './Models.jsx'
import { signal, useErrorSignal } from './signal.js'
import { Refused } from './vault.js'

const LIMITS = {
  daily: ['Each day', 'starts over at midnight UTC'], weekly: ['Each week', 'starts over on Monday'],
  monthly: ['Each month', 'starts over on the 1st'], lifetime: ['In total', 'never starts over'],
}
// When a key's own limit starts over, and what its spending then counts.
const RESETS = [['', 'Never', 'in total'], ['daily', 'Every day', 'today'], ['weekly', 'Every week', 'this week'], ['monthly', 'Every month', 'this month']]

// OpenRouter asks for zero data retention per group of models.
const GROUPS = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', other: 'other' }
const strictIn = (rules, group) => (rules[`enforce_zdr_${group}`] ?? rules.enforce_zdr) === true
// Providers that keep prompts to prevent abuse count as zero retention unless these say no.
const SAFETY = ['google', 'openai', 'other'].map((group) => `allow_safety_retention_${group}`)
const all = (keys, value) => Object.fromEntries(keys.map((key) => [key, value]))
const strict = (rules) => Object.keys(GROUPS).every((group) => strictIn(rules, group)) && SAFETY.every((key) => rules[key] === false)

// `null` hands a choice back to the account's own settings: a rule can only add to them.
const block = (field) => ({ on: (rules) => rules[field] === false, fields: (on) => ({ [field]: on ? false : null }) })
const PRIVACY = [
  { id: 'paid', label: 'Block training on paid models', hint: 'Skips providers that may train on your prompts.', ...block('enable_paid_model_training') },
  { id: 'free', label: 'Block training on free models', hint: 'Many free models train on prompts, so fewer of them will work.', ...block('enable_free_model_training') },
  { id: 'publish', label: 'Block free models that publish prompts', hint: 'Some free models make prompts public.', ...block('enable_free_model_publication') },
  { id: 'strict', label: 'Only providers that keep nothing', hint: 'Zero data retention. Some models have no such provider and will stop working.',
    on: strict,
    fields: (on) => ({ ...all(['enforce_zdr', ...Object.keys(GROUPS).map((group) => `enforce_zdr_${group}`)], on || null), ...all(SAFETY, on ? false : null) }),
    // Set in part on OpenRouter's site.
    partly: (rules) => {
      const groups = Object.keys(GROUPS).filter((group) => strictIn(rules, group))
      return strict(rules) || !groups.length ? ''
        : groups.length === Object.keys(GROUPS).length ? 'On now, but providers may still keep prompts to prevent abuse.'
        : `On now only for ${groups.map((group) => GROUPS[group]).join(', ')} models.`
    } },
]

const LISTS = [
  { field: 'allowed_models', kind: 'models', label: 'Only these models', none: 'Any model' },
  { field: 'ignored_models', kind: 'models', label: 'Blocked models', none: 'None' },
  { field: 'allowed_providers', kind: 'providers', label: 'Only these providers', none: 'Any provider' },
  { field: 'ignored_providers', kind: 'providers', label: 'Blocked providers', none: 'None' },
]

// A model's lasting id (`also`), as OpenRouter's rules name it. The list gives a version like
// `:free` its base model's one, but a rule keeps the ending.
const lasting = ({ id, canonical_slug: slug }) => [(slug || id).split(':')[0], ...id.split(':').slice(1)].join(':')

// OpenRouter's whole model or provider list. The one read with Möbius's key leaves out
// what the rules already block, so it can't be used to change them.
const readChoices = {
  models: async (token) => (await readPublic('v1/models', token)).map((m) => ({ id: m.id, also: lasting(m), name: m.name || m.id })),
  providers: async (token) => (await readPublic('v1/providers', token)).map((p) => ({ id: p.slug, name: p.name })),
}
function useChoices(token, kind, needed) {
  const [choices, setChoices] = useState(null)   // rows, or { error }
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!needed || Array.isArray(choices)) return
    let live = true
    readChoices[kind](token).then((rows) => { if (live) setChoices(rows) }, (e) => { if (live) setChoices({ error: e.message }) })
    return () => { live = false }
  }, [token, kind, needed, tries])
  return { rows: Array.isArray(choices) ? choices : [], error: choices?.error, loading: !choices, retry: () => { setChoices(null); setTries((n) => n + 1) } }
}
// A rule may name a model by either of its ids; OpenRouter also takes `all`.
const matches = (entry, choice) => entry === 'all' || entry === choice.id || entry === choice.also
// Whether two lists name the same things. OpenRouter answers with a model's lasting id, whichever it was sent.
const sameList = (a, b, choices) => {
  const ids = (list) => JSON.stringify([...new Set((list || []).map((entry) => choices.find((c) => c.id === entry)?.also || entry))].sort())
  return ids(a) === ids(b)
}
const nameOf = (entry, choices) => entry === 'all' ? 'Every model' : choices.find((c) => c.id === entry)?.name || choices.find((c) => c.also === entry)?.name || entry
const brief = (names) => names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')

// Which of the owner's Möbius models these rules leave out, by name.
const leftOut = (rules, models, choices) => models.filter((m) => {
  const choice = choices.find((c) => c.id === m.id) || m
  return (rules.ignored_models || []).some((entry) => matches(entry, choice))
    || (rules.allowed_models?.length && !rules.allowed_models.some((entry) => matches(entry, choice)))
}).map((m) => m.label)

// A new read of the rules, where a part that couldn't be read stays as it was: an open pop-up works with it.
const lastGood = (last, next) => Object.fromEntries(Object.entries(next).map(([part, value]) => [part, !value || value.error ? last[part] : value]))

const SHOWN = 60

function ListSheet({ list, rules, choices, models, busy, error, onSave, onClose }) {
  const saved = rules[list.field] || []
  const [opened] = useState(saved)   // what the ticks started from, whatever is read since
  const [picked, setPicked] = useState(saved)
  const [query, setQuery] = useState('')
  const has = (choice) => picked.some((entry) => matches(entry, choice))
  const toggle = (choice) => setPicked((now) => now.some((entry) => matches(entry, choice)) ? now.filter((entry) => !matches(entry, choice)) : [...now, choice.id])
  // Saved ones OpenRouter no longer lists stay visible, so they can be taken off.
  const options = useMemo(() => {
    const unlisted = saved.filter((entry) => entry === 'all' || !choices.rows.some((c) => matches(entry, c))).map((id) => ({ id, name: nameOf(id, []) }))
    const first = (c) => saved.some((entry) => matches(entry, c))
    return [...unlisted, ...choices.rows.filter(first), ...choices.rows.filter((c) => !first(c)).sort((a, b) => a.name.localeCompare(b.name))]
  }, [choices.rows])
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = options.filter((c) => words.every((word) => `${c.name} ${c.id}`.toLowerCase().includes(word)))
  const stops = list.kind === 'models' && choices.rows.length ? leftOut({ ...rules, [list.field]: picked }, models, choices.rows) : []
  return (
    <Sheet title={list.label} onClose={onClose}>{() => (
      <div className="or-form">
        <div className="or-form-body">
          <label className="or-search"><Search width={16} height={16} aria-hidden="true" />
            <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" spellCheck={false} value={query}
              placeholder={`Search ${list.kind}`} aria-label={`Search ${list.kind}`} onChange={(e) => setQuery(e.target.value)} /></label>
          {choices.error ? <Failed message={`Couldn't load the ${list.kind}. ${choices.error}.`} onRetry={choices.retry} />
            : choices.loading ? <div className="or-wait" role="status" aria-label={`Loading ${list.kind}`} />
            : (
              <div className="or-options" role="group" aria-label={list.label}>
                {found.slice(0, SHOWN).map((c) => <Check3 key={c.id} checked={has(c)} onChange={() => toggle(c)} label={<>{c.name}<small>{c.id}</small></>} />)}
                {!found.length && <div className="or-status-sub">No {list.kind} match.</div>}
                {found.length > SHOWN && <div className="or-status-sub">{found.length - SHOWN} more. Search to find them.</div>}
              </div>
            )}
        </div>
        <div className="or-form-foot">
          {stops.length > 0 && <div className="or-note is-warn is-start"><Warning width={16} height={16} /> <span>Möbius chats won't be able to use {brief(stops)}.</span></div>}
          {error && <div className="or-note is-bad is-start" role="alert"><Warning width={16} height={16} /> {error}.</div>}
          <button type="button" className="or-btn is-ghost" onClick={() => setPicked([])} disabled={busy || !picked.length}>Clear</button>
          <button type="button" className="or-btn is-strong" onClick={() => onSave(picked, opened)} disabled={busy || choices.loading || Boolean(choices.error) || sameList(picked, saved, choices.rows)}>
            {busy ? 'Saving…' : `Save${picked.length ? ` (${picked.length})` : ''}`}
          </button>
        </div>
      </div>
    )}</Sheet>
  )
}

// Sets one spending limit. `check` says why an amount can't be used; `reset` is when
// it starts over, for a limit that lets you choose.
function LimitSheet({ title, limit, reset, hint, check, busy, error, onSave, onClose }) {
  const saved = limit == null ? '' : String(limit)
  const [text, setText] = useState(saved)
  const [starts, setStarts] = useState(reset)
  const [problem, setProblem] = useState('')
  const save = (e) => {
    e.preventDefault()
    // One already set may be an amount this form wouldn't take, like 0.
    const amount = saved && text === saved ? limit : parseAmount(text)
    const wrong = Number.isNaN(amount) ? AMOUNT_HELP : check?.(amount)
    setProblem(wrong || '')
    if (!wrong) onSave(amount, starts)
  }
  const note = problem || error
  return (
    <Sheet title={title} onClose={onClose}>{() => (
      <form className="or-form" onSubmit={save}>
        <div className="or-form-body">
          <label className="or-field">Spending limit (US dollars)
            <input type="text" inputMode="decimal" autoComplete="off" enterKeyHint="done" placeholder="No limit" value={text} onChange={(e) => setText(e.target.value)} /></label>
          {reset != null && (
            <label className="or-field">Starts over
              <span className="or-select">
                <select value={starts} onChange={(e) => setStarts(e.target.value)}>{RESETS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
                <ChevronDown width={14} height={14} aria-hidden="true" />
              </span></label>
          )}
          <div className="or-status-sub">{hint}</div>
          {note && <div className="or-note is-bad" role="alert"><Warning width={16} height={16} /> {note}.</div>}
        </div>
        <div className="or-form-foot">
          {limit != null && <button type="button" className="or-btn is-ghost is-start" onClick={() => onSave(null, '')} disabled={busy}>Remove limit</button>}
          <button type="submit" className="or-btn is-strong" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    )}</Sheet>
  )
}

// OpenRouter's rule for a workspace: a longer period always has the larger limit.
const outOfOrder = (interval, limits) => (amount) => {
  const at = INTERVALS.indexOf(interval)
  const under = INTERVALS.slice(0, at).findLast((x) => limits[x] >= amount), over = INTERVALS.slice(at + 1).find((x) => limits[x] <= amount)
  return under ? `This has to be more than the “${LIMITS[under][0].toLowerCase()}” limit of ${spend(limits[under])}`
    : over ? `This has to be less than the “${LIMITS[over][0].toLowerCase()}” limit of ${spend(limits[over])}` : ''
}

function Bar({ spent, limit }) {
  const percent = limit > 0 ? Math.min(100, (spent / limit) * 100) : 100
  return <div className="or-spend-bar" aria-hidden="true"><div className={`or-spend-fill${percent >= 100 ? ' is-out' : percent >= 80 ? ' is-high' : ''}`} style={{ width: `${percent}%` }} /></div>
}

// `account` is the key Möbius runs models with, as OpenRouter describes it: this page
// has its own limit and the rules of its workspace. `models` are the owner's picks, and `retention` says
// which of them have a provider that keeps nothing. Without an account that names its
// workspace there is nothing to show: `onCheck` checks the key again.
export function RulesPage({ token, keyState, account, models, retention, askKey, askVault, onChanged, onCheck, onConnect }) {
  const workspace = account?.workspace_id, label = account?.label
  const readNow = () => readRules(token, account)
  const read = useMemo(() => workspace ? readNow : null, [token, workspace, label])
  const { state, data, setData, message, ask, retry, answered } = useVaultRead(read, askKey)
  const scope = useScope(token, state === 'ok', askVault)
  // OpenRouter lets only a key for the whole account change a workspace's limits.
  const fixedLimits = scope.data === 'workspace'
  const [open, setOpen] = useState('')   // 'key', an interval or a list's field
  const [busy, setBusy] = useState('')   // what is being saved
  const [failure, setFailure] = useState(null)   // { of, message }
  useErrorSignal('rules', failure?.message)

  const { key, rules, budgets } = data || {}
  const values = rules?.values || {}
  const list = LISTS.find((x) => x.field === open)
  // Trying again can lose the part an open pop-up works with: the pop-up closes, and stays closed.
  const lost = Boolean(list ? rules?.error : LIMITS[open] ? budgets?.error : open && !key?.hash)
  useEffect(() => { if (lost) setOpen('') }, [lost])
  const modelChoices = useChoices(token, 'models', list?.kind === 'models' || Boolean(values.allowed_models?.length || values.ignored_models?.length))
  const providerChoices = useChoices(token, 'providers', list?.kind === 'providers' || Boolean(values.allowed_providers?.length || values.ignored_providers?.length))
  const choicesOf = (x) => x.kind === 'models' ? modelChoices : providerChoices
  const spentIn = (interval) => account?.budgets?.find((b) => b.scope === 'workspace' && (b.reset_interval || 'lifetime') === interval)?.spend_usd
  // Compared by both ids a model has, which only the loaded list knows.
  const stopped = modelChoices.rows.length ? leftOut(values, models, modelChoices.rows) : []
  const unkept = retention.state === 'ok' ? models.filter((m) => !retention.byModel.get(m.id)?.strict.size).map((m) => m.label) : []

  const run = async (of, work) => {
    setBusy(of); setFailure(null)
    try { await work(); signal('rule_changed', { rule: of }); setOpen((now) => now === of ? '' : now); onChanged() } catch (e) {
      // The key can't be used at all: reading again brings up the card that says what to do.
      if (e instanceof Refused) {
        setFailure({ of, message: `This wasn't saved: ${e.state === 'rejected' ? 'OpenRouter refused the key' : 'the app may not use the key for it'}` })
        setOpen(''); setBusy(''); retry()
        return
      }
      setFailure({ of, message: e.unsure ? `${e.message}. The change may have gone through` : e.message })
      if (e.unsure) readNow().then((next) => setData((last) => lastGood(last, next)), () => {})
    }
    setBusy('')
  }
  const showRules = (next) => setData((now) => ({ ...now, rules: { ...now.rules, values: next } }))
  // OpenRouter's answer is what counts, not what was asked for.
  const saveRules = async (fields, took) => {
    const next = await updateGuardrail(token, rules.id, fields)
    showRules(next)
    if (!took(next)) throw new Error('OpenRouter didn\'t apply this change')
  }
  const togglePrivacy = (x) => run(x.id, () => saveRules(x.fields(!x.on(values)), (next) => x.on(next) !== x.on(values)))
  // OpenRouter replaces a whole list, so one changed elsewhere since the pop-up opened is
  // shown, not overwritten, however often Save is pressed.
  const saveList = (picked, opened) => run(open, async () => {
    const same = (a, b) => sameList(a, b, choicesOf(list).rows)
    const now = await readGuardrail(token, rules.id).catch((e) => { if (e.status === 404) return {}; throw e })
    if (!same(now[open], opened)) {
      showRules(now)
      throw new Error('This list was changed somewhere else. Close this and open it again to see the new one')
    }
    await saveRules({ [open]: picked.length ? picked : null }, (next) => same(next[open], picked))
  })
  const saveKeyLimit = (limit, reset) => run('key', async () => {
    // Only what changed, so a change made elsewhere meanwhile stays.
    const fields = Object.fromEntries(Object.entries({ limit, limit_reset: reset || null }).filter(([field, value]) => value !== (key[field] ?? null)))
    if (!Object.keys(fields).length) return
    const next = await updateKey(token, key.hash, fields)
    setData((now) => ({ ...now, key: next }))
  })
  const saveLimit = (amount) => run(open, async () => {
    await setBudget(token, workspace, open, amount)
    setData((now) => ({ ...now, budgets: { limits: { ...now.budgets.limits, [open]: amount ?? undefined } } }))
  })

  const spentWhen = RESETS.find(([id]) => id === (key?.limit_reset || ''))?.[2]
  const show = (id) => { setFailure(null); setOpen(id) }
  const failed = (of) => failure?.of === of ? failure.message : ''
  const problem = (of) => failed(of) && !open && <div className="or-note is-bad" role="alert"><Warning width={16} height={16} /> {failed(of)}.</div>
  const unavailable = (part, what) => <Failed message={`Couldn't load ${what}. ${part.error}.`} onRetry={retry} />

  return (
    <div className="or-wrap">
      <header className="or-page-head">
        <h1>Rules</h1>
        <p>What the key Möbius uses may spend, and which models and providers it may use.</p>
      </header>
      {!workspace && (keyState === 'none' || keyState === 'rejected') ? (
        <div className="or-empty">
          <div>Rules belong to the key Möbius uses. Connect it on Home first.</div>
          <button type="button" className="or-btn is-strong" onClick={onConnect}>Go to connection</button>
        </div>
      ) : !workspace && keyState !== 'checking' ? <Failed onRetry={onCheck}
        message={account ? 'OpenRouter doesn\'t say which workspace the key Möbius uses is in, so its rules can\'t be shown.' : 'Couldn\'t check the key Möbius uses, so its rules can\'t be shown.'} />
        : NEEDS_KEY.has(state) ? <ManageSetup state={state} onAsk={ask} onRetry={retry} onAnswered={answered} />
        : state === 'error' ? <Failed message={`Couldn't load your rules. ${message}.`} onRetry={retry} />
        : !data ? <div className="or-wait" role="status" aria-label="Loading your rules" />
        : (
          <>
            <ScopeLine scope={scope} />
            <section className="or-group" aria-labelledby="or-key-h">
              <h2 id="or-key-h">Your Möbius key</h2>
              {key?.error ? unavailable(key, 'its spending limit')
                : !key ? <p>OpenRouter didn't list the key Möbius uses, so its own limit can't be changed here.</p> : (
                  <ul className="or-list">
                    <li className="or-line or-row">
                      <div className="or-line-main">
                        <div className="or-line-title"><button type="button" className="or-row-open" onClick={() => show('key')} aria-haspopup="dialog">Key limit</button></div>
                        <div className="or-line-sub">{key.name}</div>
                        {problem('key')}
                      </div>
                      <div className="or-line-side">
                        {key.limit == null ? <>No limit<br />{spend(key.usage)} spent</>
                          : <><strong>{spend(key.limit)}</strong><Bar spent={key.limit - key.limit_remaining} limit={key.limit} />{spend(key.limit - key.limit_remaining)} spent {spentWhen}</>}
                      </div>
                      <ChevronRight className="or-line-go" width={16} height={16} aria-hidden="true" />
                    </li>
                  </ul>
                )}
            </section>

            <section className="or-group" aria-labelledby="or-limits-h">
              <h2 id="or-limits-h">Workspace limits</h2>
              <p>These, and the rules below, cover every key in your {/workspace$/i.test(rules.name || 'workspace') ? rules.name || 'workspace' : `${rules.name} workspace`}.</p>
              {fixedLimits && <p>View only. Changing these takes a management key for the whole account.</p>}
              {budgets.error ? unavailable(budgets, 'your spending limits') : (
                <ul className="or-list">
                  {INTERVALS.map((x) => {
                    const limit = budgets.limits[x], spent = limit == null ? null : spentIn(x)
                    return (
                      <li key={x} className={`or-line${fixedLimits ? '' : ' or-row'}`}>
                        <div className="or-line-main">
                          <div className="or-line-title">{fixedLimits ? LIMITS[x][0]
                            : <button type="button" className="or-row-open" onClick={() => show(x)} aria-haspopup="dialog">{LIMITS[x][0]}</button>}</div>
                          <div className="or-line-sub">{LIMITS[x][1][0].toUpperCase() + LIMITS[x][1].slice(1)}</div>
                          {problem(x)}
                        </div>
                        <div className="or-line-side">
                          {limit == null ? 'No limit' : <strong>{spend(limit)}</strong>}
                          {spent != null && <><Bar spent={spent} limit={limit} />{spend(spent)} spent</>}
                        </div>
                        {!fixedLimits && <ChevronRight className="or-line-go" width={16} height={16} aria-hidden="true" />}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            {rules.error ? unavailable(rules, 'your privacy and model rules') : (
              <>
                <section className="or-group" aria-labelledby="or-privacy-h">
                  <h2 id="or-privacy-h">Privacy</h2>
                  <p>Your account's own <a className="or-link" href="https://openrouter.ai/settings/privacy" target="_blank" rel="noopener noreferrer">privacy settings</a> still apply, and may already be stricter than these.</p>
                  <ul className="or-list">
                    {PRIVACY.map((x) => (
                      <li key={x.id} className="or-line">
                        <div className="or-line-main">
                          <div className="or-line-title" id={`or-p-${x.id}`}>{x.label}</div>
                          <div className="or-line-sub">{x.hint} {x.partly?.(values)}</div>
                          {x.id === 'strict' && unkept.length > 0 && <div className="or-line-sub">{x.on(values) ? 'Stopped' : 'Would stop'} in Möbius: {brief(unkept)}.</div>}
                          {problem(x.id)}
                        </div>
                        <button type="button" className="or-toggle" role="switch" aria-checked={x.on(values)} aria-labelledby={`or-p-${x.id}`} disabled={Boolean(busy)} onClick={() => togglePrivacy(x)}>
                          <span className="or-track" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>

                <section className="or-group" aria-labelledby="or-lists-h">
                  <h2 id="or-lists-h">Models and providers</h2>
                  {stopped.length > 0 && <div className="or-note is-warn"><Warning width={16} height={16} /> <span>Möbius chats can't use {brief(stopped)} with these rules.</span></div>}
                  <ul className="or-list">
                    {LISTS.map((x) => {
                      const saved = values[x.field] || []
                      return (
                        <li key={x.field} className="or-row or-line">
                          <div className="or-line-main">
                            <div className="or-line-title"><button type="button" className="or-row-open" onClick={() => show(x.field)} aria-haspopup="dialog">{x.label}</button></div>
                            <div className="or-line-sub">{saved.length ? brief(saved.map((entry) => nameOf(entry, choicesOf(x).rows))) : x.none}</div>
                            {problem(x.field)}
                          </div>
                          {saved.length > 0 && <div className="or-line-side"><strong>{saved.length}</strong></div>}
                          <ChevronRight className="or-line-go" width={16} height={16} aria-hidden="true" />
                        </li>
                      )
                    })}
                  </ul>
                </section>
              </>
            )}
          </>
        )}
      {list && <ListSheet key={open} list={list} rules={values} choices={choicesOf(list)} models={models} busy={busy === open} error={failed(open)} onSave={saveList} onClose={() => setOpen('')} />}
      {open === 'key' && key?.hash && <LimitSheet title="Key limit" limit={key.limit} reset={key.limit_reset || ''} busy={busy === open} error={failed(open)} onSave={saveKeyLimit} onClose={() => setOpen('')}
        hint="For the key Möbius uses. When it's reached, your OpenRouter chats stop until it starts over or you raise it." />}
      {LIMITS[open] && budgets?.limits && <LimitSheet key={open} title={`Limit: ${LIMITS[open][0].toLowerCase()}`} limit={budgets.limits[open]} check={outOfOrder(open, budgets.limits)} busy={busy === open} error={failed(open)} onSave={saveLimit} onClose={() => setOpen('')}
        hint={`Shared by every key in the workspace; ${LIMITS[open][1]}. When it's reached, they all stop, including your Möbius chats on OpenRouter.`} />}
    </div>
  )
}
