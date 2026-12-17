// Squaredrum Admin: buttons for the everyday catalogue jobs, so they don't need
// the Terminal. A small web server on this Mac only (127.0.0.1); it runs the
// scripts in scripts/catalog (and scripts/admin/jobs) and shows their output.
//
//   node scripts/admin/server.mjs        then open http://localhost:4747
//
// Started by the "Squaredrum Admin" app on the Desktop (scripts/admin/make-app.sh).
// Only one job runs at a time. Every job that changes something is previewed
// first; the page asks before running it for real. Requests must carry the
// token printed into the page, so no other website can start a job.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, parse, posix, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { LABELS_ROOT, parseImprint } from "../catalog/scan.mjs";
import { KINDS, VO_INBOX, voiceFiles } from "./jobs/voiceover.mjs";
import { TAG, VB_LANGS, VOICES_ROOT, safe, transcribe, vb, vbUp, voiceFolder, voiceOwner } from "./jobs/voices.mjs";
import { IMG_INBOX, IMG_KINDS, IMG_OUT, imageFiles, imageSize } from "./jobs/upscale.mjs";
import * as convert from "./convert.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");
const PORT = Number(process.env.ADMIN_PORT ?? 4747);
const TOKEN = randomBytes(24).toString("hex");
process.loadEnvFile(join(REPO, ".env.local"));
process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? "/usr/bin:/bin"}`;
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

// --- what the page may run ----------------------------------------------------

const SLUG = /^[a-z0-9-]{1,60}$/;
const UUID = /^[0-9a-f-]{36}$/;
const LANGS = ["en", "sw", "sn", "ln", "fr", "pt", "es", "yo"];
const cat = (f) => join(REPO, "scripts/catalog", f);
const job = (f) => join(HERE, "jobs", f);

/**
 * Each job turns the form's values into one or more script runs. `apply` is
 * false for the preview and true for the real run. Anything not checked here
 * never reaches a script.
 */
const JOBS = {
  newfiles: ({ label }) => [[job("newfiles.mjs"), need(label, SLUG)]],
  // Covers for the imported label only: a full covers run reads every album in the catalogue.
  import: ({ label }, apply) => {
    const slug = need(label, SLUG);
    if (!apply) return [[job("newfiles.mjs"), slug]];
    const folder = labelFolder(slug);
    return [[cat("ingest.mjs"), "--only", slug], [cat("covers.mjs"), ...(folder ? ["--only", folder] : []), "--upload"]];
  },
  // An album name looks at that album's folder only; empty checks every album, label and single cover.
  covers: async ({ album }, apply) => {
    const upload = apply ? ["--upload"] : [];
    if (!album?.trim()) return [[cat("covers.mjs"), ...upload]];
    return (await albumFolders(need(album.trim(), /^[^\n]{1,120}$/))).map((f) => [cat("covers.mjs"), "--only", f, ...upload]);
  },
  lyrics: (_, apply) => [[cat("media.mjs"), ...(apply ? ["--upload"] : [])]],
  sync: ({ who, lang }, apply) => [
    [cat("sync-lyrics.mjs"), "--only", need(who, /^[^\n]{1,80}$/), "--lang", LANGS.includes(lang) ? lang : "en", ...(apply ? ["--upload"] : [])],
  ],
  photos: ({ artist }, apply) => [[cat("photos.mjs"), need(artist, SLUG), ...(apply ? ["--upload"] : [])]],
  replace: async ({ song }, apply) => {
    const s = await songRow(need(song, UUID));
    if (!apply) return [["echo", `Will upload the file now in the folder for:\n  ${s.title} (${s.song_code})\n  ${s.source_path}\nLikes, playlists and lyrics stay.`]];
    return [[cat("replace.mjs"), s.source_path]];
  },
  rename: ({ song, title }, apply) => [[job("rename.mjs"), need(song, UUID), need(title, /^[^\n]{1,120}$/), ...(apply ? ["--apply"] : [])]],
  status: ({ song, to }, apply) => [[job("status.mjs"), need(song, UUID), need(to, /^(archived|released_radio)$/), ...(apply ? ["--apply"] : [])]],
  instagram: ({ artist, handle }, apply) => [[job("instagram.mjs"), need(artist, SLUG), handle?.trim() ? handle.trim() : "-", ...(apply ? ["--apply"] : [])]],
  hold: async ({ artist, action }, apply) => {
    if (action === "list") return [[cat("hold.mjs"), "--list"]];
    const name = (await artistRow(need(artist, SLUG))).artist_name;
    if (!apply) return [["echo", action === "release" ? `Will put ${name}'s music back on air everywhere.` : `Will take ${name}'s music off air everywhere (nothing is deleted).`]];
    return [[cat("hold.mjs"), ...(action === "release" ? ["--release"] : []), name]];
  },
  explicit: (_, apply) => [[cat("explicit.mjs"), ...(apply ? ["--apply"] : [])]],
  playlists: (_, apply) => [[cat("playlists.mjs"), ...(apply ? ["--upload"] : [])]],
  canvas: (_, apply) => [[cat("canvas.mjs"), ...(apply ? ["--upload"] : [])]],
  audit: () => [[cat("audit.mjs")]],
  fingerprints: (_, apply) => [[cat("fingerprints.mjs"), ...(apply ? ["--apply"] : [])]],
  drumroll: () => [[join(REPO, "scripts/newsletter/drumroll.mjs")]],
  drumrollsend: ({ test }, apply) =>
    test?.trim()
      ? [[join(REPO, "scripts/newsletter/send.mjs"), ...(apply ? ["--test", need(test.trim(), /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/)] : [])]]
      : [[join(REPO, "scripts/newsletter/send.mjs"), ...(apply ? ["--schedule"] : [])]],
  voiceover: ({ vosrc, vofiles, vodest, vofmt, volevel, vostrength }, apply) => [
    [
      job("voiceover.mjs"),
      "--src", voFolder(vosrc),
      ...(Array.isArray(vofiles) ? vofiles.slice(0, 300).flatMap((f) => ["--file", need(String(f), /^[^\n\/]{1,255}$/)]) : []),
      "--dest", voFolder(vodest),
      "--format", need(vofmt ?? "wav", /^(wav|mp3|both)$/),
      "--level", need(volevel ?? "level", /^(level|keep)$/),
      "--strength", String(Math.min(100, Math.max(0, Math.round(Number(need(String(vostrength ?? "100"), /^\d{1,3}$/)))))),
      ...(apply ? ["--apply"] : []),
    ],
  ],
  // Upscale images in IMAGES/To upscale with Kandinsky ImageSR on this Mac's GPU.
  // Results wait in IMAGES/Upscaled until Download moves them where you choose.
  upscale: ({ upsize, upcreat }, apply) => [[
    job("upscale.mjs"),
    "--size", need(upsize ?? "4", /^(1|2|4|8k)$/),
    "--creativity", need(upcreat ?? "4", /^[0-8]$/),
    ...(apply ? ["--apply"] : []),
  ]],
  // Artist voices: speak lines in a Voicebox voice. Nothing to preview; it only adds new clips.
  voices: ({ vbprofile, vblines, vbinstruct }) => {
    const lines = (Array.isArray(vblines) ? vblines : []).map((l) => String(l).trim()).filter(Boolean);
    if (!lines.length) throw new Error("Type at least one line.");
    if (lines.length > 50) throw new Error("50 lines at a time at most.");
    return [[
      job("voices.mjs"),
      "--profile", need(vbprofile, UUID),
      ...lines.flatMap((l) => ["--line", need(l, /^[^\n]{1,1000}$/)]),
      ...(vbinstruct?.trim() ? ["--instruct", need(vbinstruct.trim(), /^[^\n]{1,300}$/)] : []),
    ]];
  },
  friday: ({ which }, apply) => [
    [cat("release.mjs"), ...(which?.trim() ? ["--only", need(which.trim(), /^[^\n]{1,120}$/)] : []), ...(apply ? ["--apply"] : [])],
  ],
};

function need(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error("Something in the form is missing or not allowed.");
  return value;
}

async function songRow(id) {
  const { data, error } = await db.from("songs").select("song_id, song_code, title, source_path").eq("song_id", id).maybeSingle();
  if (error || !data) throw new Error("Song not found.");
  return data;
}
/** The LABELS folder for a label slug ("piano-nation" → "LABELS/Piano Nation - Afro-house, Amapiano"), or null. */
function labelFolder(slug) {
  const name = readdirSync(LABELS_ROOT).find((n) => !n.startsWith(".") && parseImprint(n).slug === slug);
  return name ? join(LABELS_ROOT, name) : null;
}
/** Every folder holding songs of the album with this name (any capitals). */
async function albumFolders(album) {
  const { data, error } = await db.from("songs").select("source_path").ilike("album_title", album.replace(/[%_\\]/g, "\\$&"));
  if (error) throw new Error(error.message);
  const folders = [...new Set(data.map((r) => posix.dirname(r.source_path)))];
  if (!folders.length) throw new Error(`No album called "${album}" in the catalogue.`);
  return folders;
}
async function artistRow(slug) {
  const { data, error } = await db.from("artists").select("artist_name").eq("slug", slug).maybeSingle();
  if (error || !data) throw new Error("Artist not found.");
  return data;
}

// --- voiceovers: folders, uploads and auditions for "Clean voiceovers" ------------

// The page may only use the To clean folder and folders picked in this Mac's own folder dialog.
const voPicked = new Set([resolve(VO_INBOX)]);
const AUDITION = join(tmpdir(), "squaredrum-vo-audition");
let auditioning = false;

function voFolder(src) {
  const p = resolve(typeof src === "string" && src ? src : VO_INBOX);
  if (!voPicked.has(p)) throw new Error("Choose the folder again.");
  if (p === resolve(VO_INBOX)) mkdirSync(p, { recursive: true });
  if (!existsSync(p)) throw new Error("That folder is gone. Choose it again.");
  return p;
}

/** Shows the Mac's folder dialog; resolves to the chosen path, or null if cancelled. */
function pickFolder(prompt = "Choose a folder of voiceovers to clean", start = null) {
  return new Promise((done) => {
    const from = start && existsSync(start) ? ` default location (POSIX file ${JSON.stringify(start)})` : "";
    const script = ["activate", `POSIX path of (choose folder with prompt ${JSON.stringify(prompt)}${from})`];
    const child = spawn("osascript", script.flatMap((l) => ["-e", l]));
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.on("close", (code) => {
      if (code !== 0 || !out.trim()) return done(null);
      const p = resolve(out.trim());
      voPicked.add(p);
      done(p);
    });
  });
}

/**
 * Where an uploaded file came from on this Mac. A browser never tells the page a file's path, so Spotlight is asked
 * for files with the same name; the one with the same size (and the same date, when the page knows it) is the
 * original. Its folder becomes the default place to save the result, and may be written to like a picked folder.
 * Null when nothing matches, or when equal copies sit in different folders and it can't tell which.
 */
const sourceFolders = new Set(); // folders found this way
function findSourceFolder(name, size, mtime) {
  const n = basename(String(name ?? ""));
  const bytes = Number(size), when = Number(mtime);
  if (!n || !Number.isFinite(bytes) || bytes <= 0) return null;
  const q = `kMDItemFSName == "${n.replace(/["\\*]/g, (c) => `\\${c}`)}"`;
  const r = spawnSync("mdfind", ["-onlyin", homedir(), q], { encoding: "utf8", timeout: 8000 });
  const ours = [tmpdir(), IMG_INBOX, IMG_OUT, join(homedir(), ".Trash"), join(homedir(), "Library")].map((p) => resolve(p));
  const hits = String(r.stdout ?? "").split("\n").filter(Boolean).map((p) => resolve(p))
    .filter((p) => !ours.some((o) => p.startsWith(o + sep)))
    .map((p) => { try { const s = statSync(p); return s.isFile() && s.size === bytes ? { p, off: Number.isFinite(when) && when > 0 ? Math.abs(s.mtimeMs - when) : 0 } : null; } catch { return null; } })
    .filter((h) => h && h.off < 2000);
  if (!hits.length) return null;
  const best = Math.min(...hits.map((h) => h.off));
  const folders = [...new Set(hits.filter((h) => h.off - best < 1).map((h) => dirname(h.p)))];
  if (folders.length !== 1) return null;
  sourceFolders.add(folders[0]);
  return folders[0];
}
/** A folder the page may save into: one found by findSourceFolder or chosen in the Mac's folder dialog. */
const mayWrite = (folder) => { const f = resolve(String(folder ?? "")); return (sourceFolders.has(f) || voPicked.has(f)) && existsSync(f) ? f : null; };

function probe(file) {
  return new Promise((done) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.on("close", () => done(Number(out.trim()) || 0));
  });
}

async function voList(src) {
  const folder = voFolder(src);
  const names = voiceFiles(folder).slice(0, 300);
  const files = await Promise.all(names.map(async (name) => ({ name, seconds: await probe(join(folder, name)) })));
  return { folder, inbox: folder === resolve(VO_INBOX), files };
}

/** Saves an uploaded file into To clean under a safe, unused name. */
async function voUpload(req, rawName) {
  const { name: stem, ext } = parse(basename(String(rawName ?? "")).replace(/[\u0000-\u001f/\\:]/g, "").replace(/^\.+/, ""));
  if (!stem || !KINDS.has(ext.toLowerCase())) throw new Error("Only audio or video files can be uploaded.");
  const size = Number(req.headers["content-length"] ?? 0);
  if (size > 4 * 1024 ** 3) throw new Error("That file is over 4 GB.");
  mkdirSync(VO_INBOX, { recursive: true });
  const short = stem.slice(0, 150);
  let to = join(VO_INBOX, `${short}${ext}`);
  for (let n = 2; existsSync(to); n++) to = join(VO_INBOX, `${short} ${n}${ext}`);
  try {
    await pipeline(req, createWriteStream(to, { flags: "wx" }));
  } catch (e) {
    rmSync(to, { force: true });
    throw e;
  }
  return basename(to);
}

/** Cleans the first 30 seconds of one file into orig.wav and voice.wav for listening. */
function voAudition(src, file) {
  const folder = voFolder(src);
  const name = basename(String(file ?? ""));
  if (!voiceFiles(folder).includes(name)) throw new Error("Pick a file from the list.");
  if (auditioning) throw new Error("An audition is already being made.");
  if (current && !current.done) throw new Error("Wait for the running job to finish.");
  auditioning = true;
  rmSync(AUDITION, { recursive: true, force: true });
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [job("voiceover.mjs"), "--src", folder, "--audition", name, "--out", AUDITION], { cwd: REPO, env: process.env });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    child.on("close", (code) => {
      auditioning = false;
      code === 0 ? done({ ok: true }) : failed(new Error(strip(out).trim().split("\n").slice(-3).join(" ") || "The audition failed."));
    });
  });
}

// --- Polish: song cleanup desk at /polish. The page does all the audio work in the browser; the server only
// serves it and saves the export where you choose (MP3 is made from the WAV with ffmpeg). ---

const POLISH_DIR = join(HERE, "polish");
const POLISH_FILES = new Set(["app.js", "dsp.js", "worker.js", "worklet.js"]);
const polishSaved = new Set(); // files Export wrote, so "Show in Finder" may reveal them
let polishLastSave = null;

const polishUploads = new Map(); // upload id → { file, parts, bytes, at }: an export on its way in, piece by piece

/** One piece of an export. The page sends the WAV in pieces of a few MB, in order: sent whole, anything over about
 *  128 MB crashed the browser tab (a 96 kHz song past 3:50). polishSave then picks the finished file up by its id. */
async function polishUpload(req, id, part) {
  if (!/^[a-f0-9]{32}$/.test(id ?? "")) throw new Error("Bad upload.");
  for (const [k, u] of polishUploads) if (Date.now() - u.at > 3600e3) { rmSync(u.file, { force: true }); polishUploads.delete(k); } // exports abandoned over an hour ago
  let u = polishUploads.get(id);
  if (!u && Number(part) === 0) polishUploads.set(id, (u = { file: join(tmpdir(), `polish-${id}.wav`), parts: 0, bytes: 0, at: Date.now() }));
  if (!u || Number(part) !== u.parts) throw new Error("That export was interrupted. Try again.");
  const len = Number(req.headers["content-length"] ?? 0);
  if (u.bytes + len > 2 * 1024 ** 3) throw new Error("That export is over 2 GB.");
  await pipeline(req, createWriteStream(u.file, { flags: u.parts ? "a" : "wx" }));
  u.parts++; u.bytes += len; u.at = Date.now();
  return { ok: true };
}

/** Export: asks where to save the WAV the page sent (in pieces: id; or whole, as the request body), then writes WAV or
 *  MP3 under a safe, unused name. */
async function polishSave(req, rawName, fmt, id, into) {
  if (fmt !== "wav" && fmt !== "mp3") throw new Error("Unknown format.");
  const stem = basename(String(rawName ?? "")).replace(/[\u0000-\u001f/\\:]/g, "").replace(/^\.+/, "").slice(0, 150) || "polished";
  const sent = id ? polishUploads.get(id) : null;
  if (id && !sent) throw new Error("That export was interrupted. Try again.");
  if (!id && Number(req.headers["content-length"] ?? 0) > 2 * 1024 ** 3) throw new Error("That export is over 2 GB.");
  const tmp = sent ? sent.file : join(tmpdir(), `polish-${randomBytes(6).toString("hex")}.wav`);
  try {
    if (sent) { polishUploads.delete(id); req.resume(); } else await pipeline(req, createWriteStream(tmp, { flags: "wx" }));
    const fd = openSync(tmp, "r"), hb = Buffer.alloc(12);
    readSync(fd, hb, 0, 12, 0); closeSync(fd);
    const head = hb.toString("latin1");
    if (!head.startsWith("RIFF") || head.slice(8, 12) !== "WAVE") throw new Error("That isn't a WAV file.");
    const folder = mayWrite(into) ?? await pickFolder("Save the polished song in…", polishLastSave && existsSync(polishLastSave) ? polishLastSave : null);
    if (!folder) return { folder: null };
    let to = join(folder, `${stem}.${fmt}`);
    for (let n = 2; existsSync(to); n++) to = join(folder, `${stem} ${n}.${fmt}`);
    if (fmt === "mp3") {
      await runQuiet("ffmpeg", ["-v", "error", "-n", "-i", tmp, "-codec:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "3", to]).catch((e) => { rmSync(to, { force: true }); throw new Error(`MP3 encoding failed: ${e.message.slice(0, 200)}`); });
    } else {
      try { renameSync(tmp, to); } catch { copyFileSync(tmp, to); }
    }
    polishSaved.add(to);
    polishLastSave = folder;
    return { folder, saved: basename(to), path: to };
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Vocal check. Demucs splits off the "voice" (~16 s a song on the GPU); polish/voice.py then measures it.
//  · Under −22 dB against the mix: nothing voice-like, an instrumental.
//  · Otherwise its tone decides, in any language: a lead instrument that Demucs mistook for a voice (sarangi, veena,
//    flute) is dark, pure tone that comes and goes; a singer or rapper is broken up by consonants and bright vowels and
//    is there most of the song. Score ≥ 48 = instrument.
//  · A saxophone scores like a voice but sits ~20 dB down, below any lead vocal (those were −3.7 to −12.3 dB), so under
//    −16 dB Whisper listens for words in the loudest minute.
// Why not the level alone: those instruments reach −10 dB while Amapiano vocals sit at −8 to −12. Why not words alone:
// Whisper hears 0–8 "words" in clear isiXhosa, Sesotho and isiZulu vocals, the same as on a sarangi.
// Measured 2026-12-01 through this endpoint on 70 songs: 27 of 27 vocal songs right (pop, rock, Spanish, 20 Piano
// Nation), 41 of 43 instrumentals (lounge, lofi, piano, meditation). The two misses, "Ascend" and "Alexandria Balcony",
// are bright lead instruments at −10 dB that score like a voice (27–29); nothing tried splits them from a softly sung
// isiZulu vocal without losing real vocals, so the page says a lead instrument can sound like a voice.
const MASTERING = process.env.SQ_MASTERING ?? join(homedir(), "Desktop/SQUARE MUSIC PROJECTS/SQUARE BUSINESS/agent-tools/mastering");
const WHISPER_MODEL = process.env.SQ_WHISPER_MODEL ?? join(homedir(), "Sites/models/ggml-large-v3-turbo.bin");
const VOCAL_NONE_DB = -22, VOCAL_QUIET_DB = -16, LEAD_SCORE = 48, CLOSE_CALL = 8; // see above; within CLOSE_CALL of the line the page says so
const NOT_WORDS = new Set("thank you thanks for watching please subscribe subtitles music bye the and to".split(" ")); // what Whisper says to silence
let polishVocalChild = null;

/** Runs a command, resolves with its output. track: remember it as the running vocal check (a newer song stops it). */
function runQuiet(cmd, args, track = false) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    if (track) polishVocalChild = child;
    let out = "", err = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err = (err + b).slice(-2000)));
    child.on("error", fail);
    child.on("close", (code, sig) => (code === 0 ? done(out) : fail(new Error(sig ? "Stopped." : err.trim().split("\n").pop() || `exit ${code}`))));
  });
}

/** How many words Whisper hears in 60 s of the voice track (from `start` seconds); null if Whisper isn't installed. */
async function heardWords(vocalsWav, start, dir) {
  if (!existsSync(WHISPER_MODEL)) return null;
  try {
    await runQuiet("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-t", "60", "-i", vocalsWav, "-ac", "1", "-ar", "16000", join(dir, "w.wav")], true);
    const text = await runQuiet("whisper-cli", ["-m", WHISPER_MODEL, "-f", join(dir, "w.wav"), "-l", "en", "-nt", "-np"], true);
    const tokens = (text.toLowerCase().match(/\p{L}{2,}/gu) ?? []).filter((w) => !NOT_WORDS.has(w));
    return { total: tokens.length, distinct: new Set(tokens).size };
  } catch (e) {
    if (e.message === "Stopped.") throw e;
    return null;
  }
}

/** The venvs live in SQUARE BUSINESS (Google Drive): a cold first start can take minutes while Drive fetches PyTorch.
 *  Opening /polish loads Demucs once in the background so the first vocal check is quick. */
let polishWarmed = false;
function polishWarm() {
  if (polishWarmed) return;
  polishWarmed = true;
  const py = join(MASTERING, ".venv-stems/bin/python");
  if (existsSync(py)) spawn(py, ["-c", "import torch, demucs.pretrained as p; p.get_model('htdemucs')"], { stdio: "ignore" }).on("error", () => {});
}

const polishExt = (rawName) => (extname(String(rawName ?? "")).toLowerCase().match(/^\.(wav|mp3|flac|m4a|aiff?|aac|ogg)$/) ?? [".audio"])[0];

/** A file the browser can't read itself (AIFF and Apple Lossless in Chrome): ffmpeg turns it into a WAV at its own
 *  rate, 32-bit float so nothing is rounded or clipped, and the page opens that instead. */
async function polishDecode(req, res, rawName) {
  if (Number(req.headers["content-length"] ?? 0) > 500 * 1024 ** 2) throw new Error("That song is over 500 MB.");
  const dir = join(tmpdir(), `polish-dec-${randomBytes(6).toString("hex")}`);
  mkdirSync(dir);
  try {
    const src = join(dir, `in${polishExt(rawName)}`), wav = join(dir, "out.wav");
    await pipeline(req, createWriteStream(src));
    await runQuiet("ffmpeg", ["-v", "error", "-y", "-i", src, "-map", "0:a:0", "-vn", "-c:a", "pcm_f32le", wav]).catch(() => { throw new Error("That isn't a sound file this Mac can read."); });
    res.writeHead(200, { "content-type": "audio/wav", "content-length": statSync(wav).size, "cache-control": "no-store" });
    await pipeline(createReadStream(wav), res);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function polishVocals(req, rawName) {
  const demucs = join(MASTERING, ".venv-stems/bin/demucs"), py = join(MASTERING, ".venv/bin/python");
  if (!existsSync(demucs) || !existsSync(py)) { req.resume(); return { available: false }; }
  if (Number(req.headers["content-length"] ?? 0) > 500 * 1024 ** 2) throw new Error("That song is over 500 MB.");
  try { polishVocalChild?.kill("SIGTERM"); } catch {} // a newer song replaces an unfinished check
  const ext = polishExt(rawName);
  const dir = join(tmpdir(), `polish-vox-${randomBytes(6).toString("hex")}`);
  mkdirSync(dir);
  try {
    await pipeline(req, createWriteStream(join(dir, `in${ext}`)));
    await runQuiet("ffmpeg", ["-v", "error", "-y", "-i", join(dir, `in${ext}`), "-ac", "2", "-ar", "44100", join(dir, "song.wav")], true);
    await runQuiet(demucs, ["-n", "htdemucs", "--two-stems", "vocals", "--float32", "--clip-mode", "none", "-d", "mps", "-o", join(dir, "stems"), join(dir, "song.wav")], true);
    const stems = join(dir, "stems/htdemucs/song");
    await runQuiet("ffmpeg", ["-v", "error", "-y", "-i", join(stems, "vocals.wav"), "-ac", "1", "-ar", "16000", join(dir, "v16.wav")], true);
    const m = JSON.parse(await runQuiet(py, [join(POLISH_DIR, "voice.py"), join(stems, "vocals.wav"), join(stems, "no_vocals.wav"), join(dir, "v16.wav")], true));
    const vocalDb = m.level;
    if (!Number.isFinite(vocalDb) || !Number.isFinite(m.score)) throw new Error("Couldn't measure the vocal.");
    // how: "level" nothing voice-like · "tone" a lead instrument · "voice" a voice · "words" far down in the mix, Whisper settled it
    let hasVocals, how, words = null;
    if (vocalDb < VOCAL_NONE_DB) { hasVocals = false; how = "level"; }
    else if (m.score >= LEAD_SCORE) { hasVocals = false; how = "tone"; }
    else if (vocalDb >= VOCAL_QUIET_DB) { hasVocals = true; how = "voice"; }
    else {
      words = await heardWords(join(stems, "vocals.wav"), m.start || 0, dir);
      hasVocals = !!words && (words.total >= 8 || words.distinct >= 5); how = "words";
    }
    return { available: true, vocalDb, hasVocals, how, words: words?.total ?? null, score: m.score, close: how !== "level" && Math.abs(m.score - LEAD_SCORE) < CLOSE_CALL };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- upscale images: Upload → To upscale, Upscale → Upscaled, Download → a folder you choose ---

const IMG_THUMBS = join(tmpdir(), "squaredrum-upscale-thumbs");
const imgSavedTo = new Set(); // folders Download saved into, so "Show in Finder" may open them
let imgLastSave = null;

/** Images waiting in a folder, with their sizes. */
function imgList(dir = IMG_INBOX) {
  mkdirSync(dir, { recursive: true });
  return { files: imageFiles(dir).slice(0, 300).map((name) => ({ name, bytes: statSync(join(dir, name)).size, ...(imageSize(join(dir, name)) ?? {}) })) };
}

/** A finished image in Upscaled, by name; anything else is refused. */
function imgResult(name) {
  const n = basename(String(name ?? ""));
  if (!imageFiles(IMG_OUT).includes(n)) throw new Error("That image isn't waiting to be downloaded any more.");
  return join(IMG_OUT, n);
}

/** A small JPEG of a finished image, made once, for the Download list. */
function imgThumb(name) {
  const file = imgResult(name);
  mkdirSync(IMG_THUMBS, { recursive: true });
  const thumb = join(IMG_THUMBS, `${statSync(file).mtimeMs}-${basename(file).replace(/[^\w.-]+/g, "_")}.jpg`);
  if (!existsSync(thumb)) spawnSync("sips", ["-s", "format", "jpeg", "-Z", "320", file, "--out", thumb]);
  if (!existsSync(thumb)) throw new Error("No preview for that image.");
  return thumb;
}

/**
 * Remove a waiting image: it moves into the Mac's Trash folder, never deleted outright (drag it back
 * out to undo). Straight into ~/.Trash rather than through Finder, which can stop to ask permission.
 */
function imgTrash(name) {
  const n = basename(String(name ?? ""));
  if (!imageFiles(IMG_INBOX).includes(n)) throw new Error("That image isn't waiting any more.");
  if (current && !current.done && current.name === "upscale") throw new Error("Wait for the upscale to finish first.");
  const { name: stem, ext } = parse(n);
  let to = join(homedir(), ".Trash", n);
  for (let k = 2; existsSync(to); k++) to = join(homedir(), ".Trash", `${stem} ${k}${ext}`);
  try {
    renameSync(join(IMG_INBOX, n), to);
  } catch {
    throw new Error("Couldn't move it to the Trash.");
  }
  return { ok: true };
}

/** Where each uploaded image came from (its name in To upscale, without extension → folder), kept beside the
 *  IMAGES folders so it survives an Admin restart. */
const IMG_SOURCES = join(dirname(IMG_INBOX), ".sources.json");
const imgSources = () => { try { return JSON.parse(readFileSync(IMG_SOURCES, "utf8")); } catch { return {}; } };
function imgRemember(stem, folder) {
  const all = imgSources();
  if (folder) all[stem] = folder; else delete all[stem];
  writeFileSync(IMG_SOURCES, JSON.stringify(all, null, 1));
}
/** The folder a finished image's original came from: "<name> (x4).png" belongs to "<name>". */
function imgSourceOf(result) {
  const stem = parse(result).name.replace(/ \((?:x\d|8K|enhanced)\)$/i, "");
  const f = imgSources()[stem];
  if (!f || !existsSync(f)) return null;
  sourceFolders.add(resolve(f));
  return resolve(f);
}

/** Download: each result goes into the folder its original came from, or into `into` when Change picked one;
 *  results whose original can't be found ask where to save (the Mac's folder window). */
async function imgSave(names, into) {
  const files = (Array.isArray(names) ? names : []).slice(0, 300).map(imgResult);
  if (!files.length) throw new Error("Nothing to download.");
  const chosen = into ? mayWrite(into) : null;
  if (into && !chosen) throw new Error("Choose the folder again.");
  let asked;
  const saved = [], folders = new Set();
  for (const from of files) {
    let folder = chosen ?? imgSourceOf(basename(from));
    if (!folder) {
      if (asked === undefined) asked = await pickFolder(`Save ${files.length > 1 ? "the upscaled images" : "the upscaled image"} in…`, imgLastSave && existsSync(imgLastSave) ? imgLastSave : null);
      if (!asked) continue;
      folder = asked;
    }
    folders.add(folder);
    if (resolve(dirname(from)) === resolve(folder)) { saved.push(basename(from)); continue; }
    const { name, ext } = parse(from);
    let to = join(folder, `${name}${ext}`);
    for (let n = 2; existsSync(to); n++) to = join(folder, `${name} ${n}${ext}`);
    try {
      renameSync(from, to);
    } catch {
      copyFileSync(from, to); // another disk: copy, then take it out of Upscaled
      rmSync(from);
    }
    saved.push(basename(to));
  }
  for (const f of folders) imgSavedTo.add(resolve(f));
  if (!folders.size) return { folder: null, saved: [] };
  const folder = [...folders].at(-1);
  imgLastSave = folder;
  return { folder, folders: [...folders], saved };
}

/** Saves an uploaded image into To upscale under a safe, unused name. */
async function imgUpload(req, rawName, size, mtime) {
  const { name: stem, ext } = parse(basename(String(rawName ?? "")).replace(/[\u0000-\u001f/\\:]/g, "").replace(/^\.+/, ""));
  if (!stem || !IMG_KINDS.has(ext.toLowerCase())) throw new Error("Only JPG, PNG, WebP, HEIC or TIFF images can be uploaded.");
  if (Number(req.headers["content-length"] ?? 0) > 500 * 1024 ** 2) throw new Error("That image is over 500 MB.");
  mkdirSync(IMG_INBOX, { recursive: true });
  const short = stem.slice(0, 150);
  let to = join(IMG_INBOX, `${short}${ext}`);
  for (let n = 2; existsSync(to); n++) to = join(IMG_INBOX, `${short} ${n}${ext}`);
  try {
    await pipeline(req, createWriteStream(to, { flags: "wx" }));
  } catch (e) {
    rmSync(to, { force: true });
    throw e;
  }
  imgRemember(parse(to).name, findSourceFolder(rawName, size, mtime)); // where it came from: the default place to save its result
  return basename(to);
}

// --- artist voices: Voicebox voices, and new voices from a recording or a ready-made voice ---
// Voicebox (the voice studio app) does the work; these only ask it things on this Mac.

let vbCaps = null; // what this Voicebox version can do, read once from its own API description
async function vbStatus() {
  if (!(await vbUp())) return { up: false };
  if (!vbCaps) {
    try {
      const spec = await vb("/openapi.json");
      const pattern = spec.components?.schemas?.GenerationRequest?.properties?.engine?.anyOf?.find((a) => a.pattern)?.pattern ?? "";
      vbCaps = { design: pattern.includes("qwen_voice_design") };
    } catch { vbCaps = { design: false }; }
  }
  const voices = (await vb("/profiles")).map((p) => ({
    id: p.id, name: p.name, artist: (p.description ?? "").match(TAG)?.[1] ?? null, owner: voiceOwner(p),
    type: p.voice_type ?? "cloned", engine: p.preset_engine ?? p.default_engine ?? null, preset: p.preset_voice_id ?? null,
    lang: p.language ?? "en", samples: p.sample_count ?? 0, made: p.generation_count ?? 0,
  })).sort((a, b) => (!!b.artist - !!a.artist) || a.name.localeCompare(b.name));
  return { up: true, ...vbCaps, voices };
}

let vbStarting = null;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const vbAppOpen = () => spawnSync("pgrep", ["-x", "voicebox"]).status === 0;
/**
 * Opens Voicebox in the background and waits (up to 2 minutes) for its engine to answer. If the
 * Voicebox window is open but its engine isn't answering (it happens), Voicebox is closed and opened again.
 */
function vbStart() {
  vbStarting ??= (async () => {
    if (await vbUp()) return { up: true };
    if (vbAppOpen()) {
      for (let i = 0; i < 5 && !(await vbUp()); i++) await pause(2000); // it may just be starting
      if (await vbUp()) return { up: true };
      spawnSync("pkill", ["-TERM", "-x", "voicebox"]);
      for (let i = 0; i < 40 && vbAppOpen(); i++) await pause(500);
      await pause(1500); // opening it while it is still closing does nothing
    }
    spawn("open", ["-g", "-a", "Voicebox"], { stdio: "ignore" });
    for (let i = 0; i < 60; i++) {
      if (await vbUp()) return { up: true };
      if (i % 5 === 4 && !vbAppOpen()) spawn("open", ["-g", "-a", "Voicebox"], { stdio: "ignore" }); // the open didn't take: try again
      await pause(2000);
    }
    throw new Error("Voicebox didn't start. Open it from Applications and check it says it's ready.");
  })().finally(() => (vbStarting = null));
  return vbStarting;
}

function ffmpeg(argv) {
  return new Promise((done, failed) => {
    const child = spawn("ffmpeg", argv);
    let err = "";
    child.stderr.on("data", (b) => (err += b));
    child.on("close", (code) => (code === 0 ? done() : failed(new Error(`Couldn't read that recording. ${err.trim().split("\n").pop() ?? ""}`))));
  });
}

const VB_TMP = join(tmpdir(), "squaredrum-voices");
/** Saves an uploaded recording as the artist's reference clip (up to 30 s, mono WAV), then writes down what is said in it. */
async function vbSample(req, url) {
  const artist = (await artistRow(need(url.searchParams.get("artist"), SLUG))).artist_name;
  const lang = VB_LANGS.includes(url.searchParams.get("lang")) ? url.searchParams.get("lang") : "en";
  const { name: stem, ext } = parse(basename(String(url.searchParams.get("name") ?? "")).replace(/[\u0000-\u001f/\\:]/g, "").replace(/^\.+/, ""));
  if (!stem || !KINDS.has(ext.toLowerCase())) throw new Error("Only audio or video files can be used.");
  if (Number(req.headers["content-length"] ?? 0) > 1024 ** 3) throw new Error("That file is over 1 GB.");
  mkdirSync(VB_TMP, { recursive: true });
  const tmp = join(VB_TMP, `${randomBytes(6).toString("hex")}${ext}`);
  try {
    await pipeline(req, createWriteStream(tmp));
    const total = await probe(tmp);
    if (total < 5) throw new Error("That recording is under 5 seconds. Use 10–30 seconds of clear speech.");
    const from = Math.max(0, Math.min(Number(url.searchParams.get("start")) || 0, total - 5));
    const seconds = Math.min(30, total - from);
    const dir = join(VOICES_ROOT, safe(artist), "Reference");
    mkdirSync(dir, { recursive: true });
    let to = join(dir, `${safe(stem, 100)}.wav`);
    for (let n = 2; existsSync(to); n++) to = join(dir, `${safe(stem, 100)} ${n}.wav`);
    await ffmpeg(["-v", "error", "-y", "-ss", String(from), "-t", String(seconds), "-i", tmp, "-vn", "-ac", "1", "-ar", "24000", to]);
    const text = await transcribe(to, lang);
    return { ref: relative(VOICES_ROOT, to), seconds: Math.round(seconds * 10) / 10, total: Math.round(total), from, text };
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** A file under Artist voices, from a path the page sent back; anything outside it is refused. */
function vbFile(rel) {
  const p = resolve(VOICES_ROOT, String(rel ?? ""));
  if (!p.startsWith(resolve(VOICES_ROOT) + sep) || extname(p).toLowerCase() !== ".wav" || !existsSync(p)) throw new Error("That clip isn't there any more.");
  return p;
}

const PRESET_ENGINES = ["kokoro", "qwen_custom_voice"];
async function vbPresets(engine) {
  if (!PRESET_ENGINES.includes(engine)) throw new Error("Unknown engine.");
  return (await vb(`/profiles/presets/${engine}`)).voices ?? [];
}

/** Makes a new Voicebox voice for an artist: from their reference clip, a ready-made voice, or a description. */
async function vbCreate({ artist: slug, kind, ref, text, lang, engine, voice, design }) {
  const artist = (await artistRow(need(slug, SLUG))).artist_name;
  const language = VB_LANGS.includes(lang) ? lang : "en";
  const taken = new Set((await vb("/profiles")).map((p) => p.name));
  const label = kind === "clone" ? "" : kind === "preset" ? ` · ${need(voice, /^[A-Za-z0-9_.-]{1,60}$/).replace(/_/g, " ")}` : " · described";
  let name = `${artist}${label}`;
  for (let n = 2; taken.has(name); n++) name = kind === "clone" ? `${artist} · recording ${n}` : `${artist}${label} ${n}`;
  const base = { name, language, description: `Squaredrum artist voice [squaredrum:${slug}]` };
  const make = (extra) => vb("/profiles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, ...extra }) });

  if (kind === "clone") {
    const file = vbFile(ref);
    const words = need(String(text ?? "").trim(), /^[\s\S]{3,3000}$/);
    const p = await make({ voice_type: "cloned" });
    try {
      const fd = new FormData();
      fd.append("file", new Blob([readFileSync(file)], { type: "audio/wav" }), basename(file));
      fd.append("reference_text", words);
      await vb(`/profiles/${p.id}/samples`, { method: "POST", body: fd, timeout: 120_000 });
    } catch (e) {
      await vb(`/profiles/${p.id}`, { method: "DELETE" }).catch(() => {}); // the empty voice we just made
      throw e;
    }
    return { id: p.id, name };
  }
  if (kind === "preset") {
    if (!PRESET_ENGINES.includes(engine)) throw new Error("Pick Kokoro or Qwen CustomVoice.");
    if (!(await vbPresets(engine)).some((v) => v.voice_id === voice)) throw new Error("Pick a voice from the list.");
    const p = await make({ voice_type: "preset", preset_engine: engine, preset_voice_id: voice });
    return { id: p.id, name };
  }
  if (kind === "design") {
    if (!vbCaps?.design) throw new Error("This version of Voicebox can't make a voice from a description yet. Update Voicebox.");
    const p = await make({ voice_type: "designed", design_prompt: need(String(design ?? "").trim(), /^[^\n]{10,500}$/) });
    return { id: p.id, name };
  }
  throw new Error("Choose how to make the voice.");
}

/** The latest clips saved for a voice (newest first). */
async function vbClips(pid) {
  const folder = voiceFolder(await vb(`/profiles/${need(pid, UUID)}`));
  if (!existsSync(folder)) return { folder: relative(VOICES_ROOT, folder), clips: [] };
  const names = readdirSync(folder).filter((n) => n.toLowerCase().endsWith(".wav") && !n.startsWith("."))
    .map((n) => ({ n, t: statSync(join(folder, n)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 20);
  const clips = await Promise.all(names.map(async ({ n, t }) => ({ name: n, path: relative(VOICES_ROOT, join(folder, n)), at: new Date(t).toISOString(), seconds: await probe(join(folder, n)) })));
  return { folder: relative(VOICES_ROOT, folder), clips };
}

// --- the one running job --------------------------------------------------------

let current = null; // { id, name, apply, lines: string[], done, ok, child }

const strip = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r(?!\n)/g, "\n");

async function start(name, form, apply) {
  if (current && !current.done) throw new Error("Another job is still running. Wait for it to finish.");
  const build = JOBS[name];
  if (!build) throw new Error("Unknown job.");
  const steps = await build(form ?? {}, !!apply);
  current = { id: randomBytes(6).toString("hex"), name, apply: !!apply, lines: [], done: false, ok: false, child: null };
  const run = current;
  (async () => {
    for (const [file, ...argv] of steps) {
      const ok = await new Promise((resolve) => {
        const child = file === "echo" ? null : spawn(process.execPath, [file, ...argv], { cwd: REPO, env: process.env });
        if (!child) {
          run.lines.push(...argv.join(" ").split("\n"));
          return resolve(true);
        }
        run.child = child;
        let partial = "";
        const take = (buf) => {
          const text = partial + strip(buf.toString());
          const parts = text.split("\n");
          partial = parts.pop();
          run.lines.push(...parts);
        };
        child.stdout.on("data", take);
        child.stderr.on("data", take);
        child.on("close", (code) => {
          if (partial) run.lines.push(partial);
          resolve(code === 0);
        });
      });
      if (!ok) {
        run.done = true;
        return;
      }
    }
    run.ok = true;
    run.done = true;
  })().finally(() => remember(run));
  return run.id;
}

// --- run history (kept on this Mac, for the Overview) ---------------------------

const HISTORY = join(HERE, ".history.json");
let history = [];
try { history = JSON.parse(readFileSync(HISTORY, "utf8")); } catch {}
function remember(run) {
  history.unshift({ name: run.name, apply: run.apply, ok: run.ok, at: new Date().toISOString(), lines: run.lines.length });
  history = history.slice(0, 300);
  try { writeFileSync(HISTORY, JSON.stringify(history)); } catch {}
}

// --- overview: read-only numbers for the home screen ------------------------------

const RELEASE_LOG = join(LABELS_ROOT, "..", "Friday releases log.tsv");

async function count(status) {
  const { count: n, error } = await db.from("songs").select("song_id", { count: "exact", head: true }).eq("release_status", status);
  if (error) throw new Error(error.message);
  return n ?? 0;
}

async function overview() {
  const [live, ready, archived, draft, artists, waiting] = await Promise.all([
    count("released_radio"), count("ready"), count("archived"), count("draft"),
    db.from("artists").select("artist_name, status"),
    db.from("songs").select("album_title, artists!songs_primary_artist_id_fkey(artist_name)").eq("release_status", "ready").limit(5000),
  ]);
  if (artists.error) throw new Error(artists.error.message);
  if (waiting.error) throw new Error(waiting.error.message);
  const albums = new Map();
  for (const s of waiting.data) {
    const key = `${s.album_title ?? "Singles"}\u0000${s.artists?.artist_name ?? ""}`;
    albums.set(key, (albums.get(key) ?? 0) + 1);
  }
  // Songs released per day, from the release log (date, song, artist, album, title).
  const days = {};
  const recent = [];
  if (existsSync(RELEASE_LOG)) {
    const rows = readFileSync(RELEASE_LOG, "utf8").trim().split("\n").slice(1).map((l) => l.split("\t"));
    for (const [date, , artist, album] of rows) if (/^\d{4}-\d{2}-\d{2}$/.test(date)) days[date] = (days[date] ?? 0) + 1;
    const seen = new Set();
    for (const [date, , artist, album] of rows.reverse()) {
      const key = `${album}\u0000${artist}`;
      if (!album || seen.has(key)) continue;
      seen.add(key);
      recent.push({ date, artist, album, songs: rows.filter((r) => r[3] === album && r[2] === artist).length });
      if (recent.length === 8) break;
    }
  }
  return {
    songs: { live, ready, archived, draft },
    artists: { onAir: artists.data.filter((a) => a.status === "active").length, held: artists.data.filter((a) => a.status === "paused").map((a) => a.artist_name).sort() },
    waiting: [...albums].map(([k, n]) => ({ album: k.split("\u0000")[0], artist: k.split("\u0000")[1], songs: n })).sort((a, b) => b.songs - a.songs),
    days,
    recent,
    history: history.slice(0, 120),
    running: current && !current.done ? { name: current.name, apply: current.apply } : null,
  };
}

// --- social: PostFast, read only ---------------------------------------------------
// Only GET requests to PostFast: accounts, posts, and published-post metrics. Nothing here can create,
// change or delete a post. The key (POSTFAST_API_KEY in .env.local) belongs to one PostFast workspace.

const PF = "https://api.postfa.st";
let socialCache = null; // { at, data } — PostFast is asked at most every 5 minutes

async function pf(path) {
  const r = await fetch(PF + path, { headers: { "pf-api-key": process.env.POSTFAST_API_KEY } });
  if (!r.ok) throw new Error(`PostFast said ${r.status}${r.status === 401 || r.status === 403 ? " (check POSTFAST_API_KEY)" : ""}`);
  return r.json();
}

async function social(fresh) {
  if (!process.env.POSTFAST_API_KEY) return { configured: false };
  if (!fresh && socialCache && Date.now() - socialCache.at < 5 * 60_000) return socialCache.data;
  const now = Date.now();
  const iso = (t) => new Date(t).toISOString();
  const accounts = await pf("/social-media/my-social-accounts");
  // Upcoming (scheduled, drafts) for 35 days, and anything that failed in the last 14.
  const posts = [];
  for (const [statuses, from, to] of [["SCHEDULED,DRAFT", now, now + 35 * 864e5], ["FAILED", now - 14 * 864e5, now + 35 * 864e5]]) {
    for (let page = 0; page < 12; page++) {
      const res = await pf(`/social-posts?statuses=${statuses}&from=${iso(from)}&to=${iso(to)}&limit=50&page=${page}`);
      posts.push(...(res.data ?? []));
      if (!res.pageInfo?.hasNextPage) break;
    }
  }
  const metrics = (await pf(`/social-posts/analytics?startDate=${iso(now - 14 * 864e5)}&endDate=${iso(now)}`)).data ?? [];
  const num = (v) => (v == null ? 0 : Number(v) || 0);
  const firstLine = (t) => String(t ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 140) ?? "";
  const list = accounts.map((a) => {
    const mine = posts.filter((p) => p.socialMediaId === a.id);
    // Rejected in PostFast's approval step: they stay in the queue but don't publish, so they don't count.
    const rejected = mine.filter((p) => p.status !== "FAILED" && p.approvalStatus === "REJECTED").length;
    const upcoming = mine.filter((p) => p.status !== "FAILED" && p.approvalStatus !== "REJECTED").sort((x, y) => new Date(x.scheduledAt) - new Date(y.scheduledAt));
    const published = metrics.filter((m) => m.socialMediaId === a.id);
    const best = published.reduce((b, m) => (num(m.latestMetric?.reach) > num(b?.latestMetric?.reach) ? m : b), null);
    return {
      id: a.id, platform: a.platform, handle: a.platformUsername ?? a.displayName ?? "", name: a.displayName ?? "",
      connected: a.connectionStatus === "CONNECTED", disabledReason: a.disabledReason ?? null,
      followers: a.followerCount == null ? null : Number(a.followerCount),
      scheduled: upcoming.filter((p) => p.status === "SCHEDULED").length,
      drafts: upcoming.filter((p) => p.status === "DRAFT").length,
      rejected,
      next: upcoming.find((p) => p.status === "SCHEDULED")?.scheduledAt ?? null,
      days: upcoming.filter((p) => p.status === "SCHEDULED").map((p) => p.scheduledAt),
      // Two scheduled posts on one account in the same minute (e.g. a feed post and a Reel of the same thing).
      doubles: Object.values(upcoming.filter((p) => p.status === "SCHEDULED").reduce((g, p) => ((g[p.scheduledAt] ??= []).push(p), g), {}))
        .filter((g) => g.filter((p) => p.controls?.instagramPublishType !== "STORY").length > 1)
        .map((g) => ({ at: g[0].scheduledAt, types: g.map((p) => p.controls?.instagramPublishType ?? p.platform), text: firstLine(g[0].content) })),
      failed: mine.filter((p) => p.status === "FAILED").map((p) => ({ at: p.scheduledAt, error: p.lastError?.message ?? "Failed", text: firstLine(p.content) })),
      posted14: published.length,
      reach14: published.reduce((t, m) => t + num(m.latestMetric?.reach), 0),
      likes14: published.reduce((t, m) => t + num(m.latestMetric?.likes), 0),
      best: best ? { text: firstLine(best.content), reach: num(best.latestMetric?.reach), at: best.publishedAt } : null,
    };
  }).sort((x, y) => x.handle.localeCompare(y.handle));
  const handle = new Map(list.map((a) => [a.id, a.handle]));
  const next = posts.filter((p) => p.status === "SCHEDULED" && p.approvalStatus !== "REJECTED").sort((x, y) => new Date(x.scheduledAt) - new Date(y.scheduledAt)).slice(0, 14)
    .map((p) => ({ at: p.scheduledAt, handle: handle.get(p.socialMediaId) ?? "?", platform: p.platform, type: p.controls?.instagramPublishType ?? null, text: firstLine(p.content) }));
  const data = { configured: true, at: new Date().toISOString(), accounts: list, next };
  socialCache = { at: Date.now(), data };
  return data;
}

// --- lists for the page ---------------------------------------------------------

async function meta() {
  const [labels, artists] = await Promise.all([
    db.from("imprints").select("slug, imprint_name").order("imprint_name"),
    db.from("artists").select("slug, artist_name, instagram, status").order("artist_name"),
  ]);
  if (labels.error) throw new Error(labels.error.message);
  if (artists.error) throw new Error(artists.error.message);
  return {
    labels: labels.data.map((l) => ({ slug: l.slug, name: l.imprint_name.replace(/\s+-\s+.*$/, "") })),
    artists: artists.data.map((a) => ({ slug: a.slug, name: a.artist_name, instagram: a.instagram, held: a.status === "paused" })),
  };
}

async function findSongs(q) {
  const term = q.trim().replace(/[%,()]/g, " ").slice(0, 60);
  if (term.length < 2) return [];
  const { data, error } = await db
    .from("songs")
    .select("song_id, song_code, title, album_title, release_status, artists!songs_primary_artist_id_fkey(artist_name)")
    .or(`title.ilike.%${term}%,song_code.ilike.%${term}%`)
    .order("title")
    .limit(40);
  if (error) throw new Error(error.message);
  return data.map((s) => ({ id: s.song_id, code: s.song_code, title: s.title, album: s.album_title, artist: s.artists?.artist_name ?? null, status: s.release_status }));
}

// --- http -------------------------------------------------------------------------

const PAGE = readFileSync(join(HERE, "page.html"), "utf8");
convert.cleanStart();

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-frame-options": "DENY" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

async function body(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20_000) throw new Error("Too large.");
  }
  return JSON.parse(raw || "{}");
}

createServer(async (req, res) => {
  try {
    // Only this Mac's own browser, by name, so a web page can't reach us through DNS tricks.
    if (req.headers.host !== `localhost:${PORT}` && req.headers.host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: "Forbidden" });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, PAGE.replace("__TOKEN__", TOKEN), "text/html; charset=utf-8");
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (req.method === "GET" && url.pathname === "/polish") polishWarm();
    if (req.method === "GET" && url.pathname === "/polish") return send(res, 200, readFileSync(join(POLISH_DIR, "index.html"), "utf8").replace("__TOKEN__", TOKEN), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname.startsWith("/polish/") && POLISH_FILES.has(url.pathname.slice(8))) {
      return send(res, 200, readFileSync(join(POLISH_DIR, url.pathname.slice(8)), "utf8"), "text/javascript; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/convert") return send(res, 200, readFileSync(join(HERE, "convert", "index.html"), "utf8").replace("__TOKEN__", TOKEN), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/convert/app.js") return send(res, 200, readFileSync(join(HERE, "convert", "app.js"), "utf8"), "text/javascript; charset=utf-8");
    if (req.headers["x-admin-token"] !== TOKEN) return send(res, 403, { error: "Reload the page." });
    if (req.method === "POST" && url.pathname === "/api/convert/upload") { const q = url.searchParams; return send(res, 200, await convert.upload(req, q.get("id"), q.get("part"), q.get("name"), q.get("last"))); }
    if (req.method === "POST" && url.pathname === "/api/convert/forget") return send(res, 200, convert.forget((await body(req)).id));
    if (req.method === "POST" && url.pathname === "/api/convert/folder") return send(res, 200, await convert.chooseFolder(pickFolder, (await body(req)).start));
    if (req.method === "GET" && url.pathname === "/api/convert/folder") return send(res, 200, convert.lastChosen());
    if (req.method === "POST" && url.pathname === "/api/convert/start") { const b = await body(req); if (mayWrite(b.folder)) convert.allow(b.folder); return send(res, 200, convert.start(b)); }
    // the folder an uploaded file came from (the default place to save), and the Mac's folder dialog to change it
    if (req.method === "GET" && url.pathname === "/api/where") { const q = url.searchParams; return send(res, 200, { folder: findSourceFolder(q.get("name"), q.get("size"), q.get("mtime")) }); }
    if (req.method === "POST" && url.pathname === "/api/pick-save") { const b = await body(req); return send(res, 200, { folder: await pickFolder(String(b.prompt || "Save in…").slice(0, 120), b.start && existsSync(String(b.start)) ? String(b.start) : null) }); }
    if (req.method === "GET" && url.pathname === "/api/convert/status") return send(res, 200, convert.status(url.searchParams.get("job")));
    if (req.method === "POST" && url.pathname === "/api/convert/stop") return send(res, 200, convert.stop((await body(req)).job));
    if (req.method === "POST" && url.pathname === "/api/convert/reveal") return send(res, 200, convert.reveal((await body(req)).path));
    if (req.method === "POST" && url.pathname === "/api/polish/upload") return send(res, 200, await polishUpload(req, url.searchParams.get("id"), url.searchParams.get("part")));
    if (req.method === "POST" && url.pathname === "/api/polish/save") return send(res, 200, await polishSave(req, url.searchParams.get("name"), url.searchParams.get("fmt"), url.searchParams.get("id"), url.searchParams.get("into")));
    if (req.method === "POST" && url.pathname === "/api/polish/vocals") return send(res, 200, await polishVocals(req, url.searchParams.get("name")));
    if (req.method === "POST" && url.pathname === "/api/polish/decode") return void (await polishDecode(req, res, url.searchParams.get("name")));
    if (req.method === "POST" && url.pathname === "/api/polish/reveal") {
      const p = String((await body(req)).path ?? "");
      if (!polishSaved.has(p) || !existsSync(p)) return send(res, 404, { error: "That file isn't there any more." });
      spawn("open", ["-R", p]);
      return send(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/meta") return send(res, 200, await meta());
    if (req.method === "GET" && url.pathname === "/api/overview") return send(res, 200, await overview());
    if (req.method === "GET" && url.pathname === "/api/social") return send(res, 200, await social(url.searchParams.has("fresh")));
    if (req.method === "GET" && url.pathname === "/api/songs") return send(res, 200, await findSongs(url.searchParams.get("q") ?? ""));
    if (req.method === "GET" && url.pathname === "/api/job") {
      if (!current) return send(res, 200, null);
      const from = Number(url.searchParams.get("from") ?? 0);
      const { id, name, apply, done, ok, lines } = current;
      return send(res, 200, { id, name, apply, done, ok, total: lines.length, lines: lines.slice(from) });
    }
    if (req.method === "POST" && url.pathname === "/api/run") {
      const { name, form, apply } = await body(req);
      return send(res, 200, { id: await start(name, form, apply) });
    }
    if (req.method === "POST" && url.pathname === "/api/vo/upload") return send(res, 200, { name: await voUpload(req, url.searchParams.get("name")) });
    if (req.method === "POST" && url.pathname === "/api/vo/pick") return send(res, 200, { folder: await pickFolder() });
    if (req.method === "POST" && url.pathname === "/api/vo/pick-save") {
      const { src, last } = await body(req);
      const from = last && voPicked.has(resolve(last)) && existsSync(last) ? resolve(last) : voFolder(src);
      return send(res, 200, { folder: await pickFolder("Save the clean voiceovers in…", from) });
    }
    if (req.method === "GET" && url.pathname === "/api/vo/files") return send(res, 200, await voList(url.searchParams.get("src")));
    if (req.method === "POST" && url.pathname === "/api/vo/open") {
      spawn("open", [voFolder((await body(req)).src)], { stdio: "ignore" });
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/img/open") {
      const { folder } = await body(req);
      const to = folder && imgSavedTo.has(resolve(folder)) ? resolve(folder) : IMG_INBOX;
      mkdirSync(to, { recursive: true });
      spawn("open", [to], { stdio: "ignore" });
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/img/files") return send(res, 200, imgList());
    if (req.method === "GET" && url.pathname === "/api/img/results") { const r = imgList(IMG_OUT); for (const f of r.files) f.from = imgSourceOf(f.name); return send(res, 200, r); }
    if (req.method === "GET" && url.pathname === "/api/img/thumb") {
      const thumb = imgThumb(url.searchParams.get("name"));
      res.writeHead(200, { "content-type": "image/jpeg", "content-length": statSync(thumb).size, "cache-control": "no-store" });
      return void (await pipeline(createReadStream(thumb), res));
    }
    if (req.method === "POST" && url.pathname === "/api/img/upload") { const q = url.searchParams; return send(res, 200, { name: await imgUpload(req, q.get("name"), q.get("size"), q.get("mtime")) }); }
    if (req.method === "POST" && url.pathname === "/api/img/save") { const b = await body(req); return send(res, 200, await imgSave(b.names, b.into)); }
    if (req.method === "POST" && url.pathname === "/api/img/remove") return send(res, 200, imgTrash((await body(req)).name));
    if (req.method === "POST" && url.pathname === "/api/vo/audition") {
      const { src, file } = await body(req);
      return send(res, 200, await voAudition(src, file));
    }
    if (req.method === "GET" && url.pathname === "/api/vo/clip") {
      const k = url.searchParams.get("k");
      const file = join(AUDITION, k === "voice" ? "voice.wav" : "orig.wav");
      if (!existsSync(file)) return send(res, 404, { error: "No audition yet." });
      res.writeHead(200, { "content-type": "audio/wav", "content-length": statSync(file).size, "cache-control": "no-store" });
      return void (await pipeline(createReadStream(file), res));
    }
    if (req.method === "GET" && url.pathname === "/api/vb/status") return send(res, 200, await vbStatus());
    if (req.method === "POST" && url.pathname === "/api/vb/start") return send(res, 200, await vbStart());
    if (req.method === "GET" && url.pathname === "/api/vb/presets") return send(res, 200, await vbPresets(url.searchParams.get("engine")));
    if (req.method === "POST" && url.pathname === "/api/vb/sample") return send(res, 200, await vbSample(req, url));
    if (req.method === "POST" && url.pathname === "/api/vb/create") return send(res, 200, await vbCreate(await body(req)));
    if (req.method === "GET" && url.pathname === "/api/vb/clips") return send(res, 200, await vbClips(url.searchParams.get("profile")));
    if (req.method === "GET" && url.pathname === "/api/vb/clip") {
      const file = vbFile(url.searchParams.get("p"));
      res.writeHead(200, { "content-type": "audio/wav", "content-length": statSync(file).size, "cache-control": "no-store" });
      return void (await pipeline(createReadStream(file), res));
    }
    if (req.method === "POST" && url.pathname === "/api/vb/show") {
      const { profile, ref } = await body(req);
      const folder = ref ? dirname(vbFile(ref)) : voiceFolder(await vb(`/profiles/${need(profile, UUID)}`));
      mkdirSync(folder, { recursive: true });
      spawn("open", [folder], { stdio: "ignore" });
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/stop") {
      if (current?.child && !current.done) current.child.kill("SIGINT");
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/quit") {
      send(res, 200, { ok: true });
      if (current?.child && !current.done) current.child.kill("SIGINT");
      setTimeout(() => process.exit(0), 200);
      return;
    }
    send(res, 404, { error: "Not found" });
  } catch (e) {
    if (res.headersSent) return void res.destroy(); // it broke mid-download: a second reply would crash the server
    send(res, 400, { error: e.message });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Squaredrum Admin on http://localhost:${PORT}`));
