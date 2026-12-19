import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect, initSync } from "./pkg/rynk_wasm.js";
import { bluetoothLink, filters, timed } from "./bluetooth.mjs";
import { readDiagnostics } from "./diagnostics.mjs";
import { binding, describe, indexOf, positions, preview, readKeyboard, saveChanges, stage } from "./keyboard.mjs";
import { sleepIndex, sleepMinutes, sleepOptions, stageSleep, supportsSleep } from "./keyboard.mjs";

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
      case 0x108: {
        const [count, ...bytes] = action;
        // These batch fixtures use four-byte single HID actions.
        assert.equal(bytes.length, count * 4);
        this.writes.push([layer, row, col, count]);
        for (let i = 0; i < count; i++) this.matrix[pos + i] = bytes.slice(i * 4, i * 4 + 4);
        payload = [];
        break;
      }
      case 0x101: payload = this.matrix[pos]; break;
      case 0x201:
        assert.deepEqual([row, col], [255, 3]);
        assert.ok(layer === 255 || layer === 254);
        payload = [64, ...(layer === 255 ? this.diagnostics : this.lastDrop)];
        break;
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

test("read a fragmented diagnostic snapshot without writing any settings", async () => {
  const device = new Keyboard();
  device.diagnostics = new Uint8Array(64);
  const link = await bluetoothLink(device);
  const client = await connect(link);
  try {
    assert.equal(await readDiagnostics(client), null);
    device.diagnostics.set([76, 68, 1, 10, 100, 0, 0, 0, 3, 1, 2, 0, 7, 0, 1, 0, 1, 0, 4, 0, 4, 0]);
    device.diagnostics.set([
      255, 255, 255, 255, 2, 0,
      10, 0, 0, 0, 3, 10,
      80, 0, 0, 0, 1, 8,
    ], 46);
    device.lastDrop = device.diagnostics.slice();
    device.diagnostics.fill(0, 22);
    device.diagnostics.set([99, 0, 0, 0, 8, 0], 58);
    assert.deepEqual(await readDiagnostics(client), {
      windowMs: 10, counts: [259, 2, 7, 1, 1, 4, 4],
      history: [{ ageMs: 1, label: "Host link encrypted" }],
      lastDrop: [
        { ageMs: 101, label: "Split session ended · reason unavailable" },
        { ageMs: 90, label: "Split connection attempt · 10 ms window" },
        { ageMs: 20, label: "Host disconnected · HCI 0x08" },
      ]
    });
    device.diagnostics[2] = 2;
    await assert.rejects(readDiagnostics(client), /Unknown diagnostics format/);
    assert.deepEqual(device.writes, []);
  } finally {
    await link.close();
    client.free();
  }
});

async function saveKey(client, position, previous, code) {
  const index = indexOf(...position);
  await saveChanges(client, new Map([[index, { previous, code }]]));
  return code;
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

test("sleep setting uses only the unwired BT corners and survives a Rynk reconnect", async () => {
  const keys = positions(config.layout.map);
  assert.ok(!keys.some(k => k.row === 4 && [0, 11].includes(k.col)));
  const device = new Keyboard();
  const link = await bluetoothLink(device);
  const client = await connect(link);
  const changes = new Map();
  const legacy = await readKeyboard(client);
  assert.throws(() => stageSleep(changes, legacy, 30), /Unsupported/);
  // Seed the simulated firmware's two User actions using the real Wasm codec.
  await client.set_key(3, 4, 0, { Single: { User: 255 } });
  await client.set_key(3, 4, 11, { Single: { User: 143 } });
  device.writes.length = 0;
  const matrix = await readKeyboard(client);
  assert.ok(supportsSleep(matrix));
  assert.equal(sleepMinutes(matrix[sleepIndex]), 15);
  for (const minutes of [0, 121, 2.5]) assert.throws(() => stageSleep(changes, matrix, minutes));
  for (const minutes of sleepOptions) {
    stageSleep(changes, matrix, minutes);
    if (minutes === 15) assert.equal(changes.size, 0);
    else assert.equal(sleepMinutes(changes.get(sleepIndex).code), minutes);
  }
  stage(changes, matrix, 1, "B");
  await saveChanges(client, changes);
  assert.equal(device.writes.length, 2);
  await link.close();
  client.free();
  const next = await bluetoothLink(device);
  const reopened = await connect(next);
  const fresh = await readKeyboard(reopened);
  assert.equal(fresh[1], "B");
  assert.equal(sleepMinutes(fresh[sleepIndex]), 120);
  changes.clear();
  stageSleep(changes, fresh, 30);
  device.matrix[228] = [0];
  await assert.rejects(saveChanges(reopened, changes), /updated Rynk/);
  assert.equal(device.writes.length, 2);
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
  const client = { async get_capabilities() { return {}; }, async get_key() { return "No"; }, async set_key() {} };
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

test("stage across layers and bulk write only adjacent edits, preserving Delete", async () => {
  const device = new Keyboard();
  device.matrix[109] = [2, 1, 0, 76];
  const link = await bluetoothLink(device);
  const client = await connect(link);
  const before = await readKeyboard(client);
  assert.equal(before[109], "Delete");
  const pending = new Map();
  for (const i of [110, 53, 108, 107, 106, 105, 193]) stage(pending, before, i, "B");
  stage(pending, before, 53, "A");
  stage(pending, before, 107, "C");
  assert.equal(pending.size, 6);
  assert.equal(device.writes.length, 0);
  await saveChanges(client, pending);
  const expected = before.slice();
  for (const [i, { code }] of pending) expected[i] = code;
  assert.deepEqual(await readKeyboard(client), expected);
  assert.deepEqual(device.writes.toSorted((a, b) => indexOf(...a) - indexOf(...b)), [
    [1, 3, 9, 4], [1, 4, 2, [2, 1, 0, 5]], [3, 1, 1, [2, 1, 0, 5]],
  ]);
  await link.close();
  client.free();
});

test("preflight the entire batch and skip already applied keys on retry", async () => {
  const device = new Keyboard();
  const link = await bluetoothLink(device);
  const client = await connect(link);
  const before = await readKeyboard(client);
  const pending = new Map();
  for (const i of [0, 1, 193]) stage(pending, before, i, "B");
  device.matrix[193] = [2, 1, 0, 6];
  await assert.rejects(saveChanges(client, pending), /changed elsewhere/);
  assert.equal(device.writes.length, 0);
  device.matrix[193] = [2, 1, 0, 5];
  await saveChanges(client, pending);
  assert.deepEqual(device.writes, [[0, 0, 0, 2]]);
  await link.close();
  client.free();
});

test("read only affected pages, handle short replies and respect the bulk limit", async () => {
  const values = Array(240).fill("A");
  const writes = [], reads = [];
  let fullReads = 0;
  const client = {
    async get_capabilities() { return { max_bulk_keys: 3 }; },
    async get_keymap_bulk(...position) {
      const start = indexOf(...position);
      reads.push(start);
      return { actions: values.slice(start, start + (reads.length === 1 ? 2 : 3)) };
    },
    async read_all_keymap() { fullReads++; return values; },
    async set_keymap_bulk({ layer, start_row, start_col, actions }) {
      const start = indexOf(layer, start_row, start_col);
      writes.push([start, actions.length]);
      values.splice(start, actions.length, ...actions);
    },
  };
  const pending = new Map();
  for (let i = 60; i < 65; i++) stage(pending, values, i, "B");
  await saveChanges(client, pending);
  assert.deepEqual(writes, [[60, 3], [63, 2]]);
  assert.deepEqual(reads, [60, 63, 60, 63]);
  assert.equal(fullReads, 1);
});
