// The Rules page and the credits line, against a stand-in OpenRouter account.
import assert from 'node:assert/strict'
import test from 'node:test'
import { BASIC, dom, GEMINI, json, OPUS, pickOf, settled, startMobius } from './harness.mjs'

const dialog = dom.window.HTMLDialogElement.prototype
dialog.showModal ??= function () { this.setAttribute('open', '') }
dialog.close ??= function () { this.removeAttribute('open'); this.dispatchEvent(new dom.window.Event('close')) }

const says = (message, status) => json({ error: { code: status, message } }, status)
const keyRow = (hash, over = {}) => ({ hash, name: hash, label: `sk-${hash}`, disabled: false, limit: null, limit_remaining: null, limit_reset: null, usage: 1.5,
  created_at: '2026-01-01T00:00:00Z', last_used_at: null, expires_at: null, workspace_id: 'ws-1', ...over })
const MINE = keyRow('mobius', { limit: 20, limit_remaining: 5, limit_reset: 'weekly', usage: 60 })

// An account with one workspace. `sent` records every change asked for. A model list is
// answered with lasting ids, whichever id was sent, and a version keeps its ending.
function account(openrouter, { keys = [MINE, keyRow('laptop')], rules = {}, budgets = [] } = {}) {
  const lasting = (id) => { const m = openrouter.publicModels?.find((x) => x.id === id); return m ? m.canonical_slug + (id.match(/:.*/)?.[0] || '') : id }
  const stored = (body) => Object.fromEntries(Object.entries(body).map(([field, value]) => [field, /_models$/.test(field) && value ? value.map(lasting) : value]))
  const or = { keys: keys.map((row) => ({ ...row })), rules, budgets, sent: [], refuse: null, scope: null, down: null }
  openrouter.key = { label: MINE.label, workspace_id: 'ws-1', usage: 60, limit: 20, limit_remaining: 5, limit_reset: 'weekly',
    budgets: [{ scope: 'workspace', reset_interval: 'monthly', limit_usd: 50, spend_usd: 12, remaining_usd: 38 }] }
  openrouter.manage = (method, path, body, headers) => {
    if (method !== 'GET') { or.sent.push({ method, path, body, headers }); if (or.refuse) return or.refuse() }
    const down = or.down?.(path)
    if (down) return down
    const [, kind, id, , interval] = path.split('?')[0].split('/')
    if (kind === 'keys') {
      if (method === 'GET') { const from = Number(new URLSearchParams(path.split('?')[1]).get('offset')); return json({ data: or.keys.slice(from, from + 100) }) }
      const row = or.keys.find((x) => x.hash === id)
      Object.assign(row, body)
      return json({ data: row })
    }
    if (path.startsWith('/workspaces?')) return or.scope?.() || json({ data: [{ id: 'ws-1' }], total_count: 1 })
    if (kind === 'workspaces' && interval === undefined && !path.endsWith('/budgets')) return json({ data: { id: 'ws-1', name: or.name || 'Default', default_guardrail_id: 'g-1' } })
    if (kind === 'workspaces') return method === 'GET' ? json({ data: or.budgets }) : json({ data: {} })
    if (kind === 'guardrails') { if (method === 'PATCH') Object.assign(or.rules, stored(body)); return json({ data: { ...or.rules } }) }
  }
  return or
}
const type = (view, label, value) => settled(() => {
  const input = [...view.box.querySelectorAll('dialog label')].find((el) => el.textContent.startsWith(label)).querySelector('input, select')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
  input.dispatchEvent(new dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const tick = (view, name) => settled(() => [...view.box.querySelectorAll('dialog .or-check')].find((el) => el.textContent.startsWith(name)).querySelector('input').click())
const toggle = (view, label) => settled(() => [...view.box.querySelectorAll('[role="switch"]')].find((el) => document.getElementById(el.getAttribute('aria-labelledby'))?.textContent === label).click())
const alert = (view) => [...view.box.querySelectorAll('[role="alert"]')].map((el) => el.textContent.trim()).join(' ')
const start = async (t, page, options) => {
  const mobius = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  const or = account(mobius.openrouter, options)
  const a = await mobius.open('A')
  if (page) await a.press(page)
  return { ...mobius, or, a }
}

test('Home shows the credits left, and warns when they are low or gone', async (t) => {
  const { openrouter, a } = await start(t)
  for (const [used, shown] of [[60, /\$40\.00 credits left\$60\.00 used of \$100\.00/], [97, /\$3\.00 credits left.*Running low/], [100, /\$0\.00 credits left.*Only free models work/], [100.5, /-\$0\.50 credits left.*Below zero\. OpenRouter chats stop/]]) {
    openrouter.credits = () => json({ data: { total_credits: 100, total_usage: used } })
    await a.press('Refresh')
    assert.match(a.text(), shown)
  }
})

test('credits point to Activity until its key is there, then ask for the one permission they lack', async (t) => {
  const { openrouter, a } = await start(t)
  assert.match(a.text(), /Connect your activity to see your credits/)
  assert.equal(a.find('Show credits left'), undefined)

  openrouter.activity = () => []   // the key is there, but credits aren't allowed yet
  await a.press('Refresh')
  assert.ok(a.find('Show credits left'))
  assert.equal(a.find('Open Activity'), undefined)
  openrouter.credits = () => json({ data: { total_credits: 100, total_usage: 60 } }); openrouter.activityAsk = 'granted'
  await a.press('Show credits left')
  assert.match(a.text(), /\$40\.00 credits left/)
})

test('Rules asks for its key only when the owner presses the button', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  await a.press('Rules')
  assert.match(a.text(), /Connect your management key/)
  await a.press('Connect management key')
  assert.match(a.text(), /Waiting for your key/)
  account(openrouter); openrouter.manageAsk = 'granted'
  await settled(() => t.mock.timers.tick(4000))
  assert.match(a.text(), /Workspace limits/)
})

test('the app works with one key: there is no way to make, see or delete others', async (t) => {
  const { a, or } = await start(t, 'Rules')
  assert.doesNotMatch(a.text(), /laptop/)
  for (const gone of ['Keys', 'New key', 'Delete']) assert.equal(a.find(gone), undefined, gone)
  assert.deepEqual(or.sent, [])
})

test('Rules shows nothing to change until it knows the workspace of the key Möbius uses', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC)), or = account(openrouter), asked = [], manage = openrouter.manage
  openrouter.manage = (...request) => { asked.push(request[1]); return manage(...request) }
  const known = openrouter.key
  for (const [answer, says, button] of [
    [() => json({}, 502), /Couldn't check the key Möbius uses/, 'Try again'],
    [() => json({ data: { ...known, workspace_id: null } }), /doesn't say which workspace/, 'Try again'],
    [() => json({}, 401), /Connect it on Home first/, 'Go to connection'],
    [() => json({}, 403, { 'X-Vault-Denied': '1' }), /Connect it on Home first/, 'Go to connection'],
  ]) {
    openrouter.keyAnswer = answer
    const a = await open(String(says))
    await a.press('Rules')
    assert.match(a.text(), says)
    assert.equal(a.box.querySelector('[role="switch"]'), null)
    assert.deepEqual(asked, [])
    openrouter.keyAnswer = null
    await a.press(button)
    if (button === 'Try again') assert.match(a.text(), /Your Möbius key.*Workspace limits.*Privacy/)
    else assert.match(a.text(), /Connect OpenRouter/)
    assert.ok(asked.every((path) => !path.includes('default')))
    asked.length = 0
  }
  assert.deepEqual(or.sent, [])
})

test('a workspace is named once, whatever it is called', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC)), or = account(openrouter)
  for (const [name, shown] of [['Default Workspace', 'your Default Workspace.'], ['Team', 'your Team workspace.']]) {
    or.name = name
    const a = await open(name)
    await a.press('Rules')
    assert.ok(a.text().includes(`cover every key in ${shown}`), name)
  }
})

test('Rules finds the key Möbius uses among all of them and shows its limit', async (t) => {
  const { a } = await start(t, 'Rules', { keys: [...Array.from({ length: 120 }, (_, i) => keyRow(`key-${i}`)), MINE] })
  assert.match(a.text(), /Your Möbius key.*mobius\$20\.00\$15\.00 spent this week/)
})

test('a key limit is saved on that key alone, and sends only what changed', async (t) => {
  const { a, or } = await start(t, 'Rules')
  await a.press('Key limit')
  await type(a, 'Spending limit', '30')
  await a.press('Save')
  await a.press('Key limit')
  await type(a, 'Starts over', 'monthly')
  await a.press('Save')
  assert.match(a.text(), /\$30\.00.*spent this month/)
  await a.press('Key limit')
  await a.press('Remove limit')
  assert.deepEqual(or.sent.map(({ method, path, body }) => ({ method, path, body })),
    [{ limit: 30 }, { limit_reset: 'monthly' }, { limit: null, limit_reset: null }].map((body) => ({ method: 'PATCH', path: '/keys/mobius', body })))
  assert.match(a.text(), /Key limitmobiusNo limit/)
})

test('a key that can\'t be told apart is not changed', async (t) => {
  const { a } = await start(t, 'Rules', { keys: [MINE, { ...MINE, hash: 'twin' }] })
  assert.match(a.text(), /didn't list the key Möbius uses/)
  assert.equal(a.find('Key limit'), undefined)
  assert.ok(a.find('Each month'))
})

test('an amount that could mean two things is not guessed', async (t) => {
  const { a, or } = await start(t, 'Rules')
  await a.press('Key limit')
  for (const amount of ['1,000', '-5', 'ten', '0', '']) {
    await type(a, 'Spending limit', amount)
    await a.press('Save')
    assert.match(alert(a), /Enter dollars above 0/, amount)
  }
  assert.deepEqual(or.sent, [])
})

test('a read-only key is told apart from a change that may have gone through', async (t) => {
  const { a, or } = await start(t, 'Rules')
  or.refuse = () => says('Management key does not have permission for this request', 403)
  await a.press('Key limit')
  await type(a, 'Spending limit', '30')
  await a.press('Save')
  assert.match(alert(a), /may be read-only/)
  assert.doesNotMatch(alert(a), /may have gone through/)
  or.refuse = () => json({}, 502)
  await a.press('Save')
  assert.match(alert(a), /may have gone through/)
})

test('a key that stopped working brings up what to do, and never says the change may have gone through', async (t) => {
  for (const [answer, card] of [[() => says('No auth credentials found', 401), /OpenRouter refused the key.*Replace the old key/], [() => json({}, 403, { 'X-Vault-Denied': '1' }), /Connect your management key/]]) {
    for (const change of [
      async (a) => { await a.press('Key limit'); await type(a, 'Spending limit', '30'); await a.press('Save') },
      (a) => toggle(a, 'Block training on paid models'),
    ]) {
      const { a, or } = await start(t, 'Rules')
      or.refuse = or.down = answer
      await change(a)
      assert.equal(a.box.querySelector('dialog'), null)
      assert.match(a.text(), card)
      assert.doesNotMatch(a.text(), /may have gone through|rejected|needed\./)
    }
  }
})

test('a change the key may not make, on a key that still works, is said beside it', async (t) => {
  const { a, or } = await start(t, 'Rules')
  or.refuse = () => json({}, 403, { 'X-Vault-Denied': '1' })
  await toggle(a, 'Block training on paid models')
  assert.match(alert(a), /This wasn't saved: the app may not use the key for it\./)
})

test('a key limit that fails after its pop-up was closed still says so', async (t) => {
  const { a, or } = await start(t, 'Rules')
  let answer
  const later = new Promise((done) => { answer = done })
  or.refuse = () => later.then(() => json({}, 502))
  await a.press('Key limit')
  await type(a, 'Spending limit', '30')
  await a.press('Save')
  await a.press('Close key limit')
  assert.equal(alert(a), '')
  await settled(answer)
  assert.match(alert(a), /may have gone through/)
})

test('a locked key is told apart from a change that may have gone through', async (t) => {
  const { a, or } = await start(t, 'Rules')
  or.refuse = () => json({}, 423, { 'X-Vault-Denied': '1' })
  await a.press('Key limit')
  await type(a, 'Spending limit', '30')
  await a.press('Save')
  assert.equal(alert(a), 'Your key is locked. Unlock it in Settings › Keys.')
  // The vault answers 502 both before and after it sent the request, so that one stays open.
  or.refuse = () => json({ reason: 'openrouter.ai could not be reached' }, 502, { 'X-Vault-Denied': '1' })
  await a.press('Save')
  assert.match(alert(a), /could not be reached\. The change may have gone through/)
})

test('a workspace limit follows OpenRouter\'s order of periods', async (t) => {
  const { a, or } = await start(t, 'Rules', { budgets: [{ reset_interval: 'monthly', limit_usd: 50 }] })
  assert.match(a.text(), /Each month.*\$50\.00.*\$12\.00 spent/)
  await a.press('Each week')
  await type(a, 'Spending limit', '60')
  await a.press('Save')
  assert.match(alert(a), /has to be less than the “each month” limit of \$50\.00/)
  await type(a, 'Spending limit', '20')
  await a.press('Save')
  assert.deepEqual([or.sent[0].method, or.sent[0].path, or.sent[0].body], ['PUT', '/workspaces/ws-1/budgets/weekly', { limit_usd: 20 }])
  await a.press('Each month')
  await a.press('Remove limit')
  assert.deepEqual([or.sent[1].method, or.sent[1].path], ['DELETE', '/workspaces/ws-1/budgets/monthly'])
})

test('a limit that can\'t be saved while OpenRouter is down says so, and the page keeps what it had', async (t) => {
  const { a, or } = await start(t, 'Rules', { budgets: [{ reset_interval: 'monthly', limit_usd: 50 }] })
  await a.press('Each month')
  await type(a, 'Spending limit', '60')
  or.refuse = or.down = () => json({}, 502)
  await a.press('Save')
  assert.match(alert(a), /OpenRouter answered 502\. The change may have gone through/)
  await a.press('Close limit: each month')
  assert.match(a.text(), /Key limitmobius\$20\.00.*Each month.*\$50\.00.*Blocked models/)
  or.refuse = or.down = null
  await a.press('Each month')
  await type(a, 'Spending limit', '60')
  await a.press('Save')
  assert.match(a.text(), /Each month.*\$60\.00/)
})

test('trying again closes a pop-up whose part could not be read, and it stays closed', async (t) => {
  for (const [popup, broken, message] of [
    ['Each month', '/guardrails', /Couldn't load your spending limits/],
    ['Key limit', '/guardrails', /Couldn't load its spending limit/],
    ['Blocked models', '/keys', /Couldn't load your privacy and model rules/],
  ]) {
    const { a, or } = await start(t)
    or.down = (path) => path.startsWith(broken) && json({}, 502)
    await a.press('Rules')
    let answer
    const later = new Promise((done) => { answer = done })
    or.down = () => later.then(() => json({}, 502))
    await a.press('Try again')
    await a.press(popup)
    assert.ok(a.box.querySelector('dialog'), popup)
    await settled(answer)
    assert.match(a.text(), message)
    assert.equal(a.box.querySelector('dialog'), null, popup)
    or.down = null
    // The first one is for what the key covers.
    await settled(() => [...a.box.querySelectorAll('button')].findLast((el) => el.textContent.trim() === 'Try again').click())
    assert.ok(a.find(popup), popup)
    assert.equal(a.box.querySelector('dialog'), null, popup)
  }
})

test('a privacy rule is on only once OpenRouter says it is', async (t) => {
  const { a, or } = await start(t, 'Rules')
  const label = 'Block training on paid models', on = () => a.box.querySelector('[aria-labelledby="or-p-paid"]').getAttribute('aria-checked')
  or.refuse = () => json({ data: {} })
  await toggle(a, label)
  assert.equal(on(), 'false')
  assert.match(alert(a), /didn't apply this change/)
  or.refuse = null
  await toggle(a, label)
  assert.equal(on(), 'true')
  await toggle(a, label)
  assert.deepEqual(or.sent.map((x) => x.body.enable_paid_model_training), [false, false, null])
})

test('keeping nothing covers every model group and leaves out abuse retention', async (t) => {
  const { a, or } = await start(t, 'Rules', { rules: { enforce_zdr_openai: true } })
  assert.match(a.text(), /On now only for OpenAI models/)
  await toggle(a, 'Only providers that keep nothing')
  const { body } = or.sent[0]
  for (const group of ['anthropic', 'openai', 'google', 'xai', 'other']) assert.equal(body[`enforce_zdr_${group}`], true)
  for (const group of ['google', 'openai', 'other']) assert.equal(body[`allow_safety_retention_${group}`], false)
})

const models = [{ id: OPUS, canonical_slug: `${OPUS}-2026`, name: 'Claude Opus 5.6' }, { id: GEMINI, canonical_slug: `${GEMINI}-2026`, name: 'Gemini Helium' },
  { id: `${OPUS}:batch`, canonical_slug: `${OPUS}-2026`, name: 'Claude Opus 5.6 (batch)' }]
const ticked = (view) => [...view.box.querySelectorAll('dialog .or-check')].filter((el) => el.querySelector('input').checked).map((el) => el.querySelector('small').textContent)

test('a model rule warns when it stops a model Möbius uses, by either of its ids', async (t) => {
  const { openrouter, or, a } = await start(t, null, { rules: { ignored_models: [`${OPUS}-2026`] } })
  openrouter.publicModels = models
  await a.press('Rules')
  assert.match(a.text(), /Möbius chats can't use Claude Opus 5\.6 with these rules/)
  await a.press('Blocked models')
  await tick(a, 'Claude Opus 5.6')
  await tick(a, 'Gemini Helium')
  assert.match(a.text(), /won't be able to use Gemini Helium/)
  await a.press('Save (1)')
  assert.deepEqual(or.sent[0].body, { ignored_models: [GEMINI] })
})

test('a saved model list counts as saved when OpenRouter answers with the other id', async (t) => {
  const { openrouter, or, a } = await start(t, null)
  openrouter.publicModels = models
  await a.press('Rules')
  for (const [list, field] of [['Blocked models', 'ignored_models'], ['Only these models', 'allowed_models']]) {
    await a.press(list)
    await tick(a, 'Gemini Helium')
    await tick(a, 'Claude Opus 5.6 (batch)')
    await a.press('Save (2)')
    assert.equal(alert(a), '', list)
    assert.equal(a.box.querySelector('dialog'), null, list)
    assert.deepEqual(or.rules[field], [`${GEMINI}-2026`, `${OPUS}-2026:batch`])
    // Taking one off and putting it back is no change.
    await a.press(list)
    await tick(a, 'Gemini Helium')
    await tick(a, 'Gemini Helium')
    assert.ok(a.find('Save (2)').disabled, list)
    await a.press(`Close ${list.toLowerCase()}`)
  }
})

test('a rule for one version of a model leaves its other versions alone', async (t) => {
  const { openrouter, or, a } = await start(t, null, { rules: { ignored_models: [`${OPUS}-2026:batch`] } })
  openrouter.publicModels = models
  await a.press('Rules')
  assert.match(a.text(), /Blocked modelsClaude Opus 5\.6 \(batch\)/)
  assert.doesNotMatch(a.text(), /Möbius chats can't use/)
  await a.press('Blocked models')
  assert.deepEqual(ticked(a), [`${OPUS}:batch`])
  await tick(a, 'Claude Opus 5.6anthropic')   // the base model's row
  assert.deepEqual(ticked(a), [`${OPUS}:batch`, OPUS])
  await tick(a, 'Claude Opus 5.6 (batch)')
  assert.deepEqual(ticked(a), [OPUS])
})

test('a list changed somewhere else meanwhile is not overwritten', async (t) => {
  const { openrouter, or, a } = await start(t, null)
  openrouter.publicModels = models
  await a.press('Rules')
  await a.press('Blocked models')
  await tick(a, 'Gemini Helium')
  or.rules.ignored_models = [OPUS]
  for (const time of ['first', 'second']) {
    await a.press('Save (1)')
    assert.match(alert(a), /changed somewhere else/, time)
    assert.deepEqual(or.sent, [], time)
  }
  // Opened again, it starts from the new list and adds to it.
  await a.press('Close blocked models')
  await a.press('Blocked models')
  assert.deepEqual(ticked(a), [OPUS])
  await tick(a, 'Gemini Helium')
  await a.press('Save (2)')
  assert.deepEqual(or.sent[0].body, { ignored_models: [OPUS, GEMINI] })
  assert.equal(a.box.querySelector('dialog'), null)
})

test('a key for one workspace is told apart, and its spending limits are view-only', async (t) => {
  const { a, or } = await start(t, 'Rules', { budgets: [{ reset_interval: 'monthly', limit_usd: 50 }] })
  assert.match(a.text(), /covers your whole account/)
  assert.ok(a.find('Each month'))
  or.scope = () => says('Management key is scoped to a workspace; this request requires an organization-scoped management key', 403)
  await a.press('Home')
  await a.press('Rules')
  assert.match(a.text(), /covers only this workspace/)
  assert.match(a.text(), /View only.*Each month.*\$50\.00/)
  assert.equal(a.find('Each month'), undefined)
  assert.ok(a.find('Blocked models'))
})

test('a replaced key is asked again what it covers', async (t) => {
  const { a, or } = await start(t)
  or.scope = () => says('Management key is scoped to a workspace; this request requires an organization-scoped management key', 403)
  await a.press('Rules')
  assert.match(a.text(), /covers only this workspace/)
  or.refuse = or.down = () => says('No auth credentials found', 401)
  await toggle(a, 'Block training on paid models')
  or.refuse = or.down = or.scope = null
  await a.press('Check again')
  assert.match(a.text(), /covers your whole account/)
  assert.ok(a.find('Each month'))
})

test('a scope OpenRouter does not name is not guessed', async (t) => {
  const { a, or } = await start(t)
  or.scope = () => says('Management key does not have permission for this request', 403)
  await a.press('Rules')
  assert.match(a.text(), /won't say what your management key covers/)
  assert.ok(a.find('Each month'))
})

test('a key allowed before the scope check still works, and is asked about only by its button', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { openrouter, a, or } = await start(t)
  or.scope = () => json({}, 403, { 'X-Vault-Denied': '1' })
  await a.press('Rules')
  assert.match(a.text(), /Key limit/)
  await a.press('Check key scope')
  assert.match(a.text(), /Allow it in the Möbius card/)
  or.scope = null; openrouter.manageAsk = 'granted'
  await settled(() => t.mock.timers.tick(4000))
  assert.match(a.text(), /covers your whole account/)
})
