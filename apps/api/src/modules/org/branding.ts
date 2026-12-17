import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Public, RequireSystemPermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { ZodPipe } from '../../core/validation/zod';

export const MAX_LOGO_BYTES = 512 * 1024;

/** Where the browser loads an organisation's logo; the version busts caches after a change. */
export function logoUrl(t: { id: string; logoUpdatedAt: Date | null }): string | null {
  return t.logoUpdatedAt ? `/api/v1/branding/${t.id}/logo?v=${t.logoUpdatedAt.getTime()}` : null;
}

/** The image type from its first bytes. The declared type is not trusted. SVG is refused: it can carry script. */
export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const OrgBody = z.object({ name: z.string().trim().min(2, 'Enter at least 2 characters').max(80) }).strict();
type OrgBody = z.infer<typeof OrgBody>;
const LogoBody = z.object({ dataUrl: z.string().max(800_000) }).strict();
type LogoBody = z.infer<typeof LogoBody>;

const bad = (message: string) => AppError.badRequest('VALIDATION_FAILED', message, [{ path: 'logo', message }]);

/** The organisation's name and logo. The product name (Nimit360) is not configurable. */
@Injectable()
export class BrandingService {
  constructor(private readonly db: DatabaseService) {}

  private tenantId() {
    return RequestContext.principal().tenantId;
  }

  async get() {
    const t = await this.db.tx((tx) => tx.tenant.findUniqueOrThrow({ where: { id: this.tenantId() }, select: { id: true, slug: true, name: true, logoUpdatedAt: true } }));
    return { id: t.id, slug: t.slug, name: t.name, logoUrl: logoUrl(t), maxLogoBytes: MAX_LOGO_BYTES };
  }

  async update(body: OrgBody) {
    await this.db.tx((tx) => tx.tenant.update({ where: { id: this.tenantId() }, data: { name: body.name } }));
    return this.get();
  }

  async setLogo(body: LogoBody) {
    const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(body.dataUrl);
    if (!m) throw bad('Upload a PNG, JPG or WebP image');
    const data = Buffer.from(m[2]!, 'base64');
    if (!data.length) throw bad('The image is empty');
    if (data.length > MAX_LOGO_BYTES) throw bad(`The logo must be at most ${MAX_LOGO_BYTES / 1024} KB`);
    const mimeType = sniffImage(data);
    if (!mimeType) throw bad('Upload a PNG, JPG or WebP image');
    const tenantId = this.tenantId();
    await this.db.tx(async (tx) => {
      await tx.tenantLogo.upsert({ where: { tenantId }, create: { tenantId, mimeType, data }, update: { mimeType, data } });
      await tx.tenant.update({ where: { id: tenantId }, data: { logoUpdatedAt: new Date() } });
    });
    return this.get();
  }

  async removeLogo() {
    const tenantId = this.tenantId();
    await this.db.tx(async (tx) => {
      await tx.tenantLogo.deleteMany({ where: { tenantId } });
      await tx.tenant.update({ where: { id: tenantId }, data: { logoUpdatedAt: null } });
    });
    return this.get();
  }

  /** Read outside a request's tenant: <img> tags carry no token. */
  logo(tenantId: string) {
    return this.db.tx((tx) => tx.tenantLogo.findUnique({ where: { tenantId } }), { tenantId });
  }
}

@Controller('admin/organisation')
export class BrandingAdminController {
  constructor(private readonly branding: BrandingService) {}

  @Get()
  @RequireSystemPermission('settings.manage')
  get() { return this.branding.get(); }

  @Patch()
  @RequireSystemPermission('settings.manage')
  update(@Body(new ZodPipe(OrgBody)) body: OrgBody) { return this.branding.update(body); }

  @Put('logo')
  @RequireSystemPermission('settings.manage')
  setLogo(@Body(new ZodPipe(LogoBody)) body: LogoBody) { return this.branding.setLogo(body); }

  @Delete('logo')
  @RequireSystemPermission('settings.manage')
  removeLogo() { return this.branding.removeLogo(); }
}

@Controller('branding')
export class BrandingPublicController {
  constructor(private readonly branding: BrandingService) {}

  @Public()
  @Get(':tenantId/logo')
  @HttpCode(200)
  async logo(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Res() res: Response) {
    const logo = await this.branding.logo(tenantId);
    if (!logo) throw AppError.notFound('No logo');
    res.set({
      'Content-Type': logo.mimeType,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-site',
    });
    res.send(Buffer.from(logo.data));
  }
}
