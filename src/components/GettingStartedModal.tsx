import { useEffect, useMemo, type ReactNode } from "react";

import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { useSessionStore } from "../stores/sessionStore";
import { useOnboardingStore } from "../stores/onboardingStore";
import { useAdvisorStore } from "../stores/advisorStore";
import { useSkillsStore } from "../stores/skillsStore";
import { useSchedulerStore } from "../stores/schedulerStore";
import { usePreflightStore, enginesFound } from "../stores/preflightStore";
import { SetupDoctor } from "./SetupDoctor";
import type { WorkbenchTab } from "../lib/workbenchTabs";
import { moduleForTab } from "../lib/modules";
import { useModulesStore } from "../stores/modulesStore";
import { useShellStore } from "../stores/shellStore";
import { useOnboardingSteps } from "../app/useOnboardingSteps";
import { firstVerifiedHint } from "../lib/firstVerified";

interface Props {
  onClose: () => void;
  /// Called when a checklist item asks the user to switch to a workbench tab.
  /// Any tab: the guide's second section points at the app's differentiators
  /// (Proof, Rooms, Schedule) — the old narrow type couldn't reach them.
  onJumpToTab: (tab: WorkbenchTab) => void;
}

interface Step {
  key: string;
  title: string;
  description: string;
  done: boolean;
  action?: { label: string; onClick: () => void };
  /// Rich content rendered under the description (e.g. the setup doctor).
  detail?: ReactNode;
}

export function GettingStartedModal({ onClose, onJumpToTab }: Props) {
  const project = useSessionStore((s) => s.project);
  const onboarding = useOnboardingStore();
  const advisorItems = useAdvisorStore((s) => s.items);
  const installedSkills = useSkillsStore((s) => s.installed);
  const recentPromptsCount = useSkillsStore((s) => s.recent.length);
  const scheduledJobs = useSchedulerStore((s) => s.jobs.length);
  const preflight = usePreflightStore((s) => s.result);
  const checkPreflight = usePreflightStore((s) => s.check);
  // Where the project stands on its first verified turn: the console's own
  // verdicts from the ledger, never the agent's word.
  const { verified } = useOnboardingSteps();

  // Mark seen once when opened so it doesn't auto-open again on next launch.
  useEffect(() => {
    if (!onboarding.seenWelcome) onboarding.markSeenWelcome();
    void checkPreflight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requirementsReady = enginesFound(preflight).length > 0;

  const jump = (tab: WorkbenchTab) => () => {
    // The guide points at panels a new install starts without (Advisor,
    // Skills, Schedule). Following its button is asking for that module: switch
    // it on, so the panel is in the list and not only on screen this once.
    const mod = moduleForTab(tab);
    if (mod && !useModulesStore.getState().isEnabled(mod))
      useModulesStore.getState().setEnabled(mod, true);
    onJumpToTab(tab);
    onClose();
  };

  const firstSteps: Step[] = useMemo(
    () => [
      {
        key: "requirements",
        title: "Install the requirements",
        description:
          "The doctor below checks everything the console needs and hands you the official installer for anything missing.",
        done: requirementsReady,
        // The guide covers the terminal an Install opens: close it.
        detail: <SetupDoctor onTerminalOpened={onClose} />,
      },
      {
        key: "open-project",
        title: "Open a project",
        description: "Every terminal starts in the active project's directory.",
        done: !!project,
      },
      {
        key: "talk-to-claude",
        title: "Send your first prompt",
        description:
          "Type what you want done and press Enter. The agent runs in the terminal below; each turn lands in the conversation with its tools, files and proof.",
        done: onboarding.promptedClaude || recentPromptsCount > 0,
        action: {
          label: "Write it →",
          onClick: () => {
            onClose();
            window.dispatchEvent(new CustomEvent("ac:toggle-composer"));
          },
        },
      },
      {
        key: "verified-turn",
        title: "Get a turn verified",
        description: firstVerifiedHint(verified),
        done: verified.state === "verified",
        action:
          verified.state === "owed"
            ? {
                label: "Open the Inbox →",
                onClick: () => {
                  onClose();
                  useShellStore.getState().goTo("inbox");
                },
              }
            : {
                label: "Ask the agent →",
                onClick: () => {
                  onClose();
                  window.dispatchEvent(new CustomEvent("ac:toggle-composer"));
                },
              },
      },
      {
        key: "proof",
        title: "See the proof behind it",
        description:
          "Every prompt, approval, tool result and check of that turn is in a local, hash-chained ledger. Open the turn to see what was witnessed; export a signed packet anyone can verify in a browser when you want to attach it to a PR.",
        done: onboarding.visitedProof,
        action: {
          label: "Open Proof →",
          onClick: () => {
            onboarding.markVisitedProof();
            onJumpToTab("turns");
            // Turns is the tab a project starts on: setting it again changes
            // nothing, so the shell would stay where it was. Go there.
            useShellStore.getState().goTo("proof");
            onClose();
          },
        },
      },
      {
        key: "permissions",
        title: "Review your permissions",
        description: "See which tools the agent can use without asking, and tune to taste.",
        done: onboarding.visitedPermissions,
        action: { label: "Open Permissions →", onClick: jump("permissions") },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, onboarding, recentPromptsCount, requirementsReady, verified],
  );

  const staySteps: Step[] = useMemo(
    () => [
      {
        key: "advisor",
        title: "Generate skills with the Advisor",
        description: "The Advisor analyzes your project and proposes concrete skills.",
        done: onboarding.triggeredAdvisor || advisorItems.length > 0,
        action: { label: "Open Advisor →", onClick: jump("advisor") },
      },
      {
        key: "create-skill",
        title: "Create your first skill",
        description: "From the Advisor's list, review a recommendation and hit Create.",
        done: onboarding.createdSkill || installedSkills.length > 0,
        action: { label: "See skills →", onClick: jump("skills") },
      },
      {
        key: "schedule",
        title: "Put an agent on a schedule",
        description:
          "Suggest-only jobs on a clock — a nightly review, a weekly dependency check. Nothing mutates without you.",
        done: scheduledJobs > 0,
        action: { label: "Open Schedule →", onClick: jump("schedule") },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onboarding, advisorItems.length, installedSkills.length, scheduledJobs],
  );

  const steps = [...firstSteps, ...staySteps];
  const completed = steps.filter((s) => s.done).length;

  const renderSteps = (list: Step[]) => (
    <ul className="gs-steps">
      {list.map((step) => (
        <li key={step.key} className={`gs-step ${step.done ? "done" : ""}`}>
          <span className="gs-check" aria-hidden>
            {step.done ? "✓" : "○"}
          </span>
          <div className="gs-step-body">
            <div className="gs-step-title">{step.title}</div>
            <div className="gs-step-desc">{step.description}</div>
            {step.detail}
          </div>
          {step.action && !step.done && (
            <button className="wb-cta wb-cta-sm" onClick={step.action.onClick}>
              {step.action.label}
            </button>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <Modal onClose={onClose} className="getting-started-modal" ariaLabel="Getting Started">
      <div className="gs-head">
        <div>
          <div className="gs-title">Getting Started</div>
          <div className="gs-subtitle">
            {completed} of {steps.length} done
          </div>
        </div>
        <button className="gs-close" onClick={onClose} title="Close" aria-label="Close">
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="gs-progress">
        <div
          className="gs-progress-fill"
          style={{ width: `${(completed / steps.length) * 100}%` }}
        />
      </div>

      <div className="gs-section-label">Your first verified turn</div>
      {renderSteps(firstSteps)}
      <div className="gs-section-label">Optional next steps</div>
      {renderSteps(staySteps)}

      <div className="gs-foot">
        <p className="gs-hint">
          This guide lives under the <strong>?</strong> icon in the topbar. Come back anytime.
        </p>
        <button onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}
