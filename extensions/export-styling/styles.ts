export const PRETTY_EXPORT_CSS = `
    /* ============================================================
       Pi Pretty Export -- Catppuccin Frappe (dark) & Latte (light)
       ============================================================ */

    :root,
    :root[data-theme="dark"] {
      color-scheme: dark;
      --pe-page-bg: #232634;
      --pe-surface: #292c3c;
      --pe-surface-alt: #303446;
      --pe-surface-hover: #383c52;
      --pe-sidebar-bg: #1e2030;
      --pe-border: rgba(181, 191, 226, 0.13);
      --pe-border-strong: rgba(181, 191, 226, 0.24);
      --pe-text: #d5ddf7;
      --pe-text-strong: #eaefff;
      --pe-muted: #9aa3c4;
      --pe-dim: #737c9e;
      --pe-accent: #ca9ee6;
      --pe-accent-soft: rgba(202, 158, 230, 0.14);
      --pe-link: #8caaee;
      --pe-code-fg: #81c8be;
      --pe-code-bg: rgba(129, 200, 190, 0.1);
      --pe-pre-bg: #1e2030;
      --pe-heading: #ef9f76;
      --pe-success: #a6d189;
      --pe-success-soft: rgba(166, 209, 137, 0.13);
      --pe-error: #e78284;
      --pe-error-soft: rgba(231, 130, 132, 0.13);
      --pe-warning: #e5c890;
      --pe-warning-soft: rgba(229, 200, 144, 0.14);
      --pe-info: #85c1dc;
      --pe-info-soft: rgba(133, 193, 220, 0.14);
      --pe-user-bg: #2e3247;
      --pe-user-border: rgba(202, 158, 230, 0.35);
      --pe-tool-bg: #282b3b;
      --pe-tool-hover: #31354a;
      --pe-tool-error-bg: rgba(231, 130, 132, 0.1);
      --pe-diff-add-bg: rgba(166, 209, 137, 0.12);
      --pe-diff-del-bg: rgba(231, 130, 132, 0.12);
      --pe-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);

      /* Override Pi template tokens so syntax highlighting and tree stay cohesive */
      --body-bg: var(--pe-page-bg);
      --container-bg: var(--pe-sidebar-bg);
      --info-bg: var(--pe-surface-alt);
      --text: var(--pe-text);
      --muted: var(--pe-muted);
      --dim: var(--pe-dim);
      --accent: var(--pe-accent);
      --border: var(--pe-border-strong);
      --borderAccent: var(--pe-info);
      --selectedBg: rgba(202, 158, 230, 0.16);
      --hover: var(--pe-surface-hover);
      --success: var(--pe-success);
      --error: var(--pe-error);
      --warning: var(--pe-warning);
      --userMessageBg: var(--pe-user-bg);
      --userMessageText: var(--pe-text);
      --customMessageBg: var(--pe-surface);
      --customMessageText: var(--pe-text);
      --customMessageLabel: var(--pe-accent);
      --thinkingText: var(--pe-muted);
      --toolPendingBg: var(--pe-tool-bg);
      --toolSuccessBg: var(--pe-tool-bg);
      --toolErrorBg: var(--pe-tool-error-bg);
      --toolTitle: var(--pe-accent);
      --toolOutput: var(--pe-muted);
      --toolDiffAdded: var(--pe-success);
      --toolDiffRemoved: var(--pe-error);
      --toolDiffContext: var(--pe-muted);
      --mdHeading: var(--pe-heading);
      --mdLink: var(--pe-link);
      --mdCode: var(--pe-code-fg);
      --mdCodeBlockBorder: var(--pe-border);
      --mdQuote: var(--pe-muted);
      --mdQuoteBorder: var(--pe-accent);
      --mdHr: var(--pe-border);
      --mdListBullet: var(--pe-accent);
      --syntaxComment: #737994;
      --syntaxKeyword: #ca9ee6;
      --syntaxFunction: #8caaee;
      --syntaxVariable: #ea999c;
      --syntaxString: #a6d189;
      --syntaxNumber: #ef9f76;
      --syntaxType: #e5c890;
      --syntaxOperator: #81c8be;
      --syntaxPunctuation: #949cbb;

      --pe-font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, system-ui, sans-serif;
      --pe-font-mono: "JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace;
      --sidebar-width: 310px;
      --sidebar-min-width: 220px;
      --sidebar-max-width: 640px;
      --line-height: 22px;
    }

    :root[data-theme="light"] {
      color-scheme: light;
      --pe-page-bg: #f4f5f9;
      --pe-surface: #ffffff;
      --pe-surface-alt: #eceff5;
      --pe-surface-hover: #e5e9f2;
      --pe-sidebar-bg: #eaedf4;
      --pe-border: rgba(76, 79, 105, 0.13);
      --pe-border-strong: rgba(76, 79, 105, 0.24);
      --pe-text: #4c4f69;
      --pe-text-strong: #232634;
      --pe-muted: #6c6f85;
      --pe-dim: #8c8fa1;
      --pe-accent: #8839ef;
      --pe-accent-soft: rgba(136, 57, 239, 0.1);
      --pe-link: #1e66f5;
      --pe-code-fg: #179299;
      --pe-code-bg: rgba(23, 146, 153, 0.09);
      --pe-pre-bg: #eff1f5;
      --pe-heading: #d25c1f;
      --pe-success: #40a02b;
      --pe-success-soft: rgba(64, 160, 43, 0.11);
      --pe-error: #d20f39;
      --pe-error-soft: rgba(210, 15, 57, 0.1);
      --pe-warning: #c87b0a;
      --pe-warning-soft: rgba(223, 142, 29, 0.13);
      --pe-info: #04a5e5;
      --pe-info-soft: rgba(4, 165, 229, 0.11);
      --pe-user-bg: #ffffff;
      --pe-user-border: rgba(136, 57, 239, 0.35);
      --pe-tool-bg: #ffffff;
      --pe-tool-hover: #f5f7fb;
      --pe-tool-error-bg: rgba(210, 15, 57, 0.06);
      --pe-diff-add-bg: rgba(64, 160, 43, 0.1);
      --pe-diff-del-bg: rgba(210, 15, 57, 0.1);
      --pe-shadow: 0 1px 3px rgba(35, 38, 52, 0.06);

      --selectedBg: rgba(136, 57, 239, 0.12);
      --syntaxComment: #8c8fa1;
      --syntaxKeyword: #8839ef;
      --syntaxFunction: #1e66f5;
      --syntaxVariable: #d20f39;
      --syntaxString: #40a02b;
      --syntaxNumber: #fe640b;
      --syntaxType: #df8e1d;
      --syntaxOperator: #179299;
      --syntaxPunctuation: #6c6f85;
    }

    body {
      font-family: var(--pe-font-sans);
      font-size: 14.5px;
      line-height: 1.65;
      color: var(--pe-text);
      background: var(--pe-page-bg);
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }

    /* ---------- Sidebar ---------- */

    #sidebar {
      background: var(--pe-sidebar-bg);
      border-right: 1px solid var(--pe-border);
      transition: width 0.18s ease, min-width 0.18s ease, max-width 0.18s ease, opacity 0.15s ease;
    }

    @media (min-width: 901px) {
      body:not(.sidebar-open) #sidebar {
        width: 0 !important;
        min-width: 0 !important;
        max-width: 0 !important;
        overflow: hidden;
        border-right: none;
        opacity: 0;
      }

      body:not(.sidebar-open) #sidebar-resizer {
        display: none;
      }
    }

    .sidebar-header {
      padding: 12px 12px 8px;
      border-bottom: 1px solid var(--pe-border);
    }

    .sidebar-controls {
      padding: 0 0 8px;
    }

    .sidebar-search {
      font-family: var(--pe-font-sans);
      font-size: 12.5px;
      padding: 7px 10px;
      border-radius: 7px;
      background: var(--pe-surface);
      border: 1px solid var(--pe-border);
      color: var(--pe-text);
      transition: border-color 0.15s, box-shadow 0.15s;
    }

    .sidebar-search:focus {
      border-color: var(--pe-accent);
      box-shadow: 0 0 0 2px var(--pe-accent-soft);
    }

    .sidebar-filters {
      padding: 0;
      gap: 5px;
    }

    .filter-btn {
      font-family: var(--pe-font-sans);
      font-size: 11px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--pe-border);
      background: transparent;
      color: var(--pe-muted);
      transition: all 0.14s ease;
    }

    .filter-btn:hover {
      color: var(--pe-text-strong);
      border-color: var(--pe-border-strong);
      background: var(--pe-surface);
    }

    .filter-btn.active {
      background: var(--pe-accent);
      border-color: var(--pe-accent);
      color: #1e2030;
      font-weight: 600;
    }

    :root[data-theme="light"] .filter-btn.active {
      color: #ffffff;
    }

    .tree-container {
      padding: 8px 6px;
      font-family: var(--pe-font-mono);
    }

    .tree-node {
      padding: 3px 8px;
      border-radius: 5px;
      font-size: 11.5px;
      line-height: 18px;
      margin-bottom: 1px;
      transition: background 0.1s ease;
    }

    .tree-node.in-path {
      background: transparent;
    }

    .tree-node:hover {
      background: var(--pe-surface-hover);
    }

    .tree-node.active {
      background: var(--pe-accent-soft);
    }

    .tree-node.active .tree-content {
      color: var(--pe-text-strong);
      font-weight: 600;
    }

    .tree-marker {
      margin-right: 4px;
      opacity: 0.7;
    }

    .tree-status {
      padding: 8px 12px;
      font-family: var(--pe-font-sans);
      font-size: 11px;
      border-top: 1px solid var(--pe-border);
      color: var(--pe-dim);
    }

    /* ---------- Main Content ---------- */

    #content {
      padding: 28px 36px 72px;
    }

    #content > * {
      max-width: 840px;
    }

    /* ---------- Header Card ---------- */

    .header {
      background: var(--pe-surface);
      border: 1px solid var(--pe-border);
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 24px;
      box-shadow: var(--pe-shadow);
    }

    .header h1 {
      font-family: var(--pe-font-sans);
      font-size: 20px;
      font-weight: 650;
      letter-spacing: -0.015em;
      color: var(--pe-text-strong);
      margin-bottom: 4px;
      line-height: 1.3;
    }

    .pe-session-subtitle {
      font-family: var(--pe-font-mono);
      font-size: 11.5px;
      color: var(--pe-dim);
      margin-bottom: 14px;
      word-break: break-all;
    }

    .help-bar {
      margin-bottom: 14px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--pe-border);
      color: var(--pe-dim);
      font-size: 12px;
      gap: 10px;
    }

    .help-hint {
      display: none;
    }

    .help-actions {
      gap: 6px;
      width: 100%;
    }

    .header-toggle-btn,
    .download-json-btn,
    .pe-toolbar-btn {
      font-family: var(--pe-font-sans);
      font-size: 12px;
      font-weight: 500;
      padding: 5px 11px;
      border-radius: 7px;
      background: var(--pe-surface-alt);
      border: 1px solid var(--pe-border);
      color: var(--pe-text);
      cursor: pointer;
      transition: all 0.14s ease;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .header-toggle-btn:hover,
    .download-json-btn:hover,
    .pe-toolbar-btn:hover {
      background: var(--pe-surface-hover);
      border-color: var(--pe-border-strong);
      color: var(--pe-text-strong);
    }

    .header-toggle-btn[aria-pressed="true"],
    .pe-toolbar-btn[aria-pressed="true"] {
      background: var(--pe-accent-soft);
      border-color: var(--pe-accent);
      color: var(--pe-accent);
      font-weight: 600;
    }

    .download-json-btn {
      margin-left: auto;
    }

    .header-info {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 8px 18px;
      font-size: 12.5px;
    }

    .info-item {
      display: flex;
      flex-direction: column;
      gap: 1px;
      color: var(--pe-dim);
    }

    .info-label {
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--pe-dim);
      min-width: 0;
      margin-right: 0;
    }

    .info-value {
      font-family: var(--pe-font-mono);
      font-size: 12px;
      color: var(--pe-text);
      overflow-wrap: anywhere;
    }

    /* ---------- Messages Flow ---------- */

    #messages {
      gap: 18px;
    }

    .message-timestamp {
      font-family: var(--pe-font-mono);
      font-size: 11px;
      color: var(--pe-dim);
      opacity: 0.85;
      margin-bottom: 4px;
    }

    .user-message {
      background: var(--pe-user-bg);
      color: var(--pe-text);
      border: 1px solid var(--pe-border);
      border-left: 3px solid var(--pe-accent);
      border-radius: 10px;
      padding: 15px 20px;
      box-shadow: var(--pe-shadow);
    }

    .user-message > .message-timestamp::before {
      content: "You · ";
      font-family: var(--pe-font-sans);
      font-weight: 600;
      color: var(--pe-accent);
    }

    .assistant-message {
      padding: 0;
    }

    .assistant-message > .message-timestamp {
      padding-left: 2px;
      margin-bottom: 6px;
    }

    .assistant-message > .message-timestamp::before {
      content: "Assistant · ";
      font-family: var(--pe-font-sans);
      font-weight: 600;
      color: var(--pe-success);
    }

    .assistant-text {
      padding: 0 2px;
    }

    .assistant-text + .tool-execution,
    .assistant-text + .pe-tool-stack {
      margin-top: 12px;
    }

    .tool-execution + .assistant-text {
      margin-top: 14px;
    }

    /* Consecutive tool-only assistant turns stack cleanly without extra whitespace */
    .assistant-message.pe-tool-only > .message-timestamp {
      display: none;
    }

    .assistant-message.pe-tool-only > .copy-link-btn {
      top: 2px;
      right: 4px;
      width: 22px;
      height: 22px;
      padding: 4px;
    }

    .assistant-message.pe-tool-only + .assistant-message.pe-tool-only,
    .assistant-message.pe-ends-with-tool + .assistant-message.pe-tool-only {
      margin-top: -18px;
    }

    /* ---------- Compact Collapsible Tool Calls (output-compaction style) ---------- */

    .tool-execution {
      padding: 0;
      border-radius: 8px;
      border: 1px solid var(--pe-border);
      background: var(--pe-tool-bg);
      overflow: hidden;
      font-family: var(--pe-font-mono);
      font-size: 12px;
      line-height: 1.5;
    }

    .tool-execution.error {
      background: var(--pe-tool-error-bg);
      border-color: rgba(231, 130, 132, 0.32);
    }

    .tool-execution + .tool-execution {
      margin-top: -1px;
    }

    /* Seamless vertical strip when tools are adjacent */
    .tool-execution.pe-stack-top {
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
    }

    .tool-execution.pe-stack-mid {
      border-radius: 0;
      border-top-color: var(--pe-border);
    }

    .tool-execution.pe-stack-bot {
      border-top-left-radius: 0;
      border-top-right-radius: 0;
      border-top-color: var(--pe-border);
    }

    .pe-tool-row {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 5px 12px;
      background: transparent;
      border: none;
      color: var(--pe-text);
      font-family: var(--pe-font-mono);
      font-size: 12px;
      line-height: 1.45;
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease;
      min-height: 29px;
    }

    .pe-tool-row:hover {
      background: var(--pe-tool-hover);
    }

    .tool-execution.error > .pe-tool-row:hover {
      background: rgba(231, 130, 132, 0.16);
    }

    .pe-chevron {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 12px;
      flex-shrink: 0;
      color: var(--pe-dim);
      font-size: 10px;
      transition: transform 0.14s ease, color 0.14s ease;
    }

    .tool-execution.pe-open > .pe-tool-row .pe-chevron,
    .pe-collapsible.pe-open > .pe-collapsible-header .pe-chevron,
    .thinking-block.pe-open > .pe-thinking-toggle .pe-chevron {
      transform: rotate(90deg);
      color: var(--pe-accent);
    }

    .pe-tool-badge {
      flex-shrink: 0;
      font-weight: 600;
      color: var(--pe-accent);
      font-size: 11.5px;
    }

    .tool-execution.error .pe-tool-badge {
      color: var(--pe-error);
    }

    .pe-tool-summary {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--pe-muted);
    }

    .tool-execution.pe-open > .pe-tool-row .pe-tool-summary {
      color: var(--pe-text);
    }

    .pe-tool-meta {
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      color: var(--pe-dim);
      font-family: var(--pe-font-sans);
    }

    .pe-tool-status-err {
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--pe-error-soft);
      color: var(--pe-error);
      font-weight: 600;
    }

    .pe-tool-body {
      display: none;
      padding: 10px 14px 12px;
      border-top: 1px solid var(--pe-border);
      background: var(--pe-pre-bg);
    }

    .tool-execution.pe-open > .pe-tool-body {
      display: block;
    }

    .pe-tool-body .tool-header,
    .pe-tool-body .tool-command {
      font-size: 12px;
      color: var(--pe-text-strong);
      margin-bottom: 8px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--pe-border);
    }

    .pe-tool-body .output-preview {
      display: none !important;
    }

    .pe-tool-body .output-full {
      display: block !important;
    }

    .pe-tool-body .tool-output {
      margin-top: 8px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--pe-muted);
      max-height: 520px;
      overflow: auto;
    }

    .pe-tool-body .tool-output:first-child {
      margin-top: 0;
    }

    .pe-tool-body .tool-diff {
      font-size: 12px;
      line-height: 1.5;
      max-height: 520px;
      overflow: auto;
    }

    .tool-diff .diff-added {
      background: var(--pe-diff-add-bg);
      padding: 0 4px;
    }

    .tool-diff .diff-removed {
      background: var(--pe-diff-del-bg);
      padding: 0 4px;
    }

    /* ---------- Thinking Blocks ---------- */

    .thinking-block {
      margin: 4px 0 8px;
    }

    .assistant-message.pe-tool-only .thinking-block:not(.pe-open) {
      display: none;
    }

    .pe-thinking-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--pe-border);
      background: transparent;
      color: var(--pe-dim);
      font-family: var(--pe-font-sans);
      font-size: 11.5px;
      font-style: italic;
      cursor: pointer;
      transition: all 0.14s ease;
    }

    .pe-thinking-toggle:hover {
      color: var(--pe-text);
      border-color: var(--pe-border-strong);
      background: var(--pe-surface);
    }

    .thinking-block .thinking-collapsed {
      display: none !important;
    }

    .thinking-block .thinking-text {
      display: none;
      margin-top: 8px;
      padding: 12px 16px;
      border-radius: 8px;
      border: 1px solid var(--pe-border);
      border-left: 2px solid var(--pe-dim);
      background: var(--pe-surface);
      font-family: var(--pe-font-sans);
      font-size: 13px;
      line-height: 1.6;
      color: var(--pe-muted);
      font-style: italic;
      white-space: pre-wrap;
    }

    .thinking-block.pe-open .thinking-text {
      display: block !important;
    }

    /* ---------- Collapsible Cards (Custom / Subagent / System / Compaction / Skill) ---------- */

    .pe-collapsible {
      background: var(--pe-surface);
      border: 1px solid var(--pe-border);
      border-radius: 8px;
      overflow: hidden;
      padding: 0 !important;
    }

    .pe-collapsible-header {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 7px 12px;
      background: transparent;
      border: none;
      color: var(--pe-text);
      font-family: var(--pe-font-sans);
      font-size: 12.5px;
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease;
    }

    .pe-collapsible-header:hover {
      background: var(--pe-surface-hover);
    }

    .pe-collapsible-tag {
      flex-shrink: 0;
      padding: 1px 7px;
      border-radius: 999px;
      font-family: var(--pe-font-mono);
      font-size: 11px;
      font-weight: 600;
      background: var(--pe-accent-soft);
      color: var(--pe-accent);
    }

    .pe-collapsible-tag.pe-tag-info {
      background: var(--pe-info-soft);
      color: var(--pe-info);
    }

    .pe-collapsible-tag.pe-tag-warn {
      background: var(--pe-warning-soft);
      color: var(--pe-warning);
    }

    .pe-collapsible-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--pe-muted);
      font-size: 12.5px;
    }

    .pe-collapsible-body {
      display: none;
      padding: 14px 18px;
      border-top: 1px solid var(--pe-border);
      background: var(--pe-surface);
    }

    .pe-collapsible.pe-open > .pe-collapsible-body {
      display: block;
    }

    .pe-collapsible-body .system-prompt-full,
    .pe-collapsible-body .compaction-content {
      display: block !important;
      margin-top: 0;
      font-family: var(--pe-font-mono);
      font-size: 12px;
      line-height: 1.55;
      max-height: 540px;
      overflow: auto;
    }

    .system-entry {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .system-entry > .message-timestamp {
      display: none;
    }

    .model-change {
      font-family: var(--pe-font-mono);
      font-size: 11.5px;
      color: var(--pe-dim);
      padding: 2px 4px;
    }

    .model-change .message-timestamp {
      display: inline;
      margin-right: 8px;
    }

    /* ---------- Markdown & Prose Polish ---------- */

    .markdown-content {
      font-family: var(--pe-font-sans);
      font-size: 14.5px;
      line-height: 1.65;
      color: var(--pe-text);
    }

    .markdown-content > :first-child {
      margin-top: 0 !important;
    }

    .markdown-content h1,
    .markdown-content h2,
    .markdown-content h3,
    .markdown-content h4 {
      color: var(--pe-text-strong);
      font-weight: 650;
      letter-spacing: -0.01em;
      margin: 22px 0 8px;
      line-height: 1.35;
    }

    .markdown-content h1 {
      font-size: 1.35em;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--pe-border);
    }

    .markdown-content h2 {
      font-size: 1.16em;
      color: var(--pe-heading);
    }

    .markdown-content h3 {
      font-size: 1.03em;
      color: var(--pe-text-strong);
    }

    .markdown-content p + p {
      margin-top: 12px;
    }

    .markdown-content strong {
      color: var(--pe-text-strong);
      font-weight: 600;
    }

    .markdown-content a {
      color: var(--pe-link);
      text-decoration: none;
      border-bottom: 1px solid color-mix(in srgb, var(--pe-link) 40%, transparent);
      transition: border-color 0.14s ease;
    }

    .markdown-content a:hover {
      border-bottom-color: var(--pe-link);
    }

    .markdown-content code {
      font-family: var(--pe-font-mono);
      font-size: 0.86em;
      background: var(--pe-code-bg);
      color: var(--pe-code-fg);
      padding: 2px 5px;
      border-radius: 5px;
    }

    .markdown-content pre {
      background: var(--pe-pre-bg);
      border: 1px solid var(--pe-border);
      border-radius: 8px;
      padding: 13px 16px;
      margin: 12px 0;
      overflow-x: auto;
      line-height: 1.5;
    }

    .markdown-content pre code {
      font-size: 12.5px;
      background: none;
      padding: 0;
      color: var(--pe-text);
    }

    .markdown-content blockquote {
      border-left: 3px solid var(--pe-accent);
      background: var(--pe-surface);
      padding: 10px 16px;
      border-radius: 0 8px 8px 0;
      margin: 12px 0;
      color: var(--pe-muted);
      font-style: normal;
    }

    .markdown-content ul,
    .markdown-content ol {
      margin: 10px 0;
      padding-left: 24px;
    }

    .markdown-content li {
      margin: 4px 0;
    }

    .markdown-content hr {
      border: none;
      border-top: 1px solid var(--pe-border);
      margin: 20px 0;
    }

    .markdown-content table {
      border-collapse: separate;
      border-spacing: 0;
      margin: 14px 0;
      width: 100%;
      font-size: 13px;
      border: 1px solid var(--pe-border);
      border-radius: 8px;
      overflow: hidden;
      background: var(--pe-surface);
    }

    .markdown-content th,
    .markdown-content td {
      border: none;
      border-bottom: 1px solid var(--pe-border);
      border-right: 1px solid var(--pe-border);
      padding: 8px 12px;
      vertical-align: top;
    }

    .markdown-content th:last-child,
    .markdown-content td:last-child {
      border-right: none;
    }

    .markdown-content tr:last-child td {
      border-bottom: none;
    }

    .markdown-content th {
      background: var(--pe-surface-alt);
      color: var(--pe-text-strong);
      font-weight: 600;
      font-size: 12px;
    }

    /* ---------- Emphasis [[Word]] Pills ---------- */

    .pe-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      margin: 0 2px;
      border-radius: 999px;
      font-family: var(--pe-font-sans);
      font-size: 11.5px;
      font-weight: 600;
      line-height: 1.5;
      letter-spacing: 0.01em;
      vertical-align: 0.05em;
      white-space: nowrap;
      border: 1px solid transparent;
    }

    .pe-pill-success {
      background: var(--pe-success-soft);
      color: var(--pe-success);
      border-color: color-mix(in srgb, var(--pe-success) 30%, transparent);
    }

    .pe-pill-error {
      background: var(--pe-error-soft);
      color: var(--pe-error);
      border-color: color-mix(in srgb, var(--pe-error) 30%, transparent);
    }

    .pe-pill-danger {
      background: var(--pe-error);
      color: #ffffff;
    }

    .pe-pill-warning {
      background: var(--pe-warning-soft);
      color: var(--pe-warning);
      border-color: color-mix(in srgb, var(--pe-warning) 32%, transparent);
    }

    .pe-pill-mode {
      background: var(--pe-info-soft);
      color: var(--pe-info);
      border-color: color-mix(in srgb, var(--pe-info) 30%, transparent);
    }

    .pe-pill-owner {
      background: var(--pe-accent-soft);
      color: var(--pe-accent);
      border-color: color-mix(in srgb, var(--pe-accent) 30%, transparent);
    }

    .pe-pill-neutral {
      background: var(--pe-surface-alt);
      color: var(--pe-muted);
      border-color: var(--pe-border-strong);
    }

    /* ---------- Copy Link Button & Modal ---------- */

    .copy-link-btn {
      background: var(--pe-surface);
      border: 1px solid var(--pe-border);
      border-radius: 6px;
      color: var(--pe-muted);
    }

    .copy-link-btn:hover {
      background: var(--pe-accent);
      border-color: var(--pe-accent);
      color: #1e2030;
    }

    .tool-execution.highlight,
    .pe-collapsible.highlight {
      box-shadow: 0 0 0 2px var(--pe-accent);
    }

    #hamburger {
      background: var(--pe-surface);
      color: var(--pe-text);
      border: 1px solid var(--pe-border-strong);
      border-radius: 7px;
      padding: 6px 9px;
      box-shadow: var(--pe-shadow);
    }

    #hamburger:hover {
      background: var(--pe-surface-hover);
      border-color: var(--pe-accent);
      color: var(--pe-accent);
    }

    @media (max-width: 900px) {
      [data-pe-action="toggle-sidebar"] {
        display: none;
      }
      #content {
        padding: 48px 16px 56px;
      }
      .header {
        padding: 16px;
      }
      .user-message {
        padding: 13px 15px;
      }
    }

    @media print {
      #sidebar, #sidebar-resizer, #hamburger, .help-actions, .copy-link-btn {
        display: none !important;
      }
      body {
        background: #ffffff;
        color: #111111;
      }
    }
`;
