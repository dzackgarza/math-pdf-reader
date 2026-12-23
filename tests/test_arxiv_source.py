import gzip
import io
import shutil
import subprocess
import sys
import tarfile
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from pdfbucket.models import Provenance
from pdfbucket.provenance import embed_provenance

FIXTURES = Path(__file__).resolve().parent / "fixtures"
PLUGIN = Path(sys.executable).with_name("pdfbucket-arxiv-source")

MAIN = r"""\documentclass{article}
% a comment that is noise
\newcommand{\Z}{\mathbb{Z}}
\begin{document}
\input{intro}
\include{results}
\end{document}
"""
INTRO = "\\section{Intro}\nA lattice is a free $\\Z$-module. % private remark\n"
RESULTS = "\\section{Results}\nThe rank is $n$ \\cite{conway}.\n"
ArxivReply = bytes | tuple[int, bytes]


def tar_of(files: dict[str, str]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, text in files.items():
            data = text.encode()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def arxiv_serving(packages: dict[str, ArxivReply]) -> Iterator[str]:
    """A stand-in for arxiv.org's /e-print/<id>: the package bytes by id, 404 otherwise."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            package = packages.get(self.path.removeprefix("/e-print/"))
            status, body = package if isinstance(package, tuple) else (404 if package is None else 200, package or b"")
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt: str, *args: str | int) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()


@pytest.fixture
def arxiv() -> Iterator[tuple[str, dict[str, ArxivReply]]]:
    packages: dict[str, ArxivReply] = {}
    yield from ((origin, packages) for origin in arxiv_serving(packages))


def stored(directory: Path, pdf_url: str) -> Path:
    pdf = directory / "paper.pdf"
    embed_provenance(
        FIXTURES / "lecture-notes.pdf",
        pdf,
        Provenance(pdf_url=pdf_url, captured_at="2026-01-01T00:00:00+00:00", original_sha256="0" * 64, title_hint="Paper"),
    )
    return pdf


def extract(pdf: Path, output: Path, origin: str) -> subprocess.CompletedProcess[str]:
    output.mkdir()
    return subprocess.run([PLUGIN, pdf, output, origin], capture_output=True, text=True, check=False)


def test_a_single_gzipped_tex_file_is_a_paper(arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path) -> None:
    origin, packages = arxiv
    packages["math/0002066v1"] = gzip.compress(b"\\documentclass{article}\\begin{document}Hello $x$.\\end{document}")
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/math/0002066v1"), output, origin)

    assert done.returncode == 0, done.stderr
    assert "Hello $x$." in (output / "artifacts/source/main.tex").read_text()


def test_source_not_public_is_absent_but_other_http_403_is_a_download_error(
    arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path
) -> None:
    origin, packages = arxiv
    packages["math/0007048v1"] = (
        403,
        b"<html><title>Not public math/0007048v1</title><h1>Source Not Public for math/0007048v1</h1>"
        b"<p>Sorry, the source for math/0007048v1 is not publicly available. This was the author's choice.</p></html>",
    )
    packages["math/0007049v1"] = (403, b"rate limit exceeded")
    packages["math/0007050v1"] = gzip.compress(b"%!PS-Adobe-2.0\n%%Pages: 1\n/def {bind def} bind def\nshowpage\n")
    for identifier, expected_code, expected_message in [
        ("math/0007048v1", 2, "not publicly available"),
        ("math/0007050v1", 2, "only PostScript"),
        ("math/0007049v1", 1, "403"),
    ]:
        directory = tmp_path / identifier.replace("/", "-")
        directory.mkdir()
        output = directory / "out"
        done = extract(stored(directory, f"https://arxiv.org/pdf/{identifier}"), output, origin)
        assert done.returncode == expected_code, done.stderr
        assert expected_message in done.stderr
        assert list(output.iterdir()) == []


@pytest.mark.parametrize(
    ("pdf_url", "package", "message"),
    [
        ("https://example.org/paper.pdf", b"", "is not an arXiv URL"),
        ("https://notarxiv.org/pdf/2301.00001", b"", "is not an arXiv URL"),
        ("https://example.org/arxiv.org/pdf/2301.00001", b"", "is not an arXiv URL"),
        ("https://arxiv.org/pdf/2301.00001", b"%PDF-1.5 only a pdf", "only a PDF"),
        ("https://arxiv.org/pdf/2301.00002", tar_of({"paper.txt": "No TeX"}), "no TeX files"),
    ],
)
def test_a_paper_without_usable_latex_source_fails_loudly_and_writes_nothing(
    arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path, pdf_url: str, package: bytes, message: str
) -> None:
    origin, packages = arxiv
    packages[pdf_url.removeprefix("https://arxiv.org/pdf/")] = package
    output = tmp_path / "out"

    done = extract(stored(tmp_path, pdf_url), output, origin)

    assert done.returncode != 0
    assert message in done.stderr
    assert list(output.iterdir()) == []


@pytest.mark.parametrize(
    "package",
    [
        pytest.param(b"", id="empty reply"),
        pytest.param(gzip.compress(b""), id="empty file"),
        pytest.param(gzip.compress(bytes(range(256)) * 8), id="binary file"),
        pytest.param(gzip.compress(b"<!DOCTYPE html>\n<html><head><title>arXiv</title></head><body>Try again later. \\begin{x}</body></html>"), id="web page"),
        pytest.param(gzip.compress(b"The source file could not be produced.\n"), id="plain message"),
        pytest.param(gzip.compress(gzip.decompress(tar_of({"main.tex": MAIN * 20}))[:1024]), id="cut archive"),
    ],
)
def test_a_malformed_source_is_a_failure_and_not_a_confirmed_absence(
    arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path, package: bytes
) -> None:
    origin, packages = arxiv
    packages["2301.00005"] = package
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/2301.00005"), output, origin)

    assert done.returncode == 1, done.stderr
    assert "arXiv sent a damaged source package" in done.stderr
    assert "Traceback" not in done.stderr
    assert list(output.iterdir()) == []


@pytest.mark.parametrize(
    "source",
    [
        pytest.param(b"%&latex\n\\documentstyle[12pt]{article}\n\\begin{document}\nA lattice.\n\\end{document}\n", id="LaTeX 2.09"),
        pytest.param(b"\\magnification=1200\n\\centerline{\\bf Lattices}\nA lattice is free.\n\\bye\n", id="plain TeX"),
        pytest.param(b"% notes\r\\input amstex\r\\documentstyle{amsppt}\rText.\r\\enddocument\r", id="AMS-TeX with old Mac line ends"),
        pytest.param(b"\\documentclass{article}\n\\begin{document}\nWrite <html> first.\n\\end{document}\n", id="a paper about HTML"),
    ],
)
def test_a_single_tex_file_of_any_dialect_is_kept_byte_for_byte(
    arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path, source: bytes
) -> None:
    origin, packages = arxiv
    packages["math/9901001v1"] = gzip.compress(source)
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/math/9901001v1"), output, origin)

    assert done.returncode == 0, done.stderr
    assert (output / "artifacts/source/main.tex").read_bytes() == source


def test_download_preserves_authored_latex_without_conversion(arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    origin, packages = arxiv
    archive = tar_of({"main.tex": MAIN, "intro.tex": INTRO, "results.tex": RESULTS})
    packages["2301.01234v2"] = archive
    pdf = stored(tmp_path, "https://arxiv.org/pdf/2301.01234v2")
    output = tmp_path / "out"
    for utility in ("realpath", "dirname"):
        executable = shutil.which(utility)
        assert executable is not None
        (tmp_path / utility).symlink_to(executable)
    monkeypatch.setenv("PATH", str(tmp_path))

    done = extract(pdf, output, origin)

    assert done.returncode == 0, done.stderr
    assert (output / "artifacts/source.eprint").read_bytes() == archive
    assert (output / "artifacts/source/main.tex").read_bytes() == MAIN.encode()
    assert (output / "artifacts/source/intro.tex").read_bytes() == INTRO.encode()
    assert not (output / "extraction.md").exists()


def test_download_preserves_unresolved_input(arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path) -> None:
    origin, packages = arxiv
    packages["2301.01234v2"] = tar_of({"main.tex": MAIN, "intro.tex": INTRO, "results.tex": RESULTS + r"\input{missing-proof}"})
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/2301.01234v2"), output, origin)

    assert done.returncode == 0, done.stderr
    assert (output / "artifacts/source/results.tex").read_text() == RESULTS + r"\input{missing-proof}"


def test_a_source_in_an_eight_bit_encoding_is_read_in_that_encoding(arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path) -> None:
    origin, packages = arxiv
    source = b"\\documentclass{article}\\begin{document}Pages 1\x962 of a Windows-1252 paper.\\end{document}"
    packages["2301.00003"] = gzip.compress(source)
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/2301.00003"), output, origin)

    assert done.returncode == 0, done.stderr
    assert (output / "artifacts/source/main.tex").read_bytes() == source


def test_an_input_of_a_file_the_package_does_not_ship_is_left_to_tex(arxiv: tuple[str, dict[str, ArxivReply]], tmp_path: Path) -> None:
    origin, packages = arxiv
    source = "\\documentclass{article}\n\\input{xy}\n\\xyoption{all}\n\\begin{document}\n\\input{intro}\nA diagram follows.\n\\end{document}\n"
    packages["2301.00004"] = tar_of({"main.tex": source, "intro.tex": INTRO})
    output = tmp_path / "out"

    done = extract(stored(tmp_path, "https://arxiv.org/pdf/2301.00004"), output, origin)

    assert done.returncode == 0, done.stderr
    assert (output / "artifacts/source/main.tex").read_text() == source
    assert (output / "artifacts/source/intro.tex").read_text() == INTRO
