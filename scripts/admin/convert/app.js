// Squaredrum Convert (page). Files go to Admin in pieces as soon as they're added; Admin says what each one is and
// which formats suit it. One "Convert to" box per kind (images, videos, audio) holds the format, quality and size;
// Convert runs the files one after another into the chosen folder and shows each one's progress and the total.

const TOKEN = window.CONVERT_TOKEN;
const PIECE = 8 * 1024 * 1024;
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
  return n;
};
const svg = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.innerHTML = d; return s; };
const ICON = {
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  video: '<rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  wait: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2 2"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  finder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5 12 16l2.5-2.5"/>',
};
const KIND_NAME = { image: ["Image", "Images"], video: ["Video", "Videos"], audio: ["Audio", "Audio"] };

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "x-admin-token": TOKEN, ...(opts.json ? { "content-type": "application/json" } : {}), ...(opts.headers ?? {}) }, body: opts.json ? JSON.stringify(opts.json) : opts.body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Admin answered ${res.status}`);
  return data;
}

const files = []; // { file, name, bytes, id, kind, info, formats, sizes, phase, up, pct, msg, path, saved }
const choice = {}; // kind → { format, quality, size }
let folder = null; // the last folder chosen in the dialog
let picked = false; // true once Choose… picked one here: then everything goes there, not beside its original
let running = false;
let current = null; // { job, f }
let stopAll = false;

const fmtBytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const fmtTime = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
function toast(text) {
  document.querySelector(".toast")?.remove();
  const t = el("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4200);
}

function describe(f) {
  const i = f.info;
  if (!i) return fmtBytes(f.bytes);
  const bits = [i.ext?.toUpperCase(), fmtBytes(f.bytes)];
  if (i.width) bits.push(`${i.width}×${i.height}`);
  if (i.duration) bits.push(fmtTime(i.duration));
  if (i.kind === "video" && !i.hasAudio) bits.push("no sound");
  if (i.kind === "audio" && i.rate) bits.push(`${(i.rate / 1000).toFixed(1).replace(/\.0$/, "")} kHz`);
  return bits.filter(Boolean).join(" · ");
}

function defaultFormat(kind, formats, ext) {
  const pref = { image: ["jpg", "png"], video: ["mp4", "mov"], audio: ["mp3", "wav"] }[kind];
  const same = (id) => id === ext || (id === "jpg" && ["jpeg", "jpe"].includes(ext));
  return pref.find((p) => !same(p) && formats.some((x) => x.id === p)) ?? formats[0].id;
}

function formatDef(kind) {
  const f = files.find((x) => x.kind === kind && x.formats);
  return f ? f.formats.find((x) => x.id === choice[kind]?.format) : null;
}

/* ---------- rendering ---------- */

function renderFiles() {
  const box = $("#files");
  box.replaceChildren();
  for (const f of files) {
    let msg = null, bar = null;
    if (f.phase === "uploading") {
      msg = el("div", { class: "msg" }, f.up > 0 ? `Adding… ${Math.round(f.up)}%` : "Waiting to add…");
      bar = el("div", { class: "bar" }, el("i", { style: `width:${f.up}%` }));
    } else if (f.phase === "reading") {
      msg = el("div", { class: "msg" }, "Reading…");
      bar = el("div", { class: "bar wait" }, el("i"));
    } else if (f.phase === "queued") {
      msg = el("div", { class: "msg" }, "Waiting its turn…");
    } else if (f.phase === "converting") {
      msg = el("div", { class: "msg" }, f.pct > 0 ? `Converting to ${f.target}… ${Math.floor(f.pct)}%` : `Converting to ${f.target}…`);
      bar = el("div", { class: f.pct > 0 ? "bar conv" : "bar conv wait" }, el("i", { style: f.pct > 0 ? `width:${f.pct}%` : "" }));
    } else if (f.phase === "done") {
      msg = el("div", { class: "msg ok", title: f.path }, `✓ Saved as ${f.saved}${f.outBytes ? ` · ${fmtBytes(f.outBytes)}` : ""}`);
    } else if (f.phase === "failed" || f.phase === "error") {
      msg = el("div", { class: "msg err" }, f.msg || "Something went wrong.");
    } else if (f.phase === "stopped") {
      msg = el("div", { class: "msg" }, "Stopped.");
    }
    const kind = f.kind ?? "";
    const busy = running && (f.phase === "converting" || f.phase === "queued");
    box.append(el("div", { class: "row", "data-kind": kind },
      el("span", { class: "kind", "aria-hidden": "true" }, svg(ICON[kind] ?? ICON.wait)),
      el("div", { style: "min-width:0" },
        el("div", { class: "name", title: f.name }, f.name),
        el("div", { class: "meta" }, describe(f)),
        msg, bar),
      el("div", { class: "acts" },
        f.phase === "done" ? el("button", { class: "icon", type: "button", title: "Show in Finder", "aria-label": `Show ${f.saved} in Finder`, onclick: () => reveal(f) }, svg(ICON.finder)) : null,
        el("button", { class: "icon", type: "button", title: "Remove from the list", "aria-label": `Remove ${f.name}`, disabled: busy || f.phase === "uploading" || f.phase === "reading", onclick: () => remove(f) }, svg(ICON.x)))));
  }
  const n = files.length;
  $("#files-n").textContent = n ? `${n} file${n === 1 ? "" : "s"}` : "";
  $("#drop").classList.toggle("compact", n > 0);
  $("#clear").hidden = !n || running;
  renderGo();
}

function seg(options, value, onPick, label) {
  return el("div", { class: "seg", role: "group", "aria-label": label },
    options.map((o) => el("button", { type: "button", "aria-pressed": String(o.id === value), disabled: running, onclick: () => onPick(o.id) }, o.label)));
}

function renderKinds() {
  const box = $("#kinds");
  const kinds = ["image", "video", "audio"].filter((k) => files.some((f) => f.kind === k && f.formats));
  box.replaceChildren();
  if (!kinds.length) { box.append(el("div", { class: "empty" }, "Add a file and its formats show up here.")); return; }
  for (const kind of kinds) {
    const sample = files.find((f) => f.kind === kind && f.formats);
    const count = files.filter((f) => f.kind === kind && f.formats).length;
    const c = (choice[kind] ??= { format: defaultFormat(kind, sample.formats, sample.info.ext), quality: null, size: "orig" });
    const def = sample.formats.find((x) => x.id === c.format) ?? sample.formats[0];
    if (!def.q.some((q) => q.id === c.quality)) c.quality = def.q[0]?.id ?? null;
    const anyAudio = files.some((f) => f.kind === "video" && f.info?.hasAudio);
    const main = sample.formats.filter((x) => !x.audioOnly);
    const sound = sample.formats.filter((x) => x.audioOnly);
    const tile = (x) => el("button", { class: "fmt", type: "button", "aria-pressed": String(x.id === c.format), disabled: running, onclick: () => { c.format = x.id; renderKinds(); renderGo(); } },
      el("b", {}, x.label.replace(" (sound only)", "")), el("span", {}, x.note));
    const showSize = kind !== "audio" && !def.audioOnly && sample.sizes?.length;
    box.append(el("div", { class: "kindbox", "data-kind": kind },
      el("div", { class: "t" }, el("i"), KIND_NAME[kind][count === 1 ? 0 : 1], el("small", {}, `${count} file${count === 1 ? "" : "s"}`)),
      el("div", { class: "fmts", role: "group", "aria-label": `${KIND_NAME[kind][1]} format` }, main.map(tile)),
      sound.length && anyAudio ? el("div", { class: "subhead" }, "Just the sound") : null,
      sound.length && anyAudio ? el("div", { class: "fmts", role: "group", "aria-label": "Sound only format" }, sound.map(tile)) : null,
      def.q.length ? el("div", { class: "opt" }, el("span", { class: "cap" }, "Quality"), seg(def.q, c.quality, (id) => { c.quality = id; renderKinds(); }, "Quality")) : null,
      showSize ? el("div", { class: "opt" }, el("span", { class: "cap" }, "Size"), seg(sample.sizes, c.size, (id) => { c.size = id; renderKinds(); }, "Size")) : null));
  }
}

/** Where a file's conversion goes: the folder picked here, else its own folder, else the last folder chosen. */
const saveTo = (f) => (picked ? folder : f.from || folder);
function renderFolder() {
  const p = $("#folder");
  const home = (x) => { const h = x.replace(/^\/Users\/[^/]+/, "~"); if (h.length <= 44) return h; return `…/${h.split("/").filter(Boolean).slice(-2).join("/")}`; };
  const froms = [...new Set(files.map((f) => f.from).filter(Boolean))];
  const unknown = files.some((f) => !f.from);
  let text = folder ? home(folder) : "Choose a folder";
  if (!picked && froms.length) {
    text = froms.length === 1 && !unknown ? `${home(froms[0])} (same folder as the file)`
      : `Same folder as each file${unknown ? (folder ? `; others to ${home(folder)}` : "; choose a folder for the rest") : ""}`;
  }
  p.textContent = text;
  p.title = picked ? folder ?? "" : [...froms, ...(unknown && folder ? [folder] : [])].join("\n");
  p.classList.toggle("none", !picked && !froms.length && !folder);
  $("#choose").disabled = running;
}

const ready = () => files.filter((f) => f.formats && f.phase !== "uploading" && f.phase !== "reading" && f.phase !== "error");

function renderGo() {
  const r = ready();
  const waiting = files.some((f) => f.phase === "uploading" || f.phase === "reading");
  $("#go").disabled = running || !r.length || waiting;
  $("#go").hidden = running;
  $("#stop").hidden = !running;
  const sum = $("#sum");
  if (running || !files.length) sum.textContent = "";
  else if (waiting) sum.textContent = "Adding files…";
  else if (!r.length) sum.textContent = "Nothing here can be converted.";
  else {
    const parts = ["image", "video", "audio"].map((k) => {
      const n = r.filter((f) => f.kind === k).length;
      const d = n && formatDef(k);
      return n && d ? `${n} → ${d.label}` : null;
    }).filter(Boolean);
    sum.textContent = `${parts.join(" · ")}${r.some((f) => !saveTo(f)) ? " · you'll choose where to save" : ""}`;
  }
}

function render() { renderFiles(); renderKinds(); renderFolder(); }

/* ---------- adding files ---------- */

let uploading = false;
function add(list) {
  for (const file of list) {
    if (!file.size) { toast(`${file.name} is empty.`); continue; }
    const f = { file, name: file.name, bytes: file.size, id: newId(), kind: null, info: null, formats: null, phase: "uploading", up: 0, pct: 0, from: null };
    files.push(f);
    // the folder this file came from: where its conversion is saved unless Choose… picks another
    api(`/api/where?${new URLSearchParams({ name: file.name, size: String(file.size), mtime: String(file.lastModified) })}`)
      .then((r) => { f.from = r.folder; renderFolder(); renderGo(); }).catch(() => {});
  }
  render();
  pump();
}

async function pump() {
  if (uploading) return;
  uploading = true;
  try {
    for (let f; (f = files.find((x) => x.phase === "uploading")); ) await send(f);
  } finally { uploading = false; }
}

async function send(f) {
  try {
    const parts = Math.max(1, Math.ceil(f.bytes / PIECE));
    for (let p = 0; p < parts; p++) {
      if (!files.includes(f)) return; // removed meanwhile
      const last = p === parts - 1;
      if (last) { f.phase = "reading"; renderFiles(); }
      const q = new URLSearchParams({ id: f.id, part: String(p), name: f.name, ...(last ? { last: "1" } : {}) });
      const r = await api(`/api/convert/upload?${q}`, { method: "POST", body: f.file.slice(p * PIECE, (p + 1) * PIECE) });
      f.up = ((p + 1) / parts) * 100;
      if (!last) renderFiles();
      else {
        f.kind = r.kind; f.formats = r.formats; f.sizes = r.sizes;
        f.info = { kind: r.kind, width: r.width, height: r.height, duration: r.duration, hasAudio: r.hasAudio, rate: r.rate, ext: r.ext };
        f.phase = "ready";
      }
    }
  } catch (e) {
    f.phase = "error"; f.msg = e.message;
  }
  render();
}

function remove(f) {
  const i = files.indexOf(f);
  if (i < 0) return;
  files.splice(i, 1);
  render();
  api("/api/convert/forget", { method: "POST", json: { id: f.id } }).catch(() => {});
}

/* ---------- converting ---------- */

async function chooseFolder() {
  $("#choose").disabled = true;
  try {
    const r = await api("/api/convert/folder", { method: "POST", json: { start: (picked && folder) || files.find((f) => f.from)?.from || folder || "" } });
    if (r.folder) { folder = r.folder; picked = true; }
    return !!r.folder;
  } catch (e) { toast(e.message); return false; }
  finally { renderFolder(); renderGo(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function convertAll() {
  if (running) return;
  if (ready().some((f) => !saveTo(f)) && !(await chooseFolder())) return;
  const todo = ready();
  if (!todo.length) return;
  running = true; stopAll = false;
  for (const f of todo) { f.phase = "queued"; f.pct = 0; f.msg = null; }
  $("#total").hidden = false;
  render();
  let done = 0, failed = 0;
  const total = () => {
    const cur = todo.find((x) => x.phase === "converting");
    const finished = todo.filter((x) => ["done", "failed", "stopped"].includes(x.phase)).length;
    const p = ((finished + (cur ? cur.pct / 100 : 0)) / todo.length) * 100;
    $("#total-bar").style.width = `${p}%`;
    $("#total-p").textContent = `${Math.floor(p)}%`;
    $("#total-t").textContent = cur ? `Converting ${todo.indexOf(cur) + 1} of ${todo.length} · ${cur.name}` : "Converting";
  };
  for (const f of todo) {
    if (stopAll) { f.phase = "stopped"; continue; }
    const c = choice[f.kind];
    f.target = f.formats.find((x) => x.id === c.format)?.label.replace(" (sound only)", "");
    f.phase = "converting";
    renderFiles(); total();
    try {
      const { job } = await api("/api/convert/start", { method: "POST", json: { id: f.id, format: c.format, quality: c.quality, size: c.size, folder: saveTo(f) } });
      current = { job, f };
      for (;;) {
        await sleep(350);
        const s = await api(`/api/convert/status?job=${job}`);
        f.pct = s.pct;
        if (s.state === "running") { renderFiles(); total(); continue; }
        if (s.state === "done") { f.phase = "done"; f.path = s.path; f.saved = s.saved; f.outBytes = s.bytes; done++; }
        else if (s.state === "stopped") f.phase = "stopped";
        else { f.phase = "failed"; f.msg = s.error; failed++; }
        break;
      }
    } catch (e) {
      f.phase = "failed"; f.msg = e.message; failed++;
    }
    current = null;
    renderFiles(); total();
  }
  running = false;
  $("#total-t").textContent = stopAll ? `Stopped · ${done} saved` : failed ? `${done} saved · ${failed} didn't convert` : `Done · ${done} file${done === 1 ? "" : "s"} saved`;
  $("#total-bar").style.width = "100%";
  $("#total-p").textContent = "";
  render();
}

async function stop() {
  stopAll = true;
  if (current) await api("/api/convert/stop", { method: "POST", json: { job: current.job } }).catch(() => {});
}

async function reveal(f) {
  try { await api("/api/convert/reveal", { method: "POST", json: { path: f.path } }); } catch (e) { toast(e.message); }
}

/* ---------- wiring ---------- */

const drop = $("#drop");
$("#pick").addEventListener("change", (e) => { add([...e.target.files]); e.target.value = ""; });
for (const ev of ["dragenter", "dragover"]) document.addEventListener(ev, (e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); drop.classList.add("over"); } });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) drop.classList.remove("over"); });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  if (!running && e.dataTransfer?.files?.length) add([...e.dataTransfer.files]);
});
$("#choose").addEventListener("click", chooseFolder);
$("#go").addEventListener("click", convertAll);
$("#stop").addEventListener("click", stop);
$("#clear").addEventListener("click", () => {
  for (const f of files.splice(0)) api("/api/convert/forget", { method: "POST", json: { id: f.id } }).catch(() => {});
  $("#total").hidden = true;
  render();
});
window.addEventListener("beforeunload", (e) => { if (running) e.preventDefault(); });

api("/api/convert/folder").then((r) => { folder = r.folder; renderFolder(); renderGo(); }).catch(() => {});
render();
if (new URLSearchParams(location.search).has("debug")) window.__convert = { files, choice, add, get folder() { return folder; } };
