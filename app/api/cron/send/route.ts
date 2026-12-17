import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSendQueue } from "@/lib/queue";
import { launchCampaignSafely } from "@/lib/sending/launch";
import { isLegalSmsTime } from "@/lib/sending/legal-window";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Scheduled-campaign activation and QUEUED-recipient sweep. On deployments with
// Redis + external workers this is a no-op safety net; on self-contained
// deployments (no REDIS_URL) it keeps delayed jobs moving. Protected by CRON_SECRET.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const activated: string[] = [];
  const due = await prisma.campaign.findMany({ where: { status: "SCHEDULED", scheduledAt: { lte: new Date() } }, select: { id: true, name: true }, take: 10 });
  for (const campaign of due) {
    try {
      await launchCampaignSafely(campaign.id);
      activated.push(campaign.id);
    } catch (error) {
      await prisma.alert.create({ data: { title: "Campagne planifiée non lancée", message: `${campaign.name}: ${error instanceof Error ? error.message : "erreur inconnue"}`, level: "WARNING" } }).catch(() => {});
    }
  }

  const queued = await prisma.campaignRecipient.findMany({
    where: { status: "QUEUED", campaign: { status: "SENDING" } },
    select: { id: true, channel: true },
    orderBy: { id: "asc" },
    take: 25,
  });
  let swept = 0;
  for (const recipient of queued) {
    if (recipient.channel === "SMS" && !isLegalSmsTime()) continue;
    await getSendQueue().add("deliver-recipient", { recipientId: recipient.id }, { jobId: `sweep-${recipient.id}` }).catch(() => {});
    swept += 1;
  }
  return NextResponse.json({ ok: true, activated: activated.length, swept });
}
