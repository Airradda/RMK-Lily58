// The inner keys sit beside Shift on the board, but share row 4 with the thumbs.
export const layers = ["Base", "Lower", "Raise", "BT"];
export const indexOf = (layer, row, col) => layer * 60 + row * 12 + col;

// The two unwired corners of the BT layer are reserved by rynk-sleep.patch.
export const sleepIndex = indexOf(3, 4, 11);
const markerIndex = indexOf(3, 4, 0);
export const sleepOptions = [1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120];
export function sleepMinutes(code) {
  const minutes = Number(/^User(\d+)$/.exec(code)?.[1]) - 128;
  return minutes >= 1 && minutes <= 120 ? minutes : undefined;
}
export function supportsSleep(matrix) {
  return matrix[markerIndex] === "User255" && sleepMinutes(matrix[sleepIndex]) !== undefined;
}
export function stageSleep(changes, matrix, minutes) {
  if (!supportsSleep(matrix) || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
    throw new Error("Unsupported sleep setting.");
  }
  stage(changes, matrix, sleepIndex, `User${128 + minutes}`);
}

export function positions(map) {
  const keys = [...map.matchAll(/\((\d+),(\d+)\)/g)].map(([, r, c]) => {
    const row = Number(r), col = Number(c);
    const right = col >= 6;
    const inner = row === 4 && (col === 5 || col === 6);
    const thumb = row === 4 && !inner;
    const x = inner ? (right ? 0 : 6) : col - (right ? 5 : 0);
    return { row, col, right, thumb, x, y: inner ? 3 : row };
  });
  if (keys.length !== 58 || new Set(keys.map(k => k.row * 12 + k.col)).size !== 58 ||
      keys.some(k => k.row >= 5 || k.col >= 12)) {
    throw new Error("Expected the Lily58 5 × 12 matrix with 58 keys.");
  }
  return keys;
}

const labels = {
  Escape: "Esc", Backspace: "Bksp", LeftBracket: "[", RightBracket: "]",
  Comma: ",", Dot: ".", Slash: "/", Backslash: "\\", Semicolon: ";", Quote: "'",
  Minus: "-", Equal: "=", Grave: "`", PrintScreen: "PrtSc", Delete: "Del",
  PageDown: "PgDn", PageUp: "PgUp", CapsLock: "Caps", ScrollLock: "ScrLk",
  Left: "←", Up: "↑", Down: "↓", Right: "→", Transparent: "▽", No: "Off",
  "WM(LeftBracket, LShift)": "{", "WM(RightBracket, LShift)": "}",
  "WM(Equal, LShift)": "+", "WM(Space, LCtrl | LGui)": "⌃⌘Sp",
};
export function legend(code) {
  if (/^Kc\d$/.test(code)) return code.slice(2);
  if (/^MO\(\d\)$/.test(code)) return layers[code[3]] ?? code;
  if (/^User[0-4]$/.test(code)) return "BT " + code[4];
  if (code === "User7") return "Clear";
  return labels[code] ?? code;
}

// Only the offline preview uses the text bindings. Writes always start from
// the live matrix and are limited to one explicitly chosen position.
export function preview(config, keys) {
  const matrix = Array(240).fill("No");
  config.keymap.layer.forEach(({ keys: text }, layer) => {
    const codes = text.match(/\w+\([^)]*\)|\S+/g);
    if (codes.length !== keys.length) throw new Error("Unexpected Lily58 layer size.");
    keys.forEach(({ row, col }, i) => {
      const code = codes[i];
      matrix[indexOf(layer, row, col)] = code === "_" ? "Transparent" :
        code.startsWith("@") ? config.aliases[code.slice(1)] : code;
    });
  });
  return matrix;
}

const modifiers = ["LCtrl", "LShift", "LAlt", "LGui", "RCtrl", "RShift", "RAlt", "RGui"];
const fields = ["left_ctrl", "left_shift", "left_alt", "left_gui",
  "right_ctrl", "right_shift", "right_alt", "right_gui"];
export function describe(action) {
  if (typeof action === "string") return action;
  const single = action.Single;
  if (single?.Key?.Hid) return single.Key.Hid;
  if (single?.LayerOn != null) return `MO(${single.LayerOn})`;
  if (single?.User != null) return `User${single.User}`;
  if (single?.KeyWithModifier) {
    const [code, bits] = single.KeyWithModifier;
    const held = modifiers.filter((_, i) => bits[fields[i]]);
    return `WM(${code}, ${held.join(" | ")})`;
  }
  return JSON.stringify(action);
}

export function binding(code) {
  if (code === "Transparent" || code === "No") return code;
  if (/^MO\([0-3]\)$/.test(code)) return { Single: { LayerOn: Number(code[3]) } };
  if (/^User[0-7]$/.test(code) || sleepMinutes(code)) return { Single: { User: Number(code.slice(4)) } };
  const modified = /^WM\((\w+), (.+)\)$/.exec(code);
  if (modified) {
    const held = modified[2].split(" | ");
    const bits = Object.fromEntries(fields.map((field, i) => [field, held.includes(modifiers[i])]));
    return { Single: { KeyWithModifier: [modified[1], bits] } };
  }
  return { Single: { Key: { Hid: code } } };
}

export function validate(info, caps) {
  const { major, minor, patch } = info.rmk_version;
  if (info.vendor_id !== 0x4c4b || info.product_id !== 0x4643 ||
      info.product_name !== "RMK Lily58" || major !== 0 || minor !== 9 || patch !== 0 ||
      caps.num_layers !== 4 || caps.num_rows !== 5 || caps.num_cols !== 12 ||
      !caps.is_split || !caps.ble_enabled || !caps.storage_enabled) {
    throw new Error("Choose RMK Lily58 running the RMK 0.9.0 Rynk firmware with storage.");
  }
}

export async function readKeyboard(client) {
  const [info, caps] = await Promise.all([client.get_device_info(), client.get_capabilities()]);
  validate(info, caps);
  return readMatrix(client);
}

async function readMatrix(client) {
  const matrix = await client.read_all_keymap();
  if (matrix.length !== 240) throw new Error("Incomplete keymap. Reconnect to read it again.");
  return matrix.map(describe);
}

function positionOf(index) {
  return [Math.floor(index / 60), Math.floor(index % 60 / 12), index % 12];
}

// One draft per matrix position, even after switching layers or revising a key.
export function stage(changes, matrix, index, code) {
  if (matrix[index] === code) changes.delete(index);
  else changes.set(index, { previous: matrix[index], code });
}

// Rynk 0.3 supports four simultaneous requests. Nearby edits can share one
// page for both preflight and verification, even when their writes have gaps.
const windowSize = 4;
async function readSelected(client, indices, limit) {
  const pages = [];
  for (const i of indices) {
    const last = pages.at(-1);
    if (last && i - last.start < limit) last.end = i;
    else pages.push({ start: i, end: i });
  }
  if (pages.length > windowSize) return readMatrix(client);
  const values = [];
  await Promise.all(pages.map(async ({ start, end }) => {
    const position = positionOf(start);
    if (start === end) {
      values[start] = describe(await client.get_key(...position));
    } else {
      const { actions } = await client.get_keymap_bulk(...position);
      actions.forEach((action, offset) => { values[start + offset] = describe(action); });
    }
  }));
  // The firmware can shorten a page when it has other requests queued.
  if (indices.some(i => !(i in values))) return readMatrix(client);
  return values;
}

export async function saveChanges(client, changes) {
  if (!changes.size) return;
  const indices = [...changes.keys()].sort((a, b) => a - b);
  const { max_bulk_keys: limit } = await client.get_capabilities();
  const before = await readSelected(client, changes.has(sleepIndex)
    ? [...new Set([...indices, markerIndex])].sort((a, b) => a - b) : indices, limit);
  if (changes.has(sleepIndex) && (!supportsSleep(before) || !sleepMinutes(changes.get(sleepIndex).code))) {
    throw new Error("Reconnect with the updated Rynk firmware to set sleep time.");
  }
  const runs = [];
  for (const i of indices) {
    const { previous, code } = changes.get(i);
    if (before[i] === code) continue; // Already applied before a disconnect.
    if (before[i] !== previous) throw new Error("A binding changed elsewhere. Reconnect to review your edits.");
    const last = runs.at(-1);
    if (last && last.start + last.actions.length === i && last.actions.length < limit) {
      last.actions.push(binding(code));
    } else {
      runs.push({ start: i, actions: [binding(code)] });
    }
  }

  // Only contiguous edits can share a write. Never fill gaps with cached keys.
  for (let offset = 0; offset < runs.length; offset += windowSize) {
    await Promise.all(runs.slice(offset, offset + windowSize).map(({ start, actions }) => {
      const [layer, start_row, start_col] = positionOf(start);
      return actions.length === 1
        ? client.set_key(layer, start_row, start_col, actions[0])
        : client.set_keymap_bulk({ layer, start_row, start_col, actions });
    }));
  }
  const after = await readSelected(client, indices, limit);
  if (indices.some(i => after[i] !== changes.get(i).code)) {
    throw new Error("Readback differs from the requested changes. Reconnect to review your edits.");
  }
}
