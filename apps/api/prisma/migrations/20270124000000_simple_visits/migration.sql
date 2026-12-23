-- Visits stay simple: a meeting records whom the salesperson met and why (purpose, outcome, next action). The
-- on-site check-in, field days, kilometres and conveyance claims are taken out.

ALTER TABLE "FieldDay" DROP CONSTRAINT IF EXISTS "FieldDay_claimId_fkey";
ALTER TABLE "Meeting" DROP CONSTRAINT IF EXISTS "Meeting_fieldDayId_fkey";
DROP TABLE IF EXISTS "ConveyanceClaim";
DROP TABLE IF EXISTS "FieldDay";

DROP INDEX IF EXISTS "Meeting_tenantId_checkInAt_idx";
ALTER TABLE "Meeting"
  DROP COLUMN IF EXISTS "checkInAt", DROP COLUMN IF EXISTS "checkInLat", DROP COLUMN IF EXISTS "checkInLng",
  DROP COLUMN IF EXISTS "checkInAccuracy", DROP COLUMN IF EXISTS "checkInDistance", DROP COLUMN IF EXISTS "onSite",
  DROP COLUMN IF EXISTS "checkOutAt", DROP COLUMN IF EXISTS "checkOutLat", DROP COLUMN IF EXISTS "checkOutLng",
  DROP COLUMN IF EXISTS "fieldDayId";
ALTER TABLE "Account" DROP CONSTRAINT IF EXISTS "Account_geo_check";
ALTER TABLE "Account" DROP COLUMN IF EXISTS "geoLat", DROP COLUMN IF EXISTS "geoLng";
ALTER TABLE "User" DROP COLUMN IF EXISTS "locationConsentAt";
ALTER TABLE "OrgSettings" DROP CONSTRAINT IF EXISTS "OrgSettings_geofence_check";
ALTER TABLE "OrgSettings" DROP COLUMN IF EXISTS "geofenceMeters", DROP COLUMN IF EXISTS "conveyanceRates";

-- The purposes as the sales team writes them.
UPDATE "Meeting" SET "visitPurpose" = CASE "visitPurpose"
  WHEN 'General meeting' THEN 'General Meeting'
  WHEN 'Future requirement' THEN 'Future Requirement'
  WHEN 'Payment follow-up' THEN 'Payment Follow-up'
  WHEN 'Contract renewal discussion' THEN 'Contract Renewal Discussion'
  WHEN 'Training / user adoption' THEN 'Training / User Adoption'
  WHEN 'Product demo / presentation' THEN 'Product Demo / Presentation'
  WHEN 'Customer support / issue resolution' THEN 'Customer Support / Issue Resolution'
  WHEN 'Sales negotiation / deal closure' THEN 'Sales Negotiation / Deal Closure'
  ELSE "visitPurpose" END
WHERE "visitPurpose" IS NOT NULL;
-- An organisation that has not changed the purpose list gets the new spelling (its saved copy is the old default).
DELETE FROM "PicklistSet" WHERE "key" = 'visitPurpose' AND "values" = ARRAY[
  'Demo / POC', 'General meeting', 'Future requirement', 'Payment follow-up', 'Contract renewal discussion', 'Training / user adoption',
  'Product demo / presentation', 'Customer support / issue resolution', 'Sales negotiation / deal closure'
]::text[];
