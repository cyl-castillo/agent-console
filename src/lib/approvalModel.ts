/// The model an engine reported with a permission request, as the ledger
/// keeps it on `approval_request` (`model`, `contextWindow`), and how the
/// Turns views say it next to the decision that answered the request.
///
/// It is the engine's claim, recorded as it came. Claude reports it from
/// 2.1.345 on; Codex and OpenCode report none, and then nothing is shown.

export interface ReportedModel {
  model?: string;
  contextWindow?: number;
}

/// Same alphabet and length the ledger accepts when it records the id
/// (`is_model_id` in `testigo_service.rs`). A ledger written by something
/// else is not trusted to have kept to it.
const MODEL_ID = /^[A-Za-z0-9._:/@[\]-]{1,128}$/;
/// `CONTEXT_WINDOW_MAX` there.
const CONTEXT_WINDOW_MAX = 100_000_000;

/// What a request's payload says about the model asking, or null when it
/// says nothing usable.
export function reportedModel(payload: Record<string, unknown>): ReportedModel | null {
  const out: ReportedModel = {};
  if (typeof payload.model === "string" && MODEL_ID.test(payload.model)) out.model = payload.model;
  const w = payload.contextWindow;
  if (typeof w === "number" && Number.isInteger(w) && w > 0 && w <= CONTEXT_WINDOW_MAX)
    out.contextWindow = w;
  return out.model || out.contextWindow ? out : null;
}

/// 1000000 → "1M", 200000 → "200k"; anything that is not a round number of
/// thousands is written out, so nothing is rounded into a different figure.
function windowLabel(tokens: number): string {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens % 1_000 === 0) return `${tokens / 1_000}k`;
  return tokens.toLocaleString("en-US");
}

/// "asked by claude-opus-5-5[1m] with a 1M context window, as the engine
/// reported", or null when the request reported neither. Whose word it is
/// stays in the sentence: a tooltip does not reach a keyboard or a screen
/// reader.
export function askedByLabel(a: ReportedModel): string | null {
  const win = a.contextWindow ? `a ${windowLabel(a.contextWindow)} context window` : null;
  if (!a.model && !win) return null;
  const what = a.model ? `asked by ${a.model}${win ? ` with ${win}` : ""}` : `asked with ${win}`;
  return `${what}, as the engine reported`;
}

/// The tooltip of that label: which engines say it.
export const ASKED_BY_TITLE =
  "Recorded in the ledger with the permission request. Claude reports it from 2.1.345 on; Codex and OpenCode report none.";
