const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const crypto = require("crypto");

initializeApp();
setGlobalOptions({ region: "europe-west1", maxInstances: 30, invoker: "public" });

const db = getFirestore();
const {catalogue,checkCodes,shortCode,printCatalog,cardAction,readCard} = require("./field.js");
exports.fieldAction = onCall(request=>cardAction(request,{db,requireAuth,requireOrga,editableSession}));


function normalizeNickname(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`´"\-_.\s]/g, "");
}

function requireAuth(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Authentification requise.");
  }
  return request.auth.uid;
}


const ORGA_EMAILS = new Set(["gkerckhofs@gmail.com"]);

function requireOrga(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Connexion Google requise.");
  }
  const email = String(request.auth.token?.email || "").trim().toLowerCase();
  const verified = request.auth.token?.email_verified === true;
  if (!verified || !ORGA_EMAILS.has(email)) {
    throw new HttpsError("permission-denied", "Ce compte Google n'est pas autorisé à administrer WANTED!.");
  }
  return request.auth.uid;
}

function hashPin(pin) {
  return crypto.createHash("sha256").update(String(pin || "")).digest("hex");
}

const GAMEPLAY_DEFAULTS = {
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
  banditDuelWinScore: 2
};

async function getGameplaySettings(tx) {
  const ref = db.collection("config").doc("gameplay");
  const snap = await (tx ? tx.get(ref) : ref.get());
  return { ...GAMEPLAY_DEFAULTS, ...(snap.exists ? snap.data() : {}) };
}

async function ensureSessionPlayable(sessionId, feature, tx) {
  const ref = db.collection("sessions").doc(sessionId);
  const active = db.doc("config/activeSession");
  const [sessionDoc, settings, pointer] = await Promise.all([
    tx ? tx.get(ref) : ref.get(),
    getGameplaySettings(tx),
    tx ? tx.get(active) : active.get()
  ]);
  if (pointer.data()?.sessionId !== sessionId) {
    throw new HttpsError("failed-precondition", "Cette partie n’est plus la partie active.");
  }
  if (!sessionDoc.exists) throw new HttpsError("failed-precondition", "Session introuvable.");
  if (sessionDoc.data().status !== "open") throw new HttpsError("failed-precondition", "La partie n'est pas ouverte.");
  if (feature && settings[feature] === false) throw new HttpsError("failed-precondition", "Cette mécanique est actuellement désactivée par l'organisateur.");
  return { session: sessionDoc.data(), settings };
}

async function coverPhrase(tx,active) {
  const gangs=(await tx.get(db.collection("gangs"))).docs.filter(g=>g.get("active")!==false && (!active?.length || active.includes(g.id)));
  const phrases=gangs.map(g=>String(g.get("phraseQ")||"").trim()).filter(Boolean);
  return sample(phrases) || null;
}

function sample(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function sampleMany(arr, count) {
  const copy = [...arr];
  const out = [];
  while (out.length < count && copy.length) {
    const i = Math.floor(Math.random() * copy.length);
    out.push(copy.splice(i, 1)[0]);
  }
  return out;
}

function currentTier(bounty, settings = GAMEPLAY_DEFAULTS) {
  const b = Number(bounty || 0);
  if (b < Number(settings.tier2Threshold ?? 30)) return 1;
  if (b < Number(settings.tier3Threshold ?? 70)) return 2;
  if (b < Number(settings.tier4Threshold ?? 120)) return 3;
  return 4;
}

function participantPublic(player) {
  return {
    uid: player.uid,
    nickname: player.nickname
  };
}

function checkHunt(p) {
  if ((p.huntCount || 0) >= 5) throw new HttpsError("resource-exhausted", "Vos cinq duels de capture sont utilisés. Vous pouvez encore vous infiltrer.");
  if (p.waitingForAccusation) throw new HttpsError("failed-precondition", "Attendez la fin de l’accusation.");
}

function releaseSeat(tx, missionDoc, p, reveal) {
  const m = missionDoc.data();
  if (!m || m.status !== "active" || m.sessionId !== p.sessionId ||
      m.ownerUid === p.uid || !m.participants.some(x=>x.uid===p.uid))
    throw new HttpsError("failed-precondition", "Ce coup n’est plus ouvert.");
  tx.update(missionDoc.ref, {
    participants: m.participants.filter(x=>x.uid!==p.uid),
    departure: {nickname:p.nickname, revealed:reveal},
    updatedAt:FieldValue.serverTimestamp()
  });
  tx.set(db.collection("logs").doc(), {
    type: reveal ? "MISSION_REVEAL" : "MISSION_LEAVE",
    sessionId:p.sessionId, missionId:missionDoc.id, nickname:p.nickname, createdAt:FieldValue.serverTimestamp()
  });
}

exports.infiltration = onCall(async request => {
  const uid = requireAuth(request);
  const {missionId, action} = request.data || {};
  return db.runTransaction(async tx => {
    const player = await tx.get(db.collection("players").doc(uid));
    const p = player.data();
    if (p?.role !== "hunter" || !missionId || missionId !== p.activeParticipationMissionId ||
        p.activeDuelId || p.waitingForAccusation)
      throw new HttpsError("failed-precondition","Vous ne pouvez pas agir sur ce coup.");
    await ensureSessionPlayable(p.sessionId,"missionsEnabled",tx);
    const m = await tx.get(db.collection("missions").doc(missionId));
    if (m.get("status") !== "active" || !m.get("participants")?.some(x=>x.uid===uid))
      throw new HttpsError("failed-precondition","Le coup est terminé.");
    if (!["leave","help","sabotage"].includes(action)) throw new HttpsError("invalid-argument","Choix inconnu.");
    if (action==="leave") releaseSeat(tx,m,p,false);
    // Le choix reste dans la fiche privée. Le document partagé ne contient aucun rôle.
    tx.update(player.ref, {
      sabotageMission:action==="sabotage" ? missionId : null,
      activeParticipationMissionId:action==="leave" ? null : missionId,
      updatedAt:FieldValue.serverTimestamp()
    });
    return {ok:true};
  });
});

// Le journal privé contient les identités. L’écran ne reçoit que des totaux
// et la nature du dernier résultat, validés dans la transaction du jeu.
function recordPublicEvent(tx, sessionId, event) {
  tx.set(db.doc("publicBoards/chronicle"), {
    sessionId, [event]: FieldValue.increment(1),
    lastEvent: event, updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
}

async function stageLeaderboards(tx, sessionId, status) {
  const [gameplay, snapshot] = await Promise.all([
    getGameplaySettings(tx),
    tx.get(db.collection("players").where("sessionId", "==", sessionId))
  ]);
  const top = status === "ended" ? snapshot.size : Math.max(1, Math.min(100, Number(gameplay.mostWantedCount ?? 15)));
  const players = snapshot.docs.map(d => d.data());
  const bandits = players.filter(p => p.role === "bandit" && (status==="ended" || p.bounty > 0))
    .sort((a, b) => b.bounty - a.bounty)
    .slice(0, top).map(p => ({ nickname: p.nickname, bounty: Number(p.bounty) }));
  const hunters = status === "ended" ? players.filter(p => p.role === "hunter")
    .sort((a, b) => (b.hunterEarnings || 0) - (a.hunterEarnings || 0))
    .slice(0, top).map(p => ({ nickname: p.nickname, earnings: Number(p.hunterEarnings || 0) })) : [];
  const updatedAt = FieldValue.serverTimestamp();
  const boards = db.collection("publicBoards");
  tx.set(boards.doc("mostWanted"), { sessionId, entries: bandits, updatedAt });
  tx.set(boards.doc("hunters"), { sessionId, entries: hunters, updatedAt });
}

async function refreshLeaderboardsInternal(sessionId) {
  await db.runTransaction(async tx => {
    const [active, session] = await Promise.all([
      tx.get(db.doc("config/activeSession")),
      tx.get(db.collection("sessions").doc(sessionId))
    ]);
    if (active.data()?.sessionId !== sessionId || !["open", "pause"].includes(session.data()?.status)) return;
    await stageLeaderboards(tx, sessionId, session.data().status);
  });
}

// Les arrivées touchent toutes le même compteur. Dans chaque instance, ne pas
// conserver en parallèle plusieurs verrous de lecture sur la session à modifier.
// La transaction reste l'autorité entre instances et revérifie la capacité.
let admissionTail = Promise.resolve();
async function admitInOrder(operation) {
  const previous = admissionTail;
  let release;
  admissionTail = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    return await db.runTransaction(operation);
  } finally {
    release();
  }
}

exports.claimCharacter = onCall(async (request) => {
  const uid = requireAuth(request);
  const token = await readCard(db,request.data?.token,true);
  if (!token) {
    throw new HttpsError("invalid-argument", "QR personnage manquant.");
  }

  const playerRef = db.collection("players").doc(uid);
  return admitInOrder(async tx => {
    const playerNow = await tx.get(playerRef);
    if (playerNow.exists) {
      const own=await tx.get(db.collection("characters").doc(playerNow.get("characterId")));
      if (own.get("qrToken")!==token) throw new HttpsError("already-exists","Ce téléphone est déjà lié à "+playerNow.get("nickname")+".");
      return { ok: true, alreadyClaimed: true, player: playerNow.data() };
    }

    const [charSnap, config] = await Promise.all([
      tx.get(db.collection("characters").where("qrToken", "==", token).where("active", "==", true).limit(1)),
      tx.get(db.collection("config").doc("activeSession"))
    ]);
    if (charSnap.empty) throw new HttpsError("not-found", "Carte personnage inconnue.");
    const sessionId = config.data()?.sessionId;
    if (!sessionId) throw new HttpsError("failed-precondition", "Aucune partie active.");
    const { session: s } = await ensureSessionPlayable(sessionId, "newPlayersAllowed", tx);
    const sessionRef = db.collection("sessions").doc(sessionId);
    const characterDoc = charSnap.docs[0];
    const character = characterDoc.data();
    const claimRef = db.collection("characterClaims").doc(`${sessionId}__${characterDoc.id}`);
    if (request.data?.preview) return {nickname:character.nickname};
    const claimNow = await tx.get(claimRef);
    if (claimNow.exists && claimNow.data().uid !== uid) {
      throw new HttpsError("already-exists", "Cette carte est déjà utilisée.");
    }

    const counters = s.counters || {};
    const capacity = Number(s.capacity || 100);
    const hunterTarget = Number(s.hunterTarget ?? 20);
    const joined = Number(counters.joined || 0);
    const hunters = Number(counters.hunters || 0);
    if (joined >= capacity) throw new HttpsError("resource-exhausted", "La partie est complète.");

    let role = "bandit";
    if (
      hunters < hunterTarget &&
      (joined === 0 ||
       hunters / Math.max(joined, 1) < hunterTarget / capacity)
    ) {
      role = "hunter";
    }

    let gangId = null;
    let gang = null;

    if (role === "bandit") {
      const gangCounts = counters.gangs || {};
      const gangIds = Array.isArray(s.activeGangIds) && s.activeGangIds.length ? s.activeGangIds : ["rattlesnakes", "coyotes", "scorpions", "vultures"];
      gangId = [...gangIds].sort(
        (a, b) => Number(gangCounts[a] || 0) - Number(gangCounts[b] || 0)
      )[0];

      const gangDoc = await tx.get(db.collection("gangs").doc(gangId));
      if (!gangDoc.exists) {
        throw new HttpsError("failed-precondition", "Bande introuvable.");
      }
      gang = gangDoc.data();
    }

    const player = {
      uid,
      sessionId,
      characterId: characterDoc.id,
      nickname: character.nickname,
      nicknameKey: character.nicknameKey || normalizeNickname(character.nickname),
      role,
      gangId,
      gangName: gang?.name || null,
      gangColor: gang?.color || null,
      phraseQ: role==="hunter" ? await coverPhrase(tx,s.activeGangIds) : gang?.phraseQ || null,
      phraseA: gang?.phraseA || null,
      gesture: gang?.gesture || null,
      bounty: 0,
      hunterEarnings: 0, huntCount: 0, capturesWon:0, missionsWon:0, duelsWon:0, duelsPlayed:0,
      activeMissionId: null,
      activeParticipationMissionId: null,
      activeDuelId: null,
      sabotageCooldownUntil: null,
      lastNotice: null,
      protectionUntil: null,
      joinedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(playerRef, player);
    tx.set(claimRef, {
      uid,
      sessionId,
      characterId: characterDoc.id,
      claimedAt: FieldValue.serverTimestamp()
    });

    const update = {
      "counters.joined": FieldValue.increment(1)
    };
    if (role === "hunter") {
      update["counters.hunters"] = FieldValue.increment(1);
    } else {
      update[`counters.gangs.${gangId}`] = FieldValue.increment(1);
    }
    tx.update(sessionRef, update);

    tx.set(db.collection("logs").doc(), {
      type: "PLAYER_JOIN",
      uid,
      nickname: character.nickname,
      sessionId,
      role,
      gangId,
      createdAt: FieldValue.serverTimestamp()
    });

    return { ok: true, alreadyClaimed: false, player };
  });
});

exports.requestMission = onCall(async (request) => {
  const uid = requireAuth(request);
  const playerRef = db.collection("players").doc(uid);
  return db.runTransaction(async tx => {
    const playerDoc = await tx.get(playerRef);

    if (!playerDoc.exists) {
      throw new HttpsError("not-found", "Joueur introuvable.");
    }
    const player = playerDoc.data();
    const { settings: gameplay } = await ensureSessionPlayable(player.sessionId, "missionsEnabled", tx);

    if (player.role !== "bandit") {
      throw new HttpsError("failed-precondition", "Les missions criminelles sont réservées aux hors-la-loi.");
    }
    if (player.activeMissionId) {
      return { ok: true, missionId: player.activeMissionId, alreadyActive: true };
    }
    if (player.activeParticipationMissionId) {
      throw new HttpsError("failed-precondition", "Vous participez déjà au coup de quelqu'un d'autre.");
    }
    if (player.activeDuelId) {
      throw new HttpsError("failed-precondition", "Vous êtes déjà engagé dans un duel.");
    }

    const [templateSnap, itemSnap, placeSnap] = await Promise.all([
      tx.get(db.collection("missionTemplates").where("active", "==", true)),
      tx.get(db.collection("items").where("active", "==", true)),
      tx.get(db.collection("places").where("active", "==", true))
    ]);

    if (templateSnap.empty) {
      throw new HttpsError("failed-precondition", "Aucun modèle de mission actif.");
    }

    const templates = templateSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const items = itemSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const places = placeSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    const tier = currentTier(player.bounty, gameplay);
    let tierPool;
    if (tier === 4) {
      // Une légende alterne gros braquages et grands coups.
      tierPool = templates.filter(t => Number(t.tier || 1) >= 3);
    } else {
      tierPool = templates.filter(t => Number(t.tier || 1) === tier);
    }

    const compatible = tierPool.filter(t => {
      const itemPool = items.filter(i => (t.allowedObjectCategories || []).includes(i.category));
      const placePool = places.filter(p => (t.allowedPlaceCategories || []).includes(p.category));
      return itemPool.length >= Number(t.objectCount || 0)
          && placePool.length >= Number(t.placeCount || 0);
    });

    if (!compatible.length) {
      throw new HttpsError("failed-precondition", "Aucune mission compatible n'est disponible.");
    }

    const t = sample(compatible);
    const itemPool = items.filter(i => (t.allowedObjectCategories || []).includes(i.category));
    const placePool = places.filter(p => (t.allowedPlaceCategories || []).includes(p.category));
    const selectedItems = sampleMany(itemPool, Number(t.objectCount || 0));
    const selectedPlaces = sampleMany(placePool, Number(t.placeCount || 0));
    const minA = Number(t.accomplicesMin ?? 1);
    const maxA = Number(t.accomplicesMax ?? minA);
    const requiredAccomplices = minA + Math.floor(Math.random() * (maxA - minA + 1));
    const sharePerPerson = Number(t.sharePerPerson ?? 10);
    const participantCount = requiredAccomplices + 1;
    const lootTotal = sharePerPerson * participantCount;

    const missionRef = db.collection("missions").doc();
    const mission = {
      sessionId: player.sessionId,
      ownerUid: uid,
      ownerNickname: player.nickname,
      templateId: t.id,
      type: t.type,
      tier: Number(t.tier || tier),
      title: t.title,
      intro: t.intro || "",
      imageUrl: t.imageUrl || "",
      sharePerPerson,
      lootTotal,
      requiredAccomplices,
      shared: true,
      participants: [participantPublic({ uid, nickname: player.nickname })],
      items: selectedItems.map(i => ({
        id: i.id,
        name: i.name,
          imageUrl: i.imageUrl || "",
        scanned: false
      })),
      places: selectedPlaces.map(p => ({
        id: p.id,
        name: p.name,
          imageUrl: p.imageUrl || "",
        scanned: false
      })),
      status: "active",
      sabotageDetected: false,
      accusation: null,
      result: null,
      createdAt: FieldValue.serverTimestamp(),
      completedAt: null
    };

    tx.set(missionRef, mission);
    tx.update(playerRef, {
      activeMissionId: missionRef.id,
      lastNotice: null,
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(db.collection("logs").doc(), {
      type: "MISSION_CREATE",
      sessionId: mission.sessionId,
      uid,
      missionId: missionRef.id,
      templateId: t.id,
      tier: mission.tier,
      lootTotal,
      sharePerPerson,
      requiredAccomplices,
      createdAt: FieldValue.serverTimestamp()
    });
    return { ok: true, missionId: missionRef.id, alreadyActive: false };
  });
});

exports.prepareRecruitment = onCall(async (request) => {
  try {
    const uid = requireAuth(request);
    const missionId = String(request.data?.missionId || "").trim();
    const nickname = String(request.data?.nickname || "").trim();
    const nicknameKey = normalizeNickname(nickname);

    if (!missionId || !nicknameKey) {
      throw new HttpsError("invalid-argument", "Mission ou surnom manquant.");
    }

    // La préparation ne fait qu'ouvrir le scan.
    // Tous les contrôles sensibles (identité, disponibilité, équipe complète,
    // rôle caché, doublons) sont réalisés dans confirmRecruitment.
    const playerDoc = await db.collection("players").doc(uid).get();

    if (!playerDoc.exists) {
      throw new HttpsError("not-found", "Joueur introuvable.");
    }

    const player = playerDoc.data();
    await ensureSessionPlayable(player.sessionId, "missionsEnabled");

    if (!player.activeMissionId || player.activeMissionId !== missionId) {
      throw new HttpsError("failed-precondition", "Cette mission n'est plus active.");
    }

    if (normalizeNickname(player.nickname) === nicknameKey) {
      throw new HttpsError("invalid-argument", "Vous ne pouvez pas vous recruter vous-même.");
    }

    return {
      ok: true,
      nickname,
      message: `Scannez maintenant la carte de ${nickname}.`
    };
  } catch (err) {
    console.error("prepareRecruitment failed:", err);

    if (err instanceof HttpsError) {
      throw err;
    }

    throw new HttpsError(
      "internal",
      `Erreur de recrutement : ${err?.message || "inconnue"}`
    );
  }
});

exports.confirmRecruitment = onCall(async (request) => {
  const uid = requireAuth(request);
  const missionId = String(request.data?.missionId || "").trim();
  const expectedNickname = String(request.data?.nickname || "").trim();
  const expectedKey = normalizeNickname(expectedNickname);
  const cardToken = await readCard(db, request.data?.cardToken);

  if (!missionId || !cardToken) {
    throw new HttpsError("invalid-argument", "Informations de recrutement incomplètes.");
  }

  const missionRef = db.collection("missions").doc(missionId);
  const ownerRef = db.collection("players").doc(uid);

  return db.runTransaction(async tx => {
    const [missionDoc, ownerDoc] = await Promise.all([tx.get(missionRef), tx.get(ownerRef)]);
    if (!missionDoc.exists || missionDoc.data().ownerUid !== uid) {
      throw new HttpsError("permission-denied", "Mission inaccessible.");
    }
    if (!ownerDoc.exists) {
      throw new HttpsError("not-found", "Joueur introuvable.");
    }

    const mission = missionDoc.data();
    const owner = ownerDoc.data();
    const { settings: gameplay } = await ensureSessionPlayable(mission.sessionId, "missionsEnabled", tx);
    const charSnap = await tx.get(db.collection("characters")
      .where("qrToken", "==", cardToken)
      .where("active", "==", true)
      .limit(1));

    if (charSnap.empty) {
      throw new HttpsError("not-found", "Carte personnage inconnue.");
    }

    const characterId = charSnap.docs[0].id;
    const character = charSnap.docs[0].data();

    if (expectedKey && normalizeNickname(character.nickname) !== expectedKey) {
      throw new HttpsError("failed-precondition", `Cette carte n'appartient pas à ${expectedNickname}.`);
    }

    const playerSnap = await tx.get(db.collection("players")
      .where("characterId", "==", characterId)
      .where("sessionId", "==", mission.sessionId)
      .limit(1));

    if (playerSnap.empty) {
      throw new HttpsError("failed-precondition", `${expectedNickname || 'Ce joueur'} doit d’abord activer sa carte.`);
    }

    const targetDoc = playerSnap.docs[0];
    const targetRef = targetDoc.ref;
    const recruited = targetDoc.data();

    if (owner.activeMissionId !== missionId || mission.status !== "active") {
      throw new HttpsError("failed-precondition", "Cette mission n'accepte plus de complices.");
    }
    if (recruited.sessionId !== mission.sessionId) {
      throw new HttpsError("failed-precondition", "Ce joueur n'appartient pas à cette partie.");
    }
    if (targetDoc.id === uid) {
      throw new HttpsError("invalid-argument", "Vous ne pouvez pas vous recruter vous-même.");
    }
    if (expectedKey && normalizeNickname(recruited.nickname) !== expectedKey) {
      throw new HttpsError("failed-precondition", "Le surnom ne correspond pas à la carte scannée.");
    }
    if (recruited.activeMissionId || recruited.activeParticipationMissionId) {
      throw new HttpsError("failed-precondition", "Ce joueur est déjà engagé dans un autre coup.");
    }
    if (recruited.activeDuelId) {
      throw new HttpsError("failed-precondition", "Ce joueur est actuellement engagé dans un duel.");
    }
    if (recruited.role === "hunter" && (!gameplay.infiltrationEnabled || !gameplay.allowHuntersAsAccomplices)) {
      throw new HttpsError("failed-precondition", "Les chasseurs ne peuvent pas rejoindre les coups pour le moment.");
    }
    const participants = mission.participants || [];
    if (participants.some(p => p.uid === targetDoc.id)) {
      throw new HttpsError("already-exists", "Ce joueur participe déjà au coup.");
    }
    if (participants.length >= Number(mission.requiredAccomplices || 0) + 1) {
      throw new HttpsError("failed-precondition", "Votre équipe est déjà complète.");
    }

    const nextParticipants = [
      ...participants,
      participantPublic({ uid: targetDoc.id, nickname: recruited.nickname })
    ];

    tx.update(missionRef, {
      participants: nextParticipants, departure:null,
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.update(targetRef, {
      activeParticipationMissionId: missionId, sabotageMission:null, sabotageCooldownUntil:null,
      waitingForAccusation: null,
      lastNotice: {
        type: "MISSION_JOIN",
        title: "Vous rejoignez un coup",
        text: `Vous avez rejoint le coup de ${owner.nickname}.`,
        at: Timestamp.now()
      },
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(db.collection("logs").doc(), {
      type: "MISSION_RECRUIT",
      sessionId: mission.sessionId,
      missionId,
      ownerUid: uid,
      recruitedUid: targetDoc.id,
      recruitedNickname: recruited.nickname,
      recruitedRole: recruited.role,
      createdAt: FieldValue.serverTimestamp()
    });
    return { ok: true, nickname: recruited.nickname, message: `${recruited.nickname} rejoint le coup.` };
  });
});

async function resolveScanToken(tx, token) {
  const docs = /^[A-F0-9]{6}$/i.test(token) ? await catalogue(tx)
    : (await Promise.all(["items","places"].map(name=>tx.get(db.collection(name)
      .where("active","==",true).where("qrToken","==",token).limit(2))))).flatMap(s=>s.docs);
  const matches = docs.filter(d=>d.get("qrToken")===token || shortCode(d.get("qrToken"))===token.toUpperCase());
  if (matches.length>1) throw new HttpsError("failed-precondition","Code en double. Prévenez la régie.");
  if (matches.length) {
    const d=matches[0];
    return {kind:d.ref.parent.id==="items"?"item":"place", id:d.id, data:d.data()};
  }
  return null;
}

exports.scanGameToken = onCall(async (request) => {
  const uid = requireAuth(request);
  const token = String(request.data?.token || "").trim();
  if (!token) {
    throw new HttpsError("invalid-argument", "QR manquant.");
  }

  const playerRef = db.collection("players").doc(uid);
  return db.runTransaction(async tx => {
    const playerDoc = await tx.get(playerRef);
    if (!playerDoc.exists) throw new HttpsError("not-found", "Joueur introuvable.");

    const player = playerDoc.data();
    await ensureSessionPlayable(player.sessionId, "missionsEnabled", tx);

    // BUILD 0.8.2 : le porteur OU n'importe quel complice officiellement
    // recruté peut valider les QR de la mission pour toute l'équipe.
    const missionId = player.activeMissionId || player.activeParticipationMissionId;
    if (!missionId) {
      throw new HttpsError("failed-precondition", "Vous n'êtes engagé dans aucun coup en cours.");
    }

    const resolved = await resolveScanToken(tx, token);
    if (!resolved) {
      throw new HttpsError("not-found", "Mauvaise piste : ce QR n'appartient à aucun objet ou lieu du jeu.");
    }

    const missionRef = db.collection("missions").doc(missionId);
    let result;
    const mDoc = await tx.get(missionRef);
    if (!mDoc.exists) throw new HttpsError("not-found", "Mission introuvable.");

    const m = mDoc.data();
    const participants = m.participants || [];
    const isParticipant = participants.some(p => p.uid === uid);

    if (m.status !== "active" || !isParticipant) {
      throw new HttpsError("failed-precondition", "Ce coup n'est plus accessible.");
    }

    // Les documents historiques peuvent encore contenir les valeurs des QR.
    // Les identifiants suffisent pour comparer le scan au catalogue serveur.
    const items = (m.items || []).map(({ qrToken, ...objective }) => objective);
    const places = (m.places || []).map(({ qrToken, ...objective }) => objective);
    const scannedBy = player.nickname || "un complice";

    if (resolved.kind === "item") {
      const idx = items.findIndex(x => x.id === resolved.id);
      if (idx < 0) {
        throw new HttpsError("failed-precondition", "Fausse piste : cet objet ne sert pas pour ce coup.");
      }

      if (items[idx].scanned) {
        result = {
          title: "DÉJÀ DANS LA SACOCHE",
          message: `${items[idx].name} a déjà été récupéré par l'équipe.`,
          tone: "neutral",
          kind: "item",
          name: items[idx].name,
          alreadyValidated: true
        };
      } else {
        items[idx].scanned = true;
        items[idx].scannedBy = scannedBy;
        result = {
          title: "OBJET RÉCUPÉRÉ",
          message: `${items[idx].name} est entre de bonnes mains. Le coup avance.`,
          tone: "success",
          kind: "item",
          name: items[idx].name,
          alreadyValidated: false
        };
      }
    } else {
      const idx = places.findIndex(x => x.id === resolved.id);
      if (idx < 0) {
        throw new HttpsError("failed-precondition", "Fausse piste : ce lieu ne fait pas partie de votre coup.");
      }

      if (places[idx].scanned) {
        result = {
          title: "LIEU DÉJÀ RECONNU",
          message: `${places[idx].name} a déjà été validé par l'équipe.`,
          tone: "neutral",
          kind: "place",
          name: places[idx].name,
          alreadyValidated: true
        };
      } else {
        const firstPending = places.findIndex(x => !x.scanned);
        if (firstPending !== idx) {
          throw new HttpsError(
            "failed-precondition",
            `Trop tôt, cowboy : rendez-vous d'abord à ${places[firstPending]?.name || "l'étape précédente"}.`
          );
        }
        places[idx].scanned = true;
        places[idx].scannedBy = scannedBy;
        result = {
          title: "REPÉRAGE TERMINÉ",
          message: `${places[idx].name} est validé. La piste continue.`,
          tone: "success",
          kind: "place",
          name: places[idx].name,
          alreadyValidated: false
        };
      }
    }

    tx.update(missionRef, {
      items,
      places,
      lastScan: {
        uid,
        nickname: scannedBy,
        kind: resolved.kind,
        name: result?.name || "",
        at: Timestamp.now()
      },
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(db.collection("logs").doc(), {
      type: "MISSION_SCAN",
      sessionId: m.sessionId,
      uid,
      nickname: scannedBy,
      missionId: missionRef.id,
      missionOwnerUid: m.ownerUid,
      kind: resolved.kind,
      itemOrPlaceName: result?.name || "",
      alreadyValidated: Boolean(result?.alreadyValidated),
      createdAt: FieldValue.serverTimestamp()
    });
    return { ok: true, ...result };
  });
});

exports.resolveMission = onCall(async (request) => {
  const uid = requireAuth(request);
  const playerRef = db.collection("players").doc(uid);
  let outcome;
  let sessionId;
  await db.runTransaction(async tx => {
    const playerDoc = await tx.get(playerRef);

    if (!playerDoc.exists || !playerDoc.data().activeMissionId) {
      throw new HttpsError("failed-precondition", "Aucune mission active.");
    }
    await ensureSessionPlayable(playerDoc.data().sessionId, "missionsEnabled", tx);

    const missionRef = db.collection("missions").doc(playerDoc.data().activeMissionId);
    const missionDoc = await tx.get(missionRef);

    if (!missionDoc.exists || missionDoc.data().ownerUid !== uid) {
      throw new HttpsError("permission-denied", "Mission inaccessible.");
    }

    const mission = missionDoc.data();
    const participants = mission.participants || [];
    const expectedCount = Number(mission.requiredAccomplices || 0) + 1;

    if (mission.status !== "active") {
      throw new HttpsError("failed-precondition", "Cette mission a déjà été résolue.");
    }
    if (participants.length !== expectedCount) {
      throw new HttpsError("failed-precondition", "Votre équipe n'est pas encore complète.");
    }
    if (!(mission.items || []).every(x => x.scanned)) {
      throw new HttpsError("failed-precondition", "Il vous manque encore un objet.");
    }
    if (!(mission.places || []).every(x => x.scanned)) {
      throw new HttpsError("failed-precondition", "Il vous reste encore un lieu à valider.");
    }

    const refs = participants.map(p => db.collection("players").doc(p.uid));

    sessionId = mission.sessionId;
    const pDocs = [];
    for (const ref of refs) {
      pDocs.push(await tx.get(ref));
    }
    if (pDocs.some(d => !d.exists)) {
      throw new HttpsError("not-found", "Un participant est introuvable.");
    }

    const players = pDocs.map(d => ({ uid: d.id, ref: d.ref, ...d.data() }));
    const hunters = players.filter(p => p.role === "hunter" && p.sabotageMission === missionRef.id);
    const helpers = players.filter(p => p.role==="hunter" && p.sabotageMission!==missionRef.id);
    const bandits = players.filter(p => p.role === "bandit");
    const share = Number(mission.sharePerPerson || 0);

    if (hunters.length > 0) {
      // L’identité des saboteurs reste privée pendant l’accusation.
      for (const p of players) {
        if (p.uid !== uid) tx.update(p.ref, { waitingForAccusation: missionRef.id });
      }
      tx.update(missionRef, {
        status: "sabotaged_pending_accusation",
        sabotageDetected: true, voluntarySabotage:true,
        sabotagedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      tx.set(db.collection("logs").doc(), {
        type: "MISSION_SABOTAGED",
        sessionId: mission.sessionId,
        missionId: missionRef.id,
        ownerUid: uid,
        hunterCount: hunters.length,
        createdAt: FieldValue.serverTimestamp()
      });

      outcome = {
        status: "sabotaged",
        message: "Le coup a été saboté. Au moins un chasseur de primes se trouve parmi vos complices."
      };
      return;
    }

    for (const h of helpers) tx.update(h.ref,{
      hunterEarnings:FieldValue.increment(share), missionsWon:FieldValue.increment(1),
      activeParticipationMissionId:null, sabotageMission:null, waitingForAccusation:null,
      lastNotice:{type:"MISSION_SUCCESS",resultAmount:share,title:"Coup réussi",text:"Votre part rejoint vos gains de chasseur.",at:Timestamp.now()},
      updatedAt:FieldValue.serverTimestamp()
    });
    const gangIncrements = {};
    for (const p of bandits) {
      tx.update(p.ref, {
        bounty: Number(p.bounty || 0) + share, missionsWon:FieldValue.increment(1),
        activeMissionId: p.uid === uid ? null : p.activeMissionId || null,
        activeParticipationMissionId: p.uid === uid ? p.activeParticipationMissionId || null : null,
        lastNotice: {
          type: "MISSION_SUCCESS",
          resultAmount: share,
          title: "Coup réussi",
          text: `Votre part du butin : $${share}. Votre prime augmente d'autant.`,
          at: Timestamp.now()
        },
        updatedAt: FieldValue.serverTimestamp()
      });
      gangIncrements[p.gangId] = Number(gangIncrements[p.gangId] || 0) + share;
    }

    const gangPatch = {
      updatedAt: FieldValue.serverTimestamp()
    };
    for (const [gangId, amount] of Object.entries(gangIncrements)) {
      gangPatch[`scores.${gangId}`] = FieldValue.increment(amount);
    }
    tx.update(db.collection("publicBoards").doc("gangs"), gangPatch);

    tx.update(missionRef, {
      status: "completed",
      result: {
        type: "success",
        shareEach: share,
        participantCount: players.length
      },
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });

    recordPublicEvent(tx, mission.sessionId, "missions");
    tx.set(db.collection("logs").doc(), {
      type: "MISSION_COMPLETE",
      sessionId: mission.sessionId,
      missionId: missionRef.id,
      ownerUid: uid,
      shareEach: share,
      participants: players.map(p => p.nickname),
      createdAt: FieldValue.serverTimestamp()
    });

    outcome = {
      status: "success",
      shareEach: share,
      message: `Coup réussi ! Chaque participant gagne $${share}.`
    };
  });

  if (outcome?.status === "success") {
    await refreshLeaderboardsInternal(sessionId);
  }

  return { ok: true, ...outcome };
});

exports.accuseSaboteur = onCall(async (request) => {
  const uid = requireAuth(request);
  const missionId = String(request.data?.missionId || "").trim();
  const accusedNickname = String(request.data?.nickname || "").trim();
  const accusedKey = normalizeNickname(accusedNickname);

  if (!missionId || !accusedKey) {
    throw new HttpsError("invalid-argument", "Accusation incomplète.");
  }

  const missionRef = db.collection("missions").doc(missionId);
  let outcome;
  let sessionId;
  await db.runTransaction(async tx => {
    const firstMission = await tx.get(missionRef);

    if (!firstMission.exists || firstMission.data().ownerUid !== uid) {
      throw new HttpsError("permission-denied", "Mission inaccessible.");
    }

    const mission = firstMission.data();
    const { settings: gameplay } = await ensureSessionPlayable(mission.sessionId, "missionsEnabled", tx);
    if (mission.status !== "sabotaged_pending_accusation") {
      throw new HttpsError("failed-precondition", "Aucune accusation n'est attendue.");
    }

    const accusedParticipant = (mission.participants || []).find(
      p => p.uid !== uid && normalizeNickname(p.nickname) === accusedKey
    );

    if (!accusedParticipant) {
      throw new HttpsError("invalid-argument", "Choisissez un des complices du coup.");
    }

    const refs = (mission.participants || []).map(
      p => db.collection("players").doc(p.uid)
    );

    sessionId = mission.sessionId;
    const pDocs = [];
    for (const ref of refs) {
      pDocs.push(await tx.get(ref));
    }
    if (pDocs.some(d => !d.exists)) throw new HttpsError("failed-precondition", "Un participant a quitté la partie.");
    const players = pDocs.map(d => ({ uid: d.id, ref: d.ref, ...d.data() }));
    const hunters = players.filter(p => p.role === "hunter" && p.sabotageMission === missionRef.id);
    const helpers = players.filter(p => p.role==="hunter" && p.sabotageMission!==missionRef.id);
    const bandits = players.filter(p => p.role === "bandit");
    const accused = players.find(p => p.uid === accusedParticipant.uid);
    // Ancien coup déjà saboté avant la mise à jour.
    if (!mission.voluntarySabotage) hunters.push(...helpers.splice(0));
    const correct = hunters.some(p=>p.uid===accused?.uid);
    const share = Number(mission.sharePerPerson || 0);
    const recoveryEach = share * (Math.max(0, Math.min(100, Number(gameplay.sabotageCorrectRecoveryPct || 0))) / 100);
    const hunterReward = share * Math.max(0, Number(gameplay.hunterSabotageRewardMultiplier || 0));
    for (const h of helpers) {
      const amount=correct?recoveryEach:0;
      tx.update(h.ref, {
        hunterEarnings:FieldValue.increment(amount), activeParticipationMissionId:null, waitingForAccusation:null, sabotageMission:null,
        lastNotice:{type:correct?"SABOTEUR_CAUGHT":"SABOTAGE_LOSS",resultAmount:amount,
          title:correct?"Traître démasqué":"Échec du coup",text:"Votre part après sabotage : "+amount+" $",at:Timestamp.now()},
        updatedAt:FieldValue.serverTimestamp()
      });
    }
    const gangIncrements = {};

    if (correct) {
      for (const p of bandits) {
        tx.update(p.ref, {
          bounty: Number(p.bounty || 0) + recoveryEach,
          activeMissionId: p.uid === uid ? null : p.activeMissionId || null,
          activeParticipationMissionId: p.uid === uid ? p.activeParticipationMissionId || null : null,
          waitingForAccusation: null,
          lastNotice: {
            type: "SABOTEUR_CAUGHT",
            resultAmount: recoveryEach,
            title: "Traître démasqué",
            text: `Vous récupérez $${recoveryEach} sur votre part.`,
            at: Timestamp.now()
          },
          updatedAt: FieldValue.serverTimestamp()
        });
        gangIncrements[p.gangId] = Number(gangIncrements[p.gangId] || 0) + recoveryEach;
      }

      for (const h of hunters) {
        tx.update(h.ref, {
          activeParticipationMissionId: null,
          sabotageCooldownUntil: null, sabotageMission:null,
          waitingForAccusation: null,
          lastNotice: {
            type: "HUNTER_EXPOSED",
            resultAmount: 0,
            title: "Vous avez été démasqué",
            text: "Les bandits ont correctement identifié un chasseur infiltré. Aucun gain de sabotage.",
            at: Timestamp.now()
          },
          updatedAt: FieldValue.serverTimestamp()
        });
      }
    } else {
      for (const p of bandits) {
        tx.update(p.ref, {
          activeMissionId: p.uid === uid ? null : p.activeMissionId || null,
          activeParticipationMissionId: p.uid === uid ? p.activeParticipationMissionId || null : null,
          waitingForAccusation: null,
          lastNotice: {
            type: "SABOTAGE_LOSS",
            resultAmount: 0,
            title: "Mauvaise accusation",
            text: "Le vrai chasseur vous échappe. Vous ne gagnez rien.",
            at: Timestamp.now()
          },
          updatedAt: FieldValue.serverTimestamp()
        });
      }

      for (const h of hunters) {
        tx.update(h.ref, {
          hunterEarnings: Number(h.hunterEarnings || 0) + hunterReward,
          activeParticipationMissionId: null,
          sabotageCooldownUntil: null, sabotageMission:null,
          waitingForAccusation: null,
          lastNotice: {
            type: "SABOTAGE_WIN",
            resultAmount: hunterReward,
            title: "Sabotage réussi",
            text: `Votre couverture tient. Vous gagnez $${hunterReward}.`,
            at: Timestamp.now()
          },
          updatedAt: FieldValue.serverTimestamp()
        });
      }
    }

    if (Object.keys(gangIncrements).length) {
      const gangPatch = {
        updatedAt: FieldValue.serverTimestamp()
      };
      for (const [gangId, amount] of Object.entries(gangIncrements)) {
        gangPatch[`scores.${gangId}`] = FieldValue.increment(amount);
      }
      tx.update(db.collection("publicBoards").doc("gangs"), gangPatch);
    }

    tx.update(missionRef, {
      status: correct ? "sabotage_caught" : "sabotage_success",
      accusation: {
        nickname: accusedParticipant.nickname,
        correct
      },
      result: {
        type: correct ? "sabotage_caught" : "sabotage_success",
        accusedNickname: accusedParticipant.nickname,
        banditRecoveryEach: correct ? recoveryEach : 0,
        hunterRewardEach: correct ? 0 : hunterReward
      },
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });

    recordPublicEvent(tx, mission.sessionId, "sabotages");
    tx.set(db.collection("logs").doc(), {
      type: "SABOTAGE_ACCUSATION",
      sessionId: mission.sessionId,
      missionId,
      ownerUid: uid,
      accusedUid: accusedParticipant.uid,
      accusedNickname: accusedParticipant.nickname,
      correct,
      hunterCount: hunters.length,
      createdAt: FieldValue.serverTimestamp()
    });

    outcome = {
      correct,
      accusedNickname: accusedParticipant.nickname,
      banditRecoveryEach: correct ? recoveryEach : 0,
      hunterRewardEach: correct ? 0 : hunterReward,
      message: correct
        ? `Bien vu ! ${accusedParticipant.nickname} était bien un chasseur. Les bandits récupèrent $${recoveryEach} chacun.`
        : `${accusedParticipant.nickname} n'était pas le bon suspect. Le vrai chasseur reste couvert et les bandits ne gagnent rien.`
    };
  });

  await refreshLeaderboardsInternal(sessionId);
  return { ok: true, ...outcome };
});

exports.abandonMission = onCall(async (request) => {
  const uid = requireAuth(request);
  const playerRef = db.collection("players").doc(uid);
  await db.runTransaction(async tx => {
    const playerDoc = await tx.get(playerRef);

    if (!playerDoc.exists || !playerDoc.data().activeMissionId) {
      throw new HttpsError("failed-precondition", "Aucune mission active.");
    }

    const missionRef = db.collection("missions").doc(playerDoc.data().activeMissionId);
    const missionDoc = await tx.get(missionRef);

    if (!missionDoc.exists || missionDoc.data().ownerUid !== uid) {
      throw new HttpsError("permission-denied", "Mission inaccessible.");
    }

    const mission = missionDoc.data();
    await ensureSessionPlayable(mission.sessionId, "missionsEnabled", tx);
    if (mission.status === "sabotaged_pending_accusation") {
      throw new HttpsError("failed-precondition", "Accusez un complice pour terminer ce coup saboté.");
    }
    if (mission.status !== "active") {
      throw new HttpsError("failed-precondition", "Cette mission est déjà terminée.");
    }

    const participantRefs = (mission.participants || [])
      .filter(p => p.uid !== uid)
      .map(p => db.collection("players").doc(p.uid));

    // Firestore exige toutes les lectures avant les écritures.
    const participantDocs = [];
    for (const ref of participantRefs) {
      participantDocs.push(await tx.get(ref));
    }

    participantDocs.forEach((p, index) => {
      if (p.exists && p.data().activeParticipationMissionId === missionRef.id) {
        tx.update(participantRefs[index], {
          activeParticipationMissionId: null,
          lastNotice: {
            type: "MISSION_CANCELLED",
            title: "Coup annulé",
            text: `Le coup de ${mission.ownerNickname} a été abandonné.`,
            at: Timestamp.now()
          },
          updatedAt: FieldValue.serverTimestamp()
        });
      }
    });

    tx.update(playerRef, {
      activeMissionId: null,
      lastNotice: {
        type: "MISSION_CANCELLED",
        title: "Mission abandonnée",
        text: "Vous pouvez maintenant demander un nouveau coup.",
        at: Timestamp.now()
      },
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.update(missionRef, {
      status: "cancelled",
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  });

  return { ok: true };
});


function duelWinner(hunterMove, banditMove) {
  if (hunterMove === banditMove) return "tie";
  const hunterWins =
    (hunterMove === "shoot" && banditMove === "feint") ||
    (hunterMove === "feint" && banditMove === "dodge") ||
    (hunterMove === "dodge" && banditMove === "shoot");
  return hunterWins ? "hunter" : "bandit";
}

function moveLabel(move) {
  if (move === "shoot") return "TIR";
  if (move === "feint") return "FEINTE";
  if (move === "dodge") return "ESQUIVE";
  return "—";
}

exports.prepareCapture = onCall(async (request) => {
  try {
    const uid = requireAuth(request);
    const nickname = String(request.data?.nickname || "").trim();
    const nicknameKey = normalizeNickname(nickname);

    if (!nicknameKey) {
      throw new HttpsError("invalid-argument", "Surnom de la cible manquant.");
    }

    const hunterDoc = await db.collection("players").doc(uid).get();
    if (!hunterDoc.exists) {
      throw new HttpsError("not-found", "Chasseur introuvable.");
    }

    const hunter = hunterDoc.data();
    const { settings: gameplay } = await ensureSessionPlayable(hunter.sessionId, "capturesEnabled");
    if (hunter.role !== "hunter") {
      throw new HttpsError("permission-denied", "Action réservée aux chasseurs de primes.");
    }
    if (hunter.activeDuelId) {
      throw new HttpsError("failed-precondition", "Vous avez déjà un duel en cours.");
    }
    checkHunt(hunter);
    if (hunter.nicknameKey === nicknameKey) {
      throw new HttpsError("invalid-argument", "Vous ne pouvez pas vous prendre vous-même pour cible.");
    }

    return {
      ok: true,
      nickname,
      message: `Vous cherchez ${nickname}. Scannez maintenant sa carte personnage.`
    };
  } catch (err) {
    console.error("prepareCapture failed:", err);
    if (err instanceof HttpsError) throw err;
    throw new HttpsError("internal", `Erreur de chasse : ${err?.message || "inconnue"}`);
  }
});

async function findActiveCardHolder(characterId) {
  const active = await db.doc("config/activeSession").get();
  const sessionId = active.get("sessionId");
  if (!sessionId) throw new HttpsError("failed-precondition", "Aucune partie active.");
  const players = await db.collection("players")
    .where("sessionId", "==", sessionId)
    .where("characterId", "==", characterId)
    .limit(1).get();
  return players.docs[0];
}

exports.confirmCapture = onCall(async (request) => {
  const hunterUid = requireAuth(request);
  const expectedNickname = String(request.data?.nickname || "").trim();
  const expectedKey = normalizeNickname(expectedNickname);
  const cardToken = await readCard(db, request.data?.cardToken);

  if (!expectedKey || !cardToken) {
    throw new HttpsError("invalid-argument", "Cible ou carte manquante.");
  }

  const charSnap = await db.collection("characters")
    .where("qrToken", "==", cardToken)
    .where("active", "==", true)
    .limit(1)
    .get();

  if (charSnap.empty) {
    throw new HttpsError("not-found", "Carte personnage inconnue.");
  }

  const characterId = charSnap.docs[0].id;
  const character = charSnap.docs[0].data();

  // Mauvais scan : ne jamais révéler le vrai surnom.
  if (normalizeNickname(character.nickname) !== expectedKey) {
    throw new HttpsError("failed-precondition", `Vous n'avez pas trouvé le bon bandit. Ce n'est pas ${expectedNickname}. Continuez votre recherche.`);
  }

  const targetDoc = await findActiveCardHolder(characterId);
  if (!targetDoc) {
    throw new HttpsError(
      "failed-precondition",
      `${expectedNickname || 'Ce joueur'} doit d’abord activer sa carte.`
    );
  }

  const targetUid = targetDoc.id;
  const hunterRef = db.collection("players").doc(hunterUid);
  const targetRef = targetDoc.ref;
  const duelRef = db.collection("duels").doc();

  let duelPublic = null;

  await db.runTransaction(async tx => {
    const [hunterNow, targetNow] = await Promise.all([tx.get(hunterRef), tx.get(targetRef)]);

    if (!hunterNow.exists || !targetNow.exists) {
      throw new HttpsError("not-found", "Joueur introuvable.");
    }

    const hunter = hunterNow.data();
    const target = targetNow.data();

    if (hunter.role !== "hunter") {
      throw new HttpsError("permission-denied", "Action réservée aux chasseurs de primes.");
    }
    if (target.characterId !== characterId) throw new HttpsError("failed-precondition", "Cette carte a changé de joueur. Scannez-la de nouveau.");
    if (hunter.sessionId !== target.sessionId) {
      throw new HttpsError("failed-precondition", "Cette cible n'appartient pas à votre partie.");
    }
    const attemptRef = db.collection("captureAttempts").doc(`${hunter.sessionId}__${hunterUid}__${targetUid}`);
    const [{ settings: gameplay }, attemptNow] = await Promise.all([
      ensureSessionPlayable(hunter.sessionId, "capturesEnabled", tx),
      tx.get(attemptRef)
    ]);
    if (hunter.activeDuelId) {
      throw new HttpsError("failed-precondition", "Vous avez déjà un duel en cours.");
    }
    checkHunt(hunter);
    if (target.activeDuelId) {
      throw new HttpsError("failed-precondition", "Cette cible est déjà confrontée à un autre chasseur.");
    }
    if (target.role !== "bandit") throw new HttpsError("failed-precondition", "Cette cible n'est pas un hors-la-loi recherché.");
    if (!gameplay.zeroBountyCapturable && Number(target.bounty || 0) <= 0) {
      throw new HttpsError("failed-precondition", "Cette cible n'est pas actuellement recherchée.");
    }

    const nowMs = Date.now();
    const protection = target.protectionUntil;
    if (
      protection &&
      typeof protection.toMillis === "function" &&
      protection.toMillis() > nowMs
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Cette cible bénéficie encore d'une protection. Votre tentative n'est pas consommée."
      );
    }

    const attemptsUsed = attemptNow.exists ? Number(attemptNow.data().attemptsUsed || 1) : 0;
    const maxAttempts = Math.max(1, Number(gameplay.maxCaptureAttemptsPerTarget || 1));
    if (attemptsUsed >= maxAttempts) {
      throw new HttpsError("already-exists", `Vous avez déjà utilisé vos ${maxAttempts} tentative(s) contre cette cible pendant cette soirée.`);
    }

    if (hunter.activeParticipationMissionId) {
      const m = await tx.get(db.collection("missions").doc(hunter.activeParticipationMissionId));
      releaseSeat(tx,m,hunter,true);
    }
    duelPublic = {
      sessionId: hunter.sessionId,
      hunterUid,
      banditUid: targetUid,
      hunterNickname: hunter.nickname,
      banditNickname: target.nickname,
      targetBounty: Number(target.bounty || 0),
      status: "waiting",
      readyUids: [],
      readyCount: 0,
      round: 1,
      hunterScore: Number(gameplay.hunterStartScore ?? 1),
      banditScore: 0,
      hunterWinScore: Math.max(1, Number(gameplay.hunterWinScore || 2)),
      banditEscapeWinScore: Math.max(1, Number(gameplay.banditEscapeWinScore || 2)),
      escapeBonus: Math.max(0, Number(gameplay.escapeBonus || 0)),
      captureProtectionMinutes: Math.max(0, Number(gameplay.captureProtectionMinutes || 0)),
      submittedCount: 0,
      lastRound: null,
      result: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    // La tentative est consommée dès que le duel commence.
    tx.set(attemptRef, {
      sessionId: hunter.sessionId, hunterUid, targetUid, targetNickname: target.nickname,
      attemptsUsed: attemptsUsed + 1,
      lastDuelId: duelRef.id, status: "duel_started",
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: attemptNow.exists ? attemptNow.data().createdAt : FieldValue.serverTimestamp()
    }, { merge: true });

    tx.set(duelRef, duelPublic);

    tx.update(hunterRef, {
      huntCount:FieldValue.increment(1), activeParticipationMissionId:null, sabotageMission:null,
      activeDuelId: duelRef.id,
      lastNotice: {
        type: "CAPTURE_DUEL",
        title: "CIBLE IDENTIFIÉE !",
        text: `Bravo, vous avez retrouvé ${target.nickname}. Sa prime de $${Number(target.bounty || 0)} est en jeu. Préparez-vous à dégainer.`,
        at: Timestamp.now()
      },
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.update(targetRef, {
      activeDuelId: duelRef.id,
      lastNotice: {
        type: "CAPTURE_DUEL",
        title: "VOUS ÊTES TRAQUÉ !",
        text: `${hunter.nickname} vous a retrouvé. Votre prime de $${Number(target.bounty || 0)} est en jeu. Préparez-vous à dégainer.`,
        at: Timestamp.now()
      },
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(db.collection("logs").doc(), {
      type: "CAPTURE_DUEL_START",
      sessionId: hunter.sessionId,
      duelId: duelRef.id,
      hunterUid,
      targetUid,
      targetNickname: target.nickname,
      targetBounty: Number(target.bounty || 0),
      createdAt: FieldValue.serverTimestamp()
    });
  });

  return {
    ok: true,
    duelId: duelRef.id,
    targetNickname: expectedNickname,
    targetBounty: Number(duelPublic?.targetBounty || 0),
    message: `Bravo, vous avez retrouvé ${expectedNickname}. Préparez-vous au duel.`
  };
});


exports.startBanditDuel = onCall(async (request) => {
  const challengerUid = requireAuth(request);
  const cardToken = await readCard(db, request.data?.cardToken);
  if (!cardToken) throw new HttpsError("invalid-argument", "Carte adverse manquante.");

  const charSnap = await db.collection("characters")
    .where("qrToken", "==", cardToken)
    .where("active", "==", true)
    .limit(1).get();
  if (charSnap.empty) throw new HttpsError("not-found", "Carte personnage inconnue.");
  const characterId = charSnap.docs[0].id;

  const targetDoc = await findActiveCardHolder(characterId);
  if (!targetDoc) throw new HttpsError("failed-precondition", "Cette carte n'est pas encore activée.");
  const targetUid = targetDoc.id;
  if (targetUid === challengerUid) throw new HttpsError("invalid-argument", "Vous ne pouvez pas vous provoquer vous-même.");

  const challengerRef = db.collection("players").doc(challengerUid);
  const targetRef = targetDoc.ref;
  const duelRef = db.collection("duels").doc();
  let targetNickname = "";

  await db.runTransaction(async tx => {
    const [cNow, tNow] = await Promise.all([tx.get(challengerRef), tx.get(targetRef)]);
    if (!cNow.exists || !tNow.exists) throw new HttpsError("not-found", "Duelliste introuvable.");
    const c=cNow.data(), t=tNow.data();
    targetNickname=t.nickname;
    if (c.role !== "bandit") throw new HttpsError("permission-denied", "Seuls les hors-la-loi peuvent provoquer ce duel.");
    const { settings: gameplay } = await ensureSessionPlayable(c.sessionId, "banditDuelsEnabled", tx);
    if (t.characterId !== characterId) throw new HttpsError("failed-precondition", "Cette carte a changé de joueur. Scannez-la de nouveau.");
    if (c.sessionId !== t.sessionId) throw new HttpsError("failed-precondition", "Ce joueur n'appartient pas à votre partie.");
    if (!["bandit","hunter"].includes(t.role)) throw new HttpsError("failed-precondition", "Ce joueur ne peut pas participer à ce duel.");
    if (c.activeDuelId || t.activeDuelId) throw new HttpsError("failed-precondition", "Un des deux joueurs est déjà engagé dans un duel.");
    const stake=Math.max(0,Number(gameplay.banditDuelStake ?? 10));
    const winScore=Math.max(1,Number(gameplay.banditDuelWinScore||2));
    const duel={
      type:"bandit",
      sessionId:c.sessionId,
      player1Uid:challengerUid,
      player2Uid:targetUid,
      player1Nickname:c.nickname,
      player2Nickname:t.nickname,
      status:"waiting", readyUids:[], readyCount:0, round:1, player1Score:0, player2Score:0,
      winScore, stake, submittedCount:0, lastRound:null, result:null,
      createdAt:FieldValue.serverTimestamp(),
      updatedAt:FieldValue.serverTimestamp()
    };
    tx.set(duelRef,duel);
    tx.update(challengerRef,{activeDuelId:duelRef.id,lastNotice:{type:"SALOON_DUEL",title:"DUEL ENGAGÉ !",text:`Vous provoquez ${t.nickname}. Mettez-vous face à face et préparez-vous à dégainer. Son rôle reste secret.`,at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
    tx.update(targetRef,{activeDuelId:duelRef.id,lastNotice:{type:"SALOON_DUEL",title:"ON VOUS PROVOQUE !",text:`${c.nickname} vous défie. Mettez-vous face à face et préparez-vous à dégainer. Votre rôle reste secret.`,at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
    tx.set(db.collection("logs").doc(),{type:"SALOON_DUEL_START",sessionId:c.sessionId,duelId:duelRef.id,player1Uid:challengerUid,player2Uid:targetUid,player1Nickname:c.nickname,player2Nickname:t.nickname,createdAt:FieldValue.serverTimestamp()});
  });
  return {ok:true,duelId:duelRef.id,message:`Duel engagé avec ${targetNickname}. Préparez-vous à dégainer.`};
});

exports.readyDuel = onCall(async (request) => {
  const uid = requireAuth(request);
  const duelId = String(request.data?.duelId || "").trim();
  if (!duelId) throw new HttpsError("invalid-argument", "Duel manquant.");

  const duelRef = db.collection("duels").doc(duelId);
  let response = null;

  await db.runTransaction(async tx => {
    const duelDoc = await tx.get(duelRef);
    if (!duelDoc.exists) throw new HttpsError("not-found", "Duel introuvable.");
    const duel = duelDoc.data();
    if (duel.status === "resolved") throw new HttpsError("failed-precondition", "Ce duel est déjà terminé.");

    const isBanditDuel = duel.type === "bandit";
    const participants = isBanditDuel
      ? [duel.player1Uid, duel.player2Uid]
      : [duel.hunterUid, duel.banditUid];
    if (!participants.includes(uid)) throw new HttpsError("permission-denied", "Vous ne participez pas à ce duel.");

    await ensureSessionPlayable(duel.sessionId, isBanditDuel ? "banditDuelsEnabled" : "capturesEnabled", tx);
    const existingReady = Array.isArray(duel.readyUids) ? duel.readyUids : [];
    const legacyActiveNeedsReady = duel.status === "active" && existingReady.length < 2 && Number(duel.submittedCount || 0) === 0;

    if (duel.status === "active" && !legacyActiveNeedsReady) {
      response = { ok:true, active:true, readyCount:2, message:"Les deux duellistes sont prêts. Dégainage imminent !" };
      return;
    }
    if (duel.status !== "waiting" && !legacyActiveNeedsReady) throw new HttpsError("failed-precondition", "Ce duel ne peut pas être préparé.");

    const readyUids = [...new Set([...existingReady, uid])];
    const bothReady = participants.every(id => readyUids.includes(id));
    const patch = {
      readyUids,
      readyCount: readyUids.length,
      updatedAt: FieldValue.serverTimestamp()
    };
    if (bothReady) {
      patch.status = "active";
      patch.startedAt = FieldValue.serverTimestamp();
    } else if (legacyActiveNeedsReady) {
      patch.status = "waiting";
    }
    tx.update(duelRef, patch);
    response = {
      ok:true,
      active:bothReady,
      readyCount:readyUids.length,
      message:bothReady ? "Les deux duellistes sont prêts. Dégainage imminent !" : "Vous êtes prêt. Attendez votre adversaire."
    };
  });

  return response;
});

exports.chooseDuelMove = onCall(async (request) => {
  const uid = requireAuth(request);
  const duelId = String(request.data?.duelId || "").trim();
  const move = String(request.data?.move || "").trim().toLowerCase();
  if (!duelId || !["shoot","feint","dodge"].includes(move)) throw new HttpsError("invalid-argument","Choix de duel invalide.");

  const requestedRound = request.data?.round;
  if (requestedRound !== undefined && (!Number.isSafeInteger(requestedRound) || requestedRound < 1)) {
    throw new HttpsError("invalid-argument", "Numéro de manche invalide.");
  }
  const duelRef=db.collection("duels").doc(duelId);
  const ownChoiceRef=db.collection("duelChoices").doc(`${duelId}__${uid}`);
  let response=null, refreshSessionId=null;

  await db.runTransaction(async tx=>{
    refreshSessionId = null;
    const duelDoc=await tx.get(duelRef);
    if(!duelDoc.exists) throw new HttpsError("not-found","Duel introuvable.");
    const duel=duelDoc.data();

    const isBanditDuel=duel.type==="bandit";
    const participants=isBanditDuel?[duel.player1Uid,duel.player2Uid]:[duel.hunterUid,duel.banditUid];
    if(!participants.includes(uid)) throw new HttpsError("permission-denied","Vous ne participez pas à ce duel.");
    const currentRound = Number(duel.round ?? 1);
    // An old browser does not send its displayed round. Only the opening round
    // can then be identified without risking a delayed move in a later round.
    if (requestedRound === undefined && currentRound !== 1) {
      throw new HttpsError("failed-precondition", "Actualisez la page pour jouer cette manche.");
    }
    const round = requestedRound ?? 1;
    if (round < currentRound || (duel.status === "resolved" && round === currentRound)) {
      response = { ok: true, stale: true, resolved: duel.status === "resolved", message: "Cette manche est déjà terminée." };
      return;
    }
    if (round !== currentRound) throw new HttpsError("failed-precondition", "Cette manche n’a pas encore commencé.");
    if (duel.status === "waiting") throw new HttpsError("failed-precondition","Attendez que les deux duellistes soient prêts.");
    if (duel.status !== "active") throw new HttpsError("failed-precondition","Ce duel est terminé.");
    await ensureSessionPlayable(duel.sessionId, isBanditDuel ? "banditDuelsEnabled" : "capturesEnabled", tx);
    const opponentUid=uid===participants[0]?participants[1]:participants[0];
    const opponentChoiceRef=db.collection("duelChoices").doc(`${duelId}__${opponentUid}`);
    const p1Ref=db.collection("players").doc(participants[0]);
    const p2Ref=db.collection("players").doc(participants[1]);
    const attemptRef=!isBanditDuel?db.collection("captureAttempts").doc(`${duel.sessionId}__${duel.hunterUid}__${duel.banditUid}`):null;
    const [ownChoice,opponentChoice,p1Doc,p2Doc]=await Promise.all([tx.get(ownChoiceRef),tx.get(opponentChoiceRef),tx.get(p1Ref),tx.get(p2Ref)]);
    if(ownChoice.exists && ownChoice.data().round===duel.round){response={ok:true,waiting:true,message:"Votre choix est déjà enregistré. Attendez votre adversaire."};return;}
    if(!p1Doc.exists||!p2Doc.exists) throw new HttpsError("not-found","Un des duellistes est introuvable.");

    if(!opponentChoice.exists || opponentChoice.data().round!==duel.round){
      tx.set(ownChoiceRef,{sessionId:duel.sessionId,duelId,uid,round:duel.round,move,createdAt:FieldValue.serverTimestamp()});
      tx.update(duelRef,{submittedCount:1,updatedAt:FieldValue.serverTimestamp()});
      response={ok:true,waiting:true,message:"Choix enregistré. Votre adversaire réfléchit..."};return;
    }

    const firstMove=uid===participants[0]?move:opponentChoice.data().move;
    const secondMove=uid===participants[1]?move:opponentChoice.data().move;
    const basicWinner=duelWinner(firstMove,secondMove);
    const winner=basicWinner==="hunter"?"first":basicWinner==="bandit"?"second":"tie";
    tx.delete(opponentChoiceRef); if(ownChoice.exists) tx.delete(ownChoiceRef);
    const p1=p1Doc.data(),p2=p2Doc.data();

    if(isBanditDuel){
      let score1=Number(duel.player1Score||0), score2=Number(duel.player2Score||0);
      if(winner==="first") score1++; if(winner==="second") score2++;
      const summary={round:duel.round,player1Move:firstMove,player1MoveLabel:moveLabel(firstMove),player2Move:secondMove,player2MoveLabel:moveLabel(secondMove),winner};
      const winScore=Math.max(1,Number(duel.winScore||2));
      if(score1>=winScore || score2>=winScore){
        const firstWins=score1>=winScore;
        const winnerRef=firstWins?p1Ref:p2Ref, loserRef=firstWins?p2Ref:p1Ref;
        const winnerP=firstWins?p1:p2, loserP=firstWins?p2:p1;
        const winnerField=winnerP.role==="hunter"?"hunterEarnings":"bounty";
        const loserField=loserP.role==="hunter"?"hunterEarnings":"bounty";
        const winnerFunds=Math.max(0,Number(winnerP[winnerField]||0));
        const loserFunds=Math.max(0,Number(loserP[loserField]||0));
        const stolen=Math.min(Math.max(0,Number(duel.stake ?? 10)),loserFunds);
        const winnerPatch={duelsPlayed:FieldValue.increment(1),duelsWon:FieldValue.increment(1),activeDuelId:null,lastNotice:{type:"SALOON_DUEL_WIN",title:"DUEL REMPORTÉ !",text:`${loserP.nickname} mord la poussière. Vous repartez avec $${stolen}.`,resultAmountText:stolen>0?`+$${stolen}`:"$0",resultTone:"success",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()};
        const loserPatch={duelsPlayed:FieldValue.increment(1),activeDuelId:null,lastNotice:{type:"SALOON_DUEL_LOSS",title:"VOUS AVEZ MORDU LA POUSSIÈRE",text:`${winnerP.nickname} a été plus rapide et repart avec $${stolen}.`,resultAmountText:stolen>0?`-$${stolen}`:"$0",resultTone:"error",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()};
        winnerPatch[winnerField]=winnerFunds+stolen;
        loserPatch[loserField]=Math.max(0,loserFunds-stolen);
        tx.update(winnerRef,winnerPatch);
        tx.update(loserRef,loserPatch);

        const gangDeltas={};
        if(winnerP.role==="bandit" && winnerP.gangId) gangDeltas[winnerP.gangId]=(gangDeltas[winnerP.gangId]||0)+stolen;
        if(loserP.role==="bandit" && loserP.gangId) gangDeltas[loserP.gangId]=(gangDeltas[loserP.gangId]||0)-stolen;
        const gangPatch={updatedAt:FieldValue.serverTimestamp()};
        Object.entries(gangDeltas).filter(([,delta])=>delta!==0).forEach(([gangId,delta])=>gangPatch[`scores.${gangId}`]=FieldValue.increment(delta));
        if(Object.keys(gangPatch).length>1) tx.update(db.collection("publicBoards").doc("gangs"),gangPatch);

        tx.update(duelRef,{status:"resolved",player1Score:score1,player2Score:score2,submittedCount:0,lastRound:summary,result:{winnerUid:firstWins?participants[0]:participants[1],winnerNickname:winnerP.nickname,loserNickname:loserP.nickname,stolenAmount:stolen},updatedAt:FieldValue.serverTimestamp(),completedAt:FieldValue.serverTimestamp()});
        recordPublicEvent(tx, duel.sessionId, "duels");
        tx.set(db.collection("logs").doc(),{type:"SALOON_DUEL_RESOLVED",sessionId:duel.sessionId,duelId,winnerNickname:winnerP.nickname,loserNickname:loserP.nickname,stolenAmount:stolen,createdAt:FieldValue.serverTimestamp()});
        refreshSessionId=duel.sessionId; response={ok:true,resolved:true,winner:"saloon_duel",message:`${winnerP.nickname} gagne le duel et repart avec $${stolen}.`}; return;
      }
      tx.update(duelRef,{player1Score:score1,player2Score:score2,round:Number(duel.round||1)+1,submittedCount:0,lastRound:summary,updatedAt:FieldValue.serverTimestamp()});
      response={ok:true,resolved:false,winner,message:winner==="tie"?`Égalité : ${moveLabel(firstMove)} contre ${moveLabel(secondMove)}. Rejouez.`:`Manche gagnée par ${winner==="first"?duel.player1Nickname:duel.player2Nickname}.`}; return;
    }

    // Duel de capture existant.
    const hunterMove=firstMove, banditMove=secondMove;
    const captureWinner=basicWinner;
    let hunterScore=Number(duel.hunterScore||0), banditScore=Number(duel.banditScore||0);
    if(captureWinner==="hunter") hunterScore++; if(captureWinner==="bandit") banditScore++;
    const roundSummary={round:duel.round,hunterMove,hunterMoveLabel:moveLabel(hunterMove),banditMove,banditMoveLabel:moveLabel(banditMove),winner:captureWinner};
    const hunter=p1, bandit=p2;
    if(hunterScore>=Number(duel.hunterWinScore||2)){
      const capturedBounty=Number(bandit.bounty||0), protectionMinutes=Math.max(0,Number(duel.captureProtectionMinutes||0));
      const protectionUntil=Timestamp.fromMillis(Date.now()+protectionMinutes*60000);
      tx.update(p1Ref,{duelsPlayed:FieldValue.increment(1),duelsWon:FieldValue.increment(1),capturesWon:FieldValue.increment(1),hunterEarnings:Number(hunter.hunterEarnings||0)+capturedBounty,activeDuelId:null,lastNotice:{type:"CAPTURE_WIN",title:"PRIME ENCAISSÉE !",text:`Vous capturez ${bandit.nickname} et empochez $${capturedBounty}.`,resultAmountText:`+$${capturedBounty}`,resultTone:"success",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
      tx.update(p2Ref,{duelsPlayed:FieldValue.increment(1),bounty:0,activeDuelId:null,protectionUntil,lastNotice:{type:"CAPTURE_LOSS",title:"CAPTURÉ !",text:`${hunter.nickname} empoche votre prime. Votre prime retombe à $0 et vous êtes protégé pendant ${protectionMinutes} minutes.`,resultAmountText:"PRIME $0",resultTone:"error",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
      if(bandit.gangId&&capturedBounty>0) tx.update(db.collection("publicBoards").doc("gangs"),{[`scores.${bandit.gangId}`]:FieldValue.increment(-capturedBounty),updatedAt:FieldValue.serverTimestamp()});
      tx.update(attemptRef,{status:"hunter_win",capturedBounty,completedAt:FieldValue.serverTimestamp()});
      tx.update(duelRef,{status:"resolved",hunterScore,banditScore,submittedCount:0,lastRound:roundSummary,result:{winner:"hunter",capturedBounty},updatedAt:FieldValue.serverTimestamp(),completedAt:FieldValue.serverTimestamp()});
      recordPublicEvent(tx, duel.sessionId, "captures");
      tx.set(db.collection("logs").doc(),{type:"CAPTURE_SUCCESS",sessionId:duel.sessionId,duelId,hunterUid:duel.hunterUid,banditUid:duel.banditUid,capturedBounty,createdAt:FieldValue.serverTimestamp()});
      refreshSessionId=duel.sessionId;response={ok:true,resolved:true,winner:"hunter",message:`${hunter.nickname} gagne la manche et capture ${bandit.nickname} pour $${capturedBounty}.`};return;
    }
    if(banditScore>=Number(duel.banditEscapeWinScore||2)){
      tx.update(p1Ref,{duelsPlayed:FieldValue.increment(1),activeDuelId:null,lastNotice:{type:"CAPTURE_FAIL",title:"LA CIBLE S’ÉCHAPPE",text:`${bandit.nickname} vous échappe. Cette tentative est consommée.`,resultAmountText:"TENTATIVE PERDUE",resultTone:"error",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
      tx.update(p2Ref,{duelsPlayed:FieldValue.increment(1),duelsWon:FieldValue.increment(1),bounty:Number(bandit.bounty||0)+Number(duel.escapeBonus||0),activeDuelId:null,lastNotice:{type:"ESCAPE_WIN",title:"BELLE ÉCHAPPÉE !",text:`Vous semez ${hunter.nickname}. Votre prime augmente de $${Number(duel.escapeBonus||0)}.`,resultAmountText:`+$${Number(duel.escapeBonus||0)}`,resultTone:"success",at:Timestamp.now()},updatedAt:FieldValue.serverTimestamp()});
      if(bandit.gangId) tx.update(db.collection("publicBoards").doc("gangs"),{[`scores.${bandit.gangId}`]:FieldValue.increment(Number(duel.escapeBonus||0)),updatedAt:FieldValue.serverTimestamp()});
      tx.update(attemptRef,{status:"bandit_escape",escapeBonus:Number(duel.escapeBonus||0),completedAt:FieldValue.serverTimestamp()});
      tx.update(duelRef,{status:"resolved",hunterScore,banditScore,submittedCount:0,lastRound:roundSummary,result:{winner:"bandit",escapeBonus:Number(duel.escapeBonus||0)},updatedAt:FieldValue.serverTimestamp(),completedAt:FieldValue.serverTimestamp()});
      recordPublicEvent(tx, duel.sessionId, "escapes");
      tx.set(db.collection("logs").doc(),{type:"CAPTURE_ESCAPE",sessionId:duel.sessionId,duelId,hunterUid:duel.hunterUid,banditUid:duel.banditUid,escapeBonus:Number(duel.escapeBonus||0),createdAt:FieldValue.serverTimestamp()});
      refreshSessionId=duel.sessionId;response={ok:true,resolved:true,winner:"bandit",message:`${bandit.nickname} s'échappe et gagne $${Number(duel.escapeBonus||0)} de prime supplémentaire.`};return;
    }
    tx.update(duelRef,{hunterScore,banditScore,round:Number(duel.round||1)+1,submittedCount:0,lastRound:roundSummary,updatedAt:FieldValue.serverTimestamp()});
    response={ok:true,resolved:false,winner:captureWinner,message:captureWinner==="tie"?`Égalité : ${moveLabel(hunterMove)} contre ${moveLabel(banditMove)}. Rejouez.`:`Manche gagnée par ${captureWinner==="hunter"?duel.hunterNickname:duel.banditNickname}.`};
  });
  if(refreshSessionId) await refreshLeaderboardsInternal(refreshSessionId);
  return response;
});



// Les cartes imprimées sont identiques au jeu d'origine et restent côté serveur.
exports.orgaPrintQr = onCall(async (request) => {
  requireOrga(request);
  if (request.data?.format === "player-pdf") {
    const { selectCards, makePdf } = require("./player-cards");
    const deck = await db.runTransaction(async tx => {
      const session = await editableSession(tx, request.data.sessionId);
      const [catalog, players] = await Promise.all([
        tx.get(db.collection("characters")),
        tx.get(db.collection("players").where("sessionId", "==", session.id))
      ]);
      const cards = selectCards(session.get("capacity") ?? 100,
        catalog.docs.map(d => ({ ...d.data(), id: d.id })), players.docs.map(d => d.data()));
      return { cards, name: session.get("name") || session.id };
    }, {readOnly:true});
    const pdf = await makePdf(deck.cards);
    return { pdf: pdf.toString("base64"), name: deck.name, count: deck.cards.length };
  }
  return printCatalog(db);

});

exports.orgaLogin = onCall(async (request) => {
  requireOrga(request);
  return {
    ok: true,
    email: String(request.auth.token?.email || "").toLowerCase(),
    mode: "google"
  };
});

async function editableSession(tx, expectedId) {
  const active = await tx.get(db.doc("config/activeSession"));
  const id = active.get("sessionId");
  if (!id || (expectedId && expectedId !== id)) throw new HttpsError("failed-precondition", "La partie active a changé.");
  const session = await tx.get(db.doc(`sessions/${id}`));
  if (!session.exists || ["ended", "resetting"].includes(session.get("status"))) {
    throw new HttpsError("failed-precondition", "Cette partie est terminée ou en cours de réinitialisation.");
  }
  return session;
}

exports.orgaChangePin = onCall(async (request) => {
  requireOrga(request);
  const pin = String(request.data?.pin || "").trim();
  if (pin.length < 4 || pin.length > 12) throw new HttpsError("invalid-argument", "Le PIN doit contenir entre 4 et 12 caractères.");
  await db.runTransaction(async tx => {
    await editableSession(tx);
    tx.set(db.doc("config/orga"), { pinHash: hashPin(pin), updatedAt: FieldValue.serverTimestamp() }, {merge:true});
  });
  return { ok:true };
});

function sessionSettings(patch) {
  const out = {};
  if (typeof patch.name === "string") out.name = patch.name.slice(0,100);
  for (const key of ["capacity","hunterTarget"]) {
    if (!(key in patch)) continue;
    const value = Number(patch[key]);
    if (!Number.isInteger(value) || value < (key === "capacity" ? 1 : 0) || value > 500) {
      throw new HttpsError("invalid-argument","Capacité ou nombre de chasseurs invalide.");
    }
    out[key] = value;
  }
  if (Array.isArray(patch.activeGangIds)) {
    out.activeGangIds = patch.activeGangIds.filter(x => ["rattlesnakes","coyotes","scorpions","vultures"].includes(x));
    if (!out.activeGangIds.length) throw new HttpsError("invalid-argument", "Au moins une bande doit rester active.");
  }
  return out;
}

function gameplaySettings(patch) {
  const bools = ["newPlayersAllowed","missionsEnabled","capturesEnabled","infiltrationEnabled","allowHuntersAsAccomplices","captureDuringMission","zeroBountyCapturable","banditDuelsEnabled"];
  const nums = ["tier2Threshold","tier3Threshold","tier4Threshold","hunterStartScore","hunterWinScore","banditEscapeWinScore","escapeBonus","captureProtectionMinutes","maxCaptureAttemptsPerTarget","mostWantedCount","sabotageCooldownMinutes","sabotageCorrectRecoveryPct","hunterSabotageRewardMultiplier","banditDuelStake","banditDuelWinScore"];
  const out = {};
  bools.forEach(k => { if (typeof patch[k] === "boolean") out[k] = patch[k]; });
  for (const k of nums) {
    if (!(k in patch)) continue;
    const value = Number(patch[k]);
    if (["banditEscapeWinScore","maxCaptureAttemptsPerTarget","hunterWinScore","banditDuelWinScore"].includes(k) && (!Number.isInteger(value) || value<1))
      throw new HttpsError("invalid-argument","Scores de victoire, de fuite et tentatives exigent un entier supérieur à zéro.");
    if (!Number.isFinite(value) || value < 0) throw new HttpsError("invalid-argument","Les paramètres de jeu doivent être des nombres positifs ou nuls.");
    out[k] = value;
  }
  out.sabotageCooldownMinutes=0; out.captureDuringMission=true;
  if (out.tier2Threshold != null) out.tier2Threshold = Math.max(0, out.tier2Threshold);
  if (out.tier3Threshold != null) out.tier3Threshold = Math.max(0, out.tier3Threshold);
  if (out.tier4Threshold != null) out.tier4Threshold = Math.max(0, out.tier4Threshold);
  if (out.maxCaptureAttemptsPerTarget != null) out.maxCaptureAttemptsPerTarget = Math.max(1, Math.min(20, out.maxCaptureAttemptsPerTarget));
  if (out.mostWantedCount != null) out.mostWantedCount = Math.max(1, Math.min(100, out.mostWantedCount));
  if (out.sabotageCorrectRecoveryPct != null) out.sabotageCorrectRecoveryPct = Math.max(0, Math.min(100, out.sabotageCorrectRecoveryPct));
  if (out.banditDuelStake != null) out.banditDuelStake = Math.max(0, Math.min(1000, out.banditDuelStake));
  if (out.banditDuelWinScore != null) out.banditDuelWinScore = Math.max(1, Math.min(10, out.banditDuelWinScore));
  return out;
}

function validateGameplay(merged) {
  if (!(Number(merged.tier2Threshold) < Number(merged.tier3Threshold) && Number(merged.tier3Threshold) < Number(merged.tier4Threshold))) {
    throw new HttpsError("invalid-argument", "Les seuils doivent respecter Niveau 2 < Niveau 3 < Grand Coup.");
  }
  if (Number(merged.hunterStartScore) >= Number(merged.hunterWinScore)) {
    throw new HttpsError("invalid-argument", "Le score initial du chasseur doit être inférieur à son score de victoire.");
  }
}

exports.orgaUpdateSession = onCall(async (request) => {
  requireOrga(request);

  const patch = request.data?.patch || {};
  const out = sessionSettings(patch);
  if (["preparation","open","pause","ended"].includes(patch.status)) out.status = patch.status;
  await db.runTransaction(async tx => {
    const session = await editableSession(tx);
    const currentSession = session.data();
    const capacity = Number(out.capacity ?? currentSession.capacity ?? 100);
    const hunterTarget = Number(out.hunterTarget ?? currentSession.hunterTarget ?? 0);
    if (hunterTarget > capacity) throw new HttpsError("invalid-argument", "Le nombre cible de chasseurs ne peut pas dépasser la capacité.");
    out.updatedAt = FieldValue.serverTimestamp();
    if (out.capacity < Number(currentSession.counters?.joined || 0)) throw new HttpsError("invalid-argument", "La capacité est inférieure au nombre de joueurs déjà inscrits.");
    const activeGangIds = out.activeGangIds || currentSession.activeGangIds;
    const groups = await tx.get(db.collection("gangs"));
    const gangs = groups.docs.filter(g => g.get("active") !== false && (!activeGangIds || activeGangIds.includes(g.id)))
      .map(g => ({id:g.id, name:g.get("name"), color:g.get("color")}));
    if (out.status && out.status !== currentSession.status) await stageLeaderboards(tx,session.id,out.status);
    tx.set(db.doc("publicBoards/gangs"), {gangs, activeGangIds:activeGangIds || gangs.map(g=>g.id)}, {merge:true});
    tx.set(session.ref, out, {merge:true});
    tx.set(db.collection("logs").doc(), {type:"ORGA_SESSION_UPDATE", sessionId:session.id, patch:Object.keys(out).filter(k=>k!=="updatedAt"), createdAt:FieldValue.serverTimestamp()});
  });
  return { ok:true };
});

exports.orgaUpdateGameplay = onCall(async (request) => {
  requireOrga(request);
  const patch = request.data?.patch || {};
  const out = gameplaySettings(patch);
  const id = await db.runTransaction(async tx => {
    const session = await editableSession(tx);
    const current = {...GAMEPLAY_DEFAULTS, ...(await tx.get(db.doc("config/gameplay"))).data()};
    const merged = { ...current, ...out };
    validateGameplay(merged);
    out.updatedAt = FieldValue.serverTimestamp();
    tx.set(db.doc("config/gameplay"), out, {merge:true});
    return session.id;
  });
  await refreshLeaderboardsInternal(id);
  return { ok:true };
});

exports.orgaUpdateContent = onCall(async (request) => {
  requireOrga(request);
  const kind = String(request.data?.kind || "");
  const id = String(request.data?.id || "");
  const patch = request.data?.patch || {};
  const map = { mission:"missionTemplates", item:"items", place:"places", gang:"gangs" };
  if (!map[kind] || !id) throw new HttpsError("invalid-argument", "Contenu invalide.");
  const allowed = {
    mission:["title","intro","active","tier","sharePerPerson","accomplicesMin","accomplicesMax","objectCount","placeCount","allowedObjectCategories","allowedPlaceCategories","imageUrl"],
    item:["name","active","category","qrToken","imageUrl"],
    place:["name","active","category","qrToken","imageUrl"],
    gang:["name","active","color","phraseQ","phraseA","gesture","logoUrl"]
  }[kind];
  const out = {};
  allowed.forEach(k => { if (patch[k] !== undefined) out[k] = patch[k]; });
  await db.runTransaction(async tx => {
    const session = await editableSession(tx);
    const ref = db.collection(map[kind]).doc(id);
    const content = await tx.get(ref);
    if (!content.exists) throw new HttpsError("not-found", "Contenu introuvable.");
    if (kind==="item" || kind==="place") {
      const token=String(out.qrToken ?? content.get("qrToken") ?? "").trim();
      if (!/^[A-Za-z0-9_-]{3,100}$/.test(token)) throw new HttpsError("invalid-argument","Code QR invalide.");
      const others=(await catalogue(tx,true)).filter(d=>d.ref.path!==ref.path);
      checkCodes([...others.map(d=>d.get("qrToken")),token]);
      out.qrToken=token;
    }
    if (kind === "mission") {
      const next = {...content.data(), ...out};
      for (const key of ["accomplicesMin","accomplicesMax","objectCount","placeCount","tier"]) {
        if (!Number.isInteger(next[key]) || next[key] < 0) throw new HttpsError("invalid-argument","Les effectifs et les quantités doivent être des entiers positifs ou nuls.");
      }
      if (next.tier < 1 || next.tier > 4 || next.accomplicesMin > next.accomplicesMax || !Number.isFinite(next.sharePerPerson) || next.sharePerPerson < 0) {
        throw new HttpsError("invalid-argument","Vérifiez le niveau, la part et l’intervalle de complices.");
      }
      for (const key of ["allowedObjectCategories","allowedPlaceCategories"]) {
        if (!Array.isArray(next[key]) || !next[key].every(v => typeof v === "string")) throw new HttpsError("invalid-argument","Les catégories de cette mission sont invalides.");
      }
    }
    if (kind === "gang") {
      const current = {...content.data(), ...out};
      const activeIds = session.get("activeGangIds") || [];
      const [gangs, players] = await Promise.all([
        tx.get(db.collection("gangs")),
        tx.get(db.collection("players").where("sessionId","==",session.id).where("gangId","==",id))
      ]);
      const visible = gangs.docs.map(g => ({...g.data(), ...(g.id === id ? out : {}), id:g.id}))
        .filter(g => g.active !== false && activeIds.includes(g.id)).map(g => ({id:g.id,name:g.name,color:g.color}));
      tx.set(db.doc("publicBoards/gangs"), {gangs:visible,updatedAt:FieldValue.serverTimestamp()}, {merge:true});
      players.docs.forEach(player => tx.update(player.ref, {
        gangName:current.name || null, gangColor:current.color || null,
        phraseQ:current.phraseQ || null, phraseA:current.phraseA || null, gesture:current.gesture || null
      }));
    }
    tx.set(ref, out, {merge:true});
  });
  return { ok:true };
});

function applyRosterDelta(tx, session, before, after) {
  const counts = {}, scores = {};
  function count(key, amount) { counts[key] = (counts[key] || 0) + amount; }
  for (const [player, sign] of [[before, -1], [after, 1]]) {
    if (!player) continue;
    count("counters.joined", sign);
    if (player.role === "hunter") count("counters.hunters", sign);
    if (player.role === "bandit" && player.gangId) {
      count("counters.gangs." + player.gangId, sign);
      const key = "scores." + player.gangId;
      scores[key] = (scores[key] || 0) + sign * Number(player.bounty || 0);
    }
  }
  for (const [ref, deltas] of [[session.ref, counts], [db.doc("publicBoards/gangs"), scores]]) {
    const changes = Object.entries(deltas).filter(([,delta]) => delta !== 0);
    if (changes.length) tx.update(ref, Object.fromEntries(changes.map(([key,delta]) => [key, FieldValue.increment(delta)])));
  }
}

exports.orgaPatchPlayer = onCall(async request => {
  requireOrga(request);
  const uid = String(request.data?.uid || "");
  if (!uid) throw new HttpsError("invalid-argument", "Joueur manquant.");
  const patch = request.data?.patch || {};
  const sessionId = await db.runTransaction(async tx => {
    const ref = db.collection("players").doc(uid);
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Joueur introuvable.");
    const before = snap.data();
    const session = await editableSession(tx, before.sessionId);
    const out = {};
    for (const field of ["bounty", "hunterEarnings"]) {
      if (Number.isFinite(Number(patch[field]))) out[field] = Math.max(0,Number(patch[field]));
    }
    if (patch.clearProtection === true) out.protectionUntil = null;
    if (Number.isFinite(Number(patch.protectionMinutes))) out.protectionUntil = Timestamp.fromMillis(Date.now() + Math.max(0,Number(patch.protectionMinutes)) * 60000);
    if ("role" in patch || "gangId" in patch) {
      const role = patch.role ?? before.role;
      if (!["hunter","bandit"].includes(role)) throw new HttpsError("invalid-argument","Rôle inconnu.");
      const active = session.get("activeGangIds") || ["rattlesnakes","coyotes","scorpions","vultures"];
      const gangId = role === "hunter" ? null : patch.gangId || before.gangId || active[0];
      if (role !== before.role || gangId !== before.gangId) {
        if (before.activeDuelId || before.activeMissionId || before.activeParticipationMissionId) {
          throw new HttpsError("failed-precondition","Terminez le duel ou la mission avant de modifier le rôle ou la bande.");
        }
        let gang = {};
        if (gangId) {
          const g = await tx.get(db.collection("gangs").doc(gangId));
          if (!active.includes(gangId) || !g.exists || g.get("active") === false) throw new HttpsError("invalid-argument","Cette bande est inactive.");
          gang = g.data();
        }
        Object.assign(out, {role,gangId,gangName:gang.name || null,gangColor:gang.color || null,phraseQ:role==="hunter" ? await coverPhrase(tx,active) : gang.phraseQ || null,phraseA:gang.phraseA || null,gesture:gang.gesture || null});
      }
    }
    tx.update(ref, {...out,updatedAt:FieldValue.serverTimestamp()});
    applyRosterDelta(tx, session, before, {...before,...out});
    tx.set(db.collection("logs").doc(), {type:"ORGA_PLAYER_PATCH",uid,nickname:before.nickname,sessionId:session.id,createdAt:FieldValue.serverTimestamp()});
    return session.id;
  });
  await refreshLeaderboardsInternal(sessionId);
  return {ok:true};
});

function cancelOpenMission(tx, mission, participants) {
  const now = FieldValue.serverTimestamp();
  for (const player of participants) {
    if (!player.exists) continue;
    const patch = {};
    for (const field of ["activeMissionId","activeParticipationMissionId"]) {
      if (player.get(field) === mission.id) patch[field] = null;
    }
    if (Object.keys(patch).length) tx.update(player.ref, {...patch,updatedAt:now});
  }
  tx.update(mission.ref, {status:"cancelled_by_orga",completedAt:now,updatedAt:now});
}

exports.orgaResetPlayer = onCall(async request => {
  requireOrga(request);
  const uid = String(request.data?.uid || "");
  if (!uid) throw new HttpsError("invalid-argument","Joueur manquant.");
  const sessionId = await db.runTransaction(async tx => {
    const player = await tx.get(db.collection("players").doc(uid));
    if (!player.exists) throw new HttpsError("not-found","Joueur introuvable.");
    const p = player.data();
    const session = await editableSession(tx,p.sessionId);
    const missionId = p.activeMissionId || p.activeParticipationMissionId;
    const attempts = db.collection("captureAttempts");
    const [mission,duel,asHunter,asTarget] = await Promise.all([
      missionId ? tx.get(db.collection("missions").doc(missionId)) : null,
      p.activeDuelId ? tx.get(db.collection("duels").doc(p.activeDuelId)) : null,
      tx.get(attempts.where("hunterUid","==",uid)),tx.get(attempts.where("targetUid","==",uid))
    ]);
    const activeMission = mission?.exists && ["active","sabotaged_pending_accusation"].includes(mission.get("status"));
    const cancelMission = activeMission && (p.activeMissionId || mission.get("status") === "sabotaged_pending_accusation");
    const participants = activeMission ? mission.get("participants") || [] : [];
    const others = cancelMission ? await Promise.all(participants.filter(x => x.uid !== uid).map(x => tx.get(db.collection("players").doc(x.uid)))) : [];
    const activeDuel = duel?.exists && ["waiting","active"].includes(duel.get("status"));
    const d = activeDuel && duel.data();
    const opponentId = d && [d.player1Uid,d.player2Uid,d.hunterUid,d.banditUid].find(id => id && id !== uid);
    const opponent = opponentId ? await tx.get(db.collection("players").doc(opponentId)) : null;
    if (cancelMission) cancelOpenMission(tx,mission,others);
    else if (activeMission) tx.update(mission.ref,{participants:participants.filter(x=>x.uid !== uid),updatedAt:FieldValue.serverTimestamp()});
    if (activeDuel) {
      tx.update(duel.ref,{status:"cancelled_by_orga",completedAt:FieldValue.serverTimestamp()});
      if (opponent?.exists && opponent.get("activeDuelId") === duel.id) tx.update(opponent.ref,{activeDuelId:null,updatedAt:FieldValue.serverTimestamp()});
    }
    for (const entry of [...asHunter.docs,...asTarget.docs]) {
      const ownerSession = entry.get("sessionId");
      if (ownerSession === session.id || (ownerSession == null && entry.id.startsWith(session.id + "__"))) tx.delete(entry.ref);
    }
    tx.delete(db.collection("characterClaims").doc(session.id + "__" + p.characterId));
    tx.delete(player.ref);
    tx.set(db.collection("logs").doc(),{sessionId:session.id,type:"PLAYER_RESET",nickname:p.nickname,createdAt:FieldValue.serverTimestamp()});
    applyRosterDelta(tx,session,p,null);
    return session.id;
  });
  await refreshLeaderboardsInternal(sessionId);
  return {ok:true};
});

exports.orgaCancelMission = onCall(async request => {
  requireOrga(request);
  const missionId = String(request.data?.missionId || "");
  if (!missionId) throw new HttpsError("invalid-argument","Mission manquante.");
  await db.runTransaction(async tx => {
    const m = await tx.get(db.collection("missions").doc(missionId));
    if (!m.exists) throw new HttpsError("not-found","Mission introuvable.");
    await editableSession(tx,m.get("sessionId"));
    if (m.get("status") === "cancelled_by_orga") return;
    if (!["active","sabotaged_pending_accusation"].includes(m.get("status"))) throw new HttpsError("failed-precondition","Cette mission est déjà terminée.");
    const players = await Promise.all((m.get("participants") || []).map(x => tx.get(db.collection("players").doc(x.uid))));
    cancelOpenMission(tx,m,players);
  });
  return {ok:true};
});

exports.orgaSendAnnouncement = onCall(async request => {
  requireOrga(request);
  const title = String(request.data?.title || "Annonce").slice(0,80);
  const text = String(request.data?.text || "").slice(0,500);
  const active = request.data?.active !== false && Boolean(text);
  await db.runTransaction(async tx => {
    const session = await editableSession(tx);
    const feed = db.doc("publicBoards/journal");
    const history = text ? await tx.get(feed) : null;
    const updatedAt = FieldValue.serverTimestamp();
    tx.set(db.doc("publicBoards/announcement"),{sessionId:session.id,title,text,active,updatedAt},{merge:true});
    if (history) {
      const entry = {id:db.collection("logs").doc().id,type:"ORGA",title,text,atMs:Date.now()};
      tx.set(feed,{sessionId:session.id,entries:[entry,...(history.get("entries") || [])].slice(0,25),updatedAt},{merge:true});
    }
    tx.set(db.collection("logs").doc(),{type:"ORGA_ANNOUNCEMENT",sessionId:session.id,title,text,createdAt:updatedAt});
  });
  return {ok:true};
});

exports.orgaResetSession = onCall({ timeoutSeconds: 300 }, async (request) => {
  requireOrga(request);
  if (request.data?.confirm !== "RESET") throw new HttpsError("failed-precondition", "Confirmation RESET requise.");
  return require("./session-reset").resetActiveSession(db, request.data, async (tx, session) => {
    const patch = sessionSettings(request.data.sessionSettings || {});
    if ((patch.hunterTarget ?? session.get("hunterTarget") ?? 0) > (patch.capacity ?? session.get("capacity") ?? 100))
      throw new HttpsError("invalid-argument", "Le nombre cible de chasseurs ne peut pas dépasser la capacité.");
    if (request.data.gameplaySettings) {
      const ref = db.doc("config/gameplay");
      const game = gameplaySettings(request.data.gameplaySettings);
      validateGameplay({ ...GAMEPLAY_DEFAULTS, ...(await tx.get(ref)).data(), ...game });
      tx.set(ref, { ...game, updatedAt:FieldValue.serverTimestamp() }, {merge:true});
    }
    return patch;
  });
});

// Older clients can still request the current board. Score updates maintain it.
exports.refreshPublicBoards = onCall(async (request) => {
  const uid = requireAuth(request);
  return db.runTransaction(async tx => {
    const [player, active] = await Promise.all([
      tx.get(db.collection("players").doc(uid)),
      tx.get(db.doc("config/activeSession"))
    ]);
    const sessionId = player.data()?.sessionId;
    if (!sessionId || active.data()?.sessionId !== sessionId) {
      throw new HttpsError("failed-precondition", "Aucune partie active pour ce joueur.");
    }
    const [session, bandits] = await Promise.all([
      tx.get(db.collection("sessions").doc(sessionId)),
      tx.get(db.doc("publicBoards/mostWanted"))
    ]);
    let hunters = [];
    if (session.data()?.status === "ended") {
      const board = (await tx.get(db.doc("publicBoards/hunters"))).data();
      if (board?.sessionId === sessionId) hunters = board.entries || [];
    }
    const visible = bandits.data()?.sessionId === sessionId ? bandits.data().entries || [] : [];
    return { ok: true, bandits: visible, hunters };
  }, { readOnly: true });
});
