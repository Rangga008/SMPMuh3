import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../core/prisma/prisma.service';
import type {
  AttendanceEntryDto,
  BosHonorDto,
  CreateLoanDto,
  CreatePayrollRunDto,
  DeductionTypeDto,
  EmployeeDeductionDto,
  EmployeeHonorDto,
  EmployeePayrollSettingsDto,
  HonorTypeDto,
  PayScaleDto,
  UpdateLoanDto,
  UpdatePayrollItemDto,
  UpdatePayrollRunDto,
  UpdatePayScaleDto,
} from './dto/payroll.dto';

const monthRange = (month: string) => {
  const [y, m] = month.split('-').map((x) => Number(x) || 0);
  return { gte: new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)), lt: new Date(Date.UTC(y ?? 1970, m ?? 1, 1)) };
};

/** Rentang absen sebuah run — periode per tanggal (mis. 21 lalu → 19 ini),
    fallback ke bulan kalender untuk run lama tanpa period_start/end. */
const runRange = (run: { month: string; periodStart: Date | null; periodEnd: Date | null }) =>
  run.periodStart && run.periodEnd
    ? { gte: run.periodStart, lt: new Date(run.periodEnd.getTime() + 86400000) }
    : monthRange(run.month);

/** Label periode singkat untuk catatan/jurnal — "21 Nov–19 Des" atau "2026-12". */
const runLabel = (run: { month: string; periodStart: Date | null; periodEnd: Date | null }) => {
  if (!run.periodStart || !run.periodEnd) return run.month;
  const f = (d: Date) =>
    d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${f(run.periodStart)}–${f(run.periodEnd)}`;
};

/** Jepit tanggal ke panjang bulan (mis. 31 di Februari → 28/29). */
const clampDay = (year: number, month1to12: number, day: number) => {
  const dim = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return new Date(Date.UTC(year, month1to12 - 1, Math.min(Math.max(1, day), dim)));
};

const parseDay = (s: string) => {
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

const PENSION_KEY = 'pensiun';
const SALARY_CATEGORY_KEY = 'ops_gaji';

/** JP hadir satu hari: isian JP langsung >0, selain itu durasi tap masuk→pulang ÷ menit-per-JP. */
const attendanceDayJp = (
  a: { teachingJp: number; checkInAt: Date | null; checkOutAt: Date | null },
  lessonMin: number,
) =>
  a.teachingJp > 0
    ? a.teachingJp
    : a.checkInAt && a.checkOutAt
      ? Math.round(
          Math.max(0, Math.round((a.checkOutAt.getTime() - a.checkInAt.getTime()) / 60000)) / lessonMin,
        )
      : 0;

/** Perkiraan menit hadir (referensi saja) — JP × menit-per-JP atau durasi tap. */
const attendanceDayMinutes = (
  a: { teachingJp: number; checkInAt: Date | null; checkOutAt: Date | null },
  lessonMin: number,
) =>
  a.teachingJp > 0
    ? Math.round(a.teachingJp * lessonMin)
    : a.checkInAt && a.checkOutAt
      ? Math.max(0, Math.round((a.checkOutAt.getTime() - a.checkInAt.getTime()) / 60000))
      : 0;

/** Format jam pelajaran — buang .0 (mis. 203 bukan 203,0). */
const fmtJp = (jp: number) =>
  `${(+jp.toFixed(1)).toLocaleString('id-ID')} JP`;

@Injectable()
export class PayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private assertMonth(m: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
      throw new BadRequestException('Format bulan harus YYYY-MM');
    }
    return m;
  }

  // ---------- Pay scale ----------

  listPayScales() {
    return this.prisma.payScale.findMany({
      orderBy: { minYears: 'asc' },
      include: { _count: { select: { employees: true } } },
    });
  }

  async createPayScale(dto: PayScaleDto, actorId: string) {
    const scale = await this.prisma.payScale.create({
      data: {
        name: dto.name,
        minYears: dto.minYears,
        maxYears: dto.maxYears ?? null,
        hourlyRate: dto.hourlyRate,
        transportRate: dto.transportRate,
        isActive: dto.isActive ?? true,
      },
    });
    await this.audit.log({ actorId, action: 'payroll.payscale.create', entity: 'pay_scale', entityId: scale.id });
    return scale;
  }

  async updatePayScale(id: string, dto: UpdatePayScaleDto, actorId: string) {
    const s = await this.prisma.payScale.findUnique({ where: { id } });
    await this.refreshDraftRuns();
    if (!s) throw new NotFoundException('Golongan tidak ditemukan');
    const u = await this.prisma.payScale.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.minYears !== undefined ? { minYears: dto.minYears } : {}),
        ...(dto.maxYears !== undefined ? { maxYears: dto.maxYears } : {}),
        ...(dto.hourlyRate !== undefined ? { hourlyRate: dto.hourlyRate } : {}),
        ...(dto.transportRate !== undefined ? { transportRate: dto.transportRate } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.audit.log({ actorId, action: 'payroll.payscale.update', entity: 'pay_scale', entityId: id });
    return u;
  }

  async deletePayScale(id: string, actorId: string) {
    const used = await this.prisma.employee.count({ where: { payScaleId: id } });
    if (used > 0) {
      throw new ConflictException(`Golongan masih dipakai ${used} pegawai`);
    }
    await this.prisma.payScale.delete({ where: { id } });
    await this.audit.log({ actorId, action: 'payroll.payscale.delete', entity: 'pay_scale', entityId: id });
    await this.refreshDraftRuns();
    return { deleted: true };
  }

  /** Pengaturan payroll global — tarif potongan keterlambatan dari data absensi. */
  getPayrollSettings() {
    return this.prisma.payrollSetting.upsert({
      where: { id: 'global' },
      update: {},
      create: { id: 'global' },
    });
  }

  async updatePayrollSettings(
    dto: { lateDeductionPerDay?: number; lateDeductionPerMin?: number; lessonMinutes?: number; periodStartDay?: number; periodEndDay?: number },
    actorId: string,
  ) {
    const s = await this.prisma.payrollSetting.upsert({
      where: { id: 'global' },
      update: {
        ...(dto.lateDeductionPerDay !== undefined
          ? { lateDeductionPerDay: Math.max(0, dto.lateDeductionPerDay) }
          : {}),
        ...(dto.lateDeductionPerMin !== undefined
          ? { lateDeductionPerMin: Math.max(0, dto.lateDeductionPerMin) }
          : {}),
        ...(dto.lessonMinutes !== undefined
          ? { lessonMinutes: Math.min(240, Math.max(5, Math.round(dto.lessonMinutes))) }
          : {}),
        ...(dto.periodStartDay !== undefined
          ? { periodStartDay: Math.min(31, Math.max(1, Math.round(dto.periodStartDay))) }
          : {}),
        ...(dto.periodEndDay !== undefined
          ? { periodEndDay: Math.min(31, Math.max(1, Math.round(dto.periodEndDay))) }
          : {}),
      },
      create: { id: 'global' },
    });
    await this.audit.log({
      actorId,
      action: 'payroll.settings.update',
      entity: 'payroll_setting',
      entityId: 'global',
      metadata: JSON.parse(JSON.stringify(dto)) as Record<string, number>,
    });
    await this.refreshDraftRuns();
    return s;
  }

  /** Pengaturan payroll pegawai: golongan, masa kerja, jam wajib, tarif. */
  async updateEmployeeSettings(employeeId: string, dto: EmployeePayrollSettingsDto, actorId: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!emp) throw new NotFoundException('Pegawai tidak ditemukan');
    if (dto.payScaleId) {
      const s = await this.prisma.payScale.findUnique({ where: { id: dto.payScaleId } });
      if (!s) throw new NotFoundException('Golongan tidak ditemukan');
    }
    const u = await this.prisma.employee.update({
      where: { id: employeeId },
      data: {
        ...(dto.payScaleId !== undefined ? { payScaleId: dto.payScaleId } : {}),
        ...(dto.workStartDate !== undefined
          ? { workStartDate: dto.workStartDate ? new Date(dto.workStartDate) : null }
          : {}),
        ...(dto.requiredJp !== undefined ? { requiredJp: Math.max(0, dto.requiredJp) } : {}),
        ...(dto.hourlyRate !== undefined ? { hourlyRate: dto.hourlyRate } : {}),
        ...(dto.transportRate !== undefined ? { transportRate: dto.transportRate } : {}),
        ...(dto.isCertified !== undefined ? { isCertified: dto.isCertified } : {}),
      },
      include: { payScale: true },
    });
    await this.audit.log({ actorId, action: 'payroll.employee.update', entity: 'employee', entityId: employeeId });
    await this.refreshDraftRuns();
    return u;
  }

  /** Daftar pegawai + ringkasan payroll (golongan efektif dari masa kerja). */
  async listEmployeePayroll() {
    const emps = await this.prisma.employee.findMany({
      where: { isActive: true },
      include: { payScale: true },
      orderBy: { name: 'asc' },
    });
    const now = new Date();
    return emps.map((e) => {
      const years = e.workStartDate
        ? Math.max(0, Math.floor((now.getTime() - e.workStartDate.getTime()) / (365.25 * 864e5)))
        : null;
      return { ...e, serviceYears: years };
    });
  }

  // ---------- Absensi ----------

  async upsertAttendance(date: string, entries: AttendanceEntryDto[], actorId: string) {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) throw new BadRequestException('Tanggal tidak valid');
    const day = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    // Menit efektif: pakai isian manual bila >0, selain itu otomatis dari jadwal mengajar.
    const lessonMin = await this.lessonMinutes();
    // JP efektif: isian manual (sudah JP) bila >0, selain itu otomatis dari jadwal mengajar.
    const resolved = await Promise.all(
      entries.map(async (e) => ({
        ...e,
        teachingJp:
          e.teachingJp && e.teachingJp > 0
            ? e.teachingJp
            : e.status === 'HADIR' || e.status === 'TELAT'
              ? Math.round((await this.scheduledMinutes(e.employeeId, day)) / lessonMin)
              : 0,
      })),
    );
    await this.prisma.$transaction(
      resolved.map((e) =>
        this.prisma.employeeAttendance.upsert({
          where: { employeeId_date: { employeeId: e.employeeId, date: day } },
          update: {
            status: e.status,
            teachingJp: e.teachingJp,
            note: e.note ?? null,
            recordedBy: actorId,
          },
          create: {
            employeeId: e.employeeId,
            date: day,
            status: e.status,
            teachingJp: e.teachingJp,
            note: e.note ?? null,
            recordedBy: actorId,
          },
        }),
      ),
    );
    await this.audit.log({ actorId, action: 'payroll.attendance.upsert', entity: 'employee_attendance', entityId: date, metadata: { count: entries.length } });
    await this.refreshDraftRuns();
    return { saved: entries.length };
  }

  /** Menit mengajar terjadwal seorang pegawai pada tanggal — dari jadwal pelajaran
      tahun ajaran yang memuat tanggal itu (fallback: tahun aktif). */
  private async scheduledMinutes(employeeId: string, day: Date) {
    const dow = day.getUTCDay();
    if (dow === 0) return 0;
    const year =
      (await this.prisma.academicYear.findFirst({
        where: { startDate: { lte: day }, endDate: { gte: day } },
        select: { id: true },
      })) ??
      (await this.prisma.academicYear.findFirst({ where: { isActive: true }, select: { id: true } }));
    if (!year) return 0;
    const entries = await this.prisma.scheduleEntry.findMany({
      where: { day: dow, assignment: { employeeId, academicYearId: year.id } },
      select: { startMinute: true, endMinute: true },
    });
    return entries.reduce((s, e) => s + Math.max(0, e.endMinute - e.startMinute), 0);
  }

  /** Menit per jam pelajaran dari pengaturan payroll (default 40). */
  private async lessonMinutes() {
    const s = await this.prisma.payrollSetting.findUnique({
      where: { id: 'global' },
      select: { lessonMinutes: true },
    });
    return Math.max(1, s?.lessonMinutes ?? 40);
  }

  async listAttendance(month: string, employeeId?: string) {
    this.assertMonth(month);
    // Bila run bulan ini punya periode per tanggal — pakai rentangnya (sinkron slip).
    const run = await this.prisma.payrollRun.findUnique({ where: { month } });
    const range = run ? runRange(run) : monthRange(month);
    return this.prisma.employeeAttendance.findMany({
      where: {
        date: { gte: range.gte, lt: range.lt },
        ...(employeeId ? { employeeId } : {}),
      },
      include: { employee: { select: { name: true, nip: true } } },
      orderBy: [{ date: 'asc' }, { employee: { name: 'asc' } }],
    });
  }

  // ---------- Honor ----------

  private slug(s: string) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  }

  listHonorTypes() {
    return this.prisma.honorType.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { honors: true } } },
    });
  }

  async createHonorType(dto: HonorTypeDto, actorId: string) {
    const key = dto.key ?? this.slug(dto.name);
    const existing = await this.prisma.honorType.findUnique({ where: { key } });
    if (existing) throw new ConflictException(`Tipe honor "${key}" sudah ada`);
    const t = await this.prisma.honorType.create({
      data: { key, name: dto.name, period: dto.period, defaultAmount: dto.defaultAmount ?? 0 },
    });
    await this.audit.log({ actorId, action: 'payroll.honortype.create', entity: 'honor_type', entityId: t.id });
    await this.refreshDraftRuns();
    return t;
  }

  async updateHonorType(id: string, dto: Partial<HonorTypeDto> & { isActive?: boolean }, actorId: string) {
    const t = await this.prisma.honorType.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Tipe honor tidak ditemukan');
    const u = await this.prisma.honorType.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.period !== undefined ? { period: dto.period } : {}),
        ...(dto.defaultAmount !== undefined ? { defaultAmount: dto.defaultAmount } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.audit.log({ actorId, action: 'payroll.honortype.update', entity: 'honor_type', entityId: id });
    await this.refreshDraftRuns();
    return u;
  }

  async deleteHonorType(id: string, actorId: string) {
    const used = await this.prisma.employeeHonor.count({ where: { honorTypeId: id } });
    if (used > 0) throw new ConflictException(`Masih dipakai ${used} honor pegawai`);
    await this.prisma.honorType.delete({ where: { id } });
    await this.audit.log({ actorId, action: 'payroll.honortype.delete', entity: 'honor_type', entityId: id });
    await this.refreshDraftRuns();
    return { deleted: true };
  }

  listEmployeeHonors(employeeId?: string) {
    return this.prisma.employeeHonor.findMany({
      where: employeeId ? { employeeId } : {},
      include: {
        employee: { select: { name: true } },
        honorType: { select: { name: true, period: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createEmployeeHonor(dto: EmployeeHonorDto, actorId: string) {
    const [emp, type] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: dto.employeeId } }),
      this.prisma.honorType.findUnique({ where: { id: dto.honorTypeId } }),
    ]);
    if (!emp) throw new NotFoundException('Pegawai tidak ditemukan');
    if (!type) throw new NotFoundException('Tipe honor tidak ditemukan');
    if (type.period === 'ONE_TIME' && (!dto.eventName || !dto.eventMonth)) {
      throw new BadRequestException('Honor sekali bayar wajib nama kegiatan + bulan (eventMonth)');
    }
    const h = await this.prisma.employeeHonor.create({
      data: {
        employeeId: dto.employeeId,
        honorTypeId: dto.honorTypeId,
        amount: dto.amount ?? null,
        sessions: dto.sessions ?? 1,
        eventName: dto.eventName ?? null,
        eventMonth: dto.eventMonth ?? null,
        validFrom: dto.validFrom ?? null,
        validTo: dto.validTo ?? null,
        isActive: dto.isActive ?? true,
      },
    });
    await this.audit.log({ actorId, action: 'payroll.honor.create', entity: 'employee_honor', entityId: h.id });
    await this.refreshDraftRuns();
    return h;
  }

  async updateEmployeeHonor(id: string, dto: Partial<EmployeeHonorDto>, actorId: string) {
    const h = await this.prisma.employeeHonor.findUnique({ where: { id } });
    if (!h) throw new NotFoundException('Honor tidak ditemukan');
    const u = await this.prisma.employeeHonor.update({
      where: { id },
      data: {
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.sessions !== undefined ? { sessions: dto.sessions } : {}),
        ...(dto.eventName !== undefined ? { eventName: dto.eventName } : {}),
        ...(dto.eventMonth !== undefined ? { eventMonth: dto.eventMonth } : {}),
        ...(dto.validFrom !== undefined ? { validFrom: dto.validFrom } : {}),
        ...(dto.validTo !== undefined ? { validTo: dto.validTo } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.audit.log({ actorId, action: 'payroll.honor.update', entity: 'employee_honor', entityId: id });
    await this.refreshDraftRuns();
    return u;
  }

  async deleteEmployeeHonor(id: string, actorId: string) {
    await this.prisma.employeeHonor.delete({ where: { id } });
    await this.audit.log({ actorId, action: 'payroll.honor.delete', entity: 'employee_honor', entityId: id });
    await this.refreshDraftRuns();
    return { deleted: true };
  }

  // ---------- Potongan ----------

  listDeductionTypes() {
    return this.prisma.deductionType.findMany({ orderBy: { name: 'asc' } });
  }

  async createDeductionType(dto: DeductionTypeDto, actorId: string) {
    const key = dto.key ?? this.slug(dto.name);
    const existing = await this.prisma.deductionType.findUnique({ where: { key } });
    if (existing) throw new ConflictException(`Tipe potongan "${key}" sudah ada`);
    const t = await this.prisma.deductionType.create({
      data: {
        key,
        name: dto.name,
        defaultAmount: dto.defaultAmount ?? 0,
        method: dto.method ?? 'FIXED',
        percent: dto.percent ?? null,
        base: dto.base ?? 'GROSS',
        sortOrder: dto.sortOrder ?? 0,
        isRecurring: dto.isRecurring ?? true,
      },
    });
    await this.audit.log({ actorId, action: 'payroll.dedtype.create', entity: 'deduction_type', entityId: t.id });
    await this.refreshDraftRuns();
    return t;
  }

  async updateDeductionType(id: string, dto: Partial<DeductionTypeDto> & { isActive?: boolean }, actorId: string) {
    const u = await this.prisma.deductionType.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.defaultAmount !== undefined ? { defaultAmount: dto.defaultAmount } : {}),
        ...(dto.method !== undefined ? { method: dto.method } : {}),
        ...(dto.percent !== undefined ? { percent: dto.percent } : {}),
        ...(dto.base !== undefined ? { base: dto.base } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isRecurring !== undefined ? { isRecurring: dto.isRecurring } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.refreshDraftRuns();
    await this.audit.log({ actorId, action: 'payroll.dedtype.update', entity: 'deduction_type', entityId: id });
    return u;
  }

  listEmployeeDeductions(employeeId?: string) {
    return this.prisma.employeeDeduction.findMany({
      where: employeeId ? { employeeId } : {},
      include: {
        employee: { select: { name: true } },
        deductionType: {
          select: {
            name: true,
            key: true,
            isRecurring: true,
            method: true,
            percent: true,
            base: true,
            sortOrder: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createEmployeeDeduction(dto: EmployeeDeductionDto, actorId: string) {
    const [emp, type] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: dto.employeeId } }),
      this.prisma.deductionType.findUnique({ where: { id: dto.deductionTypeId } }),
    ]);
    if (!emp) throw new NotFoundException('Pegawai tidak ditemukan');
    if (!type) throw new NotFoundException('Tipe potongan tidak ditemukan');
    const d = await this.prisma.employeeDeduction.create({
      data: {
        employeeId: dto.employeeId,
        deductionTypeId: dto.deductionTypeId,
        amount: dto.amount ?? null,
        percent: dto.percent ?? null,
        month: dto.month || null,
        isActive: dto.isActive ?? true,
      },
    });
    await this.audit.log({ actorId, action: 'payroll.deduction.create', entity: 'employee_deduction', entityId: d.id });
    await this.refreshDraftRuns();
    return d;
  }

  async updateEmployeeDeduction(id: string, dto: Partial<EmployeeDeductionDto>, actorId: string) {
    const u = await this.prisma.employeeDeduction.update({
      where: { id },
      data: {
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.percent !== undefined ? { percent: dto.percent } : {}),
        ...(dto.month !== undefined ? { month: dto.month || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.refreshDraftRuns();
    await this.audit.log({ actorId, action: 'payroll.deduction.update', entity: 'employee_deduction', entityId: id });
    return u;
  }

  async deleteEmployeeDeduction(id: string, actorId: string) {
    await this.prisma.employeeDeduction.delete({ where: { id } });
    await this.refreshDraftRuns();
    await this.audit.log({ actorId, action: 'payroll.deduction.delete', entity: 'employee_deduction', entityId: id });
    return { deleted: true };
  }

  // ---------- Pinjaman / koperasi ----------

  listLoans(employeeId?: string, status?: string) {
    return this.prisma.loan.findMany({
      where: {
        ...(employeeId ? { employeeId } : {}),
        ...(status ? { status: status as never } : {}),
      },
      include: {
        employee: { select: { name: true, nip: true } },
        cashAccount: { select: { name: true } },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async createLoan(dto: CreateLoanDto, actorId: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: dto.employeeId } });
    if (!emp) throw new NotFoundException('Pegawai tidak ditemukan');
    this.assertMonth(dto.startMonth);
    const fee = dto.fee ?? 0;
    const total = dto.principal + fee;
    const monthly = Math.ceil(total / dto.installments);

    if (dto.source === 'KASBON') {
      if (!dto.cashAccountId) {
        throw new BadRequestException('Kasbon wajib memilih kas sumber dana');
      }
      const acc = await this.prisma.cashAccount.findUnique({ where: { id: dto.cashAccountId } });
      if (!acc) throw new NotFoundException('Akun kas tidak ditemukan');
    }

    const loan = await this.prisma.$transaction(async (tx) => {
      const l = await tx.loan.create({
        data: {
          employeeId: dto.employeeId,
          source: dto.source,
          principal: dto.principal,
          fee,
          installments: dto.installments,
          monthlyAmount: monthly,
          remaining: total,
          startMonth: dto.startMonth,
          cashAccountId: dto.source === 'KASBON' ? dto.cashAccountId ?? null : null,
          note: dto.note ?? null,
        },
      });
      // KASBON → uang keluar dari kas sekolah sekarang
      if (dto.source === 'KASBON' && dto.cashAccountId) {
        await tx.cashMovement.create({
          data: {
            cashAccountId: dto.cashAccountId,
            direction: 'OUT',
            amount: dto.principal,
            refType: 'loan',
            refId: l.id,
            description: `Kasbon ${emp.name}`,
            occurredAt: new Date(),
          },
        });
      }
      return l;
    });
    await this.audit.log({ actorId, action: 'payroll.loan.create', entity: 'loan', entityId: loan.id, metadata: { source: dto.source, principal: dto.principal } });
    return loan;
  }

  async updateLoan(id: string, dto: UpdateLoanDto, actorId: string) {
    const loan = await this.prisma.loan.findUnique({ where: { id } });
    if (!loan) throw new NotFoundException('Pinjaman tidak ditemukan');
    const wasCancelled = loan.status === 'CANCELLED';
    const u = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.loan.update({
        where: { id },
        data: {
          ...(dto.monthlyAmount !== undefined ? { monthlyAmount: dto.monthlyAmount } : {}),
          ...(dto.remaining !== undefined ? { remaining: dto.remaining } : {}),
          ...(dto.note !== undefined ? { note: dto.note } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
      });
      // Batalkan kasbon → kembalikan uang ke kas (in reversal)
      if (!wasCancelled && dto.status === 'CANCELLED' && loan.source === 'KASBON' && loan.cashAccountId) {
        const outstanding = updated.remaining;
        const paidBack = loan.principal + loan.fee - outstanding;
        const toReturn = loan.principal - paidBack;
        if (toReturn > 0) {
          await tx.cashMovement.create({
            data: {
              cashAccountId: loan.cashAccountId,
              direction: 'IN',
              amount: toReturn,
              refType: 'loan',
              refId: loan.id,
              description: 'Pembatalan kasbon — sisa pokok kembali ke kas',
              occurredAt: new Date(),
            },
          });
        }
      }
      return updated;
    });
    await this.audit.log({ actorId, action: 'payroll.loan.update', entity: 'loan', entityId: id });
    await this.refreshDraftRuns();
    return u;
  }

  // ---------- Dana pensiun ----------

  async pensionLedger(employeeId: string) {
    const entries = await this.prisma.pensionEntry.findMany({
      where: { employeeId },
      orderBy: [{ month: 'asc' }],
    });
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, name: true, nip: true },
    });
    if (!employee) throw new NotFoundException('Pegawai tidak ditemukan');
    const total = entries.reduce((s, e) => s + e.amount, 0);
    return { employee, entries, total };
  }

  async pensionSummary() {
    const groups = await this.prisma.pensionEntry.groupBy({
      by: ['employeeId'],
      _sum: { amount: true },
    });
    const emps = await this.prisma.employee.findMany({
      where: { id: { in: groups.map((g) => g.employeeId) } },
      select: { id: true, name: true, nip: true },
    });
    return emps
      .map((e) => ({
        employee: e,
        total: groups.find((g) => g.employeeId === e.id)?._sum.amount ?? 0,
      }))
      .sort((a, b) => b.total - a.total);
  }

  // ---------- Honor BOS ----------

  listBosHonors(month?: string, employeeId?: string) {
    if (month) this.assertMonth(month);
    return this.prisma.bosHonor.findMany({
      where: {
        ...(month ? { month } : {}),
        ...(employeeId ? { employeeId } : {}),
      },
      include: { employee: { select: { name: true, nip: true, isCertified: true } } },
      orderBy: [{ month: 'desc' }, { employee: { name: 'asc' } }],
    });
  }

  async upsertBosHonor(dto: BosHonorDto, actorId: string) {
    this.assertMonth(dto.month);
    const emp = await this.prisma.employee.findUnique({ where: { id: dto.employeeId } });
    if (!emp) throw new NotFoundException('Pegawai tidak ditemukan');
    const h = await this.prisma.bosHonor.upsert({
      where: { employeeId_month: { employeeId: dto.employeeId, month: dto.month } },
      update: {
        amount: dto.amount,
        certified: dto.certified ?? emp.isCertified,
        note: dto.note ?? null,
      },
      create: {
        employeeId: dto.employeeId,
        month: dto.month,
        amount: dto.amount,
        certified: dto.certified ?? emp.isCertified,
        note: dto.note ?? null,
      },
    });
    await this.audit.log({ actorId, action: 'payroll.boshonor.upsert', entity: 'bos_honor', entityId: h.id });
    await this.refreshDraftRuns();
    return h;
  }

  async deleteBosHonor(id: string, actorId: string) {
    await this.prisma.bosHonor.delete({ where: { id } });
    await this.refreshDraftRuns();
    await this.audit.log({ actorId, action: 'payroll.boshonor.delete', entity: 'bos_honor', entityId: id });
    return { deleted: true };
  }

  // ---------- Payroll run ----------

  async listRuns() {
    const runs = await this.prisma.payrollRun.findMany({
      include: {
        academicYear: { select: { name: true } },
        cashAccount: { select: { name: true } },
        items: { select: { netAmount: true } },
        _count: { select: { items: true } },
      },
      orderBy: { month: 'desc' },
    });
    return runs.map(({ items, ...r }) => ({
      ...r,
      totalNet: items.reduce((s, i) => s + i.netAmount, 0),
    }));
  }

  getRun(id: string) {
    return this.prisma.payrollRun.findUnique({
      where: { id },
      include: {
        academicYear: { select: { name: true } },
        cashAccount: { select: { name: true } },
        items: {
          include: {
            employee: {
              select: { name: true, nip: true, type: true, staffKind: true, additionalDuty: true, payScale: { select: { name: true } } },
            },
            lines: { orderBy: { createdAt: 'asc' } },
          },
          orderBy: { employee: { name: 'asc' } },
        },
      },
    });
  }

  private async computeItems(tx: Prisma.TransactionClient, runId: string) {
    const run = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId } });
    const month = run.month;
    const range = runRange(run);

    const employees = await tx.employee.findMany({
      where: { isActive: true },
      include: { payScale: true },
      orderBy: { name: 'asc' },
    });
    const attendance = await tx.employeeAttendance.findMany({
      where: { date: { gte: range.gte, lt: range.lt } },
    });
    const honors = await tx.employeeHonor.findMany({
      where: { isActive: true },
      include: { honorType: true },
    });
    const deductions = await tx.employeeDeduction.findMany({
      where: { isActive: true },
      include: { deductionType: true },
    });
    const payrollSettings = await tx.payrollSetting.findUnique({
      where: { id: 'global' },
    });
    const loans = await tx.loan.findMany({
      where: { status: 'ACTIVE', startMonth: { lte: month } },
    });
    const bos = await tx.bosHonor.findMany({ where: { month } });
    const now = new Date();

    // Koreksi manual yang sudah diinput keuangan dipertahankan saat hitung ulang.
    const prevItems = await tx.payrollItem.findMany({
      where: { runId },
      select: { employeeId: true, manualJp: true, manualNote: true, requiredJp: true, requiredManual: true },
    });
    const prevManual = new Map(prevItems.map((i) => [i.employeeId, i]));

    // hapus item lama (recompute)
    await tx.payrollItem.deleteMany({ where: { runId } });

    // 1 jam pelajaran = N menit — konversi absen harian → JP (dibulatkan per hari).
    const lessonMin = Math.max(1, payrollSettings?.lessonMinutes ?? 40);

    const items: {
      employeeId: string;
      workedMinutes: number;
      transportJp: number;
      manualJp: number;
      manualNote: string | null;
      requiredJp: number;
      requiredManual: boolean;
      basePay: number;
      transportPay: number;
      grossAmount: number;
      deductionAmount: number;
      netAmount: number;
      lines: { kind: 'BASE' | 'TRANSPORT' | 'HONOR' | 'DEDUCTION' | 'LOAN' | 'PENSION' | 'BOS_HONOR'; label: string; amount: number; refId?: string | null }[];
    }[] = [];

    for (const emp of employees) {
      const att = attendance.filter((a) => a.employeeId === emp.id);
      const present = att.filter((a) => a.status === 'HADIR' || a.status === 'TELAT');
      // Menit hadir mentah (referensi) — JP dihitung per hari lalu dijumlahkan.
      const worked = present.reduce((s, a) => s + attendanceDayMinutes(a, lessonMin), 0);

      const prev = prevManual.get(emp.id);
      // Jam wajib: JP per bulan dari pengaturan pegawai (mis. 44 JP) — gaji pokok TETAP,
      // tidak dipotong absen.
      const required = prev?.requiredManual ? prev.requiredJp : emp.requiredJp;
      // Transport: murni dari absen — tanpa data absen → 0 JP (jam wajib TIDAK menambah transport).
      // Hadir tanpa jejak JP → estimasi per hari hadir (JP wajib ÷ 26 hari kerja).
      // Koreksi manual (manualJp) DITAMBAH ke hasil absen — bisa negatif.
      const manual = prev?.manualJp ?? 0;
      const autoJp =
        att.length === 0
          ? 0
          : present.reduce((s, a) => s + attendanceDayJp(a, lessonMin), 0) ||
            present.length * Math.max(1, Math.round(required / 26));
      const transportJp = Math.max(0, autoJp + manual);

      const years = emp.workStartDate
        ? Math.max(0, Math.floor((now.getTime() - emp.workStartDate.getTime()) / (365.25 * 864e5)))
        : null;
      const scale =
        emp.payScale ??
        (years !== null
          ? await tx.payScale.findFirst({
              where: {
                isActive: true,
                minYears: { lte: years },
                OR: [{ maxYears: null }, { maxYears: { gte: years } }],
              },
              orderBy: { minYears: 'desc' },
            })
          : null);
      const hourly = emp.hourlyRate ?? scale?.hourlyRate ?? 0;
      const transportRate = emp.transportRate ?? scale?.transportRate ?? 0;

      const basePay = Math.round(required * hourly);
      const transportPay = Math.round(transportJp * transportRate);

      const lines: (typeof items)[number]['lines'] = [];
      if (basePay > 0)
        lines.push({
          kind: 'BASE',
          label: prev?.requiredManual
            ? `Gaji pokok ${fmtJp(required)}/bulan (dikoreksi)`
            : `Gaji pokok ${fmtJp(emp.requiredJp)}/bulan`,
          amount: basePay,
        });
      if (transportPay > 0)
        lines.push({
          kind: 'TRANSPORT',
          label: `Transport ${fmtJp(transportJp)}${
            manual !== 0
              ? autoJp > 0
                ? ` (absen ${fmtJp(autoJp)} ${manual > 0 ? '+' : '−'} manual ${fmtJp(Math.abs(manual))})`
                : ` (manual ${fmtJp(Math.abs(manual))})`
              : ' (absen)'
          }`,
          amount: transportPay,
        });

      let gross = basePay + transportPay;
      let ded = 0;

      for (const h of honors.filter((x) => x.employeeId === emp.id)) {
        if (h.validFrom && h.validFrom > month) continue;
        if (h.validTo && h.validTo < month) continue;
        const t = h.honorType;
        if (t.period === 'ONE_TIME' && h.eventMonth !== month) continue;
        const amt = (h.amount ?? t.defaultAmount) * (t.period === 'PER_SESSION' ? h.sessions : 1);
        if (amt <= 0) continue;
        const label =
          t.period === 'PER_SESSION'
            ? `${t.name} (${h.sessions} sesi)`
            : t.period === 'ONE_TIME'
              ? `${t.name}${h.eventName ? ` — ${h.eventName}` : ''}`
              : t.name;
        lines.push({ kind: 'HONOR', label, amount: amt, refId: h.id });
        gross += amt;
      }

      for (const b of bos.filter((x) => x.employeeId === emp.id && !x.certified)) {
        if (b.amount <= 0) continue;
        lines.push({ kind: 'BOS_HONOR', label: 'Honor BOS (non-sertifikasi)', amount: b.amount, refId: b.id });
        gross += b.amount;
      }

      // Potongan berurutan (sortOrder): persen bisa dari kotor (GROSS) atau sisa (REST) —
      // mis. infaq 2,5% dari kotor dipotong lebih dulu, potongan lain menyusul.
      let rest = gross;
      const empDeductions = deductions
        .filter((x) => x.employeeId === emp.id && (!x.month || x.month === month))
        .sort((a, b) =>
          (a.deductionType.sortOrder - b.deductionType.sortOrder) ||
          a.deductionType.name.localeCompare(b.deductionType.name));
      for (const d of empDeductions) {
        const t = d.deductionType;
        let amt: number;
        let label = t.name;
        if (t.method === 'PERCENT') {
          const pct = d.percent ?? t.percent ?? 0;
          amt = Math.round((t.base === 'GROSS' ? gross : rest) * (pct / 100));
          label = `${t.name} (${pct}% ${t.base === 'GROSS' ? 'dari kotor' : 'dari sisa'})`;
        } else {
          amt = d.amount ?? t.defaultAmount;
        }
        if (amt <= 0) continue;
        const kind = t.key === PENSION_KEY ? 'PENSION' : 'DEDUCTION';
        lines.push({ kind, label, amount: -amt, refId: d.id });
        ded += amt;
        rest -= amt;
      }

      // Potongan keterlambatan otomatis — dari rekap absensi mesin/manual.
      const lateDays = att.filter((a) => a.status === 'TELAT').length;
      const lateMin = att.reduce((s, a) => s + (a.lateMinutes ?? 0), 0);
      const lateDed =
        lateDays * (payrollSettings?.lateDeductionPerDay ?? 0) +
        lateMin * (payrollSettings?.lateDeductionPerMin ?? 0);
      if (lateDed > 0) {
        const parts: string[] = [];
        if (lateDays > 0 && (payrollSettings?.lateDeductionPerDay ?? 0) > 0)
          parts.push(`${lateDays} hari`);
        if (lateMin > 0 && (payrollSettings?.lateDeductionPerMin ?? 0) > 0)
          parts.push(`${lateMin} menit`);
        lines.push({
          kind: 'DEDUCTION',
          label: `Potongan keterlambatan${parts.length ? ` — ${parts.join(' + ')}` : ''}`,
          amount: -lateDed,
        });
        ded += lateDed;
      }

      for (const l of loans.filter((x) => x.employeeId === emp.id)) {
        const amt = Math.min(l.monthlyAmount, l.remaining);
        if (amt <= 0) continue;
        const src = l.source === 'KASBON' ? 'Kasbon' : l.source === 'KOOPERASI' ? 'Koperasi' : 'Pinjaman luar';
        lines.push({ kind: 'LOAN', label: `Angsuran ${src} (sisa ${l.remaining - amt})`, amount: -amt, refId: l.id });
        ded += amt;
      }

      items.push({
        employeeId: emp.id,
        workedMinutes: worked,
        transportJp,
        manualJp: manual,
        manualNote: prev?.manualNote ?? null,
        requiredJp: required,
        requiredManual: prev?.requiredManual ?? false,
        basePay,
        transportPay,
        grossAmount: gross,
        deductionAmount: ded,
        netAmount: gross - ded,
        lines,
      });
    }

    for (const it of items) {
      await tx.payrollItem.create({
        data: {
          runId,
          employeeId: it.employeeId,
          workedMinutes: it.workedMinutes,
          transportJp: it.transportJp,
          manualJp: it.manualJp,
          manualNote: it.manualNote,
          requiredJp: it.requiredJp,
          requiredManual: it.requiredManual,
          basePay: it.basePay,
          transportPay: it.transportPay,
          grossAmount: it.grossAmount,
          deductionAmount: it.deductionAmount,
          netAmount: it.netAmount,
          lines: { create: it.lines },
        },
      });
    }
    return items.length;
  }

  /** Tentukan periode absen — eksplisit dari parameter, atau otomatis dari
      siklus pengaturan (startDay bulan SEBELUMNYA → endDay bulan tagihan;
      startDay ≤ endDay → bulan sama). Sisi kosong diisi dari siklus. */
  private async resolvePeriod(month: string, start?: string, end?: string) {
    const [y, m] = month.split('-').map(Number);
    let periodStart = start ? parseDay(start) : null;
    let periodEnd = end ? parseDay(end) : null;
    if (!periodStart || !periodEnd) {
      const st = await this.getPayrollSettings();
      const sDay = st.periodStartDay, eDay = st.periodEndDay;
      const startMonth = sDay > eDay ? (m ?? 1) - 1 : m ?? 1; // 21→19 → bulan lalu
      periodStart ??= clampDay(startMonth < 1 ? (y ?? 1970) - 1 : y ?? 1970, ((startMonth - 1 + 12) % 12) + 1, sDay);
      periodEnd ??= clampDay(y ?? 1970, m ?? 1, eDay);
    }
    if (periodEnd! <= periodStart!) {
      throw new BadRequestException('Akhir periode harus setelah awal periode.');
    }
    const spanDays = Math.round((periodEnd!.getTime() - periodStart!.getTime()) / 86400000) + 1;
    if (spanDays > 45) {
      throw new BadRequestException(`Periode ${spanDays} hari terlalu panjang — maksimal 45 hari.`);
    }
    return { periodStart: periodStart!, periodEnd: periodEnd! };
  }

  async createRun(dto: CreatePayrollRunDto, actorId: string) {
    this.assertMonth(dto.month);
    const existing = await this.prisma.payrollRun.findUnique({ where: { month: dto.month } });
    if (existing) throw new ConflictException(`Run ${dto.month} sudah ada (status ${existing.status})`);

    const { periodStart, periodEnd } = await this.resolvePeriod(dto.month, dto.periodStart, dto.periodEnd);

    const run = await this.prisma.$transaction(async (tx) => {
      const r = await tx.payrollRun.create({
        data: {
          month: dto.month,
          periodStart,
          periodEnd,
          weeks: dto.weeks ?? 4,
          academicYearId: dto.academicYearId ?? null,
          note: dto.note ?? null,
          createdBy: actorId,
        },
      });
      await this.computeItems(tx, r.id);
      return r;
    });
    await this.audit.log({ actorId, action: 'payroll.run.create', entity: 'payroll_run', entityId: run.id, metadata: { month: dto.month } });
    return this.getRun(run.id);
  }

  /** Ubah parameter run DRAFT (bulan/periode/minggu/catatan) lalu hitung ulang
      item — ganti bulan tanpa tanggal baru → periode dihitung ulang dari siklus. */
  async updateRun(id: string, dto: UpdatePayrollRunDto, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status !== 'DRAFT') {
      throw new ConflictException(`Run berstatus ${run.status} tidak bisa diubah — buka kembali (reopen) ke Draft dulu.`);
    }
    if (dto.month) this.assertMonth(dto.month);
    const month = dto.month ?? run.month;
    const monthChanged = month !== run.month;
    if (monthChanged) {
      const dup = await this.prisma.payrollRun.findUnique({ where: { month } });
      if (dup) throw new ConflictException(`Run ${month} sudah ada (status ${dup.status})`);
    }
    const { periodStart, periodEnd } = await this.resolvePeriod(
      month,
      dto.periodStart ?? (monthChanged ? undefined : run.periodStart?.toISOString().slice(0, 10)),
      dto.periodEnd ?? (monthChanged ? undefined : run.periodEnd?.toISOString().slice(0, 10)),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollRun.update({
        where: { id },
        data: {
          month,
          periodStart,
          periodEnd,
          ...(dto.weeks !== undefined ? { weeks: dto.weeks } : {}),
          ...(dto.note !== undefined ? { note: dto.note || null } : {}),
        },
      });
      await this.computeItems(tx, id);
    });
    await this.audit.log({
      actorId, action: 'payroll.run.update', entity: 'payroll_run', entityId: id,
      metadata: { month, periodStart, periodEnd },
    });
    return this.getRun(id);
  }

  async recomputeRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status === 'PAID' || run.status === 'VOID') {
      throw new ConflictException(`Run ${run.status} tidak bisa dihitung ulang`);
    }
    await this.prisma.$transaction((tx) => this.computeItems(tx, id));
    await this.audit.log({ actorId, action: 'payroll.run.recompute', entity: 'payroll_run', entityId: id });
    return this.getRun(id);
  }

  /** Koreksi manual satu item (run DRAFT): jam wajib (JP) boleh dioverride;
      manualJp DITAMBAH ke JP hadir otomatis dari absensi. */
  async updatePayrollItem(itemId: string, dto: UpdatePayrollItemDto, actorId: string) {
    const item = await this.prisma.payrollItem.findUniqueOrThrow({
      where: { id: itemId },
      include: {
        run: true,
        employee: { include: { payScale: true } },
        lines: true,
      },
    });
    if (item.run.status === 'PAID' || item.run.status === 'VOID') {
      throw new ConflictException(`Run ${item.run.status} tidak bisa dikoreksi — kas sudah berjalan.`);
    }
    const emp = item.employee;
    const required = dto.requiredJp ?? item.requiredJp;
    const manual = dto.manualJp ?? item.manualJp;
    const manualNote = dto.manualNote !== undefined ? dto.manualNote || null : item.manualNote;

    // Hitung ulang transport dengan formula yang sama seperti computeItems (satuan JP).
    const range = runRange(item.run);
    const [att, payrollSettings] = await Promise.all([
      this.prisma.employeeAttendance.findMany({
        where: { employeeId: emp.id, date: { gte: range.gte, lt: range.lt } },
      }),
      this.prisma.payrollSetting.findUnique({ where: { id: 'global' } }),
    ]);
    const lessonMin = Math.max(1, payrollSettings?.lessonMinutes ?? 40);
    const present = att.filter((a) => a.status === 'HADIR' || a.status === 'TELAT');
    const worked = present.reduce((s, a) => s + attendanceDayMinutes(a, lessonMin), 0);
    const autoJp =
      att.length === 0
        ? 0
        : present.reduce((s, a) => s + attendanceDayJp(a, lessonMin), 0) ||
          present.length * Math.max(1, Math.round(required / 26));
    const transportJp = Math.max(0, autoJp + manual);

    // Golongan efektif — sama seperti computeItems: override manual, else otomatis dari masa kerja.
    const years = emp.workStartDate
      ? Math.max(0, Math.floor((Date.now() - emp.workStartDate.getTime()) / (365.25 * 864e5)))
      : null;
    const scale =
      emp.payScale ??
      (years !== null
        ? await this.prisma.payScale.findFirst({
            where: {
              isActive: true,
              minYears: { lte: years },
              OR: [{ maxYears: null }, { maxYears: { gte: years } }],
            },
            orderBy: { minYears: 'desc' },
          })
        : null);
    const hourly = emp.hourlyRate ?? scale?.hourlyRate ?? 0;
    const transportRate = emp.transportRate ?? scale?.transportRate ?? 0;
    const basePay = Math.round(required * hourly);
    const transportPay = Math.round(transportJp * transportRate);

    const transportLabel = `Transport ${fmtJp(transportJp)}${
      manual !== 0
        ? ` (absen ${fmtJp(autoJp)} ${manual > 0 ? '+' : '−'} manual ${fmtJp(Math.abs(manual))})`
        : ' (absen)'
    }`;
    const autoRequired = emp.requiredJp;
    const baseLabel =
      required === autoRequired
        ? `Gaji pokok ${fmtJp(emp.requiredJp)}/bulan`
        : `Gaji pokok ${fmtJp(required)}/bulan (dikoreksi)`;

    await this.prisma.$transaction(async (tx) => {
      // Patch baris BASE & TRANSPORT — baris honor/potongan/pinjaman tidak disentuh.
      const baseLine = item.lines.find((l) => l.kind === 'BASE');
      const transportLine = item.lines.find((l) => l.kind === 'TRANSPORT');
      if (baseLine) {
        if (basePay > 0) {
          await tx.payrollItemLine.update({ where: { id: baseLine.id }, data: { label: baseLabel, amount: basePay } });
        } else {
          await tx.payrollItemLine.delete({ where: { id: baseLine.id } });
        }
      } else if (basePay > 0) {
        await tx.payrollItemLine.create({ data: { itemId: item.id, kind: 'BASE', label: baseLabel, amount: basePay } });
      }
      if (transportLine) {
        if (transportPay > 0) {
          await tx.payrollItemLine.update({ where: { id: transportLine.id }, data: { label: transportLabel, amount: transportPay } });
        } else {
          await tx.payrollItemLine.delete({ where: { id: transportLine.id } });
        }
      } else if (transportPay > 0) {
        await tx.payrollItemLine.create({ data: { itemId: item.id, kind: 'TRANSPORT', label: transportLabel, amount: transportPay } });
      }

      const lines = await tx.payrollItemLine.findMany({ where: { itemId: item.id } });
      const gross = lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0);
      const ded = -lines.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0);
      await tx.payrollItem.update({
        where: { id: item.id },
        data: {
          requiredJp: required,
          requiredManual: dto.requiredJp !== undefined ? dto.requiredJp !== autoRequired : item.requiredManual,
          workedMinutes: worked,
          transportJp,
          manualJp: manual,
          manualNote,
          basePay,
          transportPay,
          grossAmount: gross,
          deductionAmount: ded,
          netAmount: gross - ded,
        },
      });
    });
    await this.audit.log({
      actorId,
      action: 'payroll.item.update',
      entity: 'payroll_item',
      entityId: item.id,
      metadata: { requiredJp: required, manualJp: manual, manualNote },
    });
    return this.getRun(item.runId);
  }

  async finalizeRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status !== 'DRAFT') {
      throw new ConflictException(`Status ${run.status} tidak bisa difinalkan`);
    }
    const u = await this.prisma.$transaction(async (tx) => {
      // Recompute dulu — pengaturan (honor/potongan/pinjaman/dll) yang diubah
      // setelah run dibuat harus ikut sebelum nilai dibekukan.
      await this.computeItems(tx, id);
      return tx.payrollRun.update({
        where: { id },
        data: { status: 'FINALIZED', finalizedBy: actorId, finalizedAt: new Date() },
      });
    });
    await this.audit.log({ actorId, action: 'payroll.run.finalize', entity: 'payroll_run', entityId: id });
    return u;
  }

  /** Hitung ulang semua run berstatus DRAFT — dipanggil setiap mutasi pengaturan
      gaji agar "simpan = langsung terpakai" tanpa menunggu recompute manual. */
  private async refreshDraftRuns() {
    const drafts = await this.prisma.payrollRun.findMany({
      where: { status: 'DRAFT' },
      select: { id: true },
    });
    for (const d of drafts) {
      await this.prisma.$transaction((tx) => this.computeItems(tx, d.id));
    }
  }

  /** Bayar run: gerakan kas + tx per item + potong pinjaman + catat pensiun. */
  async payRun(id: string, cashAccountId: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({
      where: { id },
      include: { items: { include: { lines: true, employee: { select: { name: true } } } } },
    });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status !== 'FINALIZED') {
      throw new ConflictException('Run harus FINALIZED sebelum dibayar');
    }
    const acc = await this.prisma.cashAccount.findUnique({ where: { id: cashAccountId } });
    if (!acc) throw new NotFoundException('Akun kas tidak ditemukan');
    const salaryCat = await this.prisma.financeCategory.findUnique({
      where: { key: SALARY_CATEGORY_KEY },
    });
    if (!salaryCat) throw new NotFoundException('Kategori gaji belum ada');

    await this.prisma.$transaction(async (tx) => {
      for (const item of run.items) {
        if (item.netAmount > 0) {
          const ftx = await tx.financeTransaction.create({
            data: {
              type: 'EXPENSE',
              categoryId: salaryCat.id,
              amount: item.netAmount,
              occurredAt: new Date(),
              description: `Gaji ${item.employee.name} — ${runLabel(run)}`,
              source: 'payroll',
              payrollItemId: item.id,
              cashAccountId,
              recordedById: actorId,
            },
          });
          await tx.cashMovement.create({
            data: {
              cashAccountId,
              direction: 'OUT',
              amount: item.netAmount,
              refType: 'finance_tx',
              refId: ftx.id,
              description: `Gaji ${item.employee.name} — ${runLabel(run)}`,
              occurredAt: new Date(),
            },
          });
        }
        // angsuran pinjaman → kurangi sisa
        for (const line of item.lines.filter((l) => l.kind === 'LOAN' && l.refId)) {
          await tx.loan.update({
            where: { id: line.refId as string },
            data: {
              remaining: { decrement: Math.abs(line.amount) },
            },
          });
          const l = await tx.loan.findUniqueOrThrow({ where: { id: line.refId as string } });
          if (l.remaining <= 0) {
            await tx.loan.update({ where: { id: l.id }, data: { status: 'PAID_OFF', remaining: 0 } });
          }
        }
        // potongan pensiun → buku pensiun
        for (const line of item.lines.filter((l) => l.kind === 'PENSION')) {
          await tx.pensionEntry.create({
            data: {
              employeeId: item.employeeId,
              month: run.month,
              amount: Math.abs(line.amount),
              payrollItemId: item.id,
              note: line.label,
            },
          });
        }
      }
      await tx.payrollRun.update({
        where: { id },
        data: { status: 'PAID', paidAt: new Date(), cashAccountId },
      });
    });
    await this.audit.log({ actorId, action: 'payroll.run.pay', entity: 'payroll_run', entityId: id, metadata: { cashAccountId } });
    return this.getRun(id);
  }

  /** Void: DRAFT/FINALIZED → hapus item; PAID → tarik kas + kembalikan pinjaman/pensiun. */
  async voidRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({
      where: { id },
      include: { items: { include: { lines: true } } },
    });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status === 'VOID') throw new BadRequestException('Sudah VOID');

    await this.prisma.$transaction(async (tx) => {
      if (run.status === 'PAID') {
        const txs = await tx.financeTransaction.findMany({
          where: { payrollItem: { runId: id } },
          select: { id: true },
        });
        await tx.cashMovement.deleteMany({
          where: { refType: 'finance_tx', refId: { in: txs.map((t) => t.id) } },
        });
        await tx.financeTransaction.deleteMany({ where: { id: { in: txs.map((t) => t.id) } } });
        // kembalikan angsuran pinjaman
        for (const item of run.items) {
          for (const line of item.lines.filter((l) => l.kind === 'LOAN' && l.refId)) {
            const l = await tx.loan.findUnique({ where: { id: line.refId as string } });
            if (l) {
              await tx.loan.update({
                where: { id: l.id },
                data: {
                  remaining: { increment: Math.abs(line.amount) },
                  status: 'ACTIVE',
                },
              });
            }
          }
        }
        await tx.pensionEntry.deleteMany({
          where: { payrollItemId: { in: run.items.map((i) => i.id) } },
        });
      }
      await tx.payrollRun.update({
        where: { id },
        data: { status: 'VOID', paidAt: null },
      });
    });
    await this.audit.log({ actorId, action: 'payroll.run.void', entity: 'payroll_run', entityId: id });
    return { voided: true };
  }

  /** Aktifkan kembali run yang di-VOID — item tidak dihapus saat void,
   *  jadi run kembali ke DRAFT dengan angka utuh (bisa dihitung ulang/dikoreksi). */
  async reopenRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status !== 'VOID') {
      throw new ConflictException('Hanya run berstatus Batal yang bisa diaktifkan lagi');
    }
    const u = await this.prisma.payrollRun.update({
      where: { id },
      data: { status: 'DRAFT', finalizedAt: null, finalizedBy: null },
    });
    await this.audit.log({ actorId, action: 'payroll.run.reopen', entity: 'payroll_run', entityId: id });
    return u;
  }

  /**
   * Rekap payroll run untuk ekspor — satu baris per pegawai dengan kolom
   * per-tipe honor & per-tipe potongan, plus baris total keseluruhan.
   */
  private async buildRecap(runId: string) {
    const run = await this.getRun(runId);
    if (!run) throw new NotFoundException('Run tidak ditemukan');

    type Line = (typeof run.items)[number]['lines'][number];
    const honorLabels = new Set<string>();
    const dedLabels = new Set<string>();
    for (const it of run.items) {
      for (const ln of it.lines) {
        if (ln.kind === 'HONOR') honorLabels.add(ln.label);
        if (ln.kind === 'DEDUCTION') dedLabels.add(ln.label);
      }
    }
    const honorCols = [...honorLabels].sort((a, b) => a.localeCompare(b, 'id'));
    const dedCols = [...dedLabels].sort((a, b) => a.localeCompare(b, 'id'));

    const rows = run.items.map((it) => {
      const sum = (kind: Line['kind']) => it.lines.filter((l) => l.kind === kind).reduce((acc, l) => acc + l.amount, 0);
      const byLabel = (kind: Line['kind'], label: string) =>
        it.lines.filter((l) => l.kind === kind && l.label === label).reduce((acc, l) => acc + l.amount, 0);
      const honorMap = Object.fromEntries(honorCols.map((h) => [h, byLabel('HONOR', h)]));
      const dedMap = Object.fromEntries(dedCols.map((d) => [d, byLabel('DEDUCTION', d)]));
      return {
        nip: it.employee.nip ?? '-',
        name: it.employee.name,
        duty: it.employee.additionalDuty ?? it.employee.staffKind ?? it.employee.type ?? '-',
        base: sum('BASE'),
        transport: sum('TRANSPORT'),
        bos: sum('BOS_HONOR'),
        honors: honorMap,
        totalHonor: sum('HONOR') + sum('BOS_HONOR'),
        deductions: dedMap,
        loan: sum('LOAN'),
        pension: sum('PENSION'),
        totalDeduction: sum('DEDUCTION') + sum('LOAN') + sum('PENSION'),
        gross: it.grossAmount,
        net: it.netAmount,
      };
    });

    const totals = rows.reduce(
      (acc, r) => {
        acc.base += r.base;
        acc.transport += r.transport;
        acc.bos += r.bos;
        acc.totalHonor += r.totalHonor;
        acc.loan += r.loan;
        acc.pension += r.pension;
        acc.totalDeduction += r.totalDeduction;
        acc.gross += r.gross;
        acc.net += r.net;
        for (const h of honorCols) acc.honors[h] = (acc.honors[h] ?? 0) + r.honors[h]!;
        for (const d of dedCols) acc.deductions[d] = (acc.deductions[d] ?? 0) + r.deductions[d]!;
        return acc;
      },
      {
        base: 0, transport: 0, bos: 0, totalHonor: 0, loan: 0, pension: 0,
        totalDeduction: 0, gross: 0, net: 0,
        honors: {} as Record<string, number>, deductions: {} as Record<string, number>,
      },
    );
    return { run, rows, honorCols, dedCols, totals };
  }

  /** Ekspor rekap payroll sebagai Excel (.xlsx). */
  async exportRunXlsx(runId: string): Promise<{ filename: string; buffer: Buffer }> {
    const { run, rows, honorCols, dedCols, totals } = await this.buildRecap(runId);
    const head = [
      'No', 'NIP', 'Nama', 'Kedudukan',
      'Gaji Pokok', 'Transport',
      ...honorCols.map((h) => `Honor: ${h}`),
      ...(honorCols.length ? ['Total Honor'] : []),
      'Honor BOS',
      ...dedCols.map((d) => `Potongan: ${d}`),
      ...(dedCols.length ? ['Total Potongan'] : []),
      'Cicilan Pinjaman', 'Dana Pensiun',
      'Total Kotor', 'Total Terima',
    ];
    const body = rows.map((r, i) => [
      i + 1, r.nip, r.name, r.duty,
      r.base, r.transport,
      ...honorCols.map((h) => r.honors[h] ?? 0),
      ...(honorCols.length ? [r.totalHonor] : []),
      r.bos,
      ...dedCols.map((d) => r.deductions[d] ?? 0),
      ...(dedCols.length ? [r.totalDeduction] : []),
      r.loan, r.pension,
      r.gross, r.net,
    ]);
    const totalRow = [
      '', '', 'TOTAL', '',
      totals.base, totals.transport,
      ...honorCols.map((h) => totals.honors[h] ?? 0),
      ...(honorCols.length ? [totals.totalHonor] : []),
      totals.bos,
      ...dedCols.map((d) => totals.deductions[d] ?? 0),
      ...(dedCols.length ? [totals.totalDeduction] : []),
      totals.loan, totals.pension,
      totals.gross, totals.net,
    ];
    const ws = XLSX.utils.aoa_to_sheet([
      [`REKAP PAYROLL — Bulan ${run.month}`],
      [`Periode: ${run.month} · Status: ${run.status}${run.academicYear?.name ? ` · TA ${run.academicYear.name}` : ''}`],
      [],
      head,
      ...body,
      totalRow,
    ]);
    ws['!cols'] = head.map((h, i) => ({ wch: i === 2 ? 28 : i === 1 ? 14 : i === 3 ? 16 : h.length + 4 }));
    const fmt = '#,##0';
    for (let r = 4; r < 4 + body.length + 1; r++) {
      for (let c = 4; c < head.length; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell && typeof cell.v === 'number') cell.z = fmt;
      }
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Rekap Payroll');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return { filename: `rekap-payroll-${run.month}.xlsx`, buffer };
  }

  /** Ekspor rekap payroll sebagai PDF landscape — honor & potongan di blok terpisah. */
  async exportRunPdf(runId: string): Promise<{ filename: string; buffer: Buffer }> {
    const { run, rows, honorCols, dedCols, totals } = await this.buildRecap(runId);
    const money = (v: number) => (v === 0 ? '-' : new Intl.NumberFormat('id-ID').format(Math.round(v)));

    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.fontSize(14).font('Helvetica-Bold').text(`REKAP PAYROLL — Bulan ${run.month}`, { align: 'center' });
    doc.fontSize(9).font('Helvetica')
      .text(`Periode: ${run.month} · Status: ${run.status}${run.academicYear?.name ? ` · TA ${run.academicYear.name}` : ''}`, { align: 'center' })
      .moveDown(0.8);

    const colW = { no: 22, name: 118 };
    const x0 = 30;
    const rowH = 14;
    let y = doc.y;

    const drawRow = (cells: { t: string; w: number; align?: 'left' | 'right' }[], bold = false, fill?: string) => {
      let x = x0;
      const yy = y;
      if (fill) {
        const totalW = cells.reduce((acc, c) => acc + c.w, 0);
        doc.rect(x0, yy, totalW, rowH).fill(fill);
        doc.fillColor('#000');
      }
      if (bold) doc.font('Helvetica-Bold'); else doc.font('Helvetica');
      doc.fontSize(7);
      for (const c of cells) {
        doc.text(c.t, x + 2, yy + 3, { width: c.w - 4, align: c.align ?? 'right', lineBreak: false, ellipsis: true });
        x += c.w;
      }
      doc.strokeColor('#999').lineWidth(0.4);
      let xl = x0;
      for (const c of cells) {
        doc.rect(xl, yy, c.w, rowH).stroke();
        xl += c.w;
      }
      y += rowH;
    };

    const blocks: { title: string; headers: string[]; rowCells: (r: (typeof rows)[number]) => string[]; totalCells: string[] }[] = [
      {
        title: 'A. Identitas & Pendapatan Tetap',
        headers: ['No', 'Nama / Kedudukan', 'Gaji Pokok', 'Transport'],
        rowCells: (r) => ['', `${r.name} — ${r.duty}`, money(r.base), money(r.transport)],
        totalCells: ['', 'TOTAL', money(totals.base), money(totals.transport)],
      },
      {
        title: 'B. Rincian Honor per Tipe',
        headers: ['No', 'Nama', ...honorCols, 'Total Honor', 'Honor BOS'],
        rowCells: (r) => ['', r.name, ...honorCols.map((h) => money(r.honors[h] ?? 0)), money(r.totalHonor - r.bos), money(r.bos)],
        totalCells: ['', 'TOTAL', ...honorCols.map((h) => money(totals.honors[h] ?? 0)), money(totals.totalHonor - totals.bos), money(totals.bos)],
      },
      {
        title: 'C. Rincian Potongan per Tipe',
        headers: ['No', 'Nama', ...dedCols, 'Pinjaman', 'Pensiun', 'Total Potongan'],
        rowCells: (r) => ['', r.name, ...dedCols.map((d) => money(r.deductions[d] ?? 0)), money(r.loan), money(r.pension), money(r.totalDeduction)],
        totalCells: ['', 'TOTAL', ...dedCols.map((d) => money(totals.deductions[d] ?? 0)), money(totals.loan), money(totals.pension), money(totals.totalDeduction)],
      },
      {
        title: 'D. Rekapitulasi Akhir',
        headers: ['No', 'Nama', 'Total Kotor', 'Total Potongan', 'Total Terima'],
        rowCells: (r) => ['', r.name, money(r.gross), money(r.totalDeduction), money(r.net)],
        totalCells: ['', 'TOTAL', money(totals.gross), money(totals.totalDeduction), money(totals.net)],
      },
    ];

    for (const [bi, blk] of blocks.entries()) {
      if (bi > 0) doc.addPage();
      y = 60;
      doc.fontSize(11).font('Helvetica-Bold').text(blk.title, x0, y);
      y += 18;
      const nVar = Math.max(1, blk.headers.length - 2);
      const availW = 812 - colW.no - colW.name;
      const varW = Math.max(46, Math.floor(availW / nVar));
      const widths = blk.headers.map((_, i) => (i === 0 ? colW.no : i === 1 ? colW.name : varW));
      const headCells = blk.headers.map((h, i) => ({ t: h, w: widths[i]!, align: i < 2 ? ('left' as const) : ('right' as const) }));
      drawRow(headCells, true, '#e8e4dc');
      rows.forEach((r, i) => {
        if (y + rowH > 560) {
          doc.addPage();
          y = 60;
          drawRow(headCells, true, '#e8e4dc');
        }
        const cells = blk.rowCells(r).map((t, ci) => ({
          t: ci === 0 ? String(i + 1) : t,
          w: widths[ci]!,
          align: (ci === 1 || ci === 0 ? 'left' : 'right') as 'left' | 'right',
        }));
        drawRow(cells);
      });
      const tcells = blk.totalCells.map((t, ci) => ({
        t, w: widths[ci]!, align: (ci < 2 ? 'left' : 'right') as 'left' | 'right',
      }));
      drawRow(tcells, true, '#f3efe6');
    }

    doc.fontSize(7).fillColor('#666')
      .text(`Diekspor ${new Date().toLocaleString('id-ID')} — angka dalam Rupiah, "-" berarti nol.`, x0, 570, { width: 780 });
    doc.end();
    const buffer = await done;
    return { filename: `rekap-payroll-${run.month}.pdf`, buffer };
  }

  async deleteRun(id: string, actorId: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Run tidak ditemukan');
    if (run.status === 'PAID') {
      throw new ConflictException('Run PAID tidak bisa dihapus — void dulu agar kas & pinjaman dikembalikan');
    }
    await this.prisma.payrollRun.delete({ where: { id } });
    await this.audit.log({ actorId, action: 'payroll.run.delete', entity: 'payroll_run', entityId: id });
    return { deleted: true };
  }
}
