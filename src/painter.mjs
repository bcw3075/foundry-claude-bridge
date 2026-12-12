/* The painter (0.6.0; 0.6.1: no daily dollar cap, the GM's hourly grant): paints floors for Angel's Map Generator with the owner's own Google image key, so the key never reaches a browser.
   The module photographs a floor of its 3D model on a GM's page and puts an ask on the scene's flag; every paintPollS seconds the painter reads the
   oldest ask on the bridge's own page (a read that writes nothing), fetches the photograph from Foundry on this machine, sends it with the module's
   prompt to Google's image model, writes the picture into the module's folder of that world on this machine's disk (the bridge's page can't upload),
   and hands the path back through the module's answer, which makes it the floor's picture.
   The key is read from paintKeyFile at the moment of each call: never logged, audited, returned, sent to Foundry or anywhere but Google. With no key
   file every ask is answered "no key" in words. A refused key or a billing problem is answered with Google's words. paintMaxPerHour guards against
   a loop; a GM's grant from the module (the ask's `grant`, `{ id, extra }`) adds up to paintMaxGrant for one hour from when the painter first sees it. */
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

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

export class Painter {
  constructor(cfg, foundry, log, audit) {
    this.cfg = cfg; this.foundry = foundry; this.log = log; this.audit = audit;
    this.done = new Set(); this.owed = new Map(); this.looks = []; this.grants = new Map(); this.lastGrant = null; this.spent = 0; this.busy = false; this.timer = null; this.last = null;
    /* every request's time and cost, kept in dataDir so a restart doesn't reset the caps */
    this.ledgerFile = path.join(cfg.dataDir, "paint-ledger.json");
    try { this.ledger = JSON.parse(fs.readFileSync(this.ledgerFile, "utf8")).filter(x => Number.isFinite(x?.t)); } catch { this.ledger = []; }
  }
  record(cost) {
    const day = Date.now() - 86400e3; this.ledger = this.ledger.filter(x => x.t > day); this.ledger.push({ t: Date.now(), cost });
    try { fs.writeFileSync(this.ledgerFile, JSON.stringify(this.ledger)); } catch (e) { this.log("paint", `ledger not saved: ${e.message}`); }
  }
  /* why no request may be sent now, or null */
  capped(grant) {
    const hour = Date.now() - 3600e3, limit = this.limit(grant);
    if (this.ledger.filter(x => x.t > hour).length >= limit) return `The bridge's limit of ${limit} paintings an hour is reached (a guard against a painting loop).`;
    return null;
  }
  /* this hour's limit: the loop guard plus a GM's live grant */
  limit(grant, peek = false) { return (+this.cfg.paintMaxPerHour || 0) + grantExtra(grant, this.grants, this.cfg.paintMaxGrant, Date.now(), { peek }); }
  get hasKey() { return !!readKey(this.cfg.paintKeyFile); }
  status() { const hour = Date.now() - 3600e3, day = Date.now() - 86400e3;
    return { key: this.hasKey, model: this.cfg.paintModel, paintsLastHour: this.ledger.filter(x => x.t > hour).length, limitThisHour: this.limit(this.lastGrant, true), spentToday: +this.ledger.filter(x => x.t > day).reduce((a, x) => a + (+x.cost || 0), 0).toFixed(4), spent: +this.spent.toFixed(4), last: this.last, lookModel: this.cfg.lookModel, looksLastHour: this.looks.filter(t => t > hour).length }; }
  start() { if (this.timer) return; this.timer = setInterval(() => { this.tick().catch(e => this.log("paint", `look failed: ${e.message}`)); }, Math.max(1, Number(this.cfg.paintPollS) || 5) * 1000); }
  stop() { clearInterval(this.timer); this.timer = null; }

  async tick() {
    if (this.busy || this.foundry.state !== "ready") return;
    const r = await this.foundry.eval(paintPendingIn, { skip: [...this.done] }); const ask = r?.ask;
    if (!r?.module || !ask?.sceneId || ask.seq == null) return;
    const k = `${ask.sceneId}|${ask.seq}`;
    if (ask.kind !== "look") this.lastGrant = ask.grant ?? null;   /* a look ask carries no grant */
    this.busy = true;
    try {
      /* an ask painted (or failed) whose answer didn't reach the module: answer it again, without painting again */
      const owed = this.owed.get(k);
      if (owed) { await this.answer(ask, owed); return; }
      if (ask.kind === "look") await this.lookOnly(ask); else await this.paint(ask);
    } finally { this.busy = false; }
  }

  /* hands a result to the module; a result that didn't land is kept to hand in again at the next look */
  async answer(ask, result) {
    const k = `${ask.sceneId}|${ask.seq}`;
    try { const res = await this.foundry.eval(ask.kind === "look" ? lookAnswerIn : paintAnswerIn, { sceneId: ask.sceneId, seq: ask.seq, result }); this.owed.delete(k); this.done.add(k); if (this.done.size > 200) this.done = new Set([...this.done].slice(-100)); return res; }
    catch (e) { this.log("paint", `answer failed, will hand it in again: ${e.message}`); this.owed.set(k, result); return { error: e.message }; }
  }

  async paint(ask) {
    const t0 = Date.now(), cfg = this.cfg, model = cfg.paintModel, size = ask.size === "2K" ? "2K" : "1K";   /* the module offers 1K and 2K only */
    let key = null;
    const fail = async (words, extra = {}) => {
      const why = scrubKey(words, key);
      this.last = { at: new Date().toISOString(), ok: false, why };
      const res = await this.answer(ask, { failed: why, model, seconds: (Date.now() - t0) / 1000, ...extra });
      this.audit({ tool: "painter", args: { scene: ask.sceneId, seq: ask.seq, model, size }, ok: false, error: why, ms: Date.now() - t0, state: res?.state ?? null });
      this.log("paint", `${ask.sceneId}: not painted (${why})`);
    };
    let url;
    try { url = photoUrl(cfg.foundryUrl, ask); paintTarget(cfg.foundryDataPath, ask, "png"); } catch (e) { return fail(`Couldn't read the photograph: ${e.message}`); }
    key = readKey(cfg.paintKeyFile);
    if (!key) return fail(`The bridge has no Google image key yet (${cfg.paintKeyFile} on the server, one line).`);
    /* painted already (a restart lost the answer): hand the picture in again rather than pay twice */
    const done = ["png", "jpg", "webp"].map(e => paintTarget(cfg.foundryDataPath, ask, e)).find(t => fs.existsSync(t.file));
    if (done) { const res = await this.answer(ask, { path: done.rel, model, cost: 0, seconds: 0 }); this.log("paint", `${ask.sceneId}: already painted, handed in again (${done.rel})`); return res; }
    const cost = paintCost(cfg.paintPrices, model, size);
    /* the photograph, from Foundry on this machine */
    let photo;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`Foundry answered ${r.status} for the photograph`);
      photo = { mime: (r.headers.get("content-type") || "image/jpeg").split(";")[0], data: Buffer.from(await r.arrayBuffer()) };
      if (photo.data.length > 20e6) throw new Error("the photograph is over 20 MB");
    } catch (e) { return fail(`Couldn't read the photograph: ${e.message}`); }
    const body = { model, input: [{ type: "text", text: String(ask.prompt ?? "").slice(0, 8000) }, { type: "image", mime_type: photo.mime, data: photo.data.toString("base64") }],
      response_format: { type: "image", ...(ask.aspect ? { aspect_ratio: String(ask.aspect) } : {}), image_size: size } };
    let json = null, tries = 0, last = "";
    for (;;) {
      const capped = this.capped(ask.grant); if (capped) return fail(tries ? `${last} Then: ${capped}` : capped, { limit: "hour" });
      /* every request counts against the hour's limit and the day's spend, answered or not: the limit guards against a loop of requests, and a
         failed request may still be charged; `spent` (this run's paintings) counts only pictures that came back */
      tries++; this.record(cost);
      try {
        const r = await fetch(cfg.paintUrl, { method: "POST", redirect: "error", signal: AbortSignal.timeout(cfg.paintTimeoutS * 1000),
          headers: { "content-type": "application/json", "x-goog-api-key": key, "api-revision": cfg.paintApiRevision }, body: JSON.stringify(body) });
        const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
        if (r.ok) { json = j; break; }
        last = errorWords(r.status, j, text);
        if (!(r.status === 429 || r.status >= 500) || tries >= 3) return fail(last);
      } catch (e) {
        /* a request that timed out may still have been painted and billed: never sent again */
        if (e.name === "TimeoutError") return fail(`The image API gave no answer in ${cfg.paintTimeoutS} s (not tried again: it may still have been billed).`);
        last = `The image API couldn't be reached (${e.message}).`; if (tries >= 3) return fail(last);
      }
      await new Promise(r => setTimeout(r, cfg.paintRetryMs * tries));
    }
    const img = imageOf(json);
    if (!img) return fail(`Google sent no picture back${json?.steps ? "" : " (an answer of an unknown shape)"}.`);
    const ext = /png/.test(img.mime) ? "png" : /webp/.test(img.mime) ? "webp" : "jpg";
    let target;
    try { target = paintTarget(cfg.foundryDataPath, ask, ext); fs.mkdirSync(path.dirname(target.file), { recursive: true }); fs.writeFileSync(target.file, Buffer.from(img.data, "base64")); }
    catch (e) { return fail(`Couldn't save the painting: ${e.message}`); }
    /* Foundry must serve the file at the path handed back, or the floor would show a broken picture */
    try { const chk = await fetch(`${cfg.foundryUrl.replace(/\/+$/, "")}/${target.rel.split("/").map(encodeURIComponent).join("/")}`, { method: "HEAD", signal: AbortSignal.timeout(15000) }); if (!chk.ok) throw new Error(`Foundry answered ${chk.status}`); }
    catch (e) { return fail(`The painting was saved as ${target.rel} but Foundry doesn't serve it (${e.message}); check foundryDataPath.`); }
    const seconds = (Date.now() - t0) / 1000;
    this.spent += cost;
    /* 0.8.0: the module may ask for a look at the new painting beside the photograph (its prompt in `look`); a failed look never fails the painting */
    let look = null;
    if (typeof ask.look === "string" && ask.look) {
      /* the look compares with the photograph: a repaint's `src` is the first painting, so the module names the photograph in `lookSrc` (0.8.1) */
      try {
        let render = photo;
        if (ask.lookSrc && ask.lookSrc !== ask.src) { const r = await fetch(photoUrl(cfg.foundryUrl, { ...ask, src: ask.lookSrc }), { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Foundry answered ${r.status} for the photograph`);
          render = { mime: (r.headers.get("content-type") || "image/jpeg").split(";")[0], data: Buffer.from(await r.arrayBuffer()) }; }
        look = await this.judge([render, { mime: img.mime, data: Buffer.from(img.data, "base64") }], ask.look, key);
      } catch (e) { look = { failed: scrubKey(`The look couldn't be made: ${e.message}`, key), model: cfg.lookModel }; }   /* never left unanswered: that would paint again */
    }
    const res = await this.answer(ask, { path: target.rel, model, cost, seconds, ...(look ? { look } : {}) });
    this.last = { at: new Date().toISOString(), ok: !res?.error, scene: ask.sceneId, seconds: +seconds.toFixed(1) };
    this.audit({ tool: "painter", args: { scene: ask.sceneId, seq: ask.seq, model, size }, ok: !res?.error, ms: Date.now() - t0, seconds, cost, tries, bytes: fs.statSync(target.file).size, state: res?.state ?? null, ...(res?.error ? { error: res.error } : {}) });
    this.log("paint", `${ask.sceneId}: painted in ${seconds.toFixed(1)} s, ${model} ${size}, about $${cost.toFixed(3)} (${target.rel})`);
  }

  /* ---------- the look (0.8.0): a vision model compares a painting with its photograph and says, in the module's words, what was added ----------
     `images`: [{ mime, data: Buffer }] in order (the photograph, then the painting). Answers `{ text, model, cost, seconds }` or `{ failed }`.
     lookMaxPerHour guards against a loop (looks are counted apart from paintings: a look costs about a cent, a painting three). */
  async judge(images, prompt, key) {
    const cfg = this.cfg, model = cfg.lookModel, t0 = Date.now(), hour = t0 - 3600e3;
    this.looks = this.looks.filter(t => t > hour);
    if (this.looks.length >= (+cfg.lookMaxPerHour || 0)) return { failed: `The bridge's limit of ${cfg.lookMaxPerHour} looks an hour is reached.`, model };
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
          const words = textOf(j), cost = lookCost(cfg.lookPrices, model, j?.usage); this.spent += cost;
          this.audit({ tool: "painter-look", args: { model }, ok: !!words, ms: Date.now() - t0, cost, tokens: j?.usage?.total_tokens ?? null });
          return words ? { text: words.slice(0, 20000), model, cost, seconds: (Date.now() - t0) / 1000 } : { failed: "The vision model sent no words back.", model, cost };
        }
        last = scrubKey(errorWords(r.status, j, text), key);
        if (!(r.status === 429 || r.status >= 500)) break;
      } catch (e) { last = e.name === "TimeoutError" ? `The vision model gave no answer in ${cfg.lookTimeoutS} s.` : `The vision model couldn't be reached (${e.message}).`; if (e.name === "TimeoutError") break; }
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
