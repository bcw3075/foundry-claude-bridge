# The draft helper

A small program for your own PC. It makes free draft paintings of map floors for the bridge, using a local image model in ComfyUI on your graphics card, so you can see a rough version before paying for a real painting.

Your PC asks the bridge for work. The bridge never connects to your PC, so you don't open any port and the bridge doesn't need your PC's address. Every request the helper sends is signed with a private key that stays on your PC.

## What it can and cannot do

- It runs **one fixed ComfyUI workflow** (the workflow file you give it), only on this PC (`127.0.0.1`). It refuses to start if `comfyUrl` points anywhere else.
- The bridge can send it **only a photograph and a few short facts** (the setting, the walls, the floor, whether there are stairs). The helper turns those facts into words with your own `painter.json`. The bridge can't send words of its own to the model, choose a model, or name a file or folder on your PC.
- It sends back only the finished picture, or a short note saying why it gave a job up.
- **The private key never leaves the PC.** It is never printed, logged or sent. The bridge only has the public half, which is not a secret.
- It never touches a ComfyUI it didn't start: if one is already running (for example a training run's), it waits and tells the bridge it is busy.

## Install

You need Node.js 18 or newer, ComfyUI with the model and workflow, and Python with Pillow (`pip install pillow`; ComfyUI's own Python usually has it). The helper needs no `npm install`.

1. Copy this whole `helper` folder to the PC, for example to `D:\Draft Helper\helper`.
2. Copy `draft-helper.example.json` to `draft-helper.json` in the same folder and fill it in:
   - `bridgeUrl`: the bridge's public address (https).
   - `keyFile`: where the private key is kept.
   - `root`: the painter's folder; the three flag files below live there.
   - `comfyInput`: ComfyUI's `input` folder.
   - `comfyStart`: the command that starts ComfyUI, as a list (the program, then each argument on its own). Paths with spaces are fine. Name a program (`powershell.exe` with `-File` and your script, or ComfyUI's `python.exe` with `main.py`), not a `.bat` or `.cmd` file: the helper starts it without a command shell.
   - `python`: the Python that has Pillow.
   - `painterFile` and `workflowFile`: your `painter.json` and the workflow in ComfyUI's API format.
   - `nodes`: the workflow's node numbers for the picture, the size, the caption, the seed, the LoRA and the output, if yours differ from the example.
3. Open a command prompt in the folder and run `node draft-helper.mjs --init`. It makes the key (only the first time; it never replaces one) and prints one line: the public key.
4. Put that line in the bridge's `config.json` as `"draftHelperKey"`, with `"draftPainter": true`, and restart the bridge.
5. Check it: `node draft-helper.mjs --selftest` shows the caption and size it would use, without the network. `node draft-helper.mjs --status` asks the bridge once and shows how many jobs wait and how the helper stands. (Run `--status` while the helper isn't running: a second copy sees the first one's ComfyUI as "another ComfyUI" and tells the bridge it is busy for a moment.)
6. Start it: `node draft-helper.mjs`. Leave the window open. It writes what it does to `helper.log` beside the script, and ComfyUI's own output to `comfyui.log`.

## The three flag files (in `root`)

- **`pause.flag`**: while this file exists the helper is paused. It takes no work; a painting in progress is stopped within about a second, and the ComfyUI it started within a few seconds. Delete the file to let it work again.
- **`training.lock`**: written by a training run while it uses the graphics card (with its process id inside). While that process is alive, the helper says it is busy. A lock left behind by a process that has ended is ignored.
- **`want-card.flag`**: made by the helper when jobs wait while training holds the card, asking the trainer to step aside at its next save. The helper deletes it once no job has waited for a minute.

## Stopping it

Press Ctrl+C in its window, or close the window. It stops the ComfyUI it started on its way out. To keep it from working without closing it, create `pause.flag`.

If the helper is ended some other way (for example from Task Manager), the ComfyUI it started keeps running, and the next start of the helper treats it as "another ComfyUI" and waits. Close that ComfyUI by hand.
