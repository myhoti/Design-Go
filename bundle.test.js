import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))
const patch = read(pkg.dsh.bundle.patch)

test('bundle has self-contained runtime files and no install hooks', () => {
  assert.equal(pkg.name, 'dsh-design-go')
  assert.equal(pkg.main, './index.js')
  assert.equal(pkg.exports['.'], pkg.main)
  assert.equal(pkg.dependencies, undefined)
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.ok(!pkg.scripts[hook])
  for (const path of [pkg.icon, pkg.main, pkg.exports['./client'], pkg.dsh.bundle.patch, pkg.exports['./package.json']]) {
    if (path !== './package.json') assert.ok(pkg.files.includes(path.slice(2)), path)
    assert.ok(read(path).length)
  }
})

test('plugin leaves network routing to the host', () => {
  assert.ok(!pkg.files.includes('routing.js'))
  for (const file of pkg.files.filter(path => path.endsWith('.js'))) {
    assert.doesNotMatch(read(file), /\b(?:setGlobalDispatcher|ProxyAgent|attachRouting)\b/, file)
  }
  assert.doesNotMatch(patch, /\b(?:largeProxyPort|largeRequestBytes):/)
})

test('only language files share the directory scanned by the desktop metadata loader', () => {
  const dir = new URL('./locale/', import.meta.url)
  const names = readdirSync(dir).filter(n => n.endsWith('.json'))
  assert.ok(names.includes('zh.json') && names.includes('en.json'))
  for (const file of names) {
    assert.match(file, /^[a-z]{2}(-[A-Za-z]+)?\.json$/)
    const resource = './locale/' + file
    assert.equal(import.meta.resolve(pkg.name + resource.slice(1)), new URL(file, dir).href)
    assert.ok(pkg.files.includes(resource.slice(2)))
    assert.equal(JSON.parse(read(resource)).meta.title, 'Design-Go')
  }
})

test('insert a single native provider without overwriting other routes or user defaults', () => {
  assert.deepEqual(patch.match(/^-.*/gm), ['- insert:'])
  assert.deepEqual(patch.match(/^    - id:.*/gm), ['    - id: design-go-provider', '    - id: design-go-usage'])
  assert.match(patch, /name: '@deepseek-ai\/dsh-llm-pi-ai\/provider'/)
  assert.match(patch, /^      name: dsh-design-go$/m)
  assert.match(patch, /^        provider: design-go$/m)
  assert.match(patch, /^        apiKeyEnv: OPENDESIGN_API_KEY$/m)
  assert.match(patch, /^        api: openai-completions$/m)
  assert.match(patch, /^        baseURL: https:\/\/amr-link\.open-design\.ai\/v1$/m)
  assert.doesNotMatch(patch, /!!js|^ *(?:headers|apiKey|providers):|dsh-opendesign-go/im)
})

test('starter catalog has unique identifiers, explicit input types and coherent token budgets', () => {
  const rows = patch.split(/^          - id: /m).slice(1)
  const ids = rows.map(row => row.split(/\r?\n/)[0])
  assert.equal(ids.length, 10)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.includes('kimi-k3.2-flash') && ids.includes('deepseek-v4.1-flash'))
  for (const row of rows) {
    assert.match(row, /^            input: \[text(, image)?\]$/m)
    const context = Number(row.match(/contextWindow: (\d+)/)?.[1])
    const output = Number(row.match(/maxTokens: (\d+)/)?.[1])
    assert.ok(context > output && output > 0)
  }
})
