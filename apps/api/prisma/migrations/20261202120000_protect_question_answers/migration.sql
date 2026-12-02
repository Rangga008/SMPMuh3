-- Lindungi jawaban siswa: soal yang sudah dijawab tidak boleh terhapus
-- di level database (pertahanan terakhir di balik guard upsert di aplikasi).
ALTER TABLE "exam_answers" DROP CONSTRAINT "exam_answers_question_id_fkey";
ALTER TABLE "exam_answers" ADD CONSTRAINT "exam_answers_question_id_fkey"
  FOREIGN KEY ("question_id") REFERENCES "assessment_questions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "student_answers" DROP CONSTRAINT "student_answers_question_id_fkey";
ALTER TABLE "student_answers" ADD CONSTRAINT "student_answers_question_id_fkey"
  FOREIGN KEY ("question_id") REFERENCES "assessment_questions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
