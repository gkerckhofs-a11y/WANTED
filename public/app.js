import { startReader, stopReader } from "./qr-scanner.js?v=0900";
import { isVerdict, presentVerdict, hideDuelResult } from "./verdict.js?v=0860";
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInAnonymously } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import { getFirestore, doc, onSnapshot, getDocFromServer } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-functions.js";
import { firebaseConfig, REGION } from "/firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const functions = getFunctions(app, REGION);

const claimCharacter = httpsCallable(functions, "claimCharacter");
const requestMission = httpsCallable(functions, "requestMission");
const fieldAction=httpsCallable(functions,"fieldAction");
const infiltration=httpsCallable(functions,"infiltration");
const confirmRecruitment = httpsCallable(functions, "confirmRecruitment");
const scanGameToken = httpsCallable(functions, "scanGameToken");
const resolveMission = httpsCallable(functions, "resolveMission");
const accuseSaboteur = httpsCallable(functions, "accuseSaboteur");
const abandonMission = httpsCallable(functions, "abandonMission");
const prepareCapture = httpsCallable(functions, "prepareCapture");
const confirmCapture = httpsCallable(functions, "confirmCapture");
const chooseDuelMove = httpsCallable(functions, "chooseDuelMove");
const startBanditDuel = httpsCallable(functions, "startBanditDuel");
const readyDuel = httpsCallable(functions, "readyDuel");

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
let pendingCardToken = params.get("p");
const scanTokenFromUrl = params.get("scan");

let currentPlayer = null;
let pendingHunt, finalLaw=[], finalBandits=[], shareTimer;
const incident=(reason,mode=scannerMode||"mission")=>fieldAction({action:"incident",reason,mode}).catch(()=>{});
document.addEventListener("camera-incident",e=>incident(e.detail));
function networkError(err){
  return /unavailable|deadline-exceeded|network|internal|connexion|fetch|offline/i.test((err.code||"")+" "+err.message);
}
let gameplaySettings = {tier2Threshold:30,tier3Threshold:70,tier4Threshold:120,captureProtectionMinutes:15,maxCaptureAttemptsPerTarget:1,hunterStartScore:1,hunterWinScore:2,banditEscapeWinScore:2,sabotageCorrectRecoveryPct:50,banditDuelsEnabled:true,banditDuelStake:10,banditDuelWinScore:2};
let currentMission = null;
let pendingUrlScan = scanTokenFromUrl;
let unsubPlayer = null;
let unsubMission = null;
let subscribedMissionId = null;
let unsubWanted = null;
let unsubHunters = null;
let unsubGangs = null;
let unsubDuel = null;
let subscribedDuelId = null;
let unsubGameplay = null;
let unsubAnnouncement = null;
let unsubJournal = null;
let unsubSession = null;
let subscribedSessionId = null;
let sessionStatus = null;
let activeGangIds = null;
let lastGangBoardData = null;
let publicJournalEntries = [];
let localJournalEntries = [];
let lastBountyValue = null;
let currentDuel = null;
let pendingMoveRound = null;
let scannerMode = null;
let duelReadyPending = false;
let duelCountdownActive = false;
let duelCountdownTimer = null;
const duelCountdownDone = new Set();

function loader(show, text = "Chargement...") {
  $("loaderText").textContent = text;
  $("loader").classList.toggle("active", show);
}

function setStatus(text) {
  $("statusText").textContent = text;
}

let toastTimer = null;
let activeScreen = "missions";
const screenPositions = new Map();
let privateTimer, verdictPending, resolving, unconfirmed;
let closedConfirmed = false;
const isWaiting = p => Boolean(p?.activeParticipationMissionId && p.waitingForAccusation === p.activeParticipationMissionId);
function conceal() {
  $("privateCard").open = false;
  $("sharePanel").open=false;
  $("undercover").open=false;
  $("journalPanel").open = false;
}
$("privateCard").addEventListener("toggle", () => {
  clearTimeout(privateTimer);
  if ($("privateCard").open) privateTimer = setTimeout(()=> $("privateCard").open=false,8000);
});
document.addEventListener("visibilitychange",()=>{
  if (document.hidden) { conceal(); hideDuelResult(); }
  else flushVerdict();
});
window.addEventListener("pagehide",conceal);

function flushVerdict(){
  if (!verdictPending || document.hidden || sessionStatus!=="open" || currentPlayer?.activeDuelId || currentDuel) return;
  const notice = verdictPending;
  verdictPending=null;
  conceal();
  hideWesternToast();
  presentVerdict(notice,duelResultStorageKey(),journalMillis(notice.at));
}
function setDock(hint, label, action) {
  $("actionHint").textContent=hint;
  const show=activeScreen==="missions" && Boolean(label);
  const request = action==="request";
  $("requestMissionBtn").classList.toggle("hidden", !show || !request);
  $("requestMissionBtn").disabled=!show || !request;
  $("nextAction").classList.toggle("hidden", !show || request);
  $("nextAction").textContent=label || "";
  $("nextAction").onclick=show && !request ? action : null;
  $("actionDock").classList.toggle("hidden", !currentPlayer || (!show && !hint) ||
    (sessionStatus==="open" && activeScreen!=="missions"));
}
function jumpTo(id) {
  const target=$(id);
  if (target.matches("input")) target.focus({preventScroll:true});
  target.scrollIntoView({block:"center"});
}
function enableGroup(selector, enabled){
  document.querySelectorAll(selector).forEach(el=>{el.disabled=!enabled});
}
function duelAllowed(duel) {
  return gameplaySettings[duel.type==="bandit"?"banditDuelsEnabled":"capturesEnabled"]!==false;
}
function updateActions(){
  const p=currentPlayer, m=currentMission;
  if (!p) return setDock("");
  const open=sessionStatus==="open";
  const canPlay=open && !p.activeDuelId;
  const missions=canPlay && gameplaySettings.missionsEnabled!==false;
  const capture=canPlay && gameplaySettings.capturesEnabled!==false &&
    !isWaiting(p) && (p.huntCount||0)<5;
  $("huntCount").textContent="Duels de capture restants · "+Math.max(0,5-(p.huntCount||0))+" / 5";
  $("huntCount").classList.toggle("hidden",Boolean(p.activeParticipationMissionId && !$("undercover").open));
  $("huntGuide").classList.toggle("hidden",Boolean(p.activeParticipationMissionId));
  $("hunterPanel").classList.toggle("in-team",Boolean(p.activeParticipationMissionId));
  $("infiltration").classList.toggle("hidden",!p.activeParticipationMissionId);
  const sabotage=Boolean(p.activeParticipationMissionId && p.sabotageMission===p.activeParticipationMissionId);
  $("choice").textContent=isWaiting(p)?"Le porteur doit rendre son verdict.":sabotage?"Sabotage choisi. Vous pouvez encore changer d’avis.":"Vous aidez l’équipe. Vous toucherez votre part en cas de réussite.";
  $("sabotage").textContent=sabotage?"Annuler le sabotage":"Saboter en secret";
  $("huntGuide").textContent="Faites-vous recruter par un bandit. Votre phrase d’approche est dans « Mon identité et mes signes ».";
  const verifying=unconfirmed && unconfirmed.id===m?.id;
  const locked=Boolean(resolving || verifying);
  enableGroup("#missionPanel button,#missionPanel input",missions && !locked);
  enableGroup(".capture-box button,.capture-box input",capture);
  enableGroup("#infiltration button",missions && !isWaiting(p));
  $("shareCode").disabled=!canPlay;
  $("participationScanBtn").disabled=!missions || isWaiting(p);
  $("banditDuelScanBtn").disabled=!canPlay || gameplaySettings.banditDuelsEnabled===false;

  if(!missions || locked || isWaiting(p)) {
    if (!$("westernConfirm").classList.contains("hidden")) $("westernConfirmCancel").click();
  }
  if(scannerMode && scannerMode!=="claim" && (!canPlay ||
    (scannerMode==="capture" ? !capture : scannerMode==="bandit-duel" ? $("banditDuelScanBtn").disabled : !missions || isWaiting(p)))) closeScanner();
  if (!open) {
    hideDuelResult();
    return setDock(({pause:"Partie en pause · En attente de la reprise",ended:closedConfirmed?"Partie terminée · Consultez le palmarès":"Vérification de la clôture…",resetting:"Nouvelle partie en préparation…"})[sessionStatus] || "En attente de l’ouverture de la partie…");
  }
  if(p.activeDuelId) return setDock(currentDuel && !duelAllowed(currentDuel)?"Duel suspendu par la régie":"Duel en cours…");
  if (p.activeParticipationMissionId) {
    if (isWaiting(p) || m?.status==="sabotaged_pending_accusation") return setDock("Coup saboté · Le porteur choisit un suspect.");
    if (!missions) return setDock("Missions suspendues par la régie");
    if (pendingCapture() && p.role==="hunter" && capture) return setDock("Cible · "+pendingCapture().nickname,"Scanner sa carte",()=>$("scanCaptureBtn").click());
    if (!m || m.id!==p.activeParticipationMissionId) return setDock("Chargement de votre coup…");
    if (m.status!=="active") return setDock("Verdict en cours…");
    const objective=[...(m.items||[]),...(m.places||[])].find(x=>!x.scanned);
    if (!objective) return setDock((m.participants[0]?.nickname||"Le porteur")+(missionReady(m)?" doit valider le coup.":" doit compléter l’équipe."));
    return setDock("À trouver · "+objective.name,"Scanner pour l’équipe",()=>$("participationScanBtn").click());
  }
  if (p.role==="hunter"){
    if ((p.huntCount||0)>=5) return setDock("5 duels engagés · Faites-vous recruter comme complice");
    if (!capture) return setDock("Capture indisponible pour le moment");
    const hunt=pendingCapture();
    if(hunt) return setDock("Cible · "+hunt.nickname,"Scanner sa carte",()=>$("scanCaptureBtn").click());
    if ($("captureNickname").value.trim()) return setDock("Confirmez le surnom de la cible","Préparer la capture",()=>$("captureForm").requestSubmit());
    return setDock("Infiltrez une équipe ou défiez une cible","Préparer une capture",()=>{$("undercover").open=true;jumpTo("captureNickname")});
  }
  if(!missions) return setDock("Missions suspendues par la régie");
  if (!p.activeMissionId) return setDock("Un contrat vous attend à Hot Spring","Nouvelle mission","request");
  if (!m || m.id!==p.activeMissionId || resolving) return setDock("Synchronisation du coup…");
  if(verifying) return setDock("Résultat non confirmé","Vérifier le résultat",()=>verifyMission(unconfirmed));
  if (m.status==="sabotaged_pending_accusation") return setDock("Sabotage ! Une seule accusation possible","Choisir un suspect",()=>jumpTo("sabotagePanel"));
  if (m.status!=="active") return setDock("Verdict en cours…");
  if (missionReady(m)) return setDock("Équipe prête · Votre part "+Number(m.sharePerPerson||0)+" $","Tenter le coup",()=>$("resolveMissionBtn").click());
  const missing=Number(m.requiredAccomplices||0)+1-(m.participants?.length||1);
  if (missing>0) return setDock(missing===1?"Il manque un complice":("Il manque "+missing+" complices"),"Recruter un complice",()=>$("scanRecruitBtn").click());
  const item=m.items?.find(x=>!x.scanned);
  const place=m.places?.find(x=>!x.scanned);
  return setDock("À trouver · "+(item?.name||place?.name||"Objectif"),item && place?"Scanner un objet ou un lieu":item?"Scanner l’objet":"Scanner le lieu",()=>$("missionScanBtn").click());
}
function validateName(prefix) {
  const input=$(prefix+"Nickname"), error=$(prefix+"Error");
  const name=input.value.trim();
  if(!name){
    error.textContent="Entrez le surnom exact.";
    input.setAttribute("aria-invalid","true");
    input.setAttribute("aria-describedby",error.id);
    input.focus();
  }
  return name;
}
for(const prefix of ["capture"]){
  $(prefix+"Nickname").addEventListener("input",event=>{
    event.target.removeAttribute("aria-invalid");
    $(prefix+"Error").textContent="";
    updateActions();
  });
}
function retryScan(mode){
  $("retryScan").classList.remove("hidden");
  $("retryScan").onclick=()=>{
    hideWesternToast();
    if (mode==="mission") return $(currentPlayer?.activeMissionId?"missionScanBtn":"participationScanBtn").click();
    $(mode==="capture"?"scanCaptureBtn":mode==="recruit"?"scanRecruitBtn":"banditDuelScanBtn").click();
  };
}
// Après une réponse perdue, relire la mission côté serveur avant de permettre un autre envoi.
async function verifyMission(expected){
  if (!expected || expected!==unconfirmed || resolving) return;
  resolving=true; updateActions();
  try{
    const snap=await getDocFromServer(doc(db,"missions",expected.id));
    if (unconfirmed!==expected || currentMission?.id!==expected.id) return;
    if(snap.exists() && snap.data().status===expected.status){
      unconfirmed=null;
      showWesternToast("Le coup n’a pas avancé. Vous pouvez réessayer.",{title:"ÉTAT VÉRIFIÉ",journal:false});
    }else if(snap.exists()){
      unconfirmed=null;
      currentMission={...snap.data(), id:snap.id};
      renderMission(currentMission);
    }
  }catch{
    if(unconfirmed===expected) showWesternToast("Vérifiez votre connexion, puis consultez à nouveau le résultat.",{title:"RÉSULTAT NON CONFIRMÉ",journal:false});
  }finally{resolving=false;updateActions()}
}
async function submitVerdict(m, nickname){
  if (!m || currentMission?.id!==m.id || currentMission.status!==m.status || resolving || unconfirmed ||
      sessionStatus!=="open" || currentPlayer?.activeDuelId || gameplaySettings.missionsEnabled===false) return;
  resolving=true; updateActions();
  loader(true,"Le coup se joue…");
  try{
    const result=nickname ? await accuseSaboteur({missionId:m.id,nickname}) : await resolveMission();
    if (result.data.status==="sabotaged" && currentPlayer?.activeMissionId===m.id){
      if (currentMission?.id===m.id && currentMission.status==="active") {
        currentMission={...currentMission,status:"sabotaged_pending_accusation"};
        renderMission(currentMission);
      }
      showWesternToast("Qui accusez-vous ? Vous avez une seule chance.",{title:"SABOTAGE !",tone:"neutral"});
    }
    // La notification privée est la seule source du verdict et du montant.
  }catch(err){
    if (currentMission?.id!==m.id || currentMission.status!==m.status) return;
    if (["functions/invalid-argument","functions/failed-precondition","functions/permission-denied"].includes(err.code)) {
      showWesternToast(cleanErrorMessage(err),{title:"ACTION REFUSÉE",tone:"error"});
    }else{
      unconfirmed={id:m.id,status:m.status};
      showWesternToast("Vérifiez le résultat avant de réessayer.",{title:"RÉSULTAT NON CONFIRMÉ",journal:false});
    }
  }finally{resolving=false;loader(false);updateActions()}
}


function journalStorageKey() {
  return `wantedJournal:${auth.currentUser?.uid || "anonymous"}`;
}
function resetVersionStorageKey(sessionId) {
  return `wantedResetVersion:${sessionId || "unknown"}:${auth.currentUser?.uid || "anonymous"}`;
}
function clearLocalRoundState({ hidePlayer = false } = {}) {
  conceal();
  if (scannerMode) closeScanner();
  verdictPending=unconfirmed=pendingHunt=null;
  $("shareText").textContent="";
  clearTimeout(shareTimer);
  screenPositions.clear();
  $("actionDock").classList.add("hidden");
  localJournalEntries = [];
  publicJournalEntries = [];
  currentMission = null;
  currentDuel = null;
  pendingMoveRound = null;
  lastBountyValue = null;

  try {
    localStorage.removeItem(journalStorageKey());
    localStorage.removeItem(duelResultStorageKey());
    localStorage.removeItem("wantedPendingRecruit");
    localStorage.removeItem("wantedPendingCapture");
  } catch {}

  if (unsubMission) { unsubMission(); unsubMission = null; }
  if (unsubDuel) { unsubDuel(); unsubDuel = null; }
  subscribedMissionId = null;
  subscribedDuelId = null;

  $("missionPanel")?.classList.add("hidden");
  $("duelPanel")?.classList.add("hidden");
  exitDuelFocus();
  $("globalAnnouncement")?.classList.add("hidden");
  hideWesternToast();
  hideDuelResult();
  hideDuelIntro();
  renderJournal();

  if (hidePlayer) {
    if (unsubSession) unsubSession();
    unsubSession = null;
    subscribedSessionId = null;
    sessionStatus = null;
    setHunterHallAvailability(false);
    currentPlayer = null;
    $("playerView")?.classList.add("hidden");
    showMainScreen("missions");
  }
}
function journalMillis(value) {
  if (!value) return Date.now();
  if (typeof value === "number") return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  return Date.now();
}
function loadLocalJournal() {
  try { localJournalEntries = JSON.parse(localStorage.getItem(journalStorageKey()) || "[]"); }
  catch { localJournalEntries = []; }
  renderJournal();
}
function appendLocalJournal({ title, text, type = "ACTIVITY", atMs = Date.now(), id = null } = {}) {
  if (!title && !text) return;
  const entry = { id: id || `${type}:${atMs}:${title || ""}:${text || ""}`, type, title: title || "Nouvelle", text: text || "", atMs };
  if (localJournalEntries.some(x => x.id === entry.id)) return;
  localJournalEntries = [entry, ...localJournalEntries].slice(0, 18);
  try { localStorage.setItem(journalStorageKey(), JSON.stringify(localJournalEntries)); } catch {}
  renderJournal();
}
function renderJournal() {
  const list = $("journalList");
  if (!list) return;
  const seen = new Set();
  const entries = [...publicJournalEntries, ...localJournalEntries]
    .filter(e => { const key=e.id || `${e.type}:${e.atMs}:${e.title}:${e.text}`; if(seen.has(key)) return false; seen.add(key); return true; })
    .sort((a,b)=>Number(b.atMs||0)-Number(a.atMs||0))
    .slice(0, 10);
  const last = Number(entries[0]?.atMs || 0);
  const seenKey=journalStorageKey()+":read";
  let read=0;
  try {
    if($("journalPanel").open) localStorage.setItem(seenKey,String(last));
    read=Number(localStorage.getItem(seenKey)||0);
  }catch{}
  const count=entries.filter(e=>e.atMs>read).length;
  $("journalCount").textContent=count && !$("journalPanel").open ? "+"+count : "";
  list.innerHTML = "";
  if (!entries.length) { const li=document.createElement("li"); li.className="journal-empty"; li.textContent="Rien à signaler pour le moment."; list.appendChild(li); return; }
  const fmt = new Intl.DateTimeFormat("fr-BE", { hour:"2-digit", minute:"2-digit" });
  entries.forEach(e => {
    const li=document.createElement("li"); li.className=`journal-entry ${e.type === "ORGA" ? "journal-orga" : ""}`;
    const time=document.createElement("time"); time.textContent=fmt.format(new Date(Number(e.atMs||Date.now())));
    const copy=document.createElement("div");
    const title=document.createElement("strong"); title.textContent=e.title || "Nouvelle";
    const text=document.createElement("p"); text.textContent=e.text || "";
    copy.append(title,text); li.append(time,copy); list.appendChild(li);
  });
}

$("journalPanel").addEventListener("toggle",renderJournal);
function cleanErrorMessage(err, fallback = "Quelque chose a mal tourné.") {
  const raw = String(err?.message || fallback).replace(/^FirebaseError:\s*/i, "").trim();
  return raw || fallback;
}
function showWesternToast(message, { title = "NOUVELLE DE HOT SPRING", tone = "neutral", duration = 3200, journal = tone !== "error" } = {}) {
  const toast = $("westernToast");
  if (!toast) return;
  if (toastTimer) clearTimeout(toastTimer);
  $("retryScan").classList.add("hidden");
  $("westernToastTitle").textContent = title;
  $("westernToastText").textContent = message;
  toast.classList.remove("hidden", "success", "error", "neutral");
  toast.classList.add(tone || "neutral");
  if (journal && currentPlayer) appendLocalJournal({ title, text: message, type: "ACTIVITY" });
  if (navigator.vibrate) {
    try { navigator.vibrate(tone === "error" ? [70,40,70] : 35); } catch {}
  }
  toastTimer = setTimeout(() => toast.classList.add("hidden"), duration);
}
function hideWesternToast() {
  if (toastTimer) clearTimeout(toastTimer);
  $("westernToast")?.classList.add("hidden");
}
function westernConfirm({ title = "CONFIRMER", text = "", confirmLabel = "CONFIRMER" } = {}) {
  return new Promise(resolve => {
    const modal = $("westernConfirm");
    $("westernConfirmTitle").textContent = title;
    $("westernConfirmText").textContent = text;
    $("westernConfirmOk").textContent = confirmLabel;
    modal.classList.remove("hidden");
    const finish = value => {
      modal.classList.add("hidden");
      $("westernConfirmOk").onclick = null;
      $("westernConfirmCancel").onclick = null;
      resolve(value);
    };
    $("westernConfirmOk").onclick = () => finish(true);
    $("westernConfirmCancel").onclick = () => finish(false);
  });
}


function duelResultStorageKey() {
  return `wantedDuelResultSeen:${auth.currentUser?.uid || "anonymous"}`;
}
function setGangAccent(color) {
  document.documentElement.style.setProperty("--gang-accent", color || "#8b3f2f");
}

function pendingCapture(){
  if(pendingHunt===undefined){
    try {pendingHunt=JSON.parse(localStorage.getItem("wantedPendingCapture")||"null");}catch{}
  }
  return pendingHunt;
}
function savePendingCapture(data) {
  pendingHunt=data;
  try {
    if(!data) localStorage.removeItem("wantedPendingCapture");
    else localStorage.setItem("wantedPendingCapture",JSON.stringify(data));
  }catch{incident("storage","capture")}
}
function renderPendingCapture() {
  const pending = pendingCapture();
  const visible = Boolean(pending && currentPlayer?.role === "hunter");
  $("pendingCaptureCard").classList.toggle("hidden", !visible);
  $("captureForm").classList.toggle("hidden",visible);
  updateActions();
  if (visible) {
    $("pendingCaptureText").textContent = `Cible attendue : ${pending.nickname}`;
  }
}

function tierText(bounty) {
  const b = Number(bounty || 0);
  const t2 = Number(gameplaySettings.tier2Threshold ?? 30), t3 = Number(gameplaySettings.tier3Threshold ?? 70), t4 = Number(gameplaySettings.tier4Threshold ?? 120);
  if (b < t2) return `Niveau : petits coups. À $${t2}, les affaires deviennent plus sérieuses.`;
  if (b < t3) return `Niveau : bandit confirmé. À $${t3}, vous débloquez les gros coups.`;
  if (b < t4) return `Niveau : criminel dangereux. À $${t4}, les Grands Coups deviennent accessibles.`;
  return "Niveau : légende de l'Ouest. Les plus gros coups vous sont ouverts.";
}

function renderNotice(player,confirmed) {
  const notice = player.lastNotice;
  if (!notice || !confirmed) return;
  const atMs = journalMillis(notice.at);
  appendLocalJournal({ title: notice.title || "Nouvelle", text: notice.text || "", type: notice.type || "NOTICE", atMs, id: `notice:${notice.type || ""}:${atMs}:${notice.text || ""}` });
  if(isVerdict(notice)) verdictPending=notice;
  if (notice.type==="MISSION_CANCELLED" && notice.at && Date.now()-atMs<10000)
    showWesternToast(notice.text,{title:notice.title,journal:false});
}


function subscribeGameplay() {
  if (unsubGameplay) return;
  unsubGameplay = onSnapshot(doc(db,"config","gameplay"), snap => {
    if (snap.exists()) gameplaySettings = {...gameplaySettings,...snap.data()};
    if ($("ruleRecoveryPct")) $("ruleRecoveryPct").textContent = Number(gameplaySettings.sabotageCorrectRecoveryPct || 0);
    if ($("ruleProtectionMin")) $("ruleProtectionMin").textContent = Number(gameplaySettings.captureProtectionMinutes || 0);
    if ($("ruleAttempts")) $("ruleAttempts").textContent = Number(gameplaySettings.maxCaptureAttemptsPerTarget || 1);
    document.querySelectorAll("[data-game-rule]").forEach(el => {
      el.textContent = gameplaySettings[el.dataset.gameRule];
    });
    if ($("ruleSabotageCooldown")) $("ruleSabotageCooldown").textContent = Number(gameplaySettings.sabotageCooldownMinutes || 0);
    if ($("ruleBanditDuelStake")) $("ruleBanditDuelStake").textContent = Number(gameplaySettings.banditDuelStake ?? 10);
    if ($("ruleBanditDuelWinScore")) $("ruleBanditDuelWinScore").textContent = Number(gameplaySettings.banditDuelWinScore || 2);

    if ($("hallBanditTitle")) $("hallBanditTitle").textContent = `Most Wanted — Top ${Number(gameplaySettings.mostWantedCount || 15)}`;
    if (currentPlayer?.role === "bandit") $("tierHint").textContent = tierText(currentPlayer.bounty);
    if(currentDuel) renderDuel(currentDuel);
    updateActions();
  });
}
function subscribeAnnouncement() {
  if (unsubAnnouncement) return;
  unsubAnnouncement = onSnapshot(doc(db,"publicBoards","announcement"), snap => {
    const a = snap.exists() ? snap.data() : null;
    const show = Boolean(a?.active && a?.text);
    $("globalAnnouncement").classList.toggle("hidden", !show);
    if (show) { $("globalAnnouncementTitle").textContent = a.title || "Annonce"; $("globalAnnouncementText").textContent = a.text; }
  });
}
function subscribeJournal() {
  if (unsubJournal) return;
  unsubJournal = onSnapshot(doc(db,"publicBoards","journal"), snap => {
    publicJournalEntries = snap.exists() ? (snap.data().entries || []) : [];
    renderJournal();
  });
}

function renderPlayer(player, confirmed) {
  currentPlayer = player;
  subscribeSessionGangs(player.sessionId);
  $("playerView").classList.remove("hidden");
  $("nickname").textContent = player.nickname || "Inconnu";
  renderNotice(player,confirmed);
  const hunter=player.role==="hunter";
  $("wallet").textContent=(player.activeParticipationMissionId?"":hunter?"Gains ":"Prime ")+Number((hunter?player.hunterEarnings:player.bounty) || 0).toLocaleString("fr-BE")+" $";
  $("saloon").classList.toggle("hidden",hunter);
  renderRulesForRole(player.role);

  if(player.activeParticipationMissionId && hunter) $("missionPanel").before($("hunterPanel"));
  else $("missionPanel").after($("hunterPanel"));
  $("cover").classList.toggle("hidden",!hunter);
  $("cover").textContent=hunter ? "Votre phrase d’approche · "+(player.phraseQ||"Demandez une phrase à la régie.") : "";
  if (hunter) {
    for(const id of ["phraseQuestion","phraseAnswer","recognitionGesture","gangBadge"]) $(id).textContent="";
  }
  if (player.role === "hunter") {
    setGangAccent("#272727");
    $("roleBadge").textContent = "Chasseur de primes";
    $("gangBadge").classList.add("hidden");
    $("recognitionBlock").classList.add("hidden");
    $("banditPanel").classList.add("hidden");
    $("missionPanel").classList.add("hidden");
    $("hunterPanel").classList.remove("hidden");

    subscribeMostWanted();
    renderPendingCapture();
  } else {
    $("roleBadge").textContent = "Hors-la-loi";
    $("hunterPanel").classList.add("hidden");
    $("banditPanel").classList.toggle("hidden",Boolean(player.activeMissionId || player.activeParticipationMissionId));
    const bountyNow = Number(player.bounty || 0);

    if (lastBountyValue !== null && bountyNow !== lastBountyValue) {
      const delta = bountyNow - lastBountyValue;
      const deltaEl = $("bountyDelta");
      deltaEl.textContent = `${delta > 0 ? "+" : ""}$${delta}`;
      deltaEl.className = `bounty-delta ${delta > 0 ? "up" : "down"}`;
      setTimeout(()=>deltaEl.classList.add("hidden"), 2600);
    }
    lastBountyValue = bountyNow;
    $("tierHint").textContent = tierText(player.bounty);

    $("gangBadge").textContent = player.gangName || "Bande";
    $("gangBadge").className = "gang-badge";
    $("gangBadge").style.background = player.gangColor || "#4a2f1f";
    $("gangBadge").classList.remove("hidden");
    setGangAccent(player.gangColor);

    $("phraseQuestion").textContent = `« ${player.phraseQ || ""} »`;
    $("phraseAnswer").textContent = `« ${player.phraseA || ""} »`;
    $("recognitionGesture").textContent = player.gesture || "—";
    $("recognitionBlock").classList.remove("hidden");

  }
  subscribeMission(player.activeMissionId || player.activeParticipationMissionId);
  if(currentMission) renderMission(currentMission);
  if(closedConfirmed) personalEnd();

  subscribeDuel(player.activeDuelId);
  updateActions();
  flushVerdict();
}

function subscribePlayer(uid) {
  if (unsubPlayer) unsubPlayer();
  unsubPlayer = onSnapshot(doc(db, "players", uid), { includeMetadataChanges:true }, async snap => {
    const characterToken = pendingCardToken;
    if (characterToken) {
      pendingCardToken = null;
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("p");
      history.replaceState({}, "", cleanUrl);
    }
    if (!snap.exists()) {
      // Typiquement après un reset organisateur : on remet aussi l'interface et
      // les caches locaux dans un état vierge.
      clearLocalRoundState({ hidePlayer: true });
      setStatus("Aucun personnage lié à ce téléphone.");
      if (!characterToken) {
        $("statusCard").classList.remove("hidden");
        $("claimScanBtn").classList.remove("hidden");
        loader(false);
        return;
      }
      await claimFromCard(characterToken);
      return;
    }

    renderPlayer(snap.data(),!snap.metadata.fromCache);
    setStatus("Carte reconnue.");
    $("statusCard").classList.add("hidden");
    loader(false);

    const pendingHunt = pendingCapture();
    if (characterToken && pendingHunt && currentPlayer.role==="hunter") {
      await finishCaptureWithCard(characterToken);
      history.replaceState({}, "", location.pathname);
      return;
    }

    if(characterToken) showWesternToast("Ce téléphone est lié à "+currentPlayer.nickname+". Utilisez le scanner du jeu pour recruter.",{title:"PERSONNAGE CONSERVÉ",journal:false});
    if (pendingUrlScan) {
      const token = pendingUrlScan;
      pendingUrlScan = null;
      await processScan(token);
      history.replaceState({}, "", location.pathname);
    }
  }, err => {
    console.error(err);
    setStatus("Impossible de charger le joueur.");
    loader(false);
  });
}

async function claimFromCard(token) {
  loader(true, "Lecture de votre carte...");
  try {
    const preview=await claimCharacter({token,preview:true});
    loader(false);
    if(preview.data.nickname && !await westernConfirm({title:preview.data.nickname,text:"Associer cette carte à ce téléphone pour toute la partie ?",confirmLabel:"C’est ma carte"})) {
      $("statusCard").classList.remove("hidden");
      $("claimScanBtn").classList.remove("hidden");
      return;
    }
    loader(true,"Attribution de la carte…");
    await claimCharacter({ token });
  } catch (err) {
    console.error(err);
    $("statusCard").classList.remove("hidden");
    $("claimScanBtn").classList.remove("hidden");
    incident(networkError(err)?"network":err.code==="functions/already-exists"?"assigned":"card","claim");
    setStatus(err.code==="functions/already-exists" ? "Cette carte est déjà liée. Revenez dans votre navigateur d’origine ou demandez un transfert à la régie." : cleanErrorMessage(err, "Impossible d’attribuer la carte. Scannez une autre carte."));
    loader(false);
  }
}

function subscribeMission(missionId) {
  if (missionId && subscribedMissionId === missionId && unsubMission) return;
  if (subscribedMissionId!==missionId) {
    unconfirmed=null;
    currentMission=null;
    $("missionPanel").classList.add("hidden");
    $("contractDetails").open=false;
    screenPositions.delete("missions");
    if (activeScreen==="missions") window.scrollTo(0,0);
  }
  subscribedMissionId = missionId;
  if (unsubMission) {
    unsubMission();
    unsubMission = null;
  }

  if (!missionId) {
    currentMission = null;
    $("missionPanel").classList.add("hidden");

    return;
  }

  unsubMission = onSnapshot(doc(db, "missions", missionId), snap => {
    if (!snap.exists()) { setDock("Cette mission n’est plus disponible."); return; }
    currentMission = { ...snap.data(), id: snap.id };
    if (unconfirmed && unconfirmed.status!==currentMission.status) unconfirmed=null;

    renderMission(currentMission);
  }, () => {
    setDock("Mission inaccessible. Vérifiez la connexion puis rechargez la page.");
  });
}

function missionReady(m) {
  const teamReady = (m.participants?.length || 0) === Number(m.requiredAccomplices || 0) + 1;
  const itemsReady = (m.items || []).every(x => x.scanned);
  const placesReady = (m.places || []).every(x => x.scanned);
  return teamReady && itemsReady && placesReady && m.status === "active";
}

function missionStateFor(m, ready, pct) {
  if (m.status === "sabotaged_pending_accusation") return { label:"SABOTÉ — UN TRAÎTRE EST PARMI VOUS", cls:"state-sabotaged" };
  if (m.status === "completed") return { label:"COUP RÉUSSI", cls:"state-success" };
  if (["cancelled","cancelled_by_orga","abandoned"].includes(m.status)) return { label:"COUP ABANDONNÉ", cls:"state-abandoned" };
  if (ready) return { label:"PRÊT À TENTER", cls:"state-ready" };
  if (pct <= 0) return { label:"EN PRÉPARATION", cls:"state-preparation" };
  return { label:"LE COUP AVANCE", cls:"state-progress" };
}

function renderMission(m) {
  $("missionPanel").classList.remove("hidden");
  $("myShare").textContent=(m.sharePerPerson||0)+" $ / pers.";
  $("missionTitle").textContent = m.title || "Mission";
  $("missionIntro").textContent = m.intro || "";
  $("missionLoot").textContent = `$${Number(m.lootTotal || 0)}`;
  $("missionShare").textContent = `$${Number(m.sharePerPerson || 0)}`;

  $("missionHero").classList.toggle("hidden", !m.imageUrl);
  if (m.imageUrl) {
    $("missionHeroImg").src = m.imageUrl;
    $("missionHeroImg").alt = `Illustration : ${m.title || "mission"}`;
  }

  const items = $("missionItems");
  items.innerHTML = "";
  items.classList.add("rich-list");
  (m.items || []).forEach(item => {
    const li = document.createElement("li");
    if (item.scanned) li.classList.add("done");

    const img = document.createElement("img");
    img.src = item.imageUrl || "";
    img.alt = item.name;
    img.loading = "lazy";

    const wrap = document.createElement("div");
    wrap.className = "entry-main";

    const label = document.createElement("div");
    label.className = "entry-label";
    const tick = document.createElement("span");
    tick.className = "tick";
    tick.textContent = item.scanned ? "✓" : "○";
    const name = document.createElement("span");
    name.className = "entry-name";
    name.textContent = item.name;
    label.append(tick, name);

    wrap.appendChild(label);
    li.append(img, wrap);
    items.appendChild(li);
  });

  const needed = Number(m.requiredAccomplices || 0);
  const recruited = Math.max(0, (m.participants?.length || 1) - 1);
  $("missionAccompliceHelp").textContent = needed===recruited ? "" :
    "Complices recrutés · "+recruited+" / "+needed+". Toutes les bandes sont admises.";
  const participantList = $("participantList");
  participantList.innerHTML = "";
  (m.participants || []).forEach((p, index) => {
    const li = document.createElement("li");
    li.textContent = p.nickname;
    if (index === 0) li.classList.add("owner");
    participantList.appendChild(li);
  });

  const owner=currentPlayer?.activeMissionId===m.id;
  const step=recruited<needed ? 0 : missionReady(m)||m.status!=="active" ? 2 : 1;
  $("mySeat").textContent=owner?"Vous menez ce coup":"Complice de "+(m.participants?.[0]?.nickname||"l’équipe");
  [...$("steps").children].forEach((el,i)=>{
    el.className=i===step?"now":i<step?"past":"";
    if(i===step) el.setAttribute("aria-current","step");
    else el.removeAttribute("aria-current");
  });
  $("departure").textContent=m.departure?m.departure.nickname+(m.departure.revealed?" a révélé son étoile et lancé un duel.":" a quitté le coup.")+" Les indices sont conservés.":"";
  const places = $("missionPlaces");
  places.innerHTML = "";
  places.classList.add("rich-list");
  (m.places || []).forEach((place, idx) => {
    const li = document.createElement("li");
    if (place.scanned) li.classList.add("done");

    const img = document.createElement("img");
    img.src = place.imageUrl || "";
    img.alt = place.name;
    img.loading = "lazy";

    const wrap = document.createElement("div");
    wrap.className = "entry-main";

    const label = document.createElement("div");
    label.className = "entry-label";
    const tick = document.createElement("span");
    tick.className = "tick";
    tick.textContent = place.scanned ? "✓" : `${idx + 1}.`;
    const name = document.createElement("span");
    name.className = "entry-name";
    name.textContent = place.name;
    label.append(tick, name);

    wrap.appendChild(label);
    li.append(img, wrap);
    places.appendChild(li);
  });

  const total = (m.items?.length || 0) + (m.places?.length || 0) + needed;
  const done = (m.items || []).filter(x => x.scanned).length
    + (m.places || []).filter(x => x.scanned).length
    + recruited;
  const pct = Math.round((done / Math.max(total, 1)) * 100);
  const state = missionStateFor(m, missionReady(m), pct);
  $("missionStateBadge").textContent = state.label;
  $("missionStateBadge").className = `mission-state ${state.cls}`;

  $("missionProgress").style.width = `${m.status === "completed" ? 100 : pct}%`;
  $("missionProgressText").textContent =
    m.status === "completed" ? "Coup réussi" : `${pct} %`;

  const active = m.status === "active";
  $("abandonMissionBtn").classList.toggle("hidden", !active || !owner);
  $("missionScanBtn").classList.toggle("hidden", !active || missionReady(m) ||
    [...(m.items||[]), ...(m.places||[])].every(x=>x.scanned));
  $("resolveMissionBtn").classList.toggle("hidden", !active || !missionReady(m));

  const sabotagePending = owner && m.status === "sabotaged_pending_accusation";
  $("sabotagePanel").classList.toggle("hidden", !sabotagePending);

  if (sabotagePending) {
    const suspects = $("suspectButtons");
    suspects.innerHTML = "";
    (m.participants || [])
      .filter(p => p.uid !== m.ownerUid)
      .forEach(p => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = p.nickname;
        btn.addEventListener("click", () => accuse(p.nickname));
        suspects.appendChild(btn);
      });
  }
  updateActions();
}


function hideDuelIntro() {
  if (duelCountdownTimer) clearTimeout(duelCountdownTimer);
  duelCountdownTimer = null;
  duelCountdownActive = false;
  duelReadyPending = false;
  $("duelIntroModal")?.classList.add("hidden");
  $("duelIntroCard")?.classList.remove("is-countdown");
}

function duelParticipants(d) {
  return d?.type === "bandit" ? [d.player1Uid, d.player2Uid] : [d.hunterUid, d.banditUid];
}

function duelIntroCopy(d) {
  const uid = auth.currentUser?.uid;
  if (d.type === "bandit") {
    const opponent = uid === d.player1Uid ? d.player2Nickname : d.player1Nickname;
    return {
      eyebrow: "DUEL ENGAGÉ",
      title: "PRÉPAREZ-VOUS À DÉGAINER",
      text: `${opponent} est face à vous. Premier à ${Number(d.winScore || 2)}. Mettez-vous en position puis confirmez quand vous êtes prêt.`
    };
  }
  const amHunter = uid === d.hunterUid;
  return amHunter ? {
    eyebrow: "CIBLE IDENTIFIÉE",
    title: `VOUS AVEZ TROUVÉ ${String(d.banditNickname || "VOTRE CIBLE").toUpperCase()} !`,
    text: `Bravo. Sa prime de $${Number(d.targetBounty || 0)} est en jeu. Mettez-vous face à face puis confirmez quand vous êtes prêt.`
  } : {
    eyebrow: "VOUS ÊTES TRAQUÉ",
    title: "UN CHASSEUR VOUS A RETROUVÉ !",
    text: `${d.hunterNickname} est sur vos traces. Votre prime de $${Number(d.targetBounty || 0)} est en jeu. Préparez-vous à défendre votre peau.`
  };
}

function showWaitingDuelIntro(d) {
  const modal = $("duelIntroModal");
  if (!modal) return;
  const copy = duelIntroCopy(d);
  const uid = auth.currentUser?.uid;
  const ready = Array.isArray(d.readyUids) && d.readyUids.includes(uid);
  $("duelIntroEyebrow").textContent = copy.eyebrow;
  $("duelIntroTitle").textContent = copy.title;
  $("duelIntroText").textContent = copy.text;
  $("duelCountdown").classList.add("hidden");
  $("duelReadyBtn").classList.remove("hidden");
  $("duelReadyBtn").disabled = ready || duelReadyPending;
  $("duelReadyBtn").textContent = ready ? "VOUS ÊTES PRÊT" : (duelReadyPending ? "ENREGISTREMENT..." : "PRÊT À DÉGAINER");
  $("duelReadyStatus").textContent = ready
    ? "En attente de votre adversaire…"
    : `${Number(d.readyCount || 0)}/2 duelliste(s) prêt(s).`;
  $("duelIntroCard").classList.remove("is-countdown");
  modal.classList.remove("hidden");
}

function startDuelCountdown(d) {
  if (!d?.id || duelCountdownDone.has(d.id) || duelCountdownActive) return;
  duelCountdownActive = true;
  const modal = $("duelIntroModal");
  const count = $("duelCountdown");
  if (!modal || !count) { duelCountdownDone.add(d.id); duelCountdownActive = false; return; }
  $("duelIntroEyebrow").textContent = "LES DEUX DUELLISTES SONT PRÊTS";
  $("duelIntroTitle").textContent = "AU SIGNAL… DÉGAINEZ !";
  $("duelIntroText").textContent = "Gardez votre choix secret jusqu’au dernier instant.";
  $("duelReadyBtn").classList.add("hidden");
  $("duelReadyStatus").textContent = "";
  $("duelIntroCard").classList.add("is-countdown");
  count.classList.remove("hidden");
  modal.classList.remove("hidden");

  const steps = ["3", "2", "1", "DÉGAINEZ !"];
  let i = 0;
  const tick = () => {
    count.textContent = steps[i];
    count.style.animation = "none";
    void count.offsetWidth;
    count.style.animation = "duelCountPop .55s ease-out";
    if (navigator.vibrate) { try { navigator.vibrate(i < 3 ? 35 : [80,35,80]); } catch {} }
    i++;
    if (i < steps.length) {
      duelCountdownTimer = setTimeout(tick, i === steps.length - 1 ? 650 : 700);
    } else {
      duelCountdownTimer = setTimeout(() => {
        duelCountdownDone.add(d.id);
        duelCountdownActive = false;
        modal.classList.add("hidden");
        count.classList.add("hidden");
        if (currentDuel?.id === d.id) renderDuel(currentDuel);
      }, 850);
    }
  };
  tick();
}

async function markDuelReady() {
  if (sessionStatus !== "open" || !currentDuel?.id || !duelAllowed(currentDuel) || !duelNeedsReady(currentDuel) || duelReadyPending) return;
  const duelId = currentDuel.id;
  duelReadyPending = true;
  showWaitingDuelIntro(currentDuel);
  try {
    const result = await readyDuel({ duelId });
    if (sessionStatus !== "open" || currentDuel?.id !== duelId || !duelAllowed(currentDuel)) return;
    $("duelReadyStatus").textContent = result.data?.message || "Vous êtes prêt. Attendez votre adversaire.";
  } catch (err) {
    if (sessionStatus !== "open" || currentDuel?.id !== duelId || !duelAllowed(currentDuel)) return;
    duelReadyPending = false;
    showWesternToast(cleanErrorMessage(err, "Impossible de confirmer que vous êtes prêt."), { title:"DUEL INTERROMPU", tone:"error" });
    if (duelNeedsReady(currentDuel)) showWaitingDuelIntro(currentDuel);
  }
}


function hideDuelView() {
  $("duelPanel").classList.add("hidden");
  hideDuelIntro();
  exitDuelFocus();
}

function clearDuelView() {
  currentDuel = null;
  pendingMoveRound = null;
  hideDuelView();
}

function subscribeDuel(duelId) {
  if (duelId && subscribedDuelId === duelId && unsubDuel) return;
  subscribedDuelId = duelId;
  if (unsubDuel) {
    unsubDuel();
    unsubDuel = null;
  }

  if (!duelId) {
    clearDuelView();
    return;
  }

  unsubDuel = onSnapshot(doc(db, "duels", duelId), snap => {
    if (!snap.exists()) {
      clearDuelView();
      return;
    }
    if (currentDuel?.id !== snap.id) {
      hideDuelIntro();
      pendingMoveRound = null;
    }
    currentDuel = { id: snap.id, ...snap.data() };
    renderDuel(currentDuel);
  }, err => {
    subscribedDuelId = null;
    clearDuelView();
    console.error("Duel listener failed:", err);
    showWesternToast("Le duel est engagé mais son écran n'a pas pu être chargé. Rechargez la page.", { title:"DUEL BLOQUÉ", tone:"error", duration:5000 });
  });
}

function duelNeedsReady(d) {
  if (!d) return false;
  if (d.status === "waiting") return true;
  const readyUids = Array.isArray(d.readyUids) ? d.readyUids : [];
  return d.status === "active" && readyUids.length < 2 && Number(d.submittedCount || 0) === 0;
}

function enterDuelFocus() {
  conceal();
  hideDuelResult();
  if (scannerMode) closeScanner();
  $("westernConfirmCancel").click();
  document.body.classList.add("duel-focus");
  const panel = $("duelPanel");
  if (panel) {
    panel.classList.remove("hidden");
    requestAnimationFrame(() => { try { panel.scrollTop = 0; } catch {} });
  }
}

function exitDuelFocus() {
  document.body.classList.remove("duel-focus");
}

function renderDuel(d) {
  updateActions();
  if (sessionStatus !== "open" || !duelAllowed(d)) {
    hideDuelView();
    return;
  }
  $("duelPanel").classList.remove("hidden");
  if (d.status === "cancelled_by_orga") {
    clearDuelView();
    return;
  }
  if (d.status !== "resolved") enterDuelFocus();
  const isBanditDuel = d.type === "bandit";
  if (isBanditDuel) {
    $("duelTitle").textContent = "Duel de saloon";
    $("duelSubtitle").textContent = `Le vainqueur peut voler jusqu’à $${Number(d.stake || 0)} à son adversaire. Premier à ${Number(d.winScore || 2)}. Aucun rôle n’est révélé.`;
    $("hunterDuelName").textContent = d.player1Nickname;
    $("banditDuelName").textContent = d.player2Nickname;
    $("hunterDuelScore").textContent = Number(d.player1Score || 0);
    $("banditDuelScore").textContent = Number(d.player2Score || 0);
    if (d.lastRound) {
      const r=d.lastRound;
      if(r.winner==="tie") $("lastRoundText").textContent=`Égalité : ${r.player1MoveLabel} contre ${r.player2MoveLabel}.`;
      else $("lastRoundText").textContent=`${r.player1MoveLabel} contre ${r.player2MoveLabel} — manche pour ${r.winner==="first"?d.player1Nickname:d.player2Nickname}.`;
    } else $("lastRoundText").textContent="Le duel commence à 0–0.";
  } else {
    const amHunter = auth.currentUser?.uid === d.hunterUid;
    $("duelTitle").textContent = amHunter ? "Tentez la capture" : "Défendez votre prime";
    const encounter = amHunter ? `Vous avez identifié ${d.banditNickname}.` : `${d.hunterNickname} vous a retrouvé.`;
    $("duelSubtitle").textContent = `${encounter} Capture à ${d.hunterWinScore ?? 2} points pour le chasseur, fuite à ${d.banditEscapeWinScore ?? 2} points pour la cible.`;
    $("hunterDuelName").textContent = d.hunterNickname;
    $("banditDuelName").textContent = d.banditNickname;
    $("hunterDuelScore").textContent = Number(d.hunterScore || 0);
    $("banditDuelScore").textContent = Number(d.banditScore || 0);
    if (d.lastRound) {
      const r=d.lastRound;
      if(r.winner==="tie") $("lastRoundText").textContent=`Égalité : ${r.hunterMoveLabel} contre ${r.banditMoveLabel}.`;
      else $("lastRoundText").textContent=`${r.hunterMoveLabel} contre ${r.banditMoveLabel} — manche pour ${r.winner==="hunter"?d.hunterNickname:d.banditNickname}.`;
    } else $("lastRoundText").textContent = `Score de départ : ${d.hunterScore ?? 1}–${d.banditScore ?? 0}.`;
  }
  const waiting=duelNeedsReady(d), active=d.status==="active" && !duelNeedsReady(d);
  const inlineReady=$("duelInlineReadyBtn");
  if(inlineReady) inlineReady.classList.toggle("hidden", !waiting);
  if(waiting){
    pendingMoveRound = null;
    $("duelMoves").classList.add("hidden");
    $("duelWaiting").textContent=`Préparation du duel — ${Number(d.readyCount || 0)}/2 prêt(s).`;
    if(inlineReady){
      const uid=auth.currentUser?.uid;
      const ready=Array.isArray(d.readyUids)&&d.readyUids.includes(uid);
      inlineReady.disabled=ready||duelReadyPending;
      inlineReady.textContent=ready?"VOUS ÊTES PRÊT":"PRÊT À DÉGAINER";
    }
    showWaitingDuelIntro(d);
    return;
  }
  if(inlineReady) inlineReady.classList.add("hidden");
  if(active && !duelCountdownDone.has(d.id)){
    $("duelMoves").classList.add("hidden");
    $("duelWaiting").textContent="Les deux joueurs sont prêts. Dégainage imminent…";
    startDuelCountdown(d);
    return;
  }
  $("duelMoves").classList.toggle("hidden",!active || duelCountdownActive);
  if(!active){
    hideDuelIntro();
    exitDuelFocus();
    pendingMoveRound = null; const result=d.result||{};
    if(isBanditDuel) $("duelWaiting").textContent=`${result.winnerNickname || "Le vainqueur"} remporte le duel et repart avec $${Number(result.stolenAmount||0)}.`;
    else $("duelWaiting").textContent=result.winner==="hunter"?`${d.banditNickname} est capturé. Prime encaissée : $${Number(result.capturedBounty||0)}.`:`${d.banditNickname} s'échappe et gagne $${Number(result.escapeBonus||0)} de prime.`;
    return;
  }
  const duelMovePending = pendingMoveRound === Number(d.round ?? 1);
  $("duelWaiting").textContent=duelMovePending?"Choix enregistré. En attente de votre adversaire...":"Choisissez secrètement votre action.";
  [...$("duelMoves").querySelectorAll("button")].forEach(btn=>btn.disabled=duelMovePending);
}

async function playDuelMove(move) {
  if (sessionStatus !== "open" || !currentDuel || !duelAllowed(currentDuel) || currentDuel.status !== "active" || pendingMoveRound === Number(currentDuel.round ?? 1)) return;
  const duelId = currentDuel.id;
  const round = Number(currentDuel.round ?? 1);

  pendingMoveRound = round;
  renderDuel(currentDuel);

  try {
    const result = await chooseDuelMove({
      duelId,
      round,
      move
    });

    if (result.data?.message && currentDuel?.id === duelId && Number(currentDuel.round ?? 1) === round) {
      $("duelWaiting").textContent = result.data.message;
    }
  } catch (err) {
    if (currentDuel?.id !== duelId || Number(currentDuel.round ?? 1) !== round) return;
    pendingMoveRound = null;
    showWesternToast(cleanErrorMessage(err, "Impossible de jouer cette action."), { title: "DUEL INTERROMPU", tone: "error" });
    if (currentDuel) renderDuel(currentDuel);
  }
}

async function finishCaptureWithCard(cardToken) {
  const pending = pendingCapture();
  if (!pending) return;
  if(currentPlayer.activeParticipationMissionId && pending.missionId!==currentPlayer.activeParticipationMissionId){
    savePendingCapture(null);renderPendingCapture();
    return showWesternToast("Préparez la capture depuis votre mission actuelle.",{title:"MISSION MODIFIÉE"});
  }
  loader(true, `Vérification de ${pending.nickname}...`);
  try {
    const result = await confirmCapture({
      nickname: pending.nickname,
      cardToken
    });
    savePendingCapture(null);
    renderPendingCapture();
    if(result.data?.duelId) subscribeDuel(result.data.duelId);
    const bounty = Number(result.data?.targetBounty || 0);
    showWesternToast(
      result.data?.message || `Bravo, vous avez retrouvé ${pending.nickname}. Sa prime de $${bounty} est en jeu.`,
      { title: "CIBLE IDENTIFIÉE !", tone: "success", duration: 4200 }
    );
  } catch (err) {
    console.error(err);
    const msg = cleanErrorMessage(err, "Cette carte ne correspond pas à votre cible.");
    const wrongTarget = /bon bandit|ce n.est pas/i.test(msg);
    showWesternToast(msg, { title: wrongTarget ? "FAUSSE PISTE !" : "CHASSE INTERROMPUE", tone: "error", duration: 4300 });
    incident(networkError(err)?"network":"wrongCard","capture");
    retryScan("capture");
  } finally {
    loader(false);
  }
}

function renderRankedList(listEl, entries, valueKey, emptyText) {
  listEl.innerHTML = "";
  if (!entries.length) {
    const li = document.createElement("li");
    li.textContent = emptyText;
    listEl.appendChild(li);
    return;
  }

  entries.forEach(entry => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    const value = document.createElement("strong");
    name.textContent = `“${entry.nickname}”`;
    value.textContent = `$${Number(entry[valueKey] || 0)}`;
    li.append(name, value);
    listEl.appendChild(li);
  });
}

function subscribeMostWanted() {
  if (unsubWanted) return;
  unsubWanted = onSnapshot(doc(db, "publicBoards", "mostWanted"), snap => {
    const entries = snap.exists() ? (snap.data().entries || []) : [];
    finalBandits=entries; personalEnd();
    renderRankedList($("wantedList"), entries, "bounty", "Aucune prime pour le moment.");
    renderRankedList($("hallBanditList"), entries, "bounty", "Aucun hors-la-loi recherché pour le moment.");
  });
}

function setHunterHallAvailability(ended) {
  const tab = document.querySelector('[data-hall="hunters"]');
  tab.classList.toggle("hidden", !ended);
  if (!ended) {
    if (unsubHunters) unsubHunters();
    unsubHunters = null;
    finalLaw=[]; $("personalEnd").classList.add("hidden");
    $("hallHunterList").replaceChildren();
    if (tab.classList.contains("active")) showHallPanel("gangs");
    return;
  }
  if (unsubHunters) return;
  unsubHunters = onSnapshot(doc(db, "publicBoards", "hunters"), snap => {
    const board = snap.data();
    const entries = board?.sessionId === subscribedSessionId ? board.entries || [] : [];
    finalLaw=entries; personalEnd();
    renderRankedList($("hallHunterList"), entries, "earnings", "Aucun chasseur enregistré.");
  }, () => setHunterHallAvailability(false));
}

function renderGangBoardData() {
  const board = $("gangBoard");
  if (!board) return;
  board.innerHTML = "";
  if (!lastGangBoardData) return;
  const data = lastGangBoardData;
  let gangs = data.gangs || [];
  if (Array.isArray(activeGangIds) && activeGangIds.length) gangs = gangs.filter(g => activeGangIds.includes(g.id));
  const scores = data.scores || {};
  const max = Math.max(1, ...gangs.map(g => Number(scores[g.id] || 0)));
  [...gangs]
    .sort((a, b) => Number(scores[b.id] || 0) - Number(scores[a.id] || 0))
    .forEach(g => {
      const score = Number(scores[g.id] || 0);
      const row = document.createElement("div"); row.className = "gang-row";
      const name = document.createElement("div"); name.className = "gang-name"; name.textContent = g.name;
      const track = document.createElement("div"); track.className = "gang-track";
      const fill = document.createElement("div"); fill.className = "gang-fill"; fill.style.background = g.color; fill.style.width = `${Math.max(2, (score / max) * 100)}%`; track.appendChild(fill);
      const value = document.createElement("div"); value.className = "gang-score"; value.textContent = `$${score}`;
      row.append(name, track, value); board.appendChild(row);
    });
}
function subscribeSessionGangs(sessionId) {
  if (!sessionId || subscribedSessionId === sessionId) return;
  if (unsubSession) unsubSession();
  setHunterHallAvailability(false);
  subscribedSessionId = sessionId;
  sessionStatus = null;
  closedConfirmed=false;
  unsubSession = onSnapshot(doc(db,"sessions",sessionId), { includeMetadataChanges: true }, snap => {
    const sessionData = snap.exists() ? snap.data() : null;
    const previousStatus = sessionStatus;
    sessionStatus = sessionData?.status ?? null;
    activeGangIds = sessionData?.activeGangIds || null;
    const ended=sessionStatus==="ended" && !snap.metadata.fromCache;
    setHunterHallAvailability(ended);
    if(ended && !closedConfirmed) {
      screenPositions.delete("wanted");
      showMainScreen("wanted");
      window.scrollTo(0,0);
    }
    closedConfirmed=ended; personalEnd();

    // Un reset de partie doit aussi vider les traces gardées sur le téléphone.
    const resetVersion = Number(sessionData?.resetVersion || 0);
    const key = resetVersionStorageKey(sessionId);
    let seenVersion = null;
    try {
      const raw = localStorage.getItem(key);
      seenVersion = raw === null ? null : Number(raw);
    } catch {}

    if (seenVersion !== null && seenVersion !== resetVersion) {
      clearLocalRoundState();
      try { localStorage.setItem(key, String(resetVersion)); } catch {}
    } else if (seenVersion === null) {
      try { localStorage.setItem(key, String(resetVersion)); } catch {}
    }

    if (currentDuel && previousStatus !== sessionStatus) {
      renderDuel(currentDuel);
      if (sessionStatus === "pause") {
        showWesternToast("Le duel reprendra à la réouverture de la partie.", {title: "PARTIE EN PAUSE", journal: false});
      }
    }
    updateActions();
    flushVerdict();
    renderGangBoardData();
  });
}
function subscribeGangBoard() {
  if (unsubGangs) return;
  unsubGangs = onSnapshot(doc(db, "publicBoards", "gangs"), snap => {
    lastGangBoardData = snap.exists() ? snap.data() : null; personalEnd();
    renderGangBoardData();
  });
}

function showMainScreen(name) {
  screenPositions.set(activeScreen,window.scrollY);
  activeScreen=name;
  conceal();
  const map = {
    missions: $("screenMissions"),
    wanted: $("screenWanted"),
    rules: $("screenRules")
  };

  Object.entries(map).forEach(([key, el]) => {
    el.classList.toggle("hidden", key !== name);
  });

  [...document.querySelectorAll(".nav-btn")].forEach(btn => {
    btn.classList.toggle("active", btn.dataset.nav === name);
  });

  updateActions();
  window.scrollTo(0,screenPositions.get(name) || 0);
}

function showHallPanel(name) {
  const panels = {
    gangs: $("hallGangs"),
    bandits: $("hallBandits"),
    hunters: $("hallHunters")
  };

  Object.entries(panels).forEach(([key, el]) => {
    el.classList.toggle("hidden", key !== name);
  });

  [...document.querySelectorAll(".hall-tab")].forEach(btn => {
    btn.classList.toggle("active", btn.dataset.hall === name);
  });
}

function renderRulesForRole(role) {
  $("banditRules").classList.toggle("hidden", role !== "bandit");
  $("hunterRules").classList.toggle("hidden", role !== "hunter");
}


function tokenFromDecoded(text) {
  const raw=String(text||"").trim();
  try {
    const u=new URL(raw);
    return u.searchParams.get("p") || u.searchParams.get("scan") || raw;
  } catch { return raw; }
}

function closeScanner() {
  scannerMode = null;
  $("scannerModal").classList.add("hidden");
  stopReader();
}

async function handleScannedValue(decoded) {
  const token = tokenFromDecoded(decoded);
  const mode = scannerMode;
  if (!mode) return;
  closeScanner();
  if (!token) return;
  if (mode === "recruit") return finishRecruitmentWithCard(token);
  if (mode === "capture") return finishCaptureWithCard(token);
  if (mode === "bandit-duel") {
    loader(true,"Préparation du duel...");
    try {
      const result=await startBanditDuel({cardToken:token});
      if(result.data?.duelId) subscribeDuel(result.data.duelId);
      showWesternToast(result.data.message||"Duel engagé.", { title: "DUEL ENGAGÉ !", tone: "neutral", duration:3000 });
    }
    catch(err){ showWesternToast(cleanErrorMessage(err, "Impossible de lancer ce duel."), { title: "DUEL REFUSÉ", tone: "error" });retryScan("bandit-duel"); }
    finally{loader(false);} return;
  }
  if (mode === "claim") return claimFromCard(token);
  return processScan(token);
}

function openScanner(mode, title) {
  closeScanner();
  scannerMode = mode;
  $("manual").reset();
  $("manualHint").textContent=mode==="mission"?"Code sous le QR de l’objet ou du lieu.":mode==="claim"?"Code d’activation fourni par la régie.":"Code temporaire affiché par l’autre joueur.";
  $("scannerTitle").textContent = title || "QR WANTED!";
  $("scannerModal").classList.remove("hidden");
  $("scannerModal").querySelector(".scanner-sheet").scrollTop = 0;
  startReader(handleScannedValue);
}

async function processScan(token) {
  loader(true, "Lecture de la piste...");
  try {
    const result = await scanGameToken({ token });
    showWesternToast(result.data.message || "QR validé.", {
      title: result.data.title || "PISTE VALIDÉE",
      tone: result.data.tone || "success",
      duration: result.data.alreadyValidated ? 2800 : 3600
    });
  } catch (err) {
    console.error(err);
    const msg = cleanErrorMessage(err, "Ce QR ne peut pas être utilisé.");
    if (networkError(err)) {
      incident("network","mission");
      showWesternToast("Vérifiez la liste des indices après reconnexion avant de rescanner.",{title:"CONNEXION PERDUE",tone:"error"});
      return;
    }
    incident(/objet ne sert/i.test(msg)?"object":/lieu ne sert/i.test(msg)?"place":/aucun objet/i.test(msg)?"unknown":"scan","mission");
    const title = /trop tôt/i.test(msg) ? "PAS SI VITE, COWBOY" : /déjà/i.test(msg) ? "DÉJÀ FAIT" : "FAUSSE PISTE";
    showWesternToast(msg, { title, tone: "error", duration: 3800 });
    retryScan("mission");
  } finally {
    loader(false);
  }
}

async function finishRecruitmentWithCard(cardToken) {
  const missionId=currentPlayer?.activeMissionId;
  if (!missionId) return;
  loader(true,"Vérification de la carte…");
  try {
    const result = await confirmRecruitment({missionId,cardToken});
    showWesternToast(result.data.message || "Complice recruté.", { title: "COMPLICE RECRUTÉ", tone: "success" });
  } catch (err) {
    console.error(err);
    showWesternToast(cleanErrorMessage(err, "Cette carte ne correspond pas au complice attendu."), { title: "MAUVAISE CARTE", tone: "error" });
    incident(networkError(err)?"network":"busy","recruit");
    retryScan("recruit");
  } finally {
    loader(false);

  }
}

async function accuse(nickname) {
  const mission=currentMission;
  if (!mission) return;
  if (!await westernConfirm({
    title: "ACCUSER UN SABOTEUR ?",
    text: `Accuser ${nickname} ? Vous n'aurez qu'une seule accusation.`,
    confirmLabel: "ACCUSER"
  })) return;

  await submitVerdict(mission,nickname);
}

$("requestMissionBtn").addEventListener("click", async () => {
  loader(true, "Préparation du coup...");
  try {
    await requestMission();
  } catch (err) {
    showWesternToast(cleanErrorMessage(err, "Impossible de générer la mission."), { title: "AUCUN COUP EN VUE", tone: "error" });
  } finally {
    loader(false);
  }
});

$("resolveMissionBtn").addEventListener("click", async () => {
  const mission=currentMission;
  if (!await westernConfirm({
    title: "TENTER LE COUP ?",
    text: "Votre équipe est prête. Une fois lancé, le coup sera résolu.",
    confirmLabel: "TENTER LE COUP"
  })) return;

  await submitVerdict(mission);
});

$("abandonMissionBtn").addEventListener("click", async () => {
  const missionId=currentMission?.id;
  if (currentMission?.status !== "active") return;
  if (!await westernConfirm({
    title: "ABANDONNER LE COUP ?",
    text: "Les complices seront libérés et personne ne gagnera rien.",
    confirmLabel: "ABANDONNER"
  })) return;

  if (currentMission?.id!==missionId || currentMission.status!=="active" || sessionStatus!=="open") return;
  loader(true, "Annulation du coup...");
  try {
    await abandonMission();

  } catch (err) {
    showWesternToast(cleanErrorMessage(err, "Impossible d'abandonner la mission."), { title: "IMPOSSIBLE D’ABANDONNER", tone: "error" });
  } finally {
    loader(false);
  }
});


[...document.querySelectorAll(".nav-btn")].forEach(btn => {
  btn.addEventListener("click", () => showMainScreen(btn.dataset.nav));
});

[...document.querySelectorAll(".hall-tab")].forEach(btn => {
  btn.addEventListener("click", () => showHallPanel(btn.dataset.hall));
});

$("captureForm").addEventListener("submit", async event => {
  event.preventDefault();
  const nickname = validateName("capture");
  if (!nickname) return;

  if(currentPlayer.activeParticipationMissionId && !await westernConfirm({title:"Révéler votre étoile ?",text:"Dès que la bonne carte est validée, le duel vous retire du coup et consomme une tentative.",confirmLabel:"Préparer le duel"})) return;
  loader(true, "Recherche de la cible...");
  try {
    const result = await prepareCapture({ nickname });
    savePendingCapture({ nickname: result.data.nickname,missionId:currentPlayer.activeParticipationMissionId||null });
    $("captureNickname").value = "";
    renderPendingCapture();
    showWesternToast(result.data.message || "Action enregistrée.", { title: "TÉLÉGRAMME", tone: "success" });
  } catch (err) {
    showWesternToast(cleanErrorMessage(err, "Impossible de préparer cette capture."), { title: "PISTE PERDUE", tone: "error" });
  } finally {
    loader(false);
  }
});

$("cancelCaptureBtn").addEventListener("click", () => {
  savePendingCapture(null);
  renderPendingCapture();
});


[...$("duelMoves").querySelectorAll("button")].forEach(btn => {
  btn.addEventListener("click", () => playDuelMove(btn.dataset.move));
});

$("duelReadyBtn").addEventListener("click", markDuelReady);
$("duelInlineReadyBtn")?.addEventListener("click", markDuelReady);


$("westernToastClose").addEventListener("click", hideWesternToast);
$("missionScanBtn").addEventListener("click",()=>openScanner("mission","Scanner un objet ou un lieu"));
$("participationScanBtn").addEventListener("click",()=>openScanner("mission","Scanner pour le coup"));
$("scanRecruitBtn").addEventListener("click",()=>openScanner("recruit","Scanner la carte du complice"));
$("scanCaptureBtn").addEventListener("click",()=>openScanner("capture","Scanner la carte de la cible"));
$("banditDuelScanBtn").addEventListener("click",()=>openScanner("bandit-duel","Scanner l’adversaire"));
$("claimScanBtn").addEventListener("click",()=>openScanner("claim","Scanner votre carte personnage"));
$("closeScannerBtn").addEventListener("click",closeScanner);
onAuthStateChanged(auth, async user => {
  if (!user) {
    try {
      loader(true, "Ouverture du registre...");
      await signInAnonymously(auth);
    } catch (err) {
      console.error(err);
      setStatus("Authentification impossible.");
      loader(false);
    }
    return;
  }

  loadLocalJournal();
  subscribeGameplay();
  subscribeAnnouncement();
  subscribeJournal();
  subscribeGangBoard();
  subscribeMostWanted();
  subscribePlayer(user.uid);
  showMainScreen("missions");
});

function personalEnd(){
  const p=currentPlayer;
  const final=closedConfirmed && p;
  $("personalEnd").classList.toggle("hidden",!final);
  $("hallBanditTitle").textContent=final?"Tous les hors-la-loi":"Most Wanted · Top "+(gameplaySettings.mostWantedCount||15);
  if(!final) return;
  const hunter=p.role==="hunter", group=hunter?finalLaw:finalBandits;
  const score=Number((hunter?p.hunterEarnings:p.bounty)||0);
  const ahead=group.filter(e=>Number(e[hunter?"earnings":"bounty"])>score).length;
  const rank=group.some(e=>e.nickname===p.nickname)?("Rang "+(ahead+1)+" sur "+group.length):"Calcul du rang…";
  $("myResult").textContent=p.nickname+" · "+score+" $";
  $("myRank").textContent=rank+(hunter?" parmi les chasseurs":" parmi les hors-la-loi");
  const board=lastGangBoardData;
  if(!hunter && board?.scores && p.gangName){
    const value=board.scores[p.gangId]||0;
    const pos=(board.gangs||[]).filter(g=>board.scores[g.id]>value).length+1;
    $("myRank").textContent+=" · "+p.gangName+" au rang "+pos+" avec "+value+" $";
  }
  $("myStats").textContent="Coups réussis · "+(p.missionsWon||0)+"   /   Duels gagnés · "+(p.duelsWon||0)+" sur "+(p.duelsPlayed||0)+
    (hunter?"   /   Captures · "+(p.capturesWon||0)+"   /   Tentatives utilisées · "+(p.huntCount||0)+" sur 5":"");
}
$("fullRanks").onclick=()=>jumpTo("hallCard");
$("manual").onsubmit=e=>{
  e.preventDefault();
  const code=e.target.querySelector("input").value.trim().toUpperCase().replace(/\s/g,"");
  if(code) handleScannedValue(scannerMode==="mission"?code:"CODE:"+code);
};
$("shareCode").onclick=async()=>{
  try{
    const uid=currentPlayer.uid;
    const {data}=await fieldAction({action:"share"});
    if(currentPlayer?.uid!==uid) return;
    $("shareText").textContent=data.code+" · valable 90 secondes";
    clearTimeout(shareTimer);
    shareTimer=setTimeout(()=>$("shareText").textContent="Code expiré.",90000);
  }catch(e){$("shareText").textContent=cleanErrorMessage(e);}
};
$("recoverForm").onsubmit=async e=>{
  e.preventDefault();
  const code=e.target.querySelector("input").value.trim().toUpperCase();
  loader(true,"Transfert en cours…");
  try{await fieldAction({action:"recover",code});$("recoverForm").reset()}
  catch(err){setStatus(cleanErrorMessage(err,"Impossible de transférer ce personnage."))}
  finally{loader(false)}
};
async function chooseInfiltration(action){
  const missionId=currentPlayer?.activeParticipationMissionId;
  if(!missionId) return;
  if(action==="leave" && !await westernConfirm({title:"Quitter le coup ?",text:"Vous renoncez à votre part. L’équipe garde les indices trouvés.",confirmLabel:"Quitter"})) return;
  loader(true,"Enregistrement…");
  try{
    await infiltration({action,missionId});
    if(action==="leave"){savePendingCapture(null);renderPendingCapture();conceal()}
  }catch(err){showWesternToast(cleanErrorMessage(err),{title:"CHOIX REFUSÉ",tone:"error"})}
  finally{loader(false)}
}
$("sabotage").onclick=()=>chooseInfiltration(currentPlayer.sabotageMission===currentPlayer.activeParticipationMissionId?"help":"sabotage");
$("leave").onclick=()=>chooseInfiltration("leave");


$("undercover").addEventListener("toggle",updateActions);
