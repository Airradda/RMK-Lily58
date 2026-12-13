use std::{env, fmt::Write as _, fs, path::Path};

use serde_json::Value;

fn main() {
    println!("cargo:rerun-if-changed=keyboard.toml");
    println!("cargo:rerun-if-changed=memory.x");
    println!("cargo:rustc-link-search={}", env!("CARGO_MANIFEST_DIR"));
    println!("cargo:rustc-link-arg=--nmagic");
    println!("cargo:rustc-link-arg=-Tlink.x");
    println!("cargo:rustc-link-arg=-Tdefmt.x");
    let layout = "src/display-layout.json";
    println!("cargo:rerun-if-changed={layout}");
    let input: Value = serde_json::from_slice(&fs::read(layout).expect("read display layout"))
        .expect("parse display layout JSON");
    assert_eq!(input["version"].as_u64(), Some(1), "display layout version");
    let mut output = String::new();
    for (side, name) in [("left", "LEFT"), ("right", "RIGHT")] {
        append_layout(&mut output, &input[side], name);
    }
    let out_dir = env::var("OUT_DIR").expect("Cargo output directory");
    fs::write(Path::new(&out_dir).join("display_layout.rs"), output)
        .expect("write display layouts");
}

fn append_layout(output: &mut String, panel: &Value, name: &str) {
    let rotated = panel["rotated"].as_bool().expect("panel rotation");
    let inverted = panel["inverted"].as_bool().expect("panel inversion");
    let central = name == "LEFT";
    writeln!(output, "#[allow(dead_code)] pub const {name}: Layout = Layout {{ central: {central}, rotated: {rotated}, inverted: {inverted}, items: &[").unwrap();
    for (id, variant) in [
        ("layer", "Layer"),
        ("wpmLabel", "WpmLabel"),
        ("wpm", "Wpm"),
        ("connection", "Connection"),
        ("splitConnection", "Connection"),
        ("modifiers", "Modifiers"),
        ("locks", "Locks"),
        ("battery", "Battery"),
        ("lastAction", "LastAction"),
        ("custom", "Custom"),
        ("bitmap", "CustomBitmap"),
    ] {
        let item = &panel["items"][id];
        if item["visible"].as_bool() != Some(true) {
            continue;
        }
        let x = item["x"].as_i64().expect("element x coordinate");
        let y = item["y"].as_i64().expect("element y coordinate");
        assert!(
            (0..68).contains(&x) && (0..160).contains(&y),
            "{name} {id} position"
        );
        let scale = match item["scale"].as_f64().unwrap_or(1.0) {
            1.0 => 2,
            1.5 => 3,
            2.0 => 4,
            3.0 => 6,
            4.0 => 8,
            _ => panic!("{name} {id} scale"),
        };
        let args = match id {
            "layer" | "wpmLabel" | "lastAction" => format!("(&{})", font(item)),
            "wpm" => {
                let left_aligned = match item["align"].as_str().unwrap_or("center") {
                    "left" => true,
                    "center" => false,
                    other => panic!("{name} WPM alignment {other}"),
                };
                format!("(&{}, {left_aligned})", font(item))
            }
            "custom" => format!(
                "(&{}, {:?})",
                font(item),
                item["text"].as_str().expect("custom text")
            ),
            "bitmap" => format!("({})", bitmap(&item["bitmap"])),
            "connection" | "splitConnection" => {
                let link = match id {
                    "splitConnection" => "Split",
                    _ => match item["link"].as_str() {
                        Some("host") => "Host",
                        Some("split") => "Split",
                        None if central => "Host",
                        None => "Split",
                        Some(other) => panic!("{name} connection link {other}"),
                    },
                };
                let artwork = if item["artwork"].is_null() {
                    "None".to_owned()
                } else {
                    format!("Some({})", bitmap(&item["artwork"]))
                };
                format!("(Link::{link}, {artwork})")
            }
            "modifiers" => match item["modifierLayout"].as_str().unwrap_or("grid") {
                "grid" => "(2)".to_owned(),
                "row" => "(4)".to_owned(),
                _ => panic!("{name} modifier layout"),
            },
            "locks" => format!("({})", item["showNumLock"].as_bool().unwrap_or(true)),
            _ => String::new(),
        };
        writeln!(
            output,
            "Element {{ x: {x}, y: {y}, scale: {scale}, kind: Kind::{variant}{args} }},"
        )
        .unwrap();
    }
    writeln!(output, "] }};").unwrap();
}

fn font(item: &Value) -> String {
    let font = match item["font"].as_str().expect("element font") {
        "5x8" => "FONT_5X8",
        "6x9" => "FONT_6X9",
        "7x13" => "FONT_7X13_BOLD",
        "9x18" => "FONT_9X18_BOLD",
        "10x20" => "FONT_10X20",
        other => panic!("Unsupported display font {other}"),
    };
    format!("embedded_graphics::mono_font::ascii::{font}")
}

fn bitmap(input: &Value) -> String {
    let width = input["width"].as_u64().expect("bitmap width");
    let height = input["height"].as_u64().expect("bitmap height");
    assert!(
        (1..=68).contains(&width) && (1..=160).contains(&height),
        "bitmap size"
    );
    let bytes: Vec<u8> = serde_json::from_value(input["bytes"].clone()).expect("bitmap bytes");
    assert_eq!(
        bytes.len() as u64,
        width.div_ceil(8) * height,
        "bitmap byte count"
    );
    format!("Bitmap {{ width: {width}, height: {height}, bytes: &{bytes:?} }}")
}
