const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");
const { join } = require("node:path");
const { HttpsError } = require("firebase-functions/v2/https");

function selectCards(capacity, characters, players) {
  const claimed = new Map(players.map(p => [p.characterId, p.nickname]));
  const available = characters.filter(c => c.active || claimed.has(c.id));
  // Position stable pour les cartes déjà imprimées. Ne déplacer que les inscriptions hors lot.
  const cards = available.slice();
  for (let i=capacity; Number.isInteger(i) && i>=1 && i<cards.length; i++) {
    if (!claimed.has(cards[i].id)) continue;
    const slot = cards.slice(0,capacity).findLastIndex(c=>!claimed.has(c.id));
    if (slot>=0) [cards[i],cards[slot]]=[cards[slot],cards[i]];
  }
  if (!Number.isInteger(capacity) || capacity < 1 || claimed.size > capacity ||
      players.length !== claimed.size || claimed.size !== cards.filter(c => claimed.has(c.id)).length)
    throw new HttpsError("failed-precondition", "Les inscriptions et la capacité de cette partie sont incohérentes.");
  if (capacity > cards.length)
    throw new HttpsError("failed-precondition", `La partie prévoit ${capacity} joueurs. Seulement ${cards.length} cartes sont disponibles.`);
  const tokens = new Set();
  for (const card of available) {
    if (!card.qrToken || tokens.has(card.qrToken))
      throw new HttpsError("failed-precondition", "Une carte possède un QR manquant ou en double.");
    tokens.add(card.qrToken);
  }
  return cards.slice(0, capacity).map(card => {
    const nickname = claimed.get(card.id) || card.nickname;
    if (!nickname) throw new HttpsError("failed-precondition", "Une carte sélectionnée est sans surnom.");
    return { nickname, token: card.qrToken };
  });
}

// Décor vectoriel : papier, gravure et paysage, identique pour tous les rôles.
function star(doc, x, y, radius) {
  for (let i=0; i<12; i++) {
    const angle = -Math.PI/2 + i*Math.PI/6, r = i%2 ? radius*0.46 : radius;
    const px=x+Math.cos(angle)*r, py=y+Math.sin(angle)*r;
    if (!i) doc.moveTo(px,py); else doc.lineTo(px,py);
  }
  doc.closePath().fill("#6d4931");
}
function decoration(doc, w, h) {
  doc.rect(0,0,w,h).fill("#f5ecd7");
  // Patine très légère et déterministe, sans empiéter sur le QR.
  for (let i=0; i<260; i++) {
    const x=3+(i*53.17)%(w-6), y=3+(i*97.31)%(h-6);
    doc.moveTo(x,y).lineTo(Math.min(w-3,x+1+(i%5)),y+0.3).lineWidth(0.35).stroke("#e9dcc2");
  }
  doc.rect(6,6,w-12,h-12).lineWidth(1.4).stroke("#65432e");
  doc.rect(9,9,w-18,h-18).lineWidth(0.5).stroke("#a17a4c");
  // Coins à volutes, symétriques comme une gravure de billet ancien.
  for (const [x,sx] of [[12,1],[w-12,-1]]) for (const [y,sy] of [[12,1],[h-12,-1]]) {
    doc.save().translate(x,y).scale(sx,sy).strokeColor("#815b38").lineWidth(0.65);
    doc.moveTo(0,32).bezierCurveTo(0,12,8,2,25,0).stroke();
    doc.moveTo(2,22).bezierCurveTo(18,23,20,6,9,7).bezierCurveTo(1,8,5,17,10,13).stroke();
    doc.moveTo(3,3).lineTo(21,3).moveTo(3,3).lineTo(3,21).stroke();
    doc.restore();
  }
  const cx=w/2;
  star(doc,cx,33,10);
  for (const side of [-1,1]) {
    doc.save().translate(cx,33).scale(side,1).lineWidth(0.6).strokeColor("#997347");
    doc.moveTo(17,0).lineTo(51,0).stroke();
    doc.moveTo(22,4).bezierCurveTo(32,8,37,-9,48,-4).stroke();
    doc.circle(56,0,1.3).fill("#805933");
    doc.restore();
  }
  // Horizon du désert gravé au pied de la carte.
  const base=h-22;
  doc.save().rect(12,h-51,w-24,33).clip();
  doc.moveTo(12,base).lineTo(12,base-8).lineTo(28,base-8).lineTo(35,base-19)
    .lineTo(51,base-19).lineTo(59,base-9).lineTo(78,base-7).lineTo(92,base-14)
    .lineTo(112,base-14).lineTo(121,base-5).lineTo(w-12,base-7).lineTo(w-12,base).closePath().fill("#dfcba7");
  for (let i=0;i<5;i++) doc.moveTo(14,base-2+i*1.6).bezierCurveTo(w*.35,base-9+i*1.8,w*.67,base+3+i,w-14,base-3+i*1.3).lineWidth(.45).stroke("#a88659");
  for (const [x,y,scale] of [[35,base-3,1],[w-37,base-4,.7]]) {
    doc.save().translate(x,y).scale(scale,scale).lineWidth(2.5).lineCap("round").strokeColor("#84613e");
    doc.moveTo(0,0).lineTo(0,-23).moveTo(0,-11).bezierCurveTo(-8,-11,-8,-11,-8,-18)
      .moveTo(0,-7).bezierCurveTo(7,-7,7,-7,7,-15).stroke();
    doc.restore();
  }
  doc.restore();
}

async function makePdf(cards) {
  const doc = new PDFDocument({size:"A4", margin:0, autoFirstPage:false, info:{Title:"WANTED — Cartes joueurs"}});
  const chunks = [];
  const output = new Promise((resolve,reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(chunks)));
  });
  doc.registerFont("Rye", join(__dirname, "private", "rye", "Rye-Regular.ttf"));
  for (const [i, card] of cards.entries()) {
    if (i % 9 === 0) doc.addPage();
    const margin = 20, w = (doc.page.width - margin * 2) / 3, h = (doc.page.height - margin * 2) / 3;
    const cx = w / 2, cy = h * 0.60, size = 110;
    doc.save().translate(margin + (i % 3) * w, margin + Math.floor((i % 9) / 3) * h);
    decoration(doc,w,h);
    doc.font("Rye").fontSize(23);
    const width = doc.widthOfString(card.nickname);
    doc.fontSize(Math.min(23, 23 * (w-34) / width));
    doc.fillColor("#33241c").text(card.nickname,16,h*0.28-doc.currentLineHeight()/2,{width:w-32,align:"center",lineBreak:false});
    doc.roundedRect(cx-size/2-3,cy-size/2-3,size+6,size+6,2).lineWidth(0.6).fillAndStroke("#ffffff","#b69870");
    const url = new URL("https://wanted-9f7b9.web.app/");
    url.searchParams.set("p",card.token);
    const png = await QRCode.toBuffer(url.href,{margin:4,scale:6,errorCorrectionLevel:"M"});
    doc.image(png,cx-size/2,cy-size/2,{width:size});

    doc.restore();
  }
  doc.end();
  return output;
}
module.exports = { makePdf, selectCards };
