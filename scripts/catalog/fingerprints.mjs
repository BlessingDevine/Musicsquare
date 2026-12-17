// Sound fingerprints for GoSquare's recommendations (For you, Albums for you, autoplay).
// Every released song needs one, or it is never recommended. This runs the fingerprint tool in
// ~/Sites/song-fingerprints (CLAP model on this Mac, ~7 songs a second) for songs that have none
// yet and uploads them to Supabase song_fingerprints. Run by release.mjs after each Friday release
// and by Squaredrum Admin → "Fingerprint new songs".
//
//   node scripts/catalog/fingerprints.mjs            what needs doing (changes nothing)
//   node scripts/catalog/fingerprints.mjs --apply    fingerprint and upload the new songs

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = process.env.SQ_FINGERPRINTS ?? join(homedir(), "Sites/song-fingerprints");
const PY = join(DIR, ".venv4/bin/python");
const SCRIPT = join(DIR, "fingerprint.py");

if (!existsSync(PY) || !existsSync(SCRIPT)) {
  console.error(`The fingerprint tool isn't set up at ${DIR} (needs .venv4 and fingerprint.py).`);
  process.exit(1);
}

const apply = process.argv.includes("--apply");
const r = spawnSync(PY, [SCRIPT, "update", ...(apply ? [] : ["--dry"])], {
  cwd: DIR,
  stdio: "inherit",
  env: { ...process.env, PYTHONWARNINGS: "ignore", TRANSFORMERS_VERBOSITY: "error", HF_HUB_DISABLE_PROGRESS_BARS: "1" },
});
if (r.status !== 0) process.exit(r.status ?? 1);
if (!apply) console.log("\nNothing changed. Do it to fingerprint and upload them.");
