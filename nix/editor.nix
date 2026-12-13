{ pkgs, rynkClient }:
let
  config = pkgs.lib.importTOML ../keyboard.toml;
  layout = pkgs.writeText "layout.json" (builtins.toJSON {
    inherit (config) layout keymap aliases;
  });
  site = pkgs.runCommand "lily58-editor" { } ''
    mkdir -p "$out/pkg"
    cp ${../tools/rynk}/* "$out/"
    cp ${layout} "$out/layout.json"
    cp ${rynkClient}/rynk_wasm{.js,_bg.wasm} "$out/pkg/"
  '';
in
pkgs.writeShellApplication {
  name = "lily58-editor";
  text = ''
    echo 'Open http://127.0.0.1:8058 in Chromium'
    exec ${pkgs.python3}/bin/python3 -m http.server 8058 --bind 127.0.0.1 --directory ${site}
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
