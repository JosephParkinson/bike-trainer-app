// library.js: your saved routes (loaded GPX files and routes planned on the map).
// Each entry is stored in localStorage under 'routes' as:
//   { id, name, source: 'gpx' | 'drawn', points: [[lat, lon, ele|null]], totalM, climbM, addedAt,
//     lastRiddenAt?, waypoints?: [[lat, lon]], profile? }   (waypoints and profile only for drawn routes)
// Progress along each route is kept separately, in 'progress', keyed by the entry's id.

import * as store from './storage.js';
import { buildRoute, serialiseRoute } from './route.js';

export function loadLibrary() {
  const entries = store.load('routes', null);
  if (entries) return entries;

  // Before the library there was one route at a time, under 'route'. Bring it across,
  // keeping its old id so its saved progress and any unfinished ride still match.
  const migrated = [];
  const old = store.load('route', null);
  if (old) {
    const r = buildRoute(old.name, old.points);
    migrated.push(entryFrom(r, { id: r.id, source: 'gpx' }));
  }
  if (saveLibrary(migrated)) store.remove('route');
  return migrated;
}

export function saveLibrary(entries) {
  return store.save('routes', entries);
}

/** A new entry from [[lat, lon, ele]] points. */
export function makeEntry({ name, source, points, waypoints, profile }) {
  const r = buildRoute(name, points);
  return entryFrom(r, { id: newId(), source, waypoints, profile });
}

function entryFrom(route, { id, source, waypoints, profile }) {
  const entry = {
    id,
    name: route.name,
    source,
    points: serialiseRoute(route).points,
    totalM: route.totalM,
    climbM: route.climbM,
    addedAt: new Date().toISOString(),
  };
  if (waypoints) entry.waypoints = waypoints.map((w) => [...w]);
  if (profile) entry.profile = profile;
  return entry;
}

const built = new WeakMap();

/** The full route (with distances and gradients) for an entry. Built once per entry object. */
export function routeFor(entry) {
  let route = built.get(entry);
  if (!route) {
    route = buildRoute(entry.name, entry.points);
    route.id = entry.id; // progress and sessions are keyed by the entry, so renaming doesn't lose them
    built.set(entry, route);
  }
  return route;
}

/** 'todo' (not started), 'active' (part ridden) or 'done' (ridden to the end). */
export function statusOf(entry, doneM) {
  if (!(doneM > 0)) return 'todo';
  if (doneM >= entry.totalM - 1) return 'done';
  return 'active';
}

function newId() {
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
