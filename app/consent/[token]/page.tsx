import { prisma } from "@/lib/prisma";
import { verifyConsentToken } from "@/lib/tokens";
import { submitConsent, requestQuote } from "@/app/consent/actions";
import { HeartPulse, ShieldCheck, LockKeyhole, CheckCircle2, ArrowRight, Info } from "lucide-react";
import Link from "next/link";

const comparison = [
  { name: "Essentielle", price: "À partir de 39 €/mois", hospital: "100 % BR", dental: "100 % BR", optics: "Forfait annuel" },
  { name: "Équilibre", price: "À partir de 58 €/mois", hospital: "150 % BR", dental: "150 % BR", optics: "Forfait renforcé" },
  { name: "Confort", price: "À partir de 76 €/mois", hospital: "200 % BR", dental: "200 % BR", optics: "Forfait premium" },
];
export default async function ConsentPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; quote?: string; error?: string }> }) {
  const { token } = await params; const query = await searchParams;
  const claims = await verifyConsentToken(token);
  if (!claims) return <StatusPage title="Lien expiré ou invalide" body="Demandez un nouveau lien de validation à votre conseiller."/>;
  const [contact, version, informationProof, processingProof] = await Promise.all([
    prisma.contact.findUnique({ where: { id: claims.contactId }, select: { id: true, firstName: true, status: true } }),
    prisma.consentTextVersion.findFirst({ orderBy: { version: "desc" } }),
    prisma.consentProof.count({ where: { contactId: claims.contactId, consentType: "INFORMATION" } }),
    prisma.consentProof.count({ where: { contactId: claims.contactId, consentType: "PROCESSING_CONTACT" } }),
  ]);
  if (!contact) return <StatusPage title="Lien indisponible" body="Ce lien ne correspond plus à un contact actif."/>;
  const validated = contact.status === "OPTED_IN" && informationProof > 0 && processingProof > 0;
  return <main className="min-h-screen bg-[#f7f9f7] px-4 py-7 text-[#18352e] sm:py-12"><div className="mx-auto max-w-[740px]">
    <header className="mb-8 flex items-center justify-between"><div className="flex items-center gap-2.5"><span className="grid h-10 w-10 place-items-center rounded-[14px] bg-[#155b4b] text-white"><HeartPulse size={21}/></span><span className="text-[16px] font-bold">Prospect<span className="text-[#39856b]">Assur</span></span></div><span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[10px] font-medium text-[#6b7c73]"><LockKeyhole size={12}/> Page sécurisée</span></header>
    <div className="mb-5 rounded-2xl border border-[#e6ece7] bg-white p-5 shadow-sm sm:p-8">
      <div className="mb-4 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[1px] text-[#4c8b6a]"><ShieldCheck size={14}/> Votre choix vous appartient</div>
      <h1 className="text-[25px] font-semibold leading-tight tracking-[-.7px] sm:text-[30px]">{validated ? `Merci${contact.firstName ? `, ${contact.firstName}` : ""}. Votre choix est enregistré.` : "Avant de découvrir votre comparaison"}</h1>
      <p className="mt-3 text-[12px] leading-6 text-[#738078]">Prenez connaissance des informations ci-dessous. Vos consentements sont recueillis séparément. Les deux cases sont facultatives jusqu’à votre décision et décochées par défaut.</p>
      {!validated && version && <form action={submitConsent} className="mt-6 space-y-4">
        <input type="hidden" name="token" value={token}/><input type="hidden" name="textVersionId" value={version.id}/>
        <label className="flex cursor-pointer gap-3 rounded-xl border border-[#e4ebe5] bg-[#fbfcfb] p-4"><input className="mt-0.5 h-4 w-4 accent-[#155b4b]" type="checkbox" name="information" required/><span><span className="block text-[12px] font-semibold text-[#385248]">1. Information</span><span className="mt-1 block text-[11px] leading-5 text-[#738078]">« {version.informationText} »</span></span></label>
        <label className="flex cursor-pointer gap-3 rounded-xl border border-[#e4ebe5] bg-[#fbfcfb] p-4"><input className="mt-0.5 h-4 w-4 accent-[#155b4b]" type="checkbox" name="processing" required/><span><span className="block text-[12px] font-semibold text-[#385248]">2. Consentement au traitement et à la prise de contact</span><span className="mt-1 block text-[11px] leading-5 text-[#738078]">« {version.processingText} »</span></span></label>
        {query.error && <p role="alert" className="text-[11px] text-[#a64d3d]">Les deux cases doivent être cochées pour accéder à la comparaison. Vous pouvez quitter cette page à tout moment.</p>}
        <button className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#155b4b] px-4 text-[12px] font-semibold text-white hover:bg-[#10483b]">Valider mes choix et voir la comparaison <ArrowRight size={15}/></button>
        <p className="text-center text-[9px] leading-4 text-[#9aa59e]">Les deux choix et leur version de texte sont enregistrés séparément avec l’heure UTC, l’empreinte de preuve et les informations techniques nécessaires à la traçabilité.</p>
      </form>}
      {!version && !validated && <div className="mt-5 rounded-lg bg-[#fff8ee] p-3 text-[11px] text-[#966d36]">La page de consentement n’est pas encore configurée. Veuillez réessayer ultérieurement.</div>}
      {validated && <div className="mt-5 flex items-start gap-2 rounded-xl border border-[#cfe8d8] bg-[#f1faf4] p-4 text-[11px] leading-5 text-[#386d4c]"><CheckCircle2 size={16} className="mt-0.5 shrink-0"/>Vos deux consentements ont été enregistrés séparément. Vous pouvez retirer votre consentement à tout moment via le lien de désinscription.</div>}
    </div>
    {validated && <>
      <section className="mb-5 rounded-2xl border border-[#e6ece7] bg-white p-5 shadow-sm sm:p-7"><div className="mb-2 text-[10px] font-semibold uppercase tracking-[1px] text-[#4c8b6a]">Comparaison indicative</div><h2 className="text-[20px] font-semibold tracking-[-.5px]">Des garanties adaptées à vos besoins</h2><p className="mt-2 text-[10px] text-[#87948d]">Exemples de niveaux de garanties, non contractuels. Les tarifs et remboursements définitifs dépendent de votre situation et du devis du partenaire.</p><div className="mt-5 overflow-x-auto"><table className="w-full min-w-[520px] text-left"><thead><tr className="bg-[#f4f8f5] text-[10px] font-semibold text-[#51645a]"><th className="rounded-l-lg px-3 py-3">Formule</th><th className="px-3 py-3">Hospitalisation</th><th className="px-3 py-3">Dentaire</th><th className="px-3 py-3">Optique</th><th className="rounded-r-lg px-3 py-3">Cotisation</th></tr></thead><tbody>{comparison.map((row)=><tr key={row.name} className="border-b border-[#edf1ed] text-[10px] text-[#627169]"><td className="px-3 py-3 font-semibold text-[#315745]">{row.name}</td><td className="px-3 py-3">{row.hospital}</td><td className="px-3 py-3">{row.dental}</td><td className="px-3 py-3">{row.optics}</td><td className="px-3 py-3">{row.price}</td></tr>)}</tbody></table></div><div className="mt-4 flex items-start gap-2 text-[9px] leading-4 text-[#9aa59e]"><Info size={12} className="mt-0.5 shrink-0"/>BR : base de remboursement de la Sécurité sociale. Ces valeurs sont des exemples illustratifs et ne remplacent pas les conditions générales du contrat.</div>
      <div className="mt-6 border-t border-[#eef1ee] pt-5">{query.quote ? <div className="rounded-xl bg-[#edf7f0] p-4 text-[11px] text-[#386d4c]">Votre demande de devis est enregistrée. Un conseiller peut vous recontacter selon vos consentements.</div> : <form action={requestQuote}><input type="hidden" name="token" value={token}/><button className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#d6e5da] bg-[#f5faf6] text-[12px] font-semibold text-[#28664e] hover:bg-[#edf7f0]">Demander un devis <ArrowRight size={15}/></button></form>}</div></section>
    </>}
    <footer className="flex flex-wrap justify-center gap-x-5 gap-y-2 py-3 text-[9px] text-[#98a49e]"><a href="/privacy">Politique de confidentialité</a><a href="mailto:dpo@prospectassur.fr">Contacter le DPO</a><span>ProspectAssur · Vos données, vos choix</span></footer>
  </div></main>;
}
function StatusPage({ title, body }: { title: string; body: string }) { return <main className="grid min-h-screen place-items-center bg-[#f7f9f7] px-5"><div className="max-w-md rounded-2xl border border-[#e6ece7] bg-white p-8 text-center shadow-sm"><span className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl bg-[#eaf4ee] text-[#39856b]"><ShieldCheck size={20}/></span><h1 className="text-[20px] font-semibold">{title}</h1><p className="mt-2 text-[12px] text-[#77857d]">{body}</p><Link href="/" className="mt-5 inline-flex rounded-lg bg-[#155b4b] px-4 py-2 text-[11px] font-semibold text-white">Fermer</Link></div></main>; }
