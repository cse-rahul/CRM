-- An online meeting has its platform and its link; a meeting or field visit has a place.
ALTER TABLE "Meeting" ADD COLUMN "onlinePlatform" TEXT;
ALTER TABLE "Meeting" ADD COLUMN "meetingLink" TEXT;

-- Online meetings that kept their call link as the location move it to the link.
UPDATE "Meeting" SET "meetingLink" = "location", "location" = NULL
WHERE "meetingType" = 'Online' AND "location" ~* '^https?://';
