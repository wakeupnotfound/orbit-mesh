// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;
use std::time::Duration;
use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::CommandEvent;

#[derive(Debug, Deserialize)]
struct ReadyMessage {
    #[serde(rename = "orbitReady")]
    orbit_ready: bool,
    port: u16,
    token: String,
    url: String,
}

/// F6.1: Resolve login shell's PATH to find nvm, node, brew, claude, dsh
fn resolve_login_shell_path() -> String {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    match Command::new(&shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .output()
    {
        Ok(output) if output.status.success() => {
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        }
        _ => std::env::var("PATH").unwrap_or_default(),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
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

            // 3. Spawn orbit-server sidecar
            tauri::async_runtime::spawn(async move {
                let sidecar_cmd = match handle.shell().sidecar("orbit-server") {
                    Ok(cmd) => cmd,
                    Err(e) => {
                        eprintln!("[desktop] Failed to create sidecar command: {}", e);
                        return;
                    }
                };

                let (mut rx, child) = match sidecar_cmd
                    .env("PATH", full_path)
                    .env("ORBIT_HOME", &app_data_str)
                    .args([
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
                        return;
                    }
                };

                let mut target_url = None;

                // 4. Read stdout line looking for orbitReady JSON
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
                                    if let Ok(ready) = serde_json::from_str::<ReadyMessage>(line.trim()) {
                                        if ready.orbit_ready {
                                            target_url = Some(ready.url);
                                            break;
                                        }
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

                if let Some(url_str) = target_url {
                    if let Ok(parsed_url) = url_str.parse() {
                        let _ = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(parsed_url))
                            .title("Orbit Mesh")
                            .inner_size(1280.0, 840.0)
                            .min_inner_size(960.0, 640.0)
                            .center()
                            .build();
                    }
                } else {
                    eprintln!("[desktop] Fatal: failed to acquire sidecar URL");
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
