import { Body, Controller, ForbiddenException, Get, Param, Post, ServiceUnavailableException } from '@nestjs/common'
import { createHmac } from 'node:crypto'
import { PrismaService } from '@core/database/prisma.service'
import { CurrentUser } from '@shared/decorators/current-user.decorator'

type Actor = { id: string; tenantId: string }

@Controller('campaigns-pilot')
export class CampaignsPilotController {
  constructor(private readonly prisma: PrismaService) {}

  private async allowed(actor: Actor) {
    if (process.env.CRM_PILOT_ENABLED !== 'true' || !actor?.id || !actor.tenantId) return false
    if (actor.tenantId !== process.env.CRM_PILOT_TENANT?.trim()) return false
    const users = (process.env.CRM_PILOT_USERS ?? '').split(',').map(id => id.trim()).filter(Boolean)
    if (!users.includes(actor.id)) return false
    const user = await this.prisma.user.findFirst({
      where: { id: actor.id, tenantId: actor.tenantId, deletedAt: null, tenant: { deletedAt: null } },
      select: { id: true },
    })
    return Boolean(user)
  }

  @Get('access')
  async access(@CurrentUser() actor: Actor) {
    return { enabled: await this.allowed(actor) }
  }

  private async relay(actor: Actor, method: 'GET' | 'POST', path: string, body?: unknown) {
    if (!await this.allowed(actor)) throw new ForbiddenException('Disparos oficiais indisponíveis para esta conta')
    const secret = process.env.CRM_PILOT_SECRET
    const origin = process.env.CRM_PILOT_INTERNAL_ORIGIN
    if (!origin || !secret || secret.length < 32) throw new ServiceUnavailableException('Piloto indisponível')

    const claim = Buffer.from(JSON.stringify({
      aud: 'zapchat-campaigns-pilot', tenantId: actor.tenantId, userId: actor.id,
      method, path, exp: Math.floor(Date.now() / 1000) + 15,
    })).toString('base64url')
    const mac = createHmac('sha256', secret).update(claim).digest('base64url')
    let response: Response
    try {
      response = await fetch(new URL(path, origin), {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
        headers: { 'x-zapchat-pilot': `${claim}.${mac}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new ServiceUnavailableException('Piloto indisponível')
    }
    if (!response.ok) return { ok: false, message: response.status >= 500 ? 'Piloto indisponível' : (await response.json()).error }
    return { ok: true, result: await response.json() }
  }

  @Get('overview')
  overview(@CurrentUser() actor: Actor) {
    return this.relay(actor, 'GET', '/api/bootstrap')
  }

  @Post('campaigns')
  create(@CurrentUser() actor: Actor, @Body() input: unknown) {
    return this.relay(actor, 'POST', '/api/campaigns', input)
  }

  @Post('campaigns/:id/simulate')
  simulate(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.relay(actor, 'POST', `/api/campaigns/${encodeURIComponent(id)}/simulate`)
  }
}
