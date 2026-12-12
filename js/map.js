// map.js: the route on an OpenStreetMap map (via Leaflet), with your position.
// If Leaflet didn't load (no internet), the rest of the app carries on without a map.

const LONDON = [51.507, -0.128];

export function createMap(element) {
  if (!window.L) {
    element.classList.add('offline');
    element.textContent = "The map couldn't load. It needs an internet connection; everything else still works.";
    return { showRoute() {}, showPosition() {}, restyle() {}, resize() {} };
  }

  const map = L.map(element, { zoomControl: true }).setView(LONDON, 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);

  let todoLine = null;
  let doneLine = null;
  let marker = null;
  let latLngs = [];

  const colour = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function restyle() {
    todoLine?.setStyle({ color: colour('--route-todo') });
    doneLine?.setStyle({ color: colour('--route-done') });
    marker?.setStyle({ color: colour('--route-todo'), fillColor: colour('--profile-marker') });
  }

  return {
    showRoute(route) {
      todoLine?.remove();
      doneLine?.remove();
      marker?.remove();
      if (!route) return;
      latLngs = route.points.map((p) => [p.lat, p.lon]);
      todoLine = L.polyline(latLngs, { weight: 4, opacity: 0.8 }).addTo(map);
      doneLine = L.polyline([], { weight: 6, opacity: 1 }).addTo(map);
      marker = L.circleMarker(latLngs[0], { radius: 7, weight: 2, fillOpacity: 1 }).addTo(map);
      restyle();
      map.fitBounds(todoLine.getBounds(), { padding: [20, 20] });
    },

    /** pos comes from positionAt() in route.js */
    showPosition(pos) {
      if (!marker || !pos) return;
      const here = [pos.lat, pos.lon];
      doneLine.setLatLngs([...latLngs.slice(0, pos.index + 1), here]);
      marker.setLatLng(here);
      // Keep yourself on screen without fighting the user's own panning too much
      if (!map.getBounds().pad(-0.1).contains(here)) map.panTo(here);
    },

    restyle,
    resize() {
      map.invalidateSize();
    },
  };
}
