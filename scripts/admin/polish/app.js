// Squaredrum Polish: the page. Opens a song, has the worker listen to it, turns what it found into settings
// (auto), lets you push them (Fix, macros, Pro knobs), plays it live through the worklet with seamless A/B,
// re-measures the result in the background, and exports through Admin (which asks where to save).
import { Biquad, biquadDb, CHAR_SCALE, defaultParams, RESO_MAX, restrain, TONE_BANDS, TOP_SHELF, TR_OCT, withTopTrim } from "./dsp.js";

const $ = (id) => document.getElementById(id);
const TOKEN = window.POLISH_TOKEN;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const ls = (k, d) => { try { const v = localStorage.getItem("polish." + k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem("polish." + k, JSON.stringify(v)); } catch {} };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const hz = (v) => (v < 1000 ? `${Math.round(v)} Hz` : `${(v / 1000).toFixed(1)} kHz`);
const num = (x, d = 1) => x.toFixed(d).replace("-", "−");
const cutDb = (x) => (x > 0.04 ? `−${x.toFixed(1)} dB` : "0.0 dB");
const sdb = (v, d = 1) => `${v > 0.04 ? "+" : v < -0.04 ? "−" : ""}${Math.abs(v).toFixed(d)} dB`;
const getP = (o, path) => path.split(".").reduce((a, k) => a?.[k], o);
const setP = (o, path, v) => { const ks = path.split("."); const last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };

// ---------------------------------------------------------------- song types and sources

const TYPES = {
  custom: { name: "Custom", note: "No genre bias. Auto goes by the audio alone." },
  pop: { name: "Pop", presence: 0.4, air: 0.4, note: "Clear voice, calm top, a balanced low end." },
  hiphop: { name: "Hip-Hop & Trap", tilt: 0.4, boom: 0.7, monoBelow: 130, punch: 0.3, punchBand: "low", fizz: 1.2, note: "808 weight kept, lows mono, hi-hat fizz calmed." },
  rnb: { name: "R&B & Soul", air: 0.4, warmth: 0.08, band2: true, tail: 0.6, char: "tube", note: "Silky top, sibilance under control, warm Tube, room left around the voice." },
  afrobeats: { name: "Afrobeats", punch: 0.5, air: 0.2, note: "Crisp percussion without the harshness; the groove left alone." },
  amapiano: { name: "Amapiano", tilt: 0.5, monoBelow: 100, boom: 0.4, note: "The log drum is the sound: gentle boom cut, deep lows kept." },
  afrohouse: { name: "Afro House", tilt: 0.3, monoBelow: 100, punch: 0.5, punchBand: "low", level: 0.5, note: "Deep mono low end; long builds left alone." },
  reggaeton: { name: "Reggae, Dancehall & Reggaeton", punch: 0.5, monoBelow: 110, boom: 0.7, note: "Tight low end with the bass still big." },
  edm: { name: "EDM & Dance", monoBelow: 140, width: 0.08, punch: 0.5, punchBand: "low", level: 0.15, note: "Mono low end, calm top. Drops are never levelled." },
  gospel: { name: "Gospel & Worship", presence: 0.3, tail: 0.5, note: "Voice and choir forward; big reverbs mostly kept." },
  rock: { name: "Rock & Pop-Punk", mud: 1.2, fizz: 1.2, punch: 0.4, punchBand: "snare", note: "Cleaner guitar low mids, calmer cymbals." },
  metal: { name: "Metal & Heavy", mud: 1.4, fizz: 1.3, band2: true, airScale: 0, punch: 0.5, punchBand: "snare", level: 1.2, note: "Strong mud and fizz control, a steady level." },
  country: { name: "Acoustic, Folk & Country", mud: 1.1, air: 0.3, tail: 0.8, punch: -1, level: 0.5, presence: 0.3, note: "Boxy guitar opened up, shorter reverb tails, dynamics kept." },
  ballad: { name: "Ballad & Piano", level: 0.4, punch: -1, presence: 0.3, air: 0.3, reso: 0.6, note: "Dynamics protected; only a gentle cleanup." },
  lounge: { name: "Lounge & Downtempo", tilt: 0.6, mud: 0.5, boom: 0.5, tone: 0.6, level: 0.4, punch: -1, widthKeep: true, note: "Warm and deep by design: a light tidy-up of the lows only, dynamics kept." },
  lofi: { name: "Lo-fi & Chill", airScale: 0, fizz: 0.5, tone: 0.5, punch: -1, noise: 0, char: "tape", note: "The dull top is the style: only the lows get cleaned, with Tape added." },
  cinematic: { name: "Cinematic & Orchestral", level: 0.15, tail: 0, punch: -1, tone: 0.5, stab: 0, reso: 0.6, widthKeep: true, note: "Dynamics and the hall protected. Only mud and harsh peaks are touched." },
  jazz: { name: "Jazz, Blues & Vintage", warmth: 0.05, width: -0.05, punch: -1, level: 0.4, tone: 0.6, noise: 0.7, reso: 0.6, char: "tube", note: "Warm and natural, a slightly narrow image, Tube." },
  ambient: { name: "Ambient & Atmospheric", light: 0.6, stab: 0, tail: 0, level: 0.3, punch: -1, widthKeep: true, note: "A light touch. Width and movement are part of the style." },
};
const SOURCES = [["full", "Full mix"], ["vocals", "Vocals"], ["beat", "Beat"], ["bass", "Bass"], ["inst", "Instrumental"]];
const CHARS = [["clean", "Clean"], ["tape", "Tape"], ["tube", "Tube"]];
const MACROS = [
  ["cleanup", "Clean up", "Less mud, boom and fizz"],
  ["clarity", "Clarity", "Voice forward, more air"],
  ["punch", "Punch", "Snappier drums"],
  ["width", "Width", "Wider, steadier stereo"],
  ["warmth", "Warmth", "Saturation"],
];

// ---------------------------------------------------------------- state

const S = {
  name: "", an: null, buf: null, ctx: null, node: null, src: null, playing: false, startAt: 0, offset: 0, peaks: null,
  songType: ls("songType", "custom"), source: "full", character: ls("character", "tube"),
  mode: ls("mode", "simple"), fix: ls("fix", 70),
  macros: Object.fromEntries(MACROS.map(([k]) => [k, 50])),
  over: {}, ab: 1, fair: ls("fair", true), listen: null,
  p: defaultParams(), auto: null, makeup: 0,
  meas: null, measuring: false, dirty: false, measId: 0, measTimer: 0, fmt: ls("fmt", "wav24"),
  file: null, vocals: null, vocalDb: null, vocalCheck: 0, sourceAuto: false, live: null, engaged: {},
  topTrim: 0, loading: false, // topTrim: the shelf (dB ≤ 0) that keeps the top no louder than the original
  restraint: 1, askBudget: false, // restraint: how far the low-end cuts are held back on a full song (set by the first measure)
};
if (!TYPES[S.songType]) S.songType = "custom";
const cssCache = new Map();

// ---------------------------------------------------------------- auto: what the analysis asks for

/** Turns the analysis into "as found" settings (what Balanced 70 % with macros at 50 % applies). */
function autoBase(an, source, typeId) {
  const T = TYPES[typeId] ?? TYPES.custom, p = defaultParams();
  // de-clip: the worker found where the loudest samples pile up against a wall (an.clip). No wall: nothing to rebuild.
  p.declip.peak = an.clip.peak; p.declip.depth = an.clip.found ? an.clip.depth : 0;
  // de-noise: the hiss floor the worker learned from the song's silences (an.noise). No silence to learn from, or a
  // floor too low to hear: nothing to take out. 8 dB is what Balanced takes off it (Fix and Clean up scale that).
  const nz = an.noise ?? { found: false };
  p.denoise.floor = nz.found ? nz.floor : null;
  p.denoise.amount = nz.found && !nz.low ? 8 * (T.noise ?? 1) : 0;
  // reso: resolve() picks the tones the worker heard ringing (an.reso), from the From knob up
  p.reso.depth = T.reso ?? 1;
  p.reso.track = an.track ?? null; // Tracking mode's lines: how far this song's peaks usually stand out
  // low tighten
  p.low.hp = an.sub > -8 ? 32 : 25;
  p.low.monoBelow = T.monoBelow ?? 120;
  p.low.mono = an.lowSide > -12 ? 0.8 : an.lowSide > -20 ? 0.55 : 0.35;
  p.low.boomFreq = an.boom.freq;
  p.low.boomCut = clamp(an.boom.excess * 0.35 + Math.max(0, an.boom.low) * 0.3, 0, 3) * (T.boom ?? 1);
  p.low.boomThresh = Math.round(an.boom.p70 * 10) / 10;
  // tone match: broad balance, 80 Hz–5 kHz only (low tighten and air look after the ends)
  // auto only ever cuts above 1.2 kHz: on AI songs the top is where hiss and artifacts live, so brightening is yours (Clarity)
  p.tone.gains = TONE_BANDS.map((fc, i) => {
    if (fc < 60 || fc > 6000) return 0;
    // a nudge toward the neutral curve, not a re-voicing: 30 % of the way, 1.5 dB at most per band
    // (at 50 % / 2.5 dB it alone took 1.7–2.4 dB of loudness out of warm songs: qa 2026-12-01)
    const g = clamp(-an.tone[i] * 0.3 + (T.tilt ?? 0) * -Math.log2(fc / 1000) * 0.5, -1.5, 1.5);
    return fc > 1200 ? Math.min(0, g) : g;
  });
  p.tone.amount = T.tone ?? 1;
  // smart EQ: the song's usual balance, so each section can be steered back to it
  if (an.smart) { p.smart.ref = an.smart.ref; p.smart.lvl = an.smart.lvl; }
  // mud
  p.mud.freq = an.mud.freq; p.mud.q = 1;
  p.mud.depth = an.mud.excess > 1 ? clamp((an.mud.excess - 0.5) * 0.5, 0, 3) * (T.mud ?? 1) : 0;
  p.mud.thresh = Math.round(an.mud.p50 * 10) / 10;
  // vocal focus
  p.vocal.freq = an.presence.freq;
  p.vocal.presence = 0; // Clarity above 50 % adds it
  p.vocal.tail = an.tail > 1 ? clamp(an.tail * 0.5, 0, 3) * (T.tail ?? 1) : 0;
  // de-fizz
  p.fizz.freq = an.fizz.freq;
  p.fizz.thresh = Math.round((an.fizz.p50 * 0.4 + an.fizz.p80 * 0.6) * 10) / 10; // between typical and loud: catches more of the fizz
  p.fizz.max = clamp(an.fizz.spike * 0.7, 2, 6);
  if (an.fizz2) {
    p.fizz.freq2 = an.fizz2.freq;
    p.fizz.thresh2 = Math.round((an.fizz2.p80 + 1.5) * 10) / 10;
    p.fizz.max2 = clamp(an.fizz2.spike * 0.45, 1, 4);
    p.fizz.band2 = an.fizz2.spike > 6 || an.harsh > 1.5;
  }
  // air: open a dark top, less if it's fizzy
  p.air.air = 0; // Clarity above 50 % adds air; auto never lifts the hiss
  p.punch.attack = 0; // Punch above 50 % adds attack
  p.warmth.drive = 0.12 + (T.warmth ?? 0); // low-band only (dsp.js), so it warms without grit
  // stereo: auto only narrows a very wide top; Width above 50 % widens
  p.stereo.width = (an.hiSide > -6 ? 0.95 : 1) + Math.min(0, T.width ?? 0);
  p.stereo.stabilize = an.jitter > 4 ? clamp((an.jitter - 4) * 0.5, 0, 2) : 0;
  // leveler
  p.level.target = Math.round(an.lufs * 10) / 10;
  p.level.amount = (an.lra > 5 || an.rise > 3 ? 1 : 0.5) * (T.level ?? 1);
  p.level.range = clamp(an.lra * 0.4, 1.5, 4);

  // what the source is changes what makes sense
  if (source === "vocals") { p.low.hp = 80; p.low.monoBelow = 150; p.low.mono = 1; p.low.boomCut = 0; p.punch.attack = 0; p.stereo.width = 1; p.stereo.stabilize = 0; p.tone.amount *= 0.5; }
  if (source === "beat") { p.vocal.on = false; p.fizz.band2 = false; }
  if (source === "bass") { p.low.hp = 25; p.low.monoBelow = 150; p.low.mono = 1; p.fizz.on = false; p.air.air = 0; p.vocal.on = false; p.stereo.width = 1; p.stereo.stabilize = 0; }
  if (source === "inst") { p.vocal.on = false; p.fizz.band2 = false; } // no voice: nothing to bring forward, no sibilance band

  // song type extras
  if (T.fizz) { p.fizz.max = clamp(p.fizz.max * T.fizz, 0, 10); p.fizz.max2 = clamp(p.fizz.max2 * T.fizz, 0, 10); }
  if (T.band2 && an.fizz2 && (source === "full" || source === "vocals")) p.fizz.band2 = true;
  if (T.airScale !== undefined) p.air.airScale = T.airScale; // genres where added air never suits (Metal, Lo-fi)
  if (T.stab !== undefined) p.stereo.stabilize *= T.stab;
  if (T.widthKeep) p.stereo.width = Math.max(1, p.stereo.width);
  if (T.punchBand) p.punch.band = T.punchBand;
  if (T.light) { const k = T.light; p.low.boomCut *= k; p.mud.depth *= k; p.fizz.max *= k; p.fizz.max2 *= k; p.tone.amount *= k; p.vocal.presence *= k; p.air.air *= k; p.denoise.amount *= k; p.reso.depth *= k; }
  return p;
}

/** Reso's tones: what the worker heard ringing from `from` up, strongest first, as many as the engine has bells for. */
const ringNodes = (an, from) => (an.reso?.nodes ?? []).filter((n) => n.f >= from).slice(0, RESO_MAX).map(({ f, cut, thr, span, whistle }) => ({ f, cut, thr, span, whistle }));

/** Auto, scaled by Fix and the macros, with your own knob changes on top. */
function resolve(withTrim = true) {
  const p = structuredClone(S.auto);
  const k = S.fix / 70, M = (m) => S.macros[m] / 50;
  const ck = k * M("cleanup"), cl = k * M("clarity");
  p.low.boomCut *= ck; p.low.mono = clamp(p.low.mono * Math.min(1.25, Math.sqrt(ck)), 0, 1);
  p.mud.depth *= ck; p.fizz.max *= ck; p.fizz.max2 *= ck;
  p.denoise.amount = Math.min(12, p.denoise.amount * ck); p.reso.depth *= ck; // hiss and ringing are cleaning too
  p.tone.amount = clamp(p.tone.amount * k, 0, 1.5);
  p.smart.amount = clamp(p.smart.amount * k, 0, 1);
  p.vocal.tail *= cl;
  // Clarity and Punch add nothing at 50 %. Above: presence (if there's a voice) + air, or attack on the hits.
  // Below: the voice sits back and the top darkens, or the hits soften.
  const way = (m) => (S.macros[m] - 50) / 50; // −1 … +1
  if (p.vocal.on) p.vocal.presence += way("clarity") * 1.5;
  p.air.air += way("clarity") * 2 * (way("clarity") > 0 ? p.air.airScale ?? 1 : 1);
  p.punch.attack += way("punch") * 3;
  p.stereo.width = clamp(1 + (p.stereo.width - 1) * k + ((S.macros.width - 50) / 50) * 0.2, 0, 2);
  p.stereo.stabilize *= k * M("width");
  p.warmth.drive = clamp(p.warmth.drive * M("warmth"), 0, 1);
  p.level.amount = clamp(p.level.amount * Math.min(k, 1.43), 0, 1);
  p.warmth.character = S.character;
  restrain(p, S.restraint); // a full, warm song: the low-end cuts held back so the polish doesn't thin it
  for (const [path, v] of Object.entries(S.over)) setP(p, path, v);
  // De-noise and Leveler are gone (Robert, 2026-12-11). Stereo has no card of its own: the Width slider runs it.
  p.denoise.on = false; p.level.on = false; p.stereo.on = true;
  p.reso.nodes = ringNodes(S.an, p.reso.from); // (after your changes: From is a knob)
  if (withTrim) withTopTrim(p, S.topTrim); // keep the top steady: cuts the worker found by measuring
  p.out.makeup = S.makeup;
  p.listen = S.listen;
  return p;
}

// ---------------------------------------------------------------- module controls (Pro knobs)

const kn = (path, label, min, max, fmt, o = {}) => ({ path, label, min, max, fmt, ...o });
const F = {
  hz, db: (v) => sdb(v), dbu: (v) => `${v.toFixed(1)} dB`, pct: (v) => `${Math.round(v * 100)} %`, ms: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`,
  q: (v) => v.toFixed(2), lu: (v) => `${v.toFixed(1)} LU`, x: (v) => v.toFixed(2), tp: (v) => `${v.toFixed(1)} dBTP`,
  reach: (v) => `${v.toFixed(2)} dB`, lufs: (v) => `${num(v)} LUFS`, sec: (v) => `${v.toFixed(1)} s`,
};
const MODS = [
  { id: "declip", name: "De-clip", c: "--c-clip", listen: "declip", knobs: [kn("declip.depth", "Reach", 0, 3, "reach"), kn("declip.amount", "Amount", 0, 1, "pct")] },
  { id: "reso", name: "Reso", c: "--c-reso", listen: "reso", knobs: [
      kn("reso.depth", "Depth", 0, 2, "pct"), kn("reso.q", "Sharpness", 6, 24, "q", { dimIf: (p) => p.reso.mode === "track" }), kn("reso.sens", "Sensitivity", -6, 6, "db"), kn("reso.from", "From", 1000, 6000, "hz", { log: true })],
    opts: [{ path: "reso.mode", items: [["classic", "Classic"], ["track", "Tracking"]] }] },
  { id: "low", name: "Low tighten", c: "--c-low", listen: "low", knobs: [
      kn("low.hp", "HP sub", 15, 120, "hz", { log: true }), kn("low.monoBelow", "Mono below", 60, 250, "hz", { log: true }), kn("low.mono", "Mono", 0, 1, "pct"),
      kn("low.boomCut", "Boom cut", 0, 8, "dbu"), kn("low.boomFreq", "Boom freq", 40, 140, "hz", { log: true }), kn("low.boomThresh", "Boom thresh", -50, 0, "dbu")],
    opts: [{ path: "low.slope", items: [[12, "12 dB/oct"], [24, "24 dB/oct"]] }] },
  { id: "tone", name: "Tone match", c: "--c-tone", knobs: [kn("tone.amount", "Amount", 0, 1.5, "pct")], mini: true },
  { id: "smart", name: "Smart EQ", c: "--c-smart", knobs: [
      kn("smart.amount", "Amount", 0, 1, "pct"), kn("smart.max", "Max", 0.5, 6, "dbu"), kn("smart.speed", "Speed", 1, 8, "sec"), kn("smart.gate", "Quiet hold", 3, 20, "dbu")] },
  { id: "mud", name: "Mud cut", c: "--c-mud", listen: "mud", knobs: [
      kn("mud.freq", "Freq", 150, 800, "hz", { log: true }), kn("mud.depth", "Depth", 0, 8, "dbu"), kn("mud.q", "Q", 0.5, 3, "q"), kn("mud.thresh", "Threshold", -50, 0, "dbu", { dimIf: (p) => !p.mud.dynamic })],
    opts: [{ path: "mud.dynamic", items: [[true, "Dynamic"], [false, "Fixed"]] }] },
  { id: "vocal", name: "Vocal focus", c: "--c-vocal", listen: "vocal", knobs: [
      kn("vocal.freq", "Freq", 1500, 6000, "hz", { log: true }), kn("vocal.presence", "Presence", -3, 4, "db"), kn("vocal.tail", "Tail tamer", 0, 6, "dbu"), kn("vocal.tailRelease", "Tail release", 50, 500, "ms")] },
  { id: "fizz", name: "De-fizz", c: "--c-fizz", listen: "fizz", listen2: "fizz2", knobs: [
      kn("fizz.freq", "Freq", 5000, 16000, "hz", { log: true }), kn("fizz.thresh", "Threshold", -60, 0, "dbu"), kn("fizz.max", "Max cut", 0, 10, "dbu"), kn("fizz.attack", "Attack", 0.1, 10, "ms", { log: true }),
      kn("fizz.release", "Release", 20, 300, "ms"), kn("fizz.freq2", "Freq 2", 3000, 8000, "hz", { log: true, dimIf: (p) => !p.fizz.band2 }),
      kn("fizz.thresh2", "Thresh 2", -60, 0, "dbu", { dimIf: (p) => !p.fizz.band2 }), kn("fizz.max2", "Max 2", 0, 10, "dbu", { dimIf: (p) => !p.fizz.band2 })],
    opts: [{ path: "fizz.width", items: [["narrow", "Narrow"], ["normal", "Normal"], ["wide", "Wide"]] }, { path: "fizz.band2", items: [[false, "1 band"], [true, "2 bands"]] }] },
  { id: "air", name: "Air", c: "--c-air", knobs: [
      kn("air.freq", "Freq", 6000, 16000, "hz", { log: true }), kn("air.air", "Air", -3, 6, "db"), kn("air.sparkle", "Sparkle", 0, 1, "pct"), kn("air.duck", "Fizz duck", 0, 1, "x")] },
  { id: "punch", name: "Punch", c: "--c-punch", knobs: [kn("punch.attack", "Attack", -6, 6, "db"), kn("punch.sustain", "Sustain", -6, 6, "db")],
    opts: [{ path: "punch.band", items: [["full", "Full"], ["low", "Low"], ["snare", "Snare"], ["high", "High"]] }] },
  { id: "warmth", name: "Warmth", c: "--c-warmth", knobs: [kn("warmth.drive", "Drive", 0, 1, "pct"), kn("warmth.tone", "Tone", -3, 3, "db")], effective: true },
  { id: "out", name: "Output", c: "--c-out", noToggle: true, knobs: [kn("out.target", "Target", -20, -8, "lufs", { dimIf: (p) => p.out.match !== "target" }), kn("out.limit", "Max limiting", 0, 6, "dbu", { dimIf: (p) => p.out.match !== "target" }), kn("out.gain", "Output", -12, 12, "db"), kn("out.mix", "Dry/Wet", 0, 1, "pct"), kn("out.ceiling", "Ceiling", -3, 0, "tp")],
    opts: [{ path: "out.match", items: [["target", "To target"], [true, "Match original"], ["full", "Match fully"], [false, "No match"]] }] },
];

const norm = (d, v) => (d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min));
const denorm = (d, n) => { n = clamp(n, 0, 1); const v = d.log ? d.min * Math.pow(d.max / d.min, n) : d.min + n * (d.max - d.min); return d.fmt === "hz" ? Math.round(v) : d.fmt === "lufs" ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100; };
const arcPath = (a0, a1, r = 17, c = 22) => {
  const pt = (a) => [c + r * Math.sin(a), c - r * Math.cos(a)];
  const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
const A0 = (-135 * Math.PI) / 180, A1 = (135 * Math.PI) / 180;

const knobEls = new Map();
// the loudness meter in the Output card: original and polished, against the target
const LUFS_HTML = `<div class="lufs" id="lufs" role="img" aria-label="Loudness of the original and the polished song">
  <div class="lrow"><span class="lk">IN</span><div class="ltrack"><i id="lufs-in"></i><u id="lufs-in-m" hidden></u><b class="ltarget" hidden></b></div><span class="lnum num" id="lufs-in-n">—</span></div>
  <div class="lrow"><span class="lk">OUT</span><div class="ltrack"><i id="lufs-out"></i><u id="lufs-out-m" hidden></u><b class="ltarget" hidden></b></div><span class="lnum num" id="lufs-out-n">—</span></div>
  <div class="lcap" id="lufs-cap">LUFS</div></div>`;
const LISTEN_OF = { declip: "declip", reso: "reso", low: "low", mud: "mud", vocal: "vocal", fizz: "fizz", fizz2: "fizz" }; // which module each Listen belongs to
function knobHTML(d) {
  return `<div class="knob" data-path="${d.path}" role="slider" tabindex="0" aria-label="${esc(d.label)}" aria-valuemin="${d.min}" aria-valuemax="${d.max}">
    <svg viewBox="0 0 44 44" aria-hidden="true"><path class="track" d="${arcPath(A0, A1)}" stroke-width="3.5" fill="none" stroke-linecap="round"/>
      <path class="arc" stroke="var(--c)" stroke-width="3.5" fill="none" stroke-linecap="round"/>
      <line class="ptr" x1="22" y1="22" x2="22" y2="10" stroke="var(--ink)" stroke-width="2" stroke-linecap="round"/></svg>
    <span class="lb">${esc(d.label)}</span><span class="vl"></span></div>`;
}
function paintKnob(el, d, v) {
  const n = clamp(norm(d, v), 0, 1), a = A0 + n * (A1 - A0);
  const zero = d.min < 0 && d.max > 0 ? A0 + norm(d, 0) * (A1 - A0) : A0;
  const arc = el.querySelector(".arc");
  if (Math.abs(a - zero) < 0.01) arc.removeAttribute("d"); else arc.setAttribute("d", a > zero ? arcPath(zero, a) : arcPath(a, zero));
  el.querySelector(".ptr").setAttribute("transform", `rotate(${(a * 180) / Math.PI} 22 22)`);
  el.querySelector(".vl").textContent = F[d.fmt](v);
  el.setAttribute("aria-valuenow", v); el.setAttribute("aria-valuetext", F[d.fmt](v));
  el.classList.toggle("set", d.path in S.over);
  el.classList.toggle("dim", !!d.dimIf?.(S.p));
}
function wireKnob(el, d) {
  let startY = 0, startN = 0, drag = false;
  const setN = (n) => { S.over[d.path] = denorm(d, n); changed(); };
  el.addEventListener("pointerdown", (e) => { if (!S.an) return; drag = true; startY = e.clientY; startN = norm(d, getP(S.p, d.path)); el.setPointerCapture(e.pointerId); e.preventDefault(); el.focus(); });
  el.addEventListener("pointermove", (e) => { if (drag) setN(startN + (startY - e.clientY) / (e.shiftKey ? 900 : 180)); });
  el.addEventListener("pointerup", () => (drag = false));
  el.addEventListener("pointercancel", () => (drag = false));
  el.addEventListener("dblclick", () => { delete S.over[d.path]; changed(); });
  el.addEventListener("wheel", (e) => { if (!S.an) return; e.preventDefault(); setN(norm(d, getP(S.p, d.path)) - Math.sign(e.deltaY) * (e.shiftKey ? 0.005 : 0.02)); }, { passive: false });
  el.addEventListener("keydown", (e) => {
    const step = { ArrowUp: 0.02, ArrowRight: 0.02, ArrowDown: -0.02, ArrowLeft: -0.02, PageUp: 0.1, PageDown: -0.1 }[e.key];
    if (step && S.an) { e.preventDefault(); e.stopPropagation(); setN(norm(d, getP(S.p, d.path)) + step); }
    else if ((e.key === "Delete" || e.key === "Backspace") && S.an) { e.preventDefault(); delete S.over[d.path]; changed(); }
  });
}

function buildMods() {
  const box = $("mods");
  box.className = `mods ${S.mode}`;
  knobEls.clear();
  box.innerHTML = MODS.map((m) => {
    const pro = S.mode === "pro";
    const head = `<h3>${esc(m.name)}<span class="sp"></span>
      ${m.listen && pro ? `<button type="button" class="listen" data-listen="${m.listen}" aria-pressed="false">Listen${m.listen2 ? " 1" : ""}</button>` : ""}
      ${m.listen2 && pro ? `<button type="button" class="listen" data-listen="${m.listen2}" aria-pressed="false">2</button>` : ""}
      ${m.noToggle ? "" : `<button type="button" class="tog" role="switch" data-on="${m.id}" aria-checked="true" aria-label="${esc(m.name)} on"></button>`}</h3>`;
    if (!pro) return `<article class="panel mod" data-mod="${m.id}" style="--c:var(${m.c})">${head}<div class="body"><div class="sum"></div><div class="sub2"></div>${m.id === "out" ? LUFS_HTML : `<div class="bar"><i></i></div>`}</div></article>`;
    const opts = (m.opts ?? []).map((o) => `<div class="seg" role="group" data-opt="${o.path}">${o.items.map(([v, t]) => `<button type="button" data-v='${JSON.stringify(v)}'>${esc(t)}</button>`).join("")}</div>`).join("");
    const vm = ["declip", "denoise", "reso", "low", "smart", "mud", "vocal", "fizz", "punch", "stereo", "level", "out"].includes(m.id) ? `<div class="vmeter" aria-hidden="true"><i></i></div>` : "";
    return `<article class="panel mod" data-mod="${m.id}" style="--c:var(${m.c})">${head}${vm}<div class="body">
      ${m.id === "out" ? LUFS_HTML : ""}
      ${m.mini ? `<canvas class="mini" id="tone-mini" aria-hidden="true"></canvas>` : ""}
      <div class="knobs">${m.knobs.map(knobHTML).join("")}</div>
      ${opts || m.effective ? `<div class="opts">${opts}${m.effective ? `<span class="note" id="warm-eff"></span>` : ""}</div>` : ""}
      ${m.id === "out" ? `<div class="opts"><span class="note" id="out-note"></span></div>` : ""}</div></article>`;
  }).join("");
  for (const m of MODS) for (const d of m.knobs) {
    const el = box.querySelector(`.knob[data-path="${d.path}"]`);
    if (el) { knobEls.set(d.path, [el, d]); wireKnob(el, d); }
  }
  box.querySelectorAll(".tog").forEach((b) => b.addEventListener("click", () => {
    if (!S.an) return;
    const id = b.dataset.on, on = !getP(S.p, `${id}.on`); S.over[`${id}.on`] = on;
    if (!on && S.listen && LISTEN_OF[S.listen] === id) { S.listen = null; postAB(); }
    changed();
  }));
  box.querySelectorAll(".listen").forEach((b) => b.addEventListener("click", () => { if (!S.an) return; S.listen = S.listen === b.dataset.listen ? null : b.dataset.listen; if (S.listen) S.ab = 1; changed(false); postAB(); }));
  box.querySelectorAll("[data-opt]").forEach((g) => g.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    if (!S.an) return;
    const v = JSON.parse(b.dataset.v); S.over[g.dataset.opt] = v;
    if (g.dataset.opt === "fizz.band2" && !v && S.listen === "fizz2") { S.listen = null; postAB(); }
    changed();
  })));
  paintAll();
}

// ---------------------------------------------------------------- notes and summaries

function stat(key) { const s = S.meas?.stats; return s && s.n ? s[key] / s.n : 0; }
/** The share of the song De-noise was at work on (its cut past half its Amount), by the last measurement. */
function noiseShare() { const s = S.meas?.stats; return s && s.n ? (s.noiseOn ?? 0) / s.n : 0; }
const share = (x) => `${x < 0.0995 ? (x * 100).toFixed(1) : Math.round(x * 100)} %`;
/** The most Reso eases any one tone by (dB). */
const resoDeepest = (p) => Math.min(9, Math.max(0, ...p.reso.nodes.map((n) => n.cut)) * p.reso.depth);
const listed = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

function toneText(p) {
  const g = TONE_BANDS.map((f, i) => [f, p.tone.gains[i] * p.tone.amount]).filter(([, v]) => Math.abs(v) >= 0.2).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2);
  return g.length ? g.map(([f, v]) => `${sdb(v)} at ${hz(f)}`).join(" · ") : "Already balanced";
}

/** Reso's card in Tracking mode: the deepest cut and the octave it works in most, by the last measurement. */
function trackSum(p, st) {
  const sub = st && st.n ? `Tracking · at work ${share((st.resoBusy ?? 0) / st.n)} of the song` : "Tracking: eases any tone that rings, as it rings";
  if (!p.reso.on || p.reso.depth < 0.01) return { sum: "Off", sub: "Tracking", act: 0 };
  if (!p.reso.track) return { sum: "Measures when a song opens", sub, act: 0 };
  if (!st || !st.n) return { sum: `Watching from ${hz(p.reso.from)} up`, sub, act: 0 };
  if (!(st.resoMax > 0.3)) return { sum: "Nothing rang out", sub, act: 0 };
  const oct = st.resoOct ?? [], most = oct.indexOf(Math.max(...oct));
  return { sum: `Up to −${st.resoMax.toFixed(1)} dB${most >= 0 && oct[most] > 0 ? `, mostly around ${hz(TR_OCT[most])}` : ""}`, sub, act: clamp(0.08 + stat("reso") / 1.5, 0, 1) };
}

/** Smart EQ's card: before measuring, where the song drifts most; after, the most it did and when. */
function smartSum(p, st) {
  const sub = st && st.n ? `At work ${share((st.smartBusy ?? 0) / st.n)} of the song` : "Keeps every section balanced";
  if (!p.smart.on || p.smart.amount <= 0) return { sum: "Off", sub: "Keeps every section balanced", act: 0 };
  if (!p.smart.ref) return { sum: "Measures when a song opens", sub, act: 0 };
  if (st && st.smartMax > 0.3) {
    const parts = [st.smartCut > 0.3 ? `${sdb(-st.smartCut)} at ${hz(st.smartCutF)} (${fmtTime(st.smartCutAt)})` : "", st.smartLift > 0.3 ? `${sdb(st.smartLift)} at ${hz(st.smartLiftF)} (${fmtTime(st.smartLiftAt)})` : ""].filter(Boolean);
    return { sum: `Up to ${parts.join(" · ")}`, sub, act: clamp(stat("smart") / 1.2, 0, 1) };
  }
  const d = S.an.smart?.drift;
  return { sum: d && Math.abs(d.dev) > 1.5 ? `Tone drifts ${sdb(d.dev)} at ${hz(d.f)} around ${fmtTime(d.t)}` : "Tone steady through the song", sub, act: 0 };
}

function summaries(p) {
  const on = (m) => p[m].on;
  const eff = p.warmth.drive * (CHAR_SCALE[p.warmth.character] ?? 0);
  const clip = S.an.clip, st = S.meas?.stats, tops = st ? st.declip / (S.an.dur / 60) : 0; // flat tops rebuilt a minute
  const tgt = p.out.match === "target", loud = S.an.lufs > p.out.target + 0.05, soft = S.an.lufs < p.out.target - 0.05;
  const nz = S.an.noise ?? { found: false }, busy = noiseShare(), tones = p.reso.nodes, deepest = resoDeepest(p);
  return {
    denoise: { sum: !on("denoise") ? "Off" : !nz.found ? "No silence to learn the hiss from" : p.denoise.amount < 0.05 ? (nz.low ? "Hiss too low to hear" : "Hiss left alone") : `Hiss −${p.denoise.amount.toFixed(1)} dB from ${hz(p.denoise.from)} up`,
      sub: S.engaged.denoise && st ? `At work ${share(busy)} of the song` : "Hiss lowered in the gaps", act: S.engaged.denoise ? clamp(0.08 + busy * 4, 0, 1) : 0 },
    reso: p.reso.mode === "track" ? trackSum(p, st) : { sum: !on("reso") ? "Off" : !tones.length ? ((S.an.reso?.nodes ?? []).length ? `Nothing ringing from ${hz(p.reso.from)} up` : "No ringing tones found") : p.reso.depth < 0.01 ? "Ringing left alone"
        : `Up to −${deepest.toFixed(1)} dB at ${tones.slice(0, 2).map((n) => hz(n.f)).join(" and ")}${tones.length > 2 ? ` + ${tones.length - 2} more` : ""}`,
      sub: "Ringing tones eased", act: S.engaged.reso ? clamp(0.08 + stat("reso") / 1.5, 0, 1) : 0 },
    declip: { sum: !on("declip") || p.declip.amount === 0 ? "Off" : !clip.found && p.declip.depth < 0.01 ? "No clipped peaks found" : !st ? "Rebuilds clipped peaks" : st.declip ? `${Math.round(tops)} flat tops a minute rebuilt, up to +${st.declipMax.toFixed(1)} dB` : "No flat tops at this reach",
      sub: "Clipped peaks rebuilt", act: on("declip") ? clamp(tops / 200, 0, 1) : 0 },
    low: { sum: on("low") ? `Mono ${Math.round(p.low.mono * 100)} % below ${p.low.monoBelow} Hz${p.low.boomCut > 0.1 ? ` · boom −${p.low.boomCut.toFixed(1)} dB` : ""}` : "Off", sub: "Tighter, mono low end", act: on("low") ? clamp(p.low.mono * 0.4 + stat("boom") / 2, 0, 1) : 0 },
    smart: smartSum(p, st),
    tone: { sum: on("tone") ? toneText(p) : "Off", sub: "Balanced tone overall", act: on("tone") ? clamp((p.tone.gains.reduce((a, g) => a + Math.abs(g), 0) * p.tone.amount) / 6, 0, 1) : 0 },
    mud: { sum: !on("mud") ? "Off" : p.mud.depth > 0.1 ? `Up to −${p.mud.depth.toFixed(1)} dB at ${hz(p.mud.freq)}` : "No mud problem found", sub: "Less boxy low mids", act: on("mud") ? clamp(stat("mud") / 1.5, 0, 1) : 0 },
    vocal: { sum: !on("vocal") ? (S.vocals === false ? "Off: no vocals in this song" : S.source !== "full" && S.source !== "vocals" ? "Off: no vocals in this source" : "Off") : [Math.abs(p.vocal.presence) > 0.05 ? `Presence ${sdb(p.vocal.presence)} at ${hz(p.vocal.freq)}` : "", p.vocal.tail > 0.1 ? `Reverb tails −${p.vocal.tail.toFixed(1)} dB between phrases` : ""].filter(Boolean).join(" · ") || "Nothing to change", sub: "Voice forward, drier", act: on("vocal") ? clamp(Math.abs(p.vocal.presence) / 3 + stat("tail") / 2, 0, 1) : 0 },
    fizz: { sum: !on("fizz") ? "Off" : `Up to −${p.fizz.max.toFixed(1)} dB at ${hz(p.fizz.freq)}${p.fizz.band2 ? ` · −${p.fizz.max2.toFixed(1)} dB at ${hz(p.fizz.freq2)}` : ""}`, sub: "Calmer harsh top end", act: on("fizz") ? clamp((stat("fizz") + stat("fizz2")) / 1.5, 0, 1) : 0 },
    air: { sum: !on("air") ? "Off" : Math.abs(p.air.air) > 0.1 || p.air.sparkle > 0 ? `${sdb(p.air.air)} around ${hz(p.air.freq)}${p.air.sparkle > 0 ? ` · sparkle ${Math.round(p.air.sparkle * 100)} %` : ""}` : "No air added", sub: "Open top end", act: on("air") ? clamp(Math.max(0, p.air.air) / 3 + p.air.sparkle, 0, 1) : 0 },
    punch: { sum: !on("punch") ? "Off" : p.punch.attack !== 0 || p.punch.sustain !== 0 ? `Attack ${sdb(p.punch.attack)}${p.punch.sustain ? ` · sustain ${sdb(p.punch.sustain)}` : ""}` : "Dynamics left alone", sub: "Snappier drums", act: on("punch") ? clamp(stat("punch"), 0, 1) : 0 },
    warmth: { sum: !on("warmth") ? "Off" : eff > 0 ? `${p.warmth.character[0].toUpperCase() + p.warmth.character.slice(1)} · ${Math.round(eff * 100)} % effective` : "Clean: no saturation", sub: "Saturation", act: on("warmth") ? clamp(eff * 3, 0, 1) : 0 },
    stereo: { sum: !on("stereo") ? "Off" : `Width ${Math.round(p.stereo.width * 100)} %${p.stereo.stabilize > 0.1 ? ` · steadied ${p.stereo.stabilize.toFixed(1)} dB` : ""}`, sub: "Steadier stereo", act: on("stereo") ? clamp(Math.abs(p.stereo.width - 1) * 3 + stat("stab"), 0, 1) : 0 },
    level: { sum: !on("level") || p.level.amount === 0 ? "Off" : `Turns down parts ${p.level.allowance.toFixed(1)} LU over the usual level`, sub: S.meas ? `At most ${cutDb(S.meas.stats.levMax)} · steady level` : "Steady level", act: on("level") ? clamp(stat("lev"), 0, 1) : 0 },
    out: { sum: `${!p.out.match ? "Level left alone" : tgt && S.meas?.capped ? `Stopped at ${num(polishedLufs())} LUFS: ${num(p.out.limit)} dB limiting max` : tgt && soft ? `Turned up to ${num(p.out.target)} LUFS` : tgt && loud ? `Turned down to ${num(p.out.target)} LUFS` : tgt ? `Already at ${num(p.out.target)} LUFS` : S.meas?.capped ? "Kept under the ceiling, a little quieter" : p.out.match === "full" ? "Level matched fully" : "Level matched"} · ceiling ${num(p.out.ceiling)} dBTP`, sub: S.meas ? `Limiter at most ${cutDb(S.meas.stats.limMax)}` : "", act: clamp(stat("lim") * 2, 0, 1) },
  };
}

function notes(p, an) {
  const T = TYPES[S.songType] ?? TYPES.custom, out = [];
  const add = (c, t) => out.push(`<li style="--c:var(${c})">${t}</li>`);
  add("--mute", `Song type: ${esc(T.name)}. ${esc(T.note)}`);
  if (S.vocals === null && S.vocalCheck) add("--c-vocal", "Checking for vocals…");
  else if (S.vocals === false) {
    const under = `${Math.abs(S.vocalDb).toFixed(0)} dB under the mix`;
    const why = S.vocalHow === "tone" ? `No vocals found: the lead sound (${under}) is a mellow, steady tone that comes and goes, so most likely a lead instrument and not a voice`
      : S.vocalHow === "words" ? `No vocals found: something voice-like sits ${under}, but with no words in it, so most likely a lead instrument`
      : `No vocals found (nothing voice-like: ${under})`;
    add("--c-vocal", `${why}.${S.vocalClose ? " It was a close call." : ""} Treated as an instrumental: Vocal focus and the sibilance band are off. Wrong? Set Source to Full mix.`);
  } else if (S.vocals === true) {
    const under = `${Math.abs(S.vocalDb).toFixed(0)} dB under the mix`;
    // a voice under about −7 dB with no word check behind it: a bright lead instrument (violin, duduk) can read the same
    const doubt = S.vocalClose ? " It was a close call: if this is an instrumental, set Source to Instrumental." : S.vocalHow !== "words" && S.vocalDb < -7 ? " A lead instrument can sound like one: if this is an instrumental, set Source to Instrumental." : "";
    add("--c-vocal", `${S.vocalHow === "words" ? `Vocals found: a quiet voice (${under}) with words in it.` : `Vocals found (the voice sits ${under}).`}${doubt}`);
  }
  if (p.declip.on && p.declip.amount > 0) {
    const st = S.meas?.stats, did = st && st.declip ? ` ${Math.round(st.declip / (an.dur / 60))} flat tops a minute rebuilt, up to +${st.declipMax.toFixed(1)} dB.` : "";
    if (an.clip.found) add("--c-clip", `Clipped peaks: the loudest samples pile up against a wall at ${num(an.clip.level)} dBFS${an.clip.sharp ? "" : ", blurred the way MP3 leaves them"}.${did || " De-clip rebuilds the flat tops."}`);
    else if (p.declip.depth >= 0.01) add("--c-clip", `No wall of clipped peaks was found, but De-clip is set to reach ${p.declip.depth.toFixed(2)} dB under the peak.${did}`);
    else add("--c-clip", "No clipped peaks found: the loudest samples thin out smoothly toward the peak, so De-clip has nothing to rebuild.");
  }
  if (p.denoise.on) {
    const nz = an.noise ?? { found: false }, lvl = nz.found ? `${num(nz.level)} dBFS, ${Math.round(-nz.rel)} dB under the song` : "";
    if (!nz.found) add("--c-noise", "No silence to learn the hiss from: this song never stops for the half second De-noise needs to hear its hiss alone, so it is left as it is.");
    else if (p.denoise.amount >= 0.05) {
      const at = nz.where.slice(0, 2).map(([a]) => fmtTime(a)), busy = noiseShare();
      add("--c-noise", `Hiss: when the music stops, a steady hiss is left at ${lvl} (heard alone around ${at.join(" and ")}). De-noise takes ${p.denoise.amount.toFixed(1)} dB off it from ${hz(p.denoise.from)} up, only where nothing louder covers it.${S.meas ? ` It is at work ${share(busy)} of the song.` : ""}`);
    } else if (nz.low) add("--c-noise", `The hiss between the notes sits at ${lvl}: too low to hear, so De-noise leaves it alone.`);
    else if (T.noise === 0) add("--c-noise", `Hiss found at ${lvl}. In this song type the hiss is part of the sound, so De-noise leaves it. Raise its Amount in Pro to lower it anyway.`);
    else add("--c-noise", `Hiss found at ${lvl}. De-noise is set to leave it (Amount 0).`);
  }
  if (p.reso.on && p.reso.depth >= 0.01) {
    const t = p.reso.nodes, all = an.reso?.nodes ?? [];
    if (t.length) {
      const whistles = t.every((n) => n.whistle);
      add("--c-reso", `Ringing: ${listed(t.map((n) => `${n.whistle ? "a whistle at " : ""}${hz(n.f)}`))} ${t.length > 1 ? "stand" : "stands"} out of the song much of the time. Reso eases ${t.length > 1 ? "each" : "it"} by up to ${resoDeepest(p).toFixed(1)} dB, ${whistles ? "while it is there" : "only while it rings out"}.`);
    } else if (all.length) add("--c-reso", `Nothing rings from ${hz(p.reso.from)} up (the tones found sit lower), so Reso has nothing to ease.`);
    else add("--c-reso", "No ringing tones found: nothing stands out of the song as a narrow peak for long, so Reso has nothing to ease.");
  }
  if (p.level.on && p.level.amount > 0) {
    if (an.rise > 2) add("--c-level", `Level rose ${an.rise.toFixed(1)} LU over the song. Leveler turns down parts more than ${p.level.allowance.toFixed(1)} LU above its usual level, up to ${p.level.range.toFixed(1)} dB.`);
    else add("--c-level", `Level is steady (range ${an.lra.toFixed(1)} LU). Leveler only catches parts over ${p.level.allowance.toFixed(1)} LU above the usual level.`);
  }
  if (p.fizz.on) {
    add("--c-fizz", `${an.fizz.spike > 7 ? "Harsh spikes" : "Some fizz"} around ${hz(p.fizz.freq)}. De-fizz turns it down by up to ${p.fizz.max.toFixed(1)} dB whenever it flares.`);
    if (p.fizz.band2) add("--c-fizz", `Sibilance around ${hz(p.fizz.freq2)}. Band 2 up to ${p.fizz.max2.toFixed(1)} dB.`);
  }
  if (p.vocal.on && p.vocal.tail > 0.1) add("--c-vocal", `Wide reverb tails between phrases. Tail tamer up to ${p.vocal.tail.toFixed(1)} dB.`);
  if (p.vocal.on && Math.abs(p.vocal.presence) > 0.1) add("--c-vocal", `Presence ${sdb(p.vocal.presence)} at ${hz(p.vocal.freq)} (Clarity).`);
  if (p.mud.on && p.mud.depth > 0.1) add("--c-mud", `Boxy low mids around ${hz(p.mud.freq)}. Mud cut up to ${p.mud.depth.toFixed(1)} dB${p.mud.dynamic ? ", only when it builds up" : ""}.`);
  if (p.low.on && p.low.boomCut > 0.1) add("--c-low", `Boom at ${hz(p.low.boomFreq)}. Cut up to ${p.low.boomCut.toFixed(1)} dB when it swells.`);
  if (p.low.on && p.low.mono > 0) add("--c-low", `${an.lowSide > -12 ? "Wide, wandering lows" : "Lows"}: ${Math.round(p.low.mono * 100)} % mono below ${p.low.monoBelow} Hz, sub high-pass at ${p.low.hp} Hz.`);
  if (S.restraint < 0.95) add("--c-mud", `This song is full and warm, and a polish shouldn't thin it: the low-end cuts are held back to ${Math.round(S.restraint * 100)} %. Want more? Go Strong, or raise Clean up.`);
  if (p.tone.on && p.tone.amount > 0) add("--c-tone", `Balance nudged toward a neutral curve: ${toneText(p)}.`);
  if (p.air.on && p.air.air > 0.1) add("--c-air", `Air ${sdb(p.air.air)} around ${hz(p.air.freq)} and up (Clarity), easing off when de-fizz works.`);
  if (p.air.on && p.air.air < -0.1) add("--c-air", `Top darkened ${sdb(p.air.air)} around ${hz(p.air.freq)} and up (Clarity).`);
  if (p.punch.on && Math.abs(p.punch.attack) > 0.1) add("--c-punch", `Attack ${sdb(p.punch.attack)} on hits (Punch).`);
  if (p.tone.on && S.topTrim < -0.1) add("--c-tone", `${S.macros.cleanup > 50 ? "Top calmed (Clean up)" : "Top kept steady"}: cleaning the lows would have left it louder than in the original, so everything above about 2 kHz is eased back ${sdb(S.topTrim)}.`);
  if (p.tone.on && p.tone.amount > 0) add("--mute", "Nothing above 1.2 kHz is boosted automatically: the top only gets cleaned. Raise Clarity for more air and presence, lower it for less.");
  if (p.stereo.on && Math.abs(p.stereo.width - 1) > 0.02) add("--c-stereo", `Stereo width ${Math.round(p.stereo.width * 100)} % above ${hz(p.stereo.from)}.`);
  if (p.stereo.on && p.stereo.stabilize > 0.1) add("--c-stereo", `Stereo jumps around up top. Steadied up to ${p.stereo.stabilize.toFixed(1)} dB.`);
  const quieter = S.meas ? (S.meas.aim ?? an.lufs + p.out.gain) - polishedLufs() : 0;
  if (p.out.match === "target" && S.meas && !S.listen) {
    const lim = cutDb(S.meas.stats.limMax);
    if (S.meas.capped) add("--c-out", `Loudness: it comes in at ${num(an.lufs)} LUFS. Reaching ${num(p.out.target)} LUFS would take more than ${num(p.out.limit)} dB of limiting, so it stops at ${num(polishedLufs())} LUFS instead of being squashed (limiter at most ${lim}). Pro → Output → Max limiting lets it go further.`);
    else if (an.lufs > p.out.target + 0.05) add("--c-out", `Loudness: it comes in at ${num(an.lufs)} LUFS and goes out at ${num(polishedLufs())} LUFS: turned down to the ${num(p.out.target)} LUFS target.`);
    else if (an.lufs < p.out.target - 0.05) add("--c-out", `Loudness: it comes in at ${num(an.lufs)} LUFS and goes out at ${num(polishedLufs())} LUFS: turned up to the ${num(p.out.target)} LUFS target. The limiter holds the peaks under ${num(p.out.ceiling)} dBTP (at most ${lim}).`);
    else add("--c-out", `Loudness: it comes in at ${num(an.lufs)} LUFS, already at the ${num(p.out.target)} LUFS target, so the level is kept.`);
  }
  if (S.meas?.capped && quieter > 0.3 && p.out.match !== "target") add("--c-out", `This master is already at full level (peaks at ${an.tp > 0 ? "+" : ""}${num(an.tp)} dBTP), so the polished song comes out ${quieter.toFixed(1)} dB quieter instead of being squeezed through the limiter. Fair compare still plays both equally loud, and mastering sets the final loudness.`);
  else if (an.tp > -1 && p.out.match !== "target") add("--c-out", `Original peaks at ${an.tp > 0 ? "+" : ""}${num(an.tp)} dBTP. The ceiling holds the result at ${num(p.out.ceiling)} dBTP.`);
  return out.join("");
}

// ---------------------------------------------------------------- painting

function paintAll() {
  const p = S.p, an = S.an;
  document.querySelectorAll("#mode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  document.querySelectorAll("#ab button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.ab) === S.ab)));
  $("fair").setAttribute("aria-pressed", String(S.fair));
  document.querySelectorAll("#strength button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.fix) === S.fix)));
  document.querySelectorAll("#source button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === S.source)));
  document.querySelectorAll("#character button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === S.character)));
  $("st-name").textContent = TYPES[S.songType].name;
  document.querySelectorAll("#st-grid .stopt").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === S.songType)));
  $("fix-v").innerHTML = `${S.fix}<small>%</small>`;
  $("dial-arc").setAttribute("stroke-dasharray", `${(311 * S.fix) / 100} 415`);
  $("dial").setAttribute("aria-valuenow", S.fix);
  for (const [key] of MACROS) { $(`m-${key}`).value = S.macros[key]; $(`mv-${key}`).textContent = `${S.macros[key]} %`; }
  for (const [path, [el, d]] of knobEls) paintKnob(el, d, getP(p, path));
  S.engaged = an ? engagedMap(p) : {};
  document.querySelectorAll("#mods .mod").forEach((card) => {
    const id = card.dataset.mod, on = id === "out" ? true : p[id].on;
    card.classList.toggle("off", !on);
    card.classList.toggle("on", on && !!S.engaged[id]);
    card.classList.toggle("idle", on && !S.engaged[id]);
    card.querySelector(".tog")?.setAttribute("aria-checked", String(on));
    card.querySelectorAll(".listen").forEach((b) => { b.setAttribute("aria-pressed", String(S.listen === b.dataset.listen)); b.disabled = !on || (b.dataset.listen === "fizz2" && !p.fizz.band2); });
    card.querySelectorAll("[data-opt]").forEach((g) => { const v = JSON.stringify(getP(p, g.dataset.opt)); g.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === v))); });
  });
  const changes = Object.keys(S.over).length + MACROS.filter(([k]) => S.macros[k] !== 50).length;
  $("reset").disabled = !an || (changes === 0 && !S.listen);
  $("presets").disabled = !an;
  if (!an) return;
  $("autoline").innerHTML = `AUTO: <em>${esc(TYPES[S.songType].name)}</em> · ${esc(SOURCES.find(([v]) => v === S.source)[1])} · ${changes ? `${changes} change${changes > 1 ? "s" : ""}` : "as found"}${S.listen ? " · <em>listening to one module</em>" : ""}`;
  const sums = summaries(p);
  document.querySelectorAll("#mods.simple .mod").forEach((card) => {
    const s = sums[card.dataset.mod];
    card.querySelector(".sum").textContent = s.sum; card.querySelector(".sub2").textContent = s.sub;
    const bar = card.querySelector(".bar i"); if (bar) bar.style.width = `${Math.round(s.act * 100)}%`;
  });
  const eff = $("warm-eff");
  if (eff) eff.textContent = `${S.character.toUpperCase()} · ${Math.round(p.warmth.drive * (CHAR_SCALE[S.character] ?? 0) * 100)} % effective`;
  const on = $("out-note");
  if (on) on.textContent = `Gain on the way out ${sdb(S.makeup)}`;
  paintReadout();
  paintLufs();
  drawSpectrum();
  drawToneMini();
  paintLive();
}

/** Which modules actually do something on this song with these settings. */
function engagedMap(p) {
  const eff = p.warmth.drive * (CHAR_SCALE[p.warmth.character] ?? 0);
  return {
    declip: p.declip.on && p.declip.amount > 0 && (S.an.clip.found || p.declip.depth >= 0.01),
    denoise: p.denoise.on && p.denoise.amount >= 0.05 && !!p.denoise.floor,
    reso: p.reso.on && p.reso.depth >= 0.01 && (p.reso.mode === "track" ? !!p.reso.track : p.reso.nodes.length > 0),
    low: p.low.on && (p.low.mono > 0.01 || p.low.boomCut > 0.1 || p.low.hp > 20),
    smart: p.smart.on && p.smart.amount > 0 && !!p.smart.ref,
    tone: p.tone.on && ((p.tone.amount > 0 && p.tone.gains.some((g) => Math.abs(g) > 0.1)) || (p.tone.top ?? 0) < -0.1),
    mud: p.mud.on && p.mud.depth > 0.1,
    vocal: p.vocal.on && (Math.abs(p.vocal.presence) > 0.1 || p.vocal.tail > 0.1),
    fizz: p.fizz.on && (p.fizz.max > 0.1 || (p.fizz.band2 && p.fizz.max2 > 0.1)),
    air: p.air.on && (Math.abs(p.air.air) > 0.1 || p.air.sparkle > 0),
    punch: p.punch.on && (Math.abs(p.punch.attack) > 0.1 || Math.abs(p.punch.sustain) > 0.1),
    warmth: p.warmth.on && (eff > 0 || Math.abs(p.warmth.tone) > 0.1),
    stereo: p.stereo.on && (Math.abs(p.stereo.width - 1) > 0.01 || p.stereo.stabilize > 0.1),
    level: p.level.on && p.level.amount > 0,
    out: true,
  };
}

/** Full scale (dB) of each module's live meter. */
function meterMax(id, p) {
  return { declip: 3, denoise: p.denoise.amount, reso: p.reso.mode === "track" ? Math.min(12, 6 * p.reso.depth) : resoDeepest(p), low: p.low.boomCut, smart: p.smart.max, mud: p.mud.depth, vocal: p.vocal.tail, fizz: Math.max(p.fizz.max, p.fizz.band2 ? p.fizz.max2 : 0), punch: Math.max(Math.abs(p.punch.attack), Math.abs(p.punch.sustain)), stereo: p.stereo.stabilize, level: p.level.range, out: 3 }[id] ?? 0;
}

/** While polished plays: a module lights up while it is cutting, and its meter shows how much. */
function paintLive() {
  const p = S.p, live = S.playing && S.ab === 1 && S.live ? S.live : null;
  document.querySelectorAll("#mods .mod").forEach((card) => {
    const id = card.dataset.mod, max = meterMax(id, p);
    let v = live?.[id] ?? 0;
    if (id === "mud" && !p.mud.dynamic && live) v = p.mud.depth; // a fixed cut is always working
    const frac = max > 0.05 ? clamp(v / max, 0, 1) : 0;
    const on = id === "out" || p[id].on;
    card.classList.toggle("hot", !!live && on && !!S.engaged[id] && v > 0.3 && max > 0.05);
    const vm = card.querySelector(".vmeter i"); if (vm) vm.style.height = `${Math.round(frac * 100)}%`;
    const bar = card.querySelector(".bar i");
    if (bar && live && id in live) bar.style.width = `${Math.round(frac * 100)}%`;
  });
}

/** The loudness meter in the Output card. Playing: the last 3 seconds (bar) and the last 0.4 s (tick), original and polished.
 *  Paused: the whole-song figures. The line is the target. */
const LU_LO = -30, LU_HI = -4, luPos = (v) => clamp((v - LU_LO) / (LU_HI - LU_LO), 0, 1) * 100;
function paintLufs() {
  const box = $("lufs"); if (!box || !S.an) return;
  const p = S.p, pol = polishedLufs(), live = S.playing && S.loud && S.loud.outS > -99 ? S.loud : null;
  const row = (k, st, mo) => {
    $(`lufs-${k}`).style.width = `${st === null ? 0 : luPos(st)}%`;
    const tick = $(`lufs-${k}-m`); tick.hidden = mo === null; if (mo !== null) tick.style.left = `${luPos(mo)}%`;
    $(`lufs-${k}-n`).textContent = st === null ? "—" : num(st);
  };
  row("in", live ? live.inS : S.an.lufs, live ? live.inM : null);
  row("out", live ? live.outS : pol, live ? live.outM : null);
  box.querySelectorAll(".ltarget").forEach((t) => { t.hidden = p.out.match !== "target"; t.style.left = `${luPos(p.out.target)}%`; });
  $("lufs-cap").textContent = `LUFS, ${live ? "the last 3 s" : "whole song"}${p.out.match === "target" ? ` · line = ${num(p.out.target)}` : ""}`;
}

function polishedLufs() { return S.meas ? S.meas.out.lufs + (S.makeup - S.meas.makeup) : null; }
/** The polished song's true peak at the gain finally settled on. The last render may sit a fraction of a dB off that
 *  gain: the peak moves with it, up to where the limiter holds it (0.24 dB under the ceiling). */
function peakNow() {
  const m = S.meas, d = S.makeup - m.makeup, hold = S.p.out.ceiling - 0.24;
  if (Math.abs(d) < 0.005) return m.out.tp;
  return d > 0 ? Math.max(m.out.tp, Math.min(m.out.tp + d, hold)) : m.stats.limMax < 0.05 ? m.out.tp + d : m.out.tp;
}

function paintReadout() {
  const an = S.an, m = S.meas, pol = polishedLufs();
  const diff = pol === null ? null : pol - an.lufs;
  $("ab-db").textContent = diff === null ? "" : S.fair || Math.abs(diff) < 0.05 ? " =" : ` ${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)}`;
  const cell = (k, v, tip) => `<span title="${tip}">${k} <b>${v}</b></span>`;
  $("readout").innerHTML = [
    cell("IN", `${num(an.lufs)} LUFS`, "Loudness of the original, over the whole song"),
    cell("OUT", m ? `${num(pol)} LUFS` : "—", "Loudness of the polished song"),
    cell("PEAK", m ? `${num(peakNow())} dBTP` : "—", "Highest true peak of the polished song"),
    cell("CORR", num(m ? m.out.corr : an.corr, 2), "Stereo correlation: 1 = mono, near 0 = very wide, below 0 = phase trouble"),
    cell("GAIN", sdb(S.makeup), "Gain on the way out: down to the target loudness, or to match the original, plus your Output knob"),
    cell("CHANGE", m ? `${num(m.out.change)} dB` : "—", "How far the sound moved on average, band by band and moment by moment, at equal loudness (volume alone doesn't count): under 0.5 dB is subtle, over 1.5 dB is a lot"),
    `<span class="chip" title="The limiter keeps true peaks under this">CEILING ${num(S.p.out.ceiling)} dBTP</span>`,
    S.measuring ? `<span class="busy" id="meas-busy">Measuring…</span>` : "",
  ].join("");
}

function canvasCtx(c) {
  const r = c.getBoundingClientRect(), d = devicePixelRatio || 1;
  if (c.width !== Math.round(r.width * d) || c.height !== Math.round(r.height * d)) { c.width = Math.round(r.width * d); c.height = Math.round(r.height * d); }
  const g = c.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height);
  return [g, r.width, r.height];
}
const cssVar = (n) => { if (!cssCache.has(n)) cssCache.set(n, getComputedStyle(document.documentElement).getPropertyValue(n).trim()); return cssCache.get(n); };

let toneMemo = { key: "", vals: null };
function toneCurve(fs, p) {
  const key = JSON.stringify([p.tone.on, p.tone.amount, p.tone.gains, p.tone.top, S.an.sr]);
  if (toneMemo.key === key) return toneMemo.vals;
  toneMemo = { key, vals: toneCurveRaw(fs, p) };
  return toneMemo.vals;
}
function toneCurveRaw(fs, p) {
  const bqs = TONE_BANDS.map((fc, i) => {
    const type = i === 0 ? "lowshelf" : i === TONE_BANDS.length - 1 ? "highshelf" : "peak";
    return new Biquad().set(type, fc, type === "peak" ? 1 : 0.707, p.tone.gains[i] * p.tone.amount, S.an.sr);
  });
  bqs.push(new Biquad().set("highshelf", TOP_SHELF.f, TOP_SHELF.q, p.tone.top ?? 0, S.an.sr)); // the top trim
  return fs.map((f) => (p.tone.on ? bqs.reduce((a, b) => a + biquadDb(b, f, S.an.sr), 0) : 0));
}

function smooth(vals, w) { return vals.map((_, i) => { let s = 0, n = 0; for (let k = i - w; k <= i + w; k++) if (k >= 0 && k < vals.length) { s += vals[k]; n++; } return s / n; }); }

/** Live analyser → the same 1/12-octave points (and dB scale) as the worker's long-term spectrum. */
function liveCurve(node, bins) {
  if (!S.bandIdx || S.bandSr !== S.ctx.sampleRate) {
    const hzBin = S.ctx.sampleRate / node.fftSize;
    S.bandIdx = S.an.spec.f.map((fc) => { const lo = Math.max(1, Math.floor((fc * 2 ** (-1 / 12)) / hzBin)); return [lo, Math.min(node.frequencyBinCount, Math.max(lo + 1, Math.ceil((fc * 2 ** (1 / 12)) / hzBin)))]; });
    S.bandSr = S.ctx.sampleRate;
  }
  node.getFloatFrequencyData(bins);
  // +6.9 dB: analyser (Blackman, |X|/N) to the worker's scale (Hann, power over N²/4), for noise-like music
  return S.bandIdx.map(([lo, hi]) => { let s = 0; for (let k = lo; k < hi; k++) s += Math.pow(10, bins[k] / 10); return 10 * Math.log10(s / (hi - lo) + 1e-20) + 6.9; });
}

function drawSpectrum() {
  const c = $("spec-c"); if (!c || !S.an) return;
  const [g, W, H] = canvasCtx(c), an = S.an, p = S.p, fs = an.spec.f;
  const live = S.playing && S.anO;
  const padB = 18, x = (f) => (Math.log(f / 20) / Math.log(1000)) * W;
  const tilt = (f) => 4.5 * Math.log2(f / 1000);
  const longOrig = smooth(an.spec.mid.map((v, i) => v + tilt(fs[i])), 2);
  const orig = live ? smooth(liveCurve(S.anO, S.binsO).map((v, i) => v + tilt(fs[i])), 2) : longOrig;
  let ref = 0, nref = 0; fs.forEach((f, i) => { if (f >= 100 && f <= 10000) { ref += longOrig[i]; nref++; } }); ref /= nref;
  const y = (v) => clamp(((8 - (v - ref)) / 40) * (H - padB), 0, H - padB);
  g.strokeStyle = cssVar("--grid"); g.lineWidth = 1; g.fillStyle = cssVar("--faint"); g.font = `10px ${cssVar("--mono")}`; g.textAlign = "center";
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { g.beginPath(); g.moveTo(x(f), 0); g.lineTo(x(f), H - padB); g.stroke(); g.fillText(f >= 1000 ? `${f / 1000}k` : f, x(f), H - 4); }
  for (let v = -30; v <= 8; v += 6) { g.beginPath(); g.moveTo(0, y(ref + v)); g.lineTo(W, y(ref + v)); g.stroke(); }
  // zones: where each module works, stronger when it does more
  const zone = (f0, f1, cv, a) => { if (a <= 0.01) return; g.fillStyle = cssVar(cv); g.globalAlpha = clamp(a, 0.05, 0.22); g.fillRect(x(f0), 0, x(f1) - x(f0), H - padB); g.globalAlpha = 1; };
  if (p.low.on) zone(20, p.low.monoBelow, "--c-low", 0.06 + p.low.mono * 0.08);
  if (p.mud.on && p.mud.depth > 0.1) zone(p.mud.freq * 2 ** (-0.5 / p.mud.q), p.mud.freq * 2 ** (0.5 / p.mud.q), "--c-mud", p.mud.depth / 20);
  if (p.vocal.on && Math.abs(p.vocal.presence) > 0.1) zone(p.vocal.freq * 2 ** -0.45, p.vocal.freq * 2 ** 0.45, "--c-vocal", Math.abs(p.vocal.presence) / 12);
  if (p.fizz.on) zone(p.fizz.freq * 2 ** -0.3, Math.min(20000, p.fizz.freq * 2 ** 0.3), "--c-fizz", p.fizz.max / 30);
  if (p.fizz.on && p.fizz.band2) zone(p.fizz.freq2 * 2 ** -0.3, p.fizz.freq2 * 2 ** 0.3, "--c-punch", p.fizz.max2 / 30);
  if (S.engaged.reso && p.reso.mode !== "track") for (const n of p.reso.nodes) zone(n.f * 2 ** -0.04, n.f * 2 ** 0.04, "--c-reso", 0.1 + (n.cut * p.reso.depth) / 30); // a thin line on each tone reso eases
  const trace = (vals) => { g.beginPath(); vals.forEach((v, i) => (i ? g.lineTo(x(fs[i]), y(v)) : g.moveTo(x(fs[i]), y(v)))); };
  const polVals = live ? liveCurve(S.anP, S.binsP) : S.meas ? S.meas.out.mid.map((v) => v + (S.makeup - S.meas.makeup)) : null;
  // Fair compare: the two curves at equal loudness, as you hear them, so what shows is the change in tone and not in volume
  const even = S.fair && S.meas && !S.listen ? S.an.lufs - polishedLufs() : 0;
  if (polVals) {
    const pol = smooth(polVals.map((v, i) => v + even + tilt(fs[i])), 2);
    trace(pol); g.lineTo(W, H - padB); g.lineTo(0, H - padB); g.closePath();
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, cssVar("--lime")); gr.addColorStop(1, "transparent"); g.fillStyle = gr; g.globalAlpha = 0.28; g.fill(); g.globalAlpha = 1;
    trace(pol); g.strokeStyle = cssVar("--lime-line"); g.lineWidth = 2; g.lineJoin = "round"; g.stroke();
  }
  trace(orig); g.strokeStyle = cssVar("--trace-orig"); g.lineWidth = 1.4; g.stroke();
  g.textAlign = "left"; g.font = `10px ${cssVar("--mono")}`; g.fillStyle = live ? cssVar("--lime-line") : cssVar("--faint");
  g.fillText(`${live ? "● LIVE" : "WHOLE SONG"}${Math.abs(even) >= 0.05 ? " · AT EQUAL LOUDNESS" : ""}`, 8, 14);
  // tone match EQ, dashed, ×2, around a baseline low in the panel
  const tc = toneCurve(fs, p), base = (H - padB) * 0.74, sc = (2 * (H - padB)) / 40;
  g.setLineDash([5, 4]); g.beginPath(); fs.forEach((f, i) => { const yy = base - tc[i] * sc; i ? g.lineTo(x(f), yy) : g.moveTo(x(f), yy); });
  g.strokeStyle = cssVar("--c-tone"); g.globalAlpha = 0.85; g.lineWidth = 1.3; g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
}

function drawToneMini() {
  const c = $("tone-mini"); if (!c || !S.an) return;
  const [g, W, H] = canvasCtx(c), fs = S.an.spec.f, tc = toneCurve(fs, S.p);
  const x = (f) => (Math.log(f / 20) / Math.log(1000)) * W, y = (v) => H / 2 - (v / 4) * (H / 2 - 6);
  g.strokeStyle = cssVar("--grid"); g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  for (const f of [100, 1000, 10000]) { g.beginPath(); g.moveTo(x(f), 0); g.lineTo(x(f), H); g.stroke(); }
  g.beginPath(); fs.forEach((f, i) => (i ? g.lineTo(x(f), y(tc[i])) : g.moveTo(x(f), y(tc[i]))));
  g.strokeStyle = cssVar("--c-tone"); g.lineWidth = 2; g.stroke();
}

function drawWave() {
  const c = $("wave-c"); if (!c) return;
  const [g, W, H] = canvasCtx(c);
  if (!S.peaks || !S.buf) return;
  const n = S.peaks.length, pos = position() / S.buf.duration, bw = W / n;
  const lime = cssVar("--lime-line"), rest = cssVar("--wave-off");
  for (let i = 0; i < n; i++) {
    const h = Math.max(1, S.peaks[i] * (H - 8));
    g.fillStyle = i / n < pos ? lime : rest;
    g.fillRect(i * bw, (H - h) / 2, Math.max(1, bw - 0.5), h);
  }
  g.fillStyle = cssVar("--ink"); g.fillRect(pos * W - 0.75, 0, 1.5, H);
  $("time").textContent = `${fmtTime(position())} / ${fmtTime(S.buf.duration)}`;
  $("wave").setAttribute("aria-valuenow", Math.round(pos * 100));
}

// ---------------------------------------------------------------- changes → audio + measure

let rafPost = 0;
function changed(remeasure = true) {
  if (!S.an) { paintAll(); return; }
  S.p = resolve();
  if (!rafPost) rafPost = requestAnimationFrame(() => { rafPost = 0; S.node?.port.postMessage({ type: "params", p: S.p }); });
  paintAll();
  if (remeasure) scheduleMeasure();
}
function setAB(v) { S.ab = v; postAB(); paintAll(); }
function postAB() {
  let fair = 0;
  if (S.fair && S.meas && !S.listen) fair = S.an.lufs - polishedLufs();
  S.node?.port.postMessage({ type: "ab", ab: S.ab, fair: clamp(fair, -12, 12) });
}

const worker = new Worker("/polish/worker.js", { type: "module" });
const pending = new Map();
worker.onmessage = ({ data }) => {
  if (data.type === "progress") {
    const b = $("meas-busy"); if (b && data.id === S.measId) b.textContent = `Measuring… ${Math.round(data.f * 100)} %`;
    pending.get(data.id)?.progress?.(data.f); return;
  }
  const key = data.type === "analysis" ? "analysis" : data.id;
  const h = pending.get(key);
  if (h) { pending.delete(key); data.type === "error" ? h.reject(new Error(data.message)) : h.resolve(data); }
  else if (data.type === "error" && pending.has("analysis")) { const a = pending.get("analysis"); pending.delete("analysis"); a.reject(new Error(data.message)); }
};
worker.onerror = (e) => toast(`The audio worker stopped: ${esc(e.message || "unknown error")}. Reload the page.`, true);
const ask = (key, msg, transfer = [], progress) => new Promise((resolve, reject) => { pending.set(key, { resolve, reject, progress }); worker.postMessage(msg, transfer); });

function scheduleMeasure() { S.stale = true; clearTimeout(S.measTimer); S.measTimer = setTimeout(measure, 700); } // stale: the numbers are older than the settings
let measureChain = Promise.resolve();
/** Renders the whole song to measure it, then repeats while the top trim moves. Resolves when the numbers are final. */
function measure(onProgress) {
  if (!S.an) return Promise.resolve();
  if (S.measuring) { S.dirty = true; return measureChain; }
  measureChain = runMeasures(onProgress);
  return measureChain;
}
async function runMeasures(onProgress) {
  do { await measureOnce(onProgress); } while (S.dirty && S.an); // dirty: you changed something while it measured
}
async function measureOnce(progress) {
  S.measuring = true; S.dirty = false; S.stale = false; paintReadout();
  const asking = S.askBudget; if (asking) { S.restraint = 1; S.askBudget = false; }
  const id = ++S.measId, p = resolve(false); p.listen = null;
  try {
    // calm: Clean up above 50 % asks for the top up to 1 dB under the original.
    // budget (first measure of a song or song type): the low-end cuts may take about 1.2 dB of loudness out at Balanced;
    // past that the worker holds them back (restraint) rather than thin the song.
    const budget = asking ? 1.2 * (S.fix / 70) * (S.macros.cleanup / 50) : 0;
    const r = await ask(id, { type: "measure", id, p, trim: S.topTrim, calm: Math.max(0, (S.macros.cleanup - 50) / 50), budget, locked: S.over }, [], progress);
    S.meas = r; S.makeup = r.next; S.topTrim = r.trim; if (asking) S.restraint = r.restraint;
    S.p = resolve(); S.node?.port.postMessage({ type: "params", p: S.p }); postAB();
  } catch (e) { toast(`Couldn't measure: ${esc(e.message)}`, true); S.dirty = false; }
  S.measuring = false;
  paintAll();
}

// ---------------------------------------------------------------- loading a song

const RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000, 176400, 192000];
const MP3_KBPS = [ // bitrate tables: MPEG-1 layers I–III, then MPEG-2/2.5 layers I–III
  [[32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]],
  [[32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]],
];

/** An MPEG audio frame header at byte i → its sample rate and length, or null. */
function mp3Frame(u8, i) {
  if (i + 4 > u8.length || u8[i] !== 0xff || (u8[i + 1] & 0xe0) !== 0xe0) return null;
  const ver = (u8[i + 1] >> 3) & 3, layer = 4 - ((u8[i + 1] >> 1) & 3), bri = u8[i + 2] >> 4, sri = (u8[i + 2] >> 2) & 3, pad = (u8[i + 2] >> 1) & 1;
  if (ver === 1 || layer === 4 || sri === 3 || bri === 0 || bri === 15) return null;
  const m1 = ver === 3, sr = [44100, 48000, 32000][sri] / (m1 ? 1 : ver === 2 ? 2 : 4), kbps = MP3_KBPS[m1 ? 0 : 1][layer - 1][bri - 1];
  const len = layer === 1 ? (Math.floor((12000 * kbps) / sr) + pad) * 4 : Math.floor(((layer === 3 && !m1 ? 72000 : 144000) * kbps) / sr) + pad;
  return { sr, len, kind: ver * 4 + layer };
}

/** M4A / MP4: the audio track's own clock (mdhd timescale) is its sample rate; failing that, the rate in its sample entry. */
function m4aRate(v, u8) {
  const id = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  const boxes = (from, to, fn) => { // every box between two offsets (the index, moov, may sit at the start or the end)
    for (let o = from; o + 8 <= to;) {
      let size = v.getUint32(o), head = 8;
      if (size === 1) { size = Number(v.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
      if (size < head || o + size > to) return;
      fn(id(o + 4), o + head, o + size);
      o += size;
    }
  };
  let rate = 0;
  boxes(0, u8.length, (t, a, b) => t === "moov" && boxes(a, b, (t, a, b) => {
    if (t !== "trak" || rate) return;
    let clock = 0, entry = 0, sound = false;
    boxes(a, b, (t, a, b) => t === "mdia" && boxes(a, b, (t, a, b) => {
      if (t === "mdhd") clock = v.getUint32(a + (u8[a] === 1 ? 20 : 12));
      if (t === "hdlr") sound = id(a + 8) === "soun";
      if (t === "minf") boxes(a, b, (t, a, b) => t === "stbl" && boxes(a, b, (t, a, b) => { if (t === "stsd" && a + 42 <= b) entry = v.getUint16(a + 40); }));
    }));
    if (sound) rate = RATES.includes(clock) ? clock : RATES.includes(entry) ? entry : 0;
  }));
  return rate;
}

/** Reads the file's own sample rate so decoding doesn't resample it (WAV, AIFF, FLAC, M4A, Ogg, MP3). */
function sniffRate(ab) {
  const v = new DataView(ab), u8 = new Uint8Array(ab), n = u8.length, str = (o, k) => String.fromCharCode(...u8.subarray(o, o + k));
  try {
    if (str(0, 4) === "RIFF" && str(8, 4) === "WAVE") {
      for (let o = 12; o + 8 < n;) { const id = str(o, 4), sz = v.getUint32(o + 4, true); if (id === "fmt ") return v.getUint32(o + 12, true); o += 8 + sz + (sz & 1); }
    }
    if (str(0, 4) === "FORM" && (str(8, 4) === "AIFF" || str(8, 4) === "AIFC")) {
      for (let o = 12; o + 8 < n;) { const id = str(o, 4), sz = v.getUint32(o + 4); if (id === "COMM") { const e = v.getUint16(o + 16) & 0x7fff, m = v.getUint32(o + 18); return Math.round(m * 2 ** (e - 16383 - 31)); } o += 8 + sz + (sz & 1); }
    }
    if (str(0, 4) === "caff" && str(8, 4) === "desc") return Math.round(v.getFloat64(20)); // Logic's CAF
    if (str(4, 4) === "ftyp") return m4aRate(v, u8) || 48000;
    if (str(0, 4) === "OggS") { const i = str(0, Math.min(n, 4096)).indexOf("\x01vorbis"); return i < 0 ? 48000 : v.getUint32(i + 12, true); } // Opus always plays at 48 kHz
    let o = 0;
    if (str(0, 3) === "ID3") o = 10 + ((u8[6] << 21) | (u8[7] << 14) | (u8[8] << 7) | u8[9]) + (u8[5] & 0x10 ? 10 : 0);
    if (str(o, 4) === "fLaC") return (u8[o + 18] << 12) | (u8[o + 19] << 4) | (u8[o + 20] >> 4);
    // MP3: a header counts only when the next two frames agree with it (a lone match is usually noise in the data)
    for (let i = o, end = Math.min(n - 4, o + 262144); i < end; i++) {
      const a = mp3Frame(u8, i);
      if (!a) continue;
      const b = mp3Frame(u8, i + a.len), c = b && mp3Frame(u8, i + a.len + b.len);
      if (b && b.sr === a.sr && b.kind === a.kind && (c ? c.sr === a.sr && c.kind === a.kind : i + a.len + b.len >= n - 4)) return a.sr;
    }
  } catch {}
  return 48000;
}

async function ensureAudio(fileRate) {
  // work at the song's own rate; outside 32–96 kHz it is resampled once, on opening
  const sr = fileRate >= 32000 && fileRate <= 96000 ? fileRate : fileRate > 96000 ? 96000 : 48000;
  if (S.ctx && S.ctx.sampleRate === sr) return;
  if (S.ctx) { try { await S.ctx.close(); } catch {} }
  try { S.ctx = new AudioContext({ sampleRate: sr, latencyHint: "playback" }); } catch { S.ctx = new AudioContext({ latencyHint: "playback" }); }
  await S.ctx.audioWorklet.addModule("/polish/worklet.js");
  S.node = new AudioWorkletNode(S.ctx, "polish", { numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [2, 2], channelCount: 2, channelCountMode: "explicit", channelInterpretation: "speakers" });
  S.node.connect(S.ctx.destination, 0);
  S.node.port.onmessage = ({ data }) => { if (data.type === "meter" && S.playing) { S.live = data.v; S.loud = data.loud ?? null; paintLive(); paintLufs(); } };
  // live spectrum: the original (fed from the source) and the polished signal (worklet output 2), into a muted sink
  const mk = () => { const a = S.ctx.createAnalyser(); a.fftSize = 8192; a.smoothingTimeConstant = 0.8; a.minDecibels = -140; a.maxDecibels = 0; return a; };
  S.anO = mk(); S.anP = mk(); S.bandIdx = null;
  S.binsO = new Float32Array(S.anO.frequencyBinCount); S.binsP = new Float32Array(S.anP.frequencyBinCount);
  const sink = S.ctx.createGain(); sink.gain.value = 0;
  S.anO.connect(sink); S.anP.connect(sink); sink.connect(S.ctx.destination);
  S.node.connect(S.anP, 1);
}

/** The loading card: one number from opening the file to final measurements (100 % = everything measured). */
const load = {
  pct: 0, timer: 0,
  show() { $("drop").hidden = false; $("chooser").hidden = true; $("loading").hidden = false; $("load-msg").textContent = ""; this.set(0, "Reading the file…"); },
  set(p, stage) {
    this.pct = p === 0 ? 0 : Math.max(this.pct, p); // never goes backwards (0 = a fresh start)
    const v = Math.round(this.pct);
    $("load-pct").textContent = `${v}%`; $("load-prog").querySelector("i").style.width = `${this.pct}%`; $("load-prog").setAttribute("aria-valuenow", v);
    if (stage) $("load-stage").textContent = stage;
  },
  /** Creeps from where it is toward `to` while something without its own progress runs (about `sec` seconds). */
  creep(to, sec) { this.stopCreep(); const from = this.pct, t0 = performance.now(); this.timer = setInterval(() => this.set(from + (to - from) * (1 - Math.exp(-(performance.now() - t0) / (sec * 400)))), 120); },
  stopCreep() { clearInterval(this.timer); },
  done() { this.stopCreep(); this.set(100, "Ready."); setTimeout(() => { $("drop").hidden = true; $("loading").hidden = true; $("chooser").hidden = false; }, 350); },
  fail(msg) { this.stopCreep(); $("loading").hidden = true; $("chooser").hidden = false; $("load-msg").textContent = msg; },
};

async function openFile(file) {
  if (!file || S.loading) return; // one song at a time
  S.loading = true;
  load.show();
  try {
    stop();
    const ab = await file.arrayBuffer();
    let fileRate = sniffRate(ab), buf;
    await ensureAudio(fileRate);
    load.set(4, "Decoding…");
    try { buf = await S.ctx.decodeAudioData(ab); } catch {
      // this browser can't read it (AIFF and Apple Lossless in Chrome): Admin turns it into a WAV at its own rate
      load.set(4, "Converting…"); load.creep(8, 6);
      const res = await fetch(`/api/polish/decode?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "x-admin-token": TOKEN }, body: file }).catch(() => null);
      if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error || "This browser can't read that format.");
      const wav = await res.arrayBuffer();
      load.stopCreep();
      fileRate = sniffRate(wav);
      await ensureAudio(fileRate);
      buf = await S.ctx.decodeAudioData(wav);
    }
    if (buf.duration > 15 * 60) throw new Error("That song is over 15 minutes.");
    if (buf.duration < 3) throw new Error("That clip is under 3 seconds: too short to analyse.");
    const l = buf.getChannelData(0), r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0);
    const N = 900, step = Math.max(1, Math.floor(l.length / N)), peaks = new Float32Array(N); let mx = 1e-9;
    for (let i = 0; i < N; i++) { let pk = 0; for (let j = i * step; j < Math.min(l.length, (i + 1) * step); j += 8) { const a = Math.abs(l[j] + r[j]) * 0.5; if (a > pk) pk = a; } peaks[i] = pk; if (pk > mx) mx = pk; }
    // 1. the whole track, once (spectrum, loudness, mud, boom, fizz…)
    load.set(8, "Listening to the whole track…"); load.creep(24, 2);
    const cl = new Float32Array(l), cr = new Float32Array(r); // the worker's own copy, handed over rather than copied again
    const res = await ask("analysis", { type: "load", l: cl, r: cr, sr: buf.sampleRate }, [cl.buffer, cr.buffer]);
    if (res.an.lufs < -60) throw new Error("That file is silent.");
    S.buf = buf; S.offset = 0; S.name = file.name; S.peaks = peaks.map((v) => v / mx);
    S.an = res.an; S.file = file;
    S.saveTo = null; S.from = null; // the song's own folder, found by Admin: Export saves there unless Change picks another
    fetch(`/api/where?name=${encodeURIComponent(file.name)}&size=${file.size}&mtime=${file.lastModified}`, { headers: { "x-admin-token": TOKEN } })
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (S.file === file && j?.folder) { S.from = j.folder; showSaveTo(); } }).catch(() => {});
    S.source = "full"; S.sourceAuto = false; // every song starts as a full mix; the vocal check may make it Instrumental
    S.vocals = null; S.vocalDb = null; S.vocalClose = false; S.topTrim = 0; S.restraint = 1; S.askBudget = true;
    S.over = {}; S.listen = null; S.makeup = 0; S.meas = null; S.ab = 1;
    MACROS.forEach(([k]) => (S.macros[k] = 50));
    S.auto = autoBase(S.an, S.source, S.songType);
    S.p = resolve();
    document.title = `${file.name} · Polish`;
    $("fname").textContent = file.name;
    const khz = (x) => `${(x / 1000).toFixed(1)} kHz`;
    $("fmeta").textContent = `${khz(buf.sampleRate)}${Math.abs(buf.sampleRate - fileRate) > 1 ? ` (from ${khz(fileRate)})` : ""} · ${fmtTime(buf.duration)} · ${buf.numberOfChannels > 1 ? "stereo" : "mono"} · ${num(S.an.lufs)} LUFS · ${S.an.tp > 0 ? "+" : ""}${num(S.an.tp)} dBTP`;
    paintAll(); drawWave();
    // 2. two things at once: the vocal check (Demucs, on the GPU) and the first measurement (here, on the CPU)
    S.node.port.postMessage({ type: "params", p: S.p }); postAB();
    load.set(25, "Checking for vocals and measuring…");
    const check = checkVocals(file, false), sourceWas = S.source;
    await measure((f) => load.set(25 + 45 * f));
    // 3. the vocal answer. Slow to come (the tools sit on Google Drive and can take minutes after a restart)?
    //    Carry on after 45 s and apply it when it arrives.
    load.set(70, "Checking for vocals…"); load.creep(88, 12);
    const slow = await Promise.race([check.then(() => false), new Promise((done) => setTimeout(() => done(true), 45000))]);
    load.stopCreep();
    if (slow) check.then(() => { if (S.file === file && S.vocals !== null) changed(); });
    else if (S.source !== sourceWas) { // no vocals: it became an instrumental, so set itself and measure once more
      load.set(88, "No vocals found: setting itself again…");
      S.p = resolve(); S.node.port.postMessage({ type: "params", p: S.p });
      await measure((f) => load.set(88 + 11 * f));
    }
    $("play").disabled = false; $("export").disabled = false;
    $("drop-close").hidden = false; $("drop-h").textContent = "Drop another song";
    paintAll();
    load.done();
  } catch (e) {
    load.fail(`Couldn't open it: ${e.message || e}`);
  } finally {
    S.loading = false;
  }
}

/** Asks Admin whether the song has vocals (Demucs, ~15–30 s); with none, Source switches to Instrumental. */
async function checkVocals(file, remeasure = true) {
  const id = ++S.vocalCheck;
  paintAll();
  try {
    const res = await fetch(`/api/polish/vocals?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "x-admin-token": TOKEN }, body: file });
    const r = await res.json();
    if (id !== S.vocalCheck || S.file !== file) return; // a newer song took over
    if (!res.ok) throw new Error(r.error || res.statusText);
    if (!r.available) { S.vocalCheck = 0; if (remeasure) paintAll(); return; }
    S.vocals = r.hasVocals; S.vocalDb = r.vocalDb; S.vocalHow = r.how; S.vocalClose = !!r.close;
    if (!r.hasVocals && (S.source === "full" || S.source === "vocals")) { S.source = "inst"; S.sourceAuto = true; S.auto = autoBase(S.an, S.source, S.songType); S.restraint = 1; S.askBudget = true; }
    if (remeasure) changed(); else S.p = resolve();
    // the What I changed panel is gone (Robert, 2026-12-11): the one note that asks him to act comes up as a toast
    if (!r.hasVocals) toast(`No vocals found: treated as an instrumental (Vocal focus off).${S.vocalClose ? " It was a close call: if it has a voice, set Source to Full mix." : ""}`);
    else if (S.vocalClose) toast("Vocals found, but it was a close call: if this is an instrumental, set Source to Instrumental.");
  } catch (e) {
    if (id !== S.vocalCheck) return;
    S.vocalCheck = 0; if (remeasure) paintAll();
    toast(`Couldn't check for vocals: ${esc(e.message)}`, true);
  }
}

// ---------------------------------------------------------------- transport

function position() { return S.playing ? clamp(S.ctx.currentTime - S.startAt, 0, S.buf.duration) : S.offset; }
async function play() {
  if (!S.buf || S.playing) return;
  await S.ctx.resume();
  const src = S.ctx.createBufferSource(); src.buffer = S.buf; src.connect(S.node); src.connect(S.anO);
  S.node.port.postMessage({ type: "reset" });
  if (S.offset >= S.buf.duration - 0.05) S.offset = 0;
  src.start(0, S.offset); S.startAt = S.ctx.currentTime - S.offset; S.src = src; S.playing = true;
  src.onended = () => { if (S.src === src && S.playing) { S.playing = false; S.offset = 0; S.src = null; paintPlay(); drawWave(); drawSpectrum(); } };
  paintPlay(); loop();
}
function stop() { if (S.src) { S.offset = position(); S.playing = false; try { S.src.stop(); } catch {} S.src = null; } S.live = null; S.loud = null; paintPlay(); drawSpectrum(); if (S.an) paintAll(); }
function seek(t) { const was = S.playing; stop(); S.offset = clamp(t, 0, S.buf.duration); if (was) play(); else drawWave(); }
function paintPlay() { $("play-ic").innerHTML = S.playing ? '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path d="M7 4v16l13-8z"/>'; $("play").setAttribute("aria-label", S.playing ? "Pause" : "Play"); }
function loop() { drawWave(); if (S.playing) { drawSpectrum(); requestAnimationFrame(loop); } }

// ---------------------------------------------------------------- export

/** The song as a WAV file, piece by piece: the 44-byte header, then about 22 seconds of audio at a time.
 *  Export sends the pieces to Admin one after another. Sent whole, anything over about 128 MB crashed the tab once it
 *  was handed over: a 96 kHz song past 3:50, any song past 8½ minutes (2026-12-01). */
function* wavPieces(l, r, sr, bits) {
  const n = l.length, bps = bits / 8, data = n * 2 * bps, head = new ArrayBuffer(44), v = new DataView(head);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + data, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2 * bps, true); v.setUint16(32, 2 * bps, true); v.setUint16(34, bits, true); w(36, "data"); v.setUint32(40, data, true);
  yield new Uint8Array(head);
  const STEP = 1 << 20;
  for (let from = 0; from < n; from += STEP) {
    const to = Math.min(n, from + STEP), u = new Uint8Array((to - from) * 2 * bps), dv = new DataView(u.buffer);
    let o = 0;
    if (bits === 16) {
      for (let i = from; i < to; i++) for (let c = 0; c < 2; c++) { const x = c ? r[i] : l[i], d = (Math.random() - Math.random()) / 32768; dv.setInt16(o, clamp(Math.round((x + d) * 32767), -32768, 32767), true); o += 2; }
    } else {
      for (let i = from; i < to; i++) for (let c = 0; c < 2; c++) { const s = clamp(Math.round((c ? r[i] : l[i]) * 8388607), -8388608, 8388607); u[o] = s & 255; u[o + 1] = (s >> 8) & 255; u[o + 2] = (s >> 16) & 255; o += 3; }
    }
    yield u;
  }
}

const shortPath = (p) => { const h = String(p).replace(/^\/Users\/[^/]+/, "~"); if (h.length <= 44) return h; const seg = h.split("/").filter(Boolean); return `…/${seg.slice(-2).join("/")}`; };
/** The export window's "Save to" line: the song's own folder unless Change picked another. */
function showSaveTo() {
  const el = $("exp-to");
  if (!el) return;
  const f = S.saveTo || S.from;
  el.textContent = S.saveTo ? shortPath(S.saveTo) : S.from ? `${shortPath(S.from)} (same folder as the song)` : "You'll be asked (couldn't find the original)";
  el.title = f || "";
  const go = $("exp-go"); if (go) go.textContent = f ? "Save" : "Save…"; // a folder is known: just Save; otherwise the Mac asks where
}
async function changeSaveTo() {
  const msg = $("exp-msg");
  msg.textContent = "Choose a folder in the window that opened…";
  try {
    const r = await fetch("/api/pick-save", { method: "POST", headers: { "x-admin-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ prompt: "Save the polished song in…", start: S.saveTo || S.from || "" }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    msg.textContent = "";
    if (j.folder) { S.saveTo = j.folder; showSaveTo(); }
  } catch (e) { msg.textContent = e.message; }
}

async function doExport() {
  const go = $("exp-go"), msg = $("exp-msg"), prog = $("exp-prog"), bar = prog.querySelector("i");
  go.disabled = true; prog.hidden = false; bar.style.width = "0%";
  try {
    // the level match and the top trim belong to a measurement of exactly these settings: let it finish (or run it) first
    if (S.stale || S.measuring) {
      msg.textContent = "Measuring your last change first…";
      if (S.stale) { clearTimeout(S.measTimer); await measure(); } else await measureChain;
    }
    msg.textContent = "Rendering the whole song…";
    const id = ++S.measId, p = structuredClone(S.p); p.listen = null;
    const r = await ask(id, { type: "export", id, p }, [], (f) => (bar.style.width = `${Math.round(f * 90)}%`));
    const into = S.saveTo || S.from;
    msg.textContent = `Rendered: ${r.lufs.toFixed(1)} LUFS, peak ${r.tp.toFixed(1)} dBTP. ${into ? "Saving…" : "Choose where to save it…"}`;
    const stem = S.name.replace(/\.[^.]+$/, ""), bits = S.fmt === "wav16" ? 16 : 24, headers = { "x-admin-token": TOKEN };
    const save = `/api/polish/save?name=${encodeURIComponent(`${stem} (polished)`)}&fmt=${S.fmt === "mp3" ? "mp3" : "wav"}${into ? `&into=${encodeURIComponent(into)}` : ""}`;
    // the WAV goes to Admin in pieces (see wavPieces), then one request asks where to save it
    const upId = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join(""), total = 44 + r.l.length * 2 * (bits / 8);
    let part = 0, sent = 0, whole = false;
    for (const piece of wavPieces(r.l, r.r, r.sr, bits)) {
      const up = await fetch(`/api/polish/upload?id=${upId}&part=${part}`, { method: "POST", headers, body: piece });
      if (up.status === 404 && part === 0) { whole = true; break; } // an Admin started before this change takes it whole: restart Admin
      if (!up.ok) throw new Error((await up.json().catch(() => ({}))).error || up.statusText);
      part++; sent += piece.byteLength; bar.style.width = `${Math.round(90 + 9 * (sent / total))}%`;
    }
    const res = whole ? await fetch(save, { method: "POST", headers, body: new Blob([...wavPieces(r.l, r.r, r.sr, bits)], { type: "audio/wav" }) }) : await fetch(`${save}&id=${upId}`, { method: "POST", headers });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || res.statusText);
    bar.style.width = "100%";
    if (!out.folder) { msg.textContent = "Not saved: no folder chosen."; return; }
    msg.textContent = ""; $("export-dlg").close(); // saved: the window closes; the toast below confirms it
    toast(`Saved “${esc(out.saved)}”`, false, [["Show in Finder", () => fetch("/api/polish/reveal", { method: "POST", headers: { "x-admin-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ path: out.path }) })]]);
  } catch (e) {
    msg.textContent = `Couldn't export: ${e.message}`;
  } finally { go.disabled = false; setTimeout(() => (prog.hidden = true), 800); if (S.measuring === false && S.dirty) measure(); }
}

// ---------------------------------------------------------------- toast

let toastT = 0;
function toast(html, err = false, actions = []) {
  const t = $("toast");
  t.className = `toast${err ? " err" : ""}`; t.innerHTML = `<span>${html}</span>`;
  for (const [label, fn] of actions) { const b = document.createElement("button"); b.className = "btn"; b.type = "button"; b.textContent = label; b.onclick = fn; t.append(b); }
  t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), err ? 9000 : 7000);
}

// ---------------------------------------------------------------- wiring

function init() {
  $("st-grid").innerHTML = Object.entries(TYPES).map(([k, t]) => `<button type="button" class="stopt" data-v="${k}" aria-pressed="false"><b>${esc(t.name)}${t.char ? `<em>${t.char}</em>` : ""}</b><span>${esc(t.note)}</span></button>`).join("");
  $("source").innerHTML = SOURCES.map(([v, t]) => `<button type="button" data-v="${v}">${t}</button>`).join("");
  $("character").innerHTML = CHARS.map(([v, t]) => `<button type="button" data-v="${v}">${t}</button>`).join("");
  $("macros").innerHTML = MACROS.map(([k, name, sub]) => `<label class="macro"><b>${name.toUpperCase()}</b><span class="pc" id="mv-${k}">50 %</span><small>${sub}</small><input type="range" min="0" max="100" step="1" value="50" id="m-${k}" aria-label="${name}"></label>`).join("");
  for (const [k] of MACROS) {
    $(`m-${k}`).addEventListener("input", (e) => { S.macros[k] = Number(e.target.value); changed(); });
    $(`m-${k}`).addEventListener("dblclick", () => { S.macros[k] = 50; changed(); });
  }
  const reauto = () => { if (S.an) { S.auto = autoBase(S.an, S.source, S.songType); S.restraint = 1; S.askBudget = true; } changed(); };
  const menu = $("st-menu"), stBtn = $("songtype");
  menu.addEventListener("toggle", (e) => {
    stBtn.setAttribute("aria-expanded", String(e.newState === "open"));
    if (e.newState !== "open") return;
    const r = stBtn.getBoundingClientRect();
    menu.style.top = `${Math.min(r.bottom + 6, innerHeight - menu.offsetHeight - 12)}px`;
    menu.style.left = `${Math.max(12, Math.min(r.left, innerWidth - menu.offsetWidth - 12))}px`;
    (menu.querySelector('[aria-pressed="true"]') ?? menu.querySelector(".stopt"))?.focus();
  });
  $("st-grid").addEventListener("click", (e) => {
    const b = e.target.closest(".stopt"); if (!b) return;
    S.songType = b.dataset.v; save("songType", S.songType);
    const ch = TYPES[S.songType].char; if (ch) { S.character = ch; save("character", ch); }
    menu.hidePopover(); stBtn.focus(); reauto();
  });
  $("source").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.source = b.dataset.v; S.sourceAuto = false; reauto(); });
  $("character").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.character = b.dataset.v; save("character", S.character); changed(); });
  $("strength").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.fix = Number(b.dataset.fix); save("fix", S.fix); changed(); });
  $("mode").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.mode = b.dataset.mode; save("mode", S.mode); if (S.mode === "simple" && S.listen) { S.listen = null; postAB(); } buildMods(); changed(false); });
  $("ab").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && S.an) setAB(Number(b.dataset.ab)); });
  $("fair").addEventListener("click", () => { S.fair = !S.fair; save("fair", S.fair); postAB(); paintAll(); });
  const resetAll = () => { if (!S.an) return; S.over = {}; S.listen = null; MACROS.forEach(([k]) => (S.macros[k] = 50)); changed(); postAB(); };
  // presets: your settings (song type, character, Fix, the macros and every knob you moved) saved under a name.
  // The auto part is measured per song, so a preset carries your choices, not another song's measurements.
  const prMenu = $("pr-menu"), prBtn = $("presets");
  const presets = () => ls("presets", {});
  const listPresets = () => {
    const all = presets(), names = Object.keys(all).sort((a, b) => a.localeCompare(b));
    $("pr-list").innerHTML = names.length ? names.map((n) => `<div class="prrow"><button type="button" class="stopt" data-apply="${esc(n)}">${esc(n)}</button><button type="button" class="prdel" data-del="${esc(n)}" aria-label="Delete ${esc(n)}" title="Delete">×</button></div>`).join("")
      : `<div class="prnone">No presets yet. Set the song up the way you like, then name it below.</div>`;
  };
  prMenu.addEventListener("toggle", (e) => {
    prBtn.setAttribute("aria-expanded", String(e.newState === "open"));
    if (e.newState !== "open") return;
    listPresets();
    const r = prBtn.getBoundingClientRect();
    prMenu.style.top = `${Math.min(r.bottom + 6, innerHeight - prMenu.offsetHeight - 12)}px`;
    prMenu.style.left = `${Math.max(12, Math.min(r.left, innerWidth - prMenu.offsetWidth - 12))}px`;
    $("pr-name").focus();
  });
  $("pr-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("pr-name").value.trim(); if (!name || !S.an) return;
    const all = presets(), had = name in all;
    all[name] = { songType: S.songType, character: S.character, fix: S.fix, macros: { ...S.macros }, over: structuredClone(S.over) };
    save("presets", all); $("pr-name").value = ""; listPresets();
    toast(`${had ? "Updated" : "Saved"} preset “${esc(name)}”`);
  });
  $("pr-list").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) {
      const all = presets(), n = del.dataset.del, gone = all[n]; delete all[n]; save("presets", all); listPresets();
      toast(`Deleted preset “${esc(n)}”`, false, [["Undo", () => { const a = presets(); a[n] = gone; save("presets", a); if (prMenu.matches(":popover-open")) listPresets(); $("toast").hidden = true; }]]);
      return;
    }
    const b = e.target.closest("[data-apply]"); if (!b || !S.an) return;
    const pr = presets()[b.dataset.apply]; if (!pr) return;
    if (TYPES[pr.songType]) { S.songType = pr.songType; save("songType", S.songType); }
    if (pr.character) { S.character = pr.character; save("character", S.character); }
    if (Number.isFinite(pr.fix)) { S.fix = pr.fix; save("fix", S.fix); }
    MACROS.forEach(([k]) => (S.macros[k] = pr.macros?.[k] ?? 50));
    S.over = structuredClone(pr.over ?? {}); S.listen = null;
    prMenu.hidePopover(); prBtn.focus(); postAB(); reauto();
    toast(`Applied preset “${esc(b.dataset.apply)}”`);
  });
  $("reset").addEventListener("click", resetAll); $("reset2").addEventListener("click", resetAll);
  $("play").addEventListener("click", () => (S.playing ? stop() : play()));
  $("open").addEventListener("click", () => { $("drop").hidden = false; });
  $("choose").addEventListener("click", () => $("file").click());
  $("drop-close").addEventListener("click", () => ($("drop").hidden = true));
  $("file").addEventListener("change", (e) => { openFile(e.target.files[0]); e.target.value = ""; });
  $("help").addEventListener("click", () => $("help-dlg").showModal()); $("help-close").addEventListener("click", () => $("help-dlg").close());
  $("export").addEventListener("click", () => { document.querySelectorAll("#fmt button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.fmt === S.fmt))); $("exp-msg").textContent = ""; showSaveTo(); $("export-dlg").showModal(); });
  $("fmt").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.fmt = b.dataset.fmt; save("fmt", S.fmt); document.querySelectorAll("#fmt button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); });
  $("exp-go").addEventListener("click", doExport);
  $("exp-change").addEventListener("click", changeSaveTo); $("exp-cancel").addEventListener("click", () => $("export-dlg").close());

  // fix dial: drag up/down, wheel, arrows
  const dial = $("dial"); let dy = 0, df = 0, dd = false;
  const setFix = (v) => { S.fix = Math.round(clamp(v, 0, 100)); save("fix", S.fix); changed(); };
  dial.addEventListener("pointerdown", (e) => { dd = true; dy = e.clientY; df = S.fix; dial.setPointerCapture(e.pointerId); });
  dial.addEventListener("pointermove", (e) => { if (dd) setFix(df + (dy - e.clientY) / 2); });
  dial.addEventListener("pointerup", () => (dd = false));
  dial.addEventListener("wheel", (e) => { e.preventDefault(); setFix(S.fix - Math.sign(e.deltaY) * 2); }, { passive: false });
  dial.addEventListener("keydown", (e) => { const s = { ArrowUp: 2, ArrowRight: 2, ArrowDown: -2, ArrowLeft: -2 }[e.key]; if (s) { e.preventDefault(); e.stopPropagation(); setFix(S.fix + s); } });

  // waveform seek
  const wave = $("wave");
  const seekAt = (e) => { if (!S.buf) return; const r = wave.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * S.buf.duration); };
  let wd = false;
  wave.addEventListener("pointerdown", (e) => { if (!S.buf) return; wd = true; wave.setPointerCapture(e.pointerId); seekAt(e); });
  wave.addEventListener("pointerup", () => (wd = false));
  wave.addEventListener("keydown", (e) => { if (!S.buf) return; const s = { ArrowLeft: -5, ArrowRight: 5 }[e.key]; if (s) { e.preventDefault(); e.stopPropagation(); seek(position() + s); } });

  // drag and drop anywhere
  const drop = $("drop");
  addEventListener("dragover", (e) => { e.preventDefault(); if (S.loading) return; drop.hidden = false; drop.classList.add("over"); });
  addEventListener("dragleave", (e) => { if (e.relatedTarget === null) { drop.classList.remove("over"); if (S.an && $("loading").hidden) drop.hidden = true; } });
  addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (S.loading) return; const f = e.dataTransfer.files[0]; if (f) openFile(f); else if (S.an) drop.hidden = true; });

  // keys. Space and B work wherever the focus is (after clicking a button or dragging a macro too), as in a DAW;
  // only a menu, a dialog or a text field keeps them. Buttons, and the What I changed header, still answer to Enter.
  addEventListener("keydown", (e) => {
    const t = e.target, typing = t.closest?.("select, textarea, dialog, [popover]") || (t.tagName === "INPUT" && t.type !== "range");
    if (typing || e.metaKey || e.ctrlKey || e.altKey || S.loading) return;
    const slider = t.closest?.(".knob, [role=slider], input[type=range]"); // arrows belong to the control under focus
    if (e.key === " " || e.code === "Space") { if (S.buf) { e.preventDefault(); S.playing ? stop() : play(); } }
    else if ((e.key === "b" || e.key === "B") && S.an) { e.preventDefault(); setAB(S.ab ? 0 : 1); }
    else if (e.key === "ArrowLeft" && S.buf && !slider) { e.preventDefault(); seek(position() - 5); }
    else if (e.key === "ArrowRight" && S.buf && !slider) { e.preventDefault(); seek(position() + 5); }
    else if (e.key === "Escape" && S.an) drop.hidden = true;
  });
  // Space is ours: stop a focused button (or the What I changed header) from also "clicking" itself when the key comes back up
  addEventListener("keyup", (e) => { if ((e.key === " " || e.code === "Space") && S.buf && e.target.closest?.("button, a, summary") && !e.target.closest?.("dialog, [popover]")) e.preventDefault(); });
  addEventListener("resize", () => { drawSpectrum(); drawToneMini(); drawWave(); });
  // light/dark follows the Mac (as Admin does): re-read the colours and redraw
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { cssCache.clear(); paintAll(); drawWave(); });

  buildMods();
  paintAll();
  if (new URLSearchParams(location.search).has("debug")) window.__polish = { S, resolve, measure, changed, openFile, autoBase, TYPES, MODS }; // for automated checks only
}

init();
