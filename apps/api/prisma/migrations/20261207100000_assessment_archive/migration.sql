-- Arsip & tong sampah asesmen — ujian selesai disingkirkan tanpa menghapus data.
ALTER TABLE "assessments" ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "assessments_deleted_at_idx" ON "assessments"("deleted_at");
