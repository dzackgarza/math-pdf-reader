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

## Check in the provisioned app

After `just provision`, with the app on port 8770:

1. Open `http://127.0.0.1:8770/read/<key>#page=3`. Page 3 shows. Scroll to page 5; the address
   reads `#page=5`. Reload; page 5 shows.
2. Open `#page=9999`. A message names the page as outside the PDF, and page 1 shows.
3. Ctrl+F, type a word, press Enter; the next match shows. Open the outline and press an entry.
4. Select text, right-click, press Highlight. Write a note with the text tool. Close and reopen
   the PDF; both are there. Edit the note's text, delete the highlight, reopen; the change holds.
5. Select the highlight tool in Annotate mode; no options popup stays over the page.
6. Open a PDF from the library and press PageDown before any click; the PDF scrolls.
