// Worker entry: runs pi-web-access page fetching and HTML parsing off the main thread.
import { parentPort } from "node:worker_threads";

type FetchOptions = Record<string, unknown>;

type Request = { type: "fetch"; urls: string[]; options?: FetchOptions } | { type: "abort" };

type FetchAll = (urls: string[], signal: AbortSignal, options?: FetchOptions) => Promise<unknown[]>;

const port = parentPort;
if (!port) throw new Error("fetch-worker must run as a worker thread");

// Resolved at runtime so the package's own sources stay out of this project's type check.
const EXTRACT_MODULE = "../node_modules/pi-web-access/extract.ts";

const controller = new AbortController();

port.on("message", (message: Request) => {
  if (message.type === "abort") return controller.abort();
  (import(EXTRACT_MODULE) as Promise<{ fetchAllContent: FetchAll }>)
    .then(({ fetchAllContent }) => fetchAllContent(message.urls, controller.signal, message.options))
    .then((results) => port.postMessage({ type: "result", results }))
    .catch((error: unknown) =>
      port.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) }),
    );
});
