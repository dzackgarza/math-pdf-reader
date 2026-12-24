# Quickstart: Reader Workspace Validation

CI runs the following cases of `tests/library-*.test.ts` and `tests/reader-*.test.ts` through `just test-ci`.
The case names below identify the automated form of each reader action.

- **Two papers and switching (US1/AC1, AC2, SC-001, SC-005):**
  `two open PDFs keep their own page and zoom through switches between them and the Library, and each switch shows its PDF within 2 s`.
- **Sleep (US1/AC3):**
  `past five PDF tabs the one shown longest ago sleeps, its PDF closed in the viewer, and wakes at the same place and zoom when shown; Sleep Tab in a tab's menu puts that tab to sleep, showing the tab to its right in place of the one shown`.
- **Active document (US2/AC2, SC-002):**
  `a PDF shown from its library row or from its tab is the one tab selected, the one PDF the viewer shows, at its own page, and the library rows show the pages left`.
- **Close (US2/AC3):**
  `closing a PDF's tab right after a note is written saves the note into the PDF first`.
- **Address (FR-006):**
  `while a PDF's tab shows, the window's address is that PDF's reader at the page shown; the Library tab gives back the library's own address and view`
  and `a reader address with a page shows that page in under 5 s`.
  The first case also opens the displayed address in a second browser page and checks the visible PDF page there.
- **Save and conflict (US3/AC1, AC2):**
  `a note saved over a PDF changed elsewhere shows the conflict, and closing its tab asks first until the copy is saved over it`.
- **Reload (US3/AC3, FR-009):**
  `a reload of the library window gives back its tabs in order, the tab shown at its page and zoom, and the Library when it showed`.

## How the reader tests in tests/reader-*.test.ts and tests/library-tab*.test.ts work

EmbedPDF draws its UI in the viewer's shadow root; Puppeteer's `>>>` reaches into it.
EmbedPDF draws each page in a white box (its snippet's `renderPage`), and draws the page's
own text into images, not elements. The viewer is shared by all tabs, so page images alone
can still belong to a different PDF: `readerLoaded` waits for the shown key, a laid-out
document and an image inside a page box.

- **Page box.** The page box below the PDF holds a typed page before EmbedPDF moves there,
  so the shown page is read from the page box and from EmbedPDF's view. A PDF of one page
  has no page box, so `firstPageCorner` scrolls through EmbedPDF itself. EmbedPDF draws only
  the pages near the shown one; page 1 is the highest page drawn once its top is in the
  window. A zoom that is still settling moves and resizes the page, so the corner is read
  once it stays in place.
- **Scrolls.** `scrollBy` waits until a smooth scroll stops, then scrolls at once through
  EmbedPDF's viewport. Native wheel scrolling rounds fractional device pixels at page
  boundaries, so the wheel test allows a 1 px difference.
- **Keys.** The reader shown answers its keys at once: Ctrl+= zooms with no click first,
  and the keys that scroll a page scroll the PDF. Keys pressed inside the PDF reach the tab
  strip.
- **Notes.** A note is written with the free-text tool from the Annotate toolbar. That
  toolbar opens below the main one and moves the pages down, so the page corner is read
  after it opens. After a note, the tool stays selected, and its button would deselect it.
  EmbedPDF ends a note's edit only when the note loses focus, so the test clicks the page
  before it places the next note.
- **History.** A page typed into the page box, a link, an outline entry and a search match
  are jumps; the reader's address names the page shown. A scroll inside a page moves no
  page, and Back returns to that place in the page, not to its top. The outline sidebar
  opens first, because opening it can change the page scale and so every scroll position.
  Back, Forward and Back with no wait end at page 2's place: the search jump replaced the
  outline jump in the history after it.
- **Fixture positions.** In the link test, the reference to Section 3 on page 1 links to
  page 3; its box is at 246–253 pt across and 161–170 pt down the 612 pt page. In the
  highlight test, the problem set's first exercise line is at 237–246 pt from the top of its
  595 pt page, from 146 pt across. "unimodular" is on pages 6 and 10.
- **Tabs.** A PDF loads while its tab is hidden and has drawn its pages when the tab shows.
  The Library tab answers Enter itself, so the test clicks the row to give the row focus.
  The tab strip is the way back, so a reader in a tab has no Library button. A tab that
  sleeps has its PDF closed by EmbedPDF, which closes documents asynchronously; it keeps a
  place inside page 3 and its zoom through the sleep.
- **Saves.** The reader's Library button leaves once every annotation is saved and the
  reading session is reported. A test holds the note's save to prove that leaving asks
  first while two saves (the note and then its text) are in flight. A read-only store lets
  the server read the PDF but stops its atomic save; the test watches a real navigation and
  asserts that dismissing the warning keeps the reader open. When a metadata write lands
  after the reader loaded, the server writes the metadata into the reader's older copy, and
  the answered tag names the bytes the next save starts from. When another window saves
  the PDF first, closing the tab asks first, Cancel keeps the tab, and the desktop tray's
  Quit (`follow-open-events.js`) hears that a reader cannot settle.
- **Readings.** A page shown for six seconds is a reading that the tab owes the bucket when
  it closes. Twelve seconds of reading is under the default minimum of thirty, so no
  timeline session appears.
- **Titles.** Zotero identifies the arXiv URL once the test lets it answer; nothing
  identifies other URLs. The PDF from that URL has no title of its own, so it opens under
  its link text. A new page comes to the front, and Chromium draws no frames for a page
  behind it, so the test brings the library to the front again before it checks the tab.
  The PDF's own reader page carries the title and citation tags that a Zotero Connector
  reads.
- **Theme.** The library background is the surface token in `index.css`; the reader follows
  EmbedPDF's colour scheme. The night-mode test reads a screenshot pixel in page 1's white
  margin. A reader opened later also opens in night mode.
