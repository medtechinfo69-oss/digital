import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { addSuppression } from "@/lib/services/suppression";
import { validateSnsMessage } from "@/lib/webhooks/sns";
import { getSendQueue } from "@/lib/queue";

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord => value && typeof value === "object" ? value as JsonRecord : {};
const text = (value: unknown) => typeof value === "string" ? value : "";

export async function POST(request: NextRequest) {
  let envelope: JsonRecord;
  try { envelope = await request.json() as JsonRecord; } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  try {
    const type = await validateSnsMessage(envelope);
    const expectedTopic = process.env.SES_SNS_TOPIC_ARN;
    if (!expectedTopic || envelope.TopicArn !== expectedTopic) return NextResponse.json({ error: "unexpected_topic" }, { status: 403 });
    if (type === "SubscriptionConfirmation") {
      const url = new URL(text(envelope.SubscribeURL));
      if (url.protocol !== "https:" || !/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)) return NextResponse.json({ error: "invalid_subscription_url" }, { status: 400 });
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return NextResponse.json({ confirmed: response.ok }, { status: response.ok ? 200 : 502 });
    }
    if (type !== "Notification") return NextResponse.json({ ok: true });
    const message = record(JSON.parse(text(envelope.Message) || "{}"));
    const eventType = text(message.eventType ?? message.notificationType).toLowerCase();
    const mail = record(message.mail);
    const destinations = Array.isArray(mail.destination) ? mail.destination.map(text).filter(Boolean) : [];
    const tags = record(mail.tags);
    const campaignId = Array.isArray(tags.campaign_id) ? text(tags.campaign_id[0]) || undefined : undefined;
    const recipientId = Array.isArray(tags.recipient_id) ? text(tags.recipient_id[0]) || undefined : undefined;
    const recipient = recipientId
      ? await prisma.campaignRecipient.findUnique({ where: { id: recipientId }, include: { contact: true } })
      : destinations[0] ? await prisma.campaignRecipient.findFirst({ where: { campaignId, contact: { email: destinations[0].toLowerCase() } }, include: { contact: true } }) : null;
    const campaignIdResolved = campaignId ?? recipient?.campaignId;
    const contactId = recipient?.contactId;
    const sender = text(mail.source) || undefined;
    const recipientDomain = destinations[0]?.split("@")[1]?.toLowerCase();
    const eventPayload = { channel: "EMAIL" as const, campaignId: campaignIdResolved ?? null, contactId: contactId ?? null, sender: sender ?? null, recipientDomain: recipientDomain ?? null, metadata: { sesEventType: eventType, messageId: text(mail.messageId), topicArn: text(envelope.TopicArn) } };
    if (eventType === "delivery") {
      if (recipient) await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "DELIVERED" } });
      await prisma.event.create({ data: { type: "DELIVERY", ...eventPayload } });
    } else if (eventType === "bounce") {
      const bounce = record(message.bounce);
      const hard = text(bounce.bounceType).toLowerCase() === "permanent";
      const bounced = Array.isArray(bounce.bouncedRecipients) ? record(bounce.bouncedRecipients[0]) : {};
      await prisma.event.create({ data: { type: "BOUNCE", ...eventPayload, metadata: { ...eventPayload.metadata, bounceType: hard ? "hard" : "soft", diagnostic: text(bounced.diagnosticCode) } } });
      if (recipient) {
        const softCount = hard ? 0 : await prisma.event.count({ where: { type: "BOUNCE", contactId: recipient.contactId, campaignId: campaignIdResolved } });
        if (hard || softCount >= Number(process.env.SOFT_BOUNCE_MAX ?? 3)) {
          await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "BOUNCED", errorCode: hard ? "HARD_BOUNCE" : "SOFT_BOUNCE_THRESHOLD" } });
          await prisma.contact.update({ where: { id: recipient.contactId }, data: { status: "BOUNCED" } });
          await addSuppression({ contactId: recipient.contactId, email: recipient.contact.email, reason: "HARD_BOUNCE", details: hard ? "SES hard bounce" : "Soft bounce retry threshold reached" });
        } else {
          await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "QUEUED", errorCode: `SOFT_BOUNCE_${softCount}` } });
          await getSendQueue().add("deliver-recipient", { recipientId: recipient.id }, { jobId: `soft-retry-${recipient.id}-${softCount}`, delay: Math.min(6 * 60 * 60_000, 30_000 * 2 ** softCount) });
        }
      }
    } else if (eventType === "complaint") {
      const complaint = record(message.complaint);
      await prisma.event.create({ data: { type: "COMPLAINT", ...eventPayload, metadata: { ...eventPayload.metadata, complaintFeedbackType: text(complaint.complaintFeedbackType) } } });
      if (recipient) {
        await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "COMPLAINED" } });
        await prisma.contact.update({ where: { id: recipient.contactId }, data: { status: "COMPLAINED" } });
        await addSuppression({ contactId: recipient.contactId, email: recipient.contact.email, reason: "COMPLAINT", details: "SES complaint feedback" });
      } else if (destinations[0]) await addSuppression({ email: destinations[0], reason: "COMPLAINT", details: "SES complaint feedback" });
    } else if (["send", "reject", "open", "click"].includes(eventType)) {
      const eventKind = { send: "SEND", reject: "REJECT", open: "OPEN", click: "CLICK" }[eventType] as "SEND" | "REJECT" | "OPEN" | "CLICK";
      await prisma.event.create({ data: { type: eventKind, ...eventPayload } });
      if (eventType === "reject" && recipient) await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "FAILED", errorCode: "SES_REJECT" } });
    }
    if (campaignIdResolved && ["bounce", "complaint"].includes(eventType)) await checkPauseThresholds(campaignIdResolved);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("SES webhook rejected", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "webhook_rejected" }, { status: 400 });
  }
}
async function checkPauseThresholds(campaignId: string) {
  const total = await prisma.campaignRecipient.count({ where: { campaignId } }); if (!total) return;
  const [bounces, complaints] = await Promise.all([prisma.event.count({ where: { campaignId, type: "BOUNCE" } }), prisma.event.count({ where: { campaignId, type: "COMPLAINT" } })]);
  const bounceRate = bounces / total, complaintRate = complaints / total;
  if (bounceRate > Number(process.env.MAX_BOUNCE_RATE ?? 0.05) || complaintRate > Number(process.env.MAX_COMPLAINT_RATE ?? 0.001)) {
    await prisma.campaign.updateMany({ where: { id: campaignId, status: "SENDING" }, data: { status: "PAUSED" } });
    await prisma.alert.create({ data: { title: "Campagne mise en pause automatiquement", message: `Seuil réputation dépassé. Bounce ${(bounceRate * 100).toFixed(2)} %, plaintes ${(complaintRate * 100).toFixed(3)} %.`, level: "CRITICAL" } });
  }
}
