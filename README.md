# RMK on the Lily58

This prototype targets a standard Lily58 with two nice!nano v2 controllers and their factory Adafruit UF2 bootloaders. The left half is the central and connects to the host over USB or Bluetooth. The right half sends key events to the left over Bluetooth. Confirm your controller model and PCB wiring before flashing.

The GPIO order and the 58 matrix positions follow the [ZMK Lily58 shield](https://github.com/zmkfirmware/zmk/tree/main/app/boards/shields/lily58) and the [nice!nano Pro Micro pin map](https://github.com/zmkfirmware/zmk/blob/main/app/module/boards/nicekeyboards/nice_nano/arduino_pro_micro_pins.dtsi). The Rust entry points follow the [RMK 0.9.0 nRF52840 split example](https://github.com/rmk-rs/rmk/tree/rmk-v0.9.0/examples/use_config/nrf52840_ble_split). The prototype uses the example's USB IDs.

## Keymap

[`keyboard.toml`](keyboard.toml) ports the Base, Lower, Raise, and BT layers from [`lily58_keymap.yaml`](lily58_keymap.yaml). The YAML describes a drawing, so the port treats Lower and Raise as momentary layers. Hold both thumb keys to reach BT. The Lower drawing labels the Space position as held Enter, which the port maps to Enter while Lower is active.

On BT, the number-row keys 1 through 5 select profiles 0 through 4. The two inner keys select profiles 0 and 1. The two thumb keys labeled BT CLR clear the active host bond. RMK also clears an individual profile's bond when you hold its profile key for five seconds. Braces and plus use shifted US-layout HID keycodes.

## Build and package

Use Rust stable with the ARM target, `arm-none-eabi-gcc` on PATH, and libclang discoverable by bindgen.

```nu
rustup target add thumbv7em-none-eabihf
rustup component add llvm-tools
cargo install --locked cargo-binutils cargo-hex-to-uf2
cargo build --release --locked --bins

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

The prototype covers the switch matrix and Bluetooth controls. OLED, encoder, and lighting support are outside this first build.
