import init, { all_hid_keycodes, connect } from "./pkg/rynk_wasm.js";
import { bluetoothLink, filters, timed } from "./bluetooth.mjs";
import { layers, indexOf, legend, positions, preview, readKeyboard, stage, saveChanges } from "./keyboard.mjs";

const byId = id => document.getElementById(id);
const choice = byId("choice"), save = byId("save"), toggle = byId("connect");
const changes = new Map();
let draftDevice;
let layer = 0, selected, defaults, matrix, session, lastSave;
let busy = false;

function message(text, error = false) {
  byId("status").textContent = text;
  byId("status").classList.toggle("error", error);
}

function selectedIndex() {
  return indexOf(layer, selected.row, selected.col);
}

function conflicts() {
  return [...changes].some(([i, edit]) => matrix[i] !== edit.previous);
}

function capLabel(code) {
  const label = legend(code);
  return label.length > 6 ? label.slice(0, 5) + "…" : label;
}

function draftMessage() {
  if (!changes.size) message("Select a key and choose a new binding.");
  else if (conflicts()) message("A binding changed elsewhere. Undo or revise the marked conflicts before applying.", true);
  else message("Highlighted changes are pending. Keep editing or apply them together.");
}

function render() {
  const live = session?.ready;
  toggle.disabled = busy || !navigator.bluetooth;
  toggle.querySelector("span").textContent = live ? "Disconnect" : "Connect Bluetooth";
  byId("source").textContent = live ? "Live over Bluetooth" : "Firmware preview";
  byId("source").classList.toggle("live", Boolean(live));
  for (const [i, button] of [...byId("layers").children].entries()) {
    button.setAttribute("aria-pressed", i === layer);
    const count = [...changes.keys()].filter(index => Math.floor(index / 60) === i).length;
    button.querySelector(".count").textContent = count || "";
  }
  for (const key of keys) {
    const { row, col, button, right } = key;
    const index = indexOf(layer, row, col);
    const edit = live && changes.get(index);
    const code = edit ? edit.code : matrix[index];
    const conflict = edit && edit.previous !== matrix[index];
    const label = capLabel(code);
    button.textContent = label;
    button.title = edit ? `${matrix[index]} → ${code} (${conflict ? "conflict" : "pending"})` : code;
    button.setAttribute("aria-label", `${right ? "Right" : "Left"} row ${row} column ${col}, ${button.title}`);
    button.classList.toggle("pending", Boolean(edit));
    button.classList.toggle("conflict", Boolean(conflict));
    button.setAttribute("aria-pressed", key === selected);
    button.classList.toggle("dim", code === "Transparent" || code === "No");
    button.classList.toggle("layer", code.startsWith("MO(") || code.startsWith("User"));
    button.classList.toggle("modifier", /^(Escape|Tab|[LR](Ctrl|Shift|Alt|Gui)|Space|Enter|Backspace)$/.test(code));
    button.classList.toggle("long", label.length > 2);
  }
  const { row, col, right } = selected;
  byId("position").textContent = `${layers[layer]} · ${right ? "Right" : "Left"} · Row ${row}, column ${col}`;
  const edit = live && changes.get(selectedIndex());
  const current = matrix[selectedIndex()];
  byId("current").textContent = current;
  const cap = byId("cap");
  cap.textContent = capLabel(current);
  cap.classList.toggle("long", cap.textContent.length > 2);
  choice.value = edit ? edit.code : "";
  choice.disabled = busy || !live;
  byId("undo").disabled = busy || !edit;
  byId("discard").disabled = busy || !changes.size;
  save.textContent = busy && live ? "Applying…" : changes.size === 1 ? "Apply 1 change" :
    changes.size ? `Apply ${changes.size} changes` : "Apply changes";
  save.disabled = busy || !live || !changes.size || conflicts();
}

function buildBoard() {
  layers.forEach((name, i) => {
    const button = document.createElement("button");
    button.className = "btn";
    const number = document.createElement("small");
    number.textContent = i;
    const count = document.createElement("span");
    count.className = "count";
    button.append(number, name, count);
    button.onclick = () => { layer = i; render(); };
    byId("layers").append(button);
  });
  for (const key of keys) {
    const { x, y, right, thumb } = key;
    const button = document.createElement("button");
    key.button = button;
    button.className = "btn key";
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
  if (changes.size && device.id !== draftDevice) {
    throw new Error("Pending edits belong to another keyboard. Reconnect to it or discard the edits.");
  }
  message("Connecting to Rynk over Bluetooth…");
  const current = session = { id: device.id };
  current.link = await bluetoothLink(device, () => {
    current.dropped = true;
    if (!busy) {
      disconnect();
      render();
      message("Bluetooth disconnected. Reconnect to read the keyboard.", true);
    }
  });
  current.client = await timed(connect(current.link));
  message("Reading all four layers…");
  matrix = await timed(readKeyboard(current.client), 30000);
  current.ready = true;
  if (changes.size) {
    for (const [i, edit] of changes) {
      if (matrix[i] === edit.code) changes.delete(i);
    }
    if (changes.size) draftMessage();
    else message("Reconnected. All pending changes are already on the keyboard.");
  } else if (lastSave && lastSave.id === device.id) {
    const matches = [...lastSave.edits].every(([i, edit]) => matrix[i] === edit.code);
    message(matches ? "Reconnected. All bindings from the last save match." :
      "One or more bindings differ from the last save. Check the live keymap.", !matches);
  } else {
    message("All four layers loaded. Select a key and choose a new binding.");
  }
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
  message(navigator.bluetooth ? "Select a key to inspect it. Connect over Bluetooth to edit bindings." :
    "Web Bluetooth is unavailable. Use the editor launcher or enable Web Bluetooth in Chromium on localhost.", !navigator.bluetooth);
} catch (error) {
  message("Could not load the editor. " + error.message, true);
  throw error;
}

choice.onchange = () => {
  draftDevice = session.id;
  stage(changes, matrix, selectedIndex(), choice.value || matrix[selectedIndex()]);
  render();
  draftMessage();
};
byId("undo").onclick = () => {
  changes.delete(selectedIndex());
  render();
  draftMessage();
};
byId("discard").onclick = () => {
  changes.clear();
  render();
  message("Pending changes discarded.");
};
window.addEventListener("beforeunload", event => {
  if (changes.size) event.preventDefault();
});
toggle.onclick = () => run(async () => {
  if (!session) return openKeyboard();
  await disconnect();
  message(changes.size ? "Disconnected. Reconnect in this tab to resume your pending edits." :
    "Disconnected. Showing the firmware defaults.");
});
save.onclick = () => run(async () => {
  message("Checking, applying and verifying changes…");
  lastSave = undefined;
  const edits = new Map(changes);
  await timed(saveChanges(session.client, edits), 12000 + 1000 * edits.size);
  lastSave = { id: session.id, edits };
  for (const [i, edit] of edits) matrix[i] = edit.code;
  changes.clear();
  message(edits.size === 1 ? "Applied and verified 1 change." : `Applied and verified ${edits.size} changes.`);
});
