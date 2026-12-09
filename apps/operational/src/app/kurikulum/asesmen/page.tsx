'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Field, Input, Modal, Select } from '@smpmuh3/ui';
import { Shell } from '@/components/shell';
import { useConfirm } from '@/components/confirm-dialog';
import { PageTitle, Widget } from '@/components/widgets';
import {
  createAssessment,
  deleteAssessment,
  listAcademicYears,
  listAssessments,
  archiveAssessment, unarchiveAssessment, restoreAssessment, permanentDeleteAssessment,
  listClasses,
  listSubjects,
  updateAssessment,
  listExamTypes,
  createExamType,
  updateExamType,
  deleteExamType,
  type ExamTypeView,
  type AcademicYear,
  type AssessmentView,
  type ClassView,
  type SubjectView,
} from '@/lib/api';

const TYPE_TONE: Record<string, 'primary' | 'accent' | 'neutral'> = {
  FORMATIF: 'accent',
  SUMATIF: 'primary',
  PTS: 'neutral',
  PAS: 'neutral',
};
const STATUS: Record<string, { label: string; tone: 'neutral' | 'primary' | 'danger' }> = {
  DRAFT: { label: 'Draf', tone: 'neutral' },
  OPEN: { label: 'Dibuka', tone: 'primary' },
  CLOSED: { label: 'Ditutup', tone: 'danger' },
};
const dt = (s: string) =>
  new Date(s).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function AsesmenPage() {
  const [years, setYears] = useState<AcademicYear[]>([]);
  const [yearId, setYearId] = useState('');
  const [subjects, setSubjects] = useState<SubjectView[]>([]);
  const [classes, setClasses] = useState<ClassView[]>([]);
  const [search, setSearch] = useState('');
  const [fSubject, setFSubject] = useState('');
  const [fJenjang, setFJenjang] = useState('');
  const [items, setItems] = useState<AssessmentView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [editing, setEditing] = useState<AssessmentView | null>(null);
  const [confirmDel, setConfirmDel] = useState<AssessmentView | null>(null);
  const [bin, setBin] = useState<'active' | 'archived' | 'trash'>('active');
  const { confirm, dialog } = useConfirm();

  /** Aksi lifecycle asesmen — semua menjaga data pengerjaan tetap utuh. */
  async function lifecycle(a: AssessmentView, action: 'archive' | 'unarchive' | 'restore' | 'permanent') {
    const labels = {
      archive: ['Arsipkan asesmen ini?', 'Hilang dari daftar utama ke kumpulan Arsip — semua data nilai & pengerjaan tetap utuh dan bisa diaktifkan lagi.'],
      unarchive: ['Aktifkan kembali?', 'Asesmen kembali tampil di daftar utama.'],
      restore: ['Pulihkan dari sampah?', 'Asesmen kembali ke daftar (sebagai arsip nonaktif — aktifkan bila perlu).'],
      permanent: ['HAPUS PERMANEN?', 'Tidak bisa dibatalkan. DITOLAK server bila masih ada pengerjaan/nilai siswa.'],
    } as const;
    const [title, body] = labels[action];
    if (!(await confirm({ title: `${title} — ${a.name}`, body, confirmLabel: action === 'permanent' ? 'Ya, hapus permanen' : action === 'archive' ? 'Ya, arsipkan' : 'Ya, lanjutkan' }))) return;
    try {
      if (action === 'archive') await archiveAssessment(a.id);
      else if (action === 'unarchive') await unarchiveAssessment(a.id);
      else if (action === 'restore') await restoreAssessment(a.id);
      else await permanentDeleteAssessment(a.id);
      setNotice({ archive: 'Diarsipkan.', unarchive: 'Diaktifkan kembali.', restore: 'Dipulihkan.', permanent: 'Dihapus permanen.' }[action]);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Aksi gagal.');
    }
  }

  // Tipe ujian dinamis — dikelola kurikulum (TO/ASAT/dst bisa ditambah).
  const [examTypes, setExamTypes] = useState<ExamTypeView[]>([]);
  const [showTypes, setShowTypes] = useState(false);
  const [fTypeFilter, setFTypeFilter] = useState('');

  // Form state — nama otomatis disarankan dari jenis+mapel+jenjang.
  const [fType, setFType] = useState('SUMATIF');
  const [fExternal, setFExternal] = useState(false);
  const [fMapel, setFMapel] = useState('');
  const [fGrade, setFGrade] = useState(0);
  const [fName, setFName] = useState('');
  const [fNameTouched, setFNameTouched] = useState(false);
  const [fMax, setFMax] = useState(100);
  const [fClasses, setFClasses] = useState<Set<string>>(new Set());

  useEffect(() => {
    listAcademicYears()
      .then((ys) => {
        setYears(ys);
        const active = ys.find((y) => y.isActive) ?? ys[0];
        if (active) setYearId(active.id);
      })
      .catch(() => setError('Gagal memuat data awal.'));
    listSubjects().then(setSubjects).catch(() => {});
    listExamTypes().then((ts) => {
      setExamTypes(ts);
      const first = ts.find((t) => t.isActive);
      if (first) setFType((cur) => (ts.some((t) => t.code === cur) ? cur : first.code));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (yearId) listClasses(yearId).then(setClasses).catch(() => setClasses([]));
  }, [yearId]);

  const refresh = useCallback(async () => {
    if (!yearId) return;
    setItems(await listAssessments(yearId, undefined, bin === 'active' ? undefined : bin));
  }, [yearId, bin]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Jenjang rombel (7/8/9 di SMP) — asesmen internal hanya boleh ini.
  const classGrades = useMemo(
    () => [...new Set(classes.map((c) => c.gradeLevel))].sort((a, b) => a - b),
    [classes],
  );
<<<<<<< HEAD
  /** Opsi jenjang di form: asesmen internal mengikuti rombel yang ada;
   *  ujian eksternal/tryout menambah Kelas 6 — sasaran tryout SD calon siswa. */
  const jenjangOptions = useMemo(
    () => (fExternal ? [...new Set([6, ...jenjangs])].sort((a, b) => a - b) : jenjangs),
    [fExternal, jenjangs],
  );
=======
  // Jenjang untuk navigasi/filter — termasuk jenjang asesmen yang sudah ada
  // (mis. tryout eksternal kelas 6, yang tidak punya rombel di sekolah).
  const jenjangs = useMemo(
    () =>
      [
        ...new Set(
          [
            ...classGrades,
            ...items.map((a) => a.exams?.[0]?.gradeLevel ?? a.class?.gradeLevel ?? 0),
          ].filter((g) => g > 0),
        ),
      ].sort((a, b) => a - b),
    [classGrades, items],
  );
  // Jenjang di form: internal = jenjang rombel saja; eksternal/tryout boleh
  // kelas 6 — pesertanya calon siswa SD yang memang belum punya rombel di sini.
  const formJenjangs = useMemo(() => {
    const g = new Set(fExternal ? jenjangs : classGrades);
    if (fExternal) g.add(6);
    return [...g].sort((a, b) => a - b);
  }, [jenjangs, classGrades, fExternal]);
>>>>>>> 575114c3dd30c1bc8116307af0a667f979a5eca5
  const rombelOf = useMemo(
    () => classes.filter((c) => !fGrade || c.gradeLevel === fGrade),
    [classes, fGrade],
  );

  /** Nama asesmen otomatis: "<JENIS> <MAPEL> KELAS <G>" — bisa ditulis ulang. */
  useEffect(() => {
    if (fNameTouched || editing) return;
    const s = subjects.find((x) => x.id === fMapel)?.name;
    if (!s || !fGrade) return;
    setFName(`${fType} ${s} Kelas ${fGrade}`.toUpperCase());
  }, [fType, fMapel, fGrade, fNameTouched, editing, subjects]);

  const openNew = () => {
    setFType('SUMATIF'); setFMapel(''); setFGrade(0); setFName(''); setFNameTouched(false);
    setFExternal(false);
    setFMax(100); setFClasses(new Set()); setError(null);
    setShowNew(true);
  };
  const openEdit = (a: AssessmentView) => {
    const ex = a.exams?.[0];
    setFType(a.type); setFMapel(ex?.subjectId ?? '');
    setFGrade(ex?.gradeLevel ?? a.class?.gradeLevel ?? 0);
    setFName(a.name); setFNameTouched(true);
    setFMax(a.maxScore); setFClasses(new Set(ex?.classIds ?? []));
    setFExternal(ex?.isExternal ?? false);
    setEditing(a);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(
      (a) =>
        (!q || a.name.toLowerCase().includes(q) || (a.subject?.name ?? '').toLowerCase().includes(q)) &&
        (!fSubject || a.subject?.name === fSubject) &&
        (!fJenjang || fJenjang === 'all' || String(a.exams?.[0]?.gradeLevel ?? a.class?.gradeLevel ?? '') === fJenjang) &&
        (!fTypeFilter || a.type === fTypeFilter),
    );
  }, [items, search, fSubject, fJenjang, fTypeFilter]);

  // Alur bertingkat: pilih tipe → pilih jenjang → baru daftar asesmen.
  // Filter mapel/cari berlaku sebagai pintas — mengisi keduanya menampilkan daftar langsung.
  const stepType = bin === 'active' && !fTypeFilter && !search && !fSubject;
  const stepGrade = bin === 'active' && !!fTypeFilter && !fJenjang && !search && !fSubject;
  const countOf = (pred: (a: AssessmentView) => boolean) => items.filter(pred).length;
  const gradeOf = (a: AssessmentView) => String(a.exams?.[0]?.gradeLevel ?? a.class?.gradeLevel ?? '');
  const subjectNames = useMemo(() => [...new Set(items.map((a) => a.subject?.name).filter((s): s is string => !!s))].sort(), [items]);

  async function onSubmitForm(e: React.FormEvent<HTMLFormElement>, target: AssessmentView | null) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const dto: Record<string, unknown> = {
        name: fName.trim(),
        type: fType,
        maxScore: fMax || 100,
        subjectId: fMapel,
        gradeLevel: fGrade,
        classIds: fExternal ? [] : [...fClasses],
        isExternal: fExternal,
      };
      if (!target) {
        await createAssessment({ ...dto, academicYearId: yearId });
        setNotice('Asesmen dibuat — buka untuk mengatur jadwal dan soal.');
      } else {
        await updateAssessment(target.id, dto);
        setNotice('Asesmen diperbarui.');
      }
      setShowNew(false);
      setEditing(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan asesmen.');
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!confirmDel) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAssessment(confirmDel.id);
      setNotice(`Asesmen "${confirmDel.name}" dipindahkan ke Tong Sampah — data tetap utuh & bisa dipulihkan.`);
      setConfirmDel(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus asesmen.');
      setConfirmDel(null);
    } finally {
      setBusy(false);
    }
  }

  const toggleCls = (cid: string) => {
    setFClasses((s) => {
      const n = new Set(s);
      if (n.has(cid)) n.delete(cid); else n.add(cid);
      return n;
    });
  };

  const formModal = (target: AssessmentView | null) => (
    <Modal
      open={target ? !!editing : showNew}
      onClose={() => (target ? setEditing(null) : setShowNew(false))}
      title={target ? `Ubah — ${target.name}` : 'Asesmen Baru'}
      size="xl"
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void onSubmitForm(e, target)}>
        <Field label="Tipe Ujian" hint="Ditambah/diubah lewat tombol Tipe Ujian di atas.">
          <Select value={fType} onChange={(e) => setFType(e.target.value)} required>
            {examTypes.filter((t) => t.isActive || t.code === fType).map((t) => (
              <option key={t.code} value={t.code}>{t.code} — {t.label}</option>
            ))}
          </Select>
        </Field>
        <Field label="Mata Pelajaran">
          <Select value={fMapel} onChange={(e) => setFMapel(e.target.value)} required searchable>
            <option value="">— pilih —</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
            ))}
          </Select>
        </Field>
        <Field label="Jenjang">
          <Select
            value={fGrade}
            onChange={(e) => {
              const g = Number(e.target.value);
              setFGrade(g);
              // Centang otomatis semua rombel pada jenjang baru.
              setFClasses(new Set(classes.filter((c) => c.gradeLevel === g).map((c) => c.id)));
            }}
            required
          >
            <option value={0}>— pilih —</option>
<<<<<<< HEAD
            {jenjangOptions.map((g) => (
              <option key={g} value={g}>Kelas {g}{g === 6 && fExternal ? ' (SD — tryout)' : ''}</option>
=======
            {formJenjangs.map((g) => (
              <option key={g} value={g}>Kelas {g}</option>
>>>>>>> 575114c3dd30c1bc8116307af0a667f979a5eca5
            ))}
          </Select>
        </Field>
        <Field label="Nilai Maksimal" hint="Skala nilai akhir di hasil ujian.">
          <Input type="number" min={1} max={1000} value={fMax} onChange={(e) => setFMax(Number(e.target.value) || 100)} />
        </Field>
        <Field
          label="Nama Asesmen"
          className="sm:col-span-2"
          hint="Tampil ke siswa & kartu ujian — otomatis disarankan dari jenis+mapel+jenjang, boleh ditulis ulang."
        >
          <Input
            value={fName}
            onChange={(e) => { setFName(e.target.value); setFNameTouched(true); }}
            required
            minLength={3}
            placeholder="ASAS BAHASA ARAB KELAS 9"
          />
        </Field>
        <label className="flex items-start gap-2.5 rounded-xl border border-accent-200 bg-accent-50 px-3.5 py-2.5 sm:col-span-2">
          <input type="checkbox" checked={fExternal} className="mt-0.5"
            onChange={(e) => {
              const on = e.target.checked;
              setFExternal(on);
              // Kelas 6 hanya sah untuk eksternal — reset bila kembali internal.
              if (!on && fGrade && !jenjangs.includes(fGrade)) setFGrade(0);
            }} />
          <span className="text-xs">
            <b className="text-accent-900">Ujian eksternal / tryout</b> — peserta umum (calon siswa) masuk tanpa akun:
            cukup nama, asal sekolah, no. HP &amp; kode di halaman CBT. Tidak memakai rombel;
            data peserta terkumpul sebagai data calon siswa di tab Hasil.
          </span>
        </label>
        {!fExternal && (
        <Field label={`Rombel Peserta${fGrade ? ` — Kelas ${fGrade}` : ''}`} className="sm:col-span-2"
          hint="Dikosongkan = semua rombel pada jenjang. Centang ulang untuk membatasi.">
          <div className="flex flex-wrap gap-2 rounded-xl border border-sand-200 p-3">
            {!rombelOf.length ? (
              <span className="text-xs text-sand-400">{fGrade ? 'Tidak ada rombel pada jenjang ini.' : 'Pilih jenjang dulu.'}</span>
            ) : (
              rombelOf.map((c) => (
                <label key={c.id} className="flex items-center gap-1.5 rounded-lg bg-sand-50 px-2.5 py-1.5 text-xs font-medium">
                  <input type="checkbox" checked={fClasses.has(c.id)} onChange={() => toggleCls(c.id)} /> {c.name}
                </label>
              ))
            )}
          </div>
        </Field>
        )}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="ghost" onClick={() => (target ? setEditing(null) : setShowNew(false))}>
            Batal
          </Button>
          <Button type="submit" disabled={busy || !fMapel || !fGrade}>{target ? 'Simpan' : 'Buat Asesmen'}</Button>
        </div>
      </form>
    </Modal>
  );

  return (
    <Shell>
      <PageTitle
        title="Asesmen & Ujian"
        subtitle="Satu asesmen = satu ujian per mapel & jenjang — jadwal, kode akses, soal, hasil & analisis dikelola di dalamnya."
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setShowTypes(true)}>Tipe Ujian</Button>
            <Button size="sm" onClick={openNew}>+ Asesmen Baru</Button>
          </div>
        }
      />
      {error ? (
        <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>
      ) : null}
      {notice ? (
        <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">{notice}</p>
      ) : null}

      {/* Alur kerja */}
      <div className="mb-5 flex flex-wrap items-center gap-2 text-xs font-semibold text-sand-500">
        {['Asesmen (mapel+jenjang)', 'Soal & Pengaturan Ujian', 'Administrasi Sumatif', 'Siswa Mengerjakan', 'Hasil & Analisis'].map((s, i) => (
          <span key={s} className="flex items-center gap-2">
            {i > 0 ? <span className="text-sand-300">→</span> : null}
            <span className={`rounded-full px-2.5 py-1 ${i === 0 ? 'bg-primary-600 text-white' : 'bg-sand-100 text-sand-600'}`}>
              {s}
            </span>
          </span>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Field label="Tahun Ajaran" className="w-44">
          <Select value={yearId} onChange={(e) => setYearId(e.target.value)} searchable>
            {years.map((y) => (
              <option key={y.id} value={y.id}>{y.name}{y.isActive ? ' (aktif)' : ''}</option>
            ))}
          </Select>
        </Field>
        <Field label="Mapel" className="w-44">
          <Select value={fSubject} onChange={(e) => setFSubject(e.target.value)} searchable>
            <option value="">Semua</option>
            {subjectNames.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="Cari" className="w-48">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nama asesmen…" />
        </Field>
      </div>

      {(fTypeFilter || fJenjang) ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs font-bold">
          {fTypeFilter ? (
            <button type="button" onClick={() => { setFTypeFilter(''); setFJenjang(''); }}
              className="flex items-center gap-1.5 rounded-full bg-primary-100 px-3 py-1.5 text-primary-800 hover:bg-primary-200"
              title="Klik untuk ganti tipe">
              Tipe: {fTypeFilter} <span className="text-primary-400">✕</span>
            </button>
          ) : null}
          {fJenjang ? (
            <button type="button" onClick={() => setFJenjang('')}
              className="flex items-center gap-1.5 rounded-full bg-primary-100 px-3 py-1.5 text-primary-800 hover:bg-primary-200"
              title="Klik untuk ganti jenjang">
              {fJenjang === 'all' ? 'Semua jenjang' : `Kelas ${fJenjang}`} <span className="text-primary-400">✕</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Pemilih kumpulan: Aktif · Arsip (selesai) · Sampah — data tidak pernah hilang. */}
      <div className="mb-4 flex flex-wrap gap-2">
        {([['active', '📋 Aktif'], ['archived', '📦 Arsip / Selesai'], ['trash', '🗑 Tong Sampah']] as const).map(([id, l]) => (
          <button key={id} type="button" onClick={() => { setBin(id); setFTypeFilter(''); setFJenjang(''); }}
            className={`rounded-xl px-4 py-2 text-sm font-bold transition ${bin === id ? 'bg-primary-700 text-white shadow' : 'bg-white text-sand-600 ring-1 ring-sand-200 hover:bg-sand-50'}`}>
            {l}
          </button>
        ))}
        {bin !== 'active' ? (
          <span className="ml-1 self-center text-xs text-sand-400">
            {bin === 'archived' ? 'Asesmen selesai — data utuh, bisa diaktifkan lagi.' : 'Terhapus sementara — bisa dipulihkan; hapus permanen hanya dari sini.'}
          </span>
        ) : null}
      </div>

      {stepType ? (
        <Widget title="Pilih Tipe Ujian" subtitle="Tipe menentukan pengelompokan asesmen — mis. PAS untuk akhir semester, TO untuk try out.">
          {examTypes.filter((t) => t.isActive).length === 0 ? (
            <p className="py-8 text-center text-sm text-sand-500">Belum ada tipe — tambahkan lewat tombol <b>Tipe Ujian</b> di atas.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {examTypes.filter((t) => t.isActive).map((t) => {
                const n = countOf((a) => a.type === t.code);
                return (
                  <button key={t.code} type="button" onClick={() => setFTypeFilter(t.code)}
                    className="group rounded-2xl border border-sand-200 bg-white p-4 text-left shadow-card transition hover:border-primary-400 hover:shadow-lg">
                    <p className="flex items-center justify-between">
                      <span className="text-lg font-black text-primary-800">{t.code}</span>
                      <span className="rounded-full bg-sand-100 px-2 py-0.5 text-[11px] font-bold text-sand-600 group-hover:bg-primary-100 group-hover:text-primary-700">{n} asesmen</span>
                    </p>
                    <p className="mt-1 text-sm text-sand-600">{t.label}</p>
                    <p className="mt-2 text-xs font-bold text-primary-600 opacity-0 transition group-hover:opacity-100">Pilih →</p>
                  </button>
                );
              })}
            </div>
          )}
        </Widget>
      ) : stepGrade ? (
        <Widget title={`Pilih Jenjang — ${fTypeFilter}`} subtitle="Jenjang kelas berapa yang dikelola?">
          <div className="grid gap-3 sm:grid-cols-3">
            {jenjangs.map((g) => {
              const n = countOf((a) => a.type === fTypeFilter && gradeOf(a) === String(g));
              return (
                <button key={g} type="button" onClick={() => setFJenjang(String(g))}
                  className="group rounded-2xl border border-sand-200 bg-white p-5 text-center shadow-card transition hover:border-primary-400 hover:shadow-lg">
                  <p className="text-2xl font-black text-primary-800">Kelas {g}</p>
                  <p className="mt-1 text-xs font-bold text-sand-500">{n} asesmen {fTypeFilter}</p>
                  <p className="mt-2 text-xs font-bold text-primary-600 opacity-0 transition group-hover:opacity-100">Pilih →</p>
                </button>
              );
            })}
            <button type="button" onClick={() => setFJenjang('all')}
              className="rounded-2xl border border-dashed border-sand-300 bg-sand-50 p-5 text-center transition hover:border-primary-400">
              <p className="text-lg font-black text-sand-600">Semua Jenjang</p>
              <p className="mt-1 text-xs text-sand-500">{countOf((a) => a.type === fTypeFilter)} asesmen</p>
            </button>
          </div>
        </Widget>
      ) : (
      <Widget title={`Asesmen (${filtered.length})`}>
        {filtered.length === 0 ? (
          <p className="py-8 text-center text-sm text-sand-500">
            Belum ada asesmen — klik <b>+ Asesmen Baru</b> untuk mulai.
          </p>
        ) : (
          <ul className="divide-y divide-sand-100">
            {filtered.map((a) => {
              const ex = a.exams?.[0];
              const st = ex ? STATUS[ex.status] : null;
              const nQ = ex?._count?.questions ?? a._count?.questions ?? 0;
              const nA = ex?._count?.attempts ?? 0;
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-sand-900">
                      {a.name}
                      <Badge tone={TYPE_TONE[a.type] ?? 'neutral'}>{a.type}</Badge>
                      {ex?.isExternal ? <Badge tone="accent">Tryout Eksternal</Badge> : null}
                      {st ? <Badge tone={st.tone}>{st.label}</Badge> : null}
                    </p>
                    <p className="mt-0.5 text-xs text-sand-500">
                      {a.subject?.name ?? '—'}
                      {ex?.gradeLevel ? ` · Kelas ${ex.gradeLevel}` : a.class?.gradeLevel ? ` · Kelas ${a.class.gradeLevel}` : ''}
                      {` · maks ${a.maxScore}`}
                      {` · ${nQ} soal`}
                      {nA ? ` · ${nA} siswa masuk` : ''}
                      {ex ? ` · ${dt(ex.startAt)} → ${dt(ex.endAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-xs font-bold">
                    <Link
                      href={`/kurikulum/asesmen/${a.id}`}
                      className="rounded-lg bg-primary-700 px-2.5 py-1.5 text-white hover:bg-primary-800"
                    >
                      Kelola →
                    </Link>
                    <button
                      type="button"
                      onClick={() => openEdit(a)}
                      className="rounded-lg bg-sand-100 px-2.5 py-1.5 text-sand-700 hover:bg-sand-200"
                    >
                      Ubah
                    </button>
                    {bin === 'active' ? (
                      <button type="button" onClick={() => void lifecycle(a, 'archive')} title="Pindahkan ke arsip — tidak menghapus data"
                        className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-700 hover:bg-amber-100">
                        Arsip
                      </button>
                    ) : null}
                    {bin === 'archived' ? (
                      <button type="button" onClick={() => void lifecycle(a, 'unarchive')}
                        className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-emerald-700 hover:bg-emerald-100">
                        Aktifkan
                      </button>
                    ) : null}
                    {bin === 'trash' ? (
                      <>
                        <button type="button" onClick={() => void lifecycle(a, 'restore')}
                          className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-emerald-700 hover:bg-emerald-100">
                          Pulihkan
                        </button>
                        <button type="button" onClick={() => void lifecycle(a, 'permanent')}
                          className="rounded-lg bg-red-600 px-2.5 py-1.5 text-white hover:bg-red-700">
                          Hapus Permanen
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => bin === 'trash' ? void lifecycle(a, 'permanent') : setConfirmDel(a)}
                      className="rounded-lg bg-red-50 px-2.5 py-1.5 text-red-600 hover:bg-red-100"
                    >
                      Hapus
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Widget>
      )}

      {formModal(null)}
      {editing ? formModal(editing) : null}
      <TypesModal
        open={showTypes}
        onClose={() => setShowTypes(false)}
        onChanged={() => {
          listExamTypes().then(setExamTypes).catch(() => {});
        }}
      />

      <Modal open={!!confirmDel} onClose={() => setConfirmDel(null)} title="Hapus Asesmen">
        <p className="text-sm text-sand-700">
          Pindahkan asesmen <b>{confirmDel?.name}</b> ke <b>Tong Sampah</b>? Tidak ada data yang hilang —
          ujian, soal, nilai &amp; seluruh pengerjaan siswa tetap tersimpan dan bisa dipulihkan kapan pun
          dari tab Tong Sampah. Penghapusan permanen hanya bisa dilakukan dari dalam sampah.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirmDel(null)}>Batal</Button>
          <Button variant="danger" onClick={() => void onDelete()} disabled={busy}>
            {busy ? 'Memindahkan…' : 'Ya, Buang ke Sampah'}
          </Button>
        </div>
      </Modal>
          {dialog}
</Shell>
  );
}


/** Manajemen tipe ujian dinamis — tambah/ubah/nonaktifkan/hapus.
 *  Tipe bawaan tak bisa dihapus & kodenya tak bisa diubah (stabilitas data). */
function TypesModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<ExamTypeView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nCode, setNCode] = useState('');
  const [nLabel, setNLabel] = useState('');
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [editId, setEditId] = useState<string | null>(null);
  const [eLabel, setELabel] = useState('');
  const [eSort, setESort] = useState(0);

  const load = useCallback(() => {
    listExamTypes().then(setItems).catch(() => setError('Gagal memuat tipe ujian.'));
  }, []);
  useEffect(() => {
    if (open) {
      setError(null);
      load();
    }
  }, [open, load]);

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createExamType({ code: nCode, label: nLabel });
      setNCode('');
      setNLabel('');
      load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah tipe.');
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await updateExamType(id, { label: eLabel, sortOrder: eSort });
      setEditId(null);
      load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan.');
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (t: ExamTypeView) => {
    setBusy(true);
    setError(null);
    try {
      await updateExamType(t.id, { isActive: !t.isActive });
      load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t: ExamTypeView) => {
    if (!(await confirm({ title: `Hapus tipe "${t.code}"?`, body: 'Hanya bisa dihapus bila belum dipakai asesmen.', danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      await deleteExamType(t.id);
      load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Tipe Ujian" size="lg">
      <p className="mb-4 text-sm text-sand-600">
        Tipe dipakai saat membuat asesmen (mis. <b>PAS</b>, <b>TO</b>, <b>ASAT</b>). Menonaktifkan menyembunyikan
        dari pilihan tanpa mengubah data lama.
      </p>
      {error ? <p role="alert" className="mb-3 rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700">{error}</p> : null}

      <ul className="mb-5 divide-y divide-sand-100 rounded-2xl border border-sand-200">
        {items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className={`w-16 font-mono text-sm font-black ${t.isActive ? 'text-primary-700' : 'text-sand-400 line-through'}`}>{t.code}</span>
            {editId === t.id ? (
              <>
                <Input value={eLabel} onChange={(e) => setELabel(e.target.value)} className="min-w-40 flex-1" />
                <Input type="number" min={0} value={eSort} onChange={(e) => setESort(Number(e.target.value) || 0)} className="w-20" title="Urutan tampil" />
                <Button size="sm" disabled={busy} onClick={() => void saveEdit(t.id)}>Simpan</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditId(null)}>Batal</Button>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate text-sm text-sand-700">
                  {t.label}
                  {t.builtin ? <span className="ml-2 rounded bg-sand-100 px-1.5 py-0.5 text-[10px] font-bold text-sand-500">bawaan</span> : null}
                </span>
                <span className="text-[10px] text-sand-400">urut {t.sortOrder}</span>
                <Button size="sm" variant="ghost" onClick={() => { setEditId(t.id); setELabel(t.label); setESort(t.sortOrder); }}>Ubah</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggleActive(t)}>
                  {t.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                </Button>
                {!t.builtin ? (
                  <Button size="sm" variant="ghost" className="text-red-600" disabled={busy} onClick={() => void remove(t)}>Hapus</Button>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ul>

      <form onSubmit={(e) => void submitNew(e)} className="flex flex-wrap items-end gap-2 rounded-2xl bg-sand-50 p-4">
        <Field label="Kode" className="w-28">
          <Input value={nCode} onChange={(e) => setNCode(e.target.value.toUpperCase())} required minLength={2} maxLength={20} placeholder="TO" className="font-mono uppercase" />
        </Field>
        <Field label="Nama lengkap" className="min-w-48 flex-1">
          <Input value={nLabel} onChange={(e) => setNLabel(e.target.value)} required minLength={3} placeholder="Try Out" />
        </Field>
        <Button type="submit" disabled={busy}>+ Tambah</Button>
      </form>
      {confirmDialog}
    </Modal>
  );
}
