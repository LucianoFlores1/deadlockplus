# DeadlockPlus — estado y plan para continuar

Documento de relevo: lo necesario para que otra sesión (por ejemplo con Opus) siga
sin releer la conversación. Actualizado el 14/11/2026.

## Qué es

Panel de escritorio que se queda encima de Deadlock y recomienda en vivo: enfrentamientos,
ítems contra el equipo enemigo, siguiente compra, build y orden de habilidades.
Inspirado en Dota Plus, pero como ventana externa.

**Límites que no se cruzan:** solo lee datos públicos de deadlock-api.com y el archivo
`console.log` del juego. No inyecta nada en el proceso, no lee su memoria y no le envía
teclas. Cualquier función nueva debe respetar esto.

## Cómo se ejecuta

| Qué | Comando |
|---|---|
| Programa que usa el usuario | `src-tauri\target\release\deadlockplus.exe` (doble clic) |
| Recompilar ese programa | `pnpm tauri build --no-bundle` (~6 min) |
| Desarrollo con recarga | `pnpm tauri dev` |
| Pruebas | `pnpm test` (motor y parser), `cargo test --manifest-path src-tauri\Cargo.toml --lib` (log) |
| Pruebas contra la API real | `pnpm smoke` |

Requisitos ya instalados: Node 20, pnpm 10, Rust estable (MSVC), VS Build Tools 2022.
En una consola nueva puede hacer falta `$env:Path += ";$env:USERPROFILE\.cargo\bin"`.

El juego necesita `-condebug` en las opciones de lanzamiento (ya puesto) y modo
"ventana sin bordes".

## Arquitectura

```
src/engine/recommend.ts   Motor: funciones puras (winrate suavizado, enfrentamientos,
                          ítems situacionales, daño balas/espíritu, orden de habilidades)
src/api/client.ts         Cliente de deadlock-api con caché (24 h catálogo, 1 h analítica)
src/live/broadcast.ts     Estado en vivo: consulta SQL sobre la retransmisión de espectador
src/native/game.ts        Estado del juego que publica la parte nativa
src/ui/                   React: App, Live (en vivo), Guides (builds, habilidades, ayuda),
                          TitleBar, ErrorBoundary, styles.css ("expediente": hojas de papel
                          opacas sobre cartón oscuro translúcido)
src-tauri/src/gamelog.rs  Sigue console.log: cuenta, match_id, fases, fin de partida
src-tauri/src/hotkey.rs   F8 por consulta de estado de tecla (ver "Trampas")
src-tauri/src/lib.rs      Ventana, icono junto al reloj, posición a la izquierda (pedido del usuario)
```

Sin backend ni base de datos: cada usuario consulta la API desde su IP. Coste actual: 0.

## Hechos medidos (no volver a medir)

- La retransmisión de una partida propia empieza a dar datos ~3,5 min después de
  encontrar partida (3 min 49 s y 3 min 27 s en dos mediciones). Antes: "no lista".
- Retraso en partida: en torno a 1 min (estimado, no medido con precisión).
- El servidor manda filas en lotes de 8.192: por eso se abre, se lee el primer tick y se
  cierra, cada 30 s. Un filtro que deje pocas filas parece no devolver nada.
- Tick: 64 por segundo.
- `console.log`: `match_id=N` al encontrar partida; `OnGameStateChanged: Nombre (n)` en
  cada fase; `PostGame (8)` al terminar (confirmado en partidas reales). Las fases
  también cambian en el refugio, así que solo cuentan después de un `match_id`.
- Límites de la API sin clave: 200 pet./min analítica; en vivo 20 consultas/min y 6
  partidas nuevas por hora.
- Sesgo conocido: los órdenes de habilidades completos (16 puntos) ganan ~66 % sea cual
  sea el orden, porque solo se completan en partidas largas. Por eso se comparan solo
  entre sí. Lo mismo pasa con el winrate bruto de ítems caros.

## Trampas ya pisadas

- **Atajos globales:** Deadlock anula los atajos registrados en Windows mientras tiene
  el foco. No volver a `RegisterHotKey` ni al plugin global-shortcut; `hotkey.rs` consulta
  `GetAsyncKeyState`.
- **Ventana en blanco:** si un panel lanza una excepción, React desmonta todo. Hay
  `ErrorBoundary` en la raíz y por panel; mantenerlo en paneles nuevos. Con `tauri dev`,
  cambiar la forma de los datos de un `useAsync` en caliente provoca justo ese fallo.
- **Cerrar con ×** cierra la app entera a propósito (el icono del reloj la dejaba viva
  sin ventana).
- **PowerShell y acentos:** `Get-Content`/`Set-Content` estropean los acentos de archivos
  UTF-8. Editar con la herramienta de edición o con `[IO.File]` y UTF-8 explícito.
- **Fuentes:** se importan en `main.tsx` sin extensión (`@fontsource/x/latin-600`).
  Estilo "expediente" (05/12/2026): IM Fell English SC (títulos), Courier Prime (números),
  Special Elite (rótulos), Caveat (notas a mano, nunca en texto largo ni en cifras),
  Barlow Semi Condensed (texto). Las hojas (`.panel`, `.gamebar`, `.hero`, `.slot-main`)
  redefinen `--muted`, `--good`, `--bad` para tinta; solo el cartón usa `--alpha`.
  No rotar texto (WebView2 lo emborrona): solo giran cinta, sellos y retratos.
- **Capturas sin tocar la ventana del usuario:** `pnpm preview` + Edge headless
  (`--screenshot`) sobre una página de `dist/` con un iframe de la app. El padre necesita
  `color-scheme:dark` o el iframe pinta un fondo opaco y la translucidez no se ve.
- **Verificación visual:** `PrintWindow` sobre la ventana "Tauri Window"/"DeadlockPlus"
  captura la interfaz (no la transparencia); `CopyFromScreen` captura lo que se ve de verdad.

- **Llevar una build al juego:** Deadlock no permite importar builds desde fuera. El botón
  "Usar en el juego" (`UseInGame` en `Guides.tsx`) copia el número de la build pública
  para buscarla en la tienda. No automatizarlo con teclas ni clics: rompe los límites de
  arriba. Sin comprobar aún: que el buscador del juego acepte Ctrl+V.
- **Botón "Sincronizar"** (panel En vivo): llama a `resync_game` (`gamelog.rs`), que
  relee `console.log` desde cero, y reinicia el sondeo de la retransmisión al momento
  (olvida "quién soy" y el reloj). Sin probar aún en partida real.
- **Recompilar con la app abierta:** renombrar antes `deadlockplus.exe` a
  `deadlockplus.old.exe`; la copia abierta sigue funcionando y el enlazador no falla.

## Estado del plan de 5 días

| Día | Objetivo | Estado |
|---|---|---|
| 1 | Motor, API, interfaz | Hecho |
| 2 | Ventana siempre encima, atajo, transparencia | Hecho |
| 3 | Lectura del log, detección de partida | Hecho |
| 4 | Plantel enemigo automático, con selección manual de respaldo | Hecho |
| 5 | Instalador y prueba en partida real | Hecho (instalador generado, sin probar en limpio) |

Añadido fuera del plan: daño balas/espíritu, ventaja de almas, build con más victorias,
orden de habilidades completo, siguiente compra, comparación con la media del héroe,
rediseño visual.

## Pendiente, por prioridad

1. **Ver en una partida real los dos paneles que solo salen en vivo:** "Tu siguiente
   compra" y "Tus almas · min X" (comparación con la media del héroe). La lógica está
   probada y comprobada con una retransmisión pública, pero no se han visto en pantalla.
2. **Probar el instalador en limpio:** ya se genera
   (`src-tauri\target\release\bundle\nsis\DeadlockPlus_0.1.0_x64-setup.exe`, 1,36 MB),
   pero no se ha instalado ni desinstalado.
3. **Control de versiones:** hecho. Repositorio git local en la rama `main` (primer
   commit `c258962`, 03/12/2026). Remoto público: https://github.com/LucianoFlores1/deadlockplus
4. **Primeros 3,5 minutos sin datos:** ya hay cuenta atrás desde que el log ve `match_id`
   (sin ver en partida real). Falta: leer del log el héroe propio si aparece.
5. **Probabilidad de victoria:** modelo sencillo con ventaja de almas y minuto (el reloj
   de partida ya está disponible con `fetchGameStart` + `gameTimeAt`).
6. **Análisis tras la partida** (candidato a función de pago): la API tiene metadatos por
   partida e historial por jugador; `gamelog.rs` ya detecta `PostGame (8)`.
7. **Filtro por rango** (`min_average_badge`/`max_average_badge`): hoy se mezclan todos.
8. **Idioma de las builds:** la build con más victorias puede venir en chino.
9. **Pausas:** el reloj de partida se pide una vez; una pausa posterior lo descuadra.
10. **Actualizaciones automáticas** (plugin updater de Tauri) antes de repartir el instalador.

Ya comprobado en pantalla: cabecera, panel en vivo, enfrentamientos, ítems para la
partida, build habitual, build con más victorias, tabla de habilidades, selector de héroes.
## Antes de publicar o cobrar

- **Nombre:** ya existe `deadlock-plus/deadlock-plus` en GitHub y "Deadlock" es marca de
  Valve. Hay que elegir otro nombre.
- **deadlock-api:** no publica condiciones de uso comercial. Escribirles antes de cobrar
  y plantearse una clave de API (Patreon) para límites más altos.
- **Firma de código** (~10 USD/mes): sin ella Windows avisa al instalar.
- **Modelo:** lo básico gratis (todos los competidores lo son); un plan de 3–4 USD/mes
  solo para análisis personal tras la partida.
- Valve no ha publicado política de overlays para Deadlock; mantener el enfoque de solo
  lectura de datos públicos.

## En curso

Nada a medias: todo lo empezado está compilado en el ejecutable de publicación del
14/11/2026 y pasan las 32 pruebas de `pnpm test` y las 5 de Rust.

## Cómo seguir con otra sesión

1. Leer este archivo entero.
2. `pnpm test` para confirmar que todo sigue en verde.
3. Tomar el primer punto de "Pendiente" que no dependa del usuario (el 4 o el 5).
4. Tras cada cambio: `pnpm test`, `pnpm tauri build --no-bundle`, relanzar el ejecutable
   y comprobar con una captura. No dar nada por visto sin captura.
5. El usuario habla español y juega mientras se trabaja: no abrir ni estirar la ventana
   encima de su partida sin necesidad, y avisarle de que relance tras recompilar.
