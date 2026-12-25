// Runs the real app, in one or two windows, against a stand-in Möbius and
// OpenRouter that can hold a request back.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

export const dom = new JSDOM('', { url: 'https://mobius.test', pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
export const { default: React, act } = await import('react')
const { createRoot } = await import('react-dom/client')

const root = fileURLToPath(new URL('..', import.meta.url))
const icons = new Set()
for (const file of ['index.jsx', 'Models.jsx', 'Rankings.jsx', 'Dashboard.jsx', 'KeySetup.jsx', 'Rules.jsx']) {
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

export const OPUS = 'anthropic/claude-opus-5.6', GEMINI = 'google/gemini-helium', DEEPSEEK = 'deepseek/deepseek-v4.1'
export const BASIC = ['low', 'medium', 'high'], OLD = [...BASIC, 'xhigh'], NEW = [...OLD, 'max']
const NAMES = { [OPUS]: 'Claude Opus 5.6', [GEMINI]: 'Gemini Helium', [DEEPSEEK]: 'DeepSeek V4.1' }
export const pickOf = (levels, ids = [OPUS]) => ({ models: ids.map((id) => ({ id, label: NAMES[id], effort_levels: levels })), default_model: ids[0] })
export const DECLARED = JSON.parse(await readFile(root + 'mobius.json', 'utf8')).model_provider
export const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers })
// How wide the page is: narrow unless a test says otherwise.
let pageWidth = 400
export const setPageWidth = (width) => { pageWidth = width }
dom.window.ResizeObserver = globalThis.ResizeObserver = class {
  constructor(changed) { this.changed = changed }
  observe() { this.changed([{ contentRect: { width: pageWidth } }]) }
  disconnect() {}
}
// Does `step`, then lets the requests and screen updates it caused finish.
export const settled = (step) => act(async () => { step?.(); await new Promise((done) => setTimeout(done, 40)) })

// `openrouter.levels` is what OpenRouter lists for every model right now: a
// catalogue read is answered from the moment it was made, however late the
// answer arrives.
//
// `mobius.taken` holds model ids another provider offers. Like the real one,
// Möbius then sets a saved list with one of them aside, as it does a damaged
// file, and offers the manifest's list; ids the manifest declares never clash.
export function startMobius(t, saved) {
  let file = saved, version = 1, asks = 0
  const mobius = { taken: [], keyAsk: 'granted', sitesAsk: 'granted' }
  const offered = () => file?.models?.length && !file.models.some((row) => mobius.taken.includes(row.id) && !DECLARED.models.some((own) => own.id === row.id)) ? file : DECLARED
  const holds = [], openrouter = { levels: BASIC, reads: 0, key: { usage: 0, limit: null, workspace_id: 'ws-1' }, keyAnswer: null, activity: null, activityAsk: 'pending', credits: null, manage: null, manageAsk: 'pending', zdr: null, providers: {}, policies: {}, prices: {}, endpoints: {}, created: {}, policyReads: [] }, writes = []
  const catalogue = () => json({ data: Object.keys(NAMES).map((id, i) => ({ id, canonical_slug: id, name: NAMES[id], created: openrouter.created[id] ?? 9 - i, pricing: openrouter.prices[id], endpoints: openrouter.endpoints[id], context_length: 1_000_000,
    supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: openrouter.levels }, architecture: { output_modalities: ['text'] } })) })
  const store = async (init) => {
    if (init.method !== 'PUT') return typeof file === 'string' ? new Response(file, { headers: { ETag: `"${version}"` } }) : json(file, 200, { ETag: `"${version}"` })
    if (init.headers['If-Match'] !== `"${version}"`) return json({}, 412)
    file = JSON.parse(await new Response(init.body).text()); version++
    writes.push(levels())
    return new Response(null, { status: 204, headers: { ETag: `"${version}"` } })
  }
  const levels = () => Object.fromEntries(file.models.map((row) => [row.id, row.effort_levels]))
  // `openrouter.credits` and `openrouter.manage` answer a management key's requests;
  // without them the vault says the app may not use one there.
  const refused = () => json({}, 403, { 'X-Vault-Denied': '1' })
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const held = async (kind, who = init.headers.Authorization.slice(7)) => {
      const i = holds.findIndex((h) => h.kind === kind && h.who === who)
      return i < 0 ? null : new Promise((release) => { const [h] = holds.splice(i, 1); h.reached = true; h.let = release })
    }
    if (url.startsWith('/api/proxy?url=')) {
      const path = decodeURIComponent(url.slice(15)).replace('https://openrouter.ai/api/', '')
      if (path.startsWith('frontend/')) {
        const id = new URLSearchParams(path.split('?')[1]).get('permaslug')
        openrouter.policyReads.push(id)
        return openrouter.policies[id] ? json({ data: openrouter.policies[id] }) : json({}, 404)
      }
      if (path === 'v1/models') return openrouter.publicModels ? json({ data: openrouter.publicModels }) : json({}, 502)
      if (path === 'v1/endpoints/zdr') return openrouter.zdr ? json({ data: openrouter.zdr }) : json({}, 502)
      const names = openrouter.providers[path.replace(/^v1\/models\/|\/endpoints$/g, '')]
      return names ? json({ data: { endpoints: names.map((row) => typeof row === 'string' ? { provider_name: row } : row) } }) : json({}, 404)
    }
    if (url === '/api/models') return json({ providers: { 'app-1': offered().models }, defaults: { 'app-1': offered().default_model } })
    if (url.endsWith('/api/v1/key')) return await held('key') || openrouter.keyAnswer?.() || json({ data: openrouter.key })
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
    if (url.includes('/api/v1/datasets/')) return openrouter.rankings()
    if (url.endsWith('/api/v1/analytics/query')) {
      if (!openrouter.activity) return json({}, 403, { 'X-Vault-Denied': '1' })
      const answer = openrouter.activity(JSON.parse(init.body))
      return answer instanceof Response ? answer : json({ data: { data: answer, metadata: { truncated: false } } })
    }
    if (url.endsWith('/api/v1/credits')) return openrouter.credits?.() || refused()
    if (url.startsWith('/api/keys/use/openrouter-manage/openrouter.ai/api/v1')) {
      const body = init.body && JSON.parse(init.body), path = url.slice('/api/keys/use/openrouter-manage/openrouter.ai/api/v1'.length)
      return openrouter.manage?.(init.method || 'GET', path, body, init.headers) || refused()
    }
    if (url === '/api/keys/requests' && JSON.parse(init.body).key === 'openrouter-manage') return json({ status: openrouter.manageAsk })
    if (url === '/api/keys/requests' && JSON.parse(init.body).key === 'openrouter-activity') return json({ status: openrouter.activityAsk })
    if (url === '/api/keys/requests') return json({ status: mobius.keyAsk, sites_request: ++asks === 1 && mobius.sitesAsk === 'granted' ? 'pending' : mobius.sitesAsk })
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
    const find = (label) => [...box.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === label)
    const press = async (label) => {
      const button = find(label)
      assert.ok(button && !button.disabled, `no "${label}" to press`)
      await settled(() => button.click())
    }
    return { box, find, press, text: () => box.textContent, shield: (id) => box.querySelector(`[data-model="${id}"] .or-shield`)?.className.split('is-')[1],
      point: (id, type) => settled(() => box.querySelector(`[data-model="${id}"] .or-shield`).dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true }))),
      keep: (level) => settled(() => {
        const button = box.querySelector(`[aria-label="Data retention"] .is-${level}`).closest('button')
        assert.ok(!button.disabled, 'the data retention filter is off')
        button.click()
      }),
      listed: (table = 'More on OpenRouter') => [...box.querySelectorAll(`table[aria-label="${table}"] [data-model]`)].map((el) => el.dataset.model),
      heading: (table, name) => settled(() => [...box.querySelectorAll(`table[aria-label="${table}"] .or-sort`)].find((el) => el.textContent.trim() === name).click()),
      cells: (id) => [...box.querySelector(`[data-model="${id}"]`).closest('tr').querySelectorAll('td')].map((td) => td.textContent),
      loading: () => [...box.querySelectorAll('.or-wait')].map((el) => el.getAttribute('aria-label')),
      tip: () => box.querySelector('.or-tip')?.textContent,
      openModel: (id) => settled(() => box.querySelector(`[data-model="${id}"]`).click()), meter: () => box.querySelector('[role="meter"]') }
  }
  return { mobius, openrouter, writes, levels, hold, open, saved: () => file, save: (pick) => { file = pick; version++ } }
}
