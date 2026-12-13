#![no_main]
#![no_std]

use core::sync::atomic::{AtomicU16, Ordering};

use rmk::{
    event::ActionEvent,
    macros::{processor, rmk_central},
    types::{action::Action, keycode::HidKeyCode},
};

#[path = "../nice_view.rs"]
mod nice_view;

static LAST_ACTION: AtomicU16 = AtomicU16::new(0);

// Consume action events independently so a slow display transfer can't delay typing.
#[processor(subscribe = [ActionEvent])]
struct DisplayActions;

impl DisplayActions {
    async fn on_action_event(&mut self, event: ActionEvent) {
        let pressed = event.keyboard_event.pressed;
        let code = match event.action {
            Action::TriggerMacro(id) if pressed => u16::from(id) + 1,
            Action::KeyWithModifier(HidKeyCode::Space, mods)
                if pressed && mods.left_ctrl() && mods.left_gui() =>
            {
                nice_view::ACTION_PICKER
            }
            Action::User(id @ 0..=4) if !pressed => nice_view::ACTION_BT_PROFILE + u16::from(id),
            Action::User(7) if !pressed => nice_view::ACTION_BT_CLEAR,
            _ => return,
        };
        LAST_ACTION.store(code, Ordering::Relaxed);
    }
}

#[rmk_central]
mod keyboard_central {
    #[register_processor(poll)]
    async fn display() -> impl rmk::processor::PollingProcessor {
        crate::nice_view::NiceView::new(
            p.TWISPI0,
            p.P0_20,
            p.P0_17,
            p.P0_06,
            p.P0_13,
            crate::nice_view::display_layout::LEFT,
            Some(&crate::LAST_ACTION),
        )
        .await
    }

    #[register_processor(event)]
    fn display_actions() -> impl rmk::processor::Processor {
        crate::DisplayActions
    }
}
