const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");
const { join } = require("node:path");
const { HttpsError } = require("firebase-functions/v2/https");

function selectCards(capacity, characters, players) {
  const claimed = new Map(players.map(p => [p.characterId, p.nickname]));
  const available = characters.filter(c => c.active || claimed.has(c.id));
  const cards = [...available.filter(c => claimed.has(c.id)), ...available.filter(c => !claimed.has(c.id))];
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

// Illustrations géométriques en deux encres, inspirées des filets de gravure western.
function ornament(doc, x, y, width) {
  doc.save().translate(x, y).strokeColor("#986b3e").lineWidth(0.75);
  for (const side of [-1, 1]) {
    doc.save().scale(side, 1);
    doc.moveTo(11, 0).lineTo(width / 2, 0).stroke();
    doc.moveTo(18, 3).bezierCurveTo(25, 6, 32, -5, 40, -2).stroke();
    doc.restore();
  }
  doc.moveTo(0,-4).lineTo(6,0).lineTo(0,4).lineTo(-6,0).closePath().fill("#805631");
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
    doc.rect(0,0,w,h).fillAndStroke("#f8f2e4","#c6b598");
    doc.rect(6,6,w-12,h-12).lineWidth(1.6).stroke("#593d2e");
    doc.rect(9,9,w-18,h-18).lineWidth(0.65).stroke("#956d47");
    for (const x of [13,w-13]) for (const y of [13,h-13]) doc.circle(x,y,1.4).fill("#6c4a31");
    ornament(doc,cx,30,w-60);
    doc.font("Rye").fontSize(23);
    const width = doc.widthOfString(card.nickname);
    doc.fontSize(Math.min(23, 23 * (w-30) / width));
    doc.fillColor("#33241c").text(card.nickname,12,h*0.255-doc.currentLineHeight()/2,{width:w-24,align:"center",lineBreak:false});
    const url = new URL("https://wanted-9f7b9.web.app/");
    url.searchParams.set("p",card.token);
    const png = await QRCode.toBuffer(url.href,{margin:4,scale:6,errorCorrectionLevel:"M"});
    doc.image(png,cx-size/2,cy-size/2,{width:size});
    ornament(doc,cx,h-30,w-60);
    doc.restore();
  }
  doc.end();
  return output;
}
module.exports = { makePdf, selectCards };
