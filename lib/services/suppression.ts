import { prisma } from "@/lib/prisma";

export async function isSuppressed(contact: { id: string; email?: string | null; phone?: string | null }, channel: "EMAIL" | "SMS") {
  const or: Array<Record<string, unknown>> = [{ contactId: contact.id }];
  if (channel === "EMAIL" && contact.email) or.push({ email: { equals: contact.email, mode: "insensitive" } });
  if (channel === "SMS" && contact.phone) or.push({ phone: contact.phone });
  return Boolean(await prisma.suppression.findFirst({ where: { OR: or } }));
}

export async function addSuppression(input: { contactId?: string | null; email?: string | null; phone?: string | null; reason: "UNSUBSCRIBE" | "COMPLAINT" | "HARD_BOUNCE" | "SMS_STOP" | "MANUAL"; details?: string }) {
  const normalizedEmail = input.email?.trim().toLowerCase() || null;
  const normalizedPhone = input.phone?.trim() || null;
  const existing = await prisma.suppression.findFirst({ where: { OR: [
    ...(input.contactId ? [{ contactId: input.contactId }] : []),
    ...(normalizedEmail ? [{ email: normalizedEmail }] : []),
    ...(normalizedPhone ? [{ phone: normalizedPhone }] : []),
  ] } });
  if (existing) return existing;
  return prisma.suppression.create({ data: { contactId: input.contactId ?? null, email: normalizedEmail, phone: normalizedPhone, reason: input.reason, details: input.details } });
}
