// sensor.js: the real Bluetooth speed sensor (Web Bluetooth, Cycling Speed and Cadence profile).
// It looks exactly like mock-sensor.js from the outside:
//   connect(onReading) calls onReading({ wheelRevs, wheelEventTime }) for every packet
//   disconnect()
// so main.js can use either one without knowing the difference.

const CSC_SERVICE = 0x1816;     // Cycling Speed and Cadence
const CSC_MEASUREMENT = 0x2a5b; // the characteristic that sends readings
const CSC_FEATURE = 0x2a5c;     // says what the sensor can measure (bit 0 = wheel revolutions)

const RETRY_MS = [1000, 2000, 5000, 10000]; // waits between reconnect attempts; the last one repeats

export function createBluetoothSensor() {
  let device = null;
  let characteristic = null;
  let handler = null;
  let wanted = false;     // true between connect() and disconnect(): drop-outs get reconnected
  let retryTimer = null;

  async function attach() {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(CSC_SERVICE);

    // A cadence-only sensor offers the same service but never sends wheel data: say so plainly.
    try {
      const features = await (await service.getCharacteristic(CSC_FEATURE)).readValue();
      if (!(features.getUint16(0, true) & 0x1)) {
        throw new Error(`"${device.name ?? 'This sensor'}" measures cadence only. Pick the speed sensor on the wheel hub.`);
      }
    } catch (err) {
      if (err.message.includes('cadence only')) throw err;
      // No feature characteristic: carry on and trust the measurements.
    }

    characteristic = await service.getCharacteristic(CSC_MEASUREMENT);
    characteristic.addEventListener('characteristicvaluechanged', handler);
    await characteristic.startNotifications();
  }

  function onDisconnected() {
    characteristic = null;
    if (wanted) reconnect(0);
  }

  // Sensors drop out (they sleep when the wheel stops, or the signal blips). The cumulative
  // revolution count survives, so after reconnecting the next reading carries on where it left off.
  function reconnect(attempt) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(async () => {
      if (!wanted) return;
      try {
        await attach();
        console.info('Speed sensor reconnected.');
      } catch (err) {
        console.warn('Speed sensor reconnect failed, trying again:', err.message);
        reconnect(attempt + 1);
      }
    }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
  }

  return {
    name: 'Bluetooth sensor',
    async connect(onReading) {
      if (!navigator.bluetooth) {
        throw new Error('This browser has no Web Bluetooth. Use Chrome on the Mac, or Bluefy on iPhone.');
      }
      // Must run straight from the button click: Chrome only shows the chooser for a user gesture.
      try {
        device = await navigator.bluetooth.requestDevice({ filters: [{ services: [CSC_SERVICE] }] });
      } catch (err) {
        if (err.name === 'NotFoundError') {
          throw new Error('No sensor chosen. Spin the wheel to wake the sensor, then try again.');
        }
        throw err;
      }

      handler = (event) => {
        const reading = parseMeasurement(event.target.value);
        if (reading) onReading(reading);
      };
      device.addEventListener('gattserverdisconnected', onDisconnected);

      try {
        await attach();
      } catch (err) {
        device.removeEventListener('gattserverdisconnected', onDisconnected);
        device.gatt.disconnect();
        if (err.message.includes('cadence only')) throw err;
        throw new Error(`Couldn't connect to the sensor (${err.message}). Is another app (Zwift, Garmin) connected to it?`);
      }
      wanted = true;
    },
    disconnect() {
      wanted = false;
      clearTimeout(retryTimer);
      characteristic?.removeEventListener('characteristicvaluechanged', handler);
      characteristic = null;
      device?.removeEventListener('gattserverdisconnected', onDisconnected);
      device?.gatt?.disconnect();
    },
  };
}

/**
 * Decode one measurement packet (a DataView).
 * Byte 0: flags. Bit 0 set = wheel data present, bit 1 set = crank (cadence) data present.
 * If wheel data: uint32 cumulative revolutions, then uint16 last event time (1/1024 s).
 * Little-endian throughout. Returns { wheelRevs, wheelEventTime }, or null if there's no wheel data.
 */
export function parseMeasurement(dataView) {
  if (dataView.byteLength < 1) return null;
  const flags = dataView.getUint8(0);
  if (!(flags & 0x1) || dataView.byteLength < 7) return null;
  return {
    wheelRevs: dataView.getUint32(1, true),
    wheelEventTime: dataView.getUint16(5, true),
  };
}
