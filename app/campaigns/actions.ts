"use server";
import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireManager } from "@/lib/authz";
import { launchCampaignSafely } from "@/lib/sending/launch";

export async function saveTemplate(formData: FormData) {
  const session = await requireManager();
  const data = z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(100), subject: z.string().trim().min(2).max(200), html: z.string().min(1).max(100_000), plainText: z.string().trim().min(1).max(50_000) }).safeParse(Object.fromEntries(formData));
  if (!data.success) redirect("/templates?error=validation");
  const values = { name: data.data.name, subject: data.data.subject, html: data.data.html, plainText: data.data.plainText };
  const template = data.data.id ? await prisma.emailTemplate.update({ where: { id: data.data.id }, data: values }) : await prisma.emailTemplate.create({ data: values });
  await prisma.auditLog.create({ data: { userId: session.userId, action: data.data.id ? "template.update" : "template.create", entity: "email_template", entityId: template.id } });
  revalidatePath("/templates"); redirect("/templates?saved=1");
}

export async function createCampaign(formData: FormData) {
  const session = await requireManager();
  const parsed = z.object({ name: z.string().trim().min(2).max(120), channel: z.enum(["EMAIL", "SMS"]), subject: z.string().max(200).optional(), content: z.string().max(50_000).optional(), listId: z.string().optional(), segmentId: z.string().optional(), templateId: z.string().optional(), senderId: z.string().optional(), smsProviderId: z.string().optional(), smsSenderId: z.string().optional(), schedule: z.string().optional() }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/campaigns?error=validation");
  const values = parsed.data;
  if (Boolean(values.listId) === Boolean(values.segmentId)) redirect("/campaigns?error=target");
  if (values.channel === "EMAIL" && (!values.templateId || !values.senderId)) redirect("/campaigns?error=email-config");
  if (values.channel === "SMS" && (!values.content?.trim() || !values.smsProviderId || !values.smsSenderId)) redirect("/campaigns?error=sms-config");
  const scheduledAt = values.schedule ? new Date(values.schedule) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) redirect("/campaigns?error=schedule");
  const campaign = await prisma.campaign.create({ data: { name: values.name, channel: values.channel, subject: values.subject || null, content: values.content || null, listId: values.listId || null, segmentId: values.segmentId || null, templateId: values.channel === "EMAIL" ? values.templateId : null, senderId: values.channel === "EMAIL" ? values.senderId : null, smsProviderId: values.channel === "SMS" ? values.smsProviderId : null, smsSenderId: values.channel === "SMS" ? values.smsSenderId : null, scheduledAt, status: scheduledAt && scheduledAt > new Date() ? "SCHEDULED" : "DRAFT" } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "campaign.create", entity: "campaign", entityId: campaign.id, metadata: { channel: campaign.channel } } });
  revalidatePath("/campaigns"); redirect(`/campaigns?created=1`);
}

export async function launchCampaign(formData: FormData) {
  const session = await requireManager();
  const id = String(formData.get("campaignId") ?? "");
  if (!id) redirect("/campaigns?error=not-found");
  let queued = 0;
  try { queued = await launchCampaignSafely(id); }
  catch (error) {
    const code = error instanceof Error ? error.message.toLowerCase().replaceAll("_", "-") : "unknown";
    redirect(`/campaigns?error=${encodeURIComponent(code)}`);
  }
  await prisma.auditLog.create({ data: { userId: session.userId, action: "campaign.launch", entity: "campaign", entityId: id, metadata: { queuedRecipients: queued } } });
  revalidatePath("/campaigns"); redirect(`/campaigns?launched=${queued}`);
}

export async function pauseCampaign(formData: FormData) {
  const session = await requireManager(); const id = String(formData.get("campaignId") ?? "");
  if (!id) redirect("/campaigns");
  await prisma.campaign.update({ where: { id }, data: { status: "PAUSED" } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "campaign.pause", entity: "campaign", entityId: id } });
  revalidatePath("/campaigns"); redirect("/campaigns?paused=1");
}
