import init, { all_hid_keycodes, connect } from "./pkg/rynk_wasm.js";
import { bluetoothLink, filters, timed } from "./bluetooth.mjs";
import { layers, indexOf, legend, positions, preview, readKeyboard, saveKey } from "./keyboard.mjs";

const byId = id => document.getElementById(id);
const choice = byId("choice"), save = byId("save"), toggle = byId("connect");
let layer = 0, selected, defaults, matrix, session, lastSave;
let busy = false;

function message(text, error = false) {
  byId("status").textContent = text;
  byId("status").classList.toggle("error", error);
}

function updateSave() {
  save.disabled = busy || !session?.ready || !choice.value ||
    choice.value === matrix[indexOf(layer, selected.row, selected.col)];
}

function render() {
  const live = session?.ready;
  toggle.disabled = busy || !navigator.bluetooth;
  toggle.querySelector("span").textContent = live ? "Disconnect" : "Connect Bluetooth";
  byId("source").textContent = live ? "Live over Bluetooth" : "Firmware preview";
  byId("source").classList.toggle("live", Boolean(live));
  for (const [i, button] of [...byId("layers").children].entries()) {
    button.setAttribute("aria-pressed", i === layer);
    button.disabled = busy;
  }
  for (const key of keys) {
    const { row, col, button, right } = key;
    const code = matrix[indexOf(layer, row, col)];
    const label = legend(code);
    button.textContent = label.length > 6 ? label.slice(0, 5) + "…" : label;
    button.title = code;
    button.setAttribute("aria-label", `${right ? "Right" : "Left"} row ${row} column ${col}, ${code}`);
    button.setAttribute("aria-pressed", key === selected);
    button.classList.toggle("dim", code === "Transparent" || code === "No");
    button.classList.toggle("layer", code.startsWith("MO(") || code.startsWith("User"));
    button.classList.toggle("long", label.length > 2);
    button.disabled = busy;
  }
  const { row, col, right } = selected;
  byId("position").textContent = `${layers[layer]} · ${right ? "Right" : "Left"} · Row ${row}, column ${col}`;
  byId("current").textContent = matrix[indexOf(layer, row, col)];
  choice.value = "";
  choice.disabled = busy || !live;
  updateSave();
}

function buildBoard() {
  layers.forEach((name, i) => {
    const button = document.createElement("button");
    const number = document.createElement("small");
    number.textContent = i;
    button.append(number, name);
    button.onclick = () => { layer = i; render(); };
    byId("layers").append(button);
  });
  for (const key of keys) {
    const { x, y, right, thumb } = key;
    const button = document.createElement("button");
    key.button = button;
    button.className = "key";
    button.style.gridArea = `${y + 1} / ${x + 1 + (thumb ? (right ? -1 : 1) : 0)}`;
    const offset = [6, 6, -4, -13, -5, 2, 2][right ? 6 - x : x];
    button.style.setProperty("--offset", `${thumb ? 12 : offset}%`);
    button.onclick = () => { selected = key; render(); };
    byId(right ? "right" : "left").append(button);
  }
  function group(title, codes) {
    const group = document.createElement("optgroup");
    group.label = title;
    for (const code of codes) {
      const short = legend(code);
      group.append(new Option(short === code ? code : `${code}   ${short}`, code));
    }
    choice.append(group);
  }
  group("Layer actions", ["Transparent", "No", ...layers.map((_, i) => `MO(${i})`)]);
  group("Lily58 shortcuts", [...new Set(defaults.filter(code => /^(WM\(|User)/.test(code)))]);
  // Skip the reserved HID usages and error reports.
  group("Keyboard", all_hid_keycodes().slice(4));
}

async function disconnect() {
  const old = session;
  session = undefined;
  matrix = defaults;
  if (!old) return;
  await old.link?.close();
  old.client?.free();
}

async function openKeyboard() {
  let device;
  try {
    device = await navigator.bluetooth.requestDevice({ filters });
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
    message("No keyboard selected. Check the active Bluetooth profile and Linux pairing.");
    return;
  }
  message("Connecting to Rynk over Bluetooth…");
  const current = session = {};
  current.link = await bluetoothLink(device, () => {
    current.dropped = true;
    if (!busy) {
      disconnect();
      render();
      message("Bluetooth disconnected. Reconnect to read the keyboard.", true);
    }
  });
  message("Reading all four layers…");
  current.client = await timed(connect(current.link));
  matrix = await timed(readKeyboard(current.client), 30000);
  current.ready = true;
  if (lastSave) {
    const { position, code } = lastSave;
    const actual = matrix[indexOf(...position)];
    const location = locationName(position);
    message(actual === code ? `Reconnected. ${location} still reads ${code}.` :
      `After reconnecting, ${location} reads ${actual}. Expected ${code}.`, actual !== code);
  } else {
    message("All four layers loaded. Select a key and choose a new binding.");
  }
}

function locationName([layer, row, col]) {
  return `${layers[layer]} row ${row}, column ${col}`;
}

async function run(operation) {
  if (busy) return;
  busy = true;
  render();
  try {
    await operation();
    if (session?.dropped) throw new Error("Bluetooth disconnected. Reconnect to check the keymap.");
  } catch (error) {
    await disconnect();
    const detail = error.name === "TransportError" ? "Bluetooth communication failed. Reconnect to check the keymap." :
      error.message || String(error);
    message(detail, true);
  } finally {
    busy = false;
    render();
  }
}

let keys;
try {
  await init();
  const config = await (await fetch("./layout.json")).json();
  keys = positions(config.layout.map);
  selected = keys.find(key => key.row === 4 && key.col === 5);
  defaults = matrix = preview(config, keys);
  buildBoard();
  render();
  message(navigator.bluetooth ? "Select a key to inspect it. Connect over Bluetooth to load and edit live bindings." :
    "Web Bluetooth is unavailable. Use the editor launcher or enable Web Bluetooth in Chromium on localhost.", !navigator.bluetooth);
} catch (error) {
  message("Could not load the editor. " + error.message, true);
  throw error;
}

choice.onchange = updateSave;
toggle.onclick = () => run(async () => {
  if (!session) return openKeyboard();
  await disconnect();
  message("Disconnected. Showing the firmware defaults.");
});
save.onclick = () => {
  const code = choice.value;
  const position = [layer, selected.row, selected.col];
  const index = indexOf(...position);
  run(async () => {
    message("Saving and reading back the binding…");
    lastSave = undefined;
    matrix[index] = await timed(saveKey(session.client, position, matrix[index], code));
    lastSave = { position, code };
    message(`Verified ${code} on ${locationName(position)}. Reconnect after a power cycle to check persistence.`);
  });
};
