import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/store.js';
import { authenticate, can, createSession, hashPassword, verifyPassword } from './lib/auth.js';
import { CampaignService } from './lib/campaign-service.js';
import { makeMetaAdapter } from './lib/meta-adapter.js';
import { processWebhook, verifyMetaSignature } from './lib/webhook.js';
import { simulateCampaignOutcome } from './lib/simulation.js';
import { createCrmPilot } from './lib/crm-pilot.js';
import { id, json, normalizePhone, now, readBody, safeEqual } from './lib/utils.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const store = new Store();
const adapter = makeMetaAdapter();
const crmPilot = createCrmPilot(process.env, adapter.mode);
await store.init();

const demoEmail = (process.env.DEMO_ADMIN_EMAIL || 'admin@zapchat.local').toLowerCase();
if (!crmPilot && !store.data.users[0].passwordHash) {
  const password = process.env.DEMO_ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new Error('Defina DEMO_ADMIN_PASSWORD com pelo menos 12 caracteres na primeira inicialização');
  await store.mutate(db => { db.users[0].email = demoEmail; db.users[0].passwordHash = hashPassword(password); });
}

const campaigns = new CampaignService(store, adapter);
await campaigns.recoverMockQueue();
campaigns.start();
const rate = new Map();
const loginRate = new Map();
const securityHeaders = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'cache-control': 'no-store'
};

function limited(req) {
  const key = req.socket.remoteAddress || 'local'; const t = Date.now(); const item = rate.get(key) || { start: t, count: 0 };
  if (t - item.start > 60_000) { item.start = t; item.count = 0; } item.count += 1; rate.set(key, item); return item.count > 180;
}
function loginLimited(req, email) {
  const key = `${req.socket.remoteAddress || 'local'}:${crypto.createHash('sha256').update(email).digest('hex')}`;
  const t = Date.now(); const item = loginRate.get(key) || { start: t, count: 0 };
  if (t - item.start > 15 * 60_000) { item.start = t; item.count = 0; }
  item.count += 1; loginRate.set(key, item); return item.count > 10;
}
function requireAuth(req, res, permission) {
  const auth = crmPilot ? crmPilot.authenticate(store.data, req) : authenticate(store.data, req);
  if (!auth) { json(res, 401, { error: 'Sessão inválida ou expirada' }, securityHeaders); return null; }
  if (permission && !can(auth, permission)) { json(res, 403, { error: 'Você não tem permissão para esta ação' }, securityHeaders); return null; }
  return auth;
}
function scope(data, auth) {
  const cid = auth.company.id;
  const contacts = data.contacts.filter(x => x.companyId === cid);
  const deliveries = data.deliveries.filter(d => data.campaigns.find(c => c.id === d.campaignId)?.companyId === cid);
  return {
    me: { id: auth.user.id, name: auth.user.name, email: auth.user.email, role: auth.user.role }, company: auth.company,
    canSimulate: campaigns.adapter.mode === 'mock' && can(auth, 'campaigns.write'),
    contacts, lists: data.lists.filter(x => x.companyId === cid), templates: data.templates.filter(x => x.companyId === cid),
    campaigns: data.campaigns.filter(x => x.companyId === cid).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), deliveries,
    stats: { contacts: contacts.length, consented: contacts.filter(c => c.consent.status === 'granted' && !c.blocked).length, sent: deliveries.length, delivered: deliveries.filter(d => ['delivered','read','replied'].includes(d.status)).length, read: deliveries.filter(d => ['read','replied'].includes(d.status)).length, replies: deliveries.filter(d => d.status === 'replied').length, failed: deliveries.filter(d => d.status === 'failed').length }
  };
}
async function routeApi(req, res, url) {
  if (crmPilot && url.pathname.startsWith('/api/auth/')) return json(res, 404, { error: 'Rota não encontrada' }, securityHeaders);
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const { data } = await readBody(req, 16_384); const email = String(data.email || '').toLowerCase();
    if (loginLimited(req, email)) return json(res, 429, { error: 'Muitas tentativas. Aguarde 15 minutos.' }, securityHeaders);
    const user = store.data.users.find(u => u.email === email && u.active);
    if (!user || !verifyPassword(String(data.password || ''), user.passwordHash)) { await new Promise(r => setTimeout(r, 250)); return json(res, 401, { error: 'E-mail ou senha inválidos' }, securityHeaders); }
    const company = store.data.companies.find(c => user.companyIds.includes(c.id));
    let token; await store.mutate(db => { token = createSession(db, user, company.id); db.audit.push({ id: id('audit'), actorId: user.id, companyId: company.id, action: 'auth.login', target: user.id, at: now() }); });
    return json(res, 200, { token, user: { name: user.name, role: user.role }, company: { name: company.name } }, securityHeaders);
  }
  if (req.method === 'GET' && url.pathname === '/api/bootstrap') { const auth = requireAuth(req, res); if (!auth) return; return json(res, 200, scope(store.snapshot(), auth), securityHeaders); }
  if (req.method === 'POST' && url.pathname === '/api/contacts') {
    const auth = requireAuth(req, res, 'contacts.write'); if (!auth) return; const { data } = await readBody(req);
    const phone = normalizePhone(data.phone); if (phone.length < 10) return json(res, 400, { error: 'Telefone inválido' }, securityHeaders);
    if (store.data.contacts.some(c => c.companyId === auth.company.id && c.phone === phone)) return json(res, 409, { error: 'Contato já cadastrado' }, securityHeaders);
    const contact = { id: id('ct'), companyId: auth.company.id, name: String(data.name || '').trim(), phone, tags: Array.isArray(data.tags) ? data.tags.slice(0, 10).map(String) : [], consent: { status: data.consent === true ? 'granted' : 'pending', source: 'manual', capturedAt: data.consent === true ? now() : null }, blocked: false, createdAt: now() };
    if (!contact.name) return json(res, 400, { error: 'Informe o nome' }, securityHeaders);
    await store.mutate(db => { db.contacts.push(contact); db.audit.push({ id: id('audit'), actorId: auth.user.id, companyId: auth.company.id, action: 'contact.created', target: contact.id, at: now() }); });
    return json(res, 201, contact, securityHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/lists') {
    const auth = requireAuth(req, res, 'contacts.write'); if (!auth) return; const { data } = await readBody(req); const ids = [...new Set(data.contactIds || [])].filter(x => store.data.contacts.some(c => c.id === x && c.companyId === auth.company.id));
    const list = { id: id('list'), companyId: auth.company.id, name: String(data.name || '').trim(), contactIds: ids, createdAt: now() }; if (!list.name) return json(res, 400, { error: 'Informe o nome da lista' }, securityHeaders);
    await store.mutate(db => db.lists.push(list)); return json(res, 201, list, securityHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/templates') {
    const auth = requireAuth(req, res, 'templates.write'); if (!auth) return; const { data } = await readBody(req); const category = String(data.category || '').toUpperCase();
    if (!['MARKETING','UTILITY','AUTHENTICATION'].includes(category)) return json(res, 400, { error: 'Categoria inválida' }, securityHeaders);
    const name = String(data.name || '').toLowerCase(); if (!/^[a-z0-9_]{3,60}$/.test(name)) return json(res, 400, { error: 'Use nome em snake_case, sem espaços' }, securityHeaders);
    const template = { id: id('tpl'), companyId: auth.company.id, name, category, language: data.language || 'pt_BR', status: 'DRAFT', body: String(data.body || '').trim(), costPerMessage: category === 'MARKETING' ? 0.0625 : 0.008, createdAt: now() };
    if (!template.body) return json(res, 400, { error: 'Informe o conteúdo do template' }, securityHeaders);
    await store.mutate(db => { db.templates.push(template); db.audit.push({ id: id('audit'), actorId: auth.user.id, companyId: auth.company.id, action: 'template.created', target: template.id, at: now() }); });
    return json(res, 201, template, securityHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/campaigns/estimate') {
    const auth = requireAuth(req, res, 'campaigns.write'); if (!auth) return; const { data } = await readBody(req); const list = store.data.lists.find(l => l.id === data.listId && l.companyId === auth.company.id); if (!list) return json(res, 404, { error: 'Lista não encontrada' }, securityHeaders);
    const result = campaigns.estimate(store.data, auth.company.id, data.templateId, list.contactIds); return json(res, 200, { count: result.count, cost: result.cost, category: result.template.category, remainingBudget: Number((auth.company.monthlyBudget - auth.company.spentThisMonth).toFixed(2)) }, securityHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/campaigns') { const auth = requireAuth(req, res, 'campaigns.write'); if (!auth) return; const { data } = await readBody(req); const campaign = await campaigns.create(auth, data); return json(res, 201, campaign, securityHeaders); }
  if (req.method === 'POST' && /^\/api\/campaigns\/[^/]+\/simulate$/.test(url.pathname)) {
    const auth = requireAuth(req, res, 'campaigns.write'); if (!auth) return;
    if (campaigns.adapter.mode !== 'mock') return json(res, 404, { error: 'Rota não encontrada' }, securityHeaders);
    const campaignId = url.pathname.split('/')[3];
    const counts = await store.mutate(db => simulateCampaignOutcome(db, auth.company.id, campaignId, auth.user.id));
    return json(res, 200, { counts }, securityHeaders);
  }
  if (req.method === 'POST' && /^\/api\/campaigns\/[^/]+\/cancel$/.test(url.pathname)) {
    const auth = requireAuth(req, res, 'campaigns.write'); if (!auth) return; const campaignId = url.pathname.split('/')[3]; const campaign = store.data.campaigns.find(c => c.id === campaignId && c.companyId === auth.company.id); if (!campaign) return json(res, 404, { error: 'Campanha não encontrada' }, securityHeaders);
    await store.mutate(db => { db.campaigns.find(c => c.id === campaignId).status = 'canceled'; db.jobs.filter(j => j.campaignId === campaignId && ['pending','retry'].includes(j.status)).forEach(j => j.status = 'canceled'); }); return json(res, 200, { ok: true }, securityHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') { const auth = requireAuth(req, res); if (!auth) return; await store.mutate(db => db.sessions = db.sessions.filter(s => s.id !== auth.session.id)); return json(res, 200, { ok: true }, securityHeaders); }
  return json(res, 404, { error: 'Rota não encontrada' }, securityHeaders);
}

async function handler(req, res) {
  Object.entries(securityHeaders).forEach(([k, v]) => res.setHeader(k, v));
  if (limited(req)) return json(res, 429, { error: 'Muitas requisições. Aguarde um minuto.' }, securityHeaders);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') return json(res, 200, { ok: true, mode: process.env.META_MODE || 'mock', queue: store.data.jobs.filter(j => ['pending','retry','processing'].includes(j.status)).length }, securityHeaders);
    if (crmPilot && url.pathname === '/api/webhooks/meta') return json(res, 404, { error: 'Rota não encontrada' }, securityHeaders);
    if (url.pathname === '/api/webhooks/meta' && req.method === 'GET') {
      const token = process.env.META_WEBHOOK_VERIFY_TOKEN || ''; const valid = url.searchParams.get('hub.mode') === 'subscribe' && token && safeEqual(url.searchParams.get('hub.verify_token'), token);
      if (!valid) return json(res, 403, { error: 'Verificação recusada' }, securityHeaders); res.writeHead(200, { 'content-type': 'text/plain', ...securityHeaders }); return res.end(url.searchParams.get('hub.challenge') || '');
    }
    if (url.pathname === '/api/webhooks/meta' && req.method === 'POST') {
      const { raw, data } = await readBody(req, 2 * 1024 * 1024); const secret = process.env.META_APP_SECRET || '';
      if (!verifyMetaSignature(raw, req.headers['x-hub-signature-256'], secret)) return json(res, 401, { error: 'Assinatura inválida' }, securityHeaders);
      json(res, 200, { received: true }, securityHeaders); setImmediate(() => processWebhook(store, data).catch(console.error)); return;
    }
    if (url.pathname.startsWith('/api/')) return await routeApi(req, res, url);
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1); const target = path.resolve(publicDir, file);
    if (!target.startsWith(`${publicDir}${path.sep}`) || file.startsWith('.')) return json(res, 404, { error: 'Não encontrado' }, securityHeaders);
    const stat = await fs.promises.stat(target).catch(() => null); if (!stat?.isFile()) return json(res, 404, { error: 'Não encontrado' }, securityHeaders);
    const ext = path.extname(target); const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600', ...securityHeaders }); fs.createReadStream(target).pipe(res);
  } catch (error) { const status = Number(error.status) || 500; if (status >= 500) console.error(`[server] ${error.message}`); if (!res.headersSent) json(res, status, { error: status >= 500 ? 'Erro interno. Tente novamente.' : error.message }, securityHeaders); }
}

export const server = http.createServer(handler);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1'; const port = Number(process.env.PORT || 4310);
  server.listen(port, host, () => {
    console.log(`ZapChat Campaigns Lab em http://${host}:${server.address().port}`);
    console.log(`Meta: ${process.env.META_MODE || 'mock'} | envios reais: ${process.env.META_ALLOWED === 'true' ? 'LIBERADOS' : 'BLOQUEADOS'}`);
  });
}

process.on('SIGTERM', () => { campaigns.stop(); server.close(); });
