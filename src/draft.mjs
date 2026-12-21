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
  if (seen.size < 10000) seen.set(h("x-draft-nonce").toLowerCase(), now);   /* only signed requests get here, so the map grows only as fast as the helper polls */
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
/** A round name the helper reports: a short string of safe characters, a finite number, or null. */
export function cleanRound(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.length <= 40 && /^[\w .:-]*$/.test(v)) return v;
  return null;
}
/** The helper's words (why it is busy or stopped), printable and at most `n` characters. */
export function cleanWhy(v, n = 120) { return typeof v === "string" ? v.replace(/[^\x20-\x7e\u00a0-\uffff]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : ""; }

/** Adds the three routes to `app` (only called when cfg.draftPainter is true). Order on each route: no query string (400), the signature
    from the headers alone (401; a bad one never reads a body), the body (capped), its sha256 against x-draft-hash (401), then the work. */
export function draftRoutes(app, cfg, painter, log) {
  const seen = new Map(), note = refusalLog(log);
  const router = express.Router();
  const where = req => `/draft${String(req.path).slice(0, 60).replace(/[^\w\/-]/g, "?")}`;
  const refuse = (req, res, why, status = 401) => {
    painter.draftRefused++; note(`refused a request to ${where(req)}: ${why}`);
    res.status(status).type("text").send(status === 401 ? "no" : "bad request");
  };
  /* the signed string holds the path only, so a query is refused before anything else (a proxy may re-encode one) */
  router.use((req, res, next) => String(req.originalUrl ?? req.url).includes("?") ? refuse(req, res, "a query string", 400) : next());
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
    const b = json(req); if (!b || !STATES.includes(b.state)) return res.status(400).type("text").send("bad request");
    painter.draftSeen(b.state, cleanRound(b.round), cleanWhy(b.why));
    const job = b.take === true && b.state === "ready" ? await painter.draftTake() : null;
    res.json({ waiting: painter.draftWaiting(), job });
  });
  /* the job's id is in the path (signed); the round is the one the helper reported when it took the job */
  router.post("/answer/:job", signed, raw(`${Math.max(1, Math.min(200, +cfg.draftMaxMB || 20))}mb`), hashed, async (req, res) => {
    const job = painter.draftTaken(jobId(req.params.job)); if (!job) return res.status(404).type("text").send("no such job");
    const b = req.rawBody, png = b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), jpg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (!png && !jpg) return res.status(415).type("text").send("not a PNG or JPEG");
    res.json({ ok: await painter.draftAnswer(job, b, png ? "png" : "jpg") });
  });
  router.post("/fail", signed, raw("16kb"), hashed, async (req, res) => {
    const b = json(req); if (!b) return res.status(400).type("text").send("bad request");
    const job = painter.draftTaken(jobId(b.job)); if (!job) return res.status(404).type("text").send("no such job");
    await painter.draftGaveUp(job, cleanWhy(b.why), ["busy", "paused"].includes(b.state) ? b.state : null);
    res.json({ ok: true });
  });
  /* a body over its limit is 413, one the parser can't take (a compressed one) its own status; never the error's words */
  router.use((err, req, res, next) => { const st = [413, 415].includes(err?.status) ? err.status : 400; log("draft", `refused a body to ${where(req)} (${st})`); if (!res.headersSent) res.status(st).type("text").send(st === 413 ? "too large" : "bad request"); });
  app.use("/draft", router);   /* mounted on /draft only: its error answers never touch the other routes */
}
