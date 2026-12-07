'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button, Field, Input } from '@smpmuh3/ui';
import { ApiError } from '@/lib/api';
import { enterTryout } from '@/lib/cbt';
import { ExamShell } from '@/components/exam-shell';

/** Masuk tryout eksternal — calon siswa/tamu tanpa akun: cukup identitas +
 *  kode dari panitia. Langsung masuk sesi pengerjaan tanpa langkah tambahan. */
export default function TryoutPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      const s = await enterTryout({
        code: String(f.get('code') ?? '').trim(),
        name: String(f.get('name') ?? '').trim(),
        schoolOrigin: String(f.get('school') ?? '').trim() || undefined,
        phone: String(f.get('phone') ?? '').trim(),
      });
      // Tidak ada akun — sesi hidup murni dari token attempt.
      router.push(`/${s.token}/mulai`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal masuk — periksa kembali isianmu.');
      setBusy(false);
    }
  }

  return (
    <ExamShell title="Tryout Online">
      <p className="mb-4 text-sm text-sand-600">
        Untuk peserta <b>umum/calon siswa</b> — bukan siswa SMP. Isi datamu,
        masukkan kode dari panitia, lalu langsung kerjakan sampai selesai.
      </p>
      {error ? <p role="alert" className="mb-3 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p> : null}
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label="Nama lengkap (wajib)">
          <Input name="name" required autoComplete="name" placeholder="Nama sesuai identitas" />
        </Field>
        <Field label="Asal sekolah">
          <Input name="school" placeholder="mis. SDN 1 Bandung" />
        </Field>
        <Field label="Nomor HP / WhatsApp (wajib)">
          <Input name="phone" required inputMode="tel" autoComplete="tel" placeholder="mis. 0812…" />
        </Field>
        <Field label="Kode tryout (wajib)">
          <Input name="code" required autoCapitalize="characters" placeholder="XXXX-XXXX dari panitia"
            className="font-mono tracking-widest uppercase" />
        </Field>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Memeriksa…' : 'Mulai Mengerjakan →'}
        </Button>
      </form>
      <p className="mt-4 text-center text-xs text-sand-400">
        Siswa SMP Muhammadiyah 3? <Link href="/" className="font-bold text-primary-700 hover:underline">Masuk dengan NIS di sini</Link>
      </p>
    </ExamShell>
  );
}
