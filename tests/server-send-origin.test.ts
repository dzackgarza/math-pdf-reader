import { expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { ApiErrorSchema, LibraryPayloadSchema } from "../src/contract/library";
import { capture, emptyBucket, errorKind, libraryItem, type SendBucket } from "./zotero-stub";

function requestAs(
  bucket: SendBucket,
  host: string,
  method: string,
  path: string,
): Promise<{ status: number; body: string }> {
  const origin = new URL(bucket.origin);
  return new Promise((resolve, reject) => {
    const sent = httpRequest(
      {
        host: origin.hostname,
        port: origin.port,
        method,
        path,
        headers: { Host: host, "Sec-Fetch-Site": "same-origin" },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    sent.on("error", reject);
    sent.end();
  });
}

test("a web page on another site cannot send an item or delete it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  const fromAnotherSite = {
    Origin: "https://pages.example.com",
    "Sec-Fetch-Site": "cross-site",
  };

  const send = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
    headers: fromAnotherSite,
  });
  const removal = await bucket.request("/api/items/lattices", {
    method: "DELETE",
    headers: fromAnotherSite,
  });

  expect(await errorKind(send)).toBe("cross_origin_request");
  expect(await errorKind(removal)).toBe("cross_origin_request");
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

test("a page on another host name bound to the bucket's address can neither read nor change it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  const port = new URL(bucket.origin).port;
  const rebound = `rebound.example:${port}`;

  const read = await requestAs(bucket, rebound, "GET", "/api/library");
  const pdf = await requestAs(bucket, rebound, "GET", "/pdf/lattices.pdf");
  const removal = await requestAs(
    bucket,
    rebound,
    "DELETE",
    "/api/items/lattices",
  );
  const own = await requestAs(
    bucket,
    `127.0.0.1:${port}`,
    "GET",
    "/api/library",
  );

  expect(ApiErrorSchema.parse(JSON.parse(read.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(ApiErrorSchema.parse(JSON.parse(pdf.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(ApiErrorSchema.parse(JSON.parse(removal.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(
    LibraryPayloadSchema.parse(JSON.parse(own.body)).items.map(
      (entry) => entry.id,
    ),
  ).toContain("lattices");
});

test("a JSON route refuses a body a form on another site can send", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/notes", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ note: "planted" }),
  });

  expect(await errorKind(response)).toBe("unsupported_media_type");
  expect((await libraryItem(bucket, "lattices"))?.notes).toEqual([]);
});
