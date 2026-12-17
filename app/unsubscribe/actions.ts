"use server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { verifyUnsubscribeToken } from "@/lib/tokens";
import { addSuppression } from "@/lib/services/suppression";

export async function unsubscribe(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const claims = await verifyUnsubscribeToken(token);
  if (!claims) redirect("/unsubscribe/invalid");
  const contact = await prisma.contact.findUnique({ where: { id: claims.contactId } });
  if (contact) {
    await addSuppression({ contactId: contact.id, email: claims.channel === "EMAIL" ? contact.email : null, phone: claims.channel === "SMS" ? contact.phone : null, reason: claims.channel === "EMAIL" ? "UNSUBSCRIBE" : "SMS_STOP", details: "Demande publique de désinscription" });
    await prisma.contact.update({ where: { id: contact.id }, data: { status: claims.channel === "EMAIL" ? "UNSUBSCRIBED" : "SMS_STOPPED" } });
    await prisma.event.create({ data: { type: claims.channel === "EMAIL" ? "UNSUBSCRIBE" : "STOP", channel: claims.channel, contactId: contact.id, metadata: { source: "public_unsubscribe" } } });
  }
  redirect("/unsubscribe/success");
}
