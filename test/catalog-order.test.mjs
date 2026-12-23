// Runs the real app against a stand-in Möbius whose catalogue answers are
// released by hand, to check what overlapping catalogue reads leave saved.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://mobius.test', pretendToBeVisual: true })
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

const OPUS = 'anthropic/claude-opus-5.6'
const BASIC = ['low', 'medium', 'high'], FULL = ['low', 'medium', 'high', 'xhigh', 'max']
const catalogue = (levels) => ({ data: [{ id: OPUS, name: 'Anthropic: Claude Opus 5.6', created: 1, context_length: 1_000_000,
  supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: levels }, architecture: { output_modalities: ['text'] } }] })
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers })
const settled = () => act(() => new Promise((done) => setTimeout(done, 30)))

async function start(t, { savedLevels }) {
  let file = { models: [{ id: OPUS, label: 'Claude Opus 5.6', effort_levels: savedLevels }], default_model: OPUS }
  let version = 1
  const reads = [], writes = [], asks = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (url === '/api/models') return json({ providers: { 'app-1': file.models }, defaults: { 'app-1': file.default_model } })
    if (url.endsWith('/api/v1/key')) return json({ data: { usage: 0, limit: null } })
    // Ignores the cancel signal, like an answer that was already on its way.
    if (url.endsWith('/api/v1/models')) return new Promise((answer) => reads.push((...response) => answer(json(...response))))
    if (url.startsWith('/api/storage/apps/1/')) {
      if (init.method !== 'PUT') return json(file, 200, { ETag: `"${version}"` })
      if (init.headers['If-Match'] !== `"${version}"`) return json({}, 412)
      file = JSON.parse(init.body); version++
      writes.push(file.models[0].effort_levels)
      return new Response(null, { status: 204, headers: { ETag: `"${version}"` } })
    }
    if (url === '/api/keys/requests') return json({ status: 'granted', sites_request: asks.push(1) === 1 ? 'pending' : 'granted' })
    throw new Error(`unexpected request: ${url}`)
  })
  const view = createRoot(document.getElementById('root'))
  t.after(() => act(() => view.unmount()))
  await act(() => view.render(React.createElement(App, { appId: 1, token: 'test' })))
  await settled()
  const press = async (label) => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
    await act(() => button.click())
    await settled()
  }
  const answer = async (read, ...response) => { reads[read](...response); await settled() }
  assert.equal(reads.length, 1)
  return { answer, press, reads, writes, saved: () => file.models[0].effort_levels }
}

// The first catalogue read is still waiting when Refresh starts the second.
async function startTwoReads(t, options) {
  const app = await start(t, options)
  await app.press('Refresh')
  assert.equal(app.reads.length, 2)
  return app
}

test('a late answer from an older catalogue read never replaces newer effort levels', async (t) => {
  const app = await startTwoReads(t, { savedLevels: BASIC })
  await app.answer(1, catalogue(FULL))
  assert.deepEqual(app.saved(), FULL)
  await app.answer(0, catalogue(BASIC))
  assert.deepEqual(app.saved(), FULL)
  assert.deepEqual(app.writes, [FULL])
})

test('an older catalogue read that answers first is not saved either', async (t) => {
  const app = await startTwoReads(t, { savedLevels: BASIC })
  await app.answer(0, catalogue(['low']))
  assert.deepEqual(app.writes, [])
  await app.answer(1, catalogue(FULL))
  assert.deepEqual(app.writes, [FULL])
})

test('a late failure of an older catalogue read leaves the newer list on screen', async (t) => {
  const app = await startTwoReads(t, { savedLevels: FULL })
  await app.answer(1, catalogue(FULL))
  await app.answer(0, {}, 503)
  await app.press('Models')
  assert.doesNotMatch(document.body.textContent, /Couldn't load OpenRouter's models/)
})

test('once the catalogue is allowed, a slow read is left to finish', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const app = await start(t, { savedLevels: BASIC })
  await app.answer(0, {}, 403, { 'X-Vault-Denied': '1' })
  await app.press('Models')
  await app.press('Allow the model list')
  const nextCheck = async () => { t.mock.timers.tick(4000); await settled() }
  await nextCheck()
  assert.equal(app.reads.length, 2)
  await nextCheck()
  assert.equal(app.reads.length, 2)
  await app.answer(1, catalogue(FULL))
  assert.deepEqual(app.saved(), FULL)
})
