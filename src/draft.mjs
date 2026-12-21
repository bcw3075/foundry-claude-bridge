/* The draft painter's door (0.16.0): a helper on the owner's own PC paints draft floors with a local model, for nothing. The PC fetches the work
   (the owner's choice, 2026-12-20): it polls these routes with signed requests, the bridge never calls it. The routes face the public internet
   through the tunnel, so everything here treats its input as hostile: every request is signed with the helper's Ed25519 key (its public half,
   draftHelperKey, is in config.json; the bridge holds no secret for it), bodies are read raw and capped, job ids are 128-bit random hex the bridge
   makes, and nothing from a request is used in a file path. Off (the routes don't exist, so they answer 404 like any unknown path) unless
   draftPainter is true. The work itself (the queue, the answers to the module) is the painter's (src/painter.mjs). */
import crypto from "node:crypto";
import express from "express";

const STATES = ["ready", "busy", "paused"];
/* the DER head of an Ed25519 SubjectPublicKeyInfo, before the raw 32 bytes */
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const keys = new Map();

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

/** The string the helper signs: method, the path with its query as sent, the time, the nonce and the body's sha256 (hex), one per line. */
export function draftSigned(method, url, time, nonce, body) {
  return `${String(method).toUpperCase()}\n${url}\n${time}\n${nonce}\n${crypto.createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex")}`;
}

/** Whether a request carries the helper's signature: null when it does, else the reason in a few words (for the log; never a header's value).
    `seen` (nonce -> time) is kept by the caller: a nonce is remembered for 150 s once a request with it is accepted, and pruned here. */
export function verifyDraft(cfg, req, rawBody, seen, now = Date.now()) {
  const pre = draftHeaders(cfg, req, seen, now); if (pre) return pre;
  const key = helperKey(cfg.draftHelperKey), time = req.headers["x-draft-time"], nonce = req.headers["x-draft-nonce"], sig = req.headers["x-draft-sig"];
  const url = String(req?.originalUrl ?? req?.url ?? "");
  if (!url.startsWith("/") || url.length > 2048) return "bad address";
  let ok = false;
  try { ok = crypto.verify(null, Buffer.from(draftSigned(req.method, url, time, nonce, Buffer.isBuffer(rawBody) ? rawBody : Buffer.alloc(0))), key, Buffer.from(sig, "base64")); } catch { ok = false; }
  if (!ok) return "wrong signature";
  if (seen.size < 10000) seen.set(nonce.toLowerCase(), now);   /* only signed requests get here, so the map grows only as fast as the helper polls */
  return null;
}

/** The checks that need no body (the key, the headers' form, the time, the nonce): run before a body is read, so a request that fails them
    never gets as far as reading up to draftMaxMB. null, or the reason. */
export function draftHeaders(cfg, req, seen, now = Date.now()) {
  if (!helperKey(cfg?.draftHelperKey)) return "no helper key in the config";
  const h = n => { const v = req?.headers?.[n]; return typeof v === "string" ? v : ""; };
  const time = h("x-draft-time"), nonce = h("x-draft-nonce"), sig = h("x-draft-sig");
  if (!/^\d{10,16}$/.test(time) || !/^[0-9a-fA-F]{16,64}$/.test(nonce) || !/^[A-Za-z0-9+/]{86}(==)?$/.test(sig)) return "missing or malformed headers";
  if (Math.abs(now - Number(time)) > 60e3) return "time more than 60 s off";
  for (const [n, t] of seen) if (now - t > 150e3) seen.delete(n);
  if (seen.has(nonce.toLowerCase())) return "nonce used before";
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

/** Adds the three routes to `app` (only called when cfg.draftPainter is true). */
export function draftRoutes(app, cfg, painter, log) {
  const seen = new Map(), refusals = []; let lockedUntil = 0;
  const router = express.Router();
  /* 30 refusals in 10 minutes shut the door for 10 minutes, answered 429 without verifying anything (in memory) */
  router.use((req, res, next) => { if (Date.now() < lockedUntil) return res.status(429).type("text").send("later"); next(); });
  const raw = limit => express.raw({ type: () => true, limit, inflate: false });
  const refuse = (req, res, why) => {
    const now = Date.now(); painter.draftRefused++; refusals.push(now);
    while (refusals.length && now - refusals[0] > 600e3) refusals.shift();
    log("draft", `refused a request to /draft${req.path}: ${why}`);
    if (refusals.length >= 30) { lockedUntil = now + 600e3; refusals.length = 0; log("draft", "30 refused requests in 10 minutes: the door answers 429 for 10 minutes"); }
    res.status(401).type("text").send("no");
  };
  const headed = (req, res, next) => { const why = draftHeaders(cfg, req, seen); return why ? refuse(req, res, why) : next(); };
  const signed = (req, res, next) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), why = verifyDraft(cfg, req, body, seen);
    if (!why) { req.rawBody = body; return next(); }
    refuse(req, res, why);
  };
  const json = req => { try { const j = JSON.parse(req.rawBody.toString("utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { return null; } };
  const jobId = v => typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null;

  router.post("/next", headed, raw("16kb"), signed, async (req, res) => {
    const b = json(req); if (!b || !STATES.includes(b.state)) return res.status(400).type("text").send("bad request");
    painter.draftSeen(b.state, cleanRound(b.round), cleanWhy(b.why));
    const job = b.take === true && b.state === "ready" ? await painter.draftTake() : null;
    res.json({ waiting: painter.draftWaiting(), job });
  });
  router.post("/answer", headed, raw(`${Math.max(1, Math.min(200, +cfg.draftMaxMB || 20))}mb`), signed, async (req, res) => {
    const job = painter.draftTaken(jobId(req.query.job)); if (!job) return res.status(404).type("text").send("no such job");
    const b = req.rawBody, png = b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), jpg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (!png && !jpg) return res.status(415).type("text").send("not a PNG or JPEG");
    const ok = await painter.draftAnswer(job, b, png ? "png" : "jpg", req.query.round === undefined ? undefined : cleanRound(String(req.query.round)));
    res.json({ ok });
  });
  router.post("/fail", headed, raw("16kb"), signed, async (req, res) => {
    const b = json(req); if (!b) return res.status(400).type("text").send("bad request");
    const job = painter.draftTaken(jobId(b.job)); if (!job) return res.status(404).type("text").send("no such job");
    await painter.draftGaveUp(job, cleanWhy(b.why), ["busy", "paused"].includes(b.state) ? b.state : null);
    res.json({ ok: true });
  });
  /* a body over its limit is 413, one the parser can't take (a compressed one) its own status; never the error's words */
  router.use((err, req, res, next) => { const st = [413, 415].includes(err?.status) ? err.status : 400; log("draft", `refused a body to /draft${req.path} (${st})`); if (!res.headersSent) res.status(st).type("text").send(st === 413 ? "too large" : "bad request"); });
  app.use("/draft", router);   /* mounted on /draft only: its 429 guard and error answers never touch the other routes */
}
