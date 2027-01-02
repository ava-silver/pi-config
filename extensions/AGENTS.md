# Pi extension standards

- Finish every change with `cd extensions && bun run verify` from the repository root. Do not run `bun run verify` from the repository root.
- Keep `index.ts` focused on registration and lifecycle wiring.
- Import only from the same extension or `shared/`; communicate across extensions through typed `pi.events` contracts.
- Add shared code only when at least two extensions use it.
- Start long-lived resources during `session_start` and stop them idempotently during `session_shutdown`.
- Defer blocking work (I/O, computation) to `session_start` or later; top-level `await` in extension modules runs synchronously during startup and delays time-to-prompt.
- Never block the UI thread. Run CPU-heavy work (parsing, compression, hashing, large JSON or regex passes, transpiling) in a `worker_threads` Worker or a child process, and pass plain data across the boundary. Keep the main thread to I/O orchestration and rendering. Assume a slow, low-memory machine.
- Guard terminal components with `ctx.mode === "tui"` and dialogs with `ctx.hasUI`.
- Pass cancellation signals to async work and set intentional deadlines for external I/O.
- Truncate custom-tool output to Pi's exported byte and line limits. Save full output to a secure artifact when needed.
- Respect `ctx.isProjectTrusted()` before loading project-controlled configuration or instructions.
- Validate persisted, network, subprocess, and session data at module boundaries.
- Do not use `any` outside a documented compatibility adapter.
- Keep undocumented Pi internals and prototype patches inside extension-owned `compat.ts` modules with installed-runtime tests.
- Declare dependencies in the root manifest. Do not add nested manifests or lockfiles.
- Provision external executables through `Brewfile`; extensions only detect and report missing dependencies.
