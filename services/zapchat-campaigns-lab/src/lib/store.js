import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { id, now } from './utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultFile = path.resolve(here, '../../data/lab.json');

function seed() {
  const companyId = 'cmp_demo';
  const adminId = 'usr_admin';
  const contacts = [
    ['Ana Martins', '971501111111', ['Clientes VIP', 'Dubai'], true],
    ['Bruno Costa', '971502222222', ['Leads'], true],
    ['Carla Mendes', '5511999990001', ['Clientes VIP'], true],
    ['Daniel Rocha', '5511988880002', ['Leads', 'Sem resposta'], false],
    ['Elisa Nunes', '971503333333', ['Clientes VIP'], true],
    ['Fábio Lima', '5511977770003', ['Leads'], true]
  ].map((c, i) => ({ id: `ct_${i + 1}`, companyId, name: c[0], phone: c[1], tags: c[2], consent: { status: c[3] ? 'granted' : 'pending', source: c[3] ? 'form' : 'import', capturedAt: c[3] ? now() : null }, blocked: false, createdAt: now() }));
  return {
    meta: { version: 1, createdAt: now(), updatedAt: now() },
    users: [{ id: adminId, email: '', passwordHash: '', name: 'Administrador', role: 'owner', active: true, companyIds: [companyId], createdAt: now() }],
    companies: [{ id: companyId, name: 'ZapChat Demo', slug: 'zapchat-demo', timezone: 'Asia/Dubai', currency: 'USD', monthlyBudget: 300, spentThisMonth: 42.8, metaStatus: 'mock', createdAt: now() }],
    contacts,
    lists: [
      { id: 'list_vip', companyId, name: 'Clientes VIP', contactIds: contacts.filter(c => c.tags.includes('Clientes VIP')).map(c => c.id), createdAt: now() },
      { id: 'list_leads', companyId, name: 'Leads novembro', contactIds: contacts.filter(c => c.tags.includes('Leads')).map(c => c.id), createdAt: now() }
    ],
    templates: [
      { id: 'tpl_1', companyId, name: 'black_friday_vip', category: 'MARKETING', language: 'pt_BR', status: 'APPROVED', body: 'Olá {{1}}, sua condição VIP está liberada até {{2}}. Responda SAIR para não receber promoções.', costPerMessage: 0.0625, createdAt: now() },
      { id: 'tpl_2', companyId, name: 'confirmacao_agendamento', category: 'UTILITY', language: 'pt_BR', status: 'APPROVED', body: 'Olá {{1}}, seu atendimento está confirmado para {{2}}.', costPerMessage: 0.008, createdAt: now() },
      { id: 'tpl_3', companyId, name: 'codigo_acesso', category: 'AUTHENTICATION', language: 'pt_BR', status: 'PENDING', body: 'Seu código de acesso é {{1}}. Não compartilhe este código.', costPerMessage: 0.008, createdAt: now() }
    ],
    campaigns: [{ id: 'camp_demo', companyId, name: 'Novembro VIP', templateId: 'tpl_1', listId: 'list_vip', status: 'completed', scheduleAt: null, budgetLimit: 50, estimatedCost: 0.19, counts: { queued: 3, sent: 3, delivered: 3, read: 2, replied: 1, failed: 0 }, createdBy: adminId, createdAt: now() }],
    jobs: [], deliveries: [
      { id: 'dlv_1', campaignId: 'camp_demo', contactId: 'ct_1', status: 'replied', providerMessageId: 'mock_1', cost: 0.0625, updatedAt: now() },
      { id: 'dlv_2', campaignId: 'camp_demo', contactId: 'ct_3', status: 'read', providerMessageId: 'mock_2', cost: 0.0625, updatedAt: now() },
      { id: 'dlv_3', campaignId: 'camp_demo', contactId: 'ct_5', status: 'delivered', providerMessageId: 'mock_3', cost: 0.0625, updatedAt: now() }
    ],
    webhookEvents: [], audit: [{ id: id('audit'), actorId: 'system', companyId, action: 'lab.seeded', target: 'workspace', at: now() }],
    sessions: []
  };
}

export class Store {
  constructor(file = process.env.DATA_FILE || defaultFile) { this.file = file; this.data = null; this.writeChain = Promise.resolve(); }
  async init() {
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    try { this.data = JSON.parse(await fs.promises.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; this.data = seed(); await this.persist(); }
    return this.data;
  }
  async persist() {
    this.data.meta.updatedAt = now();
    const tmp = `${this.file}.${process.pid}.tmp`;
    this.writeChain = this.writeChain.then(async () => { await fs.promises.writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 }); await fs.promises.rename(tmp, this.file); });
    return this.writeChain;
  }
  async mutate(fn) { const result = await fn(this.data); await this.persist(); return result; }
  snapshot() { return structuredClone(this.data); }
}

export { seed };
