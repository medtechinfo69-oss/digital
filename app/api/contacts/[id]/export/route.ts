import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession(); if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const contact = await prisma.contact.findUnique({
    where: { id },
    include: {
      listMemberships: { include: { list: true } }, consentProofs: true,
      events: { orderBy: { occurredAt: "desc" }, take: 500 }, suppressions: true,
      campaignRecipients: { include: { campaign: { select: { id: true, name: true, channel: true } } } },
    },
  });
  if (!contact) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "gdpr.export", entity: "contact", entityId: id } });
  return NextResponse.json({ exportedAt: new Date().toISOString(), contact, consentProofs: contact.consentProofs, events: contact.events, suppressions: contact.suppressions, campaignRecipients: contact.campaignRecipients }, { headers: { "Content-Disposition": `attachment; filename="contact-${id}-export.json"`, "Cache-Control": "no-store" } });
}
