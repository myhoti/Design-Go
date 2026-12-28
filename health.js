// Owner-initiated diagnostics only. Each POST allows one fixed operation.
// Never accept a prompt, key, endpoint, tools or model options from the client.
import { probe } from './probe.js'
import { catalogStream } from './catalog-stream.js'

const baseURL = 'https://amr-link.open-design.ai/v1'
const provider = 'design-go'
const valid = id => typeof id === 'string' && /^[\w][\w./:-]{0,127}$/.test(id)
  && !/^(sk-|vela_ctrl_)/i.test(id)

function currentRoute(ctx) {
  const route = ctx.get('settings')?.describe({ redactSecrets: true })
    .find(item => item.ns === 'design-go-provider')?.value
  const owned = ctx.llm.listConfigurableProviders().some(row =>
    row.provider === provider && row.settingsNs === 'design-go-provider' && row.settingsPath?.length === 0)
  if (!owned || !route || route.api !== 'openai-completions'
    || route.baseURL?.replace(/\/$/, '') !== baseURL || route.apiKeyEnv !== 'OPENDESIGN_API_KEY'
    || !Array.isArray(route.models)) return null
  return route
}

function send(res, status, payload = {}) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}

export function healthRoute(ctx, lifetime, external = catalogStream(ctx)) {
  const active = new Set()
  // In-memory allow-list only. An ID typed into a request cannot select an
  // arbitrary upstream model, even when it looks like a valid identifier.
  let catalog = new Set(), expires = 0
  return {
    kind: 'exact', path: '/design-go/probe', auth: 'required',
    async handler(req, res, peer) {
      if (peer?.principal?.kind !== 'owner') return send(res, 403)
      if (req.method !== 'POST') return send(res, 405)
      const stage = req.headers['x-design-go-probe']
      const id = req.headers['x-design-go-model']
      if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers['transfer-encoding']
        || Number(req.headers['content-length'] ?? 0) !== 0
        || !['catalog', 'text', 'tool'].includes(stage)
        || (stage === 'catalog' ? id !== undefined : !valid(id))) return send(res, 400)
      if (lifetime?.aborted) return send(res, 503)
      const slot = id ?? Symbol()
      if (active.size >= 2 || active.has(slot)) return send(res, 409)
      active.add(slot)
      const client = new AbortController()
      const close = () => client.abort()
      res.once('close', close)
      const signal = lifetime ? AbortSignal.any([client.signal, lifetime]) : client.signal
      try {
        const route = currentRoute(ctx)
        if (!route) return send(res, 412)
        if (stage === 'catalog') {
          const models = await ctx.llm.discoverModels('llm-pi-ai',
            { provider, api: 'openai-completions', baseURL },
            AbortSignal.any([signal, AbortSignal.timeout(15000)]))
          if (signal.aborted) return send(res, 499)
          const fresh = new Set(models.map(m => m.id).filter(valid))
          if (!fresh.size) return send(res, 502)
          catalog = fresh
          expires = Date.now() + 30 * 60 * 1000
          return send(res, 200, { models: [...fresh] })
        }
        const enabled = route.models.some(model => model.id === id)
        if (!enabled && (!catalog.has(id) || Date.now() >= expires)) return send(res, 404)
        // The native provider only knows enabled models. For catalog-only
        // entries check the same Chat API without mutating the user's route.
        const result = await probe(enabled ? ctx.llm : external, id, stage, signal)
        return send(res, 200, result)
      } catch {
        return send(res, 502)
      } finally {
        res.off('close', close)
        active.delete(slot)
      }
    },
  }
}
