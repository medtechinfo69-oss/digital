import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

export function hashProofRecord(record: Record<string, unknown>) {
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

type ProofTransaction = {
  $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  consentProof: {
    findMany: (args: unknown) => Promise<Array<{ id: string; consentType: string }>>;
    findFirst: (args: unknown) => Promise<{ recordHash: string } | null>;
    create: (args: unknown) => Promise<{ id: string; recordHash: string }>;
  };
  contact: { update: (args: unknown) => Promise<unknown> };
};

export async function recordConsentPair(input: {
  contactId: string; campaignId: string | null; channel: "EMAIL" | "SMS"; textVersionId: string;
  informationText: string; processingText: string; ipAddress: string; userAgent: string; tokenUsed: string;
}) {
  return prisma.$transaction(async (rawTx: unknown) => {
    const tx = rawTx as ProofTransaction;
    // Serialize proof appends so two simultaneous checkouts cannot fork the global chain.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(752931104)`;
    const priorForToken = await tx.consentProof.findMany({ where: { contactId: input.contactId, tokenUsed: input.tokenUsed }, select: { id: true, consentType: true } });
    if (priorForToken.some((p) => p.consentType === "INFORMATION") && priorForToken.some((p) => p.consentType === "PROCESSING_CONTACT")) return priorForToken;
    const previous = await tx.consentProof.findFirst({ orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { recordHash: true } });
    let previousHash = previous?.recordHash ?? null;
    const created = [];
    const now = new Date();
    for (const [consentType, textSnapshot] of [["INFORMATION", input.informationText], ["PROCESSING_CONTACT", input.processingText]] as const) {
      const payload = {
        contactId: input.contactId, campaignId: input.campaignId, channel: input.channel,
        consentType, textVersionId: input.textVersionId, textSnapshot, occurredAt: now.toISOString(),
        ipAddress: input.ipAddress, userAgent: input.userAgent, tokenUsed: input.tokenUsed, previousHash,
      };
      const recordHash = hashProofRecord(payload);
      created.push(await tx.consentProof.create({ data: { ...payload, occurredAt: now, consentType, recordHash } }));
      previousHash = recordHash;
    }
    await tx.contact.update({ where: { id: input.contactId }, data: { status: "OPTED_IN", optedInAt: now, optInProofRef: created[1].id } });
    return created;
  }, { isolationLevel: "Serializable" });
}
