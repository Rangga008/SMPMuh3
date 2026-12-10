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
  Query, Res } from '@nestjs/common';
import { PERMISSIONS, type AuthUser } from '@smpmuh3/types';
import { CurrentUser } from '../identity/decorators/current-user.decorator';
import { RequirePermission } from '../identity/decorators/require-permission.decorator';
import {
  CreateBankIncomeDto,
  CreateCashAccountDto,
  CreateExpenseDto,
  CreateFinanceCategoryDto,
  CreateFinanceTransactionDto,
  CreateInvoiceDto,
  CreateSavingsDto,
  GenerateBillingDto,
  QuickBillingPaymentDto,
  RecordBillingPaymentDto,
  UpdateCashAccountDto,
  UpdateExpenseDto,
  UpdateFinanceCategoryDto,
  UpdateFinanceTransactionDto,
  UpdateInvoiceDto,
  UpsertFinanceBudgetDto,
} from './dto/finance.dto';
import { FinanceService } from './finance.service';
import type { Response } from 'express';

@Controller({ path: 'admin/finance', version: '1' })
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('summary')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  summary(
    @Query('academicYearId') academicYearId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.finance.summary({
      academicYearId: academicYearId || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(`${to}T23:59:59`) : undefined,
    });
  }

  @Get('reports')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  reports(
    @Query('academicYearId') academicYearId?: string,
    @Query('semesterId') semesterId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('cashAccountId') cashAccountId?: string,
  ) {
    return this.finance.reports({
      academicYearId: academicYearId || undefined,
      semesterId: semesterId || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(`${to}T23:59:59`) : undefined,
      cashAccountId: cashAccountId || undefined,
    });
  }

  @Get('transactions')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  transactions(
    @Query('type') type?: 'INCOME' | 'EXPENSE',
    @Query('categoryId') categoryId?: string,
    @Query('cashAccountId') cashAccountId?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.finance.listTransactions({
      type: type === 'INCOME' || type === 'EXPENSE' ? type : undefined,
      categoryId: categoryId || undefined,
      cashAccountId: cashAccountId || undefined,
      academicYearId: academicYearId || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(`${to}T23:59:59`) : undefined,
      search: search || undefined,
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  @Post('transactions')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  create(
    @Body() dto: CreateFinanceTransactionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createTransaction(dto, user.id);
  }

  @Patch('transactions/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFinanceTransactionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.updateTransaction(id, dto, user.id);
  }

  @Delete('transactions/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.deleteTransaction(id, user.id);
  }

  @Get('categories')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  categories() {
    return this.finance.listCategories();
  }

  @Post('categories')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createCategory(
    @Body() dto: CreateFinanceCategoryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createCategory(dto, user.id);
  }

  @Get('budgets')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  budgets(@Query('academicYearId', ParseUUIDPipe) academicYearId: string) {
    return this.finance.listBudgets(academicYearId);
  }

  @Put('budgets')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  upsertBudget(
    @Body() dto: UpsertFinanceBudgetDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.upsertBudget(dto, user.id);
  }

  // ---------- Kas & buku bank ----------

  @Get('accounts')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  accounts() {
    return this.finance.listAccounts();
  }

  @Post('accounts')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createAccount(
    @Body() dto: CreateCashAccountDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createAccount(dto, user.id);
  }

  @Patch('accounts/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  updateAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCashAccountDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.updateAccount(id, dto, user.id);
  }

  /** Buku kas satu akun — saldo awal + baris gerakan + saldo berjalan. */
  @Get('accounts/:id/ledger')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  ledger(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.finance.accountLedger(
      id,
      from ? new Date(from) : undefined,
      to ? new Date(`${to}T23:59:59`) : undefined,
    );
  }

  @Get('bank-income')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  bankIncome(
    @Query('cashAccountId') cashAccountId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.finance.listBankIncome(
      cashAccountId || undefined,
      from ? new Date(from) : undefined,
      to ? new Date(`${to}T23:59:59`) : undefined,
    );
  }

  @Post('bank-income')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createBankIncome(
    @Body() dto: CreateBankIncomeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createBankIncome(dto, user.id);
  }

  // ---------- Pengeluaran ----------

  @Patch('categories/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFinanceCategoryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.updateCategory(id, dto, user.id);
  }

  /** Rekap penggunaan dana: sumber kas × kategori/standar. */
  @Get('expenses/fund-usage')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  fundUsage(
    @Query('academicYearId') academicYearId?: string,
    @Query('cashAccountId') cashAccountId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.finance.fundUsage({
      academicYearId: academicYearId || undefined,
      cashAccountId: cashAccountId || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(`${to}T23:59:59`) : undefined,
    });
  }

  @Get('expenses')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  expenses(
    @Query('categoryId') categoryId?: string,
    @Query('standardGroup') standardGroup?: string,
    @Query('cashAccountId') cashAccountId?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.finance.listExpenses({
      categoryId: categoryId || undefined,
      standardGroup: standardGroup || undefined,
      cashAccountId: cashAccountId || undefined,
      academicYearId: academicYearId || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(`${to}T23:59:59`) : undefined,
      search: search || undefined,
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  @Get('expenses/:id')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  expense(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.getExpense(id);
  }

  @Post('expenses')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createExpense(
    @Body() dto: CreateExpenseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createExpense(dto, user.id);
  }

  @Patch('expenses/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  updateExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExpenseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.updateExpense(id, dto, user.id);
  }

  /** Batalkan pengeluaran — gerakan kas & transaksi terkait ditarik. */
  @Delete('expenses/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  voidExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.voidExpense(id, user.id);
  }

  // ---------- Tagihan siswa ----------

  @Get('invoices')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  invoices(
    @Query('studentId') studentId?: string,
    @Query('classId') classId?: string,
    @Query('gradeLevel') gradeLevel?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('semesterId') semesterId?: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('studentStatus') studentStatus?: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.finance.listInvoices({
      studentId: studentId || undefined,
      classId: classId || undefined,
      gradeLevel: gradeLevel ? Number(gradeLevel) : undefined,
      academicYearId: academicYearId || undefined,
      semesterId: semesterId || undefined,
      kind: kind || undefined,
      status: status || undefined,
      studentStatus: studentStatus || undefined,
      search: search || undefined,
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  @Post('invoices')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createInvoice(
    @Body() dto: CreateInvoiceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createInvoice(dto, user.id);
  }

  @Get('invoices/:id')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.getInvoice(id);
  }

  @Patch('invoices/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  updateInvoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInvoiceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.updateInvoice(id, dto, user.id);
  }

  @Post('billing/generate')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  generateBilling(
    @Body() dto: GenerateBillingDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.generateBilling(dto, user.id);
  }

  @Get('billing/batches')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  billingBatches(@Query('academicYearId') academicYearId?: string) {
    return this.finance.listBatches({ academicYearId: academicYearId || undefined });
  }

  @Delete('billing/batches/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  voidBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.voidBatch(id, user.id);
  }

  /** Terima pembayaran siswa — bisa split ke beberapa komponen/invoice. */
  /** Pembayaran cepat per siswa+jenis (SPP harian dsb.) — alokasi otomatis. */
  @Post('billing/quick-payment')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  quickBillingPayment(
    @Body() dto: QuickBillingPaymentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.quickBillingPayment(dto, user.id);
  }

  @Post('billing/payments')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  recordBillingPayment(
    @Body() dto: RecordBillingPaymentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.recordBillingPayment(dto, user.id);
  }

  /** Data kwitansi rinci satu pembayaran. */
  @Get('payments/:id/receipt')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  billingReceipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.getBillingReceipt(id);
  }

  /** Kartu piutang + tabungan satu siswa. */
  @Get('students/:id/bills')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  studentBills(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.studentBills(id);
  }

  /** Kirim pengingat tagihan ke ortu via antrean WhatsApp gateway. */
  @Post('invoices/:id/notify')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  notifyInvoice(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.finance.notifyInvoice(id, user.id);
  }

  // ---------- Tabungan siswa ----------

  @Get('savings/summary')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  savingsSummary(
    @Query('search') search?: string,
    @Query('classId') classId?: string,
    @Query('gradeLevel') gradeLevel?: string,
    @Query('take') take?: string,
  ) {
    return this.finance.savingsSummary({
      search: search || undefined,
      classId: classId || undefined,
      gradeLevel: gradeLevel ? Number(gradeLevel) : undefined,
      take: take ? Number(take) : undefined,
    });
  }

  @Get('savings/:studentId')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  savingsEntries(@Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.finance.listSavingsEntries(studentId);
  }

  @Post('savings')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  createSavings(
    @Body() dto: CreateSavingsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.createSavingsEntry(dto, user.id);
  }

  /** Hapus batch tagihan massal — hanya bila belum ada pembayaran sama sekali. */
  @Post('billing/batches/:id/delete')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  deleteBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.deleteBatch(id, user.id);
  }

  /** Hapus kategori — hanya bila belum dipakai transaksi/budget/pengeluaran. */
  @Delete('categories/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  deleteCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.deleteCategory(id, user.id);
  }

  // ---------- Kwitansi ----------

  /** Terbitkan kwitansi (idempoten) untuk payment | expense | transaction. */
  @Post('receipts')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  issueReceipt(
    @Body() body: { refType: 'payment' | 'expense' | 'transaction'; refId: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.finance.issueReceipt(body.refType, body.refId, user.id);
  }

  /** Galeri kwitansi — semua kwitansi yang diterbitkan keuangan. */
  @Get('receipts')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  listReceipts(@Query('refType') refType?: string, @Query('search') search?: string) {
    return this.finance.listReceipts({ refType: refType || undefined, search: search || undefined });
  }

  @Get('receipts/:id')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  getReceipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.getReceipt(id);
  }

  /** Hapus kwitansi dari galeri — pembayaran/transaksi sumbernya TIDAK ikut
   *  terhapus; hanya bukti cetaknya. Tercatat di jejak audit. */
  @Delete('receipts/:id')
  @RequirePermission(PERMISSIONS.FINANCE_MANAGE)
  deleteReceipt(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.finance.deleteReceipt(id, user.id);
  }

  // ---------- Laporan ----------

  /** Pemasukan per siswa per bulan per jenis tagihan. */
  @Get('reports/income-by-student')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  incomeByStudent(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('classId') classId?: string,
    @Query('studentId') studentId?: string,
    @Query('search') search?: string,
  ) {
    if (!from || !to) throw new BadRequestException('Parameter from & to (YYYY-MM) wajib.');
    return this.finance.incomeByStudent({
      from,
      to,
      academicYearId: academicYearId || undefined,
      classId: classId || undefined,
      studentId: studentId || undefined,
      search: search || undefined,
    });
  }

  /** Ekspor laporan pemasukan/tabungan siswa ke Excel. */
  @Get('reports/student-report/export')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  async exportStudentReport(
    @Res() res: Response,
    @Query('type') type = 'income',
    @Query('from') from = '',
    @Query('to') to = '',
    @Query('academicYearId') academicYearId?: string,
    @Query('classId') classId?: string,
    @Query('studentId') studentId?: string,
    @Query('search') search?: string,
  ) {
    if (!from || !to) throw new BadRequestException('Parameter from & to (YYYY-MM) wajib.');
    if (type !== 'income' && type !== 'savings') throw new BadRequestException('type harus income atau savings.');
    const out = await this.finance.exportStudentReport(type, {
      from, to,
      academicYearId: academicYearId || undefined,
      classId: classId || undefined,
      studentId: studentId || undefined,
      search: search || undefined,
    });
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(out.buffer);
  }

  /** Laporan tabungan — detail per tanggal + agregat per bulan. */
  @Get('reports/savings')
  @RequirePermission(PERMISSIONS.FINANCE_READ)
  savingsReport(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('studentId') studentId?: string,
    @Query('classId') classId?: string,
  ) {
    if (!from || !to) throw new BadRequestException('Parameter from & to (YYYY-MM) wajib.');
    return this.finance.savingsReport({
      from,
      to,
      studentId: studentId || undefined,
      classId: classId || undefined,
    });
  }
}
