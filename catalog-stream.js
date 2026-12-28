// Host-only fallback for models in the verified catalog but absent from the DSH route.
// probe() supplies the fixed diagnostic messages and consumes the blocks locally.
const endpoint = 'https://amr-link.open-design.ai/v1/chat/completions'
const maxBytes = 1024 * 1024

class Failure extends Error {
  constructor(code, status) {
    super(code)
    this.code = code
    if (status) this.status = status
  }
}

function payload({ model, messages, tools, maxTokens }) {
  const text = messages?.[0]?.content?.[0]?.text
  if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model)
    || /^(sk-|vela_ctrl_)/i.test(model) || typeof text !== 'string' || !text || text.length > 512
    || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 512) throw new Failure('INVALID_REQUEST')
  const body = { model, stream: true, max_tokens: maxTokens, messages: [{ role: 'user', content: text }] }
  if (tools?.length) {
    const { name, description, parameters } = tools[0]
    if (tools.length !== 1 || name !== 'design_go_ping') throw new Failure('INVALID_REQUEST')
    body.tools = [{ type: 'function', function: { name, description, parameters } }]
  }
  return JSON.stringify(body)
}

// Event delimiters and UTF-8 codepoints can both straddle network reads.
async function* events(body, signal) {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  let bytes = 0, buffer = ''
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) throw new Failure('STREAM_CLOSED')
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Failure('STREAM_CLOSED')
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()
      for (const event of frames) {
        if (/^event:\s*error\s*$/m.test(event)) throw new Failure('SERVER')
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5)).join('\n').trim()
        if (data) yield data
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function appendCall(calls, part) {
  const index = part?.index
  if (!Number.isSafeInteger(index) || index < 0 || index > 31
    || (part.type != null && part.type !== 'function')) throw new Failure('INVALID_TOOL_ARGUMENTS')
  const call = calls.get(index) ?? { type: 'tool-call', id: '', name: '', arguments: '' }
  const { name, arguments: args } = part.function ?? {}
  if ([part.id, name, args].some(v => v != null && typeof v !== 'string')) throw new Failure('INVALID_TOOL_ARGUMENTS')
  if (part.id) {
    if (call.id && call.id !== part.id) throw new Failure('INVALID_TOOL_ARGUMENTS')
    call.id = part.id
  }
  call.name += name ?? ''
  call.arguments += args ?? ''
  calls.set(index, call)
}

async function parse(response, signal) {
  const calls = new Map()
  let text = '', kind
  for await (const data of events(response.body, signal)) {
    if (data === '[DONE]') {
      if (!kind) throw new Failure('STREAM_CLOSED')
      const blocks = text ? [{ type: 'text', text }] : []
      blocks.push(...calls.values())
      return { blocks, kind }
    }
    let frame
    try { frame = JSON.parse(data) } catch { throw new Failure('STREAM_CLOSED') }
    if (frame?.error) throw new Failure('SERVER')
    if (!Array.isArray(frame?.choices)) throw new Failure('STREAM_CLOSED')
    if (!frame.choices.length) continue // Optional usage-only frame.
    const choice = frame.choices[0]
    if (kind || frame.choices.length !== 1 || !choice || (choice.index ?? 0) !== 0) throw new Failure('STREAM_CLOSED')
    const { content, tool_calls: parts } = choice.delta ?? {}
    if (content != null && typeof content !== 'string') throw new Failure('STREAM_CLOSED')
    text += content ?? ''
    if (parts != null) {
      if (!Array.isArray(parts)) throw new Failure('INVALID_TOOL_ARGUMENTS')
      for (const part of parts) appendCall(calls, part)
    }
    switch (choice.finish_reason) {
      case null: case undefined: break
      case 'stop': kind = 'stop'; break
      case 'tool_calls': kind = 'tool-calls'; break
      case 'length': kind = 'max-tokens'; break
      default: throw new Failure('STREAM_CLOSED')
    }
  }
  throw new Failure('STREAM_CLOSED')
}

export function catalogStream(ctx, request = fetch) {
  return {
    async *stream(options) {
      const { signal } = options
      try {
        signal?.throwIfAborted()
        const body = payload(options)
        let key
        try { key = (await ctx.get('credentials').resolve('OPENDESIGN_API_KEY'))?.value?.trim() }
        catch { throw new Failure('MISSING_CREDENTIAL') }
        if (typeof key !== 'string' || !/^[!-~]+$/.test(key)) throw new Failure('MISSING_CREDENTIAL')
        signal?.throwIfAborted()
        const response = await request(endpoint, {
          method: 'POST', redirect: 'manual', signal, body,
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        })
        if (!response.ok || !response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
          void response.body?.cancel().catch(() => {})
          if (!response.ok && Number.isInteger(response.status)) throw new Failure('HTTP_' + response.status, response.status)
          throw new Failure('STREAM_CLOSED')
        }
        const { blocks, kind } = await parse(response, signal)
        signal?.throwIfAborted()
        if (JSON.stringify(blocks).includes(key)) throw new Failure('STREAM_CLOSED')
        for (const [index, block] of blocks.entries()) yield { type: 'block-end', index, block }
        yield { type: 'finish', reason: { kind } }
      } catch (error) {
        // Never forward credential, transport or parser diagnostics to the web client.
        if (signal?.aborted) throw new Failure('ABORTED')
        if (error instanceof Failure) throw error
        throw new Failure('TRANSPORT')
      }
    },
  }
}
