/* Configuration: config.json next to package.json, created by `npm run setup`. Nothing secret is logged. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/* FOUNDRY_BRIDGE_CONFIG names another config file (the tests use their own, so a test run never touches the owner's config.json) */
export const CONFIG_PATH = process.env.FOUNDRY_BRIDGE_CONFIG ? path.resolve(process.env.FOUNDRY_BRIDGE_CONFIG) : path.join(ROOT, "config.json");

const DEFAULTS = {
  /* where Claude reaches this bridge (the Cloudflare Tunnel route). Used as the OAuth issuer and the MCP resource URL. */
  publicUrl: "https://bridge.example.com",
  /* local port the bridge listens on; the tunnel route points at http://localhost:<port> */
  port: 8787,
  /* Foundry as seen from this machine (not through the tunnel) */
  foundryUrl: "http://localhost:30000",
  /* the Foundry user the hidden client joins as; a GM account made for the bridge */
  foundryUser: "Angel Bridge",
  /* that user's Foundry password, if it has one; leave empty for none */
  foundryPassword: "",
  /* the only addresses a sign-in may return to (0.11.0): Claude's own connector callbacks. Add another client's exact address here to allow it. */
  allowedRedirects: ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"],
  /* scrypt hash of the passphrase that approves a new Claude connection (set by `npm run setup`) */
  passphrase: null,
  /* let Claude run arbitrary JavaScript in the Foundry client. Off unless the owner turns it on here. */
  allowScripts: false,
  /* let Claude open hidden test sessions and use real input and screenshots (the session, ui_* and client_tools tools).
     Off unless the owner turns it on here. */
  allowUi: false,
  /* keep the bridge's own mouse pointer from showing on other people's screens (Rhea, 2026-12-01: players saw it in a live game).
     Set false only to see it while testing. */
  hideCursor: true,
  /* the worlds (ids) the bridge unpauses once after each launch (0.23.3): Foundry starts every world paused, and the owner wants hers running unless
     she pauses it herself. Only within unpauseWithinS seconds of the launch, never on a reload or a rejoin. [] turns it off. */
  unpauseWorlds: ["pf2", "pf2-test"], unpauseWithinS: 300,
  /* the UI tools only work while one of these worlds is running (world ids) */
  uiWorlds: ["pf2-test"],
  /* the Foundry accounts the two test sessions join as. Neither may be the bridge's own account, and the tools refuse
     to start a session for an account that is already logged in elsewhere. No passwords: these accounts have none. */
  uiAccounts: { gm: "Angel", player: "Test Player" },
  /* run Chromium without a window */
  headless: true,
  /* which Chromium to run: "chromium" (full browser, new headless mode, can use the GPU) or "" (Playwright's headless shell, software drawing) */
  browserChannel: "chromium",
  /* extra Chromium flags, if a machine needs them (e.g. "--use-angle=swiftshader") */
  chromiumArgs: [],
  /* where tokens, clients and the audit log live */
  dataDir: "data",
  /* how long an access token lives, in seconds */
  accessTokenTtl: 24 * 3600,
  /* in-page tool calls give up after this many milliseconds */
  evalTimeoutMs: 60000,
  /* fight_wait holds one in-page wait at most this long, in seconds, and chains them up to the caller's maxSeconds: each one tells
     Encounter Builder the thinker is still listening. Tests set it low; leave it alone otherwise. */
  fightWaitChunkS: 60,
  /* ---- the API worker (0.4.0): Encounter Builder's API route. It is on only when the owner adds "anthropicApiKey" here by hand (a key from her
     Console workspace; setup never asks for it, and the bridge never logs, audits or sends it anywhere but the API). ---- */
  /* the Messages API; tests point it at a stand-in */
  apiUrl: "https://api.anthropic.com/v1/messages",
  /* the model each of Encounter Builder's picks means; change these when newer models come, no code change needed */
  apiModels: { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6", fable: "claude-fable-5-2" },
  /* dollars per million tokens [fresh input, 5-minute cache write, cache read, output], for the cost shown in the module's History; an hour's cache write is twice the fresh price (checked 2026-12-21; the models before them stay, for a config.json that names one) */
  apiPrices: { "claude-sonnet-5-6": [2, 2.5, 0.1, 10], "claude-sonnet-5-5": [2, 2.5, 0.1, 10], "claude-opus-5-6": [4, 5, 0.2, 20], "claude-opus-5-5": [4, 5, 0.2, 20], "claude-fable-5-2": [8, 10, 0.2, 40] },
  /* the monsters' instructions are stored at the API for an hour, not 5 minutes (0.23.2): storing costs twice the fresh price instead of 1.25 times,
     but a fight whose turns are more than 5 minutes apart pays it once. false goes back to 5 minutes */
  apiCacheHour: true,
  /* a few times a day the bridge looks whether a newer Claude model is out than apiModels names, and whispers it once to the world's GMs (0.17.0,
     src/newer.mjs); nothing is switched. false turns it off; tests point the address at a stand-in and look more often */
  newerModels: true,
  modelsUrl: "https://api.anthropic.com/v1/models",
  modelsTickS: 60,
  /* fast mode (0.23.0): with apiFast true, every turn Opus would think is thought by apiFastModel in Anthropic's fast mode, at twice the price; a turn
     it doesn't answer goes to the usual model. Off until the owner says so: it was built for her test of 2026-12-27 */
  apiFast: false, apiFastModel: "claude-opus-5-5",
  /* a guard against a fault that loops: past this many calls in an hour the worker stops until Wake Angel (about $5 at worst at 120) */
  apiMaxCallsPerHour: 120,
  /* how often the worker looks whether a fight is on the API route, in seconds (a read that writes nothing) */
  apiPollS: 5,
  /* the most one answer may use, in tokens */
  apiMaxTokens: 4000,
  /* how long one request may take before it is tried again, in seconds (three tries in all) */
  apiTimeoutS: 60,
  /* how long it waits before trying a busy or failing API again (then twice as long), in milliseconds */
  apiRetryMs: 5000,
  /* Encounter Builder 0.43.0's Ask Angel (0.4.4): the most calls one ask may make while it looks things up with its tools (each counts against the cap) */
  apiAskRounds: 8,
  /* the test lane (src/bench.mjs, 0.22.0): its dollar ceiling in all, real fights' spend included, when it shuts itself off, how many calls at once,
     how long one may take and how often it looks */
  benchCeiling: 137.5, benchUntil: "2026-12-25T23:45:00Z", benchAtOnce: 24, benchTimeoutS: 1500, benchPollMs: 2000,
  /* the Notion API, for Ask Angel's two Notion tools; on only when the owner adds "notionApiKey" here by hand: a read-only internal integration's
     key (Notion: Settings, Connections, Develop or manage integrations; capabilities "Read content" only), with only the campaign pages she shares
     with it. Never logged, audited or sent anywhere but Notion. Tests point the address at a stand-in. */
  notionUrl: "https://api.notion.com/v1",
  /* ---- the admin tools (0.5.0): module_swap and world_switch. Off unless the owner turns them on here. ---- */
  allowAdmin: false,
  /* Foundry's user data folder's Data (the one holding modules/ and worlds/); the desktop app's default on Windows */
  foundryDataPath: path.join(process.env.LOCALAPPDATA || path.join(process.env.HOME || ".", ".local", "share"), "FoundryVTT", "Data"),
  /* where module_swap keeps the folder it replaces; default: module-backups beside Data */
  moduleBackupDir: null,
  /* module_swap only downloads manifests and zips whose address starts with one of these (e.g. "https://raw.githubusercontent.com/<you>/") */
  swapSources: [],
  /* package_update (0.21.0, with allowAdmin): bring installed modules and game systems to their own makers' newest releases, from the address in
     each one's installed manifest. false turns it off. updateTestOrigins: origins allowed without https, for the tests only. */
  packageUpdates: true,
  updateTestOrigins: [],
  /* the file holding Foundry's setup-screen admin password, relative to the bridge's folder. Read only at the moment of use: never logged,
     audited, returned or sent anywhere but Foundry on this machine. */
  adminPasswordFile: "secrets/foundry-admin.txt",
  /* accounts besides the bridge's own and uiAccounts that world_switch counts as the owner's helpers, not people (who may be logged out) */
  ownAccounts: [],
  /* the Foundry desktop app's program, for when world_switch restarts the app (0.5.1); default on Windows: the .exe in "Program Files\Foundry Virtual Tabletop" */
  foundryExe: null,
  /* arguments put before --world=<id> when the app is started, and a command that closes the app instead of taskkill (both for tests) */
  foundryExeArgs: [],
  foundryCloseCommand: null,
  /* how long a world_switch call waits before it answers "in progress" (the switch goes on; a client may cut a call at 60 s) */
  worldSwitchAnswerS: 45,
  /* how long world_switch may take in all, in seconds (a client cuts a call at about 230 s) */
  worldSwitchS: 170,
  /* before launching a world that Foundry will migrate, world_switch has Foundry back it up first (as its setup page does with the box
     ticked) and waits up to this long for the backup, on top of worldSwitchS (0.16.2) */
  worldBackupS: 900,
  /* Foundry says no world is active while the old world's databases are still closing, and a world launched meanwhile comes up broken (0.19.0):
     world_switch waits until every database is let go, up to worldCloseS seconds, then worldCloseSettleMs more. Unset, the extra wait is 2 s on
     Windows and 8 s elsewhere, where a database still held can't be told from a closed one. */
  worldCloseS: 60,
  worldCloseSettleMs: null,
  /* Foundry's own log folder, read after a launch for databases it couldn't open; default: Logs beside foundryDataPath's Data */
  foundryLogsPath: null,
  /* ---- the painter (0.6.0): paints floors for Angel's Map Generator with the owner's Google image key. It paints only when the key file exists
     (one line, the key; in secrets/ like the admin password). Read only at the moment of a call: never logged, audited, returned or sent anywhere
     but paintUrl. ---- */
  paintKeyFile: "secrets/google-image-key.txt",
  /* Google's Interactions API, and the API revision its documents use (2026-10); tests point the address at a stand-in */
  paintUrl: "https://generativelanguage.googleapis.com/v1beta/interactions",
  paintApiRevision: "2026-05-20",
  /* the image model (Google's recommended one in 2026-10); change it here when a newer one comes, no code change needed */
  paintModel: "gemini-nano-banana-2.1",
  /* 0.15.0: the models an ask may name (its `model`); any other is painted on paintModel. A masked ask (its `mask`, a PNG in the module's
     folder) needs one of paintMaskModels: masks go only through the Interactions API, so a masked ask is never sent to Batch. */
  paintModelsAllowed: ["gemini-nano-banana-2.1", "gemini-nano-banana-3"],
  paintMaskModels: ["gemini-nano-banana-3"],
  /* 0.15.1: the `type` Google wants on a masked ask's image annotations (its SDK's ImageMetadata) */
  paintAnnotationType: "image_metadata",
  /* dollars per picture by size, from Google's pricing page (read 2026-12-06), for the cost the module shows; nano-banana-3's (0.15.0) is
     taken as nano-banana-2.1's, as its token prices are */
  paintPrices: { "gemini-nano-banana-2.1": { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 }, "gemini-nano-banana-3": { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 },"gemini-3.1-flash-image": { "1K": 0.067, "2K": 0.101, "4K": 0.151 }, "gemini-3-pro-image": { "1K": 0.134, "2K": 0.134, "4K": 0.24 } },
  /* 0.14.0: dollars per million tokens by model, for the real cost read from Google's usage in each answer: `in` (text and image input),
     `out` (text and thinking output), `image` (image output). Read 2026-12-18 (third-party pages; Google's own page agreed per picture:
     1,120 image tokens = $0.0336 at 1K). paintPrices above is only the fallback when an answer carries no usage. Batch is paintBatchDiscount of it. */
  paintTokenPrices: { "gemini-nano-banana-2.1": { in: 1.5, out: 7.5, image: 30 }, "gemini-nano-banana-3": { in: 1.5, out: 7.5, image: 30 }, "gemini-3.1-flash-image": { in: 0.5, out: 3, image: 60 } },
  /* 0.14.0: the image model's thinking level ("minimal", "medium" (Google's default), "high"); an ask may name one of these for a trial */
  paintThinking: "minimal",
  /* 0.14.0: an optional ceiling on Google spend (paintings and looks) per day, the server's own calendar day, in dollars, counted from real
     usage. Off (0) by the owner's choice (2026-12-18: "I don't need a $ limit"); only she turns it on, here in config.json; no tool, thread or
     GM button can change it. */
  paintMaxDollarsPerDay: 0,
  /* 0.14.0: Batch (half price, Google's turnaround up to 24 h, usually much less) for asks marked `batch: true`; Batch runs only through
     generateContent, not the Interactions API. paintBatchUrl is the API's base address (tests point it at a stand-in). */
  paintBatch: true,
  paintBatchUrl: "https://generativelanguage.googleapis.com/v1beta",
  paintBatchDiscount: 0.5,
  paintBatchPollS: 60,
  paintBatchMaxH: 26,
  /* a guard against a fault that repaints in a loop, kept across restarts (data/paint-ledger.json): at most this many requests an hour. A GM
     can raise the hour's limit from the module ("Allow 30 more this hour"), never past paintMaxGrant more; the bridge never raises it by
     itself. The daily dollar ceiling (paintMaxDollarsPerDay) is apart from it, and no grant touches it. */
  /* ---- bridge_update (0.7.0): the bridge updates itself (with allowAdmin). The release zip's address must start with one of swapSources. ---- */
  bridgeUpdateZip: "https://raw.githubusercontent.com/bcw3075/foundry-claude-bridge/main/dist/foundry-claude-bridge.zip",
  /* the install to update (default: this folder), where its backups go (default: "<folder>-backups" beside it), the command run when the
     release changes package.json or package-lock.json, and whether the bridge restarts itself after (its Start window's loop starts it again) */
  bridgeRoot: null,
  bridgeBackupDir: null,
  bridgeNpmCommand: "npm install --omit=dev --ignore-scripts --no-audit --no-fund",
  /* run after it when the release pins another Playwright version, whose browser must be fetched too (0.11.0) */
  bridgeBrowserCommand: "npx playwright install chromium",
  bridgeRestart: true,
  /* bridge.log and audit.log each move to <name>.1 past this size, in megabytes (0.11.0) */
  logMaxMB: 20,
  paintMaxPerHour: 30,
  paintMaxGrant: 300,
  /* how often it looks for an ask (a read that writes nothing), how long one request may take, and the wait before a retry (then twice as long) */
  /* ---- the look (0.8.0): a vision model compares each painting with its photograph for the module's check (pieces the painter added or
     moved). Same key and address as the painter; dollars per million tokens in and out (thinking counted as out), from Google's pricing
     page (read 2026-12-06); at most lookMaxPerHour looks an hour (counted in memory: a restart starts the count again). ---- */
  lookModel: "gemini-3.8-flash",
  lookPrices: { "gemini-3.8-flash": { in: 0.75, out: 3.75 }, "gemini-3.6-flash": { in: 0.75, out: 3.75 }, "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 }, "gemini-4-argon": { in: 2, out: 10 } },
  lookThinking: "low",
  lookMaxPerHour: 60,
  lookTimeoutS: 240,
  paintPollS: 5,
  paintTimeoutS: 150,
  paintRetryMs: 5000,
  /* ---- the draft painter (0.16.0): a helper on the owner's PC paints draft floors with a local model, for nothing. The PC fetches the work: it
     polls /draft/next, /draft/answer and /draft/fail here with requests signed by its own Ed25519 key; the bridge never calls it. Off unless true:
     the routes then don't exist. A draft never reads the Google key, calls Google or counts against paintMaxPerHour, the daily ceiling or the spend. ---- */
  draftPainter: false,
  /* an ask whose `model` is exactly this is a draft ask (checked before paintModelsAllowed, and need not be in it) */
  draftModel: "local-klein",
  /* the helper's public key (not a secret): base64 of the raw 32 bytes, as the helper's --init prints it (base64 SPKI DER or PEM are taken too) */
  draftHelperKey: "",
  /* how long a draft ask may wait for the helper to take it, in seconds (an ask's own draftWaitS, 1 to 3600, wins) */
  draftWaitS: 420,
  /* how long a taken job may run before it is given up, in seconds (the helper is told what is left as the job's deadlineS) */
  draftJobS: 420,
  /* the helper counts as away when it hasn't polled for this long, in seconds */
  draftSeenS: 20,
  /* the largest painting the helper may send, in megabytes */
  draftMaxMB: 20,
  /* ---- the table's door (0.24.0, src/table.mjs): the owner's Discord bot sends the lines said at her game to /table/lines, signed with its own key,
     and a chat hears them with table_listen. Off unless true: no route, no tool. Lines are kept in memory only. ---- */
  tableDoor: false,
  /* the bot's public key (not a secret), in the forms draftHelperKey takes */
  tableKey: "",
  /* how long a line is kept, in minutes */
  tableKeepMin: 30,
  /* whether the game being played is this bridge's own world: then table_listen also brings the GM's /gm notes and where the fight stands. false on
     a bridge beside another world (the test copy's), where those would be the wrong world's */
  tableFoundry: true,
  /* write the bot's quick answers on the live journal through the world's macro "Live journal: write" (0.25.0). Only plain text, only to the table's page */
  tableShow: false
};

export function loadConfig() {
  let saved = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try { saved = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")); }
    catch (e) { throw new Error(`${CONFIG_PATH} can't be read: ${e.message}. Fix that line (a missing comma or quote is the usual cause) and start again.`); }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error(`${CONFIG_PATH} must hold one JSON object ({ ... }).`);
  }
  const cfg = { ...DEFAULTS, ...saved };
  /* the few keys the bridge can't start without the right type */
  for (const [k, t] of [["publicUrl", "string"], ["port", "number"], ["foundryUrl", "string"], ["foundryUser", "string"], ["dataDir", "string"]]) if (typeof cfg[k] !== t) throw new Error(`"${k}" in ${CONFIG_PATH} must be a ${t}.`);
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error(`"port" in ${CONFIG_PATH} must be a whole number from 1 to 65535.`);
  cfg.dataDir = path.resolve(ROOT, cfg.dataDir);
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  cfg.publicUrl = cfg.publicUrl.replace(/\/+$/, "");
  cfg.foundryDataPath = path.resolve(ROOT, cfg.foundryDataPath);
  cfg.foundryBackupsPath = path.resolve(ROOT, cfg.foundryBackupsPath || path.join(cfg.foundryDataPath, "..", "Backups"));
  cfg.foundryLogsPath = path.resolve(ROOT, cfg.foundryLogsPath || path.join(cfg.foundryDataPath, "..", "Logs"));
  cfg.moduleBackupDir = path.resolve(ROOT, cfg.moduleBackupDir || path.join(cfg.foundryDataPath, "..", "module-backups"));
  cfg.bridgeRoot = path.resolve(ROOT, cfg.bridgeRoot || ".");
  cfg.bridgeBackupDir = path.resolve(ROOT, cfg.bridgeBackupDir || `${cfg.bridgeRoot}-backups`);
  return cfg;
}

/** Writes only `keys` (with cfg's values) over config.json as it is on disk, so the defaults in code stay defaults (0.11.0).
    Through a .tmp file, so a crash never leaves half a file. */
export function saveConfig(cfg, keys) {
  let out = {};
  try { if (fs.existsSync(CONFIG_PATH)) out = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")); } catch { /* loadConfig already refused a broken file */ }
  for (const k of keys) out[k] = cfg[k];
  const tmp = CONFIG_PATH + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + "\n"); fs.renameSync(tmp, CONFIG_PATH);
}
