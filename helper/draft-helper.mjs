#!/usr/bin/env node
/* The draft helper (bridge 0.16.0): runs on the owner's own PC, fetches draft paint jobs from the bridge's /draft door with signed requests
   (the owner's choice, 2026-12-20: "My PC fetches the work"; the bridge never calls the PC), paints each with one fixed ComfyUI workflow on
   127.0.0.1, and sends the picture back. Node 18+, built-ins only: this folder is copied to the PC alone, so nothing here imports from ../src.
   The private key stays in keyFile on the PC: never printed, logged or sent. What the bridge sends is a photograph and a few short facts
   (setting, walls, floor, stairs); the helper turns those into a caption from painter.json's tables, so the bridge can't put words of its own
   in front of the model, choose a model, or name a file here.
   Usage: node draft-helper.mjs [--config <file>] [--init | --once | --status | --selftest [--photo <file>]] */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
const DEFAULTS = {
  bridgeUrl: "", keyFile: "draft-helper-key.pem", root: ".", comfyUrl: "http://127.0.0.1:8188", comfyInput: "", comfyStart: [], comfyStartS: 90,
  python: WIN ? "python" : "python3", resizeScript: path.join(HERE, "resize.py"), votePython: "", voteScript: path.join(HERE, "vote.py"), voteS: 60, painterFile: "painter.json", workflowFile: "workflow-api.json",
  nodes: { image: "4", size: ["5", "12", "13"], caption: "7", seed: "15", lora: "30", out: "19" },
  pollS: 5, idleCloseS: 600, minFreeMB: 12000, jobS: 240, wantCardHoldS: 60, pauseFlag: "", trainingLock: "", wantCardFlag: "", logFile: path.join(HERE, "helper.log")
};

/* ---------- pure parts (exported for the tests) ---------- */

/** The headers of a signed request: the same string the bridge's verifyDraft checks, `${METHOD}\n${path}\n${time}\n${nonce}\n${hash}`, where
    path is the path only (never a query) and hash the sha256 hex of the body's bytes (of zero bytes when there is none), sent as x-draft-hash. */
export function signDraft(key, method, urlPath, body, time = Date.now(), nonce = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex");
  const sig = crypto.sign(null, Buffer.from(`${String(method).toUpperCase()}\n${urlPath}\n${time}\n${nonce}\n${hash}`), key).toString("base64");
  return { "x-draft-time": String(time), "x-draft-nonce": nonce, "x-draft-hash": hash, "x-draft-sig": sig };
}
/** Whether a URL's host is this machine's loopback (127.0.0.1, localhost or ::1): ComfyUI is only ever reached there. */
export function isLoopback(url) { try { const h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase(); return h === "127.0.0.1" || h === "localhost" || h === "::1"; } catch { return false; } }
/** A picture's pixel size from its PNG or JPEG header, or null. */
export function imageSize(b) {
  if (!Buffer.isBuffer(b)) return null;
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString("latin1", 12, 16) === "IHDR") return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), ext: "png" };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      /* the frame headers (SOF0 to SOF15, not DHT C4, JPG C8 or DAC CC) hold the height, then the width */
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), ext: "jpg" };
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}
/** Why a photograph's declared size is refused, or null: a side over 8192 or more than 40,000,000 pixels (a picture that small in bytes but that
    large in pixels would fill the PC's memory when decoded). */
export function photoTooBig(d) {
  if (!d) return null;
  return d.w > 8192 || d.h > 8192 || d.w * d.h > 40e6 ? `the photograph is too large (${d.w} x ${d.h}; at most 8192 a side and 40,000,000 pixels)` : null;
}
/** A response's body, read as a stream and stopped once it passes `cap` bytes (then it throws plain words). */
export async function readCapped(r, cap = 30 * 1048576) {
  const parts = []; let n = 0;
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n += value.length;
    if (n > cap) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`the bridge's answer is over ${Math.round(cap / 1048576)} MB`); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts, n);
}
/** A job's name as the bridge sent it, made safe for the log: letters, digits, _ and -, at most 120. */
export function cleanName(v) { return String(v ?? "").replace(/[^\w-]/g, "").slice(0, 120) || "?"; }
/** How long the helper may wait for ComfyUI in a job the bridge gave `deadlineS` seconds: what is left minus a margin for the resize and the
    upload (30 s, or a third of the time for a very short deadline), in ms from `t0`; Infinity when the job carries no deadline. */
export function comfyDeadline(deadlineS, t0 = Date.now()) {
  const d = +deadlineS; if (!(d > 0)) return Infinity;
  return t0 + (d - Math.min(30, d / 3)) * 1000;
}
/** A timeout signal that also ends when `signal` does. */
function timeoutSignal(ms, signal) {
  if (!signal) return AbortSignal.timeout(ms);
  if (typeof AbortSignal.any === "function") return AbortSignal.any([AbortSignal.timeout(ms), signal]);
  const ac = new AbortController(), t = setTimeout(() => ac.abort(new DOMException("timed out", "TimeoutError")), ms);
  if (signal.aborted) ac.abort(signal.reason); else signal.addEventListener("abort", () => { clearTimeout(t); ac.abort(signal.reason); }, { once: true });
  return ac.signal;
}
/** The working size: about `mp` megapixels keeping the photo's shape, each side rounded to `multiple`:
    s = sqrt(mp * 1048576 / (w * h)), side = round(side * s / m) * m (never below m). */
export function workingSize(w, h, mp = 1, multiple = 16) {
  const m = Math.max(1, Math.round(+multiple || 16)), s = Math.sqrt((+mp || 1) * 1048576 / (w * h));
  return [Math.max(m, Math.round(w * s / m) * m), Math.max(m, Math.round(h * s / m) * m)];
}
/** The caption from painter.json's `caption` and the job's facts: start + [setting, walls, floor, stairs when facts.stairs] joined with `join`
    + end. Each phrase is looked up by the fact's key in its table; an unknown key adds nothing; an unknown or missing setting uses `indoor`. */
export function buildCaption(c, facts = {}) {
  if (!c || typeof c !== "object") throw new Error("painter.json has no caption table");
  const f = facts && typeof facts === "object" ? facts : {}, own = (t, k) => t && typeof t === "object" && typeof k === "string" && Object.hasOwn(t, k) && typeof t[k] === "string" ? t[k] : "";
  const phrases = [own(c.setting, f.setting) || own(c.setting, "indoor"), own(c.walls, f.walls), own(c.floor, f.floor), f.stairs === true && typeof c.stairs === "string" ? c.stairs : ""].filter(Boolean);
  return `${c.start ?? ""}${phrases.join(typeof c.join === "string" ? c.join : ", ")}${c.end ?? ""}`;
}
/** The workflow (a fresh copy) with this job's picture name, size, caption, seed and LoRA set at the node ids from `nodes`. */
export function patchWorkflow(wf, nodes, { image, w, h, caption, seed, lora }) {
  const out = JSON.parse(JSON.stringify(wf)), node = id => { const n = out?.[String(id)]; if (!n || typeof n.inputs !== "object") throw new Error(`the workflow has no node ${id}`); return n.inputs; };
  node(nodes.image).image = image;
  for (const id of nodes.size) Object.assign(node(id), { width: w, height: h });
  node(nodes.caption).text = caption;
  node(nodes.seed).noise_seed = seed;
  if (typeof lora === "string" && lora) node(nodes.lora).lora_name = lora;
  node(nodes.out);
  return out;
}
/** Whether a job's vote (0.18.0) fits its photograph: 64 pixels a square, the photograph's own size, and at least one room. */
export function voteFits(v, dims) { return !!v && typeof v === "object" && v.s === 64 && !!dims && v.w === dims.w && v.h === dims.h && Array.isArray(v.rooms) && v.rooms.length > 0; }
/** The last JSON object among a vote's printed lines that has the field `k`, its value (0.18.0), or null. */
export function voteSaid(text, k) {
  let out = null;
  for (const l of String(text ?? "").split(/\r?\n/)) { try { const j = JSON.parse(l); if (j && Object.hasOwn(j, k)) out = j[k]; } catch { /* not a line of ours */ } }
  return out;
}
/** The process id in a training lock (JSON with `pid`, or text containing "pid" and a number), or null. */
export function lockPid(text) {
  if (typeof text !== "string") return null;
  try { const j = JSON.parse(text.replace(/^\uFEFF/, "")); const p = Number(j?.pid); if (Number.isInteger(p) && p > 0) return p; } catch { /* text */ }
  const m = /\bpid\b\D{0,12}(\d{1,10})/i.exec(text); return m ? Number(m[1]) : null;
}
/** Whether a process id is alive (EPERM: it is, but not ours to signal). */
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
/** The helper's config: the file (CRLF and a byte-order mark are fine) over the defaults, relative paths taken from the file's folder. Throws
    plain words when something is wrong. */
export function loadConfig(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { throw new Error(`The config file ${file} can't be read (copy draft-helper.example.json to draft-helper.json and fill it in).`); }
  let j; try { j = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new Error(`The config file ${file} isn't valid JSON (${e.message}).`); }
  const cfg = { ...DEFAULTS, ...j, nodes: { ...DEFAULTS.nodes, ...(j.nodes ?? {}) } }, dir = path.dirname(path.resolve(file)), abs = p => path.resolve(dir, String(p));
  for (const k of ["keyFile", "root", "painterFile", "workflowFile", "resizeScript", "voteScript", "logFile"]) cfg[k] = abs(cfg[k]);
  cfg.votePython = String(cfg.votePython || cfg.python);
  cfg.comfyInput = cfg.comfyInput ? abs(cfg.comfyInput) : "";
  cfg.pauseFlag = cfg.pauseFlag ? abs(cfg.pauseFlag) : path.join(cfg.root, "pause.flag");
  cfg.trainingLock = cfg.trainingLock ? abs(cfg.trainingLock) : path.join(cfg.root, "training.lock");
  cfg.wantCardFlag = cfg.wantCardFlag ? abs(cfg.wantCardFlag) : path.join(cfg.root, "want-card.flag");
  if (!isLoopback(cfg.comfyUrl)) throw new Error(`comfyUrl must be on this PC (127.0.0.1, localhost or ::1), not ${String(cfg.comfyUrl).slice(0, 80)}.`);
  cfg.comfyUrl = String(cfg.comfyUrl).replace(/\/+$/, "");
  if (!Array.isArray(cfg.comfyStart) || !cfg.comfyStart.every(x => typeof x === "string")) throw new Error("comfyStart must be a list: the command, then its arguments.");
  /* Node can't start a .bat or .cmd without a command shell, and the helper never uses one */
  if (/\.(bat|cmd)\s*$/i.test(cfg.comfyStart[0] ?? "")) throw new Error(`comfyStart can't start ${path.basename(cfg.comfyStart[0])}: a .bat or .cmd file needs a command shell, which the helper never uses. Name the program instead: ComfyUI's python.exe with main.py and its arguments, or powershell.exe -NoProfile -ExecutionPolicy Bypass -File <your .ps1> (see the README).`);
  if (!Array.isArray(cfg.nodes.size)) throw new Error("nodes.size must be a list of node ids.");
  return cfg;
}
/** The bridge's address as an origin (the signed path is the path the bridge sees, so the address may carry no path of its own); https, or
    http only on this PC (the photograph travels in the clear otherwise). Throws plain words. */
export function bridgeOrigin(url) {
  let u; try { u = new URL(String(url)); } catch { throw new Error("bridgeUrl is missing or isn't an address (the bridge's public address, like https://bridge.example.net)."); }
  if (u.pathname !== "/" || u.search || u.hash || u.username || u.password) throw new Error("bridgeUrl must be the bridge's address alone, with no path, query or name in it.");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u.href))) throw new Error("bridgeUrl must start with https:// (plain http only for an address on this PC).");
  return u.origin;
}

/* ---------- the running helper ---------- */
class PauseError extends Error { constructor() { super("paused for the PC's owner"); } }
/* 0.18.0: a painting or a vote that ran out of the job's time */
class SlowError extends Error {}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const two = n => String(n).padStart(2, "0");
const stamp = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const short = (e, n = 120) => String(e?.message ?? e).replace(/\s+/g, " ").trim().slice(0, n);

export class Helper {
  constructor(cfg, { quiet = false } = {}) {
    this.cfg = cfg; this.quiet = quiet;
    this.origin = bridgeOrigin(cfg.bridgeUrl);
    this.child = null;            /* the ComfyUI this helper started: { proc, pid } */
    this.madeWant = false; this.zeroSince = null; this.lastWork = Date.now(); this.netLogAt = 0; this.stopping = false; this.voteChild = null;
  }
  log(line) {
    const l = `${stamp()} ${line}`;
    if (!this.quiet) console.log(l);
    try { fs.appendFileSync(this.cfg.logFile, l + "\n"); } catch { /* the log can't be written: stdout still has it */ }
  }
  key() {
    if (!this._key) {
      let pem; try { pem = fs.readFileSync(this.cfg.keyFile, "utf8"); } catch { throw new Error(`No key in ${this.cfg.keyFile}: run this with --init first.`); }
      try { this._key = crypto.createPrivateKey(pem); } catch { throw new Error(`The key file ${this.cfg.keyFile} doesn't hold a private key.`); }
      if (this._key.asymmetricKeyType !== "ed25519") { this._key = null; throw new Error(`The key in ${this.cfg.keyFile} isn't an Ed25519 key.`); }
    }
    return this._key;
  }
  /* a signed POST to the bridge: { status, json }. Never follows a redirect; the answer is read as a stream and refused past 30 MB */
  async bridge(urlPath, body, type = "application/json", { timeout, signal } = {}) {
    const b = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    let r, text;
    try {
      r = await fetch(this.origin + urlPath, { method: "POST", redirect: "error", headers: { "content-type": type, ...signDraft(this.key(), "POST", urlPath, b) }, body: b, signal: timeoutSignal(timeout ?? (urlPath === "/draft/next" ? 60000 : 30000), signal) });
      text = (await readCapped(r)).toString("utf8");
    } catch (e) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : e;
      if (/the bridge's answer is over/.test(e.message)) throw e;
      throw new Error(`couldn't reach the bridge at ${this.origin} (${e.cause?.code ?? e.cause?.errors?.[0]?.code ?? (e.name === "TimeoutError" ? "timed out" : "no answer")})`);
    }
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, json };
  }
  async next(state, round, why, take, signal) {
    const r = await this.bridge("/draft/next", { state, round, ...(why ? { why } : {}), take, vote: this.votes() }, "application/json", { signal });
    if (r.status !== 200 || !r.json) throw new Error(r.status === 401 ? "the bridge refused the signature (is draftHelperKey the key --init printed? is this PC's clock right?)" : r.status === 404 ? "the bridge has no draft door (draftPainter is off in its config)" : `the bridge answered ${r.status}`);
    return r.json;
  }
  /* ComfyUI, only on this PC */
  async comfy(p, { method = "GET", json, timeout = 10000, raw = false, signal } = {}) {
    const r = await fetch(this.cfg.comfyUrl + p, { method, redirect: "error", headers: json ? { "content-type": "application/json" } : {}, body: json ? JSON.stringify(json) : undefined, signal: timeoutSignal(timeout, signal) });
    if (!r.ok) throw new Error(`ComfyUI answered ${r.status} to ${p.split("?")[0]}`);
    return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
  async stats() { try { return await this.comfy("/system_stats", { timeout: 3000 }); } catch { return null; } }
  ours() { const c = this.child; return !!c && c.proc.exitCode === null && c.proc.signalCode === null && alive(c.pid); }
  paused() { return fs.existsSync(this.cfg.pauseFlag); }
  /** Runs `work(signal)`, ended within about a second by pause.flag appearing: a watcher looks for the flag every 500 ms, aborts the signal
      (which ends a fetch or kills a resize) and throws PauseError. */
  async pausable(work) {
    if (this.paused()) throw new PauseError();
    const ac = new AbortController(); let timer = null;
    const pause = new Promise((_, reject) => { timer = setInterval(() => { if (this.paused()) { clearInterval(timer); const e = new PauseError(); ac.abort(e); reject(e); } }, 500); });
    const job = Promise.resolve().then(() => work(ac.signal)); job.catch(() => { /* the pause won the race */ });
    try { return await Promise.race([job, pause]); } finally { clearInterval(timer); }
  }
  /** resize.py (or what `python` and `resizeScript` name), run without blocking: killed when `signal` aborts, after 60 s, or at `until` (ms; it always gets 5 s). */
  resize(args, signal, until = Infinity) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.cfg.python, [this.cfg.resizeScript, ...args], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      let err = "", done = false; child.stderr.on("data", d => { if (err.length < 2000) err += d; });
      const kill = why => { if (done) return; done = true; clearTimeout(t); try { child.kill("SIGKILL"); } catch { /* gone */ } reject(why); };
      const ms = Math.max(5000, Math.min(60000, until - Date.now()));
      const t = setTimeout(() => kill(new Error(`resizing took over ${Math.round(ms / 1000)} s`)), ms);
      const onAbort = () => kill(signal.reason instanceof Error ? signal.reason : new PauseError());
      if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener("abort", onAbort, { once: true }); }
      child.on("error", e => { if (done) return; done = true; clearTimeout(t); reject(new Error(`resizing failed (${short(e, 80)})`)); });
      child.on("exit", code => { if (done) return; done = true; clearTimeout(t); signal?.removeEventListener("abort", onAbort); code === 0 ? resolve() : reject(new Error(`resizing failed (${short(err || `exit ${code}`, 80)})`)); });
    });
  }
  /** Whether this PC votes between three paintings (0.18.0): vote.py and its packages are here (looked at once, `voteCheck`) and painter.json
      doesn't say `vote: false` (read at every poll, so the switch works at once). The bridge passes it on; no vote is asked while it is false. */
  votes() { if (!this.canVote) return false; try { return this.painter().vote !== false; } catch { return false; } }
  voteCheck() {
    const r = spawnSync(this.cfg.votePython, [this.cfg.voteScript, "--check"], { windowsHide: true, timeout: 60000, encoding: "utf8" });
    this.canVote = r.status === 0;
    if (!this.canVote) this.log(`no voting on this PC (${short(r.stderr || r.error || `exit ${r.status}`, 160)}): each draft is painted once`);
    return this.canVote;
  }
  /** vote.py on three paintings: { how: "voted" | "nofloor" | "failed" | "slow" | "busy", base }, `base` the best painting's index as soon as
      the script has said it. Killed after voteS (or at `until`), when training takes the card, and when `signal` aborts (then it throws). */
  vote(args, until, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const child = spawn(this.cfg.votePython, [this.cfg.voteScript, ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "", done = false, gone = false; this.voteChild = child; child.on("close", () => { gone = true; if (this.voteChild === child) this.voteChild = null; });
      const end = (how, why) => {
        if (done) return; done = true; clearTimeout(t); clearInterval(card); signal?.removeEventListener("abort", onAbort);
        if (child.exitCode === null) { try { child.kill("SIGKILL"); } catch { /* gone */ } }
        if (how === null) return reject(why);
        if (why) this.log(`the vote: ${why}`);
        const b = voteSaid(out, "base"), say = () => resolve({ how, base: b === 1 || b === 2 ? b : 0 });
        /* a killed script still holds its files for a moment (Windows): it is gone before the next step */
        if (gone || child.pid === undefined) return say();
        const cap = setTimeout(say, 3000); child.on("close", () => { clearTimeout(cap); say(); });
      };
      child.stdout.on("data", d => { if (out.length < 20000) out += d; }); child.stderr.on("data", d => { if (err.length < 2000) err += d; });
      const ms = Math.max(0, Math.min((+this.cfg.voteS || 60) * 1000, until - Date.now()));
      const t = setTimeout(() => end("slow", `not done in ${Math.round(ms / 1000)} s, stopped`), ms);
      const card = setInterval(() => { if (this.training()) end("busy", "a training round took over, stopped"); }, 500);
      const onAbort = () => end(null, signal.reason instanceof Error ? signal.reason : new PauseError());
      signal?.addEventListener("abort", onAbort, { once: true });
      child.on("error", e => end("failed", short(e, 160)));
      child.on("close", code => { const how = voteSaid(out, "how"); code === 0 && (how === "voted" || how === "nofloor") ? end(how) : end("failed", short(err.trim().split("\n").pop() || `exit ${code}`, 160)); });
    });
  }
  /* the trainer's lock: a live process id in it means a round holds the card; a dead one is a stale lock, ignored; one with no id counts as held */
  training() {
    let text; try { text = fs.readFileSync(this.cfg.trainingLock, "utf8"); } catch { return false; }
    const pid = lockPid(text); return pid == null ? true : alive(pid);
  }
  painter() { const j = JSON.parse(fs.readFileSync(this.cfg.painterFile, "utf8").replace(/^\uFEFF/, "")); if (!j?.caption) throw new Error("painter.json has no caption table"); return j; }
  async startComfy() {
    const [cmd, ...args] = this.cfg.comfyStart;
    if (!cmd) throw new Error("comfyStart is empty in the config, so ComfyUI can't be started");
    let fd = "ignore"; try { fd = fs.openSync(path.join(path.dirname(this.cfg.logFile), "comfyui.log"), "a"); } catch { /* no log */ }
    /* an args list, never a shell string: paths with spaces stay whole and nothing in the config is read by a shell */
    const proc = spawn(cmd, args, { cwd: fs.existsSync(this.cfg.root) ? this.cfg.root : undefined, stdio: ["ignore", fd, fd], windowsHide: true, detached: !WIN });
    if (typeof fd === "number") fs.closeSync(fd);
    proc.on("error", e => this.log(`ComfyUI couldn't be started: ${short(e)}`));
    this.child = { proc, pid: proc.pid }; this.lastWork = Date.now();
    this.log(`started ComfyUI (process ${proc.pid})`);
    const t0 = Date.now();
    while (Date.now() - t0 < (+this.cfg.comfyStartS || 90) * 1000) {
      if (!this.ours()) { this.child = null; throw new Error("ComfyUI stopped while starting (see comfyui.log)"); }
      if (await this.stats()) {
        /* the port answers, but the process it started has gone (a script that started ComfyUI in the background, or another one on the
           port): that one isn't ours, so it is never used */
        if (!this.ours()) { this.child = null; throw new Error("the ComfyUI it started exited, but something else answers on comfyUrl: treated as another ComfyUI (give the helper's ComfyUI its own port)"); }
        return;
      }
      if (this.paused()) { this.stopComfy("paused while ComfyUI was starting"); throw new PauseError(); }
      await sleep(1000);
    }
    this.stopComfy("it didn't answer in time");
    throw new Error(`ComfyUI didn't answer within ${this.cfg.comfyStartS} s`);
  }
  /* stops only the ComfyUI this helper started, with everything it started */
  stopComfy(why) {
    const c = this.child; this.child = null;
    if (!c || !alive(c.pid) || c.proc.exitCode !== null) return;
    this.log(`stopping the ComfyUI it started (${why})`);
    if (WIN) spawnSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { windowsHide: true, timeout: 20000 });
    else {
      try { process.kill(-c.pid, "SIGTERM"); } catch { try { c.proc.kill("SIGTERM"); } catch { /* gone */ } }
      setTimeout(() => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } }, 3000).unref();
    }
  }
  /** How the helper stands: { state, why, round, paused, training, comfy: "ours"|"foreign"|"down" }. */
  async look() {
    const paused = this.paused(), training = this.training(), up = !!(await this.stats()), comfy = this.ours() ? "ours" : up ? "foreign" : "down";
    let round = null, painterWhy = "";
    try { round = this.painter().round ?? null; } catch (e) { painterWhy = `painter.json can't be read (${short(e, 60)})`; }
    const [state, why] = paused ? ["paused", "the PC's owner paused it"] : training ? ["busy", "training"] : comfy === "foreign" ? ["busy", "another ComfyUI is running"] : painterWhy ? ["busy", painterWhy] : ["ready", ""];
    return { state, why, round: typeof round === "number" || typeof round === "string" ? round : null, paused, training, comfy };
  }
  /** One pass of the loop. The stops come first, before any network call, so a bridge that can't be reached never keeps ComfyUI's models loaded. */
  async pass() {
    if (this.ours()) {
      if (this.paused()) this.stopComfy("paused");
      else if (this.training()) this.stopComfy("a training round holds the card");
      else if (Date.now() - this.lastWork > (+this.cfg.idleCloseS || 600) * 1000) this.stopComfy(`idle for ${this.cfg.idleCloseS} s`);
    }
    const s = await this.look(), now = Date.now();
    const r = await this.next(s.state, s.round, s.why, false), waiting = +r.waiting || 0;
    /* the card: ask the trainer to yield while jobs wait (its flag, made once); given back once nothing has waited for wantCardHoldS (60 s) */
    if (waiting > 0) {
      this.zeroSince = null;
      if (s.training && !this.madeWant && !fs.existsSync(this.cfg.wantCardFlag)) { fs.writeFileSync(this.cfg.wantCardFlag, `draft helper, ${new Date().toISOString()}\n`); this.madeWant = true; this.log("asked the trainer for the card (want-card.flag)"); }
    } else {
      this.zeroSince ??= now;
      if (this.madeWant && now - this.zeroSince >= (+this.cfg.wantCardHoldS >= 0 ? +this.cfg.wantCardHoldS : 60) * 1000) { try { fs.rmSync(this.cfg.wantCardFlag, { force: true }); } catch { /* next pass */ } this.madeWant = false; this.log("gave the card back (want-card.flag removed)"); }
    }
    if (waiting > 0 && s.state === "ready") {
      if (!this.ours()) {
        /* a start that failed is tried again after a minute, not every pass */
        if (now - (this.startFailedAt ?? -Infinity) < 60e3) return { ...s, waiting, took: false };
        try { await this.startComfy(); } catch (e) { if (!(e instanceof PauseError)) this.startFailedAt = Date.now(); throw e; }
      }
      /* the card's free memory, plus what this helper's own ComfyUI already holds (its loaded model would otherwise count against itself
         from the second job on). A card in use while ours holds almost nothing means another program has it: ours is stopped at once */
      const dev = (await this.stats())?.devices?.[0], held = typeof dev?.torch_vram_total === "number" ? dev.torch_vram_total : 0, free = typeof dev?.vram_free === "number" ? dev.vram_free + held : null;
      if (free != null && free < (+this.cfg.minFreeMB || 0) * 1048576) {
        if (held < 512 * 1048576) this.stopComfy("the graphics card is in use by another program");
        await this.next("busy", s.round, "the graphics card is in use", false);
        this.log(`a job waits but the graphics card has only ${Math.round(free / 1048576)} MB free (minFreeMB ${this.cfg.minFreeMB})`);
        return { ...s, waiting, took: false };
      }
      if (!this.ours()) return { ...s, waiting, took: false };   /* never a job for a ComfyUI it didn't start */
      /* the take is ended by a pause too: the bridge puts a job back when the connection closes before its answer is written */
      let t;
      try { t = await this.pausable(signal => this.next("ready", s.round, "", true, signal)); }
      catch (e) { if (e instanceof PauseError) { this.stopComfy("paused"); return { ...s, waiting, took: false }; } throw e; }
      if (t.job) { this.lastWork = Date.now(); await this.paint(t.job); return { ...s, waiting, took: true }; }
    }
    return { ...s, waiting, took: false };
  }
  /** Paints one job and sends it back, or gives it up in words. Every wait in it is ended within about a second by pause.flag (`pausable`). */
  async paint(job) {
    const cfg = this.cfg, t0 = Date.now(), id = typeof job?.id === "string" && /^[0-9a-f]{32}$/.test(job.id) ? job.id : null;
    if (!id) { this.log("the bridge sent a job without a proper id: ignored"); return; }
    this.log(`took job ${id.slice(0, 8)} (${cleanName(job.name)})`);
    this.current = id;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "draft-")); let input = null, promptId = null;
    const wait = work => this.pausable(work), deadline = comfyDeadline(job.deadlineS, t0);
    try {
      const p = this.painter(), photo = Buffer.from(String(job.photo?.data ?? ""), "base64"), dims = imageSize(photo);
      if (!dims) throw new Error("the photograph isn't a PNG or JPEG this helper can read");
      const big = photoTooBig(dims); if (big) throw new Error(big);
      if (!cfg.comfyInput) throw new Error("comfyInput isn't set in the config");
      if (!this.ours()) throw new Error("the ComfyUI it started isn't running");
      const [w, h] = workingSize(dims.w, dims.h, p.size?.megapixels ?? 1, p.size?.multiple ?? 16);
      const caption = buildCaption(p.caption, job.facts);
      const name = `draft-${id}.${dims.ext}`; input = path.join(cfg.comfyInput, name);
      fs.writeFileSync(input, photo);
      const flow = JSON.parse(fs.readFileSync(cfg.workflowFile, "utf8").replace(/^\uFEFF/, ""));
      /* one painting, by its own random seed, its bytes written to painted-<n>.png; `by` is when it must be done */
      const paintOne = async (n, by) => {
        const wf = patchWorkflow(flow, cfg.nodes, { image: name, w, h, caption, seed: crypto.randomInt(0, 2 ** 32), lora: p.lora });
        promptId = (await wait(signal => this.comfy("/prompt", { method: "POST", json: { prompt: wf, client_id: "draft-helper" }, timeout: 30000, signal })))?.prompt_id;
        if (typeof promptId !== "string") throw new Error("ComfyUI took no prompt");
        let img = null; const until = Date.now() + (+cfg.jobS || 240) * 1000;
        while (!img) {
          if (Date.now() > until) throw new SlowError(`ComfyUI didn't finish in ${cfg.jobS} s`);
          if (Date.now() > by) throw new SlowError(`ComfyUI didn't finish in time to send the painting back (the bridge gave the job ${job.deadlineS} s)`);
          if (!this.ours()) throw new Error("ComfyUI stopped during the painting");
          const hist = (await wait(signal => this.comfy(`/history/${encodeURIComponent(promptId)}`, { timeout: 10000, signal })))?.[promptId];
          if (hist?.status?.status_str === "error") throw new Error("ComfyUI reported an error in the workflow");
          img = hist?.outputs?.[String(cfg.nodes.out)]?.images?.[0] ?? null;
          if (!img) await wait(() => sleep(Math.max(50, Math.min(1000, by - Date.now() + 20))));   /* each second, or at the deadline */
        }
        const raw = await wait(signal => this.comfy(`/view?${new URLSearchParams({ filename: String(img.filename ?? ""), subfolder: String(img.subfolder ?? ""), type: String(img.type ?? "output") })}`, { raw: true, timeout: 30000, signal }));
        const file = path.join(tmp, `painted-${n}.png`); fs.writeFileSync(file, raw); promptId = null; return file;
      };
      const files = [await paintOne(0, deadline)], outFile = path.join(tmp, "out.png"), voted = path.join(tmp, "voted.png");
      let how = null, base = 0;
      /* 0.18.0: three paintings vote on the empty floor. Whatever goes wrong from here on (but a pause), a painting is still sent: the best
         one known, with the word why it wasn't voted. The time of a vote is kept free for it: the second and third painting end before it */
      if (job.vote) {
        if (!this.votes() || !voteFits(job.vote, dims)) { how = "failed"; this.log("the vote: not possible for this job (voting is off here, or the boxes are for another photograph)"); }
        const by = deadline - (+cfg.voteS || 60) * 1000;
        while (!how && files.length < 3) {
          if (this.training()) { how = "busy"; this.stopComfy("a training round holds the card"); break; }
          if (Date.now() > by) { how = "slow"; break; }
          try { files.push(await paintOne(files.length, by)); }
          catch (e) {
            if (e instanceof PauseError || this.stopping) throw e;
            how = e instanceof SlowError ? "slow" : "failed"; this.log(`painting ${files.length + 1} of 3: ${short(e)}`);
            if (promptId && this.ours()) { try { await wait(signal => this.comfy("/interrupt", { method: "POST", json: {}, timeout: 2000, raw: true, signal })); } catch (x) { if (x instanceof PauseError) throw x; /* else nothing to stop */ } }
            promptId = null;
          }
        }
        if (!how) {
          const facts = path.join(tmp, "vote.json"); fs.writeFileSync(facts, JSON.stringify(job.vote));
          ({ how, base } = await wait(signal => this.vote([input, facts, voted, ...files], deadline, signal)));
          if (this.stopping) throw new Error("the helper is stopping");   /* the job is given up already */
          if (how === "voted" && !fs.existsSync(voted)) how = "failed";
          if (how === "busy") this.stopComfy("a training round holds the card");
        }
      }
      const made = how === "voted" ? voted : outFile;
      if (how !== "voted") await wait(signal => this.resize([input, files[base], outFile], signal, deadline + 15000));
      if (!fs.existsSync(made)) throw new Error("resizing wrote no picture");
      const sent = await wait(signal => this.bridge(`/draft/answer/${id}${how ? `/${how}` : ""}`, fs.readFileSync(made), "image/png", { signal }));
      this.log(sent.status === 200 && sent.json?.ok ? `job ${id.slice(0, 8)} painted and sent in ${((Date.now() - t0) / 1000).toFixed(1)} s${how === "voted" ? ", voted from 3 paintings" : how ? `, one painting, not voted (${how})` : ""}` : `job ${id.slice(0, 8)}: the bridge answered ${sent.status} to the painting`);
    } catch (e) {
      if (e instanceof PauseError) {
        /* ComfyUI is stopped at once (its card is the owner's now), and only then is the bridge told */
        this.log(`paused during job ${id.slice(0, 8)}: interrupting and stopping ComfyUI, giving the job up`);
        if (promptId && this.ours()) { try { await this.comfy("/interrupt", { method: "POST", json: {}, timeout: 2000, raw: true }); } catch { /* ComfyUI is going anyway */ } }
        this.stopComfy("paused");
        await this.fail(id, "paused for the PC's owner", "paused", 10000);
      } else if (!this.stopping) {
        this.log(`job ${id.slice(0, 8)} failed: ${short(e)}`);
        if (promptId && this.ours()) { try { await this.comfy("/interrupt", { method: "POST", json: {}, timeout: 5000, raw: true }); } catch { /* nothing to stop */ } }
        await this.fail(id, short(e));
      }
    } finally {
      this.current = null;
      if (input) fs.rmSync(input, { force: true });
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { this.log(`its scratch folder stays (${short(e, 80)})`); }
      this.lastWork = Date.now();
    }
  }
  async fail(id, why, state, timeout) { try { await this.bridge("/draft/fail", { job: id, why, ...(state ? { state } : {}) }, "application/json", { timeout }); } catch (e) { this.log(`couldn't tell the bridge the job failed: ${short(e)}`); } }
  /** At start: a want-card.flag left by an earlier helper (its text starts "draft helper") is removed; anyone else's is left alone. */
  cleanStart() {
    this.voteCheck();
    try { if (fs.readFileSync(this.cfg.wantCardFlag, "utf8").startsWith("draft helper")) { fs.rmSync(this.cfg.wantCardFlag, { force: true }); this.log("removed a want-card.flag an earlier helper left"); } } catch { /* none */ }
  }
  /** On the way out (Ctrl+C, the window closing): its ComfyUI stopped, the job in hand given up (short timeout), its want-card.flag removed. */
  async shutdown(why = "the helper is stopping") {
    this.stopping = true;
    if (this.voteChild) { try { this.voteChild.kill("SIGKILL"); } catch { /* gone */ } }   /* it would outlive this program */
    this.stopComfy(why);
    if (this.madeWant) { try { fs.rmSync(this.cfg.wantCardFlag, { force: true }); } catch { /* gone */ } this.madeWant = false; }
    const id = this.current; this.current = null;
    if (id) await this.fail(id, "the helper on the PC was stopped", undefined, 3000);
  }
  /** The loop, every pollS, until stopped. Network trouble is logged at most once a minute and the loop goes on. */
  async run() {
    this.log(`draft helper started: bridge ${this.origin}, ComfyUI ${this.cfg.comfyUrl}`);
    this.cleanStart();
    while (!this.stopping) {
      try { await this.pass(); }
      catch (e) {
        if (Date.now() - this.netLogAt >= 60e3) { this.netLogAt = Date.now(); this.log(`trouble: ${short(e)} (trying again every ${this.cfg.pollS} s; said at most once a minute)`); }
      }
      await sleep((+this.cfg.pollS || 5) * 1000);
    }
  }
}

/** --init: makes the key pair once (never overwrites), locks the file to this user, prints only the public half. */
export function init(cfg) {
  const file = cfg.keyFile;
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
    if (WIN) {
      const r = spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:F`], { windowsHide: true, encoding: "utf8" });
      if (r.status !== 0) console.error(`Couldn't limit the key file to your account (icacls exit ${r.status}); do it by hand.`);
    }
    console.error(`Made a new key in ${file} (keep it on this PC; never share it).`);
  } else console.error(`A key already exists in ${file}; it is kept.`);
  const pub = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(file, "utf8"))).export({ format: "der", type: "spki" }).subarray(12).toString("base64");
  console.error("Put this line's key in the bridge's config.json as draftHelperKey:");
  console.log(pub);
}
/** --selftest: no network; the caption and size a made-up job would get, from the painter file and the workflow. */
export function selftest(cfg, photoFile) {
  const p = JSON.parse(fs.readFileSync(cfg.painterFile, "utf8").replace(/^\uFEFF/, "")), first = t => t && typeof t === "object" ? Object.keys(t)[0] : undefined;
  const dims = photoFile ? imageSize(fs.readFileSync(photoFile)) : { w: 1600, h: 1200 };
  if (!dims) throw new Error(`${photoFile} isn't a PNG or JPEG this helper can read`);
  const facts = { setting: first(p.caption?.setting), walls: first(p.caption?.walls), floor: first(p.caption?.floor), stairs: true };
  const size = workingSize(dims.w, dims.h, p.size?.megapixels ?? 1, p.size?.multiple ?? 16);
  const caption = buildCaption(p.caption, facts);
  patchWorkflow(JSON.parse(fs.readFileSync(cfg.workflowFile, "utf8").replace(/^\uFEFF/, "")), cfg.nodes, { image: "x.png", w: size[0], h: size[1], caption, seed: 1, lora: p.lora });
  return { round: p.round ?? null, lora: p.lora ?? null, photo: [dims.w, dims.h], size, facts, caption, workflow: "every node in `nodes` is there" };
}

async function main(argv) {
  const arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const cfg = loadConfig(arg("--config") ?? path.join(HERE, "draft-helper.json"));
  if (argv.includes("--init")) return init(cfg);
  if (argv.includes("--selftest")) { console.log(JSON.stringify(selftest(cfg, arg("--photo")), null, 2)); return; }
  const h = new Helper(cfg, { quiet: argv.includes("--status") });
  if (argv.includes("--status")) {
    h.voteCheck(); const s = await h.look(), r = await h.next(s.state, s.round, s.why, false);
    console.log(JSON.stringify({ bridge: { waiting: r.waiting }, helper: { ...s, votes: h.votes() } }, null, 2)); return;
  }
  if (argv.includes("--once")) { h.cleanStart(); const r = await h.pass(); h.log(`one pass: ${r.state}${r.why ? ` (${r.why})` : ""}, ${r.waiting} waiting${r.took ? ", took one" : ""}`); h.stopComfy("--once is done"); return; }
  /* stopped by Ctrl+C, the window closing or the system: the ComfyUI it started goes too */
  let leaving = false;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(sig, async () => {
    if (leaving) return; leaving = true;
    try { await h.shutdown(); } finally { h.log("draft helper stopped"); process.exit(0); }
  });
  await h.run();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(e => { console.error(short(e, 400)); process.exit(1); });
}
