mod gamelog;
mod hotkey;

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};


/// Muestra u oculta el panel. Al mostrar no se pide el foco: el teclado sigue en el juego.
fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let shown = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    let result = if shown {
        window.hide()
    } else {
        // Una ventana minimizada cuenta como visible: hay que restaurarla además de mostrarla.
        window.unminimize().and_then(|_| window.show())
    };
    if let Err(e) = result {
        log::warn!("no se pudo alternar la ventana: {e}");
    }
}

#[tauri::command]
fn hotkey_label() -> Option<&'static str> {
    Some(hotkey::LABEL)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Mutex::new(gamelog::GameStatus::default()))
        .invoke_handler(tauri::generate_handler![gamelog::game_status, gamelog::resync_game, hotkey_label])
        // Cerrar el panel cierra la app entera: el icono junto al reloj la mantendría
        // viva sin ventana, y ni el atajo ni el icono podrían volver a mostrarla.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.app_handle().exit(0);
            }
        })
        .setup(move |app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // Tecla global: consulta directa, porque el juego anula los atajos registrados.
            let handle = app.handle().clone();
            hotkey::spawn(move || toggle(&handle));

            // Icono junto al reloj: la forma de recuperar el panel si no hay atajo.
            let show = MenuItem::with_id(app, "toggle", "Mostrar / ocultar", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("DeadlockPlus")
                .menu(&Menu::with_items(app, &[&show, &quit])?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            // Al abrir, pegado al borde izquierdo de la pantalla principal.
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let margin = (12.0 * monitor.scale_factor()) as i32;
                    let x = monitor.position().x + margin;
                    let y = monitor.position().y + margin;
                    if let Err(e) = window.set_position(tauri::PhysicalPosition::new(x, y)) {
                        log::warn!("no se pudo colocar la ventana a la izquierda: {e}");
                    }
                }
            }

            gamelog::spawn(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al iniciar DeadlockPlus");
}
