// mock-sensor.js: a pretend speed sensor for testing without the trainer.
// It produces exactly the same kind of readings as the real one ({ wheelRevs, wheelEventTime }),
// including whole revolutions only and the 16-bit timer that wraps every 64 s.
// So if the app works with this, it should work with the real sensor.

const TICK_MS = 250;

export function createMockSensor({ getCircumferenceM }) {
  let speedKmh = 0;
  let timeScale = 1;   // 10 = ten simulated seconds per real second, for testing long routes
  let timer = null;

  let revs = 0;        // exact revolutions (fractional)
  let simTimeS = 0;    // simulated clock
  let eventTicks = 0;  // time of the last whole revolution, in 1/1024 s, wrapped to 16 bits

  function tick(onReading) {
    const dt = (TICK_MS / 1000) * timeScale;
    // A little wobble so it doesn't look robotic: ±2%
    const kmh = speedKmh * (1 + (Math.random() - 0.5) * 0.04);
    const revsPerS = kmh / 3.6 / getCircumferenceM();

    const before = revs;
    revs += revsPerS * dt;
    if (Math.floor(revs) > Math.floor(before)) {
      // When exactly did the latest whole revolution happen?
      const crossedAt = simTimeS + (Math.floor(revs) - before) / revsPerS;
      eventTicks = Math.round(crossedAt * 1024) & 0xffff;
    }
    simTimeS += dt;

    onReading({ wheelRevs: Math.floor(revs) >>> 0, wheelEventTime: eventTicks });
  }

  return {
    name: 'Mock sensor',
    async connect(onReading) {
      if (timer) return;
      timer = setInterval(() => tick(onReading), TICK_MS);
    },
    disconnect() {
      clearInterval(timer);
      timer = null;
    },
    setSpeedKmh(kmh) {
      speedKmh = kmh;
    },
    setTimeScale(x) {
      timeScale = x;
    },
  };
}
