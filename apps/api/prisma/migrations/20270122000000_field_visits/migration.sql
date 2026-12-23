-- Field visits (DSR). A meeting of type "Field visit" has a purpose, an outcome and a next step, and is checked in
-- and out on site: location and accuracy from the phone, the time from the server, the distance from the customer's
-- saved location. A field day starts at the office or at home and ends at day end; its road kilometres run from the
-- start through each check-in to the end.

ALTER TABLE "Meeting" ADD COLUMN "meetingType" TEXT NOT NULL DEFAULT 'Meeting';
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_meetingType_check" CHECK ("meetingType" IN ('Meeting', 'Field visit', 'Online'));
ALTER TABLE "Meeting" ADD COLUMN "visitPurpose" TEXT;
ALTER TABLE "Meeting" ADD COLUMN "outcome" TEXT;
ALTER TABLE "Meeting" ADD COLUMN "nextAction" TEXT;
ALTER TABLE "Meeting" ADD COLUMN "followUpDate" DATE;
ALTER TABLE "Meeting" ADD COLUMN "checkInAt" TIMESTAMP(3);
ALTER TABLE "Meeting" ADD COLUMN "checkInLat" DOUBLE PRECISION;
ALTER TABLE "Meeting" ADD COLUMN "checkInLng" DOUBLE PRECISION;
ALTER TABLE "Meeting" ADD COLUMN "checkInAccuracy" INTEGER;
ALTER TABLE "Meeting" ADD COLUMN "checkInDistance" INTEGER;
ALTER TABLE "Meeting" ADD COLUMN "onSite" BOOLEAN;
ALTER TABLE "Meeting" ADD COLUMN "checkOutAt" TIMESTAMP(3);
ALTER TABLE "Meeting" ADD COLUMN "checkOutLat" DOUBLE PRECISION;
ALTER TABLE "Meeting" ADD COLUMN "checkOutLng" DOUBLE PRECISION;
ALTER TABLE "Meeting" ADD COLUMN "fieldDayId" UUID;
CREATE INDEX "Meeting_tenantId_checkInAt_idx" ON "Meeting" ("tenantId", "checkInAt") WHERE "checkInAt" IS NOT NULL;

ALTER TABLE "Account" ADD COLUMN "geoLat" DOUBLE PRECISION;
ALTER TABLE "Account" ADD COLUMN "geoLng" DOUBLE PRECISION;
ALTER TABLE "Account" ADD CONSTRAINT "Account_geo_check" CHECK (("geoLat" IS NULL) = ("geoLng" IS NULL) AND ("geoLat" IS NULL OR ("geoLat" BETWEEN -90 AND 90 AND "geoLng" BETWEEN -180 AND 180)));

-- The person agreed to share their location while working (DPDP Act notice and consent).
ALTER TABLE "User" ADD COLUMN "locationConsentAt" TIMESTAMP(3);

ALTER TABLE "OrgSettings" ADD COLUMN "geofenceMeters" INTEGER NOT NULL DEFAULT 300;
ALTER TABLE "OrgSettings" ADD CONSTRAINT "OrgSettings_geofence_check" CHECK ("geofenceMeters" BETWEEN 50 AND 5000);

CREATE TABLE "FieldDay" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "startFrom" TEXT NOT NULL,
    "vehicle" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "startLat" DOUBLE PRECISION NOT NULL,
    "startLng" DOUBLE PRECISION NOT NULL,
    "startAccuracy" INTEGER,
    "endAt" TIMESTAMP(3),
    "endLat" DOUBLE PRECISION,
    "endLng" DOUBLE PRECISION,
    "endAccuracy" INTEGER,
    -- Each leg: from, to, km and how it was measured (road route or straight-line estimate).
    "legs" JSONB NOT NULL DEFAULT '[]',
    "routeKm" DECIMAL(8,2),
    "routeSource" TEXT,
    -- Kilometres the person entered (an odometer reading), when they differ from the route.
    "manualKm" DECIMAL(8,2),
    "manualReason" TEXT,
    "notes" TEXT,
    "claimId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FieldDay_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FieldDay_startFrom_check" CHECK ("startFrom" IN ('Office', 'Home', 'Other')),
    CONSTRAINT "FieldDay_vehicle_check" CHECK ("vehicle" IN ('Two-wheeler', 'Four-wheeler', 'Public transport', 'Company vehicle')),
    CONSTRAINT "FieldDay_routeSource_check" CHECK ("routeSource" IS NULL OR "routeSource" IN ('ROAD', 'ESTIMATE')),
    CONSTRAINT "FieldDay_km_check" CHECK (coalesce("manualKm", 0) >= 0 AND coalesce("routeKm", 0) >= 0)
);
ALTER TABLE "FieldDay" ADD CONSTRAINT "FieldDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "FieldDay_tenantId_userId_day_key" ON "FieldDay"("tenantId", "userId", "day");
CREATE INDEX "FieldDay_tenantId_day_idx" ON "FieldDay"("tenantId", "day");
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_fieldDayId_fkey" FOREIGN KEY ("fieldDayId") REFERENCES "FieldDay"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "FieldDay" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FieldDay" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "FieldDay" USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "FieldDay" TO crm_app;
  END IF;
END $$;
