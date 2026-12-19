// Lily58 Rynk extension. Read live and last-drop snapshots at 0xffff and
// 0xfffe. No flash writes and no per-key work. See tools/rynk/diagnostics.mjs.
use core::cell::RefCell;
use embassy_sync::blocking_mutex::Mutex;
use embassy_time::{Duration, Instant};

pub(crate) const HOST_WINDOW_MS: u8 = 30;

pub(crate) fn scan_window() -> Duration {
    if crate::state::current_ble_status().state == rmk_types::ble::BleState::Connected {
        Duration::from_millis(HOST_WINDOW_MS.into())
    } else {
        super::scan::SPLIT_CENTRAL_SCAN_WINDOW
    }
}

#[repr(u8)]
pub(crate) enum Event {
    HostDown = 1,
    SplitEnd,
    Connect,
    Scan,
    Timeout,
    Sleep,
    Wake,
    HostUp,
    SplitUp,
    ScanStop,
    ConnectError,
}

// Bytes 0..8 are the header, then seven u16 counters and seven ordered
// records (u32 uptime in ms, event ID, detail). Timestamps wrap at 2^32 ms.
struct Log {
    live: [u8; 64],
    last_drop: [u8; 64],
}
static LOG: Mutex<crate::RawMutex, RefCell<Log>> = Mutex::new(RefCell::new(Log {
    live: [0; 64],
    last_drop: [0; 64],
}));

fn now() -> [u8; 4] {
    (Instant::now().as_millis() as u32).to_le_bytes()
}

pub(crate) fn record(event: Event, detail: u8) {
    LOG.lock(|cell| {
        let mut state = cell.borrow_mut();
        let log = &mut state.live;
        let id = event as u8;
        if id <= 7 {
            let i = 8 + 2 * (id as usize - 1);
            let n = u16::from_le_bytes([log[i], log[i + 1]]);
            log[i..i + 2].copy_from_slice(&n.saturating_add(1).to_le_bytes());
        }
        log.copy_within(28..64, 22);
        log[58..62].copy_from_slice(&now());
        log[62] = id;
        log[63] = detail;
        if id == Event::HostDown as u8 {
            // Keep the preceding events even if reconnect attempts fill the live log.
            state.last_drop = state.live;
        }
    });
}

pub(crate) fn snapshot(last_drop: bool) -> [u8; 64] {
    LOG.lock(|cell| {
        let state = cell.borrow();
        let mut data = if last_drop { state.last_drop } else { state.live };
        data[..4].copy_from_slice(&[b'L', b'D', 1, HOST_WINDOW_MS]);
        data[4..8].copy_from_slice(&now());
        data
    })
}
