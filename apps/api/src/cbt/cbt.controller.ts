import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { PERMISSIONS, type AuthUser } from '@smpmuh3/types';
import { CurrentUser } from '../identity/decorators/current-user.decorator';
import { Public } from '../identity/decorators/public.decorator';
import { RequirePermission } from '../identity/decorators/require-permission.decorator';
import { CbtService } from './cbt.service';
import {
  AnswerDto,
  CreateExamDto,
  EnterExamDto, TryoutEnterDto,
  LoginCbtDto,
  UpdateExamDto,
  UpdateGradeDto,
} from './dto/cbt.dto';
import type { QuestionDto } from '../ops/dto/ops.dto';

@Controller({ path: 'cbt', version: '1' })
export class CbtController {
  constructor(private cbt: CbtService) {}

  // ================= Admin / kurikulum / guru (scope mapel) =================

  @Get('exams')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  list(@CurrentUser() u: AuthUser, @Query('academicYearId') y?: string) {
    return this.cbt.listExams(u, y);
  }

  @Post('exams')
  @RequirePermission(PERMISSIONS.ACADEMIC_MANAGE)
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateExamDto) {
    return this.cbt.createExam(dto, u.id);
  }

  @Get('exams/:id')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  detail(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.getExam(id, u);
  }

  @Patch('exams/:id')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExamDto) {
    return this.cbt.updateExam(id, dto, u);
  }

  @Post('exams/:id/regenerate-code')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  regenerateCode(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.regenerateCode(id, u);
  }

  @Delete('exams/:id')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.deleteExam(id, u);
  }

  // ---- Monitor (semua staf: proktor/pengawas/tendik/guru/admin) ----
  @Get('monitor/exams')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  monitorExams(@Query('academicYearId') y?: string) {
    return this.cbt.listMonitorExams(y);
  }
  @Get('exams/:id/monitor')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  monitor(@Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.monitor(id);
  }

  // ---- Hasil & analisis per rombel ----
  @Get('exams/:id/results')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  results(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('classId') classId?: string) {
    return this.cbt.results(id, classId, u);
  }
  @Get('exams/:id/analysis')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  analysis(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('classId') classId?: string) {
    return this.cbt.analysis(id, classId, u);
  }
  @Get('exams/:id/answers-matrix')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  matrix(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('classId') classId: string) {
    if (!classId) throw new BadRequestException('classId wajib untuk rekap jawaban.');
    return this.cbt.answerMatrix(id, classId, u);
  }
  @Get('exams/:id/students/:sid/answers')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  answerDetail(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('sid', ParseUUIDPipe) sid: string) {
    return this.cbt.examAnswerDetail(id, sid, u);
  }

  @Get('exams/:id/answers.xlsx')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  async answersExcel(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('studentId') studentId: string | undefined,
    @Res() res: import('express').Response,
  ) {
    const buf = await this.cbt.answersExcel(id, studentId || undefined, u);
    res.setHeader('Content-Disposition', `attachment; filename="rekap-jawaban-${id.slice(0, 8)}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  }

  @Get('exams/:id/participants')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  participants(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.examParticipants(id, u);
  }

  @Get('exams/:id/participants.xlsx')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  async participantsExcel(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const buf = await this.cbt.participantsExcel(id, u);
    res.setHeader('Content-Disposition', `attachment; filename="peserta-tryout-${id.slice(0, 8)}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  }

  @Get('exams/:id/results.xlsx')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  async resultsExcel(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('classId') classId: string | undefined,
    @Res() res: Response,
  ) {
    const buf = await this.cbt.resultsExcel(id, classId, u);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="hasil-ujian-${id.slice(0, 8)}.xlsx"`);
    res.send(buf);
  }
  /** Edit nilai akhir ledger — guru mapel scope / admin-kurikulum. */
  @Patch('exams/:id/grades')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  updateGrade(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGradeDto) {
    return this.cbt.updateGrade(id, dto.studentId, dto.score, u);
  }

  // ---- Soal ujian (4 tipe: PG/PGK/BS/BSK) ----
  @Get('exams/:id/questions')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  questions(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.examQuestions(id, u);
  }
  @Put('exams/:id/questions')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  setQuestions(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: { questions: QuestionDto[] }) {
    return this.cbt.setExamQuestions(id, body.questions ?? [], u);
  }
  @Post('exams/:id/questions/import')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  @UseInterceptors(FileInterceptor('file'))
  importQuestions(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('File wajib diunggah.');
    return this.cbt.importExamQuestions(id, file, u);
  }
  @Post('exams/:id/questions/import-preview')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  @UseInterceptors(FileInterceptor('file'))
  previewImportQuestions(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('File wajib diunggah.');
    return this.cbt.previewImportExamQuestions(file, u, id);
  }
  /** Template Excel import soal ujian — ?pg=&pgk=&bs=&bsk= untuk generator. */
  @Get('exams/:id/questions/template')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  questionTemplate(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response, @Query('pg') pgQ?: string, @Query('pgk') pgkQ?: string, @Query('bs') bsQ?: string, @Query('bsk') bskQ?: string) {
    const gen = pgQ !== undefined || pgkQ !== undefined || bsQ !== undefined || bskQ !== undefined;
    const n = (v?: string) => Math.floor(Number(v) || 0);
    const buf = this.cbt.examQuestionTemplate('xlsx', gen ? { pg: n(pgQ), pgk: n(pgkQ), bs: n(bsQ), bsk: n(bskQ) } : undefined);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="template-soal.xlsx"');
    res.send(buf);
  }
  @Get('exams/:id/questions/template.docx')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  async questionTemplateDocx(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const buf = await this.cbt.examQuestionTemplate('docx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', 'attachment; filename="template-import-soal.docx"');
    res.send(buf);
  }

  /** Acak ulang password login satu siswa — cetak ulang kartu setelah ini.
   *  MANAGE (bukan READ): endpoint ini mereset password master CBT siswa
   *  dan mengembalikannya plaintext — guru tak boleh mengambil alih akun
   *  ujian siswa lain; hanya admin kurikulum yang berhak. */
  @Post('exams/:id/credentials/:studentId/regen')
  @RequirePermission(PERMISSIONS.ACADEMIC_MANAGE)
  regenCredential(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.cbt.regenCredential(id, studentId, u);
  }

  // ---- Aksi pengawas pada sesi siswa (proteksi & reset) ----

  /** Buka sesi yang diblokir proteksi — pelanggaran dihitung ulang dari nol. */
  @Post('exams/:id/attempts/:studentId/unblock')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  unblockAttempt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.cbt.unblockAttempt(id, studentId, u);
  }

  /** Kumpulkan paksa sesi siswa (mengerjakan/diblokir) — dinilai apa adanya. */
  @Post('exams/:id/attempts/:studentId/force-submit')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  forceSubmitAttempt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.cbt.forceSubmitAttempt(id, studentId, u);
  }

  /** Reset pengerjaan — hapus sesi, jawaban & nilai; siswa masuk ulang dari awal. */
  @Post('exams/:id/attempts/:studentId/reset')
  @RequirePermission(PERMISSIONS.CBT_MONITOR)
  resetAttempt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.cbt.resetAttempt(id, studentId, u);
  }

  /** Bacaan soal (passthrough ke asesmen terkait). */
  @Get('exams/:id/passages')
  @RequirePermission(PERMISSIONS.ACADEMIC_READ)
  examPassages(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cbt.examPassages(id, u);
  }

  /** Media gambar soal — publik agar <img> di aplikasi siswa langsung tampil.
   *  SkipThrottle: satu sesi diisi 100+ siswa dari 1 IP NAT — semua memuat
   *  gambar soal serentak di awal ujian; throttle global akan memblokirnya. */
  @Get('media/qmedia/:file')
  @Public()
  @SkipThrottle()
  async media(@Param('file') file: string, @Res() res: Response) {
    const f = await this.cbt.questionMedia(`qmedia/${file}`);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(f.buf);
  }

  // ================= Siswa (publik — kredensial = NIS + kode + token sesi) =================
  // Satu sesi ujian bisa diisi ~180 siswa dari 1 IP publik sekolah (NAT lab),
  // jadi endpoint siswa dikecualikan dari limit 300/menit global — keamanan
  // tetap terjaga karena tiap request wajib token sesi yang tak tertebak.

  /** Login: NIS + password kartu → identitas & ujian terkait (tanpa kode). */
  @Public()
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  @Post('login')
  login(@Body() dto: LoginCbtDto) {
    return this.cbt.login(dto);
  }

  /** Masuk ujian: NIS + kode (dari pengawas) + password → token sesi. */
  @Public()
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  @Post('enter')
  enter(@Body() dto: EnterExamDto) {
    return this.cbt.enter(dto);
  }

  /** Masuk tryout eksternal — publik, tanpa akun: nama + asal sekolah + HP + kode. */
  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Post('tryout/enter')
  enterTryout(@Body() dto: TryoutEnterDto) {
    return this.cbt.enterTryout(dto);
  }

  /** Info sesi untuk halaman persiapan. */
  @Public()
  @SkipThrottle()
  @Get('session/:token')
  session(@Param('token') token: string) {
    return this.cbt.sessionByToken(token);
  }

  /** Daftar soal tanpa kunci + jawaban tersimpan. */
  @Public()
  @SkipThrottle()
  @Get('paper/:token')
  paper(@Param('token') token: string) {
    return this.cbt.paper(token);
  }

  /** Autosave satu jawaban. */
  @Public()
  @SkipThrottle()
  @Post('paper/:token/answer')
  answer(@Param('token') token: string, @Body() dto: AnswerDto) {
    return this.cbt.saveAnswer(token, dto);
  }

  /** Autosave banyak jawaban — flush sendBeacon saat halaman ditutup. */
  @Public()
  @SkipThrottle()
  @Post('paper/:token/answers')
  answers(@Param('token') token: string, @Body() body?: { answers?: Record<string, unknown> }) {
    return this.cbt.saveAnswers(token, body?.answers ?? {});
  }

  /** Kumpulkan & nilai — body opsional memuat jawaban akhir perangkat
   *  (jaminan autosave yang belum mendarat tetap dinilai). */
  @Public()
  @SkipThrottle()
  @Post('paper/:token/submit')
  submit(@Param('token') token: string, @Body() body?: { answers?: Record<string, unknown> }) {
    return this.cbt.submit(token, body?.answers);
  }

  /** Laporan pelanggaran proteksi dari aplikasi siswa (keluar tab/aplikasi). */
  @Public()
  @SkipThrottle()
  @Post('paper/:token/violation')
  violation(@Param('token') token: string, @Body() body?: { kind?: string }) {
    return this.cbt.reportViolation(token, body?.kind);
  }

  /** Hasil akhir. */
  @Public()
  @SkipThrottle()
  @Get('result/:token')
  result(@Param('token') token: string) {
    return this.cbt.result(token);
  }
}
