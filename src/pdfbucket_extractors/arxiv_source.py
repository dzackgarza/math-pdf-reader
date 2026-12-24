"""Download arXiv source and preserve its authored files."""

from __future__ import annotations

import gzip
import io
import re
import sys
import tarfile
import zlib
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

import httpx
import pikepdf
from cyclopts import App

PDF_URL_KEY = "/PDFBucketPDFURL"
ARXIV_ID = re.compile(r"/(?:pdf|abs|e-print)/((?:(?:[a-z-]+(?:\.[A-Za-z]{2})?/\d{7})|(?:\d{4}\.\d{4,5}))(?:v\d+)?)/?", re.IGNORECASE)
TEX_COMMENT = re.compile(rb"%[^\r\n]*")
WEB_PAGE_OR_TEX = re.compile(
    rb"(?i:(?P<web_page><!doctype html|<html[>\s]))"
    rb"|\\(?:documentclass|documentstyle|font|magnification|input|def|special|baselineskip|begin|end|bye)(?![A-Za-z])"
)
REQUEST_TIMEOUT_SECONDS = 120

app = App(help="arXiv LaTeX source extraction plugin")


class ArxivSourceError(Exception):
    pass


class ArxivSourceUnavailable(ArxivSourceError):
    pass


def arxiv_id(pdf_url: str) -> str:
    url = urlsplit(pdf_url)
    host = url.hostname or ""
    found = ARXIV_ID.fullmatch(url.path)
    if url.scheme not in {"http", "https"} or not (host == "arxiv.org" or host.endswith(".arxiv.org")) or found is None:
        raise ArxivSourceError(f"{pdf_url} is not an arXiv URL, so there is no arXiv source to fetch")
    return found.group(1)


def unpack(package: bytes, into: Path) -> None:
    """Write the source package's files under INTO: a tar archive, or one gzipped TeX file."""
    if package.startswith(b"%PDF-"):
        raise ArxivSourceUnavailable("arXiv has only a PDF for this paper, no LaTeX source")
    try:
        with tarfile.open(fileobj=io.BytesIO(package), mode="r:*") as archive:
            archive.extractall(into, filter="data")
    except tarfile.ReadError:
        tex = gzip.decompress(package)
        if tex.startswith(b"%PDF-"):
            raise ArxivSourceUnavailable("arXiv has only a PDF for this paper, no LaTeX source")
        if tex.startswith(b"%!PS"):
            raise ArxivSourceUnavailable("arXiv has only PostScript for this paper, no LaTeX source")
        mark = WEB_PAGE_OR_TEX.search(TEX_COMMENT.sub(b"", tex))
        if b"\0" in tex or mark is None or mark["web_page"]:
            raise ArxivSourceError("it is neither a tar archive nor one TeX file")
        (into / "main.tex").write_bytes(tex)


@app.default
def extract(pdf: Path, output: Path, arxiv_base: str) -> None:
    """Fetch the arXiv source of PDF and keep its archive and original files."""
    with pikepdf.open(pdf) as document:
        identifier = arxiv_id(str(document.docinfo[PDF_URL_KEY]))
    try:
        response = httpx.get(f"{arxiv_base}/e-print/{identifier}", follow_redirects=True, timeout=REQUEST_TIMEOUT_SECONDS)
        if response.status_code == 404:
            raise ArxivSourceUnavailable("arXiv has no source archive for this paper")
        if response.status_code == 403 and f"Source Not Public for {identifier}" in response.text and f"source for {identifier} is not publicly available" in response.text:
            raise ArxivSourceUnavailable(f"arXiv source for {identifier} is not publicly available")
        response.raise_for_status()
        with TemporaryDirectory(dir=output) as scratch:
            artifacts = Path(scratch) / "artifacts"
            source = artifacts / "source"
            source.mkdir(parents=True)
            unpack(response.content, source)
            if not any(path.is_file() and path.suffix.lower() in {".tex", ".ltx"} for path in source.rglob("*")):
                raise ArxivSourceUnavailable("the source package contains no TeX files")
            (artifacts / "source.eprint").write_bytes(response.content)
            artifacts.rename(output / "artifacts")
    except ArxivSourceUnavailable as error:
        print(error, file=sys.stderr)
        raise SystemExit(2) from error
    except (ArxivSourceError, EOFError, gzip.BadGzipFile, zlib.error, tarfile.TarError) as error:
        print(f"arXiv sent a damaged source package: {error}", file=sys.stderr)
        raise SystemExit(1) from error
