import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
import { usageResource } from './index.js'

const model = { id: 'kimi-k3.2-flash', contextWindow: 10000, maxTokens: 3000, input: ['text'] }
const route = { ns: 'design-go-provider', revision: 5, value: {
  models: [model], apiKeyEnv: 'OPENDESIGN_API_KEY', api: 'openai-completions',
  baseURL: 'https://amr-link.open-design.ai/v1',
} }
const defaults = { ns: 'agent-default-model', revision: 6, value: { provider: 'design-go', model: model.id } }
const ok = value => ({ ok: true, value })
function mount() {
  let plugin
  const actions = [], slots = new Map()
  const source = readFileSync(new URL('client.js', import.meta.url), 'utf8')
  runInNewContext(source, { window: { __ModuleLoader__: { load(module) {
    assert.equal(module.id, 'dsh-design-go')
    plugin = module.factory(name => { assert.equal(name, 'react'); return {} })
  } } } })
  const server = {
    settings: {
      describe: async () => ok({ namespaces: [route, defaults], writable: true }),
      mutate: async (ns, ops, rev) => { actions.push([ns, ops, rev]); return ok({}) },
    },
    credentials: {
      describe: async () => ok({ OPENDESIGN_API_KEY: { writable: true, configured: true } }),
      set: async ref => { actions.push(['save', ref]); return ok() },
    },
    llm: {
      listConfigurableProviders: async () => ok([{ provider: 'design-go', settingsNs: route.ns, settingsPath: [] }]),
      discoverModels: async (ns, req) => { actions.push(['discover', ns, req.baseURL]); return ok([model]) },
    },
  }
  const ctx = { remote: server, slots: { inject(_, fn) { fn() }, register(opts) { slots.set(opts.name, opts) } } }
  ctx.inject = (_, fn) => fn(ctx)
  plugin.apply(ctx)
  assert.equal(slots.get('plugins.bundle.config').key, 'dsh-design-go')
  assert.equal(slots.get('settings.section').id, 'design-go')
  assert.ok(slots.has('conversation.input.right'))
  return { api: slots.get('plugins.bundle.config').inject().api, actions, server }
}

test('panel checks the fixed official endpoint before saving credentials', async () => {
  const { api, actions, server } = mount()
  await api.saveKey('fake-credential')
  assert.deepEqual(actions, [['discover','llm-pi-ai',route.value.baseURL], ['save',route.value.apiKeyEnv]])
  server.llm.discoverModels = async () => ({ ok: false, error: { message: 'private' } })
  await assert.rejects(api.saveKey('never-store'), /目录查询失败/)
  server.llm.listConfigurableProviders = async () => ok([])
  await assert.rejects(api.saveKey('never-store'), /路由/)
  assert.equal(actions.length, 2)
})

test('model writes are scoped, revision checked and protect the current default', async () => {
  const { api, actions } = mount()
  const data = await api.load()
  await assert.rejects(api.saveRoute(data, [{ ...model, id: 'different' }], 60, 2), /默认/)
  await assert.rejects(api.saveRoute(data, [{ ...model, maxTokens: 15000 }], 60, 2), /正整数/)
  await api.saveRoute(data, [model], 90, 0)
  await api.select(data, model.id, '')
  assert.deepEqual(actions.map(([ns,,rev]) => [ns,rev]), [[route.ns,5], [defaults.ns,6]])
  assert.equal(actions[0][1][1].value, 90000)
  assert.equal(actions[1][1][2].op, 'unset')
})

test('usage resources are read only, authenticated, owner-only and not cached', async () => {
  let calls = 0
  const route = usageResource({ snapshot: () => ({ models: [] }) },
    { refresh: force => { calls++; return { force } } })
  const request = new Request('http://localhost/design-go/usage?refresh=1')
  assert.equal(route.auth, 'required')
  assert.equal((await route.resource(request)).status, 403)
  assert.equal((await route.resource(request, { principal: { kind: 'guest' } })).status, 403)
  assert.equal(calls, 0)
  const reply = await route.resource(request, { principal: { kind: 'owner' } })
  assert.equal(reply.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await reply.json(), { models: [], plan: { force: true } })
})
