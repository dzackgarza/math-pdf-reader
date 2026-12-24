# Quickstart: Runtime Foundation Validation

## Prerequisites

- Bun, Rust, uv and the checkout's `.envrc` allowed with direnv.
- For the window test: Weston, `xvfb-run` (the case that gives the window the focus),
  `/usr/bin/WebKitWebDriver`, and user namespaces (`unshare -rn`).

## Automated checks

Prepare the affected assets explicitly, then select one complete literal case.
For the PDF and reader addresses and their citation tags:

```bash
just test-prepare server
just test-file tests/server-capture.test.ts 'a captured PDF is served at its PDF URL and read back into a reader page with citation tags'
```

For the browser reader's copied URL:

```bash
just test-prepare web
just test-file tests/reader-document.test.ts 'the reader link button copies the captured PDF URL'
```

For the actual desktop window:

```bash
just test-prepare desktop
just test-desktop test_a_captured_reader_address_draws_its_pdf_in_the_window_and_again_after_reload
```

Expected: the reader and PDF addresses answer for a stored key and give 404 otherwise.
A revisit of `/read/<key>` shows the same paper at its recorded page. Copy PDF link
gives the original URL. The window reaches the origin and renders a captured PDF. It
shows the failure page when the port is taken or the web bundle is missing. A failed
rebuild exits 1 and never starts the installed binary.
CI runs the full runtime acceptance through `just test-ci`; focused commands retain
their complete logs and do no implicit sync, compilation or installation.

## CI acceptance

`tests/server-capture.test.ts` checks the PDF address, reader address and citation
tags in `a captured PDF is served at its PDF URL and read back into a reader page with citation tags`.
`tests/library-tabs.test.ts` checks that capture opens a tab, and
`tests/reader-document.test.ts` checks that Copy PDF link returns the captured URL. `tests/desktop_workflow.py` checks the rendered PDF
after reload and the port conflict in
`test_a_captured_reader_address_draws_its_pdf_in_the_window_and_again_after_reload`
and `test_a_port_already_taken_shows_math_pdf_reader_is_not_serving_in_its_window`.

`tests/launch.test.ts` checks the build-failure terminal, critical notification,
exit status and absence of an app launch in
`a failed rebuild keeps its output in a terminal that waits for Enter, sends a critical notification, exits 1 and starts no app`.
