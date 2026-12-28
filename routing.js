import { createRequire } from 'node:module'
import { join } from 'node:path'

const origin = 'https://amr-link.open-design.ai'
const path = '/v1/chat/completions'
const routes = new WeakMap()

// Only load the existing host transport on opt-in. Desktop ships its own copy
// alongside dsh-http-proxy, while a standalone profile may resolve it normally.
function hostTransport() {
  if (process.resourcesPath) {
    try {
      const anchor = join(process.resourcesPath, 'app.asar', 'dsh', 'package.json')
      return createRequire(anchor)('undici')
    } catch { /* Try the profile resolver. */ }
  }
  return createRequire(import.meta.url)('undici')
}

function contentLength(headers) {
  let value
  if (Array.isArray(headers)) {
    // Older fetch implementations use alternating names and values.
    if (headers.length % 2) return
    for (let i = 0; i < headers.length; i += 2) {
      if (typeof headers[i] !== 'string' || headers[i].toLowerCase() !== 'content-length') continue
      if (value !== undefined) return
      value = headers[i + 1]
    }
  } else if (typeof headers?.get === 'function') {
    value = headers.get('content-length')
  } else if (headers) {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() !== 'content-length') continue
      if (value !== undefined) return
      value = headers[name]
    }
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function matches(request, threshold) {
  return request?.method === 'POST'
    && (request.origin === origin || (request.origin instanceof URL && request.origin.origin === origin))
    && (request.path === path || request.path?.startsWith?.(path + '?'))
    && contentLength(request.headers) >= threshold
}

// Share one interceptor across overlapping plugin lifetimes. Only the newest
// registration decides, and an empty interceptor always delegates to its owner.
function install(transport, port, threshold) {
  const base = transport.getGlobalDispatcher()
  if (typeof base?.compose !== 'function') return
  const proxy = new transport.ProxyAgent({ uri: 'http://127.0.0.1:' + port, allowH2: false })
  const route = { proxy, threshold }
  let state = routes.get(base)
  try {
    if (!state) {
      const active = []
      const wrapper = base.compose(dispatch => (request, handler) => {
        const selected = active.at(-1)
        if (selected && matches(request, selected.threshold)) return selected.proxy.dispatch(request, handler)
        return dispatch(request, handler)
      })
      // The host setter also bridges legacy Node fetch handlers to Undici v2.
      transport.setGlobalDispatcher(wrapper)
      state = { base, wrapper, active }
      routes.set(wrapper, state)
    }
    state.active.push(route)
  } catch {
    void proxy.close().catch(() => {})
    return
  }
  return () => {
    const index = state.active.indexOf(route)
    if (index === -1) return
    state.active.splice(index, 1)
    if (!state.active.length && transport.getGlobalDispatcher() === state.wrapper) {
      transport.setGlobalDispatcher(state.base)
      routes.delete(state.wrapper)
    }
    // Gracefully drain the dedicated pool. Never close the host's dispatcher.
    return proxy.close().catch(() => {})
  }
}

export function attachRouting(ctx, options = {}, load = hostTransport) {
  const { largeProxyPort: port, largeRequestBytes: threshold = 4 * 1024 * 1024 } = options
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isSafeInteger(threshold) || threshold < 1) return
  ctx.effect(() => {
    try { return install(load(), port, threshold) }
    catch { /* Missing or incompatible optional transport leaves host routing in place. */ }
  })
}
