import { useEffect, useState } from "react";

import { useTerminalsStore } from "../stores/terminalsStore";
import { useSessionStore } from "../stores/sessionStore";
import { useToastStore } from "../stores/toastStore";
import { useModelStore, isValidModel } from "../stores/modelStore";
import { AGENT_PROFILES, profileFor, type AgentKind } from "../agents/profiles";
import { useModelPresets } from "../agents/modelCatalog";
import { ipc } from "../ipc/tauri";
import type { BranchInfo, LinkedFolder } from "../types/domain";
import { confirmDialog } from "../stores/confirmStore";
import { samePath } from "../lib/sessionCheckout";

/// The worktree opt-in from the chooser: branch-name component + base branch.
export interface WorktreePick {
  name: string;
  base: string;
}

/// Inline, in-flow agent + model chooser shown under the "+ new" button.
/// Rendered in the normal layout (not an absolutely-positioned popover) so it
/// never gets clipped by the 240px sidebar's `overflow: hidden`. First pick the
/// agent, then a model/tuning preset for that agent; picking creates the session
/// right away. There is no silent default — both choices are explicit. The model
/// per-project default is remembered separately for each agent.
export function AgentModelChooser({
  projectRoot,
  lastAgent,
  onPick,
  onCancel,
}: {
  projectRoot: string;
  lastAgent: AgentKind;
  onPick: (
    agent: AgentKind,
    model?: string,
    wt?: WorktreePick,
    folder?: LinkedFolder,
    coordinator?: boolean,
  ) => void;
  onCancel: () => void;
}) {
  const defaultFor = useModelStore((s) => s.defaultFor);
  // Where the session runs: null = the project checkout (the default).
  const [folder, setFolder] = useState<LinkedFolder | null>(null);
  const [linked, setLinked] = useState<LinkedFolder[]>([]);
  useEffect(() => {
    ipc
      .linkedFoldersList()
      .then(setLinked)
      .catch(() => setLinked([]));
  }, []);
  const pickOtherFolder = async () => {
    try {
      const picked = await ipc.folderPick();
      if (!picked) return;
      setLinked((prev) => [picked, ...prev.filter((f) => f.path !== picked.path)]);
      setFolder(picked);
    } catch (e) {
      useToastStore.getState().show(`Couldn't use that folder: ${e}`, "error");
    }
  };
  const forgetFolder = async (f: LinkedFolder) => {
    const using = useTerminalsStore
      .getState()
      .sessions.filter((t) => !t.worktree && samePath(t.cwd, f.path)).length;
    const ok = await confirmDialog({
      title: "Forget folder",
      message:
        `Remove ${f.name} from this project's folders?\n${f.path}\n\n` +
        (using > 0
          ? `${using} session${using === 1 ? " runs" : "s run"} there: ${using === 1 ? "it keeps" : "they keep"} opening in that folder, but Changes, Files and Proof will show the project instead. `
          : "") +
        "Nothing on disk is touched; you can pick it again anytime.",
      confirmLabel: "Forget",
    });
    if (!ok) return;
    try {
      await ipc.linkedFolderUnlink(f.path);
      setLinked((prev) => prev.filter((x) => x.path !== f.path));
      setFolder(null);
      // A session pointing at it must fall back to the project root now.
      useSessionStore.getState().bumpCheckout();
    } catch (e) {
      useToastStore.getState().show(`Couldn't forget that folder: ${e}`, "error");
    }
  };
  const [agent, setAgent] = useState<AgentKind>(lastAgent);
  const [showCustom, setShowCustom] = useState(false);
  const [custom, setCustom] = useState("");
  const [wtOn, setWtOn] = useState(false);
  // Open it as the project's coordinator: the same CLI, with the console's
  // tools. It looks at the whole project, so it runs in its checkout.
  const [coordOn, setCoordOn] = useState(false);
  const [wtName, setWtName] = useState("");
  const [wtBase, setWtBase] = useState("");
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);

  const presets = useModelPresets(agent);
  const lastModel = defaultFor(projectRoot, agent);

  // Load branches on first worktree opt-in; default the base to the current one.
  useEffect(() => {
    if (!wtOn || branches !== null) return;
    ipc
      .gitBranches()
      .then((bs) => {
        setBranches(bs);
        const current = bs.find((b) => b.current);
        if (current && !wtBase) setWtBase(current.name);
      })
      .catch(() => setBranches([]));
  }, [wtOn, branches, wtBase]);

  const coordUnsupported = profileFor(agent).coordinatorUnsupported;
  const coordinator = coordOn && !folder && !coordUnsupported;
  const worktreePick = (): WorktreePick | undefined => {
    if (!wtOn || folder || coordinator) return undefined;
    const name = wtName.trim() || `session-${Date.now().toString(36)}`;
    return { name, base: wtBase };
  };

  const commitCustom = () => {
    const v = custom.trim();
    if (isValidModel(v)) onPick(agent, v, worktreePick(), folder ?? undefined, coordinator);
  };

  return (
    <div className="model-chooser" role="listbox" aria-label="Choose an agent and model">
      {AGENT_PROFILES.length > 1 && (
        <div className="agent-chooser-tabs" role="tablist" aria-label="Agent">
          {AGENT_PROFILES.map((p) => (
            <button
              key={p.kind}
              role="tab"
              aria-selected={agent === p.kind}
              className={`agent-chooser-tab ${agent === p.kind ? "active" : ""}`}
              onClick={() => {
                setAgent(p.kind);
                setShowCustom(false);
              }}
            >
              <span className="agent-chooser-tab-icon">{p.icon}</span>
              <span>{p.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="folder-opt">
        <span className="folder-opt-label">Folder</span>
        <select
          className="folder-opt-select"
          value={folder?.path ?? ""}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "__pick__") {
              void pickOtherFolder();
              return;
            }
            setFolder(linked.find((f) => f.path === v) ?? null);
          }}
          title={folder ? folder.path : projectRoot}
        >
          <option value="">Project (default)</option>
          {linked.map((f) => (
            <option key={f.path} value={f.path}>
              {f.name}
            </option>
          ))}
          <option value="__pick__">Other folder…</option>
        </select>
        {folder && (
          <button
            className="folder-opt-forget btn btn-ghost"
            onClick={() => void forgetFolder(folder)}
            title={`Remove ${folder.name} from this project's folders`}
          >
            Forget
          </button>
        )}
      </div>

      {presets.map((p) => (
        <button
          key={p.value}
          className={`model-chooser-item ${lastModel === p.value ? "last" : ""}`}
          onClick={() => onPick(agent, p.value, worktreePick(), folder ?? undefined, coordinator)}
          autoFocus={lastModel === p.value}
        >
          <span className="model-chooser-icon">{p.icon}</span>
          <span className="model-chooser-text">
            <span className="model-chooser-intent">{p.intent}</span>
            <span className="model-chooser-model">{p.label}</span>
          </span>
          {lastModel === p.value && (
            <span className="model-chooser-last-dot" title="last used">
              ●
            </span>
          )}
        </button>
      ))}

      {!folder && (
        <div className="wt-opt" data-testid="coordinator-opt">
          <label className="wt-opt-toggle">
            <input
              type="checkbox"
              checked={coordinator}
              disabled={Boolean(coordUnsupported)}
              onChange={(e) => setCoordOn(e.target.checked)}
              aria-describedby="coordinator-opt-hint"
            />
            <span>Coordinator</span>
          </label>
          <span className="wt-opt-hint" id="coordinator-opt-hint">
            {coordUnsupported ??
              "The same CLI in the terminal, with this console's tools: it sees the project's sessions and what each one did. It reads and navigates; it starts nothing."}
          </span>
        </div>
      )}

      {!folder && !coordinator && (
        <div className="wt-opt">
          <label className="wt-opt-toggle">
            <input type="checkbox" checked={wtOn} onChange={(e) => setWtOn(e.target.checked)} />
            <span>Isolated worktree</span>
          </label>
          {wtOn && (
            <div className="wt-opt-fields">
              <input
                className="wb-search-input"
                placeholder="branch name (agent/…)"
                value={wtName}
                onChange={(e) => setWtName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") onCancel();
                }}
              />
              <select
                className="wt-opt-base"
                value={wtBase}
                onChange={(e) => setWtBase(e.target.value)}
                title="Base branch — the session branches off this and merges back into it"
              >
                {branches === null && <option value="">loading branches…</option>}
                {branches?.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.current ? `${b.name} (current)` : b.name}
                  </option>
                ))}
              </select>
              <span className="wt-opt-hint">
                Own checkout + branch — your files stay untouched; merge or discard when done.
              </span>
            </div>
          )}
        </div>
      )}

      <div className="model-chooser-foot">
        <button
          className="model-chooser-link btn btn-ghost"
          onClick={() => onPick(agent, undefined, worktreePick(), folder ?? undefined, coordinator)}
        >
          {agent === "codex" ? "Config default" : "Account default"}
        </button>
        <span className="model-chooser-sep">·</span>
        <button
          className="model-chooser-link btn btn-ghost"
          onClick={() => setShowCustom((v) => !v)}
        >
          Custom…
        </button>
        <span className="spacer" />
        <button className="model-chooser-link btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {showCustom && (
        <div className="model-chooser-custom">
          <input
            className="wb-search-input"
            autoFocus
            placeholder={
              agent === "codex" ? "reasoning effort (e.g. xhigh)" : "model id (e.g. claude-fable-5)"
            }
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitCustom();
              if (e.key === "Escape") onCancel();
            }}
          />
        </div>
      )}
    </div>
  );
}
