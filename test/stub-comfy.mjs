/* A stand-in ComfyUI for the draft helper's tests (0.16.0): /system_stats, /prompt, /history/:id, /view, /interrupt and /free. Every call is
   appended to the record file as one JSON line (the first line holds its process id), so a test can read what it saw even after the helper
   stopped it. Args: --port N --record FILE [--delay MS, before a prompt's picture shows in its history; -1: never] [--vram MB free] [--held MB this ComfyUI holds itself] [--out ID].
   It ends itself after two minutes, whatever happens. */
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const port = +arg("--port"), record = arg("--record"), delay = +arg("--delay", "300"), vram = +arg("--vram", "16000"), held = +arg("--held", "0"), outNode = arg("--out", "19");
const rec = o => fs.appendFileSync(record, JSON.stringify(o) + "\n");
/* a real 64 x 48 PNG (one grey colour), so the real resize.py can open it too */
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
export function png(w, h, rgb = [128, 128, 128]) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
if (port) {
  const prompts = new Map(); let n = 0;
  rec({ pid: process.pid });
  http.createServer((req, res) => {
    let body = ""; req.on("data", d => { body += d; }); req.on("end", () => {
      const u = new URL(req.url, "http://x"); let json = null; try { json = JSON.parse(body); } catch { /* none */ }
      rec({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: json });
      const send = (o, st = 200) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (u.pathname === "/system_stats") return send({ system: { os: "stand-in" }, devices: [{ name: "stand-in card", vram_total: 16 * 1073741824, vram_free: vram * 1048576, torch_vram_total: held * 1048576 }] });
      if (u.pathname === "/prompt" && req.method === "POST") { const id = `p${++n}`; prompts.set(id, Date.now()); return send({ prompt_id: id, number: n }); }
      if (u.pathname.startsWith("/history/")) {
        const id = decodeURIComponent(u.pathname.slice(9)), at = prompts.get(id);
        if (at == null || delay < 0 || Date.now() - at < delay) return send({});
        return send({ [id]: { status: { status_str: "success", completed: true }, outputs: { [outNode]: { images: [{ filename: "draft_00001_.png", subfolder: "", type: "output" }] } } } });
      }
      if (u.pathname === "/view") { res.writeHead(200, { "content-type": "image/png" }); return res.end(png(64, 48)); }
      if (u.pathname === "/interrupt" || u.pathname === "/free") { res.writeHead(200); return res.end(); }
      send({ error: "not here" }, 404);
    });
  }).listen(port, "127.0.0.1");
  setTimeout(() => process.exit(0), 120e3).unref();
}
