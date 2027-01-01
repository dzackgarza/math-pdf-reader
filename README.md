# Math PDF Reader

Math PDF Reader is a reading inbox for mathematics PDFs, before Zotero. Open a link and read, annotate, or extract the PDF without first creating a citation. Lecture notes, informal manuscripts, and circulating monographs often lack usable citation metadata, and many PDFs you open aren't ones you'll read again or cite. Only **Send to Zotero** adds a document to your citation library.

Chrome and Firefox hand PDFs to the local reading bucket, which embeds provenance and opens them in the desktop EmbedPDF reader. The bucket holds your reading material independently of Zotero. It is not a second bibliography, and using it does not imply automatic expiration.

[Architecture map](ARCHITECTURE.md) — implemented subsystems, source references, diagrams and machine-readable model.

## Layout

| Path | What it is |
| --- | --- |
| `server/` | Rust (axum) bucket server: capture endpoint, PDF and reader URLs, library API, index export, the store's file layout and every write to it, the plugin runners; `pdf-bucket` CLI (`serve`, `export-index`, `import-index`, `rebuild-cache`, `rebuild-catalog`, `forget`) |
| `src/contract` | zod contracts for the API, the store's answers, the config and the documents; the server's Rust types and the Python models of `pdfbucket` are generated from them |
| `src/web` | React library UI served by the server |
| `src/extension` | WXT WebExtension, built for Chrome and Firefox |
| `desktop/` | Tauri app: the window, the tray, and the bucket server in the same process |
| `src/pdfbucket` | Python package: the pikepdf and MuPDF commands the server runs (embed provenance and metadata, infer metadata, read a PDF's record, render a thumbnail) |
| `plugins/manifests` | Shipped extraction plugin manifest |
| `tests/` | Bun tests (`*.test.ts`) and Python tests (`test_*.py`) |
| `tests/fixtures` | Everything the tests and evidence scripts consume, including the Zotero Connector build (zip) |

## Data

Stored PDFs and the records database `bucket.sqlite` live in `$XDG_DATA_HOME/pdf-bucket` (`~/.local/share/pdf-bucket` when `XDG_DATA_HOME` is unset).
The database holds the filing, the reading sessions, the keys removed on purpose, the catalog of the PDFs and the state of unfinished file operations. The files `bucket.sqlite-wal` and `bucket.sqlite-shm` belong to it while it is open: copy the data root while the app is stopped, or copy the three files together. The catalog is derived from the PDFs, and `pdf-bucket rebuild-catalog` reads each PDF again.
The first start on a data root of an earlier version imports its JSON records and moves the originals to `legacy-records/`. A record file that cannot be read stops the start with its name and the reason.
Each paper occupies `<root>/<key>/`. Its current PDF is `<key>.pdf`; its Markdown extraction is `<key>.md`; its extraction artifacts are under `<key>.extraction/`. Other paper-specific files belong in the same directory. An explicit arXiv promotion replaces the PDF under the same key and retires the old PDF and extraction after success. The new PDF carries its own provenance and the captured provenance as historical lineage. Startup moves legacy flat files into these directories by rename. A destination collision stops startup and preserves both paths.
The index export lives beside it, in `$XDG_DATA_HOME/pdf-bucket-export/index.json`: every stored item's provenance, filing and a record of its extraction files, and the collections, saved searches and reading sessions, in key order with a fixed field order, so two exports diff line by line.
The app rewrites it after every capture, filing change and reading session; `just export-index` writes it on demand, safely while the app runs.

The export never drops an item whose PDF went missing without being deleted or sent: it refuses, and the library's status bar says so and names the items.
Rebuild them, or forget an item that is gone for good (`DELETE /api/missing/<key>`, or `just forget <key>`), which drops its filing and lets the export go on.
A delete or send records its intent in the database before the PDF goes to the trash, and the next start finishes a removal that a quit or a crash interrupted, so the export drops the item.

If PDFs are lost, `just rebuild-cache` downloads each one the export lists from its recorded PDF URL into the same key, and stores it only when it hashes to the recorded original SHA-256. It prints one outcome per item (`present`, `restored`, `dead` with the HTTP status or network error, `changed` with both hashes) and exits 1 when any item was not restored.
If the whole data root is lost, the first start in the new root imports the filing and the reading sessions from the index export, and `just rebuild-cache` then restores the PDFs. `just import-index FILE` does the same import from another export file, while the records hold no filing.

## Running

Math PDF Reader runs while its app runs, like Zotero: the app is the bucket's server, as Zotero is the server of its local API, and **Quit Math PDF Reader** in the tray stops it.
Closing the window hides it to the tray; the bucket keeps capturing.
Click the tray icon for **Show Math PDF Reader** and **Quit Math PDF Reader**. Starting Math PDF Reader while it runs shows the running window.
If the bucket cannot serve (its port is taken, the web bundle is missing, the `.envrc` is blocked), the window shows why.

`just provision` builds the app, installs it at `~/.local/bin/pdf-bucket-desktop` with a launcher entry, an icon and a login autostart entry, and starts it.
The launcher entry, the autostart entry and `~/.local/bin/pdf-bucket` all run `scripts/launch`, which compares a hash of the build input (`scripts/source-fingerprint`) with the one the last provision stamped in `$XDG_DATA_HOME/pdf-bucket-app/source-fingerprint`. A different hash runs `just provision-for-launch` first (the same build and install; the launch starts the app), and a failed rebuild stops the launch with a notification: no start runs an old build, whether the source changed by a commit, a pull or an uncommitted edit.
Desktop sessions that run XDG autostart start it at login.
On Hyprland, the session target starts it: `just provision` adds a drop-in to `hyprland-session.target` (docs/m5.md).

### Assistant pane

Every PDF tab has a collapsible right sidebar (collapsed by default, resizable by its left edge, both remembered) that shows OpenCode's own web UI in a frame, one chat per stored PDF.
The app runs `opencode serve` privately for it: loopback port `ai.port`, its own data (sessions) under `$XDG_DATA_HOME/pdf-bucket-ai`, and a generated password in the file `password` there. It reads your own OpenCode config and model catalogue (providers, models), and your logins (`auth.json`) are linked in; the `reader` agent is layered over them. The server starts on the first expanded pane and ends with the app.
The chat opens in the paper directory. The reader can inspect the current PDF, LaTeX, Markdown and other artifacts with OpenCode's file and shell tools. The app reports the exact displayed page and an optional low-fidelity search hint. The assistant reads the most faithful source in the directory: the authored arXiv LaTeX, else the OCR Markdown, else the pages of the PDF. The hint only helps it find the displayed page in that source. The assistant checks the passage in a paper artifact before answering. Files added during a conversation are immediately available. See the [assistant contract](specs/009-assistant-document-directory/contracts/assistant-api.md).
If `ai.binary` is not on the app's PATH, or the server does not answer within `ai.startup_timeout_seconds`, the pane shows the reason (the server's log is `opencode.log` in the same directory) and **Try again**.

### Hyprland

After a capture the window asks for focus.
By default Hyprland only marks it urgent.
To bring the window to the front with the captured PDF's tab, load the shipped window rule from the Hyprland Lua config (for example `~/.config/hypr/confs/windowrules.lua`):

```lua
dofile("<checkout>/desktop/hyprland/pdf-bucket.lua")
```

The rule sets `focus_on_activate` for the bucket window only.
`docs/m1.md` records the events with and without it.

### Logs

Each run of the app writes `$XDG_STATE_HOME/pdf-bucket/logs/<start time>-<pid>.log` (`~/.local/state/pdf-bucket/logs` when `XDG_STATE_HOME` is unset). The app keeps the newest 30 runs.
The file holds the timestamped stderr of the app and of its WebKit web and network processes. The journal gets the same lines without the timestamps.
The `pdf-bucket:` lines hold every failure the app shows or records: refused and failed requests, extractions that failed, timed out or were rejected, Retrieve metadata, Add Folder files, the index export, and the app's own dialogs and start failures. WebKit's `CONSOLE` lines hold the failures the library shows.
The `diag:` lines record:

| Event | Lines |
| --- | --- |
| start | process id, log path, the `WEBKIT_*`, `GDK_*`, `GSK_*`, `WAYLAND_*`, `LIBGL_*` and `MESA_*` environment, WebKit's hardware acceleration policy |
| renderer | web process terminated (with the reason), web process responsive or not, failed loads |
| window | Tauri window events, GTK map and unmap of the window and the webview, webview size and scale, window state |
| system | suspend and resume, from logind's `PrepareForSleep` |
| page | `page {...}`: load, visibility and page lifecycle, uncaught errors, unhandled rejections, lost canvas contexts |
| probe | every 5 minutes, and 0, 2 and 15 seconds after a resume: renderer and widget state, then whether the page answered and drew a frame within 5 seconds |

A probe that the page answered without a frame means the web process runs but draws nothing.
A probe the page did not answer means the page's script does not run or cannot reach the app.

## Browser extensions

Each extension exists once, in `~/.local/share/pdf-bucket-app/extensions`:

| Path | Browser |
| --- | --- |
| `chrome-mv3/` | Chrome and Chromium, Manifest V3, loaded unpacked |
| `firefox-mv2/` and `firefox.xpi` | Firefox, Manifest V2, and its package signed by addons.mozilla.org |

The private `just _provision-extensions` recipe builds both from the current commit, installs them there,
and removes the builds from the checkout. addons.mozilla.org signs a changed Firefox build as an unlisted add-on.
The version is `1.0.<n>`, where `<n>` is the number of commits in the checkout, so each commit's build has a greater version than the one before.
The bucket reports the provisioned versions at `/status`. An extension whose version differs refuses every capture, shows `OLD` on its badge, and waits for the provisioned build:

- Chromium reloads it from the installed directory within a minute.

- Firefox installs it from the bucket at its next add-on update check, within a few minutes.

A PDF link opens in the desktop window.
The browser tab goes back to the page you clicked the link on, or closes when it was opened only for the PDF. If Math PDF Reader cannot save the PDF, the tab stays with the error and a link that opens the PDF in the browser.

Once installed, the extension has a toolbar button.
Its badge shows the state: `ON` means the bucket answers and PDF links go to it, `OFF` means capture is switched off in this browser, `OLD` means the extension is not the provisioned build, and `!` means the bucket is not reachable or cannot store PDFs.
Click the button to see the bucket's address, version and data folder, switch capture on or off for this browser, and see the last capture.
The same page is the extension's options page.

Each browser needs one setup step after running the private extension recipe:

- **Chrome or Chromium:** run `just _provision-extensions` once, so that the installed directory exists.
  Then open `chrome://extensions`, turn on Developer mode, remove any other Math PDF Reader, press **Load unpacked** and choose `~/.local/share/pdf-bucket-app/extensions/chrome-mv3`.

- **Firefox:** run `just firefox-policy`, which asks for sudo, then restart Firefox.
  The recipe merges an enterprise policy into `/etc/firefox/policies/policies.json`: Firefox force-installs the add-on from the bucket, checks the bucket for updates, and checks every add-on for updates each 120 seconds.

## Commands

| Command | What it does |
| --- | --- |
| `just` | list recipes |
| `just run` | desktop app from source (`tauri dev`), serving the configured bucket |
| `just build` | web bundle and desktop binary |
| `just provision` | build, install and start the app |
| `just export-index` | write the index export |
| `just rebuild-cache` | re-download missing PDFs from the export |
| `just test-file FILE [TEST_NAME]` | one test file or one literal test name, with a 60-second process limit and complete saved output |
| `just test-prepare server` | prepare the locked Python environment and incremental Rust server once |
| `just test-prepare web` | prepare the server and production web bundle for browser scenarios |
| `just test-prepare desktop` | prepare the Python environment, web bundle and desktop binary (release build without link-time optimization) |
| `just test-desktop TEST_NAME` | one named desktop scenario on that desktop build, which it prepares first, in a private network namespace |
| `just check-reader-tabs CONFIG [EXPECTED]` | model-check one configuration of the reader-tab machine with TLC |
| `just check-zotero-send CONFIG [EXPECTED]` | model-check one configuration of the Zotero send machine with TLC |
| `just test-commit` | check staged syntax, rebuild changed server and web assets, and compare `src/pdfbucket/wire.py` with the staged file |
| `just test-push` | prepare the server and web assets, check changed-file syntax, run the few tests that can refute the change and check the TypeScript types |
| `just test-ci` | full acceptance: suites, typechecks, web build, Rust checks and desktop scenarios |

### Focused development checks

Choose one affected case, or one genuinely small related file. `TEST_NAME` is the
complete literal name printed by Bun or the pytest function name; regex unions and
partial matches are not selectors. The shared `ai-test-focus` runner retains
the complete log and reports its path. A missing selection or a timeout fails.

```bash
just test-file tests/interception.test.ts
just test-file tests/server-status.test.ts 'status reports a ready storage contract for an existing writable root'
```

Each commit prepares the server and web bundle for focused tests. After a change of
their build inputs, choose `prepare_focused` in the run before the focused case
([Workflow-owned Git checkpoints](AGENTS.md#workflow-owned-git-checkpoints),
[Focused test feedback](AGENTS.md#focused-test-feedback)). Desktop
scenarios require the desktop build of the `scenarios` Cargo profile, which `just test-desktop` prepares before its case. Source and output fingerprints reject missing,
overwritten or stale server, web and desktop artifacts before a test uses them.
Rust inputs include the embedded `pdf-bucket.config.json`; the desktop also tracks
the build `PATH` that it compiles for tool resolution. Restoring exact input bytes
and the prepared environment permits reuse without rebuilding.
Documentation, specs and test edits do not invalidate compiled assets. The Bun
preload only isolates scratch files; it does not install dependencies or compile.
Browser capture scenarios still build their own port-specific extension fixture.

`test-prepare` and `test-file` use checkout assets and private app instances. They
do not install, restart or alter the running desktop app. Run `just provision`
once when delivering a completed change to the installed app's behavior, and
verify that behavior there. Documentation and test-tooling changes need no app
provision. CI runs acceptance separately from the edit loop.

`just build` sets `NO_STRIP`: the strip that linuxdeploy bundles cannot read the `.relr.dyn` sections of current distribution libraries, and the AppImage build fails without it (tauri-apps/tauri issue 8929; Tauri's AppImage guide).

Agents: read `AGENTS.md` first.
