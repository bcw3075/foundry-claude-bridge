import fs from "node:fs";
import path from "node:path";
/* A pretend Foundry server: a /join form like the real one and a /game page with just enough of the
   client API (game, canvas, ChatMessage, Roll, ui, foundry.applications) for the bridge's tools to run.
   Not Foundry; only plumbing. The server tracks who is logged in so the online check can be tested,
   and the page records real input (clicks, drags, keys) in window.__stub so the UI tools can be checked. */
import express from "express";

export function startStub(port = 30999, { backupsDir = null, foundryDir = null } = {}) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.text({ type: "*/*" }));
  const WORLDS = { "pf2-test": "PF2 Test", "other-world": "Other World", "old-world": "Old World" }, ADMIN_PW = "stub admin é pw";
  let world = { active: true, id: "pf2-test", title: "PF2 Test" }, gmOnline = true, appUp = true;
  /* the real server starts every world paused and keeps the pause itself; /stub/pause also sets how long the world has run */
  let paused = false, launchedAt = Date.now(); const pauses = [];
  const stubAdmin = { signedIn: 0, failed: 0, refusedOrigin: 0, backups: [], launches: [] };
  /* worlds made in an older Foundry: launched from the setup page they migrate; started with --world they leave the app on its setup page */
  const OLD = new Set(["old-world"]);   /* setup sign-ins as Foundry would log them */
  /* like the real one (2026-12-22): /api/status says no world is active as soon as the shutdown is asked for, while the world's databases are
     still closing (closeMs). A world launched meanwhile comes up with databases it can't open: its page never gets ready and only Foundry's
     log says why. A database's LOCK can't be opened while Foundry holds it; here it is a link to itself, which can't be opened either. */
  const DBS = ["actors", "messages"], SWEEP = 1200, dbs = { failStatus: 0, closeMs: 2500, closing: 0, broken: false, breakNext: false };
  const lockOf = (id, db) => path.join(foundryDir, "Data", "worlds", id, "data", db, "LOCK");
  /* a module's compendium is held and let go with them; the last sweep (SWEEP ms after the locks are free) closes whatever is open then */
  const setLocks = (id, held) => { if (foundryDir) for (const f of [...DBS.map(db => lockOf(id, db)), path.join(foundryDir, "Data", "modules", "packed-mod", "packs", "monsters", "LOCK")]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.rmSync(f, { force: true }); if (held && !dbs.noLocks) fs.symlinkSync(f, f); else fs.writeFileSync(f, ""); } };
  const foundryLog = (level, message) => { if (!foundryDir) return; const dir = path.join(foundryDir, "Logs"); fs.mkdirSync(dir, { recursive: true }); const line = JSON.stringify({ level, message, timestamp: new Date().toISOString() }) + "\n";
    fs.appendFileSync(path.join(dir, "debug.2026-12-22.log"), line); if (level === "error") fs.appendFileSync(path.join(dir, "error.2026-12-22.log"), line); };
  const closeWorld = () => { const id = world.id; world.active = false; online.clear(); setLocks(id, true); dbs.closing = Date.now() + dbs.closeMs + SWEEP; dbs.asked = 0; setTimeout(() => setLocks(id, false), dbs.closeMs); };
  const openWorld = id => { const early = Date.now() < dbs.closing; dbs.broken = early || dbs.breakNext; dbs.breakNext = false;
    world = { active: false, id, title: WORLDS[id] };
    setTimeout(() => {
      foundryLog("info", 'Connected to database "actors"');
      foundryLog("error", 'Failed to connect to database "messages": Database is not open'); foundryLog("warn", "Attempting database repair");
      if (dbs.broken) foundryLog("error", 'Migration failed for database "actors": Error: Database is not open');
      setLocks(id, true); world.active = true; paused = true; launchedAt = Date.now(); setTimeout(() => { foundryLog("info", 'Connected to database "messages"'); foundryLog("info", "Launching World | Complete"); }, 1500);
    }, 1500); };
  app.post("/stub/db", (req, res) => { if (req.query.breakNext) dbs.breakNext = true; if (req.query.noLocks) dbs.noLocks = req.query.noLocks === "1"; if (req.query.failStatus) dbs.failStatus = Number(req.query.failStatus); if (req.query.closeMs) dbs.closeMs = Number(req.query.closeMs); if (req.query.broken) dbs.broken = req.query.broken === "1"; res.json(dbs); });
  app.post("/stub/someone", (req, res) => { if (req.query.on === "1") online.add("u1"); else online.delete("u1"); res.json([...online]); });
  const files = new Map();   /* the GitHub stand-in's files (path -> Buffer or string), filled by the test */
  const cookies = req => Object.fromEntries((req.headers.cookie ?? "").split(";").map(c => c.trim().split("=")).filter(c => c[0]));
  const online = new Set();
  const userNames = { u1: "Gamemaster", u2: "Angel Bridge", u3: "Test Player", u4: "Angel" };
  app.get("/join", (req, res) => {
    if (!world.active) return res.send("<html><body><h1>Critical Failure!</h1><p>There is currently no active game session.</p></body></html>");
    res.send(`<html><body><form method="post" action="/join"><select name="userId"><option value="u1">Gamemaster</option><option value="u2">Angel Bridge</option><option value="u3">Test Player</option><option value="u4">Angel</option></select><input name="password"><button name="join" type="submit">Join Game Session</button></form></body></html>`);
  });
  app.post("/join", (req, res) => { online.add(req.body.userId); res.setHeader("Set-Cookie", `session=${req.body.userId}; Path=/`); res.redirect("/game"); });
  app.post("/stub/logout", (req, res) => { online.delete(req.query.user); res.json({ ok: true }); });
  app.get("/stub/online", (req, res) => res.json([...online].map(id => userNames[id])));
  app.get("/game", (req, res) => {
    const uid = (req.headers.cookie ?? "").match(/session=(\w+)/)?.[1] ?? "u2";
    res.send(`<html><body style="margin:0">
      <div id="notifications"></div>
      <nav style="height:40px"><button id="open-dialog">Open Dialog</button><button id="count">Count</button><input id="name" name="name"><select id="pick" name="pick"><option value="a">a</option><option value="b">b</option></select></nav>
      <canvas id="board" width="800" height="500" style="display:block;background:#333"></canvas>
      <div id="apps"></div>
      <script>
      console.error("stub error line");
      const users=[{id:"u1",name:"Gamemaster",role:4,isGM:true,active:${gmOnline}},{id:"u2",name:"Angel Bridge",role:4,isGM:true,active:true},{id:"u3",name:"Test Player",role:1,isGM:false,active:false},{id:"u4",name:"Angel",role:4,isGM:true,active:false}];
      const coll=arr=>({contents:arr,get:id=>arr.find(x=>x.id===id),getName:n=>arr.find(x=>x.name===n),find:f=>arr.find(f),filter:f=>arr.filter(f),map:f=>arr.map(f),get size(){return arr.length},[Symbol.iterator]:()=>arr[Symbol.iterator]()});
      const hp=(v,m)=>({value:v,max:m,temp:0});
      const mkActor=(id,name,type,level,v,m,items=[])=>({id,name,type,folder:null,system:{details:{level:{value:level},xp:{value:0}},attributes:{hp:hp(v,m),ac:{value:16},speed:{value:25}},saves:{fortitude:{value:5},reflex:{value:7},will:{value:4}},perception:{value:6},resources:{heroPoints:{value:1}},actions:[{label:"Dagger",totalModifier:7}]},items:coll(items.map((n,i)=>({id:"i"+i,name:n,type:n==="Frightened"?"condition":"weapon",value:n==="Frightened"?2:null}))),itemTypes:{condition:items.filter(n=>n==="Frightened").map(n=>({name:n,value:2}))}});
      const actors=[mkActor("a1","Test Hero","character",1,8,8,["Dagger","Frightened"]),mkActor("a2","Goblin Warrior","npc",-1,6,6)];
      const tokens=s=>coll([{id:"t1",name:"Test Hero",x:100,y:200,hidden:false,actorId:"a1",actor:actors[0],disposition:1,update:async function(d){Object.assign(this,d)}}]);
      const scenes=[{id:"s1",name:"Village sheet",active:true,navigation:true,width:4000,height:3000,grid:{size:150},tokens:tokens(),activate:async function(){scenes.forEach(s=>s.active=false);this.active=true},view:async function(){window.canvas.scene=this}},{id:"s2",name:"World Map",active:false,navigation:true,width:10672,height:7524,grid:{size:60},tokens:coll([]),activate:async function(){scenes.forEach(s=>s.active=false);this.active=true},view:async function(){window.canvas.scene=this}}];
      scenes.forEach(s=>{ s.levels={contents:[{id:"l"}]}; });
      const messages=[];let mid=0;
      window.ChatMessage={applyMode:(d,m)=>{d.mode=m;if(m==="gm")d.whisper=["u1","u2"]},create:async d=>{const m={id:"m"+(++mid),timestamp:Date.now(),author:{name:game.user.name},speaker:d.speaker,whisper:d.whisper??[],blind:!!d.blind,flavor:d.flavor??"",content:d.content,rolls:d.rolls??[]};messages.push(m);return m}};
      window.Roll=class{constructor(f){this.formula=f;this.total=0;this.dice=[]}async evaluate(){const m=this.formula.match(/(\\d+)d(\\d+)([+-]\\d+)?/);if(!m)throw new Error("bad formula");const n=+m[1],f=+m[2],b=+(m[3]||0);const r=[];for(let i=0;i<n;i++)r.push(1+Math.floor(Math.random()*f));this.dice=[{faces:f,results:r.map(x=>({result:x}))}];this.total=r.reduce((a,b)=>a+b,0)+b;return this}async toMessage(d,o){return ChatMessage.create({...d,content:"rolled "+this.total,rolls:[this],mode:o?.messageMode})}};
      const pages=[{id:"p1",name:"Overview",type:"text",text:{content:"<p>The village of <b>Millbrook</b>.</p><section class=\\"secret\\"><p>Goblins hide here.</p></section><section class=\\"note\\"><p>Open note.</p></section><section id=\\"s2\\" class=\\"wide secret\\"><p>Second secret.</p></section>"}}];
      /* Encounter Builder stand-in: the bridge reads its runner setting and whether a turn is busy */
      window.__stubFight=null; window.__stubSettings={};
      /* its brain interface: waits and plans are recorded in window.__stubBrain; set __stubBrain.event to have a wait return it */
      window.__stubBrain={generation:7,waits:[],plans:[],event:null};
      /* the API route (0.31.0): the bridge's worker reads route.wanted() and waits with route "api"; window.__stubApi holds what it sees and records
         its notes and hand-ons; set __stubApi.want, __stubApi.event and __stubApi.wake to drive it */
      window.__stubApi={want:false,wake:{n:0,launch:"L1"},launch:"L1",notes:[],handoffs:[],spends:[],alives:0,generation:3,event:null,waits:[]};
      const apiWait=async(cursor,seconds,o)=>{const a=window.__stubApi;a.waits.push({cursor,seconds,generation:o.generation??null});
        if(o.generation==null){a.generation++;return {cursor,hello:{generation:a.generation,prompt:"stub api prompt",promptVersion:32,route:"api"}}}
        if(o.generation!==a.generation)return {cursor,superseded:true,reason:"newer"};
        const end=Date.now()+seconds*1000;for(;;){const e=a.event;if(e&&e.seq>cursor)return {cursor:e.seq,event:e};if(Date.now()>=end)return {cursor,idle:true};await new Promise(r=>setTimeout(r,100))}};
      const brainWait=async(cursor,seconds,o={})=>{if(o.route==="api")return apiWait(cursor,seconds,o);const b=window.__stubBrain;b.waits.push({cursor,seconds,generation:o.generation??null});
        if(o.generation==null){b.generation++;return {cursor,hello:{generation:b.generation,prompt:"stub prompt"}}}
        if(o.generation!==b.generation)return {cursor,superseded:true,reason:"newer chat"};
        const end=Date.now()+seconds*1000;for(;;){const e=b.event;if(e&&e.seq>cursor)return {cursor:e.seq,event:e};if(Date.now()>=end)return {cursor,idle:true};await new Promise(r=>setTimeout(r,100))}};
      const brainCall=kind=>async(c,id,x,meta)=>{if(kind==="submit"&&window.__stubBrain.submitThrow)throw new Error("That turn is running.");window.__stubBrain.plans.push({kind,combat:c.id,id,x,meta:meta??null});return kind==="submit"?(id==="look"?{state:"looked",suggestions:1}:{state:"ready",steps:[{do:"strike",words:"Bite E1"}]}):kind==="check"?{ok:true,steps:[]}:{state:"requested",gaveUp:true}};
      /* Encounter Builder 0.42.0's room pick (bridge 0.4.3): set __stubRoom.ask to a pending event; show draws the picture, answer records the pick */
      window.__stubRoom={ask:null,answers:[],shows:0};
      const room={pending:skip=>{const r=window.__stubRoom;r.skips=skip;return r.ask&&!r.answers.some(x=>x.seq===r.ask.seq)&&!(skip||[]).includes(r.ask.sceneId+"|"+r.ask.seq)?r.ask:null},
        show:async id=>{window.__stubRoom.shows++;document.getElementById("lythara-encounter-builder-rooms")?.remove();const d=document.createElement("div");d.id="lythara-encounter-builder-rooms";d.style.cssText="position:fixed;left:0;top:0;width:300px;height:200px;background:#fff;z-index:9";document.body.append(d);return true},
        answer:async(sid,seq,a,meta)=>{window.__stubRoom.answers.push({sid,seq,a,meta});document.getElementById("lythara-encounter-builder-rooms")?.remove();return meta?.failed?{state:"refused",error:meta.failed}:{state:"picked",room:a?.room}}};
      /* Encounter Builder 0.43.0's Ask Angel (bridge 0.4.4): set __stubAsk.ask to a pending event; tool answers find_creatures, answer records */
      window.__stubAsk={ask:null,answers:[],tools:[]};
      const ask={pending:async skip=>{const r=window.__stubAsk;r.skips=skip;return r.ask&&!r.answers.some(x=>x.seq===r.ask.seq)&&!(skip||[]).includes(r.ask.sceneId+"|"+r.ask.seq)?r.ask:null},
        tool:async(sid,name,input)=>{window.__stubAsk.tools.push({sid,name,input});return name==="find_creatures"?{creatures:[{uuid:"Actor.w1",name:"Wolf",level:1}]}:{error:"stub: no "+name}},
        answer:async(sid,seq,a,meta)=>{window.__stubAsk.answers.push({sid,seq,a,meta});return meta?.failed?{state:"refused",error:meta.failed}:{state:"answered"}}};
      /* Angel's Map Generator (bridge 0.6.0): set __stubPaint.ask to a pending ask (0.16.0: or push several onto __stubPaint.asks, oldest first); answer records what the painter hands back */
      window.__stubPaint={ask:null,asks:[],answers:[],throws:0}; window.__stubDescribe={ask:null,answers:[]};
      const mapGenerator={id:"angel-map-generator",version:"0.1.0",active:true,api:{paint:{pending:(skip,opts)=>{const r=window.__stubPaint;r.skips=skip;r.kinds=opts?.kinds??null;return [r.ask,...(r.asks||[])].find(q=>q&&!r.answers.some(x=>x.seq===q.seq)&&!(skip||[]).includes(q.sceneId+"|"+q.seq))??null},
        answer:async(sid,seq,res)=>{const r=window.__stubPaint;if(r.throws>0){r.throws--;throw new Error("stub: the page went away")}r.answers.push({sid,seq,res});return res?.failed?{state:"failed"}:{state:"painted"}},
        lookAnswer:async(sid,seq,res)=>{const r=window.__stubPaint;r.answers.push({sid,seq,res,kind:"look"});return {state:res?.failed?"failed":"looked"}}},
        /* bridge 0.9.0: the build dialog's "describe it"; set __stubDescribe.ask to a pending ask */
        describe:{pending:skip=>{const r=window.__stubDescribe;r.skips=skip;return r.ask&&!r.answers.some(x=>x.seq===r.ask.seq)&&!(skip||[]).includes(String(r.ask.seq))?r.ask:null},
          answer:async(seq,a,meta)=>{window.__stubDescribe.answers.push({seq,a,meta});return meta?.failed?{state:"failed"}:{state:"answered"}}}}};
      const encounterBuilder={id:"lythara-encounter-builder",version:"0.3.3",active:true,api:{room,ask,fight:{current:c=>window.__stubFight,waitForEvent:brainWait,submitPlan:brainCall("submit"),checkPlan:brainCall("check"),reportFailure:brainCall("giveUp"),
        handOff:async(c,id,reason,meta)=>{window.__stubApi.handoffs.push({combat:c.id,id,reason,meta});return {state:"requested",handedOff:true}},
        route:{wanted:()=>({ok:true,want:window.__stubApi.want,wake:window.__stubApi.wake,launch:window.__stubApi.launch}),note:async n=>{window.__stubApi.notes.push(n);return n},
          alive:async g=>{window.__stubApi.alives++;return {ok:true}},spend:async(c,u)=>{window.__stubApi.spends.push({combat:c.id,...u});return true}}}}};
      window.game={ready:${!dbs.broken},version:"14.369",paused:${paused},togglePause(p,o){this.paused=p;if(o?.broadcast)fetch("/stub/pause?on="+(p?1:0),{method:"POST"})},world:${JSON.stringify({ id: world.id, title: world.title })},system:{id:"pf2e",version:"8.6.1"},
        user:Object.assign(users.find(u=>u.id==="${uid}"),{targets:new Set()}),users:Object.assign(coll(users),{activeGM:users[1]}),
        time:{worldTime:12345},modules:Object.assign([{id:"lythara-survey-sheet",version:"0.2.2",active:true,api:{createSheet:async a=>{await new Promise(r=>setTimeout(r,300));return {name:a.name||"Sheet",scene:"s9"}},renderSheet:async(s,o)=>({map:{bytes:1000,fingerprint:1}}),syncExploration:async()=>({harvested:1,restored:[["Village sheet",5]]}),exploredArea:()=>66.29,exportSheet:s=>({ok:true,scene:s.id,fingerprint:-356423167}),applySheet:async d=>({ok:true,sheets:[]})}},encounterBuilder,mapGenerator],{get(id){return this.find(m=>m.id===id)}}),
        settings:{get:(ns,k)=>window.__stubSettings[k]},
        actors:coll(actors),scenes:Object.assign(coll(scenes),{get active(){return scenes.find(s=>s.active)}}),
        messages:coll(messages),combat:{started:true,round:2,turn:0,combatant:{name:"Test Hero"},turns:[{id:"c1",name:"Test Hero",initiative:18,defeated:false,hidden:false,actor:actors[0]},{id:"c2",name:"Goblin Warrior",initiative:12,defeated:false,hidden:false,actor:actors[1]}]},
        combats:coll([{id:"c1",started:true,getFlag:(ns,k)=>ns==="lythara-encounter-builder"&&k==="turns"?{requests:{r1:{state:"requested"}},look:{state:"asked",seq:9}}:undefined}]),
        journal:coll([{id:"j1",name:"Millbrook",folder:null,pages:coll(pages)}]),
        socket:{connected:true}};
      /* canvas: scene coordinates are twice the page pixels; real input is recorded in window.__stub */
      const board=document.getElementById("board");
      const toScene=ev=>{const r=board.getBoundingClientRect();return {x:Math.round((ev.clientX-r.left)*2),y:Math.round((ev.clientY-r.top)*2)}};
      window.canvas={ready:true,loading:false,scene:scenes[0],tokens:{controlled:[]},clientCoordinatesFromCanvas:({x,y})=>{const r=board.getBoundingClientRect();return {x:r.left+x/2,y:r.top+y/2}}};
      window.__stub={clicks:[],dbl:0,hovers:[],drags:[],keys:[],count:0,answered:null};
      let down=null;
      board.addEventListener("pointerdown",ev=>{window.__stub.clicks.push({...toScene(ev),button:ev.button,shift:ev.shiftKey,ctrl:ev.ctrlKey,trusted:ev.isTrusted});down={from:toScene(ev),moves:0}});
      board.addEventListener("pointermove",ev=>{if(down)down.moves++;window.__stub.hovers.push(toScene(ev))});
      board.addEventListener("pointerup",ev=>{if(down&&down.moves>2)window.__stub.drags.push({from:down.from,to:toScene(ev),moves:down.moves,trusted:ev.isTrusted});down=null});
      board.addEventListener("dblclick",()=>{window.__stub.dbl++});
      document.addEventListener("keydown",ev=>{window.__stub.keys.push(ev.key)});
      document.getElementById("count").addEventListener("click",ev=>{if(window.__stub.vanish)ev.target.remove();window.__stub.count++;window.__stub.lastCountClick={shift:ev.shiftKey,trusted:ev.isTrusted}});
      /* windows: foundry.applications.instances (v2) and ui.windows (v1), notifications in #notifications */
      window.foundry={applications:{instances:new Map(),api:{DialogV2:class DialogV2{}}}};
      foundry.applications.instances.set("hotbar",{id:"hotbar",hasFrame:false,title:"",element:document.querySelector("nav"),constructor:{name:"Hotbar"}});
      window.ui={windows:{},controls:{control:{name:"tokens"},tool:{name:"select"}},notifications:{info:t=>note("info",t),warn:t=>note("warning",t),error:t=>note("error",t)}};
      const note=(type,text)=>{const li=document.createElement("li");li.className="notification "+type;li.textContent=text;document.getElementById("notifications").appendChild(li);setTimeout(()=>li.remove(),4000)};
      window.openDialog=()=>{const el=document.createElement("div");el.className="application dialog";el.style.cssText="position:absolute;left:300px;top:100px;width:300px;background:#eee;padding:8px";el.innerHTML='<h1 class="window-title">Confirm</h1><p>Are you sure?</p><input name="note" value="x"><button data-action="yes">Yes</button><button data-action="no">No</button>';document.getElementById("apps").appendChild(el);const d=new foundry.applications.api.DialogV2();d.id="dlg1";d.title="Confirm";d.element=el;foundry.applications.instances.set(d.id,d);el.querySelectorAll("button").forEach(b=>b.addEventListener("click",ev=>{window.__stub.answered=b.dataset.action;foundry.applications.instances.delete(d.id);el.remove()}));ui.notifications.info("Dialog opened");return d};
      document.getElementById("open-dialog").addEventListener("click",()=>openDialog());
      setInterval(async()=>{ try{ const a=await (await fetch("/stub/alive")).json(); if(!a.alive){ window.game.socket.connected=false; return; } users.forEach(u=>{u.active=a.online.includes(u.name)}); }catch(e){} },500);
      window.game.socket.disconnect=()=>{navigator.sendBeacon("/stub/logout?user=${uid}")};
      window.__stubActivity=[]; game.user.broadcastActivity=(d)=>{window.__stubActivity.push(d)};
    </script></body></html>`);
  });
  /* a stand-in for the Claude Messages API (0.4.0): it records each call (whether a key came, never the key itself) and answers by its mode */
  const api = { mode: "ok", calls: [] };
  app.post("/stub/api/mode", (req, res) => { api.mode = String(req.query.m ?? "ok"); res.json({ ok: true, mode: api.mode }); });
  app.get("/stub/api/calls", (req, res) => res.json(api.calls));
  /* the model list (0.17.0): nothing newer than what the bridge uses; each look is recorded without the key */
  const looks = [];
  app.get("/stub/api/looks", (req, res) => res.json(looks));
  app.get("/stub/api/v1/models", (req, res) => {
    looks.push({ hasKey: !!req.headers["x-api-key"], version: req.headers["anthropic-version"] ?? null, limit: req.query.limit });
    res.json({ data: [["claude-sonnet-5-6", "sonnet"], ["claude-opus-5-6", "opus"], ["claude-fable-5-2", "fable"], ["claude-opus-5-5", "opus", "2026-09-01T00:00:00Z"]].map(([id, line, at]) => ({ type: "model", id, display_name: id, line, lifecycle: "active", created_at: at ?? "2026-12-20T00:00:00Z" })) });
  });
  app.post("/stub/api/v1/messages", (req, res) => {
    let body = null; try { body = JSON.parse(req.body); } catch {}
    api.calls.push({ at: Date.now(), hasKey: !!req.headers["x-api-key"], version: req.headers["anthropic-version"] ?? null, mode: api.mode, body });
    if (api.mode === "401") return res.status(401).json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    if (api.mode === "500") return res.status(500).json({ type: "error", error: { type: "api_error", message: "Internal server error" } });
    if (api.mode === "nofast" && body?.speed) return res.status(429).json({ type: "error", error: { type: "rate_limit_error", message: "fast mode is busy" } });
    /* Ask Angel: three tools at once, then the answer; "askloop" asks for a tool every time */
    if (api.mode === "ask" || api.mode === "askloop") { const rounds = (body?.messages ?? []).filter(m => m.role === "user" && Array.isArray(m.content) && m.content.some(c => c.type === "tool_result")).length;
      if (api.mode === "askloop" || rounds === 0) return res.json({ content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: `t${rounds}a`, name: "find_creatures", input: { query: "wolf" } }, { type: "tool_use", id: `t${rounds}b`, name: "notion_search", input: { query: "road" } }, { type: "tool_use", id: `t${rounds}c`, name: "notion_page", input: { id: "0123456789abcdef0123456789abcdef" } }], usage: { input_tokens: 2000, output_tokens: 80 }, stop_reason: "tool_use" });
      return res.json({ content: [{ type: "text", text: '{"reply": "Three wolves.", "brief": {"name": "Wolves", "creatures": [{"uuid": "Actor.w1", "count": 3}]}}' }], usage: { input_tokens: 500, cache_read_input_tokens: 2000, output_tokens: 120 }, stop_reason: "end_turn" }); }
    if (api.mode === "describe") return res.json({ content: [{ type: "text", text: '{"kind": "smithy", "size": "small", "means": "humble", "condition": "worn", "notes": ""}' }], usage: { input_tokens: 1200, output_tokens: 40 }, stop_reason: "end_turn" });
    if (api.mode === "room") return res.json({ content: [{ type: "text", text: '{"room": 2, "why": "They sleep in the back room, out of sight."}' }], usage: { input_tokens: 1500, output_tokens: 30 }, stop_reason: "end_turn" });
    if (api.mode === "text") return res.json({ content: [{ type: "text", text: "I would bite the wizard." }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: "end_turn" });
    if (api.mode === "cut") return res.json({ content: [{ type: "text", text: "I would bite the wizard." }], usage: { input_tokens: 10, output_tokens: 8000 }, stop_reason: "max_tokens" });
    res.json({ content: [{ type: "text", text: '```json\n{ "requestId": "r1", "reason": "Bite the nearest.", "steps": [{ "do": "strike", "item": "jaws", "target": "E1" }] }\n```' }],
      usage: { input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 200, ...(body?.speed ? { speed: body.speed } : {}) }, stop_reason: "end_turn" });
  });
  /* a stand-in for Google's image API (0.6.0): records each call (whether a key came, never the key) and answers by its mode; a photograph to fetch */
  const paint = { mode: "ok", calls: [] };
  const PHOTO = Buffer.from("ffd8ffe0" + "00".repeat(300) + "ffd9", "hex"), PAINTED = Buffer.from("89504e47" + "11".repeat(400), "hex");
  /* 0.15.0: a small real PNG for a mask path; a "fake" mask is served as image/png but holds the JPEG's bytes */
  /* 0.16.0: a JPEG whose frame header says 1500 x 1000, for the draft helper's working size */
  const SIZED = Buffer.from("ffd8" + "ffe000104a46494600010100000100010000" + "ffc0001108" + "03e8" + "05dc" + "03012200021101031101" + "00".repeat(40) + "ffd9", "hex");
  const MASK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  app.get("/worlds/pf2-test/angel-map-generator/:f", (req, res) => {
    if (/-mask/.test(req.params.f)) return res.type("image/png").send(/fake/.test(req.params.f) ? PHOTO : MASK);
    if (/-sized/.test(req.params.f)) return res.type("image/jpeg").send(SIZED);
    if (/-huge/.test(req.params.f)) return res.type("image/jpeg").send(Buffer.from(SIZED.toString("hex").replace("03e805dc", "03e82328"), "hex"));   /* review 2: a frame header saying 9000 x 1000 */   /* 0.16.0: the draft helper reads the photo's size from its header */
    res.type("image/jpeg").send(/-paint-/.test(req.params.f) ? Buffer.concat([PHOTO, Buffer.from("painted")]) : PHOTO); });
  app.post("/stub/paint/mode", (req, res) => { paint.mode = String(req.query.m ?? "ok"); res.json({ ok: true }); });
  app.get("/stub/paint/calls", (req, res) => res.json(paint.calls));
  app.post("/stub/paint/v1beta/interactions", (req, res) => {
    let body = null; try { body = JSON.parse(req.body); } catch {}
    const img = body?.input?.find(x => x.type === "image"), mk = body?.input?.find(x => x.annotations?.[0]?.reference_type === "mask");
    paint.calls.push({ hasKey: /^AIza/.test(req.headers["x-goog-api-key"] ?? ""), revision: req.headers["api-revision"] ?? null, model: body?.model, text: body?.input?.find(x => x.type === "text")?.text, mime: img?.mime_type, photoSame: img?.data === PHOTO.toString("base64"), format: body?.response_format, mode: paint.mode,
      images: (body?.input ?? []).filter(x => x.type === "image").length, thinking: body?.generation_config?.thinking_level ?? null,
      /* 0.15.0: each input's kind, keys and annotation, and the mask's bytes (whether they are the stub's PNG), for the model and mask checks */
      inputs: (body?.input ?? []).map(x => ({ type: x.type, keys: Object.keys(x).join(","), ref: x.annotations?.[0]?.reference_type ?? null })),
      maskMime: mk?.mime_type ?? null, maskSame: mk ? mk.data === MASK.toString("base64") : null });
    /* a look (0.8.0): no response_format, two pictures; answers words and usage */
    if (!body?.response_format) {
      if (paint.mode === "look500") return res.status(500).json({ error: { code: 500, message: "Internal error" } });
      return res.json({ id: "l1", status: "completed", steps: [{ type: "thought", summary: [] }, { type: "model_output", content: [{ type: "text", text: '{"added": [{"what": "a washstand", "x": 20, "y": 60, "w": 5, "h": 4, "furniture": true}], "missing": []}' }] }],
        usage: { total_input_tokens: 4000, total_output_tokens: 200, total_thought_tokens: 800, total_tokens: 5000 } });
    }
    /* 0.14.0: a model that refuses the thinking setting; one failure then success; an answer whose thinking is dear (for the daily ceiling) */
    if (paint.mode === "nothinking" && body?.generation_config) return res.status(400).json({ error: { code: 400, message: "thinking_level is not supported for this model.", status: "INVALID_ARGUMENT" } });
    if (paint.mode === "500once") { paint.mode = "ok"; return res.status(503).json({ error: { code: 503, message: "The model is overloaded." } }); }
    if (paint.mode === "401") return res.status(400).json({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
    if (paint.mode === "500") return res.status(500).json({ error: { code: 500, message: "Internal error" } });
    if (paint.mode === "noimage") return res.json({ id: "i1", steps: [{ type: "model_output", content: [{ type: "text", text: "I can't." }] }] });
    res.json({ id: "i1", status: "completed", steps: [{ type: "thought", summary: [] }, { type: "model_output", content: [{ type: "image", mime_type: "image/png", data: PAINTED.toString("base64") }] }],
      ...(paint.mode === "nousage" ? {} : { usage: { total_input_tokens: 1300, total_output_tokens: 1120, total_thought_tokens: paint.mode === "pricey" ? 60000 : 200, total_tokens: 2620, output_tokens_by_modality: [{ modality: "image", tokens: 1120 }] } }) });
  });
  /* 0.14.0: a stand-in for Google's Batch (generateContent): a job is made, then RUNNING, then SUCCEEDED (or FAILED in mode "batchfail") */
  const batches = new Map();
  app.post(/^\/stub\/paint\/v1beta\/models\/([^/]+):batchGenerateContent$/, (req, res) => {
    let body = null; try { body = JSON.parse(req.body); } catch {}
    const r = body?.batch?.input_config?.requests?.requests?.[0], g = r?.request?.generationConfig, part = r?.request?.contents?.[0]?.parts?.find(p => p.inline_data);
    const name = `batches/b${batches.size + 1}`;
    paint.calls.push({ batch: true, hasKey: /^AIza/.test(req.headers["x-goog-api-key"] ?? ""), model: decodeURIComponent(req.params[0]), key: r?.metadata?.key, text: r?.request?.contents?.[0]?.parts?.[0]?.text, photoSame: part?.inline_data?.data === PHOTO.toString("base64"),
      modalities: g?.responseModalities, imageSize: g?.imageConfig?.imageSize, aspect: g?.imageConfig?.aspectRatio, thinking: g?.thinkingConfig?.thinkingLevel ?? null, mode: paint.mode });
    batches.set(name, { polls: 0, fail: paint.mode === "batchfail", key: r?.metadata?.key });
    res.json({ name, metadata: { "@type": "type.googleapis.com/google.ai.generativelanguage.v1main.GenerateContentBatch", state: "BATCH_STATE_PENDING" } });
  });
  app.get("/stub/paint/v1beta/batches/:id", (req, res) => {
    const b = batches.get(`batches/${req.params.id}`); if (!b) return res.status(404).json({ error: { code: 404, message: "No such batch." } });
    paint.calls.push({ batchPoll: true, hasKey: /^AIza/.test(req.headers["x-goog-api-key"] ?? "") });
    b.polls++;
    if (b.polls < 2) return res.json({ name: `batches/${req.params.id}`, metadata: { state: "BATCH_STATE_RUNNING" } });
    if (b.fail) return res.json({ name: `batches/${req.params.id}`, done: true, metadata: { state: "BATCH_STATE_FAILED" }, error: { code: 13, message: "Internal" } });
    res.json({ name: `batches/${req.params.id}`, done: true, metadata: { state: "BATCH_STATE_SUCCEEDED" }, response: { "@type": "x", inlinedResponses: { inlinedResponses: [{ metadata: { key: b.key },
      response: { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PAINTED.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 1300, candidatesTokenCount: 1120, thoughtsTokenCount: 200, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }] } } }] } } });
  });
  /* a stand-in for the Notion API (0.4.4): search and blocks, recording whether a key and the version came (never the key) */
  const notion = { calls: [] };
  app.get("/stub/notion/calls", (req, res) => res.json(notion.calls));
  app.post("/stub/notion/v1/search", (req, res) => { notion.calls.push({ path: "search", auth: /^Bearer secret_/.test(req.headers.authorization ?? ""), version: req.headers["notion-version"] ?? null, body: req.body });
    res.json({ results: [{ object: "page", id: "01234567-89ab-cdef-0123-456789abcdef", url: "https://www.notion.so/x", last_edited_time: "2026-11-20T00:00:00.000Z", properties: { Name: { type: "title", title: [{ plain_text: "The " }, { plain_text: "old road" }] } } }], has_more: false }); });
  app.get("/stub/notion/v1/blocks/:id/children", (req, res) => { notion.calls.push({ path: `blocks/${req.params.id}`, auth: /^Bearer secret_/.test(req.headers.authorization ?? ""), version: req.headers["notion-version"] ?? null });
    if (req.params.id === "tg1") return res.json({ results: [{ id: "b9", type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ plain_text: "a den by the ford" }] }, has_children: false }], has_more: false });
    res.json({ results: [{ id: "b1", type: "heading_2", heading_2: { rich_text: [{ plain_text: "The road" }] }, has_children: false }, { id: "b2", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Wolves hunt here at night." }] }, has_children: false }, { id: "tg1", type: "toggle", toggle: { rich_text: [{ plain_text: "Lairs" }] }, has_children: true }], has_more: false }); });
  app.post("/stub/pause", (req, res) => { if (req.query.on) { paused = req.query.on === "1"; pauses.push(paused); } if (req.query.upS) launchedAt = Date.now() - 1000 * req.query.upS; res.json({ paused, pauses }); });
  app.get("/stub/alive", (req, res) => res.json({ alive: world.active, online: [...online].map(id => userNames[id]).concat(world.active && gmOnline ? ["Gamemaster"] : []) }));
  /* Foundry's status and setup routes as the admin tools use them (0.5.0) */
  app.get("/api/status", (req, res) => dbs.closing && !world.active && ++dbs.asked > 1 && dbs.failStatus-- > 0 ? res.status(500).send("busy") : !appUp ? res.status(503).send("down") : res.json(world.active ? { active: true, version: "14.369", world: world.id, system: "pf2e", users: online.size, uptime: Date.now() - launchedAt } : { active: false, version: "14.369" }));
  /* Foundry 14's origin check on every POST (dist/server/express.mjs): Sec-Fetch-Site must be same-origin, or without it the Origin must be
     its own protocol://host; else 400 before any handler. A browser page sends Origin by itself; Node's fetch sends neither. */
  app.use(["/auth", "/setup", "/join"], (req, res, next) => {
    if (req.method !== "POST") return next();
    const site = req.headers["sec-fetch-site"], origin = req.headers.origin;
    const bad = site ? site !== "same-origin" : (!origin || origin !== `${req.protocol}://${req.host}`);
    if (bad) { stubAdmin.refusedOrigin++; return res.status(400).json({ error: "The request could not be processed." }); }
    next();
  });
  app.get("/stub/admin", (req, res) => res.json(stubAdmin));
  app.post("/stub/backupmode", (req, res) => { stubAdmin.backupMode = req.query.mode || "ok"; res.json({ mode: stubAdmin.backupMode }); });
  app.post("/stub/ignoregm", (req, res) => { stubAdmin.ignoreGm = Number(req.query.n); stubAdmin.ignoreGmStatus = Number(req.query.status ?? 0); res.json({}); });   /* the next n GM shutdowns do nothing */
  app.post("/stub/refuselaunch", (req, res) => { stubAdmin.refuseLaunch = Number(req.query.n); res.json({}); });
  app.get("/auth", (req, res) => { if (world.active) return res.redirect("/join"); if (!cookies(req).session) res.setHeader("Set-Cookie", "session=s" + Date.now() + "; Path=/"); res.send("<form method=post><input name=adminPassword></form>"); });
  /* like Foundry: adminUsername must be absent (its configured name is null), success rotates the session and redirects to /setup,
     a wrong password re-renders the page with 401 */
  app.post("/auth", (req, res) => {
    if (!cookies(req).session) return res.status(400).send("no session");
    if (!("adminUsername" in req.body) && req.body.adminPassword === ADMIN_PW) { stubAdmin.signedIn++; res.setHeader("Set-Cookie", ["session=r" + Date.now() + "; Path=/", "admin=yes; Path=/"]); return res.redirect("/setup"); }
    stubAdmin.failed++; res.status(401).send("<form method=post><input name=adminPassword></form>");
  });
  app.get("/setup", (req, res) => { if (world.active) return res.redirect("/join"); if (cookies(req).admin !== "yes") return res.redirect("/auth"); res.send("<html>setup</html>"); });
  app.post("/setup", (req, res) => {
    let body = req.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    if (body.action === "worldShutdown") {
      const gm = ["u1", "u2", "u4"].includes(cookies(req).session) && online.has(cookies(req).session);   /* a Gamemaster's own session needs no password */
      if (gm && stubAdmin.ignoreGm > 0) { stubAdmin.ignoreGm--; return stubAdmin.ignoreGmStatus ? res.status(stubAdmin.ignoreGmStatus).send("<p>Not now</p>") : res.redirect("/join"); }
      if (!gm && body.adminPassword !== ADMIN_PW) return res.redirect("/join");
      closeWorld(); return res.redirect("/");
    }
    if (world.active) return res.status(400).json({ error: "This request cannot be processed while a World is active." });
    if (cookies(req).admin !== "yes") return res.status(401).json({ error: "You must be authenticated as an administrator." });
    if (body.action === "createBackup") {
      /* answers at once; the .bak is written, then the .json only when it is complete (Foundry 14.371's package-backups) */
      for (const b of body.backups ?? []) {
        const dir = backupsDir && path.join(backupsDir, `${b.type}s`, b.packageId);
        if (!dir || !WORLDS[b.packageId] || !/^world\.[a-z\d-_]+\.\d{4}-\d\d-\d\d\.\d+$/i.test(b.id)) continue;
        if (stubAdmin.backupMode === "none") continue;
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, b.id + ".bak"), "zip");
        if (stubAdmin.backupMode === "fail") { setTimeout(() => fs.rmSync(path.join(dir, b.id + ".bak"), { force: true }), 800); continue; }
        setTimeout(() => { fs.writeFileSync(path.join(dir, b.id + ".json"), JSON.stringify({ id: b.id, packageId: b.packageId, note: b.note, size: 3, createdAt: Date.now() })); stubAdmin.backups.push({ id: b.id, world: b.packageId, at: Date.now() }); }, 800);
      }
      return res.json({});
    }
    if (body.action === "launchWorld") {
      if (stubAdmin.refuseLaunch > 0) { stubAdmin.refuseLaunch--; return res.json({ error: "The game system could not be loaded." }); }
      if (!WORLDS[body.world]) return res.json({ error: `The world ${body.world} does not exist.` });
      stubAdmin.launches.push({ world: body.world, at: Date.now(), migrated: OLD.has(body.world) }); OLD.delete(body.world);
      openWorld(body.world);
      return res.json({});
    }
    res.status(400).json({ error: "unknown action" });
  });
  /* the desktop app: test/fake-foundry.mjs closes it and starts it with --world */
  app.post("/stub/app/quit", (req, res) => { appUp = false; if (world.id) setLocks(world.id, false); dbs.closing = 0; world.active = false; online.clear(); res.json({ ok: true }); });
  app.post("/stub/app/launch", (req, res) => { appUp = true; const id = req.query.world; if (WORLDS[id] && !OLD.has(id)) openWorld(id); res.json({ ok: true }); });
  app.post("/stub/gm", (req, res) => { gmOnline = req.query.on === "1"; res.json({ gmOnline }); });
  app.get("/stub/world", (req, res) => res.json(world));
  app.use("/stub/gh", (req, res) => { const f = files.get(req.path); if (f === undefined) return res.status(404).send("not found"); res.send(f); });
  app.post("/stub/restart", (req, res) => { world.active = false; online.clear(); setTimeout(() => { world.active = true; }, 5000); res.json({ ok: true }); });
  return new Promise(resolve => { const s = app.listen(port, "127.0.0.1", () => resolve({ port, files, adminPassword: ADMIN_PW, painted: PAINTED, mask: MASK, close: () => s.close() })); });
}

if (process.argv[1]?.endsWith("stub-foundry.mjs")) startStub().then(s => console.log("stub foundry on", s.port));
