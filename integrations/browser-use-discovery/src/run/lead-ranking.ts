import type { NormalizedLead } from "../contracts.ts";
import { inferRemoteBucket } from "../../../../server/shared/listing-prefilter.mjs";

/**
 * Stage 2c (owner decision 2026-12-10): with a "Remote only" profile, a lead
 * that does not say whether it is remote is kept, tagged with this, and
 * ranked after every confirmed-remote lead. On a new row the tag lands in the
 * Tags column; an existing row keeps its Tags (the writer only fills an empty cell).
 */
export const REMOTE_NOT_STATED_TAG = "Remote not stated";

export function isRemoteNotStated(lead: NormalizedLead): boolean {
  return Array.isArray(lead.tags) && lead.tags.includes(REMOTE_NOT_STATED_TAG);
}

/**
 * Tag leads whose remote status is unknown when the profile is remote_only.
 * Tags in place: the run tracks each selected lead by object identity
 * (write fates, backlog promotion ledger), so a copy would lose its record.
 */
export function flagRemoteNotStated(
  leads: NormalizedLead[],
  workMode: unknown,
): NormalizedLead[] {
  if (workMode !== "remote_only") return leads;
  for (const lead of leads) {
    if (isRemoteNotStated(lead)) continue;
    const bucket = inferRemoteBucket({
      remoteBucket: lead.metadata?.remoteBucket,
      location: lead.location,
      title: lead.title,
    });
    if (bucket === "unknown") tagRemoteNotStated(lead);
  }
  return leads;
}

/** Add the "Remote not stated" tag to one lead, in place. */
export function tagRemoteNotStated(lead: NormalizedLead): void {
  if (isRemoteNotStated(lead)) return;
  lead.tags = [...(lead.tags || []), REMOTE_NOT_STATED_TAG];
}

/**
 * The one lead order the run uses to pick what reaches the Sheet: leads
 * flagged "Remote not stated" after the rest, then fit score (unknown fit
 * after every known one), then priority, tag count, company, title. Fresh
 * selection and backlog promotion both rank with it, so a backlog lead can
 * never outrank a better-fitting one on a secondary signal.
 */
export function compareNormalizedLeads(
  left: NormalizedLead,
  right: NormalizedLead,
): number {
  const flagDelta = Number(isRemoteNotStated(left)) - Number(isRemoteNotStated(right));
  if (flagDelta !== 0) return flagDelta;

  const fitDelta = (right.fitScore ?? -1) - (left.fitScore ?? -1);
  if (fitDelta !== 0) return fitDelta;

  const priorityDelta = priorityRank(left.priority) - priorityRank(right.priority);
  if (priorityDelta !== 0) return priorityDelta;

  const tagDelta = (right.tags?.length || 0) - (left.tags?.length || 0);
  if (tagDelta !== 0) return tagDelta;

  const companyDelta = (left.company || "").localeCompare(right.company || "");
  if (companyDelta !== 0) return companyDelta;

  return (left.title || "").localeCompare(right.title || "");
}

function priorityRank(priority: NormalizedLead["priority"]): number {
  return { "🔥": 0, "⚡": 1, "—": 2, "↓": 3, "": 4 }[priority] ?? 4;
}
