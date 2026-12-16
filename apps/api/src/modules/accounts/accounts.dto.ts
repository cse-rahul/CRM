import { GST_STATES } from '@crm/gst';
import { z } from 'zod';
import { zAmount, zGstin, zUuid } from '../../core/validation/zod';

const Address = z.object({
  line1: z.string().max(200),
  line2: z.string().max(200).optional(),
  city: z.string().max(100),
  stateCode: z.string().refine((c) => c in GST_STATES, 'Unknown GST state code'),
  pincode: z.string().regex(/^\d{6}$/),
  country: z.string().length(2).default('IN'),
});

const base = {
  name: z.string().trim().min(1).max(200),
  gstin: zGstin.nullable().optional(),
  pan: z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/).nullable().optional(),
  industry: z.string().max(100).nullable().optional(),
  website: z.string().url().max(300).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  billingStateCode: z.string().refine((c) => c in GST_STATES, 'Unknown GST state code').nullable().optional(),
  billingAddress: Address.nullable().optional(),
  shippingAddress: Address.nullable().optional(),
  creditLimit: zAmount.nullable().optional(),
  ownerId: zUuid.optional(),
  territoryId: zUuid.nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
};

export const CreateAccount = z.object(base).strict();
export type CreateAccount = z.infer<typeof CreateAccount>;

export const UpdateAccount = z.object(base).partial().strict();
export type UpdateAccount = z.infer<typeof UpdateAccount>;
