// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use serde::Deserialize;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct ReadyMessage {
    #[serde(rename = "orbitReady")]
    orbit_ready: bool,
    port: u16,
    token: String,
    url: String,
}

/// Global holder for the running sidecar process to ensure 100% clean termination
#[derive(Clone, Default)]
struct SidecarProcessHolder(Arc<Mutex<Option<(u32, CommandChild)>>>);

/// F6.1 & P2: Resolve login shell's PATH without interactive banner pollution (-lc + last line)
fn resolve_login_shell_path() -> String {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    match Command::new(&shell)
        .args(["-lc", "printf '%s' \"$PATH\""])
        .output()
    {
        Ok(output) if output.status.success() => {
            let out_str = String::from_utf8_lossy(&output.stdout);
            out_str
                .lines()
                .filter(|l| !l.trim().is_empty())
                .last()
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default())
        }
        _ => std::env::var("PATH").unwrap_or_default(),
    }
}

fn kill_sidecar(holder: &SidecarProcessHolder) {
    if let Ok(mut lock) = holder.0.lock() {
        if let Some((pid, child)) = lock.take() {
            #[cfg(unix)]
            {
                // Send SIGTERM directly to sidecar process PID (tauri-plugin-shell does not use setsid)
                unsafe {
                    libc::kill(pid as i32, libc::SIGTERM);
                }
            }
            let _ = child.kill();
        }
    }
}

fn main() {
    let sidecar_holder = SidecarProcessHolder::default();
    let sidecar_holder_for_exit = sidecar_holder.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // T1-8: Focus existing window when second instance is launched
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup({
            let sidecar_holder = sidecar_holder.clone();
            move |app| {
                let handle = app.handle().clone();

                // 1. Resolve environment & PATH
                let full_path = resolve_login_shell_path();
                let app_data_dir = app.path().app_data_dir()
                    .unwrap_or_else(|_| std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".orbit"));

                std::fs::create_dir_all(&app_data_dir).ok();

                // 2. Resolve resource web dist path
                let resource_web = app.path().resource_dir()
                    .map(|r| r.join("web"))
                    .unwrap_or_else(|_| std::path::PathBuf::from("apps/web/dist"));

                let web_dist_str = resource_web.to_string_lossy().to_string();
                let app_data_str = app_data_dir.to_string_lossy().to_string();

                // F6-P0-2: First run — seed <appData>/orbit.config.json from the bundled example
                // so the sidecar never boots with zero harnesses (cwd of a Finder-launched app
                // is "/", so ./orbit.config.json would never be found).
                let config_path = app_data_dir.join("orbit.config.json");
                if !config_path.exists() {
                    let example = app
                        .path()
                        .resource_dir()
                        .map(|r| r.join("orbit.config.example.json"));
                    if let Ok(example_path) = example {
                        match std::fs::copy(&example_path, &config_path) {
                            Ok(_) => {
                                eprintln!(
                                    "[desktop] Seeded default config: {}",
                                    config_path.display()
                                );
                            }
                            Err(e) => {
                                eprintln!(
                                    "[desktop] Failed to seed config from {}: {}",
                                    example_path.display(),
                                    e
                                );
                            }
                        }
                    }
                }
                let config_str = config_path.to_string_lossy().to_string();

                let sidecar_holder = sidecar_holder.clone();

                // 3. Spawn orbit-server sidecar asynchronously
                tauri::async_runtime::spawn(async move {
                    let sidecar_cmd = match handle.shell().sidecar("orbit-server") {
                        Ok(cmd) => cmd,
                        Err(e) => {
                            eprintln!("[desktop] Failed to create sidecar command: {}", e);
                            open_error_window(&handle);
                            return;
                        }
                    };

                    let (mut rx, child) = match sidecar_cmd
                        .env("PATH", full_path)
                        .env("ORBIT_HOME", &app_data_str)
                        .args([
                            "--sidecar",
                            "--config",
                            &config_str,
                            "--web-dist",
                            &web_dist_str,
                            "--home",
                            &app_data_str,
                            "--port",
                            "0",
                            "--ready-json",
                        ])
                        .spawn()
                    {
                        Ok(res) => res,
                        Err(e) => {
                            eprintln!("[desktop] Failed to spawn sidecar: {}", e);
                            open_error_window(&handle);
                            return;
                        }
                    };

                    // Track child PID & handle for exit reclamation
                    let pid = child.pid();
                    if let Ok(mut lock) = sidecar_holder.0.lock() {
                        *lock = Some((pid, child));
                    }

                    let mut target_url = None;

                    // 4. Read stdout line looking for orbitReady JSON (20s timeout)
                    let timeout = tokio::time::sleep(Duration::from_secs(20));
                    tokio::pin!(timeout);

                    loop {
                        tokio::select! {
                            _ = &mut timeout => {
                                eprintln!("[desktop] Timed out waiting for sidecar ready-json line");
                                break;
                            }
                            ev = rx.recv() => {
                                match ev {
                                    Some(CommandEvent::Stdout(line_bytes)) => {
                                        let line = String::from_utf8_lossy(&line_bytes);
                                        for part in line.split('\n') {
                                            let trimmed = part.trim();
                                            if trimmed.is_empty() { continue; }
                                            if let Ok(ready) = serde_json::from_str::<ReadyMessage>(trimmed) {
                                                if ready.orbit_ready {
                                                    target_url = Some(ready.url);
                                                    break;
                                                }
                                            }
                                        }
                                        if target_url.is_some() {
                                            break;
                                        }
                                    }
                                    Some(CommandEvent::Stderr(err_bytes)) => {
                                        eprintln!("[sidecar stderr] {}", String::from_utf8_lossy(&err_bytes));
                                    }
                                    Some(CommandEvent::Terminated(status)) => {
                                        eprintln!("[desktop] Sidecar terminated prematurely: {:?}", status);
                                        break;
                                    }
                                    None => break,
                                    _ => {}
                                }
                            }
                        }
                    }

                    // 5. Build main window or error window (P1: exclusive 'main' label)
                    if let Some(url_str) = target_url {
                        if let Ok(parsed_url) = url_str.parse() {
                            #[allow(unused_mut)]
                            let mut builder = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(parsed_url))
                                .title("Orbit Mesh")
                                .inner_size(1280.0, 840.0)
                                .min_inner_size(960.0, 640.0)
                                .center();
                            // F7: merge the native title bar into the app header.
                            // Overlay keeps the traffic lights native but lets the webview paint
                            // edge-to-edge underneath them, so the header becomes the window chrome.
                            #[cfg(target_os = "macos")]
                            {
                                // The web header is 56px tall (h-14), so its visual centre is y=28.
                                // macOS buttons are 12px tall: to sit on the same line as the brand,
                                // their top-left must be y = 28 - 6 = 22.
                                const TRAFFIC_LIGHT_X: f64 = 20.0;
                                const TRAFFIC_LIGHT_Y: f64 = 22.0;
                                builder = builder
                                    .hidden_title(true)
                                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                                    .traffic_light_position(tauri::LogicalPosition::new(
                                        TRAFFIC_LIGHT_X,
                                        TRAFFIC_LIGHT_Y,
                                    ));
                            }
                            let window_res = builder.build();

                            if let Ok(win) = window_res {
                                // P2: Close window on macOS closes entire application; kill sidecar immediately
                                let h_exit = handle.clone();
                                let holder_on_close = sidecar_holder.clone();
                                win.on_window_event(move |event| {
                                    if let tauri::WindowEvent::CloseRequested { .. } = event {
                                        kill_sidecar(&holder_on_close);
                                        h_exit.exit(0);
                                    }
                                });
                            }
                        } else {
                            open_error_window(&handle);
                        }
                    } else {
                        open_error_window(&handle);
                    }
                });

                Ok(())
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                // Secondary safety net: guarantee sidecar termination on app exit
                kill_sidecar(&sidecar_holder_for_exit);
            }
        });
}

fn open_error_window(handle: &tauri::AppHandle) {
    let _ = WebviewWindowBuilder::new(handle, "main", WebviewUrl::App("index.html".into()))
        .title("Orbit Mesh - 启动异常")
        .inner_size(680.0, 480.0)
        .center()
        .build();
}
