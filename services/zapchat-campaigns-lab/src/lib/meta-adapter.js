import { id, now } from './utils.js';

export class MockMetaAdapter {
  constructor() { this.mode = 'mock'; }
  async sendTemplate({ to, template, campaignId }) {
    const last = Number(String(to).slice(-1));
    if (last === 0) throw Object.assign(new Error('Número rejeitado pelo simulador'), { code: 'MOCK_INVALID_RECIPIENT', retryable: false });
    return { messageId: id('wamid_mock'), acceptedAt: now(), campaignId, template: template.name };
  }
}

export class CloudMetaAdapter {
  constructor(config = process.env) {
    this.mode = 'cloud'; this.token = config.META_ACCESS_TOKEN; this.phoneNumberId = config.META_PHONE_NUMBER_ID; this.version = config.META_GRAPH_VERSION || 'v27.0';
    if (config.META_ALLOWED !== 'true') throw new Error('Envio real bloqueado: META_ALLOWED precisa ser true');
    if (!this.token || !this.phoneNumberId) throw new Error('Credenciais Meta ausentes');
  }
  async sendTemplate({ to, template, parameters = [] }) {
    const response = await fetch(`https://graph.facebook.com/${this.version}/${this.phoneNumberId}/messages`, {
      method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: template.name, language: { code: template.language }, components: parameters.length ? [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text })) }] : undefined } }),
      signal: AbortSignal.timeout(15_000)
    });
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(payload.error?.message || 'Falha na Meta Cloud API'), { code: payload.error?.code, retryable: response.status >= 500 || response.status === 429 });
    return { messageId: payload.messages?.[0]?.id, acceptedAt: now() };
  }
}

export const makeMetaAdapter = () => process.env.META_MODE === 'cloud' ? new CloudMetaAdapter() : new MockMetaAdapter();
