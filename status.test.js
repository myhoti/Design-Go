import test from 'node:test'
import assert from 'node:assert/strict'
import { attachStatus } from './status.js'
import { attachUsage } from './usage.js'

function mount(quota) {
  let adapter, observe, dispose
  const usage = attachUsage({ on(_event, fn) { observe = fn } })
  const ctx = {
    inject(deps, install) {
      assert.deepEqual(deps, ['quotaStatusbar'])
      install({
        quotaStatusbar: { registerAdapter(a) {
          assert.equal(adapter, undefined)
          adapter = a
          return () => { adapter = undefined }
        } },
        effect(fn) { dispose = fn() },
      })
    },
  }
  attachStatus(ctx, usage, quota)
  attachStatus(ctx, usage, quota)
  const send = provider => Array.fromAsync(observe({ provider, model: 'model-1' }, () => [
    { type: 'usage', usage: { inputTokens: 16, outputTokens: 2 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  return { usage, send, get adapter() { return adapter }, dispose }
}

test('only matches design-go and disposes via the host lifecycle', () => {
  const app = mount()
  assert.equal(app.adapter.match({ providerId: 'design-go' }), 100)
  for (const providerId of ['', 'dsh-opendesign-go', 'design-go-extra', 'deepseek', 'opendesign']) {
    assert.equal(app.adapter.match({ providerId, modelId: 'design-go' }), 0)
  }
  app.dispose()
  assert.equal(app.adapter, undefined)
  assert.doesNotThrow(() => attachStatus({}, {}))
  assert.doesNotThrow(() => attachStatus({ inject: (_, fn) => fn({
    quotaStatusbar: { registerAdapter() { throw new Error('optional plugin unavailable') } },
  }) }, {}))
})

test('shows local telemetry without reading credentials or the network, including after reset', async () => {
  const { usage, adapter, send } = mount({ peek() { throw new Error('no quota') } })
  const runtime = new Proxy({ now: Date.now }, { get(target, key) {
    assert.equal(key, 'now')
    return target[key]
  } })
  await send('design-go')
  await send('other')
  const snap = await adapter.fetch(runtime, await adapter.resolveSource(runtime))
  assert.equal(snap.status, 'telemetry')
  assert.equal(snap.balance, null)
  assert.deepEqual(snap.windows, [])
  assert.match(snap.shortName, /本机本次 18 token \/ 1 次/)
  assert.equal(snap.telemetry.todayTokens, 18)
  assert.equal(snap.telemetry.todayRequests, 1)
  usage.reset()
  assert.equal((await adapter.fetch()).telemetry.todayTokens, 0)
})

test('prioritizes valid cached quotas, ignores expired or invalid windows and falls back locally', async () => {
  const now = Date.now()
  const saved = { updatedAt: now - 5000, windows: [
    { hours: 168, usedPct: 100, resetAt: now + 20000 },
    { hours: 5, usedPct: -1, resetAt: now + 10000 },
    { hours: 5, usedPct: 35.8, resetAt: now + 10000 },
  ] }
  const { adapter } = mount({ peek: () => saved })
  const snap = await adapter.fetch({ now: () => now })
  assert.equal(snap.status, 'ok')
  assert.equal(snap.fetchedAt, saved.updatedAt)
  assert.deepEqual(snap.windows.map(w => [w.id, w.usedPercent, w.remainingPercent, w.resetsAt]), [
    ['fiveHour', 35.8, 64.2, now + 10000], ['weekly', 100, 0, now + 20000],
  ])
  assert.equal((await adapter.fetch({ now: () => now + 20000 })).status, 'telemetry')
  saved.windows = []
  assert.equal((await adapter.fetch()).status, 'telemetry')
})

test('period end is a separate fact and never replaces the allowance reset time', async () => {
  const now = Date.now(), endAt = now + 360000000
  const { adapter } = mount({ peek: () => ({
    updatedAt: now, subscription: { endAt }, windows: [{ hours: 5, usedPct: 10, resetAt: now + 60000 }],
  }) })
  const result = await adapter.fetch({ now: () => now })
  assert.equal(result.windows[0].resetsAt, now + 60000)
  assert.equal(result.facts[1].value, new Date(endAt).toLocaleString('zh-CN', { hour12: false }))
  assert.match(result.facts[1].label, /本期截止/)
})
