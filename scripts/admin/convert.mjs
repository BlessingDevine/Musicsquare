// Convert: turn an image, video or audio file into another format, on this Mac only (Squaredrum Admin → /convert).
//
// The page sends each file in pieces (as Polish does: one big body crashed the browser tab past ~128 MB), the server
// works out what it is (ffprobe, sips), the page offers the formats that make sense for it, and a conversion runs
// one at a time with its progress read from ffmpeg. The result is written straight into a folder chosen in the Mac's
// folder dialog, under a name that never overwrites anything.
//
// Engines: ffmpeg for video and audio; sips (the Mac's own image engine, which reads HEIC, RAW, PSD, WebP…) for
// images, with cwebp for WebP, which sips can read but not write.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

const DIR = join(tmpdir(), "squaredrum-convert");
const MAX = 20 * 1024 ** 3; // 20 GB a file
const IMAGE_EXT = new Set("jpg jpeg jpe png heic heif hif webp tif tiff gif bmp avif psd dng cr2 cr3 nef arw raf orf rw2 jxl jp2 ico tga exr".split(" "));

// What each kind can become. q: the quality choices shown for that format (first is the default).
const Q3 = [{ id: "best", label: "Best" }, { id: "balanced", label: "Balanced" }, { id: "small", label: "Smaller file" }];
const BITS = [{ id: "24", label: "24-bit" }, { id: "16", label: "16-bit" }];
const AUDIO = [
  { id: "mp3", label: "MP3", note: "Plays everywhere", q: [{ id: "320", label: "320 kbps" }, { id: "192", label: "192 kbps" }, { id: "128", label: "128 kbps" }] },
  { id: "wav", label: "WAV", note: "Uncompressed", q: BITS },
  { id: "m4a", label: "M4A", note: "AAC · Apple", q: [{ id: "256", label: "256 kbps" }, { id: "192", label: "192 kbps" }, { id: "128", label: "128 kbps" }] },
  { id: "flac", label: "FLAC", note: "Lossless, smaller", q: BITS },
  { id: "alac", label: "Apple Lossless", note: ".m4a, lossless", q: BITS },
  { id: "aiff", label: "AIFF", note: "Uncompressed · Mac", q: BITS },
  { id: "opus", label: "Opus", note: "Small, for the web", q: [{ id: "160", label: "160 kbps" }, { id: "128", label: "128 kbps" }, { id: "96", label: "96 kbps" }] },
];
export const FORMATS = {
  image: [
    { id: "jpg", label: "JPG", note: "Photos, small", q: Q3 },
    { id: "png", label: "PNG", note: "Lossless, keeps transparency", q: [] },
    { id: "webp", label: "WebP", note: "For the web", q: Q3 },
    { id: "heic", label: "HEIC", note: "Apple, very small", q: Q3 },
    { id: "avif", label: "AVIF", note: "Newest web format", q: Q3 },
    { id: "tiff", label: "TIFF", note: "Print, lossless", q: [] },
    { id: "gif", label: "GIF", note: "256 colours", q: [] },
    { id: "bmp", label: "BMP", note: "Uncompressed", q: [] },
  ],
  video: [
    { id: "mp4", label: "MP4", note: "H.264 · plays everywhere", q: Q3 },
    { id: "hevc", label: "MP4 (HEVC)", note: "H.265 · half the size", q: Q3 },
    { id: "mov", label: "MOV", note: "H.264 · QuickTime", q: Q3 },
    { id: "prores", label: "MOV (ProRes)", note: "For editing, very large", q: [{ id: "hq", label: "422 HQ" }, { id: "std", label: "422" }, { id: "lt", label: "422 LT" }] },
    { id: "webm", label: "WebM", note: "VP9 · for the web, slow", q: Q3 },
    { id: "mkv", label: "MKV", note: "H.264 · keeps every track", q: Q3 },
    { id: "gif", label: "GIF", note: "Animated, no sound", q: [{ id: "15", label: "15 fps" }, { id: "12", label: "12 fps" }, { id: "8", label: "8 fps" }] },
    ...AUDIO.map((a) => ({ ...a, id: `a-${a.id}`, label: `${a.label} (sound only)`, audioOnly: true })),
  ],
  audio: AUDIO,
};
export const SIZES = {
  image: [{ id: "orig", label: "Original" }, { id: "4096", label: "4096 px" }, { id: "2048", label: "2048 px" }, { id: "1080", label: "1080 px" }],
  video: [{ id: "orig", label: "Original" }, { id: "2160", label: "4K" }, { id: "1080", label: "1080p" }, { id: "720", label: "720p" }, { id: "480", label: "480p" }],
  audio: [],
};

const uploads = new Map(); // id → { dir, file, name, parts, bytes, at, info }
const picked = new Set(); // folders chosen in the dialog: the only places a conversion may write
const saved = new Set(); // files written, so "Show in Finder" may reveal them
const jobs = new Map(); // job id → { child, pct, state, error, path, at }
let lastFolder = null;
let busy = null;

function cleanOld() {
  const old = Date.now() - 3600e3 * 6;
  for (const [k, u] of uploads) if (u.at < old) { rmSync(u.dir, { recursive: true, force: true }); uploads.delete(k); }
  for (const [k, j] of jobs) if (j.at < old && j.state !== "running") jobs.delete(k);
}

function run(cmd, args) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err = (err + b).slice(-3000)));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(out) : fail(new Error(err.trim().split("\n").pop() || `${cmd} stopped (${code})`))));
  });
}

const safeName = (raw) => basename(String(raw ?? "")).replace(/[\u0000-\u001f/\\:]/g, "").replace(/^\.+/, "").slice(0, 180) || "file";

/** What the file is: kind (image / video / audio), size, length, and whether it has sound or a cover. */
async function inspect(file, name) {
  const ext = extname(name).slice(1).toLowerCase();
  let probe = null;
  try { probe = JSON.parse(await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file])); } catch {}
  const streams = probe?.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const cover = streams.some((s) => s.codec_type === "video" && s.disposition?.attached_pic);
  const duration = Number(probe?.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0;
  const frames = Number(v?.nb_frames) || 0;
  const animated = ext === "gif" || ext === "webp" ? frames > 1 || duration > 0.2 : false;
  if (IMAGE_EXT.has(ext) && !animated) {
    let width = 0, height = 0;
    try {
      const s = await run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
      width = Number(s.match(/pixelWidth: (\d+)/)?.[1]) || 0;
      height = Number(s.match(/pixelHeight: (\d+)/)?.[1]) || 0;
    } catch {}
    if (!width) throw new Error(`The Mac can't read ${name} as an image.`);
    return { kind: "image", width, height, ext };
  }
  if (v && (duration > 0 || animated)) {
    return { kind: "video", width: v.width, height: v.height, duration, hasAudio: !!a, codec: v.codec_name, ext };
  }
  if (a) return { kind: "audio", duration, codec: a.codec_name, rate: Number(a.sample_rate) || 0, channels: a.channels, cover, ext };
  throw new Error(`${name} isn't an image, video or audio file I can read.`);
}

/** One piece of an upload. The last piece (last=1) gets the file inspected; the answer carries its kind and formats. */
export async function upload(req, id, part, rawName, last) {
  cleanOld();
  if (!/^[a-f0-9]{32}$/.test(id ?? "")) throw new Error("Bad upload.");
  let u = uploads.get(id);
  if (!u && Number(part) === 0) {
    const name = safeName(rawName);
    const dir = join(DIR, id);
    mkdirSync(dir, { recursive: true });
    uploads.set(id, (u = { dir, file: join(dir, name), name, parts: 0, bytes: 0, at: Date.now(), info: null }));
  }
  if (!u || Number(part) !== u.parts) throw new Error("That upload was interrupted. Add the file again.");
  const len = Number(req.headers["content-length"] ?? 0);
  if (u.bytes + len > MAX) throw new Error("That file is over 20 GB.");
  await pipeline(req, createWriteStream(u.file, { flags: u.parts ? "a" : "wx" }));
  u.parts++; u.bytes += len; u.at = Date.now();
  if (last !== "1") return { ok: true };
  u.info = await inspect(u.file, u.name).catch((e) => { rmSync(u.dir, { recursive: true, force: true }); uploads.delete(id); throw e; });
  return { ok: true, ...u.info, bytes: u.bytes, formats: FORMATS[u.info.kind], sizes: SIZES[u.info.kind] };
}

export function forget(id) {
  const u = uploads.get(String(id ?? ""));
  if (u) { rmSync(u.dir, { recursive: true, force: true }); uploads.delete(String(id)); }
  return { ok: true };
}

/** The Mac's folder dialog (picker comes from server.mjs); remembers the answer as a place we may write to. */
export async function chooseFolder(picker, start = null) {
  const from = start && existsSync(start) ? start : lastFolder && existsSync(lastFolder) ? lastFolder : null;
  const folder = await picker("Save converted files in…", from);
  if (folder) { picked.add(resolve(folder)); lastFolder = resolve(folder); }
  return { folder };
}
/** A folder server.mjs vouches for (the one the file came from), so a conversion may write there. */
export function allow(folder) { picked.add(resolve(folder)); }
export const lastChosen = () => ({ folder: lastFolder && existsSync(lastFolder) ? lastFolder : null });

const AUDIO_EXT = { mp3: "mp3", wav: "wav", m4a: "m4a", flac: "flac", alac: "m4a", aiff: "aiff", opus: "opus" };
const VIDEO_EXT = { mp4: "mp4", hevc: "mp4", mov: "mov", prores: "mov", webm: "webm", mkv: "mkv", gif: "gif" };

function audioArgs(fmt, q, info, keepCover) {
  const pcm = q === "16" ? "s16" : "s24";
  const cover = keepCover && info.cover ? ["-map", "0:v:0", "-c:v", "copy", "-disposition:v:0", "attached_pic"] : [];
  switch (fmt) {
    case "mp3": return ["-map", "0:a:0", ...cover, "-c:a", "libmp3lame", "-b:a", `${q}k`, "-id3v2_version", "3", "-f", "mp3"];
    case "wav": return ["-map", "0:a:0", "-c:a", `pcm_${pcm}le`, "-f", "wav"];
    case "aiff": return ["-map", "0:a:0", "-c:a", `pcm_${pcm}be`, "-f", "aiff"];
    case "m4a": return ["-map", "0:a:0", ...cover, "-c:a", "aac_at", "-b:a", `${q}k`, "-movflags", "+faststart", "-f", "ipod"];
    case "alac": return ["-map", "0:a:0", ...cover, "-c:a", "alac", "-sample_fmt", q === "16" ? "s16p" : "s32p", "-f", "ipod"];
    case "flac": return ["-map", "0:a:0", ...cover, "-c:a", "flac", "-sample_fmt", q === "16" ? "s16" : "s32", ...(q === "16" ? [] : ["-bits_per_raw_sample", "24"]), "-f", "flac"];
    case "opus": return ["-map", "0:a:0", "-c:a", "libopus", "-b:a", `${q}k`, "-ar", "48000", "-f", "ogg"];
  }
  throw new Error("Unknown format.");
}

/** Scale so the SHORT side is at most n (1080p means 1080 tall in landscape, 1080 wide in portrait); never enlarges. */
function scaleFilter(n) {
  if (!n) return null;
  return `scale='if(gte(iw,ih),-2,min(iw,${n}))':'if(gte(iw,ih),min(ih,${n}),-2)'`;
}

function videoArgs(fmt, q, size, info) {
  const crf = { best: 18, balanced: 23, small: 28 }[q] ?? 23;
  const vf = [scaleFilter(size), "format=yuv420p"].filter(Boolean).join(",");
  const sound = info.hasAudio ? ["-map", "0:a:0?", "-c:a", "aac_at", "-b:a", q === "small" ? "128k" : "192k"] : [];
  const h264 = ["-map", "0:v:0", "-vf", vf, "-c:v", "libx264", "-preset", q === "best" ? "slow" : "medium", "-crf", String(crf), ...sound];
  switch (fmt) {
    case "mp4": return [...h264, "-movflags", "+faststart", "-f", "mp4"];
    case "mov": return [...h264, "-f", "mov"];
    case "mkv": return ["-map", "0:v:0", "-vf", vf, "-c:v", "libx264", "-preset", "medium", "-crf", String(crf), ...(info.hasAudio ? ["-map", "0:a?", "-c:a", "aac_at", "-b:a", "192k"] : []), "-map", "0:s?", "-c:s", "copy", "-f", "matroska"];
    case "hevc": return ["-map", "0:v:0", "-vf", vf, "-c:v", "libx265", "-preset", "medium", "-crf", String(crf + 4), "-tag:v", "hvc1", "-x265-params", "log-level=error", ...sound, "-movflags", "+faststart", "-f", "mp4"];
    case "webm": return ["-map", "0:v:0", "-vf", vf, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(crf + 12), "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", ...(info.hasAudio ? ["-map", "0:a:0?", "-c:a", "libopus", "-b:a", "128k"] : []), "-f", "webm"];
    case "prores": {
      const profile = { hq: "3", std: "2", lt: "1" }[q] ?? "3";
      return ["-map", "0:v:0", ...(size ? ["-vf", scaleFilter(size)] : []), "-c:v", "prores_ks", "-profile:v", profile, "-pix_fmt", "yuv422p10le", ...(info.hasAudio ? ["-map", "0:a:0?", "-c:a", "pcm_s24le"] : []), "-f", "mov"];
    }
    case "gif": {
      const fps = Number(q) || 12;
      const w = size ? scaleFilter(size) : `scale='min(iw,720)':-2`; // a full-size GIF is huge; 720 wide unless a size is picked
      return ["-filter_complex", `[0:v:0]fps=${fps},${w}:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, "-loop", "0", "-f", "gif"];
    }
  }
  throw new Error("Unknown format.");
}

function uniquePath(folder, stem, ext) {
  let to = join(folder, `${stem}.${ext}`);
  for (let n = 2; existsSync(to); n++) to = join(folder, `${stem} ${n}.${ext}`);
  return to;
}

/** Starts one conversion. Answers at once with a job id; the page asks for its progress. */
export function start({ id, format, quality, size, folder }) {
  cleanOld();
  if (busy && jobs.get(busy)?.state === "running") throw new Error("Another conversion is running. Wait for it, or stop it.");
  const u = uploads.get(String(id ?? ""));
  if (!u?.info) throw new Error("That file is gone. Add it again.");
  const f = resolve(String(folder ?? ""));
  if (!picked.has(f)) throw new Error("Choose the folder to save in again.");
  if (!existsSync(f)) throw new Error("That folder is gone. Choose another.");
  const kind = u.info.kind;
  const def = FORMATS[kind].find((x) => x.id === format);
  if (!def) throw new Error("Pick a format.");
  const q = def.q.length ? (def.q.some((x) => x.id === quality) ? quality : def.q[0].id) : null;
  const px = SIZES[kind].some((s) => s.id === size) && size !== "orig" ? Number(size) : 0;
  const audioOnly = kind === "audio" || !!def.audioOnly;
  if (def.audioOnly && !u.info.hasAudio) throw new Error("That video has no sound to keep.");

  const stem = u.name.replace(/\.[^.]+$/, "") || "converted";
  const job = randomBytes(8).toString("hex");
  const j = { state: "running", pct: 0, error: null, path: null, bytes: null, at: Date.now(), child: null, stopped: false };
  jobs.set(job, j);
  busy = job;

  const finish = (to, err) => {
    if (err) {
      j.state = j.stopped ? "stopped" : "failed";
      j.error = j.stopped ? "Stopped." : err.message;
      if (to) rmSync(to, { force: true });
      return;
    }
    j.state = "done"; j.pct = 100; j.path = to; j.bytes = statSync(to).size;
    saved.add(to);
  };

  if (kind === "image") {
    convertImage(u, def.id, q, px, f, stem, j).then((to) => finish(to), (e) => finish(null, e));
    return { job };
  }

  // ffmpeg: video and audio. It writes a hidden ".name.converting" file and the finished file takes its real name only
  // at the end, so a stopped or failed run never leaves half a file under a real name.
  const fmt = def.audioOnly ? def.id.slice(2) : def.id;
  const ext = audioOnly ? AUDIO_EXT[fmt] : VIDEO_EXT[fmt];
  const args = audioOnly ? audioArgs(fmt, q, u.info, kind === "audio") : videoArgs(fmt, q, px, u.info);
  const to = uniquePath(f, stem, ext);
  const tmp = join(f, `.${basename(to)}.converting`);
  const argv = ["-hide_banner", "-v", "error", "-nostats", "-progress", "pipe:1", "-y", "-i", u.file, "-map_metadata", "0", ...args, tmp];
  const child = spawn("ffmpeg", argv, { stdio: ["ignore", "pipe", "pipe"] });
  j.child = child;
  let err = "", buf = "";
  const total = u.info.duration || 0;
  child.stdout.on("data", (b) => {
    buf += b;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) {
      const m = l.match(/^out_time_us=(\d+)/);
      if (m && total > 0) j.pct = Math.max(j.pct, Math.min(99, (Number(m[1]) / 1e6 / total) * 100));
    }
  });
  child.stderr.on("data", (b) => (err = (err + b).slice(-3000)));
  child.on("error", (e) => finish(tmp, e));
  child.on("close", (code) => {
    if (j.stopped) return finish(tmp, new Error("Stopped."));
    if (code !== 0) return finish(tmp, new Error(err.trim().split("\n").pop() || `ffmpeg stopped (${code})`));
    const final = existsSync(to) ? uniquePath(f, stem, ext) : to; // something took the name meanwhile
    try { renameSync(tmp, final); } catch (e) { return finish(tmp, e); }
    finish(final);
  });
  return { job };
}

async function convertImage(u, fmt, q, px, folder, stem, j) {
  const quality = { best: "95", balanced: "82", small: "65" }[q] ?? "90";
  const work = join(u.dir, `out-${randomBytes(4).toString("hex")}`);
  mkdirSync(work);
  try {
    const resize = px && Math.max(u.info.width, u.info.height) > px ? ["-Z", String(px)] : [];
    const step = (n) => { if (j.stopped) throw new Error("Stopped."); j.pct = Math.max(j.pct, n); };
    step(10);
    let out;
    if (fmt === "webp") {
      const png = join(work, "in.png");
      await run("sips", ["-s", "format", "png", ...resize, u.file, "--out", png]);
      step(55);
      out = join(work, "out.webp");
      await run("cwebp", ["-quiet", "-metadata", "icc", "-q", quality, png, "-o", out]);
    } else {
      const sipsFmt = { jpg: "jpeg", png: "png", heic: "heic", avif: "avif", tiff: "tiff", gif: "gif", bmp: "bmp" }[fmt];
      out = join(work, `out.${fmt}`);
      const opts = ["jpg", "heic", "avif"].includes(fmt) ? ["-s", "formatOptions", quality] : [];
      await run("sips", ["-s", "format", sipsFmt, ...opts, ...resize, u.file, "--out", out]);
    }
    step(90);
    const to = uniquePath(folder, stem, fmt);
    copyFileSync(out, to);
    return to;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function status(job) {
  const j = jobs.get(String(job ?? ""));
  if (!j) throw new Error("That conversion is gone.");
  return { state: j.state, pct: Math.round(j.pct * 10) / 10, error: j.error, path: j.path, saved: j.path ? basename(j.path) : null, bytes: j.bytes };
}

export function stop(job) {
  const j = jobs.get(String(job ?? ""));
  if (j && j.state === "running") { j.stopped = true; j.child?.kill("SIGKILL"); } // SIGTERM makes ffmpeg finish the file first; the half file is thrown away anyway
  return { ok: true };
}

export function reveal(path) {
  const p = String(path ?? "");
  if (!saved.has(p) || !existsSync(p)) throw new Error("That file isn't there any more.");
  spawn("open", ["-R", p], { stdio: "ignore" });
  return { ok: true };
}

/** On start: clear uploads an earlier run of Admin left behind. */
export function cleanStart() {
  if (!existsSync(DIR)) return;
  for (const d of readdirSync(DIR)) rmSync(join(DIR, d), { recursive: true, force: true });
}
