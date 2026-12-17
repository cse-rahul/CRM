import { bearer, createWorld, type TestUser, type TestWorld } from './helpers';

let w: TestWorld;
let other: TestWorld;
let admin: TestUser;
let exec: TestUser;

const api = (path: string) => `/api/v1${path}`;
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dataUrl = (b: Buffer, type = 'image/png') => `data:${type};base64,${b.toString('base64')}`;

beforeAll(async () => {
  w = await createWorld();
  admin = await w.user({ role: 'ceo', profile: 'Administrator' });
  exec = await w.user({ role: 'ceo/sales/exec', profile: 'Sales Executive' });
});
afterAll(async () => { await w.close(); });

describe('organisation name and logo', () => {
  it('lets an administrator rename the organisation; others cannot', async () => {
    await w.http().patch(api('/admin/organisation')).set(bearer(exec)).send({ name: 'Hack' }).expect(403);
    await w.http().patch(api('/admin/organisation')).set(bearer(admin)).send({ name: ' ' }).expect(400);
    const r = await w.http().patch(api('/admin/organisation')).set(bearer(admin)).send({ name: '  Acme Infotech  ' }).expect(200);
    expect(r.body).toMatchObject({ name: 'Acme Infotech', slug: w.tenant.slug, logoUrl: null });
    const me = await w.http().get(api('/auth/me')).set(bearer(exec)).expect(200);
    expect(me.body.tenant).toMatchObject({ name: 'Acme Infotech', slug: w.tenant.slug, logoUrl: null });
  });

  it('stores a logo, serves it without a token, and removes it', async () => {
    const up = await w.http().put(api('/admin/organisation/logo')).set(bearer(admin)).send({ dataUrl: dataUrl(PNG) }).expect(200);
    expect(up.body.logoUrl).toMatch(new RegExp(`^/api/v1/branding/${w.tenant.tenantId}/logo\\?v=\\d+$`));
    expect((await w.http().get(api('/auth/me')).set(bearer(exec)).expect(200)).body.tenant.logoUrl).toBe(up.body.logoUrl);

    const img = await w.http().get(up.body.logoUrl).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(img.body as Buffer, PNG)).toBe(0);

    await w.http().delete(api('/admin/organisation/logo')).set(bearer(admin)).expect(200);
    await w.http().get(up.body.logoUrl).expect(404);
  });

  it('refuses files that are not PNG, JPG or WebP, whatever they claim to be', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const body of [{ dataUrl: dataUrl(svg, 'image/svg+xml') }, { dataUrl: dataUrl(svg) }, { dataUrl: 'not a data url' }]) {
      const r = await w.http().put(api('/admin/organisation/logo')).set(bearer(admin)).send(body).expect(400);
      expect(r.body.details[0].path).toBe('logo');
    }
    const big = Buffer.concat([PNG, Buffer.alloc(513 * 1024)]);
    expect((await w.http().put(api('/admin/organisation/logo')).set(bearer(admin)).send({ dataUrl: dataUrl(big) }).expect(400)).body.message).toMatch(/512 KB/);
    await w.http().put(api('/admin/organisation/logo')).set(bearer(exec)).send({ dataUrl: dataUrl(PNG) }).expect(403);
  });

  it("keeps each organisation's logo to itself", async () => {
    other = await createWorld();
    const otherAdmin = await other.user({ role: 'ceo', profile: 'Administrator' });
    await other.http().put(api('/admin/organisation/logo')).set(bearer(otherAdmin)).send({ dataUrl: dataUrl(PNG) }).expect(200);
    await w.http().get(api('/admin/organisation')).set(bearer(admin)).expect(200).expect((r) => expect(r.body.logoUrl).toBeNull());
    await other.close();
  });
});
