// DSH loads this browser module with its own React instance. No network libraries.
window.__ModuleLoader__.load({
  id: 'dsh-design-go',
  factory(require) {
    const React = require('react')
    const { createElement: h, useEffect, useState, useRef, useSyncExternalStore } = React
    const provider = 'design-go', ns = 'design-go-provider', defaultNs = 'agent-default-model'
    const keyRef = 'OPENDESIGN_API_KEY', url = 'https://amr-link.open-design.ai/v1'
    const number = value => Number(value).toLocaleString('zh-CN')
    const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '待首次使用'
    const count = row => row.ok + row.aborted + row.failed + row.capped
    const op = (field, value) => ({ op: 'set', path: [field], value })
    const idOK = id => typeof id === 'string' && /^[\w][\w./:-]{0,127}$/.test(id)
      && !/^(sk-|vela_ctrl_)/i.test(id)
    const safe = message => Object.assign(new Error(message), { display: message })
    const unwrap = (reply, hint) => {
      if (reply?.ok === true) return reply.value
      if (reply?.error?.code === 'settings/conflict') throw safe('配置已在其他窗口更新，请重新载入后再修改。')
      throw safe(hint)
    }

    // Only change our route through the native settings transport. Retain the
    // revisions captured when editing began, even if another tab writes meanwhile.
    function controller(remote) {
      async function load() {
        const [doc, keys, entries] = await Promise.all([
          remote.settings.describe(), remote.credentials.describe([keyRef]), remote.llm.listConfigurableProviders(),
        ])
        const settings = unwrap(doc, '无法加载模型配置。')
        const find = name => settings.namespaces.find(row => row.ns === name)
        const route = find(ns), defaults = find(defaultNs)
        const owner = unwrap(entries, '无法确认模型提供方。').find(e => e.provider === provider)
        if (!route || owner?.settingsNs !== ns || owner?.settingsPath?.length !== 0)
          throw safe('原生模型路由尚未加载，请检查 Design-Go 是否启用，或重启 Harness。')
        if (route.value.baseURL?.replace(/\/$/, '') !== url || route.value.api !== 'openai-completions'
          || route.value.apiKeyEnv !== keyRef)
          throw safe('提供方地址、协议或密钥引用已改动。请在「设置 → 模型」核对官方 OpenDesign 配置。')
        const key = unwrap(keys, '无法确认凭据状态。')[keyRef]
        return {
          writable: settings.writable, revision: route.revision,
          defaults: defaults?.value, defaultRevision: defaults?.revision,
          configured: !!key?.configured, canSet: key?.writable === true,
          models: route.value.models ?? [], base: route.base?.models ?? [],
          timeout: route.value.streamIdleTimeoutMs ?? 120000,
          retries: route.value.retryPolicy?.maxRetries ?? 2,
        }
      }
      async function discover(key) {
        const req = { provider, api: 'openai-completions', baseURL: url }
        if (key) req.apiKey = key
        const answer = await remote.llm.discoverModels('llm-pi-ai', req)
        const models = unwrap(answer, '目录查询失败。请确认密钥、网络和工作区权限。')
        const valid = models.filter(m => idOK(m.id))
        if (!valid.length) throw safe('API 未返回可用模型。')
        return valid
      }
      async function saveKey(key) {
        if (!/^[!-~]+$/.test(key)) throw safe('请只填写密钥本身，去掉空格和前缀。')
        const latest = await load()
        if (!latest.canSet) throw safe('当前宿主不允许保存凭据。')
        await discover(key)
        unwrap(await remote.credentials.set(keyRef, key), '验证成功，但宿主未能保存密钥。')
      }
      async function saveRoute(data, models, timeout, retries) {
        if (!models.length || models.some(m => !idOK(m.id)) || new Set(models.map(m => m.id)).size !== models.length)
          throw safe('请至少启用一个模型，并检查 ID 是否重复或含有不支持的字符。')
        const active = (await load()).defaults
        if (active?.provider === provider && !models.some(m => m.id === active.model))
          throw safe('请先把其他已启用的模型设为默认，再移除当前默认模型。')
        if (!Number.isInteger(timeout) || timeout < 10 || timeout > 900 || !Number.isInteger(retries) || retries < 0 || retries > 5)
          throw safe('空闲超时须为 10–900 秒，重试次数须为 0–5 的整数。')
        for (const m of models) {
          if (!Number.isSafeInteger(m.contextWindow) || !Number.isSafeInteger(m.maxTokens)
            || m.contextWindow > 10000000 || m.maxTokens < 1 || m.contextWindow <= m.maxTokens)
            throw safe('请检查 ' + m.id + ' 的上下文和最大输出，前者须大于后者，均须为正整数。')
        }
        const ops = [op('models', models), op('streamIdleTimeoutMs', timeout * 1000),
          { op: 'set', path: ['retryPolicy', 'maxRetries'], value: retries }]
        unwrap(await remote.settings.mutate(ns, ops, data.revision), '未能保存。请检查参数或重新载入。')
      }
      async function select(data, model, effort) {
        if (!data.configured || !data.models.some(m => m.id === model))
          throw safe('请先保存密钥和所选模型。')
        const ops = [op('provider', provider), op('model', model), effort
          ? op('reasoningEffort', effort) : { op: 'unset', path: ['reasoningEffort'] }]
        unwrap(await remote.settings.mutate(defaultNs, ops, data.defaultRevision), '未能更新默认模型。请在新会话中选择。')
      }
      return { load, discover, saveKey, saveRoute, select }
    }

    const css = `
.dg2{--edge:color-mix(in srgb,currentColor 14%,transparent);--ink:inherit;--muted:color-mix(in srgb,currentColor 67%,transparent);--accent:light-dark(#00766a,#54ddc4);--subtle:color-mix(in srgb,currentColor 3%,transparent);color:inherit;max-width:920px;min-width:0;margin:0 auto;padding:8px 2px 28px;font:14px/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums;container-type:inline-size}
.dg2 *{box-sizing:border-box}.dg2 h2,.dg2 h3,.dg2 p{margin:0;color:inherit}
.dg2 h2{font-size:21px;letter-spacing:-.6px}.dg2 h3{font-size:15px;font-weight:650}
.dg2 .row,.dg2 .between{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.dg2 .between{justify-content:space-between}
.dg2 .grow{flex:1;min-width:130px}.dg2 .card{margin-top:14px;padding:16px;border:1px solid var(--edge);border-radius:14px}
.dg2 .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.dg2 .sub{font-size:12px;color:var(--muted);overflow-wrap:anywhere}.dg2 .space{margin-top:12px}
.dg2 .tag{font-size:12px;color:var(--accent);padding:3px 9px;background:color-mix(in srgb,var(--accent) 9%,transparent);border-radius:9px}
.dg2 button,.dg2 select,.dg2 input:not([type=checkbox]){color:inherit;font:inherit;font-size:13px;padding:8px 11px;background:transparent;border:1px solid var(--edge);border-radius:9px;min-width:0;max-width:100%;min-height:35px}
.dg2 select,.dg2 input:not([type=checkbox]){width:100%;background:var(--subtle)}
.dg2 option{color:CanvasText;background:Canvas}.dg2 button{cursor:pointer;white-space:nowrap}
.dg2 button:hover:not(:disabled){border-color:var(--accent);background:var(--subtle)}.dg2 button.primary,.dg2 button.primary:hover:not(:disabled){background:#07796e;color:white;border-color:transparent}
.dg2 button:disabled{cursor:default;opacity:.45}.dg2 :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dg2 label{display:block;min-width:0}.dg2 input[type=checkbox]{accent-color:#078578;width:15px;height:15px;margin:0}
.dg2 .value{font-size:26px;font-weight:650;letter-spacing:-.8px;margin-top:5px}
.dg2 .period{padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--accent) 6%,transparent);border:1px solid color-mix(in srgb,var(--accent) 14%,transparent)}
.dg2 .period .dates{margin-top:6px;display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 14px;font-size:13px}
.dg2 .period .dates span{white-space:nowrap}
.dg2 .period .sub{margin-top:4px}
.dg2 .period strong{font-size:15px}.dg2 .period .due{font-weight:600;color:var(--accent)}
.dg2 .period .soon{color:light-dark(#994209,#ffba80)}
.dg2 .bar{height:7px;margin:6px 0 8px;border-radius:8px;background:var(--edge);overflow:hidden}
.dg2 .bar>div{height:100%;border-radius:8px;transition:width .25s}
.dg2 .notice{padding:9px 12px;border-radius:8px;font-size:13px;background:color-mix(in srgb,var(--accent) 9%,transparent);color:var(--accent);margin:10px 0}
.dg2 .warn{background:color-mix(in srgb,#d78220 10%,transparent);color:light-dark(#945311,#ffbc73)}
.dg2 .catalog{max-height:285px;overflow:auto;border-block:1px solid var(--edge);margin:12px 0}
.dg2 .catalog label{display:flex;align-items:center;gap:10px;padding:8px 4px;cursor:pointer}
.dg2 .catalog label:hover{background:var(--subtle)}.dg2 .catalog span{overflow-wrap:anywhere}
.dg2 .stat{background:var(--subtle);padding:12px;border-radius:10px}.dg2 .stat strong{font-size:18px;display:block}
.dg2 details>summary{cursor:pointer;font-weight:600}.dg2 .statgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.dg2 .label{font-size:12px;margin-bottom:4px;opacity:.8}.dg2 button.link{border:0;color:var(--accent);padding:5px 8px}
.dg2 .check-summary{display:flex;align-items:center;gap:13px;font-size:13px;font-weight:600;flex-wrap:wrap}
.dg2 .checks{margin:8px 0 0;border-block:1px solid var(--edge);max-height:380px;overflow:auto}
.dg2 .check-row{display:grid;grid-template-columns:minmax(0,1.8fr) repeat(2,minmax(0,1fr)) 46px;gap:8px;align-items:center;padding:7px 4px;font-size:13px}
.dg2 .check-row+.check-row{border-top:1px solid var(--edge)}
.dg2 .check-head{color:var(--muted);font-size:12px;background:var(--subtle)}
.dg2 .check-head>:last-child{text-align:center}.dg2 .check-id{overflow-wrap:anywhere;font-weight:500}
.dg2 .checks small{display:block;color:var(--muted);font-size:11px;font-weight:400}
.dg2 .check-cell{font-weight:550;overflow-wrap:anywhere}
.dg2 .health .good,.dg2 .health .active{color:var(--accent)}
.dg2 .health .quiet{color:var(--muted);font-weight:400}
.dg2 .health .bad{color:light-dark(#ac460f,#ffb379)}
.dg2 .health .check-row button{padding:4px 0}
@container(max-width:440px){.dg2 .check-row{font-size:12px;gap:5px;grid-template-columns:minmax(0,1.45fr) repeat(2,minmax(0,1fr)) 30px}.dg2 .health button{font-size:12px}.dg2 .health .row{gap:6px}}
@container(max-width:530px){.dg2 .grid{grid-template-columns:1fr}.dg2 .statgrid{grid-template-columns:repeat(2,minmax(0,1fr))}.dg2 .card{padding:12px}}
`
    const div = (cls, ...children) => h('div', { className: cls }, ...children)
    const note = text => div('sub', text)
    const btn = (text, onClick, disabled, className = '') =>
      h('button', { type: 'button', onClick, disabled, className }, text)
    const field = (label, control) => h('label', { className: 'grow' }, div('label', label), control)
    const input = (value, set, options) => h('input', { value, onChange: e => set(e.target.value), ...options })
    const dropdown = (value, values, set, attrs) => h('select', {
      value, onChange: e => set(e.target.value), ...attrs,
    }, values.map(([id, name]) => h('option', { value: id, key: id }, name)))
    const setNumber = (n, set, max, min = 1) => input(n, v => set(Number(v)), { type: 'number', min, max, step: 1 })

    // Each visible client requests a snapshot. The host coalesces concurrent
    // calls and polls Vela at most once per 30 s unless explicitly refreshed.
    function useMeter(active) {
      const [meter, update] = useState(null), [busy, setBusy] = useState(false)
      const [now, tick] = useState(Date.now), [attempt, retry] = useState(0)
      useEffect(() => {
        if (!active) return
        let alive = true, timer, inFlight = false, lastReset = 0
        const signal = new AbortController()
        async function read(force = false) {
          if (inFlight || !alive) return
          clearTimeout(timer)
          if (document.hidden && !force) { timer = setTimeout(read, 5000); return }
          inFlight = true
          if (force) setBusy(true)
          let delay = 5000
          try {
            const response = await fetch('/design-go/usage' + (force ? '?refresh=1' : ''), {
              cache: 'no-store', redirect: 'error', signal: signal.signal,
            })
            if (!response.ok) throw Error()
            const data = await response.json()
            if (!data.plan?.windows || !data.total) throw Error()
            if (!alive) return
            update(data)
            const stamp = Date.now()
            const times = [...data.plan.windows.map(w => w.resetAt), data.plan.subscription?.endAt]
              .filter(t => t && t > stamp && t !== lastReset)
            const next = Math.min(...times, data.plan.updatedAt + 30000)
            if (next > stamp && next - stamp < delay) { delay = next - stamp + 100; lastReset = next }
          } catch {
            if (alive) update({ error: '无法读取用量，请检查本机连接和所有者权限。' })
          } finally {
            inFlight = false
            if (alive) { setBusy(false); timer = setTimeout(read, delay) }
          }
        }
        const show = () => { if (!document.hidden) read() }
        document.addEventListener('visibilitychange', show)
        const clock = setInterval(() => tick(Date.now()), 1000)
        read(attempt > 0)
        return () => {
          alive = false; signal.abort(); clearTimeout(timer); clearInterval(clock)
          document.removeEventListener('visibilitychange', show)
        }
      }, [active, attempt])
      return { meter, now, busy, refresh: () => retry(n => n + 1) }
    }

    function quotaCard(plan, hours, now) {
      const row = plan?.windows.find(w => w.hours === hours)
      const expired = row?.resetAt && row.resetAt <= now
      const valid = row && !expired && Number.isFinite(row.usedPct)
      const left = valid ? Number((100 - row.usedPct).toFixed(2)) : 0
      const tint = left <= 10 ? '#cc553e' : left <= 25 ? '#d98924' : '#0b9b86'
      return div('stat', div('between', h('strong', null, hours === 5 ? '5 小时' : '7 天'), note('剩余额度')),
        div('value', valid ? left + '%' : '—'),
        div('bar', h('div', { style: { width: left + '%', background: tint } })),
        valid ? note('已用 ' + number(row.used) + ' / ' + number(row.limit) + ' 积分') : note(
          !plan ? '正在读取…' : expired ? '重置时间已到，正在核对' : plan.error ? '暂无读数' : '当前套餐未返回该窗口'),
        valid && note(row.resetAt ? '重置于 ' + time(row.resetAt) : '尚无重置时间'))
    }
    function periodDetails(period, now) {
      if (!Number.isFinite(period?.endAt)) return
      const fee = period.interval === 'yearly' ? '年付' : period.interval === 'monthly' ? '月付' : ''
      const title = [period.tier, fee].filter(Boolean).join(' · ')
      const left = period.endAt - now
      const days = Math.floor(left / 86400000), hours = Math.floor(left / 3600000) % 24
      const minutes = Math.floor(left / 60000) % 60
      const countdown = days ? days + ' 天 ' + hours + ' 小时'
        : hours ? hours + ' 小时 ' + minutes + ' 分钟'
        : minutes ? minutes + ' 分钟' : '不足 1 分钟'
      const future = period.startAt > now
      const remaining = left <= 0 ? '本期已结束' : future ? '本期尚未开始'
        : period.active === false ? '权益未生效' : '本期剩余' + (left < 60000 ? '' : ' ') + countdown
      const detail = []
      if (left > 0 && !future && period.active === true) detail.push('权益有效')
      if (left > 0 && period.active !== false && period.cancelAtPeriodEnd === true) detail.push('本期结束后取消')
      if (left <= 0) detail.push('请刷新以确认新一期权益')
      const dates = [period.startAt && '本期开始 ' + time(period.startAt), '本期截止 ' + time(period.endAt)].filter(Boolean)
      return { title, remaining, detail, dates, soon: left <= 7 * 86400000 || period.active === false }
    }
    function periodCard(plan, now) {
      const info = periodDetails(plan?.subscription, now)
      if (!info) return plan?.subscription === null && div('sub space', '暂未取得套餐有效期，可刷新重试。')
      return div('period space',
        div('between', h('strong', null, info.title),
          h('span', { className: info.soon ? 'due soon' : 'due' }, info.remaining)),
        div('dates', info.dates.map(label => h('span', { key: label }, label))),
        note(['Vela 登录账号', '本地时间', ...info.detail].join(' · ')))
    }
    function Usage() {
      const { meter, now, busy, refresh } = useMeter(true)
      const plan = meter?.plan, total = meter?.total
      const stats = total && [
        ['请求次数', count(total)], ['输入 token', total.input], ['缓存 token', total.cache], ['输出 token', total.output],
      ]
      return div('card',
        div('between', h('h3', null, '套餐额度'), btn(busy ? '更新中…' : '刷新额度', refresh, busy, 'link')),
        periodCard(plan, now),
        div('grid space', quotaCard(plan, 5, now), quotaCard(plan, 168, now)),
        (meter?.error || plan?.error) && div('notice warn', meter?.error || plan.error),
        div('sub space', 'Vela 工作区 ' + (plan?.workspace ?? '—') + ' · 额度每 30 秒更新' +
          (plan?.updatedAt ? ' · 最近查询 ' + time(plan.updatedAt) : '')),
        note('两项额度分别计算。请确认 Vela 与模型密钥属于同一工作区。'),
        total && h('details', { className: 'space' },
          h('summary', null, '本机用量 · ' + number(total.total) + ' token · ' + count(total) + ' 次请求'),
          div('statgrid space', stats.map(([label, value]) => h('div', { key: label, className: 'stat' }, note(label), h('strong', null, number(value))))),
          meter.models.map(m => h('div', { key: m.model, className: 'between space' },
            m.model, note(number(m.total) + ' token · 成功 ' + m.ok + ' 次 · 失败 ' + m.failed + ' 次'))),
          div('sub space', '自 ' + time(meter.since) + ' 起，含辅助调用和重试。缓存已计入输入。/design-go reset 可清零。')))
    }
    const codes = {
      ok: '通过', simulated: '文字模拟', no_tool: '仅返回正文', bad_tool: '调用格式异常',
      empty: '空回复', unexpected: '回复不符', truncated: '达到输出上限', incomplete: '响应不完整',
      auth: '密钥无效', denied: '无权限', quota: '额度不足', limited: '请求受限',
      missing: '模型不可用', request: '请求不兼容', server: '服务异常', network: '网络异常',
      timeout: '超时', cancelled: '已停止', error: '检测失败', busy: '检测繁忙',
      skipped: '未检测', pending: '等待中', running: '检测中…', local: '宿主连接异常',
      changed: '请重新载入',
    }
    const terminal = code => code !== 'running' && code !== 'pending'
    const passed = r => r.text.code === 'ok' && r.tool.code === 'ok'
    const complete = r => terminal(r.text.code) && terminal(r.tool.code)
    const readyRow = id => ({ id, text: { code: 'pending' }, tool: { code: 'pending' } })
    const duration = ms => ms == null ? '' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'

    async function check(stage, id, signal) {
      const headers = { 'X-Design-Go-Probe': stage }
      if (id) headers['X-Design-Go-Model'] = id
      const res = await fetch('/design-go/probe', {
        method: 'POST', cache: 'no-store', redirect: 'error', signal, headers,
      })
      if (!res.ok) {
        if (stage === 'catalog') throw safe('无法读取模型目录')
        return { code: res.status === 409 ? 'busy' : [404, 412].includes(res.status) ? 'changed' : 'local' }
      }
      const data = await res.json()
      if (stage === 'catalog') {
        const models = data?.models?.filter(idOK)
        if (!models?.length) throw safe('模型目录为空')
        return models
      }
      if (!Object.hasOwn(codes, data?.code) || !Number.isSafeInteger(data.ms) || data.ms < 0) return { code: 'local' }
      return { code: data.code, ms: data.ms }
    }

    // One operation per HTTP request. Closing the panel aborts the in-flight
    // requests and leaves no queue running on the host.
    async function checkRows(ids, signal, update) {
      let cursor = 0
      async function worker() {
        while (!signal.aborted && cursor < ids.length) {
          const id = ids[cursor++]
          for (const stage of ['text', 'tool']) {
            if (signal.aborted) return
            update(id, stage, { code: 'running' })
            let result
            try { result = await check(stage, id, signal) }
            catch { result = { code: 'local' } }
            if (signal.aborted) return
            update(id, stage, result)
            // No second charge for an unavailable service. Still try tools
            // after an unexpected, truncated or empty text response.
            if (stage === 'text' && !['ok', 'unexpected', 'simulated', 'truncated', 'empty'].includes(result.code)) {
              update(id, 'tool', { code: 'skipped' })
              break
            }
          }
        }
      }
      await Promise.all([worker(), worker()])
    }

    function Health({ data, locked }) {
      const [rows, setRows] = useState([]), [running, setRunning] = useState(false)
      const [pending, setPending] = useState(false), [warning, warn] = useState('')
      const [ended, stamp] = useState(0)
      const job = useRef(null)
      useEffect(() => () => { job.current?.abort(); job.current = null }, [])
      const enabled = new Set(data.models.map(m => m.id).filter(idOK))
      const blocked = locked || !data.configured || running
      const total = rows.length, done = rows.filter(complete).length
      const good = rows.filter(passed).length
      const stopped = rows.filter(r => [r.text.code, r.tool.code].includes('cancelled')).length
      const bad = done - good - stopped
      const again = rows.filter(r => !passed(r)).map(r => r.id)
      async function start(only, keep = false) {
        if (blocked || job.current) return
        const owner = new AbortController(), { signal } = owner
        job.current = owner
        setRunning(true); warn('')
        if (!keep) { setRows([]); stamp(0) }
        let started = false
        const revise = (id, stage, status) => setRows(list => list.map(r => r.id === id ? { ...r, [stage]: status } : r))
        try {
          let ids = only
          if (!only || only.some(id => !enabled.has(id))) {
            setPending(true)
            let found
            try { found = await check('catalog', null, signal) }
            catch {
              if (!signal.aborted) warn(only
                ? '获取目录失败，未能重测。请检查密钥或网络。'
                : '目录读取失败，本次只检测已启用模型。请检查密钥或网络。')
              if (only) return
              found = []
            }
            if (signal.aborted) return
            if (!only) ids = [...new Set([...enabled, ...found])]
            setPending(false)
          }
          if (signal.aborted) return
          started = true
          const subset = new Set(ids)
          if (keep) setRows(old => old.map(r => subset.has(r.id) ? readyRow(r.id) : r))
          else setRows(ids.map(readyRow))
          await checkRows(ids, signal, revise)
        } finally {
          if (job.current === owner) {
            job.current = null
            if (signal.aborted) setRows(old => old.map(row => {
              const close = r => terminal(r.code) ? r : { code: 'cancelled' }
              return { ...row, text: close(row.text), tool: close(row.tool) }
            }))
            if (started) stamp(Date.now())
            else if (signal.aborted) warn('已停止读取目录，未发起模型检测。')
            setRunning(false); setPending(false)
          }
        }
      }
      const retry = ids => start(ids, true)
      const cell = result => {
        const code = result.code
        const style = code === 'ok' ? 'good' : code === 'running' ? 'active' :
          ['pending', 'cancelled', 'skipped'].includes(code) ? 'quiet' : 'bad'
        return div('check-cell ' + style, codes[code], result.ms != null && h('small', null, duration(result.ms)))
      }
      return div('card health',
        div('between', h('h3', null, '模型检测'),
          div('row', running
            ? btn('停止检测', () => job.current?.abort(), false)
            : [h('button', { key: 'saved', type: 'button', disabled: blocked || !enabled.size,
                onClick: () => start([...enabled]) }, '只测已启用 (' + enabled.size + ')'),
              h('button', { key: 'all', type: 'button', className: 'primary', disabled: blocked,
                onClick: () => start() }, '一键检测全部')])),
        div('sub space', !data.configured ? '请先在下方保存 API 密钥。' :
          '一键检测覆盖已启用模型和实时目录中的其他模型。每个模型最多发起 2 次短请求，会消耗额度。'),
        note('检测文字回复和工具调用格式。只发固定测试内容，不读取会话或文件，不执行命令。'),
        warning && div('notice warn', warning),
        pending && h('div', { role: 'status', className: 'notice' }, '正在获取最新模型目录…'),
        total > 0 && !pending && h('div', { className: 'space' },
          div('between', h('div', { role: 'status', className: 'check-summary' },
            running && h('span', null, '已完成 ' + done + ' / ' + total),
            h('span', { className: 'good' }, '通过 ' + good),
            h('span', { className: bad ? 'bad' : '' }, '需关注 ' + bad),
            stopped > 0 && h('span', null, '已停止 ' + stopped)),
            !running && again.length > 0 && btn(stopped ? '重测未通过项' : '重测异常项', () => retry(again), blocked, 'link')),
          running && div('bar', h('div', { style: { width: 100 * done / total + '%', background: 'var(--accent)' } })),
          div('checks', div('check-row check-head', ...['模型', '文字回复', '工具调用', '操作'].map(title => h('span', { key: title }, title))),
            rows.map(r => h('div', { key: r.id, className: 'check-row' },
              div('check-id', r.id, !enabled.has(r.id) && h('small', null, '仅目录 · API 直测')),
              cell(r.text), cell(r.tool),
              h('button', { type: 'button', className: 'link', disabled: blocked,
                'aria-label': '重测 ' + r.id, onClick: () => retry([r.id]) }, '重测')))),
          rows.some(r => [r.text.code, r.tool.code].includes('simulated')) &&
            div('notice warn', '检测到 [Called tool …] 被写进回复，不能当作已执行的工具调用。'),
          div('sub space', (ended ? '最近检测 ' + time(ended) + ' · ' : '') +
            '已启用模型通过 DSH 检测，其余直测 API。单次通过不能保证长对话始终正常。')))
    }

    function Panel({ api }) {
      const [data, setData] = useState(), [busy, wait] = useState(false)
      const [notice, tell] = useState(), [catalog, list] = useState([])
      const [models, edit] = useState([]), [active, choose] = useState('')
      const [effort, setEffort] = useState(''), [filter, search] = useState('')
      const [timeout, setTimeoutSec] = useState(120), [retries, setRetries] = useState(2)
      const [keyEpoch, nextKey] = useState(0)
      const pass = useRef(null)
      const status = (text, warn = false) => tell({ text, warn })
      async function run(job) {
        if (busy) return
        wait(true); tell(null)
        try { await job() }
        catch (err) { status(err?.display || '操作未完成，请检查 Harness 连接后重新载入。', true) }
        finally { wait(false) }
      }
      function restore(d, preferred) {
        setData(d); edit(d.models)
        setTimeoutSec(d.timeout / 1000); setRetries(d.retries)
        const current = d.defaults?.provider === provider ? d.defaults.model : ''
        const id = [preferred, current, d.models[0]?.id].find(id => d.models.some(m => m.id === id))
        choose(id || ''); setEffort(id === current ? d.defaults.reasoningEffort ?? '' : '')
      }
      useEffect(() => { run(async () => restore(await api.load())) }, [api])
      const reload = () => run(async () => {
        restore(await api.load()); list([]); search('')
        if (pass.current) pass.current.value = ''
        status('已重新载入保存的设置。')
      })
      const selected = models.find(m => m.id === active)
      const dirty = data && (JSON.stringify(models) !== JSON.stringify(data.models)
        || timeout * 1000 !== data.timeout || retries !== data.retries)
      const readOnly = busy || !data?.writable
      const disabled = readOnly || !selected
      const isDefault = data?.defaults?.provider === provider && data.defaults.model === active
      const levels = Object.keys(selected?.reasoningEfforts || {})
      const initial = data?.base ?? []
      const available = new Map()
      for (const entry of catalog) {
        const { id, contextWindow, maxTokens, inputModalities } = entry
        available.set(id, { id, name: id, contextWindow: contextWindow || 128000, maxTokens: maxTokens || 8192,
          input: inputModalities?.includes('image') ? ['text', 'image'] : ['text'] })
      }
      for (const m of [...initial, ...(data?.models || []), ...models]) available.set(m.id, m)
      const needle = filter.trim().toLowerCase()
      const visible = [...available.values()].filter(m => (m.id + ' ' + (m.name || '')).toLowerCase().includes(needle))
      const manual = idOK(filter.trim()) && !available.has(filter.trim())
      function change(patch) { edit(models.map(m => m.id === active ? { ...m, ...patch } : m)) }
      function switchTo(id) {
        choose(id)
        setEffort(data.defaults?.provider === provider && data.defaults.model === id ? data.defaults.reasoningEffort ?? '' : '')
      }
      function toggle(m, enable) {
        if (enable) { edit([...models, m]); switchTo(m.id) }
        else {
          const keep = models.filter(old => old.id !== m.id)
          edit(keep)
          if (m.id === active) switchTo(keep[0]?.id || '')
        }
      }
      const connect = save => run(async () => {
        const key = pass.current.value.trim()
        if (save) {
          await api.saveKey(key)
          nextKey(n => n + 1)
          pass.current.value = ''
          const fresh = await api.load()
          setData(old => ({ ...old, configured: fresh.configured, canSet: fresh.canSet }))
          status('密钥已验证并保存。下次请求即生效。')
        } else {
          const found = await api.discover(key)
          list(found)
          status('连接成功，发现 ' + found.length + ' 个模型。可在下方勾选兼容 Chat 的模型，再保存。')
        }
      })
      const commit = () => run(async () => {
        await api.saveRoute(data, models, timeout, retries)
        restore(await api.load(), active)
        status('模型与请求参数已保存。')
      })
      const setDefault = () => run(async () => {
        await api.select(data, active, effort)
        const fresh = await api.load()
        restore(fresh)
        if (fresh.defaults?.provider !== provider || fresh.defaults?.model !== active)
          throw safe('未确认默认模型，可能已被其他配置覆盖。')
        status('新会话默认模型已更新为 ' + active + '。')
      })
      const banner = notice && h('div', { role: 'status', className: 'notice' + (notice.warn ? ' warn' : '') }, notice.text)
      return div('dg2', h('style', null, css),
        div('between', div('row', h('h2', null, 'Design-Go'),
          div('tag', data?.configured ? '已配置密钥' : data ? '尚未配置' : '连接宿主')),
        btn('重新载入', reload, busy, 'link')),
        note('OpenDesign Router · ' + (data?.defaults?.provider === provider
          ? '新会话默认 ' + data.defaults.model : '未设为新会话默认提供方')),
        h(Usage),
        data && h(Health, { data, locked: busy, key: keyEpoch + ':' + data.revision }),
        div('card',
          div('between', h('h3', null, 'API 连接'), note('OpenAI Chat Completions')),
          div('sub space', url),
          div('row space', div('grow', h('input', { ref: pass, type: 'password',
            autoComplete: 'new-password', spellCheck: false, 'aria-label': 'OpenDesign API Key',
            placeholder: data?.configured ? '已配置 · 仅在更换时填写新密钥' : '输入 OpenDesign API Key',
            disabled: busy || !data?.canSet })),
          btn('验证并保存密钥', () => connect(true), busy || !data?.canSet),
          btn('连接并获取模型', () => connect(false), busy || !data, 'primary')),
          div('sub space', '只查询模型目录，不发起推理。保存将更新 Harness 的共享凭据 OPENDESIGN_API_KEY。')),
        banner,
        data && div('card', div('between', h('h3', null, '模型与默认值'), div('tag', models.length + ' 个已启用')),
          div('row space', field('当前编辑的模型', dropdown(active, models.map(m => [m.id, m.name || m.id]),
            switchTo, { disabled: busy || !models.length })),
            levels.length > 0 && field('默认推理强度', dropdown(effort, [['', '跟随模型'], ...levels.map(k => [k, k])],
              setEffort, { disabled })),
            btn(isDefault && (data.defaults.reasoningEffort || '') === effort ? '已是默认' : '设为新会话默认', setDefault,
              disabled || dirty || !data.configured || data.defaultRevision == null ||
              (isDefault && (data.defaults.reasoningEffort || '') === effort), 'primary')),
          selected && div('grid space',
            field('显示名称', input(selected.name ?? '', name => change({ name }), { disabled, maxLength: 96, placeholder: active })),
            field('模型 ID', input(active, () => {}, { readOnly: true })),
            field('上下文长度 (token)', setNumber(selected.contextWindow ?? 128000, contextWindow => change({ contextWindow }), 10000000)),
            field('最大输出 (token)', setNumber(selected.maxTokens ?? 8192, maxTokens => change({ maxTokens }), 10000000))),
          selected && h('label', { className: 'row space' }, h('input', {
            type: 'checkbox', checked: !!selected.input?.includes('image'), disabled,
            onChange: e => change({ input: e.target.checked ? ['text', 'image'] : ['text'] }),
          }), '允许图片输入', note('仅为已支持视觉的模型启用')),
          div('between space', h('h3', null, '模型列表'), note('勾选后保存即可在对话中选择')),
          div('row space', div('grow', input(filter, search, { placeholder: '搜索或输入完整 ID 手动添加', 'aria-label': '搜索模型' })),
            manual && btn('添加 ID', () => {
              const id = filter.trim()
              toggle({ id, name: id, input: ['text'], contextWindow: 128000, maxTokens: 8192 }, true); search('')
            }, readOnly)),
          div('catalog', visible.map(m => {
            const enabled = models.some(x => x.id === m.id)
            const pinned = data.defaults?.provider === provider && data.defaults.model === m.id
            return h('label', { key: m.id }, h('input', { type: 'checkbox', checked: enabled,
              disabled: readOnly || (enabled && (pinned || models.length === 1)),
              onChange: e => toggle(m, e.target.checked) }), h('span', { className: 'grow' }, m.id),
              pinned ? div('tag', '默认') : note(m.input?.includes('image') ? '文字 · 图片' : '文字'))
          }), !visible.length && note('无匹配模型，可添加完整的 Chat 模型 ID。')),
          h('details', null, h('summary', null, '请求参数'),
            div('grid space', field('流式空闲超时（秒）', setNumber(timeout, setTimeoutSec, 900, 10)),
              field('最多重试次数', setNumber(retries, setRetries, 5, 0)))),
          div('between space', note(dirty ? '有未保存的更改。保存后可设为默认。' : '修改会作用于该提供方。'),
            btn('保存模型设置', commit, readOnly || !dirty, 'primary')),
          notice && div('sub space', notice.text)))
    }

    function Chip({ directory }) {
      const current = useSyncExternalStore(cb => directory.subscribe(cb), () => directory.getSnapshot())
      const active = current.current?.provider === provider
      const { meter, now } = useMeter(active)
      if (!active || !meter?.plan) return null
      const valid = meter.plan.windows.filter(w => Number.isFinite(w.usedPct) && (!w.resetAt || w.resetAt > now))
      if (!valid.length) return null
      const rows = valid.map(w => ({ label: w.hours === 5 ? '5h' : '7d', left: Number((100 - w.usedPct).toFixed(1)), at: time(w.resetAt) }))
      const period = periodDetails(meter.plan.subscription, now)
      const dates = period ? ['Vela 登录账号 · ' + period.title + ' · ' + period.remaining, ...period.dates, ...period.detail] : []
      return h('span', { style: { fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
        color: rows.some(r => r.left <= 10) ? '#d97725' : 'inherit' },
        title: [...dates, ...rows.map(r => r.label + ' 重置于 ' + r.at), 'Vela · ' + time(meter.plan.updatedAt)].join('\n'),
      }, '剩余 ' + rows.map(r => r.label + ' ' + r.left + '%').join(' · '))
    }

    return {
      inject: ['slots', 'remote', 'remote:settings', 'remote:credentials', 'remote:llm'],
      apply(ctx) {
        const api = controller(ctx.remote)
        const mount = (name, fields) => ctx.slots.inject(name, () =>
          ctx.slots.register({ name, ...fields, inject: () => ({ api }) }, Panel))
        mount('plugins.bundle.config', { key: 'dsh-design-go' })
        mount('settings.section', { id: 'design-go', order: 12, label: () => 'Design-Go' })
        ctx.inject(['modelDirectories'], scope => {
          scope.slots.inject('conversation.input.right', () => scope.slots.register({
            name: 'conversation.input.right', id: 'design-go-balances', order: 80, label: () => 'Design-Go',
            inject: session => ({ directory: scope.modelDirectories.directoryFor(session).store }),
          }, Chip))
        })
      },
    }
  },
})
