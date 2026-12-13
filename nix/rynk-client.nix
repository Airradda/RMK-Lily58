{ pkgs }:
let
  target = "wasm32-unknown-unknown";
  rust = pkgs.rust-bin.stable."1.100.1".minimal.override { targets = [ target ]; };
  platform = pkgs.makeRustPlatform { cargo = rust; rustc = rust; };
in
platform.buildRustPackage (finalAttrs: {
  pname = "rynk-wasm";
  version = "0.3.0";
  src = pkgs.fetchCrate {
    inherit (finalAttrs) pname version;
    hash = "sha256-uZdUIOmuZZtGRt2Wm6EmHnM4/HA0AMhMx+56j4hzu2Q=";
  };
  cargoHash = "sha256-pPTY173p16O3TBUTyAHfcEqscXAbCXQhCg/zy5ijbsU=";
  # Match wasm-bindgen in the published crate's Cargo.lock.
  nativeBuildInputs = [ pkgs.wasm-bindgen-cli_0_2_127 ];
  doCheck = false;
  auditable = false;
  buildPhase = ''
    cargo build --release --locked --offline --target ${target}
  '';
  installPhase = ''
    wasm-bindgen --target web --out-dir "$out" target/${target}/release/rynk_wasm.wasm
  '';
})
