// Runs the real app, in one or two windows, against a stand-in Möbius that can
// hold a request back, to check that older catalogue data never replaces newer.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('', { url: 'https://mobius.test', pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
const { default: React, act } = await import('react')
const { createRoot } = await import('react-dom/client')

const root = fileURLToPath(new URL('..', import.meta.url))
const icons = new Set()
for (const file of ['index.jsx', 'Models.jsx', 'Rankings.jsx']) {
  const names = (await readFile(root + file, 'utf8')).match(/import \{([^}]+)\} from '@openai\/apps-sdk-ui\/components\/Icon'/)?.[1] || ''
  for (const name of names.split(',')) if (name.trim()) icons.add(name.trim())
}
const bundle = await build({
  entryPoints: [root + 'index.jsx'], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  plugins: [{ name: 'icons', setup(b) {
    b.onResolve({ filter: /^@openai\/apps-sdk-ui\// }, () => ({ path: 'icons', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: [...icons].map((name) => `export const ${name} = () => null`).join('\n') }))
  } }],
})
const app = { exports: {} }
const jsxRuntime = await import('react/jsx-runtime')
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(app, app.exports,
  (name) => ({ react: React, 'react/jsx-runtime': jsxRuntime })[name])
const App = app.exports.default

const OPUS = 'anthropic/claude-opus-5.6', GEMINI = 'google/gemini-helium', DEEPSEEK = 'deepseek/deepseek-v4.1'
const BASIC = ['low', 'medium', 'high'], OLD = [...BASIC, 'xhigh'], NEW = [...OLD, 'max']
const NAMES = { [OPUS]: 'Claude Opus 5.6', [GEMINI]: 'Gemini Helium', [DEEPSEEK]: 'DeepSeek V4.1' }
const pickOf = (levels, ids = [OPUS]) => ({ models: ids.map((id) => ({ id, label: NAMES[id], effort_levels: levels })), default_model: ids[0] })
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers })
// Does `step`, then lets the requests and screen updates it caused finish.
const settled = (step) => act(async () => { step?.(); await new Promise((done) => setTimeout(done, 40)) })

// `openrouter.levels` is what OpenRouter lists for every model right now: a
// catalogue read is answered from the moment it was made, however late the
// answer arrives.
function startMobius(t, saved) {
  let file = saved, version = 1, asks = 0
  const holds = [], openrouter = { levels: BASIC, reads: 0, key: { usage: 0, limit: null }, keyAnswer: null }, writes = []
  const catalogue = () => json({ data: Object.keys(NAMES).map((id, i) => ({ id, name: NAMES[id], created: 9 - i, context_length: 1_000_000,
    supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: openrouter.levels }, architecture: { output_modalities: ['text'] } })) })
  const store = (init) => {
    if (init.method !== 'PUT') return json(file, 200, { ETag: `"${version}"` })
    if (init.headers['If-Match'] !== `"${version}"`) return json({}, 412)
    file = JSON.parse(init.body); version++
    writes.push(levels())
    return new Response(null, { status: 204, headers: { ETag: `"${version}"` } })
  }
  const levels = () => Object.fromEntries(file.models.map((row) => [row.id, row.effort_levels]))
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const held = async (kind, who = init.headers.Authorization.slice(7)) => {
      const i = holds.findIndex((h) => h.kind === kind && h.who === who)
      return i < 0 ? null : new Promise((release) => { const [h] = holds.splice(i, 1); h.reached = true; h.let = release })
    }
    if (url === '/api/models') return json({ providers: { 'app-1': file.models }, defaults: { 'app-1': file.default_model } })
    if (url.endsWith('/api/v1/key')) return openrouter.keyAnswer?.() || json({ data: openrouter.key })
    if (url.endsWith('/api/v1/models')) {
      // Ignores the cancel signal, like an answer that was already on its way.
      openrouter.reads++
      const answer = catalogue()
      return await held('catalogue') || answer
    }
    if (url.startsWith('/api/storage/apps/1/')) {
      if (init.method === 'PUT') await held('save')
      return store(init)
    }
    if (url === '/api/keys/requests') return json({ status: 'granted', sites_request: ++asks === 1 ? 'pending' : 'granted' })
    throw new Error(`unexpected request: ${url}`)
  })
  // Holds back window `who`'s next request of a kind until it is released, with
  // its own answer or another one.
  const hold = (who, kind) => {
    const h = { who, kind }
    holds.push(h)
    return { release: async (answer) => { assert.ok(h.reached, `window ${who} never sent the ${kind} request`); await settled(() => h.let(answer)) } }
  }
  const open = async (who) => {
    const box = document.body.appendChild(document.createElement('div'))
    const view = createRoot(box)
    t.after(async () => { await act(() => view.unmount()); box.remove() })
    await settled(() => view.render(React.createElement(App, { appId: 1, token: who })))
    const press = async (label) => {
      const button = [...box.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === label)
      assert.ok(button && !button.disabled, `no "${label}" to press`)
      await settled(() => button.click())
    }
    return { press, text: () => box.textContent, meter: () => box.querySelector('[role="meter"]') }
  }
  return { openrouter, writes, levels, hold, open, saved: () => file }
}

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
  await a.press('Make Gemini Helium the default')   // held: A's next automatic save waits behind it
  await a.press('Home')
  await a.press('Refresh')
  openrouter.levels = NEW
  await open('B')
  await edit.release()
  const all = { [OPUS]: NEW, [GEMINI]: NEW }
  assert.deepEqual(writes, [all, all])   // window B's levels, then window A's new default
  assert.equal(saved().default_model, GEMINI)
})

for (const [edit, label, ids] of [
  ['changing the default', 'Make Gemini Helium the default', [GEMINI, OPUS]],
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
    assert.equal(saved().default_model, edit === 'changing the default' ? GEMINI : OPUS)
    assert.deepEqual(levels()[OPUS], NEW)
  })
}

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

test('two windows: “Use the newest 3” in an old window saves the levels listed now', async (t) => {
  const { openrouter, open, levels } = startMobius(t, pickOf(OLD))
  openrouter.levels = OLD
  const a = await open('A')
  openrouter.levels = NEW
  await open('B')
  await a.press('Models')
  await a.press('Use the newest 3')
  assert.deepEqual(levels(), { [OPUS]: NEW, [GEMINI]: NEW, [DEEPSEEK]: NEW })
})

test('Home shows spending against the limit, for the window the limit resets on', async (t) => {
  const { openrouter, open } = startMobius(t, pickOf(BASIC))
  const a = await open('A')
  assert.equal(a.meter(), null)
  assert.match(a.text(), /No limit on this key/)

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
    ['locked', () => vault(423, 'openrouter is locked. The owner unlocks it in Settings › Keys.'), /Couldn't check your connection.*Settings › Keys\. Your key/, true],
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
