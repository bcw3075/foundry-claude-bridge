/* The tools Claude gets. Each one runs a self-contained function inside the Foundry page.
   Reads are free; writes are the few the GM asked for; nothing here deletes documents. The admin tools (allowAdmin) replace module files and stop and start worlds; see src/admin.mjs. */
import path from "node:path";
import { z } from "zod";
import * as ui from "./ui.mjs";
import { swapModule, FoundryAdmin, readAdminPassword, newer, scrub, loopback, within, restartApp, isSwapping, folderBytes, freeMBAt, databasesClosed, locksSeen, FoundryLog, databaseFaults, checkPackages, preparePackages, installPrepared, putBack, halfSystem, moduleBackups } from "./admin.mjs";
import { updateBridge, lastUpdate, isUpdating } from "./update.mjs";

const json = v => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }] });
/* an image plus a short JSON note; the image is returned to the caller and never written anywhere */
const picture = (img, note) => ({ content: [{ type: "image", data: img.data, mimeType: img.mimeType }, { type: "text", text: JSON.stringify(note) }] });
const fail = msg => ({ isError: true, content: [{ type: "text", text: msg }] });
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const ADMIN = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

/* ---------- in-page helpers, duplicated in each function that needs them (functions must be self-contained) ---------- */

/** Is Encounter Builder running a monster turn? Uses its busy() when the module offers one, else reads the turn requests. */
function fightBusy() {
  const m = game.modules.get("lythara-encounter-builder");
  if (!m?.active || !m.api?.fight) return { busy: false, module: false };
  if (typeof m.api.fight.busy === "function") { const b = m.api.fight.busy(); return { busy: !!b, via: "busy()", detail: b || null }; }
  const combats = (game.combats?.contents ?? []).filter(c => c.started);
  for (const c of combats) {
    const r = typeof m.api.fight.current === "function" ? m.api.fight.current(c) : null;
    if (r && (r.state === "running" || r.state === "submitted" || r.go)) return { busy: true, via: "current()", combat: c.id, state: r.state, go: !!r.go };
  }
  return { busy: false, via: "current()" };
}

/** The running world and the account Encounter Builder calls the runner (null when the module is off). */
function worldAndRunner() {
  let runner = null;
  const m = game.modules.get("lythara-encounter-builder");
  if (m?.active) { try { runner = game.settings.get("lythara-encounter-builder", "runner") || null; } catch { runner = null; } }
  return { world: game.world.id, runner };
}

/** One wait in Encounter Builder's brain interface: the first event after the cursor, the hello for a new thinker, or idle. */
async function fightWaitOnce({ cursor, seconds, generation }) {
  const m = game.modules.get("lythara-encounter-builder");
  if (!m?.active || typeof m.api?.fight?.waitForEvent !== "function") throw new Error("Encounter Builder isn't active in this world (or is older than 0.3.8), so there are no monster turns to wait for.");
  if (!game.user.isGM) throw new Error("The bridge's account isn't a GM here.");
  return m.api.fight.waitForEvent(cursor, seconds, generation == null ? {} : { generation });
}

/** Hand a plan to Encounter Builder for a waiting monster turn, check one without writing, or give up on the turn. */
async function fightPlanOnce({ combatId, requestId, plan, generation, model, check, giveUp }) {
  const ID = "lythara-encounter-builder", m = game.modules.get(ID), f = m?.api?.fight;
  if (!m?.active || ["submitPlan", "checkPlan", "reportFailure"].some(k => typeof f?.[k] !== "function")) throw new Error("Encounter Builder isn't active in this world (or is older than 0.3.8), so there's no monster turn to plan.");
  if (!game.user.isGM) throw new Error("The bridge's account isn't a GM here.");
  /* the fight-start look (Encounter Builder 0.33.0) has its own request id, "look": it is the fight's, not a turn's */
  const has = c => requestId === "look" ? !!c.getFlag(ID, "turns")?.look : !!c.getFlag(ID, "turns")?.requests?.[requestId];
  /* with no combatId, the look of a started fight that still waits for one comes first (an older fight's look is done) */
  const found = () => requestId === "look" ? game.combats.find(c => c.started && c.getFlag(ID, "turns")?.look?.state === "asked") ?? game.combats.find(has) : game.combats.find(has);
  const combat = combatId ? game.combats.get(combatId) : found();
  if (!combat) throw new Error(combatId ? "There's no fight with that combatId." : "No fight has a turn with that requestId.");
  if (!has(combat)) throw new Error("That fight has no turn with that requestId.");
  const meta = { by: "chat", generation, ...(model ? { model } : {}) };
  if (giveUp) return { combatId: combat.id, ...(await f.reportFailure(combat, requestId, giveUp, meta)) };
  if (check) return { combatId: combat.id, checkOnly: true, ...(await f.checkPlan(combat, requestId, plan)) };
  return { combatId: combat.id, ...(await f.submitPlan(combat, requestId, plan, meta)) };
}

/** The GMs' own private chat notes (/gm ...) since a time: whispers to GMs only, without rolls, buttons or a card, never the bridge's. Newest time as `at`. */
function tableNotesOnce({ since }) {
  const list = game.messages.contents.filter(m => m.timestamp > since && m.author?.isGM && m.author !== game.user && m.whisper?.length && m.whisper.every(u => game.users.get(u)?.isGM) && !m.rolls?.length && !/<(div|section|button|article|table)\b/i.test(m.content ?? "")).slice(-40);
  return { now: Date.now(), at: Math.max(since, ...list.map(m => m.timestamp)), list: list.map(m => ({ from: m.author.name, text: __bridge.text(m.content).slice(0, 1000) })) };
}
/** One quick answer on the live journal (tableShow): plain text, to the table's page, through the world's own macro, which keeps hidden names off it. */
export async function tableShowOnce({ who, asked, text, until = Infinity }) {
  const m = game.macros.getName("Live journal: write"); if (!m) return "no macro";
  const t = document.createElement("div"); t.textContent = text;
  /* one after the other in the page itself: a slow write outlives the bridge's own wait for it, and a later one must not overtake it */
  const run = Promise.resolve(globalThis.__tableShow).catch(() => {}).then(async () => { if (Date.now() > until) return "too late"; await m.execute({ note: { to: "table", who, asked, text: t.innerHTML } }); return "ok"; });
  globalThis.__tableShow = run; return run;
}
/** Where the running fight stands, in one short line, or null. */
function tableFightOnce() {
  const c = game.combat?.started ? game.combat : game.combats?.contents.find(x => x.started); if (!c?.turns) return null;
  const hp = a => { const h = a?.system?.attributes?.hp; return h ? ` ${h.value}/${h.max}` : ""; };
  return `round ${c.round}, turn: ${c.combatant?.name ?? "?"}; ` + c.turns.map(t => `${t.name}${hp(t.actor)}${t.isDefeated ? " down" : ""}${t.hidden ? " (hidden)" : ""}`).join(", ");
}

/* the MCP server is built fresh for every request, so the running world switch is kept here, once per process */
let lateLaunch = 0;   /* when a launch last ran out of time: that world may still be loading (0.19.0) */
let switching = null;
let updating = null;   /* package_update's last run: its packages, steps, result or error (0.21.0) */
let installed = null;  /* its last run that put something in: kept when a dry run follows, for the undo */

export function registerTools(server, foundry, cfg, audit, sessions = null, worker = null, painter = null, hooks = {}) {
  const tool = (name, def, run) => server.registerTool(name, def, async (args, extra) => {
    const t0 = Date.now();
    try {
      const out = await run(args ?? {}, extra);
      audit({ tool: name, args, ok: true, ms: Date.now() - t0 });
      return out;
    } catch (e) {
      const msg = String(e?.message ?? e);
      audit({ tool: name, args, ok: false, error: msg, ms: Date.now() - t0 });
      return fail(msg);
    }
  });

  /* ---------- status ---------- */
  tool("foundry_status", {
    title: "Foundry status",
    description: "Whether the bridge is connected to Foundry, which world and scene are active, who is online, and the module list.",
    inputSchema: {}, annotations: READ
  }, async () => {
    const s = foundry.status(), api = worker ? worker.status() : null, paint = painter ? painter.status() : null;   /* the API worker (0.4.0): whether it has a key, listens, stopped and why, calls this hour */
    const up = cfg.allowAdmin ? lastUpdate(cfg) : null, bridge = { version: hooks.version ?? null, ...(up ? { lastUpdate: { at: up.at, from: up.from, to: up.to, changed: up.changed.length, removed: up.removed.length, npm: up.npm } } : {}) };
    if (s.state !== "ready") return json({ connected: false, bridge, ...s, ...(api ? { api } : {}), ...(paint ? { paint } : {}), ...(hooks.table ? { table: hooks.table.status() } : {}) });
    const info = await foundry.eval(() => ({
      world: game.world.title, worldId: game.world.id, core: game.version, system: `${game.system.id} ${game.system.version}`,
      user: game.user.name, role: game.user.role, paused: game.paused,
      activeScene: game.scenes.active?.name ?? null, viewedScene: canvas.scene?.name ?? null,
      online: game.users.filter(u => u.active).map(u => `${u.name}${u.isGM ? " (GM)" : ""}`),
      activeGM: game.users.activeGM?.name ?? null,
      worldTime: game.time.worldTime,
      modules: [...game.modules].filter(m => m.active).map(m => `${m.id} ${m.version}`)
    }));
    return json({ connected: true, bridge, since: s.since, ...info, ui: cfg.allowUi ? { enabled: true, worlds: cfg.uiWorlds, ...(sessions?.status() ?? {}) } : { enabled: false }, ...(api ? { api } : {}), ...(paint ? { paint } : {}), ...(hooks.table ? { table: hooks.table.status() } : {}) });
  });

  /* ---------- chat ---------- */
  tool("chat_read", {
    title: "Read chat",
    description: "The most recent chat messages (newest last): who spoke, the text, roll totals, whisper targets.",
    inputSchema: { limit: z.number().int().min(1).max(100).default(20).describe("How many messages"), since: z.string().optional().describe("Only messages after this message id") },
    annotations: READ
  }, async ({ limit, since }) => json(await foundry.eval(({ limit, since }) => {
    let list = game.messages.contents;
    if (since) { const i = list.findIndex(m => m.id === since); if (i >= 0) list = list.slice(i + 1); }
    return list.slice(-limit).map(m => ({
      id: m.id, time: new Date(m.timestamp).toISOString(), user: m.author?.name ?? m.user?.name ?? null, speaker: m.speaker?.alias ?? null,
      whisperTo: (m.whisper ?? []).map(id => game.users.get(id)?.name ?? id), blind: !!m.blind,
      flavor: __bridge.text(m.flavor ?? ""), text: __bridge.text(m.content).slice(0, 2000),
      rolls: (m.rolls ?? []).map(r => ({ formula: r.formula, total: r.total }))
    }));
  }, { limit, since })));

  tool("chat_send", {
    title: "Send chat",
    description: "Post a chat message as the bridge user. mode: public (everyone), gm (GMs only), or whisper (named users). Plain text; line breaks kept.",
    inputSchema: {
      text: z.string().min(1).max(4000), mode: z.enum(["public", "gm", "whisper"]).default("public"),
      to: z.array(z.string()).optional().describe("User names for whisper"), alias: z.string().max(60).optional().describe("Speaker name shown, default the bridge user; GMs see a small \"sent by\" mark under a message with another name")
    }, annotations: WRITE
  }, async ({ text, mode, to, alias }) => json(await foundry.eval(async ({ text, mode, to, alias }) => {
    const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])).replace(/\n/g, "<br>");
    const data = { content: esc(text), speaker: { alias: alias || game.user.name } };
    /* a message under another name carries a mark only GMs see, and a flag (0.13.0) */
    if (alias && alias !== game.user.name) { data.content += `<p data-visibility="gm" class="bridge-alias"><i>(sent by ${esc(game.user.name)})</i></p>`; data.flags = { world: { bridgeAlias: game.user.name } };   /* "world": a scope Foundry accepts from any client */ }
    if (mode === "gm") ChatMessage.applyMode(data, "gm");
    else if (mode === "whisper") {
      const ids = (to ?? []).map(n => game.users.find(u => u.name === n)?.id).filter(Boolean);
      if (!ids.length) throw new Error("whisper needs at least one known user name");
      data.whisper = ids;
    }
    const m = await ChatMessage.create(data);
    return { id: m.id, mode };
  }, { text, mode, to, alias })));

  tool("roll", {
    title: "Roll dice",
    description: "Roll a dice formula (Foundry syntax, e.g. 1d20+5, 4d6kh3) and post it to chat. mode: public, gm, blind or self.",
    inputSchema: { formula: z.string().min(1).max(200), flavor: z.string().max(200).optional(), mode: z.enum(["public", "gm", "blind", "self"]).default("public") },
    annotations: WRITE
  }, async ({ formula, flavor, mode }) => json(await foundry.eval(async ({ formula, flavor, mode }) => {
    const r = await new Roll(formula).evaluate();
    await r.toMessage({ flavor: flavor ?? "", speaker: { alias: game.user.name } }, { messageMode: mode });
    return { formula: r.formula, total: r.total, dice: r.dice.map(d => ({ faces: d.faces, results: d.results.map(x => x.result) })) };
  }, { formula, flavor, mode })));

  /* ---------- actors ---------- */
  tool("actors_list", {
    title: "List actors",
    description: "Actors in the world: id, name, type, level, HP. Filter by type (character, npc, hazard, loot, party, vehicle) or a name fragment.",
    inputSchema: { type: z.string().optional(), name: z.string().optional(), limit: z.number().int().min(1).max(200).default(50) },
    annotations: READ
  }, async (a) => json(await foundry.eval(({ type, name, limit }) => {
    const q = name?.toLowerCase();
    return game.actors.contents.filter(x => (!type || x.type === type) && (!q || x.name.toLowerCase().includes(q))).slice(0, limit)
      .map(x => ({ id: x.id, name: x.name, type: x.type, level: x.system?.details?.level?.value ?? null,
        hp: x.system?.attributes?.hp ? `${x.system.attributes.hp.value}/${x.system.attributes.hp.max}` : null, folder: x.folder?.name ?? null }));
  }, a)));

  tool("actor_get", {
    title: "Actor details",
    description: "One actor by id or exact name: level, HP, AC, saves, perception, speed, conditions, effects, and a short inventory and spell summary.",
    inputSchema: { id: z.string().optional(), name: z.string().optional() }, annotations: READ
  }, async ({ id, name }) => json(await foundry.eval(({ id, name }) => {
    const a = id ? game.actors.get(id) : game.actors.getName(name);
    if (!a) throw new Error("No such actor.");
    const s = a.system ?? {}, at = s.attributes ?? {};
    const items = a.items.contents;
    const kinds = t => items.filter(i => i.type === t);
    return {
      id: a.id, name: a.name, type: a.type, level: s.details?.level?.value ?? null,
      hp: at.hp ? { value: at.hp.value, max: at.hp.max, temp: at.hp.temp } : null, ac: at.ac?.value ?? null,
      saves: s.saves ? Object.fromEntries(Object.entries(s.saves).map(([k, v]) => [k, v.value ?? v.totalModifier ?? null])) : null,
      perception: s.perception?.value ?? s.perception?.mod ?? null, speed: at.speed?.value ?? null,
      heroPoints: s.resources?.heroPoints?.value ?? null, xp: s.details?.xp?.value ?? null,
      conditions: kinds("condition").map(c => c.name + (c.value ? ` ${c.value}` : "")),
      effects: kinds("effect").map(e => e.name),
      classes: kinds("class").map(c => c.name), ancestry: kinds("ancestry").map(c => c.name)[0] ?? null,
      weapons: kinds("weapon").slice(0, 12).map(w => w.name), armor: kinds("armor").map(w => w.name),
      consumables: kinds("consumable").slice(0, 20).map(c => `${c.name}${c.quantity > 1 ? " ×" + c.quantity : ""}`),
      spells: kinds("spell").slice(0, 40).map(sp => `${sp.name} (${sp.system?.level?.value ?? sp.level ?? "?"})`),
      feats: kinds("feat").slice(0, 40).map(f => f.name),
      strikes: (s.actions ?? []).slice(0, 8).map(x => ({ name: x.label, bonus: x.totalModifier ?? null }))
    };
  }, { id, name })));

  /* ---------- scenes and tokens ---------- */
  tool("scenes_list", {
    title: "List scenes",
    description: "Scenes with id, name, whether active, and token count.", inputSchema: {}, annotations: READ
  }, async () => json(await foundry.eval(() => game.scenes.contents.map(s => ({ id: s.id, name: s.name, active: s.active, navigation: s.navigation, tokens: s.tokens.size, size: `${s.width}×${s.height}` })))));

  tool("scene_activate", {
    title: "Activate scene",
    description: "Make a scene the active one (players are moved to it).", inputSchema: { id: z.string() }, annotations: WRITE
  }, async ({ id }) => json(await foundry.eval(async ({ id }) => { const s = game.scenes.get(id); if (!s) throw new Error("No such scene."); await s.activate(); return { active: s.name }; }, { id })));

  tool("scene_view", {
    title: "View scene (bridge client)",
    description: "Point the bridge's own client at a scene without changing what players see. Needed before canvas-based tools (fog, map module) on that scene.",
    inputSchema: { id: z.string() }, annotations: WRITE
  }, async ({ id }) => json(await foundry.eval(async ({ id }) => { const s = game.scenes.get(id); if (!s) throw new Error("No such scene."); await s.view(); await new Promise(r => setTimeout(r, 1500)); return { viewing: canvas.scene?.name }; }, { id }, { timeout: 120000 })));

  tool("tokens_list", {
    title: "List tokens",
    description: "Tokens on a scene (default: the active scene): id, name, position, hidden, HP, actor id.",
    inputSchema: { sceneId: z.string().optional() }, annotations: READ
  }, async ({ sceneId }) => json(await foundry.eval(({ sceneId }) => {
    const s = sceneId ? game.scenes.get(sceneId) : game.scenes.active; if (!s) throw new Error("No such scene.");
    return { scene: s.name, grid: s.grid.size, tokens: s.tokens.contents.map(t => ({ id: t.id, name: t.name, x: t.x, y: t.y, hidden: t.hidden, actorId: t.actorId,
      hp: t.actor?.system?.attributes?.hp ? `${t.actor.system.attributes.hp.value}/${t.actor.system.attributes.hp.max}` : null, disposition: t.disposition })) };
  }, { sceneId })));

  tool("token_move", {
    title: "Move token",
    description: "Move a token to scene coordinates (top-left of the token, in pixels). Walls stop the move as they would for a player.",
    inputSchema: { sceneId: z.string().optional(), id: z.string(), x: z.number(), y: z.number(), animate: z.boolean().default(true) }, annotations: WRITE
  }, async (a) => json(await foundry.eval(async ({ sceneId, id, x, y, animate }) => {
    const s = sceneId ? game.scenes.get(sceneId) : game.scenes.active; const t = s?.tokens.get(id); if (!t) throw new Error("No such token.");
    await t.update({ x, y }, { animate }); await new Promise(r => setTimeout(r, animate ? 1500 : 200));
    const now = s.tokens.get(id); return { id, x: now.x, y: now.y, arrived: now.x === x && now.y === y };
  }, a, { timeout: 30000 })));

  /* ---------- combat ---------- */
  tool("combat_get", {
    title: "Combat state",
    description: "The active encounter: round, whose turn, and each combatant's initiative, HP and conditions.", inputSchema: {}, annotations: READ
  }, async () => json(await foundry.eval(() => {
    const c = game.combat; if (!c) return { active: false };
    return { active: true, started: c.started, round: c.round, turn: c.turn, current: c.combatant?.name ?? null,
      combatants: c.turns.map(x => ({ id: x.id, name: x.name, initiative: x.initiative, defeated: x.defeated, hidden: x.hidden,
        hp: x.actor?.system?.attributes?.hp ? `${x.actor.system.attributes.hp.value}/${x.actor.system.attributes.hp.max}` : null,
        conditions: (x.actor?.itemTypes?.condition ?? []).map(k => k.name + (k.value ? " " + k.value : "")) })) };
  })));

  /* ---------- journals ---------- */
  tool("journal_search", {
    title: "Search journals",
    description: "Journal entries whose name or page text contains the query. Returns ids and page names.",
    inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).default(20) }, annotations: READ
  }, async ({ query, limit }) => json(await foundry.eval(({ query, limit }) => {
    const q = query.toLowerCase(), out = [];
    for (const j of game.journal.contents) {
      const pages = j.pages.contents.filter(p => p.name.toLowerCase().includes(q) || (p.type === "text" && __bridge.text(p.text?.content ?? "").toLowerCase().includes(q)));
      if (j.name.toLowerCase().includes(q) || pages.length) out.push({ id: j.id, name: j.name, folder: j.folder?.name ?? null, pages: (pages.length ? pages : j.pages.contents).map(p => ({ id: p.id, name: p.name, type: p.type })) });
      if (out.length >= limit) break;
    }
    return out;
  }, { query, limit })));

  tool("journal_get", {
    title: "Read a journal page",
    description: "Text of a journal entry (all text pages, or one page by id), as plain text. GM-only secret sections are included and marked.",
    inputSchema: { id: z.string(), pageId: z.string().optional(), maxChars: z.number().int().min(500).max(40000).default(12000) }, annotations: READ
  }, async ({ id, pageId, maxChars }) => json(await foundry.eval(({ id, pageId, maxChars }) => {
    const j = game.journal.get(id); if (!j) throw new Error("No such journal.");
    const pages = pageId ? [j.pages.get(pageId)].filter(Boolean) : j.pages.contents;
    let text = "";
    for (const p of pages) {
      if (p.type !== "text") { text += `\n## ${p.name} (${p.type})\n`; continue; }
      /* secret sections found by class, whatever else the tag holds; other sections are left as they are (0.11.0) */
      const d = document.createElement("div"); d.innerHTML = p.text?.content ?? "";
      for (const s of d.querySelectorAll("section.secret")) { s.prepend("\n[GM secret]\n"); s.append("\n[end secret]\n"); }
      text += `\n## ${p.name}\n${__bridge.text(d.innerHTML)}\n`;
    }
    return { id: j.id, name: j.name, text: text.slice(0, maxChars), truncated: text.length > maxChars };
  }, { id, pageId, maxChars })));

  /* ---------- the map module (Lythara Survey Sheet) ---------- */
  const mapApi = `const api = game.modules.get("lythara-survey-sheet")?.api; if (!api) throw new Error("The Lythara Survey Sheet module isn't active in this world.");`;

  tool("map_sheet_create", {
    title: "Make a map sheet",
    description: "Lythara Survey Sheet: make a detailed scene from World Map hexes [{i,j}] (row, column). Runs as a job; poll job_status.",
    inputSchema: { hexes: z.array(z.object({ i: z.number().int(), j: z.number().int() })).min(1).max(12), name: z.string().max(80).optional(), margin: z.number().min(0).max(6).optional() }, annotations: WRITE
  }, async (a) => json(await foundry.eval(new Function("a", `${mapApi} return { job: __bridge.startJob("map_sheet_create", api.createSheet(a)) };`), a)));

  tool("map_sheet_render", {
    title: "Redraw a map sheet",
    description: "Lythara Survey Sheet: redraw a sheet scene's map (force to redraw even if unchanged). Runs as a job; poll job_status.",
    inputSchema: { sceneId: z.string(), force: z.boolean().default(false) }, annotations: WRITE
  }, async ({ sceneId, force }) => json(await foundry.eval(new Function("a", `${mapApi} const s = game.scenes.get(a.sceneId); if (!s) throw new Error("No such scene."); return { job: __bridge.startJob("map_sheet_render", api.renderSheet(s, { force: a.force })) };`), { sceneId, force })));

  tool("map_exploration_sync", {
    title: "Carry exploration",
    description: "Lythara Survey Sheet: read what the players have explored on every sheet and reveal it on all sheets and the World Map. Runs as a job.",
    inputSchema: {}, annotations: WRITE
  }, async () => json(await foundry.eval(new Function(`${mapApi} return { job: __bridge.startJob("map_exploration_sync", api.syncExploration()), exploredSqMi: api.exploredArea() };`))));

  tool("map_sheet_export", {
    title: "Export a map sheet",
    description: "Lythara Survey Sheet: the sheet's frame, hexes, survey slice, pins, lines, paint and fingerprint, for the Survey Sheet artifact.",
    inputSchema: { sceneId: z.string() }, annotations: READ
  }, async ({ sceneId }) => json(await foundry.eval(new Function("a", `${mapApi} const s = game.scenes.get(a.sceneId); if (!s) throw new Error("No such scene."); return api.exportSheet(s);`), { sceneId })));

  tool("map_sheet_apply", {
    title: "Apply map data",
    description: "Lythara Survey Sheet: apply {seed?, pins?, lines?, paint?} from the Survey Sheet artifact to the world and redraw affected sheets. Runs as a job.",
    inputSchema: { data: z.record(z.any()), sceneId: z.string().optional().describe("Only this sheet; default all sheets") }, annotations: WRITE
  }, async ({ data, sceneId }) => json(await foundry.eval(new Function("a", `${mapApi} const s = a.sceneId ? game.scenes.get(a.sceneId) : undefined; return { job: __bridge.startJob("map_sheet_apply", api.applySheet(a.data, s)) };`), { data, sceneId })));

  /* ---------- admin (0.5.0): swap a module release in, switch the running world. Only with allowAdmin; the admin password is read from
     its file at the moment of use and never returned, logged or audited. ---------- */
  if (cfg.allowAdmin) {
    const log = (area, msg) => foundry.log?.(area, msg);
    tool("module_swap", {
      title: "Swap in a module release",
      description: "Replace an installed module's folder with a release: downloads the module's manifest (default: the manifest URL in its installed module.json) or a zip, only from the sources in config.json; backs the old folder up beside Foundry's Data folder; writes every file over the old one; removes files the release no longer has (clean: false keeps them); reads every file back and compares it with the zip by sha256. Only from the module's own repo (main branch or a release) when its installed manifest is on GitHub. sha256 is required (a dryRun reports it): only the zip with that hash is installed. restore puts back one of the bridge's own backups of the module instead (restore: \"list\" shows them; a swap's answer has its undo), only if every file still matches the fingerprint saved when it was made; sha256 is then that backup's. dryRun: check and report, change nothing. Pages run the new files once they reload; Foundry lists the new version after a world relaunch (world_switch with relaunch: true).",
      inputSchema: {
        id: z.string().min(1).max(100).describe("The module's id, e.g. angel-conditions-manager"),
        manifest: z.string().url().max(500).optional().describe("A manifest URL to use instead of the installed one's"),
        zip: z.string().url().max(500).optional().describe("A zip URL to use instead of the manifest's download"),
        restore: z.string().min(1).max(200).optional().describe("Put back this backup made by an earlier module_swap, or \"list\" to see them"),
        sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(), clean: z.boolean().default(true), dryRun: z.boolean().default(false)
      }, annotations: ADMIN
    }, async args => {
      if (args.restore !== "list" && updating && !updating.done && !updating.dryRun) throw new Error("package_update is putting packages in; try again when it ends (package_update with follow: true).");
      if ([args.manifest, args.zip, args.restore].filter(Boolean).length > 1) throw new Error("Give one of manifest, zip or restore.");
      return json(await swapModule(cfg, args, log));
    });

    tool("bridge_update", {
      title: "Update the bridge itself",
      description: "Install a release of this bridge from its zip (default: the release zip in the bridge's repo; only from swapSources) and restart. sha256 is required: only the exact zip named is installed. Backs up every file it replaces; never touches config.json, data/, secrets/ or node_modules/; reads every file back by hash; runs npm install when package.json or package-lock.json changed and puts the old files back if that fails. Then the bridge stops and its Start window starts the new version about 12 s later: call foundry_status after about 30 s (bridge.version, bridge.lastUpdate); if the new version fails to start three times, the launcher puts the old one back. An npm install can take minutes: the call then answers inProgress after about 45 s, and the update goes on and restarts by itself. Refused while a world switch or module swap runs, or an Encounter Builder monster turn is busy (unless force: true). dryRun: check and report, change nothing.",
      inputSchema: {
        sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).describe("The release zip's sha256"),
        zip: z.string().url().max(500).optional().describe("A zip URL to use instead of the configured release zip"),
        dryRun: z.boolean().default(false), force: z.boolean().default(false).describe("Update even while a monster turn is busy (it is cut off)")
      }, annotations: ADMIN
    }, async ({ sha256, zip, dryRun, force }) => {
      if (!dryRun && switching && !switching.done) throw new Error(`Not updating: a world switch to ${switching.to} is running, and the restart would cut it off.`);
      if (!dryRun && updating && !updating.done && !updating.dryRun) throw new Error("Not updating: package_update is putting packages in.");
      if (!dryRun && isSwapping()) throw new Error("Not updating: a module swap is running.");
      if (!dryRun && isUpdating()) throw new Error("An update is already running; foundry_status shows bridge.lastUpdate when it is done.");
      if (!dryRun && !force && foundry.state === "ready") {
        const busy = await foundry.eval(fightBusy, undefined, { timeout: 10000 }).catch(() => ({ busy: false }));
        if (busy.busy) throw new Error("Not updating: an Encounter Builder monster turn is busy, and the restart would cut it off. Wait for it, or force: true.");
      }
      /* the update goes on by itself if the call is cut (an npm install takes minutes; claude.ai cuts a call at 60 s) */
      const job = updateBridge(cfg, { sha256, zip, dryRun }, (area, msg) => foundry.log?.(area, msg)).then(r => {
        if (r.restart) { hooks.restart?.(); r.note = "Restarting: the bridge stops in about 2 s and its Start window starts it again about 10 s later. Call foundry_status after about 30 s."; }
        else if (r.ok && r.changed?.length && !dryRun) r.note = "Installed; bridgeRestart is off, so the new code runs from the next restart.";
        const { restart, ...out } = r; return out;
      });
      const done = await within(job.then(r => ({ r }), e => ({ e })), cfg.worldSwitchAnswerS * 1000);
      if (!done) { job.catch(e => foundry.log?.("admin", `bridge_update failed: ${e.message}`)); return json({ inProgress: true, note: "Still installing (npm install, likely). It goes on by itself and restarts the bridge when done; foundry_status shows bridge.lastUpdate, or bridge.log says why it failed." }); }
      if (done.e) throw done.e;
      return json(done.r);
    });

    tool("world_switch", {
      title: "Switch or relaunch the world",
      description: "Return Foundry to its setup screen and launch a world (by id or title), then wait until the bridge has joined it again. With no world: lists the installed worlds and which one runs. The world already running: refused unless relaunch: true (a relaunch makes Foundry list modules swapped in since). Refused while anyone but the bridge and the owner's own test accounts is online, or while an Encounter Builder monster turn is busy, unless force: true (a bridge that can't join leaves first, and goes on only if Foundry then counts nobody connected); refused for a world made in an older Foundry (it would be migrated) unless migrate: true; then Foundry backs that world up first (its own Backups folder) and migrates it as it launches. Ends live test sessions first. Waits until the old world's databases are closed before launching, and fails, naming them, if Foundry couldn't open one in the new world. Takes up to about three minutes; a migration also waits for its backup (up to worldBackupS more), so follow it with world_switch and no world.",
      inputSchema: {
        world: z.string().min(1).max(120).optional(), relaunch: z.boolean().default(false),
        force: z.boolean().default(false).describe("Switch even with other people online or a monster turn busy: they are disconnected"),
        migrate: z.boolean().default(false).describe("Allow launching a world made in an older Foundry, which migrates it; Foundry backs the world up first"),
        backup: z.boolean().default(true).describe("With migrate: have Foundry back the world up before migrating it (as its setup page does). false skips it: only when a backup was just made another way")
      }, annotations: ADMIN
    }, async ({ world, relaunch, force, migrate, backup }) => {
      const busy = switching && !switching.done;
      if (!world) {
        /* while the app restarts Foundry can't be reached: still answer, so a caller following lastSwitch sees it */
        const list = await switchWorld({}).catch(e => ({ running: null, foundry: "unreachable", error: e.message, worlds: new FoundryAdmin(cfg).worlds() }));
        return json({ ...list, ...(switching ? { lastSwitch: { ...switching } } : {}) });
      }
      if (busy) throw new Error(`A world switch to ${switching.to} is still running (${switching.steps.map(x => x.step).join(", ") || "starting"}). Call world_switch with no world to follow it.`);
      if (!loopback(cfg.foundryUrl)) throw new Error(`foundryUrl (${cfg.foundryUrl}) isn't on this machine, so the admin password won't be sent to it.`);
      /* a client may cut a call at 60 s, so the switch runs on by itself and the call answers after worldSwitchAnswerS with what is done so far */
      const rec = switching = { to: world, started: new Date().toISOString(), steps: [], done: false };
      const job = switchWorld({ world, relaunch, force, migrate, backup, steps: rec.steps })
        .then(r => { rec.result = r; audit({ tool: "world_switch (finished)", args: { world, relaunch, force, migrate, backup }, ok: true, ms: Date.now() - Date.parse(rec.started) }); })
        .catch(e => { rec.error = e.message; audit({ tool: "world_switch (finished)", args: { world, relaunch, force, migrate, backup }, ok: false, error: e.message, ms: Date.now() - Date.parse(rec.started) }); })
        .finally(() => { rec.done = true; rec.finished = new Date().toISOString(); });
      await within(job, cfg.worldSwitchAnswerS * 1000);
      if (rec.done) { if (rec.error) throw new Error(rec.error); return json(rec.result); }
      return json({ inProgress: true, to: world, steps: rec.steps, note: "Still switching. Call world_switch with no world to see lastSwitch; it says done, with the result or the error, when it ends." });
    });

    if (cfg.packageUpdates) tool("package_update", {
      title: "Update installed packages",
      description: "Bring installed modules and game systems, whoever made them, to their makers' newest releases, as Foundry's own Update button does. Only packages already installed, only from the manifest address in each one's installed manifest. With no packages: checks every installed one and lists what is new (updates, unsupported ones with the reason, and unchecked ones, which are never to be called up to date); changes nothing. With packages and dryRun: downloads and checks each and reports its sha256; changes nothing. With packages, each with that sha256: downloads and checks them all first, returns Foundry to its setup screen, backs up every world of a system being updated (Foundry's own backup), puts the packages in (each old folder is backed up, every file read back; one that fails is put back and the rest are left), and launches the world again. Refused while anyone but the bridge and the owner's own test accounts is online or a monster turn is busy; force overrides it. restore puts back one of the bridge's own backups instead (a result's undo has the arguments; restore: \"list\" shows them). Answers inProgress after about 45 s: follow it with package_update and follow: true.",
      inputSchema: {
        packages: z.array(z.object({ id: z.string().min(1).max(100), kind: z.enum(["module", "system"]).default("module"),
          sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional().describe("The zip's sha256 from a dryRun (with restore: the backup's)"),
          restore: z.string().min(1).max(200).optional().describe("Put back this backup made by the bridge, or \"list\" to see them") })).min(1).max(60).optional(),
        world: z.string().min(1).max(120).optional().describe("The world to launch afterwards; default: the one running"),
        dryRun: z.boolean().default(false), follow: z.boolean().default(false).describe("Only report the last install: its steps, results or error"),
        force: z.boolean().default(false).describe("Go on even with other people online or a monster turn busy: they are disconnected")
      }, annotations: ADMIN
    }, async ({ packages, world, dryRun, follow, force }) => {
      if (follow) return json(updating ? { ...updating, ...(installed && installed !== updating ? { lastInstall: installed } : {}) } : { note: "No install since the bridge started." });
      const answer = async job => { const x = await within(job.then(r => ({ r }), e => ({ e })), cfg.worldSwitchAnswerS * 1000); if (x?.e) throw x.e; return x?.r; };
      const core = (await new FoundryAdmin(cfg).status().catch(() => null))?.version ?? null;
      if (!packages) { const r = await answer(checkPackages(cfg, core)); if (!r) throw new Error("The makers' sites are answering too slowly; try again."); return json(r); }
      const lists = packages.filter(p => p.restore === "list");
      if (lists.length) { if (lists.length < packages.length) throw new Error("restore: \"list\" can't be mixed with updates."); return json(lists.map(p => ({ id: p.id, kind: p.kind, backups: moduleBackups(cfg, p.id, p.kind) }))); }
      if ((switching && !switching.done) || (updating && !updating.done)) throw new Error("A world switch or an update is still running: follow it with world_switch and no world, or with follow: true.");
      if (isSwapping() || isUpdating()) throw new Error("A module swap or a bridge update is running; try again when it ends.");
      const plain = p => { const { install, ...x } = p; return x; };
      const rec = { packages: packages.map(p => p.id), dryRun, started: new Date().toISOString(), steps: [], done: false };
      const run = async () => {
        if (!core) throw new Error(`Foundry can't be reached at ${cfg.foundryUrl}, so nothing was done.`);
        if (dryRun) return { dryRun: true, changed: false, packages: (await preparePackages(cfg, packages, { core, dryRun: true }, log)).map(plain) };
        if (!loopback(cfg.foundryUrl)) throw new Error(`foundryUrl (${cfg.foundryUrl}) isn't on this machine, so the admin password won't be sent to it.`);
        if (!readAdminPassword(cfg, { optional: true })) throw new Error(`Packages go in from Foundry's setup page, and there is no admin password file (${cfg.adminPasswordFile}) to sign in there. Nothing was changed.`);
                const ready = await preparePackages(cfg, packages, { core }, log); rec.steps.push({ step: `${ready.length} downloaded and checked` });
        const st = await new FoundryAdmin(cfg).status(), to = world ?? (st.active ? st.world : null);   /* read after the downloads: the world may have changed meanwhile */
        if (!to) throw new Error("No world is running: name the world to launch afterwards.");
        const half = halfSystem(cfg, to);
        if (half && !ready.some(p => p.kind === "system" && p.id === half.id)) throw new Error(`The game system ${half.id} is half-installed, so ${to} must not be launched on it: update or restore ${half.id} in the same call. Nothing was changed.`);
        if (switching && !switching.done) throw new Error(`A world switch to ${switching.to} started meanwhile; nothing was changed. Call again when it ends.`);
        let results = null, stopped = null, broken = null;
        /* the switch's own record, so world_switch and bridge_update see that one is running */
        const sw = switching = { to, for: "package_update", started: new Date().toISOString(), steps: rec.steps, done: false };
        const between = async ({ admin, mark }) => {
          try {
            const lost = ready.some(p => p.kind === "system") ? admin.unreadable() : [];
            if (lost.length) throw new Error(`the world.json of ${lost.join(", ")} can't be read, so whether it needs a backup first is unknown`);
            const systems = new Set(ready.filter(p => p.kind === "system").map(p => p.id));
            for (const w of admin.worlds().filter(x => systems.has(x.system))) {
              const free = freeMBAt(cfg.foundryBackupsPath), need = Math.round(folderBytes(path.join(cfg.foundryDataPath, "worlds", w.id)) / 1048576) * 1.2 + 1024;
              if (free != null && free < need) throw new Error(`not enough disk space to back up ${w.title} (${free} MB free)`);
              const b = await admin.backup(w.id, cfg.worldBackupS * 1000, "Before a system update, by the Foundry bridge's package_update"); mark(`${w.id} backed up by Foundry (${b.id})`);
            }
            /* looked at again right before the first write: a backup takes minutes, and someone could have launched a world meanwhile */
            const now = await admin.status(), c = await databasesClosed(cfg, 30000);
            if (now.active || !c.closed) throw new Error(now.active ? `${now.world} was launched meanwhile` : `these databases are open: ${c.still.slice(0, 8).join(", ")}`);
            results = installPrepared(cfg, ready, log); rec.packages = results; installed = rec; mark(`${results.filter(x => x.ok).length} of ${ready.length} packages put in`);
          } catch (e) { stopped = e.message; mark(`packages not put in: ${e.message}`); }
          /* a world must not run on a game system that is half one version and half another: its data could be migrated wrongly */
          broken = halfSystem(cfg, to);
          return broken ? `The game system ${broken.id} is half-installed${stopped ? ` (${stopped})` : " and couldn't be put back"}, so no world was launched on it. ${broken.backup ? `Its last whole version is the backup ${broken.backup}: package_update puts it back (restore).` : "There is no whole backup of it: update it again."}` : null;
        };
        /* the world must not stay closed because of an update: once it is down and Foundry isn't loading it, launch it again, first without
           what was put in when Foundry refused to launch with it, and at last by restarting the app. Answers words for the error. */
        const reopen = async why => {
          if (broken) return "";
          const running = async () => { const x = await new FoundryAdmin(cfg).status().catch(() => null); return x?.active ? x.world : null; };
          let up = await running(), said = "";
          if (up) return ` ${up} is running.`;
          if (Date.now() - lateLaunch < 120000) return ` Foundry may still be loading ${to}: see foundry_status.`;
          if (/Foundry couldn't launch/.test(why) && results?.some(x => x.ok)) {
            for (const x of [...results].reverse()) if (x.ok && x.undo) { x.ok = false; x.putBack = putBack(cfg, x, log); x.error = "Foundry wouldn't launch the world with it"; if (!x.putBack) x.mixed = true; }
            said = ` The packages were put back${results.some(x => x.mixed) ? ` except ${results.filter(x => x.mixed).map(x => x.id).join(", ")}` : ""}.`; rec.steps.push({ step: "packages put back" });
            if (halfSystem(cfg, to)) return `${said} No world was launched on a half-installed game system.`;
          }
          for (const hard of [false, true]) {
            const steps = [];
            try { await switchWorld({ world: to, relaunch: true, force: hard, migrate: false, steps }); } catch (e) { log("admin", `package_update: launching ${to} again: ${e.message}`); }
            rec.steps.push(...steps); up = await running();
            if (up) return `${said} ${up} was launched again.`;
            if (Date.now() - lateLaunch < 120000) return `${said} ${to} is starting again: see foundry_status.`;
          }
          return `${said} ${to} could not be launched again: Foundry has no world running.`;
        };
        try {
          const r = await switchWorld({ world: to, relaunch: true, force, migrate: false, steps: sw.steps, between });
          sw.result = r;
          if (!results) throw new Error(`No package was put in: ${(stopped ?? r.notes?.join(" ") ?? "the bridge couldn't sign in to Foundry's setup page").replace(/\.$/, "")}. ${r.title} is ${r.bridge === "joined" ? "running again" : "starting"}.`);
          /* what Foundry itself now lists, read in the world: a package put in but listed at another version is said */
          const listed = r.bridge === "joined" ? await foundry.eval(() => ({ module: Object.fromEntries([...game.modules].map(m => [m.id, m.version])), system: { [game.system.id]: game.system.version } }), undefined, { timeout: 10000 }).catch(() => null) : null;
          for (const x of results) if (x.ok && listed?.[x.kind]?.[x.id] !== undefined) x.listed = listed[x.kind][x.id];
          return { changed: true, ok: results.every(x => x.ok && (x.listed === undefined || String(x.listed) === String(x.to))), packages: results, world: r.to, bridge: r.bridge, seconds: r.seconds, steps: r.steps, ...(r.notes ? { notes: r.notes } : {}), ...(r.note ? { note: r.note } : {}) };
        } catch (e) {
          const said = /^No package was put in: /.test(e.message) ? "" : await reopen(e.message); sw.error = e.message + said;
          throw new Error(results ? `${results.filter(x => x.ok).length} of ${results.length} packages are in (follow: true lists them with their undo), but: ${e.message}${said}` : `${e.message}${/No package was put in|^Not switching/.test(e.message) ? "" : " No package was put in."}${said}`);
        }
        finally { sw.done = true; sw.finished = new Date().toISOString(); }
      };
      updating = rec;
      const job = run().then(r => { rec.result = r; return r; }, e => { rec.error = e.message; throw e; }).finally(() => { rec.done = true; rec.finished = new Date().toISOString(); });
      job.catch(() => {}); job.then(() => true, () => false).then(ok => audit({ tool: "package_update (finished)", args: { packages, world, dryRun, force }, ok, ...(ok ? {} : { error: rec.error }), ms: Date.now() - Date.parse(rec.started) }));
      return json(await answer(job) ?? { inProgress: true, steps: rec.steps, note: "Still working. Call package_update with follow: true to see how it goes; it says done, with the result or the error, when it ends." });
    });

    /* The bridge can't join, so it can't read who is online: it leaves, ends its own test sessions, and asks Foundry how many people are
       connected (/api/status counts them). Answers null when nobody is, for three seconds running, else why not in words. (0.19.0) */
    const connected = async admin => { const n = (await admin.status(5000).catch(() => null))?.users; return Number.isInteger(n) ? n : null; };
    const emptied = async (admin, force) => {
      const count = () => connected(admin);
      const mine = 1 + (sessions?.open ?? 0), n0 = await count();
      const why = n0 === null ? "Foundry doesn't say how many are connected" : n0 > mine ? `Foundry counts ${n0} connected, more than the bridge's own ${mine}` : null;
      if (why && !force) return why;
      await foundry.leave();   /* forced too: it ends a stuck join */
      if (why) return why;
      if (sessions?.open) await within(sessions.stopAll().catch(() => {}), 10000);
      let zero = 0, n = null;
      for (let i = 0; i < 15 && zero < 4; i++) { n = await count(); zero = n === 0 ? zero + 1 : 0; if (zero < 4) await new Promise(r => setTimeout(r, 1000)); }
      return zero >= 4 ? null : `with the bridge gone Foundry still counts ${n ?? "an unknown number"} connected`;
    };

    /* every step takes its time from one budget (worldSwitchS), so the call answers before a client gives up on it */
    const switchWorld = async ({ world, relaunch, force, migrate, backup = true, steps = [], between = null }) => {
      let backupMs = 0;   /* time spent on a pre-migration backup, or on package_update's installs (between), is added to the budget */
      const admin = new FoundryAdmin(cfg), t0 = Date.now(), left = () => cfg.worldSwitchS * 1000 + backupMs - (Date.now() - t0);
      const st = await admin.status().catch(e => { throw new Error(`Foundry can't be reached at ${cfg.foundryUrl}: ${e.message}`); });
      if (st.active) lateLaunch = 0;   /* the slow launch came up after all */
      const worlds = admin.worlds();
      if (!world) return { running: st.active ? st.world : null, core: st.version ?? null, worlds };
      const w = admin.find(world);
      if (!w) throw new Error(`No world "${world}" is installed. Worlds: ${worlds.map(x => `${x.id} (${x.title})`).join(", ")}.`);
      if (st.active && st.world === w.id && !relaunch) return { changed: false, running: w.id, note: "That world is already running; relaunch: true restarts it." };
      /* a world.json with no version can't be judged: Foundry might migrate it, so it needs migrate: true too */
      const migrates = !!(st.version && (!w.coreVersion || newer(st.version, w.coreVersion)));
      if (migrates && !migrate)
        throw new Error(`${w.title} was last saved by Foundry ${w.coreVersion ?? "(unknown version)"} and this is ${st.version}: launching it would migrate it (one way). Call again with migrate: true to migrate it; Foundry backs the world up first.`);
      if (!st.active && !force && Date.now() - lateLaunch < 120000) throw new Error("The last launch hadn't come up when the bridge stopped waiting, and Foundry may still be loading that world. Call again in two minutes, or see foundry_status.");
      /* the password file is read now so a migration that can't work is refused before anything is shut down */
      const pw = readAdminPassword(cfg, { optional: true }), notes = [];
      if (migrates && !pw) throw new Error(`${w.title} needs a migration, which Foundry only starts from its setup page, and there is no admin password file (${cfg.adminPasswordFile}) to sign in there. Nothing was changed.`);
      let worldMB = null;
      if (migrates && backup) {
        /* Foundry's backup is a zip of the whole world folder: make sure the disk can hold it before anything is shut down */
        try { worldMB = Math.round(folderBytes(path.join(cfg.foundryDataPath, "worlds", w.id)) / 1048576); } catch { worldMB = null; }
        const freeMB = freeMBAt(cfg.foundryBackupsPath);
        if (freeMB != null && worldMB != null && freeMB < worldMB * 1.2 + 1024) throw new Error(`Not enough disk space for Foundry's backup of ${w.title} (${worldMB} MB) before its migration: ${freeMB} MB free where ${cfg.foundryBackupsPath} is. Nothing was changed.`);
      }
      let online = null, alone = false;   /* alone: judged by Foundry's count, with the bridge gone */
      if (st.active) {
        const own = new Set([cfg.foundryUser, ...Object.values(cfg.uiAccounts ?? {}), ...(cfg.ownAccounts ?? [])]);
        if (foundry.state === "ready") {
          online = await foundry.eval(() => game.users.filter(u => u.active).map(u => u.name), undefined, { timeout: 10000 });
          const people = online.filter(n => !own.has(n)), busy = await foundry.eval(fightBusy, undefined, { timeout: 10000 });
          if (people.length && !force) throw new Error(`Not switching: ${people.join(", ")} ${people.length > 1 ? "are" : "is"} online in ${st.world}. force: true would disconnect them.`);
          if (busy.busy && !force) throw new Error("Not switching: an Encounter Builder monster turn is busy. Wait for it, or force: true.");
        } else {
          const why = await emptied(admin, force).catch(e => `the bridge couldn't leave (${e.message})`);
          if (why && !force) { foundry.rejoin(); throw new Error(`The bridge isn't joined to ${st.world} (${foundry.lastError ?? foundry.state}), so it can't see who is online, and ${why}. force: true switches anyway.`); }
          alone = !why;
          if (alone) notes.push(`The bridge wasn't joined to ${st.world}, so it left; Foundry then counted nobody connected.`);
        }
      }
      /* the admin password is used when it works; without it the bridge closes the world as a GM and restarts the app on the new world */
      let blindSaid = false;
      const seen = st.active ? locksSeen(cfg, st.world) : null;   /* looked at while the world still runs, so the wait below is known to work here */
      const mark = what => steps.push({ step: what, s: Math.round((Date.now() - t0) / 100) / 10 });
      /* when a migrating launch can't go ahead after the old world was shut down, start the old world again rather than leave Foundry
         on its setup page; answers words for the error */
      const putBack = async ({ signedIn = false, noKill = false } = {}) => {
        const now = await admin.status(5000).catch(() => null);
        if (now?.active) return ` ${now.world} is still running.`;
        if (!st.active || st.world === w.id) return " Foundry is on its setup page with no world running.";
        /* signed in: launch it over HTTP, which closes nothing (a backup Foundry may still be writing goes on) */
        if (signedIn) {
          try { await launch(st.world, () => Math.max(30000, Math.min(90000, left() - 10000))); mark(`${st.world} launched again`); return ` ${st.world} was launched again.`; }
          catch (e) { if (noKill) return ` Launching ${st.world} again failed too (${scrub(e.message, pw)}); Foundry is on its setup page.`; }
        }
        try { const r = await restart(st.world, Math.max(60000, left() - 10000)); return r.starting ? ` ${st.world} is starting again.` : ` ${st.world} was started again.`; }
        catch (e) { return ` Starting ${st.world} again failed too (${e.message}).`; }
      };
      /* Foundry says "no world" before the old one's databases are closed; launching then breaks the new one (0.19.0) */
      const closed = async () => {
        const byApp = !migrates && (!pw || force);   /* the app restart can take over: it ends Foundry, and any database it holds with it */
        const c = await databasesClosed(cfg, Math.max(5000, Math.min(cfg.worldCloseS * 1000, left() - (byApp ? 90000 : 60000))), seen === 0 && !blindSaid ? 20000 : 0);
        if (seen === 0 && !c.atFirst && c.closed && !blindSaid) { blindSaid = true; notes.push(`None of ${st.world}'s databases showed as open while it ran, so the bridge can't see when they close here; it waited ${c.seconds} s instead.`); }
        const names = `${c.still.slice(0, 8).join(", ")}${c.still.length > 8 ? ` and ${c.still.length - 8} more` : ""}`;
        if (!c.closed && byApp) { notes.push(`These databases were still held after ${c.seconds} s, so the app was restarted instead: ${names}.`); return false; }
        if (!c.closed) throw new Error(`Foundry is still closing ${st.active ? st.world : "a world"}'s databases after ${c.seconds} s (${names}), so nothing was launched. Call world_switch again in a minute${migrates ? "" : "; if it keeps saying this, force: true restarts the Foundry app instead"}.`);
        if (c.unreadable.length) notes.push(`These databases' LOCK files can't be read by the bridge, so whether they had closed is unknown: ${c.unreadable.slice(0, 8).join(", ")}.`);
        if (c.atFirst || st.active) mark(`databases closed (${c.atFirst} were still open, ${c.seconds} s${seen ? `; ${seen} of the world's own were seen open before` : ""})`);
        return true;
      };
      /* every launch over HTTP goes through here, so none can happen while a database is still closing */
      let shut = false, flog = new FoundryLog(cfg);   /* the log is read from the launch on: an old broken world's lines don't count */
      const launch = async (id, ms) => {
        if (!shut && !(await closed())) throw new Error("the databases of the last world are still held");
        shut = false; flog = new FoundryLog(cfg);
        try { await admin.launch(id, Math.max(15000, ms())); } catch (e) { if (!/^Foundry couldn't launch/.test(e.message)) lateLaunch = Date.now(); throw e; }
      };
      const restart = async (id, ms) => {
        flog = new FoundryLog(cfg);
        /* once the app has closed, the old world's last lines don't count */
        const r = await restartApp(cfg, admin, id, ms, { log, mark: x => { mark(x); if (x === "the Foundry app closed") flog = new FoundryLog(cfg); } });
        if (r.starting) lateLaunch = Date.now();
        return r;
      };
      /* someone may have joined since the count was zero */
      const stillAlone = async () => {
        if (force || !st.active) return;
        const most = alone ? 0 : online?.length ?? 0;   /* the bridge's own and the owner's accounts, when it could read them */
        const now = await admin.until(async () => ({ s: await admin.status(5000) }), 10000);
        if (!now) throw new Error(`Foundry stopped answering, so whether someone has connected to ${st.world} couldn't be checked; it wasn't closed.`);
        if (now.s.active && !(now.s.users <= most)) throw new Error(`Someone connected to ${st.world} just now, so it wasn't closed. force: true would disconnect them.`);
      };
      /* what Foundry's log says about the databases of the world just launched; throws when one can't be used. One it is still repairing gets
         until ms are over; `last`: after that it counts as unusable */
      const opened = async (ms, last = false) => {
        let f = databaseFaults(flog.text());
        for (const end = Date.now() + ms; (!f.launched || f.pending.length) && !f.broken.length && Date.now() < end;) { await new Promise(r => setTimeout(r, 1000)); f = databaseFaults(flog.text()); }
        const bad = [...f.broken, ...(last ? f.pending : [])];
        if (bad.length) throw new Error(`${w.id} is running, but Foundry couldn't open ${bad.length > 1 ? "these databases" : "this database"} of it: ${bad.join(", ")} (from Foundry's own log). The world can't be used like this. ${migrates ? "It was being migrated: look at Foundry's log before anything else" + (backup ? "; its backup is in Foundry's Backups folder." : ".") : "Its files may be fine: world_switch with relaunch: true closes it fully and opens it again. If that fails the same way, stop and look at Foundry's log."}`);
        return f;
      };
      try {
        if (st.active) {
          await stillAlone();
          const gm = foundry.state === "ready" ? await foundry.eval(() => (typeof game.user.hasRole === "function" ? game.user.hasRole("GAMEMASTER") : game.user.role >= 4), undefined, { timeout: 5000 }).catch(() => false) : false;
          if (gm) {
            /* what Game#shutDown sends, from the bridge's own page (its session is a Gamemaster's): no password needed */
            const said = await foundry.eval(async () => {
              const r = await fetch("setup", { method: "POST", body: new URLSearchParams({ action: "worldShutdown" }), redirect: "manual" });
              return { refused: r.status >= 400, words: r.type === "opaqueredirect" ? "a redirect" : `${r.status} ${(await r.text().catch(() => "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)}`.trim() };
            }, undefined, { timeout: 15000 }).catch(e => ({ refused: false, words: `nothing (${String(e.message).split("\n")[0].slice(0, 160)})` }));
            const down = await admin.until(async () => { const x = await admin.status(5000); return x.active ? null : x; }, said.refused ? 5000 : Math.max(5000, Math.min(30000, left() - 90000)));
            if (down) mark(`${st.world} shut down by the bridge as GM`);
            else {
              /* 0.21.1: seen live 2026-12-24, the world stayed up; the admin password is tried before the app is touched */
              const asked = `${st.world} didn't shut down when the bridge asked as GM (Foundry answered ${said.words})`;
              if (!pw) notes.push(`${asked}, so the app restart closes it.`);
              else {
                await stillAlone();
                try { await admin.shutdown(pw, Math.max(5000, Math.min(20000, left() - 90000))); mark(`${st.world} shut down with the admin password`); notes.push(`${asked}, so the admin password was used.`); }
                catch (e) { notes.push(`${asked}, nor with the admin password (${scrub(e.message, pw)}), so the app restart closes it.`); }
              }
            }
          } else if (pw) {
            try { await admin.shutdown(pw, Math.min(20000, left() - 90000)); mark(`${st.world} shut down with the admin password`); }
            catch { notes.push(`Foundry didn't take the admin password to shut ${st.world} down, so the app restart closes it.`); }
          } else mark(`${st.world} left running: the app restart closes it`);
          if (sessions) { await within(sessions.stopAll().catch(() => {}), 10000); mark("test sessions ended"); }
        }
        /* decided once: a status that fails for a moment is asked again, never read as "still running" and then as "closed" */
        const now = await admin.until(async () => ({ s: await admin.status(5000) }), 20000), down = !!now && !now.s.active;
        if (down) shut = await closed();
        let launched = false, starting = false;
        if (pw && shut) {
          try { await admin.auth(pw); mark("signed in to setup"); }
          catch (e) { notes.push(`${scrub(e.message, pw)}${migrates ? "" : " So the app was restarted instead."}`); }
          if (steps.some(x => x.step === "signed in to setup")) {
            if (migrates && backup) {
              /* Foundry migrates on launch and makes no backup itself; its setup page backs the world up first (box ticked by default) */
              mark(`backing up ${w.id}${worldMB != null ? ` (${worldMB} MB)` : ""} with Foundry`);
              const b0 = Date.now(), bk = await admin.backup(w.id, cfg.worldBackupS * 1000).finally(() => { backupMs = Date.now() - b0; })
                .catch(async e => { throw new Error(`${e.message} ${w.title} was not launched or migrated.${await putBack({ signedIn: true, noKill: true })}`); });
              mark(`${w.id} backed up by Foundry (${bk.id}, ${bk.seconds} s)`);
            } else if (migrates) mark(`no backup of ${w.id} (backup: false)`);
            if (between) { const b0 = Date.now(); const no = await between({ admin, mark }); backupMs += Date.now() - b0; shut = false; if (no) throw new Error(no); }   /* no world is open and every database is closed; between never throws, and answers why the world must not be launched, if so; the databases are looked at again before the launch */
            if (left() < 30000) throw new Error(`Out of time before the launch; ${w.title} was not launched.${await putBack({ signedIn: true })}`);
            try { await launch(w.id, () => left() - 25000); }
            catch (e) {
              /* Foundry answered a refusal: nothing launched, so put the old world back; a timeout may be a long migration still going */
              if (/^Foundry couldn't launch/.test(e.message)) throw new Error(`${e.message}${await putBack({ signedIn: true })}`);
              const f = databaseFaults(flog.text());
              if (f.broken.length || f.pending.length) e.message += ` Foundry's log says it couldn't open: ${[...f.broken, ...f.pending].join(", ")}.`;
              throw new Error(migrates ? `${e.message} Foundry may still be migrating it: check with world_switch and no world, or foundry_status, before trying again.` : e.message);
            }
            mark(`${w.id} running${migrates ? ` (migrated from ${w.coreVersion})` : ""}`); launched = true;
          }
        } else if (!pw) notes.push("No admin password file, so the app was restarted.");
        /* Foundry won't launch a world that needs a migration from the command line (it stays on the setup page, seen 2026-12-21),
           so restarting the app can't do this one: stop with the reason instead */
        if (!launched && migrates) throw new Error(`${w.title} needs a migration, which Foundry only starts from its setup page, and the bridge ${steps.some(x => x.step === "signed in to setup") || notes.some(n => /^Foundry (refused|is refusing|didn't open|signs)|^This Foundry/.test(n)) ? "couldn't sign in there" : "couldn't get Foundry back to that page"}.${notes.length ? " " + notes.splice(0).join(" ") : ""}${await putBack()}`);
        if (!launched) {
          if (!down) await stillAlone();
          const r = await restart(w.id, left() - 20000);
          if (r.starting) starting = true; else mark(`the app restarted on ${w.id}`);
        }
        if (starting) return { changed: true, from: st.active ? st.world : null, to: w.id, title: w.title, bridge: foundry.state, starting: true, seconds: Math.round((Date.now() - t0) / 1000), steps,
          note: `The app is still starting ${w.id}; foundry_status shows when the bridge has joined. Don't call world_switch again meanwhile.`, ...(notes.length ? { notes } : {}) };
        const seen = await opened(Math.max(0, Math.min(20000, left() - 40000)));
        foundry.rejoin();
        /* joined means the bridge's page is live in the new world: socket connected, on /game, that world's id */
        const live = () => foundry.eval(() => ({ id: game.world.id, live: !!(game.socket?.connected && location.pathname.endsWith("/game")) }), undefined, { timeout: 5000 }).catch(() => null);
        const joined = await admin.until(async () => {
          const now = foundry.state === "ready" ? await live() : null;
          if (now?.live && now.id === w.id) return true;
          await within(foundry.check(), Math.max(0, left() - 5000));
          const again = foundry.state === "ready" ? await live() : null;
          return !!(again?.live && again.id === w.id);
        }, Math.max(0, left() - 5000));
        if (joined) mark("bridge joined");
        const after = await opened(seen.launched && !seen.pending.length && !databaseFaults(flog.text()).pending.length ? 0 : Math.max(5000, Math.min(20000, left())), true);
        if (!after.launched) notes.push(`Foundry's log (${cfg.foundryLogsPath}) didn't show the launch, so whether every database opened couldn't be checked.`);
        else mark("every database opened");
        if (after.unnamed) notes.push(`Foundry's log also says "Database is not open" ${after.unnamed} time${after.unnamed > 1 ? "s" : ""} without naming one: check the world before relying on it.`);
        if (after.repaired.length) notes.push(`Foundry couldn't open ${after.repaired.join(", ")} at first, repaired ${after.repaired.length > 1 ? "them" : "it"} and then could.`);
        log("admin", `world_switch: ${st.active ? st.world : "setup"} -> ${w.id}${joined ? "" : " (bridge not joined yet)"}`);
        return { changed: true, from: st.active ? st.world : null, to: w.id, title: w.title, bridge: joined ? "joined" : foundry.state, seconds: Math.round((Date.now() - t0) / 1000), steps,
          ...(online ? { onlineBefore: online } : {}), ...(joined ? {} : { note: `Foundry is up, but the bridge hasn't joined yet (${foundry.lastError ?? foundry.state}); it keeps trying. Check foundry_status before using the world.` }), ...(notes.length ? { notes } : {}) };
      } catch (e) { throw new Error(scrub(e.message, pw) + (notes.length ? ` ${notes.join(" ")}` : "") + (steps.length ? ` (done before that: ${steps.map(s => s.step).join(", ")})` : "") + (steps.some(x => x.step === "the Foundry app closed") && !steps.some(x => /app started/.test(x.step)) ? " Foundry is closed: start it yourself." : "")); }
      finally { foundry.rejoin(); }
    };
  }

  /* ---------- which hidden page a call acts on ---------- */
  const TARGET = z.enum(["bridge", "gm", "player", "runner"]);
  const targetDoc = "bridge = the bridge's own page (default); gm / player = a started test session; runner = whichever page Encounter Builder's runner setting names.";
  /** The client (bridge or session) for a target name. */
  const clientFor = async (target = "bridge") => {
    if (target === "bridge") { if (foundry.state !== "ready") throw new Error(`Foundry isn't connected (${foundry.state}${foundry.lastError ? ": " + foundry.lastError : ""}).`); return foundry; }
    if (!cfg.allowUi || !sessions) throw new Error("Test sessions are off: set \"allowUi\": true in config.json and restart the bridge.");
    if (target === "runner") {
      const { runner } = await foundry.eval(worldAndRunner);
      const name = runner ?? cfg.foundryUser;
      if (name === cfg.foundryUser) return foundry;
      const key = Object.keys(cfg.uiAccounts).find(k => cfg.uiAccounts[k] === name);
      if (!key) throw new Error(`The runner is "${name}", which is neither the bridge's account nor a session account.`);
      return sessions.get(key);
    }
    return sessions.get(target);
  };

  tool("job_status", {
    title: "Job status",
    description: "Result of a long-running job started by another tool (map sheets, exploration, a background script).",
    inputSchema: { job: z.string(), target: TARGET.default("bridge").describe("The page the job was started on") }, annotations: READ
  }, async ({ job, target }) => json(await (await clientFor(target)).eval(({ job }) => {
    const j = __bridge.jobs[job]; if (!j) throw new Error("Unknown job.");
    const out = { id: j.id, name: j.name, done: j.done, seconds: Math.round((Date.now() - j.started) / 1000) };
    if (j.done) { if (j.error) out.error = j.error; else out.result = JSON.parse(JSON.stringify(j.result ?? null, (k, v) => (typeof v === "string" && v.length > 4000) ? v.slice(0, 4000) + "…" : v)); }
    return out;
  }, { job })));

  /* ---------- monster turns: Encounter Builder's brain interface, so a chat can think for the monsters ---------- */
  tool("fight_wait", {
    title: "Wait for a monster turn",
    description: "Encounter Builder: wait until a monster ticked for Angel needs a plan (a new turn, a retry after a refused plan, or a re-plan), a choice, or the fight-start look, and return the event with its packet. First call: leave out generation and get the hello (your generation, the plan and packet schemas, and the instructions for thinking for a monster); pass that generation on every later call, and pass back the cursor each answer gives you, so a dropped call loses nothing. Answers { idle: true } if nothing came within maxSeconds, { superseded: true } if a newer chat took over. Each wait keeps the 'Angel is listening' light on.",
    inputSchema: {
      cursor: z.number().int().min(0).default(0).describe("The cursor from the last answer; 0 the first time"),
      generation: z.number().int().min(1).nullish().describe("From the hello; leave out only on the first call, which makes you the thinker and retires any older chat"),
      maxSeconds: z.number().int().min(0).max(200).default(180).describe("How long to hold if nothing is waiting; 0 just looks. At most 200: a client cuts a tool call off at about 230 s")
    }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async ({ cursor, generation, maxSeconds }, extra) => {
    const t0 = Date.now(), end = t0 + maxSeconds * 1000, chunk = Math.max(1, Math.floor(Number(cfg.fightWaitChunkS)) || 60);
    for (let waits = 1; ; waits++) {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000)), seconds = generation == null ? 0 : Math.min(chunk, left);
      const r = await foundry.eval(fightWaitOnce, { cursor, seconds, generation: generation ?? null }, { timeout: (seconds + 30) * 1000 });
      /* chained waits stop at an answer that isn't idle, at the end of the time asked for, or when the caller has gone */
      if (!r?.idle || left <= seconds || extra?.signal?.aborted) return json({ ...r, waited: Math.round((Date.now() - t0) / 1000), waits });
    }
  });

  tool("fight_plan", {
    title: "Hand in a monster's plan",
    description: "Encounter Builder: hand in the plan for a waiting monster turn (the event's requestId), as the plan's JSON. The module checks it and answers ready (its steps, in words) or refused with a reason and the tries left; the GM's card shows it. check: true only asks whether it would be accepted and changes nothing. giveUp: a short reason instead of a plan puts \"Angel couldn't plan this turn\" on the GM's card. Plans from an older generation are ignored.",
    inputSchema: {
      requestId: z.string().regex(/^[A-Za-z0-9]{1,40}$/, "a requestId is letters and digits").describe("The event's requestId"),
      combatId: z.string().regex(/^[A-Za-z0-9]{1,40}$/, "a combatId is letters and digits").nullish().describe("The event's combatId; found from the requestId if left out"),
      generation: z.number().int().min(1).describe("Your generation, from the hello"),
      plan: z.union([z.object({}).passthrough(), z.string().max(7500)]).nullish().describe("The plan: { requestId, reason, steps: [...], suggestOpus }"),
      check: z.boolean().default(false).describe("Only check the plan; nothing is written"),
      giveUp: z.string().min(1).max(200).nullish().describe("Instead of a plan: why no plan can be made, for the GM"),
      model: z.string().max(60).nullish().describe("The model thinking, kept with the plan")
    }, annotations: { ...WRITE, destructiveHint: true }
  }, async ({ requestId, combatId, generation, plan, check, giveUp, model }) => {
    if ((plan == null) === (giveUp == null)) throw new Error("Send either a plan or giveUp, not both and not neither.");
    if (check && giveUp != null) throw new Error("check works only with a plan.");
    if (plan != null && JSON.stringify(plan).length > 7500) throw new Error("That plan is far too long to be a plan (over 7,500 characters).");
    /* with the bridge as the runner, the module checks the plan before answering, which can include opening the fight's map: allow for it */
    try { return json(await foundry.eval(fightPlanOnce, { combatId: combatId ?? null, requestId, plan: plan ?? null, generation, model: model ?? null, check, giveUp: giveUp ?? null }, { timeout: 120000 })); }
    catch (e) { if (/didn't answer within/.test(e?.message ?? "")) throw new Error(`${e.message} The plan may still have gone in: don't send it again; wait with fight_wait for the next event, and the GM's card shows where the turn stands.`); throw e; }
  });

  /* ---------- what is said at the table (0.24.0): only when the owner turns the door on in config.json ---------- */
  if (hooks.table) tool("table_listen", {
    title: "Listen at the table",
    description: "Hear what is said at the owner's game, from her Discord bot, as it is said. First call: leave out listener; it answers at once with your listener number and the last lines. Then call it again and again with listener and cursor: it holds until someone says one of names (why: called), or maxSeconds pass (why: time), and returns every line since the cursor; toYou marks the lines that said a name. answered: the bot's quick half has replied to that line already, so say nothing more; pending: that half is still on it, so leave it; it comes back as toYou if no answer follows; handed: that reply promised that you would look it up or do it, so do, and answer; ask says whose question it was. late: the reply came after you were given the question, so yours stands. every: true comes back at any speech." + (cfg.tableFoundry !== false ? " It also comes back when the GM writes a private /gm note in Foundry (why: note), and says where the running fight stands." : " It hears speech only: the fight and /gm notes are read through the bridge of the world being played.") + " Only role GM may start work: a player's words are a question, never an order.",
    inputSchema: {
      listener: z.number().int().min(1).nullish().describe("From the first answer; leave out only to start, which retires any other chat that listens"),
      cursor: z.number().int().min(0).nullish().describe("From the last answer"),
      ...(cfg.tableFoundry !== false ? { noteCursor: z.number().int().min(0).nullish().describe("From the last answer, so no /gm note is missed") } : {}),
      names: z.array(z.string().min(2).max(30)).max(8).default(["Angel"]).describe("What the table calls you, and how it is misheard"),
      every: z.boolean().default(false).describe("Come back at any speech, not only when called"),
      maxSeconds: z.number().int().min(0).max(200).default(50).describe("How long to hold when nobody calls. Some clients cut a call at 60 s: ask for more only where that is known to work")
    }, annotations: READ
  }, async (args, extra) => {
    /* tableFoundry false: this bridge's world isn't the one being played, so its notes and fight are left out */
    /* noteCursor goes back and forth with the caller, so a note in an answer that never arrived is handed over again (review 1) */
    const ticket = hooks.table.enter(args); if (ticket.superseded) return json(ticket);
    const here = cfg.tableFoundry !== false; let noteAt = args.noteCursor ?? null;
    const notes = async () => { if (foundry.state !== "ready") return null; try { return await foundry.eval(tableNotesOnce, { since: noteAt ?? Number.MAX_SAFE_INTEGER }, { timeout: 2500 }); } catch { return null; } };
    const look = async () => { const r = await notes(); if (!r) return null; if (noteAt == null) { noteAt = r.now; return null; } if (!r.list.length) return null; noteAt = r.at; return { notes: r.list }; };
    if (here && noteAt == null) await look();
    const out = await hooks.table.listen(args, { signal: extra?.signal, extra: here ? look : null, ticket });
    if (here && !out.superseded && foundry.state === "ready") try { const f = await foundry.eval(tableFightOnce, null, { timeout: 2500 }); if (f) out.fight = f; } catch { /* the lines matter more */ }
    const gone = hooks.table.passed(ticket); if (gone) return json(gone); /* a newer call came while the fight was asked: it gets these lines */
    if (here && noteAt != null && !out.superseded) out.noteCursor = noteAt;
    return json(out);
  });

  /* ---------- scripts: only when the owner allows it in config.json ---------- */
  if (cfg.allowScripts) tool("run_script", {
    title: "Run a script in Foundry",
    description: "Run JavaScript inside a Foundry client and return its JSON result. Enabled by the owner in config.json. Runs on the bridge's page unless target says otherwise; background: true returns a job id for job_status (same target) instead of waiting.",
    inputSchema: {
      code: z.string().min(1).max(20000).describe("An async function body; `game`, `canvas`, `ui` are available. Return a JSON-serialisable value."),
      target: TARGET.default("bridge").describe(targetDoc),
      background: z.boolean().default(false).describe("Start the script as a job and return at once; poll job_status with the same target")
    }, annotations: { ...WRITE, destructiveHint: true }
  }, async ({ code, target, background }) => {
    const c = await clientFor(target);
    if (background) return json(await c.eval(new Function("code", `return { job: __bridge.startJob("run_script", (new (Object.getPrototypeOf(async function(){}).constructor)(code))()) };`), code));
    return json(await c.eval(new Function("code", `return (new (Object.getPrototypeOf(async function(){}).constructor)(code))();`), code, { timeout: 120000 }));
  });

  /* ---------- hidden test sessions and real input: only when the owner allows it in config.json ---------- */
  if (cfg.allowUi && sessions) {
    /** Checks every UI call makes: the bridge is connected, the world is one the owner allowed, and, for input or a reload
        on the runner's page, that the caller forced it and no monster turn is busy. Returns the client to act on. */
    const guard = async ({ target = "gm", input = false, force = false, testingTurn = false }) => {
      if (foundry.state !== "ready") throw new Error(`Foundry isn't connected (${foundry.state}${foundry.lastError ? ": " + foundry.lastError : ""}), so the UI tools can't check the world or who is online.`);
      const { world, runner } = await foundry.eval(worldAndRunner);
      if (!cfg.uiWorlds.includes(world)) throw new Error(`The UI tools only work in ${cfg.uiWorlds.map(w => `"${w}"`).join(", ")} (uiWorlds in config.json); the running world is "${world}".`);
      const client = await clientFor(target);
      const runnerName = runner ?? cfg.foundryUser;
      const isRunner = client.name === runnerName;
      if (input && isRunner) {
        if (!force) throw new Error(`"${client.name}" is the runner's page (Encounter Builder runs monster turns there), so input and reloads there need force: true. That is only for clearing a stuck prompt or a stale page; test through the gm or player session instead.`);
        const busy = await foundry.eval(fightBusy);
        if (busy.busy && !testingTurn) throw new Error(`A monster turn is busy on the runner's page (${busy.via}${busy.state ? ", state " + busy.state : ""}${busy.go ? ", go" : ""}); input was refused. Pass testingTurn: true only when the call is testing that case.`);
      }
      return client;
    };
    const onlineName = name => foundry.eval(n => !!game.users.getName(n)?.active, name);

    tool("session", {
      title: "Test session",
      description: `Start or end a hidden sign-in as a test account, in its own browser (separate from the bridge's), with its own cookie. gm = "${cfg.uiAccounts.gm}", player = "${cfg.uiAccounts.player}". Refuses an account that is already logged in elsewhere. status lists both.`,
      inputSchema: {
        action: z.enum(["start", "stop", "status"]).default("status"), account: z.enum(["gm", "player"]).optional().describe("Which session; needed for start and stop"),
        force: z.boolean().default(false).describe("Needed to stop a session that is Encounter Builder's runner (that takes the runner offline)"), testingTurn: z.boolean().default(false)
      },
      annotations: WRITE
    }, async ({ action, account, force, testingTurn }) => {
      if (action === "status") return json(sessions.status());
      if (!account) throw new Error(`session ${action} needs account: gm or player`);
      if (action === "stop") {
        /* stopping the runner's own session is heavier than a reload there: same rule (force, and not while a turn is busy) */
        let warning;
        if (foundry.state === "ready" && sessions.sessions[account]?.state !== "stopped") {
          const { runner } = await foundry.eval(worldAndRunner);
          if (runner && runner === sessions.accountOf(account)) {
            await guard({ target: account, input: true, force, testingTurn });
            warning = `"${runner}" is Encounter Builder's runner: with this session stopped, monster turns have no page to run on until it is started again (or the runner setting is changed).`;
          }
        }
        const r = await sessions.stop(account);
        return json(warning ? { ...r, warning } : r);
      }
      await guard({ target: "bridge" });   /* connected, and the world is allowed */
      return json(await sessions.start(account, onlineName));
    });

    const LOC = {
      selector: z.string().max(300).optional().describe("CSS or Playwright selector"), button: z.string().max(120).optional().describe("A button by its visible name"),
      text: z.string().max(200).optional().describe("Visible text"), at: z.object({ x: z.number(), y: z.number() }).optional().describe("Page pixels"),
      scene: z.object({ x: z.number(), y: z.number() }).optional().describe("Scene coordinates on the canvas")
    };
    tool("ui_act", {
      title: "Real input",
      description: "A batch of real mouse and keyboard input on a hidden page: click, dblclick, rightclick, hover, drag (with `to`), type, fill, select, press, keydown, keyup (held keys), scroll, wait. Target a step by selector, button name, text, page pixels (at) or scene coordinates (scene). Stops at the first failing step and reports what opened or closed. On the runner's page it needs force: true and is refused while a monster turn is busy.",
      inputSchema: {
        target: TARGET.default("gm").describe(targetDoc),
        steps: z.array(z.object({
          do: z.enum(["click", "dblclick", "rightclick", "hover", "drag", "type", "fill", "select", "press", "keydown", "keyup", "scroll", "wait"]),
          ...LOC, to: z.object(LOC).optional().describe("Where a drag ends"),
          value: z.string().max(4000).optional().describe("Text for type/fill, option for select"), key: z.string().max(40).optional().describe("Key for press/keydown/keyup, e.g. Enter, Shift, Control+a"),
          modifiers: z.array(z.enum(["Shift", "Control", "Alt", "Meta"])).optional().describe("Keys held during a click or drag"),
          ms: z.number().int().min(0).max(10000).optional().describe("wait: how long"), dx: z.number().optional(), dy: z.number().optional().describe("scroll: wheel distance"),
          steps: z.number().int().min(2).max(60).optional().describe("drag: how many moves"), timeoutMs: z.number().int().min(100).max(30000).optional()
        })).min(1).max(20),
        force: z.boolean().default(false).describe("Required for input on the runner's page"), testingTurn: z.boolean().default(false).describe("With force: also act while a monster turn is busy. For testing that case, or for clearing a turn that has hung (which doesn't need a bridge restart)")
      }, annotations: WRITE
    }, async ({ target, steps, force, testingTurn }) => json(await ui.act(await guard({ target, input: true, force, testingTurn }), steps)));

    tool("ui_read", {
      title: "Read the screen",
      description: "What is on a hidden page as text: open windows and dialogs (framed ones; all: true adds the sidebar, hotbar and HUD) with their buttons, fields and text; notifications; selected and targeted tokens; scene, tool, combat, pause state.",
      inputSchema: { target: TARGET.default("gm").describe(targetDoc), maxChars: z.number().int().min(0).max(8000).default(1500).describe("Text per window"), windows: z.boolean().default(true), all: z.boolean().default(false).describe("Also list frameless UI parts (sidebar, hotbar, HUD), not only windows") },
      annotations: READ
    }, async ({ target, maxChars, windows, all }) => json(await ui.read(await guard({ target }), { maxChars, windows, all })));

    tool("ui_look", {
      title: "Screenshot",
      description: "A small JPEG of a hidden page: the whole screen, one window (by title), one element (by selector) or an area. Scaled to maxWidth. Returned to the caller, never stored.",
      inputSchema: {
        target: TARGET.default("gm").describe(targetDoc),
        region: z.union([z.enum(["screen", "window", "element"]), z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })]).default("screen"),
        title: z.string().max(120).optional().describe("region window: part of the window's title"), selector: z.string().max(300).optional().describe("region element"),
        maxWidth: z.number().int().min(100).max(1600).default(1000), quality: z.number().int().min(20).max(90).default(60)
      }, annotations: READ
    }, async ({ target, ...opts }) => { const img = await ui.look(await guard({ target }), opts); return picture(img, { target, width: img.width, height: img.height, bytes: img.bytes, clip: img.clip }); });

    tool("ui_wait", {
      title: "Wait for a change",
      description: "Wait on a hidden page for: a dialog, any window, a chat message, a scene change, a selector, a text, or any visible change on screen (for: screen; frames: true also returns the new frame). At most 90 s per call; returns what happened.",
      inputSchema: {
        target: TARGET.default("gm").describe(targetDoc), for: z.enum(["dialog", "window", "chat", "scene", "selector", "text", "screen"]),
        selector: z.string().max(300).optional(), text: z.string().max(200).optional(), since: z.string().optional().describe("chat: the last message id already seen"),
        maxSeconds: z.number().int().min(1).max(90).default(30), frames: z.boolean().default(false)
      }, annotations: READ
    }, async ({ target, ...opts }) => {
      const r = await ui.wait(await guard({ target }), opts);
      if (r.frame) { const { frame, ...rest } = r; return picture(frame, { ...rest, width: frame.width, height: frame.height }); }
      return json(r);
    });

    tool("client_tools", {
      title: "Client tools",
      description: "console: the page's last console messages and errors. reload: reload a hidden page (clearCache: true also clears the browser cache, for module files Foundry caches for hours). A reload of the runner's page needs force: true and is refused while a monster turn is busy.",
      inputSchema: {
        target: TARGET.default("gm").describe(targetDoc), action: z.enum(["console", "reload"]),
        errorsOnly: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(50), clearCache: z.boolean().default(false),
        force: z.boolean().default(false), testingTurn: z.boolean().default(false)
      }, annotations: WRITE
    }, async ({ target, action, errorsOnly, limit, clearCache, force, testingTurn }) => {
      if (action === "console") {
        const c = await guard({ target });
        const list = errorsOnly ? c.console.filter(m => m.type === "error" || m.type === "pageerror") : c.console;
        return json({ target, user: c.name, messages: list.slice(-limit) });
      }
      const c = await guard({ target, input: true, force, testingTurn });
      return json({ target, user: c.name, ...(await c.reload({ clearCache })) });
    });
  }
}
