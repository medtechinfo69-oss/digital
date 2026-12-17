# ProspectAssur

Plateforme française de campagnes e-mail/SMS opt-in pour prospects assurance/mutuelle : consentement explicite versionné, preuves infalsifiables, suppression globale, délivrabilité légitime (pas de rotation d'IP ni de contournement anti-spam).

## État du projet — complet et déployé

Application Next.js 16 (App Router) + PostgreSQL (Supabase) + Prisma, déployée sur Vercel.

- **Production** : https://prospectassur.vercel.app
- **Base de données** : Supabase `prospectassur` (ref `tdietyhuesnqtalzbpjh`, eu-central-1), schéma appliqué et seedé
- **Connexion DB** : shared pooler Supabase, mode session (`aws-0-eu-central-1.pooler.supabase.com:5432`) — la connexion directe est IPv6-only et inaccessible depuis Vercel
- **Compte admin initial** : `medtechinfo69@gmail.com` (mot de passe : voir la variable `SEED_ADMIN_PASSWORD` sur Vercel)

## Fonctionnalités

- **Authentification & rôles** : sessions JWT signées (cookie httpOnly), rôles ADMIN / MANAGER / VIEWER, journalisation des actions sensibles, limitation de débit base de données (login, consentement, webhooks).
- **Contacts & imports** : création manuelle, import CSV/JSON avec rapport de rejet, tags, sources, export CSV/JSON. Un import **ne crée jamais d'opt-in** : tout import reste `UNVERIFIED` et non ciblable.
- **Consentement RGPD** : formulaire bilingue versionné (textes immuables en base via trigger), preuves chaînées par hash (append-only, trigger DB interdisant UPDATE/DELETE), capture IP/UA/horodatage, lien de consentement signé et à usage unique, retrait, export CSV et **certificat PDF**.
- **Suppression globale** : liste consultable, vérifiée **avant chaque envoi** e-mail et SMS (désinscriptions, plaintes, rebonds durs, STOP SMS, suppressions manuelles).
- **Campagnes** : e-mail (modèles HTML + texte brut) et SMS (Twilio/Brevo), ciblage par liste **ou** segment dynamique (contrainte DB exactement-une-cible), planification, lancement vérifié (DNS, opt-in, suppression), pause/reprise.
- **Segments dynamiques** : tags, source, statut, fenêtre d'engagement ; recalculés au lancement ; l'éligibilité opt-in + suppression est toujours réappliquée à l'envoi.
- **Délivrabilité** : expéditeurs avec warm-up (rampe quotidienne), limites par expéditeur et par domaine destinataire, en-têtes `List-Unsubscribe` + `List-Unsubscribe-Post` (désinscription en un clic), mention STOP systématique en SMS, fenêtre légale SMS, suivi ouvertures/clics, traitement des rebonds/plaintes SES avec pause automatique de campagne au-delà des seuils.
- **Webhooks** : SES (validation de signature SNS) pour delivery/bounce/complaint/open/click, SMS Twilio/Brevo (STOP et accusés de réception).
- **Administration** : domaines d'envoi + vérification DNS (DKIM/SPF/DMARC), identités d'expéditeur, fournisseurs SMS, versions de textes de consentement, comptes utilisateurs.
- **Opérations** : endpoint `/api/health`, cron Vercel quotidien `/api/cron/send` (activation des campagnes planifiées + balayage des envois en attente), workers autonomes optionnels (`npm run worker:send`, `npm run worker:scheduler`) avec Redis (`REDIS_URL`) pour les volumes élevés ; sans Redis, les envois s'exécutent en ligne avec les mêmes contrôles.

## Variables d'environnement

| Variable | Rôle |
| --- | --- |
| `DATABASE_URL` | PostgreSQL (pooler Supabase, mode session) |
| `SESSION_SECRET` | Signature des sessions (≥ 32 caractères) |
| `APP_URL` | URL publique HTTPS (liens consentement/désinscription/suivi) |
| `CRON_SECRET` | Protection du cron `/api/cron/send` |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | Admin créé par `npm run db:seed` |
| `SMS_STOP_TEXT` | Texte STOP légal ajouté aux SMS (à adapter à votre shortcode) |
| `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN`, `AWS_REGION` (+ identifiants AWS) | Envoi SES et feedback |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` ou `BREVO_API_KEY` | Envoi SMS |
| `REDIS_URL` | File BullMQ pour workers dédiés (optionnel) |
| `SOFT_BOUNCE_MAX`, `MAX_BOUNCE_RATE`, `MAX_COMPLAINT_RATE`, `SENDER_PER_MINUTE`, `RECIPIENT_DOMAIN_PER_MINUTE`, `SMS_PER_MINUTE`, `SEND_CONCURRENCY` | Réglages de délivrabilité (valeurs par défaut intégrées) |

## Démarrage local

```bash
npm install
cp .env.example .env.local   # renseigner DATABASE_URL, SESSION_SECRET, APP_URL
npm run db:generate
npm run db:deploy            # applique prisma/migrations
npm run db:seed              # admin + données de démonstration
npm run dev
npm test                     # tests (éligibilité, hash de consentement, fenêtre SMS)
```

## Mises en garde de conformité

- Seuls les opt-ins enregistrés et valides sont ciblables ; aucun outil de contournement anti-spam n'est fourni ni toléré.
- Les références de déclaration SMS saisies par l'opérateur ne sont pas des preuves vérifiées indépendamment.
- Les ouvertures sont indicatives (Apple Mail Privacy Protection) ; les clics et demandes de devis sont des signaux plus fiables.
- Preuves de consentement et journal d'audit conservés même après anonymisation d'un contact (obligation de responsabilité RGPD).

## Vérification de déploiement

- `GET /api/health` → `{ ok: true, db: "up" }` si l'application et la base sont joignables.
- Workflow GitHub `db-smoke` (déclenchement manuel) : sonde les endpoints Postgres et teste une connexion réelle à l'application déployée.
