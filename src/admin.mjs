/* The admin tools' work (0.5.0), done by the bridge itself on the machine that runs Foundry:
   - swapModule: put a module release in place of an installed module's folder, after a backup, and check every file by its hash;
   - FoundryAdmin: return Foundry to its setup screen and launch a world over Foundry's own HTTP routes, with the setup-screen
     admin password read from a file at the moment of use. The password is never logged, audited, returned or sent anywhere
     but Foundry on this machine. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawn, execFile } from "node:child_process";
import { ROOT } from "./config.mjs";

const sha256 = buf => crypto.createHash("sha256").update(buf).digest("hex");
const parseJson = buf => JSON.parse(buf.toString("utf8").replace(/^\uFEFF/, ""));

/** Whether an address is from one of the allowed sources, judged on the address as fetch will use it ("..", "%2e%2e" resolved). */
export function allowedSource(url, sources) {
  let href; try { href = new URL(url).href; } catch { return false; }
  if (!/^https?:\/\//.test(href)) return false;
  return (sources ?? []).some(p => { if (!p) return false; let q; try { q = new URL(p).href; } catch { return false; } if (!q.endsWith("/")) q += "/"; return href.startsWith(q); });
}

/** A GitHub address's home: "owner/repo" and the branch it reads from ("main", or "release" for a release download), or null for any other host. */
export function githubHome(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const s = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (u.protocol !== "https:" || s.length < 3) return null;
  if (u.hostname === "raw.githubusercontent.com") {
    const branch = s[2] === "refs" && s[3] === "heads" ? s[4] : s[2];
    return { repo: `${s[0]}/${s[1]}`.toLowerCase(), branch };
  }
  if (u.hostname === "github.com" && s[2] === "releases" && s[3] === "download") return { repo: `${s[0]}/${s[1]}`.toLowerCase(), branch: "release" };
  if (u.hostname === "github.com" && s[2] === "raw") return { repo: `${s[0]}/${s[1]}`.toLowerCase(), branch: s[3] === "refs" && s[4] === "heads" ? s[5] : s[3] };
  return null;
}
/** Whether `url` comes from the same repo as `home`, from its main branch or a release (0.12.0). Not a GitHub home: no extra rule. */
export function sameHome(url, home) {
  const h = githubHome(home); if (!h) return true;
  const u = githubHome(url); return !!u && u.repo === h.repo && (u.branch === "main" || u.branch === "release");
}

/** Whether every part of a zip path lands on Windows as written (0.12.0): no ":" (a hidden stream), no trailing dot or space (dropped),
    no reserved device name, no control or <>"|?* characters, no "~<digit>" (a short name could stand for another file). */
export function windowsSafe(name) {
  return String(name).split("/").every(s => s && !/[:<>"|?*\x00-\x1f]/.test(s) && !/[. ]$/.test(s) && !/~\d/.test(s) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(s));
}

/* ---------- a small zip reader (stored and deflated entries; no zip64, no encryption) ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/** The files in a zip as [{ name, data }]; folders are left out. Refuses names that would land outside the folder. */
export function readZip(buf, { maxBytes = 300 * 1024 * 1024, maxFiles = 10000 } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("That download isn't a zip file.");
  const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xFFFF || cdOffset === 0xFFFFFFFF) throw new Error("That zip is a zip64 file, which the bridge doesn't read.");
  if (count > maxFiles) throw new Error(`That zip holds ${count} entries, more than ${maxFiles}.`);
  const files = []; let p = cdOffset, total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("That zip's directory is damaged.");
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const raw = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + elen + clen;
    const name = raw.replace(/\\/g, "/");
    if (name.endsWith("/")) continue;
    if (name.startsWith("/") || /^[a-zA-Z]:/.test(name) || name.split("/").some(s => s === ".." || s === "")) throw new Error(`That zip has an unsafe file name: ${JSON.stringify(raw)}.`);
    if (!windowsSafe(name)) throw new Error(`That zip has a file name Windows would change or treat specially: ${JSON.stringify(raw)}.`);
    if (flags & 1) throw new Error("That zip is encrypted.");
    total += usize; if (total > maxBytes) throw new Error(`That zip unpacks to more than ${Math.round(maxBytes / 1048576)} MB.`);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("That zip's file headers are damaged.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) throw new Error(`${name} in that zip is cut short.`);
    const comp = buf.subarray(start, start + csize);
    let data;
    try { data = method === 0 ? Buffer.from(comp) : method === 8 ? zlib.inflateRawSync(comp, { maxOutputLength: Math.max(1, usize) }) : (() => { throw new Error(`That zip uses a packing method (${method}) the bridge doesn't read.`); })(); }
    catch (e) { if (/packing method/.test(e.message)) throw e; throw new Error(`${name} in that zip is damaged (it unpacks larger than it says, or not at all).`); }
    if (data.length !== usize || crc32(data) !== crc) throw new Error(`${name} in that zip is damaged (size or checksum).`);
    files.push({ name, data });
  }
  return files;
}

/** Where module.json sits in a module zip: at the top, or in one folder that holds everything. */
export function moduleRoot(files, name = "module.json") {
  if (files.some(f => f.name === name)) return "";
  const tops = new Set(files.map(f => f.name.split("/")[0]));
  if (tops.size === 1) { const t = [...tops][0] + "/"; if (files.some(f => f.name === t + name)) return t; }
  throw new Error(`That zip has no ${name} at its top (or in its one top folder).`);
}

/** Every file under a folder, as paths relative to it with forward slashes. */
export function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`${path.join(dir, r)} is a link (symlink or junction); the bridge only replaces plain folders.`);
    if (e.isDirectory()) out.push(...walk(dir, r)); else out.push(r);
  }
  return out;
}

function removeEmptyDirs(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) { const d = path.join(dir, e.name); removeEmptyDirs(d); if (!fs.readdirSync(d).length) fs.rmdirSync(d); }
}

const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

/** Fetch with a time limit; a raw.githubusercontent.com address gets a query that steps past its five-minute cache. */
export async function download(url, { timeoutMs = 60000, maxBytes = 200 * 1024 * 1024 } = {}) {
  const u = new URL(url);
  if (u.hostname === "raw.githubusercontent.com") u.searchParams.set("bridge", String(Date.now()));
  const opts = { signal: AbortSignal.timeout(timeoutMs), headers: { "cache-control": "no-cache", "user-agent": "foundry-claude-bridge" }, redirect: "manual" };
  let r = await fetch(u, opts);
  /* one redirect, and only to GitHub's own file hosts (a release download goes there); anything else is refused, since the allow-list judged the first address only (0.12.0) */
  if (r.status >= 300 && r.status < 400) {
    const to = (() => { try { return new URL(r.headers.get("location") ?? "", u); } catch { return null; } })();
    if (!to || to.protocol !== "https:" || !/(^|\.)githubusercontent\.com$/.test(to.hostname)) throw new Error(`${url} redirects to ${to?.host ?? "an unknown place"}, which the bridge doesn't follow.`);
    r = await fetch(to, opts);
  }
  if (!r.ok) throw new Error(`${url} answered ${r.status}.`);
  const big = () => new Error(`${url} is larger than ${Math.round(maxBytes / 1048576)} MB.`);
  if (Number(r.headers.get("content-length") ?? 0) > maxBytes) throw big();
  /* read it in pieces and stop at the limit, rather than hold all of it first */
  const parts = []; let n = 0;
  for await (const chunk of r.body ?? []) { n += chunk.length; if (n > maxBytes) { r.body.cancel?.().catch?.(() => {}); throw big(); } parts.push(Buffer.from(chunk)); }
  return Buffer.concat(parts);
}

/* ---------- the bridge's own module backups, and putting one back (0.20.0, the owner's OK 2026-12-22) ----------
   Every swap backs the old folder up and keeps its fingerprint (each file's sha256) in the bridge's data folder, apart from the backup. Only a
   backup with a fingerprint, whose files all still match it, can be put back: nothing goes in that wasn't installed here before. */
/** A backup's name: no path, nothing Windows would change. Anything else in a version is written as _. */
const backupName = name => /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(name) && windowsSafe(name);
const inName = version => String(version ?? "unknown").replace(/[^A-Za-z0-9_.+-]+/g, "_").slice(0, 60).replace(/\.+$/, "") || "unknown";
/** There while a module's folder may be a mix of two versions: written before a swap's first file, taken away when every file checks out. */
const mixedFile = (cfg, id, kind = "module") => path.join(cfg.dataDir, "module-backups", `${kind === "module" ? "" : `${kind}~`}${id}.mixed`);
const recordFile = (cfg, name) => path.join(cfg.dataDir, "module-backups", `${name}.json`);
/** One hash for a whole folder: its files' paths and hashes, in order. */
const folderSha = files => sha256(Buffer.from(Object.keys(files).sort().map(f => `${files[f]}  ${f}\n`).join("")));

/** The backups of a module (or system, 0.21.0) that can be put back, newest first: [{ backup, version, at, files, sha256, mixed? }]. mixed: a swap before it hadn't gone in whole. */
export function moduleBackups(cfg, id, kind = "module") {
  let names; try { names = fs.readdirSync(path.join(cfg.dataDir, "module-backups")).filter(f => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const name = n.slice(0, -5), r = parseJson(fs.readFileSync(recordFile(cfg, name)));
      if (backupName(name) && r.id === id && (r.kind ?? "module") === kind && fs.existsSync(path.join(cfg.moduleBackupDir, name, `${kind}.json`))) out.push({ backup: name, version: r.version, at: r.at, files: Object.keys(r.files).length, sha256: folderSha(r.files), ...(r.mixed ? { mixed: true } : {}) });
    } catch { /* a damaged record: that backup can't be put back */ }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** A backup's files, checked against its fingerprint and read again one at a time as they go in: { files: [{ rel, sha, data() }], sha256 }. */
function readBackup(cfg, id, name, kind = "module") {
  if (!backupName(name)) throw new Error("That isn't a backup's name.");
  let rec; try { rec = parseJson(fs.readFileSync(recordFile(cfg, name))); } catch { throw new Error(`There is no fingerprint for a backup "${name}", so it can't be put back (backups made before 0.20.0 have none). restore: "list" shows those that can.`); }
  if (rec.id !== id || (rec.kind ?? "module") !== kind) throw new Error(`That backup is of "${rec.id}"${rec.id === id ? ` the ${rec.kind ?? "module"}` : ""}, not "${id}"${rec.id === id ? ` the ${kind}` : ""}.`);
  const dir = path.join(cfg.moduleBackupDir, name);
  if (!fs.existsSync(dir)) throw new Error(`The backup ${dir} is gone.`);
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} is a link, not a backup.`);
  const present = new Set(walk(dir)), wrong = Object.keys(rec.files).filter(f => !present.has(f)), files = [];
  for (const rel of present) {
    const read = () => fs.readFileSync(path.join(dir, ...rel.split("/"))), sha = Object.hasOwn(rec.files, rel) ? rec.files[rel] : null;
    if (sha256(read()) !== sha) wrong.push(rel);
    files.push({ rel, sha, data: () => { const d = read(); if (sha256(d) !== sha) throw new Error("it changed in the backup just now"); return d; } });
  }
  if (wrong.length) throw new Error(`The backup ${name} has changed since it was made (${wrong.slice(0, 5).join(", ")}), so it wasn't put back. Nothing was changed.`);
  return { files, sha256: folderSha(rec.files), mixed: !!rec.mixed };
}

/** Do a file step, trying again for a few seconds while something (a virus scanner, mostly) holds the file. */
function holding(f, budget) {
  for (;;) {
    try { return f(); } catch (e) {
      if (!["EBUSY", "EPERM", "EACCES"].includes(e.code) || budget.ms <= 0) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); budget.ms -= 250;
    }
  }
}

/** Put a package's files in its folder: back the old folder up with its fingerprint, write, clean and read everything back. The caller holds `swapping`.
    putBack: the folder is a failed install whose backup goes in again, so it isn't backed up itself. */
function place(cfg, { id, kind, target, cur, files, source, restore, wasMixed, clean, dryRun, tool, putBack = false }, log) {
  const label = kind === "module" ? id : `${kind}-${id}`;
  let next; try { next = parseJson(files.find(f => f.rel === `${kind}.json`)?.data() ?? Buffer.from("{}")); if (restore && !next.id) throw 0; } catch (e) { if (!restore) throw e; throw new Error(`That backup's ${kind}.json is broken or missing (it was made after a swap that failed): pick another. Nothing was changed.`); }
  if (next.id !== id) throw new Error(`That ${restore ? "backup" : "zip"} holds "${next.id}", not "${id}". Nothing was changed.`);
  /* a package that says persistentStorage keeps its own data in storage/: what is there now stays as it is, whatever goes in (0.21.0) */
  const stores = !!(cur.persistentStorage || next.persistentStorage), present = walk(target);
  if (stores) { const own = new Set(present.filter(x => /^storage\//i.test(x)).map(x => x.toLowerCase())); files = files.filter(f => !own.has(f.rel.toLowerCase())); }
  const keep = new Set(files.map(f => f.rel.toLowerCase()));
  const stale = present.filter(r => !keep.has(r.toLowerCase()) && !(stores && /^storage\//i.test(r)));
  /* a file whose name changes only in case: Windows would keep the old name, so it is removed before the new one is written */
  const byLower = new Map(present.map(r => [r.toLowerCase(), r]));
  const recased = files.map(f => byLower.get(f.rel.toLowerCase())).filter((old, i) => old && old !== files[i].rel);
  const report = { id, from: cur.version, to: next.version, ...source, files: files.length, stale: clean ? stale : [], kept: clean ? [] : stale };
  if (dryRun) return { ...report, dryRun: true, changed: false };

  const mixed = mixedFile(cfg, id, kind), wait = { ms: 6000 };
  let backup = null, backupSha = null;
  if (!putBack) {
    /* back up the whole folder first, and check the copy */
    fs.mkdirSync(cfg.moduleBackupDir, { recursive: true });
    backup = path.join(cfg.moduleBackupDir, `${stamp()}-${label}-${inName(cur.version)}`);
    for (let n = 2; fs.existsSync(backup); n++) backup = path.join(cfg.moduleBackupDir, `${stamp()}-${label}-${inName(cur.version)}-${n}`);
    fs.cpSync(target, backup, { recursive: true, errorOnExist: true, force: false });
    /* the backup is compared file by file by hash, not size (0.12.0) */
    const hashes = {}, short = present.filter(r => { try { hashes[r] = sha256(fs.readFileSync(path.join(backup, ...r.split("/")))); return hashes[r] !== sha256(fs.readFileSync(path.join(target, ...r.split("/")))); } catch { return true; } });
    if (short.length) throw new Error(`The backup in ${backup} doesn't match the folder (${short.slice(0, 5).join(", ")}). Nothing was changed.`);
    /* its fingerprint, so this backup can be put back later; without it the swap still goes on */
    try {
      const rec = { id, ...(kind === "module" ? {} : { kind }), version: cur.version ?? null, at: new Date().toISOString(), ...(fs.existsSync(mixed) ? { mixed: true } : {}), files: hashes };
      const f = recordFile(cfg, path.basename(backup)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(rec)); backupSha = folderSha(rec.files);
    } catch (e) { log("admin", `${tool} ${label}: the backup's fingerprint wasn't saved (${e.code || e.message})`); }
    log("admin", `${tool} ${label}: backup ${backup}`);
  }

  try { fs.writeFileSync(mixed, ""); } catch { /* only a label for the next backup */ }
  /* write every file over the old one (Copy-Item -Force style), then take away what the release no longer has */
  const failed = [], matches = f => { try { return sha256(fs.readFileSync(path.join(target, ...f.rel.split("/")))) === f.sha; } catch { return false; } };
  /* a file of the old version stands where the new one has a folder, or (putting back) the other way round */
  const above = rel => rel.toLowerCase().split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"));
  const folders = new Set(files.flatMap(f => above(f.rel)));
  const clash = clean ? stale.filter(o => folders.has(o.toLowerCase()) || (putBack && above(o).some(d => keep.has(d)))) : [];
  for (const old of [...recased, ...clash]) { try { fs.unlinkSync(path.join(target, ...old.split("/"))); } catch (e) { failed.push({ file: old, error: `not renamed: ${e.code || e.message}` }); } }
  if (putBack) { try { removeEmptyDirs(target); } catch { /* the write says it */ } }
  for (const f of files) {
    const dest = path.join(target, ...f.rel.split("/"));
    if (!dest.startsWith(target + path.sep)) { failed.push({ file: f.rel, error: "outside the folder" }); continue; }
    try { if (matches(f)) continue; fs.mkdirSync(path.dirname(dest), { recursive: true }); holding(() => fs.writeFileSync(dest, f.data()), wait); } catch (e) { failed.push({ file: f.rel, error: e.code || e.message }); }
  }
  const removed = clash.filter(o => !failed.some(f => f.file === o));
  if (clean && !failed.length) {
    for (const r of stale.filter(x => !clash.includes(x))) { try { holding(() => fs.unlinkSync(path.join(target, ...r.split("/"))), wait); removed.push(r); } catch (e) { failed.push({ file: r, error: `not removed: ${e.code || e.message}` }); } }
    try { removeEmptyDirs(target); } catch { /* an empty folder left behind is harmless */ }
  }

  /* read every file back and compare it with the zip by its hash */
  const mismatched = [];
  for (const f of files) { if (!matches(f)) mismatched.push(f.rel); }
  const ok = !failed.length && !mismatched.length;
  if (ok && !wasMixed) { try { fs.rmSync(mixed, { force: true }); } catch { /* only a label */ } }
  log("admin", `${tool} ${label}: ${cur.version} -> ${next.version}, ${files.length - mismatched.length}/${files.length} files match the ${restore ? `backup ${restore}` : "zip"}${removed.length ? `, ${removed.length} removed` : ""}${ok ? "" : ", NOT CLEAN"}`);
  /* a folder whose manifest was broken can't be put back, so no undo is offered for it */
  const undo = backupSha && !cur.broken ? { restore: path.basename(backup), sha256: backupSha } : null;
  return { ...report, changed: true, ok, ...(wasMixed ? { mixed: true } : {}), backup, undo, verified: files.length - mismatched.length, mismatched, removed, failed,
    next: ok ? (wasMixed ? "This backup was taken after a swap that hadn't gone in whole, so the folder may be a mix of two versions. " : "") + "Pages load the new files when they reload; Foundry lists the new version after the world is relaunched (world_switch with relaunch: true)."
      : `Some files didn't go in. The old folder is in ${backup}; ${undo ? `put it back with ${tool} (undo has the arguments)` : cur.broken ? "it was already broken, so put another backup back (restore: \"list\" shows them)" : "the bridge can't put it back, because its fingerprint wasn't saved: copy it back by hand"}, or try again.` };
}

let swapping = false;
export const isSwapping = () => swapping;

/**
 * Put a release of an installed module in place of its folder.
 * args: id; manifest (default: the installed module.json's manifest) or zip (a zip's address); sha256 (the zip's expected hash);
 * restore (instead of a download: the name of one of the bridge's own backups of it, or "list" to see them; sha256 is then that backup's);
 * clean (remove files the release doesn't have, default true); dryRun (check and report, change nothing).
 */
export async function swapModule(cfg, { id, manifest, zip, restore, sha256: want, clean = true, dryRun = false }, log = () => {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) throw new Error("That isn't a module id.");
  const allowed = url => typeof url === "string" && allowedSource(url, cfg.swapSources);
  const sources = (cfg.swapSources ?? []).join(", ") || "none: add swapSources to config.json";
  const modulesDir = path.join(cfg.foundryDataPath, "modules"), target = path.join(modulesDir, id);
  /* a swap that failed partway can leave a broken or missing module.json: putting a backup back must still work then */
  if (!fs.existsSync(restore ? target : path.join(target, "module.json"))) throw new Error(`No module "${id}" is installed in ${modulesDir} (module_swap only replaces installed modules).`);
  const real = fs.realpathSync.native(target), same = process.platform === "win32" ? real.toLowerCase() === path.resolve(target).toLowerCase() : real === path.resolve(target);
  if (fs.lstatSync(target).isSymbolicLink() || !same) throw new Error(`${target} is a link (to ${real}); module_swap only works on a plain folder.`);
  let cur; try { cur = parseJson(fs.readFileSync(path.join(target, "module.json"))); } catch (e) { if (!restore) throw e; cur = { version: "unknown", broken: true }; }
  if (restore === "list") return { id, installed: cur.version, backups: moduleBackups(cfg, id), changed: false };
  if (swapping) throw new Error("Another module swap is running; try again when it ends.");
  swapping = true;
  try {
    let files, source, wasMixed = false;
    if (restore) {
      const b = readBackup(cfg, id, restore);
      if ((want || !dryRun) && String(want ?? "").toLowerCase() !== b.sha256) throw new Error(want ? `That backup's sha256 is ${b.sha256}, not the ${want} asked for. Nothing was changed.` : "Give the backup's sha256 (restore: \"list\" or a dryRun shows it).");
      files = b.files; wasMixed = b.mixed; source = { restored: restore, sha256: b.sha256, ...(b.mixed ? { mixed: true } : {}) };
    } else {
      let zipUrl = zip, manifestUrl = null, manifestVersion = null;
      if (!zipUrl) {
        manifestUrl = manifest || cur.manifest;
        /* only the module's own repo, from main or a release (0.12.0): a zip elsewhere under the same account doesn't qualify */
        if (manifestUrl && cur.manifest && !sameHome(manifestUrl, cur.manifest)) throw new Error(`The manifest ${JSON.stringify(manifestUrl)} isn't from ${id}'s own repo's main branch (${cur.manifest}).`);
        if (!allowed(manifestUrl)) throw new Error(`The manifest ${manifestUrl ? JSON.stringify(manifestUrl) : "(none in the installed module.json)"} isn't from an allowed source (${sources}).`);
        const man = parseJson(await download(new URL(manifestUrl).href, { maxBytes: 1024 * 1024 }));
        if (man.id !== id) throw new Error(`That manifest is for "${man.id}", not "${id}".`);
        zipUrl = man.download; manifestVersion = man.version ?? null;
      }
      if (!allowed(zipUrl)) throw new Error(`The zip ${JSON.stringify(zipUrl)} isn't from an allowed source (${sources}).`);
      if (cur.manifest && !sameHome(zipUrl, cur.manifest)) throw new Error(`The zip ${JSON.stringify(zipUrl)} isn't from ${id}'s own repo's main branch or releases.`);
      /* the zip's hash is required (0.12.0): only the exact zip named is installed; a dry run says what it is */
      if (!dryRun && !/^[0-9a-fA-F]{64}$/.test(String(want ?? ""))) throw new Error("Give the zip's sha256 (a dryRun shows it): module_swap installs only the exact zip named.");
      zipUrl = new URL(zipUrl).href;
      const buf = await download(zipUrl, { timeoutMs: 120000 });
      const zipSha = sha256(buf);
      if (want && want.toLowerCase() !== zipSha) throw new Error(`The zip's sha256 is ${zipSha}, not the ${want} asked for. Nothing was changed.`);
      const all = readZip(buf), root = moduleRoot(all);
      files = all.filter(f => f.name.startsWith(root)).map(f => ({ rel: f.name.slice(root.length), sha: sha256(f.data), data: () => f.data }));
      source = { manifestVersion, zip: { url: zipUrl, sha256: zipSha, bytes: buf.length } };
    }
    return place(cfg, { id, kind: "module", target, cur, files, source, restore, wasMixed, clean, dryRun, tool: "module_swap" }, log);
  } finally { swapping = false; }
}

/* ---------- other makers' packages (0.21.0, the owner's OK 2026-12-23: "From now on, hands-free") ----------
   module_swap installs only from swapSources. package_update brings a module or game system that is ALREADY installed to its maker's newest
   release, the way Foundry's own Update button does: the address is always the `manifest` in the package's installed manifest file, never one a caller
   gives, and the zip is the one that manifest names. The caller names the zip's sha256 (from a dry run), so only what was looked at goes in. */
const KINDS = ["system", "module"];
const PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const LIMITS = { zip: 600 * 1024 * 1024, unpacked: { maxBytes: 1500 * 1024 * 1024, maxFiles: 40000 } };

/** Whether an address may be fetched for a package: https at a public name (no number addresses, no names of this network); updateTestOrigins is for tests. */
export function publicAddress(url, testOrigins = []) {
  let u; try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  if ((testOrigins ?? []).includes(u.origin)) return true;
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  return u.protocol === "https:" && (u.port === "" || u.port === "443") && /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(h) && !/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h);
}

/** An address as it may be shown or logged: no user, password or query, which can hold a key. */
const shown = url => { try { const u = new URL(url); return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 200); } catch { return "an address that can't be read"; } };

/** Fetch from a package maker's host: every redirect (at most six) must be a public address too; read in pieces up to maxBytes. */
async function fetchPublic(cfg, url, { timeoutMs = 10000, maxBytes = 5 * 1024 * 1024 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let u = url, r;
  for (let hop = 0; ; hop++) {
    if (!publicAddress(u, cfg.updateTestOrigins)) throw new Error(`${hop ? `${shown(url)} redirects to ` : ""}${shown(u)}${hop ? ", which" : ""} isn't a public https address, so the bridge doesn't fetch it.`);
    r = await fetch(u, { signal, redirect: "manual", headers: { "cache-control": "no-cache", "user-agent": "foundry-claude-bridge" } });
    if (r.status < 300 || r.status >= 400) break;
    await r.body?.cancel().catch(() => {});
    if (hop >= 6) throw new Error(`${shown(url)} redirects too many times.`);
    try { u = new URL(r.headers.get("location") ?? "", u).href; } catch { throw new Error(`${shown(url)} redirects to no address.`); }
  }
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`${shown(url)} answered ${r.status}.`); }
  const parts = []; let n = 0;
  for await (const chunk of r.body ?? []) { n += chunk.length; if (n > maxBytes) throw new Error(`${shown(url)} is larger than ${Math.round(maxBytes / 1048576)} MB.`); parts.push(Buffer.from(chunk)); }
  return Buffer.concat(parts);
}

const same = (a, b) => String(a ?? "").replace(/^v/i, "") === String(b ?? "").replace(/^v/i, "");
/** Whether version v is past a compatibility maximum: "14" allows every 14.x. */
const list = x => Array.isArray(x) ? x : [];
const past = (v, max) => { const n = String(max).split(".").length; return newer(String(v).split(".").slice(0, n).join("."), max); };

/** Why a manifest can't run here, in words: Foundry's core version, and the installed (or about to be installed) systems it names. */
export function unsupported(man, { core, systems = {}, ids = null }) {
  const out = [], c = man.compatibility ?? {};
  if (core && c.minimum && newer(c.minimum, core)) out.push(`needs Foundry ${c.minimum} or later (this is ${core})`);
  if (core && c.maximum && past(core, c.maximum)) out.push(`says it only runs up to Foundry ${c.maximum} (this is ${core})`);
  const named = list(man.relationships?.systems).filter(x => x?.id && systems[x.id]);
  for (const x of named) {
    if (x.compatibility?.minimum && newer(x.compatibility.minimum, systems[x.id])) out.push(`needs ${x.id} ${x.compatibility.minimum} or later (${systems[x.id]} is installed)`);
    if (x.compatibility?.maximum && past(systems[x.id], x.compatibility.maximum)) out.push(`says it only runs up to ${x.id} ${x.compatibility.maximum} (${systems[x.id]} is installed)`);
  }
  const missing = ids ? list(man.relationships?.requires).map(x => x?.id).filter(x => x && !ids.has(x)) : [];
  if (missing.length) out.push(`needs ${missing.join(", ")}, which ${missing.length > 1 ? "aren't" : "isn't"} installed`);
  return out;
}

/** Every module and system installed, from their manifest files: [{ kind, id, version, manifest, ... }]. */
export function installedPackages(cfg) {
  const out = [];
  for (const kind of KINDS) {
    const dir = path.join(cfg.foundryDataPath, `${kind}s`);
    let names; try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names.sort()) {
      const f = path.join(dir, n, `${kind}.json`); if (!fs.existsSync(f)) continue;
      try { const m = parseJson(fs.readFileSync(f)); if (m.id !== n) throw new Error(`its ${kind}.json says it is "${m.id}"`); out.push({ kind, id: n, version: String(m.version), manifest: m.manifest || null, protected: !!m.protected, cur: m, ...(fs.existsSync(mixedFile(cfg, n, kind)) ? { mixed: true } : {}) }); }
      catch (e) { out.push({ kind, id: n, version: null, error: `its ${kind}.json can't be used: ${e.message}` }); }
    }
  }
  return out;
}

/** The newest manifest of an installed package, from its own maker's address. Its download must be a public address, and the owner's own modules keep module_swap's rule (0.12.0). */
async function newestManifest(cfg, p) {
  if (p.error) throw new Error(p.error);
  if (p.protected) throw new Error("it is a paid (protected) package, which only Foundry's setup page can update");
  if (!p.manifest) throw new Error(`its ${p.kind}.json names no manifest address`);
  let man; const buf = await fetchPublic(cfg, p.manifest);
  try { man = parseJson(buf); } catch { throw new Error(`${shown(p.manifest)} isn't a manifest`); }
  if (man?.id !== p.id) throw new Error(`${shown(p.manifest)} is for "${man?.id}", not "${p.id}"`);
  if (!man.version || typeof man.download !== "string") throw new Error(`${shown(p.manifest)} names no version or no download`);
  if (!publicAddress(man.download, cfg.updateTestOrigins)) throw new Error(`its download ${shown(man.download)} isn't a public https address`);
  if (allowedSource(p.manifest, cfg.swapSources) && !sameHome(man.download, p.manifest)) throw new Error(`its download isn't from its own repo's main branch or releases`);
  return man;
}

/** Whether version a is older than b: number parts first, and at the same numbers a beta (1.2.0-beta1) before the release. "1.2.3b" counts as 1.2.3. */
export function olderVersion(a, b) {
  const cut = v => { const m = String(v ?? "").trim().replace(/^v/i, "").match(/^([\d.]*\d)?(.*)$/); return { n: (m[1] ?? "").split(".").map(Number), pre: /^[-_. ]?(alpha|beta|rc|pre|dev|test)/i.test(m[2]), rest: m[2] }; };
  const x = cut(a), y = cut(b);
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) { const d = (x.n[i] ?? 0) - (y.n[i] ?? 0); if (d) return d < 0; }
  if (x.pre !== y.pre) return x.pre;
  return x.rest !== y.rest && x.rest.localeCompare(y.rest, "en", { numeric: true }) < 0;
}
const isOlder = (man, p) => olderVersion(man.version, p.version);

/** The game system of a world when its folder may be half one version and half another ({ id, backup }), else null. */
export function halfSystem(cfg, worldId) {
  const id = new FoundryAdmin(cfg).find(worldId)?.system;
  if (!id || !fs.existsSync(mixedFile(cfg, id, "system"))) return null;
  return { id, backup: moduleBackups(cfg, id, "system").find(b => !b.mixed)?.backup ?? null };
}

/** What is new: every installed package against its maker's newest manifest. Reads only. */
export async function checkPackages(cfg, core) {
  const all = installedPackages(cfg), updates = [], unchecked = [], systems = Object.fromEntries(all.filter(p => p.kind === "system" && p.version).map(p => [p.id, p.version]));
  const ids = new Set(all.map(p => p.id));
  let i = 0, current = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < all.length) {
      const p = all[i++];
      try {
        const m = await newestManifest(cfg, p);
        if (same(m.version, p.version) && !p.mixed) {
          /* an address that names the installed version itself never tells of a newer one */
          if (p.version.length > 2 && new URL(p.manifest).pathname.split("/").some(x => same(x, p.version))) throw new Error(`its manifest address names version ${p.version} itself, so it can't say whether there is a newer one`);
          current++; continue;
        }
        const why = [...(isOlder(m, p) ? [`is older than the installed ${p.version}`] : []), ...unsupported(m, { core, systems, ids })];
        /* a new game system can leave installed modules behind: the ones whose own manifests say so */
        const behind = p.kind === "system" ? all.filter(x => x.kind === "module" && x.cur && unsupported(x.cur, { systems: { [p.id]: String(m.version) } }).length).map(x => x.id) : [];
        updates.push({ kind: p.kind, id: p.id, from: p.version, to: String(m.version), ...(p.mixed ? { halfInstalled: true } : {}), ...(why.length ? { unsupported: why } : {}),
          compatibility: m.compatibility ?? null, notes: m.changelog || m.url || null, ...(behind.length ? { modulesNotReadyForIt: behind } : {}), ...(m.manifest && m.manifest !== p.manifest ? { newManifestAddress: shown(m.manifest) } : {}) });
      } catch (e) { unchecked.push({ kind: p.kind, id: p.id, version: p.version, why: e.message }); }
    }
  }));
  const by = (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id);
  return { core: core ?? null, installed: all.length, current, updates: updates.sort(by), unchecked: unchecked.sort(by) };
}

const TOTAL_ZIPS = 1500 * 1024 * 1024;   /* the packed zips of one run stay in memory until they are put in */

/** Why the disk can't hold a run, in words, or null: each old folder's backup, and the new files beside the old ones. */
function noRoom(cfg, out) {
  const need = Math.round(out.reduce((n, p) => n + (p.oldBytes ?? 0) + (p.newBytes ?? 0), 0) / 1048576) + 1024;
  const free = [cfg.moduleBackupDir, cfg.foundryDataPath].map(freeMBAt).filter(x => x != null);
  return free.length && Math.min(...free) < need ? `this needs about ${need} MB free (the old versions are kept as backups in ${cfg.moduleBackupDir}), and there are ${Math.min(...free)} MB` : null;
}

/**
 * Get packages ready while the world still runs: download and check each zip (or a backup, with restore). Changes nothing.
 * wanted: [{ id, kind = "module", sha256, restore }]. Answers [{ kind, id, from, to, sha256, install() }]; install() runs with no world open.
 */
export async function preparePackages(cfg, wanted, { core, dryRun = false } = {}, log = () => {}) {
  const all = installedPackages(cfg), out = [], keys = new Set(); let held = 0; const ids = new Set(all.map(p => p.id));
  const systems = Object.fromEntries(all.filter(p => p.kind === "system" && p.version).map(p => [p.id, p.version]));
  for (const w of [...wanted].sort((a, b) => KINDS.indexOf(a.kind ?? "module") - KINDS.indexOf(b.kind ?? "module"))) {   /* a system first: the modules are then judged against its new version */
    const kind = w.kind ?? "module", id = w.id, name = kind === "module" ? id : `${kind} ${id}`;
    try {
      if (!KINDS.includes(kind) || !PACKAGE_ID.test(id)) throw new Error("that isn't a package id");
      if (keys.has(`${kind} ${id}`)) throw new Error("it is named twice"); keys.add(`${kind} ${id}`);
      const p = all.find(x => x.kind === kind && x.id === id), target = path.join(cfg.foundryDataPath, `${kind}s`, id);
      if (!p && !(w.restore && fs.existsSync(target))) throw new Error(`no ${kind} "${id}" is installed (package_update only updates what is installed)`);
      const real = fs.realpathSync.native(target), plain = process.platform === "win32" ? real.toLowerCase() === path.resolve(target).toLowerCase() : real === path.resolve(target);
      if (fs.lstatSync(target).isSymbolicLink() || !plain) throw new Error(`${target} is a link; the bridge only replaces plain folders`);
      const want = String(w.sha256 ?? "").toLowerCase(), cur = p?.cur ?? { version: "unknown", broken: true };
      if (!dryRun && !/^[0-9a-f]{64}$/.test(want)) throw new Error("give its sha256 (a dryRun shows it)");
      const put = (files, source, extra = {}) => { swapping = true; try { return place(cfg, { id, kind, target, cur, files, source, clean: true, dryRun: false, tool: "package_update", ...extra }, log); } finally { swapping = false; } };
      if (w.restore) {
        const b = readBackup(cfg, id, w.restore, kind);
        if (want ? want !== b.sha256 : !dryRun) throw new Error(`that backup's sha256 is ${b.sha256}, not the one asked for`);
        const to = parseJson(b.files.find(f => f.rel === `${kind}.json`)?.data() ?? Buffer.from("{}")).version ?? "unknown";
        if (kind === "system") systems[id] = to;
        out.push({ kind, id, from: cur.version, to, restore: w.restore, sha256: b.sha256, files: b.files.length, oldBytes: folderBytes(target), newBytes: folderBytes(path.join(cfg.moduleBackupDir, w.restore)), install: () => put(readBackup(cfg, id, w.restore, kind).files, { restored: w.restore, sha256: b.sha256 }, { restore: w.restore, wasMixed: b.mixed }) });
        continue;
      }
      const man = await newestManifest(cfg, p), why = [...(isOlder(man, p) ? [`is older than the installed ${p.version} (restore puts an older one back)`] : []), ...unsupported(man, { core, systems, ids })];
      if (why.length) throw new Error(`${man.version} ${why.join(" and ")}`);
      const buf = await fetchPublic(cfg, man.download, { timeoutMs: 600000, maxBytes: LIMITS.zip }), sha = sha256(buf);
      if (want && want !== sha) throw new Error(`the zip's sha256 is ${sha}, not the ${want} asked for (a newer release, or a changed one: do a dryRun again)`);
      if ((held += dryRun ? 0 : buf.length) > TOTAL_ZIPS) throw new Error("the zips of this run come to more than 1500 MB: do it in two runs");
      const open = () => { const z = readZip(buf, LIMITS.unpacked), root = moduleRoot(z, `${kind}.json`); return z.filter(f => f.name.startsWith(root)).map(f => ({ rel: f.name.slice(root.length), sha: sha256(f.data), data: () => f.data })); };
      /* opened once now, so a damaged or wrong zip is refused before the world closes, and again at the install (only the packed zip is kept in memory) */
      const files = open(), next = parseJson(files.find(f => f.rel === `${kind}.json`).data());
      if (next.id !== id) throw new Error(`the zip holds "${next.id}"`);
      if (!same(next.version, man.version)) throw new Error(`the zip holds version ${next.version}, but its manifest says ${man.version}`);
      if (kind === "system") systems[id] = String(next.version);
      out.push({ kind, id, from: cur.version, to: String(next.version), sha256: sha, bytes: buf.length, oldBytes: folderBytes(target), newBytes: files.reduce((n, f) => n + f.data().length, 0), files: files.length, download: shown(man.download), ...(next.manifest && next.manifest !== p.manifest ? { newManifestAddress: shown(next.manifest) } : {}),
        install: () => put(open(), { zip: { url: man.download, sha256: sha, bytes: buf.length } }) });
    } catch (e) { if (!dryRun) throw new Error(`Not updating anything: ${name}: ${e.message}.`); out.push({ kind, id, error: e.message }); }
  }
  const room = dryRun ? null : noRoom(cfg, out);
  if (room) throw new Error(`Not updating anything: ${room}.`);
  return out;
}

/** Put the version before an install back from its backup, with no world open. Answers whether it is whole again; never throws. */
export function putBack(cfg, { kind, id, to, undo }, log = () => {}) {
  if (swapping) return false;
  swapping = true;
  try {
    const b = readBackup(cfg, id, undo.restore, kind), target = path.join(cfg.foundryDataPath, `${kind}s`, id);
    return place(cfg, { id, kind, target, cur: { version: `${to}, partly` }, files: b.files, source: {}, restore: undo.restore, wasMixed: b.mixed, clean: true, dryRun: false, tool: "package_update", putBack: true }, log).ok && !b.mixed;
  } catch (e) { log("admin", `package_update ${id}: not put back (${e.message})`); return false; } finally { swapping = false; }
}

/** Put prepared packages in, one by one, with no world open. One that doesn't go in whole is put back from its backup, and the rest are left. Never throws. */
export function installPrepared(cfg, prepared, log = () => {}) {
  const done = []; let stop = false;
  for (const p of prepared) {
    const what = { kind: p.kind, id: p.id, from: p.from, to: p.to };
    if (stop) { done.push({ ...what, ok: false, skipped: true, error: "left as it was, because one before it failed" }); continue; }
    if (swapping) { done.push({ ...what, ok: false, error: "a module swap was running; nothing was changed" }); stop = true; continue; }
    let r = null, error = null;
    try { r = p.install(); } catch (e) { error = e.message; }
    if (r?.ok) { done.push({ ...what, ok: true, files: r.files, verified: r.verified, removed: r.removed.length, ...(r.mixed ? { mixed: true, note: "This backup was made of a folder that may already have been a mix of two versions: put a release in, or an older backup." } : {}), backup: r.backup, undo: r.undo ? { id: p.id, kind: p.kind, ...r.undo } : null,
      ...(p.kind === "system" && r.undo ? { undoNote: "Once a world has run on the new version its data is migrated: going back also needs that world's Foundry backup." } : {}) }); continue; }
    stop = true;
    if (!r) { done.push({ ...what, ok: false, error }); continue; }   /* place() throws only before its first write */
    const back = r.undo ? putBack(cfg, { ...what, undo: r.undo }, log) : false;   /* false too when what went back was itself a mix */
    done.push({ ...what, ok: false, error: `not every file went in (${[...r.failed.map(f => `${f.file}: ${f.error}`), ...r.mismatched].slice(0, 5).join("; ")})`, putBack: back, backup: r.backup, ...(back ? {} : { mixed: true, note: `The folder may be a mix of two versions; the old one is in ${r.backup}.` }) });
  }
  return done;
}

/* ---------- Foundry's own setup routes ---------- */

/** The admin password, read from its file now. Windows PowerShell may save it as UTF-16 or with a BOM; only line ends are trimmed. */
export function readAdminPassword(cfg, { optional = false } = {}) {
  const file = path.resolve(ROOT, cfg.adminPasswordFile);
  let buf;
  try { buf = fs.readFileSync(file); } catch { if (optional) return null; throw new Error(`The admin password file ${file} can't be read.`); }
  let text;
  if (buf[0] === 0xFF && buf[1] === 0xFE) text = buf.subarray(2).toString("utf16le");
  else if (buf[0] === 0xFE && buf[1] === 0xFF) { const b = Buffer.from(buf.subarray(2)); b.swap16(); text = b.toString("utf16le"); }
  else text = buf.toString("utf8");
  text = text.replace(/^\uFEFF/, "").replace(/[\r\n]+$/, "");
  if (!text) throw new Error(`The admin password file ${file} is empty.`);
  if (text.includes("\uFFFD")) throw new Error(`The admin password file ${file} isn't UTF-8 or UTF-16 text: save it again as UTF-8.`);
  return text;
}

/** Bytes in a folder and everything under it (links not followed). */
export function folderBytes(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += folderBytes(p); else if (e.isFile()) { try { n += fs.statSync(p).size; } catch { /* gone meanwhile */ } }
  }
  return n;
}

/** Free megabytes on the disk holding dir (or its nearest existing parent); null if unknown. */
export function freeMBAt(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) { const up = path.dirname(d); if (up === d) return null; d = up; }
  try { const s = fs.statfsSync(d); return Math.floor(Number(s.bavail) * Number(s.bsize) / 1048576); } catch { return null; }
}

/** Newer version test for dotted numbers ("14.371" > "13.351"). */
export function newer(a, b) {
  const pa = String(a ?? "").split("."), pb = String(b ?? "").split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const x = Number(pa[i] ?? 0), y = Number(pb[i] ?? 0); if (x !== y) return x > y; }
  return false;
}

export class FoundryAdmin {
  constructor(cfg) { this.cfg = cfg; this.base = cfg.foundryUrl.replace(/\/+$/, ""); this.jar = new Map(); }

  /** The worlds installed, from their world.json files. */
  worlds() {
    const dir = path.join(this.cfg.foundryDataPath, "worlds");
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); }
    catch { throw new Error(`Foundry's worlds folder ${dir} can't be read: set foundryDataPath in config.json.`); }
    const out = [];
    for (const n of names) {
      try {
        const w = parseJson(fs.readFileSync(path.join(dir, n, "world.json")));
        out.push({ id: w.id ?? n, title: w.title ?? n, system: w.system ?? null, coreVersion: w.coreVersion ?? w.compatibility?.verified ?? null });
      } catch { /* not a world */ }
    }
    return out;
  }

  /** World folders whose world.json is there but can't be read: worlds() leaves them out. */
  unreadable() {
    const dir = path.join(this.cfg.foundryDataPath, "worlds");
    return fs.readdirSync(dir).filter(n => { const f = path.join(dir, n, "world.json"); if (!fs.existsSync(f)) return false; try { parseJson(fs.readFileSync(f)); return false; } catch { return true; } });
  }

  find(name) {
    const all = this.worlds(), k = String(name).trim().toLowerCase();
    return all.find(w => w.id.toLowerCase() === k) ?? all.find(w => w.title.toLowerCase() === k) ?? null;
  }

  async status(ms = 10000) {
    const r = await fetch(this.base + "/api/status", { signal: AbortSignal.timeout(Math.max(1000, Math.min(10000, ms))) });
    if (!r.ok) throw new Error(`Foundry's status answered ${r.status}.`);
    return r.json();
  }

  async http(method, route, { form, json, timeoutMs = 30000 } = {}) {
    const headers = { "user-agent": "foundry-claude-bridge" };
    /* Foundry 14 refuses (400, before any handler runs) a POST whose Origin isn't its own address, and a request with no Origin and no
       Sec-Fetch-Site at all, which is what Node's fetch sends: this is why every setup sign-in up to 0.16.1 failed. Its own address is
       req.protocol://req.host, i.e. foundryUrl's origin for a direct loopback request. */
    if (method !== "GET" && method !== "HEAD") headers.origin = new URL(this.base).origin;
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    let body;
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    if (json) { headers["content-type"] = "application/json"; body = JSON.stringify(json); }
    const r = await fetch(this.base + route, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(";"); const i = kv.indexOf("="); if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
    return r;
  }

  /** Try f about once a second until it answers something truthy or ms have passed; it always tries at least once. */
  async until(f, ms) { const t0 = Date.now(); do { /* each try may run past ms by its own time limit */ try { const v = await f(); if (v) return v; } catch (e) { if (e.foundry) throw e; /* else Foundry between states */ } if (Date.now() - t0 >= ms) break; await new Promise(r => setTimeout(r, 1000)); } while (Date.now() - t0 < ms); return null; }

  /** Return Foundry to its setup screen (the join page's Return to Setup, with the admin password). */
  async shutdown(pw, ms = 30000) {
    if (!this.jar.size) await this.http("GET", "/join", { timeoutMs: 10000 });
    const r = await this.http("POST", "/setup", { form: { action: "worldShutdown", adminPassword: pw }, timeoutMs: 15000 });
    const s = await this.until(async () => { const st = await this.status(5000); return st.active ? null : st; }, Math.max(5000, ms));
    if (!s) throw new Error(`Foundry didn't return to its setup screen (it answered ${r.status}${r.headers.get("location") ? " to " + r.headers.get("location") : ""}; is the admin password in the file right?).`);
    return s;
  }

  /** Sign in to the setup screen as the administrator. */
  async auth(pw) {
    await this.http("GET", "/auth", { timeoutMs: 10000 });
    /* the setup page's own form: adminPassword and the button's action, urlencoded; never adminUsername (Foundry compares it with its
       configured name, null here, so even an empty one fails). Success is a redirect to /setup; a wrong password re-renders with 401. */
    const p = await this.http("POST", "/auth", { form: { adminPassword: pw, action: "adminAuth" }, timeoutMs: 10000 });
    await p.arrayBuffer().catch(() => null);
    const why = p.status === 401 ? "Foundry refused the admin password in the file (401; check it for a stray space or quote)."
      : p.status === 429 ? `Foundry is refusing setup sign-ins for a while after too many failed ones (429${p.headers.get("retry-after") ? `, retry after ${p.headers.get("retry-after")} s` : ""}).`
      : p.status === 400 ? "Foundry refused the bridge's sign-in request before checking the password (400: its origin check)."
      : p.status === 405 ? "This Foundry signs administrators in from outside (externalAdminAuth), so the password file can't be used (405)."
      : null;
    if (why) throw Object.assign(new Error(why), { status: p.status });
    const r = await this.http("GET", "/setup", { timeoutMs: 10000 });
    await r.arrayBuffer().catch(() => null);
    if (r.status !== 200) throw Object.assign(new Error(`Foundry didn't open its setup page after the sign-in (sign-in ${p.status}, setup ${r.status}${r.headers.get("location") ? " to " + r.headers.get("location") : ""}).`), { status: r.status });
  }

  /**
   * Foundry's own world backup, as the setup page makes it before a migration (signed in, no world running): POST /setup createBackup,
   * which answers at once and writes Backups/worlds/<id>/<backupId>.bak; the .json beside it is written only when the backup is complete
   * (an error removes the .bak and writes no .json), so that file is the done signal. Answers { id, size, seconds }.
   */
  async backup(worldId, ms, note = "Before a migration, by the Foundry bridge's world_switch") {
    const t0 = Date.now(), d = new Date(t0);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const id = `world.${worldId}.${day}.${t0}`, dir = path.join(this.cfg.foundryBackupsPath, "worlds", worldId), done = path.join(dir, `${id}.json`);
    const r = await this.http("POST", "/setup", { json: { action: "createBackup", backups: [{ type: "world", packageId: worldId, note, id }] }, timeoutMs: 15000 });
    const t = await r.text().catch(() => ""); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
    if (r.status !== 200 || j?.error) throw new Error(`Foundry wouldn't back up ${worldId}: ${j?.error ?? `it answered ${r.status}`}.`);
    /* the .bak appears at once and grows; it vanishing without a .json means Foundry's backup failed (it reports why only on its socket) */
    const bak = path.join(dir, `${id}.bak`); let seen = false;
    const m = await this.until(async () => {
      try { return JSON.parse(fs.readFileSync(done, "utf8")); } catch { /* not finished */ }
      if (fs.existsSync(bak)) { seen = true; return null; }
      if (fs.existsSync(done)) return null;   /* the .json is being written */
      if (seen) throw Object.assign(new Error(`Foundry's backup of ${worldId} failed (its file was removed unfinished).`), { foundry: true });
      if (Date.now() - t0 > 60000) throw Object.assign(new Error(`Foundry's backup of ${worldId} never started or failed at once: no ${bak} after 60 s (is foundryBackupsPath ${this.cfg.foundryBackupsPath} right?).`), { foundry: true });
      return null;
    }, ms);
    if (!m) throw new Error(`Foundry's backup of ${worldId} wasn't finished after ${Math.round(ms / 1000)} s (no ${done}); it may still be writing. Wait until that file appears, then call again with backup: false.`);
    return { id, size: m.size ?? null, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  }

  /** Launch a world and wait until Foundry says it is running. */
  async launch(id, ms) {
    const post = this.http("POST", "/setup", { json: { action: "launchWorld", world: id }, timeoutMs: ms }).then(async r => {
      const t = await r.text().catch(() => ""); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
      return { status: r.status, error: j?.error ?? (r.status >= 300 ? `Foundry answered ${r.status}${r.headers.get("location") ? " (to " + r.headers.get("location") + ")" : ""}` : null) };
    }).catch(e => ({ status: 0, error: null, thrown: e.message }));
    let answered = null; post.then(a => { answered = a; });
    const s = await this.until(async () => {
      if (answered?.error) throw Object.assign(new Error(answered.error), { foundry: true });
      const st = await this.status(5000); return st.active && st.world === id ? st : null;
    }, ms).catch(e => { if (e.foundry) throw new Error(`Foundry couldn't launch ${id}: ${e.message}`); throw e; });
    if (!s) { const a = answered?.error ? ` (${answered.error})` : answered?.thrown ? ` (the request: ${answered.thrown})` : ""; throw new Error(`${id} didn't come up in ${Math.round(ms / 1000)} s${a}.`); }
    return s;
  }
}

/* ---------- has the old world really closed, and did the new one open? (0.19.0) ----------
   Foundry's /api/status drops the world as soon as it is asked to shut down, while its databases are still closing. A world launched then
   comes up with databases that say "Database is not open" (seen live 2026-12-22: the world ran, its actors couldn't be read, and the switch
   was called good). Both questions are answered from files, reading only. */

/** The LOCK files of every database Foundry may have open: each world's own (data/ and its compendiums) and the compendiums of the systems and
    modules. All of them, because Foundry's closing ends with a sweep that closes whatever is open at that moment, so the last one counts, and
    because the world being closed can't be named once no world runs. [{ name, file }] */
export function databaseLocks(cfg) {
  const out = [], data = cfg.foundryDataPath, dirs = d => { try { return fs.readdirSync(d).filter(n => { try { return fs.statSync(path.join(d, n)).isDirectory(); } catch { return false; } }); } catch { return []; } };   /* a linked folder counts */
  const packs = (kind, id) => {
    let m; try { m = parseJson(fs.readFileSync(path.join(data, `${kind}s`, id, `${kind}.json`))); } catch { return; }
    for (const p of Array.isArray(m.packs) ? m.packs : []) {
      const rel = String(p?.path || (p?.name ? `packs/${p.name}` : "")).replace(/\.db$/, "");
      if (rel) out.push({ name: `${id}/${path.basename(rel)}`, file: path.join(data, `${kind}s`, id, rel, "LOCK") });
    }
  };
  for (const id of dirs(path.join(data, "worlds"))) {
    for (const n of dirs(path.join(data, "worlds", id, "data"))) out.push({ name: `${id}/${n}`, file: path.join(data, "worlds", id, "data", n, "LOCK") });
    packs("world", id);
  }
  for (const id of dirs(path.join(data, "systems"))) packs("system", id);
  for (const id of dirs(path.join(data, "modules"))) packs("module", id);
  return out;
}

/** Is a database still held? While one is open its LOCK is opened for no one else on Windows, so opening it (to read, for an instant) fails with
    EBUSY. No such file: not open. A file this account may not read says nothing about Foundry: "unreadable". Any other failure counts as held.
    Not while a world launches: the instant could trip Foundry opening the same database. */
export function lockHeld(file) {
  try { fs.closeSync(fs.openSync(file, "r")); return false; } catch (e) { return e.code === "ENOENT" || e.code === "ENOTDIR" ? false : e.code === "EACCES" || e.code === "EPERM" ? "unreadable" : true; }
}

/** How many of a running world's own databases show as held. All of them should: 0 means this check can't see Foundry's locks here, so a
    "closed" from it proves nothing. */
export const locksSeen = (cfg, id) => { const dir = path.join(cfg.foundryDataPath, "worlds", id, "data") + path.sep; return databaseLocks(cfg).filter(l => l.file.startsWith(dir) && lockHeld(l.file) === true).length; };

/** Wait until every database is let go, twice in a row, then a moment more (Foundry's last sweep; at least blindMs when no lock was seen at all). { closed, atFirst, still: [names], unreadable: [names], seconds } */
export async function databasesClosed(cfg, ms, blindMs = 0) {
  const t0 = Date.now(), locks = databaseLocks(cfg), sleep = n => new Promise(r => setTimeout(r, n)), look = () => locks.filter(l => lockHeld(l.file) === true);
  let held = look(), free = held.length ? 0 : 1; const atFirst = held.length;
  while (free < 2 && Date.now() - t0 < ms) { await sleep(500); held = look(); free = held.length ? 0 : free + 1; }
  if (free >= 2) await sleep(Math.max(cfg.worldCloseSettleMs ?? (process.platform === "win32" ? 2000 : 8000), atFirst ? 0 : blindMs));
  return { closed: free >= 2, atFirst, still: held.map(l => l.name), unreadable: locks.filter(l => lockHeld(l.file) === "unreadable").map(l => l.name), seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

/** What Foundry writes to its log from now on. Its debug log has every line; the error log only the failures, so it is used only when alone. */
export class FoundryLog {
  constructor(cfg) { this.dir = cfg.foundryLogsPath; this.start = new Map(this.files().map(f => [f, this.size(f)])); }
  files() { let all; try { all = fs.readdirSync(this.dir).filter(f => /\.log$/i.test(f)).sort(); } catch { return []; } const debug = all.filter(f => /^debug/i.test(f)); return debug.length ? debug : all; }
  size(f) { try { return fs.statSync(path.join(this.dir, f)).size; } catch { return 0; } }
  /** The text added since, at most the last 8 MB of each file. */
  text() {
    let out = "";
    for (const f of this.files()) {
      const end = this.size(f); let from = this.start.get(f) ?? 0; if (end < from) from = 0; if (end <= from) continue;
      from = Math.max(from, end - 8 * 1024 * 1024);
      try { const fd = fs.openSync(path.join(this.dir, f), "r"), b = Buffer.alloc(end - from); try { out += b.toString("utf8", 0, fs.readSync(fd, b, 0, b.length, from)) + "\n"; } finally { fs.closeSync(fd); } } catch { /* being rotated */ }
    }
    return out;
  }
}

/** What a stretch of Foundry's log says about its databases: broken (unusable until a full relaunch), pending (failed to open, and Foundry's own
    repair hasn't brought it back yet), repaired (it opened after all), unnamed (failures that name none), launched. */
export function databaseFaults(text) {
  const broken = new Set(), failed = new Set(), repaired = new Set(); let unnamed = 0;
  for (const line of String(text).split(/\r?\n/)) {
    let m;
    if ((m = line.match(/Migration failed for database \\?"([^"\\]+)/i)) || (m = line.match(/Database \\?"?([\w.-]+)\\?"? failed migration and cannot be accessed/i))) broken.add(m[1]);
    else if ((m = line.match(/Failed to connect to database \\?"([^"\\]+)/i))) { failed.add(m[1]); repaired.delete(m[1]); }
    else if ((m = line.match(/Connected to database \\?"([^"\\]+)/i))) { if (failed.delete(m[1])) repaired.add(m[1]); }
    else if (/Database is not open/i.test(line)) unnamed++;
  }
  const ok = n => !broken.has(n);
  return { broken: [...broken], pending: [...failed].filter(ok), repaired: [...repaired].filter(ok), unnamed, launched: /Launching World[^\n]*Complete/i.test(text) };
}

/* ---------- the Foundry desktop app itself (0.5.1): close it and start it on a world, for when the admin password can't be used ---------- */

/** The app's program: foundryExe, or on Windows the .exe in Foundry's default install folder. */
export function foundryExe(cfg) {
  if (cfg.foundryExe) return fs.existsSync(cfg.foundryExe) ? cfg.foundryExe : null;
  if (process.platform !== "win32") return null;
  const dir = path.join(process.env.ProgramFiles || "C:\\Program Files", "Foundry Virtual Tabletop");
  try { const exe = fs.readdirSync(dir).find(f => /\.exe$/i.test(f) && !/^unins/i.test(f)); return exe ? path.join(dir, exe) : null; } catch { return null; }
}

const run = (file, args, ms = 20000) => new Promise(res => execFile(file, args, { windowsHide: true, timeout: Math.max(3000, Math.min(20000, ms)) }, (err, stdout, stderr) => res({ code: err?.code ?? 0, out: (String(stdout) + String(stderr)).trim().slice(0, 300) })));

/** The process ids of the app (Windows: every process started from exactly that .exe; elsewhere none are known). */
async function appPids(cfg, exe, ms) {
  if (cfg.foundryCloseCommand || process.platform !== "win32") return null;
  const q = exe.replace(/'/g, "''");
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process | Where-Object { $_.Path -eq '${q}' }).Id -join ','`], ms);
  return r.out.split(/[,\s]+/).filter(x => /^\d+$/.test(x));
}

/**
 * Close the app and start it with --world=<id>. The close is polite (as when its window is closed), by process id; it is forced only when no
 * world is running (then nothing can be half-written). Steps go through mark(), so an error after the close says Foundry is closed.
 * Answers the new status, or { starting: true } if the world wasn't up within the time left.
 */
export async function restartApp(cfg, admin, worldId, ms, { log = () => {}, mark = () => {} } = {}) {
  const exe = foundryExe(cfg);
  if (!exe) throw new Error("The Foundry app's program wasn't found: set foundryExe in config.json.");
  if (!cfg.foundryCloseCommand && /^node(\.exe)?$/i.test(path.basename(exe))) throw new Error("foundryExe is node itself; the bridge won't close that.");
  const t0 = Date.now(), left = () => ms - (Date.now() - t0);
  if (left() < 60000) throw new Error("Not enough time left to restart the Foundry app; nothing was closed. Call again.");
  const state = async () => { try { return await admin.status(3000); } catch { return null; } };
  const pids = await appPids(cfg, exe, 10000);
  let st = await state();
  if (!st && pids?.length) throw new Error("The Foundry app is running but not answering, so the bridge won't close it: close Foundry yourself, then call again.");
  if (st) {
    const close = force => cfg.foundryCloseCommand ? run(cfg.foundryCloseCommand[0], cfg.foundryCloseCommand.slice(1).concat(force ? ["--force"] : []), left())
      : run("taskkill", [...(pids ?? []).flatMap(p => ["/PID", p]), "/T", ...(force ? ["/F"] : [])], left());
    if (pids && !pids.length) throw new Error(`Foundry answers, but no process runs from ${exe}: set foundryExe in config.json.`);
    const r1 = await close(false);
    let gone = await admin.until(async () => !(await state()), 15000);
    if (!gone) {
      st = await state();
      if (st?.active) throw new Error(`The Foundry app didn't close (${r1.out || "no answer"}) and ${st.world} is still running, so it wasn't forced: close Foundry yourself, then call again.`);
      /* no world running isn't yet no database open: a forced end while they close could leave one half-written (0.19.0) */
      const c = await databasesClosed(cfg, Math.max(5000, Math.min(30000, left() - 60000)));
      if (!c.closed) throw new Error(`The Foundry app didn't close (${r1.out || "no answer"}) and is still closing its databases (${c.still.slice(0, 8).join(", ")}), so it wasn't forced. Give it a minute; if Foundry has closed by then, start it yourself, else call again.`);
      const r2 = await close(true);
      gone = await admin.until(async () => !(await state()), 10000);
      if (!gone) throw new Error(`The Foundry app didn't close, even forced (${r2.out || r1.out || "no answer"}).`);
    }
    /* the server stops answering before the app's processes are gone; a new start while they live hits Electron's one-instance lock and quits
       (seen live 2026-12-05 with 0.5.1), so wait for them, and force what is left only now that no world runs */
    if (pids) {
      let left2 = await admin.until(async () => (await appPids(cfg, exe, 10000))?.length ? null : true, 20000);
      if (!left2 && !(await databasesClosed(cfg, Math.max(10000, Math.min(60000, left() - 45000)))).closed) throw new Error("The Foundry app stopped answering but is still closing its databases, so its processes weren't forced to end. Wait until it has closed, then start it yourself: it isn't started again.");
      if (!left2) { await run("taskkill", [...((await appPids(cfg, exe, 10000)) ?? []).flatMap(p => ["/PID", p]), "/T", "/F"], left()); left2 = await admin.until(async () => (await appPids(cfg, exe, 10000))?.length ? null : true, 10000); }
      if (!left2) throw new Error("The Foundry app's processes didn't end.");
    }
    await new Promise(r => setTimeout(r, 1500));   /* let it let go of its port and files */
    mark("the Foundry app closed"); log("admin", "world_switch: the Foundry app closed");
  }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const start = async () => {
    const child = spawn(exe, [...(cfg.foundryExeArgs ?? []), `--world=${worldId}`], { detached: true, stdio: "ignore", windowsHide: false, cwd: path.dirname(exe), env });
    const failed = await new Promise(res => { child.once("spawn", () => res(null)); child.once("error", e => res(e)); });
    if (failed) throw new Error(`Foundry is closed and could not be started (${failed.code || failed.message}): start it yourself.`);
    child.unref();
  };
  await start();
  mark(`the Foundry app started with --world=${worldId}`); log("admin", `world_switch: started the Foundry app with --world=${worldId}`);
  const ready = async () => { const x = await admin.status(3000); return x.active && x.world === worldId ? x : null; };
  let s = await admin.until(ready, Math.min(25000, left()));
  if (!s && pids && !(await appPids(cfg, exe, 10000))?.length && !(await state())) {
    /* it quit at once: start it once more */
    await start(); mark("the Foundry app started again (the first start quit)"); log("admin", "world_switch: the first start quit; started the Foundry app again");
  }
  if (!s) s = await admin.until(ready, left());
  return s ?? { starting: true };
}

/** Foundry must be on this machine: the admin password goes nowhere else. */
export function loopback(url) { try { const h = new URL(url).hostname.replace(/^\[|\]$/g, ""); return h === "localhost" || h === "::1" || /^127\./.test(h); } catch { return false; } }

/** A promise, or null once ms have passed (the promise goes on by itself). */
export const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), Math.max(0, ms)))]);

/** Take a secret out of any text before it goes anywhere. */
export const scrub = (text, secret) => secret ? String(text).split(secret).join("[hidden]") : String(text);
