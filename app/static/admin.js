/* TACISS admin: one section at a time (#/admin/<section>), picked from the menu on the left. */
'use strict';

/* Settings by section. Each field: [key, label, options]
   options: type 'onoff' | 'secret' | 'lines', hint, full (full width) */
const ADMIN_SETTINGS = {
  general: { icon: '⚙', label: 'General', intro: 'The name shown at the top of every page and on the sign-in page, and help with net logging.', fields: [
    ['site_name', 'Site name'], ['org_name', 'Organization / subtitle'],
    ['callsign_lookup', 'Callsign lookup for net check-ins', { type: 'onoff', hint: 'Sends each callsign to HamDB or callook.info to get the name and home area from public license records.' }]] },
  map: { icon: '🗺', label: 'Map', intro: 'Where maps open, and where the base map comes from.', fields: [
    ['map_lat', 'Map center latitude'], ['map_lon', 'Map center longitude'], ['map_zoom', 'Map zoom', { hint: 'Higher is closer in. 7 fits a state.' }],
    ['tile_url', 'Map tile URL', { full: true, hint: 'Point this at a local tile server for offline maps.' }],
    ['tile_attribution', 'Tile attribution', { full: true }]] },
  weather: { icon: '⛅', label: 'Weather', intro: 'National Weather Service alerts, radar and forecasts.', fields: [
    ['wx_enabled', 'NWS weather', { type: 'onoff' }], ['wx_states', 'Alert states', { hint: 'e.g. TN or TN,KY' }],
    ['wx_offices', 'NWS offices for radar and products', { hint: 'e.g. MRX,OHX,MEG' }],
    ['wx_contact', 'Contact email sent to the NWS', { hint: 'Recommended. The NWS asks for it.' }]] },
  situation: { icon: '🌪', label: 'Situation Awareness', intro: 'Live feeds, cameras and links on the Situation Awareness page.', fields: [
    ['feeds_enabled', 'Live feeds', { type: 'onoff' }], ['lsr_hours', 'Hours of storm reports to show', { hint: '1 to 168' }],
    ['feeds_bbox', 'Spotter Network area', { hint: 'south,west,north,east' }],
    ['nws_report_email', 'NWS spotter-report email', { hint: 'Your NWS office’s address' }],
    ['cams_nps', 'Smoky Mountains park cameras', { type: 'onoff', hint: 'National Park Service. No key needed.' }],
    ['cams_usgs', 'USGS river cameras', { type: 'onoff', hint: 'In and near the Spotter Network area. No key needed.' }],
    ['cams_ky', 'Kentucky traffic cameras', { type: 'onoff', hint: 'Near the state line. No key needed.' }],
    ['windy_api_key', 'Windy.com webcams API key', { type: 'secret', hint: 'Free from api.windy.com' }],
    ['tdot_api_key', 'TDOT SmartWay camera API key', { type: 'secret', hint: 'Request it from TDOT' }],
    ['nws_report_links', 'Report-to-NWS links', { type: 'lines' }], ['outage_links', 'Outage map links', { type: 'lines' }]] },
  audio: { icon: '🎧', label: 'Live audio', intro: 'A 🎧 card on the dashboard lets signed-in users listen to a radio system. It stays off until someone presses Listen.', fields: [
    ['audio_name', 'Name on the card', { hint: 'e.g. TAC System' }],
    ['audio_url', 'Stream address', { full: true, hint: 'A direct MP3 or AAC stream, e.g. http://icecast.example.org:8000/tacs.mp3. TACISS relays it, and only admins see this address.' }]] },
  aprs: { icon: '📍', label: 'APRS', intro: 'The APRS tab.', fields: [
    ['aprs_enabled', 'APRS live feed', { type: 'onoff' }], ['aprs_tx_enabled', 'Let users send to APRS', { type: 'onoff' }],
    ['aprs_range_km', 'Radius around the map center (km)'], ['aprs_server', 'APRS-IS server', { hint: 'host:port' }],
    ['aprsfi_api_key', 'aprs.fi API key', { type: 'secret', hint: 'Free: aprs.fi → Account' }],
    ['aprs_filter_extra', 'Extra APRS-IS filter', { hint: 'Advanced' }]] },
  meshcore: { icon: '📶', label: 'MeshCore', intro: 'The MeshCore tab.', fields: [
    ['meshcore_enabled', 'MeshCore tab', { type: 'onoff' }], ['meshcore_days', 'Hide nodes not heard in this many days'],
    ['meshcore_bbox', 'Area', { hint: 'south,west,north,east' }],
    ['meshcore_regions', 'Observer area codes', { hint: 'e.g. BNA,TYS,CHA,MEM' }],
    ['meshcore_channels', 'Only these public channels', { full: true, hint: 'e.g. #weather,#wx,Public. Blank shows all.' }],
    ['meshcore_analyzer_url', 'Analyzer URL (CoreScope)', { hint: 'e.g. https://analyzer.example.org' }],
    ['meshcore_embed_url', 'Web analyzer shown in the tab', { hint: 'Must be https' }],
    ['meshcore_map_url', 'Node map API', { full: true, hint: 'Advanced' }], ['meshcore_links', 'Links', { type: 'lines' }]] },
};

/* A form for some settings. Sends only the ones that were changed. */
function settingsForm(fields) {
  const start = Object.fromEntries(fields.map(([k]) => [k, S.settings[k] || '']));
  const btn = h('button', { class: 'primary' }, 'Save');
  const err = h('div', { class: 'err full' });
  const form = h('form', { class: 'grid-form card-body', oninput: () => { S.formDirty = true; }, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const now = Object.fromEntries(fields.map(([k]) => [k, form.elements[k].value]));
    const body = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== start[k]));
    if (!Object.keys(body).length) { S.formDirty = false; toast('Nothing to save'); return; }
    btn.disabled = true;
    try { S.settings = await api('PUT', 'settings', body); toast('Settings saved'); render(); }
    catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  } }, fields.map(([k, label, o = {}]) => h('label', { class: o.full || o.type === 'lines' ? 'full' : '' }, label,
    o.type === 'onoff' ? h('select', { name: k, value: start[k] }, h('option', { value: '1' }, 'On'), h('option', { value: '0' }, 'Off'))
      : o.type === 'lines' ? h('textarea', { name: k, value: start[k], rows: 5, class: 'mono small' })
        : h('input', { name: k, value: start[k], type: o.type === 'secret' ? 'password' : 'text', autocomplete: 'off',
          placeholder: o.type === 'secret' ? 'not set' : '' }),
    o.hint || o.type === 'lines' ? h('span', { class: 'hint' }, o.hint || 'One per line: Name|https://…') : null)),
  err, h('div', { class: 'full' }, btn));
  return form;
}

/* Add, edit or approve (a pending request) a user */
function userModal(u, progRows, agRows) {
  const opts = (rows) => rows.map((r) => ({ id: r.id, label: r.name, sub: r.kind }));
  const pending = !!u && u.pending;
  const f = h('form', { class: 'grid-form', onsubmit: (e) => { e.preventDefault(); save(); } },
    h('label', {}, 'Username', h('input', { name: 'username', value: u ? u.username : '', disabled: !!u, required: true })),
    h('label', {}, 'Display name', h('input', { name: 'display_name', value: u ? u.display_name || '' : '' })),
    h('label', {}, 'Callsign', h('input', { name: 'callsign', value: u ? u.callsign || '' : '' })),
    h('label', {}, 'Email', h('input', { name: 'email', type: 'email', maxlength: 200, value: u ? u.email : '' })),
    h('label', {}, 'Role', h('select', { name: 'role', value: u ? u.role : 'viewer' }, S.schema.roles.map((r) => h('option', { value: r }, r)))),
    pending ? null : h('label', {}, u ? 'New password (leave blank to keep)' : 'Password (10+ chars)', h('input', { name: 'password', type: 'password', autocomplete: 'new-password' })),
    u && !pending ? h('label', {}, 'Active', h('select', { name: 'active', value: u.active ? '1' : '0' }, h('option', { value: '1' }, 'Active'), h('option', { value: '0' }, 'Disabled'))) : null,
    pending && u.signup_note ? h('div', { class: 'full' }, h('b', {}, 'Their note: '), h('span', { style: 'white-space:pre-wrap' }, u.signup_note)) : null,
    h('div', { class: 'field' }, 'Programs', pickList('programs', opts(progRows), u ? u.programs : [], false, 'No programs yet.')),
    h('div', { class: 'field' }, 'Served agency', pickList('agencies', opts(agRows), u ? u.agencies : [], false, 'No agencies yet.')),
    h('div', { class: 'field full' }, '★ Program admin for', pickList('program_admin', opts(progRows), u ? u.program_admin : [], false, 'No programs yet.'),
      h('span', { class: 'hint' }, 'A program admin can edit that program, its incidents and their reports and check-ins, and manage who is in the program. Ticking one here also adds them to the program.')),
    h('div', { class: 'full hint' }, 'Who can change what: anyone can edit what they submitted; program admins can edit everything in their program; ',
      'server admins (role “admin”) can edit everything, and are the only ones who create programs and agencies. ',
      'Program members and agency users can see restricted incidents assigned to their program or serving their agency. Use role “viewer” for agency staff who should only watch.'));
  const err = h('div', { class: 'err' });
  async function save() {
    const b = { email: f.elements.email.value, display_name: f.elements.display_name.value, callsign: f.elements.callsign.value, role: f.elements.role.value,
      programs: pickValue(f.querySelector('[data-pick=programs]')), agencies: pickValue(f.querySelector('[data-pick=agencies]')),
      program_admin: pickValue(f.querySelector('[data-pick=program_admin]')) };
    b.programs = [...new Set([...b.programs, ...b.program_admin])];  // a program admin is also a member
    if (!pending && f.elements.password.value) b.password = f.elements.password.value;
    try {
      if (u) { b.active = pending || f.elements.active.value === '1'; await api('PUT', 'users/' + u.id, b); }
      else { b.username = f.elements.username.value; await api('POST', 'users', b); }
      close(); toast(pending ? `${u.username} approved` : 'User saved');
      if (pending) await refreshMe();
      render();
    } catch (e) { err.textContent = e.message; }
  }
  const close = modal(pending ? 'Approve account' : u ? 'Edit user' : 'New user', [f, err], [
    u ? h('button', { class: 'danger left', onclick: () => removeUser(u, close) }, pending ? 'Reject' : 'Delete') : null,
    h('button', { onclick: () => close() }, 'Cancel'),
    h('button', { class: 'primary', onclick: save }, pending ? 'Approve' : 'Save'),
  ]);
}

async function removeUser(u, done) {
  if (!confirm(u.pending ? `Reject the request from ${u.username}? It will be deleted.` : 'Delete user ' + u.username + '?')) return;
  try {
    await api('DELETE', 'users/' + u.id);
    if (done) done();
    toast(u.pending ? 'Request rejected' : 'User deleted');
    if (u.pending) await refreshMe();
    render();
  } catch (e) { toast(e.message, true); }
}

/* Search box over table rows */
function rowFilter(keep, placeholder, tbody) {
  const q = h('input', { type: 'search', placeholder, 'data-keep': keep, oninput: () => {
    const t = q.value.trim().toLowerCase();
    for (const tr of tbody.children) tr.hidden = !!t && !tr.textContent.toLowerCase().includes(t);
  } });
  return h('div', { class: 'card-body' }, q);
}

const adminTable = (heads, tbody) => h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
  h('thead', {}, h('tr', {}, heads.map((t) => h('th', {}, t)))), tbody));

const mailLink = (u) => (u.email ? h('div', { class: 'small' }, h('a', { href: 'mailto:' + u.email, onclick: (e) => e.stopPropagation() }, u.email)) : null);

async function adminUsers() {
  const [all, progRows, agRows] = await Promise.all([api('GET', 'users'), load('programs').catch(() => []), load('agencies').catch(() => [])]);
  const edit = (u) => userModal(u, progRows, agRows);
  const pending = all.filter((u) => u.pending);
  const users = all.filter((u) => !u.pending);
  const requests = pending.length ? h('div', { class: 'card' }, h('h3', {}, `👤 Account requests (${pending.length})`),
    pending.map((u) => h('div', { class: 'request' },
      h('div', {}, h('b', {}, u.display_name || u.username), u.callsign ? [' · ', h('span', { class: 'mono' }, u.callsign)] : null,
        h('div', { class: 'muted small' }, 'Username ', u.username, ' · asked ', ago(u.created_at)),
        mailLink(u),
        u.signup_note ? h('div', { class: 'note' }, u.signup_note) : null),
      h('button', { class: 'danger', onclick: () => removeUser(u) }, 'Reject'),
      h('button', { class: 'primary', onclick: () => edit(u) }, 'Review & approve')))) : null;
  const tbody = h('tbody', {}, users.map((u) => h('tr', { class: 'click', onclick: () => edit(u) },
    h('td', {}, u.username, h('div', { class: 'muted' }, u.display_name || ''), mailLink(u)), h('td', { class: 'mono' }, u.callsign || ''), h('td', {}, u.role),
    h('td', {}, refNames(progRows, u.programs), u.program_admin.length ? h('div', { class: 'muted' }, '★ admin of ', refNames(progRows, u.program_admin)) : null,
      u.agencies.length ? h('div', { class: 'muted' }, '🏛 ', refNames(agRows, u.agencies)) : null),
    h('td', {}, badge(u.active ? 'active' : 'inactive')), h('td', { class: 'muted' }, u.last_login ? ago(u.last_login) : 'never'))));
  return [requests,
    h('div', { class: 'card' }, h('h3', {}, `Users (${users.length})`, h('button', { class: 'small right', onclick: () => edit() }, '+ Add user')),
      rowFilter('admin-users-q', 'Search users…', tbody),
      adminTable(['User', 'Callsign', 'Role', 'Programs / Agency', 'Status', 'Last login'], tbody)),
    h('div', { class: 'card' }, h('h3', {}, 'Sign-ups'), settingsForm([
      ['signup_enabled', 'Let people request an account from the sign-in page', { type: 'onoff', hint: 'Nobody gets in until an admin approves them.' }]]))];
}

async function adminAudit() {
  const audit = await api('GET', 'audit?limit=500');
  const tbody = h('tbody', {}, audit.map((a) => h('tr', {}, h('td', { class: 'mono' }, fmtTime(a.ts)), h('td', {}, a.username || '—'),
    h('td', {}, a.action), h('td', {}, a.entity ? `${a.entity}#${a.entity_id ?? ''}` : ''), h('td', { class: 'muted' }, a.detail || ''))));
  return h('div', { class: 'card' }, h('h3', {}, 'Audit log (latest 500)'), rowFilter('admin-audit-q', 'Search the log…', tbody),
    adminTable(['Time', 'User', 'Action', 'Target', 'Detail'], tbody));
}

const adminData = () => h('div', { class: 'card' }, h('h3', {}, 'Export'), h('div', { class: 'card-body' },
  h('p', { class: 'muted', style: 'margin-top:0' }, 'Download everything on this server as one JSON file: records, settings and the user list. Passwords, email addresses and API keys are left out.'),
  h('a', { class: 'btn', href: '/api/export', download: '' }, '⬇ Export all data (JSON)')));

VIEWS.admin = async (root, params) => {
  if (!can('admin')) { root.append(h('div', { class: 'empty' }, 'Admins only.')); return; }
  const settingsSection = (s) => () => h('div', { class: 'card' }, h('h3', {}, s.label), h('p', { class: 'muted admin-intro' }, s.intro), settingsForm(s.fields));
  const sections = [
    ['users', '👥 Users', adminUsers],
    ...Object.entries(ADMIN_SETTINGS).map(([k, s]) => [k, `${s.icon} ${s.label}`, settingsSection(s)]),
    ['audit', '🧾 Audit log', adminAudit],
    ['data', '⬇ Export', adminData],
  ];
  const cur = sections.find((s) => s[0] === params[0]) || sections[0];
  const content = h('div', { class: 'grid' });
  content.append(...[await cur[2]()].flat().filter(Boolean));
  root.append(h('div', { class: 'toolbar' }, h('h2', {}, 'Administration')),
    h('div', { class: 'admin' },
      h('nav', { class: 'card admin-menu', 'aria-label': 'Admin sections' }, sections.map((s) =>
        h('a', { href: '#/admin/' + s[0], class: s === cur ? 'active' : '', 'aria-current': s === cur ? 'page' : null }, s[1],
          s[0] === 'users' && S.pendingUsers ? [' ', h('span', { class: 'nav-count' }, S.pendingUsers)] : null))),
      content));
};
