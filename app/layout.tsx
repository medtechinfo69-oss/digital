import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ProspectAssur — Confiance & conformité",
  description: "Pilotage des campagnes de prospection avec consentement vérifiable.",
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="fr"><body>{children}</body></html>;
}
