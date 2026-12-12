use std::fs;
use std::path::Path;
use std::process::Command;

use crate::state::workspace_root;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
fn shell_open_windows(target: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let file: Vec<u16> = OsStr::new(target).encode_wide().chain(Some(0)).collect();
    unsafe {
        // SW_SHOWNORMAL = 1; bypasses cmd.exe so &, ^, %, spaces are never shell-interpreted
        ShellExecuteW(
            0,
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        );
    }
}

pub fn trash_or_archive_dir(dir: &Path, ws: &str) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let ps_script = concat!(
            "Add-Type -AssemblyName Microsoft.VisualBasic; ",
            "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(",
            "$env:SIGIL_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')"
        );
        if let Ok(status) = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps_script])
            .env("SIGIL_TRASH_TARGET", dir)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
        {
            if status.success() && !dir.exists() {
                return;
            }
        }
    }

    // Fallback: move into ~/.sigil-workspace/.trash/ instead of permanent deletion
    let trash_root = workspace_root().join(".trash");
    if fs::create_dir_all(&trash_root).is_ok() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let safe_name: String = ws
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let dest = trash_root.join(format!("{}-{}", safe_name, ts));
        let _ = fs::rename(dir, dest);
    }
}

pub fn open_url(url: &str) {
    #[cfg(target_os = "windows")]
    {
        shell_open_windows(url);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

pub fn open_local_path(resolved: &Path, reveal: bool) {
    #[cfg(target_os = "windows")]
    {
        if reveal {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("explorer")
                .arg(format!("/select,{}", resolved.to_string_lossy()))
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        } else {
            shell_open_windows(&resolved.to_string_lossy());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if reveal {
            let _ = Command::new("open").arg("-R").arg(resolved).spawn();
        } else {
            let _ = Command::new("open").arg(resolved).spawn();
        }
    }
    #[cfg(target_os = "linux")]
    {
        let target_open = if reveal {
            resolved.parent().unwrap_or(resolved).to_path_buf()
        } else {
            resolved.to_path_buf()
        };
        let _ = Command::new("xdg-open").arg(target_open).spawn();
    }
}

pub fn open_folder(path: &Path) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("explorer")
            .arg(path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(path).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg(path).spawn();
    }
}

pub fn pick_folder_native() -> Result<Option<String>, String> {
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

pub fn get_autostart_native() -> bool {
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

pub fn set_autostart_native(enabled: bool) -> Result<bool, String> {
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
            Ok(true)
        } else {
            let _ = Command::new("reg")
                .args(["delete", RUN_KEY, "/v", "Taglet", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            Ok(false)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(false)
    }
}
