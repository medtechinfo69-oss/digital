import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import bcrypt from "bcryptjs";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required to seed the database.");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 2, ssl: { rejectUnauthorized: false }, prepareThreshold: 0 } as import("pg").PoolConfig) });
async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL || "admin@prospectassur.local").toLowerCase();
  if (process.env.NODE_ENV === "production" && !process.env.SEED_ADMIN_PASSWORD) throw new Error("SEED_ADMIN_PASSWORD must be set before seeding in production.");
  const password = process.env.SEED_ADMIN_PASSWORD || "ChangeMe-Local-Only-2026!";
  if (password.length < 12) throw new Error("Seed password must be at least 12 characters.");
  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.user.upsert({ where: { email }, update: {}, create: { email, name: "Administrateur", passwordHash, role: "ADMIN" } });
  // Consent text versions are append-only (DB trigger blocks UPDATE/DELETE).
  const existingText = await prisma.consentTextVersion.findUnique({ where: { version: 1 } });
  if (!existingText) await prisma.consentTextVersion.create({ data: { version: 1, informationText: "Je comprends que ce message est envoyé à des fins d’information et n’est pas une sollicitation commerciale abusive.", processingText: "J’accepte que mes informations soient transmises et traitées par Mutuelle Exemple SA, et que je puisse être contacté par téléphone et recevoir des offres par e-mail.", partnerNames: ["Mutuelle Exemple SA"] } });

  const domain = await prisma.sendingDomain.upsert({ where: { domain: "mail.exemple.fr" }, update: {}, create: { domain: "mail.exemple.fr" } });
  const sender = await prisma.senderIdentity.upsert({ where: { email: "bonjour@mail.exemple.fr" }, update: {}, create: { name: "Équipe ProspectAssur", email: "bonjour@mail.exemple.fr", domainId: domain.id } });
  const list = await prisma.contactList.upsert({ where: { name: "Prospects — Démo" }, update: {}, create: { name: "Prospects — Démo", description: "Liste de démonstration — consentement à confirmer avant toute campagne." } });
  const contacts = [
    { email: "lea.martin@example.fr", phone: "+33612000001", firstName: "Léa", lastName: "Martin", status: "UNVERIFIED" },
    { email: "yassine.benali@example.fr", phone: "+33612000002", firstName: "Yassine", lastName: "Benali", status: "UNVERIFIED" },
    { email: "emma.roux@example.fr", phone: "+33612000003", firstName: "Emma", lastName: "Roux", status: "UNVERIFIED" },
    { email: "nicolas.petit@example.fr", phone: "+33612000004", firstName: "Nicolas", lastName: "Petit", status: "UNVERIFIED" },
  ] as const;
  for (const data of contacts) {
    const contact = await prisma.contact.upsert({ where: { email: data.email }, update: {}, create: { ...data, source: "Formulaire de démonstration", legalBasis: "À vérifier avant tout envoi" } });
    await prisma.listMember.upsert({ where: { listId_contactId: { listId: list.id, contactId: contact.id } }, update: {}, create: { listId: list.id, contactId: contact.id } });
  }
  const template = await prisma.emailTemplate.upsert({ where: { id: "demo-template" }, update: {}, create: { id: "demo-template", name: "Bienvenue — démo", subject: "Votre demande d'information", html: "<p>Bonjour {{first_name}}, voici votre espace d'information.</p><p><a href=\"{{unsubscribe_link}}\">Me désinscrire</a></p>", plainText: "Bonjour {{first_name}}, voici votre espace d'information.\n\nDésinscription : {{unsubscribe_link}}" } });
  const campaign = await prisma.campaign.upsert({ where: { id: "demo-campaign" }, update: {}, create: { id: "demo-campaign", name: "Découverte mutuelle — démo", channel: "EMAIL", status: "DRAFT", subject: "Votre demande d'information", templateId: template.id, senderId: sender.id, listId: list.id } });
  const enabled = await prisma.smsProvider.findFirst({ where: { name: "Twilio — non configuré" } });
  if (!enabled) await prisma.smsProvider.create({ data: { name: "Twilio — non configuré", provider: "twilio", enabled: false, senders: { create: { sender: "ProspectAssur", declarationStatus: "PENDING" } } } });
  // The demo remains a draft and unverified contacts are never queued for sending.
  void campaign;
  console.log(`Seed complete. Admin: ${email}. Demo password is read from SEED_ADMIN_PASSWORD.`);
}
main().catch((error) => { console.error(error); process.exit(1); }).finally(() => prisma.$disconnect());
