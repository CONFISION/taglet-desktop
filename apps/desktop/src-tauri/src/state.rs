use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub struct PeekState(pub AtomicBool);
pub struct UiStateCache(pub Mutex<UiState>);
pub struct UiDiskLock(pub Mutex<()>);

pub struct GeometrySaver {
    state: Arc<(Mutex<Option<Instant>>, Condvar)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub workspaces: Vec<String>,
    pub files: HashMap<String, String>,
    pub workspace_paths: HashMap<String, String>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct NotePref {
    pub color: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<f64>,
    pub h: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AgentConfig {
    pub id: String,
    pub label: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_mode")]
    pub display_mode: String,
    #[serde(default = "default_cool_days")]
    pub default_cool_days: u32,
    #[serde(default = "default_settings_color")]
    pub settings_color: String,
    #[serde(default)]
    pub notes: HashMap<String, NotePref>,
    #[serde(default)]
    pub agents: Option<Vec<AgentConfig>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub workspace_paths: HashMap<String, String>,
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

pub fn workspace_root() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".sigil-workspace")
}

pub fn ensure_workspace_initialized() -> Result<PathBuf, String> {
    let root = workspace_root();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let inbox = root.join("INBOX.md");
    if !inbox.exists() {
        fs::write(&inbox, "# Global INBOX\n\n## Ideas\n").map_err(|e| e.to_string())?;
    }
    Ok(root)
}

pub fn read_ui_state_from_disk() -> UiState {
    let path = workspace_root().join(".sigil-ui-state.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<UiState>(&s).ok())
        .unwrap_or_default()
}

pub fn get_cached_ui_state(app: &AppHandle) -> UiState {
    if let Some(cache) = app.try_state::<UiStateCache>() {
        if let Ok(guard) = cache.0.lock() {
            return guard.clone();
        }
    }
    read_ui_state_from_disk()
}

pub fn write_ui_state_file_atomic(app: &AppHandle, ui: &UiState) -> Result<(), String> {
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

pub fn persist_ui_state(app: &AppHandle, ui: &UiState) -> Result<(), String> {
    write_ui_state_file_atomic(app, ui)?;
    if let Some(cache) = app.try_state::<UiStateCache>() {
        if let Ok(mut guard) = cache.0.lock() {
            *guard = ui.clone();
        }
    }
    Ok(())
}

pub fn spawn_geometry_saver(app: &AppHandle) -> GeometrySaver {
    let geom_state = Arc::new((Mutex::new(None::<Instant>), Condvar::new()));
    let worker_state = Arc::clone(&geom_state);
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let (lock, cvar) = &*worker_state;
        let mut guard = match lock.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        loop {
            match *guard {
                None => {
                    guard = match cvar.wait(guard) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
                Some(deadline) => {
                    let now = Instant::now();
                    if now >= deadline {
                        *guard = None;
                        drop(guard);
                        let snap = get_cached_ui_state(&app_handle);
                        let _ = write_ui_state_file_atomic(&app_handle, &snap);
                        guard = match lock.lock() {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                    } else {
                        guard = match cvar.wait_timeout(guard, deadline - now) {
                            Ok((g, _)) => g,
                            Err(_) => return,
                        };
                    }
                }
            }
        }
    });
    GeometrySaver { state: geom_state }
}

pub fn schedule_note_geometry_save(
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
                if entry.x != Some(nx) {
                    entry.x = Some(nx);
                    dirty = true;
                }
            }
            if let Some(ny) = y {
                if entry.y != Some(ny) {
                    entry.y = Some(ny);
                    dirty = true;
                }
            }
            if let Some(nw) = w {
                if entry.w != Some(nw) {
                    entry.w = Some(nw);
                    dirty = true;
                }
            }
            if let Some(nh) = h {
                if entry.h != Some(nh) {
                    entry.h = Some(nh);
                    dirty = true;
                }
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

    if let Some(saver) = app.try_state::<GeometrySaver>() {
        let (lock, cvar) = &*saver.state;
        if let Ok(mut deadline) = lock.lock() {
            *deadline = Some(Instant::now() + Duration::from_millis(220));
            cvar.notify_one();
        }
    }
}

pub fn resolve_workspace_todo_path(ws: &str, ui: &UiState) -> PathBuf {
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

pub fn resolve_markdown_path(rel_path: &str, ui: &UiState) -> PathBuf {
    if rel_path == "INBOX.md" {
        return workspace_root().join("INBOX.md");
    }
    if let Some(ws) = rel_path.strip_suffix("/TODO.md") {
        return resolve_workspace_todo_path(ws, ui);
    }
    workspace_root().join(rel_path)
}

pub fn list_and_read_workspace_files_inner(ui: &UiState) -> Result<WorkspaceSnapshot, String> {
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
