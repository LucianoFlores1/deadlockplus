//! Lectura de `console.log` de Deadlock (el juego lo escribe con `-condebug`).
//! Solo se lee un archivo de texto: no se toca el proceso del juego.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

const POLL: Duration = Duration::from_secs(1);
const STEAM64_BASE: u64 = 76_561_197_960_265_728;
const LOG_RELATIVE: &str = r"steamapps\common\Deadlock\game\citadel\console.log";
const DEFAULT_STEAM: &str = r"C:\Program Files (x86)\Steam";

/// Pedido desde la interfaz: volver a buscar el log y releerlo entero.
static RESCAN: AtomicBool = AtomicBool::new(false);

#[derive(Debug, PartialEq, Eq)]
pub enum LogEvent {
    /// Cuenta de Steam con la que se abrió el juego.
    Account(u32),
    /// El emparejador asignó una partida.
    Match(u64),
    /// Cambio de fase: nombre y código tal como los escribe el juego.
    State(String, u8),
}

#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameStatus {
    /// Falso si no existe el log (juego sin `-condebug` o nunca abierto).
    pub log_found: bool,
    pub account_id: Option<u32>,
    pub match_id: Option<u64>,
    /// Marca de tiempo del log ("MM/DD HH:MM:SS", hora local) en que se asignó la partida.
    pub match_found_at: Option<String>,
    /// Última fase vista desde que se asignó la partida.
    pub state: Option<String>,
    pub ended: bool,
}

impl GameStatus {
    fn apply(&mut self, event: LogEvent) {
        match event {
            LogEvent::Account(id) => self.account_id = Some(id),
            LogEvent::Match(id) => {
                self.match_id = Some(id);
                self.match_found_at = None;
                self.state = None;
                self.ended = false;
            }
            // Las fases también cambian en el refugio; solo cuentan dentro de una partida.
            LogEvent::State(name, code) => {
                if self.match_id.is_some() && !self.ended {
                    self.ended = code == 8;
                    self.state = Some(name);
                }
            }
        }
    }
}

fn digits_after<'a>(line: &'a str, marker: &str) -> Option<&'a str> {
    let rest = &line[line.find(marker)? + marker.len()..];
    let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    (end > 0).then(|| &rest[..end])
}

/// Las líneas empiezan por "MM/DD HH:MM:SS " en hora local.
pub fn line_stamp(line: &str) -> Option<&str> {
    let stamp = line.get(..14)?;
    let shape_ok = stamp.bytes().enumerate().all(|(i, b)| match i {
        2 => b == b'/',
        5 => b == b' ',
        8 | 11 => b == b':',
        _ => b.is_ascii_digit(),
    });
    shape_ok.then_some(stamp)
}

pub fn parse_line(line: &str) -> Option<LogEvent> {
    if let Some(id) = digits_after(line, "match_id=") {
        return id.parse().ok().filter(|&m| m > 0).map(LogEvent::Match);
    }
    if let Some(rest) = line.split("OnGameStateChanged: ").nth(1) {
        let (name, code) = rest.trim_end().rsplit_once(" (")?;
        return Some(LogEvent::State(name.to_string(), code.strip_suffix(')')?.parse().ok()?));
    }
    // Los servidores también se autentican; solo interesan las cuentas de persona.
    if line.contains("AuthStatus (steamid:7656119") {
        let steam64: u64 = digits_after(line, "(steamid:")?.parse().ok()?;
        return u32::try_from(steam64.checked_sub(STEAM64_BASE)?).ok().map(LogEvent::Account);
    }
    None
}

/// Carpetas de biblioteca de Steam: la instalación por defecto y las que liste.
fn log_candidates() -> Vec<PathBuf> {
    let mut roots = vec![PathBuf::from(DEFAULT_STEAM)];
    let vdf = PathBuf::from(DEFAULT_STEAM).join(r"steamapps\libraryfolders.vdf");
    if let Ok(text) = std::fs::read_to_string(vdf) {
        for line in text.lines() {
            let mut parts = line.split('"').filter(|p| !p.trim().is_empty());
            if parts.next() == Some("path") {
                if let Some(path) = parts.next() {
                    roots.push(PathBuf::from(path.replace(r"\\", r"\")));
                }
            }
        }
    }
    roots.into_iter().map(|r| r.join(LOG_RELATIVE)).collect()
}

/// Sigue el log desde un hilo propio y publica el estado en cada cambio.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let mut path: Option<PathBuf> = None;
        let mut offset = 0u64;
        let mut pending = Vec::<u8>::new();
        let mut status = GameStatus::default();

        loop {
            let rescan = RESCAN.load(Ordering::SeqCst);
            if rescan {
                path = None;
                offset = 0;
                pending.clear();
                status = GameStatus::default();
            }
            let before = status.clone();
            if path.is_none() {
                path = log_candidates().into_iter().find(|p| p.is_file());
            }
            match path.as_ref().and_then(|p| File::open(p).ok()) {
                None => {
                    path = None;
                    status.log_found = false;
                }
                Some(mut file) => {
                    status.log_found = true;
                    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
                    if len < offset {
                        // El juego recrea el archivo al arrancar: partida anterior olvidada.
                        offset = 0;
                        pending.clear();
                        status = GameStatus { log_found: true, ..Default::default() };
                    }
                    if len > offset && file.seek(SeekFrom::Start(offset)).is_ok() {
                        let mut chunk = Vec::new();
                        if file.take(len - offset).read_to_end(&mut chunk).is_ok() {
                            offset += chunk.len() as u64;
                            pending.extend_from_slice(&chunk);
                            // La última línea puede estar a medio escribir: se guarda para luego.
                            let complete = pending.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
                            for line in String::from_utf8_lossy(&pending[..complete]).lines() {
                                if let Some(event) = parse_line(line) {
                                    let found = matches!(event, LogEvent::Match(_));
                                    status.apply(event);
                                    if found {
                                        status.match_found_at = line_stamp(line).map(str::to_string);
                                    }
                                }
                            }
                            pending.drain(..complete);
                        }
                    }
                }
            }
            if rescan || status != before {
                *app.state::<Mutex<GameStatus>>().lock().unwrap() = status.clone();
                if let Err(e) = app.emit("game-status", &status) {
                    log::warn!("no se pudo publicar el estado del juego: {e}");
                }
            }
            if rescan {
                RESCAN.store(false, Ordering::SeqCst);
            }
            // Espera en pasos cortos para atender enseguida una resincronización.
            let wake = Instant::now() + POLL;
            while Instant::now() < wake && !RESCAN.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    });
}

/// Olvida lo leído, vuelve a localizar el log y lo relee desde el principio.
/// Devuelve el estado resultante (o el que haya tras 5 s si el log es enorme).
#[tauri::command]
pub async fn resync_game(app: AppHandle) -> GameStatus {
    RESCAN.store(true, Ordering::SeqCst);
    let deadline = Instant::now() + Duration::from_secs(5);
    while RESCAN.load(Ordering::SeqCst) && Instant::now() < deadline {
        nap().await;
    }
    app.state::<Mutex<GameStatus>>().lock().unwrap().clone()
}

/// Pausa corta sin bloquear los hilos de la interfaz.
async fn nap() {
    let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(50))).await;
}

/// Estado actual, para cuando la interfaz carga después de los eventos.
#[tauri::command]
pub fn game_status(state: tauri::State<'_, Mutex<GameStatus>>) -> GameStatus {
    state.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Líneas copiadas de un console.log real (13/11/2026).
    #[test]
    fn reads_match_id() {
        let line = "11/13 10:49:23 [SteamNetSockets] Received Steam datagram ticket for server steamid:90297378405298206 vport -1. match_id=136644441";
        assert_eq!(parse_line(line), Some(LogEvent::Match(136644441)));
    }

    #[test]
    fn reads_own_account_but_not_servers() {
        let own = "11/13 10:44:02 [SteamNetSockets] AuthStatus (steamid:76561198170927057):  Attempting  (Requesting cert)";
        assert_eq!(parse_line(own), Some(LogEvent::Account(210661329)));
        let server = "11/13 10:44:08 [SteamNetSockets] AuthStatus (steamid:90297397278311449):  OK  (OK)";
        assert_eq!(parse_line(server), None);
    }

    #[test]
    fn reads_the_line_timestamp() {
        assert_eq!(line_stamp("11/13 10:49:23 [SteamNetSockets] Received"), Some("11/13 10:49:23"));
        assert_eq!(line_stamp("sin marca de tiempo"), None);
        assert_eq!(line_stamp("corta"), None);
    }

    #[test]
    fn reads_state_changes() {
        let line = "11/13 10:49:53 OnGameStateChanged: PreGameWait (6)";
        assert_eq!(parse_line(line), Some(LogEvent::State("PreGameWait".into(), 6)));
        assert_eq!(parse_line("11/13 10:44:10 ChangeGameState: GameInProgress (7)"), None);
    }

    #[test]
    fn hideout_states_do_not_count_as_a_match() {
        let mut s = GameStatus::default();
        s.apply(LogEvent::State("GameInProgress".into(), 7));
        assert_eq!(s.state, None);
        s.apply(LogEvent::Match(1));
        s.apply(LogEvent::State("GameInProgress".into(), 7));
        s.apply(LogEvent::State("PostGame".into(), 8));
        assert!(s.ended);
        // De vuelta en el refugio, la partida sigue marcada como terminada.
        s.apply(LogEvent::State("GameInProgress".into(), 7));
        assert!(s.ended);
        assert_eq!(s.state.as_deref(), Some("PostGame"));
        s.apply(LogEvent::Match(2));
        assert!(!s.ended);
    }
}
