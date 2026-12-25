'use strict';
/* Stellwerk: Rahmen des Prototyps (Wegwerf-Material, erfundene Daten). Schnittstelle: ../../ui-konzept-stellwerk.md */
(() => {
const SW = (window.SW = {});
const $ = (s, el = document) => el.querySelector(s);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Strg ';

/* ---------- DOM ---------- */
SW.h = (tag, props, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) p.startsWith('--') ? el.style.setProperty(p, val) : (el.style[p] = val);
    } else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== false && c !== null && c !== undefined));
  if (tag === 'input' && el.type === 'range') fillRange(el);
  return el;
};
const h = SW.h;
function fillRange(el) {
  const min = +(el.min || 0), max = +(el.max || 100);
  el.style.setProperty('--p', `${((+el.value - min) / (max - min || 1)) * 100}%`);
}
document.addEventListener('input', (e) => { if (e.target.type === 'range') fillRange(e.target); });

/* ---------- Icons: 24er Raster, Strich 1.75, runde Enden. ".t" ist die ruhige Tonfläche. ---------- */
const P = (d) => `<path d="${d}"/>`;
const T = (d) => `<path class="t" d="${d}" fill="currentColor" stroke="none" opacity=".18"/>`;
const C = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const D = (x, y, r = 1.2) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`;
const R = (x, y, w, h_, r = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h_}" rx="${r}"/>`;
const heartD = 'M12 20.2C9 18.2 3.5 14.4 3.5 9.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 8.5 1.8c0 5-5.5 8.8-8.5 10.8Z';
const starD = 'M11.1 3.9a1 1 0 0 1 1.8 0l2.1 4.5 4.8.6a1 1 0 0 1 .6 1.7l-3.6 3.4.9 4.9a1 1 0 0 1-1.5 1L12 17.6 7.8 20a1 1 0 0 1-1.5-1l.9-4.9-3.6-3.4a1 1 0 0 1 .6-1.7l4.8-.6Z';
const bubbleD = 'M6 4h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7l-4.5 3.5V17H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z';
const gemD = 'M7 4h10l4 5.5L12 20.5 3 9.5Z';
const eyeD = 'M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z';
const speakerD = 'M4 9.5h3.5L12.5 5.5v13L7.5 14.5H4Z';
const ICONS = {
  live: T('M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z') + D(12, 12, 2.6) + P('M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 18.7a9.5 9.5 0 0 1 0-13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4'),
  rules: T('M4.2 18.5a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0Z') + C(7, 18.5, 2.8) + C(7, 5, 2.2) + C(17.5, 8, 2.8) + P('M7 7.2v8.5M7 15.7c0-4.7 6-3.5 8.7-5.6'),
  alerts: T('M5 13h9a1.5 1.5 0 0 1 0 3H5Z') + R(2.5, 6, 17, 13, 3) + P('M5.5 15.5h8M19.5 2.2v3.6M17.7 4h3.6') ,
  material: T('M12 12 20 7.5v9L12 21Z') + P('M12 3 20 7.5v9L12 21l-8-4.5v-9ZM4 7.5l8 4.5 8-4.5M12 12v9M8 5.2l8 4.6v3.4'),
  channel: T('M3.5 9h17v10h-17Z') + R(3, 8, 18, 12.5, 3) + P('M8 3.5 12 8l4-4.5') + P('M10 11.5v5.5l5-2.75Z'),
  megaphone: T('M4 9.5h3L16 5v14l-9-4.5H4Z') + P('M4 9.5h3L16 5v14l-9-4.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1ZM7.5 15 9 20h3l-1.2-4M19.3 9a4.5 4.5 0 0 1 0 6'),
  raid: D(3.6, 5, 1.9) + D(3.6, 12, 1.9) + D(3.6, 19, 1.9) + P('M7.5 5C13 5 12 12 18 12M7.5 19c5.5 0 4.5-7 10.5-7M7.5 12H20M16.5 7.8 21 12l-4.5 4.2'),
  heart: T(heartD) + P(heartD) + P('M6.8 9.2a2.2 2.2 0 0 1 2-2'),
  star: T(starD) + P(starD),
  gift: T('M5 12h14v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z') + R(3.5, 8, 17, 4, 1.2) + P('M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7M12 8v13M12 8C10.5 4 7 2.8 6.5 5.2 6 7.5 9.5 8 12 8ZM12 8c1.5-4 5-5.2 5.5-2.8.5 2.3-3 2.8-5.5 2.8Z'),
  gem: T('M3 9.5h18L12 20.5Z') + P(gemD) + P('M3 9.5h18M9.5 4 8 9.5l4 11 4-11L14.5 4'),
  target: T('M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z') + C(12, 12, 9) + C(12, 12, 5) + D(12, 12, 1.8),
  train: T('M6 6.5h12v4.5H6Z') + P('M8 3h8a4 4 0 0 1 4 4v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a4 4 0 0 1 4-4ZM4 11h16M12 6v5M8.5 18 6 21.5M15.5 18l2.5 3.5') + D(8, 14.5) + D(16, 14.5),
  chat: T(bubbleD) + P(bubbleD) + D(8, 10.5) + D(12, 10.5) + D(16, 10.5),
  play: T('M8 5.5 19 12 8 18.5Z') + P('M8 5.5 19 12 8 18.5Z'),
  stop: T('M6 6h12v12H6Z') + R(6, 6, 12, 12, 2),
  replay: P('M4.5 12a7.5 7.5 0 1 0 2.4-5.5L4.5 8.7M4.5 3.8v4.9h4.9'),
  search: C(10.5, 10.5, 6.5) + P('m15.5 15.5 5 5'),
  plus: P('M12 5v14M5 12h14'),
  minus: P('M5 12h14'),
  close: P('M6 6l12 12M18 6 6 18'),
  check: P('m4.5 12.5 5 5 10-11'),
  cross: C(12, 12, 9) + P('m9 9 6 6M15 9l-6 6'),
  more: D(5, 12, 1.7) + D(12, 12, 1.7) + D(19, 12, 1.7),
  grip: [6, 12, 18].map((y) => D(9, y, 1.4) + D(15, y, 1.4)).join(''),
  up: P('m6 14.5 6-6 6 6'),
  down: P('m6 9.5 6 6 6-6'),
  left: P('m14.5 6-6 6 6 6'),
  right: P('m9.5 6 6 6-6 6'),
  copy: R(8.5, 8.5, 12, 12, 2.5) + P('M15.5 5.5v-.5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h.5'),
  trash: P('M4 6.5h16M9 6.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1.5M6 6.5l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 17 19l1-12.5M10 10.5v6M14 10.5v6'),
  edit: P('M4 20l1-4.5L16 4.5a2.1 2.1 0 0 1 3 3L8 18.5ZM14 6.5l3 3'),
  undo: P('M8.5 5 4 9.5 8.5 14M4 9.5h10a5.5 5.5 0 0 1 0 11h-3'),
  redo: P('M15.5 5 20 9.5 15.5 14M20 9.5H10a5.5 5.5 0 0 0 0 11h3'),
  eye: P(eyeD) + C(12, 12, 3),
  'eye-off': P('M9.5 6.1a9 9 0 0 1 2.5-.3c6 0 9.5 6.2 9.5 6.2a17 17 0 0 1-2.7 3.4M6.2 7.7A17 17 0 0 0 2.5 12S6 18.2 12 18.2a9 9 0 0 0 4-.9M9.9 9.9a3 3 0 0 0 4.2 4.2M3.5 3.5l17 17'),
  lock: R(5, 10.5, 14, 10, 2.5) + P('M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2'),
  unlock: R(5, 10.5, 14, 10, 2.5) + P('M8 10.5V8a4 4 0 0 1 7.7-1.5M12 14.5v2'),
  sliders: P('M4 7h9M17 7h3M4 17h3M11 17h9') + C(15, 7, 2) + C(9, 17, 2),
  volume: T(speakerD) + P(speakerD) + P('M16 9a4.2 4.2 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11'),
  'volume-off': P(speakerD) + P('m16 9.5 5 5M21 9.5l-5 5'),
  image: R(3.5, 4.5, 17, 15, 3) + C(9, 10, 1.7) + P('m4 17.5 5-4.5 3.5 3 3.5-3.5 4.5 4.5'),
  video: R(3, 6, 13, 12, 3) + P('m16 10.5 5-3v9l-5-3'),
  text: P('M5 7.5V5h14v2.5M12 5v14M9 19h6'),
  shape: R(3.5, 3.5, 10, 10, 2) + C(15, 15, 5.5),
  avatar: C(12, 12, 9) + C(12, 10, 3) + P('M6.2 18.5c1.3-2.5 3.3-3.5 5.8-3.5s4.5 1 5.8 3.5'),
  wave: P('M3 10.5v3M7.5 7v10M12 3.5v17M16.5 8v8M21 10.5v3'),
  mic: R(9, 3, 6, 11, 3) + P('M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7'),
  list: P('M9 6.5h11M9 12h11M9 17.5h11') + D(4.5, 6.5, 1.4) + D(4.5, 12, 1.4) + D(4.5, 17.5, 1.4),
  counter: R(3.5, 4.5, 17, 15, 3) + P('M7.5 10 9 9v6M13 9.8a1.8 1.8 0 1 1 3 1.4L13 15h3.8'),
  link: P('M10 14a4 4 0 0 0 5.7.3l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7-.3l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2'),
  plug: P('M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0ZM12 17v4'),
  obs: C(12, 12, 9) + P('M12 12c-3-1.5-3-6 .5-7.5M12 12c3-1.8 6.5 0 6.8 3.3M12 12c.2 3.4-3.2 5.8-6.3 4.4'),
  twitch: P('M4.5 4h15.5v10.5L15.5 19H12l-3 2.5V19H4V7ZM11 8.5v4.5M16 8.5v4.5'),
  user: C(12, 8, 4) + P('M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6'),
  users: C(9, 8.5, 3.5) + P('M2.5 20c.6-3.7 3.2-5.5 6.5-5.5s5.9 1.8 6.5 5.5M16 5.3a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .8 3.2 2.5 3.5 5.2'),
  clock: C(12, 12, 9) + P('M12 7v5l3.5 2'),
  unknown: C(12, 12, 9) + P('M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.1-2.5 3.8') + D(12, 17.2, 1.2),
  dice: R(3.5, 3.5, 17, 17, 4) + D(8.5, 8.5, 1.5) + D(12, 12, 1.5) + D(15.5, 15.5, 1.5),
  bolt: T('M13 3 5 13.5h6L10.5 21 19 10.5h-6Z') + P('M13 3 5 13.5h6L10.5 21 19 10.5h-6Z'),
  webhook: C(12, 6.5, 2.5) + C(6, 17, 2.5) + C(18, 17, 2.5) + P('M10.8 8.7 7.2 14.8M13.2 8.7 16.8 14.8M8.5 17h7'),
  topfi: P('M4.5 9h15l-1.5 10a2 2 0 0 1-2 1.5H8A2 2 0 0 1 6 19ZM3 9h18M9 5.5V3.5M12 5.5V3M15 5.5V3.5M9.5 13.5h5'),
  none: C(12, 12, 9) + P('m5.7 5.7 12.6 12.6'),
  help: C(12, 12, 9) + P('M9.5 9.3a2.6 2.6 0 0 1 5.1.7c0 1.8-2.6 2.2-2.6 4') + D(12, 17.2),
  warning: T('M12 4 21.5 20h-19Z') + P('M10.7 4.8a1.5 1.5 0 0 1 2.6 0l7.9 13.4a1.5 1.5 0 0 1-1.3 2.3H4.1a1.5 1.5 0 0 1-1.3-2.3ZM12 9.5v4.5') + D(12, 17),
  download: P('M12 4v11.5M7.5 11 12 15.5 16.5 11M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3'),
  upload: P('M12 15.5V4M7.5 8.5 12 4l4.5 4.5M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3'),
  filter: P('M4 5h16l-6 7.5v5L10 20v-7.5Z'),
  'align-left': P('M4 3.5v17') + R(7, 6, 13, 4, 1.2) + R(7, 14, 8, 4, 1.2),
  'align-center-h': P('M12 3v3M12 10v4M12 18v3') + R(4.5, 6, 15, 4, 1.2) + R(7.5, 14, 9, 4, 1.2),
  'align-right': P('M20 3.5v17') + R(4, 6, 13, 4, 1.2) + R(9, 14, 8, 4, 1.2),
  'align-top': P('M3.5 4h17') + R(6, 7, 4, 13, 1.2) + R(14, 7, 4, 8, 1.2),
  'align-center-v': P('M3 12h3M10 12h4M18 12h3') + R(6, 4.5, 4, 15, 1.2) + R(14, 7.5, 4, 9, 1.2),
  'align-bottom': P('M3.5 20h17') + R(6, 4, 4, 13, 1.2) + R(14, 9, 4, 8, 1.2),
  'zoom-fit': P('M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15') + R(8.5, 9, 7, 6, 1.2),
  layers: T('M12 3.5 21 8.5l-9 5-9-5Z') + P('M12 3.5 21 8.5l-9 5-9-5ZM3 12.5l9 5 9-5M3 16.5l9 5 9-5'),
  home: P('M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19ZM9.5 20.5v-6h5v6'),
  'arrow-right': P('M4 12h15M13 6l6 6-6 6'),
};
const SVGNS = 'http://www.w3.org/2000/svg';
SW.icon = (name, size = 20) => {
  const svg = document.createElementNS(SVGNS, 'svg');
  const attrs = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'ico' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  svg.innerHTML = ICONS[name] || ICONS[SW.EV?.[name]?.icon] || D(12, 12, 3); // auch Ereignisschlüssel; nur feste Zeichnungen, nie Daten
  return svg;
};

/* ---------- Vokabular: Familien (Linien) und Arten (Gleise) ---------- */
SW.EV = {};
SW.FAMILIES = [];
SW.VOICES = [['de-DE-Neural2-B', 'Deutsch · Neural2 B'], ['de-DE-Neural2-A', 'Deutsch · Neural2 A'], ['de-DE-Neural2-C', 'Deutsch · Neural2 C'], ['de-DE-Neural2-D', 'Deutsch · Neural2 D']]; // src/shared/voice.ts, B ist Standard
const family = (key, label, color, icon, kinds) => {
  SW.FAMILIES.push({ key, label, kinds: kinds.map((k) => k[0]) });
  for (const [k, name, unit, user, amount, text = ''] of kinds) SW.EV[k] = { label: name, color, icon, unit, family: key, sample: { user, amount, text } };
};
family('raid', 'Raid', '#ff7a5c', 'raid', [['raid', 'Raid', 'Zuschauer', 'Raider42', 64]]);
family('follow', 'Follower', '#4fd6c4', 'heart', [['follow', 'Neuer Follower', null, 'Teekanne', null], ['wave', 'Follow-Welle', 'Follower', 'Teekanne', 25]]);
family('sub', 'Sub', '#b69cff', 'star', [['sub', 'Sub', 'Monate', 'Mara', 3]]);
family('gift', 'Verschenkte Subs', '#ff8fc7', 'gift', [['gift', 'Verschenkte Subs', 'Subs', 'Nordlicht', 10]]);
family('bits', 'Bits', '#8fb8ff', 'gem', [['bits', 'Bits', 'Bits', 'Pixelfuchs', 500, 'Für die Kaffeekasse'], ['cheer', 'Cheer', 'Bits', 'Pixelfuchs', 100, 'Weiter so']]);
family('points', 'Kanalpunkte', '#93d977', 'target', [['points', 'Kanalpunkte', 'Punkte', 'Teekanne', 800, 'Trink mal was']]);
family('hype', 'Hype Train', '#ffa14a', 'train', [['hype', 'Hype Train gestartet', 'Stufe', 'Mara', 1], ['hyperun', 'Hype Train läuft', 'Stufe', 'Mara', 3], ['hypeend', 'Hype Train beendet', 'Stufe', 'Mara', 4]]);
family('chat', 'Chatnachricht', '#c9d3d0', 'chat', [['chat', 'Chatnachricht', null, 'Pixelfuchs', null, 'gg, was für eine Runde']]);
family('shoutout', 'Shoutout', '#f2dc6b', 'megaphone', [['shoutout', 'Shoutout gestartet', 'Zuschauer', 'Nordlicht', 38], ['shoutoutin', 'Shoutout erhalten', 'Zuschauer', 'Pixelfuchs', 120]]);
// Nur Ereignisarten (Protokoll und Test), keine eigene Regelliste: Resubs laufen über „Sub“, für den Stream gibt es keine Regeln.
const kindOnly = (key, label, color, icon, fam, unit, user, amount, text = '') => { SW.EV[key] = { label, color, icon, unit, family: fam, sample: { user, amount, text } }; };
kindOnly('resub', 'Resub', '#b69cff', 'star', 'sub', 'Monate', 'Mara', 14, 'Schon wieder ein Jahr dabei');
kindOnly('online', 'Stream gestartet', '#e8eee9', 'live', 'stream', null, 'Beispielkanal', null);
kindOnly('offline', 'Stream beendet', '#e8eee9', 'live', 'stream', null, 'Beispielkanal', null);
kindOnly('test', 'Test', '#c9d6d2', 'play', 'test', null, 'Testperson', null, 'Das ist ein Test');
SW.EFFECTS = {
  text: [{ key: 'none', label: 'Keiner' }, { key: 'gloss', label: 'Glanz' }, { key: 'letters', label: 'Buchstaben einblenden' }, { key: 'decrypt', label: 'Entschlüsseln' }, { key: 'wave', label: 'Welle' }],
  shape: [{ key: 'none', label: 'Keiner' }, { key: 'aurora', label: 'Polarlicht' }, { key: 'particles', label: 'Partikel' }],
};
// Effekt-Parameter mit Vorgaben und Grenzen wie in src/shared/effects.ts
SW.FX_DEFAULTS = {
  gloss: { color: '#e9a23b', period_ms: 1800, direction: 'forward' },
  letters: { duration_ms: 800, direction: 'forward' },
  decrypt: { duration_ms: 1200, direction: 'forward' },
  wave: { amplitude_em: 0.12, period_ms: 1600, direction: 'forward' },
  aurora: { color: '#55e5b3', color_b: '#7869ff', period_ms: 6000, direction: 'forward' },
  particles: { color: '#f1f5ee', count: 12, period_ms: 4000, direction: 'up' },
};
const FX_LIMITS = { period_ms: [1000, 10000], duration_ms: [200, 4000], amplitude_em: [0.05, 0.25], count: [4, 24] };
const fxOf = (l) => {
  const fx = { ...SW.FX_DEFAULTS[l.effect], ...l.fx };
  for (const [k, [lo, hi]] of Object.entries(FX_LIMITS)) if (k in fx) fx[k] = Math.min(hi, Math.max(lo, +fx[k] || lo));
  return fx;
};
SW.FONTS = [{ key: 'sans', label: 'Schibsted Grotesk', css: "'Schibsted Grotesk', system-ui, sans-serif" }, { key: 'mono', label: 'Commit Mono', css: "'Commit Mono', ui-monospace, monospace" }];

/* ---------- Katalog: erzeugt aus src/shared/catalog.ts und src/dashboard/labels.ts, nicht von Hand ändern ---------- */
SW.OPS = {"eq":"ist","neq":"ist nicht","gte":"mindestens","lte":"höchstens","between":"zwischen","in":"ist einer von","nin":"ist keiner von","contains":"enthält","in_list":"ist in Liste","not_in_list":"ist nicht in Liste"};
const FIELD_DEFS = [ // [field, label, type, group, ops, values, unit, hidden]
  ["twitch.viewers","Anzahl Raider","int","Häufig","eq neq gte lte between in nin",0,"Zuschauer"],
  ["twitch.from_broadcaster_user_id","Raider (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.from_broadcaster_user_login","Raider (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.from_broadcaster_user_name","Raider (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.to_broadcaster_user_id","Ziel-Kanal (Nutzer-ID)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.to_broadcaster_user_login","Ziel-Kanal (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.to_broadcaster_user_name","Ziel-Kanal (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["ctx.blocked","Auf Sperrliste","bool","Kontext","eq"],
  ["ctx.local_time","Uhrzeit und Wochentag","time","Kontext","between"],
  ["ctx.is_live","Nur wenn live","bool","Kontext","eq"],
  ["ctx.account_age_days","Kontoalter in Tagen","int","Kontext","gte lte between eq",0,"Tage",1],
  ["ctx.event_rate","Events pro Minute","int","Kontext","gte",0,"pro Minute"],
  ["ctx.combo","Ereigniskombination","int","Kontext","gte"],
  ["ctx.raid_count","Frühere Raids","int","Kontext","eq neq gte lte between in nin",0,"Raids"],
  ["ctx.role","Rolle","enum","Kontext","in nin",[["vip","vip"],["mod","mod"],["sub","sub"],["follower","follower"]],0,1],
  ["ctx.category_id","Kategorie (ID)","enum","Kontext","eq in",0,0,1],
  ["ctx.category_name","Kategorie","text","Kontext","eq in contains",0,0,1],
  ["ctx.same_game","Gleiches Spiel","bool","Kontext","eq",0,0,1],
  ["ctx.session_count","Events in dieser Session","int","Kontext","eq neq gte lte between in nin",0,"Events"],
  ["ctx.session_amount","Summe in dieser Session","int","Kontext","eq neq gte lte between in nin"],
  ["twitch.user_id","Follower (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.user_login","Follower (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Follower (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.followed_at","Follow-Zeitpunkt","time","Alle Felder","gte lte between"],
  ["twitch.broadcaster_user_id","Kanal (Nutzer-ID)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.broadcaster_user_login","Kanal (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.broadcaster_user_name","Kanal (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.count","Anzahl ignorierter Follows","int","Häufig","eq neq gte lte between in nin",0,"Follows"],
  ["twitch.started_at","Beginn der Welle","time","Alle Felder","gte lte between"],
  ["twitch.ended_at","Ende der Welle","time","Alle Felder","gte lte between"],
  ["twitch.tier","Sub-Stufe","enum","Häufig","eq neq in nin",[["1000","Stufe 1"],["2000","Stufe 2"],["3000","Stufe 3"]]],
  ["twitch.user_id","Abonnent (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.is_gift","Ist ein Geschenk-Sub","bool","Häufig","eq"],
  ["twitch.user_login","Abonnent (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Abonnent (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["ctx.first_sub","Erster Sub","bool","Kontext","eq"],
  ["ctx.upgrade","Ist ein Upgrade","bool","Kontext","eq"],
  ["ctx.upgrade_kind","Upgrade-Art","enum","Kontext","eq in",[["tier","Höhere Stufe"],["prime","Prime zu bezahlt"],["gift","Geschenk zu bezahlt"]]],
  ["ctx.previous_tier","Vorherige Stufe","enum","Kontext","eq in",[["1000","Stufe 1"],["2000","Stufe 2"],["3000","Stufe 3"]]],
  ["ctx.duration_months","Monate im Voraus","int","Kontext","gte lte eq between",0,"Monate"],
  ["twitch.cumulative_months","Monate insgesamt","int","Häufig","eq neq gte lte between in nin",0,"Monate"],
  ["twitch.streak_months","Streak (Monate in Folge)","int","Häufig","eq neq gte lte between in nin",0,"Monate"],
  ["twitch.message.text","Nachricht","text","Häufig","eq neq contains in nin"],
  ["twitch.duration_months","Gekaufte Monate","int","Alle Felder","eq neq gte lte between in nin",0,"Monate"],
  ["twitch.message.emotes[*].id","Emote-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.emotes[*].begin","Emote-Anfang","int","Alle Felder","eq neq gte lte between in nin"],
  ["twitch.message.emotes[*].end","Emote-Ende","int","Alle Felder","eq neq gte lte between in nin"],
  ["ctx.message","Nachricht enthält","text","Kontext","contains"],
  ["ctx.sub_kind","Art","enum","Kontext","eq neq in nin",[["new","neu"],["renewal","verlängert"]]],
  ["ctx.sub_months","Monate dabei","int","Kontext","eq neq gte lte between in nin",0,"Monate"],
  ["ctx.sub_streak_months","Monate am Stück","int","Kontext","eq neq gte lte between in nin",0,"Monate"],
  ["twitch.total","Gift-Anzahl","int","Häufig","eq neq gte lte between in nin",0,"Subs"],
  ["twitch.tier","Gift-Stufe","enum","Häufig","eq neq in nin",[["1000","Stufe 1"],["2000","Stufe 2"],["3000","Stufe 3"]]],
  ["twitch.user_id","Verschenker (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.is_anonymous","Anonym","bool","Häufig","eq"],
  ["twitch.cumulative_total","Insgesamt verschenkt (Kanal)","int","Alle Felder","eq neq gte lte between in nin",0,"Subs"],
  ["twitch.user_login","Verschenker (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Verschenker (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.bits","Anzahl Bits","int","Häufig","eq neq gte lte between in nin",0,"Bits"],
  ["twitch.type","Bits-Art","enum","Häufig","eq neq in nin",[["cheer","cheer"],["power_up","power_up"],["custom_power_up","custom_power_up"]]],
  ["twitch.user_id","Nutzer","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.power_up.type","Power-up-Art","enum","Alle Felder","eq neq in nin",[["message_effect","message_effect"],["celebration","celebration"],["gigantify_an_emote","gigantify_an_emote"]]],
  ["twitch.power_up.emote.id","Power-up-Emote-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.power_up.emote.name","Power-up-Emote-Name","text","Alle Felder","eq neq contains in nin"],
  ["twitch.power_up.message_effect_id","Nachrichteneffekt-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.custom_power_up.title","Eigenes Power-up","text","Häufig","eq neq contains in nin"],
  ["twitch.custom_power_up.reward_id","Belohnungs-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].type","Nachrichtenteil-Art","enum","Alle Felder","eq neq in nin",[["text","text"],["cheermote","cheermote"],["emote","emote"]]],
  ["twitch.message.fragments[*].text","Nachrichtenteil-Text","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].cheermote.prefix","Cheermote-Präfix","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].cheermote.bits","Cheermote-Bits","int","Alle Felder","eq neq gte lte between in nin",0,"Bits"],
  ["twitch.message.fragments[*].cheermote.tier","Cheermote-Stufe","int","Alle Felder","eq neq gte lte between in nin",0,"Stufe"],
  ["twitch.message.fragments[*].emote.id","Emote-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].emote.emote_set_id","Emote-Set-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].emote.owner_id","Emote-Besitzer-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].emote.format[*]","Emote-Format","enum","Alle Felder","eq neq in nin",[["static","static"],["animated","animated"]]],
  ["twitch.user_login","Nutzer (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Nutzer (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message","Nachricht","text","Häufig","eq neq contains in nin"],
  ["twitch.user_id","Cheerer (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.user_login","Cheerer (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Cheerer (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.reward.title","Belohnung","text","Häufig","eq neq contains in nin"],
  ["twitch.reward.cost","Kanalpunkte-Kosten","int","Häufig","eq neq gte lte between in nin",0,"Punkte"],
  ["twitch.user_input","Eingabe des Zuschauers","text","Häufig","eq neq contains in nin"],
  ["twitch.user_id","Einlöser (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.reward.id","Belohnungs-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.reward.prompt","Belohnungs-Beschreibung","text","Alle Felder","eq neq contains in nin"],
  ["twitch.status","Status","enum","Alle Felder","eq neq in nin",[["unfulfilled","unfulfilled"],["fulfilled","fulfilled"],["canceled","canceled"],["unknown","unknown"]]],
  ["twitch.id","Einlösungs-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.redeemed_at","Einlösezeitpunkt","time","Alle Felder","gte lte between"],
  ["twitch.user_login","Einlöser (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.user_name","Einlöser (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.level","Hype-Train-Level","int","Häufig","eq neq gte lte between in nin",0,"Stufe"],
  ["twitch.total","Gesamtpunkte","int","Häufig","eq neq gte lte between in nin",0,"Subs"],
  ["twitch.type","Hype-Train-Art","enum","Häufig","eq neq in nin",[["treasure","treasure"],["golden_kappa","golden_kappa"],["mythic","mythic"],["regular","regular"]]],
  ["twitch.is_shared_train","Geteilter Train","bool","Häufig","eq"],
  ["twitch.id","Train-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.started_at","Start","time","Alle Felder","gte lte between"],
  ["twitch.top_contributions[*].user_id","Top-Beitragender (Nutzer)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.top_contributions[*].user_login","Top-Beitragender (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.top_contributions[*].user_name","Top-Beitragender (Name)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.top_contributions[*].type","Beitragsart","enum","Alle Felder","eq neq in nin",[["bits","bits"],["subscription","subscription"],["other","other"]]],
  ["twitch.top_contributions[*].total","Beitragshöhe","int","Alle Felder","eq neq gte lte between in nin",0,"Punkte"],
  ["twitch.last_contribution.user_id","Letzter Beitrag (Nutzer)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.last_contribution.user_login","Letzter Beitrag (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.last_contribution.user_name","Letzter Beitrag (Name)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.last_contribution.type","Letzte Beitragsart","enum","Alle Felder","eq neq in nin",[["bits","bits"],["subscription","subscription"],["other","other"]]],
  ["twitch.last_contribution.total","Letzte Beitragshöhe","int","Alle Felder","eq neq gte lte between in nin",0,"Punkte"],
  ["twitch.shared_train_participants[*].broadcaster_user_id","Teilnehmender Kanal (Nutzer)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.shared_train_participants[*].broadcaster_user_login","Teilnehmender Kanal (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.shared_train_participants[*].broadcaster_user_name","Teilnehmender Kanal (Name)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.progress","Fortschritt im Level","int","Häufig","eq neq gte lte between in nin",0,"Punkte"],
  ["twitch.goal","Ziel des Levels","int","Häufig","eq neq gte lte between in nin",0,"Punkte"],
  ["twitch.expires_at","Ablauf","time","Alle Felder","gte lte between"],
  ["twitch.ended_at","Ende","time","Alle Felder","gte lte between"],
  ["twitch.cooldown_ends_at","Cooldown-Ende","time","Alle Felder","gte lte between"],
  ["twitch.message.text","Nachrichtentext","text","Häufig","eq neq contains in nin"],
  ["twitch.chatter_user_id","Chatter (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.chatter_user_login","Chatter (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.chatter_user_name","Chatter (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message_type","Nachrichtenart","enum","Alle Felder","eq neq in nin",[["text","text"],["channel_points_highlighted","channel_points_highlighted"],["channel_points_sub_only","channel_points_sub_only"],["power_ups_message_effect","power_ups_message_effect"],["power_ups_gigantified_emote","power_ups_gigantified_emote"]]],
  ["twitch.badges[*].set_id","Abzeichen","text","Alle Felder","eq neq contains in nin"],
  ["twitch.cheer.bits","Bits in der Nachricht","int","Alle Felder","eq neq gte lte between in nin",0,"Bits"],
  ["twitch.reply.parent_message_id","Antwort auf Nachricht","text","Alle Felder","eq neq contains in nin"],
  ["twitch.channel_points_custom_reward_id","Belohnungs-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.color","Namensfarbe","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message_id","Nachrichten-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.message.fragments[*].text","Nachrichtenteil","text","Alle Felder","eq neq contains in nin"],
  ["ctx.command","Befehl","text","Häufig","eq neq contains in nin"],
  ["ctx.command_args","Befehlsargumente","text","Kontext","eq neq contains in nin"],
  ["twitch.to_broadcaster_user_id","Empfänger (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.viewer_count","Zuschauer des eigenen Kanals","int","Häufig","eq neq gte lte between in nin",0,"Zuschauer"],
  ["twitch.to_broadcaster_user_login","Empfänger (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.to_broadcaster_user_name","Empfänger (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.moderator_user_id","Auslösender Moderator (Nutzer)","id","Alle Felder","eq neq in nin in_list not_in_list"],
  ["twitch.moderator_user_login","Auslösender Moderator (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.moderator_user_name","Auslösender Moderator (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.target_cooldown_ends_at","Ziel-Cooldown-Ende","time","Alle Felder","gte lte between"],
  ["twitch.from_broadcaster_user_id","Absender (Nutzer)","id","Häufig","eq neq in nin in_list not_in_list"],
  ["twitch.viewer_count","Zuschauer des Absenders","int","Häufig","eq neq gte lte between in nin",0,"Zuschauer"],
  ["twitch.from_broadcaster_user_login","Absender (Login)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.from_broadcaster_user_name","Absender (Anzeigename)","text","Alle Felder","eq neq contains in nin"],
  ["twitch.id","Stream-ID","text","Alle Felder","eq neq contains in nin"],
  ["twitch.type","Stream-Art","enum","Alle Felder","eq neq in nin",[["live","live"]]],
  ["twitch.started_at","Stream-Start","time","Alle Felder","gte lte between"],
  ["twitch.message","Testtext","text","Häufig","eq neq contains in nin"],
  ["twitch.is_test","Testereignis","bool","Alle Felder","eq"],
];
const FIELD_KEYS = {
  raid: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19],
  follow: [20,21,22,23,24,25,26,7,8,9,10,11,12,14,15,16,18,19],
  wave: [27,28,29,7,8,9,11,12,15,16,18,19],
  sub: [30,31,32,33,34,24,25,26,7,8,9,35,36,37,38,39,10,11,12,14,15,16,18,19,40,41,42,43,44,45,46,47,48,49,50],
  resub: [30,40,41,42,43,44,45,46,31,33,34,24,25,26,7,8,9,47,35,10,11,12,14,15,16,18,19],
  gift: [51,52,53,54,55,56,57,24,25,26,7,8,9,10,11,12,14,15,16,18,19],
  bits: [58,59,42,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,24,25,26,7,8,9,47,10,11,12,14,15,16,18,19],
  cheer: [58,78,54,79,80,81,24,25,26,7,8,9,47,10,11,12,14,15,16,18,19],
  points: [82,83,84,85,86,87,88,89,90,91,92,24,25,26,7,8,9,47,10,11,12,14,15,16,18,19],
  hype: [93,94,95,96,97,98,99,100,101,102,103,104,105,106,107,108,109,110,111,24,25,26,112,113,114,7,8,9,11,12,15,16,18,19],
  hyperun: [93,94,95,96,97,98,99,100,101,102,103,104,105,106,107,108,109,110,111,24,25,26,112,113,114,7,8,9,11,12,15,16,18,19],
  hypeend: [93,94,95,96,97,98,99,100,101,102,103,104,105,106,107,108,109,110,111,24,25,26,115,116,7,8,9,11,12,15,16,18,19],
  chat: [117,118,119,120,121,122,123,124,125,126,127,67,128,24,25,26,7,8,9,47,129,130,10,11,12,14,15,16,18,19],
  shoutout: [131,132,133,134,135,136,137,98,116,138,24,25,26,7,8,9,10,11,12,14,15,16,17,18,19],
  shoutoutin: [139,140,141,142,98,24,25,26,7,8,9,10,11,12,14,15,16,17,18,19],
  online: [143,144,145,24,25,26,7,8,9,11,12,15,16,18,19],
  offline: [24,25,26,7,8,9,11,12,15,16,18,19],
  test: [146,147,7,8,9,11,12,15,16,18,19],
};
SW.FIELDS = Object.fromEntries(Object.entries(FIELD_KEYS).map(([kind, keys]) => [kind, keys.map((i) => {
  const [field, label, type, group, ops, values, unit, hidden] = FIELD_DEFS[i];
  return { field, label, type, group, ops: ops.split(' '), values: values ? values.map(([value, text]) => ({ value, label: text })) : undefined, unit: unit || null, hidden: !!hidden };
})]));

/* ---------- Beispieldaten ---------- */
const layer = (id, type, name, x, y, w, ht, o = {}) => ({
  id, type, name, text: '', x, y, w, h: ht, size: 5, color: '#f1f5ee', fill: '', radius: 0, align: 'center', hidden: false, locked: false, states: ['normal', 'neutral'], effect: 'none', font: 'sans', outline: 0, shadow: false, maxLines: 0, start: 'now', end: 'finish',
  ...o, in: { kind: 'fade', delay: 0, dur: 400, ...o.in }, out: { kind: 'fade', dur: 300, ...o.out },
});
const alerts = [
  { id: 'a1', name: 'Raid-Banner', ev: 'raid', duration: 7000, layers: [
    layer('l1', 'shape', 'Band', 0, 34, 100, 32, { fill: '#ff7a5c', in: { kind: 'slide-left', dur: 450 } }),
    layer('l3', 'avatar', 'Kopf', 7, 37.5, 14, 25, { size: 10, fill: '#10201f', color: '#ff7a5c', radius: 50, in: { kind: 'pop', delay: 250 } }),
    layer('l4', 'text', 'Name', 24, 38, 68, 16, { text: '{name} raidet rein', size: 11, color: '#10201f', align: 'left', in: { kind: 'slide-up', delay: 300 } }),
    layer('l5', 'text', 'Zahl', 24, 53, 68, 10, { text: 'mit {amount} Leuten im Gepäck', size: 6, color: '#10201f', align: 'left', in: { kind: 'fade', delay: 450 } }),
  ] },
  { id: 'a2', name: 'Sub-Karte', ev: 'sub', duration: 6000, layers: [
    layer('l1', 'shape', 'Karte', 56, 58, 40, 34, { fill: '#182c2b', radius: 4, in: { kind: 'slide-up', dur: 450 } }),
    layer('l3', 'image', 'Motiv', 59, 61.5, 12, 21, { color: '#b69cff', radius: 3, in: { kind: 'zoom', delay: 200 } }),
    layer('l4', 'text', 'Name', 73, 63, 21, 10, { text: '{name}', size: 7.5, align: 'left', in: { delay: 250 } }),
    layer('l5', 'text', 'Monate', 73, 73.5, 21, 8, { text: '{months} Monate Sub', size: 4.4, color: '#b69cff', align: 'left', in: { delay: 350 } }),
    layer('l6', 'text', 'Nachricht', 59, 84, 35, 7, { text: '{message}', size: 3.6, color: '#a3b8b2', align: 'left', in: { delay: 500 } }),
  ] },
  { id: 'a3', name: 'Geschenkregen', ev: 'gift', duration: 8000, layers: [
    layer('l1', 'shape', 'Scheibe', 31, 8, 38, 67.6, { fill: '#ff8fc7', radius: 50, in: { kind: 'pop', dur: 550 } }),
    layer('l2', 'text', 'Zahl', 30, 18, 40, 32, { text: '{amount}', size: 30, color: '#10201f', in: { kind: 'zoom', delay: 200 } }),
    layer('l3', 'text', 'Zeile', 30, 49, 40, 11, { text: 'Subs verschenkt', size: 6, color: '#10201f', in: { delay: 350 } }),
    layer('l4', 'text', 'Name', 26, 78, 48, 14, { text: 'von {name}', size: 8, fill: '#10201f', radius: 7, in: { kind: 'slide-up', delay: 450 } }),
  ] },
  { id: 'a4', name: 'Follow-Leiste', ev: 'follow', duration: 4000, layers: [
    layer('l1', 'shape', 'Leiste', 4, 81, 44, 11, { fill: '#182c2b', radius: 6, in: { kind: 'slide-left' } }),
    layer('l2', 'avatar', 'Kopf', 5, 82.2, 4.9, 8.6, { size: 4, fill: '#4fd6c4', color: '#10201f', radius: 50, in: { kind: 'pop', delay: 200 } }),
    layer('l3', 'text', 'Zeile', 11.5, 81.5, 35, 10, { text: '{name} folgt jetzt', size: 5, align: 'left', in: { delay: 250 } }),
  ] },
  { id: 'a5', name: 'Bits-Ticker', ev: 'bits', duration: 6000, layers: [
    layer('l1', 'shape', 'Band', 0, 0, 100, 10, { fill: '#10201f', in: { kind: 'slide-up', dur: 300 } }),
    layer('l2', 'shape', 'Marke', 0, 0, 17, 10, { fill: '#8fb8ff', in: { kind: 'slide-left', delay: 150 } }),
    layer('l3', 'text', 'Zahl', 0, 0, 17, 10, { text: '{amount} Bits', size: 4.6, color: '#10201f', in: { delay: 300 } }),
    layer('l4', 'text', 'Lauftext', 19, 0, 79, 10, { text: '{name}: {message}', size: 4.4, align: 'left', in: { kind: 'slide-left', delay: 350, dur: 700 } }),
  ] },
  { id: 'a6', name: 'Stiller Gruß', ev: 'points', duration: 5000, layers: [
    layer('l1', 'wave', 'Stimme', 42, 56, 16, 12, { color: '#93d977', in: { delay: 150 } }),
    layer('l2', 'text', 'Nachricht', 10, 70, 80, 12, { text: '{message}', size: 8, in: { kind: 'slide-up' } }),
    layer('l3', 'text', 'Name', 25, 83, 50, 8, { text: '{name}', size: 4.4, color: '#93d977', in: { delay: 250 } }),
  ] },
  { id: 'a7', name: 'Shoutout-Karte', ev: 'shoutout', duration: 7000, layers: [
    layer('l1', 'shape', 'Feld', 6, 12, 46, 30, { fill: '#182c2b', radius: 4, effect: 'particles', color: '#f2dc6b', shadow: true, in: { kind: 'zoom' } }),
    layer('l2', 'text', 'Aufruf', 9, 16, 40, 9, { text: 'Schaut vorbei bei', size: 4.6, color: '#f2dc6b', align: 'left', in: { delay: 200 } }),
    layer('l3', 'text', 'Name', 9, 25, 40, 14, { text: '{name}', size: 10, align: 'left', effect: 'decrypt', maxLines: 1, in: { delay: 300 } }),
  ] },
  { id: 'a8', name: 'Willkommens-Himmel', ev: 'raid', duration: 8000, layers: [
    layer('l1', 'shape', 'Himmel', 0, 0, 100, 100, { fill: '#10201f', effect: 'aurora', in: { dur: 800 } }),
    layer('l2', 'text', 'Titel', 10, 34, 80, 22, { text: 'Neue Runde', size: 17, effect: 'letters', shadow: true, in: { delay: 400 } }),
    layer('l3', 'text', 'Kanal', 20, 58, 60, 10, { text: '{name} ist da', size: 5.5, color: '#e8eee9', effect: 'gloss', in: { kind: 'slide-up', delay: 900 } }),
  ] },
];
{ // Alert-Felder der zweiten Runde, neutrale Szene und Effekte
  const extra = {
    a1: { sound: 'm1', volume: 70, media: ['m7'], voice: { on: true, text: '{name} raidet mit {amount} Leuten', readMessage: false, ai: false, prompt: '' } },
    a2: { sound: 'm2', volume: 55, media: ['m5', 'm8'], durationMode: 'media', voice: { on: true, text: '{name} ist seit {months} Monaten dabei', readMessage: true, ai: false, prompt: '' } },
    a3: { sound: 'm1', volume: 80, media: ['m4'], voice: { on: true, text: '', readMessage: false, ai: true, prompt: 'Bedanke dich kurz und fröhlich bei {name}.' } },
    a4: { sound: 'm2', volume: 40 },
    a5: { sound: 'm3', volume: 60, voice: { on: true, text: '{name} sagt', readMessage: true, ai: false, prompt: '' } },
    a6: { voice: { on: true, text: '', readMessage: true, ai: false, prompt: '' } },
    a7: { sound: 'm6', volume: 50 },
    a8: { sound: 'm6', volume: 65, durationMode: 'fixed' },
  };
  for (const a of alerts) Object.assign(a, { sound: null, volume: 60, durationMode: 'fixed', media: [], box: { x: 0, y: 0, w: 100 }, voice: { on: false, text: '', readMessage: false, ai: false, prompt: '' } }, extra[a.id]);
  const find = (a, name) => alerts.find((x) => x.id === a).layers.find((l) => l.name === name);
  const neutral = (a, from, text) => {
    const l = find(a, from);
    l.states = ['normal'];
    alerts.find((x) => x.id === a).layers.push({ ...structuredClone(l), id: `n-${l.id}`, name: `${from} neutral`, role: undefined, text, states: ['neutral'], effect: 'none' });
  };
  neutral('a1', 'Name', 'Ein Raid kommt rein');
  neutral('a2', 'Name', 'Neu dabei');
  neutral('a3', 'Name', 'aus der Runde');
  neutral('a4', 'Zeile', 'Neuer Follower');
  neutral('a5', 'Lauftext', 'Danke für die Bits');
  neutral('a7', 'Name', 'einem Kanal');
  neutral('a8', 'Kanal', 'Willkommen zusammen');
  // Hauptzeile: hier greift „Eigener Text für diese Regel“
  for (const [a, name] of [['a1', 'Name'], ['a2', 'Name'], ['a3', 'Name'], ['a4', 'Zeile'], ['a5', 'Lauftext'], ['a6', 'Nachricht'], ['a7', 'Name'], ['a8', 'Titel']]) alerts.find((x) => x.id === a).layers.filter((l) => l.name === name).forEach((l) => { l.role = 'main'; });
  find('a2', 'Nachricht').start = 'after-voice';
  find('a1', 'Zahl').end = 'with-voice';
  find('a1', 'Name').effect = 'letters';
  find('a2', 'Nachricht').maxLines = 2;
  find('a3', 'Scheibe').effect = 'particles';
  find('a3', 'Zahl').shadow = true;
  find('a6', 'Nachricht').outline = 0.5;
}

const rule = (id, e, name, conds, outs, o = {}) => ({
  id, ev: e, name, on: true, fixed: false, conds, outs, extras: [], pause: e === 'chat' ? 10 : 0, scope: 'all', priority: 'normal', viewerText: 'alert', ownText: null, ...(e === 'sub' && { gifts: false }), ...o,
});
const c = (field, op, value) => ({ field, op, value });
// Zähler-Schritt einer Regel: welcher Zähler, wie viel („{amount}“ = Menge des Ereignisses)
const count = (name, delta = 1) => ({ kind: 'counter', counter: name, delta, text: `${name} ${delta === '{amount}' ? '+ Menge' : `+${delta}`}` });
const AMOUNT_FIELD = { raid: 'twitch.viewers', follow: null, wave: 'twitch.count', sub: 'ctx.sub_months', resub: 'ctx.sub_months', gift: 'twitch.total', bits: 'twitch.bits', cheer: 'twitch.bits', points: 'twitch.reward.cost', hype: 'twitch.level', hyperun: 'twitch.level', hypeend: 'twitch.level', shoutout: 'twitch.viewer_count', shoutoutin: 'twitch.viewer_count' };
// Nutzerfeld je Ereignisart: beim gestarteten Shoutout zählt der Ziel-Kanal.
const userField = (e, suffix) => [`twitch.${e === 'shoutout' ? 'to' : 'from'}_broadcaster_user_${suffix}`, `twitch.chatter_user_${suffix}`, `twitch.user_${suffix}`].find((n) => SW.FIELDS[e].some((f) => f.field === n)) || `twitch.user_${suffix}`;
SW.AMOUNT_FIELD = AMOUNT_FIELD;
const num = (e, op, n) => c(AMOUNT_FIELD[e], op, n);
const who = (e, names) => c(userField(e, 'name'), 'in', names);
const says = (word) => c('ctx.message', 'contains', word);
const listed = (e, id, op = 'in_list') => c(userField(e, 'id'), op, { list_id: id });
const clock = (from, to, days) => c('ctx.local_time', 'between', { from, to, days }); // days: 1 = Mo … 7 = So
const al = (alert, share = 100) => ({ share, kind: 'alert', alert });
const none = () => ({ share: 100, kind: 'none', alert: null }); // je Weiche ein eigenes Objekt
const rest = (id, e, out) => rule(id, e, 'Sonst', [], [out], { fixed: true });
const rules = [
  rule('r1', 'raid', 'Befreundete Streamer', [listed('raid', 'li4')], [al('a3')], { extras: [{ kind: 'chat', text: 'Willkommen zurück, {name}!' }] }),
  rule('r2', 'raid', 'Großer Raid', [num('raid', 'gte', 50)], [al('a1', 60), al('a3', 30), { share: 10, kind: 'topfi', alert: null, fallback: 'a1', busy: 'fallback' }], { extras: [{ kind: 'obs', text: 'Szene „Raid“ einblenden' }, count('Raids heute')], pause: 30, priority: 'first', ownText: '{name} stürmt mit {amount} Leuten rein' }),
  rule('r3', 'raid', 'Mini-Raid', [num('raid', 'lte', 4)], [al('a4')], { on: false }),
  rest('r4', 'raid', al('a1')),
  rule('r5', 'sub', 'Stammgast-Sub', [listed('sub', 'li1')], [al('a3', 50), al('a2', 50)], { extras: [count('Subs diesen Monat')], gifts: true }),
  rule('r20', 'sub', 'Ein Jahr und mehr', [c('ctx.sub_kind', 'eq', 'renewal'), num('sub', 'gte', 12)], [al('a3')], { viewerText: 'always', scope: 'user', pause: 60, extras: [count('Subs diesen Monat')] }),
  rule('r6', 'sub', 'Mit Nachricht', [says('dabei')], [{ share: 100, kind: 'topfi', alert: null, fallback: 'a2', busy: 'wait' }], { viewerText: 'always' }),
  rule('r38', 'sub', 'Alle Verlängerungen', [c('ctx.sub_kind', 'eq', 'renewal')], [al('a2')], { legacy: true }), // aus der Umstellung, fest vor „Sonst“
  Object.assign(rest('r7', 'sub', al('a2')), { extras: [count('Subs diesen Monat')] }),
  rule('r34', 'follow', 'Bots ohne Alert', [listed('follow', 'li2')], [none()]),
  rule('r8', 'follow', 'Nachteulen', [clock('22:00', '03:00', [5, 6])], [al('a6')]),
  rest('r9', 'follow', al('a4')),
  rule('r22', 'wave', 'Große Welle', [num('wave', 'gte', 20)], [al('a5')], { priority: 'first' }),
  rest('r23', 'wave', al('a4')),
  rule('r10', 'gift', 'Geschenkregen', [num('gift', 'gte', 5), c('twitch.tier', 'in', ['1000', '2000', '3000'])], [al('a3')], { extras: [{ kind: 'chat', text: '{name} verteilt {amount} Subs!' }, count('Subs diesen Monat', '{amount}')], priority: 'first' }),
  rest('r11', 'gift', al('a2')),
  rule('r12', 'bits', 'Ab 100 Bits', [num('bits', 'gte', 100)], [al('a5')], { pause: 10, scope: 'user', viewerText: 'always' }),
  rest('r13', 'bits', none()),
  rule('r24', 'cheer', 'Cheer-Kette', [c('ctx.combo', 'gte', { n: 3, minutes: 5, scope: 'any' })], [al('a3')], { viewerText: 'never' }),
  rest('r25', 'cheer', al('a5')),
  rule('r14', 'points', 'Trink-Erinnerung', [says('trink')], [al('a6')], { extras: [count('Kaffee')] }),
  rest('r15', 'points', none()),
  rule('r26', 'hype', 'Am Wochenende', [clock('00:00', '23:59', [6, 7])], [al('a1')]),
  rest('r27', 'hype', al('a5')),
  rule('r16', 'hyperun', 'Ab Stufe 3', [num('hyperun', 'gte', 3)], [al('a1')], { extras: [{ kind: 'webhook', text: 'Hype an den Discord melden' }], pause: 90 }),
  rest('r17', 'hyperun', none()),
  rest('r28', 'hypeend', al('a5')),
  rule('r35', 'chat', 'Mods zählen Tode', [listed('chat', 'li3'), says('!tot')], [none()], { extras: [count('Tode')] }),
  rule('r36', 'chat', 'Mods zählen Siege', [listed('chat', 'li3'), says('!sieg')], [none()], { extras: [count('Siege')] }),
  rule('r37', 'chat', 'Geburtstagskind', [listed('chat', 'li5')], [al('a3')], { scope: 'user', pause: 3600, extras: [{ kind: 'chat', text: 'Alles Gute, {name}!' }] }),
  rule('r18', 'chat', 'Gute Runde', [says('gg'), c('ctx.blocked', 'eq', false)], [al('a6')], { pause: 120, viewerText: 'always' }),
  rest('r19', 'chat', none()),
  rule('r29', 'shoutout', 'Beim Zocken', [c('ctx.category_name', 'eq', 'Stardew Valley')], [al('a7')]),
  rest('r30', 'shoutout', al('a7')),
  rule('r31', 'shoutoutin', 'Große Bühne', [num('shoutoutin', 'between', [100, 5000])], [al('a7')], { extras: [{ kind: 'chat', text: 'Danke für den Shoutout, {name}!' }] }),
  rest('r32', 'shoutoutin', none()),
];

const KB = 1024;
const MISSING = ['m8']; // Datei fehlt, obwohl ein Alert sie nutzt
function ago(min) { return new Date(Date.now() - min * 60000); }
const media = (id, name, kind, kb, seconds, usedBy, hue) => ({ id, name, kind, size: kb * KB, seconds, usedBy, hue, trashedAt: null, missing: false });
SW.state = {
  rules,
  alerts,
  events: [],
  counters: [
    { id: 'c1', name: 'Raids heute', value: 3, goal: 5, icon: 'raid', color: '#ff7a5c' },
    { id: 'c2', name: 'Subs diesen Monat', value: 128, goal: 200, icon: 'star', color: '#b69cff' },
    { id: 'c3', name: 'Kaffee', value: 7, goal: null, icon: 'target', color: '#93d977' },
    { id: 'c4', name: 'Tode', value: 41, goal: null, icon: 'bolt', color: '#ffa14a' },
    { id: 'c5', name: 'Siege', value: 12, goal: 20, icon: 'target', color: '#c9d3d0' },
  ],
  media: [
    media('m1', 'Fanfare', 'sound', 184, 3.2, ['a1'], 12),
    media('m2', 'Glöckchen', 'sound', 62, 1.1, ['a4'], 170),
    media('m3', 'Münzregen', 'sound', 240, 4.0, ['a5'], 215),
    media('m4', 'Konfetti', 'video', 3900, 5.0, ['a3'], 325),
    media('m5', 'Stern dreht', 'video', 2100, 2.4, ['a2'], 260),
    media('m6', 'Signalhorn', 'sound', 96, 1.8, [], 40),
    media('m7', 'Fuchs winkt', 'image', 410, null, ['a2'], 25),
    media('m8', 'Teekanne', 'image', 188, null, [], 100),
    media('m9', 'Zug fährt ein', 'video', 4700, 6.5, [], 30),
    { ...media('m10', 'Alte Fanfare', 'sound', 150, 2.6, [], 355), trashedAt: ago(60 * 26) },
    { ...media('m11', 'Schneeflocken', 'video', 2800, 4.0, [], 200), trashedAt: ago(60 * 24 * 6) },
    { ...media('m12', 'Regenbogen', 'video', 3100, null, [], 290), missing: true }, // Upload abgebrochen
  ],
  changes: [],
  lists: [
    { id: 'li1', name: 'Stammgäste', members: ['Nordlicht', 'Pixelfuchs', 'Teekanne', 'Mara'] },
    { id: 'li2', name: 'Bots', members: ['Werbebot', 'Musterbot', 'Zählbot'] },
    { id: 'li3', name: 'Mods', members: ['Mara', 'Raider42'] },
    { id: 'li4', name: 'Befreundete Streamer', members: ['Nordlicht', 'Pixelfuchs', 'Kupferkranich'] },
    { id: 'li5', name: 'Geburtstag heute', members: ['Honighase'] },
    { id: 'li6', name: 'Turnierteilnehmer', members: ['Waldotter', 'Salzspecht', 'Glasmolch'] }, // von keiner Regel benutzt
    { id: 'blocklist', name: 'Sperrliste', system: true, members: ['Spambot', 'Werbebot'] }, // Systemliste „blocklist“, nicht löschbar
  ],
  setup: { twitch: true, overlay: true, tested: false },
  account: { id: 'k1', name: 'Beispielkanal' }, // angemeldetes Konto; „fremd“ = jeder andere Kanal
  channels: [ // role: owner|manager|admin · status: active|invited|suspended
    { id: 'k1', name: 'Beispielkanal', role: 'admin', status: 'active', picture: ['#4f7670', '#f1f5ee'] },
    { id: 'k2', name: 'Nordlicht', role: 'admin', status: 'active', picture: ['#28305f', '#8fa3ff'], live: ago(41) },
    { id: 'k3', name: 'Teekanne', role: 'admin', status: 'suspended' },
    { id: 'k4', name: 'moosdachs', role: 'admin', status: 'invited' },
    { id: 'k5', name: 'Funkelwiese', role: 'admin', status: 'active' },
  ],
  channel: 'k1',
  superAdmin: true,
  liveSince: ago(94),
  overlayConnections: 2,
  scene: { format: '16:9', w: 1920, h: 1080, background: 'transparent', topfi: { x: 4, y: 68, w: 18 } },
  blockTerms: ['kauf follower', 'spoiler', 'gratis skins'],
  giftSender: '4711',
  hideAnonymous: false,
  voice: { id: 'de-DE-Neural2-B', speed: 1, sample: 'Danke für den Raid, Raider42!' },
  topfi: { configured: true, enabled: true, subtitles: true, image: 'm7', lastCheck: { at: ago(42), ok: true, text: 'Verbindung steht' }, lastRun: { at: ago(19), ok: true, text: 'Resub von Mara abgegeben' } },
  limits: { queue: 20, chat: 30 },
  followWave: { threshold: 10, window_s: 60 }, // Server-Vorgabe, src/channel/evaluation.ts
  subscriptions: { active: 15, total: 16, sync: { at: ago(130), ok: false, text: 'Ein Abo fehlt: Shoutout erhalten' } },
  team: [{ name: 'Du', role: 'owner' }, { name: 'Jule', role: 'manager' }, { name: 'Kai', role: 'manager' }],
  dirty: new Set(),
};

/* ---------- Ausgabeformate ---------- */
SW.time = (d) => new Date(d).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
SW.num = (n) => Number(n).toLocaleString('de-DE');

/* ---------- Auswertung ---------- */
const unitOf = (e) => SW.EV[e].unit || 'Wert';
const DAYS = [null, 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const norm = (x) => String(x ?? '').normalize('NFKC').toLowerCase();
const isoDay = (d) => d.getDay() || 7;
// Uhrzeit und Wochentag zählen in der Zeitzone des Kanals, nicht in der des Rechners.
const inZone = (d) => new Date(d.toLocaleString('en-US', { timeZone: SW.state.limits.timezone || 'Europe/Berlin' }));
// Alte Form { field: 'amount'|'user'|'text'|'time'|'list'|'combo'|'category', op: 'min'|'max'|'is'|'has'|'not' } wird weiter gelesen.
function upgrade(cond, e) {
  const { field, op } = cond, value = cond.value ?? cond;
  if (field === 'amount') return num(e, { min: 'gte', max: 'lte' }[op] || 'eq', +value);
  if (field === 'user') return who(e, [].concat(value));
  if (field === 'text') return c('ctx.message', op === 'is' ? 'eq' : 'contains', value);
  if (field === 'time') return clock(value.from, value.to, (value.days?.length ? value.days : [1, 2, 3, 4, 5, 6, 7]).map((d) => d || 7));
  if (field === 'list') return listed(e, value.list ?? value.list_id, op === 'not' ? 'not_in_list' : 'in_list');
  if (field === 'combo') return c('ctx.combo', 'gte', { n: value.count, minutes: value.minutes, scope: 'any' });
  if (field === 'category') return c('ctx.category_name', 'eq', value);
  return cond;
}
// Wie src/rules.ts: gesperrt ist die Person (Sperrliste, oder ein Sperrbegriff im Namen), nie der Nachrichtentext.
SW.isBlocked = (user) => !!user && (SW.state.lists.some((l) => l.system && l.members.some((m) => norm(m) === norm(user))) || SW.state.blockTerms.some((t) => norm(user).includes(norm(t))));
// Wert eines Katalogfelds beim Beispielereignis; values[field] überschreibt.
function actual(field, e, v, cond) {
  if (field in v) return v[field];
  const sm = String(v.text || '');
  const since = (min) => SW.state.events.filter((x) => x.ev === e && !x.test && !x.of && x.at >= Date.now() - min * 60000);
  if (field === 'ctx.message' || field === 'twitch.message.text' || field === 'twitch.user_input') return sm;
  if (field === 'ctx.command') return sm.startsWith('!') ? sm.split(/\s+/)[0] : '';
  if (field === 'ctx.command_args') return sm.startsWith('!') ? sm.split(/\s+/).slice(1).join(' ') : '';
  if (field === 'ctx.blocked') return SW.isBlocked(v.user);
  if (field === 'ctx.local_time') return inZone(new Date(v.at || Date.now()));
  if (field === 'ctx.combo') return v.combo ?? 1 + since(cond.value.minutes).filter((x) => cond.value.scope !== 'same_user' || x.user === v.user).length;
  if (field === 'ctx.event_rate') return 1 + since(1).length;
  if (field === 'ctx.session_count') return 1 + since(360).length;
  if (field === 'ctx.session_amount') return since(360).reduce((sum, x) => sum + (+x.amount || 0), +v.amount || 0);
  if (field === 'ctx.category_name') return v.category ?? 'Just Chatting';
  if (field === 'ctx.sub_kind') return e === 'resub' || v.amount > 1 ? 'renewal' : 'new';
  if (field === 'ctx.first_sub') return e === 'sub' && !(v.amount > 1);
  if (field === 'ctx.is_live') return SW.liveState ? SW.liveState() === 'live' : true;
  if (['ctx.same_game', 'ctx.upgrade', 'twitch.is_anonymous', 'twitch.is_gift'].includes(field)) return false;
  if (field === 'ctx.role') return [];
  if (field === 'ctx.raid_count') return 1;
  if (field === 'ctx.account_age_days') return 400;
  if (field === 'twitch.tier') return '1000';
  if (field === AMOUNT_FIELD[e] || /(sub_months|sub_streak_months|cumulative_months|streak_months|duration_months|cumulative_total|cheer\.bits)$/.test(field)) return v.amount ?? undefined;
  if (['id', 'login', 'name'].some((suffix) => field === userField(e, suffix))) return v.user;
  return undefined;
}
function check(raw, e, v) {
  const cond = upgrade(raw, e);
  const { field, op, value } = cond;
  const def = SW.FIELDS[e].find((f) => f.field === field);
  const label = def?.label || field, opText = SW.OPS[op] || op;
  const got = actual(field, e, v, cond);
  if (got === undefined || got === null) return [false, `${label} liegt bei diesem Ereignis nicht vor`];
  if (field === 'ctx.local_time') {
    const { from, to, days } = value, now = SW.time(got), day = isoDay(got);
    const activeDay = from > to && now <= to ? (day === 1 ? 7 : day - 1) : day; // nach Mitternacht zählt der Vortag
    const ok = days.includes(activeDay) && (from <= to ? now >= from && now <= to : now >= from || now <= to);
    return [ok, `${DAYS[day]} ${now} liegt ${ok ? '' : 'nicht '}zwischen ${from} und ${to} (${days.map((d) => DAYS[d]).join(', ')})`];
  }
  if (field === 'ctx.combo') return [got >= value.n, `${got} von ${value.n} Ereignissen in ${value.minutes} Minuten${value.scope === 'same_user' ? ' von derselben Person' : ''}`];
  const text = (x) => def?.values?.find((o) => o.value === x)?.label ?? (typeof x === 'boolean' ? (x ? 'Ja' : 'Nein') : typeof x === 'number' ? SW.num(x) : String(x));
  const shown = [].concat(got).map(text).join(', ') || 'leer';
  const eq = (a, b) => (typeof a === 'string' || typeof b === 'string' ? norm(a) === norm(b) : a === b);
  const inList = (arr) => [].concat(got).some((g) => [].concat(arr).some((x) => eq(g, x)));
  if (op === 'in_list' || op === 'not_in_list') {
    const list = SW.state.lists.find((l) => l.id === value.list_id);
    const member = !!list && inList(list.members);
    return [op === 'in_list' ? member : !member, `${shown} ${member ? 'steht' : 'steht nicht'} auf „${list?.name || 'gelöschte Liste'}“`];
  }
  const at = (x) => (def?.type === 'time' ? Date.parse(x) : +x);
  const ok = op === 'eq' || op === 'in' ? inList(value) : op === 'neq' || op === 'nin' ? !inList(value)
    : op === 'contains' ? norm(got).includes(norm(value))
      : op === 'gte' ? at(got) >= at(value) : op === 'lte' ? at(got) <= at(value)
        : op === 'between' && at(got) >= at(value[0]) && at(got) <= at(value[1]);
  const all = [].concat(value);
  const want = op === 'between' ? all.map(text).join(' und ') : all.slice(0, 3).map(text).join(', ') + (all.length > 3 ? ` und ${all.length - 3} weitere` : '');
  return [ok, `${label} „${shown}“: ${ok ? '' : 'nicht '}${opText} ${want}`];
}
function pick(outs) {
  let r = Math.random() * outs.reduce((s, o) => s + o.share, 0);
  return outs.find((o) => (r -= o.share) < 0) || outs[0] || null;
}
// opts wie beim Server: ruleId prüft nur diese Weiche (auch ausgeschaltet), choice erzwingt ihren Ausgang (Index).
// „Als Geschenk“ getestet ist ein Geschenk-Ereignis, kein Sub.
const asEvent = (e, v) => (e === 'sub' && v['twitch.is_gift'] ? 'gift' : e);
// Reihenfolge wie src/shared/gift-rules.ts: Geschenk-Weichen, Sub-Weichen mit Geschenk-Schalter, Geschenk-„Sonst“.
const rulesFor = (track) => {
  const own = SW.state.rules.filter((r) => r.ev === track);
  return track === 'gift' ? [...own.filter((r) => !r.fixed), ...SW.state.rules.filter((r) => r.ev === 'sub' && r.gifts), ...own.filter((r) => r.fixed)] : own;
};
SW.evaluate = (e, values = {}, { ruleId, choice = values.force, skipConditions = false } = {}) => {
  e = asEvent(e, values);
  const v = { ...SW.EV[e].sample, ...values };
  const trace = [];
  const blocked = SW.isBlocked(v.user);
  if (blocked && e === 'chat') return { trace, rule: null, out: null, blocked, reason: 'blocked' };
  const track = e === 'resub' ? 'sub' : e; // eine gemeinsame Regelliste; Stream-Ereignisse haben keine
  for (const r of rulesFor(track)) {
    if (ruleId ? r.id !== ruleId : !r.on) continue;
    const results = r.conds.map((cond) => (r.ev !== track && !SW.FIELDS[e].some((d) => d.field === upgrade(cond, r.ev).field)
      ? [false, `${SW.FIELDS[r.ev].find((d) => d.field === upgrade(cond, r.ev).field)?.label || cond.field} liegt bei diesem Ereignis nicht vor`] : check(cond, e, v)));
    const miss = results.find(([ok]) => !ok);
    const why = r.fixed ? 'Endstation' : miss ? miss[1] : results.map((x) => x[1]).join(', ') || 'Keine Bedingung';
    const conds = r.conds.map((raw, i) => {
      const cond = upgrade(raw, e);
      return { field: cond.field, label: SW.FIELDS[e].find((d) => d.field === cond.field)?.label || cond.field, value: structuredClone(actual(cond.field, e, v, cond) ?? null), ok: results[i][0], text: results[i][1] };
    });
    trace.push({ rule: r.id, ok: !miss, why, conds });
    if (miss && !skipConditions) continue;
    const forced = choice !== undefined && choice !== null && choice !== '';
    if (forced && !r.outs[choice]) return { trace, rule: null, out: null, blocked, reason: 'choice' }; // nie still auf Zufall
    const drawn = forced ? +choice : Math.max(0, r.outs.indexOf(pick(r.outs))); // der gezogene Index zählt überall
    let out = r.outs[drawn];
    // Gesperrte Personen gehen nie an Topfi: es spielt der Ersatz-Alert.
    if (blocked && out?.kind === 'topfi') out = { share: out.share, kind: out.fallback ? 'alert' : 'none', alert: out.fallback || null };
    return { trace, rule: r.id, out, variant: drawn + 1, blocked, ...(r.ownText && { ownText: r.ownText }) };
  }
  return { trace, rule: null, out: null, blocked };
};
let evId = 0;
/* history.state: received queued playing played failed topfi blocked skipped · actions.state: done failed pending */
const PATHS = { played: ['received', 'queued', 'playing', 'played'], queued: ['received', 'queued'], failed: ['received', 'queued', 'playing', 'failed'], topfi: ['received', 'queued', 'topfi'], blocked: ['received', 'blocked'], skipped: ['received', 'skipped'] };
const EVENTSUB = { raid: 'channel.raid', follow: 'channel.follow', wave: 'alertwerk.follow_wave', sub: 'channel.subscribe', resub: 'channel.subscription.message', gift: 'channel.subscription.gift', bits: 'channel.bits.use', cheer: 'channel.cheer', points: 'channel.channel_points_custom_reward_redemption.add', hype: 'channel.hype_train.begin', hyperun: 'channel.hype_train.progress', hypeend: 'channel.hype_train.end', chat: 'channel.chat.message', shoutout: 'channel.shoutout.create', shoutoutin: 'channel.shoutout.receive', online: 'stream.online', offline: 'stream.offline', test: 'alertwerk.test' };
const versions = new Map(); // Regel-ID → { json, n }: zählt hoch, sobald die Weiche anders aussieht
const versionOf = (r) => {
  const json = JSON.stringify(r), v = versions.get(r.id);
  if (!v || v.json !== json) versions.set(r.id, { json, n: (v?.n || 0) + 1 });
  return versions.get(r.id).n;
};
// Zeitpunkte der Stationen; der letzte ist das Ende des Ereignisses.
const timed = (at, state) => PATHS[state].map((st, i) => ({ at: new Date(at.getTime() + i * i * 700), state: st }));
const record = (e, values, test, at, outcome, { alertId, runActions = !test, ruleId, choice, skipConditions, mediaId } = {}) => {
  const v = { ...SW.EV[e].sample, ...values };
  const res = alertId // erzwungener Alert: keine Regel wird gelesen oder berührt
    ? { trace: [], rule: null, out: { share: 100, kind: 'alert', alert: alertId }, forced: true, blocked: SW.isBlocked(v.user) }
    : SW.evaluate(e, { ...v, at }, { ruleId, choice, skipConditions });
  const state = outcome || (res.reason === 'blocked' ? 'blocked' : res.out?.kind === 'alert' ? 'played' : res.out?.kind === 'topfi' ? 'topfi' : 'skipped');
  const r = SW.state.rules.find((x) => x.id === res.rule);
  const alert = SW.state.alerts.find((a) => a.id === res.out?.alert);
  const media = (alert?.media || []).map((id) => SW.state.media.find((m) => m.id === id)).filter(Boolean);
  const medium = mediaId ? SW.state.media.find((m) => m.id === mediaId) : media[Math.floor(Math.random() * media.length)];
  const extras = [...(r?.extras || []), ...(res.out?.extras || [])];
  const history = timed(at, state);
  // Die gespielte Szene bleibt am Ereignis: „Nochmal abspielen“ nimmt genau sie.
  const scene = alert ? { ...alert, layers: alert.layers.map(({ hidden, off, locked, ...l }) => l), media: medium ? [medium.id] : [] } : null;
  const item = structuredClone({
    scene, id: `e${++evId}`, ev: e, user: v.user, amount: v.amount, text: v.text, at, end: history.at(-1).at, test, ...res,
    state, history,
    ...(r && { ruleName: r.name, ruleVersion: versionOf(r), ruleSnapshot: r }),
    weight: res.out?.share ?? null,
    medium: medium ? { id: medium.id, name: medium.name } : null,
    actions: state === 'blocked' ? [] : extras.map((x, i) => (runActions
      ? { label: x.text, state: state === 'queued' ? 'pending' : state === 'failed' && !i ? 'failed' : 'done' }
      : { label: `${x.text ?? x.kind} (nicht ausgeführt)`, state: 'skipped' })),
    payload: { subscription: { type: EVENTSUB[e], version: '1' }, event: { user_name: v.user, broadcaster_user_name: SW.state.channels.find((x) => x.id === SW.state.channel)?.name, ...(v.amount !== null && { amount: v.amount }), ...(v.text && { message: { text: v.text } }) } },
  });
  SW.state.events.unshift(mask(item));
  return item;
};
// Gesperrte Person: ihr Text steht nirgends im Klartext (wie src/channel/admin.ts, maskEventPayload und maskDecisionTrace).
const MASK = '[maskiert]';
const VIEWER_FIELD = /^(ctx\.(message|command|command_args)|twitch\.(message|message\..*|user_input))$/;
function mask(item) {
  if (!item.blocked) return item;
  if (item.text) item.text = MASK;
  if (item.tts) item.tts.text = MASK;
  for (const k of ['message', 'user_input']) if (item.payload?.event?.[k]) item.payload.event[k] = MASK;
  for (const r of item.trace || []) {
    const hit = r.conds.filter((x) => VIEWER_FIELD.test(x.field));
    if (!hit.length) continue;
    hit.forEach((x) => Object.assign(x, { value: MASK, text: `${x.label}: ${MASK}` }));
    r.why = r.conds.find((x) => !x.ok)?.text ?? r.conds.map((x) => x.text).join(', ');
  }
  return item;
}
// Gibt immer eine Kopie zurück: Wer das Ergebnis ändert, ändert weder Protokoll noch Regeln.
// Das Overlay kennt nur Gespeichertes: Weichen, Alerts und Listen kommen für die Dauer von run() aus dem Speicherstand.
// (Zähler und Listen speichern ohnehin sofort.) Ein Entwurf wird mit SW.evaluate oder { saved: false } geprüft.
const withSaved = (run) => {
  const keys = ['rules', 'alerts', 'lists', 'blockTerms'], draft = keys.map((k) => SW.state[k]);
  keys.forEach((k) => { SW.state[k] = snapshot[k]; });
  try { return run(); } finally { keys.forEach((k, i) => { SW.state[k] = draft[i]; }); }
};
// Ein erzwungenes Medium (force_media_id, src/index.ts) muss zur Medienliste des erzwungenen Alerts gehören;
// ohne Liste zählt das Medium seiner Ebene. Sonst wird nichts gesendet, nie ersatzweise gelost.
const mayForce = ({ alertId, mediaId }) => {
  const a = SW.state.alerts.find((x) => x.id === alertId);
  const list = a?.media?.length ? a.media : a?.layers.map((l) => l.mediaId) || [];
  return list.includes(mediaId) && SW.state.media.some((m) => m.id === mediaId && !m.trashedAt);
};
SW.fire = (e, values = {}, { test = true, saved = test, ...opts } = {}) => {
  const make = () => record(asEvent(e, values), values, test, new Date(), undefined, opts);
  if (opts.mediaId && !(saved ? withSaved(() => mayForce(opts)) : mayForce(opts))) {
    SW.toast('Nicht gesendet: Das Medium gehört nicht zur Medienliste des Alerts.', { icon: 'warning', tone: 'error' });
    return null;
  }
  const item = structuredClone(saved ? withSaved(make) : make());
  emit('event', item);
  return item;
};
// Wie src/channel/admin.ts, replayEvent: Sperren von heute, Szene von damals, Limit je Kanal; nur Gelungenes zählt.
const replayTimes = new Map();
const recentReplays = () => (replayTimes.get(SW.state.channel) || []).filter((t) => t > Date.now() - 60000);
const sceneOf = (src) => (src.scene !== undefined ? src.scene : snapshot.alerts.find((x) => x.id === src.out?.alert) || null);
// '' oder replay_blocked · replay_scene_unavailable · replay_rate_limited · replay_queue_full
SW.replayError = (entryId) => {
  const src = SW.state.events.find((x) => x.id === entryId);
  if (!src) return 'replay_scene_unavailable';
  const spoken = norm(src.tts?.text ?? src.ownText ?? src.text);
  if (src.state === 'blocked' || SW.isBlocked(src.user) || SW.state.blockTerms.some((t) => spoken.includes(norm(t)))) return 'replay_blocked';
  if (!sceneOf(src)) return 'replay_scene_unavailable';
  if (recentReplays().length >= 5) return 'replay_rate_limited';
  if (SW.state.events.filter((x) => x.state === 'queued').length >= snapshot.limits.queue) return 'replay_queue_full';
  return '';
};
// Neues Ereignis mit eigener Zeit und Verweis (of) auf das Original: eigener Entscheidungsgrund, keine Aktionen.
SW.replay = (entryId) => {
  if (SW.replayError(entryId)) return null;
  const src = SW.state.events.find((x) => x.id === entryId);
  const at = new Date(), history = timed(at, 'played');
  const item = { ...structuredClone(src), scene: structuredClone(sceneOf(src)), id: `e${++evId}`, of: entryId, by: 'Du', at, end: history.at(-1).at, state: 'played', history,
    trace: [], reason: 'replay', forced: false, actions: [] };
  replayTimes.set(SW.state.channel, [...recentReplays(), Date.now()]);
  SW.state.events.unshift(item);
  const copy = structuredClone(item);
  emit('event', copy);
  return copy;
};
// Bühne eines Ereignisses: gespeicherte Szene, damalige Werte, neutral bei Gesperrten.
SW.stageEvent = (e, { play = false } = {}) => SW.stage(sceneOf(e) || e.out?.alert, { state: e.blocked ? 'neutral' : 'normal', play, ownText: e.ownText || undefined,
  values: { ev: e.ev, name: e.user, amount: e.amount, message: e.text || '' } });
// Alle Stellen, die ein Medium nutzen (Entwurf und gespeicherter Stand): [{ type, id, label, icon, go }]
SW.mediaUse = (mediaId) => {
  const uses = new Map();
  const add = (type, id, label, icon, go) => uses.set(`${type}:${id}`, { type, id, label, icon, go });
  for (const data of [snapshot, SW.state]) {
    for (const a of data.alerts) {
      const go = () => SW.go('alerts', { id: a.id });
      if ((a.media || []).includes(mediaId)) add('alert', a.id, `Alert „${a.name}“, Medienliste`, 'alerts', go);
      if (a.sound === mediaId) add('sound', a.id, `Alert „${a.name}“, Ton`, 'alerts', go);
      for (const l of a.layers) if (l.mediaId === mediaId) add('layer', `${a.id}/${l.id}`, `Alert „${a.name}“, Ebene „${l.name}“`, 'alerts', go);
    }
    if (data.topfi?.image === mediaId) add('topfi', 'topfi', 'Topfi-Vorschaubild', 'topfi', () => SW.go('channel', { tab: 'topfi' }));
    const s = data.scene;
    const bg = s.background === 'image' && (s.bgMedia || data.media.find((m) => m.kind === 'image' && !m.trashedAt)?.id);
    if (bg === mediaId) add('scene', 'scene', 'Szene, Hintergrund', 'alerts', () => SW.go('alerts', { tab: 'scene' }));
  }
  return [...uses.values()];
};
SW.savedRules = () => snapshot.rules; // Verwendung zählt Entwurf und Speicherstand (in_use)
[ // [Art, Minuten her, Name, Zahl, Text, Verlauf]
  ['online', 4350, 'Beispielkanal'], ['follow', 4300, 'Mara'], ['raid', 4210, 'Nordlicht', 31],
  ['test', 700, 'Testperson', null, 'Das ist ein Test'], ['offline', 4100, 'Beispielkanal'], ['online', 1620, 'Beispielkanal'], ['offline', 1380, 'Beispielkanal'], ['wave', 1560, 'Teekanne', 25], ['resub', 1490, 'Teekanne', 7, 'Bin wieder da'], ['shoutoutin', 1440, 'Pixelfuchs', 120], ['cheer', 1405, 'Raider42', 100, 'Weiter so', 'failed'],
  ['online', 190, 'Beispielkanal'], ['follow', 96, 'Nordlicht'], ['chat', 88, 'Teekanne', null, 'hallo zusammen'], ['sub', 81, 'Pixelfuchs', 3],
  ['bits', 74, 'Mara', 50, 'kleiner Gruß'], ['raid', 66, 'Pixelfuchs', 22], ['points', 59, 'Teekanne', 800, 'Trink mal was'],
  ['chat', 52, 'Werbebot', null, 'kauf follower jetzt', 'blocked'], ['follow', 47, 'Mara'], ['gift', 41, 'Nordlicht', 10],
  ['hype', 37, 'Mara', 1], ['hyperun', 36, 'Mara', 3], ['cheer', 30, 'Pixelfuchs', 200, 'Zug läuft'], ['bits', 28, 'Pixelfuchs', 500, 'Für die Kaffeekasse'],
  ['hypeend', 24, 'Mara', 4], ['resub', 19, 'Mara', 14, 'Schon wieder ein Jahr dabei', 'topfi'], ['shoutout', 15, 'Nordlicht', 38],
  ['chat', 12, 'Pixelfuchs', null, 'gg, was für eine Runde'], ['raid', 7, 'Raider42', 64, '', 'played'], ['follow', 2, 'Teekanne'],
  ['gift', 1, 'Raider42', 5, '', 'queued'],
].forEach(([e, min, user, amount = null, text = '', outcome]) => record(e, { user, amount, text }, false, ago(min), outcome));

/* ---------- Ereignisse, Speichern ---------- */
const listeners = { event: new Set(), change: new Set() };
SW.on = (name, fn) => {
  (listeners[name] ||= new Set()).add(fn);
  return () => listeners[name].delete(fn);
};
function emit(name, data) {
  for (const fn of [...(listeners[name] || [])]) {
    try { fn(data); } catch (err) { console.error(err); }
  }
}
const SAVED = ['rules', 'alerts', 'counters', 'media', 'lists', 'setup', 'channels', 'channel', 'scene', 'blockTerms', 'giftSender', 'hideAnonymous', 'voice', 'topfi', 'limits', 'subscriptions', 'team', 'followWave'];
const AREAS = { rules: 'Regeln', alerts: 'Alerts', scene: 'Szene', counters: 'Zähler', media: 'Medien', lists: 'Listen', blockTerms: 'Sperrbegriffe', giftSender: 'Geschenke', hideAnonymous: 'Geschenke', voice: 'Stimme', material: 'Material', channel: 'Kanal', setup: 'Kanal', limits: 'Grenzen', followWave: 'Follow-Welle', subscriptions: 'Abos', team: 'Team', topfi: 'Topfi' };
// Welche Daten zu einem Bereich gehören (für „Neu laden“ im Konfliktdialog); sonst alle.
const AREA_KEYS = { rules: ['rules'], alerts: ['alerts'], scene: ['scene'], counters: ['counters'], media: ['media'], lists: ['lists', 'blockTerms', 'giftSender', 'hideAnonymous'], blockTerms: ['blockTerms'], giftSender: ['giftSender'], hideAnonymous: ['hideAnonymous'], setup: ['setup'], subscriptions: ['subscriptions'], material: ['counters', 'media', 'lists'], voice: ['voice'], topfi: ['topfi'], limits: ['limits'], followWave: ['followWave'], team: ['team'], channel: ['setup', 'subscriptions'] };
/* ---------- Füllstände „Voll“ und „Grenze“ (ui-konzept-stellwerk.md, „Muss auch voll bedienbar bleiben“) ---------- */
const FILL = {
  full: { conds: 5, sub: 5, outs: 5, extras: 4, rules: 15, alt: 20, layers: 12, alerts: 30, media: 60, lists: 15, members: 500, counters: 15, events: 150, changes: 300, channels: 30, name: 40, team: 8, terms: 40, trash: 8 },
  max: { conds: 12, sub: 13, outs: 8, extras: 8, rules: 100, alt: 100, layers: 24, alerts: 100, media: 100, lists: 100, members: 5000, counters: 30, events: 600, changes: 2000, channels: 30, name: 80, team: 30, terms: 200, trash: 30 },
};
const FIRST = ['Nord', 'Pixel', 'Tee', 'Mond', 'Wald', 'Funken', 'Nebel', 'Kupfer', 'Winter', 'Sturm', 'Honig', 'Glas', 'Moos', 'Stern', 'Regen', 'Salz', 'Feder', 'Kiesel', 'Amber', 'Flut'];
const LAST = ['licht', 'fuchs', 'kanne', 'wolf', 'läufer', 'falke', 'igel', 'otter', 'rabe', 'specht', 'luchs', 'dachs', 'kranich', 'biber', 'marder', 'uhu', 'hirsch', 'molch', 'eule', 'hase'];
const person = (i) => `${FIRST[i % 20]}${LAST[(i * 7 + Math.floor(i / 20)) % 20]}${i >= 400 ? Math.floor(i / 400) + 1 : ''}`;
const longName = (i, n) => Array.from({ length: 30 }, (_, k) => FIRST[(i + k * 3) % 20] + LAST[(i * 5 + k + Math.floor(i / 20)) % 20]).join('').slice(0, n);
const TOPICS = ['Bosskampf', 'Morgenrunde', 'Speedrun', 'Kochabend', 'Bastelstunde', 'Nachtschicht', 'Community', 'Turnier', 'Rückblick', 'Überraschung', 'Sonntagsrunde', 'Jubiläum'];
const STYLES = ['Banner', 'Karte', 'Leiste', 'Ticker', 'Einblendung', 'Vollbild', 'Ecke', 'Spruchband'];
const title = (i) => `${TOPICS[i % 12]} ${STYLES[(i * 3 + Math.floor(i / 12)) % 8]}${i >= 96 ? ' 2' : ''}`;
const THEMES = [...TOPICS, 'Angelrunde', 'Retro', 'Koop', 'Zuschauerspiel', 'Musik', 'Zeichnen', 'Quiz', 'Horror', 'Aufbau', 'Frühschicht', 'Wochenend', 'Spenden'];
const mix = (i, words) => `${THEMES[i % 24]}-${words[(i + Math.floor(i / 24)) % words.length]}`; // eindeutig bis 24 × Wortzahl, wenn die Wortzahl 24 teilt
const GROUPS = ['Crew', 'Fans', 'Helfer', 'Gäste', 'Team', 'Runde'];
const THINGS = { image: ['Banner', 'Rahmen', 'Sticker', 'Hintergrund', 'Wappen', 'Karte'], video: ['Jubel', 'Einzug', 'Explosion', 'Konfetti', 'Tanz', 'Abspann'], sound: ['Fanfare', 'Gong', 'Applaus', 'Trommelwirbel', 'Glocke', 'Lacher'] };
const COUNTERS = ['Umarmungen', 'Lacher', 'Fehlversuche', 'Bosse besiegt', 'Runden', 'Kekse', 'Trinkpausen', 'Patzer', 'Songwünsche', 'Clips', 'Neue Follower', 'Geschenkte Subs', 'Bits heute', 'Schreckmomente', 'Speicherstände', 'Fänge', 'Kochpannen', 'Liegestütze', 'Dehnpausen', 'Erfolge', 'Level-Aufstiege', 'Zuschauerfragen', 'Witze', 'Neustarts', 'Abstürze'];
const LAYERS = { text: ['Überschrift', 'Unterzeile', 'Name', 'Betrag', 'Nachricht', 'Dank', 'Hinweis', 'Datum', 'Gruß', 'Zusatz'], shape: ['Rahmen', 'Balken', 'Fläche', 'Glanz', 'Schatten'], image: ['Logo', 'Sticker', 'Wappen', 'Maskottchen', 'Pokal'], wave: ['Stimme', 'Wellenform', 'Pegel', 'Echo', 'Tonspur'] };
const LONGTEXT = 'Das war wirklich die beste Runde seit Wochen, ich musste so lachen als die Brücke eingestürzt ist und alle gleichzeitig geschrien haben. Bitte mehr davon! '.repeat(3).slice(0, 480);
const many = (n, fn) => Array.from({ length: Math.max(0, n) }, (_, i) => fn(i));

function fillDemo(level) {
  const F = FILL[level], S = SW.state;
  const longAt = (i, every) => i % every === every - 1;

  // Medien
  S.media.push(...many(F.media - S.media.filter((m) => !m.trashedAt).length, (i) => {
    const kind = ['image', 'video', 'image', 'sound', 'video'][i % 5];
    const name = longAt(i, 9) ? longName(i, F.name) : mix(i, THINGS[kind]);
    return media(`m${i + 100}`, name, kind, 40 + ((i * 397) % 4800), kind === 'image' ? null : 1 + (i % 9), [], (i * 47) % 360);
  }));

  // Alerts
  const base = S.alerts.slice();
  S.alerts.push(...many(F.alerts - base.length, (i) => ({ ...structuredClone(base[i % base.length]), id: `a${i + 100}`, name: longAt(i, 6) ? longName(i + 3, F.name) : title(i) })));

  // Ein Alert bekommt alle Ebenen und alternativen Medien
  const big = S.alerts.find((a) => a.id === 'a1');
  const used = {};
  big.layers.push(...many(F.layers - big.layers.length, (i) => {
    const type = ['text', 'shape', 'image', 'text', 'wave'][i % 5];
    const name = longAt(i, 5) ? longName(i + 9, F.name) : LAYERS[type][(used[type] = (used[type] ?? -1) + 1) % LAYERS[type].length];
    return layer(`x${i}`, type, name, 3 + (i % 6) * 16, i % 12 < 6 ? 4 + Math.floor(i / 6) * 9 : 72 + Math.floor((i % 6) / 3) * 12, 14, 9, {
      text: type === 'text' ? TOPICS[i % 12] : '', size: 3.6, fill: type === 'shape' ? '#223a38' : '', color: '#f1f5ee', radius: 2,
      hidden: longAt(i, 4), locked: longAt(i, 7), in: { delay: i * 60 },
    });
  }));
  const live = S.media.filter((m) => !m.trashedAt);
  const pool = [...live.filter((m) => m.kind !== 'sound'), ...live.filter((m) => m.kind === 'sound')];
  big.media = pool.slice(0, F.alt).map((m) => m.id);
  live.forEach((m, i) => {
    const used = new Set(m.usedBy);
    if (big.media.includes(m.id)) used.add(big.id);
    else if (i % 3 === 0) used.add(S.alerts[i % S.alerts.length].id);
    m.usedBy = [...used];
  });

  // Listen
  S.lists[0].members = [...new Set([...S.lists[0].members, ...many(F.members, person)])].slice(0, F.members);
  S.lists[0].members[5] = longName(4, F.name);
  S.lists[1].members.push(...many(40, (i) => `${person(i + 23)}bot`));
  S.lists.push(...many(F.lists - S.lists.length, (i) => ({ id: `li${i + 100}`, name: longAt(i, 5) ? longName(i + 11, F.name) : mix(i, GROUPS), members: many((i * 7) % 43, (k) => person(i * 11 + k)) })));

  // Zähler
  S.counters.push(...many(F.counters - S.counters.length, (i) => {
    const e = SW.FAMILIES[i % SW.FAMILIES.length].kinds[0];
    return { id: `c${i + 100}`, name: longAt(i, 4) ? longName(i + 2, F.name) : COUNTERS[i % COUNTERS.length], value: (i * 137) % 9000, goal: i % 3 ? null : 10000, icon: SW.EV[e].icon, color: SW.EV[e].color };
  }));

  // Regeln: Raid bekommt die vielen
  const alertId = (i) => S.alerts[i % S.alerts.length].id;
  const extra = (i) => {
    const kind = ['counter', 'chat', 'obs', 'webhook'][i % 4];
    if (kind === 'counter') return count(S.counters[i % S.counters.length].name, 1 + (i % 3));
    return { kind, text: { chat: `Danke {name}, schön dass ihr da seid! ${LONGTEXT.slice(0, 40 + i * 30)}`, obs: `Szene „${longName(i, 30)}“ einblenden`, webhook: `${THEMES[(i + 3) % 24]} an den Discord melden` }[kind] };
  };
  const names = many(10, (i) => person(i * 3 + 1));
  const CONDS = [
    who('raid', names), num('raid', 'gte', 5), clock('18:00', '03:00', [4, 5, 6]), listed('raid', 'li1'), c('ctx.category_name', 'in', ['Just Chatting', 'Stardew Valley']),
    c('ctx.combo', 'gte', { n: 3, minutes: 15, scope: 'same_user' }), c('ctx.raid_count', 'between', [1, 500]), listed('raid', 'li2', 'not_in_list'),
    c('ctx.is_live', 'eq', true), c('ctx.role', 'nin', ['vip', 'mod']), c('twitch.from_broadcaster_user_login', 'contains', longName(3, 12)), c('ctx.account_age_days', 'gte', 30),
    c('ctx.blocked', 'eq', false), c('ctx.session_count', 'lte', 20),
  ];
  const SUBS = [
    c('ctx.sub_kind', 'in', ['new', 'renewal']), c('twitch.tier', 'neq', '3000'), num('sub', 'gte', 1), c('ctx.sub_streak_months', 'between', [0, 120]), c('ctx.first_sub', 'eq', false),
    c('ctx.upgrade', 'eq', false), c('ctx.upgrade_kind', 'in', ['tier', 'prime']), c('ctx.previous_tier', 'eq', '1000'), c('ctx.duration_months', 'lte', 12), says('dabei'),
    clock('00:00', '23:59', [1, 2, 3, 4, 5, 6, 7]), listed('sub', 'li1'), who('sub', names),
  ];
  const SHARES = { 5: [40, 25, 15, 12, 8], 8: [20, 18, 15, 13, 12, 10, 7, 5] };
  const outs = SHARES[F.outs].map((share, i) => (i === 2 ? { share, kind: 'topfi', alert: null, fallback: 'a1', busy: 'wait' } : i === F.outs - 1 ? { share, kind: 'none', alert: null } : al(alertId(i), share)));
  Object.assign(S.rules.find((r) => r.id === 'r1'), { conds: structuredClone(CONDS.slice(0, F.conds)), outs, extras: many(F.extras, extra) });
  S.rules.find((r) => r.id === 'r5').conds = structuredClone(SUBS.slice(0, F.sub));
  const raids = S.rules.filter((r) => r.ev === 'raid').length;
  S.rules.splice(S.rules.findIndex((r) => r.id === 'r4'), 0, ...many(F.rules - raids, (i) => rule(`r${i + 100}`, 'raid',
    longAt(i, 6) ? longName(i + 1, F.name) : `Raid ab ${(i + 1) * 5} Zuschauern`,
    structuredClone([num('raid', 'gte', (i + 1) * 5), ...CONDS.slice(2 + (i % 9), 2 + (i % 9) + (i % 4 === 3 ? 3 : i % 2))]),
    i % 5 === 2 ? [al(alertId(i), 60), al(alertId(i + 1), 40)] : [al(alertId(i))],
    { on: !longAt(i, 5), extras: many(i % 3, (k) => extra(i + k)), pause: i % 4 ? 0 : 30 })));

  // Ereignisse: ältere dazu, auch mit sehr langen Namen und Texten
  const kinds = Object.keys(SW.EV);
  many(F.events - S.events.length, (i) => {
    const e = kinds[(i * 5) % kinds.length], sm = SW.EV[e].sample;
    record(e, {
      user: longAt(i, 11) ? longName(i, F.name) : person(i * 13 + 2),
      amount: sm.amount === null ? null : 1 + ((i * 29) % 400),
      text: longAt(i, 7) ? LONGTEXT : sm.text, force: 0,
    }, longAt(i, 13), ago(4400 + i * 17), ['played', 'played', 'played', 'failed', 'blocked', 'skipped', 'played', 'topfi'][i % 8]);
  });
  record('chat', { user: longName(1, F.name), text: LONGTEXT, force: 0 }, false, ago(3));
  S.events.sort((a, b) => b.at - a.at);

  // Änderungen
  fillChanges(F.changes, (i) => (longAt(i, 17) ? longName(i, F.name) : title(i % 90)));

  // Kanäle, Team, Sperrbegriffe, Papierkorb
  S.channels[0].name = longName(7, F.name);
  S.channels.push(...many(F.channels - S.channels.length, (i) => ({ id: `k${i + 100}`, name: longAt(i, 6) ? longName(i + 13, F.name) : person(i * 17 + 4), role: i % 3 ? 'manager' : 'admin', status: longAt(i, 9) ? 'suspended' : longAt(i, 5) ? 'invited' : 'active' })));
  S.team.push(...many(F.team - S.team.length, (i) => ({ name: longAt(i, 5) ? longName(i + 6, F.name) : person(i * 19 + 3), role: 'manager' })));
  S.blockTerms.push(...many(F.terms - S.blockTerms.length, (i) => (longAt(i, 8) ? longName(i, F.name) : `${['gratis', 'billige', 'kostenlose', 'schnelle', 'neue', 'mehr', 'echte', 'günstige'][i % 8]} ${['follower', 'viewer', 'bits', 'skins', 'links'][i % 5]} ${['kaufen', 'jetzt', 'holen', 'sichern', 'heute'][Math.floor(i / 40) % 5]}`)));
  S.media.push(...many(F.trash - S.media.filter((m) => m.trashedAt).length, (i) => ({ ...media(`m${i + 900}`, longAt(i, 4) ? longName(i, F.name) : `${mix(i + 7, ['Intro', 'Outro', 'Jingle', 'Clip', 'Schleife', 'Trailer'])} (alt)`, i % 2 ? 'video' : 'sound', 90 + i * 31, 2 + (i % 5), [], (i * 31) % 360), trashedAt: ago(90 + i * 300) })));
  // Jedes erzeugte gelöschte Medium hat seinen Eintrag: Medien und Änderungen zeigen dieselbe Zahl im Papierkorb.
  const logged = new Set(S.changes.filter((e) => e.action === 'delete').flatMap((e) => e.items.filter((x) => x.kind === 'media').map((x) => x.name)));
  S.media.filter((m) => m.trashedAt && !logged.has(m.name)).forEach((m, i) => {
    const [who, role] = [['Du', 'owner'], ['Jule', 'manager'], ['Kai', 'manager']][i % 3];
    S.changes.push(entryOf({ at: m.trashedAt, who, role, action: 'delete', items: [item('media', m)], daysLeft: 30 - Math.floor((Date.now() - m.trashedAt) / 86400000) }, () => { const x = byId('media', m.id); if (x) x.trashedAt = null; }));
  });
  S.changes.sort((a, b) => b.at - a.at);
}
// Beim Wechsel zurück gilt wieder, was vor „Voll“ oder „Grenze“ da war.
let before = null;
function loadDemo(level) {
  if (!before && !FILL[level]) return;
  before ||= { state: take(), snapshot: structuredClone(snapshot), events: [...SW.state.events], changes: [...SW.state.changes], dirty: [...SW.state.dirty] };
  Object.assign(SW.state, structuredClone(before.state));
  SW.state.events = [...before.events];
  SW.state.changes = structuredClone(before.changes);
  SW.state.dirty.clear();
  if (FILL[level]) {
    fillDemo(level);
    snapshot = take();
  } else {
    snapshot = structuredClone(before.snapshot);
    before.dirty.forEach((a) => SW.state.dirty.add(a));
    before = null;
  }
  paintPill();
}
let special = 'none';
const SPECIALS = {
  none: 'Kein Sonderzustand', foreign: 'Fremder Kanal', invited: 'Eingeladen, nicht autorisiert', suspended: 'Kanal gesperrt', notfound: 'Kanal nicht gefunden', login: 'Anmeldung abgelaufen',
  channels: 'Kanalübersicht', nochannels: 'Keine Kanäle', conflict: 'Konflikt beim Speichern', stale: 'Overlay veraltet', offline: 'Overlay getrennt', checking: 'Overlay wird geprüft', unavailable: 'Overlay nicht verfügbar',
  authorize: 'Eigener Kanal nicht autorisiert', local: 'Twitch-Abos folgen beim Bereitstellen', reconcile: 'Abos nicht abgeglichen', nosize: 'Overlay-Größe unbekannt', forbidden: 'Kanal anlegen: keine Berechtigung', saving: 'Speichert', leave: 'Verlassen mit Änderungen', writeerror: 'Schreibfehler', authorized: 'Twitch autorisiert', partial: 'Abos unvollständig', chatfull: 'Chatplätze voll',
};
Object.defineProperty(SW, 'special', {
  get: () => special,
  set: (v) => {
    if (!SPECIALS[v]) return;
    special = v;
    SW.state.chatSlot = v === 'chatfull' ? 'full' : undefined; // die Chat-Weiche zeigt die Ablehnung
    closeLayers();
    const target = { foreign: 'k2', invited: 'k4' }[v] || (v === 'none' ? HOME : null);
    if (target) loadChannel(target);
    emit('change', 'state');
    if (!started) return;
    paintTop();
    paintPill();
    if (['channels', 'nochannels', 'authorize', 'forbidden'].includes(v)) SW.go('channels');
    else if (current() === 'channels') SW.go('live');
    route();
    effects(v);
  },
});
function effects(v) {
  document.querySelectorAll('.sw-toast').forEach((t) => t.remove());
  if (v === 'conflict') SW.toast('Konflikt: Die Regeln wurden zwischenzeitlich geändert.', { icon: 'warning', tone: 'error', sticky: true, action: 'Neu laden', onAction: () => { reload('rules'); SW.special = 'none'; } });
  if (v === 'writeerror') SW.toast(SW.ERRORS[1], { icon: 'warning', tone: 'error' });
  if (v === 'authorized') SW.toast('Twitch wurde autorisiert und die Twitch-Abos sind eingerichtet.', { icon: 'check' });
  if (v === 'partial') SW.toast('Twitch wurde autorisiert, einige Twitch-Abos konnten nicht eingerichtet werden.', { icon: 'warning', tone: 'error' });
  if (v === 'local') SW.toast('Twitch wurde autorisiert. Die Twitch-Abos folgen beim Bereitstellen.', { icon: 'check' });
  if (v === 'reconcile') SW.toast('Twitch wurde autorisiert, die Twitch-Abos konnten nicht abgeglichen werden.', { icon: 'warning', tone: 'error' });
  if (v === 'leave') { SW.changed('alerts'); leaveDialog(() => SW.go('rules')); }
}
let leaving = false;
function leaveDialog(go, where = 'Alert-Editor') {
  SW.dialog({ title: 'Ungespeicherte Änderungen', body: h('p', null, `Im ${where} gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?`), actions: [{ label: 'Hier bleiben' }, { label: 'Trotzdem wechseln', primary: true, run: () => { leaving = true; go(); } }] });
}
// Schutz beim Verlassen: Bereichswechsel aus dem Alert-Editor bzw. der Szene mit offenen Änderungen
function onHash(e) {
  const from = (e.oldURL || '').split('#')[1] || '', to = location.hash.slice(1);
  if (special === 'suspended') leaving = true; // Sperrbild: nichts zu verlassen, Entwürfe bleiben
  if (!leaving && /^alerts\?(id|tab)=/.test(from) && placeOf(to) !== 'alerts' && (SW.state.dirty.has('alerts') || SW.state.dirty.has('scene'))) {
    history.replaceState(null, '', `#${from}`);
    leaveDialog(() => { location.hash = to; }, from.includes('tab=scene') ? 'Bereich Szene' : 'Alert-Editor');
    return;
  }
  const left = placeOf(from), open = [...SW.state.dirty].filter((a) => changedAt[a] === left);
  if (!leaving && left !== placeOf(to) && open.length) {
    history.replaceState(null, '', `#${from}`);
    leaveDialog(() => { location.hash = to; }, `Bereich ${ALL.find(([k]) => k === left)?.[1] || 'Live'}`);
    return;
  }
  leaving = false;
  route();
}
let demo = 'normal';
const DEMOS = { normal: 'Normal', loading: 'Lädt', error: 'Fehler', empty: 'Leer', conflict: 'Speicherkonflikt', full: 'Voll', max: 'Grenze' };
Object.defineProperty(SW, 'demo', {
  get: () => demo,
  set: (v) => {
    if (!DEMOS[v] || v === demo) return;
    demo = v;
    closeLayers();
    loadDemo(v);
    emit('change', 'demo');
    if (started) { paintTop(); route(); }
  },
});
// Ebenen-Auge (hidden/off) und Schloss (locked) sind Zustand des Editors und werden weder gespeichert noch verglichen.
const saved = (k, v) => (k === 'alerts' ? v.map((a) => ({ ...a, layers: a.layers.map(({ hidden, off, locked, ...l }) => l) })) : v);
const take = () => structuredClone(Object.fromEntries(SAVED.map((k) => [k, saved(k, SW.state[k])])));
let snapshot = take();
const changedAt = {}; // Ort, an dem ein Bereich geändert wurde (für den Schutz beim Verlassen)
const INSTANT = ['media', 'counters', 'lists', 'team']; // speichert sofort, läuft nicht über die Speicherleiste
const placeOf = (hash) => hash.split('?')[0] || 'live';
const savesAtOnce = () => ['live', 'changes', 'channels'].includes(placeOf(location.hash.slice(1))) || /^#material($|\?tab=medien)/.test(location.hash);
SW.changed = (area, stored) => { // stored: nur diese Felder sind schon gespeichert (Topfi-Zugangsdaten)
  if (stored) { for (const k of stored) snapshot[area][k] = structuredClone(SW.state[area][k]); emit('change', area); return; }
  if (INSTANT.includes(area)) { snapshot[area] = structuredClone(SW.state[area]); emit('change', area); return; }
  changedAt[area] = placeOf(location.hash.slice(1));
  if (area === 'alerts' && same(saved(area, SW.state[area]), snapshot[area])) SW.state.dirty.delete(area);
  else SW.state.dirty.add(area);
  paintPill();
  emit('change', area);
};
// SW.saveText('alerts', 'Alert gespeichert.'): eigener Text statt „Gespeichert“, wenn alles Ungespeicherte zu solchen Bereichen gehört.
const saveTexts = new Map();
SW.saveText = (area, text) => { text ? saveTexts.set(area, text) : saveTexts.delete(area); };
const recordWave = (before, after) => {
  const fields = [['threshold', 'Mehr als (Follows)'], ['window_s', 'In Sekunden']].filter(([k]) => before[k] !== after[k]).map(([k, label]) => field(label, before[k], after[k]));
  if (fields.length) SW.record({ action: 'update', items: [{ kind: 'config', name: 'Follow-Welle', fields }] }, () => { SW.state.followWave = { ...before }; });
};
// Bereiche, die nur gemeinsam gespeichert, neu geladen und zurückgenommen werden (je Kanal).
const links = new Map();
const keysOf = (area) => (AREA_KEYS[area] || [area]).filter((k) => SAVED.includes(k));
const group = (area) => {
  const out = new Set([area]);
  for (let grew = true; grew;) {
    grew = false;
    for (const g of links.get(SW.state.channel) || []) if (g.some((a) => out.has(a)) && g.some((a) => !out.has(a))) { g.forEach((a) => out.add(a)); grew = true; }
  }
  return out;
};
const settle = () => { // Bereiche ohne Unterschied zum Gespeicherten sind nicht mehr offen
  for (const a of [...SW.state.dirty]) if (keysOf(a).every((k) => same(saved(k, SW.state[k]), snapshot[k]))) SW.state.dirty.delete(a);
  links.set(SW.state.channel, (links.get(SW.state.channel) || []).filter((g) => g.some((a) => SW.state.dirty.has(a))));
  paintPill();
};
// const undo = SW.together(['alerts', 'rules'], () => { … }): ein Vorgang; undo() nimmt genau ihn zurück.
SW.together = (areas, run) => {
  const before = take();
  run();
  const after = take();
  links.set(SW.state.channel, [...(links.get(SW.state.channel) || []), areas]);
  areas.forEach((a) => SW.changed(a));
  return () => {
    SAVED.forEach((k) => { if (!same(before[k], after[k])) SW.state[k] = revert(SW.state[k], before[k], after[k]); });
    areas.forEach((a) => SW.changed(a));
    settle();
  };
};
const commit = (only) => { // only: nur diese Bereiche (Konflikt, verknüpfter Eintrag)
  const areas = [...(only || SW.state.dirty)];
  const own = areas.map((a) => saveTexts.get(a));
  if (areas.includes('followWave')) recordWave(snapshot.followWave, { ...SW.state.followWave });
  const now = take();
  if (!only) snapshot = now;
  else areas.forEach((a) => keysOf(a).forEach((k) => { snapshot[k] = now[k]; }));
  areas.forEach((a) => SW.state.dirty.delete(a));
  settle();
  paintPill();
  emit('change', null);
  SW.toast(own.length && own.every(Boolean) ? own[0] : 'Gespeichert', { icon: 'check' });
};
SW.save = () => {
  if (!SW.state.dirty.size) return;
  if (channel().status === 'suspended') { SW.toast('Der Kanal ist gesperrt. Gespeichert wird erst nach dem Freigeben.', { icon: 'warning', tone: 'error' }); return; }
  if (invalid.size) { SW.toast('Nicht gespeichert: Ein Entwurf ist noch ungültig.', { icon: 'warning', tone: 'error' }); return; }
  if (demo === 'conflict' || special === 'conflict') SW.conflict([...SW.state.dirty][0]); // ein Dialog, samt Live-Hinweis
  else SW.whenLive('save', commit);
};
const reload = (area) => {
  for (const a of group(area)) {
    Object.assign(SW.state, structuredClone(Object.fromEntries(keysOf(a).map((k) => [k, snapshot[k]]))));
    SW.state.dirty.delete(a);
  }
  settle();
  emit('change', null);
  route();
  SW.toast(`„${[...group(area)].map((a) => AREAS[a] || a).join(' und ')}“ neu geladen`, { icon: 'replay' });
};
/* Einzelnen Eintrag speichern. Ein Ort meldet seine Prüfung mit SW.validators.rules = (entry) => Fehlertext oder ''. */
SW.validators = {};
const KIND_OF = { rules: 'rule', alerts: 'alert', counters: 'counter', lists: 'list', media: 'media' };
// Gleiche Gruppe (Regeln: gleiches Ereignis), sortiert wie jetzt bzw. wie gespeichert.
function placing(area, id) {
  const now = SW.state[area], saved = snapshot[area];
  const cur = now.find((x) => x.id === id), old = saved.find((x) => x.id === id);
  const ids = (list) => list.filter((x) => x.ev === (cur || old)?.ev && now.some((n) => n.id === x.id) && saved.some((n) => n.id === x.id)).map((x) => x.id);
  const others = (list) => ids(list).filter((x) => x !== id).join();
  // Trennbar ist die Position nur, wenn die übrigen Einträge in gleicher Reihenfolge stehen.
  return { cur, old, separable: others(now) === others(saved), moved: ids(now).join() !== ids(saved).join() };
}
SW.isSaved = (area, id) => {
  const { cur, old, separable, moved } = placing(area, id);
  return !!cur === !!old && same(cur && saved(area, [cur])[0], old) && !(separable && moved);
};
SW.saveEntry = (area, id) => {
  if (SW.isSaved(area, id)) return true;
  const { cur, old, separable } = placing(area, id);
  const check = SW.validators[area];
  if (cur && (check ? check(cur) : invalid.has(area))) return false;
  if (demo === 'conflict' || special === 'conflict') { SW.toast(SW.ERRORS[3], { icon: 'warning', tone: 'error' }); return false; }
  if (group(area).size > 1) { // verknüpft: der ganze Vorgang oder nichts
    if ([...group(area)].some((a) => invalid.has(a))) return false;
    commit(group(area));
    return true;
  }
  const list = snapshot[area];
  const at = list.findIndex((x) => x.id === id);
  if (at >= 0 && (!cur || separable)) list.splice(at, 1);
  const value = cur && structuredClone(saved(area, [cur])[0]);
  if (cur && at >= 0 && !separable) list[at] = value;
  else if (cur) { // hinter den nächsten gespeicherten Vorgänger aus der jetzigen Reihenfolge
    const now = SW.state[area], i = now.findIndex((x) => x.id === id);
    const prev = now.slice(0, i).reverse().find((x) => list.some((s) => s.id === x.id));
    const next = now.slice(i + 1).find((x) => list.some((s) => s.id === x.id));
    list.splice(prev ? list.findIndex((x) => x.id === prev.id) + 1 : next ? list.findIndex((x) => x.id === next.id) : list.length, 0, value);
  }
  if (same(saved(area, SW.state[area]), snapshot[area])) SW.state.dirty.delete(area);
  const before = old && structuredClone(old);
  SW.record({ action: !cur ? 'delete' : before ? 'update' : 'create', items: [item(KIND_OF[area], cur || before, [], before || cur)] }, () => {
    for (const target of [SW.state[area], snapshot[area]]) {
      const i = target.findIndex((x) => x.id === id);
      if (!before) { if (i >= 0) target.splice(i, 1); }
      else if (i >= 0) target[i] = structuredClone(before);
      else target.push(structuredClone(before));
    }
  });
  paintPill();
  emit('change', area);
  return true;
};
SW.conflict = (area = 'rules') => {
  const name = [...group(area)].map((a) => AREAS[a] || a).join(' und '), st = SW.liveState();
  return SW.dialog({
    title: 'Inzwischen geändert',
    body: h('div', { class: 'sw-ask' },
      h('p', null, `Jemand anderes hat „${name}“ gespeichert, während du daran gearbeitet hast. Neu laden verwirft deine Änderungen in diesem Bereich. Deine Fassung behalten überschreibt die andere.`),
      st !== 'off' && h('p', null, st === 'live' ? `Der Stream läuft: Deine Fassung gilt sofort im Stream von ${channel().name}.` : `Ob ${channel().name} gerade live ist, ist unbekannt. Läuft der Stream, gilt deine Fassung dort sofort.`)),
    actions: [
      { label: 'Abbrechen' },
      { label: 'Neu laden', run: () => reload(area) },
      { label: 'Meine Fassung behalten', primary: true, run: () => commit(group(area)) },
    ],
  });
};
SW.discard = () => {
  Object.assign(SW.state, structuredClone(snapshot));
  SW.state.dirty.clear();
  links.delete(SW.state.channel);
  closeLayers();
  paintPill();
  emit('change', null);
  route();
};

/* ---------- Änderungen (#180): wer, wann, was; mit Zurücksetzen und Zurückholen ---------- */
const keep = (items = []) => (items.length && items.every((i) => i.kind === 'media') ? 30 : 90); // Aufbewahrung in Tagen
const undos = new Map(); // Funktionen bleiben neben dem Eintrag, damit Einträge kopierbar sind
let chId = 0;
const entryOf = (e, undo) => {
  const entry = { id: `h${++chId}`, at: new Date(), who: 'Du', role: 'owner', action: 'update', items: [], result: undo ? 'full' : 'none', reasons: [], daysLeft: keep(e.items), ...e };
  if (undo && entry.result !== 'none') undos.set(entry.id, undo);
  return entry;
};
SW.record = (entry, undo) => {
  const e = entryOf({ role: channel().role, ...entry }, undo);
  SW.state.changes.unshift(e);
  emit('change', 'changes');
  return e.id;
};
// SW.restore(id) oder SW.restore([ids], { skip: ['h3:0'], ruleChoices: { 'h3:4': 'insert'|'old'|'leave' } }):
// ein Vorgang, ein Protokolleintrag, ein Toast. Rückgabe: Anzahl der wirklich zurückgenommenen Elemente, 0 = nichts geändert,
// null = es läuft ein Stream, erst die Nachfrage entscheidet. Ein benutztes Medium geht nie in den Papierkorb.
// skip und 'leave' lassen einzelne Elemente („Eintrag:Index“) stehen.
const COLL = { alert: 'alerts', rule: 'rules', counter: 'counters', media: 'media', list: 'lists' };
// Nimmt genau das zurück, was zwischen before und after geändert wurde; alles andere bleibt, wie es jetzt ist.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Date);
const keyed = (x) => Array.isArray(x) && x.every((i) => i?.id);
function revert(now, before, after) {
  if (same(before, after)) return now;
  if ([now, before, after].every(keyed)) {
    const b = new Map(before.map((x) => [x.id, x])), a = new Map(after.map((x) => [x.id, x]));
    const out = now.filter((x) => b.has(x.id) || !a.has(x.id)).map((x) => (b.has(x.id) && a.has(x.id) ? revert(x, b.get(x.id), a.get(x.id)) : x));
    before.forEach((x, i) => { if (!a.has(x.id) && !out.some((o) => o.id === x.id)) out.splice(i, 0, structuredClone(x)); });
    const order = (list) => list.filter((x) => a.has(x.id) && b.has(x.id)).map((x) => x.id).join();
    if (order(before) !== order(after)) {
      const at = new Map(before.map((x, i) => [x.id, i]));
      out.sort((x, y) => (at.get(x.id) ?? before.length) - (at.get(y.id) ?? before.length));
    }
    return out;
  }
  if ([now, before, after].every(plain)) {
    const out = { ...now };
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[k], after[k])) continue;
      if (k in before) out[k] = revert(now[k], before[k], after[k]);
      else delete out[k];
    }
    return out;
  }
  return structuredClone(before);
}
// Überträgt die Änderung from → to auf den gespeicherten Stand; alles andere dort bleibt.
const persist = (from, to) => SAVED.forEach((k) => {
  if (same(from[k], to[k])) return;
  snapshot[k] = k === 'blockTerms' // Wortliste: nur die betroffenen Begriffe
    ? [...snapshot[k].filter((x) => to[k].includes(x) || !from[k].includes(x)), ...to[k].filter((x) => !from[k].includes(x) && !snapshot[k].includes(x))]
    : revert(snapshot[k], to[k], from[k]);
});
// Wo wird ein Medium, eine Liste oder ein Zähler noch gebraucht? Entwurf und Speicherstand zählen.
const usedIn = (coll, obj) => {
  if (coll === 'media') return SW.mediaUse(obj.id).map((u) => u.label);
  const hit = coll === 'lists' ? (r) => r.conds.some((x) => upgrade(x, r.ev).value?.list_id === obj.id)
    : (r) => [r, ...r.outs].flatMap((o) => o.extras || []).some((x) => norm(x.counter ?? x.count_as) === norm(obj.name));
  return [...new Set([...SW.state.rules, ...snapshot.rules].filter(hit).map((r) => `Regel „${r.name}“`))];
};
// Ein Rückweg darf nichts Benutztes wegnehmen: das bleibt, und die Meldung nennt die Stellen. was: Stand davor.
const keepUsed = (was, present) => {
  const real = snapshot;
  snapshot = structuredClone(real);
  persist(was, take()); // geprüft wird gegen den Stand, wie er nach dem Rückweg gespeichert wäre
  const kept = [];
  const check = (coll, obj, put) => {
    const places = usedIn(coll, obj);
    if (!places.length) return;
    put();
    const more = places.length > 4 ? ` und ${places.length - 4} weitere` : '';
    kept.push({ coll, name: obj.name, why: `„${obj.name}“ wird noch verwendet: ${places.slice(0, 4).join(', ')}${more}` });
  };
  for (const m of SW.state.media) if (m.trashedAt && was.media.some((x) => x.id === m.id && !x.trashedAt)) check('media', m, () => { m.trashedAt = null; });
  for (const [coll, old] of present) {
    if (coll !== 'lists' && coll !== 'counters') continue;
    for (const obj of old) if (!SW.state[coll].some((x) => x.id === obj.id)) check(coll, obj, () => SW.state[coll].push(obj));
  }
  snapshot = real;
  return kept;
};
SW.restore = (ids, { skip = [], ruleChoices = {} } = {}) => {
  const left = new Set([...skip, ...Object.keys(ruleChoices).filter((k) => ruleChoices[k] === 'leave')]);
  const picked = new Set([].concat(ids));
  // „old“ (ganz auf den alten Stand): neuere Änderungen an derselben Regel gehen mit zurück, ihre anderen Elemente nicht.
  for (const [key, choice] of Object.entries(ruleChoices)) {
    if (choice !== 'old' || left.has(key)) continue;
    const [id, index] = key.split(':');
    const at = SW.state.changes.findIndex((x) => x.id === id), name = SW.state.changes[at]?.items[index]?.name;
    for (const e of SW.state.changes.slice(0, Math.max(0, at))) {
      const same = (i) => i.kind === 'rule' && i.name === name;
      if (picked.has(e.id) || e.action === 'restore' || !undos.has(e.id) || !e.items.some(same)) continue;
      picked.add(e.id);
      e.items.forEach((i, n) => { if (!same(i)) left.add(`${e.id}:${n}`); });
    }
  }
  const wanted = SW.state.changes.filter((x) => picked.has(x.id)); // neueste zuerst, so wird auch angewendet
  const entries = wanted.filter((e) => undos.has(e.id));
  // Toast und Änderungen kommen beide hier durch: Ein Rückweg, der wieder löscht, fragt während des Streams.
  if (!inRun && SW.liveState() !== 'off' && entries.some((e) => e.redeletes)) {
    SW.whenLive('delete', () => SW.restore(ids, { skip, ruleChoices }));
    return null;
  }
  const restored = [], refused = [];
  const before = take();
  const marks = new Map(SW.state.changes.map((c) => [c.id, { result: c.result, reasons: c.reasons, undo: undos.get(c.id) }]));
  for (const e of entries) {
    const take_ = e.items.filter((_, i) => !left.has(`${e.id}:${i}`));
    if (!take_.length) continue;
    // Ausgelassene Elemente merken und nach dem Rückweg wieder so hinstellen.
    const held = e.items.filter((_, i) => left.has(`${e.id}:${i}`)).filter((it) => COLL[it.kind])
      .map((it) => [COLL[it.kind], it.name, structuredClone(SW.state[COLL[it.kind]].find((o) => o.name === it.name))]);
    const rulesBefore = structuredClone(SW.state.rules);
    const state = take(), was = JSON.stringify(state);
    const present = Object.values(COLL).map((c) => [c, new Set(SW.state[c])]);
    undos.get(e.id)();
    // Nach Verwerfen oder neuem Anlegen ist das Objekt schon da: die zweite Ausgabe derselben ID fällt weg.
    for (const [c, old] of present) {
      const list = SW.state[c], ids_ = new Set(list.filter((x) => old.has(x)).map((x) => x.id));
      for (let i = 0; i < list.length; i++) {
        if (old.has(list[i])) continue;
        if (ids_.has(list[i].id)) list.splice(i--, 1);
        else ids_.add(list[i].id);
      }
    }
    for (const [coll, name, before] of held) {
      const i = SW.state[coll].findIndex((o) => o.name === name);
      if (i >= 0) before ? SW.state[coll].splice(i, 1, before) : SW.state[coll].splice(i, 1);
    }
    const kept = keepUsed(state, present);
    const stays = kept.map((k) => k.why).join('. ');
    refused.push(...kept.map((k) => k.why));
    // Eine Regel kommt auch zurück, wenn einer ihrer Alerts abgewählt ist: nur dieser Ausgang bleibt, wie er war.
    for (const r of SW.state.rules) {
      const before = rulesBefore.find((x) => x.id === r.id);
      r.outs.forEach((o, i) => ['alert', 'fallback'].forEach((k) => { if (o[k] && before?.outs[i] && !byId('alerts', o[k])) o[k] = before.outs[i][k]; }));
    }
    if (JSON.stringify(take()) === was) { // nichts zurückzunehmen: nicht als Erfolg melden
      if (stays) { Object.assign(e, { reasons: [stays] }); continue; } // später noch möglich
      undos.delete(e.id);
      Object.assign(e, { result: 'none', reasons: ['Lässt sich nicht mehr zurücknehmen, nichts geändert'] });
      continue;
    }
    restored.push(...structuredClone(take_.filter((i) => !kept.some((k) => k.coll === COLL[i.kind] && k.name === i.name))));
    if (kept.length) Object.assign(e, { result: 'partial', reasons: [stays] });
    else if (take_.length === e.items.length) {
      undos.delete(e.id);
      Object.assign(e, { result: 'none', reasons: ['Schon zurückgeholt'] });
    }
  }
  if (!restored.length) {
    SW.toast(refused.join('. ') || wanted[0]?.reasons[0] || 'Das lässt sich nicht zurückholen', { icon: 'warning', tone: 'error' });
    emit('change', 'changes');
    return 0;
  }
  const after = take();
  persist(before, after); // gilt sofort, „Verwerfen“ nimmt es nicht zurück
  // Was nie gespeichert war (Entwurf angelegt, gelöscht, zurückgeholt), bleibt Entwurf.
  for (const e of entries) for (const [coll, name] of e.draftOnly || []) snapshot[coll] = snapshot[coll].filter((x) => x.name !== name);
  settle();
  // Der Vorgang ist selbst rückgängig zu machen: Daten zurück, ursprüngliche Einträge wieder offen.
  const marked = SW.state.changes.filter((c) => c.result !== marks.get(c.id).result).map((c) => [c, marks.get(c.id)]);
  const id = SW.record({ action: 'restore', items: restored, redeletes: entries.some((e) => e.action === 'delete') }, () => {
    SAVED.forEach((k) => { if (!same(before[k], after[k])) SW.state[k] = revert(SW.state[k], before[k], after[k]); });
    for (const [c, m] of marked) {
      undos.set(c.id, m.undo);
      Object.assign(c, { result: m.result, reasons: m.reasons });
    }
  });
  if (started) route();
  const undone = entries.every((e) => e.action === 'restore');
  const verb = undone ? 'rückgängig gemacht' : entries.every((e) => e.action !== 'delete') ? 'zurückgesetzt' : 'zurückgeholt';
  document.querySelectorAll('.sw-toast.restored').forEach((t) => t.remove()); // nie mehr als eine Meldung dazu
  // Wurde etwas behalten, sagt nur das die Meldung: keine Erfolgsmeldung daneben.
  if (refused.length) { SW.toast(refused.join('. '), { icon: 'warning', tone: 'error' }); return restored.length; }
  // Nach „Rückgängig“ kein weiteres Angebot, sonst wird daraus eine endlose Kette; das Protokoll bietet es weiter an.
  SW.toast(restored.length === 1 ? `1 Element ${verb}` : `${SW.num(restored.length)} Elemente ${verb}`, { icon: 'undo', cls: 'restored', ...(!undone && { action: 'Rückgängig', onAction: () => SW.restore(id) }) });
  return restored.length;
};
SW.removed = (text, entry, undo) => {
  const draftOnly = (entry.items || []).filter((i) => (i.kind === 'alert' || i.kind === 'rule') && !snapshot[COLL[i.kind]].some((x) => x.name === i.name)).map((i) => [COLL[i.kind], i.name]);
  const id = SW.record({ action: 'delete', ...(draftOnly.length && { draftOnly }), ...entry }, undo);
  SW.toast(text, { icon: 'trash', action: 'Rückgängig', onAction: () => SW.restore(id) });
  return id;
};
const VERB = { delete: 'gelöscht', update: 'geändert', create: 'angelegt', restore: 'zurückgeholt', order: 'umsortiert', import: 'importiert' };
const KIND = { alert: ['Alert', 'Alerts'], rule: ['Regel', 'Regeln'], list: ['Liste', 'Listen'], member: ['Mitglied', 'Mitglieder'], counter: ['Zähler', 'Zähler'], media: ['Medium', 'Medien'], scene: ['Szene', 'Szenen'], voice: ['Stimme', 'Stimmen'], topfi: ['Topfi', 'Topfi'], config: ['Einstellung', 'Einstellungen'], access: ['Zugriff', 'Zugriffe'] };
// „3 Alerts gelöscht, 2 Regeln angepasst“ bzw. „Regel „Großer Raid“ geändert“
SW.changeTitle = (e) => {
  if (e.items.length === 1) return `${KIND[e.items[0].kind][0]} „${e.items[0].name}“ ${VERB[e.action]}`;
  const first = e.items[0]?.kind, n = e.items.filter((i) => i.kind === first).length, rest = e.items.filter((i) => i.kind !== first);
  return `${n} ${KIND[first]?.[n === 1 ? 0 : 1]} ${VERB[e.action]}${rest.length ? `, ${rest.length} ${KIND[rest[0].kind][rest.length === 1 ? 0 : 1]} angepasst` : ''}`;
};

// Rückwege für die Beispieldaten: schlagen den Zustand erst beim Ausführen nach.
const byId = (key, id) => SW.state[key].find((x) => x.id === id);
const insert = (key, obj) => {
  if (byId(key, obj.id)) return;
  const at = key === 'rules' ? SW.state.rules.findIndex((r) => r.ev === obj.ev && r.fixed) : -1;
  SW.state[key].splice(at < 0 ? SW.state[key].length : at, 0, structuredClone(obj));
};
const item = (kind, obj, fields = [], before = obj) => ({ kind, name: obj.name, ...(obj.ev && { ev: obj.ev }), fields, snapshot: structuredClone(before) });
const field = (label, before, after) => ({ label, before: String(before), after: String(after) });
const gone = (kind, key, obj) => [{ items: [item(kind, obj)], action: 'delete' }, () => insert(key, obj)];
const set = (kind, get, label, prop, before, shown = (v) => v, name) => {
  const obj = get();
  return [{ items: [item(kind, name ? { name, ev: obj.ev } : obj, [field(label, shown(before), shown(obj[prop]))], { ...obj, [prop]: before })] }, () => { const o = get(); if (o) o[prop] = structuredClone(before); }];
};
const made = (kind, key, id) => [{ action: 'create', items: [item(kind, byId(key, id))] }, () => { SW.state[key] = SW.state[key].filter((x) => x.id !== id); }];
const fixed = (entry, reason) => [{ result: 'none', reasons: [reason], ...entry }, null];
const sec = (ms) => `${SW.num(ms / 1000)} s`;

function sampleChanges() {
  const S = SW.state, by = (who) => ({ who, role: { Du: 'owner', Jule: 'manager', Kai: 'manager', Mara: 'admin', System: 'system' }[who] });
  const oldAlert = (id, name, e, from) => ({ ...structuredClone(byId('alerts', from)), id, name, ev: e });
  const lost = [oldAlert('d1', 'Raid-Feuerwerk', 'raid', 'a1'), oldAlert('d2', 'Sub-Konfetti', 'sub', 'a2'), oldAlert('d3', 'Bits-Regen', 'bits', 'a5')];
  const oldRule = rule('d4', 'raid', 'Nachtschicht-Raid', [clock('22:00', '04:00', [5])], [al('a1')]);
  const oldCounter = { id: 'd5', name: 'Neustarts', value: 12, goal: null, icon: 'counter', color: '#8fb8ff' };
  const oldList = { id: 'd6', name: 'Gewinnspiel', members: ['Waldigel', 'Mondotter'] };
  const rows = [ // [Minuten her, Person, [Eintrag, Rückweg], Zusatz]
    [3, 'Du', set('rule', () => byId('rules', 'r2'), 'Pause', 'pause', 0, (v) => `${v} s`)],
    [11, 'Jule', [{ action: 'delete', items: [...lost.map((a) => item('alert', a)), item('rule', byId('rules', 'r2'), [field('Alert', 'Raid-Feuerwerk', byId('alerts', byId('rules', 'r2').outs[0].alert).name), field('Alert 2', 'Bits-Regen', byId('alerts', byId('rules', 'r2').outs[1].alert).name)]), item('rule', byId('rules', 'r10'), [field('Alert', 'Sub-Konfetti', byId('alerts', byId('rules', 'r10').outs[0].alert).name)])] }, () => {
      lost.forEach((a) => insert('alerts', a));
      for (const [id, out, alert] of [['r2', 0, 'd1'], ['r2', 1, 'd3'], ['r10', 0, 'd2']]) { const o = byId('rules', id)?.outs[out]; if (o) o.alert = alert; }
    }]],
    [24, 'Kai', set('counter', () => byId('counters', 'c2'), 'Ziel', 'goal', 150)],
    [38, 'Du', gone('rule', 'rules', oldRule)],
    [52, 'System', fixed({ action: 'create', items: [item('counter', byId('counters', 'c1'))] }, 'Durch ein Ereignis automatisch angelegt')],
    [75, 'Jule', set('alert', () => byId('alerts', 'a1'), 'Dauer', 'duration', 5000, sec)],
    [130, 'System', fixed({ action: 'update', items: [{ kind: 'access', name: 'Twitch-Autorisierung', fields: [field('Zustand', 'erteilt', 'verloren')] }] }, 'Autorisierung von Twitch verloren')],
    [180, 'Du', [{ action: 'delete', items: [item('media', byId('media', 'm10'))] }, () => { const m = byId('media', 'm10'); if (m) m.trashedAt = null; }]],
    [260, 'Kai', [{ action: 'delete', items: [{ kind: 'member', name: 'Waldigel', fields: [field('Liste', 'Stammgäste', 'entfernt')] }] }, () => { const l = byId('lists', 'li1'); if (l && !l.members.includes('Waldigel')) l.members.push('Waldigel'); }]],
    [340, 'Jule', made('alert', 'alerts', 'a7')],
    [520, 'Du', set('config', () => SW.state.limits, 'Höchstens wartende Alerts', 'queue', 30, undefined, 'Warteschlange')],
    [1500, 'Mara', set('voice', () => SW.state.voice, 'Stimme', 'id', 'ben', undefined, 'Standardstimme')],
    [1620, 'Jule', gone('counter', 'counters', oldCounter)],
    [1700, 'Kai', [{ action: 'order', items: [item('rule', byId('rules', 'r2'), [field('Position', 1, 2)])] }, () => { const i = S.rules.findIndex((r) => r.id === 'r2'), j = SW.state.rules.findIndex((r) => r.id === 'r1'); if (i > j && j >= 0) SW.state.rules.splice(j, 0, ...SW.state.rules.splice(SW.state.rules.findIndex((r) => r.id === 'r2'), 1)); }]],
    [2900, 'Du', set('scene', () => SW.state.scene, 'Breite', 'w', 1280, undefined, 'Szene')],
    [3000, 'Jule', set('topfi', () => SW.state.topfi, 'Untertitel', 'subtitles', false, (v) => (v ? 'an' : 'aus'), 'Topfi')],
    [4400, 'Mara', fixed({ action: 'delete', items: [{ kind: 'access', name: 'Pixelfuchs', fields: [field('Rolle', 'Manager', 'entfernt')] }] }, 'Zugriffe gibt nur eine neue Einladung zurück')],
    [5800, 'Kai', gone('list', 'lists', oldList), { result: 'partial', reasons: ['Ein Mitglied steht inzwischen auf der Sperrliste und bleibt dort'] }],
    [7300, 'Du', set('rule', () => byId('rules', 'r12'), 'Bedingung Bits', 'conds', [num('bits', 'gte', 250)], (v) => `ab ${v[0].value}`)],
    [10200, 'Jule', [{ action: 'delete', items: [item('media', byId('media', 'm11'))] }, () => { const m = byId('media', 'm11'); if (m) m.trashedAt = null; }]],
    [14400, 'Kai', set('alert', () => byId('alerts', 'a4'), 'Lautstärke', 'volume', 75, (v) => `${v} %`)],
    [20100, 'Du', made('counter', 'counters', 'c4')],
    [30200, 'Jule', gone('alert', 'alerts', oldAlert('d7', 'Winter-Gruß', 'follow', 'a4')), { result: 'partial', reasons: ['Das Medium „Eiskristall“ ist endgültig gelöscht'] }],
    [46000, 'Mara', fixed({ action: 'delete', items: [{ kind: 'media', name: 'Sommer-Jingle', fields: [] }] }, 'Nach 30 Tagen endgültig gelöscht')],
  ];
  S.changes = rows.map(([min, who, [entry, undo], extra]) => {
    const age = Math.floor(min / 1440);
    return entryOf({ at: ago(min), ...by(who), ...entry, ...extra, daysLeft: Math.max(0, keep(entry.items) - age) }, undo);
  });
}
// „Voll“ und „Grenze“: ältere Einträge nach Muster dazu, jeder mit echtem Rückweg.
function fillChanges(n, name) {
  const people = [['Du', 'owner'], ['Jule', 'manager'], ['Kai', 'manager'], ['Mara', 'admin'], ['System', 'system']];
  many(n - SW.state.changes.length, (i) => {
    const [who, role] = people[(i * 3) % 5], min = 46100 + i * Math.ceil(30000 / n);
    const obj = { id: `g${i}`, name: name(i), value: i, goal: null, icon: 'counter', color: '#8fb8ff' };
    const target = SW.state.alerts[i % SW.state.alerts.length];
    const [entry, undo] = who === 'System' ? fixed({ action: 'create', items: [{ kind: 'counter', name: name(i), fields: [] }] }, 'Durch ein Ereignis automatisch angelegt')
      : i % 7 === 3 ? gone('counter', 'counters', obj)
        : i % 7 === 5 ? gone('alert', 'alerts', { ...structuredClone(target), id: `g${i}`, name: name(i) })
          : set('alert', () => byId('alerts', target.id), i % 2 ? 'Dauer' : 'Lautstärke', i % 2 ? 'duration' : 'volume', i % 2 ? 4000 + (i % 5) * 1000 : 20 + (i % 7) * 10, i % 2 ? sec : (v) => `${v} %`);
    SW.state.changes.push(entryOf({ at: ago(min), who, role, ...entry, daysLeft: Math.max(0, keep(entry.items) - Math.floor(min / 1440)) }, undo));
  });
}
MISSING.forEach((id) => { byId('media', id).missing = true; });
sampleChanges();

/* ---------- Toast, Dialog, Popover, Menü ---------- */
let toasts;
SW.toast = (text, { icon, action, onAction, tone, sticky, cls } = {}) => {
  const from = SW.state.channel; // eine Aktion wirkt nur in ihrem Kanal
  if (!toasts) toasts = document.body.appendChild(h('div', { class: 'sw-toasts', popover: 'manual', role: 'status', 'aria-live': 'polite' }));
  if (toasts.matches(':popover-open')) toasts.hidePopover(); // wieder ganz nach oben, auch über Dialoge
  toasts.showPopover();
  const node = h('div', { class: `sw-toast${tone === 'error' ? ' error' : ''}${cls ? ` ${cls}` : ''}`, role: tone === 'error' ? 'alert' : null }, (icon || tone === 'error') && SW.icon(icon || 'warning', 18), h('span', { title: text }, text),
    action && h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { node.remove(); if (from === SW.state.channel) onAction?.(); } }, action));
  toasts.append(node);
  while (toasts.children.length > 3) toasts.firstChild.remove();
  if (sticky) node.append(h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Meldung schließen', onclick: () => node.remove() }, SW.icon('close', 16)));
  let timer;
  const arm = () => { if (!sticky) timer = setTimeout(() => node.remove(), action ? 6000 : 4000); };
  node.addEventListener('pointerenter', () => clearTimeout(timer));
  node.addEventListener('pointerleave', arm);
  arm();
};

let dlgId = 0;
SW.dialog = ({ title, body, actions = [] }) => {
  closeFly();
  const hid = `sw-dlg-${++dlgId}`;
  const dlg = h('dialog', { class: 'sw-dialog', 'aria-labelledby': hid });
  const close = () => dlg.close();
  dlg.append(
    h('header', { class: 'panel-head' }, h('h2', { id: hid }, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Schließen', onclick: close }, SW.icon('close'))),
    h('div', { class: 'sw-dialog-body' }, body),
    actions.length ? h('footer', null, actions.map((a) => h('button', {
      type: 'button', class: `btn ${a.danger ? 'btn-danger' : a.primary ? 'btn-primary' : ''}`,
      onclick: () => { if (a.run?.() !== false) close(); },
    }, a.label))) : '',
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  // Fokus auf das Eingabefeld, sonst auf den ersten (harmlosen) Knopf statt auf „Schließen“.
  (dlg.querySelector('[autofocus], .sw-dialog-body :is(input, select, textarea)') || dlg.querySelector('footer button'))?.focus();
  return close;
};

const pops = [];
SW.popover = (anchor, content, { label, closeOnBlur } = {}) => {
  const open = pops.find((p) => p.anchor === anchor);
  if (open) { open.close(); return () => {}; }
  const box = h('div', { class: 'sw-pop', popover: 'manual', role: 'dialog', 'aria-label': label || 'Auswahl', tabindex: '-1' }, content);
  (anchor.closest('dialog') || document.body).append(box);
  box.showPopover();
  const place = () => {
    const a = anchor.getBoundingClientRect(), w = box.offsetWidth, ht = box.offsetHeight;
    const below = a.bottom + 8 + ht <= innerHeight || a.top < ht + 8;
    box.style.left = `${Math.max(8, Math.min(a.left + a.width / 2 - w / 2, innerWidth - w - 8))}px`;
    box.style.top = `${Math.max(8, below ? Math.min(a.bottom + 8, innerHeight - ht - 8) : a.top - ht - 8)}px`;
  };
  const resize = new ResizeObserver(place);
  resize.observe(box);
  addEventListener('scroll', place, true);
  addEventListener('resize', place);
  const entry = { anchor, box };
  // Fokus verlässt Popover und Knopf: schließen, der Fokus bleibt, wo er hingegangen ist.
  const left = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) entry.close(); };
  if (closeOnBlur) document.addEventListener('focusin', left);
  entry.close = () => {
    const i = pops.indexOf(entry);
    if (i < 0) return;
    pops.splice(i).slice(1).forEach((p) => p.close());
    const hadFocus = box.contains(document.activeElement);
    document.removeEventListener('focusin', left);
    resize.disconnect();
    removeEventListener('scroll', place, true);
    removeEventListener('resize', place);
    box.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (hadFocus && anchor.isConnected) anchor.focus();
  };
  pops.push(entry);
  anchor.setAttribute('aria-expanded', 'true');
  place();
  (box.querySelector('[autofocus]') || box.querySelector('button:not([disabled]), input, select, textarea') || box).focus({ preventScroll: true });
  return entry.close;
};
document.addEventListener('pointerdown', (e) => {
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i];
    if (p.box.contains(e.target) || p.anchor.contains(e.target)) return;
    p.close();
  }
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pops.length) {
    e.preventDefault();
    e.stopPropagation();
    pops[pops.length - 1].close();
  }
}, true);
const closeLayers = () => {
  closeFly();
  while (pops.length) pops[0].close();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
};

SW.menu = (anchor, items) => {
  let close;
  const list = h('div', { class: 'sw-menu', role: 'menu' }, items.flatMap((it) => [it.sep && h('hr'), h('button', {
    type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '', disabled: it.disabled,
    onclick: () => { close(); it.run?.(); }, title: it.label,
  }, it.icon && SW.icon(it.icon, 18), h('span', null, it.label))]));
  list.addEventListener('keydown', (e) => {
    const b = [...list.querySelectorAll('button:not([disabled])')], i = b.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null;
    if (next === null) return;
    e.preventDefault();
    b.at(next % b.length)?.focus();
  });
  close = SW.popover(anchor, list, { label: 'Menü' });
  return close;
};

/* ---------- Bühne ---------- */
// Geschätzte Länge der Sprachausgabe in ms (0 = keine); für „nach“ und „mit der Sprachausgabe“.
SW.voiceMs = (alert, values = {}) => {
  if (!alert?.voice?.on) return 0;
  const sm = SW.EV[alert.ev].sample;
  const text = `${alert.voice.text || ''} ${alert.voice.readMessage ? values.message ?? values.text ?? sm.text : ''}`;
  return Math.min(Math.round(alert.duration * 0.7), 900 + text.trim().length * 55);
};
function backdrop() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 160 90');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  svg.setAttribute('class', 'sw-backdrop');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<rect width="160" height="90" fill="#1b2a36"/><circle cx="112" cy="27" r="11" fill="#3b4a58"/>'
    + '<path d="M0 62 26 38l19 17 27-31 33 35 20-18 35 29v20H0Z" fill="#263845"/>'
    + '<path d="M0 72 34 55l30 15 31-13 29 16 36-12v29H0Z" fill="#21323b"/>'
    + '<path d="M0 79h160v11H0Z" fill="#182830"/><path d="m66 90 12-22h4l12 22Z" fill="#2d404a"/>'
    + '<g fill="#f1f5ee" opacity=".16"><rect x="5" y="6" width="30" height="2.4" rx="1.2"/><rect x="5" y="10.5" width="19" height="2.4" rx="1.2"/><circle cx="150" cy="10" r="5"/></g>'
    + '<g opacity=".5"><rect x="124" y="60" width="31" height="24" rx="2" fill="#0f1b22"/><circle cx="139.5" cy="70" r="5" fill="#40535e"/><path d="M129 84c1-7 6-9 10.5-9s9.5 2 10.5 9Z" fill="#40535e"/></g>';
  return svg;
}
// Platzhalter je Ereignisart wie src/shared/catalog.ts (PLACEHOLDERS_BY_EVENT); {event}, {channel} und {ai} gibt es immer.
SW.PLACEHOLDERS = Object.fromEntries(Object.entries({
  raid: 'name viewers amount category', follow: 'name', wave: 'count', sub: 'name tier previous_tier upgrade_kind duration_months',
  resub: 'name tier months streak message command args', gift: 'name amount total total_gifted tier', bits: 'name amount type message command args', cheer: 'name amount message command args',
  points: 'name reward cost message command args', hype: 'amount level total goal progress type', hyperun: 'amount level total goal progress type', hypeend: 'amount level total type',
  chat: 'name message command args', shoutout: 'name viewers', shoutoutin: 'name viewers', online: 'type', offline: '', test: '',
}).map(([k, list]) => [k, `${list} event channel ai`.trim().split(' ')]));
const PHRASES = {
  raid: 'raided mit {viewers} Zuschauern', follow: 'folgt jetzt', wave: '{count} neue Follower', sub: 'hat abonniert', resub: 'hat erneut abonniert', gift: 'verschenkt {amount} Abos',
  bits: 'nutzt ein Power-up', cheer: 'cheert mit {amount} Bits', points: 'löst {reward} ein', hype: 'startet einen Hype Train', hyperun: 'Hype Train erreicht Level {level}', hypeend: 'beendet einen Hype Train',
  chat: 'schreibt im Chat', shoutout: 'bekommt einen Shoutout', shoutoutin: 'gibt dir einen Shoutout', test: 'testet Alertwerk',
};
const ALL_PLACEHOLDERS = [...new Set(Object.values(SW.PLACEHOLDERS).flat())];
// Welche Art meint eine Sub-Weiche? 'sub' (neu) oder 'resub' (Verlängerung), wie concreteSubType in src/shared/subscription.ts.
SW.placeholderEvent = (ev, conds = []) => {
  if (ev !== 'sub') return ev;
  const list = conds.map((c) => upgrade(c, ev)), kinds = new Set(['new', 'renewal']);
  for (const { field, op, value } of list) {
    if (field !== 'ctx.sub_kind') continue;
    const values = [].concat(value);
    for (const k of [...kinds]) if ((op === 'eq' || op === 'in') ? !values.includes(k) : (op === 'neq' || op === 'nin') && values.includes(k)) kinds.delete(k);
  }
  if (kinds.size === 1) return kinds.has('new') ? 'sub' : 'resub';
  const allowsOne = ({ op, value: x }) => (op === 'eq' ? +x === 1 : op === 'neq' ? +x !== 1 : op === 'gte' ? 1 >= x : op === 'lte' ? 1 <= x
    : op === 'between' ? x[0] <= 1 && 1 <= x[1] : op === 'in' ? [].concat(x).includes(1) : op === 'nin' ? ![].concat(x).includes(1) : true);
  const renewal = list.some((c) => /^(ctx\.sub_streak_months|ctx\.message|streak_months|cumulative_months|duration_months|message\..*)$/.test(c.field.replace(/^twitch\./, '')))
    || list.some((c) => c.field === 'ctx.sub_months' && !allowsOne(c));
  return renewal ? 'resub' : 'sub';
};
// SW.fill(text, ev, { user, amount, text, …Platzhalter }, all): nur was das Ereignis füllt, der Rest bleibt leer
// (Aktionen, Regelvorschau, echte Ereignisse). all: Editor, Kacheln und Szene füllen alle Platzhalter.
SW.fill = (template, e, v = {}, all = false) => {
  const n = (x) => (x === null || x === undefined || x === '' ? '' : SW.num(+x));
  const message = String(v.message ?? v.text ?? ''), amount = v.amount;
  const word = message.startsWith('!') ? message.split(/\s+/) : [];
  const sample = {
    name: v.name ?? v.user, message, amount: n(amount), viewers: n(amount), count: n(amount), months: n(amount), level: n(amount), total: n(amount),
    total_gifted: n(amount === null || amount === undefined ? '' : amount * 4), streak: n(amount), duration_months: '3', tier: 'Stufe 1', previous_tier: 'Stufe 1', upgrade_kind: 'Prime',
    category: 'Just Chatting', command: word[0] || '', args: word.slice(1).join(' '), reward: 'Stiller Gruß', cost: n(amount || 500), goal: '1.800', progress: '1.200',
    type: e === 'online' ? 'live' : e === 'bits' ? 'Power-up' : 'Hype Train', channel: channel().name, ai: 'Was für ein Auftritt!',
  };
  const values = Object.fromEntries((all ? ALL_PLACEHOLDERS : SW.PLACEHOLDERS[e] || []).map((k) => [k, String(v[k] ?? sample[k] ?? '')]));
  values.event = (PHRASES[e] || '').replace(/\{([a-z_]+)\}/g, (_, k) => values[k] ?? '');
  return String(template || '').replace(/\{([a-z_]+)\}/gi, (_, k) => values[k] ?? '').replace(/\s+/g, ' ').trim();
};
const monogram = (name) => String(name || '?').replace(/[^\p{L}]/gu, '').slice(0, 2) || '?';
// Ausgangslage je Bewegung: auch Eingang/Ausgang „slide-right“ (von rechts) und „slide-down“ (von oben)
const OFF = (SW.MOTION_OFF = { fade: '', 'slide-up': 'translateY(14cqh)', 'slide-down': 'translateY(-14cqh)', 'slide-left': 'translateX(-14cqw)', 'slide-right': 'translateX(14cqw)', zoom: 'scale(.6)', pop: 'scale(.3)', none: '' });
// Zeitplan eines Alerts (#185): start 'after-voice' wartet auf die Stimme, end 'with-voice' geht mit ihr.
// { v, total, layers: [{ l, base, from, to }] } in ms; base = Beginn der Ebene, from = base + in.delay.
SW.timing = (alert, v = SW.voiceMs(alert)) => {
  const layers = alert.layers.map((l) => {
    const base = l.start === 'after-voice' ? v : 0;
    return { l, base, from: base + (l.in?.delay || 0) };
  });
  const total = Math.max(alert.duration, 1000, v, ...layers.map((x) => (x.base ? x.base + alert.duration / 2 : 0)));
  const leaves = (l) => l.out && l.out.kind !== 'none';
  const window_ = Math.max(0, ...alert.layers.filter(leaves).map((l) => (l.out.delay || 0) + (l.out.dur || 0)));
  layers.forEach((x) => {
    x.to = x.l.end === 'with-voice' && v ? Math.min(total, Math.max(v, x.from)) : total;
    x.exit = leaves(x.l) ? Math.min(x.to, Math.max(x.from, x.to - window_ + (x.l.out.delay || 0))) : x.to; // Beginn des Ausgangs
  });
  return { v, total, layers };
};
// Zeitleiste: alle Ebenen einer Bühne (SW.stage mit play: true) auf den Zeitpunkt t stellen und anhalten.
SW.seek = (stage, t) => {
  stage.querySelectorAll('[data-layer]').forEach((el) => {
    const at = Math.max(0, Math.min(t, +el.dataset.total - 1));
    el.getAnimations().forEach((a) => { a.pause(); a.currentTime = at; });
    el.style.visibility = t >= +el.dataset.from && t <= +el.dataset.to ? '' : 'hidden'; // gilt auch bei reduzierter Bewegung
  });
};
function animate(el, l, x, total_, loop) {
  const total = total_ + (loop ? 700 : 0);
  const at = (ms) => Math.min(1, Math.max(0, ms / total));
  const inStart = Math.min(x.from, x.to);
  const inEnd = inStart + (l.in.kind === 'none' ? 1 : l.in.dur);
  const outLen = l.out.kind === 'none' ? 1 : l.out.dur;
  const outStart = Math.max(inEnd, l.out.kind === 'none' ? x.to - outLen : x.exit);
  const state = (kind, shown) => ({ opacity: shown ? 1 : 0, transform: shown ? 'none' : OFF[kind] || 'none' });
  const frames = [
    { ...state(l.in.kind, false), offset: 0 },
    { ...state(l.in.kind, false), offset: at(inStart), easing: l.in.kind === 'pop' ? 'cubic-bezier(.3,1.6,.5,1)' : 'cubic-bezier(.2,.8,.2,1)' },
    { ...state(l.in.kind, true), offset: at(inEnd) },
    { ...state(l.out.kind, true), offset: at(outStart), easing: 'ease-in' },
    { ...state(l.out.kind, false), offset: at(outStart + outLen) }, // at() begrenzt auf das Ende
    { ...state(l.out.kind, false), offset: 1 },
  ];
  el.animate(frames, { duration: total, iterations: loop ? Infinity : 1, fill: 'both' });
}
// Text in Wörter und Buchstaben zerlegen, damit Effekte einzeln greifen und Wörter nicht zerreißen.
const split = (text) => text.split(/(\s+)/).map((word) => (/^\s*$/.test(word) ? word : h('span', { class: 'sw-word' }, [...word].map((ch) => h('span', { class: 'sw-ch' }, ch)))));
// Zeichnet ALLE sichtbaren Eigenschaften einer Ebene; Editor, Galerie, Test, Live und Szene nutzen nur das.
function drawLayer(l, v, color) {
  const pct = (n) => `${n}%`;
  const effect = l.effect && l.effect !== 'none' ? l.effect : '';
  const el = h('div', {
    class: `sw-layer sw-layer-${l.type}${effect ? ` sw-fx-${effect}` : ''}`,
    dataset: { layer: l.id },
    style: { left: pct(l.x), top: pct(l.y), width: pct(l.w), height: pct(l.h), color: l.color || '#f1f5ee', fontSize: `${l.size}cqh`, borderRadius: l.radius >= 50 ? '50%' : `${l.radius}cqh` },
  });
  if (l.type === 'avatar' || (l.type === 'shape' && (l.shape ? l.shape === 'circle' : l.radius >= 50))) Object.assign(el.style, squareBox(l, SW.state.scene));
  if (l.type === 'avatar' && l.shape) el.style.borderRadius = { circle: '50%', rounded: `${l.radius > 0 && l.radius < 50 ? l.radius : 3}cqh`, square: '0' }[l.shape];
  if (l.type === 'shape' && l.shape) el.style.borderRadius = { rect: '0', rounded: `${l.radius ?? 8}cqh`, pill: '999px', circle: '50%' }[l.shape];
  if (l.fill) el.style.background = l.fill;
  if (l.gradient) el.style.background = `linear-gradient(${l.gradient.angle ?? 180}deg, ${l.gradient.from}, ${l.gradient.to})`;
  if (l.border) el.style.border = `${l.border.width}cqh solid ${l.border.color}`;
  if (l.pad) el.style.padding = `${l.pad}cqh`;
  if (l.opacity != null && l.opacity < 100) el.style.filter = `opacity(${Math.max(0, l.opacity)}%)`; // filter, nicht opacity: die Bewegung nutzt opacity
  if (l.type === 'text') el.style.fontWeight = String(l.weight || 700);
  const font = SW.FONTS.find((f) => f.key === l.font);
  if (font && l.font !== 'sans') el.style.fontFamily = font.css;
  const textual = l.type === 'text' || l.type === 'avatar';
  const textShadow = [], boxShadow = [];
  if (l.outline > 0) {
    const o = `${l.outline}cqh`, c = l.outlineColor || '#10201f';
    if (textual) textShadow.push(...[[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]].map(([x, y]) => `calc(${o} * ${x}) calc(${o} * ${y}) 0 ${c}`));
    else boxShadow.push(`0 0 0 ${o} ${c}`);
  }
  if (l.shadow) { // Grenzen und Einheiten wie compose.ts/stage.ts: dx % der Breite, dy und Unschärfe % der Höhe
    const s = { color: '#17181bcc', blur: 1.2, dx: 0, dy: 0.2, ...(typeof l.shadow === 'object' ? l.shadow : {}) };
    const lim = (n, lo, hi) => Math.min(hi, Math.max(lo, +n || 0));
    (textual && !l.fill ? textShadow : boxShadow).push(`${lim(s.dx, -20, 20)}cqw ${lim(s.dy, -20, 20)}cqh ${lim(s.blur, 0, 20)}cqh ${s.color}`);
  }
  if (l.type === 'avatar' && l.ring) boxShadow.push(`0 0 0 ${l.ring.width || 0.6}cqh ${l.ring.color || '#ffc93c'}`);
  if (l.glow) boxShadow.push(`0 0 ${l.glow.blur ?? 3}cqh ${l.glow.spread ?? 0.5}cqh ${l.glow.color}`);
  if (textShadow.length) el.style.textShadow = textShadow.join(', ');
  if (boxShadow.length) el.style.boxShadow = boxShadow.join(', ');
  if (l.type === 'text') {
    el.style.textAlign = l.align;
    el.style.justifyContent = l.align === 'left' ? 'flex-start' : l.align === 'right' ? 'flex-end' : 'center';
    if (l.valign) el.style.alignItems = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[l.valign];
    const text = SW.fill(l.text, v.ev, v, v.preview);
    const span = h('span', null, ['letters', 'decrypt', 'wave', 'gloss'].includes(effect) ? split(text) : text); // eigene Ebene: ein Flex-Kind selbst wird nicht geklemmt
    // Wie src/stage.ts: höchstens maxLines Zeilen mit Auslassung, und nie mehr, als in den Kasten passen.
    const lines = Math.min(l.maxLines || 99, Math.max(1, Math.floor((l.h - 2 * (l.pad || 0)) / (l.size * 1.12))));
    Object.assign(span.style, { display: '-webkit-box', webkitBoxOrient: 'vertical', webkitLineClamp: String(lines), overflow: 'hidden' });
    el.style.overflow = 'hidden';
    el.append(h('span', { class: 'sw-text' }, span));
  } else if (l.type === 'avatar') el.append(monogram(v.user));
  else if (l.type === 'wave') {
    const style = l.style || 'bars';
    el.classList.add(`sw-wave-${style}`);
    el.append(...(style === 'bars' ? [35, 70, 100, 55, 85, 45, 75, 30].map((ht, i) => h('i', { style: { height: `${ht}%`, animationDelay: `${i * -130}ms` } })) : [h('i')]));
  } else if (l.type === 'image') {
    el.style.setProperty('--tint', l.color || color);
    el.append(h('i'), h('i'), h('i'));
  } else if (effect) { // Form mit Effekt: ruhend ein festes Bild, bewegt nur im Abspielen
    const fx = fxOf(l), tint = l.fx?.color || (l.color && l.color !== '#f1f5ee' ? l.color : color);
    el.style.setProperty('--tint', tint);
    const particles = effect === 'particles';
    if (particles) el.style.setProperty('--dy', fx.direction === 'down' ? '4cqh' : '-4cqh');
    el.append(h('span', { class: 'sw-fx' }, Array.from({ length: particles ? fx.count : 3 }, (_, i) => h('i', {
      style: {
        ...(particles ? { left: `${(i * 37 + 7) % 96}%`, top: `${(i * 53 + 11) % 92}%`, '--s': `${1 + (i % 3) * 0.6}cqh` } : { background: [fx.color, fx.color_b, tint][i] }),
        animationDuration: `${fx.period_ms / 2}ms`, // hin und zurück = ein Durchlauf
        animationDelay: `${i * (particles ? -210 : -2300)}ms`,
        ...(!particles && fx.direction === 'reverse' && { animationDirection: 'alternate-reverse' }),
      },
    }))));
  }
  return el;
}
const GLYPHS = 'ABCDEFGHKMNPRSTUVWXYZ#%&*+?';
function playEffect(el, l) {
  const chars = [...el.querySelectorAll('.sw-ch')], start = l.in.delay || 0, n = chars.length;
  if (!n) return;
  const fx = fxOf(l), rank = (i) => (fx.direction === 'reverse' ? n - 1 - i : i);
  if (l.effect === 'letters') {
    const one = Math.min(260, fx.duration_ms), gap = (fx.duration_ms - one) / Math.max(1, n - 1);
    chars.forEach((ch, i) => ch.animate([{ opacity: 0, transform: 'translateY(.4em)' }, { opacity: 1, transform: 'none' }], { duration: one, delay: start + rank(i) * gap, fill: 'backwards' }));
  } else if (l.effect === 'wave') chars.forEach((ch, i) => ch.animate([{ transform: 'none' }, { transform: `translateY(-${fx.amplitude_em}em)` }, { transform: 'none' }, { transform: 'none' }], { duration: fx.period_ms, delay: start + rank(i) * 70, iterations: Infinity }));
  else if (l.effect === 'gloss') chars.forEach((ch, i) => ch.animate([{}, { color: fx.color, filter: 'brightness(1.6)', offset: 0.08 }, { offset: 0.2 }, {}], { duration: fx.period_ms, delay: start + 400 + rank(i) * 35, iterations: Infinity }));
  else if (l.effect === 'decrypt') {
    const final = chars.map((ch) => ch.textContent), steps = n * 2, pause = fx.duration_ms / steps;
    const from = performance.now() + start;
    const step = () => { // nach der Uhr, damit die Dauer auch bei gedrosselten Timern stimmt
      const tick = Math.floor((performance.now() - from) / pause);
      chars.forEach((ch, i) => { ch.textContent = rank(i) * 2 < tick ? final[i] : GLYPHS[(i * 7 + tick * 11) % GLYPHS.length]; });
      if (tick < steps && (tick < 2 || el.isConnected)) setTimeout(step, Math.max(30, pause));
      else chars.forEach((ch, i) => { ch.textContent = final[i]; });
    };
    setTimeout(step, start);
  }
}
const waiting = new WeakMap();
const Observer = window.IntersectionObserver || class { observe(el) { waiting.get(el)?.(); } unobserve() {} };
const visible = new Observer((entries) => entries.forEach((en) => {
  if (!en.isIntersecting) return;
  visible.unobserve(en.target);
  waiting.get(en.target)?.();
}), { rootMargin: '200px' });
// Prozentmaße eines Quadrats in Pixeln, mittig im Rahmen der Ebene.
const squareBox = (l, canvas) => {
  const side = Math.min(l.w * canvas.w, l.h * canvas.h) , w = side / canvas.w, h_ = side / canvas.h;
  return { left: `${l.x + (l.w - w) / 2}%`, top: `${l.y + (l.h - h_) / 2}%`, width: `${w}%`, height: `${h_}%` };
};
SW.squareBox = squareBox;
SW.stage = (alertId, { values, play = false, loop = false, state = 'normal', lazy = false, ownText, rule: ruleId, voiceMs } = {}) => {
  const alert = typeof alertId === 'object' ? alertId : SW.state.alerts.find((a) => a.id === alertId); // Objekt: gespeicherte Szene
  if (state === 'normal' && SW.isBlocked(values?.name ?? values?.user)) state = 'neutral';
  const moving = play && !reduced();
  const root = h('div', { class: `sw-stage${moving ? ' playing' : ''}`, dataset: alert ? { ev: alert.ev, alert: alert.id, state } : {}, role: 'img', 'aria-label': alert ? `Vorschau: ${alert.name}${state === 'neutral' ? ', neutral' : ''}` : 'Vorschau ohne Alert' });
  const frame = h('div', { class: 'sw-frame' }, backdrop());
  root.append(frame);
  if (!alert) return root;
  const own = ownText ?? SW.state.rules.find((r) => r.id === ruleId)?.ownText;
  const timing = SW.timing(alert, state === 'neutral' ? 0 : voiceMs ?? SW.voiceMs(alert, values));
  root.timing = timing;
  // Gespeicherte Szene (Ereignis): die Listen-Ebene zeigt das damals gespielte Medium.
  const played = typeof alertId === 'object' && SW.state.media.find((m) => m.id === alert.media?.[0]);
  const images = alert.layers.filter((l) => l.type === 'image');
  const holder = images.find((l) => l.id === alert.listLayer) || images.filter((l) => !l.off && !l.hidden).sort((x, y) => y.w * y.h - x.w * x.h)[0];
  const draw = () => {
  const s = { ...SW.EV[alert.ev].sample, ...values }; // beide Schreibweisen: name/message und user/text
  const v = { ...values, preview: values ? values.preview : true, ev: values?.ev || (alert.ev === 'sub' && values?.amount > 1 ? 'resub' : alert.ev), name: undefined, message: undefined, user: values?.name ?? s.user, amount: s.amount, text: values?.message ?? s.text };
  if (state === 'neutral') Object.assign(v, { user: '', text: '' }); // wie src/shared/compose.ts: nichts Zuschauer-Eigenes
  for (const l of alert.layers) {
    if (l.hidden || (l.states && !l.states.includes(state))) continue;
    if (state === 'neutral' && (l.type === 'avatar' || (l.type === 'text' && /\{(?:message|args|command)\}/.test(own && l.role === 'main' ? own : l.text)))) continue; // wie src/shared/compose.ts
    const el = drawLayer(own && l.role === 'main' ? { ...l, text: own } : l, v, SW.EV[alert.ev].color);
    if (played && l === holder) { el.title = played.name; el.style.setProperty('--tint', `hsl(${played.hue} 70% 68%)`); }
    frame.append(el);
    const x = timing.layers.find((o) => o.l === l);
    Object.assign(el.dataset, { from: x.from, to: x.to, total: timing.total });
    if (moving) { animate(el, l, x, timing.total, loop); playEffect(el, x.base ? { ...l, in: { ...l.in, delay: x.from } } : l); }
  }
  };
  // Auch ohne Bild-Ebene (Video, Ton) steht da, welches Medium lief.
  if (played) frame.append(h('span', { class: 'sw-stage-medium', dataset: { medium: played.id } }, played.name));
  if (lazy) { waiting.set(root, draw); visible.observe(root); } else draw(); // lazy: Vorschaubilder in langen Listen
  return root;
};

/* ---------- Orte und Routing ---------- */
const PLACES = [['live', 'Live'], ['rules', 'Regeln'], ['alerts', 'Alerts'], ['material', 'Material'], ['channel', 'Kanal']];
const ALL = [...PLACES, ['changes', 'Änderungen'], ['channels', 'Kanäle']]; // „Änderungen“ liegt im Kopf, nicht in der Leiste
const places = {};
let cleanup = null, started = false;
SW.place = (key, def) => { places[key] = def; if (started && current() === key) route(); };
const current = () => {
  const key = location.hash.slice(1).split('?')[0];
  return ALL.some(([k]) => k === key) ? key : 'live';
};
SW.params = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
SW.go = (place, params = {}) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  const next = `#${place}${q ? `?${q}` : ''}`;
  if (location.hash !== next) location.hash = next;
};
let shown = null;
function route() {
  const key = current(), view = $('#sw-view');
  closeLayers();
  try { cleanup?.(); } catch (err) { console.error(err); }
  cleanup = null;
  const root = h('div', { class: 'sw-place', dataset: { place: key } });
  view.replaceChildren(root);
  const def = places[key], label = ALL.find(([k]) => k === key)[1];
  const note = (text) => root.replaceChildren(h('header', { class: 'place-head' }, h('h1', null, label)), h('p', { class: 'sw-empty' }, SW.icon(key === 'changes' ? 'clock' : key, 40), text));
  const head = () => h('header', { class: 'place-head' }, h('h1', null, key === 'channels' ? 'Deine Kanäle' : label));
  const retry = () => h('button', { type: 'button', class: 'btn', onclick: () => { SW.demo = 'normal'; } }, 'Erneut laden');
  const failed = key === 'channels' ? 'Kanäle konnten nicht geladen werden' : `${label} konnte nicht geladen werden`;
  const gated = ['login', 'notfound', 'suspended'].includes(special) && key !== 'channels';
  document.body.classList.toggle('sw-gated', gated);
  document.body.dataset.activeSection = key;
  if (gated) gate(root);
  else if (demo === 'loading') root.replaceChildren(head(), h('div', { class: `sw-skeleton${key === 'changes' ? ' rows' : ''}`, role: 'status', 'aria-busy': 'true', 'aria-label': key === 'channels' ? 'Kanäle werden geladen' : `${label} lädt` }, Array.from({ length: key === 'changes' ? 8 : 4 }, () => h('i'))));
  else if (demo === 'error' && key !== 'changes') root.replaceChildren(head(), h('div', { class: 'sw-empty', role: 'alert' }, SW.icon('warning', 40), h('h2', null, failed), h('p', null, 'Bitte prüfe deine Verbindung und lade erneut.'), retry()));
  else if (key === 'channels') channelsPage(root);
  else if (!def) note('Dieser Ort ist noch nicht gebaut.');
  else {
    try {
      const res = def.render(root, SW.params());
      if (typeof res === 'function') cleanup = res;
    } catch (err) {
      console.error(err);
      note('Dieser Ort lässt sich gerade nicht anzeigen.');
    }
  }
  // Änderungen: Ladefehler lässt die geladene Liste stehen und sagt es darüber
  if (demo === 'error' && key === 'changes' && !gated) root.prepend(h('div', { class: 'sw-strip', role: 'alert' }, SW.icon('warning', 18), h('span', null, 'Aktualisieren fehlgeschlagen. Du siehst den zuletzt geladenen Stand.'), retry()));
  paintPill();
  if (document.body.classList.contains('sw-picker') !== (key === 'channels')) paintTop();
  if (key !== 'channels') setTitle();
  document.querySelectorAll('.sw-rail a').forEach((a) => (a.dataset.place === key ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const history = $('[data-top="changes"]');
  if (history) key === 'changes' ? history.setAttribute('aria-current', 'page') : history.removeAttribute('aria-current');
  if (shown !== key) scrollTo(0, 0);
  shown = key;
}

/* ---------- Schnellsuche ---------- */
// Entwurf: nach „Neue Adresse“ (Kanal → Verbindung) trägt der Schlüssel eine laufende Nummer
SW.linkUrl = (role) => {
  const n = SW.state.setup.links?.[`${SW.state.channel}:${role}`];
  return `https://alertwerk.example/${role}/${role === 'goal' ? 'beispiel' : ''}#key=beispiel-schluessel${n ? `-neu${n}` : ''}`;
};
const testEvent = (key) => SW.whenLive('test', () => {
  const item = SW.fire(key);
  const name = SW.state.alerts.find((a) => a.id === item.out?.alert)?.name;
  const result = name || (item.out?.kind === 'topfi' ? 'Topfi übernimmt' : 'kein Alert');
  SW.toast(`Test ${SW.EV[key].label}: ${result}`, { icon: SW.EV[key].icon, action: current() === 'live' ? null : 'Ansehen', onAction: () => SW.go('live') });
});
async function copyOverlay() {
  try {
    await navigator.clipboard.writeText(SW.linkUrl('overlay'));
    SW.toast('Overlay-URL kopiert', { icon: 'check' });
  } catch {
    SW.dialog({ title: 'Overlay-URL', body: h('input', { class: 'mono', readonly: true, value: SW.linkUrl('overlay'), 'aria-label': 'Overlay-URL', onfocus: (e) => e.target.select() }) });
  }
}
function searchItems() {
  const s = SW.state, ic = (icon, e) => ({ icon, e });
  const to = (group, label, icon, place, params, words = '', hint) => ({ group, label, ...ic(icon), words, hint, run: () => {
    const was = location.hash;
    SW.go(place, params);
    if (location.hash === was) route(); // gleiche Adresse, inzwischen anderes gewählt: neu zeichnen
  } });
  return [
    ...PLACES.map(([k, label]) => to('Orte', label, k, k)),
    to('Orte', 'Änderungen', 'clock', 'changes', {}, 'Papierkorb Audit-Log Verlauf Gelöschtes Rückgängig zurückholen Protokoll'),
    to('Orte', 'Kanäle', 'channel', 'channels', {}, 'Kanal wechseln hinzufügen Übersicht'),
    { group: 'Linien', label: 'Follow-Welle', ...ic(SW.EV.wave.icon, 'wave'), words: 'Schwelle Zeitfenster', run: () => SW.go('rules', { ev: 'wave' }) },
    ...SW.FAMILIES.map((f) => ({ group: 'Linien', label: f.label, ...ic(SW.EV[f.kinds[0]].icon, f.kinds[0]), words: f.kinds.map((k) => SW.EV[k].label).join(' '), run: () => SW.go('rules', { ev: f.kinds[0] }) })),
    ...s.rules.map((r) => ({ group: 'Regeln', label: r.name, hint: SW.EV[r.ev].label, ...ic(SW.EV[r.ev].icon, r.ev), run: () => SW.go('rules', { ev: r.ev, rule: r.id }) })),
    ...s.alerts.map((a) => ({ group: 'Alerts', label: a.name, hint: SW.EV[a.ev].label, ...ic(SW.EV[a.ev].icon, a.ev), run: () => SW.go('alerts', { id: a.id }) })),
    ...s.counters.map((x) => ({ group: 'Zähler', label: x.name, hint: SW.num(x.value), ...ic('counter'), run: () => SW.go('material', { tab: 'zaehler', id: x.id }) })),
    ...s.media.filter((m) => !m.trashedAt).map((m) => ({ group: 'Medien', label: m.name, ...ic({ sound: 'volume', image: 'image', video: 'video' }[m.kind]), run: () => SW.go('material', { tab: 'medien', id: m.id }) })),
    ...s.lists.map((l) => to('Listen', l.name, 'list', 'material', { tab: 'listen', id: l.id })),
    to('Einstellungen', 'Szene', 'layers', 'alerts', { tab: 'scene' }, 'Format Hintergrund Größe'),
    to('Einstellungen', 'Stimme', 'mic', 'material', { tab: 'stimme' }, 'Sprachausgabe TTS'),
    to('Einstellungen', 'Sperrliste und Sperrbegriffe', 'lock', 'material', { tab: 'listen', view: 'block' }, 'blockieren Geschenke anonym'),
    to('Einstellungen', 'Alerts an Topfi übergeben', 'topfi', 'channel', { tab: 'topfi' }, 'Delegation'),
    to('Einstellungen', 'Topfi-Untertitel', 'topfi', 'channel', { tab: 'topfi' }, 'Delegation'),
    to('Einstellungen', 'Verbindung und Abos', 'plug', 'channel', { tab: 'verbindung' }, 'Twitch autorisieren Status OBS'),
    to('Einstellungen', 'Warteschlange und Chat-Grenze', 'sliders', 'channel', { tab: 'verbindung' }, 'Grenzen Limit'),
    to('Einstellungen', 'Team', 'users', 'channel', { tab: 'team' }, 'Manager einladen'),
    to('Einstellungen', 'Ereignisse', 'live', 'live', { view: 'log' }, 'Verlauf Protokoll'),
    to('Einstellungen', 'Papierkorb', 'trash', 'changes', { tab: 'papierkorb' }, 'Gelöschtes gelöschte Medien wiederherstellen'),
    ...s.changes.map((e) => to('Änderungen', SW.changeTitle(e), 'clock', 'changes', { id: e.id }, e.who, e.who)),
    ...Object.keys(SW.EV).map((k) => ({ group: 'Aktionen', label: k === 'test' ? 'Testereignis senden' : `${SW.EV[k].label} testen`, ...ic(SW.EV[k].icon, k), run: () => testEvent(k) })),
    { group: 'Aktionen', label: 'Overlay-URL kopieren', ...ic('copy'), run: copyOverlay },
  ];
}
function openSearch() {
  if ($('.sw-search')) return;
  closeLayers();
  const all = searchItems();
  let hits = [], active = 0;
  const list = h('div', { class: 'sw-results', role: 'listbox', id: 'sw-results', 'aria-label': 'Treffer' });
  const input = h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'sw-results', 'aria-label': 'Suchen', placeholder: innerWidth < 900 ? 'Suchen oder testen' : 'Regel, Alert, Zähler oder Aktion suchen', autocomplete: 'off', spellcheck: 'false' });
  const count = h('p', { class: 'sw-count muted', role: 'status' });
  const dlg = h('dialog', { class: 'sw-dialog sw-search', 'aria-label': 'Schnellsuche' },
    h('div', { class: 'sw-search-bar' }, SW.icon('search'), input, h('kbd', null, 'Esc')), list, count);
  const select = (i, scroll = true) => {
    active = hits.length ? (i + hits.length) % hits.length : 0;
    list.querySelectorAll('[role=option]').forEach((o, j) => o.setAttribute('aria-selected', String(j === active)));
    input.setAttribute('aria-activedescendant', hits.length ? `sw-hit-${active}` : '');
    if (scroll) $(`#sw-hit-${active}`, list)?.scrollIntoView({ block: 'nearest' });
  };
  const run = (i) => { const it = hits[i]; if (!it) return; dlg.close(); dlg.remove(); it.run(); };
  const paint = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((it) => words.every((w) => `${it.label} ${it.hint || ''} ${it.group} ${it.words || ''}`.toLowerCase().includes(w)));
    // Höchstens 8 je Gruppe und 60 insgesamt; bleibt nur eine Gruppe, zeigt sie bis zu 60.
    const per = new Set(found.map((it) => it.group)).size > 1 ? 8 : 60, seen = {};
    hits = found.filter((it) => (seen[it.group] = (seen[it.group] || 0) + 1) <= per).slice(0, 60);
    count.textContent = hits.length < found.length ? `${hits.length} von ${SW.num(found.length)} Treffern. Tippe mehr, um einzugrenzen.` : `${SW.num(found.length)} Treffer`;
    let group = null;
    list.replaceChildren(...hits.flatMap((it, i) => {
      const head = it.group !== group && h('div', { class: 'sw-group', role: 'presentation' }, (group = it.group));
      const opt = h('div', { role: 'option', id: `sw-hit-${i}`, dataset: it.e ? { ev: it.e } : {}, onclick: () => run(i), onpointermove: () => active !== i && select(i, false) },
        h('span', { class: it.e ? 'badge-ev' : 'sw-hit-icon' }, SW.icon(it.icon, 18)), h('span', { class: 'sw-hit-label', title: it.label }, it.label), it.hint && h('span', { class: 'muted' }, it.hint));
      return head ? [head, opt] : [opt];
    }));
    if (!hits.length) list.append(h('p', { class: 'sw-empty' }, 'Nichts gefunden.'));
    list.scrollTop = 0;
    select(0, false);
  };
  input.addEventListener('input', paint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') select(active + 1);
    else if (e.key === 'ArrowUp') select(active - 1);
    else if (e.key === 'Enter') run(active);
    else return;
    e.preventDefault();
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  paint();
  dlg.showModal();
  input.focus();
}

/* ---------- Kopf: Kanalmenü, Overlay, Demo-Zustände ---------- */
const ROLE = (SW.ROLE_LABELS = { owner: 'Besitzer', manager: 'Manager', admin: 'Super-Admin' });
const STATUS = (SW.STATUS_LABELS = { active: 'Aktiv', invited: 'Noch nicht autorisiert', suspended: 'Gesperrt' });
// Fremd entscheidet das angemeldete Konto, nie die Rolle. Ohne Konto bleibt alles neutral.
// Stream des gewählten Kanals: 'live' | 'off' | 'unknown'. 'unknown' ist nicht „nicht live“.
let stream = 'live';
const STREAMS = { live: 'Stream läuft', off: 'Stream nicht live', unknown: 'Live-Status unbekannt' };
// Seit wann ein Kanal live ist; der eigene kommt aus dem Status, die anderen aus der Kanalliste (neu, braucht den Server).
const HOME = 'k1'; // Kanal des Beispielkontos
const liveAt = (c) => (c.id === HOME ? SW.state.liveSince : c.live);
const streamOf = (id) => (id === SW.state.channel ? stream : stash.get(id)?.stream || 'live');
SW.liveState = () => (channel().status !== 'active' ? 'unknown' : stream === 'live' && !liveAt(channel()) ? 'off' : stream);
Object.defineProperty(SW, 'stream', { get: () => stream, set: (v) => {
  if (!STREAMS[v]) return;
  stream = v;
  emit('change', 'stream');
  if (started) paintTop();
} });
const duration = () => {
  const since = liveAt(channel());
  const min = Math.max(0, Math.floor((Date.now() - since) / 60000));
  return `seit ${SW.time(since)}, ${min >= 60 ? `${Math.floor(min / 60)} Std. ` : ''}${min % 60} Min.`;
};
function onAir() {
  const st = SW.liveState();
  const sub = st === 'live' ? duration() : st === 'off' ? '' : channel().status === 'invited' ? 'Kanal nicht autorisiert' : 'Twitch antwortet nicht';
  return h('div', { class: `sw-onair ${st}` }, SW.icon(st === 'unknown' ? 'unknown' : 'live', 22),
    h('span', null, h('strong', null, st === 'off' ? 'Nicht live' : STREAMS[st]), h('span', { class: 'sw-onair-sub' }, sub)));
}
let said;
function announce() {
  const st = SW.liveState(), box = document.getElementById('sw-onair-say');
  if (said !== undefined && said !== st && box) box.textContent = `${SW.isForeign() ? 'Fremder Kanal. ' : ''}${STREAMS[st]}`;
  said = st;
}

/* ---------- Nachfrage während des Streams (nichts wird gesperrt) ---------- */
let inRun = false;
// SW.whenLive(what, run): „nicht live“ → run() sofort; live oder unbekannt → ein Dialog, „Trotzdem …“ ruft run().
// what: 'save' | 'test' | 'delete' | 'restore' | { kind, text?, title?, button?, always? }
//   text ergänzt z. B. die Löschfrage (der Stream-Satz folgt darunter); always: auch ohne Stream nachfragen (ersetzt confirm).
// Innerhalb von run() wird nicht noch einmal gefragt. Rückgabe: run() bei sofortigem Lauf, sonst undefined.
const ASK = {
  save: ['Die Änderung gilt', 'speichern', 'Speichern', 'gilt die Änderung'],
  test: ['Der Test erscheint', 'testen', 'Testen', 'erscheint der Test'],
  delete: ['Das Löschen wirkt', 'löschen', 'Löschen', 'wirkt das Löschen'],
  restore: ['Das Zurückholen wirkt', 'zurückholen', 'Zurückholen', 'wirkt das Zurückholen'],
};
SW.whenLive = (what, run) => {
  const w = typeof what === 'string' ? { kind: what } : what;
  const st = SW.liveState();
  if (inRun || (st === 'off' && !w.always)) return run();
  if (document.querySelector('.sw-ask')) return undefined; // die Frage steht schon
  const [subject, verb, plain, unknown] = ASK[w.kind] || ASK.save;
  const name = channel().name;
  const effect = st === 'live' ? `${subject} sofort im Stream von ${name}.`
    : st === 'unknown' ? `Ob ${name} gerade live ist, ist unbekannt. Läuft der Stream, ${unknown} dort sofort.` : '';
  SW.dialog({
    title: st === 'live' ? 'Stream läuft gerade' : st === 'unknown' ? 'Live-Status unbekannt' : w.title || `${plain}?`,
    body: h('div', { class: 'sw-ask' }, w.text && h('p', null, w.text), effect && h('p', null, effect)),
    actions: [
      { label: 'Abbrechen' },
      { label: w.button || (st === 'off' ? plain : `Trotzdem ${verb}`), primary: true, run: () => { inRun = true; try { run(); } finally { inRun = false; } } },
    ],
  });
  return undefined;
};
// Würde das Zurückholen dieser Einträge ändern, was gerade im Stream läuft? (Nur Medien im Papierkorb: nein.)
SW.affectsLive = (ids) => [].concat(ids).some((id) => SW.state.changes.find((e) => e.id === id)?.items.some((i) => i.kind !== 'media'));
SW.isForeign = (id = SW.state.channel) => !!SW.state.account.id && SW.state.account.id !== id;
SW.testLabel = (label = 'Test senden') => (SW.isForeign() ? `In ${channel().name} testen` : label);
const invalid = new Set();
SW.invalid = (area, on) => { on ? invalid.add(area) : invalid.delete(area); paintPill(); }; // ungültiger Entwurf sperrt „Speichern“
SW.ERRORS = ['Melde dich an, um fortzufahren.', 'Du darfst diese Änderung nicht vornehmen.', 'Für diese Aktion fehlt die Twitch-Autorisierung.', 'Die Einstellungen wurden zwischenzeitlich geändert.', 'Der Eintrag wurde zwischenzeitlich ersetzt.', 'Die maximale Anzahl an Alerts ist erreicht.', 'Ein Alert mit diesem Namen existiert bereits.', 'Der Eintrag wird noch verwendet.', 'Die maximale Anzahl an Listen ist erreicht.', 'Die maximale Anzahl an Listeneinträgen ist erreicht.', 'Eine Liste mit diesem Namen existiert bereits.', 'Das Medium wird gerade gelöscht.', 'Der Kanal ist gesperrt. Es wird nichts gesendet.', 'Der Test konnte nicht zusammengestellt werden.', 'Dieses Event kann nicht erneut abgespielt werden.', 'Die Alert-Szene ist nicht verfügbar.', 'Die maximale Anzahl an Regeln ist erreicht.', 'Die Topfi-Integration ist derzeit nicht verfügbar.', 'Die Anfrage konnte nicht abgeschlossen werden.', 'Die Anfrage konnte nicht abgeschlossen werden. Bitte erneut versuchen.', 'Die Änderung konnte nicht gespeichert werden.', 'Die aktuellen Daten konnten nicht geladen werden. Bitte erneut versuchen.', 'Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.', 'Die aktuellen Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.', 'Abmelden fehlgeschlagen. Bitte erneut versuchen.', 'Der Kanal konnte nicht angelegt werden.'];
const channel = () => SW.state.channels.find((c) => c.id === SW.state.channel) || SW.state.channels[0];
const initials = (name) => name.slice(0, 2);
// Profilbild liegt über dem Kürzel: ohne Adresse oder bei Ladefehler bleibt das Kürzel, ohne Größensprung.
const face = (c) => h('span', { class: 'sw-avatar', 'aria-hidden': 'true' }, initials(c.name), c.picture && h('img', { src: PICTURE(...c.picture), alt: '', onerror: (e) => e.target.remove() }));
const PICTURE = (a, b) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${a}"/><circle cx="20" cy="15" r="8" fill="${b}"/><circle cx="20" cy="40" r="15" fill="${b}"/></svg>`)}`;
// Jeder Kanal behält Entwürfe, Gespeichertes, Ereignisse und Änderungen für sich (dieselben Objekte, damit Rückwege greifen).
const OWN = [...SAVED.filter((k) => k !== 'channels' && k !== 'channel'), 'events', 'changes'];
const pristine = take();
const stash = new Map();
const pickOwn = (from) => Object.fromEntries(OWN.filter((k) => k in from).map((k) => [k, from[k]]));
const freshChannel = () => ({ stream: 'live', state: { ...structuredClone(pickOwn(pristine)), events: [], changes: [] }, snapshot: structuredClone(pickOwn(pristine)), dirty: [], before: null, demo: 'normal' });
// Daten eines Kanals, ohne hinzuwechseln (Export und Import der Super-Admins).
function channelData(id) {
  if (id === SW.state.channel) return { state: SW.state, snapshot, dirty: SW.state.dirty };
  if (!stash.has(id)) stash.set(id, freshChannel());
  const d = stash.get(id);
  return { state: d.state, snapshot: d.snapshot, get dirty() { return new Set(d.dirty); }, keep: (areas) => { d.dirty = areas; } };
}
function loadChannel(id) {
  if (id === SW.state.channel) return;
  stash.set(SW.state.channel, { state: pickOwn(SW.state), snapshot: pickOwn(snapshot), dirty: [...SW.state.dirty], before, demo, stream });
  document.querySelectorAll('.sw-toast').forEach((t) => t.remove());
  closeLayers();
  const next = stash.get(id) || freshChannel();
  Object.assign(SW.state, next.state);
  Object.assign(snapshot, next.snapshot);
  SW.state.dirty.clear();
  next.dirty.forEach((a) => SW.state.dirty.add(a));
  ({ before, demo, stream } = next);
  invalid.clear();
  SW.state.channel = snapshot.channel = id; // Wechseln ist Navigation, keine Änderung
  emit('channel', id); // Orte setzen Testwerte, erzwungenen Ausgang und Aktionsschalter zurück
}
function switchChannel(id, then) {
  const go = () => {
    loadChannel(id);
    const status = channel().status;
    special = status === 'suspended' ? 'suspended' : status === 'invited' ? 'invited' : 'none';
    paintTop();
    paintPill();
    emit('change', 'channel-switch');
    route();
    SW.toast(`Kanal ${channel().name}`, { icon: 'channel' });
    then?.();
  };
  if (!SW.state.dirty.size) return go();
  // Ein Dialog für alles: speichern (im alten Kanal, samt Live-Hinweis) oder verwerfen.
  const name = channel().name, st = SW.liveState();
  SW.dialog({
    title: 'Ungespeicherte Änderungen',
    body: h('div', { class: 'sw-ask' },
      h('p', null, `In ${name} gibt es ungespeicherte Änderungen. Sie bleiben in diesem Kanal: vor dem Wechsel speichern oder verwerfen.`),
      st !== 'off' && h('p', null, st === 'live' ? `Der Stream läuft: Speichern gilt sofort im Stream von ${name}.` : `Ob ${name} gerade live ist, ist unbekannt. Läuft der Stream, gilt Gespeichertes dort sofort.`)),
    actions: [
      { label: 'Abbrechen' },
      { label: 'Verwerfen', run: () => { SW.discard(); go(); } },
      { label: st === 'off' ? 'Speichern' : 'Trotzdem speichern', primary: true, run: () => {
        if (invalid.size) return SW.toast('Nicht gespeichert: Ein Entwurf ist noch ungültig.', { icon: 'warning', tone: 'error' });
        if (demo === 'conflict' || special === 'conflict') return SW.conflict([...SW.state.dirty][0]);
        commit();
        go();
      } },
    ],
  });
}
function finishLogout() {
  if (special === 'writeerror') SW.toast('Abmelden fehlgeschlagen. Bitte erneut versuchen.', { icon: 'warning', tone: 'error' });
  else SW.special = 'login';
}
function logout() { setTimeout(finishLogout, 900); }
function channelMenu(e) {
  let close;
  const item = (content, run, props) => h('button', { type: 'button', ...props, onclick: () => { close(); run(); } }, content);
  const rows = SW.state.channels.map((c) => item([
    face(c),
    h('span', { class: 'sw-ch-name' }, h('strong', null, c.name), h('span', { class: 'muted' }, [ROLE[c.role], c.status !== 'active' && STATUS[c.status]].filter(Boolean).join(', '))),
    c.id === SW.state.channel && SW.icon('check', 18),
  ], () => c.id !== SW.state.channel && switchChannel(c.id), { title: c.name, 'aria-current': c.id === SW.state.channel ? 'true' : null }));
  const none = h('p', { class: 'muted sw-none', hidden: true }, 'Kein Kanal gefunden.');
  const find = SW.state.channels.length > 8 && h('input', { type: 'search', autofocus: true, placeholder: `${SW.state.channels.length} Kanäle durchsuchen`, 'aria-label': 'Kanäle durchsuchen', autocomplete: 'off', oninput: (ev) => {
    const q = ev.target.value.toLowerCase();
    rows.forEach((row) => { row.hidden = !row.title.toLowerCase().includes(q); });
    none.hidden = rows.some((row) => !row.hidden);
  }, onkeydown: (ev) => { if (ev.key === 'Enter') rows.find((row) => !row.hidden)?.click(); } });
  const list = h('div', { class: 'sw-menu sw-channels' }, find,
    h('div', { class: 'sw-ch-list' }, rows, none),
    h('hr'),
    item('Änderungen und Papierkorb', () => SW.go('changes'), { class: 'sw-menu-history' }),
    item('Alle Kanäle', () => SW.go('channels')),
    SW.state.superAdmin && item('Kanal hinzufügen', () => SW.go('channels', { add: 1 })),
    h('button', { type: 'button', onclick: (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      b.lastChild.textContent = 'Wird abgemeldet …';
      setTimeout(() => { close(); finishLogout(); }, 900);
    } }, h('span', null, 'Abmelden')));
  close = SW.popover(e.currentTarget, list, { label: 'Kanal wählen' });
}
const OVERLAY = { connected: ['obs', 'Overlay verbunden'], disconnected: ['warning', 'Overlay getrennt'], stale: ['warning', 'Overlay veraltet'], checking: ['clock', 'Verbindung wird geprüft'], unavailable: ['help', 'Overlay-Status nicht verfügbar'] };
// Störungen stehen im Kopf in jeder Breite in Worten.
const OVERLAY_PROBLEM = { disconnected: 'getrennt', stale: 'veraltet', unavailable: 'unbekannt' };
SW.overlayState = () => ({ offline: 'disconnected', stale: 'stale', checking: 'checking', unavailable: 'unavailable', invited: 'disconnected' }[special] || (SW.state.setup.overlay ? 'connected' : 'disconnected'));
const overlayText = (st) => (st === 'connected' && SW.state.overlayConnections ? `${OVERLAY[st][1]} · ${SW.state.overlayConnections}` : OVERLAY[st][1]);
function overlayPop(e) {
  const st = SW.overlayState();
  const invited = channel().status === 'invited', broken = st === 'unavailable';
  let close;
  const link = h('a', { class: 'btn', href: '#channel?tab=verbindung', onclick: () => close() }, 'Verbindung und Status');
  close = SW.popover(e.currentTarget, h('div', { class: 'sw-overlay-pop' },
    h('h3', null, overlayText(st)),
    invited ? h('p', null, 'Die Overlay-URL gibt es erst nach der Twitch-Autorisierung.')
      : broken ? h('p', { role: 'alert' }, 'Die Overlay-URL konnte nicht geladen werden.')
        : [h('input', { class: 'mono', readonly: true, value: SW.linkUrl('overlay'), 'aria-label': 'Overlay-URL für OBS', onfocus: (ev) => ev.target.select() }),
          h('p', { class: 'muted' }, 'In OBS als Browserquelle einfügen, ', special === 'nosize' || !SW.state.scene.w ? 'Breite × Höhe: Die Größe steht in der Szene.' : ['Breite × Höhe: ', h('span', { class: 'mono' }, `${SW.state.scene.w} × ${SW.state.scene.h}`), ' px.'], ' Die URL ist geheim, zeig sie nicht im Stream.')],
    st === 'stale' && h('p', { class: 'sw-warn' }, 'Die Overlay-Seite in OBS ist älter als der Zuschnitt. Lade die Browserquelle in OBS neu, bis dahin laufen zugeschnittene Videos in voller Länge.'),
    h('div', { class: 'sw-row' },
      broken ? h('button', { type: 'button', class: 'btn btn-primary', autofocus: true, onclick: () => { close(); SW.special = 'none'; } }, 'Erneut versuchen')
        : h('button', { type: 'button', class: 'btn btn-primary', autofocus: !invited, disabled: invited, onclick: copyOverlay }, 'Overlay-URL kopieren'),
      link)), { closeOnBlur: true, label: 'Overlay' });
}
function errorPicker() {
  const close = SW.dialog({ title: 'Fehlertexte', body: h('div', { class: 'sw-errors' }, SW.ERRORS.map((text) => h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { document.querySelector('dialog[open]')?.close(); SW.toast(text, { icon: 'warning', tone: 'error' }); } }, text))), actions: [{ label: 'Schließen' }] });
  return close;
}
// Testkonten wie src/directory.ts: Super-Admin ist überall „admin“; Manager und Besitzer sehen keine gesperrten Kanäle.
const ACCOUNTS = { super: 'Super-Admin', owner: 'Besitzer', manager: 'Manager' };
let testAccount = 'super';
Object.defineProperty(SW, 'testAccount', { get: () => testAccount, set: (v) => {
  if (!ACCOUNTS[v]) return;
  testAccount = v;
  const S = SW.state;
  S.account = v === 'manager' ? { id: 'u-jule', name: 'Jule' } : { id: HOME, name: 'Beispielkanal' };
  S.superAdmin = v === 'super';
  S.channels.forEach((c) => { c.role = v === 'super' ? 'admin' : v === 'owner' && c.id === HOME ? 'owner' : 'manager'; });
  snapshot.channels = structuredClone(S.channels);
  emit('change', 'account');
  if (started) { paintTop(); route(); }
} });
const visibleChannels = () => SW.state.channels.filter((c) => SW.state.superAdmin || c.status !== 'suspended');
function demoMenu(e) {
  const head = (label) => ({ label, disabled: true });
  SW.menu(e.currentTarget, [
    head('Stream'), ...Object.entries(STREAMS).map(([k, label]) => ({ icon: k === stream ? 'check' : 'none', label, run: () => { SW.stream = k; } })),
    head('Testkonto'), ...Object.entries(ACCOUNTS).map(([k, label]) => ({ icon: k === testAccount ? 'check' : 'none', label, run: () => { SW.testAccount = k; } })),
    head('Daten'), ...Object.entries(DEMOS).map(([k, label]) => ({ icon: k === demo ? 'check' : 'none', label, run: () => { SW.demo = k; } })),
    { icon: 'none', label: 'Fehlertext zeigen …', run: errorPicker },
    ...(SW.draftStates ? [{ icon: 'none', label: 'Zustände dieser Ansicht …', run: SW.draftStates }] : []), // vom Ort angemeldet
    head('Sonderzustand'), ...Object.entries(SPECIALS).map(([k, label]) => ({ icon: k === special ? 'check' : 'none', label, run: () => { SW.special = k; } })),
  ]);
}
function paintTop() {
  const top = $('.sw-top');
  if (!top) return;
  const c = channel(), foreign = SW.isForeign(), st = SW.overlayState();
  const own = SW.state.channels.find((x) => x.id === SW.state.account.id);
  const pill = $('#sw-save'); // liegt in der Kopfzeile
  const focused = top.contains(document.activeElement) ? document.activeElement.dataset.top : null;
  const picker = current() === 'channels';
  document.body.classList.toggle('sw-picker', picker);
  if (picker) { // noch kein Kanal gewählt: nur Marke, Abmelden und der Entwurfsschalter
    document.body.classList.remove('sw-foreign-mode', 'sw-has-notice');
    top.replaceChildren(
      h('span', { class: 'sw-brandline' }, SW.icon('rules', 24), 'Alertwerk'),
      pill || '',
      h('button', { type: 'button', class: 'btn btn-quiet sw-logout', onclick: logout }, 'Abmelden'),
      h('button', { type: 'button', class: `sw-draft${demo === 'normal' && special === 'none' ? '' : ' on'}`, dataset: { top: 'demo' }, 'aria-haspopup': 'true', 'aria-label': `Entwurf: ${DEMOS[demo]}, ${SPECIALS[special]}`, onclick: demoMenu }, demo === 'normal' ? 'Entwurf' : DEMOS[demo]),
    );
    if (typeof document.title === 'string') document.title = 'Kanalauswahl · Alertwerk';
    return;
  }
  document.body.classList.toggle('sw-foreign-mode', foreign);
  document.body.classList.toggle('sw-has-notice', c.status === 'invited');
  const btn = (key, cls, label, onclick, ...children) => h('button', { type: 'button', class: cls, dataset: { top: key }, 'aria-label': label, 'aria-haspopup': key === 'find' ? 'dialog' : key === 'changes' || key === 'back' ? null : 'true', 'aria-current': key === 'changes' && current() === 'changes' ? 'page' : null, title: key === 'changes' ? 'Änderungen' : null, onclick }, ...children);
  const who = foreign ? `Fremder Kanal · du bist ${ROLE[c.role]}` : SW.state.account.id ? 'Dein Kanal' : '';
  top.replaceChildren(
    h('div', { class: 'sw-id' },
      btn('channel', 'sw-channel', `${who}: ${c.name}. Kanal wechseln`, channelMenu,
        face(c),
        h('span', { class: 'sw-who' }, who && h('span', { class: 'sw-own' }, foreign ? [h('b', null, 'Fremder Kanal'), ` · du bist ${ROLE[c.role]}`] : who), h('span', { class: 'sw-channel-name', title: c.name }, c.name)),
        ),
      onAir(),
      foreign && own && own.status !== 'suspended' && btn('back', 'sw-back', 'Zurück zu deinem Kanal', () => switchChannel(own.id), h('span', { class: 'long' }, 'Zu deinem Kanal'), h('span', { class: 'short' }, 'Zurück'))),
    btn('find', 'sw-find', 'Schnellsuche öffnen', openSearch, SW.icon('search', 18), h('span', null, 'Suchen oder testen'), h('kbd', null, `${MOD}K`)),
    pill || '',
    btn('changes', 'icon-btn sw-history', 'Änderungen', () => SW.go('changes'), SW.icon('clock', 20)),
    btn('overlay', `sw-status ${st}${OVERLAY_PROBLEM[st] ? ' problem' : ''}`, overlayText(st), overlayPop, SW.icon(OVERLAY[st][0], 18),
      OVERLAY_PROBLEM[st] ? h('span', { class: 'sw-st-words' }, h('span', null, 'Overlay'), ' ', h('b', null, OVERLAY_PROBLEM[st])) : h('span', null, overlayText(st))),
    btn('demo', `sw-draft${demo === 'normal' && special === 'none' && stream === 'live' ? '' : ' on'}`, `Entwurf: ${DEMOS[demo]}, ${SPECIALS[special]}`, demoMenu, demo === 'normal' ? 'Entwurf' : DEMOS[demo]),
    c.status === 'invited' ? h('p', { class: 'sw-notice' }, SW.icon('warning', 16), h('span', null, 'Noch nicht autorisiert: Twitch-Funktionen (Ereignisse, Chat, Abos) starten erst, wenn der Besitzer den Kanal autorisiert.')) : '',
  );
  if (focused) $(`[data-top="${focused}"]`, top)?.focus();
  announce();
  setTitle();
}
function setTitle() {
  if (typeof document.title !== 'string') return;
  document.title = `${SW.isForeign() ? 'Fremd: ' : ''}${channel().name} · Alertwerk`;
}

// Verhalten von Browser oder Server, das der Entwurf nicht nachstellt.
SW.NOT_IN_DRAFT = {
  'H-41': 'Ob die Kanal-ID in der Adresse 1 bis 25 Ziffern hat, prüft die Route und zeigt sonst „Kanal nicht gefunden“.',
  'K-16': 'Anlagegrenzen (gültiger Login, Status „eingeladen“, nur Super-Admin, Größe der Anfrage) setzt der Server durch.',
  'K-17': 'Wohin die Anmeldung weiterleitet (Einstellungen oder Kanalübersicht), entscheidet der Server.',
};
/* ---------- Kanalübersicht und Sperrbilder (Teil des Rahmens) ---------- */
const CREATE_ERRORS = { fehler: 'Der Kanal konnte nicht angelegt werden.', 'ungueltig!': 'Ungültiger Login.', unbekannt: 'Diesen Twitch-Kanal gibt es nicht.', offline: 'Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal.' };
/* ---------- Super-Admin je Kanal (POST /admin/channels/{id}/suspend, /admin/c/{id}/export und /import) ---------- */
const MAX_ACTIVE = 3; // src/directory.ts, MAX_ACTIVE_CHANNELS
// Was der Import ersetzt; Medien, Webhook-Adressen, Team, Topfi, Ereignisse und Änderungen bleiben.
const SETTINGS = ['scene', 'voice', 'limits', 'blockTerms', 'giftSender', 'hideAnonymous', 'followWave']; // Zeitzone steckt in limits
const REPLACED = ['rules', 'alerts', 'lists', 'counters', ...SETTINGS];
const liveOf = (c) => (c.id === SW.state.channel ? SW.liveState() : c.status !== 'active' ? 'off' : streamOf(c.id) === 'live' && !liveAt(c) ? 'off' : streamOf(c.id));
const draftNames = (id) => [...new Set([...channelData(id).dirty].map((a) => AREAS[a] || a))].join(', ');
function setStatus(c, status) {
  c.status = status;
  snapshot.channels = structuredClone(SW.state.channels);
  if (c.id === SW.state.channel) special = status === 'suspended' ? 'suspended' : status === 'invited' ? 'invited' : 'none';
  paintTop();
  route();
}
function suspendDialog(c) {
  const st = liveOf(c), drafts = draftNames(c.id);
  SW.dialog({
    title: `${c.name} sperren?`,
    body: h('div', { class: 'sw-ask' },
      h('p', null, 'Sofort gestoppt: Alerts (Ereignisse werden nicht verarbeitet), das Overlay (wird getrennt), die Twitch-Abos für den Chat und der Zugang zu den Einstellungen für Besitzer und Manager. Die Konfiguration bleibt gespeichert.'),
      st !== 'off' && h('p', { class: 'sw-dlg-live' }, st === 'live' ? `Der Stream von ${c.name} läuft gerade: Dort erscheint sofort nichts mehr.` : `Ob ${c.name} gerade live ist, ist unbekannt. Läuft der Stream, erscheint dort sofort nichts mehr.`),
      drafts && h('p', null, `Ungespeicherte Änderungen (${drafts}) bleiben erhalten. Speichern lassen sie sich erst nach dem Freigeben.`)),
    actions: [{ label: 'Abbrechen' }, { label: 'Kanal sperren', danger: true, run: () => {
      c.was = c.status;
      setStatus(c, 'suspended');
      SW.toast(`${c.name} ist gesperrt`, { icon: 'lock' });
    } }],
  });
}
function releaseDialog(c) {
  const out = h('p', { class: 'sw-dlg-error', role: 'alert' }); // Platz ist reserviert
  SW.dialog({
    title: `Sperre für ${c.name} aufheben?`,
    body: h('div', { class: 'sw-ask' }, h('p', null, 'Alerts, Overlay und Zugang gehen wieder an, die Twitch-Abos werden neu eingerichtet.'), out),
    actions: [{ label: 'Abbrechen' }, { label: 'Freigeben', primary: true, run: () => {
      const next = c.was || 'active';
      if (next === 'active' && SW.state.channels.filter((x) => x.status === 'active').length >= MAX_ACTIVE) {
        out.textContent = `Nicht freigegeben: Höchstens ${MAX_ACTIVE} Kanäle können gleichzeitig aktiv sein. Sperre zuerst einen aktiven Kanal.`;
        return false;
      }
      setStatus(c, next);
      SW.toast(`${c.name} ist wieder freigegeben`, { icon: 'check' });
    } }],
  });
}
const targetsOf = (state) => (state.webhooks ? state.webhooks.map((w) => w.name || w) : ['Ankündigungen', 'Hype-Kanal']);
// Gespeicherter Stand als Datei: keine Zugangsdaten, keine Webhook-Adressen, keine Mediendateien.
// drafts: der Stand mit den ungespeicherten Änderungen. Die Topfi-Platzierung bleibt beim Kanal.
SW.exportConfig = (id, { drafts = false } = {}) => {
  const { snapshot, state } = channelData(id);
  const d = drafts ? Object.fromEntries(SAVED.map((k) => [k, saved(k, state[k])])) : snapshot;
  const { topfi, ...scene } = d.scene;
  return structuredClone({
    format: 'alertwerk-channel-export', version: 1,
    rules: d.rules, alerts: d.alerts, lists: d.lists, counters: d.counters,
    webhook_targets: targetsOf(state).map((name, i) => ({ id: i + 1, name })),
    media: d.media.filter((m) => !m.trashedAt).map(({ id: mid, name, kind, size }) => ({ id: mid, name, kind, size })),
    settings: Object.fromEntries(SETTINGS.map((k) => [k, k === 'scene' ? scene : d[k]])),
  });
};
function downloadExport(c, drafts = false) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(SW.exportConfig(c.id, { drafts }), null, 2)], { type: 'application/json' }));
  const a = h('a', { href: url, download: 'alertwerk-export.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  SW.toast(`Export von ${c.name}${drafts ? ' mit Änderungen' : ''} heruntergeladen`, { icon: 'check' });
}
function exportDialog(c) {
  SW.dialog({
    title: `${c.name} exportieren`,
    body: h('div', { class: 'sw-ask' },
      h('p', null, 'Enthalten: Weichen, Alerts, Listen mit Mitgliedern, Zähler, Szene, Stimme, Grenzen, Sperrbegriffe und die Namen von Medien und Discord-Zielen.'),
      h('p', null, 'Nicht enthalten: Zugangsdaten, Webhook-Adressen, Overlay-Schlüssel, Mediendateien, Team, Ereignisse und Änderungen. Gespeichert wird nur der gespeicherte Stand, keine Entwürfe.')),
    actions: [{ label: 'Abbrechen' }, { label: 'Herunterladen', primary: true, run: () => downloadExport(c) }],
  });
}
// Liest die Datei; gibt { data } oder { error } zurück. Geändert wird hier nichts.
SW.readExport = (text) => {
  if (text === null) return { error: 'Die Datei ist größer als 8 MB.' };
  let data;
  try { data = JSON.parse(text); } catch { return { error: 'Die Datei ist kein gültiges JSON.' }; }
  const plainObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!plainObject(data) || data.format !== 'alertwerk-channel-export') return { error: 'Die Datei ist kein Alertwerk-Export.' };
  if (data.version !== 1) return { error: 'Diese Export-Version wird nicht unterstützt.' };
  const lists = ['rules', 'alerts', 'lists', 'counters', 'webhook_targets', 'media'];
  const unknown = Object.keys(data).find((k) => !['format', 'version', 'settings', ...lists].includes(k));
  if (unknown) return { error: `Unbekannter Abschnitt „${unknown.slice(0, 40)}“.` };
  const bad = lists.find((k) => !Array.isArray(data[k]) || !data[k].every(plainObject));
  if (bad || !plainObject(data.settings)) return { error: `Der Abschnitt „${bad || 'settings'}“ fehlt oder ist beschädigt.` };
  if (!data.rules.every((r) => r.id && SW.EV[r.ev] && Array.isArray(r.conds) && Array.isArray(r.outs))) return { error: 'Mindestens eine Weiche ist beschädigt.' };
  if (!data.alerts.every((a) => a.id && a.name && SW.EV[a.ev] && Array.isArray(a.layers))) return { error: 'Mindestens ein Alert ist beschädigt.' };
  if (!data.lists.every((l) => l.id && Array.isArray(l.members))) return { error: 'Mindestens eine Liste ist beschädigt.' };
  return { data };
};
// Medien passen über Name, Art und Größe, Discord-Ziele über den Namen (wie src/channel/admin.ts).
SW.matchExport = (id, data) => {
  const { state } = channelData(id), media = new Map();
  const missing = { media: [], targets: [] };
  for (const m of data.media) {
    const hit = state.media.find((x) => !x.trashedAt && x.name === m.name && x.kind === m.kind && x.size === m.size);
    if (hit) media.set(m.id, hit.id);
  }
  const used = new Set([data.settings.scene?.bgMedia, ...data.alerts.flatMap((x) => [x.sound, ...(x.media || []), ...x.layers.map((l) => l.mediaId)])]);
  missing.media = data.media.filter((m) => used.has(m.id) && !media.has(m.id)).map((m) => m.name);
  missing.targets = data.webhook_targets.map((t) => t.name).filter((n) => !targetsOf(state).includes(n));
  return { media, missing };
};
// Ersetzt die Konfiguration des Zielkanals samt den Entwürfen in den ersetzten Bereichen.
SW.importConfig = (id, data, { file = 'Datei' } = {}) => {
  const c = SW.state.channels.find((x) => x.id === id), d = channelData(id);
  const { media, missing } = SW.matchExport(id, data);
  // Wie der Server (channel_busy, 409): Wartendes zeigt auf IDs, die der Import ersetzt.
  if (d.state.events?.some((x) => ['queued', 'playing'].includes(x.state))) return { error: 'channel_busy' };
  const map = (mid) => media.get(mid);
  const next = structuredClone({ rules: data.rules, alerts: data.alerts, lists: data.lists, counters: data.counters, ...data.settings });
  for (const a of next.alerts) { // wie remapDocMedia: Ton wird leer, eine Ebene mit fehlendem Medium entfällt ganz
    if (a.sound) a.sound = map(a.sound) ?? null;
    const images = a.layers.filter((l) => l.type === 'image');
    const holder = images.find((l) => l.id === a.listLayer) || images.filter((l) => !l.off && !l.hidden).sort((x, y) => y.w * y.h - x.w * x.h)[0]; // trägt die Medienliste (alerts.js)
    const broken = (a.media || []).some((mid) => !map(mid));
    a.layers = a.layers.filter((l) => !(l.mediaId && !map(l.mediaId)) && !(broken && l.type === 'image' && (l === holder || l.mediaId === undefined)))
      .map((l) => (l.mediaId ? { ...l, mediaId: map(l.mediaId) } : l));
    if (a.media) a.media = broken ? [] : a.media.map(map);
  }
  if (next.scene) {
    next.scene.topfi = d.state.scene.topfi;
    if (next.scene.bgMedia && !(next.scene.bgMedia = map(next.scene.bgMedia))) next.scene.background = 'transparent';
  }
  const keep = (x) => !(x.kind === 'webhook' && missing.targets.includes(x.target));
  for (const r of next.rules) {
    if (r.extras) r.extras = r.extras.filter(keep);
    r.outs.forEach((o) => { if (o.extras) o.extras = o.extras.filter(keep); });
  }
  const fields = [['Weichen', 'rules'], ['Alerts', 'alerts'], ['Listen', 'lists'], ['Zähler', 'counters']]
    .map(([label, k]) => ({ label, before: String(d.state[k].length), after: String(next[k].length) }));
  for (const k of REPLACED) {
    if (next[k] === undefined) continue;
    d.state[k] = next[k];
    d.snapshot[k] = structuredClone(saved(k, next[k]));
  }
  // Entwürfe in ersetzten Bereichen sind erledigt.
  const left = [...d.dirty].filter((a) => !REPLACED.includes(a));
  if (d.keep) d.keep(left);
  else { SW.state.dirty.clear(); left.forEach((a) => SW.state.dirty.add(a)); }
  d.state.changes.unshift(entryOf({ role: c.role, action: 'import', items: [{ kind: 'config', name: 'Kanal-Konfiguration', fields: [{ label: 'Datei', before: '', after: file }, ...fields] }], reasons: ['Ein Import lässt sich nicht zurücknehmen. Dafür gibt es den Export von vorher.'] }));
  if (id === SW.state.channel) { paintPill(); emit('change', null); }
  if (started) route();
  SW.toast(`Konfiguration von ${c.name} ersetzt`, { icon: 'check' });
  return { ok: true };
};
function importDialog(c, file, text) {
  const { data, error } = SW.readExport(text);
  if (error) return SW.dialog({ title: 'Nicht importiert', body: h('div', { class: 'sw-ask' }, h('p', null, `${file}: ${error}`), h('p', null, 'Es wurde nichts geändert.')), actions: [{ label: 'Schließen' }] });
  const { missing } = SW.matchExport(c.id, data);
  const st = liveOf(c), drafts = [...new Set([...channelData(c.id).dirty].filter((a) => REPLACED.includes(a)).map((a) => AREAS[a] || a))].join(', '), gaps = missing.media.length + missing.targets.length;
  const out = h('p', { class: 'sw-dlg-error', role: 'alert' });
  const anyway = gaps ? h('input', { type: 'checkbox' }) : null;
  const missingList = (title, names) => names.length > 0 && [h('p', null, title), h('ul', { class: 'sw-dlg-list' }, names.map((n) => h('li', null, n)))];
  const body = h('div', { class: 'sw-ask' },
    h('p', null, h('strong', null, `Ersetzt die Konfiguration von ${c.name} durch ${file}.`), ' Das lässt sich nicht zurücknehmen.'),
    h('p', null, `Ersetzt: ${data.rules.length} Weichen, ${data.alerts.length} Alerts, ${data.lists.length} Listen, ${data.counters.length} Zähler, Szene, Stimme, Grenzen, Zeitzone, Follow-Welle, Sperrbegriffe.`),
    h('p', null, 'Bleibt: Topfi mit Platzierung, Medien, Discord-Ziele, Team.'),
    drafts && h('p', null, `Auch deine ungespeicherten Änderungen (${drafts}) werden ersetzt.`),
    st !== 'off' && h('p', { class: 'sw-dlg-live' }, st === 'live' ? `Der Stream läuft: Der Import gilt sofort im Stream von ${c.name}.` : `Ob ${c.name} gerade live ist, ist unbekannt. Läuft der Stream, gilt der Import dort sofort.`),
    gaps > 0 && h('div', { class: 'sw-dlg-missing' },
      missingList(`Fehlende Medien (${missing.media.length}): Ton wird leer, Ebenen damit entfallen ganz.`, missing.media),
      missingList(`Fehlende Discord-Ziele (${missing.targets.length}): Ihre Aktionen entfallen.`, missing.targets)),
    anyway && h('label', { class: 'sw-dlg-check' }, anyway, 'Trotzdem importieren, Fehlendes weglassen'),
    out);
  SW.dialog({
    title: 'Konfiguration importieren',
    body,
    actions: [
      { label: 'Abbrechen' },
      { label: drafts ? 'Mit Änderungen exportieren' : 'Stand exportieren', run: () => { downloadExport(c, !!drafts); return false; } },
      { label: 'Ersetzen', danger: true, run: () => {
        if (anyway && !anyway.checked) { out.textContent = 'Bestätige zuerst „Trotzdem importieren“.'; anyway.focus(); return false; }
        if (SW.importConfig(c.id, data, { file }).error) {
          out.textContent = 'Nicht importiert: Es warten oder laufen noch Alerts. Versuch es, wenn die Warteschlange leer ist.';
          return false;
        }
      } },
    ],
  });
  document.querySelector('.sw-dialog[open] footer button')?.focus(); // Abbrechen, nicht das Häkchen
}
function chooseImport(c) {
  const input = h('input', { type: 'file', accept: '.json,application/json', class: 'sw-file sr-only', tabindex: '-1', 'aria-hidden': 'true' });
  document.querySelector('.sw-file')?.remove();
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    importDialog(c, f.name, f.size > 8 * 1024 * 1024 ? null : await f.text());
  });
  document.body.append(input);
  input.click();
}
const adminMenu = (c, button) => SW.menu(button, [
  { label: c.name, disabled: true }, // am Handy verdeckt das Menü die Zeile
  c.status === 'suspended' && { icon: 'check', label: 'Sperre aufheben', run: () => releaseDialog(c) },
  { icon: 'download', label: 'Konfiguration exportieren', run: () => exportDialog(c) },
  { icon: 'upload', label: 'Konfiguration importieren', run: () => chooseImport(c) },
  c.status !== 'suspended' && { sep: true, icon: 'lock', label: 'Kanal sperren', danger: true, run: () => suspendDialog(c) },
].filter(Boolean));

function channelsPage(root) {
  const S = SW.state, list = special === 'nochannels' || demo === 'empty' ? [] : visibleChannels();
  const row = (c) => { // Bedingungen wie src/dashboard/channels/ChannelsPage.tsx
    const mine = c.id === S.account.id;
    const status = special === 'authorize' && mine ? 'invited' : c.status;
    const preparable = status === 'invited' && c.role !== 'owner';
    const authorize = status === 'invited' && mine;
    const open = status === 'active' || preparable;
    const note = preparable && !mine ? 'Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung.'
      : status === 'invited' && !mine ? 'Der Besitzer muss diesen Kanal bei Twitch autorisieren.'
        : status === 'suspended' ? 'Dieser Kanal ist gesperrt.' : '';
    const main = h(open ? 'button' : 'div', { class: 'sw-chmain', ...(open ? { type: 'button', onclick: () => (c.id === SW.state.channel ? SW.go('live') : switchChannel(c.id, () => SW.go('live'))) } : {}) },
      face(c),
      h('span', { class: 'sw-chname' }, h('strong', { title: c.name }, c.name), h('span', { class: 'muted', title: `@${c.name.toLowerCase()}` }, `@${c.name.toLowerCase()}`)),
      h('span', { class: 'sw-chrole muted' }, ROLE[c.role]),
      status === 'active' && liveAt(c) && streamOf(c.id) === 'live' ? h('span', { class: 'sw-chstate' },
        h('span', { class: 'sw-chlive' }, SW.icon('live', 16), h('strong', null, 'Stream läuft'), ` seit ${SW.time(liveAt(c))}`),
        h('span', { class: 'sr-only' }, 'Einstellungen öffnen')) :
      status === 'active' ? h('span', { class: 'sw-chgo' }, 'Einstellungen öffnen') : h('span', { class: 'sw-chstate' },
        h('span', { class: `sw-st-${status}` }, SW.icon(status === 'invited' ? 'warning' : 'lock', 16), STATUS[status]),
        note && h('span', { class: 'muted' }, note),
        open && h('span', { class: 'sr-only' }, 'Einstellungen öffnen')),
    );
    return h('li', { dataset: { name: c.name.toLowerCase() } }, main,
      S.superAdmin && h('button', { type: 'button', class: 'icon-btn sw-chact', 'aria-label': `Verwaltung: ${c.name}`, title: 'Verwaltung', 'aria-haspopup': 'true', onclick: (e) => adminMenu(c, e.currentTarget) }, SW.icon('more', 20)),
      authorize && h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { c.status = 'active'; SW.special = 'authorized'; } }, 'Autorisieren'));
  };
  const groups = h('div', { class: 'sw-chgroups' });
  const none = h('p', { class: 'muted sw-none', hidden: true }, 'Kein Kanal gefunden.');
  let query = '';
  const filter = () => {
    groups.querySelectorAll('section').forEach((sec) => {
      const lis = [...sec.querySelectorAll('li')];
      lis.forEach((li) => { li.hidden = !li.dataset.name.includes(query); });
      sec.hidden = lis.every((li) => li.hidden);
    });
    none.hidden = !query || [...groups.children].some((sec) => !sec.hidden);
  };
  const paint = () => {
    const own = list.filter((c) => c.id === S.account.id);
    const rest = list.filter((c) => c.id !== S.account.id).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    groups.replaceChildren(...[[own, 'Dein Kanal'], [rest, 'Weitere Kanäle']].filter(([cs]) => cs.length).map(([cs, title]) => h('section', null,
      h('h2', null, title, cs.length > 1 && h('span', { class: 'muted' }, ` ${cs.length}`)),
      h('ul', { class: `sw-chlist${cs.length > 12 ? ' many' : ''}${S.superAdmin ? ' admin' : ''}` }, cs.map(row)))));
    filter();
  };
  paint();
  let add = '';
  if (S.superAdmin) {
    const input = h('input', { type: 'text', autocomplete: 'off', id: 'sw-add-login' });
    const go = h('button', { type: 'submit', class: 'btn', disabled: true }, 'Kanal hinzufügen');
    const out = h('p', { class: 'sw-add-out', role: 'status' }); // Platz ist reserviert
    input.addEventListener('input', () => { go.disabled = !input.value.trim(); });
    add = h('form', { class: 'sw-add', onsubmit: (e) => {
      e.preventDefault();
      const name = input.value.trim();
      go.disabled = true;
      go.textContent = 'Wird angelegt …';
      setTimeout(() => {
        go.textContent = 'Kanal hinzufügen';
        go.disabled = false;
        const error = (special === 'forbidden' && 'Dafür fehlt die Berechtigung.') || CREATE_ERRORS[name.toLowerCase()] || (!/^\w{3,25}$/.test(name) && 'Ungültiger Login.') || (S.channels.some((c) => c.name.toLowerCase() === name.toLowerCase()) && 'Der Kanal ist schon angelegt.');
        if (error) return out.replaceChildren(SW.icon('warning', 16), error);
        const c = { id: `k${Date.now().toString(36)}`, name, role: 'admin', status: 'invited' };
        S.channels.push(c);
        snapshot.channels = structuredClone(S.channels);
        if (list !== S.channels) list.push(c);
        paint();
        const url = `https://alertwerk.example/settings/${c.id}`;
        const copy = h('button', { type: 'button', class: 'btn', onclick: () => { navigator.clipboard?.writeText(url).catch(() => {}); copy.textContent = 'Kopiert'; } }, 'Link kopieren');
        out.replaceChildren(h('span', { class: 'mono', title: url }, url), copy);
        input.value = '';
        go.disabled = true;
      }, 400);
    } }, h('label', { for: 'sw-add-login' }, 'Twitch-Login'), input, go, out);
    if (special === 'forbidden') out.replaceChildren(SW.icon('warning', 16), 'Dafür fehlt die Berechtigung.');
    if (SW.params().add) queueMicrotask(() => input.focus());
  }
  const find = list.length > 8 && h('input', { type: 'search', class: 'sw-chfind', autocomplete: 'off', placeholder: `${list.length} Kanäle durchsuchen`, 'aria-label': 'Kanäle durchsuchen',
    oninput: (e) => { query = e.target.value.toLowerCase(); filter(); },
    onkeydown: (e) => { if (e.key === 'Enter') groups.querySelector('li:not([hidden]) button.sw-chmain')?.click(); } });
  root.append(
    h('header', { class: 'place-head' }, h('h1', null, 'Deine Kanäle'), h('p', { class: 'muted' }, 'Wähle einen Kanal, um die Alertwerk-Einstellungen zu öffnen.')),
    add || find ? h('div', { class: 'sw-chtools' }, find || '', add) : '',
    list.length ? groups : h('div', { class: 'sw-empty' }, SW.icon('channel', 40), h('h2', null, 'Noch keine Kanäle'), h('p', null, 'Für dein Twitch-Konto sind noch keine Kanäle eingerichtet.')),
    none,
  );
}
function gate(root) {
  if (special === 'login') {
    root.append(h('div', { class: 'panel sw-gate' }, SW.icon('twitch', 40), h('h1', null, 'Anmelden'), h('p', null, 'Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => {
        const active = SW.state.channels.filter((c) => c.status === 'active'), invited = SW.state.channels.some((c) => c.status === 'invited');
        SW.special = 'none';
        SW.go(active.length === 1 && !invited ? 'live' : 'channels'); // wie nach der echten Anmeldung
      } }, 'Mit Twitch anmelden')));
  } else {
    root.append(h('div', { class: 'panel sw-gate' }, SW.icon('lock', 40), h('h1', null, special === 'suspended' ? 'Kanal gesperrt' : 'Kanal nicht gefunden'), h('p', null, special === 'suspended' ? 'Dieser Kanal ist gesperrt. Es wird nichts gesendet.' : 'Dieser Kanal ist für dein Konto nicht verfügbar.'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { SW.special = 'none'; SW.go('channels'); } }, 'Kanäle')));
  }
}

/* ---------- Rahmen ---------- */
function paintPill() {
  const pill = $('#sw-save');
  if (!pill) return;
  const dirty = [...SW.state.dirty], saving = special === 'saving';
  const instant = !saving && !dirty.length && savesAtOnce();
  const areas = [...new Set(dirty.map((a) => AREAS[a] || a))];
  const full = `Ungespeichert: ${areas.join(', ')}`;
  const text = saving ? 'Speichert …' : dirty.length ? full : instant ? 'Speichert sofort' : 'Gespeichert';
  pill.classList.toggle('instant', instant);
  pill.classList.toggle('clean', !dirty.length && !saving);
  pill.title = dirty.length || saving ? text : instant ? 'Hier speichert jede Änderung sofort' : 'Alle Änderungen gespeichert';
  document.body.classList.toggle('sw-dirty', !!dirty.length || saving);
  const label = $('.sw-save-text', pill), many = areas.length > 1 && !saving;
  // Zwei Zeilen: „Ungespeichert“ klein, darunter der Bereich. So passt der Name immer in den festen Platz.
  if (dirty.length && !saving) label.replaceChildren(h('span', null, 'Ungespeichert'), ' ', h('b', null, many ? `${areas[0]} +${areas.length - 1}` : areas[0]));
  else label.textContent = text;
  label.tabIndex = many ? 0 : -1;
  if (many) { pill.dataset.full = full; label.setAttribute('aria-label', full); } else { delete pill.dataset.full; label.removeAttribute('aria-label'); }
  const [discard, save] = pill.querySelectorAll('button');
  discard.disabled = saving || !dirty.length;
  save.disabled = saving || !dirty.length || invalid.size > 0;
  save.title = invalid.size ? 'Ungültiger Entwurf: erst korrigieren' : '';
}
/* ---------- Leisten-Menü: beim Überfahren direkt zu den Unterseiten (nur Maus und Tastatur, nur mit Leiste) ---------- */
let fly = null, flyTimer = 0, flyLast = [0, 0], flyMute = null;
const wide = () => matchMedia('(min-width: 761px)').matches;
function flyItems(place) {
  const S = SW.state, p = SW.params(), here = current() === place;
  const row = (icon, label, params, on, value, e, warn) => ({ icon, label, params, on: here && on, value, e, warn });
  const tab = (icon, label, id, active, value, warn) => row(icon, label, id ? { tab: id } : {}, (p.tab || active) === (id || active), value, null, warn);
  if (place === 'live') return [row('live', 'Pult', {}, p.view !== 'log'), row('list', 'Ereignisse', { view: 'log' }, p.view === 'log')];
  if (place === 'rules') {
    const line = p.line || p.ev;
    const families = channel().role === 'admin' ? [...SW.FAMILIES, { label: SW.EV.test.label, kinds: ['test'] }] : SW.FAMILIES; // wie rules.js
    return [row('rules', 'Linienplan', {}, !line),
      ...families.map((f) => row(SW.EV[f.kinds[0]].icon, f.label, { line: f.kinds[0] }, f.kinds.includes(line), S.rules.filter((r) => f.kinds.includes(r.ev) && !r.fixed).length, f.kinds[0]))];
  }
  if (place === 'alerts') {
    const edited = S.changes.flatMap((e) => e.items.filter((i) => i.kind === 'alert').map((i) => S.alerts.find((a) => a.name === i.name)));
    const recent = [...new Set([...edited, ...S.alerts].filter(Boolean))].slice(0, 3);
    return [row('image', 'Galerie', {}, !p.id && !p.tab, S.alerts.length), row('layers', 'Szene', { tab: 'scene' }, p.tab === 'scene'),
      recent.length && { head: 'Zuletzt geändert' }, ...recent.map((a) => row(SW.EV[a.ev].icon, a.name, { id: a.id }, p.id === a.id, '', a.ev))].filter(Boolean);
  }
  if (place === 'material') {
    return [tab('image', 'Medien', 'medien', 'medien', S.media.filter((m) => !m.trashedAt).length), tab('counter', 'Zähler', 'zaehler', 'medien', S.counters.length),
      tab('list', 'Listen', 'listen', 'medien', S.lists.length), tab('mic', 'Stimme', 'stimme', 'medien')];
  }
  if (place === 'channel') {
    const wrong = channel().status === 'invited' ? 'Nicht autorisiert' : S.subscriptions.sync?.ok === false ? 'Abo fehlt' : SW.overlayState() === 'disconnected' ? 'Overlay getrennt' : '';
    return [tab('plug', 'Verbindung', 'verbindung', 'verbindung', wrong, !!wrong), tab('topfi', 'Topfi', 'topfi', 'verbindung'), tab('users', 'Team', 'team', 'verbindung')];
  }
  return [tab('clock', 'Alle', '', ''), tab('trash', 'Papierkorb', 'papierkorb', '', S.changes.filter((e) => e.action === 'delete' && e.result !== 'none').length)];
}
function closeFly(focus) {
  clearTimeout(flyTimer);
  if (!fly) return;
  const { link, box } = fly;
  fly = null;
  box.remove();
  link.setAttribute('aria-expanded', 'false');
  if (focus) link.focus();
}
function openFly(link, focus) {
  clearTimeout(flyTimer);
  if (fly?.link !== link) {
    closeFly();
    const place = link.dataset.place, label = ALL.find(([k]) => k === place)[1];
    const box = h('div', { class: 'sw-fly', popover: 'manual', role: 'menu', 'aria-label': label },
      h('p', { class: 'sw-fly-title', role: 'presentation' }, label),
      flyItems(place).map((it) => (it.head ? h('p', { class: 'sw-fly-head', role: 'presentation' }, it.head)
        : h('button', { type: 'button', role: 'menuitem', tabindex: '-1', title: it.label, 'aria-current': it.on ? 'page' : null, onclick: () => { closeFly(box.contains(document.activeElement)); SW.go(place, it.params); } },
          h('span', { class: `sw-fly-ic${it.e ? ' ev' : ''}`, style: it.e ? `--ev: ${SW.EV[it.e].color}` : null }, SW.icon(it.icon, it.e ? 16 : 20)),
          h('span', { class: 'sw-fly-name' }, it.label),
          (it.value || it.value === 0) && h('span', { class: `sw-fly-value${it.warn ? ' warn' : ''}` }, it.warn && SW.icon('warning', 14), typeof it.value === 'number' ? SW.num(it.value) : it.value)))));
    box.addEventListener('pointerenter', () => clearTimeout(flyTimer));
    box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') leaveFly(); });
    box.addEventListener('keydown', (e) => {
      const rows = [...box.querySelectorAll('button')], i = rows.indexOf(document.activeElement);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); rows[(to + rows.length) % rows.length].focus(); }
      else if (e.key === 'Escape' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); closeFly(true); }
      else if (e.key === 'Tab') closeFly(true); // Tab geht in der Leiste weiter
    });
    document.body.append(box);
    box.showPopover();
    const a = link.getBoundingClientRect(), rail = link.closest('nav').getBoundingClientRect();
    box.style.left = `${rail.right + 4}px`;
    box.style.top = `${Math.max(8, Math.min(a.top - 8, innerHeight - box.offsetHeight - 8))}px`;
    link.setAttribute('aria-expanded', 'true');
    fly = { link, box };
  }
  if (focus) (fly.box.querySelector('[aria-current]') || fly.box.querySelector('button')).focus();
}
const leaveFly = () => { clearTimeout(flyTimer); flyTimer = setTimeout(() => closeFly(), 250); };
// „Sicheres Dreieck“: Zeigt die Maus von ihrer letzten Stelle aus auf das offene Menü, wird nicht sofort gewechselt.
function aiming(x, y) {
  const r = fly.box.getBoundingClientRect(), [px, py] = flyLast;
  const side = (ax, ay, bx, by) => (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d = [side(px, py, r.left, r.top - 8), side(r.left, r.top - 8, r.left, r.bottom + 8), side(r.left, r.bottom + 8, px, py)];
  return x > px && !(d.some((v) => v < 0) && d.some((v) => v > 0));
}
function railPointer(e) {
  if (e.pointerType !== 'mouse' || !wide()) return;
  const link = e.target.closest('a'), x = e.clientX, y = e.clientY;
  if (link !== flyMute) flyMute = null;
  if (!link || link === flyMute) { clearTimeout(flyTimer); }
  else if (fly?.link === link) clearTimeout(flyTimer);
  else {
    clearTimeout(flyTimer);
    if (!fly) flyTimer = setTimeout(() => openFly(link), 120);
    else if (aiming(x, y)) flyTimer = setTimeout(() => openFly(link), 300);
    else openFly(link);
  }
  flyLast = [x, y];
}
function railKeys(e) {
  const links = [...e.currentTarget.querySelectorAll('a')].filter((a) => a.offsetParent), i = links.indexOf(document.activeElement);
  if (i < 0) return;
  if (e.key === 'ArrowRight' && wide()) { e.preventDefault(); openFly(links[i], true); return; }
  if (e.key === 'Escape') { closeFly(); return; }
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ...(!wide() && { ArrowLeft: -1 }) }[e.key];
  if (!step) return;
  e.preventDefault();
  closeFly();
  const next = links[(i + step + links.length) % links.length]; // H-02: wie die bisherigen Reiter, wechselt auch den Ort
  SW.go(next.dataset.place);
  next.focus();
}
function shell() {
  document.body.append(
    h('a', { class: 'sw-skip btn btn-primary', href: '#sw-view', onclick: (e) => { e.preventDefault(); $('#sw-view').focus(); } }, 'Zum Inhalt'),
    h('nav', { class: 'sw-rail', 'aria-label': 'Alertwerk, Einstellungsbereiche', onkeydown: railKeys, onpointermove: railPointer,
      onpointerleave: (e) => { if (e.pointerType === 'mouse') { flyMute = null; leaveFly(); } },
      // Klick geht wie bisher zum Ort; das Menü bleibt zu, bis die Maus den Eintrag verlässt.
      onclick: (e) => { flyMute = e.target.closest('a'); closeFly(); } },
      h('span', { class: 'sw-logo' }, SW.icon('rules', 26), h('span', { class: 'sw-brand' }, 'Alertwerk')),
      PLACES.map(([k, label]) => h('a', { href: `#${k}`, dataset: { place: k }, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, SW.icon(k, 26), h('span', null, label))),
      h('a', { class: 'sw-rail-history', href: '#changes', dataset: { place: 'changes' }, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, SW.icon('clock', 26), h('span', null, 'Änderungen'))),
    h('header', { class: 'sw-top' }),
    h('p', { id: 'sw-onair-say', class: 'sr-only', role: 'status' }),
    h('main', { id: 'sw-view', tabindex: '-1' }),
    h('div', { id: 'sw-save', class: 'sw-save clean', role: 'region', 'aria-label': 'Speicherstand' },
      h('span', { class: 'sw-save-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'sw-save-text', role: 'status' }),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: SW.discard }, 'Verwerfen'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: SW.save }, 'Speichern', h('kbd', null, `${MOD}S`))),
  );
}
SW.start = () => {
  if (started) return;
  const q = new URLSearchParams(location.search); // ?demo=full|max&state=foreign vor dem Hash
  SW.demo = q.get('demo') || demo;
  SW.special = q.get('state') || special;
  stream = STREAMS[q.get('stream')] ? q.get('stream') : stream;
  started = true;
  shell();
  paintTop();
  SW.on('change', paintTop);
  setInterval(() => { const el = document.querySelector('.sw-onair.live .sw-onair-sub'); if (el) el.textContent = duration(); }, 15000);
  paintPill();
  document.addEventListener('click', () => queueMicrotask(paintPill)); // Reiterwechsel ändert die Adresse ohne hashchange
  if (['channels', 'nochannels', 'authorize', 'forbidden'].includes(special)) location.hash = 'channels';
  addEventListener('hashchange', onHash);
  addEventListener('scroll', (e) => { if (fly && !(e.target instanceof Node && fly.box.contains(e.target))) closeFly(); }, true);
  addEventListener('resize', () => closeFly());
  addEventListener('hashchange', () => closeFly());
  addEventListener('pointerdown', (e) => { if (fly && !fly.box.contains(e.target) && !e.target.closest('.sw-rail')) closeFly(); }, true);
  addEventListener('beforeunload', (e) => { if (SW.state.dirty.size) { e.preventDefault(); e.returnValue = ''; } });
  addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const k = e.key.toLowerCase();
    if (k !== 'k' && k !== 's') return;
    e.preventDefault(); // auch gesperrt nicht den Browser-Dialog öffnen
    if (['login', 'notfound', 'suspended'].includes(special)) return;
    if (k === 'k' && $('.sw-search')) return $('.sw-search').close();
    // Ein offener Dialog mit Eingaben hat Vorrang: nicht dahinter speichern, die Suche würde ihn schließen.
    if ($('dialog[open] :is(input:not([readonly]), textarea, select), .sw-pop :is(input:not([readonly]), textarea, select)')) return;
    if (k === 's') SW.save();
    else openSearch();
  });
  route();
  effects(special);
};
})();
