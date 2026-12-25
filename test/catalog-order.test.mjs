// Checks that older catalogue data never replaces newer, and what each page shows.
import assert from 'node:assert/strict'
import test from 'node:test'
import { act, OPUS, GEMINI, DEEPSEEK, BASIC, OLD, NEW, pickOf, DECLARED, json, setPageWidth, settled, startMobius } from './harness.mjs'

test('a late answer from an older catalogue read never replaces newer effort levels', async (t) => {
  const { openrouter, hold, open, levels } = startMobius(t, pickOf(BASIC))
  const older = hold('A', 'catalogue'), newer = hold('A', 'catalogue')
  openrouter.levels = OLD
  const a = await open('A')
  openrouter.levels = NEW
  await a.press('Refresh')
  await newer.release()
  assert.deepEqual(levels(), { [OPUS]: NEW })
  await older.release()
  assert.deepEqual(levels(), { [OPUS]: NEW })
})

test('an older catalogue read that answers first is not used either', async (t) => {
  const { openrouter, writes, hold, open } = startMobius(t, pickOf(BASIC))
  const older = hold('A', 'catalogue'), newer = hold('A', 'catalogue')
  openrouter.levels = OLD
  const a = await open('A')
  openrouter.levels = NEW
  await a.press('Refresh')
  await older.release()
  assert.deepEqual(writes, [])
  await newer.release()
  assert.deepEqual(writes, [{ [OPUS]: NEW }])
})

test('a late failure of an older catalogue read leaves the newer list on screen', async (t) => {
  const { hold, open } = startMobius(t, pickOf(BASIC))
  const older = hold('A', 'catalogue')
  const a = await open('A')
  await a.press('Refresh')
  await older.release(json({}, 503))
  await a.press('Models')
  assert.doesNotMatch(a.text(), /Couldn't load OpenRouter's models/)
})

test('once the catalogue is allowed, a slow read is left to finish', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { openrouter, hold, open, levels } = startMobius(t, pickOf(BASIC))
  const refused = hold('A', 'catalogue'), slow = hold('A', 'catalogue')
  openrouter.levels = NEW
  const a = await open('A')
  await refused.release(json({}, 403, { 'X-Vault-Denied': '1' }))
  await a.press('Models')
  await a.press('Allow the model list')
  for (let check = 0; check < 2; check++) {
    await settled(() => t.mock.timers.tick(4000))
    assert.equal(openrouter.reads, 2)
  }
  await slow.release()
  assert.deepEqual(levels(), { [OPUS]: NEW })
})

test('two windows: an automatic save that lost the race never puts older levels back', async (t) => {
  const { openrouter, writes, hold, open, levels } = startMobius(t, pickOf(BASIC))
  const save = hold('A', 'save')
  openrouter.levels = OLD
  await open('A')
  openrouter.levels = NEW
  await open('B')
  assert.deepEqual(levels(), { [OPUS]: NEW })
  await save.release()
  assert.deepEqual(writes, [{ [OPUS]: NEW }])
})

test('two windows: an automatic save that starts late never puts older levels back', async (t) => {
  const { openrouter, writes, hold, open, saved } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  const edit = hold('A', 'save')
  const a = await open('A')
  openrouter.levels = OLD
  await a.press('Models')
  await a.press('Remove Gemini Helium from your picker')   // held: A's next automatic save waits behind it
  await a.press('Home')
  await a.press('Refresh')
  openrouter.levels = NEW
  await open('B')
  await edit.release()
  assert.deepEqual(writes, [{ [OPUS]: NEW, [GEMINI]: NEW }, { [OPUS]: NEW }])   // window B's levels, then window A's removal
  assert.equal(saved().default_model, OPUS)
})

for (const [edit, label, ids] of [
  ['removing a model', 'Remove Gemini Helium from your picker', [OPUS]],
  ['adding a model', 'Add DeepSeek V4.1 to your picker', [OPUS, GEMINI, DEEPSEEK]],
]) {
  test(`two windows: ${edit} in an old window keeps the other models' newer levels`, async (t) => {
    const { openrouter, open, levels, saved } = startMobius(t, pickOf(OLD, [OPUS, GEMINI]))
    openrouter.levels = OLD
    const a = await open('A')
    openrouter.levels = NEW
    await open('B')
    await a.press('Models')
    await a.press(label)
    assert.deepEqual(saved().models.map((row) => row.id).sort(), [...ids].sort())
    assert.equal(saved().default_model, OPUS)
    assert.deepEqual(levels()[OPUS], NEW)
  })
}

test('removing the model Möbius falls back to hands that role to the next one', async (t) => {
  const { open, saved } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  const a = await open('A')
  await a.press('Models')
  await a.press('Remove Claude Opus 5.6 from your picker')
  assert.deepEqual(saved().models.map((row) => row.id), [GEMINI])
  assert.equal(saved().default_model, GEMINI)
})

test('two windows: adding a model the other window already added keeps its row', async (t) => {
  const { openrouter, open, levels } = startMobius(t, pickOf(OLD))
  openrouter.levels = OLD
  const a = await open('A')
  openrouter.levels = NEW
  const b = await open('B')
  await b.press('Models')
  await b.press('Add DeepSeek V4.1 to your picker')
  await a.press('Models')
  await a.press('Add DeepSeek V4.1 to your picker')
  assert.deepEqual(levels(), { [OPUS]: NEW, [DEEPSEEK]: NEW })
})

test('Home shows spending against the limit, for the window the limit resets on', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  assert.equal(a.meter(), null)
  assert.match(a.text(), /No limit on this key/)
  assert.match(a.text(), /UsageChecked \d{1,2}(st|nd|rd|th) [A-Z][a-z]{2} \d{4}, \d\d:\d\dRefresh/)

  openrouter.key = { usage: 120, limit: 50, limit_remaining: 37.5, limit_reset: 'monthly' }
  await a.press('Refresh')
  assert.equal(a.meter().getAttribute('aria-valuenow'), '25')
  assert.match(a.text(), /\$12\.50 spent this month\$37\.50 left of \$50\.00/)
  assert.match(a.text(), /\$120\.00 spent in total/)

  openrouter.key = { usage: 50.2, limit: 50, limit_remaining: 0, limit_reset: null }
  await a.press('Refresh')
  assert.equal(a.meter().getAttribute('aria-valuenow'), '100')
  assert.doesNotMatch(a.text(), /in total/)
})

// A stand-in for OpenRouter's analytics: counts as strings, like the real one.
const ACTIVITY = ({ dimensions, granularity, time_range }) => {
  const early = Date.parse(time_range.end) < Date.now() - 864e5
  const row = { total_usage: early ? 1 : 1.5, request_count: early ? '10' : '21', tokens_total: early ? '0' : '1880000', cache_hit_rate: 0.669 }
  return [{ ...row, ...(granularity && { date__day: new Date().toISOString() }), ...(dimensions && { [dimensions[0]]: { model: OPUS, api_key_id: 'mobius key', app: 'Codex' }[dimensions[0]] }) }]
}

test('Home holds the place of Usage until the key is checked, and leaves Activity to its page', async (t) => {
  const { openrouter, hold, open } = startMobius(t, pickOf(BASIC))
  openrouter.activity = ACTIVITY
  const key = hold('C', 'key')
  const a = await open('C')
  assert.deepEqual(a.loading(), ['Loading your usage'])
  assert.doesNotMatch(a.text(), /Connect OpenRouter|Add credits/)
  await key.release()
  assert.deepEqual(a.loading(), [])
  assert.match(a.text(), /No limit on this key/)
  assert.doesNotMatch(a.text(), /Total spend/)
})

test('without a key, the placeholders give way to connecting one', async (t) => {
  const { hold, open } = startMobius(t, pickOf(BASIC))
  const key = hold('C', 'key')
  const a = await open('C')
  await key.release(json({}, 403, { 'X-Vault-Denied': '1' }))
  assert.deepEqual(a.loading(), [])
  assert.match(a.text(), /Not connected.*Connect OpenRouter/)
  assert.doesNotMatch(a.text(), /Refresh/)
})

test('Activity shows once its own key is allowed, without disturbing the connection', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  await a.press('Open Activity')   // from the credits line on Home
  assert.match(a.text(), /Connect your activity/)
  await a.press('Connect activity')
  assert.match(a.text(), /Waiting for your key/)

  openrouter.activity = ACTIVITY; openrouter.activityAsk = 'granted'
  await settled(() => t.mock.timers.tick(4000))
  for (const shown of [/Total spend\$1\.50▲ 50%/, /Requests21▲ 110%/, /Tokens1\.9MNo prior data/, /Cache hit rate66\.9%/, /Average per 1M\$0\.7979/,
    /Claude Opus 5\.6/, /mobius key/, /Codex/]) assert.match(a.text(), shown)
  await a.press('Home')
  assert.match(a.text(), /Connected/)
})

test('Activity says when OpenRouter refuses its key, and tries again', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  openrouter.activity = () => json({}, 403)
  const a = await open('B')
  await a.press('Activity')
  assert.match(a.text(), /OpenRouter refused the key/)
  openrouter.activity = ACTIVITY
  await a.press('Check again')
  assert.match(a.text(), /Total spend/)
})

const keeps = (model_id, provider_name, safety_retention = false) => ({ model_id, provider_name, safety_retention })

test('a shield shows the best privacy a model\'s providers offer, and its screen counts them', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  // A provider listed twice for one model is still one provider.
  openrouter.zdr = [keeps(GEMINI, 'Google', true), keeps(GEMINI, 'Google', true), keeps(DEEPSEEK, 'Friendli'), keeps(DEEPSEEK, 'OpenAI', true)]
  openrouter.providers = { [GEMINI]: ['Google', 'Google', 'Google AI Studio'] }
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual([OPUS, GEMINI, DEEPSEEK].map(a.shield), [undefined, undefined, 'strict'])
  await a.openModel(GEMINI)
  assert.match(a.text(), /No zero data retention\. Kept only to prevent abuse at 1 of 2 providers/)
  await a.press('Models')
  await a.openModel(DEEPSEEK)   // its provider list can't be read: the count stands alone
  assert.match(a.text(), /Zero data retention at 1 provider(?!s)/)
  await a.press('Models')
  await a.openModel(OPUS)
  assert.match(a.text(), /No provider listed with zero data retention/)
})

test('without the privacy list nothing is claimed, and the models still work', async (t) => {
  const { open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual([OPUS, GEMINI, DEEPSEEK].map(a.shield), [undefined, undefined, undefined])
  await a.openModel(OPUS)
  assert.match(a.text(), /PrivacyCouldn't be checked/)
})

const policy = (provider_name, data_policy, provider_info = {}) => ({ provider_name, data_policy, provider_info })

test('an orange shield marks logged prompts, and a red one a model that trains on them', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  openrouter.zdr = [keeps(DEEPSEEK, 'Friendli')]
  openrouter.policies = {
    [OPUS]: [policy('Anthropic', { training: false, retainsPrompts: true }), policy('Anthropic', { training: false, retainsPrompts: true }), policy('New', { training: false, retainsPrompts: true }, { isProvisional: true })],
    [GEMINI]: [policy('Google', { training: true, retainsPrompts: true })],
  }
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual([OPUS, GEMINI, DEEPSEEK].map(a.shield), ['logs', 'trains', 'strict'])
  for (const [id, said] of [[OPUS, /^Prompts may be kept/], [GEMINI, /^May train on prompts/], [DEEPSEEK, /^Zero data retention/]]) {
    await a.point(id, 'pointerover')
    assert.match(a.tip(), said)
    await a.point(id, 'pointerout')
    assert.equal(a.tip(), undefined)
  }
  await a.openModel(OPUS)
  assert.match(a.text(), /Prompts may be kept, but not used for training, at 1 of 2 providers/)
  await a.press('Models')
  await a.openModel(GEMINI)
  assert.match(a.text(), /Prompts may be used for training at 1 of 1 provider(?!s)/)
  assert.deepEqual(openrouter.policyReads.sort(), [OPUS, GEMINI])   // once each, and not for a model with a shield
})

test('the data retention filter lists the models with that shield, and says when some could not be checked', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  openrouter.zdr = [keeps(DEEPSEEK, 'Friendli')]
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual(a.listed(), [GEMINI, DEEPSEEK])
  await a.keep('strict')
  assert.deepEqual(a.listed(), [DEEPSEEK])
  await a.keep('trains')
  assert.deepEqual(a.listed(), [])
  assert.match(a.text(), /1 model couldn't be checked|2 models couldn't be checked/)

  // Leaving the page and coming back asks again for what failed.
  openrouter.policies = { [OPUS]: [policy('Anthropic', { training: false, retainsPrompts: true })], [GEMINI]: [policy('Google', { training: true, retainsPrompts: true })] }
  await a.press('Home')
  await a.press('Models')
  await a.keep('trains')
  assert.deepEqual(a.listed(), [GEMINI])
  assert.doesNotMatch(a.text(), /couldn't be checked/)
  await a.keep('trains')   // pressed again
  assert.deepEqual(a.listed(), [GEMINI, DEEPSEEK])
})

test('the Free switch lists only free models, together with the data retention filter', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  openrouter.prices = { [GEMINI]: { prompt: '0', completion: '0' }, [DEEPSEEK]: { prompt: '0.000001', completion: '0.000002' } }
  openrouter.zdr = [keeps(DEEPSEEK, 'Friendli')]
  const a = await open('A')
  await a.press('Models')
  await a.press('Free')
  assert.deepEqual(a.listed(), [GEMINI])
  await a.keep('strict')
  assert.deepEqual(a.listed(), [])
  await a.press('Clear search and filters')
  assert.deepEqual(a.listed(), [GEMINI, DEEPSEEK])
})

test('speed and uptime count each provider by the requests it answers', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const busy = (name, p50_throughput, n) => ({ ...policy(name, { training: false, retainsPrompts: true }), stats: { p50_throughput, throughput_request_count: n, request_count: n } })
  openrouter.zdr = [keeps('other/model', 'Friendli')]
  openrouter.policies = { [GEMINI]: [busy('Google', 100, 300), busy('Vertex', 200, 100), policy('Idle', { training: false, retainsPrompts: true })], [DEEPSEEK]: [busy('Friendli', 300, 10)] }
  openrouter.providers = {
    [GEMINI]: [{ provider_name: 'Google', uptime_last_1d: 100 }, { provider_name: 'Vertex', uptime_last_1d: 99.92 }, { provider_name: 'Idle', uptime_last_1d: 0 }],
    [DEEPSEEK]: [{ provider_name: 'Friendli', uptime_last_1d: 83.16 }],
  }
  const narrow = await open('A')
  await narrow.press('Models')
  assert.equal(narrow.cells(GEMINI).length, 6)
  await narrow.openModel(GEMINI)
  assert.match(narrow.text(), /Speed125 tokens per second/)
  assert.match(narrow.text(), /Uptime99\.9% over the last day/)   // 99.98, never rounded up to 100%

  setPageWidth(1000)
  t.after(() => { setPageWidth(400) })
  const wide = await open('B')
  await wide.press('Models')
  assert.deepEqual(wide.cells(GEMINI).slice(3, 5), ['125', '99.9%'])
  assert.deepEqual(wide.cells(OPUS).slice(3, 5), ['—', '—'])   // couldn't be read
  assert.deepEqual(wide.listed(), [GEMINI, DEEPSEEK])
  await wide.heading('More on OpenRouter', 'Speed tok/s')
  assert.deepEqual(wide.listed(), [DEEPSEEK, GEMINI])
  await wide.heading('More on OpenRouter', 'Uptime')
  assert.deepEqual(wide.listed(), [GEMINI, DEEPSEEK])
})

test('My models sorts on its own, and a third press restores the picker order', async (t) => {
  const { open, saved } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI, DEEPSEEK]))
  const a = await open('A')
  await a.press('Models')
  const mine = () => a.listed('My models')
  await a.heading('My models', 'Model')
  assert.deepEqual(mine(), [OPUS, DEEPSEEK, GEMINI])
  await a.heading('My models', 'Model')
  assert.deepEqual(mine(), [GEMINI, DEEPSEEK, OPUS])
  await a.heading('My models', 'Model')
  assert.deepEqual(mine(), [OPUS, GEMINI, DEEPSEEK])
  assert.deepEqual(saved().models.map((row) => row.id), [OPUS, GEMINI, DEEPSEEK])   // only the view changes
})

test('More on OpenRouter folds away, and a new filter unfolds it', async (t) => {
  const { open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  await a.press('Models')
  await a.press('More on OpenRouter2')
  assert.deepEqual(a.listed(), [])
  assert.deepEqual(a.listed('My models'), [OPUS])
  await a.press('More on OpenRouter2')
  assert.deepEqual(a.listed(), [GEMINI, DEEPSEEK])
  await a.press('More on OpenRouter2')
  await a.press('Free')
  assert.match(a.text(), /No models match with these filters/)
})

test('a model OpenRouter takes only as bulk jobs is not listed', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  openrouter.endpoints = { [GEMINI]: ['/api/v1/batches'], [DEEPSEEK]: ['/api/v1/chat/completions', '/api/v1/responses'] }
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual(a.listed(), [DEEPSEEK])
})

test('a release date reads as days, then months, then the date', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 24, 9) })
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  const shown = async (...date) => {
    openrouter.created = { [GEMINI]: new Date(...date).getTime() / 1000 }
    await a.press('Home')
    await a.press('Refresh')
    await a.press('Models')
    return a.cells(GEMINI).at(-2)
  }
  assert.equal(await shown(2026, 11, 24, 1), 'Today')
  assert.equal(await shown(2026, 11, 23, 23), '1 d ago')
  assert.equal(await shown(2026, 10, 25), '29 d ago')
  assert.equal(await shown(2026, 10, 24), '1 m ago')
  assert.equal(await shown(2025, 11, 25), '11 m ago')
  assert.match(await shown(2025, 11, 24), /2025/)
})

test('Home opens Möbius\'s model controls where Möbius has them, and points to Settings where it does not', async (t) => {
  const label = 'Model settings'
  const older = await startMobius(t, pickOf(BASIC)).open('A')
  assert.doesNotMatch(older.text(), new RegExp(label))
  assert.match(older.text(), /or for helpers and background work in Settings\./)

  let opened = 0, open = async () => { opened++; return true }
  window.mobius = { modelControls: { open: () => open() } }
  t.after(() => { delete window.mobius })
  const newer = await startMobius(t, pickOf(BASIC)).open('B')
  assert.match(newer.text(), /or for background work in Model settings\./)
  await newer.press(label)
  assert.equal(opened, 1)

  open = async () => { throw new Error('Open this app in Möbius to manage its models.') }
  await newer.press(label)
  assert.match(newer.text(), /Open this app in Möbius to manage its models\./)
})

test('Model settings stays when the key check fails or OpenRouter rejects the key, not without a key', async (t) => {
  window.mobius = { modelControls: { open: async () => true } }
  t.after(() => { delete window.mobius })
  // The vault marks all its own answers the same way, whatever went wrong.
  const vault = (status, reason) => json({ error: 'denied', reason }, status, { 'X-Vault-Denied': '1' })
  const answers = [
    ['failed', () => json({}, 503), /Couldn't check your connection/, true],
    ['unreachable', () => vault(502, 'openrouter.ai could not be resolved'), /Couldn't check your connection.*openrouter\.ai could not be resolved\. Your key/, true],
    ['locked', () => vault(423, 'openrouter is locked.'), /Couldn't check your connection.*Settings › Keys\. Your key/, true],
    ['rejected', () => json({}, 401), /OpenRouter rejected the key/, true],
    ['not allowed', () => vault(403, 'not allowed'), /Not connected/, false],
    ['no key', () => vault(404, 'no such key'), /Not connected/, false],
  ]
  for (const [who, answer, status, shown] of answers) {
    const { openrouter, open } = startMobius(t, pickOf(BASIC))
    openrouter.keyAnswer = answer
    const home = await open(who)
    assert.match(home.text(), status)
    assert.equal(home.text().includes('Model settings'), shown, who)
  }
})

test('Pressing Model settings again while its sheet is open does nothing, and it opens again once closed', async (t) => {
  // Like Möbius, refuses a second request while one sheet is open.
  let opened = 0, close = null
  window.mobius = { modelControls: { open: () => {
    opened++
    if (close) return Promise.reject(new Error('The model controls are already open.'))
    return new Promise((resolve) => { close = () => { close = null; resolve(true) } })
  } } }
  t.after(() => { delete window.mobius })
  const home = await startMobius(t, pickOf(BASIC)).open('A')
  await home.press('Model settings')
  await home.press('Model settings')
  assert.equal(opened, 1)
  assert.doesNotMatch(home.text(), /already open/)
  await settled(() => close())
  await home.press('Model settings')
  assert.equal(opened, 2)
  await settled(() => close())
})

test('A model list Möbius couldn\'t fetch is shown as a failure to retry, not as one to allow', async (t) => {
  const { hold, open } = startMobius(t, pickOf(BASIC))
  const read = hold('A', 'catalogue')
  const a = await open('A')
  await read.release(json({ error: 'upstream', reason: 'openrouter.ai could not be resolved' }, 502, { 'X-Vault-Denied': '1' }))
  assert.doesNotMatch(a.text(), /isn't letting this app read/)
  await a.press('Models')
  assert.match(a.text(), /Couldn't load OpenRouter's models\. openrouter\.ai could not be resolved/)
})

test('Rankings and Activity tell an unreachable OpenRouter apart from a key that isn\'t allowed', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const unreachable = () => json({ error: 'upstream', reason: 'openrouter.ai could not be resolved' }, 502, { 'X-Vault-Denied': '1' })
  openrouter.activity = openrouter.rankings = unreachable
  const a = await open('offline')   // the app keeps activity per window: a new one reads afresh
  await a.press('Activity')
  assert.match(a.text(), /Couldn't load your activity\. openrouter\.ai could not be resolved\./)
  assert.doesNotMatch(a.text(), /Connect your activity/)
  await a.press('Rankings')
  assert.match(a.text(), /Couldn't load the rankings for the last 7 days\. openrouter\.ai could not be resolved/)
  openrouter.rankings = () => json({ error: 'denied', reason: 'not allowed' }, 403, { 'X-Vault-Denied': '1' })
  await a.press('Try again')
  assert.match(a.text(), /Allow the rankings/)
})

const idsOf = (pick) => pick.models.map((row) => row.id)
// An undone save asks Möbius several times before it gives up.
const undone = (step) => act(async () => { step(); await new Promise((done) => setTimeout(done, 3200)) })

test('a saved list another provider now clashes with can be started over', async (t) => {
  const saved = pickOf(BASIC, [OPUS, DEEPSEEK])
  const { mobius, open, saved: file } = startMobius(t, saved)
  mobius.taken = [DEEPSEEK]
  const a = await open('A')
  await a.press('Models')
  assert.doesNotMatch(a.text(), /Start over/)
  await undone(() => a.find('Remove Gemini Helium from your picker').click())
  assert.match(a.text(), /can't use your saved list.*Start over replaces it with the models in your picker now\./)
  assert.deepEqual(file(), saved)
  await a.press('Start over')
  assert.deepEqual(file(), { models: DECLARED.models, default_model: DECLARED.default_model })
  assert.doesNotMatch(a.text(), /Start over/)
  await a.press('Remove Gemini Helium from your picker')
  assert.deepEqual(idsOf(file()), idsOf(DECLARED).filter((id) => id !== GEMINI))
})

test('when only the added model clashes, the saved list still works and starting over is not offered', async (t) => {
  const saved = pickOf(BASIC, [OPUS, GEMINI])
  const { mobius, open, saved: file } = startMobius(t, saved)
  mobius.taken = [DEEPSEEK]
  const a = await open('A')
  await a.press('Models')
  await undone(() => a.find('Add DeepSeek V4.1 to your picker').click())
  assert.match(a.text(), /didn't accept the new list.*so the change was undone\./)
  assert.doesNotMatch(a.text(), /Start over/)
  assert.deepEqual(file(), saved)
})

test('a damaged saved list can be started over', async (t) => {
  const { open, saved: file } = startMobius(t, '{"models": [')
  const a = await open('A')
  await a.press('Models')
  await a.press('Remove Gemini Helium from your picker')
  assert.match(a.text(), /your saved list is damaged\. Start over replaces it/)
  await a.press('Start over')
  assert.deepEqual(idsOf(file()), idsOf(DECLARED))
})

test('starting over keeps a list another window saved in the meantime', async (t) => {
  const { open, save, saved: file } = startMobius(t, '{"models": [')
  const a = await open('A')
  await a.press('Models')
  await a.press('Remove Gemini Helium from your picker')
  const repaired = pickOf(BASIC, [GEMINI])
  save(repaired)
  await a.press('Start over')
  assert.match(a.text(), /your saved list has changed since, so it was kept/)
  assert.doesNotMatch(a.text(), /Start over/)
  assert.deepEqual(file(), repaired)
})

test('a declined request says where to let the app ask again, on every page', async (t) => {
  const { mobius, openrouter, hold, open } = startMobius(t, pickOf(BASIC))
  const refused = () => json({ error: 'denied', reason: 'not allowed' }, 403, { 'X-Vault-Denied': '1' })
  const says = (view, button) => {
    assert.ok(view.text().includes(`To be asked again, press “Let it ask again” in Settings › Keys, then “${button}” here.`), `no way to ${button}`)
    assert.ok(view.find(button))
  }
  Object.assign(mobius, { keyAsk: 'denied', sitesAsk: 'denied' })
  openrouter.activityAsk = 'denied'
  openrouter.rankings = refused
  const key = hold('no key', 'key')
  const none = await open('no key')
  await key.release(refused())
  await none.press('Connect OpenRouter')
  says(none, 'Connect OpenRouter')

  mobius.keyAsk = 'granted'
  const list = hold('declined', 'catalogue')
  const a = await open('declined')
  await list.release(refused())
  await a.press('Activity')
  await a.press('Connect activity')
  says(a, 'Connect activity')
  await a.press('Models')
  await a.press('Allow the model list')
  says(a, 'Allow the model list')
  await a.press('Rankings')
  await a.press('Allow rankings')
  says(a, 'Allow rankings')
})
