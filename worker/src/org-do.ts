import { DurableObject } from 'cloudflare:workers'
import { handleOrgRequest, initOrgStorage } from './org-core'
import type { Env } from './env'

/** One database per landlord organisation. Only the Worker can reach it, and only with a verified session. */
export class OrgDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => initOrgStorage(ctx.storage))
  }
  fetch(request: Request): Promise<Response> { return handleOrgRequest(this.ctx.storage, request) }
}
