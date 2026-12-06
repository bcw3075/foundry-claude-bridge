/* Stands in for the Foundry desktop app in the tests: "--world=<id>" starts it on a world, "--quit" closes it (both tell the stub). */
const base = "http://127.0.0.1:30999";
const world = process.argv.find(a => a.startsWith("--world="))?.slice(8);
if (process.argv.includes("--quit")) await fetch(base + "/stub/app/quit", { method: "POST" });
else if (world) await fetch(base + "/stub/app/launch?world=" + encodeURIComponent(world), { method: "POST" });
