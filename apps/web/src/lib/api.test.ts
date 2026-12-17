import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, onSessionExpired, setAccessToken } from './api';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('api client', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    setAccessToken('old');
  });
  afterEach(async () => {
    // The shared refresh promise is released on the next tick.
    await new Promise((r) => setTimeout(r, 0));
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    setAccessToken(null);
  });

  const authHeader = (call: number) => (fetchMock.mock.calls[call]![1]!.headers as Record<string, string>).Authorization;

  it('sends the bearer token and query string', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await expect(api('/accounts', { query: { q: 'acme', cursor: undefined, limit: 10 } })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/accounts?q=acme&limit=10');
    expect(authHeader(0)).toBe('Bearer old');
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'TOKEN_EXPIRED', message: 'expired' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'new' }))
      .mockResolvedValueOnce(json(200, { id: 1 }));
    await expect(api('/accounts/1')).resolves.toEqual({ id: 1 });
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/v1/auth/refresh');
    expect(authHeader(2)).toBe('Bearer new');
  });

  it('signals session expiry when the refresh fails', async () => {
    const expired = vi.fn();
    onSessionExpired(expired);
    fetchMock
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'no' }))
      .mockResolvedValueOnce(json(401, { statusCode: 401, code: 'UNAUTHORIZED', message: 'no' }));
    await expect(api('/accounts')).rejects.toBeInstanceOf(ApiError);
    expect(expired).toHaveBeenCalledOnce();
  });

  it('does not try to refresh after a failed login', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Wrong email or password' }));
    await expect(api('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps validation details to field errors', () => {
    const zod = new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'x', details: [{ path: 'billingAddress.pincode', message: 'bad' }] });
    expect(zod.fieldErrors()).toEqual({ 'billingAddress.pincode': 'bad' });
    const cf = new ApiError({ statusCode: 400, code: 'CUSTOM_FIELD_INVALID', message: 'x', details: { errors: [{ field: 'segment', message: 'Choose one' }] } });
    expect(cf.fieldErrors()).toEqual({ 'customFields.segment': 'Choose one' });
    const ro = new ApiError({ statusCode: 400, code: 'FIELD_READ_ONLY', message: 'x', details: { fields: ['creditLimit'] } });
    expect(ro.fieldErrors()).toEqual({ creditLimit: 'You cannot change this field' });
  });

  it('turns non-JSON failures into a generic error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
    await expect(api('/health')).rejects.toMatchObject({ status: 502, code: 'HTTP_ERROR' });
  });
});
