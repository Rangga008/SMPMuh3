'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button, Field, Input, PasswordInput } from '@smpmuh3/ui';
import { ApiError } from '@/lib/api';
import { loginCbt } from '@/lib/cbt';
import { ExamShell } from '@/components/exam-shell';

export default function CbtLoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Sesi masih hidup (mis. siswa tersesat ke sini sepulang ujian) — jangan
  // tampilkan form login seolah mereka ter-logout; langsung ke dashboard.
  // `checking` menahan render agar form tak sempat terlihat sedetik (flash).
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    try {
      if (sessionStorage.getItem('cbt.login')) {
        router.replace('/dashboard');
        return; // checking tetap true — halaman kosong selama transisi
      }
    } catch { /* abaikan */ }
    setChecking(false);
  }, [router]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const nis = String(f.get('nis')).trim();
    const password = String(f.get('password')).trim();
    try {
      const s = await loginCbt(nis, password);
      // Kredensial disimpan untuk langkah berikutnya (kode ujian dari pengawas).
      sessionStorage.setItem('cbt.login', JSON.stringify({ nis, password, ...s }));
      router.push('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal masuk — periksa NIS & password kartumu.');
    } finally {
      setBusy(false);
    }
  }

  if (checking) {
    return (
      <main className="grid min-h-dvh place-items-center bg-gradient-to-b from-primary-50 via-sand-50 to-sand-100 text-sm text-sand-500">
        Memeriksa sesi…
      </main>
    );
  }

  return (
    <ExamShell
      title="Ujian CBT"
      subtitle="Masuk dengan NIS & password dari kartu peserta"
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="NIS (Nomor Induk Siswa)">
          <Input name="nis" required autoComplete="off" inputMode="numeric" placeholder="contoh: 2024001" />
        </Field>
        <Field label="Password (di kartu peserta)">
          <PasswordInput name="password" required autoComplete="off" placeholder="KPXXXX" className="font-mono tracking-widest uppercase" />
        </Field>
        {error ? (
          <p role="alert" className="rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? 'Memeriksa…' : 'Masuk'}
        </Button>
        <p className="text-center text-xs text-sand-500">
          Kode ujian akan diberikan pengawas di ruang ujian.
        </p>
      </form>
      <div className="mt-5 border-t border-sand-100 pt-4 text-center">
        <p className="text-xs text-sand-500">Peserta umum / calon siswa (tryout)?</p>
        <Link href="/tryout" className="mt-1 inline-block rounded-xl bg-accent-100 px-4 py-2 text-sm font-bold text-accent-800 transition hover:bg-accent-200">
          📝 Kerjakan Tryout Tanpa Akun →
        </Link>
      </div>
    </ExamShell>
  );
}
