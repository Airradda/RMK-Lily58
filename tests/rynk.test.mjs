import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect, initSync } from "./pkg/rynk_wasm.js";
import { hidLink, timed } from "./hid.mjs";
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
// handshake, bulk pager and binding serialization through WebHID reports.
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
  opened = true;
  productName = "RMK Lily58";
  matrix = Array.from({ length: 240 }, () => [2, 1, 0, 4]); // Single(Key(Hid(A)))
  writes = [];
  async close() { this.opened = false; }
  async sendReport(id, report) {
    assert.equal(id, 0);
    assert.equal(report.length, 32);
    if (!report.some(Boolean)) return; // Driver sends a delimiter to resync.
    const [lo, hi, seq, layer, row, col, ...action] = decode(report);
    const pos = indexOf(layer, row, col);
    let payload;
    switch (lo + hi * 256) {
      case 1: payload = [0, 1]; break;
      case 2: payload = [4, 5, 12, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1, 5, 128, 4, 16, 1, 32, 1]; break;
      case 10: payload = [0, 9, 0, 203, 152, 1, 195, 140, 1, 0, 10, ...new TextEncoder().encode(this.productName), 0]; break;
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
    for (let i = 0; i < reply.length; i += 32) {
      const data = new Uint8Array(32);
      data.set(reply.slice(i, i + 32));
      const event = new Event("inputreport");
      this.dispatchEvent(Object.assign(event, { data: new DataView(data.buffer), reportId: 0 }));
    }
  }
}

test("read four layers, write one key on the right and read it back after reconnect", async () => {
  const device = new Keyboard();
  const link = hidLink(device);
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
  const next = hidLink(device);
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
  device.productName = "Otherboard";
  const link = hidLink(device);
  const client = await connect(link);
  await assert.rejects(readKeyboard(client), /Choose RMK Lily58/);
  await link.close();
  client.free();
});

test("fail a mismatched readback and end a pending receive on disconnect", async () => {
  const client = { async get_key() { return "No"; }, async set_key() {} };
  await assert.rejects(saveKey(client, [0, 4, 5], "No", "A"), /Readback differs/);
  const link = hidLink(new Keyboard());
  const pending = link.recv();
  await link.close();
  assert.equal((await pending).length, 0);
  await assert.rejects(timed(new Promise(() => {}), 5), /No reply/);
});
