# Quickstart: Capture and Provenance Validation

## Prerequisites

- Bun dependencies installed.
- Rust toolchain available.
- Chromium and Firefox available when selecting a browser capture case; those
  scenarios build their own extension for the fixture server's port.

## Focused automated checks

```bash
just test-file tests/interception.test.ts
just test-prepare server
just test-file tests/server-capture.test.ts 'a captured PDF is served at its PDF URL and read back into a reader page with citation tags'
```

Choose one affected case per invocation with `just test-file FILE TEST_NAME`, or
one small file such as interception. `TEST_NAME` is a complete literal name.
Browser capture names include their browser suite. CI owns full suites and
typechecks; do not replay them at every edit.

Expected result: eligible Chrome and Firefox fixtures capture through equivalent
contracts; ineligible requests remain native; failures expose native-open actions;
embedded provenance survives reindexing; source rebuild tries the original URL
before mirrors and rejects mismatched bytes.

## Manual browser checks

1. Start the normal app launcher.
2. Navigate to a PDF fixture in Chrome and Firefox.
3. In a Wayland session, verify the paper opens at a stable local reader URL and
   the desktop window is raised, or that an actionable focus failure is shown.
   Focus behavior in non-Wayland sessions is outside this feature's scope.
4. Repeat with capture disabled and verify the browser remains native while status
   shows capture is disabled.
5. Exercise a non-PDF response, a POST, a small embedded frame, and a bucket-origin
   URL; verify none is intercepted.
6. Stop or make the bucket unavailable, capture a PDF, and verify the error page
   offers **Open in the browser**.
7. Mark a captured paper Needs Re-fetch, remove its local bytes, and verify rebuild
   attempts the original URL before mirrors and retains the record on failure.

## Evidence to record

- Browser and fixture used.
- Capture response and reader URL.
- Embedded provenance fields and original SHA-256.
- Visible failure text and native-open result.
- Recovery attempt order and final state.
- Wayland focus result or explicit focus failure.
