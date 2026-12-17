# Delivra — campagnes e-mail & SMS

Application (Node ≥ 22.5, sans framework) pour **campagnes e-mail/SMS en volume**, **rotation des expéditeurs**, **recueil de consentement horodaté** et **KPI de délivrabilité**. Même code en local (SQLite) et en production (PostgreSQL/Supabase + Vercel).

> Étude de faisabilité complète, architecture cible et estimation des délais : **[`docs/ETUDE-FEASIBILITE.md`](docs/ETUDE-FEASIBILITE.md)**.

## Démarrage

```bash
node server.js        # → http://localhost:3000
```

Aucun `npm install` : le serveur HTTP, SQLite (`node:sqlite`), le client SMTP et le front sont écrits sans dépendance (le pilote `pg` n'est chargé que si `DATABASE_URL` est défini).

**Connexion** : `http://localhost:3000` redirige vers `/login`.
Identifiants par défaut : **`admin` / `delivra2026`** (à remplacer via `ADMIN_PASSWORD`).

Variables utiles :

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | écoute du serveur |
| `BASE_URL` | `http://localhost:3000` | URL absolue utilisée dans les liens de tracking/consentement |
| `ADMIN_USER` / `ADMIN_PASSWORD` | `admin` / `delivra2026` | compte d'accès à l'interface et à l'API |
| `AUTH_DISABLED` | — | `1` désactive l'authentification (déconseillé) |
| `DB_PATH` | `data/delivra.sqlite` | base SQLite locale |
| `DATABASE_URL` | — | PostgreSQL (ex. Supabase) ; prioritaire sur SQLite |
| `DATABASE_URL_FALLBACKS` | — | URL de repli, séparées par des virgules |
| `DB_SCHEMA` | `public` | schéma PostgreSQL dédié (isolation dans une base partagée) |
| `MAIL_TRANSPORT` | `mock` | `mock` ou `smtp` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | — | relais SMTP réel (port 465 = TLS implicite) |
| `SMTP_TLS` | `1` | `0` pour désactiver STARTTLS (test local) |
| `SMS_PROVIDER` | `mock` | `mock`, `twilio`, `http` |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | — | envoi SMS réel |

En mode `mock`, **aucun message ne part réellement** : tout le cycle de vie (délivrance, ouverture, clic, plainte, désinscription) est simulé par le moteur pour rendre les KPI observables.

## Parcours de démonstration (2 minutes)

1. **Campagnes** → « Comparatif mutuelles — Vague 2 » → **Lancer**. Regardez la **Vue d'ensemble** se remplir en temps réel.
2. **Journal** → filtre **Rotations** : l'expéditeur bascule après *X* envois (paramètre par campagne).
3. **Campagnes** → **Lien consentement** : ouvre la page publique, deux cases décochées, preuve enregistrée (IP, UA, version, SHA-256).
4. **Campagnes** → **Simuler plainte** : contact retiré de la base, alerte critique, campagne mise en pause automatique.
5. **Consentements** → registre + **export CSV** des preuves.

## Modules implémentés

| Domaine | Fichier | Contenu |
|---|---|---|
| Schéma & journaux | `src/db.js` | 10 tables (SQLite/PostgreSQL/PGlite) : expéditeurs, contacts, campagnes, messages, consentements, événements, suppression, alertes, réglages, sessions |
| Moteur d'envoi | `src/engine.js` | file, débit (msg/min), rotation après X envois, quotas, cycle de vie, preuve de consentement |
| Transports | `src/transports.js`, `src/smtp.js` | adaptateurs mock / SMTP (client maison testé) / Twilio / HTTP générique |
| API & pages publiques | `src/routes.js` | KPI, campagnes, expéditeurs, contacts, leads, tracking, désinscription one-click |
| Interface | `public/` | 8 écrans, aucun framework |
| Authentification | `src/auth.js` | sessions en base, cookie HttpOnly, limitation des tentatives, page `/login` |
| Données de démo | `src/seed.js` | 240 contacts, 4 comptes SMTP, 3 sender IDs SMS, 1 campagne historique cohérente |

## API (extrait)

```
GET  /api/overview                  KPI, entonnoir, séries temporelles, alertes
GET  /api/campaigns                 liste + progression
POST /api/campaigns/:id/start|pause|resume
GET  /api/senders   POST /api/senders   PATCH /api/senders/:id
GET  /api/contacts?q=&filter=       import : POST /api/contacts/import {csv}
GET  /api/leads                     registre des consentements
GET  /api/leads.csv                 export des preuves
GET  /api/deliverability            réputation par IP et par domaine
POST /api/simulate/complaint        ingestion d'une plainte (type ARF)
GET  /c/:token                      page publique de double consentement
POST /api/public/consent            enregistrement de la preuve
GET  /u/:token  |  POST /u/:token   désinscription (one-click, RFC 8058)
GET  /t/o/:token.gif                pixel d'ouverture
GET  /t/c/:token                    clic tracké → redirection
```

## Stockage et persistance

| Contexte | Pilote | Persistance |
|---|---|---|
| Local (défaut) | SQLite `node:sqlite` → `data/delivra.sqlite` | fichier, survit aux redémarrages |
| Production | PostgreSQL via `pg` (Supabase) | durable, partagée entre instances |
| Tests | `DB_DRIVER=pglite` (PostgreSQL WASM) | valide le dialecte SQL de production |
| Repli automatique | SQLite `/tmp` si PostgreSQL injoignable | éphémère (l'app reste debout) |

Le schéma est identique dans les deux dialectes et créé au démarrage (`CREATE TABLE IF NOT EXISTS`).
L'amorçage du jeu de démonstration est protégé par un **verrou coopératif** en base : même si plusieurs fonctions serverless démarrent en parallèle, une seule amorce.

```bash
# production avec PostgreSQL
DATABASE_URL='postgresql://user:pass@host:5432/postgres?sslmode=require' node server.js
```

## Choix assumé : pas de rotation d'IP par VPN/proxy

Le prototype attribue à chaque compte une **IP de sortie dédiée et stable**, historisée message par message, avec suivi de réputation. La rotation d'IP par proxy fait chuter la délivrabilité (réputation non cumulable, plages résidentielles déjà listées, alignement SPF/DKIM rompu), viole les CGU des fournisseurs et expose juridiquement. L'argumentaire détaillé et les alternatives se trouvent au § 2 de l'étude.

## Authentification

Sessions serveur (table `sessions`, cookie `HttpOnly` + `SameSite=Lax`, 7 jours), mot de passe comparé en temps constant, limitation à 8 tentatives par IP et par 5 minutes.

- Toute l'API `/api/*` est fermée sauf `/api/health`, `/api/login`, `/api/logout`, `/api/me`, `/api/public/consent`.
- Les pages publiques `/c/:token` (consentement), `/u/:token` (désinscription) et `/t/*` (tracking) restent ouvertes : elles sont destinées aux destinataires.
- « Réinitialiser » est donc protégé.

## Limites

Transport `mock` par défaut (aucun message ne part réellement) ; un seul rôle (pas de multi-tenant ni de RBAC) ; pas de webhooks fournisseurs réels ; simulations probabilistes des ouvertures/clics ; sessions non révocables globalement (une par appareil) ; pas de double authentification. Voir § 11 de l'étude.

## Documentation

- `docs/ETUDE-FEASIBILITE.md` — faisabilité, architecture, planning, coûts, risques juridiques.
- `docs/EXPLOITATION.md` — variables, base, sécurité, diagnostic, reste-à-faire.

---

## Version en ligne

**https://delivra-mu.vercel.app**

Projet Vercel : `delivra` (dépôt `medtechinfo69-oss/digital`, branche `arena/43b9c700-digital`).
La base est **PostgreSQL hébergé (Supabase)**, dans le schéma `delivra` : les campagnes, contacts, preuves de consentement et événements **survivent aux redémarrages** et sont partagés entre instances.
Accès protégé : `admin` / `Delivra-Prod-2026` (variable `ADMIN_PASSWORD` du projet Vercel).

## Déploiement Vercel (pour reproduction)

Le même code tourne en serverless : `api/index.js` + `vercel.json` (réécritures) + `src/web.js` (interface pré-inlinée, générée par `npm run build`).

```bash
npx vercel --prod        # depuis la racine du dépôt
```

Variables à définir sur le projet Vercel : `DATABASE_URL` (pooler Supabase, port 5432 ou 6543, `sslmode=require`), `DB_SCHEMA`, `ADMIN_PASSWORD`, `BASE_URL`.
Sans `DATABASE_URL`, la fonction retombe sur SQLite `/tmp` : l'application répond mais l'état est éphémère.

## Archive locale

```bash
bash scripts/package-local.sh      # génère delivra-local.zip
unzip delivra-local.zip -d delivra && cd delivra && node server.js
```
