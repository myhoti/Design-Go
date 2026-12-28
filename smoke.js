// Exercise DSH itself against a temporary loopback server and a disposable profile.
// This test has no external model dependency. The only API key is a fixed test value.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const bin = process.env.DSH_BIN || 'dsh'
const dir = await mkdtemp(join(tmpdir(), 'design-go-smoke-'))
const testKey = 'local-stand-in'
const model = 'kimi-k3.2-flash'
const message = 'design-go-tool-ok'
const requests = []

async function dsh(...args) {
  const env = { ...process.env, DSH_HOME: join(dir, 'state'), OPENDESIGN_API_KEY: testKey,
    NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1' }
  for (const key of Object.keys(env)) {
    if (/^(?:all|https?)_proxy$/i.test(key) || /^(?:DEEPSEEK|OPENAI|ANTHROPIC|DESIGN_GO)_/i.test(key)) delete env[key]
  }
  env.DESIGN_GO_VELA_PATH = join(dir, 'no-billing.exe')
  const windows = process.platform === 'win32'
  // The CLI may be a .cmd wrapper. Only fixed, test-owned arguments reach cmd.
  if (windows && /[&%"<>|^!\r\n]/.test(bin)) throw Error('Unsafe DSH_BIN path')
  const command = windows ? 'call "' + bin + '" ' + args.join(' ') : bin
  const child = spawn(command, windows ? [] : args, {
    cwd: dir, env, shell: windows, windowsHide: true, timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', part => { out += part })
  child.stderr.setEncoding('utf8').on('data', part => { err += part })
  const [status] = await once(child, 'close')
  if (status !== 0) throw Error('dsh failed (' + status + '): ' + err.slice(-1400))
  return out
}

const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  requests.push({ url: req.url, key: req.headers.authorization, ...JSON.parse(body) })
  const first = requests.at(-1).tools?.some(t => t.function.name === 'read')
    && !requests.at(-1).messages.some(m => m.role === 'tool')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta, finish_reason = null) => {
    const frame = { id: 'chatcmpl-demo-' + requests.length, model, object: 'chat.completion.chunk',
      created: 1800000000, choices: [{ index: 0, delta, finish_reason }] }
    if (finish_reason) frame.usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }
    res.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  send({ role: 'assistant' })
  if (first) {
    send({ tool_calls: [{ index: 0, id: 'call_example', type: 'function',
      function: { name: 'read', arguments: '{"file_' } }] })
    send({ tool_calls: [{ index: 0, function: { arguments: 'path":"fixture.txt"}' } }] })
    send({}, 'tool_calls')
  } else {
    send({ content: 'design-go-' })
    send({ content: 'tool-ok' })
    send({}, 'stop')
  }
  res.end('data: [DONE]\n\n')
})

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/v1'
  const read = file => readFile(new URL(file, import.meta.url), 'utf8')
  const manifest = JSON.parse(await read('package.json'))
  const patch = await read('cordis.patch.yml')
  const official = 'https://amr-link.open-design.ai/v1'
  assert.equal(patch.split(official).length, 2)
  await mkdir(join(dir, 'plugin'))
  for (const file of ['package.json', ...manifest.files]) {
    await mkdir(dirname(join(dir, 'plugin', file)), { recursive: true })
    if (file === 'cordis.patch.yml') {
      await writeFile(join(dir, 'plugin', file), patch.replace(official, base))
    } else {
      await copyFile(new URL(file, import.meta.url), join(dir, 'plugin', file))
    }
  }
  await writeFile(join(dir, 'fixture.txt'), 'fixture-verified-927')
  await writeFile(join(dir, 'local.yml'), [
    '- id: agent-default-model', '  config:', '    provider: design-go', '    model: ' + model, '',
  ].join('\n'))
  await dsh('--profile', 'headless', '--dump-config')
  await dsh('plugin', '--profile', 'headless', 'add', './plugin')
  const dump = await dsh('--profile', 'headless', '--dump-config')
  assert.ok(dump.includes('design-go-provider') && dump.includes('design-go-usage') && dump.includes(base))
  const reply = await dsh('--profile', 'headless', '--patch', 'local.yml', 'smoke-test')
  const turns = requests.filter(r => r.tools?.some(t => t.function.name === 'read'))
  assert.equal(turns.length, 2)
  for (const request of turns) {
    assert.equal(request.key, 'Bearer ' + testKey)
    assert.equal(request.url, '/v1/chat/completions')
    assert.equal(request.model, model)
    assert.equal(request.stream, true)
    assert.ok(request.tools.some(t => t.function.name === 'read'))
    assert.ok(!request.messages.some(item => item.role === 'developer'))
    assert.ok(!('store' in request))
  }
  const result = turns[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_example')
  assert.ok(JSON.stringify(result)?.includes('fixture-verified-927'), 'missing read tool result')
  assert.ok(reply.includes(message), 'missing final streamed answer')
  await dsh('plugin', '--profile', 'headless', 'remove', 'dsh-design-go')
  assert.ok(!(await dsh('--profile', 'headless', '--dump-config')).includes('design-go-provider'))
  console.log('PASS  DSH → Design-Go → local SSE → read → tool result → answer → uninstall')
} finally {
  server.close()
  server.closeAllConnections()
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
