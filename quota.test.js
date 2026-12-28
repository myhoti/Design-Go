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

// A fully synthetic Vela account. The wallet expiry and rolling resets are
// deliberately unrelated to the monthly subscription's start and end.
const demoMember = 'member_fixture_101'
const otherTeam = 'ws_fixture_8765'
const periodStart = '2035-04-02T10:15:00+08:00'
const periodEnd = '2035-05-02T02:15:00.123Z'
const at = Date.parse('2035-04-16T12:00:00Z')
function subscriptionFixture() {
  const state = {
    now: at, pin: '', current: id, member: demoMember, tier: 'go', calls: [],
    summary: {
      membershipTier: 'go', billingInterval: 'monthly',
      subscriptionCurrentPeriodStart: periodStart, subscriptionCurrentPeriodEnd: periodEnd,
      subscriptionCancelAtPeriodEnd: false, subscriptionEntitlementStatus: 'active',
      expiresAt: '2042-01-01T00:00:00Z', balanceUsd: '9876.54', subscriptionId: hidden,
      invoice: { customerName: hidden }, email: 'private@example.invalid',
    },
  }
  const quota = createQuota({ ...common, workspace: () => state.pin, now: () => state.now,
    run: async (_, args, options) => {
      state.calls.push({ args, options })
      if (args[0] === 'team-projects') return json({ workspaceId: state.current, projects: [hidden] })
      if (args[1] === 'summary') {
        const data = { workspaceId: state.current, workspaceMemberId: state.member, ...state.summary }
        return state.onSummary ? state.onSummary(data, options.signal) : json(data)
      }
      if (args[1] === 'preflight' && state.oldCli) throw Error(hidden)
      const workspaceId = args[3]
      return json({
        workspaceId, workspaceMemberId: state.member, balanceUsd: '9876.54',
        codingPlan: { workspaceId, tier: state.tier, eligible: true, details: hidden,
          windows: [row(604800), { ...row(), resetsAt: '2035-04-16T17:00:00Z' }] },
      })
    } })
  const calls = action => state.calls.filter(c => c.args[1] === action)
  return { quota, state, calls }
}

test('Go 订阅解析带时区的起止时间，仅返回订阅白名单字段和工作区尾号', async () => {
  const { quota, state, calls } = subscriptionFixture()
  const plan = await quota.refresh()
  assert.deepEqual(state.calls.map(c => c.args[1]), ['list', 'preflight', 'summary'])
  assert.deepEqual(calls('summary')[0].args, ['billing', 'summary', '--format', 'json'])
  assert.equal(calls('summary')[0].options.timeout, 6000)
  assert.deepEqual(plan.subscription, {
    tier: 'Go', interval: 'monthly', active: true, cancelAtPeriodEnd: false,
    startAt: Date.parse('2035-04-02T02:15:00Z'), endAt: Date.parse(periodEnd),
  })
  assert.equal(plan.workspace, '…1234')
  assert.deepEqual(plan.windows.map(w => w.hours), [5, 168])
  assert.equal(plan.windows[0].resetAt, Date.parse('2035-04-16T17:00:00Z'))
  for (const field of [id, demoMember, hidden, '9876.54', 'private@example.invalid', '2042-01-01'])
    assert.equal(JSON.stringify(quota.peek()).includes(field), false)
})

test('期末取消不等于立即失效，Go Plus 年付、未知状态和可选字段分别处理', async () => {
  const { quota, state } = subscriptionFixture()
  state.tier = 'go_plus'
  Object.assign(state.summary, {
    membershipTier: 'go-plus', billingInterval: 'yearly', subscriptionCancelAtPeriodEnd: true,
    subscriptionCurrentPeriodStart: undefined, workspaceId: undefined, workspaceMemberId: undefined,
  })
  assert.deepEqual((await quota.refresh()).subscription, {
    tier: 'Go Plus', interval: 'yearly', active: true, cancelAtPeriodEnd: true,
    startAt: null, endAt: Date.parse(periodEnd),
  })
  for (const status of ['inactive', 'expired', 'revoked', 'unrecognized']) {
    state.now += 3000
    Object.assign(state.summary, { billingInterval: hidden, subscriptionCancelAtPeriodEnd: 'true',
      subscriptionEntitlementStatus: status })
    const { subscription } = await quota.refresh(true)
    assert.equal(subscription.active, status === 'unrecognized' ? null : false)
    assert.equal(subscription.cancelAtPeriodEnd, null)
    assert.equal(subscription.interval, null)
  }
})

test('固定工作区必须匹配 Vela 当前工作区，其他工作区、成员或套餐的订阅不得混入', async () => {
  for (const patch of [
    { workspaceId: otherTeam }, { workspaceMemberId: 'member_fixture_202' },
    { membershipTier: 'go_plus' }, { membershipTier: undefined },
  ]) {
    const { quota, state } = subscriptionFixture()
    state.pin = id
    Object.assign(state.summary, patch)
    const plan = await quota.refresh()
    assert.equal(plan.subscription, null)
    assert.equal(plan.windows.length, 2)
    assert.equal(plan.error, undefined)
  }
  const { quota, state, calls } = subscriptionFixture()
  state.pin = otherTeam
  const plan = await quota.refresh()
  assert.equal(plan.workspace, '…8765')
  assert.equal(plan.subscription, null)
  assert.equal(calls('summary').length, 0)
  state.current = otherTeam
  state.now += 30000
  assert.equal((await quota.refresh()).subscription.tier, 'Go')
  assert.equal(calls('summary').length, 1)
})

test('错误或缺失的订阅时间不影响额度，也不能借用钱包到期时间和额度重置时间', async () => {
  for (const patch of [
    { subscriptionCurrentPeriodEnd: undefined }, { subscriptionCurrentPeriodEnd: 123456789 },
    { subscriptionCurrentPeriodEnd: '2035-05-02' }, { subscriptionCurrentPeriodEnd: '2035-05-02T02:15:00' },
    { subscriptionCurrentPeriodEnd: '2035-02-30T00:00:00Z' }, { subscriptionCurrentPeriodEnd: hidden },
    { subscriptionCurrentPeriodStart: 'not-a-date' }, { subscriptionCurrentPeriodStart: periodEnd },
    { subscriptionCurrentPeriodStart: '2035-05-03T00:00:00Z' },
  ]) {
    const { state, quota } = subscriptionFixture()
    Object.assign(state.summary, patch)
    const plan = await quota.refresh()
    assert.equal(plan.subscription, null)
    assert.equal(plan.error, undefined)
    assert.deepEqual(plan.windows.map(w => w.usedPct), [12.34, 12.34])
    assert.equal(JSON.stringify(plan).includes(hidden), false)
  }
})

test('旧版客户端无 summary 或 summary 输出异常时保留 funding-check 额度，非 Go 不查期限', async () => {
  for (const response of [() => { throw Error(hidden) }, () => ({ stdout: hidden }), () => json(null)]) {
    const { quota, state } = subscriptionFixture()
    state.oldCli = true
    state.onSummary = response
    const plan = await quota.refresh()
    assert.deepEqual(state.calls.map(c => c.args[1]), ['list', 'preflight', 'funding-check', 'summary'])
    assert.equal(plan.subscription, null)
    assert.equal(plan.error, undefined)
    assert.equal(plan.windows.length, 2)
    assert.equal(JSON.stringify(plan).includes(hidden), false)
  }
  const { quota, state, calls } = subscriptionFixture()
  state.tier = 'other'
  assert.equal((await quota.refresh()).subscription, undefined)
  assert.equal(calls('summary').length, 0)
})

test('额度与期限分别缓存，五分钟到期、手动强制、并发合并及失败后清除旧期限', async () => {
  const { quota, state, calls } = subscriptionFixture()
  await Promise.all([quota.refresh(), quota.refresh(), quota.refresh(true)])
  assert.equal(calls('summary').length, 1)
  state.summary.subscriptionCancelAtPeriodEnd = true
  for (let i = 1; i < 10; i++) {
    state.now = at + i * 30000
    assert.equal((await quota.refresh()).subscription.cancelAtPeriodEnd, false)
  }
  assert.equal(calls('preflight').length, 10)
  assert.equal(calls('summary').length, 1)
  state.now = at + 300000
  assert.equal((await quota.refresh()).subscription.cancelAtPeriodEnd, true)
  assert.equal(calls('summary').length, 2)
  state.summary.subscriptionCancelAtPeriodEnd = false
  state.now += 2100
  assert.equal((await quota.refresh(true, false)).subscription.cancelAtPeriodEnd, true)
  assert.equal(calls('summary').length, 2)
  state.now += 2100
  assert.equal((await quota.refresh(true)).subscription.cancelAtPeriodEnd, false)
  assert.equal(calls('summary').length, 3)
  state.now += 2100
  state.onSummary = () => { throw Error(hidden) }
  const fallback = await quota.refresh(true)
  assert.equal(fallback.subscription, null)
  assert.equal(fallback.windows.length, 2)
  state.now += 30000
  state.onSummary = undefined
  assert.equal((await quota.refresh()).subscription.active, true)
  assert.equal(calls('summary').length, 5)
})

test('手动刷新能升级进行中的额度查询，也能刷新刚刚复用过的旧订阅', async () => {
  const { quota, state, calls } = subscriptionFixture()
  await quota.refresh()
  state.now += 30000
  state.summary.subscriptionCancelAtPeriodEnd = true
  const [, changed] = await Promise.all([quota.refresh(), quota.refresh(true)])
  assert.equal(changed.subscription.cancelAtPeriodEnd, true)
  assert.equal(calls('preflight').length, 2)
  assert.equal(calls('summary').length, 2)
  state.now += 30000
  state.summary.subscriptionCancelAtPeriodEnd = false
  assert.equal((await quota.refresh()).subscription.cancelAtPeriodEnd, true)
  assert.equal((await quota.refresh(true)).subscription.cancelAtPeriodEnd, false)
  await quota.refresh(true)
  assert.equal(calls('summary').length, 3)
})

test('到达订阅期末立即更新，已过期的同一期限不触发连续重复查询', async () => {
  const { quota, state, calls } = subscriptionFixture()
  state.now = Date.parse(periodEnd) - 1000
  assert.equal((await quota.refresh()).subscription.active, true)
  state.summary.subscriptionEntitlementStatus = 'expired'
  state.now += 999
  assert.equal((await quota.refresh()).subscription.active, true)
  state.now++
  assert.equal((await quota.refresh()).subscription.active, false)
  assert.equal(calls('summary').length, 2)
  state.now += 30000
  assert.equal((await quota.refresh()).subscription.active, false)
  assert.equal(calls('summary').length, 2)
})

test('自动工作区、成员或套餐变化时强制更新期限，不复用原账号的五分钟缓存', async () => {
  const { quota, state, calls } = subscriptionFixture()
  await quota.refresh()
  state.now += 30000
  state.current = otherTeam
  state.summary.subscriptionCancelAtPeriodEnd = true
  const switched = await quota.refresh()
  assert.equal(switched.workspace, '…8765')
  assert.equal(switched.subscription.cancelAtPeriodEnd, true)
  state.now += 30000
  state.member = 'member_fixture_303'
  state.summary.subscriptionCancelAtPeriodEnd = false
  assert.equal((await quota.refresh()).subscription.cancelAtPeriodEnd, false)
  state.now += 30000
  state.tier = state.summary.membershipTier = 'go_plus'
  assert.equal((await quota.refresh()).subscription.tier, 'Go Plus')
  assert.equal(calls('summary').length, 4)
})

test('更换固定工作区或卸载时取消未完成的订阅查询，迟到的旧结果不污染新缓存', async () => {
  const { quota, state, calls } = subscriptionFixture()
  state.pin = id
  async function start() {
    const ready = Promise.withResolvers()
    state.onSummary = (data, signal) => new Promise(resolve => {
      ready.resolve({ signal, finish: () => resolve(json(data)) })
    })
    const response = quota.refresh()
    return { response, ...await ready.promise }
  }
  const old = await start()
  state.pin = state.current = otherTeam
  state.summary.subscriptionCancelAtPeriodEnd = true
  const current = await start()
  assert.equal(old.signal.aborted, true)
  assert.equal(current.signal.aborted, false)
  current.finish()
  assert.equal((await current.response).subscription.cancelAtPeriodEnd, true)
  old.finish()
  await old.response
  assert.equal(quota.peek().workspace, '…8765')
  state.now += 30000
  state.onSummary = undefined
  assert.equal((await quota.refresh()).subscription.cancelAtPeriodEnd, true)
  assert.equal(calls('summary').length, 2)
  state.pin = state.current = id
  const last = await start()
  quota.dispose()
  assert.equal(last.signal.aborted, true)
  last.finish()
  assert.equal((await last.response).subscription, undefined)
  assert.equal(quota.peek().windows.length, 0)
})
