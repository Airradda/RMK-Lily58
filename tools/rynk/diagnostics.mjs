// One read-only extension of GetMacro, outside the Lily58 macro buffer.
// Layout mirrors nix/link-diagnostics.rs. Older RMK returns a zero-filled page.
export const counters = [
  "Host disconnects", "Split sessions ended", "Split connection attempts",
  "Discovery scans", "Connection timeouts", "Sleep entries", "Wake-ups"
];
const events = [
  "", "Host disconnected", "Split session ended", "Split connection attempt",
  "Discovery scan requested", "Split connection timed out", "Entered sleep",
  "Woke up", "Host link encrypted", "Split connected", "Scan stopped", "Split connection error"
];

export async function readDiagnostics(client) {
  const live = decode((await client.get_macro(0xffff)).data);
  if (!live) return null;
  const drop = live.counts[0] ? decode((await client.get_macro(0xfffe)).data) : null;
  return { ...live, lastDrop: drop?.history ?? [] };
}

function decode(data) {
  if (data.length !== 64) throw new Error("Incomplete diagnostic reply.");
  if (data.every(byte => byte === 0)) return null;
  const view = new DataView(Uint8Array.from(data).buffer);
  if (data[0] !== 76 || data[1] !== 68 || data[2] !== 1) {
    throw new Error("Unknown diagnostics format. Check the editor and firmware versions.");
  }
  const uptime = view.getUint32(4, true);
  const counts = counters.map((_, i) => view.getUint16(8 + i * 2, true));
  const history = [];
  for (let i = 22; i < 64; i += 6) {
    const id = data[i + 4], detail = data[i + 5];
    if (!id) continue;
    let label = events[id] ?? `Event ${id}`;
    if (id === 1 || id === 2) {
      label += detail ? ` · HCI 0x${detail.toString(16).padStart(2, "0")}` : " · reason unavailable";
    }
    if (id === 3 || id === 4) label += ` · ${detail} ms window`;
    history.push({ ageMs: (uptime - view.getUint32(i, true)) >>> 0, label });
  }
  return { windowMs: data[3], counts, history };
}
