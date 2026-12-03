# Passage à niveau automatisé – Interface web

Interface de supervision de la maquette Arduino : passage à niveau avec 2 barrières (servos SG90),
2 feux tricolores route, 2 capteurs à ultrasons HC-SR04, et un passage piéton avec son feu et son bouton.

Le site propose :

- **Tableau de bord** : simulation animée du croisement (train, barrières, feux, capteurs, piéton) et moniteur série.
- **Passage piéton** : compteur des appuis sur le bouton (total, aujourd'hui, 7 derniers jours, dernier appui),
  graphique par jour et liste des derniers appuis, avec export CSV.
- **Historique des trains** : tous les passages avec leur durée de fermeture, filtre par date, export CSV.
- **Paramètres** : délais, distance de détection, angles des servos, durée du feu piéton.

Chaque appui sur le bouton piéton est enregistré dans la base de données, qu'il vienne de la
**maquette** (via le pont série) ou de la **simulation** sur le site.

## Contenu

```
Arduino-main/
├── package.json        → dépendances (Express, pg) et commande de démarrage
├── server.js           → serveur Node.js + routes API (/api/...)
├── db.js               → accès à la base (PostgreSQL, ou mémoire si pas de base)
├── public/
│   ├── index.html      → la page
│   ├── style.css       → le style
│   └── app.js          → simulation et logique de l'interface
└── pont-serie/
    ├── package.json
    └── pont-serie.js   → relaie les messages de l'Arduino (USB) vers le site
```

## Base de données

Trois tables, créées automatiquement au premier démarrage :

| Table           | Colonnes                                                              |
|-----------------|-----------------------------------------------------------------------|
| `appuis_pieton` | `id`, `date_appui`, `source` (`maquette` ou `simulation`)             |
| `passages`      | `id`, `date_detection`, `duree_fermeture_ms`, `statut`, `source`      |
| `parametres`    | `cle`, `valeur`                                                       |

Exemples de requêtes SQL utiles pour l'oral :

```sql
-- Nombre total d'appuis sur le bouton piéton
SELECT COUNT(*) FROM appuis_pieton;

-- Nombre d'appuis par jour
SELECT DATE(date_appui AT TIME ZONE 'Europe/Paris') AS jour, COUNT(*)
FROM appuis_pieton GROUP BY jour ORDER BY jour DESC;

-- Seulement ceux de la vraie maquette
SELECT COUNT(*) FROM appuis_pieton WHERE source = 'maquette';
```

Sans la variable `DATABASE_URL`, le serveur fonctionne quand même, mais garde tout **en mémoire**
(remis à zéro à chaque redémarrage). Le bandeau en haut à droite du site indique le mode utilisé.

## Lancer en local

```bash
npm install
npm start
```

Puis ouvrir http://localhost:3000. Pour tester avec une base locale :

```bash
DATABASE_URL=postgres://utilisateur:motdepasse@localhost:5432/passage npm start
```

## Déployer sur Render (avec la base)

1. Mettre ce dossier sur un dépôt GitHub.
2. Créer la base, au choix :
   - **Render** : *New → Postgres*, type *Free*. Attention : une base gratuite Render **expire au bout de 30 jours**.
   - **Neon** (neon.tech) : gratuit et sans expiration. Créer un projet et copier la *connection string*.
3. Sur Render : **New → Web Service** → choisir le dépôt.
   - **Runtime** : Node
   - **Build Command** : `npm install`
   - **Start Command** : `npm start`
   - **Instance type** : Free
4. Dans **Environment**, ajouter la variable `DATABASE_URL` avec l'adresse de la base
   (pour une base Render, prendre l'*Internal Database URL*).
5. **Create Web Service**. Le bandeau du site doit afficher « Base de données connectée ».

## Relier la vraie maquette au site

L'Arduino Mega n'a pas de Wi-Fi : le programme `pont-serie` tourne sur l'ordinateur branché
en USB à la carte, lit le moniteur série et envoie les événements au site.

### 1. Dans le code Arduino (.ino)

Ajouter un `Serial.println` à l'endroit où l'appui sur le bouton est détecté :

```cpp
// Détection d'un appui (front montant) sur le bouton piéton
bool etatBouton = digitalRead(PIN_BOUTON_PIETON);
if (etatBouton == LOW && dernierEtatBouton == HIGH) {   // LOW = appuyé avec INPUT_PULLUP
  Serial.println("BOUTON PIETON");                     // ← ligne lue par le pont série
  // ... la séquence du feu piéton existante ...
}
dernierEtatBouton = etatBouton;
```

Le pont reconnaît aussi `TRAIN DETECTE`, `FERMETURE BARRIERE` et `PASSAGE LIBRE` pour enregistrer
les passages de train réels avec leur durée. Le moniteur série de l'IDE Arduino doit être **fermé**
pendant que le pont tourne (un seul programme peut utiliser le port).

### 2. Lancer le pont sur l'ordinateur

```bash
cd pont-serie
npm install
node pont-serie.js                                   # affiche la liste des ports
node pont-serie.js COM3 https://mon-site.onrender.com
```

Vitesse par défaut : 9600 bauds (sinon : `BAUD=115200 node pont-serie.js ...`).
Les appuis apparaissent sur le site en quelques secondes, marqués « Maquette ».

## Routes API

| Méthode | Route               | Rôle                                           |
|---------|---------------------|------------------------------------------------|
| GET     | /api/health         | État du serveur et type de stockage            |
| GET     | /api/passages       | Liste des passages (`?limite=200`)             |
| POST    | /api/passages       | Enregistre un passage                          |
| POST    | /api/pieton         | Enregistre un appui `{ "source": "maquette" }` |
| GET     | /api/pieton         | Derniers appuis (`?limite=50`)                 |
| GET     | /api/pieton/stats   | Total, aujourd'hui, 7 jours, dernier appui     |
| GET     | /api/parametres     | Lit les paramètres                             |
| PUT     | /api/parametres     | Modifie les paramètres                         |
