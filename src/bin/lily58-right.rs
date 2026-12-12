#![no_main]
#![no_std]

use rmk::macros::rmk_peripheral;

#[path = "../oled.rs"]
mod oled;

#[rmk_peripheral(id = 0)]
mod keyboard_peripheral {
    #[register_processor(event)]
    fn display() -> impl rmk::processor::Processor {
        crate::oled::new(p.TWISPI0, p.P0_17, p.P0_20, p.P0_13)
    }
}
