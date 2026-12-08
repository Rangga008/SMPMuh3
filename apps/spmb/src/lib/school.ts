/**
 * Profil sekolah publik — diambil dari API (dikelola admin via
 * Pengaturan → Profil & Kontak). Fallback: null → pemanggil pakai
 * nilai `spmbConfig` sebagai cadangan.
 */
// Fetch server-side — di Docker, API dijangkau via nama service `api`,
// bukan localhost. API_INTERNAL_URL di-set di compose; di dev pakai
// NEXT_PUBLIC_API_URL (sama-sama localhost).
const API =
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000/api/v1';

export interface SchoolPublic {
  name: string;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  hasLogo: boolean;
  logoVersion?: number;
}

export async function getSchoolPublic(): Promise<SchoolPublic | null> {
  try {
    const res = await fetch(`${API}/school/public`, {
      // no-store: setiap render ISR selalu ambil data terbaru — perubahan
      // nama/kontak/logo admin langsung masuk regen berikutnya.
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: SchoolPublic } | SchoolPublic;
    return 'data' in json && json.data ? json.data : (json as SchoolPublic);
  } catch {
    return null;
  }
}

/**
 * Daftar biaya publik — dari Pengaturan SPMB (admin OP). Fallback null →
 * pemanggil memakai nilai `spmbConfig` sebagai cadangan bila API tak terjangkau.
 * `dsp_dp` tidak dikembalikan ke publik: itu pecahan penagihan internal,
 * bukan komponen biaya terpisah bagi orang tua.
 */
export interface FeePublic {
  key: string;
  label: string;
  amount: number;
  stage?: string | null;
  note?: string | null;
  sortOrder?: number;
}

export async function getFeesPublic(): Promise<FeePublic[] | null> {
  try {
    const res = await fetch(`${API}/fees`, { cache: 'no-store' });
    if (!res.ok) return null;
    const json = (await res.json()) as
      | { data?: (FeePublic & { isActive?: boolean })[] }
      | (FeePublic & { isActive?: boolean })[];
    const rows = ('data' in json && Array.isArray(json.data) ? json.data : json) as (FeePublic & { isActive?: boolean })[];
    if (!Array.isArray(rows) || !rows.length) return null;
    return rows
      .filter((f) => f.isActive !== false && f.key !== 'dsp_dp')
      .sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99) || a.key.localeCompare(b.key));
  } catch {
    return null;
  }
}

// Catatan: <img> logo selalu pakai route same-origin /logo.png (proxy ke
// /school/logo). Mengakses API lintas-origin langsung diblokir header
// Cross-Origin-Resource-Policy: same-origin yang dipasang Helmet.
