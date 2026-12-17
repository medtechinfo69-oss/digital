"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireManager } from "@/lib/authz";
import { addSuppression } from "@/lib/services/suppression";
export async function addManualSuppression(formData: FormData) {
  const session = await requireManager();
  const parsed = z.object({ email: z.union([z.email(),z.literal("")]).optional(), phone: z.string().regex(/^\+[1-9]\d{7,14}$/).or(z.literal("")).optional(), details: z.string().trim().min(3).max(500) }).safeParse(Object.fromEntries(formData));
  if (!parsed.success || (!parsed.data.email && !parsed.data.phone)) redirect("/suppressions?error=invalid");
  const email=parsed.data.email?.toLowerCase()||null; const phone=parsed.data.phone||null;
  const contact=await prisma.contact.findFirst({where:{OR:[...(email?[{email}]:[]),...(phone?[{phone}]:[])]}});
  await addSuppression({ contactId: contact?.id, email, phone, reason: "MANUAL", details: parsed.data.details });
  if(contact) await prisma.contact.update({where:{id:contact.id},data:{status:"UNSUBSCRIBED"}});
  await prisma.auditLog.create({data:{userId:session.userId,action:"suppression.manual",entity:"suppression",entityId:contact?.id,metadata:{email,phone}}});
  revalidatePath("/suppressions");revalidatePath("/contacts");redirect("/suppressions?added=1");
}
