import test from 'node:test'
import assert from 'node:assert/strict'
import { attachRouting } from './routing.js'

const port = 17897
const origin = 'https://amr-link.open-design.ai'
const path = '/v1/chat/completions'
const threshold = 4 * 1024 * 1024
const request = (size, extra) => ({
  origin, path, method: 'POST', headers: { 'content-length': String(size) }, ...extra,
})

function fixture() {
  const sent = [], closed = []
  const base = {
    dispatch(req, handler) {
      sent.push(['host', req, handler])
      return false
    },
    compose(interceptor) {
      return { ...this, dispatch: interceptor(this.dispatch.bind(this)) }
    },
  }
  let dispatcher = base
  const transport = {
    getGlobalDispatcher: () => dispatcher,
    setGlobalDispatcher(next) { dispatcher = next },
    ProxyAgent: class {
      constructor(options) { this.options = options }
      dispatch(req, handler) {
        sent.push([this.options, req, handler])
        return true
      }
      async close() { closed.push(this.options.uri) }
    },
  }
  function mount(options = { largeProxyPort: port }) {
    let dispose
    attachRouting({ effect(setup) { dispose = setup() } }, options, () => transport)
    return dispose
  }
  function check(req, targetPort) {
    const handler = {}
    const count = sent.length
    const result = dispatcher.dispatch(req, handler)
    assert.equal(sent.length, count + 1)
    const [target, actualRequest, actualHandler] = sent.at(-1)
    assert.equal(actualRequest, req)
    assert.equal(actualHandler, handler)
    assert.equal(result, !!targetPort)
    assert.deepEqual(target, targetPort ? { uri: 'http://127.0.0.1:' + targetPort, allowH2: false } : 'host')
  }
  return { check, mount, sent, closed, base, transport }
}

test('routing stays inert when the local proxy or byte threshold is missing or invalid', () => {
  let touched = 0
  const touch = () => { touched++ }
  for (const opts of [undefined, {}, { largeProxyPort: '17897' }, { largeProxyPort: 65536 },
    { largeProxyPort: 0 }, { largeProxyPort: -2 }, { largeProxyPort: 5.5 },
    { largeProxyPort: port, largeRequestBytes: 0 }, { largeProxyPort: port, largeRequestBytes: Infinity }]) {
    attachRouting({ effect: touch }, opts, touch)
  }
  assert.equal(touched, 0)
  assert.doesNotThrow(() => attachRouting({ effect: setup => setup() }, { largeProxyPort: port }, () => { throw Error() }))
})

test('matches exact origin, method and path before reading only the content length', async () => {
  const { mount, check } = fixture()
  const dispose = mount()
  check(request(threshold - 1))
  check(request(threshold), port)
  const req = request(threshold + 1, { path: path + '?stream=1', origin: new URL(origin) })
  Object.defineProperty(req, 'body', { get: () => assert.fail('read body') })
  Object.defineProperty(req.headers, 'Authorization', { enumerable: true, get: () => assert.fail('read auth') })
  check(req, port)
  for (const extra of [
    { method: 'GET' }, { origin: 'http://amr-link.open-design.ai' }, { origin: origin + '.example' },
    { origin: origin + ':8443' }, { path: '/v1/models' }, { path: path + '/more' }, { path: path + 'oops' },
    { headers: undefined }, { headers: {} }, { headers: { 'content-length': '4194304bytes' } },
    { headers: { 'content-length': '9999999999999999999' } },
    { headers: ['Content-Length', '9000000', 'Content-Length', '6000000'] },
    { headers: { 'Content-Length': '9000000', 'content-length': '6000000' } },
  ]) check(request(threshold, extra))
  await dispose()
})

test('supports legacy and current header formats and never retries a failed dispatch', async () => {
  const { check, mount, transport, sent } = fixture()
  const dispose = mount({ largeProxyPort: port, largeRequestBytes: 10 })
  for (const headers of [{ 'Content-Length': 10 }, ['content-length', '10'], new Headers({ 'Content-Length': '10' })]) {
    check(request(0, { headers }), port)
  }
  transport.ProxyAgent.prototype.dispatch = () => { throw Error('offline') }
  assert.throws(() => transport.getGlobalDispatcher().dispatch(request(10), {}), /offline/)
  assert.equal(sent.length, 3)
  await dispose()
})

test('overlapping mounts restore the active route and never close a shared host pool', async () => {
  const { mount, check, closed, base, transport } = fixture()
  const first = mount()
  const wrapper = transport.getGlobalDispatcher()
  const second = mount({ largeProxyPort: 18181, largeRequestBytes: threshold + 1 })
  assert.equal(transport.getGlobalDispatcher(), wrapper)
  check(request(threshold))
  check(request(threshold + 1), 18181)
  await second()
  check(request(threshold), port)
  await first()
  await first()
  assert.equal(transport.getGlobalDispatcher(), base)
  assert.deepEqual(closed, ['http://127.0.0.1:18181', 'http://127.0.0.1:17897'])
})

test('later third-party dispatchers survive unload even if they keep the wrapper', async () => {
  const { mount, check, transport } = fixture()
  const first = mount()
  const second = mount()
  await first()
  check(request(threshold), port)
  const thirdParty = transport.getGlobalDispatcher().compose(next => (req, handler) => next(req, handler))
  transport.setGlobalDispatcher(thirdParty)
  await second()
  assert.equal(transport.getGlobalDispatcher(), thirdParty)
  check(request(threshold))
})
