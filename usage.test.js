import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, attachUsage } from './usage.js'

const finish = kind => ({ type: 'finish', reason: { kind } })
const usage = (inputTokens, outputTokens, more) => ({
  type: 'usage', usage: { inputTokens, outputTokens, ...more },
})

function host() {
  let command
  let stream
  const ctx = {
    on(event, handler, options) {
      assert.equal(event, 'llm/stream')
      assert.equal(options.global, true)
      assert.equal(stream, undefined)
      stream = handler
    },
    inject(names, install) {
      assert.deepEqual(names, ['commands'])
      install({
        commands: { register(definition) { assert.equal(command, undefined); command = definition } },
      })
    },
  }
  apply(ctx)
  const meter = attachUsage(ctx)
  assert.equal(attachUsage(ctx), meter)
  assert.equal(command.name, 'design-go')
  assert.equal(command.recordInput, false)
  const run = (rawInput = '') => command.handler({ rawInput })
  const request = Object.freeze({ provider: 'design-go', model: 'kimi-k2.7-code' })
  const send = (chunks, fields = {}) => Array.fromAsync(stream({ ...request, ...fields }, () => chunks))
  return { run, stream, send, request, meter }
}

test('missing, deferred and occupied commands do not interrupt collection', async () => {
  assert.doesNotThrow(() => apply({}))
  for (const services of [{}, { inject() {} }, { commands: { register() { throw new Error('occupied') } } }]) {
    let observe
    const meter = attachUsage({ ...services, on(_name, fn) { observe = fn } })
    await Array.fromAsync(observe({ provider: 'design-go', model: 'model-1' }, () => [finish('stop')]))
    assert.equal(meter.snapshot().total.ok, 1)
  }
})

test('panel snapshots are detached and share the same counters and reset as the command', async () => {
  const before = Date.now()
  const { meter, run, send } = host()
  await send([usage(4, 3, { cacheReadTokens: 2 }), finish('stop')])
  await send([finish('error')], { model: 'deepseek-v4.1-flash' })
  const { since, total, models } = meter.snapshot()
  assert.ok(since >= before && since <= Date.now())
  assert.deepEqual(total, {
    ok: 1, failed: 1, aborted: 0, capped: 0, ms: models[0].ms + models[1].ms,
    input: 6, output: 3, cache: 2, total: 9, reported: 1,
  })
  assert.equal(models[0].model, 'kimi-k2.7-code')
  assert.equal(models[1].failed, 1)
  total.ok = 99
  models[0].total = 99
  assert.equal(meter.snapshot().total.ok, 1)
  assert.match(run().text, /共 9 token/)
  const fresh = meter.reset()
  assert.ok(fresh.since >= since)
  assert.deepEqual(fresh.models, [])
  assert.ok(Object.values(fresh.total).every(n => n === 0))
  assert.match(run().text, /暂无已结束/)
  await send([finish('stop')])
  run(' reset')
  assert.equal(meter.snapshot().total.ok, 0)
})

test('other providers pass through by identity and produce no counters', () => {
  const { stream, run } = host()
  const source = [finish('stop')]
  assert.equal(stream({ provider: 'dsh-opendesign-go' }, () => source), source)
  assert.match(run().text, /暂无已结束/)
})

test('keeps original frozen chunks, counts only the last usage and avoids double counting cache and reasoning', async () => {
  const { send, run } = host()
  const chunks = [
    { type: 'text-delta', text: 'private content' },
    usage(1, 1),
    usage(12, 7, { cacheReadTokens: 4, cacheWriteTokens: 3, reasoningTokens: 5 }),
    finish('tool-calls'),
  ].map(Object.freeze)
  const out = await send(chunks)
  out.forEach((chunk, i) => assert.equal(chunk, chunks[i]))
  await send([usage(2, 5, { totalTokens: 7 }), finish('stop')], { model: 'deepseek-v4.1-flash-1214' })
  const { text } = run()
  assert.match(text, /合计 · 2 次（成功 2/)
  assert.match(text, /共 33 token（输入 21，其中缓存 7，输出 12）/)
  assert.match(text, /kimi-k2\.7-code · 1 次/)
  assert.match(text, /deepseek-v4\.1-flash-1214 · 1 次/)
  assert.match(text, /平均耗时 \d+ 毫秒/)
  assert.doesNotMatch(text, /private content/)
})

test('records terminal statuses once, keeps stream failures and aggregates reported counts only', async () => {
  const { stream, request, send, run } = host()
  const failure = new Error('private failure')
  await send([usage(3, 6), finish('max-tokens')])
  await send([finish('aborted')])
  await send([finish('error')])
  await send([])
  assert.throws(() => stream(request, () => { throw failure }), ex => ex === failure)
  async function* broken() { throw failure }
  await assert.rejects(Array.fromAsync(stream(request, broken)), ex => ex === failure)
  const iterator = stream(request, () => [finish('stop')])
  await iterator.next()
  assert.match(run().text, /合计 · 7 次（成功 1，失败 4，取消 1，达到输出上限 1）/)
  await iterator.return()
  assert.match(run().text, /另有 6 次未报告用量/)
  assert.doesNotMatch(run().text, /private failure/)
})

test('forwards cancellation and closes underlying stream', async () => {
  const { stream, request, run } = host()
  const c = new AbortController()
  let closed = false
  async function* source() {
    try { yield usage(1, 2) }
    finally { closed = true }
  }
  for await (const chunk of stream({ ...request, signal: c.signal }, source)) {
    assert.equal(chunk.type, 'usage')
    c.abort()
    break
  }
  assert.equal(closed, true)
  assert.match(run().text, /取消 1/)
})

test('reset does not revive in-flight requests or affect another host', async () => {
  const { stream, request, send, run } = host()
  const other = host()
  await other.send([finish('stop')])
  await send([finish('error')])
  const old = stream(request, () => [usage(12, 3), finish('stop')])
  await old.next()
  assert.equal(run(' reset ').kind, 'success')
  await Array.fromAsync(old)
  assert.match(run().text, /暂无已结束/)
  assert.match(other.run().text, /成功 1/)
  assert.equal(other.run(' 清空').kind, 'success')
  assert.match(other.run().text, /暂无已结束/)
})

test('does not inspect messages, repeat sensitive strings or propagate telemetry errors', async () => {
  const { stream, request, run, send, meter } = host()
  const secret = 'sk-private-value'
  const result = run(' ' + secret)
  assert.equal(result.kind, 'error')
  assert.equal(result.text.includes(secret), false)
  const malformed = {
    type: 'usage',
    get usage() { throw new Error('unreadable telemetry') },
  }
  const source = [malformed, { type: 'finish', reason: { kind: 'error', failure: { message: secret } } }]
  const out = await Array.fromAsync(stream({
    ...request, model: secret,
    get messages() { throw new Error('messages accessed') },
  }, () => source))
  assert.equal(out[0], malformed)
  await send([usage(-1, NaN), finish('stop')], { model: 'C:/private/model' })
  assert.match(run().text, /其他模型 · 2 次/)
  assert.doesNotMatch(run().text, /private|NaN|Infinity/)
  assert.doesNotMatch(JSON.stringify(meter.snapshot()), /private|messages|secret/)
})

test('simultaneous requests share a bounded set of model names', async () => {
  const { send, run } = host()
  await Promise.all(Array.from({ length: 40 }, (_, i) => send([finish('stop')], { model: 'model-' + i })))
  assert.match(run().text, /合计 · 40 次（成功 40/)
  assert.match(run().text, /其他模型 · 8 次/)
})
