import { SetMetadata } from '@nestjs/common';
import type { ModuleAction, ModuleName, SystemPermission } from './catalog';

export const PUBLIC_KEY = 'crm:public';
export const MODULE_PERMISSION_KEY = 'crm:module-permission';
export const SYSTEM_PERMISSION_KEY = 'crm:system-permission';

/** No authentication (login, refresh, health). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Layer 2: the caller's profile must allow this action on this module. */
export const RequirePermission = (module: ModuleName, action: ModuleAction) =>
  SetMetadata(MODULE_PERMISSION_KEY, { module, action });

/** Layer 3: the caller's profile must hold this system permission. */
export const RequireSystemPermission = (permission: SystemPermission) => SetMetadata(SYSTEM_PERMISSION_KEY, permission);
