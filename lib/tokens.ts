import { SignJWT, jwtVerify } from "jose";

const baseSecret = process.env.SESSION_SECRET || "development-only-secret-change-me-32chars";
const consentKey = new TextEncoder().encode(baseSecret + ":consent-v1");
const unsubscribeKey = new TextEncoder().encode(baseSecret + ":unsubscribe-v1");

export type ConsentToken = { purpose: "consent"; contactId: string; campaignId: string | null; channel: "EMAIL" | "SMS" };
export async function createConsentToken(data: Omit<ConsentToken, "purpose">) {
  return new SignJWT({ ...data, purpose: "consent" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("30d").sign(consentKey);
}
export async function verifyConsentToken(token: string): Promise<ConsentToken | null> {
  try {
    const { payload } = await jwtVerify(token, consentKey);
    if (payload.purpose !== "consent" || typeof payload.contactId !== "string" || !["EMAIL", "SMS"].includes(String(payload.channel))) return null;
    return { purpose: "consent", contactId: payload.contactId, campaignId: typeof payload.campaignId === "string" ? payload.campaignId : null, channel: payload.channel as "EMAIL" | "SMS" };
  } catch { return null; }
}
export async function createUnsubscribeToken(contactId: string, channel: "EMAIL" | "SMS") {
  return new SignJWT({ purpose: "unsubscribe", contactId, channel }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("5y").sign(unsubscribeKey);
}
export async function verifyUnsubscribeToken(token: string) {
  try {
    const { payload } = await jwtVerify(token, unsubscribeKey);
    if (payload.purpose !== "unsubscribe" || typeof payload.contactId !== "string" || !["EMAIL", "SMS"].includes(String(payload.channel))) return null;
    return { contactId: payload.contactId, channel: payload.channel as "EMAIL" | "SMS" };
  } catch { return null; }
}

export async function createTrackingToken(input: { event: "CLICK" | "OPEN"; campaignId: string; contactId: string; destination?: string }) {
  const key = new TextEncoder().encode(baseSecret + ":tracking-v1");
  return new SignJWT({ purpose: "tracking", ...input }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("90d").sign(key);
}
export async function verifyTrackingToken(token: string) {
  const key = new TextEncoder().encode(baseSecret + ":tracking-v1");
  try {
    const { payload } = await jwtVerify(token, key);
    if (payload.purpose !== "tracking" || !["OPEN", "CLICK"].includes(String(payload.event)) || typeof payload.campaignId !== "string" || typeof payload.contactId !== "string") return null;
    if (payload.event === "CLICK" && typeof payload.destination !== "string") return null;
    return { event: payload.event as "OPEN" | "CLICK", campaignId: payload.campaignId, contactId: payload.contactId, destination: typeof payload.destination === "string" ? payload.destination : undefined };
  } catch { return null; }
}
