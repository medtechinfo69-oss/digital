import { Worker, DelayedError, type Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { getRedis } from "@/lib/queue";
import { consumeRateLimit } from "@/lib/rate-limit";
import { isSuppressed } from "@/lib/services/suppression";
import { sendEligibility } from "@/lib/sending/eligibility";
import { nextLegalSmsTime, isLegalSmsTime } from "@/lib/sending/legal-window";
import { getEmailProvider } from "@/lib/providers/email";
import { getSmsProvider } from "@/lib/providers/sms";
import { createConsentToken, createUnsubscribeToken, createTrackingToken } from "@/lib/tokens";

const APP_URL = process.env.APP_URL?.replace(/\/$/, "");
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
function render(template: string, values: Record<string, string>) { return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, key: string) => values[key.toLowerCase()] ?? ""); }
function recipientDomain(email: string) { return email.split("@")[1]?.toLowerCase() ?? "unknown"; }

async function getDomainSlot(domain: string, limit: number) {
  if (!process.env.REDIS_URL) return consumeRateLimit(`domain-rate:${domain}`, limit, 60);
  const redis = getRedis(); const bucket = Math.floor(Date.now() / 60_000); const key = `pa:domain-rate:${domain}:${bucket}`;
  const count = await redis.incr(key); if (count === 1) await redis.expire(key, 90);
  return count <= limit;
}
async function delayDomainJob(job: Job, token: string | undefined) {
  const delay = 60_000 - (Date.now() % 60_000) + Math.floor(Math.random() * 500);
  await job.moveToDelayed(Date.now() + delay, token);
  throw new DelayedError();
}

async function trackLinks(html: string, campaignId: string, contactId: string) {
  if (!APP_URL) return html;
  const href = /href=(['"])(https:\/\/[^'"]+)\1/gi;
  const replacements: Array<{ original: string; tracked: string }> = [];
  for (const match of html.matchAll(href)) {
    const original = match[2];
    if (!original || original.startsWith(`${APP_URL}/api/unsubscribe`) || original.startsWith(`${APP_URL}/consent/`)) continue;
    const token = await createTrackingToken({ event: "CLICK", campaignId, contactId, destination: original });
    replacements.push({ original, tracked: `${APP_URL}/api/t/${token}` });
  }
  for (const item of replacements) html = html.replace(item.original, item.tracked);
  return html;
}

export async function processCampaignRecipient(job: Job<{ recipientId: string }>, token?: string) {
  const recipient = await prisma.campaignRecipient.findUnique({ where: { id: job.data.recipientId }, include: { contact: true, campaign: { include: { sender: { include: { domain: true } }, template: true, smsProvider: true, smsSender: true } } } });
  if (!recipient || recipient.status !== "QUEUED") return { skipped: "already_processed" };
  const { contact, campaign } = recipient;
  if (campaign.status !== "SENDING") return { skipped: "campaign_not_sending" };
  const destination = campaign.channel === "EMAIL" ? contact.email : contact.phone;
  const suppressed = await isSuppressed(contact, campaign.channel);
  const allowed = sendEligibility({ contactStatus: contact.status, campaignStatus: campaign.status, channel: campaign.channel, suppressed, destination });
  if (!allowed.allowed) {
    await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "FAILED", errorCode: allowed.reason } });
    await prisma.event.create({ data: { type: "REJECT", channel: campaign.channel, campaignId: campaign.id, contactId: contact.id, metadata: { reason: allowed.reason } } });
    return { skipped: allowed.reason };
  }
  if (!APP_URL || (process.env.NODE_ENV === "production" && !APP_URL.startsWith("https://"))) throw new Error("APP_URL must be the HTTPS public application URL.");

  if (campaign.channel === "EMAIL") {
    if (!campaign.template || !campaign.template.plainText.trim()) throw new Error("Email campaign requires both HTML and plain-text template content.");
    if (!campaign.sender?.active) throw new Error("No active verified email sender is configured.");
    if ([campaign.sender.domain.dkimStatus, campaign.sender.domain.spfStatus, campaign.sender.domain.dmarcStatus].some((status) => status !== "VERIFIED")) throw new Error("DKIM, SPF, and DMARC must all be verified before sending.");
    if (!process.env.SES_CONFIGURATION_SET || !process.env.SES_SNS_TOPIC_ARN) throw new Error("SES configuration set and verified SNS topic are required.");
    if (!contact.email) throw new Error("Recipient email address is missing.");
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    const sentToday = await prisma.event.count({ where: { type: "SEND", sender: campaign.sender.email, occurredAt: { gte: today } } });
    const warmupAgeDays = Math.max(0, Math.floor((Date.now() - (campaign.sender.warmupStartedAt?.getTime() ?? campaign.sender.createdAt.getTime())) / 86_400_000));
    const rampLimit = campaign.sender.warmupEnabled ? Math.floor(campaign.sender.warmupBase * Math.pow(campaign.sender.warmupMultiplier, warmupAgeDays)) : campaign.sender.dailyLimit;
    const effectiveDailyLimit = Math.min(campaign.sender.dailyLimit, Math.max(campaign.sender.warmupBase, rampLimit));
    if (sentToday >= effectiveDailyLimit) {
      const nextDay = new Date(); nextDay.setUTCHours(24, 0, 0, 0);
      await job.moveToDelayed(nextDay.getTime(), token); throw new DelayedError();
    }
    const domain = recipientDomain(contact.email);
    if (!(await getDomainSlot(`sender:${campaign.sender.email.toLowerCase()}`, Math.max(1, Number(process.env.SENDER_PER_MINUTE ?? 40))))) return delayDomainJob(job, token);
    const domainLimit = Math.max(1, Number(process.env.RECIPIENT_DOMAIN_PER_MINUTE ?? 50));
    if (!(await getDomainSlot(domain, domainLimit))) return delayDomainJob(job, token);
    const consent = await createConsentToken({ contactId: contact.id, campaignId: campaign.id, channel: "EMAIL" });
    const unsub = await createUnsubscribeToken(contact.id, "EMAIL");
    const consentLink = `${APP_URL}/consent/${consent}`;
    const unsubscribeUrl = `${APP_URL}/api/unsubscribe?token=${encodeURIComponent(unsub)}`;
    const values = { first_name: escapeHtml(contact.firstName ?? ""), last_name: escapeHtml(contact.lastName ?? ""), consent_link: consentLink, unsubscribe_link: unsubscribeUrl };
    let html = render(campaign.template.html, values);
    let text = render(campaign.template.plainText, values);
    if (!html.includes(unsubscribeUrl)) html += `<hr><p style="font-size:12px;color:#667">Pour ne plus recevoir ces messages, <a href="${escapeHtml(unsubscribeUrl)}">désinscrivez-vous ici</a>.</p>`;
    if (!text.includes(unsubscribeUrl)) text += `\n\nDésinscription en un clic : ${unsubscribeUrl}`;
    html = await trackLinks(html, campaign.id, contact.id);
    const openToken = await createTrackingToken({ event: "OPEN", campaignId: campaign.id, contactId: contact.id });
    html += `<img src="${APP_URL}/api/t/${openToken}" width="1" height="1" alt="" style="display:none!important;width:1px;height:1px"/>`;
    const result = await getEmailProvider().send({ to: contact.email, from: campaign.sender.email, subject: render(campaign.subject ?? campaign.template.subject, values), html, text, unsubscribeUrl, campaignId: campaign.id, recipientId: recipient.id });
    await prisma.$transaction([
      prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "SENT", providerId: result.id, sentAt: new Date(), errorCode: null } }),
      prisma.event.create({ data: { type: "SEND", channel: "EMAIL", campaignId: campaign.id, contactId: contact.id, sender: campaign.sender.email, recipientDomain: domain, metadata: { messageId: result.id } } }),
    ]);
    return { sent: true, providerId: result.id };
  }

  if (!contact.phone || !campaign.smsSender || !campaign.smsProvider?.enabled) throw new Error("SMS sender or provider is not configured and enabled.");
  if (!isLegalSmsTime()) {
    const due = nextLegalSmsTime();
    await job.moveToDelayed(due.getTime(), token); throw new DelayedError();
  }
  const smsDomain = `phone:${contact.phone.slice(0, 4)}`;
  if (!(await getDomainSlot(smsDomain, Math.max(1, Number(process.env.SMS_PER_MINUTE ?? 30))))) return delayDomainJob(job, token);
  const consent = await createConsentToken({ contactId: contact.id, campaignId: campaign.id, channel: "SMS" });
  const shortLink = `${APP_URL}/consent/${consent}`;
  let body = (campaign.content ?? "").replace(/\{\{\s*first_name\s*\}\}/gi, contact.firstName ?? "").replace(/\{\{\s*consent_link\s*\}\}/gi, shortLink);
  if (!body.includes(shortLink)) body = `${body.trim()} ${shortLink}`.trim();
  const stopText = (process.env.SMS_STOP_TEXT || "STOP au 36xxx").trim();
  if (!/\bSTOP\b/i.test(body)) body = `${body} ${stopText}`;
  const smsResult = await getSmsProvider(campaign.smsProvider.provider).send({ to: contact.phone, from: campaign.smsSender.sender, body });
  await prisma.$transaction([
    prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "SENT", providerId: smsResult.id, sentAt: new Date() } }),
    prisma.event.create({ data: { type: "SEND", channel: "SMS", campaignId: campaign.id, contactId: contact.id, sender: campaign.smsSender.sender, recipientDomain: "sms", metadata: { messageId: smsResult.id, characters: body.length } } }),
  ]);
  return { sent: true, providerId: smsResult.id };
}

export function startSendWorker() {
  if (!process.env.REDIS_URL) throw new Error("Set REDIS_URL to start the BullMQ worker.");
  const worker = new Worker("prospectassur-campaign-send", processCampaignRecipient, { connection: getRedis(), concurrency: Number(process.env.SEND_CONCURRENCY ?? 5), limiter: { max: Number(process.env.ESP_PER_MINUTE ?? 60), duration: 60_000 } });
  worker.on("failed", async (job, error) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      await prisma.campaignRecipient.updateMany({ where: { id: job.data.recipientId, status: "QUEUED" }, data: { status: "FAILED", errorCode: error.message.slice(0, 255) } });
    }
  });
  worker.on("error", (error) => console.error("Campaign worker error", error.message));
  return worker;
}
