const crypto = require("node:crypto");
const {HttpsError} = require("firebase-functions/v2/https");
const {FieldValue,Timestamp} = require("firebase-admin/firestore");
const hash = text=>crypto.createHash("sha256").update(text).digest("hex");
const shortCode = token=>hash("WANTED-object:"+token).slice(0,6).toUpperCase();
const escape = s=>String(s).replace(/[&<>"']/g,x=>"&#"+x.charCodeAt(0)+";");
async function catalogue(tx, all=false) {
  const db=require("firebase-admin/firestore").getFirestore();
  const lists=await Promise.all(["items","places"].map(name=>tx.get(db.collection(name))));
  return lists.flatMap(s=>s.docs).filter(d=>all || d.get("active")===true);
}
function checkCodes(tokens) {
  const all=tokens.flatMap(t=>[String(t).toUpperCase(),shortCode(t)]);
  if (tokens.some(t=>!t) || new Set(all).size!==all.length)
    throw new HttpsError("failed-precondition","Un code QR est en double ou vide. Vérifiez les objets et les lieux.");
}
async function printCatalog(db) {
  const docs=await db.runTransaction(tx=>catalogue(tx),{readOnly:true});
  checkCodes(docs.map(d=>d.get("qrToken")));
  const QRCode=require("qrcode");
  const pages=[];
  for(const kind of ["items","places"]){
    const cards=await Promise.all(docs.filter(d=>d.ref.parent.id===kind).map(async d=>{
      const token=d.get("qrToken");
      const url="https://wanted-9f7b9.web.app/?scan="+encodeURIComponent(token);
      const img=await QRCode.toDataURL(url,{margin:4,scale:6});
      return '<article><img src="'+img+'"><strong>'+escape(d.get("name"))+'</strong><b>'+shortCode(token)+'</b></article>';
    }));
    for(let i=0;i<cards.length;i+=9) pages.push('<section><h2>WANTED · '+(kind==="items"?"Objets":"Lieux")+'</h2><main>'+cards.slice(i,i+9).join("")+'</main></section>');
  }
  return {html:'<!doctype html><html lang="fr"><meta charset="utf-8"><title>WANTED · QR et codes</title><style>@page{size:A4;margin:10mm}body{margin:0;color:#38251a;text-align:center}section+section{break-before:page}main{display:grid;grid-template-columns:repeat(3,1fr)}article{border:1px dashed #986;height:75mm;padding-top:4mm;break-inside:avoid}img,strong,b{display:block;margin:auto}img{width:49mm}strong{font: bold 15pt Georgia}b{letter-spacing:3px;font: bold 15pt monospace;margin-top:3mm}@media print{button{display:none}}</style><button onclick="print()">Imprimer les QR et codes</button>'+pages.join("")+'</html>'};
}

const invalid=()=>new HttpsError("failed-precondition","Code inconnu ou expiré. Demandez un nouveau code.");
const codeRef=(db,code)=>db.collection("fieldCodes").doc(hash(code));
async function readCard(db,value,claim=false) {
  const raw=String(value||"").trim();
  if (!raw.startsWith("CODE:")) return raw;
  const code=(await codeRef(db,raw.slice(5)).get()).data();
  if (!code || code.kind!==(claim?"activation":"share") || code.expires<Date.now()) throw invalid();
  const session=await db.doc("config/activeSession").get();
  if(session.get("sessionId")!==code.sessionId) throw invalid();
  if(!claim){
    const p=await db.collection("players").doc(code.uid).get();
    if(!p.exists || p.get("characterId")!==code.characterId) throw invalid();
  }
  return (await db.collection("characters").doc(code.characterId).get()).get("qrToken");
}

// Déplacer toutes les références actives ensemble, y compris un choix de duel déjà envoyé.
async function transfer(db,tx,uid,ref,session) {
  const ticket=(await tx.get(ref)).data();
  if(!ticket || ticket.kind!=="transfer" || ticket.sessionId!==session.id || ticket.expires<Date.now()) throw invalid();
  const from=ticket.uid;
  const old=db.collection("players").doc(from), next=db.collection("players").doc(uid);
  const [before,after]=await Promise.all([tx.get(old),tx.get(next)]);
  const p=before.data();
  if(after.exists || !p || p.transferKey!==ref.id || p.sessionId!==session.id || p.characterId!==ticket.characterId) throw invalid();
  const claim=db.collection("characterClaims").doc(session.id+"__"+p.characterId);
  if((await tx.get(claim)).get("uid")!==from) throw invalid();
  const mid=p.activeMissionId || p.activeParticipationMissionId;
  const mission=mid && await tx.get(db.collection("missions").doc(mid));
  const duel=p.activeDuelId && await tx.get(db.collection("duels").doc(p.activeDuelId));
  const choice=duel && await tx.get(db.collection("duelChoices").doc(duel.id+"__"+from));
  const attempts=await Promise.all(["hunterUid","targetUid"].map(k=>tx.get(db.collection("captureAttempts").where(k,"==",from))));
  const swap=value=>value===from?uid:value;
  if(mission){
    const m=mission.data();
    tx.update(mission.ref,{ownerUid:swap(m.ownerUid),participants:m.participants.map(a=>({...a,uid:swap(a.uid)}))});
  }
  if(duel){
    const patch={readyUids:(duel.get("readyUids")||[]).map(swap)};
    for(const k of ["hunterUid","banditUid","player1Uid","player2Uid"]) if(duel.get(k)===from) patch[k]=uid;
    tx.update(duel.ref,patch);
    if(choice.exists){
      tx.set(db.collection("duelChoices").doc(duel.id+"__"+uid),{...choice.data(),uid});
      tx.delete(choice.ref);
    }
  }
  for(const doc of attempts.flatMap(a=>a.docs)){
    if(doc.get("sessionId")!==session.id) continue;
    const hunterUid=swap(doc.get("hunterUid")),targetUid=swap(doc.get("targetUid"));
    tx.set(db.collection("captureAttempts").doc([session.id,hunterUid,targetUid].join("__")),{...doc.data(),hunterUid,targetUid});
    tx.delete(doc.ref);
  }
  tx.update(claim,{uid});
  tx.create(next,{...p,uid,transferKey:null,updatedAt:FieldValue.serverTimestamp()});
  tx.delete(old);
  tx.delete(ref);
  tx.set(db.collection("logs").doc(),{sessionId:session.id,type:"PLAYER_TRANSFER",nickname:p.nickname,createdAt:FieldValue.serverTimestamp()});
  return {ok:true};
}
const reasons={
  card:"Carte refusée", network:"Connexion interrompue", black:"Image noire",
  camera:"Caméra indisponible", scan:"QR refusé", duplicate:"Déjà validé", unknown:"Code inconnu",
  object:"Objet hors mission", place:"Lieu hors mission", busy:"Joueur indisponible",
  wrongCard:"Carte inattendue", assigned:"Carte déjà attribuée", storage:"Stockage indisponible"
};
async function cardAction(request,{db,requireAuth,requireOrga,editableSession}){
  const uid=requireAuth(request), data=request.data||{}, action=data.action;
  if(action==="transfer" || action==="activation") requireOrga(request);
  return db.runTransaction(async tx=>{
    const session=await editableSession(tx);
    if(action==="recover") return transfer(db,tx,uid,codeRef(db,String(data.code)),session);
    const owner=action==="transfer"?String(data.uid||""):uid;
    const p=await tx.get(db.collection("players").doc(owner));
    if(action==="incident"){
      if(!Object.hasOwn(reasons,data.reason) || !["claim","recruit","mission","capture","bandit-duel"].includes(data.mode)) throw invalid();
      const bucket=Math.floor(Date.now()/5000);
      const key="incident_"+hash([session.id,uid,data.reason,data.mode,bucket].join(":"));
      tx.set(db.collection("logs").doc(key),{sessionId:session.id,type:"INCIDENT",nickname:p.get("nickname")||"Avant inscription",mode:data.mode,text:reasons[data.reason],createdAt:FieldValue.serverTimestamp()});
      return {ok:true};
    }
    if(!["transfer","share","activation"].includes(action)) throw invalid();
    let characterId=p.get("characterId");
    if(action==="activation"){
      const cards=await tx.get(db.collection("characters").where("nickname","==",String(data.nickname||"").trim()).where("active","==",true));
      if(cards.size!==1) throw invalid();
      characterId=cards.docs[0].id;
      if((await tx.get(db.collection("characterClaims").doc(session.id+"__"+characterId))).exists)
        throw new HttpsError("already-exists","Déjà inscrit. Utilisez Transférer dans la fiche joueur.");
    } else if(!p.exists || p.get("sessionId")!==session.id) throw invalid();
    const code=crypto.randomBytes(action==="share"?4:6).toString("hex").toUpperCase();
    const ref=codeRef(db,code);
    const expires=Date.now()+(action==="share"?90000:300000);
    if(action==="transfer") tx.update(p.ref,{transferKey:ref.id});
    tx.create(ref,{kind:action,uid:owner,sessionId:session.id,characterId,expires,createdAt:Timestamp.now()});
    return {code};
  });
}
module.exports={catalogue,checkCodes,shortCode,printCatalog,cardAction,readCard};

