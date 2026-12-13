// pois.js: places along a route worth stopping at (towns, villages, cafés, pubs, viewpoints,
// summits and passes), from OpenStreetMap via the Overpass API (free, no key, needs internet).
// Long routes are fetched in chunks, a little at a time as you need them. No page code.

import { positionAt, nearestOnRoute } from './route.js';

// Public Overpass servers are often busy; if one turns us away, ask the next
const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
export const CHUNK_M = 20000;  // one request covers this much of the route
const LINE_STEP_M = 250;       // the route is sent as a line through a point every so often

/** What each kind is called, for labels. */
export const KINDS = {
  town: 'Town',
  village: 'Village',
  cafe: 'Café',
  pub: 'Pub',
  viewpoint: 'Viewpoint',
  peak: 'Summit',
  pass: 'Pass',
};

// How far off the road each kind may be. Towns sprawl; a café has to be on your way.
const REACH_M = { town: 1500, village: 1200, cafe: 150, pub: 150, viewpoint: 300, peak: 300, pass: 150 };

/**
 * Places along chunk number `chunk` of the route:
 *   [{ id, kind, name, lat, lon, atM, offM }]   atM = where on the route they are, offM = how far off it
 */
export async function poisAlong(route, chunk) {
  const fromM = chunk * CHUNK_M;
  const toM = Math.min(route.totalM, fromM + CHUNK_M);
  const line = [];
  for (let d = fromM; ; d += LINE_STEP_M) {
    const p = positionAt(route, Math.min(d, toM));
    line.push(`${p.lat.toFixed(5)},${p.lon.toFixed(5)}`);
    if (d >= toM) break;
  }
  const around = (m) => `node(around:${m},${line.join(',')})`;
  const query = `[out:json][timeout:25];(
${around(REACH_M.town)}[place~"^(city|town)$"][name];
${around(REACH_M.village)}[place=village][name];
${around(REACH_M.cafe)}[amenity~"^(cafe|pub)$"];
${around(REACH_M.viewpoint)}[tourism=viewpoint];
${around(REACH_M.peak)}[natural=peak][name];
${around(REACH_M.pass)}[mountain_pass=yes];
);out;`;

  let data = null;
  let problem = 'no internet?';
  for (const url of SERVERS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }) });
      if (!res.ok) {
        problem = `error ${res.status}`;
        continue;
      }
      const answer = await res.json(); // a server in trouble may send an HTML page instead: next
      // Overpass reports some failures (timeouts, bans, broken databases) inside a 200 answer.
      // Don't take those as "nothing here", or the empty answer would be kept.
      if (answer.error || /error/i.test(answer.remark ?? '') || !Array.isArray(answer.elements)) {
        problem = 'the server is busy';
        continue;
      }
      data = answer;
      break;
    } catch {
      /* try the next one */
    }
  }
  if (!data) throw new Error(`Couldn't get places along the route (${problem}). Trying again shortly.`);

  const found = [];
  for (const el of data.elements ?? []) {
    const kind = kindOf(el.tags ?? {});
    if (!kind) continue;
    // Look a little either side of the chunk so a place near the join still snaps to the right spot
    const near = nearestOnRoute(route, el.lat, el.lon, fromM - 2000, toM + 2000);
    if (near.distanceM < fromM || (near.distanceM >= toM && toM < route.totalM)) continue; // the next chunk has it
    if (near.offM > REACH_M[kind] + 100) continue;
    found.push({
      id: el.id,
      kind,
      name: el.tags.name || KINDS[kind],
      lat: el.lat,
      lon: el.lon,
      atM: Math.round(near.distanceM),
      offM: Math.round(near.offM),
    });
  }
  return found;
}

function kindOf(tags) {
  if (tags.place === 'city' || tags.place === 'town') return 'town';
  if (tags.place === 'village') return 'village';
  if (tags.amenity === 'cafe') return 'cafe';
  if (tags.amenity === 'pub') return 'pub';
  if (tags.tourism === 'viewpoint') return 'viewpoint';
  if (tags.mountain_pass === 'yes') return 'pass';
  if (tags.natural === 'peak') return 'peak';
  return null;
}
