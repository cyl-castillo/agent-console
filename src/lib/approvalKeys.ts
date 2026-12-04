import type { DecisionTier } from "./decisions";

/// What a key pressed while the approval modal is open does.
export type ApprovalKeyAction = "dismiss" | "deny" | "allow" | "plan-to-terminal" | null;

export interface ApprovalKeyContext {
  key: string;
  /// Ctrl or Cmd held.
  mod: boolean;
  /// The key was pressed with the focus inside the modal.
  inModal: boolean;
  isPlan: boolean;
  /// Null for a plan.
  tier: DecisionTier | null;
  /// The Bash command was assessed as dangerous.
  dangerous: boolean;
  /// The "Always…" rule panel is open.
  rulePanelOpen: boolean;
}

/// The modal's keyboard contract, kept apart from the component so it can be
/// pinned by a test.
///
/// A key only answers the modal when it was pressed inside it: the modal can
/// open over a composer where Ctrl+Enter queues a prompt, and that keystroke
/// must not also approve another session's tool call. Approving by shortcut
/// is never offered for a high-tier request or a dangerous command; those
/// take a deliberate action in the dialog. Denying is always safe.
export function approvalKeyAction(c: ApprovalKeyContext): ApprovalKeyAction {
  if (!c.inModal) return null;
  if (c.isPlan) return c.key === "Escape" ? "plan-to-terminal" : null;
  if (c.key === "Escape") return "dismiss";
  if (!c.mod || c.rulePanelOpen) return null;
  if (c.key === "d" || c.key === "D") return "deny";
  if (c.key === "Enter") return c.dangerous || c.tier === "high" ? null : "allow";
  return null;
}
