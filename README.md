# Brio — boutique de Noël Biscotte (retrait uniquement)

Site de commande en ligne pour une boulangerie : peu de références, **aucune livraison**, retrait sur un créneau dans un point de retrait.

## Fonctionnalités

**Côté client**
- Catalogue et panier (conservé dans le navigateur)
- Choix du jour, puis du créneau à côté de son point de retrait (capacité limitée par créneau)
- Délai minimum avant retrait (24 h par défaut, modifiable)
- Paiement par carte (Stripe Checkout), par virement (IBAN et référence affichés) ou en espèces au retrait
- Page de suivi de commande, emails de confirmation et rappel la veille du retrait

**Back-office (`/admin`)**
- Tableau de bord : retraits du jour et du lendemain, virements en attente
- Commandes : regroupées par jour de retrait (aujourd'hui et les jours à venir d'abord), avec pour chaque jour les articles identiques rassemblés (« À préparer ») ; filtres, recherche, changement de statut (prête, retirée, annulée), paiement reçu, emails au client
- Impression : feuille par jour avec la liste des préparations (articles rassemblés, détail par point de retrait) et le détail des commandes par point (créneau, client, articles, reste à encaisser, case à cocher) ; préparations seules ou commandes seules au choix, pour les commandes affichées par les filtres, un jour, ou une seule commande
- Archivage des commandes payées (une à une, ou toutes celles affichées) : elles quittent la liste mais restent comptées dans la production, le tableau de bord, l'export et la capacité des créneaux
- Production : quantités à préparer par jour et par point de retrait (imprimable) et export CSV
- Produits : création, modification, photo, masquage
- Points de retrait et créneaux sur une seule page : sous chaque point, on choisit un ou plusieurs jours et l'horaire habituel est déjà rempli (un créneau par jour, ou la plage découpée en créneaux réguliers) ; « Retirer » enlève un créneau en un clic (fermé plutôt que supprimé s'il a des commandes), le nombre de commandes max se modifie directement dans la liste
- Paramètres : ouverture ou fermeture des commandes, délai, modes de paiement, IBAN, email de notification, rappel de la veille (activation et heure d'envoi)

## Stack

Next.js 16 (App Router, Server Actions), PostgreSQL + Prisma 7, Tailwind CSS 4, Stripe, Nodemailer (SMTP).

## Développement local

```bash
cp .env.example .env      # puis compléter
npm install
npx prisma migrate dev    # crée les tables
npm run dev
```

Back-office : http://localhost:3000/admin (mot de passe = `ADMIN_PASSWORD`).

## Tests

```bash
createdb brio_test        # une fois : base réservée aux tests
npm test                  # ou npm run test:watch
npm run typecheck
npm run lint
```

Les tests (Vitest, dossier `tests/`) tournent sur une vraie base PostgreSQL, `TEST_DATABASE_URL`, qu'ils migrent puis **vident avant chaque test** : son nom doit contenir « test », et ce n'est jamais celle de `DATABASE_URL`. Ils couvrent la création de commande (prix recalculés, refus, capacité des créneaux y compris sous commandes simultanées), les paiements, le rappel de la veille, les fuseaux et changements d'heure, les limites de débit, la session admin, l'export CSV et le contrôle des photos. Aucun email ne part et Stripe n'est pas appelé.

La CI GitHub (`.github/workflows/ci.yml`) lance lint, types, tests et build à chaque push sur `main` et sur chaque pull request. Pour que Railway attende son résultat avant de déployer : service web → Settings → « Wait for CI ».

## Déploiement (Railway)

1. Un service **PostgreSQL** et un service pour ce dépôt GitHub.
2. Variables du service web : `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `APP_URL`, et, si besoin, Stripe et SMTP (voir `.env.example`).
3. `npm run build` puis `npm start` (qui applique automatiquement les migrations avec `prisma migrate deploy`).

### Stripe
- Mettre `STRIPE_SECRET_KEY`.
- Créer un webhook vers `https://<domaine>/api/stripe/webhook` avec les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded` et `checkout.session.expired`, puis mettre `STRIPE_WEBHOOK_SECRET`.
- Une commande par carte bloque son créneau 40 minutes ; elle est annulée automatiquement si elle n'est pas payée.
- Annuler dans l'admin une commande payée par carte ne rembourse pas le client : le remboursement se fait dans le tableau de bord Stripe.

### Emails
N'importe quel SMTP fonctionne (Gmail avec un mot de passe d'application, OVH, Brevo, Resend SMTP…). Sans configuration SMTP, les emails sont seulement écrits dans les logs.

Le rappel de la veille est envoyé par le serveur lui-même (`src/instrumentation.ts`, vérification toutes les 10 minutes) : le service doit donc rester allumé, sans mise en veille (option « Serverless » de Railway désactivée). Un arrêt court est sans conséquence : au redémarrage, les rappels dus le jour même partent dans la minute. Chaque commande n'est rappelée qu'une fois, même avec plusieurs instances, et un envoi en échec est retenté au passage suivant.

### Sauvegardes
Toutes les données sont dans PostgreSQL, photos produit comprises. Activer une sauvegarde planifiée du volume : service Postgres → onglet Backups → planification quotidienne. Avant une opération risquée, une sauvegarde manuelle se lance au même endroit.

## Sécurité

- Chaque page et chaque action de `/admin` appelle `requireAdmin()` avant de lire des données, et `src/proxy.ts` bloque `/admin/*` en amont. Toute nouvelle page admin doit faire de même : le contrôle du layout seul ne protège pas les données de la page.
- `SESSION_SECRET` doit être défini en production (longue chaîne aléatoire). Le changer déconnecte toutes les sessions admin.
- Connexion admin : 5 essais ratés par adresse IP par quart d'heure. Commandes : 8 par adresse IP par 10 minutes, 5 par adresse email par heure. Les compteurs sont en base (table `RateLimit`) : ils survivent aux redéploiements et valent pour toutes les instances. Les clés sont hachées (ni IP ni email en clair) et se basent sur l'en-tête `X-Real-IP` posé par Railway.
- Photos produit : JPG, PNG, WebP, GIF ou AVIF uniquement, reconnus d'après le contenu du fichier.
