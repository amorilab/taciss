/* TACISS deployment board (#/incidents/<id>/deploy): positions on the incident's map, and who is assigned to each. */
'use strict';

const POSITION_ICONS = { command_post: '⭐', net_control: '📻', staging: '🅿', checkpoint: '🚩', observation: '👁', traffic_control: '🚦',
  shelter: '🏠', medical: '⛑', search_area: '🔎', supply: '📦', repeater: '📡', other: '📍' };
const POSITION_STATUS = ['on_station', 'en_route', 'planned', 'closed']; // order on the board
const positionIcon = (p) => POSITION_ICONS[p.kind] || '📍';
const isStaffed = (p) => (p.people || []).length > 0 || (p.teams || []).length > 0;
const needsPeople = (p) => p.status !== 'closed' && !isStaffed(p);
// who may place positions: server admins, and program admins of a program assigned to the incident
const canPlace = (inc) => can('admin') || (inc.programs || []).some((p) => myAdminPrograms().includes(p));
const assigned = (p, teams) => [...(p.people || []).map((x) => x.label), ...(p.teams || []).map((t) => refName(teams, t))];

function positionLayer(rows, teams, onMove) {
  const g = L.layerGroup();
  g.pins = {};
  for (const p of rows) {
    if (p.lat == null || p.lon == null) continue;
    const movable = !!onMove && p.can_edit;
    const pin = L.marker([p.lat, p.lon], { draggable: movable, zIndexOffset: 300, title: p.name, icon: L.divIcon({
      className: 'pos-pin c-' + (TONE[p.status] || 'off') + (needsPeople(p) ? ' empty-pos' : ''), html: `<span>${positionIcon(p)}</span>`, iconSize: [34, 34], iconAnchor: [17, 17] }) });
    const who = assigned(p, teams);
    pin.bindTooltip(h('span', {}, p.name), { permanent: true, direction: 'bottom', offset: [0, 14], className: 'station-lbl' });
    pin.bindPopup(() => h('div', {}, h('b', {}, p.name), h('div', {}, nice(p.kind), ' · ', nice(p.status)),
      h('div', {}, who.length ? who.join(', ') : 'Nobody assigned yet'), p.location ? h('div', {}, '📍 ', p.location) : null,
      p.radio ? h('div', { class: 'mono' }, p.radio) : null));
    if (movable) {
      pin.on('dragstart', () => { S.formDirty = true; }); // hold live updates while a pin is being dragged
      pin.on('dragend', () => { S.formDirty = false; onMove(p, pin.getLatLng()); });
    }
    g.pins[p.id] = pin.addTo(g);
  }
  return g;
}

/* The tab. ctx: { inc, positions, teams (resources), stations (net check-ins), maps } */
function deployPanel(ctx, active) {
  const { inc, positions, teams } = ctx;
  const place = canPlace(inc);
  const open = positions.filter((p) => p.status !== 'closed');
  const gaps = open.filter(needsPeople).length;
  let map = null;
  let layer = null;

  const save = async (p, body, msg) => {
    try { await api('PUT', 'positions/' + p.id, body); if (msg) toast(msg); }
    catch (e) { toast(e.message, true); }
    render();
  };
  const show = (p) => {
    const pin = layer && layer.pins[p.id];
    if (!pin) return;
    map.getContainer().scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    map.setView(pin.getLatLng(), Math.max(map.getZoom(), 14));
    pin.openPopup();
  };

  const card = (p) => h('div', { class: 'pos-card' + (needsPeople(p) ? ' empty-pos' : '') },
    h('div', { class: 'pos-head' }, h('span', { class: 'pos-ico' }, positionIcon(p)),
      h('div', { class: 'pos-name' }, h('b', {}, p.name), h('div', { class: 'muted small' }, [nice(p.kind), p.location].filter(Boolean).join(' · '))),
      p.can_edit ? h('select', { class: 'status-pick no-print c-' + (TONE[p.status] || 'off'), value: p.status, 'aria-label': 'Status of ' + p.name,
        onchange: (e) => save(p, { status: e.target.value }, `${p.name}: ${nice(e.target.value)}`) },
      S.schema.entities.positions.fields.find((f) => f.name === 'status').choices.map((c) => h('option', { value: c }, nice(c)))) : badge(p.status)),
    isStaffed(p) ? h('div', { class: 'chips' },
      p.people.map((x) => h('span', { class: 'chip' + (S.me && x.user === S.me.username ? ' chip-admin' : '') }, '👤 ', x.label)),
      p.teams.map((t) => h('span', { class: 'chip' }, '👥 ', refName(teams, t))))
      : p.status !== 'closed' ? h('div', { class: 'warn-text small' }, 'Nobody assigned yet') : null,
    p.radio || p.report_time ? h('div', { class: 'small' }, [p.radio && '📻 ' + p.radio, p.report_time && '🕑 Report at ' + p.report_time].filter(Boolean).join('  ·  ')) : null,
    p.notes ? h('div', { class: 'pos-notes' }, p.notes) : null,
    h('div', { class: 'btn-row no-print' },
      p.can_edit ? h('button', { class: 'small', onclick: () => positionForm(ctx, p) }, isStaffed(p) ? '✎ Edit' : '👤 Assign') : null,
      p.lat != null ? h('button', { class: 'small ghost', onclick: () => show(p) }, 'Show on map') : h('span', { class: 'muted small' }, 'Not on the map yet')));

  const board = h('div', { class: 'card pos-board' },
    h('h3', {}, 'Assignments', h('span', { class: 'muted small right' }, `${open.length} open · ${open.length - gaps} staffed` + (gaps ? ` · ${gaps} need people` : ''))),
    positions.length ? POSITION_STATUS.map((st) => {
      const rows = positions.filter((p) => (p.status || 'planned') === st).sort((a, b) => needsPeople(b) - needsPeople(a) || a.name.localeCompare(b.name));
      return rows.length ? [h('h4', { class: 'pos-group' }, nice(st), ` (${rows.length})`), rows.map(card)] : null;
    }) : h('div', { class: 'empty' }, place ? 'No positions yet. Press “Place a position”, then click the map.' : 'No positions have been placed yet.'));

  // placing mode is remembered, so a live update from someone else doesn't cancel it
  const btn = place ? h('button', { class: 'small primary right no-print', onclick: () => { S.placing = S.placing === inc.id ? null : inc.id; mode(); } }) : null;
  const tip = h('span', { class: 'hint' });
  const el = active ? h('div', { class: 'map deploy-map no-print' }) : null;
  const mode = () => {
    const on = place && S.placing === inc.id;
    if (btn) btn.textContent = on ? 'Cancel' : '＋ Place a position';
    tip.textContent = on ? 'Click the map where the position goes.' : place && positions.length ? 'Drag a pin to move it.' : '';
    if (el) el.classList.toggle('placing', on);
  };
  mode();

  if (el) {
    ctx.maps.push(() => {
      const key = 'deploy' + inc.id;
      const first = !S.mapState[key];
      map = makeMap(el, key);
      const pts = [inc, ...positions].filter((r) => r.lat != null && r.lon != null).map((r) => [r.lat, r.lon]);
      if (first && pts.length) { // frame everything once, then leave the map where the user puts it
        const fit = () => { if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 15, animate: false }); else map.setView(pts[0], 13, { animate: false }); };
        fit();
        map.once('resize', fit); // the map has no size until the page is shown
      }
      if (inc.lat != null) {
        L.marker([inc.lat, inc.lon], { interactive: false, icon: L.divIcon({ className: 'pick-pin', html: '📍', iconSize: [28, 28], iconAnchor: [14, 26] }) }).addTo(map);
      }
      layer = positionLayer(positions, teams, place ? (p, at) => save(p, { lat: at.lat, lon: at.lng }, p.name + ' moved') : null).addTo(map);
      // labels are centered by their width, which isn't known until the page is shown
      map.once('resize', () => Object.values(layer.pins).forEach((x) => x.getTooltip().update()));
      L.control.layers(null, { 'Positions': layer, 'Net stations': stationLayer(ctx.stations) }, { collapsed: true }).addTo(map);
      map.on('click', (e) => {
        if (!place || S.placing !== inc.id) return;
        S.placing = null;
        mode();
        const at = e.latlng.wrap();
        positionForm(ctx, null, { lat: +at.lat.toFixed(5), lon: +at.lng.toFixed(5) });
      });
    });
  }
  return h('div', { class: 'deploy' },
    h('div', { class: 'card no-print' }, h('h3', {}, '📌 Deployment map', tip, btn), el), board);
}

/* Add or edit a position, and choose who goes there */
async function positionForm(ctx, p, at = {}) {
  const { inc, positions, teams, stations } = ctx;
  const data = p || { kind: 'checkpoint', status: 'planned', people: [], teams: [], ...at };
  let users = [];
  try { users = await api('GET', `incidents/${inc.id}/people`); } catch (e) { toast(e.message, true); }

  // one checklist: people with accounts, stations on the net without one, and anyone else already assigned here
  const same = (a, b) => (a.user || b.user ? a.user === b.user : a.label === b.label);
  const elsewhere = (x) => positions.filter((o) => (!p || o.id !== p.id) && o.status !== 'closed' && o.people.some((y) => same(x, y))).map((o) => o.name).join(', ');
  const choices = users.map((u) => ({ user: u.user, label: u.label, warn: u.sees ? '' : 'can’t open this restricted incident' }));
  const calls = new Set(users.map((u) => u.label.split(' ')[0].toUpperCase()));
  for (const s of stations) {
    if (s.status === 'checked_out' || calls.has(s.callsign.toUpperCase())) continue;
    calls.add(s.callsign.toUpperCase());
    choices.push({ label: [s.callsign, s.name].filter(Boolean).join(' ').slice(0, 100), warn: 'on the net' });
  }
  for (const x of data.people) if (!choices.some((c) => same(c, x))) choices.push({ ...x, warn: '' });
  const people = pickList('people', choices.map((c, i) => ({ id: i, label: c.label,
    sub: [c.warn, elsewhere(c) && 'at ' + elsewhere(c)].filter(Boolean).join(' · ') })),
  choices.map((c, i) => (data.people.some((x) => same(c, x)) ? i : -1)).filter((i) => i >= 0), false, 'No users to choose yet.');
  // resources working another incident can't be picked
  const teamRows = teams.filter((t) => data.teams.includes(t.id) || (t.status !== 'out_of_service' && (!t.incident_id || t.incident_id === inc.id)));

  const F = Object.fromEntries(S.schema.entities.positions.fields.map((f) => [f.name, f]));
  const field = (n, o = {}) => h('label', { class: o.full ? 'full' : '' }, F[n].label + (F[n].required ? ' *' : ''), fieldInput(F[n], data[n], {}, false, o.ph));
  const err = h('div', { class: 'err' });
  const form = h('form', { class: 'grid-form', onsubmit: (e) => { e.preventDefault(); save(); } },
    field('name', { full: true, ph: 'e.g. Checkpoint 3, Main St bridge' }), field('kind'), field('status'),
    h('h4', { class: 'full form-section' }, 'Who is assigned?'),
    h('div', { class: 'field' }, 'People', people),
    h('div', { class: 'field' }, 'Teams and equipment', pickList('teams', teamRows.map((t) => ({ id: t.id, label: t.name, sub: nice(t.kind) })), data.teams, false,
      'No teams yet. Add them in Resources.')),
    h('label', { class: 'full' }, 'Someone not in TACISS', h('input', { name: 'extra', placeholder: 'Names or callsigns, separated by commas' })),
    h('h4', { class: 'full form-section' }, 'Where, and what should they know?'),
    field('location', { full: true, ph: 'Address or landmark' }), field('lat'), field('lon'));
  form.append(locationPicker(form, true, true), field('radio', { ph: 'e.g. 146.520 simplex' }), field('report_time', { ph: 'e.g. 0700' }),
    field('notes', { full: true, ph: 'What to do, who to report to, safety notes…' }));

  async function save() {
    const v = (n) => form.elements[n].value;
    const body = Object.fromEntries(['name', 'kind', 'status', 'location', 'lat', 'lon', 'radio', 'report_time', 'notes'].map((n) => [n, v(n)]));
    body.people = [...pickValue(people).map((i) => ({ user: choices[i].user, label: choices[i].label })),
      ...v('extra').split(',').map((s) => s.trim()).filter(Boolean).map((label) => ({ label }))];
    body.teams = pickValue(form.querySelector('[data-pick=teams]'));
    try {
      if (p) await api('PUT', 'positions/' + p.id, body);
      else await api('POST', 'positions', { ...body, incident_id: inc.id });
      close(); toast('Position saved'); render();
    } catch (e) { err.textContent = e.message; }
  }
  async function del() {
    if (!confirm(`Delete the position “${p.name}”? This cannot be undone.`)) return;
    try { await api('DELETE', 'positions/' + p.id); close(); toast('Position deleted'); render(); }
    catch (e) { err.textContent = e.message; }
  }
  const close = modal(p ? 'Edit position' : 'New position', [form, err], [
    p && p.can_delete ? h('button', { class: 'danger left', onclick: del }, 'Delete') : null,
    h('button', { onclick: () => close() }, 'Cancel'), h('button', { class: 'primary', onclick: save }, 'Save')].filter(Boolean));
}

/* Dashboard: where I've been assigned */
async function myAssignmentsCard(incidents) {
  if (!S.me) return null;
  const rows = await load('positions').catch(() => []);
  const mine = rows.filter((p) => p.status !== 'closed' && p.people.some((x) => x.user === S.me.username))
    .map((p) => [p, incidents.find((i) => i.id === p.incident_id)]).filter(([, i]) => i && i.status !== 'closed');
  if (!mine.length) return null;
  return h('div', { class: 'card serving' }, h('h3', {}, '📌 Your assignment' + (mine.length > 1 ? 's' : '')),
    h('ul', { class: 'items' }, mine.map(([p, i]) => h('li', { onclick: () => { location.hash = `#/incidents/${i.id}/deploy`; } },
      h('div', { class: 't' }, positionIcon(p), ' ', p.name, ' ', badge(p.status)),
      h('div', { class: 's' }, [recLabel(i), p.location, p.report_time && 'report at ' + p.report_time, p.radio].filter(Boolean).join(' · ')),
      p.notes ? h('div', { class: 'pos-notes' }, p.notes) : null))));
}
