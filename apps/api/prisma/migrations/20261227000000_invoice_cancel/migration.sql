-- Cancelling an invoice: licences it added are taken back with a REVERSAL row; changes still waiting are voided.

ALTER TABLE "SubscriptionChange" ADD COLUMN "voidedAt" TIMESTAMP(3);

ALTER TABLE "SubscriptionChange" DROP CONSTRAINT "SubscriptionChange_type_check";
ALTER TABLE "SubscriptionChange" ADD CONSTRAINT "SubscriptionChange_type_check" CHECK ("type" IN ('NEW', 'ADD_SEATS', 'RENEWAL', 'REVERSAL'));
ALTER TABLE "SubscriptionChange" ADD CONSTRAINT "SubscriptionChange_void_check" CHECK ("voidedAt" IS NULL OR "appliedAt" IS NULL);

-- The ledger stays append-only: the app may only mark a change applied or voided.
GRANT UPDATE ("voidedAt") ON "SubscriptionChange" TO crm_app;
