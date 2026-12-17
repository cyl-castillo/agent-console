// Which agent CLIs this run started, read from /proc (Linux only).

import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";

const AGENT_CLIS = new Set(["claude", "codex", "opencode"]);

/// Agent CLI processes that belong to this run: their environment carries
/// this run's DESKTOP_TEST_ROOT, so an agent the person is running on the
/// same machine is never counted. The setup doctor's `--version` probes are
/// not agents and are left out.
export async function agentProcesses(root) {
  const marker = `DESKTOP_TEST_ROOT=${root}`;
  const found = [];
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const environ = (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0");
      if (!environ.includes(marker)) continue;
      const argv = (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0").filter(Boolean);
      // The CLI itself, or an interpreter running it (`node …/codex`).
      const names = argv.slice(0, 2).map((a) => basename(a));
      if (!names.some((n) => AGENT_CLIS.has(n))) continue;
      if (argv.includes("--version")) continue;
      found.push({ pid: Number(pid), argv, command: argv.join(" ").slice(0, 200) });
    } catch {
      /* the process ended, or is not ours to read */
    }
  }
  return found;
}
