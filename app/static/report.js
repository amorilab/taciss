/* TACISS report page: how a submitted report looks when someone opens it (editRecord is the form for writing one). */
'use strict';

const REPORT_ICONS = { sitrep: '📋', storm_report: '⛈', damage: '🏚', net_report: '📻', shelter: '🏠', other: '📝' };

async function viewReport(r) {
  const incs = r.incident_id ? await load('incidents').catch(() => []) : [];
  const inc = incs.find((i) => i.id === r.incident_id);
  const placed = r.lat != null && r.lon != null;
  const fact = (label, value) => (value ? h('div', {}, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value)) : null);
  const facts = [
    fact('Where', r.location),
    fact('When it happened', r.event_time),
    fact('Hazard', nice(r.hazard)),
    fact('Magnitude', r.magnitude),
    fact('Incident', inc ? h('a', { href: '#/incidents/' + inc.id, onclick: () => close() }, recLabel(inc)) : null),
    fact('Reported to NWS', r.nws_sent),
  ].filter(Boolean);
  const mapEl = placed ? h('div', { class: 'map rv-map' }) : null;
  const mayForward = STORM_KINDS.includes(r.kind) && !r.nws_sent && S.me && r.can_edit;
  const edited = r.updated_at && r.updated_at !== r.created_at;

  const close = modal([REPORT_ICONS[r.kind] || '📝', ' ', nice(r.kind) || 'Report'], h('article', { class: 'rv sev-' + (r.severity || 'info') },
    h('div', { class: 'rv-hero' },
      h('div', { class: 'rv-sev' }, nice(r.severity) || 'Info'),
      h('h2', {}, r.title),
      h('div', { class: 'rv-by' }, 'Submitted by ', h('b', {}, r.created_by || 'unknown'), ' · ', fmtTime(r.created_at), ' (', ago(r.created_at), ') ', originTag(r))),
    facts.length ? h('div', { class: 'inc-facts rv-facts' }, facts) : null,
    h('section', {}, h('h4', {}, 'Details'), r.body ? h('p', { class: 'rv-body' }, r.body) : h('p', { class: 'muted' }, 'No details were given.')),
    mapEl ? h('section', {}, h('h4', {}, 'Location', h('span', { class: 'muted mono small' }, ` ${(+r.lat).toFixed(5)}, ${(+r.lon).toFixed(5)}`)), mapEl) : null,
    edited ? h('div', { class: 'meta' }, `Last edited ${fmtTime(r.updated_at)} by ${r.updated_by || '?'}`) : null), [
    mayForward ? h('button', { class: 'left', onclick: () => { close(); nwsModal(r); } }, '📤 Report to NWS') : null,
    r.can_edit ? h('button', { onclick: () => { close(); editRecord('reports', r); } }, '✎ Edit') : null,
    h('button', { class: 'primary', onclick: () => close() }, 'Close'),
  ].filter(Boolean));

  if (mapEl) {
    delete S.mapState.report;
    const m = makeMap(mapEl, 'report');
    m.scrollWheelZoom.disable(); // so the wheel scrolls the report, not the map
    m.setView([r.lat, r.lon], 13, { animate: false });
    L.circleMarker([r.lat, r.lon], { radius: 10, color: '#0b1120', weight: 2, fillColor: color(r.severity), fillOpacity: 0.95 }).addTo(m);
  }
}
