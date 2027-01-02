/* Entry point: HTTP server with the OAuth endpoints, the MCP endpoint and a health page.
   Run behind the Cloudflare Tunnel route that points at http://localhost:<port>. */
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { loadConfig } from "./config.mjs";
import { BridgeAuthProvider } from "./auth.mjs";
import { FoundryClient } from "./foundry.mjs";
import { registerTools, tableShowOnce } from "./tools.mjs";
import { SessionManager } from "./sessions.mjs";
import { ApiWorker } from "./worker.mjs";
import { BenchLane } from "./bench.mjs";
import { Painter } from "./painter.mjs";
import { draftRoutes } from "./draft.mjs";
import { TableLink, tableRoutes } from "./table.mjs";
import { confirmUpdate } from "./update.mjs";

let cfg;
try { cfg = loadConfig(); } catch (e) { console.error(e.message); process.exit(1); }
/* the version lives in package.json only (0.11.0) */
const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
if (!cfg.passphrase) { console.error("No approval passphrase set. Run: npm run setup"); process.exit(1); }

/* ---- logging and audit ---- */
const logFile = path.join(cfg.dataDir, "bridge.log"), auditFile = path.join(cfg.dataDir, "audit.log");
/* the logs are kept to logMaxMB each (0.11.0): the old half moves to <name>.1, checked at start and every hour */
const rotate = f => { try { if (fs.statSync(f).size > (Number(cfg.logMaxMB) || 20) * 1048576) fs.renameSync(f, f + ".1"); } catch { /* no file yet */ } };
/* the full text of long audit values, one file per text named by its hash (0.13.0); the newest 500 are kept */
const scriptsDir = path.join(cfg.dataDir, "scripts");
const pruneScripts = () => { let names; try { names = fs.readdirSync(scriptsDir); } catch { return; /* no folder yet */ }
  const fl = names.map(n => { try { return { n, t: fs.statSync(path.join(scriptsDir, n)).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
  for (const f of fl.slice(500)) try { fs.unlinkSync(path.join(scriptsDir, f.n)); } catch { /* gone already */ } };
const rotateAll = () => { rotate(logFile); rotate(auditFile); pruneScripts(); };
rotateAll(); setInterval(rotateAll, 3600000).unref();
/* a write that fails (a full disk) is said once on the console and in the other log, not ignored (0.13.0) */
const failed = new Set();
const wrote = (f, other) => e => { if (e && !failed.has(f)) { failed.add(f); const m = `${new Date().toISOString()} [log] can't write ${path.basename(f)}: ${e.message}`; console.error(m); if (other) fs.appendFile(other, m + "\n", () => {}); } else if (!e) failed.delete(f); };
const log = (area, msg) => { const line = `${new Date().toISOString()} [${area}] ${msg}`; console.log(line); fs.appendFile(logFile, line + "\n", wrote(logFile, auditFile)); };
/* long argument values (a script, pasted sheet data) are shortened in the audit log, and their full text is kept in
   data/scripts/<sha256>.txt, named in the record (0.13.0); the record itself stays valid JSON */
let kept = 0;
const keep = v => { const h = crypto.createHash("sha256").update(v).digest("hex"), f = path.join(scriptsDir, h + ".txt");
  try { fs.mkdirSync(scriptsDir, { recursive: true }); if (!fs.existsSync(f)) { fs.writeFileSync(f, v); if (++kept % 50 === 0) pruneScripts(); } else fs.utimesSync(f, new Date(), new Date()); wrote(scriptsDir, logFile)(null); return `full text: scripts/${h}.txt`; }
  catch (e) { wrote(scriptsDir, logFile)(e); return `full text not kept: sha256 ${h}`; } };
const trim = v => typeof v === "string" ? (v.length > 600 ? v.slice(0, 600) + `… (${v.length} chars, ${keep(v)})` : v) : Array.isArray(v) ? v.map(trim) : (v && typeof v === "object") ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x)])) : v;
const audit = rec => fs.appendFile(auditFile, JSON.stringify({ time: new Date().toISOString(), ...rec, args: rec.args === undefined ? undefined : trim(rec.args) }) + "\n", wrote(auditFile, logFile));

/* ---- Foundry client ---- */
const foundry = new FoundryClient(cfg, log);
/* hidden test sessions in a second browser, only when the owner allows them */
const sessions = cfg.allowUi ? new SessionManager(cfg, log) : null;
/* the API worker (0.4.0): thinks for Encounter Builder's monsters through the Claude API when "anthropicApiKey" is in config.json */
const worker = new ApiWorker(cfg, foundry, log, audit);
/* the test lane (0.22.0): many API calls at once for a test script, to a dollar ceiling and an end date */
const bench = new BenchLane(cfg, foundry, worker, log, audit); worker.bench = bench;
/* the painter (0.6.0): paints Angel's Map Generator's floors with the owner's Google image key, when its key file is there */
const painter = new Painter(cfg, foundry, log, audit);

/* ---- HTTP ---- */
const app = express();
app.set("trust proxy", 1);   /* exactly one proxy hop: cloudflared on this machine */
app.disable("x-powered-by");
app.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

const issuer = new URL(cfg.publicUrl), mcpUrl = new URL("/mcp", cfg.publicUrl);
let provider;
try { provider = new BridgeAuthProvider(cfg, log); } catch (e) { log("auth", e.message); process.exit(1); }
app.use(mcpAuthRouter({
  provider, issuerUrl: issuer, resourceServerUrl: mcpUrl, resourceName: "Foundry Claude Bridge",
  scopesSupported: ["foundry"], serviceDocumentationUrl: new URL("/", cfg.publicUrl)
}));
app.post("/approve", express.urlencoded({ extended: false }), (req, res) => provider.handleApprove(req, res));
/* the draft painter's door (0.16.0): the helper on the owner's PC fetches draft jobs with signed requests. Only when draftPainter is true;
   otherwise the routes don't exist and answer 404 like any unknown path */
if (cfg.draftPainter === true) draftRoutes(app, cfg, painter, log);
/* the table's door (0.24.0): what the owner's Discord bot hears, for table_listen. Only when tableDoor is true */
const table = cfg.tableDoor === true ? new TableLink(cfg) : null;
if (table) tableRoutes(app, cfg, table, log);
/* one after the other, so two answers never write the page at once; a failure is logged without the words */
if (table && cfg.tableShow === true) { let last = Promise.resolve(); table.onShow = note => { last = last.then(() => foundry.state === "ready" ? foundry.eval(tableShowOnce, note, { timeout: 8000 }) : "not connected").then(r => { if (r !== "ok") log("table", `a quick answer wasn't shown: ${r}`); }).catch(() => log("table", "a quick answer wasn't shown: the page refused it")); }; }

app.get("/", (req, res) => res.type("text").send(`Foundry Claude Bridge\nAdd ${mcpUrl.href} as a custom connector in Claude.\nFoundry: ${foundry.state}\n`));   /* the reason it is down is in foundry_status, behind sign-in (0.13.0) */
app.get("/health", (req, res) => res.json({ ok: true, foundry: foundry.state, since: foundry.since, api: !worker.on ? "off" : worker.stopped ? "stopped" : worker.running ? "listening" : "ready", paint: painter.hasKey ? (painter.busy ? "painting" : "ready") : "no key", draft: cfg.draftPainter === true ? "on" : "off" }));   /* the helper's state only in foundry_status (signed in) */

const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl), expectedResource: mcpUrl });
app.all("/mcp", bearer, express.json({ limit: "4mb" }), async (req, res) => {
  /* stateless: a fresh MCP server per request, so no session table and nothing to leak between calls */
  const server = new McpServer({ name: "foundry-claude-bridge", version: VERSION }, { instructions:
    "Tools that act inside the owner's Foundry VTT world as the bridge's GM user. Reads are safe; writes change the live game. Long map jobs return a job id for job_status. fight_wait and fight_plan let a chat think for Encounter Builder's monsters: wait for a turn, hand in a plan, wait again. "
    + (cfg.allowUi ? "The session, ui_* and client_tools tools act on hidden test sessions (gm, player) with real input; the runner's page is left alone unless forced. " : "")
    + (cfg.allowAdmin ? "module_swap puts a module release in place (backup and hash check); world_switch relaunches or changes the running world, refusing while other people are online unless forced; bridge_update installs a release of the bridge itself and restarts it." : "") });
  registerTools(server, foundry, cfg, audit, sessions, worker, painter, { version: VERSION, table, restart: () => { setTimeout(() => shutdown(), 2000); setTimeout(() => process.exit(0), 20000).unref(); } });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (e) { log("mcp", `request failed: ${e.message}`); if (!res.headersSent) res.status(500).json({ error: "internal error" }); }
});

app.use((err, req, res, next) => { log("http", `error: ${err.message}`); if (!res.headersSent) res.status(400).type("text").send("bad request"); });

/* Listen on both loopback addresses: cloudflared's "localhost" may resolve to ::1 on Windows, and nothing outside this machine should reach the port directly. */
const servers = [];
/* Express 5 calls listen's callback on failure too (with the error), so the callback's argument decides (0.11.0) */
const listen = (host) => new Promise(res => { const s = app.listen(cfg.port, host, (err) => {
  if (err) { log("http", `can't listen on ${host}: ${err.message}`); res(null); return; }
  log("http", `listening on http://${host.includes(":") ? "[" + host + "]" : host}:${cfg.port}`); res(s); }); });
for (const h of ["127.0.0.1", "::1"]) { const s = await listen(h); if (s) servers.push(s); }
if (!servers.length) { log("http", `could not open port ${cfg.port} (is another copy of the bridge running?): stopping`); process.exit(1); }
log("http", `public ${cfg.publicUrl}, scripts ${cfg.allowScripts ? "ALLOWED" : "off"}, ui ${cfg.allowUi ? "ALLOWED (" + cfg.uiWorlds.join(", ") + ")" : "off"}, api ${worker.on ? "on (Encounter Builder's API route)" : "off (no anthropicApiKey)"}, admin ${cfg.allowAdmin ? "ALLOWED (module_swap, world_switch, bridge_update)" : "off"}, paint ${painter.hasKey ? "on (" + cfg.paintModel + ")" : "off (no key file)"}, draft ${cfg.draftPainter === true ? (cfg.draftHelperKey ? "on (/draft, " + cfg.draftModel + ")" : "on but no draftHelperKey") : "off"}, table ${table ? (cfg.tableKey ? "on (/table)" : "on but no tableKey") : "off"}`);
/* an update counts as good only once the new code serves and its browser has started (0.11.0; 0.7.0 confirmed on serving alone) */
foundry.start().then(up => { if (up) confirmUpdate(cfg, log); else foundry.onLaunch = () => confirmUpdate(cfg, log); });
painter.start();   /* with no key file it answers each ask "no key" */
worker.start(); bench.start();   /* with no key it only answers a Wake Angel press with "no key" on the GM's card */
const shutdown = async () => { log("http", "stopping"); worker.stop(); bench.stop(); painter.stop(); for (const s of servers) s.close(); await sessions?.stopAll(); await foundry.stop(); process.exit(0); };
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown);
/* nothing should get here; if something does, say what before stopping (the Start window starts the bridge again) */
process.on("unhandledRejection", e => { log("bridge", `stopping on an unexpected error: ${e?.stack ?? e}`); setTimeout(() => process.exit(1), 200); });
