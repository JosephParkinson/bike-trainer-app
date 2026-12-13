// main.js: the glue. Connects the page to the modules; holds no maths of its own.
// Three views share one screen: Routes (home), Plan a route, and Ride. The map stays put
// between them; the side panel swaps panes and the map changes what it shows.

import { Session } from './session.js';
import { parseGpx, buildRoute, serialiseRoute, positionAt, bearingAt, nearestOnRoute } from './route.js';
import { createMockSensor } from './mock-sensor.js';
import { createBluetoothSensor } from './sensor.js';
import { drawProfile, profileDistanceAt } from './profile.js';
import { drawOverview } from './overview.js';
import { createMap } from './map.js';
import { routeBetween, searchPlace, PROFILES } from './planner.js';
import { loadLibrary, saveLibrary, makeEntry, routeFor, statusOf } from './library.js';
import { currentWeather, airDensity, localTime, compassPoint } from './weather.js';
import { poisAlong, CHUNK_M as POI_CHUNK_M, KINDS } from './pois.js';
import * as store from './storage.js';
import { samplesToCsv, downloadCsv } from './export.js';

const DEFAULT_SETTINGS = {
  version: 2,
  theme: 'marble',
  circumferenceM: 2.136, // 700x28c
  massKg: 85,            // rider + bike
  cdaM2: 0.32,           // on the hoods
  crr: 0.005,
  mapBase: 'topo',
  terrain: true,
  planProfile: 'fastbike',
  windOn: true,      // live wind changes your road speed
  windFactor: 0.6,   // wind at rider height ÷ forecast wind at 10 m (open country)
};
const AUTOSAVE_MS = 5000;
const WEATHER_MAX_AGE_MS = 15 * 60 * 1000; // fetch again after this long...
const WEATHER_MOVE_M = 5000;               // ...or after riding this far along the route
const WEATHER_RETRY_MS = 2 * 60 * 1000;    // after a failure, wait this long before trying again
const POI_AHEAD_M = 60000;   // fetch places this far ahead of you (and round today's goal)
const POI_RETRY_MS = 2 * 60 * 1000;
const GUESS_POWER_W = 150;   // for time estimates before you've ridden at all
const GOAL_CLICK_PX = 40;    // a click this close to the route picks a point on it
const RIDE_ZOOM = 16;
const FIT_PADDING = { top: 60, right: 80, bottom: 150, left: 60 }; // room for the overlays
const $ = (id) => document.getElementById(id);

// ---- State, restored from storage -------------------------------------------------

const savedSettings = store.load('settings', {});
if (!savedSettings.version) delete savedSettings.theme; // settings from before the redesign: start on the new look
const settings = { ...DEFAULT_SETTINGS, ...savedSettings, version: DEFAULT_SETTINGS.version };

const library = loadLibrary(); // saved routes; changed in place, then saveLibrary()
const progress = store.load('progress', {}); // { routeId: metres }
const history = store.load('history', []);

let view = 'home';
let selectedId = null;  // the route highlighted on the home view
let rideEntry = null;   // the route the ride view rides (null = flat road)
let rideRoute = null;
let weather = null;     // live weather at the ride's position, from weather.js (plus atM: where on the route)
let weatherBusy = false;
let weatherFailedAt = 0;
let weatherWarned = false;
let pois = store.load('pois', { routeId: null, chunks: {} }); // places along the ride's route, by chunk
let poiBusy = false;
let poiFailedAt = 0;
let poiWarned = false;
// After everything restoreSession() touches (setRideTarget resets the weather)
let session = restoreSession();
let sensor = null;      // the connected sensor, if any
let following = true;   // ride view: the map keeps you in view
let headingUp = true;   // ...turned to face your direction (otherwise north up)
let lastFollow = '';
let cursor = null;      // [lat, lon] under the mouse
let mapZoom = null;
let mapBearing = 0;

const mock = createMockSensor({ getCircumferenceM: () => settings.circumferenceM });
const map = createMap($('map'));

function restoreSession() {
  const saved = store.load('session', null);
  if (saved) {
    const entry = saved.routeId ? library.find((e) => e.id === saved.routeId) : null;
    if (!saved.routeId || entry) {
      setRideTarget(entry);
      return Session.fromJSON(saved, { settings, route: rideRoute });
    }
  }
  return newSession();
}

function setRideTarget(entry) {
  rideEntry = entry ?? null;
  rideRoute = entry ? routeFor(entry) : null;
  weather = null; // it was for somewhere else
  weatherFailedAt = 0;
}

function newSession() {
  let startM = rideRoute ? progress[rideRoute.id] ?? 0 : 0;
  if (rideRoute && startM >= rideRoute.totalM - 1) startM = 0; // already finished: ride it again from the start
  return new Session({ settings, route: rideRoute, startM });
}

const hasUnfinishedRide = () => session.movingS > 0;

/** Choose what to ride. Returns false if the rider chose to keep their unfinished ride instead. */
function chooseRide(entry) {
  if ((entry?.id ?? null) === (rideEntry?.id ?? null)) {
    if (!hasUnfinishedRide() && session.status === 'idle') {
      const goal = session.goal;
      session = newSession(); // pick up any progress change
      if (goal && !goal.reached && goal.m > session.positionM) session.goal = goal;
    }
    return true;
  }
  if (hasUnfinishedRide()) {
    const where = rideEntry?.name ?? 'the flat road';
    if (!confirm(`You have an unfinished ride on ${where}. Save it to your past rides and start this one?`)) return false;
    finishRide();
  }
  setRideTarget(entry);
  session = newSession();
  return true;
}

// ---- Views ------------------------------------------------------------------------

function setView(next) {
  if (session.status === 'riding' && next !== 'ride') return; // pause first
  view = next;
  $('app').dataset.view = next;
  document.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== next));
  document.querySelectorAll('[data-goto]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.goto === next)));

  map.setMode(next === 'plan' ? 'plan' : next === 'ride' ? 'ride' : 'browse');
  if (next !== 'plan') map.showWaypoints([]);
  if (next !== 'ride') {
    map.showPois([]);
    map.showGoal(null);
    map.closePopup();
  }

  if (next === 'home') {
    renderLibrary();
    showSelected();
  } else if (next === 'plan') {
    showPlan(true);
  } else {
    map.showRoute(rideRoute, { fit: false });
    following = true;
    lastFollow = '';
    followRider(RIDE_ZOOM);
    refreshWeather();
    map.showPois(currentPois());
    refreshPois();
  }
  render();
}

document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.goto)));

/** The route the overlays (profile, overview, status bar) describe in the current view. */
function sceneRoute() {
  if (view === 'home') {
    const entry = library.find((e) => e.id === selectedId);
    return entry ? routeFor(entry) : null;
  }
  if (view === 'plan') return plan.route;
  return rideRoute;
}

function scenePositionM() {
  if (view === 'home') {
    const entry = library.find((e) => e.id === selectedId);
    return entry ? displayedProgressM(entry) : 0;
  }
  if (view === 'plan') return 0;
  return session.positionM;
}

// ---- Home: saved routes -----------------------------------------------------------

const GROUPS = [
  ['active', 'In progress'],
  ['todo', 'Not ridden yet'],
  ['done', 'Completed'],
];

/** Metres ridden on a route, including a ride that's under way but not finished yet. */
function displayedProgressM(entry) {
  if (rideEntry?.id === entry.id && hasUnfinishedRide()) return Math.min(session.positionM, entry.totalM);
  return Math.min(progress[entry.id] ?? 0, entry.totalM);
}

function renderLibrary() {
  const box = $('route-groups');
  box.replaceChildren();
  for (const [key, label] of GROUPS) {
    const items = library.filter((e) => statusOf(e, displayedProgressM(e)) === key);
    if (!items.length) continue;
    const newest = (e) => e.lastRiddenAt ?? e.addedAt ?? '';
    items.sort((a, b) => newest(b).localeCompare(newest(a)));
    const h = document.createElement('h3');
    h.className = 'group-title';
    h.textContent = `${label} (${items.length})`;
    const ul = document.createElement('ul');
    ul.className = 'route-list';
    ul.append(...items.map(routeItem));
    box.append(h, ul);
  }
  $('routes-empty').hidden = library.length > 0;

  const unfinished = hasUnfinishedRide();
  $('resume-card').hidden = !unfinished;
  if (unfinished) {
    $('resume-name').textContent = rideEntry?.name ?? 'the flat road';
    $('resume-detail').textContent = `${km(session.roadM)} km ridden, ${clock(session.movingS)}`;
  }
}

function routeItem(entry) {
  const li = document.createElement('li');
  li.className = 'route-item';
  const selected = entry.id === selectedId;
  li.classList.toggle('selected', selected);

  const done = displayedProgressM(entry);
  const pct = entry.totalM > 0 ? Math.floor((done / entry.totalM) * 100) : 0;
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'route-pick';
  pick.setAttribute('aria-expanded', String(selected));
  pick.innerHTML = '<span class="route-name"></span><span class="route-meta"></span><span class="bar"><span></span></span>';
  pick.querySelector('.route-name').textContent = entry.name;
  const parts = [`${km1(entry.totalM)} km`, `${Math.round(entry.climbM)} m up`, entry.source === 'drawn' ? 'planned' : 'GPX'];
  if (pct > 0 && pct < 100) parts.push(`${pct}% done`);
  pick.querySelector('.route-meta').textContent = parts.join(' · ');
  pick.querySelector('.bar span').style.width = `${pct}%`;
  pick.addEventListener('click', () => {
    selectedId = selected ? null : entry.id;
    renderLibrary();
    showSelected();
    render();
  });
  li.append(pick);

  if (selected) {
    const busy = rideEntry?.id === entry.id && hasUnfinishedRide();
    const actions = document.createElement('div');
    actions.className = 'route-actions';
    const add = (label, fn, cls = 'small') => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', fn);
      actions.append(b);
    };
    const status = statusOf(entry, done);
    add(busy ? 'Resume ride' : status === 'active' ? 'Carry on riding' : status === 'done' ? 'Ride again' : 'Ride this route', () => {
      if (chooseRide(entry)) setView('ride');
    }, 'small primary');
    if (entry.source === 'drawn') add('Edit', () => (busy ? notify('Finish the unfinished ride on this route first.') : startPlanner(entry)));
    if ((progress[entry.id] ?? 0) > 0) add('Start over', () => startOver(entry, busy));
    add('Rename', () => renameRoute(entry));
    add('Delete', () => deleteRoute(entry, busy), 'small quiet danger');
    li.append(actions);
  }
  return li;
}

function showSelected() {
  const entry = library.find((e) => e.id === selectedId);
  if (!entry) {
    map.showRoute(null);
    return;
  }
  const route = routeFor(entry);
  map.showRoute(route, { fit: true, padding: FIT_PADDING });
  const done = displayedProgressM(entry);
  map.showProgress(positionAt(route, done), bearingAt(route, done));
}

function startOver(entry, busy) {
  if (busy) return notify('Finish the unfinished ride on this route first.');
  if (!confirm(`Start “${entry.name}” again from the beginning?`)) return;
  progress[entry.id] = 0;
  store.save('progress', progress);
  if (rideEntry?.id === entry.id) session = newSession();
  renderLibrary();
  showSelected();
}

function renameRoute(entry) {
  const name = prompt('Route name', entry.name)?.trim();
  if (!name) return;
  entry.name = name;
  saveLibrary(library);
  renderLibrary();
  render();
}

function deleteRoute(entry, busy) {
  if (busy) return notify('Finish the unfinished ride on this route first.');
  if (!confirm(`Delete “${entry.name}”? Your progress on it is deleted too. Past rides are kept.`)) return;
  library.splice(library.indexOf(entry), 1);
  delete progress[entry.id];
  saveLibrary(library);
  store.save('progress', progress);
  if (rideEntry?.id === entry.id) {
    setRideTarget(null);
    session = newSession();
  }
  selectedId = null;
  renderLibrary();
  showSelected();
  render();
}

$('gpx-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // so loading the same file again still triggers
  if (!file) return;
  let parsed;
  try {
    parsed = parseGpx(await file.text());
  } catch (err) {
    notify(err.message, true);
    return;
  }
  const entry = makeEntry({ name: parsed.name, source: 'gpx', points: serialiseRoute(parsed).points });
  library.push(entry);
  if (saveLibrary(library)) notify(`Added “${entry.name}”.`);
  else notify("Route loaded, but it's too big to keep. You'll need to load it again next time.", true);
  selectedId = entry.id;
  renderLibrary();
  showSelected();
  render();
});

$('new-route-btn').addEventListener('click', () => startPlanner(null));
$('resume-btn').addEventListener('click', () => setView('ride'));
$('free-ride-btn').addEventListener('click', () => chooseRide(null) && setView('ride'));

// ---- Plan: draw a route on the map ------------------------------------------------

const plan = {
  editingId: null, // the saved route being edited, if any
  waypoints: [],   // [[lat, lon], ...]
  profile: settings.planProfile,
  points: null,    // [[lat, lon, ele]] from the router
  route: null,     // built from points
  busy: false,
  error: '',
  dirty: false,
  seq: 0,          // so a slow answer for old waypoints can't overwrite a newer one
  timer: null,
};

$('plan-profile').append(
  ...Object.entries(PROFILES).map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })),
);

function startPlanner(entry) {
  if (plan.dirty && !confirm('Throw away the route you were planning?')) return;
  resetPlan(entry);
  setView('plan');
}

function resetPlan(entry = null) {
  Object.assign(plan, {
    editingId: entry?.id ?? null,
    waypoints: entry?.waypoints?.map((w) => [...w]) ?? [],
    profile: entry?.profile ?? settings.planProfile,
    points: entry?.points ?? null,
    route: entry ? routeFor(entry) : null,
    busy: false,
    error: '',
    dirty: false,
  });
  plan.seq++;
  $('plan-name').value = entry?.name ?? '';
}

function showPlan(fit) {
  map.showWaypoints(plan.waypoints, { onMove: (i, latlon) => changeWaypoints((w) => (w[i] = latlon)) });
  map.showRoute(plan.route, { fit: fit && !!plan.route, marker: false, padding: FIT_PADDING });
  renderPlan();
}

function changeWaypoints(change) {
  change(plan.waypoints);
  plan.dirty = true;
  map.showWaypoints(plan.waypoints, { onMove: (i, latlon) => changeWaypoints((w) => (w[i] = latlon)) });
  clearTimeout(plan.timer);
  plan.timer = setTimeout(computePlan, 250);
  renderPlan();
}

async function computePlan() {
  const seq = ++plan.seq;
  plan.error = '';
  if (plan.waypoints.length < 2) {
    plan.route = null;
    plan.points = null;
    plan.busy = false;
  } else {
    plan.busy = true;
    renderPlan();
    try {
      const points = await routeBetween(plan.waypoints, plan.profile);
      if (seq !== plan.seq) return;
      plan.points = points;
      plan.route = buildRoute('Planned route', points);
    } catch (err) {
      if (seq !== plan.seq) return;
      plan.error = err.message;
      plan.points = null;
      plan.route = null;
    }
    plan.busy = false;
  }
  if (view === 'plan') map.showRoute(plan.route, { fit: false, marker: false });
  renderPlan();
  render();
}

map.onClick((latlon) => {
  if (view === 'plan') changeWaypoints((w) => w.push(latlon));
  else if (view === 'ride' && rideRoute) pickGoalOnMap(latlon);
});

function renderPlan() {
  const editing = library.find((e) => e.id === plan.editingId);
  $('plan-title').textContent = editing ? `Routing: editing “${editing.name}”` : 'Routing';
  $('plan-profile').value = plan.profile;

  const n = plan.waypoints.length;
  $('waypoint-list').replaceChildren(
    ...plan.waypoints.map(([lat, lon], i) => {
      const li = document.createElement('li');
      const tag = document.createElement('span');
      tag.className = `wp-tag ${i === 0 ? 'start' : i === n - 1 ? 'finish' : ''}`;
      tag.textContent = i === 0 ? 'S' : i === n - 1 ? 'F' : String(i);
      const text = document.createElement('span');
      text.className = 'wp-text';
      text.textContent = `${i === 0 ? 'Start' : i === n - 1 ? 'Finish' : `Via ${i}`}  ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      const remove = document.createElement('button');
      remove.className = 'icon quiet';
      remove.title = 'Remove this point';
      remove.setAttribute('aria-label', 'Remove this point');
      remove.textContent = '×';
      remove.addEventListener('click', () => changeWaypoints((w) => w.splice(i, 1)));
      li.append(tag, text, remove);
      return li;
    }),
  );

  const summary = $('plan-summary');
  summary.classList.toggle('error', !!plan.error);
  summary.textContent = plan.busy
    ? 'Working out the route…'
    : plan.error
      ? plan.error
      : plan.route
        ? `${km1(plan.route.totalM)} km, ${Math.round(plan.route.climbM)} m of climbing`
        : n === 0
          ? 'Click the map where you want to start.'
          : 'Now click where you want to go.';

  $('wp-undo').disabled = n === 0;
  $('wp-reverse').disabled = n < 2;
  $('wp-loop').disabled = n < 2;
  $('wp-clear').disabled = n === 0;
  $('plan-save').disabled = !plan.route || plan.busy;
}

$('wp-undo').addEventListener('click', () => changeWaypoints((w) => w.pop()));
$('wp-reverse').addEventListener('click', () => changeWaypoints((w) => w.reverse()));
$('wp-loop').addEventListener('click', () => changeWaypoints((w) => w.push([...w[0]])));
$('wp-clear').addEventListener('click', () => changeWaypoints((w) => w.splice(0)));

$('plan-profile').addEventListener('change', (e) => {
  plan.profile = settings.planProfile = e.target.value;
  saveSettings();
  if (plan.waypoints.length >= 2) changeWaypoints(() => {});
});

$('plan-save').addEventListener('click', () => {
  if (!plan.route || plan.busy) return;
  const name = $('plan-name').value.trim() || `Route, ${new Date().toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
  const fresh = makeEntry({ name, source: 'drawn', points: plan.points, waypoints: plan.waypoints, profile: plan.profile });

  const old = library.find((e) => e.id === plan.editingId);
  if (old) {
    const changed = JSON.stringify(old.points) !== JSON.stringify(fresh.points);
    if (changed && (progress[old.id] ?? 0) > 0) {
      if (!confirm("The route has changed, so your progress on it will go back to the start. Save anyway?")) return;
      progress[old.id] = 0;
      store.save('progress', progress);
    }
    Object.assign(fresh, { id: old.id, addedAt: old.addedAt });
    if (old.lastRiddenAt) fresh.lastRiddenAt = old.lastRiddenAt;
    library[library.indexOf(old)] = fresh;
    if (rideEntry?.id === fresh.id) {
      setRideTarget(fresh);
      session = newSession();
    }
  } else {
    library.push(fresh);
  }
  if (saveLibrary(library)) notify(`Saved “${fresh.name}”.`);
  else notify("Couldn't save: the browser's storage is full. Delete some routes and try again.", true);

  resetPlan();
  selectedId = fresh.id;
  setView('home');
});

$('plan-cancel').addEventListener('click', () => {
  if (plan.dirty && !confirm('Throw away the route you were planning?')) return;
  resetPlan();
  setView('home');
});

$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = $('search-input').value.trim();
  const list = $('search-results');
  if (!query) return;
  try {
    const results = await searchPlace(query);
    if (!results.length) {
      list.hidden = true;
      notify(`Nothing found for “${query}”.`);
      return;
    }
    list.replaceChildren(
      ...results.map((r) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'quiet';
        b.textContent = r.name;
        b.addEventListener('click', () => {
          map.flyTo(r.lat, r.lon, 13);
          list.hidden = true;
        });
        li.append(b);
        return li;
      }),
    );
    list.hidden = false;
  } catch (err) {
    notify(err.message, true);
  }
});

// ---- Ride: sensor -----------------------------------------------------------------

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

// ---- Ride: buttons ----------------------------------------------------------------

$('start-btn').addEventListener('click', async () => {
  if (!(await connectSensor())) return;
  applyWeather();
  session.start();
  setStatus(`Riding, using the ${sensor.name.toLowerCase()}.`);
  following = true;
  lastFollow = '';
  followRider(RIDE_ZOOM);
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
      routeId: rideEntry?.id ?? null,
      routeName: rideEntry?.name ?? 'Flat road',
      roadKm: session.roadM / 1000,
      wheelKm: session.wheelM / 1000,
      movingS: session.movingS,
      avgPowerW: session.avgPowerW,
      climbedM: session.climbedM,
    });
    store.save('history', history);
    store.save('lastRide', session.samples);
    if (rideRoute) {
      progress[rideRoute.id] = Math.min(session.positionM, rideRoute.totalM);
      store.save('progress', progress);
      rideEntry.lastRiddenAt = new Date().toISOString();
      saveLibrary(library);
    }
  }
  store.remove('session');
  disconnectSensor();
  session = newSession();
  setStatus('Ride saved.');
  renderHistory();
  renderLibrary();
  render();
}

// ---- Ride: following on the map --------------------------------------------------

function followRider(zoom) {
  if (!rideRoute || !following) return;
  const pos = session.position;
  const key = `${pos.lat},${pos.lon},${headingUp}`;
  if (key === lastFollow && zoom === undefined) return; // not moved: leave the map alone
  lastFollow = key;
  map.follow(pos, bearingAt(rideRoute, session.positionM), { headingUp, zoom });
}

map.onUserMove(() => {
  if (view !== 'ride' || !following) return;
  following = false; // you've moved the map yourself; stop dragging it back
  render();
});

$('recentre-btn').addEventListener('click', () => {
  following = true;
  lastFollow = '';
  followRider(RIDE_ZOOM);
  render();
});

$('compass').addEventListener('click', () => {
  if (view === 'ride' && rideRoute) {
    // Like a satnav: tap the compass to switch between facing your direction and north up
    if (following) headingUp = !headingUp;
    following = true;
    lastFollow = '';
    followRider();
    render();
  } else {
    map.northUp();
  }
});

map.onView(({ bearing, zoom }) => {
  $('compass-rose').style.transform = `rotate(${-bearing}deg)`;
  mapBearing = bearing;
  if (weather && !$('wind-badge').hidden) $('wind-arrow').style.transform = `rotate(${weather.windFromDeg + 180 - bearing}deg)`;
  mapZoom = zoom;
  $('sb-zoom').textContent = `Zoom: ${zoom.toFixed(1)}`;
});

map.onCursor((latlon) => {
  cursor = latlon;
  if (!(view === 'ride' && rideRoute)) renderStatusBar();
});

// ---- Ride: live weather -----------------------------------------------------------

/** Fetch the weather where you are on the route, if what we have is missing, old or far behind you. */
async function refreshWeather() {
  if (weatherBusy || view !== 'ride' || !rideRoute) return;
  const atM = session.positionM;
  const fresh = weather && Date.now() - weather.fetchedAt < WEATHER_MAX_AGE_MS && Math.abs(atM - weather.atM) < WEATHER_MOVE_M;
  if (fresh || Date.now() - weatherFailedAt < WEATHER_RETRY_MS) return;

  weatherBusy = true;
  const routeId = rideRoute.id;
  const pos = session.position;
  try {
    const w = await currentWeather(pos.lat, pos.lon);
    if (rideRoute?.id === routeId) weather = { ...w, atM };
    weatherWarned = false;
  } catch (err) {
    weatherFailedAt = Date.now();
    if (!weatherWarned) notify(err.message, true); // say it once, not every two minutes
    weatherWarned = true;
  } finally {
    weatherBusy = false;
  }
  applyWeather();
  render();
}

/** Hand the session the wind (scaled to rider height) and air density, or still air if wind is off. */
function applyWeather() {
  session.weather =
    settings.windOn && weather && rideRoute
      ? { windMs: weather.windMs * settings.windFactor, windFromDeg: weather.windFromDeg, rho: airDensity(weather.tempC, weather.pressureHpa) }
      : null;
}

$('wind-toggle').checked = settings.windOn;
$('wind-toggle').addEventListener('change', (e) => {
  settings.windOn = e.target.checked;
  saveSettings();
  applyWeather();
  render();
});

function renderWeather() {
  const s = session;
  const showWind = view === 'ride' && !!rideRoute && !!weather;

  // Head/tailwind stat: the part of the wind along the road, at rider height
  const hw = s.weather ? s.headwindMs * 3.6 : null;
  $('wind-label').textContent = hw === null || Math.abs(hw) < 0.5 ? 'Wind' : hw > 0 ? 'Headwind' : 'Tailwind';
  $('wind-value').textContent = hw === null ? (settings.windOn ? '–' : 'off') : Math.abs(hw) < 0.5 ? 'cross' : Math.abs(hw).toFixed(1);
  $('wind-unit').textContent = hw === null || Math.abs(hw) < 0.5 ? '' : 'km/h';

  // Conditions line: weather and local time there
  let text;
  if (!rideRoute) text = 'No route, so no weather.';
  else if (weather) text = `${weather.description}, ${Math.round(weather.tempC)}°C · ${localTime(weather)} local time`;
  else if (weatherBusy || !weatherFailedAt) text = 'Getting the weather…';
  else text = 'Weather unavailable: still air.';
  $('conditions-text').textContent = text;
  $('wind-toggle').disabled = !rideRoute;

  // Wind arrow on the map, pointing the way the wind blows, turned with the map
  $('wind-badge').hidden = !showWind;
  map.showWind(showWind ? { fromDeg: weather.windFromDeg, ms: weather.windMs } : null);
  if (showWind) {
    $('wind-arrow').style.transform = `rotate(${weather.windFromDeg + 180 - mapBearing}deg)`;
    $('wind-badge-text').textContent = `${Math.round(weather.windMs * 3.6)} km/h ${compassPoint(weather.windFromDeg)}`;
    $('wind-badge').title =
      `Wind from the ${compassPoint(weather.windFromDeg)} at ${Math.round(weather.windMs * 3.6)} km/h, ` +
      `gusting ${Math.round(weather.gustMs * 3.6)} (forecast, 10 m up). Near the ground you feel about ${Math.round(settings.windFactor * 100)}% of it.`;
  }
}

// ---- Ride: today's goal and places along the way ------------------------------------

/** Places along the ride's route that have been fetched so far, each once. */
function currentPois() {
  if (!rideRoute || pois.routeId !== rideRoute.id) return [];
  const byId = new Map();
  for (const list of Object.values(pois.chunks)) for (const p of list) byId.set(p.id, p);
  return [...byId.values()];
}

/** Fetch the next missing chunk of places: the stretch just ahead of you, and round today's goal. */
async function refreshPois() {
  if (poiBusy || view !== 'ride' || !rideRoute) return;
  if (Date.now() - poiFailedAt < POI_RETRY_MS) return;
  if (pois.routeId !== rideRoute.id) pois = { routeId: rideRoute.id, chunks: {} };

  const chunkAt = (m) => Math.floor(Math.max(0, Math.min(m, rideRoute.totalM - 1)) / POI_CHUNK_M);
  const wanted = [];
  for (let c = chunkAt(session.positionM); c <= chunkAt(session.positionM + POI_AHEAD_M); c++) wanted.push(c);
  if (session.goal) wanted.push(chunkAt(session.goal.m));
  const chunk = wanted.find((c) => !(c in pois.chunks));
  if (chunk === undefined) return;

  poiBusy = true;
  const route = rideRoute;
  try {
    const found = await poisAlong(route, chunk);
    if (pois.routeId === route.id) {
      pois.chunks[chunk] = found;
      store.save('pois', pois);
      if (view === 'ride' && rideRoute === route) map.showPois(currentPois());
    }
    poiWarned = false;
  } catch (err) {
    poiFailedAt = Date.now();
    if (!poiWarned) notify(err.message, true);
    poiWarned = true;
  } finally {
    poiBusy = false;
  }
}

/** The power the time estimates assume, and why. */
function estimatePower() {
  const s = session;
  if (s.status === 'riding' && s.smoothPowerW > 0) return { watts: s.smoothPowerW, why: 'your power over the last half minute' };
  if (s.avgPowerW > 0) return { watts: s.avgPowerW, why: "this ride's average so far" };
  const last = history.findLast((r) => r.avgPowerW > 0);
  if (last) return { watts: last.avgPowerW, why: "your last ride's average" };
  return { watts: GUESS_POWER_W, why: 'a guess until you start riding' };
}

/** "Near Hebden Bridge" if a town or village is close to that point on the route, else "Route km 54.2". */
function placeName(m) {
  let best = null;
  for (const p of currentPois()) {
    if ((p.kind === 'town' || p.kind === 'village') && Math.abs(p.atM - m) < 1500 && (!best || Math.abs(p.atM - m) < Math.abs(best.atM - m))) best = p;
  }
  return best ? `Near ${best.name}` : `Route km ${km1(m)}`;
}

function setGoal(goal) {
  session.goal = goal ? { m: goal.m, name: goal.name } : null;
  map.closePopup();
  saveSession();
  refreshPois(); // places round the goal, if we haven't got them yet
  render();
}

/** Clicked the map while riding: if it was on the road ahead, offer that spot as today's goal. */
function pickGoalOnMap([lat, lon]) {
  const reach = GOAL_CLICK_PX * map.metresPerPixel();
  const ahead = nearestOnRoute(rideRoute, lat, lon, session.positionM);
  if (ahead.offM <= reach && ahead.distanceM > session.positionM + 10) {
    const pos = positionAt(rideRoute, ahead.distanceM);
    offerGoal({ m: ahead.distanceM, name: placeName(ahead.distanceM), kind: 'On the route', lat: pos.lat, lon: pos.lon });
  } else if (nearestOnRoute(rideRoute, lat, lon).offM <= reach) {
    notify("You've ridden that bit already. Pick somewhere ahead of you.");
  }
}

map.onPoiClick((p) => offerGoal({ m: p.atM, name: p.name, kind: KINDS[p.kind], lat: p.lat, lon: p.lon, offM: p.offM }));

/** A box on the map: what this place is, how far and how long to get there, and a button to make it the goal. */
function offerGoal({ m, name, kind, lat, lon, offM = 0 }) {
  const box = document.createElement('div');
  box.className = 'goal-offer';
  const title = document.createElement('strong');
  title.textContent = name;
  const what = document.createElement('span');
  what.className = 'hint';
  what.textContent = offM > 100 ? `${kind}, ${offM < 1000 ? `${Math.round(offM / 10) * 10} m` : `${km1(offM)} km`} off the route` : kind;
  const how = document.createElement('span');
  box.append(title, what, how);

  const aheadM = m - session.positionM;
  if (aheadM <= 10) {
    how.textContent = aheadM > -10 ? "You're here." : `Passed ${km1(-aheadM)} km ago.`;
  } else {
    const { watts } = estimatePower();
    const secs = session.estimateRemainingS(watts, m);
    how.textContent = `${km1(aheadM)} km ahead` + (secs === null ? '' : ` · about ${duration(secs)} at ${Math.round(watts)} W`);
    const isGoal = session.goal && !session.goal.reached && Math.abs(session.goal.m - m) < 1;
    const b = document.createElement('button');
    b.className = isGoal ? 'small' : 'small primary';
    b.textContent = isGoal ? 'Clear the goal' : "Make this today's goal";
    b.addEventListener('click', () => setGoal(isGoal ? null : { m, name }));
    box.append(b);
  }
  map.popup(lat, lon, box);
}

$('profile-canvas').addEventListener('click', (e) => {
  if (view !== 'ride' || !rideRoute) return;
  const m = profileDistanceAt(e.currentTarget, rideRoute, e.offsetX);
  if (m === null) return;
  if (m <= session.positionM + 10) {
    notify("You've ridden that bit already. Pick somewhere ahead of you.");
    return;
  }
  setGoal({ m, name: placeName(m) });
  notify(`Today's goal: ${session.goal.name}, ${km1(m - session.positionM)} km ahead.`);
});

$('goal-clear').addEventListener('click', () => setGoal(null));

/** Distance, riding time and arrival time to today's goal (or the end of the route). */
function renderGoal() {
  const s = session;
  $('goal-card').hidden = !rideRoute;
  if (!rideRoute) return;

  const goal = s.goal;
  if (goal && !goal.reached && s.positionM >= goal.m) {
    goal.reached = true;
    saveSession();
    notify(`You've reached ${goal.name}. That's today's goal done!`);
    setStatus(`Goal reached: ${goal.name}. Keep going, or finish the ride to save your progress.`);
  }

  const targetM = goal ? goal.m : rideRoute.totalM;
  const toGoM = Math.max(0, targetM - s.positionM);
  const arrived = goal ? goal.reached : toGoM <= 0;
  $('goal-label').textContent = goal ? (goal.reached ? 'Goal reached ✓' : "Today's goal") : arrived ? 'Route complete ✓' : 'Heading for';
  $('goal-name').textContent = goal ? goal.name : 'the end of the route';
  $('goal-clear').hidden = !goal;
  $('goal-nums').hidden = arrived;

  let hint = '';
  if (arrived) {
    hint = goal ? 'Pick another place to carry on to, or finish the ride to save your progress.' : '';
  } else {
    const { watts, why } = estimatePower();
    const secs = s.estimateRemainingS(watts, targetM);
    const arriveMs = Date.now() + (secs ?? 0) * 1000;
    $('goal-dist').textContent = toGoM >= 100000 ? Math.round(toGoM / 1000) : km1(toGoM);
    $('goal-time').textContent = secs === null ? '–' : duration(secs);
    $('goal-eta').textContent = secs === null ? '–' : secs > 86400 ? '–' : wallClock(arriveMs);
    hint = `At ${Math.round(watts)} W, ${why}`;
    const otherZone = weather && weather.utcOffsetS !== -new Date(arriveMs).getTimezoneOffset() * 60;
    if (secs !== null && otherZone) hint += ` (${localTime(weather, arriveMs)} local time there)`;
    hint += '.';
    if (!goal) hint += ' Click a place on the map or the profile to set a goal for today.';
  }
  $('goal-hint').textContent = hint;
  $('goal-hint').hidden = !hint;

  map.showGoal(goal && !goal.reached && view === 'ride' ? positionAt(rideRoute, goal.m) : null);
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

// ---- Settings, style and map layers -----------------------------------------------

function saveSettings() {
  store.save('settings', settings);
}

const settingInputs = { 'set-circ': 'circumferenceM', 'set-mass': 'massKg', 'set-cda': 'cdaM2', 'set-crr': 'crr', 'set-wind': 'windFactor' };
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
    saveSettings();
  });
}

$('theme-select').value = settings.theme;
$('theme-select').addEventListener('change', (e) => {
  settings.theme = e.target.value;
  saveSettings();
  applyTheme(settings.theme);
});

function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  map.restyle();
  render();
}

document.querySelectorAll('input[name="map-base"]').forEach((radio) => {
  radio.checked = radio.value === settings.mapBase;
  radio.addEventListener('change', () => {
    settings.mapBase = radio.value;
    saveSettings();
    map.setBase(radio.value);
  });
});
$('terrain-toggle').checked = settings.terrain;
$('terrain-toggle').addEventListener('change', (e) => {
  settings.terrain = e.target.checked;
  saveSettings();
  map.setTerrain(settings.terrain);
});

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
      .slice(-30)
      .reverse()
      .map((r) => {
        const li = document.createElement('li');
        li.innerHTML = '<span class="name"></span><span class="nums"></span><span class="when"></span>';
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
  const scene = sceneRoute();
  const posM = scenePositionM();
  $('overview').hidden = !scene;
  $('profile-strip').hidden = !scene;
  $('stage').classList.toggle('has-profile', !!scene);
  if (scene) {
    const goal = view === 'ride' && session.goal && !session.goal.reached ? session.goal.m : null;
    drawProfile($('profile-canvas'), scene, posM, goal);
    drawOverview($('overview-canvas'), scene, posM, goal);
    $('overview-total').textContent = `Total distance: ${km1(scene.totalM)} km`;
  }

  // While you're riding, the other views wait (pause first)
  const riding = session.status === 'riding';
  document.querySelectorAll('[data-goto]').forEach((b) => {
    b.disabled = riding && b.dataset.goto !== 'ride';
    b.title = b.disabled ? 'Pause your ride first' : '';
  });

  if (view === 'ride') renderRide();
  renderWeather();
  renderStatusBar();
}

function renderRide() {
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
  renderGoal();

  $('ride-route-name').textContent = rideEntry?.name ?? 'Free ride: flat road';
  if (rideRoute) {
    const done = Math.min(s.positionM, rideRoute.totalM);
    $('ride-route-progress').textContent =
      `${km(done)} of ${km(rideRoute.totalM)} km (${Math.floor((done / rideRoute.totalM) * 100)}%), ` +
      `${Math.round(rideRoute.climbM)} m of climbing in total.`;
  } else {
    $('ride-route-progress').textContent = 'No route, so no hills. Pick one under Routes to ride it on the map.';
  }

  // Buttons follow the ride's state
  const inRide = s.status !== 'idle' || s.movingS > 0;
  $('start-btn').hidden = s.status === 'riding';
  $('start-btn').textContent = inRide ? 'Resume ride' : 'Start ride';
  $('pause-btn').hidden = s.status !== 'riding';
  $('finish-btn').hidden = !inRide;
  document.querySelectorAll('input[name="sensor"]').forEach((r) => (r.disabled = inRide));

  if (pos?.finished && s.status === 'riding') setStatus('Route complete. Finish the ride to save it.');

  if (pos) {
    map.showProgress(pos, bearingAt(rideRoute, s.positionM));
    followRider();
  }
  $('recentre-btn').hidden = !rideRoute || following;
  $('compass').title = view === 'ride' && rideRoute ? (headingUp ? 'Facing your direction: switch to north up' : 'North up: switch to facing your direction') : 'North up';
}

function renderStatusBar() {
  const riding = view === 'ride' && rideRoute;
  const pos = riding ? session.position : null;
  const where = pos ? [pos.lat, pos.lon] : cursor;
  $('sb-position').textContent = `Position: ${where ? dms(where[0], 'N', 'S') + ', ' + dms(where[1], 'E', 'W') : '–'}`;
  $('sb-altitude').textContent = `Altitude: ${pos ? `${Math.round(pos.ele)} m` : '–'}`;

  const scene = sceneRoute();
  let extra = '';
  if (pos) extra = `Gradient: ${(pos.grade * 100).toFixed(1)}%  ·  ${km(pos.distanceM)} of ${km(rideRoute.totalM)} km`;
  else if (scene) extra = `Route: ${km1(scene.totalM)} km, ${Math.round(scene.climbM)} m of climbing`;
  else if (view === 'plan') extra = 'Click the map to add points';
  $('sb-extra').textContent = extra;
  if (mapZoom === null) $('sb-zoom').textContent = 'Zoom: –';
}

function setStatus(text, isError = false) {
  const el = $('ride-status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

let toastTimer = null;
function notify(text, isError = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 8000 : 4000);
}

/** 3900 s → "1h 05m"; 2100 s → "35 min" */
function duration(seconds) {
  const mins = Math.round(seconds / 60);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

/** The time on your own clock, as "15:20". */
const wallClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const km = (m) => (m / 1000).toFixed(2);
const km1 = (m) => (m / 1000).toFixed(1);

function clock(seconds) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 51.4421 → 51°26′31.6″N */
function dms(value, pos, neg) {
  const a = Math.abs(value);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = ((a - d) * 60 - m) * 60;
  return `${d}°${String(m).padStart(2, '0')}′${s.toFixed(1).padStart(4, '0')}″${value >= 0 ? pos : neg}`;
}

// ---- Saving -----------------------------------------------------------------------

function saveSession() {
  if (session.movingS > 0) store.save('session', session.toJSON());
}

let lastSave = 0;
setInterval(() => {
  const now = performance.now();
  session.tick(now);
  applyWeather(); // cheap; picks up a new session, setting or fetch
  refreshWeather();
  refreshPois();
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

applyTheme(settings.theme);
map.setBase(settings.mapBase);
map.setTerrain(settings.terrain);
renderHistory();
if (hasUnfinishedRide()) {
  setStatus('Your unfinished ride was restored. Resume or finish it.');
  selectedId = rideEntry?.id ?? null;
} else {
  selectedId = library.find((e) => statusOf(e, displayedProgressM(e)) === 'active')?.id ?? null;
}
setView('home');
