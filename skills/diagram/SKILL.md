---
name: diagram
description: "Create a Mermaid diagram"
---

## Before Writing Anything

Try to infer the following, and only ask the user to clarify what they're looking for if its not clear based on the existing context:

- What are you trying to represent? Is it the shape of the infrastructure or code? Is it the flow of data? Something else?
- What is in scope? What is worth including versus should be glossed over for the sake of simplicity?
- Where will it be read? A wide screen, a PR, a portrait document like Google Docs, or Slack? This drives orientation (see below).
- Whether labels need to be short/abbreviated or can be verbose

## Readability Principles

- **Keep labels short** -- node labels under ~30 chars; split longer ones with `<br/>`.
- **Use concrete code anchors** -- name relevant repositories and files in node labels or subgraphs when they help orient the reader (for example, `serverless-ci / Dockerfile`).
- **One flow direction, not an omnidirectional web** -- keep a single primary direction (`LR` or `TB`). Avoid cycles that break the layout: route feedback or secondary sync edges to the downstream output instead of looping back into an upstream hub.
- **Match orientation to where it's read** -- `LR` suits simple pipelines and wide screens. For portrait documents like Google Docs, prefer `TB` unless the diagram is already simple or square-ish; very wide diagrams get zoomed out until they're unreadable on a page.
- **Group conceptually** -- use `subgraph` boundaries for major domains (for example, Customer Environment vs. Datadog, or Storage vs. Query Views), with subtle color-coded fills and strokes:
  ```
  style CUST fill:#f8fafc,stroke:#94a3b8,stroke-width:1.5px
  style DD fill:#faf5ff,stroke:#a855f7,stroke-width:1.5px
  ```
- **Minimize crossings and crowded label bands** -- order node and edge declarations to match downstream targets (declare edges toward left targets before edges toward right targets) so parallel wires don't cross. Keep edge labels short, using `<br/>` for multiple lines, and don't stack many labels in one horizontal or vertical band. If the layout still bunches long wires or squishes labels, simplify the graph structure first; hand-editing SVG routing or label positions is a last resort.
- **No wall-of-text nodes** -- if a label needs explanation, add a note to the user when presenting the diagram, not in the node.

For a finished example that follows these principles, see `~/dd/.plans/serverless-telemetry-flow.mmd` and its rendered `.png`.

## Workflow

1. Clarify (if needed) the above questions.
2. If the output goes inline in a GitHub PR/issue description, an existing Markdown file, Confluence, or any other context that renders Mermaid natively, output the diagram as a fenced `mermaid` code block.
3. Otherwise, write a `.mmd` file (a tmp file unless specified) and render it:
   ```bash
   mmd /path/to/diagram.mmd   # writes diagram.svg and diagram.png beside it
   ```
   Use `--png <file>` or `--svg <file>` to change output paths and `--scale <n>` for PNG resolution (default `2`).
4. **Always check your own work** before presenting it: call `read` on the PNG after the render command finishes (not in the same parallel tool batch). Look for:
   - Clipped bounds or cut-off labels
   - Overlapping or squished edge labels
   - Unnecessary edge crossings
   - Wires bunching around nested subgraphs
   - An aspect ratio that's unreadable where the diagram will be read

   Fix the `.mmd`, re-render, and re-check until it's clean.
5. Present the result:
   - To show it to the user, add `--open` to open the PNG in Preview.
   - For pasting into Google Docs or Slack, add `--copy` to put the PNG on the clipboard as image data.
   - Otherwise, share the file paths.
