/// The keyboard shortcuts, as Ctrl+/ shows them. One table so the dialog
/// cannot drift from the code: a row marked `global` is handled by
/// `useKeyboardShortcuts`, and `shortcuts.test.ts` fails when a global row has
/// no binding or a binding has no row. The other rows belong to the component
/// that owns the key (the prompt, the approval dialog, the terminal, voice).
export interface ShortcutRow {
  keys: string;
  label: string;
  /// Handled by the global handler, from anywhere outside the terminal.
  global?: true;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Navigation",
    rows: [
      { keys: "Ctrl+1", label: "Sessions: the conversation and its terminal", global: true },
      { keys: "Ctrl+2", label: "Sessions: Changes", global: true },
      { keys: "Ctrl+3", label: "Sessions: Preview", global: true },
      { keys: "Ctrl+B", label: "Toggle the list pane", global: true },
      { keys: "Ctrl+J", label: "Toggle the side panel", global: true },
      { keys: "Ctrl+`", label: "Toggle the terminal under the conversation", global: true },
      { keys: "Ctrl+Shift+F", label: "Focus mode: the terminal alone", global: true },
      { keys: "Ctrl+P", label: "Open the command palette", global: true },
      { keys: "Ctrl+/", label: "Show keyboard shortcuts", global: true },
    ],
  },
  {
    title: "Sessions",
    rows: [
      {
        keys: "Ctrl+T",
        label: "New session: choose agent, model and folder (Enter starts with the last used)",
        global: true,
      },
      { keys: "Ctrl+Tab", label: "Next live session", global: true },
      { keys: "Ctrl+Shift+Tab", label: "Previous live session", global: true },
      { keys: "Ctrl+]", label: "Next live session", global: true },
      { keys: "Ctrl+[", label: "Previous live session", global: true },
      { keys: "Ctrl+W", label: "Close the active session", global: true },
      { keys: "/", label: "Filter the session list (with a row focused)" },
      { keys: "↑ / ↓", label: "Move between sessions in the list" },
      { keys: "F2", label: "Rename the focused session" },
    ],
  },
  {
    title: "Prompt",
    rows: [
      { keys: "Ctrl+K", label: "Put the cursor in the prompt", global: true },
      { keys: "Ctrl+E", label: "The same, from outside a text field", global: true },
      { keys: "Enter", label: "Send the prompt" },
      { keys: "Ctrl+Enter", label: "Queue the prompt for when the turn ends" },
      { keys: "Shift+Enter", label: "New line in the prompt" },
      { keys: "Ctrl+Shift+V", label: "Toggle voice input on/off" },
      {
        keys: "Ctrl+Space (hold)",
        label: "Push-to-talk: say a command (“mandá”, “sí”, “abrí changes”) or dictate",
      },
      { keys: "🎙 “qué puedo decir”", label: "Voice: list the spoken commands" },
    ],
  },
  {
    title: "Approval dialog",
    rows: [
      { keys: "Ctrl+Enter", label: "Approve once (a dangerous command needs the click)" },
      { keys: "Ctrl+D", label: "Deny" },
      { keys: "Esc", label: "Dismiss without deciding" },
    ],
  },
  {
    title: "Terminal and git",
    rows: [
      { keys: "Ctrl+L", label: "Clear the terminal", global: true },
      { keys: "Ctrl+V", label: "Paste a clipboard image into the agent" },
      { keys: "Ctrl+R", label: "Refresh git changes", global: true },
    ],
  },
];
