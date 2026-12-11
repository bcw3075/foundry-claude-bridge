/* bridge_update (0.7.0): the bridge updates itself from a release zip, so an install needs no session on the server.
   Only with allowAdmin, only from an address in swapSources, and only a zip whose sha256 the caller names. The owner's own files
   (config.json, data/, secrets/) and node_modules/ are never written; the files the release replaces are backed up first, every
   file written is read back and compared by hash, a failed npm install puts the old files back, and only then does the bridge
   stop so its Start window's loop starts the new code. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { exec } from "node:child_process";
import { allowedSource, sameHome, readZip, download, walk } from "./admin.mjs";

const sha256 = buf => crypto.createHash("sha256").update(buf).digest("hex");
/* the owner's files, the installed packages, the Start window's batch files (cmd reads a running batch file as it goes) and the launcher that
   rolls a bad update back: never the release's. Case-blind, as Windows paths are. */
const KEEP = /^(config\.json$|data\/|secrets\/|node_modules\/|\.git\/|dist\/|[^/]*\.cmd$|src\/launch\.mjs$)/i;
const NPM = new Set(["package.json", "package-lock.json"]);
const LAST = "last-update.json";
/** The Playwright version a package-lock.json pins (its browser must match it), or null. */
export const playwrightIn = text => { try { return JSON.parse(String(text)).packages?.["node_modules/playwright"]?.version ?? null; } catch { return null; } };
const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, "0"); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };
/* packages are installed without their install scripts (0.12.0; none of the bridge's packages has one), whatever the config's npm line says */
export const noScripts = cmd => /(^|[\s"'\/\\])npm(\.cmd)?["']?\s/.test(String(cmd)) && !/--ignore-scripts/.test(cmd) ? `${cmd} --ignore-scripts` : cmd;
const run = (cmd, cwd, ms) => new Promise(res => exec(cmd, { cwd, timeout: ms, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => res({ ok: !e, code: e?.code ?? 0, tail: String(err || out || "").trim().split(/\r?\n/).slice(-6).join("\n") })));

/** The release's files: the zip's top folder dropped when it has one, package.json there naming this program. */
export function releaseFiles(files) {
  const tops = new Set(files.map(f => f.name.split("/")[0]));
  const root = files.some(f => f.name === "package.json") ? "" : tops.size === 1 ? [...tops][0] + "/" : null;
  if (root === null || !files.some(f => f.name === root + "package.json")) throw new Error("That zip has no package.json at its top (or in its one top folder).");
  const out = files.map(f => ({ name: f.name.slice(root.length), data: f.data }));
  /* Windows drops a trailing dot or space from each part of a path, so "data./x" would land in data/ */
  const odd = out.find(f => f.name.split("/").some(p => /[. ]$/.test(p)));
  if (odd) throw new Error(`That zip has a file name Windows would change: ${JSON.stringify(odd.name)}.`);
  let pkg; try { pkg = JSON.parse(out.find(f => f.name === "package.json").data.toString("utf8")); } catch { throw new Error("The release's package.json can't be read."); }
  if (pkg.name !== "foundry-claude-bridge") throw new Error(`That zip is ${JSON.stringify(pkg.name)}, not foundry-claude-bridge.`);
  if (!out.some(f => f.name === "src/server.mjs")) throw new Error("That zip has no src/server.mjs.");
  return { pkg, files: out.filter(f => !KEEP.test(f.name)), kept: out.filter(f => KEEP.test(f.name)).map(f => f.name) };
}

/** What the last update did, from the install's data folder (it outlives the restart). */
export function lastUpdate(cfg) { try { return JSON.parse(fs.readFileSync(path.join(cfg.dataDir, LAST), "utf8")); } catch { return null; } }

let updating = false;
export const isUpdating = () => updating;

/** Copies `names` back from `backup` into `root` and removes `created`; returns the names it couldn't restore. */
export function restore(root, backup, names, created = []) {
  const left = [];
  for (const n of names) {
    const b = path.join(backup, n);
    try { if (fs.existsSync(b)) { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.copyFileSync(b, path.join(root, n)); } } catch { left.push(n); }
  }
  for (const n of created) try { fs.rmSync(path.join(root, n), { force: true }); } catch { left.push(n); }
  return left;
}

/** Called once the new code is serving: the update counts as good, and the launcher stops watching it. */
export function confirmUpdate(cfg, log = () => {}) {
  const f = path.join(cfg.dataDir, LAST), rec = lastUpdate(cfg);
  if (!rec || rec.confirmed) return;
  rec.confirmed = true; rec.confirmedAt = new Date().toISOString(); fs.writeFileSync(f, JSON.stringify(rec, null, 1));
  log("admin", `bridge_update to ${rec.to} confirmed: it started and serves`);
}

/** args: sha256 (required: the zip's hash), zip (default cfg.bridgeUpdateZip), dryRun. Returns the report; `restart` says whether the caller
    should now stop the bridge. */
export async function updateBridge(cfg, { sha256: want, zip, dryRun = false }, log = () => {}) {
  if (!/^[0-9a-fA-F]{64}$/.test(String(want ?? ""))) throw new Error("Give the release zip's sha256: the bridge installs only the exact zip named.");
  const url = zip ?? cfg.bridgeUpdateZip;
  if (!allowedSource(url, cfg.swapSources)) throw new Error(`The zip ${JSON.stringify(url)} isn't from an allowed source (${(cfg.swapSources ?? []).join(", ") || "none: add swapSources to config.json"}).`);
  if (!sameHome(url, cfg.bridgeUpdateZip)) throw new Error(`The zip ${JSON.stringify(url)} isn't from the bridge's own repo's main branch or releases (${cfg.bridgeUpdateZip}).`);
  if (updating) throw new Error("An update is already running.");
  updating = true;
  try {
    const buf = await download(url), got = sha256(buf);
    if (got !== want.toLowerCase()) throw new Error(`The zip's sha256 is ${got}, not the ${want.toLowerCase()} asked for. Nothing was changed.`);
    const { pkg, files, kept } = releaseFiles(readZip(buf));
    const root = cfg.bridgeRoot, cur = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")); } catch { return {}; } })();
    if (cur.name && cur.name !== "foundry-claude-bridge") throw new Error(`${root} holds ${cur.name}, not the bridge.`);
    const changed = files.filter(f => { const p = path.join(root, f.name); return !fs.existsSync(p) || sha256(fs.readFileSync(p)) !== sha256(f.data); });
    /* files of the last release this one no longer has, inside the program's own folders only */
    const before = lastUpdate(cfg)?.files ?? [], names = new Set(files.map(f => f.name.toLowerCase()));
    const stale = before.filter(n => !names.has(n.toLowerCase()) && /^(src|test|docs|tools)\//.test(n) && !KEEP.test(n) && fs.existsSync(path.join(root, n)));
    const npm = changed.some(f => NPM.has(f.name));
    /* a release that moves Playwright needs its browser too, or the new code can't start (0.11.0) */
    const newLock = files.find(f => f.name === "package-lock.json"), pwNew = newLock ? playwrightIn(newLock.data) : null;
    const pwOld = (() => { try { return playwrightIn(fs.readFileSync(path.join(root, "package-lock.json"))); } catch { return null; } })();
    const browser = !!pwNew && pwNew !== pwOld && !!cfg.bridgeBrowserCommand;
    const report = { from: cur.version ?? null, to: pkg.version ?? null, zip: { url, sha256: got, bytes: buf.length }, files: files.length,
      changed: changed.map(f => f.name), stale, npm: npm ? cfg.bridgeNpmCommand : null, ...(browser ? { browser: { playwright: `${pwOld ?? "none"} -> ${pwNew}`, command: cfg.bridgeBrowserCommand } } : {}), ...(kept.length ? { leftAlone: kept } : {}) };
    if (dryRun) return { dryRun: true, ...report, restart: false };
    if (!changed.length && !stale.length) return { ...report, ok: true, note: "Already this release: nothing written, no restart.", restart: false };

    /* back up every file this update writes over or removes */
    const backup = path.join(cfg.bridgeBackupDir, `${cur.version ?? "unknown"}-${stamp()}`);
    for (const n of [...changed.map(f => f.name), ...stale]) {
      const p = path.join(root, n); if (!fs.existsSync(p)) continue;
      const b = path.join(backup, n); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(p, b);
    }
    const created = changed.filter(f => !fs.existsSync(path.join(root, f.name))).map(f => f.name);
    log("admin", `bridge_update ${report.from} -> ${report.to}: backup ${backup}`);
    /* puts every file back it can; returns the ones it couldn't (a lock from antivirus, say), so the answer says so */
    const undo = () => restore(root, backup, [...changed.map(f => f.name), ...stale], created);
    /* the record goes down first (0.11.0), unconfirmed: if the bridge dies half way, the launcher still knows what to put back */
    const lastFile = path.join(cfg.dataDir, LAST), prevRecord = (() => { try { return fs.readFileSync(lastFile); } catch { return null; } })();
    fs.writeFileSync(lastFile, JSON.stringify({ at: new Date().toISOString(), from: report.from, to: report.to, sha256: got, backup, changed: report.changed, created, removed: stale, npm: !!npm,
      files: files.map(f => f.name), confirmed: false, starts: 0, writing: true }, null, 1));
    try {
      for (const f of changed) { const p = path.join(root, f.name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.data); }
      for (const n of stale) fs.rmSync(path.join(root, n), { force: true });
      const mismatched = changed.filter(f => sha256(fs.readFileSync(path.join(root, f.name))) !== sha256(f.data)).map(f => f.name);
      if (mismatched.length) throw new Error(`${mismatched.length} file(s) didn't read back as written: ${mismatched.slice(0, 5).join(", ")}.`);
      if (npm) {
        const r = await run(noScripts(cfg.bridgeNpmCommand), root, 10 * 60 * 1000);
        report.npmResult = { ok: r.ok, code: r.code, tail: r.tail };
        if (!r.ok) throw new Error(`${cfg.bridgeNpmCommand} failed (${r.code}): ${r.tail}`);
      }
      if (browser) {
        const r = await run(cfg.bridgeBrowserCommand, root, 10 * 60 * 1000);
        report.browserResult = { ok: r.ok, code: r.code, tail: r.tail };
        if (!r.ok) throw new Error(`${cfg.bridgeBrowserCommand} failed (${r.code}): ${r.tail}`);
      }
    } catch (e) {
      const left = undo();
      /* the old files are back: so is the old record (a crash mid-undo leaves the new one, and the launcher puts the files back) */
      if (!left.length) try { if (prevRecord) fs.writeFileSync(lastFile, prevRecord); else fs.rmSync(lastFile, { force: true }); } catch { /* the launcher's count then decides */ }
      const npmUndo = npm ? await run(noScripts(cfg.bridgeNpmCommand), root, 10 * 60 * 1000).then(r => r.ok ? " The old packages were installed again." : ` Installing the old packages failed too (${r.tail}): node_modules may be half new.`) : "";
      log("admin", `bridge_update failed: ${e.message}; ${left.length ? `${left.length} file(s) NOT put back` : "old files put back"}`);
      if (left.length) throw new Error(`${e.message} ${left.length} file(s) couldn't be put back from the backup (${backup}): ${left.slice(0, 5).join(", ")}. The bridge may not start: copy them back from the backup.${npmUndo}`);
      throw new Error(`${e.message} The old files were put back (backup ${backup}); the bridge keeps running ${report.from}.${npmUndo}`);
    }
    /* confirmed: false until the new code is up; src/launch.mjs rolls it back after three starts that never got there */
    const rec = { at: new Date().toISOString(), from: report.from, to: report.to, sha256: got, backup, changed: report.changed, created, removed: stale, npm: !!npm, files: files.map(f => f.name),
      confirmed: !cfg.bridgeRestart, starts: 0 };
    fs.writeFileSync(path.join(cfg.dataDir, LAST), JSON.stringify(rec, null, 1));
    log("admin", `bridge_update ${report.from} -> ${report.to}: ${changed.length} written, ${stale.length} removed${npm ? ", packages installed" : ""}`);
    return { ...report, ok: true, verified: changed.length, removed: stale, backup, restart: !!cfg.bridgeRestart };
  } finally { updating = false; }
}
