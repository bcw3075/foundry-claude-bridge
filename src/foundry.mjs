/* The hidden Foundry client. One Chromium page stays joined to the world as the bridge's GM user,
   and every tool runs as a function inside that page. Reconnects by itself when the world restarts.
   The join flow and the in-page helpers are shared with the test sessions in sessions.mjs. */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

/** Chromium launch options shared by the bridge's browser and the session browser. */
export function launchOptions(cfg) {
  /* Foundry's canvas needs WebGL; these flags let headless Chromium use the GPU, or software rendering where there is none.
     "chromium" = full Chromium in its new headless mode, which can use the GPU; the default headless shell draws in software and
     made a 6 MB map redraw take 2 minutes instead of 12 s. Set browserChannel to "" in config.json to go back to the shell. */
  const channel = cfg.browserChannel === undefined ? "chromium" : cfg.browserChannel;
  return { headless: cfg.headless, ...(channel ? { channel } : {}),
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--enable-accelerated-2d-canvas", "--enable-unsafe-swiftshader", "--mute-audio", ...(cfg.chromiumArgs ?? [])] };
}

export const VIEWPORT = { width: 1600, height: 1000 };
/** Certificate errors are let through only for a Foundry on this machine (0.13.0): another machine's certificate must be good. */
export const localFoundry = url => { try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname); } catch { return false; } };

/** Keep the last console messages and page errors of a page in `buf` (a plain array, newest last). */
export function watchConsole(page, buf, log, label) {
  const push = rec => { buf.push(rec); if (buf.length > 200) buf.splice(0, buf.length - 200); };
  page.on("console", m => {
    const rec = { time: new Date().toISOString(), type: m.type(), text: m.text().slice(0, 500) };
    push(rec);
    if (m.type() === "error" && log) log(label, `console: ${rec.text.slice(0, 300)}`);
  });
  page.on("pageerror", e => push({ time: new Date().toISOString(), type: "pageerror", text: String(e?.message ?? e).slice(0, 500) }));
}

/** Join the running world on `page` as `user`. Throws with a plain reason when it can't. Returns {world, user, role}. */
export async function joinWorld(page, { foundryUrl, user, pass }) {
  await page.goto(foundryUrl + "/join", { waitUntil: "domcontentloaded", timeout: 30000 });
  /* Foundry 14 draws the join form with JavaScript a moment after the page loads, so wait for it */
  const sel = await page.waitForSelector("select[name=userId]", { timeout: 20000 }).catch(() => null);
  if (!sel) {
    const text = (await page.textContent("body").catch(() => "")) ?? "";
    if (/no active game/i.test(text)) throw new Error("No world is running in Foundry.");
    if (/administrator/i.test(text) || /\/auth/.test(page.url())) throw new Error("Foundry is on its setup screen (no world running).");
    throw new Error(`Foundry's join page isn't available (${page.url()}: "${text.replace(/\s+/g, " ").trim().slice(0, 80)}").`);
  }
  const ok = await page.evaluate(({ user, pass }) => {
    const s = document.querySelector("select[name=userId]");
    const o = [...s.options].find(o => o.text.trim() === user);
    if (!o) return false;
    s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true }));
    const pw = document.querySelector("input[name=password]"); if (pw && pass) pw.value = pass;
    document.querySelector("button[name=join]").click();
    return true;
  }, { user, pass: pass ?? "" });
  if (!ok) throw new Error(`Foundry has no user named "${user}".`);
  await page.waitForURL(/\/game/, { timeout: 30000 });
  await waitReady(page);
  await installHelpers(page);
  return page.evaluate(() => ({ world: game.world.title, user: game.user.name, role: game.user.role }));
}

/** A promise that rejects after ms (the work behind it is not stopped). */
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms).unref?.())]);

/** Wait until the game and the canvas are ready on `page`. */
export function waitReady(page, timeout = 120000) {
  return page.waitForFunction(() => window.game?.ready && window.canvas?.ready, null, { timeout });
}

/** Small helpers installed in the page once per join (and again after a reload, which clears them). */
export async function installHelpers(page) {
  await page.evaluate(() => {
    const jobs = window.__bridge?.jobs ?? {};
    window.__bridge = {
      jobs,
      /* plain text from Foundry HTML */
      text(html) { const d = document.createElement("div"); d.innerHTML = String(html ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|tr|section|blockquote)>/gi, "$&\n"); return d.textContent.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); },
      /* long work runs here and is polled with job_status */
      startJob(name, promise) {
        /* finished jobs are kept an hour, at most 50 of them (0.11.0) */
        const fin = Object.values(jobs).filter(j => j.done).sort((a, b) => b.ended - a.ended);
        fin.forEach((j, i) => { if (i >= 50 || Date.now() - j.ended > 3600000) delete jobs[j.id]; });
        const id = Math.random().toString(36).slice(2, 10);
        const job = { id, name, started: Date.now(), done: false };
        jobs[id] = job;
        promise.then(r => { job.done = true; job.ended = Date.now(); job.result = r; }, e => { job.done = true; job.ended = Date.now(); job.error = String(e?.message ?? e); });
        return id;
      }
    };
  });
}

/** Installed on the bridge's own page before every load (a world relaunch, a rejoin, and a reload Foundry starts by itself, such as turning a
    module on, which a helper installed after joining would miss): the bridge's user never shares its cursor. Foundry sends a GM's cursor to
    everyone the world's "show cursor" permission allows, and the bridge's account shares a role with real people, so the permission can't be used.
    Each page load gets a fresh `game.user`: the loop wraps its broadcastActivity once, drops `cursor` from it, and clears the shown one. */
export function hideCursorScript() {
  const t = setInterval(() => {
    const u = window.game?.user;
    if (!u || typeof u.broadcastActivity !== "function" || u.__bridgeNoCursor) return;
    const orig = u.broadcastActivity.bind(u);
    u.broadcastActivity = (data = {}, opts) => { if (data && "cursor" in data) { data = { ...data }; delete data.cursor; if (!Object.keys(data).length) return; } return orig(data, opts); };
    u.__bridgeNoCursor = true;
    try { orig({ cursor: null }); } catch {}
  }, 1000);
  window.addEventListener("pagehide", () => clearInterval(t));
}

/** Run a self-contained function in a page with a time limit. */
export async function evalOn(page, fn, arg, ms) {
  let timer;
  const guard = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`Foundry didn't answer within ${Math.round(ms / 1000)} s.`)), ms); });
  try { return await Promise.race([page.evaluate(fn, arg), guard]); }
  finally { clearTimeout(timer); }
}

/** In the page: which world runs, how long it has run (ms, by the server's own count) and whether it is paused. */
async function launchFacts() {
  const s = await (await fetch("/api/status", { signal: AbortSignal.timeout(8000) })).json();
  return { world: s.active ? s.world : null, uptime: s.uptime, paused: game.paused };
}

/** Reload a joined page, optionally clearing the browser cache first (module files are cached for hours). Reinstalls the helpers. */
export async function reloadPage(page, { clearCache = false } = {}) {
  if (clearCache) { const cdp = await page.context().newCDPSession(page); try { await cdp.send("Network.clearBrowserCache"); } finally { await cdp.detach().catch(() => {}); } }
  const t0 = Date.now();
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  if (!/\/game/.test(page.url())) return { ready: false, url: page.url(), seconds: Math.round((Date.now() - t0) / 1000) };
  await waitReady(page);
  await installHelpers(page);
  return { ready: true, url: page.url(), seconds: Math.round((Date.now() - t0) / 1000) };
}

export class FoundryClient {
  constructor(cfg, log) {
    this.cfg = cfg; this.log = log;
    this.browser = null; this.page = null;
    this.state = "stopped";      /* stopped | starting | joining | ready | down */
    this.lastError = null; this.since = null;
    this.watch = null;
    this.console = [];           /* last console messages of the page */
  }

  get name() { return this.cfg.foundryUser; }

  /** Start the browser and join. A browser that won't start is tried again every 30 s (the reason in /health), never a crash (0.11.0);
      a browser that dies later is started again the same way. Resolves once the browser is up (the join may still be failing). */
  async start() {
    if (this.browser || this.stopping) return;
    if (!this.watch) this.watch = setInterval(() => { if (!this.checking) { this.checking = true; this.check().catch(() => {}).finally(() => { this.checking = false; }); } }, 15000);
    this.state = "starting";
    let browser;
    try {
      browser = await chromium.launch(launchOptions(this.cfg));
      const ctx = await browser.newContext({ viewport: VIEWPORT, ignoreHTTPSErrors: localFoundry(this.cfg.foundryUrl) });
      const page = await this.openPage(ctx);
      this.browser = browser; this.page = page;
    } catch (e) {
      await browser?.close().catch(() => {});
      const msg = `the browser didn't start: ${String(e?.message ?? e).split("\n")[0]}`;
      this.state = "down"; if (msg !== this.lastError) this.log("foundry", `${msg} (trying again in 30 s)`); this.lastError = msg;
      if (!this.stopping) { clearTimeout(this.retry); this.retry = setTimeout(() => this.start().catch(() => {}), this.cfg.browserRetryMs ?? 30000); }
      return false;
    }
    browser.on("disconnected", () => {
      if (this.browser !== browser) return;
      this.browser = null; this.page = null;
      if (this.stopping) return;
      this.state = "down"; this.lastError = "the browser closed"; this.log("foundry", "the browser closed: starting it again");
      clearTimeout(this.retry); this.retry = setTimeout(() => this.start().catch(() => {}), 2000);
    });
    this.launched = true;
    if (this.onLaunch) { const f = this.onLaunch; this.onLaunch = null; try { f(); } catch { /* the record can't be written: the launcher counts on */ } }
    this.join().catch(e => this.fail(e));
    return true;
  }

  async openPage(ctx) {
    const page = await ctx.newPage();
    if (this.cfg.hideCursor !== false) await page.addInitScript(hideCursorScript);
    watchConsole(page, this.console, this.log, "foundry");
    page.on("crash", () => { if (this.page !== page) return; this.state = "down"; this.lastError = "page crashed"; });
    return page;
  }

  /** Leave Foundry (0.19.0), also out of a join that is stuck, and stay out until rejoin(): for seeing whether anyone else is connected, and for
      starting afresh. Never throws. The page is replaced, because a stuck join goes on waiting on its page for up to two minutes. */
  async leave() {
    this.held = true;
    const old = this.page; if (!old) return;
    await withTimeout(old.evaluate(() => { try { window.game?.socket?.disconnect(); } catch {} }), 3000).catch(() => {});
    const opening = this.openPage(old.context());
    const page = await withTimeout(opening, 15000).catch(() => null);
    this.state = "down";
    if (!page) { /* no new page: keep the old one, off Foundry, and close the new one should it still come */
      opening.then(p => p.close()).catch(() => {});
      await withTimeout(old.goto("about:blank", { timeout: 5000 }), 6000).catch(() => {}); return;
    }
    this.page = page;
    await withTimeout(old.close(), 10000).catch(() => {});
  }
  /** Let the watchdog join again after leave(). */
  rejoin() { this.held = false; }

  async stop() {
    this.stopping = true;
    clearInterval(this.watch); this.watch = null; clearTimeout(this.retry);
    await this.browser?.close().catch(() => {}); this.browser = null; this.page = null; this.state = "stopped";
  }

  /** Join the running world as the configured user. */
  async join() {
    if (this.held) throw new Error("staying out while the world is switched");
    this.state = "joining";
    const page = this.page;
    let info;
    try { info = await joinWorld(page, { foundryUrl: this.cfg.foundryUrl, user: this.cfg.foundryUser, pass: this.cfg.foundryPassword }); }
    catch (e) { if (page !== this.page) return; throw e; }   /* leave() replaced the page: that join is over */
    if (page !== this.page) return;
    this.state = "ready"; this.lastError = null; this.since = new Date().toISOString();
    this.log("foundry", `joined "${info.world}" as ${info.user} (role ${info.role})`);
    this.launchSeen = false; await this.unpauseLaunch();
    if (info.role < 3) this.log("foundry", "warning: the bridge user is not a GM, most tools will be refused by Foundry");
  }

  /** Foundry starts every world paused: unpause a world in unpauseWorlds once after each launch (0.23.3). A pause made later by a person is never
      undone: a launch is known by its start time (now less the server's uptime), it is dealt with once, that is remembered in dataDir across
      bridge restarts, and a world up longer than unpauseWithinS is left as it is. A look that fails is made again by the watchdog. Never throws. */
  async unpauseLaunch() {
    const worlds = this.cfg.unpauseWorlds;
    if (this.launchSeen || !Array.isArray(worlds) || !worlds.length) return;
    try {
      const f = await withTimeout(this.page.evaluate(launchFacts), 10000);
      if (!worlds.includes(f.world) || !Number.isFinite(f.uptime) || f.uptime > (this.cfg.unpauseWithinS ?? 300) * 1000) { this.launchSeen = true; return; }
      const at = Date.now() - f.uptime, file = path.join(this.cfg.dataDir, "launch-unpaused.json");
      let last = null; try { last = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* the first one */ }
      if (last?.world === f.world && Math.abs(last.at - at) < 10000) { this.launchSeen = true; return; }
      /* written first: if it can't be, the world stays paused rather than being unpaused again and again */
      fs.writeFileSync(file, JSON.stringify({ world: f.world, at }));
      this.launchSeen = true;
      if (!f.paused) return;
      await withTimeout(this.page.evaluate(() => { game.togglePause(false, { broadcast: true }); }), 10000);
      this.log("foundry", `unpaused "${f.world}" after its launch`);
    } catch (e) { this.log("foundry", `couldn't look whether the world needs unpausing: ${String(e?.message ?? e).split("\n")[0]}`); }
  }

  /** Reload the page (the watchdog stands back while it happens). Rejoins if the reload lands on the join screen. */
  async reload(opts) {
    if (!this.page) throw new Error("The bridge's browser isn't running.");
    this.state = "joining";
    try {
      const r = await reloadPage(this.page, opts);
      if (!r.ready) { await this.join(); return { ...r, ready: true, rejoined: true }; }
      this.state = "ready";
      return r;
    } catch (e) { this.fail(e); throw e; }
  }

  /** Watchdog: notice a restart or a dropped connection and rejoin. */
  async check() {
    if (!this.page || this.held || this.state === "joining" || this.state === "starting") return;
    let alive = false;
    try {
      alive = await withTimeout(this.page.evaluate(() => !!(window.game?.ready && game.socket?.connected && location.pathname.endsWith("/game"))), 10000).catch(() => false);
    } catch { alive = false; }
    if (alive) {
      /* a reload Foundry made by itself (a module turned on) keeps the login but clears the helpers: put them back */
      if (!(await withTimeout(this.page.evaluate(() => !!window.__bridge), 10000).catch(() => true))) { await installHelpers(this.page).catch(() => {}); this.log("foundry", "the page reloaded itself: helpers put back"); }
      if (this.state !== "ready") { this.state = "ready"; this.launchSeen = false; this.log("foundry", "connection is back"); }
      await this.unpauseLaunch(); return; }
    if (this.state === "ready") this.log("foundry", "connection lost, will rejoin");
    this.state = "down";
    try { await this.join(); } catch (e) { this.fail(e); }
  }

  /** Remember why joining failed; log it once per distinct reason, since the watchdog retries every 15 s. */
  fail(e) {
    const msg = String(e?.message ?? e);
    this.state = "down";
    if (msg !== this.lastError) this.log("foundry", `can't join: ${msg} (will keep trying)`);
    this.lastError = msg;
  }

  /** Run a function inside the Foundry page. `fn` must be self-contained; `arg` is JSON. */
  async eval(fn, arg, { timeout } = {}) {
    if (this.state !== "ready") throw new Error(`Foundry isn't connected (${this.state}${this.lastError ? ": " + this.lastError : ""}).`);
    return evalOn(this.page, fn, arg, timeout ?? this.cfg.evalTimeoutMs);
  }

  status() { return { state: this.state, since: this.since, error: this.lastError, user: this.cfg.foundryUser, foundryUrl: this.cfg.foundryUrl}; }
}
