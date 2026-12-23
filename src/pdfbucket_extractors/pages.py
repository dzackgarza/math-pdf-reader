"""Page ranges, PDF chunks and page-anchored output for providers that report PDF pages."""

from __future__ import annotations

import shutil
from pathlib import Path
from urllib.parse import quote

import pikepdf
from pydantic import BaseModel, TypeAdapter


class PageLines(BaseModel):
    """The first and last line (1-based) of one PDF page in `extraction.md`."""

    page: int
    first_line: int
    last_line: int


PageIndex = TypeAdapter(list[PageLines])


def page_count(pdf: Path) -> int:
    with pikepdf.open(pdf) as document:
        return len(document.pages)


def page_ranges(total_pages: int, pages_per_chunk: int) -> list[tuple[int, int]]:
    """Half-open, zero-based page ranges covering every page, each at most PAGES_PER_CHUNK long."""
    assert total_pages > 0, f"PDF page count must be positive: {total_pages}"
    assert pages_per_chunk > 0, f"chunk size must be positive: {pages_per_chunk}"
    return [(start, min(start + pages_per_chunk, total_pages)) for start in range(0, total_pages, pages_per_chunk)]


def pages_within_bytes(pdf_bytes: int, total_pages: int, max_pages: int, max_bytes: int) -> int:
    """Pages per chunk: at most MAX_PAGES, and at most MAX_BYTES when each page has the mean size."""
    return max(1, min(max_pages, int(max_bytes // (pdf_bytes / total_pages))))


def split_pdf(pdf: Path, ranges: list[tuple[int, int]], directory: Path) -> list[Path]:
    """Write one PDF per range into DIRECTORY, in range order; a range of the whole PDF gets its bytes unchanged."""
    chunks: list[Path] = []
    with pikepdf.open(pdf) as source:
        for start, stop in ranges:
            path = directory / f"pages-{start + 1:04d}-{stop:04d}.pdf"
            if (start, stop) == (0, len(source.pages)):
                shutil.copyfile(pdf, path)
            else:
                chunk = pikepdf.new()
                chunk.pages.extend(source.pages[start:stop])
                chunk.save(path)
            chunks.append(path)
    return chunks


def published_link(pdf: Path, artifact: str) -> str:
    """The URL of ARTIFACT, a path under `artifacts/`, from the published Markdown of PDF."""
    return quote(f"{pdf.stem}.extraction/{artifact}")


def write_pages(output: Path, pages: list[tuple[int, str]]) -> None:
    """Write each numbered page after its anchor to `extraction.md`, and its lines to `artifacts/pages.json`."""
    sections = ["\n\n".join(part for part in (f"<!-- page {number} -->", body) if part) for number, body in pages]
    index: list[PageLines] = []
    written = ""
    line = 1
    for position, ((number, _), section) in enumerate(zip(pages, sections, strict=True), start=1):
        text = section + ("\n" if position == len(pages) else "\n\n")
        last = line + text.count("\n") - 1
        index.append(PageLines(page=number, first_line=line, last_line=last))
        written += text
        line = last + 1
    (output / "artifacts" / "pages.json").write_bytes(PageIndex.dump_json(index))
    (output / "extraction.md").write_text(written, encoding="utf-8")
