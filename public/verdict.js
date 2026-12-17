import { cartoon } from "./cartoon.js?v=0860";

// Le dessin est commun aux deux rôles. Le détail privé reste dans le journal.
const outcomes = new Map([
  [
    "MISSION_SUCCESS",
    [0, "Coup réussi !", "Votre part du butin est créditée."],
  ],
  [
    "SABOTEUR_CAUGHT",
    [0, "Bien vu !", "Bonne accusation. Voici la part récupérée."],
  ],
  [
    "SABOTAGE_LOSS",
    [1, "Chou blanc !", "Mauvaise accusation. Aucun gain pour ce coup."],
  ],
  ["HUNTER_EXPOSED", [1, "Chou blanc !", "Aucun gain pour ce coup."]],
  ["SABOTAGE_WIN", [0, "Coup réussi !", "Votre gain est crédité."]],
  ["SALOON_DUEL_WIN", [2, "Quel duel !"]],
  ["SALOON_DUEL_LOSS", [3, "Dans la poussière !"]],
  ["BANDIT_DUEL_WIN", [2, "Quel duel !"]],
  ["BANDIT_DUEL_LOSS", [3, "Dans la poussière !"]],
  ["CAPTURE_WIN", [2, "Prime encaissée !"]],
  ["CAPTURE_LOSS", [3, "Capturé !"]],
  ["CAPTURE_FAIL", [3, "La cible s’échappe !"]],
  ["ESCAPE_WIN", [2, "Belle échappée !"]],
]);
const $ = (id) => document.getElementById(id);
const modal = $("duelResultModal");
const seen = new Set();
export function isVerdict(notice) {
  return outcomes.has(notice?.type);
}
export function hideDuelResult() {
  if (modal.open) modal.close();
  modal.classList.add("hidden");
  $("verdictArt").replaceChildren();
}
$("duelResultClose").addEventListener("click", hideDuelResult);
modal.addEventListener("cancel", hideDuelResult);

export function presentVerdict(notice, storageKey, atMs) {
  if (!isVerdict(notice)) return;
  const key = [notice.type, atMs, notice.text || ""].join(":");
  if (seen.has(key)) return;
  try {
    if (localStorage.getItem(storageKey) === key) return;
    localStorage.setItem(storageKey, key);
  } catch {}
  seen.add(key);
  const [scene, title, summary] = outcomes.get(notice.type);
  const amount = Number.isFinite(notice.resultAmount)
    ? (notice.resultAmount > 0 ? "+" : "") +
      notice.resultAmount.toLocaleString("fr-BE", {
        maximumFractionDigits: 6,
      }) +
      " $"
    : notice.resultAmountText || "";
  $("verdictLabel").textContent = [
    "Mission réussie",
    "Mission ratée",
    "Duel gagné",
    "Duel perdu",
  ][scene];
  $("duelResultTitle").textContent = title;
  $("duelResultText").textContent = summary || notice.text || "";
  $("duelResultAmount").textContent = amount;
  $("duelResultAmount").classList.toggle("hidden", !amount);
  $("duelResultCard").classList.toggle("loss", !!(scene % 2));
  // Seul le SVG statique local est injecté. Les données de partie passent par textContent.
  $("verdictArt").innerHTML = cartoon(scene);
  modal.classList.remove("hidden");
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  $("duelResultClose").focus({ preventScroll: true });
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    try {
      navigator.vibrate?.(scene % 2 ? [80, 45, 80] : 65);
    } catch {}
  }
}
