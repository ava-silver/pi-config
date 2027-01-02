import { Worker } from "node:worker_threads";

/** Options that need the UI thread: model calls, video, and browser-cookie auth. */
const MAIN_THREAD_OPTIONS = ["prompt", "timestamp", "frames", "model", "answerModel", "authFetchProfile"] as const;
/** Options that hold functions or live objects and cannot cross to a worker. */
const NON_CLONEABLE_OPTIONS = ["modelRegistry", "browserCookieConsent", "lookup"] as const;

type FetchOptions = Record<string, unknown>;

const omit = (options: FetchOptions, keys: readonly string[]): FetchOptions =>
  Object.fromEntries(Object.entries(options).filter(([key]) => !keys.includes(key)));

/** Returns worker options for plain page fetches, or undefined when the fetch must run on the main thread. */
export function workerOptions(options: FetchOptions = {}): FetchOptions | undefined {
  const needsMainThread =
    MAIN_THREAD_OPTIONS.some((key) => options[key] !== undefined) ||
    (options["mode"] !== undefined && options["mode"] !== "readable" && options["mode"] !== "raw");
  return needsMainThread ? undefined : omit(options, NON_CLONEABLE_OPTIONS);
}

/** Fetches and parses pages in a worker thread so HTML parsing never blocks the UI thread. */
export function fetchAllContentInWorker<T>(urls: string[], signal?: AbortSignal, options?: FetchOptions): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./fetch-worker.ts", import.meta.url));
    const onAbort = () => worker.postMessage({ type: "abort" });
    const finish = (settle: () => void) => {
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      settle();
    };
    worker.on("message", (message: { type: "result"; results: T[] } | { type: "error"; message: string }) =>
      finish(() => (message.type === "result" ? resolve(message.results) : reject(new Error(message.message)))),
    );
    worker.on("error", (error) => finish(() => reject(error instanceof Error ? error : new Error(String(error)))));
    worker.on("exit", (code) => finish(() => reject(new Error(`fetch worker exited with code ${code}`))));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    worker.postMessage({ type: "fetch", urls, options });
  });
}

/** The hook pi-web-access calls for every page fetch; declining runs the fetch on the main thread. */
export const offloadFetchAll = async <T>(
  urls: string[],
  signal?: AbortSignal,
  options?: FetchOptions,
): Promise<T[] | undefined> => {
  const forWorker = workerOptions(options);
  return forWorker ? fetchAllContentInWorker<T>(urls, signal, forWorker) : undefined;
};
