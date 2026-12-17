import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
export async function GET() {
  if (!(await getSession())) return new NextResponse("Unauthorized", { status: 401 });
  const contacts = await prisma.contact.findMany({ include: { listMemberships: { include: { list: true } } }, orderBy: { createdAt: "desc" }, take: 50_000 });
  const fields = ["email","phone","firstName","lastName","source","legalBasis","status","optedInAt","optInProofRef","tags","lists","createdAt"] as const;
  const cell = (v: unknown) => { let text = Array.isArray(v) ? v.join("|") : v instanceof Date ? v.toISOString() : String(v ?? ""); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"','""')}"`; };
  const rows = [fields.join(","), ...contacts.map((c: {email:string|null;phone:string|null;firstName:string|null;lastName:string|null;source:string;legalBasis:string;status:string;optedInAt:Date|null;optInProofRef:string|null;tags:string[];listMemberships:Array<{list:{name:string}}>;createdAt:Date}) => [c.email,c.phone,c.firstName,c.lastName,c.source,c.legalBasis,c.status,c.optedInAt,c.optInProofRef,c.tags,c.listMemberships.map((x: {list:{name:string}})=>x.list.name),c.createdAt].map(cell).join(","))];
  return new NextResponse(`\uFEFF${rows.join("\r\n")}`, { headers: { "Content-Type":"text/csv; charset=utf-8", "Content-Disposition":"attachment; filename=prospectassur-contacts.csv", "Cache-Control":"no-store" } });
}
