use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

use crate::platform::{
    get_autostart_native, open_folder, open_local_path, open_url, pick_folder_native,
    set_autostart_native, trash_or_archive_dir,
};
use crate::state::{
    ensure_workspace_initialized, get_cached_ui_state, list_and_read_workspace_files_inner,
    persist_ui_state, resolve_markdown_path, resolve_workspace_todo_path, workspace_root,
    PeekState, UiState, WorkspaceSnapshot,
};
use crate::watcher::{schedule_debounced_files_changed, sync_watched_directories};
use crate::windows::{
    apply_mode_to_note_window, create_note_window, ensure_all_note_windows, note_label_for_file,
    show_settings_window_fast, toggle_capture_only,
};

#[tauri::command]
pub fn list_and_read_workspace_files(app: AppHandle) -> Result<WorkspaceSnapshot, String> {
    let ui = get_cached_ui_state(&app);
    list_and_read_workspace_files_inner(&ui)
}

/// 只返回工作区名字（目录名 + 自定义绑定键），不读取任何 TODO.md 内容。
/// 便签在 ui-changed 时用它刷新「转正」下拉，避免整份快照（含全部文件正文）的读盘开销。
#[tauri::command]
pub fn list_workspace_names(app: AppHandle) -> Vec<String> {
    let ui = get_cached_ui_state(&app);
    let mut names: BTreeSet<String> = BTreeSet::new();

    if let Ok(entries) = fs::read_dir(workspace_root()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                if name.starts_with('.') {
                    continue;
                }
                if path.join("TODO.md").exists() {
                    names.insert(name.to_string());
                }
            }
        }
    }
    names.extend(ui.workspace_paths.keys().cloned());
    names.into_iter().collect()
}

#[tauri::command]
pub fn read_single_note_file(app: AppHandle, rel_path: String) -> Result<String, String> {
    let ui = get_cached_ui_state(&app);
    let full_path = resolve_markdown_path(&rel_path, &ui);
    Ok(fs::read_to_string(&full_path).unwrap_or_default())
}

#[tauri::command]
pub fn atomic_write_markdown_file(
    app: AppHandle,
    rel_path: String,
    content: String,
) -> Result<(), String> {
    let ui = get_cached_ui_state(&app);
    let full_path = resolve_markdown_path(&rel_path, &ui);
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let final_content = if full_path.exists() {
        let existing = fs::read_to_string(&full_path).unwrap_or_default();
        if existing.contains("\r\n") && !content.contains("\r\n") {
            content.replace('\n', "\r\n")
        } else {
            content
        }
    } else {
        content
    };

    let tmp_path = full_path.with_extension("md.tmp");
    fs::write(&tmp_path, final_content.as_bytes()).map_err(|e| e.to_string())?;
    fs::rename(&tmp_path, &full_path).map_err(|e| e.to_string())?;
    schedule_debounced_files_changed(&app, rel_path);
    Ok(())
}

#[tauri::command]
pub async fn upsert_workspace(
    app: AppHandle,
    name: String,
    custom_path: Option<String>,
) -> Result<(), String> {
    let ws = name.trim().to_string();
    if ws.is_empty() {
        return Err("工作区名称不能为空".to_string());
    }

    let mut ui = get_cached_ui_state(&app);
    match custom_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(path_str) => {
            ui.workspace_paths.insert(ws.clone(), path_str);
        }
        None => {
            ui.workspace_paths.remove(&ws);
        }
    }

    let target_todo = resolve_workspace_todo_path(&ws, &ui);
    if let Some(parent) = target_todo.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if !target_todo.exists() {
        fs::write(&target_todo, format!("# {} TODO\n\n## Tasks\n", ws))
            .map_err(|e| e.to_string())?;
    }

    persist_ui_state(&app, &ui)?;
    sync_watched_directories(&app);

    let rel_path = format!("{}/TODO.md", ws);
    let count = app.webview_windows().len();
    create_note_window(&app, &rel_path, count, &ui)?;
    if let Some(w) = app.get_webview_window(&note_label_for_file(&rel_path)) {
        let _ = w.set_always_on_bottom(false);
        let _ = w.unminimize();
        let _ = w.set_always_on_top(true);
        let _ = w.show();
    }

    let _ = app.emit("sigil://ui-changed", ());
    schedule_debounced_files_changed(&app, rel_path);
    Ok(())
}

#[tauri::command]
pub fn delete_workspace(app: AppHandle, name: String) -> Result<(), String> {
    let ws = name.trim();
    if ws.is_empty() {
        return Ok(());
    }

    let rel_path = format!("{}/TODO.md", ws);
    let label = note_label_for_file(&rel_path);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.destroy();
    }

    let mut ui = get_cached_ui_state(&app);
    let had_custom_path = ui.workspace_paths.remove(ws).is_some();
    ui.notes.remove(&rel_path);
    persist_ui_state(&app, &ui)?;
    sync_watched_directories(&app);

    if !had_custom_path {
        let default_dir = workspace_root().join(ws);
        if default_dir.exists() && default_dir.is_dir() {
            trash_or_archive_dir(&default_dir, ws);
        }
    }

    let _ = app.emit("sigil://ui-changed", ());
    schedule_debounced_files_changed(&app, "*".to_string());
    Ok(())
}

#[tauri::command]
pub async fn pick_folder_dialog() -> Result<Option<String>, String> {
    pick_folder_native()
}

#[tauri::command]
pub fn read_ui_state(app: AppHandle) -> Result<Option<String>, String> {
    let ui = get_cached_ui_state(&app);
    serde_json::to_string(&ui).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_ui_state(app: AppHandle, content: String) -> Result<(), String> {
    let parsed: UiState = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    persist_ui_state(&app, &parsed)?;
    sync_watched_directories(&app);
    let _ = app.emit("sigil://ui-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn ensure_note_window(app: AppHandle, rel_path: String) -> Result<(), String> {
    let ui = get_cached_ui_state(&app);
    let count = app.webview_windows().len();
    create_note_window(&app, &rel_path, count, &ui)?;
    if let Some(w) = app.get_webview_window(&note_label_for_file(&rel_path)) {
        let _ = w.set_always_on_bottom(false);
        let _ = w.unminimize();
        let _ = w.set_always_on_top(true);
        let _ = w.show();
    }
    Ok(())
}

#[tauri::command]
pub fn close_note_window(app: AppHandle, rel_path: String) -> Result<(), String> {
    let label = note_label_for_file(&rel_path);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.hide();
    }
    Ok(())
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    show_settings_window_fast(&app)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[tauri::command]
pub fn format_file_reference(
    app: AppHandle,
    file_path: String,
    workspace: Option<String>,
) -> Result<String, String> {
    let clean = file_path.trim().trim_matches('"').to_string();
    let path = PathBuf::from(&clean);
    let label = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&clean)
        .to_string();

    if let Some(ws) = workspace.filter(|s| !s.trim().is_empty()) {
        let ui = get_cached_ui_state(&app);
        let todo_path = resolve_workspace_todo_path(ws.trim(), &ui);
        if let Some(ws_dir) = todo_path.parent() {
            let norm_file = clean.replace('\\', "/");
            let norm_dir = ws_dir.to_string_lossy().replace('\\', "/");
            let norm_dir_trim = norm_dir.trim_end_matches('/');
            if norm_file.to_lowercase().starts_with(&format!("{}/", norm_dir_trim.to_lowercase())) {
                let rel = &norm_file[norm_dir_trim.len() + 1..];
                return Ok(format!("[{}](./{})", label, rel.replace(' ', "%20")));
            }
        }
    }

    let url_path = clean.replace('\\', "/").replace(' ', "%20");
    let prefix = if url_path.starts_with('/') { "file://" } else { "file:///" };
    Ok(format!("[{}]({}{})", label, prefix, url_path))
}

#[tauri::command]
pub fn open_file_reference(
    app: AppHandle,
    workspace_file: String,
    target: String,
    reveal: bool,
) -> Result<(), String> {
    let trimmed = target.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        open_url(trimmed);
        return Ok(());
    }

    // Strip optional :line or :line:col suffix from code paths like src/parser.ts:42
    let mut cleaned = trimmed.to_string();
    if let Some(colon_idx) = cleaned.rfind(':') {
        let after = &cleaned[colon_idx + 1..];
        if colon_idx > 1 && !after.is_empty() && after.chars().all(|c| c.is_ascii_digit()) {
            cleaned.truncate(colon_idx);
        }
    }

    let resolved: PathBuf = if let Some(rest) = cleaned.strip_prefix("file:///") {
        PathBuf::from(percent_decode(rest))
    } else if let Some(rest) = cleaned.strip_prefix("file://") {
        PathBuf::from(percent_decode(rest))
    } else {
        let p = PathBuf::from(percent_decode(&cleaned));
        if p.is_absolute() {
            p
        } else {
            let ui = get_cached_ui_state(&app);
            let ws_md = resolve_markdown_path(&workspace_file, &ui);
            ws_md
                .parent()
                .map(|dir| dir.join(&p))
                .unwrap_or(p)
        }
    };

    open_local_path(&resolved, reveal);
    Ok(())
}

#[tauri::command]
pub fn open_workspace_folder() -> Result<(), String> {
    let root = ensure_workspace_initialized()?;
    open_folder(&root);
    Ok(())
}

#[tauri::command]
pub fn open_capture_with_prefix(app: AppHandle, prefix: String) {
    toggle_capture_only(&app, &prefix);
}

#[tauri::command]
pub fn set_sticky_layer_mode(app: AppHandle, mode: String) -> Result<(), String> {
    let mut ui = get_cached_ui_state(&app);
    ui.display_mode = mode.clone();
    persist_ui_state(&app, &ui)?;

    ensure_all_note_windows(&app);
    for (label, w) in app.webview_windows() {
        if label.starts_with("note-") {
            apply_mode_to_note_window(&w, &mode);
        }
    }
    if let Some(state) = app.try_state::<PeekState>() {
        state.0.store(mode == "top", Ordering::SeqCst);
    }
    let _ = app.emit("sigil://ui-changed", ());
    Ok(())
}

#[tauri::command]
pub fn get_autostart_enabled() -> bool {
    get_autostart_native()
}

#[tauri::command]
pub fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    set_autostart_native(enabled)
}

#[tauri::command]
pub fn toggle_global_theme(app: AppHandle) -> Result<(), String> {
    let mut ui = get_cached_ui_state(&app);
    ui.theme = if ui.theme == "light" { "dark".to_string() } else { "light".to_string() };
    persist_ui_state(&app, &ui)?;
    let _ = app.emit("sigil://ui-changed", ());
    Ok(())
}
