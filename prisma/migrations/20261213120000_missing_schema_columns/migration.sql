-- Adds the lead disposition columns that exist in schema.prisma but were never
-- created by a migration (production got them via `db push`). IF NOT EXISTS keeps
-- this a no-op where they are already present.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "lastDisposition" VARCHAR(50);
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "dispositionAt" TIMESTAMP(3);

-- Soft-delete / audit columns likewise present in schema.prisma with no migration.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "deletedBy" UUID;
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "deletedBy" UUID;
ALTER TABLE "admissions" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "admissions" ADD COLUMN IF NOT EXISTS "deletedBy" UUID;
