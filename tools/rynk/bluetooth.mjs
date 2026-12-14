const serviceId = "10900067-537f-4f0a-9b55-929e271f61ab";
const notifications = "80f9319b-0c74-43a5-9738-c59d6dda3db9";
const commands = "19802524-6f90-4346-93c2-63dbc509ab55";
export const filters = [{ name: "RMK Lily58", services: [serviceId] }];

// Rynk's JsByteLink is a byte stream. A frame can span several notifications.
export async function bluetoothLink(device, onDrop) {
  let closed = false;
  let resync = false;
  const queue = [];
  let waiting, rx, tx;
  function receive() {
    const data = rx.value;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    if (waiting) {
      waiting(bytes);
      waiting = undefined;
    } else {
      queue.push(bytes);
    }
  }
  function finish() {
    closed = true;
    device.removeEventListener("gattserverdisconnected", dropped);
    rx?.removeEventListener("characteristicvaluechanged", receive);
    waiting?.(new Uint8Array());
    queue.length = 0;
  }
  function dropped() {
    finish();
    onDrop?.();
  }
  async function close() {
    if (closed) return;
    finish();
    // Linux keeps the paired keyboard connected for typing. Finish unsubscribing
    // before another session can subscribe to the same characteristic.
    if (rx && device.gatt.connected) {
      await timed(rx.stopNotifications(), 2000).catch(() => {});
    }
    device.gatt.disconnect();
  }

  device.addEventListener("gattserverdisconnected", dropped);
  try {
    const server = await timed(device.gatt.connect());
    const service = await timed(server.getPrimaryService(serviceId));
    rx = await timed(service.getCharacteristic(notifications));
    tx = await timed(service.getCharacteristic(commands));
    rx.addEventListener("characteristicvaluechanged", receive);
    await timed(rx.startNotifications());
    if (closed) throw new Error("Bluetooth disconnected.");
  } catch (error) {
    await close();
    if (error.name === "NotFoundError") {
      throw new Error("Rynk service missing. Check the left firmware and refresh the Linux pairing.");
    }
    throw error;
  }
  return {
    label: device.name,
    async send(bytes) {
      if (closed) throw new Error("Bluetooth disconnected.");
      // Rynk 0.3 starts each driver run with an isolated zero delimiter.
      // Carry it with the next frame instead of waking the radio just for it.
      if (bytes.length === 1 && bytes[0] === 0) {
        resync = true;
        return;
      }
      if (resync) {
        const frame = new Uint8Array(bytes.length + 1);
        frame.set(bytes, 1);
        bytes = frame;
        resync = false;
      }
      // The minimum ATT MTU is 23 bytes, including a 3-byte write header.
      for (let offset = 0; offset < bytes.length; offset += 20) {
        if (closed) throw new Error("Bluetooth disconnected.");
        await tx.writeValueWithoutResponse(bytes.slice(offset, offset + 20));
      }
    },
    async recv() {
      if (closed) return new Uint8Array();
      return queue.shift() ?? new Promise(resolve => { waiting = resolve; });
    },
    close,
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
