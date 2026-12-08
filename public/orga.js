import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import { getFirestore, doc, collection, onSnapshot, query, where, orderBy, limit } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-functions.js";
import { firebaseConfig, REGION } from "/firebase-config.js";
const app=initializeApp(firebaseConfig), auth=getAuth(app), db=getFirestore(app), functions=getFunctions(app,REGION), $=id=>document.getElementById(id);
await setPersistence(auth,browserLocalPersistence);
const calls={session:httpsCallable(functions,"orgaUpdateSession"),gameplay:httpsCallable(functions,"orgaUpdateGameplay"),content:httpsCallable(functions,"orgaUpdateContent"),player:httpsCallable(functions,"orgaPatchPlayer"),cancelMission:httpsCallable(functions,"orgaCancelMission"),announce:httpsCallable(functions,"orgaSendAnnouncement"),reset:httpsCallable(functions,"orgaResetSession"),resetPlayer:httpsCallable(functions,"orgaResetPlayer"),printQr:httpsCallable(functions,"orgaPrintQr")};
let state={sessionId:null,session:null,gameplay:{},players:[],missions:[],duels:[],gangs:[],items:[],places:[],templates:[],boards:{},logs:[],contentMode:"items"};
const sessionSubscriptions=[];
const unsubs=[]; const load=(show,text="Chargement...")=>{$("orgaLoader").classList.toggle("hidden",!show);$("orgaLoader").querySelector("span").textContent=text;};
function money(n){return `$${Number(n||0)}`;} function fmtTime(ts){try{return ts?.toDate().toLocaleTimeString("fr-BE",{hour:"2-digit",minute:"2-digit",second:"2-digit"})||"—";}catch{return"—";}}
function safe(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
async function call(name,data={},msg="Enregistrement..."){load(true,msg);try{return await calls[name](data);}catch(e){alert(e.message||"Erreur");throw e;}finally{load(false);}}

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

onAuthStateChanged(auth, async user => {
  const email = String(user?.email || "").toLowerCase();
  const allowed = !!user && email === ORGA_EMAIL && user.emailVerified === true;
  $("loginPanel").classList.toggle("hidden", allowed);
  $("dashboard").classList.toggle("hidden", !allowed);
  $("sessionBadge").textContent = allowed ? "ORGA" : "Connexion";
  if ($("orgaAccount")) $("orgaAccount").textContent = user?.email || "—";
  if (!user) {
    $("loginMessage").textContent = "Utilisez le compte Google autorisé.";
    return;
  }
  if (!allowed) {
    $("loginMessage").textContent = `Le compte ${user.email || "connecté"} n'est pas autorisé. Cliquez de nouveau sur Connexion Google pour choisir un autre compte.`;
    return;
  }
  await user.getIdToken(true);
  startDashboard();
});

function startDashboard(){if(unsubs.length)return;unsubs.push(onSnapshot(doc(db,"config","activeSession"),s=>{if(!s.exists() || s.data().sessionId===state.sessionId)return;state.sessionId=s.data().sessionId;sessionDraft=false;subscribeSessionData();}));unsubs.push(onSnapshot(doc(db,"config","gameplay"),s=>{state.gameplay=s.exists()?s.data():{};renderGameplay();}));unsubs.push(onSnapshot(collection(db,"missionTemplates"),s=>{state.templates=s.docs.map(d=>({id:d.id,...d.data()}));renderMissionEditors();}));unsubs.push(onSnapshot(collection(db,"items"),s=>{state.items=s.docs.map(d=>({id:d.id,...d.data()}));renderContent();}));unsubs.push(onSnapshot(collection(db,"places"),s=>{state.places=s.docs.map(d=>({id:d.id,...d.data()}));renderContent();}));unsubs.push(onSnapshot(collection(db,"gangs"),s=>{state.gangs=s.docs.map(d=>({id:d.id,...d.data()}));renderContent();renderSettingsSession();}));unsubs.push(onSnapshot(doc(db,"publicBoards","mostWanted"),s=>{state.boards.wanted=s.data()||{};renderLive();}));unsubs.push(onSnapshot(doc(db,"publicBoards","gangs"),s=>{state.boards.gangs=s.data()||{};renderLive();}));unsubs.push(onSnapshot(doc(db,"publicBoards","announcement"),s=>{state.boards.announcement=s.data()||{};renderAnnouncement();}));unsubs.push(onSnapshot(query(collection(db,"logs"),orderBy("createdAt","desc"),limit(100)),s=>{state.logs=s.docs.map(d=>({id:d.id,...d.data()}));renderHistory();}));}
function subscribeSessionData(){if(!state.sessionId)return;
  sessionSubscriptions.splice(0).forEach(stop=>stop());
  state.session=null;state.players=[];state.duels=[];state.missions=[];sessionSubscriptions.push(onSnapshot(doc(db,"sessions",state.sessionId),s=>{state.session=s.data()||{};renderLive();renderPlayers();renderHistory();renderSettingsSession();renderPhaseControls();}));sessionSubscriptions.push(onSnapshot(query(collection(db,"players"),where("sessionId","==",state.sessionId)),s=>{state.players=s.docs.map(d=>({uid:d.id,...d.data()}));renderLive();renderPlayers();}));sessionSubscriptions.push(onSnapshot(query(collection(db,"missions"),where("sessionId","==",state.sessionId)),s=>{state.missions=s.docs.map(d=>({id:d.id,...d.data()}));renderLive();}));sessionSubscriptions.push(onSnapshot(query(collection(db,"duels"),where("sessionId","==",state.sessionId)),s=>{state.duels=s.docs.map(d=>({id:d.id,...d.data()}));renderLive();}));}

function duelReadiness(duel) {
  if (duel.status !== "waiting") return "";
  const ready = Number(duel.readyCount ?? duel.readyUids?.length ?? 0);
  return `En attente • ${ready}/2 prêts • `;
}
const phaseNames = { preparation:"Préparation", open:"Ouverte", pause:"En pause", ended:"Terminée", resetting:"Réinitialisation" };
function renderLive(){const ps=state.players, bandits=ps.filter(p=>p.role==="bandit"), hunters=ps.filter(p=>p.role==="hunter"), missions=state.missions.filter(m=>["active","sabotaged_pending_accusation"].includes(m.status)),duels=state.duels.filter(d=>["waiting","active"].includes(d.status));$("kpiPlayers").textContent=ps.length;$("kpiBandits").textContent=bandits.length;$("kpiHunters").textContent=hunters.length;$("kpiMissions").textContent=missions.length;$("kpiDuels").textContent=duels.length;if(state.session){$("sessionBadge").textContent=phaseNames[state.session.status]||state.session.status||"—";$("sessionSummary").innerHTML=`<div class="live-row"><span>Nom</span><strong>${safe(state.session.name)}</strong></div><div class="live-row"><span>Statut</span><strong>${safe(state.session.status)}</strong></div><div class="live-row"><span>Capacité</span><strong>${ps.length}/${Number(state.session.capacity||0)}</strong></div><div class="live-row"><span>Cible chasseurs</span><strong>${Number(state.session.hunterTarget||0)}</strong></div>`;}
const gb=state.boards.gangs||{},scores=gb.scores||{},gl=gb.gangs||[];$("liveGangs").innerHTML=[...gl].sort((a,b)=>(scores[b.id]||0)-(scores[a.id]||0)).map(g=>`<div class="live-row"><span>${safe(g.name)}</span><strong>${money(scores[g.id])}</strong></div>`).join("");renderRank($("liveWanted"),state.boards.wanted?.entries||[],"bounty");renderRank($("liveHunters"),hunters.map(p=>({nickname:p.nickname,earnings:Number(p.hunterEarnings||0)})).sort((a,b)=>b.earnings-a.earnings).slice(0,Number(state.gameplay.mostWantedCount||15)),"earnings");$("liveMissions").innerHTML=missions.length?missions.map(m=>`<div class="live-row"><span><strong>${safe(m.ownerNickname)}</strong> — ${safe(m.title)}<br><small>${(m.participants||[]).length}/${Number(m.requiredAccomplices||0)+1} participants • ${safe(m.status)}</small></span><button class="secondary" onclick="window.cancelMission('${m.id}')">Annuler</button></div>`).join(""):"<p class=muted>Aucune mission active.</p>";$("liveDuels").innerHTML=duels.length?duels.map(d=>d.type==="bandit"?`<div class="live-row"><span><strong>${safe(d.player1Nickname)}</strong> vs <strong>${safe(d.player2Nickname)}</strong><br><small>${duelReadiness(d)}Duel hors-la-loi • enjeu ${money(d.stake)}</small></span><strong>${d.player1Score||0}–${d.player2Score||0}</strong></div>`:`<div class="live-row"><span><strong>${safe(d.hunterNickname)}</strong> vs <strong>${safe(d.banditNickname)}</strong><br><small>${duelReadiness(d)}Capture</small></span><strong>${d.hunterScore||0}–${d.banditScore||0}</strong></div>`).join(""):"<p class=muted>Aucun duel actif.</p>";}
function renderRank(el,entries,key){el.innerHTML=entries.length?entries.map(e=>`<li><span>${safe(e.nickname)}</span> <strong>${money(e[key])}</strong></li>`).join(""):"<li>Aucun résultat.</li>";}
window.cancelMission=async id=>{if(confirm("Annuler cette mission et libérer tous ses participants ?"))await call("cancelMission",{missionId:id});};

function renderPlayers() {
  const q = $("playerSearch").value.toLowerCase().trim();
  const players = state.players.filter(p=>!q || String(p.nickname).toLowerCase().includes(q))
    .sort((a,b)=>String(a.nickname).localeCompare(String(b.nickname)));
  $("playersBody").innerHTML = players.map(p => {
    const status = p.activeDuelId ? "Duel" : p.activeMissionId ? "Mission" : p.activeParticipationMissionId ? "Complice" : p.protectionUntil?.toMillis?.() > Date.now() ? "Protection" : "Libre";
    const end = ["ended","resetting"].includes(state.session?.status);
    const actions = [
      ["editBounty","Prime"],["editEarnings","Gains"],["changeRole","Rôle"],["changeGang","Bande"],
      ["protect","Protection"],["clearProtection","Lever"],...(p.activeMissionId ? [["cancelMission","Annuler mission"]] : []),["resetPlayer","Reset joueur"]
    ].map(([action,label]) => `<button data-action="${action}" ${end?"disabled":""}>${label}</button>`).join("");
    return `<tr data-uid="${safe(p.uid)}"><td><strong>${safe(p.nickname)}</strong></td><td>${p.role==="hunter"?"Chasseur":"Hors-la-loi"}</td><td>${safe(p.gangName||"—")}</td><td>${money(p.bounty)}</td><td>${money(p.hunterEarnings)}</td><td>${status}</td><td><div class="mini-actions">${actions}</div></td></tr>`;
  }).join("");
}
$("playersBody").addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const uid = button.closest("tr").dataset.uid;
  const player = state.players.find(p=>p.uid===uid);
  if (!player) return;
  const actions = {
    editBounty:()=>window.editBounty(uid,player.bounty || 0), editEarnings:()=>window.editEarnings(uid,player.hunterEarnings || 0),
    changeRole:()=>window.changeRole(uid,player.role), changeGang:()=>window.changeGang(uid,player.gangId || ""),
    protect:()=>window.protect(uid),clearProtection:()=>window.clearProtection(uid),
    cancelMission:()=>window.cancelMission(player.activeMissionId),resetPlayer:()=>window.resetPlayer(uid,player.nickname)
  };
  actions[button.dataset.action]?.();
});
$("playerSearch").addEventListener("input",renderPlayers);window.editBounty=async(uid,v)=>{const n=prompt("Nouvelle prime",v);if(n!==null)await call("player",{uid,patch:{bounty:Number(n)}});};window.editEarnings=async(uid,v)=>{const n=prompt("Nouveaux gains chasseur",v);if(n!==null)await call("player",{uid,patch:{hunterEarnings:Number(n)}});};window.changeRole=async(uid,current)=>{const v=prompt("Rôle : bandit ou hunter",current);if(v&&["bandit","hunter"].includes(v))await call("player",{uid,patch:{role:v}});};window.changeGang=async(uid,current)=>{const v=prompt("Bande : rattlesnakes, coyotes, scorpions ou vultures",current);if(v&&["rattlesnakes","coyotes","scorpions","vultures"].includes(v))await call("player",{uid,patch:{role:"bandit",gangId:v}});};window.resetPlayer=async(uid,nick)=>{if(confirm(`Réinitialiser complètement ${nick} et libérer sa carte ?`))await call("resetPlayer",{uid},"Réinitialisation du joueur...");};window.protect=async uid=>{const n=prompt("Minutes de protection",15);if(n!==null)await call("player",{uid,patch:{protectionMinutes:Number(n)}});};window.clearProtection=uid=>call("player",{uid,patch:{clearProtection:true}});

function renderMissionEditors(){$("missionConfigList").innerHTML=state.templates.sort((a,b)=>(a.tier||1)-(b.tier||1)).map(t=>`<div class="editor-row"><div class="editor-grid"><label>Mission<input data-f="title" value="${safe(t.title)}"></label><label>Niveau<input data-f="tier" type="number" value="${Number(t.tier||1)}"></label><label>Part $<input data-f="sharePerPerson" type="number" value="${Number(t.sharePerPerson||0)}"></label><label>Complices min<input data-f="accomplicesMin" type="number" value="${Number(t.accomplicesMin||0)}"></label><label>Complices max<input data-f="accomplicesMax" type="number" value="${Number(t.accomplicesMax||0)}"></label><label>Actif<select data-f="active"><option value="true" ${t.active!==false?"selected":""}>Oui</option><option value="false" ${t.active===false?"selected":""}>Non</option></select></label></div><div class="editor-grid" style="margin-top:8px"><label>Objets<input data-f="objectCount" type="number" value="${Number(t.objectCount||0)}"></label><label>Lieux<input data-f="placeCount" type="number" value="${Number(t.placeCount||0)}"></label><label style="grid-column:span 3">Intro<input data-f="intro" value="${safe(t.intro||"")}"></label><button onclick="window.saveMission('${t.id}',this)">Enregistrer</button></div><div class="editor-grid" style="margin-top:8px"><label style="grid-column:span 2">Catégories objets (séparées par virgule)<input data-f="allowedObjectCategories" value="${safe((t.allowedObjectCategories||[]).join(','))}"></label><label style="grid-column:span 2">Catégories lieux<input data-f="allowedPlaceCategories" value="${safe((t.allowedPlaceCategories||[]).join(','))}"></label><label>Image<input data-f="imageUrl" value="${safe(t.imageUrl||'')}"></label></div></div>`).join("");}
window.saveMission=async(id,btn)=>{const row=btn.closest(".editor-row"),patch={};row.querySelectorAll("[data-f]").forEach(el=>{let v=el.value;if(["tier","sharePerPerson","accomplicesMin","accomplicesMax","objectCount","placeCount"].includes(el.dataset.f))v=Number(v);if(el.dataset.f==="active")v=v==="true";if(["allowedObjectCategories","allowedPlaceCategories"].includes(el.dataset.f))v=v.split(",").map(x=>x.trim()).filter(Boolean);patch[el.dataset.f]=v;});await call("content",{kind:"mission",id,patch});};

function renderContent(){const list=state.contentMode==="items"?state.items:state.contentMode==="places"?state.places:state.gangs;$("contentEditors").innerHTML=list.map(x=>{if(state.contentMode==="gangs")return `<div class="editor-row"><div class="content-grid"><label>Nom<input data-f="name" value="${safe(x.name)}"></label><label>Actif<select data-f="active"><option value="true" ${x.active!==false?"selected":""}>Oui</option><option value="false" ${x.active===false?"selected":""}>Non</option></select></label><label>Couleur<input data-f="color" value="${safe(x.color||"")}"></label><label>Question<input data-f="phraseQ" value="${safe(x.phraseQ||"")}"></label><label>Réponse<input data-f="phraseA" value="${safe(x.phraseA||"")}"></label><label>Geste<input data-f="gesture" value="${safe(x.gesture||"")}"></label><button onclick="window.saveContent('gang','${x.id}',this)">OK</button></div></div>`;const kind=state.contentMode==="items"?"item":"place";return `<div class="editor-row"><div class="content-grid"><label>Nom<input data-f="name" value="${safe(x.name)}"></label><label>Actif<select data-f="active"><option value="true" ${x.active!==false?"selected":""}>Oui</option><option value="false" ${x.active===false?"selected":""}>Non</option></select></label><label>Catégorie<input data-f="category" value="${safe(x.category||"")}"></label><label>QR<input data-f="qrToken" value="${safe(x.qrToken||"")}"></label><label>Image<input data-f="imageUrl" value="${safe(x.imageUrl||"")}"></label><button onclick="window.saveContent('${kind}','${x.id}',this)">OK</button></div></div>`;}).join("");}
window.saveContent=async(kind,id,btn)=>{const row=btn.closest(".editor-row"),patch={};row.querySelectorAll("[data-f]").forEach(el=>{patch[el.dataset.f]=el.dataset.f==="active"?el.value==="true":el.value;});await call("content",{kind,id,patch});};

const settingDefs=[
["newPlayersAllowed","Nouveaux joueurs autorisés","bool"],["missionsEnabled","Missions autorisées","bool"],["capturesEnabled","Captures autorisées","bool"],["infiltrationEnabled","Sabotage / infiltration","bool"],["allowHuntersAsAccomplices","Chasseurs comme complices","bool"],["captureDuringMission","Chasseur infiltré autorisé à lancer une capture","bool"],["zeroBountyCapturable","Cible à $0 capturable","bool"],["banditDuelsEnabled","Duels entre hors-la-loi","bool"],
["tier2Threshold","Niveau 2 à $","num"],["tier3Threshold","Niveau 3 à $","num"],["tier4Threshold","Grand Coup à $","num"],["hunterStartScore","Score initial chasseur","num"],["hunterWinScore","Score victoire chasseur","num"],["banditEscapeWinScore","Score fuite bandit","num"],["escapeBonus","Bonus fuite $","num"],["captureProtectionMinutes","Protection capture (min)","num"],["maxCaptureAttemptsPerTarget","Tentatives / cible","num"],["mostWantedCount","Taille Most Wanted","num"],["sabotageCooldownMinutes","Cooldown sabotage (min)","num"],["sabotageCorrectRecoveryPct","Récupération bonne accusation %","num"],["hunterSabotageRewardMultiplier","Récompense sabotage × part","num"],["banditDuelStake","Vol max duel hors-la-loi $","num"],["banditDuelWinScore","Score victoire duel hors-la-loi","num"]];
let gameplayDraft=false;
$("gameplayForm").addEventListener("input",()=>{gameplayDraft=true;});
const ruleGroups = [
  ["Actions autorisées", settingDefs.slice(0,8)], ["Niveaux et primes", settingDefs.slice(8,11)],
  ["Captures et classement", settingDefs.slice(11,18)], ["Sabotage et duels", settingDefs.slice(18)]
];
function renderGameplay() {
  if (gameplayDraft) return;
  const form = $("gameplayForm");
  const expanded = new Set([...form.querySelectorAll("details[open]")].map(d => d.dataset.group));
  form.innerHTML = ruleGroups.map(([title,fields]) => {
    const controls = fields.map(([k,label,type]) => type === "bool"
      ? `<div class="setting toggle"><label><input type="checkbox" data-g="${k}" ${state.gameplay[k]!==false?"checked":""}> ${label}</label></div>`
      : `<div class="setting"><label>${label}<input type="number" step="any" min="0" required data-g="${k}" value="${Number(state.gameplay[k]??0)}"></label></div>`).join("");
    return `<details data-group="${title}" ${expanded.has(title)?"open":""}><summary>${title}</summary><div class="rule-fields">${controls}</div></details>`;
  }).join("");
}
function readGameplayForm() {
  return Object.fromEntries([...$("gameplayForm").querySelectorAll("[data-g]")].map(el =>
    [el.dataset.g, el.type === "checkbox" ? el.checked : el.valueAsNumber]));
}
function validateGameplayForm() {
  const invalid = $("gameplayForm").querySelector(":invalid");
  if (invalid) {
    invalid.closest("details").open = true;
    invalid.reportValidity();
  }
  return !invalid;
}
$("saveGameplayBtn").addEventListener("click", async () => {
  if (!validateGameplayForm()) return;
  await call("gameplay",{patch:readGameplayForm()});
  gameplayDraft=false;
  alert("Paramètres enregistrés.");
});
let sessionDraft=false;
$("sessionForm").addEventListener("input",()=>{sessionDraft=true;});
function renderSettingsSession(){if(!state.session || sessionDraft)return;const f=$("sessionForm");f.elements.name.value=state.session.name||"";f.elements.capacity.value=state.session.capacity||100;f.elements.hunterTarget.value=state.session.hunterTarget??20;const active=state.session.activeGangIds||state.gangs.map(g=>g.id);f.querySelectorAll('input[name="gang"]').forEach(c=>c.checked=active.includes(c.value));}
function readSessionForm() {
  const f=$("sessionForm");
  return {name:f.elements.name.value, capacity:f.elements.capacity.valueAsNumber,
    hunterTarget:f.elements.hunterTarget.valueAsNumber,
    activeGangIds:[...f.querySelectorAll('input[name="gang"]:checked')].map(x=>x.value)};
}
$("sessionForm").addEventListener("submit",async e=>{
  e.preventDefault();
  await call("session",{patch:readSessionForm()});
  sessionDraft=false;
});
let cardsDownloading = false;
function renderPhaseControls() {
  const locked = ["ended","resetting"].includes(state.session?.status);
  document.querySelectorAll("[data-player-cards]").forEach(button => button.disabled = locked || cardsDownloading);
  document.querySelectorAll("[data-status],#sessionForm button,#saveGameplayBtn,#announceForm button,#missionConfigList button,#contentEditors button,#liveMissions button").forEach(button=>button.disabled=locked);
}

async function newGame(useForm = false) {
  if (!state.sessionId || !state.session) return;
  const key = "wanted.reset." + state.sessionId;
  let previous;
  try { previous = JSON.parse(sessionStorage.getItem(key)); } catch {}
  const expectedResetVersion = Number(state.session.resetVersion || 0);
  const retrying = state.session.status === "resetting";
  let operationId = retrying ? state.session.resetOperationId : null;
  if (!operationId && previous?.expectedResetVersion === expectedResetVersion) operationId = previous.operationId;
  if (!operationId && previous?.operationId && previous.operationId === state.session.resetOperationId && state.session.status==="preparation") {
    sessionStorage.removeItem(key);
    alert("Nouvelle partie prête. Le statut est maintenant Préparation.");
    return;
  }
  operationId ||= crypto.randomUUID();
  const data = {confirm:"RESET",sessionId:state.sessionId,expectedResetVersion,operationId};
  if (useForm && !retrying) {
    data.sessionSettings = readSessionForm();
    if (gameplayDraft) data.gameplaySettings = readGameplayForm();
  }
  sessionStorage.setItem(key,JSON.stringify(data));
  await call("reset",data,"Préparation d’une nouvelle partie...");
  sessionStorage.removeItem(key);
  sessionDraft=false;
  gameplayDraft=false;
  renderSettingsSession();
  renderGameplay();
  alert("Nouvelle partie prête. Le statut est maintenant Préparation.");
}
$("resetSessionBtn").addEventListener("click",async()=>{
  if (!confirm("Effacer les joueurs et la partie en cours ?")) return;
  if (prompt("Tapez exactement RESET pour confirmer")==="RESET") await newGame();
});
$("newSessionBtn").addEventListener("click",async()=>{
  if (state.session?.status !== "resetting" && (!$("sessionForm").reportValidity() || !validateGameplayForm())) return;
  if (confirm("Créer une nouvelle partie avec ces réglages ? Les joueurs, missions, duels, classements et le journal de la partie précédente seront effacés.")) await newGame(true);
});

async function downloadPlayerCards() {
  if (cardsDownloading) return;
  if (sessionDraft || gameplayDraft) return alert("Enregistrez les paramètres de la partie avant de télécharger les cartes.");
  if (!state.sessionId || !state.session) return alert("Attendez le chargement de la partie.");
  cardsDownloading = true;
  renderPhaseControls();
  try {
    const { data } = await call("printQr", {format:"player-pdf", sessionId:state.sessionId}, "Création des cartes joueurs…");
    const bytes = Uint8Array.from(atob(data.pdf), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type:"application/pdf"}));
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
document.querySelectorAll("[data-player-cards]").forEach(button => button.addEventListener("click", downloadPlayerCards));

$("printQrBtn").addEventListener("click", async () => {
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    const result = await call("printQr", {}, "Préparation des planches QR...");
    const url = URL.createObjectURL(new Blob([result.data.html], {type:"text/html;charset=utf-8"}));
    if (tab && !tab.closed) tab.location.replace(url);
    else {
      const link = document.createElement("a");
      link.href=url;
      link.download="WANTED-planches-QR.html";
      link.click();
    }
    setTimeout(()=>URL.revokeObjectURL(url),120000);
  } catch {
    tab?.close();
  }
});

document.querySelectorAll("[data-status]").forEach(b=>b.addEventListener("click",()=>call("session",{patch:{status:b.dataset.status}})));document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));document.querySelectorAll(".tab-panel").forEach(x=>x.classList.add("hidden"));$("tab-"+b.dataset.tab).classList.remove("hidden");}));document.querySelectorAll(".subtab").forEach(b=>b.addEventListener("click",()=>{state.contentMode=b.dataset.content;document.querySelectorAll(".subtab").forEach(x=>x.classList.toggle("active",x===b));renderContent();}));

$("announceForm").addEventListener("submit",async e=>{e.preventDefault();await call("announce",{title:$("announceTitle").value,text:$("announceText").value,active:true});});$("clearAnnouncementBtn").addEventListener("click",()=>call("announce",{title:"",text:"",active:false}));function renderAnnouncement(){const a=state.boards.announcement||{};$("currentAnnouncement").innerHTML=a.active?`<strong>${safe(a.title)}</strong><p>${safe(a.text)}</p>`:"Aucune annonce.";}
function renderHistory(){$("historyList").innerHTML=state.logs.filter(l=>l.sessionId ? l.sessionId===state.sessionId : (l.createdAt?.toMillis?.() || 0)>=(state.session?.lastResetAt?.toMillis?.() || 0)).map(l=>`<div class="history-item"><strong>${fmtTime(l.createdAt)}</strong> — ${safe(l.type||"ACTION")} ${l.nickname?"— "+safe(l.nickname):""} ${l.targetNickname?"→ "+safe(l.targetNickname):""}</div>`).join("")||"<p class=muted>Aucun historique.</p>";}
