// Builds the roster portraits in public/roster/ from the artists' IMAGES
// folders in the catalogue. Run with `node scripts/roster-portraits.mjs`;
// add `--only <slug>` to rebuild one artist (and leave the rest untouched), or
// `--preview <file.jpg>` to write a black-and-white contact sheet instead.
//
// Every card on the site is 4:5. Where an artist only has album covers, the
// crop is chosen to leave the printed title out — the station's covers carry
// their own typography and it must never show inside a roster card. Files are
// saved in colour; the site drains them to black and white in CSS.
//
// Replacing a photo under the same filename is fine on Vercel (each deploy
// re-optimises it), but the local dev server keeps its resized copies for
// hours: delete .next/dev/cache/images to see the new one locally.

import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Photos live in LABELS/<Label>/Artists/<Artist>/Photos (IMPRINT/ was retired in Oct 2026).
const IMPRINT = join(homedir(), "Desktop/SQUARE MUSIC PROJECTS/SQUARE BUSINESS/LABELS");
const V = "Velvet Noir Records - R&B, Soul/Artists";
const S = "Sunflag Africa - Afrobeats/Artists";
const W = "Wavelight Records - POP/Artists";
const RT = "Riot Temple - Rock/Artists";
const RW = "Redwood Records - Country/Artists";
const PN = "Piano Nation - Afro-house, Amapiano/Artists";
const C32 = "Cartel32 - Trap/Artists";
const GD = "Gravedigger Music - Hip Hop, Rap/Artists";
const SDO = "Sol De Oro Music - Latin Pop/Artists";
const SS = "Serenity Soundz - Healing Music/Artists";

// slug, source image, crop centre x, crop top, crop height — all as fractions
// of the source. Width is always 4:5 of the height.
const PORTRAITS = [
  ["fizz", `${S}/Fizz/Photos/Fizz 1 (cover art).jpg`, 0.5, 0, 1],
  // New look (Oct 2026, the "Holy Moly" era): the close-up, not the full-length shot.
  ["neka", `${S}/Neka/Photos/Neka 1.png`, 0.5, 0, 1],
  // Velvet suit in the leather armchair (Robert, Oct 2026).
  ["bantan", `${V}/Bantan/Photos/11.png`, 0.52, 0, 0.85],
  ["sanza-benito", `${S}/Sanza Benito/Photos/Benito 1.jpg`, 0.5, 0, 1],
  ["pala", `${S}/Pala/Photos/Pala 1.png`, 0.5, 0, 1],
  ["nova-liyah", `${W}/Nova Liyah/Photos/02.png`, 0.5, 0, 1],
  ["echo-rae", `${W}/Echo Rae/Photos/Echo 1.jpg`, 0.45, 0, 1],
  ["lumi-astra", `${W}/Lumi Astra/Photos/hero 1.jpg`, 0.5, 0, 1],
  ["lea-babi", `${V}/Lea Babi/Photos/hero 1.png`, 0.5, 0, 1],
  ["lucas-meno", `${V}/Lucas Meno/Photos/02.jpg`, 0.5, 0, 1],
  ["virgo-dunstan", `${V}/Virgo Dunstan/Photos/3.jpg`, 0.5, 0, 1],
  ["j-cruz", `${W}/J Cruz/Photos/2.jpg`, 0.5, 0, 1],
  ["riven-cole", `${W}/Riven Cole/Photos/01.jpg`, 0.5, 0, 1],
  ["noah-rust", `${RT}/Noah Rust/Photos/Noah Rust.png`, 0.5, 0, 1],
  ["vegah-riot", `${RT}/Vegah Riot/Photos/02.png`, 0.5, 0, 1],
  ["saka", `${W}/Saka/Photos/1.jpg`, 0.45, 0.12, 0.85, [`${W}/Saka/Photos/1.jpg`, 0.42, 0.14, 0.64]],
  ["sadie-colton", `${RW}/Sadie Colton/Photos/Sadie 1.jpg`, 0.42, 0, 1],
  // Six-piece band: the 4:5 studio shot keeps everyone in frame.
  ["cedar-line", `${RW}/Cedar Line/Photos/5.png`, 0.5, 0.11, 1], // Nov 20: crop lower, less headroom (Robert)
  ["deejay-zethu", `${PN}/Deejay Zethu/Photos/11.png`, 0.5, 0, 1],
  ["yano-sky", `${PN}/Yano Sky/Photos/Hero 2.png`, 0.5, 0.1, 0.78],
  ["elkana", `${C32}/Elkana/Photos/8.jpeg`, 0.5, 0, 1],
  ["vxnti", `${C32}/VXNTI/Photos/02.png`, 0.5, 0.02, 0.92],
  ["lune-skylar", `${W}/Lune Skylar/Photos/Lune 2.png`, 0.5, 0, 1],
  // Ash's photos carry a strip of colour swatches down the left edge: keep it out.
  ["ash-revenant", `${RT}/Ash Revenant/Photos/1.png`, 0.47, 0, 1, [`${RT}/Ash Revenant/Photos/1.png`, 0.52, 0.03, 0.94]],
  ["iron-mirage", `${RT}/Iron Mirage/Photos/Iron Mirage 1.png`, 0.52, 0, 1],
  // The rest of Riot Temple (Oct 2026): each artist's styled photo, not the plain passport shot.
  ["crimson-union", `${RT}/Crimson Union/Photos/Crimson 1.png`, 0.45, 0, 1],
  ["dusk-cannon", `${RT}/Dusk Cannon/Photos/Dusk 1.png`, 0.5, 0, 1],
  ["hollow-district", `${RT}/Hollow District/Photos/Hollow 1.png`, 0.5, 0, 1],
  ["knox-havoc", `${RT}/Knox Havoc/Photos/Knox 1.png`, 0.5, 0, 1],
  ["lucid-arrows", `${RT}/Lucid Arrows/Photos/Lucid 2.png`, 0.45, 0, 1],
  // Duos: the 4:5 crop keeps both faces.
  ["steel-vandal", `${RT}/Steel Vandal/Photos/Steel 1.png`, 0.5, 0, 1], // square cards on squaredrum use the -square file: the whole photo (Robert, Dec 2026)
  ["throne-static", `${RT}/Throne Static/Photos/Throne 1.png`, 0.5, 0, 1],
  ["lunah", `${V}/Lunah/Photos/Roster Image.png`, 0.5, 0.04, 1], // Nov 20: Lunah 1 with the backdrop extended 10% on top, for headroom (Robert)
  // The group shot keeps all three faces in a 4:5 card; today's drop (square)
  // uses the head-and-shoulders close-up, which only fits all three square.
  // Both of them, full length; the square drop crop keeps their faces.
  ["litha-flow", `${PN}/Litha Flow/Photos/hero 1.png`, 0.5, 0, 1],
  // Nov 20 2026: photo 19 (square) for both the card and the square (Robert).
  ["luv-tonez", `${V}/Luv Tonez/Photos/19.png`, 0.5, 0, 1],
  // Every Apex photo has the name printed across the bottom: crop above it.
  ["apex", `${GD}/Apex/Photos/Apex.jpg`, 0.5, 0.07, 0.6],
  // Oct 28 2026, matching their squaredrum.com cards: Thando at the white piano,
  // Neilly's pink close portrait.
  ["thando-keys", `${PN}/Thando Keys/Photos/09.png`, 0.56, 0, 1],
  ["neilly-storm", `${W}/Neilly Storm/Photos/12.png`, 0.5, 0.025, 0.93],
  // Nov 20 2026: Robert's own square roster image (pink satin, hair up).
  ["alina-carisma", `${SDO}/Alina Carisma/Photos/Roster Image.png`, 0.5, 0, 1],
  // Dec 4 2026: crop inside the red sleeve of Cover 1 (her debut album photo), shop shelves left out.
  ["temba-marisol", `${SS}/Temba Marisol/Photos/11.jpg`, 0.5, 0, 1, [`${SS}/Temba Marisol/Photos/11.jpg`, 0.5, 0.06, 0.75]],
  ["blaq-habitat", `Moonroot Afrique - Afrocentric/Artists/Blaq Habitat/Photos/6.jpg`, 0.5, 0.05, 1, [`Moonroot Afrique - Afrocentric/Artists/Blaq Habitat/Photos/15.jpg`, 0.5, 0.3, 1]],
];

// ratio is width / height: 0.8 for the 4:5 roster cards, 1 for the square
// drop artwork.
// Collections in squaredrum.com's hero (--hero only; they have no roster card here). Same [slug, file, cx, fy, fh]
// crops, title kept out (the four cover crops start right of the cover's title box). Latin Vibes, Meditation, the two
// Pianos, Country FRSH, Dancehall FRSH and R&B FRSH only have lettered art at full size, so the hero uses their clean 960x1200 cards.
// crops, title kept out. The FRSH ones come from the Vol I cover art (Robert 2026-12-15: collections show Vol I).
const HERO_EXTRA = [
  ["afro-frsh", "Sunflag Africa - Afrobeats/Compilations/Afro FRSH/Cover drafts/art/1 ndebele.png", 0.5, 0.33, 0.67],
  ["pop-frsh", "Wavelight Records - POP/Compilations/Pop FRSH/Cover 1.png", 0.665, 0.03, 0.53],
  ["reggae-frsh", "Island Fyah Ent. - Dancehall/Compilations/Reggae FRSH/Cover 1.jpg", 0.55, 0.34, 0.66],
  ["70s-soul-funk", "Velvet Noir Records - R&B, Soul/Compilations/70s Soul-Funk/Cover image.jpg", 0.5, 0, 1], // Dec 18 2026: Robert's cover photo, no lettering
  ["alt-r-and-b", "Velvet Noir Records - R&B, Soul/Compilations/ALT R&B/Cover Image.jpg", 0.6, 0, 1], // Dec 18 2026: Robert's cover photo, no lettering
  ["80s-retrowave", "Wavelight Records - POP/Compilations/80s Retrowave/Cover Image.jpg", 0.47, 0, 1], // Dec 18 2026: Robert's cover photo, no lettering
  ["bongo-flava-unlckd", "Globe Trotter Ent. - World Music/Compilations/Bongo Flava UNLCKD/Cover - no lettering.png", 0.56, 0, 1],
  ["mbalax-unlckd", "Globe Trotter Ent. - World Music/Compilations/Mbalax UNLCKD/Cover Image.png", 0.5, 0, 1], // Dec 15 2026: Robert's revised cover photo
  ["r-and-b-unlckd", "Velvet Noir Records - R&B, Soul/Compilations/R&B UNLCKD/Cover - no lettering.png", 0.52, 0, 1],
  ["bamboo-junction", "Moonroot Afrique - Afrocentric/Compilations/Bamboo Junction/cover.jpg", 0.655, 0.07, 0.86],
  ["sunset-over-yaba", "Moonroot Afrique - Afrocentric/Compilations/Sunset Over Yaba/cover.jpg", 0.655, 0.07, 0.86],
  ["dreamy-pop", "Wavelight Records - POP/Compilations/Dreamy Pop/Songs/Dreamy Pop Vol 1/cover.jpg", 0.675, 0.09, 0.8],
  ["zouk-love", "Sembora - Afro-Caribbean/Compilations/Zouk Love/Songs/Zouk Love/cover.jpg", 0.655, 0.07, 0.86],
  ["latin-vibes", "Barrio Sonico - Reggaeton/Compilations/Latin Vibes/Songs/Cover photo.png", 0.4, 0, 1],
];

// Hero photos remade by hand on Nano Banana 3 at 4K (15 Dec 2026: sharpened, or reframed as Robert asked).
// `--hero` leaves these alone so a re-run never puts the soft or badly framed crops back.
const HERO_HAND_MADE = new Set([
  "echo-rae", "danni-blaze", "yano-sky", "vegah-riot", "riven-cole", "j-cruz", "lumi-astra", "pala", "vxnti",
  "apex", "saka", "nova-liyah", "virgo-dunstan", "ash-revenant", "bongo-flava-unlckd", "zouk-love",
]);

async function crop([, file, cx, fy, fh], ratio = 0.8) {
  const src = join(IMPRINT, file);
  const m = await sharp(src).metadata();
  let h = Math.round(fh * m.height);
  let w = Math.round(ratio * h);
  if (w > m.width) {
    w = m.width;
    h = Math.round(w / ratio);
  }
  const left = Math.max(0, Math.min(Math.round(cx * m.width - w / 2), m.width - w));
  const top = Math.max(0, Math.min(Math.round(fy * m.height), m.height - h));
  return sharp(src).extract({ left, top, width: w, height: h });
}

const onlyAt = process.argv.indexOf("--only");
const ONLY = onlyAt > -1 ? process.argv[onlyAt + 1] : null;
if (ONLY && ![...PORTRAITS, ...HERO_EXTRA].some((p) => p[0] === ONLY)) throw new Error(`no roster entry "${ONLY}"`);

const preview = process.argv.indexOf("--preview");
// `--hero <dir>`: large 4:5 copies for squaredrum.com's full-height hero photo (Dec 2026). The 960x1200 cards
// are too soft there on sharp screens, so these go up to 1920x2400 — never larger than the source crop.
const heroAt = process.argv.indexOf("--hero");
if (heroAt > -1) {
  const dir = process.argv[heroAt + 1];
  await mkdir(dir, { recursive: true });
  for (const p of [...PORTRAITS, ...HERO_EXTRA].filter((p) => !ONLY || p[0] === ONLY)) {
    if (HERO_HAND_MADE.has(p[0])) {
      console.log(`${p[0]}\tHAND-MADE, kept`);
      continue;
    }
    const c = await crop(p).catch(() => null);
    if (!c) {
      console.log(`${p[0]}\tMISSING SOURCE\t${p[1]}`);
      continue;
    }
    const { info } = await c.clone().raw().toBuffer({ resolveWithObject: true });
    const h = Math.min(2400, info.height);
    const out = await c.resize(Math.round(h * 0.8), h).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    await writeFile(join(dir, `${p[0]}.jpg`), out);
    console.log(`${p[0]}\t${Math.round(h * 0.8)}x${h}\t${Math.round(out.length / 1024)}KB${h < 1600 ? "\tSMALL SOURCE" : ""}`);
  }
} else if (preview > -1) {
  const TW = 200, TH = 250;
  const comps = [];
  let svg = "";
  for (const [i, p] of PORTRAITS.entries()) {
    const x = (i % 5) * (TW + 10), y = Math.floor(i / 5) * (TH + 30);
    const img = await (await crop(p)).resize(TW, TH).grayscale().jpeg({ quality: 75 }).toBuffer();
    comps.push({ input: img, left: x, top: y });
    svg += `<text x="${x}" y="${y + TH + 17}" font-family="Helvetica" font-size="13">${p[0]}</text>`;
  }
  const width = 5 * (TW + 10), height = Math.ceil(PORTRAITS.length / 5) * (TH + 30);
  comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`), left: 0, top: 0 });
  await sharp({ create: { width, height, channels: 3, background: "#fff" } })
    .composite(comps).jpeg({ quality: 80 }).toFile(process.argv[preview + 1]);
} else {
  await mkdir(join(root, "public/roster"), { recursive: true });
  for (const p of PORTRAITS.filter((p) => !ONLY || p[0] === ONLY)) {
    // 960x1200 is ~3x the largest card; mozjpeg keeps each well under 200KB.
    const out = await (await crop(p)).resize(960, 1200).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    await writeFile(join(root, "public/roster", `${p[0]}.jpg`), out);
    // Today's drop shows artwork square (desktop and phones); a square crop of
    // the same photo — or the entry's own square source — shows uncropped.
    const squareEntry = p[5] ? [p[0], ...p[5]] : p;
    const sq = await (await crop(squareEntry, 1)).resize(1200, 1200).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    await writeFile(join(root, "public/roster", `${p[0]}-square.jpg`), sq);
    console.log(`public/roster/${p[0]}.jpg  ${Math.round(out.length / 1024)}KB  + square ${Math.round(sq.length / 1024)}KB`);
  }
  // The home page's channel cards ("What we play") are square too. Each is
  // fronted by an artist from that channel's imprint.
  for (const [name, file, cx] of ONLY ? [] : [
    ["pop-lumi-astra", `${W}/Lumi Astra/Photos/hero 1.jpg`, 0.5],
    ["rnb-bantan", `${V}/Bantan/Photos/Cover II.jpg`, 0.5],
  ]) {
    const src = join(IMPRINT, file);
    const m = await sharp(src).metadata();
    const side = Math.min(m.width, m.height);
    const left = Math.max(0, Math.min(Math.round(cx * m.width - side / 2), m.width - side));
    const out = await sharp(src).extract({ left, top: 0, width: side, height: side })
      .resize(1200, 1200).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    await writeFile(join(root, "public/channels", `${name}.jpg`), out);
    console.log(`public/channels/${name}.jpg  ${Math.round(out.length / 1024)}KB`);
  }
}
