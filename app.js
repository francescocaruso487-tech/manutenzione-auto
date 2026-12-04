'use strict';
/* Manutenzione BMW: tutta la logica dell'app. Dati salvati solo sul telefono. */
const KEY = 'bmw-manutenzione-v1';
const Cap = window.Capacitor;
const NATIVE = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform() && Cap.registerPlugin);
const Notif = NATIVE ? Cap.registerPlugin('LocalNotifications') : null;
const FS = NATIVE ? Cap.registerPlugin('Filesystem') : null;
const Share = NATIVE ? Cap.registerPlugin('Share') : null;

let S = null;          // stato
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
let tab = 'home';

/* ---------- utilità ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayIso = () => iso(new Date());
const parse = s => { if (!s) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = s => { const d = typeof s === 'string' ? parse(s) : s; return d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '–'; };
const fmtKm = n => n == null || isNaN(n) ? '–' : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const fmtEur = n => n == null || n === '' ? '' : Number(n).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
const DAY = 86400000;
const daysBetween = (a, b) => Math.round((b - a) / DAY);
const addMonths = (s, m) => { const d = parse(s); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + m); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d; };
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
function toast(msg) { document.querySelectorAll('.toast').forEach(x => x.remove()); const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2200); }

/* ---------- dati ---------- */
const mkDeadlines = list => (list || []).map(d => ({ id: uid(), name: d.name, date: d.date || '', repeatMonths: d.repeatMonths || 0, remindDays: d.remindDays || 30, note: d.note || '', history: [] }));
function migrate() {
  if (!S.deadlines) S.deadlines = mkDeadlines(window.SEED.deadlines);
  if (!S.ordered) S.ordered = {};
  if (!S.snooze) S.snooze = {};
  // olio e filtro olio diventano una sola voce
  if (S.items.some(i => i.id === 'filtro_olio')) {
    S.items = S.items.filter(i => i.id !== 'filtro_olio');
    const o = S.items.find(i => i.id === 'olio'); if (o && o.name === 'Olio motore') o.name = 'Olio motore + filtro olio';
    S.services.forEach(x => { if (x.items.includes('filtro_olio')) { x.items = x.items.filter(i => i !== 'filtro_olio'); if (!x.items.includes('olio')) x.items.push('olio'); } });
    delete S.ordered.filtro_olio; delete S.snooze.filtro_olio;
  }
}
function fromSeed() {
  const s = JSON.parse(JSON.stringify(window.SEED));
  s.services.forEach(x => { x.id = uid(); });
  s.tires.forEach(x => { x.id = uid(); x.events = x.events || []; });
  s.todos = s.todos.map(t => ({ id: uid(), text: t.text, done: false, doneDate: '', note: '' }));
  s.ordered = {};
  s.snooze = {};
  s.deadlines = mkDeadlines(s.deadlines);
  return s;
}
function loadSync() {
  try { const raw = localStorage.getItem(KEY); if (raw) { S = JSON.parse(raw); migrate(); try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } return true; } } catch (e) { }
  S = fromSeed();
  return false;
}
async function restoreFromFile() {
  // se localStorage era vuoto prova a recuperare la copia su file, senza bloccare l'avvio
  if (!FS) return false;
  try {
    const r = await withTimeout(FS.readFile({ path: 'dati.json', directory: 'DATA', encoding: 'utf8' }), 4000);
    const d = JSON.parse(r.data);
    if (d && Array.isArray(d.items)) { S = d; migrate(); return true; }
  } catch (e) { }
  return false;
}
function save() {
  const raw = JSON.stringify(S);
  try { localStorage.setItem(KEY, raw); } catch (e) { }
  if (FS) FS.writeFile({ path: 'dati.json', directory: 'DATA', encoding: 'utf8', data: raw }).catch(() => { });
  scheduleNotifications();
}

/* ---------- calcoli ---------- */
function kmPoints() {
  const pts = [...S.kmLog.map(p => ({ date: p.date, km: +p.km })), ...S.services.map(p => ({ date: p.date, km: +p.km }))]
    .filter(p => p.date && p.km);
  pts.sort((a, b) => a.km - b.km);
  return pts;
}
function lastKm() {
  const pts = kmPoints();
  if (!pts.length) return { km: 0, date: todayIso() };
  const max = pts[pts.length - 1].km;
  const date = pts.filter(p => p.km === max).map(p => p.date).sort().pop();
  return { km: max, date };
}
function kmPerDay() {
  const pts = kmPoints().sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length < 2) return 60;
  const last = pts[pts.length - 1];
  const target = addDays(parse(last.date), -365);
  let best = null;
  for (const p of pts) { const d = parse(p.date); if (d <= addDays(parse(last.date), -120)) { if (!best || Math.abs(d - target) < Math.abs(parse(best.date) - target)) best = p; } }
  if (!best) best = pts[0];
  const days = daysBetween(parse(best.date), parse(last.date));
  const rate = days > 0 ? (last.km - best.km) / days : 60;
  return rate > 5 ? rate : 60;
}
function lastServiceFor(itemId) {
  return S.services.filter(s => (s.items || []).includes(itemId)).sort((a, b) => b.km - a.km || b.date.localeCompare(a.date))[0] || null;
}
const LEVELS = { ok: 0, snoozed: 0.5, order: 1, soon: 2, due: 3, unknown: -1 };
const LABEL = { ok: 'OK', order: 'Ordina i pezzi', soon: 'Imminente', due: 'Da fare', unknown: 'Nessun dato', snoozed: 'Rimandato' };
function itemStatus(item, cur = lastKm(), rate = kmPerDay()) {
  const st = S.settings;
  const last = lastServiceFor(item.id);
  const r = { item, last, level: 'unknown', remKm: null, remDays: null, dueKm: null, dueDate: null, estDate: null, pct: 0 };
  if (!last) return r;
  const today = midnight();
  let lvl = 'ok';
  const bump = l => { if (LEVELS[l] > LEVELS[lvl]) lvl = l; };
  if (item.intervalKm > 0) {
    r.dueKm = last.km + item.intervalKm;
    r.remKm = r.dueKm - cur.km;
    r.pct = Math.max(r.pct, (cur.km - last.km) / item.intervalKm);
    r.kmDate = addDays(parse(cur.date), r.remKm / rate);
    if (r.remKm <= 0) bump('due'); else if (r.remKm <= st.soonKm) bump('soon'); else if (r.remKm <= st.orderKm) bump('order');
  }
  if (item.intervalMonths > 0) {
    r.dueDate = addMonths(last.date, item.intervalMonths);
    r.remDays = daysBetween(today, r.dueDate);
    const tot = daysBetween(parse(last.date), r.dueDate);
    r.pct = Math.max(r.pct, tot > 0 ? 1 - r.remDays / tot : 1);
    if (r.remDays <= 0) bump('due'); else if (r.remDays <= st.soonDays) bump('soon'); else if (r.remDays <= st.orderDays) bump('order');
  }
  const cands = [r.kmDate, r.dueDate].filter(Boolean);
  r.estDate = cands.length ? new Date(Math.min(...cands)) : null;
  r.level = lvl;
  const sn = S.snooze && S.snooze[item.id];
  if (sn && LEVELS[lvl] >= 1 && snoozeActive(sn, cur.km)) { r.snoozed = sn; r.realLevel = lvl; r.level = 'snoozed'; }
  return r;
}
function snoozeActive(sn, km) {
  if (!sn || (!sn.untilKm && !sn.untilDate)) return false;
  if (sn.untilKm && km >= sn.untilKm) return false;
  if (sn.untilDate && midnight() >= parse(sn.untilDate)) return false;
  return true;
}
function snoozeText(sn) {
  return [sn.untilKm ? 'fino a ' + fmtKm(sn.untilKm) + ' km' : '', sn.untilDate ? 'fino al ' + fmtDate(sn.untilDate) : ''].filter(Boolean).join(' o ');
}
function allStatuses() {
  const cur = lastKm(), rate = kmPerDay();
  return S.items.map(i => itemStatus(i, cur, rate)).sort((a, b) => LEVELS[b.level] - LEVELS[a.level] || (a.estDate || 9e15) - (b.estDate || 9e15));
}
function deadlineStatus(d) {
  if (!d.date) return { level: 'unknown', days: null };
  const days = daysBetween(midnight(), parse(d.date));
  const level = days < 0 ? 'due' : days <= 7 ? 'soon' : days <= d.remindDays ? 'order' : 'ok';
  return { level, days };
}
function currentTire() { return S.tires.find(t => t.endKm == null) || null; }

/* ---------- notifiche ---------- */
let schedTimer = null;
function scheduleNotifications() { clearTimeout(schedTimer); schedTimer = setTimeout(doSchedule, 400); }
async function doSchedule() {
  if (!Notif) return;
  try {
    const pend = await Notif.getPending();
    if (pend.notifications && pend.notifications.length) await Notif.cancel({ notifications: pend.notifications.map(n => ({ id: n.id })) });
    if (!S.settings.notifications) return;
    const perm = await Notif.checkPermissions();
    if (perm.display !== 'granted') return;
    const st = S.settings, now = new Date(), rate = kmPerDay(), cur = lastKm();
    const at = d => { const x = new Date(d); x.setHours(st.notifHour || 9, 0, 0, 0); return x; };
    const list = [];
    let id = 100;
    const push = (date, title, body) => { let d = at(date); if (d <= now) return; list.push({ id: id++, title, body, schedule: { at: d, allowWhileIdle: true } }); };
    // promemoria km
    let first = at(addDays(parse(cur.date), st.kmReminderDays));
    if (first <= now) first = at(addDays(midnight(), 1));
    for (let i = 0; i < 6; i++) push(addDays(first, i * 3), 'Aggiorna i km', `Ultimo dato: ${fmtKm(cur.km)} km il ${fmtDate(cur.date)}. Apri l'app e inserisci i km attuali.`);
    // scadenze manutenzione
    for (const item of S.items) {
      const r = itemStatus(item, cur, rate);
      if (!r.last) continue;
      const stages = [['order', st.orderKm, st.orderDays], ['soon', st.soonKm, st.soonDays], ['due', 0, 0]];
      for (const [lvl, k, dd] of stages) {
        if (LEVELS[r.level] >= LEVELS[lvl]) continue;
        if (lvl === 'order' && S.ordered[item.id]) continue;
        const ds = [];
        if (r.remKm != null) ds.push(addDays(parse(cur.date), (r.remKm - k) / rate));
        if (r.dueDate) ds.push(addDays(r.dueDate, -dd));
        if (!ds.length) continue;
        const d = new Date(Math.min(...ds));
        const t = lvl === 'order' ? `Ordina i pezzi: ${item.name}` : lvl === 'soon' ? `In arrivo: ${item.name}` : `Scaduto: ${item.name}`;
        push(d, t, `Scadenza a ${r.dueKm ? fmtKm(r.dueKm) + ' km' : ''}${r.dueKm && r.dueDate ? ' o ' : ''}${r.dueDate ? 'il ' + fmtDate(r.dueDate) : ''}.`);
      }
      if (r.snoozed) {
        const ds = [];
        if (r.snoozed.untilKm) ds.push(addDays(parse(cur.date), (r.snoozed.untilKm - cur.km) / rate));
        if (r.snoozed.untilDate) ds.push(parse(r.snoozed.untilDate));
        if (ds.length) push(new Date(Math.min(...ds)), `Fine rinvio: ${item.name}`, 'Il rinvio che avevi impostato è finito. Decidi se farlo o rimandare ancora.');
        continue;
      }
      if (r.level === 'due') push(addDays(midnight(), 1), `Scaduto: ${item.name}`, 'Intervento da fare. Registralo nell\'app quando è fatto.');
    }
    // scadenze a data
    for (const d of S.deadlines || []) {
      if (!d.date) continue;
      const dd = parse(d.date);
      push(addDays(dd, -d.remindDays), `In scadenza: ${d.name}`, `Scade il ${fmtDate(dd)} (tra ${d.remindDays} giorni).`);
      if (d.remindDays > 7) push(addDays(dd, -7), `Tra una settimana: ${d.name}`, `Scade il ${fmtDate(dd)}.`);
      push(dd, `Scade oggi: ${d.name}`, 'Quando hai pagato o rinnovato, segnalo nell\'app.');
    }
    // gomme
    const t = currentTire();
    if (t && S.tireMaxKm) {
      const rem = t.startKm + S.tireMaxKm - cur.km;
      if (rem > 0) push(addDays(parse(cur.date), rem / rate), 'Gomme da valutare', `Le gomme montate hanno raggiunto circa ${fmtKm(S.tireMaxKm)} km.`);
    }
    if (list.length) await Notif.schedule({ notifications: list.slice(0, 60) });
  } catch (e) { console.warn('notifiche', e); }
}
async function askNotifPermission() {
  if (!Notif) { toast('Le notifiche funzionano nell\'app installata'); return; }
  const p = await Notif.requestPermissions();
  if (p.display === 'granted') { toast('Notifiche attive'); scheduleNotifications(); } else toast('Permesso notifiche negato');
}

/* ---------- dialog ---------- */
function openDialog(html, onSubmit, onOpen) {
  const dlg = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = html + `<div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn sec" value="cancel" type="button" id="dlgCancel">Annulla</button><button class="btn" value="ok" type="submit">Salva</button></div>`;
  $('#dlgCancel').onclick = () => dlg.close();
  f.onsubmit = e => { e.preventDefault(); const fd = new FormData(f); if (onSubmit(fd, f) !== false) { dlg.close(); } };
  dlg.showModal();
  if (onOpen) onOpen(f);
}
function openSheet(html, onOpen) {
  const dlg = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = html + `<div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn sec" type="button" id="dlgClose">Chiudi</button></div>`;
  $('#dlgClose').onclick = () => dlg.close();
  f.onsubmit = e => e.preventDefault();
  if (!dlg.open) dlg.showModal();
  if (onOpen) onOpen(f);
}
const itemLine = r => {
  const parts = [];
  if (r.remKm != null) parts.push(r.remKm > 0 ? `mancano ${fmtKm(r.remKm)} km` : `superato di ${fmtKm(-r.remKm)} km`);
  if (r.dueDate) parts.push(r.remDays > 0 ? `entro il ${fmtDate(r.dueDate)}` : `scaduto il ${fmtDate(r.dueDate)}`);
  return parts.join(' · ');
};
function sheetItems(title, list) {
  openSheet(`<h2>${title}</h2>${list.map(r => `<div class="pick" data-pick="${r.item.id}"><div><b>${esc(r.item.name)}</b><div class="muted">${itemLine(r)}${S.ordered[r.item.id] ? ' · pezzi presi' : ''}</div></div><span class="badge ${r.level}">${LABEL[r.level]}</span></div>`).join('') || '<p class="muted">Niente da mostrare.</p>'}`,
    f => f.querySelectorAll('[data-pick]').forEach(d => d.onclick = () => { $('#dlg').close(); dlgItemCard(d.dataset.pick); }));
}
function sheetKm() {
  const pts = [...S.kmLog].sort((a, b) => b.date.localeCompare(a.date) || b.km - a.km).slice(0, 30);
  openSheet(`<div class="row space"><h2 style="margin:0">Km registrati</h2><button type="button" class="btn small" id="kmAdd">+ Km</button></div>
    <p class="muted">Media ${fmtKm(kmPerDay() * 30)} km al mese. Tocca una riga per eliminarla se è sbagliata.</p>
    ${pts.map((p, i) => `<div class="pick" data-kmi="${S.kmLog.indexOf(p)}"><span>${fmtDate(p.date)}</span><b>${fmtKm(p.km)} km</b></div>`).join('')}`,
    f => {
      $('#kmAdd', f).onclick = () => { $('#dlg').close(); dlgKm(); };
      f.querySelectorAll('[data-kmi]').forEach(d => d.onclick = () => {
        const p = S.kmLog[+d.dataset.kmi];
        confirmBox(`Eliminare ${fmtKm(p.km)} km del ${fmtDate(p.date)}?`, 'Elimina', () => { S.kmLog.splice(+d.dataset.kmi, 1); save(); render(); });
      });
    });
}
function calLink(title, date, details, recur) {
  const d = typeof date === 'string' ? parse(date) : new Date(date);
  const f = x => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}`;
  let u = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${f(d)}/${f(addDays(d, 1))}&details=${encodeURIComponent(details || '')}`;
  if (recur) u += '&recur=' + encodeURIComponent(recur);
  window.open(u, '_blank');
}
function orderDateFor(r) {
  const st = S.settings, cur = lastKm(), ds = [];
  if (r.remKm != null) ds.push(addDays(parse(cur.date), (r.remKm - st.orderKm) / kmPerDay()));
  if (r.dueDate) ds.push(addDays(r.dueDate, -st.orderDays));
  if (!ds.length) return null;
  const d = new Date(Math.min(...ds));
  return d < midnight() ? addDays(midnight(), 1) : d;
}
function confirmBox(msg, okText, fn) {
  const dlg = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = `<p>${esc(msg)}</p><div class="row" style="justify-content:flex-end"><button class="btn sec" type="button" id="cNo">Annulla</button><button class="btn danger" type="button" id="cYes">${esc(okText)}</button></div>`;
  $('#cNo').onclick = () => dlg.close();
  $('#cYes').onclick = () => { dlg.close(); fn(); };
  f.onsubmit = e => e.preventDefault();
  dlg.showModal();
}

/* ---------- azioni ---------- */
function dlgKm() {
  const cur = lastKm();
  openDialog(`<h2>Quanti km segna l'auto?</h2>
    <input name="km" class="big" type="number" inputmode="numeric" required value="${cur.km}">
    <div class="chips" style="justify-content:center">${[100, 500, 1000].map(n => `<button type="button" class="chip" data-add="${n}">+${fmtKm(n)}</button>`).join('')}</div>
    <p class="muted" style="text-align:center">Ultimo dato: ${fmtKm(cur.km)} km il ${fmtDate(cur.date)}</p>
    <details><summary>Cambia data</summary><input name="date" type="date" value="${todayIso()}" required></details>`,
    fd => {
      const km = +fd.get('km');
      if (km < cur.km) { toast('I km non possono essere meno di ' + fmtKm(cur.km)); return false; }
      if (km === cur.km && fd.get('date') === cur.date) return;
      S.kmLog.push({ date: fd.get('date'), km });
      save(); render(); toast('Km salvati');
    }, f => {
      f.km.focus(); f.km.select();
      f.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { f.km.value = (+f.km.value || cur.km) + +b.dataset.add; });
    });
}
function chipPicker(f, name) {
  f.querySelectorAll(`[data-chip="${name}"]`).forEach(b => b.onclick = () => b.classList.toggle('on'));
  return () => [...f.querySelectorAll(`[data-chip="${name}"].on`)].map(b => b.dataset.v);
}
function dlgService(svc, preItem) {
  const s = svc || { date: todayIso(), km: lastKm().km, items: preItem ? [preItem] : [], desc: '', cost: '', note: '' };
  const chips = S.items.map(i => `<button type="button" class="chip ${s.items.includes(i.id) ? 'on' : ''}" data-chip="it" data-v="${i.id}">${esc(i.name)}</button>`).join('');
  let picked;
  openDialog(`<h2>${svc ? 'Modifica intervento' : 'Cosa hai sostituito?'}</h2>
    <div class="chips">${chips}</div>
    <div class="grid2"><div><label>Data</label><input name="date" type="date" value="${s.date}" required></div>
    <div><label>Km</label><input name="km" type="number" inputmode="numeric" value="${s.km}" required></div></div>
    <label>Quanto hai speso (facoltativo)</label><input name="cost" type="number" step="0.01" inputmode="decimal" value="${s.cost ?? ''}" placeholder="€">
    <details ${s.desc || s.note ? 'open' : ''}><summary>Altri dettagli (descrizione, note)</summary>
    <label>Descrizione</label><input name="desc" value="${esc(s.desc)}" placeholder="Es. tagliando, sostituzione batteria">
    <label>Note (marca pezzi, dove comprati, meccanico)</label><textarea name="note" rows="3">${esc(s.note || '')}</textarea></details>
    ${svc ? '<button type="button" class="btn danger small" id="delSvc" style="margin-top:12px">Elimina intervento</button>' : ''}`,
    fd => {
      const items = picked();
      let desc = fd.get('desc').trim();
      if (!items.length && !desc) { toast('Tocca almeno una voce o scrivi una descrizione'); return false; }
      if (!desc && !svc) desc = items.map(i => (S.items.find(x => x.id === i) || {}).name).filter(Boolean).join(', ');
      const o = { date: fd.get('date'), km: +fd.get('km'), items, desc, cost: fd.get('cost') === '' ? '' : +fd.get('cost'), note: fd.get('note').trim() };
      if (svc) Object.assign(svc, o); else { o.id = uid(); S.services.push(o); }
      items.forEach(i => { delete S.ordered[i]; delete S.snooze[i]; });
      if (o.km > lastKm().km) S.kmLog.push({ date: o.date, km: o.km });
      save(); render(); toast('Intervento salvato');
    }, f => {
      picked = chipPicker(f, 'it');
      const d = $('#delSvc', f); if (d) d.onclick = () => confirmBox('Eliminare questo intervento?', 'Elimina', () => { S.services = S.services.filter(x => x !== svc); save(); render(); });
    });
}
function dlgItemCard(id) {
  const item = S.items.find(i => i.id === id); if (!item) return;
  const r = itemStatus(item);
  const last = r.last;
  const sn = S.snooze[id];
  const summary = r.level === 'unknown' ? 'Nessun intervento registrato.' :
    [r.remKm != null ? (r.remKm > 0 ? `Mancano ${fmtKm(r.remKm)} km` : `Superato di ${fmtKm(-r.remKm)} km`) : '', r.dueDate ? (r.remDays > 0 ? `scade il ${fmtDate(r.dueDate)}` : `scaduto il ${fmtDate(r.dueDate)}`) : ''].filter(Boolean).join(', ') + '.';
  openDialog(`<h2>${esc(item.name)}</h2>
    <p>${summary}${r.snoozed ? `<br><b>Rimandato ${snoozeText(r.snoozed)}</b>` : ''}</p>
    <div class="chips"><button type="button" class="btn" id="qDone">Fatto</button>
      <button type="button" class="btn sec" id="qOrd">${S.ordered[id] ? 'Annulla "pezzi presi"' : 'Ho ordinato i pezzi'}</button>
      <button type="button" class="btn sec" id="qCal">📅 Calendar</button>
      <button type="button" class="btn sec" id="qSnooze">${sn && snoozeActive(sn, lastKm().km) ? 'Cambia rinvio' : 'Rimanda'}</button></div>
    <div class="section"><b>Ultima sostituzione</b>
    <div class="grid2"><div><label>Data</label><input name="ldate" type="date" value="${last ? last.date : ''}"></div>
    <div><label>Km</label><input name="lkm" type="number" inputmode="numeric" value="${last ? last.km : ''}"></div></div></div>
    <div class="section"><b>Ogni quanto si fa</b>
    <div class="grid2"><div><label>Km (0 = no)</label><input name="ikm" type="number" value="${item.intervalKm}"></div>
    <div><label>Mesi (0 = no)</label><input name="im" type="number" value="${item.intervalMonths}"></div></div></div>
    <div class="section"><b>Storico</b>${S.services.filter(x => x.items.includes(id)).sort((a, b) => b.km - a.km).map(x => `<div class="pick" data-hs="${x.id}"><span>${fmtDate(x.date)}${x.cost !== '' && x.cost != null ? ' · ' + fmtEur(x.cost) : ''}</span><b>${fmtKm(x.km)} km ›</b></div>`).join('') || '<p class="muted">Nessun intervento.</p>'}</div>`,
    fd => {
      const ikm = +fd.get('ikm') || 0, im = +fd.get('im') || 0;
      if (!ikm && !im) { toast('Serve almeno un intervallo'); return false; }
      item.intervalKm = ikm; item.intervalMonths = im;
      const ld = fd.get('ldate'), lk = +fd.get('lkm');
      if (ld && lk && (!last || ld !== last.date || lk !== last.km)) {
        if (last && last.items.length === 1) { last.date = ld; last.km = lk; }
        else {
          if (last) last.items = last.items.filter(x => x !== id);
          S.services.push({ id: uid(), date: ld, km: lk, items: [id], desc: item.name, cost: '', note: '' });
        }
      }
      save(); render(); toast('Salvato');
    }, f => {
      $('#qDone', f).onclick = () => { $('#dlg').close(); dlgService(null, id); };
      $('#qOrd', f).onclick = () => { $('#dlg').close(); toggleOrdered(id); };
      $('#qSnooze', f).onclick = () => { $('#dlg').close(); dlgSnooze(id); };
      $('#qCal', f).onclick = () => {
        const d = orderDateFor(r);
        if (!d) { toast('Nessuna scadenza da segnare'); return; }
        calLink(`Ordina pezzi: ${item.name}`, d, `Scadenza ${r.dueKm ? 'a ' + fmtKm(r.dueKm) + ' km' : ''}${r.dueKm && r.dueDate ? ' o ' : ''}${r.dueDate ? 'il ' + fmtDate(r.dueDate) : ''}. Promemoria da Manutenzione Auto.`);
      };
      f.querySelectorAll('[data-hs]').forEach(d => d.onclick = () => { $('#dlg').close(); dlgService(S.services.find(x => x.id === d.dataset.hs)); });
    });
}
function dlgSnooze(id) {
  const item = S.items.find(i => i.id === id), cur = lastKm();
  const sn = S.snooze[id];
  openDialog(`<h2>Rimanda: ${esc(item.name)}</h2>
    <p class="muted">La voce non sarà più rossa o arancione fino al limite che scegli. Poi torna ad avvisarti.</p>
    <div class="chips">${[1000, 2000, 3000, 5000].map(n => `<button type="button" class="chip" data-plus="${n}">+${fmtKm(n)} km</button>`).join('')}</div>
    <div class="grid2"><div><label>Fino a km</label><input name="ukm" type="number" inputmode="numeric" value="${sn && sn.untilKm ? sn.untilKm : ''}"></div>
    <div><label>oppure fino al</label><input name="udate" type="date" value="${sn && sn.untilDate ? sn.untilDate : ''}"></div></div>
    <label>Motivo (facoltativo)</label><input name="note" value="${esc(sn && sn.note || '')}" placeholder="Es. aspetto per un unico ordine">
    ${sn ? '<button type="button" class="btn danger small" id="unSnooze" style="margin-top:12px">Togli il rinvio</button>' : ''}`,
    fd => {
      const untilKm = +fd.get('ukm') || 0, untilDate = fd.get('udate') || '';
      if (!untilKm && !untilDate) { toast('Scegli fino a quando'); return false; }
      if (untilKm && untilKm <= cur.km) { toast('Scegli più di ' + fmtKm(cur.km) + ' km'); return false; }
      S.snooze[id] = { untilKm, untilDate, note: fd.get('note').trim(), since: todayIso() };
      save(); render(); toast('Rimandato');
    }, f => {
      f.querySelectorAll('[data-plus]').forEach(b => b.onclick = () => { f.ukm.value = cur.km + +b.dataset.plus; });
      const u = $('#unSnooze', f); if (u) u.onclick = () => { delete S.snooze[id]; $('#dlg').close(); save(); render(); };
    });
}
function toggleOrdered(id) {
  if (S.ordered[id]) delete S.ordered[id]; else S.ordered[id] = todayIso();
  save(); render();
}
function dlgItem(item) {
  const i = item || { name: '', intervalKm: 0, intervalMonths: 0 };
  openDialog(`<h2>${item ? 'Modifica voce' : 'Nuova voce'}</h2>
    <label>Nome</label><input name="name" value="${esc(i.name)}" required>
    <div class="grid2"><div><label>Ogni quanti km (0 = no)</label><input name="km" type="number" value="${i.intervalKm}"></div>
    <div><label>Ogni quanti mesi (0 = no)</label><input name="m" type="number" value="${i.intervalMonths}"></div></div>
    <p class="muted">Vale la prima scadenza tra km e mesi.</p>
    ${item ? '<button type="button" class="btn danger small" id="delItem">Elimina voce</button>' : ''}`,
    fd => {
      const o = { name: fd.get('name').trim(), intervalKm: +fd.get('km') || 0, intervalMonths: +fd.get('m') || 0 };
      if (!o.intervalKm && !o.intervalMonths) { toast('Serve almeno un intervallo'); return false; }
      if (item) Object.assign(item, o); else S.items.push({ id: uid(), ...o });
      save(); render();
    }, f => { const d = $('#delItem', f); if (d) d.onclick = () => confirmBox(`Eliminare "${i.name}"? Lo storico interventi resta.`, 'Elimina', () => { S.items = S.items.filter(x => x !== item); save(); render(); }); });
}
function dlgNewTires() {
  const cur = currentTire();
  openDialog(`<h2>Nuovo montaggio gomme</h2>
    <p class="muted">${cur ? 'Il treno attuale (' + esc(cur.type) + ') viene chiuso a questi km.' : ''}</p>
    <div class="grid2"><div><label>Data</label><input name="date" type="date" value="${todayIso()}" required></div>
    <div><label>Km</label><input name="km" type="number" value="${lastKm().km}" required></div></div>
    <label>Tipo</label><select name="type"><option>4 stagioni</option><option>Estive</option><option>Invernali</option></select>
    <div class="grid2"><div><label>Marca e modello</label><input name="brand"></div>
    <div><label>Misura</label><input name="size" value="225/45 R17"></div></div>
    <div class="grid2"><div><label>Quante gomme nuove</label><input name="n" type="number" value="4"></div>
    <div><label>Costo (€)</label><input name="cost" type="number" step="0.01"></div></div>
    <label>Note (DOT, gommista)</label><textarea name="note" rows="2"></textarea>`,
    fd => {
      const km = +fd.get('km'), date = fd.get('date');
      if (cur) { cur.endKm = km; cur.endDate = date; }
      S.tires.push({ id: uid(), type: fd.get('type'), brand: fd.get('brand').trim(), size: fd.get('size').trim(), newCount: +fd.get('n') || 0, cost: fd.get('cost') === '' ? '' : +fd.get('cost'), startKm: km, startDate: date, endKm: null, endDate: '', note: fd.get('note').trim(), events: [] });
      S.kmLog.push({ date, km });
      save(); render(); toast('Gomme registrate');
    });
}
function dlgTireEvent() {
  const cur = currentTire();
  if (!cur) return;
  openDialog(`<h2>Intervento sulle gomme</h2>
    <div class="grid2"><div><label>Data</label><input name="date" type="date" value="${todayIso()}" required></div>
    <div><label>Km</label><input name="km" type="number" value="${lastKm().km}" required></div></div>
    <label>Tipo</label><select name="kind"><option>Inversione</option><option>Equilibratura</option><option>Convergenza</option><option>Foratura / riparazione</option><option>Controllo</option><option>Altro</option></select>
    <label>Costo (€)</label><input name="cost" type="number" step="0.01">
    <label>Note</label><textarea name="note" rows="2"></textarea>`,
    fd => {
      cur.events = cur.events || [];
      cur.events.push({ id: uid(), date: fd.get('date'), km: +fd.get('km'), kind: fd.get('kind'), cost: fd.get('cost') === '' ? '' : +fd.get('cost'), note: fd.get('note').trim() });
      S.kmLog.push({ date: fd.get('date'), km: +fd.get('km') });
      save(); render();
    });
}
function dlgTodo(t) {
  const o = t || { text: '', note: '' };
  openDialog(`<h2>${t ? 'Modifica lavoro' : 'Nuovo lavoro da fare'}</h2>
    <label>Descrizione</label><input name="text" value="${esc(o.text)}" required>
    <label>Note (pezzi, codici, link)</label><textarea name="note" rows="3">${esc(o.note || '')}</textarea>
    ${t ? '<button type="button" class="btn danger small" id="delTodo">Elimina</button>' : ''}`,
    fd => {
      const v = { text: fd.get('text').trim(), note: fd.get('note').trim() };
      if (t) Object.assign(t, v); else S.todos.push({ id: uid(), done: false, doneDate: '', ...v });
      save(); render();
    }, f => { const d = $('#delTodo', f); if (d) d.onclick = () => confirmBox('Eliminare questo lavoro?', 'Elimina', () => { S.todos = S.todos.filter(x => x !== t); save(); render(); }); });
}
function dlgDeadline(d) {
  const o = d || { name: '', date: '', repeatMonths: 12, remindDays: 30, note: '' };
  const hist = d && d.history && d.history.length ? `<label>Storico</label>${d.history.slice().reverse().map(h => `<div class="muted">${fmtDate(h.date)}${h.cost !== '' && h.cost != null ? ' · ' + fmtEur(h.cost) : ''}${h.note ? ' · ' + esc(h.note) : ''}</div>`).join('')}` : '';
  openDialog(`<h2>${d ? esc(o.name) : 'Nuova scadenza'}</h2>
    <label>Nome</label><input name="name" value="${esc(o.name)}" required placeholder="Es. bollo, assicurazione, revisione">
    <label>Data di scadenza</label><input name="date" type="date" value="${o.date}">
    <div class="grid2"><div><label>Si ripete ogni (mesi, 0 = no)</label><input name="rep" type="number" value="${o.repeatMonths}"></div>
    <div><label>Avvisami giorni prima</label><input name="rem" type="number" value="${o.remindDays}"></div></div>
    <label>Note (compagnia, polizza, importo)</label><textarea name="note" rows="2">${esc(o.note || '')}</textarea>
    ${d && d.date ? `<div class="card" style="margin-top:12px"><b>Pagata / rinnovata</b><div class="grid2"><div><label>Costo (€)</label><input name="pcost" type="number" step="0.01"></div><div><label>Nota</label><input name="pnote"></div></div>
      <button type="button" class="btn small" id="paid" style="margin-top:8px">Segna come fatta${o.repeatMonths ? ' e sposta di ' + o.repeatMonths + ' mesi' : ''}</button></div>` : ''}
    ${d && d.date ? '<button type="button" class="btn sec small" id="dlCal" style="margin-top:12px">📅 Aggiungi a Google Calendar</button>' : ''}
    ${hist}
    ${d ? '<button type="button" class="btn danger small" id="delDl" style="margin-top:12px">Elimina scadenza</button>' : ''}`,
    fd => {
      const v = { name: fd.get('name').trim(), date: fd.get('date'), repeatMonths: +fd.get('rep') || 0, remindDays: +fd.get('rem') || 0, note: fd.get('note').trim() };
      if (d) Object.assign(d, v); else S.deadlines.push({ id: uid(), history: [], ...v });
      save(); render();
    }, f => {
      const del = $('#delDl', f); if (del) del.onclick = () => confirmBox(`Eliminare "${o.name}"?`, 'Elimina', () => { S.deadlines = S.deadlines.filter(x => x !== d); save(); render(); });
      const cal = $('#dlCal', f); if (cal) cal.onclick = () => {
        const due = parse(d.date); let at = addDays(due, -d.remindDays); if (at < midnight()) at = addDays(midnight(), 1);
        calLink(`${d.name}: scade il ${fmtDate(due)}`, at, `Scadenza: ${fmtDate(due)}. ${d.note || ''} Promemoria da Manutenzione Auto.`);
      };
      const paid = $('#paid', f); if (paid) paid.onclick = () => {
        d.history = d.history || [];
        d.history.push({ date: todayIso(), due: d.date, cost: f.pcost.value === '' ? '' : +f.pcost.value, note: f.pnote.value.trim() });
        d.date = d.repeatMonths ? iso(addMonths(d.date, d.repeatMonths)) : '';
        $('#dlg').close(); save(); render(); toast(d.date ? 'Prossima scadenza: ' + fmtDate(d.date) : 'Fatto');
      };
    });
}
async function exportData() {
  const name = `manutenzione-bmw-${todayIso()}.json`;
  const raw = JSON.stringify(S, null, 1);
  if (FS && Share) {
    try {
      const w = await FS.writeFile({ path: name, directory: 'CACHE', encoding: 'utf8', data: raw });
      await Share.share({ title: 'Backup manutenzione BMW', files: [w.uri] });
    } catch (e) { toast('Esportazione annullata'); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  a.download = name; a.click();
}
function importData() {
  const inp = $('#fileIn');
  inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.items) || !Array.isArray(d.services)) throw new Error();
      confirmBox(`Sostituire i dati attuali con il backup (${d.services.length} interventi)?`, 'Ripristina', () => { S = d; migrate(); save(); render(); toast('Backup ripristinato'); });
    } catch (e) { toast('File non valido'); }
  };
  inp.click();
}

/* ---------- viste ---------- */
function viewHome() {
  const cur = lastKm(), rate = kmPerDay();
  const ageDays = daysBetween(parse(cur.date), midnight());
  const sts = allStatuses();
  const alerts = [];
  if (ageDays >= S.settings.kmReminderDays) alerts.push(`<div class="alert warn tap" data-go="km">Non aggiorni i km da ${ageDays} giorni. Stima oggi: circa ${fmtKm(cur.km + rate * ageDays)} km.</div>`);
  const due = sts.filter(s => s.level === 'due').length, ord = sts.filter(s => s.level === 'order' || s.level === 'soon').filter(s => !S.ordered[s.item.id]).length;
  if (due) alerts.push(`<div class="alert bad tap" data-go="due">${due === 1 ? '1 intervento scaduto' : due + ' interventi scaduti'}.</div>`);
  if (ord) alerts.push(`<div class="alert warn tap" data-go="order">${ord === 1 ? '1 voce' : ord + ' voci'}: è il momento di ordinare i pezzi.</div>`);
  const dls = (S.deadlines || []).map(d => ({ d, ...deadlineStatus(d) })).filter(x => x.level !== 'ok').sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9));
  const dlHtml = dls.map(x => {
    const txt = x.level === 'unknown' ? 'data da inserire' : x.days < 0 ? `scaduto il ${fmtDate(x.d.date)}` : x.days === 0 ? 'scade oggi' : `scade il ${fmtDate(x.d.date)} (tra ${x.days} giorni)`;
    return `<div class="alert tap ${x.level === 'due' || x.level === 'soon' ? 'bad' : 'warn'}" data-dl="${x.d.id}"><b>${esc(x.d.name)}</b>: ${txt}</div>`;
  }).join('');
  const t = currentTire();
  if (t && S.tireMaxKm && cur.km - t.startKm >= S.tireMaxKm) alerts.push(`<div class="alert warn tap" data-go="tires">Gomme ${esc(t.type)}: ${fmtKm(cur.km - t.startKm)} km percorsi. Valuta la sostituzione.</div>`);
  const cards = sts.map(r => {
    const i = r.item, lv = r.level;
    const ordered = S.ordered[i.id];
    const badge = ordered && (lv === 'order' || lv === 'soon' || lv === 'due' || lv === 'snoozed') ? `<span class="badge gray">Pezzi presi</span> ` : '';
    const parts = [];
    if (r.remKm != null) parts.push(r.remKm > 0 ? `mancano <b>${fmtKm(r.remKm)} km</b> (a ${fmtKm(r.dueKm)})` : `<b>superato di ${fmtKm(-r.remKm)} km</b> (era a ${fmtKm(r.dueKm)})`);
    if (r.dueDate) parts.push(r.remDays > 0 ? `entro il <b>${fmtDate(r.dueDate)}</b>` : `<b>scaduto il ${fmtDate(r.dueDate)}</b>`);
    const est = r.estDate && r.remKm != null && r.remKm > 0 ? `<div class="muted">Stima: ${fmtDate(r.estDate)}</div>` : '';
    const lastTxt = r.last ? `Ultimo: ${fmtDate(r.last.date)} a ${fmtKm(r.last.km)} km` : 'Nessun intervento registrato';
    const showOrder = lv !== 'ok' && lv !== 'unknown';
    const snz = r.snoozed ? `<div class="muted">⏸ Rimandato ${snoozeText(r.snoozed)}${r.snoozed.note ? ' · ' + esc(r.snoozed.note) : ''}</div>` : '';
    return `<div class="card item ${lv} tap" data-card="${i.id}">
      <div class="row space"><h3>${esc(i.name)}</h3><span>${badge}<span class="badge ${lv === 'unknown' ? 'gray' : lv}">${LABEL[lv]}</span></span></div>
      <div class="bar"><i style="width:${Math.min(100, Math.max(2, r.pct * 100)).toFixed(0)}%"></i></div>
      <div>${parts.join(' · ') || '–'}</div>${est}
      <div class="muted">${lastTxt}</div>${snz}
      <div class="row space" style="margin-top:8px"><div class="row">
        ${showOrder ? `<button class="btn sec small" data-ord="${i.id}">${ordered ? 'Annulla "pezzi presi"' : 'Ho ordinato i pezzi'}</button>` : ''}
        <button class="btn sec small" data-done="${i.id}">Fatto</button></div><span class="hint">Modifica ›</span></div>
    </div>`;
  }).join('');
  const snzN = sts.filter(r => r.level === 'snoozed').length;
  if (snzN) alerts.push(`<div class="alert tap" data-go="snoozed">⏸ ${snzN === 1 ? '1 voce rimandata' : snzN + ' voci rimandate'}</div>`);
  if (!S.kmLog.length && !S.services.length) return `<div class="card"><h2>Benvenuto</h2>
    <p>Se avevi l'app Android: aprila, vai in Impostazioni, tocca <b>Esporta backup</b> e salva il file. Poi qui tocca <b>Ripristina backup</b> e scegli quel file.</p>
    <div class="row"><button class="btn" id="wImp">Ripristina backup</button><button class="btn sec" id="wKm">Parti da zero: inserisci i km</button></div></div>`;
  return `<div class="card km-hero tap" id="kmHero"><div><div class="muted">Km attuali</div><div class="big">${fmtKm(cur.km)}</div>
    <div class="muted">al ${fmtDate(cur.date)} · media ${fmtKm(rate * 30)} km/mese</div></div>
    <button class="btn" id="kmBtn">+ Km</button></div>
    ${alerts.join('')}${dlHtml}${cards}`;
}
function viewLog() {
  const names = Object.fromEntries(S.items.map(i => [i.id, i.name]));
  const list = [...S.services].sort((a, b) => b.date.localeCompare(a.date) || b.km - a.km);
  const tot = S.services.reduce((s, x) => s + (+x.cost || 0), 0);
  return `<div class="row space" style="margin-bottom:12px"><div class="muted">${list.length} interventi · spese registrate ${fmtEur(tot)}</div>
    <button class="btn" id="addSvc">+ Intervento</button></div>
    <p class="hint" style="text-align:left">Tocca un intervento per modificarlo.</p>
    <div class="card list">${list.map(s => `<div class="tap" data-svc="${s.id}">
      <div class="row space"><b>${fmtDate(s.date)}</b><span class="muted">${fmtKm(s.km)} km ${s.cost !== '' && s.cost != null ? '· ' + fmtEur(s.cost) : ''}</span></div>
      ${s.desc ? `<div>${esc(s.desc)}</div>` : ''}
      ${s.items.length ? `<div class="muted">${s.items.map(i => esc(names[i] || i)).join(', ')}</div>` : ''}
      ${s.note ? `<div class="muted">📝 ${esc(s.note)}</div>` : ''}
    </div>`).join('')}</div>`;
}
function viewTires() {
  const cur = lastKm(), t = currentTire();
  const byType = {};
  S.tires.forEach(x => { const end = x.endKm == null ? cur.km : x.endKm; byType[x.type] = (byType[x.type] || 0) + (end - x.startKm); });
  const past = S.tires.filter(x => x.endKm != null).slice().reverse();
  let curHtml = '<div class="card">Nessun treno di gomme montato.</div>';
  if (t) {
    const done = cur.km - t.startKm, pct = S.tireMaxKm ? done / S.tireMaxKm : 0;
    const lv = pct >= 1 ? 'due' : pct >= .85 ? 'order' : 'ok';
    const ev = (t.events || []).slice().reverse().map(e => `<div class="muted">${fmtDate(e.date)} · ${fmtKm(e.km)} km · ${esc(e.kind)}${e.note ? ' · ' + esc(e.note) : ''}</div>`).join('');
    curHtml = `<div class="card item ${lv}"><div class="muted">Montate ora</div>
      <h3 style="margin:2px 0">${esc(t.type)} ${t.brand ? '· ' + esc(t.brand) : ''}</h3>
      <div class="muted">${esc(t.size || '')} · dal ${fmtDate(t.startDate)} a ${fmtKm(t.startKm)} km</div>
      <div class="bar"><i style="width:${Math.min(100, pct * 100).toFixed(0)}%"></i></div>
      <div><b>${fmtKm(done)} km</b> percorsi${S.tireMaxKm ? ` su ${fmtKm(S.tireMaxKm)} indicativi` : ''} · ${(daysBetween(parse(t.startDate), midnight()) / 365).toFixed(1)} anni</div>
      ${ev ? '<div style="margin-top:6px">' + ev + '</div>' : ''}
      <div class="row" style="margin-top:8px"><button class="btn sec small" id="tireEv">+ Inversione / riparazione</button></div></div>`;
  }
  return `<div class="row space" style="margin-bottom:12px"><h2 style="margin:0">Gomme</h2><button class="btn" id="newTires">+ Nuove gomme</button></div>
    ${curHtml}
    <div class="card"><h2>Km per tipo</h2>${Object.entries(byType).map(([k, v]) => `<div class="row space"><span>${esc(k)}</span><b>${fmtKm(v)} km</b></div>`).join('')}</div>
    <div class="card list"><h2>Storico</h2>${past.map(x => `<div><div class="row space"><b>${esc(x.type)}</b><span class="muted">${fmtKm(x.endKm - x.startKm)} km</span></div>
      <div class="muted">${x.startDate ? fmtDate(x.startDate) : '?'} → ${fmtDate(x.endDate)} · ${fmtKm(x.startKm)} → ${fmtKm(x.endKm)} km${x.brand ? ' · ' + esc(x.brand) : ''}</div>
      ${x.note ? `<div class="muted">📝 ${esc(x.note)}</div>` : ''}</div>`).join('')}</div>`;
}
function viewTodo() {
  const open = S.todos.filter(t => !t.done), done = S.todos.filter(t => t.done);
  const row = t => `<div class="row space"><label class="check" style="flex:1"><input type="checkbox" data-tg="${t.id}" ${t.done ? 'checked' : ''}><span class="${t.done ? 'todo-done' : ''}">${esc(t.text)}${t.done && t.doneDate ? ' <span class="muted">(' + fmtDate(t.doneDate) + ')</span>' : ''}</span></label>
    <button class="btn sec small" data-ed="${t.id}">✎</button></div>${t.note ? `<div class="muted" style="margin-left:30px">${esc(t.note)}</div>` : ''}`;
  const dl = [...(S.deadlines || [])].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')).map(d => {
    const st = deadlineStatus(d);
    const txt = st.level === 'unknown' ? 'Data da inserire' : st.days < 0 ? `Scaduta il ${fmtDate(d.date)}` : `${fmtDate(d.date)} · tra ${st.days} giorni`;
    return `<div class="row space" data-dl="${d.id}" style="padding:8px 0;border-bottom:1px solid var(--line)"><div><b>${esc(d.name)}</b><div class="muted">${txt}${d.repeatMonths ? ' · ogni ' + d.repeatMonths + ' mesi' : ''}</div></div>
      <span class="badge ${st.level === 'unknown' ? 'gray' : st.level}">${st.level === 'ok' ? 'OK' : st.level === 'unknown' ? '?' : st.level === 'due' ? 'Scaduta' : 'Vicina'}</span></div>`;
  }).join('');
  return `<div class="row space" style="margin-bottom:12px"><h2 style="margin:0">Scadenze</h2><button class="btn" id="addDl">+ Scadenza</button></div>
    <div class="card">${dl || '<div class="muted">Nessuna scadenza.</div>'}<p class="muted">Bollo, assicurazione, revisione, garanzie, abbonamenti, qualsiasi cosa con una data.</p></div>
    <div class="row space" style="margin:16px 0 12px"><h2 style="margin:0">Lavori da fare</h2><button class="btn" id="addTodo">+ Lavoro</button></div>
    <div class="card">${open.map(row).join('') || '<div class="muted">Niente in sospeso.</div>'}</div>
    ${done.length ? `<div class="card"><h2>Fatti</h2>${done.map(row).join('')}</div>` : ''}`;
}
function viewSettings() {
  const st = S.settings;
  return `<div class="card"><h2>Auto</h2>
    <div class="grid2"><div><label>Modello</label><input id="carName" value="${esc(S.car.name)}"></div>
    <div><label>Targa</label><input id="carPlate" value="${esc(S.car.plate)}" style="text-transform:uppercase"></div></div></div>
    <div class="card"><h2>Avvisi</h2>
    <div class="grid2"><div><label>Ordina pezzi: km prima</label><input type="number" data-set="orderKm" value="${st.orderKm}"></div>
    <div><label>Imminente: km prima</label><input type="number" data-set="soonKm" value="${st.soonKm}"></div>
    <div><label>Ordina pezzi: giorni prima</label><input type="number" data-set="orderDays" value="${st.orderDays}"></div>
    <div><label>Imminente: giorni prima</label><input type="number" data-set="soonDays" value="${st.soonDays}"></div>
    <div><label>Ricorda i km dopo (giorni)</label><input type="number" data-set="kmReminderDays" value="${st.kmReminderDays}"></div>
    <div><label>Gomme: km indicativi</label><input type="number" id="tireMax" value="${S.tireMaxKm || 0}"></div></div>
    <p class="muted">Nella versione web i promemoria li manda Google Calendar: usa i pulsanti 📅 nelle schede.</p>
    <button class="btn sec small" id="kmCal">📅 Promemoria settimanale "aggiorna i km"</button></div>
    <div class="card"><div class="row space"><h2 style="margin:0">Voci e intervalli</h2><button class="btn small" id="addItem">+ Voce</button></div>
    <div class="list">${S.items.map(i => `<div class="row space" data-item="${i.id}"><span>${esc(i.name)}</span><span class="muted">${[i.intervalKm ? fmtKm(i.intervalKm) + ' km' : '', i.intervalMonths ? i.intervalMonths + ' mesi' : ''].filter(Boolean).join(' / ')} ›</span></div>`).join('')}</div></div>
    <div class="card"><h2>Dati</h2><p class="muted">I dati restano solo su questo telefono. Fai ogni tanto un backup.</p>
    <div class="row"><button class="btn sec" id="exp">Esporta backup</button><button class="btn sec" id="imp">Ripristina backup</button></div>
    <div class="row" style="margin-top:10px"><button class="btn danger small" id="reset">Cancella tutti i dati</button></div></div>
    <p class="muted" style="text-align:center">${esc(S.car.name)} · ${esc(S.car.plate)} · versione web 2.0</p>`;
}

/* ---------- render ---------- */
function render() {
  $('#subtitle').textContent = [S.car.name, S.car.plate].filter(Boolean).join(' · ');
  const v = $('#view');
  v.innerHTML = { home: viewHome, log: viewLog, tires: viewTires, todo: viewTodo, settings: viewSettings }[tab]();
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const on = (sel, fn) => { const e = $(sel, v); if (e) e.onclick = fn; };
  if (tab === 'home') {
    on('#kmBtn', dlgKm); on('#wImp', importData); on('#wKm', dlgKm);
    v.querySelectorAll('[data-ord]').forEach(b => b.onclick = e => { e.stopPropagation(); toggleOrdered(b.dataset.ord); });
    v.querySelectorAll('[data-done]').forEach(b => b.onclick = e => { e.stopPropagation(); dlgService(null, b.dataset.done); });
    v.querySelectorAll('[data-card]').forEach(c => c.onclick = () => dlgItemCard(c.dataset.card));
    if ($('#kmHero', v)) $('#kmHero', v).onclick = e => { if (e.target.id !== 'kmBtn') sheetKm(); };
    v.querySelectorAll('[data-go]').forEach(a => a.onclick = () => {
      const g = a.dataset.go, sts = allStatuses();
      if (g === 'km') dlgKm();
      else if (g === 'tires') { tab = 'tires'; render(); window.scrollTo(0, 0); }
      else if (g === 'due') sheetItems('Interventi scaduti', sts.filter(r => r.level === 'due'));
      else if (g === 'order') sheetItems('Da ordinare', sts.filter(r => (r.level === 'order' || r.level === 'soon') && !S.ordered[r.item.id]));
      else if (g === 'snoozed') sheetItems('Voci rimandate', sts.filter(r => r.level === 'snoozed'));
    });
    v.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => dlgDeadline(S.deadlines.find(x => x.id === b.dataset.dl)));
  }
  if (tab === 'log') {
    on('#addSvc', () => dlgService());
    v.querySelectorAll('[data-svc]').forEach(d => d.onclick = () => dlgService(S.services.find(s => s.id === d.dataset.svc)));
  }
  if (tab === 'tires') { on('#newTires', dlgNewTires); on('#tireEv', dlgTireEvent); }
  if (tab === 'todo') {
    on('#addTodo', () => dlgTodo());
    on('#addDl', () => dlgDeadline());
    v.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => dlgDeadline(S.deadlines.find(x => x.id === b.dataset.dl)));
    v.querySelectorAll('[data-tg]').forEach(c => c.onchange = () => { const t = S.todos.find(x => x.id === c.dataset.tg); t.done = c.checked; t.doneDate = c.checked ? todayIso() : ''; save(); render(); });
    v.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => dlgTodo(S.todos.find(x => x.id === b.dataset.ed)));
  }
  if (tab === 'settings') {
    v.querySelectorAll('[data-set]').forEach(i => i.onchange = () => { S.settings[i.dataset.set] = +i.value || 0; save(); toast('Salvato'); });
    $('#carName', v).onchange = e => { S.car.name = e.target.value.trim(); save(); render(); };
    $('#carPlate', v).onchange = e => { S.car.plate = e.target.value.trim().toUpperCase(); save(); render(); };
    $('#tireMax', v).onchange = e => { S.tireMaxKm = +e.target.value || 0; save(); toast('Salvato'); };

    on('#kmCal', () => calLink('Aggiorna i km dell\'auto', addDays(midnight(), 7), 'Apri Manutenzione Auto e inserisci i km.', 'RRULE:FREQ=WEEKLY'));
    on('#addItem', () => dlgItem());
    v.querySelectorAll('[data-item]').forEach(d => d.onclick = () => dlgItem(S.items.find(i => i.id === d.dataset.item)));
    on('#exp', exportData); on('#imp', importData);
    on('#reset', () => confirmBox('Cancellare tutti i dati da questo telefono? Fai prima un backup.', 'Cancella', () => { S = fromSeed(); save(); render(); }));
  }
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => { tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S) render(); });

function showFatal(msg) {
  const v = document.getElementById('view');
  if (v) v.innerHTML = `<div class="card"><h2>Errore all'avvio</h2><p class="muted">Fai uno screenshot e mandalo a Claude.</p><pre style="white-space:pre-wrap;font-size:12px">${esc(msg)}</pre></div>`;
}
window.addEventListener('error', e => { if (!S) showFatal(e.message + ' @' + (e.filename || '') + ':' + (e.lineno || '')); });
window.addEventListener('unhandledrejection', e => { if (!S) showFatal(String(e.reason)); });
(async () => {
  let fromStorage = false;
  try { fromStorage = loadSync(); render(); window.__booted = true; } catch (e) { showFatal(e.stack || String(e)); return; }
  if (!fromStorage) {
    if (await restoreFromFile()) render();
    save();
  }
  if (Notif && S.settings.notifications) {
    try { const p = await withTimeout(Notif.checkPermissions(), 3000); if (p.display !== 'granted') await withTimeout(Notif.requestPermissions(), 60000); } catch (e) { }
    scheduleNotifications();
  }
})();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
