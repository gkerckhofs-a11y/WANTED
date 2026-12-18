const $ = (id) => document.getElementById(id);
const phases = {
  open: "En direct",
  pause: "Partie en pause",
  preparation: "Préparation",
  ended: "Palmarès final",
  resetting: "Nouvelle partie",
};
const dispatches = {
  missions: "Un coup réussi ! Les hors-la-loi se partagent le butin.",
  sabotages: "Un coup a été saboté à Hot Spring !",
  duels: "Un duel vient de se régler au saloon.",
  captures: "Un hors-la-loi a été capturé ! La prime a été encaissée.",
  escapes: "Un hors-la-loi a filé entre les doigts de la justice !",
};
const tones = { rattlesnakes: "#eaba56", coyotes: "#fa8868", scorpions: "#8bc3a1", vultures: "#8ab6ea" };
const money = (value) => Number(value || 0).toLocaleString("fr-BE", { maximumFractionDigits: 2 }) + " $";
function element(tag, style, text) {
  const node = document.createElement(tag);
  node.className = style;
  if (text !== undefined) node.textContent = text;
  return node;
}
function ranked(entries, key) {
  let rank = 0;
  return [...entries]
    .sort((a, b) => b[key] - a[key])
    .map((row, i, rows) => {
      if (!i || row[key] !== rows[i - 1][key]) rank = i + 1;
      return { ...row, rank };
    });
}
function renderBands(data, activeIds) {
  const bands = ranked(
    (data.gangs || [])
      .filter((g) => !activeIds?.length || activeIds.includes(g.id))
      .map((g) => ({ ...g, score: Number(data.scores?.[g.id] || 0) })),
    "score",
  );
  const total = bands.reduce((sum, g) => sum + g.score, 0);
  $("total").replaceChildren("Primes cumulées", element("b", "", money(total)));
  const list = $("standings"),
    old = new Map([...list.children].map((node) => [node.dataset.id, node]));
  if (!bands.length) list.replaceChildren(element("li", "empty", "Les bandes se rassemblent…"));
  else {
    list.querySelector(".empty")?.remove();
    bands.forEach((g, i) => {
      let row = old.get(g.id);
      if (!row) {
        row = element("li", "band");
        row.dataset.id = g.id;
        row.innerHTML =
          '<span class="order"></span><div class="track"><div class="line"><span class="name"></span><span class="amount"></span></div><div class="rail"><i></i></div></div>';
      }
      old.delete(g.id);
      row.style.setProperty("--tone", tones[g.id] || "#f6ca83");
      row.style.setProperty("--progress", (100 * g.score) / Math.max(1, bands[0].score) + "%");
      row.querySelector(".order").textContent = g.score ? g.rank : "–";
      row.querySelector(".name").textContent = g.name;
      const score = row.querySelector(".amount");
      if (score.textContent && score.textContent !== money(g.score)) {
        score.classList.remove("fresh");
        requestAnimationFrame(() => score.classList.add("fresh"));
      }
      score.textContent = money(g.score);
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
    });
    old.forEach((node) => node.remove());
  }
}
function chunks(text, limit) {
  const pages = [];
  let line = "";
  for (const word of text.trim().split(/\s+/u)) {
    const parts = Array.from(word);
    if (line && line.length + word.length + 1 > limit) {
      pages.push(line);
      line = "";
    }
    while (parts.length > limit) pages.push(parts.splice(0, limit).join(""));
    line = [line, parts.join("")].filter(Boolean).join(" ");
  }
  if (line) pages.push(line);
  return pages;
}
export function createDisplay() {
  let data = {},
    lastBoard = "",
    lastNews = "",
    page = 0,
    message = 0,
    slides = [],
    bulletins = [];
  let rankingTimer, newsTimer;
  function showRanking() {
    const slide = slides[page];
    if (!slide) return;
    $("rankingTitle").textContent = slide.hunters ? "Chasseurs" : "Most Wanted";
    $("rewardTitle").textContent = slide.hunters
      ? "Gains des chasseurs de primes"
      : "Les plus grosses primes";
    const list = $("ranking");
    list.replaceChildren(
      ...slide.rows.map((row) => {
        const li = element("li", "");
        li.append(
          element("span", "num", row.rank),
          element("span", "name", row.nickname),
          element("span", "reward", money(row[slide.key])),
        );
        return li;
      }),
    );
    if (!slide.rows.length)
      list.append(
        element(
          "li",
          "empty",
          data.session?.status === "ended"
            ? "Aucune prime en jeu."
            : "La première prime est encore à décrocher.",
        ),
      );
    $("rankingPage").textContent = slides.length > 1 ? page + 1 + " / " + slides.length : "✦";
  }
  function showNews() {
    $("news").textContent = bulletins[message] || "";
    const text = $("news");
    text.style.fontSize = "";
    let size = parseFloat(getComputedStyle(text).fontSize);
    while (text.scrollHeight > text.clientHeight + 1 && size > 12) {
      size -= 1;
      text.style.fontSize = size + "px";
    }
  }
  function news(label, lines) {
    const key = JSON.stringify([label, lines]);
    if (key === lastNews) return;
    lastNews = key;
    bulletins = lines;
    message = 0;
    $("newsTitle").textContent = label;
    clearInterval(newsTimer);
    showNews();
    if (lines.length > 1)
      newsTimer = setInterval(() => {
        message = (message + 1) % lines.length;
        showNews();
      }, 7500);
  }
  function render(next) {
    data = next;
    const {
      session = {},
      gangs = {},
      mostWanted = {},
      hunters = {},
      chronicle = {},
      announcement = {},
    } = data;
    const phase = session.status,
      final = phase === "ended" && !data.offline;
    $("stage").dataset.phase = phase || "connecting";
    $("stage").classList.toggle("offline", !!data.offline);
    $("phase").textContent = data.offline ? "Connexion interrompue" : phases[phase] || "Connexion…";
    $("sessionName").textContent = session.name || "Hot Spring";
    $("attendance").textContent = session.capacity
      ? Number(session.counters?.joined || 0) + " / " + session.capacity + " joueurs"
      : "";
    renderBands(gangs, session.activeGangIds);
    const stats = [
      ["Coups réussis", chronicle.missions],
      [
        "Duels",
        Number(chronicle.duels || 0) + Number(chronicle.captures || 0) + Number(chronicle.escapes || 0),
      ],
      ["Captures", chronicle.captures],
    ];
    $("stats").replaceChildren(
      ...stats.map(([label, count]) => {
        const node = element("div", "stat");
        node.append(element("b", "", count || 0), element("small", "", label));
        return node;
      }),
    );
    const wanted = ranked(mostWanted.entries || [], "bounty");
    const law = final ? ranked(hunters.entries || [], "earnings") : [];
    const champions=$("champions");
    champions.hidden=!final;
    champions.replaceChildren();
    if(final) {
      const teams=ranked((gangs.gangs||[]).filter(g=>!session.activeGangIds?.length || session.activeGangIds.includes(g.id)).map(g=>({nickname:g.name,score:Number(gangs.scores?.[g.id]||0)})),"score");
      for(const [title,rows,key] of [["Bande en tête",teams,"score"],["Plus grosse prime",wanted,"bounty"],["Meilleur chasseur",law,"earnings"]]){
        const first=rows.filter(x=>x.rank===1 && x[key]>0);
        const box=element("section","award");
        box.append(element("small","",title),element("strong","",first.length>2?first.length+" ex æquo":first.map(x=>x.nickname).join(" & ")||"—"),element("span","",first.length?money(first[0][key]):""));
        champions.append(box);
      }
    }
    const board = JSON.stringify([phase, final, wanted, law]);
    if (board !== lastBoard) {
      const restart = lastBoard && JSON.parse(lastBoard)[0] !== phase;
      lastBoard = board;
      slides = [];
      for (const rows of (final?[law,wanted]:[wanted])) {
        for (let i = 0; i < rows.length; i += 5)
          slides.push({
            rows: rows.slice(i, i + 5),
            key: rows === law ? "earnings" : "bounty",
            hunters: rows === law,
          });
      }
      if (!slides.length) slides.push({ rows: [] });
      if (restart || page >= slides.length) page = 0;
      showRanking();
      if (slides.length === 1) {
        clearInterval(rankingTimer);
        rankingTimer = null;
      } else if (!rankingTimer)
        rankingTimer = setInterval(() => {
          page = (page + 1) % slides.length;
          showRanking();
        }, 9500);
    }
    $("retry").hidden = !data.error;
    if (data.error) return news("Télégraphe", [data.error]);
    if (data.offline) return news("Hors ligne", ["Derniers résultats reçus. Reconnexion en cours…"]);
    if (phase === "resetting" || !phase)
      return news("Hot Spring", [phase ? "Une nouvelle partie se prépare…" : "En attente de la partie…"]);
    if (final)
      return news("Édition spéciale", ["La partie est terminée. Retrouvez votre bilan sur votre téléphone."]);
    if (announcement.active && announcement.text?.trim()) {
      const shortTitle = announcement.title?.length <= 18;
      return news(
        (shortTitle && announcement.title) || "Télégramme",
        chunks((shortTitle ? "" : announcement.title + " · ") + announcement.text, 84),
      );
    }
    if (phase === "pause")
      return news("Pause", ["Gardez vos cartes. La partie reprendra au signal de la régie."]);
    if (phase === "preparation")
      return news("Bienvenue", ["Préparez vos cartes et attendez l’ouverture des inscriptions."]);
    const fallback =
      Number(session.counters?.joined || 0) < session.capacity
        ? "Scannez votre carte pour rejoindre la partie."
        : "Toutes les places sont prises. À vous de jouer !";
    const reports = [
      dispatches[chronicle.lastEvent],
      wanted.length && wanted[0].nickname + " est recherché pour " + money(wanted[0].bounty) + ".",
      chronicle.escapes > 0 && "Évasions à Hot Spring · " + chronicle.escapes,
      chronicle.sabotages > 0 && "Coups sabotés · " + chronicle.sabotages,
    ].filter(Boolean);
    news("La gazette", reports.length ? reports : [fallback]);
  }
  window.addEventListener("resize", showNews);
  return render;
}
const full = $("full"),
  controls = $("controls");
let hide;
function reveal() {
  controls.classList.remove("quiet");
  clearTimeout(hide);
  if ($("retry").hidden) hide = setTimeout(() => controls.classList.add("quiet"), 3000);
}
function fullscreen() {
  const root = document.documentElement;
  const enter = root.requestFullscreen || root.webkitRequestFullscreen;
  const leave = document.exitFullscreen || document.webkitExitFullscreen;
  const active = document.fullscreenElement || document.webkitFullscreenElement;
  if (!enter || !leave) {
    full.textContent = "Utilisez le plein écran du navigateur";
    return;
  }
  Promise.resolve(active ? leave.call(document) : enter.call(root)).catch(() => {
    full.textContent = "Utilisez le plein écran du navigateur";
  });
  full.blur();
}
for (const event of ["fullscreenchange", "webkitfullscreenchange"])
  document.addEventListener(event, () => {
    const text =
      document.fullscreenElement || document.webkitFullscreenElement
        ? "Quitter le plein écran"
        : "Plein écran";
    full.title = text + " (F)";
    full.setAttribute("aria-label", text);
  });
full.onclick = fullscreen;
$("retry").onclick = () => location.reload();
window.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() === "f" && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey)
    fullscreen();
});
for (const event of ["pointermove", "pointerdown", "focusin"]) window.addEventListener(event, reveal);
reveal();
