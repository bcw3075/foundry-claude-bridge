# Code review of the bridge (2026-12-11)

The owner asked for an in-depth review of the bridge: bugs, weak code, and ways to improve it, written down so a later chat can read the notes and act on them. This file is that review for version 0.9.0.

**Progress (2026-12-11):** 0.11.0 fixes or closes most findings; each Status line says what was done and what was left, and why. 0.10.0 to 0.13.0 also carry fixes kept in the private notes (2026-12-12: those are all done or decided).

**How to use this file.** It is a working list. Each finding has an id (CR-1, CR-2...), a severity, where it is, what is wrong, why it matters, a suggested fix, and how it was checked. Nothing here has been fixed: the review changed no code. When a chat fixes a finding, it changes that finding's **Status** line to `done <date>, <commit>` in place, so the list stays true. Most findings were checked by reading the code, not by running it; each one says which. A second pass on 2026-12-11 (see "The test run" below) installed the packages, confirmed part of CR-3 by running, and added CR-14. Check a finding yourself before you build on it.

**Security notes are kept privately**, not in this public repo.

**State reviewed:** main at `73d12ad` (0.9.0 and its release zip), a full clone in a cloud sandbox, Node 22, Python 3. Every tracked file was read. The Foundry server, the running bridge and every world were left alone.

**One side effect of this file:** `docs/` is part of the release zip (`git archive`), so the next release carries this file. It is harmless there.

## The short list

| Id | Severity | What |
|---|---|---|
| CR-1 | Medium | The room pick and Ask Angel are not answered while a fight is being listened to |
| CR-2 | Medium | `ui_wait` for a dialog or window never sees an old-style (v1) window |
| CR-3 | Medium | A failed browser start kills the bridge, and an update can be confirmed before the browser has started |
| CR-4 | Medium | `npm test` overwrites the real `config.json` and puts it back only if the run ends normally |
| CR-5 | Medium | `npm run setup` writes every default into `config.json`, which freezes them |
| CR-6 | Low | The bridge's own browser is never started again after it dies; the watchdog can pile up |
| CR-7 | Low | Two session starts at once can launch two browsers |
| CR-8 | Low | A damaged JSON file stops the bridge with a raw error |
| CR-9 | Low | Logs grow without limit, and small faults in the painter, the worker and the updater |
| CR-10 | Low | Small faults in the tools |
| CR-11 | Low | README and DEVELOPING.md lines that no longer match the code |
| CR-12 | Low | `tools/doccheck.py` reports 14 missing names, can never fail a release, and is satisfied by other docs |
| CR-13 | Low | The tests: one long script, and what they do not cover |
| CR-14 | Low to Medium | When the port is already taken, the bridge says it is listening and keeps running |

No finding in this file is rated High.

## Findings

### CR-1 (Medium): the room pick and Ask Angel wait for the fight to end

- **Status:** done 2026-12-11, 0.11.0: the room pick and Ask Angel are read on every poll while the worker listens to a fight; test "a room pick is answered while a fight is listened to".
- **Where:** `src/worker.mjs` line 135 (`if (this.running) return;`), lines 138-139 (`roomTick`, `askTick`), lines 158-180 (`run`).
- **What is wrong:** `tick()` leaves at line 135 while `run()` is going, and `run()` keeps `running` true for as long as any fight wants the API route. `roomTick()` and `askTick()` are called after that line, so neither runs during a listened fight. `describeTick()` was moved above the check in 0.9.0 (line 134, with a comment saying it goes on beside a fight); the other two were not.
- **Why it matters:** DEVELOPING.md describes the room pick and Ask Angel as working beside a fight. As written, a GM who asks Angel a question in the middle of a monster fight gets no answer until the fight leaves the API route.
- **Suggested fix:** call `roomTick()` and `askTick()` before the `running` check, the way `describeTick()` is called (they also need `apiWantedIn`'s answer today, so either read it first or let each tick ask for what it needs). Add a test that sends an Ask Angel request while the stub fight is still wanted.
- **Checked:** by reading. The tests set the stub's `want` to false before the room and ask checks, so they do not cover this. The Encounter Builder's side was not read: if the module itself holds these requests back during a fight, the effect is smaller.

### CR-2 (Medium): `ui_wait` misses new v1 windows

- **Status:** done 2026-12-11, 0.11.0: the probe names a v1 window by `id` first, as the snapshot does; an unknown `for` is refused before the first wait; the stub has a v1 window and a check. Unverified live (no v1 window waited for in a real world yet).
- **Where:** `src/ui.mjs` line 58 (`uiProbe`), line 13 (`uiSnapshot`), lines 227-233 (`wait`).
- **What is wrong:** the probe names a v1 window by `app.appId ?? app.id` (a number such as `42`), and the snapshot names the same window by `app.id ?? app.appId` (a string such as `app-42`). `wait()` takes the probe's new ids and asks the snapshot for only those ids. For a v1 window the two never match, so the snapshot comes back empty and `ui_wait` for `dialog` or `window` runs to its timeout even though the window opened.
- **Why it matters:** many PF2e and module windows are still v1. A test that waits for one of them waits the full time and then reports nothing happened.
- **Suggested fix:** one small helper that returns a window's id, used by both functions (`String(app.id ?? app.appId ...)`). Give the stub one v1-style window (an entry in `ui.windows` with both `id` and `appId`) and add a check.
- **Checked:** by reading. The stub has only v2 windows. The shape of a v1 window's two ids comes from Foundry's own classes as known, not from a live page: **unverified live**.

### CR-3 (Medium): start-up is not guarded, and an update is confirmed too early

- **Status:** done 2026-12-11, 0.11.0: a browser that won't start is tried again every 30 s (reason in `/health`), an update is confirmed only once the browser has started, `bridge_update` runs `bridgeBrowserCommand` when the release moves Playwright (and puts the old files back if it fails), and an unhandled rejection is logged before the bridge stops. Tests for the Playwright step; the start retry is by reading.
- **Where:** `src/server.mjs` lines 78-79; `src/foundry.mjs` lines 128-139 (`start`); `src/update.mjs` lines 100-104; `src/launch.mjs` lines 20-31.
- **What is wrong:** three things that add up.
  1. `foundry.start()` (server.mjs line 79) is not awaited and has no `catch`. `join()` inside it is guarded, but `chromium.launch`, `newContext` and `newPage` (foundry.mjs lines 131-133) are not. If any of them throws, the promise is rejected with nobody listening, and Node ends the process. There is no `unhandledRejection` handler.
  2. `confirmUpdate` (server.mjs line 78) runs as soon as the web server listens, before the browser has started. So an update counts as "started fine" even when the browser then fails.
  3. `bridge_update` runs `bridgeNpmCommand` when the package files change, but nothing installs Playwright's browser. A release that raises the Playwright version would install the new package, find no matching Chromium, and fail at `chromium.launch`.
- **Why it matters:** put together, a release that bumps Playwright would install, confirm itself, die at launch, and be restarted by the Start window's loop again and again. The launcher's rollback only covers updates that were never confirmed, so it would not step in. The owner would have to fix it at the PC.
- **Suggested fix:** catch a failed `start()` and try again after a pause, with the reason in `/health`. Confirm an update only after the browser has launched (or after the first join). In `bridge_update`, when the Playwright version in the lock file changes, run `npx playwright install chromium` as part of the update and roll back if it fails. Add a process-level handler that logs an unhandled rejection before exiting. Add a line to the release steps in DEVELOPING.md about Playwright bumps.
- **Checked:** point 1 was seen happen on 2026-12-11: started with no Chromium on the machine, the bridge logged that it was listening and its settings line, then ended with Node's uncaught-error message from `FoundryClient.start` (`src/foundry.mjs` line 131, called from `src/server.mjs` line 79). Points 2 and 3 are by reading; no release so far has changed the Playwright version.

### CR-4 (Medium): `npm test` can lose the owner's `config.json`

- **Status:** done 2026-12-11, 0.11.0: `FOUNDRY_BRIDGE_CONFIG` names the config file; the tests use `test/.config.json` and check that `config.json` is untouched; README says to run tests in a separate clone.
- **Where:** `test/run.mjs` lines 19-20 (reads the real file into memory, then overwrites it), line 720 (puts it back in `finally`); `README.md` line 56.
- **What is wrong:** the test run writes its own settings over `config.json` in the repo root and keeps the real one only in memory. If the run is killed (the window is closed, the PC restarts, Ctrl+C at the wrong moment), `finally` never runs and the real file is gone.
- **Why it matters:** in an install folder, `config.json` holds the owner's passphrase hash, the Foundry sign-in and the keys. The README tells people to run `npm test` and gives no warning.
- **Suggested fix:** let the bridge read its config path from an environment variable and have the tests point it at a file under `test/`. If that is too much, copy the real file to `config.json.before-test` before overwriting it and say so in the README.
- **Checked:** by reading the lines above.

### CR-5 (Medium): setup freezes every default into `config.json`

- **Status:** done 2026-12-11, 0.11.0: `saveConfig(cfg, keys)` writes only setup's keys over the file as it was (through a .tmp file); setup checks the port. The model and price tables now live in one place in `src/worker.mjs` (`MODELS`, `PRICES`, `modelFor`, `priceFor`). Test "setup's save keeps the defaults out of the file". Setup itself was not run interactively. Note: a config.json already frozen by an earlier setup keeps its old values; remove those lines by hand to go back to the defaults.
- **Where:** `src/config.mjs` lines 135-146 (`loadConfig`) and 148-154 (`saveConfig`); `src/setup.mjs` lines 17, 20, 33; `docs/DEVELOPING.md` lines 11 and 124.
- **What is wrong:** `loadConfig` returns the defaults merged with the saved file, and `saveConfig` writes that whole object back. So one run of `npm run setup` (also the documented way out of a lost passphrase) writes every default into the file: model names, prices, limits, the update address, the npm command, the three gates, and some paths made absolute. From then on a later release's new default is silently overridden by the old saved value.
- **Why it matters:** it defeats the point of having defaults in code. It is also why `src/worker.mjs` repeats the model table and the price table in four places each (lines 193, 246, 282, 310 and 208, 259, 289, 311) instead of trusting the config. DEVELOPING.md says setup does not write these keys; it does.
- **Suggested fix:** have `saveConfig` write only the keys whose values differ from `DEFAULTS` (or only the keys setup asks about, over the file as it was). Then keep the model and price tables in one place.
- **A smaller fault beside it:** `setup.mjs` line 20 takes the port with `Number(...)` and no check. A typo saves `null`, and the bridge then listens on a random port.
- **Checked:** by reading. Setup was not run.

### CR-6 (Low): the bridge's browser is never started again

- **Status:** mostly done 2026-12-11, 0.11.0: a dead browser is started again, the watchdog's reads have a 10 s limit and a tick is skipped while one is still running, finished in-page jobs are dropped after an hour (at most 50 kept). Left as is: a timed-out `evalOn` can't stop work already running in the page (the page has no way to cancel it).
- **Where:** `src/foundry.mjs` lines 128-139 (`start`), 168-182 (`check`), 63-74 (the in-page job list).
- **What is wrong:**
  1. `start()` runs once and returns at once when `this.browser` is set. There is no `disconnected` handler on the browser, so if Chromium itself dies (not just the page), the watchdog's `join()` fails every 15 seconds for ever.
  2. The watchdog's `page.evaluate` calls have no time limit. If the page hangs, each 15-second tick starts another call that never ends.
  3. The in-page `jobs` map is never pruned; every finished job stays until the page reloads.
  4. When `evalOn` times out, the work inside the page keeps running.
- **Why it matters:** the bridge runs for days. A dead browser needs the owner to restart the bridge by hand, and the cause is not obvious from `/health`.
- **Suggested fix:** on `disconnected`, clear `browser` and `page` and call `start()` again. Wrap the watchdog's evaluates in a short timeout and skip a tick while one is still running. Drop finished jobs after an hour or keep the last 50.
- **Checked:** by reading.

### CR-7 (Low): two session starts can launch two browsers

- **Status:** done 2026-12-11, 0.11.0: launches share one promise and the close handler checks it is the current browser; test "two session starts at once launch one browser".
- **Where:** `src/sessions.mjs` lines 87-96 (`launch`).
- **What is wrong:** `launch()` checks `this.browser`, then awaits `chromium.launch`. Two `session start` calls that arrive together both pass the check and both launch; the first browser is overwritten and left running with nothing holding it. Also, the `disconnected` handler sets `this.browser = null` without checking that the browser that closed is the current one.
- **Suggested fix:** keep the launch promise (`this.launching ??= chromium.launch(...)`) and await it; in the handler use `if (this.browser === b)`.
- **Checked:** by reading.

### CR-8 (Low): damaged files stop the bridge with a raw error

- **Status:** done 2026-12-11, 0.11.0: a damaged `config.json`, `clients.json` or `tokens.json` stops the bridge with one plain line saying what to do; the start-up keys are type-checked; a stored passphrase hash in another shape is refused instead of throwing; setup writes through a .tmp file. Test for the damaged config.
- **Where:** `src/auth.mjs` line 27 (`JsonStore`), lines 17-23 (`checkPassphrase`); `src/config.mjs` line 136.
- **What is wrong:** `JSON.parse` on `config.json`, `data/clients.json` and `data/tokens.json` has no guard, so a damaged or hand-edited file stops the bridge with a stack trace, on every restart. `checkPassphrase` throws on a stored hash that is not in the expected shape. Config values are not checked for type at all. The two stores are already saved safely (to a `.tmp` file, then renamed, line 28); `config.json` is written in place by setup (`src/config.mjs` line 153), and it is the file people edit by hand, so it is the likely one to break.
- **Suggested fix:** on a parse error, say which file is damaged and what to do (for `config.json`: the line and column from the error; for the two stores: move the file aside and approve the connector again). Check the types of the handful of config keys that matter at start-up and name the bad key. Have setup write `config.json` through a `.tmp` file too.
- **Checked:** by reading.

### CR-9 (Low): logs without limit, and small faults in the painter, worker and updater

- **Status:** mostly done 2026-12-11, 0.11.0: logs move to `<name>.1` past `logMaxMB` (20); the painter's ledger counting every try is now explained in a comment (on purpose: it guards against a request loop); the painter's done list is capped; one model helper; the worker backs off on a repeated fault and logs it once; `last-update.json` is written before the files. Left: the look limit stays in memory (documented as such), and `src/launch.mjs`'s rollback npm line, because `bridge_update` never replaces the launcher: changing it needs a session on the server.
- **Where and what:**
  - `src/server.mjs` lines 24-28: `bridge.log` and `audit.log` are only ever appended to. Nothing rotates or trims them.
  - `src/painter.mjs` line 175: `record(cost)` writes a paint's cost to the ledger before each try, so failed tries count in `spentToday`, while `spent` (line 118) counts only successes. If that is on purpose (a failed request may still be charged), a comment should say so.
  - `src/painter.mjs` lines 223-229: the look limit lives in memory only, so a restart resets it. Line 124: `this.done` is never pruned and the whole list is sent to the page on every poll.
  - `src/worker.mjs` lines 193, 246, 282, 310: the four places that turn the module's model word into a model name do it in two different ways (line 282 is the stricter one). Use one helper with the line 282 form, so an unknown word always falls back to the default model.
  - `src/worker.mjs` `run()`: an error that repeats is retried on every poll and logged each time, with no back-off.
  - `src/update.mjs` lines 113-115: `last-update.json` is written only after the files and the packages are in place. A crash in between leaves new files and no record for the launcher to roll back from. Write the record first (as unconfirmed), then the files.
  - `src/launch.mjs` line 28: the rollback runs a fixed `npm install ...` line, not the `bridgeNpmCommand` the update used.
- **Checked:** by reading; a search of `src/` found no rotation code.

### CR-10 (Low): small faults in the tools

- **Status:** mostly done 2026-12-11, 0.11.0: `journal_get` finds secret sections by class and leaves other sections alone (test); `ui_wait` refuses an unknown target at once. Left by choice: `journal_search` stays a full read (fine at this world's size), and the map tools' `new Function` stays (it works and is tested; rewriting it would risk the map tools for readability only).
- **Where and what:**
  - `src/tools.mjs` line 265 (`journal_get`): a GM secret is marked only when the tag is exactly `<section class="secret"`, so a section with another class first, or an id before the class, is not marked; and every `</section>` is turned into "[end secret]", secret or not.
  - `journal_search` strips the HTML of every page on every call; fine for a small world, slow for a large one.
  - `src/tools.mjs` lines 278-302: the map tools build their in-page functions with `new Function` and a shared string, unlike every other tool. It works; it is harder to read and to test.
  - `src/ui.mjs` lines 226 and 246: an unknown `for` value in `ui_wait` is only refused after the first 300 ms sleep. Check it before the loop.
- **Checked:** by reading. `z.record(z.any())` on line 301 was checked against the pinned zod version and is fine.

### CR-11 (Low): docs that no longer match the code

- **Status:** done 2026-12-11, 0.11.0: README says what each gate opens, lists `fight_wait` and `fight_plan`, describes `bridge_update`, the .cmd versus `npm start`, and the optional keys and their costs; DEVELOPING.md's counts, release steps and setup lines are current; the version now lives in `package.json` only.
- **Where and what:**
  - `README.md` line 5: "Nothing in it deletes documents, changes settings or installs modules." With `allowAdmin`, `module_swap` replaces and removes a module's files, `world_switch` stops and starts worlds, and `bridge_update` replaces the program. With `allowScripts`, a script can do anything a GM can. The sentence should say what is true with the gates off and what each gate opens.
  - `README.md` line 46: the tool list leaves out `fight_wait` and `fight_plan`.
  - `README.md` lines 50-52 ("Updating"): describes only the by-hand way, not `bridge_update`.
  - `README.md` line 24: offers `npm start` as equal to the `.cmd`. `npm start` skips `src/launch.mjs`, so there is no rollback and no restart after `bridge_update`.
  - `README.md` says nothing about the optional keys (the API worker, the image painter, the notes lookup) or what they cost.
  - `docs/DEVELOPING.md` line 116: the list of check counts stops at 0.7.0.
  - `docs/DEVELOPING.md` line 121: says to bump the version "in the `McpServer` constructor"; it is the `VERSION` constant on `src/server.mjs` line 20. The step also leaves out `package-lock.json`. The version lives in three files; reading it from `package.json` at start-up would leave one.
  - `docs/DEVELOPING.md` lines 11 and 124: "setup does not write" these keys (see CR-5).
- **Checked:** each line read against the code.

### CR-12 (Low): the doc check cannot fail, and other docs hide drift from it

- **Status:** done 2026-12-11, 0.11.0: it searches only code, strips a trailing `?`, keeps an `EXTERNAL` list, and exits 1 on any miss (0 at 0.11.0).
- **Where:** `tools/doccheck.py` (all of it; the file loop is lines 9-13, the last three lines print the result).
- **What is wrong:**
  1. Run on main it prints "434 names checked in docs/DEVELOPING.md; 14 not found" and exits 0. The release rule allows two missing names (a header name and a Foundry call). Of the other twelve, seven are optional-argument names written with a trailing question mark, which the script does not strip; one is a piece of a backup folder pattern; one is an ordinary word in backticks; three look like names from Foundry or another module and may be real drift. Run the script to see them. They are left out of this file on purpose (see point 2).
  2. The script counts every tracked file except DEVELOPING.md as "code", so a name that appears only in `README.md`, or in this file, counts as found. While writing this review, a draft that listed the fourteen names made the script report "0 not found". Any doc that quotes a name keeps that name "found" after it has left the code.
- **Why it matters:** a check that always passes gets ignored, and a check that other docs can satisfy misses real drift.
- **Suggested fix:** search only code (`src/`, `test/`, `tools/`, the `.cmd` files, `package.json`), not `.md` files. Strip a trailing `?`. Keep an allow-list in the script for the names that live outside this repo. Exit 1 when anything else is missing.
- **Checked:** run here, before and after this file was added; the counts above are its output.

### CR-13 (Low): the tests

- **Status:** partly done 2026-12-11, 0.11.0: the missing cases were added as each finding was fixed (v1 windows, a room pick during a fight, sign-in refusals, the Playwright step, a taken port, a damaged config); `tools/api-test.mjs` imports `planOf` and the prices from `src/worker.mjs` and its fetch has a time limit. Left: splitting the script onto `node --test` with system-picked ports (a large rewrite of a suite that passes; worth doing when it next gets in the way).
- **Where:** `test/run.mjs` (725 lines, 34 of them over 300 characters), `test/stub-foundry.mjs`, `tools/api-test.mjs`.
- **What is wrong:**
  - It is one script that runs top to bottom with fixed ports (8790, 30999), `process.exit` inside `finally`, and no way to run one part. A failure early on hides everything after it, and a busy port fails the whole run.
  - Not covered: v1 windows for `ui_wait` (CR-2); the room pick and Ask Angel during a running fight (CR-1); the sign-in's refusals (a wrong redirect address, a failed PKCE check, the lockout); a `module_swap` that fails half way; an update that changes the Playwright version (CR-3).
  - `tools/api-test.mjs` has its own copy of `planOf` (line 42; the real one is `src/worker.mjs` line 68) and its own price table (line 19), and its fetch has no timeout. Import from `src/worker.mjs` instead.
- **Suggested fix:** split the script into files by area on Node's built-in test runner (`node --test`), with ports taken from the system. Add the missing cases as each finding above is fixed.
- **Checked:** by reading. **The tests could not be run to the end** (see "The test run" below).

### CR-14 (Low to Medium): a taken port is reported as "listening"

- **Status:** done 2026-12-11, 0.11.0: the listen callback's argument decides, and a bridge that opens no address stops with "could not open port"; test "a second bridge on a taken port stops and says why".
- **Where:** `src/server.mjs` lines 74-76.
- **What is wrong:** the code passes a callback to `app.listen` and treats the callback as "the port is open". Express 5 also calls that callback when listening fails, with the error as its argument. So when the port is taken, the callback logs "listening on ..." and hands back the server; only then does the `error` handler log "can't listen". The dead server is counted, so the "Could not open the port" exit on line 76 can never happen, and the bridge carries on with no port open: it joins Foundry and starts the API worker and the painter.
- **Why it matters:** the likely way to hit it is starting the bridge twice (two Start windows). The second copy looks healthy in its window, signs in to Foundry as the same user, and runs a second worker and painter beside the first. The two workers then retire each other until someone presses Wake Angel, and nothing in either window says why. The same wrong "listening" line appears on a PC without IPv6, right before the true "can't listen on ::1" line.
- **Suggested fix:** in the callback, look at its argument: `(err) => err ? fail(err) : ok()`; or drop the callback and use the server's `listening` and `error` events. Exit when no address could be opened, and add a check to the tests that a second bridge on the same port exits with a clear message.
- **Checked:** the three lines were run on their own with the pinned Express 5.3.0, twice on one port: the second run logged "listening", then "can't listen ... EADDRINUSE", and returned a server whose `listening` was false. The wrong line on a machine without IPv6 was seen in the bridge's own output in this sandbox. What two running copies then do to each other is from reading the worker's code, not from a run.

## What was checked

- Every tracked file was read in full: the 13 files in `src/`, the 3 in `test/`, `tools/`, both `.cmd` files, `README.md`, `docs/DEVELOPING.md`, `package.json`, `.gitignore`, `.gitattributes`, `LICENSE`.
- `package-lock.json` was checked by script: 98 packages, all from the npm registry, all with integrity hashes, none with an install script, version in step with `package.json`.
- The release zip `dist/foundry-claude-bridge.zip` is byte for byte what `git archive` gives for the 0.9.0 release commit `f69c217`; it has 31 entries and no odd file names.
- `.gitignore` covers `config.json`, `data/`, `secrets/` and the tests' scratch folders.
- `python3 tools/doccheck.py` was run (CR-12).
- The parts of the pinned MCP SDK and zod that the sign-in and the tool schemas lean on were read from their published packages.
- The tests already assert that the API key, the notes key, the image key and the admin password appear in no log line, audit record or tool output. That is a good habit to keep.

## What was not checked

- **`npm test` could not be run to the end.** See "The test run" below: the packages installed, but the sandbox has no Chromium and refuses to download one, and every check needs the bridge's browser.
- Nothing was tried live: no Foundry server, no running bridge, no world, no tunnel. Every finding above is from reading the code unless it says it was run.
- The modules on the other end (Encounter Builder, the map generator) were not read for this review, so CR-1's effect on the GM's side is from the bridge's code only.
- Windows-only behaviour (the `.cmd` loop, the desktop app restart in `src/admin.mjs`) was read, not run.
- The owner's `config.json`, `data/` and `secrets/` were never read; they are not in the repo.

## The test run (2026-12-11, about 9:30 AM Eastern, with the owner's OK)

- `npm ci` installed 97 packages from the lock file with no errors.
- `npx playwright install chromium` failed: this cloud sandbox is set up to refuse browser downloads, and it has no browser of its own. That setting is the sandbox's, not the repo's, and it was left alone.
- `npm test` was run anyway. It stopped at its first check with "0/2 passed": the bridge started, could not launch Chromium and ended (this is CR-3 point 1), so the harness had nothing to talk to. No tool check ran. The run left nothing behind in the repo.
- So the 0.9.0 test suite is still **unverified by this review**. To run it: a machine with Chromium (the owner's PC has it), in a fresh clone in its own folder, **never in the install folder** (CR-4), then `npm ci`, `npx playwright install chromium` if needed, and `npm test`.
- While the packages were there, CR-14 was found and checked by running, and the private security notes had one finding re-checked against the real sign-in handlers.

