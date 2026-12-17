"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { verifyConsentToken } from "@/lib/tokens";
import { recordConsentPair } from "@/lib/services/consent";
import { consumeRateLimit, rateKey } from "@/lib/rate-limit";

export async function submitConsent(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const parsed = z.object({ information: z.literal("on"), processing: z.literal("on"), textVersionId: z.string().min(1) }).safeParse({ information: formData.get("information"), processing: formData.get("processing"), textVersionId: formData.get("textVersionId") });
  const claims = await verifyConsentToken(token);
  const requestHeaders = await headers();
  const ip = requestHeaders.get("x-vercel-forwarded-for") ?? requestHeaders.get("x-forwarded-for")?.split(",")[0] ?? "unknown";
  const [ipAllowed, tokenAllowed] = await Promise.all([consumeRateLimit(rateKey("consent-ip", ip), 20, 60), consumeRateLimit(rateKey("consent-token", token), 8, 86400)]);
  if (!ipAllowed || !tokenAllowed) redirect(`/consent/${encodeURIComponent(token)}?error=rate`);
  if (!claims || !parsed.success) redirect(`/consent/${encodeURIComponent(token)}?error=required`);
  const [contact, version] = await Promise.all([
    prisma.contact.findUnique({ where: { id: claims.contactId } }),
    prisma.consentTextVersion.findUnique({ where: { id: parsed.data.textVersionId } }),
  ]);
  if (!contact || !version) redirect(`/consent/${encodeURIComponent(token)}?error=expired`);
  const rawIp = requestHeaders.get("x-vercel-forwarded-for") ?? requestHeaders.get("x-forwarded-for")?.split(",")[0] ?? requestHeaders.get("x-real-ip") ?? "unknown";
  const ipAddress = rawIp.trim().slice(0, 64);
  const userAgent = (requestHeaders.get("user-agent") ?? "unknown").slice(0, 1000);
  await recordConsentPair({ contactId: contact.id, campaignId: claims.campaignId, channel: claims.channel, textVersionId: version.id, informationText: version.informationText, processingText: version.processingText, ipAddress, userAgent, tokenUsed: token });
  redirect(`/consent/${encodeURIComponent(token)}?done=1`);
}

export async function requestQuote(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const claims = await verifyConsentToken(token);
  if (!claims) redirect("/consent/expired");
  const contact = await prisma.contact.findUnique({ where: { id: claims.contactId } });
  if (!contact || contact.status !== "OPTED_IN") redirect(`/consent/${encodeURIComponent(token)}`);
  await prisma.event.create({ data: { type: "CLICK", channel: claims.channel, campaignId: claims.campaignId, contactId: contact.id, metadata: { kind: "QUOTE_REQUEST", requestedAt: new Date().toISOString() } } });
  redirect(`/consent/${encodeURIComponent(token)}?done=1&quote=1`);
}
