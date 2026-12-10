'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Input } from '@smpmuh3/ui';
import { Shell } from '@/components/shell';
import {
  clearClassAttendance,
  getClassAttendance,
  getMyTeachingWeek,
  saveClassAttendance,
  type ClassAttendanceRow,
  type TeacherSession,
  type TeachingWeekDay,
} from '@/lib/api-ops';
import { ApiError, listClasses, listAcademicYears } from '@/lib/api';
import { cn } from '@smpmuh3/ui';
import { useConfirm } from '@/components/confirm-dialog';

// ---- Tanggal — semua perhitungan di zona waktu LOKAL pengguna.
// (new Date().toISOString() memakai UTC — terbukti menggeser tanggal mundur
// di WIB: panah ‹ › tidak bergerak/melompat dua hari. Jangan dipakai lagi.)
const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => isoLocal(new Date());
const parseIso = (iso: string) => new Date(`${iso}T00:00:00`);
const shift = (iso: string, days: number) => {
  const d = parseIso(iso);
  d.setDate(d.getDate() + days);
  return isoLocal(d);
};

const mm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`;
const DOW_FULL = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const DOW_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const MONTHS_FULL = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const fmtDate = (iso: string) => {
  const d = parseIso(iso);
  return `${DOW_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const fmtDateLong = (iso: string) => {
  const d = parseIso(iso);
  return `${DOW_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS_FULL[d.getMonth()]} ${d.getFullYear()}`;
};

const STATUSES = ['PRESENT', 'SICK', 'PERMIT', 'ABSENT'] as const;
const STATUS_LABEL: Record<string, string> = {
  PRESENT: 'Hadir', SICK: 'Sakit', PERMIT: 'Izin', ABSENT: 'Alpha',
};
const STATUS_SHORT: Record<string, string> = {
  PRESENT: 'H', SICK: 'S', PERMIT: 'I', ABSENT: 'A',
};
const STATUS_ACTIVE_CLS: Record<string, string> = {
  PRESENT: 'bg-emerald-600 text-white border-emerald-600',
  SICK: 'bg-sky-600 text-white border-sky-600',
  PERMIT: 'bg-amber-500 text-white border-amber-500',
  ABSENT: 'bg-red-600 text-white border-red-600',
};

/** Pecah 'yyyy-mm' — aman untuk noUncheckedIndexedAccess. */
const parseYm = (ym: string): [number, number] => {
  const parts = ym.split('-').map(Number);
  return [parts[0] ?? 1970, parts[1] ?? 1];
};
const monthLabel = (ym: string) => {
  const [y, m] = parseYm(ym);
  return `${MONTHS_FULL[m - 1]} ${y}`;
};

/** Senin pertama pekan (Sen–Sab) yang memuat tanggal iso. */
const weekStartIso = (iso: string) => {
  const d = parseIso(iso);
  const dow = d.getDay() || 7; // 1=Sen
  d.setDate(d.getDate() - (dow - 1));
  return isoLocal(d);
};

function AbsenKelasInner() {
  const { confirm, dialog } = useConfirm();
  const params = useSearchParams();
  const today = todayIso();
  // Deep-link dari Jadwal Mengajar (?date=…&kelas=…) — diterapkan sekali saat muat.
  const initDate = useRef(params.get('date'));
  const initKelas = useRef(params.get('kelas'));
  const [date, setDate] = useState(() => {
    const d = initDate.current;
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : todayIso();
  });
  /** Cache pekan: Senin-iso → data/error. Satu request per pekan (endpoint
   *  my-week), bukan 6× my-today — jadwal berulang mingguan sesuai skema, dan
   *  guru sekolah berbagi bujet throttle per-IP (NAT). Kegagalan disimpan
   *  sebagai { error } sehingga mustahil membentuk loop permintaan ulang. */
  const [weeks, setWeeks] = useState<Record<string, { days?: TeachingWeekDay[]; error?: string }>>({});
  /** Akun tanpa tautan pegawai — semua request jadwal pasti 404, hentikan total. */
  const [unlinked, setUnlinked] = useState(false);
  const [classId, setClassId] = useState('');
  const [rows, setRows] = useState<ClassAttendanceRow[]>([]);
  const [search, setSearch] = useState('');
  const [taken, setTaken] = useState(false);
  const [takenBy, setTakenBy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [allClasses, setAllClasses] = useState<{ id: string; name: string }[]>([]);
  const [otherOpen, setOtherOpen] = useState(false);

  // Strip pekan — Senin..Sabtu yang memuat tanggal terpilih.
  const weekDays = useMemo(() => {
    const start = weekStartIso(date);
    return Array.from({ length: 6 }, (_, i) => shift(start, i));
  }, [date]);

  // Opsi bulan untuk picker — 12 ke belakang s.d. 12 ke depan (pola aplikasi HP).
  const monthOptions = useMemo(() => {
    const now = new Date();
    const out: string[] = [];
    for (let i = -12; i <= 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      out.push(isoLocal(d).slice(0, 7));
    }
    return out;
  }, []);

  // Daftar kelas — sekali per sesi.
  useEffect(() => {
    listAcademicYears()
      .then((ys) => {
        const y = ys.find((x) => x.isActive) ?? ys[0];
        if (y) return listClasses(y.id);
        return [];
      })
      .then(setAllClasses)
      .catch(() => {});
  }, []);

  // Pekan (Senin) yang memuat tanggal terpilih — satu-satunya pemicu request jadwal.
  const needWeek = weekStartIso(date);
  const inflight = useRef(new Set<string>());
  useEffect(() => {
    if (unlinked || weeks[needWeek] || inflight.current.has(needWeek)) return;
    inflight.current.add(needWeek);
    getMyTeachingWeek(needWeek)
      .then((r) => setWeeks((w) => ({ ...w, [needWeek]: { days: r.days } })))
      .catch((e) => {
        const msg = e instanceof ApiError
          ? /too many/i.test(e.message)
            ? 'Terlalu banyak permintaan ke server dalam semenit terakhir — tunggu ±1 menit lalu muat ulang halaman.'
            : e.message
          : 'Gagal memuat jadwal.';
        if (/tertaut pegawai/i.test(msg)) setUnlinked(true);
        setWeeks((w) => ({ ...w, [needWeek]: { error: msg } }));
      })
      .finally(() => inflight.current.delete(needWeek));
  }, [needWeek, unlinked, weeks]);

  // Segarkan satu pekan secara paksa (sesudah simpan absen — status terabsen berubah).
  const refreshWeek = useCallback((w: string) => {
    getMyTeachingWeek(w)
      .then((r) => setWeeks((ws) => ({ ...ws, [w]: { days: r.days } })))
      .catch(() => {});
  }, []);

  // Sesi hari terpilih — diturunkan dari cache pekan, nol request tambahan.
  const weekData = weeks[needWeek];
  const sessions = useMemo(
    () => weekData?.days?.find((d) => d.date === date)?.sessions ?? [],
    [weekData, date],
  );
  const schedErr = unlinked
    ? 'Akun belum tertaut pegawai.'
    : weekData?.error ?? null;
  // Titik strip — dari pekan yang tampil; fallback pola pekan mana pun yang sudah
  // termuat (jadwal berulang mingguan sesuai skema, jadi sah untuk pekan lain).
  const dotPattern = useMemo(() => {
    const src = weekData?.days ?? Object.values(weeks).find((w) => w.days)?.days;
    const pat: Record<number, number> = {};
    if (src) for (const d of src) pat[parseIso(d.date).getDay()] = d.sessions.length;
    return pat;
  }, [weekData, weeks]);

  const pickSeq = useRef(0);
  const pickClass = useCallback(
    (cid: string) => {
      const seq = ++pickSeq.current;
      setClassId(cid);
      setRows([]);
      setError(null);
      setNotice(null);
      if (!cid) return;
      setLoading(true);
      getClassAttendance(cid, date)
        .then((r) => {
          if (seq !== pickSeq.current) return; // respons basi — abaikan
          setRows(r.students);
          setTaken(r.taken);
          setTakenBy(r.takenBy ?? null);
        })
        .catch((e) => {
          if (seq !== pickSeq.current) return;
          setError(e instanceof ApiError ? e.message : 'Gagal memuat.');
        })
        .finally(() => {
          if (seq === pickSeq.current) setLoading(false);
        });
    },
    [date],
  );

  // Terapkan kelas deep-link sekali saat halaman dibuka dari Jadwal Mengajar.
  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current || !initKelas.current) return;
    deepLinkDone.current = true;
    pickClass(initKelas.current);
  }, [pickClass]);

  const changeDate = (d: string) => {
    if (!d) return;
    setDate(d);
    setRows([]);
    setClassId('');
    setNotice(null);
    setError(null);
  };

  const filtered = rows.filter(
    (s) => !search || s.name.toLowerCase().includes(search.toLowerCase()) || (s.nis ?? '').includes(search),
  );

  const setStatus = (id: string, status: string) =>
    setRows((rs) => rs.map((s) => (s.id === id ? { ...s, status } : s)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveClassAttendance({
        classId,
        date,
        rows: rows.map((s) => ({ studentId: s.id, status: s.status, ...(s.note ? { note: s.note } : {}) })),
      });
      setNotice(`Absen ${rows.length} siswa tersimpan.`);
      setTaken(true);
      // Segarkan status terabsen di kartu jadwal — satu request pekan ini.
      refreshWeek(needWeek);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Gagal menyimpan.');
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(
    () => rows.reduce((a, s) => ({ ...a, [s.status]: (a[s.status] ?? 0) + 1 }), {} as Record<string, number>),
    [rows],
  );

  const otherClasses = allClasses.filter((c) => !sessions.some((s) => s.class.id === c.id));
  const pickedSession = sessions.find((s) => s.class.id === classId);
  const pickedName = pickedSession?.class.name ?? allClasses.find((c) => c.id === classId)?.name ?? '';
  const isToday = date === today;

  return (
    <Shell>
      {/* Mobile: kolom tengah ala aplikasi. Desktop (lg+): lebar penuh
          master-detail — pemilihan tanggal/sesi di kiri, roster di kanan. */}
      <div className="mx-auto w-full max-w-2xl lg:max-w-6xl">
        <p className="mb-1 text-center text-xl font-extrabold text-sand-900 lg:text-left">Absen Kelas</p>
        <p className="mb-4 text-center text-xs text-sand-500 lg:text-left">
          Ketuk tanggal, pilih kelas dari jadwal Anda, lalu tandai siswa yang tidak hadir.
        </p>

        {error ? <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p> : null}
        {notice ? <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">{notice}</p> : null}

        <div className="lg:grid lg:grid-cols-[minmax(340px,400px)_1fr] lg:items-start lg:gap-6">
        {/* Kolom kiri — pemilihan tanggal + sesi. Di mobile tersembunyi saat
            roster terbuka; di desktop selalu tampil (master-detail). */}
        <div className={cn(classId && 'hidden lg:block', 'lg:sticky lg:top-4')}>
        {/* Strip tanggal ala HP — sepekan Sen–Sab, titik = ada jadwal. */}
        <div className="mb-2 flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Pekan sebelumnya"
            onClick={() => changeDate(shift(date, -7))}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-lg font-bold text-sand-500 active:bg-sand-100"
          >
            ‹
          </button>
          <div className="grid flex-1 grid-cols-6 gap-1">
            {weekDays.map((d) => {
              const dt = parseIso(d);
              const active = d === date;
              const hasSession = (dotPattern[parseIso(d).getDay()] ?? 0) > 0;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => changeDate(d)}
                  aria-current={active ? 'date' : undefined}
                  className={cn(
                    'flex flex-col items-center rounded-2xl px-1 py-2 transition-colors',
                    active ? 'bg-primary-700 text-white shadow-card' : 'text-sand-600 active:bg-sand-100',
                  )}
                >
                  <span className={cn('text-[10px] font-bold uppercase', active ? 'text-primary-100' : 'text-sand-400')}>
                    {DOW_SHORT[dt.getDay()]}
                  </span>
                  <span className={cn('text-base font-extrabold leading-6', active ? 'text-white' : 'text-sand-800')}>
                    {dt.getDate()}
                  </span>
                  <span className={cn('mt-0.5 size-1.5 rounded-full', hasSession ? (active ? 'bg-white' : 'bg-primary-500') : 'bg-transparent')} />
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-label="Pekan berikutnya"
            onClick={() => changeDate(shift(date, 7))}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-lg font-bold text-sand-500 active:bg-sand-100"
          >
            ›
          </button>
        </div>

        {/* Tanggal terpilih + picker bulan — lompat jauh tanpa panah berkali-kali. */}
        <div className="mb-5 flex items-center justify-center gap-2 lg:justify-start">
          <label className="cursor-pointer">
            <span className="text-sm font-bold text-sand-700">
              {sessions.length ? `${sessions.length} jadwal pada ` : ''}{fmtDateLong(isToday ? today : date)}
              {isToday ? <span className="ml-1.5 rounded-full bg-primary-100 px-2 py-0.5 text-[10px] font-extrabold uppercase text-primary-700">Hari ini</span> : null}
            </span>
            <input
              type="date"
              value={date}
              onChange={(e) => changeDate(e.target.value)}
              className="sr-only"
              aria-label="Pilih tanggal absen"
            />
          </label>
          <select
            value={date.slice(0, 7)}
            onChange={(e) => {
              // Lompat ke bulan lain — tanggal dipertahankan, dijepit ke akhir bulan.
              const [y, m] = parseYm(e.target.value);
              const lastDay = new Date(y, m, 0).getDate();
              const day = Math.min(Number(date.slice(8)), lastDay);
              changeDate(`${e.target.value}-${String(day).padStart(2, '0')}`);
            }}
            className="rounded-lg border border-sand-200 bg-white px-2 py-1 text-xs font-semibold text-sand-600 shadow-sm"
            aria-label="Pilih bulan"
          >
            {monthOptions.map((ym) => (
              <option key={ym} value={ym}>{monthLabel(ym)}</option>
            ))}
          </select>
        </div>

        {/* Daftar sesi — di mobile tampil saat belum memilih; di desktop
            selalu tampil di kolom kiri sebagai panel master. */}
        <div className={cn(classId && 'hidden lg:block')}>
          <>
            {sessions.length === 0 ? (
              <div className="rounded-2xl border border-sand-200 bg-white p-6 text-center shadow-card">
                {!weekData && !schedErr ? (
                  <p className="py-2 text-sm text-sand-400">Memuat jadwal…</p>
                ) : schedErr ? (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wider text-amber-600">Jadwal tidak dapat dimuat</p>
                    <p className="mt-2 text-sm text-amber-700">
                      {schedErr}
                      {schedErr.includes('pegawai')
                        ? ' — hubungi admin agar akun Anda ditautkan ke data pegawai. Anda tetap bisa mengabsen lewat kelas lain di bawah.'
                        : ''}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wider text-sand-400">Tidak ada jadwal</p>
                    <p className="mt-2 text-sm text-sand-500">
                      Tidak ada jadwal mengajar Anda di tanggal ini — lupa absen kemarin? Pilih tanggal lain di strip atas, atau buka <b>kelas lain</b> di bawah.
                    </p>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                {sessions.map((s) => (
                  <button
                    key={s.assignmentId}
                    type="button"
                    onClick={() => pickClass(s.class.id)}
                    className="flex w-full items-center gap-3.5 rounded-2xl border border-sand-200 bg-white p-4 text-left shadow-card transition-colors active:border-primary-300 active:bg-primary-50"
                  >
                    {/* Blok jam ala HP */}
                    <span className="flex w-14 shrink-0 flex-col items-center rounded-xl bg-primary-50 py-1.5">
                      <span className="text-sm font-extrabold text-primary-800">{mm(s.startMinute)}</span>
                      <span className="h-3 w-px bg-primary-200" />
                      <span className="text-[11px] font-bold text-primary-500">{mm(s.endMinute)}</span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-extrabold text-sand-900">{s.subject.name}</span>
                      <span className="mt-0.5 block text-xs font-semibold text-sand-500">
                        {s.class.name}{s.room ? ` · Ruang ${s.room}` : ''}
                      </span>
                    </span>
                    {s.taken ? (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-extrabold uppercase text-emerald-700">✓ Terabsen</span>
                    ) : null}
                    <span aria-hidden className="shrink-0 font-bold text-sand-300">›</span>
                  </button>
                ))}
              </div>
            )}

            {otherClasses.length ? (
              <div className="mt-5">
                <button
                  type="button"
                  onClick={() => setOtherOpen((v) => !v)}
                  aria-expanded={otherOpen}
                  className="flex w-full items-center justify-between rounded-2xl border border-dashed border-sand-300 bg-sand-50 px-4 py-3 text-sm font-semibold text-sand-600"
                >
                  Kelas lain ({otherClasses.length}) — untuk absen cadangan/admin
                  <span aria-hidden className={cn('transition-transform', otherOpen && 'rotate-180')}>▾</span>
                </button>
                {otherOpen ? (
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {otherClasses.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => pickClass(c.id)}
                        className="flex items-center gap-3 rounded-2xl border border-sand-200 bg-white p-3 text-left shadow-card transition-colors active:border-primary-300 active:bg-primary-50"
                      >
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-sand-200 text-xs font-extrabold text-sand-700">
                          {c.name.replace(/\D/g, '') || c.name.slice(0, 2)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm font-bold text-sand-900">{c.name}</span>
                        <span aria-hidden className="text-sand-300">›</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        </div>
        </div>

        {/* Kolom kanan — roster absen. Mobile: hanya saat kelas dipilih;
            desktop: selalu tampil, placeholder sebelum memilih. */}
        <div className={cn(!classId && 'hidden lg:block')}>
        {classId ? (
          <>
            {/* Chip sesi ala HP — pindah kelas tanpa kembali */}
            {sessions.length > 1 || !pickedSession ? (
              <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
                {sessions.map((s) => {
                  const active = s.class.id === classId;
                  return (
                    <button
                      key={s.assignmentId}
                      type="button"
                      onClick={() => pickClass(s.class.id)}
                      className={cn(
                        'flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-extrabold transition-colors',
                        active
                          ? 'border-primary-700 bg-primary-700 text-white shadow-card'
                          : 'border-sand-200 bg-white text-sand-600 active:bg-sand-100',
                      )}
                    >
                      {active ? <span aria-hidden>✓</span> : null}
                      {s.class.name} · {mm(s.startMinute)}
                    </button>
                  );
                })}
                {!pickedSession ? (
                  <span className="flex shrink-0 items-center rounded-xl border border-primary-700 bg-primary-700 px-3.5 py-2.5 text-xs font-extrabold text-white">
                    {pickedName} · cadangan
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Header kelas terpilih */}
            <div className="mb-3 flex items-center gap-3">
              <button
                type="button"
                onClick={() => { setClassId(''); setRows([]); }}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-sand-200 bg-white text-sand-600 shadow-card"
                aria-label="Kembali ke pilihan kelas"
              >
                ‹
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate font-extrabold text-sand-900">
                  {pickedName}
                  {pickedSession ? <span className="font-medium text-sand-500"> · {pickedSession.subject.name}</span> : null}
                </p>
                <p className="text-xs text-sand-500">
                  {rows.length} siswa{taken ? ` · sudah diabsen${takenBy ? ` oleh ${takenBy}` : ''} — simpan lagi untuk revisi` : ''}
                </p>
              </div>
              {taken ? (
                <>
                  <Badge tone="primary">Terabsen</Badge>
                  <button
                    type="button"
                    title="Hapus seluruh absen kelas ini tanggal ini"
                    onClick={async () => {
                      if (!(await confirm(`Hapus absen ${pickedName} tanggal ${fmtDate(date)}? Data bisa diisi ulang.`))) return;
                      setBusy(true);
                      try {
                        await clearClassAttendance(classId, date);
                        pickClass(classId);
                        setNotice('Absen kelas dikosongkan.');
                      } catch (e) { setError(e instanceof ApiError ? e.message : 'Gagal menghapus.'); }
                      finally { setBusy(false); }
                    }}
                    className="shrink-0 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-600 active:bg-red-100"
                  >
                    Reset
                  </button>
                </>
              ) : null}
            </div>

            {loading ? (
              <p className="py-8 text-center text-sm text-sand-500">Memuat daftar siswa…</p>
            ) : rows.length ? (
              <>
                <div className="mb-3 flex items-center gap-2">
                  <Input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari nama / NIS…"
                    className="flex-1"
                  />
                  <button
                    type="button"
                    onClick={() => setRows((rs) => rs.map((s) => ({ ...s, status: 'PRESENT' })))}
                    className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-bold text-emerald-700"
                  >
                    Semua Hadir
                  </button>
                </div>

                {/* Roster ala HP — avatar inisial + tombol H/S/I/A lingkaran besar */}
                <ul className="space-y-1.5 pb-28">
                  {filtered.map((s) => (
                    <li key={s.id} className="rounded-2xl border border-sand-200 bg-white px-3 py-2.5 shadow-card">
                      <div className="flex items-center gap-3">
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-extrabold text-primary-700">
                          {s.name.trim().charAt(0).toUpperCase() || '?'}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold uppercase text-sand-900">{s.name}</p>
                          <p className="text-xs text-sand-500">{s.nis ?? '—'}</p>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          {STATUSES.map((st) => (
                            <button
                              key={st}
                              type="button"
                              title={STATUS_LABEL[st]}
                              onClick={() => setStatus(s.id, st)}
                              className={cn(
                                'flex size-10 items-center justify-center rounded-full border-2 text-sm font-extrabold transition-all',
                                s.status === st
                                  ? STATUS_ACTIVE_CLS[st]
                                  : 'border-sand-200 bg-white text-sand-300 active:bg-sand-100',
                              )}
                            >
                              {STATUS_SHORT[st]}
                            </button>
                          ))}
                          {taken ? (
                            <button
                              type="button"
                              title="Hapus absen siswa ini tanggal ini"
                              onClick={async () => {
                                if (!(await confirm(`Hapus absen ${s.name}?`))) return;
                                try {
                                  await clearClassAttendance(classId, date, s.id);
                                  pickClass(classId);
                                } catch (e) { setError(e instanceof ApiError ? e.message : 'Gagal menghapus.'); }
                              }}
                              className="flex size-10 items-center justify-center rounded-full border-2 border-sand-200 bg-white text-xs font-bold text-sand-300 active:bg-red-50 active:text-red-600"
                            >
                              ✕
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {s.status !== 'PRESENT' ? (
                        <Input
                          value={s.note ?? ''}
                          onChange={(e) => setRows((rs) => rs.map((x) => (x.id === s.id ? { ...x, note: e.target.value } : x)))}
                          placeholder={`Catatan ${STATUS_LABEL[s.status]} (opsional)…`}
                          className="mt-2"
                        />
                      ) : null}
                    </li>
                  ))}
                  {filtered.length === 0 ? (
                    <li className="py-8 text-center text-sm text-sand-500">Tidak ada siswa cocok dengan pencarian.</li>
                  ) : null}
                </ul>

                {/* Bar simpan sticky — tombol besar ala HP di atas bottom-nav */}
                <div className="fixed inset-x-0 bottom-[57px] z-30 border-t border-sand-200 bg-white/95 px-4 py-3 backdrop-blur lg:bottom-0">
                  <div className="mx-auto flex max-w-2xl items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                      {STATUSES.filter((st) => counts[st]).map((st) => (
                        <span key={st} className={cn('rounded-lg px-2 py-1 text-[11px] font-bold text-white', STATUS_ACTIVE_CLS[st])}>
                          {STATUS_LABEL[st]} {counts[st]}
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={save}
                      disabled={busy}
                      className="shrink-0 rounded-2xl bg-primary-600 px-6 py-3.5 text-sm font-extrabold text-white shadow-lg transition active:scale-95 disabled:opacity-60"
                    >
                      {busy ? 'Menyimpan…' : `Simpan Absen ${pickedName}`}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="py-8 text-center text-sm text-sand-500">Tidak ada siswa di kelas ini.</p>
            )}
          </>
        ) : (
          <div className="hidden min-h-72 flex-col items-center justify-center rounded-2xl border border-dashed border-sand-300 bg-sand-50/60 p-8 text-center lg:flex">
            <span aria-hidden className="text-3xl opacity-40">👈</span>
            <p className="mt-2 text-sm font-semibold text-sand-500">Pilih sesi di panel kiri untuk mulai mengabsen.</p>
            <p className="mt-1 text-xs text-sand-400">Tanggal dan jadwal bisa diganti kapan saja tanpa kehilangan isian.</p>
          </div>
        )}
        </div>
        </div>
      </div>
      {dialog}
    </Shell>
  );
}

export default function AbsenKelasPage() {
  return (
    <Suspense>
      <AbsenKelasInner />
    </Suspense>
  );
}
