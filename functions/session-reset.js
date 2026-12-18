const { randomUUID } = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldPath, FieldValue } = require("firebase-admin/firestore");

const pageSize = 200;

async function resetActiveSession(db, request, prepare) {
  const operationId = request.operationId ?? randomUUID();
  if (typeof operationId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(operationId)) {
    throw new HttpsError("invalid-argument", "Identifiant de remise à zéro invalide.");
  }
  const pointer = db.doc("config/activeSession");
  const lock = await db.runTransaction(async tx => {
    const sessionId = (await tx.get(pointer)).get("sessionId");
    if (!sessionId || (request.sessionId != null && request.sessionId !== sessionId)) {
      throw new HttpsError("failed-precondition", "La partie active a changé. Rechargez le tableau.");
    }
    const session = db.collection("sessions").doc(sessionId);
    const snap = await tx.get(session);
    if (!snap.exists) throw new HttpsError("failed-precondition", "Session introuvable.");
    const version = Number(snap.get("resetVersion") ?? 0);
    const activeId = snap.get("resetOperationId");
    // Les anciens tableaux envoient seulement la confirmation RESET.
    const id = !request.operationId && snap.get("status") === "resetting" ? activeId : operationId;
    const receipt = session.collection("resetOperations").doc(id);
    const finished = await tx.get(receipt);
    if (finished.exists) return { finished: finished.get("resetVersion") };
    if (request.expectedResetVersion != null && request.expectedResetVersion !== version) {
      throw new HttpsError("failed-precondition", "Cette demande concerne une partie précédente.");
    }
    if (snap.get("status") === "resetting" && activeId !== id) {
      throw new HttpsError("failed-precondition", "Une remise à zéro est déjà en cours. Reprenez-la.");
    }
    if (snap.get("status") !== "resetting") {
      const settings = prepare ? await prepare(tx, snap) : {};
      tx.update(session, { ...settings, status: "resetting", resetOperationId: id });
    }
    return { session, receipt, id, version };
  });
  if (lock.finished !== undefined) return { ok: true, resetVersion: lock.finished };

  const sessionId = lock.session.id;
  // Chaque suppression relit le verrou dans la même transaction. Une invocation
  // tardive ne peut pas effacer de nouveaux joueurs après la reprise du jeu.
  async function underLock(work) {
    return db.runTransaction(async tx => {
      const session = await tx.get(lock.session);
      if (session.get("status") !== "resetting" || session.get("resetOperationId") !== lock.id) {
        const receipt = await tx.get(lock.receipt);
        if (receipt.exists) return;
        throw new HttpsError("aborted", "La remise à zéro a perdu son verrou.");
      }
      return work(tx, session);
    });
  }

  async function removePages(query, belongs = () => true) {
    let last;
    for (;;) {
      let page = query.orderBy(FieldPath.documentId()).limit(pageSize);
      if (last) page = page.startAfter(last);
      const docs = (await page.get()).docs;
      if (!docs.length) return;
      const selected = docs.filter(belongs);
      if (selected.length) await underLock(tx => selected.forEach(doc => tx.delete(doc.ref)));
      last = docs.at(-1);
      if (docs.length < pageSize) return;
    }
  }

  // Des anciens journaux et choix portent uniquement l’identifiant du parent.
  // Traiter les enfants avant chaque lot de parents permet une reprise après
  // interruption sans perdre le seul lien connu avec la session.
  for (const [collection, field, children] of [
    ["duels", "duelId", ["duelChoices", "logs"]],
    ["missions", "missionId", ["logs"]]
  ]) {
    const parents = db.collection(collection).where("sessionId", "==", sessionId);
    for (;;) {
      const group = (await parents.limit(25).get()).docs;
      if (!group.length) break;
      const ids = group.map(doc => doc.id);
      for (const name of children) {
        await removePages(db.collection(name).where(field, "in", ids),
          doc => doc.get("sessionId") == null || doc.get("sessionId") === sessionId);
      }
      const removed = await underLock(tx => {
        group.forEach(doc => tx.delete(doc.ref));
        return true;
      });
      if (!removed) break;
    }
  }
  for (const name of ["fieldCodes", "duelChoices", "captureAttempts", "characterClaims", "players", "logs"]) {
    await removePages(db.collection(name).where("sessionId", "==", sessionId));
  }
  // Les classements portent des identifiants partagés par les versions
  // historiques. Ne jamais écraser un tableau attribué à une autre session.
  await underLock(async (tx, session) => {
    if ((await tx.get(pointer)).get("sessionId") !== sessionId) {
      throw new HttpsError("failed-precondition", "La partie active a changé pendant la remise à zéro.");
    }
    const gangSnap = await tx.get(db.collection("gangs"));
    const activeIds = session.get("activeGangIds") ?? gangSnap.docs.map(doc => doc.id);
    const gangs = gangSnap.docs.filter(doc => activeIds.includes(doc.id) && doc.get("active") !== false)
      .map(doc => ({ id: doc.id, name: doc.get("name") ?? doc.id, color: doc.get("color") ?? "" }));
    const scores = Object.fromEntries(gangSnap.docs.map(doc => [doc.id, 0]));
    const empty = {
      mostWanted: { entries: [] }, hunters: { entries: [] },
      chronicle: { missions: 0, sabotages: 0, duels: 0, captures: 0, escapes: 0, lastEvent: null },
      gangs: { activeGangIds: activeIds, gangs, scores },
      announcement: { title: "", text: "", active: false }, journal: { entries: [] }
    };
    const boards = await tx.getAll(...Object.keys(empty).map(id => db.collection("publicBoards").doc(id)));
    const now = FieldValue.serverTimestamp();
    for (const board of boards) {
      if (board.exists && board.get("sessionId") != null && board.get("sessionId") !== sessionId) continue;
      tx.set(board.ref, { sessionId, ...empty[board.id], updatedAt: now });
    }
    const resetVersion = lock.version + 1;
    tx.update(lock.session, {
      status: "preparation", counters: { joined: 0, hunters: 0, gangs: scores },
      resetVersion, startedAt: null, endedAt: null, lastResetAt: now, updatedAt: now
    });
    tx.create(lock.receipt, { resetVersion, completedAt: now });
  });
  return { ok: true, resetVersion: lock.version + 1 };
}

module.exports = { resetActiveSession };
