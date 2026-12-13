// storage.js: save and load from the browser's localStorage.
// Everything lives on this device, in this browser. Clearing site data deletes it.
//
// Keys used by the app:
//   settings  theme, wheel size, rider/bike numbers
//   route     the loaded route (compact points)
//   progress  { routeId: metres ridden so far }, so long routes can span several rides
//   session   the ride in progress, saved every few seconds so a reload can resume it
//   history   finished rides (summaries)
//   lastRide  per-second samples of the most recent finished ride, for CSV export
//   routes    saved routes (library.js)
//   pois      places along the route being ridden (pois.js), by 20 km chunk, so they aren't fetched twice

const PREFIX = 'turbo-tracker.';

export function load(key, fallback) {
  try {
    const text = localStorage.getItem(PREFIX + key);
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

/** Returns false if the save failed (e.g. storage full or disabled). */
export function save(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`Couldn't save ${key}:`, err);
    return false;
  }
}

export function remove(key) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* nothing to do */
  }
}
