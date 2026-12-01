import type { TestigoVerifyReport } from "../types/domain";

/// The seq where verification stopped because a newer Agent Console wrote a
/// line this build cannot read — or null when the chain is fine or broken for
/// any other reason. That is not tampering, and the way out is an update, so
/// the UI says it in words instead of "chain broken".
export function unreadableNewerFormatSeq(report: TestigoVerifyReport | null): number | null {
  if (!report || report.ok || report.newerSchemaAtSeq == null) return null;
  return report.brokenAtSeq === report.newerSchemaAtSeq ? report.newerSchemaAtSeq : null;
}
