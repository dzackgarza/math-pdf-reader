from __future__ import annotations

from typing import Annotated

from pydantic import AfterValidator, AnyUrl


def exact_url(text: str) -> str:
    AnyUrl(text)
    return text


type ExactUrl = Annotated[str, AfterValidator(exact_url)]
