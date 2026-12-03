//! Tecla global para mostrar/ocultar el panel.
//!
//! No se usa el registro de atajos de Windows: Deadlock lee el teclado en un modo
//! que los desactiva mientras tiene el foco, justo cuando hacen falta. En su lugar
//! se consulta el estado de la tecla unas 30 veces por segundo. Solo se pregunta a
//! Windows si F8 está pulsada: no se intercepta nada ni se toca el juego.

use std::time::Duration;

pub const LABEL: &str = "F8";
const VK_F8: i32 = 0x77;
const POLL: Duration = Duration::from_millis(33);

#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetAsyncKeyState(v_key: i32) -> i16;
}

#[cfg(windows)]
fn is_down() -> bool {
    // El bit más alto indica "pulsada ahora mismo".
    unsafe { GetAsyncKeyState(VK_F8) < 0 }
}

#[cfg(not(windows))]
fn is_down() -> bool {
    false
}

/// Llama a `on_press` una vez por pulsación (no mientras se mantiene).
pub fn spawn(on_press: impl Fn() + Send + 'static) {
    std::thread::spawn(move || {
        let mut was_down = is_down();
        loop {
            let down = is_down();
            if down && !was_down {
                on_press();
            }
            was_down = down;
            std::thread::sleep(POLL);
        }
    });
}
