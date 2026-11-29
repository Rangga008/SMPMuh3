'use client';

import Link from 'next/link';
import { DashShell, useCbtLogin } from '@/components/dash-shell';

const fmtDt = (s?: string | null) =>
  s ? new Date(s).toLocaleString('id-ID', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : '—';

/** Beranda — sapaan + menu utama + ringkasan ujian aktif. */
export default function CbtDashboardPage() {
  const login = useCbtLogin();
  if (!login) return null;

  const active = login.exams.filter((e) => e.attemptStatus !== 'SUBMITTED');
  const upcoming = (login.schedule ?? []).filter((e) => e.status !== 'OPEN' && new Date(e.startAt) > new Date());

  return (
    <DashShell title={`Halo, ${login.student.name.split(' ')[0]}!`}>
      <div className="space-y-5">
        <div className="rounded-3xl border border-primary-100 bg-white p-5 shadow-card">
          <p className="text-xs font-bold uppercase tracking-wider text-primary-600">Siswa</p>
          <p className="mt-1 text-xl font-extrabold text-sand-950">{login.student.name}</p>
          <p className="text-sm text-sand-600">{login.student.className} · NIS {login.student.nis ?? '—'}</p>
        </div>

        {active.length ? (
          <div className="rounded-3xl border border-primary-200 bg-primary-50 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-primary-700">Ujian sedang dibuka</p>
            {active.map((ex, i) => (
              <div key={i} className="mt-2 flex items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate font-bold text-sand-900">{ex.title}</p>
                  <p className="text-xs text-sand-500">{ex.subject} · s.d. {fmtDt(ex.endAt)}</p>
                </div>
                <Link href="/dashboard/masuk" className="shrink-0 rounded-xl bg-primary-700 px-4 py-2 text-xs font-bold text-white">
                  Masuk
                </Link>
              </div>
            ))}
          </div>
        ) : null}

        {/* Ringkasan informatif — navigasi pindah halaman HANYA lewat menu
            bawah/atas agar tidak ada shortcut ganda yang membingungkan. */}
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-3xl border border-sand-200 bg-white p-4 shadow-card">
            <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Jadwal akan datang</p>
            <p className="mt-1 text-2xl font-black text-sand-900">{upcoming.length}</p>
            <p className="text-[11px] text-sand-500">ujian terjadwal</p>
          </div>
          <div className="rounded-3xl border border-sand-200 bg-white p-4 shadow-card">
            <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Riwayat</p>
            <p className="mt-1 text-2xl font-black text-sand-900">{(login.history ?? []).length}</p>
            <p className="text-[11px] text-sand-500">ujian selesai</p>
          </div>
        </div>
      </div>
    </DashShell>
  );
}
