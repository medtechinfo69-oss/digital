export type SendCandidate = { contactStatus: string; campaignStatus: string; channel: "EMAIL" | "SMS"; suppressed: boolean; destination: string | null };
export function sendEligibility(candidate: SendCandidate): { allowed: true } | { allowed: false; reason: string } {
  if (candidate.contactStatus !== "OPTED_IN") return { allowed: false, reason: "CONTACT_NOT_OPTED_IN" };
  if (candidate.suppressed) return { allowed: false, reason: "GLOBAL_SUPPRESSION" };
  if (candidate.campaignStatus !== "SENDING") return { allowed: false, reason: "CAMPAIGN_NOT_ACTIVE" };
  if (!candidate.destination) return { allowed: false, reason: "MISSING_DESTINATION" };
  return { allowed: true };
}
