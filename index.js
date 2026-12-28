import { attachUsage } from './usage.js'
import { createQuota } from './quota.js'
import { attachStatus } from './status.js'
import { healthRoute } from './health.js'
import { attachRouting } from './routing.js'

export const name = 'design-go'
export const inject = ['llm']

// Only the signed-in owner can read account summaries. Credentials and settings
// stay on the standard DSH remotes. This read-only route never accepts an ID or URL.
export function usageResource(usage, quota) {
  return {
    kind: 'exact', path: '/design-go/usage', auth: 'required',
    async resource(request, peer) {
      if (peer?.principal?.kind !== 'owner') return new Response(null, { status: 403 })
      const force = new URL(request.url).searchParams.get('refresh') === '1'
      const plan = await quota.refresh(force)
      return Response.json({ ...usage.snapshot(), plan }, { headers: { 'Cache-Control': 'no-store' } })
    },
  }
}

export function apply(ctx, config) {
  attachRouting(ctx, config)
  const quota = createQuota({
    workspace: () => process.env.DESIGN_GO_WORKSPACE_ID || '',
    model: () => {
      const active = ctx.get('agentDefaultModel')?.currentSelection()
      return active?.provider === 'design-go' ? active.model : 'kimi-k3.2-flash'
    },
  })
  let nextRead
  const usage = attachUsage(ctx, () => {
    // Debounce successive tool calls and allow the billing service to settle.
    clearTimeout(nextRead)
    nextRead = setTimeout(() => { void quota.refresh(true, false).catch(() => {}) }, 2500)
    nextRead.unref?.()
  })
  ctx.effect(() => () => { clearTimeout(nextRead); quota.dispose() })
  attachStatus(ctx, usage, quota)
  ctx.inject(['webServer'], web => {
    web.effect(() => web.webServer.register(usageResource(usage, quota)), 'Design-Go usage')
    web.effect(() => {
      const lifetime = new AbortController()
      const unregister = web.webServer.register(healthRoute(ctx, lifetime.signal))
      return () => { lifetime.abort(); unregister() }
    }, 'Design-Go model check')
  })
}
