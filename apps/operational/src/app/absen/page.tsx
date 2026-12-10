'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Field, Input, Modal, Select } from '@smpmuh3/ui';
import { Shell } from '@/components/shell';
import {
  cancelMyLeave,
  getMyAttendance,
  myLeaveRequests,
  selfiePunch,
  submitLeave,
  type AttendanceDayRow,
  type LeaveRequestView,
  type MyAttendance,
} from '@/lib/api';
import { cn } from '@smpmuh3/ui';

const fmtTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
    : '—';
const STATUS_BADGE: Record<string, 'primary' | 'accent' | 'neutral' | 'danger'> = {
  HADIR: 'primary', TELAT: 'accent', IZIN: 'neutral', SAKIT: 'neutral', ALPHA: 'danger',
};
const LEAVE_BADGE: Record<LeaveRequestView['status'], 'primary' | 'accent' | 'neutral' | 'danger'> = {
  PENDING: 'accent', APPROVED: 'primary', REJECTED: 'danger', CANCELLED: 'neutral',
};
const LEAVE_LABEL: Record<LeaveRequestView['status'], string> = {
  PENDING: 'Menunggu', APPROVED: 'Disetujui', REJECTED: 'Ditolak', CANCELLED: 'Dibatalkan',
};
const LEAVE_CAT: Record<LeaveRequestView['category'], string> = {
  SAKIT: 'Sakit', DINAS: 'Dinas', WORKSHOP: 'Workshop', LAINNYA: 'Lainnya',
};
const fmtDate = (iso: string) =>
  new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
const DOW = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const DOW_FULL = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const minToHHMM = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const thisMonth = () =>
  `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;

/** Warna teks status di sel kalender — mengikuti aplikasi HP. */
const STATUS_TEXT: Record<string, string> = {
  HADIR: 'text-emerald-700',
  TELAT: 'text-amber-700',
  IZIN: 'text-sky-700',
  SAKIT: 'text-sky-700',
  ALPHA: 'text-red-700',
};

/** Absen pegawai — selfie + geolokasi, kalender bulanan + jadwal shift.
 *  Mobile: kolom tunggal ala aplikasi. Desktop (lg+): dua kolom — status &
 *  izin di kiri (sticky), kalender & riwayat di kanan memakai lebar layar. */
export default function AbsenPage() {
  const [data, setData] = useState<MyAttendance | null>(null);
  const [err, setErr] = useState('');
  const [month, setMonth] = useState(thisMonth());
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camOn, setCamOn] = useState(false);
  const [pending, setPending] = useState<0 | 1 | null>(null);
  const [shot, setShot] = useState<{ url: string; blob: Blob } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaveKind, setLeaveKind] = useState<'FULL' | 'PARTIAL'>('FULL');
  const [leaves, setLeaves] = useState<LeaveRequestView[]>([]);

  const load = useCallback(() => {
    getMyAttendance(month).then(setData).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    myLeaveRequests().then(setLeaves).catch(() => {});
  }, [month]);
  useEffect(load, [load]);

  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  const startCam = async (inOut: 0 | 1) => {
    setErr(''); setMsg(''); setPending(inOut);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      streamRef.current = stream;
      setCamOn(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 50);
    } catch {
      setErr('Kamera tidak tersedia / izin ditolak — aktifkan izin kamera di browser.');
      setPending(null);
    }
  };
  const stopCam = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamOn(false);
    setPending(null);
    setShot((s) => {
      if (s) URL.revokeObjectURL(s.url);
      return null;
    });
  };

  /** Jepret ke preview dulu — pegawai bisa lihat/ulangi sebelum dikirim. */
  const snapPhoto = async () => {
    if (pending == null || !videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) {
      setErr('Gagal mengambil foto — coba lagi.');
      return;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamOn(false);
    setShot({ url: URL.createObjectURL(blob), blob });
  };

  const retake = () => {
    setShot((s) => {
      if (s) URL.revokeObjectURL(s.url);
      return null;
    });
    if (pending != null) void startCam(pending);
  };

  /** Lokasi yang andal di semua browser — Safari iOS sering timeout di
   *  high-accuracy GPS, jadi ada fallback akurasi rendah + cache. */
  const getPos = async (): Promise<GeolocationPosition> => {
    const ask = (o: PositionOptions) =>
      new Promise<GeolocationPosition>((ok, no) =>
        navigator.geolocation.getCurrentPosition(ok, no, o));
    try {
      return await ask({ enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
    } catch {
      return ask({ enableHighAccuracy: false, timeout: 20000, maximumAge: 30000 });
    }
  };

  const submit = async () => {
    if (pending == null || !shot) return;
    setBusy(true); setErr('');
    try {
      const pos = await getPos();
      const r = await selfiePunch(pending, pos.coords.latitude, pos.coords.longitude, shot.blob);
      setMsg(
        `Absen ${r.inOut === 0 ? 'MASUK' : 'PULANG'} tercatat ${fmtTime(r.punchedAt)} WIB — jarak ${r.distanceM} m dari sekolah${
          r.attendance?.status ? ` · status ${r.attendance.status}` : ''
        }.`,
      );
      stopCam();
      load();
    } catch (e) {
      setErr(
        e instanceof GeolocationPositionError
          ? 'Lokasi tidak didapat — aktifkan GPS/izin lokasi lalu coba lagi.'
          : e instanceof Error ? e.message : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const alreadyIn = !!data?.today?.checkInAt;
  const alreadyOut = !!data?.today?.checkOutAt;

  // Kalender bulan — gabungan riwayat absen + shift kerja per hari.
  const byDate = new Map<string, AttendanceDayRow>(
    (data?.rows ?? []).map((r) => [String(r.date).slice(0, 10), r]),
  );
  const [y, mo] = month.split('-').map(Number);
  const daysInMonth = new Date(y!, mo!, 0).getDate();
  const firstDow = new Date(Date.UTC(y!, mo! - 1, 1)).getUTCDay();
  const offset = (firstDow + 6) % 7;
  const cells: (number | null)[] = [
    ...Array<null>(offset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const shiftFor = (dow: number) => {
    const s = data?.shifts ?? [];
    return s.find((x) => x.dayOfWeek === dow)?.shift ?? s.find((x) => x.dayOfWeek === -1)?.shift ?? null;
  };
  const todayIso = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`;
  const todayShift = shiftFor(new Date().getDay());
  const lateTotal = (data?.rows ?? []).reduce((s, r) => s + (r.lateMinutes || 0), 0);
  const hadirCount = (data?.rows ?? []).filter((r) => r.status === 'HADIR' || r.status === 'TELAT').length;

  return (
    <Shell>
      <div className="mx-auto w-full max-w-xl px-1 pb-24 sm:px-0 lg:max-w-5xl">
        {/* Kepala sederhana ala HP */}
        <div className="pt-1">
          <h1 className="text-lg font-extrabold text-sand-900">Absen Saya</h1>
          <p className="text-xs text-sand-500">Selfie + lokasi — absen hanya sah bila Anda berada di radius sekolah</p>
        </div>

        {err ? (
          /tertaut/i.test(err) ? (
            <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-center">
              <p className="text-xs font-bold uppercase tracking-wider text-amber-600">Absen personal tidak tersedia</p>
              <p className="mt-1.5 text-sm text-amber-700">
                Akun ini belum tertaut ke data pegawai — hubungi admin agar akun Anda ditautkan.
                Halaman ini hanya bisa dipakai oleh akun guru/pegawai yang sudah tertaut.
              </p>
            </div>
          ) : (
            <div className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{err}</div>
          )
        ) : null}
        {msg ? (
          <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{msg}</div>
        ) : null}
        {!data && !err && <p className="mt-6 text-center text-sm text-sand-400">Memuat…</p>}

        {data ? (
          <div className="lg:grid lg:grid-cols-[minmax(340px,420px)_1fr] lg:items-start lg:gap-5">
            {/* Kolom kiri — status hari ini + pengajuan izin (sticky di desktop) */}
            <div className="lg:sticky lg:top-4">
              {/* ---- STATUS HARI INI — kartu ringkas ala aplikasi HP ---- */}
              <section className="mt-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-card lg:mt-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Status Hari Ini</p>
                <div className="mt-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-sand-400">Pegawai</p>
                  <p className="text-sm font-bold text-sand-900">
                    {data.employee.name}
                    {data.employee.nip ? <span className="font-medium text-sand-500"> · {data.employee.nip}</span> : null}
                  </p>
                </div>
                <div className="mt-2.5 flex flex-wrap items-end gap-x-6 gap-y-2">
                  <div className="min-w-32">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-sand-400">Jadwal hari ini</p>
                    <p className="text-sm font-semibold text-sand-800">
                      {todayShift ? `${todayShift.name} · ${minToHHMM(todayShift.startMinute)}–${minToHHMM(todayShift.endMinute)}` : 'Jam kerja global'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-sand-400">Masuk</p>
                    <p className="text-base font-extrabold text-sand-900">{fmtTime(data.today?.checkInAt)}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-sand-400">Pulang</p>
                    <p className="text-base font-extrabold text-sand-900">{fmtTime(data.today?.checkOutAt)}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-sand-400">Status</p>
                    {data.today ? (
                      <Badge tone={STATUS_BADGE[data.today.status] ?? 'neutral'}>
                        {data.today.status}{data.today.lateMinutes > 0 ? ` (+${data.today.lateMinutes} mnt)` : ''}
                      </Badge>
                    ) : (
                      <Badge tone="neutral">BELUM ABSEN</Badge>
                    )}
                  </div>
                </div>

                {!data.geo.configured ? (
                  <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                    Lokasi sekolah belum diatur — hubungi bidang Kurikulum untuk mengisi pengaturan lokasi absen.
                  </p>
                ) : null}

                {/* Tombol besar ramah jempol — aksi utama di atas, selalu terlihat */}
                <div className="mt-3.5 flex gap-2">
                  <button
                    type="button"
                    onClick={() => startCam(0)}
                    disabled={busy || !data.geo.configured || alreadyIn}
                    className={cn(
                      'flex-1 rounded-xl px-2 py-2.5 text-xs font-extrabold transition sm:text-sm',
                      alreadyIn
                        ? 'bg-sand-100 text-sand-400'
                        : 'bg-primary-700 text-white shadow-sm hover:bg-primary-800 active:scale-[0.98] disabled:bg-sand-100 disabled:text-sand-400',
                    )}
                  >
                    {alreadyIn ? '✓ Sudah Masuk' : '📸 Absen Masuk'}
                  </button>
                  <button
                    type="button"
                    onClick={() => startCam(1)}
                    disabled={busy || !data.geo.configured || !alreadyIn || alreadyOut}
                    className={cn(
                      'flex-1 rounded-xl px-2 py-2.5 text-xs font-extrabold transition sm:text-sm',
                      alreadyOut
                        ? 'bg-sand-100 text-sand-400'
                        : 'bg-primary-50 text-primary-700 ring-1 ring-inset ring-primary-200 hover:bg-primary-100 active:scale-[0.98] disabled:bg-sand-100 disabled:text-sand-400 disabled:ring-sand-200',
                    )}
                  >
                    {alreadyOut ? '✓ Sudah Pulang' : '📸 Absen Pulang'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      // Sudah absen masuk → praktis untuk "pulang awal"; belum → izin penuh.
                      setLeaveKind(alreadyIn ? 'PARTIAL' : 'FULL');
                      setLeaveOpen(true);
                    }}
                    disabled={busy}
                    className="flex-1 rounded-xl bg-primary-50 px-2 py-2.5 text-xs font-extrabold text-primary-700 ring-1 ring-inset ring-primary-200 transition hover:bg-primary-100 active:scale-[0.98] sm:text-sm"
                  >
                    Ajukan Izin
                  </button>
                </div>
                {!alreadyIn && data.geo.configured ? (
                  <p className="mt-2 text-[11px] text-sand-400">Absen pulang aktif setelah Anda absen masuk.</p>
                ) : null}
              </section>

              {/* ---- PENGAJUAN IZIN ---- */}
              {leaves.length > 0 ? (
                <section className="mt-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-card">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Pengajuan Izin Saya</p>
                  <ul className="mt-1 divide-y divide-sand-100">
                    {leaves.map((l) => (
                      <li key={l.id} className="flex items-center gap-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-sand-800">
                            {LEAVE_CAT[l.category]}
                            {l.partialFromMin != null
                              ? ` · pulang awal ${minToHHMM(l.partialFromMin)}`
                              : l.dateFrom === l.dateTo
                                ? ` · ${fmtDate(l.dateFrom)}`
                                : ` · ${fmtDate(l.dateFrom)}–${fmtDate(l.dateTo)}`}
                          </p>
                          <p className="truncate text-xs text-sand-500">
                            {l.note ?? '—'}
                            {l.status === 'APPROVED' && l.reviewedBy ? ` · oleh ${l.reviewedBy.name}` : ''}
                            {l.status === 'REJECTED' && l.reviewNote ? ` · ${l.reviewNote}` : ''}
                          </p>
                        </div>
                        <Badge tone={LEAVE_BADGE[l.status]}>{LEAVE_LABEL[l.status]}</Badge>
                        {l.status === 'PENDING' ? (
                          <button
                            type="button"
                            className="text-xs font-semibold text-red-600 hover:underline"
                            onClick={() => {
                              cancelMyLeave(l.id)
                                .then(() => { setMsg('Pengajuan dibatalkan.'); load(); })
                                .catch((er) => setErr(er instanceof Error ? er.message : 'Gagal membatalkan.'));
                            }}
                          >
                            Batalkan
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>

            {/* Kolom kanan — kalender + riwayat, melebar memakai layar desktop */}
            <div>
              {/* ---- KALENDER ABSENSI — grid sebulan ala aplikasi HP ---- */}
              <section className="mt-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-card lg:mt-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Kalender Absensi</p>
                  <input
                    type="month"
                    value={month}
                    onChange={(e) => setMonth(e.target.value)}
                    className="rounded-lg border border-sand-200 bg-white px-2 py-1 text-xs font-semibold text-sand-700"
                    aria-label="Bulan absensi"
                  />
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-sand-600">
                  <span><b className="text-emerald-700">{hadirCount}</b> hari hadir</span>
                  <span aria-hidden className="text-sand-300">·</span>
                  <span><b className="text-amber-700">{lateTotal}</b> menit telat (akumulasi)</span>
                </div>
                {(data.shifts ?? []).length > 0 ? (
                  <p className="mt-1 text-[10px] leading-relaxed text-sand-400">
                    Shift: {(data.shifts ?? []).map((s) => `${s.shift.name} (${s.dayOfWeek === -1 ? 'tiap hari' : DOW_FULL[s.dayOfWeek]})`).join(' · ')}
                  </p>
                ) : null}

                <div className="mt-2.5 grid grid-cols-7 gap-1 text-center">
                  {DOW.map((d) => (
                    <p key={d} className="pb-0.5 text-[10px] font-bold uppercase tracking-wider text-sand-400">{d}</p>
                  ))}
                  {cells.map((d, i) => {
                    if (d === null) return <span key={`e${i}`} />;
                    const iso = `${month}-${String(d).padStart(2, '0')}`;
                    const rec = byDate.get(iso);
                    const dow = new Date(Date.UTC(y!, mo! - 1, d)).getUTCDay();
                    const shift = shiftFor(dow);
                    const isToday = iso === todayIso;
                    return (
                      <div
                        key={iso}
                        title={rec?.note ?? (shift ? `${shift.name} ${minToHHMM(shift.startMinute)}–${minToHHMM(shift.endMinute)}` : undefined)}
                        className={cn(
                          'min-h-14 rounded-lg border px-0.5 py-1 text-left lg:min-h-20',
                          isToday ? 'border-primary-500 bg-primary-50 ring-1 ring-primary-300' : 'border-sand-200 bg-white',
                          rec?.status === 'ALPHA' ? 'border-red-200 bg-red-50' : '',
                        )}
                      >
                        <p className={cn('text-[10px] font-bold lg:text-xs', isToday ? 'text-primary-700' : dow === 0 ? 'text-red-400' : 'text-sand-500')}>{d}</p>
                        {rec ? (
                          <div className="mt-0.5 space-y-px">
                            <p className={cn('text-[8px] font-extrabold leading-tight lg:text-[10px]', STATUS_TEXT[rec.status] ?? 'text-sand-600')}>
                              {rec.status}
                            </p>
                            <p className="text-[8px] leading-tight text-sand-600 lg:text-[10px]">
                              {fmtTime(rec.checkInAt)}–{fmtTime(rec.checkOutAt)}
                            </p>
                            {rec.lateMinutes ? (
                              <p className="text-[8px] font-bold leading-tight text-amber-700 lg:text-[10px]">+{rec.lateMinutes} mnt</p>
                            ) : null}
                          </div>
                        ) : shift && dow !== 0 ? (
                          <p className="mt-0.5 text-[8px] leading-tight text-sand-400 lg:text-[10px]">
                            {minToHHMM(shift.startMinute)}–{minToHHMM(shift.endMinute)}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {(data.shifts ?? []).length === 0 ? (
                  <p className="mt-2.5 text-[11px] text-sand-400">
                    Anda memakai jam kerja global — kurikulum bisa memasang shift khusus di Jadwal Kerja → Penugasan Shift.
                  </p>
                ) : null}
              </section>

              {/* ---- RIWAYAT ---- */}
              <section className="mt-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-card">
                <div className="flex items-baseline justify-between">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sand-400">Riwayat Absen</p>
                  <p className="text-[10px] text-sand-400">{(data.rows ?? []).length} catatan bulan ini</p>
                </div>
                {(data.rows ?? []).length === 0 ? (
                  <p className="mt-2 text-sm text-sand-500">Belum ada catatan bulan ini.</p>
                ) : (
                  <ul className="mt-1 divide-y divide-sand-100">
                    {[...(data.rows ?? [])]
                      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
                      .slice(0, 10)
                      .map((r) => {
                        const d = new Date(`${String(r.date).slice(0, 10)}T00:00:00`);
                        return (
                          <li key={String(r.date)} className="flex items-center gap-3 py-2.5">
                            <span className="flex w-11 shrink-0 flex-col items-center rounded-xl bg-sand-50 py-1">
                              <span className="text-base font-extrabold leading-tight text-sand-800">{d.getDate()}</span>
                              <span className="text-[9px] font-bold uppercase text-sand-400">{DOW[d.getDay()]}</span>
                            </span>
                            <span className="min-w-0 flex-1 text-sm font-medium text-sand-800">
                              {fmtTime(r.checkInAt)} — {fmtTime(r.checkOutAt)}
                              {r.lateMinutes ? <span className="ml-1 text-xs font-semibold text-amber-700">telat {r.lateMinutes} mnt</span> : null}
                              {r.note ? <span className="block truncate text-xs font-normal text-sand-500">{r.note}</span> : null}
                            </span>
                            <Badge tone={STATUS_BADGE[r.status] ?? 'neutral'}>{r.status}</Badge>
                          </li>
                        );
                      })}
                  </ul>
                )}
              </section>
            </div>
          </div>
        ) : null}
      </div>

      {/* ---- Modal pengajuan izin ---- */}
      <Modal open={leaveOpen} onClose={() => setLeaveOpen(false)} title="Ajukan Izin">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const date = String(f.get('date'));
            const endDate = String(f.get('endDate') ?? '');
            const category = String(f.get('category')) as 'SAKIT' | 'DINAS' | 'WORKSHOP' | 'LAINNYA';
            const note = String(f.get('note') ?? '').trim();
            const time = String(f.get('leaveFrom') ?? '');
            const [hh, mm] = time.split(':').map(Number);
            const fromMinute = leaveKind === 'PARTIAL' && time ? hh! * 60 + mm! : undefined;
            setBusy(true); setErr('');
            submitLeave({
              date,
              category,
              ...(note ? { note } : {}),
              ...(leaveKind === 'PARTIAL'
                ? { fromMinute: fromMinute ?? 0 }
                : endDate && endDate !== date ? { endDate } : {}),
            })
              .then(() => { setMsg('Pengajuan izin terkirim — menunggu persetujuan piket/kurikulum.'); setLeaveOpen(false); load(); })
              .catch((er) => setErr(er instanceof Error ? er.message : 'Gagal mengajukan izin.'))
              .finally(() => setBusy(false));
          }}
        >
          <Field label="Jenis Izin">
            <Select name="kind" value={leaveKind} onChange={(e) => setLeaveKind(e.target.value as 'FULL' | 'PARTIAL')} required>
              <option value="FULL">Izin penuh (tidak hadir / seharian)</option>
              <option value="PARTIAL">Pulang awal (sudah absen masuk, izin sejak jam tertentu)</option>
            </Select>
          </Field>
          {leaveKind === 'PARTIAL' ? (
            <>
              <Field label="Tanggal"><Input name="date" type="date" required defaultValue={todayIso} /></Field>
              <Field label="Izin sejak pukul (WIB)">
                <Input name="leaveFrom" type="time" required />
              </Field>
              <p className="-mt-1 text-xs text-sand-500">
                Hanya untuk hari yang sudah ada absen masuk — mis. masuk pagi lalu sakit/ada keperluan mendadak.
                Sisa jam setelah waktu ini dihitung izin.
              </p>
            </>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Dari tanggal"><Input name="date" type="date" required defaultValue={todayIso} /></Field>
              <Field label="Sampai (kosong = 1 hari)"><Input name="endDate" type="date" /></Field>
            </div>
          )}
          <Field label="Kategori">
            <Select name="category" required>
              <option value="SAKIT">Sakit</option>
              <option value="DINAS">Dinas</option>
              <option value="WORKSHOP">Workshop/Pelatihan</option>
              <option value="LAINNYA">Lainnya</option>
            </Select>
          </Field>
          <Field label="Keterangan"><Input name="note" placeholder="mis. izin dinas luar ke LPMP" /></Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => setLeaveOpen(false)}>Batal</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Mengirim…' : 'Kirim Pengajuan'}</Button>
          </div>
        </form>
      </Modal>

      {/* ---- Modal kamera selfie — sheet bawah di HP, dialog di desktop ---- */}
      {(camOn || shot) && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl bg-white p-4 shadow-xl sm:rounded-3xl">
            <h3 className="mb-3 font-semibold">
              Selfie Absen {pending === 0 ? 'Masuk' : 'Pulang'}
            </h3>
            {camOn ? (
              <>
                <video ref={videoRef} autoPlay playsInline muted className="aspect-[4/3] w-full rounded-2xl bg-black object-cover" />
                <p className="mt-2 text-xs text-slate-500">
                  Posisikan wajah di tengah kamera, lalu jepret — Anda bisa meninjau foto sebelum dikirim.
                </p>
                <div className="mt-3 flex gap-2">
                  <Button variant="secondary" onClick={stopCam} className="flex-1">Batal</Button>
                  <Button onClick={snapPhoto} className="flex-1">📸 Ambil Foto</Button>
                </div>
              </>
            ) : shot ? (
              <>
                <img src={shot.url} alt="Pratinjau selfie" className="aspect-[4/3] w-full rounded-2xl bg-black object-cover" />
                <p className="mt-2 text-xs text-slate-500">
                  Foto belum terkirim — cek dulu. Lokasi dicatat saat tombol kirim ditekan.
                </p>
                <div className="mt-3 flex gap-2">
                  <Button variant="secondary" onClick={retake} disabled={busy} className="flex-1">↺ Ulangi</Button>
                  <Button onClick={submit} disabled={busy} className="flex-1">
                    {busy ? 'Mengirim…' : '✓ Kirim Absen'}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </Shell>
  );
}
