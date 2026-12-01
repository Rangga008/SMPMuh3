'use client';

import { useState, type ReactNode } from 'react';
import { Button, Modal } from '@smpmuh3/ui';

/**
 * Modal konfirmasi unduh standar — jelaskan isi file sebelum benar-benar
 * mengunduh, sesuai pola yang diminta: pengguna tahu apa yang akan diunduh.
 *
 * ```tsx
 * const { openExport, exportModal } = useExportModal();
 * …
 * <Button onClick={() => openExport({
 *   title: 'Unduh Data Siswa',
 *   items: ['300 siswa aktif', 'Kolom: NIS, nama, kelas, …'],
 *   onConfirm: () => exportStudentsXlsx({}),
 * })}>⬇ Excel</Button>
 * {exportModal}
 * ```
 */
export function useExportModal() {
  const [state, setState] = useState<{
    title: string;
    description?: string;
    items: ReactNode[];
    confirmLabel?: string;
    onConfirm: () => void | Promise<void>;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const openExport = (cfg: NonNullable<typeof state>) => setState(cfg);

  const run = async () => {
    if (!state) return;
    setBusy(true);
    try {
      await state.onConfirm();
      setState(null);
    } finally {
      setBusy(false);
    }
  };

  const exportModal = state ? (
    <Modal open onClose={() => setState(null)} title={state.title} size="md">
      {state.description ? <p className="mb-3 text-xs text-sand-600">{state.description}</p> : null}
      <ul className="mb-5 space-y-1.5 text-xs text-sand-700">
        {state.items.map((it, i) => (
          <li key={i} className="flex gap-2">
            <span className="text-primary-500">•</span>
            <span className="min-w-0 flex-1">{it}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setState(null)}>Batal</Button>
        <Button disabled={busy} onClick={() => void run()}>
          {busy ? 'Mengunduh…' : (state.confirmLabel ?? '⬇ Unduh')}
        </Button>
      </div>
    </Modal>
  ) : null;

  return { openExport, exportModal };
}
