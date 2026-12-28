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
            const times = data.plan.windows.map(w => w.resetAt).filter(t => t && t > stamp && t !== lastReset)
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
    function Usage() {
      const { meter, now, busy, refresh } = useMeter(true)
      const plan = meter?.plan, total = meter?.total
      const stats = total && [
        ['请求次数', count(total)], ['输入 token', total.input], ['缓存 token', total.cache], ['输出 token', total.output],
      ]
      return div('card',
        div('between', h('h3', null, '套餐额度'), btn(busy ? '更新中…' : '刷新额度', refresh, busy, 'link')),
        div('grid space', quotaCard(plan, 5, now), quotaCard(plan, 168, now)),
        (meter?.error || plan?.error) && div('notice warn', meter?.error || plan.error),
        div('sub space', 'Vela 工作区 ' + (plan?.workspace ?? '—') + ' · 每 30 秒更新' +
          (plan?.updatedAt ? ' · 最近查询 ' + time(plan.updatedAt) : '')),
        note('两项额度分别计算。请确认 Vela 与模型密钥属于同一工作区。'),
        total && h('details', { className: 'space' },
          h('summary', null, '本机用量 · ' + number(total.total) + ' token · ' + count(total) + ' 次请求'),
          div('statgrid space', stats.map(([label, value]) => h('div', { key: label, className: 'stat' }, note(label), h('strong', null, number(value))))),
          meter.models.map(m => h('div', { key: m.model, className: 'between space' },
            m.model, note(number(m.total) + ' token · 成功 ' + m.ok + ' 次 · 失败 ' + m.failed + ' 次'))),
          div('sub space', '自 ' + time(meter.since) + ' 起，含辅助调用和重试。缓存已计入输入。/design-go reset 可清零。')))
    }
    function Panel({ api }) {
      const [data, setData] = useState(), [busy, wait] = useState(false)
      const [notice, tell] = useState(), [catalog, list] = useState([])
      const [models, edit] = useState([]), [active, choose] = useState('')
      const [effort, setEffort] = useState(''), [filter, search] = useState('')
      const [timeout, setTimeoutSec] = useState(120), [retries, setRetries] = useState(2)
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
      return h('span', { style: { fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
        color: rows.some(r => r.left <= 10) ? '#d97725' : 'inherit' },
        title: rows.map(r => r.label + ' 重置于 ' + r.at).join('\n') + '\nVela · ' + time(meter.plan.updatedAt),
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
