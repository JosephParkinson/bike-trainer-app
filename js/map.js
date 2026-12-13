// map.js: the map, drawn with MapLibre GL. Used three ways:
//   browse  show a saved route, north up
//   plan    click to add waypoints, drag them to move them, see the route as it's worked out
//   ride    follow your position along the route, turned to face the way you're going (like a satnav)
// In ride mode it also shows places to stop along the route, and a flag at today's goal.
// It starts as a globe and flattens as you zoom in. Base maps, terrain and hill shading are online tiles;
// if MapLibre didn't load (no internet), the rest of the app carries on without a map.

const BASES = {
  topo: {
    tiles: ['a', 'b', 'c'].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
    maxzoom: 17,
    attribution: 'Map data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM · Style © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  },
  satellite: {
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
  },
  streets: {
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
};

// Elevation tiles, for 3D terrain and hill shading (two copies: MapLibre wants separate sources for each)
const DEM = {
  type: 'raster-dem',
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: 15,
  attribution: 'Elevation: <a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a>',
};

const START = { center: [-2.5, 53.8], zoom: 3.6 }; // the UK, on the globe
const RIDE_PITCH = 55;
// Wind arrows: one weather reading covers a few km, so they only show when zoomed in that far
const WIND_MIN_ZOOM = 10;
const WIND_SPACING_PX = 120; // roughly, on a flat map; arrows sit on a fixed grid so they don't slide as you move
const WIND_MAX_ARROWS = 1500;
const TERRAIN_EXAGGERATION = 1.3;
// Places along the route: towns from this zoom, cafés and the rest only closer in
const POI_LAYERS = ['pois-places', 'pois-stops'];
const POI_ICON = { town: 'place', village: 'place', cafe: 'cafe', pub: 'pub', viewpoint: 'view', peak: 'peak', pass: 'peak' };

export function createMap(element) {
  const ml = window.maplibregl;
  if (!ml) {
    element.classList.add('offline');
    element.textContent = "The map couldn't load. It needs an internet connection; everything else still works.";
    return offlineStub();
  }

  const map = new ml.Map({
    container: element,
    style: baseStyle(),
    center: START.center,
    zoom: START.zoom,
    minZoom: 1.5, // the whole globe, comfortably filling the view
    maxPitch: 70,
    attributionControl: { compact: true },
  });
  map.addControl(new ml.ScaleControl({ maxWidth: 140, unit: 'metric' }), 'bottom-left');

  // Anything that touches layers waits for the style to load. Only the latest call of each kind is kept.
  let loaded = false;
  const pending = new Map();
  const later = (key, fn) => (loaded ? fn() : pending.set(key, fn));
  map.on('load', () => {
    addRouteLayers();
    loaded = true;
    for (const fn of pending.values()) fn();
    pending.clear();
  });

  let coords = []; // the shown route as [lon, lat]

  // You: an arrow that points along the road
  const youEl = document.createElement('div');
  youEl.className = 'you-marker';
  youEl.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14"/><path d="M16 5 L24.5 25 L16 20.5 L7.5 25 Z"/></svg>';
  const you = new ml.Marker({ element: youEl, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([0, 0]);

  // Today's goal: a flag on the route
  const goalEl = document.createElement('div');
  goalEl.className = 'goal-marker';
  goalEl.innerHTML = '<svg viewBox="0 0 26 32" aria-hidden="true"><path class="pole" d="M4 31V3"/><path class="flag" d="M4 3h17l-4.5 5.5L21 14H4z"/></svg>';
  const goal = new ml.Marker({ element: goalEl, anchor: 'bottom-left', offset: [-4, 0] }).setLngLat([0, 0]);
  let goalKey = '';

  let poiById = new Map();
  let popup = null;

  let waypointMarkers = [];
  let wind = null; // { fromDeg, ms } while wind arrows are shown
  let windGridKey = '';

  function addRouteLayers() {
    map.addSource('route', { type: 'geojson', data: empty() });
    map.addSource('done', { type: 'geojson', data: empty() });
    const layout = { 'line-join': 'round', 'line-cap': 'round' };
    const width = (lo, hi) => ['interpolate', ['linear'], ['zoom'], 6, lo, 16, hi];
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout, paint: { 'line-width': width(4, 11) } });
    map.addLayer({ id: 'route-todo', type: 'line', source: 'route', layout, paint: { 'line-width': width(2.5, 6) } });
    map.addLayer({ id: 'route-done', type: 'line', source: 'done', layout, paint: { 'line-width': width(3, 7) } });

    // Wind arrows lie flat on the ground beneath the route, turning and tilting with the map
    map.addSource('wind', { type: 'geojson', data: empty() });
    map.addLayer(
      {
        id: 'wind-arrows',
        type: 'symbol',
        source: 'wind',
        minzoom: WIND_MIN_ZOOM,
        layout: {
          'icon-image': 'wind-arrow',
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': false, // far away, where the tilted grid bunches up, arrows thin out
          'icon-padding': 8,
        },
        paint: { 'icon-opacity': 0.4 },
      },
      'route-casing',
    );
    map.on('moveend', updateWindGrid);

    map.addSource('pois', { type: 'geojson', data: empty() });
    const poiLayout = { 'icon-image': ['concat', 'poi-', ['get', 'icon']], 'icon-allow-overlap': false, 'icon-padding': 2 };
    map.addLayer({ id: 'pois-places', type: 'symbol', source: 'pois', minzoom: 8, filter: ['==', ['get', 'icon'], 'place'], layout: poiLayout });
    map.addLayer({ id: 'pois-stops', type: 'symbol', source: 'pois', minzoom: 11, filter: ['!=', ['get', 'icon'], 'place'], layout: poiLayout });
    for (const id of POI_LAYERS) {
      map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
    }
    restyle();
  }

  /** The arrow image, in the theme's colour: a thin shaft with an open head, pointing up. */
  function drawWindArrow(colour) {
    const scale = 2;
    const size = 32 * scale;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(16, 28);
    ctx.lineTo(16, 5);
    ctx.moveTo(10.5, 11);
    ctx.lineTo(16, 5);
    ctx.lineTo(21.5, 11);
    ctx.stroke();
    const image = ctx.getImageData(0, 0, size, size);
    if (map.hasImage('wind-arrow')) map.updateImage('wind-arrow', image);
    else map.addImage('wind-arrow', image, { pixelRatio: scale });
  }

  /** Little round badges for places along the route, drawn in the theme's colours. */
  function drawPoiIcons(fill, ink) {
    const glyphs = {
      place(c) { c.moveTo(6.5, 11); c.lineTo(11, 6.5); c.lineTo(15.5, 11); c.moveTo(8, 9.8); c.lineTo(8, 15); c.lineTo(14, 15); c.lineTo(14, 9.8); },
      cafe(c) {
        c.moveTo(6.5, 8.5); c.lineTo(6.5, 12.5); c.quadraticCurveTo(6.5, 15, 9, 15); c.lineTo(11, 15);
        c.quadraticCurveTo(13.5, 15, 13.5, 12.5); c.lineTo(13.5, 8.5); c.closePath();
        c.moveTo(13.5, 9.5); c.bezierCurveTo(16.5, 9.5, 16.5, 13, 13.5, 13);
      },
      pub(c) { c.moveTo(7.5, 6.5); c.lineTo(8.5, 15.5); c.lineTo(13.5, 15.5); c.lineTo(14.5, 6.5); c.closePath(); c.moveTo(7.9, 9.5); c.lineTo(14.1, 9.5); },
      view(c) { c.moveTo(5, 11); c.quadraticCurveTo(11, 4.5, 17, 11); c.quadraticCurveTo(11, 17.5, 5, 11); c.moveTo(13, 11); c.arc(11, 11, 2, 0, Math.PI * 2); },
      peak(c) { c.moveTo(5.5, 15); c.lineTo(11, 6.5); c.lineTo(16.5, 15); c.closePath(); },
    };
    const scale = 2;
    const size = 22;
    for (const [name, draw] of Object.entries(glyphs)) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.arc(11, 11, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = ink;
      ctx.stroke();
      ctx.beginPath();
      draw(ctx);
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      const image = ctx.getImageData(0, 0, size * scale, size * scale);
      const id = `poi-${name}`;
      if (map.hasImage(id)) map.updateImage(id, image);
      else map.addImage(id, image, { pixelRatio: scale });
    }
  }

  /** Arrows on a fixed lat/lon grid over the view, spaced to suit the zoom level. */
  function updateWindGrid() {
    if (!loaded) return;
    if (!wind || map.getZoom() < WIND_MIN_ZOOM) {
      if (windGridKey) map.getSource('wind').setData(empty());
      windGridKey = '';
      return;
    }
    const b = map.getBounds();
    const south = Math.max(b.getSouth(), -85);
    const north = Math.min(b.getNorth(), 85);
    const midLat = ((south + north) / 2) * (Math.PI / 180);
    // Whole zoom levels only, so the grid doesn't change while you zoom within one
    let lonStep = (WIND_SPACING_PX * 360) / (512 * 2 ** Math.floor(map.getZoom()));
    while (((b.getEast() - b.getWest()) / lonStep) * ((north - south) / (lonStep * Math.cos(midLat))) > WIND_MAX_ARROWS) lonStep *= 2;
    const latStep = lonStep * Math.cos(midLat);

    const i0 = Math.floor(b.getWest() / lonStep), i1 = Math.ceil(b.getEast() / lonStep);
    const j0 = Math.floor(south / latStep), j1 = Math.ceil(north / latStep);
    const key = `${lonStep}|${i0}|${i1}|${j0}|${j1}|${wind.fromDeg}`;
    if (key === windGridKey) return; // same arrows as last time: leave them be (no flicker)
    windGridKey = key;

    const rotate = (wind.fromDeg + 180) % 360; // arrows point where the wind blows to
    const features = [];
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        // nudge every other row across, so it reads as a field rather than a grid
        const lon = (i + (j % 2 ? 0.5 : 0)) * lonStep;
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, j * latStep] } });
      }
    }
    map.setLayoutProperty('wind-arrows', 'icon-rotate', rotate);
    // A little bigger in a stronger wind
    map.setLayoutProperty('wind-arrows', 'icon-size', 0.85 + (Math.min(wind.ms, 15) / 15) * 0.5);
    map.getSource('wind').setData({ type: 'FeatureCollection', features });
  }

  function restyle() {
    later('restyle', () => {
      const css = getComputedStyle(document.documentElement);
      const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
      const num = (name, fallback) => Number(v(name, fallback));
      map.setPaintProperty('route-casing', 'line-color', v('--route-casing', '#fff'));
      map.setPaintProperty('route-todo', 'line-color', v('--route-todo', '#1f5fbf'));
      map.setPaintProperty('route-done', 'line-color', v('--route-done', '#f08c00'));
      drawWindArrow(v('--wind-arrows', '#1d2b44'));
      drawPoiIcons(v('--wp-via', '#2c76c7'), '#fff');
      for (const name of Object.keys(BASES)) {
        const id = `base-${name}`;
        map.setPaintProperty(id, 'raster-saturation', num('--map-saturation', 0));
        map.setPaintProperty(id, 'raster-contrast', num('--map-contrast', 0));
        map.setPaintProperty(id, 'raster-brightness-min', num('--map-brightness-min', 0));
        map.setPaintProperty(id, 'raster-brightness-max', num('--map-brightness-max', 1));
      }
    });
  }

  function fitCoords(list, padding) {
    const bounds = new ml.LngLatBounds(list[0], list[0]);
    for (const c of list) bounds.extend(c);
    map.fitBounds(bounds, { padding, bearing: 0, pitch: 0, maxZoom: 15, duration: 900 });
  }

  return {
    /** Draw a route (or clear it with null). marker: show your arrow. fit: zoom to the whole route. */
    showRoute(route, { fit = true, marker = true, padding = 60 } = {}) {
      later('route', () => {
        coords = route ? route.points.map((p) => [p.lon, p.lat]) : [];
        map.getSource('route').setData(route ? line(coords) : empty());
        map.getSource('done').setData(empty());
        if (route && marker) you.setLngLat(coords[0]).setRotation(0).addTo(map);
        else you.remove();
        if (route && fit) fitCoords(coords, padding);
      });
    },

    /** Colour in the ground covered and move your arrow. pos comes from positionAt() in route.js. */
    showProgress(pos, bearing) {
      later('progress', () => {
        if (!coords.length || !pos) return;
        const done = coords.slice(0, pos.index + 1);
        done.push([pos.lon, pos.lat]);
        map.getSource('done').setData(line(done));
        you.setLngLat([pos.lon, pos.lat]).setRotation(bearing ?? 0);
      });
    },

    /** Keep you in view. headingUp turns the map to face your direction and tilts it; otherwise north up. */
    follow(pos, bearing, { headingUp = true, zoom } = {}) {
      later('follow', () => {
        const h = map.getContainer().clientHeight;
        map.easeTo({
          center: [pos.lon, pos.lat],
          bearing: headingUp ? bearing : 0,
          pitch: headingUp ? RIDE_PITCH : 0,
          zoom: zoom ?? map.getZoom(),
          // put you below the middle, so you see more of the road ahead
          padding: headingUp ? { top: Math.round(h * 0.35), bottom: 0, left: 0, right: 0 } : 0,
          duration: 1000,
          easing: (t) => t,
          essential: true,
        });
      });
    },

    setMode(mode) {
      map.getCanvas().style.cursor = mode === 'plan' ? 'crosshair' : '';
      if (mode !== 'ride') later('mode', () => map.easeTo({ pitch: 0, bearing: 0, padding: 0, duration: 600 }));
    },

    /** Planning: numbered markers you can drag. onMove(index, [lat, lon]) when one is dropped. */
    showWaypoints(waypoints, { onMove } = {}) {
      waypointMarkers.forEach((m) => m.remove());
      waypointMarkers = waypoints.map(([lat, lon], i) => {
        const el = document.createElement('div');
        el.className = 'wp-marker';
        const last = i === waypoints.length - 1;
        el.textContent = i === 0 ? 'S' : last ? 'F' : String(i);
        if (i === 0) el.classList.add('start');
        else if (last) el.classList.add('finish');
        el.title = 'Drag to move';
        const m = new ml.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(map);
        m.on('dragend', () => {
          const ll = m.getLngLat();
          onMove?.(i, [ll.lat, ll.lng]);
        });
        return m;
      });
    },

    /** Faint wind arrows across the map: { fromDeg, ms } (where it blows from, speed), or null to hide. */
    showWind(next) {
      const calm = !next || next.ms < 0.5;
      const same = calm ? !wind : wind && wind.fromDeg === next.fromDeg && wind.ms === next.ms;
      if (same) return;
      wind = calm ? null : { ...next };
      windGridKey = '';
      later('wind', updateWindGrid);
    },

    onClick(callback) {
      map.on('click', (e) => {
        if (e.originalEvent.target.closest?.('.wp-marker, .you-marker')) return; // that was a marker, not the map
        if (loaded && map.queryRenderedFeatures(e.point, { layers: POI_LAYERS }).length) return; // a place: onPoiClick has it
        callback([e.lngLat.lat, e.lngLat.lng]);
      });
    },

    /** Places along the route (from pois.js), or [] to clear them. */
    showPois(list) {
      poiById = new Map(list.map((p) => [p.id, p]));
      later('pois', () => {
        const features = list.map((p) => ({
          type: 'Feature',
          properties: { id: p.id, icon: POI_ICON[p.kind] ?? 'place' },
          geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
        }));
        map.getSource('pois').setData({ type: 'FeatureCollection', features });
      });
    },

    /** callback(place) when one of the places is clicked. */
    onPoiClick(callback) {
      for (const id of POI_LAYERS) {
        map.on('click', id, (e) => {
          const place = poiById.get(e.features[0]?.properties.id);
          if (place) callback(place);
        });
      }
    },

    /** Flag today's goal at pos ({ lat, lon }), or null to take it away. */
    showGoal(pos) {
      const key = pos ? `${pos.lat},${pos.lon}` : '';
      if (key === goalKey) return;
      goalKey = key;
      if (pos) goal.setLngLat([pos.lon, pos.lat]).addTo(map);
      else goal.remove();
    },

    /** A small box pointing at lat/lon, holding element. Only one at a time. */
    popup(lat, lon, element) {
      popup?.remove();
      popup = new ml.Popup({ maxWidth: '260px', offset: 12, focusAfterOpen: false }).setLngLat([lon, lat]).setDOMContent(element).addTo(map);
    },

    closePopup() {
      popup?.remove();
      popup = null;
    },

    /** Roughly how many metres one screen pixel covers in the middle of the map. */
    metresPerPixel() {
      const lat = map.getCenter().lat * (Math.PI / 180);
      return (40075016.686 * Math.cos(lat)) / (512 * 2 ** map.getZoom());
    },

    /** callback({ bearing, zoom }) whenever the view changes. */
    onView(callback) {
      map.on('move', () => callback({ bearing: map.getBearing(), zoom: map.getZoom() }));
    },

    /** callback([lat, lon]) as the mouse moves over the map, or null when it leaves. */
    onCursor(callback) {
      map.on('mousemove', (e) => callback([e.lngLat.lat, e.lngLat.lng]));
      map.on('mouseout', () => callback(null));
    },

    /** callback() when you drag, rotate or tilt the map yourself (not when the app moves it). */
    onUserMove(callback) {
      for (const ev of ['dragstart', 'rotatestart', 'pitchstart']) {
        map.on(ev, (e) => e.originalEvent && callback());
      }
    },

    setBase(name) {
      later('base', () => {
        for (const n of Object.keys(BASES)) map.setLayoutProperty(`base-${n}`, 'visibility', n === name ? 'visible' : 'none');
        // OpenTopoMap and satellite already show the shape of the land; plain streets get hill shading
        map.setLayoutProperty('hillshade', 'visibility', name === 'streets' ? 'visible' : 'none');
      });
    },

    setTerrain(on) {
      later('terrain', () => map.setTerrain(on ? { source: 'dem', exaggeration: TERRAIN_EXAGGERATION } : null));
    },

    northUp() {
      map.easeTo({ bearing: 0, pitch: 0, duration: 600 });
    },

    flyTo(lat, lon, zoom = 13) {
      map.flyTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0, essential: true });
    },

    restyle,
    resize() {
      map.resize();
    },
  };
}

function baseStyle() {
  const sources = { dem: DEM, demShade: { ...DEM } };
  const layers = [{ id: 'background', type: 'background', paint: { 'background-color': '#c9d6bd' } }];
  for (const [name, b] of Object.entries(BASES)) {
    sources[name] = { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution };
    layers.push({ id: `base-${name}`, type: 'raster', source: name, layout: { visibility: 'none' } });
  }
  layers.push({
    id: 'hillshade',
    type: 'hillshade',
    source: 'demShade',
    layout: { visibility: 'none' },
    paint: { 'hillshade-exaggeration': 0.35 },
  });
  // Sky above the horizon when the map is tilted, and a glow round the globe when zoomed out
  const sky = {
    'sky-color': '#7fb2e5',
    'horizon-color': '#d8e8f5',
    'fog-color': '#e6eef4',
    'sky-horizon-blend': 0.6,
    'horizon-fog-blend': 0.6,
    'fog-ground-blend': 0.75,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
  };
  return { version: 8, projection: { type: 'globe' }, sky, sources, layers };
}

const empty = () => ({ type: 'FeatureCollection', features: [] });
const line = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });

function offlineStub() {
  const noop = () => {};
  return {
    showRoute: noop, showProgress: noop, showWind: noop, follow: noop, setMode: noop, showWaypoints: noop,
    showPois: noop, onPoiClick: noop, showGoal: noop, popup: noop, closePopup: noop, metresPerPixel: () => 1,
    onClick: noop, onView: noop, onCursor: noop, onUserMove: noop,
    setBase: noop, setTerrain: noop, northUp: noop, flyTo: noop, restyle: noop, resize: noop,
  };
}
