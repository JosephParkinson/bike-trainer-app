# Turbo Tracker

A web app for a Saris Fluid2 turbo trainer. It reads the trainer's speed sensor,
estimates your power, works out how far you'd have gone on a real road, and rides
you along a GPX route with an elevation profile and a map.

Until the trainer arrives, a **mock sensor** stands in for the real one.

## Run it

```
cd turbo-tracker
python3 -m http.server 8000
```

Open http://localhost:8000 in Chrome. (The page needs a server, not a double-click,
because the JavaScript files import each other.)

Try it: **Load GPX** → `routes/richmond-park-sample.gpx`, set the mock to 30 km/h and
60× faster, then **Start ride**.

On iPhone (later): push to GitHub, turn on GitHub Pages, open the link in Bluefy.

## Files

```
turbo-tracker/
├── index.html            page layout
├── css/
│   ├── base.css          layout and components (colours come from variables)
│   └── themes.css        the three styles: road book, cycle computer, enamel badge
├── js/
│   ├── main.js           glue: buttons, display, saving. No maths here.
│   ├── session.js        one ride: readings in, totals out
│   ├── ride.js           sensor readings → wheel speed and distance (handles rollover)
│   ├── physics.js        wheel speed → watts → road speed (with gradient)
│   ├── route.js          GPX parsing, position and gradient along the route
│   ├── profile.js        draws the elevation profile
│   ├── map.js            Leaflet map with your position
│   ├── storage.js        save/load in the browser (localStorage)
│   ├── export.js         ride → CSV download
│   ├── mock-sensor.js    pretend sensor, same readings as the real one
│   └── sensor.js         the real Bluetooth sensor: TODO for when the trainer arrives
└── routes/
    └── richmond-park-sample.gpx   rough sample loop (not survey-accurate)
```

How a reading flows: sensor → `session.handleReading()` → `ride.js` (wheel distance)
→ `physics.js` (watts, road speed at the current gradient) → `route.js` (new position)
→ `main.js` redraws.

## What's saved, and where

All in this browser on this device (`localStorage`):

- **Ride in progress**, every 5 s and when you pause or close the tab. Reload and it offers to resume.
- **Route progress** per route, so a long route can take several rides.
- **Past rides** (summaries) and the **last ride's per-second data** for CSV export.
- **Settings** and your chosen style.

Clearing the browser's site data deletes all of it. Download CSVs of anything you want to keep.

## Things to know

- **The power curve is a placeholder.** `FLUID2_CURVE` in `physics.js` is a fit to two
  riders' power-meter logs from forums. Calibrate it for your setup and replace it.
- **No momentum yet.** Road speed changes instantly with gradient. Adding inertia
  (integrating force over mass) would make crests and dips feel more real.
- **The map and fonts need internet.** Without it the app still works, with system fonts and no map.

## When the trainer arrives

Fill in the TODOs in `js/sensor.js`. It has to call `onReading({ wheelRevs, wheelEventTime })`
exactly like `mock-sensor.js`, and then nothing else needs to change.
