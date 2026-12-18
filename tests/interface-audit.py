"""Audit des écrans rendus. Python et Playwright avec Chromium ou WebKit.
WANTED_BROWSER sélectionne chromium (défaut) ou webkit.

Toutes les requêtes sont interceptées. Les réponses Firebase et la panne éventuelle du
lecteur QR sont simulées, les fichiers HTML, CSS et JS sont ceux du projet.
Les assertions vérifient les parcours joueurs et organisateur.
"""
import base64
import re
import json
import mimetypes
import os
import shutil
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / "public"
SDK = """
export const initializeApp = () => ({});
export const getAuth = () => ({currentUser: window.user,authStateReady:async()=>{}});
export const signInAnonymously = async () => ({});
export const onAuthStateChanged = (auth, cb) => queueMicrotask(() => cb(window.user));
export class GoogleAuthProvider {setCustomParameters() {}}
export const setPersistence = async () => {};
export const browserLocalPersistence = {}, signOut = async () => {}, signInWithPopup = async () => {};
export const getFirestore = () => ({}), getFunctions = () => ({});
export const doc = (_, ...p) => p.join('/'), collection = (_, name) => name;
export const query = ref => ref, where = () => ({}), orderBy = where, limit = where, getDoc = where;
export const getDocFromServer = async path => ({exists:()=>!!window.documents[path], data:()=>window.documents[path]});
export function onSnapshot(path, ...args) {
  const cb = args.find(arg => typeof arg === "function");
  const update = () => {
    const data = window.documents[path];
    cb({metadata:{fromCache:!!window.simulateCache}, id: path.split('/').pop(), exists: () => data != null,
        data: () => data, docs: (Array.isArray(data) ? data : []).map(d => ({id:d.id, data:()=>d}))});
  };
  window.subscriptions.set(path, update);
  queueMicrotask(update);
  return () => window.subscriptions.delete(path);
}
export const httpsCallable = (_, name) => async (data) => {
  window.calls.push(name); window.requests.push({name, data});
  if (name === 'orgaPrintQr' && data?.format === 'player-pdf') return {data:{pdf:btoa('%PDF-1.7'),name:'Convoi',count:30}};
  if (name === 'orgaPrintQr') return {data:{html:'<!doctype html><h1>Planches de test</h1>'}};
  if (name === 'resolveMission') {
    if (window.disconnect) throw new Error("Connexion interrompue");
    return {data:{status:"sabotaged"}};
  }
  if (name === 'prepareRecruitment') return {data:{nickname:data.nickname}};
  if (name === 'claimCharacter' && data.preview && data.token==='QR_PERS_001') return {data:{nickname:"Mad Dog"}};
  if (name === 'scanGameToken' && window.disconnect) throw new Error("Connexion interrompue");
  if (name === 'claimCharacter') throw new Error('Cette carte est déjà utilisée.');
  return {data: {ok: true}};
};
"""


def route_local(route, missing_decoder=False):
    url = urlparse(route.request.url)
    # WebKit intercepte aussi les images et les documents Blob créés par la page.
    if url.scheme == "data" or (url.scheme == "blob" and urlparse(url.path).hostname == "wanted.test"):
        return route.continue_()
    if url.hostname == "www.gstatic.com" and url.path.startswith("/firebasejs/"):
        return route.fulfill(content_type="text/javascript", headers={"Access-Control-Allow-Origin": "*"}, body=SDK)
    if missing_decoder and url.path == "/vendor/jsqr-1.4.0.min.js":
        return route.abort()
    if url.hostname != "wanted.test":
        raise RuntimeError(f"Destination externe inattendue : {url.hostname}")
    path = (PUBLIC / (url.path.lstrip("/") or "index.html")).resolve()
    if not path.is_relative_to(PUBLIC) or not path.is_file():
        return route.fulfill(status=404, body="")
    route.fulfill(content_type=mimetypes.guess_type(path)[0] or "application/octet-stream", body=path.read_bytes())


def open_page(browser, docs, url="/", organizer=False, missing_decoder=False):
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, service_workers="block")
    context.route("**/*", lambda route: route_local(route, missing_decoder))
    init = "window.documents=" + json.dumps(docs) + "; window.calls=[];window.requests=[];window.subscriptions=new Map();"
    init += "window.user={uid:'audit', email:" + json.dumps("gkerckhofs@gmail.com" if organizer else "") + ", emailVerified:true, getIdToken:async()=>''};"
    context.add_init_script(init)
    page = context.new_page()
    page.goto("https://wanted.test" + url)
    return page


def emit(page, path, data):
    page.evaluate("([key,value])=>{window.documents[key]=value;window.subscriptions.get(key)?.()}", [path, data])


def audit(browser):
    results = {}
    page = open_page(browser, {}, missing_decoder=True)
    page.locator("#claimScanBtn").click()
    message = page.locator("#scannerMessage").inner_text()
    assert "Rechargez la page" in message and not page.locator("#qrFileInput").is_visible()
    results["Lecteur QR manquant"] = message
    page.context.close()

    page = open_page(browser, {})
    page.locator("#claimScanBtn").click()
    page.locator("#qrFileInput").set_input_files({
        "name": "carte.png", "mimeType": "image/png", "buffer": (PUBLIC.parent / "tests/support/player-qr.png").read_bytes()
    })
    page.wait_for_function("window.calls.includes('claimCharacter')")
    request = page.evaluate("window.requests.find(r=>r.name==='claimCharacter')")
    assert request["data"]["token"] == "QR_PERS_001"
    page.locator("#westernConfirmOk").wait_for()
    assert page.inner_text("#westernConfirmTitle")=="Mad Dog"
    assert len(page.evaluate("window.calls.filter(x=>x==='claimCharacter')"))==1
    page.click("#westernConfirmOk")
    page.wait_for_function("window.calls.filter(x=>x==='claimCharacter').length===2")
    results["Lecture photo avec le décodeur embarqué"] = request["name"]
    page.context.close()

    page = open_page(browser, {}, "/?p=carte-test")
    page.get_by_text("Cette carte est déjà utilisée.").wait_for()
    assert page.locator("#claimScanBtn").is_visible()
    assert "?" not in page.url
    page.locator("#claimScanBtn").click()
    assert page.locator("#scannerModal").is_visible()
    results["Carte initiale refusée"] = "Un nouveau scan est possible."
    page.context.close()

    # Même QR que la planche papier. Le navigateur traite l’image sans l’envoyer au serveur.
    sheet = (PUBLIC.parent / "functions/private/qr-print.html").read_text()
    fixtures = re.findall(r'<img src="data:image/png;base64,([^"]+)"><strong>(.*?)</strong><small>(.*?)</small>', sheet)
    assert len(fixtures)==20
    key_png = next(png for png,_,token in fixtures if token=="QR_OBJ_CLE")
    owner = {"uid":"audit","role":"bandit","sessionId":"session","activeMissionId":"m"}
    job = {"id":"m","ownerUid":"audit","status":"active","participants":[owner],"requiredAccomplices":0,
           "items":[{"name":"Clé","scanned":False}]}
    page = open_page(browser, {"sessions/session":{"status":"open"},"players/audit":owner,"missions/m":job})
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.evaluate("""() => {
        window.liveStops=0;
        Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
          getUserMedia: async opts=>{
            window.cameraOpts=opts;
            throw new DOMException('Denied','NotAllowedError');
          }
        }});
    }""")
    page.click("#nextAction")
    page.locator("#scannerMessage",has_text="refusé").wait_for()
    assert page.evaluate("window.cameraOpts.video.facingMode.ideal==='environment' && !window.cameraOpts.audio")
    assert not page.is_visible("#qrReader") and page.is_visible("#restartCamera")
    assert page.get_attribute("#cameraPhoto","capture")=="environment"
    page.set_input_files("#cameraPhoto", {"name":"cle.png","mimeType":"image/png","buffer":base64.b64decode(key_png)})
    page.wait_for_function("window.calls.includes('scanGameToken')")
    assert page.evaluate("window.requests.at(-1).data.token")=="QR_OBJ_CLE"
    for png, name, token in fixtures:
        page.click("#nextAction")
        page.locator("#restartCamera").wait_for()
        page.set_input_files("#qrFileInput",{"name":"qr.png","mimeType":"image/png","buffer":base64.b64decode(png)})
        page.locator("#scannerModal").wait_for(state="hidden")
        assert page.evaluate("window.requests.at(-1).data.token")==token, name
        page.click("#westernToastClose")
    page.evaluate("window.disconnect=true")
    page.click("#nextAction")
    page.fill("#manual input","A243BF")
    page.click("#manual button")
    page.locator("#westernToastTitle",has_text="CONNEXION PERDUE").wait_for()
    page.click("#westernToastClose")
    page.evaluate("window.disconnect=false")
    results["QR de mission"] = "20 images imprimées lues, dont la Clé, après refus de caméra."
    # Démarrage tardif, puis vidéo sans image. Une fermeture invalide toute ancienne requête.
    page.evaluate("""() => {
        window.fakeSource={getTracks:()=>[{stop(){window.liveStops++}}],getVideoTracks:()=>[{}]};
        const video=document.querySelector('#scanVideo');
        Object.defineProperty(video,'srcObject',{value:null,writable:true,configurable:true});
        video.play=async()=>{};
        navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>window.releaseCamera=resolve);
    }""")
    page.click("#nextAction")
    page.click("#closeScannerBtn")
    page.evaluate("window.releaseCamera(window.fakeSource)")
    page.wait_for_function("window.liveStops===1")
    page.evaluate("navigator.mediaDevices.getUserMedia=async()=>window.fakeSource")
    page.click("#nextAction")
    page.locator("#restartCamera").wait_for(timeout=9000)
    assert not page.is_visible("#qrReader") and page.evaluate("window.liveStops===2")
    page.click("#restartCamera")
    page.locator("#scanVideo").wait_for()
    assert page.evaluate("document.querySelector('#scanVideo').playsInline && document.querySelector('#scanVideo').muted")
    page.click("#closeScannerBtn")
    assert page.evaluate("window.liveStops===3 && window.calls.filter(c=>c==='scanGameToken').length===22")
    assert not errors,errors
    page.context.close()
    results["Caméra mobile"] = "Autorisation refusée, ouverture tardive, vidéo sans image et relance vérifiées."


    bandit = {"uid":"audit", "role":"bandit", "nickname":"Bandit test", "sessionId":"session"}
    hunter_board = {"sessionId":"session","entries":[{"nickname":"Chasseur test", "earnings":0}]}
    page = open_page(browser, {"players/audit":bandit, "publicBoards/hunters":hunter_board,
                               "sessions/session":{"status":"open"},
                               "config/gameplay":{"hunterStartScore":0, "banditDuelStake":0}})
    page.locator('[data-nav="wanted"]').click()
    def hunters_hidden():
        return (not page.locator('[data-hall="hunters"]').is_visible()
                and not page.evaluate("window.subscriptions.has('publicBoards/hunters')")
                and not page.locator("#hallHunterList").text_content())
    assert hunters_hidden()
    page.evaluate("window.simulateCache = true")
    emit(page, "sessions/session", {"status":"ended"})
    assert hunters_hidden()
    page.evaluate("window.simulateCache = false")
    emit(page, "sessions/session", {"status":"ended"})
    page.locator('[data-hall="hunters"]').click()
    assert "Chasseur test" in page.locator("#hallHunterList").inner_text()
    emit(page, "sessions/session", {"status":"open"})
    assert hunters_hidden()
    results["Palmarès chasseurs"] = "Secret en jeu, publié à la clôture confirmée, masqué à la réouverture."
    assert page.locator("#ruleBanditDuelStake").text_content() == "0"
    assert all(x == "0" for x in page.locator('[data-game-rule="hunterStartScore"]').all_text_contents())
    results["Réglages à zéro"] = "Prime et score de départ affichés à zéro."

    duel = {"type":"bandit", "status":"waiting", "player1Uid":"audit", "player2Uid":"autre", "winScore":2,
            "player1Nickname":"Bandit test", "player2Nickname":"Autre test", "readyUids":[], "round":1}
    for tab in ["wanted", "rules", "missions"]:
        page.locator(f'[data-nav="{tab}"]').click()
        duel_id = "duel-" + tab
        ref = "duels/" + duel_id
        emit(page, ref, duel)
        emit(page, "players/audit", {**bandit, "activeDuelId":duel_id})
        page.locator("#duelReadyBtn").click()
        active_duel = {**duel, "status":"active", "readyUids":["audit","autre"],"readyCount":2}
        emit(page, ref, active_duel)
        if tab == "rules":
            page.locator("#duelCountdown").wait_for()
            emit(page, "sessions/session", {"status":"pause"})
            assert not page.locator("#duelIntroModal").is_visible()
            assert not page.locator("#duelPanel").is_visible()
            assert page.locator('[data-nav="wanted"]').is_visible()
            emit(page, ref, active_duel)
            assert not page.locator("#duelPanel").is_visible()
            emit(page, "sessions/session", {"status":"open"})
            page.locator("#duelCountdown").wait_for()
        page.locator("#duelIntroModal").wait_for(state="hidden", timeout=10000)
        move = page.locator('#duelMoves [data-move="shoot"]')
        assert move.is_visible() and move.is_enabled()
        move.click()
        assert move.is_disabled()
        request = page.evaluate("window.requests.filter(r => r.name === 'chooseDuelMove').at(-1)")
        assert request["data"] == {"duelId":duel_id,"move":"shoot","round":1}
        emit(page, ref, {**active_duel, "round":2})
        assert move.is_enabled()
        if tab == "wanted":
            emit(page, "sessions/session", {"status":"ended"})
            emit(page, ref, {**active_duel, "round":2})
            assert not page.locator("#duelPanel").is_visible()
            assert page.locator('[data-nav="wanted"]').is_visible()
            page.locator('[data-hall="hunters"]').click()
            assert "Chasseur test" in page.locator("#hallHunterList").inner_text()
            emit(page, "sessions/session", {"status":"resetting"})
            assert hunters_hidden() and not page.locator("#duelPanel").is_visible()
        emit(page, "players/audit", bandit)
        emit(page, "sessions/session", {"status":"open"})
        assert page.locator(f'[data-nav="{tab}"]').is_visible() and not move.is_visible()
    results["Duel de saloon"] = "Trois onglets, décompte, verrou de double clic, envoi de la manche et retour à l’onglet initial."
    results["Fin, réinitialisation et pause pendant un duel"] = "La clôture libère le palmarès ; la réinitialisation le masque ; la pause annule le décompte et la reprise le relance."
    mission = {"id":"m", "title":"Test", "status":"sabotaged_pending_accusation", "ownerUid":"audit",
               "participants":[{"uid":"audit","nickname":"Porteur"},{"uid":"autre","nickname":"Complice"}]}
    emit(page, "missions/m", mission)
    emit(page, "players/audit", {**bandit,"activeMissionId":"m"})
    page.locator("#sabotagePanel").wait_for()
    assert not page.locator("#abandonMissionBtn").is_visible() and page.locator("#suspectButtons button").is_visible()
    results["Sabotage"] = "L’accusation est accessible et l’abandon est masqué."
    page.context.close()

    page = open_page(browser, {"players/audit":bandit, "sessions/session":{"status":"open"}})
    page.set_default_timeout(4500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    visible = page.is_visible
    def in_view(selector):
        return page.locator(selector).evaluate("""el=>{
          const b=el.getBoundingClientRect();
          return b.top>=0 && b.bottom<=innerHeight && b.left>=0 && b.right<=innerWidth &&
            el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        }""")
    emit(page,"publicBoards/journal",{"entries":[{"id":i+1,"title":"Objectif validé","atMs":i+1} for i in range(10)]})
    assert not visible("#roleBadge") and not visible("#journalList")
    for width,height in [(360,640),(390,844),(430,932)]:
        page.set_viewport_size({"width":width,"height":height})
        assert in_view("#requestMissionBtn")
    page.click("#privateCard summary")
    assert visible("#roleBadge")
    page.click('[data-nav="rules"]')
    page.click('[data-nav="missions"]')
    assert not visible("#roleBadge")
    emit(page,"sessions/session",{"status":"pause"})
    assert page.is_disabled("#requestMissionBtn") and "pause" in page.inner_text("#actionHint")
    emit(page,"sessions/session",{"status":"open"})
    emit(page,"config/gameplay",{"missionsEnabled":False})
    assert page.is_disabled("#requestMissionBtn")
    emit(page,"config/gameplay",{"missionsEnabled":True})
    page.click("#requestMissionBtn")
    assert page.evaluate("window.calls.includes('requestMission')")
    m = {**mission, "status":"active","participants":mission["participants"][:1],"requiredAccomplices":1,
         "sharePerPerson":10, "places":[{"name":"Banque","scanned":False}]}
    emit(page,"missions/m",m)
    emit(page,"players/audit",{**bandit,"activeMissionId":"m"})
    page.get_by_role("button",name="Recruter un complice").click()
    assert visible("#scannerModal") and not page.locator("#recruitNickname").count()
    page.fill("#manual input","ABCD1234")
    page.click("#manual button")
    page.wait_for_function("window.calls.includes('confirmRecruitment')")
    assert page.evaluate("window.requests.find(x=>x.name==='confirmRecruitment').data")=={"missionId":"m","cardToken":"CODE:ABCD1234"}
    page.click("#westernToastClose")
    m["participants"]=mission["participants"]
    emit(page,"missions/m",m)
    assert page.inner_text("#nextAction")=="Scanner le lieu"
    m["places"][0]["scanned"]=True
    emit(page,"missions/m",m)
    assert page.inner_text("#nextAction")=="Tenter le coup"
    page.evaluate("window.disconnect=true")
    page.click("#nextAction")
    page.click("#westernConfirmOk")
    page.locator("#westernToastTitle",has_text="NON CONFIRMÉ").wait_for()
    assert page.is_disabled("#resolveMissionBtn") and not visible("#duelResultModal")
    page.evaluate("window.disconnect=false")
    page.click("#nextAction")
    page.locator("#nextAction",has_text="Tenter le coup").wait_for()
    page.click("#nextAction")
    page.click("#westernConfirmOk")
    emit(page,"missions/m",mission)
    assert "neutral" in page.get_attribute("#westernToast","class") and not visible("#duelResultModal")
    assert page.inner_text("#nextAction")=="Choisir un suspect"
    page.click("#nextAction")
    assert in_view("#suspectButtons button")
    emit(page,"players/audit",{**bandit,"activeParticipationMissionId":"m","waitingForAccusation":"m"})
    assert page.is_disabled("#participationScanBtn") and not visible("#suspectButtons")
    emit(page,"players/audit",{**bandit,"role":"hunter"})
    page.click("#undercover summary")
    page.click("#captureForm button")
    assert visible("#captureError")
    emit(page,"config/gameplay",{"capturesEnabled":False})
    assert page.is_disabled("#captureNickname")
    emit(page,"config/gameplay",{"capturesEnabled":True})
    emit(page,"missions/m",{**m,"places":[{"name":"Banque","scanned":False}]})
    infiltrator={**bandit,"activeParticipationMissionId":"m","role":"hunter","phraseQ":"Le désert pardonne-t-il ?","huntCount":2}
    emit(page,"players/audit",infiltrator)
    assert visible("#missionPanel") and "Banque" in page.inner_text("#missionPlaces")
    assert not visible("#abandonMissionBtn") and not visible("#resolveMissionBtn")
    page.click("#privateCard summary")
    assert "désert" in page.inner_text("#cover") and not visible("#recognitionBlock")
    page.click("#privateCard summary")
    if not visible("#sabotage"): page.click("#undercover summary")
    assert "3 / 5" in page.inner_text("#huntCount")
    page.click("#sabotage")
    assert page.evaluate("window.requests.at(-1).data")=={"missionId":"m","action":"sabotage"}
    emit(page,"players/audit",{**infiltrator,"sabotageMission":"m","huntCount":5})
    assert page.is_disabled("#captureNickname") and not page.is_disabled("#leave")
    assert "Annuler" in page.inner_text("#sabotage")
    page.evaluate("Object.defineProperty(window,'localStorage',{get:()=>{throw new Error('Stockage refusé')}})")
    emit(page,"players/audit",bandit)
    assert visible("#requestMissionBtn")
    results["Infiltration"]="Fiche commune, phrase seule, choix privé, quota et stockage refusé."
    results["Commandes joueur"] = "Trois formats, confidentialité, pause, recrutement, capture, vérification après coupure et sabotage."

    for i,kind in enumerate(["MISSION_SUCCESS","SABOTAGE_LOSS","SALOON_DUEL_WIN","SALOON_DUEL_LOSS",
                             "SABOTEUR_CAUGHT","HUNTER_EXPOSED","SABOTAGE_WIN","CAPTURE_WIN","CAPTURE_FAIL","CAPTURE_LOSS","ESCAPE_WIN"]):
        notice={"type":kind,"at":10000+i,"text":"Verdict du test","resultAmount":0 if i==1 else 10}
        if i==3:
            notice.pop("resultAmount")
            notice["resultAmountText"]="-$10"
        if i==4:
            page.emulate_media(reduced_motion="reduce")
        record={**bandit,"lastNotice":notice}
        page.evaluate("window.simulateCache=true")
        emit(page,"players/audit",record)
        assert not visible("#duelResultModal")
        page.evaluate("window.simulateCache=false")
        emit(page,"players/audit",record)
        page.locator("#verdictArt svg").wait_for()
        assert page.inner_text("#duelResultAmount")==("0 $" if i==1 else "-$10" if i==3 else "+10 $")
        if i==4:
            assert not page.evaluate("document.querySelector('#verdictArt').getAnimations({subtree:true}).length")
        for width,height in [(360,640),(844,390),(640,360)]:
            page.set_viewport_size({"width":width,"height":height})
            assert in_view("#duelResultClose"), (width,kind)
        page.click("#duelResultClose")
        emit(page,"players/audit",record)
        assert not visible("#duelResultModal")
    emit(page,"sessions/session",{"status":"ended"})
    assert visible("#screenWanted") and not visible("#nextAction")
    assert not errors,errors
    results["Verdicts"] = "Onze issues, montants, cache, non-répétition, mouvement réduit et bouton accessible en paysage."
    page.context.close()

    page = open_page(browser, {"config/activeSession":{"sessionId":"session"}, "sessions/session":{"status":"open"},
                               "duels":[{"id":"duel-test", **duel, "readyCount":1}]}, "/orga.html", organizer=True)
    page.locator("#dashboard").wait_for()
    results["Duel en attente 1/2, tableau organisateur"] = {
        "compteur":page.locator("#kpiDuels").inner_text(), "ligne":page.locator("#liveDuels").inner_text()
    }
    page.locator('[data-tab="settings"]').click()
    page.locator('#sessionForm [name="name"]').fill("Titre en cours de saisie")
    emit(page, "sessions/session", {"status": "open", "name": "Nom actuel", "counters": {"joined": 1}})
    results["Paramètres non enregistrés pendant une inscription"] = page.locator('#sessionForm [name="name"]').input_value()
    errors, dialogs = [], []
    page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.dismiss()))
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    emit(page, "players", [{"id": "p1", "nickname": "Devil's Cut", "role": "bandit"}])
    page.locator('[data-tab="players"]').click()
    page.get_by_role("button", name="Gérer", exact=True).click()
    page.get_by_role("button", name="Réinitialiser le joueur").click()
    page.locator("#closePlayer").click()
    results["Réinitialiser la carte Devil's Cut"] = {"erreurs": errors, "appels": page.evaluate("window.calls")}
    assert results["Duel en attente 1/2, tableau organisateur"]["compteur"] == "1"
    assert results["Paramètres non enregistrés pendant une inscription"] == "Titre en cours de saisie"
    assert errors == [] and dialogs
    page.locator('[data-tab="content"]').click()
    with page.context.expect_page() as popup:
        page.locator("#printQrBtn").click()
    popup.value.get_by_role("heading", name="Planches de test").wait_for(timeout=10000)
    assert page.evaluate("window.calls.includes('orgaPrintQr')")
    assert popup.value.url.startswith("blob:")
    results["Planches QR organisateur"] = "La planche reçue s’ouvre dans un onglet séparé."
    page.context.close()
    page = open_page(browser, {"config/activeSession":{"sessionId":"session"},
        "sessions/session":{"status":"ended","capacity":20,"hunterTarget":4,"activeGangIds":["coyotes"]},
        "config/gameplay":{"escapeBonus":15}}, "/orga.html", organizer=True)
    page.locator('[data-tab="settings"]').click()
    assert page.locator("#tab-live [data-status]").count() == 3
    assert page.locator("#tab-settings #newSessionBtn").count() == 1
    for width in [390,1280]:
        page.set_viewport_size({"width":width,"height":900})
        assert page.locator("#tab-settings").evaluate("(e)=>e.scrollWidth<=e.clientWidth")
    page.locator('[name="capacity"]').fill("30")
    page.locator('[data-group="Captures et classement"] summary').click()
    page.locator('[data-g="escapeBonus"]').fill("7")
    page.on("dialog", lambda dialog: dialog.accept())
    page.locator("#newSessionBtn").click()
    page.wait_for_function("window.requests.some(r=>r.name==='orgaResetSession')")
    sent = page.evaluate("window.requests.find(r=>r.name==='orgaResetSession').data")
    assert sent["sessionSettings"]["capacity"] == 30 and sent["gameplaySettings"]["escapeBonus"] == 7
    emit(page, "sessions/session", {"status":"preparation","name":"Convoi","capacity":30,"hunterTarget":4})
    with page.expect_download() as downloaded:
        page.locator("#playerCardsPdf").click()
    assert downloaded.value.suggested_filename == "WANTED-Convoi-30-cartes.pdf"
    page.locator('[data-tab="content"]').click()
    with page.expect_download() as downloaded:
        page.locator("#contentPlayerCardsPdf").click()
    assert downloaded.value.suggested_filename == "WANTED-Convoi-30-cartes.pdf"
    emit(page, "sessions/session", {"status":"ended","capacity":30})
    assert page.locator("#contentPlayerCardsPdf").is_disabled()
    results["Configuration et cartes PDF"] = "Réglages saisis après clôture, création, téléchargement et affichage bureau/mobile."
    page.context.close()
    # Les contrôles restent cohérents même quand les abonnements arrivent dans le désordre.
    page = open_page(browser, {"config/activeSession":{"sessionId":"session"},
        "sessions/session":{"status":"pause","capacity":30,"activeGangIds":["coyotes","vultures"]},
        "gangs":[{"id":"coyotes","name":"Coyotes"},{"id":"vultures","name":"Vultures"}],
        "players":[{"id":"p1","nickname":"Mad Dog","role":"hunter","hunterEarnings":20}],
        "items":[{"id":"sac","name":"Sac","qrToken":"QR_OBJ_001","category":"goods"}]},
        "/orga.html", organizer=True)
    assert page.locator('[data-status="open"]').inner_text().lower()=="reprendre"
    assert page.locator('[data-status="pause"]').is_disabled()
    page.locator('[data-status="open"]').click()
    assert page.evaluate('window.requests.at(-1).data.patch.status')=="open"
    emit(page,"sessions/session",{"status":"open","capacity":30,"activeGangIds":["coyotes","vultures"]})
    page.locator('[data-go="players"][data-role=hunter]').click()
    page.locator('[data-uid="p1"]').click()
    page.locator('#playerForm [name=role]').select_option('bandit')
    page.locator('#playerForm [name=gangId]').select_option('vultures')
    page.locator('#playerForm [name=bounty]').fill("35")
    page.locator('#playerForm button[type=submit]').click()
    assert page.evaluate('window.requests.at(-1).data')=={"uid":"p1","patch":{"role":"bandit","gangId":"vultures","bounty":35}}
    page.locator('[data-tab=content]').click()
    page.locator('#contentEditors summary').click()
    page.locator('[data-f=name]').first.fill("Sac d’or")
    page.locator('[data-content=places]').click()
    page.locator('[data-content=items]').click()
    assert page.locator('#contentEditors [data-f=name]').input_value()=="Sac d’or"
    emit(page,"sessions/session",{"status":"ended"})
    page.locator('[data-content=gangs]').click()
    assert page.locator('#contentEditors button:enabled').count()==0
    assert page.locator('[data-status]:enabled').count()==0
    assert page.locator('#openScreen').get_attribute('href')=='/projection'
    results["Régie"] = "Reprise, modification du rôle et de la bande, brouillons et clôture validés."
    page.context.close()

    session={"name":"Test","capacity":30,"status":"open","counters":{"joined":30}}
    page=open_page(browser,{"config/activeSession":{"sessionId":"session"},"sessions/session":session,
        "publicBoards/mostWanted":{"sessionId":"session","entries":[{"nickname":"Kid","bounty":65}]},
        "publicBoards/chronicle":{"sessionId":"session","missions":4,"lastEvent":"missions"},
        "publicBoards/gangs":{"sessionId":"session","gangs":[{"id":"a","name":"Bleus"},{"id":"b","name":"Rouges"}],"scores":{"a":7,"b":12}},
        "publicBoards/hunters":{"sessionId":"session","entries":[{"nickname":"Nom secret","earnings":2}]}},
        "/projection.html")
    page.locator("#ranking").get_by_text("Kid", exact=True).wait_for()
    assert page.evaluate('Array.from(window.subscriptions.keys()).every(p=>p==="config/activeSession"||p==="sessions/session"||["gangs","mostWanted","chronicle","announcement"].includes(p.split("publicBoards/")[1]))')
    assert page.locator("#standings li").first.locator(".name").inner_text()=="Rouges"
    emit(page,"publicBoards/gangs",{"sessionId":"session","gangs":[{"id":"a","name":"Bleus"},{"id":"b","name":"Rouges"}],"scores":{"a":20,"b":12}})
    assert page.locator("#standings li").first.locator(".name").inner_text()=="Bleus"
    emit(page,"publicBoards/announcement",{"sessionId":"session","active":True,"title":"Gazette","text":"Au saloon !"})
    assert page.locator("#news").inner_text()=="Au saloon !"
    for width,height in [(1280,720),(1920,1080),(1024,768)]:
        page.set_viewport_size({"width":width,"height":height})
        assert page.evaluate('document.body.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight+1')
    emit(page,"sessions/session",{**session,"status":"pause"})
    assert not page.evaluate('window.subscriptions.has("publicBoards/hunters")')
    emit(page,"publicBoards/mostWanted",{"sessionId":"session","entries":[]})
    emit(page,"sessions/session",{**session,"status":"ended"})
    page.locator("#ranking").get_by_text("Nom secret").wait_for()
    emit(page,"sessions/session",{**session,"status":"resetting"})
    assert "Nom secret" not in page.locator('body').inner_text() and "Au saloon !" not in page.locator('body').inner_text()
    assert not page.evaluate('window.subscriptions.has("publicBoards/hunters")')
    results["Grand écran"] = "Classement, annonce et confidentialité des chasseurs en direct, en pause, à la clôture et à la remise à zéro."
    page.context.close()
    return results


if __name__ == "__main__":
    with sync_playwright() as pw:
        engine = os.environ.get("WANTED_BROWSER", "chromium")
        if engine == "webkit":
            browser = pw.webkit.launch(executable_path=os.environ.get("WEBKIT_BIN"))
        elif engine == "chromium":
            browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_BIN") or shutil.which("chromium"))
        else:
            raise ValueError(f"Moteur non pris en charge : {engine}")
        try:
            print(json.dumps(audit(browser), ensure_ascii=False, indent=2))
        finally:
            browser.close()
