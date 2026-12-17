"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { resolveCname, resolveTxt } from "node:dns/promises";
import { SESv2Client, GetEmailIdentityCommand } from "@aws-sdk/client-sesv2";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/authz";

export async function addSendingDomain(formData: FormData) {
  const session = await requireAdmin();
  const parsed = z.object({ domain: z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/), returnPath: z.string().max(255).optional() }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/settings?error=domain");
  const record = await prisma.sendingDomain.create({ data: { domain: parsed.data.domain, returnPath: parsed.data.returnPath || null } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "sending_domain.create", entity: "sending_domain", entityId: record.id } });
  revalidatePath("/settings"); redirect("/settings?domain-added=1");
}

export async function addEmailSender(formData: FormData) {
  const session = await requireAdmin();
  const data = z.object({ domainId: z.string().min(1), name: z.string().trim().min(2).max(100), email: z.email().max(254), dailyLimit: z.coerce.number().int().min(1).max(100000) }).safeParse(Object.fromEntries(formData));
  if (!data.success) redirect("/settings?error=sender");
  const domain = await prisma.sendingDomain.findUnique({ where: { id: data.data.domainId } });
  if (!domain || !data.data.email.toLowerCase().endsWith(`@${domain.domain}`)) redirect("/settings?error=sender-domain");
  const record = await prisma.senderIdentity.create({ data: { name: data.data.name, email: data.data.email.toLowerCase(), domainId: domain.id, dailyLimit: data.data.dailyLimit } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "sender.create", entity: "sender_identity", entityId: record.id } });
  revalidatePath("/settings"); redirect("/settings?sender-added=1");
}

export async function checkDomainDns(formData: FormData) {
  const session = await requireAdmin(); const id = String(formData.get("domainId") ?? ""); const domain = await prisma.sendingDomain.findUnique({ where: { id } });
  if (!domain) redirect("/settings?error=domain");
  let spf: "VERIFIED" | "FAILED" | "UNKNOWN" = "FAILED"; let dmarc: "VERIFIED" | "FAILED" | "UNKNOWN" = "FAILED"; let dkim: "VERIFIED" | "FAILED" | "UNKNOWN" = "UNKNOWN";
  try { const records = await resolveTxt(domain.domain); spf = records.flat().some((x) => /^v=spf1\b/i.test(x.trim())) ? "VERIFIED" : "FAILED"; } catch { spf = "FAILED"; }
  try { const records = await resolveTxt(`_dmarc.${domain.domain}`); dmarc = records.flat().some((x) => /^v=dmarc1\b/i.test(x.trim())) ? "VERIFIED" : "FAILED"; } catch { dmarc = "FAILED"; }
  if (process.env.AWS_REGION) {
    try {
      const ses = new SESv2Client({ region: process.env.AWS_REGION }); const identity = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: domain.domain }));
      const tokens = identity.DkimAttributes?.Tokens ?? [];
      const cnameChecks = await Promise.all(tokens.map(async (value) => { try { const result = await resolveCname(`${value}._domainkey.${domain.domain}`); return result.length > 0; } catch { return false; } }));
      dkim = identity.DkimAttributes?.Status === "SUCCESS" && tokens.length > 0 && cnameChecks.every(Boolean) ? "VERIFIED" : "FAILED";
    } catch { dkim = "FAILED"; }
  }
  await prisma.sendingDomain.update({ where: { id }, data: { spfStatus: spf, dmarcStatus: dmarc, dkimStatus: dkim } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "sending_domain.dns_check", entity: "sending_domain", entityId: id, metadata: { spf, dkim, dmarc } } });
  revalidatePath("/settings"); redirect("/settings?dns-checked=1");
}

export async function addSmsProvider(formData: FormData) {
  const session = await requireAdmin();
  const data = z.object({ provider: z.enum(["twilio", "brevo"]), name: z.string().trim().min(2).max(100), sender: z.string().trim().min(3).max(20) }).safeParse(Object.fromEntries(formData));
  if (!data.success) redirect("/settings?error=sms");
  const exists = await prisma.smsProvider.findFirst({ where: { provider: data.data.provider } });
  if (exists) {
    await prisma.smsSender.create({ data: { providerId: exists.id, sender: data.data.sender, declarationStatus: "PENDING" } });
  } else {
    await prisma.smsProvider.create({ data: { name: data.data.name, provider: data.data.provider, enabled: false, senders: { create: { sender: data.data.sender, declarationStatus: "PENDING" } } } });
  }
  await prisma.auditLog.create({ data: { userId: session.userId, action: "sms_sender.add", entity: "sms_sender", metadata: { provider: data.data.provider } } });
  revalidatePath("/settings"); redirect("/settings?sms-added=1");
}

export async function markSmsDeclared(formData: FormData) {
  const session = await requireAdmin(); const senderId = String(formData.get("senderId") ?? ""); const proof = String(formData.get("declarationProof") ?? "").trim();
  if (!senderId || proof.length < 8) redirect("/settings?error=sms-declaration");
  const smsSender = await prisma.smsSender.findUnique({ where: { id: senderId }, include: { provider: true } });
  if (!smsSender) redirect("/settings?error=sms-declaration");
  const configured = smsSender.provider.provider === "twilio" ? Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) : Boolean(process.env.BREVO_API_KEY);
  if (!configured) redirect("/settings?error=provider");
  await prisma.smsSender.update({ where: { id: senderId }, data: { declarationStatus: "VERIFIED" } });
  await prisma.smsProvider.update({ where: { id: smsSender.providerId }, data: { enabled: true } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "sms_sender.declared", entity: "sms_sender", entityId: senderId, metadata: { declarationProof: proof.slice(0, 150) } } });
  revalidatePath("/settings"); redirect("/settings?sms-verified=1");
}

export async function createConsentVersion(formData: FormData) {
  const session = await requireAdmin();
  const parsed = z.object({ informationText: z.string().trim().min(20).max(3000), processingText: z.string().trim().min(30).max(3000), partnerNames: z.string().trim().min(2).max(500) }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/settings?error=consent-version");
  const partners = parsed.data.partnerNames.split(",").map((x) => x.trim()).filter(Boolean);
  if (!partners.length || partners.length > 30) redirect("/settings?error=consent-version");
  const latest = await prisma.consentTextVersion.findFirst({ orderBy: { version: "desc" }, select: { version: true } });
  const version = await prisma.consentTextVersion.create({ data: { version: (latest?.version ?? 0) + 1, informationText: parsed.data.informationText, processingText: parsed.data.processingText, partnerNames: partners } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "consent_text.create_version", entity: "consent_text_version", entityId: version.id, metadata: { version: version.version } } });
  revalidatePath("/settings"); revalidatePath("/consent"); redirect("/settings?consent-version-added=1");
}

export async function createWorkspaceUser(formData: FormData) {
  const session = await requireAdmin();
  const parsed = z.object({ name: z.string().trim().min(2).max(100), email: z.email().max(254), password: z.string().min(14).max(128), role: z.enum(["ADMIN", "MANAGER", "VIEWER"]) }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/settings?error=user");
  const bcrypt = await import("bcryptjs");
  const user = await prisma.user.create({ data: { name: parsed.data.name, email: parsed.data.email.toLowerCase(), passwordHash: await bcrypt.default.hash(parsed.data.password, 12), role: parsed.data.role } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "user.create", entity: "user", entityId: user.id, metadata: { role: user.role } } });
  revalidatePath("/settings"); redirect("/settings?user-added=1");
}
