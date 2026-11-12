# Passage à niveau automatisé – Interface web

Interface de supervision du projet Arduino (feu tricolore + barrière + 2 capteurs à ultrasons).
Pour l'instant il n'y a **pas de base de données** : les données sont gardées en mémoire
sur le serveur (elles sont remises à zéro à chaque redémarrage).

## Contenu

```
passage-niveau-web/
├── package.json      → dépendances (Express) et commande de démarrage
├── server.js         → serveur Node.js + routes API (/api/...)
└── public/
    ├── index.html    → la page
    ├── style.css     → le style
    └── app.js        → la simulation et la logique de l'interface
```

## Lancer en local

```bash
npm install
npm start
```

Puis ouvrir http://localhost:3000

## Déployer sur Render

1. Mettre ce dossier sur un dépôt GitHub.
2. Sur render.com : **New → Web Service** → choisir le dépôt.
3. Réglages :
   - **Runtime** : Node
   - **Build Command** : `npm install`
   - **Start Command** : `npm start`
   - **Instance type** : Free
4. Cliquer sur **Create Web Service**. Render donne une adresse en `https://....onrender.com`.

## Routes API (prêtes pour le SQL)

| Méthode | Route              | Rôle                               |
|---------|--------------------|------------------------------------|
| GET     | /api/health        | Vérifie que le serveur répond      |
| GET     | /api/passages      | Liste des passages                 |
| POST    | /api/passages      | Enregistre un passage              |
| GET     | /api/parametres    | Lit les paramètres                 |
| PUT     | /api/parametres    | Modifie les paramètres             |

Dans `server.js`, les lignes marquées `TODO SQL` sont celles à remplacer par des requêtes
quand la base de données (par exemple Render PostgreSQL) sera ajoutée.
