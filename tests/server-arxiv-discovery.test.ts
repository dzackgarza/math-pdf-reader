import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ApiErrorSchema,
  ArxivPromotionResponseSchema,
  ArxivSearchResponseSchema,
} from "../src/contract/library";
import { arxivPublisher, bucket, lectureNotes, problemSet, recordMetadata } from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("arXiv promotion rejects a candidate whose PDF is not hosted by arXiv", async () => {
  const { request, capture } = await bucket(null);
  await capture(lectureNotes, "ordinary", at("/notes/ordinary.pdf"));

  const response = await request("POST", "/api/items/ordinary/arxiv/promote", {
    id: "1234.5678",
    version: "1",
    title: "A paper",
    authors: ["An Author"],
    abstract: null,
    year: 2024,
    score: 1,
    absUrl: "https://arxiv.org/abs/1234.5678",
    pdfUrl: at("/notes/ordinary.pdf"),
    reasons: ["title 100%"],
  });

  expect(response.status).toBe(400);
  expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe("invalid_request");
});

test("promotion refuses an arXiv entry that discovery does not offer for the paper", async () => {
  served.set("/pdf/1234.5678", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture, library } = await bucket(null, localArxiv);
  await capture(lectureNotes, "unrelated", at("/notes/unrelated.pdf"));
  await recordMetadata(root, "unrelated", "resolver", {
    title: "Entirely unrelated",
    authors: ["Other Author"],
    year: 2024,
  });
  publisher.searchedEntries = [
    {
      id: "http://arxiv.org/abs/1234.5678v1",
      title: "Promotion Notes",
      authors: ["An Author"],
    },
  ];
  try {
    const response = await request("POST", "/api/items/unrelated/arxiv/promote", {
      id: "1234.5678",
      version: "1",
      title: "Entirely unrelated",
      authors: ["Other Author"],
      abstract: null,
      year: 2024,
      score: 1,
      absUrl: at("/abs/1234.5678"),
      pdfUrl: "https://arxiv.org/pdf/1234.5678v1",
      reasons: ["title 100%"],
    });
    expect(response.status).toBe(400);
  } finally {
    publisher.searchedEntries = undefined;
  }
  expect((await library()).items).toHaveLength(1);
});

test("discovery refuses a placeholder title and tells the user to set the title", async () => {
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture } = await bucket(null, localArxiv);
  await capture(lectureNotes, "placeholder", at("/notes/placeholder.pdf"));
  const before = publisher.apiRequests.length;
  for (const [title, source] of [
    ["View PDF", "capture-hint"],
    ["None", "pdf-metadata"],
    ["placeholder.pdf", "pdf-metadata"],
    ["placeholder", "capture-hint"],
    ["Lecture 3", "filename"],
  ] as const) {
    await recordMetadata(root, "placeholder", source, {
      title,
      authors: [],
      year: 2024,
    });
    const response = await request("POST", "/api/items/placeholder/arxiv");
    expect([title, response.status]).toEqual([title, 422]);
    const { error } = ApiErrorSchema.parse(await response.json());
    expect(error.kind).toBe("placeholder_title");
    expect(error.message).toContain(`"${title}"`);
    expect(error.message).toContain("Set the title");
  }
  expect(publisher.apiRequests.length).toBe(before);
});

test("discovery lists every ranked arXiv candidate, and the user can promote a low-scoring one", async () => {
  served.set("/notes/arbiter.pdf", lectureNotes);
  served.set("/pdf/2611.70006v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture, item } = await bucket(null, localArxiv);
  await capture(lectureNotes, "arbiter", at("/notes/arbiter.pdf"));
  await recordMetadata(root, "arbiter", "pdf-metadata", {
    title: "Lattices in hyperbolic space",
    authors: ["Someone Else"],
    year: 2024,
  });
  publisher.searchedEntries = [
    {
      id: "http://arxiv.org/abs/2611.70001v2",
      title: "Lattices in Hyperbolic Space",
      authors: ["An Author"],
    },
    ...[2, 3, 4, 5, 6].map((suffix) => ({
      id: `http://arxiv.org/abs/2611.7000${suffix}v1`,
      title: "Reflective lattices in hyperbolic space and their roots",
      authors: ["Other Person"],
    })),
  ];
  try {
    const search = ArxivSearchResponseSchema.parse(
      await (await request("POST", "/api/items/arbiter/arxiv")).json(),
    );
    expect(search.matches.map((match) => match.id)).toEqual([
      "2611.70001",
      "2611.70002",
      "2611.70003",
      "2611.70004",
      "2611.70005",
      "2611.70006",
    ]);
    expect(search.matches[0].score).toBeGreaterThan(search.matches[1].score);
    expect(search.matches[0].score).toBeLessThan(0.8);
    for (const match of search.matches) {
      expect(match.reasons.length).toBeGreaterThan(0);
    }

    const promoted = await request(
      "POST",
      "/api/items/arbiter/arxiv/promote",
      search.matches[5],
    );
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const result = ArxivPromotionResponseSchema.parse(await promoted.json());
    expect((await item(result.key)).provenance.pdf_url).toBe(
      "https://arxiv.org/pdf/2611.70006v1",
    );
  } finally {
    publisher.searchedEntries = undefined;
  }
});
