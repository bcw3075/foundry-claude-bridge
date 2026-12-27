/* The test lane (0.22.0): many Claude API calls at once, for replaying saved monster turns with other instructions, facts or models.
   The owner's yes, 2026-12-24, for one job: it stops at `benchCeiling` dollars and shuts itself off at `benchUntil`. It works only in a test world (uiWorlds).
   A page script on the bridge's own page queues asks on `globalThis.__angelBench`; the lane takes them, sends them and hands each answer back there.
   Its calls don't count against apiMaxCallsPerHour, which stays a real fight's guard; what real fights spend meanwhile does count towards the ceiling here.
   The key stays in this process, as in worker.mjs: never logged, sent to the page or written down. */
import fs from "node:fs";
import path from "node:path";
import { costOf, priceFor, priceAt, hardFailure, failureWords, FAST } from "./worker.mjs";

/* ---------- in-page functions (self-contained) ---------- */
function benchTakeIn({ worlds, free }) {
  if (!worlds.includes(game.world.id)) return null;
  const b = globalThis.__angelBench; if (!b || !Array.isArray(b.queue)) return null;
  return { ceiling: Number.isFinite(b.ceiling) ? b.ceiling : null, asks: b.queue.splice(0, free), left: b.queue.length };
}
function benchGiveIn({ answers }) {
  const b = globalThis.__angelBench; if (!b || typeof b.answer !== "function") return 0;
  for (const a of answers) { try { b.answer(a); } catch (e) { console.error("bench", e); } }
  return answers.length;
}

/** An ask as the page wrote it, made safe to send: null with a reason when it can't be. Only what is named here reaches the API. */
export function cleanAsk(cfg, a) {
  const bad = why => ({ why });
  if (typeof a?.id !== "string" || !/^[\w.:|-]{1,120}$/.test(a.id)) return bad("no usable id");
  const base = typeof a.model === "string" ? priceFor(cfg, a.model) : undefined; if (!base) return bad("a model with no known price");
  if (a.speed != null && !(a.speed === "fast" && Object.hasOwn(FAST, a.model))) return bad("a speed that model doesn't have");
  const price = priceAt(base, a.model, a.speed);   /* held and counted at the fast price even if the API ran it slower */
  if (typeof a.text !== "string" || !a.text || a.text.length > 400000) return bad("no text, or too long");
  if (a.system != null && (typeof a.system !== "string" || a.system.length > 400000)) return bad("a system prompt that isn't text");
  const maxTokens = Math.min(32000, Math.max(500, Math.floor(Number(a.maxTokens)) || 8000)), effort = ["low", "medium", "high", "xhigh", "max"].includes(a.effort) ? a.effort : null;
  const body = { model: a.model, max_tokens: maxTokens, stream: true, ...(a.system ? { system: [{ type: "text", text: a.system, cache_control: { type: "ephemeral" } }] } : {}), messages: [{ role: "user", content: a.text }], ...(effort ? { output_config: { effort } } : {}), ...(a.speed ? { speed: a.speed } : {}) };
  /* the most it can cost: every character a third of a token, written to the cache, and every output token used */
  const most = (((a.system?.length ?? 0) + a.text.length) / 3 * Math.max(price[0], price[1]) + maxTokens * price[3]) / 1e6;
  return { id: a.id, body, price, most };
}

export class BenchLane {
  constructor(cfg, foundry, worker, log, audit) {
    this.cfg = cfg; this.foundry = foundry; this.worker = worker; this.log = log; this.audit = audit;
    this.file = path.join(cfg.dataDir, "bench-spend.json");
    let was = {}; try { was = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (e) { if (e.code !== "ENOENT") { was = null; } }
    /* a spend record that can't be read closes the lane: it must not start again from nothing */
    this.broken = was === null; this.lane = Number(was?.lane) || 0; this.fights = Number(was?.fights) || 0; this.calls = Number(was?.calls) || 0;
    this.seenWorker = 0; this.inFlight = 0; this.held = 0; this.done = []; this.waiting = 0; this.last = null; this.pauseUntil = 0; this.timer = null; this.ticking = false; this.pageCeiling = null;
  }
  get until() { return Date.parse(this.cfg.benchUntil ?? "") || 0; }
  get ceiling() { const top = Math.max(0, Number(this.cfg.benchCeiling) || 0); return this.pageCeiling == null ? top : Math.min(top, Math.max(0, this.pageCeiling)); }
  get spent() { return this.lane + this.fights; }
  get open() { return !!this.worker.key && !this.broken && Date.now() < this.until && this.ceiling > 0; }
  status() { const r = x => Math.round(x * 1000) / 1000; return { open: this.open, until: this.cfg.benchUntil ?? null, spent: r(this.spent), lane: r(this.lane), fights: r(this.fights), ceiling: this.ceiling, calls: this.calls, running: this.inFlight, waiting: this.waiting, pausedS: Math.max(0, Math.round((this.pauseUntil - Date.now()) / 1000)), last: this.last }; }
  start() { if (this.timer || !this.worker.key || Date.now() >= this.until) return; this.timer = setInterval(() => { this.tick().catch(e => this.log("bench", `look failed: ${e.message}`)); }, Math.max(200, Number(this.cfg.benchPollMs) || 2000)); }
  stop() { clearInterval(this.timer); this.timer = null; }
  save() { try { fs.writeFileSync(this.file + ".tmp", JSON.stringify({ lane: this.lane, fights: this.fights, calls: this.calls, at: new Date().toISOString() })); fs.renameSync(this.file + ".tmp", this.file); } catch (e) { this.broken = true; this.log("bench", `closed: its spend can't be written (${e.code ?? "error"})`); } }

  async tick() {
    if (this.ticking || this.foundry.state !== "ready") return; this.ticking = true;
    try {
      /* what the fights spent since the last look (worker.spent counts from the bridge's start) */
      const w = this.worker.spent; if (w > this.seenWorker) { this.fights += w - this.seenWorker; this.seenWorker = w; this.save(); }
      if (this.done.length) { const give = this.done.splice(0, 40); try { await this.foundry.eval(benchGiveIn, { answers: give }); } catch (e) { this.done.unshift(...give); throw e; } }
      if (!this.open) { if (!this.inFlight && !this.done.length && Date.now() >= this.until) { this.log("bench", `closed for good: ${this.cfg.benchUntil}`); this.stop(); } return; }
      if (Date.now() < this.pauseUntil) return;
      const free = Math.max(0, Math.min(60, Number(this.cfg.benchAtOnce) || 24) - this.inFlight);
      const got = await this.foundry.eval(benchTakeIn, { worlds: this.cfg.uiWorlds ?? [], free }); if (!got) return;
      this.waiting = got.left; this.pageCeiling = got.ceiling;
      for (const a of got.asks) {
        const c = cleanAsk(this.cfg, a);
        if (c.why) { this.done.push({ id: String(a?.id ?? ""), error: c.why }); continue; }
        if (this.spent + this.held + c.most > this.ceiling) { this.done.push({ id: c.id, error: "ceiling" }); continue; }
        this.inFlight++; this.held += c.most;
        this.one(c).then(r => this.done.push(r), e => this.done.push({ id: c.id, error: String(e?.message ?? e).slice(0, 200) })).finally(() => { this.inFlight--; this.held = Math.max(0, this.held - c.most); });
      }
    } finally { this.ticking = false; }
  }

  /** One ask, four tries in all for a busy or failing API. A try that ran out of time may have been charged, so it is counted at its most. */
  async one({ id, body, price, most }) {
    const url = this.cfg.apiUrl || "https://api.anthropic.com/v1/messages", limit = Math.max(10, Number(this.cfg.benchTimeoutS) || 1500) * 1000, retry = Math.max(0, Number(this.cfg.apiRetryMs ?? 5000));
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now(), ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), limit); let res, json = {}, first = null;
      try { res = await fetch(url, { method: "POST", redirect: "error", signal: ctl.signal, headers: { "x-api-key": this.worker.key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify(body) }); json = await readAnswer(res, () => { first ??= (Date.now() - t0) / 1000; }); }
      catch (e) {
        const late = ctl.signal.aborted; if (late || res?.ok) { this.lane += most; this.calls++; this.save(); return { id, error: late ? "no answer in time" : "an answer that couldn't be read", cost: most }; }
        /* cut off while the API was already thinking: it may be charged, so it is counted at its most and never sent again by itself */
        if (!res && Date.now() - t0 > 30000) { this.lane += most; this.calls++; this.save(); return { id, error: "cut off while it was answering", cost: most }; }
        if (!res) { if (attempt < 3) { await sleep(retry * 2 ** attempt); continue; } return { id, error: "the API couldn't be reached" }; }   /* never the raw message: it can quote a header */
      } finally { clearTimeout(timer); }
      const seconds = (Date.now() - t0) / 1000;
      if (res.ok) {
        const u = json.usage ?? {}, cost = costOf(u, price), text = (json.content ?? []).filter(x => x.type === "text").map(x => x.text).join("");
        this.lane += cost; this.calls++; this.last = { at: new Date().toISOString(), ok: true }; this.save();
        this.audit({ tool: "bench", args: { id, model: body.model }, ok: true, ms: Date.now() - t0, cost, outTokens: u.output_tokens ?? null, stop: json.stop_reason ?? null });
        return { id, text, stop: json.stop_reason ?? null, cost, seconds, first, speed: u.speed ?? null, tries: attempt + 1, in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, out: u.output_tokens ?? 0 };
      }
      const msg = json?.error?.message ?? "", why = failureWords(res.status, msg);
      this.last = { at: new Date().toISOString(), ok: false, status: res.status, why };
      /* no credit, a spend limit or a refused key: every call would fail, so the lane rests five minutes and then tries again by itself */
      if (hardFailure(res.status, msg)) { this.pauseUntil = Date.now() + 300000; this.log("bench", `resting 5 minutes: ${why}`); return { id, error: why, again: true }; }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const after = Math.min(120000, (Number(res.headers.get("retry-after")) || 0) * 1000) || retry * 2 ** attempt; if (res.status === 429) this.pauseUntil = Math.max(this.pauseUntil, Date.now() + after);
        await sleep(after + Math.random() * retry); continue;
      }
      return { id, error: why, again: res.status === 429 || res.status >= 500 };
    }
  }
}
/** The answer, streamed: Node gives up on a call that sends nothing for five minutes, and a long one that isn't streamed sends nothing until it is done
    (2026-12-24: four long reviews were cut off and sent again, over and over). Returns the same shape as an answer that isn't streamed. */
export async function readAnswer(res, onText = null) {
  if (!/event-stream/.test(res.headers.get("content-type") ?? "")) return res.json();
  const out = { content: [], usage: {}, stop_reason: null }; let buf = "", done = false; const dec = new TextDecoder();
  const line = l => { if (!l.startsWith("data:")) return; const e = JSON.parse(l.slice(5));
    if (e.type === "message_start") Object.assign(out.usage, e.message?.usage); else if (e.type === "content_block_start") out.content[e.index] = { type: e.content_block?.type, text: e.content_block?.text ?? "" };
    else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && out.content[e.index]) { onText?.(); out.content[e.index].text += e.delta.text; }
    else if (e.type === "message_delta") { out.stop_reason = e.delta?.stop_reason ?? out.stop_reason; for (const [k, v] of Object.entries(e.usage ?? {})) if (v != null) out.usage[k] = v; } else if (e.type === "message_stop") done = true; else if (e.type === "error") throw new Error("the stream broke off"); };
  for await (const c of res.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { line(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } }
  if (!done) throw new Error("the stream ended early"); out.content = out.content.filter(Boolean); return out;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
