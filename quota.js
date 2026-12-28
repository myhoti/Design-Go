import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const noVela = '未找到 Vela。请安装 OpenDesign 或用 DESIGN_GO_VELA_PATH 指定官方程序的绝对路径。'
const noWorkspace = '无法确认工作区。请先登录 OpenDesign，或填写当前账号的工作区 ID。'
const unavailable = '暂时无法获取额度。请检查 Vela 登录状态、工作区和网络后刷新。'
const closed = '额度查询已停止。'
const empty = (updatedAt = 0, error) => ({ updatedAt, source: 'Vela', windows: [], ...(error && { error }) })
const validWorkspace = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)
  && !/^(sk-|vela_ctrl_)/i.test(id)
const validModel = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127})?$/.test(id)
  && !/^(sk-|vela_ctrl_)/i.test(id)

// Resolve only a deliberate absolute override or known installation directories.
// Never search the shell, the project directory or its PATH entries.
function locate(platform, env, home, isFile) {
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const absolute = p => windows ? /^[a-z]:[\\/]/i.test(p) : path.isAbsolute(p)
  const override = env.DESIGN_GO_VELA_PATH?.trim()
  if (override) {
    if (!absolute(override) || (windows && !/\.exe$/i.test(override))) return
    return isFile(override) ? override : undefined
  }
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const dirs = windows ? [
    path.join(local, 'Design-Go', 'bin'),
    ...[path.join(local, 'Programs'), env.ProgramFiles].filter(Boolean).flatMap(root =>
      ['Open Design', 'OpenDesign'].map(app => path.join(root, app, 'resources', 'open-design', 'bin'))),
  ] : platform === 'darwin' ? [
    '/Applications/Open Design.app/Contents/Resources/open-design/bin',
    path.join(home, 'Applications/Open Design.app/Contents/Resources/open-design/bin'),
  ] : [path.join(home, '.local/share/open-design/bin'), '/opt/Open Design/resources/open-design/bin']
  return dirs.filter(absolute).map(dir => path.join(dir, windows ? 'vela.exe' : 'vela')).find(isFile)
}

// Vela owns its signed-in session. No inference keys or project-specific config
// are forwarded and no raw Vela output is published.
function childEnvironment(env) {
  const names = ['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA',
    'SystemRoot', 'WINDIR', 'TMP', 'TEMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'LANG',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']
  return Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name]]))
}

function readWindows(response, id) {
  const plan = response?.codingPlan
  if (!Array.isArray(plan?.windows) || plan.eligible === false
    || (response.workspaceId ?? plan.workspaceId) !== id
    || (plan.workspaceId != null && plan.workspaceId !== id)) return []
  const windows = []
  for (const row of plan.windows) {
    if (![18000, 604800].includes(row?.durationSeconds)) continue
    const hours = row.durationSeconds / 3600
    const { usedCredits: used, limitCredits: limit, remainingCredits: remaining } = row
    const resetAt = row.resetsAt == null ? null : Date.parse(row.resetsAt)
    if (windows.some(w => w.hours === hours)
      || ![used, limit, remaining].every(v => typeof v === 'string' && /^\d{1,40}(?:\.\d{1,18})?$/.test(v))
      || Number(limit) <= 0 || Number(remaining) > Number(limit)
      || (resetAt !== null && (typeof row.resetsAt !== 'string' || !Number.isFinite(resetAt)))) return []
    const usedPct = Math.min(100, Math.round(Number(used) / Number(limit) * 10000) / 100)
    windows.push({ hours, usedPct, resetAt, used, limit, remaining })
  }
  return windows.sort((a, b) => a.hours - b.hours)
}

// These are billing periods for the signed-in Vela account. Never substitute
// a rolling allowance reset or the separate wallet's expiresAt.
function goTier(tier) {
  if (tier === 'go') return 'Go'
  if (tier === 'go_plus' || tier === 'go-plus') return 'Go Plus'
}

function instant(value) {
  if (typeof value !== 'string') return
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!match) return
  const day = Date.parse(match[1]), timestamp = Date.parse(value)
  if (Number.isFinite(timestamp) && Number.isFinite(day)
    && new Date(day).toISOString().slice(0, 10) === match[1]) return timestamp
}

function readSubscription(data, tier, id, member) {
  if (!tier || goTier(data?.membershipTier) !== tier
    || (data.workspaceId != null && data.workspaceId !== id)
    || (data.workspaceMemberId != null && data.workspaceMemberId !== member)) return
  const startAt = instant(data.subscriptionCurrentPeriodStart)
  const endAt = instant(data.subscriptionCurrentPeriodEnd)
  if (!endAt || (data.subscriptionCurrentPeriodStart != null && (!startAt || startAt >= endAt))) return
  const interval = ['yearly', 'monthly'].includes(data.billingInterval) ? data.billingInterval : null
  const cancelAtPeriodEnd = typeof data.subscriptionCancelAtPeriodEnd === 'boolean'
    ? data.subscriptionCancelAtPeriodEnd : null
  const entitlement = data.subscriptionEntitlementStatus
  const active = entitlement === 'active' ? true : ['inactive', 'expired', 'revoked'].includes(entitlement) ? false : null
  return { tier, interval, startAt: startAt ?? null, endAt, cancelAtPeriodEnd, active }
}

export function createQuota({
  workspace = () => '', model = () => 'kimi-k3.2-flash',
  run = execute, now = Date.now, env = process.env, platform = process.platform,
  home = homedir(), isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile(),
} = {}) {
  let snapshot = empty(), active, scope, periodCache, disposed = false

  async function read(id, modelId, signal, request) {
    const fail = message => empty(now(), message)
    if (id && !validWorkspace(id)) return fail('工作区 ID 格式无效。')
    if (!validModel(modelId)) return fail('模型 ID 格式无效。')
    const binary = locate(platform, env, home, isFile)
    if (!binary) return fail(noVela)
    const invoke = async (...args) => {
      signal.throwIfAborted()
      const { stdout } = await run(binary, args, {
        shell: false, windowsHide: true, timeout: args[1] === 'summary' ? 6000 : 15000,
        maxBuffer: 2 * 1024 * 1024, signal,
        cwd: (platform === 'win32' ? win32 : posix).dirname(binary), env: childEnvironment(env),
      })
      return JSON.parse(stdout)
    }
    const pinned = !!id
    if (!id) {
      try { id = (await invoke('team-projects', 'list'))?.workspaceId }
      catch { return fail(noWorkspace) }
      if (!validWorkspace(id)) return fail(noWorkspace)
    }
    const args = ['--workspace-id', id, '--format', 'json']
    let result
    try {
      result = await invoke('billing', 'preflight', ...args, '--model', modelId)
      if (result?.modelId != null && result.modelId !== modelId) return fail(unavailable)
    } catch (error) {
      if (error?.killed || signal.aborted) return fail(unavailable)
      // Some releases implement only funding-check, without a model selector.
      result = await invoke('billing', 'funding-check', ...args)
    }
    const windows = readWindows(result, id)
    if (!windows.length) return fail('未取得有效的 5 小时或 7 天额度，请核对工作区与订阅。')
    const tier = goTier(result.codingPlan.tier)
    const plan = { windows, source: 'Vela', ...(id.length >= 8 && { workspace: '…' + id.slice(-4) }) }
    if (tier) {
      const member = result.workspaceMemberId
      const key = JSON.stringify([id, member, tier])
      const age = periodCache ? now() - periodCache.at : Infinity
      const crossedEnd = periodCache && periodCache.value.endAt > periodCache.at && periodCache.value.endAt <= now()
      if (request.forcePeriod || key !== periodCache?.key || age < 0 || age >= 300000 || crossedEnd) {
        let value
        try {
          // billing summary has no workspace selector. Reject a pinned team
          // workspace unless the current Vela workspace matches it.
          if (!pinned || (await invoke('team-projects', 'list'))?.workspaceId === id) {
            const summary = await invoke('billing', 'summary', '--format', 'json')
            value = readSubscription(summary, tier, id, member)
          }
        } catch { /* Older Vela versions and summary failures must not hide usable windows. */ }
        signal.throwIfAborted()
        periodCache = value ? { key, at: now(), value } : undefined
      }
      plan.subscription = periodCache?.value ?? null
    } else periodCache = undefined
    return { ...plan, updatedAt: now() }
  }

  function selection() {
    try { return [workspace().trim(), model().trim()] }
    catch { return ['', ''] }
  }
  function peek() {
    if (disposed) return empty(0, closed)
    return scope === JSON.stringify(selection()) ? snapshot : empty()
  }
  async function refresh(force = false, forcePeriod = force) {
    if (disposed) return empty(0, closed)
    const pair = selection()
    const key = JSON.stringify(pair)
    if (active?.key === key) {
      if (forcePeriod) active.request.forcePeriod = true
      return active.promise
    }
    if (scope !== key) {
      active?.controller.abort()
      scope = key
      periodCache = undefined
      snapshot = empty()
    }
    const time = now()
    const end = snapshot.subscription?.endAt
    const reset = snapshot.windows.some(w => w.resetAt > snapshot.updatedAt && w.resetAt <= time)
      || (end > snapshot.updatedAt && end <= time)
    const age = time - snapshot.updatedAt
    const stalePeriod = forcePeriod && periodCache && time - periodCache.at >= 2000
    if (snapshot.updatedAt && age >= 0 && age < (force ? 2000 : 30000) && !reset && !stalePeriod) return snapshot

    const controller = new AbortController()
    const request = { forcePeriod }
    const promise = read(...pair, controller.signal, request)
      .catch(() => empty(now(), unavailable))
      .then(value => {
        if (active?.controller === controller) {
          active = undefined
          if (value.error) periodCache = undefined
          if (!disposed && key === JSON.stringify(selection())) snapshot = value
        }
        return peek()
      })
    active = { key, controller, promise, request }
    return promise
  }
  function dispose() {
    disposed = true
    active?.controller.abort()
    active = undefined
    periodCache = undefined
    snapshot = empty()
  }
  return { peek, refresh, dispose }
}
