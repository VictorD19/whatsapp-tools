import crypto from 'node:crypto';
import { id, now, safeEqual, sha256 } from './utils.js';

export function verifyMetaSignature(rawBody, signature, secret) {
  if (!signature || !secret || !signature.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return safeEqual(expected, signature);
}

const rank = { sent: 1, delivered: 2, read: 3, replied: 4, failed: 5 };
export async function processWebhook(store, payload) {
  await store.mutate(db => {
    const eventId = payload.entry?.[0]?.id || 'unknown';
    const payloadHash = sha256(JSON.stringify(payload));
    if (db.webhookEvents.some(e => e.externalId === eventId && e.payloadHash === payloadHash)) return;
    db.webhookEvents.push({ id: id('wh'), externalId: eventId, payloadHash, receivedAt: now() });
    const changes = payload.entry?.flatMap(e => e.changes || []) || [];
    for (const change of changes) {
      const value = change.value || {};
      for (const status of value.statuses || []) {
        const delivery = db.deliveries.find(d => d.providerMessageId === status.id);
        if (delivery && (rank[status.status] || 0) >= (rank[delivery.status] || 0)) {
          const previous = delivery.status; delivery.status = status.status; delivery.updatedAt = now();
          const campaign = db.campaigns.find(c => c.id === delivery.campaignId);
          if (campaign && previous !== status.status && campaign.counts[status.status] !== undefined) campaign.counts[status.status] += 1;
        }
      }
      for (const message of value.messages || []) {
        if (message.type !== 'text') continue;
        const phone = message.from;
        const contact = db.contacts.find(c => c.phone.endsWith(phone.slice(-10)));
        const delivery = contact && db.deliveries.filter(d => d.contactId === contact.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (delivery && delivery.status !== 'replied') { delivery.status = 'replied'; delivery.updatedAt = now(); const camp = db.campaigns.find(c => c.id === delivery.campaignId); if (camp) camp.counts.replied += 1; }
        if (contact && /^(sair|parar|cancelar)$/i.test(message.text?.body?.trim() || '')) { contact.blocked = true; contact.consent = { status: 'revoked', source: 'whatsapp_reply', capturedAt: now() }; }
      }
    }
    db.webhookEvents = db.webhookEvents.filter(e => Date.parse(e.receivedAt) > Date.now() - 7 * 86400_000);
  });
}
