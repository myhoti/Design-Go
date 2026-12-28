import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { probe } from './probe.js'

const model = 'example-model'
const end = (block, index = 0) => ({ type: 'block-end', index, block })
const text = (text, index = 0) => end({ type: 'text', text }, index)
const call = (extra = {}, index = 0) => end({
  type: 'tool-call', id: 'call-1', name: 'design_go_ping', arguments: '{"value":"pong"}', ...extra,
}, index)
const finish = (kind = 'stop', failure) => ({ type: 'finish', reason: { kind, failure } })

async function check(stage, chunks, expected) {
  const requests = []
  const llm = { async *stream(req) { requests.push(req); yield* chunks } }
  const result = await probe(llm, model, stage)
  assert.deepEqual(result, { code: expected, ms: result.ms })
  assert.ok(Number.isInteger(result.ms) && result.ms >= 0)
  assert.equal(requests.length, 1)
  return requests[0]
}

test('one fixed one-shot request per stage, no history, files or executable tools', async () => {
  const basic = await check('text', [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    end({ type: 'reasoning', text: '[Called tool hidden]' }),
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'PO' },
    { type: 'text-delta', index: 1, text: 'NG' },
    text(' PONG\n', 1), { type: 'usage', usage: {} }, finish(),
  ], 'ok')
  const tool = await check('tool', [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, argumentsDelta: '{"value":"' },
    { type: 'tool-call-delta', index: 0, argumentsDelta: 'pong"}' },
    call(), finish('tool-calls'),
  ], 'ok')
  for (const req of [basic, tool]) {
    assert.equal(req.provider, 'design-go')
    assert.equal(req.model, model)
    assert.equal(req.maxTokens, 512)
    assert.ok(req.signal instanceof AbortSignal)
    assert.equal(req.messages.length, 1)
    assert.equal(req.messages[0].role, 'user')
    assert.equal(req.messages[0].content.length, 1)
    assert.equal(req.messages[0].content[0].type, 'text')
    assert.equal(req.sessionId, undefined)
  }
  assert.equal(basic.tools, undefined)
  assert.match(basic.messages[0].content[0].text, /PONG/)
  assert.equal(tool.tools.length, 1)
  assert.equal(tool.tools[0].name, 'design_go_ping')
  assert.deepEqual(Object.keys(tool.tools[0]).sort(), ['description', 'name', 'parameters'])
  assert.deepEqual(tool.tools[0].parameters.required, ['value'])
  assert.deepEqual(tool.tools[0].parameters.properties.value.enum, ['pong'])
})

test('simulated tools, including fragmented visible text and mixed real calls, never pass', async () => {
  await check('tool', [text('[Called tool pwsh with {"command":"secret"}]'), finish()], 'simulated')
  await check('tool', [text('testing [Call'), text('ed tool write with {}]', 1), call({}, 2), finish('tool-calls')], 'simulated')
  await check('text', [{ type: 'text-delta', index: 0, text: '[called ' },
    { type: 'text-delta', index: 0, text: 'tool pwsh with {}]' }, finish()], 'simulated')
  await check('tool', [text('{"name":"design_go_ping","arguments":{"value":"pong"}}'), finish()], 'no_tool')
})

test('only one completed call with a nonempty id and the exact tool schema passes', async () => {
  for (const patch of [
    { id: '' }, { id: ' ' }, { name: 'pwsh' }, { arguments: 'null' }, { arguments: '{}' },
    { arguments: '{"value":"pong","other":1}' }, { arguments: '{"value":"ping"}' },
    { arguments: '{"value":"pong"' }, { arguments: { value: 'pong' } },
  ]) await check('tool', [call(patch), finish('tool-calls')], 'bad_tool')
  await check('tool', [call(), call({ id: 'call-2' }, 1), finish('tool-calls')], 'bad_tool')
  await check('tool', [call(), finish()], 'bad_tool')
  await check('tool', [finish('tool-calls')], 'bad_tool')
  await check('text', [text('PONG'), call({}, 1), finish('tool-calls')], 'unexpected')
  await check('text', [text('wrong'), finish()], 'unexpected')
})

test('stream termination, empty replies, truncation and tool deltas without a final block', async () => {
  await check('tool', [call()], 'incomplete')
  await check('tool', [{ type: 'tool-call-delta', index: 0, argumentsDelta: '{}' }, finish('tool-calls')], 'incomplete')
  await check('text', [text('PONG'), finish('max-tokens')], 'truncated')
  await check('text', [end({ type: 'reasoning', text: 'PONG' }), finish()], 'empty')
  await check('tool', [text('  '), finish()], 'empty')
  await check('text', [text('PONG'), finish('aborted')], 'cancelled')
})

test('classify structured errors and never return provider text, request ids or credentials', async () => {
  for (const [failure, expected] of [
    [{ status: 401 }, 'auth'], [{ status: 403, code: 'AUTH' }, 'denied'], [{ status: 402 }, 'quota'],
    [{ status: 429 }, 'limited'], [{ status: 429, code: 'QUOTA' }, 'quota'], [{ code: 'HTTP_404' }, 'missing'],
    [{ status: 400 }, 'request'], [{ status: 503 }, 'server'], [{ code: 'TRANSPORT' }, 'network'],
    [{ code: 'TIMEOUT' }, 'timeout'], [{ code: 'INVALID_TOOL_ARGUMENTS' }, 'bad_tool'],
    [{ code: 'STREAM_CLOSED' }, 'incomplete'], [{ code: 'EMPTY_RESPONSE' }, 'empty'],
    [{ code: 'MISSING_CREDENTIAL' }, 'auth'], [{ code: 'UNKNOWN_MODEL' }, 'missing'],
    [{ code: 'private-code' }, 'error'],
  ]) await check('text', [finish('error', { ...failure, message: 'secret', requestId: 'private' })], expected)
  const llm = { stream() { throw Object.assign(new Error('secret'), { failure: { code: 'RATE_LIMIT' } }) } }
  const result = await probe(llm, model, 'text')
  assert.deepEqual(result, { code: 'limited', ms: result.ms })
})

test('abort before dispatch, cancellation in flight, deadline and listener cleanup', async () => {
  let active, calls = 0, release
  const llm = { async *stream(req) {
    calls++
    active = req.signal
    await new Promise(resolve => { release = resolve })
    throw Error('late error')
  } }
  assert.equal((await probe(llm, model, 'text', AbortSignal.abort())).code, 'cancelled')
  assert.equal((await probe(llm, model, 'not-a-stage')).code, 'request')
  assert.equal(calls, 0)
  const parent = new AbortController()
  const pending = probe(llm, model, 'tool', parent.signal)
  parent.abort()
  assert.equal((await pending).code, 'cancelled')
  assert.ok(active.aborted)
  release()
  const group = new AbortController()
  assert.equal((await probe(llm, model, 'text', group.signal, 10)).code, 'timeout')
  assert.ok(active.aborted)
  assert.equal(group.signal.aborted, false)
  assert.equal(getEventListeners(group.signal, 'abort').length, 0)
  assert.equal(calls, 2)
  release()
})
