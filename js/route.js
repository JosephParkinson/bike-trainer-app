// route.js: read a GPX file into a route, and find where you are along it.
//
// A route looks like:
//   { id, name, totalM, climbM, hasElevation,
//     points: [{ lat, lon, ele, d, grade }] }   d = metres from start, grade = smoothed gradient (0.05 = 5%)

const EARTH_RADIUS_M = 6371000;
const GRADE_WINDOW_M = 60; // look this far either side when working out gradient (GPS elevation is noisy)
const MAX_GRADE = 0.25;

export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error("That file couldn't be read as GPX. Check it's a .gpx file exported from a route planner.");
  }

  // Tracks (trkpt) are most common; planned routes sometimes use route points (rtept) instead.
  let nodes = [...doc.getElementsByTagName('trkpt')];
  if (nodes.length === 0) nodes = [...doc.getElementsByTagName('rtept')];
  if (nodes.length < 2) throw new Error('That GPX file has no track points to ride.');

  const nameNode = doc.querySelector('trk > name, rte > name, metadata > name');
  const name = nameNode?.textContent.trim() || 'Unnamed route';

  const points = nodes.map((n) => [
    parseFloat(n.getAttribute('lat')),
    parseFloat(n.getAttribute('lon')),
    parseFloat(n.getElementsByTagName('ele')[0]?.textContent),
  ]);
  return buildRoute(name, points);
}

/** Build a route from [[lat, lon, ele], ...]. Also used to rebuild a saved route. */
export function buildRoute(name, points_) {
  // Round first, so a route rebuilt from storage is identical (same id) to the one first loaded
  const rawPoints = points_.map((p) => [round(p[0], 5), round(p[1], 5), Number.isFinite(p[2]) ? round(p[2], 1) : NaN]);
  const hasElevation = rawPoints.some((p) => Number.isFinite(p[2]));
  let d = 0;
  let lastEle = 0;
  const points = rawPoints.map((p, i) => {
    if (i > 0) d += haversine(rawPoints[i - 1], p);
    const ele = Number.isFinite(p[2]) ? p[2] : lastEle;
    lastEle = ele;
    return { lat: p[0], lon: p[1], ele, d, grade: 0 };
  });

  const route = { name, points, totalM: d, hasElevation, climbM: 0 };

  // Gradient at each point: elevation change across a window around it.
  for (const p of points) {
    const a = Math.max(0, p.d - GRADE_WINDOW_M);
    const b = Math.min(d, p.d + GRADE_WINDOW_M);
    const g = b > a ? (eleAt(route, b) - eleAt(route, a)) / (b - a) : 0;
    p.grade = Math.max(-MAX_GRADE, Math.min(MAX_GRADE, g));
  }

  // Total climb, sampled every 25 m to ignore GPS jitter.
  let climb = 0;
  let prev = eleAt(route, 0);
  for (let x = 25; x <= d; x += 25) {
    const e = eleAt(route, x);
    if (e > prev) climb += e - prev;
    prev = e;
  }
  route.climbM = climb;
  route.id = `${name}|${points.length}|${Math.round(d)}`;
  return route;
}

/** Compact form for saving: [[lat, lon, ele], ...] rounded to ~1 m. */
export function serialiseRoute(route) {
  return {
    name: route.name,
    points: route.points.map((p) => [p.lat, p.lon, route.hasElevation ? p.ele : null]),
  };
}

/** Where you are after riding distanceM along the route. */
export function positionAt(route, distanceM) {
  const pts = route.points;
  const d = Math.max(0, Math.min(route.totalM, distanceM));
  const i = segmentIndex(pts, d);
  const a = pts[i];
  const b = pts[Math.min(i + 1, pts.length - 1)];
  const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
  return {
    index: i,
    lat: lerp(a.lat, b.lat, t),
    lon: lerp(a.lon, b.lon, t),
    ele: lerp(a.ele, b.ele, t),
    grade: lerp(a.grade, b.grade, t),
    distanceM: d,
    finished: distanceM >= route.totalM,
  };
}

/**
 * Compass bearing of the road at distanceM (degrees clockwise from north).
 * Measured from a little behind to a little further ahead, so GPS zig-zags don't make the map twitch.
 */
export function bearingAt(route, distanceM, behindM = 20, aheadM = 60) {
  const a = positionAt(route, distanceM - behindM);
  const b = positionAt(route, distanceM + aheadM);
  if (a.lat === b.lat && a.lon === b.lon) return 0;
  const toRad = Math.PI / 180;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) / toRad + 360) % 360;
}

/**
 * The point on the route nearest lat/lon: { distanceM (how far along), offM (metres off the route) }.
 * Only looks between fromM and toM, so on a loop you can ask for the next time you pass somewhere.
 */
export function nearestOnRoute(route, lat, lon, fromM = 0, toM = route.totalM) {
  const pts = route.points;
  // A flat projection around the point is plenty at these distances
  const kx = Math.cos(lat * (Math.PI / 180)) * 111320;
  const ky = 110540;
  let best = { distanceM: Math.max(0, Math.min(route.totalM, fromM)), offM: Infinity };
  const last = Math.min(pts.length - 1, segmentIndex(pts, Math.max(0, toM)) + 1);
  for (let i = segmentIndex(pts, Math.max(0, fromM)); i < last; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ax = (a.lon - lon) * kx, ay = (a.lat - lat) * ky;
    const dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * ky;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (off < best.offM) best = { distanceM: a.d + (b.d - a.d) * t, offM: off };
  }
  best.distanceM = Math.max(fromM, Math.min(toM, best.distanceM));
  return best;
}

function eleAt(route, d) {
  const pts = route.points;
  const i = segmentIndex(pts, d);
  const a = pts[i];
  const b = pts[Math.min(i + 1, pts.length - 1)];
  const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
  return lerp(a.ele, b.ele, t);
}

/** Binary search: index of the last point at or before distance d. */
function segmentIndex(pts, d) {
  let lo = 0;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid].d <= d) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Great-circle distance in metres between [lat, lon] pairs. */
function haversine(p1, p2) {
  const toRad = Math.PI / 180;
  const dLat = (p2[0] - p1[0]) * toRad;
  const dLon = (p2[1] - p1[1]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p1[0] * toRad) * Math.cos(p2[0] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

const lerp = (a, b, t) => a + (b - a) * t;
const round = (x, dp) => Math.round(x * 10 ** dp) / 10 ** dp;
