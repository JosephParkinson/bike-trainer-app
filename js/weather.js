// weather.js: live weather at a point on the route, from Open-Meteo (free, no key, needs internet).
// Wind feeds the physics (headwind slows you, tailwind helps); temperature, conditions and
// local time are just for interest.

const API = 'https://api.open-meteo.com/v1/forecast';
const R_DRY_AIR = 287.05; // J/(kg·K)

/**
 * Weather now at lat/lon:
 *   { tempC, description, windMs, windFromDeg, gustMs, pressureHpa, utcOffsetS, fetchedAt }
 * windMs is the forecast wind 10 m above the ground; windFromDeg is where it blows from (0 = north).
 */
export async function currentWeather(lat, lon) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    current: 'temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure',
    wind_speed_unit: 'ms',
    timezone: 'auto', // so utc_offset_seconds gives the local time there
  });
  let res;
  try {
    res = await fetch(`${API}?${params}`);
  } catch {
    throw new Error("Couldn't get the weather (no internet?). Riding in still air for now.");
  }
  if (!res.ok) throw new Error(`Couldn't get the weather (error ${res.status}). Riding in still air for now.`);
  const data = await res.json();
  const c = data.current;
  return {
    tempC: c.temperature_2m,
    description: describe(c.weather_code),
    windMs: c.wind_speed_10m,
    windFromDeg: c.wind_direction_10m,
    gustMs: c.wind_gusts_10m,
    pressureHpa: c.surface_pressure,
    utcOffsetS: data.utc_offset_seconds ?? 0,
    fetchedAt: Date.now(),
  };
}

/** Air density (kg/m³) from temperature and pressure. Cold, high-pressure air is thicker: more drag. */
export function airDensity(tempC, pressureHpa) {
  return (pressureHpa * 100) / (R_DRY_AIR * (tempC + 273.15));
}

/** Local time at the place the weather came from, as "14:32". */
export function localTime(weather, nowMs = Date.now()) {
  const t = new Date(nowMs + weather.utcOffsetS * 1000);
  return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
}

/** 225 → "SW" */
export function compassPoint(deg) {
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return points[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** WMO weather code → a few words. */
function describe(code) {
  if (code === 0) return 'Clear';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code <= 48) return 'Fog';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Showers';
  if (code <= 86) return 'Snow showers';
  return 'Thunderstorm';
}
