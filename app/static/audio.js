/* TACISS live audio (TAC System): off until someone presses Listen, and it keeps playing while they move between pages. */
'use strict';

const AUDIO = { el: null, wanted: false, state: 'off', retry: null, box: null };

function audioState(state) { AUDIO.state = state; renderAudio(); }

function audioStart() {
  clearTimeout(AUDIO.retry);
  AUDIO.wanted = true;
  if (AUDIO.el) { AUDIO.el.onerror = AUDIO.el.onended = AUDIO.el.onplaying = AUDIO.el.onwaiting = null; AUDIO.el.pause(); }
  const a = AUDIO.el = new Audio('/api/audio?t=' + Date.now());
  a.volume = Math.min(1, Math.max(0, Number(store('taciss-audio-vol') ?? 0.8)));
  const lost = () => {
    if (!AUDIO.wanted || AUDIO.el !== a) return;
    audioState('lost');
    clearTimeout(AUDIO.retry);
    AUDIO.retry = setTimeout(() => { if (AUDIO.wanted) audioStart(); }, 10000);
  };
  a.onplaying = () => audioState('on');
  a.onwaiting = () => audioState('connecting');
  a.onerror = a.onended = lost;
  audioState('connecting');
  a.play().catch((e) => { if (e.name === 'NotAllowedError') { audioStop(); toast('Your browser blocked the audio. Press Listen again.', true); } });
}

function audioStop() {
  AUDIO.wanted = false;
  clearTimeout(AUDIO.retry);
  const a = AUDIO.el;
  AUDIO.el = null;
  if (a) { a.onerror = a.onended = a.onplaying = a.onwaiting = null; a.pause(); a.removeAttribute('src'); a.load(); } // drops the connection
  audioState('off');
}

const AUDIO_TEXT = { off: 'Not listening', connecting: 'Connecting…', on: 'Listening live', lost: 'Off the air. Trying again…' };

const audioName = () => S.settings.audio_name || 'Live audio';

/* The player on the dashboard. Without a stream, only admins see the card, with where to set one up. */
function audioCard() {
  const live = !!S.settings.audio_live;
  if (!S.me || !(live || can('admin'))) return null;
  const b = AUDIO.box = {};
  const card = h('div', { class: 'card' }, h('h3', {}, '🎧 ', audioName()),
  h('div', { class: 'card-body audio-live' },
    live ? b.play = h('button', { onclick: () => (AUDIO.wanted ? audioStop() : audioStart()) }) : null,
    b.status = h('span', { class: 'muted', 'aria-live': 'polite' }),
    live ? h('label', {}, 'Volume', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: store('taciss-audio-vol') ?? 0.8, oninput: (e) => {
      store('taciss-audio-vol', e.target.value);
      if (AUDIO.el) AUDIO.el.volume = +e.target.value;
    } })) : null));
  renderAudio();
  return card;
}

/* Bring the card up to date, and show a Stop button in the top bar while listening (it plays on every page) */
function renderAudio() {
  const live = !!S.settings.audio_live;
  if ((!live || !S.me) && AUDIO.wanted) { audioStop(); return; }
  const b = AUDIO.box;
  if (b) {
    b.status.textContent = live ? AUDIO_TEXT[AUDIO.state] : 'No live stream is set up yet. Add one in Admin → Live audio. Until then, only admins see this card.';
    b.status.className = AUDIO.state === 'on' ? 'c-ok' : 'muted';
    if (b.play) { b.play.textContent = AUDIO.wanted ? '■ Stop' : '▶ Listen'; b.play.className = AUDIO.wanted ? '' : 'primary'; }
  }
  const top = document.getElementById('audio-box');
  top.hidden = !AUDIO.wanted;
  top.replaceChildren(...(AUDIO.wanted ? [h('button', { class: 'audio-btn ' + AUDIO.state, onclick: audioStop,
    title: `Stop ${audioName()} audio (${AUDIO_TEXT[AUDIO.state]})`, 'aria-label': `Stop ${audioName()} audio` }, '🎧 ■')] : []));
}
