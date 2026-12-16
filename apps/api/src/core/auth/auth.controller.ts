import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { Public, RequireSystemPermission } from '../access/decorators';
import { ZodPipe } from '../validation/zod';
import { AuthService } from './auth.service';

const LoginBody = z.object({
  tenant: z.string().min(1).default('default'),
  email: z.string().email(),
  password: z.string().min(1).max(200),
  totp: z.string().regex(/^\d{6}$/).optional(),
});
const RefreshBody = z.object({ refreshToken: z.string().min(10).max(500) });
const ChangePasswordBody = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(200) });
const CodeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const ApiKeyBody = z.object({ name: z.string().min(1).max(100), expiresAt: z.coerce.date().optional() });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>) {
    return this.auth.login(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body(new ZodPipe(RefreshBody)) body: z.infer<typeof RefreshBody>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  logout() {
    return this.auth.logout();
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
