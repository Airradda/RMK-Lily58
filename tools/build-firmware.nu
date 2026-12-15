# Use the same RMK storage IDs as the flake without editing Cargo's registry.
let packages = (cargo metadata --format-version 1 --locked | from json | get packages)
let rmk = ($packages | where name == "rmk" and version == "0.9.0" | first)
let source = ($rmk.manifest_path | path dirname)
let local = "target/rmk-0.9.0"
mkdir $local
for entry in [src README.md build_common.rs Cargo.toml] {
    if not ($local | path join $entry | path exists) {
        cp -r ($source | path join $entry) $local
    }
}
let build = ($local | path join build.rs)
if not ($build | path exists) or (open --raw $build) != (open --raw tools/rmk-build.rs) {
    cp tools/rmk-build.rs $build
}
cargo build --config 'paths = ["target/rmk-0.9.0"]' --release --locked --bins
