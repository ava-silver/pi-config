import { AgentSession } from "@earendil-works/pi-coding-agent";
import { enhanceExportHtmlFile } from "./transform.ts";

export type ExportHtmlHookOptions = {
  transformFile?: (filePath: string) => Promise<string>;
};

const isFunction = (value: unknown): value is (...args: never[]) => void => typeof value === "function";

/**
 * Wraps `AgentSession.prototype.exportToHtml` so Pi's built-in `/export` and `/share`
 * commands automatically apply our HTML styling. Returns a cleanup function that restores
 * the original prototype method.
 */
export function installExportHtmlHook(options: ExportHtmlHookOptions = {}): () => void {
  const transformFile = options.transformFile ?? enhanceExportHtmlFile;
  // Declared as a property so the original is read unbound; the wrapper rebinds it with `.call(this, ...)`.
  const prototype: { exportToHtml: AgentSession["exportToHtml"] } = AgentSession.prototype;
  const original = prototype.exportToHtml;
  if (!isFunction(original)) {
    throw new Error("The installed Pi runtime does not expose AgentSession.prototype.exportToHtml.");
  }

  const wrapped: typeof original = async function (this: AgentSession, outputPath, exportOptions) {
    const filePath = await original.call(this, outputPath, exportOptions);
    await transformFile(filePath);
    return filePath;
  };

  prototype.exportToHtml = wrapped;

  return () => {
    if (prototype.exportToHtml === wrapped) {
      prototype.exportToHtml = original;
    }
  };
}
