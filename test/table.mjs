/* The table's door (0.24.0), without Foundry or a browser: `node test/table.mjs` alone, or from test/run.mjs. */
import crypto from "node:crypto";
import express from "express";
import { pathToFileURL } from "node:url";
import { TableLink, tableRoutes, cleanLine, saysName } from "../src/table.mjs";

export async function tableTests(check) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519"), other = crypto.generateKeyPairSync("ed25519").privateKey;
  const cfg = { tableKey: publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"), tableKeepMin: 30 }, logs = [];
  const link = new TableLink(cfg), app = express(); tableRoutes(app, cfg, link, (a, m) => logs.push(m));
  const srv = await new Promise(r => { const s = app.listen(0, "127.0.0.1", () => r(s)); }), base = `http://127.0.0.1:${srv.address().port}`;
  const sign = (body, { key = privateKey, time = Date.now(), path = "/table/lines" } = {}) => { const nonce = crypto.randomBytes(16).toString("hex"), hash = crypto.createHash("sha256").update(body).digest("hex");
    return { "x-draft-time": String(time), "x-draft-nonce": nonce, "x-draft-hash": hash, "x-draft-sig": crypto.sign(null, Buffer.from(`POST\n${path}\n${time}\n${nonce}\n${hash}`), key).toString("base64") }; };
  const post = async (v, o = {}) => { const b = Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v)); const r = await fetch(base + (o.url ?? "/table/lines"), { method: "POST", headers: o.headers ?? (o.unsigned ? {} : sign(o.signed ?? b, o)), body: b }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } return { status: r.status, text, json }; };
  const L = (n, text, role = "GM", who = "Gem") => ({ n, at: Date.now(), who, role, text }), S = (lines, more = {}) => ({ session: "s1", table: "t", lines, ...more });
  try {
    check("table: a name is heard as a whole word, in any case, through punctuation", saysName("So, ANGEL: what now?", ["angel"]) && saysName("hey V.A., look", ["V A"]) && !saysName("the angelic host", ["Angel"]) && !saysName("x", ["", "..."]));
    check("table: a line is cleaned, a broken one dropped", cleanLine({ n: 1, at: 5, who: "A\nB", role: "boss", text: " hi\u0000\n there " })?.text === "hi there" && cleanLine({ n: 1, at: 5, who: "A\nB", role: "boss", text: "x" }).role === "player" && [null, {}, { n: 0, at: 1, text: "x" }, { n: 1, at: "1", text: "x" }, { n: 1, at: 1, text: "  " }].every(v => cleanLine(v) === null));
    const bad = [await post(S([L(1, "secret words")]), { unsigned: true }), await post(S([L(1, "secret words")]), { key: other }), await post(S([L(1, "secret words")]), { time: Date.now() - 120e3 }), await post(S([L(1, "secret words")]), { path: "/draft/next" }), await post(S([L(1, "secret words")]), { signed: Buffer.from("{}") })];
    const q = await post(S([]), { url: "/table/lines?x=1" }), big = await post(Buffer.alloc(300000, 97)), junk = await post(Buffer.from("nope")), get = await fetch(base + "/table/lines"), many = await post(S(Array.from({ length: 201 }, (_, i) => L(i + 1, "x"))));
    check("table: unsigned, wrong key, stale, signed for another door and altered are 401; a query, an oversized, a broken and an overlong batch 400; GET reads nothing; nothing is kept",
      bad.every(r => r.status === 401 && r.text === "no") && [q, big, junk, many].every(r => r.status === 400) && get.status === 404 && link.lines.length === 0 && link.refused >= 9, JSON.stringify([bad.map(r => r.status), q.status, big.status, junk.status, many.status, get.status, link.refused]));
    const b1 = Buffer.from(JSON.stringify(S([L(1, "hello there")]))), h1 = sign(b1), ok = await post(b1, { headers: h1 }), rep = await post(b1, { headers: h1 });
    check("table: a signed batch is taken once; the same request again is refused", ok.status === 200 && ok.json.taken === 1 && ok.json.listening === false && rep.status === 401 && link.lines.length === 1);
    const twice = await post(S([L(1, "hello there"), L(2, "second")]));
    check("table: a line sent again in a new batch isn't doubled", twice.json.taken === 1 && twice.json.top === 2 && link.lines.length === 2);
    const hello = await link.listen({});
    check("table: the first listening call answers at once with the last lines and a listener number", hello.why === "hello" && hello.listener > 0 && hello.lines.length === 2 && hello.cursor === link.base + 2 && hello.lines[0].role === "GM");
    const C = n => link.base + n, A = { listener: hello.listener, names: ["Angel", "VA"], maxSeconds: 5, settleMs: 300 };
    let t0 = Date.now(), w = link.listen({ ...A, cursor: C(2) }); await post(S([L(3, "just talking", "player", "Kim")])); await new Promise(r => setTimeout(r, 300));
    await post(S([L(4, "Angel, what's the")])); await new Promise(r => setTimeout(r, 150)); await post(S([L(5, "range of a longbow?")])); let r = await w, took = Date.now() - t0;
    check("table: talk alone doesn't wake it; a name does, after the sentence's second piece, with every line since", r.why === "called" && r.lines.length === 3 && r.lines[1].toYou && !r.lines[0].toYou && r.cursor === C(5) && took < 1500, `${took} ms ${JSON.stringify(r)}`);
    r = await link.listen({ ...A, cursor: C(2) }); check("table: an old cursor gets the same lines again (a dropped call loses nothing)", r.lines.length === 3);
    await post(S([L(6, "I am Angel the bot", "angel", "Angel")])); t0 = Date.now(); r = await link.listen({ ...A, cursor: C(5), maxSeconds: 1 });
    check("table: the bot's own line never wakes it, and the time runs out with the line in hand", r.why === "time" && r.lines.length === 1 && Date.now() - t0 >= 900 && !r.lines[0].toYou, JSON.stringify(r));
    w = link.listen({ ...A, cursor: C(6), every: true }); await post(S([L(7, "anything")])); check("table: every: true wakes at any speech", (await w).why === "said");
    w = link.listen({ ...A, cursor: C(7) }); const n2 = await link.listen({}); r = await w; const r3 = await link.listen({ ...A, cursor: C(7) });
    check("table: a second chat takes over and the first is told, also while it waits", n2.listener === hello.listener + 1 && r.superseded === true && r3.superseded === true);
    const B = { ...A, listener: n2.listener }, ac = new AbortController(); w = link.listen({ ...B, cursor: C(7) }, { signal: ac.signal }); ac.abort(); r = await w;
    check("table: a caller that goes away leaves nothing waiting", r.why === "gone" && link.waiting.size === 0);
    let n = 0; r = await link.listen({ ...B, cursor: C(7) }, { extra: async () => ++n > 1 ? { notes: [{ from: "GM", text: "help" }] } : null }); check("table: a private GM note wakes it", r.why === "note" && r.notes[0].text === "help");
    w = link.listen({ ...B, cursor: C(7) }); await post(S([L(8, "bye")], { ended: true })); r = await w; check("table: the session's end wakes it", r.why === "ended" && r.session.ended === true);
    await post({ session: "s2", table: "t", lines: [L(1, "new day")] }); r = await link.listen({ ...B, cursor: C(8), maxSeconds: 0 }); check("table: a new session starts its own count, the cursor goes on", r.lines.length === 1 && r.cursor === C(9) && r.session.ended === false);
    /* review 1: an end without lines, two tables at once, a busy table, a time no clock has */
    w = link.listen({ ...B, cursor: C(9) }); await post({ session: "s2", table: "t", lines: [], ended: true }); r = await w; const r5 = await link.listen({ ...B, cursor: C(9), maxSeconds: 0 });
    check("table: an end that brings no lines wakes it too, once", r.why === "ended" && r5.why === "time", JSON.stringify([r.why, r5.why]));
    const two = new TableLink(cfg), T = (id, n) => two.take({ session: id, table: id, lines: [L(n, id + n)] }); T("a", 1); T("b", 1); T("a", 1); T("a", 2); two.take({ session: "b", table: "b", lines: [], ended: true }); T("a", 3); r = await two.listen({});
    check("table: two tables at once: nothing doubled, one's end isn't the other's, the other table's lines say so", r.lines.length === 4 && r.session.table === "a" && !r.session.ended && r.lines.filter(l => l.table === "b").length === 1, JSON.stringify(r));
    { const busy = new TableLink(cfg), h = await busy.listen({}); let k = 0; const say = () => busy.take({ session: "a", table: "a", lines: [L(++k, k === 1 ? "VA?" : "chatter", "player", "Kim")] }), iv = setInterval(say, 100); say(); const t = Date.now(); r = await busy.listen({ listener: h.listener, cursor: h.cursor, names: ["VA"], maxSeconds: 5, settleMs: 300 }); clearInterval(iv);
      check("table: at a busy table a name still wakes it soon", r.why === "called" && Date.now() - t < 1200, `${Date.now() - t} ms`); }
    check("table: a time no clock has is dropped", cleanLine({ n: 1, at: 1e300, text: "x" }) === null);
    const far = await link.listen({ ...B, cursor: 42, maxSeconds: 0 }); check("table: a cursor from before a restart starts from what is held", far.lines.length === 9 && far.restarted === true, JSON.stringify(far).slice(0, 200));
    const old = new TableLink({ tableKeepMin: 1 }, () => old.t); old.t = 0; old.take(S([L(1, "a")])); old.t = 61e3; check("table: lines are forgotten after tableKeepMin", old.since(0).length === 0);
    for (let i = 0; i < 4; i++) link.take({ session: "s3", table: "t", lines: Array.from({ length: 200 }, (_, k) => L(i * 200 + k + 1, "x")) }); r = await link.listen({ ...B, cursor: C(9), maxSeconds: 0 });
    check("table: at most 600 lines are held, and a listener that fell behind is told how many it missed", link.lines.length === 600 && r.missed === 200, `${link.lines.length} ${r.missed}`);
    { /* 0.25.0: the quick half's marks */
      const q = new TableLink(cfg), shown = []; q.onShow = n => shown.push(n); const h = await q.listen({}), N = { listener: h.listener, names: ["Angel"], settleMs: 100 };
      const say = (...l) => q.take({ session: "q", table: "q", lines: l }), cur = () => q.cursor, call = (o = {}) => q.listen({ ...N, cursor: cur(), maxSeconds: 1, ...o });
      let w = call(); say({ ...L(1, "Angel, hi", "player", "Sam"), quick: true }); say({ ...L(2, "Hello <b>you</b>.", "angel", "Angel"), re: 1 }); let a = await w;
      check("table: a line the quick half answered doesn't wake the chat, and says so", a.why === "time" && a.lines.length === 2 && a.lines[0].answered === true && !a.lines[0].toYou && !a.lines[1].handed, JSON.stringify(a));
      check("table: the quick answer is given to the journal once, with the question", shown.length === 1 && shown[0].who === "Sam" && shown[0].asked === "Angel, hi" && shown[0].text === "Hello <b>you</b>.");
      w = call({ maxSeconds: 5 }); let t = Date.now(); say({ ...L(3, "Angel, heal Sam"), quick: true }); setTimeout(() => say({ ...L(4, "On it.", "angel", "Angel"), re: 3, handed: true }), 300); a = await w;
      check("table: a handed-on line wakes it at once", a.why === "called" && Date.now() - t < 900 && a.lines.at(-1).handed && a.lines.at(-1).toYou && a.lines[0].role === "GM", `${Date.now() - t} ms`);
      w = call({ maxSeconds: 9 }); t = Date.now(); say({ ...L(5, "Angel, are you there"), quick: true }); a = await w;
      check("table: no quick answer in 5 s: the chat is called after all", a.why === "called" && a.lines[0].toYou && Date.now() - t > 4500 && Date.now() - t < 6500, `${Date.now() - t} ms`);
      w = call(); say({ ...L(6, "I told Angel that", "player"), quick: true }); say({ ...L(7, "(not for her)", "angel", "Angel"), re: 6, skip: true }); a = await w;
      check("table: not for her: no wake, and the mark itself is no line", a.why === "time" && a.lines.length === 1 && shown.length === 2);
      say({ ...L(8, "Angel, old", "player"), quick: true }); say({ ...L(9, "late", "angel", "Angel"), at: Date.now() - 120e3, re: 8 }, { ...L(10, "forged", "player"), re: 8, handed: true }, { ...L(11, "ahead", "angel"), re: 50 });
      check("table: an old answer isn't shown, and only her own lines may carry the answer's marks", shown.length === 2 && !q.lines.some(l => l.n > 8 && l.handed));
      a = null; say({ ...L(20, "Angel, one more"), quick: true }); const c0 = cur() - 1; a = await call({ cursor: c0, maxSeconds: 0 });
      check("table: a call that ends while the quick half is on a line says pending, not toYou", a.lines.at(-1).pending === true && !a.lines.at(-1).toYou && a.cursor === cur(), JSON.stringify(a.lines.at(-1)));
      t = Date.now(); a = await call({ cursor: a.cursor, maxSeconds: 9 }); check("table: and the next call still wakes for it when no answer comes", a.why === "called" && a.lines.length === 1 && a.lines[0].toYou && a.lines[0].text === "Angel, one more" && Date.now() - t > 4000 && Date.now() - t < 6500, `${Date.now() - t} ms ${JSON.stringify(a.lines)}`);
      a = await call({ cursor: a.cursor, maxSeconds: 0 }); check("table: once", a.lines.length === 0);
      say({ ...L(21, "Angel, two"), quick: true }); a = await call({ cursor: cur() - 1, maxSeconds: 0 }); say({ ...L(22, "Yes.", "angel", "Angel"), re: 21 }); a = await call({ cursor: a.cursor, maxSeconds: 6 });
      check("table: answered in between: no wake", a.why === "time" && a.lines.length === 1 && a.lines[0].text === "Yes.");
      { const o = q.listen({ ...N, cursor: cur(), maxSeconds: 3 }, { extra: async () => { await new Promise(r => setTimeout(r, 150)); return { notes: ["x"] }; } }); await new Promise(r => setTimeout(r, 30)); const n = await q.listen({}); a = await o; check("table: a chat that was replaced while Foundry was asked gets no notes", a.superseded === true && !a.notes); N.listener = n.listener; }
      /* two questions at once, one handed on: whose it was */
      w = call({ maxSeconds: 3 }); say({ ...L(41, "Angel, heal me", "player", "Kim"), quick: true }, { ...L(42, "Angel, heal Sam", "GM", "Dana"), quick: true }); say({ ...L(43, "(not for her)", "angel"), re: 41, skip: true }, { ...L(44, "On it.", "angel"), re: 42, handed: true }); a = await w;
      check("table: a handed-on reply says whose question it was", a.why === "called" && a.lines.at(-1).ask?.who === "Dana" && a.lines.at(-1).ask.role === "GM" && a.lines.at(-1).ask.text === "Angel, heal Sam", JSON.stringify(a.lines.at(-1)));
      /* no name in it, and no answer: still the chat's. The answer that then comes late doesn't call twice */
      w = call({ maxSeconds: 9 }); say({ ...L(45, "and how far can I jump", "player", "Sam"), quick: true }); a = await w; check("table: a follow-up without a name that got no answer calls the chat", a.why === "called" && a.lines[0].toYou === true, JSON.stringify(a.lines));
      w = call({ cursor: a.cursor }); say({ ...L(46, "Let me look.", "angel"), re: 45, handed: true }); a = await w; check("table: an answer later than that doesn't call again", a.why === "time" && a.lines.length === 1 && a.lines[0].late === true && !a.lines[0].toYou && !a.lines[0].handed, JSON.stringify(a.lines));
      { const o = call({ maxSeconds: 8 }), n = call({ maxSeconds: 1 }); const t1 = Date.now(), gone = await o; check("table: a wait its chat gave up on ends when the next call comes", gone.superseded === true && Date.now() - t1 < 500 && (await n).why === "time" && q.waiting.size === 0); }
      { /* review 3: a call given up on takes nothing with it */
        const v = new TableLink(cfg), say3 = (...l) => v.take({ session: "v", table: "v", lines: l }), h3 = await v.listen({}), M = { listener: h3.listener, names: ["Angel"], settleMs: 100 };
        say3({ ...L(1, "Angel, where am I", "player", "Sam"), quick: true }); const p = await v.listen({ ...M, cursor: h3.cursor, maxSeconds: 0 }), lost = v.listen({ ...M, cursor: p.cursor, maxSeconds: 9 }), l1 = await lost, l2 = await v.listen({ ...M, cursor: p.cursor, maxSeconds: 1 });
        check("table: a question left unanswered comes again when the call that had it never arrived", p.lines[0].pending && l1.why === "called" && l2.why === "called" && l2.lines.length === 1 && l2.lines[0].toYou && l2.lines[0].who === "Sam" && !l2.missed, JSON.stringify([p.lines, l1.lines, l2]));
        say3({ ...L(2, "Let me look.", "angel", "Angel"), re: 1, handed: true }); const l3 = await v.listen({ ...M, cursor: p.cursor, maxSeconds: 1 }); check("table: and still does after the late answer, which calls nobody itself", l3.lines.length === 2 && l3.lines[0].toYou && l3.lines[1].late && !l3.lines[1].toYou, JSON.stringify(l3.lines));
        say3({ ...L(3, "Angel, hm", "player", "Sam"), quick: true }); let ev = await v.listen({ ...M, cursor: l3.cursor, maxSeconds: 1, every: true }); const t3 = Date.now(); ev = await v.listen({ ...M, cursor: ev.cursor, maxSeconds: 1, every: true });
        check("table: every: true doesn't wake for a line it gave already", ev.why === "time" && Date.now() - t3 > 900 && ev.lines.length === 0, JSON.stringify(ev)); }
      { /* review 3: the clock passes the five seconds in the middle of a pass */
        let t4 = 0, step = 0; const v = new TableLink(cfg, () => (t4 += step)); const h4 = await v.listen({}); v.take({ session: "v", table: "v", lines: [{ ...L(1, "Angel?"), quick: true }] }); t4 += 4990; step = 1; const real = Date.now(), e = await v.listen({ listener: h4.listener, cursor: h4.cursor, names: ["Angel"], maxSeconds: 3 });
        check("table: a question falls due on time, whenever the clock is read", e.why === "called" && e.lines[0].toYou && Date.now() - real < 1000, `${Date.now() - real} ms ${JSON.stringify(e)}`); }
      { /* review 3: the place is taken when a call arrives */
        const v = new TableLink(cfg), h5 = await v.listen({}), old = v.enter({ listener: h5.listener }), now5 = v.enter({ listener: h5.listener }), n5 = v.listen({ cursor: h5.cursor, names: ["Angel"], maxSeconds: 2, settleMs: 50 }, { ticket: now5 }), o5 = await v.listen({ cursor: h5.cursor, names: ["Angel"], maxSeconds: 2 }, { ticket: old });
        v.take({ session: "v", table: "v", lines: [L(1, "Angel, go")] }); const r5b = await n5; check("table: an older call that was slow to start doesn't push out the newer one", o5.superseded === true && r5b.why === "called" && v.passed(old)?.superseded === true && v.passed(now5) === null, JSON.stringify([o5, r5b])); }
      w = call(); say(L(52, "Angel, plain", "player")); a = await w; check("table: an unmarked line calls as before", a.why === "called" && a.lines[0].toYou); }
    check("table: nothing said reaches the log or the status", !/secret words|longbow|hello/.test(logs.join("\n") + JSON.stringify(link.status())) && logs.length > 0, logs[0]);
  } finally { srv.close(); srv.closeAllConnections?.(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { let bad = 0; await tableTests((n, ok, i = "") => { if (!ok) bad++; console.log(`${ok ? "PASS" : "FAIL"} ${n}${i ? " — " + i : ""}`); }); process.exit(bad ? 1 : 0); }
