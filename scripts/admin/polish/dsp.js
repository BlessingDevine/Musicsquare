// Squaredrum Polish: the processing chain, plain JS so the same code runs live (worklet.js, while you listen)
// and offline (worker.js, to measure and to export). Stereo in, stereo out, sample by sample.
//
// Order: low tighten → tone match → mud cut → vocal focus → de-fizz → air → punch → warmth → stereo → leveler
//        → output gain / level match → dry/wet → look-ahead limiter (ceiling dBTP, intersample-aware).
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

export const TONE_BANDS = [40, 80, 160, 315, 630, 1250, 2500, 5000, 10000, 16000];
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
    low: { on: true, hp: 30, slope: 12, monoBelow: 120, mono: 0.8, boomFreq: 70, boomCut: 2, boomThresh: -12 },
    tone: { on: true, amount: 1, gains: TONE_BANDS.map(() => 0), top: 0 }, // top: the top trim (dB, ≤ 0), set by measuring
    mud: { on: true, freq: 320, q: 1, depth: 0, thresh: -22, dynamic: true },
    vocal: { on: true, freq: 2700, presence: 0.3, tail: 0, tailRelease: 180 },
    fizz: { on: true, freq: 10200, thresh: -31, max: 4, attack: 1, release: 60, width: "normal", band2: false, freq2: 4500, thresh2: -30, max2: 3 },
    air: { on: true, freq: 12000, air: 0, sparkle: 0, duck: 0.7 },
    punch: { on: true, attack: 0, sustain: 0, band: "full" },
    warmth: { on: true, drive: 0.15, tone: 0, character: "tube" },
    stereo: { on: true, width: 1, stabilize: 0, from: 2500, thresh: 2 },
    level: { on: true, allowance: 2, amount: 1, range: 3, target: -14 },
    out: { gain: 0, makeup: 0, match: true, mix: 1, ceiling: -1 },
    listen: null, // "low" | "mud" | "vocal" | "fizz" | "fizz2": hear only what that module works on
  };
}

export class Chain {
  constructor(sr) {
    this.sr = sr;
    const B = () => new Biquad();
    this.f = {
      hp: [B(), B(), B(), B()], // L1 L2 R1 R2
      monoHp: [B()],
      boomDet: B(), boom: [B(), B()],
      tone: TONE_BANDS.map(() => [B(), B()]), topShelf: [B(), B()],
      mudDet: B(), mud: [B(), B()],
      pres: [B()], presBp: B(), // presence on the mid only; presBp: that band alone, for Listen
      fizzDet: B(), fizz: [B(), B()], fizz2Det: B(), fizz2: [B(), B()],
      airShelf: [B(), B()], sparkHp: [B(), B()], sparkOut: [B(), B()],
      punch: [B(), B()], punchDet: B(),
      warmLo: [B(), B()], warmHi: [B(), B()], tapeLp: [B(), B()], satLp: [B(), B()], satOut: [B(), B()],
      sideLp: B(), midHp: B(),
      kShelf: [B(), B()], kHp: [B(), B()],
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
    this.stats = null;
    this.setParams(defaultParams());
  }

  get latency() { return this.L + OSH + 1; }

  setParams(p) {
    this.p = p;
    const sr = this.sr, f = this.f;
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
    f.kShelf.forEach((b) => b.set("highshelf", 1681, 0.707, 4, sr)); f.kHp.forEach((b) => b.set("hp", 38, 0.5, 0, sr));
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
  }

  /** Turn on gathering of what each module did (offline renders). Sums are per sample; divide by n. */
  collect() {
    this.stats = { n: 0, boom: 0, mud: 0, fizz: 0, fizz2: 0, fizzMax: 0, tail: 0, punch: 0, stab: 0, lev: 0, levMax: 0, lim: 0, limMax: 0, limBusy: 0,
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
    const n = inL.length, cap = this.gq.length, L = this.L, D = L + OSH + 1;
    for (let i = 0; i < n; i++) {
      const xl = inL[i], xr = inR[i];
      let l = xl, r = xr, lis = 0, lisR = 0, haveLis = false;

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
    }
  }

  /** fairDb: how much quieter polished is than the original (dB; negative = louder). The louder one is turned down by it. */
  setAB(ab, fairDb) { this.ab = ab; this.fairPol = LIN(Math.min(0, fairDb)); this.fairOrig = LIN(Math.min(0, -fairDb)); }
}

export { DB, LIN };
