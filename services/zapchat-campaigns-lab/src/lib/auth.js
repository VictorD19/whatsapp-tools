import crypto from 'node:crypto';
import { id, now, safeEqual, sha256 } from './utils.js';

const SCRYPT = { N: 16384, r: 8, p: 1 };
export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT).toString('hex');
  return `scrypt$${salt}$${derived}`;
}
export function verifyPassword(password, encoded) {
  const [type, salt, expected] = String(encoded || '').split('$');
  if (type !== 'scrypt' || !salt || !expected) return false;
  return safeEqual(crypto.scryptSync(password, salt, 64, SCRYPT).toString('hex'), expected);
}
export function createSession(data, user, companyId) {
  const token = crypto.randomBytes(32).toString('base64url');
  data.sessions.push({ id: id('ses'), tokenHash: sha256(token), userId: user.id, companyId, expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(), createdAt: now() });
  return token;
}
export function authenticate(data, req) {
  const raw = req.headers.authorization || '';
  const token = raw.startsWith('Bearer ') ? raw.slice(7) : '';
  if (!token) return null;
  const session = data.sessions.find(s => s.tokenHash === sha256(token) && Date.parse(s.expiresAt) > Date.now());
  if (!session) return null;
  const user = data.users.find(u => u.id === session.userId && u.active);
  const company = data.companies.find(c => c.id === session.companyId && user?.companyIds.includes(c.id));
  return user && company ? { user, company, session } : null;
}
export const can = (auth, permission) => {
  const matrix = {
    owner: ['*'], admin: ['contacts.write', 'templates.write', 'campaigns.write', 'reports.read', 'settings.write'],
    operator: ['contacts.write', 'campaigns.write', 'reports.read'], analyst: ['reports.read']
  };
  const grants = matrix[auth?.user?.role] || [];
  return grants.includes('*') || grants.includes(permission);
};
