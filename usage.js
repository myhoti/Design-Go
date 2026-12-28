// Host-only Cordis companion. No network, storage, command-line or credential access.
import { performance } from 'node:perf_hooks'

export const name = 'design-go-usage'
export const inject = ['llm']

const route = 'design-go'
const other = '其他模型'
const registrations = new WeakMap()

function labelOf(id) {
  // Keep unusual names, paths, key-like values and unbounded custom IDs out of reports.
  if (typeof id !== 'string' || !/^[a-z][a-z0-9._-]{0,71}$/i.test(id)
      || /^(?:sk|key|token|bearer|api[-_]?key|opendesign|od)[-_]|[a-z0-9]{24}/i.test(id)) return other
  return id
}

function counters() {
  return { ok: 0, failed: 0, aborted: 0, capped: 0, ms: 0, input: 0, output: 0, cache: 0, total: 0, reported: 0 }
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function readUsage(usage) {
  // DSH inputTokens excludes both cache counters. Reasoning is already part of output.
  const cache = count(usage?.cacheReadTokens) + count(usage?.cacheWriteTokens)
  const input = count(usage?.inputTokens) + cache
  const output = count(usage?.outputTokens)
  const total = count(usage?.totalTokens) || input + output
  return { input, output, cache, total, reported: total > 0 ? 1 : 0 }
}

function daily(state) {
  const day = new Date().toDateString()
  if (state.day !== day) {
    state.day = day
    state.today = { tokens: 0, requests: 0 }
  }
  return state.today
}

function record(state, label, start, reason, tokens) {
  const { rows } = state
  const day = daily(state)
  day.requests++
  day.tokens += tokens?.total ?? 0
  if (rows.size >= 32 && !rows.has(label)) label = other
  const row = rows.get(label) ?? counters()
  rows.set(label, row)
  if (reason === 'stop' || reason === 'tool-calls') row.ok++
  else if (reason === 'max-tokens') row.capped++
  else if (reason === 'aborted') row.aborted++
  else row.failed++
  row.ms += performance.now() - start
  if (tokens) {
    for (const field of Object.keys(tokens)) row[field] += tokens[field]
  }
  try { state.onSettled?.() } catch { /* Billing must never block generation. */ }
}

async function* observe(source, state, label, signal) {
  const start = performance.now()
  let tokens
  let done = false
  try {
    for await (const chunk of source) {
      // Keep the original stream untouched, including provider errors and cancellation.
      // Some callers stop immediately after receiving finish, so settle before yielding it.
      try {
        if (!done && chunk.type === 'usage') tokens = readUsage(chunk.usage)
        if (!done && chunk.type === 'finish') {
          record(state, label, start, chunk.reason?.kind, tokens)
          done = true
        }
      } catch { /* Malformed telemetry must never interrupt a response. */ }
      yield chunk
    }
  } finally {
    if (!done) record(state, label, start, signal?.aborted ? 'aborted' : 'error', tokens)
  }
}

function line(title, row) {
  const n = row.ok + row.failed + row.aborted + row.capped
  const usage = row.reported
    ? `共 ${row.total} token（输入 ${row.input}，其中缓存 ${row.cache}，输出 ${row.output}）`
    : '未收到有效用量'
  const missing = row.reported && n > row.reported ? `，另有 ${n - row.reported} 次未报告用量` : ''
  return `${title} · ${n} 次（成功 ${row.ok}，失败 ${row.failed}，取消 ${row.aborted}，达到输出上限 ${row.capped}）`
    + `\n${usage}${missing}，平均耗时 ${Math.round(row.ms / n)} 毫秒`
}

function summary({ total, models }) {
  const heading = 'Design-Go 用量 · 本次运行或上次清空以来的全部会话'
  if (!models.length) return heading + '\n暂无已结束的调用。请选用 Design-Go 下的模型发送消息后再查看。'
  const detail = models.map(row => line(row.model, row))
  return [heading, line('合计', total), ...detail,
    '按请求统计，含重试和辅助调用。以服务商账单为准。输入 /design-go reset 可清空计数。'].join('\n\n')
}

function registerCommand(scope, usage) {
  try {
    scope.commands?.register?.({
      name: 'design-go',
      description: '查看 Design-Go 各模型的用量、调用结果和耗时，附加 reset 清空计数',
      input: { hint: '可选参数 reset 或 清空' },
      recordInput: false,
      handler({ rawInput }) {
        const action = rawInput.trim().toLowerCase()
        if (!action) return { kind: 'success', text: summary(usage.snapshot()) }
        if (action === 'reset' || action === '清空') {
          usage.reset()
          return { kind: 'success', text: '已清空 Design-Go 本次运行的全部会话计数。历史消息和服务商账单不受影响。' }
        }
        return { kind: 'error', text: '输入 /design-go 查看用量，或输入 /design-go reset 清空计数。' }
      },
    })
  } catch { /* Leave an existing command with the same name alone. */ }
}

/** Attach once per host plugin context. Snapshots are detached, ms is cumulative. */
export function attachUsage(ctx, onSettled) {
  const existing = registrations.get(ctx)
  if (existing) return existing

  let state = { since: Date.now(), rows: new Map(), onSettled }
  function snapshot() {
    const total = counters()
    const models = []
    for (const [model, row] of state.rows) {
      for (const field of Object.keys(total)) total[field] += row[field]
      models.push({ model, ...row })
    }
    return { since: state.since, total, models }
  }
  function reset() {
    // In-flight streams keep their original map, never repopulating the new one.
    state = { since: Date.now(), rows: new Map(), onSettled }
    return snapshot()
  }
  const usage = Object.freeze({ snapshot, reset, today: () => ({ ...daily(state) }) })

  ctx.on?.('llm/stream', (request, next) => {
    if (request.provider !== route) return next()
    const current = state
    const label = labelOf(request.model)
    const start = performance.now()
    try {
      return observe(next(), current, label, request.signal)
    } catch (error) {
      record(current, label, start, request.signal?.aborted ? 'aborted' : 'error')
      throw error
    }
  }, { global: true })
  registrations.set(ctx, usage)
  // Commands can be unavailable or load later. They never own the stream listener.
  if (typeof ctx.inject === 'function') ctx.inject(['commands'], scope => registerCommand(scope, usage))
  else registerCommand(ctx, usage)
  return usage
}

export function apply(ctx) {
  attachUsage(ctx)
}
