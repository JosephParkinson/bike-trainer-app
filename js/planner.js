// planner.js: the online services used when planning a route on the map.
//   BRouter (brouter.de)      follows real roads between your waypoints, and gives elevation for every point
//   Nominatim (OpenStreetMap) finds a place by name, so you can jump the map there
// Both are free, need no key, and need an internet connection. Riding a saved route doesn't.

const BROUTER = 'https://brouter.de/brouter';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** BRouter profiles offered in the planner. */
export const PROFILES = {
  fastbike: 'Road bike',
  'fastbike-lowtraffic': 'Road bike, quiet roads',
  trekking: 'Touring (mixed surfaces)',
  gravel: 'Gravel',
  shortest: 'Shortest',
};

/**
 * Route along roads through waypoints [[lat, lon], ...].
 * Returns points [[lat, lon, ele], ...] ready for buildRoute().
 */
export async function routeBetween(waypoints, profile = 'fastbike') {
  const lonlats = waypoints.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join('|');
  const url = `${BROUTER}?lonlats=${lonlats}&profile=${encodeURIComponent(profile)}&alttype=0&format=geojson`;

  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error("Couldn't reach the routing service. Planning a route needs an internet connection.");
  }
  const text = await res.text();
  if (!res.ok) {
    // BRouter explains itself in plain text, e.g. "from-position not mapped in existing datafile"
    const reason = /not mapped|no track found|position not mapped/i.test(text)
      ? 'One of your points is too far from a road. Move it closer to one.'
      : text.trim().slice(0, 160) || `error ${res.status}`;
    throw new Error(`No route found. ${reason}`);
  }

  const coords = JSON.parse(text).features?.[0]?.geometry?.coordinates ?? [];
  if (coords.length < 2) throw new Error('No route found between those points.');
  return coords.map(([lon, lat, ele]) => [lat, lon, Number.isFinite(ele) ? ele : null]);
}

/** Up to five places matching a search, as [{ name, lat, lon }]. */
export async function searchPlace(query) {
  let res;
  try {
    res = await fetch(`${NOMINATIM}?format=json&limit=5&q=${encodeURIComponent(query)}`);
  } catch {
    throw new Error("Couldn't reach the place search. It needs an internet connection.");
  }
  if (!res.ok) throw new Error(`Place search failed (error ${res.status}).`);
  const results = await res.json();
  return results.map((r) => ({ name: r.display_name, lat: Number(r.lat), lon: Number(r.lon) }));
}
