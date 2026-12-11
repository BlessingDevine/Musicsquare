// Squaredrum Polish: the processing chain, plain JS so the same code runs live (worklet.js, while you listen)
// and offline (worker.js, to measure and to export). Stereo in, stereo out, sample by sample.
//
// Order: de-clip → de-noise → reso → low tighten → tone match → mud cut → vocal focus → de-fizz → air → punch → warmth
//        → stereo → leveler → output gain / level (to the target loudness) → dry/wet → look-ahead limiter (ceiling dBTP,
//        intersample-aware).
// Dynamic bands are "x + (g − 1)·bandpass(x)": a bell whose depth follows the detector, detected on the mid and
// applied the same to L and R so the stereo image never shifts.

const DB = (x) => 8.685889638 * Math.log(x > 1e-12 ? x : 1e-12);
const LIN = (db) => Math.exp(db * 0.1151292546);

// 4x oversampling taps (windowed sinc) for the limiter's true-peak detector. 32 taps per phase: with the usual 12 it
// read hot, clipped material up to 0.7 dB low against a strict 8x meter (qa: −0.28 dBTP at a −1 ceiling; now −0.85).
const OSN = 32, OSH = OSN / 2;
const OS = (() => {
  const out = [];
  for (let ph = 1; ph < 4; ph++) {
    const t = new Float64Array(OSN);
    for (let k = 0; k < OSN; k++) { const x = k - (OSH - 1) - ph / 4; t[k] = (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / OSH)); }
    out.push(t);
  }
  return out;
})();
const coef = (ms, sr) => (ms <= 0 ? 0 : Math.exp(-1 / ((ms / 1000) * sr)));

export class Biquad {
  constructor() { this.b0 = 1; this.b1 = this.b2 = this.a1 = this.a2 = 0; this.z1 = this.z2 = 0; }
  set(type, f, q, gainDb, sr) {
    f = Math.min(Math.max(f, 10), sr * 0.45);
    const A = Math.pow(10, (gainDb || 0) / 40), w = (2 * Math.PI * f) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    switch (type) {
      case "lp": b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break;
      case "hp": b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break;
      case "bp": b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break; // 0 dB at centre
      case "peak": b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; break;
      case "lowshelf": { const r = 2 * Math.sqrt(A) * al;
        b0 = A * ((A + 1) - (A - 1) * c + r); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - r);
        a0 = (A + 1) + (A - 1) * c + r; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - r; break; }
      case "highshelf": { const r = 2 * Math.sqrt(A) * al;
        b0 = A * ((A + 1) + (A - 1) * c + r); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - r);
        a0 = (A + 1) - (A - 1) * c + r; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - r; break; }
      default: b0 = 1; b1 = b2 = 0; a0 = 1; a1 = a2 = 0;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x) { // transposed direct form II
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  reset() { this.z1 = this.z2 = 0; }
}

/** The loudness standard's two weighting filters (BS.1770 "K-weighting": a shelf that lifts the top, then a high-pass),
 *  designed the way libebur128 and ffmpeg design them, so a LUFS figure here is the figure they give. The textbook
 *  shelf and high-pass used before read 0.04–0.14 LU under ffmpeg (a song set to −14.0 measured −13.9 there).
 *  → [shelf, highpass] */
export function kWeight(sr) {
  const shelf = new Biquad(), hp = new Biquad();
  {
    const K = Math.tan((Math.PI * 1681.974450955533) / sr), Q = 0.7071752369554196, Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
    shelf.b0 = (Vh + (Vb * K) / Q + K * K) / a0; shelf.b1 = (2 * (K * K - Vh)) / a0; shelf.b2 = (Vh - (Vb * K) / Q + K * K) / a0;
    shelf.a1 = (2 * (K * K - 1)) / a0; shelf.a2 = (1 - K / Q + K * K) / a0;
  }
  {
    const K = Math.tan((Math.PI * 38.13547087602444) / sr), Q = 0.5003270373238773, a0 = 1 + K / Q + K * K;
    hp.b0 = 1; hp.b1 = -2; hp.b2 = 1; hp.a1 = (2 * (K * K - 1)) / a0; hp.a2 = (1 - K / Q + K * K) / a0;
  }
  return [shelf, hp];
}

/** Magnitude in dB of a biquad at f (for drawing EQ curves). */
export function biquadDb(bq, f, sr) {
  const w = (2 * Math.PI * f) / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = bq.b0 + bq.b1 * c1 + bq.b2 * c2, ni = -(bq.b1 * s1 + bq.b2 * s2);
  const dr = 1 + bq.a1 * c1 + bq.a2 * c2, di = -(bq.a1 * s1 + bq.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
}

/** Envelope follower on |x| with separate attack/release. */
export class Env {
  constructor() { this.v = 0; this.a = 0; this.r = 0; }
  set(attMs, relMs, sr) { this.a = coef(attMs, sr); this.r = coef(relMs, sr); return this; }
  run(x) { x = Math.abs(x); this.v = x > this.v ? this.a * this.v + (1 - this.a) * x : this.r * this.v + (1 - this.r) * x; return this.v; }
}

/** Smooths a gain (dB) toward its target: attack going down, release coming back. */
class Smooth {
  constructor() { this.v = 0; this.a = 0; this.r = 0; }
  set(attMs, relMs, sr) { this.a = coef(attMs, sr); this.r = coef(relMs, sr); return this; }
  run(t) { const k = t < this.v ? this.a : this.r; this.v = k * this.v + (1 - k) * t; return this.v; }
}

function erfc(x) { // Abramowitz & Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : 2 - y;
}

/** De-clip, one channel. A flat top is 3 or more samples in a row at or above the clip level T (one stray sample under
 *  it doesn't end the run: MP3 blurs flat tops). Each one is rebuilt in three steps:
 *   1. learn how this stretch of the song moves from the samples around it (linear prediction, order 16);
 *   2. fill the flat top with the values that fit that movement best (Janssen's interpolation);
 *   3. lean each value toward "at least as far out as what is there now", the one thing clipping tells us for sure
 *      (the mean of a bell curve cut off at that level), a few rounds. Nothing is ever pulled inward.
 *  It needs to see past the flat top before the top leaves, so everything is delayed by D samples (5 ms).
 *  Scored against known answers (three songs clipped on purpose at three depths, 2026-12-02): 2.7 dB closer to the clean
 *  original as a WAV, 1.7 dB through a 320k MP3, about half of the lost peak height back, never further away.
 *  A plain curve through the edges of each flat top was tried first: it put the height back in the wrong shape and
 *  ended 1–3 dB FURTHER from the original. */
class Declip {
  constructor(sr) {
    const P = (this.P = 16), W = (this.W = 256);
    this.D = Math.max(P + 24, Math.round(0.005 * sr));
    const M = (this.maxM = Math.min(160, this.D - P - 8)); // longer flat tops than this are left as they are
    let N = 1; while (N < this.D + W + 64) N <<= 1;
    this.N = N; this.mask = N - 1;
    this.buf = new Float32Array(N); this.raw = new Float32Array(N);
    this.wb = new Float64Array(W + M + P + 8); this.r = new Float64Array(P + 1); this.a = new Float64Array(P + 1); this.tmp = new Float64Array(P + 1); this.bb = new Float64Array(P + 1);
    this.A = new Float64Array(M * M); this.rhs = new Float64Array(M); this.rk = new Float64Array(M); this.z = new Float64Array(M);
    this.T = Infinity; this.amount = 1;
    this.x0 = 0;      // the untouched sample that left with the last step()
    this.fixed = 0;   // flat tops rebuilt
    this.up = 1;      // how far above T the highest rebuilt top went (a ratio) since the meter last read it
    this.upMax = 1;   // … and overall
    this.reset();
  }
  reset() { this.buf.fill(0); this.raw.fill(0); this.n = 0; this.run = -1; this.sign = 1; this.last = -1; this.pend = -1; this.pendEnd = 0; }
  /** One sample in; the sample from D ago out, rebuilt if it sat in a flat top. */
  step(x) {
    const b = this.buf, m = this.mask, n = this.n, T = this.T;
    b[n & m] = x; this.raw[n & m] = x;
    if (T < 1e6) {
      if (this.run >= 0) {
        if (x * this.sign >= T) this.last = n;
        else if (n - this.last > 1) { if (this.last + 1 - this.run >= 3) { this.pend = this.run; this.pendEnd = this.last + 1; } this.run = -1; }
      }
      if (this.run < 0 && (x >= T || -x >= T)) { this.run = n; this.sign = x > 0 ? 1 : -1; this.last = n; }
      if (this.pend >= 0 && n >= this.pendEnd + this.P) { this.rebuild(this.pend, this.pendEnd); this.pend = -1; }
    } else if (this.run >= 0 || this.pend >= 0) { this.run = -1; this.pend = -1; }
    this.n = n + 1;
    this.x0 = this.raw[(n - this.D) & m];
    return b[(n - this.D) & m];
  }
  rebuild(s, e) {
    const b = this.buf, m = this.mask, n = this.n, M = e - s, P = this.P;
    if (M > this.maxM || s - 3 <= n - this.D) return; // too long, or its start has already left
    const sg = b[s & m] > 0 ? 1 : -1, wb = this.wb, r = this.r, a = this.a, tmp = this.tmp, bb = this.bb;
    // 1. how the song moves around here: autocorrelation of the windowed stretch → prediction coefficients (Levinson)
    const w0 = Math.max(n - this.N + 2, s - this.W), wn = Math.min(n, e + P + 1) - w0;
    let wsum = 0;
    for (let i = 0; i < wn; i++) { const wv = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / wn); wb[i] = b[(w0 + i) & m] * wv; wsum += wv * wv; }
    for (let k = 0; k <= P; k++) { let acc = 0; for (let i = k; i < wn; i++) acc += wb[i] * wb[i - k]; r[k] = acc; }
    if (!(r[0] > 1e-12)) return;
    r[0] *= 1.0003;
    a.fill(0); a[0] = 1;
    let err = r[0];
    for (let i = 1; i <= P; i++) {
      let acc = r[i]; for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
      const k = -acc / err;
      for (let j = 1; j < i; j++) tmp[j] = a[j] + k * a[i - j];
      for (let j = 1; j < i; j++) a[j] = tmp[j];
      a[i] = k; err *= 1 - k * k;
      if (!(err > 0)) return;
    }
    for (let l = 0; l <= P; l++) { let acc = 0; for (let k = 0; k + l <= P; k++) acc += a[k] * a[k + l]; bb[l] = acc; }
    // 2. the best fit for the missing samples: B u = rhs, B[i][j] = bb[|i − j|], rhs from the known samples within P
    const A = this.A, rhs = this.rhs, rk = this.rk, z = this.z;
    for (let i = 0; i < M; i++) {
      let acc = 0; const t = s + i;
      for (let l = -P; l <= P; l++) { const q = t + l; if ((q >= s && q < e) || q > n) continue; acc -= bb[l < 0 ? -l : l] * b[q & m]; }
      rhs[i] = acc; rk[i] = acc;
      for (let j = 0; j < M; j++) { const d = i > j ? i - j : j - i; A[i * M + j] = d <= P ? bb[d] : 0; }
    }
    for (let i = 0; i < M; i++) for (let j = 0; j <= i; j++) { // Cholesky
      let acc = A[i * M + j]; for (let k = 0; k < j; k++) acc -= A[i * M + k] * A[j * M + k];
      if (i === j) { if (!(acc > 1e-12)) return; A[i * M + i] = Math.sqrt(acc); } else A[i * M + j] = acc / A[j * M + j];
    }
    for (let i = 0; i < M; i++) { let acc = rhs[i]; for (let k = 0; k < i; k++) acc -= A[i * M + k] * rhs[k]; rhs[i] = acc / A[i * M + i]; }
    for (let i = M - 1; i >= 0; i--) { let acc = rhs[i]; for (let k = i + 1; k < M; k++) acc -= A[k * M + i] * rhs[k]; rhs[i] = acc / A[i * M + i]; }
    // 3. "at least as far out as it is now": each sample toward the mean of its bell curve cut off at its present value
    const sd = Math.sqrt(Math.max(err / wsum, 1e-14) / bb[0]) * 1.5; // 1.5: tuned; 2 and up overshoots
    for (let i = 0; i < M; i++) z[i] = Math.max(sg * rhs[i], sg * b[(s + i) & m]);
    for (let sw = 0; sw < 4; sw++) for (let i = 0; i < M; i++) {
      let acc = rk[i]; const j0 = i > P ? i - P : 0, j1 = i + P < M ? i + P : M - 1;
      for (let j = j0; j <= j1; j++) if (j !== i) acc -= bb[j > i ? j - i : i - j] * sg * z[j];
      const mu = (sg * acc) / bb[0], c = sg * b[(s + i) & m], al = (c - mu) / sd;
      z[i] = al > 8 ? c + sd / al : al < -8 ? mu : mu + (sd * Math.exp(-0.5 * al * al)) / 2.5066282746 / (0.5 * erfc(al / 1.4142135624));
    }
    const lim = this.T * 2; // never more than 6 dB over the clip level
    let top = 0;
    for (let i = 0; i < M; i++) {
      const x = sg * b[(s + i) & m], h = z[i] > lim ? lim : z[i];
      if (h > x) { b[(s + i) & m] = sg * (x + this.amount * (h - x)); if (h > top) top = h; }
    }
    if (top > 0) { this.fixed++; const u = top / this.T; if (u > this.up) this.up = u; if (u > this.upMax) this.upMax = u; }
  }
}

/** A Fourier transform of size N (a power of two): fft(re, im), in place. Its tables are built once, here, so running
 *  it makes no garbage (it runs on the audio thread). Backwards: the same call with the two arrays swapped,
 *  fft(im, re); that result comes out N times too big. */
export function makeFFT(N) {
  const bits = Math.round(Math.log2(N)), rev = new Uint32Array(N), cs = new Float64Array(N >> 1), sn = new Float64Array(N >> 1);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  for (let i = 0; i < N >> 1; i++) { cs[i] = Math.cos((2 * Math.PI * i) / N); sn[i] = -Math.sin((2 * Math.PI * i) / N); }
  return (re, im) => {
    for (let i = 0; i < N; i++) { const j = rev[i]; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2, step = N >> 1; len <= N; len <<= 1, step >>= 1) {
      const h = len >> 1;
      for (let i = 0; i < N; i += len) for (let k = 0, t = 0; k < h; k++, t += step) {
        const a = i + k, b = a + h, wr = cs[t], wi = sn[t];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  };
}

/** Where a hiss floor is written down: 1/6-octave points from 1 kHz up. The values are dB per Hz, both channels
 *  together, so they mean the same at any sample rate and window size. */
export const NR_F = (() => { const f = []; for (let x = 1000; x < 23000; x *= 2 ** (1 / 6)) f.push(x); return f; })();
// De-noise takes out the hiss's own share of what is there, and no more. Where a pitch reads ρ times the floor (as
// power), hiss lowered by Amount leaves 1 − (1 − a²)/ρ of it (a² = Amount as power): the whole of Amount on hiss
// alone, next to nothing on music. NR_OVER is the margin for the reading itself, which on pure hiss wanders up to
// about 2 dB over the floor: up to there it is hiss alone (the whole cut). The margin is gone again by twice that
// (NR_OVER2, 4 dB): from there on, exactly the hiss's share. From NR_EASE dB over the floor the cut is eased further,
// and NR_HI dB clear of it is music: no cut at all.
// (The first rule here, the whole cut up to 3 dB and a straight line down to nothing at 9, took a quiet song's own
// top end 2 dB under the clean recording: measured 2026-12-02 with hiss planted in a clean song.)
const NR_OVER = 10 ** 0.2, NR_OVER2 = NR_OVER * NR_OVER, NR_EASE = 5, NR_HI = 9, NR_EASED = 10 ** (NR_EASE / 10), NR_CLEAR = 10 ** (NR_HI / 10);
const NR_STEP = 4, NR_GONE = 0.25; // the reading jumps when sound arrives (6 dB up) or has plainly gone (6 dB down); between those it averages

/** Tracking Reso's ear. Works on the spectrum engine's windows (left in the real half, right in the imaginary one), so
 *  the page and the worker hear exactly alike. Each bin's power, both channels, is averaged over ~60 ms (ringing
 *  holds; a hit or a short note doesn't build up), then compared with the bins around it from a 24th to a quarter of
 *  an octave away (dB). prom: how far it stands out; peak: 1 where it is the top of its own little hill. Every played
 *  or sung note is a peak like this, so the page only cuts peaks that stand out further than this song's peaks
 *  usually do (TR_OCT thresholds, learned by the worker). */
export const TR_OCT = [1000, 2000, 4000, 8000, 16000]; // the thresholds are learned per octave around these
export const TR_TOP = 16000;                            // nothing above this is tracked
export const TR_HOLD = 0.35;                            // seconds a spot must keep standing out to count as ringing
export const TR_PCT = 0.99;                             // the line: what this song's held peaks reach 1 % of the time
export class TrackEar {
  constructor(N, sr) {
    const K = (this.K = N >> 1); this.N = N; this.sr = sr;
    this.ps = new Float64Array(K + 1); this.L = new Float64Array(K + 1); this.P = new Float64Array(K + 2);
    this.prom = new Float32Array(K + 1); this.peak = new Uint8Array(K + 1);
    this.hold = new Float32Array(K + 1); // how far this spot has stood out over the last ~third of a second (dB): ringing stays put, notes move on
    this.w1 = new Uint16Array(K + 1); this.w2 = new Uint16Array(K + 1);
    for (let k = 0; k <= K; k++) { const a = Math.max(2, Math.round(k * 0.03)); this.w1[k] = a; this.w2[k] = Math.max(a + 4, Math.round(k * 0.17)); }
    const hop = N / 4 / sr; this.kAvg = Math.exp(-hop / 0.06); this.kUp = Math.exp(-hop / 0.03); this.kHold = Math.exp(-hop / TR_HOLD);
    this.range(1500, TR_TOP);
  }
  /** Track from `from` Hz up to TR_TOP (or near the top of the sample rate). */
  range(from, to = TR_TOP) {
    const K = this.K, bin = this.sr / this.N;
    this.k0 = Math.max(8, Math.round(from / bin)); this.k1 = Math.max(this.k0 + 1, Math.min(K - this.w2[K] - 1, Math.round(Math.min(to, this.sr * 0.45) / bin)));
    this.a = Math.max(1, this.k0 - this.w2[this.k0]); this.b = Math.min(K, this.k1 + this.w2[this.k1]);
  }
  reset() { this.ps.fill(0); this.prom.fill(0); this.peak.fill(0); this.hold.fill(0); }
  /** One transformed window → prom / peak for k0 … k1. */
  hear(re, im) {
    const N = this.N, ps = this.ps, L = this.L, P = this.P, a = this.a, b = this.b, avg = this.kAvg, up = this.kUp;
    let top = 0;
    P[a] = 0;
    for (let k = a; k <= b; k++) {
      const j = N - k, pw = re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j], q = ps[k];
      const s = (ps[k] = (pw > q ? up : avg) * q + (1 - (pw > q ? up : avg)) * pw);
      if (s > top) top = s;
      L[k] = 4.342944819 * Math.log(s + 1e-30); P[k + 1] = P[k] + L[k];
    }
    const floor = 4.342944819 * Math.log(top + 1e-30) - 70; // 70 dB under the loudest bin: nothing there to judge
    const prom = this.prom, peak = this.peak, w1 = this.w1, w2 = this.w2;
    for (let k = this.k0; k <= this.k1; k++) {
      const lk = L[k];
      if (lk < floor) { prom[k] = 0; peak[k] = 0; continue; }
      const i1 = w1[k], i2 = w2[k], lo0 = Math.max(a, k - i2), lo1 = k - i1, hi0 = k + i1, hi1 = Math.min(b, k + i2);
      const n = lo1 - lo0 + 1 + (hi1 - hi0 + 1), base = (P[lo1 + 1] - P[lo0] + P[hi1 + 1] - P[hi0]) / n;
      prom[k] = lk - base;
      peak[k] = lk >= L[k - 1] && lk >= L[k + 1] ? 1 : 0;
    }
    const hold = this.hold, kh = this.kHold;
    for (let k = this.k0; k <= this.k1; k++) { const v = Math.max(0, prom[k - 1], prom[k], prom[k + 1]); hold[k] = kh * hold[k] + (1 - kh) * v; } // (a peak may wander a bin either way)
  }
}

/** De-noise. The song is taken in overlapping windows; each is split into its pitches (FFT), every pitch that sits at
 *  the song's own hiss floor is turned down, and the windows are added back together. The worker learns the floor
 *  from the song's silences (hiss holds perfectly still there; music never does). A pitch carrying music stands well
 *  clear of the floor and passes untouched, so this works where hiss is heard alone: starts, stops, endings, quiet
 *  passages. It does not take out hiss that rides on loud music (nothing can, without the music going with it).
 *  Both channels get the same cut, so the image stays put. Nothing below half of `from` is touched.
 *  A window needs N samples of look-ahead, so everything waits N samples here, on or off. While it is off, or has no
 *  floor to go by, what comes out is exactly what went in. */
class Denoise {
  constructor(sr) {
    const N = (this.N = sr > 50000 ? 4096 : 2048), K = (this.K = N >> 1);
    this.H = N >> 2; this.sr = sr; this.mask = N - 1; this.fft = makeFFT(N);
    // √Hann going in and again coming out; four windows overlap, and their Hann halves (cover) add up to exactly 1
    this.win = new Float32Array(N); this.wout = new Float32Array(N); this.cover = new Float32Array(N);
    for (let i = 0; i < N; i++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); this.win[i] = Math.sqrt(h); this.wout[i] = Math.sqrt(h) / (2 * N); this.cover[i] = h / 2; }
    this.aL = new Float32Array(N); this.aR = new Float32Array(N); // what came in, the last N samples
    this.xL = new Float32Array(N); this.xR = new Float32Array(N); // the untouched original, kept in step
    this.oL = new Float32Array(N); this.oR = new Float32Array(N); this.oW = new Float32Array(N); // the cleaned windows added up; oW: how much of each sample they cover so far
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.pw = new Float64Array(K + 2);                 // running total of power over the bins
    this.ps = new Float64Array(K + 1);                 // each bin's level, smoothed
    this.g = new Float32Array(K + 1);                  // each bin's cut, dB (≤ 0)
    this.prof = new Float64Array(K + 1).fill(1);       // the floor per bin, in this transform's own units
    this.wt = new Float32Array(K + 1);                 // how much of the cut a bin gets: 0 below from/2, all of it from `from`
    this.full = new Float32Array(K + 1); this.a2 = new Float32Array(K + 1).fill(1); this.sub = new Float32Array(K + 1); // per bin: the whole cut (dB, ≤ 0), the same as power, and the hiss's share to take out
    this.lo = new Uint16Array(K + 1); this.hi = new Uint16Array(K + 1); // each bin's neighbours: ± 3 %, a twelfth of an octave
    for (let k = 0; k <= K; k++) { const h = Math.max(1, Math.round(k * 0.03)); this.lo[k] = Math.max(1, k - h); this.hi[k] = Math.min(K, k + h); }
    const hop = this.H / sr;
    // the level reading: an average over the last moments (45 ms), so steady hiss reads steady. It jumps when sound
    // arrives (8 ms) and when it has plainly gone (6 ms): a drum hit dies far faster than an average falls, which
    // would leave the gap after it uncleaned for up to 0.4 s
    this.kAvg = Math.exp(-hop / 0.045); this.kUp = Math.exp(-hop / 0.008); this.kFall = Math.exp(-hop / 0.006);
    this.kOpen = Math.exp(-hop / 0.003); this.kClose = Math.exp(-hop / 0.12); // the cut: lets go at once (a note's front must not wait for it), comes back over a tenth of a second
    this.active = false; this.amount = 0; this.thr = 0; this.kLo = K; this.kA = K; this.kM0 = K - 1; this.kM1 = K;
    this.quiet = 0; // 40 dB under the whole floor: less than that in a window is no sound at all, so nothing is being lowered
    this.red = 0; // the cut right now, averaged over `from` … 12 kHz (dB)
    this.yl = this.yr = this.dl = this.dr = this.ol = this.or = 0;
    this.pos = 0; this.cnt = 0;
    // Tracking Reso rides the same windows: its ear, each bin's threshold (dB of prominence), its cut (dB, ≤ 0)
    this.tr = new TrackEar(N, sr); this.trOn = false; this.dnOn = false;
    this.trThr = new Float32Array(K + 1); this.trT = new Float32Array(K + 1); this.trG = new Float32Array(K + 1);
    this.trMax = 6; this.trNow = 0; this.trAt = 0; // trNow: the deepest cut right now (dB, ≥ 0), at bin trAt
    this.trOpen = Math.exp(-hop / 0.01); this.trClose = Math.exp(-hop / 0.15);
  }
  reset() { for (const a of [this.aL, this.aR, this.xL, this.xR, this.oL, this.oR, this.oW, this.ps, this.g, this.trG]) a.fill(0); this.tr.reset(); this.pos = 0; this.cnt = 0; this.red = 0; this.trNow = 0; }
  /** Tracking Reso's settings (reso, mode "track"): track = { thr: dB per TR_OCT }, from, depth, sens. */
  setTrack(rs) {
    const on = !!rs && !!rs.on && rs.mode === "track" && rs.depth > 0 && Array.isArray(rs.track?.thr) && rs.track.thr.length === TR_OCT.length;
    if (on) {
      const from = Math.min(Math.max(Number(rs.from) || 1500, 500), this.sr * 0.3), sens = Number(rs.sens) || 0, thr = rs.track.thr, last = TR_OCT.length - 1;
      this.tr.range(from);
      for (let k = 0; k <= this.K; k++) {
        const x = Math.min(last, Math.max(0, Math.log2(((k * this.sr) / this.N) / TR_OCT[0]))), i = Math.min(last - 1, Math.floor(x));
        this.trThr[k] = thr[i] + (thr[i + 1] - thr[i]) * (x - i) - sens; // Sensitivity: acts sooner (+) or later (−)
      }
      this.trMax = Math.min(12, 6 * rs.depth); // Depth 100 % = 6 dB at most on any one peak
      if (!this.trOn) { this.trG.fill(0); this.tr.reset(); }
    } else { this.trNow = 0; this.trG.fill(0); }
    this.trOn = on; this.active = this.dnOn || this.trOn;
  }
  /** dn: the de-noise settings. floor: dB per Hz at NR_F, or null (nothing learned: nothing to do). */
  set(dn) {
    const on = !!dn.on && dn.amount > 0 && Array.isArray(dn.floor) && dn.floor.length === NR_F.length;
    if (on) {
      const N = this.N, K = this.K, sr = this.sr, unit = sr * (N / 2), last = NR_F.length - 1; // a floor of S per Hz reads S · sr · Σwin² per bin here
      const from = Math.min(Math.max(Number(dn.from) || 2000, 500), sr * 0.3), amt = Math.min(24, dn.amount), thr = Number(dn.thresh) || 0;
      for (let k = 1; k <= K; k++) {
        const f = (k * sr) / N, x = Math.min(last, Math.max(0, 6 * Math.log2(f / NR_F[0]))), i = Math.min(last - 1, Math.floor(x));
        this.prof[k] = Math.max(1e-30, Math.pow(10, (dn.floor[i] + (dn.floor[i + 1] - dn.floor[i]) * (x - i) + thr) / 10) * unit); // Threshold moves the line between hiss and music
        const w = (this.wt[k] = Math.min(1, Math.max(0, Math.log2(f / (from / 2))))), a2 = Math.pow(10, (-amt * w) / 10);
        this.full[k] = -amt * w; this.a2[k] = a2; this.sub[k] = 1 - a2;
      }
      let kLo = 1; while (kLo < K && this.wt[kLo] <= 0) kLo++;
      this.kLo = kLo; this.kA = this.lo[kLo];
      let whole = 0; for (let k = this.kA; k <= K; k++) whole += this.prof[k];
      this.quiet = whole * 1e-4;
      this.kM0 = Math.min(K - 1, Math.ceil((from * N) / sr)); this.kM1 = Math.min(K, Math.max(this.kM0 + 1, Math.round((Math.min(12000, sr * 0.42) * N) / sr)));
      if (!this.active) { this.g.fill(0); this.ps.fill(0); }
    } else this.red = 0;
    this.amount = on ? Math.min(24, dn.amount) : 0; this.thr = Number(dn.thresh) || 0; this.dnOn = on; this.active = on || this.trOn;
  }
  /** One sample in: l, r (after de-clip) and xl, xr (the original). Out, N samples later: yl, yr cleaned; dl, dr the
   *  same input left alone (for Listen); ol, or the original. */
  step(l, r, xl, xr) {
    const k = this.pos, dl = this.aL[k], dr = this.aR[k], rest = 1 - this.oW[k]; // rest: the part of this sample no cleaned window covered (all of it while idle)
    this.dl = dl; this.dr = dr; this.ol = this.xL[k]; this.or = this.xR[k];
    this.yl = this.oL[k] + rest * dl; this.yr = this.oR[k] + rest * dr;
    this.oL[k] = 0; this.oR[k] = 0; this.oW[k] = 0;
    this.aL[k] = l; this.aR[k] = r; this.xL[k] = xl; this.xR[k] = xr;
    this.pos = (k + 1) & this.mask;
    if (++this.cnt === this.H) { this.cnt = 0; if (this.active) this.frame(); }
  }
  /** One window: the last N samples → pitches → those at the floor turned down → back → added to the output. */
  frame() {
    const N = this.N, K = this.K, m = this.mask, re = this.re, im = this.im, w = this.win, p0 = this.pos, aL = this.aL, aR = this.aR;
    for (let i = 0; i < N; i++) { const j = (p0 + i) & m; re[i] = aL[j] * w[i]; im[i] = aR[j] * w[i]; } // left in the real half, right in the imaginary one: one transform does both
    this.fft(re, im);
    const pw = this.pw, kA = this.kA, kLo = this.kLo;
    let any = false;
    if (this.dnOn) {
    pw[kA] = 0;
    for (let k = kA; k <= K; k++) { const j = N - k; pw[k + 1] = pw[k] + re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]; } // bin k and its mirror together = both channels' power
    const ps = this.ps, g = this.g, prof = this.prof, full = this.full, a2 = this.a2, sub = this.sub, lo = this.lo, hi = this.hi;
    const avg = this.kAvg, up = this.kUp, fall = this.kFall, open = this.kOpen, close = this.kClose, m0 = this.kM0, m1 = this.kM1;
    let sum = 0;
    for (let k = kLo; k <= K; k++) {
      const a = lo[k], b = hi[k] + 1, pf = (pw[b] - pw[a]) / (b - a);                    // this pitch's level: the average over its close neighbours …
      const q = ps[k], kq = pf > NR_STEP * q ? up : pf < NR_GONE * q ? fall : avg;       // … and over the last moments
      const s = kq * q + (1 - kq) * pf;
      ps[k] = s;
      const rho = s / prof[k];                                                           // how far over the floor (as power)
      let t = 0;
      if (rho <= NR_OVER) t = full[k];                                                   // hiss alone: the whole cut
      else if (rho < NR_CLEAR) {                                                         // hiss under sound: its own share of it
        t = 4.342944819 * Math.log(Math.max(a2[k], 1 - (rho < NR_OVER2 ? (sub[k] * NR_OVER2) / (rho * rho) : sub[k] / rho)));
        if (rho > NR_EASED) t *= (NR_HI - 4.342944819 * Math.log(rho)) / (NR_HI - NR_EASE);
      }
      const gk = t > g[k] ? open * g[k] + (1 - open) * t : close * g[k] + (1 - close) * t;
      g[k] = gk;
      if (k >= m0 && k < m1) sum -= gk;
      if (gk < -0.005) any = true;
    }
    this.red = pw[K + 1] > this.quiet ? sum / (m1 - m0) : 0; // (the meter: a window with no sound in it at all is not hiss being lowered)
    }
    // Tracking Reso: a peak standing out further than this song's peaks usually do loses the extra (up to trMax),
    // with the bins either side of it; the cut comes in over ~10 ms and lets go over ~150 ms
    const trG = this.trG;
    if (this.trOn) {
      const tr = this.tr, prom = tr.prom, peak = tr.peak, thr = this.trThr, T = this.trT, k0 = tr.k0, k1 = tr.k1, mx = this.trMax, op = this.trOpen, cl = this.trClose;
      tr.hear(re, im);
      for (let k = k0 - 2; k <= k1 + 2; k++) T[k] = 0;
      for (let k = k0; k <= k1; k++) {
        if (!peak[k]) continue;
        const ex = Math.min(prom[k], tr.hold[k]) - thr[k]; // it must stand out now and have stood out here for a while
        if (ex <= 0) continue;
        const c = -Math.min(mx, ex);
        if (c < T[k]) T[k] = c;
        if (c < T[k - 1]) T[k - 1] = c; if (c < T[k + 1]) T[k + 1] = c;
        const h = c * 0.5; if (h < T[k - 2]) T[k - 2] = h; if (h < T[k + 2]) T[k + 2] = h;
      }
      let deep = 0, at = 0;
      for (let k = k0 - 2; k <= k1 + 2; k++) {
        const t = T[k], gk = (trG[k] = t < trG[k] ? op * trG[k] + (1 - op) * t : cl * trG[k] + (1 - cl) * t);
        if (gk < -0.005) any = true;
        if (-gk > deep) { deep = -gk; at = k; }
      }
      this.trNow = deep; this.trAt = at;
    }
    if (!any) return;
    const g = this.g, dnOn = this.dnOn, trOn = this.trOn;
    for (let k = 1; k <= K; k++) {
      const gk = (dnOn ? g[k] : 0) + (trOn ? trG[k] : 0);
      if (gk < -0.005) { const c = Math.exp(gk * 0.1151292546), j = N - k; re[k] *= c; im[k] *= c; if (j !== k) { re[j] *= c; im[j] *= c; } }
    } // nothing turned down in this window: it passes as it came (step() fills in whatever no cleaned window covers)
    this.fft(im, re); // and back: the same transform with the halves swapped
    const oL = this.oL, oR = this.oR, oW = this.oW, wo = this.wout, cv = this.cover;
    for (let i = 0; i < N; i++) { const j = (p0 + i) & m; oL[j] += re[i] * wo[i]; oR[j] += im[i] * wo[i]; oW[j] += cv[i]; }
  }
}

export const RESO_MAX = 5;                // at most this many ringing frequencies per song
const RESO_DET_Q = 14, RESO_WIDE_Q = 1.4; // reso's ear: a narrow band against the octave around it
const RESO_STEP = 8;                      // the cut is worked out every 8th sample (it moves over tens of milliseconds)

/** Reso's ear for one frequency: a narrow band and the octave around it, each followed by an envelope. How far the
 *  narrow one stands above the wide one is how much that frequency rings right now: about −9 dB on an even spread of
 *  sound, toward 0 when one tone carries the octave. The worker listens with the same thing to set the thresholds. */
export class RingDet {
  constructor() { this.n = new Biquad(); this.w = new Biquad(); this.eN = new Env(); this.eW = new Env(); this.b = 0; }
  set(f, sr) { this.n.set("bp", f, RESO_DET_Q, 0, sr); this.w.set("bp", f, RESO_WIDE_Q, 0, sr); this.eN.set(8, 90, sr); this.eW.set(8, 90, sr); return this; }
  /** m: one sample of the mid → the narrow band's level (the wide band's is left in .b) */
  run(m) { this.b = this.eW.run(this.w.run(m)); return this.eN.run(this.n.run(m)); }
  reset() { this.n.reset(); this.w.reset(); this.eN.v = 0; this.eW.v = 0; this.b = 0; }
}

export const TONE_BANDS = [40, 80, 160, 315, 630, 1250, 2500, 5000, 10000, 16000];
// Smart EQ: follows the tone through the song. The worker measures the song's usual balance (smart.ref: each band's
// level, dB, averaged over the main body of the song); the chain listens to the same bands over a few seconds and, when
// a section drifts away from that balance (a late build that turns bright, boxy or hollow), eases each band back. Each
// band is judged on its own (its change against the median change of all bands), so loud bass can't hide the mids.
// Half-octave bands from 250 Hz to 2.5 kHz, where the voice and most instruments live; octaves at the ends.
// Slow (seconds), a dead band so small wobbles are left alone, at most ±max dB, never boosts above 1.2 kHz, and it holds
// still in quiet parts (gate dB under the song's level), so intros, breakdowns and fade-outs keep their own colour.
export const SMART_F = [80, 160, 250, 400, 630, 1000, 1600, 2500, 5000, 10000];
export const SMART_Q = [1.4, 1.4, 2.1, 2.1, 2.1, 2.1, 2.1, 2.1, 1.4, 1.4];    // the ears: an octave or half an octave wide
export const SMART_BQ = [1.0, 1.0, 1.4, 1.4, 1.4, 1.4, 1.4, 1.4, 1.0, 1.0];   // the bells, matched to the spacing
export const SMART_W = [0.5, 0.5, 1, 1, 1, 1, 1, 1, 1, 1];                   // how hard each band is steered: the lows half (drops and fills are the song, not drift)
export const SMART_STEP = 128, SMART_DEAD = 0.5;
/** Each band's drift (dB) from the usual balance: its change against the median change of all bands. */
export function smartDev(lv, ref, out) {
  const d = lv.map((v, b) => v - ref[b]), m = [...d].sort((a, b) => a - b), med = (m[(m.length - 1) >> 1] + m[m.length >> 1]) / 2;
  for (let b = 0; b < d.length; b++) out[b] = d[b] - med;
  return out;
}
export const SMART_ABSENT = 6; // an octave this far under its usual share is an instrument that sat out (a breakdown with no kick): not lifted

export const FIZZ_Q = { narrow: 4, normal: 2, wide: 1 };
/** Holds the low-end cuts back (rs 0.3…1) on a song so full that they would thin it out: boom, mud and the tone cuts
 *  below 1.2 kHz. Values you set yourself (locked: their paths) are left alone. */
export function restrain(p, rs, locked = {}) {
  if (!(rs < 1)) return p;
  if (!("low.boomCut" in locked)) p.low.boomCut *= rs;
  if (!("mud.depth" in locked)) p.mud.depth *= rs;
  p.tone.gains = p.tone.gains.map((g, i) => (g < 0 && TONE_BANDS[i] < 1200 ? g * rs : g));
  return p;
}
/** The top trim's shelf: everything above about 2 kHz, gently. One broad shelf because what it undoes is one uniform
 *  lift (level-matching after the low cuts raises the whole top alike). */
export const TOP_SHELF = { f: 1800, q: 0.6 };
/** Sets the "keep the top steady" trim (dB, 0 … −4) on p; it belongs to the tone module, so off there = off. */
export function withTopTrim(p, trim) { p.tone.top = p.tone.on ? Math.min(0, Math.max(-4, trim || 0)) : 0; return p; }
const PUNCH_BAND = { full: null, low: ["lp", 150, 0.7], snare: ["bp", 900, 0.45], high: ["hp", 4000, 0.7] };
export const CHAR_SCALE = { clean: 0, tape: 0.6, tube: 0.75 };

/** Every setting, in plain units. The page fills these from the auto analysis and your changes. */
export function defaultParams() {
  return {
    // de-clip: a flat top is 3+ samples at or above (peak − depth) dBFS. peak: the song's own highest sample, set by the
    // page from the analysis; null (nothing measured yet) = idle. depth: how far under that peak the clip level sits.
    declip: { on: true, peak: null, depth: 0, amount: 1 },
    // de-noise: floor = the hiss floor the worker learned from the song's silences (dB per Hz at NR_F), null = none
    // found. amount: dB taken off whatever sits at that floor. thresh: moves the line between hiss and music (dB).
    denoise: { on: true, floor: null, amount: 0, thresh: 0, from: 2000 },
    // reso: nodes = the frequencies the worker heard ringing, [{ f, cut, thr, span }]: cut (dB) is what a node takes at
    // most, once its tone stands `span` dB past the ring level `thr`. depth scales every cut; q is the bells' width;
    // sens (dB) has them act sooner (+) or later (−). from: the page takes the worker's tones from this frequency up.
    // mode: "classic" (the bells above) or "track" (Tracking: any peak, anywhere, while it stands out; track.thr = the
    // song's usual peak prominence per TR_OCT octave, learned by the worker)
    reso: { on: true, mode: "classic", track: null, nodes: [], depth: 1, q: 14, sens: 0, from: 1500 },
    low: { on: true, hp: 30, slope: 12, monoBelow: 120, mono: 0.8, boomFreq: 70, boomCut: 2, boomThresh: -12 },
    tone: { on: true, amount: 1, gains: TONE_BANDS.map(() => 0), top: 0 }, // top: the top trim (dB, ≤ 0), set by measuring
    smart: { on: true, amount: 1, max: 3, speed: 6, gate: 10, ref: null, lvl: -30 }, // ref/lvl: measured by the worker
    mud: { on: true, freq: 320, q: 1, depth: 0, thresh: -22, dynamic: true },
    vocal: { on: true, freq: 2700, presence: 0.3, tail: 0, tailRelease: 180 },
    fizz: { on: true, freq: 10200, thresh: -31, max: 4, attack: 1, release: 60, width: "normal", band2: false, freq2: 4500, thresh2: -30, max2: 3 },
    air: { on: true, freq: 12000, air: 0, sparkle: 0, duck: 0.7 },
    punch: { on: true, attack: 0, sustain: 0, band: "full" },
    warmth: { on: true, drive: 0.15, tone: 0, character: "tube" },
    stereo: { on: true, width: 1, stabilize: 0, from: 2500, thresh: 2 },
    level: { on: true, allowance: 2, amount: 1, range: 3, target: -14 },
    // match: "target" = to the target loudness, up or down, with at most `limit` dB of limiting (a song that would need
    // more stops short) · true = as loud as the original, without leaning on the limiter · "full" = as loud as the
    // original · false = no level change. makeup: the gain the worker found for it.
    out: { gain: 0, makeup: 0, match: "target", target: -14, limit: 3, mix: 1, ceiling: -1 },
    listen: null, // "declip" | "denoise" | "reso" | "low" | "mud" | "vocal" | "fizz" | "fizz2": hear only what that module works on
  };
}

export class Chain {
  constructor(sr) {
    this.sr = sr;
    const B = () => new Biquad(), KS = () => kWeight(sr)[0], KH = () => kWeight(sr)[1];
    this.f = {
      hp: [B(), B(), B(), B()], // L1 L2 R1 R2
      monoHp: [B()],
      boomDet: B(), boom: [B(), B()],
      tone: TONE_BANDS.map(() => [B(), B()]), topShelf: [B(), B()],
      smartDet: SMART_F.map(() => B()), smart: SMART_F.map(() => [B(), B()]),
      mudDet: B(), mud: [B(), B()],
      pres: [B()], presBp: B(), // presence on the mid only; presBp: that band alone, for Listen
      fizzDet: B(), fizz: [B(), B()], fizz2Det: B(), fizz2: [B(), B()],
      airShelf: [B(), B()], sparkHp: [B(), B()], sparkOut: [B(), B()],
      punch: [B(), B()], punchDet: B(),
      warmLo: [B(), B()], warmHi: [B(), B()], tapeLp: [B(), B()], satLp: [B(), B()], satOut: [B(), B()],
      sideLp: B(), midHp: B(),
      kShelf: [KS(), KS()], kHp: [KH(), KH()], // the leveler's loudness weighting
      mInS: [KS(), KS()], mInH: [KH(), KH()], mOutS: [KS(), KS()], mOutH: [KH(), KH()], // the live loudness meter's, original and polished
    };
    this.e = {
      boom: new Env(), mud: new Env(), fizz: new Env(), fizz2: new Env(),
      tailFast: new Env(), tailSlow: new Env(), pFast: new Env(), pSlow: new Env(),
      sHi: new Env(), mHi: new Env(),
    };
    this.s = { boom: new Smooth(), mud: new Smooth(), fizz: new Smooth(), fizz2: new Smooth(), tail: new Smooth(), stab: new Smooth(), lev: new Smooth() };
    this.stabBase = 0; this.stabBaseK = coef(2000, sr);
    this.pg = 0; this.pkFast = coef(1, sr); this.pkSlow = coef(20, sr); // punch gain (dB) and its two speeds
    this.levMs = 0; this.levK = coef(400, sr);
    // look-ahead limiter: ~3 ms
    this.L = Math.max(2, Math.round(0.003 * sr));
    const D = this.L + OSH + 1; // + OSH: the true-peak detector looks at the sample in the centre of its taps
    this.dl = new Float32Array(D); this.dr = new Float32Array(D); this.dryL = new Float32Array(D); this.dryR = new Float32Array(D);
    this.dp = 0;
    this.gq = new Float32Array(this.L + 4); this.gqIdx = new Float64Array(this.L + 4); // monotonic deque for the window minimum
    this.qh = 0; this.qt = 0; this.n = 0;
    this.box = new Float32Array(this.L).fill(1); this.boxSum = this.L; this.boxP = 0;
    this.hold = 1; this.limRel = coef(80, sr); this.limMin = 1; // limMin: lowest limiter gain since the meter last read it
    this.hl = new Float64Array(OSN); this.hr = new Float64Array(OSN); this.hp_ = 0; this.hot = 0;
    this.ab = 1; this.abV = 1; this.abK = coef(15, sr); // ab: 1 = polished, 0 = original
    this.fairPol = 1; this.fairOrig = 1; this.fpV = 1; this.foV = 1; // Fair compare: gain (≤ 1) on whichever side is louder
    this.dc = [new Declip(sr), new Declip(sr)]; // de-clip, left and right
    this.dn = new Denoise(sr);                  // de-noise, both channels in one
    // reso: one slot per ringing frequency: its ear, the bell's band on each side, and the cut on its way in and out
    this.rs = Array.from({ length: RESO_MAX }, () => ({ det: new RingDet(), bl: B(), br: B(), sm: new Smooth(), thr: 0, span: 3, cut: 0, g: 0, c: 0 }));
    this.rn = 0; this.rc = 0; this.resoNow = 0; // resoNow: the deepest cut right now (dB)
    // The front end (de-clip, de-noise, reso) hands on the same signal however the rest of the chain is set. The worker
    // renders a song several times over while it measures, so it keeps the front end's output from the first render
    // (keep: { l, r, i }, i starting at −frontLatency) and starts the later ones from it (pre: { l, r, i }, i from 0).
    // Fed from pre, the chain's only delay is the limiter's, and what goes in is used as the original. Never set live.
    this.keep = null; this.pre = null;
    // live loudness (worklet only: meterOn): mean square per 100 ms, the last 3 s of them, original and polished
    this.meterOn = false; this.lmBlk = Math.round(0.1 * sr); this.lmIn = new Float64Array(30); this.lmOut = new Float64Array(30);
    this.lmI = 0; this.lmO = 0; this.lmC = 0; this.lmP = 0; this.lmFill = 0;
    // smart EQ: each octave's mean square, the gain it aims for, the gain now, the gain the bells were last set to (dB)
    this.sm = { ms: new Float64Array(SMART_F.length), lv: new Float64Array(SMART_F.length), dv: new Float64Array(SMART_F.length), tg: new Float64Array(SMART_F.length), g: new Float64Array(SMART_F.length), set: new Float64Array(SMART_F.length).fill(NaN), c: 0, t: 0, now: 0, ready: false };
    this.stats = null;
    this.setParams(defaultParams());
  }

  get frontLatency() { return this.dc[0].D + this.dn.N; } // de-clip's look-ahead + de-noise's window
  get latency() { return (this.pre ? 0 : this.frontLatency) + this.L + OSH + 1; } // … + the limiter's

  setParams(p) {
    this.p = p;
    const sr = this.sr, f = this.f;
    const clipT = p.declip.on && p.declip.amount > 0 && typeof p.declip.peak === "number" ? LIN(p.declip.peak - p.declip.depth) : Infinity;
    this.dc.forEach((d) => { d.T = clipT; d.amount = Math.min(1, Math.max(0, p.declip.amount)); });
    this.dn.set(p.denoise); this.dn.setTrack(p.reso);
    let rn = 0;
    if (p.reso.on && p.reso.depth > 0 && p.reso.mode !== "track") for (const nd of p.reso.nodes) {
      if (rn === RESO_MAX) break;
      if (!(nd.f > 200 && nd.f < sr * 0.45) || !(nd.cut > 0)) continue;
      const o = this.rs[rn++], q = Math.min(30, Math.max(3, p.reso.q));
      o.det.set(nd.f, sr); o.bl.set("bp", nd.f, q, 0, sr); o.br.set("bp", nd.f, q, 0, sr); o.sm.set(15, 150, sr / RESO_STEP);
      o.thr = nd.thr - (p.reso.sens || 0); o.span = Math.max(1, nd.span); o.cut = Math.min(9, nd.cut * p.reso.depth);
    }
    for (let j = rn; j < RESO_MAX; j++) { const o = this.rs[j]; o.g = 0; o.c = 0; o.sm.v = 0; }
    this.rn = rn; if (!rn) this.resoNow = 0;
    f.hp.forEach((b) => b.set("hp", p.low.hp, 0.707, 0, sr));
    f.monoHp[0].set("hp", p.low.monoBelow, 0.707, 0, sr);
    f.boomDet.set("bp", p.low.boomFreq, 2, 0, sr); f.boom.forEach((b) => b.set("bp", p.low.boomFreq, 2, 0, sr));
    TONE_BANDS.forEach((fc, i) => {
      const g = p.tone.gains[i] * p.tone.amount;
      const type = i === 0 ? "lowshelf" : i === TONE_BANDS.length - 1 ? "highshelf" : "peak";
      f.tone[i].forEach((b) => b.set(type, fc, type === "peak" ? 1.0 : 0.707, g, sr));
    });
    this.toneActive = p.tone.gains.some((g) => Math.abs(g * p.tone.amount) > 0.01);
    f.topShelf.forEach((b) => b.set("highshelf", TOP_SHELF.f, TOP_SHELF.q, p.tone.top ?? 0, sr)); this.topActive = (p.tone.top ?? 0) < -0.01;
    const sp = p.smart ?? {};
    this.smartActive = !!sp.on && sp.amount > 0 && Array.isArray(sp.ref) && sp.ref.length === SMART_F.length;
    SMART_F.forEach((fc, i) => f.smartDet[i].set("bp", fc, SMART_Q[i], 0, sr));
    this.smK = coef(Math.max(0.5, sp.speed || 6) * 1000, sr);                          // the ear: an average over `speed` seconds
    this.smG = Math.exp(-SMART_STEP / (Math.max(0.5, sp.speed || 6) * 0.5 * sr));     // the gains glide over half that
    if (!this.smartActive) { this.sm.g.fill(0); this.sm.tg.fill(0); this.sm.now = 0; this.smartBells(true); }
    f.mudDet.set("bp", p.mud.freq, p.mud.q, 0, sr); f.mud.forEach((b) => b.set("bp", p.mud.freq, p.mud.q, 0, sr));
    f.pres[0].set("peak", p.vocal.freq, 1.2, p.vocal.presence, sr); f.presBp.set("bp", p.vocal.freq, 1.2, 0, sr);
    const fq = FIZZ_Q[p.fizz.width] ?? 2;
    f.fizzDet.set("bp", p.fizz.freq, fq, 0, sr); f.fizz.forEach((b) => b.set("bp", p.fizz.freq, fq, 0, sr));
    f.fizz2Det.set("bp", p.fizz.freq2, fq, 0, sr); f.fizz2.forEach((b) => b.set("bp", p.fizz.freq2, fq, 0, sr));
    f.airShelf.forEach((b) => b.set("highshelf", p.air.freq, 0.707, p.air.air, sr));
    f.sparkHp.forEach((b) => b.set("hp", p.air.freq * 0.6, 0.707, 0, sr));
    f.sparkOut.forEach((b) => b.set("hp", p.air.freq, 0.707, 0, sr));
    const pb = PUNCH_BAND[p.punch.band];
    f.punch.forEach((b) => (pb ? b.set(pb[0], pb[1], pb[2], 0, sr) : b.set("none", 1000, 1, 0, sr)));
    // detector: the band's own content, or (Full) the 1–2 kHz attack range, so bass doesn't make the gain wobble
    if (pb) f.punchDet.set(pb[0], pb[1], pb[2], 0, sr); else f.punchDet.set("bp", 1500, 0.5, 0, sr);
    f.warmLo.forEach((b) => b.set("lowshelf", 250, 0.707, -p.warmth.tone / 2, sr));
    f.warmHi.forEach((b) => b.set("highshelf", 2500, 0.707, p.warmth.tone / 2, sr));
    f.tapeLp.forEach((b) => b.set("lp", 3000, 0.6, 0, sr));
    // warmth only saturates below ~1.5 kHz and its harmonics are kept under 4 kHz: no grit or fizz up top
    f.satLp.forEach((b) => b.set("lp", 1500, 0.707, 0, sr));
    f.satOut.forEach((b) => b.set("lp", 4000, 0.707, 0, sr));
    f.sideLp.set("lp", p.stereo.from, 0.707, 0, sr); f.midHp.set("hp", p.stereo.from, 0.707, 0, sr);
    const e = this.e;
    e.boom.set(5, 120, sr); e.mud.set(10, 150, sr);
    e.fizz.set(p.fizz.attack, p.fizz.release, sr); e.fizz2.set(p.fizz.attack, p.fizz.release, sr);
    e.tailFast.set(5, p.vocal.tailRelease, sr); e.tailSlow.set(400, 2500, sr);
    e.pFast.set(0.5, 30, sr); e.pSlow.set(25, 150, sr);
    e.sHi.set(10, 200, sr); e.mHi.set(10, 200, sr);
    const s = this.s;
    s.boom.set(5, 120, sr); s.mud.set(10, 150, sr); s.fizz.set(p.fizz.attack, p.fizz.release, sr); s.fizz2.set(p.fizz.attack, p.fizz.release, sr);
    s.tail.set(30, 120, sr); s.stab.set(30, 300, sr); s.lev.set(300, 1500, sr);
    this.ceil = LIN(p.out.ceiling); this.ceilDet = LIN(p.out.ceiling - 0.25); // the detector aims 0.25 dB under: its 12-tap estimate reads sharp edges a touch low
    this.outGain = LIN(p.out.gain + (p.out.match ? p.out.makeup : 0));
    this.satEff = p.warmth.drive * (CHAR_SCALE[p.warmth.character] ?? 0);
    this.satK = 1 + 5 * p.warmth.drive;
  }

  reset() {
    for (const v of Object.values(this.f)) (Array.isArray(v) ? v.flat() : [v]).forEach((b) => b.reset());
    for (const v of Object.values(this.e)) v.v = 0;
    for (const v of Object.values(this.s)) v.v = 0;
    this.levMs = 0; this.stabBase = 0; this.pg = 0;
    this.dl.fill(0); this.dr.fill(0); this.dryL.fill(0); this.dryR.fill(0); this.dp = 0;
    this.qh = this.qt = 0; this.n = 0; this.box.fill(1); this.boxSum = this.L; this.boxP = 0; this.hold = 1;
    this.hl.fill(0); this.hr.fill(0); this.hp_ = 0; this.hot = 0;
    this.dc.forEach((d) => d.reset());
    this.dn.reset();
    this.rs.forEach((o) => { o.det.reset(); o.bl.reset(); o.br.reset(); o.sm.v = 0; o.g = 0; o.c = 0; }); this.rc = 0; this.resoNow = 0;
    this.lmIn.fill(0); this.lmOut.fill(0); this.lmI = this.lmO = 0; this.lmC = 0; this.lmP = 0; this.lmFill = 0;
    const sm = this.sm; sm.ms.fill(0); sm.tg.fill(0); sm.g.fill(0); sm.c = 0; sm.t = 0; sm.now = 0; sm.ready = false; this.smartBells(true);
  }

  /** Sets the smart EQ's bells to the gains now (only those that moved, unless all). */
  smartBells(all = false) {
    const sm = this.sm, f = this.f;
    for (let b = 0; b < SMART_F.length; b++) {
      const g = sm.g[b];
      if (!all && Math.abs(g - sm.set[b]) < 0.05) continue;
      sm.set[b] = g; f.smart[b][0].set("peak", SMART_F[b], SMART_BQ[b], g, this.sr); f.smart[b][1].set("peak", SMART_F[b], SMART_BQ[b], g, this.sr);
    }
  }

  /** Every SMART_STEP samples: compare each octave's share now with the song's usual share, and steer. */
  smartStep() {
    const sp = this.p.smart, sm = this.sm, ms = sm.ms, ref = sp.ref, st = this.stats;
    let t = 0; for (let b = 0; b < ms.length; b++) t += ms[b];
    const quiet = 10 * Math.log10(t + 1e-20) < sp.lvl - sp.gate; // a quiet part keeps its own colour: hold the gains where they are
    let now = 0, at = 0, cut = 0, cutB = 0, lift = 0, liftB = 0;
    if (!quiet) { for (let b = 0; b < ms.length; b++) sm.lv[b] = 10 * Math.log10(ms[b] + 1e-20); smartDev(sm.lv, ref, sm.dv); }
    for (let b = 0; b < ms.length; b++) {
      if (!quiet) {
        const dev = sm.dv[b], ad = Math.abs(dev), over = ad <= SMART_DEAD ? 0 : ad - (SMART_DEAD * SMART_DEAD) / ad; // past the dead band: nearly all of it (2 dB → 1.9), no jump at the edge
        let g = dev < -SMART_ABSENT ? 0 : -Math.sign(dev) * over * sp.amount * SMART_W[b];
        g = Math.max(-sp.max, Math.min(sp.max, g));
        if (SMART_F[b] > 1200) g = Math.min(0, g); // the top only gets calmer, never brighter
        sm.tg[b] = g;
      }
      sm.g[b] = this.smG * sm.g[b] + (1 - this.smG) * sm.tg[b];
      if (Math.abs(sm.g[b]) > now) { now = Math.abs(sm.g[b]); at = b; }
      if (sm.g[b] < cut) { cut = sm.g[b]; cutB = b; } else if (sm.g[b] > lift) { lift = sm.g[b]; liftB = b; }
    }
    this.smartBells();
    sm.now = now; sm.t += SMART_STEP;
    if (st) { st.smart += now * SMART_STEP; if (now > 1) st.smartBusy += SMART_STEP; if (now > st.smartMax) { st.smartMax = now; st.smartAt = sm.t / this.sr; st.smartF = SMART_F[at]; st.smartG = sm.g[at]; }
      if (-cut > st.smartCut) { st.smartCut = -cut; st.smartCutF = SMART_F[cutB]; st.smartCutAt = sm.t / this.sr; }
      if (lift > st.smartLift) { st.smartLift = lift; st.smartLiftF = SMART_F[liftB]; st.smartLiftAt = sm.t / this.sr; } }
  }

  /** Turn on gathering of what each module did (offline renders). Sums are per sample; divide by n. */
  collect() {
    this.dc.forEach((d) => { d.fixed = 0; d.upMax = 1; });
    this.stats = { n: 0, smart: 0, smartBusy: 0, smartMax: 0, smartAt: 0, smartF: 0, smartG: 0, smartCut: 0, smartCutF: 0, smartCutAt: 0, smartLift: 0, smartLiftF: 0, smartLiftAt: 0, declip: 0, declipMax: 0, noise: 0, noiseMax: 0, noiseOn: 0, reso: 0, resoMax: 0, resoBusy: 0, resoF: 0, resoOct: TR_OCT.map(() => 0), boom: 0, mud: 0, fizz: 0, fizz2: 0, fizzMax: 0, tail: 0, punch: 0, stab: 0, lev: 0, levMax: 0, lim: 0, limMax: 0, limBusy: 0,
      pkHist: new Uint32Array(2048) }; // pkHist: peak level going into the limiter, 512 steps per 1.0 (so the worker can see the headroom)
  }

  sat(x) {
    const k = this.satK;
    if (this.p.warmth.character === "tube") { const b = 0.15, t = Math.tanh(k * b); return (Math.tanh(k * (x + b)) - t) / (k * (1 - t * t)); }
    return Math.tanh(k * x) / k;
  }

  /** inL/inR → outL/outR (same length). Live, out carries the A/B mix; offline, pass ab = 1 and fair = 0. */
  process(inL, inR, outL, outR, pL = null, pR = null) { // pL/pR: the polished signal alone (live spectrum)
    const p = this.p, f = this.f, e = this.e, s = this.s, st = this.stats, listen = p.listen;
    const n = inL.length, cap = this.gq.length, L = this.L, D = L + OSH + 1, dc0 = this.dc[0], dc1 = this.dc[1], dn = this.dn, meter = this.meterOn;
    const keep = this.keep, pre = this.pre;
    for (let i = 0; i < n; i++) {
      let l, r, xl, xr, lis = 0, lisR = 0, haveLis = false;
      if (pre) { // the front end's work on this song, kept from an earlier render
        const j = pre.i++;
        xl = inL[i]; xr = inR[i];
        if (j < pre.l.length) { l = pre.l[j]; r = pre.r[j]; } else l = r = 0;
      } else {
        // --- de-clip: rebuilds flat tops. It looks ahead, so what leaves it is late by its look-ahead (the original too)
        l = dc0.step(inL[i]); r = dc1.step(inR[i]);
        // --- de-noise: turns down what sits at the song's hiss floor. One window later again; xl/xr = the original, delayed the same
        dn.step(l, r, dc0.x0, dc1.x0);
        xl = dn.ol; xr = dn.or;
        if (listen === "declip") { lis = dn.dl - xl; lisR = dn.dr - xr; haveLis = true; }
        else if (listen === "denoise" || (listen === "reso" && dn.trOn)) { lis = dn.dl - dn.yl; lisR = dn.dr - dn.yr; haveLis = true; } // what it takes out
        l = dn.yl; r = dn.yr;
        if (st) { const cut = dn.red; st.noise += cut; if (cut > st.noiseMax) st.noiseMax = cut; if (cut > 1 && cut > dn.amount * 0.5) st.noiseOn++; }
        if (dn.trOn) { // Tracking Reso (it works inside the spectrum engine above)
          const deep = dn.trNow; this.resoNow = deep;
          if (st) {
            st.reso += deep; if (deep > 1) st.resoBusy++;
            if (deep > st.resoMax) { st.resoMax = deep; st.resoF = (dn.trAt * this.sr) / dn.N; }
            if (deep > 0.5) st.resoOct[Math.min(TR_OCT.length - 1, Math.max(0, Math.round(Math.log2((dn.trAt * this.sr) / dn.N / TR_OCT[0]))))] += deep;
          }
        }

        // --- reso: a narrow bell on each frequency that rings. Each one cuts only while its tone stands out of the octave around it
        if (this.rn > 0) {
          const m = (l + r) * 0.5, rs = this.rs, tick = (this.rc = (this.rc + 1) & (RESO_STEP - 1)) === 0, hear = listen === "reso";
          let deep = 0, ringL = 0, ringR = 0;
          for (let j = 0; j < this.rn; j++) {
            const o = rs[j], a = o.det.run(m);
            if (tick) {
              const over = o.det.b > 3e-5 ? DB(a) - DB(o.det.b) - o.thr : 0; // (nothing to judge in silence)
              o.c = -o.sm.run(over > 0 ? -o.cut * Math.min(1, over / o.span) : 0);
              o.g = LIN(-o.c) - 1;
            }
            const bl = o.bl.run(l), br = o.br.run(r);
            l += o.g * bl; r += o.g * br;
            if (hear) { ringL += bl; ringR += br; }
            if (o.c > deep) deep = o.c;
          }
          this.resoNow = deep;
          if (hear) { lis = ringL; lisR = ringR; haveLis = true; }
          if (st) { st.reso += deep; if (deep > st.resoMax) st.resoMax = deep; }
        }
        if (keep) { const j = keep.i++; if (j >= 0 && j < keep.l.length) { keep.l[j] = l; keep.r[j] = r; } }
      }

      // --- smart EQ, its ear: each octave of the mid over the last few seconds (the bells sit after the tone match)
      if (this.smartActive) {
        const sm = this.sm, ms = sm.ms, m = (l + r) * 0.5, k = this.smK, d = f.smartDet;
        if (!sm.ready) { // start from the song's usual balance, so playing from the middle doesn't start with a lurch
          for (let b = 0; b < ms.length; b++) ms[b] = 10 ** (this.p.smart.ref[b] / 10); sm.ready = true;
        }
        for (let b = 0; b < ms.length; b++) { const y = d[b].run(m); ms[b] = k * ms[b] + (1 - k) * y * y; }
        if (++sm.c >= SMART_STEP) { sm.c = 0; this.smartStep(); }
      }

      // --- low tighten: sub high-pass, mono below a frequency, dynamic boom bell
      if (p.low.on) {
        l = f.hp[0].run(l); r = f.hp[2].run(r);
        if (p.low.slope >= 24) { l = f.hp[1].run(l); r = f.hp[3].run(r); }
        const m = (l + r) * 0.5;
        let sd = (l - r) * 0.5;
        const sLow = p.low.mono * (sd - f.monoHp[0].run(sd)); // what Mono takes out: the side below the frequency
        sd -= sLow;
        const over = DB(e.boom.run(f.boomDet.run(m))) - p.low.boomThresh;
        const cut = s.boom.run(over > 0 ? -Math.min(p.low.boomCut, over * 0.66) : 0);
        l = m + sd; r = m - sd;
        const g = LIN(cut) - 1, bl = f.boom[0].run(l), br = f.boom[1].run(r);
        l += g * bl; r += g * br;
        if (listen === "low") { lis = bl + sLow; lisR = br - sLow; haveLis = true; }
        if (st) st.boom -= cut;
      }

      // --- tone match: static EQ toward the target curve
      if (p.tone.on) {
        if (this.toneActive) { const t = f.tone; for (let b = 0; b < t.length; b++) { l = t[b][0].run(l); r = t[b][1].run(r); } }
        if (this.topActive) { l = f.topShelf[0].run(l); r = f.topShelf[1].run(r); } // the top trim
      }
      // --- smart EQ: the octave bells, moving with the song
      if (this.smartActive) { const sb = f.smart; for (let b = 0; b < sb.length; b++) { l = sb[b][0].run(l); r = sb[b][1].run(r); } }

      // --- mud cut: dynamic (or fixed) bell in the low mids
      if (p.mud.on && (p.mud.depth > 0 || listen === "mud")) {
        let cut;
        if (p.mud.dynamic) {
          const over = DB(e.mud.run(f.mudDet.run((l + r) * 0.5))) - p.mud.thresh;
          cut = s.mud.run(over > 0 ? -Math.min(p.mud.depth, over * 0.5) : 0);
        } else cut = -p.mud.depth;
        const g = LIN(cut) - 1, bl = f.mud[0].run(l), br = f.mud[1].run(r);
        l += g * bl; r += g * br;
        if (listen === "mud") { lis = bl; lisR = br; haveLis = true; }
        if (st) st.mud -= cut;
      }

      // --- vocal focus: presence on the mid; tail tamer pulls the side down between phrases
      if (p.vocal.on) {
        const m0 = (l + r) * 0.5;
        let sd = (l - r) * 0.5;
        const m = f.pres[0].run(m0);
        if (listen === "vocal") { lis = lisR = f.presBp.run(m0); haveLis = true; }
        if (p.vocal.tail > 0) {
          const below = DB(e.tailSlow.run(m0)) - DB(e.tailFast.run(m0)) - 6; // past 6 dB under the running level = a gap
          const cut = s.tail.run(below > 0 ? -p.vocal.tail * Math.min(1, below / 10) : 0);
          sd *= LIN(cut);
          if (st) st.tail -= cut;
        }
        l = m + sd; r = m - sd;
      }

      // --- de-fizz: one or two dynamic bands up top
      let fizzNorm = 0;
      if (p.fizz.on) {
        const over = DB(e.fizz.run(f.fizzDet.run((l + r) * 0.5))) - p.fizz.thresh;
        const cut = s.fizz.run(over > 0 ? -Math.min(p.fizz.max, over * 0.75) : 0);
        const g = LIN(cut) - 1, bl = f.fizz[0].run(l), br = f.fizz[1].run(r);
        l += g * bl; r += g * br;
        fizzNorm = p.fizz.max > 0 ? -cut / p.fizz.max : 0;
        if (listen === "fizz") { lis = bl; lisR = br; haveLis = true; }
        if (st) { st.fizz -= cut; if (-cut > st.fizzMax) st.fizzMax = -cut; }
        if (p.fizz.band2) {
          const o2 = DB(e.fizz2.run(f.fizz2Det.run((l + r) * 0.5))) - p.fizz.thresh2;
          const c2 = s.fizz2.run(o2 > 0 ? -Math.min(p.fizz.max2, o2 * 0.75) : 0);
          const g2 = LIN(c2) - 1, b2l = f.fizz2[0].run(l), b2r = f.fizz2[1].run(r);
          l += g2 * b2l; r += g2 * b2r;
          if (listen === "fizz2") { lis = b2l; lisR = b2r; haveLis = true; }
          if (st) st.fizz2 -= c2;
        }
      }

      // --- air: lifts the top (ducks while de-fizz cuts), sparkle adds a little high harmonic shine
      if (p.air.on && (p.air.air !== 0 || p.air.sparkle > 0)) {
        if (p.air.air !== 0) { const k = 1 - p.air.duck * fizzNorm; l += k * (f.airShelf[0].run(l) - l); r += k * (f.airShelf[1].run(r) - r); } // k: how much of the shelf, less while de-fizz cuts
        if (p.air.sparkle > 0) {
          const hl = f.sparkHp[0].run(l), hr = f.sparkHp[1].run(r);
          l += p.air.sparkle * 0.6 * f.sparkOut[0].run(Math.tanh(4 * hl) / 4 - hl * 0.5);
          r += p.air.sparkle * 0.6 * f.sparkOut[1].run(Math.tanh(4 * hr) / 4 - hr * 0.5);
        }
      }

      // --- punch: transient shaper (attack / sustain) on the chosen band
      if (p.punch.on && (p.punch.attack !== 0 || p.punch.sustain !== 0)) {
        const full = !PUNCH_BAND[p.punch.band], d = f.punchDet.run((l + r) * 0.5);
        const diff = DB(e.pFast.run(d)) - DB(e.pSlow.run(d)), up = diff > 0;
        // the hit's front (fast envelope ahead of the slow one): Attack. Its tail (fast one behind, until it has died away): Sustain.
        const target = up ? p.punch.attack * Math.min(1, diff / 6) : p.punch.sustain * Math.min(1, -diff / 6) * Math.max(0, Math.min(1, (diff + 30) / 12));
        const k = up ? this.pkFast : this.pkSlow; // onto a hit within ~1 ms, off it over ~20 ms
        const gDb = (this.pg = k * this.pg + (1 - k) * target);
        const g = LIN(gDb) - 1;
        if (full) { l += g * l; r += g * r; } else { l += g * f.punch[0].run(l); r += g * f.punch[1].run(r); }
        if (st) st.punch += Math.abs(gDb);
      }

      // --- warmth: saturation by character, then a tilt
      if (p.warmth.on) {
        if (this.satEff > 0) {
          const ll = f.satLp[0].run(l), lr = f.satLp[1].run(r); // the low part only
          let dl = this.sat(ll) - ll, dr = this.sat(lr) - lr;   // what saturation adds
          if (p.warmth.character === "tape") { dl = f.tapeLp[0].run(dl); dr = f.tapeLp[1].run(dr); }
          l += this.satEff * f.satOut[0].run(dl); r += this.satEff * f.satOut[1].run(dr);
        }
        if (p.warmth.tone !== 0) { l = f.warmHi[0].run(f.warmLo[0].run(l)); r = f.warmHi[1].run(f.warmLo[1].run(r)); }
      }

      // --- stereo: width above "from", steadies sudden side jumps
      if (p.stereo.on && (p.stereo.width !== 1 || p.stereo.stabilize > 0)) {
        const m = (l + r) * 0.5, sd = (l - r) * 0.5, sLo = f.sideLp.run(sd), sHi = sd - sLo;
        let g = p.stereo.width;
        if (p.stereo.stabilize > 0) {
          const ratio = DB(e.sHi.run(sHi)) - DB(e.mHi.run(f.midHp.run(m)));
          this.stabBase = this.stabBaseK * this.stabBase + (1 - this.stabBaseK) * ratio;
          const over = ratio - this.stabBase - p.stereo.thresh;
          const cut = s.stab.run(over > 0 ? -Math.min(p.stereo.stabilize, over) : 0);
          g *= LIN(cut);
          if (st) st.stab -= cut;
        }
        const s2 = sLo + sHi * g;
        l = m + s2; r = m - s2;
      }

      // --- leveler: turns down passages louder than the song's usual level + allowance
      if (p.level.on && p.level.amount > 0) {
        const kl = f.kShelf[0].run(f.kHp[0].run(l)), kr = f.kShelf[1].run(f.kHp[1].run(r));
        this.levMs = this.levK * this.levMs + (1 - this.levK) * (kl * kl + kr * kr);
        const over = -0.691 + 10 * Math.log10(this.levMs + 1e-12) - (p.level.target + p.level.allowance);
        const cut = s.lev.run(over > 0 ? -Math.min(p.level.range, over) * p.level.amount : 0);
        const g = LIN(cut);
        l *= g; r *= g;
        if (st) { st.lev -= cut; if (-cut > st.levMax) st.levMax = -cut; }
      }

      // --- output gain + level match, dry/wet, listen
      l *= this.outGain; r *= this.outGain;
      if (p.out.mix < 1) { l = xl + p.out.mix * (l - xl); r = xr + p.out.mix * (r - xr); }
      if (haveLis) { l = lis; r = lisR; }

      // --- limiter: 4x oversampled peak around the centre sample, min-hold over the look-ahead, then a box average
      const hl = this.hl, hr = this.hr, hp0 = this.hp_;
      hl[hp0] = l; hr[hp0] = r; this.hp_ = hp0 === OSN - 1 ? 0 : hp0 + 1; // ring: oldest at this.hp_
      const c6 = (hp0 + 1 + OSH) % OSN; // the centre sample
      let pk = Math.max(Math.abs(hl[c6]), Math.abs(hr[c6]));
      // between-sample peaks only matter near the ceiling: skip the taps while nothing within their reach is loud
      // (below 0.35 × ceiling even the worst case, every tap adding up, stays under it)
      if (Math.abs(l) > this.ceilDet * 0.35 || Math.abs(r) > this.ceilDet * 0.35) this.hot = OSN;
      if (this.hot > 0) {
        this.hot--;
        for (let ph = 0; ph < 3; ph++) {
          const t = OS[ph];
          let a = 0, b = 0;
          for (let k = 0, j = this.hp_; k < OSN; k++, j = j === OSN - 1 ? 0 : j + 1) { a += t[k] * hl[j]; b += t[k] * hr[j]; }
          a = a < 0 ? -a : a; b = b < 0 ? -b : b;
          if (a > pk) pk = a; if (b > pk) pk = b;
        }
      }
      const req = pk > this.ceilDet ? this.ceilDet / pk : 1;
      const idx = this.n++;
      while (this.qt !== this.qh && this.gq[(this.qt - 1 + cap) % cap] >= req) this.qt = (this.qt - 1 + cap) % cap;
      this.gq[this.qt] = req; this.gqIdx[this.qt] = idx; this.qt = (this.qt + 1) % cap;
      while (this.gqIdx[this.qh] < idx - L - 2) this.qh = (this.qh + 1) % cap;
      this.hold = Math.min(this.gq[this.qh], this.limRel * this.hold + (1 - this.limRel));
      this.boxSum += this.hold - this.box[this.boxP]; this.box[this.boxP] = this.hold; this.boxP = (this.boxP + 1) % L;
      const gain = Math.min(this.boxSum / L, 1);
      if (gain < this.limMin) this.limMin = gain;

      // delay line: audio leaves L samples later, so the gain is already down when a peak arrives
      const dp = this.dp;
      const ol = this.dl[dp], or = this.dr[dp], odl = this.dryL[dp], odr = this.dryR[dp];
      this.dl[dp] = l; this.dr[dp] = r; this.dryL[dp] = xl; this.dryR[dp] = xr;
      this.dp = (dp + 1) % D;
      let yl = ol * gain, yr = or * gain;
      const c = this.ceil; // safety net
      if (yl > c) yl = c; else if (yl < -c) yl = -c;
      if (yr > c) yr = c; else if (yr < -c) yr = -c;
      if (st) { const gr = -DB(gain); st.lim += gr; if (gr > st.limMax) st.limMax = gr; if (gain < 0.944) st.limBusy++; st.pkHist[pk >= 3.99 ? 2047 : (pk * 512) | 0]++; st.n++; }

      // A/B: crossfade with the original, delayed the same, so switching is seamless
      const kk = this.abK;
      this.abV = kk * this.abV + (1 - kk) * this.ab; this.fpV = kk * this.fpV + (1 - kk) * this.fairPol; this.foV = kk * this.foV + (1 - kk) * this.fairOrig;
      const a = this.abV, go = (1 - a) * this.foV, gp = a * this.fpV;
      outL[i] = odl * go + yl * gp;
      outR[i] = odr * go + yr * gp;
      if (pL) { pL[i] = yl; pR[i] = yr; }
      if (meter) { // live loudness: K-weighted mean square of the original and of the polished signal, per 100 ms
        const a1 = f.mInS[0].run(f.mInH[0].run(odl)), a2 = f.mInS[1].run(f.mInH[1].run(odr)), b1 = f.mOutS[0].run(f.mOutH[0].run(yl)), b2 = f.mOutS[1].run(f.mOutH[1].run(yr));
        this.lmI += a1 * a1 + a2 * a2; this.lmO += b1 * b1 + b2 * b2;
        if (++this.lmC >= this.lmBlk) {
          this.lmIn[this.lmP] = this.lmI / this.lmC; this.lmOut[this.lmP] = this.lmO / this.lmC;
          this.lmP = (this.lmP + 1) % 30; if (this.lmFill < 30) this.lmFill++;
          this.lmI = this.lmO = 0; this.lmC = 0;
        }
      }
    }
    if (st) { st.declip = dc0.fixed + dc1.fixed; st.declipMax = DB(Math.max(dc0.upMax, dc1.upMax)); }
  }

  /** Live loudness, LUFS: momentary (the last 0.4 s) and short-term (the last 3 s), original and polished. −100 = nothing yet. */
  loud() {
    const lu = (ring, k) => { const c = Math.min(k, this.lmFill); if (!c) return -100; let s = 0; for (let j = 1; j <= c; j++) s += ring[(this.lmP - j + 30) % 30]; return -0.691 + 10 * Math.log10(s / c + 1e-12); };
    return { inM: lu(this.lmIn, 4), inS: lu(this.lmIn, 30), outM: lu(this.lmOut, 4), outS: lu(this.lmOut, 30) };
  }

  /** fairDb: how much quieter polished is than the original (dB; negative = louder). The louder one is turned down by it. */
  setAB(ab, fairDb) { this.ab = ab; this.fairPol = LIN(Math.min(0, fairDb)); this.fairOrig = LIN(Math.min(0, -fairDb)); }
}

export { DB, LIN };
