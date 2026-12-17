import { Check, Lightbulb, RotateCw, ChevronDown } from "lucide-react";
import { profileFor, modelLabel as modelName } from "../../../agents/profiles";
import { useModelPresets } from "../../../agents/modelCatalog";
import { relaunchSession } from "../../../lib/relaunch";
import { typeIntoSession } from "../../../lib/termInput";
import { useModelStore } from "../../../stores/modelStore";
import { useTerminalsStore, type TerminalSession } from "../../../stores/terminalsStore";
import { Button } from "../../../ui/Button";
import { Menu, type MenuItemDef } from "../../../ui/Menu";
import { Tooltip } from "../../../ui/Tooltip";
import {
  agentState,
  modeBlocked,
  modeLabel,
  pendingSettings,
  pickMode,
  relaunchBlocked,
} from "./composerSettingsRules";

const CHECK = <Check aria-hidden />;

function listed(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/// U3c: mode · model · effort, in the composer's bottom row. Each engine
/// shows its own modes under its own names. A pick goes on the launch
/// command; it is sent to the running agent only where the engine has an
/// input that sets exactly that value. What waits for a launch is said, with
/// the button that relaunches.
export function ComposerSettings({
  session,
  projectRoot,
  lastReportedMode,
  turnRunning,
  booting,
}: {
  session: TerminalSession;
  projectRoot: string | null;
  /// `permissionMode` of the session's latest witnessed prompt, if any.
  lastReportedMode: { mode: string; ts: number } | undefined;
  turnRunning: boolean;
  /// The agent has been launched but has not shown its prompt yet.
  booting: boolean;
}) {
  const setMode = useTerminalsStore((s) => s.setMode);
  const setModel = useTerminalsStore((s) => s.setModel);
  const setEffort = useTerminalsStore((s) => s.setEffort);
  const setExplain = useTerminalsStore((s) => s.setExplain);
  const noteLaunched = useTerminalsStore((s) => s.noteLaunched);
  const setDefaultFor = useModelStore((s) => s.setDefaultFor);
  const profile = profileFor(session.agent);
  const models = useModelPresets(session.agent);
  const live = session.status === "live";
  const agent = agentState(session, booting);
  const pending = pendingSettings(session);
  const noRelaunch = relaunchBlocked(session, profile.label, turnRunning);
  const when = live ? "next launch" : undefined;

  const mode = modeLabel(profile, session, lastReportedMode, pending.includes("mode"));
  const modeItems: MenuItemDef[] = [
    {
      label: "Default mode",
      icon: session.mode ? undefined : CHECK,
      hint: when,
      title: `Whatever ${profile.label} starts in`,
      onSelect: () => setMode(session.id, undefined),
    },
    ...profile.modes.map((m): MenuItemDef => {
      const blocked = modeBlocked(m, agent, turnRunning);
      const now = agent === "ready" && !turnRunning && !!m.liveInput;
      return {
        label: m.label,
        icon: session.mode === m.value ? CHECK : undefined,
        hint: blocked ? undefined : now ? "now" : when,
        disabled: !!blocked,
        title: blocked ?? m.intent,
        onSelect: () => {
          const pick = pickMode(m, agent, turnRunning);
          if (pick.store !== undefined) setMode(session.id, pick.store ?? undefined);
          if (pick.applied) noteLaunched(session.id, { mode: m.value });
          if (pick.send) void typeIntoSession(session.id, pick.send, { submit: true });
        },
      };
    }),
  ];

  const modelItems: MenuItemDef[] = [
    {
      label: `Default ${profile.modelNoun.toLowerCase()}`,
      icon: session.model ? undefined : CHECK,
      hint: when,
      onSelect: () => setModel(session.id, undefined),
    },
    ...models.map((p): MenuItemDef => ({
      label: p.label,
      icon: session.model === p.value ? CHECK : undefined,
      hint: when,
      title: p.intent,
      onSelect: () => {
        setModel(session.id, p.value);
        if (projectRoot) setDefaultFor(projectRoot, profile.kind, p.value);
      },
    })),
  ];

  const effortItems: MenuItemDef[] =
    profile.efforts.length > 0
      ? [
          {
            label: "Default effort",
            icon: session.effort ? undefined : CHECK,
            hint: when,
            onSelect: () => setEffort(session.id, undefined),
          },
          ...profile.efforts.map((e): MenuItemDef => ({
            label: e.label,
            icon: session.effort === e.value ? CHECK : undefined,
            hint: when,
            onSelect: () => setEffort(session.id, e.value),
          })),
        ]
      : [
          {
            label: `Not available for ${profile.label}`,
            disabled: true,
            title: profile.effortNote,
            onSelect: () => {},
          },
        ];
  // Codex's "model" presets already are its effort levels: one selector.
  const showEffort = profile.efforts.length > 0 || !!profile.effortNote;

  const modeTip =
    (mode.source === "reported"
      ? `Mode — ${profile.label} reported this with the last prompt. `
      : "Mode. ") + (profile.modeNote ?? "");

  return (
    <>
      <Menu
        side="top"
        align="start"
        items={modeItems}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title={modeTip}
            aria-label={`Mode: ${mode.label}`}
            data-testid="composer-mode"
            trailing={<ChevronDown size={12} className="-ml-0.5 opacity-70" aria-hidden />}
          >
            {mode.label}
          </Button>
        }
      />
      <Menu
        side="top"
        align="start"
        items={modelItems}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title={`${profile.modelNoun} — goes on the launch command; a change starts with the next launch.`}
            aria-label={`${profile.modelNoun}: ${modelName(session.model, profile.kind)}`}
            data-testid="composer-model"
            trailing={<ChevronDown size={12} className="-ml-0.5 opacity-70" aria-hidden />}
          >
            {session.model
              ? modelName(session.model, profile.kind)
              : `Default ${profile.modelNoun.toLowerCase()}`}
          </Button>
        }
      />
      {showEffort && (
        <Menu
          side="top"
          align="start"
          items={effortItems}
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={
                profile.effortNote ??
                "Effort — goes on the launch command; a change starts with the next launch."
              }
              aria-label={`Effort: ${session.effort ?? "default"}`}
              data-testid="composer-effort"
              trailing={<ChevronDown size={12} className="-ml-0.5 opacity-70" aria-hidden />}
            >
              {profile.efforts.length === 0
                ? "Effort: n/a"
                : session.effort
                  ? `${session.effort} effort`
                  : "Default effort"}
            </Button>
          }
        />
      )}
      {profile.explainUnsupported ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={<Lightbulb size={12} aria-hidden />}
          className="opacity-50"
          aria-disabled="true"
          title={profile.explainUnsupported}
          data-testid="composer-explain"
        >
          Explain simply: n/a
        </Button>
      ) : (
        <Button
          type="button"
          variant={session.explain ? "secondary" : "ghost"}
          size="sm"
          icon={<Lightbulb size={12} aria-hidden />}
          aria-pressed={!!session.explain}
          title={
            `Explain simply — ${profile.label} is asked to explain each answer in plain words, step by step, as to a child. ` +
            "The work itself does not change. Applies from your next prompt, shows with it as injected context and is recorded in the ledger. " +
            "Slash commands and prompts under 12 characters go without it."
          }
          onClick={() => setExplain(session.id, !session.explain)}
          data-testid="composer-explain"
        >
          {session.explain ? "Explain simply: on" : "Explain simply"}
        </Button>
      )}
      {pending.length > 0 && (
        <Tooltip
          content={
            noRelaunch ??
            `Stops ${profile.label} and resumes this conversation with the new ${listed(pending)}. The scrollback is kept.`
          }
        >
          <span className="inline-flex flex-wrap items-center gap-1.5 text-caption text-warn">
            <span data-testid="composer-pending">New {listed(pending)}: next launch</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RotateCw size={12} />}
              disabled={!!noRelaunch}
              onClick={() => relaunchSession(session.id)}
              data-testid="composer-relaunch"
            >
              Relaunch now
            </Button>
          </span>
        </Tooltip>
      )}
    </>
  );
}
