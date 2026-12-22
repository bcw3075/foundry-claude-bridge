/* The painter (0.6.0; 0.6.1: no daily dollar cap, the GM's hourly grant): paints floors for Angel's Map Generator with the owner's own Google image key, so the key never reaches a browser.
   The module photographs a floor of its 3D model on a GM's page and puts an ask on the scene's flag; every paintPollS seconds the painter reads the
   oldest ask on the bridge's own page (a read that writes nothing), fetches the photograph from Foundry on this machine, sends it with the module's
   prompt to Google's image model, writes the picture into the module's folder of that world on this machine's disk (the bridge's page can't upload),
   and hands the path back through the module's answer, which makes it the floor's picture.
   The key is read from paintKeyFile at the moment of each call: never logged, audited, returned, sent to Foundry or anywhere but Google. With no key
   file every ask is answered "no key" in words. A refused key or a billing problem is answered with Google's words. paintMaxPerHour guards against
   a loop; a GM's grant from the module (the ask's `grant`, `{ id, extra }`) adds up to paintMaxGrant for one hour from when the painter first sees it.
   0.14.0: the cost of each answer is read from Google's usage (input, thinking and image tokens, paintTokenPrices), the flat price only when an
   answer has none; an optional daily dollar ceiling (paintMaxDollarsPerDay, off by default, the owner's config only); thinking is set
   (paintThinking, minimal); a failed try is counted against the hour but not charged; asks marked `batch` go to Google's Batch at half price.
   0.15.0: an ask may name its model (`model`, one of paintModelsAllowed, else paintModel is used and the answer says so) and a mask (`mask`, a PNG
   in the module's folder) on a model of paintMaskModels: sent as the base image, the mask and the prompt; a masked ask never goes to Batch.
   0.16.0: the draft painter: an ask whose `model` is draftModel waits here for the helper on the owner's PC, which fetches it through the door
   in src/draft.mjs and sends the painting back; it never reads the Google key, calls Google, or counts against the hour, the day or the spend. */
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { ROOT } from "./config.mjs";
import { helperKey, cleanWhy } from "./draft.mjs";

const MODULE = "angel-map-generator";

/* ---------- in-page functions (self-contained: they are serialised into the bridge's page) ---------- */
function paintPendingIn({ skip }) {
  const m = game.modules.get("angel-map-generator");
  if (!m?.active || typeof m.api?.paint?.pending !== "function") return { module: false };
  return { module: true, ask: m.api.paint.pending(skip, { kinds: ["paint", "look"] }) };
}
/* 0.8.0: the look's answer (a painting judged against the photograph by a vision model) goes to the module's lookAnswer */
async function lookAnswerIn({ sceneId, seq, result }) {
  const p = game.modules.get("angel-map-generator")?.api?.paint;
  if (typeof p?.lookAnswer !== "function") throw new Error("Angel's Map Generator can't take a look.");
  return p.lookAnswer(sceneId, seq, result);
}
/* 0.16.0: tells the module how the draft painter on the PC stands; the module's function may not exist yet (it is fine when it doesn't) */
function draftSeenIn({ state, round, at, vote }) {
  try { game.modules.get("angel-map-generator")?.api?.paint?.draft?.seen?.({ state, round, at, ...(vote ? { vote: true } : {}) }); } catch { /* an older module */ }
  return true;
}
async function paintAnswerIn({ sceneId, seq, result }) {
  const p = game.modules.get("angel-map-generator")?.api?.paint;
  if (typeof p?.answer !== "function") throw new Error("Angel's Map Generator can't take a painting.");
  return p.answer(sceneId, seq, result);
}

/* ---------- pure helpers (exported for the tests) ---------- */
/** The key from its file, or null. Read only when a call needs it. */
export function readKey(file) {
  let k; try { k = fs.readFileSync(path.resolve(ROOT, file), "utf8").trim(); } catch { return null; }
  return /^[\x21-\x7e]{10,200}$/.test(k) ? k : null;   /* one printable word: anything else (two lines, a stray CR) would make the request throw with the header in its words */
}
/** Words with the key taken out, whatever shape it has. */
export function scrubKey(words, key) { let w = String(words ?? ""); if (key) w = w.split(key).join("[key]"); return w.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]"); }
/** The picture in an answer from the image API: the last image block of the model's output (Interactions API), or of the older
    generateContent shape. `{ data, mime }` or null. */
export function imageOf(json) {
  let found = null;
  const take = (data, mime) => { if (typeof data === "string" && data.length > 100) found = { data, mime: mime || "image/png" }; };
  if (json?.output_image?.data) take(json.output_image.data, json.output_image.mime_type);
  for (const step of json?.steps ?? []) if (step?.type === "model_output") for (const c of step.content ?? []) if (c?.type === "image") take(c.data, c.mime_type);
  for (const o of json?.outputs ?? []) if (o?.type === "image") take(o.data, o.mime_type);
  for (const cand of json?.candidates ?? []) for (const part of cand?.content?.parts ?? []) { const d = part.inlineData ?? part.inline_data; if (d) take(d.data, d.mimeType ?? d.mime_type); }
  return found;
}
/** The text of an answer from a text model (Interactions API: the model_output steps' text blocks; or the older shape), or "". */
export function textOf(json) {
  const out = [];
  for (const step of json?.steps ?? []) if (step?.type === "model_output") for (const c of step.content ?? []) if (c?.type === "text" && typeof c.text === "string") out.push(c.text);
  if (!out.length && typeof json?.output_text === "string") out.push(json.output_text);
  for (const cand of json?.candidates ?? []) for (const part of cand?.content?.parts ?? []) if (typeof part?.text === "string" && !part.thought) out.push(part.text);
  return out.join("\n").trim();
}
/** The dollars a look cost, from lookPrices (per model: dollars per million tokens in and out, thinking counted as out) and the answer's usage. */
export function lookCost(prices, model, usage) {
  const p = prices?.[model] ?? {}, u = usage ?? {};
  return +(((+u.total_input_tokens || 0) * (+p.in || 0) + ((+u.total_output_tokens || 0) + (+u.total_thought_tokens || 0)) * (+p.out || 0)) / 1e6).toFixed(5);
}
/** Google's error words, without anything that looks like a key. */
export function errorWords(status, json, text) {
  const msg = json?.error?.message ?? json?.message ?? String(text ?? "").slice(0, 300);
  return `Google answered ${status}: ${String(msg).replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").slice(0, 300)}`;
}
/** How many more paintings a GM's grant allows now: its `extra` (at most `max`) for an hour from when this painter first saw its id
    (`seen`: id -> time, kept by the caller). 0 for no grant, a malformed one, or one past its hour. */
export function grantExtra(grant, seen, max, now = Date.now(), { peek = false } = {}) {
  if (!grant || typeof grant.id !== "string" || !/^[\w.-]{1,40}$/.test(grant.id)) return 0;
  const extra = Math.floor(+grant.extra); if (!(extra > 0)) return 0;
  for (const [id, t] of seen) if (now - t > 2 * 3600e3) seen.delete(id);   /* old grants are forgotten; one past its hour is never live again anyway */
  if (!seen.has(grant.id)) { if (peek) return Math.min(extra, Math.max(0, +max || 0)); seen.set(grant.id, now); }
  return now - seen.get(grant.id) < 3600e3 ? Math.min(extra, Math.max(0, +max || 0)) : 0;
}
/** The day an instant falls on, by the server's own clock (her time zone): "YYYY-MM-DD". */
export function dayOf(t = Date.now()) { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
/** Token counts from an answer's usage, in either shape: the Interactions API's `usage` (total_input_tokens, total_output_tokens,
    total_thought_tokens, output_tokens_by_modality) or generateContent's `usageMetadata` (promptTokenCount, candidatesTokenCount,
    thoughtsTokenCount, candidatesTokensDetails). `{ input, thought, image, text }`, or null when the answer has no usage. Output with no
    breakdown by kind is counted as image (an image model's text output is a few words). */
export function tokensOf(json) {
  const t = tokensRaw(json); return t && (t.input || t.thought || t.image || t.text) ? t : null;   /* a usage block with none of the counts we know: the flat price, not $0 */
}
function tokensRaw(json) {
  const u = json?.usage, m = json?.usageMetadata ?? json?.usage_metadata;
  const byMod = list => { let image = 0, text = 0, any = false; for (const x of Array.isArray(list) ? list : []) { const n = +(x?.tokens ?? x?.tokenCount ?? x?.token_count) || 0; any = true; if (/image/i.test(String(x?.modality ?? ""))) image += n; else text += n; } return any ? { image, text } : null; };
  if (u && typeof u === "object") {
    const out = +u.total_output_tokens || 0, mod = byMod(u.output_tokens_by_modality);
    return { input: +u.total_input_tokens || 0, thought: +u.total_thought_tokens || 0, ...(mod ?? { image: out, text: 0 }) };
  }
  if (m && typeof m === "object") {
    const out = +(m.candidatesTokenCount ?? m.candidates_token_count) || 0, mod = byMod(m.candidatesTokensDetails ?? m.candidates_tokens_details);
    return { input: +(m.promptTokenCount ?? m.prompt_token_count) || 0, thought: +(m.thoughtsTokenCount ?? m.thoughts_token_count) || 0, ...(mod ?? { image: out, text: 0 }) };
  }
  return null;
}
/** The dollars an answer really cost, from its token counts and paintTokenPrices (per model: `in`, `out` for text and thinking, `image`),
    times `factor` (Batch's discount). null when the model has no token prices or the answer no usage: the caller falls back to the flat price. */
export function usageCost(prices, model, tokens, factor = 1) {
  const p = prices?.[model]; if (!p || !tokens) return null;
  return +((((tokens.input || 0) * (+p.in || 0) + ((tokens.thought || 0) + (tokens.text || 0)) * (+p.out || 0) + (tokens.image || 0) * (+p.image || 0)) / 1e6) * factor).toFixed(5);
}
/** The thinking level for a painting: the ask's, if it names one Google takes, else the config's. */
export function thinkingOf(cfg, ask) { const ok = ["minimal", "medium", "high"]; return ok.includes(ask?.thinking) ? ask.thinking : ok.includes(cfg?.paintThinking) ? cfg.paintThinking : null; }
/** The answer to one request of a Batch job (generateContent): `{ response }` or `{ error }`, wherever Google put it
    (dest.inlinedResponses, response.inlinedResponses.inlinedResponses, ...). null while there is none. */
export function batchResultOf(op) {
  const seen = new Set(); let found = null;
  const walk = (o, depth) => { if (found || !o || typeof o !== "object" || depth > 8 || seen.has(o)) return; seen.add(o);
    if (Array.isArray(o.inlinedResponses ?? o.inlined_responses)) { const r = (o.inlinedResponses ?? o.inlined_responses)[0]; if (r && (r.response || r.error)) { found = r.response ? { response: r.response } : { error: r.error }; return; } }
    for (const v of Object.values(o)) walk(v, depth + 1); };
  walk(op, 0); return found;
}
/** A Batch job's state, in short: "pending", "running", "succeeded", "failed", "cancelled", "expired" or "unknown" (both BATCH_STATE_ and JOB_STATE_ names). */
export function batchStateOf(op) {
  const st = String(op?.metadata?.state ?? op?.state ?? op?.response?.state ?? "");
  const m = st.match(/(PENDING|RUNNING|SUCCEEDED|FAILED|CANCELLED|EXPIRED)$/); if (m) return m[1].toLowerCase();
  return op?.done && batchResultOf(op) ? "succeeded" : op?.done && op?.error ? "failed" : "unknown";
}
/** The dollars a picture cost, from paintPrices (per model and size). */
export function paintCost(prices, model, size) { const p = prices?.[model]; return typeof p === "number" ? p : +(p?.[size] ?? p?.["1K"] ?? 0); }
/** Where a painting goes: a file name the bridge makes, inside the ask's folder, which must be the module's folder of a world. Throws if not. */
export function paintTarget(dataPath, ask, ext) {
  const dir = String(ask.dir ?? ""), want = `worlds/${ask.world}/${MODULE}`;
  if (dir !== want || !/^[\w-]+$/.test(String(ask.world)) || !/^[\w-]+$/.test(String(ask.sceneId)) || !/^[\w-]+$/.test(String(ask.floor)) || !Number.isFinite(+ask.seq)) throw new Error("The ask's folder or names aren't the module's.");
  const name = `${ask.sceneId}-${ask.floor}-paint-${ask.seq}.${ext}`, root = path.resolve(dataPath, dir), file = path.resolve(root, name);
  if (path.dirname(file) !== root) throw new Error("The painting's path left the module's folder.");
  return { file, rel: `${dir}/${name}` };
}
/** The photograph's address on this machine's Foundry: only a file in the ask's folder. */
export function photoUrl(foundryUrl, ask) {
  const src = String(ask.src ?? "").replace(/\?.*$/, "");
  if (!src.startsWith(`${ask.dir}/`) || src.includes("..") || /[\\]/.test(src)) throw new Error("The photograph isn't in the module's folder.");
  return `${foundryUrl.replace(/\/+$/, "")}/${src.split("/").map(encodeURIComponent).join("/")}`;
}
/** The model for an ask (0.15.0): the ask's `model` when it is one of paintModelsAllowed, else the config's paintModel. */
export function modelOf(cfg, ask) {
  const m = ask?.model;
  return typeof m === "string" && Array.isArray(cfg?.paintModelsAllowed) && cfg.paintModelsAllowed.includes(m) ? m : cfg?.paintModel;
}
/** Whether an ask carries a mask (0.15.0): a non-empty string. */
export function hasMask(ask) { return typeof ask?.mask === "string" && ask.mask !== ""; }
/** The mask's address on this machine's Foundry (0.15.0): like photoUrl, for `ask.mask`, and only a .png. */
export function maskUrl(foundryUrl, ask) {
  const src = String(ask.mask ?? "").replace(/\?.*$/, "");
  if (!src.startsWith(`${ask.dir}/`) || src.includes("..") || /[\\]/.test(src) || !/\.png$/i.test(src)) throw new Error("The mask isn't a PNG in the module's folder.");
  return `${foundryUrl.replace(/\/+$/, "")}/${src.split("/").map(encodeURIComponent).join("/")}`;
}
/** Whether an ask is marked as a draft (0.16.0; after review 2, so a draft can never reach the paid path): it carries a `draft` field that is a
    non-null object, or its `model` is draftModel (non-empty). Checked in `tick` before anything else looks at the ask, a look ask included
    (which is then refused: a draft is never looked at by the paid model). */
export function isDraft(cfg, ask) {
  return (typeof ask?.draft === "object" && ask.draft !== null) || (typeof ask?.model === "string" && typeof cfg?.draftModel === "string" && cfg.draftModel !== "" && ask.model === cfg.draftModel);
}
/** A draft ask's facts for the helper (0.16.0): only setting, walls, floor (short safe words) and stairs (true or false); anything else dropped. */
export function draftFacts(draft) {
  const out = {}; if (!draft || typeof draft !== "object" || Array.isArray(draft)) return out;
  for (const k of ["setting", "walls", "floor"]) { const v = draft[k]; if (typeof v === "string" && v.length <= 40 && /^[a-z0-9 _-]*$/i.test(v)) out[k] = v; }
  if (typeof draft.stairs === "boolean") out.stairs = draft.stairs;
  return out;
}
/** The most a vote's boxes may hold (0.18.0), as the module caps them (its vote.mjs `VOTE_MOST`): more, and the ask is painted once. */
export const VOTE_MOST = { side: 8192, pixels: 8e6, rooms: 80, pieces: 600, keep: 200, lights: 80 };
/** A draft ask's vote (0.18.0), cleaned for the helper, or null when there is none or anything in it is wrong (the ask is then painted once):
    the photograph's size, 64 pixels a square, and boxes in whole pixels inside it: `rooms` [x0, y0, x1, y1, floor material 0 to 9],
    `pieces` and `keep` [x0, y0, x1, y1], `lights` [x, y]. Only these fields, only numbers. */
export function draftVote(draft) {
  const v = draft?.vote, M = VOTE_MOST; if (!v || typeof v !== "object" || Array.isArray(v) || v.v !== 1 || v.s !== 64) return null;
  const { w, h } = v, whole = (n, most) => Number.isInteger(n) && n >= 0 && n <= most;
  if (!whole(w, M.side) || !whole(h, M.side) || !w || !h || w * h > M.pixels) return null;
  const box = b => Array.isArray(b) && whole(b[0], w) && whole(b[2], w) && whole(b[1], h) && whole(b[3], h) && b[2] > b[0] && b[3] > b[1];
  const list = (x, most, good) => (Array.isArray(x) && x.length <= most && x.every(good) ? x.map(b => [...b]) : null);
  const rooms = list(v.rooms, M.rooms, b => box(b) && b.length === 5 && whole(b[4], 9)), pieces = list(v.pieces, M.pieces, b => box(b) && b.length === 4);
  const keep = list(v.keep ?? [], M.keep, b => box(b) && b.length === 4), lights = list(v.lights ?? [], M.lights, p => Array.isArray(p) && p.length === 2 && whole(p[0], w) && whole(p[1], h));
  return rooms?.length && pieces && keep && lights ? { v: 1, w, h, s: 64, rooms, pieces, keep, lights } : null;
}
/** How long a draft ask may wait to be taken, in seconds (0.16.0): the ask's draftWaitS (1 to 3600), else the config's. */
export function draftWait(cfg, ask) { const w = ask?.draftWaitS; return typeof w === "number" && w >= 1 && w <= 3600 ? w : Math.max(1, +cfg?.draftWaitS || 420); }
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class Painter {
  constructor(cfg, foundry, log, audit) {
    this.cfg = cfg; this.foundry = foundry; this.log = log; this.audit = audit;
    this.done = new Set(); this.owed = new Map(); this.looks = []; this.grants = new Map(); this.lastGrant = null; this.spent = 0; this.busy = false; this.timer = null; this.last = null; this.lastBatchPoll = 0;
    /* every request's time and cost, kept in dataDir so a restart doesn't reset the caps. 0.14.0 entries: { t, cost, kind: "paint" | "look"
       | "batch", day, metered: true, real (from usage) or est (the flat price), failed (an HTTP status: not charged), batch (the job's name) };
       older entries ({ t, cost }) were flat estimates: they count against the hour, never against the day's ceiling. */
    this.ledgerFile = path.join(cfg.dataDir, "paint-ledger.json");
    try { this.ledger = JSON.parse(fs.readFileSync(this.ledgerFile, "utf8")).filter(x => Number.isFinite(x?.t)); } catch { this.ledger = []; }
    /* the spend in all, from real usage since metering began, and by day (the last 60 days) */
    this.spendFile = path.join(cfg.dataDir, "paint-spend.json");
    try { this.spend = JSON.parse(fs.readFileSync(this.spendFile, "utf8")); if (!Number.isFinite(this.spend?.total) || typeof this.spend.byDay !== "object") throw 0; } catch { this.spend = { since: new Date().toISOString(), total: 0, byDay: {} }; }
    /* Batch jobs not yet answered, kept across restarts */
    this.batchFile = path.join(cfg.dataDir, "paint-batches.json");
    try { this.batches = JSON.parse(fs.readFileSync(this.batchFile, "utf8")).filter(b => typeof b?.name === "string" && b.ask); } catch { this.batches = []; }
    /* 0.16.0: the draft painter's jobs ({ id, ask, at, from, wait, takenAt, taking, round, answering }; `from`, 0.16.1, is when the job's wait last started), in memory (a restart loses them; the module asks again), the
       helper as last seen ({ at, state, round, why }), what the module was last told, and counts since start */
    this.drafts = []; this.helper = null; this.told = null; this.draftPainted = 0; this.draftRefused = 0; this.sweeping = false;
  }
  saveLedger() { try { fs.writeFileSync(this.ledgerFile, JSON.stringify(this.ledger)); } catch (e) { this.log("paint", `ledger not saved: ${e.message}`); } }
  saveBatches() { try { fs.writeFileSync(this.batchFile, JSON.stringify(this.batches)); } catch (e) { this.log("paint", `batch list not saved: ${e.message}`); } }
  /* one request: counted against the hour (unless a look), its cost against the day and the total */
  record(cost, extra = {}) {
    const keep = Date.now() - 2 * 86400e3; this.ledger = this.ledger.filter(x => x.t > keep);
    const e = { t: Date.now(), cost: +(+cost || 0).toFixed(5), kind: "paint", day: dayOf(), metered: true, ...extra }; this.ledger.push(e); this.saveLedger();
    this.addSpend(e.cost, e.day); return e;
  }
  /* changes an entry's cost (a Batch job's estimate once its real cost is known) */
  settle(entry, cost, extra = {}) { const d = +(+cost || 0).toFixed(5) - entry.cost; Object.assign(entry, { cost: +(+cost || 0).toFixed(5) }, extra); this.saveLedger(); this.addSpend(d, entry.day); }
  addSpend(d, day) {
    if (!d) return; this.spend.total = +(this.spend.total + d).toFixed(5); this.spend.byDay[day] = +((this.spend.byDay[day] || 0) + d).toFixed(5);
    const days = Object.keys(this.spend.byDay).sort(); for (const k of days.slice(0, Math.max(0, days.length - 60))) delete this.spend.byDay[k];
    try { fs.writeFileSync(this.spendFile, JSON.stringify(this.spend)); } catch (e) { this.log("paint", `spend not saved: ${e.message}`); }
  }
  /* today's metered spend (paintings, looks, Batch estimates), by the server's calendar day */
  spentToday() { const d = dayOf(); return +this.ledger.filter(x => x.metered && x.day === d).reduce((a, x) => a + (+x.cost || 0), 0).toFixed(5); }
  /* why no request costing about `est` may be sent today, or null: the owner's daily ceiling, which nothing but her config raises */
  overCeiling(est) {
    const max = +this.cfg.paintMaxDollarsPerDay; if (!(max > 0)) return null;
    const today = this.spentToday(); if (today + (+est || 0) <= max + 1e-9) return null;
    return `Today's Google painting spend is $${today.toFixed(2)} of the $${max.toFixed(2)} daily ceiling, and this would cost about $${(+est || 0).toFixed(3)} more. Painting starts again after midnight (server time). Only the owner raises the ceiling (paintMaxDollarsPerDay in the bridge's config.json).`;
  }
  /* why no request may be sent now, or null */
  capped(grant, est = 0) {
    const hour = Date.now() - 3600e3, limit = this.limit(grant);
    if (this.ledger.filter(x => x.kind !== "look" && x.t > hour).length >= limit) return { why: `The bridge's limit of ${limit} paintings an hour is reached (a guard against a painting loop).`, limit: "hour" };
    const day = this.overCeiling(est); if (day) return { why: day, limit: "day" };
    return null;
  }
  /* this hour's limit: the loop guard plus a GM's live grant */
  limit(grant, peek = false) { return (+this.cfg.paintMaxPerHour || 0) + grantExtra(grant, this.grants, this.cfg.paintMaxGrant, Date.now(), { peek }); }
  get hasKey() { return !!readKey(this.cfg.paintKeyFile); }
  status() { const hour = Date.now() - 3600e3, day = Date.now() - 86400e3, max = +this.cfg.paintMaxDollarsPerDay > 0 ? +this.cfg.paintMaxDollarsPerDay : null, today = this.spentToday();
    return { key: this.hasKey, model: this.cfg.paintModel, models: this.cfg.paintModelsAllowed, maskModels: this.cfg.paintMaskModels, thinking: thinkingOf(this.cfg, null), paintsLastHour: this.ledger.filter(x => x.kind !== "look" && x.t > hour).length, limitThisHour: this.limit(this.lastGrant, true),
      spentToday: today, ceilingPerDay: max, leftToday: max == null ? null : +Math.max(0, max - today).toFixed(4),
      spentLast24h: +this.ledger.filter(x => x.t > day).reduce((a, x) => a + (+x.cost || 0), 0).toFixed(4),
      spentInAll: { dollars: +this.spend.total.toFixed(4), since: this.spend.since }, spent: +this.spent.toFixed(4), last: this.last,
      batch: { on: this.cfg.paintBatch !== false, waiting: this.batches.length }, lookModel: this.cfg.lookModel, looksLastHour: this.looks.filter(t => t > hour).length,
      draft: { on: this.cfg.draftPainter === true, model: this.cfg.draftModel, key: !!helperKey(this.cfg.draftHelperKey), helper: { state: this.helperState(), round: this.helper?.round ?? null, votes: !!this.helper?.vote, secondsAgo: this.helper ? Math.round((Date.now() - this.helper.at) / 1000) : null },
        waiting: this.draftWaiting(), taken: this.drafts.filter(j => j.takenAt).length, painted: this.draftPainted, refused: this.draftRefused } }; }
  start() { if (this.timer) return; this.timer = setInterval(() => { this.tick().catch(e => this.log("paint", `look failed: ${e.message}`)); }, Math.max(1, Number(this.cfg.paintPollS) || 5) * 1000); }
  stop() { clearInterval(this.timer); this.timer = null; }

  async tick() {
    /* not held by a painting, nor by Foundry's state: a job past its time is closed even while Foundry is away (its answer is kept to hand in) */
    if (this.drafts.length || this.helper) this.draftSweep().catch(e => this.log("paint", `draft check failed: ${e.message}`));
    if (this.busy || this.foundry.state !== "ready") return;
    if (this.batches.length && Date.now() - this.lastBatchPoll >= Math.max(1, +this.cfg.paintBatchPollS || 60) * 1000) {
      this.busy = true; this.lastBatchPoll = Date.now();
      try { await this.pollBatches(); } finally { this.busy = false; }
      return;
    }
    /* Batch jobs and (0.16.0) draft asks held for the helper are passed as skipped, so the module hands out the next ask meanwhile */
    const waiting = [...this.batches.map(b => `${b.ask.sceneId}|${b.ask.seq}`), ...this.drafts.map(j => `${j.ask.sceneId}|${j.ask.seq}`)];
    const r = await this.foundry.eval(paintPendingIn, { skip: [...this.done, ...waiting] }); const ask = r?.ask;
    if (!r?.module || !ask?.sceneId || ask.seq == null) return;
    const k = `${ask.sceneId}|${ask.seq}`;
    if (waiting.includes(k)) return;   /* an older module that ignores skip: the job is still with Google (or the helper) */
    if (ask.kind !== "look" && !isDraft(this.cfg, ask)) this.lastGrant = ask.grant ?? null;   /* a look ask carries no grant; a draft one counts against nothing */
    this.busy = true;
    try {
      /* an ask painted (or failed) whose answer didn't reach the module: answer it again, without painting again */
      const owed = this.owed.get(k);
      if (owed) { await this.answer(ask, owed); return; }
      if (isDraft(this.cfg, ask)) await (ask.kind === "look" ? this.draftLook(ask) : this.draftAsk(ask)); else if (ask.kind === "look") await this.lookOnly(ask); else if (ask.batch === true && this.cfg.paintBatch !== false && !hasMask(ask)) await this.submitBatch(ask);   /* a masked ask: Interactions only (0.15.0) */ else await this.paint(ask);
    } finally { this.busy = false; }
  }

  /* hands a result to the module; a result that didn't land is kept to hand in again at the next look */
  async answer(ask, result) {
    const k = `${ask.sceneId}|${ask.seq}`;
    try { const res = await this.foundry.eval(ask.kind === "look" ? lookAnswerIn : paintAnswerIn, { sceneId: ask.sceneId, seq: ask.seq, result }); this.owed.delete(k); this.done.add(k); if (this.done.size > 200) this.done = new Set([...this.done].slice(-100)); return res; }
    catch (e) { this.log("paint", `answer failed, will hand it in again: ${e.message}`); this.owed.set(k, result); return { error: e.message }; }
  }

  /* the checks every painting starts with: the folder, the mask's path, the key, a picture already on disk. `{ url, mask, key }`, or `{ done }` when answered already */
  async prepare(ask, fail, model = this.cfg.paintModel) {
    const cfg = this.cfg; let url, mask = null;
    try { url = photoUrl(cfg.foundryUrl, ask); paintTarget(cfg.foundryDataPath, ask, "png"); } catch (e) { await fail(`Couldn't read the photograph: ${e.message}`); return { done: true }; }
    if (hasMask(ask)) try { mask = maskUrl(cfg.foundryUrl, ask); } catch (e) { await fail(`Couldn't read the mask: ${e.message}`); return { done: true }; }
    const key = readKey(cfg.paintKeyFile);
    if (!key) { await fail(`The bridge has no Google image key yet (${cfg.paintKeyFile} on the server, one line).`); return { done: true }; }
    /* painted already (a restart lost the answer): hand the picture in again rather than pay twice */
    const done = ["png", "jpg", "webp"].map(e => paintTarget(cfg.foundryDataPath, ask, e)).find(t => fs.existsSync(t.file));
    if (done) { await this.answer(ask, { path: done.rel, model, cost: 0, seconds: 0, ...(hasMask(ask) ? { mask: true } : {}) }); this.log("paint", `${ask.sceneId}: already painted, handed in again (${done.rel})`); return { done: true }; }
    return { url, mask, key };
  }
  async fetchPhoto(url, what = "photograph") {
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`Foundry answered ${r.status} for the ${what}`);
    const photo = { mime: (r.headers.get("content-type") || "image/jpeg").split(";")[0], data: Buffer.from(await r.arrayBuffer()) };
    if (photo.data.length > 20e6) throw new Error(`the ${what} is over 20 MB`);
    return photo;
  }
  failer(ask, t0, model, size, key) {
    return async (words, extra = {}) => {
      const why = scrubKey(words, key());
      this.last = { at: new Date().toISOString(), ok: false, why };
      const res = await this.answer(ask, { failed: why, model, seconds: (Date.now() - t0) / 1000, ...extra });
      this.audit({ tool: "painter", args: { scene: ask.sceneId, seq: ask.seq, model, size, ...(hasMask(ask) ? { mask: true } : {}) }, ok: false, error: why, ms: Date.now() - t0, state: res?.state ?? null, ...(extra.tries ? { tries: extra.tries } : {}), ...(extra.failedTries?.length ? { failedTries: extra.failedTries, charged: "nothing for an error answer" } : {}), ...(extra.limit ? { limit: extra.limit } : {}), ...(extra.batch ? { batch: extra.batch } : {}) });
      this.log("paint", `${ask.sceneId}: not painted (${why})`);
    };
  }

  async paint(ask) {
    const t0 = Date.now(), cfg = this.cfg, model = modelOf(cfg, ask), size = ask.size === "2K" ? "2K" : "1K", masked = hasMask(ask);   /* the module offers 1K and 2K only */
    let key = null; const fail = this.failer(ask, t0, model, size, () => key);
    /* 0.15.0: a mask needs a model that takes one; refused before anything is fetched, sent or counted */
    const maskModels = Array.isArray(cfg.paintMaskModels) ? cfg.paintMaskModels : [];
    if (masked && !maskModels.includes(model)) return fail(`A masked painting needs a model that takes masks (${maskModels.join(", ") || "none set"}); this ask would be painted on ${model}.`);
    const prep = await this.prepare(ask, fail, model); if (prep.done) return; key = prep.key;
    const est = paintCost(cfg.paintPrices, model, size), thinking = thinkingOf(cfg, ask);
    let photo; try { photo = await this.fetchPhoto(prep.url); } catch (e) { return fail(`Couldn't read the photograph: ${e.message}`); }
    let mask = null;
    if (masked) {
      try { mask = await this.fetchPhoto(prep.mask, "mask"); } catch (e) { return fail(`Couldn't read the mask: ${e.message}`); }
      if (mask.data.length < 8 || !mask.data.subarray(0, 8).equals(PNG_SIGNATURE)) return fail("The mask isn't a PNG.");
    }
    const prompt = { type: "text", text: String(ask.prompt ?? "").slice(0, 8000) };
    /* 0.15.1 live: Google refused an annotation without its `type` ("The 'type' parameter is required at 'input[1].annotations[0]'"); paintAnnotationType names it */
    const note = String(cfg.paintAnnotationType || "image_metadata");
    /* a plain ask: the prompt, then the photograph. A masked ask (0.15.0): the photograph as the base image, the mask, then the prompt */
    const input = mask ? [{ type: "image", mime_type: photo.mime, data: photo.data.toString("base64"), annotations: [{ type: note, reference_type: "base_image" }] }, { type: "image", mime_type: "image/png", data: mask.data.toString("base64"), annotations: [{ type: note, reference_type: "mask" }] }, prompt]
      : [prompt, { type: "image", mime_type: photo.mime, data: photo.data.toString("base64") }];
    const body = { model, input,
      response_format: { type: "image", ...(ask.aspect ? { aspect_ratio: String(ask.aspect) } : {}), image_size: size }, ...(thinking ? { generation_config: { thinking_level: thinking } } : {}) };
    /* every try counts against the hour's limit (a guard against a loop of requests); its cost against the day only when Google may have charged
       it: an answered request at its real cost, a timed-out one at the flat price (it may have been painted), an error answer (429, 5xx) at none */
    let json = null, tries = 0, last = "", thinkingDropped = false, lastEntry = null; const failedTries = [];
    for (;;) {
      const capped = this.capped(ask.grant, est); if (capped) return fail(tries ? `${last} Then: ${capped.why}` : capped.why, { limit: capped.limit, tries, failedTries });
      tries++;
      /* written before the request goes, at the flat price, so a bridge that dies while it is out still counts it; settled when it comes back */
      const entry = this.record(est, { est: true, pending: true });
      try {
        const r = await fetch(cfg.paintUrl, { method: "POST", redirect: "error", signal: AbortSignal.timeout(cfg.paintTimeoutS * 1000),
          headers: { "content-type": "application/json", "x-goog-api-key": key, "api-revision": cfg.paintApiRevision }, body: JSON.stringify(body) });
        const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
        if (r.ok) { json = j; lastEntry = entry; break; }
        this.settle(entry, 0, { failed: r.status, est: undefined, pending: undefined }); failedTries.push(r.status);
        last = errorWords(r.status, j, text);
        /* a model that doesn't take the thinking setting: once more without it, said in the audit */
        if (r.status === 400 && body.generation_config && /thinking/i.test(last) && !thinkingDropped && tries < 3) { delete body.generation_config; thinkingDropped = true; continue; }
        if (!(r.status === 429 || r.status >= 500) || tries >= 3) return fail(last, { tries, failedTries });
      } catch (e) {
        /* a request that timed out may still have been painted and billed: never sent again, and counted at the flat price */
        if (e.name === "TimeoutError") { this.settle(entry, est, { maybe: true, pending: undefined }); return fail(`The image API gave no answer in ${cfg.paintTimeoutS} s (not tried again: it may still have been billed, so about $${est.toFixed(3)} is counted).`, { tries, failedTries }); }
        this.settle(entry, 0, { failed: "unreachable", est: undefined, pending: undefined }); failedTries.push("unreachable");
        last = `The image API couldn't be reached (${e.message}).`; if (tries >= 3) return fail(last, { tries, failedTries });
      }
      await new Promise(r => setTimeout(r, cfg.paintRetryMs * tries));
    }
    const tokens = tokensOf(json), real = usageCost(cfg.paintTokenPrices, model, tokens), cost = real ?? est;
    this.settle(lastEntry, cost, real != null ? { real: true, est: undefined, pending: undefined } : { pending: undefined });
    return this.finish(ask, json, { t0, model, size, key, photo, mask: masked, cost, costFrom: real != null ? "usage" : "flat", tokens, tries, failedTries, thinking: thinkingDropped ? "refused" : thinking, fail });
  }

  /* after Google's answer (direct or Batch): save the picture, check Foundry serves it, the look if asked, hand it in, audit */
  async finish(ask, json, { t0, model, size, key, photo, mask = false, cost, costFrom, tokens, tries, failedTries = [], thinking, batch = null, fail }) {
    const cfg = this.cfg;
    const img = imageOf(json);
    if (!img) return fail(`Google sent no picture back${json?.steps || json?.candidates ? "" : " (an answer of an unknown shape)"}.`, { cost });
    const ext = /png/.test(img.mime) ? "png" : /webp/.test(img.mime) ? "webp" : "jpg";
    let target;
    try { target = paintTarget(cfg.foundryDataPath, ask, ext); fs.mkdirSync(path.dirname(target.file), { recursive: true }); fs.writeFileSync(target.file, Buffer.from(img.data, "base64")); }
    catch (e) { return fail(`Couldn't save the painting: ${e.message}`, { cost }); }
    /* Foundry must serve the file at the path handed back, or the floor would show a broken picture */
    try { const chk = await fetch(`${cfg.foundryUrl.replace(/\/+$/, "")}/${target.rel.split("/").map(encodeURIComponent).join("/")}`, { method: "HEAD", signal: AbortSignal.timeout(15000) }); if (!chk.ok) throw new Error(`Foundry answered ${chk.status}`); }
    catch (e) { return fail(`The painting was saved as ${target.rel} but Foundry doesn't serve it (${e.message}); check foundryDataPath.`, { cost }); }
    const seconds = (Date.now() - t0) / 1000;
    this.spent += cost;
    /* 0.8.0: the module may ask for a look at the new painting beside the photograph (its prompt in `look`); a failed look never fails the painting */
    let look = null;
    if (typeof ask.look === "string" && ask.look) {
      /* the look compares with the photograph: a repaint's `src` is the first painting, so the module names the photograph in `lookSrc` (0.8.1) */
      try {
        let render = photo;
        if (!render || (ask.lookSrc && ask.lookSrc !== ask.src)) render = await this.fetchPhoto(photoUrl(cfg.foundryUrl, { ...ask, src: ask.lookSrc || ask.src }));
        look = await this.judge([render, { mime: img.mime, data: Buffer.from(img.data, "base64") }], ask.look, key);
      } catch (e) { look = { failed: scrubKey(`The look couldn't be made: ${e.message}`, key), model: cfg.lookModel }; }   /* never left unanswered: that would paint again */
    }
    const res = await this.answer(ask, { path: target.rel, model, cost, costFrom, seconds, ...(mask ? { mask: true } : {}), ...(batch ? { batch: true } : {}), ...(look ? { look } : {}) });
    this.last = { at: new Date().toISOString(), ok: !res?.error, scene: ask.sceneId, seconds: +seconds.toFixed(1), cost, costFrom };
    this.audit({ tool: "painter", args: { scene: ask.sceneId, seq: ask.seq, model, size, ...(mask ? { mask: true } : {}) }, ok: !res?.error, ms: Date.now() - t0, seconds, cost, costFrom, flat: paintCost(cfg.paintPrices, model, size), tokens, thinking, tries, ...(failedTries.length ? { failedTries, charged: "only the answered try" } : {}), ...(batch ? { batch } : {}), bytes: fs.statSync(target.file).size, state: res?.state ?? null, ...(res?.error ? { error: res.error } : {}) });
    this.log("paint", `${ask.sceneId}: painted in ${seconds.toFixed(1)} s, ${model} ${size}${mask ? " (masked)" : ""}${batch ? " (Batch)" : ""}, $${cost.toFixed(4)} ${costFrom === "usage" ? "from Google's usage" : "at the flat price"}${failedTries.length ? `, ${failedTries.length} failed tries not charged` : ""} (${target.rel})`);
  }

  /* ---------- Batch (0.14.0): an ask marked `batch: true` goes to Google's Batch at half price, one job per ask (generateContent, the only API
     Batch takes). The job's name is kept in data/paint-batches.json; every paintBatchPollS it is asked for; when done, the picture is handed in
     like a direct one. The estimate is counted against the day at submission and settled to the real cost. A job past paintBatchMaxH, failed,
     cancelled or expired is answered failed. ---------- */
  async submitBatch(ask) {
    if (hasMask(ask)) return this.paint(ask);   /* 0.15.0: Batch takes only generateContent; masks are Interactions-only */
    const t0 = Date.now(), cfg = this.cfg, model = modelOf(cfg, ask), size = ask.size === "2K" ? "2K" : "1K", factor = +cfg.paintBatchDiscount || 0.5;
    let key = null; const fail = this.failer(ask, t0, model, size, () => key);
    const prep = await this.prepare(ask, fail, model); if (prep.done) return; key = prep.key;
    const est = +(paintCost(cfg.paintPrices, model, size) * factor).toFixed(5), thinking = thinkingOf(cfg, ask);
    const capped = this.capped(ask.grant, est); if (capped) return fail(capped.why, { limit: capped.limit });
    let photo; try { photo = await this.fetchPhoto(prep.url); } catch (e) { return fail(`Couldn't read the photograph: ${e.message}`); }
    const request = { contents: [{ role: "user", parts: [{ text: String(ask.prompt ?? "").slice(0, 8000) }, { inline_data: { mime_type: photo.mime, data: photo.data.toString("base64") } }] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { ...(ask.aspect ? { aspectRatio: String(ask.aspect) } : {}), imageSize: size }, ...(thinking ? { thinkingConfig: { thinkingLevel: thinking } } : {}) } };
    const k = `${ask.sceneId}|${ask.seq}`, body = { batch: { display_name: `angel-paint-${ask.sceneId}-${ask.seq}`.slice(0, 120), input_config: { requests: { requests: [{ request, metadata: { key: k } }] } } } };
    let op;
    try {
      const r = await fetch(`${cfg.paintBatchUrl.replace(/\/+$/, "")}/models/${encodeURIComponent(model)}:batchGenerateContent`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
        headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body) });
      const text = await r.text(); try { op = JSON.parse(text); } catch {}
      if (!r.ok || typeof op?.name !== "string") { this.record(0, { kind: "batch", failed: r.status }); return fail(r.ok ? "Google's Batch gave no job name back." : errorWords(r.status, op, text)); }
    } catch (e) {
      /* a submission that timed out may still have made a job that runs and bills: counted at the estimate, and said so */
      if (e.name === "TimeoutError") { this.record(est, { kind: "batch", est: true, maybe: true }); return fail(`Google's Batch gave no answer in 60 s (a job may still have been made and billed, so about $${est.toFixed(4)} is counted).`); }
      this.record(0, { kind: "batch", failed: "unreachable" }); return fail(`Google's Batch couldn't be reached (${e.message}).`); }
    const entry = this.record(est, { kind: "batch", est: true, batch: op.name });
    this.batches.push({ name: op.name, t: Date.now(), est, entryT: entry.t, model, size, thinking, ask: { ...ask, prompt: undefined } }); this.saveBatches();
    this.audit({ tool: "painter-batch", args: { scene: ask.sceneId, seq: ask.seq, model, size }, ok: true, job: op.name, est, thinking });
    this.log("paint", `${ask.sceneId}: sent to Google's Batch as ${op.name} (about $${est.toFixed(4)})`);
  }

  async pollBatches() {
    const cfg = this.cfg, key = readKey(cfg.paintKeyFile);
    for (const b of [...this.batches]) {
      const ask = b.ask, t0 = b.t, entry = this.ledger.find(x => x.batch === b.name && x.t === b.entryT) ?? null;
      const drop = () => { this.batches = this.batches.filter(x => x !== b); this.saveBatches(); };
      const fail = async (words, extra = {}) => { const f = this.failer(ask, t0, b.model, b.size, () => key); drop(); return f(words, { batch: b.name, ...extra }); };
      const late = Date.now() - b.t > (+cfg.paintBatchMaxH || 26) * 3600e3;
      if (!key) { if (late) { if (entry) this.settle(entry, 0, { failed: "late" }); await fail(`Google's Batch job ${b.name} couldn't be read in ${cfg.paintBatchMaxH} hours (the bridge has no Google key).`); } continue; }   /* the key file went away: wait for it */
      let op = null, why = null, gone = false;
      try {
        const r = await fetch(`${cfg.paintBatchUrl.replace(/\/+$/, "")}/${b.name.split("/").map(encodeURIComponent).join("/")}`, { redirect: "error", signal: AbortSignal.timeout(60000), headers: { "x-goog-api-key": key } });
        const text = await r.text(); try { op = JSON.parse(text); } catch {}
        if (!r.ok) { why = errorWords(r.status, op, text); gone = r.status === 404; }
      } catch (e) { why = `Google's Batch couldn't be reached (${e.message}).`; }
      if (why) { if (late || gone) { if (entry) this.settle(entry, 0, { failed: "late" }); await fail(`Google's Batch job ${b.name} didn't finish in ${cfg.paintBatchMaxH} hours (${scrubKey(why, key)}).`); } else this.log("paint", `${ask.sceneId}: Batch job ${b.name} not read (${scrubKey(why, key)}); asked again later`); continue; }
      const state = batchStateOf(op);
      if (state === "pending" || state === "running" || state === "unknown") {
        if (late) { if (entry) this.settle(entry, 0, { failed: "late" }); await fail(`Google's Batch job ${b.name} didn't finish in ${cfg.paintBatchMaxH} hours.`); }
        continue;
      }
      const res = batchResultOf(op);
      if (state !== "succeeded" || !res?.response) { if (entry) this.settle(entry, 0, { failed: state }); await fail(`Google's Batch job ended ${state}${res?.error?.message ? `: ${String(res.error.message).slice(0, 300)}` : ""}.`); continue; }
      const tokens = tokensOf(res.response), real = usageCost(cfg.paintTokenPrices, b.model, tokens, +cfg.paintBatchDiscount || 0.5), cost = real ?? b.est;
      if (entry) this.settle(entry, cost, real != null ? { real: true, est: undefined } : {});
      /* taken off the waiting list only after the picture is saved and handed in: a crash before that asks the job again, never pays again */
      await this.finish(ask, res.response, { t0, model: b.model, size: b.size, key, photo: null, cost, costFrom: real != null ? "usage" : "flat", tokens, tries: 1, thinking: b.thinking, batch: b.name, fail: async (w, x = {}) => { drop(); return this.failer(ask, t0, b.model, b.size, () => key)(w, { batch: b.name, ...x }); } });
      if (this.batches.includes(b)) drop();
    }
  }

  /* ---------- the draft painter (0.16.0): an ask whose model is draftModel waits in `this.drafts` for the helper on the owner's PC, which polls
     the door (src/draft.mjs) and takes it with its photograph (fetched here from this machine's Foundry), paints it with a local model and sends
     the picture back. Saved and handed in like a Google painting (paintTarget, Foundry's HEAD check), at cost 0; never a look. Nothing here reads
     the Google key, calls Google, or touches the ledger, the hour's guard, the day's ceiling or the spend. A job not taken within its wait (counted
     only while no job is taken, from the ask or the last painting handed in, whichever is later; 0.16.1), or taken and not answered within draftJobS, is answered failed in words with `draft.away`. Held asks are passed to the module as skipped, and
     `busy` is never held while one waits, so paid asks and other draft asks keep flowing. ---------- */
  /** The helper as last seen: "never", "away" (no poll for draftSeenS and no job in its hands), or the state it reported. */
  helperState() {
    if (!this.helper) return "never";
    /* 0.18.1: it doesn't poll while it paints, so a job it holds (at most draftJobS, see draftSweep) counts as being seen; 0.18.2: until its
       answer is handed in, and an answer or a job given up is itself a sign of it (`draftHeard`), so it isn't away until its next poll */
    if (this.drafts.some(j => j.takenAt)) return this.helper.state;
    return Date.now() - this.helper.at > Math.max(1, +this.cfg.draftSeenS || 20) * 1000 ? "away" : this.helper.state;
  }
  draftWaiting() { return this.drafts.filter(j => !j.takenAt && !j.taking && !j.answering).length; }
  /** 0.18.2: the helper sent an answer or gave a job up: it is there, in the state it last said. */
  draftHeard() { if (this.helper) this.helper.at = Date.now(); }
  draftSeen(state, round, why, vote = false) { this.helper = { at: Date.now(), state, round, why, vote: vote === true }; }   /* 0.18.0: `vote`, the helper says it can vote between three paintings */
  /** A job the helper has taken and not yet answered, by its id, or null. */
  draftTaken(id) { return id ? this.drafts.find(j => j.id === id && j.takenAt && !j.answering) ?? null : null; }
  /** A job handed out on a connection that closed before the answer was fully written: back to waiting, unless it is being answered. */
  draftUntake(id) {
    const job = id ? this.drafts.find(j => j.id === id && !j.answering) : null; if (!job || !job.takenAt) return false;
    job.takenAt = null; job.round = null; this.log("paint", `${job.ask.sceneId}: the helper's connection closed before it got the draft job; it waits again`); return true;
  }
  /* hands a draft result to the module (through `answer`, so an answer that doesn't land is handed in again), audits it, sets `last` */
  async draftReply(ask, t0, result) {
    const res = await this.answer(ask, result), seconds = (Date.now() - t0) / 1000;
    this.last = result.failed ? { at: new Date().toISOString(), ok: false, why: result.failed, draft: true } : { at: new Date().toISOString(), ok: !res?.error, scene: ask.sceneId, seconds: +seconds.toFixed(1), cost: 0, costFrom: "draft" };
    this.audit({ tool: "painter", args: { scene: ask.sceneId, seq: ask.seq, model: this.cfg.draftModel, draft: true }, ok: !result.failed && !res?.error, ms: Date.now() - t0, cost: 0, costFrom: "draft",
      ...(result.failed ? { error: result.failed } : { path: result.path }), ...(result.draft ? { draft: result.draft } : {}), state: res?.state ?? null, ...(res?.error ? { answerError: res.error } : {}) });
    this.log("paint", `${ask.sceneId}: ${result.failed ? `draft not painted (${result.failed})` : `draft painted on the PC in ${seconds.toFixed(1)} s (${result.path})`}`);
    return res;
  }
  /* closes a job once: `make` gives the result; the job stays on the list (so the module's ask stays skipped) until the answer is handed in */
  async draftClose(job, make) {
    if (job.answering || !this.drafts.includes(job)) return null;
    job.answering = true;
    try { const result = await make(); const res = await this.draftReply(job.ask, job.at, result); return { result, res }; }
    finally { this.drafts = this.drafts.filter(j => j !== job); }
  }
  /* a look ask marked as a draft: answered failed in words, never sent to Google */
  async draftLook(ask) {
    this.log("paint", `${ask.sceneId}: a look at a draft was refused (never sent to the paid model)`);
    this.audit({ tool: "painter-look", args: { draft: true }, ok: false, error: "a draft is never looked at by the paid model", ms: 0 });
    return this.answer(ask, { failed: "The bridge doesn't look at drafts: a draft is never looked at by the paid model.", model: null });
  }
  async draftAsk(ask) {
    const cfg = this.cfg, t0 = Date.now(), model = cfg.draftModel, fail = words => this.draftReply(ask, t0, { failed: words, model, seconds: 0 });
    if (cfg.draftPainter !== true) return fail("The draft painter is off in the bridge's config (draftPainter).");
    if (typeof model !== "string" || model === "") return fail("The bridge has no draft model (draftModel is empty in its config), so it paints no drafts.");
    if (ask.model !== model) return fail(`This draft ask names ${typeof ask.model === "string" && ask.model ? `the model ${String(ask.model).slice(0, 60)}` : "no model"}; the bridge's draft model is ${model}.`);
    if (!helperKey(cfg.draftHelperKey)) return fail(cfg.draftHelperKey ? "The draft painter's helper key in the bridge's config (draftHelperKey) isn't an Ed25519 public key." : "The draft painter has no helper key in the bridge's config (draftHelperKey): run the helper with --init on the PC and put the key it prints there.");
    try { photoUrl(cfg.foundryUrl, ask); paintTarget(cfg.foundryDataPath, ask, "png"); } catch (e) { return fail(`Couldn't read the photograph: ${e.message}`); }
    /* painted already (a restart lost the answer): handed in again */
    const done = ["png", "jpg", "webp"].map(e => paintTarget(cfg.foundryDataPath, ask, e)).find(t => fs.existsSync(t.file));
    if (done) return this.draftReply(ask, t0, { path: done.rel, model, cost: 0, costFrom: "draft", seconds: 0, draft: { again: true } });
    if (this.drafts.length >= 50) return fail("Too many draft asks are waiting for the PC (50).");
    if (this.drafts.some(j => j.ask.sceneId === ask.sceneId && j.ask.seq === ask.seq)) return;
    const wait = draftWait(cfg, ask);
    this.drafts.push({ id: crypto.randomBytes(16).toString("hex"), ask, at: t0, from: t0, wait, takenAt: null, taking: false, round: null, answering: false });
    this.log("paint", `${ask.sceneId}: a draft ask waits for the PC (up to ${wait} s)`);
  }
  /** The oldest job not yet taken, marked taken, with its photograph and cleaned facts, for the helper; null when none waits. A photograph
      that can't be read answers that ask failed and the next job is tried. The job is marked `taking` while its photograph is fetched (so it
      isn't handed out twice), and `takenAt` is set only once the photograph is read: draftJobS counts the helper's time, not this fetch. */
  async draftTake() {
    for (;;) {
      const job = this.drafts.find(j => !j.takenAt && !j.taking && !j.answering); if (!job) return null;
      job.taking = true;
      let photo = null, why = null;
      try { photo = await this.fetchPhoto(photoUrl(this.cfg.foundryUrl, job.ask)); } catch (e) { why = e.message; } finally { job.taking = false; }
      if (why != null) { await this.draftClose(job, async () => ({ failed: `Couldn't read the photograph for the draft painter: ${why}`, model: this.cfg.draftModel, seconds: (Date.now() - job.at) / 1000 })); continue; }
      if (job.answering || !this.drafts.includes(job)) continue;   /* given up meanwhile */
      job.takenAt = Date.now(); job.round = this.helper?.round ?? null;   /* the round the helper reported as it took the job: its answer says it */
      const a = job.ask, vote = draftVote(a.draft);
      return { id: job.id, ...(vote ? { vote } : {}), deadlineS: Math.max(1, +this.cfg.draftJobS || 420), facts: draftFacts(a.draft), size: a.size === "2K" ? "2K" : "1K", aspect: typeof a.aspect === "string" && /^\d{1,3}:\d{1,3}$/.test(a.aspect) ? a.aspect : null,
        name: `${a.sceneId}-${a.floor}-${a.seq}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120),
        photo: { mime: /^image\/[a-z0-9.+-]{1,40}$/i.test(photo.mime) ? photo.mime : "application/octet-stream", data: photo.data.toString("base64") } };
    }
  }
  /** The helper's painting for a taken job (bytes already checked to be PNG or JPEG): saved at the paint target, checked on Foundry, handed in
      with the round the helper reported when it took the job. 0.18.0: to an ask that carried a vote the answer says `votes: 3`, or `unvoted`
      with the fixed word why it is one painting (`how`, the route's; "failed" when the helper gave none or the vote's boxes were refused). */
  async draftAnswer(job, data, ext, how = null) { this.draftHeard();
    const cfg = this.cfg, ask = job.ask, model = cfg.draftModel;
    const r = await this.draftClose(job, async () => {
      const seconds = (Date.now() - job.at) / 1000;
      let target;
      try { target = paintTarget(cfg.foundryDataPath, ask, ext); fs.mkdirSync(path.dirname(target.file), { recursive: true }); fs.writeFileSync(target.file, data); }
      catch (e) { return { failed: `Couldn't save the draft painting: ${e.message}`, model, seconds }; }
      /* Foundry's HEAD check: an HTTP answer that isn't ok fails it (the file isn't where Foundry serves from); no answer at all (Foundry away, a
         network error or a timeout) keeps the success, since the file is saved and the answer is handed in once Foundry is back */
      let chk = null;
      try { chk = await fetch(`${cfg.foundryUrl.replace(/\/+$/, "")}/${target.rel.split("/").map(encodeURIComponent).join("/")}`, { method: "HEAD", signal: AbortSignal.timeout(15000) }); }
      catch (e) { this.log("paint", `${ask.sceneId}: the draft painting was saved as ${target.rel}; Foundry didn't answer the check (${e.cause?.code ?? e.name}), so it is kept as painted`); }
      if (chk && !chk.ok) return { failed: `The draft painting was saved as ${target.rel} but Foundry doesn't serve it (Foundry answered ${chk.status}); check foundryDataPath.`, model, seconds };
      /* never a look for a draft, even when the ask carries one */
      return { path: target.rel, model, cost: 0, costFrom: "draft", seconds, draft: { round: job.round ?? null, ...(ask.draft?.vote ? (how === "voted" ? { votes: 3 } : { unvoted: how ?? "failed" }) : {}) } };
    });
    if (r && !r.result.failed) {
      this.draftPainted++;
      /* 0.16.1: the PC is working through the queue, so every job still waiting gets its full wait again from now (`from`; `at` stays for `seconds`) */
      const now = Date.now(); for (const j of this.drafts) if (!j.takenAt && !j.answering) j.from = now;
    }
    return !!r && !r.result.failed && !r.res?.error;
  }
  /** The helper gave a taken job up (/draft/fail). */
  async draftGaveUp(job, why, state) { this.draftHeard();
    return this.draftClose(job, async () => ({ failed: `The draft painter on the PC stopped${why ? `: ${why}` : "."}`, model: this.cfg.draftModel, seconds: (Date.now() - job.at) / 1000, draft: { away: true, state: state ?? this.helperState() } }));
  }
  /* each tick, not held by a painting: jobs past their wait or draftJobS are answered failed, and the module is told how the helper stands
     when that changes (and at most once a minute otherwise). 0.16.1: the wait is how long an ask may wait for a PC that is NOT painting drafts:
     while any job is taken (or its photograph is being fetched for the helper) no waiting job times out, and its clock counts from `from`, the
     later of the ask and the last painting handed in (draftAnswer). A take, a failure or a timeout restarts nothing, so a helper that takes a
     job and never answers holds the queue for at most draftJobS + wait, and one that fails every job can't keep it alive. */
  async draftSweep() {
    if (this.sweeping) return; this.sweeping = true;
    try {
      const cfg = this.cfg, model = cfg.draftModel;
      for (const job of [...this.drafts]) {
        const now = Date.now(); if (job.answering || job.taking) continue;
        const from = job.from ?? job.at, painting = this.drafts.some(j => j.takenAt || j.taking);
        if (!job.takenAt && !painting && now - from > job.wait * 1000) {
          const st = this.helperState(), held = st === "busy" || st === "paused", why = held ? cleanWhy(this.helper?.why) : "";
          const words = held ? `is ${st}${why ? ` (${why})` : ""}` : st === "ready" ? "is on but didn't take it" : "is away";
          const since = from > job.at ? `nothing painted in the last ${Math.round(job.wait)} s` : `no answer in ${Math.round(job.wait)} s`;
          await this.draftClose(job, async () => ({ failed: `The draft painter on the PC ${words} (${since}).`, model, seconds: (Date.now() - job.at) / 1000, draft: { away: true, state: ["ready", "busy", "paused"].includes(st) ? st : "away" } }));
        } else if (job.takenAt && now - job.takenAt > Math.max(1, +cfg.draftJobS || 420) * 1000) {
          await this.draftClose(job, async () => ({ failed: `The draft painter on the PC took too long (no painting in ${Math.max(1, +cfg.draftJobS || 420)} s).`, model, seconds: (Date.now() - job.at) / 1000, draft: { away: true } }));
        }
      }
      const st = this.helperState(), now = Date.now();
      if (st !== "never" && this.foundry.state === "ready") {   /* only telling the module needs Foundry */
        const key = `${st}|${this.helper.round}|${this.helper.vote}`;
        if (!this.told || this.told.key !== key || now - this.told.at >= 60e3) {
          this.told = { key, at: now };
          try { await this.foundry.eval(draftSeenIn, { state: st, round: this.helper.round ?? null, at: new Date(this.helper.at).toISOString(), vote: this.helper.vote }); } catch { /* the page went away: told again later */ this.told = null; }
        }
      }
    } finally { this.sweeping = false; }
  }

  /* ---------- the look (0.8.0): a vision model compares a painting with its photograph and says, in the module's words, what was added ----------
     `images`: [{ mime, data: Buffer }] in order (the photograph, then the painting). Answers `{ text, model, cost, seconds }` or `{ failed }`.
     lookMaxPerHour guards against a loop (looks are counted apart from paintings: a look costs about a cent, a painting three). 0.14.0: a look's
     cost counts against the daily ceiling too, and a look past it is answered failed (it never fails the painting). */
  async judge(images, prompt, key) {
    const cfg = this.cfg, model = cfg.lookModel, t0 = Date.now(), hour = t0 - 3600e3;
    this.looks = this.looks.filter(t => t > hour);
    if (this.looks.length >= (+cfg.lookMaxPerHour || 0)) return { failed: `The bridge's limit of ${cfg.lookMaxPerHour} looks an hour is reached.`, model };
    const ceiling = this.overCeiling(0.01); if (ceiling) return { failed: ceiling, model, limit: "day" };
    const body = { model, input: [{ type: "text", text: String(prompt).slice(0, 20000) }, ...images.map(i => ({ type: "image", mime_type: i.mime, data: i.data.toString("base64") }))],
      ...(cfg.lookThinking ? { generation_config: { thinking_level: cfg.lookThinking } } : {}) };
    let last = "";
    for (let tries = 1; tries <= 2; tries++) {
      this.looks.push(Date.now());
      try {
        const r = await fetch(cfg.paintUrl, { method: "POST", redirect: "error", signal: AbortSignal.timeout(cfg.lookTimeoutS * 1000),
          headers: { "content-type": "application/json", "x-goog-api-key": key, "api-revision": cfg.paintApiRevision }, body: JSON.stringify(body) });
        const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
        if (r.ok) {
          const words = textOf(j), cost = lookCost(cfg.lookPrices, model, j?.usage); this.spent += cost; this.record(cost, { kind: "look", real: true });
          this.audit({ tool: "painter-look", args: { model }, ok: !!words, ms: Date.now() - t0, cost, tokens: j?.usage?.total_tokens ?? null });
          return words ? { text: words.slice(0, 20000), model, cost, seconds: (Date.now() - t0) / 1000 } : { failed: "The vision model sent no words back.", model, cost };
        }
        last = scrubKey(errorWords(r.status, j, text), key);
        if (!(r.status === 429 || r.status >= 500)) break;
      } catch (e) { last = e.name === "TimeoutError" ? `The vision model gave no answer in ${cfg.lookTimeoutS} s.` : `The vision model couldn't be reached (${e.message}).`; if (e.name === "TimeoutError") { this.record(0.01, { kind: "look", est: true, maybe: true }); break; } }
      if (tries < 2) await new Promise(r => setTimeout(r, cfg.paintRetryMs));
    }
    this.audit({ tool: "painter-look", args: { model }, ok: false, error: last, ms: Date.now() - t0 });
    return { failed: last, model };
  }

  /* a look alone at a painting already made (the module's ask of kind "look": `src` the photograph, `painted` the painting, `prompt`) */
  async lookOnly(ask) {
    const cfg = this.cfg, fetchImg = async u => { const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Foundry answered ${r.status}`);
      const data = Buffer.from(await r.arrayBuffer()); if (data.length > 20e6) throw new Error("a picture is over 20 MB"); return { mime: (r.headers.get("content-type") || "image/jpeg").split(";")[0], data }; };
    let imgs;
    try { paintTarget(cfg.foundryDataPath, ask, "png");   /* the same folder and names check as paint (0.13.0) */
      imgs = [await fetchImg(photoUrl(cfg.foundryUrl, ask)), await fetchImg(photoUrl(cfg.foundryUrl, { ...ask, src: ask.painted }))]; }
    catch (e) { return this.answer(ask, { failed: `Couldn't read the pictures: ${e.message}` }); }
    const key = readKey(cfg.paintKeyFile);
    if (!key) return this.answer(ask, { failed: `The bridge has no Google key yet (${cfg.paintKeyFile} on the server, one line).` });
    const look = await this.judge(imgs, String(ask.prompt ?? ""), key);
    this.log("paint", `${ask.sceneId}: looked at ${String(ask.painted).split("/").pop()} (${look.failed ? "failed: " + look.failed : `${look.seconds.toFixed(1)} s, about $${look.cost.toFixed(4)}`})`);
    return this.answer(ask, look);
  }
}
