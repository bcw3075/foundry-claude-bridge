/* Stands in for helper/vote.py in the draft helper's tests (0.18.0): records its arguments, says a base, then does what HOW says.
   Usage: node stub-vote.mjs --check | <photo> <facts.json> <out.png> <painting> <painting> <painting>, with VOTE_HOW voted, nofloor,
   failed (exit 1), hang (never ends) or nocheck (--check fails), and VOTE_REC the file it writes what it saw to. */
import fs from "node:fs";
const how = process.env.VOTE_HOW ?? "voted", args = process.argv.slice(2);
if (args[0] === "--check") { if (how === "nocheck") { console.error("ModuleNotFoundError: No module named 'maxflow'"); process.exit(1); } process.exit(0); }
const [photo, facts, out, ...paintings] = args;
fs.writeFileSync(process.env.VOTE_REC, JSON.stringify({ pid: process.pid, photo: fs.existsSync(photo), facts: JSON.parse(fs.readFileSync(facts, "utf8")), paintings: paintings.filter(p => fs.existsSync(p)).length }));
console.log(JSON.stringify({ base: 2 }));
if (how === "hang") setInterval(() => {}, 1000);
else if (how === "failed") { console.error("Traceback\nValueError: nothing to vote on"); process.exit(1); }
else { if (how === "voted") fs.copyFileSync(paintings[1], out); console.log(JSON.stringify({ how })); }
