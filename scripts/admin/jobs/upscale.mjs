// Upscales images: makes them 2× or 4× bigger, or cleans them up at the same size, with
// Kandinsky ImageSR 2.0 running on this Mac's GPU. It redraws detail, so check faces
// against the original (lower creativity keeps them truer).
//
//   Folder:     SQUARE BUSINESS/IMAGES/To upscale
//   Results:    IMAGES/Upscaled as "<name> (x4).png" (or "(x2)", "(enhanced)")
//   Originals:  move to IMAGES/Originals afterwards, so nothing is done twice
//
//   node scripts/admin/jobs/upscale.mjs [--factor 1|2|4] [--creativity 0-8] [--apply]
//
// Without --apply it only lists the images, the sizes they'll come out at and a time estimate.
// Needs ~/Sites/kandinsky-image-sr (with mac-mps.patch applied) and its .venv.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LABELS_ROOT } from "../../catalog/scan.mjs";

export const IMG_ROOT = join(LABELS_ROOT, "..", "IMAGES");
export const IMG_INBOX = join(IMG_ROOT, "To upscale");
const OUT = join(IMG_ROOT, "Upscaled");
const DONE = join(IMG_ROOT, "Originals");
const KINDS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".tif", ".tiff", ".bmp"]);
const SR = join(homedir(), "Sites/kandinsky-image-sr");
const PY = join(SR, ".venv/bin/python");
const WORKER = join(dirname(fileURLToPath(import.meta.url)), "upscale_worker.py");
const MAX_SIDE = 8192; // longest side of a result; past this a single image takes a very long time
const SECONDS_PER_TILE = 20; // M1 Max, measured 2026-11-29 (1024 px tiles, 25% overlap)

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
function opt(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
/** Width and height from macOS's sips, or null if it isn't a readable image. */
function size(file) {
  const r = spawnSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" });
  const w = Number(/pixelWidth: (\d+)/.exec(r.stdout)?.[1]);
  const h = Number(/pixelHeight: (\d+)/.exec(r.stdout)?.[1]);
  return w && h ? { w, h } : null;
}
const tiles = (n) => Math.max(1, Math.ceil((n - 1024) / 768) + 1);
const clock = (s) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
function freeMove(from, dir) {
  const { name, ext } = parse(from);
  let to = join(dir, `${name}${ext}`);
  for (let n = 2; existsSync(to); n++) to = join(dir, `${name} ${n}${ext}`);
  renameSync(from, to);
}

async function main() {
  const APPLY = process.argv.includes("--apply");
  const factor = Number(opt("factor", "4"));
  const creativity = Number(opt("creativity", "4"));
  if (![1, 2, 4].includes(factor)) fail("Size must be 1, 2 or 4.");
  if (!(creativity >= 0 && creativity <= 8 && Number.isInteger(creativity))) fail("Creativity must be 0 to 8.");
  if (!existsSync(PY)) fail(`The upscaler isn't installed (${SR}).`);

  mkdirSync(IMG_INBOX, { recursive: true });
  const names = readdirSync(IMG_INBOX)
    .filter((n) => !n.startsWith(".") && KINDS.has(extname(n).toLowerCase()) && statSync(join(IMG_INBOX, n)).isFile())
    .sort((a, b) => a.localeCompare(b));
  if (!names.length) return console.log("No images in IMAGES/To upscale yet. Put JPG, PNG, WebP or HEIC files there and preview again.");

  const what = factor === 1 ? "cleaned up at the same size" : `made ${factor}× bigger`;
  console.log(`${names.length} image${names.length > 1 ? "s" : ""} to be ${what}, creativity ${creativity}:\n`);
  const ok = [];
  let total = 0;
  for (const n of names) {
    const s = size(join(IMG_INBOX, n));
    if (!s) {
      console.log(`  ✗ ${n}: can't be read as an image, skipped`);
      continue;
    }
    const W = s.w * factor, H = s.h * factor;
    if (Math.max(W, H) > MAX_SIDE) {
      console.log(`  ✗ ${n}: ${s.w}×${s.h} would come out ${W}×${H}, over ${MAX_SIDE} px. Pick a smaller size or a smaller image. Skipped`);
      continue;
    }
    const t = tiles(W) * tiles(H) * SECONDS_PER_TILE;
    total += t;
    ok.push(join(IMG_INBOX, n));
    console.log(`  ${n}: ${s.w}×${s.h} → ${W}×${H}  (about ${clock(t)})`);
  }
  if (!ok.length) return console.log("\nNothing to do.");
  console.log(`\nAbout ${clock(total + 20)} in all. Results go to IMAGES/Upscaled; originals then move to IMAGES/Originals.`);
  if (creativity > 2) console.log("Faces: it redraws detail. For artist photos use creativity 0–2 and compare with the original.");
  if (!APPLY) return;

  console.log("");
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DONE, { recursive: true });
  const env = { ...process.env, PYTHONUNBUFFERED: "1" };
  const child = spawn(PY, [WORKER, "--factor", String(factor), "--creativity", String(creativity), "--out", OUT, ...ok], { env });
  let done = 0, buf = "";
  const onLine = (line) => {
    if (line.startsWith("DONE ")) {
      const src = line.slice(5).split("\t")[0];
      if (existsSync(src)) freeMove(src, DONE);
      done++;
    } else if (line.trim() && !/Redirects are currently not supported|UserWarning|return torch\.|Attention backends are|Loading pipeline components/.test(line)) console.log(line);
  };
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (b) => {
      buf += b;
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop();
      lines.forEach(onLine);
    });
  const stop = () => child.kill("SIGINT");
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const code = await new Promise((r) => child.on("close", r));
  if (buf) onLine(buf);
  console.log(`\n${done} of ${ok.length} done. Upscaled images are in IMAGES/Upscaled.`);
  if (code !== 0) fail("The upscaler stopped early (see the lines above).");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) await main();
