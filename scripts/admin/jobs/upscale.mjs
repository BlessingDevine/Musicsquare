// Upscales images: 2× or 4× bigger, to 8K, or cleaned up at the same size, with
// Kandinsky ImageSR 2.0 running on this Mac's GPU. It redraws detail, so check faces
// against the original (lower creativity keeps them truer).
//
//   Folder:     SQUARE BUSINESS/IMAGES/To upscale   (uploads from Admin land here)
//   Results:    IMAGES/Upscaled, or any folder (--dest), as "<name> (x4).png", "(x2)", "(8K)" or "(enhanced)"
//   Originals:  move to IMAGES/Originals afterwards, so nothing is done twice
//
//   node scripts/admin/jobs/upscale.mjs [--size 1|2|4|8k] [--creativity 0-8] [--dest <folder>] [--apply]
//
// 8K makes the longest side 8192 px: pictures under 4096 px are fitted to 2048 and made 4× bigger,
// bigger ones are fitted to 4096 and made 2× bigger. Without --apply it only lists the images,
// the sizes they'll come out at and a time estimate.
// Needs ~/Sites/kandinsky-image-sr (with mac-mps.patch applied) and its .venv.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LABELS_ROOT } from "../../catalog/scan.mjs";

// SQ_IMAGES_ROOT points a test copy of Admin (ADMIN_PORT=4748) at another folder, so tests never touch yours.
export const IMG_ROOT = process.env.SQ_IMAGES_ROOT ? resolve(process.env.SQ_IMAGES_ROOT) : join(LABELS_ROOT, "..", "IMAGES");
export const IMG_INBOX = join(IMG_ROOT, "To upscale");
export const IMG_OUT = join(IMG_ROOT, "Upscaled");
export const IMG_KINDS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".tif", ".tiff", ".bmp"]);
const DONE = join(IMG_ROOT, "Originals");
const SR = join(homedir(), "Sites/kandinsky-image-sr");
const PY = join(SR, ".venv/bin/python");
const WORKER = join(dirname(fileURLToPath(import.meta.url)), "upscale_worker.py");
const K8 = 8192; // "8K": longest side of the result
const SECONDS_PER_TILE = 18; // M1 Max, measured 2026-11-29: 2 tiles 38 s; 8K = 66 tiles 1101 s (1024 px tiles, 25% overlap)

/** Image files directly in a folder. */
export function imageFiles(dir) {
  return readdirSync(dir)
    .filter((n) => !n.startsWith(".") && IMG_KINDS.has(extname(n).toLowerCase()) && statSync(join(dir, n)).isFile())
    .sort((a, b) => a.localeCompare(b));
}
/** Width and height from macOS's sips, or null if it isn't a readable image. */
export function imageSize(file) {
  const r = spawnSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" });
  const w = Number(/pixelWidth: (\d+)/.exec(r.stdout)?.[1]);
  const h = Number(/pixelHeight: (\d+)/.exec(r.stdout)?.[1]);
  return w && h ? { w, h } : null;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
function opt(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const tiles = (n) => Math.max(1, Math.ceil((n - 1024) / 768) + 1);
const clock = (s) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hours`);
const fit = (s, long) => (s.w >= s.h ? { w: long, h: Math.round((s.h * long) / s.w) } : { w: Math.round((s.w * long) / s.h), h: long });
function freeMove(from, dir) {
  const { name, ext } = parse(from);
  let to = join(dir, `${name}${ext}`);
  for (let n = 2; existsSync(to); n++) to = join(dir, `${name} ${n}${ext}`);
  renameSync(from, to);
}

/** How one image will be made: the factor, the size it is fitted to first (8K only), and the result size. */
function plan(s, size) {
  if (size !== "8k") {
    const f = Number(size);
    return { factor: f, prep: null, out: { w: s.w * f, h: s.h * f }, tag: f === 1 ? "enhanced" : `x${f}` };
  }
  const long = Math.max(s.w, s.h) >= K8 / 2 ? K8 / 2 : K8 / 4;
  const prep = fit(s, long);
  const factor = K8 / long;
  return { factor, prep, out: { w: prep.w * factor, h: prep.h * factor }, tag: "8K" };
}

async function main() {
  const APPLY = process.argv.includes("--apply");
  const size = String(opt("size", "4")).toLowerCase();
  const creativity = Number(opt("creativity", "4"));
  const dest = resolve(opt("dest", IMG_OUT));
  if (!["1", "2", "4", "8k"].includes(size)) fail("Size must be 1, 2, 4 or 8k.");
  if (!(creativity >= 0 && creativity <= 8 && Number.isInteger(creativity))) fail("Creativity must be 0 to 8.");
  if (!existsSync(PY)) fail(`The upscaler isn't installed (${SR}).`);

  mkdirSync(IMG_INBOX, { recursive: true });
  const names = imageFiles(IMG_INBOX);
  if (!names.length) return console.log("No images in IMAGES/To upscale yet. Upload some (or put JPG, PNG, WebP or HEIC files there) and preview again.");

  const what = size === "8k" ? "made 8K (8192 px on the longest side)" : size === "1" ? "cleaned up at the same size" : `made ${size}× bigger`;
  console.log(`${names.length} image${names.length > 1 ? "s" : ""} to be ${what}, creativity ${creativity}:\n`);
  const items = [];
  let total = 0;
  for (const n of names) {
    const src = join(IMG_INBOX, n);
    const s = imageSize(src);
    if (!s) {
      console.log(`  ✗ ${n}: can't be read as an image, skipped`);
      continue;
    }
    const p = plan(s, size);
    if (Math.max(p.out.w, p.out.h) > K8) {
      console.log(`  ✗ ${n}: ${s.w}×${s.h} would come out ${p.out.w}×${p.out.h}, past 8K. Choose 8K or a smaller size. Skipped`);
      continue;
    }
    const t = tiles(p.out.w) * tiles(p.out.h) * SECONDS_PER_TILE;
    total += t;
    items.push({ n, src, p, tiles: tiles(p.out.w) * tiles(p.out.h) });
    console.log(`  ${n}: ${s.w}×${s.h} → ${p.out.w}×${p.out.h}  (about ${clock(t)})`);
    const stretch = Math.max(p.out.w / s.w, p.out.h / s.h);
    if (stretch > 8) console.log(`    ⚠ That's ${Math.round(stretch)}× bigger: most of the detail will be made up. Check it closely, or use a bigger original.`);
  }
  if (!items.length) return console.log("\nNothing to do.");
  console.log(`\nAbout ${clock(total + 20)} in all. Results go to ${dest === IMG_OUT ? "IMAGES/Upscaled" : dest}; originals then move to IMAGES/Originals.`);
  if (creativity > 2) console.log("Faces: it redraws detail. For artist photos use creativity 0–2 and compare with the original.");
  if (!APPLY) return;

  console.log("");
  if (!existsSync(dirname(dest))) fail(`Can't save to ${dest}: that place is gone. Choose the folder again.`);
  mkdirSync(dest, { recursive: true });
  mkdirSync(DONE, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "squaredrum-upscale-"));
  const args = [WORKER, "--creativity", String(creativity), "--out", dest];
  for (const [i, it] of items.entries()) {
    let input = it.src;
    if (it.p.prep) {
      // 8K: fit the picture to 2048 or 4096 first (sips keeps the proportions), as PNG so nothing is lost.
      input = join(tmp, `${i + 1}.png`);
      const r = spawnSync("sips", ["-s", "format", "png", "-z", String(it.p.prep.h), String(it.p.prep.w), it.src, "--out", input], { encoding: "utf8" });
      if (r.status !== 0 || !existsSync(input)) fail(`Couldn't prepare ${it.n} for 8K.`);
    }
    args.push("--item", input, String(it.p.factor), `${parse(it.n).name} (${it.p.tag}).png`);
  }
  const child = spawn(PY, args, { env: { ...process.env, PYTHONUNBUFFERED: "1" } });
  let done = 0, buf = "";
  // Progress: "PROGRESS <0-100>\t<words>" lines, which Admin turns into a bar (and keeps out of the log).
  const allTiles = items.reduce((n, it) => n + it.tiles, 0);
  let tilesDone = 0, tileInImage = 0, started = 0;
  const progress = (words) => console.log(`PROGRESS ${Math.min(99, Math.floor((100 * tilesDone) / allTiles))}\t${words}`);
  const where = () => {
    const it = items[done];
    if (!it) return "Finishing…";
    const per = tilesDone ? (Date.now() - started) / 1000 / tilesDone : SECONDS_PER_TILE;
    const left = Math.max(0, allTiles - tilesDone) * per;
    return `${items.length > 1 ? `Image ${done + 1} of ${items.length} · ` : ""}${it.n} · piece ${Math.min(tileInImage + 1, it.tiles)} of ${it.tiles} · about ${clock(left)} left`;
  };
  console.log("PROGRESS 0\tLoading the upscaler (about 20 seconds)…");
  const onLine = (line) => {
    if (line === "READY") {
      started = Date.now();
      progress(where());
    } else if (line === "TILE") {
      tilesDone++;
      tileInImage++;
      progress(where());
    } else if (line.startsWith("DONE ")) {
      const it = items[Number(line.slice(5).split("\t")[0]) - 1];
      if (it && existsSync(it.src)) freeMove(it.src, DONE);
      tilesDone += Math.max(0, (it?.tiles ?? 0) - tileInImage); // the estimate can be a piece off
      tileInImage = 0;
      done++;
      progress(where());
    } else if (line.trim() && !/^Loading the model|warnings\.warn|resource_tracker|Redirects are currently not supported|UserWarning|return torch\.|Attention backends are|Loading pipeline components/.test(line)) console.log(line);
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
  rmSync(tmp, { recursive: true, force: true });
  console.log(`PROGRESS ${done === items.length ? 100 : Math.floor((100 * tilesDone) / allTiles)}\t${done} of ${items.length} done`);
  console.log(`\n${done} of ${items.length} done. Saved in ${dest === IMG_OUT ? "IMAGES/Upscaled" : dest}.`);
  if (code !== 0) fail("The upscaler stopped early (see the lines above).");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) await main();
