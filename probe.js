// A single DSH request without a session, attachments, tool registry or execution loop.
// Keep diagnostic output limited to a fixed vocabulary and elapsed time.
import { performance } from 'node:perf_hooks'

const toolName = 'design_go_ping'

function request(model, stage, signal) {
  const text = stage === 'text'
    ? 'Reply with exactly PONG and nothing else.'
    : 'Call design_go_ping exactly once with value "pong". Use the native tool call. Do not write any text.'
  const options = {
    provider: 'design-go', model, signal, maxTokens: 512,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  }
  if (stage === 'tool') options.tools = [{
    name: toolName, description: 'Return a diagnostic ping.',
    parameters: {
      type: 'object', properties: { value: { type: 'string', enum: ['pong'] } },
      required: ['value'], additionalProperties: false,
    },
  }]
  return options
}

function failureCode(error) {
  const { code, status } = error?.failure ?? error ?? {}
  const http = status ?? Number(/^HTTP_(\d{3})$/.exec(code)?.[1])
  if (http === 401) return 'auth'
  if (http === 403) return 'denied'
  if (http === 402 || code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return 'quota'
  if (http === 429) return 'limited'
  if (http === 404) return 'missing'
  if (http === 408 || http === 504) return 'timeout'
  if (http >= 500 && http < 600) return 'server'
  if (http >= 400 && http < 500) return 'request'
  switch (code) {
    case 'AUTH': case 'INVALID_CREDENTIAL': case 'MISSING_CREDENTIAL':
    case 'ACCOUNT_TOKEN_INVALID': case 'ACCOUNT_SIGN_IN_REQUIRED': return 'auth'
    case 'RATE_LIMIT': return 'limited'
    case 'MODEL_UNSUPPORTED': case 'UNKNOWN_MODEL': case 'NO_ADAPTER': return 'missing'
    case 'INVALID_REQUEST': case 'UNSUPPORTED_OPTION': case 'CONTEXT_WINDOW_EXCEEDED': return 'request'
    case 'SERVER': return 'server'
    case 'TRANSPORT': case 'ECONNRESET': case 'ENOTFOUND': case 'ECONNREFUSED': return 'network'
    case 'TIMEOUT': case 'ETIMEDOUT': return 'timeout'
    case 'ABORTED': return 'cancelled'
    case 'STREAM_CLOSED': return 'incomplete'
    case 'EMPTY_RESPONSE': return 'empty'
    case 'INVALID_TOOL_ARGUMENTS': return 'bad_tool'
    default: return 'error'
  }
}

function validCall(block) {
  if (block.name !== toolName || typeof block.id !== 'string' || !block.id.trim()
    || typeof block.arguments !== 'string' || block.arguments.length > 1024) return false
  try {
    const args = JSON.parse(block.arguments)
    return args?.value === 'pong' && Object.keys(args).length === 1
  } catch { return false }
}

async function inspect(stream, stage, signal) {
  // pi-ai emits text deltas and the assembled block. Replace a block's deltas
  // with the final text so PONG is not counted twice. Ignore private reasoning.
  const texts = new Map(), pending = new Set()
  let calls = 0, valid = false
  for await (const chunk of stream) {
    if (signal.aborted) return 'cancelled'
    const { type, index, block, reason } = chunk
    if (type === 'block-start' || type === 'tool-call-delta') pending.add(index)
    if (type === 'text-delta') texts.set(index, (texts.get(index) ?? '') + chunk.text)
    if (type === 'block-end') {
      pending.delete(index)
      if (block.type === 'text') texts.set(index, block.text)
      if (block.type === 'tool-call') { calls++; valid = validCall(block) }
    }
    if (type !== 'finish') continue
    if (reason?.kind === 'aborted') return 'cancelled'
    if (reason?.kind === 'error') return failureCode(reason.failure)
    if (reason?.kind === 'max-tokens') return 'truncated'
    if (reason?.kind !== 'stop' && reason?.kind !== 'tool-calls') return 'incomplete'
    const text = [...texts.values()].join('').trim()
    if (/\[\s*called\s+tool\b/i.test(text)) return 'simulated'
    if (pending.size) return 'incomplete'
    if (stage === 'text') {
      if (calls || reason.kind !== 'stop') return 'unexpected'
      return !text ? 'empty' : text === 'PONG' ? 'ok' : 'unexpected'
    }
    if (!calls) return reason.kind === 'tool-calls' ? 'bad_tool' : text ? 'no_tool' : 'empty'
    return calls === 1 && valid && reason.kind === 'tool-calls' ? 'ok' : 'bad_tool'
  }
  return 'incomplete'
}

export async function probe(llm, modelId, stage, signal, timeoutMs = 45000) {
  if (signal?.aborted) return { code: 'cancelled', ms: 0 }
  if (stage !== 'text' && stage !== 'tool') return { code: 'request', ms: 0 }
  const start = performance.now(), controller = new AbortController()
  let interrupt
  const stopped = new Promise(resolve => { interrupt = resolve })
  // Resolve the deadline even when a provider stalls while unwinding its stream.
  const stop = code => { interrupt(code); controller.abort() }
  const cancel = () => stop('cancelled')
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => stop('timeout'), timeoutMs)
  let code
  try {
    const stream = llm.stream(request(modelId, stage, controller.signal))
    code = await Promise.race([stopped, inspect(stream, stage, controller.signal)])
  } catch (error) {
    code = signal?.aborted ? 'cancelled' : failureCode(error)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
  return { code, ms: Math.round(performance.now() - start) }
}
