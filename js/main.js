// main.js: the glue. Connects the page to the modules; holds no maths of its own.

import { Session } from './session.js';
import { parseGpx, buildRoute, serialiseRoute } from './route.js';
import { createMockSensor } from './mock-sensor.js';
import { createBluetoothSensor } from './sensor.js';
import { drawProfile } from './profile.js';
import { createMap } from './map.js';
import * as store from './storage.js';
import { samplesToCsv, downloadCsv } from './export.js';

const DEFAULT_SETTINGS = {
  theme: 'roadbook',
  circumferenceM: 2.136, // 700x28c
  massKg: 85,            // rider + bike
  cdaM2: 0.32,           // on the hoods
  crr: 0.005,
};
const AUTOSAVE_MS = 5000;
const $ = (id) => document.getElementById(id);

// ---- State, restored from storage -------------------------------------------------

const settings = { ...DEFAULT_SETTINGS, ...store.load('settings', {}) };
const progress = store.load('progress', {}); // { routeId: metres }
const history = store.load('history', []);

let route = null;
const savedRoute = store.load('route', null);
if (savedRoute) route = buildRoute(savedRoute.name, savedRoute.points);

let session = restoreSession();
let sensor = null; // the connected sensor, if any
const mock = createMockSensor({ getCircumferenceM: () => settings.circumferenceM });
const map = createMap($('map'));

function restoreSession() {
  const saved = store.load('session', null);
  if (saved && saved.routeId === (route?.id ?? null)) {
    return Session.fromJSON(saved, { settings, route });
  }
  return newSession();
}

function newSession() {
  return new Session({ settings, route, startM: route ? progress[route.id] ?? 0 : 0 });
}

// ---- Sensor -----------------------------------------------------------------------

function chosenSensor() {
  return document.querySelector('input[name="sensor"]:checked').value === 'mock' ? mock : createBluetoothSensor();
}

const onReading = (reading) => session.handleReading(reading, performance.now());

async function connectSensor() {
  if (sensor) return true;
  const candidate = chosenSensor();
  try {
    await candidate.connect(onReading);
    sensor = candidate;
    return true;
  } catch (err) {
    setStatus(err.message, true);
    return false;
  }
}

function disconnectSensor() {
  sensor?.disconnect();
  sensor = null;
}

// ---- Ride buttons -----------------------------------------------------------------

$('start-btn').addEventListener('click', async () => {
  if (!(await connectSensor())) return;
  session.start();
  setStatus(`Riding, using the ${sensor.name.toLowerCase()}.`);
  render();
});

$('pause-btn').addEventListener('click', () => {
  session.pause();
  saveSession();
  setStatus('Paused. Your ride is saved; carry on whenever you like.');
  render();
});

$('finish-btn').addEventListener('click', () => {
  if (session.movingS > 0 && !confirm('Finish this ride and save it?')) return;
  finishRide();
});

function finishRide() {
  if (session.movingS > 0) {
    history.push({
      endedAt: new Date().toISOString(),
      routeName: route?.name ?? 'Flat road',
      roadKm: session.roadM / 1000,
      wheelKm: session.wheelM / 1000,
      movingS: session.movingS,
      avgPowerW: session.avgPowerW,
      climbedM: session.climbedM,
    });
    store.save('history', history);
    store.save('lastRide', session.samples);
    if (route) {
      progress[route.id] = Math.min(session.positionM, route.totalM);
      store.save('progress', progress);
    }
  }
  store.remove('session');
  disconnectSensor();
  session = newSession();
  setStatus('Ride saved.');
  renderHistory();
  render();
}

// ---- Mock sensor controls ---------------------------------------------------------

$('mock-speed').addEventListener('input', (e) => {
  mock.setSpeedKmh(Number(e.target.value));
  $('mock-speed-out').textContent = e.target.value;
});
$('mock-scale').addEventListener('change', (e) => mock.setTimeScale(Number(e.target.value)));
mock.setSpeedKmh(Number($('mock-speed').value));

document.querySelectorAll('input[name="sensor"]').forEach((radio) =>
  radio.addEventListener('change', () => {
    $('mock-controls').hidden = radio.value !== 'mock' || !radio.checked;
  }),
);

// ---- Routes -----------------------------------------------------------------------

$('gpx-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // so loading the same file again still triggers
  if (!file) return;
  try {
    route = parseGpx(await file.text());
  } catch (err) {
    setStatus(err.message, true);
    return;
  }
  if (!store.save('route', serialiseRoute(route))) {
    setStatus("Route loaded, but it's too big to keep. You'll need to load it again next time.", true);
  } else {
    const done = progress[route.id] ?? 0;
    setStatus(done > 0 ? `Route loaded. Picking up at ${km(done)} km.` : 'Route loaded.');
  }
  session = newSession();
  map.showRoute(route);
  render();
});

$('restart-route-btn').addEventListener('click', () => {
  if (!route || !confirm('Start this route again from the beginning?')) return;
  progress[route.id] = 0;
  store.save('progress', progress);
  session = newSession();
  render();
});

// ---- Settings and style -----------------------------------------------------------

const settingInputs = { 'set-circ': 'circumferenceM', 'set-mass': 'massKg', 'set-cda': 'cdaM2', 'set-crr': 'crr' };
for (const [id, key] of Object.entries(settingInputs)) {
  const input = $(id);
  input.value = settings[key];
  input.addEventListener('change', () => {
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0) {
      input.value = settings[key];
      return;
    }
    settings[key] = value; // the session shares this object, so it picks up the change
    store.save('settings', settings);
  });
}

$('theme-select').value = settings.theme;
applyTheme(settings.theme);
$('theme-select').addEventListener('change', (e) => {
  settings.theme = e.target.value;
  store.save('settings', settings);
  applyTheme(settings.theme);
});

function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  map.restyle();
  render();
}

// ---- History and export -----------------------------------------------------------

$('csv-btn').addEventListener('click', () => {
  const samples = store.load('lastRide', []);
  const last = history[history.length - 1];
  const stamp = (last?.endedAt ?? new Date().toISOString()).slice(0, 16).replace(/[:T]/g, '-');
  downloadCsv(`turbo-ride-${stamp}.csv`, samplesToCsv(samples));
});

function renderHistory() {
  const list = $('history-list');
  list.replaceChildren(
    ...history
      .slice(-15)
      .reverse()
      .map((r) => {
        const li = document.createElement('li');
        li.innerHTML = `<span class="name"></span><span class="nums"></span><span class="when"></span>`;
        li.querySelector('.name').textContent = r.routeName;
        li.querySelector('.nums').textContent = `${km(r.roadKm * 1000)} km, ${clock(r.movingS)}, ${Math.round(r.avgPowerW)} W`;
        li.querySelector('.when').textContent = new Date(r.endedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
        return li;
      }),
  );
  $('history-empty').hidden = history.length > 0;
  $('csv-btn').hidden = store.load('lastRide', []).length === 0;
}

// ---- Drawing the page -------------------------------------------------------------

function render() {
  const s = session;
  const pos = s.position;

  $('road-speed').textContent = (s.roadSpeedMs * 3.6).toFixed(1);
  $('power').textContent = Math.round(s.powerW);
  $('road-dist').textContent = km(s.roadM);
  $('time').textContent = clock(s.movingS);
  $('gradient').textContent = ((pos?.grade ?? 0) * 100).toFixed(1);
  $('climbed').textContent = Math.round(s.climbedM);
  $('wheel-speed').textContent = (s.wheel.speedMs * 3.6).toFixed(1);
  $('wheel-dist').textContent = km(s.wheelM);
  $('avg-power').textContent = Math.round(s.avgPowerW);

  // Route bar
  if (route) {
    const done = Math.min(s.positionM, route.totalM);
    $('route-name').textContent = route.name;
    $('route-progress').textContent =
      `${km(done)} of ${km(route.totalM)} km ridden (${Math.floor((done / route.totalM) * 100)}%), ` +
      `${Math.round(route.climbM)} m of climbing in total.`;
  }
  $('restart-route-btn').hidden = !route || s.status !== 'idle' || (progress[route.id] ?? 0) === 0;

  // Buttons follow the ride's state
  const inRide = s.status !== 'idle' || s.movingS > 0;
  $('start-btn').hidden = s.status === 'riding';
  $('start-btn').textContent = inRide ? 'Resume ride' : 'Start ride';
  $('pause-btn').hidden = s.status !== 'riding';
  $('finish-btn').hidden = !inRide;
  document.querySelectorAll('input[name="sensor"]').forEach((r) => (r.disabled = inRide));
  $('gpx-input').disabled = inRide;
  $('gpx-label').classList.toggle('disabled', inRide);
  $('gpx-label').title = inRide ? 'Finish your ride before loading another route' : '';

  if (pos?.finished && s.status === 'riding') setStatus('Route complete. Finish the ride to save it.');

  drawProfile($('profile-canvas'), route, route ? s.positionM : 0);
  if (pos) map.showPosition(pos);
}

function setStatus(text, isError = false) {
  const el = $('ride-status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function km(m) {
  return (m / 1000).toFixed(2);
}

function clock(seconds) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ---- Saving -----------------------------------------------------------------------

function saveSession() {
  if (session.movingS > 0) store.save('session', session.toJSON());
}

let lastSave = 0;
setInterval(() => {
  const now = performance.now();
  session.tick(now);
  render();
  if (session.status === 'riding' && now - lastSave > AUTOSAVE_MS) {
    saveSession();
    lastSave = now;
  }
}, 500);

// Save when the tab is hidden or closed (phones kill background tabs without warning)
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveSession());
window.addEventListener('pagehide', saveSession);
window.addEventListener('resize', () => {
  map.resize();
  render();
});

// ---- Start up ---------------------------------------------------------------------

map.showRoute(route);
renderHistory();
if (session.movingS > 0) setStatus('Your unfinished ride was restored. Resume or finish it.');
render();
