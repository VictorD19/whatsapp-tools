import { id, now, normalizePhone, clamp } from './utils.js';

export class CampaignService {
  constructor(store, adapter) { this.store = store; this.adapter = adapter; this.timer = null; this.running = false; }
  estimate(data, companyId, templateId, contactIds) {
    const template = data.templates.find(t => t.id === templateId && t.companyId === companyId);
    if (!template) throw Object.assign(new Error('Template não encontrado'), { status: 404 });
    const eligible = data.contacts.filter(c => c.companyId === companyId && contactIds.includes(c.id) && c.consent.status === 'granted' && !c.blocked && normalizePhone(c.phone).length >= 10);
    return { template, eligible, count: eligible.length, cost: Number((eligible.length * template.costPerMessage).toFixed(4)) };
  }
  async create(auth, input) {
    const data = this.store.data;
    const list = data.lists.find(l => l.id === input.listId && l.companyId === auth.company.id);
    if (!list) throw Object.assign(new Error('Lista não encontrada'), { status: 404 });
    const estimate = this.estimate(data, auth.company.id, input.templateId, list.contactIds);
    if (estimate.template.status !== 'APPROVED') throw Object.assign(new Error('Somente templates aprovados podem ser usados'), { status: 409 });
    const limit = clamp(input.budgetLimit, 0, 1_000_000);
    if (estimate.cost > limit) throw Object.assign(new Error('Estimativa excede o limite desta campanha'), { status: 409 });
    if (auth.company.spentThisMonth + estimate.cost > auth.company.monthlyBudget) throw Object.assign(new Error('Orçamento mensal da empresa seria excedido'), { status: 409 });
    const scheduled = input.scheduleAt && Date.parse(input.scheduleAt) > Date.now();
    const campaign = { id: id('camp'), companyId: auth.company.id, name: String(input.name || '').trim(), templateId: input.templateId, listId: input.listId, status: scheduled ? 'scheduled' : 'queued', scheduleAt: scheduled ? new Date(input.scheduleAt).toISOString() : null, budgetLimit: limit, estimatedCost: estimate.cost, counts: { queued: estimate.count, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0 }, createdBy: auth.user.id, createdAt: now() };
    if (!campaign.name) throw Object.assign(new Error('Informe o nome da campanha'), { status: 400 });
    await this.store.mutate(db => {
      db.campaigns.push(campaign);
      for (const contact of estimate.eligible) {
        const dedupeKey = `${campaign.id}:${contact.id}:${estimate.template.id}`;
        if (!db.jobs.some(j => j.dedupeKey === dedupeKey)) db.jobs.push({ id: id('job'), companyId: auth.company.id, campaignId: campaign.id, contactId: contact.id, templateId: estimate.template.id, dedupeKey, status: 'pending', attempts: 0, availableAt: campaign.scheduleAt || now(), lockedAt: null, createdAt: now() });
      }
      db.audit.push({ id: id('audit'), actorId: auth.user.id, companyId: auth.company.id, action: 'campaign.created', target: campaign.id, at: now() });
    });
    return campaign;
  }
  async recoverMockQueue() {
    if (this.adapter.mode !== 'mock') return;
    const interrupted = this.store.data.jobs.filter(job => job.status === 'processing');
    const runningCampaigns = this.store.data.campaigns.filter(campaign => campaign.status === 'running');
    if (interrupted.length) {
      await this.store.mutate(() => {
        for (const job of interrupted) {
          job.status = 'pending';
          job.lockedAt = null;
        }
      });
    }
    for (const campaign of runningCampaigns) await this.reconcileCampaign(campaign.id);
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick().catch(console.error), 1000); this.timer.unref(); void this.tick(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const job = this.store.data.jobs.find(j => ['pending', 'retry'].includes(j.status) && Date.parse(j.availableAt) <= Date.now());
      if (!job) return;
      await this.store.mutate(db => { const row = db.jobs.find(j => j.id === job.id); row.status = 'processing'; row.lockedAt = now(); row.attempts += 1; const camp = db.campaigns.find(c => c.id === row.campaignId); if (camp.status !== 'canceled') camp.status = 'running'; });
      const db = this.store.data;
      const current = db.jobs.find(j => j.id === job.id);
      const campaign = db.campaigns.find(c => c.id === current.campaignId);
      const contact = db.contacts.find(c => c.id === current.contactId);
      const template = db.templates.find(t => t.id === current.templateId);
      if (campaign.status === 'canceled' || contact.blocked || contact.consent.status !== 'granted') { await this.finishJob(current, 'skipped'); return; }
      if (db.deliveries.some(d => d.campaignId === campaign.id && d.contactId === contact.id)) { await this.finishJob(current, 'duplicate'); return; }
      try {
        const result = await this.adapter.sendTemplate({ to: contact.phone, template, campaignId: campaign.id, parameters: [contact.name.split(' ')[0], new Date().toLocaleDateString('pt-BR')] });
        await this.store.mutate(state => {
          const row = state.jobs.find(j => j.id === current.id); row.status = 'done'; row.finishedAt = now();
          state.deliveries.push({ id: id('dlv'), campaignId: campaign.id, contactId: contact.id, status: 'sent', providerMessageId: result.messageId, cost: template.costPerMessage, updatedAt: now() });
          const camp = state.campaigns.find(c => c.id === campaign.id); camp.counts.sent += 1;
          const company = state.companies.find(c => c.id === campaign.companyId); company.spentThisMonth = Number((company.spentThisMonth + template.costPerMessage).toFixed(4));
        });
      } catch (error) {
        await this.store.mutate(state => { const row = state.jobs.find(j => j.id === current.id); if (error.retryable && row.attempts < 3) { row.status = 'retry'; row.availableAt = new Date(Date.now() + row.attempts * 5000).toISOString(); } else { row.status = 'failed'; row.lastError = error.code || 'SEND_FAILED'; state.campaigns.find(c => c.id === campaign.id).counts.failed += 1; } });
      }
      await this.reconcileCampaign(campaign.id);
    } finally { this.running = false; }
  }
  async finishJob(job, status) { await this.store.mutate(db => { const row = db.jobs.find(j => j.id === job.id); row.status = status; row.finishedAt = now(); }); await this.reconcileCampaign(job.campaignId); }
  async reconcileCampaign(campaignId) {
    await this.store.mutate(db => {
      const campaign = db.campaigns.find(item => item.id === campaignId);
      const jobs = db.jobs.filter(job => job.campaignId === campaignId);
      if (campaign && campaign.status !== 'canceled' && jobs.length && jobs.every(job => ['done', 'failed', 'skipped', 'duplicate'].includes(job.status))) campaign.status = 'completed';
    });
  }
}
