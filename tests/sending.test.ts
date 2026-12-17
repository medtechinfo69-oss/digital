import test from "node:test";
import assert from "node:assert/strict";
import { sendEligibility } from "../lib/sending/eligibility";
import { hashProofRecord } from "../lib/services/consent";
import { isLegalSmsTime, nextLegalSmsTime } from "../lib/sending/legal-window";

test("only an opted-in, unsuppressed recipient in a sending campaign is eligible", () => {
  const base = { contactStatus: "OPTED_IN", campaignStatus: "SENDING", channel: "EMAIL" as const, suppressed: false, destination: "test@example.fr" };
  assert.deepEqual(sendEligibility(base), { allowed: true });
  assert.equal(sendEligibility({ ...base, contactStatus: "UNVERIFIED" }).allowed, false);
  assert.equal(sendEligibility({ ...base, suppressed: true }).allowed, false);
  assert.equal(sendEligibility({ ...base, campaignStatus: "PAUSED" }).allowed, false);
  assert.equal(sendEligibility({ ...base, destination: null }).allowed, false);
});

test("consent proof hashes are canonical and bind the previous hash", () => {
  const a = hashProofRecord({ contactId: "contact", text: "accepted", previousHash: "genesis" });
  const b = hashProofRecord({ previousHash: "genesis", text: "accepted", contactId: "contact" });
  const c = hashProofRecord({ contactId: "contact", text: "accepted", previousHash: "different" });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[a-f0-9]{64}$/);
});

test("SMS sending windows exclude Sundays, French public holidays, and night hours", () => {
  assert.equal(isLegalSmsTime(new Date("2026-12-17T10:00:00Z")), true); // 11:00 Paris
  assert.equal(isLegalSmsTime(new Date("2026-12-20T10:00:00Z")), false); // Sunday
  assert.equal(isLegalSmsTime(new Date("2026-12-25T10:00:00Z")), false); // Christmas
  assert.equal(isLegalSmsTime(new Date("2026-12-17T04:00:00Z")), false); // 05:00 Paris
  const next = nextLegalSmsTime(new Date("2026-12-20T12:00:00Z"));
  assert.equal(isLegalSmsTime(next), true);
});
