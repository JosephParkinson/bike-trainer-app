// session.js: one ride. Takes sensor readings, applies the physics and route,
// and keeps the running totals. No page code, so it can be saved, restored and tested.

import { WheelTracker } from './ride.js';
import { trainerPower, roadSpeed } from './physics.js';
import { positionAt, bearingAt } from './route.js';

const SAMPLE_EVERY_S = 1;
const MAX_SAMPLES = 6 * 3600; // six hours at one per second
const POWER_SMOOTHING_S = 30; // for the finish-time estimate: steady, not every pedal stroke
const ESTIMATE_STEP_M = 100;

export class Session {
  /**
   * settings: { circumferenceM, massKg, cdaM2, crr }
   * route: a route from route.js, or null to ride on a flat road
   * startM: how far along the route this ride starts (saved progress)
   */
  constructor({ settings, route = null, startM = 0 }) {
    this.settings = settings;
    this.route = route;
    this.startM = startM;
    this.status = 'idle'; // 'idle' | 'riding' | 'paused'
    this.wheel = new WheelTracker();

    this.wheelM = 0;      // distance the tyre has turned
    this.roadM = 0;       // equivalent distance on the road
    this.movingS = 0;     // time spent with the wheel turning
    this.climbedM = 0;
    this.energyJ = 0;     // for average power
    this.powerW = 0;
    this.roadSpeedMs = 0;
    this.samples = [];
    this.sinceSampleS = 0;
    this.smoothPowerW = 0; // power averaged over about the last 30 s

    // Set from outside (main.js) when live weather arrives; null = still air at standard density.
    // { windMs, windFromDeg, rho }: wind already scaled to rider height, blowing from windFromDeg.
    this.weather = null;

    // Where today's ride is heading: { m, name, reached? } (m = metres along the route), or null for the end
    this.goal = null;
  }

  get positionM() {
    return this.startM + this.roadM;
  }

  /** Headwind at rider height where you are now, m/s (negative = tailwind). */
  get headwindMs() {
    return this.headwindAt(this.positionM);
  }

  headwindAt(distanceM) {
    if (!this.weather || !this.route) return 0; // on the flat road there's no direction to ride in
    const angle = ((this.weather.windFromDeg - bearingAt(this.route, distanceM)) * Math.PI) / 180;
    return this.weather.windMs * Math.cos(angle); // crosswind part ignored
  }

  /** Physics inputs at a point on the route. */
  conditionsAt(distanceM, gradient) {
    return { ...this.settings, gradient, headwindMs: this.headwindAt(distanceM), rho: this.weather?.rho };
  }

  /**
   * Seconds to ride from here to toM (default: the end of the route) at powerW, with today's wind
   * (assumed the same along the whole route). null if there's no route or no power.
   */
  estimateRemainingS(powerW, toM = this.route?.totalM) {
    if (!this.route || !(powerW > 0)) return null;
    const end = Math.min(toM, this.route.totalM);
    let seconds = 0;
    for (let d = this.positionM; d < end; d += ESTIMATE_STEP_M) {
      const len = Math.min(ESTIMATE_STEP_M, end - d);
      const mid = d + len / 2;
      const v = roadSpeed(powerW, this.conditionsAt(mid, positionAt(this.route, mid).grade));
      if (!(v > 0)) return null;
      seconds += len / v;
    }
    return seconds;
  }

  get position() {
    return this.route ? positionAt(this.route, this.positionM) : null;
  }

  get avgPowerW() {
    return this.movingS > 0 ? this.energyJ / this.movingS : 0;
  }

  start() {
    this.status = 'riding';
    this.wheel.restart(); // don't count anything that happened while paused
  }

  pause() {
    this.status = 'paused';
    this.powerW = 0;
    this.roadSpeedMs = 0;
    this.wheel.speedMs = 0;
  }

  handleReading(reading, nowMs) {
    if (this.status !== 'riding') return;
    const step = this.wheel.update(reading, this.settings.circumferenceM, nowMs);
    if (!step) return;

    const pos = this.position;
    const gradient = pos && !pos.finished ? pos.grade : 0;

    this.powerW = trainerPower(this.wheel.speedMs);
    this.roadSpeedMs = roadSpeed(this.powerW, this.conditionsAt(this.positionM, gradient));
    const k = this.smoothPowerW > 0 ? 1 - Math.exp(-step.seconds / POWER_SMOOTHING_S) : 1;
    this.smoothPowerW += (this.powerW - this.smoothPowerW) * k;

    const eleBefore = pos?.ele ?? 0;
    this.wheelM += step.metres;
    this.roadM += this.roadSpeedMs * step.seconds;
    this.movingS += step.seconds;
    this.energyJ += this.powerW * step.seconds;

    const after = this.position;
    if (after && after.ele > eleBefore) this.climbedM += after.ele - eleBefore;

    this.sinceSampleS += step.seconds;
    if (this.sinceSampleS >= SAMPLE_EVERY_S) {
      this.sinceSampleS = 0;
      this.recordSample(after);
    }
  }

  /** Call regularly so speed drops to zero when you stop pedalling. */
  tick(nowMs) {
    if (this.status !== 'riding') return;
    this.wheel.checkStopped(nowMs);
    if (this.wheel.speedMs === 0) {
      this.powerW = 0;
      this.roadSpeedMs = 0;
    }
  }

  recordSample(pos) {
    if (this.samples.length >= MAX_SAMPLES) return;
    this.samples.push({
      t_s: Math.round(this.movingS),
      wheel_kmh: r1(this.wheel.speedMs * 3.6),
      wheel_km: r3(this.wheelM / 1000),
      power_w: Math.round(this.powerW),
      road_kmh: r1(this.roadSpeedMs * 3.6),
      road_km: r3(this.roadM / 1000),
      grade_pct: r1((pos?.grade ?? 0) * 100),
      ele_m: r1(pos?.ele ?? 0),
    });
  }

  /** Plain object for saving. The route is saved separately. */
  toJSON() {
    const { wheelM, roadM, movingS, climbedM, energyJ, samples, startM, goal } = this;
    return { wheelM, roadM, movingS, climbedM, energyJ, samples, startM, goal, routeId: this.route?.id ?? null };
  }

  static fromJSON(data, { settings, route }) {
    const s = new Session({ settings, route, startM: data.startM });
    Object.assign(s, {
      wheelM: data.wheelM,
      roadM: data.roadM,
      movingS: data.movingS,
      climbedM: data.climbedM,
      energyJ: data.energyJ,
      samples: data.samples ?? [],
      goal: route && data.goal?.m <= route.totalM ? data.goal : null,
    });
    s.status = 'paused';
    return s;
  }
}

const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;
