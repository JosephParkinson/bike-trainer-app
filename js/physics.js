// physics.js: wheel speed -> estimated watts -> the speed you'd do on a real road.

const MS_TO_MPH = 2.236936;
const G = 9.81;

/**
 * Fluid2 resistance curve: watts = a*mph + b*mph^3 (mph = wheel speed).
 * PLACEHOLDER: least-squares fit to two riders' power-meter logs posted on forums.
 * It assumes standard tyre pressure and roller tension. Replace once you've calibrated.
 */
export const FLUID2_CURVE = { a: 5.694, b: 0.02083 };

export function trainerPower(wheelSpeedMs, curve = FLUID2_CURVE) {
  const mph = wheelSpeedMs * MS_TO_MPH;
  return Math.max(0, curve.a * mph + curve.b * mph ** 3);
}

/**
 * Steady speed on a road at a given power, solving
 *   P * efficiency = (m*g*(Crr*cos θ + sin θ) + ½ρ·CdA·(v+w)·|v+w|) * v
 * for v by bisection. Works on climbs and descents (gradient is a fraction: 0.05 = 5%).
 * w is the headwind at rider height in m/s (negative = tailwind); ρ is air density.
 * "Steady" means no momentum: speed changes instantly when the gradient or wind does.
 */
export function roadSpeed(powerW, { massKg, crr, cdaM2, gradient = 0, headwindMs = 0, rho = 1.225, efficiency = 0.97 }) {
  const theta = Math.atan(gradient);
  const gravityAndRolling = massKg * G * (crr * Math.cos(theta) + Math.sin(theta));
  const drag = 0.5 * rho * cdaM2;
  const p = powerW * efficiency;
  // Air speed is your speed plus the headwind. "air * |air|" keeps the sign: a tailwind faster
  // than you pushes you along. There's only one crossing from too slow to too fast, so bisection works.
  const excess = (v) => {
    const air = v + headwindMs;
    return gravityAndRolling * v + drag * air * Math.abs(air) * v - p; // > 0 means v is too fast
  };

  if (p <= 0 && gravityAndRolling >= 0) return 0;

  let lo = 0;
  let hi = 30; // 108 km/h: a sensible ceiling
  if (excess(hi) < 0) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (excess(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}
