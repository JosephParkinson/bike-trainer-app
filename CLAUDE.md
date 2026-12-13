# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Turbo Tracker: a browser app for a Saris Fluid2 turbo trainer. It reads a wheel-speed sensor, estimates power, converts that to equivalent road speed, and moves the rider along a route on a MapLibre map that follows them heading-up. Routes come from GPX files or are planned in-app on the map. The real Bluetooth sensor is not written yet; a mock sensor stands in.

## Running

Plain ES modules, no build step, no package.json, no dependencies to install, no test suite or linter.

```
python3 serve.py              # http://localhost:8000; optional port argument
```

`serve.py` adds `Cache-Control: no-cache`; plain `python3 -m http.server` lets Chrome heuristically cache modules, so after edits the browser can run an old `main.js` against a new `index.html` and die at startup (dead buttons). Open http://localhost:8000 in Chrome (a server is required because the modules import each other; `file://` won't work). Quick manual check: **Load GPX** → `routes/richmond-park-sample.gpx`, select it, **Ride this route**, mock at 30 km/h and 60×, **Start ride**.

`node --check js/<file>.js` catches syntax errors. Test with **existing saved data too**, not just a fresh browser: start-up code (`restoreSession`, `loadLibrary` migration) runs differently when localStorage has a saved session/route from an older version. For visual checks, Playwright can drive headless Chromium; WebGL (MapLibre) needs `--use-angle=swiftshader --enable-unsafe-swiftshader`.

## UI constraints (from the user)

- **The page must never scroll.** `.app` is a fixed `100dvh` grid (title bar / side panel + map / status bar). Long content scrolls only inside its own `<details class="section">`. Check new UI at 1366×768.
- The look is modelled on **KDE Marble** (the `marble` theme, the default): accordion side panel, topo map on a globe, overview inset top-left, compass rose top-right, status bar with position/altitude/zoom.

## Architecture

Data flow per sensor packet:

```
sensor (mock-sensor.js | sensor.js)
  → main.js onReading → Session.handleReading()      (session.js)
      → WheelTracker.update()                          (ride.js: wheel metres/seconds)
      → trainerPower() → roadSpeed(power, gradient)    (physics.js)
      → positionAt(route, startM + roadM)              (route.js: position, ele, grade)
  → main.js render() every 500 ms: stats, profile.js, overview.js, map.showProgress/follow
```

Layering rules the code follows:
- **`main.js` is glue only**: views, DOM, autosave, theme. No maths.
- **`session.js`, `ride.js`, `physics.js`, `route.js` have no page code** (except `parseGpx` using `DOMParser`).
- **`map.js` is the only file that knows about MapLibre.** It exposes a small API (`showRoute`, `showProgress`, `follow`, `showWaypoints`, `setBase`, `setTerrain`, `onClick`/`onView`/`onUserMove`, …) and an offline stub with the same methods. Layer calls are queued with `later(key, fn)` until the style loads, keeping only the latest call per key.
- **Sensor contract**: any sensor is an object with `connect(onReading)` / `disconnect()` that calls `onReading({ wheelRevs, wheelEventTime })`, matching the BLE Cycling Speed and Cadence (0x1816 / 0x2A5B) wheel fields. `wheelRevs` is a uint32 cumulative count; `wheelEventTime` is uint16 in 1/1024 s and wraps every 64 s. `ride.js` handles both wraps. The real sensor in `js/sensor.js` (TODOs + `parseMeasurement`) should drop in without changing anything else.

Views (`main.js`): `home` (saved routes), `plan` (route planner), `ride`. `setView()` swaps the side-panel pane (`[data-pane]`), the map mode and the overlays. `sceneRoute()`/`scenePositionM()` decide which route the profile, overview and status bar describe in each view. Other views are locked while `session.status === 'riding'`.

Routes and progress:
- `library.js` holds saved routes (`routes` key): `{ id, name, source: 'gpx'|'drawn', points: [[lat,lon,ele|null]], totalM, climbM, waypoints?, profile? }`. `routeFor(entry)` builds the full route and **overrides `route.id` with `entry.id`**, since `progress`, the saved `session.routeId` and history all key on it. An entry migrated from the pre-library single `route` key keeps its old `buildRoute` id so old progress still matches.
- Route status (todo/active/done) is derived from `progress[id]`, or from the live session if an unfinished ride is on that route (`displayedProgressM`).
- Only one session exists at a time; `chooseRide()` asks to finish (save) an unfinished ride before switching routes.
- `Session` tracks `wheelM` (tyre on roller) and `roadM` (simulated road); route position is `startM + roadM`, with `startM` from saved progress.

Weather: `weather.js` fetches Open-Meteo current conditions at the rider's route position (`refreshWeather()` in `main.js`: every 15 min or 5 km, retry after 2 min on failure). `applyWeather()` hands the session `{ windMs (already × settings.windFactor), windFromDeg, rho }`, or `null` for still air (wind toggle off, no route, or no data). `Session.headwindAt(d)` takes the wind component along `bearingAt` (crosswind ignored); `roadSpeed` uses air speed `v + headwind` with signed drag. `Session.estimateRemainingS(power)` integrates the rest of the route in 100 m steps at the ~30 s smoothed power (`smoothPowerW`). Weather isn't saved with the session; it's re-fetched. `map.showWind()` draws the faint ground-level wind arrows (a symbol layer on a fixed lat/lon grid that only rebuilds when the grid's cell range changes, hidden below zoom 10 because one reading only covers a few km); arrow colour is `--wind-arrows` per theme.

Today's goal and places: `session.goal` is `{ m, name, reached? }` (metres along the route) or null for the route's end; it is saved with the session and cleared by a new one. `renderGoal()` in `main.js` shows distance/time/arrival to it using `estimateRemainingS(power, toM)`; `estimatePower()` picks the power (30 s smoothed, then this ride's average, then the last ride's, then 150 W). Goals are set from a place popup (`offerGoal`), a click on the road ahead (`nearestOnRoute` in `route.js`, within 40 px), or a click on the profile (`profileDistanceAt`). `pois.js` fetches places from Overpass in 20 km route chunks (`refreshPois()`: 60 km ahead plus the goal's chunk, one request at a time) and caches them for one route under the `pois` key; answers carrying an Overpass error are rejected so an empty chunk is never cached by mistake. POI icons are a symbol layer drawn on canvas in `map.js` (no glyphs: the style has no font server); towns from zoom 8, the rest from zoom 11.

Planner: `planner.js` calls BRouter (`brouter.de`, GeoJSON with elevation per point) and Nominatim. `computePlan()` is debounced and uses a sequence number so stale responses are dropped.

Other details:
- `physics.js`: `FLUID2_CURVE` is a **placeholder** power curve awaiting calibration. `roadSpeed` is steady-state (no momentum); headwind and air density are optional inputs.
- `route.js`: gradient smoothed over ±60 m, clamped to 25%. `bearingAt()` looks 20 m back and 60 m ahead so the heading-up map doesn't twitch.
- `storage.js`: all persistence is `localStorage` under the `turbo-tracker.` prefix (`settings`, `routes`, `progress`, `session`, `history`, `lastRide`, `pois`).
- Themes: `css/base.css` uses only CSS variables; `css/themes.css` has one block per `[data-theme]` (`marble`, `roadbook`, `computer`, `enamel`). Every theme must define every variable, including the `--map-*` raster tints (applied by `map.restyle()` as MapLibre paint properties, not CSS filters) and route/compass/waypoint colours. Adding a style = a block there + an `<option>` in `index.html`.
- Online dependencies (all keyless): MapLibre GL 5 + fonts from CDNs, OpenTopoMap / Esri / OSM tiles, AWS terrarium DEM tiles, BRouter, Nominatim, Open-Meteo.

Target platforms: Chrome on desktop now; later iPhone via GitHub Pages + the Bluefy browser (for Web Bluetooth). Below 760 px wide the layout stacks map over panel.
