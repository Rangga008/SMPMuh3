'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Shell } from '@/components/shell';
import { getMyTeachingWeek, type TeacherSession, type TeachingWeekDay } from '@/lib/api-ops';
import { ApiError } from '@/lib/api';
import { cn } from '@smpmuh3/ui';

// ---- Tanggal — semua di zona waktu LOKAL (pelajaran dari bug UTC di absen-kelas).
const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => isoLocal(new Date());
const parseIso = (iso: string) => new Date(`${iso}T00:00:00`);

const mm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`;
const DOW_FULL = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const DOW_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS_FULL = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const fmtDateLong = (iso: string) => {
  const d = parseIso(iso);
  return `${DOW_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS_FULL[d.getMonth()]} ${d.getFullYear()}`;
};

/** Pecah 'yyyy-mm' — format selalu terjamin dari isoLocal, fallback aman. */
const parseYm = (ym: string): [number, number] => {
  const parts = ym.split('-').map(Number);
  return [parts[0] ?? 1970, parts[1] ?? 1];
};

/** Senin pekan yang memuat tanggal iso. */
const weekStartIso = (iso: string) => {
  const d = parseIso(iso);
  const dow = d.getDay() || 7;
  d.setDate(d.getDate() - (dow - 1));
  return isoLocal(d);
};
const addDays = (iso: string, n: number) => {
  const d = parseIso(iso);
  d.setDate(d.getDate() + n);
  return isoLocal(d);
};

export default function JadwalMengajarPage() {
  const today = todayIso();
  const [selected, setSelected] = useState(today);
  const [month, setMonth] = useState(() => today.slice(0, 7)); // yyyy-mm
  /** Cache pekan: Senin-iso → data/error — SATU request per pekan via my-week
   *  (menggantikan 6× my-today + prefetch per tanggal yang membebani throttle). */
  const [weeks, setWeeks] = useState<Record<string, { days?: TeachingWeekDay[]; error?: string }>>({});
  const [unlinked, setUnlinked] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const inflight = useRef(new Set<string>());

  // Pekan yang memuat tanggal terpilih — pemicu tunggal request jadwal.
  const needWeek = weekStartIso(selected);
  const weekData = weeks[needWeek];
  const loading = !weekData && !unlinked;
  const error = unlinked
    ? 'Akun belum tertaut pegawai.'
    : weekData?.error ?? null;

  const sessions: TeacherSession[] =
    weekData?.days?.find((d) => d.date === selected)?.sessions ?? [];

  /** Pola hari-dalam-minggu untuk titik strip — sah untuk bulan mana pun karena
   *  jadwal berulang mingguan sesuai skema (schedules.day). */
  const dotPattern = useMemo(() => {
    const src = Object.values(weeks).find((w) => w.days)?.days;
    const pat: Record<number, TeacherSession[]> = {};
    if (src) {
      for (const d of src) pat[parseIso(d.date).getDay()] = d.sessions;
    }
    return pat;
  }, [weeks]);

  const ensureWeek = useCallback(
    (w: string, force = false) => {
      if (unlinked) return;
      if (!force && (weeks[w] || inflight.current.has(w))) return;
      inflight.current.add(w);
      getMyTeachingWeek(w)
        .then((r) => setWeeks((ws) => ({ ...ws, [w]: { days: r.days } })))
        .catch((e) => {
          const msg = e instanceof ApiError
            ? /too many/i.test(e.message)
              ? 'Terlalu banyak permintaan ke server dalam semenit terakhir — tunggu ±1 menit lalu muat ulang halaman.'
              : e.message
            : 'Gagal memuat jadwal.';
          if (/tertaut pegawai/i.test(msg)) setUnlinked(true);
          setWeeks((ws) => ({ ...ws, [w]: { error: msg } }));
        })
        .finally(() => inflight.current.delete(w));
    },
    [unlinked, weeks],
  );

  useEffect(() => {
    ensureWeek(needWeek);
  }, [needWeek, ensureWeek]);

  /** Muat ulang — kembali ke hari ini dan segarkan pekannya secara paksa. */
  const load = useCallback(() => {
    const t = todayIso();
    setSelected(t);
    setMonth(t.slice(0, 7));
    ensureWeek(weekStartIso(t), true);
  }, [ensureWeek]);

  const select = (iso: string) => {
    setSelected(iso);
  };

  const setMonthKeep = (ym: string) => {
    setMonth(ym);
    const [y, m] = parseYm(ym);
    const lastDay = new Date(y, m, 0).getDate();
    const day = Math.min(Number(selected.slice(8)), lastDay);
    const iso = `${ym}-${String(day).padStart(2, '0')}`;
    select(iso);
  };

  // Auto-scroll strip ke tanggal terpilih — seperti aplikasi HP.
  useEffect(() => {
    const el = stripRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    el?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [selected]);

  // Daftar tanggal bulan terpilih untuk strip.
  const monthDays = useMemo(() => {
    const [y, m] = parseYm(month);
    const count = new Date(y, m, 0).getDate();
    return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  }, [month]);

  // Opsi bulan: 12 ke belakang s.d. 12 ke depan — seperti aplikasi HP.
  const monthOptions = useMemo(() => {
    const now = new Date();
    const out: string[] = [];
    for (let i = -12; i <= 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      out.push(isoLocal(d).slice(0, 7));
    }
    return out;
  }, []);

  const monthLabel = (ym: string) => {
    const [y, m] = parseYm(ym);
    return `${MONTHS_FULL[m - 1]} ${y}`;
  };

  const totalWeek = useMemo(
    () => Object.values(dotPattern).reduce((a, ss) => a + ss.length, 0),
    [dotPattern],
  );

  return (
    <Shell>
      <div className="mx-auto w-full max-w-2xl px-3 pb-24 pt-4 sm:px-4 lg:max-w-4xl">
        {/* Kepala ala HP — judul + picker bulan + muat ulang */}
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-extrabold text-sand-900">Jadwal Mengajar</h1>
            <p className="text-xs text-sand-500">
              {loading ? 'Memuat…' : totalWeek ? `${totalWeek} sesi per pekan` : 'Jadwal mingguan Anda'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={month}
              onChange={(e) => setMonthKeep(e.target.value)}
              className="rounded-xl border border-sand-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-sand-700 shadow-sm"
              aria-label="Pilih bulan"
            >
              {monthOptions.map((ym) => (
                <option key={ym} value={ym}>{monthLabel(ym)}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={load}
              className="rounded-xl border border-sand-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-sand-600 shadow-sm hover:bg-sand-50"
              title="Muat ulang"
            >
              ↻
            </button>
          </div>
        </div>

        {/* Strip tanggal sebulan penuh — geser horizontal ala HP */}
        <div
          ref={stripRef}
          className="mt-3 flex gap-2 overflow-x-auto rounded-2xl border border-sand-200 bg-sand-50/60 px-2 py-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {monthDays.map((iso) => {
            const d = parseIso(iso);
            const isSel = iso === selected;
            const isToday = iso === today;
            const has = (dotPattern[d.getDay()] ?? []).length > 0;
            const sunday = d.getDay() === 0;
            return (
              <button
                key={iso}
                type="button"
                data-selected={isSel || undefined}
                onClick={() => select(iso)}
                className={cn(
                  'flex w-12 shrink-0 flex-col items-center rounded-xl border py-1.5 transition',
                  isSel
                    ? 'border-primary-600 bg-primary-600 text-white shadow-md shadow-primary-600/30'
                    : isToday
                      ? 'border-primary-400 bg-white text-sand-800'
                      : 'border-sand-200 bg-white text-sand-700 hover:border-primary-300',
                )}
              >
                <span className={cn('text-[10px] font-medium', isSel ? 'text-white/80' : 'text-sand-400')}>
                  {DOW_SHORT[d.getDay()]}
                </span>
                <span
                  className={cn(
                    'text-base font-extrabold leading-5',
                    sunday && !isSel ? 'text-red-400' : undefined,
                  )}
                >
                  {d.getDate()}
                </span>
                <span
                  className={cn(
                    'mt-0.5 h-1.5 w-1.5 rounded-full',
                    has ? (isSel ? 'bg-white' : 'bg-primary-500') : 'bg-transparent',
                  )}
                />
              </button>
            );
          })}
        </div>

        {/* Detail tanggal terpilih */}
        <div className="mt-4">
          {error ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center">
              <p className="text-xs font-bold uppercase tracking-wider text-amber-600">Jadwal tidak dapat dimuat</p>
              <p className="mt-1.5 text-sm text-amber-700">
                {error}
                {error.includes('pegawai') ? ' — hubungi admin agar akun Anda ditautkan ke data pegawai.' : ''}
              </p>
              <button
                type="button"
                onClick={load}
                className="mt-3 rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700"
              >
                Coba lagi
              </button>
            </div>
          ) : loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-2xl border border-sand-200 bg-sand-100/70" />
              ))}
            </div>
          ) : (
            <>
              <p className="text-xs font-semibold text-sand-500">
                {sessions.length
                  ? `${sessions.length} jadwal pada ${fmtDateLong(selected)}`
                  : `Tidak ada jadwal pada ${fmtDateLong(selected)}`}
              </p>
              {sessions.length === 0 ? (
                <div className="mt-8 flex flex-col items-center py-10 text-center">
                  <span className="text-4xl opacity-30">🗓</span>
                  <p className="mt-2 text-sm text-sand-400">Hari ini kosong — tidak ada sesi mengajar.</p>
                </div>
              ) : (
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  {sessions.map((s, i) => (
                    <SessionCard key={`${s.assignmentId}-${s.startMinute}-${i}`} session={s} date={selected} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Shell>
  );
}

/** Kartu satu sesi — timeline jam vertikal di kiri (mulai→selesai) + detail +
 *  shortcut Absen/Tinjau langsung ke absen kelas tanggal tsb. Persis pola aplikasi HP. */
function SessionCard({ session, date }: { session: TeacherSession; date: string }) {
  const href = `/absen-kelas?date=${date}&kelas=${session.class.id}`;
  return (
    <div className="flex items-stretch gap-3 rounded-2xl border border-sand-200 bg-white p-3.5 shadow-card">
      {/* Timeline jam vertikal — seperti referensi KBM di HP */}
      <div className="flex w-12 shrink-0 flex-col items-center">
        <span className="rounded-lg bg-primary-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
          {mm(session.startMinute)}
        </span>
        <span className="my-0.5 w-0.5 flex-1 rounded bg-primary-200" />
        <span className="rounded-lg border border-sand-200 bg-sand-50 px-1.5 py-0.5 text-[11px] font-bold text-sand-600">
          {mm(session.endMinute)}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-extrabold text-sand-900">{session.subject.name}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-sand-600">
          <span className="inline-flex items-center gap-1 font-semibold">
            <span aria-hidden>👥</span>
            {session.class.name}
          </span>
          {session.room ? (
            <span className="inline-flex items-center gap-1">
              <span aria-hidden>🚪</span>
              {session.room}
            </span>
          ) : null}
        </div>
      </div>
      {/* Shortcut absen per kelas — hijau 'Tinjau' bila tanggal tsb sudah terabsen */}
      <div className="flex items-center">
        <Link
          href={href}
          className={cn(
            'inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-bold transition',
            session.taken
              ? 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700'
              : 'bg-primary-50 text-primary-700 ring-1 ring-inset ring-primary-200 hover:bg-primary-100',
          )}
        >
          {session.taken ? (
            <>
              <span aria-hidden>✓</span> Tinjau
            </>
          ) : (
            'Absen'
          )}
        </Link>
      </div>
    </div>
  );
}
