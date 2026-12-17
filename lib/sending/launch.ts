import { prisma } from "@/lib/prisma";
import { getSendQueue } from "@/lib/queue";
import { isSuppressed } from "@/lib/services/suppression";
import { nextLegalSmsTime } from "@/lib/sending/legal-window";

export async function launchCampaignSafely(id: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id }, include: { list: { include: { members: { include: { contact: true } } } }, segment: true, sender: { include: { domain: true } }, template: true, smsProvider: true, smsSender: true } });
  if (!campaign || (!campaign.list && !campaign.segment)) throw new Error("NOT_FOUND");
  if (!["DRAFT", "SCHEDULED"].includes(campaign.status)) throw new Error("STATE");
  if (campaign.scheduledAt && campaign.scheduledAt > new Date()) throw new Error("FUTURE");
  if (campaign.channel === "EMAIL") {
    if (!campaign.sender?.active || !campaign.template?.plainText.trim()) throw new Error("EMAIL_CONFIG");
    if ([campaign.sender.domain.dkimStatus, campaign.sender.domain.spfStatus, campaign.sender.domain.dmarcStatus].some((s) => s !== "VERIFIED")) throw new Error("DNS");
    if (!process.env.APP_URL || !process.env.AWS_REGION || !process.env.SES_CONFIGURATION_SET || !process.env.SES_SNS_TOPIC_ARN) throw new Error("PROVIDER");
  } else {
    if (!campaign.smsProvider?.enabled || !campaign.smsSender || campaign.smsSender.declarationStatus !== "VERIFIED") throw new Error("SMS_PROVIDER");
    if (campaign.smsProvider.provider.toLowerCase() === "twilio" && (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN)) throw new Error("PROVIDER");
    if (campaign.smsProvider.provider.toLowerCase() === "brevo" && !process.env.BREVO_API_KEY) throw new Error("PROVIDER");
    if (!process.env.SMS_STOP_TEXT || !/\\bSTOP\\b/i.test(process.env.SMS_STOP_TEXT)) throw new Error("SMS_STOP_TEXT");
  }
  type Candidate = { id: string; status: string; email: string | null; phone: string | null };
  let candidates: Candidate[];
  if (campaign.list) candidates = (campaign.list.members as Array<{contact:Candidate}>).map(({contact})=>contact).filter((contact)=>contact.status==="OPTED_IN");
  else {
    const criteria = (campaign.segment?.criteria ?? {}) as {tags?:string[];source?:string|null;status?:string|null;engagementDays?:number|null};
    if (criteria.status && criteria.status !== "OPTED_IN") candidates = [];
    else {
      const cutoff = criteria.engagementDays ? new Date(Date.now() - criteria.engagementDays * 86_400_000) : null;
      candidates = await prisma.contact.findMany({ where: { status: "OPTED_IN", ...(criteria.tags?.length ? { tags: { hasSome: criteria.tags } } : {}), ...(criteria.source ? { source: criteria.source } : {}), ...(cutoff ? { events: { some: { type: { in: ["OPEN", "CLICK"] }, occurredAt: { gte: cutoff } } } } : {}) }, select: { id: true, status: true, email: true, phone: true } });
    }
  }
  const eligible = candidates.filter((contact) => campaign.channel === "EMAIL" ? Boolean(contact.email) : Boolean(contact.phone));
  const safe = [];
  for (const contact of eligible) if (!(await isSuppressed(contact, campaign.channel))) safe.push(contact);
  if (!safe.length) throw new Error("NO_ELIGIBLE");
  await prisma.campaign.update({ where: { id }, data: { status: "SENDING" } });
  await prisma.campaignRecipient.createMany({ data: safe.map((contact) => ({ campaignId: id, contactId: contact.id, channel: campaign.channel, status: "QUEUED" })), skipDuplicates: true });
  const recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: id, status: "QUEUED" }, select: { id: true } });
  try {
    const queue = getSendQueue();
    const smsDelay = campaign.channel === "SMS" ? Math.max(0, nextLegalSmsTime().getTime() - Date.now()) : 0;
    await queue.addBulk(recipients.map(({ id: recipientId }: {id:string}) => ({ name: "deliver-recipient", data: { recipientId }, opts: { jobId: `campaign-recipient-${recipientId}`, delay: smsDelay } })));
  } catch {
    await prisma.campaign.update({ where: { id }, data: { status: "PAUSED" } });
    await prisma.alert.create({ data: { title: "Échec de mise en file", message: `La campagne ${campaign.name} a été mise en pause. Vérifiez Redis et les workers.`, level: "CRITICAL" } });
    throw new Error("QUEUE");
  }
  return recipients.length;
}
