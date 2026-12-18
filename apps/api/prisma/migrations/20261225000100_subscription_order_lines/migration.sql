-- Ledger rows remember the sales order line they came from. Licences sold before subscriptions existed were counted
-- when their order was confirmed; recording those order lines here keeps their later invoices from adding them again.
ALTER TABLE "SubscriptionChange" ADD COLUMN "orderLineId" UUID;
CREATE INDEX "SubscriptionChange_orderLineId_idx" ON "SubscriptionChange"("orderLineId");

-- The backfilled NEW rows: the original line and its own quantity.
UPDATE "SubscriptionChange" c
SET "orderLineId" = s."salesOrderLineId", "seatsDelta" = floor(l.quantity)::int, "seatsAfter" = floor(l.quantity)::int
FROM "Subscription" s JOIN "SalesOrderLine" l ON l.id = s."salesOrderLineId"
WHERE c."subscriptionId" = s.id AND c.type = 'NEW' AND c."invoiceLineId" IS NULL;

-- Confirmed add-on orders already counted in the backfill: one ADD_SEATS row each.
INSERT INTO "SubscriptionChange" (id, "tenantId", "subscriptionId", type, "seatsDelta", "effectiveDate", "prorationDays", "cycleDays", amount, "orderLineId", "appliedAt")
SELECT gen_random_uuid(), a."tenantId", s.id, 'ADD_SEATS', floor(a.quantity)::int, coalesce(a."serviceStart", ao."orderDate"),
  (a.prorata ->> 'days')::int, (a.prorata ->> 'periodDays')::int, a.taxable, a.id, now()
FROM "SalesOrderLine" a
JOIN "SalesOrder" ao ON ao.id = a."salesOrderId"
JOIN "Subscription" s ON s."salesOrderLineId" = a."parentLineId"
WHERE ao."deletedAt" IS NULL AND ao.status IN ('Confirmed', 'Delivered');
