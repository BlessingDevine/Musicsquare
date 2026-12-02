// Squaredrum Polish: the offline side. Keeps the song here, listens to the whole thing once (analyse), and renders
// the chain over all of it to measure the result or to export it. Started by app.js as a module worker.
import { Biquad, Chain, DB, Env, kWeight, restrain, TONE_BANDS, withTopTrim } from "./dsp.js";

let L = null, R = null, SR = 48000, AN = null, BANDS = null, makeupEst = null; // makeupEst: the output gain the last measure settled on (null: none yet) // BANDS: the original's band energies over time (see moved())
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---------- measurements ----------

/** BS.1770 integrated loudness (LUFS) + 3 s short-term series (1 s hop). */
function loudness(l, r, sr) {
  const [ksL, khL] = kWeight(sr), [ksR, khR] = kWeight(sr), ks = [ksL, ksR], kh = [khL, khR]; // the standard's own filters, as ffmpeg builds them
  const hop = Math.round(sr * 0.1), nb = Math.floor(l.length / hop);
  const e = new Float64Array(nb); // energy per 100 ms
  for (let b = 0, i = 0; b < nb; b++) {
    let acc = 0;
    for (let k = 0; k < hop; k++, i++) {
      const a = ks[0].run(kh[0].run(l[i])), c = ks[1].run(kh[1].run(r[i]));
      acc += a * a + c * c;
    }
    e[b] = acc / hop;
  }
  const block = (from, n) => { let s = 0; for (let k = 0; k < n; k++) s += e[from + k]; return s / n; };
  const lu = (x) => -0.691 + 10 * Math.log10(x + 1e-20);
  const blocks = [];
  for (let b = 0; b + 4 <= nb; b++) blocks.push(block(b, 4));
  const abs = blocks.filter((x) => lu(x) > -70);
  const m1 = abs.reduce((a, b) => a + b, 0) / Math.max(1, abs.length);
  const rel = abs.filter((x) => lu(x) > lu(m1) - 10);
  const integrated = rel.length ? lu(rel.reduce((a, b) => a + b, 0) / rel.length) : -70;
  const st = [];
  for (let b = 0; b + 30 <= nb; b += 10) st.push(lu(block(b, 30)));
  return { integrated, st };
}

/** True peak (dBTP) via 4x windowed-sinc oversampling. */
const TP_TAPS = (() => {
  const taps = 12, out = [];
  for (let ph = 1; ph < 4; ph++) {
    const t = [];
    for (let k = -taps / 2 + 1; k <= taps / 2; k++) {
      const x = k - ph / 4, sinc = Math.sin(Math.PI * x) / (Math.PI * x);
      t.push(sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (taps / 2))));
    }
    out.push(t);
  }
  return out;
})();
function truePeak(...chs) {
  let pk = 0;
  for (const x of chs) {
    for (let i = 6; i < x.length - 6; i++) {
      const v = Math.abs(x[i]);
      if (v > pk) pk = v;
      if (v < pk * 0.6 && Math.abs(x[i + 1]) < pk * 0.6) continue; // can't reach the peak between these two
      for (const t of TP_TAPS) {
        let s = 0;
        for (let k = 0; k < 12; k++) s += t[k] * x[i - 5 + k];
        if (Math.abs(s) > pk) pk = Math.abs(s);
      }
    }
  }
  return DB(pk);
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const a = i + k, b = a + h;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nc = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nc;
      }
    }
  }
}

const SPEC_F = (() => { const f = []; for (let x = 20; x <= 20000; x *= 2 ** (1 / 12)) f.push(x); return f; })();
const CMP_F = (() => { const f = []; for (let x = 40; x < 14000; x *= 2 ** (1 / 3)) f.push(x); return f; })(); // 1/3-octave bands, 40 Hz – 12.9 kHz

/** Long-term average spectrum of mid and side, per-bin dB, read at 1/12-octave points (1/6-octave wide).
 *  Also `bands`: the energy in each 1/3-octave band at every moment it looked (frame × band), for moved(). */
function spectrum(l, r, sr) {
  const N = 8192, win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const M = new Float64Array(N / 2), S = new Float64Array(N / 2);
  const mr = new Float64Array(N), mi = new Float64Array(N), sr2 = new Float64Array(N), si = new Float64Array(N);
  let frames = 0;
  const step = Math.max(N, Math.floor((l.length - N) / 300)); // ≤ ~300 frames over the song
  const edges = CMP_F.map((fc) => { const lo = Math.max(1, Math.round((fc * 2 ** (-1 / 6)) / (sr / N))); return [lo, Math.min(N / 2, Math.max(lo + 1, Math.round((fc * 2 ** (1 / 6)) / (sr / N))))]; });
  const bands = new Float32Array((l.length >= N ? Math.floor((l.length - N) / step) + 1 : 0) * CMP_F.length);
  for (let o = 0; o + N <= l.length; o += step) {
    for (let i = 0; i < N; i++) { mr[i] = (l[o + i] + r[o + i]) * 0.5 * win[i]; sr2[i] = (l[o + i] - r[o + i]) * 0.5 * win[i]; mi[i] = 0; si[i] = 0; }
    fft(mr, mi); fft(sr2, si);
    for (let k = 0; k < N / 2; k++) { const a = mr[k] * mr[k] + mi[k] * mi[k], b = sr2[k] * sr2[k] + si[k] * si[k]; M[k] += a; S[k] += b; mr[k] = a + b; } // mr now holds this moment's power
    edges.forEach(([lo, hi], b) => { let e = 0; for (let k = lo; k < hi; k++) e += mr[k]; bands[frames * CMP_F.length + b] = e; });
    frames++;
  }
  const norm = 1 / Math.max(1, frames) / ((N * N) / 4);
  const read = (P) => SPEC_F.map((fc) => {
    const lo = Math.max(1, Math.floor((fc * 2 ** (-1 / 12)) / (sr / N))), hi = Math.min(N / 2, Math.max(lo + 1, Math.ceil((fc * 2 ** (1 / 12)) / (sr / N))));
    let s = 0; for (let k = lo; k < hi; k++) s += P[k];
    return 10 * Math.log10((s / Math.max(1, hi - lo)) * norm + 1e-20);
  });
  return { mid: read(M), side: read(S), bands };
}

/** How far the sound moved: polished (b) against original (a), 1/3-octave band by band and moment by moment, with the
 *  loudness difference (shift, LU) taken out. Blind to plain volume and to phase: a null test calls a 6 dB volume drop
 *  or an inaudible 25 Hz high-pass a big change, and ears don't. → the average size of the move, in dB. */
function moved(a, b, shift) {
  const nb = CMP_F.length, frames = Math.floor(Math.min(a.length, b.length) / nb), avg = new Float64Array(nb);
  let loudest = 0, sum = 0, used = 0;
  for (let k = 0; k < nb; k++) { for (let t = 0; t < frames; t++) avg[k] += a[t * nb + k]; avg[k] /= Math.max(1, frames); if (avg[k] > loudest) loudest = avg[k]; }
  for (let k = 0; k < nb; k++) {
    if (!(avg[k] > loudest * 1e-5)) continue; // a band 50 dB under the loudest one: nothing there to hear
    let s = 0, w = 0;
    for (let t = 0; t < frames; t++) {
      const x = a[t * nb + k];
      if (x < avg[k] * 1e-3) continue; // nor in a moment when this band is 30 dB under its usual level
      const wt = Math.sqrt(x); s += wt * Math.abs(10 * Math.log10((b[t * nb + k] + 1e-30) / x) - shift); w += wt;
    }
    if (w > 0) { sum += s / w; used++; }
  }
  return used ? sum / used : 0;
}

/** Is the song clipped? Looks at how its loudest samples pile up: counts per 0.1 dB step under the highest sample.
 *  Music that was never clipped thins out smoothly toward its peak. A clip (or a hard limiter) leaves a wall: a step
 *  that holds at least 40 samples per million (and 150 in all) and 2.5 times the step above it. On an untouched WAV the
 *  wall is the very top step and razor-sharp; MP3 encoding and resampling blur it and push a few samples over (wall
 *  0.1–0.5 dB under the peak on 14 of 21 catalogue songs, 2026-12-02; the other 7 had none and are left alone).
 *  A pile-up alone can be innocent (the same drum sample hitting the same level every beat), so the wall only counts
 *  if the tops there really are flat: at least 8 a minute that go steep in, flat on top, steep out (flatTops).
 *  → peak (dBFS), level (the wall, dBFS), depth (dB under the peak where de-clip should start: just inside the wall). */
function wall(l, r, sr) {
  let pk = 0;
  for (const x of [l, r]) for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > pk) pk = a; }
  const none = { found: false, peak: DB(pk), level: DB(pk), depth: 0, sharp: false, density: 0, flat: 0 };
  if (!(pk > 1e-4)) return none;
  const H = new Float64Array(16), lo = pk * 0.832; // the top 1.6 dB
  for (const x of [l, r]) for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > lo) { const k = Math.floor(-200 * Math.log10(a / pk)); if (k < 16) H[k]++; } }
  const per = (2 * l.length) / 1e6;
  for (let k = 0; k < 12; k++) {
    const d = H[k] / per, above = k ? H[k - 1] / per : 0;
    if (d >= 40 && H[k] >= 150 && d >= 2.5 * above) {
      const sharp = k === 0 && H[1] < 0.5 * H[0]; // razor-flat tops: start right at them; blurred: a quarter dB inside the wall
      const depth = Math.round((k * 0.1 + (sharp ? 0.05 : 0.25)) * 100) / 100, flat = flatTops(l, r, pk * 10 ** (-depth / 20)) / (l.length / sr / 60);
      return flat >= 8 ? { found: true, peak: DB(pk), level: DB(pk) - k * 0.1, depth, sharp, density: d, flat } : { ...none, density: d, flat };
    }
    if (d >= 40) break; // the pile-up grows gradually: no wall
  }
  return none;
}
/** Flat tops at or above T: runs of 3+ samples (one stray sample under T allowed) whose way in and way out are at
 *  least 3 times steeper than the movement on top. The crest of an unclipped wave scores about 2, whatever its pitch. */
function flatTops(l, r, T) {
  let count = 0;
  for (const x of [l, r]) {
    const n = x.length;
    for (let i = 3; i < n - 3; i++) {
      if (!(x[i] >= T || -x[i] >= T)) continue;
      const sg = x[i] > 0 ? 1 : -1, s = i; let last = i, e = i + 1;
      while (e < n - 3 && e - last <= 1) { if (x[e] * sg >= T) last = e; e++; }
      e = last + 1; i = e;
      if (e - s < 3) continue;
      const into = (x[s - 1] - x[s - 3]) * sg, out = (x[e] - x[e + 2]) * sg;
      let inner = 0; for (let k = s; k < e - 1; k++) inner += Math.abs(x[k + 1] - x[k]);
      if (Math.min(into, out) / 2 >= 3 * (inner / (e - s - 1)) && Math.min(into, out) > 0) count++;
    }
  }
  return count;
}

const pct = (arr, q) => { if (!arr.length) return -100; const a = Float32Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };

/** dB envelope of a band on the mid, sampled every 64 samples (the same detector the chain uses). */
function bandEnv(l, r, sr, freq, q, att, rel) {
  const bq = new Biquad().set("bp", freq, q, 0, sr), env = new Env().set(att, rel, sr), out = [];
  for (let i = 0; i < l.length; i++) {
    const v = env.run(bq.run((l[i] + r[i]) * 0.5));
    if ((i & 63) === 0 && v > 1e-5) out.push(DB(v));
  }
  return out;
}

/** Target per-bin curve (dB, relative): −4.5 dB/oct around 1 kHz, gentle roll-off below 40 Hz and above 12 kHz. */
function target(f, tilt = -4.5) {
  let t = tilt * Math.log2(f / 1000);
  if (f < 40) t -= 12 * Math.log2(40 / f);
  if (f > 12000) t -= 12 * Math.log2(f / 12000);
  return t;
}

function smoothOct(vals, oct) { // smooth a 1/12-octave series over ±oct/2
  const w = Math.round((oct * 12) / 2);
  return vals.map((_, i) => { let s = 0, n = 0; for (let k = i - w; k <= i + w; k++) if (k >= 0 && k < vals.length) { s += vals[k]; n++; } return s / n; });
}

function analyse(l, r, sr) {
  const n = l.length, dur = n / sr;
  const loud = loudness(l, r, sr), tp = truePeak(l, r);
  let lr = 0, ll = 0, rr = 0; for (let i = 0; i < n; i += 4) { lr += l[i] * r[i]; ll += l[i] * l[i]; rr += r[i] * r[i]; }
  const corr = lr / Math.sqrt(ll * rr + 1e-20);
  const spec = spectrum(l, r, sr);
  BANDS = spec.bands;

  // balance against the target curve
  const T = SPEC_F.map((f) => target(f));
  let fit = 0, fk = 0; SPEC_F.forEach((f, i) => { if (f >= 80 && f <= 8000) { fit += spec.mid[i] - T[i]; fk++; } }); fit /= fk;
  const dev = spec.mid.map((v, i) => v - T[i] - fit);
  const dev1 = smoothOct(dev, 1), dev2 = smoothOct(dev, 2), dev6 = smoothOct(dev, 1 / 6);
  const at = (f) => { let i = SPEC_F.findIndex((x) => x >= f); return i < 0 ? SPEC_F.length - 1 : i; };
  const mean = (a, b, arr) => { let s = 0, k = 0; SPEC_F.forEach((f, i) => { if (f >= a && f <= b) { s += arr[i]; k++; } }); return s / Math.max(1, k); };
  const arg = (a, b, score) => { let bi = at(a), bs = -1e9; SPEC_F.forEach((f, i) => { if (f >= a && f <= b && score(i) > bs) { bs = score(i); bi = i; } }); return bi; };

  const mi = arg(180, 500, (i) => dev1[i]);
  const mud = { freq: Math.round(SPEC_F[mi]), excess: dev1[mi] };
  const bi = arg(45, 110, (i) => dev6[i] - dev2[i]);
  const boom = { freq: Math.round(SPEC_F[bi]), excess: Math.max(0, dev6[bi] - dev2[bi]), low: mean(50, 110, dev1) };
  const sub = mean(20, 32, dev) - mean(40, 70, dev);
  const pi = arg(2000, 4500, (i) => -dev1[i]);
  const presence = { freq: Math.round(SPEC_F[pi]), deficit: -dev1[pi] };
  const air = { deficit: -mean(10000, 15000, dev1) };
  const harsh = mean(5000, 9000, dev1);
  const tone = TONE_BANDS.map((f) => dev2[at(f)]);
  const lowSide = mean(30, 120, spec.side) - mean(30, 120, spec.mid);
  const hiSide = mean(2500, 12000, spec.side) - mean(2500, 12000, spec.mid);

  // detectors over time
  const boomEnv = bandEnv(l, r, sr, boom.freq, 2, 5, 120);
  Object.assign(boom, { p50: pct(boomEnv, 0.5), p70: pct(boomEnv, 0.7), p95: pct(boomEnv, 0.95) });
  const mudEnv = bandEnv(l, r, sr, mud.freq, 1, 10, 150);
  Object.assign(mud, { p50: pct(mudEnv, 0.5), p90: pct(mudEnv, 0.9) });
  // band 1 = fizz (the AI shimmer up top), band 2 = sibilance; each picks its spikiest spot
  const spiky = (fs) => fs.filter((f) => f < sr * 0.42).map((f) => {
    const env = bandEnv(l, r, sr, f, 2, 1, 60);
    const p50 = pct(env, 0.5), p80 = pct(env, 0.8), p99 = pct(env, 0.99);
    return { freq: f, p50, p80, p99, spike: p99 - p80 };
  }).sort((a, b) => b.spike - a.spike)[0] ?? { freq: Math.round(Math.min(fs[0], sr * 0.4)), p50: -90, p80: -90, p99: -90, spike: 0 }; // (very low sample rates: nothing to pick from)
  const fizz = spiky([7500, 9000, 10200, 11500, 13000]), fizz2 = spiky([4000, 4800, 5600, 6300]);

  // per 400 ms: mid level and side/mid ratio (overall, and above 2.5 kHz)
  const hb = Math.round(sr * 0.4), hpM = new Biquad().set("hp", 2500, 0.707, 0, sr), hpS = new Biquad().set("hp", 2500, 0.707, 0, sr);
  const blocks = [];
  for (let o = 0; o + hb <= n; o += hb) {
    let m2 = 0, s2 = 0, mh = 0, sh = 0;
    for (let i = o; i < o + hb; i++) {
      const m = (l[i] + r[i]) * 0.5, s = (l[i] - r[i]) * 0.5;
      m2 += m * m; s2 += s * s;
      const a = hpM.run(m), b = hpS.run(s); mh += a * a; sh += b * b;
    }
    blocks.push({ m: 10 * Math.log10(m2 / hb + 1e-20), sm: 10 * Math.log10((s2 + 1e-20) / (m2 + 1e-20)), smHi: 10 * Math.log10((sh + 1e-20) / (mh + 1e-20)) });
  }
  const live = blocks.filter((b) => b.m > -60);
  const medM = pct(live.map((b) => b.m), 0.5);
  const quiet = live.filter((b) => b.m < medM - 8), loudB = live.filter((b) => b.m > medM);
  const avg = (a, k) => a.reduce((s, b) => s + b[k], 0) / Math.max(1, a.length);
  const tail = quiet.length > 4 ? avg(quiet, "sm") - avg(loudB, "sm") : 0;
  const sv = live.map((b) => b.smHi), smean = sv.reduce((a, b) => a + b, 0) / Math.max(1, sv.length);
  const jitter = Math.sqrt(sv.reduce((a, b) => a + (b - smean) ** 2, 0) / Math.max(1, sv.length));
  // crest on 50 ms windows of the mid (how punchy the drums still are)
  const cw = Math.round(sr * 0.05), crests = [];
  for (let o = 0; o + cw <= n; o += cw * 4) {
    let pk = 0, e = 0;
    for (let i = o; i < o + cw; i++) { const m = (l[i] + r[i]) * 0.5; e += m * m; if (Math.abs(m) > pk) pk = Math.abs(m); }
    if (e / cw > 1e-6) crests.push(DB(pk) - 10 * Math.log10(e / cw));
  }
  const crest = pct(crests, 0.5);

  // loudness over time
  const stv = loud.st.filter((x) => x > loud.integrated - 20);
  const lra = stv.length > 3 ? pct(stv, 0.95) - pct(stv, 0.1) : 0;
  const win30 = (from) => { const a = loud.st.slice(from, from + 30).filter((x) => x > -60); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : -70; };
  let maxWin = -70; for (let k = 0; k + 30 <= loud.st.length; k += 5) maxWin = Math.max(maxWin, win30(k));
  const rise = loud.st.length > 40 ? maxWin - win30(0) : 0;

  return {
    sr, dur, lufs: loud.integrated, tp, corr, lra, rise, st: loud.st,
    spec: { f: SPEC_F, mid: spec.mid, side: spec.side, fit, target: T },
    mud, boom, sub, presence, air, harsh, tone, lowSide, hiSide, tail, jitter, crest, fizz, fizz2,
    clip: wall(l, r, sr),
  };
}

// ---------- rendering ----------

function render(p, { makeup, collect, progress }) {
  const ch = new Chain(SR);
  const pp = structuredClone(p);
  pp.out.makeup = makeup;
  ch.setParams(pp);
  ch.setAB(1, 0);
  ch.abV = 1;
  if (collect) ch.collect();
  const n = L.length, lat = ch.latency, block = 4096, total = n + lat;
  const oL = new Float32Array(n), oR = new Float32Array(n), tL = new Float32Array(block), tR = new Float32Array(block);
  let lastPost = 0;
  for (let o = 0; o < total; o += block) {
    const len = Math.min(block, total - o);
    const iL = o + len <= n ? L.subarray(o, o + len) : padded(L, o, len), iR = o + len <= n ? R.subarray(o, o + len) : padded(R, o, len);
    const bl = tL.subarray(0, len), br = tR.subarray(0, len);
    ch.process(iL, iR, bl, br);
    for (let k = 0; k < len; k++) { const j = o + k - lat; if (j >= 0 && j < n) { oL[j] = bl[k]; oR[j] = br[k]; } } // undo the look-ahead delay
    if (progress && Date.now() - lastPost > 150) { lastPost = Date.now(); progress(o / total); }
  }
  return { oL, oR, stats: ch.stats };
}
function padded(x, o, len) { const t = new Float32Array(len); for (let k = 0; k < len; k++) t[k] = o + k < x.length ? x[o + k] : 0; return t; }

function measure(oL, oR) {
  const loud = loudness(oL, oR, SR), spec = spectrum(oL, oR, SR);
  let lr = 0, ll = 0, rr = 0;
  for (let i = 0; i < oL.length; i += 4) { lr += oL[i] * oR[i]; ll += oL[i] * oL[i]; rr += oR[i] * oR[i]; }
  return { lufs: loud.integrated, mid: spec.mid, side: spec.side, corr: lr / Math.sqrt(ll * rr + 1e-20), change: moved(BANDS, spec.bands, loud.integrated - AN.lufs) };
}

// ---------- keeping the top steady ----------
// Cleaning mud and boom out of the lows and then matching loudness lifts everything else alike, so the top would come
// out a little louder than in the original (measured: the same +0.3 dB in every slice from 6 to 18 kHz on one song).
// The top trim is one gentle shelf above ~2 kHz, set so that no slice of the top is louder than the original at equal
// loudness. Slices the modules cut on purpose (de-fizz, tone) simply stay lower.

const TOP_SLICES = [[2200, 3200], [3200, 4500], [4500, 6500], [6500, 9500], [9500, 14000]];
/** Energy in a slice: per-bin level × how many bins each 1/12-octave point stands for (∝ f). Energy, not a mean of dB:
 *  MP3s are empty above ~16 kHz, and in empty bins a trace of anything reads as +20 dB. */
const sliceEnergy = ([lo, hi], mid) => { let e = 0; SPEC_F.forEach((f, k) => { if (f >= lo && f <= hi) e += 10 ** (mid[k] / 10) * f; }); return e; };
/** Per slice: how much louder it came out than the original at equal loudness (dB; + = brighter). */
function topExcess(m) {
  const shift = AN.lufs - m.lufs;
  return TOP_SLICES.map((sl) => { const a = sliceEnergy(sl, AN.spec.mid), b = sliceEnergy(sl, m.mid); return a > 0 && b > 0 ? 10 * Math.log10(b / a) + shift : -99; });
}

onmessage = ({ data }) => {
  try {
    if (data.type === "load") {
      L = data.l; R = data.r; SR = data.sr; makeupEst = null;
      AN = analyse(L, R, SR);
      postMessage({ type: "analysis", an: AN });
    } else if (data.type === "measure") {
      // Render, measure, then set what only a measurement can give:
      //  · the level: down to the target loudness if the song is louder (never up), or as loud as the original
      //    (plus your Output gain) — but never by leaning on the limiter;
      //  · the top trim: each top band back where the original had it, at equal loudness;
      //  · once per song (data.budget): the restraint, if the low-end cuts would take more than the budget out of it.
      // Repeat until nothing moves; usually two renders.
      const match = data.p.out.match && !data.p.listen, full = data.p.out.match === "full", calm = data.calm ?? 0;
      // down: how far under the original the result should land. To the target: a louder song comes down to it; a quieter one stays.
      const down = data.p.out.match === "target" ? Math.max(0, AN.lufs - (data.p.out.target ?? -14)) : 0;
      let p = data.p, restraint = 1, mk = match ? makeupEst ?? -down : 0, trim = clamp(Number(data.trim) || 0, -4, 0), res, m, passes = 0, capped = false, loss = 0;
      // one dB of shelf moves the top slices by about 0.6 dB at equal loudness: its own reach (~0.95) less the loudness it
      // takes out, which level-matching gives back to every band (measured on 8 songs: 0.57–0.62)
      const canTrim = p.tone.on, REACH = 0.6, nextTrim = (m, scale = 1) => { const over = Math.max(...topExcess(m)) * scale + calm; return Math.abs(over) < 0.15 ? trim : clamp(trim - over / REACH, -4, 0); }, BASE = [0, 0.55, 0.85, 0.95], SPAN = [0.55, 0.3, 0.1, 0.05];
      for (;;) {
        const pass = passes++;
        res = render(withTopTrim(structuredClone(p), trim), { makeup: mk, collect: true, progress: (f) => postMessage({ type: "progress", id: data.id, f: BASE[pass] + SPAN[pass] * f }) });
        m = measure(res.oL, res.oR);
        // headroom: the gain at which the limiter would touch only the top 0.01 % of the song. On a master already at full
        // level the peaks have nowhere to go, so the polished song stays a little quieter instead of being squeezed.
        const st = res.stats, allow = st.n * 1e-4; let top = st.pkHist.length - 1;
        for (let acc = 0; top > 0; top--) { acc += st.pkHist[top]; if (acc > allow) break; }
        const ceilDet = 10 ** ((p.out.ceiling - 0.25) / 20), mkHead = mk + p.out.gain + DB(ceilDet / ((top + 1) / 512));
        loss = mk + (AN.lufs + p.out.gain - m.lufs); // dB of loudness the processing took out
        const mkLoud = loss - down;                  // the gain that lands on the level asked for
        if (pass === 0 && data.budget > 0 && loss > data.budget + 0.15) { // too heavy for a polish: hold the low-end cuts back and go again
          restraint = clamp(data.budget / loss, 0.3, 1);
          p = restrain(structuredClone(data.p), restraint, data.locked ?? {});
          mk = match ? clamp(Math.min(loss * restraint - down, full ? 99 : mkHead), -30, 9) : 0;
          if (canTrim) trim = nextTrim(m, restraint);
          continue;
        }
        const mkNext = match ? clamp(full ? mkLoud : Math.min(mkLoud, mkHead), -30, 9) : 0;
        capped = match && !full && mkHead < mkLoud - 0.2;
        const next = canTrim ? nextTrim(m) : trim; // calm: Clean up above 50 % asks for the top that far under the original
        const moved = Math.abs(next - trim);
        if (pass === 3 || (Math.abs(mkNext - mk) <= 0.25 && moved <= 0.2)) { makeupEst = mkNext; break; }
        mk = mkNext; trim = next;
      }
      const { pkHist, ...stats } = res.stats; // (the histogram stays here)
      postMessage({ type: "measured", id: data.id, makeup: mk, next: makeupEst, trim, passes, capped, restraint, loss, aim: AN.lufs - down + p.out.gain, out: { lufs: m.lufs, mid: m.mid, corr: m.corr, change: m.change, tp: truePeak(res.oL, res.oR), top: topExcess(m) }, stats });
    } else if (data.type === "export") {
      const p = structuredClone(data.p); p.listen = null;
      const { oL, oR } = render(p, { makeup: p.out.match ? makeupEst ?? 0 : 0, collect: false, progress: (f) => postMessage({ type: "progress", id: data.id, f }) });
      const tp = truePeak(oL, oR), lufs = loudness(oL, oR, SR).integrated;
      postMessage({ type: "exported", id: data.id, l: oL, r: oR, sr: SR, tp, lufs }, [oL.buffer, oR.buffer]);
    }
  } catch (e) {
    postMessage({ type: "error", id: data.id, message: String(e?.message ?? e) });
  }
};
