"use server";

import { z } from "zod";
import * as XLSX from "xlsx";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireManager } from "@/lib/authz";
import { createConsentToken } from "@/lib/tokens";

const importSchema = z.object({ source: z.string().trim().min(2).max(120), legalBasis: z.string().trim().min(5).max(500), listName: z.string().trim().max(100).optional(), emailColumn: z.string().max(100).optional(), phoneColumn: z.string().max(100).optional(), firstNameColumn: z.string().max(100).optional(), lastNameColumn: z.string().max(100).optional() });
const emailSchema = z.email().max(254);
const e164 = /^\+[1-9]\d{7,14}$/;

export async function importContacts(formData: FormData) {
  const session = await requireManager();
  const file = formData.get("file");
  const parsed = importSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success || !(file instanceof File) || file.size === 0 || file.size > 5_000_000) redirect("/contacts?import=invalid");
  const filename = file.name.slice(0, 255);
  const batch = await prisma.importBatch.create({ data: { filename, source: parsed.data.source, legalBasis: parsed.data.legalBasis, status: "PROCESSING" } });
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false, sheets: undefined });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) throw new Error("Fichier vide");
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: false }).slice(0, 25_000);
    if (!rows.length) throw new Error("Aucune ligne à importer");
    const fields = parsed.data;
    const headers = Object.keys(rows[0]);
    const findHeader = (selected: string | undefined, terms: string[]) => selected && headers.includes(selected) ? selected : headers.find((h) => terms.some((t) => h.toLowerCase().includes(t)));
    const emailKey = findHeader(fields.emailColumn, ["email", "e-mail", "courriel"]);
    const phoneKey = findHeader(fields.phoneColumn, ["phone", "mobile", "téléphone", "telephone"]);
    const firstKey = findHeader(fields.firstNameColumn, ["prénom", "prenom", "first"]);
    const lastKey = findHeader(fields.lastNameColumn, ["nom", "last"]);
    if (!emailKey && !phoneKey) throw new Error("Associez au moins une colonne e-mail ou téléphone");
    const seenEmails = new Set<string>(); const seenPhones = new Set<string>();
    let imported = 0, rejected = 0, duplicates = 0;
    const report: Array<{ row: number; reason: string }> = [];
    let targetList = null as null | { id: string };
    if (fields.listName?.trim()) targetList = await prisma.contactList.upsert({ where: { name: fields.listName.trim() }, update: {}, create: { name: fields.listName.trim() } });
    for (const [index, row] of rows.entries()) {
      const emailVal = emailKey ? String(row[emailKey] ?? "").trim().toLowerCase() : "";
      const phoneVal = phoneKey ? String(row[phoneKey] ?? "").trim().replace(/[\s()-]/g, "") : "";
      const email = emailVal || null; const phone = phoneVal || null;
      if (!email && !phone) { rejected++; report.push({ row: index + 2, reason: "Aucun e-mail/téléphone" }); continue; }
      if (email && !emailSchema.safeParse(email).success) { rejected++; report.push({ row: index + 2, reason: "E-mail invalide" }); continue; }
      if (phone && !e164.test(phone)) { rejected++; report.push({ row: index + 2, reason: "Téléphone non conforme au format E.164" }); continue; }
      if ((email && seenEmails.has(email)) || (phone && seenPhones.has(phone))) { duplicates++; report.push({ row: index + 2, reason: "Doublon dans le fichier" }); continue; }
      if (email) seenEmails.add(email); if (phone) seenPhones.add(phone);
      const existing = await prisma.contact.findFirst({ where: { OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])] }, select: { id: true } });
      if (existing) { duplicates++; report.push({ row: index + 2, reason: "Contact déjà présent" }); continue; }
      try {
        const contact = await prisma.contact.create({ data: { email, phone, firstName: firstKey ? String(row[firstKey] ?? "").trim().slice(0, 100) || null : null, lastName: lastKey ? String(row[lastKey] ?? "").trim().slice(0, 100) || null : null, source: fields.source, legalBasis: fields.legalBasis, status: "UNVERIFIED" } });
        if (targetList) await prisma.listMember.create({ data: { listId: targetList.id, contactId: contact.id } });
        imported++;
      } catch { duplicates++; report.push({ row: index + 2, reason: "Conflit de doublon" }); }
    }
    await prisma.importBatch.update({ where: { id: batch.id }, data: { status: "COMPLETED", totalRows: rows.length, importedRows: imported, rejectedRows: rejected, duplicateRows: duplicates, report: report.slice(0, 1000) } });
    await prisma.auditLog.create({ data: { userId: session.userId, action: "contacts.import", entity: "import_batch", entityId: batch.id, metadata: { imported, rejected, duplicates } } });
    revalidatePath("/contacts");
    redirect(`/contacts?imported=${imported}&rejected=${rejected}&duplicates=${duplicates}`);
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    await prisma.importBatch.update({ where: { id: batch.id }, data: { status: "FAILED", report: { error: error instanceof Error ? error.message : "Import échoué" } } });
    redirect("/contacts?import=failed");
  }
}

export async function createContact(formData: FormData) {
  const session = await requireManager();
  const data = z.object({ email: z.union([z.email().max(254), z.literal("")]).optional(), phone: z.string().regex(e164).or(z.literal("")).optional(), firstName: z.string().max(100).optional(), lastName: z.string().max(100).optional(), source: z.string().trim().min(2).max(120), legalBasis: z.string().trim().min(5).max(500) }).safeParse(Object.fromEntries(formData));
  if (!data.success || (!data.data.email && !data.data.phone)) redirect("/contacts?create=invalid");
  await prisma.contact.create({ data: { email: data.data.email?.toLowerCase() || null, phone: data.data.phone || null, firstName: data.data.firstName || null, lastName: data.data.lastName || null, source: data.data.source, legalBasis: data.data.legalBasis, status: "UNVERIFIED" } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "contact.create", entity: "contact" } });
  revalidatePath("/contacts"); redirect("/contacts?created=1");
}

export async function createConsentLink(formData: FormData) {
  const session = await requireManager();
  const contactId = String(formData.get("contactId") ?? "");
  const channel = String(formData.get("channel") ?? "EMAIL");
  if (!contactId || !["EMAIL", "SMS"].includes(channel)) redirect("/contacts?link=invalid");
  const contact = await prisma.contact.findUnique({ where: { id: contactId } });
  if (!contact || (channel === "EMAIL" && !contact.email) || (channel === "SMS" && !contact.phone)) redirect("/contacts?link=invalid");
  const token = await createConsentToken({ contactId, campaignId: null, channel: channel as "EMAIL" | "SMS" });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "consent.link_created", entity: "contact", entityId: contactId, metadata: { channel } } });
  redirect(`/consent/${encodeURIComponent(token)}`);
}

export async function anonymizeContact(formData: FormData) {
  const session = await requireManager();
  const contactId = String(formData.get("contactId") ?? "");
  if (!contactId) redirect("/contacts");
  await prisma.contact.update({ where: { id: contactId }, data: { email: null, phone: null, firstName: null, lastName: null, tags: [], status: "UNVERIFIED", optedInAt: null } });
  await prisma.auditLog.create({ data: { userId: session.userId, action: "contact.anonymize", entity: "contact", entityId: contactId } });
  revalidatePath("/contacts"); redirect("/contacts?anonymized=1");
}
