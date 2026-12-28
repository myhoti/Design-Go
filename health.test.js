import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { healthRoute } from './health.js'
import { readFileSync } from 'node:fs'

function fixture() {
  const local = [], direct = [], discovered = []
  const route = {
    // DSH hides the provider ID in settings.describe(). Membership comes
    // from listConfigurableProviders() and the namespace, not route.provider.
    api: 'openai-completions', baseURL: 'https://amr-link.open-design.ai/v1',
    models: [{ id: 'local' }], apiKeyEnv: 'OPENDESIGN_API_KEY',
  }
  const info = { provider: 'design-go', settingsNs: 'design-go-provider', settingsPath: [] }
  const llm = list => ({
    async *stream(req) {
      list.push(req)
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'PONG' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  const ctx = {
    get: name => name === 'settings' && ({ describe: () => [{ ns: 'design-go-provider', value: route }] }),
    llm: {
      ...llm(local),
      listConfigurableProviders: () => [info],
      async discoverModels(ns, options) {
        discovered.push([ns, options])
        return [{ id: 'remote' }, { id: 'remote' }, { id: 'sk-private' }, { id: 'a b' }]
      },
    },
  }
  const lifetime = new AbortController()
  const server = healthRoute(ctx, lifetime.signal, llm(direct))
  async function post(stage, id, { role = 'owner', method = 'POST', headers = {}, res = new EventEmitter() } = {}) {
    const req = { method, headers: { 'x-design-go-probe': stage, 'x-design-go-model': id, ...headers } }
    let status, body
    res.writeHead = (s, h) => { status = s; assert.equal(h['Cache-Control'], 'no-store') }
    res.end = json => { body = JSON.parse(json) }
    await server.handler(req, res, { principal: { kind: role } })
    return { status, body }
  }
  return { local, direct, discovered, route, ctx, info, lifetime, post, server }
}

test('owner POST only, refuses cross-site requests, client payloads, invalid stages and identifiers', async () => {
  const { post, local, direct, discovered, server } = fixture()
  assert.equal(server.auth, 'required')
  assert.equal(server.path, '/design-go/probe')
  assert.equal((await post('catalog', undefined, { role: 'guest' })).status, 403)
  assert.equal((await post('text', 'local', { method: 'GET' })).status, 405)
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'content-length': '1' }, { 'transfer-encoding': 'chunked' }])
    assert.equal((await post('text', 'local', { headers })).status, 400)
  for (const pair of [['free', 'local'], ['text', 'sk-123'], ['catalog', 'local'], ['tool', 'a b']])
    assert.equal((await post(...pair)).status, 400)
  assert.deepEqual([...local, ...direct, ...discovered], [])
})

test('only enabled IDs use DSH, catalog items require prior discovery, no settings mutation', async () => {
  const { post, local, direct, discovered, route } = fixture()
  assert.equal((await post('text', 'remote')).status, 404)
  assert.equal((await post('text', 'local')).body.code, 'ok')
  assert.equal(discovered.length, 0)
  assert.deepEqual(await post('catalog'), { status: 200, body: { models: ['remote'] } })
  assert.deepEqual(discovered, [['llm-pi-ai', { provider: 'design-go', api: route.api, baseURL: route.baseURL }]])
  assert.equal((await post('text', 'remote')).body.code, 'ok')
  assert.equal((await post('tool', 'other')).status, 404)
  assert.deepEqual(local.map(m => m.model), ['local'])
  assert.deepEqual(direct.map(m => m.model), ['remote'])
  assert.deepEqual(route.models, [{ id: 'local' }])
})

test('untrusted configurations do not issue requests, discovery errors carry no details', async () => {
  for (const [key, val] of [['baseURL', 'https://bad.invalid'], ['api', 'other'], ['apiKeyEnv', 'OTHER']]) {
    const { route, post, local, discovered } = fixture()
    route[key] = val
    assert.equal((await post('catalog')).status, 412)
    assert.equal((await post('text', 'local')).status, 412)
    assert.deepEqual([...local, ...discovered], [])
  }
  const { post, info, ctx } = fixture()
  ctx.llm.discoverModels = () => { throw new Error('private') }
  assert.deepEqual(await post('catalog'), { status: 502, body: {} })
  info.settingsNs = 'other'
  assert.equal((await post('text', 'local')).status, 412)
})

test('rejects duplicate probes, aborts on disconnect and unload, releases slots', async () => {
  const { post, ctx, lifetime } = fixture()
  const res = new EventEmitter()
  const streams = []
  ctx.llm.stream = async function* ({ signal }) {
    streams.push(signal)
    await once(signal, 'abort')
  }
  const pending = post('text', 'local', { res })
  assert.equal((await post('tool', 'local')).status, 409)
  res.emit('close')
  assert.equal((await pending).body.code, 'cancelled')
  assert.equal(streams[0].aborted, true)
  const next = post('text', 'local')
  lifetime.abort()
  assert.equal((await next).body.code, 'cancelled')
  assert.equal(streams[1].aborted, true)
  assert.equal((await post('text', 'local')).status, 503)
})

test('all diagnostic runtime files ship inside the plugin', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', import.meta.url)))
  for (const file of ['health.js', 'probe.js', 'catalog-stream.js']) assert.ok(pkg.files.includes(file))
})
