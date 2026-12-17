# ProspectAssur

Plateforme de pilotage de campagnes e-mail/SMS pour le secteur assurance, construite autour du consentement explicite, des règles de suppression et d'une délivrabilité légitime.

> **État du projet : étape 1/8** — socle Next.js, authentification par session et rôles, schéma PostgreSQL/Prisma et services locaux. Le tableau de bord visible contient des données de démonstration. Aucune campagne n'est envoyée par ce socle.

## Prérequis

- Node.js 20+
- Docker et Docker Compose
- npm

## Démarrage local

```bash
cp .env.example .env
# Remplacez SESSION_SECRET et le mot de passe de seed avant tout usage partagé.
docker compose up -d
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
npm run dev
```

Ouvrir <http://localhost:3000>. Identifiants locaux par défaut : `admin@prospectassur.local` / `ChangeMe-Local-Only-2026!` (définis par `SEED_ADMIN_EMAIL` et `SEED_ADMIN_PASSWORD` dans `.env`). À remplacer immédiatement; n'utilisez pas ces valeurs en production. Le seed ne lance aucune campagne et les contacts d'exemple sont des données fictives.

## Socle livré

- Next.js App Router, TypeScript, Tailwind CSS et UI responsive en français.
- Session JWT signée, cookie HTTP-only / SameSite=Lax / Secure en production, expiration à 8 h, mot de passe bcrypt et rôles `ADMIN`, `MANAGER`, `VIEWER`.
- Validation d'entrée Zod, journalisation des connexions et déconnexion, accès dashboard protégé.
- PostgreSQL 16 et Redis 7 via Docker Compose; Prisma avec index, relations, clés uniques et tables fondatrices du modèle métier.
- Jeu de démonstration contrôlé par seed.

## Base et schéma

`prisma/schema.prisma` définit dès le départ les tables `users`, `contacts`, listes, imports, domaines et expéditeurs, campagnes, destinataires, modèles, SMS, versions de textes de consentement, preuves, suppressions, événements, alertes et audit. Les preuves de consentement sont préparées en append-only par la conception applicative (les contrôles DB et service d'écriture dédiés seront ajoutés à l'étape 3). Les statuts de contact sont distincts et incluent `UNVERIFIED` et `OPTED_IN`.

## Sécurité avant mise en ligne

- Générez un secret fort avec `openssl rand -base64 32` et configurez `SESSION_SECRET` ainsi que des identifiants DB dédiés.
- Déployez derrière TLS, limitez l'accès réseau aux bases, configurez sauvegardes/chiffrement et une politique de rotation de secret.
- Configurez une politique de mot de passe, flux de réinitialisation, MFA et limitation anti-bruteforce avant l'ouverture à des utilisateurs externes (prévu en durcissement ultérieur).
- Aucun secret fournisseur n'est fourni ou exposé au navigateur; aucune intégration d'envoi n'est activée dans cette étape.

## Vérifications

```bash
npm run db:generate
npm run db:migrate
npm run db:seed
npm run build
```

## Plan de réalisation

1. **Socle, rôles, schéma, Docker** — livré ici.
2. Gestion contacts, import CSV/XLSX et suppressions globales.
3. Pages de consentement, consentements versionnés, preuves immuables et export.
4. Modèles/campagnes e-mail, SES, files d'envoi et throttling.
5. Webhooks SES, bounces, plaintes, désinscription et pause automatique.
6. SMS, adaptateurs fournisseurs et gestion STOP.
7. KPIs, alertes et mise à jour temps réel.
8. Tests, revue de sécurité, DNS et documentation go-live.
