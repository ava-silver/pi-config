import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { fetchAllContentInWorker, offloadFetchAll } from "./shared/fetch-in-worker.ts";
import { toolCall } from "./shared/tool-call.ts";

interface SearchResult {
  title: string;
  url: string;
}

interface QueryResultData {
  query: string;
  answer: string;
  results: SearchResult[];
  error: string | null;
  provider?: string;
}

interface FetchedContent {
  url: string;
  title: string;
  content: string;
  error: string | null;
}

interface WebAccessModules {
  register: (pi: ExtensionAPI) => void;
  search: (
    query: string,
    options: {
      numResults: number;
      domainFilter?: string[];
      signal?: AbortSignal;
      extensionContext: ExtensionContext;
    },
  ) => Promise<{ answer: string; results: SearchResult[]; provider: string }>;
  generateId: () => string;
  storeResult: (id: string, data: Record<string, unknown>) => void;
  storeFetchedContentResult: (id: string, data: Record<string, unknown>) => Record<string, unknown>;
}

// pi-web-access (patched, see patches/) calls this for every page fetch, so fetch_content parses off the UI thread too.
(globalThis as Record<symbol, unknown>)[Symbol.for("pi-web-access.fetchAllOffload")] = offloadFetchAll;

const importWebAccess = <T>(file: string): Promise<T> =>
  import(new URL(`./node_modules/pi-web-access/${file}`, import.meta.url).href) as Promise<T>;

let webAccessModules: Promise<WebAccessModules> | null = null;
function getWebAccess(): Promise<WebAccessModules> {
  if (!webAccessModules) {
    // Jiti mis-binds transitive Node built-in imports when these TypeScript modules load concurrently.
    webAccessModules = (async () => {
      const indexModule = await importWebAccess<{ default: WebAccessModules["register"] }>("index.ts");
      // gemini-search.ts is the multi-provider search router (named after Gemini, its original backend)
      const searchModule = await importWebAccess<Pick<WebAccessModules, "search">>("gemini-search.ts");
      const storageModule =
        await importWebAccess<Pick<WebAccessModules, "generateId" | "storeResult" | "storeFetchedContentResult">>(
          "storage.ts",
        );
      return {
        register: indexModule.default,
        search: searchModule.search,
        generateId: storageModule.generateId,
        storeResult: storageModule.storeResult,
        storeFetchedContentResult: storageModule.storeFetchedContentResult,
      };
    })();
  }
  return webAccessModules;
}

const SearchParams = Type.Object({
  queries: Type.Array(Type.String(), {
    minItems: 1,
    maxItems: 4,
    description: "Search queries. Use multiple queries for research.",
  }),
  domains: Type.Optional(
    Type.Array(Type.String(), {
      description: "Limit results to these domains.",
    }),
  ),
  raw: Type.Optional(
    Type.Boolean({
      description: "Return sources without the search answer.",
    }),
  ),
});

type SearchInput = Static<typeof SearchParams>;

function formatResults(queryData: QueryResultData[], raw: boolean, fetchId?: string): string {
  const sections = queryData.map(({ answer, query, results }) => {
    const answerSection = raw || !answer ? "" : `${answer}\n\n---\n\n`;
    const sources =
      results.length === 0
        ? "No sources returned."
        : results.map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}`).join("\n\n");
    return `## ${query}\n\n${answerSection}Sources:\n${sources}`;
  });
  if (fetchId) sections.push(`Full page content is available through get_search_content with responseId ${fetchId}.`);
  return sections.join("\n\n");
}

// Tools that pi-web-access registers. Pi picks a tool's renderer when it builds the row, so a restored
// session must see them registered before its history renders.
const WEB_ACCESS_TOOLS = new Set(["source_check", "fetch_content", "get_search_content"]);

export const hasWebAccessCalls = (entries: SessionEntry[]): boolean =>
  entries.some(
    (entry) =>
      entry.type === "message" && entry.message.role === "toolResult" && WEB_ACCESS_TOOLS.has(entry.message.toolName),
  );

export default function webSearch(pi: ExtensionAPI): void {
  // Load pi-web-access in the background; don't block startup on it.
  // Register its extra tools (source_check, fetch_content, etc.) just before the first agent turn.
  let webAccessRegistered = false;
  pi.on("session_start", (_event, ctx) => {
    if (webAccessRegistered) return;
    webAccessRegistered = true;
    const loading = getWebAccess().then((webAccess) => webAccess.register(pi));
    if (ctx.mode === "tui" && !hasWebAccessCalls(ctx.sessionManager.getBranch())) {
      // Loading the optional web-access package can take several seconds. Do
      // not make the interactive prompt wait for it; web_search still loads it
      // on first use. Restored sessions with web-access calls wait, so their rows render compactly.
      void loading.catch(() => {
        webAccessRegistered = false;
      });
      return;
    }
    return loading.catch(() => {
      webAccessRegistered = false;
    });
  });

  pi.registerTool({
    name: "web_search",
    label: "Web search",
    description: "Search the web and return cited results.",
    promptSnippet: "Search the web for current or external information.",
    parameters: SearchParams,
    renderCall(args, theme) {
      return toolCall(theme, "web_search", {
        details: [args.domains?.length && `site ${args.domains.join(", ")}`, args.raw && "raw"],
        body: args.queries?.map((query) => `"${query}"`).join("\n"),
      });
    },
    async execute(_toolCallId, params: SearchInput, signal, _onUpdate, ctx) {
      const webAccess = await getWebAccess();
      const queries = params.queries.map((query) => query.trim()).filter(Boolean);
      if (queries.length === 0) throw new Error("Provide at least one non-empty query.");
      const responses = await Promise.all(
        queries.map(async (query) => {
          try {
            const response = await webAccess.search(query, {
              numResults: 10,
              ...(params.domains ? { domainFilter: params.domains } : {}),
              ...(signal ? { signal } : {}),
              extensionContext: ctx,
            });
            return {
              query,
              answer: response.answer,
              results: response.results,
              error: null,
              provider: response.provider,
            };
          } catch (error) {
            if (signal?.aborted) throw error;
            return { query, answer: "", results: [], error: error instanceof Error ? error.message : String(error) };
          }
        }),
      );
      const searchId = webAccess.generateId();
      const searchData = { id: searchId, type: "search", timestamp: Date.now(), queries: responses };
      webAccess.storeResult(searchId, searchData);
      pi.appendEntry("web-search-results", searchData);

      const urls = responses.flatMap((response) => response.results.map((result) => result.url));
      const fetched =
        urls.length === 0 ? [] : await fetchAllContentInWorker<FetchedContent>([...new Set(urls)], signal);
      const fetchId = fetched.length === 0 ? undefined : webAccess.generateId();
      if (fetchId) {
        const fetchData = webAccess.storeFetchedContentResult(fetchId, {
          id: fetchId,
          type: "fetch",
          timestamp: Date.now(),
          urls: fetched,
        });
        pi.appendEntry("web-search-results", fetchData);
      }

      return {
        content: [{ type: "text", text: formatResults(responses, params.raw ?? false, fetchId) }],
        details: { responseId: searchId, ...(fetchId ? { fetchId } : {}) },
      };
    },
  });
}
