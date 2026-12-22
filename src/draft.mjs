/* The draft painter's door (0.16.0): a helper on the owner's own PC paints draft floors with a local model, for nothing. The PC fetches the work
   (the owner's choice, 2026-12-20): it polls these routes with signed requests, the bridge never calls it. The routes face the public internet
   through the tunnel, so everything here treats its input as hostile: every request is signed with the helper's Ed25519 key (its public half,
   draftHelperKey, is in config.json; the bridge holds no secret for it), bodies are read raw and capped, job ids are 128-bit random hex the bridge
   makes, and nothing from a request is used in a file path. Off (the routes don't exist, so they answer 404 like any unknown path) unless
   draftPainter is true. The work itself (the queue, the answers to the module) is the painter's (src/painter.mjs). */
import crypto from "node:crypto";
import express from "express";

const STATES = ["ready", "busy", "paused"];
/* 0.18.0: how a painting whose ask carried a vote was made: voted from three, or one painting and why (the last part of the answer's path) */
const HOWS = ["voted", "failed", "slow", "busy", "nofloor"];
/* the DER head of an Ed25519 SubjectPublicKeyInfo, before the raw 32 bytes */
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const keys = new Map();
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The helper's public key from config (base64 of the raw 32 bytes, base64 SPKI DER, or PEM), or null when there is none or it isn't Ed25519. */
export function helperKey(text) {
  const t = typeof text === "string" ? text.trim() : "";
  if (!t || t.length > 2000) return null;
  if (keys.has(t)) return keys.get(t);
  let k = null;
  try {
    if (/-----BEGIN PUBLIC KEY-----/.test(t)) k = crypto.createPublicKey(t);
    else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) {
      const raw = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      k = raw.length === 32 ? crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" }) : crypto.createPublicKey({ key: raw, format: "der", type: "spki" });
    }
    if (k?.asymmetricKeyType !== "ed25519") k = null;
  } catch { k = null; }
  if (keys.size > 20) keys.clear();
  keys.set(t, k); return k;
}

/** The sha256 (lowercase hex) of a body's bytes; of zero bytes when there is none. */
export function bodyHash(body) { return crypto.createHash("sha256").update(Buffer.isBuffer(body) ? body : Buffer.alloc(0)).digest("hex"); }

/** The string the helper signs (0.16.0, after review): method, the path only (never a query: a proxy may re-encode one), the time, the nonce
    and the body's sha256 as sent in x-draft-hash, one per line. */
export function draftSigned(method, path, time, nonce, hash) { return `${String(method).toUpperCase()}\n${path}\n${time}\n${nonce}\n${hash}`; }

/** Whether a request carries the helper's signature, from its headers alone (the body is read only after this passes, and then must match
    x-draft-hash): null when it does, else the reason in a few words (for the log; never a header's value). The signed path is
    req.baseUrl + req.path (e.g. /draft/answer/<job>). `seen` (nonce -> time) is kept by the caller: a nonce is remembered for 150 s once its
    signature passes, and pruned here. */
export function verifyDraft(cfg, req, seen, now = Date.now()) {
  const pre = draftHeaders(cfg, req, seen, now); if (pre) return pre;
  const h = n => req.headers[n], path = `${req?.baseUrl ?? ""}${req?.path ?? ""}`;
  if (!/^\/[\w\/-]{0,200}$/.test(path)) return "bad address";
  let ok = false;
  try { ok = crypto.verify(null, Buffer.from(draftSigned(req.method, path, h("x-draft-time"), h("x-draft-nonce"), h("x-draft-hash"))), helperKey(cfg.draftHelperKey), Buffer.from(h("x-draft-sig"), "base64")); } catch { ok = false; }
  if (!ok) return "wrong signature";
  /* only signed requests get here, so the map grows only as fast as the helper polls; a full one refuses rather than let a nonce through unrecorded */
  if (seen.size >= 10000) return "too many requests at once";
  seen.set(h("x-draft-nonce").toLowerCase(), now);
  return null;
}

/** The checks on the headers' form (the key, the headers, the time, the nonce), part of verifyDraft. null, or the reason. */
export function draftHeaders(cfg, req, seen, now = Date.now()) {
  if (!helperKey(cfg?.draftHelperKey)) return "no helper key in the config";
  const h = n => { const v = req?.headers?.[n]; return typeof v === "string" ? v : ""; };
  const time = h("x-draft-time"), nonce = h("x-draft-nonce"), sig = h("x-draft-sig"), hash = h("x-draft-hash");
  if (!/^\d{10,16}$/.test(time) || !/^[0-9a-fA-F]{16,64}$/.test(nonce) || !/^[A-Za-z0-9+/]{86}(==)?$/.test(sig) || !/^[0-9a-f]{64}$/.test(hash)) return "missing or malformed headers";
  if (Math.abs(now - Number(time)) > 60e3) return "time more than 60 s off";
  for (const [n, t] of seen) if (now - t > 150e3) seen.delete(n);
  if (seen.has(nonce.toLowerCase())) return "nonce used before";
  return null;
}
/** The refusal log's throttle (0.16.0, after review: a lockout let any stranger shut the door on the real helper, so nothing is locked; only
    the log is held to one line per `everyMs`, the next line saying how many were refused since the last). Returns note(line, now). */
export function refusalLog(log, everyMs = 10e3) {
  let last = -Infinity, quiet = 0;
  return (line, now = Date.now()) => {
    if (now - last < everyMs) { quiet++; return false; }
    log("draft", `${line}${quiet ? ` (and ${quiet} more refused since the last line)` : ""}`); last = now; quiet = 0; return true;
  };
}
/** A picture's declared pixel size (0.16.0, after review 2), read from its header without decoding it: PNG's IHDR, or a JPEG's first SOF0, SOF1
    or SOF2 frame header (found by walking the markers). { w, h, ext }, or null when it can't be read. */
export function pictureSize(b) {
  if (!Buffer.isBuffer(b)) return null;
  if (b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG)) return b.toString("latin1", 12, 16) === "IHDR" ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20), ext: "png" } : null;
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }                                         /* fill bytes */
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }          /* markers without a length */
    if (m === 0xd9 || m === 0xda) return null;                                 /* the end, or the scan data, before any frame header */
    const len = b.readUInt16BE(i + 2); if (len < 2) return null;
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) return i + 9 <= b.length && len >= 7 ? { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), ext: "jpg" } : null;
    i += 2 + len;
  }
  return null;
}
/** Why a picture's declared size is refused (0.16.0, after review 2), or null: unreadable, a side over 8192, or over 40,000,000 pixels. */
export function pictureTooBig(b) {
  const d = pictureSize(b);
  if (!d || !(d.w > 0) || !(d.h > 0)) return "its size can't be read";
  if (d.w > 8192 || d.h > 8192) return `a side is over 8192 pixels (${d.w} x ${d.h})`;
  if (d.w * d.h > 40e6) return `it is over 40,000,000 pixels (${d.w} x ${d.h})`;
  return null;
}
/** A round name the helper reports: a short string of safe characters, a finite number, or null. */
export function cleanRound(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.length <= 40 && /^[\w .:-]*$/.test(v)) return v;
  return null;
}
/** The helper's words (why it is busy or stopped), printable and at most `n` characters. */
export function cleanWhy(v, n = 120) { return typeof v === "string" ? v.replace(/[^\x20-\x7e\u00a0-\uffff]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : ""; }

/** Adds the routes to `app` (only called when cfg.draftPainter is true). First, on any request: the raw address must be /draft/ and at
    most 200 of [A-Za-z0-9_/-] (400; a query string or a malformed percent-escape never reaches route matching). Then on each route: the signature
    from the headers alone (401; a bad one never reads a body), the body (capped), its sha256 against x-draft-hash (401), then the work. Every
    refusal (400, 401, 404, 413, 415) is counted, logged only through the throttled `note`, and closes the connection. */
export function draftRoutes(app, cfg, painter, log) {
  const seen = new Map(), note = refusalLog(log);
  const router = express.Router();
  const where = req => String(req.originalUrl ?? req.url ?? "").slice(0, 60).replace(/[^\w\/-]/g, "?");
  const TEXT = { 400: "bad request", 401: "no", 404: "no such job", 413: "too large", 415: "not a PNG or JPEG" };
  const refuse = (req, res, why, status = 401, text = TEXT[status]) => {
    painter.draftRefused++; note(`refused a request to ${where(req)} (${status}): ${why}`);
    if (res.headersSent) return;
    res.set("Connection", "close").status(status).type("text").send(text ?? "bad request");
  };
  /* the raw address, before any route is matched: the signed string holds the path only (a proxy may re-encode a query), and nothing
     percent-escaped is ever decoded */
  router.use((req, res, next) => {
    const raw = String(req.originalUrl ?? req.url ?? "");
    if (raw.includes("?")) return refuse(req, res, "a query string", 400);
    return /^\/draft\/[\w\/-]{0,200}$/.test(raw) ? next() : refuse(req, res, "bad address", 400);
  });
  const raw = limit => express.raw({ type: () => true, limit, inflate: false });
  const signed = (req, res, next) => { const why = verifyDraft(cfg, req, seen); return why ? refuse(req, res, why) : next(); };
  const hashed = (req, res, next) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (bodyHash(body) !== req.headers["x-draft-hash"]) return refuse(req, res, "body doesn't match its hash");
    req.rawBody = body; next();
  };
  const json = req => { try { const j = JSON.parse(req.rawBody.toString("utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { return null; } };
  const jobId = v => typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null;

  router.post("/next", signed, raw("16kb"), hashed, async (req, res) => {
    const b = json(req); if (!b || !STATES.includes(b.state)) return refuse(req, res, "not a poll", 400);
    painter.draftSeen(b.state, cleanRound(b.round), cleanWhy(b.why), b.vote === true);
    /* a job handed out on a connection that closed before the answer was fully written goes back to waiting (unless it is being answered) */
    let given = null;
    res.on("close", () => { if (given && !res.writableFinished) painter.draftUntake(given); });
    const job = b.take === true && b.state === "ready" ? await painter.draftTake() : null;
    given = job?.id ?? null;
    if (given && (res.destroyed || req.socket?.destroyed)) { painter.draftUntake(given); return; }
    res.json({ waiting: painter.draftWaiting(), job });
  });
  /* the job's id is in the path (signed); the round is the one the helper reported when it took the job */
  /* 0.18.0: a job with a vote is answered at /answer/<job>/<how>, one of HOWS; the plain path is any other job's, and an older helper's */
  router.post(["/answer/:job", "/answer/:job/:how"], signed, raw(`${Math.max(1, Math.min(200, +cfg.draftMaxMB || 20))}mb`), hashed, async (req, res) => {
    const job = painter.draftTaken(jobId(req.params.job)); if (!job) return refuse(req, res, "no such job", 404);
    const how = req.params.how ?? null; if (how !== null && !HOWS.includes(how)) return refuse(req, res, "not a way a painting is made", 400);
    const b = req.rawBody, png = b.length > 8 && b.subarray(0, 8).equals(PNG_SIG), jpg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (!png && !jpg) return refuse(req, res, "not a PNG or JPEG", 415);
    const big = pictureTooBig(b); if (big) return refuse(req, res, `the picture: ${big}`, 415, "picture size refused");
    res.json({ ok: await painter.draftAnswer(job, b, png ? "png" : "jpg", how) });
  });
  router.post("/fail", signed, raw("16kb"), hashed, async (req, res) => {
    const b = json(req); if (!b) return refuse(req, res, "not a failure note", 400);
    const job = painter.draftTaken(jobId(b.job)); if (!job) return refuse(req, res, "no such job", 404);
    await painter.draftGaveUp(job, cleanWhy(b.why), ["busy", "paused"].includes(b.state) ? b.state : null);
    res.json({ ok: true });
  });
  /* a body over its limit is 413, one the parser can't take (a compressed one) its own status, anything else 400; never the error's words */
  router.use((err, req, res, next) => { const st = [413, 415].includes(err?.status) ? err.status : 400; refuse(req, res, `the body (${st})`, st); });
  app.use("/draft", router);   /* mounted on /draft only: its error answers never touch the other routes */
}
