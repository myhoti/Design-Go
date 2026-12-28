import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { doctor, format } from './doctor.js'

const env = { DESIGN_GO_API_KEY: 'sk-amr-dummy-a', OPENDESIGN_API_KEY: 'sk-amr-dummy-b' }
const model = 'deepseek-v4.1-flash'
const probe = ['--model', model, '--probe']
const secret = 'sensitive-do-not-echo'
const catalog = () => Response.json({ data: [
  { id: model, metadata: { context_limit: 1048000, output_budget: 128000, info: secret } },
  { id: 'other', context_length: 100000, top_provider: { max_completion_tokens: 8000 } },
  { id: model, metadata: { context_limit: 1048000, output_budget: 128000 } },
  { id: 'bad\nidentifier' }, { id: env.DESIGN_GO_API_KEY }, { id: env.OPENDESIGN_API_KEY },
] })

function noLeak(result) {
  const output = JSON.stringify(result) + format(result)
  for (const value of [secret, ...Object.values(env)]) assert.ok(!output.includes(value))
}

test('CLI 的 JSON 模式在空环境中返回单条可解析结果', () => {
  const path = fileURLToPath(new URL('doctor.js', import.meta.url))
  const run = spawnSync(process.execPath, [path, '--json'], { env: {}, encoding: 'utf8' })
  assert.equal(run.status, 2)
  assert.match(JSON.parse(run.stdout).message, /API_KEY/)
})

test('帮助、缺密钥、错误参数和未指定模型的试发均不访问网络', async () => {
  let calls = 0
  for (const args of [['--help'], ['--probe'], ['--model'], ['--unknown'], ['--model', secret, '--model', 'a'], []]) {
    const result = await doctor(args, args.length ? env : {}, () => calls++)
    assert.equal(result.exitCode, args[0] === '--help' ? 0 : 2)
    noLeak(result)
  }
  assert.equal(calls, 0)
})

test('默认只查目录，优先插件密钥，去重并仅读取所需字段', async () => {
  const calls = []
  const result = await doctor([], env, async (...args) => { calls.push(args); return catalog() })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  const [[url, req]] = calls
  assert.equal(url, 'https://amr-link.open-design.ai/v1/models')
  assert.equal(req.method, 'GET')
  assert.equal(req.redirect, 'manual')
  assert.equal(req.headers.Authorization, 'Bearer ' + env.DESIGN_GO_API_KEY)
  assert.deepEqual(result.models, [{ id: model, context: 1048000, output: 128000 },
    { id: 'other', context: 100000, output: 8000 }])
  noLeak(result)
})

test('指定模型不可见时不给模型发请求，只有通用密钥时也能查目录', async () => {
  const calls = []
  const result = await doctor(['--probe', '--model', 'absent'], { OPENDESIGN_API_KEY: env.OPENDESIGN_API_KEY },
    async (url, req) => { calls.push(req.headers.Authorization); return catalog() })
  assert.deepEqual(calls, ['Bearer ' + env.OPENDESIGN_API_KEY])
  assert.equal(result.exitCode, 1)
  assert.equal(result.stage, 'models')
})

test('重定向、鉴权、限流、服务和网络故障均不泄漏上游响应或异常', async () => {
  for (const status of [301, 400, 401, 402, 403, 404, 429, 502]) {
    const result = await doctor([], env, () => new Response(secret, { status }))
    assert.match(result.message, new RegExp('HTTP ' + status))
    noLeak(result)
  }
  for (const request of [
    () => { throw Object.assign(new Error(secret), { code: 'ENOTFOUND' }) },
    () => { throw new DOMException(secret, 'TimeoutError') },
    () => new Response(secret),
    () => Response.json({ data: [], error: secret }),
  ]) {
    const result = await doctor([], env, request)
    assert.equal(result.exitCode, 1)
    noLeak(result)
  }
})

const frame = choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\r\n\r\n'
const text = frame({ delta: { content: '中文' + secret } })
const stop = frame({ finish_reason: 'stop' })
const done = 'data: [DONE]\n\n'
function stream(payload, type = 'text/event-stream; charset=utf-8') {
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(payload)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }), { headers: { 'content-type': type } })
}

test('显式试发前提示费用，流式响应按字节拆分也能识别，正文不回显', async () => {
  for (const payload of [text + stop + done, text + done, text + stop]) {
    const calls = []
    const result = await doctor(probe, env, (url, req) => {
      calls.push([url, req])
      return req.method === 'GET' ? catalog() : stream(payload)
    }, message => calls.push(message))
    assert.equal(result.ok, true)
    assert.ok(result.probeMs >= 0)
    assert.equal(calls.length, 3)
    assert.match(calls[1], /消耗/)
    assert.equal(calls[2][0], 'https://amr-link.open-design.ai/v1/chat/completions')
    assert.equal(calls[2][1].redirect, 'manual')
    const body = JSON.parse(calls[2][1].body)
    assert.equal(body.model, model)
    assert.equal(body.stream, true)
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Reply only OK.' }])
    noLeak(result)
  }
})

test('缺正文、缺终止、截断、报错与普通 JSON 均不能被误判为流式通过', async () => {
  for (const response of [
    stream(text), stream(stop + done), stream(frame({ delta: { reasoning: secret } }) + done),
    stream(text + frame({ finish_reason: 'length' }) + done), stream('data: ' + secret + '\n\n'),
    stream(text + 'event: error\ndata: {}\n\n' + done), stream(text + done, 'application/json'),
    new Response(secret, { status: 429 }),
  ]) {
    const result = await doctor(probe, env, (_, req) => req.method === 'GET' ? catalog() : response, () => {})
    assert.equal(result.exitCode, 1)
    assert.equal(result.stage, 'probe')
    noLeak(result)
  }
})
