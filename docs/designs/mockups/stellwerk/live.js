/* Ort „Live“: Bühne, Testpult, Ereignisstrom, Zähler. */
(() => {
  const h = SW.h;
  const famOf = (ev) => SW.EV[ev].family || ev;
  const RANGE = { raid: [1, 500, 1], wave: [2, 200, 1], sub: [1, 60, 1], resub: [1, 60, 1], gift: [1, 100, 1], bits: [1, 5000, 1], cheer: [1, 5000, 1], points: [100, 10000, 100], hype: [1, 10, 1], hyperun: [1, 10, 1], hypeend: [1, 10, 1], shoutout: [1, 500, 1], shoutoutin: [1, 500, 1] };
  const STATE = { played: ['Gespielt', 'check'], queued: ['Wartet', 'clock'], topfi: ['An Topfi', 'topfi'], skipped: ['Kein Alert', 'none'], blocked: ['Gesperrt', 'lock'], failed: ['Fehlgeschlagen', 'warning'] };
  const HISTORY = { received: 'Empfangen', queued: 'Eingereiht', playing: 'Läuft im Overlay', played: 'Fertig gespielt', failed: 'Abspielen fehlgeschlagen', topfi: 'An Topfi abgegeben', blocked: 'Durch Sperrbegriff gesperrt', skipped: 'Ohne Alert beendet' };
  const ACTION = { done: ['Ausgeführt', 'check'], failed: ['Fehlgeschlagen', 'warning'], pending: ['Steht aus', 'clock'], skipped: ['Übersprungen', 'none'] };
  const view = { kinds: new Set(), noTests: false, kind: {} };
  const STATUS = { queued: 'In Warteschlange', playing: 'Wird abgespielt', pending_eval: 'Wird geprüft', done: 'Abgeschlossen', expired: 'Abgelaufen', failed: 'Fehlgeschlagen', ignored: 'Ignoriert', cooldown: 'Cooldown aktiv', delegating: 'Wird übergeben', delegated: 'Übergeben' };
  const REASON = { replay: 'Wiederholung', no_rule: 'Keine passende Regel', no_fallback: 'Kein Rückfall-Alert verfügbar', blocked: 'Durch Sperrliste blockiert', cooldown: 'Cooldown aktiv', pending_eval: 'Prüfung ausstehend', remote_eval_expired: 'Prüfung abgelaufen', policy: 'Durch Richtlinie blockiert', unavailable: 'Nicht verfügbar', unconfigured: 'Nicht konfiguriert', malformed_event: 'Ereignisdaten ungültig', gift_recipient: 'Geschenk-Empfänger', platform_gift: 'Twitch-Geschenk', anonymous_gift: 'Anonymes Geschenk', alert_test: 'Alert-Test', merged_user: 'Mitgliedschaftsereignisse zusammengeführt', replay: 'Wiedergabe', not_authorized: 'Twitch muss neu autorisiert werden.', replay_scene_unavailable: 'Keine gespeicherte Szene vorhanden', replay_blocked: 'Durch Sperrliste oder Sperrbegriffe blockiert', replay_rate_limited: 'Zu viele Wiedergaben. Bitte warte eine Minute.', replay_queue_full: 'Die Wiedergabe-Warteschlange ist voll.', replay_event_not_found: 'Ereignis nicht mehr verfügbar' };
  const reasonText = (code) => (code ? REASON[code] || `Weitere Information (${code})` : '');
  const statusOf = (e) => {
    if (e.status) return e.status;
    const s = e.state || 'skipped';
    if (s === 'received') return 'pending_eval';
    if (s === 'played') return 'done';
    if (s === 'topfi') return 'delegated';
    if (s === 'blocked') return 'ignored';
    if (s === 'skipped') return (e.trace || []).some((t) => /cooldown/i.test(t.why || '')) ? 'cooldown' : 'ignored';
    return s;
  };
  const statusTone = (k) => (['done', 'delegated'].includes(k) ? 'ok' : ['failed', 'expired'].includes(k) ? 'bad' : 'warn');
  const NONE = 'nicht aufgezeichnet';
  /* Beispiele für „Abgelaufen“ und „Wird übergeben“, die die Kerndaten nicht kennen */
  function demoStatuses() {
    const list = SW.state.events;
    if (!list.length || list.some((e) => e.status === 'expired')) return;
    for (const [status, state, ev, min, user] of [['expired', 'skipped', 'follow', 52, 'Mondfuchs'], ['delegating', 'topfi', 'resub', 3, 'Teekanne']]) {
      const at = new Date(Date.now() - min * 60000);
      const e = { id: `demo-${status}`, ev, user, amount: ev === 'resub' ? 5 : null, text: '', at, test: false, trace: [], rule: null, out: { kind: 'none' }, status, state, history: [{ at, state: 'received' }], actions: [], payload: {} };
      const i = list.findIndex((x) => new Date(x.at) < at);
      list.splice(i < 0 ? list.length : i, 0, e);
    }
  }
  const logf = { top: 0, type: '', status: '', source: 'all', period: 'today', from: 0, to: 0, user: '', limit: 50 };

  const ruleOf = (r) => (r && typeof r === 'object' ? r : SW.state.rules.find((x) => x.id === r));
  const outOf = (e) => e.out || { kind: 'none' };
  const AGAIN = { kind: 'test', button: 'Trotzdem abspielen' };
  // eine gehaltene Eingabetaste darf keine Nachfrage öffnen, bestätigen und wieder öffnen
  document.addEventListener('keydown', (x) => { if (x.repeat && x.key === 'Enter' && x.target.closest?.('button') && !x.target.closest('.pl-step')) x.preventDefault(); }, true);
  // beide Knöpfe und die Bühne: Grenzen und Gründe kommen aus dem Kern (SW.replayError)
  const replayWhy = (e) => reasonText(SW.replayError(e.id));
  const hasScene = (e) => !!(e.scene || alertOf(e)); // Szene zum Zeitpunkt des Ereignisses, sonst der heutige Alert
  function again(e, then) {
    if (replayWhy(e)) return SW.toast(replayWhy(e), { icon: 'warning' });
    SW.whenLive(AGAIN, () => {
      const next = SW.overlayState() === 'unavailable' ? null : SW.replay(e.id);
      if (!next) return SW.toast(replayWhy(e) || 'Wiedergabe fehlgeschlagen.', { icon: 'warning', tone: 'error' });
      then?.(next);
      SW.toast('Wiedergabe wurde eingereiht. Nur das Overlay spielt erneut.', { icon: 'replay' });
    });
  }
  const stateOf = (e) => e.state || (outOf(e).kind === 'alert' ? 'played' : outOf(e).kind === 'topfi' ? 'topfi' : 'skipped');
  const alertOf = (e) => (outOf(e).kind === 'alert' && stateOf(e) !== 'blocked' ? SW.state.alerts.find((a) => a.id === outOf(e).alert) : null);
  // Beispiele, damit „Zwischenspeicher“ und „Wird beendet“ einmal zu sehen sind
  const played = SW.state.events.filter((e) => stateOf(e) === 'played' && alertOf(e) && !e.test);
  const cached = played.find((e) => alertOf(e).voice?.ai) || played[0];
  if (cached) Object.assign(cached, { aiOrigin: 'cache', cacheHit: true, tts: { text: `Danke, ${cached.user}!`, voice: 'de-DE-Neural2-B' } });
  // Beispielwerte, wie der Server sie mitschreibt: Cooldown, offene Prüfung, Abo-Wechsel
  const sub = SW.state.events.find((e) => e.ev === 'sub' && !e.test);
  if (sub) sub.upgrade = 'Prime → Stufe 1 · 3 Monate im Voraus · Vorzustand bekannt · Chat-Meldung zugeordnet';
  SW.state.events.filter((e) => e.rule && !e.test).forEach((e, i) => {
    const t = e.trace.find((x) => x.rule === e.rule);
    if (t) t.cooldown = { state: 'clear' };
    const missed = e.trace.find((x) => !x.ok);
    if (missed) missed.cooldown = { state: 'skipped' };
    if (i === 1 && missed?.conds?.length) missed.conds[0].result = 'pending';
    if (i === 2 && missed?.conds?.length) missed.conds[0].result = 'not_checked';
  });
  const ending = played.find((e) => e !== cached);
  if (ending) Object.assign(ending, { state: 'playing', phase: 'stopping' });
  const amountText = (e) => (SW.EV[e.ev].unit && e.amount != null && e.amount !== '' ? (SW.EV[e.ev].unit === 'Stufe' ? `Stufe ${SW.num(e.amount)}` : `${SW.num(e.amount)} ${SW.EV[e.ev].unit}`) : '');
  const badge = (ev) => h('span', { class: 'badge-ev', dataset: { ev } }, SW.icon(ev, 18));
  const resultText = (e) => {
    const s = stateOf(e);
    if (s === 'blocked') return 'gesperrt';
    if (s === 'topfi') return 'an Topfi';
    if (s === 'failed') return 'fehlgeschlagen';
    if (s === 'queued') return 'wartet';
    return alertOf(e)?.name || 'kein Alert';
  };
  const when = (d) => {
    const x = new Date(d);
    return x.toDateString() === new Date().toDateString() ? SW.time(x) : `${x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} ${SW.time(x)}`;
  };
  const seg = (label, options, current, pick) => {
    const box = h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([k, text, icon]) =>
      h('button', { type: 'button', 'aria-pressed': String(k === current), dataset: { k }, onclick: () => { box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === k))); pick(k); } }, icon && SW.icon(icon, 16), text)));
    return box;
  };

  /* Leerzustand, auch für „Material“ und „Kanal“; Laden und Fehler zeichnet der Rahmen. */
  SW.emptyState = (text, { icon = 'none', action, run } = {}) => h('div', { class: 'lv-demo' }, SW.icon(icon, 32), h('strong', {}, text),
    action && h('button', { class: 'btn', type: 'button', onclick: run }, SW.icon('plus', 16), action));

  function story(e) {
    const who = `${SW.EV[e.ev].label} von ${e.user || 'Unbekannt'}${amountText(e) ? ` mit ${amountText(e)}` : ''}.`;
    const missed = (e.trace || []).filter((t) => !t.ok).map((t) => ruleOf(t.rule)).filter(Boolean);
    const hit = ruleOf(e.rule);
    const s = stateOf(e);
    if (s === 'blocked') return `${who} Die Person ist gesperrt, es passiert nichts.`;
    const neutral = e.blocked && alertOf(e) ? ' Die Person ist gesperrt: Der Alert kommt ohne Name, Bild und Nachricht.' : '';
    const no = missed.length ? `‚${missed[missed.length - 1].name}‘ passte nicht, ` : '';
    let yes = 'keine Regel passt.';
    if (hit) yes = s === 'topfi' ? `‚${hit.name}‘ gibt an Topfi ab.` : s === 'queued' ? `‚${hit.name}‘ wartet in der Warteschlange.` : s === 'failed' ? `‚${hit.name}‘ passt, das Abspielen ist fehlgeschlagen.` : alertOf(e) ? `‚${hit.name}‘ spielt.` : `‚${hit.name}‘ zeigt keinen Alert.`;
    return `${who} ${no}${yes}${neutral}`;
  }

  /* Weg des Ereignisses als Linie: jede geprüfte Regel mit ihren Bedingungen */
  function pathLine(e, close) {
    const icon = STATE[stateOf(e)]?.[1] || 'none';
    const steps = (e.trace || []).map((t, n) => {
      const r = ruleOf(t.rule);
      // nur was beim Ereignis aufgezeichnet wurde, nie aus der heutigen Regel
      const conds = (t.conds || []).map((c) => h('li', {}, SW.icon(c.result ? 'help' : c.ok ? 'check' : 'close', 12), h('span', {}, c.text, h('span', { class: 'muted' }, ` · ${c.result === 'pending' ? 'Prüfung ausstehend' : c.result === 'not_checked' ? 'Nicht geprüft' : c.ok ? 'Erfüllt' : 'Nicht erfüllt'}`))));
      const name = (t.rule === e.rule && e.ruleName) || r?.name;
      const cooling = /cooldown/i.test(t.why || '') || t.cooldown?.state === 'active';
      const cool = t.cooldown ? { clear: 'Nicht aktiv', active: 'Aktiv', skipped: 'Übersprungen' }[t.cooldown.state] : cooling ? 'Aktiv' : t.ok ? NONE : 'Übersprungen';
      const chosen = `Alternative ${e.variant ?? NONE}, Anteil ${e.weight != null ? `${e.weight} %` : NONE}`;
      return h('li', { class: t.ok ? 'lv-ok' : 'lv-no' },
        h('span', { class: 'lv-switch' }, SW.icon(t.ok ? 'check' : 'close', 14)),
        h('div', {},
          h('span', {}, h('span', { class: 'muted' }, `${n + 1}. `),
          r ? h('button', { class: 'lv-link', type: 'button', onclick: () => { close?.(); SW.go('rules', { ev: e.ev, rule: r.id }); } }, name || 'Unbenannt') : h('strong', {}, name ? `${name} (gelöscht)` : 'Gelöschte Regel')),
          h('span', { class: 'muted' }, cooling ? ' Cooldown aktiv' : t.ok ? ' Passt' : ' Trifft nicht zu', !conds.length && t.why && t.why !== 'Endstation' ? `: ${t.why}` : ''),
          h('span', { class: 'muted lv-cool' }, `Cooldown: ${cool}${cooling && t.until ? ` bis ${SW.time(t.until)}` : ''}${t.ok ? ` · ${chosen}` : ''}`),
          conds.length ? h('ul', { class: `lv-conds${conds.length > 4 ? ' lv-many' : ''}`, 'aria-label': 'Bedingungen' }, conds) : t.conds ? null : h('span', { class: 'muted lv-cool' }, `Bedingungen: ${NONE}`)));
    });
    if (steps.length > 5) { // die ersten drei und die letzte bleiben offen
      const rest = steps.slice(3, -1);
      const fold = h('li', { class: 'lv-fold' }, h('span', { class: 'lv-switch' }, SW.icon('more', 14)),
        h('div', {}, h('button', { class: 'lv-link', type: 'button', onclick: () => fold.replaceWith(...rest) }, `${rest.length} weitere passten nicht`)));
      steps.splice(3, rest.length, fold);
    }
    return h('ol', { class: 'lv-path', dataset: { ev: e.ev } }, steps, h('li', { class: 'lv-end' }, h('span', { class: 'lv-switch' }, SW.icon(icon === 'check' ? 'play' : icon, 14)),
      h('div', {}, h('strong', {}, resultText(e)), h('span', { class: 'muted' }, 'Ziel'))));
  }

  /* Änderung an beteiligter Regel oder beteiligtem Alert, höchstens eine Stunde vor dem Ereignis */
  function changedBefore(e) {
    const names = new Set([ruleOf(e.rule)?.name, alertOf(e)?.name].filter(Boolean));
    const at = +new Date(e.at);
    const involved = (i) => ['rule', 'alert'].includes(i.kind) && names.has(i.name);
    const hit = (SW.state.changes || []).find((c) => +new Date(c.at) <= at && at - new Date(c.at) < 36e5 && c.items?.some(involved));
    if (!hit) return null;
    return h('p', { class: 'lv-before' }, SW.icon('warning', 16), h('button', { class: 'lv-link', type: 'button', onclick: () => SW.go('changes', { id: hit.id }) }, `Kurz davor geändert: ${hit.items.find(involved).name}`), h('span', { class: 'muted' }, `${hit.who}, ${when(hit.at)}`));
  }

  const ruleFrom = (e) => SW.go('rules', { ev: e.ev, new: 1, amount: e.amount ?? '', user: e.user });

  /* ---------- Zähler-Kachel, auch für „Material“ ---------- */
  SW.counterTile = (c, extra) => {
    const value = h('strong', { class: 'lv-count mono' });
    const goal = h('small', { class: 'lv-goal' });
    const fill = h('i');
    const rail = h('span', { class: 'lv-rail', 'aria-hidden': 'true' }, fill);
    const paint = () => {
      value.textContent = SW.num(c.value);
      goal.textContent = c.goal ? `von ${SW.num(c.goal)}` : '';
      rail.style.visibility = c.goal ? '' : 'hidden';
      fill.style.width = `${c.goal ? Math.min(100, (c.value / c.goal) * 100) : 0}%`;
    };
    paint();
    const el = h('div', { class: 'lv-counter', dataset: { id: c.id } },
      h('button', { class: 'lv-readout', type: 'button', title: `${c.name} öffnen`, onclick: () => { document.querySelector('dialog[open]')?.close(); SW.go('material', { tab: 'zaehler', id: c.id }); } },
        h('span', { class: 'lv-counter-name' }, c.name), value, goal, rail), extra);
    el.paint = paint;
    return el;
  };

  SW.place('live', {
    title: 'Live',
    render(root, params = {}) {
      return params.view === 'log' ? logView(root, params) : desk(root);
    },
  });

  const head = (title, current, note) => h('header', { class: 'place-head lv-head' },
    h('h1', {}, title),
    seg('Ansicht', [['desk', 'Pult'], ['log', 'Ereignisse']], current, (k) => SW.go('live', k === 'log' ? { view: 'log' } : {})),
    h('p', { class: 'muted' }, note));

  function desk(root) {
      let timer = 0;
      let holdTimer = 0;
      let closePop = null;
      const shut = () => { closePop?.(); closePop = null; };
      const empty = () => SW.demo === 'empty';
      const events = () => (empty() ? [] : SW.state.events);

      /* ---------- Bühne ---------- */
      const screen = h('div', { class: 'lv-screen' });
      const status = h('span', { class: 'lv-onair' });
      const line = h('p', { class: 'sr-only', 'aria-live': 'polite' });
      const lastPlayed = () => events().find((e) => hasScene(e) && stateOf(e) === 'played');
      const replay = h('button', { class: 'btn', type: 'button', onclick: () => { const e = lastPlayed(); if (e) again(e); } }, 'Nochmal abspielen');

      const stageFor = (e, live) => SW.stageEvent(e, { play: live });
      function calm() {
        screen.classList.remove('lv-live');
        const e = lastPlayed();
        const why = e ? replayWhy(e) : '';
        status.replaceChildren(why || 'Ruhe');
        replay.disabled = !e || !!why;
        replay.title = why;
        if (!e) return screen.replaceChildren(SW.emptyState('Noch nichts gespielt. Feuere unten einen Test.', { icon: 'live' }));
        screen.replaceChildren(h('div', { class: 'lv-dim' }, stageFor(e, false)),
          h('div', { class: 'lv-last' }, badge(e.ev), h('span', {}, h('strong', {}, `Zuletzt: ${resultText(e)}`), h('span', {}, `${SW.EV[e.ev].label} von ${e.user}, ${when(e.at)}`))));
      }
      function tell(e) {
        if (!e) return line.replaceChildren('Noch kein Ereignis.');
        line.replaceChildren(story(e));
      }
      function play(e) {
        clearTimeout(timer);
        tell(e);
        if (!hasScene(e) || stateOf(e) === 'queued') return calm();
        screen.classList.add('lv-live');
        replay.disabled = !!replayWhy(e);
        replay.title = replayWhy(e);
        status.replaceChildren(SW.icon(e.ev, 14), `Spielt: ${(e.scene || alertOf(e)).name}`);
        screen.replaceChildren(stageFor(e, true));
        timer = setTimeout(calm, Math.max(2000, (e.scene || alertOf(e)).duration || 5000));
      }

      /* ---------- Testpult: eine Taste je Familie, die Art wird auf der Taste gewählt ---------- */
      const kindsOf = (f) => (f.key === 'sub' ? [...f.kinds, 'resub'] : f.kinds);
      const kindOf = (f) => (kindsOf(f).includes(view.kind[f.key]) ? view.kind[f.key] : f.kinds[0]);
      const sample = (ev) => {
        const s = SW.EV[ev].sample || {};
        return { user: s.user || 'Mara', amount: s.amount ?? (RANGE[ev] ? RANGE[ev][0] : undefined), text: s.text || '' };
      };
      // Tests führen Aktionen (Chat, Webhook, OBS, Zähler) nur auf ausdrücklichen Wunsch aus (run_fx)
      const withActions = h('input', { type: 'checkbox' });
      const fire = (ev, values = sample(ev)) => SW.fire(ev, values, { runActions: withActions.checked });

      function tune(ev, anchor, family) {
        shut();
        const s = sample(ev);
        const range = RANGE[ev];
        const user = h('input', { type: 'text', value: s.user, maxlength: 25 });
        const text = h('input', { type: 'text', value: s.text, maxlength: 120 });
        const num = range && h('input', { class: 'lv-num', type: 'number', min: 1, max: 1e5, value: s.amount, 'aria-label': `${SW.EV[ev].unit || 'Wert'} als Zahl`, oninput: () => { slide.value = num.value; } });
        const slide = range && h('input', { class: 'range', type: 'range', min: range[0], max: range[1], step: range[2], value: s.amount, 'aria-label': SW.EV[ev].unit || 'Wert', oninput: () => { num.value = slide.value; } });
        const form = h('form', { class: 'lv-pop', onsubmit: (x) => {
          x.preventDefault();
          shut();
          const values = { user: user.value.trim() || s.user, amount: num ? Number(num.value) : s.amount, text: text.value };
        SW.whenLive('test', () => fire(ev, values));
        } },
          h('div', { class: 'lv-pop-head' }, badge(ev), h('strong', {}, SW.EV[ev].label)),
          family ? h('fieldset', { class: 'lv-kinds' }, h('legend', {}, 'Art'), kindsOf(family.f).map((k) => h('label', {},
            h('input', { type: 'radio', name: 'lv-kind', checked: k === ev || null, onchange: () => { view.kind[family.f.key] = k; family.label.textContent = padName(family.f); tune(k, anchor, family); document.querySelector('.lv-pop input[name="lv-kind"]:checked')?.focus(); } }), SW.EV[k].label))) : null,
          num && h('div', { class: 'field' }, h('span', {}, SW.EV[ev].unit || 'Wert'), h('div', { class: 'lv-amount' }, slide, num)),
          h('label', { class: 'field' }, h('span', {}, 'Name'), user),
          s.text ? h('label', { class: 'field' }, h('span', {}, 'Nachricht'), text) : null,
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Test feuern'));
        closePop = SW.popover(anchor, form, { label: `Werte für ${SW.EV[ev].label}` });
      }

      // Bei Familien mit mehreren Arten nennt die Taste die gewählte Art
      const padName = (f) => (kindsOf(f).length > 1 ? SW.EV[kindOf(f)].label : f.label);
      const pads = SW.FAMILIES.map((f, i) => {
        const key = String((i + 1) % 10);
        let held = false;
        const label = h('span', { class: 'lv-pad-name' }, padName(f));
        const stop = () => clearTimeout(holdTimer);
        const main = h('button', {
          class: 'lv-pad-main', type: 'button', 'aria-keyshortcuts': key, title: `${f.label}: tippen feuert, halten öffnet Werte`,
          onpointerdown: (x) => { held = false; stop(); if (x.button === 0) holdTimer = setTimeout(() => { held = true; more.click(); }, 450); },
          onpointerup: stop, onpointerleave: stop, onpointercancel: stop,
          oncontextmenu: (x) => x.preventDefault(),
          onclick: () => { if (held) { held = false; return; } SW.whenLive('test', () => fire(kindOf(f))); },
        }, badge(f.kinds[0]), label);
        const several = kindsOf(f).length > 1;
        const more = h('button', { class: 'icon-btn lv-pad-more', type: 'button', 'aria-label': several ? `Art und Werte für ${f.label}` : `Werte für ${f.label}`, onclick: () => tune(kindOf(f), more, several ? { f, label } : null) }, SW.icon('sliders', 16));
        main.append(h('kbd', { 'aria-hidden': 'true' }, key));
        return h('div', { class: 'lv-pad', dataset: { ev: f.kinds[0] } }, main, more);
      });

      /* Allgemeiner Test: jede Art außer Streamstart und -ende */
      const testType = h('select', { 'aria-label': 'Ereignis', title: 'Ereignis' }, Object.entries(SW.EV).filter(([k]) => k !== 'online' && k !== 'offline').map(([k, v]) => h('option', { value: k }, v.label)));
      testType.value = 'raid';
      const testSend = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => {
        const send = () => {
        testSend.disabled = true;
        testSend.textContent = 'Wird gesendet …';
        setTimeout(() => {
          testSend.disabled = false;
          testSend.textContent = SW.testLabel();
          try { if (SW.demo === 'suspended') throw new Error('Der Kanal ist gesperrt. Es wird nichts gesendet.'); fire(testType.value); SW.toast('Test gesendet.', { icon: 'check' }); } catch (err) { SW.toast(`Test konnte nicht gesendet werden: ${err.message}`, { icon: 'warning' }); }
        }, 300);
        };
        if (SW.demo === 'suspended') return send(); // wird ohnehin abgelehnt, nicht erst nachfragen
        SW.whenLive('test', send);
      } }, SW.testLabel());
      const anyTest = h('div', { class: 'lv-anytest' }, testType, testSend, h('label', { class: 'lv-fx' }, withActions, 'Aktionen ausführen'));

      const obsHelp = h('button', { class: 'lv-link', type: 'button', onclick: () => {
        const { url, problem } = SW.overlayLink();
        const no = () => SW.toast('Die URL konnte nicht kopiert werden.', { icon: 'warning' });
        SW.popover(obsHelp, h('div', { class: 'lv-obs' },
          h('ol', {},
            h('li', {}, 'In OBS unter Quellen eine Browserquelle hinzufügen.'),
            h('li', {}, problem || ['Die URL aus dem Feld „', h('button', { class: 'lv-link', type: 'button', onclick: (x) => x.target.closest('.lv-obs').querySelector('.btn').focus() }, 'Overlay-Browserquelle'), '“ einfügen.']),
            h('li', {}, SW.state.scene?.w ? `Breite ${SW.state.scene.w} und Höhe ${SW.state.scene.h} eintragen.` : 'Die Größe steht in der Szene.')),
          h('input', { type: 'text', readonly: true, value: url, placeholder: problem || null, 'aria-label': 'Overlay-Browserquelle', onfocus: (x) => x.target.select() }),
          h('button', { class: 'btn btn-primary', type: 'button', disabled: problem ? true : null, onclick: () => (navigator.clipboard ? navigator.clipboard.writeText(url).then(() => SW.toast('Overlay-Browserquellen-URL kopiert.', { icon: 'copy' }), no) : no()) }, 'URL kopieren'),
          h('button', { class: 'lv-link', type: 'button', onclick: () => SW.go('channel', { tab: 'verbindung' }) }, 'Zur Verbindung')), { label: 'OBS-Hilfe' });
      } }, 'OBS-Hilfe');

      const onKey = (x) => {
        if (x.repeat || x.ctrlKey || x.metaKey || x.altKey || !/^[0-9]$/.test(x.key)) return;
        if (x.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]') || document.querySelector('dialog[open], [aria-modal="true"]')) return;
        const i = (Number(x.key) + 9) % 10;
        if (!pads[i]) return;
      pads[i].querySelector('.lv-pad-main').focus(); // nach „Abbrechen“ liegt der Fokus auf der Taste
      SW.whenLive('test', () => {
        fire(kindOf(SW.FAMILIES[i]));
        pads[i].classList.add('lv-hit');
        setTimeout(() => pads[i].classList.remove('lv-hit'), 160);
      });
      };

      /* ---------- Ereignisstrom ---------- */
      let held = 0;
      const list = h('ol', { class: 'lv-list' });
      const fresh = h('button', { class: 'lv-fresh', type: 'button', hidden: true, onclick: () => { release(); list.scrollTop = 0; } });
      const busy = () => list.matches(':hover') || list.contains(document.activeElement) || !!document.querySelector('.lv-detail');
      function release() {
        const first = held ? SW.state.events[0]?.id : null;
        held = 0;
        fresh.hidden = true;
        paintList(first);
      }
      const settle = () => setTimeout(() => { if (held && !busy()) release(); });
      list.addEventListener('pointerleave', settle);
      list.addEventListener('focusout', settle);

      function detail(e, anchor) {
        shut();
        const body = h('div', { class: 'lv-pop lv-detail', dataset: { ev: e.ev } },
          h('div', { class: 'lv-pop-head' }, badge(e.ev), h('div', {}, h('strong', {}, `${e.user}${amountText(e) ? `, ${amountText(e)}` : ''}`), h('span', { class: 'muted' }, `${SW.EV[e.ev].label}, ${when(e.at)}${e.test ? ', Test' : ''}`))),
          h('div', { class: 'lv-actions' },
            hasScene(e) || stateOf(e) === 'blocked' ? h('button', { class: 'btn btn-primary', type: 'button', disabled: replayWhy(e) ? true : null, title: replayWhy(e) || null, onclick: () => { shut(); again(e); } }, 'Erneut abspielen') : null,
            h('button', { class: 'btn', type: 'button', onclick: () => { shut(); SW.go('live', { view: 'log', event: e.id }); } }, 'In Ereignisse'),
            h('button', { class: 'btn', type: 'button', onclick: () => { shut(); ruleFrom(e); } }, 'Regel daraus anlegen')),
          hasScene(e) && replayWhy(e) ? h('p', { class: 'muted lv-note' }, replayWhy(e)) : null,
          e.text ? h('p', { class: 'lv-msg' }, `„${e.text}“`) : null,
          changedBefore(e),
          pathLine(e, shut));
        closePop = SW.popover(anchor, body, { label: 'Weg des Ereignisses' });
      }

      const rowCache = new Map(); // Zeilen behalten, damit ein offenes Popover seinen Anker nicht verliert
      function row(e, fresh) {
        const old = rowCache.get(e.id);
        if (old) { old.classList.remove('lv-new'); return old; }
        const btn = h('button', { class: 'lv-row', type: 'button', 'aria-haspopup': 'dialog', onclick: () => detail(e, btn) },
          badge(e.ev),
          h('span', { class: 'lv-row-who' }, h('strong', {}, e.user || 'Unbekannt'), h('span', { class: 'muted' }, [SW.EV[e.ev].label, amountText(e)].filter(Boolean).join(', '))),
          h('span', { class: 'lv-row-end' }, h('span', { class: 'mono muted' }, when(e.at)),
            h('span', { class: alertOf(e) || stateOf(e) === 'topfi' ? 'lv-res' : 'lv-res lv-res-none' }, e.test ? h('span', { class: 'lv-test' }, 'Test') : null, resultText(e))));
        const li = h('li', { class: fresh ? 'lv-new' : null }, btn);
        rowCache.set(e.id, li);
        return li;
      }

      function paintList(freshId) {
        if (empty()) return list.replaceChildren(h('li', {}, SW.emptyState('Noch keine Ereignisse.', { icon: 'list' })));
        const rows = events().filter((e) => (!view.kinds.size || view.kinds.has(famOf(e.ev))) && !(view.noTests && e.test)).slice(0, 30);
        list.replaceChildren(...(rows.length ? rows.map((e) => row(e, e.id === freshId)) : [h('li', { class: 'lv-empty muted' }, 'Nichts zu sehen. Filter lösen oder einen Test feuern.')]));
      }

      /* „Art“ wie in den Änderungen: beschrifteter Knopf, Mehrfachwahl mit Anzahl, entfernbare Chips */
      const famName = (key) => SW.FAMILIES.find((f) => f.key === key)?.label || (key === 'stream' ? 'Stream' : SW.EV[key]?.label || key);
      const famIcon = (key) => SW.FAMILIES.find((f) => f.key === key)?.kinds[0] || (key === 'stream' ? 'online' : key);
      const picked = h('div', { class: 'lv-picked' });
      const badgeN = h('span', { class: 'lv-n' });
      const kindBtn = h('button', { class: 'lv-link lv-art', type: 'button', 'aria-haspopup': 'dialog', onclick: () => {
        const have = empty() ? [] : events();
        const keys = [...new Set([...SW.FAMILIES.map((f) => f.key), ...have.map((e) => famOf(e.ev))])];
        SW.popover(kindBtn, h('fieldset', { class: 'lv-options' }, h('legend', {}, 'Ereignisart'), keys.map((key) => h('label', {},
          h('input', { type: 'checkbox', checked: view.kinds.has(key) || null, onchange: () => toggleKind(key) }),
          SW.icon(famIcon(key), 16), h('span', {}, famName(key)), h('span', { class: 'mono muted' }, SW.num(have.filter((e) => famOf(e.ev) === key).length))))), { label: 'Nach Ereignisart filtern' });
      } }, 'Ereignisart filtern', badgeN);
      const paintKinds = () => {
        badgeN.textContent = view.kinds.size || '';
        picked.replaceChildren(...[...view.kinds].map((key) => h('button', { class: 'chip lv-chip', type: 'button', 'aria-label': `Filter ${famName(key)} entfernen`, onclick: () => toggleKind(key) }, SW.icon(famIcon(key), 14), famName(key), SW.icon('close', 12))));
      };
      function toggleKind(key) { view.kinds.has(key) ? view.kinds.delete(key) : view.kinds.add(key); paintKinds(); paintList(); }
      paintKinds();
      const tests = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(view.noTests), 'aria-label': 'Tests ausblenden',
        onclick: () => { view.noTests = !view.noTests; tests.setAttribute('aria-checked', String(view.noTests)); paintList(); } });

      /* ---------- Zähler ---------- */
      const counters = empty() ? [] : SW.state.counters;
      // Angeheftete zuerst, höchstens zwei Reihen groß; der Rest steht hinter „Alle Zähler“
      const big = 4;
      const pinned = () => [...counters.filter((c) => c.pinned), ...counters.filter((c) => !c.pinned)].slice(0, big);
      let tiles = [];
      const countGrid = h('div', { class: 'lv-counters' });
      const paintCounters = () => {
        tiles = pinned().map((c) => SW.counterTile(c));
        countGrid.replaceChildren(...(tiles.length ? tiles : [SW.emptyState('Noch kein Zähler.', { icon: 'counter', action: 'Zähler anlegen', run: () => SW.go('material', { tab: 'zaehler' }) })]));
      };
      function allCounters(anchor) {
        shut();
        const rows = h('ul', { class: 'lv-allrows' });
        const paint = (q = '') => rows.replaceChildren(...counters.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).map((c) => {
          const value = h('output', { class: 'mono' }, SW.num(c.value));
          const step = (d) => { c.value = Math.max(0, c.value + d); value.textContent = SW.num(c.value); SW.changed('counters'); paintCounters(); };
          const pin = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${c.name} oben anheften`, 'aria-pressed': String(!!c.pinned), onclick: () => { c.pinned = !c.pinned; pin.setAttribute('aria-pressed', String(c.pinned)); SW.changed('counters'); paintCounters(); } }, SW.icon('star', 16));
          return h('li', {}, pin, h('span', { title: c.name }, c.name),
            h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${c.name} verringern`, onclick: () => step(-1) }, SW.icon('minus', 16)), value,
            h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${c.name} erhöhen`, onclick: () => step(1) }, SW.icon('plus', 16)));
        }));
        paint();
        closePop = SW.popover(anchor, h('div', { class: 'lv-pop lv-allpop' },
          h('input', { type: 'search', placeholder: 'Zähler suchen', 'aria-label': 'Zähler suchen', oninput: (x) => paint(x.target.value) }),
          h('p', { class: 'muted' }, 'Der Stern heftet einen Zähler nach oben.'), rows), { label: 'Alle Zähler' });
      }
      paintCounters();
      const moreCounters = counters.length > big ? h('button', { class: 'lv-link', type: 'button', onclick: () => allCounters(moreCounters) }, `Alle ${counters.length} Zähler`) : null;
      const countBox = h('div', {}, h('div', { class: 'lv-count-head' }, h('h2', {}, 'Zähler'), moreCounters), countGrid);

      const keysHint = h('span', {});
      const paintHint = () => { const t = SW.liveState() === 'off' ? 'Tasten 1 bis 9 feuern.' : 'Tasten 1 bis 9 fragen erst nach.'; keysHint.textContent = SW.isForeign?.() ? `${SW.testLabel()}: ${t}` : t; };
      paintHint();
      root.append(h('div', { class: 'lv-root' },
        head('Live', 'desk', h('span', { class: 'lv-headnote' }, keysHint, obsHelp)),
        h('div', { class: 'lv-grid' },
          h('div', { class: 'lv-main' },
            h('section', { class: 'lv-monitor', 'aria-label': 'Bühne' }, screen, h('div', { class: 'lv-caption' }, status, replay)),
            line,
            h('section', { class: 'lv-desk', 'aria-label': 'Testpult' }, h('h2', {}, 'Testpult'), h('div', { class: 'lv-pads' }, pads, anyTest))),
          h('aside', { class: 'lv-side' }, h('div', { class: 'lv-side-in' },
            h('section', { 'aria-label': 'Zähler' }, countBox),
            h('section', { class: 'lv-stream', 'aria-label': 'Ereignisstrom' },
              h('div', { class: 'lv-stream-head' }, h('h2', {}, 'Ereignisstrom'), kindBtn, h('label', { class: 'lv-tests' }, h('span', {}, 'Tests ausblenden'), tests)),
              h('div', { class: 'lv-filters' }, picked),
              h('div', { class: 'lv-listwrap' }, fresh, list)))))));

      calm();
      tell(events()[0]);
      paintList();

      document.addEventListener('keydown', onKey);
      let lastSeen = SW.state.events[0]?.id;
      const offs = [
        SW.on('change', (area) => { if (area === 'stream') paintHint(); }),
      SW.on('event', () => { const e = SW.state.events[0]; if (!e || e.id === lastSeen || empty()) return; lastSeen = e.id; play(e); if (!busy()) { held = 0; fresh.hidden = true; paintList(e.id); list.scrollTop = 0; return; }
          held++;
          fresh.hidden = false;
          fresh.textContent = held === 1 ? '1 neues Ereignis' : `${held} neue Ereignisse`;
        }),
        SW.on('change', () => tiles.forEach((t) => { if (!t.contains(document.activeElement)) t.paint(); })),
      ];
      return () => {
        clearTimeout(timer);
        clearTimeout(holdTimer);
        shut();
        document.removeEventListener('keydown', onKey);
        offs.forEach((off) => off?.());
      };
  }

  /* ---------- Verlauf ---------- */
  function logView(root, params) {
    demoStatuses();
    const HOUR = 36e5;
    const base = () => (logf.period === 'today' ? new Date().setHours(0, 0, 0, 0) : Date.now() - (logf.period === '24h' ? 24 : 168) * HOUR);
    const window_ = () => (logf.period === 'custom' ? [logf.from, logf.to] : [base(), Date.now() + 60000]);
    const all = () => (SW.demo === 'empty' ? [] : SW.state.events);
    // Nutzer auch über Login und ID finden; gesperrte Ereignisse geben beides nicht preis
    const loginOf = (e) => (e.blocked ? '' : e.payload?.event?.user_login || String(e.user || '').toLowerCase().replace(/[^a-z0-9_]/g, ''));
    const idOf = (e) => (loginOf(e) ? e.payload?.event?.user_id || String([...loginOf(e)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 90000, 7) + 10000) : '');
    const matches = (e, time = true) => {
      const [from, to] = window_();
      const t = new Date(e.at).getTime();
      return (!logf.type || e.ev === logf.type) && (!logf.status || statusOf(e) === logf.status)
        && (logf.source === 'all' || (logf.source === 'test') === !!e.test) && (!time || (t >= from && t <= to))
        && [e.user, loginOf(e), idOf(e)].some((v) => String(v || '').toLowerCase().includes(logf.user.trim().toLowerCase().replace(/^@/, '')));
    };
    let selected = all().find((e) => e.id === params.event) || null;
    let explicit = !!selected; // schmal: Detail erst nach Wahl als Blatt
    let cleared = false;

    const list = h('ol', { class: 'lv-list lv-loglist' });
    const detailBox = h('section', { class: 'lv-logdetail', 'aria-label': 'Ereignisdetails', tabindex: '-1' });
    const band = h('div', { class: 'lv-band', role: 'group', 'aria-label': 'Zeitleiste: ziehen wählt einen Zeitraum' });
    const bandEnds = h('div', { class: 'lv-band-ends mono muted' });
    const count = h('span', { class: 'muted lv-count-n', 'aria-live': 'polite' });
    const older = h('button', { class: 'lv-link lv-older', type: 'button', style: { visibility: 'hidden' }, onclick: () => { logf.limit += 50; paint(); } }, 'Ältere laden');

    const change = () => { logf.limit = 50; if (selected) unselect(); paint(); list.scrollTop = 0; };
    const pickBox = (label, key, options) => {
      const el = h('select', { 'aria-label': label, title: label, onchange: () => {
        if (key === 'period' && el.value === 'custom') [logf.from, logf.to] = window_();
        logf[key] = el.value;
        change();
      } }, options.map(([v, text]) => h('option', { value: v }, text)));
      return el;
    };
    const type = pickBox('Ereignistyp', 'type', [['', 'Alle Ereignistypen'], ...Object.entries(SW.EV).map(([k, v]) => [k, v.label])]);
    const status = pickBox('Status', 'status', [['', 'Alle Status'], ...Object.entries(STATUS)]);
    const source = pickBox('Quelle', 'source', [['all', 'Echt und Test'], ['real', 'Echt'], ['test', 'Test']]);
    const period = pickBox('Zeitraum', 'period', [['today', 'Heute'], ['24h', '24 Stunden'], ['7d', '7 Tage'], ['custom', 'Eigener Zeitraum']]);
    const stamp = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const bound = (key, label) => h('input', { type: 'datetime-local', 'aria-label': label, onchange: (x) => {
      const v = new Date(x.target.value).getTime();
      if (!v) return;
      const next = key === 'to' ? v + 59999 : v;
      if (key === 'to' ? next < logf.from : next > logf.to) return SW.toast('„Von“ muss vor „Bis“ liegen.', { icon: 'warning' });
      logf[key] = next;
      change();
    } });
    const from = bound('from', 'Von');
    const to = bound('to', 'Bis');
    const custom = h('div', { class: 'lv-custom' }, from, h('span', { class: 'muted' }, 'bis'), to);
    const user = h('input', { type: 'search', maxlength: 80, placeholder: 'Name, Login, ID', 'aria-label': 'Nutzer: Name, Login oder ID', value: logf.user, oninput: () => { logf.user = user.value; change(); } });
    const resetBtn = h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { Object.assign(logf, { type: '', status: '', source: 'all', period: 'today', user: '' }); user.value = ''; change(); } }, SW.icon('undo', 16), 'Zurücksetzen');

    /* Zeitleiste: 48 Fächer; ziehen oder Enter (mit Umschalt erweitern) wählt */
    const N = 48;
    let buckets = [];
    let anchor = null;
    let dragEnd = null;
    const bars = Array.from({ length: N }, (_, i) => h('button', { type: 'button',
      onpointerdown: (x) => { x.preventDefault(); anchor = i; dragEnd = i; mark(); },
      onclick: (x) => { if (x.detail) return; anchor = x.shiftKey && anchor != null ? anchor : i; choose(anchor, i); } }, h('i')));
    band.append(...bars);
    const mark = () => bars.forEach((b, i) => b.classList.toggle('lv-drag', i >= Math.min(anchor, dragEnd) && i <= Math.max(anchor, dragEnd)));
    function choose(a, b) {
      logf.from = buckets[Math.min(a, b)][0];
      logf.to = buckets[Math.max(a, b)][1];
      logf.period = 'custom';
      change();
    }
    const move = (x) => {
      if (dragEnd == null) return;
      const r = band.getBoundingClientRect();
      dragEnd = Math.max(0, Math.min(N - 1, Math.floor(((x.clientX - r.left) / r.width) * N)));
      mark();
    };
    const up = () => {
      if (dragEnd == null) return;
      const [a, b] = [anchor, dragEnd];
      dragEnd = null;
      bars.forEach((el) => el.classList.remove('lv-drag'));
      choose(a, b);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);

    function paintBand() {
      const [wf, wt] = window_();
      const start = logf.period === 'custom' ? Date.now() - 168 * HOUR : wf;
      const step = (Date.now() + 60000 - start) / N;
      buckets = bars.map((_, i) => [start + i * step, start + (i + 1) * step]);
      const hits = new Array(N).fill(0);
      for (const e of all()) {
        const i = Math.floor((+new Date(e.at) - start) / step);
        if (i >= 0 && i < N && matches(e, false)) hits[i]++;
      }
      const max = Math.max(1, ...hits);
      bars.forEach((el, i) => {
        const [a, b] = buckets[i];
        el.firstChild.style.height = hits[i] ? `${18 + (hits[i] / max) * 82}%` : '2px';
        el.tabIndex = hits[i] ? 0 : -1;
        el.setAttribute('aria-label', `${when(a)}: ${hits[i]} Ereignisse`);
        el.title = `${when(a)}: ${hits[i]}`;
        el.classList.toggle('lv-in', logf.period === 'custom' && b > wf && a < wt);
      });
      bandEnds.replaceChildren(h('span', {}, when(start)), h('span', {}, 'jetzt'));
    }

    function paintFilters() {
      for (const [el, key] of [[type, 'type'], [status, 'status'], [source, 'source'], [period, 'period']]) el.value = logf[key];
      custom.hidden = logf.period !== 'custom';
      if (logf.period === 'custom') { from.value = stamp(logf.from); to.value = stamp(logf.to); }
      resetBtn.disabled = !logf.type && !logf.status && logf.source === 'all' && logf.period === 'today' && !logf.user;
    }

    const full = (d) => new Date(d).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'medium' });
    const yesNo = (v) => (v === undefined || v === null ? '–' : v ? 'Ja' : 'Nein');
    const facts = (pairs) => h('dl', { class: 'lv-facts' }, pairs.filter(Boolean).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
    const json = (label, data) => h('details', {}, h('summary', {}, label), h('pre', { class: 'mono' }, JSON.stringify(data ?? {}, null, 2)));
    const ACT_STATE = { pending: 'Ausstehend', running: 'Läuft', done: 'Erledigt', failed: 'Fehlgeschlagen', skipped: 'Übersprungen' };
    const original = (id) => {
      const src = SW.state.events.find((x) => x.id === id);
      return src ? h('button', { class: 'lv-link', type: 'button', onclick: () => select(src) }, `${src.user || 'Unbekannt'}, ${when(src.at)}`) : 'nicht mehr vorhanden';
    };

    // Auswahl aufheben; danach wählt die Liste nichts mehr von selbst
    function unselect() {
      selected = null;
      explicit = false;
      cleared = true;
      history.replaceState(null, '', '#live?view=log');
      list.querySelector('[aria-current]')?.removeAttribute('aria-current');
      paintDetail();
    }
    const shutDetail = () => { const row = list.querySelector('[aria-current]'); unselect(); row?.focus(); };
    const onEsc = (x) => { if (x.key === 'Escape' && selected && !document.querySelector('dialog[open], .sw-pop')) shutDetail(); };
    addEventListener('keydown', onEsc);

    function paintDetail() {
      const e = selected;
      detailBox.classList.toggle('lv-open', explicit && !!e);
      if (!e) return detailBox.replaceChildren(SW.emptyState('Wähle ein Ereignis aus der Liste.', { icon: 'list' }));
      const alert = alertOf(e);
      const voice = alert?.voice?.on && alert.voice.text ? alert.voice.text.replaceAll('{name}', e.user).replaceAll('{amount}', e.amount ?? '').replaceAll('{message}', e.text || '') : null;
      const section = (title, ...body) => h('section', {}, h('h3', {}, title), ...body);
      const msgId = e.msgId || `msg-${e.id}-entwurf-${e.id}`;
      const blocked = stateOf(e) === 'blocked';
      const why = replayWhy(e);
      const st = statusOf(e);
      const medium = alert && SW.state.media.find((m) => m.id === alert.media?.[0]);
      const played = e.history?.find((x) => x.state === 'playing');
      const reason = e.reason || (blocked ? 'blocked' : st === 'cooldown' ? 'cooldown' : e.rule ? null : 'no_rule');
      const copyId = () => {
        const no = () => SW.toast('Kopieren nicht möglich.', { icon: 'warning' });
        if (!navigator.clipboard) return no();
        navigator.clipboard.writeText(msgId).then(() => SW.toast('Nachrichten-ID kopiert.', { icon: 'copy' }), no);
      };
      detailBox.replaceChildren(...[
        h('div', { class: 'lv-pop-head', dataset: { ev: e.ev } }, badge(e.ev),
          h('div', {}, h('h2', { tabindex: '-1' }, `${e.user || 'Unbekannt'}${amountText(e) ? `, ${amountText(e)}` : ''}`), h('span', { class: 'muted' }, `${SW.EV[e.ev].label}, ${when(e.at)}, ${e.test ? 'Test' : 'Echt'}`)),
          h('button', { class: 'icon-btn lv-close', type: 'button', 'aria-label': 'Schließen', onclick: shutDetail }, SW.icon('close', 18))),
        h('p', { class: 'lv-why' }, story(e)),
        h('div', { class: 'lv-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', disabled: why ? true : null, title: why || null, onclick: () => again(e, (n) => select(SW.state.events.find((x) => x.id === n.id))) }, 'Erneut abspielen'),
          h('button', { class: 'btn', type: 'button', onclick: () => ruleFrom(e) }, 'Regel daraus anlegen'),
          e.rule ? h('button', { class: 'btn', type: 'button', onclick: () => SW.go('rules', { ev: e.ev, rule: e.rule }) }, 'Zur Regel') : null),
        h('p', { class: 'muted lv-note' }, why || 'Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.'),
        e.text && section('Nachricht', h('p', { class: 'lv-msg' }, `„${e.text}“`)),
        changedBefore(e),
        section('So wurde entschieden', facts([['Weil', e.forced ? 'Alert direkt getestet, keine Regel gelesen' : reasonText(reason) || 'Die Regel passte'], ['Alternative', e.rule ? e.variant ?? NONE : '–'], e.rule ? ['Regelstand', e.ruleVersion ? `Version ${e.ruleVersion}` : NONE] : null, ['Sperrliste', e.blocked === undefined ? NONE : e.blocked ? 'gesperrt' : 'nicht gesperrt']]),
          e.trace?.length ? pathLine(e) : h('p', { class: 'muted' }, 'Keine Regel geprüft.')),
        section('Abspielen', facts([
          ['Status', `${STATUS[st] || st}${st === 'playing' ? (e.phase === 'stopping' ? ' · Wird beendet' : ' · Gestartet') : st === 'queued' ? ' · Vorbereitung' : ''}`],
          ['Medium', e.medium ? `${e.medium.name}${medium ? ` (${medium.kind === 'video' ? 'Video' : 'Bild'})` : ''}` : e.medium === undefined && alert ? NONE : '–'],
          ['Abgespielt um', played ? full(played.at) : '–'],
          ['Abspiel-ID', alert ? `play-${e.id}` : '–'],
          ['KI-Ursprung', { template: 'Vorlage', claude: 'Claude', cache: 'Zwischenspeicher' }[e.aiOrigin] ?? 'Automatisch'],
          ['TTS-Text', e.tts?.text || e.ownText || (voice ? NONE : '–')],
          ['Stimme', e.tts ? SW.VOICES.find((v) => v[0] === e.tts.voice)?.[1] || e.tts.voice : voice ? NONE : '–'],
          ['Cache-Treffer', e.cacheHit === undefined ? NONE : yesNo(e.cacheHit)],
        ]), e.scene || alert ? json(e.scene ? 'Szenen-Daten anzeigen (gespeicherter Stand)' : 'Szenen-Daten anzeigen (heutiger Stand)', (({ name, media, sound, box }) => ({ alert: name, media, sound, box }))(e.scene || alert)) : null),
        section('Eingang', facts([
          ['Quelle / Version', `${e.test ? 'Test' : 'Echt'}, Version ${e.version ?? 1}`],
          ['Nachrichten-ID', h('span', {}, h('span', { class: 'mono' }, msgId.length > 12 ? `${msgId.slice(0, 4)}…${msgId.slice(-4)}` : msgId), ' ', h('button', { class: 'lv-link', type: 'button', onclick: copyId }, 'Kopieren'))],
          ['Empfangen', full(e.history?.[0]?.at || e.at)],
          ['Ereigniszeit', full(e.at)],
          ['Nutzer', [e.user || 'Unbekannt', loginOf(e) && `@${loginOf(e)}`, idOf(e) && `ID ${idOf(e)}`].filter(Boolean).join(' · ')],
          ['Quelle', e.test ? 'Test' : 'Echt'],
          ['Gesperrt', yesNo(e.blocked ?? blocked)],
          ['Wiederholung von', e.of ? original(e.of) : '–'],
          ['Ausgelöst von', e.by || (e.test || e.of ? 'Du' : 'Twitch')],
        ]), json('Rohdaten anzeigen', e.payload)),
        e.ev === 'sub' ? section('Abo-Wechsel', h('p', {}, e.upgrade || NONE)) : null,
        section('Verlauf', h('ol', { class: 'lv-history' }, (e.history || []).map((x) => h('li', {}, h('span', { class: 'mono muted' }, new Date(x.at).toLocaleTimeString('de-DE')), h('span', {}, HISTORY[x.state] || x.state, x.reason ? ` · ${reasonText(x.reason)}` : ''))))),
        section('Aktionen', e.actions?.length ? h('ul', { class: 'lv-history' }, e.actions.map((a, i) => h('li', {}, h('span', { class: `lv-act lv-act-${a.state}` }, SW.icon(ACTION[a.state]?.[1] || 'help', 14), ACT_STATE[a.state] || 'Unbekannt'),
          h('span', {}, [a.label || 'Weitere Aktion', e.ruleSnapshot ? (i < (e.ruleSnapshot.extras?.length || 0) ? 'immer' : 'durch den gewählten Ausgang') : '', reasonText(a.reason), a.fallback ? 'Lokaler Ersatz-Alert' : '', a.http ? `HTTP ${a.http}` : '', full(a.at || e.at)].filter(Boolean).join(' · '))))) : h('p', { class: 'muted' }, 'Keine Aktionen gespeichert.')),
      ].filter(Boolean));
      detailBox.scrollTop = 0;
    }

    function select(e) {
      selected = e;
      explicit = true;
      history.replaceState(null, '', `#live?view=log&event=${encodeURIComponent(e.id)}`);
      list.querySelectorAll('.lv-row').forEach((b) => (b.dataset.id === e.id ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
      paintDetail();
      if (matchMedia('(max-width: 1000px)').matches) detailBox.querySelector('h2')?.focus();
    }

    function paint() {
      paintFilters();
      paintBand();
      const rows = all().filter((e) => matches(e)).sort((a, b) => new Date(b.at) - new Date(a.at));
      count.textContent = rows.length === 1 ? '1 Ereignis' : `${SW.num(rows.length)} Ereignisse`;
      if (!selected && !cleared && rows.length) { selected = rows[0]; paintDetail(); }
      list.replaceChildren(...(SW.demo === 'empty' ? [h('li', {}, SW.emptyState('Noch keine Ereignisse.', { icon: 'list' }))] : rows.length ? rows.slice(0, logf.limit).map((e) => {
        const st = statusOf(e);
        const tone = statusTone(st);
        const rule = e.rule ? ruleOf(e.rule)?.name || 'Regel zugeordnet' : '–';
        return h('li', {}, h('button', { class: 'lv-row', type: 'button', dataset: { id: e.id }, 'aria-current': selected === e ? 'true' : null, 'aria-label': `Details zu ${SW.EV[e.ev].label} von ${e.user || 'Unbekannt'}, ${when(e.at)}, ${STATUS[st] || st}`, onclick: () => select(e) },
          badge(e.ev),
          h('span', { class: 'lv-row-who' }, h('strong', {}, e.user || 'Unbekannt'), h('span', { class: 'muted' }, [SW.EV[e.ev].label, amountText(e), e.text].filter(Boolean).join(', '))),
          h('span', { class: 'lv-row-rule muted', title: rule }, rule),
          h('span', { class: 'lv-row-end' }, h('span', { class: 'mono muted' }, when(e.at)), h('span', { class: `lv-res lv-tone-${tone}` },
            SW.icon(tone === 'ok' ? 'check' : tone === 'bad' ? 'warning' : 'clock', 12), [STATUS[st] || st, e.test ? 'Test' : '', e.of ? 'Wiederholung' : ''].filter(Boolean).join(' · ')))));
      }) : [h('li', { class: 'lv-empty muted' }, 'Keine passenden Ereignisse.')]));
      if (list.querySelector('.lv-row')) list.prepend(h('li', { class: 'lv-colhead', 'aria-hidden': 'true' }, h('div', { class: 'lv-row' }, h('span', {}), h('span', {}, 'Nutzer · Typ · Inhalt'), h('span', { class: 'lv-row-rule' }, 'Regel'), h('span', { class: 'lv-row-end' }, h('span', {}, 'Zeit'), h('span', {}, 'Status')))));
      older.style.visibility = SW.demo !== 'empty' && rows.length > logf.limit ? '' : 'hidden';
    }

    root.append(h('div', { class: 'lv-root' },
      head('Ereignisse', 'log', h('button', { class: 'lv-link', type: 'button', onclick: () => SW.go('changes') }, 'Änderungen des Teams')),
      h('div', { class: 'lv-bar lv-onebar' }, type, status, source, period, custom, user, resetBtn, older, count),
      h('div', {}, band, bandEnds),
      h('div', { class: 'lv-logcols' }, list, detailBox)));
    paint();
    paintDetail();
    list.scrollTop = logf.top;
    if (params.event && selected) detailBox.querySelector('h2')?.focus();
    list.addEventListener('scroll', () => { logf.top = list.scrollTop; }, { passive: true });

    const off = SW.on('event', paint);
    return () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('keydown', onEsc);
      off?.();
    };
  }
})();
