import { AgentSession } from "@earendil-works/pi-coding-agent";
import { enhanceExportHtmlFile } from "./transform.ts";

export type ExportHtmlHookOptions = {
  transformFile?: (filePath: string) => Promise<string>;
};

/**
 * Wraps `AgentSession.prototype.exportToHtml` so Pi's built-in `/export` and `/share`
 * commands automatically apply our HTML styling. Returns a cleanup function that restores
 * the original prototype method.
 */
export function installExportHtmlHook(options: ExportHtmlHookOptions = {}): () => void {
  const transformFile = options.transformFile ?? enhanceExportHtmlFile;
  const prototype = AgentSession.prototype;
  // oxlint-disable-next-line typescript/unbound-method -- bound via .call(this, ...) inside the wrapper
  const original = prototype.exportToHtml;
  if (typeof original !== "function") {
    throw new Error("The installed Pi runtime does not expose AgentSession.prototype.exportToHtml.");
  }

  const wrapped: typeof original = async function (this: AgentSession, outputPath, exportOptions) {
    const filePath = await original.call(this, outputPath, exportOptions);
    await transformFile(filePath);
    return filePath;
  };

  prototype.exportToHtml = wrapped;

  return () => {
    // oxlint-disable-next-line typescript/unbound-method -- identity check against our own wrapper
    if (prototype.exportToHtml === wrapped) {
      prototype.exportToHtml = original;
    }
  };
}
