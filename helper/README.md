# The draft helper

A small program for your own PC. It makes free draft paintings of map floors for the bridge, using a local image model in ComfyUI on your graphics card, so you can see a rough version before paying for a real painting.

Your PC asks the bridge for work. The bridge never connects to your PC, so you don't open any port and the bridge doesn't need your PC's address. Every request the helper sends is signed with a private key that stays on your PC.

## What it can and cannot do

- It runs **one fixed ComfyUI workflow** (the workflow file you give it), only on this PC (`127.0.0.1`). It refuses to start if `comfyUrl` points anywhere else.
- The bridge can send it **only a photograph and a few short facts** (the setting, the walls, the floor, whether there are stairs, and for a vote the boxes where the floor is empty: numbers only). The helper turns those facts into words with your own `painter.json`. The bridge can't send words of its own to the model, choose a model, or name a file or folder on your PC.
- It sends back only the finished picture, or a short note saying why it gave a job up.
- **The private key never leaves the PC.** It is never printed, logged or sent. The bridge only has the public half, which is not a secret.
- It never touches a ComfyUI it didn't start: if one is already running (for example a training run's), it waits and tells the bridge it is busy. If the program it started exits but something still answers on `comfyUrl`, it treats that as another ComfyUI too and never sends it work. Give the helper's ComfyUI **its own port** (for example `--port 8189` in `comfyStart` and `http://127.0.0.1:8189` as `comfyUrl`), so it can't be confused with another ComfyUI on the usual 8188.
- It doesn't follow redirects, refuses an answer from the bridge over 30 MB, and gives up a photograph whose header says it is wider or taller than 8192 pixels or over 40 million pixels.

## Install

You need Node.js 18 or newer, ComfyUI with the model and workflow, and Python with Pillow (`pip install pillow`; ComfyUI's own Python usually has it). The helper needs no `npm install`.

1. Copy this whole `helper` folder to the PC, for example to `D:\Draft Helper\helper`.
2. Copy `draft-helper.example.json` to `draft-helper.json` in the same folder and fill it in:
   - `bridgeUrl`: the bridge's public address (https).
   - `keyFile`: where the private key is kept.
   - `root`: the painter's folder; the three flag files below live there.
   - `comfyInput`: ComfyUI's `input` folder.
   - `comfyStart`: the command that starts ComfyUI, as a list (the program, then each argument on its own). Paths with spaces are fine. Name a program, never a `.bat` or `.cmd` file: the helper starts it without a command shell, and Node can't start a `.bat` or `.cmd` without one, so the helper refuses one at start. Two ways that work:
     - Python directly: `["D:\\Draft Helper\\ComfyUI\\venv\\Scripts\\python.exe", "D:\\Draft Helper\\ComfyUI\\main.py", "--port", "8189"]`
     - A PowerShell script: `["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "D:\\Draft Helper\\start-comfyui.ps1", "--port", "8189"]`. The script must run ComfyUI in the foreground (for example `& $python main.py @args`), not with `Start-Process`: when the script ends at once, the helper thinks its ComfyUI stopped.
   - `comfyUrl`: ComfyUI's address on this PC, with the same port as in `comfyStart` (for example `http://127.0.0.1:8189`).
   - `python`: the Python that has Pillow.
   - `painterFile` and `workflowFile`: your `painter.json` and the workflow in ComfyUI's API format.
   - `nodes`: the workflow's node numbers for the picture, the size, the caption, the seed, the LoRA and the output, if yours differ from the example.
3. Open a command prompt in the folder and run `node draft-helper.mjs --init`. It makes the key (only the first time; it never replaces one) and prints one line: the public key.
4. Put that line in the bridge's `config.json` as `"draftHelperKey"`, with `"draftPainter": true`, and restart the bridge.
5. Check it: `node draft-helper.mjs --selftest` shows the caption and size it would use, without the network. `node draft-helper.mjs --status` asks the bridge once and shows how many jobs wait and how the helper stands. (Run `--status` while the helper isn't running: a second copy sees the first one's ComfyUI as "another ComfyUI" and tells the bridge it is busy for a moment.)
6. Start it: `node draft-helper.mjs`. Leave the window open. It writes what it does to `helper.log` beside the script, and ComfyUI's own output to `comfyui.log`.

## Voting between three paintings (optional)

A local model likes to fill empty floor with things that aren't in the plan, different ones each time. For an indoor floor the bridge can send, beside the photograph, where the empty floor is (boxes in pixels, numbers only). The helper then paints the floor three times and `vote.py` takes out what stands on the empty floor of only one painting. Walls, doors and furniture stay as one painting has them.

- It needs two more Python packages, scipy and PyMaxflow: `python -m pip install -r requirements-vote.txt`, with the Python named in `python` (or give another one in `votePython`). Without them the helper paints each floor once, as before, and says so in its log when it starts.
- **To turn it off**, put `"vote": false` in your `painter.json`. It works at once, with no restart.
- A vote takes about four times as long as one painting. If it fails, takes more than `voteS` seconds (60), or a training run needs the card, the helper sends the best painting it has and says it wasn't voted. `pause.flag` stops it at any point, like any other job.

## The three flag files (in `root`)

- **`pause.flag`**: while this file exists the helper is paused. It takes no work; a painting in progress (waiting for ComfyUI, voting, resizing or sending) is stopped within about a second, the ComfyUI it started is stopped right after, and then the bridge is told. Delete the file to let it work again.
- **`training.lock`**: written by a training run while it uses the graphics card (with its process id inside). While that process is alive, the helper says it is busy. A lock left behind by a process that has ended is ignored.
- **`want-card.flag`**: made by the helper when jobs wait while training holds the card, asking the trainer to step aside at its next save. The helper deletes it once no job has waited for a minute, and when it stops. One left behind by an earlier helper (its text starts with "draft helper") is deleted when the helper starts; a flag with other text is left alone.

## Stopping it

Press Ctrl+C in its window, or close the window. On its way out it stops the ComfyUI it started, tells the bridge that a job it was painting failed, and removes the want-card.flag it made. To keep it from working without closing it, create `pause.flag`.

The bridge gives the helper a time for each job (`draftJobS` in the bridge's config, 420 seconds by default; the job says how many seconds are left). The helper stops waiting for ComfyUI while there is still time to say so (it keeps 30 seconds back for the resize and the upload) and gives the job up with a short note.

If the helper is ended some other way (for example from Task Manager), the ComfyUI it started keeps running, and the next start of the helper treats it as "another ComfyUI" and waits. Close that ComfyUI by hand.
