-- Tryout eksternal: peserta non-siswa (calon siswa) bisa mengerjakan ujian
-- bertanda is_external tanpa akun — identitas mandiri per ujian.
ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "is_external" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "external_participants" (
  "id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "school_origin" TEXT,
  "phone" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "external_participants_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "external_participants_exam_id_phone_key"
  ON "external_participants"("exam_id", "phone");
ALTER TABLE "external_participants" DROP CONSTRAINT IF EXISTS "external_participants_exam_id_fkey";
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_exam_id_fkey"
  FOREIGN KEY ("exam_id") REFERENCES "exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "exam_attempts" ALTER COLUMN "student_id" DROP NOT NULL;
ALTER TABLE "exam_attempts" ADD COLUMN IF NOT EXISTS "participant_id" UUID;
CREATE UNIQUE INDEX IF NOT EXISTS "exam_attempts_exam_id_participant_id_key"
  ON "exam_attempts"("exam_id", "participant_id");
ALTER TABLE "exam_attempts" DROP CONSTRAINT IF EXISTS "exam_attempts_participant_id_fkey";
ALTER TABLE "exam_attempts" ADD CONSTRAINT "exam_attempts_participant_id_fkey"
  FOREIGN KEY ("participant_id") REFERENCES "external_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
