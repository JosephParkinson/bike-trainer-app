// ride.js: turns raw speed-sensor readings into wheel speed and wheel distance.
// Pure maths: no Bluetooth, no page code. Works the same for the mock and the real sensor.
//
// A reading looks like { wheelRevs, wheelEventTime }:
//   wheelRevs      cumulative wheel revolutions (uint32, only goes up, wraps at 2^32)
//   wheelEventTime time of the most recent revolution, in 1/1024 s (uint16, wraps every 64 s)

const STOPPED_AFTER_MS = 3000; // no new revolutions for this long = you've stopped

export class WheelTracker {
  constructor() {
    this.last = null;       // previous reading, to compare against
    this.speedMs = 0;       // current wheel speed, metres per second
    this.lastMoveAt = 0;    // wall-clock ms of the last reading that had new revolutions
  }

  /** Forget the previous reading, e.g. after a pause, so the gap isn't counted as riding. */
  restart() {
    this.last = null;
    this.speedMs = 0;
  }

  /**
   * Feed in one reading. Returns what happened since the last one:
   *   { metres, seconds } if the wheel turned, otherwise null.
   */
  update(reading, circumferenceM, nowMs) {
    const prev = this.last;
    this.last = reading;
    if (!prev) return null;

    // ">>> 0" keeps the subtraction as an unsigned 32-bit number, so a wrap still gives the right answer.
    const revs = (reading.wheelRevs - prev.wheelRevs) >>> 0;
    // "& 0xffff" does the same for the 16-bit timer, which wraps every 64 seconds.
    const ticks = (reading.wheelEventTime - prev.wheelEventTime) & 0xffff;

    if (revs === 0 || ticks === 0) return null; // repeat packet: wheel hasn't completed a new turn

    const seconds = ticks / 1024;
    if (seconds > 30) return null; // implausible gap (e.g. sensor dropped out): skip, don't guess

    const metres = revs * circumferenceM;
    this.speedMs = metres / seconds;
    this.lastMoveAt = nowMs;
    return { metres, seconds };
  }

  /** Call regularly: drops speed to zero if the wheel has stopped sending new revolutions. */
  checkStopped(nowMs) {
    if (nowMs - this.lastMoveAt > STOPPED_AFTER_MS) this.speedMs = 0;
  }
}
