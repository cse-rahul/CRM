-- Products and price books are catalogue data: anyone whose profile can view them sees every record.
-- The access layer enforces this; store it too so the profile editor shows what applies.
UPDATE "ProfileModulePermission"
SET "viewScope" = 'ALL'
WHERE "module" IN ('PRODUCT', 'PRICE_BOOK') AND "canView" AND "viewScope" <> 'ALL';
