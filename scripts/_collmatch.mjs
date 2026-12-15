// Temporary: find each collection picture's full-size source in LABELS by sliding-window matching.
import sharp from "sharp"; import { execSync } from "node:child_process"; import { writeFileSync } from "node:fs";
const L = process.env.HOME + "/Desktop/SQUARE MUSIC PROJECTS/SQUARE BUSINESS/LABELS";
const slugs = process.argv[2].split(",");
const files = execSync(`find "${L}" \\( -iname "*.jpg" -o -iname "*.jpeg" -o -iname "*.png" \\) -not -path "*/Photos/*" -not -path "*/Archives/*" -not -path "*/Storyboard*" -not -path "*/logo*" -not -path "*/Logo*"`, { maxBuffer: 1e8 }).toString().trim().split("\n");
const refs = {};
for (const s of slugs) refs[s] = await sharp(`public/roster/${s}.jpg`).resize(40, 50).grayscale().raw().toBuffer();
const best = Object.fromEntries(slugs.map((s) => [s, { d: Infinity }]));
let n = 0;
for (const f of files) {
  let m; try { m = await sharp(f).metadata(); } catch { continue; }
  if (!m.width || m.width < 900) continue;
  for (const fh of [1, 0.9, 0.8, 0.7]) {
    const H = Math.round(50 / fh), W = Math.round(H * m.width / m.height);
    if (W < 40) continue;
    let buf; try { buf = await sharp(f).resize(W, H, { fit: "fill" }).grayscale().raw().toBuffer(); } catch { continue; }
    for (let y = 0; y + 50 <= H; y += 2) for (let x = 0; x + 40 <= W; x += 2) {
      for (const s of slugs) {
        const r = refs[s]; let d = 0;
        for (let j = 0; j < 50 && d < best[s].d; j++) for (let i = 0; i < 40; i++) d += Math.abs(buf[(y + j) * W + x + i] - r[j * 40 + i]);
        if (d < best[s].d) best[s] = { d, f: f.slice(L.length + 1), w: m.width, h: m.height, fh, x: x / W, y: y / H };
      }
    }
  }
  if (++n % 100 === 0) console.error(n, "/", files.length);
}
writeFileSync("/private/tmp/claude-501/s/363945169722/scratchpad/collmatch.json", JSON.stringify(best, null, 1));
for (const [s, b] of Object.entries(best)) console.log(s, Math.round(b.d / 2000), b.f, `${b.w}x${b.h}`, b.fh);
