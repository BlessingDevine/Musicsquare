import sharp from "sharp";
const S = "/private/tmp/claude-501/s/363945169722/scratchpad/sharpen/"; const N = process.argv.slice(3);
const W = 240, H = 300, tiles = [];
for (const [i, n] of N.entries()) {
  const x = (i % 4) * (2 * W + 20), y = Math.floor(i / 4) * (H + 10);
  tiles.push({ input: await sharp(S + n + ".jpg").resize(W, H).toBuffer(), left: x, top: y });
  tiles.push({ input: await sharp(S + "new/" + n + ".jpg").resize(W, H).toBuffer(), left: x + W, top: y });
}
await sharp({ create: { width: 4 * (2 * W + 20), height: Math.ceil(N.length / 4) * (H + 10), channels: 3, background: "#fff" } }).composite(tiles).jpeg().toFile(process.argv[2]);
