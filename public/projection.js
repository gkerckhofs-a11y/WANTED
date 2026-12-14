import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";
import { firebaseConfig } from "/firebase-config.js";
import { createDisplay } from "./projection-view.js?v=0850";

// L’écran fonctionne sur une deuxième machine sans ouvrir le compte organisateur.
const app = initializeApp(firebaseConfig, "projection");
const db = getFirestore(app),
  auth = getAuth(app);
const display = createDisplay();
let id,
  session,
  boards = {},
  stopSession,
  stopBoards = [],
  stopHunters,
  generation = 0;
let failed = false;
const cached = new Set();
function render() {
  if (failed) return;
  const offline = cached.size > 0 || !navigator.onLine;
  display({ session, ...boards, offline, hunters: offline ? undefined : boards.hunters });
}
function fail() {
  failed = true;
  display({
    error: "Le télégraphe est indisponible. Vérifiez la connexion puis relancez l’écran.",
    offline: true,
  });
  document.getElementById("controls").classList.remove("quiet");
}
function clearBoards() {
  generation++;
  stopBoards.splice(0).forEach((stop) => stop());
  stopHunters?.();
  stopHunters = null;
  boards = {};
  for (const name of [...cached]) if (name !== "session" && name !== "pointer") cached.delete(name);
}
function watchBoard(name) {
  const version = generation;
  return onSnapshot(
    doc(db, "publicBoards", name),
    { includeMetadataChanges: true },
    (snap) => {
      if (version !== generation || (name === "hunters" && session?.status !== "ended")) return;
      if (snap.metadata.fromCache) {
        cached.add(name);
        render();
        return;
      }
      cached.delete(name);
      const value = snap.data();
      boards[name] = value?.sessionId === id ? value : undefined;
      render();
    },
    () => {
      if (version !== generation) return;
      if (name === "hunters") {
        delete boards.hunters;
        render();
        return;
      }
      fail();
    },
  );
}
function changeSession(next) {
  stopSession?.();
  clearBoards();
  session = undefined;
  id = next;
  cached.delete("session");
  render();
  if (!id) return;
  stopSession = onSnapshot(
    doc(db, "sessions", id),
    { includeMetadataChanges: true },
    (snap) => {
      if (next !== id) return;
      if (snap.metadata.fromCache) {
        cached.add("session");
        render();
        return;
      }
      cached.delete("session");
      const previous = session;
      session = snap.data();
      if (!session || session.status === "resetting" || session.resetVersion !== previous?.resetVersion)
        clearBoards();
      if (session && session.status !== "resetting" && !stopBoards.length) {
        stopBoards = ["gangs", "mostWanted", "announcement", "chronicle"].map(watchBoard);
      }
      if (session?.status === "ended") {
        if (!stopHunters) stopHunters = watchBoard("hunters");
      } else {
        stopHunters?.();
        stopHunters = null;
        delete boards.hunters;
        cached.delete("hunters");
      }
      render();
    },
    fail,
  );
}
window.addEventListener("offline", render);
window.addEventListener("online", render);
try {
  await auth.authStateReady();
  if (!auth.currentUser) await signInAnonymously(auth);
  onSnapshot(
    doc(db, "config", "activeSession"),
    { includeMetadataChanges: true },
    (snap) => {
      if (snap.metadata.fromCache) {
        cached.add("pointer");
        render();
        return;
      }
      cached.delete("pointer");
      const next = snap.data()?.sessionId;
      if (next !== id) changeSession(next);
      else render();
    },
    fail,
  );
} catch {
  fail();
}
