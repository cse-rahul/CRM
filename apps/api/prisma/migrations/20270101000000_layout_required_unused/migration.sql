-- Layouts can make standard fields mandatory and take fields off the layout (Unused items).
ALTER TABLE "ModuleLayout" ADD COLUMN "requiredFields" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ModuleLayout" ADD COLUMN "unusedFields" TEXT[] DEFAULT ARRAY[]::TEXT[];
