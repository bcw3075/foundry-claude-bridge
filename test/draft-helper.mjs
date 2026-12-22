/* The draft helper's tests (0.16.0), run by test/run.mjs against its bridge (draftPainter on, the test key) once the door's own checks are
   done: the helper (helper/draft-helper.mjs) as a child process, a stand-in ComfyUI (test/stub-comfy.mjs, started by the helper the way it
   starts the real one) and a stand-in for resize.py (test/stub-resize.mjs; the real one runs once when Pillow is there). The painter file and
   workflow are made up here. */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { signDraft, imageSize, workingSize, buildCaption, patchWorkflow, lockPid, alive, isLoopback, bridgeOrigin, photoTooBig, readCapped, cleanName, comfyDeadline, loadConfig, Helper, voteFits, voteSaid } from "../helper/draft-helper.mjs";
import { verifyDraft } from "../src/draft.mjs";
import { png } from "./stub-comfy.mjs";

export async function helperTests({ check, call, PUB, DPRIV, DKEY, ROOT, dataDir }) {
  const DIR = "worlds/pf2-test/angel-map-generator", DM = "local-klein", W = path.join(dataDir, "helper");
  fs.rmSync(W, { recursive: true, force: true }); fs.mkdirSync(path.join(W, "input"), { recursive: true });
  const HELPER = path.join(ROOT, "helper", "draft-helper.mjs"), COMFY = path.join(ROOT, "test", "stub-comfy.mjs");
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (f, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(200); } return false; };
  const dask = (seq, extra = "") => call("run_script", { code: `window.__stubPaint.asks.push({ kind: 'paint', sceneId: 'sDraft', seq: ${seq}, floor: 'ground', src: '${DIR}/sDraft-ground-sized-x.jpg', prompt: 'Repaint this.', aspect: '3:2', size: '1K', world: 'pf2-test', dir: '${DIR}', model: '${DM}' ${extra} }); return 1` });
  const bySeq = async s => (await call("run_script", { code: `return JSON.parse(JSON.stringify(window.__stubPaint.answers.find(x => x.seq === ${s}) ?? null))` })).data?.res ?? null;
  const pstat = async () => (await call("foundry_status", {})).data?.paint?.draft;
  const up = async port => { try { return (await fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } };
  const calls = rec => { try { return fs.readFileSync(rec, "utf8").trim().split("\n").map(l => JSON.parse(l)); } catch { return []; } };
  const stubPids = [];

  /* a made-up painter file and workflow (the real ones stay on the PC) */
  const painter = { round: "t3", lora: "test-lora-t3.safetensors", size: { megapixels: 1, multiple: 16 },
    caption: { start: "paint this plan as a test picture, ", setting: { indoor: "inside a test hall", cave: "under a test hill" }, walls: { brick: "red brick walls", glass: "glass walls" }, floor: { tile: "tiled floor" }, stairs: "a test staircase", join: "; ", end: ". keep all lines." } };
  const workflow = { 4: { class_type: "Load", inputs: { image: "x.png" } }, 5: { class_type: "Scale", inputs: { width: 1, height: 1 } }, 7: { class_type: "Text", inputs: { text: "" } }, 12: { class_type: "Latent", inputs: { width: 1, height: 1 } },
    13: { class_type: "Steps", inputs: { width: 1, height: 1 } }, 15: { class_type: "Noise", inputs: { noise_seed: 0 } }, 19: { class_type: "Save", inputs: { images: ["18", 0] } }, 30: { class_type: "Lora", inputs: { lora_name: "old.safetensors" } } };
  fs.writeFileSync(path.join(W, "painter.json"), JSON.stringify(painter)); fs.writeFileSync(path.join(W, "workflow.json"), JSON.stringify(workflow));
  const keyFile = path.join(W, "key.pem"); fs.writeFileSync(keyFile, DPRIV.export({ format: "pem", type: "pkcs8" }));
  /* each config is written with a byte-order mark and CRLF line ends, as Notepad would */
  const conf = (name, port, over = {}, comfy = []) => {
    const rec = path.join(W, `${name}.calls`), file = path.join(W, `${name}.json`);
    const c = { bridgeUrl: PUB, keyFile, root: W, comfyUrl: `http://127.0.0.1:${port}`, comfyInput: path.join(W, "input"), comfyStart: [process.execPath, COMFY, "--port", String(port), "--record", rec, ...comfy], comfyStartS: 15,
      python: process.execPath, resizeScript: path.join(ROOT, "test", "stub-resize.mjs"), painterFile: path.join(W, "painter.json"), workflowFile: path.join(W, "workflow.json"), pollS: 1, logFile: path.join(W, "helper.log"), ...over };
    fs.writeFileSync(file, "\uFEFF" + JSON.stringify(c, null, 2).replace(/\n/g, "\r\n")); return { file, rec };
  };
  const run = (file, args = ["--once"]) => {
    const p = spawn(process.execPath, [HELPER, "--config", file, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = ""; p.stdout.on("data", d => { out += d; }); p.stderr.on("data", d => { err += d; });
    const done = new Promise(r => { const t = setTimeout(() => p.kill("SIGKILL"), 40000); p.on("exit", code => { clearTimeout(t); r({ code, out, err }); }); });
    return { p, done };
  };
  const flag = n => path.join(W, n);

  try {
    /* end to end: a stale training lock (a dead process id) is ignored, the helper starts its ComfyUI, takes the job and sends the painting */
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    fs.writeFileSync(flag("training.lock"), JSON.stringify({ round: "t9", pid: dead }));
    await dask(800, ", draftWaitS: 60, draft: { setting: 'cave', walls: 'brick', floor: 'marble', stairs: true }");
    await waitFor(async () => (await pstat())?.waiting === 1);
    const e2e = conf("e2e", 30871), r1 = await run(e2e.file).done;
    await waitFor(async () => !!(await bySeq(800)));
    const a800 = await bySeq(800), c1 = calls(e2e.rec), pr = c1.find(x => x.path === "/prompt")?.body?.prompt, saved = path.join(ROOT, "test", ".foundry", "Data", ...`${DIR}/sDraft-ground-paint-800.png`.split("/"));
    const want = "paint this plan as a test picture, under a test hill; red brick walls; a test staircase. keep all lines.";
    check("helper: end to end, one draft ask painted through the helper (path, the painter file's round, cost 0), a stale training lock ignored",
      r1.code === 0 && a800?.path === `${DIR}/sDraft-ground-paint-800.png` && a800.draft?.round === "t3" && a800.cost === 0 && a800.model === DM && fs.existsSync(saved) && imageSize(fs.readFileSync(saved))?.w === 64,
      JSON.stringify({ code: r1.code, a800, err: r1.err.slice(-300), out: r1.out.slice(-400) }));
    check("helper: the stand-in ComfyUI got the caption built from the facts (an unknown floor adds nothing), the size rounded to 16 in all three nodes, the round's LoRA, a 32-bit seed and the photo's copy",
      pr?.["7"]?.inputs?.text === want && ["5", "12", "13"].every(n => pr[n].inputs.width === 1248 && pr[n].inputs.height === 832) && pr["30"].inputs.lora_name === "test-lora-t3.safetensors"
      && Number.isInteger(pr["15"].inputs.noise_seed) && pr["15"].inputs.noise_seed >= 0 && pr["15"].inputs.noise_seed < 2 ** 32 && /^draft-[0-9a-f]{32}\.jpg$/.test(pr["4"].inputs.image) && c1.some(x => x.path === "/view"),
      JSON.stringify(pr && { text: pr["7"].inputs.text, size: [pr["5"].inputs.width, pr["5"].inputs.height], image: pr["4"].inputs.image }));
    check("helper: afterwards the photo's copy is gone from ComfyUI's input, --once stopped the ComfyUI it started, and the log holds no key",
      fs.readdirSync(path.join(W, "input")).length === 0 && await waitFor(async () => !(await up(30871)), 5000) && !/PRIVATE|BEGIN/.test(fs.readFileSync(path.join(W, "helper.log"), "utf8") + r1.out + r1.err), fs.readdirSync(path.join(W, "input")).join(","));
    fs.rmSync(flag("training.lock"), { force: true });

    /* pause.flag present: paused, nothing taken, ComfyUI never started */
    fs.writeFileSync(flag("pause.flag"), ""); fs.writeFileSync(flag("want-card.flag"), "draft helper, 2026-12-01T00:00:00.000Z\n");   /* left by an earlier helper */
    await dask(801, ", draftWaitS: 60"); await waitFor(async () => (await pstat())?.waiting === 1);
    const pz = conf("paused", 30872), r2 = await run(pz.file).done, st2 = await pstat();
    check("helper: with pause.flag there it reports paused and takes nothing (ComfyUI not started); a want-card.flag an earlier helper left is removed at start", r2.code === 0 && st2.helper.state === "paused" && st2.waiting === 1 && st2.taken === 0 && calls(pz.rec).length === 0 && !fs.existsSync(flag("want-card.flag")), JSON.stringify({ st2, out: r2.out.slice(-200) }));
    fs.rmSync(flag("pause.flag"), { force: true });

    /* pause.flag appearing mid-job (the stand-in never finishes): /interrupt, its ComfyUI stopped, then the ask answered failed with paused words within 5 s */
    const mid = conf("midjob", 30873, {}, ["--delay", "-1"]), h3 = run(mid.file);
    const prompted = await waitFor(async () => calls(mid.rec).some(x => x.path === "/prompt"), 20000);
    fs.writeFileSync(flag("pause.flag"), ""); const tp = Date.now();
    const answered = await waitFor(async () => !!(await bySeq(801)), 5000), took = Date.now() - tp, a801 = await bySeq(801), r3 = await h3.done, c3 = calls(mid.rec);
    check("helper: pause.flag appearing mid-job interrupts ComfyUI, stops it, and answers the ask failed with paused words within 5 s (no /free: ComfyUI is stopped anyway)",
      prompted && answered && took < 5000 && a801?.failed === "The draft painter on the PC stopped: paused for the PC's owner" && a801.draft?.state === "paused" && c3.some(x => x.path === "/interrupt")
      && !c3.some(x => x.path === "/free") && r3.code === 0 && await waitFor(async () => !(await up(30873)), 2000),
      JSON.stringify({ prompted, answered, took, a801, paths: c3.map(x => x.path).filter(p => p !== "/system_stats"), out: r3.out.slice(-300) }));
    fs.rmSync(flag("pause.flag"), { force: true });

    /* a live training lock: busy ("training"), want-card.flag made while a job waits and removed once nothing waits (wantCardHoldS 1 here) */
    fs.writeFileSync(flag("training.lock"), `round t9\r\npid ${process.pid}\r\n`);
    await dask(802, ", draftWaitS: 3");
    const tr = conf("training", 30874, { wantCardHoldS: 1 }), h4 = run(tr.file, []);
    const made = await waitFor(() => fs.existsSync(flag("want-card.flag")), 8000), st4 = await pstat();
    await waitFor(async () => !!(await bySeq(802)), 10000); const a802 = await bySeq(802);
    const removed = await waitFor(() => !fs.existsSync(flag("want-card.flag")), 8000);
    h4.p.kill("SIGTERM"); const r4 = await h4.done;
    check("helper: a live training lock means busy (training); want-card.flag is made while a job waits and removed after; ComfyUI isn't started",
      made && st4.helper.state === "busy" && /^The draft painter on the PC is busy \(training\)/.test(a802?.failed ?? "") && removed && calls(tr.rec).length === 0, JSON.stringify({ made, st4: st4?.helper, a802: a802?.failed, removed, out: r4.out.slice(-300) }));
    fs.rmSync(flag("training.lock"), { force: true });

    /* review 2 (H8): stopped while training holds the card and a job waits: the want-card.flag it made is removed on the way out */
    fs.writeFileSync(flag("training.lock"), `pid ${process.pid}\n`);
    await dask(813, ", draftWaitS: 3");
    const tw = conf("trainstop", 30885, { wantCardHoldS: 60 }), h4b = run(tw.file, []);
    const made2 = await waitFor(() => fs.existsSync(flag("want-card.flag")), 8000); h4b.p.kill("SIGTERM"); const r4b = await h4b.done;
    check("helper: stopped (SIGTERM) after making want-card.flag, it removes the flag on the way out", made2 && !fs.existsSync(flag("want-card.flag")) && r4b.code === 0, JSON.stringify({ made2, out: r4b.out.slice(-300) }));
    await waitFor(async () => !!(await bySeq(813)), 10000);
    fs.rmSync(flag("training.lock"), { force: true });

    /* too little free memory on the card: busy, nothing taken; a want-card.flag someone else made is left alone at start */
    fs.writeFileSync(flag("want-card.flag"), "the trainer's own\n");
    await dask(803, ", draftWaitS: 4"); await waitFor(async () => (await pstat())?.waiting === 1);
    const lv = conf("lowvram", 30875, {}, ["--vram", "4000"]), r5 = await run(lv.file).done, st5 = await pstat(), c5 = calls(lv.rec);
    const kept = fs.existsSync(flag("want-card.flag")); fs.rmSync(flag("want-card.flag"), { force: true });
    await waitFor(async () => !!(await bySeq(803)), 10000); const a803 = await bySeq(803);
    check("helper: with too little free graphics memory it reports busy and takes nothing", r5.code === 0 && st5.helper.state === "busy" && st5.taken === 0 && c5.some(x => x.path === "/system_stats") && !c5.some(x => x.path === "/prompt")
      && /is busy \(the graphics card is in use\)/.test(a803?.failed ?? "") && kept, JSON.stringify({ st5: st5?.helper, a803: a803?.failed, kept, out: r5.out.slice(-300) }));

    /* review 2: little free memory because this helper's own ComfyUI holds its model already: that memory is its own, so the job is taken */
    await dask(809, ", draftWaitS: 20"); await waitFor(async () => (await pstat())?.waiting === 1);
    const own = conf("ownvram", 30879, {}, ["--vram", "2000", "--held", "12000"]), r5b = await run(own.file).done;
    await waitFor(async () => !!(await bySeq(809)), 10000); const a809 = await bySeq(809);
    check("helper: memory its own ComfyUI already holds doesn't count against it (a second job is still painted)", r5b.code === 0 && !!a809?.path && calls(own.rec).some(x => x.path === "/prompt"), JSON.stringify({ a809, out: r5b.out.slice(-300) }));

    /* review 2 (H4): pause.flag appearing during the resize kills the resize at once and gives the job up in paused words */
    const slow = path.join(W, "slow-resize.mjs"), mark = path.join(W, "slow-resize.pid");
    fs.writeFileSync(slow, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(mark)}, String(process.pid)); setTimeout(() => {}, 30000);\n`); fs.rmSync(mark, { force: true });
    await dask(810, ", draftWaitS: 20"); await waitFor(async () => (await pstat())?.waiting === 1);
    const sr = conf("slowresize", 30880, { resizeScript: slow }, ["--delay", "0"]), h10 = run(sr.file);
    let inResize = false; for (let i = 0; i < 400 && !(inResize = fs.existsSync(mark)); i++) await sleep(25);
    fs.writeFileSync(flag("pause.flag"), ""); const tr0 = Date.now();
    const ans10 = await waitFor(async () => !!(await bySeq(810)), 5000), took10 = Date.now() - tr0, a810 = await bySeq(810), r10b = await h10.done, rpid = inResize ? +fs.readFileSync(mark, "utf8") : 0;
    check("helper: pause.flag during the resize kills the resize child and answers the ask failed with paused words within 3 s",
      inResize && ans10 && took10 < 3000 && a810?.failed === "The draft painter on the PC stopped: paused for the PC's owner" && rpid > 0 && !alive(rpid) && r10b.code === 0, JSON.stringify({ inResize, took10, a810: a810?.failed, rpid, out: r10b.out.slice(-300) }));
    fs.rmSync(flag("pause.flag"), { force: true });

    /* review 2 (H5): the job's deadlineS (3 s in the tests): it stops waiting for ComfyUI while there is still time to say so, and gives the job up in words */
    await dask(811, ", draftWaitS: 20"); await waitFor(async () => (await pstat())?.waiting === 1);
    const dl = conf("deadline", 30881, {}, ["--delay", "-1"]), r11 = await run(dl.file).done; await waitFor(async () => !!(await bySeq(811)), 5000); const a811 = await bySeq(811);
    check("helper: with the job's deadlineS nearly used up it stops waiting for ComfyUI and gives the job up in words (before the bridge's own time runs out)",
      /^The draft painter on the PC stopped: ComfyUI didn't finish in time to send the painting back \(the bridge gave the job 3 s\)/.test(a811?.failed ?? "") && r11.code === 0, JSON.stringify({ a811, out: r11.out.slice(-300) }));

    /* review 2 (H8): stopped (SIGTERM) with a job in hand: the bridge is told the job failed before the helper exits */
    await dask(812, ", draftWaitS: 20"); await waitFor(async () => (await pstat())?.waiting === 1);
    const sj = conf("stopjob", 30883, {}, ["--delay", "-1"]), h12 = run(sj.file, []);
    const pr12 = await waitFor(async () => calls(sj.rec).some(x => x.path === "/prompt"), 10000); h12.p.kill("SIGTERM"); const r12 = await h12.done;
    await waitFor(async () => !!(await bySeq(812)), 3000); const a812 = await bySeq(812);
    check("helper: stopped with a job in hand it tells the bridge the job failed, and stops its ComfyUI", pr12 && a812?.failed === "The draft painter on the PC stopped: the helper on the PC was stopped" && r12.code === 0 && await waitFor(async () => !(await up(30883)), 3000),
      JSON.stringify({ pr12, a812: a812?.failed, out: r12.out.slice(-300) }));

    /* review 2 (H2): a photograph whose header declares 9000 x 1000 is given up in words, never sent to ComfyUI */
    await dask(814, `, draftWaitS: 20, src: '${DIR}/sDraft-ground-huge-x.jpg'`); await waitFor(async () => (await pstat())?.waiting === 1);
    const hg = conf("huge", 30884), r14 = await run(hg.file).done; await waitFor(async () => !!(await bySeq(814)), 5000); const a814 = await bySeq(814);
    check("helper: a photograph declaring a side over 8192 is given up in words and never reaches ComfyUI", /the photograph is too large \(9000 x 1000; at most 8192 a side and 40,000,000 pixels\)/.test(a814?.failed ?? "") && !calls(hg.rec).some(x => x.path === "/prompt") && r14.code === 0,
      JSON.stringify({ a814: a814?.failed, out: r14.out.slice(-300) }));

    /* review 2 (H3, H1), in this process: the idle and pause stops run before any network call (the bridge here can't be reached), startComfy
       sets lastWork; a bridge that answers with a redirect isn't followed */
    { const ic = conf("idle", 30882, { idleCloseS: 1, bridgeUrl: "http://127.0.0.1:9" }), hi = new Helper(loadConfig(ic.file), { quiet: true });
      const tS = Date.now(); await hi.startComfy(); const lw = hi.lastWork; hi.lastWork = Date.now() - 5000;
      let threw = 0; try { await hi.pass(); } catch { threw++; }
      const idleStop = await waitFor(async () => !(await up(30882)), 5000);
      await hi.startComfy(); fs.writeFileSync(flag("pause.flag"), ""); try { await hi.pass(); } catch { threw++; }
      const pauseStop = await waitFor(async () => !(await up(30882)), 5000); fs.rmSync(flag("pause.flag"), { force: true });
      let hits = 0; const rd = await new Promise(r => { const x = http.createServer((q, s2) => { hits++; s2.writeHead(302, { location: "http://127.0.0.1:9/draft/next" }); s2.end(); }).listen(0, "127.0.0.1", () => r(x)); });
      const hr = new Helper(loadConfig(conf("redirect", 30886, { bridgeUrl: `http://127.0.0.1:${rd.address().port}` }).file), { quiet: true }); let rdErr = "";
      try { await hr.next("ready", null, "", false); } catch (e) { rdErr = e.message; } rd.close();
      check("helper: with the bridge unreachable, the idle stop and the pause stop still stop its ComfyUI; startComfy sets lastWork; a redirect from the bridge isn't followed",
        lw >= tS && threw === 2 && idleStop && pauseStop && hits === 1 && /couldn't reach the bridge/.test(rdErr), JSON.stringify({ lw: lw - tS, threw, idleStop, pauseStop, hits, rdErr })); }

    /* 0.18.0: the vote between three paintings, in this process against a stand-in bridge: how many paintings, which answer path, what was sent */
    { const posts = [], br = await new Promise(r => { const x = http.createServer((q, s2) => { const b = []; q.on("data", d => b.push(d)); q.on("end", () => { posts.push({ path: q.url, body: Buffer.concat(b) }); s2.writeHead(200, { "content-type": "application/json" }); s2.end('{"ok":true,"waiting":0,"job":null}'); }); }).listen(0, "127.0.0.1", () => r(x)); });
      const VREC = path.join(W, "vote.rec"), RREC = path.join(W, "resize.rec"), rzs = path.join(W, "vote-resize.mjs"), PH = png(128, 64);
      fs.writeFileSync(rzs, `import fs from "node:fs"; const [a, b, c] = process.argv.slice(2); fs.writeFileSync(${JSON.stringify(RREC)}, b); fs.copyFileSync(b, c);\n`);
      const VOTE = { v: 1, w: 128, h: 64, s: 64, rooms: [[4, 4, 120, 60, 0]], pieces: [], keep: [], lights: [] }; let port = 30890;
      const go = async (how, { job = {}, paint = {}, comfy = ["--delay", "0"], during = null, over = {} } = {}) => {
        process.env.VOTE_HOW = how; process.env.VOTE_REC = VREC; for (const f of [VREC, RREC]) fs.rmSync(f, { force: true }); posts.length = 0;
        const pf = path.join(W, "vote-painter.json"); fs.writeFileSync(pf, JSON.stringify({ ...painter, ...paint }));
        const c = conf(`vote${port}`, port, { bridgeUrl: `http://127.0.0.1:${br.address().port}`, votePython: process.execPath, voteScript: path.join(ROOT, "test", "stub-vote.mjs"), resizeScript: rzs, painterFile: pf, voteS: 2, ...over }, comfy), h = new Helper(loadConfig(c.file), { quiet: true }); port++;
        h.voteCheck(); const says = h.votes(); await h.startComfy();
        const work = h.paint({ id: crypto.randomBytes(16).toString("hex"), deadlineS: 60, name: "v", facts: {}, vote: VOTE, photo: { data: PH.toString("base64") }, ...job }); if (during) await during(h); await work;
        const left = h.ours(); h.stopComfy("test"); const saw = fs.existsSync(VREC) ? JSON.parse(fs.readFileSync(VREC, "utf8")) : null, sent = posts.find(x => /answer/.test(x.path)), fail = posts.find(x => x.path === "/draft/fail");
        const pr = calls(c.rec).filter(x => x.path === "/prompt").map(x => x.body.prompt["15"].inputs.noise_seed);
        return { says, left, saw, how: sent?.path.split("/")[4] ?? null, sent: !!sent, plain: !!sent && /^\/draft\/answer\/[0-9a-f]{32}$/.test(sent.path), fail: fail ? JSON.parse(fail.body) : null, prompts: pr.length, seeds: new Set(pr).size, from: fs.existsSync(RREC) ? path.basename(fs.readFileSync(RREC, "utf8")) : null };
      };
      const v = await go("voted"), one = await go("voted", { job: { vote: undefined } });
      check("helper 0.18.0: a job with a vote paints three seeds, hands the three and the boxes to vote.py and answers .../voted; a job without one paints once and answers the plain path",
        v.says && v.how === "voted" && v.prompts === 3 && v.seeds === 3 && v.saw?.photo && v.saw.paintings === 3 && JSON.stringify(v.saw.facts) === JSON.stringify(VOTE) && v.from === null && one.plain && one.prompts === 1 && one.saw === null && one.from === "painted-0.png", JSON.stringify({ v, one }));
      const nf = await go("nofloor"), fd = await go("failed"), hang = await go("hang", { over: { voteS: 1 } });
      check("helper 0.18.0: no floor, a failed vote and one past voteS (killed) each send the best painting the script named, resized, with the word why",
        nf.how === "nofloor" && fd.how === "failed" && hang.how === "slow" && [nf, fd, hang].every(x => x.from === "painted-2.png" && x.sent && !x.fail) && !alive(hang.saw.pid), JSON.stringify({ nf, fd, hang }));
      const offp = await go("voted", { paint: { vote: false } }), noc = await go("nocheck"), size = await go("voted", { job: { vote: { ...VOTE, w: 127 } } });
      check("helper 0.18.0: `vote: false` in painter.json or missing packages: it says it doesn't vote; a vote asked anyway, or one for another photograph's size, is one painting, `failed`",
        !offp.says && !noc.says && size.says && [offp, noc, size].every(x => x.how === "failed" && x.prompts === 1 && x.from === "painted-0.png"), JSON.stringify({ offp, noc, size }));
      const late = await go("voted", { comfy: ["--delay", "900"], job: { deadlineS: 6 }, over: { voteS: 3 } });
      check("helper 0.18.0: with too little of the job's time left for the other paintings it sends the first, `slow`", late.how === "slow" && late.prompts < 4 && late.from === "painted-0.png" && !late.fail, JSON.stringify(late));
      const inVote = () => waitFor(() => fs.existsSync(VREC), 8000);
      const train = await go("hang", { over: { voteS: 20 }, during: async () => { await inVote(); fs.writeFileSync(flag("training.lock"), `pid ${process.pid}\n`); } }); fs.rmSync(flag("training.lock"), { force: true });
      let t0 = 0; const ps = await go("hang", { over: { voteS: 20 }, during: async () => { await inVote(); fs.writeFileSync(flag("pause.flag"), ""); t0 = Date.now(); } }), psMs = Date.now() - t0; fs.rmSync(flag("pause.flag"), { force: true });
      const mid3 = await go("voted", { comfy: ["--delay", "700"], during: async h => { await waitFor(() => fs.existsSync(path.join(W, `vote${port - 1}.calls`)) && calls(path.join(W, `vote${port - 1}.calls`)).filter(x => x.path === "/prompt").length === 2, 8000); fs.writeFileSync(flag("pause.flag"), ""); } }); fs.rmSync(flag("pause.flag"), { force: true });
      check("helper 0.18.0: training taking the card ends the vote (killed, its ComfyUI stopped) and sends the best painting, `busy`; pause.flag during the vote or the second painting gives the job up and stops everything",
        train.how === "busy" && train.from === "painted-2.png" && !train.left && !alive(train.saw.pid) && !ps.sent && ps.fail?.state === "paused" && !ps.left && !alive(ps.saw.pid) && psMs < 4000 && !mid3.sent && mid3.fail?.state === "paused" && mid3.prompts === 2 && !mid3.left, JSON.stringify({ train, ps, psMs, mid3 }));
      /* the review's: stopped in the middle of a vote, the script goes too; an interrupt goes only to the ComfyUI it started */
      const sd = await go("hang", { over: { voteS: 20 }, during: async h => { await inVote(); await h.shutdown(); } });
      const none = await go("hang", { over: { voteS: 20 }, during: async h => { await inVote(); await waitFor(() => !!h.voteChild, 2000); h.stopComfy("gone"); fs.writeFileSync(flag("pause.flag"), ""); } }); fs.rmSync(flag("pause.flag"), { force: true });
      await waitFor(() => !alive(sd.saw.pid) && !alive(none.saw.pid), 2000);
      check("helper 0.18.0: stopping the helper during a vote kills vote.py and gives the job up; a ComfyUI it no longer runs gets no interrupt",
        !alive(sd.saw.pid) && !sd.left && !!sd.fail && !sd.sent && !alive(none.saw.pid) && none.fail?.state === "paused" && !calls(path.join(W, `vote${port - 1}.calls`)).some(x => x.path === "/interrupt"), JSON.stringify({ sd, none }));
      br.close(); delete process.env.VOTE_HOW; delete process.env.VOTE_REC;
      check("helper 0.18.0: voteFits, voteSaid", voteFits(VOTE, { w: 128, h: 64 }) && !voteFits({ ...VOTE, rooms: [] }, { w: 128, h: 64 }) && !voteFits({ ...VOTE, s: 32 }, { w: 128, h: 64 }) && !voteFits(null, null) && voteSaid('x\n{"base":1}\r\n{"how":"voted"}\n', "base") === 1 && voteSaid("x", "how") === null);
      /* the real vote.py, when its packages are there: a made-up thing on one painting's floor goes, the piece and all outside stay to the bit */
      const vc = spawnSync("python3", [path.join(ROOT, "helper", "vote.py"), "--check"], { encoding: "utf8" });
      if (vc.status === 0) {
        const vt = spawnSync("python3", [path.join(ROOT, "test", "vote-check.py")], { encoding: "utf8", timeout: 100000 }); let vj = null; try { vj = JSON.parse(vt.stdout); } catch { /* shown below */ }
        check("helper 0.18.0: vote.py takes a made-up thing off the floor, keeps the pieces and everything outside the rooms to the bit, never picks a base that lost a piece, and says nofloor for a full room", vt.status === 0 && vj && Object.values(vj).every(x => x === true), vt.stdout.slice(0, 400) + vt.stderr.slice(-400));
      } else console.log("(skipped: the real vote.py, scipy or PyMaxflow isn't installed)"); }

    /* a ComfyUI this helper didn't start: busy, never a workflow, an interrupt or a stop */
    const frec = path.join(W, "foreign.calls"), fc = spawn(process.execPath, [COMFY, "--port", "30876", "--record", frec], { stdio: "ignore" }); stubPids.push(fc.pid);
    await waitFor(() => up(30876), 5000);
    await dask(804, ", draftWaitS: 3"); await waitFor(async () => (await pstat())?.waiting === 1);
    const fg = conf("foreign", 30876), r6 = await run(fg.file).done, st6 = await pstat();
    await waitFor(async () => !!(await bySeq(804)), 10000); const a804 = await bySeq(804), c6 = calls(frec);
    check("helper: another ComfyUI on the port means busy; the helper never posts to it, interrupts it or stops it", r6.code === 0 && st6.helper.state === "busy" && /is busy \(another ComfyUI is running\)/.test(a804?.failed ?? "")
      && c6.filter(x => x.method).every(x => x.path === "/system_stats") && await up(30876), JSON.stringify({ st6: st6?.helper, a804: a804?.failed, paths: c6.map(x => x.path) }));
    fc.kill("SIGTERM");

    /* --status: one signed poll, the bridge's count and the helper's own state */
    const sc = conf("status", 30877), r7 = await run(sc.file, ["--status"]).done; let s7 = null; try { s7 = JSON.parse(r7.out); } catch { /* shown below */ }
    check("helper: --status prints the bridge's waiting count and the helper's state", r7.code === 0 && s7?.bridge?.waiting === 0 && s7.helper?.state === "ready" && s7.helper.comfy === "down" && s7.helper.round === "t3", JSON.stringify(s7) ?? r7.out.slice(0, 300) + r7.err.slice(0, 200));
    /* --selftest: no network */
    const r8 = await run(sc.file, ["--selftest"]).done; let s8 = null; try { s8 = JSON.parse(r8.out); } catch { /* shown below */ }
    check("helper: --selftest builds a caption and a size from the painter file without the network", r8.code === 0 && JSON.stringify(s8?.size) === "[1184,880]" && s8.caption === "paint this plan as a test picture, inside a test hall; red brick walls; tiled floor; a test staircase. keep all lines." && s8.round === "t3",
      s8 ? JSON.stringify({ size: s8.size, caption: s8.caption }) : r8.out.slice(0, 400) + r8.err.slice(0, 200));
    /* refused at start: a comfyUrl not on this PC, a bridgeUrl with a path or plain http elsewhere */
    const bad1 = conf("badcomfy", 30878, { comfyUrl: "http://192.0.2.7:8188" }), r9 = await run(bad1.file, ["--selftest"]).done;
    const bad2 = conf("badbridge", 30878, { bridgeUrl: "http://192.0.2.7/bridge" }), r10 = await run(bad2.file, ["--status"]).done;
    const bad3 = conf("badbat", 30878, { comfyStart: ["C:\\ComfyUI\\run_nvidia_gpu.BAT", "--port", "8189"] }), r9b = await run(bad3.file, ["--selftest"]).done;
    check("helper: a comfyUrl on another host is refused at start (and a bridgeUrl with a path, and a comfyStart that is a .bat)", r9.code === 1 && /comfyUrl must be on this PC/.test(r9.err) && r10.code === 1 && /bridgeUrl must be/.test(r10.err)
      && r9b.code === 1 && /a \.bat or \.cmd file needs a command shell/.test(r9b.err) && /powershell\.exe -NoProfile -ExecutionPolicy Bypass -File/.test(r9b.err), r9.err.slice(0, 200) + " | " + r10.err.slice(0, 200) + " | " + r9b.err.slice(0, 200));
    /* --init: makes a key once, never overwrites it, prints only the public half */
    const ik = path.join(W, "init", "my key.pem"), ic = conf("init", 30879, { keyFile: ik });
    const i1 = await run(ic.file, ["--init"]).done, pem1 = fs.existsSync(ik) ? fs.readFileSync(ik, "utf8") : "", i2 = await run(ic.file, ["--init"]).done, pem2 = fs.existsSync(ik) ? fs.readFileSync(ik, "utf8") : "";
    const pub = pem1 ? crypto.createPublicKey(crypto.createPrivateKey(pem1)).export({ format: "der", type: "spki" }).subarray(12).toString("base64") : null;
    check("helper: --init makes a key in a path with a space, never overwrites it, and prints only the public half", i1.code === 0 && i2.code === 0 && /PRIVATE KEY/.test(pem1) && pem1 === pem2 && i1.out.trim() === pub && i2.out.trim() === pub
      && !/PRIVATE|BEGIN/.test(i1.out + i1.err + i2.out + i2.err) && /already exists/.test(i2.err) && (process.platform === "win32" || (fs.statSync(ik).mode & 0o077) === 0), JSON.stringify({ o1: i1.out, o2: i2.out, e2: i2.err.slice(0, 120) }));
    /* the real resize.py, when Pillow is there */
    const py = spawnSync("python3", ["-c", "import PIL"], { encoding: "utf8" });
    if (py.status === 0) {
      fs.writeFileSync(path.join(W, "photo.png"), png(300, 200)); fs.writeFileSync(path.join(W, "painted.png"), png(64, 48, [10, 200, 30]));
      const rz = spawnSync("python3", [path.join(ROOT, "helper", "resize.py"), path.join(W, "photo.png"), path.join(W, "painted.png"), path.join(W, "resized.png")], { encoding: "utf8" });
      const sz = fs.existsSync(path.join(W, "resized.png")) ? imageSize(fs.readFileSync(path.join(W, "resized.png"))) : null;
      check("helper: resize.py (Pillow) writes the painting at the photo's exact size", rz.status === 0 && sz?.w === 300 && sz.h === 200, rz.stderr.slice(0, 200) + JSON.stringify(sz));
    } else console.log("(skipped: the real resize.py, Pillow isn't installed)");
    /* the pure parts */
    const now = Date.now(), body = Buffer.from('{"state":"ready"}'), hd = signDraft(DPRIV, "POST", "/draft/next", body, now);
    let missing = false; try { patchWorkflow(workflow, { image: "4", size: ["5"], caption: "7", seed: "15", lora: "99", out: "19" }, { image: "a", w: 1, h: 1, caption: "", seed: 1, lora: "x" }); } catch (e) { missing = /no node 99/.test(e.message); }
    let badOrigin = 0; for (const u of ["https://h.example/x", "http://h.example", "https://u:p@h.example", "nope"]) { try { bridgeOrigin(u); } catch { badOrigin++; } }
    check("helper: signDraft verifies with the bridge's verifyDraft; imageSize, workingSize, buildCaption, patchWorkflow, lockPid, alive, isLoopback, bridgeOrigin",
      verifyDraft({ draftHelperKey: DKEY }, { method: "POST", baseUrl: "/draft", path: "/next", headers: hd }, new Map(), now) === null && hd["x-draft-hash"] === crypto.createHash("sha256").update(body).digest("hex")
      && /signature/.test(verifyDraft({ draftHelperKey: DKEY }, { method: "POST", baseUrl: "/draft", path: "/fail", headers: hd }, new Map(), now))
      && JSON.stringify(workingSize(1600, 1200)) === "[1184,880]" && JSON.stringify(imageSize(png(5, 7))) === '{"w":5,"h":7,"ext":"png"}' && imageSize(Buffer.from("GIF89a")) === null
      && buildCaption(painter.caption, { setting: "nowhere", walls: "toString", stairs: "yes" }) === "paint this plan as a test picture, inside a test hall. keep all lines." && buildCaption(painter.caption, null).includes("inside a test hall")
      && missing && lockPid('{"round":"t1","pid":4242}') === 4242 && lockPid("round t1\r\npid 99\r\n") === 99 && lockPid("nothing") === null && alive(process.pid) && !alive(dead) && !alive(0)
      && isLoopback("http://127.0.0.1:8188") && isLoopback("http://localhost:8188") && isLoopback("http://[::1]:8188") && !isLoopback("http://127.0.0.1.example:8188") && !isLoopback("http://10.0.0.2:8188")
      && badOrigin === 4 && bridgeOrigin("https://h.example/") === "https://h.example" && bridgeOrigin("http://127.0.0.1:8790") === "http://127.0.0.1:8790");
    let capped = ""; try { await readCapped(new Response(Buffer.alloc(100)), 50); } catch (e) { capped = e.message; }
    check("helper: readCapped stops past its cap; photoTooBig; cleanName; comfyDeadline (30 s back, a third for a short deadline, none without one)",
      /over/.test(capped) && (await readCapped(new Response(Buffer.alloc(40)), 50)).length === 40 && photoTooBig({ w: 8192, h: 4000 }) === null && /too large/.test(photoTooBig({ w: 8193, h: 10 })) && /too large/.test(photoTooBig({ w: 7000, h: 7000 }))
      && cleanName("a b/../c\n\u001b[31m") === "abc31m" && cleanName(undefined) === "?" && cleanName("x".repeat(300)).length === 120
      && comfyDeadline(420, 0) === 390000 && comfyDeadline(3, 0) === 2000 && comfyDeadline(undefined, 0) === Infinity, capped);
  } finally {
    /* nothing the tests started is left running */
    for (const f of fs.existsSync(W) ? fs.readdirSync(W).filter(f => f.endsWith(".calls")) : []) { const pid = calls(path.join(W, f))[0]?.pid; if (pid) stubPids.push(pid); }
    for (const pid of stubPids) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    await call("run_script", { code: "window.__stubPaint.asks = []; return 1" });
  }
}
