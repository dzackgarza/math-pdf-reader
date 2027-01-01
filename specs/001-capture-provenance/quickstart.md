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

## CI acceptance

`just test-ci` runs every case below. The cases of `tests/capture-*.test.ts` run
in Chromium and in Firefox.

| Scenario | Case |
| --- | --- |
| A PDF link is captured in the browser | `tests/capture-status.test.ts`: `an arXiv /pdf/ URL without .pdf is captured with its link text, and the tab returns to the page that holds the link` |
| The paper opens at a stable local reader address | `tests/desktop_workflow.py`: `test_a_captured_reader_address_draws_its_pdf_in_the_window_and_again_after_reload` |
| On Wayland the window gets the focus | `tests/desktop_workflow.py`: `test_a_capture_with_the_window_hidden_shows_the_window_with_the_focus_and_reports_no_failure` |
| On Wayland a refused focus is reported and the paper is kept | `tests/desktop_workflow.py`: `test_a_capture_whose_window_gets_no_focus_reports_the_focus_failure_and_keeps_the_paper` |
| With capture off, the browser opens the PDF | `tests/capture-status.test.ts`: `with capture turned off a PDF link opens in the browser; turned back on, it is captured` |
| A response that is not a PDF is not intercepted | `tests/interception.test.ts`: `shared eligibility predicate: ordinary HTML` |
| An embedded PDF is not intercepted | `tests/capture-frames.test.ts`: `an inline <embed> of a PDF is left to the browser` |
| A small frame is not intercepted | `tests/capture-frames.test.ts`: `a sub-frame below the minimum frame size is handed back to the browser's viewer` |
| A POST is not intercepted | `tests/capture-frames.test.ts`: `a PDF returned by a POST form is left to the browser` |
| The bucket's own URLs are not intercepted | `tests/capture-frames.test.ts`: `the bucket's own PDF URLs are not intercepted` |
| With the bucket stopped, the capture page shows the failure and **Open in the browser** | `tests/capture-delivery.test.ts`: `with the bucket stopped, the capture page shows the failure and opens the PDF natively on request` |
| Rebuild restores a PDF from its PDF URL, or from a mirror when the PDF URL no longer serves it; a failure keeps the record | `tests/server-sources.test.ts`: `an item the export holds whose PDF is gone needs re-fetching; Rebuild restores it from the PDF URL or a mirror` |
| The library lists a lost PDF until Rebuild restores it | `tests/library-sources.test.ts`: `a lost PDF the export holds is listed under Needs Re-fetch until Rebuild restores it` |

Focus on other desktop sessions is outside this feature's scope.
