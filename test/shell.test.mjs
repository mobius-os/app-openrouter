// What the app does with Möbius around it: keeping its place, asking for keys in the
// page, and reporting use.
import assert from 'node:assert/strict'
import test from 'node:test'
import { BASIC, dom, GEMINI, json, OPUS, pickOf, settled, startMobius } from './harness.mjs'

// Stands in for window.mobius. `spots` are the marked ones, by key; `size` gives a
// key's visible spots a card of that height, as Möbius does while a request waits.
function shell(t, location = null) {
  const watchers = new Map(), kept = globalThis.ResizeObserver
  const at = { place: location, signals: [], backs: [], spots: [] }
  globalThis.ResizeObserver = dom.window.ResizeObserver = class {
    constructor(changed) { this.changed = changed }
    observe(el) { if (el.className === 'or-key-spot') watchers.set(el, this.changed); else this.changed([{ contentRect: { width: 400 } }]) }
    disconnect() {}
  }
  dom.window.mobius = {
    signal: (name, details) => at.signals.push([name, details]),
    nav: { get location() { return location }, setLocation: (place) => { at.place = place },
      open: (name, { onBack }) => { at.backs.push(onBack); return { outcome: Promise.resolve({ status: 'owned' }), close() {} } } },
    keys: { showRequestIn: (el, key) => { const spot = { el, key }; at.spots.push(spot); return () => { at.spots = at.spots.filter((x) => x !== spot) } } },
  }
  at.shown = () => at.spots.filter((x) => !x.el.closest('[hidden]')).map((x) => x.key)
  at.held = () => at.spots.filter((x) => x.el.closest('[hidden]')).map((x) => x.key).sort()
  at.size = (key, height) => settled(() => { for (const x of at.spots) if (x.key === key && !x.el.closest('[hidden]')) watchers.get(x.el)([{ contentRect: { height } }]) })
  t.after(() => { delete dom.window.mobius; globalThis.ResizeObserver = dom.window.ResizeObserver = kept })
  return at
}
const heading = (view) => view.box.querySelector('h1').textContent

test('a reload opens the page and the model that were open, and Back still closes the model', async (t) => {
  const { open } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  const at = shell(t, { page: 'models', model: GEMINI })
  const a = await open('A')
  assert.equal(heading(a), 'Gemini Helium')
  assert.deepEqual(at.place, { page: 'models', model: GEMINI })
  await settled(() => at.backs[0]())
  assert.equal(heading(a), 'Models')
  assert.deepEqual(at.place, { page: 'models', model: null })
  await a.press('Activity')
  assert.deepEqual(at.place, { page: 'activity', model: null })
})

test('a saved place that no longer exists falls back', async (t) => {
  for (const [saved, shown] of [[{ page: 'keys' }, 'Home'], ['nonsense', 'Home'], [{ page: 'models', model: 'gone/model' }, 'Models'], [{ page: 'rules', model: OPUS }, 'Rules']]) {
    const { open } = startMobius(t, pickOf(BASIC))
    shell(t, saved)
    assert.equal(heading(await open('A')), shown)
    t.mock.restoreAll()
  }
})

test('leaving before the saved model opens is not undone', async (t) => {
  const { hold, open } = startMobius(t, pickOf(BASIC))
  const list = hold('A', 'catalogue')
  shell(t, { page: 'models', model: GEMINI })
  const a = await open('A')
  await a.press('Rules')
  await list.release()
  assert.equal(heading(a), 'Rules')
})

test('every request for a key is asked in the page that needs it, and held back elsewhere', async (t) => {
  const { hold, openrouter, open } = startMobius(t, pickOf(BASIC))
  const at = shell(t), refused = () => json({ reason: 'may not' }, 403, { 'X-Vault-Denied': '1' })
  openrouter.rankings = refused
  const list = hold('A', 'catalogue'), a = await open('A')
  await list.release(refused())
  assert.deepEqual(at.held(), ['openrouter', 'openrouter-activity', 'openrouter-manage'])
  for (const [page, keys] of [['Activity', ['openrouter-activity']], ['Models', ['openrouter']], ['Rankings', ['openrouter']], ['Rules', ['openrouter-manage']], ['Home', []]]) {
    await a.press(page)
    assert.deepEqual(at.shown(), keys, page)
  }
  const key = hold('B', 'key'), b = await open('B')
  await key.release(refused())
  assert.ok(b.find('Connect OpenRouter'))
  assert.deepEqual(at.shown(), ['openrouter'])
})

test('a request answered after leaving the page and coming back is noticed', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const at = shell(t), a = await open('answered later')
  await a.press('Activity')
  await a.press('Connect activity')
  await a.press('Home')
  await a.press('Activity')
  await at.size('openrouter-activity', 320)
  assert.ok(a.find('Connect activity'))
  openrouter.activity = () => [{ total_usage: 1, request_count: '3', tokens_total: '10', cache_hit_rate: 0, model: OPUS, api_key_id: 'k', app: 'x', date__day: new Date().toISOString() }]
  await at.size('openrouter-activity', 0)
  assert.match(a.text(), /Total spend/)
  assert.deepEqual(at.shown(), [])
})

test('Reflection hears that the app opened, what changed and what failed', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC, [OPUS, GEMINI]))
  const at = shell(t)
  openrouter.activity = () => json({ reason: 'no route to openrouter.ai' }, 502, { 'X-Vault-Denied': '1' })
  const a = await open('unreachable')   // activity is kept per window: a new one reads afresh
  assert.deepEqual(at.signals.filter(([name]) => name === 'app_ready'), [['app_ready', { item_count: 2, connected: true }]])
  await a.press('Models')
  await a.press('Remove Gemini Helium from your picker')
  await a.press('Activity')
  const rest = at.signals.filter(([name]) => name !== 'app_ready')
  assert.deepEqual(rest.filter(([name]) => name !== 'error'), [['item_deleted', { type: 'model' }]])
  assert.deepEqual(rest.at(-1), ['error', { message: 'no route to openrouter.ai', source: 'read' }])
})

test('the menu says which page is open, and the model lists have headings', async (t) => {
  const { open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  await a.press('Models')
  assert.deepEqual([...a.box.querySelectorAll('nav [aria-current="page"]')].map((el) => el.textContent.trim().replace(/\d+$/, '')), ['Models', 'Models'])
  assert.deepEqual([...a.box.querySelectorAll('h2')].map((el) => el.textContent.trim().replace(/\d.*$/, '')), ['My models', 'More on OpenRouter'])
})
