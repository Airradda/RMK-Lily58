use core::fmt::Write as _;

use embedded_graphics::{
    mono_font::{
        MonoFont, MonoTextStyle,
        ascii::{FONT_6X9, FONT_7X13_BOLD},
    },
    pixelcolor::BinaryColor::{self, Off, On},
    prelude::*,
    primitives::Rectangle,
    text::{Baseline, Text},
};
use rmk::{display::RenderContext, heapless::String, types::battery::BatteryStatus};

const SIZE: Size = Size::new(68, 160);

#[derive(Clone, Copy)]
pub struct Layout {
    pub central: bool,
    rotated: bool,
    inverted: bool,
    items: &'static [Element],
}

struct Element {
    x: i32,
    y: i32,
    scale: i32, // Half-pixel units. 3 is 1.5×.
    kind: Kind,
}

// The layout file decides which of these elements each firmware uses.
#[allow(dead_code)]
enum Kind {
    Layer(&'static MonoFont<'static>),
    WpmLabel(&'static MonoFont<'static>),
    Wpm(&'static MonoFont<'static>, bool),
    Connection(Link, Option<Bitmap>),
    Modifiers(usize),
    Locks(bool),
    Battery,
    LastAction(&'static MonoFont<'static>),
    Custom(&'static MonoFont<'static>, &'static str),
    CustomBitmap(Bitmap),
}

enum Link {
    Host,
    Split,
}

pub struct Connections {
    pub host: bool,
    pub split: bool,
}

struct Bitmap {
    width: i32,
    height: i32,
    bytes: &'static [u8],
}

include!(concat!(env!("OUT_DIR"), "/display_layout.rs"));

impl Layout {
    pub fn draw<D: DrawTarget<Color = BinaryColor>>(
        &self,
        target: &mut D,
        status: &RenderContext,
        connections: Connections,
        last_action: &str,
    ) {
        let _ = target.clear(if self.inverted { On } else { Off });
        if status.sleeping {
            return;
        }

        for item in self.items {
            let mut part = ElementTarget {
                target,
                origin: Point::new(item.x, item.y),
                scale: item.scale,
                rotated: self.rotated,
                inverted: self.inverted,
            };

            match &item.kind {
                Kind::Layer(font) => {
                    let layer = match status.layer {
                        0 => "BASE",
                        1 => "LOWER",
                        2 => "RAISE",
                        3 => "BT",
                        _ => "LAYER",
                    };
                    centered_text(&mut part, layer, font);
                }
                Kind::WpmLabel(font) => centered_text(&mut part, "WPM", font),
                Kind::Wpm(font, left_aligned) => {
                    let mut value = String::<5>::new();
                    let _ = write!(value, "{}", status.wpm);
                    if *left_aligned {
                        let scaled_width = |font: &MonoFont<'_>| {
                            scaled(
                                font.character_size.width as i32 * value.len() as i32,
                                item.scale,
                            )
                        };
                        let available = SIZE.width as i32 - item.x;
                        let font = if scaled_width(font) > available
                            && scaled_width(&FONT_7X13_BOLD) <= available
                        {
                            &FONT_7X13_BOLD
                        } else {
                            font
                        };
                        draw_text(&mut part, &value, font);
                    } else {
                        centered_text(&mut part, &value, font);
                    }
                }
                Kind::Connection(link, artwork) => {
                    let connected = match link {
                        Link::Host => connections.host,
                        Link::Split => connections.split,
                    };
                    if connected {
                        artwork.as_ref().unwrap_or(&BLUETOOTH).draw(&mut part);
                    }
                }
                Kind::Modifiers(columns) => modifiers(&mut part, status, *columns),
                Kind::Locks(show_num_lock) => {
                    for (active, y) in [
                        (status.caps_lock, 0),
                        (*show_num_lock && status.num_lock, 6),
                    ] {
                        if active {
                            rect(&mut part, 1, y, 2, 4, On);
                            rect(&mut part, 0, y + 1, 4, 2, On);
                        }
                    }
                }
                Kind::Battery => {
                    // The editor keeps the original battery anchor three pixels into its bounds.
                    part.origin.x -= scaled(3, part.scale);
                    battery(&mut part, status);
                }
                Kind::LastAction(font) => centered_text(&mut part, last_action, font),
                Kind::Custom(font, text) => centered_text(&mut part, text, font),
                Kind::CustomBitmap(bitmap) => bitmap.draw(&mut part),
            }
        }
    }
}

const BLUETOOTH: Bitmap = Bitmap {
    width: 9,
    height: 14,
    bytes: &[
        0x3e, 0, 0x67, 0, 0xe3, 0x80, 0xe9, 0x80, 0x8c, 0x80, 0xc9, 0x80, 0xe3, 0x80, 0xe3, 0x80,
        0xc9, 0x80, 0x8c, 0x80, 0xe9, 0x80, 0xe3, 0x80, 0x67, 0, 0x3e, 0,
    ],
};

impl Bitmap {
    fn draw<D: DrawTarget<Color = BinaryColor>>(&self, target: &mut D) {
        let stride = (self.width as usize).div_ceil(8);
        let _ = target.draw_iter((0..self.height).flat_map(|y| {
            (0..self.width).map(move |x| {
                let byte = self.bytes[y as usize * stride + x as usize / 8];
                let ink = byte & (0x80 >> (x % 8)) != 0;
                Pixel(Point::new(x, y), if ink { On } else { Off })
            })
        }));
    }
}

fn centered_text<D: DrawTarget<Color = BinaryColor>>(
    target: &mut ElementTarget<'_, D>,
    text: &str,
    font: &MonoFont<'_>,
) {
    let length = text.chars().count() as i32;
    target.origin.x -= scaled(font.character_size.width as i32 * length, target.scale) / 2;
    draw_text(target, text, font);
}

fn draw_text<D: DrawTarget<Color = BinaryColor>>(target: &mut D, text: &str, font: &MonoFont<'_>) {
    let _ = Text::with_baseline(
        text,
        Point::zero(),
        MonoTextStyle::new(font, On),
        Baseline::Top,
    )
    .draw(target);
}

fn rect<D: DrawTarget<Color = BinaryColor>>(
    target: &mut D,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    color: BinaryColor,
) {
    let _ = target.fill_solid(&Rectangle::new(Point::new(x, y), Size::new(w, h)), color);
}

fn modifiers<D: DrawTarget<Color = BinaryColor>>(
    target: &mut ElementTarget<'_, D>,
    status: &RenderContext,
    columns: usize,
) {
    let m = status.modifiers;
    // Glyph bitmaps from RMK's display renderer.
    let icons = [
        (
            [0x18, 0x3c, 0x7e, 0x18, 0x18, 0x18, 0x18, 0],
            m.left_shift() || m.right_shift(),
        ),
        (
            [0, 0x18, 0x3c, 0x66, 0xc3, 0, 0, 0],
            m.left_ctrl() || m.right_ctrl(),
        ),
        (
            [0x18, 0x24, 0x42, 0x7e, 0x42, 0x42, 0, 0],
            m.left_alt() || m.right_alt(),
        ),
        (
            [0, 0x6c, 0x6c, 0, 0x6c, 0x6c, 0, 0],
            m.left_gui() || m.right_gui(),
        ),
    ];
    for (index, (rows, active)) in icons.into_iter().enumerate() {
        let x = (index % columns * 11) as i32;
        let y = (index / columns * 20) as i32;
        let _ = target.draw_iter(rows.into_iter().enumerate().flat_map(|(dy, row)| {
            (0..8)
                .filter(move |dx| row & (0x80 >> dx) != 0)
                .map(move |dx| Pixel(Point::new(x + dx, y + dy as i32), On))
        }));
        if active {
            let scale = target.scale;
            let left = scaled(x, scale);
            let right = scaled(x + 8, scale);
            let top = scaled(y + 9, scale);
            // End the underline 1.5 design pixels below its top.
            let bottom = ((2 * (y + 9) + 3) * scale + 2) / 4;
            let mut panel = ElementTarget {
                target: &mut *target.target,
                scale: 2,
                ..*target
            };
            rect(
                &mut panel,
                left,
                top,
                (right - left) as u32,
                (bottom - top) as u32,
                On,
            );
        }
    }
}

fn battery<D: DrawTarget<Color = BinaryColor>>(target: &mut D, status: &RenderContext) {
    let mut label = String::<4>::new();
    let bars = match status.battery.0 {
        BatteryStatus::Available {
            level: Some(level),
            charge_state,
        } => {
            let level = level.min(100);
            let charging = matches!(charge_state, rmk::types::battery::ChargeState::Charging);
            let _ = write!(
                label,
                "{level}%{}",
                if charging && level < 100 { "+" } else { "" }
            );
            (level as u32 * 6).div_ceil(100)
        }
        BatteryStatus::Available {
            level: None,
            charge_state,
        } => {
            let label_text = if matches!(charge_state, rmk::types::battery::ChargeState::Charging) {
                "CHG"
            } else {
                "FULL"
            };
            let _ = label.push_str(label_text);
            6
        }
        BatteryStatus::Unavailable => {
            let _ = label.push_str("N/A");
            0
        }
    };
    let style = MonoTextStyle::new(&FONT_6X9, On);
    let origin = Point::new(24 - label.len() as i32 * 6, 1);
    let (text, origin) = if label.starts_with("10") {
        // The narrow 1 leaves too much space before a 0 in this font.
        let _ =
            Text::with_baseline("1", origin + Point::new(2, 0), style, Baseline::Top).draw(target);
        (&label[1..], origin + Point::new(6, 0))
    } else {
        (label.as_str(), origin)
    };
    let _ = Text::with_baseline(text, origin, style, Baseline::Top).draw(target);
    rect(target, 28, 0, 3, 1, On);
    rect(target, 27, 1, 5, 8, On);
    rect(target, 28, 2, 3, 6 - bars, Off);
}

fn scaled(value: i32, scale: i32) -> i32 {
    (value * scale + 1) / 2
}

struct ElementTarget<'a, D> {
    target: &'a mut D,
    origin: Point,
    scale: i32,
    rotated: bool,
    inverted: bool,
}

impl<D: DrawTarget<Color = BinaryColor>> Dimensions for ElementTarget<'_, D> {
    fn bounding_box(&self) -> Rectangle {
        Rectangle::new(Point::zero(), SIZE)
    }
}

impl<D: DrawTarget<Color = BinaryColor>> DrawTarget for ElementTarget<'_, D> {
    type Color = BinaryColor;
    type Error = D::Error;

    fn draw_iter<I: IntoIterator<Item = Pixel<BinaryColor>>>(
        &mut self,
        pixels: I,
    ) -> Result<(), D::Error> {
        self.target
            .draw_iter(pixels.into_iter().flat_map(|Pixel(p, color)| {
                let color = if (color == On) ^ self.inverted {
                    On
                } else {
                    Off
                };
                let origin = self.origin;
                let rotated = self.rotated;
                let scale = self.scale;
                (scaled(p.y, scale)..scaled(p.y + 1, scale)).flat_map(move |y| {
                    (scaled(p.x, scale)..scaled(p.x + 1, scale)).map(move |x| {
                        let point = origin + Point::new(x, y);
                        let point = if rotated {
                            Point::new(67 - point.x, 159 - point.y)
                        } else {
                            point
                        };
                        Pixel(point, color)
                    })
                })
            }))
    }
}
