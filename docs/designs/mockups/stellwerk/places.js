/* Orte „Material“ und „Kanal“. */
(() => {
  const h = SW.h;
  const NS = 'http://www.w3.org/2000/svg';
  const DAY = 864e5;
  const svg = (tag, attrs, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };
  const uid = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const empty = () => SW.demo === 'empty';
  const PLAIN = new Set(['plus', 'close', 'trash', 'replay', 'search', 'upload', 'check', 'copy', 'link', 'edit', 'log', 'undo', 'list', 'alerts']); // Aktionen: der Text reicht
  const btn = (icon, label, run, cls = '', props = {}) => h('button', { class: `btn ${cls}`, type: 'button', onclick: run, ...props }, PLAIN.has(icon) ? null : SW.icon(icon, 18), label);
  const iconBtn = (icon, label, run, props = {}) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick: run, ...props }, SW.icon(icon, 18));
  const hueOf = (name) => [...String(name)].reduce((s, c) => s + c.charCodeAt(0) * 7, 0) % 360;
  const mono = (name) => h('span', { class: 'pl-mono', style: { '--hue': String(hueOf(name)) }, 'aria-hidden': 'true' }, String(name).slice(0, 2));
  const note = (text, cls = 'muted') => h('p', { class: `pl-note ${cls}` }, text);
  const toggle = (label, on, set, disabled) => {
    const b = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, disabled: disabled || null, onclick: () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); set(v); } });
    return h('div', { class: 'pl-switchrow' }, h('span', {}, label), b);
  };
  const search = (label, value, set, max) => h('label', { class: 'pl-search' }, SW.icon('search', 16), h('input', { type: 'search', placeholder: label, 'aria-label': label, value, maxlength: max || null, oninput: (e) => set(e.target.value) }));

  function copy(text, ok, failed = 'Die URL konnte nicht kopiert werden.') {
    const fail = () => SW.toast(failed, { icon: 'warning' });
    if (!navigator.clipboard) return fail();
    navigator.clipboard.writeText(text).then(() => SW.toast(ok, { icon: 'copy' }), fail);
  }

  /* Änderungsverlauf: Eintrag mit Rückweg */
  const entry = (action, kind, name, fields = []) => ({ who: 'Du', action, items: [{ kind, name, fields }] });
  const record = (kind, name, label, before, after, undo) => SW.record?.(entry('update', kind, name, [{ label, before: String(before), after: String(after) }]), undo);
  // Was über die Speicherleiste läuft, kommt erst beim Speichern ins Protokoll; „Verwerfen“ stellt den alten Wert her, dann bleibt nichts.
  const pending = new Map();
  const later = (area, kind, name, label, get, set, show = String) => {
    const key = `${area} ${label}`;
    if (!pending.has(key)) pending.set(key, { area, kind, name, label, get, set, show, before: structuredClone(get()) });
  };
  SW.on('change', () => {
    for (const [key, p] of pending) {
      if (SW.state.dirty.has(p.area)) continue;
      pending.delete(key);
      const after = p.get();
      if (JSON.stringify(after) !== JSON.stringify(p.before)) record(p.kind, p.name, p.label, p.show(p.before), p.show(after), () => { p.set(p.before); SW.changed(p.area); });
    }
  });
  // Ungültiger Wert im Feld: Speichern gesperrt, nirgends steht „Gespeichert“
  const invalid = (area, on) => { SW.invalid(area, on); if (on) SW.changed(area); };
  // Verschwindet das fokussierte Element, bleibt die Tastatur in der Ansicht
  const rescue = () => setTimeout(() => { if (document.activeElement === document.body) [...document.querySelectorAll('.pl-body input:not([type="file"]), .pl-body button')].find((e) => !e.disabled && e.checkVisibility({ visibilityProperty: true }))?.focus({ preventScroll: true }); }, 300);
  // Löschen: immer genau ein Dialog; läuft der Stream, steht der Hinweis darin
  const ask = (o, run) => SW.whenLive({ kind: 'delete', always: true, ...o }, run);
  function removed(text, kind, name, back) {
    const undo = () => { back(); rescue(); };
    rescue();
    if (SW.removed) return SW.removed(text, entry('delete', kind, name), undo);
    SW.toast(text, { icon: 'trash', action: 'Rückgängig', onAction: undo });
  }

  /* Entfernen mit Rückgängig, einzeln oder gesammelt */
  function remove(arr, items, area, kind, name, paint, text) {
    const gone = [].concat(items).map((item) => [arr.indexOf(item), item]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]);
    if (!gone.length) return;
    for (let i = gone.length - 1; i >= 0; i--) arr.splice(gone[i][0], 1);
    SW.changed(area);
    paint();
    removed(text, kind, name, () => { gone.forEach(([i, item]) => arr.splice(i, 0, item)); SW.changed(area); paint(); });
  }

  // wie counter_name_tombstones im Server: die Kennung gelöschter Zähler wird nicht neu vergeben
  const goneKeys = new Set();

  /* Seiten über der Liste */
  const pageNo = (total, size, page) => (total > size ? ` · Seite ${page + 1} von ${Math.ceil(total / size)}` : '');
  function pager(total, size, page, go) {
    const pages = Math.ceil(total / size);
    if (pages < 2) return ''; // eine Seite braucht kein Blättern
    const step = (icon, label, to) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, disabled: to < 0 || to >= pages || null, onclick: () => go(to) }, SW.icon(icon, 18));
    return h('span', { class: 'pl-pager' }, step('left', 'Vorherige Seite', page - 1), step('right', 'Nächste Seite', page + 1));
  }

  /* „Benutzt von“: zwei nennen, Rest hinter +n */
  function usedBy(entries, shown = 2) {
    if (!entries.length) return h('div', { class: 'pl-used' }, h('span', { class: 'muted' }, 'Nicht verwendet'));
    const link = (e) => h('button', { class: 'pl-link', type: 'button', title: e.label, dataset: e.ev ? { ev: e.ev } : {}, onclick: e.go }, SW.icon(e.icon, 14), h('span', {}, e.label));
    const more = entries.length > shown ? h('button', { class: 'pl-more', type: 'button', 'aria-label': `Alle ${entries.length} Verwendungen zeigen`,
      onclick: () => SW.popover(more, h('div', { class: 'pl-allused' }, entries.map(link)), { label: 'Benutzt von' }) }, `+${entries.length - shown}`) : null;
    return h('div', { class: 'pl-used' }, h('span', { class: 'muted' }, 'Benutzt von'), entries.slice(0, shown).map(link), more);
  }
  const alertRef = (a) => ({ label: a.name, ev: a.ev, icon: a.ev, go: () => SW.go('alerts', { id: a.id }) });
  const ruleRef = (r) => ({ label: r.name || 'Unbenannt', ev: r.ev, icon: r.ev, go: () => SW.go('rules', { ev: r.ev, rule: r.id }) });

  /* Verwendung wird aus Regeln und Alerts gelesen, nie aus gespeicherten Merkern: danach wird gelöscht */
  const slug = (t) => String(t).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  // Schlüssel wie auf dem Server: gelöschte bleiben gesperrt, ein neuer Zähler bekommt dann -2. Auch die Regeln nutzen beides.
  SW.counterDeleted = (k) => goneKeys.has(`${SW.state.channel}:${k}`);
  SW.counterKey = (v) => { let k = slug(v); for (let n = 2; SW.counterDeleted(k) || SW.state.counters.some((c) => slug(c.key || c.name) === k); n += 1) k = `${slug(v).slice(0, 29)}-${n}`; return k; };
  const condList = (c) => c.value?.list_id ?? (c.field === 'list' ? c.value?.list ?? c.list ?? c.value : null);
  // Entwurf und Speicherstand zusammen, je Regel einmal: wer eine gespeicherte Regel nur im Entwurf löst, darf noch nicht löschen
const bothRules = (test) => { const seen = new Set(); return [...SW.state.rules, ...(SW.savedRules?.() || [])].filter((r) => !seen.has(r.id) && test(r) && seen.add(r.id)); };
const listRules = (list) => bothRules((r) => (r.conds || []).some((c) => condList(c) === list.id || (list.system && c.field === 'ctx.blocked')));
  const counterRef = (x) => (x.kind === 'counter' ? x.counter ?? String(x.text).replace(/\s*(Zähler)?\s*[+-]\d+$/, '') : x.count_as);
  const counterUses = (c) => bothRules((r) => [r, ...(r.outs || [])].flatMap((o) => o.extras || []).some((x) => counterRef(x) && slug(counterRef(x)) === slug(c.key || c.name)));
  const mediaRefs = (m) => SW.mediaUse(m.id);
SW.on('change', () => {
  const stuck = SW.state.media.filter((m) => m.trashedAt && SW.mediaUse(m.id).length);
  if (!stuck.length) return;
  stuck.forEach((m) => { m.trashedAt = null; });
  SW.changed('media');
  SW.toast(`Medium wird noch verwendet und bleibt in der Bibliothek: ${stuck.map((m) => m.name).join(', ')}`, { icon: 'warning' });
}); // jede Fundstelle, auch Ebenen und Szenenhintergrund
  const inUse = (m) => mediaRefs(m).length > 0;

  /* Entwurf: Lade- und Fehlerzustände eines Reiters von Hand zeigen */
  let sim = '';
  const failed = (text, label, retry) => h('div', { class: 'pl-fail', role: 'alert' }, SW.icon('warning', 24), h('strong', {}, text), label ? btn('replay', label, retry) : null);

  // Rückgängig greift auf den heutigen Stand, auch wenn der Bereich inzwischen neu geladen wurde
  const current = (area, o) => SW.state[area].find((x) => x.id === o.id) || o;

  /* Name an Ort und Stelle ändern: Enter speichert, Escape bricht ab */
  function editable(item, o) {
    const box = h('span', { class: 'pl-name' });
    const show = (focus) => {
      const b = h('button', { class: 'pl-name-btn', type: 'button', title: item.name, 'aria-label': `${o.what} ${item.name} umbenennen`, onclick: edit }, h('span', {}, item.name), SW.icon('edit', 14));
      box.replaceChildren(b);
      if (focus) b.focus();
    };
    function edit() {
      let done = false;
      const input = h('input', { class: 'pl-name-input', type: 'text', value: item.name, maxlength: o.max, placeholder: o.placeholder || null, 'aria-label': `${o.field} ${item.name}` });
      // der Grund steht am Feld und schiebt nichts
      const why = h('span', { class: 'pl-error pl-name-err', role: 'alert', id: `pl-why-${item.id}` });
      const problemOf = (v) => (!v ? o.missing : v !== item.name && o.taken?.(v)) || '';
      const check = () => {
        const problem = problemOf(input.value.trim());
        why.textContent = problem;
        ok.disabled = !!problem;
        input.setAttribute('aria-invalid', String(!!problem));
      };
      input.setAttribute('aria-describedby', why.id);
      input.addEventListener('input', check);
      const close = (save, focus) => {
        if (done) return;
        const v = input.value.trim();
        const before = item.name;
        if (save && v !== before) {
          const problem = problemOf(v);
          if (problem) { if (focus) return check(); SW.toast(`${problem} Der Name bleibt unverändert.`, { icon: 'warning' }); save = false; }
        }
        done = true;
        const changed = save && v && v !== before;
        const apply = () => {
          if (o.kind === 'counter') item.key ??= before; // Regeln zählen weiter in diesen Zähler
          item.name = v;
          SW.changed(o.area);
          record(o.kind, v, 'Name', before, v, () => { current(o.area, item).name = before; SW.changed(o.area); o.after?.(); });
          SW.toast(o.saved, { icon: 'check' });
          show(focus);
          o.after?.();
          rescue();
        };
        show(focus);
        if (changed) apply();
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(true, true); } if (e.key === 'Escape') { e.stopPropagation(); close(false, true); } });
      const act = (text, save) => h('button', { class: `btn${save ? '' : ' btn-quiet'}`, type: 'button', 'aria-label': `${text}: ${o.what} ${item.name}`, onclick: () => close(save, true) }, text);
      const ok = act('Speichern', true);
      const no = act('Abbrechen', false);
      box.onfocusout = (e) => { if (!box.contains(e.relatedTarget)) close(true, false); };
      for (const b of [ok, no]) b.addEventListener('mousedown', (e) => e.preventDefault()); // Klick darf nicht vorher speichern
      box.replaceChildren(input, ok, no, why);
      check();
      input.focus();
      input.select();
    }
    show(false);
    return box;
  }

  /* Am Handy hinter einem Knopf, sonst offen in der Werkzeugzeile */
  function foldable(text, ...kids) {
    const box = h('div', { class: 'pl-fold' }, kids);
    const toggleBtn = h('button', { class: 'btn pl-foldbtn', type: 'button', 'aria-expanded': 'false', onclick: () => toggleBtn.setAttribute('aria-expanded', String(box.classList.toggle('pl-open'))) }, SW.icon('filter', 16), text);
    return [toggleBtn, box];
  }

  /* ---------- Medien ---------- */
  const LIMIT = { file: 50 * 1024 * 1024, count: 100, total: 500 * 1024 * 1024, days: 30 };
  const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/webm', 'video/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-wav'];
  const KINDS = { all: ['Alle', 'material'], image: ['Bild', 'image'], sound: ['Audio', 'volume'], video: ['Video', 'video'] };
  const media = { q: '', kind: 'all', sort: 'new', unused: false, broken: false, trash: false, picked: new Set(), multi: false, id: null, shown: 96 };
  const bytes = (m) => Number(m.size) || 0;
  const sumBytes = (list) => list.reduce((n, m) => n + bytes(m), 0);
  const fmt = (b) => (!b ? '0' : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB` : `${SW.num(Math.max(1, Math.round(b / 1024)))} kB`);
  const secs = (n) => `${Number(n).toLocaleString('de-DE', { maximumFractionDigits: 3 })} s`;
  const mss = (n) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
  const library = () => SW.state.media.filter((m) => !m.trashedAt);
  const trashed = () => SW.state.media.filter((m) => m.trashedAt);
  const daysLeft = (m) => Math.max(0, LIMIT.days - Math.floor((Date.now() - new Date(m.trashedAt)) / DAY));
  const isMp4 = (m) => m.kind === 'video' && (m.type === 'video/mp4' || /\.mp4$/i.test(m.name));

  function wave(seed, n) {
    let x = seed || 7;
    const root = svg('svg', { viewBox: `0 0 ${n * 4} 60`, preserveAspectRatio: 'none', class: 'pl-wave', 'aria-hidden': 'true' });
    for (let i = 0; i < n; i++) {
      x = (x * 97 + 41) % 233;
      const v = 4 + (x / 233) * 50 * Math.sin((Math.PI * (i + 1)) / (n + 1));
      root.append(svg('rect', { x: i * 4, y: 30 - v / 2, width: 2.4, height: v, rx: 1.2 }));
    }
    return root;
  }
  function picture(hue, shift = 0) {
    const a = (hue * 7) % 60;
    return svg('svg', { viewBox: '0 0 160 90', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' },
      svg('circle', { cx: 40 + a + shift * 9, cy: 30, r: 16 + (hue % 12), fill: `hsl(${(hue + 40) % 360} 70% 72%)` }),
      svg('path', { d: `M0 ${60 + (hue % 15)} L${50 + a} ${35 + (hue % 20)} L${110 + (hue % 20)} 90 H0Z`, fill: `hsl(${hue} 45% 45%)` }),
      svg('path', { d: `M60 90 L${110 + (a % 20)} ${48 + (hue % 18)} L160 ${72 + (a % 14)} V90Z`, fill: `hsl(${(hue + 320) % 360} 40% 32%)` }));
  }
  const drawArt = (box, m) => box.prepend(m.kind === 'sound' ? wave(((m.hue || 0) + m.name.length * 31) % 233, 40) : picture(m.hue ?? 180));
  const playToggle = (label) => {
    const b = h('button', { class: 'pl-play', type: 'button', 'aria-label': label, 'aria-pressed': 'false', onclick: () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      b.replaceChildren(SW.icon(on ? 'stop' : 'play', 18), on ? 'Anhalten' : 'Abspielen');
      if (on) SW.toast('Im Entwurf ohne Ton und Bewegtbild', { icon: 'volume' });
    } }, SW.icon('play', 18), 'Abspielen');
    return b;
  };

  /* Zuschneiden: Zahlenfelder in Sekunden, dazu Regler; „Start hier“ übernimmt die Reglerstellung */
  function trimDialog(m, after, serverError = '') {
    const len = m.seconds || null;
    const max = len || 60;
    const num = (name, placeholder) => h('input', { type: 'number', min: 0, step: 0.1, placeholder, 'aria-label': name });
    const start = num('Start bei', '0,0');
    const end = num('Ende bei', 'Ende');
    if (m.trim?.from) start.value = m.trim.from;
    if (m.trim?.to != null && m.trim.to !== len) end.value = m.trim.to;
    let at = m.trim?.from || 0;
    const out = h('p', { class: 'pl-cut', 'aria-live': 'polite' });
    const err = h('p', { class: 'pl-error', role: 'alert' });
    const strip = h('div', { class: 'pl-strip', 'aria-hidden': 'true' }, Array.from({ length: 10 }, (_, i) => h('span', { style: { '--hue': String(m.hue ?? 180) } }, picture(m.hue ?? 180, i - 5))));
    const shadeL = h('i', { class: 'pl-shade pl-shade-l' });
    const shadeR = h('i', { class: 'pl-shade pl-shade-r' });
    const pos = h('input', { type: 'range', min: 0, max, step: 0.1, value: at, 'aria-label': 'Stelle im Video', oninput: () => { at = Number(pos.value); where.textContent = secs(at); } });
    const where = h('span', { class: 'mono' }, secs(at));
    const read = () => ({ from: start.value === '' ? 0 : Number(start.value), to: end.value === '' ? null : Number(end.value) });
    const problem = () => {
      const { from, to } = read();
      if (from < 0 || (to != null && to < 0) || start.validity.badInput || end.validity.badInput) return 'Gib eine Zahl ab 0 ein.';
      if (len && from >= len) return '„Start bei“ liegt hinter dem Ende des Videos.';
      if (to != null && to <= from) return '„Ende bei“ muss nach „Start bei“ liegen.';
      if (to != null && to - from < 1) return 'Der Ausschnitt muss mindestens 1 Sekunde lang sein.';
      if (!len && from > 0 && to == null) return 'Bei diesem Video braucht der Ausschnitt ein „Ende bei“.';
      return '';
    };
    const listen = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: () => {
      const on = listen.getAttribute('aria-pressed') !== 'true';
      listen.setAttribute('aria-pressed', String(on));
      listen.replaceChildren(SW.icon(on ? 'stop' : 'play', 18), on ? 'Anhalten' : 'Ausschnitt abspielen');
    } }, SW.icon('play', 18), 'Ausschnitt abspielen');
    let save = null;
    const paint = () => {
      const { from, to } = read();
      const bad = problem();
      err.textContent = bad || serverError;
      shadeL.style.width = `${Math.min(100, (from / max) * 100)}%`;
      shadeR.style.width = `${to == null ? 0 : Math.max(0, 100 - (to / max) * 100)}%`;
      out.textContent = `Ausschnitt: ${bad ? '–' : !from && to == null ? 'ganzes Video' : to == null ? (len ? secs(len - from) : 'höchstens 60 s') : secs(to - from)}`;
      listen.disabled = !!bad;
      reset.disabled = start.value === '' && end.value === '';
      const changed = from !== (m.trim?.from || 0) || (to ?? len) !== (m.trim?.to ?? len);
      if (save) save.disabled = !!bad || !changed;
    };
    const reset = btn('undo', 'Zurücksetzen', () => { start.value = ''; end.value = ''; paint(); }, 'btn-quiet');
    const take = (input, text, what) => btn('clock', text, () => { input.value = what === 'to' && at >= max ? '' : Math.round(at * 10) / 10; paint(); }, '', { 'aria-label': `Aktuelle Stelle als ${what === 'to' ? 'Ende' : 'Start'} übernehmen` });
    start.addEventListener('input', paint);
    end.addEventListener('input', paint);
    const body = h('div', { class: 'pl-trim' },
      h('p', { class: 'muted' }, `${m.name}. ${!len ? 'Länge des Videos unbekannt' : len >= 60 ? 'Video: mindestens 60,0 s' : `Video: ${secs(len)}`}`),
      h('div', { class: 'pl-stripbox' }, strip, shadeL, shadeR),
      h('div', { class: 'pl-trimrow' }, pos, where),
      [['Start bei', start, take(start, 'Start hier', 'from')], ['Ende bei', end, take(end, 'Ende hier', 'to')]].map(([text, input, b]) => h('div', { class: 'pl-trimrow' }, h('span', {}, text), input, h('span', { class: 'muted' }, 's'), b)),
      err, out, h('div', { class: 'pl-trimrow' }, listen, reset),
      h('p', { class: 'muted' }, 'Gilt in allen Alerts, die dieses Video zeigen. Die Datei bleibt unverändert.'));
    SW.dialog({ title: 'Video zuschneiden', body, actions: [{ label: 'Abbrechen' }, { label: 'Speichern', primary: true, run: () => {
      if (problem()) return false;
      const { from, to } = read();
      setTimeout(() => SW.whenLive('save', () => {
      const before = m.trim;
      m.trim = from > 0 || (to != null && to !== len) ? { from, to: to ?? len } : null;
      SW.changed('media');
      record('media', m.name, 'Zuschnitt', before ? `${secs(before.from)} bis ${secs(before.to)}` : 'ganzes Video', m.trim ? `${secs(from)} bis ${to == null ? 'Ende' : secs(to)}` : 'ganzes Video', () => { m.trim = before; SW.changed('media'); after(); });
      SW.toast(m.trim ? 'Zuschnitt gespeichert.' : 'Zuschnitt entfernt.', { icon: 'check' });
      after();
      }), 0);
    } }] });
    save = body.closest('dialog').querySelector('footer .btn-primary');
    paint();
  }

  /* Auch der Alert-Editor schneidet hier zu, ohne den Ort zu wechseln */
  SW.trimDialog = (mediaId, after = () => {}) => {
    const m = SW.state.media.find((x) => x.id === mediaId);
    if (!m || m.kind !== 'video') return SW.toast('Nur Videos lassen sich zuschneiden.', { icon: 'warning' });
    if (m.trashedAt || m.missing) return SW.toast('Das Video gibt es nicht mehr.', { icon: 'warning' });
    trimDialog(m, after);
  };

  function mediaTab(body, params) {
    if (params.view) media.trash = params.view === 'trash';
    const grid = h('ul', { class: 'pl-sheet' });
    const tracks = h('ul', { class: 'pl-tracks' });
    const meter = h('div', { class: 'pl-meter' });
    const count = h('span', { class: 'muted', 'aria-live': 'polite' });
    const bulk = h('div', { class: 'pl-bulk', role: 'group', 'aria-label': 'Auswahl' });
    const more = h('div', { class: 'pl-sentinel' });
    const store = () => (empty() ? [] : library());
    const bin = () => (empty() ? [] : trashed());
    const mayPurge = () => SW.state.superAdmin || SW.state.channels?.find((c) => c.id === SW.state.channel)?.role !== 'manager';

    // Vorschauen erst zeichnen, wenn sie sichtbar werden
    const drawn = new WeakMap();
    const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (!e.isIntersecting) return;
      seen.unobserve(e.target);
      drawArt(e.target, drawn.get(e.target));
    }), { rootMargin: '300px' });
    const loader = new IntersectionObserver(([e]) => { if (e.isIntersecting && more.dataset.more) { media.shown += 96; paint(); } }, { rootMargin: '300px' });
    loader.observe(more);

    /* Hochladen: nacheinander, ein gemeinsamer Fortschritt, Fehler einzeln */
    let uploadTimer = 0;
    let panel = null;
    function add(files) {
      const queue = [...files];
      if (!queue.length) return;
      clearInterval(uploadTimer);
      panel?.remove();
      const errors = h('ul', { class: 'pl-errors' });
      const bar = h('progress', { max: queue.length, value: 0, 'aria-label': 'Hochladen' });
      const title = h('strong', { role: 'status' });
      const extra = h('div', {});
      let i = 0;
      let ok = 0;
      const total = queue.length;
      const stop = () => clearInterval(uploadTimer);
      const cancel = btn('close', 'Abbrechen', () => {
        stop();
        const rest = queue.slice(i);
        title.textContent = `Abgebrochen, ${ok} von ${total} hochgeladen`;
        cancel.remove();
        extra.replaceChildren(btn('replay', `Erneut hochladen (${rest.length})`, () => add(rest)));
      }, 'btn-quiet');
      panel = h('div', { class: 'pl-upload' }, h('div', { class: 'pl-upload-head' }, title, iconBtn('close', 'Meldung schließen', () => { stop(); panel.remove(); })), bar, errors, extra, cancel);
      document.body.append(panel);
      const fail = (f, why, action) => errors.append(h('li', {}, SW.icon('warning', 14), h('span', { title: f.name }, f.name), h('span', { class: 'muted' }, why), action || null));
      const freeSpace = () => h('button', { class: 'pl-link', type: 'button', onclick: () => { media.trash = bin().length > 0; media.unused = !media.trash; reset(); } }, bin().length ? 'Papierkorb leeren' : 'Unbenutzte zeigen');
      const step = () => {
        const f = queue[i++];
        const kind = !TYPES.includes(f.type) ? null : f.type.startsWith('image/') ? 'image' : f.type.startsWith('audio/') ? 'sound' : 'video';
        const all = SW.state.media;
        if (!f.size) fail(f, 'Datei ist leer.');
        else if (f.size > LIMIT.file) fail(f, 'Datei ist größer als 50 MB.');
        else if (!kind) fail(f, 'Dateityp wird nicht unterstützt.');
        else if (all.length >= LIMIT.count || sumBytes(all) + f.size > LIMIT.total) fail(f, 'Passt nicht mehr in die Medien dieses Kanals (höchstens 100 Medien und 500 MB). Lösche Medien, die du nicht brauchst.', freeSpace());
        else { SW.state.media.unshift({ id: uid(), name: f.name.replace(/\.[^.]+$/, ''), kind, type: f.type, size: f.size, seconds: kind === 'image' ? null : 3, usedBy: [], hue: hueOf(f.name), trashedAt: null, missing: false }); ok++; SW.changed('media'); SW.toast('Medium hochgeladen', { icon: 'upload' }); }
        bar.value = i;
        title.textContent = i < total ? `Lade ${queue[i].name} hoch … (${i} von ${total})` : `${ok} von ${total} hochgeladen`;
        if (i < total) return;
        stop();
        cancel.remove();
        paint();
        if (ok === total) setTimeout(() => panel.remove(), 3000);
      };
      title.textContent = `Lade ${queue[0].name} hoch … (0 von ${total})`;
      uploadTimer = setInterval(step, 150);
    }
    const file = h('input', { type: 'file', multiple: true, accept: TYPES.join(','), hidden: true, onchange: () => { add(file.files); file.value = ''; } });

    const label = (items) => (items.length === 1 ? items[0].name : `${items.length} Dateien`);
    const usedNames = (m) => mediaRefs(m).map((r) => r.label);
    function untrash(items) {
      items.forEach((m) => { m.trashedAt = null; });
      media.picked.clear();
      SW.changed('media');
      paint();
    }
    function toTrash(picked) {
      const items = picked.filter((m) => !m.system && !usedNames(m).length);
      const blocked = picked.filter((m) => usedNames(m).length);
      if (!items.length) {
        const names = [...new Set(blocked.flatMap(usedNames))];
        if (names.length) SW.toast(`Medium wird noch verwendet: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` und ${names.length - 3} weitere` : ''}`, { icon: 'warning' });
        return;
      }
      ask({
        title: items.length === 1 ? `Medium „${items[0].name}“ löschen?` : `${items.length} Medien löschen?`,
        button: 'In den Papierkorb',
        text: `In den Papierkorb legen? 30 Tage zurückholbar.${blocked.length ? ` ${blocked.length === 1 ? 'Eine Datei wird' : `${blocked.length} Dateien werden`} noch verwendet und bleibt in der Bibliothek.` : ''}`,
      }, () => {
          if (items.some(inUse)) return toTrash(picked); // inzwischen verwendet: neu prüfen
          const now = new Date();
          items.forEach((m) => { m.trashedAt = now; m.deletedBy = 'Du'; media.picked.delete(m.id); });
          SW.changed('media');
          paint();
          removed(items.length === 1 ? 'Medium gelöscht.' : `${items.length} Medien gelöscht.`, 'media', label(items), () => untrash(items));
      });
    }
    function restore(items) {
      untrash(items);
      SW.record?.(entry('restore', 'media', label(items)), () => { items.forEach((m) => { m.trashedAt = new Date(); }); SW.changed('media'); paint(); });
      SW.toast(`${label(items)} zurückgeholt`, { icon: 'replay' });
    }
    const purge = (items) => SW.dialog({ title: items.length === 1 ? `${items[0].name} endgültig löschen?` : `${items.length} Dateien endgültig löschen?`, body: 'Das lässt sich nicht rückgängig machen.',
      actions: [{ label: 'Abbrechen' }, { label: 'Endgültig löschen', danger: true, run: () => {
        if (items.some(inUse)) return SW.toast(`Medium wird noch verwendet: ${items.flatMap(usedNames).slice(0, 3).join(', ')}`, { icon: 'warning' });
        for (const m of items) { SW.state.media.splice(SW.state.media.indexOf(m), 1); media.picked.delete(m.id); }
        SW.changed('media');
        paint();
      } }] });

    function replaceFile(m) {
      const pick = h('input', { type: 'file', accept: TYPES.join(','), onchange: () => {
        const f = pick.files[0];
        if (!f) return;
        if (f.size > LIMIT.file) return SW.toast('Datei ist größer als 50 MB.', { icon: 'warning' });
        Object.assign(m, { missing: false, size: f.size });
        SW.changed('media');
        paint();
        SW.toast(`${m.name} ersetzt`, { icon: 'upload' });
      } });
      pick.click();
    }

    const metaOf = (m) => [(KINDS[m.kind] || ['Medium'])[0], fmt(bytes(m)), m.seconds ? secs(m.trim ? m.trim.to - m.trim.from : m.seconds) : null, isMp4(m) ? 'Kein Alpha' : null,
      m.trim ? `${mss(m.trim.from)}–${m.trim.to < m.seconds ? mss(m.trim.to) : 'Ende'} · zugeschnitten` : null].filter(Boolean).join(' · ');
    const stateOf = (m) => {
      if (media.trash) { const left = daysLeft(m); return left === 1 ? 'noch 1 Tag' : `noch ${left} Tage`; }
      return m.missing ? 'Datei fehlt' : media.sort === 'size' ? fmt(bytes(m)) : '';
    };
    const several = () => media.multi || media.picked.size > 0;
    function choose(m, e) {
      if (several() || e.metaKey || e.ctrlKey || e.shiftKey) {
        media.picked.has(m.id) ? media.picked.delete(m.id) : media.picked.add(m.id);
      } else { media.id = m.id; side.classList.add('pl-open'); }
      paint();
      body.querySelector(`[data-id="${CSS.escape(m.id)}"]`)?.focus({ preventScroll: true });
    }
    const pickButton = (m, ...kids) => h('button', { class: 'pl-item', type: 'button', dataset: { id: m.id }, title: `${m.name}: ${metaOf(m)}`,
      'aria-pressed': String(several() ? media.picked.has(m.id) : media.id === m.id), onclick: (e) => choose(m, e) }, ...kids);
    const sheetItem = (m) => {
      const art = h('span', { class: `pl-art pl-art-${m.kind}`, style: { '--hue': String(m.hue ?? 180) } });
      if (m.missing) art.append(h('span', { class: 'pl-missing' }, 'Datei fehlt'));
      else { drawn.set(art, m); seen.observe(art); }
      const sub = m.missing ? '' : stateOf(m);
      return h('li', {}, pickButton(m, art, h('span', { class: 'pl-cap' }, m.name), sub ? h('small', { class: 'muted' }, sub) : null));
    };
    const trackItem = (m) => {
      const art = h('span', { class: 'pl-art pl-art-sound', 'aria-hidden': 'true' });
      if (!m.missing) { drawn.set(art, m); seen.observe(art); }
      return h('li', {}, pickButton(m, h('span', { class: 'pl-cap' }, m.name), art, h('span', { class: `mono ${m.missing || media.trash ? 'pl-soon' : 'muted'}` }, stateOf(m) || (m.seconds ? secs(m.seconds) : ''))));
    };

    let visible = [];
    const side = h('aside', { class: 'pl-detail', 'aria-label': 'Gewählte Datei' });
    function paintSide() {
      const pool = media.trash ? bin() : store();
      const m = pool.find((x) => x.id === media.id);
      const closer = iconBtn('close', 'Detail schließen', () => side.classList.remove('pl-open'), { class: 'icon-btn pl-close' });
      if (!m) {
        const big = [...pool].sort((a, b) => bytes(b) - bytes(a)).slice(0, 5);
        return side.replaceChildren(h('p', { class: 'pl-note muted' }, 'Wähle eine Datei für Vorschau, Verwendung, Schnitt und Name.'),
          big.length ? h('h3', {}, 'Größte Dateien') : '',
          big.length ? h('ul', { class: 'pl-feedlist' }, big.map((x) => h('li', {}, h('button', { class: 'pl-link', type: 'button', onclick: () => { media.id = x.id; paint(); side.classList.add('pl-open'); } }, h('span', {}, x.name)), h('span', { class: 'mono' }, fmt(bytes(x)))))) : '');
      }
      const art = h('div', { class: `pl-art pl-preview pl-art-${m.kind}`, style: { '--hue': String(m.hue ?? 180) } });
      if (m.missing) art.append(h('div', { class: 'pl-missing' }, 'Datei fehlt'));
      else drawArt(art, m);
      const refs = mediaRefs(m);
      side.replaceChildren(
        h('div', { class: 'pl-detail-head' }, media.trash || m.system ? h('h2', {}, m.name)
          : editable(m, { area: 'media', kind: 'media', what: 'Medium', field: 'Name von', max: 120, placeholder: 'Name eingeben', missing: 'Name eingeben', saved: 'Medienname gespeichert.', after: paint }), closer),
        art,
        h('p', { class: 'pl-note muted' }, metaOf(m)),
        media.trash ? h('p', { class: `pl-note ${daysLeft(m) < 4 ? 'pl-soon' : 'muted'}` }, `${stateOf(m)}, gelöscht von ${m.deletedBy || 'Du'}`)
          : h('div', {}, h('h3', {}, 'Verwendung'), refs.length ? h('ul', { class: 'pl-feedlist' }, refs.map((r) => h('li', {}, h('button', { class: 'pl-link', type: 'button', onclick: () => r.go() }, SW.icon(r.icon || 'alerts', 16), h('span', {}, r.label)))))
            : h('p', { class: 'pl-note muted' }, 'Nicht verwendet')),
        h('div', { class: 'pl-detail-actions' }, media.trash ? [
          h('button', { class: 'btn', type: 'button', onclick: () => restore([m]) }, 'Zurückholen'),
          mayPurge() && !m.system ? h('button', { class: 'btn btn-quiet pl-push pl-danger', type: 'button', onclick: () => purge([m]) }, 'Endgültig löschen') : null,
        ] : [
          m.missing ? h('button', { class: 'btn', type: 'button', onclick: () => replaceFile(m) }, 'Ersetzen') : m.kind !== 'image' ? playToggle(`${m.name} abspielen`) : null,
          m.kind === 'video' && !m.missing ? h('button', { class: 'btn', type: 'button', onclick: () => trimDialog(m, paint) }, 'Zuschneiden') : null,
          m.system ? null : h('button', { class: 'btn btn-quiet pl-push pl-danger', type: 'button', onclick: () => toTrash([m]) }, 'Löschen'),
        ]));
    }
    function paintBulk() {
      const picked = (media.trash ? bin() : store()).filter((m) => media.picked.has(m.id));
      bulk.classList.toggle('pl-on', picked.length > 0);
      bulk.replaceChildren(...(picked.length ? [
        h('strong', {}, `${picked.length} ausgewählt`),
        btn('check', `Alle ${visible.length} wählen`, () => { visible.forEach((m) => media.picked.add(m.id)); paint(); }),
        media.trash ? btn('replay', 'Zurückholen', () => restore(picked)) : null,
        media.trash ? (mayPurge() ? btn('trash', 'Endgültig löschen', () => purge(picked), 'btn-danger') : null) : btn('trash', 'Löschen', () => toTrash(picked), 'btn-danger'),
        btn('close', 'Aufheben', () => { media.picked.clear(); paint(); }, 'btn-quiet'),
      ].filter(Boolean) : []));
    }

    const link = (text, run) => h('button', { class: 'pl-link', type: 'button', onclick: run }, text);
    /* Unbenutzt, fehlend und Speicher stehen als eine Zeile Text */
    function paintLine() {
      const gone = bin();
      const stored = [...store(), ...gone];
      const sum = sumBytes(stored);
      const free = Math.floor(Math.max(0, LIMIT.total - sum) / 1024 / 1024);
      const share = Math.min(100, Math.round(Math.max(sum / LIMIT.total, stored.length / LIMIT.count) * 100));
      const warn = stored.length >= LIMIT.count ? 'Voll: Mehr als 100 eigene Medien sind nicht möglich. Lösche Medien, die du nicht brauchst.'
        : sum >= LIMIT.total ? 'Voll: Der Speicher ist belegt. Lösche Medien, die du nicht brauchst.' : share >= 90 ? 'Fast voll.' : '';
      const unusedFiles = store().filter((m) => !inUse(m) && !m.system && !m.missing);
      const broken = store().filter((m) => m.missing);
      const parts = Object.keys(KINDS).slice(1).map((k) => `${KINDS[k][0]} ${fmt(sumBytes(store().filter((m) => m.kind === k)))}`);
      const toBin = () => {
        const unusedFiles = store().filter((m) => !inUse(m) && !m.system && !m.missing); // erneut prüfen
        const now = new Date();
        unusedFiles.forEach((m) => { m.trashedAt = now; m.deletedBy = 'Du'; });
        media.picked.clear();
        media.unused = false;
        SW.changed('media');
        paint();
        removed(`${unusedFiles.length} unbenutzte Medien gelöscht.`, 'media', label(unusedFiles), () => untrash(unusedFiles));
      };
      const line = media.trash
        ? [h('span', {}, gone.length ? `${gone.length} im Papierkorb, ${fmt(sumBytes(gone))}, zählt bis zum Löschen mit.` : 'Der Papierkorb zählt zum Speicher.'),
          gone.length && mayPurge() ? link('Papierkorb leeren', () => purge(bin())) : null]
        : [unusedFiles.length ? h('span', {}, `${unusedFiles.length} unbenutzt (${fmt(sumBytes(unusedFiles))}) `, link(media.unused ? 'Alle zeigen' : 'Zeigen', () => { media.unused = !media.unused; media.broken = false; reset(); }))
          : h('span', {}, 'Jede Datei wird gebraucht.', media.unused ? link('Alle zeigen', () => { media.unused = false; reset(); }) : null),
          media.unused && unusedFiles.length ? h('button', { class: 'btn', type: 'button', title: '30 Tage zurückholbar', onclick: () => SW.whenLive('delete', toBin) }, `${unusedFiles.length} in den Papierkorb`) : null,
          broken.length ? h('span', { class: 'pl-soon' }, `${broken.length === 1 ? '1 Datei fehlt' : `${broken.length} Dateien fehlen`} `, link(media.broken ? 'Alle zeigen' : 'Ansehen', () => { media.broken = !media.broken; media.unused = false; if (media.broken) media.id = broken[0].id; reset(); })) : null];
      meter.replaceChildren(...[...line,
        h('span', { class: 'pl-push muted', title: `${parts.join(', ')}, Papierkorb ${fmt(sumBytes(gone))}. Bis zu 50 MB je Datei.` }, `${stored.length} von ${LIMIT.count} eigenen Medien, ${fmt(sum)} von 500 MB belegt, ${free} MB frei`),
        h('span', { class: 'pl-bar', role: 'meter', 'aria-label': 'Belegung der Medien', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': share }, h('i', { style: { width: `${share}%` } })),
        warn ? h('span', { class: 'pl-soon pl-warnline' }, `${warn} `, gone.length && !media.trash ? link('Papierkorb leeren', () => view(true)) : null) : null,
        sim === 'deleting' ? h('span', { class: 'muted' }, '1 davon wird noch gelöscht.') : null].filter(Boolean));
      // ohne Auslastungsdaten (lädt, Fehler, älterer Worker) nur die Grenzen
      if (sim === 'nousage' || sim === 'load') meter.replaceChildren(h('span', { class: 'pl-push muted' }, 'Bis zu 100 eigene Medien · 500 MB je Kanal'), h('span', { class: 'pl-bar', 'aria-hidden': 'true' }));
    }

    function paint() {
      const all = media.trash ? bin() : store();
      visible = all.filter((m) => (media.kind === 'all' || m.kind === media.kind) && (!media.unused || media.trash || !inUse(m)) && (!media.broken || media.trash || m.missing) && m.name.toLowerCase().includes(media.q.toLowerCase()));
      // „Neueste“ ist die gespeicherte Reihenfolge, neue Dateien stehen vorn
      if (media.sort !== 'new') visible.sort((a, b) => (media.sort === 'size' ? bytes(b) - bytes(a) : a.name.localeCompare(b.name, 'de', { numeric: true })));
      seen.disconnect();
      binBtn.textContent = media.trash ? 'Zur Bibliothek' : `Papierkorb (${bin().length})`;
      allBin.hidden = !media.trash;
      selectMode.setAttribute('aria-pressed', String(media.multi));
      paintLine();
      const failedLoad = sim === 'load';
      const page = failedLoad ? [] : visible.slice(0, media.shown);
      grid.replaceChildren(...page.filter((m) => m.kind !== 'sound').map(sheetItem));
      tracks.replaceChildren(...page.filter((m) => m.kind === 'sound').map(trackItem));
      none.replaceChildren(...[failedLoad ? failed('Medien konnten nicht geladen werden.', 'Erneut laden', () => { sim = ''; paint(); })
        : visible.length ? null : SW.emptyState(all.length ? 'Nichts gefunden. Suche oder Filter ändern.' : media.trash ? 'Der Papierkorb ist leer.' : 'Noch keine Medien. Dateien hierher ziehen oder auswählen.', { icon: media.trash ? 'trash' : 'upload', action: all.length || media.trash ? null : 'Dateien auswählen', run: () => file.click() })].filter(Boolean));
      more.dataset.more = visible.length > media.shown ? '1' : '';
      more.textContent = more.dataset.more ? `Lädt weitere, ${media.shown} von ${visible.length} gezeigt` : '';
      count.textContent = visible.length === all.length ? '' : `${visible.length} von ${all.length} gezeigt`;
      paintBulk();
      paintSide();
    }

    const reset = () => { media.shown = 96; paint(); };
    const view = (trash) => { media.trash = trash; media.broken = false; media.picked.clear(); reset(); };
    const allBin = h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('changes', { tab: 'papierkorb' }) }, 'Ganzer Papierkorb');
    const binBtn = h('button', { class: 'pl-link', type: 'button', onclick: () => view(!media.trash) });
    const kindButtons = Object.entries(KINDS).map(([k, [text]]) => h('button', { type: 'button', 'aria-pressed': String(media.kind === k), dataset: { k },
      onclick: () => { media.kind = k; kindButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === k))); reset(); } }, text));
    const SORTS = [['new', 'Neueste'], ['name', 'Name'], ['size', 'Größe']];
    const sortText = () => `Nach ${{ new: 'Datum', name: 'Name', size: 'Größe' }[media.sort]}`;
    const sortBtn = h('button', { class: 'pl-link', type: 'button', 'aria-haspopup': 'menu', onclick: () => SW.menu(sortBtn, SORTS.map(([k, text]) => ({ icon: k === media.sort ? 'check' : 'none', label: text, run: () => { media.sort = k; sortBtn.textContent = sortText(); reset(); } }))) }, sortText());
    const none = h('div', {});
    const find = search('Medien suchen', media.q, (v) => { media.q = v; reset(); });
    const selectMode = h('button', { class: 'pl-link pl-toggle', type: 'button', onclick: () => { media.multi = !media.multi; if (!media.multi) media.picked.clear(); paint(); } }, 'Auswählen');
    body.append(
      h('div', { class: 'pl-toolbar pl-sticky pl-onerow' },
        find,
        foldable('Filter', h('div', { class: 'seg', role: 'group', 'aria-label': 'Art' }, kindButtons), sortBtn, selectMode, binBtn, allBin),
        h('button', { class: 'btn btn-primary pl-push pl-upbtn', type: 'button', onclick: () => file.click(), 'aria-label': 'Dateien auswählen', title: 'Dateien hierher ziehen oder auswählen. Bis zu 50 MB je Datei. Bilder, Videos und Audio für deine Alerts.' }, SW.icon('upload', 18), h('span', {}, 'Dateien auswählen')), file),
      h('div', { class: 'pl-under' }, meter, count),
      h('p', { class: 'pl-note muted pl-mintro' }, 'Bilder, Videos und Audio für deine Alerts.'),
      h('div', { class: 'pl-master' }, h('div', { class: 'pl-col' }, grid, tracks, none, more), side), bulk);
    paint();
    if (sim === 'upload') {
      panel = h('div', { class: 'pl-upload', role: 'alert' }, h('div', { class: 'pl-upload-head' }, h('strong', {}, '0 von 8 hochgeladen'), iconBtn('close', 'Meldung schließen', () => panel.remove())),
        h('ul', { class: 'pl-errors' }, ['Datei ist leer.', 'Datei ist größer als 50 MB.', 'Dateityp wird nicht unterstützt.', 'Die übertragene Dateigröße stimmt nicht mit der angekündigten Größe überein.', '„Clip“ passt nicht mehr in die Medien dieses Kanals (höchstens 100 Medien und 500 MB). Lösche Medien, die du nicht brauchst.', 'Das Medium konnte gerade nicht gespeichert werden. Bitte erneut versuchen.', 'Die Dateiinformationen konnten nicht gespeichert werden.', 'Upload fehlgeschlagen. Bitte Dateityp und Verbindung prüfen.'].map((t) => h('li', {}, SW.icon('warning', 14), t))));
      document.body.append(panel);
    }
    const deleteFailed = () => SW.toast('Medium konnte nicht gelöscht werden.', { icon: 'warning', action: 'Erneut versuchen', onAction: () => { sim = ''; const m = store().find((x) => !inUse(x)); if (m) toTrash([m]); } });
    if (sim === 'delete') deleteFailed();
    if (sim === 'trim-gone' || sim === 'trim-busy') {
      const video = store().find((m) => m.kind === 'video' && !m.missing);
      if (video) trimDialog(video, paint, sim === 'trim-gone' ? 'Das Video gibt es nicht mehr.' : 'Das Video wird gerade gelöscht.');
    }

    /* Ablagefläche erscheint erst, wenn Dateien über der Seite schweben */
    const veil = h('div', { class: 'pl-drop', hidden: true }, h('div', {}, SW.icon('upload', 48), h('strong', {}, 'Dateien hier ablegen'), h('span', {}, 'Bilder, Videos und Audio, bis zu 50 MB je Datei')));
    document.body.append(veil);
    let depth = 0;
    const isFiles = (e) => e.dataTransfer?.types.includes('Files');
    const handlers = {
      dragenter: (e) => { if (isFiles(e)) { e.preventDefault(); depth++; veil.hidden = false; } },
      dragover: (e) => { if (isFiles(e)) e.preventDefault(); },
      dragleave: (e) => { if (isFiles(e) && --depth <= 0) { depth = 0; veil.hidden = true; } },
      drop: (e) => { if (isFiles(e)) { e.preventDefault(); depth = 0; veil.hidden = true; add(e.dataTransfer.files); } },
    };
    for (const [k, fn] of Object.entries(handlers)) window.addEventListener(k, fn);
    const off = SW.on('change', (area) => { if (area !== 'media') paint(); });
    return () => {
      for (const [k, fn] of Object.entries(handlers)) window.removeEventListener(k, fn);
      off?.();
      clearInterval(uploadTimer);
      panel?.remove();
      seen.disconnect();
      loader.disconnect();
      veil.remove();
    };
  }

  /* ---------- Zähler ---------- */
  const GOAL_MAX = 1e9;
  const counterQuery = { q: '', id: null };

  const stepText = (x) => {
    const d = x.delta ?? Number(/[+-]\s*\d+$/.exec(x.text || '')?.[0]?.replace(/\s/g, '') || 1);
    return d === '{amount}' ? 'zählt die Menge dazu' : d < 0 ? `zieht ${-d} ab` : `zählt ${d} dazu`;
  };
  const feedsOf = (c) => counterUses(c).map((r) => ({ r, step: stepText([r, ...(r.outs || [])].flatMap((o) => o.extras || []).find((x) => counterRef(x) && slug(counterRef(x)) === slug(c.key || c.name)) || {}) }));
  const colorOf = (c) => SW.EV[counterUses(c)[0]?.ev]?.color || c.color || '#c9d3d0';

  function countersTab(body, params) {
    if (params.id) counterQuery.id = params.id;
    const list = h('ul', { class: 'pl-lines' });
    const detail = h('aside', { class: 'pl-detail', 'aria-label': 'Gewählter Zähler' });
    const arr = () => (empty() ? [] : SW.state.counters);
    const taken = (v, self) => (SW.state.counters.some((c) => c !== self && c.name.toLowerCase() === v.toLowerCase()) ? 'Diesen Namen gibt es schon.' : '');
    const name = h('input', { type: 'text', maxlength: 50, placeholder: 'Name des neuen Zählers', 'aria-describedby': 'pl-new-why' });
    const why = h('span', { class: 'pl-error pl-name-err', role: 'status', id: 'pl-new-why' });
    const keyOf = (c) => slug(c.key || c.name);
    const isDeleted = SW.counterDeleted, freeKey = SW.counterKey;
    name.addEventListener('input', () => {
      const v = name.value.trim();
      why.textContent = !v ? '' : taken(v) || (freeKey(v) !== slug(v) ? `${isDeleted(slug(v)) ? `„${slug(v)}“ gehörte einem gelöschten Zähler` : `Ein umbenannter Zähler nutzt „${slug(v)}“ noch`}. Neue Kennung: ${freeKey(v)}` : '');
    });
    const form = h('form', { class: 'pl-inline', onsubmit: (e) => {
      e.preventDefault();
      const v = name.value.trim();
      const problem = !v ? 'Gib einen Anzeigenamen ein.' : taken(v);
      if (problem) { why.textContent = problem; return name.focus(); }
      const c = { id: uid(), name: v, value: 0, goal: null, icon: 'target', color: '#c9d3d0' };
      if (freeKey(v) !== slug(v)) c.key = freeKey(v);
      why.textContent = '';
      SW.state.counters.unshift(c);
      counterQuery.id = c.id;
      name.value = '';
      SW.changed('counters');
      SW.record?.(entry('create', 'counter', v), () => { SW.state.counters.splice(SW.state.counters.indexOf(c), 1); SW.changed('counters'); });
      SW.toast('Zähler angelegt.', { icon: 'check' });
      paint();
    } }, h('label', { class: 'pl-newlabel' }, h('span', { class: 'sr-only' }, 'Name des neuen Zählers'), name), h('button', { class: 'btn btn-primary', type: 'submit' }, 'Zähler anlegen'), why);

    /* Wert ändern: sofort gespeichert, Zeile und Detail ziehen nach */
    const setValue = (c, v) => { c.value = Math.max(0, Math.round(v) || 0); SW.changed('counters'); };
    const stepper = (c) => h('span', { class: 'pl-step' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${c.name} verringern`, onclick: () => setValue(c, c.value - 1) }, SW.icon('minus', 18)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${c.name} erhöhen`, onclick: () => setValue(c, c.value + 1) }, SW.icon('plus', 18)));

    /* Strecke vom Start bis zur Endstation; ohne Ziel keine */
    const track = (c) => {
      if (c.goal == null) return h('span', { class: 'pl-run' }, h('button', { class: 'pl-link pl-setgoal', type: 'button', onclick: () => { counterQuery.id = c.id; paint(); detail.classList.add('pl-open'); detail.querySelector('[data-goal]')?.focus(); } }, 'Ziel setzen'));
      const done = Math.min(1, c.value / c.goal);
      return h('span', { class: `pl-run${done >= 1 ? ' pl-reached' : ''}`, style: { '--c': colorOf(c) } },
        h('span', { class: 'pl-rail', role: 'progressbar', 'aria-label': `Fortschritt ${c.name}`, 'aria-valuemin': 0, 'aria-valuemax': c.goal, 'aria-valuenow': Math.min(c.value, c.goal) }, h('i', { style: { width: `${done * 100}%` } })),
        h('span', { class: 'pl-station', 'aria-hidden': 'true' }),
        h('span', { class: 'pl-end mono' }, SW.num(c.goal)),
        h('small', { class: 'muted' }, done >= 1 ? 'Ziel erreicht' : `noch ${SW.num(c.goal - c.value)}`));
    };

    const confirm = (title, text, button, run, kind = 'delete') => ask({ kind, title, text, button }, run);
    const reset = (c) => confirm('Zähler zurücksetzen', `Soll „${c.name}“ wirklich auf 0 gesetzt werden?`, 'Auf 0 zurücksetzen', () => {
      const before = c.value;
      c.value = 0;
      SW.changed('counters');
      record('counter', c.name, 'Wert', SW.num(before), '0', () => { current('counters', c).value = before; SW.changed('counters'); });
      SW.toast('Zähler zurückgesetzt.', { icon: 'replay' });
    }, 'save');
    function drop(c) {
      const rules = counterUses(c);
      if (rules.length) {
        return SW.dialog({ title: 'Zähler wird verwendet', body: h('div', { class: 'pl-allused' }, h('p', {}, `Dieser Zähler wird in folgenden Regeln verwendet: ${rules.map((r) => r.name || 'Unbenannt').join(', ')}.`), rules.map((r) => btn(r.ev, r.name || 'Unbenannt', () => { document.querySelector('dialog[open]')?.close(); ruleRef(r).go(); }, 'btn-quiet'))), actions: [{ label: 'Schließen' }] });
      }
      confirm('Zähler löschen', `„${c.name}“ wirklich löschen?`, 'Löschen', () => { goneKeys.add(`${SW.state.channel}:${keyOf(c)}`); remove(SW.state.counters, c, 'counters', 'counter', c.name, paint, 'Zähler gelöscht.'); });
    }

    function paintDetail(c) {
      detail.replaceChildren();
      if (!c) return;
      const value = h('input', { class: 'pl-value mono', type: 'number', inputmode: 'numeric', min: 0, value: c.value, 'aria-label': `Wert ${c.name}`, onchange: () => {
        const raw = value.value.trim();
        const v = Number(raw);
        value.value = c.value; // bis zur Bestätigung gilt der alte Stand
        if (!raw || !Number.isInteger(v) || v < 0) { err.textContent = 'Gib eine ganze Zahl ab 0 ein. Der Wert bleibt unverändert.'; return; }
        err.textContent = '';
        if (v !== c.value) SW.whenLive('save', () => setValue(c, v));
      } });
      const goal = h('input', { type: 'number', min: 1, max: GOAL_MAX, step: 1, value: c.goal ?? '', placeholder: 'kein Ziel', 'aria-label': `Ziel für ${c.name}`, dataset: { goal: '' } });
      const err = h('p', { class: 'pl-error', role: 'alert' });
      const setGoal = (next, toast) => SW.whenLive('save', () => {
        const before = c.goal;
        c.goal = next;
        SW.changed('counters');
        record('counter', c.name, 'Ziel', before ?? 'kein Ziel', next ?? 'kein Ziel', () => { current('counters', c).goal = before; SW.changed('counters'); });
        SW.toast(toast, { icon: 'target' });
        rescue();
      });
      const feeds = feedsOf(c);
      const done = c.goal ? Math.max(0, Math.min(1, c.value / c.goal)) : 0;
      detail.append(
        h('div', { class: 'pl-detail-head' }, editable(c, { area: 'counters', kind: 'counter', what: 'Anzeigename', field: 'Neuer Anzeigenamen für', max: 50, missing: 'Gib einen Anzeigenamen ein.', taken: (v) => taken(v, c), saved: 'Anzeigename gespeichert.', after: paint }),
          iconBtn('close', 'Detail schließen', () => detail.classList.remove('pl-open'), { class: 'icon-btn pl-close' })),
        /* so zeichnet die Zielleiste in OBS (stage.ts, renderGoalHtml) */
        h('figure', { class: 'pl-obs' },
          h('div', { class: 'pl-obs-goal', 'aria-hidden': 'true' },
            h('span', { class: 'pl-obs-label' }, c.name),
            h('span', { class: 'pl-obs-value' }, c.goal ? `${c.value} / ${c.goal}` : String(c.value)),
            c.goal ? h('span', { class: 'pl-obs-track' }, h('i', { style: { transform: `scaleX(${done})` } })) : null),
          h('figcaption', { class: 'muted' }, c.goal ? 'So zeigt die Zielleiste den Zähler in OBS.' : 'Ohne Ziel zeigt OBS nur Name und Wert, keine Leiste.')),
        h('div', { class: 'pl-fieldrow' }, h('label', {}, h('span', {}, 'Wert'), value), stepper(c)),
        h('form', { class: 'pl-fieldrow', novalidate: true, onsubmit: (e) => {
          e.preventDefault();
          const v = Number(goal.value);
          if (!Number.isInteger(v) || v < 1 || v > GOAL_MAX) { err.textContent = 'Gib ein Ziel als positive ganze Zahl ein.'; return; }
          setGoal(v, 'Ziel gespeichert.');
        } }, h('label', {}, h('span', {}, 'Ziel'), goal), h('button', { class: 'btn', type: 'submit' }, 'Ziel speichern'),
          c.goal != null ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => setGoal(null, 'Ziel entfernt.') }, 'Ziel entfernen') : null),
        err,
        h('div', { class: 'pl-detail-actions' },
          h('button', { class: 'btn', type: 'button', title: 'Zielleisten-Link für OBS kopieren', onclick: () => copy(goalLink(c), 'Zielleisten-Link kopiert.', 'Der Zielleisten-Link konnte nicht kopiert werden.') }, 'Link kopieren'),
          h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => reset(c) }, 'Zurücksetzen'),
          h('button', { class: 'btn btn-quiet pl-push pl-danger', type: 'button', onclick: () => drop(c) }, 'Löschen')),
        h('h3', {}, 'Wer zählt'),
        feeds.length ? h('ul', { class: 'pl-feedlist' }, feeds.map(({ r, step }) => h('li', {}, h('button', { class: 'pl-link', type: 'button', onclick: () => ruleRef(r).go() }, SW.icon(r.ev, 16), h('span', {}, r.name || 'Unbenannt')), h('span', { class: 'muted' }, step))))
          : h('p', { class: 'pl-note muted' }, 'Keine Regel zählt hier. ', h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('rules', { ev: c.icon && SW.EV[c.icon] ? c.icon : 'raid', new: 1 }) }, 'Regel anlegen')));
    }

    function paint() {
      const focus = body.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
      find.hidden = arr().length < 8;
      if (sim === 'loading') { detail.replaceChildren(); return list.replaceChildren(...[0, 1].map(() => h('li', { class: 'pl-skeleton', 'aria-busy': 'true' }, h('span', { class: 'sr-only' }, 'Zähler werden geladen …')))); }
      if (sim === 'load') { detail.replaceChildren(); return list.replaceChildren(h('li', {}, failed('Zähler konnten nicht geladen werden.', 'Zähler erneut laden', () => { sim = ''; paint(); }))); }
      const hits = arr().filter((c) => c.name.toLowerCase().includes(counterQuery.q.toLowerCase()));
      const sel = hits.find((c) => c.id === counterQuery.id) || hits[0] || null;
      list.replaceChildren(...(hits.length ? hits.map((c) => h('li', { class: `pl-line${c === sel ? ' pl-sel' : ''}` },
        h('button', { class: 'pl-pickname', type: 'button', 'aria-pressed': String(c === sel), title: c.name, onfocus: (e) => { const b = e.target; if (b.scrollWidth > b.clientWidth) b.parentElement.dataset.full = c.name; }, onclick: () => { counterQuery.id = c.id; paint(); detail.classList.add('pl-open'); } }, c.name),
        h('span', { class: 'pl-num mono' }, SW.num(c.value)), stepper(c), track(c)))
        : [h('li', {}, SW.emptyState(arr().length ? 'Kein Zähler passt zur Suche.' : 'Erstelle deinen ersten Zähler. Ein Zähler zählt z. B. Subs für eine Zielleiste.', { icon: 'target', action: arr().length ? null : 'Zähler benennen', run: () => name.focus() }))]));
      paintDetail(sel);
      // wie im Dashboard: während eines Schreibens sind alle Zähler-Aktionen gesperrt
      if (sim === 'busy') for (const el of [...list.querySelectorAll('.pl-step button'), ...detail.querySelectorAll('input, .pl-fieldrow button, .pl-detail-actions button, .pl-name-btn')]) el.disabled = true;
      if (focus) body.querySelector(`[aria-label="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    }
    const find = search('Zähler suchen', counterQuery.q, (v) => { counterQuery.q = v; paint(); });
    body.append(h('div', { class: 'pl-toolbar pl-sticky pl-onerow' }, form, find, h('span', { class: 'muted pl-push pl-intro' }, 'Zähler halten Werte fest, die Regeln bei Ereignissen erhöhen können.')),
      sim === 'save' ? failed('Die Änderung konnte nicht gespeichert werden. Zeitüberschreitung.', null) : '',
      h('div', { class: 'pl-master' }, list, detail), h('p', { class: 'pl-note muted pl-phone' }, 'Zähler halten Werte fest, die Regeln bei Ereignissen erhöhen können.'));
    if (sim === 'save') SW.toast('Die Zähleränderung konnte nicht gespeichert werden.', { icon: 'warning' });
    paint();
    const off = SW.on('change', (area) => { if (area === 'counters') paint(); });
    return () => off?.();
  }

  /* ---------- Listen ---------- */
  const PAGE = 30;
  const lists = { id: null, route: false, names: '', q: '', page: 0, picked: new Set(), termQ: '', termPage: 0 };
  const loginOf = (m) => m.toLowerCase().replace(/[^a-z0-9_]/g, '');
  /* Fragt bei laufendem Stream nur, wenn die Liste den Stream steuert */
  const liveAsk = (list, what, run) => (list.system || effectsOf(list).length ? SW.whenLive(what, run) : run());
  /* Mitglieder einer Liste: hinzufügen (auch eingefügt), suchen, seitenweise, gesammelt entfernen */
  function memberPane(list, repaint) {
    const box = h('div', { class: 'pl-members' });
    const head = h('div', { class: 'pl-toolbar' });
    const grid = h('ul', { class: 'pl-rows' });
    const dropMembers = (gone, what) => {
      list.members = list.members.filter((m) => !gone.includes(m));
      SW.changed('lists');
      repaint();
      removed(gone.length === 1 ? 'Mitglied entfernt.' : `${gone.length} Mitglieder entfernt.`, 'member', what, () => {
        const l = current('lists', list);
        const have = new Set(l.members.map((m) => m.toLowerCase()));
        l.members = [...gone.filter((m) => !have.has(m.toLowerCase())), ...l.members];
        SW.changed('lists');
        repaint();
      });
    };
    const result = h('p', { class: 'pl-result', role: 'status' });
    const count = h('span', { class: 'muted' }), tail = h('span', { class: 'pl-push pl-inline' });
    const by = h('select', { class: 'pl-by', 'aria-label': 'Hinzufügen nach', onchange: () => { input.placeholder = by.value === 'id' ? 'Nutzer-IDs hinzufügen' : 'Login suchen oder hinzufügen'; input.setAttribute('aria-label', input.placeholder); preview(); } }, h('option', { value: 'login' }, 'Login'), h('option', { value: 'id' }, 'ID'));
    const valid = (n) => (by.value === 'id' ? /^\d{1,25}$/ : /^\w{1,25}$/).test(n);
    const asName = (n) => (by.value === 'id' ? `nutzer${n}` : n);
    const entered = () => [...new Map(input.value.split(/[\s,;]+/).map((n) => n.replace(/^@/, '')).filter(Boolean).map((n) => [n.toLowerCase(), n])).values()];
    const input = h('input', { type: 'text', placeholder: 'Login suchen oder hinzufügen', 'aria-label': 'Login suchen oder hinzufügen', autocomplete: 'off', disabled: !list || null,
      onpaste: (e) => { const t = e.clipboardData?.getData('text'); if (t && /[\r\n]/.test(t)) { e.preventDefault(); input.setRangeText(t.replace(/[\r\n]+/g, ', '), input.selectionStart, input.selectionEnd, 'end'); } } });
    const preview = () => {
      const one = input.value.trim().replace(/^@/, '');
      lists.q = /[\s,;]/.test(one) ? '' : one.slice(0, 64); // ein Wort filtert, mehrere werden hinzugefügt
      lists.page = 0;
      paint();
      const names = entered();
      const have = new Set((list?.members || []).map((m) => m.toLowerCase()));
      const bad = names.filter((n) => !valid(n)).length;
      const known = names.filter((n) => have.has(asName(n).toLowerCase())).length;
      result.className = 'pl-result muted';
      result.textContent = names.length > 1 || (names.length && !(list?.members || []).some((m) => m.toLowerCase().includes(names[0].toLowerCase()))) ? [`${names.length - bad - known} neu`, known ? `${known} schon dabei` : '', bad ? `${bad} ungültig` : '', names.length > 100 ? `wird in ${Math.ceil(names.length / 100)} Paketen zu je 100 gesendet` : ''].filter(Boolean).join(', ') : '';
    };
    const form = h('form', { class: 'pl-inline pl-grow', onsubmit: (e) => {
      e.preventDefault();
      const names = entered();
      if (!names.length) { result.textContent = by.value === 'id' ? 'Gib mindestens eine Nutzer-ID ein.' : 'Gib mindestens einen Login ein.'; result.className = 'pl-result pl-error'; return; }
      const have = new Set(list.members.map((m) => m.toLowerCase()));
      const added = [];
      const missing = [];
      let known = 0;
      for (const n of names) {
        if (!valid(n)) missing.push(n);
        else if (have.has(asName(n).toLowerCase())) known++;
        else added.push(asName(n));
      }
      const free = 5000 - list.members.length;
      if (added.length > free) { result.textContent = `Eine Liste fasst höchstens 5.000 Mitglieder, frei sind ${SW.num(free)}. Nichts hinzugefügt.`; result.className = 'pl-result pl-error'; return; }
      const apply = () => {
        list.members.unshift(...added);
        input.value = '';
        lists.q = '';
        if (added.length) {
          SW.changed('lists');
          SW.record?.(entry('create', 'member', `${added.length} in ${list.name}`), () => { const l = current('lists', list); l.members = l.members.filter((m) => !added.includes(m)); SW.changed('lists'); repaint(); });
        }
        result.textContent = `${added.length} hinzugefügt.${known ? ` ${known} schon dabei.` : ''}${missing.length ? ` Nicht gefunden: ${missing.join(', ')}.` : ''}`;
        const unique = names.length;
        if (unique > 100) result.textContent = `In ${Math.ceil(unique / 100)} Paketen zu je 100 gesendet. ${result.textContent}`;
        result.title = result.textContent;
      if (missing.length) SW.toast(`Nicht gefunden: ${missing.join(', ')}.`, { icon: 'warning', tone: 'error' });
        result.className = `pl-result${missing.length ? ' pl-error' : ''}`;
        lists.page = 0;
        paint();
      };
      added.length ? liveAsk(list, 'save', apply) : apply();
    } }, by, input, h('button', { class: 'btn btn-primary', type: 'submit', disabled: !list || null }, 'Hinzufügen'));
    function paint() {
      const all = list ? list.members : [];
      const hits = all.filter((m) => m.toLowerCase().includes(lists.q.toLowerCase()));
      lists.page = Math.min(lists.page, Math.max(0, Math.ceil(hits.length / PAGE) - 1));
      const shown = hits.slice(lists.page * PAGE, (lists.page + 1) * PAGE);
      const picked = all.filter((m) => lists.picked.has(m));
      count.textContent = (lists.q ? `${SW.num(hits.length)} von ${SW.num(all.length)} Mitgliedern` : `${SW.num(all.length)} ${all.length === 1 ? 'Mitglied' : 'Mitglieder'}`) + pageNo(hits.length, PAGE, lists.page);
      tail.replaceChildren(
          btn('check', 'Seite wählen', () => { shown.forEach((m) => lists.picked.add(m)); paint(); }, 'btn-quiet', { style: hits.length > PAGE || picked.length ? '' : 'visibility: hidden' }),
          btn('trash', picked.length ? `${picked.length} entfernen` : 'Auswahl entfernen', () => liveAsk(list, 'delete', () => {
            lists.picked.clear();
            dropMembers(picked, `${picked.length} aus ${list.name}`);
          }), 'btn-quiet', { style: picked.length ? '' : 'visibility: hidden' }),
        pager(hits.length, PAGE, lists.page, (p) => { lists.page = p; paint(); }));
      if (sim === 'loading') return grid.replaceChildren(h('li', { class: 'pl-wide muted', 'aria-busy': 'true' }, 'Mitglieder werden geladen …'));
      if (sim === 'load') return grid.replaceChildren(h('li', { class: 'pl-wide' }, failed('Mitglieder konnten nicht geladen werden: Zeitüberschreitung', 'Erneut laden', () => { sim = ''; paint(); })));
      grid.replaceChildren(...(shown.length ? shown.map((m) => h('li', {},
        h('label', {}, h('input', { type: 'checkbox', dataset: { m }, checked: lists.picked.has(m) || null, onchange: (e) => { e.target.checked ? lists.picked.add(m) : lists.picked.delete(m); paint(); grid.querySelector(`[data-m="${CSS.escape(m)}"]`)?.focus(); } }),
          h('span', { title: `${m} · @${loginOf(m)}` }, m, h('small', { class: 'muted' }, ` · @${loginOf(m)}`))),
        iconBtn('close', `${m} entfernen`, () => liveAsk(list, 'delete', () => dropMembers([m], `${m} aus ${list.name}`)))))
        : [h('li', { class: 'pl-wide muted' }, !list ? 'Wähle eine Liste aus.' : all.length ? 'Keine passenden Mitglieder.' : 'Noch keine Mitglieder. Logins oben eintragen oder einfügen.')]));
    }
    input.addEventListener('input', preview);
    input.value = lists.q;
    head.append(count, result, tail);
    box.append(form, head, grid);
    paint();
    return box;
  }

  /* Strecke in der Sprache des Linienplans: je Ereignis eine Linie, je Regel eine Station */
  const disc = (ev) => h('span', { class: 'pl-disc', 'aria-hidden': 'true' }, SW.icon(ev, 16));
  const SHOWN = 2;

  /* Wohin eine Regel führt: Alerts (Varianten untereinander), dann Zähler und Aktionen. Ab vier Zielen liegt der Rest über dem Inhalt. */
  function targets(r) {
    const outs = r.outs || [];
    const all = [];
    const share = outs.filter((o) => o.kind !== 'none').length > 1;
    const add = (icon, text, run) => all.push(() => h('button', { class: 'pl-target', type: 'button', title: text, onclick: run }, h('span', { class: 'pl-mark', 'aria-hidden': 'true' }, SW.icon(icon, 14)), h('span', {}, text)));
    for (const o of outs) {
      const a = o.kind === 'alert' && SW.state.alerts.find((x) => x.id === o.alert);
      if (a) add('play', `${a.name}${share ? ` ${o.share} %` : ''}`, () => alertRef(a).go());
      else if (o.kind === 'topfi') add('topfi', `Topfi${share ? ` ${o.share} %` : ''}`, () => SW.go('channel', { tab: 'topfi' }));
    }
    for (const x of [r, ...outs].flatMap((o) => o.extras || [])) {
      if (x.kind === 'counter') {
        const c = SW.state.counters.find((n) => slug(n.key || n.name) === slug(counterRef(x)));
        add('counter', `${x.counter ?? counterRef(x)}: ${stepText(x)}`, () => SW.go('material', { tab: 'zaehler', id: c?.id }));
      } else add(x.kind === 'chat' ? 'chat' : 'bolt', x.kind === 'chat' ? 'Antwort im Chat' : x.text || 'Aktion', () => ruleRef(r).go());
    }
    if (!all.length) return h('div', { class: 'pl-dests' }, h('span', { class: 'pl-target pl-nothing' }, h('i', { 'aria-hidden': 'true' }), h('span', {}, 'kein Alert')));
    const cap = all.length > SHOWN + 1 ? SHOWN : all.length;
    const rest = all.slice(cap);
    return h('div', { class: 'pl-dests' }, all.slice(0, cap).map((make) => make()), rest.length
      ? h('button', { class: 'pl-target pl-more', type: 'button', 'aria-haspopup': 'dialog', onclick: (e) => SW.popover(e.currentTarget, h('div', { class: 'pl-pop', style: { '--c': SW.EV[r.ev]?.color } }, rest.map((make) => make())), { label: `Weitere Ziele von ${r.name || 'Unbenannt'}` }) }, h('span', { class: 'pl-mark', 'aria-hidden': 'true' }, '+'), h('span', {}, `${rest.length} weitere`))
      : null);
  }

  const STATIONS = 8;
  function routes(all, notes) {
    const rules = all.slice(0, STATIONS);
    const rest = all.slice(STATIONS);
    const byEvent = new Map();
    for (const r of rules) byEvent.set(r.ev, [...(byEvent.get(r.ev) || []), r]);
    return [...byEvent].map(([ev, list]) => h('li', { class: 'pl-rt', style: { '--c': SW.EV[ev]?.color } },
      h('div', { class: 'pl-rt-origin' }, disc(ev), h('b', {}, SW.EV[ev]?.label || ev)),
      h('ol', { class: 'pl-rt-stops' }, list.map((r) => {
        const extra = [...notes(r), r.on === false ? 'aus' : null].filter(Boolean).join(', ');
        return h('li', { class: `pl-rt-stop${r.on === false ? ' pl-off' : ''}` },
          h('div', { class: 'pl-rt-name' }, h('button', { class: 'pl-link', type: 'button', title: [r.name, extra].filter(Boolean).join(', '), onclick: () => ruleRef(r).go() }, r.name || 'Unbenannt'),
          ),
          h('i', { 'aria-hidden': 'true' }), targets(r), extra ? h('small', { class: 'pl-rt-note muted' }, extra) : null);
      })))).concat(rest.length ? h('li', {}, h('button', { class: 'btn btn-quiet pl-morerules', type: 'button', 'aria-haspopup': 'dialog',
        onclick: (e) => SW.popover(e.currentTarget, h('div', { class: 'pl-pop' }, rest.map((r) => h('button', { class: 'pl-target', type: 'button', style: { '--c': SW.EV[r.ev]?.color }, onclick: () => ruleRef(r).go() },
          h('span', { class: 'pl-mark', 'aria-hidden': 'true' }, SW.icon(r.ev, 14)), h('span', {}, [r.name || 'Unbenannt', ...notes(r), r.on === false ? 'aus' : null].filter(Boolean).join(', '))))), { label: 'Weitere Regeln' }) },
        rest.length === 1 ? '1 weitere Regel' : `${rest.length} weitere Regeln`)) : []);
  }

  /* Wirkung einer Liste als Satz aus den Regeln (Vorlesetext der Strecke) */
  function effect(r, list) {
    const cond = (r.conds || []).find((c) => condList(c) === list.id);
    const not = cond?.op === 'not_in_list' || cond?.op === 'not';
    const outs = r.outs || [];
    const names = [...new Set(outs.filter((o) => o.kind === 'alert').map((o) => SW.state.alerts.find((a) => a.id === o.alert)?.name).filter(Boolean))];
    const does = [names.length ? `spielt ${names.map((n) => `„${n}“`).join(' oder ')}` : outs.some((o) => o.kind === 'topfi') ? 'geht an Topfi' : 'spielt keinen Alert'];
    for (const x of [r, ...outs].flatMap((o) => o.extras || [])) {
      if (x.kind === 'counter') does.push(stepText(x).replace(' ', ` bei „${x.counter ?? counterRef(x)}“ `));
      else if (x.kind === 'chat') does.push('antwortet im Chat');
      else if (x.kind === 'obs' || x.kind === 'webhook') does.push('löst eine Aktion aus');
    }
    const what = does.length > 1 ? `${does.slice(0, -1).join(', ')} und ${does.at(-1)}` : does[0];
    const who = not ? 'von jemandem, der nicht in dieser Liste steht,' : 'von jemandem aus dieser Liste';
    return `${SW.EV[r.ev]?.label || r.ev} ${who} ${what}.${(r.conds || []).length > 1 ? ' Nur wenn auch die übrigen Bedingungen passen.' : ''}${r.on === false ? ' Die Regel ist aus.' : ''}`;
  }
  const ruleLink = (r) => h('button', { class: 'pl-link', type: 'button', onclick: () => ruleRef(r).go() }, `Regel „${r.name || 'Unbenannt'}“`);
  const effectsOf = (list) => listRules(list).filter((r) => (r.conds || []).some((c) => condList(c) === list.id));

  const listName = (v, self) => (/^blocklist$/i.test(v) ? 'Dieser Name ist reserviert.' : !/^[\p{L}\p{N}_ -]+$/u.test(v) ? 'Nur Buchstaben, Ziffern, Leerzeichen, _ und -.' : SW.state.lists.some((l) => l !== self && l.name.toLowerCase() === v.toLowerCase()) ? 'Diesen Namen gibt es schon.' : '');

  /* Links alle Listen mit ihrer Wirkung, darunter Sperrliste und der Geschenk-Filter */
  function listIndex(repaint) {
    const own = empty() ? [] : SW.state.lists.filter((l) => !l.system);
    const sys = empty() ? null : SW.state.lists.find((l) => l.system);
    const name = h('input', { type: 'text', maxlength: 40, placeholder: 'Neue Liste', 'aria-label': 'Neue Liste' });
    const form = h('form', { class: 'pl-inline', onsubmit: (e) => {
      e.preventDefault();
      const v = name.value.trim();
      const problem = !v ? 'Gib einen Listennamen ein.' : own.length >= 100 ? 'Höchstens 100 eigene Listen.' : listName(v);
      if (problem) { SW.toast(problem, { icon: 'warning' }); return name.focus(); }
      const made = { id: uid(), name: v, members: [] };
      SW.state.lists.push(made);
      lists.id = made.id;
      SW.changed('lists');
      SW.record?.(entry('create', 'list', v), () => { SW.state.lists.splice(SW.state.lists.indexOf(made), 1); SW.changed('lists'); repaint(); });
      SW.toast('Liste angelegt.', { icon: 'check' });
      repaint();
    } }, name, h('button', { class: 'btn', type: 'submit' }, 'Anlegen'));
    const marks = (evs) => h('span', { class: 'pl-marks', 'aria-hidden': 'true' }, evs.map((ev) => h('i', { style: { color: SW.EV[ev]?.color } }, SW.icon(ev, 14))));
    const row = (id, title, count, sub, icons = []) => h('button', { type: 'button', title: `${title}: ${sub}`, 'aria-label': `${title}, ${count}, ${sub}`, 'aria-pressed': String(lists.id === id), onclick: () => { lists.id = id; lists.route = false; lists.q = ''; lists.page = 0; lists.picked.clear(); repaint(); if (innerWidth <= 900) document.querySelector('.pl-split > :nth-child(2)')?.scrollIntoView({ block: 'start' }); } },
      h('span', {}, title), marks(icons), h('span', { class: 'pl-count' }, count));
    const names = h('div', { class: 'pl-names', role: 'group', 'aria-label': 'Eigene Listen' });
    const paintNames = () => names.replaceChildren(...own.filter((l) => l.name.toLowerCase().includes(lists.names.toLowerCase())).map((l) => {
      const evs = [...new Set(effectsOf(l).map((r) => r.ev))];
      return row(l.id, l.name, SW.num(l.members.length), evs.length ? `wirkt bei ${evs.map((e) => SW.EV[e]?.label).join(', ')}` : 'ohne Wirkung', evs);
    }));
    paintNames();
    // Die Listen füllen die freie Höhe in ganzen Zeilen; was nicht passt, nennt eine feste Zeile darunter.
    const pitch = () => (names.children[1] ? names.children[1].offsetTop - names.children[0].offsetTop : 42);
    const below = () => Math.max(0, names.children.length - Math.round((names.scrollTop + names.clientHeight + 2) / pitch()));
    const count = (n) => `${n} weitere ${n === 1 ? 'Liste' : 'Listen'}`;
    const more = h('button', { class: 'pl-link pl-morelists', type: 'button', onclick: () => { names.scrollTop = below() ? names.scrollTop + names.clientHeight + 2 : 0; tell(); } });
    const tell = () => {
      const n = below();
      more.textContent = n ? count(n) : 'Zum Anfang der Listen';
      more.style.visibility = names.scrollHeight > names.clientHeight + 2 ? '' : 'hidden';
    };
    names.addEventListener('scroll', tell);
    const fixed = h('div', { class: 'pl-names pl-fixed' },
        row('blocklist', 'Sperrliste', SW.num(sys?.members.length || 0), 'sperrt Namen und Chat', ['lock']),
        row('gifts', 'Geschenke', SW.state.giftSender || SW.state.hideAnonymous ? 'an' : 'aus', 'Filter für Geschenk-Abos', ['gift']));
    const index = h('div', { class: 'pl-col pl-index' }, form, own.length >= 8 ? search('Liste suchen', lists.names, (v) => { lists.names = v; paintNames(); index.fit(); }) : null,
      own.length ? names : note('Keine Listen vorhanden.'), own.length ? more : null, fixed);
    index.fit = () => {
      if (!names.isConnected || !names.children.length) return void (more.style.visibility = 'hidden');
      const step = pitch();
      // darunter bleiben die Zeile „weitere“, Sperrliste, Geschenke und der Hinweis am Seitenende
      const rest = index.getBoundingClientRect().bottom - names.getBoundingClientRect().bottom + 52;
      const free = innerWidth <= 900 ? 6 * step : innerHeight - (names.getBoundingClientRect().top + scrollY) - rest;
      names.style.maxHeight = `${Math.max(3, Math.floor((free + 2) / step)) * step - 2}px`;
      const at = [...names.children].findIndex((b) => b.getAttribute('aria-pressed') === 'true');
      const rows = Math.round((names.clientHeight + 2) / step);
      const first = Math.round(names.scrollTop / step);
      if (at >= 0 && (at < first || at >= first + rows)) names.scrollTop = Math.max(0, at - rows + 1) * step;
      tell();
    };
    return index;
  }

  /* wie admin.ts: eine Liste, die eine Regel abfragt, lässt sich nicht löschen (in_use) */
  function dropList(list, repaint) {
    const used = effectsOf(list);
    if (used.length) {
      return SW.dialog({ title: 'Liste wird verwendet', body: h('div', { class: 'pl-allused' }, h('p', {}, `Liste „${list.name}“ lässt sich nicht löschen, solange diese Regeln sie abfragen:`), used.map((r) => btn(r.ev, r.name || 'Unbenannt', () => { document.querySelector('dialog[open]')?.close(); ruleRef(r).go(); }, 'btn-quiet'))), actions: [{ label: 'Schließen' }] });
    }
    return ask({ title: 'Liste löschen', button: 'Löschen', text: `Liste „${list.name}“ löschen?` }, () => { if (effectsOf(list).length) return dropList(list, repaint); lists.picked.clear(); remove(SW.state.lists, list, 'lists', 'list', list.name, repaint, 'Liste gelöscht.'); });
  }

  /* Wirkung in einer Zeile: Regeln, mögliche Alerts, Zähler und Aktionen */
  function summary(list, effects) {
    const all = effects.flatMap((r) => [r, ...(r.outs || [])]);
    const alerts = new Set(all.filter((o) => o.kind === 'alert').map((o) => o.alert)).size;
    const x = all.flatMap((o) => o.extras || []);
    const not = effects.some((r) => (r.conds || []).some((c) => condList(c) === list.id && (c.op === 'not_in_list' || c.op === 'not')));
    return [alerts ? `${alerts} ${alerts === 1 ? 'möglicher Alert' : 'mögliche Alerts'}` : 'kein Alert',
      ...new Set(x.filter((e) => e.kind === 'counter').map((e) => `${e.counter ?? counterRef(e)} ${stepText(e)}`)),
      all.some((o) => o.kind === 'topfi') ? 'Topfi' : null, x.some((e) => e.kind === 'chat') ? 'Chatantwort' : null,
      x.some((e) => e.kind === 'obs' || e.kind === 'webhook') ? 'Aktion' : null, not ? 'auch für Fehlende' : null].filter(Boolean).join(', ');
  }

  function ownDetail(list, repaint) {
    const effects = effectsOf(list);
    const lines = routes(effects, (r) => {
      const cond = (r.conds || []).find((c) => condList(c) === list.id);
      const not = cond?.op === 'not_in_list' || cond?.op === 'not';
      return [not ? 'wer nicht auf der Liste steht' : null, (r.conds || []).length > 1 ? 'weitere Bedingungen' : null].filter(Boolean);
    });
    return h('div', { class: 'pl-col' },
      h('div', { class: 'pl-detail-head' }, editable(list, { area: 'lists', kind: 'list', what: 'Liste', field: 'Listenname', max: 40, missing: 'Gib einen Listennamen ein.', taken: (v) => listName(v, list), saved: 'Liste umbenannt.', after: repaint }),
        effects.length ? null : h('button', { class: 'btn pl-push', type: 'button', onclick: () => SW.go('rules', { new: 1, list: list.id }) }, 'Regel anlegen'),
        h('button', { class: `btn btn-quiet pl-danger${effects.length ? ' pl-push' : ''}`, type: 'button', onclick: () => dropList(list, repaint) }, 'Liste löschen')),
      h('p', { class: 'pl-eff', title: effects.map((r) => effect(r, list)).join(' ') || null },
        effects.length ? [
          h('span', { class: 'pl-eff-text' }, effects.length > 2 ? `${effects.length} Regeln` : effects.flatMap((r, i) => [i ? ' und ' : '', h('button', { class: 'pl-link', type: 'button', onclick: () => ruleRef(r).go() }, r.name || 'Unbenannt')]), `: ${summary(list, effects)}`),
          h('button', { class: 'btn btn-quiet pl-way', type: 'button', onclick: () => { lists.route = !lists.route; repaint(); document.querySelector('.pl-way')?.focus(); } }, lists.route ? 'Mitglieder ansehen' : 'Weg ansehen'),
        ] : h('span', { class: 'muted' }, 'Noch ohne Wirkung. Keine Regel fragt diese Liste ab.')),
      lists.route && effects.length ? [
        h('p', { class: 'pl-says' }, effects.length === 1 ? effect(effects[0], list) : `${effects.length} Regeln fragen, ob jemand auf dieser Liste steht.`),
        h('ul', { class: 'pl-routes' }, lines),
      ] : [h('h3', {}, 'Mitglieder'), memberPane(list, repaint)]);
  }

  /* Nur der Alert selbst: die Fläche seiner Ebenen, aus der 16:9-Szene ausgeschnitten */
  function cropped(alert, options) {
    const own = alert.layers.filter((l) => !l.hidden && l.w * l.h < 6000);
    const x = own.length ? Math.max(0, Math.min(...own.map((l) => l.x)) - 1) : 0;
    const y = own.length ? Math.max(0, Math.min(...own.map((l) => l.y)) - 1) : 0;
    const w = own.length ? Math.min(100, Math.max(...own.map((l) => l.x + l.w)) + 1) - x : 100;
    const ht = own.length ? Math.min(100, Math.max(...own.map((l) => l.y + l.h)) + 1) - y : 100;
    const ratio = (w * 16) / (ht * 9);
    const stage = SW.stage(alert.id, options);
    Object.assign(stage.style, { position: 'absolute', width: `${10000 / w}%`, left: `${(-x * 100) / w}%`, top: `${(-y * 100) / ht}%` });
    return h('div', { class: 'pl-crop', style: { aspectRatio: String(ratio), maxWidth: `${Math.round(Math.min(380, 140 * ratio))}px` } }, stage);
  }

  /* Feste Wirkung, so wie rules.ts, ingest.ts, compose.ts und topfi.ts sie umsetzen: Chat wird verworfen,
     andere Ereignisse spielen den Alert neutral, Topfi bekommt nichts. */
  function blockDetail(repaint) {
    const list = empty() ? null : SW.state.lists.find((l) => l.system);
    const asks = list ? listRules(list) : [];
    const who = list?.members[0] || 'Eine gesperrte Person';
    const follow = SW.state.rules.filter((r) => r.ev === 'follow' && r.on !== false).at(-1)?.outs?.find((o) => o.kind === 'alert')?.alert;
    const alert = SW.state.alerts.find((a) => a.id === follow) || SW.state.alerts.find((a) => a.ev === 'follow') || SW.state.alerts[0];
    const ruleLinks = asks.slice(0, 3).flatMap((r, i) => [i ? ', ' : '', h('button', { class: 'pl-link', type: 'button', onclick: () => ruleRef(r).go() }, r.name || 'Unbenannt')]);
    return h('div', { class: 'pl-col' },
      h('div', { class: 'pl-detail-head' }, h('h2', {}, 'Sperrliste'), h('span', { class: 'muted pl-push' }, 'Systemliste · nicht löschbar')),
      h('div', { class: 'pl-block', role: 'group', 'aria-label': 'Was Sperren bewirkt' },
        alert ? h('figure', { class: 'pl-compare' },
          h('figcaption', {}, `${who} folgt, abonniert oder raidet`),
          h('div', {}, h('b', {}, 'Sonst'), cropped(alert, { values: { name: who } })),
          h('div', {}, h('b', {}, 'Gesperrt'), cropped(alert, { state: 'neutral' })),
          h('p', {}, 'Der Alert kommt ohne Name, Bild und Nachricht.')) : null,
        h('ul', { class: 'pl-facts' },
          h('li', {}, `${who} schreibt im Chat: `, h('strong', {}, 'Es passiert nichts.')),
          h('li', {}, 'Topfi ', h('strong', {}, 'erfährt nichts davon.')))),
      h('div', { class: 'pl-grid2' }, h('div', { class: 'pl-col' }, h('h3', {}, 'Konten'), memberPane(list, repaint)), blockTermsPane(repaint)),
      asks.length ? h('p', { class: 'pl-note muted' }, asks.length === 1 ? 'Die Regel ' : 'Die Regeln ', ruleLinks, asks.length > 3 ? ` und ${asks.length - 3} weitere` : '', asks.length === 1 ? ' fragt diese Liste zusätzlich ab.' : ' fragen diese Liste zusätzlich ab.') : null);
  }

  function blockTermsPane(repaint) {
    const terms = empty() ? [] : SW.state.blockTerms;
    const chips = h('ul', { class: 'pl-chips' });
    const head = h('div', { class: 'pl-toolbar' });
    const change = (next, text) => {
      const before = SW.state.blockTerms;
      later('blockTerms', 'config', 'Sperrbegriffe', 'Begriffe', () => SW.state.blockTerms, (x) => { SW.state.blockTerms = x; }, (x) => `${x.length} Begriffe`);
      SW.state.blockTerms = next;
      SW.changed('blockTerms');
      if (text) SW.toast(text, { icon: 'trash', action: 'Rückgängig', onAction: () => { SW.state.blockTerms = before; SW.changed('blockTerms'); repaint(); rescue(); } });
      rescue();
      repaint();
    };
    const add = (raw) => {
      const have = new Set(SW.state.blockTerms.map((t) => t.toLowerCase()));
      const fresh = [];
      for (const line of raw.split(/[\r\n]+/)) {
        const t = line.replace(/\p{Cc}/gu, '').trim().slice(0, 100);
        if (t && !have.has(t.toLowerCase())) { have.add(t.toLowerCase()); fresh.push(t); }
      }
      if (!fresh.length) return;
      if (SW.state.blockTerms.length + fresh.length > 100) return SW.toast('Höchstens 100 Sperrbegriffe.', { icon: 'warning' });
      change([...fresh, ...SW.state.blockTerms]);
    };
    const input = h('input', { type: 'text', maxlength: 100, placeholder: 'Begriff suchen oder hinzufügen', 'aria-label': 'Begriff suchen oder hinzufügen', autocomplete: 'off', value: lists.termQ,
      oninput: () => { lists.termQ = input.value.trim(); lists.termPage = 0; paint(); },
      onpaste: (e) => { const t = e.clipboardData?.getData('text'); if (t && /[\r\n]/.test(t)) { e.preventDefault(); add(t); } } });
    const paint = () => {
      const hits = terms.filter((t) => t.toLowerCase().includes(lists.termQ.toLowerCase()));
      lists.termPage = Math.min(lists.termPage, Math.max(0, Math.ceil(hits.length / PAGE) - 1));
      head.replaceChildren(h('span', { class: 'muted' }, `${terms.length} von 100 Begriffen${lists.termQ ? ` · ${hits.length} Treffer` : ''}${pageNo(hits.length, PAGE, lists.termPage)}`),
        h('span', { class: 'pl-push' }, pager(hits.length, PAGE, lists.termPage, (p) => { lists.termPage = p; paint(); })));
      chips.replaceChildren(...(hits.length ? hits.slice(lists.termPage * PAGE, (lists.termPage + 1) * PAGE).map((t) => h('li', {}, h('span', { title: t }, t),
        iconBtn('close', `Sperrbegriff „${t}“ entfernen`, () => change(SW.state.blockTerms.filter((x) => x !== t), 'Sperrbegriff entfernt.'))))
        : [h('li', { class: 'pl-wide muted' }, terms.length ? 'Kein Begriff passt zur Suche.' : 'Keine Sperrbegriffe.')]));
    };
    paint();
    return h('div', { class: 'pl-col' }, h('h3', {}, 'Begriffe'),
      h('form', { class: 'pl-inline pl-addline', onsubmit: (e) => { e.preventDefault(); add(input.value); input.value = ''; lists.termQ = ''; paint(); } }, input, h('button', { class: 'btn', type: 'submit' }, 'Hinzufügen')),
      h('p', { class: 'pl-result' }, 'Mehrere Zeilen einfügen legt mehrere Begriffe an.'),
      head, chips,
      note('Ein Begriff sperrt auch jeden, dessen Name ihn enthält, und filtert Stimme, Chatantworten und Webhooks.'));
  }

  function giftPane() {
    const err = h('p', { class: 'pl-error', role: 'alert' });
    const id = h('input', { type: 'text', inputmode: 'numeric', maxlength: 25, value: SW.state.giftSender ?? '', placeholder: 'leer = Filter aus', 'aria-label': 'Nutzer-ID des Twitch-Absenders',
      oninput: () => {
        const v = id.value.trim();
        const bad = !/^\d{0,25}$/.test(v);
        err.textContent = bad ? 'Die Nutzer-ID darf nur aus Ziffern bestehen (höchstens 25).' : '';
        id.setAttribute('aria-invalid', String(bad));
        invalid('giftSender', bad);
        if (bad || v === (SW.state.giftSender ?? '')) return;
        later('giftSender', 'config', 'Geschenke', 'Nutzer-ID des Absenders', () => SW.state.giftSender ?? '', (x) => { SW.state.giftSender = x; }, (x) => x || 'aus');
        SW.state.giftSender = v;
        SW.changed('giftSender');
      } });
    return h('div', { class: 'pl-col pl-narrow' },
      h('h2', {}, 'Geschenke'),
      note('Filter für Geschenk-Abos. Geschenk-Alerts erscheinen nicht, Beschenkte werden weiter gezählt.'),
      h('label', { class: 'pl-field' }, h('span', {}, 'Nutzer-ID des Twitch-Absenders'), id), err,
      note('Geschenke dieses Kontos werden nicht als Alert gezeigt, damit Twitch-Geschenke nicht den Stream füllen.'),
      toggle('Anonyme Geschenke nicht anzeigen', SW.state.hideAnonymous, (v) => {
        later('hideAnonymous', 'config', 'Geschenke', 'Anonyme Geschenke', () => !!SW.state.hideAnonymous, (x) => { SW.state.hideAnonymous = x; }, (x) => (x ? 'nicht zeigen' : 'zeigen'));
        SW.state.hideAnonymous = v;
        SW.changed('hideAnonymous');
      }),
      note('Twitch markiert Aufstockungen durch Twitch selbst ebenfalls als anonym. Mit diesem Schalter entfällt deshalb jedes anonyme Geschenk, auch das eines Zuschauers.'));
  }

  /* Wo steht diese Person? Alle Listen mit einem Klick umschalten */
  function personFinder(repaint) {
    const out = h('div', { class: 'pl-found', role: 'region', 'aria-label': 'Fundstellen' });
    const input = h('input', { type: 'search', maxlength: 64, placeholder: 'Person in allen Listen suchen', 'aria-label': 'Person in allen Listen suchen', oninput: () => show() });
    const all = () => (empty() ? [] : SW.state.lists);
    function show() {
      const q = input.value.trim().replace(/^@/, '').toLowerCase();
      if (!q) return out.replaceChildren();
      const names = [...new Set(all().flatMap((l) => l.members).filter((m) => m.toLowerCase().includes(q)))];
      if (/^\w{3,25}$/.test(q) && !names.some((n) => n.toLowerCase() === q)) names.push(input.value.trim().replace(/^@/, ''));
      out.replaceChildren(...(names.length ? names.slice(0, 6).map((n) => h('div', { class: 'pl-person' }, h('strong', { title: n }, n),
        h('div', { class: 'pl-personlists' }, all().map((l) => {
          const inside = l.members.includes(n);
          return h('button', { class: 'pl-membership', type: 'button', dataset: { k: `${n} ${l.id}` }, 'aria-pressed': String(inside), title: inside ? `Aus „${l.name}“ entfernen` : `Zu „${l.name}“ hinzufügen`, onclick: () => { const toggleMember = () => {
            const before = [...l.members];
            l.members = inside ? before.filter((m) => m !== n) : [n, ...before];
            SW.changed('lists');
            const undo = () => { current('lists', l).members = before; SW.changed('lists'); repaint(); show(); };
            if (inside) removed('Mitglied entfernt.', 'member', `${n} aus ${l.name}`, undo);
            else { SW.record?.(entry('create', 'member', `${n} in ${l.name}`), undo); SW.toast('1 hinzugefügt.', { icon: 'check' }); }
            repaint();
            show();
            setTimeout(() => out.querySelector(`[data-k="${CSS.escape(`${n} ${l.id}`)}"]`)?.focus(), 0);
          }; liveAsk(l, inside ? 'delete' : 'save', toggleMember); } }, SW.icon(inside ? 'check' : 'plus', 14), l.name);
        })))).concat(names.length > 6 ? [h('span', { class: 'muted' }, `${names.length - 6} weitere. Genauer suchen.`)] : [])
        : [h('span', { class: 'muted' }, 'Niemand gefunden. Ein Login hat 3 bis 25 Zeichen.')]));
    }
    return { field: h('label', { class: 'pl-search pl-person-search' }, SW.icon('search', 16), input), out };
  }

  function listsTab(body, params) {
    if (params.view === 'block') lists.id = 'blocklist';
    if (params.view === 'gifts') lists.id = 'gifts';
    if (params.id) lists.id = params.id;
    const area = h('div', { class: 'pl-split' });
    function repaint() {
      SW.invalid('giftSender', false); // das Feld wird neu gebaut
      const own = empty() ? [] : SW.state.lists.filter((l) => !l.system);
      if (!['blocklist', 'gifts'].includes(lists.id) && !own.some((l) => l.id === lists.id)) lists.id = own[0]?.id ?? null;
      const list = own.find((l) => l.id === lists.id);
      area.replaceChildren(listIndex(repaint), lists.id === 'gifts' ? giftPane() : lists.id === 'blocklist' ? blockDetail(repaint)
        : list ? ownDetail(list, repaint) : h('div', { class: 'pl-col' }, h('p', {}, 'Allein tut eine Liste nichts. Erst eine Regel gibt ihr eine Wirkung.'), memberPane(null, repaint)));
      fit();
    }
    const fit = () => area.firstElementChild?.fit();
    const finder = personFinder(() => repaint());
    body.append(h('div', { class: 'pl-toolbar' }, h('span', { class: 'muted' }, 'Eine Liste ist eine Gruppe von Zuschauern, die Regeln abfragen. Gespeichert wird die stabile Nutzer-ID.'), h('span', { class: 'pl-push' }, finder.field)), finder.out, area, note('Umbenannte Konten bleiben auf der Liste.'));
    repaint();
    requestAnimationFrame(fit); // erst jetzt steht die Seite im Fenster
    addEventListener('resize', fit);
    return () => { removeEventListener('resize', fit); SW.invalid('giftSender', false); };
  }

  /* ---------- Stimme ---------- */
  const VOICES = [...SW.VOICES].sort((a, b) => a[1].localeCompare(b[1]));
  let sample = 'Hallo, das ist eine Stimmprobe.'; // wird nicht gespeichert
  let savedVoice = null;

  function voiceTab(body) {
    const v = SW.state.voice;
    if (!SW.state.dirty.has('voice')) savedVoice = v.id;
    const unsaved = h('span', { class: 'pl-soon', 'aria-live': 'polite' });
    const status = h('p', { class: 'pl-result', role: 'status' });
    let playing = null;
    let timer = 0;
    const tech = (id) => (VOICES.find((x) => x[0] === id)?.[1] ?? id).split(' · ')[1] || '';
    const label = (id) => (tech(id) ? `Deutsch, Stimme ${tech(id).split(' ').pop()}` : id);
    const plays = {};
    const paintPlays = () => Object.entries(plays).forEach(([id, btn]) => {
      const on = playing === id;
      btn.firstChild.replaceChildren(SW.icon(on ? 'stop' : 'play', 18));
      btn.setAttribute('aria-pressed', String(on));
      btn.setAttribute('aria-busy', String(on));
      btn.setAttribute('aria-label', `${label(id)} ${on ? 'anhalten' : 'vorhören'}`);
      btn.disabled = !playing && !sample.trim();
    });
    function stop() { playing = null; clearTimeout(timer); status.textContent = ''; paintPlays(); }
    function start(id) {
      clearTimeout(timer);
      const fail = (message) => {
        playing = null;
        status.textContent = message;
        status.className = 'pl-result pl-error';
        paintPlays();
        SW.toast(message, { icon: 'warning' });
      };
      if ((SW.state.blockTerms || []).some((t) => sample.toLowerCase().includes(t.toLowerCase()))) return fail('Der Testsatz wurde von der Text-Richtlinie abgelehnt.');
      if (sim) return fail('Die Änderung konnte nicht gespeichert werden.');
      playing = id;
      status.className = 'pl-result';
      status.textContent = 'Vorhörprobe bereit. Im Entwurf ohne Ton.';
      timer = setTimeout(stop, 2500);
      paintPlays();
    }
    /* Die Wellenform ist der Abspielknopf */
    const play = (id) => (plays[id] = h('button', { class: 'pl-wplay', type: 'button', onclick: () => (playing === id ? stop() : start(id)) },
      h('span', {}), h('span', { class: 'pl-voicewave', 'aria-hidden': 'true' }, wave(hueOf(id) % 233, 64), wave(hueOf(id) % 233, 64))));
    const pick = (id) => {
      stop();
      later('voice', 'voice', 'Stimme', 'Standardstimme', () => SW.state.voice.id, (x) => { SW.state.voice.id = x; }, label);
      v.id = id;
      SW.changed('voice');
      paint();
      chosen.querySelector('.pl-wplay').focus();
    };
    const text = h('input', { type: 'text', maxlength: 200, oninput: () => { sample = text.value; counter.textContent = `${sample.length} von 200 Zeichen`; paintPlays(); } });
    text.value = sample;
    const counter = h('span', { class: 'muted' }, `${sample.length} von 200 Zeichen`);
    const chosen = h('section', { class: 'pl-chosen', 'aria-label': 'Standardstimme' });
    const others = h('ul', { class: 'pl-others' });
    const mark = () => { if (!SW.state.dirty.has('voice')) savedVoice = v.id; unsaved.textContent = SW.state.dirty.has('voice') && v.id !== savedVoice ? 'Ungespeicherte Stimme' : ''; };
    let shown = null;
    const paint = () => {
      shown = v.id;
      const factory = (id) => (id === 'de-DE-Neural2-B' ? h('small', { class: 'muted' }, 'Voreinstellung') : null);
      for (const k of Object.keys(plays)) delete plays[k];
      chosen.replaceChildren(
        h('div', { class: 'pl-vhead' }, h('h2', {}, label(v.id)), h('small', { class: 'muted' }, tech(v.id)), h('span', { class: 'muted' }, 'spricht deine Alerts'), factory(v.id) || '', unsaved),
        play(v.id),
        h('label', { class: 'pl-field' }, h('span', {}, 'Testsatz'), text),
        h('div', { class: 'pl-vmeta' }, counter),
        status);
      others.replaceChildren(...VOICES.filter(([id]) => id !== v.id).map(([id, name]) => h('li', {},
        h('span', { class: 'pl-vname' }, h('strong', {}, label(id)), h('small', { class: 'muted' }, tech(id)), factory(id)), play(id),
        h('button', { class: 'btn', type: 'button', onclick: () => pick(id), 'aria-label': `${name} als Standard wählen` }, 'Als Standard'))));
      mark();
      paintPlays();
    };
    body.append(h('div', { class: 'pl-voicebox' }, chosen, others,
      h('p', { class: 'pl-note muted' }, 'Die Ausgabe folgt der Text- und Sperrbegriff-Richtlinie. Anbieter: Google Cloud TTS')));
    paint();
    if (sim) start(v.id);
    const off = SW.on('change', (area) => { if (area && area !== 'voice') return; if (v.id !== shown) { stop(); paint(); } else mark(); });
    return () => { off?.(); clearTimeout(timer); };
  }

  /* Titel und Reiter in einer Zeile */
  function tabbed(root, params, title, tabs, first) {
    let cleanup = null;
    sim = '';
    const body = h('div', { class: 'pl-body' });
    const nav = h('nav', { class: 'sw-tabs pl-tabs', 'aria-label': title });
    const show = (id, p, silent) => {
      cleanup?.();
      body.replaceChildren();
      if (!silent && id !== current) sim = '';
      current = id;
      SW.draftStates = tabs[id].states ? () => {
        const pick = (key) => { sim = key; show(current); };
        const close = SW.dialog({ title: `Zustände: ${tabs[id].label}`, body: h('div', { class: 'pl-statelist' }, [['', 'Normal'], ...tabs[id].states].map(([key, text]) => h('button', { class: 'btn btn-quiet', type: 'button', 'aria-pressed': String(sim === key), onclick: () => { close(); pick(key); } }, text))), actions: [{ label: 'Schließen' }] });
      } : null;
      for (const b of nav.children) b.toggleAttribute('aria-current', b.dataset.id === id);
      if (!silent) history.replaceState(null, '', `#${root.dataset.plPlace}?tab=${id}`);
      cleanup = tabs[id].render(body, p || {}) || null;
    };
    nav.append(...Object.entries(tabs).map(([id, t]) => h('button', { type: 'button', dataset: { id }, onclick: () => show(id) }, t.label)));
    let current = first;
    root.append(h('div', { class: 'pl-head' }, h('h1', {}, title), nav), body);
    show(tabs[params.tab] ? params.tab : first, params, true);
    return () => { SW.draftStates = null; cleanup?.(); };
  }

  /* ---------- Kanal ---------- */
  const channel = () => SW.state.channels.find((c) => c.id === SW.state.channel);
  const isForeign = () => SW.isForeign?.() ?? channel()?.role !== 'owner';
  const mayManage = () => SW.state.superAdmin || channel()?.role === 'owner';
  // eine Quelle für Verbindung und OBS-Hilfe: URL oder der Grund, warum sie fehlt (Aside.tsx, ObsHelp)
  SW.overlayLink = () => {
    const problem = SW.overlayState() === 'unavailable' ? 'Die URL konnte nicht geladen werden.'
      : SW.demo === 'empty' || channel()?.status === 'invited' ? 'Die URL erscheint hier nach der Freischaltung.' : '';
    return { url: problem ? '' : SW.linkUrl('overlay'), problem };
  };
  // Die neue Adresse bleibt „nicht verbunden“, bis im Entwurf der Testzustand umgestellt wird
  let rotated = false;
  SW.on('change', (area) => { if (area === 'state' && rotated) { rotated = false; SW.state.setup.overlay = true; SW.changed('setup', ['overlay']); } });
  // POST /links/overlay|goal/rotate: nur Besitzer und Super-Admin, nur aktive Kanäle, kein Rückweg
  function rotate(role, done) {
    const what = role === 'goal' ? 'Ziel-Adresse' : 'Overlay-Adresse';
    const text = role === 'goal'
      ? 'Die alte Adresse funktioniert sofort nicht mehr, auch die Links aller Zähler. Trage die neuen in OBS ein, bis dahin bleiben die Zielleisten leer. Rückgängig geht nicht.'
      : 'Die alte Adresse funktioniert sofort nicht mehr. Trage die neue in OBS ein, bis dahin bleibt das Overlay leer. Rückgängig geht nicht.';
    SW.whenLive({ kind: 'save', always: true, title: `Neue ${what}?`, text, button: 'Neue Adresse erzeugen' }, () => {
      const links = (SW.state.setup.links ||= {});
      const key = `${SW.state.channel}:${role}`;
      links[key] = (links[key] || 0) + 1;
      if (role === 'overlay') { rotated = true; Object.assign(SW.state.setup, { overlay: false, tested: false, testState: '' }); }
      SW.changed('setup', ['links', 'overlay', 'tested', 'testState']);
      SW.record?.(entry('update', 'access', `${what} erneuert`));
      SW.toast(`Neue ${what}. Jetzt in OBS eintragen.`, { icon: 'check' });
      done();
    });
  }
  // POST /subscriptions/reconcile: Ergebnis steht an reserviertem Platz unter den Knöpfen
  const recon = { busy: false, text: '', bad: false, auth: false, channel: '' };
  // GET /goal/<token>?counter=<Kennung>: ohne Zähler zeigt die Seite nichts
  const goalLink = (c) => SW.linkUrl('goal').replace('#', `?counter=${encodeURIComponent(slug(c.key || c.name))}#`);
  let goalPick = null;
  const card = (icon, title, ...kids) => h('section', { class: 'pl-card' }, h('h2', {}, title), ...kids);
  // GET /status: configured.{claude, google_tts, chat_reply, webhook_encryption} (channel.ts actionStatus)
  const SERVICES = {
    claude: ['KI-Texte fehlen', 'KI-Antworten im Chat und KI-Begrüßungen nutzen nur den Ersatztext.'],
    google_tts: ['Sprachausgabe fehlt', 'Alerts laufen ohne Vorlesen.'],
    chat_reply: ['Chat-Antworten fehlen', 'Regeln mit „Im Chat antworten“ schreiben nichts in den Chat. „Neu autorisieren“ erteilt die Chat-Rechte.'],
    webhook_encryption: ['Webhooks fehlen', 'Webhook-Aktionen werden nicht gesendet.'],
  };
  function serviceValue(missing) {
    if (!missing.length) return 'Bereit';
    const text = missing.length === 1 ? SERVICES[missing[0]][0] : `${missing.length} Funktionen fehlen`;
    const b = h('button', { class: 'pl-link pl-services', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': `Aktionen: ${text}. Was nicht geht`, onclick: () => SW.popover(b,
      h('dl', { class: 'pl-svc' }, missing.map((k) => h('div', {}, h('dt', {}, SERVICES[k][0]), h('dd', {}, SERVICES[k][1])))),
      { label: 'Fehlende Funktionen', closeOnBlur: true }) }, text);
    return b;
  }
  const rows = (list) => h('dl', { class: 'pl-dl' }, list.map(([k, v, cls, title]) => h('div', { title: title || null }, h('dt', {}, k), h('dd', { class: cls || '' }, cls ? SW.icon(cls === 'pl-ok' ? 'check' : 'warning', 14) : null, v))));

  function connectionTab(body) {
    const redraw = () => {
      const label = body.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
      body.replaceChildren();
      drawConnection(body, redraw);
      if (label) body.querySelector(`[aria-label="${CSS.escape(label)}"]`)?.focus({ preventScroll: true });
    };
    redraw();
    const off = SW.on('change', (area) => { if (['stream', 'state', 'demo'].includes(area)) redraw(); });
    return () => { off(); SW.invalid('limits', false); };
  }

  function drawConnection(body, redraw) {
    const badLimits = new Set();
    SW.invalid('limits', false); // die Felder werden neu gebaut
    const fresh = empty();
    const subs = SW.state.subscriptions;
    const role = channel();
    const auth = fresh ? ['Nicht autorisiert', 'pl-warn'] : role?.status === 'blocked' ? ['Berechtigung fehlt', 'pl-bad'] : role?.status === 'invited' ? ['Nicht autorisiert', 'pl-warn'] : SW.state.setup?.twitch === false ? ['Prüfen erforderlich', 'pl-warn'] : ['Verbunden', 'pl-ok'];
    // Manager sehen die Twitch-Ereignisse nicht; das ist kein Fehler
    const noSubs = !fresh && role?.role === 'manager';
    const sync = fresh || noSubs || !mayManage() || !subs?.sync ? ['Status nicht verfügbar', ''] : subs.sync.ok ? ['Aktuell', 'pl-ok'] : subs.active > 0 ? ['Teilweise synchronisiert', 'pl-warn'] : ['Synchronisierung fehlgeschlagen', 'pl-bad'];
    const canRotate = mayManage() && !fresh;
    const url = (label, link, ok) => {
      const counters = fresh ? [] : SW.state.counters;
      const counter = counters.find((c) => c.id === goalPick) || counters.find((c) => c.goal != null) || counters[0];
      const value = link === 'goal' ? counter && goalLink(counter) : SW.linkUrl(link);
      const blocked = SW.overlayLink().problem;
      const problem = blocked || (link === 'goal' && !counter ? 'Lege zuerst einen Zähler an.' : '');
      const head = link === 'goal' && counter ? h('span', {}, label, h('select', { class: 'pl-goalpick', 'aria-label': 'Zähler für die Zielleiste', onchange: (e) => { goalPick = e.target.value; redraw(); } }, counters.map((c) => h('option', { value: c.id, selected: c === counter || null }, c.name)))) : h('span', {}, label);
      const input = h('input', { type: 'text', readonly: true, value: problem ? '' : value, placeholder: problem || null, 'aria-label': label, onfocus: (e) => e.target.select() });
      return h('div', { class: 'pl-url' }, head, input, btn('copy', 'URL kopieren', () => copy(value, ok), '', { disabled: !!problem || null, 'aria-label': `${label}: URL kopieren` }),
        canRotate ? h('button', { class: 'btn btn-quiet', type: 'button', disabled: !!blocked || role?.status !== 'active' || null, 'aria-label': `${label}: Neue Adresse`, onclick: () => rotate(link, () => { redraw(); setTimeout(() => body.querySelector(`input[aria-label="${label}"]`)?.focus({ preventScroll: true }), 0); }) }, 'Neue Adresse') : link === 'overlay' && !fresh ? h('small', { class: 'muted pl-whyrot' }, 'Neue Adresse: nur Besitzer und Super-Admin') : null);
    };
    const queued = SW.state.events.filter((e) => e.state === 'queued').length;
    const last = SW.state.events.filter((e) => e.state === 'played' && !e.test).sort((a, b) => new Date(b.at) - new Date(a.at))[0];
    const owner = SW.state.team.find((m) => m.role === 'owner')?.name;

    function limit(key, label, max, std, help) {
      const note_ = h('p', { class: 'pl-note muted' }, `${help} Erlaubt: 1 bis ${max}.`);
      const input = h('input', { type: 'number', min: 1, max, step: 1, disabled: sim === 'climits' || null, value: SW.state.limits[key] ?? std, 'aria-label': label, oninput: () => {
        const v = Number(input.value);
        const bad = !Number.isInteger(v) || v < 1 || v > max;
        input.setAttribute('aria-invalid', String(bad));
        note_.textContent = `${help} ${bad ? `Nur ganze Zahlen von 1 bis ${max}.` : `Erlaubt: 1 bis ${max}.`}`;
        note_.className = `pl-note ${bad ? 'pl-error' : 'muted'}`;
        bad ? badLimits.add(key) : badLimits.delete(key);
        invalid('limits', badLimits.size > 0);
      }, onchange: () => {
        const v = Number(input.value);
        if (!Number.isInteger(v) || v < 1 || v > max) return;
        const before = SW.state.limits[key];
        if (before === v) return;
        later('limits', 'config', 'Grenzen', label, () => SW.state.limits[key], (x) => { SW.state.limits[key] = x; });
        SW.state.limits[key] = v;
        SW.changed('limits');
      } });
      return h('div', {}, h('label', { class: 'pl-limit' }, h('span', {}, label), input), note_);
    }

    // config.timezone: nur für ctx.local_time (evaluation.ts), Vorgabe Europe/Berlin
    function timezone() {
      const current = SW.state.limits.timezone ?? 'Europe/Berlin';
      const zones = Intl.supportedValuesOf('timeZone');
      const select = h('select', { 'aria-label': 'Zeitzone', disabled: sim === 'climits' || null, onchange: () => {
        later('limits', 'config', 'Grenzen', 'Zeitzone', () => SW.state.limits.timezone ?? 'Europe/Berlin', (x) => { SW.state.limits.timezone = x; });
        SW.state.limits.timezone = select.value;
        SW.changed('limits');
      } }, (zones.includes(current) ? zones : [current, ...zones]).map((z) => h('option', { value: z }, z)));
      select.value = current;
      return h('div', {}, h('label', { class: 'pl-limit pl-zone' }, h('span', {}, 'Zeitzone'), select), note('Gilt für die Regelbedingung „Uhrzeit und Wochentag“.'));
    }

    const size = `Breite ${SW.state.scene.w} und Höhe ${SW.state.scene.h} eintragen.`;
    const urls = card('link', 'OBS-Browserquellen',
      url('Overlay-Browserquelle', 'overlay', 'Overlay-Browserquellen-URL kopiert.'),
      SW.overlayState() === 'stale' || sim === 'coutdated' ? h('p', { class: 'pl-note pl-warnline pl-outdated' }, 'Die Overlay-Seite in OBS ist älter als der Zuschnitt. Lade die Browserquelle in OBS neu, bis dahin laufen zugeschnittene Videos in voller Länge.') : null,
      url('Zielleiste für OBS', 'goal', 'URL der Zielleiste kopiert.'),
      h('ol', { class: 'pl-steps' }, h('li', {}, 'In OBS unter Quellen eine Browserquelle hinzufügen.'), h('li', {}, SW.overlayLink().problem || ['Die URL aus dem Feld „', h('button', { class: 'pl-link', type: 'button', onclick: (e) => e.target.closest('section').querySelector('[aria-label="Overlay-Browserquelle: URL kopieren"]').focus() }, 'Overlay-Browserquelle'), '“ einfügen.']), h('li', {}, size)));
    if (recon.channel !== SW.state.channel) Object.assign(recon, { busy: false, text: '', bad: false, auth: false, channel: SW.state.channel });
    const canSync = canRotate && role?.status === 'active';
    const isOwner = !isForeign(); // neu autorisieren kann nur, wem der Kanal gehört
    // POST /subscriptions/reconcile: created, removed, failedTypes; 503 eventsub_unavailable, 502 eventsub_reconcile_failed
    function reconcile() {
      if (recon.busy) return;
      SW.whenLive({ kind: 'save', text: 'Alertwerk legt fehlende Abos bei Twitch an und entfernt überflüssige.', button: 'Abos neu abgleichen' }, () => {
        const at = SW.state.channel;
        Object.assign(recon, { busy: true, bad: false, auth: false, text: 'Abos werden mit Twitch abgeglichen …' });
        redraw();
        setTimeout(() => {
          if (recon.channel !== at) return;
          recon.busy = false;
          if (sim === 'creconcile') Object.assign(recon, { bad: true, text: 'Abgleich nicht möglich: Twitch-Ereignisse sind gerade nicht verfügbar.' });
          else if (sim === 'creconcilefail') Object.assign(recon, { bad: true, text: 'Abgleich fehlgeschlagen. Versuche es gleich noch einmal.' });
          else if (sim === 'creconcilepart') Object.assign(recon, { bad: true, auth: true, text: 'Nicht angelegt: Shoutout erhalten. Hilft Abgleichen nicht, autorisiere neu.' });
          else {
            const made = subs ? subs.total - subs.active : 0;
            if (subs) { subs.active = subs.total; subs.sync = { ok: true }; SW.changed('subscriptions', ['active', 'sync']); }
            recon.text = `Abgleich fertig: ${made} angelegt, ${subs?.active ?? 0} von ${subs?.total ?? 0} aktiv.`;
          }
          redraw();
        }, 700);
      });
    }
    const missing = sim === 'csvc1' ? ['google_tts'] : sim === 'csvc4' ? Object.keys(SERVICES) : fresh ? ['chat_reply'] : [];
    let again;
    let sync_;
    const twitch = card('channel', 'Twitch',
      rows([
        ['Kanalinhaber', owner && owner !== 'Du' ? owner : role?.role === 'owner' ? role.name : 'Kanal verbunden'],
        ['Autorisierung', auth[0], auth[1]],
        ['Twitch-Ereignisse', noSubs ? 'Nicht verfügbar, nur für den Besitzer' : fresh || !mayManage() || !subs ? 'Nicht verfügbar' : `${subs.active} von ${subs.total}`, fresh || noSubs || !mayManage() ? '' : subs.active < subs.total ? 'pl-warn' : 'pl-ok', 'EventSub-Abos'],
        ['Abgleich', sync[0], sync[1], ['EventSub-Synchronisierung', subs?.sync?.text].filter(Boolean).join(': ')],
        ['Aktionen', serviceValue(missing), missing.length ? 'pl-warn' : 'pl-ok'],
        ['Berechtigungen', fresh ? '0 aktiv' : '12 aktiv'],
      ]),
      h('div', { class: 'pl-inline' },
        again = btn('replay', 'Neu autorisieren', () => SW.toast('Weiter zur Anmeldung bei Twitch (im Entwurf ohne Wirkung)', { icon: 'link' }), ''),
        sync_ = canSync ? h('button', { class: 'btn', type: 'button', 'aria-disabled': recon.busy ? 'true' : null, 'aria-label': 'Abos neu abgleichen', onclick: reconcile }, 'Abos neu abgleichen') : null,
        btn('undo', 'Anzeige neu laden', () => { paint(); SW.toast('Status, Twitch-Ereignisse, Links, Konto und Manager neu geladen', { icon: 'check' }); }, 'btn-quiet')),
      h('p', { class: `pl-note pl-reserve ${recon.bad ? 'pl-error' : 'muted'}`, role: 'status' }, recon.channel === SW.state.channel ? recon.text : ''));
    const ov = fresh ? 'disconnected' : SW.overlayState(); // dieselbe Quelle wie der Kopf
    const overlayOk = ov === 'connected' || ov === 'stale';
    const overlayUnknown = ov === 'checking' || ov === 'unavailable';
    const asTest = (b) => { b.dataset.test = ''; return b; };
    const reauth = () => SW.toast('Weiter zur Anmeldung bei Twitch (im Entwurf ohne Wirkung)', { icon: 'link' });
    const subsUnknown = !fresh && (noSubs || !mayManage() || !subs);
    const subsOk = !fresh && !subsUnknown && subs.active >= subs.total;
    const tested = !fresh && !!SW.state.setup?.tested;
    const overlayLink = SW.overlayLink();
    const copyOverlay = () => copy(overlayLink.url, 'Overlay-Browserquellen-URL kopiert.');
    const open = [auth[1] === 'pl-ok', overlayOk || overlayUnknown, subsOk || subsUnknown, tested].filter((ok) => !ok).length;
    const offline = SW.liveState() === 'off';
    const head = open ? `${open === 1 ? '1 Punkt' : `${open} Punkte`}${offline ? ' vor dem Stream' : ''} offen` : subsUnknown || overlayUnknown ? 'Stand teilweise unbekannt' : offline ? 'Bereit für den Stream' : 'Alles verbunden';
    const sendTest = () => SW.whenLive('test', () => {
      if (!['connected', 'stale'].includes(SW.overlayState())) return SW.toast('Overlay nicht verbunden. Der Test kommt nicht an.', { icon: 'warning' });
      const item = SW.fire('follow', { user: 'Testperson' }, { runActions: false });
      const proof = (state) => { Object.assign(SW.state.setup, { testState: state, tested: state === 'arrived' }); SW.changed('setup', ['testState', 'tested']); redraw(); };
      proof('sent');
      const url = SW.linkUrl('overlay');
      setTimeout(() => {
        if (url !== SW.linkUrl('overlay') || item.state === 'queued') return; // wartet noch, Nachweis gilt je Adresse
        proof(sim !== 'cnoalert' && ['played', 'topfi'].includes(item.state) ? 'arrived' : 'none');
      }, 900);
      SW.toast('Test gesendet.', { icon: 'check', action: 'Ansehen', onAction: () => SW.go('live') });
      setTimeout(() => body.querySelector('[data-test]')?.focus({ preventScroll: true }), 0);
    });
    let primary = true; // nur der erste offene Punkt bekommt den gelben Knopf
    const fix = (text, run, where) => { const b = h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', 'aria-label': `${where}: ${text}`, onclick: run }, text); primary = false; return b; };
    const tf = fresh ? null : SW.state.topfi;
    const tfText = !tf?.configured ? 'Nicht eingerichtet' : tf.enabled ? 'Übergabe an Topfi aktiv' : 'Übergabe ist aus';
    const twitchBroken = auth[1] !== 'pl-ok' || (!subsOk && !subsUnknown);
    // Ursache entscheidet: fehlt die Berechtigung, hilft nur neu autorisieren, sonst der Abgleich
    const needAuth = auth[1] !== 'pl-ok' || recon.auth;
    again.hidden = !isOwner || (twitchBroken && needAuth);
    if (sync_) sync_.hidden = twitchBroken && !needAuth;
    const repair = () => (needAuth
      ? (isOwner ? fix('Neu autorisieren', reauth, 'Ereignisse von Twitch') : h('small', { class: 'muted' }, 'Neu autorisieren kann nur, wem der Kanal gehört.'))
      : canSync ? fix('Abos neu abgleichen', reconcile, 'Ereignisse von Twitch') : h('small', { class: 'muted' }, 'Abgleichen können Besitzer und Super-Admin.'));
    const subsText = noSubs ? 'Nicht verfügbar, nur für den Besitzer' : fresh ? 'Noch keine Ereignisse' : `${subs.active} von ${subs.total} Ereignissen`;
    const ready = h('section', { class: 'pl-ready', 'aria-label': 'Bereit für den Stream' },
      h('div', { class: 'pl-ready-head' },
        h('h2', {}, head),
        h('span', { class: 'muted' }, `Warteschlange: ${fresh ? '—' : queued} · Letzter Alert: ${last && !fresh ? `${SW.EV[last.ev].label} · ${SW.time(last.at)}` : '—'}`)),
      h('div', { class: 'pl-route' },
        station('Twitch', auth[1] === 'pl-ok', [auth[0]]),
        leg('Ereignisse von Twitch', twitchBroken || (subsUnknown && 'unknown'),
          h('strong', {}, 'Ereignisse von Twitch'), h('span', {}, auth[1] !== 'pl-ok' ? auth[0] : subs?.sync?.text || subsText), twitchBroken ? repair() : null),
        station('Alertwerk', subsUnknown ? null : true, noSubs ? ['Nicht verfügbar,', 'nur für den Besitzer'] : [subsText],
          h('div', { class: `pl-branch${tf?.configured && tf.enabled ? '' : ' pl-idle'}` }, h('i', { 'aria-hidden': 'true' }),
            h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('channel', { tab: 'topfi' }) }, 'Topfi'), h('small', { class: 'muted' }, tfText))),
        leg('Overlay in OBS', overlayUnknown ? 'unknown' : !overlayOk, h('strong', {}, 'Overlay in OBS'), h('span', {}, 'Nicht verbunden'), overlayLink.problem ? h('small', { class: 'muted' }, overlayLink.problem) : fix('URL kopieren', copyOverlay, 'Overlay in OBS')),
        station('OBS', overlayUnknown ? null : overlayOk && tested, [overlayUnknown ? 'Stand unbekannt' : overlayOk ? 'Verbunden' : 'Nicht verbunden', { arrived: 'Im Overlay angekommen', sent: 'Test gesendet', none: 'Kein Alert ausgelöst' }[fresh ? '' : SW.state.setup?.testState] || (tested ? 'Im Overlay angekommen' : 'Noch nicht getestet')],
          tested ? h('button', { class: 'pl-link', type: 'button', dataset: { test: '' }, onclick: sendTest }, SW.testLabel()) : asTest(fix(SW.testLabel(), sendTest, 'Test')))));
    const limits = card('sliders', 'Grenzen',
      limit('queue', 'Warteschlange: höchstens (Alerts)', 100, 20, 'Ist die Warteschlange voll, verfällt der älteste wartende normale Alert. Warten nur noch Alerts, die vor den normalen kommen, wird der neue verworfen.'),
      limit('chat', 'Chat-Regeln: höchstens (Auslösungen pro Minute)', 1000, 10, 'Chat-Nachrichten, die darüber hinaus eine Chat-Regel auslösen würden, bleiben in dieser Minute ohne Wirkung.'),
      timezone());
    const grid = h('div', { class: 'pl-col pl-gap' }, ready, h('div', { class: 'pl-conn' }, urls, twitch, limits));
    function paint() { body.replaceChildren(fresh ? h('p', { class: 'pl-note' }, 'Erste Schritte: Twitch autorisieren, Overlay-URL in OBS einfügen, Test senden.') : '', grid); }
    paint();
  }

  /* Ein Stück Strecke: durchgezogen, oder genau hier unterbrochen mit Grund und Lösung */
  const leg = (name, broken, ...why) => h('div', { class: `pl-leg${broken === 'unknown' ? ' pl-unknownleg' : broken ? ' pl-cutleg' : ''}` },
    h('span', { class: 'pl-wire', role: 'img', 'aria-label': `${name}: ${broken === 'unknown' ? 'Stand unbekannt' : broken ? 'unterbrochen' : 'steht'}` }), h('div', { class: 'pl-why' }, broken && broken !== 'unknown' ? why : null));
  const station = (name, ok, lines, extra) => h('div', { class: `pl-stop${ok === null ? ' pl-stop-unknown' : ok ? '' : ' pl-stop-open'}` }, h('i', { 'aria-hidden': 'true' }), h('strong', {}, name), lines.map((l) => h('small', { title: l }, l)), extra || null);
  function topfiTab(body) {
    const fresh = empty();
    const t = fresh ? { configured: false, enabled: false, subtitles: true, image: null } : SW.state.topfi;
    let checks = [];
    let busy = '';
    let timer = 0;
    let test = { text: '', busy: false, bad: false };
    let testTimer = 0;
    const chip = h('span', { class: 'pl-state', role: 'status' });
    const hint = h('p', { class: 'pl-note muted pl-reserve' });
    const conn = h('p', { class: 'pl-note pl-reserve', 'aria-live': 'polite' });
    const enabled = h('div', {});
    const state = () => {
      if (sim.startsWith('chip:')) return [sim.slice(5), sim === 'chip:Bereit' ? 'pl-ok' : 'pl-warn'];
      if (!t.configured) return ['Nicht eingerichtet', 'muted'];
      if (busy) return ['Verbindung wird geprüft …', 'muted'];
      if (!t.lastCheck) return ['Noch nicht geprüft', 'muted'];
      if (!t.enabled) return t.lastCheck.ok ? ['Topfi erreichbar, Übergabe ist aus', 'pl-warn'] : ['Übergabe ist aus', 'muted'];
      return t.lastCheck.ok ? ['Bereit', 'pl-ok'] : ['Gerade nicht bereit', 'pl-warn'];
    };
    const route = h('div', { class: 'pl-route pl-route4', 'aria-label': 'Weg eines Alerts zu Topfi' });
    function paint() {
      const [text, cls] = state();
      chip.textContent = text;
      chip.className = `pl-state ${cls}`;
      const on = t.configured && t.enabled;
      hint.textContent = !t.configured ? 'Zum Übergeben werden Zugangsdaten benötigt.' : t.enabled ? 'Topfi läuft im Alert-Overlay, ohne eigene OBS-Quelle. Ein Test ohne Sprache zeigt nur den Ersatz-Alert.' : 'Das Widget erscheint im Alert-Overlay, sobald Alerts an Topfi übergeben werden. Testen geht erst dann.';
      if (sim === 'unknown') hint.textContent = 'Status nicht abrufbar. Ob Zugangsdaten gespeichert sind, ist unbekannt.';
      if (sim === 'unusable') hint.textContent = 'Die gespeicherten Zugangsdaten sind nicht nutzbar. Bitte neu eintragen.';
      const failedCheck = sim === 'p429' ? 'Zu viele Prüfungen. Bitte warte eine Minute.' : sim === 'p5s' ? 'Die Verbindungsprüfung ist noch nicht abgeschlossen. Der angezeigte Status wurde nicht aktualisiert.' : sim === 'pfail' ? 'Verbindungsprüfung fehlgeschlagen: Zeitüberschreitung' : '';
      conn.textContent = failedCheck || (busy === 'secret' ? 'Zugangsdaten werden gespeichert …' : busy ? 'Verbindung wird geprüft …' : !t.configured ? 'Zuerst die Zugangsdaten speichern.' : !t.lastCheck ? 'Noch nicht geprüft' : `Letzter Verbindungsstatus: ${t.lastCheck.text} · ${SW.time(t.lastCheck.at)}`);
      if (test.text && !failedCheck && !busy) conn.textContent = test.text;
      conn.classList.toggle('pl-error', !!test.bad);
      check.disabled = !t.configured || !!busy;
      tryout.disabled = !on || !!busy;
      tryout.setAttribute('aria-disabled', String(!!test.busy)); // behält den Tastaturfokus
      speak.disabled = !on || test.busy;
      removeBtn.hidden = !t.configured;
      for (const i of fields) i.placeholder = t.configured ? '••••••••' : '';
      creds.textContent = sim === 'unknown' ? 'Stand unbekannt' : sim === 'unusable' ? 'nicht nutzbar' : t.configured ? 'gespeichert' : 'fehlen';
      if (!t.configured || sim === 'unusable') openCreds(true);
      const at = [...enabled.querySelectorAll('[role=switch]')].indexOf(document.activeElement);
      enabled.replaceChildren(
        toggle('Alerts an Topfi übergeben', t.enabled, (v) => flip('enabled', 'Alerts an Topfi übergeben', v), !t.configured),
        toggle('Untertitel', t.subtitles !== false, (v) => flip('subtitles', 'Untertitel', v)));
      if (at >= 0) enabled.querySelectorAll('[role=switch]')[at]?.focus();
      const unreachable = on && (!!failedCheck || t.lastCheck?.ok === false || ['chip:Gerade nicht bereit', 'chip:Status nicht abrufbar', 'unusable'].includes(sim));
      const overlayOff = !fresh && (SW.overlayState() !== 'connected' || sim === 'chip:Kein Overlay mit Topfi verbunden');
      let primary = true;
      const fix = (label, run) => { const b = h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick: run }, label); primary = false; return b; };
      const why = (title, reason, button) => [h('strong', {}, title), h('span', {}, reason), button];
      route.replaceChildren(
        station('Ereignis', true, sim === 'rload' ? ['Wird geladen …'] : sim === 'rna' ? ['Nicht verfügbar'] : !run ? ['Noch keins übergeben'] : [run.text, when],
          run ? h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('live', event ? { view: 'log', event: event.id } : { view: 'log' }) }, 'In Ereignisse ansehen') : null),
        leg('Übergabe an Alertwerk', false),
        station('Alertwerk', on, [on ? 'Übergibt an Topfi' : 'Übergibt nicht']),
        leg('Alertwerk zu Topfi', !on || unreachable, ...(!on
          ? why('Nicht übergeben', t.configured ? 'Übergabe ist aus' : 'Zugangsdaten fehlen', t.configured ? fix('Einschalten', () => flip('enabled', 'Alerts an Topfi übergeben', true)) : fix('Eintragen', () => { openCreds(true); fields[0].focus(); }))
          : why('Topfi nicht erreichbar', failedCheck || t.lastCheck?.text || text, fix('Erneut prüfen', () => check.click())))),
        station('Topfi', !unreachable && t.configured, [], chip),
        leg('Topfi zum Overlay', overlayOff, h('strong', {}, 'Overlay in OBS'), h('span', {}, 'Nicht verbunden'), overlayOff ? fix('Zur Verbindung', () => SW.go('channel', { tab: 'verbindung' })) : null),
        station('Overlay', !overlayOff, [overlayOff ? 'Nicht verbunden' : 'Verbunden', run ? `Zuletzt: ${result}` : 'Noch nichts gespielt', sim === 'stale' && run ? `Stand von ${SW.time(run.at)}` : ''].filter(Boolean)));
      // Einstellungen gesperrt, solange Zugangsdaten gespeichert werden
      if (busy === 'secret') for (const el of [...enabled.querySelectorAll('button'), ...fields, removeBtn, preview.parentElement?.querySelector('select')].filter(Boolean)) el.disabled = true;
      else for (const el of [...fields, removeBtn, preview.parentElement?.querySelector('select')].filter(Boolean)) el.disabled = false;
      paintPreview();
    }
    const flip = (key, label, v) => {
      later('topfi', 'topfi', 'Topfi', label, () => SW.state.topfi[key] !== false && !!SW.state.topfi[key], (x) => { SW.state.topfi[key] = x; }, (x) => (x ? 'an' : 'aus'));
      t[key] = v;
      SW.changed('topfi');
      paint();
      setTimeout(() => document.querySelector(`.pl-part [role="switch"][aria-label="${label}"]`)?.focus({ preventScroll: true }), 0);
    };
    const field = (label, type) => h('input', { type, 'aria-label': label, autocomplete: 'off', oninput: () => { save.disabled = !fields.every((i) => i.value.trim()); err.textContent = ''; } });
    const fields = [field('Overlay-URL', 'url'), field('API-URL', 'url'), field('API-Key', 'password')];
    const err = h('p', { class: 'pl-error pl-reserve', role: 'alert' });
    const owned = () => (isForeign() ? `Zugangsdaten für ${channel().name}` : 'Zugangsdaten');
    const broke = (what) => { const text = `${owned()} konnten nicht ${what} werden: Die Anfrage konnte nicht abgeschlossen werden.`; err.textContent = text; SW.toast(text, { icon: 'warning', tone: 'error' }); };
    const save = h('button', { class: 'btn btn-primary', type: 'submit', disabled: true }, `${owned()} speichern`);
    const removeBtn = btn('trash', `${owned()} entfernen`, () => ask({ title: `Topfi-${owned()} entfernen?`, button: 'Entfernen', text: `Topfi-${owned()} entfernen? Die Übergabe an Topfi wird ausgeschaltet, und das Widget verschwindet aus dem Overlay.` }, () => {
        if (sim === 'cremove') return broke('entfernt');
        Object.assign(t, { configured: false, enabled: false, lastCheck: null });
        SW.changed('topfi', ['configured', 'enabled', 'lastCheck']);
        SW.record?.(entry('delete', 'topfi', 'Zugangsdaten entfernt'));
        SW.toast(`${owned()} entfernt.`, { icon: 'trash' });
        paint();
      }), 'btn-danger');
    const form = h('form', { class: 'pl-col', novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      if (!fields.slice(0, 2).every((i) => i.validity.valid)) { err.textContent = 'Die Zugangsdaten sind unvollständig oder ungültig.'; return; }
      if (!/^https:/i.test(fields[0].value) || !/^https:/i.test(fields[1].value)) { err.textContent = 'Diese Adresse ist für Topfi nicht freigegeben.'; return; }
      SW.whenLive('save', () => {
      save.disabled = true;
      save.textContent = 'Wird gespeichert …';
      busy = 'secret';
      paint();
      timer = setTimeout(() => {
        busy = '';
        save.textContent = `${owned()} speichern`;
        if (sim === 'csave') { paint(); return broke('gespeichert'); }
        t.configured = true;
        fields.forEach((i) => { i.value = ''; });
        SW.changed('topfi', ['configured']);
        SW.record?.(entry('update', 'topfi', 'Zugangsdaten gesetzt'));
        SW.toast(`${owned()} gespeichert.`, { icon: 'check' });
        paint();
      }, 500);
      });
    } },
    ['Overlay-URL', 'API-URL', 'API-Key'].map((label, i) => h('label', { class: 'pl-field' }, h('span', {}, label), fields[i])),
    note('Wird sofort und verschlüsselt gespeichert. Gespeicherte Werte sind nicht auslesbar. Alle drei Felder sind Pflicht, auch beim Ändern.'),
    err, h('div', { class: 'pl-inline' }, save, removeBtn));
    const check = btn('replay', 'Verbindung prüfen', () => {
      const now = Date.now();
      checks = checks.filter((at) => now - at < 60000);
      if (checks.length >= 5) return SW.toast('Zu viele Prüfungen. Bitte warte eine Minute.', { icon: 'warning' });
      checks.push(now);
      clearTimeout(testTimer);
      test = { text: '' };
      busy = 'check';
      paint();
      timer = setTimeout(() => { busy = ''; t.lastCheck = { at: new Date(), ok: true, text: 'Bereit' }; paint(); }, 900);
    });
    const speak = h('input', { type: 'checkbox' });
    const step = (ms, run) => { testTimer = setTimeout(() => { run(); paint(); }, ms); };
    const tryout = h('button', { class: 'btn', type: 'button', onclick: () => {
      if (test.busy) return;
      const speaks = speak.checked;
      const start = () => {
        clearTimeout(testTimer);
        if (SW.state.dirty.has('topfi')) { test = { bad: true, text: 'Erst speichern: getestet wird der gespeicherte Stand.' }; return paint(); }
        if (empty() || !SW.state.alerts.length) { test = { bad: true, text: 'Kein Alert vorhanden. Lege zuerst einen an.' }; return paint(); }
        test = { busy: true, text: 'Test wird eingereiht …' };
        paint();
        step(500, () => {
          test.text = 'Angenommen, warte auf das Overlay …';
          step(1100, () => {
            const at = SW.time(new Date());
            test = SW.overlayState() === 'disconnected' ? { text: 'Angenommen. Wartet, bis das Overlay verbunden ist.' }
              : sim === 'tfail' ? { bad: true, text: 'Fehlgeschlagen: Weder Topfi noch der Ersatz-Alert liefen.' }
                : !speaks ? { text: `Ersatz-Alert im Overlay, Topfi nicht angefragt · ${at}` }
                  : sim === 'tbusy' ? { text: `Topfi belegt: Ersatz-Alert im Overlay · ${at}` }
                    : { text: `An Topfi übergeben · ${at}` };
          });
        });
      };
      SW.whenLive('test', start); // in beiden Fällen erscheint etwas im Overlay
    } }, isForeign() ? `Topfi in ${channel().name} testen` : 'Topfi testen');
    const creds = h('span', { class: 'muted' });
    const change = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', onclick: () => openCreds(form.hidden) }, 'Ändern');
    const openCreds = (open) => { form.hidden = !open; change.setAttribute('aria-expanded', String(open)); change.textContent = open ? 'Schließen' : 'Ändern'; };
    form.hidden = true;
    const images = (fresh ? [] : library()).filter((m) => m.kind === 'image');
    const preview = h('div', { class: 'pl-widget' });
    const paintPreview = () => {
      const m = images.find((x) => x.id === t.image);
      preview.replaceChildren(h('div', { class: 'al-topfi' }, m ? h('span', { class: 'al-topfi-pic', style: { '--hue': String(m.hue ?? 180) }, title: m.name }, picture(m.hue ?? 180)) : SW.icon('topfi', 28),
        h('span', {}, h('strong', {}, 'Topfi'), t.subtitles !== false ? h('small', {}, 'Beispiel-Untertitel') : null)));
    };
    const select = h('select', { 'aria-label': 'Vorschaubild für die Szene', onchange: () => {
      later('topfi', 'topfi', 'Topfi', 'Vorschaubild', () => SW.state.topfi.image ?? null, (x) => { SW.state.topfi.image = x; }, (x) => images.find((m) => m.id === x)?.name || 'Kein Bild');
      t.image = select.value || null;
      SW.changed('topfi');
      paintPreview();
    } }, h('option', { value: '' }, 'Kein Bild ausgewählt'), images.map((m) => h('option', { value: m.id }, m.name)));
    select.value = t.image || '';
    const run = fresh ? null : t.lastRun;
    const event = SW.state.events.find((e) => e.state === 'topfi');
    if (sim === 'load' || sim === 'wait') {
      body.append(failed(sim === 'load' ? 'Topfi-Einstellungen konnten nicht geladen werden.' : 'Topfi-Einstellungen warten auf die Verbindung.', 'Erneut laden', () => { sim = ''; body.replaceChildren(); topfiTab(body); }));
      return;
    }
    const result = sim.startsWith('r:') ? sim.slice(2) : run?.ok ? 'gespielt' : 'fehlgeschlagen';
    const when = run ? new Date(run.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '';
    const part = (title, ...kids) => h('section', { class: 'pl-part' }, h('div', { class: 'pl-part-head' }, h('h2', {}, title), kids.shift()), kids);
    body.append(h('div', { class: 'pl-topfi' },
      note('Alerts an Topfi übergeben. Platziert wird das Widget in der Szene.'),
      route,
      h('div', { class: 'pl-topfi-low' },
        // das Formular steht am Ende der Spalte: beim Öffnen verschiebt sich nichts darüber
        part('Einstellungen', null, enabled, hint, h('div', { class: 'pl-inline' }, check, tryout, h('label', { class: 'pl-speak' }, speak, 'An Topfi übergeben, mit Sprache')), conn,
          h('div', { class: 'pl-switchrow' }, h('span', {}, 'Zugangsdaten ', creds), change), form),
        part('So erscheint Topfi', h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('alerts', { tab: 'scene' }) }, 'In der Szene platzieren'), preview,
          h('label', { class: 'pl-field' }, h('span', {}, 'Vorschaubild'), select),
          note('Das Bild erscheint als Vorschau des Topfi-Widgets im Szeneneditor.')))));
    paint();
    return () => { clearTimeout(timer); clearTimeout(testTimer); };
  }

  const teamQuery = { q: '' };
  const CHANGED = { alert: 'Alert', rule: 'Regel', counter: 'Zähler', media: 'Datei', list: 'Liste', access: 'Zugriff' };
  function teamTab(body) {
    if (!mayManage() || sim === 'asmanager') return void body.append(card('list', 'Manager', h('p', {}, 'Du bist Manager in diesem Kanal. Manager sehen, laden ein und entfernen nur Besitzer und Super-Admin.')));
    const list = h('ul', { class: 'pl-team' });
    const arr = () => (empty() ? SW.state.team.filter((m) => m.role === 'owner') : SW.state.team);
    const status = h('p', { class: 'pl-result', role: 'status' });
    const say = (text, bad) => { status.textContent = text; status.className = `pl-result${bad ? ' pl-error' : ''}`; };
    const login = h('input', { type: 'text', autocomplete: 'off', maxlength: 25, placeholder: 'Login einladen', 'aria-label': 'Login einladen' });
    const invite = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Einladen');
    const form = h('form', { class: 'pl-inline', onsubmit: (e) => {
      e.preventDefault();
      const v = login.value.trim().replace(/^@/, '');
      if (!v) return say('Gib einen Twitch-Login ein.', true);
      if (!/^\w{3,25}$/.test(v)) return say('Ein Twitch-Konto wurde nicht gefunden.', true);
      if (SW.state.team.some((m) => m.name.toLowerCase() === v.toLowerCase())) return say('Ist schon eingetragen.', true);
      const m = { name: v, role: 'manager' };
      SW.state.team.push(m);
      login.value = '';
      SW.changed('team');
      SW.record?.(entry('create', 'access', v), () => { SW.state.team.splice(SW.state.team.indexOf(m), 1); SW.changed('team'); paint(); });
      say('Manager eingeladen.');
      paint();
    } }, login, invite);
    if (sim) say(sim === 'member' ? 'Das Mitglied wurde nicht gefunden.' : sim === 'account' ? 'Ein Twitch-Konto wurde nicht gefunden.' : 'Die Anfrage konnte nicht abgeschlossen werden.', true);
    const count = h('span', { class: 'muted pl-push' });
    const find = search('Manager suchen', teamQuery.q, (v) => { teamQuery.q = v; paint(); });
    function paint() {
      find.hidden = arr().length < 8;
      list.replaceChildren(...arr().filter((m) => m.name.toLowerCase().includes(teamQuery.q.toLowerCase())).map((m) => {
        const owner = m.role === 'owner';
        const last = SW.state.changes.find((e) => e.who === m.name);
        const what = last ? [CHANGED[last.items[0]?.kind], last.items[0]?.name].filter(Boolean).join(' ') || 'Änderung' : '';
        return h('li', {},
          mono(m.name), h('span', { class: 'pl-who' }, h('strong', { title: m.name }, `@${m.name}`), h('span', { class: 'muted' }, owner ? 'Besitzer' : 'Manager')),
          h('span', { class: 'pl-may' }, owner ? 'Alles, auch Team und endgültiges Löschen' : 'Alles einrichten und testen'),
          last ? h('span', { class: 'pl-last' }, h('button', { class: 'pl-link', type: 'button', title: what, onclick: () => SW.go('changes', { id: last.id }) }, what),
            h('small', { class: 'muted' }, new Date(last.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })))
            : h('span', { class: 'pl-last muted' }, 'Noch keine Änderung'),
          owner ? h('span', { class: 'pl-slot' }) : btn('trash', 'Entfernen', () => ask({ title: 'Manager entfernen', text: `Manager @${m.name} entfernen?`, button: 'Entfernen' }, () => { say('Manager entfernt.'); remove(SW.state.team, m, 'team', 'access', m.name, paint, 'Manager entfernt.'); }), 'btn-quiet', { 'aria-label': `Manager @${m.name} entfernen` }));
      }));
      count.textContent = `${arr().length} im Team`;
    }
    const may = (who, items) => [h('h2', {}, who), h('ul', {}, items.map((t) => h('li', {}, t)))];
    body.append(h('div', { class: 'pl-access' },
      h('div', { class: 'pl-col' },
        h('div', { class: 'pl-toolbar' }, form, find, count),
        status,
        h('div', { class: 'pl-team-head', 'aria-hidden': 'true' }, h('span', {}), h('span', {}, 'Person'), h('span', {}, 'Darf'), h('span', {}, 'Letzte Änderung'), h('span', {})),
        list),
      h('aside', { class: 'pl-col', 'aria-label': 'Rechte je Rolle' },
        may('Manager dürfen', ['Regeln, Alerts und Szene einrichten', 'Medien, Zähler, Listen und Stimme pflegen', 'Test-Ereignisse senden', 'In den Papierkorb verschieben und zurückholen']),
        may('Nur der Besitzer darf', ['Manager einladen und entfernen', 'Endgültig löschen', 'Den Stand der Twitch-Ereignisse sehen']),
        note('Eingeladene Manager haben sofort Zugriff. Sie melden sich mit ihrem Twitch-Konto an.'),
        h('button', { class: 'pl-link', type: 'button', onclick: () => SW.go('changes') }, 'Alle Änderungen ansehen'))));
    paint();
  }

  SW.place('material', { title: 'Material', render: (root, params) => {
    root.classList.add('pl-root');
    root.dataset.plPlace = 'material';
    return tabbed(root, params, 'Material', {
      medien: { label: 'Medien', icon: 'material', render: mediaTab, states: [['load', 'Ladefehler'], ['upload', 'Upload-Fehler'], ['delete', 'Löschen fehlgeschlagen'], ['trim-gone', 'Zuschnitt: Video fehlt'], ['trim-busy', 'Zuschnitt: wird gelöscht'], ['deleting', 'Löschen läuft noch'], ['nousage', 'Auslastung unbekannt']] },
      zaehler: { label: 'Zähler', icon: 'target', render: countersTab, states: [['loading', 'Lädt'], ['load', 'Ladefehler'], ['save', 'Speichern fehlgeschlagen'], ['busy', 'Schreiben läuft']] },
      listen: { label: 'Listen', icon: 'list', render: listsTab, states: [['loading', 'Mitglieder laden'], ['load', 'Ladefehler']] },
      stimme: { label: 'Stimme', icon: 'mic', render: voiceTab, states: [['rate', 'Vorhören fehlgeschlagen']] },
    }, 'medien');
  } });
  SW.place('channel', { title: 'Kanal', render: (root, params) => {
    root.classList.add('pl-root');
    root.dataset.plPlace = 'channel';
    return tabbed(root, params, 'Kanal', {
      verbindung: { label: 'Verbindung', icon: 'link', render: connectionTab, states: [['climits', 'Grenzen nicht geladen'], ['coutdated', 'Overlay-Seite veraltet'], ['creconcile', 'Abgleich nicht möglich'], ['creconcilefail', 'Abgleich fehlgeschlagen'], ['creconcilepart', 'Abgleich nur teilweise'], ['cnoalert', 'Test ohne Alert'], ['csvc1', 'Ein Dienst fehlt'], ['csvc4', 'Mehrere Dienste fehlen']] },
      topfi: { label: 'Topfi', icon: 'topfi', render: topfiTab, states: [['tfail', 'Test fehlgeschlagen'], ['tbusy', 'Topfi beim Test belegt'], 
        ...['Wird geprüft', 'Status nicht abrufbar', 'Nicht eingerichtet', 'Verbindung wird geprüft …', 'Übergabe ist aus', 'Noch nicht geprüft', 'Bereit', 'Gerade nicht bereit', 'Topfi ist beschäftigt', 'Kein Overlay mit Topfi verbunden', 'Topfi erreichbar, Übergabe ist aus'].map((t) => [`chip:${t}`, `Status: ${t}`]),
        ['load', 'Ladefehler'], ['wait', 'Wartet auf Verbindung'], ['unknown', 'Zugangsdaten unbekannt'], ['unusable', 'Zugangsdaten nicht nutzbar'], ['p429', 'Prüfung: zu viele'], ['p5s', 'Prüfung: Frist'], ['pfail', 'Prüfung: Fehler'],
        ...['läuft', 'gespielt', 'Ende nicht bestätigt', 'Ersatz-Alert', 'fehlgeschlagen', 'unbekannt'].map((t) => [`r:${t}`, `Übergabe: ${t}`]),
        ['rload', 'Übergabe lädt'], ['rna', 'Übergabe nicht verfügbar'], ['stale', 'Veralteter Stand'], ['csave', 'Zugangsdaten: Speichern schlägt fehl'], ['cremove', 'Zugangsdaten: Entfernen schlägt fehl']] },
      team: { label: 'Team', icon: 'channel', render: teamTab, states: [['member', 'Mitglied nicht gefunden'], ['account', 'Konto nicht gefunden'], ['other', 'Anderer Fehler'], ['asmanager', 'Als Manager ohne Super-Admin']] },
    }, 'verbindung');
  } });
})();
