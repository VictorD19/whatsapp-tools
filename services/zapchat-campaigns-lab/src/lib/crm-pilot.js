import { createHmac } from 'node:crypto';
import { safeEqual } from './utils.js';

export function createCrmPilot(env, adapterMode) {
  if (env.CRM_PILOT_ENABLED !== 'true') return null;
  const tenantId = env.CRM_PILOT_TENANT?.trim();
  const users = new Set((env.CRM_PILOT_USERS || '').split(',').map(value => value.trim()).filter(Boolean));
  const key = env.CRM_PILOT_SECRET;
  if (adapterMode !== 'mock' || env.META_ALLOWED === 'true' || !tenantId || !users.size || !key || key.length < 32) {
    throw new Error('Configuração inválida para o piloto do CRM');
  }

  return {
    authenticate(db, req, clock = Date.now()) {
      const assertion = req.headers['x-zapchat-pilot'];
      if (typeof assertion !== 'string' || assertion.length > 2048) return null;
      const [encoded, mac, extra] = assertion.split('.');
      if (extra !== undefined || !mac || !/^[\w-]+$/.test(encoded)) return null;
      const expected = createHmac('sha256', key).update(encoded).digest('base64url');
      if (!safeEqual(expected, mac)) return null;

      let claim;
      try { claim = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
      catch { return null; }
      const now = Math.floor(clock / 1000);
      if (claim?.aud !== 'zapchat-campaigns-pilot' || claim.tenantId !== tenantId || !users.has(claim.userId) ||
          claim.method !== req.method || claim.path !== req.url || !Number.isInteger(claim.exp) || claim.exp <= now || claim.exp > now + 30) return null;

      const company = db.companies.find(value => value.id === 'cmp_demo');
      if (!company) return null;
      return { company, user: { id: `crm:${claim.userId}`, name: 'Operador CRM', role: 'operator' } };
    }
  };
}
