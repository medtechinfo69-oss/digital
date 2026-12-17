import { signIn } from "@/app/actions";
import { ShieldCheck, LockKeyhole, ArrowRight, Mail, HeartPulse, Check } from "lucide-react";

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <main className="min-h-screen grid lg:grid-cols-[1.03fr_.97fr] bg-white">
    <section className="relative hidden lg:flex flex-col justify-between overflow-hidden bg-[#123e35] px-14 py-12 text-white">
      <div className="absolute -right-32 -top-36 h-[580px] w-[580px] rounded-full border border-white/10"/><div className="absolute -right-12 -top-16 h-[340px] w-[340px] rounded-full border border-white/10"/><div className="absolute -bottom-52 -left-32 h-[480px] w-[480px] rounded-full bg-[#1b5b4d]/50"/>
      <Brand light />
      <div className="relative z-10 max-w-xl pb-12">
        <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-2 text-[11px] font-medium tracking-wide text-[#c5e3d6]"><ShieldCheck size={14}/> L’opt-in au cœur de chaque échange</div>
        <h1 className="text-[46px] font-semibold leading-[1.12] tracking-[-1.7px]">La confiance est<br/>votre meilleur <span className="text-[#a9d7be]">levier.</span></h1>
        <p className="mt-5 max-w-md text-[15px] leading-7 text-[#c0d2cc]">Une plateforme pensée pour des campagnes d’assurance responsables, des preuves de consentement solides et une délivrabilité durable.</p>
        <div className="mt-11 grid grid-cols-3 gap-5 border-t border-white/15 pt-6">
          {[['01','Consentement vérifiable'],['02','Suppression globale'],['03','Envois maîtrisés']].map(([n,t])=><div key={n}><div className="text-[11px] text-[#91bdab]">{n}</div><div className="mt-2 text-[12px] font-medium text-white/90">{t}</div></div>)}
        </div>
      </div>
      <div className="relative z-10 text-[11px] text-white/50">ProspectAssur · Espace sécurisé · © 2026</div>
      <div className="absolute bottom-[27%] right-[13%] grid h-20 w-20 place-items-center rounded-3xl border border-white/15 bg-white/5 text-[#b3d9c5]"><HeartPulse size={34} strokeWidth={1.4}/></div>
    </section>
    <section className="flex min-h-screen flex-col items-center justify-center px-6 py-10">
      <div className="mb-12 lg:hidden"><Brand /></div>
      <div className="w-full max-w-[410px]">
        <div className="mb-9">
          <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[#eaf4ee] text-[#155b4b]"><LockKeyhole size={20}/></div>
          <h2 className="text-[27px] font-semibold tracking-[-.8px]">Bon retour parmi nous</h2>
          <p className="mt-2 text-sm text-[#78857f]">Connectez-vous à votre espace ProspectAssur.</p>
        </div>
        <form action={signIn} className="space-y-5">
          <label className="block"><span className="mb-2 block text-[12px] font-semibold text-[#31433d]">Adresse e-mail</span><span className="relative block"><Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#98a49e]"/><input name="email" type="email" autoComplete="username" required placeholder="vous@entreprise.fr" className="h-12 w-full rounded-xl border border-[#dfe7e1] bg-white pl-10 pr-4 text-sm outline-none transition placeholder:text-[#a9b2ad] focus:border-[#36846b] focus:ring-4 focus:ring-[#e7f3ec]"/></span></label>
          <label className="block"><span className="mb-2 block text-[12px] font-semibold text-[#31433d]">Mot de passe</span><input name="password" type="password" autoComplete="current-password" required placeholder="Votre mot de passe" className="h-12 w-full rounded-xl border border-[#dfe7e1] bg-white px-4 text-sm outline-none transition placeholder:text-[#a9b2ad] focus:border-[#36846b] focus:ring-4 focus:ring-[#e7f3ec]"/></label>
          {error && <div role="alert" className="rounded-xl border border-[#f2d6d0] bg-[#fff6f4] px-4 py-3 text-[12px] text-[#a64738]">E-mail ou mot de passe incorrect. Vérifiez vos identifiants.</div>}
          <button className="group flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#155b4b] font-semibold text-white shadow-[0_5px_12px_rgba(21,91,75,.16)] transition hover:bg-[#10483b] focus:outline-none focus:ring-4 focus:ring-[#d5eade]">Se connecter <ArrowRight size={16} className="transition group-hover:translate-x-0.5"/></button>
        </form>
        <div className="mt-7 flex items-center justify-center gap-2 text-[11px] text-[#829089]"><ShieldCheck size={14} className="text-[#4f9774]"/> Connexion chiffrée et protégée</div>
        <div className="mt-10 border-t border-[#edf0ed] pt-6"><div className="mb-3 text-[10px] font-semibold uppercase tracking-[1px] text-[#94a09a]">Votre espace, en toute confiance</div><div className="grid grid-cols-2 gap-3 text-[11px] text-[#68766f]"><div className="flex items-center gap-2"><Check size={13} className="text-[#4e9874]"/> Accès selon votre rôle</div><div className="flex items-center gap-2"><Check size={13} className="text-[#4e9874]"/> Actions journalisées</div></div></div>
      </div>
      <p className="mt-auto pt-12 text-[10px] text-[#98a49e]">Besoin d’aide ? Contactez votre administrateur.</p>
    </section>
  </main>;
}
function Brand({light=false}:{light?:boolean}){return <div className="flex items-center gap-3"><div className={`grid h-10 w-10 place-items-center rounded-[14px] ${light?'bg-[#d7eee0] text-[#155b4b]':'bg-[#155b4b] text-white'}`}><HeartPulse size={22} strokeWidth={2.1}/></div><div><div className={`text-[16px] font-bold tracking-[-.35px] ${light?'text-white':'text-[#18352e]'}`}>Prospect<span className={light?'text-[#a9d7be]':'text-[#39856b]'}>Assur</span></div><div className={`mt-0.5 text-[9px] font-semibold uppercase tracking-[1.35px] ${light?'text-white/55':'text-[#87958e]'}`}>Confiance & conformité</div></div></div>}
