# Étude de faisabilité — plateforme de campagnes e-mail / SMS, délivrabilité et consentement

**Objet** : analyser la faisabilité technique des 4 modules demandés (e-mailing & délivrabilité, parcours prospect & consentements RGPD, SMS, KPI), proposer une architecture cible et chiffrer les délais.
**Date** : 17 décembre 2026 · **Version** : 1.0 · **Périmètre** : MVP production + prototype localhost (livré dans ce dépôt).

> ⚠️ **Avertissement.** Ce document contient des analyses juridiques (RGPD, CPCE, consommation, assurance) qui **doivent être validées par un DPO et un avocat** avant mise en production. Les durées de démarches externes (enregistrement de sender ID, boucles de rétroaction, warm-up) sont données à titre indicatif.

---

## 1. Synthèse exécutive

| # | Fonctionnalité demandée | Faisabilité technique | Recommandation | Effort (j·h) |
|---|---|---|---|---|
| 1 | Rotation d'IP via VPN / proxy intégré | Techniquement possible, **mais contre-productive et à risque** | ❌ **Ne pas faire.** Remplacer par IP dédiées + pools + warm-up | 0 (économisé : 10–15) |
| 2 | Rotation d'adresses expéditrices (multi-SMTP) | ✅ Faisable | ✅ Faire, avec quotas, cooldown et disjoncteur par compte | 10 |
| 3 | Gestion de campagnes (import, modèles, planification) | ✅ Faisable, standard | ✅ Faire | 15 |
| 4 | Parcours prospect + double consentement + preuve | ✅ Faisable, **c'est le point critique** | ✅ Faire, mais **revoir le montage juridique** | 12 |
| 5 | Module SMS (passerelles, rotation sender ID, DLR) | ✅ Faisable | ✅ Faire, 1 passerelle d'abord | 12 |
| 6 | KPI temps réel, plaintes spam (FBL), désinscriptions | ✅ Faisable, **partiellement dépendant des fournisseurs** | ✅ Faire, avec réserves sur les métriques d'ouverture | 12 |
| — | Socle (auth, multi-comptes, CI/CD, observabilité) | ✅ | ✅ | 10 |
| — | Délivrabilité opérationnelle (SPF/DKIM/DMARC, blocklists, warm-up) | ✅ | ✅ **indispensable** | 7 |
| — | Tests, charge, sécurité, recette | ✅ | ✅ | 10 |
| | **Total MVP** | | | **≈ 78 j·h** |

**Traduction calendaire** (2 développeurs full-stack + 0,5 DevOps, juridique en parallèle) :

- **MVP exploitable : 10 à 12 semaines**
- **V1 complète** (A/B testing, API partenaires, multi-tenant avancé, reporting personnalisé) : **+ 4 à 6 semaines**
- **À lancer en parallèle dès la semaine 1** (chemins critiques externes) : enregistrement des sender IDs SMS (1–3 sem.), adhésion aux boucles de rétroaction (1–4 sem.), **warm-up des IP (3–6 sem.)**, validation juridique (2–3 sem.).

**Le point de blocage n'est pas technique, il est réglementaire.** Le modèle décrit (envoi en volume à froid + « message informatif » + mise en relation téléphonique) est, en l'état, **exposé** au regard du droit français : prospection B2C par e-mail/SMS = opt-in préalable (art. L. 34-5 CPCE), démarchage téléphonique = consentement préalable + Bloctel (art. L. 223-1 s. C. conso), mise en relation avec un assureur = intermédiation en assurance (ORIAS). Cette étude technique détaille donc **le montage qui tient** : base opt-in documentée, captation du consentement au bon moment, preuve opposable, et délivrabilité construite sur la réputation plutôt que sur la dissimulation. Voir § 7.

---

## 2. Point 1 — « Rotation d'adresses IP (VPN / proxy intégré) »

### 2.1 Ce que demande le brief

Changer automatiquement d'IP à chaque envoi pour « répartir le trafic et éviter le blocage ou le blacklistage ».

### 2.2 Comment la délivrabilité fonctionne réellement

Un filtre de messagerie (Gmail, Outlook, Yahoo, filtres d'entreprise) évalue un **triplet** :

```
réputation (IP de sortie) + réputation (domaine d'envoi) + réputation (expéditeur / historique d'engagement)
        + authentification (SPF, DKIM, DMARC alignés, ARC) + signaux de plaintes + signaux d'engagement
```

Points techniques décisifs :

1. **L'IP n'est pas anonyme.** Elle est identifiée par son PTR (rDNS), sa plage (ASN), son âge, son historique de plaintes. Les plages résidentielles et cloud grand public sont **listées par défaut** (Spamhaus PBL, SORBS, UCEPROTECT) : envoyer depuis un proxy résidentiel revient à envoyer depuis une IP déjà classée mauvaise.
2. **SPF/DKIM/DMARC sont liés au domaine, pas à l'IP** — mais un envoi via proxy sortant casse la cohérence IP/HELO/PTR, dégrade l'alignement perçu et fait chuter l'authentification ARC. Résultat : score de réputation divisé, messages poussés en indésirables.
3. **La réputation est cumulative.** Une IP neuve n'a **aucun** historique : la faire tourner en permanence, c'est ne jamais construire de réputation. Les messageries n'accordent la « boîte de réception » qu'après plusieurs semaines d'envois réguliers et propres sur la **même** IP.
4. **Le port 25 sortant est bloqué** chez la plupart des hébergeurs (AWS, GCP, Azure, la plupart des VPS) : l'architecture « VPN/proxy + SMTP direct » ne fonctionne pas techniquement sans déblocage, et un proxy HTTP/SOCKS ne transporte pas du SMTP sans tunneling.
5. **Aspects contractuels et légaux.** Les VPN/proxys grand public interdisent l'usage pour du bulk mailing (CGU). Les ESP (Brevo, SendGrid, Mailgun, SES, Twilio) interdisent explicitement le contournement de leurs mécanismes de réputation ; un compte qui « tourne » les IP est suspendu. En France, l'usage de moyens destinés à contourner les dispositifs de filtrage peut, selon la qualification, relever d'une pratique commerciale trompeuse (art. L. 121-1 s. C. conso) ou d'une atteinte à un système de traitement automatisé (art. 323-1 s. C. pénal) — à faire qualifier par un avocat, mais le risque existe.

### 2.3 Verdict

> **Non recommandé et non implémenté.** La rotation d'IP ne résout pas le problème posé (être classé en spam) : elle **l'aggrave**, tout en créant un risque contractuel et juridique. Le prototype livré ne contient ni VPN, ni proxy rotatif, ni tunneling SMTP.

### 2.4 Ce qu'il faut faire à la place (et qui marche)

| Levier | Détail | Impact |
|---|---|---|
| **IP dédiées par flux** | 1 IP = 1 usage (marketing / transactionnel). Jamais d'IP partagée avec un expéditeur inconnu | ★★★★★ |
| **Sous-domaine d'envoi dédié** | `mail.domaine.fr` (CNAME, DKIM dédié, réputation isolée du domaine principal) | ★★★★★ |
| **Warm-up progressif** | 50 → 200 → 1 000 → paliers +50 %/3 j, ciblé sur les contacts les plus engagés | ★★★★★ |
| **Authentification stricte** | SPF `-all`, DKIM 2048 bits, DMARC `p=reject` + `rua`, MTA-STS, TLS-RPT, ARC si transfert | ★★★★★ |
| **Surveillance blocklists** | Spamhaus DQS, Barracuda, SpamCop, Validity — vérification horaire, alerte + delisting | ★★★★ |
| **Nettoyage de base** | Validation MX/SMTP, suppression des inactifs > 90 j, arrêt immédiat des plaintes | ★★★★★ |
| **Pools de repli** | Si l'IP A est listée : bascule **manuelle/automatique** du flux vers l'IP B (pool de secours), pas rotation par message | ★★★★ |

### 2.5 Ce que le prototype implémente déjà

- champ `egress_ip` **fixe** par compte expéditeur, historisé sur chaque message ;
- tableau de réputation **par IP** (envois, délivrés, bounces, plaintes, état) ;
- plan de warm-up paramétrable et statut `warming` bloquant le débit ;
- alertes automatiques dès que le taux de plainte dépasse 0,1 %.

---

## 3. Point 2 — Rotation des adresses expéditrices (multi-SMTP)

### 3.1 Faisabilité : ✅ (cœur du prototype)

Le principe demandé — « basculer automatiquement d'une adresse à une autre après X envois » — est simple à implémenter de façon robuste, à condition d'y ajouter ce qui manque dans la formulation initiale :

- **quota journalier par compte** (les fournisseurs imposent des limites) ;
- **cooldown** et **disjoncteur** : un compte qui produit des bounces durs ou des plaintes est retiré du pool automatiquement ;
- **réputation par compte** et par domaine ;
- **rotation déterministe et traçable** : on doit pouvoir dire, pour chaque message, quel compte et quelle IP l'ont envoyé.

### 3.2 Algorithme implémenté (et testé)

```
état de campagne : { currentSender, countInRotation, cursor, sentPerSender }

à chaque envoi :
  si currentSender inutilisable (quota atteint, en pause, réputation < seuil) :
      avancer le curseur sur l'expéditeur suivant du pool (round-robin)
      journaliser un événement « rotation » (de → vers, après X envois)
  envoyer via currentSender ; countInRotation += 1
  si countInRotation >= rotate_after : forcer la rotation suivante
```

Vérifié en local : avec `rotate_after = 3`, les événements alternent bien `A→B`, `B→A`, `A→B`… (voir `Journal` → filtre « Rotations »).

### 3.3 Contraintes réelles par fournisseur (à cadrer avant de promettre des volumes)

| Fournisseur | Limites / pièges | Recommandation |
|---|---|---|
| **SMTP auto-hébergé (Postfix)** | port 25 sortant souvent bloqué, PTR à configurer, réputation à construire, IP blacklistée si mauvais usage | possible mais **coûteux en exploitation** ; à réserver à > 500 k/mois avec un DevOps |
| **Amazon SES** | sandbox 200/jour, 1 msg/s au départ, limites par région, réputation par « configuration set » | bon rapport coût/volume, nécessite un domaine vérifié + DKIM |
| **Brevo / Sendinblue** | quotas par plan, IP dédiée en option payante, opt-in exigé | bon choix EU, données hébergées en UE |
| **Mailgun / Postmark** | Postmark refuse les bases achetées (politique stricte), Mailgun tolère mal les plaintes | Postmark = transactionnel ; Mailgun = mixte |
| **Google Workspace / Gmail SMTP** | ~2 000 destinataires/jour, OAuth2 obligatoire, SMTP AUTH restreint, CGU interdisent le bulk | ❌ **inadapté au volume** |
| **Microsoft 365 SMTP** | SMTP AUTH désactivé par défaut, 10 000/jour, anti-spam sortant agressif | ❌ inadapté |
| **OVH / Infomaniak** | quotas, IP partagées, déblocage port 25 sur demande | correct pour du volume modéré en UE |

> ⚠️ **Piège majeur** : multiplier les adresses `@gmail.com` ou `@outlook.com` **détruit** la délivrabilité (ces domaines ne sont pas alignés pour vos envois, et les comptes grand public sont limités/suspendus). La rotation n'a de sens que sur **vos propres domaines**, avec **un sous-domaine et un DKIM par flux**.

### 3.4 Effort

| Tâche | j·h |
|---|---|
| Modèle de données expéditeurs/quotas/réputation | 2 |
| Gestionnaire de pool + rotation + disjoncteur | 3 |
| Connecteurs SMTP/ESP + tests d'intégration | 3 |
| Interface d'administration (pool, quotas, états) | 2 |
| **Total** | **10** |

---

## 4. Point 3 — Gestion de campagnes (import, modèles, planification)

### 4.1 Faisabilité : ✅ standard, aucun verrou technologique

Fonctions à prévoir au-delà du brief :

- **Import** CSV/XLSX/API, encodage, séparateurs, dédoublonnage (e-mail **et** téléphone normalisé E.164), normalisation des prénoms/noms, gestion des désinscrits à l'import (un contact supprimé ne doit **jamais** revenir) ;
- **Validation** : syntaxe, domaine/MX, test SMTP `RCPT TO` en mode « verification » (attention : certains serveurs pénalisent le probing — préférer un service de validation type ZeroBounce/NeverBounce) ;
- **Modèles** HTML/Texte : variables `{{prenom}}`, `{{lien_comparatif}}`, `{{lien_desinscription}}` ; versionning (le texte du consentement doit être **versionné** aussi) ; éditeur avec aperçu ; **assainissement HTML** (le contenu ne doit pas pouvoir injecter de code) ;
- **Planification** : fuseau horaire, fenêtres d'envoi (heures ouvrées), cadence (msg/min), reprise après incident, **idempotence** (un redémarrage ne doit pas renvoyer) ;
- **Segmentation** : par source, par engagement, par statut de consentement ;
- **A/B testing** : objet, expéditeur, heure d'envoi.

### 4.2 Effort

Import + normalisation + dédoublonnage **6**, modèles + versionning **5**, planification/orchestration **4** → **15 j·h**.

---

## 5. Point 4 — Parcours prospect et double consentement

### 5.1 Faisabilité : ✅ — et c'est le module à soigner le plus

Tout ce qui est demandé (2 cases, traçabilité date/heure/IP/version) est implémenté et fonctionnel dans le prototype.

### 5.2 Ce que doit contenir la preuve (opposable)

| Élément | Pourquoi | Implémenté |
|---|---|---|
| Horodatage **UTC** serveur (NTP) | jamais l'heure du navigateur | ✅ |
| Adresse IP (et chaîne `X-Forwarded-For` complète) | identification de l'auteur | ✅ |
| User-Agent / empreinte du terminal | contexte technique | ✅ |
| **Version** du texte + **empreinte SHA-256** | prouver *ce qui* a été accepté | ✅ |
| Texte intégral archivé (immuable) | reconstituer l'écran vu | ✅ |
| Identifiants message / campagne / formulaire | rattacher à l'envoi | ✅ |
| Case 1 et case 2 **séparées**, non précochées | granularité du consentement | ✅ |
| Journal **append-only** + export CSV | audit / CNIL | ✅ |
| Retrait = nouvel événement (jamais une suppression) | prouver le retrait | ✅ |
| Double opt-in e-mail (lien de confirmation) | renforce la preuve | à ajouter (1 j) |

Option « preuve renforcée » : cachet électronique qualifié (horodatage eIDAS) sur les preuves sensibles — surcoût faible, valeur probante forte.

### 5.3 Le point juridique à trancher **avant** de coder la production

C'est ici que le projet peut échouer, pas sur la technique.

1. **La « case n°1 » n'est pas un consentement.** Elle peut être une *prise de connaissance* (information), pas une base légale. Il ne faut donc pas la présenter comme un consentement dans le registre. Le prototype enregistre bien deux événements distincts et les étiquette correctement (`contexte` vs `partenaire_optin`).
2. **Le message d'un particulier à un particulier ne peut pas être « informatif » pour échapper à l'opt-in.** L'art. L. 34-5 du CPCE exige le consentement préalable pour toute prospection directe par e-mail/SMS vers une personne physique. L'exception ne vise que les **professionnels** dont l'adresse a été obtenue dans un cadre professionnel et pour un objet en lien avec leur activité. La mention « hors démarchage abusif » n'a **aucune portée exonératoire**.
3. **Démarchage téléphonique.** Le consentement recueilli pour être rappelé doit être libre, spécifique et documenté ; il faut aussi vérifier **Bloctel** (art. L. 223-1 C. conso) avant tout appel, et depuis la loi Naegelen (2023) le démarchage téléphonique non sollicité est en principe interdit sans consentement préalable.
4. **Mise en relation avec un assureur.** L'activité de mise en relation rémunérée avec un assureur peut relever de l'**intermédiation en assurance** (immatriculation ORIAS) et du régime DDA. Le texte du consentement doit désigner les **catégories de partenaires** (au minimum), la finalité, et le sort des données chez le partenaire. Un transfert à un partenaire « non nommé » fragilise le consentement.
5. **Sous-traitance / responsabilité conjointe.** Le partenaire destinataire est un responsable de traitement distinct ou conjoint : contrat art. 28/26 RGPD, registre des activités, DPA, durée de conservation (souvent 3 ans à compter du dernier contact), et procédure de retrait propagée **dans un délai contractuel** (ex. 24 h).
6. **Preuve et sécurité.** Journal immuable, accès restreint, chiffrement au repos des données sensibles, journalisation des consultations. Une fuite sur un registre de consentements est un incident RGPD (notification CNIL 72 h).
7. **Sanctions.** RGPD : jusqu'à 4 % du CA mondial ou 20 M€. CPCE : amendes administratives et pénales. En prospection, la CNIL sanctionne régulièrement (centaines de milliers d'euros) et les plaintes de consommateurs sont fréquentes dans le secteur des comparateurs.

### 5.4 Effort

Pages publiques + preuve + registre + export **6**, double opt-in + retrait + propagation partenaire **2**, mentions/paramétrage des textes versionnés **2**, DPIA et registre **2** (accompagnés par le DPO) → **12 j·h**.

---

## 6. Point 5 — Module SMS

### 6.1 Faisabilité : ✅ (avec des contraintes opérationnelles fortes)

Le module SMS est **plus simple** que l'e-mail sur le plan du code, mais **plus contraint** sur le plan administratif.

### 6.2 Choix de passerelle

| Passerelle | Points forts | Limites | Usage |
|---|---|---|---|
| **Twilio** | API mature, DLR fiables, gestion STOP, couverture mondiale | cher (0,06–0,09 €/SMS FR), sender ID alphanumérique soumis à enregistrement | recommandé pour démarrer |
| **OVH SMS** | souveraineté FR, tarifs compétitifs, sender ID FR | API moins riche, pas de réponse sur sender ID alphanumérique | bon pour la France |
| **Infobip / Sinch / Vonage** | routage multi-opérateurs, DLR fins, agrégation TN/MA | contrats et engagements de volume | si volume important ou multi-pays |
| **Agrégateur local (TN)** | meilleur coût local, sender IDs locaux | API hétérogènes, qualité variable, DLR partiels | Tunisie uniquement |

Points à cadrer :
- **Sender ID alphanumérique** : 3–11 caractères, pas de réponse possible, **doit être déclaré** auprès des opérateurs (délai 1–3 semaines) ; certains opérateurs le réécrivent.
- **Numéros longs** : permettent la réponse (STOP) et le 2-way, mais débit limité (~1 msg/s par numéro) et filtrage anti-spam plus strict.
- **Coûts** : ~0,03–0,09 €/SMS en France selon volume et route ; ~0,02–0,06 € en Tunisie ; facturation **par segment de 160 caractères** (70 si UCS-2/accents) → un lien long fait exploser la facture : utiliser un **domaine court de marque**.
- **Délivrabilité SMS** : pas de « spam » au sens e-mail, mais filtrage opérateur (liens raccourcis génériques type bit.ly souvent bloqués, contenus financiers filtrés), et obligations STOP.
- **Rotation de sender IDs** : possible et utile pour répartir la charge et préserver un identifiant « propre », mais **ne pas** l'utiliser pour contourner les restrictions : un opérateur qui détecte de la rotation abusive bloque la route.
- **Traçabilité** : conserver le `provider_message_id`, le DLR brut, l'horodatage et le coût par message — indispensable pour la réconciliation.

### 6.3 Effort

Connecteur passerelle + DLR (webhook) **4**, gestion sender IDs/pool + quotas **2**, STOP/2-way + propagation **2**, page de consentement mobile + lien court **2**, réconciliation coûts/rapports **2** → **12 j·h**.

---

## 7. Point 6 — KPI, plaintes spam (FBL) et désinscriptions

### 7.1 Faisabilité : ✅, avec deux réserves honnêtes

**(a) Les taux d'ouverture ne sont plus fiables.** Apple Mail Privacy Protection (et les proxys d'images) préchargent les pixels : les ouvertures sont gonflées (parfois de 30–50 %) et ne peuvent plus servir de KPI contractuel. À privilégier : **clics**, **leads qualifiés**, **taux de plainte**, **taux de bounce**, **délivrabilité réelle** (via les outils postmaster des messageries).

**(b) Les plaintes spam ne sont pas universelles.** Il faut s'inscrire aux boucles :

| Source | Mécanisme | Ce qu'on obtient |
|---|---|---|
| **Yahoo / AOL** | Complaint Feedback Loop (CFL) — nécessite DKIM + DMARC | ARF par destinataire |
| **Microsoft** | JMRP + SNDS | ARF + réputation IP |
| **Google** | Postmaster Tools (pas d'ARF par destinataire) | taux de spam agrégé, réputation de domaine |
| **ESP** (Brevo, SES, Mailgun…) | webhooks `complaint` | ARF relayé |
| **Signalements directs** | lien « signaler comme spam » maison | signalement volontaire |

Le prototype **ingère déjà** un format de plainte ARF-like (`/api/simulate/complaint`) et applique la règle métier : suppression immédiate + alerte + **pause automatique** de la campagne au-delà de 0,1 %.

### 7.2 Seuils et règles à implémenter

| Indicateur | Seuil d'alerte | Action automatique |
|---|---|---|
| Taux de plainte | > 0,10 % (jamais > 0,30 %, seuil Gmail) | pause du flux, purge, revue du ciblage |
| Bounce dur | > 2 % | validation de base obligatoire, arrêt si > 5 % |
| Désinscription | > 1 % | revue du contenu/fréquence |
| Réputation IP / domaine | chute > 10 pts | bascule sur IP de secours, ticket |
| Erreurs d'authentification | toute anomalie DMARC | alerte critique |

**Désinscription :** en-têtes `List-Unsubscribe` + `List-Unsubscribe-Post` (RFC 8058, one-click) obligatoires pour les gros expéditeurs Gmail/Yahoo depuis février 2024 ; traitement **< 1 s** et propagation au partenaire. Le prototype expose un `POST /u/:token` idempotent, conforme au one-click, et écrit systématiquement en liste de suppression.

### 7.3 Effort

Modèle d'événements + agrégats temps réel **4**, ingestion FBL/webhooks + parseur ARF **3**, alerting + règles de pause **3**, dashboards + export **2** → **12 j·h**.

---

## 8. Architecture recommandée

### 8.1 Vue d'ensemble

```
                    ┌──────────────────────────────────────────────────────────┐
   Base import ───► │  API / Back-office (Next.js + API tRPC/REST)              │
   Formulaire ────► │  auth, RBAC, import, segmentation, modèles, planification│
                    └───────────────┬──────────────────────────────────────────┘
                                    │ (jobs)
                    ┌───────────────▼──────────────┐      ┌────────────────────┐
                    │ Orchestrateur / file (BullMQ)│◄────►│ Postgres (Supabase) │
                    │ débit, quotas, reprise, DLQ  │      │ + RLS multi-tenant  │
                    └───────┬──────────────┬───────┘      └────────────────────┘
                            │              │
              ┌─────────────▼───┐   ┌──────▼──────────────┐
              │ Sender pool     │   │ Consent service     │
              │ rotation, quota │   │ preuve + registre   │
              │ disjoncteur     │   │ (append-only + hash)│
              └───┬─────────┬───┘   └──────┬──────────────┘
                  │         │              │
        ┌─────────▼──┐  ┌───▼────────┐  ┌──▼──────────────┐
        │ SMTP/ESP   │  │ SMS gateway│  │ Pages publiques │
        │ SES/Brevo  │  │ Twilio/OVH │  │ /c /u /t (edge) │
        └─────┬──────┘  └────┬───────┘  └─────────────────┘
              │              │
              ▼              ▼
      ┌────────────────────────────────┐     ┌──────────────────────────┐
      │ Ingestion d'événements         │     │ Analytics / KPI          │
      │ webhooks ESP, DLR, FBL/ARF,    │────►│ agrégats temps réel      │
      │ bounces, unsub, clics, pixels  │     │ (Postgres → ClickHouse)  │
      └────────────────────────────────┘     └──────────────────────────┘
```

### 8.2 Choix techniques proposés

| Couche | Choix | Justification |
|---|---|---|
| Front + API | **Next.js (App Router) / TypeScript** | écosystème, SSR pour les pages publiques, déploiement Vercel |
| Base | **PostgreSQL (Supabase)** | transactions, RLS, extensions, sauvegardes managées ; schéma `jsonb` pour les preuves |
| File / jobs | **Redis + BullMQ** (ou pg-boss pour rester sur Postgres) | contrôle fin du débit, reprises, DLQ ; **ne pas** utiliser de fonctions serverless pour le throttling |
| Workers | Node.js sur **Railway / Fly.io / OVH** | processus long-lived, IP de sortie stable et **dédiée** |
| Analytique | **Postgres partitionné** d'abord, **ClickHouse** au-delà de ~5 M événements/mois | coût maîtrisé, migration progressive |
| Stockage | **S3 / Supabase Storage** | pièces jointes, exports, archives de preuves |
| Observabilité | **OpenTelemetry + Sentry + logs structurés** | corréler un message à un envoi, une IP, un bounce |
| Secrets | **Vault / Doppler / KMS** | jamais de credentials SMTP dans le code ou en base en clair |
| Sécurité | rate limiting, signature des liens, SSRF, CSP, assainissement HTML, 2FA admin | surface d'attaque importante (liens publics) |

### 8.3 Découpage en services (recommandé)

1. **Core API** (contacts, campagnes, modèles, segments)
2. **Sender service** (pool, quotas, rotation, disjoncteur, réputation)
3. **Transport adapters** (SMTP générique, SES, Brevo, Twilio, OVH, HTTP générique) — *une interface, N implémentations*
4. **Consent service** (textes versionnés, preuves, registre, export, propagation)
5. **Tracking service** (pixel, clic signé, désinscription one-click) — sur un **domaine de tracking dédié** (protège la réputation du domaine d'envoi)
6. **Event collector** (webhooks, ARF, DLR) + **KPI service**

Cette séparation permet de changer de fournisseur sans toucher au métier (c'est déjà le cas dans le prototype : `src/transports.js`).

### 8.4 Contraintes de conformité à intégrer dès la conception

- **Minimisation** : ne stocker que les données nécessaires au comparatif ; pas de champs « libres » fourre-tout.
- **Chiffrement** au repos des preuves et coordonnées ; accès journalisé.
- **Durées de conservation** paramétrables par finalité (leads : 3 ans ; preuves : durée du consentement + prescription).
- **Hébergement UE** (Supabase EU, OVH, Scaleway) et DPA signés avec chaque sous-traitant.
- **AIPD (DPIA)** obligatoire probable : profilage à grande échelle + données potentielles de santé (mutuelle !) → risque élevé.
- **Données de santé** : un comparatif de mutuelles peut révéler des données de santé (art. 9 RGPD) → consentement explicite et base légale spécifique, chiffrement renforcé, durée courte. **Point à faire trancher par le DPO.**

---

## 9. Estimation des délais

### 9.1 Plan par lots

| Lot | Contenu | Durée | Dépendances |
|---|---|---|---|
| **L0 — Cadrage** | ateliers, choix des fournisseurs, validation juridique, DPIA, POC délivrabilité (ce prototype) | 1 sem. (S1) | — |
| **L1 — Socle & contacts** | auth, multi-comptes, schéma, import, dédoublonnage, validation, modèles | 3 sem. (S2–S4) | L0 |
| **L2 — Moteur d'envoi** | file, débit, pool SMTP, rotation, quotas, disjoncteur, reprises, connecteurs | 3 sem. (S3–S5) | L1 |
| **L3 — Tracking & consentement** | pixel, clics, pages publiques, double consentement, preuve, registre, export | 2,5 sem. (S5–S7) | L1 |
| **L4 — SMS** | passerelle, DLR, STOP, sender IDs, réconciliation | 2 sem. (S7–S9) | L2 |
| **L5 — KPI & alerting** | agrégats, dashboards, FBL/ARF, règles de pause, exports | 2,5 sem. (S8–S10) | L3, L4 |
| **L6 — Délivrabilité ops** | SPF/DKIM/DMARC, sous-domaines, MTA-STS, blocklist monitoring, warm-up tooling | 1,5 sem. (S9–S11) | L2 |
| **L7 — Durcissement & recette** | charge, sécurité, tests E2E, runbooks, mise en production | 2 sem. (S11–S12) | tous |

**Chevauchement possible avec 2 développeurs → MVP en 10 à 12 semaines.**

### 9.2 Ce qui ne dépend pas de l'équipe technique (à lancer en S1)

| Démarche | Durée | Bloque |
|---|---|---|
| Achat/configuration des domaines + DKIM/DMARC/MTA-STS | 2–5 j | tous les envois |
| **Warm-up des IP** | **3–6 semaines** | le volume de production |
| Enregistrement des sender IDs SMS auprès des opérateurs | 1–3 sem. | campagnes SMS |
| Adhésion aux boucles de rétroaction (Yahoo CFL, Microsoft JMRP/SNDS) | 1–4 sem. | KPI plaintes |
| Accès API Postmaster Tools (Google) | 1 sem. | supervision |
| Validation juridique (CGU, mentions, contrats partenaires, ORIAS) | 2–3 sem. | mise en production |
| Contrats DPA avec fournisseurs (SES/Brevo/Twilio) | 1–2 sem. | conformité |

### 9.3 Coûts indicatifs

| Poste | MVP | Production (100 k e-mails/mois + 20 k SMS) |
|---|---|---|
| Infra (Vercel + Supabase + Redis + workers) | 0–50 €/mois | 150–400 €/mois |
| ESP e-mail | 0–100 €/mois | 300–900 €/mois (IP dédiée incluse) |
| Passerelle SMS | à l'usage | 600–1 800 €/mois (20 k SMS) |
| Validation de base | — | 50–150 €/mois |
| Monitoring blocklists | — | 30–100 €/mois |
| **Développement MVP (78 j·h)** | **39 000 – 55 000 €** (500–700 €/j) | — |

---

## 10. Risques et décisions à prendre

| Risque | Impact | Mitigation |
|---|---|---|
| **Montage juridique non conforme** (bases achetées, « informatif ») | Très élevé : amendes, suspension, réputation détruite | refonte du sourcing : opt-in documenté, partenariats, co-registration ; validation avocat |
| Réputation détruite par un envoi à froid massif | délivrabilité < 50 %, blacklistage | warm-up, segmentation par engagement, volumes progressifs, arrêt automatique |
| Plaintes spam > 0,3 % | blocage Gmail/Outlook | ciblage, fréquence, contenu, désinscription visible |
| Données de santé (mutuelle) | RGPD art. 9, AIPD | minimisation, consentement explicite, chiffrement, hébergement UE |
| Dépendance à un fournisseur | rupture de service, hausse tarifaire | adaptateurs multiples (déjà prévu), bascule testée |
| Volumétrie SMS / filtrage opérateur | messages non délivrés | route de secours, monitoring DLR, sender ID enregistré |
| Dérive du tracking (cookies/liens) | conformité ePrivacy | liens signés, pas de cookie tiers sur le domaine de tracking |

**Décisions à valider avec le métier** :
1. Sourcing des contacts : **opt-in** (partenariats, co-registration, contenus) ou base achetée ? La seconde option est **rédhibitoire** en B2C.
2. Le comparatif est-il un service d'intermédiation (ORIAS) ou un simple média ? Impact sur les mentions et les contrats.
3. Les partenaires sont-ils nommés dans le consentement ? (recommandé : oui, ou catégories précisées)
4. Volume cible à 6 mois → détermine le choix IP dédiée vs ESP partagé.

---

## 11. Ce que démontre le prototype localhost livré

| Écran | Fonctionnalité réelle |
|---|---|
| **Vue d'ensemble** | KPI temps réel (envois, délivrés, bounces, ouverture, CTR, leads, plaintes, désinscriptions), entonnoir, alertes, flux d'événements |
| **Campagnes** | création, pool d'expéditeurs, cadence, **rotation après X envois**, lancement/pause/reprise, simulation de plainte et de désinscription |
| **Expéditeurs & rotation** | comptes SMTP multi-fournisseurs, quotas, IP dédiées, SPF/DKIM/DMARC, réputation, warm-up |
| **Contacts** | import CSV avec dédoublonnage, filtres, base légale, suppression manuelle |
| **Consentements** | deux textes versionnés + empreintes SHA-256, page publique, registre horodaté (IP, UA, hash), export CSV |
| **SMS** | sender IDs, quotas, rotation, KPI SMS, estimation de coût par segment |
| **Délivrabilité** | réputation par IP, domaines & authentification, plan de warm-up, FBL, one-click |
| **Journal** | journal brut filtrable (rotations, plaintes, consentements…) |

**Limites assumées** : transport en mode `mock` par défaut (aucun e-mail réel n'est envoyé) ; un seul niveau de rôle ; pas de multi-tenant ; SQLite au lieu de PostgreSQL ; pas d'ingestion de webhooks fournisseurs réels.

**Passer en envoi réel** : `MAIL_TRANSPORT=smtp SMTP_HOST=… SMTP_PORT=587 SMTP_USER=… SMTP_PASS=…` (client SMTP inclus, testé sur un sink local), ou `SMS_PROVIDER=twilio` avec les credentials du compte. Aucun code métier ne change : `src/transports.js` est la seule couture.

---

## 12. Recommandation finale

1. **Écarter définitivement la rotation d'IP via VPN/proxy** : inefficace, contre-productive, à risque contractuel et juridique.
2. **Construire la délivrabilité sur la réputation** : IP dédiées, sous-domaines, authentification stricte, warm-up, nettoyage de base, boucles de rétroaction.
3. **Garder la rotation des expéditeurs**, mais comme outil de **capacité et de répartition de charge**, avec quotas, disjoncteurs et traçabilité par message.
4. **Faire du consentement un produit à part entière** : versionné, horodaté, prouvable, retirable en un clic, exportable — c'est à la fois l'obligation légale et l'actif commercial (le lead qualifié).
5. **Cadrer le juridique avant la production** : le sourcing des contacts et le statut de l'intermédiation conditionnent tout le reste. Un MVP techniquement parfait sur une base non consentie sera un échec commercial et juridique.
6. **Démarrer maintenant les démarches à délai long** (warm-up, sender IDs, FBL) : elles déterminent la date de mise en production bien plus que le code.

**Prochaine étape proposée** : atelier de cadrage de 2 jours (métier + DPO + technique), validation du sourcing des contacts, puis lancement du lot L1.

---

### Annexes

- `README.md` — lancement du prototype, variables d'environnement, endpoints.
- Code : `server.js`, `src/engine.js` (moteur/rotation), `src/transports.js` (adaptateurs), `src/smtp.js` (client SMTP), `src/routes.js` (API + pages publiques), `src/db.js` (schéma), `public/` (interface).
- Références à vérifier : Google *Email sender guidelines* (2024), RFC 8058 (one-click unsubscribe), RFC 5965 (ARF), CNIL — *La prospection commerciale par courrier électronique* et *Lignes directrices sur le consentement*, art. L. 34-5 CPCE, art. L. 223-1 C. conso (Bloctel), ORIAS.
