// Partie de 30 identités Auth distinctes, via les vrais gestionnaires HTTP Firebase.
// Ne peut fonctionner que dans les émulateurs locaux demo-wanted.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createRequire} = require('node:module');
const {resolve} = require('node:path');
const {once} = require('node:events');
const {writeFileSync} = require('node:fs');
const load = createRequire(resolve(__dirname,'../functions/package.json'));
const {closeTestApps} = require('./support/cleanup.cjs');
const project = process.env.GCLOUD_PROJECT;
for (const name of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST'])
  assert.match(process.env[name] || '', /^127\.0\.0\.1:\d+$/);
assert.equal(project,'demo-wanted');
const game = load('./index.js');
const {getFirestore} = load('firebase-admin/firestore');
const {getAuth} = load('firebase-admin/auth');
const db=getFirestore(), catalog=require('../scripts/data.json');
const {seedAll}=require('../scripts/seed-lib.js');
const physical = new Map([...catalog.items,...catalog.places].map(x=>[x.id,x.qrToken]));
const read=async path=>(await db.doc(path).get()).data();
const token=n=>'QR_PERS_'+String(n).padStart(3,'0');
const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
const stats={players:30,hunters:6,bandits:24,requests:0,expectedRejections:0,missions:0,sabotages:0,captures:0,escapes:0,saloonDuels:0,scans:0};
let server;

test('Partie HTTP de 30 joueurs : cycle complet et intégrité des scores', {timeout:300000}, async()=>{
 const start=Date.now();
 try {
  assert.ok((await fetch('http://'+process.env.FIRESTORE_EMULATOR_HOST+'/emulator/v1/projects/demo-wanted/databases/(default)/documents',{method:'DELETE'})).ok);
  await seedAll();
  const app=load('express')();app.use(load('express').json());
  const names=['infiltration','fieldAction','claimCharacter','requestMission','prepareRecruitment','confirmRecruitment','scanGameToken','resolveMission','accuseSaboteur','prepareCapture','confirmCapture','readyDuel','chooseDuelMove','startBanditDuel','abandonMission','refreshPublicBoards','orgaUpdateSession','orgaPrintQr','orgaResetSession','orgaCancelMission','orgaSendAnnouncement'];
  for(const name of names)app.post('/'+name,game[name]);
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/';
  const invoke=async(name,actor,data={})=>{
   stats.requests++;
   const response=await post(base+name,{data},{Authorization:'Bearer '+actor.idToken});
   const body=await response.json();
   if(body.error){const e=new Error(body.error.message);e.code=body.error.status;throw e;}
   assert.equal(response.status,200);return body.result;
  };
  const rejects=async(promise,code)=>{await assert.rejects(promise,{code});stats.expectedRejections++;};
  const auth='http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST+'/identitytoolkit.googleapis.com/v1/accounts:';
  const signup=async()=>{const r=await post(auth+'signUp?key=demo-key',{returnSecureToken:true});assert.equal(r.status,200);return r.json();};
  // Cet utilisateur administrateur n’existe que dans Auth Emulator.
  const email='gkerckhofs@gmail.com',password='local-simulation-only-30';
  const existing=await getAuth().getUserByEmail(email).catch(()=>null);
  if(existing)await getAuth().deleteUser(existing.uid);
  await getAuth().createUser({email,password,emailVerified:true});
  const orgaResponse=await post(auth+'signInWithPassword?key=demo-key',{email,password,returnSecureToken:true});assert.equal(orgaResponse.status,200);
  const orga=await orgaResponse.json();
  await invoke('orgaUpdateSession',orga,{patch:{name:'TEST — 30 joueurs',capacity:30,hunterTarget:6,status:'preparation'}});
  const pdf=await invoke('orgaPrintQr',orga,{format:'player-pdf',sessionId:'SESSION_001'});
  assert.equal(pdf.count,30);assert.equal(Buffer.from(pdf.pdf,'base64').subarray(0,5).toString(),'%PDF-');
  if(process.env.WANTED_TEST_PDF)writeFileSync(process.env.WANTED_TEST_PDF,Buffer.from(pdf.pdf,'base64'));
  const actors=await Promise.all(Array.from({length:30},signup));
  await rejects(invoke('claimCharacter',actors[0],{token:token(1)}),'FAILED_PRECONDITION');
  await invoke('orgaUpdateSession',orga,{patch:{status:'open'}});
  const burst=await Promise.allSettled(actors.map((a,i)=>invoke('claimCharacter',a,{token:token(i+1)})));
  stats.firstAttempt=burst.filter(r=>r.status==='fulfilled').length;
  stats.joinErrors=burst.filter(r=>r.status==='rejected').map(r=>({code:r.reason.code,message:r.reason.message}));
  // Aucune reprise silencieuse : le départ simultané doit réussir intégralement.
  assert.equal(stats.firstAttempt,30,JSON.stringify(stats.joinErrors));
  const people=burst.map((r,i)=>({...actors[i],...r.value.player,cardToken:token(i+1)}));
  const hunters=people.filter(p=>p.role==='hunter'),bandits=people.filter(p=>p.role==='bandit');
  assert.equal(hunters.length,6);assert.equal(bandits.length,24);
  const counters=(await read('sessions/SESSION_001')).counters;
  assert.equal(counters.joined,30);assert.deepEqual(Object.values(counters.gangs).sort(),[6,6,6,6]);
  assert.equal((await db.collection('characterClaims').get()).size,30);
  for(const p of people)assert.equal((await invoke('claimCharacter',p,{token:p.cardToken})).alreadyClaimed,true);
  const extra=await signup();
  await rejects(invoke('claimCharacter',extra,{token:token(31)}),'RESOURCE_EXHAUSTED');
  await rejects(invoke('claimCharacter',extra,{token:token(1)}),'ALREADY_EXISTS');
  await rejects(invoke('orgaPrintQr',bandits[0],{format:'player-pdf',sessionId:'SESSION_001'}),'PERMISSION_DENIED');
  console.log('30 inscriptions simultanées et 30 reconnexions validées.');
  let created=0;
  const identity=p=>({nickname:p.nickname,cardToken:p.cardToken});
  async function mission(owner,pool,infiltrator=null,correct=true,help=false){
   const {missionId}=await invoke('requestMission',owner);
   const m=await read('missions/'+missionId);
   const partners=infiltrator?[infiltrator,...pool.filter(p=>p.uid!==owner.uid).slice(0,m.requiredAccomplices-1)]:pool.filter(p=>p.uid!==owner.uid).slice(0,m.requiredAccomplices);
   assert.equal(partners.length,m.requiredAccomplices);
   await rejects(invoke('resolveMission',owner),'FAILED_PRECONDITION');
   for(const p of partners){const data={missionId,cardToken:p.cardToken};await invoke('confirmRecruitment',owner,data);}
   if(infiltrator) await invoke('infiltration',infiltrator,{missionId,action:help?'help':'sabotage'});
   const scanners=[owner,...partners.filter(p=>p.role==='bandit')];
   for(const [i,obj]of [...m.items,...m.places].entries()){
    const result=await invoke('scanGameToken',scanners[i%scanners.length],{token:physical.get(obj.id)});assert.equal(result.alreadyValidated,false);stats.scans++;
   }
   assert.equal((await invoke('scanGameToken',owner,{token:physical.get(m.items[0].id)})).alreadyValidated,true);
   const result=await invoke('resolveMission',owner);
   if(!infiltrator || help){assert.equal(result.status,'success');created+=result.shareEach*(partners.length+1);stats.missions++;}
   else {
    assert.equal(result.status,'sabotaged');
    const accused=correct?infiltrator:partners.find(p=>p.role==='bandit');
    assert.ok(accused,'Un innocent est requis pour la mauvaise accusation');
    const verdict=await invoke('accuseSaboteur',owner,{missionId,nickname:accused.nickname});assert.equal(verdict.correct,correct);
    created+=correct?m.sharePerPerson*.5*scanners.length:m.sharePerPerson;stats.sabotages++;
   }
   await rejects(invoke('resolveMission',owner),'FAILED_PRECONDITION');
  }
  // Six coups se déroulent en parallèle, avec des équipes distinctes.
  await Promise.all(Array.from({length:6},(_,i)=>mission(bandits[i*4],bandits.slice(i*4,i*4+4))));
  // Chaque bandit porte ensuite au moins un coup, en progressant avec ses gains.
  for(let i=0;i<24;i++)if(i%4)await mission(bandits[i],bandits);
  console.log('24 missions réussies, dont six en parallèle.');
  async function playDuel(first,second,id,firstMove,secondMove,round){
   await Promise.all([invoke('chooseDuelMove',first,{duelId:id,move:firstMove,round}),invoke('chooseDuelMove',second,{duelId:id,move:secondMove,round})]);
  }
  for(let i=0;i<12;i++){
   const hunter=hunters[i%6],bandit=bandits[i];
   const mid=i===0?(await invoke('requestMission',bandit)).missionId:null;
   if(mid) await invoke('confirmRecruitment',bandit,{missionId:mid,cardToken:hunter.cardToken});
   await invoke('prepareCapture',hunter,identity(bandit));
   const {duelId}=await invoke('confirmCapture',hunter,identity(bandit));
   if(mid){
    const during=await read('missions/'+mid);
    assert.equal(during.departure.revealed,true);assert.equal(during.participants.length,1);
    assert.equal((await read('players/'+hunter.uid)).huntCount,1);
    stats.captureDuringMission=true;
   }
   await invoke('readyDuel',hunter,{duelId});await invoke('readyDuel',bandit,{duelId});
   if(i<6){await playDuel(hunter,bandit,duelId,'shoot','feint',1);stats.captures++;}
   else{await playDuel(hunter,bandit,duelId,'shoot','dodge',1);await playDuel(hunter,bandit,duelId,'shoot','dodge',2);created+=15;stats.escapes++;}
   assert.equal((await read('duels/'+duelId)).status,'resolved');
   if(mid) await invoke('abandonMission',bandit,{missionId:mid});
  }
  for(let i=12;i<24;i+=2){
   const a=bandits[i],b=bandits[i+1];const {duelId}=await invoke('startBanditDuel',a,{cardToken:b.cardToken});
   await invoke('readyDuel',a,{duelId});await invoke('readyDuel',b,{duelId});
   await playDuel(a,b,duelId,'shoot','shoot',1);
   for(const round of [2,3])await playDuel(a,b,duelId,'shoot','feint',round);
   assert.equal((await read('duels/'+duelId)).status,'resolved');stats.saloonDuels++;
  }
  console.log('Six captures, six évasions et six duels de saloon validés.');
  // Les six chasseurs infiltrent un coup, trois sont démasqués.
  // Fixer à deux complices les modèles garantit un innocent pour chaque accusation.
  const batch=db.batch();for(const t of catalog.templates)batch.update(db.doc('missionTemplates/'+t.id),{accomplicesMin:2,accomplicesMax:2});await batch.commit();
  const beforeHelp=await read('players/'+hunters[0].uid);
  await mission(bandits[0],bandits,hunters[0],true,true);
  assert.ok((await read('players/'+hunters[0].uid)).hunterEarnings>beforeHelp.hunterEarnings);
  stats.paidInfiltration=true;
  for(let i=0;i<6;i++)await mission(bandits[i],bandits,hunters[i],i%2===0);
  const pending=await invoke('requestMission',bandits[0]);
  await invoke('orgaUpdateSession',orga,{patch:{status:'pause'}});
  await rejects(invoke('requestMission',bandits[1]),'FAILED_PRECONDITION');
  const paused=await read('missions/'+pending.missionId);
  await rejects(invoke('scanGameToken',bandits[0],{token:physical.get(paused.items[0].id)}),'FAILED_PRECONDITION');
  assert.equal((await read('missions/'+pending.missionId)).items[0].scanned,false);
  await invoke('orgaUpdateSession',orga,{patch:{status:'open'}});
  await invoke('abandonMission',bandits[0],{missionId:pending.missionId});
  const cancelled=await invoke('requestMission',bandits[0]);await invoke('orgaCancelMission',orga,{missionId:cancelled.missionId});
  await invoke('orgaSendAnnouncement',orga,{title:'Test 30',text:'Retour au saloon',active:true});
  assert.equal((await read('publicBoards/announcement')).text,'Retour au saloon');
  const players=(await db.collection('players').get()).docs.map(s=>s.data());
  assert.ok(players.every(p=>!p.activeMissionId&&!p.activeParticipationMissionId&&!p.activeDuelId));
  stats.bounty=players.reduce((s,p)=>s+p.bounty,0);stats.hunterEarnings=players.reduce((s,p)=>s+p.hunterEarnings,0);stats.moneyCreated=created;
  assert.equal(stats.bounty+stats.hunterEarnings,created,'Conservation de tous les dollars créés et transférés');
  assert.ok(players.every(p=>p.bounty>=0&&p.hunterEarnings>=0));
  const board=await read('publicBoards/gangs');
  for(const [id,score]of Object.entries(board.scores))assert.equal(score,players.filter(p=>p.gangId===id).reduce((s,p)=>s+p.bounty,0));
  assert.deepEqual((await invoke('refreshPublicBoards',bandits[0])).hunters,[]);
  const chronicle = await read('publicBoards/chronicle');
  assert.deepEqual(Object.keys(chronicle).sort(), ['captures','duels','escapes','lastEvent','missions','sabotages','sessionId','updatedAt']);
  for (const key of ['missions','sabotages','captures','escapes','duels'])
    assert.equal(chronicle[key],key === 'duels' ? stats.saloonDuels : stats[key],key);
  assert.equal(chronicle.lastEvent,'sabotages');
  const afterPdf=await invoke('orgaPrintQr',orga,{format:'player-pdf',sessionId:'SESSION_001'});assert.equal(afterPdf.count,30);
  await invoke('orgaUpdateSession',orga,{patch:{status:'ended'}});
  const final=await invoke('refreshPublicBoards',bandits[0]);assert.equal(final.hunters.length,6);
  assert.deepEqual(final.hunters.map(p=>p.hunterEarnings??p.earnings),[...final.hunters].sort((a,b)=>(b.hunterEarnings??b.earnings)-(a.hunterEarnings??a.earnings)).map(p=>p.hunterEarnings??p.earnings));
  await rejects(invoke('requestMission',bandits[0]),'FAILED_PRECONDITION');
  assert.equal((await read('players/'+bandits[0].uid)).bounty,players.find(p=>p.uid===bandits[0].uid).bounty);
  await invoke('orgaResetSession',orga,{confirm:'RESET',sessionId:'SESSION_001'});
  assert.equal((await read('publicBoards/chronicle')).missions,0);
  assert.equal((await read('publicBoards/chronicle')).lastEvent,null);
  assert.equal((await db.collection('players').get()).size,0);assert.equal((await read('sessions/SESSION_001')).status,'preparation');
  await invoke('orgaUpdateSession',orga,{patch:{status:'open'}});
  assert.equal((await invoke('claimCharacter',people[0],{token:people[0].cardToken})).player.bounty,0);
  stats.durationSeconds=Math.round((Date.now()-start)/1000);stats.result='passed';
  console.log('WANTED_30_REPORT '+JSON.stringify(stats));
  if(process.env.WANTED_TEST_REPORT)writeFileSync(process.env.WANTED_TEST_REPORT,JSON.stringify(stats,null,2)+'\n');
 }finally{if(server)await new Promise(r=>server.close(r));await closeTestApps();}
});
