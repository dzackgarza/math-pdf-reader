"""MinerU Flash for a caller that needs the Markdown of a short PDF: no token, at most 20 pages and 10 MB."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Literal

import httpx
from mineru import MinerU, MinerUError

from pdfbucket_extractors.chunks import ExtractionError, http_failure, with_retries


def classify(error: Exception) -> ExtractionError | None:
    match error:
        case httpx.HTTPStatusError():
            return http_failure(error.response)
        case httpx.TransportError():
            return ExtractionError(str(error), "transient")
        case MinerUError():
            return ExtractionError(f"MinerU Flash {error}", "rate_limit" if error.code == "RATE_LIMITED" else "fatal")
        case _:
            return None


def markdown(client: MinerU, pdf: Path, *, language: str, reading: Literal["automatic", "ocr"], seconds: int, waiting: Callable[[ExtractionError, float], None]) -> str:
    """The Markdown of PDF as MinerU Flash returns it; each attempt can run for SECONDS."""

    def attempt() -> str:
        result = client.flash_extract(str(pdf), language=language, is_ocr=reading == "ocr", timeout=seconds)
        if result.markdown is None:
            raise ExtractionError(f"MinerU Flash ended {result.state}: {result.error}")
        return result.markdown

    return with_retries(attempt, classify, waiting)
