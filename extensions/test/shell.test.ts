import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { withZshAliases } from "../shell.ts";

const ZSH_PATH = ["/bin/zsh", "/usr/bin/zsh", "/opt/homebrew/bin/zsh", "/usr/local/bin/zsh"].find((path) =>
  existsSync(path),
);

function runWithZsh(command: string, env: NodeJS.ProcessEnv) {
  assert.ok(ZSH_PATH, "zsh must be installed to run shell tests");
  return spawnSync(ZSH_PATH, ["-c", withZshAliases(command)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("loads aliases from ZDOTDIR/.zshrc and suppresses startup output", { skip: !ZSH_PATH }, () => {
  const home = mkdtempSync(join(tmpdir(), "pi-shell-home-"));
  const zdotdir = mkdtempSync(join(tmpdir(), "pi-shell-zdotdir-"));
  try {
    writeFileSync(join(zdotdir, ".zshrc"), "echo noisy-stdout\necho noisy-stderr >&2\nalias hi='echo hello'\n");
    const result = runWithZsh("hi 'world'", { HOME: home, ZDOTDIR: zdotdir });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "hello world\n");
    assert.equal(result.stderr, "");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(zdotdir, { recursive: true, force: true });
  }
});

test("falls back to HOME/.zshrc and still loads HOME/.zsh_aliases", { skip: !ZSH_PATH }, () => {
  const home = mkdtempSync(join(tmpdir(), "pi-shell-home-"));
  try {
    writeFileSync(join(home, ".zshrc"), "alias fromrc='echo rc'\n");
    writeFileSync(join(home, ".zsh_aliases"), "alias fromaliases='echo aliases'\n");
    const result = runWithZsh("fromrc && fromaliases", { HOME: home });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "rc\naliases\n");
    assert.equal(result.stderr, "");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("preserves non-zero exit codes when .zshrc exits non-zero", { skip: !ZSH_PATH }, () => {
  const home = mkdtempSync(join(tmpdir(), "pi-shell-home-"));
  try {
    writeFileSync(join(home, ".zshrc"), "alias failcmd='exit 42'\nfalse\n");
    const result = runWithZsh("failcmd", { HOME: home });
    assert.equal(result.status, 42);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
