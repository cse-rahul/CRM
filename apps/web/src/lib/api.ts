/**
 * Typed fetch client for /api/v1.
 *
 * The access token lives only in memory. The refresh token is an httpOnly cookie the browser sends to
 * /api/v1/auth (we ask for that with X-Token-Transport: cookie), so no script can read it. On a 401 the
 * client refreshes once (concurrent requests share the same refresh) and retries.
 */
export interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId?: string;

  constructor(body: ErrorBody) {
    super(body.message);
    this.status = body.statusCode;
    this.code = body.code;
    this.details = body.details;
    this.requestId = body.requestId;
  }

  /** Field → message, from VALIDATION_FAILED, CUSTOM_FIELD_INVALID and FIELD_READ_ONLY errors. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    const d = this.details as
      | { path: string; message: string }[]
      | { errors?: { field: string; message: string }[]; fields?: string[]; details?: { path: string; message: string }[] }
      | undefined;
    if (Array.isArray(d)) for (const e of d) out[e.path || '_'] = e.message;
    else if (d?.details) for (const e of d.details) out[e.path] = e.message;
    else if (d?.errors) for (const e of d.errors) out[`customFields.${e.field}`] = e.message;
    else if (d?.fields) for (const f of d.fields) out[f] = 'You cannot change this field';
    return out;
  }
}

const BASE = '/api/v1';
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onExpired: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function onSessionExpired(fn: () => void): void {
  onExpired = fn;
}

async function parse(res: Response): Promise<unknown> {
  if (res.status === 204) return undefined;
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toError(res: Response, body: unknown): ApiError {
  if (body && typeof body === 'object' && 'code' in body) return new ApiError(body as ErrorBody);
  return new ApiError({ statusCode: res.status, code: 'HTTP_ERROR', message: `Request failed (${res.status})` });
}

/** Exchange the refresh cookie for a new access token. Returns false when the session is over. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Token-Transport': 'cookie' },
        credentials: 'same-origin',
        body: '{}',
      });
      if (!res.ok) {
        accessToken = null;
        return false;
      }
      const body = (await res.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return true;
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Read the body as a Blob (files such as PDFs) instead of JSON. */
  blob?: boolean;
  /** Send this body as it is (a CSV text or a file's bytes), with its own Content-Type. */
  raw?: { data: string | ArrayBuffer | Blob; type: string };
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = new URL(`${BASE}${path}`, window.location.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  const send = () =>
    fetch(url.pathname + url.search, {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.raw ? { 'Content-Type': opts.raw.type } : opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        'X-Token-Transport': 'cookie',
        ...opts.headers,
      },
      credentials: 'same-origin',
      body: opts.raw ? opts.raw.data : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });

  let res = await send();
  if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh')) {
    if (await refreshSession()) {
      res = await send();
    } else {
      onExpired?.();
    }
  }
  if (opts.blob && res.ok) return (await res.blob()) as T;
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
  return body as T;
}

/** Download a file from the API (with the session's credentials) and save it under the given name. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const blob = await api<Blob>(path, { blob: true });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
