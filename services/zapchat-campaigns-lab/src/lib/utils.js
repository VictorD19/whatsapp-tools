import crypto from 'node:crypto';

export const id = (prefix = 'id') => `${prefix}_${crypto.randomUUID()}`;
export const now = () => new Date().toISOString();
export const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
export const normalizePhone = value => String(value || '').replace(/\D/g, '');
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
export const json = (res, status, payload, headers = {}) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
};
export async function readBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Payload excede o limite'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  let data = {};
  if (raw.length) {
    try { data = JSON.parse(raw.toString('utf8')); }
    catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
  }
  return { raw, data };
}
export const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
