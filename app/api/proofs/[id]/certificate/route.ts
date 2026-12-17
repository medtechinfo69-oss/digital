import { NextResponse } from "next/server";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
const plain = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "?");
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  const { id } = await params;
  const proof = await prisma.consentProof.findUnique({ where: { id }, include: { contact: true, campaign: true, textVersion: true } });
  if (!proof) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([595, 842]); let y = 790;
  const line = (value: string, isBold = false, size = 10) => {
    if (y < 55) { page = pdf.addPage([595, 842]); y = 790; }
    const safe = plain(value);
    page.drawText(safe.slice(0, 120), { x: 48, y, size, font: isBold ? bold : regular, color: rgb(0.1, 0.22, 0.19), maxWidth: 495 });
    y -= size + 10;
  };
  page.drawRectangle({ x: 0, y: 820, width: 595, height: 22, color: rgb(0.08, 0.36, 0.29) });
  line("PROSPECTASSUR - CERTIFICAT DE PREUVE DE CONSENTEMENT", true, 14);
  line(`Identifiant de preuve : ${proof.id}`);
  line(`Contact : ${proof.contact.firstName ?? ""} ${proof.contact.lastName ?? ""} | ${proof.contact.email ?? proof.contact.phone ?? "Anonymise"}`);
  line(`Canal : ${proof.channel} | Type distinct : ${proof.consentType}`);
  line(`Version du texte : ${proof.textVersion.version} | Date/heure UTC : ${proof.occurredAt.toISOString()}`);
  line(`Campagne : ${proof.campaign?.name ?? "Lien direct"}`);
  line(`IP capturee : ${proof.ipAddress}`); line(`User-Agent : ${proof.userAgent}`);
  line("Texte exact accepte :", true);
  for (const chunk of proof.textSnapshot.match(/.{1,90}(?:\s|$)/g) ?? [proof.textSnapshot]) line(chunk.trim());
  line("Integrite / chainage :", true); line(`SHA-256 preuve : ${proof.recordHash}`); line(`SHA-256 preuve precedente : ${proof.previousHash ?? "GENESIS"}`);
  line("Ce certificat restitue les elements enregistres. Le hachage permet une verification independante de l'integrite du contenu archive.");
  const bytes = await pdf.save();
  await prisma.auditLog.create({ data: { action: "consent_proof.pdf_export", entity: "consent_proof", entityId: proof.id, userId: session.userId } });
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename=consent-proof-${proof.id}.pdf`, "Cache-Control": "no-store" } });
}
