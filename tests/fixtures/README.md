# Capture fixtures

The browser capture suite exercises the same eligibility policy in Chrome and Firefox.

| Fixture family | Expected result |
|---|---|
| `application/pdf`, `application/x-pdf` | Capture on GET document navigations |
| `.pdf` URL with generic or missing MIME | Capture |
| PDF `Content-Disposition` filename with generic or missing MIME | Capture |
| POST response | Leave native; do not re-fetch with GET |
| Small embedded frame | Leave native |
| Bucket-origin PDF | Leave native |
| Unavailable bucket | Show an explicit failure and native-open action |

`capture-cases.ts` is the shared response-predicate matrix. The browser end-to-end
suite additionally verifies request method, frame size, and origin boundaries.

`arxiv-corpus.json` contains titles, authors, and identifiers from the first 20
results of the arXiv API `cat:math.AG` query, retrieved 2026-11-22. The
discovery test serves these bibliographic records as a local Atom feed.

`image-only.pdf` is two pages of drawn shapes with no text and no outline, as a scan
without OCR is. Write it again with `uv run --with reportlab tests/fixtures/image-only.py`.

`mineru-ten-page-notes/` is the result of a MinerU precise run on `ten-page-notes.pdf`
(docs/m4.md). `mineru-cross-page/` is PDF pages 14 and 15 of arXiv math/0007048v1 from
a MinerU precise run (MinerU 3.4.4, backend `hybrid`) on 2026-12-04: the entries of
`content_list.json` and the `pdf_info` pages of `layout.json` with `page_idx` 13 and 14,
renumbered to 0 and 1, and the part of that run's `full.md` that holds their body
blocks. MinerU merged the paragraph that crosses from page 14 to page 15 into the last
block of page 14, so the first block of page 15 carries `lines_deleted`.

`stored-by-cli/` holds PDFs that the `pdfbucket` commands of commit e96cce8 made from
`image-only.pdf`. `records.json` is the answer of `pdfbucket read` of that commit for
`canonical.pdf`, `colon-offset.pdf` and `https-lineage.pdf`. `basic-offset.pdf` holds a capture
time with the offset `+0000` and `ftp-lineage.pdf` holds an FTP lineage URL; the wire schemas
accept neither.
