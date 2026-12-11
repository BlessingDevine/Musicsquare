// Squaredrum Polish: the offline side. Keeps the song here, listens to the whole thing once (analyse), and renders
// the chain over all of it to measure the result or to export it. Started by app.js as a module worker.
import { Biquad, biquadDb, Chain, DB, Env, kWeight, makeFFT, NR_F, restrain, RingDet, SMART_ABSENT, SMART_DEAD, SMART_F, SMART_Q, smartDev, TONE_BANDS, TR_OCT, TR_PCT, TrackEar, TOP_SHELF, withTopTrim } from "./dsp.js";

let L = null, R = null, SR = 48000, AN = null, BANDS = null, makeupEst = null; // makeupEst: the output gain the last measure settled on (null: none yet) // BANDS: the original's band energies over time (see moved())
let reachEst = null; // how far one dB of top trim moves each top slice on this song, as measuring found it (null: not found yet; see the measure loop)
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
// The front end, kept. De-clip, De-noise and Reso come first in the chain and hand on the same signal however the rest
// of it is set. Measuring renders the song two or three times while it settles the level and the top trim, and every
// later measurement (after a change further down the chain) renders it again. So the front end's output is kept from
// the first of those renders and the others start from it: { key (the settings it was made with), l, r, stats (what the
// front end counted) }. Exports never use it: a file is always rendered whole.
let FRONT = null;
const FRONT_MAX = 16e6; // samples (6 minutes at 44.1 kHz). A longer song is rendered whole every time: memory before speed
const frontKey = (p) => (p.listen === "declip" || p.listen === "denoise" || p.listen === "reso" ? null : JSON.stringify([p.declip, p.denoise, p.reso]));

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

const RING_F = (() => { const f = []; for (let x = 1000 * 2 ** -0.5; x <= 17000; x *= 2 ** (1 / 48)) f.push(x); return f; })(); // 1/48-octave points, 707 Hz – 17 kHz: where reso looks (ringing())

/** Long-term average spectrum of mid and side, per-bin dB, read at 1/12-octave points (1/6-octave wide).
 *  Also `bands`: the energy in each 1/3-octave band at every moment it looked (frame × band), for moved().
 *  With fine: also the mid's level at every RING_F point at every moment (frame × point), for ringing(). */
function spectrum(l, r, sr, fine = false) {
  const N = 8192, win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const M = new Float64Array(N / 2), S = new Float64Array(N / 2);
  const mr = new Float64Array(N), mi = new Float64Array(N), sr2 = new Float64Array(N), si = new Float64Array(N);
  let frames = 0;
  const step = Math.max(N, Math.floor((l.length - N) / 300)); // ≤ ~300 frames over the song
  const edges = CMP_F.map((fc) => { const lo = Math.max(1, Math.round((fc * 2 ** (-1 / 6)) / (sr / N))); return [lo, Math.min(N / 2, Math.max(lo + 1, Math.round((fc * 2 ** (1 / 6)) / (sr / N))))]; });
  const count = l.length >= N ? Math.floor((l.length - N) / step) + 1 : 0;
  const bands = new Float32Array(count * CMP_F.length);
  const rf = fine ? RING_F.filter((f) => f * 2 ** (1 / 48) < sr * 0.47) : null, ring = rf && new Float32Array(count * rf.length), cum = rf && new Float64Array(N / 2 + 1);
  const redge = rf && rf.map((f) => { const lo = Math.max(1, Math.floor((f * 2 ** (-1 / 48)) / (sr / N))); return [lo, Math.min(N / 2, Math.max(lo + 1, Math.ceil((f * 2 ** (1 / 48)) / (sr / N))))]; });
  for (let o = 0; o + N <= l.length; o += step) {
    for (let i = 0; i < N; i++) { mr[i] = (l[o + i] + r[o + i]) * 0.5 * win[i]; sr2[i] = (l[o + i] - r[o + i]) * 0.5 * win[i]; mi[i] = 0; si[i] = 0; }
    fft(mr, mi); fft(sr2, si);
    for (let k = 0; k < N / 2; k++) { const a = mr[k] * mr[k] + mi[k] * mi[k], b = sr2[k] * sr2[k] + si[k] * si[k]; M[k] += a; S[k] += b; mr[k] = a + b; if (cum) cum[k + 1] = cum[k] + a; } // mr now holds this moment's power
    edges.forEach(([lo, hi], b) => { let e = 0; for (let k = lo; k < hi; k++) e += mr[k]; bands[frames * CMP_F.length + b] = e; });
    if (ring) redge.forEach(([lo, hi], i) => { ring[frames * rf.length + i] = (cum[hi] - cum[lo]) / (hi - lo); });
    frames++;
  }
  const norm = 1 / Math.max(1, frames) / ((N * N) / 4);
  const read = (P) => SPEC_F.map((fc) => {
    const lo = Math.max(1, Math.floor((fc * 2 ** (-1 / 12)) / (sr / N))), hi = Math.min(N / 2, Math.max(lo + 1, Math.ceil((fc * 2 ** (1 / 12)) / (sr / N))));
    let s = 0; for (let k = lo; k < hi; k++) s += P[k];
    return 10 * Math.log10((s / Math.max(1, hi - lo)) * norm + 1e-20);
  });
  return { mid: read(M), side: read(S), bands, fine: rf ? { f: rf, pow: ring, frames } : null };
}

/** The song's hiss floor, learned from its silences. Hiss holds perfectly still; music never does. So: look at the top
 *  end (2–14 kHz) window by window, find the stretches where its level stays inside 2 dB for a fifth of a second or
 *  more, and take the lowest level at which such stretches add up to 0.4 s. That is the floor if it is
 *   · at least 47 dB under the song's own level. On 60 catalogue songs (2026-12-02) every real floor sat 49–73 dB
 *     under its song, and every steady stretch of music that passed the stillness test 17–44 dB under;
 *   · noise-like: no pitch standing out of it.
 *  Otherwise the song never falls silent and there is nothing to learn from (found: false).
 *  A floor more than 60 dB under the song is too low to hear (low: true): it is reported, and left alone.
 *  → found, level (the hiss itself, dBFS over 2–14 kHz, both channels: what the silences hold once a trace of music in
 *    them has been taken off, see the end), rel (the same against the song's level, dB), secs (how long the floor was
 *    heard still), exposed (seconds of the song within 6 dB of it), where ([[from, to] in seconds]), floor (dB per Hz
 *    at NR_F), low. Where nothing is found, level and rel (if there) are the stillest stretch as measured. */
function hiss(l, r, sr) {
  const N = sr > 50000 ? 4096 : 2048, K = N >> 1, nf = l.length >= N ? Math.floor((l.length - N) / N) + 1 : 0;
  if (nf < 8) return { found: false };
  const fft = makeFFT(N), win = new Float64Array(N), re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(K + 1);
  let sw2 = 0; for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); sw2 += win[i] * win[i]; }
  const hz = sr / N, sc = 1 / (N * sw2), sec = N / sr, top = Math.min(14000, sr * 0.4), ka = Math.round(2000 / hz), kb = Math.min(K, Math.round(top / hz));
  // one window's power per bin, both channels (left in the real half, right in the imaginary one: one transform does both)
  const look = (t) => { const o = t * N; for (let i = 0; i < N; i++) { re[i] = l[o + i] * win[i]; im[i] = r[o + i] * win[i]; } fft(re, im); for (let k = 1; k < K; k++) { const j = N - k; pw[k] = (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]) * sc; } };
  const H = new Float64Array(nf); let ms = 0;
  for (let t = 0; t < nf; t++) { look(t); let h = 0, s = 0; for (let k = 1; k < K; k++) { s += pw[k]; if (k >= ka && k < kb) h += pw[k]; } H[t] = 10 * Math.log10(h + 1e-30); ms += s; }
  const song = 10 * Math.log10(ms / nf + 1e-30);
  // still stretches (down to −85 dBFS: under that there is nothing to hear, and nothing to take out)
  const MIN = Math.max(4, Math.round(0.2 / sec)), runs = [];
  for (let a = 0; a < nf;) {
    let lo = H[a], hi = H[a], b = a + 1;
    while (b < nf) { const x = H[b], nlo = Math.min(lo, x), nhi = Math.max(hi, x); if (nhi - nlo > 2) break; lo = nlo; hi = nhi; b++; }
    if (b - a >= MIN && (lo + hi) / 2 > -85) { runs.push({ a, b, level: (lo + hi) / 2 }); a = b; } else a++;
  }
  runs.sort((x, y) => x.level - y.level);
  let grp = null;
  for (let i = 0; i < runs.length && !grp; i++) { const g = runs.filter((x) => x.level >= runs[i].level && x.level < runs[i].level + 3); if (g.reduce((s, x) => s + (x.b - x.a), 0) * sec >= 0.4) grp = g; }
  if (!grp) return { found: false };
  const fr = []; for (const g of grp) for (let t = g.a; t < g.b; t++) fr.push(t);
  const level = grp.reduce((s, x) => s + x.level * (x.b - x.a), 0) / fr.length, rel = level - song;
  if (rel > -47) return { found: false, level, rel };
  // the floor's own spectrum: the average of those windows (120 at most, spread over them)
  const use = fr.length > 120 ? Array.from({ length: 120 }, (_, i) => fr[Math.floor((i * fr.length) / 120)]) : fr, avg = new Float64Array(K + 1);
  for (const t of use) { look(t); for (let k = 1; k < K; k++) avg[k] += pw[k] / use.length; }
  // noise-like? Within a third of an octave the bins of hiss are all about alike; a pitch makes a few stand far out
  let flat = 0, nb = 0;
  for (let fc = 2000; fc < top; fc *= 2 ** (1 / 3)) {
    const a = Math.round((fc * 2 ** (-1 / 6)) / hz), b = Math.min(K, Math.round((fc * 2 ** (1 / 6)) / hz)); let lg = 0, am = 0;
    for (let k = a; k < b; k++) { lg += Math.log(avg[k] + 1e-30); am += avg[k]; }
    flat += 10 * Math.log10(Math.exp(lg / (b - a)) / (am / (b - a) + 1e-30)); nb++;
  }
  flat /= nb;
  if (flat < -1.5) return { found: false, level, rel, flat };
  const floor = NR_F.map((f) => { const a = Math.max(1, Math.round((f * 2 ** (-1 / 12)) / hz)), b = Math.min(K, Math.max(a + 1, Math.round((f * 2 ** (1 / 12)) / hz))); if (a >= K) return null; let s = 0; for (let k = a; k < b; k++) s += avg[k]; return 10 * Math.log10(s / (b - a) / hz + 1e-30); });
  for (let i = 1; i < floor.length; i++) if (floor[i] === null) floor[i] = floor[i - 1]; // past the top of this sample rate
  // hiss runs smoothly from pitch to pitch. A point standing 4 dB over its neighbours is a trace of music in the
  // "silence": go by the neighbours there
  const med = floor.map((_, i) => { const w = floor.slice(Math.max(0, i - 2), i + 3).sort((x, y) => x - y); return w[w.length >> 1]; });
  for (let i = 0; i < floor.length; i++) floor[i] = Math.min(floor[i], med[i] + 4);
  // …and hiss slopes gently. A "silence" that still holds the end of a note is steeper: on 60 catalogue songs
  // (2026-12-02) real floors fell 1–8 dB per octave from 2 to 8 kHz, a fading note 12–24. So from 2 to 12.7 kHz the
  // floor is the highest gentle line that fits under what was measured: never more than 9 dB per octave above the point
  // over it, nor 6 dB per octave above the point under it. (From 9 kHz up a drop of 10 dB in a sixth of an octave is
  // no slope but the cliff of a low-bitrate MP3's filter: the stretch ends under it.)
  const span = (fl) => { let s = 0; NR_F.forEach((f, i) => { if (f >= 2000 && f <= top) s += 10 ** (fl[i] / 10) * f; }); return 10 * Math.log10(s + 1e-30); };
  const before = span(floor);
  let hiEnd = 22; for (let i = 19; i <= 22; i++) if (floor[i] < floor[i - 1] - 10) { hiEnd = i - 1; break; }
  for (let i = hiEnd - 1; i >= 6; i--) floor[i] = Math.min(floor[i], floor[i + 1] + 1.5);
  for (let i = 7; i <= hiEnd; i++) floor[i] = Math.min(floor[i], floor[i - 1] + 1);
  // under 2 kHz the silences often still hold a bass or a voice: there the floor is never put higher than hiss that
  // grows 3 dB per octave downward from what it is at 2–3 kHz
  const ref = floor.slice(6, 11).sort((x, y) => x - y)[2];
  for (let i = 0; NR_F[i] < 2000; i++) floor[i] = Math.min(floor[i], ref + 3 * Math.log2(2000 / NR_F[i]));
  let exposed = 0; for (let t = 0; t < nf; t++) if (H[t] > level - 6 && H[t] < level + 6) exposed++;
  const where = []; for (const g of grp.slice().sort((x, y) => x.a - y.a)) { const last = where[where.length - 1]; if (last && g.a * sec - last[1] < 0.5) last[1] = g.b * sec; else where.push([g.a * sec, g.b * sec]); }
  // the hiss itself is what is left under that line: its level, and whether it can be heard, go by that
  const took = span(floor) - before, hissLevel = level + took, hissRel = rel + took;
  return { found: true, level: hissLevel, rel: hissRel, flat, secs: fr.length * sec, exposed: exposed * sec, where: where.slice(0, 8), floor: floor.map((x) => Math.round(x * 10) / 10), low: hissRel < -60 };
}

/** Reso's search: frequencies from 1 kHz up that stand out of the song as a narrow peak, for much of its length.
 *  Measured on the catalogue (2026-12-02): under 5 kHz nearly every such peak is a note of the song's key ringing on
 *  (a semitone wide, 3–9 dB above the octave around it, there a third to three quarters of the time), which is why
 *  reso only trims those a few dB, and only while they ring out. From 5 kHz up they are whistles (8–11 kHz, the same
 *  frequency turning up in different songs).
 *  A peak counts if it stands 3.5 dB or more above its flanks (half an octave each side) in the long-term spectrum,
 *  and 3 dB or more in at least 35 % of the moments looked at. Strongest first, a sixth of an octave apart, 8 at most.
 *  Each is then heard through reso's own ear over a third of the song: thr = the level its cut starts from (see below),
 *  span = from there up to its loudest ringing (the 95th percentile), cut = the most it is eased by (dB).
 *  → nodes [{ f, prom (dB), share (0–1), whistle, thr, span, cut }] */
function ringing(l, r, sr, fine) {
  if (!fine || fine.frames < 8) return { nodes: [] };
  const { f: G, pow, frames } = fine, ng = G.length, lt = new Float64Array(ng);
  for (let t = 0; t < frames; t++) for (let i = 0; i < ng; i++) lt[i] += pow[t * ng + i] / frames;
  // the flanks: from half an octave to a twelfth of an octave away, on both sides
  const flank = (at, i) => { let s = 0; for (let k = i - 24; k <= i - 4; k++) s += at(k); for (let k = i + 4; k <= i + 24; k++) s += at(k); return s / 42; };
  const prom = new Float64Array(ng).fill(-99), base = new Float64Array(ng);
  for (let i = 24; i + 24 < ng; i++) if (G[i] >= 1000 && G[i] <= 12000) { base[i] = flank((k) => lt[k], i); prom[i] = 10 * Math.log10((lt[i] + 1e-30) / (base[i] + 1e-30)); }
  const cands = [];
  for (let i = 26; i + 26 < ng; i++) {
    if (prom[i] < 3.5 || prom[i] < prom[i - 1] || prom[i] < prom[i + 1] || prom[i] < prom[i - 2] || prom[i] < prom[i + 2]) continue;
    let hit = 0, seen = 0;
    for (let t = 0; t < frames; t++) { const o = t * ng, fl = flank((k) => pow[o + k], i); if (!(fl > base[i] * 1e-5)) continue; seen++; if (pow[o + i] >= 2 * fl) hit++; } // (a moment 50 dB under the usual level: nothing there)
    const share = seen ? hit / seen : 0;
    if (share >= 0.35 && seen >= frames * 0.25) cands.push({ i, f: Math.round(G[i]), prom: Math.round(prom[i] * 10) / 10, share: Math.round(share * 100) / 100 });
  }
  cands.sort((a, b) => b.prom - a.prom);
  const nodes = [];
  for (const c of cands) { if (nodes.length < 8 && nodes.every((x) => Math.abs(x.i - c.i) >= 8)) nodes.push(c); }
  const n = l.length, on = Math.round(sr * 1.15), skip = Math.round(sr * 0.15), every = Math.round(sr * 3);
  // reso's ear at one frequency, over 1 s in every 3 (after 0.15 s to settle): how far the narrow band stands above the octave
  const hear = (f) => {
    const det = new RingDet().set(f, sr), v = [];
    for (let o = 0; o < n; o += every) {
      det.reset();
      for (let i = o, end = Math.min(n, o + on); i < end; i++) { const a = det.run((l[i] + r[i]) * 0.5); if (i - o >= skip && ((i - o) & 63) === 0 && det.b > 3e-5) v.push(DB(a) - DB(det.b)); }
    }
    return v;
  };
  const r1 = (x) => Math.round(x * 10) / 10;
  for (const nd of nodes) {
    const v = hear(nd.f), p50 = pct(v, 0.5), p95 = pct(v, 0.95);
    // Under 5 kHz the peak is a note of the song: it is eased only while it rings out more than it usually does
    // (thr = its own usual level), by half of how far it stands out. From 5 kHz up no note lives: a peak that narrow
    // and that lasting is a whistle. It is measured against plain sound a fifth of an octave to either side, so it is
    // eased the whole time it is there, and more firmly (0.8 of how far it stands out).
    nd.whistle = nd.f >= 5000;
    let thr = p50;
    if (nd.whistle) { const side = [hear(nd.f * 2 ** -0.2), hear(Math.min(nd.f * 2 ** 0.2, sr * 0.45))].filter((s) => s.length >= 50).map((s) => pct(s, 0.5)); if (side.length) thr = Math.min(p50, side.reduce((a, b) => a + b, 0) / side.length + 0.5); }
    nd.thr = r1(thr); nd.span = r1(Math.max(1.5, p95 - thr));
    nd.cut = r1(nd.whistle ? clamp(nd.prom * 0.8, 2, 6) : clamp(nd.prom * 0.5, 1.5, 4));
    nd.heard = v.length; delete nd.i;
  }
  return { nodes: nodes.filter((nd) => nd.heard >= 50).map(({ heard, ...nd }) => nd) };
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

/** Tracking Reso: how far this song's peaks usually stand out, per TR_OCT octave (dB), heard with the page's own ear
 *  (same windows, same TrackEar). thr = the TR_PCT percentile of the held peaks in each octave: ordinary notes sit under
 *  it, so only a peak that sticks out, and keeps sticking out, more than the song's peaks usually do gets cut. Every other window is enough. */
function trackRef(l, r, sr) {
  const N = sr > 50000 ? 4096 : 2048, H = N >> 2, fft = makeFFT(N), ear = new TrackEar(N, sr), re = new Float64Array(N), im = new Float64Array(N);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  ear.range(TR_OCT[0] / Math.SQRT2);
  const pools = TR_OCT.map(() => []), bin = sr / N;
  let t = 0;
  for (let o = 0; o + N <= l.length; o += H, t++) {
    for (let i = 0; i < N; i++) { re[i] = l[o + i] * win[i]; im[i] = r[o + i] * win[i]; }
    fft(re, im); ear.hear(re, im); // (every window, so the ear's average runs as on the page …)
    if (t & 1) continue;           // (… but every other one is counted)
    for (let k = ear.k0; k <= ear.k1; k++) {
      if (!ear.peak[k]) continue;
      const v = Math.min(ear.prom[k], ear.hold[k]); // (what the page judges a peak by)
      if (v < 1) continue;
      const x = Math.round(Math.log2((k * bin) / TR_OCT[0]));
      if (x >= 0 && x < TR_OCT.length) pools[x].push(v);
    }
  }
  const thr = pools.map((a) => (a.length > 200 ? pct(a, TR_PCT) : 14));
  return { thr: thr.map((v) => Math.round(Math.max(6, v) * 10) / 10) };
}

/** Smart EQ: the song's usual balance. Each octave of the mid, mean square per 0.4 s, eased over ~3 s as the chain's ear
 *  does. lvl = the song's usual level (dB, the octaves summed), ref = each octave's share (dB) over the main body of the
 *  song (within 3 dB of lvl). drift: where a loud part strays furthest from it; late: the last minute against it. */
function smartRef(l, r, sr) {
  const nB = SMART_F.length, hb = Math.round(sr * 0.4), det = SMART_F.map((f, b) => new Biquad().set("bp", f, SMART_Q[b], 0, sr));
  const blocks = [];
  for (let o = 0; o + hb <= l.length; o += hb) {
    const ms = new Float64Array(nB);
    for (let i = o; i < o + hb; i++) { const m = (l[i] + r[i]) * 0.5; for (let b = 0; b < nB; b++) { const y = det[b].run(m); ms[b] += y * y; } }
    for (let b = 0; b < nB; b++) ms[b] /= hb;
    blocks.push(ms);
  }
  const W = 7, sm = blocks.map((_, i) => { const a = new Float64Array(nB), lo = Math.max(0, i - W + 1); for (let j = lo; j <= i; j++) for (let b = 0; b < nB; b++) a[b] += blocks[j][b]; return a; }); // ~3 s
  const tot = sm.map((ms) => 10 * Math.log10(ms.reduce((a, v) => a + v, 0) / W + 1e-20));
  const top = Math.max(...tot, -200), live = tot.filter((v) => v > top - 40);
  const lvl = pct(live, 0.5);
  const levels = (ms) => Array.from(ms, (v) => 10 * Math.log10(v / W + 1e-20)); // each band's level, dB (sums of W blocks → mean)
  const body = sm.filter((_, i) => tot[i] >= lvl - 3 && tot[i] <= lvl + 6);
  const ref = SMART_F.map((_, b) => body.reduce((a, ms) => a + levels(ms)[b], 0) / Math.max(1, body.length));
  let drift = { t: 0, f: 0, dev: 0 };
  const late = new Float64Array(nB); let lateN = 0, lateFrom = Math.max(0, sm.length - Math.round(60 / 0.4));
  sm.forEach((ms, i) => {
    if (tot[i] < lvl - 10) return;
    const dv = smartDev(levels(ms), ref, new Array(nB)), body = tot[i] >= lvl - 3; // (the drift report looks at full sections only)
    for (let b = 0; b < nB; b++) { const d = dv[b]; if (!body || d < -SMART_ABSENT) continue; if (Math.abs(d) - SMART_DEAD > Math.abs(drift.dev) - SMART_DEAD && Math.abs(d) > Math.abs(drift.dev)) drift = { t: i * 0.4, f: SMART_F[b], dev: d }; }
    if (i >= lateFrom) { for (let b = 0; b < nB; b++) late[b] += dv[b]; lateN++; }
  });
  return { ref, lvl, drift, late: Array.from(late, (v) => (lateN ? v / lateN : 0)) };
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
  const spec = spectrum(l, r, sr, true);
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
    noise: hiss(l, r, sr),
    reso: ringing(l, r, sr, spec.fine),
    smart: smartRef(l, r, sr),
    track: trackRef(l, r, sr),
  };
}

// ---------- rendering ----------

function render(p, { makeup, collect, progress, front = false }) {
  const ch = new Chain(SR);
  const pp = structuredClone(p);
  pp.out.makeup = makeup;
  ch.setParams(pp);
  ch.setAB(1, 0);
  ch.abV = 1;
  if (collect) ch.collect();
  const n = L.length;
  // the front end: start from what an earlier render kept (same settings there), or keep this render's (see FRONT)
  const key = front && collect && n <= FRONT_MAX ? frontKey(pp) : null, have = key !== null && FRONT?.key === key;
  if (have) ch.pre = { l: FRONT.l, r: FRONT.r, i: 0 };
  else if (key !== null) { FRONT = { key: null, l: FRONT?.l ?? new Float32Array(n), r: FRONT?.r ?? new Float32Array(n), stats: null }; ch.keep = { l: FRONT.l, r: FRONT.r, i: -ch.frontLatency }; }
  const lat = ch.latency, block = 4096, total = n + lat; // (shorter when the front end is not run again)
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
  if (have) Object.assign(ch.stats, FRONT.stats); // what the front end counted when it ran
  else if (key !== null) { const s = ch.stats; FRONT.stats = { declip: s.declip, declipMax: s.declipMax, noise: s.noise, noiseMax: s.noiseMax, noiseOn: s.noiseOn, reso: s.reso, resoMax: s.resoMax, resoBusy: s.resoBusy, resoF: s.resoF, resoOct: [...s.resoOct] }; FRONT.key = key; }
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
/** Per slice: how far one dB of the top trim moves it at equal loudness, worked out from a measured output (m) before
 *  the measuring loop has seen a step of its own: the shelf's own response over the slice, less the loudness that dB
 *  takes out (level-matching gives that back to every band). */
let SHELF = null; // at SPEC_F, for this sample rate: the shelf's response (dB per dB of trim) and the loudness meter's weighting (as power)
function reachOf(m) {
  if (SHELF?.sr !== SR) {
    const sh = new Biquad(); sh.set("highshelf", TOP_SHELF.f, TOP_SHELF.q, -1, SR); const kw = kWeight(SR);
    SHELF = { sr: SR, s: SPEC_F.map((f) => -biquadDb(sh, f, SR)), k: SPEC_F.map((f) => 10 ** ((biquadDb(kw[0], f, SR) + biquadDb(kw[1], f, SR)) / 10)) };
  }
  const mid = SPEC_F.map((f, i) => 10 ** (m.mid[i] / 10) * f), all = mid.map((e, i) => e + 10 ** (m.side[i] / 10) * SPEC_F[i]); // energy at each point: the middle (what the slices are read from), and middle + sides (what loudness hears)
  let lk = 0, ls = 0; all.forEach((e, i) => { lk += e * SHELF.k[i]; ls += e * SHELF.k[i] * SHELF.s[i]; });
  const share = lk > 0 ? ls / lk : 0; // the loudness one dB of shelf takes out
  return TOP_SLICES.map(([lo, hi]) => {
    let a = 0, b = 0; SPEC_F.forEach((f, i) => { if (f >= lo && f <= hi) { a += mid[i]; b += mid[i] * SHELF.s[i]; } });
    const r = (a > 0 ? b / a : 0.95) - share;
    return Number.isFinite(r) ? clamp(r, 0.4, 1.1) : 0.6;
  });
}

onmessage = ({ data }) => {
  try {
    if (data.type === "load") {
      L = data.l; R = data.r; SR = data.sr; makeupEst = null; reachEst = null; FRONT = null;
      AN = analyse(L, R, SR);
      postMessage({ type: "analysis", an: AN });
    } else if (data.type === "measure") {
      // Render, measure, then set what only a measurement can give:
      //  · the level: to the target loudness, up or down, leaning on the limiter by at most out.limit dB (a song that
      //    would need more stops short of the target); or as loud as the original (plus your Output gain) without
      //    leaning on the limiter at all;
      //  · the top trim: each top band back where the original had it, at equal loudness;
      //  · once per song (data.budget): the restraint, if the low-end cuts would take more than the budget out of it.
      // Repeat until nothing moves; usually two renders.
      const match = data.p.out.match && !data.p.listen, full = data.p.out.match === "full", calm = data.calm ?? 0;
      // down: how far under the original the result should land (negative: over it). To the target: a louder song comes
      // down to it, a quieter one goes up to it. lean: the limiting allowed on the way (only to the target).
      const tgt = data.p.out.match === "target";
      const down = tgt ? AN.lufs - (data.p.out.target ?? -14) : 0, lean = tgt ? clamp(data.p.out.limit ?? 3, 0, 6) : 0;
      let mkHead0 = 0, p = data.p, restraint = 1, mk = match ? makeupEst ?? -down : 0, trim = clamp(Number(data.trim) || 0, -4, 0), res, m, passes = 0, capped = false, loss = 0;
      // How far one dB of the top trim moves a top slice at equal loudness depends on the song: the shelf's own reach over
      // the slice (~0.95 at the very top, less lower down) less the loudness that dB takes out, which level-matching gives
      // back to every band. On a full mix that comes to about 0.6 (measured on 8 songs: 0.57–0.62); on a soft or dark song
      // the shelf takes next to no loudness out and the same dB moves the top by nearly all of itself, so a fixed 0.6
      // overstepped there and the trim swung back and forth. So the first step is sized from the measured output
      // (reachOf), and after that each slice's reach is learned from the song's own steps (two passes with the same
      // settings and the trim at least a quarter dB apart) and kept for the song.
      const canTrim = p.tone.on, BASE = [0, 0.55, 0.85, 0.95], SPAN = [0.55, 0.3, 0.1, 0.05];
      let reach = reachEst, seen = null; // seen: the pass before, if it had these settings
      const nextTrim = (m, scale = 1) => {
        const ex = topExcess(m);
        reach ??= reachOf(m);
        if (scale === 1) { // (the pass before a restraint had other settings: nothing to learn from that pair)
          if (seen && Math.abs(trim - seen.trim) >= 0.25) reach = reach.map((r, k) => (ex[k] > -90 && seen.ex[k] > -90 ? clamp((ex[k] - seen.ex[k]) / (trim - seen.trim), 0.4, 1.1) : r));
          seen = { trim, ex };
        }
        const over = Math.max(...ex) * scale + calm;
        if (Math.abs(over) < 0.15) return trim;
        let step = Infinity; // the step that brings the highest slice level with the original, each slice by its own reach
        ex.forEach((e, k) => { if (e > -90) step = Math.min(step, -(e * scale + calm) / reach[k]); });
        return clamp(trim + step, -4, 0);
      };
      for (;;) {
        const pass = passes++;
        res = render(withTopTrim(structuredClone(p), trim), { makeup: mk, collect: true, front: true, progress: (f) => postMessage({ type: "progress", id: data.id, f: BASE[pass] + SPAN[pass] * f }) });
        m = measure(res.oL, res.oR);
        // headroom: the gain at which the limiter would touch only the top 0.01 % of the song. On a master already at full
        // level the peaks have nowhere to go, so the polished song stays a little quieter instead of being squeezed.
        const st = res.stats, allow = st.n * 1e-4; let top = st.pkHist.length - 1;
        for (let acc = 0; top > 0; top--) { acc += st.pkHist[top]; if (acc > allow) break; }
        const ceilDet = 10 ** ((p.out.ceiling - 0.25) / 20), mkHead = mk + p.out.gain + DB(ceilDet / ((top + 1) / 512));
        // To the target the limiter may work, but by at most `lean` dB even on the song's loudest peak: so the reach is
        // counted from that peak, not from the top 0.01 %.
        let pk = st.pkHist.length - 1; while (pk > 0 && !st.pkHist[pk]) pk--;
        const mkReach = lean > 0 ? Math.min(mkHead, mk + p.out.gain + DB(ceilDet / ((pk + 1) / 512))) + lean : mkHead;
        mkHead0 = mkHead;
        loss = mk + (AN.lufs + p.out.gain - m.lufs); // dB of loudness the processing took out
        const mkLoud = loss - down;                  // the gain that lands on the level asked for
        if (pass === 0 && data.budget > 0 && loss > data.budget + 0.15) { // too heavy for a polish: hold the low-end cuts back and go again
          restraint = clamp(data.budget / loss, 0.3, 1);
          p = restrain(structuredClone(data.p), restraint, data.locked ?? {});
          mk = match ? clamp(Math.min(loss * restraint - down, full ? 99 : mkReach), -30, 12) : 0;
          if (canTrim) trim = nextTrim(m, restraint);
          continue;
        }
        const mkNext = match ? clamp(full ? mkLoud : Math.min(mkLoud, mkReach), -30, 12) : 0;
        capped = match && !full && mkReach < mkLoud - 0.2;
        const next = canTrim ? nextTrim(m) : trim; // calm: Clean up above 50 % asks for the top that far under the original
        const moved = Math.abs(next - trim);
        if (pass === 3 || (Math.abs(mkNext - mk) <= 0.25 && moved <= 0.2)) { makeupEst = mkNext; break; }
        mk = mkNext; trim = next;
      }
      if (canTrim) reachEst = reach;
      const { pkHist, ...stats } = res.stats; // (the histogram stays here)
      postMessage({ type: "measured", id: data.id, makeup: mk, next: makeupEst, trim, passes, capped, restraint, loss, aim: AN.lufs - down + p.out.gain, lean, head: mkHead0, out: { lufs: m.lufs, mid: m.mid, corr: m.corr, change: m.change, tp: truePeak(res.oL, res.oR), top: topExcess(m) }, stats });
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
