import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyUnsubscribeToken } from "@/lib/tokens";
import { addSuppression } from "@/lib/services/suppression";

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? (await request.formData()).get("token")?.toString() ?? "";
  const claims = await verifyUnsubscribeToken(token);
  if (!claims) return new NextResponse("Invalid unsubscribe token", { status: 400 });
  const contact = await prisma.contact.findUnique({ where: { id: claims.contactId } });
  if (!contact) return new NextResponse("Unsubscribed", { status: 200 });
  await addSuppression({ contactId: contact.id, email: claims.channel === "EMAIL" ? contact.email : null, phone: claims.channel === "SMS" ? contact.phone : null, reason: claims.channel === "EMAIL" ? "UNSUBSCRIBE" : "SMS_STOP", details: "RFC 8058 one-click" });
  await prisma.contact.update({ where: { id: contact.id }, data: { status: claims.channel === "EMAIL" ? "UNSUBSCRIBED" : "SMS_STOPPED" } });
  await prisma.event.create({ data: { type: claims.channel === "EMAIL" ? "UNSUBSCRIBE" : "STOP", channel: claims.channel, contactId: contact.id, metadata: { source: "rfc8058" } } });
  return new NextResponse("Unsubscribed", { status: 200, headers: { "Content-Type": "text/plain" } });
}
