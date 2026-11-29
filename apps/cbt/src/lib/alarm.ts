/** Alarm pelanggaran ujian — sirene dua-nada via Web Audio API (tanpa aset).
 *  Browser membatasi audio sebelum ada interaksi pengguna: primeAlarm() wajib
 *  dipanggil dari gesture/klik — di ujian praktis selalu terpenuhi karena
 *  siswa menyentuh halaman jauh sebelum pelanggaran pertama. Semua aman-gagal. */

type AC = typeof AudioContext;
let ctx: AudioContext | null = null;
let osc: OscillatorNode | null = null;
let gain: GainNode | null = null;
let toneTimer: ReturnType<typeof setInterval> | null = null;

/** Buka/aktifkan AudioContext — idempoten, panggil dari interaksi pengguna. */
export function primeAlarm(): void {
  try {
    if (!ctx) {
      const Ctor: AC | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: AC }).webkitAudioContext;
      if (!Ctor) return;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    /* perangkat tanpa audio — abaikan */
  }
}

/** Sirene dua-nada berulang (tinggi-rendah) — pola sama seperti aplikasi HP. */
export function startAlarm(): void {
  try {
    primeAlarm();
    if (!ctx || osc) return; // sudah berbunyi
    osc = ctx.createOscillator();
    gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    // Volume moderat — cukup membuat jera & terdengar pengawas, tidak memekakkan.
    gain.gain.value = 0.05;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    let high = false;
    toneTimer = setInterval(() => {
      high = !high;
      try {
        osc?.frequency.setValueAtTime(high ? 880 : 659, ctx?.currentTime ?? 0);
      } catch {
        /* abaikan */
      }
    }, 380);
  } catch {
    /* abaikan */
  }
  try {
    navigator.vibrate?.([350, 120, 350]);
  } catch {
    /* getaran opsional */
  }
}

export function stopAlarm(): void {
  try {
    if (toneTimer) {
      clearInterval(toneTimer);
      toneTimer = null;
    }
    if (osc) {
      try {
        osc.stop();
      } catch {
        /* abaikan */
      }
      osc.disconnect();
      osc = null;
    }
    if (gain) {
      gain.disconnect();
      gain = null;
    }
  } catch {
    /* abaikan */
  }
}
