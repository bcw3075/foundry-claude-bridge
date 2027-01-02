"""Doc check: does docs/DEVELOPING.md still match the code?
Usage (from the repo root): python3 tools/doccheck.py [docs/DEVELOPING.md]
Lists every `backticked` name in the doc that appears nowhere in the code (src/, test/, tools/, helper/, the .cmd files, package.json; never
another doc, so a doc that quotes a name can't keep it "found"). Names that live outside this repo (Foundry's, the SDK's, other modules')
are in EXTERNAL below. Exits 1 when anything else is missing, so a release can't pass with drift.
Each hit is a lead, not a verdict: read it and fix the doc or the code."""
import re, subprocess, sys
doc = sys.argv[1] if len(sys.argv) > 1 else "docs/DEVELOPING.md"
text = open(doc, encoding="utf-8").read()
files = subprocess.run(["git", "ls-files"], capture_output=True, text=True).stdout.split()
CODE = re.compile(r"^(src|test|tools|helper)/.*\.(mjs|js|py|json)$|\.cmd$|^package\.json$|^\.gitignore$|^\.gitattributes$")
code = ""
for f in files:
    if not CODE.search(f): continue
    try: code += open(f, encoding="utf-8", errors="ignore").read() + "\n" + f + "\n"
    except Exception: pass
code += "\n".join(files)
# names from outside this repo: Foundry, the MCP SDK, Encounter Builder, HTTP
EXTERNAL = {"livefeed.mjs", "usage.speed", "WWW-Authenticate", "pullToScene", "updateCombat", "turns.requests", "api.fight.checkPlan", "generation_config.thinking_level", "generationConfig.responseModalities", "thinkingConfig.thinkingLevel"}
seen, missing = set(["python3", "node", "npm", "npx", "git"]), []
for raw in re.findall(r"`([^`\n]{2,80})`", text):
    for name in re.split(r"[\s,/()=:;\[\]\"']+|\.\.\.", raw):
        name = name.strip(".'\"{}[]<>*").rstrip("?")
        if len(name) < 3 or name in seen or not re.search(r"[A-Za-z]", name): continue
        seen.add(name)
        if name not in code and name not in EXTERNAL: missing.append(name)
print(f"{len(seen)} names checked in {doc}; {len(missing)} not found in the code:")
for m in missing: print("  -", m)
sys.exit(1 if missing else 0)
