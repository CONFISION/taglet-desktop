use std::collections::HashMap;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::state::{
    get_cached_ui_state, list_and_read_workspace_files_inner, schedule_note_geometry_save,
    PeekState, UiState, WorkspaceSnapshot,
};

fn encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

pub fn note_label_for_file(rel_path: &str) -> String {
    if rel_path == "INBOX.md" {
        return "note-inbox".to_string();
    }
    let slug: String = rel_path
        .split('/')
        .next()
        .unwrap_or("ws")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!("note-{}", slug.to_lowercase())
}

pub fn primary_logical_bounds(app: &AppHandle) -> (f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor();
        let w = (mon.size().width as f64) / scale;
        let h = (mon.size().height as f64) / scale;
        if w > 300.0 && h > 300.0 {
            return (w, h);
        }
    }
    (1440.0, 900.0)
}

pub fn create_note_window(
    app: &AppHandle,
    rel_path: &str,
    idx: usize,
    ui: &UiState,
) -> Result<(), String> {
    let label = note_label_for_file(rel_path);
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }

    let (screen_w, screen_h) = primary_logical_bounds(app);
    let pref = ui.notes.get(rel_path);
    let default_x = (64.0 + ((idx % 3) as f64) * 340.0).clamp(20.0, (screen_w - 200.0).max(20.0));
    let default_y = (148.0 + ((idx / 3) as f64) * 290.0).clamp(20.0, (screen_h - 180.0).max(20.0));

    let w = pref.and_then(|p| p.w).unwrap_or(310.0).clamp(220.0, 1400.0);
    let h = pref.and_then(|p| p.h).unwrap_or(270.0).clamp(180.0, 1200.0);
    let x = pref
        .and_then(|p| p.x)
        .filter(|v| *v > -8000.0 && *v < 8000.0)
        .unwrap_or(default_x);
    let y = pref
        .and_then(|p| p.y)
        .filter(|v| *v > -8000.0 && *v < 8000.0)
        .unwrap_or(default_y);

    let url = format!("index.html?view=note&file={}", encode_query_component(rel_path));
    let visible = app
        .try_state::<PeekState>()
        .map(|s| s.0.load(Ordering::SeqCst))
        .unwrap_or(false);

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(rel_path)
        .inner_size(w, h)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .visible(visible)
        .build()
        .map_err(|e| e.to_string())?;

    // Native Rust-side geometry persistence: reliably captures OS drag & resize (even when DOM pointerup doesn't fire!)
    let app_ev = app.clone();
    let rel_ev = rel_path.to_string();
    let win_ev = win.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => {
            let scale = win_ev.scale_factor().unwrap_or(1.0).max(0.5);
            let lx = ((pos.x as f64) / scale).round();
            let ly = ((pos.y as f64) / scale).round();
            if lx > -8000.0 && ly > -8000.0 && lx < 8000.0 && ly < 8000.0 {
                schedule_note_geometry_save(&app_ev, &rel_ev, Some(lx), Some(ly), None, None);
            }
        }
        WindowEvent::Resized(size) => {
            let scale = win_ev.scale_factor().unwrap_or(1.0).max(0.5);
            let lw = ((size.width as f64) / scale).round();
            let lh = ((size.height as f64) / scale).round();
            if lw >= 180.0 && lh >= 140.0 {
                schedule_note_geometry_save(&app_ev, &rel_ev, None, None, Some(lw), Some(lh));
            }
        }
        _ => {}
    });

    apply_mode_to_note_window(&win, &ui.display_mode);
    Ok(())
}

pub fn ensure_all_note_windows(app: &AppHandle) {
    let ui = get_cached_ui_state(app);
    let snap = list_and_read_workspace_files_inner(&ui).unwrap_or(WorkspaceSnapshot {
        workspaces: vec![],
        files: HashMap::new(),
        workspace_paths: HashMap::new(),
    });
    let mut note_files = vec!["INBOX.md".to_string()];
    for ws in snap.workspaces {
        note_files.push(format!("{}/TODO.md", ws));
    }
    for (idx, rel_path) in note_files.iter().enumerate() {
        if let Err(e) = create_note_window(app, rel_path, idx, &ui) {
            eprintln!("[sigil] failed to create note window {}: {}", rel_path, e);
        }
    }
}

pub fn apply_mode_to_note_window(win: &tauri::WebviewWindow, mode: &str) {
    match mode {
        "desktop" => {
            let _ = win.set_always_on_top(false);
            let _ = win.set_always_on_bottom(true);
            let _ = win.unminimize();
            let _ = win.show();
        }
        "top" => {
            let _ = win.set_always_on_bottom(false);
            let _ = win.set_always_on_top(true);
            let _ = win.unminimize();
            let _ = win.show();
        }
        "peek" => {
            let _ = win.set_always_on_bottom(false);
            let _ = win.set_always_on_top(true);
            let _ = win.hide();
        }
        _ => {
            let _ = win.set_always_on_bottom(false);
            let _ = win.set_always_on_top(true);
            let _ = win.unminimize();
            let _ = win.show();
        }
    }
}

pub fn bring_stickies_to_front(app: &AppHandle, focus_first: bool) {
    let mut focused = false;
    for (label, w) in app.webview_windows() {
        if label.starts_with("note-") {
            let _ = w.set_always_on_bottom(false);
            let _ = w.unminimize();
            let _ = w.set_always_on_top(true);
            let _ = w.show();
            if focus_first && !focused {
                let _ = w.set_focus();
                focused = true;
            }
        }
    }
    if let Some(state) = app.try_state::<PeekState>() {
        state.0.store(true, Ordering::SeqCst);
    }
}

pub fn dismiss_stickies_from_peek(app: &AppHandle) {
    let ui = get_cached_ui_state(app);
    for (label, w) in app.webview_windows() {
        if label.starts_with("note-") {
            if ui.display_mode == "desktop" {
                let _ = w.set_always_on_top(false);
                let _ = w.set_always_on_bottom(true);
                let _ = w.show();
            } else {
                let _ = w.hide();
            }
        }
    }
    if let Some(state) = app.try_state::<PeekState>() {
        state.0.store(false, Ordering::SeqCst);
    }
}

pub fn toggle_capture_only(app: &AppHandle, prefix: &str) {
    if let Some(win) = app.get_webview_window("capture") {
        let is_vis = win.is_visible().unwrap_or(false);
        if is_vis && prefix.is_empty() {
            let _ = win.hide();
        } else {
            let _ = win.unminimize();
            let _ = win.set_always_on_top(true);
            let _ = win.show();
            let _ = win.set_focus();
            let _ = win.emit("sigil://capture-focus", prefix);
        }
    }
}

pub fn toggle_stickies_only(app: &AppHandle) {
    let is_peeking = app
        .try_state::<PeekState>()
        .map(|s| s.0.load(Ordering::SeqCst))
        .unwrap_or(false);

    let any_visible = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with("note-"))
        .any(|(_, w)| w.is_visible().unwrap_or(false));

    if is_peeking && any_visible {
        dismiss_stickies_from_peek(app);
    } else {
        bring_stickies_to_front(app, true);
    }
}

pub fn show_all_windows(app: &AppHandle) {
    bring_stickies_to_front(app, false);
    if let Some(cap) = app.get_webview_window("capture") {
        let _ = cap.unminimize();
        let _ = cap.set_always_on_top(true);
        let _ = cap.show();
        let _ = cap.set_focus();
        let _ = cap.emit("sigil://capture-focus", "");
    }
}

pub fn toggle_all_windows(app: &AppHandle) {
    let cap_visible = app
        .get_webview_window("capture")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    let is_peeking = app
        .try_state::<PeekState>()
        .map(|s| s.0.load(Ordering::SeqCst))
        .unwrap_or(false);

    let any_note_visible = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with("note-"))
        .any(|(_, w)| w.is_visible().unwrap_or(false));

    if cap_visible || (is_peeking && any_note_visible) {
        if let Some(cap) = app.get_webview_window("capture") {
            let _ = cap.hide();
        }
        dismiss_stickies_from_peek(app);
    } else {
        show_all_windows(app);
    }
}

pub fn show_settings_window_fast(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.set_always_on_top(true);
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let (screen_w, screen_h) = primary_logical_bounds(app);
    let w = 640.0;
    let h = 460.0;
    let x = ((screen_w - w) / 2.0).max(20.0);
    let y = ((screen_h - h) / 2.0).max(20.0);

    let win = WebviewWindowBuilder::new(
        app,
        "settings",
        WebviewUrl::App("index.html?view=settings".into()),
    )
    .title("Taglet.config")
    .inner_size(w, h)
    .position(x, y)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(true)
    .maximizable(false)
    .always_on_top(true)
    .visible(true)
    .build()
    .map_err(|e| e.to_string())?;

    let _ = win.set_focus();
    Ok(())
}
