# RMK on the Lily58

This prototype targets a standard Lily58 with two nice!nano v2 controllers and their factory Adafruit UF2 bootloaders. The left half is the central and connects to the host over USB or Bluetooth. The right half sends key events to the left over Bluetooth. Confirm your controller model and PCB wiring before flashing.

The GPIO order and the 58 matrix positions follow the [ZMK Lily58 shield](https://github.com/zmkfirmware/zmk/tree/main/app/boards/shields/lily58) and the [nice!nano Pro Micro pin map](https://github.com/zmkfirmware/zmk/blob/main/app/module/boards/nicekeyboards/nice_nano/arduino_pro_micro_pins.dtsi). The Rust entry points follow the [RMK 0.9.0 nRF52840 split example](https://github.com/rmk-rs/rmk/tree/rmk-v0.9.0/examples/use_config/nrf52840_ble_split). The prototype uses the example's USB IDs.

## Keymap

[`keyboard.toml`](keyboard.toml) ports the Base, Lower, Raise, and BT layers from [`lily58_keymap.yaml`](lily58_keymap.yaml). The YAML describes a drawing, so the port treats Lower and Raise as momentary layers. Hold both thumb keys to reach BT. The Lower drawing labels the Space position as held Enter, which the port maps to Enter while Lower is active. On Base, the two inner keys type `[` and `]`, or `{` and `}` with Shift on a US layout.

On BT, the number-row keys 1 through 5 select profiles 0 through 4. The two inner keys select profiles 0 and 1. The two thumb keys labeled BT CLR clear the active host bond. RMK also clears an individual profile's bond when you hold its profile key for five seconds. Braces and plus use shifted US-layout HID keycodes.

## Bluetooth keymap editor

The [Rynk editor](tools/rynk/index.html) uses Web Bluetooth to edit both halves through the Rynk GATT service on the left controller. USB can stay plugged in for typing. The editor needs no raw HID device permissions or native bridge.

### First-time setup

Skip flashing if the left half already runs the current Rynk build. The normal firmware keeps host editing disabled. To build the optional firmware, run these commands from the repository root.

```nu
mkdir target
nix build path:.#rynk --out-link target/rynk
```

Flash only `target/rynk/lily58-left.uf2` if the right half already runs this project's RMK 0.9.0 firmware. Enabling Rynk also exposes a USB configuration interface in the firmware, so use this build only with trusted hosts.

Pair **RMK Lily58** in Linux and keep it connected over Bluetooth. If the browser cannot find the keyboard, check the active Bluetooth profile.

### Adjust sleep time

Connect in the editor, choose **Sleep after** below the keyboard and click **Apply changes**. Both Rynk builds default to 15 minutes and offer presets from 1 minute to 2 hours. The timer restarts when you apply the change. Allow a few seconds for the left controller to save it before powering down. Longer timeouts can reduce battery life.

If the connected editor shows **Unavailable**, update the left half once with the current Rynk or low-latency Rynk image. The right half follows the left half’s sleep state. The editor uses the two unwired corners of the BT layer for a capability marker and the saved timeout. All 58 physical keys remain available on each layer.

### Bluetooth pairing across updates

The flake and [Nushell build script](tools/build-firmware.nu) preserve Bluetooth bonds across compatible flashes of the same variant, starting with the five-minute sleep build. Rynk also keeps saved key bindings, so use the editor to change an existing layout. Plain `cargo build` uses RMK's timestamp-based storage ID and can erase bonds after a clean rebuild.

The standard and Rynk variants store Bluetooth records under different keys. Switching variants or upgrading from an older storage format can reset saved settings. If Linux repeatedly reconnects after such a change, forget only **RMK Lily58** on the host and pair it once on the same keyboard profile.

### Diagnosing Bluetooth disconnects

Start with the regular Rynk left image. In the editor, connect and open **Bluetooth diagnostics → Read snapshot**. After a dropout, reconnect to the same keyboard and read again before resetting or flashing. The left half keeps counters and the most recent seven events in RAM. **Through last host disconnect** keeps the six preceding events and that disconnect even if later retries fill the live history. Times are relative to each snapshot read. No key data is collected.

Check whether a split session ended and a connection attempt or discovery scan started before the host disconnected. The window next to an attempt is the requested scan window. A split session can end without a controller reason, including during service discovery. Event order reflects when firmware tasks observed changes. It cannot establish radio interference by itself. A reboot clears all counters and history.

For a comparison, keep the same sleep setting and use the experimental build below on the left half only.

```nu
nix build path:.#rynk-short-scan --out-link target/rynk-short-scan
```

The regular and low-latency images request 30 ms of scanning per 100 ms. The experimental image uses regular host timing and requests 10 ms for split connection attempts and discovery started while Bluetooth is connected to the host. It retains 30 ms otherwise. The shorter window can slow right-half recovery. Compare host disconnect counts over similar periods and record the snapshot before switching images.

### Testing Bluetooth typing delays

For delays on both halves, try the optional Rynk build below. It asks the computer to allow at most 30 ms between idle radio events, down from about 460 ms. A keypress can already trigger earlier transmission, so the idle interval alone does not predict typing delay. The host can reject the request. More frequent radio activity can shorten left-half battery life.

```nu
nix build path:.#rynk-low-latency --out-link target/rynk-low-latency
```

Flash only `target/rynk-low-latency/lily58-left.uf2`. This keeps the Rynk storage ID, split link settings and adjustable sleep timer. Unplug USB, allow 15 seconds for Bluetooth negotiation, then compare continuous typing and the first few keys after a short pause. If delays persist, compare with the left half connected directly over USB. Flash `target/rynk/lily58-left.uf2` to restore the regular timing.

### Launch and edit

```nu
nix run path:.#editor -- --open
```

The launcher serves the editor on a free loopback port and opens Helium, Chromium or Google Chrome in a dedicated profile with `--enable-features=WebBluetooth`. Your regular browser can stay open. To use an existing browser with Web Bluetooth enabled, run `nix run path:.#editor` and open [the local editor](http://127.0.0.1:8058). Stop the server with Ctrl+C.

1. The initial preview comes from `keyboard.toml`. Click **Connect Bluetooth**, choose **RMK Lily58**, and wait for **Live over Bluetooth**.
2. Choose a key and a new binding. Repeat on either half or any layer. Dots mark pending keys and each layer shows its count. **Undo** clears the selected edit. **Discard all** clears every pending edit.
3. Click **Apply changes** once. The editor checks the original bindings, groups consecutive edits into bulk writes, then reads the changed keys back. Unedited positions stay untouched. Keep the layer and Bluetooth controls accessible.
4. If a batch is interrupted, some changes may already be on the keyboard. Reconnect in the same tab. The editor removes confirmed edits and flags conflicts for review. Pending edits are lost if you close or reload the tab. Applying changes leaves the repository unchanged.
5. To check persistence, temporarily change a transparent BT key to **F12** and apply it. Allow a few seconds for the flash write, click **Disconnect** and power-cycle the left controller, including USB power. Reconnect in the same tab to compare the fresh reading with the last verified save. Restore **Transparent** and apply again.

The Nix build packages `rynk-wasm` 0.3.0 with the same `rmk-types` 0.4.0 used by the firmware. `nix flake check path:.` checks both firmware variants and tests the compiled client against a simulated GATT peripheral. Physical pairing and flash persistence require the keyboard.

## nice!view displays

Both nice!view displays use the same status layout. The original monogram shows host Bluetooth, and the mirrored monogram next to it shows the split link. Each monogram appears when its link is connected. The right hides both monograms when the split link is down because it loses the central half's status feed. The [display driver](src/nice_view.rs) uses the standard adapter wiring with chip select on `P0_06`, MOSI on `P0_17`, and clock on `P0_20`. It keeps the panel's VCOM signal alternating during sleep. [nice!view pinout](https://nicekeyboards.com/docs/nice-view/pinout-schematic/) · [ZMK adapter wiring](https://github.com/zmkfirmware/zmk/tree/main/app/boards/shields/nice_view_adapter)

On the nice!nano v2, the driver brings `P0_13` high to enable external VCC and waits 50 ms before using SPI. [ZMK nice!nano v2 board definition](https://github.com/zmkfirmware/zmk/blob/v0.2/app/boards/arm/nice_nano/nice_nano_v2.dts)

Each half estimates its own battery percentage from the nice!nano v2 supply voltage. Compare readings with USB unplugged. The percentage can fluctuate under load. RMK samples the battery at startup and about every 30 seconds.

Both halves wait for a keypress when the matrix is idle. After the idle timeout (five minutes on standard firmware, initially 15 minutes on Rynk), the displays blank and RMK requests a slower Bluetooth connection between halves. To check wake-up, try a key on each half after separate idle periods and verify that the first character appears.

The lock dot shows the host's Caps Lock state. This layout hides Num Lock because the keymap has no Num Lock binding. To show it in a custom layout, turn on **Show Num Lock** under **Lock indicators** in the display lab.

Open the [display lab](tools/display-lab.html) in a browser to try layouts on both 68 × 160 panels. Select a panel, then drag an element on the canvas or select it from the element list to edit its coordinates and font. Use the checkboxes in the element list to show or hide items, and **Keyboard state** to try different layers and status values. Save or load the draft JSON under **Layout file**. The firmware builds from [display-layout.json](src/display-layout.json). Update that file with an exported design and rebuild both UF2s to apply it.

**Element scale** changes the pixels an item uses on the panel. **Zoom** changes the browser view. Set **WPM alignment** to **Left** to keep the value's starting position fixed as digits are added. Choose **One row** for horizontal modifiers, or use **Panel settings → Apply glance preset** to put a larger battery readout below a single modifier row. The left firmware displays the last macro trigger, Bluetooth profile selection, bond clear, or Ctrl+GUI+Space shortcut. Enter a sample under **Keyboard state** to preview a label in the lab.

Choose **Custom bitmap** in the element list to draw pixels or import a PNG, JPEG, WebP, or GIF. The lab fits larger images to the panel and converts them to one bit per pixel. **Firmware bitmap** shows the packed bytes and a Rust drawing snippet for the selected half. The layout JSON also saves those pixels.

## Build and package

### With Nix

Build both halves with the locked toolchain on Linux.

```nu
nix build path:.
```

The images are `result/lily58-left.uf2` and `result/lily58-right.uf2`. Use `nix develop path:.` to get Rust, the Cortex-M target, ARM GCC, libclang, and the UF2 tools for local development. The explicit `path:.` works in a non-colocated Jujutsu workspace.

Run `nix flake check path:.` to build the firmware package and check both UF2 files for the nRF52840 family ID, complete blocks, and writes within the application flash range.

### Without Nix

Use Rust stable with the ARM target, `arm-none-eabi-gcc` on PATH, and libclang discoverable by bindgen.

```nu
rustup target add thumbv7em-none-eabihf
rustup component add llvm-tools
cargo install --locked cargo-binutils cargo-hex-to-uf2
nu tools/build-firmware.nu

mkdir target/uf2
for half in [lily58-left lily58-right] {
    let elf = $"target/thumbv7em-none-eabihf/release/($half)"
    let hex = $"target/uf2/($half).hex"
    let uf2 = $"target/uf2/($half).uf2"
    rust-objcopy -O ihex $elf $hex
    cargo hex-to-uf2 --input-path $hex --output-path $uf2 --family nrf52840
}
```

## First hardware check

1. Double-tap reset on each controller to open its UF2 drive. Copy `lily58-left.uf2` to the left controller and `lily58-right.uf2` to the right. [nice!nano flashing instructions](https://nicekeyboards.com/docs/nice-nano/getting-started/#flashing-firmware-and-bootloaders)
2. Power both halves and plug the left into USB. Check that keys on both halves register, especially the two inner keys and the eight thumb keys.
3. Check Lower, Raise, the shifted symbols, and the Ctrl+GUI+Space shortcut. Then unplug USB, select a Bluetooth profile, and pair with **RMK Lily58**. Check profile switching and that the right half reconnects after a power cycle.
4. With both halves connected, check that both screens read `BASE`. Hold Lower or Raise and check for `LOWER` or `RAISE`. Hold both for `BT`, then release both to return to `BASE`.

### If Linux reports an input/output error during the copy

The UF2 drive disappears when the bootloader finishes writing and starts the firmware. Linux can still be flushing writes to the drive at that point and report an input/output error. [Adafruit bootloader source](https://github.com/adafruit/Adafruit_nRF52_Bootloader/blob/master/src/usb/msc_uf2.c#L185-L227)

For the left half, look for `RMK Lily58` with USB ID `4c4b:4643` in `journalctl -k` or try typing over USB. For the right half, power both halves and try a right-side key with the left plugged into USB. The right half sends its keys to the left over Bluetooth.
