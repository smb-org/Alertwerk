/* Ort „Alerts“: Galerie, Editor und Szene. Wegwerf-Prototyp, Vertrag: ui-konzept-stellwerk.md */
(() => {
  'use strict';
  const h = SW.h;
  const icon = SW.icon;

  const TYPES = {
    text: { label: 'Text', icon: 'text' },
    image: { label: 'Bild/Video', icon: 'image' },
    avatar: { label: 'Avatar', icon: 'avatar' },
    shape: { label: 'Form', icon: 'shape' },
    wave: { label: 'Sprechanzeige', icon: 'wave' },
  };
  const KINDS = [['none', 'Keine'], ['fade', 'Einblenden'], ['slide', 'Hochgleiten'], ['zoom', 'Zoomen'], ['pop', 'Aufploppen']];
  const COLORS = ['#f1f5ee', '#10201f', '#ffc93c', '#ff7a5c', '#4fd6c4', '#b69cff', '#ff8fc7', '#8fb8ff', '#93d977', '#ffa14a', '#223a38', '#c9d3d0'];


  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const r1 = (v) => Math.round(v * 10) / 10;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const findAlert = (id) => SW.state.alerts.find((a) => String(a.id) === String(id));
  const ruleName = (r) => (r.fixed ? `${SW.EV[r.ev].label}: ${r.name}` : r.name);
  const usesAlert = (o, id) => (o.kind === 'alert' && String(o.alert) === String(id)) || (o.kind === 'topfi' && o.fallback != null && String(o.fallback) === String(id));
  const rulesUsing = (id) => SW.state.rules.filter((r) => r.outs.some((o) => usesAlert(o, id)));
  const demoState = () => SW.demo || 'normal';
  const NEUTRAL_TEXT = 'Neutral erscheint, wenn die Person blockiert ist oder anonym Bits schickt: ohne Name, Avatar, Nachricht, KI-Text und Stimme.';
  const statesOf = (l) => l.states || ['normal', 'neutral'];
  const shownIn = (l, state) => statesOf(l).includes(state);
  const effectsFor = (type) => (SW.EFFECTS && SW.EFFECTS[type]) || null;
  const newId = (list, prefix) => {
    const nums = list.map((x) => Number(x.id));
    return list.length && nums.every(Number.isFinite) ? Math.max(...nums) + 1 : prefix + Math.random().toString(36).slice(2, 7);
  };

  const valuesFor = (ev, extreme) => {
    if (extreme) return { preview: true, ev, name: 'Maximiliane_von_Donnerschlag_XL', amount: 99999, viewers: 99999, message: 'Eine sehr lange Nachricht, die kaum in eine einzige Zeile passt und weiterläuft und immer weiterläuft.' };
    const s = SW.EV[ev].sample;
    return { preview: true, ev, name: s.user, amount: s.amount, viewers: s.amount, message: s.text || 'Viele Grüße aus dem Chat!' };
  };

  /* Zeichnen übernimmt SW.stage, damit Editor und Overlay gleich aussehen.
     ponytail: Vorlagen sind noch keine Alerts, sie werden nur zum Zeichnen kurz eingehängt. */
  function stageOf(alert, values, opts = {}) {
    const known = SW.state.alerts.includes(alert);
    if (!known) SW.state.alerts.push(alert);
    const state = opts.state || 'normal';
    const off = opts.editor ? alert.layers.filter((l) => l.off) : []; // Auge ist Editor-Zustand, das Overlay zeigt die Ebene
    off.forEach((l) => { l.hidden = true; });
    const el = SW.stage(alert.id, { values, ...opts, state });
    off.forEach((l) => { delete l.hidden; });
    if (!known) SW.state.alerts.pop();
    return el;
  }

  const MANY = 8; // ab so vielen Einträgen: Suche und kompakte Darstellung
  // Stimmen aus dem Kern; '' ist der Standard (erste Stimme)
  const voices = (stored) => {
    const list = SW.VOICES.map(([v, t], i) => (i ? [v, t] : ['', `${t} (Standard)`]));
    if (stored === SW.VOICES[0][0]) list[0] = [stored, list[0][1]];
    else if (stored && !list.some(([v]) => v === stored)) list.push([stored, `${stored} (gespeichert)`]);
    return list;
  };
  /* A-03: die 16 Arten der Vorschau, ohne Streamstart und -ende */
  const PREVIEW = ['raid', 'follow', 'sub', 'gift', 'resub', 'cheer', 'bits', 'points', 'shoutout', 'shoutoutin', 'hype', 'hyperun', 'hypeend', 'chat', 'test', 'wave'];
  const has = (text, q) => String(text).toLowerCase().includes(q.trim().toLowerCase());
  // Länge, die wirklich läuft: ein Zuschnitt zählt
  const secsOf = (m) => (m.trim ? m.trim.to - m.trim.from : m.seconds);
  const range = (list) => { const n = list.map(secsOf).filter(Boolean); return n.length ? `${SW.num(Math.min(...n))} bis ${SW.num(Math.max(...n))} s` : ''; };
  /* ponytail: Ohne w/h in den Daten wird ein festes Seitenverhältnis aus der ID erfunden. */
  const ratioOf = (m) => m.ratio || (m.w && m.h ? m.w / m.h : [16 / 9, 16 / 9, 16 / 9, 1, 9 / 16, 16 / 9, 4 / 3][[...String(m.id)].reduce((a, c) => a + c.charCodeAt(0), 0) % 7]);
  const mediumOf = (id) => SW.state.media.find((m) => m.id === id);
  const gone = (m) => !m || !!m.missing || !!m.trashedAt;
  const boxRatio = (l) => (l ? (l.w * 16) / (l.h * 9) : 16 / 9);
  // schlecht: mehr als die Hälfte wird abgeschnitten (oder bleibt leer)
  const fitsBadly = (m, l) => Math.abs(Math.log(ratioOf(m) / boxRatio(l))) > Math.log(2);
  const shape = (r) => (r > 1.15 ? 'Querformat' : r < 0.87 ? 'Hochformat' : 'Quadrat');
  const moreRules = (used, n) => used.length > n && h('li', {}, h('button', { type: 'button', class: 'al-token al-rule', 'aria-label': `${used.length - n} weitere Regeln`, onclick: (e) => SW.menu(e.currentTarget, used.slice(n).map((r) => ({ icon: SW.EV[r.ev].icon, label: ruleName(r), run: () => SW.go('rules', { ev: r.ev, rule: r.id }) }))) }, `+${used.length - n}`));
  const ruleChips = (used, n = 4) => h('ul', { class: 'al-rules', 'aria-label': 'Verwendet in' }, used.slice(0, n).map((r) => h('li', { dataset: { ev: r.ev } }, h('button', { type: 'button', class: 'al-token al-rule', title: ruleName(r), onclick: () => SW.go('rules', { ev: r.ev, rule: r.id }) }, icon(SW.EV[r.ev].icon, 14), h('span', {}, ruleName(r))))), moreRules(used, n));

  /* Lange Listen: stückweise nachladen. */
  function chunked(host, items, make, size = 50) {
    let n = 0;
    const more = h('li', { class: 'al-sentinel', 'aria-hidden': 'true' });
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) next(); });
    function next() {
      more.remove();
      host.append(...items.slice(n, n + size).map(make));
      n += size;
      io.disconnect();
      if (n < items.length) { host.append(more); io.observe(more); }
    }
    host.replaceChildren();
    next();
  }

  // ohne eigenen Rahmen ist der Alert so groß wie die Szene
  const frameRatio = (a) => { const f = a.frame || SW.state.scene; return f && f.w > 0 && f.h > 0 ? f.w / f.h : 16 / 9; };
  const waveform = (seed, n = 48) => h('span', { class: 'al-wavef', 'aria-hidden': 'true' }, Array.from({ length: n }, (_, i) => h('i', { style: { height: `${18 + ((i * i * 13 + seed * 7 + i * 29) % 83)}%` } })));
  const sw = (label, on, set, key) => h('span', { class: 'al-sw' },
    h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(!!on), 'aria-label': label, dataset: { k: key }, onclick: () => set(!on) }), h('span', {}, label));
  const segs = (label, options, current, set, key) => h('div', { class: 'seg', role: 'group', 'aria-label': label },
    options.map(([value, text, ic]) => h('button', { type: 'button', 'aria-pressed': String(current === value), 'aria-label': ic ? text : undefined, dataset: { k: `${key}-${value}` }, onclick: () => set(value) }, ic ? icon(ic, 16) : text)));

  /* Bewegungskachel: macht die Bewegung bei Hover und Fokus vor. */
  function demo(el, kind) {
    if (still() || kind === 'none') return;
    const from = {
      fade: { opacity: 0 },
      'slide-up': { opacity: 0, transform: 'translateY(14px)' },
      'slide-left': { opacity: 0, transform: 'translateX(-20px)' },
      'slide-right': { opacity: 0, transform: 'translateX(20px)' },
      'slide-down': { opacity: 0, transform: 'translateY(-14px)' },
      zoom: { opacity: 0, transform: 'scale(.3)' },
      pop: { opacity: 0, transform: 'scale(.3)' },
    }[kind];
    const frames = [from, ...(kind === 'pop' ? [{ opacity: 1, transform: 'scale(1.3)', offset: 0.7 }] : []), { opacity: 1, transform: 'none' }];
    el.getAnimations().forEach((a) => a.cancel());
    el.animate(frames, { duration: 600, easing: 'ease-out' });
  }

  const swatches = (current, pick, { none = false, key = 'sw', label = 'Farbe' } = {}) =>
    h('div', { class: 'al-swatches', role: 'group', 'aria-label': label },
      none && h('button', { type: 'button', class: 'al-swatch al-swatch-none', 'aria-label': `${label}: keine`, 'aria-pressed': String(!current), dataset: { k: `${key}-none` }, onclick: () => pick(null) }, icon('none', 16)),
      COLORS.map((c) => h('button', { type: 'button', class: 'al-swatch', style: { '--c': c }, 'aria-label': `${label} ${c}`, 'aria-pressed': String((current || '').toLowerCase() === c), dataset: { k: `${key}-${c}` }, onclick: () => pick(c) })),
      h('input', { class: 'al-hex mono', value: current || '', placeholder: '#RRGGBB', maxlength: '9', spellcheck: 'false', 'aria-label': `${label} als #RRGGBB oder #RRGGBBAA`, dataset: { k: `${key}-hex` }, onchange: (e) => { const v = e.target.value.trim(); if (/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) pick(v.toLowerCase()); else e.target.value = current || ''; } }));

  const iconBtn = (name, label, run, props = {}) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick: run, ...props }, icon(name, 18));

  const evBadge = (key) => h('span', { class: 'al-ev', dataset: { ev: key } }, h('span', { class: 'badge-ev' }, icon(SW.EV[key].icon, 14)), SW.EV[key].label);

  const closeDialog = (node) => { const d = node.closest('dialog'); if (d) d.close(); };

  /* ---------- Testen, Duplizieren, Löschen ---------- */

  const testLabel = () => SW.testLabel('Testen');
  const savedIds = (id) => { const o = saved.find((a) => a.id === id); return [...(o.media || []), ...o.layers.map((l) => l.mediaId)]; };
  function test(alert, ev = alert.ev, shown) { // shown: das im Editor gezeigte Medium
    if (!everSaved(alert)) return SW.toast('Erst speichern, dann testen.', { icon: 'warning' });
    // wie heute (force_media_id): erzwungen wird nur ein Medium aus der gespeicherten Liste
    const mediaId = shown && !shown.missing && savedIds(alert.id).includes(shown.id) ? shown.id : undefined;
    SW.whenLive('test', () => { // erscheint im Overlay: während des Streams erst nachfragen
      SW.fire(ev, {}, { test: true, alertId: alert.id, mediaId }); // erzwingt diesen Alert, die Regeln bleiben unberührt
      SW.toast(mediaId ? `Test mit „${shown.name}“` : shown ? 'Test ohne das gezeigte Medium: erst speichern' : `„${alert.name}“ mit ${SW.EV[ev].label} getestet`, { icon: SW.EV[ev].icon, action: 'Live ansehen', onAction: () => SW.go('live') });
    });
  }

  // „X Kopie“, „X Kopie 2“, … höchstens 80 Zeichen: gekürzt wird der Stamm, nie die Nummer
  function copyName(name, taken) {
    const base = name.replace(/ Kopie( \d+)?$/, '');
    for (let n = 1; ; n += 1) {
      const tail = ` Kopie${n > 1 ? ` ${n}` : ''}`;
      const next = base.slice(0, 80 - tail.length).trimEnd() + tail;
      if (!taken.includes(next)) return next;
    }
  }

  const full = () => SW.toast('Höchstens 100 Alerts je Kanal. Lösche zuerst einen.', { icon: 'warning', tone: 'error' }); // ALERT_LIMIT

  function duplicate(alert) {
    if (SW.state.alerts.length >= 100) { full(); return null; }
    const copy = clone(alert);
    copy.id = newId(SW.state.alerts, 'al');
    copy.name = copyName(alert.name, SW.state.alerts.map((a) => a.name));
    SW.state.alerts.splice(SW.state.alerts.indexOf(alert) + 1, 0, copy);
    SW.changed('alerts');
    SW.toast(`„${copy.name}“ angelegt`, { icon: 'copy', action: 'Öffnen', onAction: () => SW.go('alerts', { id: copy.id }) });
    return copy;
  }

  /* Gespeicherter Stand: Alerts sind Entwürfe, ohne offene Änderung ist der Zustand der gespeicherte. */
  // ponytail: eigene Kopie, weil der Kern seinen Speicherstand nicht herausgibt
  let saved = clone(SW.state.alerts);
  const everSaved = (a) => saved.some((x) => x.id === a.id);
  SW.on('change', () => { if (!SW.state.dirty.has('alerts')) saved = clone(SW.state.alerts); });
  const resolved = new Set(); // Konflikte, die hier schon neu geladen wurden
  let asked = null; // Konfliktdialog offen: welcher Hinweis danach erledigt ist
  const ask = (key, area) => { asked = key; SW.conflict(area); };
  SW.on('change', (what) => { if (what === null && asked) { resolved.add(asked); asked = null; setTimeout(rerender); } }); // Neu geladen oder behalten
  const conflicted = (key) => demoState() === 'conflict' && !resolved.has(key);

  /* Verwendete Alerts löschen (#186): eine Warnansicht statt eines Dialogs. */
  const doomed = new Set();
  const rerender = () => dispatchEvent(new HashChangeEvent('hashchange'));
  const remove = (alerts) => {
    doomed.clear();
    alerts.forEach((a) => doomed.add(a.id));
    if (location.hash === '#alerts') rerender(); else SW.go('alerts');
  };

  /* Läuft der Alert gerade oder wartet ein Ereignis auf ihn? */
  const busyAlerts = (ids) => (SW.state.events || []).filter((e) => {
    const last = e.history && e.history[e.history.length - 1];
    return last && (last.state === 'playing' || last.state === 'queued') && e.out && ids.has(e.out.alert);
  });

  /* Was mit einer Regel geschieht: Varianten entfallen, die übrigen Anteile wachsen auf zusammen 100. */
  function planFor(rule, ids, repl) {
    // ein Topfi-Ausgang braucht einen Ersatz-Alert (rules.ts): ohne Nachfolger entfällt er ganz
    const hit = (o) => (o.kind === 'alert' && ids.has(o.alert)) || (o.kind === 'topfi' && repl == null && ids.has(o.fallback));
    let outs = clone(rule.outs);
    outs.forEach((o) => { if (repl != null && o.kind === 'topfi' && ids.has(o.fallback)) o.fallback = repl; });
    if (repl != null) outs.forEach((o) => { if (hit(o)) o.alert = repl; });
    else if (outs.some(hit)) {
      const rest = outs.filter((o) => !hit(o));
      if (rest.some((o) => o.kind !== 'none')) {
        const sum = rest.reduce((n, o) => n + o.share, 0);
        rest.forEach((o) => { o.share = sum ? Math.round((o.share / sum) * 100) : Math.round(100 / rest.length); });
        rest[0].share += 100 - rest.reduce((n, o) => n + o.share, 0);
        outs = rest;
      } else outs.forEach((o) => { if (hit(o)) { o.kind = 'none'; delete o.alert; delete o.fallback; delete o.busy; } });
    }
    return outs;
  }
  const outText = (outs) => outs.map((o) => {
    const name = o.kind === 'alert' ? (findAlert(o.alert) || {}).name : o.kind === 'topfi' ? `Topfi${o.fallback ? '' : ' ohne Ersatz-Alert'}` : 'nichts';
    return `${name} ${o.share} %`;
  }).join(', ');

  function removeView(root) {
    const list = SW.state.alerts.filter((a) => doomed.has(a.id));
    const rest = SW.state.alerts.filter((a) => !doomed.has(a.id));
    const rules = SW.state.rules.filter((r) => r.outs.some((o) => list.some((a) => usesAlert(o, a.id))));
    const running = busyAlerts(doomed);
    const topfi = rules.some((r) => r.outs.some((o) => o.kind === 'topfi' && doomed.has(o.fallback)));
    let repl = null;
    const title = list.length === 1 ? `„${list[0].name}“ löschen` : `${list.length} Alerts löschen`;
    const report = h('div', { class: 'al-del-report' });
    const go = h('button', { type: 'button', class: 'btn btn-danger', disabled: running.length > 0 });
    const cancel = () => { doomed.clear(); rerender(); };

    const drop = h('input', { type: 'checkbox', onchange: () => draw() });
    go.onclick = () => {
      const fields = rules.map((r) => ({ label: ruleName(r), before: outText(r.outs), after: outText(planFor(r, doomed, repl)) }));
      const text = `${list.length === 1 ? `„${list[0].name}“` : `${list.length} Alerts`} gelöscht, noch nicht gespeichert${rules.length ? `, ${rules.length === 1 ? '1 Regel' : `${rules.length} Regeln`} angepasst` : ''}`;
      const entry = { action: 'delete', items: list.map((a) => ({ kind: 'alert', id: a.id, name: a.name, ev: a.ev, fields })), result: 'full', reasons: [], daysLeft: 90 };
      // Alerts und umgeleitete Regeln sind ein Vorgang: gemeinsam gespeichert, neu geladen, zurückgenommen
      const back = SW.together(rules.length ? ['alerts', 'rules'] : ['alerts'], () => {
        rules.forEach((r) => { r.outs = planFor(r, doomed, repl); });
        SW.state.alerts.splice(0, SW.state.alerts.length, ...rest);
      });
      const undo = () => { back(); rerender(); };
      doomed.clear();
      if (SW.removed) SW.removed(text, entry, undo); else SW.toast(text, { icon: 'trash', action: 'Rückgängig', onAction: undo });
      rerender();
    };

    function draw() {
      drop.disabled = repl != null;
      go.disabled = running.length > 0 || (topfi && repl == null && !drop.checked);
      const plans = rules.map((r) => ({ r, outs: planFor(r, doomed, repl) }));
      const silent = plans.filter((p) => p.outs.every((o) => o.kind === 'none'));
      const changed = plans.filter((p) => !silent.includes(p));
      const entry = ({ r, outs }) => h('li', { dataset: { ev: r.ev } }, evBadge(r.ev),
        h('span', { class: 'al-cut', title: r.name }, r.name), r.on === false && h('em', {}, 'ausgeschaltet'),
        h('p', {}, h('span', { class: 'muted' }, 'Bisher: '), outText(r.outs)),
        h('p', {}, h('span', { class: 'muted' }, 'Danach: '), outText(outs)));
      const group = (head, items) => (items.length ? [h('h3', {}, `${head} (${items.length})`), h('ul', {}, items.map(entry))] : []);
      report.replaceChildren(...group('Spielt danach nichts mehr', silent), ...group('Ändert sich', changed), ...(rules.length ? [] : [h('p', { class: 'muted' }, 'Keine Regel nutzt diese Alerts.')]));
      go.replaceChildren(rules.length ? `Löschen und aus ${rules.length === 1 ? '1 Regel' : `${rules.length} Regeln`} entfernen` : 'Löschen');
    }

    const select = h('select', { onchange: (e) => { const a = rest.find((x) => String(x.id) === e.target.value); repl = a ? a.id : null; draw(); } }, h('option', { value: '' }, 'Nichts abspielen'), rest.map((a) => h('option', { value: String(a.id) }, `${a.name} (${SW.EV[a.ev].label})`)));
    const keep = h('button', { type: 'button', class: 'btn', onclick: cancel }, 'Abbrechen');
    const names = list.map((a) => a.name).join(', ');
    root.replaceChildren(h('div', { class: 'al-del-page' },
      h('header', { class: 'place-head' }, h('h1', { title }, title)),
      h('div', { class: 'al-del-bar' },
        rules.length > 0 && h('label', { class: 'field' }, h('span', {}, 'In den Regeln stattdessen'), select),
        topfi && h('label', { class: 'al-del-topfi' }, drop, 'Ohne Ersatz-Alert: Topfi-Ausgang entfernen'),
        h('span', { class: 'al-spacer' }), keep, go),
      h('p', { class: `al-del-block${running.length ? ' al-warn' : ''}`, role: running.length ? 'alert' : undefined }, running.length ? [icon('warning', 16), `Löschen gesperrt: ${[...new Set(running.map((e) => (findAlert(e.out.alert) || {}).name))].join(', ')} läuft gerade oder wartet. Versuche es gleich noch einmal.`] : [icon('clock', 16), 'Du kannst das Löschen rückgängig machen, 90 Tage lang unter „Änderungen“.']),
      h('p', { class: 'al-del-names al-cut', title: names }, names),
      report));
    draw();
    keep.focus({ preventScroll: true });
  }

  /* ---------- Startlayouts ---------- */

  const STILL = { in: { kind: 'none', delay: 0, dur: 0 }, out: { kind: 'none', dur: 0 } }; // neue Ebene wie heute ohne Ein- und Ausgang
  const L = (id, type, name, x, y, w, hh, extra = {}) => ({ id, type, name, x, y, w, h: hh, text: '', size: type === 'avatar' ? 9 : 5, color: '#f1f5ee', fill: '', radius: 0, align: 'center', hidden: false, locked: false, ...(type === 'image' ? { fit: 'contain' } : {}), in: { kind: 'fade', delay: 0, dur: 500 }, out: { kind: 'fade', dur: 400 }, ...extra });
  const T = (id, name, x, y, w, hh, text, size, extra = {}) => L(id, 'text', name, x, y, w, hh, { text, size, color: '#f1f5ee', align: 'center', ...extra });
  const TEMPLATES = [
    ['Zentriert', () => [L('l1', 'avatar', 'Avatar', 42, 12, 16, 28.4, { radius: 50, fill: '#223a38' }), T('l2', 'Überschrift', 10, 47, 80, 16, '{name}', 12), T('l3', 'Zeile', 15, 66, 70, 10, 'ist dabei', 6, { color: '#ffc93c' })]],
    ['Bauchbinde', () => [L('l1', 'shape', 'Balken', 5, 70, 62, 22, { fill: '#182c2b', radius: 4 }), L('l2', 'avatar', 'Avatar', 8, 73, 9, 16, { radius: 50, fill: '#223a38' }), T('l3', 'Name', 20, 73, 45, 9, '{name}', 7, { align: 'left' }), T('l4', 'Zeile', 20, 83, 45, 7, '{amount} dabei', 4.5, { align: 'left', color: '#ffc93c' })]],
    ['Große Zahl', () => [T('l1', 'Zahl', 10, 14, 80, 40, '{amount}', 34, { color: '#ffc93c', in: { kind: 'pop', delay: 0, dur: 600 } }), T('l2', 'Name', 10, 60, 80, 14, 'von {name}', 10)]],
    ['Bild links', () => [L('l1', 'image', 'Bild', 6, 22, 34, 56, { radius: 3, fill: '#223a38', in: { kind: 'slide-up', delay: 0, dur: 500 } }), T('l2', 'Name', 44, 32, 50, 16, '{name}', 11, { align: 'left' }), T('l3', 'Nachricht', 44, 52, 50, 24, '{message}', 5, { align: 'left', color: '#c9d3d0' })]],
    ['Mit Stimme', () => [T('l1', 'Name', 10, 20, 80, 14, '{name}', 11), T('l2', 'Nachricht', 14, 38, 72, 24, '{message}', 6), L('l3', 'wave', 'Sprechanzeige', 30, 68, 40, 16, { color: '#ffc93c' })]],
  ];

  /* Die zwei Beispiele aus src/composition-presets.ts (STARTER_COMPOSITIONS), in die Ebenen des Entwurfs übertragen */
  const BOTH = ['normal', 'neutral'];
  const NORMAL = ['normal'];
  const real = (id, type, name, x, y, w, hh, extra) => L(id, type, name, x, y, w, hh, { states: BOTH, in: { kind: 'none', delay: 0, dur: 0 }, out: { kind: 'none', dur: 0 }, ...extra });
  const SHADOW = { color: '#17181bcc', blur: 1.2, dx: 0, dy: 0.2 };
  const txt = (id, name, text, x, y, w, hh, size, color, weight, extra) => real(id, 'text', name, x, y, w, hh, { text, size, color, weight, align: 'left', valign: 'middle', maxLines: 1, states: NORMAL, ...extra });
  const EXAMPLES = [
    ['Beispiel · Raid', 'raid', () => [
      real('fade', 'shape', 'Unterkante Verlauf', 0, 64, 100, 36, { shape: 'rect', gradient: { from: '#17181bf2', to: '#17181b00', angle: 0 } }),
      real('panel', 'shape', 'Panel', 12, 66, 76, 26, { shape: 'rounded', radius: 1.4, fill: '#17181bf0', border: { color: '#e9a23b', width: 0.28 } }),
      real('avatar', 'avatar', 'Profilbild', 15, 69.5, 10.4, 10.4, { shape: 'circle', radius: 50, fit: 'cover', fill: '#223a38', ring: { color: '#e9a23b', width: 0.55 }, states: NORMAL }),
      txt('title', 'Titel', 'RAID!', 27.5, 68.5, 40, 4.5, 3.7, '#ece9e2', 800, { shadow: SHADOW, states: BOTH }),
      txt('name', 'Name', '{name}', 27.5, 73.5, 40, 7.5, 5.9, '#e9a23b', 700, { outline: 0.14, outlineColor: '#17181b' }),
      txt('viewers', 'Zuschauerzahl', '×{viewers}', 70, 71, 24, 8, 6.7, '#ece9e2', 500, { font: 'mono' }),
      txt('message', 'Nachricht', '{message}', 27.5, 81.5, 52, 10, 2.4, '#c7c4bc', 500, { role: 'main', maxLines: 2, fill: '#17181bdc', radius: 1.2, pad: 1, states: BOTH }),
      real('speech', 'wave', 'Sprechanzeige', 82.5, 83, 4, 7, { style: 'bars', color: '#e9a23b', states: NORMAL }),
    ].map((l, i) => ({ ...l, in: { kind: 'slide-up', delay: i * 80, dur: 400 }, out: { kind: 'fade', delay: 0, dur: 250 } }))],
    ['Beispiel · Sub', 'sub', () => [
      real('frame', 'shape', 'Akzentrahmen', 30, 28, 40, 48, { shape: 'rounded', radius: 4, border: { color: '#e9a23b', width: 0.35 }, glow: { color: '#e9a23b33', blur: 1, spread: 0.5 } }),
      real('panel', 'shape', 'Panel', 31, 30, 38, 44, { shape: 'rounded', radius: 8, fill: '#17181bf0', border: { color: '#ece9e233', width: 0.15 } }),
      real('avatar', 'avatar', 'Profilbild', 45, 36, 12, 22, { shape: 'rounded', radius: 8, fit: 'cover', fill: '#223a38', ring: { color: '#ece9e2', width: 0.45 }, states: NORMAL }),
      txt('title', 'Titel', 'NEUER SUB', 32, 55, 36, 5, 2.8, '#ece9e2', 800, { shadow: SHADOW, align: 'center', states: BOTH }),
      txt('name', 'Name', '{name}', 32, 60, 36, 8, 5.2, '#e9a23b', 700, { role: 'main', outline: 0.12, outlineColor: '#17181b', align: 'center' }),
      txt('event', 'Ereignis', '{event}', 32, 69, 36, 6, 2.4, '#c7c4bc', 500, { align: 'center', states: BOTH }),
      txt('months', 'Monate', 'Stufe {tier} · ×{months}', 32, 75, 36, 5, 2.1, '#c7c4bc', 500, { font: 'mono', align: 'center' }),
      real('speech', 'wave', 'Sprechanzeige', 64, 34, 4, 7, { style: 'pulse', color: '#e9a23b', states: NORMAL }),
    ]],
  ];

  const tokensFor = (ev) => {
    const own = (SW.PLACEHOLDERS[ev] ?? []).filter((t) => !['event', 'channel', 'ai'].includes(t));
    return [...(own.includes('name') ? ['name'] : []), 'event', 'channel', ...own.filter((t) => t !== 'name'), 'ai'];
  };

  /* Prüfungen wie beim Speichern (AlertsSection.tsx, compose.ts, effects.ts) */
  const FX = {
    gloss: { on: 'text', period_ms: [1000, 10000] }, letters: { on: 'text', duration_ms: [200, 4000] }, decrypt: { on: 'text', duration_ms: [200, 4000] },
    wave: { on: 'text', amplitude_em: [0.05, 0.25], period_ms: [1000, 10000] }, aurora: { on: 'shape', period_ms: [1000, 10000] }, particles: { on: 'shape', count: [4, 24], period_ms: [1000, 10000] },
  };
  const FX_NAME = { period_ms: 'Tempo', duration_ms: 'Dauer', amplitude_em: 'Wellenhöhe', count: 'Anzahl', direction: 'Richtung', color: 'Farbe', color_b: 'Farbe' };
  /* Wie heute (src/dashboard/editor/media-selection.ts): jede Bild-/Video-Ebene hat ihr Medium, höchstens eine Ebene dazu eine Liste (alert.media, alert.listLayer). */
  const imageLayers = (a) => a.layers.filter((l) => l.type === 'image');
  const primaryOf = (a) => imageLayers(a).find((l) => l.id === a.listLayer) || imageLayers(a).filter((l) => !l.off && !l.hidden).sort((x, y) => y.w * y.h - x.w * x.h)[0];
  const idsOf = (a, l) => {
    const p = primaryOf(a);
    if ((p && p.id === l.id) || l.mediaId === undefined) return a.media || [];
    return l.mediaId ? [l.mediaId] : [];
  };
  const videoLayers = (a) => imageLayers(a).filter((l) => idsOf(a, l).some((id) => (mediumOf(id) || {}).kind === 'video'));
  function problems(a) {
    const out = [];
    const add = (field, text, layer) => out.push({ field, layer, text: layer ? `Ebene „${layer.name}“: ${text}` : text });
    if (!String(a.name).trim()) add('name', 'Bitte einen Namen eingeben.');
    else if (a.name.length > 80) add('name', 'Der Alert-Name darf höchstens 80 Zeichen lang sein.');
    if (a.layers.length > 24) add('layers', 'Maximal 24 Ebenen sind erlaubt.');
    if (new Set(a.layers.map((l) => l.id)).size < a.layers.length) add('layers', 'Ebenen-IDs müssen eindeutig sein.');
    if (a.layers.filter((l) => l.role === 'main').length > 1) add('layers', 'Nur eine Ebene kann der Haupttext sein.');
    if (SW.state.alerts.some((o) => o !== a && o.name.trim() === String(a.name).trim())) add('name', 'Ein Alert mit diesem Namen existiert bereits.');
    if (videoLayers(a).length > 4) add('media', 'Höchstens 4 Videos sind erlaubt.');
    if (a.durationMode !== 'media' && !(a.duration >= 500 && a.duration <= 60000)) add('duration', 'Die Dauer liegt zwischen 0,5 und 60 s.');
    if (a.exact && !((a.minMs ?? 6000) >= 1000 && (a.minMs ?? 6000) <= 30000)) add('duration', 'Die Mindestdauer liegt zwischen 1 und 30 s.');
    if ((a.volume ?? 80) < 0 || (a.volume ?? 80) > 100) add('sound', 'Die Lautstärke liegt zwischen 0 und 100.');
    if (a.layers.some((l) => l.role === 'main' && !shownIn(l, 'normal'))) add('layers', 'Der Haupttext muss in Normal sichtbar sein.');
    if (a.layers.filter((l) => l.audio).length > 1) add('layers', 'Nur ein Video darf Ton haben.');
    if (a.sound) { const m = mediumOf(a.sound); if (gone(m) || m.kind !== 'sound') add('sound', 'Der Sound ist nicht verfügbar oder keine Audiodatei.'); }
    for (const l of a.layers) {
      if (l.x < -50 || l.x > 150 || l.y < -50 || l.y > 150 || l.w < 0.1 || l.w > 150 || l.h < 0.1 || l.h > 150) add('geo', 'x und y von −50 bis 150, Breite und Höhe von 0,1 bis 150.', l);
      if (l.type === 'image') {
        const list = idsOf(a, l).map(mediumOf);
        if (!list.length) add('media', 'Mindestens ein Medium wählen.', l);
        else if (list.some(gone)) add('media', 'Medium fehlt.', l);
        else if (list.some((m) => m.kind === 'sound')) add('media', 'Das gewählte Medium ist kein Bild oder Video.', l);
      }
      if ((l.text || '').length > 200) add('text', 'Der Text darf höchstens 200 Zeichen lang sein.', l);
      if (l.effect && l.effect !== 'none') {
        const f = FX[l.effect];
        if (!f || f.on !== l.type) add('fx', 'Dieser Effekt ist für diese Ebene nicht verfügbar.', l);
        else for (const [k, v] of Object.entries(l.fx || {})) {
          const bad = f[k] ? v < f[k][0] || v > f[k][1] : k.startsWith('color') ? !/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) : false;
          if (bad) add('fx', `Bitte ${FX_NAME[k] || 'Einstellung'} des Effekts prüfen.`, l);
        }
      }
    }
    return out;
  }

  /* Ungültige Entwürfe sperren „Speichern“: geprüft werden die in dieser Sitzung bearbeiteten Alerts */
  const touched = new Set();
  function validate(a) {
    if (!SW.state.dirty.has('alerts')) touched.clear();
    else if (a) touched.add(a.id);
    SW.invalid('alerts', [...touched].some((id) => { const x = findAlert(id); return x && problems(x).length > 0; }));
  }

  const pick = (label, options, value, onchange, key) => {
    const box = h('div', { class: 'seg al-pick', role: 'group', 'aria-label': label }, options.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === value), dataset: key ? { k: `${key}-${v}` } : {}, onclick: (e) => { [...box.children].forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); onchange(v); } }, t)));
    return box;
  };

  function chooser(ev) {
    const select = h('select', {}, PREVIEW.map((k) => h('option', { value: k }, SW.EV[k].label)));
    select.value = PREVIEW.includes(ev) ? ev : 'follow';
    const body = h('div', { class: 'al-choose' },
      h('label', { class: 'field' }, h('span', {}, 'Ereignis'), select),
      h('div', { class: 'al-choose-grid' }, TEMPLATES.map(([name, make]) => h('button', {
        type: 'button', class: 'al-tpl',
        onclick: (e) => {
          if (SW.state.alerts.length >= 100) return full();
          let n = 1; while (SW.state.alerts.some((a) => a.name === `Neuer Alert${n > 1 ? ` ${n}` : ''}`)) n += 1;
          const alert = { id: newId(SW.state.alerts, 'al'), name: `Neuer Alert${n > 1 ? ` ${n}` : ''}`, ev: select.value, duration: 6000, durationMode: 'media', minMs: 6000, maxMs: 30000, exact: true, volume: 80, layers: make() };
          SW.state.alerts.push(alert);
          SW.changed('alerts');
          closeDialog(e.currentTarget);
          SW.go('alerts', { id: alert.id });
          SW.toast('Neuer Alert. Füge eine Ebene hinzu und speichere über die feste Leiste.', { icon: 'plus' });
        },
      }, stageOf({ id: `tpl-${name}`, name, ev: select.value, duration: 6000, layers: make() }, valuesFor(select.value)), h('span', {}, name)))));
    SW.dialog({ title: 'Womit anfangen?', body, actions: [{ label: 'Abbrechen', run: () => {} }] });
  }

  const tabs = (current) => h('div', { class: 'seg al-tabs', role: 'group', 'aria-label': 'Ansicht' },
    [['', 'Galerie'], ['scene', 'Szene']].map(([key, label]) => h('button', { type: 'button', 'aria-pressed': String(current === key), onclick: () => SW.go('alerts', key ? { tab: key } : {}) }, label)));

  /* ---------- Galerie ---------- */

  const galleryView = { q: '', sort: 'order' };

  function gallery(root, params) {
    let playing = null;
    let selecting = false;
    const picked = new Set();
    const stop = () => { if (playing) { playing(); playing = null; } };
    // Vorschauen entstehen erst, wenn sie sichtbar werden
    const lazy = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (!e.isIntersecting) return;
      lazy.unobserve(e.target);
      e.target.replaceChildren(SW.stage(e.target.alertId, {}));
    }), { rootMargin: '200px' });

    function tile(alert, featured) {
      const screen = h('div', { class: 'al-screen' });
      screen.alertId = alert.id;
      lazy.observe(screen);
      const play = () => {
        if (still() || (playing && playing.screen === screen)) return;
        stop();
        screen.replaceChildren(SW.stage(alert.id, { play: true, loop: true }));
        playing = () => screen.replaceChildren(SW.stage(alert.id, {}));
        playing.screen = screen;
      };
      const halt = () => { if (playing && playing.screen === screen) stop(); };
      const used = rulesUsing(alert.id);
      const el = h('article', { class: `al-tile panel${featured ? ' al-featured' : ''}`, dataset: { ev: alert.ev }, onpointerenter: play, onpointerleave: () => { if (!el.contains(document.activeElement)) halt(); } },
        h('div', { class: 'al-shot' },
          h('button', { type: 'button', class: 'al-open', 'aria-label': `${alert.name} bearbeiten`, onclick: () => SW.go('alerts', { id: alert.id }) }, screen),
          h('label', { class: 'al-check' }, h('input', { type: 'checkbox', 'aria-label': `${alert.name} auswählen`, checked: picked.has(alert.id), onchange: (e) => { if (e.target.checked) picked.add(alert.id); else picked.delete(alert.id); if (e.target.checked && !selecting) mode(true); else bulk(); } }))),
        h('div', { class: 'al-meta' },
          h('h2', { title: alert.name }, alert.name),
          h('p', { class: 'al-line muted' }, h('span', { class: 'al-evline' }, icon(SW.EV[alert.ev].icon, 14), h('span', {}, SW.EV[alert.ev].label)),
            used.length ? h('span', { class: 'al-usedby', title: used.map((r) => r.name).join(', ') }, `in ${used[0].name}${used.length > 1 ? ` +${used.length - 1}` : ''}`) : h('span', { class: 'al-unused' }, icon('warning', 14), 'In keiner Regel')),
          featured && h('p', { class: 'muted al-facts' }, `${alert.durationMode === 'media' ? 'Dauer wie das Medium' : `${SW.num(alert.duration / 1000)} s Dauer`}, ${alert.layers.length} Ebenen, ${used.length === 1 ? '1 Regel' : `${used.length} Regeln`}${alert.sound ? ', mit Sound' : ''}${alert.voice && alert.voice.on ? ', mit Stimme' : ''}`)));
      el.querySelector('.al-shot').append(h('button', { type: 'button', class: 'btn al-try', disabled: !everSaved(alert), title: everSaved(alert) ? undefined : 'Erst speichern, dann testen.', onclick: () => test(alert) }, h('span', { class: 'al-cut' }, testLabel())));
      el.querySelector('.al-shot').append(iconBtn('copy', `${alert.name} duplizieren`, () => { duplicate(alert); rerender(); }, { class: 'icon-btn al-dup' }));
    el.addEventListener('focusin', play);
      el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) halt(); });
      return el;
    }

    const grid = h('div', { class: 'al-grid' });
    const count = h('span', { class: 'muted al-count', role: 'status' });
    const delBtn = h('button', { type: 'button', class: 'btn btn-danger', onclick: () => remove(SW.state.alerts.filter((a) => picked.has(a.id))) }, h('span', {}));
    let visible = [];
    const dupBtn = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { SW.state.alerts.filter((a) => picked.has(a.id)).forEach(duplicate); mode(false); draw(); } }, 'Duplizieren');
    const allBtn = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { const on = !visible.every((a) => picked.has(a.id)); visible.forEach((a) => (on ? picked.add(a.id) : picked.delete(a.id))); grid.querySelectorAll('.al-check input').forEach((i) => { i.checked = on; }); bulk(); } }, 'Alle sichtbaren');
    const modeBtn = h('button', { type: 'button', class: 'btn btn-quiet', 'aria-pressed': 'false', onclick: () => mode(!selecting) }, h('span', {}, 'Mehrere auswählen'));
    function mode(on) {
      selecting = on;
      if (!on) { picked.clear(); grid.querySelectorAll('.al-check input').forEach((i) => { i.checked = false; }); }
      grid.classList.toggle('al-selecting', on);
      modeBtn.setAttribute('aria-pressed', String(on));
      modeBtn.lastChild.textContent = on ? 'Auswahl beenden' : 'Mehrere auswählen';
      allBtn.hidden = delBtn.hidden = dupBtn.hidden = !on;
      bulk();
    }
    const bulk = () => {
      dupBtn.disabled = !picked.size;
      delBtn.disabled = !picked.size;
      delBtn.lastChild.textContent = picked.size ? `${picked.size} löschen` : 'Löschen';
      count.textContent = `${visible.length} von ${SW.state.alerts.length}`;
      grid.querySelectorAll('.al-tile').forEach((t) => t.classList.toggle('al-picked', t.querySelector('input').checked));
    };

    let ev = '';
    function fill() {
      stop();
      const all = SW.state.alerts;
      const compact = all.length > MANY || (innerHeight <= 800 && innerWidth > 800);
      visible = all.filter((a) => (!ev || a.ev === ev) && has(a.name, galleryView.q));
      if (galleryView.sort === 'name') visible.sort((a, b) => a.name.localeCompare(b.name, 'de'));
      if (galleryView.sort === 'event') visible.sort((a, b) => Object.keys(SW.EV).indexOf(a.ev) - Object.keys(SW.EV).indexOf(b.ev));
      if (galleryView.sort === 'use') visible.sort((a, b) => rulesUsing(b.id).length - rulesUsing(a.id).length);
      const star = !compact && visible.reduce((best, a) => (!best || rulesUsing(a.id).length > rulesUsing(best.id).length ? a : best), null);
      grid.classList.toggle('al-compact', compact);
      const items = [...(star ? [star] : []), ...visible.filter((a) => a !== star)];
      if (items.length) chunked(grid, items, (a) => tile(a, a === star), 40);
      else grid.replaceChildren(h('p', { class: 'muted' }, 'Kein Alert passt zu Suche und Filter.'));
      bulk();
    }

    function draw() {
      const all = SW.state.alerts;
      if (demoState() === 'empty') { root.replaceChildren(h('div', { class: 'al-gallery-page' }, h('header', { class: 'place-head al-head' }, h('h1', {}, 'Alerts'), tabs('')), stateBox(() => chooser('')))); return; }
      const events = Object.keys(SW.EV).filter((k) => all.some((a) => a.ev === k));
      ev = events.includes(params.ev) ? params.ev : '';
      const chip = (key, label, ic) => h('button', { type: 'button', 'aria-pressed': String(ev === key), dataset: key ? { ev: key } : {}, onclick: () => SW.go('alerts', key ? { ev: key } : {}) }, ic && icon(ic, 16), label);
      const SORTS = [['order', 'Eigene Reihenfolge'], ['name', 'Name'], ['event', 'Ereignis'], ['use', 'Am meisten genutzt']];
      const sortText = () => SORTS.find(([v]) => v === galleryView.sort)[1];
      const sort = h('button', { type: 'button', class: 'btn btn-quiet al-sort', 'aria-haspopup': 'menu', 'aria-label': `Sortierung: ${sortText()}`, onclick: () => SW.menu(sort, SORTS.map(([v, t]) => ({ label: t, icon: v === galleryView.sort ? 'check' : undefined, run: () => { galleryView.sort = v; sort.textContent = t; sort.setAttribute('aria-label', `Sortierung: ${t}`); fill(); } }))) }, sortText());
      root.replaceChildren(h('div', { class: 'al-gallery-page' },
        h('header', { class: 'place-head al-head' }, h('h1', {}, 'Alerts'), tabs('')),
        h('div', { class: 'al-tools' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => chooser(ev) }, 'Neuer Alert'),
          h('input', { type: 'search', 'aria-label': 'Alerts suchen', placeholder: 'Alerts suchen', value: galleryView.q, oninput: (e) => { galleryView.q = e.target.value; fill(); } }),
          sort,
          modeBtn, allBtn, dupBtn, delBtn, count),
        conflicted('gallery') && h('p', { class: 'al-conflict', role: 'alert' }, icon('warning', 16), 'Entwurf im Konflikt', h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => ask('gallery', 'alerts') }, 'Neu laden')),
        h('div', { class: `sw-tabs al-filter${events.length > MANY ? ' al-filter-many' : ''}`, role: 'group', 'aria-label': 'Nach Ereignis filtern' }, chip('', 'Alle'), events.map((k) => chip(k, SW.EV[k].label, SW.EV[k].icon))),
        grid));
      mode(selecting);
      fill();
    }
    draw();
    return () => { stop(); lazy.disconnect(); };
  }

  const stateBox = (create) => h('div', { class: 'al-state panel', role: 'status' }, icon('alerts', 40),
    h('h2', {}, 'Noch kein Alert'),
    h('p', { class: 'muted' }, 'Beginne mit einem Startlayout und ändere Text, Farben und Medien.'),
    h('button', { type: 'button', class: 'btn btn-primary', onclick: create }, 'Neuer Alert'));

  /* ---------- Szene ---------- */

  const FORMATS = [['16:9', 1920, 1080], ['4:1', 1600, 400], ['3:1', 1500, 500], ['1:1', 1080, 1080], ['9:16', 1080, 1920], ['own', 0, 0]];
  const BACKGROUNDS = [['transparent', 'Schachbrett'], ['black', 'Schwarz'], ['white', 'Weiß'], ['image', 'Bild']];
  const bbox = (a) => {
    const ls = a.layers; // das Auge ist nur Editor-Zustand und ändert die Box nicht
    if (!ls.length) return { x: 40, y: 40, w: 20, h: 20 };
    const x = Math.min(...ls.map((l) => l.x));
    const y = Math.min(...ls.map((l) => l.y));
    return { x, y, w: Math.max(...ls.map((l) => l.x + l.w)) - x, h: Math.max(...ls.map((l) => l.y + l.h)) - y };
  };

  /* Ausblenden in der Szene ist nur Ansicht (wie heute): wird nicht gespeichert und zählt nicht als Änderung. */
  const unseen = new Set();
  SW.on('change', (what) => { if (what === 'channel-switch' || what === 'demo') unseen.clear(); });

  /* Inhalt für „An Inhalt anpassen“ wie src/editor.ts: Leuchten einer Form zählt mit (Ausbreitung + 3 × Unschärfe), alles bleibt im Rahmen */
  const extent = (layers, frame) => {
    const boxes = layers.map((l) => {
      const o = l.type === 'shape' && l.glow ? (l.glow.spread ?? 0.5) + 3 * (l.glow.blur ?? 3) : 0; // % der Rahmenhöhe
      const ox = (o * frame.h) / frame.w;
      return [clamp(l.x - ox, 0, 100), clamp(l.y - o, 0, 100), clamp(l.x + l.w + ox, 0, 100), clamp(l.y + l.h + o, 0, 100)];
    });
    const x = Math.min(...boxes.map((b) => b[0])); const y = Math.min(...boxes.map((b) => b[1]));
    return { x, y, w: Math.max(...boxes.map((b) => b[2])) - x, h: Math.max(...boxes.map((b) => b[3])) - y };
  };

  function sceneData() {
    const s = SW.state.scene || (SW.state.scene = {});
    if (!(s.w > 0 && s.h > 0)) { const f = FORMATS.find((x) => x[0] === s.format && x[1]) || FORMATS[0]; s.format = f[0]; s.w = f[1]; s.h = f[2]; }
    s.format = s.format || 'own';
    s.background = s.background || 'transparent';
    s.topfi = s.topfi || { x: 64.84, y: 28.52, w: 26.56 };
    return s;
  }

  /* Maße in % der Rahmenhöhe wachsen mit, wenn der Rahmen schrumpft */
  const rescale = (l, f) => {
    if (l.size) l.size = r1(clamp(l.size * f, 1, 50));
    if (l.outline > 0) l.outline = r1(clamp(l.outline * f, 0, 10));
    if (l.pad > 0) l.pad = r1(clamp(l.pad * f, 0, 50));
    if (l.radius > 0 && l.radius < 50) l.radius = r1(clamp(l.radius * f, 0, 49.5)); // ab 50 wäre es eine andere Form
    ['shadow', 'glow', 'border', 'ring', 'outline'].forEach((k) => {
      if (!l[k] || typeof l[k] !== 'object') return;
      l[k] = { ...l[k] };
      ['blur', 'dx', 'dy', 'spread', 'width'].forEach((n) => { if (n in l[k]) l[k][n] = Math.round(l[k][n] * f * 100) / 100; });
    });
  };
  const copyText = (text, what) => {
    const done = () => SW.toast(`${what} kopiert`, { icon: 'copy' });
    const fail = () => SW.dialog({ title: `${what} kopieren`, body: h('input', { class: 'mono', readonly: true, value: text, 'aria-label': what }) });
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, fail); else fail();
  };

  const TOPFI = 1; // Widget: Höhe % = sw * 1920 / 1080 (SceneView.tsx, clampSceneTopfi)
  function scene(root) {
    const s = sceneData();
    // Höhe eines Elements in Prozent der Szene: Alerts sind 16:9-Rahmen, Topfi ist ein festes Widget
    const heightOf = (box, ratio) => (box.w * s.w) / ratio / s.h;
    const boxOf = (a) => {
      if (a.box) return a.box;
      const w = Math.min(100, (frameRatio(a) / (s.w / s.h)) * 100);
      return { x: r1((100 - w) / 2), y: r1((100 - heightOf({ w }, frameRatio(a))) / 2), w: r1(w) };
    };
    const items = () => [
      ...SW.state.alerts.map((a) => ({ key: String(a.id), name: a.name, sub: SW.EV[a.ev].label, ev: a.ev, ic: SW.EV[a.ev].icon, alert: a, hidden: unseen.has(String(a.id)) })),
      // Platzieren geht wie heute auch ohne Zugang, nur erscheint dann nichts
      { key: 'topfi', name: 'Topfi', sub: SW.state.topfi && SW.state.topfi.configured === false ? 'Noch nicht eingerichtet' : 'Festes Widget', ic: 'topfi', hidden: unseen.has('topfi') },
    ];
    const placement = (it) => (it.alert ? boxOf(it.alert) : s.topfi);
    const write = (it) => (it.alert ? (it.alert.box = { ...boxOf(it.alert) }) : s.topfi);
    // sichtbarer Inhalt in Szenen-Prozent
    const rectOf = (it) => {
      const p = placement(it);
      if (!it.alert) return { x: p.x, y: p.y, w: p.w, h: heightOf(p, TOPFI) };
      const c = bbox(it.alert);
      const fh = heightOf(p, frameRatio(it.alert));
      return { x: p.x + (c.x * p.w) / 100, y: p.y + (c.y * fh) / 100, w: (c.w * p.w) / 100, h: (c.h * fh) / 100 };
    };
    const area = (it) => { const r = rectOf(it); return r.w * r.h; };
    const shown = () => items().filter((i) => !i.hidden);
    let query = '';
    let solo = false;
    let sized = false; // Szenengröße geändert und noch nicht gespeichert
    const spot = (it) => { const r = rectOf(it); return [r.x, r.y, r.w, r.h].map((v) => Math.round(v)).join(':'); };
    let selKey = (shown()[0] || {}).key;
    let lastClick = { key: null, t: 0 };
    const current = () => items().find((i) => i.key === selKey);

    const stage = h('div', { class: 'al-scene-stage' });
    const list = h('ul', { class: 'al-scene-list', onkeydown: (e) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      const rows = [...list.querySelectorAll('.al-row')];
      const at = rows.indexOf(document.activeElement);
      if (!step || at < 0) return;
      e.preventDefault();
      const next = rows[at + step];
      if (next) { next.focus(); next.click(); next.scrollIntoView({ block: 'nearest' }); }
    } });
    const values = h('div', { class: 'al-scene-values' });
    const hint = h('p', { class: 'al-scene-note', role: 'status' });
    const formats = h('div', { class: 'al-formats', role: 'group', 'aria-label': 'Format' });
    const background = h('div', { class: 'al-bgset' });
    const size = h('span', { class: 'mono al-size' });
    const sizeNote = h('span', { class: 'muted al-size-note', role: 'status' });

    const touch = () => { SW.together(['alerts', 'scene'], () => {}); draw(); }; // Platzierung steckt im Alert: nur gemeinsam speichern und neu laden
    /* Grenzen wie heute: Alert x/y −50 bis 150, Breite 1 bis 150; Topfi bleibt im Bild */
    const limit = (it, p) => {
      if (it.alert) Object.assign(p, { x: r1(clamp(p.x, -50, 150)), y: r1(clamp(p.y, -50, 150)), w: r1(clamp(p.w, Math.max(1, 5000 / s.w), Math.min(150, 409600 / s.w))) });
      else {
        p.w = clamp(p.w, 5.208, 100);
        const hh = heightOf(p, TOPFI);
        Object.assign(p, { x: r1(clamp(p.x, 0, 100)), y: r1(clamp(p.y, -hh, 100 - hh)) });
      }
    };
    const clampBox = limit;
    const nudge = (it, dx, dy) => { const p = write(it); p.x += dx; p.y += dy; clampBox(it, p); touch(); };

    /* Ziehen oder Skalieren an der Ecke; rastet an Mitte, Rändern und anderen Elementen ein, Alt schaltet das ab. Alt-Klick wählt darunter. */
    function drag(e, it, corner) {
      e.preventDefault();
      e.stopPropagation();
      selKey = it.key;
      const rect = stage.getBoundingClientRect();
      const r0 = { ...rectOf(it) };
      const start = { x: e.clientX, y: e.clientY, p: { ...placement(it) } };
      let moved = false;
      const move = (m) => {
        if (!moved && Math.hypot(m.clientX - start.x, m.clientY - start.y) < 3) return;
        moved = true;
        const p = write(it);
        const dx = ((m.clientX - start.x) / rect.width) * 100;
        const dy = ((m.clientY - start.y) / rect.height) * 100;
        const others = shown().filter((o) => o.key !== it.key).map(rectOf);
        const guides = [];
        const snap = (axis, points) => {
          if (m.altKey) return 0;
          const lim = 600 / (axis === 'x' ? rect.width : rect.height);
          let best = null;
          for (const tg of [0, 50, 100, ...others.flatMap((o) => (axis === 'x' ? [o.x, o.x + o.w / 2, o.x + o.w] : [o.y, o.y + o.h / 2, o.y + o.h]))]) {
            for (const pt of points) { const d = tg - pt; if (Math.abs(d) <= lim && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: tg }; }
          }
          if (best) guides.push([axis, best.at]);
          return best ? best.d : 0;
        };
        // Rahmen (p) und sichtbarer Inhalt (r): r.x = p.x + c.x·p.w, die Höhe folgt dem Format des Rahmens
        const c = it.alert ? bbox(it.alert) : { x: 0, y: 0, w: 100, h: 100 };
        if (corner) {
          const west = corner.includes('w');
          const north = corner.includes('n');
          const fixX = west ? r0.x + r0.w : r0.x;
          const fixY = north ? r0.y + r0.h : r0.y;
          let edge = (west ? r0.x : r0.x + r0.w) + dx;
          edge += snap('x', [edge]);
          p.w = Math.max(1, west ? fixX - edge : edge - fixX) / (c.w / 100);
          clampBox(it, p);
          const fh = heightOf(p, it.alert ? frameRatio(it.alert) : TOPFI);
          p.x = r1(fixX - ((west ? c.x + c.w : c.x) * p.w) / 100);
          p.y = r1(fixY - ((north ? c.y + c.h : c.y) * fh) / 100);
        } else {
          const ox = r0.x - start.p.x;
          const oy = r0.y - start.p.y;
          p.x = start.p.x + dx;
          p.y = start.p.y + dy;
          p.x += snap('x', [p.x + ox, p.x + ox + r0.w / 2, p.x + ox + r0.w]);
          p.y += snap('y', [p.y + oy, p.y + oy + r0.h / 2, p.y + oy + r0.h]);
        }
        clampBox(it, p);
        draw();
        stage.append(...guides.map(([a, at]) => h('i', { class: `al-sguide al-sguide-${a}`, style: { [a === 'x' ? 'left' : 'top']: `${at}%` } })));
      };
      const under = outlineAt(e);
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        if (moved) return touch();
        if (e.altKey) {
          const px = ((e.clientX - rect.left) / rect.width) * 100;
          const py = ((e.clientY - rect.top) / rect.height) * 100;
          const all = shown().filter((o) => { const b = rectOf(o); return px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h; }).sort((m, n) => (m.alert ? 1 : 0) - (n.alert ? 1 : 0) || String(n.key).localeCompare(String(m.key)));
          if (all.length) selKey = all[(all.findIndex((o) => o.key === it.key) + 1) % all.length].key;
        } else {
          if (under) selKey = under.dataset.key;
          const now = performance.now();
          const twice = lastClick.key === selKey && now - lastClick.t < 500;
          lastClick = { key: selKey, t: now };
          if (twice && current() && current().alert) return SW.go('alerts', { id: current().alert.id });
        }
        draw();
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
      draw();
    }

    function setFormat(id, w, hh) {
      s.format = id;
      if (w) { s.w = w; s.h = hh; }
      touch();
    }

    function fitContent() {
      const rects = shown().map(rectOf);
      if (!rects.length) return;
      const bx = (Math.min(...rects.map((r) => r.x)) * s.w) / 100;
      const by = (Math.min(...rects.map((r) => r.y)) * s.h) / 100;
      const need = { w: (Math.max(...rects.map((r) => r.x + r.w)) * s.w) / 100 - bx, h: (Math.max(...rects.map((r) => r.y + r.h)) * s.h) / 100 - by };
      const nw = Math.round(clamp(need.w, 200, 4096));
      const nh = Math.round(clamp(need.h, 200, 4096));
      const apply = () => {
        const all = items();
        const next = all.map((it) => { const p = placement(it); return { it, x: ((p.x * s.w) / 100 - bx) / nw * 100, y: ((p.y * s.h) / 100 - by) / nh * 100, w: (p.w * s.w) / nw }; });
        next.forEach(({ it, x, y, w }) => Object.assign(write(it), { x: r1(x), y: r1(y), w: r1(w) }));
        Object.assign(s, { format: 'own', w: nw, h: nh });
        touch();
        SW.toast(`Format ist jetzt ${nw} × ${nh} px`, { icon: 'zoom-fit' });
      };
      const limits = [];
      if (need.w > 4096 || need.h > 4096) limits.push('Der Inhalt ist größer als 4096 px und wird abgeschnitten.');
      if (need.w < 200 || need.h < 200) limits.push('Das Format bleibt mindestens 200 px groß.');
      if (!limits.length) return apply();
      SW.dialog({ title: 'Beim Zuschneiden werden Werte begrenzt', body: h('ul', {}, limits.map((t) => h('li', {}, t))), actions: [{ label: 'Abbrechen', run: () => {} }, { label: 'Trotzdem anpassen', primary: true, run: apply }] });
    }

    /* Beschneidet den Rahmen eines Alerts auf seine Ebenen, ohne sie im Bild zu verschieben */
    function cropAlert(it) {
      const cur = it.alert.frame || { w: s.w, h: s.h };
      const c = it.alert.layers.length ? extent(it.alert.layers, cur) : bbox(it.alert);
      const p = boxOf(it.alert);
      if (c.w >= 99.5 && c.h >= 99.5) return SW.toast('Rahmen lässt sich nicht weiter verkleinern', { icon: 'warning' });
      const apply = () => {
        const w = clamp(Math.round((c.w / 100) * cur.w), 50, 4096);
        const hh = clamp(Math.round((c.h / 100) * cur.h), 50, 4096);
        const fh = heightOf(p, frameRatio(it.alert));
        it.alert.box = { x: r1(p.x + (c.x * p.w) / 100), y: r1(p.y + (c.y * fh) / 100), w: r1((p.w * c.w) / 100) };
        it.alert.layers.forEach((l) => Object.assign(l, { x: r1(((l.x - c.x) / c.w) * 100), y: r1(((l.y - c.y) / c.h) * 100), w: r1((l.w / c.w) * 100), h: r1((l.h / c.h) * 100) }));
        it.alert.layers.forEach((l) => rescale(l, 100 / c.h));
        it.alert.frame = { w, h: hh, custom: true };
        touch();
      };
      SW.dialog({ title: 'Rahmen an den Inhalt anpassen', body: h('p', {}, 'Der Rahmen wird auf die Ebenen zugeschnitten. Textgröße, Kontur und Schatten werden dabei neu berechnet und, wo nötig, auf den zulässigen Bereich begrenzt.'), actions: [{ label: 'Abbrechen', run: () => {} }, { label: 'Trotzdem anpassen', primary: true, run: apply }] });
    }

    const row = (it) => h('li', { class: it.key === selKey ? 'al-on' : '', dataset: { ev: it.ev || 'chat' }, onpointerenter: () => highlight(it, !it.hidden && stage.querySelector(`.al-box[data-spot="${spot(it)}"]`)), onpointerleave: () => highlight() },
      h('button', { type: 'button', class: 'al-row', title: it.name, dataset: { k: `row-${it.key}` }, 'aria-pressed': String(it.key === selKey), onclick: () => { selKey = it.key; draw(); } },
        h('span', { class: 'al-row-kind' }, icon(it.ic, 16)), h('span', {}, h('strong', {}, it.name), h('small', { class: 'muted' }, it.hidden ? `${it.sub}, ausgeblendet` : it.sub))),
      iconBtn(it.hidden ? 'eye-off' : 'eye', `${it.name} ${it.hidden ? 'einblenden' : 'ausblenden'}`, () => { if (!it.hidden && shown().length <= 1) return SW.toast('Mindestens ein Element bleibt sichtbar.', { icon: 'eye' }); setVisible(it, it.hidden); draw(); }, { dataset: { k: `eye-${it.key}` } }),
      iconBtn('edit', it.alert ? `${it.name} bearbeiten` : 'Topfi öffnen', () => (it.alert ? SW.go('alerts', { id: it.alert.id }) : SW.go('channel', { tab: 'topfi' }))));

    function drawList() {
      const top = list.scrollTop;
      const all = items();
      const groups = new Map();
      all.filter((i) => has(i.name, query) || has(i.sub, query)).forEach((i) => { const k = spot(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
      // Einzelne zuerst, damit keine Zeile unter eine fremde Überschrift rutscht
      list.replaceChildren(...[...groups.values()].sort((a, b) => (a.length > 1) - (b.length > 1)).flatMap((g) => [
        g.length > 1 && h('li', { class: 'al-group muted' }, `${g.length} an derselben Stelle`),
        ...g.map(row),
      ]).filter(Boolean));
      if (!groups.size) list.append(h('li', { class: 'muted al-group' }, 'Kein Treffer.'));
      list.scrollTop = top;
    }

    const setVisible = (it, on) => { unseen[on ? 'delete' : 'add'](it.key); };

    const topfiStatus = () => {
      const tp = SW.state.topfi || {};
      if (demoState() === 'loading') return 'Verbindung wird geprüft …';
      if (demoState() === 'error') return 'Status nicht abrufbar';
      if (tp.status) return tp.status; // „Topfi ausgelastet“, „Kein Overlay mit Topfi verbunden“
      if (tp.configured === false) return 'Topfi ist nicht eingerichtet';
      if (tp.enabled === false) return 'Alerts an Topfi übergeben ist aus';
      if (!tp.lastCheck) return 'Noch nicht geprüft';
      return tp.lastCheck.ok ? 'Widget bereit' : 'Topfi ist nicht verbunden';
    };
    const topfiPicture = () => {
      const m = mediumOf((SW.state.topfi || {}).image);
      return m && !gone(m) && m.kind === 'image' ? h('span', { class: 'al-topfi-pic', style: { '--hue': m.hue ?? 160 }, title: m.name }, icon('image', 24)) : icon('topfi', 28);
    };
    const topfiLook = (r) => h('div', { class: 'al-topfi', style: { left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` } }, topfiPicture(), h('span', {}, h('strong', {}, 'Topfi'), (SW.state.topfi || {}).subtitles !== false && h('small', {}, 'Beispiel-Untertitel')));

    /* Name außerhalb des Rahmens; ohne Platz an der Innenkante der Fläche */
    function tagFor(it, box, hover) {
      const tag = h('span', { class: `al-box-tag${hover ? ' al-hover-tag' : ''}`, dataset: { ev: it.ev || 'chat' }, 'aria-hidden': 'true' }, icon(it.ic, 14), h('span', {}, it.name));
      requestAnimationFrame(() => {
        const sh = stage.clientHeight;
        const above = box.offsetTop - tag.offsetHeight - 2;
        const below = box.offsetTop + box.offsetHeight + 2;
        tag.style.top = `${above >= 0 ? above : below + tag.offsetHeight <= sh ? below : 2}px`;
        tag.style.left = `${clamp(box.offsetLeft, 2, Math.max(2, stage.clientWidth - tag.offsetWidth - 2))}px`;
        tag.style.visibility = 'visible';
      });
      return tag;
    }

    function highlight(it, box) {
      stage.querySelectorAll('.al-hover-tag').forEach((t) => t.remove());
      stage.querySelectorAll('.al-hl').forEach((b) => b.classList.remove('al-hl'));
      if (!box || it.key === selKey) return;
      box.classList.add('al-hl');
      stage.append(tagFor(it, box, true));
    }

    /* Der Umriss unter dem Zeiger: erst die nächste fremde Linie, sonst (außerhalb des Gewählten) die Fläche */
    function outlineAt(e) {
      let best = null;
      let near = e.pointerType === 'touch' ? 14 : 7;
      stage.querySelectorAll('.al-box[aria-pressed="false"]').forEach((box) => {
        const r = box.getBoundingClientRect();
        const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
        const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
        const inner = Math.min(e.clientX - r.left, r.right - e.clientX, e.clientY - r.top, r.bottom - e.clientY);
        const d = dx || dy ? Math.hypot(dx, dy) : inner;
        if (d <= near) { near = d; best = box; }
      });
      return best || (e.target.closest && e.target.closest('.al-box[aria-pressed="false"]'));
    }
    const itemOf = (box) => box && items().find((i) => i.key === box.dataset.key);
    stage.addEventListener('pointermove', (e) => { if (!e.buttons) { const box = outlineAt(e); highlight(itemOf(box), box); } });
    stage.addEventListener('pointerleave', () => highlight());

    const showAll = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { items().filter((i) => i.hidden).forEach((i) => setVisible(i, true)); draw(); } }, 'Alle einblenden');

    function draw() {
      drawCopy();
      showAll.disabled = demoState() === 'conflict' || !items().some((i) => i.hidden);
      const focus = root.contains(document.activeElement) && document.activeElement.dataset.k;
      const vis = shown();
      const sel = current();
      stage.className = `al-scene-stage al-bg-${s.background}`;
      stage.style.aspectRatio = `${s.w} / ${s.h}`;
      stage.style.setProperty('--ratio', s.w / s.h);
      // Alerts spielen nacheinander: gezeichnet wird nur der gewählte, Topfi bleibt immer im Bild
      const groups = new Map();
      (solo ? vis.filter((i) => i.key === selKey) : vis).forEach((i) => { const k = spot(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
      const bgm = s.background === 'image' && (mediumOf(s.bgMedia) || SW.state.media.find((m) => m.kind === 'image' && !gone(m)));
      stage.replaceChildren(
        ...(bgm ? [h('div', { class: 'al-scene-bg', 'aria-hidden': 'true' }, h('span', { class: 'al-medium', style: { '--hue': bgm.hue ?? 160 } }, icon('image', 24), h('b', {}, bgm.name)))] : []),
        ...vis.filter((i) => (solo ? i.key === selKey : !i.alert || i.key === selKey)).map((it) => {
          if (!it.alert) return topfiLook(rectOf(it));
          const p = boxOf(it.alert);
          return h('div', { class: 'al-scene-alert', style: { left: `${p.x}%`, top: `${p.y}%`, width: `${p.w}%`, aspectRatio: String(frameRatio(it.alert)) } }, stageOf(it.alert, valuesFor(it.ev)));
        }),
        ...[...groups.values()].map((group) => {
          const it = group.find((i) => i.key === selKey) || group[0];
          const r = rectOf(it);
          const on = it.key === selKey;
          return h('button', {
            type: 'button', class: 'al-box', dataset: { ev: it.ev || 'chat', k: `box-${it.key}`, spot: spot(it), key: it.key }, 'aria-pressed': String(on),
            'aria-label': `${it.name}, ${it.sub}${group.length > 1 ? `, und ${group.length - 1} weitere an derselben Stelle` : ''}. Ziehen oder mit Pfeiltasten verschieben`,
            style: { left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`, zIndex: on ? 300 : Math.round(200 - area(it) / 100) },
            onpointerdown: (e) => drag(e, it),
            onfocus: () => { if (selKey !== it.key) { selKey = it.key; draw(); } },
            onkeydown: (e) => {
              const step = e.shiftKey ? 5 : 0.5;
              const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
              if (d) { e.preventDefault(); nudge(it, ...d); }
            },
          }, on && ['nw', 'ne', 'se', 'sw'].map((c) => h('span', { class: `al-corner al-at-${c}`, 'aria-hidden': 'true', onpointerdown: (e) => drag(e, it, c) })));
        }));

      const notes = [];
      if (sel && !sel.hidden) {
        const a = rectOf(sel);
        if (a.x < -0.5 || a.y < -0.5 || a.x + a.w > 100.5 || a.y + a.h > 100.5) notes.push(`${sel.name} ist abgeschnitten.`);
        const t = sel.alert && vis.find((i) => !i.alert);
        const b = t && rectOf(t);
        if (b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) notes.push(`${sel.name} liegt teilweise unter Topfi.`);
      }
      hint.replaceChildren(...(notes.length ? [icon('warning', 16), h('span', { title: notes.join(' ') }, notes.join(' '))] : [icon('check', 16), h('span', {}, 'Alles liegt im Format.')]));
      hint.classList.toggle('al-warn', !!notes.length);

      const chosen = sel && stage.querySelector('.al-box[aria-pressed="true"]');
      if (chosen) stage.append(tagFor(sel, chosen));

      formats.replaceChildren(segs('Format', FORMATS.map(([id]) => [id, id === 'own' ? 'Eigene' : id]), s.format, (v) => { const f = FORMATS.find(([id]) => id === v); setFormat(...f); }, 'fmt'));
      const dim = (key, label) => h('label', { class: 'al-dim' }, label, h('input', { type: 'number', min: 200, max: 4096, value: s[key], dataset: { k: `dim-${key}` }, onchange: (e) => { const v = Number(e.target.value); if (!Number.isInteger(v) || v < 200 || v > 4096) { e.target.value = s[key]; return SW.toast('Breite und Höhe der Alert-Box müssen ganze Zahlen von 200 bis 4096 sein.', { icon: 'warning' }); } s[key] = v; sized = true; touch(); } }));
      size.replaceChildren(...(s.format === 'own' ? [dim('w', 'Breite'), dim('h', 'Höhe')] : [h('span', { class: 'muted' }, `${s.w} × ${s.h}`)]));
      const pictures = SW.state.media.filter((m) => m.kind === 'image' && !gone(m));
      const bgPick = h('select', { 'aria-label': 'Bild aus Medien', dataset: { k: 'bg-media' }, onchange: (e) => { s.bgMedia = e.target.value; touch(); } }, pictures.map((m) => h('option', { value: m.id }, m.name)));
      bgPick.value = s.bgMedia || (pictures[0] || {}).id || '';
      background.replaceChildren(segs('Hintergrund der Vorschau', pictures.length ? BACKGROUNDS : BACKGROUNDS.filter((b) => b[0] !== 'image'), s.background, (v) => { s.background = v; touch(); }, 'bg'), s.background === 'image' ? bgPick : '');

      drawList();

      if (sized && !SW.state.dirty.has('scene')) sized = false;
      else SW.saveText('scene', sized ? 'Szenengröße gespeichert.' : null);
      sizeNote.textContent = sized ? 'Szenengröße noch nicht gespeichert' : '';

      if (sel) {
        const p = placement(sel);
        const field = (key, label) => h('label', { class: 'al-dim' }, label, h('input', { type: 'number', step: 0.5, value: r1(p[key]), dataset: { k: `pos-${key}` }, onchange: (e) => { const q = write(sel); q[key] = Number(e.target.value) || 0; limit(sel, q); touch(); } }));
        const a = sel.alert;
        values.replaceChildren(h('h2', { title: sel.name }, sel.name), h('div', { class: 'al-scene-nums' }, field('x', 'X %'), field('y', 'Y %'), field('w', 'Breite %')),
          a ? h('button', { type: 'button', class: 'btn btn-quiet', dataset: { k: 'crop' }, onclick: () => cropAlert(sel) }, 'Rahmen an Inhalt anpassen')
            : h('p', { class: 'muted al-note' }, `${topfiStatus()}. Festes Widget.`));
      } else values.replaceChildren(h('p', { class: 'muted' }, 'Wähle ein Element.'));
      if (focus) { const el = root.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (el && el !== document.activeElement) el.focus({ preventScroll: true }); }
    }

    const head = h('header', { class: 'place-head al-head' }, h('h1', {}, 'Alerts'), tabs('scene'));
    // Adresse und Grund, warum sie fehlt, wie in Verbindung (SW.overlayLink)
    const copyUrl = h('button', { type: 'button', class: 'btn', onclick: () => copyText(SW.overlayLink().url, 'Overlay-URL') }, 'Overlay-URL kopieren');
    const drawCopy = () => { const { problem } = SW.overlayLink(); copyUrl.disabled = !!problem; copyUrl.title = problem; };
    const copies = [h('span', { class: 'al-spacer' }),
      copyUrl,
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => copyText(`${s.w} × ${s.h}`, 'Größe') }, 'Größe kopieren'),
      iconBtn('help', 'Hilfe zur Platzierung', (e) => SW.popover(e.currentTarget, h('ul', { class: 'al-help' }, ['Ziehen platziert ein Element, die Werte rechts setzen es genau.', 'Doppelklick öffnet den Alert-Editor.', 'An den Ecken kannst du skalieren.', 'Beim Ziehen rastet es ein, Alt schaltet das ab.', 'Pfeiltasten: 0,5 %, mit Umschalt 5 %. Alt beim Ziehen: ohne Einrasten.', 'Alt+Klick wechselt zwischen überlappenden Elementen.'].map((x) => h('li', {}, x))), { label: 'Hilfe zur Platzierung' }))];
    if (demoState() === 'empty') { root.replaceChildren(h('div', { class: 'al-scene-page' }, head, stateBox(() => chooser('')))); return; }
    head.append(...copies);
    root.replaceChildren(h('div', { class: 'al-scene-page' }, head,
      conflicted('scene') && h('p', { class: 'al-conflict', role: 'alert' }, icon('warning', 16), 'Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu. Diese Platzierung wurde inzwischen geändert – neu geladen.', h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => ask('scene', 'scene') }, 'Neu laden')),
      h('div', { class: 'al-scene-bar' }, formats, size, background,
        h('button', { type: 'button', class: 'btn', onclick: fitContent }, 'An Inhalt anpassen'),
        showAll,
        sizeNote),
      h('div', { class: 'al-scene' },
        h('div', { class: 'al-scene-wrap' }, stage, hint),
        h('section', { class: 'panel al-scene-side', 'aria-label': 'Elemente in der Szene' }, values,
          h('div', { class: 'al-scene-find' },
            items().length >= MANY && h('input', { type: 'search', 'aria-label': 'In der Szene suchen', placeholder: 'Suchen', oninput: (e) => { query = e.target.value; drawList(); } }),
            h('button', { type: 'button', class: 'al-token', 'aria-pressed': 'false', onclick: (e) => { solo = !solo; e.currentTarget.setAttribute('aria-pressed', String(solo)); draw(); } }, 'Nur diesen zeigen')),
          list))));
    draw();
    // während eines Konflikts sind die Platzierungsfelder gesperrt
    if (demoState() === 'conflict') root.querySelectorAll('.al-scene-values input, .al-scene-values button, .al-formats button, .al-dim input').forEach((el) => { el.disabled = true; });
    const off = SW.on('change', (what) => { if (what === 'state' || (sized && !SW.state.dirty.has('scene'))) draw(); });
    return () => off();
  }

  /* ---------- Editor ---------- */

  let timelineHeight = 0; // 0 = nach Fensterhöhe
  const history = new Map();
  SW.on('change', (what) => { if (what === 'channel-switch') { history.clear(); resolved.clear(); doomed.clear(); } }); // gleiche IDs, anderer Kanal
  let clipboard = null;

  function editor(root, alert, params) {
    let ev = alert.ev; // nur Vorschau, wie heute: ändert den Alert nicht
    alert.layers.forEach((l) => { if ('hidden' in l) { l.off = l.hidden; delete l.hidden; } });
    /* Die Ebene mit der Liste bleibt fest; wird sie gelöscht, gilt das Medium der nächsten Bild-Ebene */
    function pin() {
      if (imageLayers(alert).some((l) => l.id === alert.listLayer)) return;
      const lost = Boolean(alert.listLayer);
      delete alert.listLayer;
      const next = primaryOf(alert);
      if (!next) { if (lost) alert.media = []; return; }
      if (next.mediaId !== undefined) alert.media = next.mediaId ? [next.mediaId] : [];
      delete next.mediaId;
      alert.listLayer = next.id;
    }
    pin();
    if (!history.has(alert.id)) history.set(alert.id, { undo: [], redo: [], tag: '', at: 0 });
    const hist = history.get(alert.id);
    let selId = (alert.layers.find((l) => l.type === 'text') || alert.layers[0] || {}).id;
    let zoom = 0; // 0 = einpassen
    let extreme = false;
    let t = null; // null = Standbild, sonst Zeit in ms
    let raf = 0;
    let loop = false;
    let editing = false;
    let motionTab = 'in';
    let side = 'layer';
    let state = 'normal';
    let step = 0; // gezeigte Alternative
    let layerQuery = '';
    let say = 1; // Länge der Beispielstimme: kurz, mittel, lang
    let tonOn = false; // Vorschauton, im Prototyp stumm
    let folded = null; // Zeitleiste eingeklappt; null = nach Fensterhöhe
    const folds = new Set();
    let guides = [];

    const sel = () => alert.layers.find((l) => l.id === selId);
    const values = () => valuesFor(ev, extreme);

    const snap = () => JSON.stringify(alert);
    function commit(tag = '') {
      const now = performance.now();
      const merge = tag && tag === hist.tag && now - hist.at < 800;
      hist.tag = tag; hist.at = now;
      if (merge) return;
      hist.undo.push(snap());
      if (hist.undo.length > 80) hist.undo.shift();
      hist.redo.length = 0;
    }
    function travel(from, to) {
      if (!from.length) return;
      to.push(snap());
      const old = JSON.parse(from.pop());
      Object.keys(alert).forEach((k) => { if (!(k in old)) delete alert[k]; });
      Object.assign(alert, old);
      hist.tag = '';
      nameInput.value = alert.name;
      evSelect.value = ev;
      changed();
    }
    /* „Wie Medium“: die Dauer folgt dem längsten gewählten Video, in den Grenzen */
    const syncDuration = () => {
      if (alert.durationMode !== 'media') return;
      const min = alert.minMs ?? 3000;
      if (alert.exact) alert.maxMs = 30000; // genaue Dauer: Höchstdauer fest (compose.ts)
      alert.duration = clamp(mediaSeconds() * 1000 || min, min, alert.maxMs ?? 15000);
    };
    const changed = (skip) => { pin(); syncDuration(); SW.changed('alerts'); refresh(skip); drawStatus(); inspector.querySelectorAll('.al-example').forEach((e) => e.update && e.update()); };
    const mutate = (tag, fn, skip) => { commit(tag); fn(); changed(skip); };
    const select = (id) => { selId = id; if (id != null) side = 'layer'; refresh(); };

    /* Gerüst: wird einmal gebaut, die Teile werden getauscht. */
    const nameInput = h('input', { class: 'al-name', 'aria-label': 'Name des Alerts', maxlength: '80', title: alert.name, value: alert.name, 'aria-describedby': 'al-status', oninput: (e) => mutate('name', () => { alert.name = e.target.value; }, 'inspector') });
    const evSelect = h('select', { 'aria-label': 'Ereignis', onchange: (e) => { ev = e.target.value; refresh(); page.dataset.ev = ev; drawEvIcon(); } }, (PREVIEW.includes(ev) ? PREVIEW : [...PREVIEW, ev]).map((k) => h('option', { value: k }, SW.EV[k].label)));
    evSelect.value = ev;
    const evIcon = h('span', { class: 'badge-ev' });
    const drawEvIcon = () => evIcon.replaceChildren(icon(SW.EV[ev].icon, 16));
    const extremeSwitch = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': 'false', 'aria-labelledby': 'al-extreme-label', onclick: () => { extreme = !extreme; extremeSwitch.setAttribute('aria-checked', String(extreme)); drawCanvas(); } });
    const undoBtn = iconBtn('undo', 'Rückgängig (Strg/Cmd+Z)', () => travel(hist.undo, hist.redo));
    const redoBtn = iconBtn('redo', 'Wiederholen (Strg/Cmd+Umschalt+Z)', () => travel(hist.redo, hist.undo));

    const rail = h('nav', { class: 'al-rail', 'aria-label': 'Einfügen' }, Object.entries(TYPES).map(([type, def]) => h('button', { type: 'button', class: 'al-insert', 'aria-label': `${def.label} einfügen`, onclick: () => insert(type) }, icon(def.icon, 20), h('span', {}, type === 'wave' ? 'Stimme' : def.label))),
      h('button', { type: 'button', class: 'al-insert al-blocks-btn', onclick: () => blocks() }, icon('layers', 20), h('span', {}, 'Bausteine')));
    const layersBox = h('section', { class: 'al-layers panel', 'aria-label': 'Ebenen' });
    const canvasHost = h('div', { class: 'al-host' });
    const scroll = h('div', { class: 'al-scroll', onscroll: () => placeToolbar(), onpointerdown: (e) => { if (e.target === scroll) select(null); } }, canvasHost);
    const toolbar = h('div', { class: 'al-toolbar', role: 'toolbar', 'aria-label': 'Ebene bearbeiten' });
    const zoomBar = h('div', { class: 'al-zoom' });
    const note = h('p', { class: 'al-state-note', role: 'status' });
    const stageWrap = h('div', { class: 'al-stagewrap' }, h('div', { class: 'al-toolrow' }, toolbar, zoomBar), scroll, note);
    const inspector = h('div', { class: 'al-inspector', onscroll: () => cue() });
    const sideTabs = h('div', { class: 'al-side-tabs' });
    const statusBar = h('div', { class: 'al-status', role: 'status', id: 'al-status' });
    const sideBox = h('aside', { class: 'al-side panel', 'aria-label': 'Eigenschaften' }, sideTabs, inspector, statusBar);
    function drawStatus() {
      const list = problems(alert);
      validate(alert);
      const main = alert.layers.some((l) => l.role === 'main');
      const dirty = SW.state.dirty && SW.state.dirty.has('alerts');
      nameInput.setAttribute('aria-invalid', String(list.some((p) => p.field === 'name')));
      const testBtn = page.querySelector('.al-bar > .btn-primary');
      testBtn.disabled = !everSaved(alert);
      testBtn.title = testBtn.disabled ? 'Erst speichern, dann testen.' : '';
      if (conflicted(alert.id)) {
        statusBar.className = 'al-status al-bad';
        statusBar.replaceChildren(icon('warning', 14), h('span', {}, 'Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.'), h('button', { type: 'button', class: 'btn btn-quiet', onclick: reload }, 'Neu laden'));
        return;
      }
      const text = list.length ? `${list[0].text}${list.length > 1 ? ` (+${list.length - 1})` : ''}` : !main ? (alert.voice && alert.voice.on && (alert.voice.text || '').trim() ? 'Ohne Haupttext entfällt KI.' : 'Ohne Haupttext entfallen KI und TTS.') : 'Alles in Ordnung.';
      statusBar.className = `al-status${list.length ? ' al-bad' : ''}`;
      const line = h('span', { title: list.map((p) => p.text).join(' ') }, text, dirty ? ' Gespielt wird die gespeicherte Fassung.' : '');
      statusBar.replaceChildren(icon(list.length ? 'warning' : 'check', 14), list.length ? h('button', { type: 'button', class: 'al-link', onclick: () => { if (list[0].layer) { selId = list[0].layer.id; side = 'layer'; } else if (list[0].field === 'name') return nameInput.focus(); else side = 'alert'; refresh(); } }, line) : line);
    }
    /* Nur dieser Alert kommt auf den gespeicherten Stand, andere Entwürfe bleiben */
    function reload() {
      const old = saved.find((a) => a.id === alert.id);
      resolved.add(alert.id);
      if (old) {
        Object.keys(alert).forEach((k) => { if (!(k in old)) delete alert[k]; });
        Object.assign(alert, clone(old));
        hist.undo.length = 0; hist.redo.length = 0;
        nameInput.value = alert.name;
        const bare = (v) => JSON.stringify(v, (k, x) => (['hidden', 'off', 'locked'].includes(k) ? undefined : x)); // Auge und Schloss zählen nicht
        if (bare(SW.state.alerts) === bare(saved)) { SW.state.dirty.delete('alerts'); SW.invalid('alerts', false); }
      }
      pin(); refresh(); drawStatus();
      SW.toast('Aktuelle Version geladen.', { icon: 'check' });
    }
    const cue = () => { inspector.classList.toggle('al-fade', inspector.scrollHeight - inspector.scrollTop - inspector.clientHeight >= 12); };
    const stateBar = h('div', { class: 'al-statebar' });
    const timeline = h('section', { class: 'al-timeline panel', 'aria-label': 'Zeitleiste' });

    let work = null;
    const mview = h('div', { class: 'al-mview' });
    function drawView(v) {
      work.dataset.view = v;
      mview.replaceChildren(segs('Unter der Leinwand', [['props', 'Eigenschaften'], ['layers', 'Einfügen und Ebenen']], v, (next) => { drawView(next); mview.querySelector(`[data-k="mview-${next}"]`).focus(); }, 'mview'));
    }
    const page = h('div', { class: 'al-editor', dataset: { ev: ev } },
      h('header', { class: 'al-bar' },
        h('button', { type: 'button', class: 'btn btn-quiet al-back', 'aria-label': 'Zurück zur Galerie', onclick: () => SW.go('alerts') }, h('span', {}, 'Galerie')),
        evIcon, h('h1', { class: 'sr-only' }, 'Alert bearbeiten'), nameInput,
        h('span', { class: 'al-bar-tools' }, evSelect, h('span', { class: 'al-spacer' }), stateBar,
        h('span', { class: 'al-extreme', title: 'Extremwerte' }, extremeSwitch, h('span', { id: 'al-extreme-label' }, 'Extremwerte')),
        h('span', { class: 'al-spacer' }),
        h('span', { class: 'al-hist' }, undoBtn, redoBtn,
          iconBtn('clock', 'Frühere Stände dieses Alerts', () => SW.go('changes', { kind: 'alert', name: alert.name })))),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => test(alert, ev, chosenMedia()[step]) }, h('span', { class: 'al-cut' }, testLabel()))),
      (work = h('div', { class: 'al-work' }, h('div', { class: 'al-left' }, rail, layersBox), h('div', { class: 'al-mid' }, stageWrap), mview, sideBox, timeline)));
    drawView('props');
    drawEvIcon();
    root.replaceChildren(page);
    const isFolded = () => folded ?? innerHeight < 640;
    work.style.setProperty('--al-tl', `${timelineHeight || (innerHeight <= 800 ? 186 : 222)}px`);

    /* Ebenen anlegen, kopieren, löschen */
    function addLayer(layer) {
      if (!room()) return;
      layer.id = newId(alert.layers, 'l');
      mutate('', () => { alert.layers.push(layer); selId = layer.id; });
    }
    function insert(type) {
      if (type === 'image' && videoLayers(alert).length >= 4) return SW.toast('Höchstens 4 Videos sind erlaubt.', { icon: 'warning' });
      const n = alert.layers.filter((l) => l.type === type).length + 1;
      const size = { text: [50, 14], image: [30, 40], avatar: [14, 24.9], shape: [40, 24], wave: [30, 14] }[type];
      const extra = {
        text: { text: '{name}', size: 8, color: '#ffffff', align: 'left', valign: 'middle', maxLines: 2 },
        image: { radius: 3, fill: '#223a38', mediaId: 0 },
        avatar: { shape: 'circle', radius: 50, fit: 'cover', fill: '#223a38' },
        shape: { shape: 'rounded', radius: 8, fill: '#17181bf0', border: { color: '#e9a23b', width: 0.3 } },
        wave: { style: 'bars', color: '#e9a23b' },
      }[type];
      addLayer(L(0, type, `${TYPES[type].label}${n > 1 ? ` ${n}` : ''}`, r1(50 - size[0] / 2), r1(50 - size[1] / 2), size[0], size[1], { ...extra, ...STILL }));
    }
    const copy = () => { const l = sel(); if (l) { clipboard = clone(l); SW.toast(`„${l.name}“ kopiert`, { icon: 'copy' }); } };
    const paste = (src = clipboard) => {
      if (!src) return;
      const l = clone(src);
      l.name = copyName(l.name, alert.layers.map((x) => x.name));
      l.audio = false;
      if (l.type === 'image') l.mediaId = idsOf(alert, src)[0] || 0;
      if (l.role === 'main') l.role = null;
      l.x = r1(clamp(l.x + 2, 0, 100 - l.w));
      l.y = r1(clamp(l.y + 2, 0, 100 - l.h));
      l.locked = false;
      addLayer(l);
    };
    const del = () => {
      const l = sel();
      if (!l || l.locked) return;
      const i = alert.layers.indexOf(l);
      const list = () => JSON.stringify([alert.listLayer, alert.media]);
      const was = alert.listLayer === l.id ? { listLayer: l.id, media: clone(alert.media || []), ids: alert.layers.map((x) => [x.id, x.mediaId]) } : null;
      mutate('', () => {
        alert.layers.splice(i, 1);
        selId = (alert.layers[i - 1] || alert.layers[0] || {}).id;
      });
      const left = list(); // was das Löschen aus der Liste gemacht hat
      // holt genau diese Ebene zurück, auch nach weiteren Änderungen
      SW.toast(`„${l.name}“ gelöscht`, { icon: 'trash', action: 'Rückgängig', onAction: () => {
        if (!SW.state.alerts.includes(alert) || alert.layers.some((x) => x.id === l.id)) return SW.toast('Lässt sich nicht mehr zurücknehmen, nichts geändert', { icon: 'warning', tone: 'error' });
        if (!room()) return;
        const same = was && list() === left;
        mutate('', () => {
          alert.layers.splice(Math.min(i, alert.layers.length), 0, l); selId = l.id;
          if (same) { // Liste und ursprüngliche Zuordnung kommen mit zurück
            Object.assign(alert, { listLayer: was.listLayer, media: clone(was.media) });
            was.ids.forEach(([id, mediaId]) => { const x = alert.layers.find((y) => y.id === id); if (!x) return; if (mediaId === undefined) delete x.mediaId; else x.mediaId = mediaId; });
          } else if (was) l.mediaId = was.media[0];
        });
        if (was && !same) SW.toast('Ebene ist zurück. Die Medienliste wurde seither geändert und bleibt, wie sie ist.', { icon: 'warning' });
      } });
    };
    const reorder = (dir) => {
      const i = alert.layers.indexOf(sel());
      const j = i + dir;
      if (i < 0 || j < 0 || j >= alert.layers.length) return;
      mutate('', () => { [alert.layers[i], alert.layers[j]] = [alert.layers[j], alert.layers[i]]; renumber(); });
    };
    const toggle = (l, key) => { l[key] = !l[key]; refresh(); }; // Editor-Zustand, nicht gespeichert
    let dragLayer = null;
    const renumber = () => alert.layers.forEach((o, i) => { o.z = i + 1; }); // wie heute: beim Umsortieren wird z neu vergeben
    const toPosition = (l, i) => mutate('', () => { alert.layers.splice(alert.layers.indexOf(l), 1); alert.layers.splice(clamp(i, 0, alert.layers.length), 0, l); renumber(); });
    const room = () => { if (alert.layers.length < 24) return true; SW.toast('Maximal 24 Ebenen sind erlaubt.', { icon: 'warning' }); return false; };
    const align = (l, how) => mutate('', () => {
      if (how === 'left') l.x = 0;
      if (how === 'center-h') l.x = r1(50 - l.w / 2);
      if (how === 'right') l.x = r1(100 - l.w);
      if (how === 'top') l.y = 0;
      if (how === 'center-v') l.y = r1(50 - l.h / 2);
      if (how === 'bottom') l.y = r1(100 - l.h);
    });

    /* Liste */
    const layerList = h('ul', {});
    const layerHead = h('div', { class: 'al-layer-head' });
    layersBox.append(layerHead, layerList);
    const layerSearch = h('input', { type: 'search', 'aria-label': 'Ebenen suchen', placeholder: 'Ebenen suchen', dataset: { k: 'lq' }, oninput: (e) => { layerQuery = e.target.value; drawLayers(); } });
    /* Gewähltes in Sicht holen, ohne die Seite zu bewegen */
    const reveal = (box, el) => {
      if (!el) return;
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight;
    };
    let revealedRow = null;
    let revealedTrack = null;
    /* Doppelklick auf die Zeile: Enter übernimmt, Escape verwirft */
    function rename(l, row) {
      const input = h('input', { type: 'text', class: 'al-rename', 'aria-label': 'Ebenenname', value: l.name, maxlength: 80 });
      let done = false;
      const end = (keep) => { if (done) return; done = true; const v = input.value.trim(); if (keep && v && v !== l.name) mutate('', () => { l.name = v; }); else drawLayers(); };
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); });
      input.addEventListener('blur', () => end(true));
      row.replaceWith(input);
      input.select();
    }
    let lastRow = { id: null, t: 0 };
    function rowClick(l, e) {
      if (e.detail && lastRow.id === l.id && e.timeStamp - lastRow.t < 500) { lastRow = { id: null, t: 0 }; return rename(l, e.currentTarget); }
      lastRow = { id: l.id, t: e.timeStamp };
      select(l.id);
    }
    function drawLayers() {
      const top = layerList.scrollTop;
      const many = alert.layers.length >= MANY;
      layersBox.classList.toggle('al-dense', alert.layers.length > 4);
      if (layerHead.dataset.many !== String(many)) {
        layerHead.dataset.many = String(many);
        layerHead.replaceChildren(h('div', { class: 'panel-head' }, h('h2', {}, 'Ebenen'),
          iconBtn('up', 'Ebene nach vorn', () => reorder(1), { dataset: { k: 'z-up' } }),
          iconBtn('down', 'Ebene nach hinten', () => reorder(-1), { dataset: { k: 'z-down' } })), ...(many ? [layerSearch] : []));
      }
      if (!many) layerQuery = '';
      layerList.replaceChildren(...[...alert.layers].reverse().filter((l) => has(l.name, layerQuery)).map((l) => h('li', { class: l.id === selId ? 'al-on' : '', draggable: 'true',
        ondragstart: (e) => { dragLayer = l; e.dataTransfer.setData('text/plain', l.name); }, ondragover: (e) => e.preventDefault(),
        ondrop: (e) => { e.preventDefault(); if (dragLayer && dragLayer !== l) toPosition(dragLayer, alert.layers.indexOf(l)); dragLayer = null; } },
        h('button', { type: 'button', class: 'al-row', title: l.name, dataset: { k: `row-${l.id}` }, 'aria-pressed': String(l.id === selId), onclick: (e) => rowClick(l, e) }, icon(TYPES[l.type].icon, 18), h('span', {}, l.name, !shownIn(l, state) && h('small', { class: 'muted' }, `nur ${state === 'neutral' ? 'Normal' : 'Neutral'}`)), h('small', { class: 'al-zn mono', title: 'z' }, String(l.z ?? alert.layers.indexOf(l) + 1).padStart(2, '0'))),
        iconBtn(l.off ? 'eye-off' : 'eye', `${l.name} ${l.off ? 'einblenden' : 'ausblenden'}`, () => toggle(l, 'off'), { dataset: { k: `eye-${l.id}` }, class: `icon-btn${l.off ? ' al-active' : ''}` }),
        iconBtn(l.locked ? 'lock' : 'unlock', `${l.name} ${l.locked ? 'entsperren' : 'sperren'}`, () => toggle(l, 'locked'), { dataset: { k: `lock-${l.id}` }, class: `icon-btn${l.locked ? ' al-active' : ''}` }))));
      layerList.scrollTop = top;
      if (revealedRow !== selId && layerList.clientHeight) { reveal(layerList, layerList.querySelector('li.al-on')); revealedRow = selId; }
    }

    /* Leinwand */
    let frameEl = null; // .sw-frame der gezeichneten Bühne
    const overlay = h('div', { class: 'al-overlay' });
    function fit() {
      const w = scroll.clientWidth - 20;
      const hh = scroll.clientHeight - 20;
      const narrow = matchMedia('(max-width: 800px)').matches;
      const base = narrow ? scroll.clientWidth : Math.max(240, Math.min(w, hh * frameRatio(alert)));
      canvasHost.style.width = `${base * (zoom || 1)}px`;
      work.style.setProperty('--al-ratio', frameRatio(alert));
      drawZoom();
      placeToolbar();
    }
    function drawZoom() {
      const step = (d) => { zoom = clamp((zoom || 1) + d, 0.25, 3); fit(); };
      zoomBar.replaceChildren(
        iconBtn('minus', 'Verkleinern', () => step(-0.25)),
        h('button', { type: 'button', class: 'btn btn-quiet', 'aria-pressed': String(!zoom), onclick: () => { zoom = 0; fit(); } }, zoom ? `${Math.round(zoom * 100)} %` : 'Einpassen'),
        iconBtn('plus', 'Vergrößern', () => step(0.25)),
        iconBtn('help', 'Hilfe zur Leinwand', (e) => SW.popover(e.currentTarget, h('ul', { class: 'al-help' }, [
          'Ziehen verschiebt. Bei Bild und Video halten die Ecken das Verhältnis, Umschalt löst es.',
          'Bei allen anderen Ebenen hält Umschalt das Verhältnis.',
          'Alt: ohne Einrasten.',
          'Pfeiltasten: 0,5 %, mit Umschalt 5 %.',
          'Strg/Cmd+Z, mit Umschalt wiederholen. Strg/Cmd+C, V, D. Entf löscht.',
        ].map((x) => h('li', {}, x))), { label: 'Hilfe zur Leinwand' })));
    }
    const layerNode = (l) => canvasHost.querySelector(`[data-layer="${CSS.escape(String(l.id))}"]`);

    /* Abspielen: SW.stage kennt Start und Ende nicht, die Bewegungen werden je Ebene verschoben. */
    function seek() { SW.seek(canvasHost.querySelector('.sw-stage'), t); }

    const chosenMedia = () => (alert.media || []).map((id) => mediumOf(id) || { id, name: 'Unbekannte Datei', kind: 'image', missing: true });
    // die größte sichtbare Bild-Ebene zeigt das Medium
    const mediaLayer = () => primaryOf(alert);
    const listOwner = () => ((alert.media || []).length > 1 ? primaryOf(alert) : null);
    function showMedium() {
      const p = mediaLayer();
      imageLayers(alert).forEach((l) => paintMedium(l, l === p ? chosenMedia()[step] : mediumOf(idsOf(alert, l)[0])));
    }
    function paintMedium(l, m) {
      const el = m && l && frameEl.querySelector(`[data-layer="${CSS.escape(String(l.id))}"]`);
      if (!el) return;
      el.style.overflow = 'hidden';
      if (gone(m)) { el.replaceChildren(h('span', { class: 'al-medium al-lost' }, icon('warning', 24), h('b', {}, 'Medium fehlt'))); return; }
      const wide = ratioOf(m) > boxRatio(l);
      const cover = (l.fit || 'contain') === 'cover';
      el.replaceChildren(h('span', { class: 'al-medium', style: { aspectRatio: ratioOf(m), '--hue': m.hue ?? 160, [wide === cover ? 'height' : 'width']: '100%' } }, icon(m.kind === 'video' ? 'video' : 'image', 24), h('b', {}, m.name)));
    }

    function drawCanvas() {
      if (editing) return;
      const focus = canvasHost.contains(document.activeElement) && document.activeElement.dataset.k;
      const playback = t != null;
      const stage = stageOf(alert, values(), { play: playback, state, voiceMs: timing().end, editor: true });
      stage.style.aspectRatio = String(frameRatio(alert));
      frameEl = stage.querySelector('.sw-frame');
      showMedium();
      // Hintergrund der Vorschau wie in der Szene; beim Bild der Ausschnitt an der Stelle des Alerts
      const scn = sceneData();
      const back = frameEl.querySelector('.sw-backdrop');
      if (back) {
        const box = alert.box || { x: 0, y: 0, w: 100 };
        const bh = (box.w * scn.w) / frameRatio(alert) / scn.h;
        const place = scn.background === 'image' && alert.box ? { width: `${10000 / box.w}%`, height: `${10000 / bh}%`, left: `${(-box.x * 100) / box.w}%`, top: `${(-box.y * 100) / bh}%` } : { inset: '0' };
        frameEl.style.overflow = 'hidden';
        back.replaceWith(h('div', { class: `al-bg-${scn.background}`, 'aria-hidden': 'true', style: { position: 'absolute', ...place } }));
      }
      stage.removeAttribute('role');
      stage.setAttribute('aria-label', 'Leinwand');
      overlay.replaceChildren();
      canvasHost.replaceChildren(stage, overlay);
      canvasHost.classList.toggle('al-playing', playback);
      if (playback) { seek(); placeToolbar(); return; }
      frameEl.addEventListener('pointerdown', (e) => { if (!e.target.closest('[data-layer]')) select(null); });
      frameEl.querySelectorAll('[data-layer]').forEach((el) => {
        const l = alert.layers.find((o) => String(o.id) === el.dataset.layer);
        el.tabIndex = 0;
        el.dataset.k = `cv-${l.id}`;
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', `${TYPES[l.type].label} ${l.name}${l.locked ? ', gesperrt' : ''}`);
        el.addEventListener('pointerdown', (e) => startMove(e, l));
        el.addEventListener('focus', () => { if (selId !== l.id) select(l.id); });
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !editing) { e.preventDefault(); editText(l); } });
      });
      const l = sel();
      const at = (o) => ({ left: `${o.x}%`, top: `${o.y}%`, width: `${o.w}%`, height: `${o.h}%` });
      if (l) {
        overlay.append(h('div', { class: `al-sel${l.locked ? ' al-locked' : ''}${l.off ? ' al-ghost' : ''}`, style: at(l) },
          !l.locked && !l.off && ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => h('span', { class: `al-handle al-h-${d}`, 'aria-hidden': 'true', onpointerdown: (e) => startResize(e, l, d) }))));
      }
      guides.forEach((g) => overlay.append(h('div', { class: `al-guide al-guide-${g.axis}`, style: g.axis === 'x' ? { left: `${g.at}%` } : { top: `${g.at}%` } })));
      if (extreme) alert.layers.filter((o) => o.type === 'text' && !o.off).forEach((o) => {
        const el = layerNode(o);
        if (!el) return;
        const span = el.firstChild;
        if (span.offsetHeight > el.clientHeight + 2 || span.scrollWidth > el.clientWidth + 2 || span.scrollHeight > span.clientHeight + 4) {
          overlay.append(h('div', { class: 'al-over', style: at(o) }, h('span', { class: 'al-over-tag' }, icon('warning', 12), `${o.name}: passt nicht`)));
        }
      });
      if (focus) { const el = canvasHost.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (el) el.focus({ preventScroll: true }); }
      placeToolbar();
    }

    /* Einrasten an Rahmen und anderen Ebenen */
    function targets(l, axis) {
      const [p, s] = axis === 'x' ? ['x', 'w'] : ['y', 'h'];
      return [0, 50, 100, ...alert.layers.filter((o) => o !== l && !o.off).flatMap((o) => [o[p], o[p] + o[s] / 2, o[p] + o[s]])];
    }
    let noSnap = false;
    function snapTo(l, axis, points) {
      if (noSnap) return 0;
      const limit = 1; // 1 %, wie editor.ts snapGeometry
      let best = null;
      for (const pt of points) for (const tg of targets(l, axis)) {
        const d = tg - pt;
        if (Math.abs(d) <= limit && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: tg };
      }
      if (best) guides.push({ axis, at: best.at });
      return best ? best.d : 0;
    }

    function pointerDrag(e, onMove, onClick) {
      const rect = canvasHost.getBoundingClientRect();
      const sx = e.clientX;
      const sy = e.clientY;
      let moved = false;
      const move = (m) => {
        if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < 3) return;
        if (!moved) { commit(); moved = true; }
        guides = [];
        noSnap = m.altKey;
        onMove(((m.clientX - sx) / rect.width) * 100, ((m.clientY - sy) / rect.height) * 100, m);
        toolbar.hidden = true;
        drawCanvas();
        drawGeometry();
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        removeEventListener('pointercancel', up);
        guides = [];
        if (moved) return changed();
        drawCanvas();
        if (onClick) onClick();
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
      addEventListener('pointercancel', up);
    }

    // Doppelklick selbst zählen: der erste Klick zeichnet die Ebene neu, ein dblclick käme nie an
    let lastDown = { id: null, t: 0 };
    function startMove(e, l) {
      if (editing || e.button > 0) return;
      e.preventDefault();
      const twice = lastDown.id === l.id && e.timeStamp - lastDown.t < 500;
      lastDown = { id: twice ? null : l.id, t: e.timeStamp };
      if (selId !== l.id) select(l.id);
      const el = layerNode(l);
      if (el) el.focus({ preventScroll: true });
      if (l.locked) return;
      const o = { ...l };
      pointerDrag(e, (dx, dy) => {
        let x = o.x + dx;
        let y = o.y + dy;
        x += snapTo(l, 'x', [x, x + o.w / 2, x + o.w]);
        y += snapTo(l, 'y', [y, y + o.h / 2, y + o.h]);
        l.x = r1(clamp(x, -50, 150));
        l.y = r1(clamp(y, -50, 150));
      }, twice ? () => editText(l) : null);
    }

    function startResize(e, l, d) {
      e.preventDefault();
      e.stopPropagation();
      const o = { ...l };
      pointerDrag(e, (dx, dy, m) => {
        let left = o.x;
        let right = o.x + o.w;
        let top = o.y;
        let bottom = o.y + o.h;
        if (d.includes('w')) { left += dx; left += snapTo(l, 'x', [left]); left = clamp(left, -50, right - 3); }
        if (d.includes('e')) { right += dx; right += snapTo(l, 'x', [right]); right = clamp(right, left + 3, left + 150); }
        if (d.includes('n')) { top += dy; top += snapTo(l, 'y', [top]); top = clamp(top, -50, bottom - 3); }
        if (d.includes('s')) { bottom += dy; bottom += snapTo(l, 'y', [bottom]); bottom = clamp(bottom, top + 3, top + 150); }
        // Ecken halten bei Bild/Video das Verhältnis (Umschalt löst es), sonst hält Umschalt es
        const keep = l.type === 'image' ? (d.length === 2 ? !m.shiftKey : m.shiftKey) : m.shiftKey || l.type === 'avatar' || l.shape === 'circle';
        if (keep) {
          if (d === 'n' || d === 's') right = left + ((bottom - top) * o.w) / o.h;
          else if (d.includes('n')) top = bottom - ((right - left) * o.h) / o.w;
          else bottom = top + ((right - left) * o.h) / o.w;
        }
        Object.assign(l, { x: r1(left), y: r1(top), w: r1(right - left), h: r1(bottom - top) });
      });
    }

    function editText(l) {
      if (l.type !== 'text' || l.locked || t != null) return;
      select(l.id);
      const el = layerNode(l);
      if (!el) return;
      editing = true;
      toolbar.hidden = true;
      const span = h('span', { class: 'al-editing', contenteditable: 'true', role: 'textbox', 'aria-label': 'Text bearbeiten' }, l.text);
      el.replaceChildren(span);
      let cancelled = false;
      span.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { cancelled = true; span.blur(); }
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); span.blur(); }
      });
      span.addEventListener('pointerdown', (e) => e.stopPropagation());
      span.addEventListener('blur', () => {
        editing = false;
        const text = span.innerText.trim();
        if (!cancelled && text !== l.text) mutate('', () => { l.text = text; });
        else refresh();
      });
      span.focus();
      getSelection().selectAllChildren(span);
    }

    /* Kontextleiste: feste Zeile über der Leinwand, nie auf dem Alert. */
    function placeToolbar() {
      toolbar.hidden = t != null || editing;
    }

    function drawToolbar() {
      if (document.querySelector('.sw-pop')) return;
      const l = sel();
      if (!l) { toolbar.replaceChildren(h('p', { class: 'muted' }, 'Ebene anklicken, um sie zu bearbeiten.')); return; }
      const colorKey = l.type === 'shape' || l.type === 'avatar' ? 'fill' : 'color';
      const pop = (anchor, label, node) => SW.popover(anchor, node, { label });
      const kids = [
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Am Rahmen ausrichten', title: 'Am Rahmen ausrichten', dataset: { k: 'tb-align' }, onclick: (e) => {
          let close = () => {};
          close = pop(e.currentTarget, 'Am Rahmen ausrichten', h('div', { class: 'al-align' }, [['left', 'Links'], ['center-h', 'Horizontal mittig'], ['right', 'Rechts'], ['top', 'Oben'], ['center-v', 'Vertikal mittig'], ['bottom', 'Unten']].map(([k, label]) => iconBtn(`align-${k}`, label, () => { close(); align(l, k); }))));
        } }, icon('align-center-h', 18)),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Farbe wählen', title: 'Farbe', dataset: { k: 'tb-color' }, onclick: (e) => {
          let close = () => {};
          close = pop(e.currentTarget, 'Farbe', swatches(l[colorKey], (c) => { close(); mutate('', () => { l[colorKey] = c; }); }, { none: colorKey === 'fill' }));
        } }, h('span', { class: 'al-dot', style: { '--c': l[colorKey] || 'transparent' } })),
      ];
      if (l.type === 'text') kids.push(h('span', { class: 'al-stepper' },
        iconBtn('minus', 'Schrift kleiner', () => mutate('size', () => { l.size = r1(Math.max(1, l.size - 0.5)); }), { dataset: { k: 'tb-smaller' } }),
        h('span', { class: 'mono', 'aria-label': 'Schriftgröße' }, SW.num(l.size)),
        iconBtn('plus', 'Schrift größer', () => mutate('size', () => { l.size = r1(Math.min(50, l.size + 0.5)); }), { dataset: { k: 'tb-bigger' } })));
      else kids.push(h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Eckenrundung', title: 'Eckenrundung', dataset: { k: 'tb-radius' }, onclick: (e) => pop(e.currentTarget, 'Eckenrundung', slider('Eckenrundung', l.radius || 0, 0, 50, 0.5, (v) => mutate('radius', () => { l.radius = v; }), 'pop-radius')) }, h('span', { class: 'al-corner' })));
      kids.push(
        iconBtn(l.off ? 'eye-off' : 'eye', l.off ? 'Einblenden' : 'Ausblenden', () => toggle(l, 'off'), { dataset: { k: 'tb-eye' } }),
        iconBtn(l.locked ? 'lock' : 'unlock', l.locked ? 'Entsperren' : 'Sperren', () => toggle(l, 'locked'), { dataset: { k: 'tb-lock' } }),
        h('button', { type: 'button', class: 'btn btn-quiet', dataset: { k: 'tb-motion' }, onclick: () => {
          if (side !== 'layer') { side = 'layer'; drawInspector(); }
          const sec = inspector.querySelector('.al-motion');
          if (sec) { sec.scrollIntoView({ block: 'nearest' }); const b = sec.querySelector('.al-kind[aria-pressed="true"]') || sec.querySelector('.al-kind'); b.focus(); }
        } }, 'Bewegung'));
      kids.push(h('span', { class: 'al-sel-tag al-tab', title: l.name }, h('span', { class: 'al-cut' }, l.name), h('span', {}, `${SW.num(l.w)} × ${SW.num(l.h)} %`)));
      toolbar.replaceChildren(...kids);
    }

    /* Rechte Seite */
    function slider(label, value, min, max, step, set, key) {
      const pct = (v) => `${clamp(((v - min) / (max - min)) * 100, 0, 100)}%`;
      /* Grenzen aus src/shared/compose.ts und effects.ts: der Regler deckt sie ab, das Feld zeigt sie */
      const range = h('input', { type: 'range', class: 'range', min, max, step, value, style: { '--p': pct(value) }, 'aria-label': label, dataset: { k: key }, oninput: (e) => { const v = Number(e.target.value); e.target.style.setProperty('--p', pct(v)); num.value = v; set(v); } });
      const num = h('input', { type: 'number', min, max, step: 'any', value, 'aria-label': `${label}, ${min} bis ${max}`, title: `${min} bis ${max}`, dataset: { k: `${key}-n` }, onchange: (e) => { if (e.target.value === '') return; const v = clamp(Number(e.target.value), min, max); e.target.value = v; range.value = v; range.style.setProperty('--p', pct(v)); set(v); } });
      return h('div', { class: 'field al-slider' }, h('span', {}, label, num), range);
    }

    function numberField(l, key, label) {
      const min = key === 'w' || key === 'h' ? 0.1 : -50; // Grenzen aus src/shared/compose.ts
      const set = (v) => { l[key] = r1(clamp(v, min, 150)); };
      const input = h('input', { type: 'number', step: 'any', min, max: 150, value: l[key], dataset: { k: `geo-${key}`, geo: key }, disabled: l.locked, onchange: (e) => mutate('', () => set(Number(e.target.value) || 0)) });
      const scrub = h('span', { class: 'al-scrub', title: `${label}: ziehen ändert den Wert`, onpointerdown: (e) => {
        if (l.locked) return;
        e.preventDefault();
        const sx = e.clientX;
        const v0 = l[key];
        commit();
        const move = (m) => { set(v0 + (m.clientX - sx) / 4); input.value = l[key]; drawCanvas(); };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); changed(); };
        addEventListener('pointermove', move);
        addEventListener('pointerup', up);
      } }, key);
      input.setAttribute('aria-label', `${label} in Prozent`);
      return h('span', { class: 'al-num' }, scrub, input);
    }
    const drawGeometry = () => { const l = sel(); if (l) inspector.querySelectorAll('[data-geo]').forEach((i) => { i.value = l[i.dataset.geo]; }); };

    function shadowFields(l) {
      const s0 = { color: '#17181bcc', blur: 1.2, dx: 0, dy: 0.2, ...(typeof l.shadow === 'object' ? l.shadow : {}) };
      const set = (k, v) => typed(`sh-${k}`, () => { l.shadow = { ...s0, ...l.shadow, [k]: v }; });
      return [h('h3', {}, 'Schattenfarbe'), swatches(s0.color, (c) => redraw('', () => { l.shadow = { ...s0, color: c }; }), { key: 'shc', label: 'Schattenfarbe' }),
        slider('Unschärfe (% der Höhe)', s0.blur, 0, 20, 0.1, (v) => set('blur', v), 'shb'),
        slider('Versatz X (% der Breite)', s0.dx, -20, 20, 0.1, (v) => set('dx', v), 'shx'),
        slider('Versatz Y (% der Höhe)', s0.dy, -20, 20, 0.1, (v) => set('dy', v), 'shy')];
    }

    /* Bewegung: Art, Richtung, Verzögerung und Dauer in ms (zusammen höchstens 5000) */
    function motionSection(l) {
      const which = motionTab;
      const m = l[which] || { kind: 'none' };
      const cur = String(m.kind || 'none').startsWith('slide') ? 'slide' : m.kind || 'none';
      const patch = (p) => { l[which] = { delay: 0, dur: which === 'in' ? 500 : 400, ...l[which], ...p }; };
      const ms = (key, label) => h('label', { class: 'al-dim' }, label, h('input', { type: 'number', min: 0, max: 5000, step: 50, value: m[key] || 0, dataset: { k: `m-${key}` }, onchange: (e) => redraw('', () => { const other = (l[which] || {})[key === 'dur' ? 'delay' : 'dur'] || 0; patch({ [key]: clamp(Math.round(Number(e.target.value) || 0), 0, 5000 - other) }); }) }));
      return h('section', { class: 'al-sec al-motion' },
        h('h3', {}, 'Bewegung'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Eingang oder Ausgang' }, [['in', 'Eingang'], ['out', 'Ausgang']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(which === k), dataset: { k: `m-${k}` }, onclick: () => { motionTab = k; drawInspector(); inspector.querySelector(`[data-k="m-${k}"]`).focus(); } }, label))),
        h('div', { class: 'al-kinds' }, KINDS.map(([kind, label]) => {
          const dot = h('i', {}, kind === 'none' ? icon('none', 16) : null);
          const real = kind === 'slide' ? 'slide-left' : kind;
          const run = () => demo(dot, real);
          return h('button', { type: 'button', class: 'al-kind', 'aria-pressed': String(cur === kind), dataset: { k: `kind-${kind}` }, onpointerenter: run, onfocus: run, onclick: () => { run(); redraw('', () => patch({ kind: kind === 'slide' ? (cur === 'slide' ? m.kind : 'slide-left') : kind })); } }, h('span', { class: 'al-kind-view' }, dot), h('span', {}, label));
        })),
        cur === 'slide' && [h('span', { class: 'al-note muted' }, 'Richtung'), segs('Richtung', [['slide-left', 'Links'], ['slide-right', 'Rechts'], ['slide-down', 'Oben'], ['slide-up', 'Unten']], m.kind, (v) => redraw('', () => patch({ kind: v })), 'mdir')],
        h('div', { class: 'al-ms' }, ms('delay', 'Verzögerung (ms)'), ms('dur', 'Dauer (ms)')));
    }

    function drawInspector() {
      sideTabs.replaceChildren(segs('Bereich', [['layer', 'Ebene'], ['alert', 'Alert']], side, (v) => { side = v; drawInspector(); inspector.scrollTop = 0; sideTabs.querySelector(`[data-k="side-${v}"]`).focus(); }, 'side'));
      inspector.replaceChildren(...(side === 'alert' ? alertPanel() : layerPanel()).filter(Boolean));
      drawStatus();
      cue();
    }

    const redraw = (tag, fn) => { mutate(tag, fn, 'inspector'); drawInspector(); };
    const typed = (tag, fn) => mutate(tag, fn, 'inspector');
    const PH_LABEL = { name: 'Name', amount: 'Anzahl', message: 'Nachricht', event: 'Ereignis', channel: 'Kanal', ai: 'KI-Text', viewers: 'Zuschauer', category: 'Kategorie' };
    const chipsFor = (area, apply) => h('div', { class: 'al-chips', role: 'group', 'aria-label': 'Platzhalter einfügen' }, h('span', { class: 'muted al-lead', 'aria-hidden': 'true' }, 'Einfügen'), tokensFor(ev).map((token) => h('button', { type: 'button', class: 'al-token', title: `{${token}}`, onclick: () => {
      area.setRangeText(`{${token}}`, area.selectionStart, area.selectionEnd, 'end');
      area.focus();
      apply(area.value);
    } }, PH_LABEL[token] || `{${token}}`)));
    const area = (value, key, label, oninput) => { const el = h('textarea', { rows: 3, 'aria-label': label, dataset: { k: key }, oninput: (e) => oninput(e.target.value) }); el.value = value || ''; return el; };
    const thumb = (m) => h('span', { class: 'al-thumb', style: { '--hue': m.hue ?? 160 } }, icon(m.kind === 'video' ? 'video' : 'image', 20));

    function mediaSeconds() {
      const chosen = (alert.media || []).map((id) => SW.state.media.find((m) => m.id === id)).filter((m) => m && m.seconds);
      return chosen.length ? Math.max(...chosen.map(secsOf)) : 0;
    }

    /* A-39: zeigt den Text mit Beispielwerten */
    function example(main, ai) {
      const sm = SW.EV[ev].sample;
      const channel = ((SW.state.channels || []).find((c) => c.id === SW.state.channel) || {}).name || 'Kanal';
      const values = { name: sm.user, amount: sm.amount, viewers: sm.amount, message: sm.text || 'Viele Grüße aus dem Chat!', event: SW.EV[ev].label, channel, ai: 'Schön, dass du da bist!', tier: 1, previous_tier: 1, upgrade_kind: 'prime', months: 3, duration_months: 3, streak: 2, total: sm.amount, total_gifted: 20, reward: 'Wasser trinken', cost: 500, type: 'combo', level: 2, goal: 100, progress: 40, count: sm.amount, category: 'Just Chatting', command: '!hallo', args: 'Welt' };
      const fill = (text) => String(text).replace(/\{(\w+)\}/g, (all, k) => values[k] ?? all);
      const line = h('p', { class: 'al-note al-example' });
      const show = () => line.replaceChildren(h('span', {}, `Beispiel: ${fill(main.text)}`), ai ? h('span', {}, `Mit KI (Beispiel): ${fill('{name}, was für ein Auftritt! Willkommen.')}`) : '');
      show();
      line.update = show;
      return line;
    }

    const fieldError = (field, layer) => {
      const hit = problems(alert).filter((p) => p.field === field && (!layer || p.layer === layer));
      return hit.length > 0 && h('p', { class: 'al-err', role: 'alert' }, icon('warning', 14), h('span', {}, [...new Set(hit.map((p) => p.text))].join(' ')));
    };

    function voicePick(voice, setVoice) {
      const options = voices(voice.id).map(([v, t]) => [v, t.replace('Deutsch · Neural2 ', '')]);
      return h('div', { class: 'al-voice' }, h('span', { class: 'muted al-note' }, 'Stimme (Deutsch, Neural2)'), pick('Stimme', options, voice.id || '', (v) => redraw('', setVoice({ id: v })), 'voice-id'));
    }

    const fixed = (on, el) => { if (on) el.querySelectorAll('input, [role="switch"]').forEach((i) => { i.disabled = true; }); return el; };

    /* Selten Gebrauchtes hinter „Mehr“; die Marke zeigt Abweichungen vom Standard. */
    function fold(key, label, changedFromDefault, ...kids) {
      return h('details', { class: 'al-fold', open: folds.has(key), ontoggle: (e) => { if (e.target.open) folds.add(key); else folds.delete(key); cue(); } },
        h('summary', { dataset: { k: `fold-${key}` } }, h('span', {}, label), changedFromDefault && h('em', {}, 'geändert')),
        h('div', { class: 'al-sec' }, kids));
    }

    function mediaDialog(onlyReplace, layer = mediaLayer()) {
      const owner = listOwner();
      const single = Boolean(owner && layer && owner !== layer);
      const lib = SW.state.media.filter((m) => m.kind !== 'sound' && !gone(m));
      const view = { q: '', kind: '', sort: 'name', own: '', bad: false };
      const left = new Set();
      const right = new Set();
      const anchor = {};
      let dragged = null;
      const chosen = () => (layer ? idsOf(alert, layer) : alert.media || []).slice();
      /* wie heute (media-selection.ts): wird die Ebene zum Video, bekommt sie Ton, wenn sonst keines welchen hat; ohne Video entfallen Ton und Wiederholen */
      const retype = (before) => {
        const now = videoLayers(alert);
        imageLayers(alert).forEach((l) => {
          if (now.includes(l) === before.includes(l)) return;
          if (now.includes(l)) Object.assign(l, { audio: !alert.layers.some((o) => o !== l && o.audio), loop: false });
          else { delete l.audio; delete l.loop; }
        });
      };
      const write = (ids) => { mutate('', () => { const p = mediaLayer(); const before = videoLayers(alert); if (layer && p !== layer) { if (ids.length < 2) { layer.mediaId = ids[0] || 0; return retype(before); } if (p) p.mediaId = (alert.media || [])[0] || 0; alert.listLayer = layer.id; delete layer.mediaId; } if (ids.length > 1 && (alert.media || []).length < 2 && alert.durationMode === 'media') Object.assign(alert, { exact: true, minMs: 6000, maxMs: 30000 }); alert.media = ids; retype(before); }); step = Math.min(step, Math.max(0, (alert.media || []).length - 1)); drawStateBar(); drawCanvas(); draw(); };
      if (onlyReplace) chosen().filter((id) => gone(mediumOf(id))).forEach((id) => right.add(id));
      const libList = h('ul', { class: 'al-mlist', 'aria-label': 'Bibliothek' });
      const selList = h('ul', { class: 'al-mlist', 'aria-label': 'Gewählte Medien' });
      const libCount = h('span', { class: 'muted', role: 'status' });
      const selCount = h('h3', {});
      const addBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { const add = [...left]; left.clear(); const dead = [...right].filter((id) => gone(mediumOf(id))); right.clear(); write(single ? add.slice(0, 1) : [...chosen().filter((id) => !dead.includes(id)), ...add].slice(0, 100)); } });
      const delBtn = h('button', { type: 'button', class: 'btn', onclick: () => { const keep = chosen().filter((id) => !right.has(id)); right.clear(); write(keep); } });
      const libVisible = () => {
        const taken = new Set(chosen());
        const list = lib.filter((m) => !taken.has(m.id) && (!view.kind || m.kind === view.kind) && has(m.name, view.q));
        return list.sort((a, b) => (view.sort === 'name' ? a.name.localeCompare(b.name, 'de') : view.sort === 'len' ? (secsOf(b) || 0) - (secsOf(a) || 0) : (b.size || 0) - (a.size || 0)));
      };
      /* Klick wählt, Umschalt wählt den Bereich */
      const toggle = (set, ids, id, shift, side) => {
        const from = ids.indexOf(anchor[side]);
        const to = ids.indexOf(id);
        const on = !set.has(id);
        if (single && side === 'lib') set.clear();
        (shift && from >= 0 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id]).forEach((x) => (on ? set.add(x) : set.delete(x)));
        anchor[side] = id;
        draw();
      };
      const troubled = (m) => gone(m) || Boolean(mediaLayer() && fitsBadly(m, mediaLayer()));
      /* Alle angehakten einen Platz weiter, ihre Reihenfolge untereinander bleibt */
      const shift = (dir) => {
        const ids = chosen();
        const at = ids.map((_, i) => i);
        if (dir > 0) at.reverse();
        at.forEach((i) => { const j = i + dir; if (right.has(ids[i]) && j >= 0 && j < ids.length && !right.has(ids[j])) [ids[i], ids[j]] = [ids[j], ids[i]]; });
        write(ids);
      };
      const upBtn = h('button', { type: 'button', class: 'btn btn-quiet', dataset: { k: 'bulk-up' }, onclick: () => shift(-1) }, 'Nach oben');
      const downBtn = h('button', { type: 'button', class: 'btn btn-quiet', dataset: { k: 'bulk-down' }, onclick: () => shift(1) }, 'Nach unten');
      const badChip = h('button', { type: 'button', class: 'al-token al-badonly', dataset: { k: 'bad-only' }, onclick: () => { view.bad = !view.bad; draw(); } });
      const move = (id, to) => { const ids = chosen(); const from = ids.indexOf(id); if (to < 0 || to >= ids.length || from === to) return; ids.splice(to, 0, ...ids.splice(from, 1)); write(ids); };
      const entry = (m, set, ids, side, extra, props = {}) => h('li', { class: `${set.has(m.id) ? 'al-on' : ''}${gone(m) ? ' al-lost' : ''}`, ...props },
        h('button', { type: 'button', class: 'al-mrow', title: m.name, 'aria-pressed': String(set.has(m.id)), dataset: { k: `${side}-${m.id}` }, onclick: (e) => toggle(set, ids, m.id, e.shiftKey, side) },
          h('span', { class: 'al-tick' }, set.has(m.id) && icon('check', 14)), thumb(m), h('span', { class: 'al-mname' }, m.name),
          gone(m) ? h('small', { class: 'al-badfit' }, icon('warning', 14), 'wurde gelöscht, abwählen zum Entfernen') : h('small', { class: 'muted' }, m.seconds ? (secsOf(m) > 30 ? `${SW.num(secsOf(m))} s, wird nach 30 s abgeschnitten` : `${SW.num(secsOf(m))} s`) : m.kind === 'video' ? `Länge unbekannt, läuft ${SW.num((alert.minMs ?? 6000) / 1000)} s` : 'Bild'),
          !gone(m) && mediaLayer() && fitsBadly(m, mediaLayer()) && h('span', { class: 'al-badfit', title: 'Seitenverhältnis passt schlecht zur Bild-Ebene' }, icon('warning', 14), h('span', { class: 'sr-only' }, 'passt schlecht'))),
        extra);
      function draw() {
        const focus = body.contains(document.activeElement) && document.activeElement.dataset.k;
        const tops = [libList.scrollTop, selList.scrollTop];
        const vis = libVisible();
        const sel = chosen();
        [...left].forEach((id) => { if (sel.includes(id)) left.delete(id); });
        const libIds = vis.map((m) => m.id);
        const picked = sel.map((id) => mediumOf(id) || { id, name: 'Unbekannte Datei', kind: 'image', missing: true });
        chunked(libList, vis, (m) => entry(m, left, libIds, 'lib'));
        const trouble = picked.filter(troubled).length;
        if (!trouble) view.bad = false;
        badChip.hidden = !trouble;
        badChip.setAttribute('aria-pressed', String(view.bad));
        badChip.replaceChildren(icon('warning', 14), `${trouble} mit Problem`);
        const listed = picked.filter((m) => has(m.name, view.own) && (!view.bad || troubled(m)));
        chunked(selList, listed, (m) => entry(m, right, listed.map((x) => x.id), 'sel', [
          layer === mediaLayer() && !gone(m) && iconBtn('play', `${m.name} in der Vorschau zeigen (schließt die Auswahl)`, (e) => { step = sel.indexOf(m.id); closeDialog(e.currentTarget); drawStateBar(); drawCanvas(); }),
          iconBtn('up', `${m.name} nach oben`, () => move(m.id, sel.indexOf(m.id) - 1), { dataset: { k: `up-${m.id}` } }),
          iconBtn('down', `${m.name} nach unten`, () => move(m.id, sel.indexOf(m.id) + 1), { dataset: { k: `down-${m.id}` } }),
          iconBtn('close', `${m.name} entfernen`, () => { right.delete(m.id); write(sel.filter((x) => x !== m.id)); }),
          m.kind === 'video' && !gone(m) && iconBtn('edit', `${m.name} zuschneiden (in der Mediathek, gilt für das Medium)`, () => (SW.trimDialog ? SW.trimDialog(m.id, draw) : SW.go('material', { tab: 'medien' }))),
        ], { draggable: 'true', ondragstart: (e) => { dragged = m.id; e.dataTransfer.setData('text/plain', m.name); }, ondragover: (e) => e.preventDefault(), ondrop: (e) => { e.preventDefault(); if (dragged != null) move(dragged, sel.indexOf(m.id)); dragged = null; } }));
        if (!vis.length) libList.append(h('li', { class: 'muted al-empty' }, lib.length ? 'Keine passenden Medien.' : 'Noch keine Videos oder Bilder hochgeladen.'));
        if (sel.length && !listed.length) selList.append(h('li', { class: 'muted al-empty' }, 'Keine passenden Medien.'));
        if (!sel.length) selList.append(h('li', { class: 'muted al-empty' }, 'Noch nichts gewählt. Wähle links aus und füge hinzu.'));
        libCount.textContent = `${vis.length} frei`;
        selCount.textContent = `${sel.length} gewählt`;
        const swap = [...right].some((id) => gone(mediumOf(id)));
        addBtn.replaceChildren(swap ? (left.size ? `Durch ${left.size} ersetzen` : 'Ersatz links wählen') : left.size ? `${left.size} hinzufügen` : 'Hinzufügen');
      delBtn.replaceChildren(right.size ? `${right.size} entfernen` : 'Entfernen');
      addBtn.disabled = !left.size || sel.length >= 100;
        if (sel.length >= 100) selCount.textContent = '100 gewählt. Höchstens 100 pro Liste, wähle erst eines ab.';
        delBtn.disabled = !right.size;
        upBtn.disabled = downBtn.disabled = !right.size;
        [libList.scrollTop, selList.scrollTop] = tops;
        if (focus) { const el = body.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (el) el.focus({ preventScroll: true }); }
      }
      const pickAll = (set, ids) => { const on = !ids.every((x) => set.has(x)); ids.forEach((x) => (on ? set.add(x) : set.delete(x))); draw(); };
      const body = h('div', { class: 'al-mdialog' },
        h('section', {},
          h('div', { class: 'al-mbar' },
            h('input', { type: 'search', 'aria-label': 'Medien suchen', placeholder: 'Suchen', oninput: (e) => { view.q = e.target.value; draw(); } }),
            pick('Medienart', [['', 'Alle Arten'], ['image', 'Bilder'], ['video', 'Videos']], view.kind, (v) => { view.kind = v; draw(); }),
            pick('Sortieren', [['name', 'Nach Name'], ['len', 'Nach Länge'], ['size', 'Nach Größe']], view.sort, (v) => { view.sort = v; draw(); })),
          h('div', { class: 'al-mbar' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => pickAll(left, libVisible().map((m) => m.id)) }, 'Alle sichtbaren'), addBtn, libCount),
          libList),
        h('section', {},
          h('div', { class: 'al-mbar' }, selCount, h('span', { class: 'muted al-note' }, single ? `Die Ebene „${owner.name}“ hat schon eine Liste. Diese Ebene zeigt nur ein Medium.` : 'Zufällig, nie zweimal hintereinander.')),
          h('div', { class: 'al-mbar' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => pickAll(right, chosen()) }, 'Alle'), delBtn,
            h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => SW.go('material', { tab: 'medien' }) }, 'Hochladen')),
          h('div', { class: 'al-mbar' }, h('input', { type: 'search', 'aria-label': 'Gewählte Medien suchen', placeholder: 'Gewählte suchen', dataset: { k: 'own-q' }, oninput: (e) => { view.own = e.target.value; draw(); } }), badChip, upBtn, downBtn),
          selList));
      draw();
      SW.dialog({ title: layer ? `Medien für Ebene „${layer.name}“` : `Medien für „${alert.name}“`, body, actions: [{ label: 'Fertig', primary: true, run: () => {} }] });
    }

    const mediaLine = (l) => {
      const ids = idsOf(alert, l);
      if (!ids.length) return 'Noch kein Medium.';
      return ids.length > 1 ? `Liste mit ${ids.length} Medien` : (mediumOf(ids[0]) || {}).name || 'Medium fehlt';
    };
    function alertPanel() {
      const media = SW.state.media.filter((m) => m.kind !== 'sound');
      const chosen = alert.media || [];
      const sounds = SW.state.media.filter((m) => m.kind === 'sound');
      const voice = alert.voice || {};
      const setVoice = (patch) => () => { alert.voice = { on: false, text: '', readMessage: false, ai: false, prompt: '', ...alert.voice, ...patch }; };

      const picked = chosenMedia();
      const usable = picked.filter((m) => !gone(m));
      const lost = picked.length - usable.length;
      const total = usable.reduce((sum, m) => sum + (secsOf(m) || 0), 0);
      const bad = mediaLayer() ? usable.filter((m) => fitsBadly(m, mediaLayer())).length : 0;

      const mode = alert.durationMode !== 'media' ? 'fixed' : alert.exact ? 'exact' : 'media';
      const min = alert.minMs ?? 3000;
      const max = alert.exact ? 30000 : alert.maxMs ?? 15000;
      const long = mediaSeconds() * 1000;
      const sound = sounds.find((m) => m.id === alert.sound);
      const soundPick = h('select', { 'aria-label': 'Sound', dataset: { k: 'sound' }, onchange: (e) => redraw('', () => { alert.sound = e.target.value || null; }) }, h('option', { value: '' }, 'Kein Sound'), sounds.filter((m) => !gone(m) || m.id === alert.sound).map((m) => h('option', { value: m.id }, gone(m) ? `${m.name} (gelöscht)` : m.name)));
      soundPick.value = alert.sound || '';
      const spoken = area(voice.text, 'vtext', 'Gesprochener Text', (v) => typed('vtext', setVoice({ text: v })));
      spoken.placeholder = 'Leer: der angezeigte Text wird vorgelesen';
      const used = rulesUsing(alert.id);

      const main = alert.layers.find((x) => x.role === 'main');
      const mainText = main && area(main.text, 'mtext', voice.ai ? 'Ersatztext' : 'Text', (v) => typed('mtext', () => { main.text = v; }));
      if (mainText) mainText.maxLength = 200;
      const makeMain = () => {
        const last = [...alert.layers].reverse().find((x) => x.type === 'text');
        if (last) redraw('', () => { last.role = 'main'; if (!shownIn(last, 'normal')) last.states = [...statesOf(last), 'normal']; });
        else if (room()) redraw('', () => { alert.layers.push(L(newId(alert.layers, 'l'), 'text', 'Haupttext', 10, 70, 80, 20, { text: '{name}', size: 8, color: '#ffffff', align: 'left', valign: 'middle', role: 'main', maxLines: 2, states: ['normal'], ...STILL })); });
      };
      const prompt = area(voice.prompt, 'vprompt', 'KI-Prompt', (v) => typed('vprompt', setVoice({ prompt: v })));
      spoken.maxLength = 200;
      const loud = alert.layers.some((x) => x.type === 'image' && x.audio);
      const frame = alert.frame;
      const preset = !frame ? 'full' : frame.custom ? 'own' : `${frame.w}x${frame.h}`;
      const scenePx = SW.state.scene || {};
      const dim = (key, label) => h('label', { class: 'al-dim' }, label, h('input', { type: 'number', min: 50, max: 4096, step: 1, value: frame[key], disabled: !frame.custom, dataset: { k: `fr-${key}` }, onchange: (e) => redraw('', () => { const v = Math.round(Number(e.target.value)); if (v >= 50 && v <= 4096) alert.frame = { ...alert.frame, [key]: v }; }) }));
      const fitFrame = () => {
        const list = alert.layers; // das Auge ist nur Ansicht
        if (!list.length) return SW.toast('Keine Änderung möglich: Prüfe die Ebenen.', { icon: 'warning' });
        const cur = alert.frame || { w: scenePx.w || 1920, h: scenePx.h || 1080 };
        const { x: x0, y: y0, w: cw, h: ch } = extent(list, cur);
        const w = clamp(Math.round((cw / 100) * cur.w), 50, 4096); const hh = clamp(Math.round((ch / 100) * cur.h), 50, 4096);
        const limited = w === 50 || w === 4096 || hh === 50 || hh === 4096;
        redraw('', () => {
          alert.layers.forEach((x) => Object.assign(x, { x: r1(((x.x - x0) * cur.w) / w), y: r1(((x.y - y0) * cur.h) / hh), w: r1((x.w * cur.w) / w), h: r1((x.h * cur.h) / hh) }));
          alert.layers.forEach((x) => rescale(x, cur.h / hh));
          alert.frame = { w, h: hh, custom: true };
        });
        SW.toast(limited ? 'Einige Werte wurden auf den zulässigen Bereich begrenzt.' : 'Rahmen an den Inhalt angepasst.', { icon: 'zoom-fit' });
      };

      return [
        h('section', { class: 'al-sec' }, h('h3', {}, voice.ai ? 'Ersatztext (falls die KI nicht antwortet)' : 'Text'),
          main ? [mainText, chipsFor(mainText, (v) => typed('', () => { main.text = v; })), example(main, voice.ai), h('p', { class: 'muted al-note' }, 'Angezeigt und vorgelesen. Eine Regel kann den Text überschreiben.')]
            : [h('p', { class: 'muted al-note' }, 'Ohne Haupttext entfallen KI und TTS.'), h('button', { type: 'button', class: 'btn btn-fill', dataset: { k: 'mk-main' }, onclick: makeMain }, 'Haupttext anlegen')],
          sw('KI-Text', voice.ai, (v) => redraw('', setVoice({ ai: v })), 'vai'),
          voice.ai && h('label', { class: 'field' }, h('span', {}, 'KI-Prompt'), prompt)),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Medien'),
          h('div', { class: 'al-summary' },
            h('strong', {}, picked.length === 1 ? '1 Medium' : `${picked.length || 'Keine'} Medien`),
            h('span', { class: 'muted' }, [range(usable), total && usable.length > 1 ? `zusammen ${SW.num(Math.round(total))} s` : ''].filter(Boolean).join(', ')),
            picked.length > 0 && h('span', { class: 'al-thumbs' }, usable.slice(0, 5).map(thumb), usable.length > 5 && h('b', {}, `+${usable.length - 5}`)),
            bad > 0 && h('span', { class: 'al-badfit' }, icon('warning', 14), `${bad} ${bad === 1 ? 'passt' : 'passen'} schlecht zur Bild-Ebene`),
            lost > 0 && h('span', { class: 'al-badfit' }, icon('warning', 14), `${lost} ${lost === 1 ? 'Medium fehlt' : 'Medien fehlen'}`)),
          fieldError('media'),
          lost > 0 && h('button', { type: 'button', class: 'btn btn-fill', dataset: { k: 'replace-media' }, onclick: () => mediaDialog(true) }, 'Ersetzen'),
          h('button', { type: 'button', class: 'btn btn-fill', dataset: { k: 'pick-media' }, onclick: () => mediaDialog() }, 'Medien wählen'),
          picked.length > 1 && h('p', { class: 'muted al-note' }, 'Bei jedem Alert läuft zufällig eines davon, nie zweimal hintereinander dasselbe.'),
          imageLayers(alert).filter((x) => x !== mediaLayer()).map((x) => h('button', { type: 'button', class: 'al-link', dataset: { k: `lm-${x.id}` }, onclick: () => mediaDialog(false, x) }, h('span', {}, `Ebene „${x.name}“: ${mediaLine(x)}`)))),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Dauer'),
          segs('Dauer', [['media', 'Wie Medium'], ['exact', 'Genau'], ['fixed', 'Fest']], mode, (v) => redraw('', () => {
            alert.durationMode = v === 'fixed' ? 'fixed' : 'media';
            alert.exact = v === 'exact';
            if (alert.exact) Object.assign(alert, { minMs: clamp(alert.minMs ?? 6000, 1000, 30000), maxMs: 30000 }); // compose.ts
          }), 'dmode'),
          mode === 'fixed'
            ? slider('Dauer (ms)', alert.duration, 500, 60000, 50, (v) => typed('dur', () => { alert.duration = v; }), 'alert-dur')
            : [slider(alert.exact && picked.length > 1 ? 'Mindestens, Bilder und GIFs (ms)' : 'Mindestdauer (ms)', min, alert.exact ? 1000 : 500, alert.exact ? 30000 : 60000, 50, (v) => typed('min', () => { alert.minMs = v; alert.maxMs = alert.exact ? 30000 : Math.max(v, alert.maxMs ?? max); }), 'min'),
              fixed(alert.exact, slider('Höchstdauer (ms)', max, 500, alert.exact ? 30000 : 60000, 50, (v) => typed('max', () => { alert.maxMs = v; alert.minMs = Math.min(v, alert.minMs ?? min); }), 'max')),
              alert.exact && h('p', { class: 'muted al-note' }, 'Genaue Dauer: jedes Medium läuft so lang, wie es ist, höchstens 30 s.'),
              h('p', { class: 'muted al-note' }, long ? `Mit diesem Medium läuft der Alert ${SW.num(clamp(long, min, max) / 1000)} s.` : `Ohne Video läuft der Alert ${SW.num(min / 1000)} s.`)]),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Sound'), soundPick, fieldError('sound'),
          h('div', { class: `al-wavebox${sound ? '' : ' al-off'}` }, waveform(sound ? String(sound.name).length : 1), h('span', { class: 'mono' }, sound ? `${SW.num(sound.seconds)} s` : '0 s')),
          slider('Lautstärke (%)', alert.volume ?? 80, 0, 100, 1, (v) => typed('vol', () => { alert.volume = v; }), 'vol')),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Stimme'),
          sw('Text vorlesen (Google)', voice.on, (v) => redraw('', setVoice({ on: v })), 'von'),
          voice.on && [voicePick(voice, setVoice),
            sw('Nachricht des Zuschauers vorlesen', voice.readMessage, (v) => redraw('', setVoice({ readMessage: v })), 'vmsg'),
            h('label', { class: 'field' }, h('span', {}, 'Gesprochener Text (optional)'), spoken), chipsFor(spoken, (v) => typed('', setVoice({ text: v }))),
            loud && h('p', { class: 'muted al-note' }, 'Die Stimme spricht über den Ton des Videos.'),
            h('p', { class: 'muted al-note' }, 'KI-Text und Regel-Text haben Vorrang. Neutral spricht nie.'),
            used.length > 0 && h('button', { type: 'button', class: 'al-link', onclick: () => SW.go('rules', { ev: used[0].ev, rule: used[0].id }) }, h('span', {}, 'Eigenen Text in der Regel festlegen'))]),
        fold('frame', 'Mehr: Rahmen', !!frame,
          segs('Format', [['full', 'Vollbild'], ['800x200', 'Banner'], ['600x400', 'Karte'], ['own', 'Eigen']], preset, (v) => redraw('', () => {
            delete alert.box; // Startlage: Breite höchstens 100 %, zentriert
          if (v === 'full') delete alert.frame;
            else if (v === 'own') alert.frame = { w: scenePx.w || 1920, h: scenePx.h || 1080, ...alert.frame, custom: true };
            else { const [w, hh] = v.split('x').map(Number); alert.frame = { w, h: hh }; }
          }), 'frame'),
          h('p', { class: 'muted al-note' }, 'Vollbild (Szene), Banner 800 × 200, Karte 600 × 400 oder eigene Maße (50 bis 4096 px).'),
          frame && h('div', { class: 'al-ms' }, dim('w', 'Breite (px)'), dim('h', 'Höhe (px)')),
          h('p', { class: 'al-note al-tab' }, `Rahmen ${frame ? `${frame.w} × ${frame.h}` : 'Vollbild'}, Szene ${scenePx.w || 1920} × ${scenePx.h || 1080}`),
          h('button', { type: 'button', class: 'btn', dataset: { k: 'fitframe' }, onclick: fitFrame }, 'An Inhalt anpassen')),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Alert-Box'),
          h('p', { class: 'muted al-note' }, `Szene ${(SW.state.scene || {}).w || 1920} × ${(SW.state.scene || {}).h || 1080}`),
          h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => SW.go('alerts', { tab: 'scene' }) }, 'In Szene ändern')),
        h('section', { class: 'al-sec al-own' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { const copy = duplicate(alert); if (copy) SW.go('alerts', { id: copy.id }); } }, 'Duplizieren'),
          h('button', { type: 'button', class: 'btn btn-danger', onclick: () => remove([alert]) }, 'Löschen')),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Verwendet in'),
          used.length ? ruleChips(used)
            : h('p', { class: 'muted al-note' }, 'In keiner Regel. Der Alert spielt erst, wenn eine Regel ihn auswählt.')),
      ];
    }

    function layerPanel() {
      const l = sel();
      if (!l) return [h('p', { class: 'muted' }, 'Wähle eine Ebene auf der Leinwand oder in der Liste. Neue Ebenen fügst du links ein.')];
      const set = (tag, key, v) => typed(tag, () => { l[key] = v; });
      const put = (key, v) => redraw('', () => { l[key] = v; });
      const color = (title, current, apply, key, none) => [h('h3', {}, title), swatches(current, apply, { key, label: title, none })];
      const parts = [h('h2', {}, icon(TYPES[l.type].icon, 18), h('input', { class: 'al-layer-name', 'aria-label': 'Name der Ebene', value: l.name, dataset: { k: 'lname' }, oninput: (e) => set('lname', 'name', e.target.value) }),
          iconBtn('copy', `${l.name} duplizieren`, () => paste(l), { dataset: { k: 'l-dup' } }),
          iconBtn('trash', `${l.name} löschen`, del, { dataset: { k: 'l-del' }, disabled: l.locked })),
        h('section', { class: 'al-sec' }, h('h3', {}, 'Sichtbar in'), h('div', { class: 'seg al-states', role: 'group', 'aria-label': 'Sichtbar in' }, [['normal', 'Normal'], ['neutral', 'Neutral']].map(([k, label]) => {
          const on = statesOf(l).includes(k);
          return h('button', { type: 'button', 'aria-pressed': String(on), dataset: { k: `st-${k}` }, onclick: () => on && statesOf(l).length === 1 ? SW.toast('Mindestens eine Ansicht bleibt an, sonst wäre die Ebene nie sichtbar.', { icon: 'eye' }) : put('states', on ? statesOf(l).filter((x) => x !== k) : [...statesOf(l), k]) }, icon(on ? 'eye' : 'eye-off', 14), label);
        })))];

      if (l.type === 'text') {
        const text = area(l.text, 'text', 'Text', (v) => set('text', 'text', v));
        text.maxLength = 200;
        parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Text'), text, chipsFor(text, (v) => set('', 'text', v)),
            sw('Haupttext', l.role === 'main', (v) => redraw('', () => { if (v) alert.layers.forEach((o) => { if (o.role === 'main') o.role = null; }); l.role = v ? 'main' : null; }), 'main')),
          h('section', { class: 'al-sec' }, h('h3', {}, 'Schrift'),
            segs('Schrift', (SW.FONTS || []).map((f) => [f.key, f.label.split(' ')[f.label.startsWith('Commit') ? 1 : f.label.split(' ').length - 1]]), l.font || 'sans', (v) => put('font', v), 'font'),
            slider('Schriftstärke', Number(l.weight || 700), 100, 900, 100, (v) => set('weight', 'weight', v), 'fw'),
            slider('Schriftgröße (% der Höhe)', l.size, 1, 50, 0.1, (v) => set('size', 'size', v), 'size'),
            color('Textfarbe', l.color, (c) => put('color', c), 'color')),
          h('section', { class: 'al-sec' }, h('h3', {}, 'Ausrichtung'),
            segs('Horizontal', [['left', 'Links', 'align-left'], ['center', 'Mitte', 'align-center-h'], ['right', 'Rechts', 'align-right']], l.align || 'center', (v) => put('align', v), 'ta')),
          fold('textpos', 'Mehr: Höhe und Zeilen', (l.valign && l.valign !== 'middle') || l.maxLines > 0,
            h('h3', {}, 'Vertikal'),
            segs('Vertikal', [['top', 'Oben', 'align-top'], ['middle', 'Mitte', 'align-center-v'], ['bottom', 'Unten', 'align-bottom']], l.valign || 'middle', (v) => put('valign', v), 'va'),
            h('h3', {}, 'Maximale Zeilen'),
            segs('Maximale Zeilen', [[0, 'Frei'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6']], l.maxLines || 0, (v) => put('maxLines', v), 'ml')),
          fold('outline', 'Mehr: Kontur und Schatten', l.outline > 0 || !!l.shadow,
            sw('Kontur', l.outline > 0, (v) => put('outline', v ? 0.6 : 0), 'ol'),
            l.outline > 0 && [color('Konturfarbe', l.outlineColor || '#10201f', (c) => put('outlineColor', c), 'olc'), slider('Konturstärke (% der Höhe)', l.outline, 0, 10, 0.1, (v) => set('olw', 'outline', v), 'olw')],
            sw('Schatten', l.shadow, (v) => put('shadow', v ? { color: '#17181bcc', blur: 1.2, dx: 0, dy: 0.2 } : false), 'sh'),
            l.shadow && shadowFields(l)),
          fold('textbg', 'Mehr: Hinterlegung', !!l.fill,
            sw('Hinterlegung', !!l.fill, (v) => redraw('', () => { Object.assign(l, v ? { fill: '#17181bdc', radius: 1.2, pad: 1 } : { fill: '' }); }), 'bgon'),
          l.fill && color('Flächenfarbe', l.fill, (c) => put('fill', c || ''), 'bgfill', true),
            l.fill && [slider('Eckenradius', l.radius || 0, 0, 50, 0.5, (v) => set('radius', 'radius', v), 'radius'), slider('Innenabstand (% der Höhe)', l.pad || 0, 0, 50, 0.1, (v) => set('pad', 'pad', v), 'pad')]));
      }
      if (l.type === 'avatar') parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Form'),
        segs('Form', [['square', 'Quadrat'], ['circle', 'Kreis'], ['rounded', 'Abgerundet']], l.shape || (l.radius >= 50 ? 'circle' : 'rounded'), (v) => put('shape', v), 'shape'),
        segs('Größe im Rahmen', [['contain', 'Ganz zeigen'], ['cover', 'Rahmen füllen']], l.fit || 'cover', (v) => put('fit', v), 'afit'),
        sw('Ring anzeigen', l.ring, (v) => put('ring', v ? { color: '#ffc93c', width: 0.8 } : null), 'ring'),
        l.ring && [color('Ringfarbe', l.ring.color, (c) => put('ring', { ...l.ring, color: c }), 'ringc'), slider('Ringbreite (% der Höhe)', l.ring.width, 0.1, 5, 0.1, (v) => typed('ringw', () => { l.ring = { ...l.ring, width: v }; }), 'ringw')],
        color('Buchstabenfarbe', l.color, (c) => put('color', c), 'color'), color('Hintergrund', l.fill, (c) => put('fill', c || ''), 'fill', true)));
      if (l.type === 'shape') {
        const g = l.gradient;
        const glow = l.glow;
        const shape = l.shape || (l.radius >= 50 ? 'circle' : 'rounded');
        const fillMode = g ? 'grad' : l.fill ? 'color' : 'none';
        parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Form'),
            segs('Form', [['rect', 'Rechteck'], ['rounded', 'Abgerundet'], ['pill', 'Kapsel'], ['circle', 'Kreis']], shape, (v) => put('shape', v), 'sshape'),
            shape === 'rounded' && slider('Eckenradius (% der kleineren Seite)', l.radius || 0, 0, 50, 0.5, (v) => set('radius', 'radius', v), 'radius'),
            h('h3', {}, 'Füllung'),
            segs('Füllung', [['none', 'Keine'], ['color', 'Farbe'], ['grad', 'Verlauf']], fillMode, (v) => redraw('', () => {
              l.gradient = v === 'grad' ? { from: l.fill || '#17181bf0', to: '#e9a23b', angle: 150 } : null;
              l.fill = v === 'color' ? l.fill || '#17181bf0' : '';
            }), 'fillmode'),
            fillMode === 'color' && color('Füllfarbe', l.fill, (c) => put('fill', c), 'fill'),
            g && [color('Verlauf von', g.from, (c) => put('gradient', { ...l.gradient, from: c }), 'gfrom'), color('Verlauf nach', g.to, (c) => put('gradient', { ...l.gradient, to: c }), 'gto'), slider('Verlaufswinkel', g.angle, 0, 359, 1, (v) => typed('gang', () => { l.gradient = { ...l.gradient, angle: v }; }), 'gang')]),
          fold('border', 'Mehr: Rand und Leuchten', !!(l.border || glow),
            sw('Rand anzeigen', l.border, (v) => put('border', v ? { color: '#e9a23b', width: 0.3 } : null), 'border'),
            l.border && [color('Randfarbe', l.border.color, (c) => put('border', { ...l.border, color: c }), 'borderc'), slider('Randbreite (% der Höhe)', l.border.width, 0.1, 10, 0.1, (v) => typed('borderw', () => { l.border = { ...l.border, width: v }; }), 'borderw')],
            sw('Äußeres Leuchten', glow, (v) => put('glow', v ? { color: '#e9a23b66', blur: 2, spread: 0.5 } : null), 'glow'),
            glow && [color('Leuchtfarbe', glow.color, (c) => put('glow', { ...l.glow, color: c }), 'glowc'), slider('Unschärfe (% der Höhe)', glow.blur, 0, 10, 0.1, (v) => typed('glowb', () => { l.glow = { ...l.glow, blur: v }; }), 'glowb'), slider('Ausbreitung (% der Höhe)', glow.spread, 0, 5, 0.1, (v) => typed('glows', () => { l.glow = { ...l.glow, spread: v }; }), 'glows')]));
      }
      if (l.type === 'image') parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Bild und Video'),
        h('p', { class: 'al-note' }, mediaLine(l)), fieldError('media', l),
        h('button', { type: 'button', class: 'btn btn-fill', dataset: { k: 'layer-media' }, onclick: () => mediaDialog(false, l) }, 'Medien wählen'),
        segs('Zuschnitt', [['cover', 'Füllen'], ['contain', 'Ganz zeigen']], l.fit || 'contain', (v) => put('fit', v), 'fit'),
        ...[sw('Ton des Videos abspielen', l.audio, (v) => redraw('', () => { if (v) alert.layers.forEach((o) => { if (o.audio) o.audio = false; }); l.audio = v; }), 'vaudio'),
          sw('Video wiederholen', l.loop, (v) => put('loop', v), 'vloop')].map((el) => fixed(!videoLayers(alert).includes(l), el)),
        color('Akzentfarbe', l.color, (c) => put('color', c), 'color'), slider('Eckenrundung', l.radius || 0, 0, 50, 0.5, (v) => set('radius', 'radius', v), 'radius')));
      if (l.type === 'wave') parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Stil'),
        segs('Stil', [['bars', 'Balken'], ['pulse', 'Puls'], ['ring', 'Ring']], l.style || 'bars', (v) => put('style', v), 'wstyle'),
        color('Farbe', l.color, (c) => put('color', c), 'color')));

      parts.splice(1, 0, ...['geo', 'media', 'text', 'fx'].map((f) => fieldError(f, l)).filter(Boolean));
      const effects = effectsFor(l.type);
      if (effects) parts.push(h('section', { class: 'al-sec' }, h('h3', {}, 'Ebeneneffekt'), h('div', { class: 'al-kinds al-fxkinds' }, effects.map(({ key, label }) => fxTile(l, key, label)))), effectParams(l));
      const late = (l.start && l.start !== 'now') || (l.end && l.end !== 'finish');
      parts.push(motionSection(l),
        h('section', { class: 'al-sec al-geo' }, h('h3', {}, 'Lage und Größe in %'), h('div', { class: 'al-nums' }, numberField(l, 'x', 'Abstand links'), numberField(l, 'y', 'Abstand oben'), numberField(l, 'w', 'Breite'), numberField(l, 'h', 'Höhe')),
          h('label', { class: 'field al-zfield' }, h('span', {}, `Reihenfolge (1 = hinten, ${alert.layers.length} = vorn)`), h('input', { type: 'number', step: 1, min: 1, max: alert.layers.length, value: alert.layers.indexOf(l) + 1, dataset: { k: 'z' }, onchange: (e) => toPosition(l, Math.round(Number(e.target.value) || 1) - 1) })),
          h('label', { class: 'field al-zfield' }, h('span', {}, 'z (ganze Zahl, höher liegt weiter vorn)'), h('input', { type: 'number', step: 1, value: l.z ?? alert.layers.indexOf(l) + 1, dataset: { k: 'zfree' }, onchange: (e) => redraw('', () => { alert.layers.forEach((o, i) => { o.z = o.z ?? i + 1; }); l.z = Math.round(Number(e.target.value) || 0); alert.layers.sort((a, b) => a.z - b.z); }) }))),
        fold('flow', 'Mehr: Start und Ende', late,
          h('h3', {}, 'Start'),
          segs('Start', [['now', 'Sofort'], ['after-voice', 'Nach der Sprachausgabe']], l.start || 'now', (v) => put('start', v), 'start'),
          h('h3', {}, 'Ende'),
          segs('Ende', [['finish', 'Am Schluss'], ['with-voice', 'Mit der Sprachausgabe']], l.end || 'finish', (v) => put('end', v), 'end'),
          !(alert.voice && alert.voice.on) && late && h('p', { class: 'muted al-note' }, 'Ohne Stimme beginnt „Nach der Sprachausgabe“ sofort.')),
        fold('opacity', 'Mehr: Deckkraft', l.opacity != null && l.opacity < 100, slider('Deckkraft (%)', l.opacity ?? 100, 0, 100, 1, (v) => set('opacity', 'opacity', v), 'opacity')));
      return parts;
    }

    /* Parameter und Grenzen wie in src/shared/effects.ts */
    function effectParams(l) {
      const P = SW.FX_DEFAULTS[l.effect];
      if (!P) return null;
      const fx = { ...P, ...l.fx };
      const set = (key, v) => { typed(`fx-${key}`, () => { l.fx = { ...l.fx, [key]: v }; }); playOnce(); };
      const pick = (key, v) => { redraw('', () => { l.fx = { ...l.fx, [key]: v }; }); if (key === 'direction') playOnce(); };
      const num = (key, label, min, max, step) => key in P && slider(label, fx[key], min, max, step, (v) => set(key, v), `p-${key}`);
      return fold('fx', 'Mehr: Effekt einstellen', !!(l.fx && Object.keys(P).some((k) => k in l.fx && l.fx[k] !== P[k])),
        'color' in P && [h('h3', {}, l.effect === 'aurora' ? 'Farbe A' : l.effect === 'gloss' ? 'Lichtfarbe' : 'Partikelfarbe'), swatches(fx.color, (c) => pick('color', c), { key: 'p-color' })],
        'color_b' in P && [h('h3', {}, 'Farbe B'), swatches(fx.color_b, (c) => pick('color_b', c), { key: 'p-colorb' })],
        num('count', 'Anzahl', 4, 24, 1),
        num('amplitude_em', 'Wellenhöhe', 0.05, 0.25, 0.01),
        num('duration_ms', 'Dauer (ms)', 200, 4000, 100),
        num('period_ms', 'Tempo (ms je Durchlauf)', 1000, 10000, 100),
        h('h3', {}, l.effect === 'letters' || l.effect === 'decrypt' ? 'Reihenfolge' : 'Richtung'),
        segs('Richtung', l.effect === 'particles' ? [['up', 'Nach oben'], ['down', 'Nach unten']] : [['forward', 'Vorwärts'], ['reverse', 'Rückwärts']], fx.direction, (v) => pick('direction', v), 'p-dir'));
    }

    function fxTile(l, key, label) {
      const demoLayer = { ...L('fx', l.type, label, 8, 14, 84, 72, l.type === 'text' ? { text: 'Abc', size: 52 } : { fill: '#182c2b', radius: 8 }), effect: key, in: { kind: 'none', delay: 0, dur: 0 }, out: { kind: 'none', dur: 0 } };
      const draw = (play) => stageOf({ id: 'al-fx', name: label, ev: ev, duration: 4000, layers: [demoLayer] }, values(), { play, loop: play });
      const view = h('span', { class: 'al-fxview' }, draw(false));
      const run = () => view.replaceChildren(draw(true));
      const halt = () => view.replaceChildren(draw(false));
      return h('button', { type: 'button', class: 'al-kind', 'aria-pressed': String((l.effect || 'none') === key), dataset: { k: `fx-${key}` }, onpointerenter: run, onpointerleave: halt, onfocus: run, onblur: halt, onclick: () => redraw('', () => { if (l.effect !== key) delete l.fx; l.effect = key; }) }, view, h('span', {}, label));
    }

    /* Normal/Neutral über der Leinwand */
    function drawStateBar() {
      stateBar.replaceChildren(
        segs('Zustand der Vorschau', [['normal', 'Normal'], ['neutral', 'Neutral']], state, (v) => { state = v; refresh(); stateBar.querySelector(`[data-k="state-${v}"]`).focus(); }, 'state'),
        stepper() || '');
      note.textContent = state === 'neutral' ? NEUTRAL_TEXT : '';
      note.hidden = state !== 'neutral';
    }
    function stepper() {
      const list = chosenMedia();
      if (!list.length || (list.length < 2 && !gone(list[0]))) return null;
      step = clamp(step, 0, list.length - 1);
      const m = list[step];
      const l = mediaLayer();
      const bad = gone(m) || !l || fitsBadly(m, l);
      const go = (d) => { step = (step + d + list.length) % list.length; drawStateBar(); drawCanvas(); stateBar.querySelector(`[data-k="step-${d < 0 ? 'prev' : 'next'}"]`)?.focus({ preventScroll: true }); };
      const why = gone(m) ? 'Datei fehlt' : !l ? 'Keine Bild-Ebene: nicht zu sehen' : bad ? `${shape(ratioOf(m))} in ${shape(boxRatio(l))}-Ebene, über die Hälfte ${(l.fit || 'contain') === 'cover' ? 'abgeschnitten' : 'leer'}` : '';
      return h('div', { class: `al-step${bad ? ' al-warn' : ''}`, role: 'group', 'aria-label': 'Alternativen Medien durchblättern', title: why },
        iconBtn('left', 'Voriges Medium', () => go(-1), { dataset: { k: 'step-prev' } }),
        h('span', { class: 'al-count-step al-tab', role: 'status' }, icon(bad ? 'warning' : 'check', 14), `Medium ${step + 1} von ${list.length}`),
        iconBtn('right', 'Nächstes Medium', () => go(1), { dataset: { k: 'step-next' } }), h('span', { class: 'al-why', title: `${m.name}: ${why}` }, why));
    }

    /* Bausteine als kleine Vorschauen */
    function blocks() {
      const layer = (type, name, extra) => L(0, type, name, 8, 22, 84, 56, extra);
      const still0 = { in: { kind: 'none', delay: 0, dur: 0 }, out: { kind: 'none', dur: 0 } };
      const text = (name, t, extra) => layer('text', name, { text: t, size: 20, ...extra });
      const avatar = (name, extra) => L(0, 'avatar', name, 32, 18, 36, 64, { size: 24, ...extra });
      const speech = (style) => layer('wave', 'Sprechanzeige', { style, color: '#e9a23b' });
      const groups = [
        ['Textstile', [['Titel · Schatten', text('Titel', 'RAID!', { shadow: true })], ['Name · Akzent', text('Name', '{name}', { color: '#e9a23b', role: 'main' })], ['Betrag · Mono', text('Betrag', '×{amount}', { font: 'mono', color: '#e9a23b', size: 30 })], ['Nachricht · Fläche', text('Nachricht', '„{message}“', { fill: '#17181bdc', radius: 1.2, pad: 1, size: 11, maxLines: 2 })]]],
        ['Formrahmen', [['Panel dunkel', layer('shape', 'Panel dunkel', { shape: 'rounded', radius: 8, fill: '#17181bf0', border: { color: '#ece9e233', width: 0.15 } })], ['Rahmen Akzent · doppelt', layer('shape', 'Rahmen Akzent', { shape: 'rounded', radius: 4, fill: '', border: { color: '#e9a23b', width: 0.4 }, glow: { color: '#e9a23b33', blur: 0, spread: 0.7 } })], ['Rahmen Kante', layer('shape', 'Rahmen Kante', { shape: 'rect', fill: '#17181bec', border: { color: '#e9a23b', width: 0.25 } })], ['Unterkante · Verlauf', layer('shape', 'Unterkante Verlauf', { shape: 'rect', fill: '', gradient: { from: '#17181bf2', to: '#17181b00', angle: 270 } })]]],
        ['Avatar-Ringe', [['Kreis · Akzent', avatar('Avatar', { shape: 'circle', radius: 50, fill: '#223a38', ring: { color: '#e9a23b', width: 0.4 } })], ['Quadrat · Hell', avatar('Avatar', { shape: 'rounded', fill: '#223a38', ring: { color: '#ece9e2', width: 0.55 } })], ['Kreis · Dunkel', avatar('Avatar', { shape: 'circle', radius: 50, fill: '#10201f', ring: { color: '#17181b', width: 0.7 } })]]],
        ['Sprechanzeigen', [['Balken', speech('bars')], ['Punkt · Puls', speech('pulse')], ['Ring', speech('ring')]]],
      ];
      const put = (e, fn) => { mutate('', fn); closeDialog(e.currentTarget); };
      const on = sel();
      const apply = (label, ok, hint, fn) => h('button', { type: 'button', class: 'al-token', onclick: (e) => { if (!on || !ok) return SW.toast(hint, { icon: 'warning' }); put(e, () => fn(on)); } }, label);
      const motion = (label, kind, dur, out = 'fade') => apply(label, true, 'Wähle zuerst eine Ebene.', (l) => { l.in = { delay: 0, ...l.in, kind, dur }; l.out = { delay: 0, kind: out, dur: 250 }; });
      const effect = (label, key, type) => apply(label, on && on.type === type, type === 'text' ? 'Wähle zuerst eine Textebene.' : 'Wähle zuerst eine Formebene.', (l) => { l.effect = key; delete l.fx; });
      const body = h('div', { class: 'al-blocks' }, groups.map(([title, list]) => h('section', {}, h('h3', {}, title), h('div', { class: 'al-choose-grid' }, list.map(([name, def]) => h('button', { type: 'button', class: 'al-tpl', onclick: (e) => {
        if (!room()) return;
        put(e, () => {
          const n = clone(def);
          const size = n.type === 'text' ? n.size / 2 : n.size;
          const w = n.type === 'avatar' ? 14 : n.w * 0.6; const hh = n.type === 'avatar' ? 24.9 : n.h * 0.4;
          Object.assign(n, { id: newId(alert.layers, 'l'), size, w: r1(w), h: r1(hh), x: r1(50 - w / 2), y: r1(50 - hh / 2) });
          if (n.role === 'main') alert.layers.forEach((o) => { if (o.role === 'main') o.role = null; });
          alert.layers.push(n);
          selId = n.id;
          side = 'layer';
        });
      } }, stageOf({ id: 'al-block', name, ev: ev, duration: 6000, layers: [{ ...clone(def), ...still0, id: 'b0' }] }, valuesFor(ev)), h('span', {}, name)))))),
        h('section', {}, h('h3', {}, 'Animationen (gewählte Ebene, ersetzt Eingang und Ausgang)'), h('div', { class: 'al-chips' }, motion('Einblenden · 300 ms', 'fade', 300), motion('Hochgleiten · 400 ms', 'slide-up', 400), motion('Aufploppen · 400 ms', 'pop', 400, 'zoom'))),
        h('section', {}, h('h3', {}, 'Texteffekte'), h('div', { class: 'al-chips' }, effect('Titelglanz', 'gloss', 'text'), effect('Buchstabenfolge', 'letters', 'text'), effect('Terminal', 'decrypt', 'text'), effect('Welle', 'wave', 'text'))),
        h('section', {}, h('h3', {}, 'Flächeneffekte'), h('div', { class: 'al-chips' }, effect('Polarlicht', 'aurora', 'shape'), effect('Sternenstaub', 'particles', 'shape'))),
        h('section', {}, h('h3', {}, 'Beispiele (ersetzt alle Ebenen, Dauer 4 s)'), h('div', { class: 'al-chips' }, EXAMPLES.map(([name, kind, make]) => h('button', { type: 'button', class: 'al-token', onclick: (e) => {
          ev = kind; page.dataset.ev = ev; evSelect.value = ev; drawEvIcon(); // nur die Vorschau wechselt
          put(e, () => {
            Object.assign(alert, { layers: make(), durationMode: 'fixed', duration: 4000, exact: false, volume: 80, sound: null, voice: { ...alert.voice, on: false, ai: false, prompt: '' } });
            selId = (alert.layers[0] || {}).id;
          });
          const done = snap();
            SW.toast(`${name} importiert`, { icon: 'layers', action: 'Rückgängig', onAction: () => {
              if (!SW.state.alerts.includes(alert) || snap() !== done) return SW.toast('Inzwischen geändert, nichts zurückgenommen', { icon: 'warning', tone: 'error' });
              travel(hist.undo, hist.redo);
            } });
        } }, name)))));
      SW.dialog({ title: 'Bausteine und Beispiele', body });
    }

    /* Zeitleiste */
    let head = null;
    let scrubber = null;
    /* Beispielstimme: die Länge schwankt mit der Nachricht, alles dahinter verschiebt sich (#185) */
    const voiceMs = () => (alert.voice && alert.voice.on && state !== 'neutral' ? [1500, 3500, 8000][say] : 0);
    /* Stimme beginnt nach dem Ton (höchstens 4 s), ohne Ton nach 1,2 s; „Nach der Sprachausgabe“ zählt ab ihrem Ende */
    function timing() {
      const v = voiceMs();
      const tone = alert.sound && mediumOf(alert.sound);
      const at = tone ? Math.min(4000, Math.round(tone.seconds * 1000)) : 1200;
      const end = v ? at + v : 0;
      return { ...SW.timing(alert, end), v, at, end };
    }
    const setHeight = (v) => {
      timelineHeight = clamp(Math.round(v), 110, 460);
      work.style.setProperty('--al-tl', `${timelineHeight}px`);
      sizer.setAttribute('aria-valuenow', String(timelineHeight));
      fit();
    };
    const sizer = h('div', { class: 'al-sizer', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Höhe der Zeitleiste, mit Pfeiltasten ändern', 'aria-valuemin': '110', 'aria-valuemax': '460', 'aria-valuenow': '150',
      onkeydown: (e) => { const d = { ArrowUp: 24, ArrowDown: -24 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); setHeight(timeline.offsetHeight + d); } },
      onpointerdown: (e) => {
        e.preventDefault();
        const sy = e.clientY;
        const h0 = timeline.offsetHeight;
        const move = (m) => setHeight(h0 + sy - m.clientY);
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
        addEventListener('pointermove', move);
        addEventListener('pointerup', up);
      } });
    const sec = (ms) => `${SW.num(Math.round(ms / 100) / 10)} s`;
    function setTime(v) {
      const built = t != null && v != null;
      t = v;
      if (built) seek(); else drawCanvas();
      if (head) head.style.left = `${((t ?? 0) / timing().total) * 100}%`;
      const readout = timeline.querySelector('.al-readout > span');
      if (readout) readout.textContent = sec(t ?? 0);
      if (scrubber) { scrubber.value = t ?? 0; scrubber.style.setProperty('--p', `${(scrubber.value / scrubber.max) * 100}%`); }
    }
    let once = false;
    let onceTimer = 0;
    /* Bewegung zeigt sich nur beim Abspielen: nach einer Änderung genau einmal, erst wenn der Regler ruht */
    function playOnce() {
      clearTimeout(onceTimer);
      if (still()) return;
      onceTimer = setTimeout(() => { if (!page.isConnected) return; stopPlay(); once = true; startPlay(); }, 300);
    }
    function stopPlay(reset = true) {
      once = false;
      cancelAnimationFrame(raf);
      raf = 0;
      if (reset) setTime(null);
      drawTimeline();
    }
    function startPlay() {
      let start = performance.now();
      const tick = (now) => {
        let ms = now - start;
        if (ms >= timing().total) {
          if (!loop || once) { stopPlay(); return; }
          start = now;
          ms = 0;
        }
        setTime(ms);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      drawTimeline();
    }

    function trackDrag(e, l, key, lane) {
      e.preventDefault();
      e.stopPropagation();
      const width = lane.getBoundingClientRect().width;
      const sx = e.clientX;
      const v0 = l.in[key] || 0;
      const total = timing().total;
      commit();
      const move = (m) => { setTiming(l, key, v0 + ((m.clientX - sx) / width) * total); const bar = lane.firstChild; styleBar(bar, l); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); selId = l.id; changed(); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    }
    const setTiming = (l, key, v) => { l.in[key] = clamp(Math.round(v / 50) * 50, 0, 5000 - (key === 'dur' ? l.in.delay || 0 : l.in.dur || 0)); };
    function styleBar(bar, l) {
      const { total, layers } = timing();
      const x = layers.find((o) => o.l === l);
      const span = Math.max(1, x.to - x.from);
      bar.style.left = `${(x.from / total) * 100}%`;
      bar.style.width = `${Math.max(1, (span / total) * 100)}%`;
      bar.querySelector('.al-bar-in').style.width = `${clamp((l.in.dur / span) * 100, 0, 100)}%`;
      bar.querySelector('.al-bar-out').style.width = `${clamp(((l.out && l.out.kind !== 'none' ? l.out.dur : 0) / span) * 100, 0, 100)}%`;
      bar.querySelector('.al-bar-out').style.left = `${clamp(((x.exit - x.from) / span) * 100, 0, 100)}%`;
      bar.querySelector('.al-bar-label').textContent = `${l.start === 'after-voice' && x.base ? 'nach der Stimme, ' : ''}ab ${sec(x.from)}`;
      bar.setAttribute('aria-label', `${l.name}: beginnt bei ${sec(x.from)}, endet bei ${sec(x.to)}, Eingang dauert ${sec(l.in.dur)}. Pfeiltasten ändern die Verzögerung, mit Umschalt die Eingangsdauer`);
    }

    function drawTimeline() {
      const focus = timeline.contains(document.activeElement) && document.activeElement.dataset.k;
      const { v, total } = timing();
      const oldTop = timeline.querySelector('.al-tracks')?.scrollTop || 0;
      head = h('div', { class: 'al-playhead', style: { left: `${((t ?? 0) / total) * 100}%` } });
      scrubber = h('input', { type: 'range', class: 'al-scrubber', min: 0, max: total, step: 50, value: t ?? 0, 'aria-label': 'Abspielposition in Millisekunden', title: 'Umschalt und Pfeiltasten: zehnfache Schritte', onkeydown: (e) => { const d = { ArrowLeft: -500, ArrowRight: 500 }[e.key]; if (d && e.shiftKey) { e.preventDefault(); e.target.value = Number(e.target.value) + d; e.target.dispatchEvent(new Event('input')); } }, dataset: { k: 'scrub' }, oninput: (e) => { cancelAnimationFrame(raf); raf = 0; setTime(Number(e.target.value)); }, onchange: () => drawTimeline() });
      scrubber.style.setProperty('--p', `${((t ?? 0) / total) * 100}%`);
      const rows = [...alert.layers].reverse().map((l) => {
        l.in = l.in || { kind: 'none', delay: 0, dur: 0 };
        const bar = h('div', { class: 'al-clip', tabindex: '0', role: 'group', dataset: { k: `clip-${l.id}` }, onpointerdown: (e) => trackDrag(e, l, 'delay', bar.parentNode), onkeydown: (e) => {
          const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!dir) return;
          e.preventDefault();
          e.stopPropagation();
          const key = e.shiftKey ? 'dur' : 'delay';
          mutate(`t-${l.id}-${key}`, () => setTiming(l, key, (l.in[key] || 0) + dir * 50));
        } },
          h('span', { class: 'al-bar-in' }, h('span', { class: 'al-grip', 'aria-hidden': 'true', onpointerdown: (e) => trackDrag(e, l, 'dur', bar.parentNode) })),
          h('span', { class: 'al-bar-label al-tab' }),
          h('span', { class: 'al-bar-out' }));
        styleBar(bar, l);
        return h('div', { class: `al-track${l.id === selId ? ' al-on' : ''}` },
          h('button', { type: 'button', class: 'al-row', dataset: { k: `track-${l.id}` }, 'aria-pressed': String(l.id === selId), onclick: () => select(l.id) }, icon(TYPES[l.type].icon, 16), h('span', {}, l.name)),
          h('div', { class: 'al-lane' }, bar));
      });
      const audio = (label, ic, ms, seed, open) => h('div', { class: 'al-track al-audio' },
        h('button', { type: 'button', class: 'al-row', dataset: { k: `track-${label}` }, onclick: () => { side = 'alert'; drawInspector(); inspector.querySelector(`[data-k="${open}"]`)?.focus(); } }, icon(ic, 16), h('span', {}, label)),
        h('div', { class: 'al-lane' }, h('div', { class: 'al-clip al-audio-clip', style: { width: `${clamp((ms / total) * 100, 4, 100)}%` } }, waveform(seed, 60))));
      const sound = SW.state.media.find((m) => m.id === alert.sound);
      if (sound) rows.unshift(audio('Sound', 'volume', sound.seconds * 1000, sound.name.length, 'sound'));
      if (alert.voice && alert.voice.on && state !== 'neutral') rows.unshift(audio('Stimme', 'mic', v, 5, 'von'));
      if (v && state !== 'neutral') { const { at } = timing(); Object.assign(rows[0].querySelector('.al-audio-clip').style, { marginLeft: `${(at / total) * 100}%`, width: `${clamp((v / total) * 100, 4, 100 - (at / total) * 100)}%` }); }
      const shut = isFolded();
      work.classList.toggle('al-tl-shut', shut);
      timeline.replaceChildren(
        sizer,
        h('div', { class: 'al-tl-head' },
          iconBtn(raf ? 'stop' : 'play', raf ? 'Vorschau anhalten' : 'Vorschau abspielen (ohne Ton)', () => (raf ? stopPlay() : startPlay()), { dataset: { k: 'play' }, class: 'icon-btn al-play' }),
          iconBtn('replay', 'Wiederholen', () => { loop = !loop; drawTimeline(); }, { dataset: { k: 'loop' }, 'aria-pressed': String(loop) }),
          h('button', { type: 'button', class: 'al-token', 'aria-pressed': String(tonOn), dataset: { k: 'tl-sound' }, 'aria-label': 'Ton in der Vorschau', title: 'Ton in der Vorschau (im Entwurf stumm)', onclick: (e) => { tonOn = !tonOn; e.currentTarget.setAttribute('aria-pressed', String(tonOn)); } }, icon('mic', 14)),
          h('span', { class: 'al-readout al-tab', title: 'Abspielposition, sichtbare Dauer, Start der Sprachausgabe' }, h('span', {}, sec(t ?? 0)), h('span', {}, `sichtbar ${sec(total)}`), v ? h('span', {}, `Stimme ab ${sec(timing().at)}`) : null),
          v > 0 && h('span', { class: 'al-say' }, segs('Länge der Beispielnachricht', [[0, 'Kurz'], [1, 'Mittel'], [2, 'Lang']], say, (n) => { say = n; setTime(null); drawTimeline(); timeline.querySelector(`[data-k="say-${n}"]`).focus(); }, 'say')),
          h('button', { type: 'button', class: 'btn btn-quiet al-tl-fold', 'aria-expanded': String(!shut), title: shut ? 'Spuren zeigen' : 'Spuren einklappen', 'aria-expanded': String(!shut), dataset: { k: 'tl-fold' }, onclick: () => { folded = !shut; drawTimeline(); fit(); timeline.querySelector('[data-k="tl-fold"]').focus(); } }, shut ? 'Spuren zeigen' : 'Einklappen'),
          h('label', { class: 'al-dur' }, 'Dauer', h('input', { type: 'number', min: 0.5, max: alert.exact ? 30 : 60, step: 'any', value: alert.duration / 1000, disabled: alert.durationMode === 'media', title: alert.durationMode === 'media' ? 'Folgt dem Medium, ändern im Reiter „Alert“' : undefined, dataset: { k: 'dur' }, onchange: (e) => mutate('', () => { alert.duration = Math.round(clamp(Number(e.target.value) || alert.duration / 1000, 0.5, alert.exact ? 30 : 60) * 1000); }) }), 's')),
        h('div', { class: 'al-ruler' }, scrubber, h('div', { class: 'al-ticks al-tab', 'aria-hidden': 'true' }, [0, 0.25, 0.5, 0.75, 1].map((f) => h('span', {}, sec(total * f))))),
        h('div', { class: 'al-tracks' }, h('div', { class: 'al-tracklist' }, rows, h('div', { class: 'al-headlane', 'aria-hidden': 'true' }, head))));
      const tracks = timeline.querySelector('.al-tracks');
      tracks.scrollTop = oldTop;
      if (revealedTrack !== selId && tracks.clientHeight) { reveal(tracks, tracks.querySelector('.al-track.al-on')); revealedTrack = selId; }
      if (focus) { const el = timeline.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (el) el.focus({ preventScroll: true }); }
    }

    function refresh(skip) {
      const active = document.activeElement;
      const focus = active && page.contains(active) && active.dataset.k;
      if (selId && !sel()) selId = undefined;
      drawStateBar();
      drawLayers();
      drawToolbar();
      if (skip !== 'inspector') drawInspector();
      drawCanvas();
      drawTimeline();
      undoBtn.disabled = !hist.undo.length;
      redoBtn.disabled = !hist.redo.length;
      if (focus && document.activeElement !== active) { const el = page.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (el) el.focus({ preventScroll: true }); }
    }

    function onKey(e) {
      if (!page.isConnected || editing || e.defaultPrevented) return;
      const el = e.target;
      if (el.closest && el.closest('input, textarea, select, [contenteditable], dialog, [role="dialog"], [role="menu"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const l = sel();
      const run = (fn) => { e.preventDefault(); fn(); };
      if (mod && key === 'z') return run(() => (e.shiftKey ? travel(hist.redo, hist.undo) : travel(hist.undo, hist.redo)));
      if (mod && key === 'd') return run(() => paste(l));
      if (mod && key === 'c' && l && !String(getSelection())) return run(copy);
      if (mod && key === 'v') return run(() => paste());
      if (mod || e.altKey) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && (scroll.contains(el) || el.matches?.('.al-row[aria-pressed="true"]'))) return run(del); // Leinwand oder gewählte Ebenenzeile
      if (e.key === 'Escape' && l) return run(() => select(null));
      const s = e.shiftKey ? 5 : 0.5;
      const d = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key];
      // Pfeile gehören der Ebene nur auf Leinwand, Ebenenliste oder ohne Fokus
      if (d && l && !l.locked && (el === document.body || canvasHost.contains(el) || layersBox.contains(el))) {
        run(() => mutate(`nudge-${l.id}`, () => { l.x = r1(clamp(l.x + d[0], -50, 150)); l.y = r1(clamp(l.y + d[1], -50, 150)); }));
      }
    }

    /* Strg/Cmd+Mausrad zoomt */
    scroll.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoom = clamp((zoom || 1) - Math.sign(e.deltaY) * 0.1, 0.5, 3); fit(); }, { passive: false });
    addEventListener('keydown', onKey);
    const ro = new ResizeObserver(() => { fit(); cue(); });
    ro.observe(scroll);
    ro.observe(inspector);
    fit();
    refresh();
    document.fonts.ready.then(() => { if (page.isConnected) drawCanvas(); });

    SW.saveText('alerts', 'Alert gespeichert.'); // A-77; der Kern speichert alle Entwürfe zusammen
    const offSave = SW.on('change', drawStatus);
    return () => { offSave(); cancelAnimationFrame(raf); ro.disconnect(); removeEventListener('keydown', onKey); };
  }

  SW.place('alerts', {
    title: 'Alerts',
    render(root, params) {
      let cleanup = null;
      let shown = demoState();
      const draw = () => {
        validate();
      const alert = params.id != null && findAlert(params.id);
        if (!alert && doomed.size) cleanup = removeView(root);
        else cleanup = alert ? editor(root, alert, params) : params.tab === 'scene' ? scene(root) : gallery(root, params);
      };
      draw();
      const off = SW.on('change', () => { if (demoState() === shown) return; shown = demoState(); if (cleanup) cleanup(); cleanup = null; draw(); });
      return () => { off(); if (cleanup) cleanup(); };
    },
  });
})();
