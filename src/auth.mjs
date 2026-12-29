/* A single-owner OAuth 2.0 authorization server, just enough for Claude to connect:
   dynamic client registration, PKCE authorization code, rotating refresh tokens.
   Approval is one passphrase typed by the owner on the consent page; nothing else can mint a token. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { InvalidTokenError, InvalidGrantError, InvalidRequestError, InvalidClientMetadataError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

const rand = (n = 32) => crypto.randomBytes(n).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

export function hashPassphrase(pass) {
  const salt = crypto.randomBytes(16).toString("base64url");
  const hash = crypto.scryptSync(pass.normalize("NFKC"), salt, 64).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}
export function checkPassphrase(pass, stored) {
  if (typeof stored !== "string" || typeof pass !== "string") return false;
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;   /* a stored hash in another shape: run npm run setup again */
  const got = crypto.scryptSync(pass.normalize("NFKC"), salt, 64);
  const want = Buffer.from(hash, "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** JSON file store with atomic writes; small enough to rewrite whole. */
class JsonStore {
  constructor(file, init) {
    this.file = file;
    if (!fs.existsSync(file)) { this.data = init; return; }
    try { this.data = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { throw new Error(`${file} is damaged (${e.message}). Move it aside and start again; then approve the connector in Claude again.`); }
  }
  save() { const tmp = this.file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2)); fs.renameSync(tmp, this.file); }
}

/* Lookup tables keyed by what a caller sends: no inherited keys, and only records that belong to a client count (0.10.0). */
const table = () => Object.create(null);
const isRecord = r => !!r && typeof r === "object" && typeof r.client_id === "string" && r.client_id.length > 0;
/** Copy a loaded object into a plain table, keeping only well-formed records; returns [table, dropped]. */
const cleanTable = (obj) => { const t = table(); let dropped = 0; for (const [k, v] of Object.entries(obj && typeof obj === "object" ? obj : {})) { if (isRecord(v)) t[k] = v; else dropped++; } return [t, dropped]; };
/** Two resource addresses match the way the SDK's bearer check matches them: fragment and one trailing slash aside. */
const comparable = v => { try { const u = new URL(String(v)); u.hash = ""; return u.href.endsWith("/") ? u.href.slice(0, -1) : u.href; } catch { return null; } };
const sameResource = (a, b) => comparable(a) !== null && comparable(a) === comparable(b);
/** The record stored under key, only when it is the table's own, well-formed entry. */
const lookup = (t, key) => typeof key === "string" && Object.hasOwn(t, key) && isRecord(t[key]) ? t[key] : undefined;
/* tokens are stored by their sha256 only (0.13.0), so a copy of tokens.json opens nothing; a random token never holds ":" */
const HASHED = "s256:";
export const tokenKey = t => HASHED + crypto.createHash("sha256").update(String(t)).digest("hex");
const stored = (t, token) => typeof token === "string" && token ? lookup(t, tokenKey(token)) : undefined;

const escape = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export class BridgeAuthProvider {
  constructor(cfg, log) {
    this.cfg = cfg; this.log = log;
    this.clients = new JsonStore(path.join(cfg.dataDir, "clients.json"), {});
    this.tokens = new JsonStore(path.join(cfg.dataDir, "tokens.json"), { access: {}, refresh: {} });
    /* every token is for this bridge's own /mcp address */
    this.resource = new URL("/mcp", cfg.publicUrl).href;
    let dropped = 0, n;
    [this.clients.data, n] = cleanTable(this.clients.data); dropped += n;
    const raw = this.tokens.data && typeof this.tokens.data === "object" ? this.tokens.data : {};
    this.tokens.data = { access: table(), refresh: table() };
    [this.tokens.data.access, n] = cleanTable(raw.access); dropped += n;
    [this.tokens.data.refresh, n] = cleanTable(raw.refresh); dropped += n;
    if (dropped) { this.log("auth", `dropped ${dropped} stored entr${dropped === 1 ? "y" : "ies"} with no client`); this.clients.save(); this.tokens.save(); }
    /* tokens from before 0.13.0 were stored as they are: store their hash instead; the connections keep working */
    let moved = 0;
    for (const kind of ["access", "refresh"]) {
      const t = this.tokens.data[kind];
      for (const k of Object.keys(t)) if (!k.startsWith(HASHED)) { const v = t[k]; delete t[k]; t[tokenKey(k)] = v; moved++; }
    }
    for (const r of Object.values(this.tokens.data.refresh)) if (typeof r.access === "string" && !r.access.startsWith(HASHED)) r.access = tokenKey(r.access);
    if (moved) { this.tokens.save(); this.log("auth", `stored ${moved} token${moved === 1 ? "" : "s"} by hash only`); }
    this.pending = new Map();   /* authorization requests awaiting the passphrase */
    this.codes = new Map();     /* issued authorization codes */
    this.attempts = new Map();  /* wrong passphrase times by caller address (0.12.0: one list for all let a stranger lock the owner out) */
    this.posts = new Map();     /* /approve posts by caller address, for a rate limit */
    this.tidyClients();
    this.clientsStore = {
      getClient: id => lookup(this.clients.data, id),
      registerClient: client => {
        /* only clients that send the owner back to an address on the list (0.11.0): a look-alike request can't send the approval elsewhere */
        const uris = Array.isArray(client.redirect_uris) ? client.redirect_uris.map(String) : [];
        const bad = uris.find(u => !this.redirectAllowed(u));
        if (!uris.length || bad) throw new InvalidClientMetadataError(`This bridge only connects to Claude: ${bad ? JSON.stringify(bad) + " is" : "no return address is"} not on its list (allowedRedirects in config.json).`);
        const full = { ...client, client_id: rand(16), client_id_issued_at: now() };
        /* keep the store small: one unused registration per name and redirect set is plenty */
        const used = this.usedClients();
        for (const [id, c] of Object.entries(this.clients.data)) if (!used.has(id) && JSON.stringify(c.redirect_uris) === JSON.stringify(full.redirect_uris) && c.client_name === full.client_name) delete this.clients.data[id];
        this.clients.data[full.client_id] = full; this.tidyClients(); this.clients.save();
        this.log("auth", `registered client ${full.client_name ?? full.client_id}`);
        return full;
      }
    };
  }

  /** The ids of clients in use: with a token, or in the middle of an approval. */
  usedClients() { return new Set([...Object.values(this.tokens.data.access), ...Object.values(this.tokens.data.refresh), ...this.pending.values(), ...this.codes.values()].map(r => r.client_id)); }

  /** Keep clients.json small (0.13.0): a client that never got a token goes after a day, and at most 50 stay (those without a token go first, oldest first). */
  tidyClients() {
    const used = this.usedClients();
    const c = this.clients.data, t = now(), before = Object.keys(c).length;
    for (const [id, v] of Object.entries(c)) if (!used.has(id) && t - (Number(v.client_id_issued_at) || 0) > 86400) delete c[id];
    const spare = Object.entries(c).filter(([id]) => !used.has(id)).sort((a, b) => (Number(a[1].client_id_issued_at) || 0) - (Number(b[1].client_id_issued_at) || 0));
    while (Object.keys(c).length > 50 && spare.length) delete c[spare.shift()[0]];
    const gone = before - Object.keys(c).length;
    if (gone) { this.log("auth", `forgot ${gone} client${gone === 1 ? "" : "s"} that never connected`); this.clients.save(); }
  }

  /** Whether an approval may be sent to this address: exactly one of allowedRedirects. */
  redirectAllowed(uri) { return typeof uri === "string" && (this.cfg.allowedRedirects ?? []).includes(uri); }

  /* ---- authorization: show the consent page ---- */
  async authorize(client, params, res) {
    this.sweep();
    if (!this.redirectAllowed(params.redirectUri)) throw new InvalidRequestError("That return address is not on this bridge's list.");
    /* a bounded list of open requests: the oldest goes first */
    while (this.pending.size >= 200) this.pending.delete(this.pending.keys().next().value);
    const id = rand(16);
    this.pending.set(id, { client_id: client.client_id, ...params, created: now() });
    this.pageHeaders(res);
    res.end(this.consentPage(id, client));
  }

  /** The consent page may not be framed by another site, and may only post to the bridge and return to a listed address. */
  pageHeaders(res) {
    const back = [...new Set((this.cfg.allowedRedirects ?? []).map(u => { try { return new URL(u).origin; } catch { return null; } }).filter(Boolean))].join(" ");
    res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${back}; frame-ancestors 'none'; base-uri 'none'`);
  }

  consentPage(id, client, error = "") {
    const name = escape(client.client_name ?? client.client_id);
    const p = this.pending.get(id), host = (() => { try { return escape(new URL(p?.redirectUri).host); } catch { return "?"; } })();
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Approve a connection</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#1d1a17;color:#efe8da;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#2a2521;padding:28px 32px;border-radius:12px;max-width:420px;box-shadow:0 8px 30px #0008}h1{font-size:20px;margin:0 0 8px}p{margin:8px 0;color:#cfc6b4}
input{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border-radius:8px;border:1px solid #574c40;background:#1d1a17;color:#efe8da;margin:12px 0}
button{font-size:16px;padding:10px 18px;border-radius:8px;border:0;cursor:pointer}.ok{background:#c7793b;color:#1d1a17;font-weight:600}.no{background:#3b332d;color:#efe8da;margin-left:8px}.err{color:#ff9c7a}.host{font-size:24px;font-weight:700;color:#efe8da;margin:4px 0 8px}</style></head>
<body><form method="post" action="/approve"><h1>Foundry Claude Bridge</h1>
<p><b>${name}</b> wants to use your Foundry bridge. Approve it only if you just added this connector in Claude yourself.</p>
<p>After you approve, you go back to:</p><p class="host">${host}</p>
${error ? `<p class="err">${escape(error)}</p>` : ""}
<input type="hidden" name="request" value="${id}">
<label>Approval passphrase<input type="password" name="passphrase" autocomplete="current-password" autofocus required></label>
<button class="ok" name="decision" value="approve">Approve</button><button class="no" name="decision" value="deny">Deny</button></form></body></html>`;
  }

  /* POST /approve from the consent page */
  async handleApprove(req, res) {
    const { request, passphrase, decision } = req.body ?? {};
    /* every answer from here is about this one request: at most 30 posts per caller in 15 minutes */
    const ip = String(req.ip ?? "?"), t = Date.now(), win = 15 * 60 * 1000;
    const recent = (map, key) => { const l = (map.get(key) ?? []).filter(a => t - a < win); if (l.length) map.set(key, l); else map.delete(key); return l; };
    if (this.posts.size > 5000) this.posts.clear();
    const posted = recent(this.posts, ip); posted.push(t); this.posts.set(ip, posted);
    if (posted.length > 30) { res.status(429).type("text").send("Too many attempts. Wait 15 minutes."); return; }
    const p = this.pending.get(request);
    if (!p) { res.status(400).type("text").send("That approval request has expired. Add the connector again in Claude."); return; }
    const client = lookup(this.clients.data, p.client_id);
    if (!this.redirectAllowed(p.redirectUri)) { this.pending.delete(request); res.status(400).type("text").send("That return address is not on this bridge's list."); return; }
    const back = (extra) => { const u = new URL(p.redirectUri); for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v); if (p.state) u.searchParams.set("state", p.state); return u.href; };
    if (decision !== "approve") { this.pending.delete(request); this.log("auth", "connection denied by owner"); res.redirect(back({ error: "access_denied", error_description: "The owner denied the connection." })); return; }
    /* 8 wrong tries per caller in 15 minutes, and 200 from everyone together (a guard against many addresses guessing at once) */
    const mine = recent(this.attempts, ip), all = [...this.attempts.values()].reduce((n, l) => n + l.filter(a => t - a < win).length, 0);
    if (mine.length >= 8 || all >= 200) { res.status(429).type("text").send("Too many attempts. Wait 15 minutes."); return; }
    if (!checkPassphrase(passphrase, this.cfg.passphrase)) { if (this.attempts.size > 5000) this.attempts.clear(); mine.push(t); this.attempts.set(ip, mine); this.log("auth", "wrong passphrase"); this.pageHeaders(res); res.end(this.consentPage(request, client, "That passphrase is wrong.")); return; }
    this.pending.delete(request);
    const code = rand(32);
    this.codes.set(code, { ...p, created: now() });
    this.log("auth", `connection approved for ${client?.client_name ?? p.client_id}`);
    res.redirect(back({ code }));
  }

  async challengeForAuthorizationCode(client, code) {
    const c = this.codes.get(code); if (!c || c.client_id !== client.client_id) throw new InvalidGrantError("Unknown authorization code.");
    return c.codeChallenge;
  }

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    const c = this.codes.get(code); this.codes.delete(code);
    if (!c || c.client_id !== client.client_id) throw new InvalidGrantError("Unknown authorization code.");
    if (now() - c.created > 300) throw new InvalidGrantError("Authorization code expired.");
    if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidRequestError("redirect_uri does not match.");
    if (resource && c.resource && resource.href !== c.resource.href) throw new InvalidRequestError("resource does not match.");
    return this.issue(client.client_id, c.scopes ?? [], (c.resource ?? resource)?.href);
  }

  async exchangeRefreshToken(client, refreshToken, scopes, resource) {
    const r = stored(this.tokens.data.refresh, refreshToken);
    if (!r || typeof client?.client_id !== "string" || r.client_id !== client.client_id) throw new InvalidGrantError("Unknown refresh token.");
    /* check before rotating, so a refused request leaves the caller's tokens working */
    if (resource && !sameResource(resource.href, this.resource)) throw new InvalidRequestError("resource does not match.");
    delete this.tokens.data.refresh[tokenKey(refreshToken)];
    if (typeof r.access === "string" && Object.hasOwn(this.tokens.data.access, r.access)) delete this.tokens.data.access[r.access];
    return this.issue(client.client_id, scopes?.length ? scopes : r.scopes, r.resource);
  }

  issue(client_id, scopes, resource) {
    if (typeof client_id !== "string" || !client_id || !lookup(this.clients.data, client_id)) throw new InvalidGrantError("Unknown client.");
    if (scopes === undefined || scopes === null) scopes = [];
    if (!Array.isArray(scopes) || !scopes.every(s => typeof s === "string")) throw new InvalidRequestError("Bad scope.");
    if (resource !== undefined && resource !== null && !sameResource(resource, this.resource)) throw new InvalidRequestError("resource does not match.");
    resource = this.resource;
    const access = rand(32), refresh = rand(32), exp = now() + this.cfg.accessTokenTtl;
    this.tokens.data.access[tokenKey(access)] = { client_id, scopes, resource, expires: exp };
    this.tokens.data.refresh[tokenKey(refresh)] = { client_id, scopes, resource, access: tokenKey(access), created: now() };
    this.prune(); this.tokens.save();
    return { access_token: access, token_type: "bearer", expires_in: this.cfg.accessTokenTtl, refresh_token: refresh, scope: scopes.join(" ") || undefined };
  }

  async verifyAccessToken(token) {
    const a = stored(this.tokens.data.access, token);
    if (!a || typeof a.resource !== "string") throw new InvalidTokenError("Unknown token.");
    if (typeof a.expires !== "number" || a.expires <= now()) throw new InvalidTokenError("Token expired.");
    return { token, clientId: a.client_id, scopes: a.scopes ?? [], expiresAt: a.expires, resource: a.resource ? new URL(a.resource) : undefined };
  }

  async revokeToken(client, { token }) {
    if (typeof client?.client_id !== "string") return;
    let changed = false;
    if (stored(this.tokens.data.access, token)?.client_id === client.client_id) { delete this.tokens.data.access[tokenKey(token)]; changed = true; }
    if (stored(this.tokens.data.refresh, token)?.client_id === client.client_id) { delete this.tokens.data.refresh[tokenKey(token)]; changed = true; }
    if (changed) this.tokens.save();
  }

  /** Forget every token, so each Claude connection must be approved again. */
  revokeAll() { this.tokens.data = { access: table(), refresh: table() }; this.tokens.save(); }

  prune() {
    const t = now();
    for (const [k, v] of Object.entries(this.tokens.data.access)) if (v.expires + 86400 < t) delete this.tokens.data.access[k];
    for (const [k, v] of Object.entries(this.tokens.data.refresh)) if (v.created + 90 * 86400 < t) delete this.tokens.data.refresh[k];
  }
  sweep() {
    const t = now();
    for (const [k, v] of this.pending) if (t - v.created > 600) this.pending.delete(k);
    for (const [k, v] of this.codes) if (t - v.created > 300) this.codes.delete(k);
  }
}
