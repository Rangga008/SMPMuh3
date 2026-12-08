-- Kolom tampilan biaya publik: kapan dibayar, catatan, urutan.
ALTER TABLE "spmb_fees"
  ADD COLUMN IF NOT EXISTS "stage" TEXT,
  ADD COLUMN IF NOT EXISTS "note" TEXT,
  ADD COLUMN IF NOT EXISTS "sort_order" INTEGER NOT NULL DEFAULT 0;

-- Isi nilai awal sesuai rincian resmi PPDB — tetap bisa diubah lewat pengaturan.
UPDATE "spmb_fees" SET "sort_order" = 1, "stage" = 'Saat mendaftar online',
  "note" = 'Wajib sebelum mengisi formulir'
  WHERE "key" IN ('registration', 'pendaftaran');
UPDATE "spmb_fees" SET "sort_order" = 2, "stage" = 'DP sebelum psikotes, lunas saat daftar ulang',
  "note" = 'Dapat diangsur — diskon jalur prestasi berlaku'
  WHERE "key" = 'dsp';
UPDATE "spmb_fees" SET "sort_order" = 3, "stage" = 'Saat daftar ulang di sekolah',
  "note" = 'Hizbul Wathan · Tapak Suci · Olah Raga · Batik Sekolah · Rabu Nyunda · Busana Muslim'
  WHERE "key" = 'seragam';
UPDATE "spmb_fees" SET "sort_order" = 4, "stage" = 'Per bulan setelah diterima',
  "note" = 'Ditagihkan rutin setiap bulan — sudah termasuk biaya asesmen (ASAS & ASAT)'
  WHERE "key" = 'spp';
UPDATE "spmb_fees" SET "sort_order" = 5, "stage" = 'Bagian dari DSP — dibayar sebelum psikotes'
  WHERE "key" = 'dsp_dp';
