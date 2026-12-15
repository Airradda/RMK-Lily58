// Build script for the project's private copy of RMK 0.9.0.
#[path = "build_common.rs"]
mod common;

use std::{env, fs, path::PathBuf};

fn main() {
    common::set_target_cfgs(&mut common::CfgSet::new());
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=build_common.rs");

    // Keep the storage IDs from the first battery-saving UF2s. The host
    // feature adds serialized keymap variants before the BLE storage keys.
    // Change these only when deliberately migrating or resetting storage.
    let storage_id: u32 = if cfg!(feature = "host") {
        0x05e8_c2d5
    } else {
        0x09c2_a1e3
    };
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(
        out.join("constants.rs"),
        format!("pub(crate) const BUILD_HASH: u32 = {storage_id:#010x};\n"),
    )
    .unwrap();
}
