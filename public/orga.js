import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  setPersistence,
  browserLocalPersistence,
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  collection,
  onSnapshot,
  query,
  where,

} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-functions.js";
import { firebaseConfig, REGION } from "/firebase-config.js";
const app = initializeApp(firebaseConfig),
  auth = getAuth(app),
  db = getFirestore(app),
  functions = getFunctions(app, REGION),
  $ = (id) => document.getElementById(id);
await setPersistence(auth, browserLocalPersistence);
const calls = {
  field: httpsCallable(functions,"fieldAction"),
  session: httpsCallable(functions, "orgaUpdateSession"),
  gameplay: httpsCallable(functions, "orgaUpdateGameplay"),
  content: httpsCallable(functions, "orgaUpdateContent"),
  player: httpsCallable(functions, "orgaPatchPlayer"),
  cancelMission: httpsCallable(functions, "orgaCancelMission"),
  announce: httpsCallable(functions, "orgaSendAnnouncement"),
  reset: httpsCallable(functions, "orgaResetSession"),
  resetPlayer: httpsCallable(functions, "orgaResetPlayer"),
  printQr: httpsCallable(functions, "orgaPrintQr"),
};
let state = {
  sessionId: null,
  session: null,
  gameplay: {},
  players: [],
  missions: [],
  duels: [],
  gangs: [],
  items: [],
  places: [],
  templates: [],
  boards: {},
  logs: [],
  contentMode: "items",
};
const sessionSubscriptions = [];
const unsubs = [];
const load = (show, text = "Chargement...") => {
  $("orgaLoader").classList.toggle("hidden", !show);
  $("orgaLoader").querySelector("span").textContent = text;
};
function money(n) {
  return Number(n || 0).toLocaleString("fr-BE") + " $";
}
function fmtTime(ts) {
  try {
    return (
      ts?.toDate().toLocaleTimeString("fr-BE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) ||
      "—"
    );
  } catch {
    return "—";
  }
}
function safe(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

let busy = false,
  feedbackTimeout,
  cardsDownloading = false,
  sessionDraft = false,
  gameplayDraft = false;
let selectedPlayer = null,
  initialPlayer = null;
const panel = $("playerPanel"),
  playerForm = $("playerForm"),
  drafts = new Map();
const locked = () => !state.session?.status || ["ended", "resetting"].includes(state.session.status);
function notify(message, error = false) {
  const node = $("feedback");
  clearTimeout(feedbackTimeout);
  node.textContent = message;
  node.classList.toggle("error", error);
  node.hidden = false;
  feedbackTimeout = setTimeout(() => (node.hidden = true), error ? 8000 : 3400);
}
function report(error) {
  if (panel.open) $("playerError").textContent = error.message || "Action impossible.";
  else notify(error.message || "Action impossible.", true);
}
async function call(name, data = {}, msg = "Enregistrement…") {
  if (busy) throw new Error("Une action est déjà en cours.");
  busy = true;
  $("feedback").hidden = true;
  load(true, msg);
  if (panel.open) panel.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    const result = await calls[name](data);
    if (name !== "field" && name !== "printQr" && name !== "reset")
      notify(
        {
          player: "Fiche mise à jour.",
          content: "Modifications enregistrées.",
          gameplay: "Règles enregistrées.",
          resetPlayer: "Carte libérée.",
          cancelMission: "Mission annulée.",
          announce: data.active ? "Annonce diffusée." : "Annonce retirée.",
          session: data.patch?.status
            ? {
                open: state.session?.status === "pause" ? "Partie reprise." : "Partie ouverte.",
                pause: "Partie en pause.",
                ended: "Partie terminée.",
              }[data.patch.status]
            : "Configuration enregistrée.",
        }[name],
      );
    return result;
  } finally {
    busy = false;
    load(false);
    panel.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
}
function handle(target, event, handler) {
  target.addEventListener(event, async (e) => {
    if (event === "submit") e.preventDefault();
    try {
      await handler(e);
    } catch (error) {
      report(error);
    }
  });
}
function syncWarning(message) {
  $("syncWarning").textContent = message;
  $("syncWarning").hidden = !message;
}
function stopDashboard() {
  for (const stop of [...unsubs.splice(0), ...sessionSubscriptions.splice(0)]) stop();
  state.sessionId = null;
  state.session = null;
  state.players = [];
  state.duels = [];
  state.missions = [];
  state.boards = {};
  state.logs = [];
  drafts.clear();
  sessionDraft = false;
  gameplayDraft = false;
  panel.close();
}
function watch(ref, callback, stops = unsubs) {
  stops.push(
    onSnapshot(ref, callback, () =>
      syncWarning("Une partie des données n’est plus synchronisée. Rechargez la régie pour réessayer."),
    ),
  );
}
const ORGA_EMAIL = "gkerckhofs@gmail.com";
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

$("googleLoginBtn").addEventListener("click", async () => {
  $("loginMessage").textContent = "Connexion Google...";
  try {
    const result = await signInWithPopup(auth, provider);
    const email = String(result.user?.email || "").toLowerCase();
    if (email !== ORGA_EMAIL) {
      $("loginMessage").textContent = `Accès refusé pour ${email || "ce compte"}.`;
    }
  } catch (e) {
    $("loginMessage").textContent = e?.message || "Impossible d'ouvrir la connexion Google.";
  }
});

$("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  location.reload();
});

onAuthStateChanged(auth, async (user) => {
  const email = String(user?.email || "").toLowerCase();
  const allowed = !!user && email === ORGA_EMAIL && user.emailVerified === true;
  $("loginPanel").classList.toggle("hidden", allowed);
  $("dashboard").classList.toggle("hidden", !allowed);
  $("sessionBadge").textContent = allowed ? "ORGA" : "Connexion";
  if ($("orgaAccount")) $("orgaAccount").textContent = user?.email || "—";
  $("openScreen").hidden = !allowed;
  if (!allowed) stopDashboard();
  if (!user) {
    $("loginMessage").textContent = "Utilisez le compte Google autorisé.";
    return;
  }
  if (!allowed) {
    $("loginMessage").textContent =
      `Le compte ${user.email || "connecté"} n'est pas autorisé. Cliquez de nouveau sur Connexion Google pour choisir un autre compte.`;
    return;
  }
  try {
    await user.getIdToken(true);
    if (auth.currentUser?.uid === user.uid) startDashboard();
  } catch {
    syncWarning("La connexion a échoué. Rechargez la page pour réessayer.");
  }
});

function startDashboard() {
  if (unsubs.length) return;
  renderPhaseControls();
  watch(doc(db, "config", "activeSession"), (snap) => {
    const id = snap.data()?.sessionId;
    if (id === state.sessionId) return;
    sessionSubscriptions.splice(0).forEach((stop) => stop());
    state.sessionId = id;
    state.session = null;
    state.players = [];
    state.duels = [];
    state.missions = [];
    sessionDraft = false;
    panel.close();
    renderPhaseControls();
    if (!id) {
      syncWarning("Aucune partie active n’a été trouvée.");
      return;
    }
    watch(
      doc(db, "sessions", id),
      (snap) => {
        state.session = snap.data();
        if (!state.session) syncWarning("Cette partie est introuvable.");
        renderLive();
        renderPlayers();
        renderHistory();
        renderSettingsSession();
        renderPhaseControls();
      },
      sessionSubscriptions,
    );
    for (const key of ["players", "missions", "duels","logs"]) {
      watch(
        query(collection(db, key), where("sessionId", "==", id)),
        (snap) => {
          state[key] = snap.docs.map((d) => ({ ...d.data(), [key === "players" ? "uid" : "id"]: d.id }));
          if (key==="logs") {
            state.logs.sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
            renderHistory();
            return;
          }
          renderLive();
          if (key === "players") renderPlayers();
        },
        sessionSubscriptions,
      );
    }
  });
  watch(doc(db, "config", "gameplay"), (snap) => {
    state.gameplay = { ...gameDefaults, ...snap.data() };
    renderGameplay();
    renderLive();
  });
  for (const [key, path] of Object.entries({
    templates: "missionTemplates",
    items: "items",
    places: "places",
    gangs: "gangs",
  })) {
    watch(collection(db, path), (snap) => {
      state[key] = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      if (key === "templates") renderEditors(key);
      if (key === state.contentMode) renderEditors(key);
      if (key === "gangs") renderSettingsSession();
    });
  }
  for (const [name, path] of Object.entries({
    wanted: "mostWanted",
    gangs: "gangs",
    announcement: "announcement",
  })) {
    watch(doc(db, "publicBoards", path), (snap) => {
      state.boards[name] = snap.data() || {};
      renderLive();
      renderAnnouncement();
    });
  }
}
const phaseNames = {
  preparation: "Préparation",
  open: "En direct",
  pause: "En pause",
  ended: "Terminée",
  resetting: "Réinitialisation",
};
function renderPhaseControls() {
  const phase = state.session?.status;
  const frozen = locked();
  if (frozen) panel.close();
  document.querySelectorAll("[data-player-cards]").forEach((b) => (b.disabled = frozen || cardsDownloading));
  document
    .querySelectorAll(
      "#sessionForm button,#saveGameplayBtn,#announceForm button,#missionConfigList button,#contentEditors button,#liveMissions button",
    )
    .forEach((b) => (b.disabled = frozen));
  $("newSessionBtn").disabled = !phase;
  $("newSessionBtn").textContent =
    phase === "resetting" ? "Reprendre la réinitialisation" : "Nouvelle partie";
  $("resetSessionBtn").disabled = !phase || phase === "resetting";
  $("clearAnnouncementBtn").disabled = frozen || !state.boards.announcement?.active;
  document.querySelectorAll("[data-status]").forEach((b) => {
    const next = b.dataset.status;
    b.disabled =
      frozen ||
      next === phase ||
      (next === "pause" && phase !== "open") ||
      (next === "ended" && phase === "preparation");
    if (next === "open")
      b.textContent = phase === "pause" ? "Reprendre" : phase === "open" ? "Ouverte" : "Ouvrir";
  });
  $("draftNotice").hidden = !(sessionDraft || gameplayDraft);
  const help = $("phaseHelp");
  help.hidden = !frozen;
  help.replaceChildren();
  if (frozen) {
    help.textContent =
      phase === "ended"
        ? "Partie terminée. Les résultats sont figés. "
        : phase === "resetting"
          ? "Réinitialisation en cours. "
          : "Chargement de la partie…";
    if (phase) {
      const button = document.createElement("button");
      button.className = "secondary";
      button.textContent = phase === "ended" ? "Préparer la suivante" : "Voir les paramètres";
      button.onclick = () => go("settings");
      help.append(button);
    }
  }
}
function renderLive() {
  const players = state.players,
    hunters = players.filter((p) => p.role === "hunter");
  const missions = state.missions.filter((m) =>
    ["active", "sabotaged_pending_accusation"].includes(m.status),
  );
  const duels = state.duels.filter((d) => ["waiting", "active"].includes(d.status));
  const session = state.session || {};
  $("sessionName").textContent = session.name || "WANTED!";
  $("sessionBadge").textContent = phaseNames[session.status] || "Connexion";
  $("sessionBadge").dataset.phase = session.status || "";
  $("sessionSummary").textContent =
    {
      preparation: "Distribuez les cartes, puis ouvrez les inscriptions.",
      open:
        state.gameplay.newPlayersAllowed === false
          ? "Les nouvelles inscriptions sont suspendues."
          : players.length >= session.capacity
            ? "Partie complète."
            : "Les joueurs peuvent rejoindre la partie.",
      pause: "Le jeu et les inscriptions sont suspendus.",
      ended: "Le palmarès final est affiché.",
      resetting: "Préparation de la prochaine partie…",
    }[session.status] || "";
  $("kpiPlayers").textContent = players.length;
  $("capacity").textContent = session.capacity ? " / " + session.capacity : "";
  $("kpiBandits").textContent = players.length - hunters.length;
  $("kpiHunters").textContent = hunters.length;
  $("hunterTarget").textContent = session.hunterTarget != null ? " / " + session.hunterTarget : "";
  $("kpiMissions").textContent = missions.length;
  $("kpiDuels").textContent = duels.length;
  const gb = state.boards.gangs || {},
    scores = gb.scores || {};
  $("liveGangs").innerHTML =
    [...(gb.gangs || [])]
      .filter((g) => !session.activeGangIds?.length || session.activeGangIds.includes(g.id))
      .sort((a, b) => (scores[b.id] || 0) - (scores[a.id] || 0))
      .map(
        (g) =>
          `<div class="live-row"><span><i class="swatch" style="background:${/^#[0-9a-f]{6}$/i.test(g.color) ? g.color : "#866a48"}"></i>${safe(g.name)}</span><strong>${money(scores[g.id])}</strong></div>`,
      )
      .join("") || '<p class="muted">Aucune bande affichée.</p>';
  renderRank($("liveWanted"), state.boards.wanted?.entries || [], "bounty");
  $("hunterNote").textContent = session.status === "ended" ? "Palmarès public" : "Régie uniquement";
  renderRank(
    $("liveHunters"),
    hunters
      .map((p) => ({ nickname: p.nickname, earnings: Number(p.hunterEarnings || 0) }))
      .sort((a, b) => b.earnings - a.earnings)
      .slice(0, Number(state.gameplay.mostWantedCount || 15)),
    "earnings",
  );
  $("liveMissions").innerHTML =
    missions
      .map((m) => {
        const goals = [...(m.items || []), ...(m.places || [])];
        const info =
          m.status === "sabotaged_pending_accusation"
            ? "Accusation en attente"
            : `${m.participants?.length || 0}/${Number(m.requiredAccomplices || 0) + 1} participants${goals.length ? " · " + goals.filter((x) => x.scanned).length + "/" + goals.length + " objectifs" : ""}`;
        return `<div class="live-row"><span><strong>${safe(m.ownerNickname)}</strong> · ${safe(m.title)}<small>${info}</small></span><button class="secondary" data-cancel="${safe(m.id)}" ${locked() ? "disabled" : ""}>Annuler</button></div>`;
      })
      .join("") || '<p class="muted">Aucune mission en cours.</p>';
  $("liveDuels").innerHTML =
    duels
      .map((d) => {
        const saloon = d.type === "bandit";
        const ready =
          d.status === "waiting"
            ? `${Number(d.readyCount ?? d.readyUids?.length ?? 0)}/2 prêts`
            : `Manche ${Number(d.round || 1)}`;
        return `<div class="live-row"><span><strong>${safe(saloon ? d.player1Nickname : d.hunterNickname)}</strong> contre <strong>${safe(saloon ? d.player2Nickname : d.banditNickname)}</strong><small>${saloon ? "Saloon · " + money(d.stake) : "Capture"} · ${ready}</small></span><strong>${Number((saloon ? d.player1Score : d.hunterScore) || 0)} – ${Number((saloon ? d.player2Score : d.banditScore) || 0)}</strong></div>`;
      })
      .join("") || '<p class="muted">Aucun duel en cours.</p>';
}
function renderRank(el, entries, key) {
  el.innerHTML =
    entries
      .map((e) => `<li><span>${safe(e.nickname)}</span><strong>${money(e[key])}</strong></li>`)
      .join("") || '<li class="muted">Aucun résultat pour le moment.</li>';
}
async function cancelMission(id) {
  if (confirm("Annuler cette mission et libérer tous ses participants ?")) {
    await call("cancelMission", { missionId: id });
    panel.close();
  }
}
handle($("liveMissions"), "click", (event) => {
  const button = event.target.closest("[data-cancel]");
  if (button) return cancelMission(button.dataset.cancel);
});
function go(tab) {
  document.querySelectorAll(".tab").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + tab));
  window.scrollTo(0, 0);
}
document.querySelectorAll("[data-tab],[data-go]").forEach(
  (b) =>
    (b.onclick = () => {
      if (b.dataset.go === "players") {
        $("roleFilter").value = b.dataset.role || "";
        $("playerSearch").value = "";
        renderPlayers();
      }
      go(b.dataset.tab || b.dataset.go);
    }),
);
document.querySelectorAll("[data-status]").forEach((b) =>
  handle(b, "click", async () => {
    if (
      b.dataset.status === "ended" &&
      !confirm(
        "Terminer la partie ? Les résultats seront figés et le classement des chasseurs deviendra public.",
      )
    )
      return;
    await call("session", { patch: { status: b.dataset.status } });
  }),
);

function renderPlayers() {
  const q = $("playerSearch").value.trim().toLocaleLowerCase("fr");
  const role = $("roleFilter").value;
  const rows = state.players
    .filter((p) => (!role || p.role === role) && String(p.nickname).toLocaleLowerCase("fr").includes(q))
    .sort((a, b) => a.nickname.localeCompare(b.nickname, "fr"));
  $("playersBody").innerHTML =
    rows
      .map((p) => {
        const status = p.activeDuelId
          ? "Duel"
          : p.activeMissionId
            ? "Mission"
            : p.activeParticipationMissionId
              ? "Complice"
              : p.protectionUntil?.toMillis?.() > Date.now()
                ? "Protection"
                : "Disponible · carte liée";
        return `<tr><td><strong>${safe(p.nickname)}</strong></td><td data-label="Rôle">${p.role === "hunter" ? "Chasseur" : "Bandit"}</td><td data-label="Bande">${safe(p.gangName || "—")}</td><td data-label="Prime">${money(p.bounty)}</td><td data-label="Gains">${money(p.hunterEarnings)}</td><td data-label="État">${status}</td><td><button class="secondary" data-uid="${safe(p.uid)}" ${locked() ? "disabled" : ""}>Gérer</button></td></tr>`;
      })
      .join("") || '<tr><td colspan="7">Aucun joueur à afficher.</td></tr>';
  if (panel.open && !state.players.some((p) => p.uid === selectedPlayer)) panel.close();
}
$("playerSearch").oninput = renderPlayers;
$("roleFilter").onchange = renderPlayers;
function roleFields() {
  const f = playerForm.elements,
    bandit = f.role.value === "bandit";
  f.gangId.disabled = !bandit || f.role.disabled;
  f.gangId.required = bandit;
  f.bounty.disabled = !bandit;
  f.hunterEarnings.disabled = bandit;
}
playerForm.elements.role.onchange = roleFields;
$("playersBody").onclick = (event) => {
  const button = event.target.closest("[data-uid]");
  if (!button || locked()) return;
  const p = state.players.find((p) => p.uid === button.dataset.uid);
  if (!p) return;
  selectedPlayer = p.uid;
  initialPlayer = p;
  const f = playerForm.elements,
    active = state.session.activeGangIds;
  $("playerTitle").textContent = p.nickname;
  $("playerError").textContent = "";
  f.role.value = p.role;
  const engaged = !!(p.activeDuelId || p.activeMissionId || p.activeParticipationMissionId);
  f.role.disabled = engaged;
  f.gangId.replaceChildren(
    ...state.gangs
      .filter((g) => g.active !== false && (!active?.length || active.includes(g.id)))
      .map((g) => new Option(g.name, g.id)),
  );
  if (p.gangId) f.gangId.value = p.gangId;
  f.bounty.value = p.bounty ?? 0;
  f.hunterEarnings.value = p.hunterEarnings ?? 0;
  f.protection.value = "";
  roleFields();
  const protectedNow = p.protectionUntil?.toMillis?.() > Date.now();
  $("playerNote").textContent = [
    engaged ? "Le rôle et la bande sont verrouillés pendant un duel ou une mission." : "",
    protectedNow ? "Protection jusqu’à " + fmtTime(p.protectionUntil) + "." : "",
  ]
    .filter(Boolean)
    .join(" ");
  $("clearProtection").hidden = !protectedNow;
  $("cancelPlayerMission").hidden = !p.activeMissionId;
  panel.showModal();
};
$("closePlayer").onclick = () => panel.close();
handle(playerForm, "submit", async () => {
  const f = playerForm.elements,
    patch = {},
    original = initialPlayer;
  if (f.role.value !== original.role) patch.role = f.role.value;
  if (!f.gangId.disabled && f.gangId.value !== original.gangId) patch.gangId = f.gangId.value;
  for (const field of ["bounty", "hunterEarnings"]) {
    if (!f[field].disabled && f[field].valueAsNumber !== Number(original[field] || 0))
      patch[field] = f[field].valueAsNumber;
  }
  if (f.protection.value) patch.protectionMinutes = f.protection.valueAsNumber;
  if (!Object.keys(patch).length) throw new Error("Aucune modification à enregistrer.");
  const now = state.players.find((p) => p.uid === selectedPlayer);
  if (!now || Object.keys(patch).some((k) => k !== "protectionMinutes" && now[k] !== original[k]))
    throw new Error("Cette fiche a changé. Fermez-la puis rouvrez-la pour vérifier les valeurs.");
  await call("player", { uid: selectedPlayer, patch });
  panel.close();
});
handle($("activation"),"click",async()=>{
  const nickname=prompt("Surnom exact de la carte non attribuée en votre possession");
  if(!nickname?.trim()) return;
  const {data}=await call("field",{action:"activation",nickname:nickname.trim()});
  alert(nickname+" · "+data.code+" · 5 minutes. Sur le téléphone du joueur, ouvrir Scanner ma carte et saisir ce code en privé.");
});
handle($("transferPlayer"),"click",async()=>{
  if(!confirm("Vérifiez la carte de "+initialPlayer.nickname+". Remettre le code uniquement à son propriétaire. Le transfert conserve ses gains, sa mission et son duel.")) return;
  const {data}=await call("field",{action:"transfer",uid:selectedPlayer});
  alert("Code privé · "+data.code+" · 5 minutes. Sur le nouveau téléphone, choisir Changer de téléphone.");
});
handle($("resetPlayer"), "click", async () => {
  if (confirm("Effacer la progression de " + initialPlayer.nickname + " et libérer sa carte ? Sa mission et son duel peuvent être annulés. Pour changer de téléphone, utilisez Transférer.")) {
    await call("resetPlayer", { uid: selectedPlayer }, "Libération de la carte…");
    panel.close();
  }
});
handle($("clearProtection"), "click", async () => {
  await call("player", { uid: selectedPlayer, patch: { clearProtection: true } });
  panel.close();
});
handle($("cancelPlayerMission"), "click", () => cancelMission(initialPlayer.activeMissionId));

const kinds = { templates: "mission", items: "item", places: "place", gangs: "gang" };
function readEditor(form) {
  return Object.fromEntries(
    [...form.querySelectorAll("[data-f]")].map((el) => {
      const f = el.dataset.f;
      if (el.type === "number") return [f, el.valueAsNumber];
      if (f === "active") return [f, el.value === "true"];
      if (f.startsWith("allowed"))
        return [
          f,
          el.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ];
      return [f, el.value.trim()];
    }),
  );
}
function renderEditors(key) {
  const area = $(key === "templates" ? "missionConfigList" : "contentEditors");
  const rows = [...state[key]].sort((a, b) => (a.tier || 0) - (b.tier || 0));
  const open = new Set([...area.querySelectorAll("details[open]")].map((node) => node.dataset.key));
  area.innerHTML =
    rows
      .map((x) => {
        const kind = kinds[key],
          rowKey = kind + "_" + x.id;
        function field(name, label, num = false) {
          const value = Array.isArray(x[name]) ? x[name].join(", ") : (x[name] ?? "");
          const attr = num
            ? `type="number" min="${name === "tier" ? 1 : 0}" ${name === "tier" ? 'max="4"' : ""} step="${name === "sharePerPerson" ? "any" : 1}" required`
            : ["name", "title", "qrToken"].includes(name)
              ? "required"
              : "";
          return `<label ${name === "intro" ? "class=wide-field" : ""}>${label}${name === "intro" ? `<textarea rows="3" data-f="${name}">${safe(value)}</textarea>` : `<input data-f="${name}" value="${safe(value)}" ${attr}>`}</label>`;
        }
        const active = `<label>Actif<select data-f="active"><option value="true">Oui</option><option value="false" ${x.active === false ? "selected" : ""}>Non</option></select></label>`;
        let fields;
        if (kind === "mission") {
          fields =
            field("title", "Mission") +
            field("tier", "Niveau", true) +
            field("sharePerPerson", "Part par personne ($)", true) +
            active +
            field("accomplicesMin", "Complices minimum", true) +
            field("accomplicesMax", "Complices maximum", true) +
            field("objectCount", "Objets", true) +
            field("placeCount", "Lieux", true) +
            field("intro", "Introduction") +
            field("allowedObjectCategories", "Catégories d’objets") +
            field("allowedPlaceCategories", "Catégories de lieux") +
            field("imageUrl", "Image");
        } else {
          fields =
            field("name", "Nom") +
            active +
            (kind === "gang"
              ? field("color", "Couleur") +
                field("phraseQ", "Question") +
                field("phraseA", "Réponse") +
                field("gesture", "Geste")
              : field("category", "Catégorie") + field("qrToken", "Code QR") + field("imageUrl", "Image"));
        }
        const summary =
          kind === "mission"
            ? `Niveau ${Number(x.tier)} · ${money(x.sharePerPerson)} / personne`
            : safe(x.category || "");
        return `<details class="editor-row" data-key="${safe(rowKey)}" ${open.has(rowKey) ? "open" : ""}>
      <summary><strong>${safe(x.title || x.name || x.id)}</strong> <span>${summary} ${x.active === false ? " · Inactif" : ""}</span><small></small></summary>
      <form class="editor-grid" data-id="${safe(x.id)}" data-kind="${kind}">${fields}<button ${locked() ? "disabled" : ""}>Enregistrer</button></form></details>`;
      })
      .join("") || '<p class="muted">Aucun élément disponible.</p>';
  for (const row of area.querySelectorAll("details")) {
    const draft = drafts.get(row.dataset.key);
    if (draft) {
      row.querySelector("small").textContent = "Modifié";
      for (const field of row.querySelectorAll("[data-f]")) field.value = draft[field.dataset.f] ?? "";
    }
  }
}
for (const area of [$("missionConfigList"), $("contentEditors")]) {
  area.oninput = (e) => {
    const row = e.target.closest("details");
    if (!row) return;
    drafts.set(
      row.dataset.key,
      Object.fromEntries([...row.querySelectorAll("[data-f]")].map((el) => [el.dataset.f, el.value])),
    );
    row.querySelector("small").textContent = "Modifié";
  };
  handle(area, "submit", async (e) => {
    const form = e.target,
      { id, kind } = form.dataset,
      key = form.closest("details").dataset.key;
    const patch = readEditor(form);
    if (kind === "mission" && patch.accomplicesMin > patch.accomplicesMax)
      throw new Error("Le minimum de complices dépasse le maximum.");
    await call("content", { kind, id, patch });
    drafts.delete(key);
    const current = [...area.querySelectorAll("details")].find((el) => el.dataset.key === key);
    if (current) current.querySelector("small").textContent = "";
  });
}
document.querySelectorAll(".subtab").forEach(
  (button) =>
    (button.onclick = () => {
      state.contentMode = button.dataset.content;
      document.querySelectorAll(".subtab").forEach((b) => b.classList.toggle("active", b === button));
      renderEditors(state.contentMode);
    }),
);

const gameDefaults = {
  newPlayersAllowed: true,
  missionsEnabled: true,
  capturesEnabled: true,
  infiltrationEnabled: true,
  allowHuntersAsAccomplices: true,
  captureDuringMission: true,
  zeroBountyCapturable: false,
  tier2Threshold: 30,
  tier3Threshold: 70,
  tier4Threshold: 120,
  hunterStartScore: 1,
  hunterWinScore: 2,
  banditEscapeWinScore: 2,
  escapeBonus: 15,
  captureProtectionMinutes: 15,
  maxCaptureAttemptsPerTarget: 1,
  mostWantedCount: 15,
  sabotageCooldownMinutes: 0,
  sabotageCorrectRecoveryPct: 50,
  hunterSabotageRewardMultiplier: 1,
  banditDuelsEnabled: true,
  banditDuelStake: 10,
  banditDuelWinScore: 2,
};
const settingDefs = [
  ["newPlayersAllowed", "Nouveaux joueurs autorisés", "bool"],
  ["missionsEnabled", "Missions autorisées", "bool"],
  ["capturesEnabled", "Captures autorisées", "bool"],
  ["infiltrationEnabled", "Sabotage / infiltration", "bool"],
  ["allowHuntersAsAccomplices", "Chasseurs comme complices", "bool"],
  ["zeroBountyCapturable", "Cible à $0 capturable", "bool"],
  ["banditDuelsEnabled", "Duels entre hors-la-loi", "bool"],
  ["tier2Threshold", "Niveau 2 à $", "num"],
  ["tier3Threshold", "Niveau 3 à $", "num"],
  ["tier4Threshold", "Grand Coup à $", "num"],
  ["hunterStartScore", "Score initial chasseur", "num"],
  ["hunterWinScore", "Score victoire chasseur", "num"],
  ["banditEscapeWinScore", "Score fuite bandit", "num"],
  ["escapeBonus", "Bonus fuite $", "num"],
  ["captureProtectionMinutes", "Protection capture (min)", "num"],
  ["maxCaptureAttemptsPerTarget", "Tentatives / cible", "num"],
  ["mostWantedCount", "Taille Most Wanted", "num"],
  ["sabotageCorrectRecoveryPct", "Récupération bonne accusation %", "num"],
  ["hunterSabotageRewardMultiplier", "Récompense sabotage × part", "num"],
  ["banditDuelStake", "Vol max duel hors-la-loi $", "num"],
  ["banditDuelWinScore", "Score victoire duel hors-la-loi", "num"],
];

$("gameplayForm").addEventListener("input", () => {
  gameplayDraft = true;
  renderPhaseControls();
});
const ruleGroups = [
  ["Actions autorisées", settingDefs.slice(0, 7)],
  ["Niveaux et primes", settingDefs.slice(7, 10)],
  ["Captures et classement", settingDefs.slice(10, 17)],
  ["Sabotage et duels", settingDefs.slice(17)],
];
function renderGameplay() {
  if (gameplayDraft) return;
  const form = $("gameplayForm");
  const expanded = new Set([...form.querySelectorAll("details[open]")].map((d) => d.dataset.group));
  form.innerHTML = ruleGroups
    .map(([title, fields]) => {
      const controls = fields
        .map(([k, label, type]) =>
          type === "bool"
            ? `<div class="setting toggle"><label><input type="checkbox" data-g="${k}" ${state.gameplay[k] !== false ? "checked" : ""}> ${label}</label></div>`
            : `<div class="setting"><label>${label}<input type="number" ${["hunterWinScore","banditEscapeWinScore","maxCaptureAttemptsPerTarget","banditDuelWinScore"].includes(k)?'step="1" min="1"':'step="any" min="0"'} required data-g="${k}" value="${Number(state.gameplay[k] ?? 0)}"></label></div>`,
        )
        .join("");
      return `<details data-group="${title}" ${expanded.has(title) ? "open" : ""}><summary>${title}</summary><div class="rule-fields">${controls}</div></details>`;
    })
    .join("");
}
function readGameplayForm() {
  return Object.fromEntries(
    [...$("gameplayForm").querySelectorAll("[data-g]")].map((el) => [
      el.dataset.g,
      el.type === "checkbox" ? el.checked : el.valueAsNumber,
    ]),
  );
}
function validateGameplayForm() {
  const invalid = $("gameplayForm").querySelector(":invalid");
  if (invalid) {
    invalid.closest("details").open = true;
    invalid.reportValidity();
  }
  return !invalid;
}
handle($("saveGameplayBtn"), "click", async () => {
  if (!validateGameplayForm()) return;
  await call("gameplay", { patch: readGameplayForm() });
  gameplayDraft = false;
  renderPhaseControls();
  renderGameplay();
});

$("sessionForm").addEventListener("input", () => {
  sessionDraft = true;
  renderPhaseControls();
});
function renderSettingsSession() {
  if (!state.session || sessionDraft) return;
  const f = $("sessionForm");
  f.elements.name.value = state.session.name || "";
  f.elements.capacity.value = state.session.capacity || 100;
  f.elements.hunterTarget.value = state.session.hunterTarget ?? 20;
  const active = state.session.activeGangIds || state.gangs.map((g) => g.id);
  f.querySelectorAll('input[name="gang"]').forEach((c) => {
    const gang = state.gangs.find((g) => g.id === c.value);
    c.checked = active.includes(c.value);
    if (gang) c.parentElement.lastChild.textContent = " " + gang.name;
  });
}
function readSessionForm() {
  const f = $("sessionForm");
  if (f.elements.hunterTarget.valueAsNumber > f.elements.capacity.valueAsNumber)
    throw new Error("Le nombre de chasseurs dépasse le nombre de joueurs.");
  if (!f.querySelector('input[name="gang"]:checked')) throw new Error("Sélectionnez au moins une bande.");
  return {
    name: f.elements.name.value,
    capacity: f.elements.capacity.valueAsNumber,
    hunterTarget: f.elements.hunterTarget.valueAsNumber,
    activeGangIds: [...f.querySelectorAll('input[name="gang"]:checked')].map((x) => x.value),
  };
}
handle($("sessionForm"), "submit", async (e) => {
  e.preventDefault();
  await call("session", { patch: readSessionForm() });
  sessionDraft = false;
  renderPhaseControls();
});
async function newGame(useForm = false) {
  if (!state.sessionId || !state.session) throw new Error("Attendez le chargement de la partie.");
  const key = "wanted.reset." + state.sessionId;
  let previous;
  try {
    previous = JSON.parse(sessionStorage.getItem(key));
  } catch {}
  const expectedResetVersion = Number(state.session.resetVersion || 0);
  const retrying = state.session.status === "resetting";
  let operationId = retrying ? state.session.resetOperationId : null;
  if (!operationId && previous?.expectedResetVersion === expectedResetVersion)
    operationId = previous.operationId;
  if (
    !operationId &&
    previous?.operationId &&
    previous.operationId === state.session.resetOperationId &&
    state.session.status === "preparation"
  ) {
    sessionStorage.removeItem(key);
    notify("Nouvelle partie prête. Ouvrez-la dans Live.");
    return;
  }
  operationId ||= crypto.randomUUID();
  const data = { confirm: "RESET", sessionId: state.sessionId, expectedResetVersion, operationId };
  if (useForm && !retrying) {
    data.sessionSettings = readSessionForm();
    if (gameplayDraft) data.gameplaySettings = readGameplayForm();
  }
  sessionStorage.setItem(key, JSON.stringify(data));
  await call("reset", data, "Préparation d’une nouvelle partie...");
  sessionStorage.removeItem(key);
  sessionDraft = false;
  gameplayDraft = false;
  renderSettingsSession();
  renderGameplay();
  renderPhaseControls();
  notify("Nouvelle partie prête. Ouvrez-la dans Live.");
}
handle($("resetSessionBtn"), "click", async () => {
  if (!confirm("Effacer les joueurs et la partie en cours ?")) return;
  if (prompt("Tapez exactement RESET pour confirmer") === "RESET") await newGame();
});
handle($("newSessionBtn"), "click", async () => {
  if (
    state.session?.status !== "resetting" &&
    (!$("sessionForm").reportValidity() || (gameplayDraft && !validateGameplayForm()))
  )
    return;
  if (state.session?.status !== "resetting") readSessionForm();
  if (
    state.session?.status === "resetting" ||
    confirm(
      "Créer une nouvelle partie avec ces réglages ? Les joueurs, missions, duels, classements et le journal de la partie précédente seront effacés.",
    )
  )
    await newGame(true);
});

async function downloadPlayerCards() {
  if (cardsDownloading) return;
  if (sessionDraft || gameplayDraft) {
    go("settings");
    throw new Error("Enregistrez vos modifications ou créez la partie avant d’imprimer les cartes.");
  }
  if (locked()) throw new Error("Préparez une partie avant d’imprimer les cartes.");
  cardsDownloading = true;
  renderPhaseControls();
  try {
    const { data } = await call(
      "printQr",
      { format: "player-pdf", sessionId: state.sessionId },
      "Création des cartes joueurs…",
    );
    const bytes = Uint8Array.from(atob(data.pdf), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `WANTED-${String(data.name).replace(/[^\p{L}\p{N}-]+/gu, "-")}-${data.count}-cartes.pdf`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } finally {
    cardsDownloading = false;
    renderPhaseControls();
  }
}
document
  .querySelectorAll("[data-player-cards]")
  .forEach((button) => handle(button, "click", downloadPlayerCards));

handle($("printQrBtn"), "click", async () => {
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    const result = await call("printQr", {}, "Préparation des planches QR...");
    const url = URL.createObjectURL(new Blob([result.data.html], { type: "text/html;charset=utf-8" }));
    if (tab && !tab.closed) tab.location.replace(url);
    else {
      const link = document.createElement("a");
      link.href = url;
      link.download = "WANTED-planches-QR.html";
      link.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (error) {
    tab?.close();
    throw error;
  }
});

handle($("announceForm"), "submit", async () => {
  const text = $("announceText").value.trim();
  if (!text) throw new Error("Écrivez un message avant de le diffuser.");
  await call("announce", { title: $("announceTitle").value.trim() || "Flash", text, active: true });
});
handle($("clearAnnouncementBtn"), "click", () => call("announce", { title: "", text: "", active: false }));
function renderAnnouncement() {
  const a = state.boards.announcement || {};
  for (const node of [$("liveAnnouncement"), $("currentAnnouncement")]) {
    node.innerHTML = a.active
      ? `<strong>${safe(a.title)}</strong><p>${safe(a.text)}</p>`
      : '<p class="muted">Aucune annonce en cours.</p>';
  }
  $("clearAnnouncementBtn").disabled = locked() || !a.active;
}
const historyNames = {
  MISSION_LEAVE:"Retrait du coup",MISSION_REVEAL:"Chasseur révélé",PLAYER_TRANSFER:"Transfert de carte",PLAYER_RESET:"Carte libérée",INCIDENT:"Incident",
  PLAYER_JOIN: "Inscription",
  ORGA_SESSION_UPDATE: "Partie modifiée",
  ORGA_PLAYER_PATCH: "Fiche modifiée",
  MISSION_CREATE: "Mission lancée",
  MISSION_RECRUIT: "Complice recruté",
  MISSION_SCAN: "QR scanné",
  MISSION_COMPLETE: "Mission réussie",
  MISSION_SABOTAGED: "Mission sabotée",
  SABOTAGE_ACCUSATION: "Accusation",
  MISSION_CANCELLED: "Mission annulée",
  CAPTURE_DUEL_START: "Tentative de capture",
  CAPTURE_ESCAPE: "Évasion",
  CAPTURE_SUCCESS: "Capture réussie",
  SALOON_DUEL_START: "Duel au saloon",
  SALOON_DUEL_RESOLVED: "Duel terminé",
  ORGA_ANNOUNCEMENT: "Annonce",
};
const modes={mission:"Mission",claim:"Inscription",recruit:"Recrutement",capture:"Capture","bandit-duel":"Saloon"};
const failure=l=>l.type==="INCIDENT" || l.alreadyValidated;
$("failOnly").onchange=renderHistory;
$("exportLog").onclick=()=>{
  const lines=state.logs.map(l=>[l.createdAt?.toDate?.().toISOString(),historyNames[l.type]||l.type,l.nickname||l.targetNickname,l.itemOrPlaceName,modes[l.mode],l.alreadyValidated?"Déjà validé":l.text]);
  const csv=[["Heure UTC","Action","Surnom","Objectif","Contexte","Message"],...lines].map(row=>row.map(v=>'"'+String(v??"").replace(/^[=+@\-]/,"'$&").replaceAll('"','""')+'"').join(";")).join("\n");
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"}));
  a.download="WANTED-historique.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
function renderHistory() {
  $("failCount").textContent="("+state.logs.filter(failure).length+")";
  const rows = state.logs.filter(l=>!$("failOnly").checked || failure(l)).filter((l) =>
    l.sessionId
      ? l.sessionId === state.sessionId
      : (l.createdAt?.toMillis?.() || 0) >= (state.session?.lastResetAt?.toMillis?.() || 0),
  );
  $("historyList").innerHTML =
    rows
      .map((l) => {
        const people = [
          l.nickname,
          modes[l.mode], l.alreadyValidated?"Déjà validé":"",
          l.recruitedNickname,
          l.itemOrPlaceName,
          l.winnerNickname,
          l.loserNickname,
          l.targetNickname,
          l.accusedNickname,
          l.player1Nickname,
          l.player2Nickname,
          l.text,
        ]
          .filter(Boolean)
          .join(" · ");
        return `<div class="history-item"><time>${fmtTime(l.createdAt)}</time><strong>${safe(historyNames[l.type] || l.type || "Action")}</strong><span>${safe(people)}</span></div>`;
      })
      .join("") || '<p class="muted">Aucune action enregistrée.</p>';
}
