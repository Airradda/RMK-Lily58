{
  description = "RMK firmware for the Lily58 split keyboard";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    rust-overlay.url = "github:oxalica/rust-overlay";
    rust-overlay.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs =
    { nixpkgs, rust-overlay, ... }:
    let
      lib = nixpkgs.lib;
      forLinux = lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
      target = "thumbv7em-none-eabihf";
      forHost =
        system:
        let
          pkgs = import nixpkgs {
            inherit system;
            overlays = [ rust-overlay.overlays.default ];
          };
          rust = pkgs.rust-bin.stable."1.100.1".minimal.override {
            targets = [ target ];
          };
          rustPlatform = pkgs.makeRustPlatform {
            cargo = rust;
            rustc = rust;
          };
          armGcc = pkgs.pkgsCross.arm-embedded.stdenv.cc;
          # Expose the ARM tools without replacing the host compiler in stdenv.
          armTools = pkgs.linkFarm "lily58-arm-tools" [
            {
              name = "bin";
              path = "${armGcc}/bin";
            }
          ];
          hexToUf2 = pkgs.rustPlatform.buildRustPackage (finalAttrs: {
            pname = "cargo-hex-to-uf2";
            version = "0.1.2";
            src = pkgs.fetchCrate {
              inherit (finalAttrs) pname version;
              hash = "sha256-5s7tn/rlZPeB+JjumX+NYOCCaY0Q2UoQQAyj47OcLAU=";
            };
            cargoHash = "sha256-4bNL5W0OF8NbRTFhDrArdpjRsSWoTwnnTDcPcOvPSNU=";
          });
          tools = [
            rust
            armTools
            hexToUf2
          ];
          buildEnv = {
            LIBCLANG_PATH = "${pkgs.llvmPackages.libclang.lib}/lib";
            CC_thumbv7em_none_eabihf = "${armGcc}/bin/arm-none-eabi-gcc";
            AR_thumbv7em_none_eabihf = "${armGcc}/bin/arm-none-eabi-ar";
          };
        in
        rec {
          rynkClient = import ./nix/rynk-client.nix { inherit pkgs; };
          editor = import ./nix/editor.nix { inherit pkgs rynkClient; };

          shell = pkgs.mkShell {
            packages = tools;
            env = buildEnv;
          };

          firmware = rustPlatform.buildRustPackage {
            pname = "rmk-lily58";
            inherit ((lib.importTOML ./Cargo.toml).package) version;
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./.cargo/config.toml
                ./Cargo.toml
                ./Cargo.lock
                ./build.rs
                ./keyboard.toml
                ./memory.x
                ./src
              ];
            };
            cargoLock.lockFile = ./Cargo.lock;
            nativeBuildInputs = tools;
            env = buildEnv;
            # Replace the timestamp-based ID in the private copy of RMK.
            prePatch = ''
              cp ${./tools/rmk-build.rs} "$cargoDepsCopy/rmk-0.9.0/build.rs"
            '';
            # These are bare-metal binaries and can't run on the build host.
            doCheck = false;
            auditable = false;
            buildPhase = ''
              runHook preBuild
              cargo build --target ${target} --release --locked --offline --bins -j "$NIX_BUILD_CORES"
              runHook postBuild
            '';
            installPhase = ''
              runHook preInstall
              mkdir -p "$out"
              for half in lily58-left lily58-right; do
                arm-none-eabi-objcopy -O ihex "target/${target}/release/$half" "$half.hex"
                cargo hex-to-uf2 --input-path "$half.hex" --output-path "$out/$half.uf2" --family nrf52840
              done
              runHook postInstall
            '';
          };

          # RMK's configuration macro reads Cargo.toml directly, so a CLI
          # feature flag alone cannot enable the host service.
          rynkFirmware = firmware.overrideAttrs {
            pname = "rmk-lily58-rynk";
            postPatch = ''
              patch -d "$cargoDepsCopy/rmk-0.9.0" -p1 < ${./nix/rynk-sleep.patch}
              cp ${./nix/link-diagnostics.rs} "$cargoDepsCopy/rmk-0.9.0/src/ble/diagnostics.rs"
              patch -d "$cargoDepsCopy/rmk-0.9.0" -p1 < ${./nix/link-diagnostics.patch}
              substituteInPlace Cargo.toml --replace-fail '"split", "storage"' '"rynk", "split", "storage"'
              substituteInPlace keyboard.toml --replace-fail 'vial_enabled = false' 'vial_enabled = false
              rynk_enabled = true'
            '';
            preBuild = ''
              # This feature adds edges to already vendored byteorder and cobs.
              cargo update --offline -p rmk
            '';
          };

          # Keep Rynk's storage and split timing. Request a host event at
          # least every 30 ms when idle at either negotiated interval.
          rynkLowLatency = rynkFirmware.overrideAttrs (old: {
            postPatch = old.postPatch + ''
              substituteInPlace "$cargoDepsCopy/rmk-0.9.0/src/ble/mod.rs" \
                --replace-fail '(Duration::from_millis(15), 30, Duration::from_secs(6))' '(Duration::from_millis(15), 1, Duration::from_secs(6))' \
                --replace-fail '(Duration::from_micros(7500), 60, Duration::from_secs(6))' '(Duration::from_micros(7500), 3, Duration::from_secs(6))'
            '';
          });

          rynkShortScan = rynkFirmware.overrideAttrs (old: {
            postPatch = old.postPatch + ''
              substituteInPlace "$cargoDepsCopy/rmk-0.9.0/src/ble/diagnostics.rs" \
                --replace-fail 'HOST_WINDOW_MS: u8 = 30' 'HOST_WINDOW_MS: u8 = 10'
            '';
          });

          firmwareCheck = image: pkgs.runCommand "lily58-uf2-check" {
            nativeBuildInputs = [ pkgs.python3 ];
          } ''
            python3 ${./nix/check-uf2.py} ${image} ${./keyboard.toml} ${image.pname}
            touch "$out"
          '';
        };
    in
    {
      devShells = forLinux (system: { default = (forHost system).shell; });
      packages = forLinux (system: {
        default = (forHost system).firmware;
        rynk = (forHost system).rynkFirmware;
        rynk-low-latency = (forHost system).rynkLowLatency;
        rynk-short-scan = (forHost system).rynkShortScan;
        rynk-client = (forHost system).rynkClient;
        editor = (forHost system).editor;
      });
      checks = forLinux (system: let host = forHost system; in {
        firmware = host.firmwareCheck host.firmware;
        rynk = host.firmwareCheck host.rynkFirmware;
        rynk-low-latency = host.firmwareCheck host.rynkLowLatency;
        rynk-short-scan = host.firmwareCheck host.rynkShortScan;
        editor = host.editor.tests;
      });
    };
}
