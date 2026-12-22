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
export function moduleRoot(files) {
  if (files.some(f => f.name === "module.json")) return "";
  const tops = new Set(files.map(f => f.name.split("/")[0]));
  if (tops.size === 1) { const t = [...tops][0] + "/"; if (files.some(f => f.name === t + "module.json")) return t; }
  throw new Error("That zip has no module.json at its top (or in its one top folder).");
}

/** Every file under a folder, as paths relative to it with forward slashes. */
export function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`${path.join(dir, r)} is a link (symlink or junction); module_swap only works on a plain folder.`);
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

let swapping = false;
export const isSwapping = () => swapping;

/**
 * Put a release of an installed module in place of its folder.
 * args: id; manifest (default: the installed module.json's manifest) or zip (a zip's address); sha256 (the zip's expected hash);
 * clean (remove files the release doesn't have, default true); dryRun (check and report, change nothing).
 */
export async function swapModule(cfg, { id, manifest, zip, sha256: want, clean = true, dryRun = false }, log = () => {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) throw new Error("That isn't a module id.");
  const allowed = url => typeof url === "string" && allowedSource(url, cfg.swapSources);
  const sources = (cfg.swapSources ?? []).join(", ") || "none: add swapSources to config.json";
  const modulesDir = path.join(cfg.foundryDataPath, "modules"), target = path.join(modulesDir, id);
  if (!fs.existsSync(path.join(target, "module.json"))) throw new Error(`No module "${id}" is installed in ${modulesDir} (module_swap only replaces installed modules).`);
  const real = fs.realpathSync.native(target), same = process.platform === "win32" ? real.toLowerCase() === path.resolve(target).toLowerCase() : real === path.resolve(target);
  if (fs.lstatSync(target).isSymbolicLink() || !same) throw new Error(`${target} is a link (to ${real}); module_swap only works on a plain folder.`);
  const cur = parseJson(fs.readFileSync(path.join(target, "module.json")));
  if (swapping) throw new Error("Another module swap is running; try again when it ends.");
  swapping = true;
  try {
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
    const files = all.filter(f => f.name.startsWith(root)).map(f => ({ rel: f.name.slice(root.length), data: f.data }));
    const next = parseJson(files.find(f => f.rel === "module.json").data);
    if (next.id !== id) throw new Error(`That zip holds "${next.id}", not "${id}". Nothing was changed.`);
    const keep = new Set(files.map(f => f.rel.toLowerCase()));
    const present = walk(target), stale = present.filter(r => !keep.has(r.toLowerCase()));
    /* a file whose name changes only in case: Windows would keep the old name, so it is removed before the new one is written */
    const byLower = new Map(present.map(r => [r.toLowerCase(), r]));
    const recased = files.map(f => byLower.get(f.rel.toLowerCase())).filter((old, i) => old && old !== files[i].rel);
    const report = { id, from: cur.version, to: next.version, manifestVersion, zip: { url: zipUrl, sha256: zipSha, bytes: buf.length }, files: files.length, stale: clean ? stale : [], kept: clean ? [] : stale };
    if (dryRun) return { ...report, dryRun: true, changed: false };

    /* back up the whole folder first, and check the copy */
    fs.mkdirSync(cfg.moduleBackupDir, { recursive: true });
    let backup = path.join(cfg.moduleBackupDir, `${stamp()}-${id}-${cur.version}`);
    for (let n = 2; fs.existsSync(backup); n++) backup = path.join(cfg.moduleBackupDir, `${stamp()}-${id}-${cur.version}-${n}`);
    fs.cpSync(target, backup, { recursive: true, errorOnExist: true, force: false });
    /* the backup is compared file by file by hash, not size (0.12.0) */
    const short = present.filter(r => { try { return sha256(fs.readFileSync(path.join(backup, ...r.split("/")))) !== sha256(fs.readFileSync(path.join(target, ...r.split("/")))); } catch { return true; } });
    if (short.length) throw new Error(`The backup in ${backup} doesn't match the folder (${short.slice(0, 5).join(", ")}). Nothing was changed.`);
    log("admin", `module_swap ${id}: backup ${backup}`);

    /* write every file over the old one (Copy-Item -Force style), then take away what the release no longer has */
    const failed = [];
    for (const old of recased) { try { fs.unlinkSync(path.join(target, ...old.split("/"))); } catch (e) { failed.push({ file: old, error: `not renamed: ${e.code || e.message}` }); } }
    for (const f of files) {
      const dest = path.join(target, ...f.rel.split("/"));
      if (!dest.startsWith(target + path.sep)) { failed.push({ file: f.rel, error: "outside the folder" }); continue; }
      try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, f.data); } catch (e) { failed.push({ file: f.rel, error: e.code || e.message }); }
    }
    const removed = [];
    if (clean && !failed.length) {
      for (const r of stale) { try { fs.unlinkSync(path.join(target, ...r.split("/"))); removed.push(r); } catch (e) { failed.push({ file: r, error: `not removed: ${e.code || e.message}` }); } }
      try { removeEmptyDirs(target); } catch { /* an empty folder left behind is harmless */ }
    }

    /* read every file back and compare it with the zip by its hash */
    const mismatched = [];
    for (const f of files) { let ok = false; try { ok = sha256(fs.readFileSync(path.join(target, ...f.rel.split("/")))) === sha256(f.data); } catch { ok = false; } if (!ok) mismatched.push(f.rel); }
    const ok = !failed.length && !mismatched.length;
    log("admin", `module_swap ${id}: ${cur.version} -> ${next.version}, ${files.length - mismatched.length}/${files.length} files match${removed.length ? `, ${removed.length} removed` : ""}${ok ? "" : ", NOT CLEAN"}`);
    return { ...report, changed: true, ok, backup, verified: files.length - mismatched.length, mismatched, removed, failed,
      next: ok ? "Pages load the new files when they reload; Foundry lists the new version after the world is relaunched (world_switch with relaunch: true)."
        : `Some files didn't go in. The old folder is in ${backup}; put it back or try again.` };
  } finally { swapping = false; }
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
        const w = JSON.parse(fs.readFileSync(path.join(dir, n, "world.json"), "utf8"));
        out.push({ id: w.id ?? n, title: w.title ?? n, system: w.system ?? null, coreVersion: w.coreVersion ?? w.compatibility?.verified ?? null });
      } catch { /* not a world */ }
    }
    return out;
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
    await this.http("POST", "/setup", { form: { action: "worldShutdown", adminPassword: pw }, timeoutMs: 15000 });
    const s = await this.until(async () => { const st = await this.status(5000); return st.active ? null : st; }, Math.max(5000, ms));
    if (!s) throw new Error("Foundry didn't return to its setup screen (is the admin password in the file right?).");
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
    Only for when no world runs: the instant could trip Foundry opening the same database. */
export function lockHeld(file) {
  try { fs.closeSync(fs.openSync(file, "r")); return false; } catch (e) { return e.code === "ENOENT" || e.code === "ENOTDIR" ? false : e.code === "EACCES" || e.code === "EPERM" ? "unreadable" : true; }
}

/** Wait until every database is let go, twice in a row, then a moment more (Foundry's last sweep). { closed, atFirst, still: [names], unreadable: [names], seconds } */
export async function databasesClosed(cfg, ms) {
  const t0 = Date.now(), locks = databaseLocks(cfg), sleep = n => new Promise(r => setTimeout(r, n)), look = () => locks.filter(l => lockHeld(l.file) === true);
  let held = look(), free = held.length ? 0 : 1; const atFirst = held.length;
  while (free < 2 && Date.now() - t0 < ms) { await sleep(500); held = look(); free = held.length ? 0 : free + 1; }
  if (free >= 2) await sleep(cfg.worldCloseSettleMs ?? (process.platform === "win32" ? 2000 : 8000));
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
