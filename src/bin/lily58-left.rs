#![no_main]
#![no_std]

use rmk::macros::rmk_central;

#[path = "../nice_view.rs"]
mod nice_view;

#[rmk_central]
mod keyboard_central {
    #[register_processor(poll)]
    async fn display() -> impl rmk::processor::PollingProcessor {
        crate::nice_view::NiceView::new(p.TWISPI0, p.P0_20, p.P0_17, p.P0_06, p.P0_13).await
    }
}
