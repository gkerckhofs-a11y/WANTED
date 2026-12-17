const star =
  '<path d="M0 -16 Q2 -2 12 0 Q2 2 0 16 Q-2 2 -12 0 Q-2 -2 0 -16" fill="#fff5c3" stroke="#29150d" stroke-width="2"/>';
const coin =
  '<g stroke="#3b1e0e" stroke-width="3"><circle cy="3" r="15" fill="#bc5917"/><circle r="15" fill="#ffdf4d"/><circle r="10.5" stroke-width="1.6" fill="#ffb823"/><path d="M-9 -9Q-4 -14 5 -12" stroke="white" fill="none"/></g><path fill="#713617" d="M0 -9L2 -3L8 -3L4 1L5 7L0 4L-6 7L-4 1L-9 -3L-2 -3Z"/>';
const fly =
  '<g stroke="#241617" stroke-width="2"><ellipse rx="6" ry="4"/><path d="M0 -2Q-8 -21 -13 -10T0 -2M0 -2Q4 -19 9 -11T0 -2" fill="#fcf5c5"/><circle cx="5" cy="-1" r="3" fill="white"/></g>';
const cactus =
  '<path d="M-4 0V-24Q-20 -24 -20 -38V-48Q-16 -54 -12 -48V-36Q-12 -32 -4 -32V-63Q1 -69 6 -63V-42Q14 -42 14 -48V-55Q18 -60 22 -55V-45Q22 -34 6 -34V0Z"/>';
const puff =
  '<path fill="#ffeba8" stroke="#462016" stroke-width="2.7" d="M-33 0Q-39 -13 -23 -12C-22 -35 10 -30 11 -16Q28 -21 29 -6Q40 -5 33 0Z"/>';
const wrap = (x, y, s, svg, cls = "", delay = 0) =>
  '<g transform="translate(' +
  x +
  " " +
  y +
  ") scale(" +
  s +
  ')"><g class="' +
  cls +
  '" style="animation-delay:' +
  delay +
  'ms">' +
  svg +
  "</g></g>";
export function cartoon(n) {
  const duel = n >= 2,
    good = n % 2 == 0;
  const rays = Array.from(
    { length: 28 },
    (_, i) =>
      '<path d="M200 141l-15 -265h29Z" transform="rotate(' +
      (i * 360) / 28 +
      ' 200 141)"/>',
  ).join("");
  const sky =
    '<svg viewBox="0 0 400 240" width="100%" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round"><defs><pattern id="dots" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#39170a" opacity=".28"/></pattern></defs><rect width="400" height="240" fill="' +
    (good ? "#ffb436" : "#dd6944") +
    '"/><g fill="#fff0a2" opacity=".44">' +
    rays +
    '</g><rect width="400" height="230" fill="url(#dots)"/><circle cx="200" cy="142" r="99" fill="#fff1a7"/><path fill="#b84827" d="M0 85l25 16 15 57 16 -3 10 -38 20 1 5 31 68 56 93 -10 46 -53 3 -32 14 -2 3 28 15 -1 8 -45 38 1 9 49 12 4v96H0Z"/><path fill="#7e3020" d="M0 108l26 0 14 51 24 -4 5 -27 4 41 80 46 95 -4 90 -55 9 -55 11 54 42 -35v120H0Z"/><g fill="#44201d">' +
    wrap(44, 199, 1.3, cactus) +
    wrap(352, 204, 0.96, cactus) +
    '<path d="M0 181Q70 190 135 215H246Q325 185 400 187v60H0Z"/></g><path fill="#ca6535" d="M0 229Q224 177 400 226V250H0Z"/><ellipse cx="198" cy="214" rx="100" ry="9" fill="#572119"/>';
  const bag =
    '<g stroke="#31160f" stroke-width="5"><path d="M-28 -60L-52 -91Q-38 -108 -23 -97Q-14 -119 10 -108Q32 -102 43 -112L51 -93L24 -58Z" fill="#ffa940"/><path d="M-22 -61L-30 -85M-3 -69L-3 -96M14 -66L29 -88" fill="none"/><path d="M-23 -61Q-107 11 -65 41Q-49 57 40 51C113 50 76 -19 26 -61Z" fill="#ffba45"/><path d="M25 -55Q91 32 5 39Q-44 42 -67 29Q-57 53 30 49Q114 53 25 -55" stroke="none" fill="#ce5a1d"/><path d="M-55 -4Q-48 -22 -32 -33" stroke="#ffed87" stroke-width="10" fill="none"/><path d="M33 -55Q63 -65 55 -38T27 -56Q41 -16 60 6M26 -57Q44 -17 34 -10" fill="none" stroke-width="6"/><path d="M-31 -66Q-15 -75 32 -67Q39 -58 28 -52L-30 -53Q-41 -60 -31 -66Z" fill="#f06431"/><path d="M-24 -66L-20 -57M-9 -68L-5 -56M9 -67L12 -56M22 -66L26 -57" stroke-width="3"/></g><path d="M16 -23C13 -37 -17 -31 -17 -16S16 -10 16 5S-11 24 -16 13M0 -38V30" stroke-width="9" stroke="#481f15" fill="none"/>';
  const hat =
    '<g stroke="#281611" stroke-width="5"><path d="M-75 -6Q-62 -60 -53 -68C-34 -87 -18 -49 5 -63Q53 -94 62 -45L72 2Z" fill="#b34b21"/><path d="M-56 -38Q-55 -72 -39 -64T-4 -51Q-46 -49 -56 -38M18 -59Q51 -74 49 -52Z" fill="#ffad46" stroke="none"/><path d="M-67 -29Q-26 -11 64 -30L69 1H-71Z" fill="#392023"/><path d="M-51 -19L-24 -15M18 -13L53 -18" stroke="#fa9a2c" stroke-width="3"/><path d="M-67 -12C-124 -9 -139 -56 -128 -18S-64 26 1 25Q127 29 131 -38Q88 5 47 -9Q-7 -2 -67 -12Z" fill="#f1983e"/><path d="M-98 4Q-5 -12 98 6Q10 51 -98 4Z" fill="#542216"/></g>';
  const face =
    '<path fill="#291818" d="M-65 -5Q-81 -81 0 -81T65 -5Z"/><g stroke="#231416" stroke-width="5"><path fill="#2c1719" d="M-74 -18L-83 28L-71 22L-75 41L-53 34H60L83 38L74 21L83 26L73 -25Z"/><path fill="#d87742" d="M-58 -7Q-89 -28 -78 10Q-73 26 -55 20M58 -7Q89 -28 78 10Q73 26 55 20"/><path d="M-63 -34Q-72 74 0 70T62 -34Z" fill="#f69c57"/><path d="M-62 19Q-54 70 0 68Q60 60 56 4Q40 48 -5 43Q-51 43 -62 19" fill="#c14d2c" stroke="none"/><path d="M-52 -11L-13 1M13 1L52 -11" stroke-width="10"/><ellipse cx="-29" cy="8" rx="7" ry="11" fill="#251518"/><path d="M17 11Q29 -2 42 9" stroke-width="7" fill="none"/><path d="M0 2L-10 18L4 19" fill="#cf5632"/>' +
    (good
      ? '<path d="M-29 31Q-3 39 36 22Q14 63 -29 31" fill="ivory"/>'
      : '<ellipse cy="41" rx="10" ry="12" fill="#231516"/>') +
    '<path d="M-57 45L-108 29L-100 49L-79 54L-100 63L-86 78L-53 60M-55 43Q-5 72 56 41L49 65L-4 85L-49 65Z" fill="#c53322"/><path d="M-31 63L-6 72L13 66" fill="none" stroke="#ffb249" stroke-width="3"/></g>';
  const sparks = [
    [79, 65, 1],
    [284, 43, 0.9],
    [332, 107, 1.17],
    [62, 119, 0.7],
    [305, 173, 0.76],
    [125, 34, 0.6],
  ]
    .map(([x, y, s], i) => wrap(x, y, s, star, "spark", 190 + i * 80))
    .join("");
  const coins = [
    [100, 181, 1],
    [111, 78, 1.12],
    [286, 93, 1.2],
    [312, 201, 0.95],
    [251, 43, 0.9],
  ]
    .map(([x, y, s], i) => wrap(x, y, s, coin, "toss", 110 + i * 55))
    .join("");
  const dust =
    wrap(118, 216, 1, puff, "dust", good ? 340 : 500) +
    wrap(282, 214, -1, puff, "dust", good ? 350 : 510).replace(
      "scale(-1)",
      "scale(-1 1)",
    );
  return (
    sky +
    (good ? sparks : "") +
    (duel
      ? wrap(201, 129, 1, face, "rise") +
        (good
          ? '<g transform="translate(201 94) rotate(-5)">' +
            wrap(0, 0, 1, hat, "tip") +
            "</g>"
          : '<g transform="translate(203 137) rotate(9)">' +
            wrap(0, 0, 1, hat, "drop") +
            "</g>" +
            wrap(99, 60, 1.15, star, "spark", 480) +
            wrap(287, 51, 0.88, star, "spark", 540) +
            wrap(186, 36, 1.2, star, "spark", 620))
      : good
        ? wrap(200, 158, 1, bag, "bounce") + coins
        : '<g transform="translate(190 190) scale(1.15 .46)">' +
          wrap(0, 0, 1, bag, "flop") +
          '</g><path class="trail" d="M186 146C256 127 203 71 158 89S171 157 239 64" fill="none" stroke="#3f2113" stroke-width="2.8" stroke-dasharray="6 7"/>' +
          wrap(245, 56, 1.36, fly, "fly", 320)) +
    dust +
    "</svg>"
  );
}
