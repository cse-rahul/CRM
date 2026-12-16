import jwt from 'jsonwebtoken';
import { config } from '../../config';
import { randomToken, sha256 } from '../crypto/crypto';

export interface AccessClaims {
  sub: string; // user id
  tid: string; // tenant id
  sid: string; // session id
}

export function signAccessToken(claims: AccessClaims, minutes: number): string {
  return jwt.sign({ ...claims, typ: 'access' }, config().JWT_ACCESS_SECRET, { algorithm: 'HS256', expiresIn: minutes * 60 });
}

export function verifyAccessToken(token: string): AccessClaims | null {
  try {
    const payload = jwt.verify(token, config().JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    if (typeof payload !== 'object' || payload.typ !== 'access') return null;
    const { sub, tid, sid } = payload as Record<string, unknown>;
    if (typeof sub !== 'string' || typeof tid !== 'string' || typeof sid !== 'string') return null;
    return { sub, tid, sid };
  } catch {
    return null;
  }
}

/**
 * Opaque tokens carry the tenant id in front so the server can set the tenant before looking them up
 * under row-level security: '<tenantId>.<secret>'. Only the SHA-256 of the whole token is stored.
 */
export function newOpaqueToken(tenantId: string, prefix = ''): { token: string; hash: string } {
  const token = `${prefix}${tenantId}.${randomToken(32)}`;
  return { token, hash: sha256(token) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tenantOfOpaqueToken(token: string, prefix = ''): string | null {
  if (!token.startsWith(prefix)) return null;
  const tenantId = token.slice(prefix.length).split('.')[0] ?? '';
  return UUID.test(tenantId) ? tenantId : null;
}

export const API_KEY_PREFIX = 'crm_';
