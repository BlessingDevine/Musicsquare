/** Station constants and home-page content. */

export const STREAM_URL = "https://play.radioking.io/music-square-radio/812353";

export const STATION = {
  name: "Musicsquare Radio",
  city: "California",
  founded: "2024",
  frequency: "24/7",
  /** The label that runs the station. */
  label: "Squaredrum LLC",
} as const;

/**
 * Everything in rotation across the catalogue — wider than any single week of
 * the schedule, which is why this is its own list rather than derived from
 * `WEEK`.
 */
export const GENRES = [
  "R&B",
  "Pop",
  "Country",
  "Rock",
  "Hip Hop",
  "Trap",
  "Trapsoul",
  "Afrobeat",
  "Amapiano",
  "Afro House",
  "Kizomba",
  "Zouk",
  "Dancehall & Reggae",
  "Reggaeton",
  "Latin Pop",
  "EDM",
  "House",
  "Lo-fi",
  "Lounge",
  "Jazz",
  "Piano",
  "World Music",
  "Healing Music",
  "Dance Remixes",
];

export type Channel = {
  slug: string;
  name: string;
  strapline: string;
  /** How the room actually works, for the channels page. */
  about: string;
  tracks: number;
  runtime: string;
  cover: string;
  /** The schedule block this channel airs under. */
  block: string;
};

export const CHANNELS: Channel[] = [
  {
    slug: "pop",
    name: "Pop",
    strapline: "Hooks written by people, arranged by machines.",
    about:
      "The room with the biggest hooks and the least patience. Writers bring a top line and a title; the arrangement, the drums and most of the counter-melodies are grown from it. If a chorus hasn't landed inside ninety seconds it doesn't stay in rotation.",
    tracks: 26,
    runtime: "1h 40m",
    cover: "/channels/pop-lumi-astra.jpg",
    block: "Pop",
  },
  {
    slug: "rnb",
    name: "R&B",
    strapline: "Slow, warm and synthetic in equal measure.",
    about:
      "Most of what you hear here started as a vocal take in a real room and ended as something no room could produce — strings that were never played, reverb from halls that don't exist. The voice is the only part that is never touched.",
    tracks: 27,
    runtime: "1h 52m",
    cover: "/channels/rnb-bantan.jpg",
    block: "R&B",
  },
  {
    slug: "afrobeat",
    name: "Afrobeat",
    strapline: "Lagos percussion run through a neural net.",
    about:
      "The rhythm section is the part the machines learned hardest and now handle best. Everything above it — the voices, the horn lines, the ad-libs — is human, and always recorded last, over a bed that already exists.",
    tracks: 30,
    runtime: "2h 04m",
    cover: "/channels/afrobeat-01.jpg",
    block: "Afro Mix",
  },
  {
    slug: "country",
    name: "Country",
    strapline: "Old stories, new hands on the console.",
    about:
      "The oldest form on the station and the one that resists the most. Nothing is made here until a person has written the story; the machines are only ever allowed to play the band behind it.",
    tracks: 25,
    runtime: "1h 36m",
    cover: "/channels/country-01.jpg",
    block: "Country",
  },
];

/**
 * The label's whole catalogue — far larger than what any one channel playlist
 * holds, and still growing. Kept deliberately approximate: these are the
 * headline numbers, not an inventory.
 */
export const CATALOGUE = {
  artists: "42",
  songs: "6,000+", // 6,002 released, 2026-12-13 (was 3,700+)
} as const;

/**
 * Tracks across the four flagship channel playlists. This is a slice of
 * `CATALOGUE`, not the whole thing — never label it as the station's total.
 */
export const CHANNEL_TRACKS = CHANNELS.reduce((sum, c) => sum + c.tracks, 0);


export type Artist = {
  slug: string;
  name: string;
  lane: string;
  /** 4:5, for the roster card. */
  portrait: string;
  /** 1:1, for today's drop; falls back to the portrait. */
  square?: string;
};

export const ROSTER: Artist[] = [
  { slug: "luv-tonez", name: "Luv Tonez", lane: "R&B / Soul", portrait: "/roster/luv-tonez.jpg", square: "/roster/luv-tonez-square.jpg" },
  { slug: "saka", name: "Saka", lane: "Pop / K-Pop", portrait: "/roster/saka.jpg", square: "/roster/saka-square.jpg" },
  { slug: "sadie-colton", name: "Sadie Colton", lane: "Country", portrait: "/roster/sadie-colton.jpg", square: "/roster/sadie-colton-square.jpg" },
  { slug: "cedar-line", name: "Cedar Line", lane: "Country", portrait: "/roster/cedar-line.jpg", square: "/roster/cedar-line-square.jpg" },
  { slug: "deejay-zethu", name: "Deejay Zethu", lane: "Amapiano", portrait: "/roster/deejay-zethu.jpg", square: "/roster/deejay-zethu-square.jpg" },
  { slug: "thando-keys", name: "Thando Keys", lane: "Amapiano", portrait: "/roster/thando-keys.jpg", square: "/roster/thando-keys-square.jpg" },
  { slug: "yano-sky", name: "Yano Sky", lane: "Afro House / Jazz", portrait: "/roster/yano-sky.jpg", square: "/roster/yano-sky-square.jpg" },
  { slug: "elkana", name: "Elkana", lane: "Trap", portrait: "/roster/elkana.jpg", square: "/roster/elkana-square.jpg" },
  { slug: "vxnti", name: "VXNTI", lane: "Trap", portrait: "/roster/vxnti.jpg", square: "/roster/vxnti-square.jpg" },
  { slug: "apex", name: "Apex", lane: "Hip Hop", portrait: "/roster/apex.jpg", square: "/roster/apex-square.jpg" },
  { slug: "lune-skylar", name: "Lune Skylar", lane: "Pop", portrait: "/roster/lune-skylar.jpg", square: "/roster/lune-skylar-square.jpg" },
  { slug: "riven-cole", name: "Riven Cole", lane: "Alt Pop", portrait: "/roster/riven-cole.jpg", square: "/roster/riven-cole-square.jpg" },
  { slug: "danni-blaze", name: "Danni Blaze", lane: "Afrobeat", portrait: "/roster/danni-blaze.jpg" },
  { slug: "neka", name: "Neka", lane: "Afro Soul", portrait: "/roster/neka.jpg", square: "/roster/neka-square.jpg" },
  { slug: "virgo-dunstan", name: "Virgo Dunstan", lane: "R&B / Pop", portrait: "/roster/virgo-dunstan.jpg", square: "/roster/virgo-dunstan-square.jpg" },
  { slug: "j-cruz", name: "J Cruz", lane: "Pop", portrait: "/roster/j-cruz.jpg", square: "/roster/j-cruz-square.jpg" },
  { slug: "lunah", name: "Lunah", lane: "R&B / Pop", portrait: "/roster/lunah.jpg", square: "/roster/lunah-square.jpg" },
  { slug: "neilly-storm", name: "Neilly Storm", lane: "Pop / Alt Pop", portrait: "/roster/neilly-storm.jpg", square: "/roster/neilly-storm-square.jpg" },
  { slug: "lucas-meno", name: "Lucas Meno", lane: "R&B", portrait: "/roster/lucas-meno.jpg", square: "/roster/lucas-meno-square.jpg" },
  // Added Oct 2026 from the catalogue's IMAGES folders (scripts/roster-portraits.mjs).
  // Lanes are their imprints' genres.
  { slug: "nova-liyah", name: "Nova Liyah", lane: "Pop", portrait: "/roster/nova-liyah.jpg", square: "/roster/nova-liyah-square.jpg" },
  { slug: "echo-rae", name: "Echo Rae", lane: "Pop", portrait: "/roster/echo-rae.jpg", square: "/roster/echo-rae-square.jpg" },
  { slug: "lumi-astra", name: "Lumi Astra", lane: "Pop", portrait: "/roster/lumi-astra.jpg", square: "/roster/lumi-astra-square.jpg" },
  { slug: "bantan", name: "Bantan", lane: "R&B / Soul", portrait: "/roster/bantan.jpg", square: "/roster/bantan-square.jpg" },
  { slug: "sanza-benito", name: "Sanza Benito", lane: "Afrobeat", portrait: "/roster/sanza-benito.jpg", square: "/roster/sanza-benito-square.jpg" },
  { slug: "fizz", name: "Fizz", lane: "Afrobeat", portrait: "/roster/fizz.jpg", square: "/roster/fizz-square.jpg" },
  { slug: "pala", name: "Pala", lane: "Afrobeat", portrait: "/roster/pala.jpg", square: "/roster/pala-square.jpg" },
  { slug: "lea-babi", name: "Lea Babi", lane: "R&B / Soul", portrait: "/roster/lea-babi.jpg", square: "/roster/lea-babi-square.jpg" },
  { slug: "litha-flow", name: "Litha Flow", lane: "Amapiano", portrait: "/roster/litha-flow.jpg", square: "/roster/litha-flow-square.jpg" },
  { slug: "noah-rust", name: "Noah Rust", lane: "Rock", portrait: "/roster/noah-rust.jpg", square: "/roster/noah-rust-square.jpg" },
  { slug: "vegah-riot", name: "Vegah Riot", lane: "Rock", portrait: "/roster/vegah-riot.jpg", square: "/roster/vegah-riot-square.jpg" },
  { slug: "ash-revenant", name: "Ash Revenant", lane: "Rock", portrait: "/roster/ash-revenant.jpg", square: "/roster/ash-revenant-square.jpg" },
  { slug: "iron-mirage", name: "Iron Mirage", lane: "Rock", portrait: "/roster/iron-mirage.jpg", square: "/roster/iron-mirage-square.jpg" },
  { slug: "crimson-union", name: "Crimson Union", lane: "Rock", portrait: "/roster/crimson-union.jpg", square: "/roster/crimson-union-square.jpg" },
  { slug: "dusk-cannon", name: "Dusk Cannon", lane: "Rock", portrait: "/roster/dusk-cannon.jpg", square: "/roster/dusk-cannon-square.jpg" },
  { slug: "hollow-district", name: "Hollow District", lane: "Rock", portrait: "/roster/hollow-district.jpg", square: "/roster/hollow-district-square.jpg" },
  { slug: "knox-havoc", name: "Knox Havoc", lane: "Rock", portrait: "/roster/knox-havoc.jpg", square: "/roster/knox-havoc-square.jpg" },
  { slug: "lucid-arrows", name: "Lucid Arrows", lane: "Rock", portrait: "/roster/lucid-arrows.jpg", square: "/roster/lucid-arrows-square.jpg" },
  { slug: "steel-vandal", name: "Steel Vandal", lane: "Rock", portrait: "/roster/steel-vandal.jpg", square: "/roster/steel-vandal-square.jpg" },
  { slug: "throne-static", name: "Throne Static", lane: "Rock", portrait: "/roster/throne-static.jpg", square: "/roster/throne-static-square.jpg" },
  { slug: "alina-carisma", name: "Alina Carisma", lane: "Latin Pop", portrait: "/roster/alina-carisma.jpg", square: "/roster/alina-carisma-square.jpg" },
  { slug: "temba-marisol", name: "Temba Marisol", lane: "Acoustic Jazz", portrait: "/roster/temba-marisol.jpg", square: "/roster/temba-marisol-square.jpg" },
  { slug: "blaq-habitat", name: "Blaq Habitat", lane: "Afro Jazz", portrait: "/roster/blaq-habitat.jpg", square: "/roster/blaq-habitat-square.jpg" },
];

/* ------------------------------------------------------------- the week */

/**
 * The station's actual weekly programming, transcribed from the scheduler.
 *
 * `start` and `end` are 24-hour clock positions; a block running to the end of
 * the day is stored as 24 rather than 23.99, so durations add up to a clean
 * 168 hours a week.
 */
export type Block = { start: number; end: number; label: string };

export const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** Indexed to match `Date.getDay()` — 0 is Sunday. */
export const WEEK: Block[][] = [
  // Sunday — the one day with its own shape.
  [
    { start: 0, end: 3, label: "Lounge" },
    { start: 3, end: 5, label: "French Mix" },
    { start: 5, end: 9, label: "Lofi" },
    { start: 9, end: 12, label: "Sunday Church" },
    { start: 12, end: 15, label: "Sunday House" },
    { start: 15, end: 18, label: "Amapiano" },
    { start: 18, end: 20, label: "Rock Mix" },
    { start: 20, end: 24, label: "Piano" },
  ],
  // Monday
  [
    { start: 0, end: 3, label: "Afro Mix" },
    { start: 3, end: 5, label: "French Mix" },
    { start: 5, end: 7, label: "Afrobeat" },
    { start: 7, end: 9, label: "R&B" },
    { start: 9, end: 11, label: "Country" },
    { start: 11, end: 13, label: "Pop" },
    { start: 13, end: 15, label: "Reggaeton" },
    { start: 15, end: 17, label: "Dancehall & Reggae" },
    { start: 17, end: 19, label: "Rock Mix" },
    { start: 19, end: 21, label: "Kizomba Mix" },
    { start: 21, end: 23, label: "Trapsoul" },
    { start: 23, end: 24, label: "Lofi" },
  ],
  // Tuesday
  [
    { start: 0, end: 3, label: "Around The World" },
    { start: 3, end: 5, label: "Afro Mix" },
    { start: 5, end: 7, label: "R&B" },
    { start: 7, end: 9, label: "Country" },
    { start: 9, end: 11, label: "Kizomba Mix" },
    { start: 11, end: 13, label: "Dancehall & Reggae" },
    { start: 13, end: 15, label: "Hip Hop" },
    { start: 15, end: 17, label: "Afrobeat" },
    { start: 17, end: 19, label: "Rock Mix" },
    { start: 19, end: 21, label: "Pop" },
    { start: 21, end: 23, label: "R&B" },
    { start: 23, end: 24, label: "Lofi" },
  ],
  // Wednesday
  [
    { start: 0, end: 3, label: "Afro Mix" },
    { start: 3, end: 5, label: "French Mix" },
    { start: 5, end: 7, label: "Country" },
    { start: 7, end: 9, label: "Pop" },
    { start: 9, end: 11, label: "Afro Mix" },
    { start: 11, end: 13, label: "R&B" },
    { start: 13, end: 15, label: "Trapsoul" },
    { start: 15, end: 17, label: "Reggaeton" },
    { start: 17, end: 19, label: "Rock Mix" },
    { start: 19, end: 21, label: "Hip Hop" },
    { start: 21, end: 23, label: "Pop & R&B" },
    { start: 23, end: 24, label: "Lofi" },
  ],
  // Thursday
  [
    { start: 0, end: 3, label: "Around The World" },
    { start: 3, end: 5, label: "Afro Mix" },
    { start: 5, end: 7, label: "Pop" },
    { start: 7, end: 9, label: "Hip Hop" },
    { start: 9, end: 11, label: "Amapiano" },
    { start: 11, end: 13, label: "R&B" },
    { start: 13, end: 15, label: "Kizomba Mix" },
    { start: 15, end: 17, label: "Trapsoul" },
    { start: 17, end: 19, label: "Rock Mix" },
    { start: 19, end: 21, label: "Reggaeton" },
    { start: 21, end: 23, label: "Dancehall & Reggae" },
    { start: 23, end: 24, label: "Lofi" },
  ],
  // Friday
  [
    { start: 0, end: 3, label: "Afro Mix" },
    { start: 3, end: 5, label: "French Mix" },
    { start: 5, end: 7, label: "Trapsoul" },
    { start: 7, end: 9, label: "Dancehall & Reggae" },
    { start: 9, end: 11, label: "R&B" },
    { start: 11, end: 13, label: "Pop" },
    { start: 13, end: 15, label: "Hip Hop" },
    { start: 15, end: 17, label: "Kizomba Mix" },
    { start: 17, end: 19, label: "Country" },
    { start: 19, end: 21, label: "Amapiano" },
    { start: 21, end: 24, label: "Rock Mix" },
  ],
  // Saturday
  [
    { start: 0, end: 3, label: "Around The World" },
    { start: 3, end: 5, label: "Afro Mix" },
    { start: 5, end: 7, label: "Dancehall & Reggae" },
    { start: 7, end: 9, label: "Trapsoul" },
    { start: 9, end: 11, label: "Reggaeton" },
    { start: 11, end: 13, label: "Afro Mix" },
    { start: 13, end: 15, label: "Amapiano" },
    { start: 15, end: 17, label: "Sunday House" },
    { start: 17, end: 19, label: "Rock Mix" },
    { start: 19, end: 21, label: "Hip Hop" },
    { start: 21, end: 24, label: "Dance Remixes" },
  ],
];

/**
 * Families, used to give the week grid a readable tonal order without
 * introducing colour. Anything unlisted falls back to the quietest tone.
 */
export const FAMILIES: Record<string, string[]> = {
  "Afro": ["Afro Mix", "Afrobeat", "Amapiano", "Kizomba Mix"],
  "R&B & hip hop": ["R&B", "Trapsoul", "Pop & R&B", "Hip Hop"],
  "Latin & Caribbean": ["Reggaeton", "Dancehall & Reggae"],
  "Pop & country": ["Pop", "Country", "Dance Remixes"],
  "Rock": ["Rock Mix"],
  "Late night & Sunday": [
    "French Mix",
    "Around The World",
    "Lounge",
    "Lofi",
    "Piano",
    "Sunday Church",
    "Sunday House",
  ],
};

export const FAMILY_NAMES = Object.keys(FAMILIES);

/**
 * What listeners see for each block: a show name and the genres underneath. The keys are the
 * RadioKing playlist names used in WEEK (and in saved stars), so RadioKing stays plainly named.
 * No time-of-day words: listeners see every slot in their own time zone.
 */
export const SHOWS: Record<string, { name: string; genre: string }> = {
  "Afro Mix": { name: "Afro Heat", genre: "Afrobeats · Amapiano" },
  "Afrobeat": { name: "Afro Pulse", genre: "Afrobeats" },
  "Amapiano": { name: "Log Drum Sessions", genre: "Amapiano" },
  "Kizomba Mix": { name: "Kizomba Close", genre: "Kizomba" },
  "French Mix": { name: "Le Mix", genre: "French R&B · Zouk" },
  "Dancehall & Reggae": { name: "Yard Vibes", genre: "Dancehall · Reggae" },
  "Reggaeton": { name: "Latin Fire", genre: "Reggaeton · Latin" },
  "Hip Hop": { name: "Bars", genre: "Hip Hop" },
  "Trapsoul": { name: "Trapsoul", genre: "Trap · Soul" },
  "R&B": { name: "Slow Burn", genre: "R&B" },
  "Pop & R&B": { name: "Pop & Soul", genre: "Pop · R&B" },
  "Pop": { name: "Pop Rotation", genre: "Pop" },
  "Country": { name: "Back Roads", genre: "Country" },
  "Rock Mix": { name: "Riot Hour", genre: "Rock" },
  "Lounge": { name: "Passport Lounge", genre: "Lounge · World" },
  "Around The World": { name: "Around The World", genre: "World FRSH · French · Turkish · Arabic" },
  "Lofi": { name: "Soft Focus", genre: "Lofi · Piano" },
  "Piano": { name: "Quiet Keys", genre: "Piano · Relaxing" },
  "Sunday House": { name: "Weekend House", genre: "House" },
  "Sunday Church": { name: "Sunday Church", genre: "Gospel" },
  "Dance Remixes": { name: "Remix Club", genre: "Dance" },
};

/** The show name for a WEEK label (the label itself if it has none). */
export const showName = (label: string) => SHOWS[label]?.name ?? label;
/** The genres a show plays, for the line under its name. */
export const showGenre = (label: string) => SHOWS[label]?.genre ?? null;

export function familyOf(label: string) {
  return FAMILY_NAMES.find((name) => FAMILIES[name].includes(label)) ?? null;
}

/** Every distinct block on the timetable. */
export const ALL_BLOCKS = Array.from(
  new Set(WEEK.flat().map((b) => b.label)),
).sort();

export const HOURS_A_WEEK = WEEK.flat().reduce((sum, b) => sum + (b.end - b.start), 0);

/** The timetable above runs on the station's clock (RadioKing's scheduler is set to Pacific). */
export const STATION_TZ = "America/Los_Angeles";

/** A block placed on the listener's own clock. `start`/`end` are clipped to that local day
 *  (0–24); `from`/`to` are the whole block in the same day's hours, so `from` < 0 means it
 *  began the day before and `to` > 24 means it runs past midnight. */
export type LocalBlock = Block & { from: number; to: number };

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The station's weekday and fractional hour at `date`. */
export function stationClock(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: STATION_TZ,
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: SHORT_DAYS.indexOf(parts.weekday),
    hour: Number(parts.hour) + Number(parts.minute) / 60 + Number(parts.second) / 3600,
  };
}

/** One station block on the listener's clock: the local weekday it starts and its hours in that day. */
export function toLocal(day: number, b: Block, date = new Date(), st = stationClock(date)) {
  const ms = date.getTime() + ((day - st.day) * 24 + b.start - st.hour) * 3_600_000;
  const t = new Date(Math.round(ms / 60_000) * 60_000);
  const from = t.getHours() + t.getMinutes() / 60;
  return { day: t.getDay(), from, to: from + (b.end - b.start) };
}

/** The week on the listener's own clock (the browser's time zone), indexed like `WEEK`.
 *  A block crossing local midnight is split so every day runs 00:00–24:00. */
export function localWeek(date = new Date()): LocalBlock[][] {
  const st = stationClock(date);
  const week: LocalBlock[][] = DAYS.map(() => []);
  WEEK.forEach((blocks, d) =>
    blocks.forEach((b) => {
      const { day, from, to } = toLocal(d, b, date, st);
      week[day].push({ label: b.label, from, to, start: from, end: Math.min(to, 24) });
      if (to > 24) week[(day + 1) % 7].push({ label: b.label, from: from - 24, to: to - 24, start: 0, end: to - 24 });
    }),
  );
  week.forEach((blocks) => blocks.sort((a, b) => a.start - b.start));
  return week;
}

/** "07:00", or "07:30" in half-hour time zones; 24 reads as "00:00". */
export function clock(h: number) {
  const m = ((Math.round(h * 60) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** What is on air on `day` at `hour`. */
export function blockAt(day: number, hour: number) {
  return WEEK[day]?.find((b) => hour >= b.start && hour < b.end) ?? null;
}

/** The block after the one currently running, wrapping into tomorrow. */
export function nextBlock(day: number, hour: number) {
  const today = WEEK[day] ?? [];
  const later = today.find((b) => b.start > hour);
  if (later) return { block: later, day, tomorrow: false };
  const nextDay = (day + 1) % 7;
  const first = WEEK[nextDay]?.[0];
  return first ? { block: first, day: nextDay, tomorrow: true } : null;
}

/**
 * What a block gets across the week, worked out from the timetable rather than
 * typed in — so no page can disagree with the schedule.
 */
export function airtime(label: string) {
  const perDay = WEEK.map((day) => day.filter((b) => b.label === label));
  const slots = perDay.flat();
  const hours = slots.reduce((sum, b) => sum + (b.end - b.start), 0);
  const days = perDay.filter((d) => d.length > 0).length;
  return { slots, hours, days, perDay };
}

/** Blocks ranked by how much of the week they take. */
export const BLOCKS_BY_AIRTIME = ALL_BLOCKS.map((label) => ({
  label,
  ...airtime(label),
})).sort((a, b) => b.hours - a.hours);

/** Every block on the timetable that isn't one of the four channels. */
export const OTHER_BLOCKS = ALL_BLOCKS.filter(
  (label) => !CHANNELS.some((c) => c.block === label),
);

/**
 * Where "Support the station" sends people. Null until the station has a
 * payment link — the page shows the free ways to help instead of a dead
 * button.
 */
export const SUPPORT_URL: string | null = null;

export const SOCIALS = [
  { label: "Instagram", href: "https://instagram.com/musicsquareradio" },
  { label: "TikTok", href: "https://www.tiktok.com/@musicsquareradio" },
  { label: "X", href: "https://x.com/musicsquareradio" },
  { label: "YouTube", href: "https://youtube.com/@musicsquareradio" },
  { label: "Facebook", href: "https://facebook.com/musicsquareradio" },
];

/**
 * Absolute hrefs, so the nav works from any page rather than only the home
 * page. `/#id` entries are the ones the scroll-spy watches.
 */
export const NAV = [
  { label: "Channels", href: "/channels" },
  { label: "Schedule", href: "/schedule" },
  { label: "Roster", href: "/#roster" },
  { label: "About", href: "/about" },
];
