// profile.js: draws the elevation profile on a <canvas>, with the ground you've covered filled in.
// Colours and fonts come from the current theme's CSS variables.

const PAD = { left: 44, right: 12, top: 14, bottom: 24 };

/** goalM: today's goal, marked with a flag (or null). */
export function drawProfile(canvas, route, positionM, goalM = null) {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  const colours = {
    done: v('--profile-done'),
    todo: v('--profile-todo'),
    line: v('--profile-line'),
    marker: v('--profile-marker'),
    text: v('--profile-text'),
    goal: v('--wp-finish'),
  };
  const font = v('--font-numbers');

  // Match the canvas's pixel size to its on-screen size (sharp on Retina screens)
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pad = PAD;
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  if (!route) {
    ctx.fillStyle = colours.text;
    ctx.font = `16px ${font}`;
    ctx.textAlign = 'center';
    ctx.fillText('The route profile appears here once you load a GPX file', w / 2, h / 2);
    return;
  }

  const pts = route.points;
  let minE = Infinity;
  let maxE = -Infinity;
  for (const p of pts) {
    minE = Math.min(minE, p.ele);
    maxE = Math.max(maxE, p.ele);
  }
  // Keep flat routes from looking like mountains: show at least 60 m of height
  const span = Math.max(60, maxE - minE);
  const base = minE - span * 0.1;
  const top = base + span * 1.2;

  const x = (d) => pad.left + (d / route.totalM) * plotW;
  const y = (e) => pad.top + plotH - ((e - base) / (top - base)) * plotH;

  // Only draw about one point per pixel, however long the route is
  const step = Math.max(1, Math.floor(pts.length / plotW));
  const outline = [];
  for (let i = 0; i < pts.length; i += step) outline.push(pts[i]);
  outline.push(pts[pts.length - 1]);

  const fillArea = (upToM, colour) => {
    ctx.beginPath();
    ctx.moveTo(x(0), y(base));
    for (const p of outline) {
      if (p.d > upToM) break;
      ctx.lineTo(x(p.d), y(p.ele));
    }
    const end = Math.min(upToM, route.totalM);
    ctx.lineTo(x(end), y(eleAtOutline(outline, end)));
    ctx.lineTo(x(end), y(base));
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
  };

  fillArea(route.totalM, colours.todo);
  if (positionM > 0) fillArea(positionM, colours.done);

  // Outline on top
  ctx.beginPath();
  outline.forEach((p, i) => (i ? ctx.lineTo(x(p.d), y(p.ele)) : ctx.moveTo(x(p.d), y(p.ele))));
  ctx.strokeStyle = colours.line;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Baseline
  ctx.beginPath();
  ctx.moveTo(pad.left, y(base) + 0.5);
  ctx.lineTo(pad.left + plotW, y(base) + 0.5);
  ctx.stroke();

  // Distance ticks: pick a spacing that gives roughly 6–12 labels
  ctx.fillStyle = colours.text;
  ctx.font = `12px ${font}`;
  ctx.textAlign = 'center';
  const km = route.totalM / 1000;
  const tick = [0.5, 1, 2, 5, 10, 20, 50, 100].find((t) => km / t <= 12) ?? 200;
  for (let k = 0; k <= km + 1e-9; k += tick) {
    const px = x(k * 1000);
    ctx.fillRect(px, y(base), 1, 4);
    ctx.fillText(`${Number.isInteger(k) ? k : k.toFixed(1)}`, px, h - 6);
  }
  ctx.textAlign = 'right';
  ctx.fillText('km', w - 2, h - 6);

  // Elevation labels
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(maxE)} m`, pad.left - 6, y(maxE) + 4);
  ctx.fillText(`${Math.round(minE)} m`, pad.left - 6, y(minE) + 4);

  // Today's goal: a dashed line with a little flag on top
  if (goalM !== null && goalM <= route.totalM) {
    const gx = Math.round(x(goalM)) + 0.5;
    ctx.save();
    ctx.strokeStyle = colours.goal;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(gx, pad.top);
    ctx.lineTo(gx, y(base));
    ctx.stroke();
    ctx.fillStyle = colours.goal;
    ctx.beginPath();
    ctx.moveTo(gx, pad.top - 4);
    ctx.lineTo(gx + 11, pad.top + 0.5);
    ctx.lineTo(gx, pad.top + 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // You are here
  const pos = Math.min(positionM, route.totalM);
  const mx = x(pos);
  const my = y(eleAtOutline(outline, pos));
  ctx.strokeStyle = colours.marker;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(mx, pad.top);
  ctx.lineTo(mx, y(base));
  ctx.stroke();
  ctx.fillStyle = colours.marker;
  ctx.beginPath();
  ctx.arc(mx, my, 5, 0, Math.PI * 2);
  ctx.fill();
}

/** Metres along the route under offsetX (CSS pixels from the canvas's left edge), or null if off the plot. */
export function profileDistanceAt(canvas, route, offsetX) {
  const plotW = canvas.clientWidth - PAD.left - PAD.right;
  const f = (offsetX - PAD.left) / plotW;
  if (!route || plotW <= 0 || f < -0.02 || f > 1.02) return null;
  return Math.max(0, Math.min(1, f)) * route.totalM;
}

function eleAtOutline(outline, d) {
  for (let i = 1; i < outline.length; i++) {
    const a = outline[i - 1];
    const b = outline[i];
    if (b.d >= d) {
      const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
      return a.ele + (b.ele - a.ele) * t;
    }
  }
  return outline[outline.length - 1].ele;
}
