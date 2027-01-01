// Contract tests live in `tests/` (cargo's integration directory), not in `src`.
// They drive real tasks, so these layers have to be public; everything else stays
// private.
pub mod com;
pub mod runtimes;
pub mod taskops;
pub mod tasks;

mod error;
mod history;
mod taskdef;
mod taskio;

use std::sync::Mutex;

use serde::Deserialize;
use tauri::{
    menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "main";
const CLOSE_QUIT: &str = "quit";
const CLOSE_TRAY: &str = "tray";

/// Native tray labels come from the frontend i18n pack. English is the
/// bootstrap value; the real locale arrives in `set_tray_locale` right after
/// the webview starts. Keeping the strings on the JS side avoids a second,
/// silently divergent translation table in Rust.
#[derive(Clone, Deserialize)]
struct TrayLabelsInput {
    show: String,
    hide: String,
    quit: String,
    language: String,
}

#[derive(Clone)]
struct TrayLabels {
    show: String,
    hide: String,
    quit: String,
    language: String,
}

impl Default for TrayLabels {
    fn default() -> Self {
        Self {
            show: "Show Window".into(),
            hide: "Hide Window".into(),
            quit: "Quit Tockola".into(),
            language: "Language".into(),
        }
    }
}

/// User preference for what the window-close action does. Frontend sets it
/// ("quit" | "tray"); Rust honors it on CloseRequested. Default is "quit" so
/// the X button closes the app unless the user opts into minimize-to-tray.
/// `explicit_quit` is raised by the tray's Quit item so the ExitRequested
/// guard still lets an intentional quit through even when close behavior is
/// "tray".
struct AppPrefs {
    close_behavior: Mutex<String>,
    explicit_quit: Mutex<bool>,
    tray_labels: Mutex<TrayLabels>,
}

fn normalize_close_behavior(value: &str) -> &'static str {
    if value == CLOSE_TRAY {
        CLOSE_TRAY
    } else {
        CLOSE_QUIT
    }
}

/// Build a tray menu from the current labels. `locale` only selects which
/// language entry is checked; the visible text is owned by the frontend.
fn build_tray_menu<M: tauri::Manager<tauri::Wry>>(
    app: &M,
    locale: &str,
    labels: &TrayLabels,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let show_i = MenuItemBuilder::with_id("show", labels.show.clone())
        .build(app)?;
    let hide_i = MenuItemBuilder::with_id("hide", labels.hide.clone())
        .build(app)?;
    let quit_i = MenuItemBuilder::with_id("quit", labels.quit.clone())
        .build(app)?;
    let en_i = CheckMenuItemBuilder::with_id("lang-en", "English")
        .checked(locale == "en")
        .build(app)?;
    let zh_i = CheckMenuItemBuilder::with_id("lang-zh", "简体中文")
        .checked(locale == "zh")
        .build(app)?;
    let lang_sub = SubmenuBuilder::new(app, labels.language.clone())
        .items(&[&en_i, &zh_i])
        .build()?;
    MenuBuilder::new(app)
        .item(&show_i)
        .item(&hide_i)
        .separator()
        .item(&lang_sub)
        .separator()
        .item(&quit_i)
        .build()
}

/// One place that brings the main window back, from a minimized, hidden or
/// tray-parked state. Left-clicking the tray never hides the window: hiding is
/// an explicit action (close-to-tray or the Hide menu item). This is the
/// behavior users expect from every tray app and avoids a toggle getting out
/// of sync with the real window state.
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Rebuild the tray menu when the UI language changes. Called from the frontend
/// once at startup and on every locale switch.
#[tauri::command]
fn set_tray_locale(
    app: AppHandle,
    state: State<AppPrefs>,
    locale: String,
    labels: TrayLabelsInput,
) {
    let locale = locale.trim().to_string();
    let next = TrayLabels {
        show: labels.show,
        hide: labels.hide,
        quit: labels.quit,
        language: labels.language,
    };
    match state.tray_labels.lock() {
        Ok(mut current) => *current = next.clone(),
        Err(e) => {
            eprintln!("failed to store tray labels: {e}");
            return;
        }
    }
    let Ok(menu) = build_tray_menu(&app, &locale, &next) else {
        eprintln!("failed to build tray menu");
        return;
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Err(e) = tray.set_menu(Some(menu)) {
            eprintln!("failed to update tray menu: {e}");
        }
    }
}

/// Persist the window-close preference. "tray" parks the window in the system
/// tray on close; anything else (including the default) closes the app.
#[tauri::command]
fn set_close_behavior(state: State<AppPrefs>, behavior: String) {
    let value = normalize_close_behavior(&behavior);
    if let Ok(mut current) = state.close_behavior.lock() {
        *current = value.to_string();
    }
}

/// Tray setup is best-effort: a missing icon or a failed native registration
/// must never stop the main window from opening. The app stays fully usable
/// without a tray icon.
fn install_tray(app: &AppHandle) {
    let Some(icon) = app.default_window_icon().cloned() else {
        eprintln!("default window icon missing; skipping tray setup");
        return;
    };
    let labels = app
        .try_state::<AppPrefs>()
        .and_then(|prefs| prefs.tray_labels.lock().ok().map(|l| l.clone()))
        .unwrap_or_default();
    let Ok(menu) = build_tray_menu(app, "en", &labels) else {
        eprintln!("failed to build initial tray menu; skipping tray setup");
        return;
    };
    let result = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Tockola")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "hide" => {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    let _ = window.hide();
                }
            }
            "quit" => {
                if let Ok(mut flag) = app.state::<AppPrefs>().explicit_quit.lock() {
                    *flag = true;
                }
                app.exit(0);
            }
            "lang-en" => {
                let _ = app.emit("tray-set-locale", "en");
            }
            "lang-zh" => {
                let _ = app.emit("tray-set-locale", "zh");
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app);
    if let Err(e) = result {
        eprintln!("failed to install system tray: {e}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            tasks::list_tasks,
            tasks::list_folders,
            tasks::create_folder,
            tasks::rename_folder,
            tasks::delete_folder,
            tasks::get_task,
            tasks::get_task_config,
            tasks::get_task_section,
            tasks::get_task_capability,
            tasks::save_task,
            tasks::update_task_info,
            tasks::delete_task,
            tasks::run_task,
            tasks::stop_task,
            tasks::set_task_enabled,
            tasks::probe_run_times,
            tasks::get_task_history,
            tasks::get_history_enabled,
            tasks::set_history_enabled,
            tasks::export_task_xml,
            tasks::export_tasks_xml,
            tasks::import_task_xml,
            tasks::bulk_task_action,
            set_tray_locale,
            set_close_behavior,
        ])
        .setup(|app| {
            // One-time migration for the product rename: changing the Tauri
            // identifier moved the per-app data directory. Copy the store files
            // over only when the new directory has none, so existing UI
            // preferences survive. The old identifier is intentionally kept
            // here as the migration source.
            if let Ok(new_dir) = app.path().app_data_dir() {
                let old_dir = new_dir.with_file_name("galivea.rhyzal");
                let _ = std::fs::create_dir_all(&new_dir);
                for file in ["filters.json", "settings.json"] {
                    let src = old_dir.join(file);
                    let dst = new_dir.join(file);
                    if src.is_file() && !dst.exists() {
                        if let Err(e) = std::fs::copy(&src, &dst) {
                            eprintln!("failed to migrate {file}: {e}");
                        }
                    }
                }
            }
            app.manage(AppPrefs {
                close_behavior: Mutex::new(CLOSE_QUIT.to_string()),
                explicit_quit: Mutex::new(false),
                tray_labels: Mutex::new(TrayLabels::default()),
            });
            install_tray(app.handle());
            // Guarantee the contract "launching shows the main window" even if
            // a previous session left a hidden state somewhere in the OS.
            show_main_window(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Honor the user's close preference. The frameless window has no
            // system close box, so the X button and Alt+F4 both land here.
            //   - "tray": park the window in the tray, keep running.
            //   - "quit" (default): let it close so the process exits.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let Some(prefs) = window.try_state::<AppPrefs>() else {
                    return;
                };
                let Ok(behavior) = prefs.close_behavior.lock() else {
                    return;
                };
                if behavior.as_str() != CLOSE_TRAY {
                    return;
                }
                let _ = window.hide();
                api.prevent_close();
            }
        })
        // Keep the process alive while it is merely parked in the tray. In tray
        // mode the CloseRequested handler hides the window (it is never
        // destroyed), so Tauri would otherwise treat "no windows left" as a
        // request to exit and drop the tray. We veto that exit — but only when
        // the user has NOT explicitly chosen Quit from the tray, so Quit still
        // closes cleanly.
        .build(tauri::generate_context!())
        .expect("failed to start Tockola")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let Some(prefs) = app.try_state::<AppPrefs>() else {
                    return;
                };
                let Ok(behavior) = prefs.close_behavior.lock() else {
                    return;
                };
                let quitting = prefs
                    .explicit_quit
                    .lock()
                    .map(|flag| *flag)
                    .unwrap_or(true);
                if behavior.as_str() == CLOSE_TRAY && !quitting {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_behavior_only_accepts_known_values() {
        assert_eq!(normalize_close_behavior(CLOSE_TRAY), CLOSE_TRAY);
        assert_eq!(normalize_close_behavior(CLOSE_QUIT), CLOSE_QUIT);
        assert_eq!(normalize_close_behavior(""), CLOSE_QUIT);
        assert_eq!(normalize_close_behavior("Tray"), CLOSE_QUIT);
    }

    #[test]
    fn bootstrap_tray_labels_are_english() {
        let labels = TrayLabels::default();
        assert_eq!(labels.show, "Show Window");
        assert_eq!(labels.hide, "Hide Window");
        assert_eq!(labels.quit, "Quit Tockola");
        assert_eq!(labels.language, "Language");
    }
}
