// sensor.js: the real Bluetooth speed sensor. To write when the trainer arrives.
// It must look exactly like mock-sensor.js from the outside:
//   connect(onReading) calls onReading({ wheelRevs, wheelEventTime }) for every packet
//   disconnect()
// Then main.js can use either one without knowing the difference.

const CSC_SERVICE = 0x1816;     // Cycling Speed and Cadence
const CSC_MEASUREMENT = 0x2a5b; // the characteristic that sends readings

export function createBluetoothSensor() {
  let device = null;

  return {
    name: 'Bluetooth sensor',
    async connect(onReading) {
      if (!navigator.bluetooth) {
        throw new Error('This browser has no Web Bluetooth. Use Chrome on the Mac, or Bluefy on iPhone.');
      }
      // TODO 1: device = await navigator.bluetooth.requestDevice({ filters: [{ services: [CSC_SERVICE] }] })
      // TODO 2: device.gatt.connect() -> getPrimaryService(CSC_SERVICE) -> getCharacteristic(CSC_MEASUREMENT)
      // TODO 3: startNotifications(), then on 'characteristicvaluechanged':
      //         const reading = parseMeasurement(event.target.value); if (reading) onReading(reading);
      throw new Error("The Bluetooth sensor isn't written yet. Use the mock for now.");
    },
    disconnect() {
      // TODO 4: device?.gatt?.disconnect()
    },
  };
}

/**
 * Decode one measurement packet (a DataView).
 * Byte 0: flags. Bit 0 set = wheel data present, bit 1 set = crank (cadence) data present.
 * If wheel data: uint32 cumulative revolutions, then uint16 last event time (1/1024 s).
 * Little-endian throughout: getUint32(offset, true).
 * Return { wheelRevs, wheelEventTime }, or null if there's no wheel data.
 */
export function parseMeasurement(dataView) {
  // TODO
  return null;
}
