// =====================================================
// Interface - Passage à niveau automatisé
// La machine à états reprend exactement la logique
// du code Arduino (LIBRE → ORANGE → FERMETURE →
// ATTENTE_SORTIE → DEGAGEMENT → OUVERTURE → LIBRE).
// Pour l'instant tout est simulé dans le navigateur.
// =====================================================

const API = "/api";

const PARAMS_DEFAUT = {
  duree_orange: 2000,
  duree_fermeture: 1000,
  duree_securite: 2000,
  duree_ouverture: 1000,
  distance_detection: 12,
  angle_ouvert: 0,
  angle_ferme: 90,
};

let params = { ...PARAMS_DEFAUT };
let passages = [];
let apiDisponible = false;

// ---------- Géométrie de la scène ----------
const CAPTEUR1_X = 110;
const CAPTEUR2_X = 690;
const CROISEMENT_X = 350;
const LONGUEUR_TRAIN = 252;
const TRAIN_DEPART = -LONGUEUR_TRAIN - 40;
const TRAIN_FIN = 860;

// ---------- État du système (comme sur l'Arduino) ----------
const sys = {
  etat: "LIBRE",
  debutEtat: performance.now(),
  trainVuSortie: false,
  feu: { rouge: false, orange: false, vert: true },
  barriereCible: 0,     // 0 = ouverte, 1 = fermée
  barriere: 0,          // position animée
  trainX: TRAIN_DEPART,
  trainActif: false,
  vitesse: 70,          // px / s
  debutFermeture: null,
  detectionDate: null,
};

// ---------- Raccourcis DOM ----------
const $ = (id) => document.getElementById(id);
const el = {
  train: $("train"),
  bras: $("barriere-bras"),
  ledR: $("led-rouge"),
  ledO: $("led-orange"),
  ledV: $("led-vert"),
  c1: $("txt-c1"),
  c2: $("txt-c2"),
  s1: $("sensor1-box"),
  s2: $("sensor2-box"),
  b1: $("beam1"),
  b2: $("beam2"),
  badge: $("badge-etat"),
  timer: $("timer"),
  log: $("log"),
  btnTrain: $("btn-train"),
};

// ---------- Traverses de la voie ----------
(function dessinerTraverses() {
  const g = $("traverses");
  for (let x = 6; x < 800; x += 26) {
    if (x > 340 && x < 450) continue; // pas de traverses sur la route
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", x);
    r.setAttribute("y", 142);
    r.setAttribute("width", 10);
    r.setAttribute("height", 44);
    r.setAttribute("class", "traverse");
    g.appendChild(r);
  }
})();

// ---------- Journal ----------
function log(msg, type = "") {
  const d = new Date();
  const t = d.toLocaleTimeString("fr-FR");
  const line = document.createElement("div");
  line.innerHTML = `<span class="t">${t}</span><span class="${type}">${msg}</span>`;
  el.log.appendChild(line);
  el.log.scrollTop = el.log.scrollHeight;
}

// ---------- Fonctions équivalentes à l'Arduino ----------
function feu(rouge, orange, vert) {
  sys.feu = { rouge, orange, vert };
}

function changerEtat(nouvelEtat) {
  sys.etat = nouvelEtat;
  sys.debutEtat = performance.now();
}

// Distance simulée vue par un capteur à ultrasons
function mesurerDistance(capteurX) {
  const avant = sys.trainX + LONGUEUR_TRAIN;
  const arriere = sys.trainX;
  if (sys.trainActif && capteurX >= arriere && capteurX <= avant) {
    return 5 + Math.random() * 2;           // le train est devant le capteur
  }
  return 140 + Math.random() * 8;           // rien devant
}

function trainDetecte(distance) {
  return distance > 0 && distance <= params.distance_detection;
}

// ---------- Boucle principale (équivalent de loop()) ----------
let dernierTick = performance.now();

function loop(maintenant) {
  const dt = (maintenant - dernierTick) / 1000;
  dernierTick = maintenant;

  // Déplacement du train
  if (sys.trainActif) {
    sys.trainX += sys.vitesse * dt;
    if (sys.trainX > TRAIN_FIN) {
      sys.trainActif = false;
      sys.trainX = TRAIN_DEPART;
    }
  }

  const d1 = mesurerDistance(CAPTEUR1_X);
  const d2 = mesurerDistance(CAPTEUR2_X);
  const entree = trainDetecte(d1);
  const sortie = trainDetecte(d2);
  const temps = maintenant - sys.debutEtat;

  switch (sys.etat) {
    case "LIBRE":
      if (entree) {
        log("TRAIN DETECTE !", "warn");
        feu(false, true, false);
        sys.trainVuSortie = false;
        sys.detectionDate = new Date();
        changerEtat("ORANGE");
      }
      break;

    case "ORANGE":
      if (temps >= params.duree_orange) {
        log("FEU ROUGE");
        feu(true, false, false);
        log("FERMETURE BARRIERE");
        sys.barriereCible = 1;
        sys.debutFermeture = maintenant;
        changerEtat("FERMETURE");
      }
      break;

    case "FERMETURE":
      if (temps >= params.duree_fermeture) {
        log("BARRIERE FERMEE", "err");
        changerEtat("ATTENTE_SORTIE");
      }
      break;

    case "ATTENTE_SORTIE":
      if (sortie) sys.trainVuSortie = true;
      if (sys.trainVuSortie && !sortie) {
        log("TRAIN A QUITTE LE CAPTEUR");
        changerEtat("DEGAGEMENT");
      }
      break;

    case "DEGAGEMENT":
      if (sortie) {
        changerEtat("ATTENTE_SORTIE");
      } else if (temps >= params.duree_securite) {
        log("OUVERTURE BARRIERE");
        sys.barriereCible = 0;
        changerEtat("OUVERTURE");
      }
      break;

    case "OUVERTURE":
      if (temps >= params.duree_ouverture) {
        feu(false, false, true);
        log("PASSAGE LIBRE", "ok");
        enregistrerPassage(maintenant - sys.debutFermeture);
        changerEtat("LIBRE");
      }
      break;
  }

  // Animation de la barrière (le servo met ~0,6 s pour tourner)
  const pas = dt / 0.6;
  if (sys.barriere < sys.barriereCible) sys.barriere = Math.min(sys.barriereCible, sys.barriere + pas);
  if (sys.barriere > sys.barriereCible) sys.barriere = Math.max(sys.barriereCible, sys.barriere - pas);

  dessiner(d1, d2, entree, sortie, temps);
  requestAnimationFrame(loop);
}

// ---------- Affichage ----------
function dessiner(d1, d2, entree, sortie, temps) {
  el.train.setAttribute("transform", `translate(${sys.trainX.toFixed(1)} 0)`);
  el.bras.setAttribute("transform", `rotate(${(-90 * (1 - sys.barriere)).toFixed(1)})`);

  el.ledR.classList.toggle("on", sys.feu.rouge);
  el.ledO.classList.toggle("on", sys.feu.orange);
  el.ledV.classList.toggle("on", sys.feu.vert);

  el.c1.textContent = `${d1.toFixed(1)} cm`;
  el.c2.textContent = `${d2.toFixed(1)} cm`;
  el.s1.classList.toggle("on", entree);
  el.s2.classList.toggle("on", sortie);
  el.b1.classList.toggle("on", entree);
  el.b2.classList.toggle("on", sortie);

  el.badge.textContent = sys.etat;
  el.badge.className = "badge" + (sys.feu.orange ? " orange" : sys.feu.rouge ? " rouge" : "");
  el.timer.textContent = sys.etat === "LIBRE" ? "—" : `${(temps / 1000).toFixed(1)} s`;

  const ordre = ["LIBRE", "ORANGE", "FERMETURE", "ATTENTE_SORTIE", "DEGAGEMENT", "OUVERTURE"];
  const idx = ordre.indexOf(sys.etat);
  document.querySelectorAll("#steps li").forEach((li, i) => {
    li.classList.toggle("active", i === idx);
    li.classList.toggle("done", idx > 0 && i > 0 && i < idx);
  });

  const angle = sys.barriere >= 0.99 ? "Fermée" : sys.barriere <= 0.01 ? "Ouverte" : "En mouvement";
  $("stat-barriere").textContent = angle;

  el.btnTrain.disabled = sys.trainActif || sys.etat !== "LIBRE";
}

// ---------- Actions ----------
el.btnTrain.addEventListener("click", () => {
  if (sys.trainActif) return;
  // Vitesse calculée pour que le train arrive au croisement
  // juste après la fermeture de la barrière
  const tempsAvantCroisement = (params.duree_orange + params.duree_fermeture) / 1000 + 0.7;
  sys.vitesse = Math.max(25, (CROISEMENT_X - CAPTEUR1_X) / tempsAvantCroisement);
  sys.trainX = TRAIN_DEPART;
  sys.trainActif = true;
  log("Simulation : un train approche...");
});

$("btn-reset").addEventListener("click", () => {
  sys.trainActif = false;
  sys.trainX = TRAIN_DEPART;
  sys.barriereCible = 0;
  sys.trainVuSortie = false;
  feu(false, false, true);
  changerEtat("LIBRE");
  log("Système réinitialisé", "ok");
});

$("btn-clear-log").addEventListener("click", () => (el.log.innerHTML = ""));

// ---------- Onglets ----------
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    $("tab-" + tab.dataset.tab).classList.add("active");
    if (tab.dataset.tab === "historique") afficherHistorique();
  });
});

// ---------- Appels API (avec repli local si le serveur ne répond pas) ----------
async function api(chemin, options = {}) {
  const res = await fetch(API + chemin, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

async function enregistrerPassage(dureeMs) {
  const passage = {
    date_detection: (sys.detectionDate || new Date()).toISOString(),
    duree_fermeture_ms: Math.round(dureeMs),
    statut: "OK",
  };
  try {
    if (!apiDisponible) throw new Error("hors ligne");
    const cree = await api("/passages", { method: "POST", body: JSON.stringify(passage) });
    passages.unshift(cree);
  } catch {
    passages.unshift({ id: (passages[0]?.id || 0) + 1, ...passage });
  }
  majStats();
  afficherHistorique();
}

// ---------- Statistiques ----------
function memeJour(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function majStats() {
  const aujourdHui = new Date();
  const duJour = passages.filter((p) => memeJour(new Date(p.date_detection), aujourdHui));
  $("stat-passages").textContent = duJour.length;

  if (passages.length) {
    const moy = passages.reduce((s, p) => s + p.duree_fermeture_ms, 0) / passages.length;
    $("stat-moyenne").textContent = `${(moy / 1000).toFixed(1)} s`;
    $("stat-dernier").textContent = new Date(passages[0].date_detection)
      .toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  } else {
    $("stat-moyenne").textContent = "–";
    $("stat-dernier").textContent = "–";
  }
}

// ---------- Historique ----------
function passagesFiltres() {
  const f = $("filtre-date").value;
  if (!f) return passages;
  const [a, m, j] = f.split("-").map(Number);
  const cible = new Date(a, m - 1, j);
  return passages.filter((p) => memeJour(new Date(p.date_detection), cible));
}

function afficherHistorique() {
  const liste = passagesFiltres();
  const tbody = $("table-passages");
  tbody.innerHTML = liste
    .map((p) => {
      const d = new Date(p.date_detection);
      return `<tr>
        <td class="mono">${p.id}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td class="mono">${(p.duree_fermeture_ms / 1000).toFixed(1)} s</td>
        <td><span class="pill">${p.statut}</span></td>
      </tr>`;
    })
    .join("");
  $("table-vide").hidden = liste.length > 0;
}

$("filtre-date").addEventListener("change", afficherHistorique);

$("btn-export").addEventListener("click", () => {
  const lignes = [["id", "date_detection", "duree_fermeture_ms", "statut"]];
  passagesFiltres().forEach((p) => lignes.push([p.id, p.date_detection, p.duree_fermeture_ms, p.statut]));
  const csv = lignes.map((l) => l.join(";")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "passages.csv";
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------- Paramètres ----------
const form = $("form-params");

function remplirFormulaire() {
  for (const [cle, val] of Object.entries(params)) {
    if (form.elements[cle]) form.elements[cle].value = val;
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nouveaux = {};
  for (const cle of Object.keys(PARAMS_DEFAUT)) nouveaux[cle] = Number(form.elements[cle].value);

  try {
    if (!apiDisponible) throw new Error("hors ligne");
    params = await api("/parametres", { method: "PUT", body: JSON.stringify(nouveaux) });
  } catch {
    params = nouveaux;
  }
  $("form-msg").textContent = "Paramètres enregistrés ✓";
  setTimeout(() => ($("form-msg").textContent = ""), 2500);
  log("Paramètres mis à jour", "ok");
});

$("btn-defaut").addEventListener("click", () => {
  params = { ...PARAMS_DEFAUT };
  remplirFormulaire();
});

// ---------- Démarrage (équivalent de setup()) ----------
async function init() {
  try {
    await api("/health");
    apiDisponible = true;
    params = await api("/parametres");
    passages = await api("/passages");
    $("connexion").classList.add("online");
    $("connexion-texte").textContent = "Serveur connecté · simulation";
  } catch {
    apiDisponible = false;
    $("connexion-texte").textContent = "Mode simulation (hors ligne)";
  }

  remplirFormulaire();
  majStats();
  afficherHistorique();
  feu(false, false, true);
  log("SYSTEME PRET", "ok");
  log("En attente du train...");
  requestAnimationFrame(loop);
}

init();
