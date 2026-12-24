# Research: PDF Capture and Provenance

## Decision: Preserve the shared cross-browser eligibility predicate

**Rationale:** `src/extension/interception.ts` and
`src/extension/firefox-interception.ts` already express the required MIME,
filename, path, GET, frame, and own-origin rules. Keeping one semantic predicate
prevents Chrome and Firefox from drifting.

**Alternatives considered:** Separate browser-specific eligibility rules were
rejected because the feature requires symmetric behavior and shared fixtures.

## Decision: Keep Chrome download capture and Firefox response streaming

**Rationale:** Chrome's declarative response rules cannot expose navigation bodies,
so Chrome must rewrite the response into a download and submit the saved path.
Firefox can use `webRequest` and `filterResponseData` to stream the response body.
This is an external browser-platform constraint, not an implementation preference.

**Alternatives considered:** A single response-body strategy was rejected because
Chrome and Firefox do not expose equivalent interception APIs.

## Decision: Keep provenance embedded in the PDF and treat the index as derived

**Rationale:** `server/src/store.rs` already stages bytes, computes the original
SHA-256, embeds URL/time/hash metadata, and writes the durable PDF. This directly
preserves the constitution's provenance invariant across reindexing.

**Alternatives considered:** A sidecar-only provenance record was rejected because
it would fail when the index is rebuilt or the PDF is moved independently.

## Decision: Preserve local bytes and recover original URL before mirrors

**Rationale:** `server/src/sources.rs` already verifies fetched bytes against the
original hash and tries the provenance URL before mirror locations. Recovery must
remain explicit and must not replace a local paper with an unverified response.

**Alternatives considered:** Replacing from the first reachable URL was rejected
because reachability does not establish that the bytes are the captured paper.

## Decision: Use the existing SSE open-reader event for reader opening and focus

**Rationale:** Successful capture already publishes `open-reader`, and the Tauri
desktop listener brings the window forward. The plan should strengthen observable
failure behavior for Wayland sessions and Wayland timing rather than create a
second launch protocol. Other desktop sessions are outside this feature's focus
validation boundary.

**Alternatives considered:** Direct extension-to-Tauri control was rejected because
the local server is the existing boundary shared by both browsers and the library.

## Decision: A focus that the desktop does not give is a focus failure

**Rationale:** The [xdg-activation protocol](https://wayland.app/protocols/xdg-activation-v1)
lets a compositor refuse to activate a window, and the call that asks for the focus succeeds
in both cases. After a capture the follower script therefore looks at whether the page gets the
focus. If the page has no focus at any moment within three seconds, the reader pane shows "The
reader opened, but Math PDF Reader could not focus its window. Click the window to focus it."
When the call itself fails, the message also gives the reason of that failure. The bound is
an estimate. It covers a hidden window, which gets the focus only after the compositor maps
it (`docs/m5.md`, Focus after show). Other desktops also tell the user of a refusal: [GNOME Shell](https://gitlab.gnome.org/GNOME/gnome-shell/-/blob/main/js/ui/windowAttentionHandler.js)
shows a notification, and
[Windows](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow)
flashes the taskbar button.

**Alternatives considered:** One look at the end of the wait was rejected because a user who
returns to the browser for the next paper would get a false report. The window's `focus` event
was rejected because the assistant pane is a frame, and a frame takes that event;
`document.hasFocus()` includes frames. The tray's Show item is not in the message, because it
sends the request that the desktop just refused. The library's own message area was rejected
because it is invisible while a paper's tab is open, and a capture always opens one.

## Decision: Treat the recovery validation corpus as a named fixture module

**Rationale:** SC-003 requires an aggregate restoration rate over fixtures whose
original or mirror source serves matching bytes. Keeping the corpus in
`tests/fixtures/recovery-cases.ts` makes the classification explicit and lets the
source-recovery integration test calculate the threshold from the same cases.

**Alternatives considered:** Inferring the corpus from individual test assertions
was rejected because it would make the measurable population implicit and fragile.

## Decision: Validate through existing repository gates and focused fixtures

**Rationale:** The repository already has Bun, Rust, Python, browser-manifest, and
source-recovery tests plus `just` QC recipes. New tests should target the missing
boundaries: exact interception parity, actionable failures, focus/event behavior,
original-before-mirror ordering, and provenance retention.

**Alternatives considered:** A new test framework or a broad rewrite of existing
fixtures was rejected as unnecessary and contrary to the repository's wiring-only
architecture.

## Decision: Generate the Python wire models with datamodel-code-generator from Zod's own export

**Rationale:** The schemas are authored in Zod, and the Rust types are already generated from
them. [Zod 4](https://zod.dev/json-schema) prints a registry of schemas as linked JSON Schemas,
so the first half needs no other package. The
[Pydantic documentation](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/datamodel_code_generator/)
names datamodel-code-generator for the second half. It writes Pydantic v2 models, reads its
[settings from `pyproject.toml`](https://datamodel-code-generator.koxudaxi.dev/ci-cd/) and needs
no custom template for these documents. It is a development dependency: the generated file is
committed, so `uv sync`, the wheel build and the installed app do not need Bun.

**Alternatives considered:**

- [`zod-to-json-schema`](https://github.com/StefanTerdell/zod-to-json-schema) was rejected: it has
  no maintenance since November 2025, does not read Zod 4 schemas, and names the native function
  as its replacement.
- [quicktype](https://github.com/glideapps/quicktype) was rejected: it reads JSON Schema and writes
  Python, but its documentation gives no Pydantic output
  ([quicktype#1474](https://github.com/glideapps/quicktype/issues/1474)).
- The JSON Schema document of the Rust build was rejected as the input for Python: the typify
  rewrites remove the date-time pattern, so Python would accept other timestamps than Zod.
- A generator or a template of our own was rejected: a maintained tool does the work.
- Generation at the build of the wheel only was rejected: a fresh checkout would have no models,
  and the build of the wheel would need Bun.

## Decision: Refuse noncanonical values, and do not repair stored ones

**Rationale:** The [contract](contracts/python-wire.md) gives the rule and its reason. The commands
of commit e96cce8 accepted the offset `+0000` and an FTP lineage URL, and `read` then printed
values that the Zod schemas refuse. `tests/fixtures/stored-by-cli` holds PDFs that those commands
wrote.

**Alternatives considered:** Acceptance of the old forms in Zod was rejected because it weakens the
contract of every consumer for values that the app does not write. A conversion at read time was
rejected because provenance is the exact text that the capture recorded.
