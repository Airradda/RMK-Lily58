// The inner keys sit beside Shift on the board, but share row 4 with the thumbs.
export const layers = ["Base", "Lower", "Raise", "BT"];
export const indexOf = (layer, row, col) => layer * 60 + row * 12 + col;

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
  if (/^User[0-7]$/.test(code)) return { Single: { User: Number(code[4]) } };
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

export async function saveKey(client, position, previous, code) {
  const current = describe(await client.get_key(...position));
  if (current !== previous) throw new Error("The binding changed elsewhere. Reconnect before editing.");
  await client.set_key(...position, binding(code));
  const actual = describe(await client.get_key(...position));
  if (actual !== code) throw new Error("Readback differs from the requested key. Reconnect to inspect it.");
  return actual;
}
