// Optional dsh-quota-statusbar adapter. Read only data already held in memory.
const id = 'design-go-local'
const bound = new WeakSet()

function asWindows(data, now) {
  if (!Array.isArray(data?.windows)) return []
  const windows = []
  for (const hours of [5, 168]) {
    const entry = data.windows.find(w => w?.hours === hours && Number.isFinite(w.usedPct)
      && w.usedPct >= 0 && w.usedPct <= 100 && Number.isFinite(w.resetAt) && w.resetAt > now)
    if (!entry) continue
    const weekly = hours === 168
    windows.push({
      id: weekly ? 'weekly' : 'fiveHour',
      shortLabel: weekly ? '7天' : '5小时', shortLabelEn: weekly ? '7d' : '5h',
      label: weekly ? '7 天额度' : '5 小时额度', labelEn: weekly ? '7 days' : '5 hours',
      usedPercent: entry.usedPct, remainingPercent: Number((100 - entry.usedPct).toFixed(6)),
      resetsAt: entry.resetAt,
    })
  }
  return windows
}

function createAdapter(usage, quota) {
  return {
    id, name: 'Design-Go', shortName: 'Design-Go', category: 'plan',
    description: '显示已获取的 OpenDesign 额度。没有有效额度时显示本机用量。',
    match: ({ providerId }) => providerId === 'design-go' ? 100 : 0,
    resolveSource: async () => ({ source: 'Design-Go', fingerprint: id }),
    async fetch(runtime) {
      const now = runtime?.now?.() ?? Date.now()
      let plan
      try { plan = quota?.peek?.() } catch { /* No cached quota yet. */ }
      const windows = asWindows(plan, now)
      const { total } = usage.snapshot()
      const calls = total.ok + total.failed + total.aborted + total.capped
      const tokens = calls && !total.reported ? '用量未报告' : `${total.total} token`
      const local = `${tokens} / ${calls} 次`
      const common = {
        adapterId: id, adapterName: 'Design-Go', tier: 'plugin', windows, balance: null,
        facts: [{ label: '本机本次运行', labelEn: 'Local run', value: local }],
      }
      if (windows.length) {
        const period = plan.subscription
        if (Number.isFinite(period?.endAt)) {
          common.facts.push({
            label: 'Vela 账号本期截止（本地时间）', labelEn: 'Vela account period ends (local time)',
            value: new Date(period.endAt).toLocaleString('zh-CN', { hour12: false }),
          })
        }
        return {
          ...common, status: 'ok', kind: 'plan', shortName: 'Design-Go', source: 'OpenDesign',
          fetchedAt: Number.isFinite(plan.updatedAt) ? plan.updatedAt : now,
          coverage: 'OpenDesign 套餐额度', note: '显示最近一次获取的额度。可在 Design-Go 面板刷新。',
        }
      }
      const today = usage.today?.()
      return {
        ...common, status: 'telemetry', kind: 'telemetry', shortName: `本机本次 ${local}`,
        source: 'Design-Go 本机统计', fetchedAt: now, coverage: '本次运行或上次清空以来的全部会话',
        note: '仅统计本机调用和已报告的 token，不代表可用额度。今日统计从本次运行或清空后开始计算。',
        telemetry: {
          protocol: 'openai-completions', protocolLabel: 'OpenAI Chat Completions',
          totalTokens: total.total, totalRequests: calls,
          todayTokens: today?.tokens ?? 0, todayRequests: today?.requests ?? 0,
        },
      }
    },
  }
}

export function attachStatus(ctx, usage, quota) {
  if (!ctx.inject || bound.has(ctx)) return
  bound.add(ctx)
  ctx.inject(['quotaStatusbar'], scope => {
    const register = () => {
      try {
        const dispose = scope.quotaStatusbar?.registerAdapter?.(createAdapter(usage, quota))
        if (typeof dispose === 'function') return dispose
      } catch { /* Unsupported status bar. The provider still works independently. */ }
      return () => {}
    }
    if (scope.effect) scope.effect(register, 'Design-Go quota adapter')
    else return register()
  })
}
