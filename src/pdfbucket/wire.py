"""The JSON documents that pdfbucket prints, generated from src/contract."""

from typing import Annotated, Literal

from pdfbucket.scalars import ExactUrl
from pydantic import BaseModel, ConfigDict, Field, StrictInt

type Year = Annotated[StrictInt, Field(ge=-9007199254740991, le=9007199254740991)]


type Sha256 = Annotated[str, Field(pattern='^[0-9a-f]{64}$')]


type NonEmpty = Annotated[str, Field(min_length=1)]


type TitleSource = Annotated[
    Literal['manual', 'resolver', 'guess', 'pdf-metadata', 'capture-hint', 'filename'],
    Field(
        description="Where an item's title came from: a manual edit, Zotero's resolution of its URL (Retrieve metadata), an inference, the PDF, the capture hint, or the file name."
    ),
]


class Unreadable(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    status: Literal['unreadable']
    message: NonEmpty


class StoreFailure(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    kind: Literal['unreadable_pdf', 'missing_provenance', 'invalid_metadata']
    message: NonEmpty


type GuessMetadataProvider = Literal['gemini', 'ollama']


class MetadataGuess(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    title: NonEmpty
    authors: Annotated[list[NonEmpty], Field(min_length=1)]
    year: Annotated[StrictInt, Field(ge=-9007199254740991, le=9007199254740991)]


class Provenance(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
        arbitrary_types_allowed=True,
    )
    pdf_url: ExactUrl
    captured_at: Annotated[
        str,
        Field(
            pattern='^(?:(?:[0-9][0-9][2468][048]|[0-9][0-9][13579][26]|[0-9][0-9]0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|(?:02)-(?:0[1-9]|1[0-9]|2[0-8])))T(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?(?:Z|([+-](?:[01][0-9]|2[0-3]):[0-5][0-9])))$'
        ),
    ]
    original_sha256: Sha256
    title_hint: NonEmpty


class ItemTitle(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    text: NonEmpty
    source: TitleSource


class SourceLineage(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
        arbitrary_types_allowed=True,
    )
    original_key: Annotated[NonEmpty, Field(alias='originalKey')]
    original_provenance: Annotated[Provenance, Field(alias='originalProvenance')]
    preferred_key: Annotated[NonEmpty, Field(alias='preferredKey')]
    discovered_source_url: Annotated[
        ExactUrl,
        Field(alias='discoveredSourceUrl', pattern='^[Hh][Tt][Tt][Pp][Ss]?:\\/\\/'),
    ]
    promoted_at: Annotated[
        str,
        Field(
            alias='promotedAt',
            pattern='^(?:(?:[0-9][0-9][2468][048]|[0-9][0-9][13579][26]|[0-9][0-9]0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|(?:02)-(?:0[1-9]|1[0-9]|2[0-8])))T(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?(?:Z|([+-](?:[01][0-9]|2[0-3]):[0-5][0-9])))$',
        ),
    ]


class GuessMetadataResult(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    provider: GuessMetadataProvider
    model: NonEmpty
    metadata: MetadataGuess


class PdfRecord(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    provenance: Provenance
    title: ItemTitle
    authors: list[NonEmpty]
    year: Year | None
    abstract: NonEmpty | None
    source_lineage: SourceLineage | None
    pages: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]


class Read(BaseModel):
    model_config = ConfigDict(
        extra='forbid',
        populate_by_name=True,
        frozen=True,
    )
    status: Literal['read']
    record: PdfRecord


type ReadOutcome = Annotated[Read | Unreadable, Field(discriminator='status')]


type ReadOutcomeList = list[ReadOutcome]


type WireDocument = ReadOutcomeList | StoreFailure | GuessMetadataResult
