import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect, initSync } from "./pkg/rynk_wasm.js";
import { bluetoothLink, filters, timed } from "./bluetooth.mjs";
import { binding, describe, indexOf, positions, preview, readKeyboard, saveKey } from "./keyboard.mjs";

initSync({ module: readFileSync(new URL("./pkg/rynk_wasm_bg.wasm", import.meta.url)) });
const config = JSON.parse(readFileSync(new URL("./layout.json", import.meta.url)));

test("map the inner keys and thumb clusters to the matrix, leaving two holes", () => {
  const keys = positions(config.layout.map);
  assert.deepEqual(keys.filter(k => k.y === 3 && k.row === 4).map(k => k.col), [5, 6]);
  assert.deepEqual(keys.filter(k => k.thumb).map(k => k.col), [1, 2, 3, 4, 7, 8, 9, 10]);
  const map = preview(config, keys);
  assert.deepEqual(map.slice(53, 55), ["LeftBracket", "RightBracket"]);
  assert.equal(map[indexOf(1, 4, 5)], "WM(Space, LCtrl | LGui)");
  assert.equal(map[indexOf(3, 4, 6)], "User1");
  for (const code of new Set(map)) assert.equal(describe(binding(code)), code);
});

// Only the simulated peripheral handles wire bytes. Exercise the actual Wasm
// handshake, bulk pager and binding serialization through fragmented GATT notifications.
function encode(bytes) {
  const result = [0];
  let start = 0;
  for (const byte of bytes) {
    if (!byte) {
      result[start] = result.length - start;
      start = result.length;
    }
    result.push(byte);
  }
  result[start] = result.length - start;
  return [...result, 0];
}

function decode(report) {
  const bytes = [];
  for (let i = 0; report[i];) {
    const end = i + report[i];
    bytes.push(...report.slice(i + 1, end));
    i = end;
    if (report[i]) bytes.push(0);
  }
  return bytes;
}

class Keyboard extends EventTarget {
  name = "RMK Lily58";
  matrix = Array.from({ length: 240 }, () => [2, 1, 0, 4]); // Single(Key(Hid(A)))
  writes = [];
  stops = 0;
  rx = Object.assign(new EventTarget(), {
    startNotifications: async () => { this.subscribed = true; },
    stopNotifications: async () => { this.subscribed = false; this.stops++; },
  });
  tx = { writeValueWithoutResponse: async bytes => {
    assert.ok(this.subscribed);
    assert.ok(bytes.length > 0 && bytes.length <= 20);
    for (const byte of bytes) {
      if (byte) this.frame.push(byte);
      else if (this.frame.length) this.reply(this.frame.splice(0));
    }
  }};
  frame = [];
  gatt = {
    connected: false,
    connect: async () => {
      this.gatt.connected = true;
      return this.gatt;
    },
    getPrimaryService: async id => {
      assert.equal(id, "10900067-537f-4f0a-9b55-929e271f61ab");
      return { getCharacteristic: async uuid => {
        if (uuid === "80f9319b-0c74-43a5-9738-c59d6dda3db9") return this.rx;
        assert.equal(uuid, "19802524-6f90-4346-93c2-63dbc509ab55");
        return this.tx;
      }};
    },
    disconnect: () => {
      this.subscribed = this.gatt.connected = false;
      this.dispatchEvent(new Event("gattserverdisconnected"));
    },
  };
  reply(report) {
    const [lo, hi, seq, layer, row, col, ...action] = decode(report);
    const pos = indexOf(layer, row, col);
    let payload;
    switch (lo + hi * 256) {
      case 1: payload = [0, 1]; break;
      case 2: payload = [4, 5, 12, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1, 5, 128, 4, 16, 1, 32, 1]; break;
      case 10: payload = [0, 9, 0, 203, 152, 1, 195, 140, 1, 0, 10, ...new TextEncoder().encode(this.name), 0]; break;
      case 0x107: {
        const page = this.matrix.slice(pos, pos + 16);
        payload = [page.length, ...page.flat()];
        break;
      }
      case 0x101: payload = this.matrix[pos]; break;
      case 0x102:
        this.writes.push([layer, row, col, action]);
        this.matrix[pos] = action;
        payload = [];
        break;
      default: throw new Error("Unexpected request");
    }
    const reply = encode([lo, hi, seq, 0, ...payload]);
    for (let i = 0; i < reply.length; i += 17) {
      const chunk = reply.slice(i, i + 17);
      const data = Uint8Array.of(255, ...chunk, 255);
      this.rx.value = new DataView(data.buffer, 1, chunk.length);
      this.rx.dispatchEvent(new Event("characteristicvaluechanged"));
    }
  }
}

test("read four layers, write one key on the right and read it back after reconnect", async () => {
  const device = new Keyboard();
  const link = await bluetoothLink(device);
  const client = await timed(connect(link), 2000);
  const map = await timed(readKeyboard(client), 2000);
  assert.equal(map.length, 240);
  assert.equal(map[234], "A");
  assert.equal(await saveKey(client, [3, 4, 6], "A", "B"), "B");
  assert.deepEqual(device.writes, [[3, 4, 6, [2, 1, 0, 5]]]);
  await assert.rejects(saveKey(client, [3, 4, 6], "A", "C"), /changed elsewhere/);
  assert.equal(device.writes.length, 1);
  await link.close();
  client.free();
  const next = await bluetoothLink(device);
  const reopened = await connect(next);
  const fresh = await readKeyboard(reopened);
  assert.equal(fresh[234], "B");
  assert.equal(fresh.filter(code => code === "A").length, 239);
  for (const code of ["MO(1)", "User0", "WM(Space, LCtrl | LGui)", "Transparent", "No"]) {
    fresh[53] = await saveKey(reopened, [0, 4, 5], fresh[53], code);
  }
  await next.close();
  reopened.free();
});

test("reject a different keyboard before reading or writing its map", async () => {
  const device = new Keyboard();
  device.name = "Otherboard";
  const link = await bluetoothLink(device);
  const client = await connect(link);
  await assert.rejects(readKeyboard(client), /Choose RMK Lily58/);
  await link.close();
  client.free();
});

test("fail a mismatched readback and end a pending receive on disconnect", async () => {
  const client = { async get_key() { return "No"; }, async set_key() {} };
  await assert.rejects(saveKey(client, [0, 4, 5], "No", "A"), /Readback differs/);
  const link = await bluetoothLink(new Keyboard());
  const pending = link.recv();
  await link.close();
  assert.equal((await pending).length, 0);
  await assert.rejects(timed(new Promise(() => {}), 5), /No reply/);
});

test("filter by Lily58 and Rynk, write unpadded chunks and handle a Bluetooth drop", async () => {
  const device = new Keyboard();
  assert.deepEqual(filters, [{ name: device.name, services: ["10900067-537f-4f0a-9b55-929e271f61ab"] }]);
  const chunks = [];
  device.tx.writeValueWithoutResponse = async bytes => { chunks.push(bytes); };
  let drops = 0;
  const link = await bluetoothLink(device, () => drops++);
  const bytes = Uint8Array.from({ length: 45 }, (_, i) => i);
  await link.send(Uint8Array.of(0));
  await link.send(Uint8Array.of(0));
  assert.equal(chunks.length, 0);
  await link.send(bytes.slice(1));
  assert.deepEqual(chunks, [bytes.slice(0, 20), bytes.slice(20, 40), bytes.slice(40)]);
  const pending = link.recv();
  device.gatt.disconnect();
  assert.equal((await pending).length, 0);
  await assert.rejects(link.send(bytes), /disconnected/);
  await link.close();
  assert.equal(drops, 1);
  const next = await bluetoothLink(device, () => drops++);
  await next.close();
  assert.equal(device.stops, 1);
  assert.equal(drops, 1);
});

test("release the connection when discovery or notification setup fails", async () => {
  const device = new Keyboard();
  device.rx.startNotifications = async () => { throw new Error("Unable to subscribe"); };
  await assert.rejects(bluetoothLink(device), /Unable to subscribe/);
  assert.equal(device.gatt.connected, false);
  device.gatt.getPrimaryService = async () => { throw new DOMException("Missing", "NotFoundError"); };
  await assert.rejects(bluetoothLink(device), /Rynk service missing/);
  assert.equal(device.gatt.connected, false);
});
