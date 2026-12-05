import { Mutex } from "async-mutex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod";
import { IndexExportStateSchema } from "../contract/capture";
import {
  type ApiErrorKind,
  ApiErrorSchema,
  type LibraryPayload,
  LibraryPayloadSchema,
} from "../contract/library";
import { onBucketEvent } from "./bucketEvents";

export type LibraryState =
  | { status: "loading" }
  | { status: "ready"; payload: LibraryPayload; readFailure: string | null }
  | { status: "failed"; message: string };

export class BucketRequestError extends Error {
  constructor(
    readonly status: number,
    readonly kind: ApiErrorKind | null,
    message: string,
  ) {
    super(message);
  }
}

export class BucketUnreachableError extends Error {}

export async function requestError(response: Response): Promise<BucketRequestError> {
  const text = await response.text();
  const type = response.headers.get("Content-Type");
  if (type !== null && type.startsWith("application/json")) {
    const { error } = ApiErrorSchema.parse(JSON.parse(text));
    return new BucketRequestError(response.status, error.kind, error.message);
  }
  const detail = text.trim() === "" ? response.statusText : text.trim();
  return new BucketRequestError(response.status, null, `HTTP ${response.status}: ${detail}`);
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function request<T extends z.ZodType>(
  schema: T,
  method: Method,
  path: string,
  body?: object,
): Promise<z.infer<T>> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((reason: TypeError) => {
    throw new BucketUnreachableError(reason.message);
  });
  if (!response.ok) {
    throw await requestError(response);
  }
  return schema.parse(await response.json());
}

export type LibraryApi = {
  change: (method: Exclude<Method, "GET">, path: string, body?: object) => Promise<LibraryPayload>;
  call: <T extends z.ZodType>(
    schema: T,
    method: Exclude<Method, "GET">,
    path: string,
    body?: object,
  ) => Promise<z.infer<T>>;
  refresh: () => void;
};

export function useLibraryApi() {
  const [state, setState] = useState<LibraryState>({ status: "loading" });
  const queue = useRef(new Mutex());
  const readWaiting = useRef(false);

  const inQueue = useCallback(
    (send: () => Promise<LibraryPayload>) =>
      queue.current.runExclusive(async () => {
        const payload = await send();
        setState({ status: "ready", payload, readFailure: null });
        return payload;
      }),
    [],
  );

  const refresh = useCallback(() => {
    if (readWaiting.current) {
      return;
    }
    readWaiting.current = true;
    inQueue(() => {
      readWaiting.current = false;
      return request(LibraryPayloadSchema, "GET", "/api/library");
    }).then(
      () => undefined,
      (error: Error) => {
        console.error(`Read the library: ${error.message}`);
        setState((previous) =>
          previous.status === "ready"
            ? { ...previous, readFailure: error.message }
            : { status: "failed", message: error.message },
        );
      },
    );
  }, [inQueue]);

  const reload = useCallback(() => {
    setState({ status: "loading" });
    refresh();
  }, [refresh]);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    window.addEventListener("focus", refresh);
    const stopEvents = onBucketEvent("index-export", (event) => {
      if (IndexExportStateSchema.parse(JSON.parse(event.data)).status !== "pending") {
        refresh();
      }
    });
    return () => {
      window.removeEventListener("focus", refresh);
      stopEvents();
    };
  }, [refresh]);

  const change: LibraryApi["change"] = useCallback(
    (method, path, body) =>
      inQueue(() => request(LibraryPayloadSchema, method, path, body)).catch((error: Error) => {
        refresh();
        throw error;
      }),
    [inQueue, refresh],
  );

  const call: LibraryApi["call"] = useCallback(
    (schema, method, path, body) => request(schema, method, path, body).finally(refresh),
    [refresh],
  );

  const api: LibraryApi = useMemo(() => ({ change, call, refresh }), [change, call, refresh]);
  return { state, reload, api };
}
