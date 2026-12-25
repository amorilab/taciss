/* TACISS incident page: key facts on top, then tabs (#/incidents/<id>/<tab>), including the net log. */
'use strict';

function duration(fromIso, toIso) {
  const m = Math.max(0, Math.round(((toIso ? new Date(toIso) : Date.now()) - new Date(fromIso)) / 60000));
  if (m >= 2880) return Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h';
  return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}

/* ---------- callsign lookup (public license records, fetched by the server) ---------- */
const CALLBOOK = new Map(); // callsign -> promise of the record, or null when it can't be looked up
const looksLikeCall = (c) => /^[A-Z0-9]{1,2}[0-9][A-Z]{1,4}([-/][A-Z0-9]{1,4})?$/.test(c);
function lookupCall(call) {
  if (S.settings.callsign_lookup !== '1' || !looksLikeCall(call)) return Promise.resolve(null);
  if (!CALLBOOK.has(call)) {
    CALLBOOK.set(call, api('GET', 'callsign/' + encodeURIComponent(call)).catch((e) => {
      setTimeout(() => CALLBOOK.delete(call), 15000); // offline: try again later
      return { call, found: false, error: e.message };
    }));
  }
  return CALLBOOK.get(call);
}
const qrzLink = (call, text) => h('a', { href: 'https://www.qrz.com/db/' + encodeURIComponent(call.split(/[-/]/)[0]), target: '_blank', rel: 'noopener',
  title: 'Open on QRZ.com', onclick: (e) => e.stopPropagation() }, text);
/* What the lookup adds to a check-in, leaving alone anything already filled in */
const stationFill = (info, have = {}) => {
  if (!info || !info.found) return {};
  const out = {};
  for (const k of ['name', 'qth', 'grid']) if (!have[k] && info[k]) out[k] = info[k];
  if (have.lat == null && info.lat != null) { out.lat = info.lat; out.lon = info.lon; }
  return out;
};

/* ---------- maps ---------- */
const stationTone = (r) => (r.status === 'checked_out' ? 'off' : r.traffic === 'emergency' ? 'bad' : r.traffic === 'priority' ? 'orange' : r.status === 'standby' ? 'warn' : 'ok');
function stationLayer(rows) {
  const g = L.layerGroup();
  const at = {};
  const latest = new Map(); // a station that checked in twice is shown once
  for (const r of rows.slice().sort((a, b) => a.id - b.id)) latest.set(r.callsign, r);
  for (const r of latest.values()) {
    if (r.lat == null || r.lon == null) continue;
    const key = r.lat + ',' + r.lon;
    const n = at[key] = (at[key] || 0) + 1; // stations at the same spot are fanned out
    const p = [r.lat + (n > 1 ? 0.012 * Math.sin(n * 2.4) : 0), r.lon + (n > 1 ? 0.012 * Math.cos(n * 2.4) : 0)];
    L.circleMarker(p, { radius: 7, color: '#0b1120', weight: 2, fillColor: COLORS[stationTone(r)], fillOpacity: 0.95 })
      .bindTooltip(r.callsign, { permanent: true, direction: 'right', offset: [8, 0], className: 'station-lbl' })
      .bindPopup(h('div', {}, h('b', {}, r.callsign), r.name ? ' · ' + r.name : '', h('div', {}, r.assignment || r.qth || ''), badge(r.status),
        r.traffic && r.traffic !== 'none' ? [' ', badge(r.traffic)] : null)).addTo(g);
  }
  return g;
}

async function incidentMap(el, inc, reps, stations, full, deploy) {
  const key = (full ? 'incmap' : 'incnet') + inc.id;
  const pts = [inc, ...stations, ...(full ? [...reps, ...deploy.positions] : [])].filter((r) => r.lat != null && r.lon != null).map((r) => [r.lat, r.lon]);
  const m = makeMap(el, key);
  // frame everything, and again when something new shows up; otherwise leave the map where the user put it
  S.mapFit = S.mapFit || {};
  if (S.mapFit[key] !== pts.length && pts.length) {
    const fit = () => { if (pts.length > 1) m.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 12, animate: false }); else m.setView(pts[0], 11, { animate: false }); };
    fit();
    m.once('resize', fit); // the map has no size until the page is shown
    S.mapFit[key] = pts.length;
  }
  if (full) {
    const extra = {};
    const [prog, ag] = await Promise.all([load('programs').catch(() => []), load('agencies').catch(() => [])]);
    extra['Programs'] = markerLayer(prog, (r) => color(r.status), (r) => h('div', {}, h('b', {}, r.name), h('br'), badge(r.status)), { radius: 6 });
    extra['Agencies'] = markerLayer(ag, () => COLORS.info, (r) => h('div', {}, h('b', {}, r.name), h('br'), r.phone || ''), { radius: 6 });
    const rl = markerLayer(reps, (r) => color(r.severity), (r) => h('div', {}, h('b', {}, r.title), h('br'), nice(r.kind), ' · ', ago(r.created_at)), { radius: 7 }).addTo(m);
    const sl = stationLayer(stations).addTo(m);
    const dl = positionLayer(deploy.positions, deploy.teams).addTo(m);
    L.control.layers(null, { 'Deployment': dl, 'Net stations': sl, 'Reports': rl, ...extra, 'NEXRAD Radar (online only)': radarLayer() }, { collapsed: el.clientWidth < 700 && innerWidth < 700 }).addTo(m);
  } else stationLayer(stations).addTo(m);
  if (inc.lat != null) {
    L.marker([inc.lat, inc.lon], { icon: L.divIcon({ className: 'pick-pin', html: '📍', iconSize: [28, 28], iconAnchor: [14, 26] }), title: inc.title, zIndexOffset: 500 })
      .bindPopup(h('div', {}, h('b', {}, recLabel(inc)), h('br'), inc.location || '')).addTo(m);
  }
}

/* ---------- the page ---------- */
async function incidentDetail(root, id, tabName) {
  let inc;
  try { inc = await api('GET', 'incidents/' + id); } catch (e) {
    root.append(h('div', { class: 'empty' }, e.message, ' ', h('a', { href: '#/incidents' }, 'Back')));
    return;
  }
  const [log, reps, res, checkins, allCheckins, progRows, agRows, positions] = await Promise.all([
    canRead('activity') ? api('GET', 'activity?incident_id=' + id).catch(() => []) : [],
    load('reports').catch(() => []), load('resources').catch(() => []),
    canRead('checkins') ? api('GET', 'checkins?incident_id=' + id).catch(() => []) : null,
    load('checkins').catch(() => []), load('programs').catch(() => []), load('agencies').catch(() => []),
    canRead('positions') ? api('GET', 'positions?incident_id=' + id).catch(() => []) : [],
  ]);
  const myReps = reps.filter((r) => r.incident_id === id);
  const myRes = res.filter((r) => r.incident_id === id);
  const stations = checkins || [];
  const onNet = stations.filter((r) => r.status !== 'checked_out').length;
  const closed = inc.status === 'closed';
  const href = (t) => `#/incidents/${id}/${t}`;

  /* status: change it right here */
  const setStatus = async (e) => {
    const status = e.target.value;
    if (status === 'closed' && !confirm('Close this incident? It will leave the Incidents tab; find it again under “Past (closed)”.' +
      (onNet ? `\n\n${onNet} station(s) are still checked in on the net.` : ''))) { e.target.value = inc.status; return; }
    try { await api('PUT', 'incidents/' + id, { status }); delete S.cache.incidents; toast('Status: ' + nice(status)); }
    catch (ex) { toast(ex.message, true); }
    render();
  };
  const statusEl = inc.can_edit ? h('select', { class: 'status-pick c-' + (TONE[inc.status] || 'off'), value: inc.status, 'aria-label': 'Incident status', onchange: setStatus },
    S.schema.entities.incidents.fields.find((f) => f.name === 'status').choices.map((c) => h('option', { value: c }, nice(c)))) : badge(inc.status);

  const fact = (l, v) => h('div', {}, h('div', { class: 'l' }, l), h('div', { class: 'v' }, v || h('span', { class: 'muted' }, '—')));
  const head = [
    h('div', { class: 'toolbar' }, h('a', { href: '#/incidents', class: 'btn no-print' }, '← Incidents'),
      h('h2', {}, lockIcon(inc), isLocked(inc) ? ' ' : '', inc.number ? h('span', { class: 'mono inc-no' }, inc.number, ' ') : null, inc.title),
      canRead('messages') ? h('a', { class: 'btn no-print', href: '#/chat/incident-' + id }, '💬 Chat') : null,
      S.me && closed ? h('a', { class: 'btn primary no-print', href: `/api/incidents/${id}/debrief.pdf`,
        download: '', title: 'Download a PDF packet of everything recorded for this incident' }, '📄 Debrief kit (PDF)') : null,
      ...(inc.can_edit ? [] : myAdminPrograms().map((pid) => {
        const on = (inc.programs || []).includes(pid);
        const name = (progRows.find((p) => p.id === pid) || {}).name || 'my program';
        return h('button', { class: 'no-print', title: 'You are a program admin of ' + name, onclick: async () => {
          const programs = on ? inc.programs.filter((x) => x !== pid) : [...(inc.programs || []), pid];
          try { await api('PUT', 'incidents/' + inc.id, { programs }); delete S.cache.incidents; toast(on ? 'Removed ' + name : 'Assigned to ' + name); render(); }
          catch (e) { toast(e.message, true); }
        } }, on ? '★ Remove ' + name : '★ Assign to ' + name);
      })),
      h('button', { class: 'no-print', onclick: () => window.print() }, 'Print'),
      h('button', { class: inc.can_edit ? 'primary' : '', onclick: () => editRecord('incidents', inc) }, inc.can_edit ? 'Edit' : 'Details')),
    h('div', { class: 'card inc-facts' },
      fact('Status', statusEl), fact('Priority', badge(inc.priority)), fact('Type', nice(inc.kind)), fact('Location', inc.location),
      fact('Commander / Net control', inc.commander), fact('Radio net', inc.radio_net),
      fact(closed ? 'Opened' : 'Open for', closed ? fmtTime(inc.created_at) : h('span', { title: 'Opened ' + fmtTime(inc.created_at) }, duration(inc.created_at))),
      checkins ? fact('On the net', String(onNet)) : null)];

  /* overview */
  const logItems = (rows) => h('ul', { class: 'timeline' }, rows.map((l) => h('li', {},
    h('div', { class: 'when' }, fmtTime(l.created_at), h('br'), l.created_by), h('div', { class: 'body' }, l.body))));
  const logForm = (keep) => {
    if (!canDo('activity', 'create')) return null;
    const entry = h('textarea', { placeholder: 'What happened, who, actions taken…', 'data-keep': keep + id, 'aria-label': 'Log entry' });
    return h('form', { class: 'card-body no-print', onsubmit: async (e) => {
      e.preventDefault();
      if (!entry.value.trim()) return;
      try { await api('POST', 'activity', { incident_id: id, body: entry.value }); entry.value = ''; render(); }
      catch (ex) { toast(ex.message, true); }
    } }, entry, h('div', { style: 'margin-top:8px' }, h('button', { class: 'primary' }, 'Add log entry')));
  };
  const names = (rows, ids) => ((ids || []).length ? h('div', { class: 'chips' }, ids.map((i) => h('span', { class: 'chip' }, refName(rows, i)))) : h('span', { class: 'muted' }, 'None'));
  const overview = () => h('div', { class: 'grid cols-2' },
    h('div', { class: 'grid' },
      h('div', { class: 'card' }, h('h3', {}, 'Description'), h('div', { class: 'card-body' },
        inc.description ? h('p', { class: 'inc-desc' }, inc.description) : h('span', { class: 'muted' }, 'No description yet.'))),
      h('div', { class: 'card' }, h('h3', {}, 'Who is involved'), h('div', { class: 'card-body' }, h('dl', { class: 'kv' },
        h('dt', {}, 'Programs'), h('dd', {}, names(progRows, inc.programs)),
        h('dt', {}, 'Served agencies'), h('dd', {}, names(agRows, inc.agencies)),
        h('dt', {}, 'Who can see it'), h('dd', {}, isLocked(inc) ? '🔒 Assigned programs and served agencies only' : 'Everyone signed in'),
        h('dt', {}, 'Opened by'), h('dd', {}, inc.created_by || '?', ', ', fmtTime(inc.created_at), ' ', originTag(inc)))))),
    h('div', { class: 'grid' }, h('div', { class: 'card' }, h('h3', {}, '🕑 Latest from the log', h('a', { class: 'btn small right no-print', href: href('log') }, `All ${log.length}`)),
      logForm('logq-'), log.length ? logItems(log.slice(0, 5)) : h('div', { class: 'empty' }, canRead('activity') ? 'No log entries yet.' : 'Sign in to view the activity log.'))));

  const logTab = () => h('div', { class: 'card' }, h('h3', {}, '🕑 Activity Log (ICS-214 style)'), logForm('log-'),
    log.length ? logItems(log) : h('div', { class: 'empty' }, canRead('activity') ? 'No log entries yet.' : 'Sign in to view the activity log.'));
  const reportsTab = () => h('div', { class: 'card' }, h('h3', {}, 'Reports',
    S.me && canDo('reports', 'create') ? h('button', { class: 'small right no-print', onclick: () => editRecord('reports', null, { incident_id: id, lat: inc.lat, lon: inc.lon }) }, '+ Report') : null),
  myReps.length ? h('ul', { class: 'items' }, myReps.map((r) => h('li', { onclick: () => viewReport(r) },
    h('div', { class: 't' }, r.title, ' ', badge(r.severity)), h('div', { class: 's' }, [nice(r.kind), r.location, fmtTime(r.created_at), r.created_by].filter(Boolean).join(' · ')))))
    : h('div', { class: 'empty' }, 'No reports linked.'));
  const resourcesTab = () => h('div', { class: 'card' }, h('h3', {}, 'Assigned resources',
    canDo('resources', 'create') ? h('button', { class: 'small right no-print', onclick: () => editRecord('resources', null, { incident_id: id, status: 'assigned' }) }, '+ Resource') : null),
  myRes.length ? h('ul', { class: 'items' }, myRes.map((r) => h('li', { onclick: () => editRecord('resources', r) },
    h('div', { class: 't' }, r.name, ' ', badge(r.status)), h('div', { class: 's' }, [nice(r.kind), r.contact, r.location].filter(Boolean).join(' · ')))))
    : h('div', { class: 'empty' }, 'No resources assigned.'));
  const mapTab = (active) => {
    if (!active) return null;
    const el = h('div', { class: 'map tall' });
    maps.push(() => incidentMap(el, inc, myReps, stations, true, { positions, teams: res }));
    return [el, inc.lat == null ? h('p', { class: 'muted small' }, 'This incident has no location yet.', inc.can_edit ? ' Click Edit to put it on the map.' : '') : null];
  };
  const netTab = (active) => {
    const mapped = new Set(stations.filter((r) => r.lat != null).map((r) => r.callsign)).size;
    const total = new Set(stations.map((r) => r.callsign)).size;
    const el = active && (mapped || inc.lat != null) ? h('div', { class: 'map' }) : null;
    if (el) maps.push(() => incidentMap(el, inc, [], stations, false));
    return [netCard(id, stations, allCheckins), el ? h('div', { class: 'card no-print' }, h('h3', {}, '🗺 Net map',
      h('span', { class: 'muted small' }, `${mapped} of ${total} stations mapped. Pins show the area of the license address unless you edit the station (✎) and move its pin.`)), el) : null];
  };

  const maps = [];
  const tabs = [
    ['overview', 'Overview', overview],
    checkins ? ['net', `📻 Net (${onNet})`, netTab] : null,
    canRead('positions') ? ['deploy', `📌 Deployment (${positions.filter((p) => p.status !== 'closed').length})`,
      (active) => deployPanel({ inc, positions, teams: res, stations, maps }, active)] : null,
    ['log', `Log (${log.length})`, logTab],
    ['reports', `Reports (${myReps.length})`, reportsTab],
    canRead('resources') ? ['resources', `Resources (${myRes.length})`, resourcesTab] : null,
    ['map', '🗺 Map', mapTab],
  ].filter(Boolean);
  const cur = (tabs.find((t) => t[0] === tabName) || tabs[0])[0];
  // Every tab is on the page (hidden) so half-typed entries survive switching tabs, and printing gets them all.
  root.append(...head,
    h('nav', { class: 'tabs no-print', 'aria-label': 'Incident sections' }, tabs.map(([k, label]) =>
      h('a', { href: href(k), class: k === cur ? 'active' : '', 'aria-current': k === cur ? 'page' : null }, label))),
    ...tabs.map(([k, , build]) => h('div', { class: 'tab-panel', hidden: k !== cur }, build(k === cur))));
  for (const m of maps) await m();
}

/* ---------- net log ---------- */
function netCard(incId, rows, allRows) {
  const editable = canDo('checkins', 'create');
  const onNet = rows.filter((r) => r.status !== 'checked_out').sort((a, b) => a.id - b.id);
  const off = rows.filter((r) => r.status === 'checked_out');
  const withTraffic = onNet.filter((r) => r.traffic && r.traffic !== 'none');
  // remember names/assignments from earlier nets so NCS can auto-fill by callsign
  const known = {};
  for (const r of allRows.slice().sort((a, b) => a.id - b.id)) known[r.callsign] = r;

  const logEntry = (text) => api('POST', 'activity', { incident_id: incId, body: text }).catch(() => {});
  const refresh = async (focusCall) => {
    delete S.cache.checkins;
    const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.net-form');
    await render();
    // after a check-in, go back to the callsign box unless NCS already moved on to another field
    if (focusCall && !typing) { const el = document.querySelector('[data-keep="ci-call-' + incId + '"]'); if (el) el.focus(); }
  };
  const upd = async (r, body, logText) => {
    try { await api('PUT', 'checkins/' + r.id, body); if (logText) await logEntry(logText); refresh(); }
    catch (e) { toast(e.message, true); }
  };
  const who = (r) => r.callsign + (r.name ? ` (${r.name})` : '');

  let form = null;
  if (editable) {
    // what was filled in automatically: replaced when the callsign changes, unlike anything typed by hand
    const auto = (S.netAuto = S.netAuto || {})[incId] || (S.netAuto[incId] = {});
    const info = h('div', { class: 'call-info no-print', 'aria-live': 'polite' });
    const hint = S.settings.callsign_lookup === '1' ? 'Enter a callsign to look up the name and home area.' : '';
    info.textContent = hint;
    const fill = (el, k, v) => { if (!el.value || el.value === auto[k]) { el.value = v || ''; auto[k] = el.value; } };
    const showInfo = (d) => {
      if (!d) info.textContent = hint;
      else if (d.error) info.textContent = d.error;
      else if (!d.found) info.replaceChildren(d.call, ' isn’t in the license records. You can still check it in. ', qrzLink(d.call, 'Try QRZ ↗'));
      else info.replaceChildren(h('b', {}, d.call, ' · ', d.name), [d.qth, d.grid, d.class, d.expires && 'expires ' + d.expires].filter(Boolean).map((x) => ' · ' + x).join(''), ' ', qrzLink(d.call, 'QRZ ↗'));
    };
    let timer = null;
    let shown = null;
    const onCall = () => {
      const pos = call.selectionStart;
      call.value = call.value.toUpperCase();
      try { call.setSelectionRange(pos, pos); } catch { /* not focused */ }
      const cs = call.value.trim();
      if (cs === shown) return;
      shown = cs;
      const k = known[cs] || {};
      fill(name, 'name', k.name); fill(qth, 'qth', k.qth); fill(asg, 'asg', k.assignment);
      clearTimeout(timer);
      showInfo(null);
      if (!looksLikeCall(cs)) return;
      timer = setTimeout(async () => { // wait for a pause in typing, so K4AB isn't looked up on the way to K4ABC
        const d = await lookupCall(cs);
        if (call.value.trim() !== cs) return;
        showInfo(d);
        if (d && d.found) { if (!k.name) fill(name, 'name', d.name); if (!k.qth) fill(qth, 'qth', d.qth); }
      }, CALLBOOK.has(cs) ? 0 : 450);
    };
    const call = h('input', { placeholder: 'Callsign *', class: 'mono', autocomplete: 'off', list: 'ci-calls-' + incId,
      'data-keep': 'ci-call-' + incId, 'aria-label': 'Callsign', oninput: onCall });
    const name = h('input', { placeholder: 'Name', 'data-keep': 'ci-name-' + incId, 'aria-label': 'Name' });
    const qth = h('input', { placeholder: 'Home (city, state)', 'data-keep': 'ci-qth-' + incId, 'aria-label': 'Home city and state' });
    const asg = h('input', { placeholder: 'Location / assignment', 'data-keep': 'ci-asg-' + incId, 'aria-label': 'Location or assignment' });
    const traf = h('select', { 'data-keep': 'ci-traf-' + incId, 'aria-label': 'Traffic', title: 'Traffic to pass' },
      ['none', 'routine', 'priority', 'emergency'].map((t) => h('option', { value: t }, t === 'none' ? 'No traffic' : nice(t) + ' traffic')));
    form = h('form', { class: 'net-form no-print', onsubmit: async (e) => {
      e.preventDefault();
      const cs = call.value.trim().toUpperCase();
      if (!cs) return call.focus();
      if (onNet.some((r) => r.callsign === cs)) { toast(cs + ' is already on the net', true); return; }
      // snapshot + clear immediately so NCS can type the next station while this one saves
      const v = { callsign: cs, name: name.value.trim(), qth: qth.value.trim(), assignment: asg.value.trim(), traffic: traf.value };
      call.value = name.value = qth.value = asg.value = ''; traf.value = 'none';
      shown = null; clearTimeout(timer); showInfo(null);
      call.focus();
      // where they are: from their last check-in, else the license records (added afterwards if slow to answer)
      const k = known[cs];
      const have = { ...v, ...(k && k.lat != null ? { lat: k.lat, lon: k.lon, grid: k.grid } : {}) };
      const looking = lookupCall(cs);
      const quick = await Promise.race([looking, new Promise((r) => { setTimeout(r, 250); })]);
      Object.assign(have, stationFill(quick, have));
      try {
        const saved = await api('POST', 'checkins', { incident_id: incId, ...have });
        await logEntry(`${who(have)} checked in` +
          (v.assignment ? ' — ' + v.assignment : '') + (v.traffic !== 'none' ? ` — has ${v.traffic} traffic` : ''));
        refresh(true);
        if (!quick) looking.then((d) => {
          const more = stationFill(d, saved);
          if (Object.keys(more).length) api('PUT', 'checkins/' + saved.id, more).then(() => refresh()).catch(() => {});
        });
      } catch (ex) {
        toast(ex.message, true);
        if (!call.value) { call.value = v.callsign; name.value = v.name; qth.value = v.qth; asg.value = v.assignment; traf.value = v.traffic; }
      }
    } },
    call, name, qth, asg, traf, h('button', { class: 'primary' }, '＋ Check in'),
    h('datalist', { id: 'ci-calls-' + incId }, Object.values(known).map((k) => h('option', { value: k.callsign }, k.name || ''))));
    form = [form, info];
  }

  const statusCell = (r) => r.can_edit && r.status !== 'checked_out'
    ? h('select', { class: 'mini', value: r.status, onchange: (e) => upd(r, { status: e.target.value }, `${who(r)} now ${nice(e.target.value)}`) },
      ['checked_in', 'standby', 'assigned'].map((s) => h('option', { value: s }, nice(s))))
    : badge(r.status);
  const trafficCell = (r) => r.can_edit && r.status !== 'checked_out'
    ? h('select', { class: 'mini traffic-' + (r.traffic || 'none'), value: r.traffic || 'none', onchange: (e) => {
      const t = e.target.value;
      upd(r, { traffic: t }, t === 'none' ? `${r.callsign} traffic passed` : `${who(r)} has ${t} traffic`);
    } }, ['none', 'routine', 'priority', 'emergency'].map((t) => h('option', { value: t }, t === 'none' ? '—' : nice(t))))
    : (r.traffic && r.traffic !== 'none' ? badge(r.traffic) : '—');
  const actions = (r) => !editable ? null : !r.can_edit ? h('td', { class: 'no-print muted small', title: 'Only the operator who logged it, net control or a program admin can change it' }, '🔒') : h('td', { class: 'no-print', style: 'white-space:nowrap' },
    r.status !== 'checked_out'
      ? h('button', { class: 'small', title: 'Check out', onclick: () => upd(r, { status: 'checked_out', checked_out_at: new Date().toISOString() }, `${who(r)} checked out`) }, 'Check out')
      : h('button', { class: 'small', title: 'Check this station back in', onclick: async () => {
        if (onNet.some((x) => x.callsign === r.callsign)) return toast(r.callsign + ' is already on the net', true);
        try {
          await api('POST', 'checkins', { incident_id: incId, callsign: r.callsign, name: r.name, assignment: r.assignment, qth: r.qth, grid: r.grid, lat: r.lat, lon: r.lon });
          await logEntry(`${who(r)} checked back in`); refresh();
        } catch (e) { toast(e.message, true); }
      } }, 'Re-check in'),
    ' ', h('button', { class: 'small ghost', title: 'Edit details or move the map pin', 'aria-label': 'Edit ' + r.callsign, onclick: () => editRecord('checkins', r) }, '✎'));

  // stations logged by hand, before lookups existed, or while offline
  const missing = editable && S.settings.callsign_lookup === '1' ? rows.filter((r) => r.can_edit && looksLikeCall(r.callsign) && (r.lat == null || !r.name || !r.qth)) : [];
  const fillMissing = async (e) => {
    const btn = e.target;
    btn.disabled = true;
    let n = 0;
    let err = null;
    for (const r of missing) {
      const d = await lookupCall(r.callsign);
      if (d && d.error) err = d.error;
      const more = stationFill(d, r);
      if (Object.keys(more).length) { try { await api('PUT', 'checkins/' + r.id, more); n++; } catch (ex) { err = ex.message; } }
    }
    toast(n ? `Filled in ${n} station${n === 1 ? '' : 's'}` : err || 'Nothing more found', !n && !!err);
    refresh();
  };
  const mine = onNet.filter((r) => r.can_edit);
  const endNet = async () => {
    if (!confirm(`Close the net and check out ${mine.length} station${mine.length === 1 ? '' : 's'}?`)) return;
    const t = new Date().toISOString();
    try {
      for (const r of mine) await api('PUT', 'checkins/' + r.id, { status: 'checked_out', checked_out_at: t });
      await logEntry(`Net closed. ${mine.length} station${mine.length === 1 ? '' : 's'} checked out.`);
    } catch (e) { toast(e.message, true); }
    refresh();
  };

  const row = (r, i) => h('tr', { class: [r.status === 'checked_out' ? 'out' : '', r.status !== 'checked_out' && r.traffic && r.traffic !== 'none' ? 'has-' + r.traffic : ''].join(' ') },
    h('td', { class: 'muted mono' }, i == null ? '' : i + 1),
    h('td', { class: 'mono', style: 'font-weight:700' }, looksLikeCall(r.callsign) ? qrzLink(r.callsign, r.callsign) : r.callsign),
    h('td', {}, r.name || ''),
    h('td', {}, r.qth || '', r.grid ? h('div', { class: 'muted mono small' }, r.grid) : null),
    h('td', {}, r.assignment || '', r.notes ? h('div', { class: 'muted', style: 'font-size:12px' }, r.notes) : null),
    h('td', {}, statusCell(r)),
    h('td', {}, trafficCell(r)),
    h('td', { class: 'mono muted' }, fmtTime(r.created_at, false)),
    h('td', { class: 'mono muted' }, r.status === 'checked_out'
      ? fmtTime(r.checked_out_at || r.updated_at, false) + ' (' + duration(r.created_at, r.checked_out_at || r.updated_at) + ')'
      : duration(r.created_at)),
    actions(r));

  return h('div', { class: 'card' },
    h('h3', {}, '📻 Net check-ins',
      h('span', { class: 'muted', style: 'font-weight:500;font-size:13px' },
        ` ${onNet.length} on net` + (withTraffic.length ? ` · ${withTraffic.length} with traffic` : '') + (off.length ? ` · ${off.length} checked out` : '')),
      h('span', { class: 'right btn-row no-print', style: 'margin:0 0 0 auto' },
        missing.length ? h('button', { class: 'small', title: 'Look up missing names, home areas and map locations', onclick: fillMissing }, `🔎 Fill in ${missing.length} missing`) : null,
        mine.length ? h('button', { class: 'small', onclick: endNet }, 'Close net') : null)),
    form,
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'data net-table' },
      h('thead', {}, h('tr', {}, ['#', 'Callsign', 'Name', 'Home', 'Location / Assignment', 'Status', 'Traffic', 'In', 'Out / On net'].map((t) => h('th', {}, t)),
        editable ? h('th', { class: 'no-print' }, '') : null)),
      h('tbody', {}, onNet.map((r, i) => row(r, i)), off.map((r) => row(r, null)))))
      : h('div', { class: 'empty' }, editable ? 'No stations checked in yet. Enter a callsign above and press Enter.' : 'No stations checked in yet.'));
}
