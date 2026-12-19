-- Users in a role may also see the records of others in the same role.
ALTER TABLE "Role" ADD COLUMN "shareWithPeers" BOOLEAN NOT NULL DEFAULT false;
