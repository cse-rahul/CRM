import { z } from 'zod';
import { zUuid } from '../../core/validation/zod';

export const CreateEntity = z
  .object({
    code: z.string().regex(/^[A-Z0-9]{1,4}$/, 'Use 1–4 capital letters or digits, e.g. MH'),
    legalName: z.string().trim().min(1).max(200),
    tradeName: z.string().trim().max(200).optional(),
    gstin: z.string(),
    addressLine1: z.string().trim().min(1).max(200),
    addressLine2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(1).max(100),
    pincode: z.string().regex(/^\d{6}$/),
    email: z.string().email().optional(),
    phone: z.string().max(30).optional(),
    einvoiceEnabled: z.boolean().optional(),
    ewayBillEnabled: z.boolean().optional(),
    turnoverAbove10Cr: z.boolean().optional(),
    lutNumber: z.string().max(50).optional(),
    lutValidFrom: z.coerce.date().optional(),
    lutValidTo: z.coerce.date().optional(),
  })
  .strict();
export type CreateEntity = z.infer<typeof CreateEntity>;

/** GSTIN and code are fixed once created: documents already carry them. */
export const UpdateEntity = CreateEntity.omit({ gstin: true, code: true }).partial().extend({ isActive: z.boolean().optional() }).strict();
export type UpdateEntity = z.infer<typeof UpdateEntity>;

export const SetUsers = z.object({ userIds: z.array(zUuid).max(1000) }).strict();

export const UpsertSeries = z
  .object({
    entityId: zUuid,
    docType: z.enum(['QUOTE', 'SALES_ORDER', 'INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'RECEIPT', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'DELIVERY_CHALLAN', 'PROFORMA_INVOICE']),
    fyStartYear: z.number().int().min(2017).max(2100),
    format: z.string().min(1).max(40),
  })
  .strict();
