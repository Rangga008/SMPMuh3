import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as XLSX from 'xlsx';
import { PERMISSIONS, type AuthUser } from '@smpmuh3/types';
import { PrismaService } from '../core/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { OpsService } from '../ops/ops.service';
import { StorageService } from '../core/storage/storage.service';
import type { AnswerDto, CreateExamDto, EnterExamDto, LoginCbtDto, UpdateExamDto } from './dto/cbt.dto';

/** Alfabet tanpa karakter rancu (0/O/1/I/L) untuk kode ujian. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const genCode = () => {
  const b = randomBytes(8);
  const part = (o: number) =>
    Array.from({ length: 4 }, (_, i) => CODE_ALPHABET[b[o + i]! % CODE_ALPHABET.length]).join('');
  return `${part(0)}-${part(4)}`;
};

/** Skor satu butir — nilai parsial untuk PG kompleks & menjodohkan. */
function gradeAnswer(
  type: string,
  key: unknown,
  answer: unknown,
  weight: number,
): { isCorrect: boolean; score: number } {
  const zero = { isCorrect: false, score: 0 };
  if (answer === undefined || answer === null) return zero;
  if (type === 'MCQ') {
    const ok = Number(answer) === Number(key);
    return { isCorrect: ok, score: ok ? weight : 0 };
  }
  if (type === 'TRUE_FALSE') {
    const ok = Boolean(answer) === Boolean(key);
    return { isCorrect: ok, score: ok ? weight : 0 };
  }
  if (type === 'MCQ_COMPLEX') {
    const k = new Set((Array.isArray(key) ? key : []).map(Number));
    const a = Array.isArray(answer) ? answer.map(Number) : [];
    if (k.size === 0) return zero;
    const hits = a.filter((x) => k.has(x)).length;
    const score = Math.round((weight * hits) / k.size);
    return { isCorrect: score >= weight, score };
  }
  if (type === 'TRUE_FALSE_COMPLEX') {
    // B-S kompleks: key & answer = array boolean per pernyataan — skor parsial.
    // Pernyataan yang belum dijawab (bukan boolean) tak pernah dihitung benar.
    const k = Array.isArray(key) ? key.map(Boolean) : [];
    const a = Array.isArray(answer) ? answer : [];
    if (k.length === 0) return zero;
    const hits = k.filter((v, i) => typeof a[i] === 'boolean' && a[i] === v).length;
    const score = Math.round((weight * hits) / k.length);
    return { isCorrect: score >= weight, score };
  }
  if (type === 'MATCHING') {
    const k = Array.isArray(key) ? key.map(Number) : [];
    const a = Array.isArray(answer) ? answer.map(Number) : [];
    if (k.length === 0) return zero;
    const hits = k.filter((v, i) => a[i] === v).length;
    const score = Math.round((weight * hits) / k.length);
    return { isCorrect: score >= weight, score };
  }
  return zero;
}

@Injectable()
export class CbtService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CbtService.name);
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  /** Penyapu auto-submit — sesi yang kedaluwarsa HARUS dinilai walau siswa
   *  menutup aplikasi dan tak pernah kembali. Tanpa ini finalisasi hanya
   *  terjadi saat siswa aktif menyentuh sesi (ensureLive) — attempt bisa
   *  menggantung STARTED selamanya dan tak pernah muncul nilainya. */
  onModuleInit() {
    const run = () => this.sweepExpired().catch((e) => this.logger.warn(`Penyapu auto-submit: ${(e as Error).message}`));
    this.sweepTimer = setInterval(run, 30_000);
    // Sapu awal saat boot — sesi kedaluwarsa selama server mati ikut dinilai.
    void run();
  }

  onModuleDestroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  /** Nilai semua sesi STARTED yang deadline-nya lewat. Re-entrancy dijaga
   *  flag — sapuan 100+ sesi deadline bersamaan bisa makan waktu dan tak
   *  boleh ditumpuk sapuan berikutnya. */
  async sweepExpired(examId?: string): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const expired = await this.prisma.examAttempt.findMany({
        where: {
          status: 'STARTED',
          deadline: { lt: new Date() },
          ...(examId ? { examId } : {}),
        },
        select: { id: true },
        take: 300,
      });
      let done = 0;
      for (const a of expired) {
        try {
          await this.finalize(a.id, undefined, 'auto');
          done++;
        } catch (e) {
          this.logger.warn(`Auto-submit sesi ${a.id} gagal: ${(e as Error).message}`);
        }
      }
      if (done) this.logger.log(`Auto-submit: ${done} sesi kedaluwarsa dinilai.`);
      return done;
    } finally {
      this.sweeping = false;
    }
  }

  // ── Cache in-memory untuk data statis ujian ─────────────────────────────
  // Satu sesi ujian diikuti 100+ siswa serentak dari lab (1 IP NAT) — semua
  // memuat paket soal & himpunan id soal yang IDENTIK. Tanpa cache, setiap
  // autosave/poll memicu query exam+soal redundan; dengan 100 siswa itu
  // berarti ribuan query/menit sia-sia. TTL 30 dtk: cukup singkat agar edit
  // konfigurasi pengawas cepat terlihat, cukup panjang menyerap burst.
  private static readonly CACHE_TTL = 30_000;
  private qCache = new Map<string, {
    at: number;
    ids: Set<string>;
    questions: {
      id: string; number: number; type: string; weight: number;
      prompt: unknown; options: unknown; passageCode: string | null; media: unknown;
    }[];
    passages: { code: string; content: unknown; media: unknown }[];
  }>();

  private eCache = new Map<string, { at: number; exam: {
    id: string; assessmentId: string; shuffle: boolean; warnAfter: number; blockAfter: number;
  } }>();

  /** Invalidasi cache soal ujian — dipanggil saat ujian/paket soal diubah. */
  invalidateExamCache(examId: string) {
    this.qCache.delete(examId);
    this.eCache.delete(examId);
  }

  /** Baris exam (config statis) dari cache — status/tanggal tidak dipakai di
   *  jalur panas sehingga TTL pendek aman. */
  private async cachedExam(examId: string) {
    const hit = this.eCache.get(examId);
    if (hit && Date.now() - hit.at < CbtService.CACHE_TTL) return hit.exam;
    const exam = await this.prisma.exam.findUniqueOrThrow({
      where: { id: examId },
      select: { id: true, assessmentId: true, shuffle: true, warnAfter: true, blockAfter: true },
    });
    this.eCache.set(examId, { at: Date.now(), exam });
    return exam;
  }

  /** Paket soal + bacaan ujian dari cache/DB — identik untuk semua peserta. */
  private async cachedPaperSet(examOrId: string | { id: string; assessmentId: string }) {
    const exam = typeof examOrId === 'string' ? await this.cachedExam(examOrId) : examOrId;
    const hit = this.qCache.get(exam.id);
    if (hit && Date.now() - hit.at < CbtService.CACHE_TTL) return hit;
    const where = await this.examQuestionWhere(exam);
    const questions = await this.prisma.assessmentQuestion.findMany({
      where,
      orderBy: { number: 'asc' },
      select: { id: true, number: true, type: true, weight: true, prompt: true, options: true, passageCode: true, media: true },
    });
    const codes = [...new Set(questions.map((q) => q.passageCode).filter((c): c is string => !!c))];
    const passages = codes.length
      ? await this.prisma.assessmentPassage.findMany({ where: { assessmentId: exam.assessmentId, code: { in: codes } }, select: { code: true, content: true, media: true } })
      : [];
    const entry = { at: Date.now(), ids: new Set(questions.map((q) => q.id)), questions, passages };
    this.qCache.set(exam.id, entry);
    // Jaga ukuran map — maksimal puluhan ujian aktif; buang entri kedaluwarsa.
    if (this.qCache.size > 50) {
      for (const [k, v] of this.qCache) {
        if (Date.now() - v.at >= CbtService.CACHE_TTL) this.qCache.delete(k);
      }
    }
    return entry;
  }

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private ops: OpsService,
    private storage: StorageService,
  ) {}

  // ================= Scope guru mapel =================

  /** Scope mengajar guru: kode/nama mapel serumpun + jenjang kelas yang diajar.
   *  null = bukan guru terhubung (staf/admin) — akses luas untuk baca. */
  private async teacherScope(user: AuthUser) {
    const emp = await this.prisma.employee.findUnique({
      where: { userId: user.id },
      include: {
        assignments: {
          include: {
            subject: { select: { id: true, code: true, name: true } },
            class: { select: { gradeLevel: true } },
          },
        },
      },
    });
    if (!emp || emp.type !== 'TEACHER' || !emp.assignments.length) return null;
    const codes = new Set(emp.assignments.map((a) => a.subject.code));
    const names = new Set(emp.assignments.map((a) => a.subject.name));
    const grades = new Set(emp.assignments.map((a) => a.class.gradeLevel));
    // Mapel serumpun: semua subject yang berbagi code atau nama dengan yang diajar.
    const family = await this.prisma.subject.findMany({
      where: { OR: [{ code: { in: [...codes] } }, { name: { in: [...names] } }] },
      select: { id: true },
    });
    return { codes, names, grades, familyIds: new Set(family.map((f) => f.id)) };
  }

  private async examForScope(examId: string) {
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      include: {
        subject: { select: { code: true, name: true } },
        assessment: { include: { subject: { select: { code: true, name: true } } } },
      },
    });
    if (!exam) throw new NotFoundException('Ujian tidak ditemukan.');
    return exam;
  }

  /** Mapel efektif ujian — model baru di exam, legacy di asesmen. */
  private subjectOf<T extends { subject?: { name: string } | null; assessment?: { subject?: { name: string } | null } }>(e: T) {
    return e.subject ?? e.assessment?.subject ?? null;
  }

  /** Filter soal ujian: prefer yang menempel ke exam; fallback soal legacy asesmen. */
  private async examQuestionWhere(exam: { id: string; assessmentId: string }) {
    const own = await this.prisma.assessmentQuestion.count({ where: { examId: exam.id } });
    return own ? { examId: exam.id } : { assessmentId: exam.assessmentId, examId: null };
  }

  private async targetGrades(classIds: string[]) {
    const classes = await this.prisma.class.findMany({
      where: { id: { in: classIds } },
      select: { gradeLevel: true },
    });
    return [...new Set(classes.map((c) => c.gradeLevel))];
  }

  /** Gate scope ujian: admin/kurikulum bebas; guru hanya mapel serumpun
   *  pada jenjang yang diajar; staf non-guru boleh baca, tak boleh kelola. */
  private async scopeOk(user: AuthUser, examId: string, manage: boolean) {
    const exam = await this.examForScope(examId);
    if (user.permissions.includes(PERMISSIONS.ACADEMIC_MANAGE)) return exam;
    const scope = await this.teacherScope(user);
    if (scope) {
      if (!scope.familyIds.has(exam.subjectId ?? exam.assessment.subjectId ?? '')) {
        throw new ForbiddenException('Ujian ini di luar mapel/jenjang yang Anda ajar.');
      }
      const gs = await this.targetGrades(exam.classIds as string[]);
      if (!gs.some((g) => scope.grades.has(g))) {
        throw new ForbiddenException('Ujian ini di luar jenjang kelas yang Anda ajar.');
      }
      return exam;
    }
    if (manage) throw new ForbiddenException('Hanya guru mapel / admin-kurikulum yang boleh mengubah.');
    return exam;
  }

  // ================= Admin: kelola ujian =================

  /** Daftar ujian — guru hanya melihat ujian mapel serumpun pada jenjangnya. */
  async listExams(user: AuthUser, academicYearId?: string) {
    const exams = await this.prisma.exam.findMany({
      where: academicYearId ? { academicYearId } : {},
      include: {
        subject: { select: { name: true, code: true } },
        assessment: {
          select: {
            id: true, name: true, typeCode: true, subjectId: true,
            subject: { select: { name: true, code: true } },
            _count: { select: { questions: true } },
          },
        },
        _count: { select: { attempts: true, questions: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (user.permissions.includes(PERMISSIONS.ACADEMIC_MANAGE)) return exams;
    const scope = await this.teacherScope(user);
    if (!scope) return exams;
    const byId = new Map(exams.map((e) => [e.id, e]));
    const grades = await this.prisma.class.findMany({
      where: { id: { in: [...new Set(exams.flatMap((e) => e.classIds as string[]))] } },
      select: { id: true, gradeLevel: true },
    });
    const gOf = new Map(grades.map((c) => [c.id, c.gradeLevel]));
    return exams.filter(
      (e) =>
        scope.familyIds.has(e.subjectId ?? e.assessment.subjectId ?? '') &&
        (e.classIds as string[]).some((cid) => scope.grades.has(gOf.get(cid) ?? -1)),
    ).map((e) => byId.get(e.id)!);
  }

  /** Daftar ujian untuk monitor — semua staf (proktor/pengawas/tendik/guru/admin). */
  async listMonitorExams(academicYearId?: string) {
    const exams = await this.prisma.exam.findMany({
      where: {
        ...(academicYearId ? { academicYearId } : {}),
        // Konsisten dengan daftar asesmen: yang diarsip/dibuang tidak
        // menumpuk di monitor — datanya tetap utuh & bisa diaktifkan lagi.
        assessment: { archivedAt: null, deletedAt: null },
      },
      include: {
        subject: { select: { name: true } },
        assessment: { select: { name: true, typeCode: true, subject: { select: { name: true } } } },
        _count: { select: { attempts: true } },
      },
      orderBy: { startAt: 'asc' },
    });
    // Lampirkan kelas+jenjang tiap ujian — untuk filter per jenjang di monitor.
    const ids = [...new Set(exams.flatMap((x) => x.classIds as string[]))];
    const cls = await this.prisma.class.findMany({
      where: { id: { in: ids } }, select: { id: true, name: true, gradeLevel: true },
    });
    const byId = new Map(cls.map((c) => [c.id, c]));
    return exams.map((x) => ({
      ...x,
      classes: (x.classIds as string[]).map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c),
    }));
  }

  async createExam(dto: CreateExamDto, actorId: string) {
    // Asesmen = payung periode saja (nama) — soal disusun di ujian sesudah dibuat.
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: dto.assessmentId },
      select: { id: true, name: true, academicYearId: true, subjectId: true },
    });
    if (!assessment) throw new NotFoundException('Asesmen tidak ditemukan.');
    const classIds = dto.classIds ?? [];
    if (!dto.isExternal && !classIds.length) {
      throw new BadRequestException('Pilih minimal satu rombel — atau tandai sebagai ujian eksternal (tryout).');
    }
    const classes = await this.prisma.class.findMany({
      where: { id: { in: classIds }, academicYearId: assessment.academicYearId },
      select: { id: true, gradeLevel: true },
    });
    if (classes.length !== classIds.length) {
      throw new BadRequestException('Ada kelas yang tidak dikenal / beda tahun ajaran dengan asesmen.');
    }
    const subjectId = dto.subjectId ?? assessment.subjectId ?? null;
    // Jenjang: dari dto, atau diturunkan bila semua rombel seragam.
    const levels = [...new Set(classes.map((c) => c.gradeLevel))];
    const gradeLevel = dto.gradeLevel ?? (levels.length === 1 ? levels[0]! : null);
    const start = new Date(dto.startAt);
    const end = new Date(dto.endAt);
    if (!(end > start)) throw new BadRequestException('Waktu selesai harus setelah waktu mulai.');
    const exam = await this.prisma.exam.create({
      data: {
        code: genCode(),
        title: dto.title?.trim() || assessment.name,
        instructions: dto.instructions ?? null,
        assessmentId: assessment.id,
        subjectId,
        gradeLevel,
        academicYearId: assessment.academicYearId,
        classIds,
        startAt: start,
        endAt: end,
        durationMin: dto.durationMin,
        shuffle: dto.shuffle ?? false,
        showScore: dto.showScore ?? true,
        warnAfter: dto.warnAfter ?? 2,
        blockAfter: dto.blockAfter ?? 4,
        createdBy: actorId,
        isExternal: dto.isExternal ?? false,
      },
      include: { subject: { select: { name: true } }, assessment: { select: { name: true } } },
    });
    await this.audit.log({ actorId, action: 'exam.create', entity: 'exam', entityId: exam.id });
    return exam;
  }

  async getExam(id: string, user?: AuthUser) {
    if (user) await this.scopeOk(user, id, false);
    const exam = await this.prisma.exam.findUnique({
      where: { id },
      include: {
        subject: { select: { name: true, code: true } },
        questions: { orderBy: { number: 'asc' } },
        assessment: {
          include: {
            subject: { select: { name: true, code: true } },
            questions: { where: { examId: null }, orderBy: { number: 'asc' } },
          },
        },
        attempts: {
          include: {
            student: { select: { id: true, name: true, nis: true } },
            participant: { select: { id: true, name: true } },
          },
          orderBy: { startedAt: 'asc' },
        },
      },
    });
    if (!exam) throw new NotFoundException('Ujian tidak ditemukan.');
    // Nama rombel per siswa (enrollment tahun ajaran ujian).
    const enrolls = await this.prisma.enrollment.findMany({
      where: { academicYearId: exam.academicYearId, studentId: { in: exam.attempts.map((a) => a.studentId).filter((x): x is string => !!x) } },
      include: { class: { select: { name: true } } },
    });
    const clsOf = new Map(enrolls.map((e) => [e.studentId, e.class.name]));
    const clsNames = await this.prisma.class.findMany({
      where: { id: { in: exam.classIds as string[] } },
      select: { name: true },
    });
    // Boleh kelola (soal/sesi/nilai/edit)? admin·kurikulum atau guru dalam scope.
    let canManage = false;
    if (user) {
      if (user.permissions.includes(PERMISSIONS.ACADEMIC_MANAGE)) {
        canManage = true;
      } else {
        const scope = await this.teacherScope(user);
        if (scope?.familyIds.has(exam.subjectId ?? exam.assessment.subjectId ?? '')) {
          const gs = await this.targetGrades(exam.classIds as string[]);
          canManage = gs.some((g) => scope.grades.has(g));
        }
      }
    }
    return {
      ...exam,
      classNames: clsNames.map((c) => c.name),
      canManage,
      attempts: exam.attempts.map((a) => ({
        ...a,
        token: undefined,
        student: a.student
          ? { ...a.student, className: clsOf.get(a.studentId ?? '') ?? '—' }
          : { id: a.participantId ?? '', name: (a as { participant?: { name?: string } | null }).participant?.name ?? 'Peserta Eksternal', nis: null, className: 'Eksternal' },
      })),
    };
  }

  async updateExam(id: string, dto: UpdateExamDto, actor: AuthUser) {
    this.invalidateExamCache(id);
    const exam = await this.scopeOk(actor, id, true);
    const start = dto.startAt ? new Date(dto.startAt) : exam.startAt;
    const end = dto.endAt ? new Date(dto.endAt) : exam.endAt;
    if (!(end > start)) throw new BadRequestException('Waktu selesai harus setelah waktu mulai.');
    const warnAfter = dto.warnAfter ?? exam.warnAfter;
    const blockAfter = dto.blockAfter ?? exam.blockAfter;
    if (blockAfter > 0 && warnAfter >= blockAfter) {
      throw new BadRequestException('Ambang blokir harus lebih besar dari ambang peringatan.');
    }
    if (dto.isExternal !== undefined && dto.isExternal !== exam.isExternal) {
      const attempts = await this.prisma.examAttempt.count({ where: { examId: id } });
      if (attempts > 0) {
        throw new ConflictException(
          `Ujian ini sudah memiliki ${attempts} pengerjaan peserta — status eksternal/internal tidak dapat diubah lagi. ` +
          'Buat asesmen baru bila perlu format berbeda.',
        );
      }
    }
    const updated = await this.prisma.exam.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() || exam.title } : {}),
        ...(dto.instructions !== undefined ? { instructions: dto.instructions || null } : {}),
        ...(dto.startAt !== undefined ? { startAt: start } : {}),
        ...(dto.endAt !== undefined ? { endAt: end } : {}),
        ...(dto.durationMin !== undefined ? { durationMin: dto.durationMin } : {}),
        ...(dto.classIds !== undefined ? { classIds: dto.classIds } : {}),
        ...(dto.subjectId !== undefined ? { subjectId: dto.subjectId || null } : {}),
        ...(dto.gradeLevel !== undefined ? { gradeLevel: dto.gradeLevel } : {}),
        ...(dto.shuffle !== undefined ? { shuffle: dto.shuffle } : {}),
        ...(dto.showScore !== undefined ? { showScore: dto.showScore } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.isExternal !== undefined ? { isExternal: dto.isExternal } : {}),
        warnAfter,
        blockAfter,
      },
    });
    // Ujian dibuka / rombel berubah → siapkan password semua peserta (kartu & login).
    if (dto.status === 'OPEN' || dto.classIds !== undefined) await this.ensureCredentials(id);
    await this.audit.log({ actorId: actor.id, action: 'exam.update', entity: 'exam', entityId: id });
    return updated;
  }

  /** Acak ulang password satu siswa — bila bocor/hilang, kartu dicetak ulang.
   *  Menulis students.password (password master — yang tercetak di kartu)
   *  lalu menyamakan semua credential per-ujian agar satu password berlaku
   *  di mana-mana dan password lama benar-benar tak berlaku lagi. */
  async regenCredential(examId: string, studentId: string, actor: AuthUser) {
    await this.scopeOk(actor, examId, true);
    const pw = this.genPassword();
    await this.prisma.student.update({ where: { id: studentId }, data: { password: pw } });
    await this.prisma.examCredential.upsert({
      where: { examId_studentId: { examId, studentId } },
      update: { password: pw },
      create: { examId, studentId, password: pw },
    });
    await this.prisma.examCredential.updateMany({
      where: { studentId, examId: { not: examId } },
      data: { password: pw },
    });
    await this.audit.log({ actorId: actor.id, action: 'exam.credential-regen', entity: 'exam', entityId: examId, metadata: { studentId } });
    return { studentId, password: pw };
  }

  /** Kode baru — bila kode lama bocor, ganti tanpa hapus ujian. */
  async regenerateCode(id: string, actor: AuthUser) {
    await this.scopeOk(actor, id, true);
    const updated = await this.prisma.exam.update({
      where: { id },
      data: { code: genCode() },
      select: { id: true, code: true },
    });
    await this.audit.log({ actorId: actor.id, action: 'exam.regenerate-code', entity: 'exam', entityId: id });
    return updated;
  }

  async deleteExam(id: string, actor: AuthUser) {
    this.invalidateExamCache(id);
    const exam = await this.scopeOk(actor, id, true).then((e) =>
      this.prisma.exam.findUniqueOrThrow({ where: { id: e.id }, include: { _count: { select: { attempts: true } } } }),
    );
    if (exam._count.attempts > 0) {
      throw new ConflictException(
        `Sudah ada ${exam._count.attempts} siswa mengerjakan — tutup ujian saja, jangan dihapus.`,
      );
    }
    await this.prisma.exam.delete({ where: { id } });
    await this.audit.log({ actorId: actor.id, action: 'exam.delete', entity: 'exam', entityId: id });
    return { ok: true };
  }

  // ================= Siswa: masuk & pengerjaan =================

  /** Login CBT: NIS + kode ujian → token sesi + info persiapan. */
  /** Password CBT — 6 karakter tanpa ambigu (0/O, 1/I/L), prefix "KP". */
  private genPassword() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let s = 'KP';
    for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  /** Pastikan semua siswa rombel peserta punya password ujian (dipakai saat OPEN + cetak kartu). */
  async ensureCredentials(examId: string) {
    const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: examId } });
    const classIds = (exam.classIds as string[]) ?? [];
    if (!classIds.length) return { created: 0 };
    const enrolled = await this.prisma.enrollment.findMany({
      where: { academicYearId: exam.academicYearId, classId: { in: classIds }, student: { status: 'ACTIVE', deletedAt: null } },
      select: { studentId: true },
    });
    const existing = await this.prisma.examCredential.findMany({ where: { examId }, select: { studentId: true } });
    const have = new Set(existing.map((e) => e.studentId));
    const missing = enrolled.filter((e) => !have.has(e.studentId));
    // Password siswa (kartu baru) — isi yang masih kosong agar siap dicetak.
    const noPw = await this.prisma.student.findMany({
      where: { id: { in: enrolled.map((e) => e.studentId) }, password: null },
      select: { id: true },
    });
    for (const s of noPw) {
      await this.prisma.student.update({
        where: { id: s.id },
        data: { password: this.genPassword() },
      });
    }
    if (missing.length) {
      // Credential mengikuti students.password — satu password per siswa
      // untuk semua ujian (baru dibuat di atas bila belum ada).
      const pwOf = new Map(
        (
          await this.prisma.student.findMany({
            where: { id: { in: missing.map((e) => e.studentId) } },
            select: { id: true, password: true },
          })
        ).map((s) => [s.id, s.password ?? this.genPassword()]),
      );
      await this.prisma.examCredential.createMany({
        data: missing.map((e) => ({ examId, studentId: e.studentId, password: pwOf.get(e.studentId)! })),
        skipDuplicates: true,
      });
    }
    return { created: missing.length };
  }

  /** Password siswa untuk satu ujian — dibuat malas bila belum ada, mengikuti
   *  students.password agar satu password berlaku untuk semua ujian. */
  private async credentialFor(examId: string, studentId: string) {
    const found = await this.prisma.examCredential.findUnique({
      where: { examId_studentId: { examId, studentId } },
    });
    if (found) return found;
    const student = await this.prisma.student.findUniqueOrThrow({
      where: { id: studentId },
      select: { password: true },
    });
    const pw = student.password ?? this.genPassword();
    if (!student.password) {
      await this.prisma.student.update({ where: { id: studentId }, data: { password: pw } });
    }
    return this.prisma.examCredential
      .create({ data: { examId, studentId, password: pw } })
      .catch((e: unknown) => {
        // Race: pemanggil lain membuat credential duluan — pakai punyanya.
        if ((e as { code?: string }).code === 'P2002') {
          return this.prisma.examCredential.findUniqueOrThrow({
            where: { examId_studentId: { examId, studentId } },
          });
        }
        throw e;
      });
  }

  /** Login awal siswa: NIS + password kartu → identitas + daftar ujian aktif.
   *  Kode ujian TIDAK dikembalikan — siswa memasukkannya nanti dari pengawas.
   *  Password utama = students.password (kartu baru); kartu lama pakai
   *  ExamCredential per-ujian — keduanya diterima agar kartu terbit tetap jalan. */
  async login(dto: LoginCbtDto) {
    const nis = dto.nis.trim();
    const password = dto.password.trim().toUpperCase();
    const fail = new ForbiddenException('NIS atau password salah — cek kartu peserta ujianmu.');
    const student = await this.prisma.student.findFirst({
      where: { nis, status: 'ACTIVE', deletedAt: null },
    });
    if (!student) throw fail;

    const selfMatch = !!student.password && student.password.toUpperCase() === password;
    // Credential legacy (kartu lama, password per-ujian) — sekalian menentukan ujiannya.
    const cred = selfMatch
      ? null
      : await this.prisma.examCredential.findFirst({
          where: { studentId: student.id, password },
          include: { exam: { select: { id: true, status: true } } },
          orderBy: { exam: { startAt: 'desc' } },
        });
    if (!selfMatch && !cred) throw fail;
    if (cred?.exam.status === 'DRAFT') throw new ForbiddenException('Ujian belum dibuka pengawas.');
    if (cred?.exam.status === 'CLOSED') throw new ForbiddenException('Ujian sudah ditutup.');

    const enrollments = await this.prisma.enrollment.findMany({
      where: { studentId: student.id },
      include: { class: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const classIds = enrollments.map((e) => e.class.id);

    // Ujian yang bisa diikuti siswa: status OPEN dan rombelnya termasuk peserta.
    const open = await this.prisma.exam.findMany({
      where: { status: 'OPEN' },
      include: {
        subject: { select: { name: true } },
        assessment: { include: { subject: { select: { name: true } } } },
        attempts: { where: { studentId: student.id }, select: { status: true } },
      },
      orderBy: { startAt: 'asc' },
    });
    const nowMs = Date.now();
    const exams = open
      .filter((e) => (e.classIds as string[]).some((cid) => classIds.includes(cid)))
      // Jendela sudah lewat — masuk pun langsung auto-submit, jangan ditawarkan.
      .filter((e) => new Date(e.endAt).getTime() > nowMs)
      .map((e) => ({
        title: e.title,
        subject: this.subjectOf(e)?.name ?? '—',
        startAt: e.startAt,
        endAt: e.endAt,
        attemptStatus: e.attempts[0]?.status ?? null,
      }));
    // Fallback bila login via credential legacy dan ujiannya tak tampil di daftar.
    if (!exams.length && cred) {
      const exam = await this.prisma.exam.findUniqueOrThrow({
        where: { id: cred.exam.id },
        include: { subject: { select: { name: true } }, assessment: { include: { subject: { select: { name: true } } } } },
      });
      exams.push({
        title: exam.title,
        subject: this.subjectOf(exam)?.name ?? '—',
        startAt: exam.startAt,
        endAt: exam.endAt,
        attemptStatus: null,
      });
    }
    // Jadwal lengkap untuk rombel siswa (semua status, 60 hari ke belakang → depan).
    const since = new Date(Date.now() - 60 * 86400_000);
    const scheduled = await this.prisma.exam.findMany({
      where: { startAt: { gte: since } },
      include: {
        subject: { select: { name: true } },
        assessment: { include: { subject: { select: { name: true } } } },
        attempts: { where: { studentId: student.id }, select: { status: true, score: true, maxScore: true, submittedAt: true } },
      },
      orderBy: { startAt: 'asc' },
      take: 60,
    });
    const myExams = scheduled.filter((e) => (e.classIds as string[]).some((cid) => classIds.includes(cid)));
    const schedule = myExams.map((e) => ({
      title: e.title,
      subject: this.subjectOf(e)?.name ?? '—',
      status: e.status,
      startAt: e.startAt,
      endAt: e.endAt,
      attemptStatus: e.attempts[0]?.status ?? null,
    }));
    const history = myExams
      .filter((e) => e.attempts[0]?.submittedAt)
      .map((e) => ({
        title: e.title,
        subject: this.subjectOf(e)?.name ?? '—',
        submittedAt: e.attempts[0]!.submittedAt,
        score: e.showScore ? e.attempts[0]!.score : null,
        maxScore: e.attempts[0]!.maxScore,
      }));
    return {
      student: {
        name: student.name,
        nis: student.nis,
        className: enrollments[0]?.class.name ?? '—',
      },
      exams,
      schedule,
      history,
    };
  }

  async enter(dto: EnterExamDto) {
    const nis = dto.nis.trim();
    const code = dto.code.trim().toUpperCase();
    const exam = await this.prisma.exam.findUnique({
      where: { code },
      include: {
        subject: { select: { name: true } },
        assessment: { include: { subject: { select: { name: true } } } },
      },
    });
    if (!exam) throw new NotFoundException('Kode ujian tidak dikenal.');
    if (exam.status === 'DRAFT') throw new ForbiddenException('Ujian belum dibuka pengawas.');
    if (exam.status === 'CLOSED') throw new ForbiddenException('Ujian sudah ditutup.');
    const now = new Date();
    const fmt = (d: Date) => d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    if (now < exam.startAt) {
      throw new ForbiddenException(`Ujian baru dimulai ${fmt(exam.startAt)} WIB.`);
    }
    if (now > exam.endAt) throw new ForbiddenException('Waktu ujian sudah berakhir.');

    const student = await this.prisma.student.findFirst({
      where: { nis, status: 'ACTIVE', deletedAt: null },
      include: {
        enrollments: {
          where: { academicYearId: exam.academicYearId },
          include: { class: { select: { id: true, name: true } } },
          take: 1,
        },
      },
    });
    if (!student) throw new NotFoundException('NIS tidak ditemukan / siswa tidak aktif.');
    const enroll = student.enrollments[0];
    const allowed = (exam.classIds as string[]).includes(enroll?.classId ?? '');
    if (!enroll || !allowed) {
      throw new ForbiddenException(
        `Siswa ini tidak terdaftar pada rombel peserta ujian${enroll ? ` (rombelmu: ${enroll.class.name})` : ''}.`,
      );
    }

    // Password ujian — di kartu peserta; terima password siswa (kartu baru)
    // maupun credential per-ujian (kartu lama).
    const pw = (dto.password ?? '').trim().toUpperCase();
    const cred = await this.prisma.examCredential.findUnique({
      where: { examId_studentId: { examId: exam.id, studentId: student.id } },
    });
    const ok =
      (!!student.password && student.password.toUpperCase() === pw) ||
      (!!cred && cred.password.toUpperCase() === pw);
    if (!ok) {
      throw new ForbiddenException('Password ujian salah — cek kartu peserta ujianmu.');
    }

    const attempt = await this.prisma.examAttempt.findUnique({
      where: { examId_studentId: { examId: exam.id, studentId: student.id } },
    });
    if (attempt?.status === 'SUBMITTED') {
      throw new ConflictException('Kamu sudah menyelesaikan ujian ini.');
    }
    if (attempt?.status === 'BLOCKED') {
      throw new ForbiddenException('Sesi ujianmu diblokir proteksi — hubungi pengawas untuk membukanya kembali.');
    }
    if (!attempt) {
      const deadline = new Date(
        Math.min(now.getTime() + exam.durationMin * 60_000, exam.endAt.getTime()),
      );
      // Dua request masuk bersamaan → satu menang, satunya kena unique
      // (examId+studentId) — aman diabaikan, baris sudah ada.
      await this.prisma.examAttempt
        .create({ data: { examId: exam.id, studentId: student.id, deadline } })
        .catch((e: unknown) => {
          if ((e as { code?: string }).code !== 'P2002') throw e;
        });
    }
    // Hitung setiap masuk — sinyal keluar-masuk untuk monitor pelanggaran.
    const fresh = await this.prisma.examAttempt
      .update({
        where: { examId_studentId: { examId: exam.id, studentId: student.id } },
        data: { enterCount: { increment: 1 } },
      })
      .catch(async (e: unknown) => {
        // Race dengan reset pengawas: baris terhapus antara findUnique dan update.
        // Buat ulang sesi baru agar siswa tetap bisa masuk dari awal.
        if ((e as { code?: string }).code !== 'P2025') throw e;
        const deadline = new Date(
          Math.min(Date.now() + exam.durationMin * 60_000, exam.endAt.getTime()),
        );
        await this.prisma.examAttempt
          .create({ data: { examId: exam.id, studentId: student.id, deadline } })
          .catch((e2: unknown) => {
            if ((e2 as { code?: string }).code !== 'P2002') throw e2;
          });
        return this.prisma.examAttempt.update({
          where: { examId_studentId: { examId: exam.id, studentId: student.id } },
          data: { enterCount: { increment: 1 } },
        });
      });
    return this.buildSession(fresh, exam, student, enroll.class.name);
  }

  private async buildSession(
    attempt: { id: string; token: string; status: string; startedAt: Date; deadline: Date; violations?: number; submitKind?: string | null },
    exam: {
      id: string; assessmentId: string; title: string; instructions: string | null;
      durationMin: number; startAt: Date; endAt: Date; showScore: boolean;
      warnAfter?: number; blockAfter?: number;
      subject?: { name: string } | null;
      assessment: { name: string; subject: { name: string } | null };
    },
    student: { name: string; nis: string | null },
    className: string,
  ) {
    // Jumlah soal dari cache — identik untuk semua peserta; tanpa ini setiap
    // poll sesi memicu COUNT + resolution query redundan per siswa.
    const qCount = (await this.cachedPaperSet(exam)).questions.length;
    return {
      token: attempt.token,
      exam: {
        title: exam.title,
        subject: exam.subject?.name ?? exam.assessment.subject?.name ?? '—',
        instructions: exam.instructions,
        durationMin: exam.durationMin,
        startAt: exam.startAt,
        endAt: exam.endAt,
        totalQuestions: qCount,
      },
      student: { name: student.name, nis: student.nis, className },
      attempt: {
        status: attempt.status,
        startedAt: attempt.startedAt,
        deadline: attempt.deadline,
        submitKind: attempt.submitKind ?? null,
        remainingSec: Math.max(0, Math.floor((attempt.deadline.getTime() - Date.now()) / 1000)),
        violations: attempt.violations ?? 0,
        warnAfter: exam.warnAfter ?? 0,
        blockAfter: exam.blockAfter ?? 0,
      },
    };
  }

  /** Ambil sesi untuk halaman persiapan — tanpa membuat attempt baru. */
  /** Masuk tryout eksternal — tanpa akun: nama + asal sekolah + HP + kode.
   *  Peserta dicatat sebagai calon siswa (bukan student), dedup per nomor HP. */
  async enterTryout(dto: { code: string; name: string; schoolOrigin?: string; phone: string }) {
    const code = dto.code.trim().toUpperCase();
    const exam = await this.prisma.exam.findUnique({
      where: { code },
      include: {
        subject: { select: { name: true } },
        assessment: { include: { subject: { select: { name: true } } } },
      },
    });
    if (!exam || !exam.isExternal) throw new NotFoundException('Kode tryout tidak dikenal.');
    if (exam.status === 'DRAFT') throw new ForbiddenException('Tryout belum dibuka.');
    if (exam.status === 'CLOSED') throw new ForbiddenException('Tryout sudah ditutup.');
    const now = new Date();
    const fmt = (d: Date) => d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    if (now < exam.startAt) throw new ForbiddenException(`Tryout baru dimulai ${fmt(exam.startAt)} WIB.`);
    if (now > exam.endAt) throw new ForbiddenException('Waktu tryout sudah berakhir.');

    const name = dto.name.trim();
    const phone = dto.phone.trim();
    if (!name || !phone) throw new BadRequestException('Nama dan nomor HP wajib diisi.');
    const participant = await this.prisma.externalParticipant.upsert({
      where: { examId_phone: { examId: exam.id, phone } },
      update: { name, schoolOrigin: dto.schoolOrigin?.trim() || null },
      create: { examId: exam.id, name, schoolOrigin: dto.schoolOrigin?.trim() || null, phone },
    });

    const key = { examId_participantId: { examId: exam.id, participantId: participant.id } };
    const attempt = await this.prisma.examAttempt.findUnique({ where: key });
    if (attempt?.status === 'SUBMITTED') {
      throw new ConflictException('Kamu sudah menyelesaikan tryout ini.');
    }
    if (attempt?.status === 'BLOCKED') {
      throw new ForbiddenException('Sesi tryoutmu diblokir proteksi — hubungi pengawas.');
    }
    if (!attempt) {
      const deadline = new Date(
        Math.min(now.getTime() + exam.durationMin * 60_000, exam.endAt.getTime()),
      );
      await this.prisma.examAttempt
        .create({ data: { examId: exam.id, participantId: participant.id, deadline } })
        .catch((e: unknown) => {
          if ((e as { code?: string }).code !== 'P2002') throw e;
        });
    }
    const fresh = await this.prisma.examAttempt.update({
      where: key,
      data: { enterCount: { increment: 1 } },
    });
    return this.buildSession(
      fresh, exam,
      { name: participant.name, nis: null },
      participant.schoolOrigin ?? 'Peserta Eksternal',
    );
  }

  async sessionByToken(token: string) {
    // Satu query — endpoint ini dipoll tiap 15 dtk oleh setiap siswa yang
    // mengerjakan (100+ siswa = ~7 req/s berkelanjutan), jadi tiga query
    // terpisah sebelumnya berarti ~20 query/s sia-sia selama ujian.
    const attempt = await this.prisma.examAttempt.findUnique({
      where: { token },
      include: {
        exam: { include: { subject: { select: { name: true } }, assessment: { include: { subject: { select: { name: true } } } } } },
        student: {
          include: {
            enrollments: {
              include: { class: { select: { name: true } } },
            },
          },
        },
        participant: true,
      },
    });
    if (!attempt) throw new NotFoundException('Sesi ujian tidak ditemukan — masuk ulang dengan NIS & kode.');
    if (attempt.student) {
      const enroll = attempt.student.enrollments.find((e) => e.academicYearId === attempt.exam.academicYearId)
        ?? attempt.student.enrollments[0];
      return this.buildSession(attempt, attempt.exam, attempt.student, enroll?.class.name ?? '—');
    }
    if (attempt.participant) {
      return this.buildSession(
        attempt, attempt.exam,
        { name: attempt.participant.name, nis: null },
        attempt.participant.schoolOrigin ?? 'Peserta Eksternal',
      );
    }
    throw new NotFoundException('Sesi tidak memiliki peserta.');
  }

  private async attemptOrThrow(token: string) {
    const attempt = await this.prisma.examAttempt.findUnique({ where: { token } });
    if (!attempt) throw new NotFoundException('Sesi ujian tidak ditemukan — masuk ulang dengan NIS & kode.');
    return attempt;
  }

  /** Kedaluwarsa → nilai jawaban yang tersimpan & tutup sesi otomatis. */
  private async ensureLive(attempt: { id: string; status: string; deadline: Date }) {
    if (attempt.status === 'SUBMITTED') {
      throw new ConflictException('Ujian sudah dikumpulkan.');
    }
    if (attempt.status === 'BLOCKED') {
      throw new ForbiddenException('Sesi ujianmu diblokir proteksi — hubungi pengawas untuk membukanya kembali.');
    }
    if (Date.now() > attempt.deadline.getTime()) {
      await this.finalize(attempt.id, undefined, 'auto');
      throw new ConflictException('Waktu habis — jawabanmu otomatis dikumpulkan.');
    }
  }

  /**
   * Laporkan pelanggaran proteksi dari aplikasi siswa (keluar tab/aplikasi,
   * fullscreen lepas, dsb). Ambang diatur per ujian:
   * warnAfter → peringatan ke siswa; blockAfter → sesi diblokir (BLOCKED),
   * jawaban tetap tersimpan dan sesi hanya bisa dibuka pengawas/admin.
   */
  async reportViolation(token: string, kind?: string) {
    const attempt = await this.attemptOrThrow(token);
    if (attempt.status === 'SUBMITTED' || attempt.status === 'BLOCKED') {
      return { level: attempt.status === 'BLOCKED' ? 'blocked' : 'done', violations: attempt.violations };
    }
    if (Date.now() > attempt.deadline.getTime()) {
      await this.finalize(attempt.id, undefined, 'auto');
      return { level: 'expired', violations: attempt.violations };
    }
    const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: attempt.examId } });
    // Increment atomik — dua laporan pelanggaran bersamaan tak saling menimpa.
    const upd = await this.prisma.examAttempt.update({
      where: { id: attempt.id },
      data: { violations: { increment: 1 } },
    });
    const v = upd.violations;
    if (exam.blockAfter > 0 && v >= exam.blockAfter) {
      // Hanya transisi dari STARTED — updateMany agar balapan laporan/unblock idempoten.
      const blk = await this.prisma.examAttempt.updateMany({
        where: { id: attempt.id, status: 'STARTED' },
        data: { status: 'BLOCKED', blockedAt: new Date() },
      });
      if (blk.count) {
        await this.audit.log({
          action: 'exam.attempt-block', entity: 'exam_attempt', entityId: attempt.id,
          metadata: { examId: attempt.examId, studentId: attempt.studentId, violations: v, kind },
        });
      }
      return { level: 'blocked', violations: v, warnAfter: exam.warnAfter, blockAfter: exam.blockAfter };
    }
    return {
      level: exam.warnAfter > 0 && v >= exam.warnAfter ? 'warn' : 'log',
      violations: v, warnAfter: exam.warnAfter, blockAfter: exam.blockAfter,
    };
  }

  // ---------- Aksi pengawas pada sesi siswa (monitor) ----------

  private async attemptOf(examId: string, refId: string) {
    // refId bisa studentId (internal) atau participantId (eksternal/tryout) —
    // aksi pengawas (unblock/reset/kumpulkan) berlaku sama untuk keduanya.
    const a = await this.prisma.examAttempt.findFirst({
      where: { examId, OR: [{ studentId: refId }, { participantId: refId }] },
    });
    if (!a) throw new NotFoundException('Peserta ini belum punya sesi ujian.');
    return a;
  }

  /** Buka sesi yang diblokir proteksi — pelanggaran dihitung ulang dari nol.
   *  Waktu DIBEKUKAN selama diblokir: siswa melanjutkan dari sisa waktu
   *  persis saat sesinya dibekukan (bukan durasi penuh dari awal). */
  async unblockAttempt(examId: string, studentId: string, actor: AuthUser) {
    const a = await this.attemptOf(examId, studentId);
    if (a.status !== 'BLOCKED') throw new ConflictException('Sesi ini tidak sedang diblokir.');
    const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: examId } });
    // Sisa waktu saat diblokir = deadline − blockedAt. Deadline baru =
    // sekarang + sisa itu, tetap dibatasi endAt ujian.
    const frozen = a.blockedAt ? Math.max(0, a.deadline.getTime() - a.blockedAt.getTime()) : 0;
    const deadline = a.blockedAt && a.deadline.getTime() > a.blockedAt.getTime()
      ? new Date(Math.min(Date.now() + frozen, exam.endAt.getTime()))
      : new Date(Math.min(Date.now() + exam.durationMin * 60_000, exam.endAt.getTime()));
    const upd = await this.prisma.examAttempt.update({
      where: { id: a.id },
      data: { status: 'STARTED', blockedAt: null, violations: 0, deadline },
    });
    await this.audit.log({
      actorId: actor.id, action: 'exam.attempt-unblock', entity: 'exam_attempt', entityId: a.id,
      metadata: { examId, studentId },
    });
    return upd;
  }

  /** Kumpulkan paksa sesi siswa (sedang berjalan/diblokir) — dinilai apa adanya. */
  async forceSubmitAttempt(examId: string, studentId: string, actor: AuthUser) {
    const a = await this.attemptOf(examId, studentId);
    if (a.status === 'SUBMITTED') throw new ConflictException('Sesi ini sudah dinilai.');
    const r = await this.finalize(a.id, undefined, 'forced');
    await this.audit.log({
      actorId: actor.id, action: 'exam.attempt-force-submit', entity: 'exam_attempt', entityId: a.id,
      metadata: { examId, studentId },
    });
    return r;
  }

  /** Reset pengerjaan — hapus sesi + jawaban + nilai; siswa bisa masuk ulang dari awal.
   *  StudentAnswer hanya dihapus untuk soal milik ujian ini (soal bank asesmen bisa
   *  dipakai ujian/input lain — menghapusnya akan ikut menghapus data itu). */
  async resetAttempt(examId: string, studentId: string, actor: AuthUser) {
    const a = await this.attemptOf(examId, studentId);
    await this.prisma.$transaction(async (tx) => {
      await tx.examAnswer.deleteMany({ where: { attemptId: a.id } });
      await tx.grade.deleteMany({ where: { examId, studentId } });
      const ownQ = await tx.assessmentQuestion.findMany({ where: { examId }, select: { id: true } });
      if (ownQ.length) {
        await tx.studentAnswer.deleteMany({
          where: { questionId: { in: ownQ.map((q) => q.id) }, studentId },
        });
      }
      await tx.examAttempt.delete({ where: { id: a.id } });
    });
    await this.audit.log({
      actorId: actor.id, action: 'exam.attempt-reset', entity: 'exam_attempt', entityId: a.id,
      metadata: { examId, studentId, previousStatus: a.status },
    });
    return { reset: true };
  }

  /** Daftar soal (tanpa kunci) + jawaban tersimpan — untuk halaman pengerjaan. */
  async paper(token: string) {
    const attempt = await this.attemptOrThrow(token);
    await this.ensureLive(attempt);
    const exam = await this.cachedExam(attempt.examId);
    // Paket soal+bacaan dari cache bersama — burst 100+ siswa masuk serentak
    // di awal sesi hanya memuat paket dari DB sekali per 30 dtk, bukan
    // sekali per siswa. Jawaban tetap per-attempt (tidak di-cache).
    const [set, answers] = await Promise.all([
      this.cachedPaperSet(exam),
      this.prisma.examAnswer.findMany({
        where: { attemptId: attempt.id },
        select: { questionId: true, answer: true },
      }),
    ]);
    const questions = set.questions;
    const passages = set.passages;
    // Anti-bocor kunci: untuk JODOH, `pairs[].right` adalah jawaban benar —
    // jangan kirim ke siswa. Siswa hanya butuh `left` + pool `rights`.
    const sanitized = questions.map((q) => {
      if (q.type !== 'MATCHING') return q;
      const opts = (q.options ?? {}) as { pairs?: { left: string; right: string }[]; rights?: string[] };
      const pairs = opts.pairs ?? [];
      const rights = opts.rights?.length ? opts.rights : [...new Set(pairs.map((p) => p.right))];
      return { ...q, options: { ...opts, pairs: pairs.map((p) => ({ left: p.left })), rights } };
    });
    // Acak deterministik per attempt bila diminta — hash sederhana id+token.
    const ordered = exam.shuffle
      ? [...sanitized].sort((a, b) => this.seedOf(a.id, token) - this.seedOf(b.id, token))
      : sanitized;
    return {
      questions: ordered,
      passages,
      answers: Object.fromEntries(answers.map((a) => [a.questionId, a.answer])),
      deadline: attempt.deadline,
      serverNow: new Date(),
      remainingSec: Math.max(0, Math.floor((attempt.deadline.getTime() - Date.now()) / 1000)),
      violations: attempt.violations,
      warnAfter: exam.warnAfter,
      blockAfter: exam.blockAfter,
    };
  }

  private seedOf(id: string, token: string) {
    let h = 0;
    const s = id + token;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }

  /** Autosave satu jawaban. */
  async saveAnswer(token: string, dto: AnswerDto) {
    const attempt = await this.attemptOrThrow(token);
    await this.ensureLive(attempt);
    // Validasi soal dari cache — autosave adalah endpoint terpanas selama
    // ujian (100+ siswa mengetuk jawaban terus-menerus); query exam+soal
    // per autosave sebelumnya menggandakan beban DB tanpa manfaat.
    const set = await this.cachedPaperSet(attempt.examId);
    if (!set.ids.has(dto.questionId)) throw new BadRequestException('Soal tidak dikenal.');
    await this.prisma.examAnswer.upsert({
      where: { attemptId_questionId: { attemptId: attempt.id, questionId: dto.questionId } },
      update: { answer: dto.answer === undefined ? Prisma.JsonNull : (dto.answer as Prisma.InputJsonValue) },
      create: {
        attemptId: attempt.id,
        questionId: dto.questionId,
        answer: dto.answer === undefined ? Prisma.JsonNull : (dto.answer as Prisma.InputJsonValue),
      },
    });
    return { saved: true };
  }

  /** Autosave banyak jawaban sekaligus — flush saat pagehide (sendBeacon)
   *  dan cadangan saat submit. Jawaban di luar paket soal ujian diabaikan. */
  async saveAnswers(token: string, answers: Record<string, unknown>) {
    const attempt = await this.attemptOrThrow(token);
    await this.ensureLive(attempt);
    // Himpunan id soal dari cache — flush sendBeacon seluruh jawaban ini
    // datang serentak dari puluhan siswa saat sesi berakhir/ditutup.
    const valid = (await this.cachedPaperSet(attempt.examId)).ids;
    const ops = Object.entries(answers ?? {})
      .filter(([qid]) => valid.has(qid))
      .map(([questionId, answer]) =>
        this.prisma.examAnswer.upsert({
          where: { attemptId_questionId: { attemptId: attempt.id, questionId } },
          update: { answer: answer == null ? Prisma.JsonNull : (answer as Prisma.InputJsonValue) },
          create: {
            attemptId: attempt.id,
            questionId,
            answer: answer == null ? Prisma.JsonNull : (answer as Prisma.InputJsonValue),
          },
        }),
      );
    await this.prisma.$transaction(ops);
    return { saved: ops.length };
  }

  /** Kumpulkan & nilai — juga menyalin hasil ke StudentAnswer + Grade asesmen.
   *  `answers` = keadaan akhir jawaban di perangkat siswa — ditulis ulang di
   *  dalam transaksi penilaian agar autosave yang belum sempat mendarat tetap
   *  ikut dinilai (antrean balapan). */
  async submit(token: string, answers?: Record<string, unknown>) {
    const attempt = await this.attemptOrThrow(token);
    if (attempt.status === 'SUBMITTED') {
      const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: attempt.examId } });
      return { submitted: true, score: exam.showScore ? attempt.score : null, maxScore: attempt.maxScore };
    }
    return this.finalize(attempt.id, answers, 'manual');
  }

  private async finalize(attemptId: string, submitAnswers?: Record<string, unknown>, kind: 'manual' | 'forced' | 'auto' = 'manual') {
    return this.prisma.$transaction(async (tx) => {
      const attempt = await tx.examAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: { exam: { include: { assessment: true } } },
      });
      if (attempt.status === 'SUBMITTED') {
        return { submitted: true, score: attempt.exam.showScore ? attempt.score : null, maxScore: attempt.maxScore };
      }
      const hasOwn = await tx.assessmentQuestion.count({ where: { examId: attempt.examId } });
      const questions = await tx.assessmentQuestion.findMany({
        where: hasOwn ? { examId: attempt.examId } : { assessmentId: attempt.exam.assessmentId, examId: null },
      });
      const answers = await tx.examAnswer.findMany({ where: { attemptId } });
      const byQ = new Map(answers.map((a) => [a.questionId, a]));
      // Payload jawaban akhir dari perangkat — menang atas autosave yang
      // belum mendarat. Hanya soal paket ujian ini yang diterima.
      if (submitAnswers && typeof submitAnswers === 'object') {
        // Merge in-memory — penulisan digabung ke batch penilaian di bawah
        // (satu query multi-row). Upsert per-butir seperti sebelumnya berarti
        // ~80+ roundtrip sequential per submit; saat 100+ siswa terkumpul
        // serentak (atau auto-submit deadline bersamaan) itu mengunci pool
        // koneksi DB berdetik-detik.
        const valid = new Set(questions.map((q) => q.id));
        for (const [questionId, answer] of Object.entries(submitAnswers)) {
          if (!valid.has(questionId)) continue;
          const prev = byQ.get(questionId) as { answer: unknown } | undefined;
          if (prev) prev.answer = answer;
          else byQ.set(questionId, { answer } as never);
        }
      }
      let score = 0;
      let maxScore = 0;
      const rows: { qid: string; answer: unknown; correct: boolean; score: number }[] = [];
      for (const q of questions) {
        maxScore += q.weight;
        const g = gradeAnswer(q.type, q.key, byQ.get(q.id)?.answer ?? null, q.weight);
        score += g.score;
        rows.push({ qid: q.id, answer: byQ.get(q.id)?.answer ?? null, correct: g.isCorrect, score: g.score });
      }
      // Batch multi-row INSERT … ON CONFLICT — satu roundtrip per tabel,
      // bukan 2× jumlah soal. jsonb_array_elements memastikan payload tetap
      // ter-parameterisasi penuh (aman dari injection).
      if (rows.length) {
        const rowsJson = JSON.stringify(rows);
        await tx.$executeRaw`
          INSERT INTO exam_answers (id, attempt_id, question_id, answer, is_correct, score, created_at, updated_at)
          SELECT gen_random_uuid(), ${attemptId}::uuid, (r->>'qid')::uuid, r->'answer',
                 (r->>'correct')::boolean, (r->>'score')::int, now(), now()
          FROM jsonb_array_elements(${rowsJson}::jsonb) AS r
          ON CONFLICT (attempt_id, question_id) DO UPDATE SET
            answer = EXCLUDED.answer,
            is_correct = EXCLUDED.is_correct,
            score = EXCLUDED.score,
            updated_at = now()
        `;
        // Salin ke StudentAnswer → analisis butir & input manual tetap terpusat.
        // Peserta eksternal tidak punya student — jawaban cukup di exam_answers.
        const studentId = attempt.studentId;
        if (studentId) {
        await tx.$executeRaw`
          INSERT INTO student_answers (id, question_id, student_id, answer, is_correct, score, created_at, updated_at)
          SELECT gen_random_uuid(), (r->>'qid')::uuid, ${studentId}::uuid, r->'answer',
                 (r->>'correct')::boolean, (r->>'score')::int, now(), now()
          FROM jsonb_array_elements(${rowsJson}::jsonb) AS r
          ON CONFLICT (question_id, student_id) DO UPDATE SET
            answer = EXCLUDED.answer,
            is_correct = EXCLUDED.is_correct,
            score = EXCLUDED.score,
            updated_at = now()
        `;
        }
      }
      // Skala ke maxScore asesmen → masuk buku nilai (Grade) — hanya siswa
      // terdaftar; peserta eksternal dinilai di attempt saja (tidak masuk ledger).
      const scale = attempt.exam.assessment.maxScore || 100;
      const gradeScore = maxScore > 0 ? Math.round((score / maxScore) * scale) : 0;
      if (attempt.studentId) {
        await tx.grade.upsert({
          where: {
            examId_studentId: { examId: attempt.examId, studentId: attempt.studentId },
          },
          update: { score: gradeScore, assessmentId: attempt.exam.assessmentId },
          create: { examId: attempt.examId, assessmentId: attempt.exam.assessmentId, studentId: attempt.studentId, score: gradeScore },
        });
      }
      await tx.examAttempt.update({
        where: { id: attemptId },
        data: { status: 'SUBMITTED', submittedAt: new Date(), submitKind: kind, score, maxScore },
      });
      return {
        submitted: true,
        score: attempt.exam.showScore ? score : null,
        maxScore,
        gradeScore,
      };
    });
  }

  /** Hasil akhir untuk halaman siswa. */
  async result(token: string) {
    const attempt = await this.attemptOrThrow(token);
    const exam = await this.prisma.exam.findUniqueOrThrow({
      where: { id: attempt.examId },
      include: { subject: { select: { name: true } }, assessment: { include: { subject: { select: { name: true } } } } },
    });
    return {
      status: attempt.status,
      submittedAt: attempt.submittedAt,
      submitKind: attempt.submitKind,
      examTitle: exam.title,
      subject: exam.subject?.name ?? exam.assessment.subject?.name ?? '—',
      score: attempt.status === 'SUBMITTED' && exam.showScore ? attempt.score : null,
      maxScore: attempt.status === 'SUBMITTED' && exam.showScore ? attempt.maxScore : null,
    };
  }

  // ================= Monitor / hasil / analisis =================

  private async examClasses(exam: { academicYearId: string; classIds: unknown }) {
    const classes = await this.prisma.class.findMany({
      where: { id: { in: exam.classIds as string[] } },
      select: { id: true, name: true, gradeLevel: true },
      orderBy: { name: 'asc' },
    });
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        academicYearId: exam.academicYearId,
        classId: { in: classes.map((c) => c.id) },
        student: { status: 'ACTIVE' },
      },
      include: { student: { select: { id: true, name: true, nis: true } } },
      orderBy: { student: { name: 'asc' } },
    });
    return { classes, enrollments };
  }

  /** Monitor live per rombel — siapa masuk/sedang/selesai/belum + jawaban terisi. */
  async monitor(examId: string) {
    // Konsistensi seketika — sesi kedaluwarsa ujian ini dinilai sebelum
    // monitor dibaca, tanpa menunggu tick penyapu berikutnya.
    await this.sweepExpired(examId);
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      include: {
        attempts: {
          include: {
            student: { select: { id: true } },
            _count: { select: { answers: { where: { NOT: { answer: { equals: Prisma.JsonNull } } } } } },
          },
        },
      },
    });
    if (!exam) throw new NotFoundException('Ujian tidak ditemukan.');
    const now = Date.now();
    // Ujian eksternal/tryout: peserta bukan siswa ter-enrollment — bangun
    // pseudo-rombel dari partisipan agar pengawas tetap bisa memantau &
    // melakukan aksi (unblock/reset/kumpulkan) seperti ujian internal.
    if (exam.isExternal) {
      const participants = await this.prisma.externalParticipant.findMany({
        where: { examId },
        include: {
          attempts: {
            include: { _count: { select: { answers: { where: { NOT: { answer: { equals: Prisma.JsonNull } } } } } } },
          },
        },
        orderBy: { name: 'asc' },
      });
      const students = participants.map((pt) => {
        const a = pt.attempts[0];
        const flags: string[] = [];
        if (a?.status === 'SUBMITTED' && a.submittedAt && exam.durationMin > 0) {
          const usedMin = (a.submittedAt.getTime() - a.startedAt.getTime()) / 60_000;
          if (usedMin < exam.durationMin * 0.2) flags.push('SELESAI_CEPAT');
          if ((a._count?.answers ?? 0) === 0) flags.push('TANPA_JAWABAN');
        }
        if ((a?.enterCount ?? 0) > 2) flags.push('MASUK_BERKALI');
        const status = !a ? 'BELUM'
          : a.status === 'SUBMITTED' ? 'SELESAI'
          : a.status === 'BLOCKED' ? 'DIBLOKIR'
          : 'MENGERJAKAN';
        return {
          studentId: pt.id, // id peserta — aksi pengawas me-resolve keduanya
          name: pt.name,
          nis: `${pt.schoolOrigin} · ${pt.phone}`,
          external: true,
          status,
          answered: a?._count.answers ?? 0,
          startedAt: a?.startedAt ?? null,
          submittedAt: a?.submittedAt ?? null,
          remainingSec: a && a.status === 'STARTED' ? Math.max(0, Math.floor((a.deadline.getTime() - now) / 1000)) : null,
          score: a?.status === 'SUBMITTED' ? a.score : null,
          maxScore: a?.status === 'SUBMITTED' ? a.maxScore : null,
          enterCount: a?.enterCount ?? 0,
          violations: a?.violations ?? 0,
          blockedAt: a?.blockedAt ?? null,
          flags,
        };
      });
      return {
        examId,
        classes: [{
          classId: 'external',
          className: 'Peserta Tryout',
          gradeLevel: exam.gradeLevel ?? 0,
          total: students.length,
          done: students.filter((x) => x.status === 'SELESAI').length,
          working: students.filter((x) => x.status === 'MENGERJAKAN').length,
          violations: students.filter((x) => x.flags.length > 0 || x.violations > 0 || x.status === 'DIBLOKIR').length,
          students,
        }],
      };
    }
    const { classes, enrollments } = await this.examClasses(exam);
    const byStudent = new Map(exam.attempts.map((a) => [a.studentId, a]));
    return {
      examId,
      classes: classes.map((c) => {
        const students = enrollments
          .filter((e) => e.classId === c.id)
          .map((e) => {
            const a = byStudent.get(e.student.id);
            // Heuristik pelanggaran: submit terlalu cepat, tanpa jawaban, masuk berkali-kali.
            const flags: string[] = [];
            if (a?.status === 'SUBMITTED' && a.submittedAt && exam.durationMin > 0) {
              const usedMin = (a.submittedAt.getTime() - a.startedAt.getTime()) / 60_000;
              if (usedMin < exam.durationMin * 0.2) flags.push('SELESAI_CEPAT');
              if ((a._count?.answers ?? 0) === 0) flags.push('TANPA_JAWABAN');
            }
            if ((a?.enterCount ?? 0) > 2) flags.push('MASUK_BERKALI');
            const status = !a ? 'BELUM'
              : a.status === 'SUBMITTED' ? 'SELESAI'
              : a.status === 'BLOCKED' ? 'DIBLOKIR'
              : 'MENGERJAKAN';
            return {
              studentId: e.student.id,
              name: e.student.name,
              nis: e.student.nis,
              status,
              answered: a?._count.answers ?? 0,
              startedAt: a?.startedAt ?? null,
              submittedAt: a?.submittedAt ?? null,
              remainingSec: a && a.status === 'STARTED' ? Math.max(0, Math.floor((a.deadline.getTime() - now) / 1000)) : null,
              score: a?.status === 'SUBMITTED' ? a.score : null,
              maxScore: a?.status === 'SUBMITTED' ? a.maxScore : null,
              enterCount: a?.enterCount ?? 0,
              violations: a?.violations ?? 0,
              blockedAt: a?.blockedAt ?? null,
              flags,
            };
          });
        return {
          classId: c.id,
          className: c.name,
          gradeLevel: c.gradeLevel,
          total: students.length,
          done: students.filter((s) => s.status === 'SELESAI').length,
          working: students.filter((s) => s.status === 'MENGERJAKAN').length,
          violations: students.filter((s) => s.flags.length > 0 || s.violations > 0 || s.status === 'DIBLOKIR').length,
          students,
        };
      }),
    };
  }

  /** Rekap nilai per rombel — semua siswa terdaftar + skor & nilai ledger. */
  async results(examId: string, classId: string | undefined, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, false);
    // Ujian eksternal: peserta bukan siswa — bangun pseudo-rombel dari partisipan
    // agar seluruh UI hasil (tabel, Excel, jawaban per butir) tetap bekerja.
    if (exam.isExternal) {
      const participants = await this.prisma.externalParticipant.findMany({
        where: { examId },
        include: { attempts: true },
        orderBy: { name: 'asc' },
      });
      const scaleExt = exam.assessment.maxScore || 100;
      return {
        exam: { id: exam.id, title: exam.title, assessmentId: exam.assessmentId, maxScore: participants.reduce((m, p) => Math.max(m, p.attempts[0]?.maxScore ?? 0), 0) },
        classes: [{
          classId: 'external',
          className: 'Peserta Eksternal',
          gradeLevel: 0,
          students: participants.map((pt) => {
            const a = pt.attempts[0];
            return {
              studentId: pt.id,
              nis: null,
              name: pt.name,
              status: a?.status ?? 'NONE',
              score: a?.score ?? null,
              maxScore: a?.maxScore ?? null,
              gradeScore: a?.status === 'SUBMITTED' && a.score != null && a.maxScore ? Math.round((a.score / a.maxScore) * scaleExt) : null,
              submittedAt: a?.submittedAt ?? null,
              schoolOrigin: pt.schoolOrigin,
              phone: pt.phone,
            };
          }),
        }],
      };
    }
    const { classes, enrollments } = await this.examClasses(exam);
    const classIds = classId ? [classId] : classes.map((c) => c.id);
    const attempts = await this.prisma.examAttempt.findMany({
      where: { examId, studentId: { in: enrollments.filter((e) => classIds.includes(e.classId)).map((e) => e.studentId) } },
    });
    const byStudent = new Map(attempts.map((a) => [a.studentId, a]));
    const grades = await this.prisma.grade.findMany({
      where: {
        studentId: { in: enrollments.map((e) => e.studentId) },
        OR: [{ examId }, { assessmentId: exam.assessmentId, examId: null }],
      },
    });
    // Prefer nilai bertaut ke ujian; grade lama (assesmen saja) jadi cadangan.
    const gradeOf = new Map<string, number>();
    for (const g of grades) if (!g.examId) gradeOf.set(g.studentId, g.score);
    for (const g of grades) if (g.examId) gradeOf.set(g.studentId, g.score);
    const maxScore = attempts.reduce((m, a) => Math.max(m, a.maxScore ?? 0), 0);
    const scale = exam.assessment.maxScore || 100;
    // Fallback: Grade belum tertulis (attempt lama) → hitung dari skor mentah.
    const gradeFor = (studentId: string, a: (typeof attempts)[number] | undefined) => {
      const g = gradeOf.get(studentId);
      if (g != null) return g;
      if (a?.status === 'SUBMITTED' && a.score != null && a.maxScore) {
        return Math.round((a.score / a.maxScore) * scale);
      }
      return null;
    };
    return {
      exam: { id: exam.id, title: exam.title, assessmentId: exam.assessmentId, maxScore },
      classes: classes
        .filter((c) => classIds.includes(c.id))
        .map((c) => ({
          classId: c.id,
          className: c.name,
          gradeLevel: c.gradeLevel,
          students: enrollments
            .filter((e) => e.classId === c.id)
            .map((e) => {
              const a = byStudent.get(e.student.id);
              return {
                studentId: e.student.id,
                name: e.student.name,
                nis: e.student.nis,
                status: !a ? 'BELUM' : a.status,
                score: a?.status === 'SUBMITTED' ? a.score : null,
                maxScore: a?.status === 'SUBMITTED' ? a.maxScore : null,
                gradeScore: gradeFor(e.student.id, a),
                submittedAt: a?.submittedAt ?? null,
              };
            }),
        })),
    };
  }

  /** Analisis butir per rombel — % benar, tersukar/termudah. */
  async analysis(examId: string, classId: string | undefined, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, false);
    const questions = await this.prisma.assessmentQuestion.findMany({
      where: await this.examQuestionWhere(exam),
      orderBy: { number: 'asc' },
    });
    let studentIds: string[] | undefined;
    if (classId) {
      const enr = await this.prisma.enrollment.findMany({
        where: { classId, academicYearId: exam.academicYearId, student: { status: 'ACTIVE' } },
        select: { studentId: true },
      });
      studentIds = enr.map((e) => e.studentId);
    }
    const answers = await this.prisma.examAnswer.findMany({
      where: {
        questionId: { in: questions.map((q) => q.id) },
        attempt: { examId, status: 'SUBMITTED', ...(studentIds ? { studentId: { in: studentIds } } : {}) },
      },
    });
    const byQ = new Map<string, typeof answers>();
    for (const a of answers) {
      const arr = byQ.get(a.questionId) ?? [];
      arr.push(a);
      byQ.set(a.questionId, arr);
    }
    const rows = questions.map((q) => {
      const ans = byQ.get(q.id) ?? [];
      const correct = ans.filter((a) => a.isCorrect === true).length;
      const avg = ans.length ? ans.reduce((s, a) => s + a.score, 0) / ans.length : 0;
      return {
        id: q.id, number: q.number, type: q.type, weight: q.weight,
        prompt: q.prompt, key: q.key, options: q.options,
        answered: ans.length, correct,
        correctPct: ans.length ? Math.round((correct / ans.length) * 100) : null,
        avgScore: Math.round(avg * 100) / 100,
        difficulty: ans.length ? (avg / q.weight >= 0.75 ? 'Mudah' : avg / q.weight >= 0.4 ? 'Sedang' : 'Sukar') : null,
      };
    });
    return {
      questions: rows,
      easiest: rows.filter((r) => r.correctPct !== null).sort((a, b) => b.correctPct! - a.correctPct!).slice(0, 5),
      hardest: rows.filter((r) => r.correctPct !== null).sort((a, b) => a.correctPct! - b.correctPct!).slice(0, 5),
    };
  }

  /** Matriks jawaban siswa × soal untuk satu rombel (rekap jawaban). */
  async answerMatrix(examId: string, classId: string, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, false);
    const questions = await this.prisma.assessmentQuestion.findMany({
      where: await this.examQuestionWhere(exam),
      orderBy: { number: 'asc' },
      select: { id: true, number: true, type: true, weight: true, key: true, prompt: true },
    });
    const enr = await this.prisma.enrollment.findMany({
      where: { classId, academicYearId: exam.academicYearId, student: { status: 'ACTIVE' } },
      include: { student: { select: { id: true, name: true, nis: true } } },
      orderBy: { student: { name: 'asc' } },
    });
    const attempts = await this.prisma.examAttempt.findMany({
      where: { examId, studentId: { in: enr.map((e) => e.studentId) } },
      include: { answers: true },
    });
    const aByStudent = new Map(attempts.map((a) => [a.studentId, a]));
    return {
      questions,
      students: enr.map((e) => {
        const att = aByStudent.get(e.student.id);
        const byQ = new Map(att?.answers.map((a) => [a.questionId, a]) ?? []);
        return {
          studentId: e.student.id,
          name: e.student.name,
          nis: e.student.nis,
          status: !att ? 'BELUM' : att.status,
          score: att?.status === 'SUBMITTED' ? att.score : null,
          cells: questions.map((q) => {
            const a = byQ.get(q.id);
            return a ? { answer: a.answer, isCorrect: a.isCorrect, score: a.score } : null;
          }),
        };
      }),
    };
  }

  /** Ekspor Excel: Rekap Nilai per rombel + Analisis Butir + Rekap Jawaban. */
  /** Detail jawaban per butir untuk satu siswa — untuk modal "lihat jawaban" di Hasil & Analisis. */
  async examAnswerDetail(examId: string, studentId: string, user: AuthUser) {
    await this.scopeOk(user, examId, false);
    let student: { id: string; name: string; nisn: string | null } | null = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, name: true, nisn: true },
    });
    if (!student) {
      const pt = await this.prisma.externalParticipant.findUniqueOrThrow({
        where: { id: studentId },
        select: { id: true, name: true },
      });
      student = { id: pt.id, name: pt.name, nisn: null };
    }
    const attempt = await this.prisma.examAttempt.findFirst({
      where: { examId, OR: [{ studentId }, { participantId: studentId }] },
      include: { answers: true },
    });
    const questions = await this.prisma.assessmentQuestion.findMany({
      where: { examId },
      orderBy: { number: 'asc' },
    });
    const byQ = new Map((attempt?.answers ?? []).map((a) => [a.questionId, a]));
    return {
      student,
      attempt: attempt
        ? { status: attempt.status, score: attempt.score, maxScore: attempt.maxScore, submittedAt: attempt.submittedAt }
        : null,
      items: questions.map((q) => {
        const a = byQ.get(q.id);
        return {
          number: q.number,
          type: q.type,
          weight: q.weight,
          prompt: q.prompt,
          options: q.options,
          key: q.key,
          answer: a?.answer ?? null,
          isCorrect: a?.isCorrect ?? null,
          score: a?.score ?? 0,
        };
      }),
    };
  }

  /** Format jawaban/kunci jadi teks ringkas untuk Excel — indeks PG jadi huruf. */
  private fmtAnswerText(v: unknown): string {
    if (v === null || v === undefined) return '';
    const letter = (n: number) => String.fromCharCode(65 + n);
    if (typeof v === 'number') return letter(v);
    if (Array.isArray(v)) {
      if (v.every((x) => typeof x === 'number')) return (v as number[]).map(letter).join(', ');
      return JSON.stringify(v);
    }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (Array.isArray(o.choices)) return this.fmtAnswerText(o.choices);
      if (Array.isArray(o.pairs)) return (o.pairs as unknown[]).map((pr) => {
        const pair = pr as Record<string, unknown>;
        return `${pair.left ?? ''}→${pair.right ?? ''}`;
      }).join('; ');
      if (Array.isArray(o.statements)) return (o.statements as unknown[]).map((st, i) => {
        const s = st as Record<string, unknown>;
        return `${i + 1}:${s.answer === true ? 'B' : s.answer === false ? 'S' : s.answer ?? '—'}`;
      }).join(' ');
      return JSON.stringify(v);
    }
    return String(v);
  }

  /** Excel rekap jawaban — mode 'all': matriks siswa × butir (skor per butir);
   *  mode satu siswa: rincian jawaban vs kunci per butir. */
  async answersExcel(examId: string, studentId: string | undefined, user: AuthUser): Promise<Buffer> {
    const exam = await this.scopeOk(user, examId, false);
    const questions = await this.prisma.assessmentQuestion.findMany({
      where: { examId },
      orderBy: { number: 'asc' },
    });
    const wb = XLSX.utils.book_new();
    if (studentId) {
      const d = await this.examAnswerDetail(examId, studentId, user);
      const rows: (string | number)[][] = [
        ['No', 'Tipe', 'Jawaban Siswa', 'Kunci', 'Benar', 'Skor', 'Bobot'],
        ...d.items.map((it) => [
          it.number, it.type,
          this.fmtAnswerText(it.answer),
          this.fmtAnswerText(it.key),
          it.isCorrect === null ? '—' : it.isCorrect ? 'Ya' : 'Tidak',
          it.score, it.weight,
        ]),
        ['', '', '', '', 'TOTAL', d.items.reduce((acc, x) => acc + x.score, 0), d.items.reduce((acc, x) => acc + x.weight, 0)],
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [{ wch: 5 }, { wch: 8 }, { wch: 40 }, { wch: 30 }, { wch: 8 }, { wch: 7 }, { wch: 7 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Jawaban ' + d.student.name.slice(0, 20));
    } else {
      const { classes, enrollments } = await this.examClasses(exam);
      const attempts = await this.prisma.examAttempt.findMany({
        where: { examId },
        include: { answers: true },
      });
      if (exam.isExternal) {
        const parts = await this.prisma.externalParticipant.findMany({ where: { examId }, orderBy: { name: 'asc' } });
        const byPart = new Map(attempts.filter((a) => a.participantId).map((a) => [a.participantId as string, a]));
        const head = ['Asal Sekolah', 'No. HP', 'Nama', ...questions.map((q) => `S${q.number}`), 'Total', 'Skor Maks'];
        const rows: (string | number)[][] = [head];
        for (const pt of parts) {
          const att = byPart.get(pt.id);
          const ansByQ = new Map((att?.answers ?? []).map((a) => [a.questionId, a]));
          rows.push([
            pt.schoolOrigin ?? '', pt.phone, pt.name,
            ...questions.map((q) => ansByQ.get(q.id)?.score ?? (att ? 0 : '')),
            att?.score ?? '', att?.maxScore ?? '',
          ]);
        }
        const ws = XLSX.utils.aoa_to_sheet(rows);
        ws['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 26 }, ...questions.map(() => ({ wch: 5 })), { wch: 8 }, { wch: 9 }];
        XLSX.utils.book_append_sheet(wb, ws, 'Skor per Butir');
        return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      }
      const byStudent = new Map(attempts.map((a) => [a.studentId, a]));
      const students = await this.prisma.student.findMany({
        where: { id: { in: enrollments.map((e) => e.studentId) } },
        select: { id: true, name: true, nisn: true },
      });
      const stuById = new Map(students.map((x) => [x.id, x]));
      const clsName = new Map(classes.map((c) => [c.id, c.name]));
      const head = ['Rombel', 'NIS', 'Nama', ...questions.map((q) => `S${q.number}`), 'Total', 'Skor Maks'];
      const rows: (string | number)[][] = [head];
      const sorted = [...enrollments].sort((a, b) => {
        const sa = stuById.get(a.studentId)?.name ?? '';
        const sb = stuById.get(b.studentId)?.name ?? '';
        return (clsName.get(a.classId) ?? '').localeCompare(clsName.get(b.classId) ?? '') || sa.localeCompare(sb);
      });
      for (const en of sorted) {
        const stu = stuById.get(en.studentId);
        const att = byStudent.get(en.studentId);
        const ansByQ = new Map((att?.answers ?? []).map((a) => [a.questionId, a]));
        rows.push([
          clsName.get(en.classId) ?? '', stu?.nisn ?? '', stu?.name ?? '',
          ...questions.map((q) => ansByQ.get(q.id)?.score ?? (att ? 0 : '')),
          att?.score ?? '', att?.maxScore ?? '',
        ]);
      }
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [{ wch: 9 }, { wch: 12 }, { wch: 28 }, ...questions.map(() => ({ wch: 5 })), { wch: 8 }, { wch: 9 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Skor per Butir');
      // Sheet 2 — jawaban mentah per butir (huruf pilihan)
      const head2 = ['Rombel', 'NIS', 'Nama', ...questions.map((q) => `S${q.number}`)];
      const rows2: (string | number)[][] = [head2];
      for (const en of sorted) {
        const stu = stuById.get(en.studentId);
        const att = byStudent.get(en.studentId);
        const ansByQ = new Map((att?.answers ?? []).map((a) => [a.questionId, a]));
        rows2.push([
          clsName.get(en.classId) ?? '', stu?.nisn ?? '', stu?.name ?? '',
          ...questions.map((q) => {
            const a = ansByQ.get(q.id);
            return a ? this.fmtAnswerText(a.answer) : '';
          }),
        ]);
      }
      // baris kunci di atas (sesudah header) untuk pembandingan cepat
      rows2.splice(1, 0, ['', '', '** KUNCI **', ...questions.map((q) => this.fmtAnswerText(q.key))]);
      const ws2 = XLSX.utils.aoa_to_sheet(rows2);
      ws2['!cols'] = [{ wch: 9 }, { wch: 12 }, { wch: 28 }, ...questions.map(() => ({ wch: 6 }))];
      XLSX.utils.book_append_sheet(wb, ws2, 'Jawaban per Butir');
    }
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  /** Daftar peserta eksternal + status pengerjaan — untuk tab peserta di OP. */
  async examParticipants(examId: string, user: AuthUser) {
    await this.scopeOk(user, examId, false);
    const parts = await this.prisma.externalParticipant.findMany({
      where: { examId },
      include: { attempts: { select: { status: true, score: true, maxScore: true, submittedAt: true, violations: true } } },
      orderBy: { name: 'asc' },
    });
    return parts.map((pt) => ({
      id: pt.id, name: pt.name, schoolOrigin: pt.schoolOrigin, phone: pt.phone,
      createdAt: pt.createdAt,
      attempt: pt.attempts[0] ?? null,
    }));
  }

  /** Export Excel daftar peserta eksternal (data calon siswa). */
  async participantsExcel(examId: string, user: AuthUser): Promise<Buffer> {
    const rows = await this.examParticipants(examId, user);
    const data: (string | number)[][] = [
      ['No', 'Nama', 'Asal Sekolah', 'No. HP', 'Status', 'Skor', 'Skor Maks', 'Dikumpulkan'],
      ...rows.map((r, i) => [
        i + 1, r.name, r.schoolOrigin ?? '', r.phone,
        r.attempt ? (r.attempt.status === 'SUBMITTED' ? 'Selesai' : r.attempt.status === 'BLOCKED' ? 'Diblokir' : 'Mengerjakan') : 'Terdaftar',
        r.attempt?.score ?? '', r.attempt?.maxScore ?? '',
        r.attempt?.submittedAt ? new Date(r.attempt.submittedAt).toLocaleString('id-ID') : '',
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 22 }, { wch: 15 }, { wch: 12 }, { wch: 7 }, { wch: 9 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Peserta Tryout');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  async resultsExcel(examId: string, classId: string | undefined, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, false);
    const [res, ana] = await Promise.all([
      this.results(examId, classId, user),
      this.analysis(examId, classId, user),
    ]);
    const wb = XLSX.utils.book_new();
    // Sheet 1 — rekap nilai semua rombel terpilih
    const rows: (string | number)[][] = [['Rombel', 'NIS', 'Nama', 'Status', 'Skor', 'Skor Maks', 'Nilai Akhir', 'Dikumpulkan']];
    for (const c of res.classes) {
      for (const s of c.students) {
        rows.push([
          c.className, s.nis ?? '', s.name,
          s.status === 'SUBMITTED' ? 'Selesai' : s.status === 'STARTED' ? 'Mengerjakan' : 'Belum',
          s.score ?? '', s.maxScore ?? '', s.gradeScore ?? '',
          s.submittedAt ? new Date(s.submittedAt).toLocaleString('id-ID') : '',
        ]);
      }
    }
    const ws1 = XLSX.utils.aoa_to_sheet(rows);
    ws1['!cols'] = [{ wch: 8 }, { wch: 12 }, { wch: 30 }, { wch: 12 }, { wch: 8 }, { wch: 9 }, { wch: 10 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, ws1, 'Rekap Nilai');
    // Sheet 2 — analisis butir
    const ws2 = XLSX.utils.aoa_to_sheet([
      ['No', 'Tipe', 'Soal', 'Bobot', 'Terjawab', 'Benar', '% Benar', 'Rata-rata', 'Tingkat'],
      ...ana.questions.map((q) => [
        q.number, q.type, (q.prompt ?? '').slice(0, 200), q.weight, q.answered, q.correct,
        q.correctPct ?? '', q.avgScore, q.difficulty ?? '',
      ] as (string | number)[]),
    ]);
    ws2['!cols'] = [{ wch: 4 }, { wch: 10 }, { wch: 60 }, { wch: 6 }, { wch: 8 }, { wch: 6 }, { wch: 7 }, { wch: 8 }, { wch: 8 }];
    XLSX.utils.book_append_sheet(wb, ws2, 'Analisis Butir');
    // Sheet 3 — rekap jawaban (bila rombel tunggal)
    if (res.classes.length === 1 && classId) {
      const mx = await this.answerMatrix(examId, classId, user);
      const ws3 = XLSX.utils.aoa_to_sheet([
        ['NIS', 'Nama', ...mx.questions.map((q) => `S${q.number}`), 'Skor'],
        ...mx.students.map((s) => [
          s.nis ?? '', s.name,
          ...s.cells.map((c) => (c === null ? '' : c.isCorrect === true ? 'B' : c.isCorrect === false ? 'S' : '·')),
          s.score ?? '',
        ] as (string | number)[]),
      ]);
      ws3['!cols'] = [{ wch: 12 }, { wch: 30 }, ...mx.questions.map(() => ({ wch: 4 })), { wch: 8 }];
      XLSX.utils.book_append_sheet(wb, ws3, `Jawaban ${res.classes[0]!.className}`);
    }
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  /** Edit nilai akhir di ledger (Grade) — guru mapel scope / admin. */
  async updateGrade(examId: string, studentId: string, score: number, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, true);
    const scale = (await this.prisma.assessment.findUniqueOrThrow({ where: { id: exam.assessmentId } })).maxScore || 100;
    if (score < 0 || score > scale) {
      throw new BadRequestException(`Nilai harus 0–${scale}.`);
    }
    const grade = await this.prisma.grade.upsert({
      where: { examId_studentId: { examId, studentId } },
      update: { score: Math.round(score), assessmentId: exam.assessmentId },
      create: { examId, assessmentId: exam.assessmentId, studentId, score: Math.round(score) },
    });
    await this.audit.log({
      actorId: user.id, action: 'exam.grade-update', entity: 'exam', entityId: examId,
      metadata: { studentId, score: Math.round(score) },
    });
    return grade;
  }

  // ================= Soal ujian (milik ujian — model baru) =================

  async examQuestions(examId: string, user: AuthUser) {
    await this.scopeOk(user, examId, false);
    const own = await this.ops.listExamQuestions(examId);
    if (own.length) return own;
    // Fallback: ujian legacy tanpa soal sendiri — pakai bank asesmen.
    const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: examId }, select: { assessmentId: true } });
    return this.prisma.assessmentQuestion.findMany({
      where: { assessmentId: exam.assessmentId, examId: null },
      orderBy: { number: 'asc' },
      include: { _count: { select: { answers: true } } },
    });
  }

  async setExamQuestions(examId: string, questions: Parameters<OpsService['setExamQuestions']>[1], user: AuthUser) {
    await this.scopeOk(user, examId, true);
    for (const q of questions) {
      if (!['MCQ', 'MCQ_COMPLEX', 'TRUE_FALSE', 'TRUE_FALSE_COMPLEX', 'MATCHING'].includes(q.type)) {
        throw new BadRequestException(`Tipe soal ${q.type} tidak didukung — hanya PG/PGK/BS/BSK/Menjodohkan.`);
      }
    }
    const r = await this.ops.setExamQuestions(examId, questions);
    this.invalidateExamCache(examId);
    const attempts = await this.prisma.examAttempt.count({ where: { examId } });
    await this.audit.log({ actorId: user.id, action: 'exam.questions-set', entity: 'exam', entityId: examId, metadata: { count: r.count, attemptsLive: attempts } });
    return { ...r, ...(attempts ? { warning: `Ujian sedang/sudah dikerjakan ${attempts} siswa — perubahan soal berlaku untuk penilaian berikutnya.` } : {}) };
  }

  async importExamQuestions(examId: string, file: Express.Multer.File, user: AuthUser) {
    await this.scopeOk(user, examId, true);
    const name = file.originalname.toLowerCase();
    let questions: Parameters<OpsService['setExamQuestions']>[1];
    let passages: Parameters<OpsService['setExamQuestions']>[2];
    if (name.endsWith('.docx')) {
      const r = await this.ops.parseQuestionDocx(file);
      questions = r.questions; passages = r.passages;
    } else {
      questions = this.ops.parseQuestionWorkbook(file);
      passages = this.ops.parsePassageSheet(file);
    }
    for (const q of questions) {
      if (!['MCQ', 'MCQ_COMPLEX', 'TRUE_FALSE', 'TRUE_FALSE_COMPLEX', 'MATCHING'].includes(q.type)) {
        throw new BadRequestException(`Tipe soal ${q.type} tidak didukung — hanya PG/PGK/BS/BSK/Menjodohkan.`);
      }
    }
    const r = await this.ops.setExamQuestions(examId, questions, passages);
    this.invalidateExamCache(examId);
    const attempts = await this.prisma.examAttempt.count({ where: { examId } });
    await this.audit.log({ actorId: user.id, action: 'exam.questions-import', entity: 'exam', entityId: examId, metadata: { count: r.count, attemptsLive: attempts } });
    return { ...r, ...(attempts ? { warning: `Ujian sedang/sudah dikerjakan ${attempts} siswa — perubahan soal berlaku untuk penilaian berikutnya.` } : {}) };
  }

  async examPassages(examId: string, user: AuthUser) {
    const exam = await this.scopeOk(user, examId, false);
    return this.ops.listPassages(exam.assessmentId);
  }

  /** Template impor soal ujian — pakai generator yang sama dengan asesmen. */
  examQuestionTemplate(format: 'xlsx' | 'docx', counts?: { pg?: number; pgk?: number; bs?: number; bsk?: number }) {
    return format === 'docx'
      ? this.ops.questionTemplateDocx()
      : this.ops.questionTemplateXlsx(counts);
  }

  /** Preview impor soal ujian (tanpa menyimpan). */
  async previewImportExamQuestions(file: Express.Multer.File, user: AuthUser, examId: string) {
    await this.scopeOk(user, examId, true);
    const name = file.originalname.toLowerCase();
    if (name.endsWith('.docx')) return this.ops.parseQuestionDocx(file);
    return { questions: this.ops.parseQuestionWorkbook(file), passages: this.ops.parsePassageSheet(file) };
  }

  /** Gambar soal/bacaan hasil impor — key `qmedia/<uuid>.<ext>`. */
  async questionMedia(key: string) {
    if (!/^qmedia\/[\w-]+\.(png|jpe?g|gif|webp)$/i.test(key)) throw new BadRequestException('Key media tidak valid.');
    let buf: Buffer;
    try {
      buf = await this.storage.getObjectBuffer(key);
    } catch {
      throw new NotFoundException('Media tidak ditemukan.');
    }
    const mime = /jpe?g$/i.test(key) ? 'image/jpeg' : `image/${key.split('.').pop()}`;
    return { buf, mime };
  }
}
