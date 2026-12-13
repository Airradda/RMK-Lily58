#![no_main]
#![no_std]

use rmk::macros::rmk_peripheral;

#[path = "../nice_view.rs"]
mod nice_view;

#[rmk_peripheral(id = 0)]
mod keyboard_peripheral {
    #[register_processor(poll)]
    async fn display() -> impl rmk::processor::PollingProcessor {
        crate::nice_view::NiceView::new(
            p.TWISPI0,
            p.P0_20,
            p.P0_17,
            p.P0_06,
            p.P0_13,
            crate::nice_view::display_layout::RIGHT,
            None,
        )
        .await
    }
}
