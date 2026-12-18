const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.GCLOUD_PROJECT;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || project !== "demo-wanted")
  throw new Error("Un émulateur Firestore local du projet demo-wanted est requis.");
const load = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = load("firebase-admin/firestore");
const game = load("./index.js");
const loadSeed = createRequire(resolve(__dirname, "../scripts/package.json"));
const { seedAll } = loadSeed("./seed-lib.js");
const { createMockUserToken } = load("@firebase/util");
const db = getFirestore();
const base = "http://" + host + "/v1/projects/" + project + "/databases/(default)/documents";
const profiles = {
  bandit: { sub: "bandit", firebase: { sign_in_provider: "anonymous", identities: {} } },
  hunter: { sub: "hunter", firebase: { sign_in_provider: "anonymous", identities: {} } },
  orga: { sub: "orga-test", email: "gkerckhofs@gmail.com", email_verified: true, firebase: { sign_in_provider: "google.com", identities: {} } }
};
async function read(profile, path, body, expectedStatus = 200) {
  const token = createMockUserToken(profiles[profile], project);
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body && JSON.stringify(body)
  });
  assert.equal(response.status, expectedStatus, profile + " / " + path + " / " + response.status);
  return response.json();
}
async function query(profile, collection, sessionFilter) {
  const structuredQuery = { from: [{ collectionId: collection }] };
  if (sessionFilter) structuredQuery.where = { fieldFilter: { field: {fieldPath:"sessionId"}, op:"EQUAL", value:{stringValue:"SESSION_001"} } };
  if (collection === "logs") {
    structuredQuery.orderBy = [{ field:{fieldPath:"createdAt"}, direction:"DESCENDING" }];
    structuredQuery.limit = 100;
  }
  return read(profile, ":runQuery", { structuredQuery });
}
let hunterName, missionId;
before(async () => {
  const cleanup = await fetch("http://" + host + "/emulator/v1/projects/" + project + "/databases/(default)/documents", {method:"DELETE"});
  assert.ok(cleanup.ok);
  await seedAll();
  const claim = (uid, token) => game.claimCharacter.run({ auth: {uid}, data: {token} });
  hunterName = (await claim("hunter", "QR_PERS_001")).player.nickname;
  await claim("bandit","QR_PERS_002");
  missionId = (await game.requestMission.run({ auth:{uid:"bandit"}, data:{} })).missionId;
  await game.refreshPublicBoards.run({ auth:{uid:"bandit"}, data:{} });
  // Deux instantanés synthétiques représentant les deux structures de duel.
  await db.doc("duels/saloon").set({sessionId:"SESSION_001", player1Uid:"bandit",player2Uid:"hunter",type:"bandit",status:"waiting"});
  await db.doc("duels/capture").set({sessionId:"SESSION_001", hunterUid:"hunter",banditUid:"bandit",type:"capture",status:"active"});
});
after(closeTestApps);

test("Écran joueur : propre fiche, configuration, session, annonce, journal et panneaux", async () => {
  for (const profile of ["bandit", "hunter"]) {
    for (const path of ["players/" + profile, "config/activeSession", "config/gameplay", "sessions/SESSION_001", "publicBoards/announcement", "publicBoards/journal", "publicBoards/gangs", "publicBoards/mostWanted"]) {
      await read(profile,"/" + path);
    }
  }
});
test("Le meneur d’un coup peut lire la mission qu’il doit mener", async () => {
  assert.equal((await read("bandit","/missions/" + missionId)).fields.ownerUid.stringValue, "bandit");
});
test("Chaque participant peut lire son duel, pour les deux types de duel", async () => {
  for (const profile of ["bandit", "hunter"]) {
    for (const duel of ["saloon", "capture"]) await read(profile, "/duels/" + duel);
  }
});
test("La console organisateur peut charger les collections utiles et les tables de partie", async () => {
  for (const collection of ["missions","players","duels"]) assert.ok((await query("orga",collection,true)).some(doc => doc.document));
  for (const collection of ["items","places","gangs","missionTemplates","logs"]) assert.ok((await query("orga",collection,false)).some(doc => doc.document));
});
test("Seul le palmarès final de la partie courante devient visible aux joueurs", async () => {
  const boardPath = "/publicBoards/hunters";
  const boardRef = db.doc("publicBoards/hunters");
  const sessionRef = db.doc("sessions/SESSION_001");
  // Simule un ancien document encore nominatif au moment de la migration.
  await boardRef.set({ sessionId: "SESSION_001", entries: [{ nickname: hunterName, earnings: 0 }] });
  for (const status of ["preparation", "open", "pause"]) {
    await sessionRef.update({ status });
    await read("bandit", boardPath, undefined, 403);
    await read("hunter", boardPath, undefined, 403);
    await read("orga", boardPath);
  }
  await sessionRef.update({ status: "ended" });
  const result = await read("bandit", boardPath);
  assert.equal(result.fields.entries.arrayValue.values[0].mapValue.fields.nickname.stringValue, hunterName);
  await boardRef.update({ sessionId: "ANCIENNE" });
  await read("bandit", boardPath, undefined, 403);
  await sessionRef.update({ status: "open" });
});

test("Les cartes à imprimer et le catalogue des QR sont réservés à l’organisateur", async () => {
  await assert.rejects(game.orgaPrintQr.run({ data: {} }), { code: "unauthenticated" });
  await assert.rejects(game.orgaPrintQr.run({ auth: {uid: "bandit", token:{}}, data:{} }), { code: "permission-denied" });
  const orga = { uid: profiles.orga.sub, token: profiles.orga };
  const { html } = await game.orgaPrintQr.run({ auth: orga, data: {} });
  assert.equal((html.match(/<article>/g) || []).length, 20);
  assert.ok(!html.includes("QR_PERS_"));
  assert.ok(html.includes('onclick="print()"'));
  for (const collection of ["items","places"]) {
    const snapshot = await db.collection(collection).limit(1).get();
    const path = "/" + collection + "/" + snapshot.docs[0].id;
    await read("bandit", path, undefined, 403);
    await read("orga", path);
  }
});

test("Une mission transmet ses objectifs sans les jetons et conserve les QR historiques au scan", async () => {
  const missionRef = db.doc("missions/" + missionId);
  const mission = (await missionRef.get()).data();
  assert.ok([...mission.items, ...mission.places].every(x => !("qrToken" in x)));
  const legacy = {};
  for (const name of ["items", "places"]) {
    legacy[name] = await Promise.all(mission[name].map(async x => ({
      ...x, qrToken: (await db.doc(name + "/" + x.id).get()).data().qrToken
    })));
  }
  await missionRef.update(legacy);
  const token = [...legacy.items, ...legacy.places][0].qrToken;
  await game.scanGameToken.run({ auth: {uid: "bandit"}, data: {token} });
  const updated = (await missionRef.get()).data();
  const all = [...updated.items, ...updated.places];
  assert.ok(all.some(objective => objective.scanned));
  assert.ok(all.every(objective => !("qrToken" in objective)));
});

test("PDF joueurs : capacité enregistrée, accès organisateur et session courante", async () => {
  const request = {auth:{uid:profiles.orga.sub, token:profiles.orga},data:{format:"player-pdf",sessionId:"SESSION_001"}};
  await db.doc("sessions/SESSION_001").update({status:"preparation",capacity:10});
  const result = await game.orgaPrintQr.run(request);
  assert.equal(result.count,10);
  assert.equal(Buffer.from(result.pdf,"base64").subarray(0,5).toString(),"%PDF-");
  await assert.rejects(game.orgaPrintQr.run({...request,auth:{uid:"bandit",token:{}}}),{code:"permission-denied"});
  await assert.rejects(game.orgaPrintQr.run({...request,data:{...request.data,sessionId:"ancienne"}}),{code:"failed-precondition"});
  const {selectCards} = require("../functions/player-cards");
  const cards = ["A","B","C"].map(id=>({id,active:true,nickname:id,qrToken:id}));
  assert.deepEqual(selectCards(2,cards,[{characterId:"C",nickname:"C Kid"}]),
    [{nickname:"A",token:"A"},{nickname:"C Kid",token:"C"}]);
  assert.throws(()=>selectCards(4,cards,[]),{code:"failed-precondition"});
});

test("Le complice recruté lit la fiche partagée et perd l’accès dès son départ", async()=>{
 await db.doc("sessions/SESSION_001").update({status:"open"});
 const ref=db.doc("missions/"+missionId);
 await ref.update({requiredAccomplices:1});
 await read("hunter","/missions/"+missionId,undefined,403);
 await game.confirmRecruitment.run({auth:{uid:"bandit"},data:{missionId,cardToken:"QR_PERS_001"}});
 await read("hunter","/missions/"+missionId);
 await game.infiltration.run({auth:{uid:"hunter"},data:{action:"leave",missionId}});
 await read("hunter","/missions/"+missionId,undefined,403);
});

