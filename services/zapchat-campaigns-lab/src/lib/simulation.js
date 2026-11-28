import { id, now } from './utils.js';

export function simulateCampaignOutcome(db, companyId, campaignId, actorId) {
  const campaign = db.campaigns.find(item => item.id === campaignId && item.companyId === companyId);
  if (!campaign) throw Object.assign(new Error('Campanha não encontrada'), { status: 404 });

  const deliveries = db.deliveries.filter(item =>
    item.campaignId === campaignId &&
    item.providerMessageId?.startsWith('wamid_mock_') &&
    ['sent', 'delivered', 'read', 'replied'].includes(item.status)
  );
  if (campaign.status !== 'completed' || !deliveries.length) {
    throw Object.assign(new Error('Aguarde a conclusão de pelo menos um disparo simulado.'), { status: 409 });
  }

  const at = now();
  let changed = false;
  for (const delivery of deliveries) {
    if (delivery.status === 'sent') campaign.counts.delivered += 1;
    if (['sent', 'delivered'].includes(delivery.status)) {
      campaign.counts.read += 1;
      delivery.status = 'read';
      delivery.updatedAt = at;
      changed = true;
    }
  }
  if (!deliveries.some(item => item.status === 'replied')) {
    deliveries[0].status = 'replied';
    deliveries[0].updatedAt = at;
    campaign.counts.replied += 1;
    changed = true;
  }
  if (changed) db.audit.push({ id: id('audit'), actorId, companyId, action: 'campaign.simulated', target: campaignId, at });
  return campaign.counts;
}
