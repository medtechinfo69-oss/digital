# Delivra — prototype localhost

Prototype fonctionnel (sans dépendance, Node ≥ 22.5) pour **campagnes e-mail/SMS en volume**, **rotation des expéditeurs**, **recueil de consentement horodaté** et **KPI de délivrabilité**.

> Étude de faisabilité complète, architecture cible et estimation des délais : **[`docs/ETUDE-FEASIBILITE.md`](docs/ETUDE-FEASIBILITE.md)**.

## Démarrage

```bash
node server.js        # → http://localhost:3000
```

Aucun `npm install` : le serveur HTTP, SQLite (`node:sqlite`), le client SMTP et le front sont écrits sans dépendance.

Variables utiles :

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | écoute du serveur |
| `BASE_URL` | `http://localhost:3000` | URL absolue utilisée dans les liens de tracking/consentement |
| `DB_PATH` | `data/delivra.sqlite` | base SQLite (réinitialisable depuis l'UI) |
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
| Schéma & journaux | `src/db.js` | 9 tables : expéditeurs, contacts, campagnes, messages, consentements, événements, suppression, alertes, réglages |
| Moteur d'envoi | `src/engine.js` | file, débit (msg/min), rotation après X envois, quotas, cycle de vie, preuve de consentement |
| Transports | `src/transports.js`, `src/smtp.js` | adaptateurs mock / SMTP (client maison testé) / Twilio / HTTP générique |
| API & pages publiques | `src/routes.js` | KPI, campagnes, expéditeurs, contacts, leads, tracking, désinscription one-click |
| Interface | `public/` | 8 écrans, aucun framework |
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

## Choix assumé : pas de rotation d'IP par VPN/proxy

Le prototype attribue à chaque compte une **IP de sortie dédiée et stable**, historisée message par message, avec suivi de réputation. La rotation d'IP par proxy fait chuter la délivrabilité (réputation non cumulable, plages résidentielles déjà listées, alignement SPF/DKIM rompu), viole les CGU des fournisseurs et expose juridiquement. L'argumentaire détaillé et les alternatives se trouvent au § 2 de l'étude.

## Limites

Transport `mock` par défaut ; un seul rôle (pas de multi-tenant) ; SQLite au lieu de PostgreSQL ; pas de webhooks fournisseurs réels ; simulations probabilistes des ouvertures/clics. Voir § 11 de l'étude.

## Documentation

- `docs/ETUDE-FEASIBILITE.md` — faisabilité, architecture, planning, coûts, risques juridiques.

---

## Version en ligne

**https://delivra-mu.vercel.app**

Projet Vercel : `delivra` (dépôt `medtechinfo69-oss/digital`, branche `arena/43b9c700-digital`).
En ligne, l'état est éphémère (base SQLite dans `/tmp`, réinitialisée à froid) : la démo est complète mais non persistante.

## Déploiement Vercel (pour reproduction)

Le même code tourne en serverless : `api/index.js` + `vercel.json` (réécritures) + `src/web.js` (interface pré-inlinée, générée par `npm run build`).

```bash
npx vercel --prod        # depuis la racine du dépôt
```

Différence assumée en ligne : le disque de la fonction est éphémère, la base SQLite est donc créée dans `/tmp` et **réinitialisée à froid** (comportement serverless). Pour un état persistant : la version locale, ou brancher PostgreSQL (voir § 8.2 de l'étude).

## Archive locale

```bash
bash scripts/package-local.sh      # génère delivra-local.zip
unzip delivra-local.zip -d delivra && cd delivra && node server.js
```
