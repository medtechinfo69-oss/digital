import { prisma } from "@/lib/prisma";
import { launchCampaignSafely } from "@/lib/sending/launch";
let running = false;
async function run() {
  if (running) return; running = true;
  try {
    const due = await prisma.campaign.findMany({ where: { status: "SCHEDULED", scheduledAt: { lte: new Date() } }, select: { id: true }, take: 25, orderBy: { scheduledAt: "asc" } });
    for (const campaign of due) {
      try { await launchCampaignSafely(campaign.id); }
      catch (error) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: "SCHEDULED" }, data: { status: "PAUSED" } });
        await prisma.alert.create({ data: { title: "Campagne planifiée mise en pause", message: `Impossible de lancer la campagne ${campaign.id}: ${error instanceof Error ? error.message : "erreur inconnue"}`, level: "CRITICAL" } });
      }
    }
  } finally { running = false; }
}
const timer = setInterval(() => { void run().catch((e) => console.error("scheduler", e)); }, 30_000);
void run();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, async () => { clearInterval(timer); await prisma.$disconnect(); process.exit(0); });
console.log("ProspectAssur campaign scheduler started.");
