import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installExportHtmlHook } from "./compat.ts";
import { resolveExportInput, splitCommandArgs } from "./resolve.ts";
import { enhanceExportHtmlFile } from "./transform.ts";

const EXPORT_TIMEOUT_MS = 30_000;

export default function exportStylingExtension(pi: ExtensionAPI): void {
  let uninstallHook: (() => void) | undefined;

  const stopHook = () => {
    uninstallHook?.();
    uninstallHook = undefined;
  };

  pi.on("session_start", () => {
    stopHook();
    uninstallHook = installExportHtmlHook();
  });

  pi.on("session_shutdown", stopHook);

  pi.registerCommand("export-session", {
    description: "Export a past session (by ID or .jsonl path) or restyle an exported .html file",
    handler: async (args, ctx) => {
      const [target, outputArg] = splitCommandArgs(args);
      if (!target) {
        ctx.ui.notify("Usage: /export-session <session-id|path.jsonl|path.html> [output.html]", "warning");
        return;
      }

      try {
        const plan = await resolveExportInput(target, outputArg, ctx.cwd);
        if (plan.kind === "html") {
          await enhanceExportHtmlFile(plan.path, plan.outputPath);
          ctx.ui.notify(`Styled HTML export written to: ${plan.outputPath}`, "info");
          return;
        }

        const result = await pi.exec("pi", ["--export", plan.path, plan.outputPath], {
          timeout: EXPORT_TIMEOUT_MS,
        });
        if (result.code !== 0) {
          ctx.ui.notify(`Export failed: ${result.stderr.trim() || result.stdout.trim()}`, "error");
          return;
        }

        await enhanceExportHtmlFile(plan.outputPath);
        ctx.ui.notify(`Exported styled session to: ${plan.outputPath}`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(message, "error");
      }
    },
  });
}
