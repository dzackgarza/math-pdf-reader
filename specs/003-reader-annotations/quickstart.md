# Quickstart: Reader Navigation and Annotations

## Focused tests

Prepare the web assets once after relevant input changes. Select one affected
case by its complete literal name; the Puppeteer tests load the current bundle.

```bash
just test-prepare web
just test-file tests/library-e2e.test.ts 'a text note written on a page in the reader is saved into the PDF and is there after a reload'
```

Desktop WebKitGTK cases also run individually through prepared release assets:

```bash
just test-prepare desktop
just test-desktop test_one_press_on_the_highlight_tool_takes_the_highlighter_and_opens_nothing
```

CI runs complete acceptance through `just test-ci`. Neither focused invocation
builds or provisions the app.

## CI acceptance

`tests/library-e2e.test.ts` checks page addresses, reloads, out-of-range pages,
search, outline jumps, highlights, and note creation, edits and deletion. The
cases are `the page in the address wins over the recorded reading position, on open and on reload`,
`a page outside the PDF, or a fragment that names no page, says so and opens and records page 1`,
`in the reader Ctrl+F puts the cursor in the search field, and Enter and Shift+Enter step through the matches`,
`back returns to the place inside the page an outline entry or a search match left, and rapid back and forward end where they were sent`,
`a right-click on selected text keeps the selection, and the highlight in its menu highlights it`,
and the three `a text note` cases.
`tests/desktop_workflow.py` checks tool selection in
`test_one_press_on_the_highlight_tool_takes_the_highlighter_and_opens_nothing`
and keyboard focus in
`test_keys_reach_the_reader_opened_from_the_library_before_any_click_in_it`.
CI runs these cases through `just test-ci`.

Highlight persistence and deletion still need an automated CI case. Until
then, select text, right-click and highlight it. Write a note with the text
tool. Close and reopen the PDF and check both. Edit the note, delete the
highlight, reopen and check that the edit and deletion remain.
