import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogStream } from './catalog-stream.js'
import { probe } from './probe.js'

const key = 'mock-catalog-credential'
const model = 'catalog/model:one'
const ctx = {
  get(service) {
    assert.equal(service, 'credentials')
    return { async resolve(name) {
      assert.equal(name, 'OPENDESIGN_API_KEY')
      return { value: key }
    } }
  },
}
const options = { model, maxTokens: 512, messages: [{ role: 'user', content: [{ type: 'text', text: 'PONG' }] }] }
const collect = (llm, extra) => Array.fromAsync(llm.stream({ ...options, ...extra }))
const stream = data => new Response(data, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n'
const done = 'data: [DONE]\n\n'
const pong = frame({ content: 'PONG' }, 'stop')
const mock = data => catalogStream(ctx, async () => stream(data))

test('catalog request uses only the host credential, pinned endpoint and diagnostic options', async () => {
  let sent
  const llm = catalogStream(ctx, async (url, init) => {
    sent = { url, ...init }
    return stream(': ready\r\n\r\n' + frame({ content: 'PO' }) + frame({ content: 'NG' }, 'stop')
      + 'data: {"choices":[],"usage":{}}\n\n' + done)
  })
  const chunks = await collect(llm, { baseURL: 'https://example.invalid/', headers: { Authorization: 'other' } })
  assert.deepEqual(chunks, [
    { type: 'block-end', index: 0, block: { type: 'text', text: 'PONG' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(sent.url, 'https://amr-link.open-design.ai/v1/chat/completions')
  assert.equal(sent.method, 'POST')
  assert.equal(sent.redirect, 'manual')
  assert.equal(sent.headers.Authorization, 'Bearer ' + key)
  assert.deepEqual(JSON.parse(sent.body), { model, stream: true, max_tokens: 512, messages: [{ role: 'user', content: 'PONG' }] })
})

test('a split UTF-8 stream and native function call reach the same probe validator as DSH', async () => {
  let body
  const data = frame({ reasoning_content: '测试' })
    + frame({ tool_calls: [{ index: 0, type: 'function', id: 'call_1', function: { name: 'design_go_', arguments: '{"value":' } }] })
    + frame({ tool_calls: [{ index: 0, function: { name: 'ping', arguments: '"pong"}' } }] }, 'tool_calls') + done
  const llm = catalogStream(ctx, async (_, init) => {
    body = JSON.parse(init.body)
    return stream(new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(data)) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }))
  })
  assert.equal((await probe(llm, model, 'tool')).code, 'ok')
  assert.equal(body.tools.length, 1)
  assert.equal(body.tools[0].type, 'function')
  assert.equal(body.tools[0].function.name, 'design_go_ping')
  assert.deepEqual(body.tools[0].function.parameters.required, ['value'])
  assert.equal((await probe(mock(pong + done), model, 'text')).code, 'ok')
  assert.equal((await probe(mock(frame({ content: '[Called tool pwsh with {}]' }, 'stop') + done), model, 'tool')).code, 'simulated')
  assert.equal((await probe(mock(frame({ tool_calls: [{ index: 0, id: 'x', function: { name: 'design_go_ping',
    arguments: '{' } }] }, 'tool_calls') + done), model, 'tool')).code, 'bad_tool')
})

test('stream needs a valid terminal choice and [DONE], rejects malformed and oversized replies', async () => {
  for (const bad of [pong, done, frame({ content: 'PONG' }) + done, pong + pong + done,
    'data: not-json\n\n' + done, frame({}, 'unknown') + done, 'x'.repeat(1024 * 1024 + 1)]) {
    await assert.rejects(collect(mock(bad)), { code: 'STREAM_CLOSED' })
  }
  await assert.rejects(collect(mock('event: error\ndata: ' + key + '\n\n')), { code: 'SERVER' })
  await assert.rejects(collect(catalogStream(ctx, async () => new Response(pong + done))), { code: 'STREAM_CLOSED' })
  assert.equal((await probe(mock(frame({}, 'length') + done), model, 'text')).code, 'truncated')
})

test('HTTP, transport, credentials and echoed secrets never surface as error details', async () => {
  for (const status of [302, 401, 429, 503]) {
    const llm = catalogStream(ctx, async () => new Response(key, { status, headers: { Location: 'https://example.invalid/' } }))
    await assert.rejects(collect(llm), { status, code: 'HTTP_' + status, message: 'HTTP_' + status })
  }
  const offline = catalogStream(ctx, async () => { throw Error(key) })
  const auth = catalogStream({ get() { throw Error(key) } }, async () => assert.fail())
  const echo = mock(frame({ content: key }, 'stop') + done)
  for (const llm of [offline, auth, echo]) {
    await assert.rejects(collect(llm), e => !e.cause && !String(e.stack).includes(key) && !JSON.stringify(e).includes(key))
  }
  assert.equal((await probe(offline, model, 'text')).code, 'network')
  assert.equal((await probe(auth, model, 'text')).code, 'auth')
})

test('cancellation closes a stalled reader and invalid inputs never send a request', async () => {
  let requests = 0, cancelled = false
  const control = new AbortController()
  const llm = catalogStream(ctx, async (_, init) => {
    requests++
    assert.equal(init.signal, control.signal)
    return stream(new ReadableStream({
      pull() { setImmediate(() => control.abort()) },
      cancel() { cancelled = true },
    }))
  })
  await assert.rejects(collect(llm, { signal: control.signal }), { code: 'ABORTED' })
  assert.equal(cancelled, true)
  await assert.rejects(collect(llm, { signal: control.signal }), { code: 'ABORTED' })
  for (const extra of [{ maxTokens: 513 }, { model: 'bad id' }, { tools: [{ name: 'pwsh' }] }]) {
    await assert.rejects(collect(llm, extra), { code: 'INVALID_REQUEST' })
  }
  assert.equal(requests, 1)
})
