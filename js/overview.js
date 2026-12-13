// overview.js: the small inset in the map's corner showing the whole route at once,
// with the ground covered and where you are. Colours come from the theme's CSS variables.

export function drawOverview(canvas, route, positionM, goalM = null) {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();

  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!route || w === 0) return;

  // Thin to a few hundred points; it's only a thumbnail
  const pts = route.points;
  const step = Math.max(1, Math.ceil(pts.length / 400));
  const sample = [];
  for (let i = 0; i < pts.length; i += step) sample.push(pts[i]);
  sample.push(pts[pts.length - 1]);

  // Flat projection, squashing longitude by latitude so shapes look right
  const k = Math.cos((sample[0].lat * Math.PI) / 180);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of sample) {
    const x = p.lon * k;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, p.lat); maxY = Math.max(maxY, p.lat);
  }
  const pad = 10;
  const scale = Math.min((w - 2 * pad) / (maxX - minX || 1e-9), (h - 2 * pad) / (maxY - minY || 1e-9));
  const ox = (w - (maxX - minX) * scale) / 2;
  const oy = (h - (maxY - minY) * scale) / 2;
  const px = (p) => [ox + (p.lon * k - minX) * scale, h - oy - (p.lat - minY) * scale];

  const stroke = (list, colour, width) => {
    ctx.beginPath();
    list.forEach((p, i) => (i ? ctx.lineTo(...px(p)) : ctx.moveTo(...px(p))));
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  };

  stroke(sample, v('--route-casing') || '#fff', 4.5);
  stroke(sample, v('--route-todo'), 2);
  const done = sample.filter((p) => p.d <= positionM);
  if (done.length > 1) stroke(done, v('--route-done'), 2.5);

  // Start, and you
  const dot = (p, r, fill) => {
    ctx.beginPath();
    ctx.arc(...px(p), r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = v('--route-casing') || '#fff';
    ctx.stroke();
  };
  dot(sample[0], 3, v('--route-todo'));
  if (goalM !== null) dot(sample.find((p) => p.d >= goalM) ?? sample[sample.length - 1], 3.5, v('--wp-finish'));
  const here = sample.findLast((p) => p.d <= positionM) ?? sample[0];
  dot(here, 4.5, v('--profile-marker'));
}
