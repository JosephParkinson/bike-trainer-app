# Turbo Tracker

A web app for a Saris Fluid2 turbo trainer. It reads the trainer's speed sensor,
estimates your power, works out how far you'd have gone on a real road, and rides
you along a route on a map that follows you, turned to face the way you're going.

Until the trainer arrives, a **mock sensor** stands in for the real one.

The look borrows from the KDE Marble desktop globe: a side panel of collapsible
sections, a topographic map that starts as a globe, an overview inset, a compass rose
and a status bar. The whole app fits the window; the page never scrolls.

## Run it

From this folder:

```
python3 serve.py
```

Open http://localhost:8000 in Chrome. (The page needs a server, not a double-click,
because the JavaScript files import each other.) `serve.py` is Python's built-in server plus
one header that makes the browser check for changed files; with plain `python3 -m http.server`,
Chrome can run a stale cached script after an update and the buttons stop working.
If that ever happens, hard-reload with Ctrl+Shift+R.

Try it: **Load GPX** → `routes/richmond-park-sample.gpx`, pick it, **Ride this route**,
set the mock to 30 km/h and 60× faster, then **Start ride**.

On iPhone (later): push to GitHub, turn on GitHub Pages, open the link in Bluefy.

## The three views

- **Routes** (home): your saved routes, grouped into *In progress*, *Not ridden yet* and
  *Completed*. Pick one to see it on the map with its profile, then ride, edit, start over,
  rename or delete it. Also past rides (with CSV download) and rider/bike settings.
- **Plan a route**: click the map to add points; the route follows real roads between them
  and gets elevation, so gradients work. Drag points to move them. Search for a place to jump there.
- **Ride**: live numbers on the left; the map follows you. Tap the compass to switch between
  facing your direction (tilted, like a satnav) and north up. Drag the map to look around,
  then **Re-centre**. Other views are locked while you're pedalling: pause first.
  Live weather at your spot on the route: wind changes your road speed (headwind slows you,
  tailwind helps; untick **Wind affects speed** for still air), and you see the conditions,
  temperature and local time there, faint wind arrows across the map (plus a wind badge by the
  compass), and an estimated finish time.
- **Today's goal**: on a long route, pick where this ride ends. Click a place on the map (towns,
  villages, cafés, pubs, viewpoints, summits and passes along the route are marked), click the
  route itself, or click the elevation profile. The panel shows distance, riding time and arrival
  time to the goal (or to the end of the route if you haven't set one), at your current power,
  or your last ride's average before you start. A flag marks the goal on the map and profile.

## Files

```
├── index.html            page layout: title bar, side panel (one pane per view), map + overlays, status bar
├── css/
│   ├── base.css          layout and components (colours come from variables)
│   └── themes.css        the styles: globe (Marble), road book, cycle computer, enamel badge
├── js/
│   ├── main.js           glue: views, buttons, display, saving. No maths here.
│   ├── session.js        one ride: readings in, totals out
│   ├── ride.js           sensor readings → wheel speed and distance (handles rollover)
│   ├── physics.js        wheel speed → watts → road speed (with gradient)
│   ├── route.js          GPX parsing, position, gradient and bearing along the route
│   ├── library.js        saved routes (GPX and planned)
│   ├── planner.js        online routing (BRouter) and place search (Nominatim)
│   ├── weather.js        live weather (Open-Meteo), air density, local time
│   ├── pois.js           places along the route (OpenStreetMap, via Overpass)
│   ├── map.js            MapLibre map: browse, plan and follow modes
│   ├── overview.js       the whole-route inset in the map's corner
│   ├── profile.js        draws the elevation profile
│   ├── storage.js        save/load in the browser (localStorage)
│   ├── export.js         ride → CSV download
│   ├── mock-sensor.js    pretend sensor, same readings as the real one
│   └── sensor.js         the real Bluetooth sensor: TODO for when the trainer arrives
└── routes/
    └── richmond-park-sample.gpx   rough sample loop (not survey-accurate)
```

How a reading flows: sensor → `session.handleReading()` → `ride.js` (wheel distance)
→ `physics.js` (watts, road speed at the current gradient) → `route.js` (new position)
→ `main.js` redraws and the map follows.

## What's saved, and where

All in this browser on this device (`localStorage`):

- **Saved routes**, GPX and planned (planned ones keep their waypoints so you can edit them).
- **Route progress** per route, so a long route can take several rides.
- **Ride in progress**, every 5 s and when you pause or close the tab. Reload and it offers to resume.
- **Places along the route you're riding**, so they aren't fetched again.
- **Past rides** (summaries) and the **last ride's per-second data** for CSV export.
- **Settings**: style, map layer, 3D on/off, rider and bike numbers.

Clearing the browser's site data deletes all of it. Download CSVs of anything you want to keep.

## Online services

All free, no keys. The app still works without internet, just without a map or route planning.

- **Map tiles**: OpenTopoMap (Topo), Esri World Imagery (Satellite), OpenStreetMap (Streets).
- **Terrain** (3D and hill shading): AWS Terrain Tiles.
- **Routing**: BRouter (brouter.de). **Place search**: Nominatim (OpenStreetMap).
- **Weather**: Open-Meteo, fetched every 15 minutes or 5 km along the route.
- **Places along the route**: Overpass (OpenStreetMap data), 20 km of route at a time, up to
  60 km ahead of you and round today's goal. If the main server is busy, two mirrors are tried.
- **MapLibre GL** and fonts load from CDNs.

These are community services with fair-use limits. Fine for one person; don't hammer them.

## Things to know

- **The power curve is a placeholder.** `FLUID2_CURVE` in `physics.js` is a fit to two
  riders' power-meter logs from forums. Calibrate it for your setup and replace it.
- **No momentum yet.** Road speed changes instantly with gradient. Adding inertia
  (integrating force over mass) would make crests and dips feel more real.
- **Wind is simplified.** Only the part blowing along the road counts (crosswind is ignored),
  and forecast wind (10 m up) is scaled to rider height by the *Wind at rider height* setting
  (0.6 by default, open country). The finish estimate assumes today's wind along the whole route.
- **A GPX file without elevation rides flat.** Planned routes always get elevation from BRouter.

## When the trainer arrives

Fill in the TODOs in `js/sensor.js`. It has to call `onReading({ wheelRevs, wheelEventTime })`
exactly like `mock-sensor.js`, and then nothing else needs to change.
