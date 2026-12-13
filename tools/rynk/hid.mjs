// Rynk 0.3 JsByteLink over the vendor collection on the bonded BLE keyboard.
// Each HID report carries up to 32 bytes. The Wasm deframer ignores zero padding.
export const filters = [{ usagePage: 0xff14, usage: 0x61 }];

export function hidLink(device) {
  let closed = false;
  const queue = [];
  let waiting;
  function receive({ data, reportId }) {
    if (reportId !== 0 || data.byteLength !== 32) return;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (waiting) {
      waiting(bytes);
      waiting = undefined;
    } else {
      queue.push(bytes);
    }
  }
  device.addEventListener("inputreport", receive);
  return {
    label: device.productName,
    async send(bytes) {
      for (let offset = 0; offset < bytes.length; offset += 32) {
        if (closed) throw new Error("Bluetooth disconnected.");
        const report = new Uint8Array(32);
        report.set(bytes.subarray(offset, offset + 32));
        await device.sendReport(0, report);
      }
    },
    async recv() {
      if (closed) return new Uint8Array();
      return queue.shift() ?? new Promise(resolve => { waiting = resolve; });
    },
    async close() {
      if (closed) return;
      closed = true;
      device.removeEventListener("inputreport", receive);
      waiting?.(new Uint8Array());
      queue.length = 0;
      if (device.opened) await device.close();
    },
  };
}

export async function timed(operation, ms = 12000) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("No reply. Check Bluetooth and reconnect.")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
