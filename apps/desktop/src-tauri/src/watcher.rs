use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::{
    ensure_workspace_initialized, get_cached_ui_state, resolve_workspace_todo_path, workspace_root,
    UiState,
};

pub struct ManagedWatcher {
    pub watcher: RecommendedWatcher,
    pub watched_dirs: HashSet<PathBuf>,
    pub path_to_rel: HashMap<String, String>,
}

pub struct WatcherState(pub Mutex<Option<ManagedWatcher>>);

pub struct DebounceState {
    state: Arc<(Mutex<(Option<Instant>, Option<String>)>, Condvar)>,
}

fn normalize_path_key(p: &Path) -> String {
    let resolved = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    resolved.to_string_lossy().to_lowercase()
}

fn build_watched_path_map(root: &Path, ui: &UiState) -> HashMap<String, String> {
    let mut path_to_rel: HashMap<String, String> = HashMap::new();
    path_to_rel.insert(normalize_path_key(&root.join("INBOX.md")), "INBOX.md".to_string());

    if let Ok(entries) = fs::read_dir(root) {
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
        let todo = resolve_workspace_todo_path(ws, ui);
        path_to_rel.insert(normalize_path_key(&todo), format!("{}/TODO.md", ws));
    }
    path_to_rel
}

pub fn match_changed_rel_path(app: &AppHandle, changed_paths: &[PathBuf]) -> Option<String> {
    // Fast-path: ignore all non-Markdown filesystem noise before acquiring locks or touching disk
    let md_paths: Vec<&PathBuf> = changed_paths
        .iter()
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("md"))
                .unwrap_or(false)
        })
        .collect();
    if md_paths.is_empty() {
        return None;
    }

    let mut matched: Option<String> = None;
    let mut missed_any = false;

    if let Some(state) = app.try_state::<WatcherState>() {
        if let Ok(guard) = state.0.lock() {
            if let Some(managed) = guard.as_ref() {
                for p in &md_paths {
                    let key = normalize_path_key(p);
                    if let Some(rel) = managed.path_to_rel.get(&key) {
                        match &matched {
                            None => matched = Some(rel.clone()),
                            Some(prev) if prev != rel => return Some("*".to_string()),
                            _ => {}
                        }
                    } else {
                        missed_any = true;
                    }
                }
            }
        }
    }

    // Fallback only if an unrecognized .md file appeared (e.g. externally created default workspace)
    if missed_any {
        let root = workspace_root();
        let ui = get_cached_ui_state(app);
        let fresh_map = build_watched_path_map(&root, &ui);
        for p in &md_paths {
            let key = normalize_path_key(p);
            if let Some(rel) = fresh_map.get(&key) {
                match &matched {
                    None => matched = Some(rel.clone()),
                    Some(prev) if prev != rel => return Some("*".to_string()),
                    _ => {}
                }
            }
        }
        if let Some(state) = app.try_state::<WatcherState>() {
            if let Ok(mut guard) = state.0.lock() {
                if let Some(managed) = guard.as_mut() {
                    managed.path_to_rel = fresh_map;
                }
            }
        }
    }

    matched
}

pub fn spawn_files_debouncer(app: &AppHandle) -> DebounceState {
    let deb_state = Arc::new((Mutex::new((None::<Instant>, None::<String>)), Condvar::new()));
    let worker_state = Arc::clone(&deb_state);
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let (lock, cvar) = &*worker_state;
        let mut guard = match lock.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        loop {
            match guard.0 {
                None => {
                    guard = match cvar.wait(guard) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
                Some(deadline) => {
                    let now = Instant::now();
                    if now >= deadline {
                        guard.0 = None;
                        let payload = guard.1.take().unwrap_or_else(|| "*".to_string());
                        drop(guard);
                        let _ = app_handle.emit("sigil://files-changed", payload);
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
    DebounceState { state: deb_state }
}

pub fn schedule_debounced_files_changed(app: &AppHandle, rel_path: String) {
    if let Some(deb) = app.try_state::<DebounceState>() {
        let (lock, cvar) = &*deb.state;
        if let Ok(mut guard) = lock.lock() {
            match &guard.1 {
                None => guard.1 = Some(rel_path),
                Some(prev) if prev != &rel_path => guard.1 = Some("*".to_string()),
                _ => {}
            }
            guard.0 = Some(Instant::now() + Duration::from_millis(80));
            cvar.notify_one();
        }
    } else {
        let _ = app.emit("sigil://files-changed", rel_path);
    }
}

pub fn sync_watched_directories(app: &AppHandle) {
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

                // Refresh cached normalized path -> rel_path map
                managed.path_to_rel = build_watched_path_map(&root, &ui);
            }
        }
    }
}

pub fn init_workspace_watcher(app: &AppHandle) {
    if let Ok(watch_root) = ensure_workspace_initialized() {
        let watch_handle = app.clone();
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
                path_to_rel: HashMap::new(),
            }))));
            sync_watched_directories(app);
        }
    }
}
