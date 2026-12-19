/* eslint-disable @typescript-eslint/unbound-method -- patches prototype methods and calls the originals with .call(this) */
import {
  CustomMessageComponent,
  type ExtensionAPI,
  ToolExecutionComponent,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Box, type Component, Container, Text } from "@earendil-works/pi-tui";

import { COMPACT_ROW, type CompactRowMarker } from "./shared/compact-row.ts";
import { isRecord, isString } from "./shared/guards.ts";
import { toolCall } from "./shared/tool-call.ts";

const COMPACT_CALL_LINES = 3;
const STATE_KEY = "outputCompaction";

type CallRenderer = NonNullable<ToolRenderers["renderCall"]>;
type ResultRenderer = NonNullable<ToolRenderers["renderResult"]>;
type Theme = Parameters<CallRenderer>[1];
type RenderContext = Parameters<CallRenderer>[2];

type RowState = {
  call?: Component;
  result?: Component;
  hasResult?: boolean;
  compact?: boolean;
};

type StateHolder = Record<string, RowState | undefined>;
// `context.state` is the renderer state object Pi passes untyped; this extension owns STATE_KEY in it.
const isStateHolder = (state: unknown): state is StateHolder => isRecord(state);

const rowState = ({ state }: RenderContext): RowState => (isStateHolder(state) ? (state[STATE_KEY] ??= {}) : {});

const lines = (render: (width: number) => string[]): Component => ({
  render,
  invalidate() {},
});

const blank = lines(() => [""]);

const displayPath = (path: unknown, cwd: string) => {
  if (!isString(path)) return "";
  const home = process.env.HOME;
  if (path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

// Edit and write draw padded boxes with diffs and file content in the call slot, so their compact row
// is a one-line summary instead of a truncated copy of the built-in rendering.
const SUMMARIZED_TOOLS = new Set(["edit", "write"]);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const summary = (toolName: string, context: RenderContext, theme: Theme) => {
  const args: { file_path?: unknown; path?: unknown; edits?: unknown; oldText?: unknown; content?: unknown } =
    context.args ?? {};
  const edits = Array.isArray(args.edits) ? args.edits.length : args.oldText === undefined ? 0 : 1;
  const lines = isString(args.content) ? args.content.split("\n").length : 0;
  return toolCall(theme, toolName, {
    primary: displayPath(args.file_path ?? args.path, context.cwd),
    details: [toolName === "edit" ? edits > 0 && plural(edits, "edit") : lines > 0 && plural(lines, "line")],
  });
};

const background = (context: RenderContext, theme: Theme) => {
  const color = context.isPartial ? "toolPendingBg" : context.isError ? "toolErrorBg" : "toolSuccessBg";
  return (text: string) => theme.bg(color, text);
};

const shell = (context: RenderContext, theme: Theme, children: Component[]): Component => {
  const box = new Box(context.outputPad, 0, background(context, theme));
  children.forEach((child) => box.addChild(child));
  return box;
};

const isCompact = (context: RenderContext) => !context.expanded && !context.isPartial && !context.isError;

const textOutput = (result: Parameters<ResultRenderer>[0]) =>
  result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

// Pi puts a blank line above every tool row and custom message, and no public API removes it. These
// patches drop it between adjacent compact rows. They read the private `rendererState`, which is the
// `context.state` object passed to the renderers above.
type RowInternals = {
  rendererState?: Record<string, RowState | undefined>;
  joinsPrevious?: boolean;
};

const internals = (row: unknown) => row as RowInternals;

const isRow = (component: Component) =>
  component instanceof ToolExecutionComponent || component instanceof CustomMessageComponent;

const isCompactRow = (component: Component | undefined) =>
  (component instanceof ToolExecutionComponent && internals(component).rendererState?.[STATE_KEY]?.compact === true) ||
  (component instanceof CustomMessageComponent &&
    component.children.some((child) => (child as CompactRowMarker)[COMPACT_ROW]?.() === true));

function patchRowSpacing(): () => void {
  const container = Container.prototype;
  const originalRender = container.render;
  const unpatchRows = [ToolExecutionComponent.prototype, CustomMessageComponent.prototype].map(patchRow);

  container.render = function (this: Container, width: number) {
    this.children.forEach((child, index) => {
      if (!isRow(child)) return;
      internals(child).joinsPrevious =
        isCompactRow(child) &&
        isCompactRow(this.children.slice(0, index).findLast((previous) => previous.render(width).length > 0));
    });
    return originalRender.call(this, width);
  };

  return () => {
    container.render = originalRender;
    unpatchRows.forEach((unpatch) => unpatch());
  };
}

function patchRow(row: Container): () => void {
  const own = { render: Object.hasOwn(row, "render"), handleMouse: Object.hasOwn(row, "handleMouse") };
  const original = { render: row.render, handleMouse: row.handleMouse };

  row.render = function (this: Container, width: number) {
    const rendered = original.render.call(this, width);
    return internals(this).joinsPrevious && rendered[0] === "" ? rendered.slice(1) : rendered;
  };
  row.handleMouse = function (this: Container, event) {
    const shifted = internals(this).joinsPrevious ? { ...event, y: event.y + 1, height: event.height + 1 } : event;
    return original.handleMouse.call(this, shifted);
  };

  return () => {
    if (own.render) row.render = original.render;
    else delete (row as Partial<Container>).render;
    if (own.handleMouse) row.handleMouse = original.handleMouse;
    else delete (row as Partial<Container>).handleMouse;
  };
}

export default function (pi: ExtensionAPI) {
  const unpatchRowSpacing = patchRowSpacing();
  pi.on("session_shutdown", unpatchRowSpacing);

  pi.registerToolRenderer((toolName, next) => {
    const base = next();
    if (!base) return undefined;

    const renderCall: CallRenderer = (args, theme, context) => {
      const state = rowState(context);
      state.compact = isCompact(context);
      if (state.compact && SUMMARIZED_TOOLS.has(toolName)) {
        return shell(context, theme, [summary(toolName, context, theme)]);
      }
      state.call = base.renderCall
        ? base.renderCall(args, theme, { ...context, lastComponent: state.call })
        : new Text(theme.fg("toolTitle", theme.bold(toolName)), 0, 0);
      const call = state.call;

      if (state.compact) {
        return shell(context, theme, [lines((width) => call.render(width).slice(0, COMPACT_CALL_LINES))]);
      }
      return shell(context, theme, [blank, call, lines(() => (state.hasResult ? [] : [""]))]);
    };

    const renderResult: ResultRenderer = (result, options, theme, context) => {
      const state = rowState(context);
      state.hasResult = true;
      if (isCompact(context)) return new Container();

      state.result = base.renderResult
        ? base.renderResult(result, options, theme, { ...context, lastComponent: state.result })
        : new Text(theme.fg("toolOutput", textOutput(result)), 0, 0);
      return shell(context, theme, [state.result, blank]);
    };

    return { renderShell: "self", renderCall, renderResult };
  });

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setToolsExpanded(false);
    ctx.ui.setHiddenThinkingLabel("");
  });
}
