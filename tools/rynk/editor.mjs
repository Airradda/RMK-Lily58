import init, { all_hid_keycodes, connect } from "./pkg/rynk_wasm.js";
import { filters, hidLink, timed } from "./hid.mjs";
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
  toggle.disabled = busy || !navigator.hid;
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
  navigator.hid.removeEventListener("disconnect", old.onDrop);
  await old.link.close().catch(() => {});
  old.client?.free();
}

async function openKeyboard() {
  const [device] = await navigator.hid.requestDevice({ filters });
  if (!device) {
    message("No device selected. Pair RMK Lily58 in Linux before connecting.");
    return;
  }
  message("Reading all four layers…");
  await device.open();
  const link = hidLink(device);
  const current = session = { link, onDrop(event) {
    if (event.device !== device) return;
    current.dropped = true;
    link.close().catch(() => {});
    if (!busy) run(async () => { throw new Error("Bluetooth disconnected. Reconnect to read the keyboard."); });
  }};
  navigator.hid.addEventListener("disconnect", current.onDrop);
  current.client = await timed(connect(link));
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
  message(navigator.hid ? "Select a key to inspect it. Connect over Bluetooth to load and edit live bindings." :
    "WebHID is unavailable. Open this page on localhost in Chromium.", !navigator.hid);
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
