{ pkgs, rynkClient }:
let
  config = pkgs.lib.importTOML ../keyboard.toml;
  layout = pkgs.writeText "layout.json" (builtins.toJSON {
    inherit (config) layout keymap aliases;
  });
  # Keep the editor offline, including the variable fonts and their OFL notices.
  font = name: hash:
    let
      archive = pkgs.fetchurl {
        url = "https://registry.npmjs.org/@fontsource-variable/${name}/-/${name}-5.3.1.tgz";
        inherit hash;
      };
    in ''
      tar -xOzf ${archive} package/files/${name}-latin-wght-normal.woff2 > "$out/${name}.woff2"
      tar -xOzf ${archive} package/LICENSE > "$out/${name}-LICENSE.txt"
    '';
  site = pkgs.runCommand "lily58-editor" { } ''
    mkdir -p "$out/pkg"
    cp -r ${../tools/rynk}/* "$out/"
    cp ${layout} "$out/layout.json"
    cp ${rynkClient}/rynk_wasm{.js,_bg.wasm} "$out/pkg/"
    ${font "schibsted-grotesk" "sha512-DGwLap+tg8ssTRMU7ih/qbg9HKKWTe9AXGTbrJS9ikk/6YWUpSSiWPhTK0DpaQoTAuMlPoJEmn9RKP7fioBgSQ=="}
    ${font "jetbrains-mono" "sha512-vMT6GZLekHGSS+WxmiIcIiA7rStudDPKVMNezDVonS/8cVB12vyF0bhGAHWWBJuTq4c8VYf36/N+eMLhlPsQBg=="}
  '';
in
pkgs.writeShellApplication {
  name = "lily58-editor";
  text = ''
    exec ${pkgs.python3}/bin/python3 ${./serve-editor.py} ${site} "$@"
  '';
  passthru.tests = pkgs.runCommand "lily58-editor-tests" {
    nativeBuildInputs = [ pkgs.nodejs ];
  } ''
    cp -r ${site}/. .
    cp ${../tests/rynk.test.mjs} rynk.test.mjs
    node rynk.test.mjs
    touch "$out"
  '';
}
