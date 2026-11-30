-- Tipe ujian dinamis — enum baku diganti tabel yang dikelola kurikulum.
CREATE TABLE "exam_types" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code" text NOT NULL,
  "label" text NOT NULL,
  "sort_order" integer NOT NULL DEFAULT 0,
  "is_active" boolean NOT NULL DEFAULT true,
  "builtin" boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX "exam_types_code_key" ON "exam_types"("code");

INSERT INTO "exam_types" ("code", "label", "sort_order", "builtin") VALUES
  ('FORMATIF', 'Formatif', 1, true),
  ('SUMATIF', 'Sumatif', 2, true),
  ('PTS', 'Penilaian Tengah Semester', 3, true),
  ('PAS', 'Penilaian Akhir Semester', 4, true),
  ('ASAS', 'Asesmen Akhir Sekolah', 5, true),
  ('ASAT', 'Asesmen Akhir Tahun', 6, true),
  ('TO', 'Try Out', 7, true);

-- Pindahkan nilai enum lama ke kolom kode teks ber-FK.
ALTER TABLE "assessments" ADD COLUMN "type_code" text;
UPDATE "assessments" SET "type_code" = "type"::text;
-- Tipe tak dikenal (bila ada) jatuh ke SUMATIF agar FK tak gagal.
UPDATE "assessments" SET "type_code" = 'SUMATIF' WHERE "type_code" NOT IN (SELECT "code" FROM "exam_types");
ALTER TABLE "assessments" ALTER COLUMN "type_code" SET NOT NULL;
ALTER TABLE "assessments" DROP COLUMN "type";
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_type_code_fkey"
  FOREIGN KEY ("type_code") REFERENCES "exam_types"("code") ON UPDATE CASCADE ON DELETE RESTRICT;
DROP TYPE "AssessmentType";
