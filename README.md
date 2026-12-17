# Delivra — campagnes e-mail & SMS

Application (Node ≥ 22.5, sans framework) pour **campagnes e-mail/SMS en volume**, **rotation des expéditeurs**, **recueil de consentement horodaté** et **KPI de délivrabilité**.

**L'application tourne en production sur Vercel** — https://delivra-mu.vercel.app — avec PostgreSQL hébergé (Supabase, schéma `delivra`), planificateur Vercel Cron et diagnostic intégré. Aucun serveur local n'est nécessaire à l'usage.

> Étude de faisabilité complète, architecture cible et estimation des délais : **[`docs/ETUDE-FEASIBILITE.md`](docs/ETUDE-FEASIBILITE.md)**.

## Démarrage (production)

Rien à installer : ouvrez **https://delivra-mu.vercel.app** et connectez-vous.

| | |
|---|---|
| Identifiant | `admin` |
| Mot de passe | `Delivra-Prod-2026` (variable `ADMIN_PASSWORD` du projet Vercel) |
| Base | PostgreSQL Supabase, schéma `delivra` — données persistantes |
| Interface | onglet **Compte → Diagnostic de production** : parcours complet des 9 menus |

Tous les menus sont opérationnels : campagnes, modèles, expéditeurs, contacts, consentements, SMS, délivrabilité, journal, comptes.

### Diagnostic de production

```bash
BASE_URL=https://delivra-mu.vercel.app CRON_SECRET=… node scripts/selfcheck.mjs
# ou : GET /api/selfcheck/<CRON_SECRET>  (ou /api/selfcheck?key=…, ou session admin)
```

Le diagnostic rejoue le parcours complet de chaque menu **sur la base réelle** (création, envoi,
consentement, rôles, journal), vérifie 13 contrôles, puis **supprime ses écritures**. Il est aussi
disponible en un clic dans l'onglet Compte.

### Harnais de test (développement)

`npm test` démarre lui-même une instance isolée (base SQLite temporaire, port libre), exécute le
contrat d'interface (34 routes / 30 actions), 27 tests de fumée et 67 tests de parcours complet,
puis s'arrête. Rien à lancer à la main, aucun port permanent : ce harnais ne sert qu'aux tests, la
cible d'exploitation reste Vercel.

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
| `CRON_SECRET` | — | jeton du planificateur (`/api/cron/pump`) et du diagnostic (`/api/selfcheck`) |
| `RETENTION_DAYS` | `180` | purge automatique des événements au-delà de cette durée |
| `ADMIN_PASSWORD_RESET` | — | `1` réapplique `ADMIN_PASSWORD` au compte administrateur (secours) |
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
| Interface | `public/` | 9 écrans (vue d'ensemble, campagnes, expéditeurs, contacts, consentements, SMS, délivrabilité, journal, compte), aucun framework |
| Comptes & sessions | `src/auth.js` | mots de passe scrypt, rôles administrateur/consultation, sessions en base, page `/login` |
| Données de démo | `src/seed.js` | 240 contacts, 4 comptes SMTP, 3 sender IDs SMS, 1 campagne historique cohérente |

## API (extrait)

```
GET  /api/overview                  KPI, entonnoir, séries temporelles, alertes
GET  /api/campaigns                 liste + progression
POST /api/campaigns                 création (canal, modèle, pool, cadence)
PATCH|DELETE /api/campaigns/:id     édition / suppression (jamais pendant un envoi)
POST /api/campaigns/:id/start|pause|resume|duplicate
GET  /api/campaigns/:id/stats       détail par expéditeur
GET  /api/templates  POST           modèles (PATCH|DELETE /api/templates/:id)
GET  /api/users  POST  DELETE       comptes et rôles (administrateur)
GET  /api/account  POST /api/account/password
POST /api/maintenance/purge         purge de conservation
GET  /api/cron/pump                 déclencheur d'envoi + purge planifiée
GET  /api/selfcheck                 diagnostic complet (9 menus, sans effet)
GET  /api/contacts.csv              export de la base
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

Comptes en base (`users`) : mot de passe haché avec **scrypt** (sel unique de 16 octets), rôles **administrateur** (tout) et **consultation** (lecture seule, refusée en écriture côté serveur).
Sessions serveur (table `sessions`, cookie `HttpOnly` + `SameSite=Lax`, 7 jours), 8 tentatives de connexion par IP et par 5 minutes, en-têtes `CSP`, `X-Frame-Options`, `nosniff` et HSTS en HTTPS.
Le premier compte administrateur est créé au démarrage depuis `ADMIN_USER` / `ADMIN_PASSWORD` ; l'onglet **Compte** permet ensuite de changer de mot de passe, de créer des comptes et de les supprimer.

- Toute l'API `/api/*` est fermée sauf `/api/health`, `/api/login`, `/api/logout`, `/api/me`, `/api/public/consent`.
- Les pages publiques `/c/:token` (consentement), `/u/:token` (désinscription) et `/t/*` (tracking) restent ouvertes : elles sont destinées aux destinataires.
- « Réinitialiser » est donc protégé (et réservé au rôle administrateur).

## Exploitation

- **Déclencheur d'envoi** : `GET /api/cron/pump` (en-tête `Authorization: Bearer <CRON_SECRET>`), appelé par **Vercel Cron** (`vercel.json`, `0 6 * * *`) et après chaque requête (`catchUp`). Il exécute aussi la **purge de conservation** (`RETENTION_DAYS`, 180 jours). Une session administrateur peut également le déclencher.
- **Diagnostic** : `GET /api/selfcheck` (jeton ou session admin) — 13 contrôles sur la base réelle, sans laisser de trace.
- **Purge manuelle** : onglet Compte → « Purger maintenant » (événements anciens, alertes traitées, sessions expirées).
- **Tests** : `npm test` (contrat interface ↔ serveur, 27 tests de fumée, 67 tests de parcours complet), `npm run test:load` (charge synthétique).

Mesures locales (SQLite, 300 requêtes, 10 en parallèle, 0 erreur) : KPI 654 req/s (p95 27 ms) · journal 1 351 req/s · contacts 1 389 req/s · écritures 1 829 req/s.

## Performances et choix d'hébergement

Le plan Vercel Hobby exécute les fonctions dans **une seule région, `iad1` (Washington)**, alors que
la base Supabase est hébergée en **`eu-central-1` (Francfort)**. Chaque requête SQL paie donc un
aller-retour transatlantique (~130 ms) : l'interface reste fluide, mais une action qui enchaîne
plusieurs écritures est plus lente qu'en local. Deux corrections possibles, sans toucher au code :

1. passer le projet Vercel en **Pro** et fixer la région des fonctions sur `fra1` ;
2. ou créer la base Supabase en **`us-east-1`**.

Les traitements volumineux ont été optimisés pour rester rapides malgré cela : le lancement d'une
campagne insère désormais 500 messages et 500 événements **par requête** (≈ 4 allers-retours pour
240 contacts, contre ≈ 700 auparavant), et le diagnostic complet des neuf menus tient en ~4 s de
travail effectif (10 à 30 s avec la latence réseau).

## Limites

Transport `mock` par défaut (aucun message ne part réellement) ; une seule organisation par instance (pas de multi-tenant) ; pas de webhooks fournisseurs réels ; simulations probabilistes des ouvertures/clics ; pas de double authentification ; charge mesurée sur une instance locale, pas en serverless. Voir § 11 de l'étude.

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

Variables à définir sur le projet Vercel :

| Variable | Valeur |
|---|---|
| `DATABASE_URL` | pooler Supabase (`sslmode=require`) — secret |
| `DB_SCHEMA` | `delivra` |
| `ADMIN_USER` / `ADMIN_PASSWORD` | compte administrateur — secret |
| `BASE_URL` | `https://delivra-mu.vercel.app` |
| `CRON_SECRET` | jeton du planificateur et du diagnostic — secret |
| `RETENTION_DAYS` | `180` |
| `MAIL_TRANSPORT` / `SMS_PROVIDER` | `mock` (transports réels à brancher) |

Sans `DATABASE_URL`, la fonction retombe sur SQLite `/tmp` : l'application répond mais l'état est
éphémère — c'est un filet de sécurité, pas un mode d'exploitation. `/api/health` le signale
(`storage.persistent: false`).
