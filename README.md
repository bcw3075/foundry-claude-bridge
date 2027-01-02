# Foundry Claude Bridge

A small program that runs on the same computer as Foundry VTT and gives Claude a set of tools inside your world: read and send chat, roll dice, look up actors, scenes, tokens, combat and journals, and drive the Lythara Survey Sheet map module. It keeps its own hidden browser logged into Foundry as a GM user, and exposes the tools to Claude as a custom connector (MCP over HTTPS, OAuth sign-in).

With its gates off (the default), nothing in it deletes documents, changes settings or installs anything. Each gate in `config.json` opens more, and only you turn them on:

- `allowScripts`: `run_script`, which can do anything a GM can in the world, deleting documents and changing settings included.
- `allowUi`: the test sessions (hidden sign-ins as two test accounts, with real mouse and keyboard input and screenshots, for testing modules without a visible browser).
- `allowAdmin`: `module_swap` (replaces an installed module's files with a release from your listed sources, or puts back a backup it made itself), `package_update` (brings installed modules and game systems to their makers' newest releases; `packageUpdates: false` turns it off), `world_switch` (stops and starts worlds) and `bridge_update` (replaces the bridge's own program with a release).

Every call is written to `data/audit.log`.

## What you need

- Windows PC running Foundry VTT v13 or v14 (the one Foundry already runs on).
- Node.js 20 or newer: https://nodejs.org (LTS installer, defaults are fine).
- A public HTTPS address for the bridge, e.g. a Cloudflare Tunnel route `bridge.yourdomain.com → http://localhost:8787`. Claude's servers must be able to reach it.
- A GM user in Foundry for the bridge (e.g. **Angel Bridge**, role Gamemaster). Make it in Foundry's User Management. It should not be a user anyone else logs in with, because Foundry 14 allows one login per user.

## Install (once)

1. Unzip this folder somewhere permanent, e.g. `C:\FoundryBridge`.
2. Open **Command Prompt** in that folder (type `cmd` in the folder's address bar) and run:
   ```
   npm install
   npx playwright install chromium
   npm run setup
   ```
   `setup` asks for: the public address (e.g. `https://bridge.yourdomain.com`), the local port (8787), Foundry's local address (`http://localhost:30000`), the bridge's Foundry user, its Foundry password if it has one, and an **approval passphrase**. The passphrase is what you type in the browser when you add the connector in Claude; it is stored only as a hash.
3. Start it: double-click `start-bridge.cmd` (it restarts the bridge after an update and rolls a broken update back; `npm start` runs the bridge once, without either). The window shows `joined "<world>" as <user>` once it's in. Leave it running; a world restart is handled by itself.
4. In Cloudflare: Networking → Tunnels → your tunnel → Routes → Add route → Published application: subdomain `bridge`, your domain, service `http://localhost:8787`.
5. Check `https://bridge.yourdomain.com/health` in a browser: `{"ok":true,"foundry":"ready",...}`.

## Connect Claude

In claude.ai: Settings → Connectors → **Add custom connector** → name it (e.g. Foundry) and enter the URL `https://bridge.yourdomain.com/mcp`. Claude opens the bridge's approval page; type the passphrase and click **Approve**. That's the only time the passphrase is used. Then turn the connector on in a chat and ask Claude for the Foundry status.

To disconnect Claude later: remove the connector in claude.ai, or stop the bridge, or delete `data/tokens.json` (every connection must then be approved again).

## Start with Windows (optional)

Task Scheduler → Create Basic Task → "Foundry Bridge" → trigger **When I log on** → action **Start a program**: `C:\FoundryBridge\start-bridge.cmd`, start in `C:\FoundryBridge`. Tick "Run with highest privileges" only if Foundry itself needs it; normally not.

## Files

- `config.json` — your settings (made by `npm run setup`). `allowScripts: true` enables the `run_script` tool. `allowUi: true` enables the test sessions and the `session`, `ui_act`, `ui_read`, `ui_look`, `ui_wait` and `client_tools` tools; `uiWorlds` (default `["pf2-test"]`) names the only worlds they work in, and `uiAccounts` (default `{"gm": "Angel", "player": "Test Player"}`) the two accounts they sign in as. Those accounts must exist in the world, have no password, and not be the bridge's own user. `allowAdmin: true` enables `module_swap` and `world_switch` (0.5.0): `swapSources` lists the address beginnings module releases may come from (for example `"https://raw.githubusercontent.com/<you>/"`), `foundryDataPath` is Foundry's Data folder (default `%LOCALAPPDATA%\FoundryVTT\Data`), `moduleBackupDir` where replaced folders are kept (default `module-backups` beside Data), `adminPasswordFile` the file holding the setup-screen admin password (default `secrets/foundry-admin.txt`, git-ignored; keep it readable only by your account), and `ownAccounts` any more accounts of yours that may be online when the world is switched. `foundryLogsPath` is Foundry's log folder (default `Logs` beside Data), read after a launch for databases that didn't open; `worldCloseS` (60) and `worldCloseSettleMs` set how long a switch waits for the old world's databases to close. Without a working admin password, `world_switch` restarts the Foundry desktop app on the new world (`foundryExe`, found by itself in `Program Files\Foundry Virtual Tabletop` on Windows); `foundryExeArgs` and `foundryCloseCommand` change how it starts and closes). With a working admin password (from 0.16.2; earlier versions never got past Foundry's origin check) it goes through the setup page instead, and a world from an older Foundry is launched only with `migrate: true`, after Foundry's own backup of it (written to `foundryBackupsPath`, default `Backups` beside Data; waited for up to `worldBackupS`, 900 s; `backup: false` skips it). `worldSwitchS` (170) is a switch's whole time budget and `worldSwitchAnswerS` (45) how long the call waits before it answers "in progress"; then `world_switch` with no world shows `lastSwitch`.
- `data/audit.log` — one line per tool call: time, tool, arguments, result.
- `data/bridge.log` — connection events. `data/tokens.json`, `data/clients.json` — Claude's connections.

## Tools

`foundry_status`, `chat_read`, `chat_send`, `roll`, `actors_list`, `actor_get`, `scenes_list`, `scene_activate`, `scene_view`, `tokens_list`, `token_move`, `combat_get`, `journal_search`, `journal_get`, `map_sheet_create`, `map_sheet_render`, `map_exploration_sync`, `map_sheet_export`, `map_sheet_apply`, `job_status`, `fight_wait` and `fight_plan` (a chat thinking for the Lythara Encounter Builder's monsters), `run_script` when scripts are allowed, with `allowUi`: `session`, `ui_act`, `ui_read`, `ui_look`, `ui_wait`, `client_tools`, and with `allowAdmin`: `module_swap`, `world_switch`, `bridge_update` (0.7.0: installs a release of the bridge itself from `bridgeUpdateZip`, which must start with one of `swapSources`, given the zip's sha256; it backs up what it replaces, never touches `config.json`, `data/`, `secrets/` or `node_modules/`, and restarts through the Start window's loop).

The test sessions run in a second hidden browser, separate from the bridge's own page, one sign-in per account with its own cookie. `session` refuses to start for an account that is already logged in somewhere, so it never logs you out of a tab. The bridge's own page (or whichever page the Lythara Encounter Builder names as its runner) only takes input or a reload with `force: true`, and never while that module is running a monster turn.

## Updating

With `allowAdmin` on, Claude installs a release with `bridge_update` (it needs the release zip's sha256, backs up what it replaces, and restarts through `start-bridge.cmd`). By hand: replace the files (keep `config.json`, `data/` and `secrets/`), run `npm install`, restart the bridge. If the tool list changed, remove and re-add the connector in Claude.

## Optional keys (each costs money on its own account)

- `anthropicApiKey` in `config.json`: the API worker thinks for the Lythara Encounter Builder's monsters, answers its room pick and Ask Angel, and reads the map generator's "describe it", through the Claude API (billed per call; `apiMaxCallsPerHour` caps it). With it the bridge also whispers to the GM, once, when a newer Claude model is out than the ones it uses (free; it never switches; `newerModels: false` turns it off).
- `notionApiKey` in `config.json`: a read-only Notion integration's key, for Ask Angel's two Notion lookups.
- A Google image key in `secrets/google-image-key.txt`: the painter paints the map generator's floors (billed per picture; `paintMaxPerHour` caps requests).

None of them is ever logged, audited or shown by a tool.

The draft painter (0.16.0, free) is apart from these: with `draftPainter: true` and `draftHelperKey` (the public key the helper on your PC prints; not a secret) in `config.json`, the map generator's draft asks (`draftModel`, "local-klein") wait for the helper on your PC, which fetches them from `/draft` on the bridge's public address with signed requests. Off by default, and then those addresses don't exist. `draftWaitS`, `draftJobS`, `draftSeenS` and `draftMaxMB` tune it (docs/DEVELOPING.md, "The draft painter").

Hearing the table (0.24.0): with `tableDoor: true` and `tableKey` (the public key your Discord bot prints; not a secret) in `config.json`, the bot sends what is said at your game to `/table/lines` with signed requests, and Claude hears it with the `table_listen` tool. The words are kept in memory only. Off by default (docs/DEVELOPING.md, "The table's door").

The helper for your PC is the `helper/` folder: copy it to the PC and follow [helper/README.md](helper/README.md) (Node only, no npm install).

## Testing without Foundry

`npm test` runs the bridge against a stub Foundry and checks the OAuth handshake and every tool. It needs Playwright's Chromium (`npx playwright install chromium`). It uses its own config file (`test/.config.json`), so it never touches yours, but run it in a separate clone rather than your install folder anyway: it starts a second bridge on port 8790.

## Changing the code
See [docs/DEVELOPING.md](docs/DEVELOPING.md): how it works, what it relies on, testing and releasing.
