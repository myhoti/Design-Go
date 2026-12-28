import { pathToFileURL } from 'node:url'

const base = 'https://amr-link.open-design.ai/v1'
const warning = '已指定 --probe，模型可用时将发送一条简短测试请求，可能消耗 OpenDesign 额度。'
const help = `用法  node doctor.js [--json] [--model ID] [--probe]
读取 DESIGN_GO_API_KEY，未设置时读取 OPENDESIGN_API_KEY。请勿将密钥写入命令参数。
默认只查询模型目录，不发起推理。目录中的上下文和输出上限以 token 为单位。
  --model ID   检查指定模型是否在当前密钥可见的目录中
  --probe      必须同时指定 --model。发送简短的流式对话，可能消耗额度
  --json       输出 JSON，诊断信息不含测试回答
  -h, --help   查看帮助
示例  node doctor.js --model deepseek-v4.1-flash`

const hints = {
  400: '请求不兼容。请核对模型是否支持 Chat Completions。',
  401: '密钥认证失败。请核对 OpenDesign 的有效密钥，去掉 Bearer 前缀。',
  402: '请在 OpenDesign 控制台核对可用额度和订阅状态。',
  403: '访问被拒绝。请核对工作区、密钥权限和模型授权。',
  404: '接口或模型不存在。请检查模型 ID 和网络代理设置。',
  408: '请求超时。请检查网络后重试。',
  429: '请求过多或额度受限。请稍后再试，并核对用量。',
}

function httpHint(status) {
  if (status >= 300 && status < 400) return '已阻止重定向。请检查网络登录页和代理设置。'
  if (status >= 500) return '网关或上游服务暂时不可用。请稍后重试。'
  return hints[status] ?? '请检查网络、工作区权限和所选模型。'
}

function networkHint(error) {
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return hints[408]
  const code = error?.cause?.code ?? error?.code
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return '域名解析失败。请检查 DNS 或代理。'
  if (/CERT|TLS|SSL/.test(code)) return '安全连接失败。请检查系统时间、证书和代理。'
  return '无法完成请求。请检查网络和代理能否访问 amr-link.open-design.ai。'
}

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(id)
  && !/^(sk-|vela_ctrl_)/i.test(id)
const limit = (...values) => values.find(v => Number.isSafeInteger(v) && v > 0) ?? null

// Only return validated model identifiers and numeric limits, never arbitrary API fields.
function modelsOf(data, key) {
  const models = new Map()
  if (!Array.isArray(data)) return []
  for (const row of data) {
    if (!validId(row?.id) || row.id.includes(key)) continue
    const meta = row.metadata ?? {}
    models.set(row.id, {
      id: row.id,
      context: limit(meta.context_limit, row.context_length, row.context_window),
      output: limit(meta.output_budget, meta.max_output_tokens, row.max_output_tokens,
        row.top_provider?.max_completion_tokens),
    })
  }
  return [...models.values()]
}

// Keep a bounded buffer and decode UTF-8 across network chunk boundaries.
async function* chunks(body) {
  const decoder = new TextDecoder()
  let bytes = 0
  for await (const chunk of body) {
    bytes += chunk.byteLength
    if (bytes > 4 * 1024 * 1024) throw new RangeError()
    yield decoder.decode(chunk, { stream: true })
  }
  yield decoder.decode()
}

async function checkStream(response) {
  if (!/^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    return false
  }
  let buffer = '', content = false, stopped = false
  for await (const chunk of chunks(response.body)) {
    buffer += chunk
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop()
    for (const event of events) {
      if (/^event:\s*error\s*$/m.test(event)) return false
      const payload = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5)).join('\n').trim()
      if (!payload) continue
      if (payload === '[DONE]') return content
      const frame = JSON.parse(payload)
      if (frame?.error) return false
      const choice = frame?.choices?.[0]
      const text = choice?.delta?.content
      if (typeof text === 'string' && text.trim()) content = true
      if (choice?.finish_reason != null) {
        if (choice.finish_reason !== 'stop') return false
        stopped = true
      }
    }
  }
  return content && stopped
}

export async function doctor(args, env, request = fetch, notify = console.error) {
  const result = { ok: false, exitCode: 1 }
  const fail = (message, exitCode = 1) => ({ ...result, message, exitCode })
  if (args.includes('--help') || args.includes('-h')) return { ok: true, exitCode: 0, message: help }
  let model, probe = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') continue
    if (args[i] === '--probe') probe = true
    else if (args[i] === '--model' && !model && validId(args[i + 1])) model = args[++i]
    else return fail('参数无效。请运行 node doctor.js --help 查看用法。', 2)
  }
  if (probe && !model) return fail('--probe 须配合 --model ID 使用，测试可能消耗额度。', 2)
  const key = env.DESIGN_GO_API_KEY?.trim() || env.OPENDESIGN_API_KEY?.trim()
  if (!key || !/^[!-~]+$/.test(key)) {
    return fail('请设置 DESIGN_GO_API_KEY 或 OPENDESIGN_API_KEY，仅填写密钥本身。', 2)
  }
  const headers = { Authorization: `Bearer ${key}` }
  const httpFail = status => fail(`HTTP ${status}，${httpHint(status)}`)
  try {
    result.stage = 'models'
    const start = performance.now()
    const catalog = await request(`${base}/models`, {
      method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(15000),
    })
    if (!catalog.ok) return httpFail(catalog.status)
    let body = ''
    for await (const chunk of chunks(catalog.body)) body += chunk
    result.catalogMs = Math.round(performance.now() - start)
    result.models = modelsOf(JSON.parse(body)?.data, key)
    if (!result.models.length) return fail('目录为空或格式异常。请核对工作区授权和网络代理。')
    if (model) {
      const match = result.models.find(m => m.id === model)
      if (!match) return fail('未在目录中找到该模型。请核对模型 ID 或改用下列模型。')
      result.models = [match]
    }
    if (probe) {
      result.stage = 'probe'
      notify(warning)
      const sent = performance.now()
      const response = await request(`${base}/chat/completions`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(45000),
        headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ model, stream: true, max_tokens: 64,
          messages: [{ role: 'user', content: 'Reply only OK.' }] }),
      })
      if (!response.ok) return httpFail(response.status)
      const success = await checkStream(response)
      result.probeMs = Math.round(performance.now() - sent)
      if (!success) return fail('未收到有正文且正常结束的流式回答。请检查模型、输出限制或代理。')
    }
    const message = probe ? '流式对话测试通过。' : '模型目录查询成功，未发起推理。'
    return { ...result, message, ok: true, exitCode: 0 }
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return fail('响应格式异常或过大。请检查代理和服务状态。')
    }
    return fail(networkHint(error))
  }
}

export function format(result) {
  const lines = [result.message]
  if (result.catalogMs != null) lines.push(`目录查询耗时 ${result.catalogMs} ms`)
  if (result.probeMs != null) lines.push(`流式测试耗时 ${result.probeMs} ms`)
  for (const m of result.models ?? []) {
    lines.push(`${m.id}    上下文 ${m.context ?? '未知'}    输出 ${m.output ?? '未知'}（token）`)
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const result = await doctor(args, process.env)
  console.log(args.includes('--json') ? JSON.stringify(result) : format(result))
  process.exitCode = result.exitCode
}
