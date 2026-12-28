import test from 'node:test'
import assert from 'node:assert/strict'
import { createQuota } from './quota.js'

const id = 'ws_demo_001234'
const hidden = 'sk-amr-do-not-display'
const env = { LOCALAPPDATA: 'C:\\Local', OPENDESIGN_API_KEY: hidden, PATH: 'C:\\untrusted' }
const common = { env, home: 'C:\\test', platform: 'win32', isFile: () => true, workspace: () => id }
const row = (durationSeconds = 18000) => ({
  durationSeconds, usedCredits: '1234', limitCredits: '10000', remainingCredits: '8766',
  resetsAt: durationSeconds === 18000 ? '2030-01-01T05:00:00.000Z' : null,
})
const json = value => ({ stdout: JSON.stringify(value) })
const result = (windows = [row(604800), row()], workspaceId = id) => json({
  workspaceId, workspaceMemberId: hidden, balanceUsd: '10',
  codingPlan: { workspaceId, eligible: true, windows, detail: hidden },
})

test('自动读取当前工作区，按 5h、7d 排序，仅公开额度字段和工作区尾号', async () => {
  const calls = []
  const quota = createQuota({ ...common, workspace: () => '', now: () => 123456,
    run: async (file, args, options) => {
      calls.push({ file, args, options })
      return args[0] === 'team-projects' ? json({ workspaceId: id, projects: [hidden] }) : result()
    } })
  assert.equal(quota.peek().updatedAt, 0)
  const read = await quota.refresh()
  assert.deepEqual(read, {
    source: 'Vela', workspace: '…1234', updatedAt: 123456,
    windows: [5, 168].map(hours => ({ hours, used: '1234', limit: '10000', remaining: '8766',
      usedPct: 12.34, resetAt: hours === 5 ? Date.parse(row().resetsAt) : null })),
  })
  assert.deepEqual(calls.map(c => c.args), [['team-projects', 'list'],
    ['billing', 'preflight', '--workspace-id', id, '--format', 'json', '--model', 'kimi-k3.2-flash']])
  for (const { file, options } of calls) {
    assert.equal(file, 'C:\\Local\\Design-Go\\bin\\vela.exe')
    assert.equal(options.cwd, 'C:\\Local\\Design-Go\\bin')
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.ok(options.timeout > 0 && options.maxBuffer > 0)
    assert.ok(!JSON.stringify(options.env).includes(hidden))
  }
})

test('兼容仅有 funding-check 的客户端，周额度单独返回时不补 5 小时窗口', async () => {
  const calls = []
  const installed = 'C:\\Local\\Programs\\Open Design\\resources\\open-design\\bin\\vela.exe'
  const quota = createQuota({ ...common, isFile: file => file === installed,
    run: async (_, args) => {
      calls.push(args)
      if (args[1] === 'preflight') throw Error(hidden)
      return result([{ ...row(604800), usedCredits: '11500', remainingCredits: '0' }])
    } })
  const read = await quota.refresh()
  assert.deepEqual(calls[1], ['billing', 'funding-check', '--workspace-id', id, '--format', 'json'])
  assert.equal(read.windows.length, 1)
  assert.equal(read.windows[0].hours, 168)
  assert.equal(read.windows[0].usedPct, 100)
  assert.equal(read.windows[0].used, '11500')
})

test('仅接受可信安装目录或显式绝对路径和有效参数，不从 PATH、相对路径或命令脚本启动', async () => {
  const calls = []
  const run = async file => { calls.push(file); return result() }
  for (const config of [
    { isFile: file => file.includes('untrusted') },
    ...['vela.exe', '.\\vela.exe', 'C:\\Temp\\vela.cmd', '\\bin\\vela.exe'].map(path =>
      ({ env: { ...env, DESIGN_GO_VELA_PATH: path } })),
    { model: () => '--help' }, { model: () => 'abc && other' }, { model: () => hidden },
    { workspace: () => 'foo/../../bar' }, { workspace: () => hidden },
  ]) {
    const read = await createQuota({ ...common, ...config, run }).refresh()
    assert.ok(read.error)
    assert.deepEqual(read.windows, [])
    assert.ok(!JSON.stringify(read).includes(hidden))
  }
  const path = 'D:\\Programs\\Vela\\vela.exe'
  await createQuota({ ...common, run, env: { DESIGN_GO_VELA_PATH: path } }).refresh()
  assert.deepEqual(calls, [path])
})

test('拒绝工作区不符、格式异常和无效额度，报错不回显过程信息', async () => {
  for (const response of [
    result([], id), result([row()], 'other'), json({ workspaceId: id, codingPlan: { workspaceId: 'other', windows: [row()] } }),
    result([row(), row()]), result([{ ...row(), limitCredits: '0' }]),
    result([{ ...row(), remainingCredits: '-1' }]), result([{ ...row(), resetsAt: hidden }]),
    result([{ ...row(), usedCredits: hidden }]), { stdout: hidden }, null,
  ]) {
    const read = await createQuota({ ...common, run: async () => {
      if (!response) throw Error(hidden)
      return response
    } }).refresh()
    assert.ok(read.error)
    assert.deepEqual(read.windows, [])
    assert.ok(!JSON.stringify(read).includes(hidden))
  }
})

test('并发只执行一次，缓存 30 秒，手动刷新有 2 秒防抖，窗口到期立即重查，出错清空旧数', async () => {
  let calls = 0, time = Date.parse(row().resetsAt) - 33000
  const quota = createQuota({ ...common, now: () => time, run: async () => {
    calls++
    return calls > 3 ? result([]) : result()
  } })
  await Promise.all([quota.refresh(), quota.refresh(true), quota.refresh()])
  assert.equal(calls, 1)
  time += 29999
  await quota.refresh()
  assert.equal(calls, 1)
  time += 1
  await quota.refresh()
  await quota.refresh(true)
  assert.equal(calls, 2)
  time += 2000
  await quota.refresh(true)
  assert.equal(calls, 3)
  time += 1000
  assert.ok((await quota.refresh()).error)
  assert.equal(calls, 4)
  assert.deepEqual(quota.peek().windows, [])
})

test('工作区更换时取消过期查询，卸载后不再执行或显示旧额度', async () => {
  let workspace = id
  const pending = []
  const quota = createQuota({ ...common, workspace: () => workspace, run: (_, args, { signal }) =>
    new Promise(resolve => pending.push({ signal, finish: () => resolve(result([row()], args[3])) })) })
  const stale = quota.refresh()
  workspace = 'ws_demo_009999'
  const current = quota.refresh()
  assert.equal(pending[0].signal.aborted, true)
  pending[1].finish()
  assert.equal((await current).workspace, '…9999')
  pending[0].finish()
  await stale
  assert.equal(quota.peek().workspace, '…9999')
  workspace = id
  assert.deepEqual(quota.peek().windows, [])
  const last = quota.refresh()
  quota.dispose()
  assert.equal(pending[2].signal.aborted, true)
  pending[2].finish()
  assert.deepEqual((await last).windows, [])
  await quota.refresh()
  assert.equal(pending.length, 3)
})
