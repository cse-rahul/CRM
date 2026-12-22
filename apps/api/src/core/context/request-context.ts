import { AsyncLocalStorage } from 'node:async_hooks';

export type ActorType = 'USER' | 'API_KEY' | 'SYSTEM' | 'IMPORT';

/** The authenticated caller. Filled by AuthGuard. */
export interface Principal {
  tenantId: string;
  userId: string;
  actorType: ActorType;
  /** Present for interactive logins; absent for API keys. */
  sessionId?: string;
  profileId: string;
  rolePath: string;
  /** The role shares data with peers: users in the same role see each other's records (subordinates scope). */
  shareWithPeers?: boolean;
  systemPermissions: string[];
  /** The organisation's trial or subscription has ended: it can read and export, not write (AuthGuard). */
  subscriptionExpired?: boolean;
}

export interface RequestState {
  requestId: string;
  ip?: string;
  userAgent?: string;
  /** Set before authentication only for flows that know the tenant (login, refresh). */
  tenantId?: string;
  principal?: Principal;
  /** Per-request caches (permissions, scope inputs). */
  cache: Map<string, unknown>;
}

const storage = new AsyncLocalStorage<RequestState>();

/** Request-scoped context carried through async calls: tenant, user, IP and request id. */
export const RequestContext = {
  run<T>(state: Omit<RequestState, 'cache'>, fn: () => T): T {
    return storage.run({ ...state, cache: new Map() }, fn);
  },

  get(): RequestState | undefined {
    return storage.getStore();
  },

  require(): RequestState {
    const s = storage.getStore();
    if (!s) throw new Error('No request context');
    return s;
  },

  principal(): Principal {
    const p = storage.getStore()?.principal;
    if (!p) throw new Error('No authenticated principal in context');
    return p;
  },

  tenantId(): string | undefined {
    const s = storage.getStore();
    return s?.principal?.tenantId ?? s?.tenantId;
  },

  /** Drop a memoised value, after the request itself changed what it holds. */
  forget(key: string): void {
    storage.getStore()?.cache.delete(key);
  },

  /** Memoise a value for the rest of the request. */
  async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const s = storage.getStore();
    if (!s) return load();
    if (s.cache.has(key)) return s.cache.get(key) as T;
    const value = await load();
    s.cache.set(key, value);
    return value;
  },
};
