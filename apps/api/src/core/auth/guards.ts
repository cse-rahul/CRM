import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AccessService } from '../access/access.service';
import type { ModuleAction, ModuleName } from '../access/catalog';
import { MODULE_PERMISSION_KEY, PUBLIC_KEY, SYSTEM_PERMISSION_KEY } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { AppError } from '../errors/app-error';
import { AuthService } from './auth.service';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Layer 1: who is calling? JWT bearer token or X-API-Key, plus the IP allow-list. Global. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const apiKey = req.header('x-api-key');
    const bearer = /^Bearer (.+)$/i.exec(req.header('authorization') ?? '')?.[1];

    const principal = apiKey
      ? await this.auth.principalFromApiKey(apiKey)
      : bearer
        ? await this.auth.principalFromAccessToken(bearer)
        : null;
    if (!principal) throw AppError.unauthorized();
    RequestContext.require().principal = principal;
    // Trial or subscription over: reading and exporting go on; changes wait for an extension or a plan.
    // Signing out, passwords and 2FA (/auth) stay open.
    if (principal.subscriptionExpired && !READS.has(req.method) && !/\/auth\//.test(req.path)) {
      throw AppError.forbidden('SUBSCRIPTION_EXPIRED', 'Your organisation’s trial or subscription has ended. You can view and export your data; contact Nimit360 to continue adding and changing records');
    }
    return true;
  }
}

/** Layers 2 and 3: module and system permissions from route metadata. Global, runs after AuthGuard. */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly access: AccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const modulePerm = this.reflector.getAllAndOverride<{ module: ModuleName; action: ModuleAction }>(MODULE_PERMISSION_KEY, targets);
    const systemPerm = this.reflector.getAllAndOverride<string>(SYSTEM_PERMISSION_KEY, targets);
    if (modulePerm) await this.access.assertCan(modulePerm.module, modulePerm.action);
    if (systemPerm && !this.access.hasSystem(systemPerm)) {
      throw AppError.forbidden('SYSTEM_PERMISSION_REQUIRED', `This needs the ${systemPerm} permission`);
    }
    return true;
  }
}
