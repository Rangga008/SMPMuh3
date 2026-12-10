'use client';

import { phoneLocal, type PaymentReceipt } from '@/lib/api';

const rupiah = (n: number) => `Rp${n.toLocaleString('id-ID')}`;
const fmtDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

/**
 * Tampilan kwitansi pembayaran siswa — kop sekolah, rincian alokasi,
 * tautan kirim via WhatsApp. Dipakai halaman Tagihan & Keuangan Harian.
 */
export function ReceiptView({ receipt }: { receipt: PaymentReceipt }) {
  const parent = receipt.invoice.student?.parent;
  const school = receipt.school;
  const waText = encodeURIComponent(
    `Kwitansi Pembayaran\n${receipt.invoice.number}\na.n. ${receipt.invoice.student?.name ?? ''}\n` +
      receipt.allocations.map((a) => `- ${a.item?.label ?? a.invoice.title}: Rp${a.amount.toLocaleString('id-ID')}`).join('\n') +
      `\nTotal: Rp${receipt.amount.toLocaleString('id-ID')}\nTerima kasih.`,
  );
  return (
    <div className="space-y-4 text-sm">
      <div className="rounded-2xl border border-sand-200 p-4">
        {/* Kop sekolah — sesuai Pengaturan → Profil & Kontak */}
        <div className="mb-4 flex items-center gap-3 border-b-2 border-sand-800 pb-3">
          {school?.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/logo.png" alt="Logo" className="size-12 object-contain" />
          ) : null}
          <div className="flex-1 text-center">
            <p className="text-sm font-extrabold uppercase tracking-wide text-sand-900">{school?.name ?? 'Sekolah'}</p>
            <p className="text-[11px] text-sand-500">
              {school?.address ?? ''}
              {school?.phone ? ` · Telp ${school.phone}` : ''}
            </p>
          </div>
          {school?.logoUrl ? <span className="size-12" /> : null}
        </div>
        <div className="mb-3 flex items-center justify-between">
          <p className="font-bold text-sand-900">
            {receipt.receipts?.[0]?.number ?? receipt.invoice.number}
          </p>
          <p className="text-xs text-sand-500">{fmtDate(receipt.paidAt)}</p>
        </div>
        <p className="mb-3 text-sand-700">
          a.n. <b>{receipt.invoice.student?.name}</b>
          {receipt.invoice.student?.nis ? ` · NIS ${receipt.invoice.student.nis}` : ''}
          {parent?.name ? ` · Ortu: ${parent.name}` : ''}
        </p>
        <ul className="divide-y divide-sand-100 border-y border-sand-200 py-1">
          {receipt.allocations.map((a) => (
            <li key={a.id} className="flex items-center justify-between py-2">
              <span>
                {a.item?.label ?? a.invoice.title}
                {a.invoice.number !== receipt.invoice.number ? (
                  <span className="ml-1 text-xs text-sand-400">({a.invoice.number})</span>
                ) : null}
              </span>
              <span className="font-semibold">{rupiah(a.amount)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex items-center justify-between">
          <span className="text-sand-600">
            {receipt.method ?? 'cash'} · {receipt.cashAccount?.name ?? ''}
          </span>
          <span className="text-lg font-extrabold text-emerald-700">{rupiah(receipt.amount)}</span>
        </div>
      </div>
      {parent?.phone ? (
        <a
          href={`https://wa.me/${parent.phone.replace(/^0/, '62').replace(/\D/g, '')}?text=${waText}`}
          target="_blank"
          rel="noreferrer"
          className="block rounded-xl bg-emerald-600 px-4 py-2.5 text-center text-sm font-bold text-white hover:bg-emerald-700"
        >
          Kirim Kwitansi via WhatsApp ({phoneLocal(parent.phone)})
        </a>
      ) : (
        <p className="text-center text-xs text-sand-500">No. HP ortu tidak tersedia untuk kwitansi WA.</p>
      )}
    </div>
  );
}
