use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

struct ManagedWatcher {
    watcher: RecommendedWatcher,
    watched_dirs: HashSet<PathBuf>,
}

struct WatcherState(Mutex<Option<ManagedWatcher>>);
struct PeekState(AtomicBool);
struct UiStateCache(Mutex<UiState>);
struct UiDiskLock(Mutex<()>);
struct GeometrySaveSeq(Arc<AtomicU64>);
struct DebounceState {
    seq: Arc<AtomicU64>,
    pending_rel: Arc<Mutex<Option<String>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSnapshot {
    workspaces: Vec<String>,
    files: HashMap<String, String>,
    workspace_paths: HashMap<String, String>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct NotePref {
    color: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone)]
struct AgentConfig {
    id: String,
    label: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UiState {
    #[serde(default = "default_theme")]
    theme: String,
    #[serde(default = "default_mode")]
    display_mode: String,
    #[serde(default = "default_cool_days")]
    default_cool_days: u32,
    #[serde(default = "default_settings_color")]
    settings_color: String,
    #[serde(default)]
    notes: HashMap<String, NotePref>,
    #[serde(default)]
    agents: Option<Vec<AgentConfig>>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default)]
    workspace_paths: HashMap<String, String>,
}

fn default_theme() -> String {
    "light".to_string()
}

fn default_mode() -> String {
    "top".to_string()
}

fn default_cool_days() -> u32 {
    3
}

fn default_settings_color() -> String {
    "paper".to_string()
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            display_mode: default_mode(),
            default_cool_days: default_cool_days(),
            settings_color: default_settings_color(),
            notes: HashMap::new(),
            agents: None,
            tags: None,
            workspace_paths: HashMap::new(),
        }
    }
}

fn workspace_root() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".sigil-workspace")
}

fn ensure_workspace_initialized() -> Result<PathBuf, String> {
    let root = workspace_root();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let inbox = root.join("INBOX.md");
    if !inbox.exists() {
        fs::write(&inbox, "# Global INBOX\n\n## Ideas\n").map_err(|e| e.to_string())?;
    }
    Ok(root)
}

fn read_ui_state_from_disk() -> UiState {
    let path = workspace_root().join(".sigil-ui-state.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<UiState>(&s).ok())
        .unwrap_or_default()
}

fn get_cached_ui_state(app: &AppHandle) -> UiState {
    if let Some(cache) = app.try_state::<UiStateCache>() {
        if let Ok(guard) = cache.0.lock() {
            return guard.clone();
        }
    }
    read_ui_state_from_disk()
}

fn write_ui_state_file_atomic(app: &AppHandle, ui: &UiState) -> Result<(), String> {
    let disk_lock = app.try_state::<UiDiskLock>();
    let _disk_guard = disk_lock.as_ref().and_then(|l| l.0.lock().ok());
    let root = ensure_workspace_initialized()?;
    let path = root.join(".sigil-ui-state.json");
    let tmp = root.join(".sigil-ui-state.json.tmp");
    let json = serde_json::to_string_pretty(ui).map_err(|e| e.to_string())?;
    fs::write(&tmp, json.as_bytes()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

fn persist_ui_state(app: &AppHandle, ui: &UiState) -> Result<(), String> {
    write_ui_state_file_atomic(app, ui)?;
    if let Some(cache) = app.try_state::<UiStateCache>() {
        if let Ok(mut guard) = cache.0.lock() {
            *guard = ui.clone();
        }
    }
    Ok(())
}

fn schedule_note_geometry_save(
    app: &AppHandle,
    rel_path: &str,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
) {
    let changed = if let Some(cache) = app.try_state::<UiStateCache>() {
        if let Ok(mut guard) = cache.0.lock() {
            let entry = guard.notes.entry(rel_path.to_string()).or_default();
            let mut dirty = false;
            if let Some(nx) = x {
                if entry.x != Some(nx) { entry.x = Some(nx); dirty = true; }
            }
            if let Some(ny) = y {
                if entry.y != Some(ny) { entry.y = Some(ny); dirty = true; }
            }
            if let Some(nw) = w {
                if entry.w != Some(nw) { entry.w = Some(nw); dirty = true; }
            }
            if let Some(nh) = h {
                if entry.h != Some(nh) { entry.h = Some(nh); dirty = true; }
            }
            dirty
        } else {
            false
        }
    } else {
        false
    };

    if !changed {
        return;
    }

    if let Some(seq_state) = app.try_state::<GeometrySaveSeq>() {
        let seq_arc = Arc::clone(&seq_state.0);
        let my_seq = seq_arc.fetch_add(1, Ordering::SeqCst) + 1;
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(220));
            if seq_arc.load(Ordering::SeqCst) == my_seq {
                let snap = get_cached_ui_state(&app_clone);
                let _ = write_ui_state_file_atomic(&app_clone, &snap);
            }
        });
    }
}

fn resolve_workspace_todo_path(ws: &str, ui: &UiState) -> PathBuf {
    if let Some(custom) = ui.workspace_paths.get(ws) {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("md"))
                .unwrap_or(false)
            {
                return p;
            }
            return p.join("TODO.md");
        }
    }
    workspace_root().join(ws).join("TODO.md")
}

fn resolve_markdown_path(rel_path: &str, ui: &UiState) -> PathBuf {
    if rel_path == "INBOX.md" {
        return workspace_root().join("INBOX.md");
    }
    if let Some(ws) = rel_path.strip_suffix("/TODO.md") {
        return resolve_workspace_todo_path(ws, ui);
    }
    workspace_root().join(rel_path)
}

fn normalize_path_key(p: &Path) -> String {
    let resolved = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    resolved.to_string_lossy().to_lowercase()
}

fn match_changed_rel_path(app: &AppHandle, changed_paths: &[PathBuf]) -> Option<String> {
    let ui = get_cached_ui_state(app);
    let root = workspace_root();
    let inbox_key = normalize_path_key(&root.join("INBOX.md"));

    // Build lookup map of all configured workspace TODO files
    let mut path_to_rel: HashMap<String, String> = HashMap::new();
    path_to_rel.insert(inbox_key, "INBOX.md".to_string());

    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    if !name.starts_with('.') {
                        let todo = p.join("TODO.md");
                        path_to_rel.insert(normalize_path_key(&todo), format!("{}/TODO.md", name));
                    }
                }
            }
        }
    }
    for ws in ui.workspace_paths.keys() {
        let todo = resolve_workspace_todo_path(ws, &ui);
        path_to_rel.insert(normalize_path_key(&todo), format!("{}/TODO.md", ws));
    }

    let mut matched: Option<String> = None;
    for p in changed_paths {
        // Ignore temporary atomic-write files
        if p.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let key = normalize_path_key(p);
        if let Some(rel) = path_to_rel.get(&key) {
            match &matched {
                None => matched = Some(rel.clone()),
                Some(prev) if prev != rel => return Some("*".to_string()),
                _ => {}
            }
        }
    }
    matched
}

fn schedule_debounced_files_changed(app: &AppHandle, rel_path: String) {
    if let Some(deb) = app.try_state::<DebounceState>() {
        if let Ok(mut pending) = deb.pending_rel.lock() {
            match &*pending {
                None => *pending = Some(rel_path),
                Some(prev) if prev != &rel_path => *pending = Some("*".to_string()),
                _ => {}
            }
        }
        let ticket = deb.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let seq_clone = deb.seq.clone();
        let pending_clone = deb.pending_rel.clone();
        let app_clone = app.clone();

        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            if seq_clone.load(Ordering::SeqCst) == ticket {
                let payload = pending_clone
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take())
                    .unwrap_or_else(|| "*".to_string());
                let _ = app_clone.emit("sigil://files-changed", payload);
            }
        });
    } else {
        let _ = app.emit("sigil://files-changed", rel_path);
    }
}

fn sync_watched_directories(app: &AppHandle) {
    let ui = get_cached_ui_state(app);
    let root = match ensure_workspace_initialized() {
        Ok(r) => r,
        Err(_) => return,
    };

    let mut desired_external_dirs: HashSet<PathBuf> = HashSet::new();
    for ws in ui.workspace_paths.keys() {
        let todo_path = resolve_workspace_todo_path(ws, &ui);
        if let Some(parent) = todo_path.parent() {
            if parent.exists() && parent != root {
                desired_external_dirs.insert(parent.to_path_buf());
            }
        }
    }

    if let Some(state) = app.try_state::<WatcherState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(managed) = guard.as_mut() {
                // Unwatch directories no longer configured
                let to_remove: Vec<PathBuf> = managed
                    .watched_dirs
                    .iter()
                    .filter(|d| *d != &root && !desired_external_dirs.contains(*d))
                    .cloned()
                    .collect();
                for dir in to_remove {
                    let _ = managed.watcher.unwatch(&dir);
                    managed.watched_dirs.remove(&dir);
                }

                // Watch newly added external workspace directories (NonRecursive to avoid scanning node_modules/target!)
                for dir in desired_external_dirs {
                    if !managed.watched_dirs.contains(&dir) {
                        if managed.watcher.watch(&dir, RecursiveMode::NonRecursive).is_ok() {
                            managed.watched_dirs.insert(dir);
                        }
                    }
                }
            }
        }
    }
}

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

fn note_label_for_file(rel_path: &str) -> String {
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

fn primary_logical_bounds(app: &AppHandle) -> (f64, f64) {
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

fn create_note_window(app: &AppHandle, rel_path: &str, idx: usize, ui: &UiState) -> Result<(), String> {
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

fn ensure_all_note_windows(app: &AppHandle) {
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

fn apply_mode_to_note_window(win: &tauri::WebviewWindow, mode: &str) {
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

fn bring_stickies_to_front(app: &AppHandle, focus_first: bool) {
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

fn dismiss_stickies_from_peek(app: &AppHandle) {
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

fn toggle_capture_only(app: &AppHandle, prefix: &str) {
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

fn toggle_stickies_only(app: &AppHandle) {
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

fn show_all_windows(app: &AppHandle) {
    bring_stickies_to_front(app, false);
    if let Some(cap) = app.get_webview_window("capture") {
        let _ = cap.unminimize();
        let _ = cap.set_always_on_top(true);
        let _ = cap.show();
        let _ = cap.set_focus();
        let _ = cap.emit("sigil://capture-focus", "");
    }
}

fn toggle_all_windows(app: &AppHandle) {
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

fn show_settings_window_fast(app: &AppHandle) -> Result<(), String> {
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

fn list_and_read_workspace_files_inner(ui: &UiState) -> Result<WorkspaceSnapshot, String> {
    let root = ensure_workspace_initialized()?;
    let mut ws_set: BTreeSet<String> = BTreeSet::new();
    let mut files = HashMap::new();
    let mut resolved_paths = HashMap::new();

    if let Ok(content) = fs::read_to_string(root.join("INBOX.md")) {
        files.insert("INBOX.md".to_string(), content);
    }

    if let Ok(entries) = fs::read_dir(&root) {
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
                    ws_set.insert(name.to_string());
                }
            }
        }
    }

    for ws in ui.workspace_paths.keys() {
        ws_set.insert(ws.clone());
    }

    let workspaces: Vec<String> = ws_set.into_iter().collect();
    for ws in &workspaces {
        let todo_path = resolve_workspace_todo_path(ws, ui);
        resolved_paths.insert(ws.clone(), todo_path.to_string_lossy().to_string());
        if let Ok(content) = fs::read_to_string(&todo_path) {
            files.insert(format!("{}/TODO.md", ws), content);
        } else {
            files.insert(format!("{}/TODO.md", ws), format!("# {} TODO\n", ws));
        }
    }

    Ok(WorkspaceSnapshot {
        workspaces,
        files,
        workspace_paths: resolved_paths,
    })
}

#[tauri::command]
fn list_and_read_workspace_files(app: AppHandle) -> Result<WorkspaceSnapshot, String> {
    let ui = get_cached_ui_state(&app);
    list_and_read_workspace_files_inner(&ui)
}

#[tauri::command]
fn read_single_note_file(app: AppHandle, rel_path: String) -> Result<String, String> {
    let ui = get_cached_ui_state(&app);
    let full_path = resolve_markdown_path(&rel_path, &ui);
    Ok(fs::read_to_string(&full_path).unwrap_or_default())
}

#[tauri::command]
fn atomic_write_markdown_file(app: AppHandle, rel_path: String, content: String) -> Result<(), String> {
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
async fn upsert_workspace(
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
fn delete_workspace(app: AppHandle, name: String) -> Result<(), String> {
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
            let _ = fs::remove_dir_all(&default_dir);
        }
    }

    let _ = app.emit("sigil://ui-changed", ());
    schedule_debounced_files_changed(&app, "*".to_string());
    Ok(())
}

#[tauri::command]
async fn pick_folder_dialog() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let output = Command::new("powershell")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-STA",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '选择工作区本地目录'; $d.UseDescriptionForTitle = $true; if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $d.SelectedPath }",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if path.is_empty() {
            Ok(None)
        } else {
            Ok(Some(path))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(None)
    }
}

#[tauri::command]
fn read_ui_state(app: AppHandle) -> Result<Option<String>, String> {
    let ui = get_cached_ui_state(&app);
    serde_json::to_string(&ui).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_ui_state(app: AppHandle, content: String) -> Result<(), String> {
    let parsed: UiState = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    persist_ui_state(&app, &parsed)?;
    sync_watched_directories(&app);
    let _ = app.emit("sigil://ui-changed", ());
    Ok(())
}

#[tauri::command]
async fn ensure_note_window(app: AppHandle, rel_path: String) -> Result<(), String> {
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
fn close_note_window(app: AppHandle, rel_path: String) -> Result<(), String> {
    let label = note_label_for_file(&rel_path);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.hide();
    }
    Ok(())
}

#[tauri::command]
async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    show_settings_window_fast(&app)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Ok(hex), Some(slice)) = (
                std::str::from_utf8(&bytes[i + 1..i + 3]),
                Some(&bytes[i + 1..i + 3]),
            ) {
                let _ = slice;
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
fn format_file_reference(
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
fn open_file_reference(
    app: AppHandle,
    workspace_file: String,
    target: String,
    reveal: bool,
) -> Result<(), String> {
    let trimmed = target.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("cmd")
                .args(["/C", "start", "", trimmed])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = Command::new("open").arg(trimmed).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = Command::new("xdg-open").arg(trimmed).spawn();
        }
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

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if reveal {
            let _ = Command::new("explorer")
                .arg(format!("/select,{}", resolved.to_string_lossy()))
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        } else {
            let _ = Command::new("cmd")
                .args(["/C", "start", "", &resolved.to_string_lossy()])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
    }
    #[cfg(target_os = "macos")]
    {
        if reveal {
            let _ = Command::new("open").arg("-R").arg(&resolved).spawn();
        } else {
            let _ = Command::new("open").arg(&resolved).spawn();
        }
    }
    #[cfg(target_os = "linux")]
    {
        let target_open = if reveal {
            resolved.parent().unwrap_or(&resolved).to_path_buf()
        } else {
            resolved
        };
        let _ = Command::new("xdg-open").arg(target_open).spawn();
    }
    Ok(())
}

#[tauri::command]
fn open_workspace_folder() -> Result<(), String> {
    let root = ensure_workspace_initialized()?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("explorer")
            .arg(&root)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(&root).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg(&root).spawn();
    }
    Ok(())
}

#[tauri::command]
fn open_capture_with_prefix(app: AppHandle, prefix: String) {
    toggle_capture_only(&app, &prefix);
}

#[tauri::command]
fn set_sticky_layer_mode(app: AppHandle, mode: String) -> Result<(), String> {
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

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[tauri::command]
fn get_autostart_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        return Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "Taglet",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let exe_str = format!("\"{}\"", exe.to_string_lossy());
            let out = Command::new("reg")
                .args(["add", RUN_KEY, "/v", "Taglet", "/t", "REG_SZ", "/d", &exe_str, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            return Ok(true);
        } else {
            let _ = Command::new("reg")
                .args(["delete", RUN_KEY, "/v", "Taglet", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            return Ok(false);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(false)
    }
}

#[tauri::command]
fn toggle_global_theme(app: AppHandle) -> Result<(), String> {
    let mut ui = get_cached_ui_state(&app);
    ui.theme = if ui.theme == "light" { "dark".to_string() } else { "light".to_string() };
    persist_ui_state(&app, &ui)?;
    let _ = app.emit("sigil://ui-changed", ());
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let ui = read_ui_state_from_disk();
            app.manage(UiStateCache(Mutex::new(ui.clone())));
            app.manage(UiDiskLock(Mutex::new(())));
            app.manage(GeometrySaveSeq(Arc::new(AtomicU64::new(0))));
            app.manage(PeekState(AtomicBool::new(false)));
            app.manage(DebounceState {
                seq: Arc::new(AtomicU64::new(0)),
                pending_rel: Arc::new(Mutex::new(None)),
            });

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
            if let Ok(watch_root) = ensure_workspace_initialized() {
                let watch_handle = app.handle().clone();
                if let Ok(mut watcher) = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                    if let Ok(event) = res {
                        let is_modify = matches!(
                            event.kind,
                            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                        );
                        if !is_modify {
                            return;
                        }
                        if let Some(rel) = match_changed_rel_path(&watch_handle, &event.paths) {
                            schedule_debounced_files_changed(&watch_handle, rel);
                        }
                    }
                }) {
                    let mut watched = HashSet::new();
                    if watcher.watch(&watch_root, RecursiveMode::Recursive).is_ok() {
                        watched.insert(watch_root);
                    }
                    app.manage(WatcherState(Mutex::new(Some(ManagedWatcher {
                        watcher,
                        watched_dirs: watched,
                    }))));
                    sync_watched_directories(app.handle());
                }
            }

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
                    "settings" => { let _ = show_settings_window_fast(app); }
                    "mode_desktop" => { let _ = set_sticky_layer_mode(app.clone(), "desktop".into()); }
                    "mode_top" => { let _ = set_sticky_layer_mode(app.clone(), "top".into()); }
                    "mode_peek" => { let _ = set_sticky_layer_mode(app.clone(), "peek".into()); }
                    "theme" => { let _ = toggle_global_theme(app.clone()); }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_and_read_workspace_files,
            read_single_note_file,
            atomic_write_markdown_file,
            upsert_workspace,
            delete_workspace,
            pick_folder_dialog,
            read_ui_state,
            write_ui_state,
            ensure_note_window,
            close_note_window,
            open_settings_window,
            format_file_reference,
            open_file_reference,
            open_workspace_folder,
            open_capture_with_prefix,
            set_sticky_layer_mode,
            toggle_global_theme,
            get_autostart_enabled,
            set_autostart_enabled
        ])
        .run(tauri::generate_context!())
        .expect("error while running sigil desktop");
}
