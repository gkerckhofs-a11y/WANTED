// Caméra et décodage locaux. Le jeu reste seul responsable de la validation du QR.
const $ = id => document.getElementById(id);
const video = $("scanVideo");
const retry = $("restartCamera");
const message = $("scannerMessage");
const canvas = document.createElement("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });
let generation = 0;
let stream, timer, watchdog, deliver;
const stopTracks = source => source?.getTracks().forEach(track => track.stop());

function stop() {
  ++generation;
  clearTimeout(timer);
  clearTimeout(watchdog); watchdog=null;
  if (stream) {
    for (const track of stream.getTracks()) track.onended = null;
    stopTracks(stream);
    stream = null;
  }
  video.pause();
  video.srcObject = null;
  $("qrReader").hidden = true;
}

function fallback(text) {
  stop();
  if (/noire|indisponible|refusé|ne répond|Pas d.image/.test(text))
    document.dispatchEvent(new CustomEvent("camera-incident",{detail:text.includes("noire")?"black":"camera"}));
  message.textContent = text;
  retry.hidden = false;
}

function decode(source, width, height, limit, crop = 1) {
  const scale = Math.min(1, limit / (Math.max(width,height) * crop));
  const w = canvas.width = Math.max(1, Math.round(width * crop * scale));
  const h = canvas.height = Math.max(1, Math.round(height * crop * scale));
  context.drawImage(source, width*(1-crop)/2, height*(1-crop)/2,
    width*crop, height*crop, 0, 0, w, h);
  return window.jsQR(context.getImageData(0,0,w,h).data, w, h,
    { inversionAttempts: "dontInvert" })?.data;
}

function accept(value, id) {
  if (id !== generation || !deliver) return;
  const callback = deliver;
  deliver = null;
  stop();
  callback(value);
}

function watchFrames(id) {
  let darkSince = null;
  let lastTime = -1;
  let frames = 0;
  let lastChange = performance.now();
  function read() {
    if (id !== generation) return;
    if (video.readyState >= 2 && video.videoWidth && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      lastChange = performance.now();
      if (!frames) {
        clearTimeout(watchdog);
        retry.hidden = false;
        message.textContent = "Cadrez un seul QR en entier. Reculez un peu si l’image est floue.";
      }
      try {
        // Alterner vue complète et centre agrandi pour les petits QR.
        ++frames;
        const text = decode(video,video.videoWidth,video.videoHeight,
          frames % 3 ? 720 : 1024, frames % 3 === 2 ? 0.65 : 1);
        if (text) return accept(text,id);
        if (frames % 3 === 0) {
          const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
          let lit=false;
          for(let i=0;i<pixels.length;i+=4*199){
            if (pixels[i]+pixels[i+1]+pixels[i+2]>75) { lit=true; break; }
          }
          darkSince=lit?null:(darkSince??performance.now());
          if (darkSince!==null && performance.now()-darkSince>2800)
            return fallback("Image noire. Vérifiez l’objectif ou prenez une photo du QR.");
        }
      } catch {
        return fallback("Lecture vidéo indisponible. Prenez une photo du QR.");
      }
    }
    if (performance.now() - lastChange > 4500) {
      return fallback("La caméra ne répond plus. Relancez-la ou prenez une photo du QR.");
    }
    timer = setTimeout(read, 140);
  }
  read();
}

async function start() {
  if (!deliver) return;
  stop();
  const id = generation;
  retry.hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    return fallback("Caméra indisponible dans ce navigateur. Prenez une photo du QR ci-dessous.");
  }
  message.textContent = "Autorisez l’accès à la caméra. Vous pouvez aussi prendre une photo.";
  watchdog = setTimeout(() => {
    if (id === generation) fallback("Caméra en attente. Vérifiez son autorisation ou prenez une photo.");
  }, 15000);
  try {
    let source;
    try {
      source = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: {ideal:"environment"}, width:{ideal:1280}, height:{ideal:720} }
      });
    } catch (error) {
      if (id !== generation || !["OverconstrainedError","NotFoundError","TypeError"].includes(error.name)) throw error;
      source = await navigator.mediaDevices.getUserMedia({ audio:false, video:true });
    }
    if (id !== generation) return stopTracks(source);
    stream = source;
    const track = source.getVideoTracks()[0];
    if (!track) return fallback("Aucune caméra disponible. Prenez une photo du QR.");
    track.onended = () => {
      if (id === generation) fallback("Caméra interrompue. Relancez-la pour continuer.");
    };
    video.muted = true;
    video.playsInline = true;
    $("qrReader").hidden = false;
    video.srcObject = source;
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (id === generation) fallback("Pas d’image. Relancez la caméra ou prenez une photo du QR.");
    },5000);
    await video.play();
    if (id === generation) watchFrames(id);
  } catch (error) {
    if (id !== generation) return;
    const denied = ["NotAllowedError","SecurityError"].includes(error.name);
    fallback(denied ?
      "Accès caméra refusé. Autorisez l’appareil photo dans les réglages du site, puis relancez. La photo reste disponible." :
      "Caméra indisponible. Fermez les autres applications qui l’utilisent ou prenez une photo du QR.");
  }
}

async function readFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file || !deliver) return;
  stop();
  const id = generation;
  retry.hidden = true;
  message.textContent = "Lecture de la photo…";
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve,reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    if (id !== generation) return;
    for (const [limit, crop] of [[1200,1],[720,1],[1300,0.65],[480,1]]) {
      const text = decode(image,image.naturalWidth,image.naturalHeight,limit,crop);
      if (text) return accept(text,id);
    }
    fallback("Aucun QR lisible. Reprenez une photo nette, avec le contour blanc complet.");
  } catch {
    if (id === generation) fallback("Photo illisible. Reprenez une photo ou choisissez une image JPEG ou PNG.");
  } finally {
    URL.revokeObjectURL(url);
    if (generation === id || !deliver) canvas.width = canvas.height = 1;
  }
}

export function startReader(callback) {
  if (!window.jsQR || !context) {
    $("photoActions").hidden = retry.hidden = true;
    message.textContent = "Le lecteur QR n’a pas pu se charger. Rechargez la page pour réessayer.";
    return;
  }
  deliver = callback;
  $("photoActions").hidden = false;
  start();
}

export function stopReader() {
  deliver = null;
  stop();
  canvas.width = canvas.height = 1;
  $("cameraPhoto").value = $("qrFileInput").value = "";
}

retry.addEventListener("click",start);
for (const input of [$("cameraPhoto"),$("qrFileInput")]) {
  input.addEventListener("click", () => {
    if (deliver) fallback("Sélectionnez une photo ou relancez la caméra.");
  });
  input.addEventListener("change",readFile);
}
function suspend() {
  if (deliver && (stream || watchdog)) {
    fallback("Caméra interrompue. Relancez-la pour continuer.");
  }
}
document.addEventListener("visibilitychange",()=>{ if (document.hidden) suspend(); });
window.addEventListener("pagehide",suspend);

