import { ASKED_BY_TITLE, askedByLabel, reportedModel } from "../../lib/approvalModel";
import type { ApprovalRequest } from "../../types/domain";

/// The model that is asking, on the card where the request is decided: the
/// same sentence Proof's Turns view says afterwards, from the same two
/// fields the ledger records with the request (`model`, `contextWindow`).
/// The engine's claim, said as such. Nothing is drawn when the request
/// reported neither (Codex, OpenCode, Claude before 2.1.345).
export function AskedBy({ req }: { req: ApprovalRequest }) {
  const reported = reportedModel({ model: req.model, contextWindow: req.contextWindow });
  const label = reported && askedByLabel(reported);
  if (!label) return null;
  return (
    <div className="[overflow-wrap:anywhere]" title={ASKED_BY_TITLE} data-testid="asked-by">
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </div>
  );
}
