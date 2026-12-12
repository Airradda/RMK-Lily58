use embassy_nrf::{
    Peri, bind_interrupts,
    gpio::{Level, Output, OutputDrive},
    peripherals::{P0_13, P0_17, P0_20, TWISPI0},
    twim::{self, Twim},
};
use embassy_time::{Duration, Timer};
use embedded_hal_async::i2c::{ErrorType, I2c, Operation};
use rmk::{
    core_traits::Runnable,
    display::{
        DisplayProcessor, OledRenderer,
        ssd1306::{
            I2CDisplayInterface, Ssd1306Async,
            prelude::{DisplayRotation, DisplaySize128x32},
        },
    },
    event::EventSubscriber,
    processor::Processor,
};
use static_cell::StaticCell;

bind_interrupts!(struct OledIrqs {
    TWISPI0 => twim::InterruptHandler<TWISPI0>;
});

pub fn new(
    twim: Peri<'static, TWISPI0>,
    sda: Peri<'static, P0_17>,
    scl: Peri<'static, P0_20>,
    vcc_enable: Peri<'static, P0_13>,
) -> impl Processor {
    static BUFFER: StaticCell<[u8; 256]> = StaticCell::new();
    let power = Output::new(vcc_enable, Level::Low, OutputDrive::Standard);
    let mut config = twim::Config::default();
    config.sda_pullup = true;
    config.scl_pullup = true;
    let bus = Twim::new(twim, OledIrqs, sda, scl, config, BUFFER.init([0; 256]));
    let interface = I2CDisplayInterface::new_custom_address(DisplayBus(Some(bus)), 0x3c);
    let display = Ssd1306Async::new(interface, DisplaySize128x32, DisplayRotation::Rotate0)
        .into_buffered_graphics_mode();
    DisplayTask {
        display: DisplayProcessor::with_renderer(display, OledRenderer::default()),
        _power: power,
    }
}

struct DisplayBus(Option<Twim<'static>>);

impl ErrorType for DisplayBus {
    type Error = twim::Error;
}

impl I2c for DisplayBus {
    async fn transaction(&mut self, address: u8, operations: &mut [Operation<'_>]) -> Result<(), Self::Error> {
        let bus = self.0.as_mut().ok_or(twim::Error::Timeout)?;
        // A stalled display must not hold up RMK's shared keyboard event queue.
        let result = bus.blocking_transaction_timeout(address, operations, Duration::from_millis(60));
        if let Err(error) = result {
            defmt::warn!("OLED disabled after I2C failure: {:?}", error);
            self.0 = None;
        }
        Timer::after_ticks(1).await;
        result
    }
}

struct DisplayTask<P> {
    display: P,
    _power: Output<'static>,
}

impl<P: Processor> Runnable for DisplayTask<P> {
    async fn run(&mut self) -> ! {
        Timer::after_millis(50).await;
        self.display.run().await
    }
}

impl<P: Processor> Processor for DisplayTask<P> {
    type Event = P::Event;

    fn subscriber() -> impl EventSubscriber<Event = Self::Event> {
        P::subscriber()
    }

    async fn process(&mut self, event: Self::Event) {
        self.display.process(event).await;
    }

    async fn process_loop(&mut self) -> ! {
        self.run().await
    }
}
