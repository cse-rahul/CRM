import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public, RequireSystemPermission } from '../access/decorators';
import { ZodPipe } from '../validation/zod';
import { AppError } from '../errors/app-error';
import { AuthService, type TokenPair } from './auth.service';

const LoginBody = z.object({
  /** Optional: needed only when the email belongs to more than one organisation. */
  tenant: z.string().min(1).optional(),
  email: z.string().email(),
  password: z.string().min(1).max(200),
  totp: z.string().regex(/^\d{6}$/).optional(),
});
const RefreshBody = z.object({ refreshToken: z.string().min(10).max(500).optional() });

/**
 * Browsers send X-Token-Transport: cookie. Their refresh token then travels only in an httpOnly,
 * SameSite=Strict cookie scoped to /api/v1/auth, so page scripts (and any XSS) can never read it.
 * Other API clients get it in the JSON body as before.
 */
const REFRESH_COOKIE = 'crm_rt';
const COOKIE_PATH = '/api/v1/auth';

function wantsCookie(req: Request): boolean {
  return req.header('x-token-transport') === 'cookie';
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.header('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function deliver(req: Request, res: Response, pair: TokenPair) {
  if (!wantsCookie(req)) return pair;
  res.cookie(REFRESH_COOKIE, pair.refreshToken, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: COOKIE_PATH,
    maxAge: pair.refreshExpiresIn * 1000,
  });
  const { refreshToken: _omit, ...rest } = pair;
  return rest;
}
const ChangePasswordBody = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(200) });
const CodeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const ApiKeyBody = z.object({ name: z.string().min(1).max(100), expiresAt: z.coerce.date().optional() });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return deliver(req, res, await this.auth.login(body));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body(new ZodPipe(RefreshBody)) body: z.infer<typeof RefreshBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = body.refreshToken ?? readCookie(req, REFRESH_COOKIE);
    if (!token) throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Session expired, please log in again');
    try {
      return deliver(req, res, await this.auth.refresh(token));
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
      throw e;
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
    await this.auth.logout();
  }

  @Get('me')
  me() {
    return this.auth.me();
  }

  @Post('change-password')
  @HttpCode(204)
  changePassword(@Body(new ZodPipe(ChangePasswordBody)) body: z.infer<typeof ChangePasswordBody>) {
    return this.auth.changePassword(body.currentPassword, body.newPassword);
  }

  @Post('2fa/setup')
  setupTotp() {
    return this.auth.setupTotp();
  }

  @Post('2fa/enable')
  @HttpCode(204)
  enableTotp(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>) {
    return this.auth.enableTotp(body.code);
  }

  @Post('2fa/disable')
  @HttpCode(204)
  disableTotp(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>) {
    return this.auth.disableTotp(body.code);
  }
}

@Controller('api-keys')
@RequireSystemPermission('api_keys.manage')
export class ApiKeysController {
  constructor(private readonly auth: AuthService) {}

  /** The key is shown once; only its hash is stored. A key acts with its owner's permissions. */
  @Post()
  create(@Body(new ZodPipe(ApiKeyBody)) body: z.infer<typeof ApiKeyBody>) {
    return this.auth.createApiKey(body.name, body.expiresAt);
  }

  @Get()
  list() {
    return this.auth.listApiKeys();
  }

  @Delete(':id')
  @HttpCode(204)
  revoke(@Param('id', ParseUUIDPipe) id: string) {
    return this.auth.revokeApiKey(id);
  }
}
