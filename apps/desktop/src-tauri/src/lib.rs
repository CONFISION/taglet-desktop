mod commands;
mod platform;
mod state;
mod watcher;
mod windows;

use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::state::{
    read_ui_state_from_disk, spawn_geometry_saver, PeekState, UiDiskLock, UiStateCache,
};
use crate::watcher::{init_workspace_watcher, spawn_files_debouncer};
use crate::windows::{
    ensure_all_note_windows, primary_logical_bounds, show_all_windows, show_settings_window_fast,
    toggle_all_windows, toggle_capture_only, toggle_stickies_only,
};




pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let ui = read_ui_state_from_disk();
            app.manage(UiStateCache(Mutex::new(ui)));
            app.manage(UiDiskLock(Mutex::new(())));
            app.manage(PeekState(AtomicBool::new(false)));
            app.manage(spawn_geometry_saver(app.handle()));
            app.manage(spawn_files_debouncer(app.handle()));

            let (screen_w, screen_h) = primary_logical_bounds(app.handle());

            let cap_w = 568.0;
            let cap_h = 340.0;
            let cap_x = ((screen_w - cap_w) / 2.0).max(20.0);

            let _ = WebviewWindowBuilder::new(
                app,
                "capture",
                WebviewUrl::App("index.html?view=capture".into()),
            )
            .title("Taglet Capture")
            .inner_size(cap_w, cap_h)
            .position(cap_x, 72.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .always_on_top(true)
            .visible(false)
            .build()?;

            let set_w = 640.0;
            let set_h = 460.0;
            let set_x = ((screen_w - set_w) / 2.0).max(20.0);
            let set_y = ((screen_h - set_h) / 2.0).max(20.0);

            let _ = WebviewWindowBuilder::new(
                app,
                "settings",
                WebviewUrl::App("index.html?view=settings".into()),
            )
            .title("Taglet.config")
            .inner_size(set_w, set_h)
            .position(set_x, set_y)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .resizable(true)
            .maximizable(false)
            .always_on_top(true)
            .visible(false)
            .build()?;

            ensure_all_note_windows(app.handle());

            let sc_capture = Shortcut::new(Some(Modifiers::ALT), Code::Space);
            let sc_stickies = Shortcut::new(Some(Modifiers::ALT), Code::KeyN);
            let sc_all = Shortcut::new(Some(Modifiers::ALT), Code::KeyB);

            let h1 = app.handle().clone();
            if let Err(e) = app.global_shortcut().on_shortcut(sc_capture, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    toggle_capture_only(&h1, "");
                }
            }) {
                eprintln!("[sigil] failed to register Alt+Space: {}", e);
            }

            let h2 = app.handle().clone();
            if let Err(e) = app.global_shortcut().on_shortcut(sc_stickies, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    toggle_stickies_only(&h2);
                }
            }) {
                eprintln!("[sigil] failed to register Alt+N: {}", e);
            }

            let h3 = app.handle().clone();
            if let Err(e) = app.global_shortcut().on_shortcut(sc_all, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    toggle_all_windows(&h3);
                }
            }) {
                eprintln!("[sigil] failed to register Alt+B: {}", e);
            }

            // Multi-path debounced file watcher (default workspace + ALL custom TODO directories)
            init_workspace_watcher(app.handle());

            let item_cap = MenuItem::with_id(app, "capture", "切换捕获条 (Alt+Space)", true, None::<&str>)?;
            let item_stk = MenuItem::with_id(app, "stickies", "切换便签 (Alt+N)", true, None::<&str>)?;
            let item_all = MenuItem::with_id(app, "all", "切换全部显示/收回 (Alt+B)", true, None::<&str>)?;
            let item_cfg = MenuItem::with_id(app, "settings", "打开配置便签…", true, None::<&str>)?;
            let item_desk = MenuItem::with_id(app, "mode_desktop", "模式：常驻桌面", true, None::<&str>)?;
            let item_top = MenuItem::with_id(app, "mode_top", "模式：始终置顶", true, None::<&str>)?;
            let item_peek = MenuItem::with_id(app, "mode_peek", "模式：快捷键呼出", true, None::<&str>)?;
            let item_theme = MenuItem::with_id(app, "theme", "切换浅色 / 深色", true, None::<&str>)?;
            let item_quit = MenuItem::with_id(app, "quit", "退出 Taglet", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&item_cap, &item_stk, &item_all, &item_cfg, &item_desk, &item_top, &item_peek, &item_theme, &item_quit],
            )?;

            let mut tray_builder = TrayIconBuilder::new().tooltip("Taglet").menu(&menu);
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_all_windows(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "capture" => toggle_capture_only(app, ""),
                    "stickies" => toggle_stickies_only(app),
                    "all" => toggle_all_windows(app),
                    "settings" => {
                        let _ = show_settings_window_fast(app);
                    }
                    "mode_desktop" => {
                        let _ = commands::set_sticky_layer_mode(app.clone(), "desktop".into());
                    }
                    "mode_top" => {
                        let _ = commands::set_sticky_layer_mode(app.clone(), "top".into());
                    }
                    "mode_peek" => {
                        let _ = commands::set_sticky_layer_mode(app.clone(), "peek".into());
                    }
                    "theme" => {
                        let _ = commands::toggle_global_theme(app.clone());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_and_read_workspace_files,
            commands::list_workspace_names,
            commands::read_single_note_file,
            commands::atomic_write_markdown_file,
            commands::upsert_workspace,
            commands::delete_workspace,
            commands::pick_folder_dialog,
            commands::read_ui_state,
            commands::write_ui_state,
            commands::ensure_note_window,
            commands::close_note_window,
            commands::open_settings_window,
            commands::format_file_reference,
            commands::open_file_reference,
            commands::open_workspace_folder,
            commands::open_capture_with_prefix,
            commands::set_sticky_layer_mode,
            commands::toggle_global_theme,
            commands::get_autostart_enabled,
            commands::set_autostart_enabled
        ])
        .run(tauri::generate_context!())
        .expect("error while running sigil desktop");
}
