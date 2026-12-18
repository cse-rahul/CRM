-- A unit is a name (Nos, Users, Licences), never a number: a "1" in it showed next to every quantity as "5 1".
-- Clear numeric units on products and on lines that can still change; lines of issued invoices stay as issued
-- (the app hides a numeric unit when it shows them).
UPDATE "Product" SET "unit" = NULL WHERE "unit" ~ '^\s*[0-9.,]+\s*$';
UPDATE "QuoteLine" SET "unit" = NULL WHERE "unit" ~ '^\s*[0-9.,]+\s*$';
UPDATE "SalesOrderLine" SET "unit" = NULL WHERE "unit" ~ '^\s*[0-9.,]+\s*$';
UPDATE "PurchaseOrderLine" SET "unit" = NULL WHERE "unit" ~ '^\s*[0-9.,]+\s*$';
UPDATE "InvoiceLine" l SET "unit" = NULL
  FROM "Invoice" i
  WHERE i."id" = l."invoiceId" AND i."status" = 'Draft' AND l."unit" ~ '^\s*[0-9.,]+\s*$';
