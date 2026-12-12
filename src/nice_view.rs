use core::{convert::Infallible, fmt::Write as _};

use embassy_nrf::{
    Peri, bind_interrupts,
    gpio::{Level, Output, OutputDrive},
    peripherals::{P0_06, P0_13, P0_17, P0_20, TWISPI0},
    spim::{self, Spim},
};
use embassy_time::Timer;
use embedded_graphics::{
    mono_font::{
        MonoTextStyle,
        ascii::{FONT_7X13_BOLD, FONT_9X18_BOLD, FONT_10X20},
    },
    pixelcolor::BinaryColor,
    prelude::*,
    primitives::Rectangle,
    text::{Alignment, Baseline, Text, TextStyleBuilder},
};
use rmk::{
    display::{DisplayRenderer, OledRenderer, RenderContext},
    event::{
        BatteryStatusEvent, CentralConnectedEvent, ConnectionStatusChangeEvent, LayerChangeEvent,
        LedIndicatorEvent, ModifierEvent, PeripheralBatteryEvent, PeripheralConnectedEvent,
        SleepStateEvent, WpmUpdateEvent,
    },
    heapless::String,
    macros::processor,
};

const PANEL_WIDTH: usize = 160;
const PANEL_HEIGHT: usize = 68;
const PIXEL_BYTES: usize = PANEL_WIDTH / 8;
const LINE_BYTES: usize = PIXEL_BYTES + 2;
const FRAME_BYTES: usize = 1 + PANEL_HEIGHT * LINE_BYTES + 1;
const WRITE: u8 = 0x01;
const VCOM: u8 = 0x02;

bind_interrupts!(struct DisplayIrqs {
    TWISPI0 => spim::InterruptHandler<TWISPI0>;
});

#[processor(
    subscribe = [LayerChangeEvent, WpmUpdateEvent, LedIndicatorEvent, ModifierEvent,
                 BatteryStatusEvent, PeripheralBatteryEvent, SleepStateEvent,
                 ConnectionStatusChangeEvent, PeripheralConnectedEvent, CentralConnectedEvent],
    poll_interval = 33
)]
pub struct NiceView {
    spi: Spim<'static>,
    cs: Output<'static>,
    _power: Output<'static>,
    frame: Frame,
    renderer: OledRenderer,
    context: RenderContext,
    dirty: bool,
    vcom: u8,
}

impl NiceView {
    pub async fn new(
        spi: Peri<'static, TWISPI0>,
        sck: Peri<'static, P0_20>,
        mosi: Peri<'static, P0_17>,
        cs: Peri<'static, P0_06>,
        power: Peri<'static, P0_13>,
    ) -> Self {
        let cs = Output::new(cs, Level::Low, OutputDrive::Standard);
        // The nice!nano v2 enables the external VCC rail when P0.13 is high.
        let power = Output::new(power, Level::High, OutputDrive::Standard);
        Timer::after_millis(50).await;

        let mut config = spim::Config::default();
        config.frequency = spim::Frequency::M1;
        config.bit_order = spim::BitOrder::LsbFirst;
        Self {
            cs,
            _power: power,
            spi: Spim::new_txonly(spi, DisplayIrqs, sck, mosi, config),
            frame: Frame::new(),
            renderer: OledRenderer::default(),
            context: RenderContext::default(),
            dirty: true,
            vcom: 0,
        }
    }

    async fn poll(&mut self) {
        // Invert the panel drive even while the keyboard is idle or asleep.
        self.vcom ^= VCOM;
        let vcom_command = [self.vcom, 0];
        let bytes = if self.dirty {
            self.render_status();
            self.frame.0[0] = WRITE | self.vcom;
            &self.frame.0[..]
        } else {
            &vcom_command[..]
        };

        self.cs.set_high();
        Timer::after_ticks(1).await;
        let result = self.spi.write_from_ram(bytes).await;
        Timer::after_ticks(1).await;
        self.cs.set_low();

        if let Err(error) = result {
            defmt::warn!("nice!view SPI write failed: {:?}", error);
        } else {
            self.dirty = false;
        }
    }

    fn render_status(&mut self) {
        self.renderer.render(&self.context, &mut self.frame);
        if self.context.sleeping {
            return;
        }

        // Replace RMK's two small readouts, keeping the connection icon and lower status area.
        let _ = self.frame.fill_solid(
            &Rectangle::new(Point::zero(), Size::new(56, 24)),
            BinaryColor::Off,
        );
        let _ = self.frame.fill_solid(
            &Rectangle::new(Point::new(0, 24), Size::new(PANEL_HEIGHT as u32, 56)),
            BinaryColor::Off,
        );

        let layer = match self.context.layer {
            0 => "BASE",
            1 => "LOWER",
            2 => "RAISE",
            3 => "BT",
            _ => "LAYER",
        };
        let mut wpm = String::<5>::new();
        let _ = write!(wpm, "{}", self.context.wpm);
        let centered = TextStyleBuilder::new()
            .alignment(Alignment::Center)
            .baseline(Baseline::Top)
            .build();
        let _ = Text::with_text_style(
            layer,
            Point::new(28, 3),
            MonoTextStyle::new(&FONT_9X18_BOLD, BinaryColor::On),
            centered,
        )
        .draw(&mut self.frame);
        let _ = Text::with_text_style(
            "WPM",
            Point::new(34, 35),
            MonoTextStyle::new(&FONT_7X13_BOLD, BinaryColor::On),
            centered,
        )
        .draw(&mut self.frame);
        let _ = Text::with_text_style(
            &wpm,
            Point::new(34, 49),
            MonoTextStyle::new(&FONT_10X20, BinaryColor::On),
            centered,
        )
        .draw(&mut self.frame);
    }

    async fn on_layer_change_event(&mut self, event: LayerChangeEvent) {
        if self.context.layer != event.0 {
            self.context.layer = event.0;
            self.dirty = true;
        }
    }

    async fn on_wpm_update_event(&mut self, event: WpmUpdateEvent) {
        self.context.wpm = event.0;
        self.dirty = true;
    }

    async fn on_led_indicator_event(&mut self, event: LedIndicatorEvent) {
        self.context.caps_lock = event.0.caps_lock();
        self.context.num_lock = event.0.num_lock();
        self.dirty = true;
    }

    async fn on_modifier_event(&mut self, event: ModifierEvent) {
        self.context.modifiers = event.modifier;
        self.dirty = true;
    }

    async fn on_battery_status_event(&mut self, event: BatteryStatusEvent) {
        self.context.battery = event;
        self.dirty = true;
    }

    async fn on_peripheral_battery_event(&mut self, event: PeripheralBatteryEvent) {
        if let Some(battery) = self.context.peripheral_batteries.get_mut(event.id) {
            *battery = event.state;
            self.dirty = true;
        }
    }

    async fn on_sleep_state_event(&mut self, event: SleepStateEvent) {
        self.context.sleeping = event.0;
        self.dirty = true;
    }

    async fn on_connection_status_change_event(&mut self, event: ConnectionStatusChangeEvent) {
        self.context.ble_status = event.0.ble;
        self.dirty = true;
    }

    async fn on_peripheral_connected_event(&mut self, event: PeripheralConnectedEvent) {
        if let Some(connected) = self.context.peripherals_connected.get_mut(event.id) {
            *connected = event.connected;
            self.dirty = true;
        }
    }

    async fn on_central_connected_event(&mut self, event: CentralConnectedEvent) {
        self.context.central_connected = event.connected;
        self.dirty = true;
    }
}

// The wire buffer contains the command, each addressed scanline, and a final dummy byte.
struct Frame([u8; FRAME_BYTES]);

impl Frame {
    fn new() -> Self {
        let mut frame = Self([0; FRAME_BYTES]);
        for row in 0..PANEL_HEIGHT {
            let line = 1 + row * LINE_BYTES;
            frame.0[line] = (row + 1) as u8;
        }
        frame
    }
}

impl OriginDimensions for Frame {
    fn size(&self) -> Size {
        Size::new(PANEL_HEIGHT as u32, PANEL_WIDTH as u32)
    }
}

impl DrawTarget for Frame {
    type Color = BinaryColor;
    type Error = Infallible;

    fn draw_iter<I: IntoIterator<Item = Pixel<Self::Color>>>(
        &mut self,
        pixels: I,
    ) -> Result<(), Self::Error> {
        for Pixel(point, color) in pixels {
            if !(0..PANEL_HEIGHT as i32).contains(&point.x)
                || !(0..PANEL_WIDTH as i32).contains(&point.y)
            {
                continue;
            }
            // Convert portrait coordinates to the panel's native landscape scan order.
            let row = point.x as usize;
            let column = PANEL_WIDTH - 1 - point.y as usize;
            let offset = 2 + row * LINE_BYTES + column / 8;
            let bit = 1 << (column % 8);
            match color {
                BinaryColor::On => self.0[offset] &= !bit,
                BinaryColor::Off => self.0[offset] |= bit,
            }
        }
        Ok(())
    }

    fn clear(&mut self, color: Self::Color) -> Result<(), Self::Error> {
        let byte = if color == BinaryColor::Off { 0xff } else { 0 };
        for row in 0..PANEL_HEIGHT {
            let start = 2 + row * LINE_BYTES;
            self.0[start..start + PIXEL_BYTES].fill(byte);
        }
        Ok(())
    }
}
