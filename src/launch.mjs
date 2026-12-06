/* The bridge's launcher (0.7.0): start-bridge.cmd runs this, and this runs src/server.mjs. It is never replaced by bridge_update, so
   it still works when an update brought code that won't start: after an update, until the new code says it is serving
   (data/last-update.json's `confirmed`), each start is counted, and the third start that never got there puts the old files back
   from the update's backup (and the old packages, if npm ran) before starting again. Plain Node only, no imports of the program. */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let dataDir = path.join(ROOT, "data");
try { const c = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")); if (c.dataDir) dataDir = path.resolve(ROOT, c.dataDir); } catch { /* defaults */ }
const file = path.join(dataDir, "last-update.json");
const say = msg => { const line = `${new Date().toISOString()} [launch] ${msg}`; console.log(line); try { fs.appendFileSync(path.join(dataDir, "bridge.log"), line + "\n"); } catch { /* no log yet */ } };

try {
  const rec = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  if (rec && !rec.confirmed && !rec.rolledBack) {
    rec.starts = (rec.starts ?? 0) + 1;
    if (rec.starts > 3) {
      say(`the update to ${rec.to} never started in 3 tries: putting ${rec.from} back from ${rec.backup}`);
      const left = [];
      for (const n of [...(rec.changed ?? []), ...(rec.removed ?? [])]) {
        const b = path.join(rec.backup, n);
        try { if (fs.existsSync(b)) { fs.mkdirSync(path.dirname(path.join(ROOT, n)), { recursive: true }); fs.copyFileSync(b, path.join(ROOT, n)); } } catch { left.push(n); }
      }
      for (const n of rec.created ?? []) try { fs.rmSync(path.join(ROOT, n), { force: true }); } catch { left.push(n); }
      if (rec.npm) try { execSync("npm install --omit=dev --no-audit --no-fund", { cwd: ROOT, stdio: "inherit", timeout: 10 * 60 * 1000 }); } catch (e) { say(`npm install for ${rec.from} failed: ${e.message}`); }
      rec.rolledBack = new Date().toISOString(); rec.rollbackLeft = left;
      say(left.length ? `rolled back, but ${left.length} file(s) couldn't be restored: ${left.join(", ")}` : `rolled back to ${rec.from}`);
    } else say(`start ${rec.starts} of the update to ${rec.to}, not yet confirmed`);
    fs.writeFileSync(file, JSON.stringify(rec, null, 1));
  }
} catch (e) { say(`couldn't read the last update's record: ${e.message}`); }

await import(pathToFileURL(path.join(ROOT, "src", "server.mjs")).href);
