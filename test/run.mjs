/* End-to-end test: stub Foundry → bridge → OAuth handshake the way Claude does it → every tool through an MCP client. */
import { FoundryClient } from "../src/foundry.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startStub } from "./stub-foundry.mjs";
import { helperTests } from "./draft-helper.mjs";
import { tableShowOnce } from "../src/tools.mjs";
import { tableTests } from "./table.mjs";
import { hashPassphrase, tokenKey } from "../src/auth.mjs";
import { playwrightIn, noScripts } from "../src/update.mjs";
import { askTools, costOf, failureWords, hardFailure, notionLine, notionTitle, planOf, ApiWorker } from "../src/worker.mjs";
import { cleanAsk, BenchLane } from "../src/bench.mjs";
import { imageOf, errorWords, paintCost, paintTarget, photoUrl, scrubKey, readKey, grantExtra, textOf, lookCost, tokensOf, usageCost, thinkingOf, batchStateOf, batchResultOf, dayOf, modelOf, maskUrl, hasMask, isDraft, draftFacts, draftVote, draftWait, Painter } from "../src/painter.mjs";
import { verifyDraft, helperKey, bodyHash, refusalLog, pictureSize, pictureTooBig, draftRoutes } from "../src/draft.mjs";
import { png } from "./stub-comfy.mjs";
import http from "node:http";
import express from "express";
import { crc32, readZip, databaseFaults, databaseLocks, moduleRoot, newer, scrub, allowedSource, loopback, readAdminPassword, sameHome, windowsSafe, publicAddress, unsupported, olderVersion, checkPackages, preparePackages } from "../src/admin.mjs";
import zlib from "node:zlib";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8790, PUB = `http://127.0.0.1:${PORT}`, PASS = "open sesame 2026", KEY = "sk-ant-test-" + crypto.randomBytes(8).toString("hex"), NKEY = "secret_test" + crypto.randomBytes(8).toString("hex"), GKEY = "AIzaTest" + crypto.randomBytes(12).toString("hex");
/* the draft painter's helper key (0.16.0): the bridge gets the public half, base64 of its raw 32 bytes */
const { publicKey: DPUB, privateKey: DPRIV } = crypto.generateKeyPairSync("ed25519"), DKEY = DPUB.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
const dataDir = path.join(ROOT, "test", ".data"); fs.rmSync(dataDir, { recursive: true, force: true }); fs.mkdirSync(dataDir, { recursive: true });
/* the tests' own config file (FOUNDRY_BRIDGE_CONFIG, 0.11.0): the owner's config.json is never read or written */
const cfgPath = path.join(ROOT, "test", ".config.json"); process.env.FOUNDRY_BRIDGE_CONFIG = cfgPath;
const ownCfg = path.join(ROOT, "config.json"), ownBefore = fs.existsSync(ownCfg) ? fs.readFileSync(ownCfg, "utf8") : null;
fs.writeFileSync(cfgPath, JSON.stringify({ publicUrl: PUB, port: PORT, foundryUrl: "http://127.0.0.1:30999", foundryUser: "Angel Bridge", passphrase: hashPassphrase(PASS), allowScripts: true, allowUi: true, headless: true, dataDir: "test/.data", evalTimeoutMs: 20000, fightWaitChunkS: 2,
  anthropicApiKey: KEY, apiUrl: "http://127.0.0.1:30999/stub/api/v1/messages", modelsUrl: "http://127.0.0.1:30999/stub/api/v1/models", modelsTickS: 1, apiPollS: 1, apiRetryMs: 50, apiMaxCallsPerHour: 5, apiAskRounds: 2, notionApiKey: NKEY, notionUrl: "http://127.0.0.1:30999/stub/notion/v1",
  allowAdmin: true, foundryDataPath: "test/.foundry/Data", swapSources: ["http://127.0.0.1:30999/stub/gh/"], adminPasswordFile: "test/.secrets/foundry-admin.txt", worldSwitchS: 90, worldSwitchAnswerS: 2, worldCloseSettleMs: 1500, updateTestOrigins: ["http://127.0.0.1:30999"],
  foundryExe: process.execPath, foundryExeArgs: [path.join(ROOT, "test", "fake-foundry.mjs")], foundryCloseCommand: [process.execPath, path.join(ROOT, "test", "fake-foundry.mjs"), "--quit"],
  paintKeyFile: "test/.secrets/google-image-key.txt", paintUrl: "http://127.0.0.1:30999/stub/paint/v1beta/interactions", paintPollS: 1, paintRetryMs: 50, paintMaxPerHour: 8,
  benchCeiling: 1, benchUntil: new Date(Date.now() + 86400000).toISOString(), benchPollMs: 300, benchAtOnce: 3,
  paintBatchUrl: "http://127.0.0.1:30999/stub/paint/v1beta", paintBatchPollS: 1, paintMaxDollarsPerDay: 0.8,
  draftPainter: true, draftHelperKey: DKEY, draftJobS: 3, draftMaxMB: 1, tableDoor: true, tableKey: DKEY, tableShow: true,
  bridgeRoot: "test/.bridge", bridgeBackupDir: "test/.bridge-backups", bridgeUpdateZip: "http://127.0.0.1:30999/stub/gh/bridge/release.zip", bridgeRestart: false,
  bridgeNpmCommand: `"${process.execPath}" -e "require('fs').writeFileSync('npm-ran.txt', String(Date.now())); if (require('fs').existsSync('npm-fail.txt')) process.exit(3)"`,
  bridgeBrowserCommand: `"${process.execPath}" -e "require('fs').writeFileSync('browser-ran.txt', '1'); if (require('fs').existsSync('browser-fail.txt')) process.exit(4)"` }));

/* ---- a pretend Foundry data folder for the admin tools (0.5.0) ---- */
const fdata = path.join(ROOT, "test", ".foundry"); fs.rmSync(fdata, { recursive: true, force: true });
const MODDIR = path.join(fdata, "Data", "modules", "test-mod"), BACKUPS = path.join(fdata, "module-backups");
const GH = "http://127.0.0.1:30999/stub/gh";
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
put(path.join(MODDIR, "module.json"), JSON.stringify({ id: "test-mod", version: "0.1.0", manifest: GH + "/test-mod/module.json" }));
put(path.join(MODDIR, "scripts", "main.mjs"), "// 0.1.0\n");
put(path.join(MODDIR, "old.txt"), "only in 0.1.0");
for (const [id, title, core] of [["pf2-test", "PF2 Test", "14.369"], ["other-world", "Other World", "14.369"], ["old-world", "Old World", "13.351"], ["ghost-world", "Ghost World", "14.369"]]) put(path.join(fdata, "Data", "worlds", id, "world.json"), JSON.stringify({ id, title, system: "pf2e", coreVersion: core }));
fs.mkdirSync(path.join(fdata, "Data", "worlds", "not-a-world"), { recursive: true });
/* ---- a pretend bridge install for bridge_update (0.7.0) ---- */
const BR = path.join(ROOT, "test", ".bridge"), BRB = path.join(ROOT, "test", ".bridge-backups");
for (const d of [BR, BRB]) fs.rmSync(d, { recursive: true, force: true });
put(path.join(BR, "package.json"), JSON.stringify({ name: "foundry-claude-bridge", version: "0.6.9" }));
put(path.join(BR, "src", "server.mjs"), "// 0.6.9\n"); put(path.join(BR, "src", "gone.mjs"), "// only in 0.6.9\n");
put(path.join(BR, "config.json"), "{\"mine\":1}"); put(path.join(BR, "data", "tokens.json"), "{}"); put(path.join(BR, "secrets", "k.txt"), "s");
const secretFile = path.join(ROOT, "test", ".secrets", "foundry-admin.txt"); fs.rmSync(path.dirname(secretFile), { recursive: true, force: true });
/* a zip writer for the tests: stored or deflated entries */
const makeZip = (entries, deflate = true) => {
  const locals = [], centrals = []; let off = 0;
  for (const { name, data: d } of entries) {
    const data = Buffer.from(d), comp = deflate ? zlib.deflateRawSync(data) : data, nm = Buffer.from(name), crc = crc32(data), m = deflate ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(m, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(m, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, comp); centrals.push(ch, nm); off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
};

const results = []; const check = (name, ok, info = "") => { results.push([name, ok, info]); console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? " — " + info : ""}`); };
fs.mkdirSync(path.join(fdata, "Data", "modules", "packed-mod"), { recursive: true }); fs.writeFileSync(path.join(fdata, "Data", "modules", "packed-mod", "module.json"), JSON.stringify({ id: "packed-mod", version: "1", packs: [{ name: "monsters", path: "packs/monsters" }] }));
const stub = await startStub(30999, { backupsDir: path.join(fdata, "Backups"), foundryDir: fdata });
let bridge2 = null;
const bridge = spawn(process.execPath, ["src/server.mjs"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; bridge.stdout.on("data", d => { out += d; }); bridge.stderr.on("data", d => { out += d; });
const until = async (f, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await new Promise(r => setTimeout(r, 300)); } return false; };

try {
  check("bridge joins Foundry", await until(() => /joined "PF2 Test" as Angel Bridge/.test(out)), out.split("\n").slice(-2).join(" | "));
  /* a second copy on the same port stops with a clear message instead of running without a port (0.11.0) */
  { const { spawnSync } = await import("node:child_process");
    const o = spawnSync(process.execPath, ["src/server.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
    check("a second bridge on a taken port stops and says why", o.status === 1 && /could not open port/.test(o.stdout + o.stderr) && !/listening on/.test(o.stdout), `${o.status} ${(o.stdout + o.stderr).split("\n").filter(Boolean).slice(-2).join(" | ")}`);
    const bad = path.join(ROOT, "test", ".data", "broken-config.json"); fs.writeFileSync(bad, '{ "port": 8790 "x": 1 }');
    const o2 = spawnSync(process.execPath, ["src/server.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 30000, env: { ...process.env, FOUNDRY_BRIDGE_CONFIG: bad } });
    check("a damaged config file stops the bridge with a plain message", o2.status === 1 && /can't be read/.test(o2.stderr) && !/\n\s+at /.test(o2.stderr), o2.stderr.trim().slice(0, 200));
    /* setup writes only the keys it asks about over the file as it was (0.11.0) */
    const sc = path.join(ROOT, "test", ".data", "save-config.json"); fs.writeFileSync(sc, JSON.stringify({ port: 1234, allowScripts: true }));
    const o3 = spawnSync(process.execPath, ["--input-type=module", "-e", `import { loadConfig, saveConfig } from ${JSON.stringify("file://" + path.join(ROOT, "src", "config.mjs").replace(/\\/g, "/"))}; const c = loadConfig(); c.foundryUser = "Someone"; saveConfig(c, ["foundryUser", "port"]);`], { cwd: ROOT, encoding: "utf8", env: { ...process.env, FOUNDRY_BRIDGE_CONFIG: sc } });
    const saved = JSON.parse(fs.readFileSync(sc, "utf8"));
    check("setup's save keeps the defaults out of the file", o3.status === 0 && JSON.stringify(saved) === JSON.stringify({ port: 1234, allowScripts: true, foundryUser: "Someone" }), o3.stderr.slice(0, 200) + JSON.stringify(saved)); }

  /* ---- OAuth the way Claude does it ---- */
  const r401 = await fetch(PUB + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("unauthenticated /mcp is 401 with resource_metadata", r401.status === 401 && /resource_metadata=/.test(r401.headers.get("www-authenticate") ?? ""), r401.headers.get("www-authenticate"));
  const prm = await (await fetch(PUB + "/.well-known/oauth-protected-resource/mcp")).json().catch(() => null) ?? await (await fetch(PUB + "/.well-known/oauth-protected-resource")).json();
  check("protected resource metadata names /mcp", prm.resource === PUB + "/mcp", JSON.stringify(prm));
  const asm = await (await fetch(prm.authorization_servers[0].replace(/\/$/, "") + "/.well-known/oauth-authorization-server")).json();
  check("authorization server metadata has DCR + PKCE S256", !!asm.registration_endpoint && asm.code_challenge_methods_supported?.includes("S256"), JSON.stringify(asm).slice(0, 200));
  const reg = await (await fetch(asm.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json();
  check("dynamic client registration", !!reg.client_id, reg.client_id);
  /* the same registration once more, at each step of a connection: the connection goes on, and only one unused copy is kept (0.23.1) */
  const register = async () => (await (await fetch(asm.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json()).client_id;
  const registered = () => Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, "clients.json"), "utf8")));
  const copies = [];
  const verifier = crypto.randomBytes(32).toString("base64url"), challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const authUrl = `${asm.authorization_endpoint}?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz&resource=${encodeURIComponent(PUB + "/mcp")}&scope=foundry`;
  const consent = await (await fetch(authUrl)).text();
  const reqId = consent.match(/name="request" value="([^"]+)"/)?.[1];
  check("consent page shown", !!reqId && /Approve/.test(consent));
  copies.push(await register());
  check("a second registration leaves an open approval alone", registered().includes(reg.client_id));
  check("the consent page says where the approval goes", /class="host">claude\.ai</.test(consent));
  { const evil = await fetch(asm.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://example.net/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
    const ej = await evil.json().catch(() => ({}));
    check("a client that returns anywhere but Claude can't register", evil.status === 400 && !ej.client_id && !/example\.net/.test(fs.readFileSync(path.join(dataDir, "clients.json"), "utf8")), `${evil.status} ${JSON.stringify(ej).slice(0, 160)}`);
    const mixed = await fetch(asm.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai.example.net/cb"], token_endpoint_auth_method: "none" }) });
    check("…nor one that adds a second address", mixed.status === 400, String(mixed.status)); }
  const bad = await fetch(PUB + "/approve", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request: reqId, passphrase: "nope", decision: "approve" }) });
  check("wrong passphrase is refused", bad.status === 200 && /wrong/.test(await bad.text()));
  const good = await fetch(PUB + "/approve", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request: reqId, passphrase: PASS, decision: "approve" }) });
  const loc = new URL(good.headers.get("location") ?? "http://x/");
  const code = loc.searchParams.get("code");
  check("right passphrase redirects with code + state", good.status === 302 && !!code && loc.searchParams.get("state") === "xyz", loc.origin + loc.pathname);
  copies.push(await register());
  check("…and an approved one", registered().includes(reg.client_id));
  const tok = await (await fetch(asm.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", resource: PUB + "/mcp" }) })).json();
  check("token exchange", !!tok.access_token && !!tok.refresh_token, JSON.stringify(tok).slice(0, 80));
  copies.push(await register());
  check("…and a connected one, with one unused copy kept", registered().includes(reg.client_id) && registered().includes(copies[2]) && !registered().includes(copies[0]) && !registered().includes(copies[1]), registered().join(" "));
  const reuse = await (await fetch(asm.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback" }) })).json();
  check("code can't be used twice", !reuse.access_token, reuse.error);
  const ref = await (await fetch(asm.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }) })).json();
  check("refresh rotates tokens", !!ref.access_token && ref.access_token !== tok.access_token && ref.refresh_token !== tok.refresh_token);
  { const tf = fs.readFileSync(path.join(dataDir, "tokens.json"), "utf8");
    check("tokens are stored by hash only", !tf.includes(ref.access_token) && !tf.includes(ref.refresh_token) && tf.includes(tokenKey(ref.access_token)), tf.slice(0, 120)); }
  const old = await fetch(PUB + "/mcp", { method: "POST", headers: { authorization: "Bearer " + tok.access_token, "content-type": "application/json" }, body: "{}" });
  check("old access token no longer works", old.status === 401, `status ${old.status}: ${(await old.text()).slice(0, 120)}`);
  /* wrong passphrases are counted per caller (0.12.0): a stranger's tries don't lock the owner out */
  { const page = await fetch(authUrl);
    check("the consent page can't be framed and posts only to the bridge or Claude", page.headers.get("x-frame-options") === "DENY" && /frame-ancestors 'none'/.test(page.headers.get("content-security-policy") ?? "") && /form-action 'self' https:\/\/claude\.ai/.test(page.headers.get("content-security-policy") ?? ""), page.headers.get("content-security-policy"));
    const rid = (await page.text()).match(/name="request" value="([^"]+)"/)?.[1];
    const post = (pass, ip) => fetch(PUB + "/approve", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip }, body: new URLSearchParams({ request: rid, passphrase: pass, decision: "approve" }) });
    const st = []; for (let i = 0; i < 9; i++) st.push((await post("wrong " + i, "203.0.113.5")).status);
    const owner = await post(PASS, "203.0.113.9");
    check("a stranger's wrong tries lock only the stranger out", st.slice(0, 8).every(x => x === 200) && st[8] === 429 && owner.status === 302 && new URL(owner.headers.get("location")).searchParams.get("code"), `${st.join(",")} then ${owner.status}`); }
  /* stricter checks on client ids and tokens (0.10.0): names every object answers must never count as a client or a token */
  const tokFile = path.join(dataDir, "tokens.json"), cliFile = path.join(dataDir, "clients.json");
  const before = fs.readFileSync(tokFile, "utf8") + fs.readFileSync(cliFile, "utf8");
  const form = (url, body) => fetch(url, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const odd = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"];
  const got = [];
  for (const w of odd) {
    for (const body of [{ grant_type: "refresh_token", refresh_token: w, client_id: w, scope: "foundry" }, { grant_type: "refresh_token", refresh_token: w, client_id: w }, { grant_type: "refresh_token", refresh_token: w, client_id: reg.client_id }, { grant_type: "authorization_code", code: w, code_verifier: verifier, client_id: w }]) {
      const res = await form(asm.token_endpoint, body); const j = await res.json().catch(() => ({})); got.push(`${w}:${body.grant_type}:${body.client_id === w ? "odd" : "real"}:${res.status}${j.access_token ? ":TOKEN" : ""}`);
    }
    const asBearer = await fetch(PUB + "/mcp", { method: "POST", headers: { authorization: "Bearer " + w, "content-type": "application/json" }, body: "{}" }); got.push(`${w}:bearer:${asBearer.status}`);
    if (asm.revocation_endpoint) { const rv = await form(asm.revocation_endpoint, { token: w, client_id: w }); got.push(`${w}:revoke:${rv.status}`); }
    const az = await fetch(`${asm.authorization_endpoint}?response_type=code&client_id=${encodeURIComponent(w)}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&code_challenge=${challenge}&code_challenge_method=S256`, { redirect: "manual" }); got.push(`${w}:authorize:${az.status}`);
  }
  check("odd names are never a client or a token", !got.some(g => /TOKEN|:200$/.test(g.replace(/revoke:200$/, "revoke:ok"))) && got.filter(g => /:bearer:/.test(g)).every(g => g.endsWith(":401")), got.join(" "));
  check("…and the token and client files are unchanged", fs.readFileSync(tokFile, "utf8") + fs.readFileSync(cliFile, "utf8") === before);
  const refScope = await (await form(asm.token_endpoint, { grant_type: "refresh_token", refresh_token: ref.refresh_token, client_id: reg.client_id, resource: "http://127.0.0.1:1/elsewhere" })).json();
  check("a refresh for another address is refused", !refScope.access_token, JSON.stringify(refScope).slice(0, 120));

  /* ---- MCP client ---- */
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(PUB + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + ref.access_token } } }));
  const tools = (await client.listTools()).tools.map(t => t.name);
  check("tools listed", tools.length >= 18 && ["session", "ui_act", "ui_read", "ui_look", "ui_wait", "client_tools"].every(t => tools.includes(t)), tools.join(","));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const text = r.content?.[0]?.text ?? ""; return { ok: !r.isError, text, data: (() => { try { return JSON.parse(text); } catch { return text; } })() }; };

  let r = await call("foundry_status"); check("foundry_status", r.ok && r.data.connected && r.data.world === "PF2 Test", r.text.slice(0, 100));
  r = await call("chat_send", { text: "Hello from the bridge\nline two", mode: "public" }); check("chat_send public", r.ok && !!r.data.id, r.text);
  r = await call("chat_send", { text: "secret", mode: "whisper", to: ["Gamemaster"] }); check("chat_send whisper", r.ok, r.text);
  r = await call("chat_send", { text: "Halt!", alias: "Guard" });
  { const m = (await call("run_script", { code: `const l = [...game.messages]; return l[l.length - 1]` })).data;
    const all = JSON.stringify(m ?? {}); check("chat_send under another name carries a mark only GMs see", r.ok && /data-visibility=\\?"gm\\?"/.test(all) && /sent by/.test(all), all.slice(0, 300)); }
  r = await call("chat_send", { text: "x", mode: "whisper", to: ["Nobody"] }); check("whisper to unknown user fails cleanly", !r.ok, r.text);
  r = await call("roll", { formula: "2d6+1", mode: "gm" }); check("roll", r.ok && r.data.total >= 3 && r.data.total <= 13, r.text);
  r = await call("chat_read", { limit: 5 }); check("chat_read", r.ok && r.data.length === 4 && r.data[0].text === "Hello from the bridge\nline two" && r.data[1].whisperTo[0] === "Gamemaster" && r.data[2].speaker === "Guard", r.text.slice(0, 200));
  r = await call("actors_list", { type: "character" }); check("actors_list", r.ok && r.data.length === 1 && r.data[0].hp === "8/8", r.text);
  r = await call("actor_get", { name: "Test Hero" }); check("actor_get", r.ok && r.data.conditions[0] === "Frightened 2" && r.data.ac === 16, r.text.slice(0, 160));
  r = await call("actor_get", { name: "Nobody" }); check("actor_get missing", !r.ok, r.text);
  r = await call("scenes_list"); check("scenes_list", r.ok && r.data.length === 2);
  r = await call("tokens_list"); check("tokens_list", r.ok && r.data.tokens[0].name === "Test Hero", r.text.slice(0, 120));
  r = await call("token_move", { id: "t1", x: 250, y: 400, animate: false }); check("token_move", r.ok && r.data.arrived, r.text);
  r = await call("scene_activate", { id: "s2" }); check("scene_activate", r.ok && r.data.active === "World Map");
  r = await call("scene_view", { id: "s1" }); check("scene_view", r.ok && r.data.viewing === "Village sheet");
  r = await call("combat_get"); check("combat_get", r.ok && r.data.round === 2 && r.data.combatants[0].conditions[0] === "Frightened 2", r.text.slice(0, 120));
  r = await call("journal_search", { query: "goblins" }); check("journal_search (page text)", r.ok && r.data[0]?.name === "Millbrook", r.text);
  r = await call("journal_get", { id: "j1" }); check("journal_get marks secrets", r.ok && /\[GM secret\]/.test(r.data.text) && /Millbrook/.test(r.data.text), r.text.slice(0, 160));
  check("journal_get marks a secret by its class only, and leaves other sections unmarked", r.ok && r.data.text.split("[GM secret]").length === 3 && r.data.text.split("[end secret]").length === 3 && /\[end secret\]\s*Open note\.\s*\[GM secret\]\s*Second secret/.test(r.data.text), JSON.stringify(r.data?.text ?? "").slice(0, 300));
  r = await call("map_sheet_create", { hexes: [{ i: 100, j: 150 }], name: "Bridge test" }); const job = r.data.job; check("map_sheet_create starts a job", r.ok && !!job, r.text);
  await new Promise(x => setTimeout(x, 600));
  r = await call("job_status", { job }); check("job_status returns the result", r.ok && r.data.done && r.data.result?.name === "Bridge test", r.text);
  r = await call("map_exploration_sync"); check("map_exploration_sync", r.ok && r.data.exploredSqMi === 66.29, r.text);
  r = await call("map_sheet_export", { sceneId: "s1" }); check("map_sheet_export", r.ok && r.data.fingerprint === -356423167);
  r = await call("map_sheet_apply", { data: { paint: "" } }); check("map_sheet_apply", r.ok && !!r.data.job);
  /* the bridge's cursor never goes out (Rhea, 2026-12-01): the init script wraps broadcastActivity and clears the shown cursor once */
  await new Promise(r => setTimeout(r, 1500));
  r = await call("run_script", { code: "game.user.broadcastActivity({ cursor: { x: 5, y: 5 }, ruler: null }); game.user.broadcastActivity({ cursor: { x: 6, y: 6 } }); return window.__stubActivity" });
  check("the bridge's cursor is never broadcast", r.ok && JSON.stringify(r.data) === JSON.stringify([{ cursor: null }, { ruler: null }]), r.text);
  r = await call("run_script", { code: "return game.world.title + ' ' + (await Promise.resolve(42))" }); check("run_script (allowed in test config)", r.ok && r.data === "PF2 Test 42", r.text);
  r = await call("job_status", { job: "nope" }); check("unknown job fails cleanly", !r.ok);

  /* ---- 0.3.0: monster turns from a chat (Encounter Builder's brain interface, stood in for by the stub) ---- */
  const brain = async () => (await call("run_script", { code: "return window.__stubBrain" })).data;
  check("fight tools listed", ["fight_wait", "fight_plan"].every(t => tools.includes(t)), tools.join(","));
  let t1 = Date.now(); r = await call("fight_wait", {});
  check("fight_wait with no generation gives the hello at once", r.ok && r.data.hello?.generation === 8 && r.data.cursor === 0 && Date.now() - t1 < 3000, r.text.slice(0, 160));
  r = await call("fight_wait", { generation: 8, maxSeconds: 0 }); check("fight_wait maxSeconds 0 just looks", r.ok && r.data.idle === true && r.data.waits === 1, r.text.slice(0, 160));
  await call("run_script", { code: "window.__stubBrain.waits = []; return 1" });
  t1 = Date.now(); r = await call("fight_wait", { generation: 8, maxSeconds: 5 }); let b = await brain();
  check("fight_wait chains waits up to maxSeconds, then idle", r.ok && r.data.idle && r.data.waits === 3 && b.waits.map(w => w.seconds).join() === "2,2,1" && b.waits.every(w => w.generation === 8 && w.cursor === 0) && Date.now() - t1 >= 4500 && Date.now() - t1 < 9000, `${r.text.slice(0, 120)} ${JSON.stringify(b.waits)}`);
  await call("run_script", { code: "setTimeout(() => { window.__stubBrain.event = { seq: 1700000000123, kind: 'turn', combatId: 'c1', requestId: 'r1', packet: { you: { label: 'M1' } } }; }, 2500); return 1" });
  t1 = Date.now(); r = await call("fight_wait", { generation: 8, cursor: 5, maxSeconds: 20 });
  check("fight_wait returns an event as it comes, in a later chained wait", r.ok && r.data.event?.requestId === "r1" && r.data.cursor === 1700000000123 && r.data.waits >= 2 && Date.now() - t1 < 6000, r.text.slice(0, 200));
  r = await call("fight_wait", { generation: 8, cursor: 1700000000123, maxSeconds: 0 }); check("…and the cursor it gave moves past it", r.ok && r.data.idle, r.text.slice(0, 120));
  r = await call("fight_wait", { generation: 8, maxSeconds: 201 }); check("fight_wait refuses more than 200 s", !r.ok && /200/.test(r.text), r.text.slice(0, 120));
  r = await call("fight_wait", { generation: 3, maxSeconds: 5 }); check("an older generation is told it's superseded, without waiting", r.ok && r.data.superseded === true && r.data.waits === 1, r.text.slice(0, 120));
  await call("run_script", { code: "game.modules.get('lythara-encounter-builder').active = false; return 1" });
  r = await call("fight_wait", { generation: 8 }); check("fight_wait without Encounter Builder says so", !r.ok && /isn't active/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "r1", generation: 8, plan: { steps: [{ do: "none" }] } }); check("fight_plan without Encounter Builder says so", !r.ok && /isn't active/.test(r.text), r.text);
  await call("run_script", { code: "game.modules.get('lythara-encounter-builder').active = true; window.__stubBrain.plans = []; return 1" });
  const plan = { requestId: "r1", reason: "Bite the nearest", steps: [{ do: "strike", item: "jaws", target: "E1" }] };
  r = await call("fight_plan", { requestId: "r1", generation: 8, plan, model: "test-model" }); b = await brain();
  check("fight_plan hands the plan in as the chat, finding the fight from the request", r.ok && r.data.state === "ready" && r.data.combatId === "c1" && b.plans.length === 1 && b.plans[0].kind === "submit" && b.plans[0].combat === "c1" && b.plans[0].x.steps[0].item === "jaws" && b.plans[0].meta.by === "chat" && b.plans[0].meta.generation === 8 && b.plans[0].meta.model === "test-model", `${r.text.slice(0, 120)} ${JSON.stringify(b.plans)}`);
  r = await call("fight_plan", { requestId: "r1", combatId: "c1", generation: 8, plan: JSON.stringify(plan) }); b = await brain();
  check("fight_plan passes a plan sent as JSON text on unchanged", r.ok && typeof b.plans[1].x === "string" && JSON.parse(b.plans[1].x).reason === "Bite the nearest", JSON.stringify(b.plans[1]).slice(0, 160));
  r = await call("fight_wait", { generation: 8, cursor: 1700000000123, maxSeconds: 0, unknown: null }); check("fight_wait takes null for leaving a field out", r.ok && r.data.idle, r.text.slice(0, 120));
  r = await call("fight_plan", { requestId: "r1", combatId: null, generation: 8, plan, giveUp: null, model: null }); b = await brain(); check("fight_plan takes null for leaving a field out", r.ok && r.data.state === "ready" && b.plans.length === 3, r.text.slice(0, 120));
  await call("run_script", { code: "window.__stubBrain.plans.pop(); return 1" });
  r = await call("fight_plan", { requestId: "look", generation: 8, plan: { look: [], fits: [] } }); b = await brain();
  check("fight_plan finds the fight-start look by its own request id (0.4.1)", r.ok && r.data.state === "looked" && r.data.combatId === "c1" && b.plans.at(-1)?.id === "look", r.text.slice(0, 160));
  await call("run_script", { code: "window.__stubBrain.plans.pop(); return 1" });   /* the counts below are of turn plans */
  r = await call("fight_plan", { requestId: "r1", generation: 8, plan, check: true }); b = await brain();
  check("fight_plan check: true only checks", r.ok && r.data.checkOnly && r.data.ok === true && b.plans.length === 3 && b.plans[2].kind === "check", r.text.slice(0, 120));
  r = await call("fight_plan", { requestId: "r1", generation: 8, giveUp: "No target it can reach" }); b = await brain();
  check("fight_plan giveUp reports the failure for the GM", r.ok && r.data.gaveUp && b.plans[3].kind === "giveUp" && b.plans[3].x === "No target it can reach" && b.plans[3].meta.by === "chat", r.text.slice(0, 120));
  r = await call("fight_plan", { requestId: "r1", generation: 8, plan, giveUp: "x" }); check("fight_plan refuses a plan and giveUp together", !r.ok && /either/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "r1", generation: 8 }); check("fight_plan refuses neither", !r.ok && /either/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "r1", generation: 8, giveUp: "x", check: true }); check("fight_plan refuses check with giveUp", !r.ok && /only with a plan/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "nope", generation: 8, plan }); check("fight_plan with an unknown request says so", !r.ok && /No fight has a turn/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "r1", combatId: "zz", generation: 8, plan }); check("fight_plan with an unknown fight says so", !r.ok && /no fight with that combatId/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "nope", combatId: "c1", generation: 8, plan }); check("fight_plan for a fight without that request says so", !r.ok && /That fight has no turn/.test(r.text), r.text);
  r = await call("fight_plan", { requestId: "r1; x", generation: 8, plan }); check("fight_plan refuses a requestId that isn't letters and digits", !r.ok && /letters and digits/.test(r.text), r.text.slice(0, 160));
  r = await call("fight_plan", { requestId: "r1", generation: 8, plan: { reason: "x".repeat(8000), steps: [] } }); check("fight_plan refuses a plan far too long", !r.ok && /far too long/.test(r.text), r.text.slice(0, 120));
  b = await brain(); check("nothing more reached the module from refused calls", b.plans.length === 4, JSON.stringify(b.plans.map(p => p.kind)));
  const auditLines = fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  check("fight tools are audited", auditLines.some(a => a.tool === "fight_plan" && a.ok && a.args?.plan?.reason === "Bite the nearest") && auditLines.some(a => a.tool === "fight_wait" && a.ok), String(auditLines.filter(a => /^fight/.test(a.tool)).length));

  /* ---- 0.2.0: hidden test sessions and real input ---- */
  const script = (code, target = "bridge", extra = {}) => call("run_script", { code, target, ...extra });
  const image = r => { const t = r.raw?.content?.find(c => c.type === "image"); return t ? Buffer.from(t.data, "base64") : null; };
  const jpegSize = buf => { let i = 2; while (i < buf.length) { if (buf[i] !== 0xff) return null; const m = buf[i + 1], len = buf.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }; i += 2 + len; } return null; };
  const callRaw = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const text = r.content?.find(c => c.type === "text")?.text ?? ""; return { ok: !r.isError, text, raw: r, data: (() => { try { return JSON.parse(text); } catch { return text; } })() }; };

  r = await call("session", { action: "status" }); check("session status (nothing started)", r.ok && r.data.browser === false && r.data.sessions.every(x => x.state === "stopped"), r.text.slice(0, 160));
  r = await call("ui_read", { target: "gm" }); check("ui tool on a session that isn't started fails cleanly", !r.ok && /isn't started/.test(r.text), r.text);
  /* Angel logs in elsewhere (a browser tab): the session must refuse */
  await fetch("http://127.0.0.1:30999/join", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "userId=u4", redirect: "manual" });
  await new Promise(x => setTimeout(x, 1200));
  r = await call("session", { action: "start", account: "gm" }); check("session refuses an account that is online elsewhere", !r.ok && /already logged in/.test(r.text), r.text);
  await fetch("http://127.0.0.1:30999/stub/logout?user=u4", { method: "POST" });
  await new Promise(x => setTimeout(x, 1200));
  r = await call("session", { action: "start", account: "gm" }); check("session start gm (Angel) in a second browser", r.ok && r.data.started && r.data.user === "Angel" && r.data.state === "ready", r.text.slice(0, 160));
  r = await call("session", { action: "start", account: "gm" }); check("session start twice is harmless", r.ok && r.data.started === false, r.text.slice(0, 120));
  r = await script("return { user: game.user.name, bridge: typeof __bridge.text }", "gm"); check("run_script on the gm session", r.ok && r.data.user === "Angel" && r.data.bridge === "function", r.text);
  r = await call("foundry_status"); check("foundry_status shows the session browser", r.ok && r.data.ui?.enabled && r.data.ui.browser === true && r.data.ui.sessions.find(x => x.key === "gm")?.state === "ready", JSON.stringify(r.data.ui).slice(0, 200));

  /* real input: buttons, modifiers, fields, canvas by scene coordinates, drag, keys */
  r = await call("ui_act", { target: "gm", steps: [
    { do: "click", button: "Count" }, { do: "click", selector: "#count", modifiers: ["Shift"] },
    { do: "fill", selector: "#name", value: "Hello" }, { do: "select", selector: "#pick", value: "b" },
    { do: "click", scene: { x: 400, y: 300 } }, { do: "dblclick", scene: { x: 400, y: 300 } },
    { do: "drag", scene: { x: 100, y: 100 }, to: { scene: { x: 300, y: 200 } } },
    { do: "press", key: "Escape" }, { do: "keydown", key: "Shift" }, { do: "click", at: { x: 200, y: 200 } }, { do: "keyup", key: "Shift" }, { do: "wait", ms: 100 }
  ] });
  check("ui_act runs a 12-step batch", r.ok && r.data.ok && r.data.steps.length === 12 && r.data.steps.every(x => x.ok), r.text.slice(0, 300));
  r = await script("return { s: window.__stub, name: document.getElementById('name').value, pick: document.getElementById('pick').value }", "gm");
  const st = r.data.s ?? {};
  check("buttons: two real clicks, the second with Shift", st.count === 2 && st.lastCountClick?.shift === true && st.lastCountClick?.trusted === true, JSON.stringify(st.lastCountClick) + " count " + st.count);
  check("fill and select", r.data.name === "Hello" && r.data.pick === "b", `${r.data.name} ${r.data.pick}`);
  const near = (p, x, y) => p && Math.abs(p.x - x) <= 3 && Math.abs(p.y - y) <= 3;
  check("canvas click lands at the scene coordinates, trusted", near(st.clicks?.[0], 400, 300) && st.clicks[0].trusted === true, JSON.stringify(st.clicks?.[0]));
  check("double-click registers", st.dbl >= 1, `dbl ${st.dbl}`);
  check("drag from scene (100,100) to (300,200) with several moves", near(st.drags?.[0]?.from, 100, 100) && near(st.drags?.[0]?.to, 300, 200) && st.drags[0].moves >= 6, JSON.stringify(st.drags?.[0]));
  check("press and held keys reach the page", st.keys?.includes("Escape") && st.keys?.includes("Shift") && st.clicks?.at(-1)?.shift === true, JSON.stringify(st.keys) + " " + JSON.stringify(st.clicks?.at(-1)));
  r = await call("ui_act", { target: "gm", steps: [{ do: "click", button: "Nope" , timeoutMs: 800 }, { do: "click", button: "Count" }] });
  check("a failing step stops the batch and is reported", r.ok && r.data.ok === false && r.data.failed === 0 && r.data.steps[1].skipped, r.text.slice(0, 200));

  await script("window.__stub.vanish = true; return 1", "gm");
  r = await call("ui_act", { target: "gm", steps: [{ do: "click", button: "Count" }] });
  check("a button that vanishes when clicked doesn't stall the batch", r.ok && r.data.ok && r.data.steps[0].ms < 2000, `${r.data.steps?.[0]?.ms} ms`);
  await script("window.__stub.vanish = false; const b = document.createElement('button'); b.id = 'count'; b.textContent = 'Count'; b.addEventListener('click', ev => { window.__stub.count++; window.__stub.lastCountClick = { shift: ev.shiftKey, trusted: ev.isTrusted }; }); document.querySelector('nav').prepend(b); window.__stub.count = 2; return 1", "gm");
  /* dialogs: what opened, read it, answer it */
  r = await call("ui_act", { target: "gm", steps: [{ do: "click", button: "Open Dialog" }] });
  check("ui_act reports the window a click opened", r.ok && r.data.opened?.[0]?.title === "Confirm" && r.data.opened[0].dialog === true && r.data.notifications?.[0]?.text === "Dialog opened", r.text.slice(0, 300));
  r = await call("ui_read", { target: "gm" });
  const w = r.data.windows?.[0];
  check("ui_read lists only framed windows unless all", r.ok && r.data.windows.length === 1 && (await call("ui_read", { target: "gm", all: true })).data.windows.some(x => x.id === "hotbar"), r.data.windows.map(x => x.id).join());
  check("ui_read: dialog with buttons, fields, text, state", r.ok && w?.title === "Confirm" && w.dialog && w.buttons.map(b => b.text).join() === "Yes,No" && w.fields[0]?.name === "note" && /Are you sure/.test(w.text) && r.data.user === "Angel" && r.data.scene === "Village sheet" && r.data.tool === "select", r.text.slice(0, 300));
  r = await callRaw("ui_look", { target: "gm", region: "window", title: "confirm", maxWidth: 200 });
  let img = image(r), size = img && jpegSize(img);
  check("ui_look: a window as a JPEG scaled to maxWidth", r.ok && img?.[0] === 0xff && img[1] === 0xd8 && size?.width === 200 && r.data.width === 200, `${r.text.slice(0, 120)} jpeg ${JSON.stringify(size)}`);
  r = await callRaw("ui_look", { target: "gm", region: { x: 0, y: 0, width: 100, height: 50 } });
  img = image(r); size = img && jpegSize(img);
  check("ui_look: an area at full size", r.ok && size?.width === 100 && size.height === 50, JSON.stringify(size));
  r = await callRaw("ui_look", { target: "gm", region: "element", selector: "#board", maxWidth: 400 });
  img = image(r); size = img && jpegSize(img);
  check("ui_look: an element", r.ok && size?.width === 400 && size.height === 250, JSON.stringify(size));
  r = await call("ui_act", { target: "gm", steps: [{ do: "click", text: "Yes" }] });
  r = await script("return window.__stub.answered", "gm"); check("clicking the dialog's Yes by text answers it", r.data === "yes", r.text);

  /* waiting */
  let waiting = call("ui_wait", { target: "gm", for: "dialog", maxSeconds: 10 });
  await new Promise(x => setTimeout(x, 500)); await script("window.openDialog(); return 1", "gm");
  r = await waiting; check("ui_wait dialog returns the new dialog's text", r.ok && r.data.happened && r.data.windows?.[0]?.title === "Confirm" && r.data.afterSeconds < 5, r.text.slice(0, 200));
  await script("document.querySelector('[data-action=no]').click(); return 1", "gm");
  waiting = call("ui_wait", { target: "gm", for: "chat", maxSeconds: 10 });
  await new Promise(x => setTimeout(x, 500)); await script("await ChatMessage.create({ content: 'ping <b>pong</b>' }); return 1", "gm");
  r = await waiting; check("ui_wait chat returns the new message", r.ok && r.data.happened && r.data.messages?.[0]?.text === "ping pong", r.text.slice(0, 200));
  waiting = callRaw("ui_wait", { target: "gm", for: "screen", maxSeconds: 10, frames: true });
  await new Promise(x => setTimeout(x, 800)); await script("document.body.style.background = 'red'; return 1", "gm");
  r = await waiting; img = image(r); check("ui_wait screen notices a change and returns a frame", r.ok && r.data.happened && r.data.changed && img?.[0] === 0xff, r.text.slice(0, 200));
  waiting = call("ui_wait", { target: "gm", for: "text", text: "LATER", maxSeconds: 10 });
  await new Promise(x => setTimeout(x, 500)); await script("document.body.insertAdjacentHTML('beforeend', '<p>LATER</p>'); return 1", "gm");
  r = await waiting; check("ui_wait text", r.ok && r.data.happened && r.data.found === "LATER", r.text);
  /* an old-style (v1) window: a number appId and a string id (0.11.0) */
  waiting = call("ui_wait", { target: "gm", for: "window", maxSeconds: 10 });
  await new Promise(x => setTimeout(x, 500)); await script("const el = document.createElement('div'); el.className = 'app window-app'; el.innerHTML = '<h1 class=\"window-title\">Old Window</h1><p>v1 body</p>'; document.body.appendChild(el); ui.windows[42] = { appId: 42, id: 'app-42', title: 'Old Window', popOut: true, element: el, constructor: { name: 'FormApplication' } }; return 1", "gm");
  r = await waiting; check("ui_wait window sees a new v1 window", r.ok && r.data.happened && r.data.windows?.[0]?.title === "Old Window" && r.data.windows[0].kind === "v1", r.text.slice(0, 200));
  await script("ui.windows[42].element.remove(); delete ui.windows[42]; return 1", "gm");
  r = await call("ui_wait", { target: "gm", for: "dialog", maxSeconds: 1 }); check("ui_wait times out cleanly", r.ok && r.data.happened === false && r.data.waitedSeconds >= 1, r.text);

  /* guards: world, runner's page, busy turn, runner setting */
  await script("game.world.id = 'pf2'; return 1");
  r = await call("ui_read", { target: "gm" }); check("UI tools refuse another world", !r.ok && /only work in "pf2-test"/.test(r.text), r.text);
  r = await call("session", { action: "start", account: "player" }); check("session start refuses another world", !r.ok && /only work in/.test(r.text), r.text);
  await script("game.world.id = 'pf2-test'; return 1");
  r = await call("ui_act", { target: "bridge", steps: [{ do: "click", button: "Count" }] }); check("input on the runner's page needs force", !r.ok && /runner's page/.test(r.text) && /force/.test(r.text), r.text.slice(0, 160));
  r = await call("ui_act", { target: "bridge", force: true, steps: [{ do: "click", button: "Count" }] }); check("forced input on the runner's page when no turn is busy", r.ok && r.data.ok, r.text.slice(0, 120));
  r = await script("return window.__stub.count"); check("…and the click really landed there", r.data === 1, r.text);
  await script("window.__stubFight = { state: 'running' }; return 1");
  r = await call("ui_act", { target: "bridge", force: true, steps: [{ do: "click", button: "Count" }] }); check("forced input is refused while a turn is busy", !r.ok && /turn is busy/.test(r.text) && /running/.test(r.text), r.text.slice(0, 160));
  r = await call("client_tools", { target: "bridge", action: "reload", force: true }); check("a forced reload is refused while a turn is busy", !r.ok && /turn is busy/.test(r.text), r.text.slice(0, 120));
  r = await call("ui_act", { target: "bridge", force: true, testingTurn: true, steps: [{ do: "click", button: "Count" }] }); check("testingTurn lets a forced call through", r.ok && r.data.ok, r.text.slice(0, 120));
  await script("window.__stubFight = { state: 'done' }; return 1");
  r = await call("ui_act", { target: "bridge", force: true, steps: [{ do: "click", button: "Count" }] }); check("a finished turn doesn't count as busy", r.ok && r.data.ok, r.text.slice(0, 120));
  await script("window.__stubFight = { state: 'ready', go: true }; return 1");
  r = await call("ui_act", { target: "bridge", force: true, steps: [{ do: "click", button: "Count" }] }); check("go: true counts as busy", !r.ok && /go/.test(r.text), r.text.slice(0, 120));
  await script("window.__stubFight = null; return 1");
  r = await call("ui_read", { target: "gm" }); check("reads on the runner's page need no force", (await call("ui_read", { target: "bridge" })).ok && r.ok);
  await script("window.__stubSettings = { runner: 'Angel' }; return 1");
  r = await call("ui_act", { target: "gm", steps: [{ do: "click", button: "Count" }] }); check("the runner setting moves the guard to that session", !r.ok && /"Angel" is the runner's page/.test(r.text), r.text.slice(0, 120));
  r = await call("ui_act", { target: "bridge", steps: [{ do: "click", button: "Count" }] }); check("…and frees the bridge's page", r.ok && r.data.ok, r.text.slice(0, 120));
  r = await call("ui_read", { target: "runner" }); check("target runner follows the setting", r.ok && r.data.user === "Angel", r.text.slice(0, 80));
  r = await call("session", { action: "stop", account: "gm" }); check("stopping the runner's session needs force", !r.ok && /runner's page/.test(r.text), r.text.slice(0, 120));
  await script("window.__stubFight = { state: 'running' }; return 1");
  r = await call("session", { action: "stop", account: "gm", force: true }); check("…and is refused while a turn is busy", !r.ok && /turn is busy/.test(r.text), r.text.slice(0, 120));
  await script("window.__stubFight = null; return 1");
  r = await call("session", { action: "stop", account: "gm", force: true }); check("forced stop of the runner's session warns", r.ok && r.data.stopped && /runner/.test(r.data.warning ?? ""), r.text.slice(0, 200));
  await new Promise(x => setTimeout(x, 1500));   /* the world needs a moment to see the login drop */
  r = await call("session", { action: "start", account: "gm" }); check("runner session started again", r.ok && r.data.state === "ready", r.text.slice(0, 100));
  await script("window.__stubSettings = {}; return 1");
  r = await call("ui_read", { target: "runner" }); check("target runner is the bridge by default", r.ok && r.data.user === "Angel Bridge", r.text.slice(0, 80));

  /* client tools */
  r = await call("client_tools", { target: "gm", action: "console", errorsOnly: true }); check("client_tools console", r.ok && r.data.messages.some(m => m.text === "stub error line"), r.text.slice(0, 160));
  r = await call("client_tools", { target: "gm", action: "reload", clearCache: true }); check("client_tools reload (cache cleared)", r.ok && r.data.ready === true, r.text);
  r = await script("return { user: game.user.name, bridge: typeof __bridge.startJob, count: window.__stub.count }", "gm"); check("the session is back after the reload with helpers reinstalled", r.ok && r.data.user === "Angel" && r.data.bridge === "function" && r.data.count === 0, r.text);
  r = await call("client_tools", { target: "bridge", action: "reload", force: true }); check("forced reload of the bridge's page", r.ok && r.data.ready === true, r.text);
  r = await call("foundry_status"); check("bridge connected after its reload", r.ok && r.data.connected && r.data.user === "Angel Bridge", r.text.slice(0, 80));
  r = await script("return typeof __bridge.text"); check("helpers reinstalled on the bridge's page", r.data === "function", r.text);

  /* player session, background scripts, stopping */
  r = await call("session", { action: "start", account: "player" }); check("session start player (Test Player)", r.ok && r.data.user === "Test Player" && r.data.role === 1, r.text.slice(0, 120));
  r = await script("return game.user.name", "player"); check("run_script on the player session", r.ok && r.data === "Test Player", r.text);
  r = await script("await new Promise(r => setTimeout(r, 400)); return 'slow done'", "player", { background: true }); const bg = r.data.job; check("background script returns a job", r.ok && !!bg, r.text);
  r = await call("job_status", { job: bg, target: "player" }); check("job_status (player) sees it running", r.ok && r.data.done === false, r.text);
  await new Promise(x => setTimeout(x, 700));
  r = await call("job_status", { job: bg, target: "player" }); check("job_status (player) returns its result", r.ok && r.data.done && r.data.result === "slow done", r.text);
  r = await call("job_status", { job: bg }); check("jobs are per page", !r.ok, r.text);
  r = await call("session", { action: "status" }); check("both sessions listed", r.ok && r.data.sessions.filter(x => x.state === "ready").length === 2, r.text.slice(0, 200));
  r = await call("session", { action: "stop", account: "player" }); check("session stop player", r.ok && r.data.stopped && r.data.state === "stopped", r.text);
  r = await call("session", { action: "status" }); check("browser stays while gm is open", r.ok && r.data.browser === true);
  r = await call("session", { action: "stop", account: "gm" }); check("session stop gm", r.ok && r.data.stopped, r.text);
  r = await call("session", { action: "status" }); check("session browser closed when the last session ends", r.ok && r.data.browser === false, r.text.slice(0, 120));
  await new Promise(x => setTimeout(x, 1200));
  r = await script("return game.users.getName('Angel').active"); check("Angel is offline again after the session closed", r.ok && r.data === false, r.text);

  /* ---- Foundry restart: the watchdog rejoins ---- */
  await fetch("http://127.0.0.1:30999/stub/restart", { method: "POST" });
  const rejoined = await until(() => (out.match(/joined "PF2 Test" as Angel Bridge/g) ?? []).length >= 2, 90000);
  check("watchdog rejoins after a world restart", rejoined, rejoined ? "rejoined" : out.split("\n").slice(-4).join(" | "));
  r = await call("foundry_status"); check("tools work again after the rejoin", r.ok && r.data.connected, r.text.slice(0, 80));

  /* ---- the API worker (0.4.0): Encounter Builder's API route against a stand-in API ---- */
  const sApi = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubApi))" })).data;
  const apiCalls = async () => (await fetch("http://127.0.0.1:30999/stub/api/calls")).json();
  const apiMode = m => fetch(`http://127.0.0.1:30999/stub/api/mode?m=${m}`, { method: "POST" });
  const plansNow = async () => (await brain()).plans.filter(p => p.meta?.by === "api");
  const setApi = code => call("run_script", { code: `const a = window.__stubApi; ${code}; return 1` });
  const waitFor = async (f, n = 40) => { for (let i = 0; i < n && !(await f()); i++) await new Promise(x => setTimeout(x, 250)); };
  const ev = (seq, kind, rid, model = "sonnet") => `a.event = { seq: ${seq}, kind: '${kind}', combatId: 'c1', requestId: '${rid}', model: '${model}', monster: 'M', packet: { you: { label: 'M1' } } }`;
  check("api worker: hard and soft failures told apart", hardFailure(401) && hardFailure(403) && hardFailure(404) && hardFailure(400, "Your credit balance is too low to access the Anthropic API.") && hardFailure(400, "You have reached your specified workspace API usage limits.")
    && !hardFailure(400, "prompt is too long: limit 200000 tokens") && !hardFailure(429) && !hardFailure(500) && !hardFailure(0, "ECONNRESET"));
  check("api worker: failures in words", /out of credit/.test(failureWords(400, "Your credit balance is too low")) && /spend limit/.test(failureWords(400, "usage limits reached")) && /refused the key/.test(failureWords(401)) && /apiModels/.test(failureWords(404, "model: x"))
    && /three tries/.test(failureWords(503)) && /too busy/.test(failureWords(429)) && /couldn't be reached \(ENOTFOUND\)/.test(failureWords(0, "ENOTFOUND")) && /answered 400 \(prompt/.test(failureWords(400, "prompt is too long")));
  check("api worker: a plan out of an answer, and its cost", planOf('```json\n{"a":1}\n```').a === 1 && planOf("no json") === null && Math.abs(costOf({ input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 500, output_tokens: 200 }, [4, 5, 0.2, 20]) - 0.0095) < 1e-12);
  { const p = [4, 5, 0.2, 20], u = h => ({ cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: h, ephemeral_5m_input_tokens: 1000 - h } }), near = (a, b) => Math.abs(a - b) < 1e-12;
    check("api worker: what is stored for an hour costs twice the fresh price, the rest the 5-minute price", near(costOf(u(1000), p), 0.008) && near(costOf(u(400), p), 0.0062) && near(costOf(u(0), p), 0.005) && near(costOf(u(1000), p.map(x => x * 2)), 0.016), [costOf(u(1000), p), costOf(u(400), p), costOf(u(0), p)].join());
    const bodies = [], real = globalThis.fetch, send = async (cfg, sys, o) => { const w = new ApiWorker({ anthropicApiKey: KEY, dataDir, ...cfg }, {}, () => {}, () => {}); w.system = "p"; await w.call("m", "hi", sys, o); return bodies.at(-1).system[0].cache_control; };
    globalThis.fetch = async (u, o) => { bodies.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({}) }; };
    let a, b, c, d; try { a = await send({}); b = await send({ apiCacheHour: false }); c = await send({}, "own prompt"); d = await send({}, null, { speed: "fast", tries: 1 }); } finally { globalThis.fetch = real; }
    check("api worker: the fight's prompt is stored for an hour, fast or not; a prompt of its own, or the switch off, for 5 minutes", a.ttl === "1h" && d.ttl === "1h" && !("ttl" in b) && !("ttl" in c) && [a, b, c, d].every(x => x.type === "ephemeral"), JSON.stringify([a, b, c, d])); }
  await new Promise(x => setTimeout(x, 2500));
  { const looks = await (await fetch("http://127.0.0.1:30999/stub/api/looks")).json(), st = (await call("foundry_status")).data.api?.models;
    check("newer models: the list is read once with the key, foundry_status says nothing newer is out, and no one is told (0.17.0)", looks.length === 1 && looks[0].hasKey && looks[0].version === "2026-10-21" && looks[0].limit === "1000"
      && !!st?.checkedAt && st.newer.length === 0 && !fs.existsSync(path.join(dataDir, "models-told.json")), JSON.stringify({ looks, st })); }
  check("api worker: nothing while no fight is on the API route", (await sApi()).waits.length === 0 && (await apiCalls()).length === 0, JSON.stringify((await sApi()).waits));
  await setApi(`a.want = true; ${ev(100, "turn", "r1", "opus")}`);
  await waitFor(async () => (await plansNow()).length);
  let ap = await plansNow(), calls = await apiCalls(), sa = await sApi();
  check("api worker: says hello on the API route and plans the turn", ap.length === 1 && ap[0].id === "r1" && ap[0].kind === "submit" && ap[0].x?.steps?.[0]?.do === "strike" && sa.waits[0]?.generation === null, JSON.stringify(ap).slice(0, 300));
  check("api worker: the monster's model, the module's prompt cached, the event sent", calls.length === 1 && calls[0].body?.model === "claude-opus-5-6" && calls[0].body?.system?.[0]?.text === "stub api prompt" && calls[0].body?.system?.[0]?.cache_control?.type === "ephemeral"
    && /"requestId":"r1"/.test(calls[0].body?.messages?.[0]?.content?.[0]?.text ?? "") && calls[0].hasKey && calls[0].version === "2023-06-01", JSON.stringify(calls[0]?.body ?? {}).slice(0, 200));
  check("api worker: the plan goes in by api with the model, generation and cost, and the cost is kept on the fight", ap[0]?.meta?.model === "claude-opus-5-6" && ap[0]?.meta?.generation === sa.generation && Math.abs((ap[0]?.meta?.usage?.cost ?? 0) - 0.0094) < 1e-9 && ap[0]?.meta?.usage?.in === 1100 && ap[0]?.meta?.usage?.out === 200
    && sa.spends.length === 1 && sa.spends[0].combat === "c1" && sa.spends[0].model === "claude-opus-5-6" && Math.abs(sa.spends[0].cost - 0.0094) < 1e-9 && sa.spends[0].requestId === "r1", JSON.stringify(sa.spends));
  await setApi(ev(101, "stall", "r1")); await new Promise(x => setTimeout(x, 2000));
  check("api worker: a stall is left to the chat", (await apiCalls()).length === 1 && (await plansNow()).length === 1);
  await apiMode("500"); await setApi(ev(102, "turn", "r2"));
  await waitFor(async () => (await sApi()).handoffs.length >= 1);
  sa = await sApi(); calls = await apiCalls();
  check("api worker: a failing API is tried three times, then the turn is handed on and it keeps listening", calls.length === 4 && calls.slice(1).every(c => c.body?.model === "claude-sonnet-5-6") && sa.handoffs[0]?.id === "r2" && /three tries/.test(sa.handoffs[0]?.reason ?? "") && sa.handoffs[0]?.meta?.by === "api" && !sa.notes.length && sa.spends.length === 1, JSON.stringify(sa.handoffs));
  await apiMode("ok"); await call("run_script", { code: "window.__stubBrain.submitThrow = true; return 1" }); await setApi(ev(103, "turn", "r3"));
  await waitFor(async () => (await sApi()).handoffs.length >= 2);
  sa = await sApi(); await call("run_script", { code: "window.__stubBrain.submitThrow = false; return 1" });
  check("api worker: a plan that can't be handed in has its turn handed on (its cost still kept)", (await apiCalls()).length === 5 && sa.handoffs[1]?.id === "r3" && /couldn't be handed in \(That turn is running/.test(sa.handoffs[1]?.reason ?? "") && sa.spends.length === 2, JSON.stringify(sa.handoffs[1]));
  await setApi(ev(104, "turn", "r4"));
  await waitFor(async () => (await sApi()).handoffs.length >= 3);
  sa = await sApi();
  check("api worker: past its requests an hour (retries counted) it stops, says so on the card and hands the turn on", (await apiCalls()).length === 5 && sa.notes.at(-1)?.state === "capped" && /5 calls in the last hour/.test(sa.handoffs[2]?.reason ?? ""), JSON.stringify(sa.notes));
  const hellos = sa.waits.filter(w => w.generation === null).length;
  await apiMode("401"); await setApi(`a.wake = { n: 1, launch: 'L1' }; ${ev(105, "retry", "r5")}`);
  await waitFor(async () => (await sApi()).handoffs.length >= 4);
  sa = await sApi(); calls = await apiCalls();
  check("api worker: Wake Angel starts it again with a fresh hello (which clears the card's note); a refused key stops it with the reason and hands the turn on", calls.length === 6 && sa.waits.filter(w => w.generation === null).length === hellos + 1 && sa.notes.at(-1)?.state === "stopped" && /refused the key/.test(sa.notes.at(-1)?.reason ?? "") && /refused the key/.test(sa.handoffs[3]?.reason ?? ""), JSON.stringify(sa.notes.at(-1)));
  await apiMode("cut"); await setApi(ev(106, "turn", "r6")); await new Promise(x => setTimeout(x, 2500));
  check("api worker: once stopped it calls nothing until woken", (await apiCalls()).length === 6 && (await plansNow()).length === 1);
  await setApi("a.wake = { n: 2, launch: 'L1' }");
  await waitFor(async () => (await plansNow()).length >= 2);
  ap = await plansNow();
  check("api worker (0.4.5): a turn asks for at least 8000 tokens", (await apiCalls()).filter(c => /"requestId":"r/.test(c.body?.messages?.[0]?.content?.[0]?.text ?? "")).every(c => c.body?.max_tokens >= 8000), JSON.stringify((await apiCalls()).map(c => c.body?.max_tokens)));
  check("api worker (0.4.5): a cut-off answer is logged as cut off, with its tokens and stop reason in the audit", /cut off at 8000 tokens/.test(fs.readFileSync(path.join(dataDir, "bridge.log"), "utf8"))
    && fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").trim().split("\n").map(l => JSON.parse(l)).some(a => a.tool === "api-worker" && a.args?.requestId === "r6" && a.stop === "max_tokens" && a.outTokens === 8000));
  check("api worker: woken again, an answer with no JSON goes in as it came for the module to refuse", ap.length === 2 && ap[1].id === "r6" && ap[1].x === "I would bite the wizard.", JSON.stringify(ap[1] ?? null).slice(0, 200));
  /* 0.4.1: Encounter Builder 0.33.0's fight-start look is answered too, and its "looked" counts as landed (no hand-on) */
  { const handed = (await sApi()).handoffs.length; await apiMode("ok"); await setApi(ev(107, "look", "look", "opus"));
    await waitFor(async () => (await plansNow()).some(p => p.id === "look"));
    const lp = (await plansNow()).find(p => p.id === "look"), lc = (await apiCalls()).at(-1);
    check("api worker: the fight-start look goes to the API with its model and lands without a hand-on", !!lp && lp.kind === "submit" && lp.meta?.model === "claude-opus-5-6" && /"kind":"look"/.test(lc?.body?.messages?.[0]?.content?.[0]?.text ?? "") && /for a "look" event the look/.test(lc?.body?.messages?.[0]?.content?.[0]?.text ?? "") && (await sApi()).handoffs.length === handed, JSON.stringify(lp ?? null).slice(0, 200)); }
  /* 0.4.2: her Fable pick on the module's Model column maps to Fable's model id and is priced */
  { await setApi(ev(108, "turn", "r8", "fable"));
    await waitFor(async () => (await plansNow()).some(p => p.id === "r8"));
    const fp = (await plansNow()).find(p => p.id === "r8"), fc = (await apiCalls()).at(-1);
    check("api worker: a Fable pick goes to claude-fable-5-2 and its cost is counted", fc?.body?.model === "claude-fable-5-2" && fp?.meta?.model === "claude-fable-5-2" && (fp?.meta?.usage?.cost ?? 0) > 0.0094, JSON.stringify(fp?.meta ?? null).slice(0, 200)); }
  /* 0.4.3: Encounter Builder 0.42.0's room pick, answered beside the fights (no fight on the API route needed) */
  { await setApi("a.want = false; a.event = null"); await apiMode("room"); const before = (await apiCalls()).length;
    await call("run_script", { code: "window.__stubRoom.ask = { kind: 'room', sceneId: 's1', scene: 'Map', seq: 501, model: 'sonnet', system: 'stub room prompt', ask: { rooms: [{ room: 1 }, { room: 2 }] }, picture: '#lythara-encounter-builder-rooms' }; return 1" });
    const room = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubRoom))" })).data;
    await waitFor(async () => (await room()).answers.length > 0);
    const rm = await room(), rc = (await apiCalls()).slice(before), body = rc[0]?.body;
    check("api worker: a Preview's room ask goes to the API with its own prompt, the ask and the map picture, and the pick goes back", rm.answers.length === 1 && rm.answers[0].seq === 501 && rm.answers[0].a?.room === 2 && rm.answers[0].meta?.by === "api" && rm.answers[0].meta?.model === "claude-sonnet-5-6" && rm.answers[0].meta?.cost > 0 && rm.shows === 1 && rc.length === 1 && body?.system?.[0]?.text === "stub room prompt" && /"rooms":\[\{"room":1\}/.test(body?.messages?.[0]?.content?.[0]?.text ?? "") && body?.messages?.[0]?.content?.[1]?.type === "image", JSON.stringify(rm.answers).slice(0, 300));
    await new Promise(x => setTimeout(x, 2500));
    check("api worker: a room ask is answered once, and the worker tells the module which it has taken", (await room()).answers.length === 1 && (await apiCalls()).length === before + 1 && (await room()).skips?.includes("s1|501"));
    await apiMode("500"); await call("run_script", { code: "window.__stubRoom.ask = { kind: 'room', sceneId: 's1', seq: 502, model: 'sonnet', system: 'p', ask: {}, picture: 'body; x' }; return 1" });
    await waitFor(async () => (await room()).answers.length > 1, 80);
    const rf = (await room()).answers[1];
    check("api worker: a room ask the API can't answer tells the Preview why; a picture selector that isn't an id is refused", rf?.seq === 502 && /three tries/.test(rf?.meta?.failed ?? "") && (await room()).shows === 1, JSON.stringify(rf ?? null).slice(0, 200));
    await call("run_script", { code: "window.__stubRoom.ask = null; return 1" }); }
  /* 0.4.4: Encounter Builder 0.43.0's Ask Angel, answered beside the fights, with the module's tools and Notion's */
  { const stubAsk = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubAsk))" })).data;
    const tools = "[{ name: 'find_creatures', description: 'find', input_schema: { type: 'object', properties: {} } }, { name: 'rm -rf', description: 'x', input_schema: { type: 'object' } }, { name: 'notion_page', description: 'fake', input_schema: { type: 'object' } }]";
    const putAsk = seq => call("run_script", { code: `window.__stubAsk.ask = { kind: 'build', sceneId: 's1', scene: 'Map', seq: ${seq}, model: 'sonnet', system: 'stub ask prompt', tools: ${tools}, text: 'The GM now: three wolves' }; return 1` });
    await apiMode("ask"); let before = (await apiCalls()).length; await putAsk(601);
    await waitFor(async () => (await stubAsk()).answers.length > 0);
    let sk = await stubAsk();
    check("api worker: an ask past the hourly cap is told why and stops the worker, with no call made", sk.answers[0]?.seq === 601 && /5 calls in the last hour/.test(sk.answers[0]?.meta?.failed ?? "") && (await apiCalls()).length === before, JSON.stringify(sk.answers[0] ?? null).slice(0, 200));
    await putAsk(6011); await waitFor(async () => (await stubAsk()).answers.length > 1);
    sk = await stubAsk(); sk.answers.splice(1);
    check("api worker: while stopped, a new ask is told why at once, with no call made", /the API route is stopped: 5 calls/.test((await stubAsk()).answers[1]?.meta?.failed ?? "") && (await apiCalls()).length === before, JSON.stringify((await stubAsk()).answers[1] ?? null).slice(0, 200));
    await call("run_script", { code: "window.__stubAsk.answers.splice(1); return 1" });
    await setApi("a.wake = { n: 3, launch: 'L1' }"); await new Promise(x => setTimeout(x, 2500));
    before = (await apiCalls()).length; const nBefore = (await (await fetch("http://127.0.0.1:30999/stub/notion/calls")).json()).length; await putAsk(602);
    await waitFor(async () => (await stubAsk()).answers.length > 1, 80);
    sk = await stubAsk(); const ac = (await apiCalls()).slice(before), nc = (await (await fetch("http://127.0.0.1:30999/stub/notion/calls")).json()).slice(nBefore), a2 = sk.answers[1], b0 = ac[0]?.body, b1 = ac[1]?.body;
    const last = b1?.messages?.at(-1)?.content ?? [], marks = JSON.stringify(b1?.messages ?? []).split("cache_control").length - 1;
    check("api worker: an ask goes to the API with the module's prompt, its tools (bad names dropped) and Notion's", ac.length === 2 && b0?.system?.[0]?.text === "stub ask prompt" && (b0?.tools ?? []).map(t => t.name).join() === "find_creatures,notion_search,notion_page" && b0?.messages?.[0]?.content?.[0]?.text === "The GM now: three wolves", JSON.stringify((b0?.tools ?? []).map(t => t.name)));
    check("api worker: the module's tool runs on the page, the Notion ones against Notion with the key and version; the results go back with one cache mark", sk.tools.length === 1 && sk.tools[0].name === "find_creatures" && sk.tools[0].sid === "s1" && sk.tools[0].input?.query === "wolf" && nc.length === 3 && nc.every(c => c.auth && c.version === "2022-06-28") && last.length === 3 && last.every(c => c.type === "tool_result") && /Wolf/.test(last[0].content) && /The old road/.test(last[1].content) && /Wolves hunt here at night\.\\nLairs\\n  - a den by the ford/.test(last[2].content) && marks === 1 && !!last[2].cache_control, JSON.stringify({ nc: nc.length, marks, l2: last[2] }).slice(0, 600));
    check("api worker: the answer goes back with its model, cost and how many calls and tool calls it took", a2?.seq === 602 && a2?.a?.reply === "Three wolves." && a2?.a?.brief?.creatures?.[0]?.uuid === "Actor.w1" && a2?.meta?.model === "claude-sonnet-5-6" && a2?.meta?.calls === 2 && a2?.meta?.toolCalls === 3 && a2?.meta?.cost > 0, JSON.stringify({ a: a2?.a, meta: a2?.meta }).slice(0, 400));
    await apiMode("askloop"); before = (await apiCalls()).length; await putAsk(603);
    await waitFor(async () => (await stubAsk()).answers.length > 2, 80);
    sk = await stubAsk();
    check("api worker: an ask that keeps looking things up stops after apiAskRounds calls and says so (and the worker tells the module which asks it has taken)", (sk.skips ?? []).includes("s1|602") && sk.answers[2]?.seq === 603 && /used 2 calls looking things up/.test(sk.answers[2]?.meta?.failed ?? "") && (await apiCalls()).length === before + 2, JSON.stringify(sk.answers[2] ?? null).slice(0, 200));
    await call("run_script", { code: "window.__stubAsk.ask = null; return 1" }); }
  check("api worker: Notion's text helpers", notionTitle({ properties: { T: { type: "title", title: [{ plain_text: "A" }, { plain_text: "B" }] } } }) === "AB" && notionLine({ type: "heading_3", heading_3: { rich_text: [{ plain_text: "H" }] } }) === "### H" && notionLine({ type: "to_do", to_do: { checked: true, rich_text: [{ plain_text: "x" }] } }) === "[x] x" && notionLine({ id: "p1", type: "child_page", child_page: { title: "Sub" } }) === "[page: Sub] (id p1)" && askTools([{ name: "a_b", description: "d", input_schema: { type: "object" } }], false).length === 1);
  /* 0.9.0: Angel's Map Generator's "describe it", read beside the fights; the cap has one call left here */
  { const desc = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubDescribe))" })).data;
    await apiMode("describe"); const before = (await apiCalls()).length;
    await call("run_script", { code: "window.__stubDescribe.ask = { seq: 701, model: 'sonnet', system: 'stub describe prompt', text: 'a run-down little smithy' }; return 1" });
    await waitFor(async () => (await desc()).answers.length > 0);
    let d = await desc(); const dc = (await apiCalls()).slice(before), db = dc[0]?.body;
    check("api worker: a map description goes to the API with the module's prompt and the GM's words, and the reading goes back", dc.length === 1 && db?.system?.[0]?.text === "stub describe prompt" && db?.messages?.[0]?.content?.[0]?.text === "a run-down little smithy" && db?.max_tokens === 1000 && d.answers[0]?.seq === 701 && d.answers[0]?.a?.kind === "smithy" && d.answers[0]?.meta?.model === "claude-sonnet-5-6" && d.answers[0]?.meta?.cost > 0, JSON.stringify(d.answers).slice(0, 300));
    await new Promise(x => setTimeout(x, 2500));
    check("api worker: a description is read once, and the worker tells the module which it has taken", (await desc()).answers.length === 1 && (await apiCalls()).length === before + 1 && (await desc()).skips?.includes("701"));
    await call("run_script", { code: "window.__stubDescribe.ask = { seq: 702, model: 'sonnet', system: 'p', text: 'a shop' }; return 1" });
    await waitFor(async () => (await desc()).answers.length > 1);
    d = await desc();
    check("api worker: a description past the hourly cap is answered with why, with no call made", d.answers[1]?.seq === 702 && /5 API calls in the last hour/.test(d.answers[1]?.meta?.failed ?? "") && (await apiCalls()).length === before + 1, JSON.stringify(d.answers[1] ?? null).slice(0, 200));
    await call("run_script", { code: "window.__stubDescribe.ask = null; return 1" }); }
  /* 0.22.0: the test lane, here where the hourly cap is used up: its calls don't count against it, and it stops at its own ceiling */
  { const lane = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify({ got: window.__benchGot ?? [], left: window.__angelBench?.queue.length ?? null }))" })).data, st = async () => (await call("foundry_status", {})).data?.api;
    await apiMode("ok"); const before = (await apiCalls()).length, was = await st();
    await call("run_script", { code: "window.__benchGot = []; window.__angelBench = { queue: [1, 2, 3, 4, 5].map(i => ({ id: 'a' + i, model: 'claude-sonnet-5-6', system: 'bench prompt', text: 'turn ' + i, maxTokens: 1000, effort: 'low' })), answer: a => window.__benchGot.push(a) }; window.__angelBench.queue.push({ id: 'x1', model: 'no-such-model', text: 'x' }, { id: 'big', model: 'claude-fable-5-2', text: 'y', maxTokens: 32000 }); return 1" });
    await waitFor(async () => (await lane()).got.length >= 7); const g = (await lane()).got, sent = (await apiCalls()).slice(before), now = await st();
    check("test lane: every ask goes to the API past the hourly cap, with its own prompt and effort, and each answer comes back by its id", ["a1", "a2", "a3", "a4", "a5"].every(id => g.find(a => a.id === id)?.cost > 0 && /Bite the nearest/.test(g.find(a => a.id === id).text)) && sent.length === 5 && g.filter(a => a.cost > 0).every(a => a.tries === 1) && sent.every(c => c.hasKey && c.body.system[0].text === "bench prompt" && c.body.output_config.effort === "low" && c.body.max_tokens === 1000), JSON.stringify(g).slice(0, 300));
    check("test lane: a model with no price is not sent, nor one that could pass the ceiling", g.find(a => a.id === "x1")?.error === "a model with no known price" && g.find(a => a.id === "big")?.error === "ceiling", JSON.stringify(g).slice(-300));
    check("test lane: the status shows what it spent, and the hourly count didn't move", now?.bench?.calls === 5 && now.bench.lane > 0 && now.bench.ceiling === 1 && now.callsLastHour === was.callsLastHour && !JSON.stringify(g).includes(KEY), JSON.stringify(now));
    await call("run_script", { code: "window.__benchGot = []; window.__angelBench.queue.push({ id: 'f1', model: 'claude-opus-5-5', speed: 'fast', text: 'x', maxTokens: 1000 }); return 1" });
    await waitFor(async () => (await lane()).got.length > 0); const fa = (await lane()).got[0], fb = (await apiCalls()).at(-1).body;
    check("test lane: a fast ask reaches the API as fast, is counted at twice the price, and its answer says so (0.23.0)", fb.speed === "fast" && fb.model === "claude-opus-5-5" && fa?.speed === "fast" && Math.abs(fa.cost - 0.0188) < 1e-9 && Math.abs((await st()).bench.lane - now.bench.lane - 0.0188) < 0.0011, JSON.stringify(fa));
    await apiMode("401"); await call("run_script", { code: "window.__benchGot = []; window.__angelBench.queue.push({ id: 'k1', model: 'claude-sonnet-5-6', text: 'x' }); return 1" });
    await waitFor(async () => (await lane()).got.length > 0); const k = (await lane()).got[0], rest = await st();
    check("test lane: a refused key makes it rest and say so, with the ask marked to try again", k?.again === true && /refused the key/.test(k.error) && rest?.bench?.pausedS > 200, JSON.stringify([k, rest?.bench]));
    await apiMode("ok"); await call("run_script", { code: "delete window.__angelBench; return 1" }); }
  { const cfg = { uiWorlds: ["pf2-test"], benchCeiling: 5, benchUntil: "2020-01-01T00:00:00Z", dataDir: fs.mkdtempSync(path.join(dataDir, "bench-")) }, fz = { state: "ready", eval: async () => { throw new Error("looked"); } }, L = () => new BenchLane(cfg, fz, { key: "k", spent: 0 }, () => {}, () => {});
    const a = L(); a.start(); check("test lane: past its end date it never opens or looks", !a.open && a.timer === null);
    cfg.benchUntil = new Date(Date.now() + 60000).toISOString(); const b = L(); b.lane = 2; b.save(); b.pageCeiling = 99; const c = L();
    check("test lane: its spend is kept over a restart, and a page can't raise the ceiling", c.lane === 2 && c.open && b.ceiling === 5);
    fs.writeFileSync(c.file, "{oops"); check("test lane: a spend record that can't be read closes it", !L().open);
    check("test lane: fast mode goes through for a model that has it, held at twice the price, and is refused for one that hasn't (0.23.0)", (() => { const q = (model, speed) => cleanAsk({}, { id: "a", model, text: "t", maxTokens: 1000, speed }), f = q("claude-opus-5-5", "fast"), n = q("claude-opus-5-5"); return f.body?.speed === "fast" && Math.abs(f.most - 2 * n.most) < 1e-9 && !("speed" in n.body) && /speed/.test(q("claude-opus-5-6", "fast").why ?? "") && /speed/.test(q("claude-opus-5-5", "turbo").why ?? ""); })());
    check("test lane: an ask is cleaned before it is sent", cleanAsk({}, { id: "a", model: "claude-opus-5-6", text: "t", effort: "wild", maxTokens: 9e9, tools: [1] }).body.max_tokens === 32000 && !("tools" in cleanAsk({}, { id: "a", model: "claude-opus-5-6", text: "t", tools: [1] }).body) && !!cleanAsk({}, { id: "a b", model: "claude-opus-5-6", text: "t" }).why); }
  /* 0.11.0: a room pick is answered while a fight is on the API route (Wake Angel clears the cap) */
  { const room = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubRoom))" })).data;
    await apiMode("room"); await setApi("a.event = null; a.want = true");
    await waitFor(async () => (await call("foundry_status")).data?.api?.listening === true);
    const listening = (await call("foundry_status")).data?.api?.listening === true;
    const n0 = (await room()).answers.length;
    await call("run_script", { code: "window.__stubRoom.ask = { kind: 'room', sceneId: 's1', scene: 'Map', seq: 503, model: 'sonnet', system: 'stub room prompt', ask: { rooms: [{ room: 1 }, { room: 2 }] } }; return 1" });
    await waitFor(async () => (await room()).answers.length > n0);
    const st = (await call("foundry_status")).data?.api, rm = await room();
    /* the cap is used up by now, so the answer is the cap's reason: what matters is that it comes while the fight is listened to (0.10.0 gave none until the fight ended) */
    check("api worker: a room pick is answered while a fight is listened to", listening && rm.answers.at(-1)?.seq === 503 && /5 calls in the last hour/.test(rm.answers.at(-1)?.meta?.failed ?? ""), JSON.stringify({ listening, st, last: rm.answers.at(-1) ?? null }).slice(0, 300));
    await call("run_script", { code: "window.__stubRoom.ask = null; return 1" }); }
  /* 0.23.0: fast mode's rules, on a worker with a stand-in for the call */
  { const turn = async ({ cfg = {}, world = "pf2-test", flag = true, call: how, kind = "opus" }) => {
      const page = vm.createContext({ game: { world: { id: world }, modules: new Map(), combats: new Map() }, __angelFast: flag }), log = [], audits = [], asked = [];
      const w = new ApiWorker({ anthropicApiKey: KEY, uiWorlds: ["pf2-test"], dataDir, apiFastModel: "claude-opus-5-5", ...cfg }, { state: "ready", eval: async (fn, a) => /submitPlan/.test(String(fn)) ? { state: "ready" } : vm.runInContext(`(${fn})`, page)(a) }, (a, m) => log.push(m), a => audits.push(a));
      w.system = "p"; w.generation = 1; w.call = async (model, content, sys, o) => { asked.push([model, o.speed ?? null, o.tries ?? null, o.timeoutS ?? null]); return how(asked.length, o); };
      await w.handle({ seq: 1, kind: "turn", combatId: "c", requestId: "r", model: kind, packet: {} }); return { asked, audits, spent: w.spent, log }; };
    const ok = (speed) => ({ seconds: 1, json: { content: [{ type: "text", text: "{}" }], usage: { input_tokens: 100, cache_creation_input_tokens: 1000, output_tokens: 200, ...(speed ? { speed } : {}) } } }), near = (a, b) => Math.abs(a - b) < 1e-9;
    const a = await turn({ call: () => ok() }); check("fast mode: one try of 30 s, and an answer that doesn't say its speed is counted as fast", JSON.stringify(a.asked) === '[["claude-opus-5-5","fast",1,30]]' && near(a.spent, 0.0188), JSON.stringify([a.asked, a.spent]));
    const b = await turn({ cfg: { apiModels: { opus: "claude-opus-5-5" } }, call: () => ok() }); check("fast mode: also when Opus 5.5 is the usual model", near(b.spent, 0.0188), b.spent);
    const c = await turn({ call: () => ok("standard") }); check("fast mode: an answer that ran at the usual speed is counted at the usual price", near(c.spent, 0.0094), c.spent);
    const d = await turn({ call: n => { if (n === 1) throw Object.assign(new Error("no answer within 30 seconds"), { status: 0 }); return ok(); } });
    check("fast mode: a try with no answer is counted at its most, and the usual model thinks the turn", d.asked.length === 2 && d.asked[1][0] === "claude-opus-5-6" && d.asked[1][1] === null && d.spent > 0.32 + 0.0094 && d.audits.some(x => x.args.speed === "fast" && x.cost > 0.32), JSON.stringify([d.asked, d.spent]));
    const e = await turn({ call: n => { if (n === 1) throw Object.assign(new Error("busy"), { status: 429 }); return ok(); } }); check("fast mode: a busy answer costs nothing", e.asked.length === 2 && near(e.spent, 0.0094), e.spent);
    const f = await turn({ world: "campaign", call: () => ok() }), g = await turn({ flag: null, call: () => ok() }), h = await turn({ kind: "sonnet", cfg: { apiFast: true }, call: () => ok() });
    check("fast mode: a page's switch does nothing outside the test worlds, nothing is fast by default, and never a Sonnet turn", [f, g].every(x => x.asked.length === 1 && x.asked[0][0] === "claude-opus-5-6" && x.asked[0][1] === null) && h.asked[0][0] === "claude-sonnet-5-6" && h.asked[0][1] === null, JSON.stringify([f.asked, g.asked, h.asked]));
    const i = await turn({ world: "campaign", flag: null, cfg: { apiFast: true }, call: () => ok("fast") }), j = await turn({ cfg: { apiFast: true, apiFastModel: "claude-opus-5-6" }, call: () => ok() }), k = await turn({ cfg: { apiFast: true, apiMaxCallsPerHour: 1 }, call: () => ok() });
    check("fast mode: the owner's setting turns it on in every world; not with a model that hasn't got it, nor on the last call of the hour", i.asked[0][1] === "fast" && j.asked[0][1] === null && k.asked[0][1] === null, JSON.stringify([i.asked, j.asked, k.asked])); }
  /* 0.23.0: fast mode. A test world's page turns it on; Opus turns only; a fast call that fails goes to the usual model; the double price is counted */
  { await apiMode("ok"); await call("run_script", { code: "window.__angelFast = true; return 1" });
    await setApi(`a.wake = { n: 4, launch: 'L1' }; a.want = true; ${ev(120, "turn", "f1", "opus")}`);
    await waitFor(async () => (await plansNow()).some(p => p.id === "f1"));
    const f1 = (await plansNow()).find(p => p.id === "f1"), c1 = (await apiCalls()).at(-1)?.body;
    check("fast mode: an Opus turn goes to Opus 5.5 with speed fast, at twice the price", c1?.model === "claude-opus-5-5" && c1.speed === "fast" && f1?.meta?.model === "claude-opus-5-5" && Math.abs((f1?.meta?.usage?.cost ?? 0) - 0.0188) < 1e-9, JSON.stringify([c1?.model, c1?.speed, f1?.meta]));
    await apiMode("nofast"); const n0 = (await apiCalls()).length; await setApi(ev(121, "turn", "f2", "opus"));
    await waitFor(async () => (await plansNow()).some(p => p.id === "f2"));
    const f2 = (await plansNow()).find(p => p.id === "f2"), c2 = (await apiCalls()).slice(n0).map(c => c.body);
    check("fast mode: when it doesn't answer, the usual model thinks the turn once, at the usual price", c2.length === 2 && c2[0].speed === "fast" && c2[1].model === "claude-opus-5-6" && !("speed" in c2[1]) && f2?.meta?.model === "claude-opus-5-6" && Math.abs((f2?.meta?.usage?.cost ?? 0) - 0.0094) < 1e-9, JSON.stringify([c2.map(c => [c.model, c.speed]), f2?.meta]));
    await apiMode("ok"); await setApi(ev(122, "turn", "f3", "sonnet"));
    await waitFor(async () => (await plansNow()).some(p => p.id === "f3")); const c3 = (await apiCalls()).at(-1)?.body;
    check("fast mode: a Sonnet turn stays as it was", c3?.model === "claude-sonnet-5-6" && !("speed" in c3), JSON.stringify([c3?.model, c3?.speed]));
    await call("run_script", { code: "delete window.__angelFast; return 1" }); await setApi(ev(123, "turn", "f4", "opus"));
    await waitFor(async () => (await plansNow()).some(p => p.id === "f4")); const c4 = (await apiCalls()).at(-1)?.body;
    check("fast mode: with the switch gone Opus turns are as before", c4?.model === "claude-opus-5-6" && !("speed" in c4), JSON.stringify([c4?.model, c4?.speed])); }
  await setApi("a.want = false; a.event = null"); await apiMode("ok");
  r = await call("foundry_status"); check("foundry_status shows the API worker", r.ok && r.data.api?.key === true && typeof r.data.api?.callsLastHour === "number" && r.data.api?.notion === true && !JSON.stringify(r.data).includes(KEY) && !JSON.stringify(r.data).includes(NKEY), JSON.stringify(r.data.api));
  const hl = await (await fetch(PUB + "/health")).json(); check("health says whether the API is on, nothing more", ["listening", "ready", "stopped"].includes(hl.api) && !JSON.stringify(hl).includes(KEY) && !("error" in hl), JSON.stringify(hl));


  /* ---- the painter (0.6.0): Angel's Map Generator's paintings through a stand-in for Google's image API ---- */
  {
    const keyFile = path.join(ROOT, "test", ".secrets", "google-image-key.txt"); fs.rmSync(keyFile, { force: true });
    const DIR = "worlds/pf2-test/angel-map-generator";
    const ask = (seq, extra = "") => call("run_script", { code: `window.__stubPaint.ask = { kind: 'paint', sceneId: 'sMap1', seq: ${seq}, floor: 'ground', src: '${DIR}/sMap1-ground-model-x.jpg', prompt: 'Repaint this. No black ink outlines.', aspect: '5:4', size: '1K', world: 'pf2-test', dir: '${DIR}' ${extra} }; return 1` });
    const answers = async () => (await call("run_script", { code: "return JSON.parse(JSON.stringify(window.__stubPaint.answers))" })).data;
    const pcalls = async () => (await fetch("http://127.0.0.1:30999/stub/paint/calls")).json();
    const pmode = m => fetch(`http://127.0.0.1:30999/stub/paint/mode?m=${m}`, { method: "POST" });
    await ask(601); await waitFor(async () => (await answers()).length > 0);
    let a = await answers();
    check("painter: with no key file an ask is answered failed, in words, and Google isn't called", a.length === 1 && a[0].seq === 601 && /no Google image key/.test(a[0].res?.failed ?? "") && (await pcalls()).length === 0, JSON.stringify(a).slice(0, 200));
    fs.mkdirSync(path.dirname(keyFile), { recursive: true }); fs.writeFileSync(keyFile, GKEY + "\n");
    await ask(602); await waitFor(async () => (await answers()).length > 1);
    a = await answers(); const pc = (await pcalls())[0], got = a[1]?.res, file = path.join(ROOT, "test", ".foundry", "Data", ...(got?.path ?? "x").split("/"));
    check("painter: an ask is painted: the photograph and prompt go to Google with the key, the model, aspect, size and minimal thinking; the picture is saved in the world's module folder, its path handed back, its cost read from Google's usage",
      got?.path === `${DIR}/sMap1-ground-paint-602.png` && fs.existsSync(file) && fs.readFileSync(file).equals(stub.painted) && pc?.hasKey && pc.revision === "2026-05-20" && pc.model === "gemini-nano-banana-2.1"
      && pc.photoSame && pc.mime === "image/jpeg" && pc.format?.aspect_ratio === "5:4" && pc.format?.image_size === "1K" && pc.format?.type === "image" && /No black ink/.test(pc.text) && Math.abs(got.cost - (1300 * 1.5 + 200 * 7.5 + 1120 * 30) / 1e6) < 1e-9 && got.costFrom === "usage" && got.model === "gemini-nano-banana-2.1" && pc.thinking === "minimal",
      JSON.stringify({ got, pc }).slice(0, 400));
    check("painter: a plain ask's input is unchanged (0.15.0): the prompt, then the photograph, no annotations, and the answer carries no mask",
      JSON.stringify(pc?.inputs) === '[{"type":"text","keys":"type,text","ref":null},{"type":"image","keys":"type,mime_type,data","ref":null}]' && pc.maskSame === null && !("mask" in (got ?? {})), JSON.stringify(pc?.inputs));
    await new Promise(x => setTimeout(x, 2500));
    check("painter: an ask is painted once, and the module is told which asks the painter has taken", (await answers()).length === 2 && (await pcalls()).length === 1
      && (await call("run_script", { code: "return window.__stubPaint.skips" })).data?.includes("sMap1|602"));
    /* the answer doesn't reach the module (the page went away): handed in again at the next look, not painted again */
    await call("run_script", { code: "window.__stubPaint.throws = 1; return 1" }); await ask(609); await waitFor(async () => (await answers()).length > 2);
    a = await answers();
    check("painter: an answer that didn't land is handed in again, without a second painting", a[2]?.seq === 609 && a[2]?.res?.path === `${DIR}/sMap1-ground-paint-609.png` && (await pcalls()).length === 2, JSON.stringify(a[2] ?? null).slice(0, 200));
    /* the module asks again for a picture already on disk (a restart lost the answer): handed in, not paid for */
    await call("run_script", { code: "window.__stubPaint.answers = window.__stubPaint.answers.filter(x => x.seq !== 602); return 1" });
    const nAns = (await answers()).length;
    check("painter: an ask it has answered stays answered after the module forgets (skip)", await new Promise(r => setTimeout(r, 2500)).then(async () => (await answers()).length === nAns && (await pcalls()).length === 2));
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" });
    await pmode("401"); await ask(603); await waitFor(async () => (await answers()).length > 0);
    a = await answers();
    check("painter: a refused key is answered failed with Google's words", /Google answered 400: API key not valid/.test(a[0]?.res?.failed ?? "") && !(a[0]?.res?.failed ?? "").includes(GKEY), a[0]?.res?.failed);
    await pmode("500"); await ask(604); await waitFor(async () => (await answers()).length > 1, 60);
    a = await answers(); const n500 = (await pcalls()).filter(c => c.mode === "500").length;
    check("painter: a failing API is tried three times, then answered failed", /Google answered 500/.test(a[1]?.res?.failed ?? "") && n500 === 3, `${n500} tries; ${a[1]?.res?.failed}`);
    await pmode("noimage"); await ask(605); await waitFor(async () => (await answers()).length > 2);
    a = await answers();
    check("painter: an answer with no picture is answered failed", /no picture/.test(a[2]?.res?.failed ?? ""), a[2]?.res?.failed);
    await pmode("ok"); const before = (await pcalls()).length;
    await ask(606, ", dir: 'worlds/pf2-test/elsewhere'"); await waitFor(async () => (await answers()).length > 3);
    a = await answers();
    check("painter: an ask whose photograph is outside the module's folder is refused without calling Google", /module's folder/.test(a[3]?.res?.failed ?? "") && (await pcalls()).length === before, a[3]?.res?.failed);
    await ask(607); await waitFor(async () => (await answers()).length > 4);
    await ask(608); await waitFor(async () => (await answers()).length > 5);
    a = await answers();
    check("painter: past paintMaxPerHour requests it refuses, in words, and marks it as the hourly limit", a[4]?.res?.path && /limit of 8 paintings an hour/.test(a[5]?.res?.failed ?? "") && a[5]?.res?.limit === "hour", JSON.stringify(a[5]?.res));
    /* 0.6.1: a GM's grant from the module raises the hour's limit, for an hour from when the painter first sees it, never past paintMaxGrant */
    await ask(610, ", grant: { id: 'g1', extra: 1 }"); await waitFor(async () => (await answers()).length > 6);
    await ask(611, ", grant: { id: 'g1', extra: 1 }"); await waitFor(async () => (await answers()).length > 7);
    a = await answers();
    check("painter: a GM's grant lets that many more through, then the limit holds again", a[6]?.res?.path === `${DIR}/sMap1-ground-paint-610.png` && /limit of 9 paintings an hour/.test(a[7]?.res?.failed ?? "") && a[7]?.res?.limit === "hour", JSON.stringify(a.slice(6)).slice(0, 300));
    const seen = new Map(), t0 = 1e12;
    check("painter: grantExtra counts an hour from first sight, caps the grant and ignores a malformed one",
      grantExtra({ id: "a", extra: 30 }, seen, 300, t0) === 30 && grantExtra({ id: "a", extra: 30 }, seen, 300, t0 + 3599e3) === 30 && grantExtra({ id: "a", extra: 30 }, seen, 300, t0 + 3601e3) === 0
      && grantExtra({ id: "b", extra: 9999 }, seen, 300, t0) === 300 && grantExtra({ id: "c", extra: -5 }, seen, 300, t0) === 0 && grantExtra({ id: "../x y", extra: 5 }, seen, 300, t0) === 0
      && grantExtra(null, seen, 300, t0) === 0 && grantExtra({ id: 7, extra: 5 }, seen, 300, t0) === 0
      && grantExtra({ id: "p", extra: 5 }, seen, 300, t0, { peek: true }) === 5 && !seen.has("p") && grantExtra({ id: "q", extra: 5 }, seen, 300, t0 + 3 * 3600e3) === 5 && !seen.has("a"));
    const st = await call("foundry_status", {});
    check("painter: foundry_status shows the painter (key there, model, paintings this hour, spent) and never the key", st.data?.paint?.key === true && st.data.paint.model === "gemini-nano-banana-2.1" && st.data.paint.paintsLastHour >= 9 && st.data.paint.limitThisHour === 9 && st.data.paint.spentToday > 0 && st.data.paint.spent > 0 && !st.text.includes(GKEY), JSON.stringify(st.data?.paint));
    const h = await (await fetch(PUB + "/health")).json();
    check("painter: /health says whether it can paint", h.paint === "ready", JSON.stringify(h));
    check("painter: the helpers", imageOf({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "x".repeat(200) } }] } }] })?.mime === "image/png" && imageOf({ steps: [{ type: "thought", summary: [{ type: "image", data: "y".repeat(200) }] }] }) === null
      && errorWords(403, { error: { message: "bad AIzaSyAbcdefghijklmnopqrstuvwx" } }).includes("[key]") && paintCost({ m: { "1K": 0.03, "2K": 0.05 } }, "m", "2K") === 0.05
      && (() => { try { paintTarget("/d", { dir: "worlds/w/angel-map-generator", world: "w", sceneId: "../x", floor: "g", seq: 1 }, "png"); return false; } catch { return true; } })()
      && (() => { try { photoUrl("http://f", { dir: "worlds/w/angel-map-generator", src: "worlds/w/angel-map-generator/../../x" }); return false; } catch { return true; } })()
      && scrubKey("bad header value: secret-key-123 here", "secret-key-123") === "bad header value: [key] here"
      && (() => { const f = path.join(ROOT, "test", ".secrets", "two-lines.txt"); fs.writeFileSync(f, "AIzaFirstLine1234567890\r\nsecond"); return readKey("test/.secrets/two-lines.txt") === null; })()
      && photoUrl("http://f/", { dir: "worlds/w/angel-map-generator", src: "worlds/w/angel-map-generator/a b.jpg?v=1" }) === "http://f/worlds/w/angel-map-generator/a%20b.jpg");
    /* 0.8.0: the look, a vision model's comparison of the painting with its photograph, after a painting and on its own */
    check("painter: the module is asked for paint and look asks", JSON.stringify((await call("run_script", { code: "return window.__stubPaint.kinds" })).data) === '["paint","look"]');
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" }); let nCalls = (await pcalls()).length;
    await ask(612, ", grant: { id: 'g2', extra: 5 }, look: 'Compare the two pictures.'"); await waitFor(async () => (await answers()).length > 0);
    a = await answers(); let lc = (await pcalls()).slice(nCalls);
    check("painter: an ask with a look is painted, then the photograph and the painting go to the vision model with the look's words, and the look comes back with the painting",
      a[0]?.res?.path === `${DIR}/sMap1-ground-paint-612.png` && /washstand/.test(a[0]?.res?.look?.text ?? "") && a[0].res.look.model === "gemini-3.8-flash" && Math.abs(a[0].res.look.cost - (4000 * 0.75 + 1000 * 3.75) / 1e6) < 1e-9
      && lc.length === 2 && lc[1].model === "gemini-3.8-flash" && lc[1].images === 2 && lc[1].photoSame && lc[1].text === "Compare the two pictures." && lc[1].thinking === "low" && !lc[1].format && lc[1].hasKey,
      JSON.stringify({ res: a[0]?.res, lc }).slice(0, 500));
    nCalls = (await pcalls()).length;
    await call("run_script", { code: `window.__stubPaint.ask = { kind: 'look', sceneId: 'sMap1', seq: 613, floor: 'ground', src: '${DIR}/sMap1-ground-model-x.jpg', painted: '${DIR}/sMap1-ground-paint-612.png', prompt: 'Look again.', world: 'pf2-test', dir: '${DIR}' }; return 1` });
    await waitFor(async () => (await answers()).length > 1);
    a = await answers(); lc = (await pcalls()).slice(nCalls);
    check("painter: a look on its own fetches both pictures from Foundry, asks the vision model once and hands the words to the module's lookAnswer",
      a[1]?.kind === "look" && a[1].seq === 613 && /washstand/.test(a[1].res?.text ?? "") && a[1].res.cost > 0 && lc.length === 1 && lc[0].images === 2 && lc[0].text === "Look again.", JSON.stringify({ a: a[1], lc }).slice(0, 400));
    nCalls = (await pcalls()).length;
    await call("run_script", { code: `window.__stubPaint.ask = { kind: 'look', sceneId: 'sMap1', seq: 614, floor: 'ground', src: '${DIR}/sMap1-ground-model-x.jpg', painted: 'worlds/pf2-test/other/x.png', prompt: 'Look.', world: 'pf2-test', dir: '${DIR}' }; return 1` });
    await waitFor(async () => (await answers()).length > 2);
    a = await answers();
    check("painter: a look at a picture outside the module's folder is refused without calling Google", a[2]?.kind === "look" && /module's folder/.test(a[2].res?.failed ?? "") && (await pcalls()).length === nCalls, JSON.stringify(a[2]));
    await call("run_script", { code: `window.__stubPaint.ask = { kind: 'look', sceneId: '../x', seq: 699, floor: 'ground', src: '${DIR}/sMap1-ground-model-x.jpg', painted: '${DIR}/sMap1-ground-paint-612.png', prompt: 'Look.', world: 'pf2-test', dir: '${DIR}' }; return 1` });
    await waitFor(async () => (await answers()).length > 3);
    a = await answers();
    check("painter: a look whose names aren't the module's is refused like a paint", a[3]?.kind === "look" && /names aren't the module's/.test(a[3].res?.failed ?? "") && (await pcalls()).length === nCalls, JSON.stringify(a[3]));
    await call("run_script", { code: "window.__stubPaint.answers = window.__stubPaint.answers.filter(x => x.seq !== 699); return 1" });
    await pmode("look500"); nCalls = (await pcalls()).length;
    await ask(615, ", grant: { id: 'g2', extra: 5 }, look: 'Compare.'"); await waitFor(async () => (await answers()).length > 3, 60);
    a = await answers(); lc = (await pcalls()).slice(nCalls); await pmode("ok");
    check("painter: a failed look never fails the painting: the painting comes back with the look's failure in words, the look tried twice", a[3]?.res?.path === `${DIR}/sMap1-ground-paint-615.png` && /Google answered 500/.test(a[3].res.look?.failed ?? "") && lc.length === 3, JSON.stringify({ res: a[3]?.res, n: lc.length }));
    /* 0.8.1: a repaint's src is the first painting; the look still compares with the photograph the module names in lookSrc */
    nCalls = (await pcalls()).length;
    await ask(616, `, grant: { id: 'g2', extra: 5 }, src: '${DIR}/sMap1-ground-paint-612.png', lookSrc: '${DIR}/sMap1-ground-model-x.jpg', look: 'Compare again.'`); await waitFor(async () => (await answers()).length > 4);
    a = await answers(); lc = (await pcalls()).slice(nCalls);
    check("painter: a repaint's look compares the photograph (lookSrc), not the first painting it edits", a[4]?.res?.path === `${DIR}/sMap1-ground-paint-616.png` && /washstand/.test(a[4].res.look?.text ?? "") && lc.length === 2 && !lc[0].photoSame && lc[1].photoSame && lc[1].images === 2,
      JSON.stringify({ res: a[4]?.res, lc }).slice(0, 400));
    const st2 = await call("foundry_status", {});
    check("painter: foundry_status shows the look's model and looks this hour", st2.data?.paint?.lookModel === "gemini-3.8-flash" && st2.data.paint.looksLastHour >= 4, JSON.stringify(st2.data?.paint));
    check("painter: textOf and lookCost", textOf({ steps: [{ type: "thought", summary: [{ type: "text", text: "no" }] }, { type: "model_output", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }] }) === "a\nb"
      && textOf({ candidates: [{ content: { parts: [{ text: "t", thought: true }, { text: "u" }] } }] }) === "u" && textOf({}) === ""
      && lookCost({ m: { in: 1, out: 2 } }, "m", { total_input_tokens: 1e6, total_output_tokens: 5e5, total_thought_tokens: 5e5 }) === 3 && lookCost({}, "x", null) === 0);
    /* 0.14.0: real cost, honest retries, thinking, Batch and the daily dollar ceiling */
    const ledger = () => JSON.parse(fs.readFileSync(path.join(ROOT, "test", ".data", "paint-ledger.json"), "utf8"));
    const auditRecs = () => fs.readFileSync(path.join(ROOT, "test", ".data", "audit.log"), "utf8").trim().split("\n").map(l => { try { return JSON.parse(l); } catch { return {}; } });
    const G = ", grant: { id: 'g3', extra: 40 }";
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" });
    await pmode("500once"); nCalls = (await pcalls()).length; let nLedger = ledger().length;
    await ask(620, G); await waitFor(async () => (await answers()).length > 0, 60);
    a = await answers(); let L = ledger().slice(nLedger), au = auditRecs().filter(x => x.tool === "painter" && x.args?.seq === 620).pop();
    check("painter: a busy answer then a picture: both tries count against the hour, only the answered one is charged, and the audit says so",
      a[0]?.res?.path && Math.abs(a[0].res.cost - 0.03705) < 1e-9 && L.length === 2 && L[0].failed === 503 && L[0].cost === 0 && L[1].real && Math.abs(L[1].cost - 0.03705) < 1e-9 && au?.tries === 2 && JSON.stringify(au?.failedTries) === "[503]" && /only the answered/.test(au?.charged ?? ""),
      JSON.stringify({ res: a[0]?.res, L, au }).slice(0, 500));
    await pmode("nousage"); await ask(621, G); await waitFor(async () => (await answers()).length > 1);
    a = await answers(); L = ledger().pop();
    check("painter: an answer with no usage is charged the flat price, and says so", Math.abs(a[1]?.res?.cost - 0.0336) < 1e-9 && a[1].res.costFrom === "flat" && L.est === true, JSON.stringify({ res: a[1]?.res, L }));
    await pmode("ok"); nCalls = (await pcalls()).length;
    await ask(622, G + ", thinking: 'high'"); await waitFor(async () => (await answers()).length > 2);
    lc = (await pcalls()).slice(nCalls);
    check("painter: an ask may name a thinking level for a trial (minimal, medium, high only)", lc[0]?.thinking === "high" && thinkingOf({ paintThinking: "minimal" }, { thinking: "silly" }) === "minimal" && thinkingOf({ paintThinking: "x" }, null) === null, JSON.stringify(lc));
    await pmode("nothinking"); nCalls = (await pcalls()).length;
    await ask(623, G); await waitFor(async () => (await answers()).length > 3);
    a = await answers(); lc = (await pcalls()).slice(nCalls); au = auditRecs().filter(x => x.tool === "painter" && x.args?.seq === 623).pop();
    check("painter: a model that refuses the thinking setting is asked once more without it, and the audit says so", a[3]?.res?.path && lc.length === 2 && lc[0].thinking === "minimal" && lc[1].thinking === null && au?.thinking === "refused", JSON.stringify({ lc, au }).slice(0, 400));
    /* Batch: one job per ask through generateContent's batchGenerateContent; the estimate at half the flat price, settled to the real cost */
    await pmode("ok"); nCalls = (await pcalls()).length; nLedger = ledger().length;
    await ask(624, G + ", batch: true, size: '2K'"); await waitFor(async () => (await pcalls()).slice(nCalls).some(c => c.batch));
    let bc = (await pcalls()).slice(nCalls).find(c => c.batch), stB = await call("foundry_status", {});
    check("painter: a batch ask is sent to Google's Batch (model, prompt, photograph, image only, size, aspect, thinking, its key), counted at half the flat price while it waits",
      bc?.hasKey && bc.model === "gemini-nano-banana-2.1" && bc.key === "sMap1|624" && /No black ink/.test(bc.text) && bc.photoSame && JSON.stringify(bc.modalities) === '["IMAGE"]' && bc.imageSize === "2K" && bc.aspect === "5:4" && bc.thinking === "minimal"
      && stB.data?.paint?.batch?.waiting === 1 && ledger().slice(nLedger).some(x => x.kind === "batch" && x.est && Math.abs(x.cost - 0.0252) < 1e-9), JSON.stringify({ bc, b: stB.data?.paint?.batch }).slice(0, 400));
    await waitFor(async () => (await answers()).length > 4, 30);
    a = await answers(); const bl = ledger().find(x => x.kind === "batch" && x.batch === "batches/b1");
    const batchCost = +(((1300 * 1.5 + 200 * 7.5 + 1120 * 30) / 1e6) * 0.5).toFixed(5);
    check("painter: when the job is done, the picture is saved and handed in like a direct one, at the real Batch cost",
      a[4]?.seq === 624 && a[4].res?.path === `${DIR}/sMap1-ground-paint-624.png` && a[4].res.batch === true && Math.abs(a[4].res.cost - batchCost) < 1e-9 && a[4].res.costFrom === "usage" && bl?.real && Math.abs(bl.cost - batchCost) < 1e-9
      && (await call("foundry_status", {})).data?.paint?.batch?.waiting === 0 && (await pcalls()).filter(c => c.batch && c.key === "sMap1|624").length === 1 && (await pcalls()).filter(c => c.batchPoll).every(c => c.hasKey), JSON.stringify({ res: a[4]?.res, bl }).slice(0, 400));
    await pmode("batchfail"); await ask(625, G + ", batch: true"); await waitFor(async () => (await answers()).length > 5, 30);
    a = await answers(); await pmode("ok");
    check("painter: a Batch job that fails is answered failed in words and charged nothing", /Batch job ended failed/.test(a[5]?.res?.failed ?? "") && ledger().find(x => x.batch === "batches/b2")?.cost === 0, JSON.stringify(a[5]?.res));
    /* 0.15.0: a model and a mask per ask */
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" });
    const bySeq = async s => (await answers()).find(x => x.seq === s)?.res, MASK = `${DIR}/sMap1-ground-mask-1.png`, B3 = "gemini-nano-banana-3";
    nCalls = (await pcalls()).length;
    await ask(630, G + `, model: '${B3}'`); await waitFor(async () => !!(await bySeq(630)));
    await ask(631, G + ", model: 'gemini-made-up-9'"); await waitFor(async () => !!(await bySeq(631)));
    lc = (await pcalls()).slice(nCalls); let r630 = await bySeq(630), r631 = await bySeq(631);
    check("painter: an ask's model is used when it is on paintModelsAllowed; one that isn't is painted on the config's model, not failed, and the answer says which",
      r630?.path && r630.model === B3 && r631?.path && r631.model === "gemini-nano-banana-2.1" && lc.length === 2 && lc[0].model === B3 && lc[1].model === "gemini-nano-banana-2.1" && lc[0].inputs?.[0]?.type === "text",
      JSON.stringify({ r630, r631, lc: lc.map(c => c.model) }).slice(0, 400));
    nCalls = (await pcalls()).length;
    await ask(632, G + `, model: '${B3}', mask: '${MASK}'`); await waitFor(async () => !!(await bySeq(632)));
    lc = (await pcalls()).slice(nCalls); let r632 = await bySeq(632); au = auditRecs().filter(x => x.tool === "painter" && x.args?.seq === 632).pop();
    check("painter: a masked ask sends the photograph as base image, the mask, then the prompt, on nano-banana-3 with aspect, size and thinking; the answer and audit say mask, the audit holds no picture",
      r632?.path === `${DIR}/sMap1-ground-paint-632.png` && r632.mask === true && r632.model === B3 && lc.length === 1 && lc[0].model === B3
      && JSON.stringify(lc[0].inputs) === '[{"type":"image","keys":"type,mime_type,data,annotations","ref":"base_image"},{"type":"image","keys":"type,mime_type,data,annotations","ref":"mask"},{"type":"text","keys":"type,text","ref":null}]'
      && lc[0].photoSame && lc[0].mime === "image/jpeg" && lc[0].maskSame === true && lc[0].maskMime === "image/png" && /No black ink/.test(lc[0].text) && lc[0].format?.aspect_ratio === "5:4" && lc[0].format?.image_size === "1K" && lc[0].thinking === "minimal"
      && au?.args?.mask === true && au.args.model === B3 && !JSON.stringify(au).includes(stub.mask.toString("base64")), JSON.stringify({ r632, lc, au }).slice(0, 600));
    nCalls = (await pcalls()).length;
    await ask(633, G + `, model: '${B3}', mask: '${MASK}', batch: true`); await waitFor(async () => !!(await bySeq(633)));
    lc = (await pcalls()).slice(nCalls); const r633 = await bySeq(633);
    check("painter: a masked ask marked batch is painted directly, not sent to Batch", r633?.path === `${DIR}/sMap1-ground-paint-633.png` && r633.mask === true && !r633.batch && lc.length === 1 && !lc[0].batch && lc[0].inputs?.[1]?.ref === "mask"
      && (await call("foundry_status", {})).data?.paint?.batch?.waiting === 0, JSON.stringify({ r633, lc }).slice(0, 400));
    nCalls = (await pcalls()).length; nLedger = ledger().length;
    await ask(634, G + `, mask: '${MASK}'`); await waitFor(async () => !!(await bySeq(634)));
    await ask(635, G + `, model: 'gemini-made-up-9', mask: '${MASK}', batch: true`); await waitFor(async () => !!(await bySeq(635)));
    const r634 = await bySeq(634), r635 = await bySeq(635);
    check("painter: a masked ask on a model that doesn't take masks is failed in words, without calling Google or counting against the hour",
      /A masked painting needs a model that takes masks \(gemini-nano-banana-3\); this ask would be painted on gemini-nano-banana-2\.1\./.test(r634?.failed ?? "") && /needs a model that takes masks/.test(r635?.failed ?? "") && !r634.limit
      && (await pcalls()).length === nCalls && ledger().length === nLedger, JSON.stringify({ r634, r635 }).slice(0, 400));
    await ask(636, G + `, model: '${B3}', mask: 'worlds/pf2-test/other/m-mask.png'`); await waitFor(async () => !!(await bySeq(636)));
    await ask(637, G + `, model: '${B3}', mask: '${DIR}/sMap1-ground-mask-1.jpg'`); await waitFor(async () => !!(await bySeq(637)));
    await ask(638, G + `, model: '${B3}', mask: '${DIR}/sMap1-ground-mask-fake.png'`); await waitFor(async () => !!(await bySeq(638)));
    const r636 = await bySeq(636), r637 = await bySeq(637), r638 = await bySeq(638);
    check("painter: a mask outside the module's folder, not named .png, or whose bytes aren't a PNG is refused in words without calling Google",
      /mask isn't a PNG in the module's folder/.test(r636?.failed ?? "") && /mask isn't a PNG in the module's folder/.test(r637?.failed ?? "") && /The mask isn't a PNG\./.test(r638?.failed ?? "") && !/folder/.test(r638.failed)
      && (await pcalls()).length === nCalls && ledger().length === nLedger, JSON.stringify({ r636, r637, r638 }).slice(0, 400));
    const MC = { paintModel: "m1", paintModelsAllowed: ["m1", "m2"] }, MD = "worlds/w/angel-map-generator";
    const throwsOn = f => { try { f(); return false; } catch (e) { return /PNG in the module's folder/.test(e.message); } };
    check("painter: modelOf, maskUrl and hasMask", modelOf(MC, { model: "m2" }) === "m2" && modelOf(MC, { model: "m3" }) === "m1" && modelOf(MC, { model: 2 }) === "m1" && modelOf(MC, null) === "m1" && modelOf({ paintModel: "m1" }, { model: "m2" }) === "m1"
      && maskUrl("http://f/", { dir: MD, mask: `${MD}/a b.PNG?v=2` }) === "http://f/worlds/w/angel-map-generator/a%20b.PNG"
      && throwsOn(() => maskUrl("http://f", { dir: MD, mask: `${MD}/../x.png` })) && throwsOn(() => maskUrl("http://f", { dir: MD, mask: "worlds/w/other/x.png" })) && throwsOn(() => maskUrl("http://f", { dir: MD, mask: `${MD}/x.jpg` }))
      && throwsOn(() => maskUrl("http://f", { dir: MD, mask: `${MD}\\x.png` })) && throwsOn(() => maskUrl("http://f", { dir: MD, mask: `${MD}/x.png.jpg?y=.png` }))
      && hasMask({ mask: "a.png" }) && !hasMask({ mask: "" }) && !hasMask({ mask: true }) && !hasMask(null));
    const stM = await call("foundry_status", {});
    check("painter: foundry_status shows the models an ask may name and the models that take masks", JSON.stringify(stM.data?.paint?.models) === '["gemini-nano-banana-2.1","gemini-nano-banana-3"]' && JSON.stringify(stM.data.paint.maskModels) === '["gemini-nano-banana-3"]', JSON.stringify(stM.data?.paint));
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" });
    /* the daily ceiling: paintMaxDollarsPerDay 0.8 in the tests (0.6 before 0.15.0 added four paintings); a dear answer (lots of thinking) passes it, the next ask is refused in words */
    await pmode("pricey"); await ask(626, G); await waitFor(async () => (await answers()).length > 0);
    await pmode("ok"); nCalls = (await pcalls()).length; await ask(627, G); await waitFor(async () => (await answers()).length > 1);
    a = await answers(); const stC = await call("foundry_status", {});
    check("painter: past the daily dollar ceiling a painting is refused in words, marked as the day's limit, and Google isn't called; no grant raises it",
      a[0]?.res?.path && a[0].res.cost > 0.45 && a[1]?.res?.limit === "day" && /daily ceiling/.test(a[1].res.failed ?? "") && /paintMaxDollarsPerDay/.test(a[1].res.failed) && (await pcalls()).length === nCalls,
      JSON.stringify(a).slice(0, 400));
    check("painter: foundry_status shows today's real spend, the ceiling, what is left, the spend in all and the thinking level",
      stC.data?.paint?.spentToday > 0.8 && stC.data.paint.ceilingPerDay === 0.8 && stC.data.paint.leftToday === 0 && stC.data.paint.spentInAll?.dollars >= stC.data.paint.spentToday - 1e-3 && typeof stC.data.paint.spentInAll.since === "string" && stC.data.paint.thinking === "minimal", JSON.stringify(stC.data?.paint));
    await call("run_script", { code: "window.__stubPaint.answers = []; return 1" });
    await call("run_script", { code: `window.__stubPaint.ask = { kind: 'look', sceneId: 'sMap1', seq: 628, floor: 'ground', src: '${DIR}/sMap1-ground-model-x.jpg', painted: '${DIR}/sMap1-ground-paint-612.png', prompt: 'Look.', world: 'pf2-test', dir: '${DIR}' }; return 1` });
    await waitFor(async () => (await answers()).length > 0);
    a = await answers();
    check("painter: past the ceiling a look is refused in words too", a[0]?.kind === "look" && a[0].res?.limit === "day" && /daily ceiling/.test(a[0].res.failed ?? ""), JSON.stringify(a[0]));
    check("painter: tokensOf, usageCost, batchStateOf, batchResultOf, dayOf",
      JSON.stringify(tokensOf({ usage: { total_input_tokens: 10, total_output_tokens: 1130, total_thought_tokens: 5, output_tokens_by_modality: [{ modality: "IMAGE", tokens: 1120 }, { modality: "TEXT", tokens: 10 }] } })) === '{"input":10,"thought":5,"image":1120,"text":10}'
      && JSON.stringify(tokensOf({ usage: { total_input_tokens: 10, total_output_tokens: 1120 } })) === '{"input":10,"thought":0,"image":1120,"text":0}'
      && JSON.stringify(tokensOf({ usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1120, thoughtsTokenCount: 3 } })) === '{"input":7,"thought":3,"image":1120,"text":0}' && tokensOf({}) === null
      && usageCost({ m: { in: 1, out: 2, image: 3 } }, "m", { input: 1e6, thought: 1e6, image: 1e6, text: 0 }) === 6 && usageCost({ m: { in: 1, out: 2, image: 3 } }, "m", { input: 1e6, thought: 1e6, image: 1e6, text: 0 }, 0.5) === 3 && usageCost({}, "m", { input: 1 }) === null && usageCost({ m: {} }, "m", null) === null
      && batchStateOf({ metadata: { state: "JOB_STATE_RUNNING" } }) === "running" && batchStateOf({ metadata: { state: "BATCH_STATE_SUCCEEDED" } }) === "succeeded" && batchStateOf({}) === "unknown"
      && batchResultOf({ dest: { inlinedResponses: [{ error: { message: "x" } }] } })?.error?.message === "x" && batchResultOf({ response: { inlinedResponses: { inlinedResponses: [{ response: { candidates: [] } }] } } })?.response != null && batchResultOf({ metadata: {} }) === null
      && /^\d{4}-\d\d-\d\d$/.test(dayOf()));
    await call("run_script", { code: "window.__stubPaint.ask = null; return 1" });
  }

  /* ---- the table's door (0.24.0): on its own, then through the running bridge ---- */
  await tableTests(check);
  {
    const tpost = async lines => { const b = Buffer.from(JSON.stringify({ session: "s1", table: "home", lines })), time = Date.now(), nonce = crypto.randomBytes(16).toString("hex"), hash = crypto.createHash("sha256").update(b).digest("hex");
      return (await fetch(PUB + "/table/lines", { method: "POST", headers: { "x-draft-time": String(time), "x-draft-nonce": nonce, "x-draft-hash": hash, "x-draft-sig": crypto.sign(null, Buffer.from(`POST\n/table/lines\n${time}\n${nonce}\n${hash}`), DPRIV).toString("base64") }, body: b })).status; };
    const WORDS = "zebra lantern password";
    const h = await call("table_listen", {}), w = call("table_listen", { listener: h.data.listener, cursor: h.data.cursor, noteCursor: h.data.noteCursor, maxSeconds: 20 }), t0 = Date.now();
    const st = await tpost([{ n: 1, at: Date.now(), who: "Gem", role: "GM", text: "Angel, " + WORDS }]), r = await w, took = Date.now() - t0;
    check("table: through the bridge, a signed line wakes the waiting table_listen, with where the fight stands", h.ok && st === 200 && r.data.why === "called" && r.data.lines[0].text.includes(WORDS) && /^round 2, turn: Test Hero/.test(r.data.fight ?? "") && took < 5000, `${took} ms ${r.text.slice(0, 300)}`);
    const n = call("table_listen", { listener: h.data.listener, cursor: r.data.cursor, noteCursor: r.data.noteCursor, maxSeconds: 20 });
    await call("run_script", { code: "const m = await ChatMessage.create({ content: 'help me', whisper: ['u1'], speaker: {} }); m.author = { name: 'Gamemaster', isGM: true }; const p = await ChatMessage.create({ content: 'from a player', whisper: ['u1'], speaker: {} }); p.author = { name: 'Kim', isGM: false }; return 1" });
    const g = await n, again = await call("table_listen", { listener: h.data.listener, cursor: g.data.cursor, noteCursor: g.data.noteCursor, maxSeconds: 2 }), lost = await call("table_listen", { listener: h.data.listener, cursor: r.data.cursor, noteCursor: r.data.noteCursor, maxSeconds: 2 });
    check("table: the GM's /gm note wakes it once; a player's whisper doesn't", g.data.why === "note" && g.data.notes.length === 1 && g.data.notes[0].text === "help me" && again.data.why === "time" && lost.data.why === "note", g.text.slice(0, 300));
    await call("run_script", { code: "globalThis.__lj = []; game.macros ??= {}; const was = game.macros.getName?.bind(game.macros); game.macros.getName = n => n === 'Live journal: write' ? { execute: async o => { __lj.push(o); } } : was?.(n); return 1" });
    await tpost([{ n: 20, at: Date.now(), who: "Kim", role: "player", text: "Angel, hi", quick: true }, { n: 21, at: Date.now(), who: "Angel", role: "angel", text: "Hi <img src=x onerror=alert(1)> " + WORDS, re: 20 }]); await new Promise(r => setTimeout(r, 700));
    const lj = await call("run_script", { code: "return __lj" }), note = JSON.stringify(lj.data);
    check("table: a quick answer reaches the live journal's macro as plain text, to the table", /"to":"table"/.test(note) && /&lt;img/.test(note) && !/<img/.test(note) && /"who":"Kim"/.test(note), note.slice(0, 300));
    /* review 3: a write that outlives the bridge's wait isn't overtaken, and one that waited too long is dropped */
    { const order = [], F = tableShowOnce, was = [globalThis.game, globalThis.document]; globalThis.game = { macros: { getName: () => ({ execute: async o => { const x = o.note.text; order.push("+" + x); await new Promise(r => setTimeout(r, x === "a" ? 400 : 1)); order.push("-" + x); } }) } }; globalThis.document = { createElement: () => ({ set textContent(v) { this.innerHTML = v; } }) };
      const all = await Promise.all([F({ text: "a" }), F({ text: "b", until: Date.now() + 100 }), F({ text: "c", until: Date.now() + 9000 })]); [globalThis.game, globalThis.document] = was; delete globalThis.__tableShow;
      check("table: a slow journal write is never overtaken, and an expired one is dropped", order.join("") === "+a-a+c-c" && all.join() === "ok,too late,ok", order.join("") + all); }
    const files = ["bridge.log", "audit.log"].map(f => fs.readFileSync(path.join(dataDir, f), "utf8")).join("");
    check("table: the words reach no log and no audit record; the status shows only that it is on", !files.includes(WORDS) && /"tool":"table_listen"/.test(files) && (await call("foundry_status", {})).data.table?.on === true);
  }

  /* ---- the draft painter (0.16.0): the helper on the owner's PC fetches draft jobs through a signed door; never Google, never counted ---- */
  {
    const DIR = "worlds/pf2-test/angel-map-generator", DM = "local-klein";
    const sha = b => crypto.createHash("sha256").update(b).digest("hex");
    /* signed the helper's way (after review): the path only, never a query; the body's sha256 in x-draft-hash, checked once the body is read */
    const dsign = (url, body, { key = DPRIV, time = Date.now(), nonce = crypto.randomBytes(16).toString("hex") } = {}) => {
      const hash = sha(body), p = url.split("?")[0];
      return { "x-draft-time": String(time), "x-draft-nonce": nonce, "x-draft-hash": hash, "x-draft-sig": crypto.sign(null, Buffer.from(`POST\n${p}\n${time}\n${nonce}\n${hash}`), key).toString("base64") };
    };
    const dpost = async (url, body, o = {}) => {
      const b = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const headers = o.headers ?? (o.unsigned ? {} : dsign(url, o.signBody ?? b, o));
      const r = await fetch(PUB + url, { method: "POST", headers: { "content-type": o.type ?? "application/json", ...headers }, body: b });
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: r.status, text, json, headers, conn: r.headers.get("connection") };
    };
    const dask = (seq, extra = "") => call("run_script", { code: `window.__stubPaint.asks.push({ kind: 'paint', sceneId: 'sDraft', seq: ${seq}, floor: 'ground', src: '${DIR}/sDraft-ground-model-x.jpg', prompt: 'Repaint this.', aspect: '5:4', size: '1K', world: 'pf2-test', dir: '${DIR}', model: '${DM}' ${extra} }); return 1` });
    const bySeq = async s => (await call("run_script", { code: `return JSON.parse(JSON.stringify(window.__stubPaint.answers.find(x => x.seq === ${s}) ?? null))` })).data?.res ?? null;
    const pcalls = async () => (await (await fetch("http://127.0.0.1:30999/stub/paint/calls")).json()).length;
    const pstat = async () => (await call("foundry_status", {})).data?.paint;
    const ledgerLen = () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, "paint-ledger.json"), "utf8")).length; } catch { return 0; } };
    const st0 = await pstat(), calls0 = await pcalls(), ledger0 = ledgerLen();
    /* nobody polls: after the ask's own wait it is answered failed, in words, as away */
    await dask(701, ", draftWaitS: 2"); await waitFor(async () => !!(await bySeq(701)), 40);
    const r701 = await bySeq(701);
    check("draft: an ask nobody takes is answered failed after its wait, in plain words, with draft.away", /^The draft painter on the PC is away \(no answer in 2 s\)\.$/.test(r701?.failed ?? "") && r701.draft?.away === true && r701.draft.state === "away" && r701.model === DM, JSON.stringify(r701));
    /* an ask waits; the door refuses anything not signed by the helper's key, and nothing changes */
    await dask(700, ", look: 'Compare.', draft: { setting: 'indoor', walls: 'grey stone', floor: 'wood; rm -rf /', stairs: true, evil: 'x' }");
    await waitFor(async () => (await pstat())?.draft?.waiting === 1);
    const stQ = await pstat();
    check("draft: a draft ask is queued, never sent to Google, and foundry_status shows it waiting and the helper never seen",
      stQ?.draft?.on === true && stQ.draft.model === DM && stQ.draft.key === true && stQ.draft.waiting === 1 && stQ.draft.taken === 0 && stQ.draft.helper?.state === "never" && (await pcalls()) === calls0 && ledgerLen() === ledger0, JSON.stringify(stQ?.draft));
    const take = { state: "ready", round: "r7", take: true };
    const u = await dpost("/draft/next", take, { unsigned: true });
    const stale = await dpost("/draft/next", take, { time: Date.now() - 120e3 });
    const wrong = await dpost("/draft/next", take, { key: crypto.generateKeyPairSync("ed25519").privateKey });
    const tamper = await dpost("/draft/next", { ...take, round: "r8" }, { signBody: Buffer.from(JSON.stringify(take)) });
    const badHdr = await dpost("/draft/next", take, { headers: { "x-draft-time": "abc", "x-draft-nonce": "zz", "x-draft-sig": "!!" } });
    const noHash = await dpost("/draft/next", take, { headers: (({ "x-draft-hash": _, ...x }) => x)(dsign("/draft/next", Buffer.from(JSON.stringify(take)))) });
    const queried = await dpost("/draft/next?take=1", take);
    const stR = await pstat();
    check("draft: unsigned, stale, wrong-key, tampered (body not matching its hash), hashless and malformed requests are refused 401 \"no\"; a query string 400; nothing changes",
      [u, stale, wrong, tamper, badHdr, noHash].every(x => x.status === 401 && x.text === "no") && queried.status === 400 && [u, stale, wrong, tamper, badHdr, noHash, queried].every(x => x.conn === "close") && stR.draft.waiting === 1 && stR.draft.taken === 0 && stR.draft.helper.state === "never" && stR.draft.refused >= 7,
      JSON.stringify([u, stale, wrong, tamper, badHdr, noHash, queried].map(x => x.status)) + JSON.stringify(stR.draft));
    /* take:false reports waiting without taking; a replayed request is refused */
    const peek = await dpost("/draft/next", { state: "ready", round: "r7", take: false });
    const replay = await dpost("/draft/next", { state: "ready", round: "r7", take: false }, { headers: peek.headers });
    check("draft: take:false says how many wait and takes nothing; the same signed request sent again is refused", peek.status === 200 && peek.json?.waiting === 1 && peek.json.job === null && replay.status === 401 && (await pstat()).draft.waiting === 1, JSON.stringify([peek.json, replay.status]));
    const t1 = await dpost("/draft/next", take), t2 = await dpost("/draft/next", take), job = t1.json?.job;
    const photo = Buffer.from(await (await fetch(`http://127.0.0.1:30999/${DIR}/sDraft-ground-model-x.jpg`)).arrayBuffer());
    check("draft: take:true hands the job once, with the photograph's bytes, the cleaned facts (a hostile value and an extra key dropped), size, aspect and a safe name",
      t1.status === 200 && /^[0-9a-f]{32}$/.test(job?.id ?? "") && JSON.stringify(job.facts) === '{"setting":"indoor","walls":"grey stone","stairs":true}' && job.size === "1K" && job.aspect === "5:4" && job.name === "sDraft-ground-700" && job.deadlineS === 3
      && job.photo?.mime === "image/jpeg" && Buffer.from(job.photo.data, "base64").equals(photo) && t2.json?.job === null && t2.json.waiting === 0 && (await pstat()).draft.taken === 1,
      JSON.stringify({ job: job && { ...job, photo: job.photo?.mime }, t2: t2.json }));
    /* the answer: not a picture 415, an unknown job 404, a PNG saved at the paint target and handed in with cost 0 and no look */
    const PNG = png(40, 30), decl = (w, hh) => { const b = Buffer.from(PNG); b.writeUInt32BE(w, 16); b.writeUInt32BE(hh, 20); return b; };
    /* review 2: the picture's declared size is read from its header (PNG IHDR, JPEG SOF0/1/2): unreadable, a side over 8192 or over 40 MP is 415 */
    const wide = await dpost(`/draft/answer/${job?.id}`, decl(9000, 10), { type: "image/png" }), many = await dpost(`/draft/answer/${job?.id}`, decl(7000, 7000), { type: "image/png" });
    const junk = await dpost(`/draft/answer/${job?.id}`, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), crypto.randomBytes(200)]), { type: "image/png" });
    const refB = (await pstat()).draft.refused;
    const gz = await dpost(`/draft/answer/${job?.id}`, PNG, { type: "image/png", headers: { ...dsign(`/draft/answer/${job?.id}`, PNG), "content-encoding": "gzip" } });
    const refG = (await pstat()).draft.refused;
    check("draft: an answer whose declared size is over 8192 a side, over 40,000,000 pixels or unreadable is 415; a body the parser refuses (compressed) goes through the error handler, counted, connection closed",
      [wide, many, junk].every(x => x.status === 415 && x.conn === "close") && gz.status === 415 && gz.conn === "close" && refG - refB === 1, JSON.stringify([wide, many, junk, gz].map(x => [x.status, x.text, x.conn])) + ` counted ${refG - refB}`);
    const notPic = await dpost(`/draft/answer/${job?.id}`, Buffer.from("GIF89a not a picture"), { type: "application/octet-stream" });
    const unknown = await dpost(`/draft/answer/${crypto.randomBytes(16).toString("hex")}`, PNG, { type: "image/png" });
    const huge = await dpost(`/draft/answer/${job?.id}`, Buffer.concat([PNG, Buffer.alloc(1048576 + 10)]), { type: "image/png" });
    const hugeUnsigned = await dpost(`/draft/answer/${job?.id}`, Buffer.concat([PNG, Buffer.alloc(1048576 + 10)]), { type: "image/png", unsigned: true });
    const oldWay = await dpost(`/draft/answer?job=${job?.id}&round=r9`, PNG, { type: "image/png" });
    const good = await dpost(`/draft/answer/${job?.id}`, PNG, { type: "image/png" });
    await waitFor(async () => !!(await bySeq(700)));
    const r700 = await bySeq(700), saved = path.join(ROOT, "test", ".foundry", "Data", ...`${DIR}/sDraft-ground-paint-700.png`.split("/")), stA = await pstat();
    check("draft: an answer that isn't a picture is 415, one for an unknown job 404, one over draftMaxMB 413; unsigned, the same is 401 before any body is read; the job in a query 400",
      notPic.status === 415 && unknown.status === 404 && huge.status === 413 && hugeUnsigned.status === 401 && oldWay.status === 400 && [notPic, unknown, huge, hugeUnsigned, oldWay].every(x => x.conn === "close"), JSON.stringify([notPic, unknown, huge, hugeUnsigned, oldWay].map(x => [x.status, x.conn])));
    check("draft: a PNG answer is saved at the paint target and handed to the module: path, model local-klein, cost 0, costFrom draft, the round, no look though the ask carried one",
      good.status === 200 && good.json?.ok === true && r700?.path === `${DIR}/sDraft-ground-paint-700.png` && fs.existsSync(saved) && fs.readFileSync(saved).equals(PNG) && r700.model === DM && r700.cost === 0 && r700.costFrom === "draft" && r700.draft?.round === "r7" && !("look" in r700) && stA.draft.painted === 1 && stA.draft.taken === 0,
      JSON.stringify({ good: good.json, r700 }));
    check("draft: Google, the hourly guard and the spend are untouched by draft paintings", (await pcalls()) === calls0 && ledgerLen() === ledger0 && stA.paintsLastHour === st0.paintsLastHour && stA.spentToday === st0.spentToday && stA.spentInAll?.dollars === st0.spentInAll?.dollars && stA.spent === st0.spent,
      JSON.stringify({ before: [st0.paintsLastHour, st0.spentToday, st0.spent], after: [stA.paintsLastHour, stA.spentToday, stA.spent] }));
    const au = fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").trim().split("\n").map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(x => x.tool === "painter" && x.args?.draft === true);
    check("draft: draft answers are audited as the painter's, marked draft, without the picture", au.some(x => x.args.seq === 700 && x.ok && x.cost === 0) && au.some(x => x.args.seq === 701 && !x.ok) && !au.some(x => JSON.stringify(x).includes(PNG.toString("base64").slice(0, 40))), JSON.stringify(au.slice(-2)));
    const h = await (await fetch(PUB + "/health")).json();
    check("draft: /health says only whether the draft door is on (the helper's state is in foundry_status, behind sign-in)", h.draft === "on" && !JSON.stringify(h).includes(DKEY) && stA.draft.helper.state === "ready", JSON.stringify(h));
    /* the helper polls paused: an ask past its wait is answered with the helper's words */
    /* 0.18.0: the vote: the helper says it votes; a job carries the cleaned boxes; the answer's path says how it was made */
    { const V = "{ v: 1, w: 640, h: 512, s: 64, rooms: [[10, 10, 600, 500, 0]], pieces: [[20, 20, 60, 60]], keep: [], lights: [[30, 30]], path: 'C:/x' }";
      const votes = async (seq, vote, how) => { await dask(seq, `, draft: { setting: 'indoor', vote: ${vote} }`); await waitFor(async () => (await pstat())?.draft?.waiting === 1);
        const j = (await dpost("/draft/next", { ...take, vote: true })).json?.job, bad = await dpost(`/draft/answer/${j?.id}/elected`, PNG, { type: "image/png" }), a = await dpost(`/draft/answer/${j?.id}${how ? `/${how}` : ""}`, PNG, { type: "image/png" });
        await waitFor(async () => !!(await bySeq(seq))); return { j, bad: bad.status, a: a.status, d: (await bySeq(seq))?.draft }; };
      const v1 = await votes(720, V, "voted"), v2 = await votes(721, V, "slow"), v3 = await votes(722, V, null), v4 = await votes(723, "{ v: 1, w: 640, h: 512, s: 64, rooms: [[10, 10, 9999, 500, 0]], pieces: [] }", null), stV = await pstat();
      check("draft 0.18.0: a vote's boxes reach the helper cleaned (an extra key dropped, a box outside the picture drops the vote); the answer says votes 3, or unvoted and the word; an unknown word is 400 and the job stays; status says the helper votes",
        JSON.stringify(v1.j?.vote) === '{"v":1,"w":640,"h":512,"s":64,"rooms":[[10,10,600,500,0]],"pieces":[[20,20,60,60]],"keep":[],"lights":[[30,30]]}' && !("vote" in v1.j.facts) && v1.bad === 400 && v1.a === 200 && v1.d?.votes === 3 && v1.d.round === "r7" && !v1.d.unvoted
        && v2.d?.unvoted === "slow" && !v2.d.votes && v3.d?.unvoted === "failed" && !("vote" in v4.j) && v4.d?.unvoted === "failed" && stV.draft.helper.votes === true, JSON.stringify({ v1: { ...v1, j: v1.j?.vote }, v2: v2.d, v3: v3.d, v4: v4.d, h: stV.draft.helper }));
      const ok = { v: 1, w: 64, h: 64, s: 64, rooms: [[0, 0, 64, 64, 0]], pieces: [] }, bads = [null, [], { ...ok, v: 2 }, { ...ok, s: 32 }, { ...ok, w: 9000 }, { ...ok, w: 8000, h: 8000 }, { ...ok, rooms: [] }, { ...ok, rooms: [[0, 0, 64, 64]] }, { ...ok, rooms: [[0, 0, 64.5, 64, 0]] }, { ...ok, rooms: [["0", 0, 64, 64, 0]] }, { ...ok, rooms: [[9, 0, 9, 64, 0]] },
        { ...ok, pieces: Array(601).fill([0, 0, 9, 9]) }, { ...ok, pieces: "x" }, { ...ok, lights: [[65, 0]] }, { ...ok, keep: [[-1, 0, 9, 9]] }];
      check("draft 0.18.0: draftVote takes whole numbers inside the picture and nothing else", !!draftVote({ vote: ok }) && bads.every(b => draftVote({ vote: b }) === null) && draftVote({}) === null && draftVote(null) === null, JSON.stringify(bads.map(b => !!draftVote({ vote: b })))); }
    await dpost("/draft/next", { state: "paused", round: "r7", why: "the owner is playing\u0007", take: true });
    await dask(702, ", draftWaitS: 2"); await waitFor(async () => !!(await bySeq(702)), 40);
    const r702 = await bySeq(702);
    check("draft: with the helper paused, an ask not taken in time says the PC is paused, with its words", /^The draft painter on the PC is paused \(the owner is playing\) \(no answer in 2 s\)\.$/.test(r702?.failed ?? "") && r702.draft?.away === true && r702.draft.state === "paused", JSON.stringify(r702));
    /* the helper gives a taken job up */
    await dask(703); await waitFor(async () => (await pstat())?.draft?.waiting === 1);
    const j3 = (await dpost("/draft/next", take)).json?.job;
    const f3 = await dpost("/draft/fail", { job: j3?.id, why: "paused for the PC's owner", state: "paused" });
    await waitFor(async () => !!(await bySeq(703)));
    const r703 = await bySeq(703), f3b = await dpost("/draft/fail", { job: j3?.id, why: "again" });
    check("draft: /draft/fail answers the ask failed with the helper's words; the job can't be failed twice", f3.status === 200 && r703?.failed === "The draft painter on the PC stopped: paused for the PC's owner" && r703.draft?.away === true && r703.draft.state === "paused" && f3b.status === 404, JSON.stringify({ r703, f3b: f3b.status }));
    /* a taken job never answered: given up after draftJobS (3 s in the tests) */
    await dask(704); await waitFor(async () => (await pstat())?.draft?.waiting === 1);
    const j4 = (await dpost("/draft/next", take)).json?.job; await waitFor(async () => !!(await bySeq(704)), 40);
    const r704 = await bySeq(704), late = await dpost(`/draft/answer/${j4?.id}`, PNG, { type: "image/png" });
    check("draft: a taken job never answered is answered failed after draftJobS, and a late painting is refused", !!j4 && /took too long \(no painting in 3 s\)/.test(r704?.failed ?? "") && r704.draft?.away === true && late.status === 404, JSON.stringify({ r704, late: late.status }));
    /* a paid ask behind a waiting draft is still served (painted, or refused by the daily ceiling the painter's tests used up: either way not held) */
    await dask(705, ", draftWaitS: 6"); await waitFor(async () => (await pstat())?.draft?.waiting === 1);
    await call("run_script", { code: `window.__stubPaint.asks.push({ kind: 'paint', sceneId: 'sDraft', seq: 706, floor: 'ground', src: '${DIR}/sDraft-ground-model-x.jpg', prompt: 'Repaint this.', aspect: '5:4', size: '1K', world: 'pf2-test', dir: '${DIR}', grant: { id: 'g3', extra: 40 } }); return 1` });
    await waitFor(async () => !!(await bySeq(706)), 40);
    const r706 = await bySeq(706), r705early = await bySeq(705), stP = await pstat();
    check("draft: a paid ask queued while a draft waits is still served (the draft doesn't hold the painter)", !!(r706?.path || r706?.limit === "day") && r706.model !== DM && r705early === null && stP.draft.waiting === 1, JSON.stringify({ r706, r705early, w: stP.draft.waiting }));
    await waitFor(async () => !!(await bySeq(705)), 40);
    /* review 2: an ask marked as a draft (a `draft` object, or the draft model) never reaches the paid path: a paid model with a draft object
       fails in words, and a look at a draft is refused; Google and the ledger untouched */
    const c2 = await pcalls(), l2 = ledgerLen(), lk = `floor: 'ground', src: '${DIR}/sDraft-ground-model-x.jpg', painted: '${DIR}/sDraft-ground-paint-700.png', prompt: 'Look.', world: 'pf2-test', dir: '${DIR}'`;
    await call("run_script", { code: `window.__stubPaint.asks.push({ kind: 'paint', sceneId: 'sDraft', seq: 707, floor: 'ground', src: '${DIR}/sDraft-ground-model-x.jpg', prompt: 'Repaint this.', aspect: '5:4', size: '1K', world: 'pf2-test', dir: '${DIR}', model: 'paid-model-x', draft: { setting: 'indoor' } },
      { kind: 'look', sceneId: 'sDraft', seq: 708, ${lk}, model: '${DM}' }, { kind: 'look', sceneId: 'sDraft', seq: 709, ${lk}, draft: {} }); return 1` });
    await waitFor(async () => !!(await bySeq(709)) && !!(await bySeq(707)), 40);
    const r707 = await bySeq(707), r708 = await bySeq(708), r709 = await bySeq(709);
    check("draft: a draft-marked ask naming a paid model fails in words, and a look marked as a draft is refused; neither reaches the Google stand-in or the counters",
      r707?.failed === "This draft ask names the model paid-model-x; the bridge's draft model is local-klein." && [r708, r709].every(r => /a draft is never looked at by the paid model/.test(r?.failed ?? "")) && (await pcalls()) === c2 && ledgerLen() === l2,
      JSON.stringify({ r707, r708, r709 }));
    /* the helpers, and a painter with the door on but no key, or off */
    const { publicKey: pk2 } = crypto.generateKeyPairSync("ed25519"), pem = pk2.export({ format: "pem", type: "spki" }), der = pk2.export({ format: "der", type: "spki" });
    const vcfg = { draftHelperKey: DKEY }, now = Date.now(), seen = new Map(), body = Buffer.from('{"a":1}');
    const vreq = (hd, p = "/next") => ({ method: "POST", baseUrl: "/draft", path: p, headers: hd });
    const h1 = dsign("/draft/next", body, { time: now });
    check("draft: verifyDraft (headers only: the path, time, nonce and x-draft-hash signed), helperKey, draftFacts and draftWait", verifyDraft(vcfg, vreq(h1), seen, now) === null && /used before/.test(verifyDraft(vcfg, vreq(h1), seen, now)) && /no helper key/.test(verifyDraft({}, vreq(h1), new Map(), now))
      && /signature/.test(verifyDraft(vcfg, vreq(h1, "/fail"), new Map(), now)) && /signature/.test(verifyDraft(vcfg, vreq({ ...h1, "x-draft-hash": bodyHash(Buffer.from('{"a":2}')) }), new Map(), now)) && /60 s/.test(verifyDraft(vcfg, vreq(h1), new Map(), now + 61e3))
      && /headers/.test(verifyDraft(vcfg, vreq({ ...h1, "x-draft-nonce": "abc" }), new Map(), now)) && /headers/.test(verifyDraft(vcfg, vreq({ ...h1, "x-draft-sig": [h1["x-draft-sig"]] }), new Map(), now))
      && /headers/.test(verifyDraft(vcfg, vreq({ ...h1, "x-draft-hash": h1["x-draft-hash"].toUpperCase() }), new Map(), now)) && /address/.test(verifyDraft(vcfg, vreq(h1, "/next?x=1"), new Map(), now))
      && bodyHash(undefined) === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" && bodyHash(body) === h1["x-draft-hash"]
      && helperKey(pem)?.asymmetricKeyType === "ed25519" && helperKey(der.toString("base64"))?.asymmetricKeyType === "ed25519" && helperKey(der.subarray(12).toString("base64"))?.asymmetricKeyType === "ed25519" && helperKey("not a key") === null && helperKey("") === null
      && helperKey(crypto.generateKeyPairSync("x25519").publicKey.export({ format: "der", type: "spki" }).toString("base64")) === null
      && JSON.stringify(draftFacts({ setting: "Outdoor", walls: "x".repeat(41), floor: "a<b", stairs: "yes", other: 1 })) === '{"setting":"Outdoor"}' && JSON.stringify(draftFacts(["x"])) === "{}" && JSON.stringify(draftFacts(null)) === "{}"
      && draftWait({ draftWaitS: 420 }, { draftWaitS: 2 }) === 2 && draftWait({ draftWaitS: 420 }, { draftWaitS: 0 }) === 420 && draftWait({ draftWaitS: 420 }, { draftWaitS: "5" }) === 420 && draftWait({ draftWaitS: 420 }, { draftWaitS: 4000 }) === 420
      && isDraft({ draftModel: DM }, { model: DM }) && isDraft({ draftModel: DM }, { model: DM, kind: "look" }) && isDraft({ draftModel: DM }, { model: "paid", draft: {} }) && isDraft({ draftModel: "" }, { draft: { setting: "indoor" } })
      && !isDraft({ draftModel: DM }, { model: "paid", draft: null }) && !isDraft({ draftModel: DM }, { model: "paid", draft: "yes" }) && !isDraft({ draftModel: "" }, { model: "" })
      && /too many requests at once/.test(verifyDraft(vcfg, vreq(dsign("/draft/next", body, { time: now })), new Map(Array.from({ length: 10000 }, (_, i) => [`n${i}`, now])), now)));
    { const JPG = Buffer.from("ffd8" + "ffe000104a46494600010100000100010000" + "ffc0001108" + "03e8" + "05dc" + "03012200021101031101" + "00".repeat(40) + "ffd9", "hex"), J2 = Buffer.from(JPG.toString("hex").replace("ffc00011", "ffc20011"), "hex");
      check("draft: pictureSize reads PNG's IHDR and a JPEG's SOF0/SOF2 (after other markers); pictureTooBig refuses unreadable, a side over 8192 or over 40,000,000 pixels",
        JSON.stringify(pictureSize(png(5, 7))) === '{"w":5,"h":7,"ext":"png"}' && JSON.stringify(pictureSize(JPG)) === '{"w":1500,"h":1000,"ext":"jpg"}' && pictureSize(J2)?.w === 1500 && pictureSize(Buffer.from("ffd8ffe0", "hex")) === null && pictureSize(Buffer.from("ffd8ffd9", "hex")) === null
        && pictureTooBig(png(5, 7)) === null && pictureTooBig(JPG) === null && /8192/.test(pictureTooBig(decl(9000, 10))) && /40,000,000/.test(pictureTooBig(decl(7000, 7000))) && /can't be read/.test(pictureTooBig(Buffer.from("GIF89a"))) && /can't be read/.test(pictureTooBig(decl(0, 10)))); }
    { const got = [], tmp = path.join(dataDir, "draft-unit"); fs.mkdirSync(tmp, { recursive: true });
      const fake = { state: "ready", eval: async (fn, a) => { got.push(a?.result ?? null); return { state: "failed" }; } };
      const base = { dataDir: tmp, draftModel: DM, foundryUrl: "http://127.0.0.1:30999", foundryDataPath: path.join(ROOT, "test", ".foundry", "Data"), paintKeyFile: "test/.secrets/none.txt" };
      const dq = { kind: "paint", sceneId: "sUnit", seq: 1, floor: "ground", src: `${DIR}/sUnit-ground-model-x.jpg`, world: "pf2-test", dir: DIR, model: DM };
      await new Painter({ ...base, draftPainter: true, draftHelperKey: "" }, fake, () => {}, () => {}).draftAsk(dq);
      await new Painter({ ...base, draftPainter: false, draftHelperKey: DKEY }, fake, () => {}, () => {}).draftAsk({ ...dq, seq: 2 });
      await new Painter({ ...base, draftPainter: true, draftHelperKey: "bm90IGEga2V5" }, fake, () => {}, () => {}).draftAsk({ ...dq, seq: 3 });
      await new Painter({ ...base, draftModel: "", draftPainter: true, draftHelperKey: DKEY }, fake, () => {}, () => {}).draftAsk({ ...dq, seq: 4, model: undefined, draft: {} });
      await new Painter({ ...base, draftPainter: true, draftHelperKey: DKEY }, fake, () => {}, () => {}).draftAsk({ ...dq, seq: 5, model: undefined, draft: {} });
      check("draft: with the door on but no helper key (or a bad one), the door off, no draft model, or a draft ask naming no model, a draft ask fails in words", /no helper key in the bridge's config \(draftHelperKey\)/.test(got[0]?.failed ?? "") && /The draft painter is off in the bridge's config \(draftPainter\)\./.test(got[1]?.failed ?? "") && /isn't an Ed25519 public key/.test(got[2]?.failed ?? "")
        && /no draft model \(draftModel is empty/.test(got[3]?.failed ?? "") && got[4]?.failed === "This draft ask names no model; the bridge's draft model is local-klein." && got.slice(0, 3).every(g => g?.model === DM), JSON.stringify(got));
      /* review 2: `taking` while the photograph is fetched (takenAt only after), deadlineS on the job, and a job put back by a closed connection */
      const pt = new Painter({ ...base, draftPainter: true, draftHelperKey: DKEY, draftJobS: 420 }, fake, () => {}, () => {});
      pt.drafts.push({ id: "a".repeat(32), ask: { ...dq, seq: 9 }, at: Date.now(), wait: 60, takenAt: null, taking: false, round: null, answering: false });
      const pr = pt.draftTake(), mid = { ...pt.drafts[0] }, second = await pt.draftTake(), w0 = pt.draftWaiting(), got1 = await pr, after1 = { ...pt.drafts[0] }, untook = pt.draftUntake(got1?.id);
      check("draft: a job is marked taking while its photograph is fetched (not waiting, not handed out twice, takenAt unset); takenAt set after; deadlineS 420 by default config; draftUntake puts it back",
        mid.taking === true && mid.takenAt === null && second === null && w0 === 0 && got1?.deadlineS === 420 && after1.takenAt > 0 && after1.taking === false && untook && pt.drafts[0].takenAt === null && pt.draftWaiting() === 1, JSON.stringify({ mid: { taking: mid.taking, takenAt: mid.takenAt }, second, w0, d: got1?.deadlineS, untook }));
      /* review 2 (B9): with Foundry away a job past its wait is still closed (its answer kept to hand in), and a saved painting whose HEAD check
         gets no answer at all stays painted; a 4xx from Foundry still fails it */
      const t9 = path.join(dataDir, "draft-b9"); fs.rmSync(t9, { recursive: true, force: true }); fs.mkdirSync(t9, { recursive: true });
      const away = { state: "down", eval: async () => { throw new Error("Foundry isn't connected (down)."); } };
      const pa = new Painter({ ...base, dataDir: t9, foundryDataPath: t9, foundryUrl: "http://127.0.0.1:9", draftPainter: true, draftHelperKey: DKEY }, away, () => {}, () => {});
      pa.drafts.push({ id: "b".repeat(32), ask: { ...dq, seq: 10 }, at: Date.now() - 10e3, wait: 1, takenAt: null, taking: false, round: null, answering: false });
      await pa.tick(); for (let i = 0; i < 40 && pa.drafts.length; i++) await new Promise(r => setTimeout(r, 50));
      const jb = { id: "c".repeat(32), ask: { ...dq, seq: 11 }, at: Date.now(), wait: 60, takenAt: Date.now(), taking: false, round: "t1", answering: false }; pa.drafts.push(jb);
      await pa.draftAnswer(jb, png(4, 4), "png");
      const got4 = []; const p4 = new Painter({ ...base, dataDir: t9, foundryDataPath: t9, draftPainter: true, draftHelperKey: DKEY }, { state: "ready", eval: async (fn, a) => { got4.push(a?.result ?? null); return { state: "failed" }; } }, () => {}, () => {});
      const jc = { id: "d".repeat(32), ask: { ...dq, seq: 12, world: "other-world", dir: "worlds/other-world/angel-map-generator" }, at: Date.now(), wait: 60, takenAt: Date.now(), taking: false, round: null, answering: false }; p4.drafts.push(jc);
      await p4.draftAnswer(jc, png(4, 4), "png");
      const ow10 = pa.owed.get("sUnit|10"), ow11 = pa.owed.get("sUnit|11");
      check("draft: with Foundry away a job past its wait is closed and its answer kept; a painting saved while Foundry doesn't answer the HEAD check stays painted (kept to hand in); a 4xx still fails it",
        pa.drafts.length === 0 && /is away/.test(ow10?.failed ?? "") && ow11?.path === `${DIR}/sUnit-ground-paint-11.png` && !ow11.failed && fs.existsSync(path.join(t9, ...ow11.path.split("/"))) && pa.draftPainted === 1
        && /Foundry answered 404/.test(got4[0]?.failed ?? ""), JSON.stringify({ ow10, ow11, got4 }));
      /* 0.16.1 (review finding M1): the wait counts only while the PC is not painting drafts. Times are set in the past instead of slept. */
      const tw = path.join(dataDir, "draft-wait"); fs.rmSync(tw, { recursive: true, force: true }); fs.mkdirSync(tw, { recursive: true });
      const mk = (over = {}) => { const ans = [], pw = new Painter({ ...base, dataDir: tw, foundryDataPath: tw, foundryUrl: "http://127.0.0.1:9", draftPainter: true, draftHelperKey: DKEY, ...over },
        { state: "ready", eval: async (fn, a) => { if (a?.result) ans.push({ seq: a.seq, ...a.result }); return { state: "failed" }; } }, () => {}, () => {});
        pw.fetchPhoto = async () => ({ mime: "image/jpeg", data: Buffer.from("x") }); pw.ans = ans; return pw; };
      const job = (seq, ago, wait) => ({ id: String(seq).padStart(32, "0"), ask: { ...dq, seq }, at: Date.now() - ago, from: Date.now() - ago, wait, takenAt: null, taking: false, round: null, answering: false });
      const res = (pw, seq) => pw.ans.find(x => x.seq === seq) ?? null;
      /* (1) two asks wait; the first is taken and painted after longer than the wait: the second isn't failed meanwhile and is handed out next */
      const w1 = mk(); w1.drafts.push(job(21, 1000, 5), job(22, 1000, 5));
      const k1 = await w1.draftTake(); w1.drafts[0].takenAt = Date.now() - 10e3;   /* painting for 10 s, twice the wait */
      await w1.draftSweep(); const kept1 = w1.drafts.length === 2 && w1.ans.length === 0;
      const ok1 = await w1.draftAnswer(w1.drafts[0], png(4, 4), "png"); const k2 = await w1.draftTake();
      check("draft 0.16.1: while the PC paints a draft, a waiting ask past its wait isn't failed, and it is handed out after the painting",
        k1?.id === "0".repeat(30) + "21" && kept1 && ok1 && k2?.id === "0".repeat(30) + "22" && w1.draftPainted === 1, JSON.stringify({ k1: k1?.id, kept1, ok1, k2: k2?.id, ans: w1.ans }));
      /* (2) after a painting the waiting ask's wait starts again: not failed at once although it is older than its wait; failed once a full wait passes */
      const w2 = mk(); w2.drafts.push(job(23, 20e3, 5), job(24, 20e3, 5));
      await w2.draftTake(); await w2.draftAnswer(w2.drafts[0], png(4, 4), "png"); await w2.draftSweep();
      const kept2 = w2.drafts.length === 1 && w2.drafts[0].ask.seq === 24 && !res(w2, 24) && w2.drafts[0].at < w2.drafts[0].from;
      w2.drafts[0].from = Date.now() - 6e3; await w2.draftSweep(); const r24 = res(w2, 24);
      check("draft 0.16.1: a painting handed in restarts the wait of every ask still waiting (from, not at); a full wait later with nothing painted it fails, saying so",
        kept2 && /^The draft painter on the PC is away \(nothing painted in the last 5 s\)\.$/.test(r24?.failed ?? "") && r24.draft?.away === true && r24.seconds >= 20, JSON.stringify({ kept2, r24 }));
      /* (3) a helper takes a job and never answers: that job fails after draftJobS, the other within its wait after that (no restart on a take or a timeout) */
      const w3 = mk({ draftJobS: 3 }); w3.drafts.push(job(25, 2e3, 5), job(26, 2e3, 5));
      await w3.draftTake(); w3.drafts[0].takenAt = Date.now() - 2e3; await w3.draftSweep(); const held3 = w3.drafts.length === 2;
      w3.drafts[0].takenAt = Date.now() - 4e3; await w3.draftSweep(); const r25 = res(w3, 25), mid3 = w3.drafts.length === 1 && !res(w3, 26);
      w3.drafts[0].from -= 4e3; w3.drafts[0].at -= 4e3; await w3.draftSweep(); const r26 = res(w3, 26);
      /* and a helper that fails a job restarts nothing either */
      const w3b = mk(); w3b.drafts.push(job(27, 6e3, 5), job(28, 6e3, 5)); const k3b = await w3b.draftTake(); await w3b.draftGaveUp(w3b.drafts[0], "out of memory"); await w3b.draftSweep();
      check("draft 0.16.1: a job taken and never answered fails after draftJobS and holds the others only until then; the other fails within its wait after; a /draft/fail restarts no clock",
        held3 && /took too long \(no painting in 3 s\)/.test(r25?.failed ?? "") && mid3 && /^The draft painter on the PC is away \(no answer in 5 s\)\.$/.test(r26?.failed ?? "")
        && !!k3b && /stopped: out of memory/.test(res(w3b, 27)?.failed ?? "") && /no answer in 5 s/.test(res(w3b, 28)?.failed ?? "") && w3b.drafts.length === 0,
        JSON.stringify({ held3, r25, mid3, r26, r27: res(w3b, 27), r28: res(w3b, 28) }));
      /* 0.18.1, 0.18.2: the helper doesn't poll while it paints: a job in its hands counts as being seen, and so does its answer or its giving up */
      const w5 = mk(), old5 = () => { w5.helper.at = Date.now() - 60e3; }; w5.drafts.push(job(31, 1000, 5), job(32, 1000, 5)); w5.draftSeen("ready", 7, "", true);
      await w5.draftTake(); old5(); const during5 = w5.helperState(); await w5.draftAnswer(w5.drafts[0], png(4, 4), "png"); const after5 = w5.helperState();
      await w5.draftTake(); old5(); await w5.draftGaveUp(w5.drafts[0], "paused"); const gave5 = w5.helperState(); old5(); const gone5 = w5.helperState();
      check("draft 0.18.2: a helper that hasn't polled for a minute is still ready while it holds a job and just after its answer or its giving up; with no job and no word for a minute it is away",
        during5 === "ready" && after5 === "ready" && gave5 === "ready" && gone5 === "away", JSON.stringify({ during5, after5, gave5, gone5 }));
      /* (4) as before: one ask, no helper, fails after its wait and not before */
      const w4 = mk(); w4.drafts.push(job(29, 3e3, 5)); await w4.draftSweep(); const kept4 = w4.drafts.length === 1; w4.drafts[0].from -= 3e3; w4.drafts[0].at -= 3e3; await w4.draftSweep();
      check("draft 0.16.1: one ask and no helper still fails after its wait, not before", kept4 && /^The draft painter on the PC is away \(no answer in 5 s\)\.$/.test(res(w4, 29)?.failed ?? ""), JSON.stringify(w4.ans)); }
    /* review 2 (B1, B3): on a door of its own with a stand-in painter: a raw address that isn't /draft/[\w/-]{0,200} (a malformed percent-escape)
       is 400 before route matching, counted and logged only through the throttle; a job whose connection closes before its answer is written goes back */
    { const lines = [], untaken = [], fp = { draftRefused: 0, draftSeen() {}, draftWaiting: () => 1, draftTaken: () => null, draftUntake(id) { untaken.push(id); },
        draftTake: async () => { await new Promise(r => setTimeout(r, 400)); return { id: "e".repeat(32), deadlineS: 420 }; } };
      const app2 = express(); draftRoutes(app2, { draftHelperKey: DKEY, draftMaxMB: 1 }, fp, (tag, l) => lines.push(l));
      const srv = await new Promise(r => { const x = app2.listen(0, "127.0.0.1", () => r(x)); });
      const raw = (p, body = "", headers = {}) => new Promise(r => { const q = http.request({ host: "127.0.0.1", port: srv.address().port, path: p, method: "POST", headers: { "content-type": "application/json", ...headers } }, res => { let t = ""; res.on("data", d => { t += d; }); res.on("end", () => r({ status: res.statusCode, text: t, conn: res.headers.connection })); }); q.on("error", e => r({ status: 0, text: e.message })); q.end(body); });
      const bad = []; for (const p of ["/draft/answer/%ZZ", "/draft/next%2F..", "/draft/next;x", "/draft/" + "a".repeat(201)]) bad.push(await raw(p));
      const tb = Buffer.from(JSON.stringify({ state: "ready", round: null, take: true }));
      await new Promise(r => { const q = http.request({ host: "127.0.0.1", port: srv.address().port, path: "/draft/next", method: "POST", headers: { "content-type": "application/json", ...dsign("/draft/next", tb) } }); q.on("error", () => r()); q.end(tb); setTimeout(() => { q.destroy(); r(); }, 100); });
      await new Promise(r => setTimeout(r, 700)); srv.close();
      check("draft: a raw address outside /draft/[\\w/-]{0,200} (a malformed percent-escape, ;, too long) is refused 400 before route matching, counted, connection closed, one throttled log line; a take whose connection closed is put back",
        bad.every(x => x.status === 400 && x.text === "bad request" && x.conn === "close") && fp.draftRefused === 4 && lines.length === 1 && untaken[0] === "e".repeat(32), JSON.stringify({ bad, n: fp.draftRefused, lines, untaken })); }
    /* after review: no lockout (a stranger could shut the door on the real helper); refusals are counted and the log is throttled */
    const logLines = () => (out.match(/refused a request to \/draft/g) ?? []).length, lines0 = logLines(), ref0 = (await pstat()).draft.refused;
    const sts = []; for (let i = 0; i < 40; i++) sts.push((await dpost("/draft/next", take, { unsigned: true })).status);
    const after = await dpost("/draft/next", { state: "ready", round: null, take: false }), stL = await pstat();
    check("draft: 40 bad requests in a row don't stop a correctly signed one; all are counted, and the log gets at most a line per 10 s", sts.every(x => x === 401) && after.status === 200 && stL.draft.refused - ref0 === 40 && logLines() - lines0 <= 2,
      `${[...new Set(sts)]} then ${after.status}, counted ${stL.draft.refused - ref0}, ${logLines() - lines0} log lines`);
    { const lines = [], note = refusalLog((tag, l) => lines.push(l), 10e3);
      [0, 1e3, 2e3, 9e3].forEach(t => note("refused a request to /draft/next: x", t)); note("refused a request to /draft/next: y", 10e3); note("refused a request to /draft/next: z", 25e3);
      check("draft: the refusal log's throttle says how many were refused since its last line", lines.length === 3 && lines[0] === "refused a request to /draft/next: x" && lines[1] === "refused a request to /draft/next: y (and 3 more refused since the last line)" && lines[2] === "refused a request to /draft/next: z", JSON.stringify(lines)); }
    check("draft: the helper's key and signatures are in no log", !out.includes(h1["x-draft-sig"]) && !fs.readFileSync(path.join(dataDir, "bridge.log"), "utf8").includes(t1.headers["x-draft-sig"]));
    await call("run_script", { code: "window.__stubPaint.asks = []; return 1" });
  }
  /* ---- the draft helper (0.16.0): the PC's side, run as a child process against this bridge (test/draft-helper.mjs) ---- */
  await helperTests({ check, call, PUB, DPRIV, DKEY, ROOT, dataDir });

  /* ---- the admin tools (0.5.0): module_swap and world_switch ---- */
  check("admin: the zip reader reads stored and deflated zips and refuses unsafe names", (() => {
    const a = readZip(makeZip([{ name: "x/module.json", data: "{}" }, { name: "x/a/b.txt", data: "hello".repeat(50) }])), b = readZip(makeZip([{ name: "module.json", data: "{}" }], false));
    let unsafe = false; try { readZip(makeZip([{ name: "../evil.txt", data: "x" }])); } catch (e) { unsafe = /unsafe/.test(e.message); }
    let bad = false; const z = makeZip([{ name: "module.json", data: "{}" }], false); z[z.indexOf("{}")] = 0x5b; try { readZip(z); } catch (e) { bad = /damaged/.test(e.message); }
    return a.length === 2 && a[1].data.toString() === "hello".repeat(50) && moduleRoot(a) === "x/" && moduleRoot(b) === "" && unsafe && bad;
  })());
  check("admin: sources are judged on the address fetch will use", allowedSource("https://raw.githubusercontent.com/me/mod/main/module.json", ["https://raw.githubusercontent.com/me/"])
    && !allowedSource("https://raw.githubusercontent.com/me/../evil/x/module.json", ["https://raw.githubusercontent.com/me/"]) && !allowedSource("https://raw.githubusercontent.com/me/%2e%2e/evil/module.json", ["https://raw.githubusercontent.com/me/"])
    && !allowedSource("https://raw.githubusercontent.com/meevil/x.zip", ["https://raw.githubusercontent.com/me"]) && allowedSource("https://raw.githubusercontent.com/me/x.zip", ["https://raw.githubusercontent.com/me"]) && !allowedSource("file:///etc/passwd", ["file:///"]) && !allowedSource("nonsense", ["https://a/"]));
  check("admin: the password only goes to this machine", loopback("http://localhost:30000") && loopback("http://127.0.0.1:30000") && loopback("http://[::1]:30000") && !loopback("https://foundry.example.com") && !loopback("http://192.168.1.5:30000"));
  { const f = path.join(ROOT, "test", ".data", "pw-test.txt"), rd = b => { fs.writeFileSync(f, b); try { return readAdminPassword({ adminPasswordFile: f }); } catch (e) { return "ERR " + e.message; } };
    const be = Buffer.from("péw\r\n", "utf16le"); be.swap16();
    check("admin: the password file is read as Windows saves it", rd(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from("péw\r\n")])) === "péw" && rd(Buffer.concat([Buffer.from([0xFE, 0xFF]), be])) === "péw" && rd(Buffer.from("p w ")) === "p w "
      && /save it again as UTF-8/.test(rd(Buffer.from([0x70, 0xE9, 0x77]))) && /empty/.test(rd(Buffer.from("\r\n")))); }
  { const RAW = "https://raw.githubusercontent.com/someone/mod-a/main/module.json";
    check("admin: a module's release must come from its own repo's main branch or a release (0.12.0)",
      sameHome("https://raw.githubusercontent.com/someone/mod-a/main/dist/mod-a.zip", RAW) && sameHome("https://raw.githubusercontent.com/someone/mod-a/refs/heads/main/x.zip", RAW)
      && sameHome("https://github.com/someone/mod-a/releases/download/v1/mod-a.zip", RAW) && sameHome("https://raw.githubusercontent.com/SomeOne/Mod-A/main/x.zip", RAW)
      && !sameHome("https://raw.githubusercontent.com/someone/mod-b/main/x.zip", RAW) && !sameHome("https://raw.githubusercontent.com/someone/mod-a/other-branch/x.zip", RAW)
      && !sameHome("https://raw.githubusercontent.com/someone/mod-a/main/../../mod-b/main/x.zip", RAW) && !sameHome("http://raw.githubusercontent.com/someone/mod-a/main/x.zip", RAW)
      && !sameHome("https://example.com/someone/mod-a/main/x.zip", RAW) && sameHome("http://127.0.0.1/x.zip", "http://127.0.0.1/y.json"));
    check("bridge_update installs packages without their scripts, whatever the npm line (0.12.0)", noScripts("npm install --omit=dev") === "npm install --omit=dev --ignore-scripts" && noScripts("npm ci --ignore-scripts") === "npm ci --ignore-scripts"
      && noScripts('"C:\\Program Files\\nodejs\\npm.cmd" install') === '"C:\\Program Files\\nodejs\\npm.cmd" install --ignore-scripts' && noScripts('"/usr/bin/node" -e "x"') === '"/usr/bin/node" -e "x"'); }
  check("admin: zip names Windows would change or treat specially are refused (0.12.0)", windowsSafe("scripts/main.mjs") && windowsSafe("lang/en-GB.json") && windowsSafe("a b/c.d.txt")
    && !windowsSafe("x.js:hidden") && !windowsSafe("data./x") && !windowsSafe("x ") && !windowsSafe("CON") && !windowsSafe("dir/nul.txt") && !windowsSafe("CONFIG~1.JSO") && !windowsSafe("a|b") && !windowsSafe("a\u0001b"));
  { const logged = [], w = new ApiWorker({ anthropicApiKey: "sk-ant-x\nsecond-line-value", notionApiKey: "secret_ok_value_123" }, {}, (a, m) => logged.push(m), () => {});
    check("a key with a line break is not used, and its value is never logged (0.12.0)", w.key === null && w.notion === "secret_ok_value_123" && logged.length === 1 && /anthropicApiKey/.test(logged[0]) && !logged.join(" ").includes("second-line"), logged.join(" | ")); }
  /* newer models (0.17.0): the worker's own watch, with the page function run here against a small pretend world */
  { const dir = path.join(dataDir, "newer"), made = [], logged = [];
    const M = (id, line, at, lifecycle = "active") => ({ id, display_name: id.toUpperCase(), line, created_at: at, lifecycle });
    const list = [M("claude-opus-9", "opus", "2028-02-01T00:00:00Z"), M("claude-opus-8", "opus", "2028-01-01T00:00:00Z"), M("claude-sonnet-9", "sonnet", "2028-03-01T00:00:00Z", "deprecated"),
      M("claude-opus-5-6", "opus", "2026-12-20T00:00:00Z"), M("claude-sonnet-5-6", "sonnet", "2026-12-20T00:00:00Z"), M("claude-fable-5-2", "fable", "2026-11-01T00:00:00Z")];
    const users = [{ id: "u1", name: "Gamemaster", isGM: true }, { id: "u2", name: "Angel Bridge", isGM: true }, { id: "u3", name: "Test Player", isGM: false }, { id: "u4", name: "Angel", isGM: true }];
    const combats = [], page = vm.createContext({ Date, game: { world: { id: "someone-elses" }, users, user: users[1], combats, messages: made }, ChatMessage: { create: async d => { made.push(d); if (slow) throw new Error("timed out"); return d; } } }); let slow = false; const { game } = page;
    const cfgW = { anthropicApiKey: KEY, dataDir: dir, foundryUser: "Angel Bridge", uiAccounts: { gm: "Angel", player: "Test Player" }, uiWorlds: ["pf2-test"] };
    const make = () => { const w = new ApiWorker(cfgW, { state: "ready", eval: (fn, a) => vm.runInContext(`(${fn})`, page)(a) }, (a, m) => logged.push(m), () => {}); w.models.fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: list }) }); return w; };
    const w = make(), m = w.models;
    await m.tick(1);
    check("newer models: not told in a world that isn't the test world", made.length === 0 && logged.some(l => /test world/.test(l)), JSON.stringify(made));
    game.world.id = "pf2-test"; w.running = true; await m.tick(1 + m.retryMs);
    check("newer models: not during a fight", made.length === 0);
    w.running = false; combats.push({ started: true, _stats: { modifiedTime: Date.now() } }); await m.tick(2 + m.retryMs);
    check("newer models: not during a fight the worker isn't thinking for, and foundry_status says why", made.length === 0 && /fight to end/.test(w.status().models.error), JSON.stringify(w.status().models));
    combats[0]._stats.modifiedTime -= 3 * 3600000; await m.tick(2 + 2 * m.retryMs); await m.tick(2 + 2 * m.retryMs + m.everyMs);
    check("newer models: the newest active one is whispered once, to the GM only, and nothing is switched", made.length === 1 && JSON.stringify(made[0].whisper) === '["u1"]' && /CLAUDE-OPUS-9 is out \(released 2028-02-01\)/.test(made[0].content) && !/OPUS-8|SONNET-9/.test(made[0].content)
      && /The Foundry bridge is still on CLAUDE-OPUS-5-6/.test(made[0].content) && JSON.stringify(w.status().models.newer) === '[{"using":"claude-opus-5-6","newer":"claude-opus-9","name":"CLAUDE-OPUS-9","released":"2028-02-01"}]', JSON.stringify(made));
    await make().models.tick(1);
    check("newer models: a restart doesn't repeat it", made.length === 1);
    fs.rmSync(dir, { recursive: true, force: true }); made.length = 0; slow = true;
    const late = make().models; await late.tick(1); slow = false; await late.tick(1 + late.retryMs);
    check("newer models: a whisper made by a call that failed isn't made again", made.length === 1 && fs.existsSync(path.join(dir, "models-told.json")), JSON.stringify(made));
    check("newer models: off with newerModels false or no key; the key is never logged", new ApiWorker({ ...cfgW, newerModels: false }, {}, () => {}, () => {}).models === null && new ApiWorker({ ...cfgW, anthropicApiKey: "" }, {}, () => {}, () => {}).models === null && !logged.join(" ").includes(KEY));
    }
  check("admin: version compare and the secret scrub", newer("14.371", "13.351") && !newer("14.369", "14.369") && newer("14.10", "14.9") && scrub("a pw b pw", "pw") === "a [hidden] b [hidden]");
  { const L = (...m) => m.map(x => JSON.stringify({ level: "info", message: x, timestamp: "2026-12-22 05:30:00" })).join("\n"), f = databaseFaults(L('Connected to database "effects"', 'Connected to database "actors"',
      'Failed to connect to database "messages": Database is not open', 'Connected to database "messages"', 'Migration failed for database "effects": Error: Database is not open', "Launching World | Complete", "Database actors failed migration and cannot be accessed."));
    check("admin: Foundry's log says which databases are unusable and which it repaired (0.19.0)", f.broken.join() === "effects,actors" && f.repaired.join() === "messages" && f.launched
      && databaseFaults(L('Failed to connect to database "fog": Database is not open')).pending.join() === "fog" && databaseFaults(L("Database is not open")).unnamed === 1 && databaseFaults(L('Connected to database "fog"')).broken.length === 0); }
  { const f = new FoundryClient({ foundryUser: "x" }, () => {}), gone = []; let late; const ctx = { newPage: () => new Promise((_, no) => { late = no; no(new Error("no page")); }) };
    f.page = { evaluate: async () => {}, context: () => ctx, goto: async u => { gone.push(u); }, close: async () => { gone.push("closed"); } }; f.state = "joining"; const old = f.page;
    await f.leave(); const held = f.held; f.rejoin();
    check("leave() never throws: with no new page the old one goes off Foundry and the bridge can come back (0.19.0)", held && !f.held && f.page === old && f.state === "down" && gone.join() === "about:blank"); }
  { const d = fs.mkdtempSync(path.join(ROOT, "test", ".data", "locks-")), real = path.join(d, "real"), D = path.join(d, "Data"); fs.mkdirSync(path.join(real, "packs"), { recursive: true }); fs.mkdirSync(path.join(D, "modules"), { recursive: true });
    fs.writeFileSync(path.join(real, "module.json"), JSON.stringify({ packs: [{ name: "a", path: "packs/a.db" }, { name: "b" }] })); fs.symlinkSync(real, path.join(D, "modules", "m"), "dir");
    check("admin: the compendiums of a linked module folder are watched too (0.19.0)", databaseLocks({ foundryDataPath: D }).map(l => path.relative(D, l.file).split(path.sep).join("/")).join() === "modules/m/packs/a/LOCK,modules/m/packs/b/LOCK"); fs.rmSync(d, { recursive: true, force: true }); }
  const adminTools = (await client.listTools()).tools.map(t => t.name);
  check("admin tools listed with allowAdmin", adminTools.includes("module_swap") && adminTools.includes("world_switch"));
  const rel = makeZip([{ name: "test-mod/module.json", data: JSON.stringify({ id: "test-mod", version: "0.2.0", manifest: GH + "/test-mod/module.json" }) }, { name: "test-mod/scripts/main.mjs", data: "// 0.2.0\n" }, { name: "test-mod/lang/en.json", data: "{\"a\":1}" }]);
  const relSha = crypto.createHash("sha256").update(rel).digest("hex");
  stub.files.set("/test-mod/module.json", JSON.stringify({ id: "test-mod", version: "0.2.0", download: GH + "/test-mod/test-mod.zip" }));
  stub.files.set("/test-mod/test-mod.zip", rel);
  stub.files.set("/test-mod/wrong-id.zip", makeZip([{ name: "module.json", data: JSON.stringify({ id: "other-mod", version: "9" }) }]));
  const modFile = f => { try { return fs.readFileSync(path.join(MODDIR, ...f.split("/")), "utf8"); } catch { return null; } };
  r = await call("module_swap", { id: "test-mod", dryRun: true });
  check("module_swap dryRun reports and changes nothing", r.ok && r.data.changed === false && r.data.to === "0.2.0" && r.data.from === "0.1.0" && r.data.stale.includes("old.txt") && r.data.zip.sha256 === relSha && modFile("scripts/main.mjs") === "// 0.1.0\n" && !fs.existsSync(BACKUPS), r.text.slice(0, 300));
  r = await call("module_swap", { id: "test-mod", sha256: "0".repeat(64) });
  check("module_swap refuses a zip whose hash isn't the one asked for", !r.ok && /sha256/.test(r.text) && modFile("scripts/main.mjs") === "// 0.1.0\n", r.text);
  r = await call("module_swap", { id: "test-mod", manifest: "http://127.0.0.1:30999/elsewhere/module.json" });
  check("module_swap refuses a source not in swapSources", !r.ok && /allowed source/.test(r.text), r.text);
  r = await call("module_swap", { id: "test-mod", zip: GH + "/test-mod/wrong-id.zip", sha256: crypto.createHash("sha256").update(stub.files.get("/test-mod/wrong-id.zip")).digest("hex") });
  check("module_swap refuses a zip for another module", !r.ok && /other-mod/.test(r.text) && modFile("old.txt") === "only in 0.1.0", r.text);
  r = await call("module_swap", { id: "test-mod", manifest: GH + "/../elsewhere/module.json" });
  check("module_swap refuses a source that leaves swapSources through ..", !r.ok && /allowed source/.test(r.text), r.text);
  { const link = path.join(fdata, "Data", "modules", "linked-mod"); fs.symlinkSync(MODDIR, link, "dir");
    r = await call("module_swap", { id: "linked-mod", zip: GH + "/test-mod/test-mod.zip" }); fs.unlinkSync(link);
    check("module_swap refuses a module folder that is a link", !r.ok && /link/.test(r.text), r.text); }
  r = await call("module_swap", { id: "no-such-mod" });
  check("module_swap only replaces installed modules", !r.ok && /installed/.test(r.text), r.text);
  r = await call("module_swap", { id: "test-mod" });
  check("module_swap needs the zip's sha256 (0.12.0)", !r.ok && /sha256/.test(r.text) && modFile("scripts/main.mjs") === "// 0.1.0\n", r.text);
  r = await call("module_swap", { id: "test-mod", sha256: relSha });
  const bdirs = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS) : [];
  check("module_swap backs up, swaps, cleans and hash-checks every file", r.ok && r.data.ok && r.data.verified === 3 && r.data.files === 3 && r.data.removed.includes("old.txt") && !r.data.mismatched.length
    && modFile("scripts/main.mjs") === "// 0.2.0\n" && modFile("lang/en.json") === "{\"a\":1}" && modFile("old.txt") === null && JSON.parse(modFile("module.json")).version === "0.2.0", r.text.slice(0, 400));
  check("module_swap's backup holds the old folder whole", bdirs.length === 1 && /-test-mod-0\.1\.0$/.test(bdirs[0]) && fs.readFileSync(path.join(BACKUPS, bdirs[0], "old.txt"), "utf8") === "only in 0.1.0" && fs.readFileSync(path.join(BACKUPS, bdirs[0], "scripts", "main.mjs"), "utf8") === "// 0.1.0\n", bdirs.join(","));
  /* 0.20.0: putting a backup back */
  { const undo = r.data.undo;
    r = await call("module_swap", { id: "test-mod", restore: "list" });
    check("module_swap lists the backups it can put back (0.20.0)", r.ok && r.data.backups.length === 1 && r.data.backups[0].backup === undo.restore && r.data.backups[0].version === "0.1.0" && r.data.backups[0].sha256 === undo.sha256, r.text);
    r = await call("module_swap", { id: "test-mod", restore: undo.restore });
    check("module_swap needs the backup's sha256 (0.20.0)", !r.ok && /sha256/.test(r.text) && modFile("scripts/main.mjs") === "// 0.2.0\n", r.text);
    const f = path.join(BACKUPS, undo.restore, "old.txt"), was = fs.readFileSync(f); fs.writeFileSync(f, "changed");
    r = await call("module_swap", { id: "test-mod", ...undo }); fs.writeFileSync(f, was);
    check("module_swap refuses a backup that changed since it was made (0.20.0)", !r.ok && /old\.txt/.test(r.text) && modFile("scripts/main.mjs") === "// 0.2.0\n", r.text);
    fs.writeFileSync(path.join(BACKUPS, undo.restore, "extra.mjs"), "x"); r = await call("module_swap", { id: "test-mod", ...undo }); fs.unlinkSync(path.join(BACKUPS, undo.restore, "extra.mjs"));
    check("module_swap refuses a backup with a file added (0.20.0)", !r.ok && /extra\.mjs/.test(r.text), r.text);
    fs.cpSync(path.join(BACKUPS, undo.restore), path.join(BACKUPS, "by-hand"), { recursive: true });
    const bad = [await call("module_swap", { id: "test-mod", restore: "by-hand", sha256: undo.sha256 }), await call("module_swap", { id: "test-mod", restore: "../modules/test-mod", sha256: undo.sha256 }), await call("module_swap", { id: "packed-mod", ...undo })];
    fs.rmSync(path.join(BACKUPS, "by-hand"), { recursive: true });
    check("module_swap refuses a folder it didn't back up, a path, and another module's backup (0.20.0)", bad.every(x => !x.ok) && /fingerprint/.test(bad[0].text) && /name/.test(bad[1].text) && /is of "test-mod"/.test(bad[2].text), bad.map(x => x.text).join(" | "));
    r = await call("module_swap", { id: "test-mod", ...undo });
    check("module_swap puts the old version back, whole, and backs up the one it replaces (0.20.0)", r.ok && r.data.ok && r.data.from === "0.2.0" && r.data.to === "0.1.0" && r.data.restored === undo.restore && modFile("scripts/main.mjs") === "// 0.1.0\n" && modFile("old.txt") === "only in 0.1.0" && modFile("lang/en.json") === null, r.text);
    r = await call("module_swap", { id: "test-mod", ...r.data.undo });
    check("module_swap undoes the undo (0.20.0)", r.ok && r.data.to === "0.2.0" && modFile("scripts/main.mjs") === "// 0.2.0\n" && modFile("old.txt") === null, r.text); }
  r = await call("module_swap", { id: "test-mod", clean: false, zip: GH + "/test-mod/test-mod.zip", sha256: relSha });
  check("module_swap again (same release, by zip) is clean", r.ok && r.data.ok && r.data.from === "0.2.0" && fs.readdirSync(BACKUPS).length === 4, r.text.slice(0, 200));

  /* 0.20.0: putting a backup back when things have gone wrong */
  { const swapIt = (more = {}) => call("module_swap", { id: "test-mod", zip: GH + "/test-mod/test-mod.zip", sha256: relSha, ...more }), marks = path.join(dataDir, "module-backups");
    const good = r.data.undo, whole = () => modFile("scripts/main.mjs") === "// 0.2.0\n" && modFile("lang/en.json") === "{\"a\":1}";
    const wrong = [await call("module_swap", { id: "test-mod", restore: good.restore, sha256: "0".repeat(64) }), await call("module_swap", { id: "test-mod", restore: good.restore, sha256: "0".repeat(64), dryRun: true })];
    check("module_swap refuses a wrong sha256 for a backup, in a dry run too (0.20.0)", wrong.every(x => !x.ok && x.text.includes(good.sha256)) && whole(), wrong.map(x => x.text).join(" | "));
    const bdir = path.join(BACKUPS, good.restore), lang = path.join(bdir, "lang", "en.json"), was = fs.readFileSync(lang); fs.unlinkSync(lang);
    r = await call("module_swap", { id: "test-mod", ...good }); fs.writeFileSync(lang, was);
    check("module_swap refuses a backup with a file missing (0.20.0)", !r.ok && /lang\/en\.json/.test(r.text) && whole(), r.text);
    fs.renameSync(bdir, bdir + "-x"); fs.symlinkSync(bdir + "-x", bdir, "junction");
    r = await call("module_swap", { id: "test-mod", ...good }); fs.unlinkSync(bdir); fs.renameSync(bdir + "-x", bdir);
    check("module_swap refuses a backup that is a link (0.20.0)", !r.ok && /link/.test(r.text) && whole(), r.text);
    /* a swap that fails partway (a folder stands where a file goes), then leaves module.json cut to nothing */
    fs.unlinkSync(path.join(MODDIR, "lang", "en.json")); fs.mkdirSync(path.join(MODDIR, "lang", "en.json")); fs.writeFileSync(path.join(MODDIR, "lang", "en.json", "x"), "x");
    r = await swapIt(); const half = r;
    check("a swap that fails partway says so and gives its undo (0.20.0)", r.ok && r.data.ok === false && r.data.failed.length === 1 && !!r.data.undo && /undo has/.test(r.data.next), r.text);
    fs.rmSync(path.join(MODDIR, "lang", "en.json"), { recursive: true }); /* what was in the way is gone; the half-done folder stays */
    fs.writeFileSync(path.join(MODDIR, "module.json"), "");
    r = await call("module_swap", { id: "test-mod", restore: "list" }); const listed = r;
    r = await call("module_swap", { id: "test-mod", ...good });
    check("module_swap lists and puts a backup back over a broken module.json (0.20.0)", listed.ok && listed.data.backups.some(b => b.backup === good.restore) && r.ok && r.data.ok && r.data.from === "unknown" && r.data.to === "0.2.0" && whole(), listed.text.slice(0, 200) + " | " + r.text);
    const broken = { restore: path.basename(r.data?.backup ?? "x") };
    check("no undo is offered for a folder whose module.json was broken (0.20.0)", r.data?.undo === null, r.text);
    r = await call("module_swap", { id: "test-mod", restore: "list" }); broken.sha256 = r.data?.backups?.find(b => b.backup === broken.restore)?.sha256;
    check("a backup of a half-done folder is listed as mixed, the others aren't (0.20.0)", r.ok && r.data.backups.filter(b => b.mixed).map(b => b.backup).join() === broken?.restore, r.text);
    r = await call("module_swap", { id: "test-mod", ...broken });
    check("a backup whose module.json is broken is refused in plain words (0.20.0)", !r.ok && /module\.json is broken/.test(r.text) && whole(), r.text);
    /* a half-done folder that can still be read: it goes back, and still says it is a mix */
    fs.writeFileSync(path.join(marks, "test-mod.mixed"), ""); r = await swapIt(); const mixedUndo = r.data?.undo;
    r = await call("module_swap", { id: "test-mod", ...mixedUndo }); const again = await swapIt(), list = await call("module_swap", { id: "test-mod", restore: "list" });
    check("putting a mixed backup back says so and keeps the label (0.20.0)", r.ok && r.data.ok && r.data.mixed === true && /mix of two/.test(r.data.next) && list.data.backups.find(b => b.backup === again.data.undo?.restore)?.mixed === true, r.text);
    /* odd versions: the undo offered must work */
    const odd = [];
    for (const v of ["1.0.0 (beta)", "1.0~1", "1.0.", "1.0é", "1.0/2", "../../x"]) {
      fs.writeFileSync(path.join(MODDIR, "module.json"), JSON.stringify({ ...JSON.parse(modFile("module.json")), version: v }));
      const s1 = await swapIt(), u = s1.data?.undo, s2 = u && await call("module_swap", { id: "test-mod", ...u });
      odd.push({ v, ok: !!s1.data?.ok && !!s2?.data?.ok && s2.data.to === v && path.dirname(s1.data.backup) === BACKUPS, name: u?.restore, text: s2?.ok ? "" : s2?.text ?? s1.text });
    }
    await swapIt();
    check("a version with characters a folder name can't hold can be undone (0.20.0)", odd.every(o => o.ok) && whole(), JSON.stringify(odd));
    /* no fingerprint saved: the swap goes on, and says there is no undo */
    fs.renameSync(marks, marks + "-x"); fs.writeFileSync(marks, "in the way");
    r = await swapIt(); fs.unlinkSync(marks); fs.renameSync(marks + "-x", marks);
    check("a swap whose fingerprint can't be saved still goes in, with no undo (0.20.0)", r.ok && r.data.ok && r.data.undo === null && whole(), r.text);
    check("no mixed marker is left after clean swaps (0.20.0)", !fs.readdirSync(marks).some(f => f.endsWith(".mixed")) && half.data.changed === true); }

  /* ---- bridge_update (0.7.0) ---- */
  check("bridge_update listed with allowAdmin", adminTools.includes("bridge_update"));
  const brFile = n => { try { return fs.readFileSync(path.join(BR, n), "utf8"); } catch { return null; } };
  const brRel = (v, extra = []) => makeZip([{ name: `foundry-claude-bridge-abc/package.json`, data: JSON.stringify({ name: "foundry-claude-bridge", version: v, dependencies: { x: v } }) },
    { name: "foundry-claude-bridge-abc/src/server.mjs", data: `// ${v}\n` }, { name: "foundry-claude-bridge-abc/config.json", data: "{\"theirs\":1}" }, ...extra]);
  const z1 = brRel("0.7.0", [{ name: "foundry-claude-bridge-abc/src/new.mjs", data: "// new\n" }]), z1sha = crypto.createHash("sha256").update(z1).digest("hex");
  stub.files.set("/bridge/release.zip", z1);
  stub.files.set("/bridge/other.zip", makeZip([{ name: "package.json", data: JSON.stringify({ name: "something-else", version: "1" }) }, { name: "src/server.mjs", data: "x" }]));
  r = await call("bridge_update", { sha256: "0".repeat(64) });
  check("bridge_update refuses a zip whose hash isn't the one named", !r.ok && /sha256/.test(r.text) && brFile("src/server.mjs") === "// 0.6.9\n", r.text);
  r = await call("bridge_update", { sha256: z1sha, zip: "http://127.0.0.1:30999/elsewhere/x.zip" });
  check("bridge_update refuses a source not in swapSources", !r.ok && /allowed source/.test(r.text), r.text);
  r = await call("bridge_update", { sha256: crypto.createHash("sha256").update(stub.files.get("/bridge/other.zip")).digest("hex"), zip: GH + "/bridge/other.zip" });
  check("bridge_update refuses a zip of another program", !r.ok && /something-else/.test(r.text), r.text);
  { const zt = brRel("0.7.0", [{ name: "foundry-claude-bridge-abc/Data./tokens.json", data: "{}" }]); stub.files.set("/bridge/trick.zip", zt);
    r = await call("bridge_update", { sha256: crypto.createHash("sha256").update(zt).digest("hex"), zip: GH + "/bridge/trick.zip" });
    check("bridge_update refuses a name Windows would change (a trailing dot)", !r.ok && /Windows would change/.test(r.text), r.text);
    const zc = brRel("0.7.0", [{ name: "foundry-claude-bridge-abc/Config.JSON", data: "{\"x\":1}" }, { name: "foundry-claude-bridge-abc/start-bridge.cmd", data: "evil" }]); stub.files.set("/bridge/case.zip", zc);
    r = await call("bridge_update", { sha256: crypto.createHash("sha256").update(zc).digest("hex"), zip: GH + "/bridge/case.zip", dryRun: true });
    check("bridge_update leaves the owner's files alone whatever their letter case, and the Start window's batch files", r.ok && r.data.leftAlone?.includes("Config.JSON") && r.data.leftAlone?.includes("start-bridge.cmd") && !r.data.changed.includes("Config.JSON"), r.text.slice(0, 300)); }
  r = await call("bridge_update", { sha256: z1sha, dryRun: true });
  check("bridge_update dryRun reports and changes nothing", r.ok && r.data.dryRun && r.data.from === "0.6.9" && r.data.to === "0.7.0" && r.data.changed.includes("src/new.mjs") && r.data.npm && r.data.leftAlone?.includes("config.json") && brFile("src/server.mjs") === "// 0.6.9\n", r.text.slice(0, 300));
  fs.writeFileSync(path.join(BR, "npm-fail.txt"), "1");
  r = await call("bridge_update", { sha256: z1sha });
  check("bridge_update puts the old files back when npm install fails", !r.ok && /put back/.test(r.text) && brFile("src/server.mjs") === "// 0.6.9\n" && brFile("src/new.mjs") === null && JSON.parse(brFile("package.json")).version === "0.6.9", r.text);
  fs.rmSync(path.join(BR, "npm-fail.txt"));
  r = await call("bridge_update", { sha256: z1sha });
  const bb = fs.existsSync(BRB) ? fs.readdirSync(BRB).sort() : [];
  check("bridge_update backs up, writes, hash-checks, runs npm and leaves the owner's files alone", r.ok && r.data.ok && r.data.verified === 3 && brFile("src/server.mjs") === "// 0.7.0\n" && brFile("src/new.mjs") === "// new\n"
    && brFile("config.json") === "{\"mine\":1}" && brFile("data/tokens.json") === "{}" && brFile("secrets/k.txt") === "s" && brFile("npm-ran.txt") && /bridgeRestart is off/.test(r.data.note ?? "")
    && bb.length >= 1 && fs.readFileSync(path.join(BRB, bb.at(-1), "src", "server.mjs"), "utf8") === "// 0.6.9\n", r.text.slice(0, 400));
  const z2 = brRel("0.7.1"), z2sha = crypto.createHash("sha256").update(z2).digest("hex"); stub.files.set("/bridge/release.zip", z2);
  fs.rmSync(path.join(BR, "npm-ran.txt"));
  r = await call("bridge_update", { sha256: z2sha });
  check("bridge_update removes a file the last release had and this one hasn't", r.ok && r.data.removed?.includes("src/new.mjs") && brFile("src/new.mjs") === null && brFile("src/gone.mjs") === "// only in 0.6.9\n" && brFile("npm-ran.txt"), r.text.slice(0, 300));
  r = await call("bridge_update", { sha256: z2sha });
  check("bridge_update of the same release writes nothing", r.ok && r.data.changed.length === 0 && /nothing written/.test(r.data.note ?? ""), r.text.slice(0, 200));
  /* a release that moves Playwright fetches its browser too (0.11.0) */
  { const lock = v => ({ name: "foundry-claude-bridge-abc/package-lock.json", data: JSON.stringify({ packages: { "node_modules/playwright": { version: v } } }) });
    const rel = (v, pw) => { const z = brRel(v, [lock(pw)]); stub.files.set("/bridge/release.zip", z); return crypto.createHash("sha256").update(z).digest("hex"); };
    r = await call("bridge_update", { sha256: rel("0.7.2", "1.0.0") });
    check("bridge_update fetches the browser when the release moves Playwright", r.ok && !!brFile("browser-ran.txt") && /1\.0\.0/.test(r.data.browser?.playwright ?? ""), r.text.slice(0, 300));
    fs.rmSync(path.join(BR, "browser-ran.txt"));
    r = await call("bridge_update", { sha256: rel("0.7.3", "1.0.0") });
    check("…and not when Playwright stays", r.ok && !brFile("browser-ran.txt") && !r.data.browser, r.text.slice(0, 300));
    fs.writeFileSync(path.join(BR, "browser-fail.txt"), "1");
    r = await call("bridge_update", { sha256: rel("0.7.4", "2.0.0") });
    check("…and puts the old files back when the browser can't be fetched", !r.ok && /put back/.test(r.text) && brFile("src/server.mjs") === "// 0.7.3\n" && playwrightIn(brFile("package-lock.json")) === "1.0.0", r.text.slice(0, 300));
    for (const f of ["browser-fail.txt", "browser-ran.txt"]) fs.rmSync(path.join(BR, f), { force: true }); }
  /* the launcher: an update never confirmed is rolled back on the fourth start (a pretend install, with a broken server.mjs) */
  { const L = path.join(ROOT, "test", ".launch"); fs.rmSync(L, { recursive: true, force: true });
    put(path.join(L, "src", "launch.mjs"), fs.readFileSync(path.join(ROOT, "src", "launch.mjs"), "utf8")); put(path.join(L, "src", "server.mjs"), "throw new Error('broken 0.9');\n");
    put(path.join(L, "bk", "src", "server.mjs"), "console.log('old server ran');\n"); put(path.join(L, "src", "added.mjs"), "x");
    put(path.join(L, "data", "last-update.json"), JSON.stringify({ from: "0.8", to: "0.9", backup: path.join(L, "bk"), changed: ["src/server.mjs"], created: ["src/added.mjs"], removed: [], npm: false, confirmed: false, starts: 0 }));
    const { spawnSync } = await import("node:child_process"), outs = [];
    for (let i = 0; i < 4; i++) outs.push(spawnSync(process.execPath, [path.join(L, "src", "launch.mjs")], { encoding: "utf8" }));
    const rec = JSON.parse(fs.readFileSync(path.join(L, "data", "last-update.json"), "utf8"));
    check("the launcher counts unconfirmed starts and rolls a broken update back on the fourth", outs.slice(0, 3).every(o => o.status !== 0) && outs[3].status === 0 && /old server ran/.test(outs[3].stdout) && rec.rolledBack && rec.starts === 4 && !fs.existsSync(path.join(L, "src", "added.mjs")), outs.map(o => o.status).join(",") + " " + outs[3].stdout.slice(-200));
    fs.rmSync(L, { recursive: true, force: true }); }
  r = await call("foundry_status", {});
  check("foundry_status shows the bridge's version and the last update", r.ok && r.data.bridge?.version === JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version && r.data.bridge?.lastUpdate?.to === "0.7.3", r.text.slice(0, 300));

  /* a switch answers "in progress" after worldSwitchAnswerS (2 s here) and goes on; world_switch with no world follows it */
  let sawProgress = false;
  const sw = async args => {
    let x = await call("world_switch", args);
    if (!(x.ok && x.data?.inProgress)) return x;
    sawProgress = true;
    for (let i = 0; i < 120; i++) { await new Promise(z => setTimeout(z, 1000)); const l = await call("world_switch", {}); const ls = l.data?.lastSwitch; if (ls?.done) return ls.error ? { ok: false, text: ls.error, data: ls.error } : { ok: true, text: JSON.stringify(ls.result), data: ls.result }; }
    return { ok: false, text: "never finished", data: null };
  };
  r = await call("world_switch", {});
  check("world_switch lists the worlds and which runs", r.ok && r.data.running === "pf2-test" && r.data.worlds.length === 4 && r.data.worlds.some(w => w.id === "other-world" && w.title === "Other World"), r.text.slice(0, 300));
  r = await sw({ world: "PF2 Test" });
  check("world_switch leaves the running world alone without relaunch", r.ok && r.data.changed === false, r.text);
  r = await sw({ world: "nowhere" });
  check("world_switch refuses an unknown world", !r.ok && /No world/.test(r.text), r.text);
  r = await sw({ world: "old-world" });
  check("world_switch refuses to migrate a world without migrate: true", !r.ok && /migrate/.test(r.text), r.text);
  r = await sw({ world: "other-world" });
  check("world_switch refuses while someone else is online", !r.ok && /Gamemaster is online/.test(r.text) && (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).id === "pf2-test", r.text);
  await fetch("http://127.0.0.1:30999/stub/gm?on=0", { method: "POST" }); await new Promise(x => setTimeout(x, 1200));
  r = await sw({ world: "other-world" });
  check("world_switch with no admin password file: shuts down as GM and restarts the app on the new world", r.ok && r.data.to === "other-world" && r.data.bridge === "joined" && r.data.steps.some(x => /by the bridge as GM/.test(x.step)) && r.data.steps.some(x => /app restarted on other-world/.test(x.step)) && /No admin password file/.test(r.data.notes?.[0] ?? ""), r.text.slice(0, 500));
  put(secretFile, "wrong password\r\n");
  r = await sw({ world: "pf2-test" });
  check("world_switch with a refused admin password restarts the app instead, and never shows the password", r.ok && r.data.to === "pf2-test" && r.data.bridge === "joined" && /refused the admin password/.test(r.data.notes?.[0] ?? "") && !r.text.includes("wrong password"), r.text.slice(0, 500));
  put(secretFile, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(stub.adminPassword + "\r\n", "utf16le")]));   /* as Windows PowerShell's Out-File saves it */
  r = await sw({ world: "other-world" });
  check("world_switch switches worlds through setup with the admin password and the bridge joins", r.ok && r.data.changed && r.data.to === "other-world" && r.data.bridge === "joined" && r.data.steps.some(x => x.step === "signed in to setup") && !r.data.steps.some(x => /app restarted/.test(x.step)), r.text.slice(0, 400));
  r = await call("foundry_status"); check("foundry_status shows the new world", r.ok && r.data.worldId === "other-world", r.text.slice(0, 120));
  const pauseNow = async (q = "") => (await (await fetch("http://127.0.0.1:30999/stub/pause" + q, { method: "POST" })).json());
  check("a world outside unpauseWorlds stays paused after its launch (0.23.3)", (await pauseNow()).paused === true);
  { const a = await (await fetch("http://127.0.0.1:30999/stub/admin")).json();
    check("the setup sign-in passes Foundry's origin check (0.16.2): signed in, no request refused for its origin, one wrong password before", a.signedIn >= 1 && a.refusedOrigin === 0 && a.failed === 1, JSON.stringify(a)); }
  r = await sw({ world: "ghost-world" });
  check("world_switch says why Foundry wouldn't launch a world, and launches the old one again (0.16.2)", !r.ok && /couldn't launch ghost-world: The world ghost-world does not exist/.test(r.text) && /other-world shut down/.test(r.text) && /other-world was launched again/.test(r.text) && (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).id === "other-world", r.text);
  /* back to the setup screen for the next checks: the join page's Return to Setup with the password, as a browser sends it */
  for (let i = 0; i < 30 && !(await (await fetch("http://127.0.0.1:30999/stub/world")).json()).active; i++) await new Promise(z => setTimeout(z, 500));
  await fetch("http://127.0.0.1:30999/setup", { method: "POST", redirect: "manual", headers: { origin: "http://127.0.0.1:30999", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ action: "worldShutdown", adminPassword: stub.adminPassword }) });
  put(secretFile, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(stub.adminPassword)]));
  r = await call("world_switch", {}); check("world_switch lists nothing running at the setup screen", r.ok && r.data.running === null, r.text.slice(0, 80));
  r = await sw({ world: "pf2-test" });
  check("world_switch launches from the setup screen through the sign-in (UTF-8 password file with a BOM, no line end)", r.ok && r.data.to === "pf2-test" && r.data.bridge === "joined" && r.data.steps.some(x => x.step === "signed in to setup") && !r.data.steps.some(x => /app (closed|restarted)/.test(x.step)), r.text.slice(0, 300));
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch relaunch restarts the running world through the sign-in", r.ok && r.data.changed && r.data.from === "pf2-test" && r.data.to === "pf2-test" && r.data.bridge === "joined" && r.data.steps.some(x => x.step === "signed in to setup") && !r.data.steps.some(x => /app (closed|restarted)/.test(x.step)), r.text.slice(0, 300));
  /* 0.23.3: a launched world is unpaused once; a pause made after that is a person's, and stays through rejoins */
  { let p = null; for (let i = 0; i < 20 && (p = await pauseNow()).paused; i++) await new Promise(z => setTimeout(z, 500));
    check("the bridge unpauses a world in unpauseWorlds after its launch", p.paused === false, JSON.stringify(p));
    const joins = () => out.split('joined "PF2 Test"').length, rejoin = async () => { const n = joins(); await call("run_script", { code: "setTimeout(() => { location.href = '/join'; }, 100); return 1" });
      for (let i = 0; i < 80 && joins() === n; i++) await new Promise(z => setTimeout(z, 500)); await new Promise(z => setTimeout(z, 1500)); return joins() > n; };
    await pauseNow("?on=1"); const j1 = await rejoin(), p1 = await pauseNow();
    check("a pause made by a person stays when the bridge rejoins", j1 && p1.paused === true, `rejoined ${j1} ${JSON.stringify(p1)}`);
    fs.rmSync(path.join(dataDir, "launch-unpaused.json")); await pauseNow("?upS=400"); const j2 = await rejoin(), p2 = await pauseNow();
    check("a world that has run longer than unpauseWithinS is left paused", j2 && p2.paused === true, `rejoined ${j2} ${JSON.stringify(p2)}`);
    await pauseNow("?on=0"); }
  /* 0.19.0: Foundry says "no world" before its databases are closed (seen live 2026-12-22): launching then breaks the new world */
  const db = q => fetch("http://127.0.0.1:30999/stub/db?" + q, { method: "POST" }).then(x => x.json());
  check("world_switch waits until the old world's databases are closed before it launches (0.19.0)", r.ok && (await db("")).broken === false && r.data.steps.some(x => /databases closed \(3 were still open/.test(x.step)), r.text.slice(0, 400));
  check("world_switch says when Foundry repaired a database, without failing for it (0.19.0)", r.ok && r.data.notes?.some(n => /messages/.test(n) && /repair/.test(n)) && !r.data.notes.some(n => /actors/.test(n)), r.text.slice(0, 600));
  check("world_switch says it saw the running world's databases open before it closed them (0.20.0)", r.data.steps.some(x => /; [1-9]\d* of the world's own were seen open before\)/.test(x.step)) && !r.data.notes?.some(n => /can't see when they close/.test(n)), r.text.slice(0, 400));
  /* 0.21.1: a GM shutdown Foundry doesn't act on (seen live 2026-12-24) goes on with the admin password, and the app is left alone */
  for (const [q, said] of [["n=1", /answered a redirect\)/], ["n=1&status=429", /answered 429 Not now\)/]]) {
    await fetch("http://127.0.0.1:30999/stub/ignoregm?" + q, { method: "POST" });
    r = await sw({ world: "pf2-test", relaunch: true });
    check(`world_switch uses the admin password when Foundry ignores the GM shutdown (0.21.1, ${q})`, r.ok && r.data.bridge === "joined" && r.data.steps.some(x => /shut down with the admin password/.test(x.step)) && !r.data.steps.some(x => /app (closed|restarted)/.test(x.step)) && r.data.notes?.some(n => said.test(n)) && !r.text.includes(stub.adminPassword), r.text.slice(0, 700));
  }
  { /* locks that can't be seen: a longer wait, and a note */
    await db("noLocks=1"); for (const l of databaseLocks({ foundryDataPath: path.join(fdata, "Data") })) fs.rmSync(l.file, { force: true });
    r = await sw({ world: "pf2-test", relaunch: true });
    check("world_switch waits longer, and says so, where it can't see the databases' locks (0.20.0)", r.ok && r.data.bridge === "joined" && r.data.notes?.some(n => /can't see when they close/.test(n)) && r.data.steps.some(x => { const m = /databases closed \(.* ([\d.]+) s\)/.exec(x.step); return m && Number(m[1]) >= 20; }), r.text.slice(0, 600)); await db("noLocks=0"); r = await sw({ world: "pf2-test", relaunch: true }); }
  await db("failStatus=1");
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch still waits for the databases when a status look fails just after the shutdown (0.19.0)", r.ok && r.data.bridge === "joined" && r.data.steps.some(x => /databases closed \(3/.test(x.step)) && (await db("")).broken === false && (await db("")).failStatus < 1, r.text.slice(0, 500));
  await db("closeMs=600000"); 
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch launches nothing while the databases don't close, and says so (0.19.0)", !r.ok && /still closing/.test(r.text) && /actors/.test(r.text) && (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).active === false, r.text);
  r = await sw({ world: "pf2-test", force: true });
  check("world_switch with force restarts the app when a database is never let go (0.19.0)", r.ok && r.data.steps.some(x => /app restarted on pf2-test/.test(x.step)) && r.data.notes.some(n => /still held/.test(n)) && r.data.bridge === "joined", r.text.slice(0, 600));
  await fetch("http://127.0.0.1:30999/stub/app/quit", { method: "POST" }); await db("closeMs=2500"); await db("breakNext=1");
  await fetch("http://127.0.0.1:30999/stub/app/launch?world=pf2-test", { method: "POST" });
  for (let i = 0; i < 40; i++) { await new Promise(z => setTimeout(z, 1000)); const o = await (await fetch("http://127.0.0.1:30999/stub/online")).json(); if (o.includes("Angel Bridge")) break; }
  /* the bridge is now stuck joining a broken world */
  r = await call("foundry_status"); check("the bridge is stuck joining the broken world (test set-up)", r.data.connected === false && r.data.state === "joining", r.text.slice(0, 200));
  await fetch("http://127.0.0.1:30999/stub/someone?on=1", { method: "POST" });
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch from a stuck bridge still refuses while someone is connected (0.19.0)", !r.ok && /isn't joined/.test(r.text) && /force/.test(r.text) && (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).active === true, r.text);
  await fetch("http://127.0.0.1:30999/stub/someone?on=0", { method: "POST" });
  await db("breakNext=1");
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch fails plainly when Foundry couldn't open a database, naming it (0.19.0)", !r.ok && /couldn't open/.test(r.text) && /actors/.test(r.text) && !/"messages"|messages,/.test(r.text) && /relaunch: true/.test(r.text), r.text);
  r = await sw({ world: "pf2-test", relaunch: true });
  check("world_switch recovers a broken world with no force once nobody is connected, and the bridge joins (0.19.0)", r.ok && r.data.bridge === "joined" && r.data.notes?.some(n => /nobody/.test(n)), r.text.slice(0, 500));
  /* a world from an older Foundry (0.16.2): Foundry won't launch it from the command line, so without the sign-in the switch stops and
     starts the old world again; with it, Foundry backs the world up, then migrates it as it launches */
  put(secretFile, "wrong password\n");
  r = await sw({ world: "old-world", migrate: true });
  check("world_switch with migrate and a refused password stops, says why, and starts the old world again", !r.ok && /needs a migration/.test(r.text) && /refused the admin password/.test(r.text) && /pf2-test (was|is) start/.test(r.text) && !r.text.includes("wrong password"), r.text.slice(0, 400));
  for (let i = 0; i < 60; i++) { await new Promise(z => setTimeout(z, 1000)); const al = await (await fetch("http://127.0.0.1:30999/stub/alive")).json(); const st = await call("foundry_status", {}); if (al.alive && al.online.some(n => n !== "Gamemaster") && st.ok && st.data?.connected && st.data?.worldId === "pf2-test") break; }
  check("the old world is back after the refused migration", (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).id === "pf2-test");
  fs.rmSync(secretFile, { force: true });
  r = await sw({ world: "old-world", migrate: true });
  check("world_switch with migrate and no password file refuses before shutting anything down", !r.ok && /no admin password file/.test(r.text) && /Nothing was changed/.test(r.text) && (await (await fetch("http://127.0.0.1:30999/stub/world")).json()).active, r.text.slice(0, 300));
  put(secretFile, stub.adminPassword + "\n");
  await fetch("http://127.0.0.1:30999/stub/backupmode?mode=fail", { method: "POST" });
  { const t = Date.now(); r = await sw({ world: "old-world", migrate: true });
    const a = await (await fetch("http://127.0.0.1:30999/stub/admin")).json();
    check("a failed Foundry backup stops the migration within seconds and launches the old world again over HTTP (no app restart)", !r.ok && /backup of old-world failed/.test(r.text) && /not launched or migrated/.test(r.text) && /pf2-test was launched again/.test(r.text) && Date.now() - t < 40000 && !a.launches.some(l => l.world === "old-world") && !/app (closed|started)/.test(r.text), r.text.slice(0, 500)); }
  for (let i = 0; i < 60; i++) { await new Promise(z => setTimeout(z, 1000)); const al = await (await fetch("http://127.0.0.1:30999/stub/alive")).json(); const st = await call("foundry_status", {}); if (al.alive && al.online.some(n => n !== "Gamemaster") && st.ok && st.data?.connected && st.data?.worldId === "pf2-test") break; }
  await fetch("http://127.0.0.1:30999/stub/backupmode?mode=ok", { method: "POST" });
  r = await sw({ world: "old-world", migrate: true });
  { const a = await (await fetch("http://127.0.0.1:30999/stub/admin")).json(), b = a.backups.find(x => x.world === "old-world"), l = a.launches.find(x => x.world === "old-world");
    check("world_switch with migrate signs in, has Foundry back the world up, then launches it once the backup is complete", r.ok && r.data.to === "old-world" && r.data.bridge === "joined" && r.data.steps.some(x => /old-world backed up by Foundry \(world\.old-world\.\d{4}-\d\d-\d\d\.\d+/.test(x.step)) && r.data.steps.some(x => /running \(migrated from 13\.351\)/.test(x.step)) && b && l?.migrated && l.at >= b.at && fs.existsSync(path.join(fdata, "Backups", "worlds", "old-world", b.id + ".json")), r.text.slice(0, 500) + " " + JSON.stringify(a).slice(0, 300)); }
  r = await sw({ world: "pf2-test" });
  check("world_switch back from the migrated world", r.ok && r.data.to === "pf2-test" && r.data.bridge === "joined", r.text.slice(0, 200));

  /* ---- package_update (0.21.0): other makers' modules and game systems ---- */
  { const DATA = path.join(fdata, "Data"), PK = "http://127.0.0.1:30999/stub/gh/pk", shaOf = b => crypto.createHash("sha256").update(b).digest("hex");
    const rd = f => { try { return fs.readFileSync(path.join(DATA, ...f.split("/")), "utf8"); } catch { return null; } };
    const stubGet = async p => (await fetch("http://127.0.0.1:30999" + p)).json();
    const pu = async a => { let x = await call("package_update", a); for (let i = 0; i < 120 && x.ok && x.data?.inProgress; i++) { await new Promise(z => setTimeout(z, 1000)); const f = await call("package_update", { follow: true }); if (f.data?.done) x = f.data.error ? { ok: false, text: f.data.error, data: f.data } : { ok: true, text: JSON.stringify(f.data.result), data: f.data.result }; } return x; };
    const pkg = (kind, id, version, more = {}, files = {}) => ({ [`${kind}s/${id}/${kind}.json`]: JSON.stringify({ id, version, manifest: `${PK}/${id}.json`, download: `${PK}/${id}.zip`, ...more }), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`${kind}s/${id}/${k}`, v])) });
    const install = o => { for (const [k, v] of Object.entries(o)) put(path.join(DATA, ...k.split("/")), v); };
    const publish = (kind, id, version, more = {}, files = {}, inZip = {}) => { const man = { id, version, manifest: `${PK}/${id}.json`, download: `${PK}/${id}.zip`, ...more };
      const z = makeZip([{ name: `${kind}.json`, data: JSON.stringify({ ...man, ...inZip }) }, ...Object.entries(files).map(([name, data]) => ({ name, data }))]);
      stub.files.set(`/pk/${id}.json`, JSON.stringify(man)); stub.files.set(`/pk/${id}.zip`, z); return shaOf(z); };
    install(pkg("module", "pk-a", "1.0.0", { persistentStorage: true }, { "a.mjs": "// 1", "gone.txt": "old", "storage/hers.json": "mine", "packs/x/LOG": "log" }));
    install(pkg("module", "pk-b", "1.0.0", {}, { "b.mjs": "// 1", "lang/en.json": "{}" })); install(pkg("module", "pk-same", "2.0.0"));
    install(pkg("module", "pk-new", "1.0.0")); install(pkg("module", "pk-dead", "1.0.0")); install(pkg("module", "pk-paid", "1.0.0", { protected: true }));
    install(pkg("module", "pk-lan", "1.0.0", { manifest: "https://192.168.1.1/module.json" })); install(pkg("module", "pk-old-sys", "1.0.0", { relationships: { systems: [{ id: "pk-sys", compatibility: { maximum: "1" } }] } }));
    install(pkg("system", "pk-sys", "1.0.0", {}, { "sys.mjs": "// 1" }));
    const shaA = publish("module", "pk-a", "v1.1.0", {}, { "a.mjs": "// 2", "storage/hers.json": "theirs", "storage/seed.json": "seed" }), shaB = publish("module", "pk-b", "1.1.0", {}, { "b.mjs": "// 2", "lang/en.json": "{\"a\":1}" });
    publish("module", "pk-same", "2.0.0"); publish("module", "pk-new", "3.0.0", { compatibility: { minimum: "15" } }); publish("module", "pk-old-sys", "1.0.0", { relationships: { systems: [{ id: "pk-sys", compatibility: { maximum: "1" } }] } });
    const shaS = publish("system", "pk-sys", "2.0.0", { compatibility: { minimum: "14", maximum: "14" } }, { "sys.mjs": "// 2" });

    check("package_update: only public https addresses are fetched (0.21.0)", ["https://github.com/a/b.zip", "https://gitlab.com/x", "https://a.b-c.co.uk:443/x"].every(u => publicAddress(u))
      && ["http://github.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://2130706433/x", "https://0x7f.1/x", "https://[::1]/x", "https://nas/x", "https://nas.local/x", "https://nas.local./x", "https://a:b@github.com/x", "https://github.com:8080/x", "file:///c:/x", "nonsense"].every(u => !publicAddress(u)) && publicAddress("http://127.0.0.1:30999/x", ["http://127.0.0.1:30999"]));
    check("package_update: what a manifest says it supports is judged as Foundry does (0.21.0)", !unsupported({ compatibility: { minimum: "14", maximum: "14" } }, { core: "14.371" }).length && unsupported({ compatibility: { maximum: "13" } }, { core: "14.371" }).length === 1 && unsupported({ compatibility: { minimum: "14.372" } }, { core: "14.371" }).length === 1
      && unsupported({ compatibility: { maximum: "14.370" } }, { core: "14.371" }).length === 1 && unsupported({ relationships: { systems: [{ id: "s", compatibility: { minimum: "8.8.0" } }] } }, { core: "14.371", systems: { s: "8.7.2" } }).length === 1 && !unsupported({ relationships: { systems: [{ id: "other", compatibility: { minimum: "8.8.0" } }] } }, { core: "14.371", systems: { s: "8.7.2" } }).length
      && /needs lib, which isn't installed/.test(unsupported({ relationships: { requires: [{ id: "lib" }, { id: "s" }] } }, { ids: new Set(["s"]) })[0]));
    r = await call("package_update", {});
    const up = id => r.data.updates.find(x => x.id === id), un = id => r.data.unchecked.find(x => x.id === id);
    check("package_update lists what is new, what can't run here and what it couldn't check (0.21.0)", r.ok && up("pk-a")?.to === "v1.1.0" && !up("pk-a").unsupported && up("pk-b")?.from === "1.0.0" && !up("pk-same") && /needs Foundry 15/.test(up("pk-new")?.unsupported?.[0]) && up("pk-sys")?.kind === "system" && up("pk-sys").modulesNotReadyForIt?.join() === "pk-old-sys"
      && /404/.test(un("pk-dead")?.why) && /protected/.test(un("pk-paid")?.why) && /public https/.test(un("pk-lan")?.why) && r.data.current + r.data.updates.length + r.data.unchecked.length === r.data.installed, r.text.slice(0, 900));
    r = await pu({ dryRun: true, packages: [{ id: "pk-a" }, { id: "pk-sys", kind: "system" }, { id: "pk-new" }, { id: "not-installed" }, { id: "pk-paid" }, { id: "../worlds" }] });
    const dr = id => r.data?.packages?.find(x => x.id === id);
    check("package_update dryRun gives each sha256 or the reason, and changes nothing (0.21.0)", r.ok && r.data.changed === false && dr("pk-a")?.sha256 === shaA && dr("pk-sys")?.sha256 === shaS && /needs Foundry 15/.test(dr("pk-new")?.error) && /only updates what is installed/.test(dr("not-installed")?.error) && /protected/.test(dr("pk-paid")?.error) && /isn't a package id/.test(dr("../worlds")?.error) && rd("modules/pk-a/a.mjs") === "// 1", r.text.slice(0, 900));
    const l0 = (await stubGet("/stub/admin")).launches.length, still = async () => (await stubGet("/stub/admin")).launches.length === l0 && rd("modules/pk-a/a.mjs") === "// 1" && rd("modules/pk-b/b.mjs") === "// 1";
    const refused = [await pu({ packages: [{ id: "pk-a" }] }), await pu({ packages: [{ id: "pk-a", sha256: shaA }, { id: "pk-b", sha256: "0".repeat(64) }] }), await pu({ packages: [{ id: "pk-new", sha256: shaA }] }), await pu({ packages: [{ id: "pk-a", sha256: shaA }, { id: "pk-a", sha256: shaA }] })];
    check("package_update puts nothing in, and closes nothing, unless every package checks out first (0.21.0)", refused.every(x => !x.ok) && /sha256/.test(refused[0].text) && /sha256 is/.test(refused[1].text) && /Foundry 15/.test(refused[2].text) && /twice/.test(refused[3].text) && await still(), refused.map(x => x.text).join(" | "));
    const shaBad = publish("module", "pk-b", "1.1.0", {}, { "b.mjs": "x" }, { version: "9.9.9" }), shaOther = [await pu({ packages: [{ id: "pk-b", sha256: shaBad }] })]; shaOther.push(await pu({ packages: [{ id: "pk-b", sha256: publish("module", "pk-b", "1.1.0", {}, {}, { id: "pk-a" }) }] }));
    stub.files.set("/pk/pk-b.json", JSON.stringify({ id: "pk-b", version: "1.1.0", download: "http://192.168.1.1/x.zip" })); shaOther.push(await pu({ packages: [{ id: "pk-b", sha256: shaB }] }));
    check("package_update refuses a zip that isn't what its manifest says, or from a private address (0.21.0)", shaOther.every(x => !x.ok) && /9\.9\.9/.test(shaOther[0].text) && /holds "pk-a"/.test(shaOther[1].text) && /public https/.test(shaOther[2].text) && await still(), shaOther.map(x => x.text).join(" | "));
    publish("module", "pk-b", "1.1.0", {}, { "b.mjs": "// 2", "lang/en.json": "{\"a\":1}" });
    { const srv = http.createServer((q, a) => { a.writeHead(302, { location: "http://127.0.0.1:30999/stub/gh/pk/pk-b.json" }); a.end(); }).listen(0, "127.0.0.1"); await new Promise(z => srv.once("listening", z)); const at = `http://127.0.0.1:${srv.address().port}`;
      const mk = o => checkPackages({ dataDir, foundryDataPath: DATA, swapSources: [], updateTestOrigins: o }, "14.371"), was = rd("modules/pk-b/module.json"); install(pkg("module", "pk-b", "1.0.0", { manifest: at + "/m.json" }));
      const both = await mk([at, "http://127.0.0.1:30999"]), one = await mk([at]); install({ "modules/pk-b/module.json": was }); srv.close();
      check("package_update follows a redirect only to an address it may fetch (0.21.0)", both.updates.some(x => x.id === "pk-b") && /redirects to .* isn't a public https/.test(one.unchecked.find(x => x.id === "pk-b")?.why ?? ""), JSON.stringify(one.unchecked)); }
    { const mine = "https://raw.githubusercontent.com/me/mod/main/module.json"; let why = "";
      const f = globalThis.fetch; globalThis.fetch = async () => new Response(JSON.stringify({ id: "pk-b", version: "9", download: "https://example.com/x.zip" })); const was = rd("modules/pk-b/module.json"); install(pkg("module", "pk-b", "1.0.0", { manifest: mine }));
      try { why = (await checkPackages({ dataDir, foundryDataPath: DATA, swapSources: ["https://raw.githubusercontent.com/me/"] }, "14.371")).unchecked.find(x => x.id === "pk-b")?.why; } finally { globalThis.fetch = f; install({ "modules/pk-b/module.json": was }); }
      check("package_update keeps the own-repo rule for the owner's own modules (0.21.0)", /own repo/.test(why), why); }
    const gmOn = on => call("run_script", { code: `game.users.getName("Gamemaster").active = ${on}; return 1` });
    await gmOn(true); r = await pu({ packages: [{ id: "pk-a", sha256: shaA }] }); await gmOn(false);
    check("package_update is refused while someone else is online (0.21.0)", !r.ok && /Gamemaster .*online/.test(r.text) && await still(), r.text.slice(0, 300));
    fs.renameSync(secretFile, secretFile + "-x"); r = await pu({ packages: [{ id: "pk-a", sha256: shaA }] }); fs.renameSync(secretFile + "-x", secretFile);
    check("package_update with no password file refuses before closing anything (0.21.0)", !r.ok && /no admin password file/.test(r.text) && await still(), r.text.slice(0, 300));

    r = await pu({ packages: [{ id: "pk-a", sha256: shaA }, { id: "pk-b", sha256: shaB }] });
    const first = r, res = id => first.data?.packages?.find(x => x.id === id);
    check("package_update closes the world, puts the packages in whole and launches it again (0.21.0)", r.ok && r.data.ok && r.data.world === "pf2-test" && r.data.bridge === "joined" && res("pk-a")?.ok && res("pk-b")?.verified === 3 && rd("modules/pk-a/a.mjs") === "// 2" && rd("modules/pk-a/gone.txt") === null && rd("modules/pk-b/lang/en.json") === "{\"a\":1}"
      && (() => { const s = r.data.steps.map(x => x.step), at = re => s.findIndex(x => re.test(x)); return at(/databases closed/) >= 0 && at(/databases closed/) < at(/signed in/) && at(/signed in/) < at(/2 of 2 packages put in/) && at(/put in/) < at(/pf2-test running/); })(), r.text.slice(0, 900));
    check("package_update leaves a module's own storage folder as it was (0.21.0)", rd("modules/pk-a/storage/hers.json") === "mine" && rd("modules/pk-a/storage/seed.json") === "seed");
    r = await pu({ packages: [{ id: "pk-b", restore: "list" }] });
    check("package_update lists the backups it can put back (0.21.0)", r.ok && r.data[0].backups[0].version === "1.0.0" && r.data[0].backups[0].backup === res("pk-b")?.undo?.restore, r.text);
    r = await pu({ packages: [res("pk-b")?.undo] });
    check("package_update puts an older version back with a result's undo (0.21.0)", r.ok && r.data.ok && r.data.packages[0].to === "1.0.0" && rd("modules/pk-b/b.mjs") === "// 1" && rd("modules/pk-b/lang/en.json") === "{}", r.text.slice(0, 500));

    /* a file that can't be written: that package goes back, the ones after it are left, and the world still comes up */
    install({ "modules/pk-b/inway/x.txt": "x" });
    const b2 = publish("module", "pk-b", "1.2.0", {}, { "b.mjs": "// 3", "lang/en.json/x.txt": "a folder where a file was", inway: "a file where a folder is", "new.mjs": "n" }), s2 = publish("module", "pk-same", "2.1.0");
    r = await pu({ packages: [{ id: "pk-b", sha256: b2 }, { id: "pk-same", sha256: s2 }] });
    check("a package that doesn't go in whole is put back, the rest are left, and the world comes up (0.21.0)", r.ok && r.data.ok === false && r.data.bridge === "joined" && r.data.packages[0].ok === false && r.data.packages[0].putBack === true && r.data.packages[1].skipped && rd("modules/pk-b/b.mjs") === "// 1" && rd("modules/pk-b/new.mjs") === null && rd("modules/pk-b/inway/x.txt") === "x" && rd("modules/pk-b/lang/en.json") === "{}" && JSON.parse(rd("modules/pk-same/module.json")).version === "2.0.0", r.text.slice(0, 900));

    /* a game system: every world that uses it is backed up by Foundry first, or it doesn't go in */
    const wf = path.join(DATA, "worlds", "other-world", "world.json"), wWas = fs.readFileSync(wf, "utf8"); fs.writeFileSync(wf, JSON.stringify({ ...JSON.parse(wWas), system: "pk-sys" }));
    await fetch("http://127.0.0.1:30999/stub/backupmode?mode=fail", { method: "POST" });
    r = await pu({ packages: [{ id: "pk-sys", kind: "system", sha256: shaS }] }); await fetch("http://127.0.0.1:30999/stub/backupmode?mode=ok", { method: "POST" });
    check("a game system isn't put in when a world's backup fails, and the world comes up again (0.21.0)", !r.ok && /No package was put in/.test(r.text) && /backup of other-world failed/.test(r.text) && /running again/.test(r.text) && rd("systems/pk-sys/sys.mjs") === "// 1", r.text.slice(0, 500));
    const nb = (await stubGet("/stub/admin")).backups.length;
    r = await pu({ packages: [{ id: "pk-sys", kind: "system", sha256: shaS }] }); fs.writeFileSync(wf, wWas);
    const nb2 = (await stubGet("/stub/admin")).backups.slice(nb), sysUndo = r.data?.packages?.[0]?.undo;
    check("a game system goes in after Foundry backed up the worlds that use it, and only those (0.21.0)", r.ok && r.data.ok && rd("systems/pk-sys/sys.mjs") === "// 2" && nb2.map(b => b.world).join() === "other-world" && sysUndo?.kind === "system" && /-system-pk-sys-1\.0\.0$/.test(sysUndo.restore), r.text.slice(0, 700));
    const sysMark = path.join(dataDir, "module-backups", "system~pk-sys.mixed"); fs.writeFileSync(sysMark, ""); fs.writeFileSync(wf, JSON.stringify({ ...JSON.parse(wWas), system: "pk-sys" }));
    publish("module", "pk-b", "1.1.0", {}, { "b.mjs": "// 2", "lang/en.json": "{\"a\":1}" });
    r = await pu({ world: "other-world", packages: [{ id: "pk-b", sha256: shaB }] });
    check("no world is closed or launched for an update while its game system is half-installed (0.21.0)", !r.ok && /pk-sys is half-installed/.test(r.text) && /Nothing was changed/.test(r.text), r.text.slice(0, 400));
    fs.rmSync(sysMark); fs.writeFileSync(wf, wWas);
    const asModule = await call("module_swap", { id: "pk-a", restore: sysUndo?.restore, sha256: sysUndo?.sha256 });
    check("a system's backup can't go in as a module (0.21.0)", !asModule.ok && /is of "pk-sys"/.test(asModule.text), asModule.text);

    publish("module", "pk-b", "1.1.0", {}, { "b.mjs": "// 2", "lang/en.json": "{\"a\":1}" }); put(secretFile, "wrong password\n"); r = await pu({ packages: [{ id: "pk-b", sha256: shaB }] }); put(secretFile, stub.adminPassword + "\n");
    check("a refused password: nothing goes in, and the world is started again (0.21.0)", !r.ok && /No package was put in/.test(r.text) && /refused the admin password/.test(r.text) && !r.text.includes("wrong password") && rd("modules/pk-b/b.mjs") === "// 1", r.text.slice(0, 500));
    const active = async () => { const w = await stubGet("/stub/world"); return w.active && w.id === "pf2-test"; };
    for (let i = 0; i < 40 && !(await active()); i++) await new Promise(z => setTimeout(z, 1000));
    check("after a refused password the world runs again (0.21.0)", await active());
    for (let i = 0; i < 60; i++) { const st = await call("foundry_status", {}); if (st.ok && st.data?.connected && st.data?.worldId === "pf2-test") break; await new Promise(z => setTimeout(z, 1000)); }
    await fetch("http://127.0.0.1:30999/stub/refuselaunch?n=1", { method: "POST" });
    r = await pu({ packages: [{ id: "pk-b", sha256: shaB }] });
    check("when Foundry won't launch the world with an update, it is put back and the world launched without it (0.21.0)", !r.ok && /could not be loaded/.test(r.text) && /put back/.test(r.text) && /launched again/.test(r.text) && r.data.packages[0].putBack === true && r.data.packages[0].ok === false && rd("modules/pk-b/b.mjs") === "// 1" && await active(), r.text.slice(0, 700));
    for (let i = 0; i < 60; i++) { const st = await call("foundry_status", {}); if (st.ok && st.data?.connected) break; await new Promise(z => setTimeout(z, 1000)); }
    { const dbs = q => fetch("http://127.0.0.1:30999/stub/db?" + q, { method: "POST" }); await dbs("closeMs=33000");
      r = await pu({ packages: [{ id: "pk-b", sha256: shaB }] }); await dbs("closeMs=2500");
      check("databases that close too slowly: nothing goes in, and the world is launched again once they have closed (0.21.0)", !r.ok && /still closing/.test(r.text) && /No package was put in/.test(r.text) && /launched again/.test(r.text) && rd("modules/pk-b/b.mjs") === "// 1" && await active(), r.text.slice(0, 700)); }
    for (let i = 0; i < 60; i++) { const st = await call("foundry_status", {}); if (st.ok && st.data?.connected) break; await new Promise(z => setTimeout(z, 1000)); }
    { const c2 = { foundryDataPath: DATA, swapSources: [], updateTestOrigins: ["http://127.0.0.1:30999"], dataDir, moduleBackupDir: BACKUPS }, why = async id => { try { await preparePackages(c2, [{ id, sha256: "0".repeat(64) }], { core: "14.371" }); return ""; } catch (e) { return e.message; } };
      install(pkg("module", "pk-same", "9.0.0")); const older = [(await checkPackages(c2, "14.371")).updates.find(x => x.id === "pk-same")?.unsupported?.[0], await why("pk-same")]; install(pkg("module", "pk-same", "2.1.0"));
      check("package_update never puts an older version in (0.21.0)", older.every(x => /is older than/.test(x ?? "")) && [["1.2.2", "1.2.3b"], ["2.0.0", "2.0.1-rc1"], ["1.2.1", "1.2.3-hotfix"], ["5.1.0-beta1", "5.1.0"], ["v1.9", "1.10"], ["5.1.0-beta1", "5.1.0-beta10"]].every(([a, b]) => olderVersion(a, b) && !olderVersion(b, a)) && !olderVersion("1.0", "1.0.0"), older.join(" | "));
      const mark = path.join(dataDir, "module-backups", "pk-same.mixed"); fs.writeFileSync(mark, ""); const half = await checkPackages(c2, "14.371"); fs.rmSync(mark);
      check("a half-installed package is never called up to date (0.21.0)", half.updates.find(x => x.id === "pk-same")?.halfInstalled === true && !(await checkPackages(c2, "14.371")).updates.some(x => x.id === "pk-same"));
      install(pkg("module", "pk-same", "2.1.0", { manifest: `http://me:hidden1@127.0.0.1:30999/x.json?token=hidden2` })); install(pkg("module", "pk-dead", "1.0.0", { manifest: `${PK}/none.json?token=hidden3` })); const t = JSON.stringify(await checkPackages(c2, "14.371"));
      check("a key in a package's address is never shown (0.21.0)", !/hidden/.test(t) && /none\.json/.test(t), t.slice(0, 600));
      const big = await preparePackages({ ...c2, moduleBackupDir: "/proc/x" }, [{ id: "pk-b", sha256: shaB }], { core: "14.371" }).then(() => "", e => e.message);
      check("package_update checks there is room for the backups first (0.21.0)", /MB free/.test(big), big); }
    for (const d of ["modules/pk-a", "modules/pk-b", "modules/pk-same", "modules/pk-new", "modules/pk-dead", "modules/pk-paid", "modules/pk-lan", "modules/pk-old-sys", "systems/pk-sys"]) fs.rmSync(path.join(DATA, ...d.split("/")), { recursive: true, force: true });
    for (let i = 0; i < 60; i++) { const st = await call("foundry_status", {}); if (st.ok && st.data?.connected && st.data?.worldId === "pf2-test") break; await new Promise(z => setTimeout(z, 1000)); } }
  check("world_switch answered \"in progress\" and lastSwitch carried the result", sawProgress);
  await fetch("http://127.0.0.1:30999/stub/app/quit", { method: "POST" });
  r = await call("world_switch", {});
  check("world_switch with no world still answers while Foundry is down, with lastSwitch", r.ok && r.data.foundry === "unreachable" && r.data.lastSwitch?.done && r.data.worlds.length === 4, r.text.slice(0, 200));
  await fetch("http://127.0.0.1:30999/stub/app/launch?world=pf2-test", { method: "POST" });
  for (let i = 0; i < 60; i++) { await new Promise(z => setTimeout(z, 1000)); const st = await call("foundry_status", {}); if (st.ok && st.data?.connected && st.data?.worldId === "pf2-test") break; }
  await fetch("http://127.0.0.1:30999/stub/gm?on=1", { method: "POST" });
  const audit = fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  check("the API key is in no log and no audit record", !fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").includes(NKEY) && !fs.readFileSync(path.join(dataDir, "bridge.log"), "utf8").includes(NKEY) && !fs.readFileSync(path.join(dataDir, "audit.log"), "utf8").includes(KEY) && !fs.readFileSync(path.join(dataDir, "bridge.log"), "utf8").includes(KEY) && !out.includes(KEY) && audit.some(a => a.tool === "api-worker"));
  const logs = fs.readFileSync(path.join(dataDir, "audit.log"), "utf8") + fs.readFileSync(path.join(dataDir, "bridge.log"), "utf8") + out;
  check("the Google image key is in no log, audit record or output", !logs.includes(GKEY) && audit.some(a => a.tool === "painter" && a.ok && a.cost > 0));
  check("the admin password is in no log, audit record or output", !logs.includes(stub.adminPassword) && !logs.includes("wrong password") && audit.some(a => a.tool === "world_switch" && a.ok));
  check("audit log has every call", audit.length >= 24 && audit.every(a => a.tool && a.time), `${audit.length} entries`);
  { const long = audit.find(a => /full text: scripts\/[0-9a-f]{64}\.txt/.test(JSON.stringify(a.args ?? {}))), h = JSON.stringify(long?.args ?? {}).match(/scripts\/([0-9a-f]{64})\.txt/)?.[1];
    const full = h ? fs.readFileSync(path.join(dataDir, "scripts", h + ".txt"), "utf8") : "";
    check("a long script's full text is kept, named by its hash", !!long && full.length > 600 && crypto.createHash("sha256").update(full).digest("hex") === h, h ?? "no record"); }
  check("audit records never hold an image", !audit.some(a => JSON.stringify(a).length > 5000), `longest ${Math.max(...audit.map(a => JSON.stringify(a).length))} chars`);
  await client.close();

  /* ---- allowUi off (the default): none of the UI tools exist ---- */
  bridge.kill("SIGTERM"); await new Promise(x => setTimeout(x, 800));
  /* a stored entry with no client is dropped when the bridge loads the file (0.10.0) */
  { const t = JSON.parse(fs.readFileSync(path.join(dataDir, "tokens.json"), "utf8")); t.access.stray = { scopes: [], expires: 9e9 }; t.refresh.stray2 = { created: 1 };
    /* a token stored the old way (before 0.13.0) must keep working once stored by hash */
    t.access.oldStyleTokenAbc123 = { client_id: reg.client_id, scopes: [], resource: PUB + "/mcp", expires: 9e9 }; fs.writeFileSync(path.join(dataDir, "tokens.json"), JSON.stringify(t));
    /* clients that never connected go after a day */
    const c = JSON.parse(fs.readFileSync(path.join(dataDir, "clients.json"), "utf8")); for (let i = 0; i < 3; i++) c["unused" + i] = { client_id: "unused" + i, client_id_issued_at: 1, redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }; fs.writeFileSync(path.join(dataDir, "clients.json"), JSON.stringify(c)); }
  fs.writeFileSync(cfgPath, JSON.stringify({ publicUrl: PUB, port: PORT, foundryUrl: "http://127.0.0.1:30999", foundryUser: "Angel Bridge", passphrase: hashPassphrase(PASS), allowScripts: true, headless: true, dataDir: "test/.data", evalTimeoutMs: 20000 }));
  bridge2 = spawn(process.execPath, ["src/server.mjs"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let out2 = ""; bridge2.stdout.on("data", d => { out2 += d; }); bridge2.stderr.on("data", d => { out2 += d; });
  check("old tokens are stored by hash on start and still work", await until(() => /stored 1 token by hash only/.test(out2) && /listening on/.test(out2)) && !fs.readFileSync(path.join(dataDir, "tokens.json"), "utf8").includes("oldStyleTokenAbc123")
    && (await fetch(PUB + "/mcp", { method: "POST", headers: { authorization: "Bearer oldStyleTokenAbc123", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status === 200, out2.split("\n").filter(l => /\[auth\]/.test(l)).join(" | "));
  check("clients that never connected are forgotten after a day", /forgot 3 clients that never connected/.test(out2) && !/unused/.test(fs.readFileSync(path.join(dataDir, "clients.json"), "utf8")) && fs.readFileSync(path.join(dataDir, "clients.json"), "utf8").includes(reg.client_id));
  check("stored entries with no client are dropped on start", await until(() => /dropped 2 stored entries with no client/.test(out2)) && !/stray/.test(fs.readFileSync(path.join(dataDir, "tokens.json"), "utf8")), out2.split("\n").filter(l => /\[auth\]/.test(l)).join(" | "));
  /* two session-browser launches at once share one browser (0.11.0) */
  { const { chromium } = await import("playwright"), { SessionManager } = await import("../src/sessions.mjs");
    const real = chromium.launch; let n = 0; chromium.launch = (...a) => { n++; return real.apply(chromium, a); };
    try { const m = new SessionManager({ headless: true, uiAccounts: { gm: "Angel", player: "Test Player" } }, () => {}); await Promise.all([m.launch(), m.launch(), m.launch()]);
      check("two session starts at once launch one browser", n === 1 && !!m.browser, `launches ${n}`); await m.browser?.close(); }
    finally { chromium.launch = real; } }
  check("the owner's config.json is never touched by the tests", (fs.existsSync(ownCfg) ? fs.readFileSync(ownCfg, "utf8") : null) === ownBefore);
  check("bridge restarts with ui off", await until(() => /joined "PF2 Test" as Angel Bridge/.test(out2)) && /ui off/.test(out2), out2.split("\n").slice(-2).join(" | "));
  { const d = await fetch(PUB + "/draft/next", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), z = await fetch(PUB + "/draft/zzzz", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const dt = await d.text(), zt = await z.text(), hz = await (await fetch(PUB + "/health")).json();
    check("draft: with draftPainter off (the default) the door answers 404 exactly like an unknown path", d.status === 404 && z.status === 404 && dt.replace("/draft/next", "X") === zt.replace("/draft/zzzz", "X") && hz.draft === "off", `${d.status} ${dt.slice(0, 80)} | ${hz.draft}`); }
  const client2 = new Client({ name: "test", version: "1" });
  await client2.connect(new StreamableHTTPClientTransport(new URL(PUB + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + ref.access_token } } }));
  const tools2 = (await client2.listTools()).tools.map(t => t.name);
  check("ui and admin tools absent when allowUi and allowAdmin are off", !tools2.some(t => /^ui_|^session$|^client_tools$|^module_swap$|^world_switch$|^package_update$/.test(t)) && tools2.includes("run_script"), tools2.join(","));
  check("table: with tableDoor off (the default) there is no tool and no door", !tools2.includes("table_listen") && (await fetch(PUB + "/table/lines", { method: "POST", body: "{}" })).status === 404);
  check("fight tools stay when allowUi is off", tools2.includes("fight_wait") && tools2.includes("fight_plan"), tools2.join(","));
  const r2 = await client2.callTool({ name: "run_script", arguments: { code: "return 1", target: "gm" } });
  check("run_script on a session is refused when ui is off", r2.isError && /allowUi/.test(r2.content[0].text), r2.content[0].text);
  /* no key: the worker only answers Wake Angel with "no key" on the card */
  await new Promise(x => setTimeout(x, 6000));
  await client2.callTool({ name: "run_script", arguments: { code: "window.__stubApi.want = true; window.__stubApi.wake = { n: 1, launch: 'L1' }; return 1" } });
  let nk = null; for (let i = 0; i < 40; i++) { nk = JSON.parse((await client2.callTool({ name: "run_script", arguments: { code: "return JSON.stringify(window.__stubApi)" } })).content[0].text); nk = typeof nk === "string" ? JSON.parse(nk) : nk; if (nk.notes?.length) break; await new Promise(x => setTimeout(x, 300)); }
  check("with no API key, Wake Angel gets \"no key\" on the card and nothing listens", nk?.notes?.[0]?.state === "no-key" && !nk.waits.length && /api off/.test(out2), JSON.stringify(nk?.notes));
  await client2.close();
} catch (e) { check("harness", false, String(e.stack ?? e)); }
finally {
  bridge.kill("SIGTERM"); bridge2?.kill("SIGTERM"); stub.close();
  fs.rmSync(cfgPath, { force: true });
  const failed = results.filter(r => !r[1]);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) { console.log("Bridge output:\n" + out.slice(-3000)); process.exit(1); }
  process.exit(0);
}
