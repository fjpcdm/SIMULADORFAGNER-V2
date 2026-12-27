console.info('[Simulador] script.js versão 61 - Modo TV/PS4 pelo navegador, com controle/volante e diagnóstico');
// ============================================================
// ARQUIVO: script.js
// MOTOR DE SIMULAÇÃO - MODO TRAJETO + MODO LIVRE + GPS CURVAS + AUXILIARES (3KM/12KM) + CLIMA & ENGARRAFAMENTO
// ============================================================

const STORAGE_KEY_STATE = 'simulador_bus_estado_v22';

// ============================================================
// ECONOMIA DE INTERNET E BATERIA DURANTE A PARTIDA
// Criar/montar rota, pontos e lugares é tranquilo e consulta o necessário.
// Jogando, reaproveita o cache do que já baixou, não reconsulta à toa e
// usa menos quadros quando parado, em economia ou com a aba escondida.
// A direção continua suave: em movimento o limite é 30 quadros/s.
// ============================================================
// ============================================================
// MODO TV / PS4 (pelo navegador — o PS4 não instala o app)
// Ativa com ?ps4=1 no link, pelo botão discreto no menu ou sozinho
// quando o navegador se identifica como PlayStation. Interface
// grande para TV, economia ligada por padrão nesse modo e suporte
// a controle/volante pela Gamepad API quando o navegador expõe.
// Se a API não existir ou o volante não aparecer, o jogo continua
// pelo controle como teclado/setas e o diagnóstico avisa sem inventar.
// PS4_PURE_START (funções puras, testáveis sem navegador)
function ps4ModeFromSearch(search) {
  try {
    const params = new URLSearchParams(String(search || ''));
    if (params.has('ps4')) return params.get('ps4') !== '0';
    if (params.has('tv')) return params.get('tv') !== '0';
  } catch (e) {}
  return null;
}
function ps4IsPlayStationBrowser(userAgent) {
  return /PlayStation|PS4|PS5/i.test(String(userAgent || ''));
}
function ps4NormalizeAxis(value, deadzone = 0.12) {
  const raw = Math.max(-1, Math.min(1, Number(value) || 0));
  const dz = Math.max(0, Math.min(0.6, Number(deadzone) || 0));
  if (Math.abs(raw) <= dz) return 0;
  const scaled = (Math.abs(raw) - dz) / (1 - dz);
  // Curva suave: centro macio para não zigue-zaguear, fim firme.
  return Math.sign(raw) * Math.pow(scaled, 1.25);
}
function ps4AnalogPressed(value, wasPressed) {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  // Histerese: liga em 0,18 e só solta abaixo de 0,08, para o pedal
  // não ficar piscando e quebrar a sequência freio -> soltar -> ré.
  return wasPressed ? v >= 0.08 : v >= 0.18;
}
// Lê um retrato do controle (axes/buttons) e devolve comandos do jogo.
// Mapeamento padrão (DualShock/volante comum): eixo 0 direção,
// L2/R2 pedais analógicos, L1/R1 setas, Quadrado buzina,
// Triângulo ignição, Círculo vistas, Options pausa, Share diagnóstico,
// X confirma/acelera, direcional como setas do teclado.
function ps4MapGamepad(snapshot, previous = {}) {
  const axes = Array.isArray(snapshot && snapshot.axes) ? snapshot.axes : [];
  const buttons = Array.isArray(snapshot && snapshot.buttons)
    ? snapshot.buttons : [];
  const btnValue = (i) => {
    const b = buttons[i];
    if (!b) return 0;
    return typeof b === 'number' ? b : (Number(b.value) || (b.pressed ? 1 : 0));
  };
  const btnDown = (i) => btnValue(i) >= 0.5;
  const steerAxis = ps4NormalizeAxis(axes[0], 0.12);
  // Alguns volantes expõem pedais como eixos 1/2 (repouso em +1).
  const axisPedal = (i) => {
    const raw = Number(axes[i]);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(1, (1 - raw) / 2));
  };
  const accelValue = Math.max(btnValue(7), axisPedal(2) > 0.55 ? axisPedal(2) : 0);
  const brakeValue = Math.max(btnValue(6), axisPedal(1) > 0.55 ? axisPedal(1) : 0);
  const state = {
    steerAxis,
    accelValue,
    brakeValue,
    up: ps4AnalogPressed(accelValue, previous.up) || btnDown(12),
    down: ps4AnalogPressed(brakeValue, previous.down) || btnDown(13),
    left: steerAxis <= -0.45 || btnDown(14),
    right: steerAxis >= 0.45 || btnDown(15),
    confirm: btnDown(0),
    view: btnDown(1),
    horn: btnDown(2),
    ignition: btnDown(3),
    signalLeft: btnDown(4),
    signalRight: btnDown(5),
    diagnostic: btnDown(8),
    pause: btnDown(9),
    pressedButtons: buttons
      .map((b, i) => (btnValue(i) >= 0.18 ? i : -1))
      .filter((i) => i >= 0)
  };
  const edges = {};
  for (const key of ['up', 'down', 'left', 'right', 'confirm', 'view',
    'horn', 'ignition', 'signalLeft', 'signalRight', 'diagnostic', 'pause']) {
    edges[key] = Boolean(state[key] && !previous[key]);
  }
  return { state, edges };
}
function ps4NextViewMode(current) {
  const order = ['driver', 'far', 'front', 'overview'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length] || 'far';
}
// PS4_PURE_END
let ps4ModeEnabled = (() => {
  const fromUrl = ps4ModeFromSearch(
    typeof location !== 'undefined' ? location.search : '');
  if (fromUrl !== null) return fromUrl;
  return ps4IsPlayStationBrowser(
    typeof navigator !== 'undefined' ? navigator.userAgent : '');
})();
let ps4SteerAxis = 0;

const ECONOMY_CACHE_PREFIX = 'simulador_bus_cache_v1:';
const ECONOMY_MEMORY_CACHE = new Map();
let economyManualEnabled = (() => {
  try { return localStorage.getItem('simulador_bus_economia_manual') === '1'; }
  catch (e) { return false; }
})();
let economyAutoLowBattery = false;
let economyAutoDataSaver = false;
let economyBatteryWatchStarted = false;
let economyConnectionWatchStarted = false;
let lastRenderedFrameAtMs = 0;
let lastHudSpeedText = '';
let lastHudKmText = '';

// ============================================================
// PAUSA DE VERDADE (principalmente AUTOMÁTICA)
// Se acontecer um evento e o Fagner sair do jogo, trocar de aba,
// minimizar, bloquear a tela ou perder o foco, tudo congela no
// mesmo ponto. Ao voltar, ele toca em "Continuar de onde estava"
// e a viagem retoma sem avançar posição, velocidade nem relógios.
// O botão manual é só apoio discreto.
// ============================================================
function createPauseClockState() {
  return {
    paused: false,
    pausedAtWallMs: null,
    pausedAtPerfMs: null,
    totalPausedWallMs: 0,
    totalPausedPerfMs: 0,
    reason: ''
  };
}
function pauseClockBegin(state, wallMs, perfMs, reason = 'manual') {
  if (!state || state.paused) return false;
  state.paused = true;
  state.pausedAtWallMs = Number(wallMs) || 0;
  state.pausedAtPerfMs = Number(perfMs) || 0;
  state.reason = String(reason || 'manual');
  return true;
}
function pauseClockEnd(state, wallMs, perfMs) {
  if (!state || !state.paused) return null;
  const wallDurationMs = Math.max(0,
    (Number(wallMs) || 0) - (Number(state.pausedAtWallMs) || 0));
  const perfDurationMs = Math.max(0,
    (Number(perfMs) || 0) - (Number(state.pausedAtPerfMs) || 0));
  state.totalPausedWallMs += wallDurationMs;
  state.totalPausedPerfMs += perfDurationMs;
  const result = {
    wallDurationMs,
    perfDurationMs,
    reason: state.reason,
    totalPausedWallMs: state.totalPausedWallMs,
    totalPausedPerfMs: state.totalPausedPerfMs
  };
  state.paused = false;
  state.pausedAtWallMs = null;
  state.pausedAtPerfMs = null;
  state.reason = '';
  return result;
}
function shiftedPauseTimestampMs(value, pausedDurationMs) {
  const timestamp = Number(value);
  const duration = Math.max(0, Number(pausedDurationMs) || 0);
  return Number.isFinite(timestamp) && timestamp > 0
    ? timestamp + duration
    : value;
}
let gamePauseState = createPauseClockState();
let gamePauseAutoBlurIgnoreUntilMs = 0;
function gameIsPaused() {
  return Boolean(gamePauseState && gamePauseState.paused);
}

function economyAutoEnabled() {
  return Boolean(economyAutoLowBattery || economyAutoDataSaver);
}

function economyModeEnabled() {
  // No modo TV/PS4 a economia nasce ligada: o navegador do console é
  // fraco e a TV não precisa de quadro extra para dirigir bem.
  return Boolean(ps4ModeEnabled || economyManualEnabled || economyAutoEnabled());
}

function economyAutoReason() {
  if (economyAutoLowBattery && economyAutoDataSaver) return 'bateria baixa e dados móveis';
  if (economyAutoLowBattery) return 'bateria baixa';
  if (economyAutoDataSaver) return 'dados móveis/economia de dados';
  return '';
}

function economyFrameIntervalMs(state = {}) {
  if (state.hidden) return Infinity;
  // Na Rota inteira preta o mapa de satélite fica coberto: a viagem
  // continua a 30 quadros/s, sem gastar com a vista escondida.
  if (state.economy || state.overview) return 1000 / 30;
  if (state.stopped) return 100;
  // Teto de 60 quadros/s mesmo em telas de 90/120 Hz: dirigir continua
  // suave e o aparelho não desenha quadros que não fazem diferença.
  return 1000 / 60;
}

function shouldRenderEconomyFrame(nowMs, lastMs, state = {}) {
  const interval = economyFrameIntervalMs(state);
  if (!Number.isFinite(interval)) return false;
  return interval === 0 || (nowMs - lastMs) >= interval;
}

function economyCacheKey(kind, value) {
  return `${kind}:${String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

function readEconomyCache(key, maxAgeMs, nowMs = Date.now()) {
  const memory = ECONOMY_MEMORY_CACHE.get(key);
  if (memory && nowMs - memory.savedAt <= maxAgeMs) return memory.value;
  try {
    const raw = localStorage.getItem(ECONOMY_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || nowMs - parsed.savedAt > maxAgeMs) {
      localStorage.removeItem(ECONOMY_CACHE_PREFIX + key);
      return null;
    }
    ECONOMY_MEMORY_CACHE.set(key, parsed);
    return parsed.value;
  } catch (e) {
    return null;
  }
}

function writeEconomyCache(key, value, nowMs = Date.now()) {
  const entry = { savedAt: nowMs, value };
  ECONOMY_MEMORY_CACHE.set(key, entry);
  try {
    const serialized = JSON.stringify(entry);
    // Não estourar o armazenamento do celular com rota gigante.
    if (serialized.length <= 900000) {
      localStorage.setItem(ECONOMY_CACHE_PREFIX + key, serialized);
    }
  } catch (e) {}
  return value;
}

const ECONOMY_INFLIGHT = new Map();

async function cachedEconomyFetchJson(key, maxAgeMs, loader) {
  const cached = readEconomyCache(key, maxAgeMs);
  if (cached !== null && cached !== undefined) return cached;
  // Duas telas pedindo a mesma coisa ao mesmo tempo = uma só consulta.
  if (ECONOMY_INFLIGHT.has(key)) return ECONOMY_INFLIGHT.get(key);
  const promise = (async () => {
    const value = await loader();
    if (value !== null && value !== undefined) writeEconomyCache(key, value);
    return value;
  })();
  ECONOMY_INFLIGHT.set(key, promise);
  try {
    return await promise;
  } finally {
    ECONOMY_INFLIGHT.delete(key);
  }
}

function updateEconomyButton() {
  const btn = document.getElementById('btnToggleEconomyMode');
  if (!btn) return;
  const enabled = economyModeEnabled();
  btn.classList.toggle('fast', enabled);
  btn.textContent = ps4ModeEnabled && !economyManualEnabled && !economyAutoEnabled()
    ? '🔋 Economia: ligada (modo TV/PS4)'
    : (economyAutoEnabled() && !economyManualEnabled
      ? `🔋 Economia: automática (${economyAutoReason()})`
      : `🔋 Economia: ${enabled ? 'ligada' : 'desligada'}`);
  btn.title = enabled
    ? 'Menos quadros, mapa mais leve e consultas reaproveitadas do cache'
    : 'Ligar economia de bateria e internet';
}

function setEconomyManualEnabled(enabled, silent = false) {
  economyManualEnabled = Boolean(enabled);
  try {
    localStorage.setItem('simulador_bus_economia_manual', economyManualEnabled ? '1' : '0');
  } catch (e) {}
  // Se o mapa já existe, baixa a resolução de desenho na hora (e volta
  // ao normal ao desligar, se nenhuma economia automática estiver ativa).
  try {
    if (typeof map !== 'undefined' && map && typeof map.setPixelRatio === 'function') {
      map.setPixelRatio(economyModeEnabled() ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    }
  } catch (e) {}
  updateEconomyButton();
  if (!silent && typeof showAlert === 'function') {
    showAlert(economyModeEnabled()
      ? '🔋 Economia ligada: menos internet e bateria'
      : '🔋 Economia desligada');
  }
}

function startEconomyBatteryWatch() {
  if (economyBatteryWatchStarted || !navigator.getBattery) return;
  economyBatteryWatchStarted = true;
  navigator.getBattery().then((battery) => {
    const sync = () => {
      economyAutoLowBattery = Boolean(battery.level <= 0.25 && !battery.charging);
      updateEconomyButton();
    };
    battery.addEventListener?.('levelchange', sync);
    battery.addEventListener?.('chargingchange', sync);
    sync();
  }).catch(() => {});
}
startEconomyBatteryWatch();

function startEconomyConnectionWatch() {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (economyConnectionWatchStarted || !connection) return;
  economyConnectionWatchStarted = true;
  const sync = () => {
    const effectiveType = String(connection.effectiveType || '').toLowerCase();
    const type = String(connection.type || '').toLowerCase();
    economyAutoDataSaver = Boolean(
      connection.saveData ||
      type === 'cellular' ||
      effectiveType === 'slow-2g' ||
      effectiveType === '2g' ||
      effectiveType === '3g'
    );
    updateEconomyButton();
  };
  connection.addEventListener?.('change', sync);
  sync();
}
startEconomyConnectionWatch();

const cssStyles = `
  * {
    box-sizing: border-box !important;
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    user-select: none !important;
    -webkit-user-select: none !important;
  }

  html, body {
    width: 100vw;
    height: 100vh;
    overflow: hidden !important;
    background-color: #0f172a;
    touch-action: none;
    position: fixed;
    top: 0;
    left: 0;
  }

  #map {
    width: 100%;
    height: 100%;
    position: absolute;
    top: 0;
    left: 0;
    z-index: 1;
    transition: filter 0.45s ease;
  }

  #map.night-mode-map {
    filter: brightness(0.42) contrast(1.22) saturate(0.72);
  }

  .night-tint-overlay {
    position: fixed;
    inset: 0;
    z-index: 2;
    pointer-events: none;
    background: radial-gradient(circle at 50% 48%, rgba(15, 23, 42, 0.08) 28%, rgba(2, 6, 23, 0.42) 100%);
    opacity: 0;
    transition: opacity 0.45s ease;
  }

  .night-tint-overlay.active {
    opacity: 1;
  }

  /* Horário real só no Modo Livre: a luz muda sem baixar nada novo. */
  #map.free-time-madrugada { filter: brightness(0.34) contrast(1.24) saturate(0.62); }
  #map.free-time-amanhecer { filter: brightness(0.72) contrast(1.08) saturate(1.08) sepia(0.18); }
  #map.free-time-entardecer { filter: brightness(0.68) contrast(1.1) saturate(1.14) sepia(0.28); }
  #map.free-time-noite { filter: brightness(0.42) contrast(1.22) saturate(0.72); }
  .night-tint-overlay.free-time-madrugada {
    background: radial-gradient(circle at 50% 48%, rgba(30,41,82,.08) 24%, rgba(2,6,23,.58) 100%);
  }
  .night-tint-overlay.free-time-amanhecer {
    background: linear-gradient(to bottom, rgba(251,146,60,.2), rgba(254,215,170,.04) 48%, rgba(15,23,42,.16));
  }
  .night-tint-overlay.free-time-entardecer {
    background: linear-gradient(to bottom, rgba(249,115,22,.24), rgba(219,39,119,.08) 52%, rgba(15,23,42,.24));
  }
  body.free-headlights-on .driver-headlight-cone.active { display:block; }
  body.free-headlights-on .bus-headlight-beam { opacity:1; }

  #simuladorClimaCanvas {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    z-index: 3;
    pointer-events: none;
  }

  .next-stop-banner {
    position: fixed !important;
    top: 168px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 9999993 !important;
    display: none;
    align-items: center;
    gap: 8px;
    background: rgba(15, 23, 42, 0.94);
    border: 1.5px solid #38bdf8;
    color: #ffffff;
    padding: 5px 12px;
    border-radius: 14px;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.55);
    pointer-events: none;
    max-width: 92vw;
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .next-stop-banner span.stop-dist {
    color: #fbbf24;
    font-family: monospace;
  }

  @media (max-width: 640px) {
    .next-stop-banner {
      top: 118px !important;
      font-size: 0.68rem;
      padding: 4px 10px;
    }
  }

  .road-event-banner {
    position: fixed !important;
    top: 212px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 9999994 !important;
    display: none;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    background: rgba(15, 23, 42, 0.94);
    border: 1.5px solid #ef4444;
    color: #ffffff;
    padding: 6px 14px;
    border-radius: 14px;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.6);
    pointer-events: none;
    max-width: 92vw;
    text-align: center;
  }

  .road-event-title {
    font-size: 0.78rem;
    font-weight: 800;
    color: #fca5a5;
    white-space: nowrap;
  }

  .road-event-sub {
    font-size: 0.68rem;
    color: #e2e8f0;
    white-space: nowrap;
  }

  @media (max-width: 640px) {
    .road-event-banner {
      top: 86px !important;
      padding: 5px 11px;
    }

    .road-event-title {
      font-size: 0.72rem;
    }

    .road-event-sub {
      font-size: 0.63rem;
    }
  }

  .cockpit-pov-overlay {
    position: fixed;
    inset: 0;
    z-index: 999990;
    pointer-events: none;
    display: none;
    overflow: hidden;
  }

  .cockpit-pov-overlay.active {
    display: block;
  }

  .pov-motion-vignette {
    position: absolute;
    inset: 0;
    background: radial-gradient(circle at 50% 42%, rgba(255,255,255,0.02) 42%, rgba(2, 6, 23, 0.46) 100%);
  }

  .pov-visor-top {
    position: absolute;
    top: 0;
    left: 14%;
    right: 14%;
    height: 8%;
    background: linear-gradient(180deg, #090d16 0%, #1e293b 88%, #0f172a 100%);
    border-bottom: 2px solid #334155;
    border-radius: 0 0 12px 12px;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.55);
  }

  .pov-pillar-left {
    position: absolute;
    top: 0;
    left: 0;
    width: 7%;
    height: 75%;
    background: linear-gradient(90deg, #090d16 0%, #1e293b 82%, #0f172a 100%);
    clip-path: polygon(0 0, 100% 0, 56% 100%, 0 100%);
    box-shadow: 6px 0 18px rgba(0, 0, 0, 0.65);
  }

  .pov-pillar-right {
    position: absolute;
    top: 0;
    right: 0;
    width: 7%;
    height: 75%;
    background: linear-gradient(270deg, #090d16 0%, #1e293b 82%, #0f172a 100%);
    clip-path: polygon(0 0, 100% 0, 100% 100%, 44% 100%);
    box-shadow: -6px 0 18px rgba(0, 0, 0, 0.65);
  }

  .pov-dashboard {
    position: absolute;
    left: -2%;
    right: -2%;
    bottom: 0;
    height: 16%;
    background: linear-gradient(180deg, #1e293b 0%, #0f172a 65%, #020617 100%);
    border-top: 2px solid #334155;
    box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.75);
  }

  .gearbox-widget {
    display: none !important;
  }

  .btn-horn {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: 1.5px solid rgba(251, 191, 36, 0.85);
    background: rgba(15, 23, 42, 0.82);
    color: #ffffff;
    font-size: 15px;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    z-index: 3;
    cursor: pointer;
    touch-action: manipulation;
  }

  .btn-horn:active {
    transform: translate(-50%, -50%) scale(0.92);
  }


  .bus-letreiro-sign {
    background: #0b1220;
    color: #fbbf24;
    font-family: monospace;
    font-weight: 800;
    font-size: 13px;
    letter-spacing: 0.04em;
    padding: 3px 8px;
    border: 1.5px solid #f59e0b;
    border-radius: 4px;
    white-space: nowrap;
    box-shadow: 0 3px 8px rgba(0, 0, 0, 0.7);
    pointer-events: none;
  }

  .free-mode-controls .btn-horn {
    position: static;
    transform: none;
    align-self: center;
  }

  .free-mode-controls .btn-horn:active {
    transform: scale(0.92);
  }

  .setup-modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(15, 23, 42, 0.95);
    z-index: 999999;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .setup-card {
    background: #1e293b;
    border: 1px solid #38bdf8;
    border-radius: 16px;
    padding: 20px;
    width: 100%;
    max-width: 440px;
    max-height: 92vh;
    overflow-y: auto;
    color: #ffffff;
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
  }

  .setup-card h2 {
    color: #f59e0b;
    font-size: 1.3rem;
    margin-bottom: 14px;
    text-align: center;
  }

  .mode-selection-box {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .btn-mode-select {
    width: 100%;
    padding: 16px;
    background: #334155;
    border: 2px solid #38bdf8;
    border-radius: 12px;
    color: #ffffff;
    font-size: 1.1rem;
    font-weight: bold;
    cursor: pointer;
    text-align: center;
  }

  .btn-mode-select:active {
    background: #38bdf8;
    color: #0f172a;
  }

  .form-group {
    margin-bottom: 12px;
  }

  .form-group label {
    display: block;
    font-size: 0.85rem;
    color: #94a3b8;
    margin-bottom: 5px;
  }

  .form-group select, .form-group input {
    width: 100%;
    padding: 9px 12px;
    border-radius: 8px;
    background: #0f172a;
    border: 1px solid #334155;
    color: #ffffff;
    font-size: 0.88rem;
  }


  .schedule-panel { margin: 4px 0 12px; padding: 10px; border: 1px solid #155e75; border-radius: 10px; background: rgba(8,47,73,.55); color:#e0f2fe; font-size:.82rem; line-height:1.45; }
  .schedule-panel h3 { color:#7dd3fc; font-size:.95rem; margin-bottom:6px; }
  .schedule-panel label { display:block; color:#bae6fd; margin-top:7px; font-size:.78rem; }
  .schedule-panel select { width:100%; padding:8px; border-radius:7px; background:#0f172a; border:1px solid #334155; color:#fff; }
  .schedule-next { color:#fef08a; font-weight:700; margin-top:7px; }
  .schedule-panel details { margin-top:8px; }
  .schedule-panel summary { cursor:pointer; color:#7dd3fc; font-weight:700; }
  .schedule-times { display:flex; flex-wrap:wrap; gap:4px; margin:6px 0; }
  .schedule-times span { background:#0f172a; border:1px solid #164e63; border-radius:5px; padding:2px 5px; font-family:monospace; }
  .schedule-route { color:#e2e8f0; margin:6px 0; }
  .schedule-source { color:#94a3b8; font-size:.72rem; margin-top:7px; }
  .schedule-hud { color:#fef08a; font-weight:700; }

  .free-color-preview { display:flex; align-items:center; gap:9px; margin-top:7px; color:#cbd5e1; font-size:.82rem; }
  .free-color-swatch { width:52px; height:24px; flex:0 0 52px; border:2px solid rgba(255,255,255,.75); border-radius:7px; box-shadow:inset 0 -7px 0 rgba(255,255,255,.9), 0 2px 7px rgba(0,0,0,.45); }
  .free-saved-routes { margin:4px 0 14px; padding:11px; border:1px solid #155e75; border-radius:11px; background:rgba(8,47,73,.48); }
  .free-saved-routes h3 { color:#7dd3fc; font-size:.95rem; margin:0 0 4px; }
  .free-saved-routes p { color:#bae6fd; font-size:.8rem; line-height:1.4; margin:0 0 9px; }
  .free-saved-routes input { width:100%; padding:9px 12px; border-radius:8px; background:#0f172a; border:1px solid #334155; color:#fff; font-size:.88rem; }
  .btn-save-free-route { width:100%; margin-top:8px; padding:10px; border:0; border-radius:8px; background:#0284c7; color:#fff; font-weight:800; cursor:pointer; }
  .free-saved-route-feedback { min-height:1.2em; margin-top:7px; color:#fef08a; font-size:.8rem; line-height:1.35; }
  .free-saved-route-list { display:flex; flex-direction:column; gap:7px; margin-top:8px; }
  .free-saved-route-item { display:flex; align-items:center; gap:7px; padding:8px; border:1px solid rgba(56,189,248,.35); border-radius:9px; background:rgba(15,23,42,.72); }
  .free-saved-route-text { flex:1; min-width:0; }
  .free-saved-route-name { color:#fff; font-weight:800; font-size:.86rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .free-saved-route-detail { color:#94a3b8; font-size:.74rem; line-height:1.35; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .btn-load-free-route, .btn-delete-free-route { border:0; border-radius:7px; padding:7px 9px; font-weight:800; cursor:pointer; }
  .btn-load-free-route { background:#10b981; color:#fff; }
  .btn-delete-free-route { background:#334155; color:#fecaca; }
  .free-saved-route-empty { color:#94a3b8; font-size:.8rem; }
  .free-trip-summary-actions { display:flex; flex-direction:column; gap:8px; }
  .btn-free-summary-continue { width:100%; padding:13px; border:0; border-radius:10px; background:#0284c7; color:#fff; font-weight:800; font-size:1rem; cursor:pointer; }

  .btn-start-sim {
    width: 100%;
    padding: 12px;
    background: #10b981;
    border: none;
    border-radius: 8px;
    color: #ffffff;
    font-weight: bold;
    font-size: 1rem;
    cursor: pointer;
    margin-top: 6px;
  }

  .btn-back-menu {
    width: 100%;
    padding: 10px;
    background: #64748b;
    border: none;
    border-radius: 8px;
    color: #ffffff;
    font-weight: bold;
    font-size: 0.85rem;
    cursor: pointer;
    margin-top: 8px;
  }

  .map-instruction-banner {
    position: absolute !important;
    top: 15px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 9999999 !important;
    background: rgba(245, 158, 11, 0.98) !important;
    color: #0f172a !important;
    padding: 10px 18px !important;
    border-radius: 20px !important;
    font-weight: bold !important;
    font-size: 0.85rem !important;
    box-shadow: 0 4px 15px rgba(0, 0, 0, 0.6) !important;
    border: 2px solid #ffffff !important;
    text-align: center !important;
    max-width: 90vw !important;
  }

  .mobile-top-bar {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(15, 23, 42, 0.92);
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 20px;
    padding: 6px 12px;
    display: none;
    align-items: center;
    gap: 8px;
    z-index: 999999;
    color: #ffffff;
    font-size: 0.75rem;
    box-shadow: 0 4px 14px rgba(0,0,0,0.45);
    white-space: nowrap;
    max-width: calc(100vw - 12px);
    overflow-x: auto;
  }

  .btn-toggle-hud {
    background: #3b82f6;
    border: none;
    color: #ffffff;
    padding: 4px 8px;
    border-radius: 10px;
    font-size: 0.68rem;
    font-weight: bold;
    cursor: pointer;
    flex-shrink: 0;
  }

  .btn-camera-view {
    background: #0f766e;
    border: 1px solid #2dd4bf;
    color: #ffffff;
    padding: 4px 8px;
    border-radius: 10px;
    font-size: 0.68rem;
    font-weight: bold;
    cursor: pointer;
    flex-shrink: 0;
  }

  .btn-camera-view.cabine-on {
    background: #f59e0b;
    border-color: #fbbf24;
    color: #0f172a;
  }

  .btn-time-cycle {
    background: #1e293b;
    border: 1px solid #fbbf24;
    color: #fde047;
    padding: 4px 8px;
    border-radius: 10px;
    font-size: 0.68rem;
    font-weight: bold;
    cursor: pointer;
    flex-shrink: 0;
  }

  .btn-time-cycle.night-on {
    background: #312e81;
    border-color: #818cf8;
    color: #e0e7ff;
  }

  .btn-weather-cycle {
    background: #0f172a;
    border: 1px solid #38bdf8;
    color: #7dd3fc;
    padding: 4px 8px;
    border-radius: 10px;
    font-size: 0.68rem;
    font-weight: bold;
    cursor: pointer;
    flex-shrink: 0;
  }

  .btn-pause-game {
    position: fixed;
    top: 62px;
    left: 10px;
    z-index: 9999998;
    display: none;
    align-items: center;
    gap: 5px;
    padding: 7px 11px;
    border-radius: 999px;
    border: 1px solid rgba(251, 191, 36, 0.75);
    background: rgba(15, 23, 42, 0.88);
    color: #fef3c7;
    font-size: 0.74rem;
    font-weight: 800;
    box-shadow: 0 5px 16px rgba(0,0,0,0.45);
    cursor: pointer;
    touch-action: manipulation;
  }
  .btn-pause-game.visible { display: inline-flex; }
  .btn-pause-game:active { transform: scale(0.96); }

  .game-pause-overlay {
    position: fixed;
    inset: 0;
    z-index: 100000000;
    display: none;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(2, 6, 23, 0.72);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
  }
  .game-pause-overlay.visible { display: flex; }
  .game-pause-card {
    width: min(92vw, 390px);
    padding: 26px 22px 22px;
    border-radius: 24px;
    border: 1.5px solid rgba(125, 211, 252, 0.55);
    background: linear-gradient(180deg, rgba(16,35,63,0.98), rgba(7,17,34,0.98));
    color: #ffffff;
    text-align: center;
    box-shadow: 0 22px 55px rgba(0,0,0,0.65);
  }
  .game-pause-icon { font-size: 2.5rem; line-height: 1; margin-bottom: 10px; }
  .game-pause-card h2 { font-size: 1.45rem; margin: 0 0 8px; }
  .game-pause-card p {
    color: #cbd5e1;
    font-size: 0.94rem;
    line-height: 1.45;
    margin: 0 0 18px;
  }
  .btn-resume-game {
    width: 100%;
    min-height: 56px;
    padding: 14px 16px;
    border: 0;
    border-radius: 16px;
    background: linear-gradient(180deg, #12c98d, #0a9d6e);
    color: #ffffff;
    font-size: 1.02rem;
    font-weight: 900;
    box-shadow: 0 12px 26px rgba(16,185,129,0.35);
    cursor: pointer;
    touch-action: manipulation;
  }
  .btn-resume-game:active { transform: scale(0.98); }
  body.game-paused * { animation-play-state: paused !important; }
  body.game-paused .game-pause-overlay,
  body.game-paused .game-pause-overlay * { animation-play-state: running !important; }

  .gps-turn-banner {
    position: fixed !important;
    top: 126px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 9999995 !important;
    display: none;
    align-items: center;
    gap: 10px;
    background: rgba(15, 23, 42, 0.95);
    border: 2px solid #fbbf24;
    color: #ffffff;
    padding: 7px 14px;
    border-radius: 16px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.65);
    pointer-events: none;
    max-width: 92vw;
    white-space: nowrap;
  }

  .gps-turn-banner.urgent {
    border-color: #10b981;
    background: rgba(6, 78, 59, 0.95);
  }

  .gps-turn-icon {
    font-size: 1.25rem;
    line-height: 1;
    color: #fbbf24;
    font-weight: 900;
  }

  .gps-turn-banner.urgent .gps-turn-icon {
    color: #34d399;
  }

  .gps-turn-text-group {
    display: flex;
    flex-direction: column;
    line-height: 1.15;
  }

  .gps-turn-action {
    font-size: 0.82rem;
    font-weight: 800;
    color: #fef08a;
  }

  .gps-turn-banner.urgent .gps-turn-action {
    color: #a7f3d0;
  }

  .gps-turn-dist {
    font-size: 0.7rem;
    font-family: monospace;
    color: #38bdf8;
    font-weight: 700;
  }

  .hud {
    position: absolute !important;
    top: 88px !important;
    left: 12px !important;
    z-index: 999999 !important;
    background: rgba(15, 23, 42, 0.94) !important;
    color: #ffffff !important;
    padding: 12px !important;
    border-radius: 12px !important;
    border: 1px solid rgba(255, 255, 255, 0.25) !important;
    width: 260px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 230px);
    overflow-y: auto;
    display: none;
    box-shadow: 0 10px 25px rgba(0,0,0,0.5);
  }

  .hud.mobile-visible {
    display: block !important;
  }

  .hud h2 {
    font-size: 0.95rem;
    margin-bottom: 6px;
    text-align: center;
    color: #f59e0b;
  }

  .line-badge {
    background: rgba(30, 41, 59, 0.8);
    border: 1px solid #38bdf8;
    color: #38bdf8;
    padding: 6px 10px;
    border-radius: 6px;
    font-weight: bold;
    font-size: 0.8rem;
    text-align: center;
    margin-bottom: 8px;
  }

  .trip-info-box {
    padding: 8px 10px;
    background: rgba(15, 23, 42, 0.6);
    border: 1px solid rgba(51, 65, 85, 0.8);
    border-radius: 8px;
    font-size: 0.8rem;
    margin-bottom: 8px;
  }

  .trip-km-row {
    display: flex;
    justify-content: space-between;
    color: #cbd5e1;
    margin-bottom: 4px;
  }

  .trip-km-val {
    font-weight: bold;
    color: #38bdf8;
  }

  .trip-timer-val {
    font-weight: bold;
    color: #10b981;
    font-family: monospace;
    font-size: 0.95rem;
  }

  .trip-status-badge {
    width: 100%;
    padding: 8px;
    border-radius: 8px;
    font-weight: bold;
    font-size: 0.85rem;
    text-align: center;
    margin-bottom: 8px;
  }

  .trip-status-badge.running {
    background: rgba(16, 185, 129, 0.85);
    color: #ffffff;
  }

  .trip-status-badge.stopped {
    background: rgba(239, 68, 68, 0.85);
    color: #ffffff;
  }

  .btn-trip-toggle {
    width: 100%;
    padding: 10px;
    border-radius: 8px;
    font-weight: bold;
    font-size: 0.85rem;
    cursor: pointer;
    border: none;
    margin-bottom: 8px;
    color: #ffffff;
    transition: 0.2s;
  }

  .btn-trip-toggle.start {
    background: #10b981;
  }

  .btn-trip-toggle.stop {
    background: #f59e0b;
    color: #0f172a;
  }

  .zoom-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }

  .btn-zoom {
    flex: 1;
    padding: 6px;
    font-size: 0.75rem;
    font-weight: bold;
    color: #ffffff;
    background: rgba(59, 130, 246, 0.8);
    border: 1px solid #60a5fa;
    border-radius: 6px;
    cursor: pointer;
  }

  .btn-zoom.active {
    background: #f59e0b !important;
    border-color: #fbbf24 !important;
    color: #0f172a;
  }

  .btn-pace-toggle {
    width: 100%;
    padding: 7px;
    margin-top: 8px;
    background: rgba(14, 116, 144, 0.85);
    border: 1px solid #22d3ee;
    border-radius: 6px;
    color: #ffffff;
    font-weight: bold;
    font-size: 0.78rem;
    cursor: pointer;
    text-align: center;
  }

  .btn-pace-toggle.fast {
    background: #d97706;
    border-color: #fbbf24;
    color: #0f172a;
  }

  .hud-extra-row {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }

  .btn-hud-sub {
    flex: 1;
    padding: 7px 6px;
    background: #334155;
    border: 1px solid #64748b;
    border-radius: 6px;
    color: #ffffff;
    font-weight: bold;
    font-size: 0.72rem;
    cursor: pointer;
    text-align: center;
  }

  .btn-hud-sub.active-on {
    background: #059669;
    border-color: #34d399;
  }

  .btn-exit-game {
    width: 100%;
    padding: 8px;
    margin-top: 8px;
    background: rgba(220, 38, 38, 0.85);
    border: 1px solid #f87171;
    border-radius: 6px;
    color: #ffffff;
    font-weight: bold;
    font-size: 0.8rem;
    cursor: pointer;
    text-align: center;
  }

  .speedometer-container {
    position: absolute !important;
    top: 88px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 999999 !important;
    background: rgba(10, 15, 25, 0.9) !important;
    color: #38bdf8 !important;
    padding: 6px 18px !important;
    border-radius: 20px !important;
    font-size: 1.35rem !important;
    font-weight: 800 !important;
    border: 2px solid #38bdf8 !important;
    display: flex;
    align-items: baseline;
    gap: 6px;
    pointer-events: none;
    box-shadow: 0 4px 15px rgba(0,0,0,0.6);
  }

  .speed-unit {
    font-size: 0.8rem;
    font-weight: 600;
    color: #94a3b8;
  }

  .free-cruise-indicator {
    display: none;
    align-items: center;
    gap: 3px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(14, 116, 144, 0.92);
    color: #ecfeff;
    border: 1px solid rgba(103, 232, 249, 0.9);
    font-size: 0.72rem;
    font-weight: 800;
    line-height: 1.25;
    white-space: nowrap;
  }
  .free-cruise-indicator.visible { display: inline-flex; }
  .free-cruise-indicator.suspended {
    background: rgba(120, 53, 15, 0.92);
    border-color: rgba(251, 191, 36, 0.95);
    color: #fffbeb;
  }

  .road-arrow-marker {
    width: 34px;
    height: 34px;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none !important;
    z-index: 9999990 !important;
    filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.9));
  }

  .road-arrow-marker.off-radius-arrow .road-arrow-circle {
    background: rgba(69, 10, 10, 0.92);
    border-color: #ef4444;
    box-shadow: 0 0 12px rgba(239, 68, 68, 0.8);
  }

  .road-arrow-marker.off-radius-arrow .road-arrow-path {
    fill: #fca5a5;
  }

  .road-arrow-marker.turn-arrow .road-arrow-circle {
    background: rgba(15, 23, 42, 0.95);
    border-color: #fbbf24;
    box-shadow: 0 0 12px rgba(251, 191, 36, 0.88);
  }

  .road-arrow-marker.turn-arrow .road-arrow-path {
    fill: #fbbf24;
  }

  .road-arrow-svg {
    width: 30px;
    height: 30px;
    display: block;
  }

  .free-gps-banner {
    position: fixed;
    left: 50%;
    top: 64px;
    transform: translateX(-50%);
    z-index: 999999;
    display: flex;
    align-items: center;
    gap: 10px;
    background: rgba(15, 23, 42, 0.92);
    border: 1.5px solid rgba(56, 189, 248, 0.65);
    border-radius: 14px;
    padding: 8px 14px;
    color: #f8fafc;
    pointer-events: none;
    box-shadow: 0 4px 15px rgba(0,0,0,0.6);
    max-width: 92vw;
  }
  .free-gps-banner.advance {
    border-color: rgba(251, 191, 36, 0.9);
    box-shadow: 0 4px 18px rgba(251, 191, 36, 0.35);
  }
  .free-gps-banner.urgent {
    background: rgba(69, 26, 3, 0.96);
    border-color: #fbbf24;
    box-shadow: 0 4px 22px rgba(251, 191, 36, 0.55);
  }
  .free-gps-banner.urgent .free-gps-icon { font-size: 1.9rem; }
  .free-gps-banner.urgent .free-gps-action { font-size: 1.08rem; }
  .free-gps-icon { font-size: 1.5rem; }
  .free-gps-text-group { display: flex; flex-direction: column; line-height: 1.25; }
  .free-gps-action { font-weight: 800; font-size: 0.95rem; white-space: nowrap; }
  .free-gps-dist { font-size: 0.8rem; color: #7dd3fc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 70vw; }
  .free-gps-turn-arrow-marker {
    width: 48px; height: 48px; border-radius: 50%; pointer-events: none !important;
    background: rgba(15, 23, 42, 0.94); border: 3px solid #fbbf24; color: #fde68a;
    display: flex; align-items: center; justify-content: center;
    font-size: 1.75rem; font-weight: 900; line-height: 1;
    box-shadow: 0 3px 14px rgba(0,0,0,0.75), 0 0 16px rgba(251,191,36,0.65);
  }
  .free-gps-stop-marker {
    width: 26px; height: 26px; border-radius: 50%;
    background: #f59e0b; border: 2px solid #ffffff; color: #1e293b;
    font-weight: 800; font-size: 0.85rem;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 2px 6px rgba(0,0,0,0.6); pointer-events: none;
  }
  .free-gps-jam-marker { font-size: 20px; pointer-events: none; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.8)); }
  .free-gps-arrow-marker {
    width: 26px; height: 26px; pointer-events: none !important;
    opacity: 0.82; filter: drop-shadow(0 1px 3px rgba(0,0,0,0.75));
  }
  .free-gps-arrow-svg { width: 26px; height: 26px; display: block; }
  body.touch-device.free-mode-active .bus-marker-img {
    width: 34px !important; height: 159px !important;
  }
  .free-gps-stop-row { display: flex; gap: 6px; margin-bottom: 6px; }
  .free-gps-stop-row input { flex: 1; }
  .btn-remove-stop, .btn-add-stop {
    border: 1px solid rgba(56,189,248,0.6); background: rgba(15,23,42,0.85);
    color: #e2e8f0; border-radius: 8px; padding: 6px 10px; cursor: pointer; font-weight: 700;
  }
  .btn-add-stop { width: 100%; margin-bottom: 10px; }
  .free-place-anchor, .initial-field-anchor { position: relative; }
  .free-place-suggestions {
    position: absolute; left: 0; right: 0; top: calc(100% + 4px); z-index: 60;
    background: #0f172a; border: 1px solid rgba(56,189,248,0.65); border-radius: 10px;
    box-shadow: 0 10px 24px rgba(0,0,0,0.55); overflow: hidden; display: none;
    max-height: 240px; overflow-y: auto; -webkit-overflow-scrolling: touch;
  }
  .free-gps-stop-row .free-place-suggestions { right: 44px; }
  .free-place-suggestion {
    display: block; width: 100%; text-align: left; background: transparent; border: 0;
    border-bottom: 1px solid rgba(51,65,85,0.7); color: #e2e8f0; cursor: pointer;
    padding: 10px 12px; font-size: 0.85rem; line-height: 1.35;
  }
  .free-place-suggestion:last-child { border-bottom: 0; }
  .free-place-suggestion:active { background: rgba(56,189,248,0.25); }
  .free-place-suggestion small { display: block; color: #94a3b8; font-size: 0.75rem; }
  .free-place-clear {
    position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
    width: 30px; height: 30px; border: 0; border-radius: 50%; cursor: pointer;
    background: rgba(51,65,85,0.9); color: #f8fafc; font-size: 1rem; font-weight: 800;
    display: none; align-items: center; justify-content: center; z-index: 5;
  }
  .free-place-clear.visible { display: flex; }
  .free-gps-stop-row .free-place-clear { right: 50px; }
  .free-place-anchor input, .initial-field-anchor input { padding-right: 42px !important; }
  .initial-field-anchor .free-place-clear { top: auto; bottom: 5px; transform: none; }
  .free-passenger-point {
    width: 30px; height: 30px; border-radius: 7px; background: #2563eb;
    border: 2.5px solid #fff; color: #fff; font-weight: 900; font-size: 1rem;
    display: flex; align-items: center; justify-content: center; position: relative;
    box-shadow: 0 3px 8px rgba(0,0,0,.65); pointer-events: none;
  }
  .free-passenger-point.skip {
    width: 24px; height: 24px; background: rgba(100,116,139,.82);
    font-size: .82rem; opacity: .72; box-shadow: 0 2px 5px rgba(0,0,0,.5);
  }
  .free-passenger-point.skip small { display: none; }
  .free-passenger-point small {
    position: absolute; right: -9px; top: -9px; min-width: 19px; height: 19px;
    padding: 0 4px; border-radius: 999px; background: #f59e0b; color: #111827;
    font-size: .68rem; display: flex; align-items: center; justify-content: center;
  }
  .free-stop-dwell-banner {
    position: fixed; left: 50%; top: 174px; transform: translateX(-50%);
    z-index: 1000000; display: none; background: rgba(15,23,42,.95);
    border: 2px solid #f59e0b; color: #fff; border-radius: 14px;
    padding: 9px 15px; font-weight: 800; text-align: center; pointer-events: none;
    box-shadow: 0 5px 18px rgba(0,0,0,.65); max-width: 92vw;
  }
  .free-passenger-hud {
    /* Alinhado com o painel GPS (centrado no topo), um pouco mais embaixo. */
    position: fixed; left: 50%; top: 126px; transform: translateX(-50%);
    z-index: 999998; display: none; white-space: nowrap;
    background: rgba(15,23,42,.92); border: 1.5px solid #38bdf8; color: #fff;
    border-radius: 12px; padding: 7px 11px; font-weight: 800; pointer-events: none;
  }
  .free-people-anim {
    position: fixed; left: 50%; bottom: 24%; transform: translateX(-50%);
    z-index: 1000001; display: none; gap: 5px; pointer-events: none;
    filter: drop-shadow(0 3px 4px rgba(0,0,0,.7));
  }
  .free-person { font-size: 30px; animation: freePersonBoard 1.15s ease-in-out infinite alternate; }
  .free-person.out { animation-name: freePersonAlight; }
  @keyframes freePersonBoard {
    from { transform: translate(-42px, 18px) scale(.82); opacity: .35; }
    to { transform: translate(24px, -8px) scale(1); opacity: 1; }
  }
  @keyframes freePersonAlight {
    from { transform: translate(24px, -8px) scale(1); opacity: 1; }
    to { transform: translate(-46px, 20px) scale(.82); opacity: .35; }
  }
  .driver-headlight-cone {
    position: fixed; left: 50%; bottom: 8%; width: min(78vw, 720px); height: 58vh;
    transform: translateX(-50%); z-index: 4; pointer-events: none; display: none;
    background: radial-gradient(ellipse at 50% 100%, rgba(254,249,195,.52) 0%, rgba(254,240,138,.24) 42%, rgba(254,240,138,0) 74%);
    clip-path: polygon(38% 100%, 62% 100%, 100% 0, 0 0); mix-blend-mode: screen;
  }
  body.night-mode-active .driver-headlight-cone.active { display: block; }

  .side-minimap-box {
    position: fixed !important;
    right: 12px !important;
    top: 50% !important;
    transform: translateY(-50%) !important;
    z-index: 999999 !important;
    width: 170px;
    background: rgba(15, 23, 42, 0.95);
    border: 1.5px solid rgba(56, 189, 248, 0.65);
    border-radius: 14px;
    padding: 8px;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.6);
    pointer-events: none;
    display: none;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  .side-minimap-box.out-of-radius {
    border-color: #ef4444;
  }

  .side-minimap-header {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 0.68rem;
    font-weight: 700;
    color: #e2e8f0;
    line-height: 1.25;
  }

  .radar-row-line {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }

  .radar-label-atual {
    color: #38bdf8;
    font-size: 0.65rem;
  }

  .radar-val-atual {
    color: #7dd3fc;
    font-family: monospace;
    font-size: 0.7rem;
  }

  .radar-label-proximo {
    color: #fbbf24;
    font-size: 0.66rem;
  }

  .radar-val-proximo {
    color: #fde047;
    font-family: monospace;
    font-size: 0.72rem;
  }

  .side-minimap-canvas {
    width: 142px;
    height: 142px;
    border-radius: 10px;
    background: rgba(2, 6, 23, 0.94);
    border: 1px solid rgba(148, 163, 184, 0.25);
    display: block;
  }

  .side-minimap-footer {
    width: 100%;
    font-size: 0.67rem;
    color: #e2e8f0;
    text-align: center;
    font-family: monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Rota inteira esquemática restaurada: tela preta, só o desenho da
     via e os ônibus como ícones. Nada de satélite nem de tiles aqui. */
  .route-map-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000002;
    display: none;
    align-items: center;
    justify-content: center;
    background: #000000;
    padding: max(10px, env(safe-area-inset-top, 0px)) 10px max(10px, env(safe-area-inset-bottom, 0px));
    box-sizing: border-box;
  }
  .route-map-card {
    background: #020617;
    border: 1.5px solid rgba(56, 189, 248, 0.65);
    border-radius: 16px;
    padding: 12px;
    width: min(96vw, 640px);
    max-height: 96vh;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.8);
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-sizing: border-box;
  }
  .route-map-title {
    color: #e2e8f0;
    font-size: 1rem;
    font-weight: 800;
    text-align: center;
  }
  .route-map-canvas {
    width: 100%;
    height: min(68vh, 560px);
    min-height: 300px;
    border-radius: 12px;
    background: #000000;
    border: 1px solid rgba(148, 163, 184, 0.3);
    display: block;
  }
  .route-map-legend {
    color: #cbd5e1;
    font-size: 0.74rem;
    text-align: center;
    line-height: 1.5;
  }
  .route-map-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .route-map-actions button {
    flex: 1 1 30%;
    pointer-events: auto;
    padding: 11px 8px;
    border-radius: 10px;
    border: 1px solid rgba(125, 211, 252, 0.75);
    background: #0c4a6e;
    color: #ffffff;
    font-size: 0.86rem;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
  }
  .route-map-actions button:active { background: #075985; }
  .route-map-actions .btn-route-map-close {
    border-color: rgba(248, 113, 113, 0.8);
    background: rgba(153, 27, 27, 0.95);
  }
  @media (max-height: 540px) and (orientation: landscape) {
    .route-map-card { width: min(96vw, 760px); padding: 8px; }
    .route-map-canvas { height: min(62vh, 420px); min-height: 220px; }
  }

  /* Vista de frente: câmera à frente do ônibus olhando para ele.
     O mapa continua atrás (rua real), o desenho frontal detalhado
     fica no centro e os controles seguem clicáveis nas laterais. */
  .front-view-overlay {
    position: fixed;
    inset: 0;
    z-index: 999998;
    display: none;
    pointer-events: none;
    background: linear-gradient(to bottom,
      rgba(2, 6, 23, 0.28), transparent 34%,
      transparent 60%, rgba(15, 23, 42, 0.62) 100%);
  }
  .front-view-actions {
    position: absolute;
    top: max(10px, env(safe-area-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    gap: 8px;
    align-items: center;
    pointer-events: none;
    max-width: 96vw;
  }
  .front-view-title {
    background: rgba(2, 6, 23, 0.82);
    border: 1px solid rgba(125, 211, 252, 0.65);
    color: #e2e8f0;
    border-radius: 999px;
    padding: 8px 14px;
    font-size: 0.86rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .front-view-actions button {
    pointer-events: auto;
    padding: 9px 12px;
    border-radius: 999px;
    border: 1px solid rgba(125, 211, 252, 0.75);
    background: rgba(12, 74, 110, 0.94);
    color: #ffffff;
    font-size: 0.84rem;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
    white-space: nowrap;
  }
  .front-view-bus {
    position: absolute;
    left: 50%;
    bottom: max(4vh, env(safe-area-inset-bottom, 0px));
    width: min(74vw, 520px);
    max-height: 76vh;
    transform: translateX(calc(-50% + var(--front-shift, 0px)))
      rotate(var(--front-lean, 0deg));
    filter: drop-shadow(0 18px 22px rgba(0, 0, 0, 0.55));
    pointer-events: none;
  }
  @media (orientation: landscape) and (max-height: 560px) {
    .front-view-bus { width: min(44vw, 440px); bottom: 2vh; }
    .front-view-title { display: none; }
  }

  @media (max-width: 640px) {
    .radar-row-line {
      white-space: normal;
      flex-wrap: wrap;
    }

    .radar-val-proximo,
    .radar-val-atual {
      word-break: break-all;
      text-align: right;
    }
  }

  @media (max-width: 1024px) {
    .side-minimap-box {
      right: 10px !important;
      top: auto !important;
      bottom: calc(176px + env(safe-area-inset-bottom, 0px)) !important;
      transform: none !important;
      width: 138px;
      padding: 6px;
      gap: 4px;
    }

    .side-minimap-header {
      font-size: 0.6rem;
    }

    .side-minimap-canvas {
      width: 112px;
      height: 112px;
    }

    .side-minimap-footer {
      font-size: 0.6rem;
    }
  }

  @media (max-width: 640px) {
    .mobile-top-bar {
      top: 8px;
      padding: 5px 10px;
      gap: 6px;
      font-size: 0.68rem;
      border-radius: 16px;
    }

    .btn-toggle-hud,
    .btn-camera-view,
    .btn-time-cycle,
    .btn-weather-cycle {
      padding: 4px 6px;
      font-size: 0.62rem;
    }

    .gps-turn-banner {
      top: 52px !important;
      padding: 5px 11px;
      gap: 7px;
    }

    .gps-turn-icon {
      font-size: 1.05rem;
    }

    .gps-turn-action {
      font-size: 0.74rem;
    }

    .gps-turn-dist {
      font-size: 0.64rem;
    }

    .hud {
      top: 54px !important;
      left: 8px !important;
      width: 224px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 240px);
      padding: 10px !important;
    }

    .side-minimap-box {
      right: 8px !important;
      bottom: calc(228px + env(safe-area-inset-bottom, 0px)) !important;
      width: 156px;
      padding: 6px;
    }

    .side-minimap-header {
      font-size: 0.6rem;
    }

    .side-minimap-canvas {
      width: 102px;
      height: 102px;
    }
  }

  @media (max-height: 540px) and (orientation: landscape) {
    .mobile-top-bar {
      top: 6px;
      padding: 4px 10px;
      gap: 6px;
      font-size: 0.66rem;
    }

    .gps-turn-banner {
      top: 42px !important;
      padding: 4px 10px;
    }

    .road-event-banner {
      top: 84px !important;
      padding: 4px 10px;
    }

    .side-minimap-box {
      display: flex !important;
      right: 8px !important;
      top: 46px !important;
      bottom: auto !important;
      transform: none !important;
      width: 112px;
      padding: 5px;
      gap: 3px;
    }

    .side-minimap-header {
      font-size: 0.56rem;
    }

    .side-minimap-canvas {
      width: 88px;
      height: 88px;
    }

    .side-minimap-footer {
      font-size: 0.56rem;
    }

    .hud {
      top: 44px !important;
      left: 8px !important;
      width: 210px;
      max-height: calc(100vh - 60px);
      padding: 8px !important;
    }

    .bottom-cockpit-bar {
      bottom: calc(6px + env(safe-area-inset-bottom, 0px)) !important;
    }

    .cross-dpad {
      --pad-size: 102px;
      --arm-w: 34px;
      --arm-r: 9px;
    }

    .free-cross-dpad {
      --pad-size: 132px;
      --arm-w: 44px;
      --arm-r: 12px;
    }

    .rear-indicator-bar {
      bottom: calc(116px + env(safe-area-inset-bottom, 0px)) !important;
    }
  }

  .bottom-cockpit-bar {
    position: fixed !important;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px)) !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 999999 !important;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .cross-dpad {
    --pad-size: 132px;
    --arm-w: 44px;
    --arm-r: 12px;
    position: relative;
    width: var(--pad-size);
    height: var(--pad-size);
    flex-shrink: 0;
    pointer-events: auto;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.75));
  }

  .dpad-cross-v,
  .dpad-cross-h {
    position: absolute;
    background: #000000;
    border-radius: var(--arm-r);
    pointer-events: none;
  }

  .dpad-cross-v {
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: var(--arm-w);
    height: 100%;
  }

  .dpad-cross-h {
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    width: 100%;
    height: var(--arm-w);
  }

  .dpad-arm-btn {
    position: absolute;
    background: transparent;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    z-index: 2;
    transition: transform 0.06s ease;
  }

  .dpad-arm-btn svg {
    width: 18px;
    height: 18px;
    fill: #ffffff;
    pointer-events: none;
    transition: fill 0.1s ease, transform 0.08s ease;
  }

  .dpad-arm-btn:active svg,
  .dpad-arm-btn.pressed svg {
    fill: #38bdf8;
    transform: scale(0.9);
  }

  .dpad-up {
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: var(--arm-w);
    height: var(--arm-w);
  }

  .dpad-down {
    bottom: 0;
    left: 50%;
    transform: translateX(-50%);
    width: var(--arm-w);
    height: var(--arm-w);
  }

  .dpad-left {
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    width: var(--arm-w);
    height: var(--arm-w);
  }

  .dpad-right {
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    width: var(--arm-w);
    height: var(--arm-w);
  }

  .free-mode-controls {
    display: none;
    align-items: center;
    justify-content: center;
    gap: 18px;
    pointer-events: auto;
  }

  body.free-mode-active .cross-dpad:not(.free-cross-dpad) {
    display: none !important;
  }

  .free-cross-dpad {
    --pad-size: 168px;
    --arm-w: 56px;
    --arm-r: 14px;
  }

  .free-cross-dpad .dpad-arm-btn svg {
    width: 26px;
    height: 26px;
  }

  body.free-mode-active .free-mode-controls {
    display: flex !important;
  }

  /* Modo Livre: computador mantém as setas; celular/tablet (toque) ganham
     volante + pedais, para dar a sensação de realidade ao dirigir. */
  .free-desktop-controls {
    display: flex;
    align-items: center;
    gap: 18px;
  }

  .free-touch-controls {
    display: none;
  }

  body.touch-device .free-desktop-controls {
    display: none !important;
  }

  body.touch-device.free-mode-active .free-mode-controls {
    width: min(97vw, 860px);
  }

  body.touch-device .free-touch-controls {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    width: 100%;
    gap: 12px;
    pointer-events: none;
  }

  .free-wheel-stage {
    --wheel-size: clamp(160px, 43vmin, 235px);
    position: relative;
    width: var(--wheel-size);
    height: var(--wheel-size);
    flex-shrink: 0;
    pointer-events: auto;
    touch-action: none;
    filter: drop-shadow(0 8px 16px rgba(0, 0, 0, 0.8));
    -webkit-tap-highlight-color: transparent;
    user-select: none;
  }

  .free-steering-wheel {
    width: 100%;
    height: 100%;
    display: block;
    transform-origin: 50% 50%;
    will-change: transform;
  }

  .free-steering-wheel.returning {
    transition: transform 0.28s ease-out;
  }

  .free-steer-zone {
    position: absolute;
    top: 27%;
    width: 34%;
    height: 46%;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    z-index: 2;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
  }

  .free-steer-left { left: 0; }
  .free-steer-right { right: 0; }

  /* Só as laterais comandam o volante: faixas discretas no meio de cada
     lado. Em cima e embaixo são zonas mortas, sem giro. */
  .free-steer-zone::before {
    content: '';
    position: absolute;
    top: 27%;
    width: 16%;
    height: 46%;
    pointer-events: none;
    opacity: 0.42;
  }
  .free-steer-left::before {
    left: 3%;
    border-left: 5px solid rgba(245, 158, 11, 0.85);
    border-radius: 999px 0 0 999px;
  }
  .free-steer-right::before {
    right: 3%;
    border-right: 5px solid rgba(245, 158, 11, 0.85);
    border-radius: 0 999px 999px 0;
  }
  .free-steer-zone.pressed::before { opacity: 1; }

  .free-touch-side {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    pointer-events: none;
  }

  .free-touch-side .btn-horn {
    pointer-events: auto;
  }
  .free-touch-side { align-items: center; }

  .free-pedals-col {
    display: flex;
    flex-direction: column;
    gap: 10px;
    pointer-events: auto;
  }

  .free-pedal-btn {
    width: clamp(70px, 16.5vmin, 92px);
    height: clamp(70px, 19vmin, 102px);
    border-radius: 14px 14px 18px 18px;
    border: 2px solid rgba(148, 163, 184, 0.75);
    background: linear-gradient(180deg, #334155 0%, #0f172a 100%);
    color: #ffffff;
    font-size: clamp(0.72rem, 2.4vmin, 0.9rem);
    font-weight: 800;
    letter-spacing: 0.04em;
    cursor: pointer;
    box-shadow: 0 6px 14px rgba(0, 0, 0, 0.7), inset 0 2px 0 rgba(255,255,255,0.18);
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
  }

  .free-pedal-accel {
    border-color: rgba(74, 222, 128, 0.9);
  }

  .free-pedal-brake {
    border-color: rgba(248, 113, 113, 0.9);
  }

  .free-pedal-btn:active,
  .free-pedal-btn.pressed {
    transform: translateY(3px) scale(0.97);
    filter: brightness(1.35);
  }

  @media (max-height: 520px) {
    .free-wheel-stage {
      --wheel-size: clamp(138px, 50vmin, 192px);
    }
    .free-pedal-btn {
      height: clamp(60px, 23vmin, 82px);
    }
  }



  /* Ignição do Modo Livre: botão discreto L/D logo acima da buzina.
     L = ligar (verde, chamando), D = desligar (escuro/vermelho). */
  .free-horn-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }
  .free-horn-col .btn-horn { pointer-events: auto; }
  .btn-free-ignition {
    display: none;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    min-height: 40px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid rgba(187, 247, 208, 0.95);
    background: linear-gradient(180deg, #16a34a, #15803d);
    color: #ffffff;
    font-size: 1rem;
    font-weight: 900;
    cursor: pointer;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255,255,255,0.3);
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
    pointer-events: auto;
  }
  .btn-free-ignition.visible { display: inline-flex; }
  .btn-free-ignition:active { transform: scale(0.94); }
  .btn-free-ignition.engine-on {
    border-color: rgba(254, 202, 202, 0.85);
    background: linear-gradient(180deg, rgba(51, 65, 85, 0.96), rgba(15, 23, 42, 0.96));
    color: #fecaca;
  }
  @media (prefers-reduced-motion: no-preference) {
    .btn-free-ignition:not(.engine-on) { animation: freeIgnitionPulse 1.6s ease-in-out infinite; }
  }
  @keyframes freeIgnitionPulse {
    0%, 100% { box-shadow: 0 6px 16px rgba(0,0,0,0.55), 0 0 0 0 rgba(34,197,94,0.55); }
    50% { box-shadow: 0 6px 16px rgba(0,0,0,0.55), 0 0 0 8px rgba(34,197,94,0); }
  }

  /* Setas (pisca) do Modo Livre: botões discretos e separados acima do
     volante (celular/tablet) ou acima das setas de direção (computador),
     com a indicação discreta da tendência da curva entre eles. */
  .free-signal-bar {
    position: fixed;
    z-index: 1000001;
    display: none;
    align-items: flex-end;
    justify-content: space-between;
    pointer-events: none;
    left: calc(50% - 118px);
    width: 190px;
    bottom: calc(196px + env(safe-area-inset-bottom, 0px));
  }
  .free-signal-bar.visible { display: flex; }
  body.touch-device .free-signal-bar {
    left: 2vw;
    width: clamp(160px, 43vmin, 235px);
    bottom: calc(clamp(160px, 43vmin, 235px) + 38px + env(safe-area-inset-bottom, 0px));
  }
  @media (max-height: 520px) {
    body.touch-device .free-signal-bar {
      width: clamp(138px, 50vmin, 192px);
      bottom: calc(clamp(138px, 50vmin, 192px) + 32px + env(safe-area-inset-bottom, 0px));
    }
  }
  .btn-free-signal {
    pointer-events: auto;
    width: 58px;
    height: 50px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    border-radius: 12px;
    border: 1.5px solid rgba(148, 163, 184, 0.55);
    background: rgba(15, 23, 42, 0.72);
    color: rgba(226, 232, 240, 0.85);
    font-size: 1.3rem;
    font-weight: 900;
    line-height: 1;
    cursor: pointer;
    box-shadow: 0 5px 14px rgba(0, 0, 0, 0.5);
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
  }
  .btn-free-signal:active { transform: scale(0.94); }
  .btn-free-signal .signal-arrow { line-height: 0.95; }
  .btn-free-signal .signal-label {
    font-size: 0.58rem;
    font-weight: 900;
    letter-spacing: 0.08em;
    line-height: 1;
    opacity: 0.92;
  }
  .btn-free-signal.suggested {
    border-color: rgba(251, 191, 36, 0.95);
    color: #fbbf24;
    box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.25), 0 5px 14px rgba(0,0,0,0.5);
  }
  .btn-free-signal.active {
    background: linear-gradient(180deg, #f59e0b, #d97706);
    border-color: #fde68a;
    color: #1c1005;
  }
  @media (prefers-reduced-motion: no-preference) {
    .btn-free-signal.active { animation: freeSignalBlink 0.9s steps(2, start) infinite; }
    .btn-free-signal.suggested:not(.active) { animation: freeSignalSuggest 1.4s ease-in-out infinite; }
  }
  @keyframes freeSignalBlink {
    0%, 55% { filter: brightness(1.25); }
    56%, 100% { filter: brightness(0.72); }
  }
  @keyframes freeSignalSuggest {
    0%, 100% { box-shadow: 0 0 0 2px rgba(251,191,36,0.18), 0 5px 14px rgba(0,0,0,0.5); }
    50% { box-shadow: 0 0 0 6px rgba(251,191,36,0.38), 0 5px 14px rgba(0,0,0,0.5); }
  }
  .free-curve-tendency {
    display: none;
    max-width: 104px;
    padding: 4px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.78);
    border: 1px solid rgba(251, 191, 36, 0.55);
    color: #fde68a;
    font-size: 0.68rem;
    font-weight: 800;
    text-align: center;
    line-height: 1.25;
    pointer-events: none;
  }
  .free-curve-tendency.visible { display: block; }

  .alert-toast {
    position: fixed;
    top: 168px;
    left: 50%;
    transform: translateX(-50%);
    background: #3b82f6;
    color: #ffffff;
    padding: 10px 18px;
    border-radius: 20px;
    font-weight: bold;
    font-size: 0.85rem;
    z-index: 10000000;
    text-align: center;
    display: none;
    box-shadow: 0 4px 15px rgba(0,0,0,0.5);
    border: 2px solid #ffffff;
    max-width: 90vw;
  }

  .alert-toast.warning-radius {
    background: #dc2626;
    border-color: #fde047;
  }

  .rear-indicator-bar {
    position: fixed !important;
    bottom: calc(234px + env(safe-area-inset-bottom, 0px)) !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 999999 !important;
    display: none;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    pointer-events: none;
    max-width: 92vw;
  }

  .rear-indicator-pill {
    background: rgba(15, 23, 42, 0.92);
    border: 1.5px solid #f59e0b;
    color: #ffffff;
    padding: 5px 12px;
    border-radius: 16px;
    font-size: 0.76rem;
    font-weight: 700;
    display: flex;
    align-items: center;
    gap: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55);
    white-space: nowrap;
  }

  .rear-indicator-pill.close {
    border-color: #ef4444;
    background: rgba(69, 10, 10, 0.92);
  }

  .rear-arrow-badge {
    color: #fbbf24;
    font-size: 0.88rem;
    line-height: 1;
  }

  .rear-dist-badge {
    color: #38bdf8;
    font-family: monospace;
    font-size: 0.78rem;
  }

  .report-modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(15, 23, 42, 0.92);
    z-index: 99999999;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .report-card {
    background: #1e293b;
    border: 2px solid #10b981;
    border-radius: 20px;
    padding: 24px;
    width: 100%;
    max-width: 420px;
    color: #ffffff;
    box-shadow: 0 25px 50px rgba(0, 0, 0, 0.9);
    text-align: center;
  }

  .report-card h2 {
    color: #10b981;
    font-size: 1.5rem;
    margin-bottom: 12px;
  }

  .report-stats {
    background: #0f172a;
    border: 1px solid #334155;
    border-radius: 12px;
    padding: 14px;
    margin: 16px 0;
    text-align: left;
    font-size: 0.95rem;
    display: flex;
    flex-direction: column;
    gap: 8px;
    color: #cbd5e1;
  }

  .report-stats strong {
    color: #38bdf8;
    float: right;
    font-family: monospace;
    font-size: 1.05rem;
  }

  .btn-close-report {
    width: 100%;
    padding: 14px;
    background: #10b981;
    border: none;
    border-radius: 10px;
    color: #ffffff;
    font-weight: bold;
    font-size: 1.05rem;
    cursor: pointer;
    margin-top: 10px;
  }

  .maplibregl-marker {
    z-index: 9999999 !important;
    pointer-events: none !important;
  }

  .bus-marker-wrap {
    width: 78px;
    height: 122px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    position: relative;
    pointer-events: none !important;
    transform-origin: center center;
  }

  .bus-prefix-tag {
    position: absolute;
    bottom: 2px;
    left: 50%;
    transform: translateX(-50%);
    background: #0f172a;
    border: 1.5px solid #fbbf24;
    color: #fef08a;
    font-size: 10.5px;
    font-weight: 800;
    font-family: monospace;
    line-height: 1.1;
    padding: 2px 6px;
    border-radius: 5px;
    letter-spacing: 0.04em;
    pointer-events: none;
    z-index: 5;
    white-space: nowrap;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.85);
  }

  .bus-turn-signal {
    position: absolute;
    top: 8px;
    left: 8px;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: #f59e0b;
    border: 2px solid #fff7ed;
    box-shadow: 0 0 12px 4px rgba(245, 158, 11, 0.85);
    opacity: 0;
    pointer-events: none;
    z-index: 6;
  }

  .bus-turn-signal.right {
    left: auto;
    right: 8px;
  }

  .bus-turn-signal.on {
    opacity: 1;
  }

  .bus-headlight-beam {
    position: absolute;
    top: -118px;
    left: 50%;
    transform: translateX(-50%);
    width: 96px;
    height: 132px;
    background: radial-gradient(ellipse at 50% 98%, rgba(254, 249, 195, 0.92) 0%, rgba(254, 240, 138, 0.45) 52%, rgba(254, 240, 138, 0) 100%);
    clip-path: polygon(35% 100%, 65% 100%, 100% 0%, 0% 0%);
    opacity: 0;
    transition: opacity 0.35s ease;
    pointer-events: none;
    z-index: 1;
  }

  body.night-mode-active .bus-headlight-beam {
    opacity: 1;
  }

  .bus-marker-img {
    width: 26px !important;
    height: 122px !important;
    display: block !important;
    position: relative;
    z-index: 2;
  }

  @media (max-width: 768px) {
    .speedometer-container {
      display: none !important;
    }
  }

  /* ============================================================
     REPAGINAÇÃO VISUAL — cara de aplicativo profissional
     Camada apenas visual sobre os estilos existentes.
     Nenhuma regra aqui muda fluxo, posição funcional ou lógica.
     Identidade: azul-marinho de transporte + âmbar de letreiro.
     ============================================================ */
  :root {
    --app-navy-950: #060d1d;
    --app-navy-900: #0a1628;
    --app-navy-800: #10233f;
    --app-navy-700: #16304f;
    --app-sky: #38bdf8;
    --app-sky-soft: rgba(56, 189, 248, 0.16);
    --app-amber: #f5a623;
    --app-amber-soft: rgba(245, 166, 35, 0.16);
    --app-green: #10b981;
    --app-text: #f1f5f9;
    --app-muted: #9db2c8;
    --app-border: rgba(148, 197, 255, 0.18);
    --app-border-strong: rgba(125, 211, 252, 0.45);
    --app-radius-lg: 24px;
    --app-radius-md: 16px;
    --app-radius-sm: 12px;
    --app-shadow-card: 0 24px 60px rgba(2, 6, 23, 0.65), 0 4px 16px rgba(2, 6, 23, 0.45);
    --app-shadow-float: 0 10px 28px rgba(2, 6, 23, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08);
    --app-font: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif;
  }

  html, body {
    background-color: var(--app-navy-950);
    font-family: var(--app-font);
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }

  button, input, select, summary {
    font-family: var(--app-font);
    -webkit-tap-highlight-color: transparent;
  }

  button { touch-action: manipulation; }
  button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible {
    outline: 2px solid var(--app-sky);
    outline-offset: 2px;
  }

  /* ---------- Tela inicial / menus ---------- */
  .setup-modal-overlay {
    background:
      radial-gradient(ellipse 90% 55% at 50% -10%, rgba(56, 189, 248, 0.22), transparent 60%),
      radial-gradient(ellipse 70% 45% at 85% 110%, rgba(245, 166, 35, 0.14), transparent 60%),
      linear-gradient(180deg, rgba(6, 13, 29, 0.96), rgba(10, 22, 40, 0.97));
    padding: max(14px, env(safe-area-inset-top, 0px)) 14px max(14px, env(safe-area-inset-bottom, 0px));
  }

  .setup-card {
    position: relative;
    background: linear-gradient(180deg, rgba(22, 48, 79, 0.92), rgba(13, 30, 54, 0.96));
    border: 1px solid var(--app-border-strong);
    border-radius: var(--app-radius-lg);
    padding: 26px 22px 22px;
    max-width: 460px;
    color: var(--app-text);
    box-shadow: var(--app-shadow-card);
    scrollbar-width: thin;
    scrollbar-color: rgba(56, 189, 248, 0.45) transparent;
    animation: appCardIn 0.32s ease both;
  }
  .setup-card::before {
    content: "";
    position: absolute;
    top: 0; left: 24px; right: 24px;
    height: 4px;
    border-radius: 0 0 999px 999px;
    background: linear-gradient(90deg, var(--app-sky), var(--app-amber));
  }
  .setup-card::-webkit-scrollbar { width: 6px; }
  .setup-card::-webkit-scrollbar-thumb { background: rgba(56, 189, 248, 0.4); border-radius: 999px; }
  .setup-card::-webkit-scrollbar-track { background: transparent; }

  @keyframes appCardIn {
    from { opacity: 0; transform: translateY(10px) scale(0.99); }
    to { opacity: 1; transform: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .setup-card { animation: none; }
  }

  .setup-card h2 {
    color: #ffffff;
    font-size: 1.42rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    line-height: 1.2;
    margin-bottom: 6px;
  }
  #cardMainMenu h2::after {
    content: "Dirija linhas reais, no seu ritmo";
    display: block;
    margin-top: 7px;
    font-size: 0.86rem;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--app-muted);
  }
  #cardLineMode h2, #cardFreeMode h2 { margin-bottom: 16px; text-align: left; }
  #cardMainMenu .mode-selection-box { margin-top: 18px; }

  .mode-selection-box { gap: 14px; }
  .btn-mode-select {
    position: relative;
    padding: 20px 18px;
    background: linear-gradient(180deg, rgba(30, 58, 95, 0.95), rgba(18, 40, 68, 0.95));
    border: 1.5px solid var(--app-border-strong);
    border-radius: var(--app-radius-md);
    font-size: 1.12rem;
    font-weight: 800;
    letter-spacing: 0.01em;
    box-shadow: var(--app-shadow-float);
    transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
  }
  .btn-mode-select::after {
    display: block;
    margin-top: 5px;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--app-muted);
  }
  #btnSelectLineMode::after { content: "Linhas, horários, pontos e auxiliares"; }
  #btnSelectFreeMode::after { content: "Sua rota, sua cor, seu horário"; }
  .btn-mode-select:hover { border-color: var(--app-sky); transform: translateY(-1px); }
  .btn-mode-select:active {
    background: linear-gradient(180deg, rgba(14, 116, 144, 0.95), rgba(12, 74, 110, 0.95));
    color: #ffffff;
    transform: scale(0.985);
  }

  /* ---------- Formulários ---------- */
  .form-group { margin-bottom: 14px; }
  .form-group label {
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--app-muted);
    margin-bottom: 7px;
  }
  .form-group select, .form-group input,
  .schedule-panel select, .free-saved-routes input {
    min-height: 48px;
    padding: 11px 14px;
    border-radius: var(--app-radius-sm);
    background: rgba(6, 13, 29, 0.72);
    border: 1.5px solid var(--app-border);
    color: #ffffff;
    font-size: 16px;
    font-weight: 600;
    transition: border-color 0.12s ease, box-shadow 0.12s ease;
  }
  .form-group select:focus, .form-group input:focus,
  .schedule-panel select:focus, .free-saved-routes input:focus {
    border-color: var(--app-sky);
    box-shadow: 0 0 0 3px var(--app-sky-soft);
    outline: none;
  }
  .form-group input::placeholder, .free-saved-routes input::placeholder { color: #64748b; font-weight: 500; }

  .btn-start-sim {
    min-height: 54px;
    padding: 14px;
    background: linear-gradient(180deg, #12c98d, #0a9d6e);
    border-radius: var(--app-radius-md);
    font-size: 1.05rem;
    font-weight: 800;
    letter-spacing: 0.01em;
    box-shadow: 0 12px 26px rgba(16, 185, 129, 0.35), inset 0 1px 0 rgba(255,255,255,0.25);
    transition: transform 0.12s ease, filter 0.12s ease;
  }
  .btn-start-sim:hover { filter: brightness(1.07); }
  .btn-start-sim:active { transform: scale(0.985); filter: brightness(0.96); }

  .btn-back-menu {
    min-height: 48px;
    padding: 12px;
    background: rgba(30, 48, 72, 0.85);
    border: 1.5px solid var(--app-border);
    border-radius: var(--app-radius-md);
    color: #dbeafe;
    font-size: 0.92rem;
    font-weight: 700;
    transition: transform 0.12s ease, background 0.12s ease;
  }
  .btn-back-menu:hover { background: rgba(38, 60, 90, 0.9); }
  .btn-back-menu:active { transform: scale(0.985); }

  /* ---------- Painel de horários e rotas salvas ---------- */
  .schedule-panel, .free-saved-routes {
    margin: 6px 0 14px;
    padding: 15px;
    border: 1.5px solid var(--app-border);
    border-radius: var(--app-radius-md);
    background: linear-gradient(180deg, rgba(8, 47, 73, 0.5), rgba(8, 32, 56, 0.55));
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.06);
  }
  .schedule-panel h3, .free-saved-routes h3 {
    color: #ffffff;
    font-size: 1rem;
    font-weight: 800;
    margin-bottom: 8px;
  }
  .schedule-panel label {
    font-size: 0.76rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--app-muted);
  }
  .schedule-next {
    color: #fde68a;
    background: var(--app-amber-soft);
    border: 1px solid rgba(245, 166, 35, 0.35);
    border-radius: var(--app-radius-sm);
    padding: 9px 11px;
    margin-top: 10px;
    line-height: 1.45;
  }
  .schedule-panel details {
    margin-top: 10px;
    border-top: 1px solid rgba(148, 197, 255, 0.14);
    padding-top: 9px;
  }
  .schedule-panel summary {
    color: #7dd3fc;
    font-weight: 800;
    padding: 4px 0;
    list-style-position: inside;
  }
  .schedule-times { gap: 5px; margin: 9px 0 4px; }
  .schedule-times span {
    background: rgba(6, 13, 29, 0.8);
    border: 1px solid rgba(56, 189, 248, 0.3);
    border-radius: 8px;
    padding: 4px 8px;
    font-size: 0.82rem;
    color: #e0f2fe;
  }
  .schedule-route { line-height: 1.55; }
  .free-saved-routes p { color: var(--app-muted); }
  .btn-save-free-route {
    min-height: 50px;
    margin-top: 10px;
    border-radius: var(--app-radius-sm);
    background: linear-gradient(180deg, #0ea5e9, #0284c7);
    font-size: 0.98rem;
    box-shadow: 0 10px 22px rgba(14, 165, 233, 0.3), inset 0 1px 0 rgba(255,255,255,0.25);
    transition: transform 0.12s ease, filter 0.12s ease;
  }
  .btn-save-free-route:hover { filter: brightness(1.08); }
  .btn-save-free-route:active { transform: scale(0.985); }
  .free-saved-route-item {
    padding: 11px;
    border: 1.5px solid var(--app-border);
    border-radius: var(--app-radius-sm);
    background: rgba(6, 13, 29, 0.55);
  }
  .btn-load-free-route, .btn-delete-free-route {
    min-height: 40px;
    border-radius: 10px;
    padding: 8px 13px;
    transition: transform 0.12s ease, filter 0.12s ease;
  }
  .btn-load-free-route { background: linear-gradient(180deg, #12c98d, #0a9d6e); }
  .btn-delete-free-route { background: rgba(51, 65, 85, 0.9); border: 1px solid rgba(248, 113, 113, 0.4); }
  .btn-load-free-route:active, .btn-delete-free-route:active { transform: scale(0.96); }
  .free-color-swatch { border-radius: 9px; }
  .btn-add-stop, .btn-remove-stop {
    min-height: 46px;
    border-radius: var(--app-radius-sm);
    border: 1.5px solid var(--app-border-strong);
    background: rgba(14, 42, 72, 0.85);
    font-size: 0.92rem;
    transition: transform 0.12s ease, background 0.12s ease;
  }
  .btn-add-stop:active, .btn-remove-stop:active { transform: scale(0.98); background: rgba(20, 58, 96, 0.9); }
  .free-place-suggestions {
    border: 1.5px solid var(--app-border-strong);
    border-radius: var(--app-radius-sm);
    background: rgba(8, 20, 38, 0.98);
    box-shadow: var(--app-shadow-card);
  }
  .free-place-suggestion { padding: 12px 14px; min-height: 48px; }
  .free-place-suggestion:hover { background: rgba(56, 189, 248, 0.12); }

  /* ---------- Barra superior e HUD ---------- */
  .mobile-top-bar {
    background: linear-gradient(180deg, rgba(16, 35, 63, 0.94), rgba(10, 22, 40, 0.94));
    border: 1.5px solid var(--app-border);
    border-radius: 999px;
    padding: 7px 10px;
    gap: 7px;
    box-shadow: var(--app-shadow-float);
    scrollbar-width: none;
  }
  .mobile-top-bar::-webkit-scrollbar { display: none; }
  .btn-toggle-hud, .btn-camera-view, .btn-time-cycle, .btn-weather-cycle {
    min-height: 34px;
    padding: 6px 11px;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.01em;
    transition: transform 0.1s ease, filter 0.1s ease;
  }
  .btn-toggle-hud { background: linear-gradient(180deg, #2563eb, #1d4ed8); border: 1px solid rgba(147, 197, 253, 0.7); }
  .btn-camera-view { background: linear-gradient(180deg, #0d9488, #0f766e); }
  .btn-toggle-hud:active, .btn-camera-view:active, .btn-time-cycle:active, .btn-weather-cycle:active {
    transform: scale(0.94);
    filter: brightness(1.15);
  }

  .hud {
    background: linear-gradient(180deg, rgba(16, 35, 63, 0.96), rgba(9, 20, 38, 0.96)) !important;
    border: 1.5px solid var(--app-border) !important;
    border-radius: 20px !important;
    padding: 15px !important;
    box-shadow: var(--app-shadow-card);
    scrollbar-width: thin;
    scrollbar-color: rgba(56, 189, 248, 0.45) transparent;
  }
  .hud::-webkit-scrollbar { width: 6px; }
  .hud::-webkit-scrollbar-thumb { background: rgba(56, 189, 248, 0.4); border-radius: 999px; }
  .hud h2 { color: #ffffff; font-size: 1rem; font-weight: 800; letter-spacing: 0.01em; }
  .line-badge {
    background: linear-gradient(180deg, rgba(14, 116, 144, 0.55), rgba(12, 74, 110, 0.55));
    border: 1.5px solid var(--app-border-strong);
    color: #bae6fd;
    border-radius: var(--app-radius-sm);
    padding: 8px 10px;
    font-size: 0.84rem;
  }
  .trip-info-box {
    background: rgba(6, 13, 29, 0.55);
    border: 1px solid rgba(148, 197, 255, 0.14);
    border-radius: var(--app-radius-sm);
    padding: 10px 12px;
  }
  .trip-status-badge { border-radius: var(--app-radius-sm); padding: 9px; }
  .btn-trip-toggle, .btn-pace-toggle, .btn-exit-game {
    min-height: 46px;
    border-radius: var(--app-radius-sm);
    font-weight: 800;
    transition: transform 0.1s ease, filter 0.1s ease;
  }
  .btn-trip-toggle.start { background: linear-gradient(180deg, #12c98d, #0a9d6e); }
  .btn-trip-toggle.stop { background: linear-gradient(180deg, #fbbf24, #f59e0b); }
  .btn-zoom, .btn-hud-sub {
    min-height: 42px;
    border-radius: 10px;
    font-weight: 800;
    transition: transform 0.1s ease, filter 0.1s ease;
  }
  .btn-zoom { background: rgba(37, 99, 235, 0.85); border: 1px solid rgba(147, 197, 253, 0.7); }
  .btn-hud-sub { background: rgba(30, 48, 72, 0.9); border: 1px solid var(--app-border); }
  .btn-trip-toggle:active, .btn-pace-toggle:active, .btn-exit-game:active,
  .btn-zoom:active, .btn-hud-sub:active { transform: scale(0.97); filter: brightness(1.12); }

  .speedometer-container {
    background: linear-gradient(180deg, rgba(16, 35, 63, 0.94), rgba(8, 18, 34, 0.94)) !important;
    border: 1.5px solid var(--app-border-strong) !important;
    border-radius: 999px !important;
    padding: 8px 20px !important;
    box-shadow: var(--app-shadow-float);
    font-variant-numeric: tabular-nums;
  }

  /* ---------- Avisos e banners ---------- */
  .map-instruction-banner {
    background: linear-gradient(180deg, #fbbf24, #f59e0b) !important;
    border: 1.5px solid rgba(255, 255, 255, 0.85) !important;
    border-radius: 999px !important;
    padding: 11px 20px !important;
    font-weight: 800 !important;
    box-shadow: 0 12px 28px rgba(245, 158, 11, 0.35) !important;
  }
  .next-stop-banner, .gps-turn-banner, .free-gps-banner,
  .road-event-banner, .free-stop-dwell-banner, .free-passenger-hud,
  .rear-indicator-pill {
    background: linear-gradient(180deg, rgba(16, 35, 63, 0.96), rgba(9, 20, 38, 0.96));
    border-radius: 16px;
    box-shadow: var(--app-shadow-float);
  }
  .alert-toast {
    background: linear-gradient(180deg, #2563eb, #1d4ed8);
    border: 1.5px solid rgba(191, 219, 254, 0.8);
    border-radius: 999px;
    padding: 11px 20px;
    font-weight: 800;
    box-shadow: var(--app-shadow-float);
  }
  .alert-toast.warning-radius { background: linear-gradient(180deg, #ef4444, #dc2626); }

  /* ---------- Minimapa e rota inteira ---------- */
  .side-minimap-box {
    background: linear-gradient(180deg, rgba(16, 35, 63, 0.96), rgba(9, 20, 38, 0.96));
    border: 1.5px solid var(--app-border);
    border-radius: 18px;
    padding: 9px;
    box-shadow: var(--app-shadow-float);
  }
  .side-minimap-canvas { border-radius: 12px; }
  .route-map-card {
    border: 1.5px solid var(--app-border-strong);
    border-radius: var(--app-radius-lg);
    padding: 16px;
    box-shadow: var(--app-shadow-card);
  }
  .route-map-title { font-size: 1.05rem; letter-spacing: 0.01em; }
  .route-map-canvas { border-radius: 16px; }
  .route-map-actions button {
    min-height: 50px;
    border-radius: var(--app-radius-sm);
    background: linear-gradient(180deg, #0e7490, #0c4a6e);
    font-size: 0.9rem;
    transition: transform 0.1s ease, filter 0.1s ease;
  }
  .route-map-actions button:active { transform: scale(0.97); filter: brightness(1.15); }
  .route-map-actions .btn-route-map-close { background: linear-gradient(180deg, #b91c1c, #991b1b); }

  /* ---------- Controles de dirigir ---------- */
  .dpad-cross-v, .dpad-cross-h {
    background: linear-gradient(180deg, rgba(22, 48, 79, 0.96), rgba(9, 20, 38, 0.96));
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.12), inset 0 0 0 1.5px rgba(125, 211, 252, 0.35);
  }
  .dpad-arm-btn svg { fill: #e0f2fe; }
  .dpad-arm-btn:active svg, .dpad-arm-btn.pressed svg { fill: var(--app-amber); }
  .btn-horn {
    border: 1.5px solid rgba(251, 191, 36, 0.9);
    background: radial-gradient(circle at 50% 35%, rgba(30, 58, 95, 0.95), rgba(10, 22, 40, 0.95));
    box-shadow: var(--app-shadow-float);
  }
  .free-pedal-btn {
    border-radius: 16px 16px 20px 20px;
    background: linear-gradient(180deg, rgba(38, 64, 96, 0.97), rgba(12, 28, 50, 0.97));
    box-shadow: 0 10px 22px rgba(2, 6, 23, 0.6), inset 0 2px 0 rgba(255,255,255,0.16);
    letter-spacing: 0.06em;
  }
  .free-pedal-accel { border-color: rgba(74, 222, 128, 0.95); }
  .free-pedal-brake { border-color: rgba(248, 113, 113, 0.95); }
  .free-wheel-stage { filter: drop-shadow(0 10px 20px rgba(2, 6, 23, 0.75)); }

  /* ---------- Resumo / relatório ---------- */
  .report-modal-overlay {
    background:
      radial-gradient(ellipse 80% 50% at 50% -10%, rgba(16, 185, 129, 0.18), transparent 60%),
      rgba(6, 13, 29, 0.94);
  }
  .report-card {
    background: linear-gradient(180deg, rgba(22, 48, 79, 0.95), rgba(13, 30, 54, 0.97));
    border: 1.5px solid rgba(52, 211, 153, 0.55);
    border-radius: var(--app-radius-lg);
    padding: 26px 22px;
    box-shadow: var(--app-shadow-card);
  }
  .report-stats {
    background: rgba(6, 13, 29, 0.6);
    border: 1px solid rgba(148, 197, 255, 0.16);
    border-radius: var(--app-radius-md);
    padding: 16px;
    font-variant-numeric: tabular-nums;
  }
  .btn-close-report, .btn-free-summary-continue {
    min-height: 54px;
    border-radius: var(--app-radius-md);
    background: linear-gradient(180deg, #12c98d, #0a9d6e);
    font-weight: 800;
    box-shadow: 0 12px 26px rgba(16, 185, 129, 0.32), inset 0 1px 0 rgba(255,255,255,0.25);
    transition: transform 0.12s ease, filter 0.12s ease;
  }
  .btn-close-report:active, .btn-free-summary-continue:active { transform: scale(0.985); }

  /* ---------- Responsivo ---------- */
  @media (max-width: 640px) {
    .setup-card { padding: 24px 18px 20px; border-radius: 22px; }
    .setup-card h2 { font-size: 1.3rem; }
    .btn-mode-select { padding: 18px 16px; font-size: 1.05rem; }
    .hud { border-radius: 18px !important; }
    .mobile-top-bar { padding: 6px 8px; }
    .btn-toggle-hud, .btn-camera-view, .btn-time-cycle, .btn-weather-cycle {
      min-height: 32px;
      padding: 5px 9px;
      font-size: 0.68rem;
    }
  }
  @media (min-width: 641px) and (max-width: 1024px) {
    .setup-card { max-width: 520px; }
    .hud { width: 288px; }
  }
  @media (min-width: 1025px) {
    .setup-card { max-width: 500px; }
    .btn-mode-select:hover { border-color: var(--app-amber); }
  }
  @media (max-height: 540px) and (orientation: landscape) {
    .setup-card { padding: 18px; border-radius: 20px; }
    .setup-card h2 { font-size: 1.18rem; }
    .btn-mode-select { padding: 14px; }
    .form-group { margin-bottom: 10px; }
    .form-group select, .form-group input { min-height: 44px; }
    .btn-start-sim, .btn-back-menu { min-height: 46px; }
  }

  /* ---------- Fundo de site: menus e painéis ---------- */
  .setup-modal-overlay, .report-modal-overlay {
    isolation: isolate;
    overflow: hidden;
    background: linear-gradient(180deg, #07162e 0%, #0a2144 52%, #050d1d 100%);
  }
  .setup-modal-overlay::before, .report-modal-overlay::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background-image:
      radial-gradient(ellipse 62% 72% at 50% 48%, rgba(3, 10, 24, 0.58) 0%, rgba(3, 10, 24, 0.2) 58%, transparent 82%),
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 900' preserveAspectRatio='xMidYMax slice'%3E%3Cg fill='%23dbeafe'%3E%3Ccircle cx='120' cy='105' r='2' opacity='.55'/%3E%3Ccircle cx='285' cy='72' r='1.6' opacity='.4'/%3E%3Ccircle cx='470' cy='132' r='2' opacity='.45'/%3E%3Ccircle cx='980' cy='88' r='1.8' opacity='.5'/%3E%3Ccircle cx='1170' cy='145' r='2.2' opacity='.42'/%3E%3Ccircle cx='1335' cy='76' r='1.6' opacity='.55'/%3E%3C/g%3E%3Cpath d='M0 650V500h86v-72h72v92h64V438h88v104h70V478h92v72h76V420h86v118h72V466h96v82h70V430h90v112h76V486h88v62h72V448h92v100h70V474h96v84h68V900H0Z' fill='%23102b4d' opacity='.72'/%3E%3Cg fill='%23fbbf24' opacity='.58'%3E%3Crect x='112' y='462' width='10' height='14'/%3E%3Crect x='252' y='486' width='10' height='14'/%3E%3Crect x='386' y='468' width='10' height='14'/%3E%3Crect x='548' y='458' width='10' height='14'/%3E%3Crect x='704' y='500' width='10' height='14'/%3E%3Crect x='852' y='466' width='10' height='14'/%3E%3Crect x='1016' y='490' width='10' height='14'/%3E%3Crect x='1164' y='482' width='10' height='14'/%3E%3Crect x='1310' y='512' width='10' height='14'/%3E%3C/g%3E%3Cpath d='M0 900V690h118V606h92v76h76V578h104v96h82V626h96v54h78V590h108v88h84V618h98v62h80V584h106v92h84V630h96v52h82V600h106v82h76V900Z' fill='%23071326' opacity='.94'/%3E%3Cg fill='%237dd3fc' opacity='.5'%3E%3Crect x='142' y='646' width='9' height='13'/%3E%3Crect x='330' y='626' width='9' height='13'/%3E%3Crect x='512' y='654' width='9' height='13'/%3E%3Crect x='690' y='632' width='9' height='13'/%3E%3Crect x='874' y='652' width='9' height='13'/%3E%3Crect x='1058' y='626' width='9' height='13'/%3E%3Crect x='1242' y='646' width='9' height='13'/%3E%3C/g%3E%3Cpath d='M-30 778C250 682 430 806 690 718S1120 626 1470 722' fill='none' stroke='%23f5a623' stroke-width='5' stroke-linecap='round' opacity='.3'/%3E%3Cpath d='M560 900l118-218h84l118 218Z' fill='%23091a30' opacity='.96'/%3E%3Cg fill='%23fbbf24' opacity='.72'%3E%3Cpath d='M714 900l5-58h11l5 58Z'/%3E%3Cpath d='M716 812l3-38h7l3 38Z'/%3E%3Cpath d='M718 752l2-28h5l2 28Z'/%3E%3C/g%3E%3Cg opacity='.92'%3E%3Crect x='1048' y='704' width='258' height='122' rx='24' fill='%23061426' stroke='%2338bdf8' stroke-width='3'/%3E%3Crect x='1072' y='728' width='210' height='38' rx='8' fill='%231e4b73'/%3E%3Cpath d='M1124 728v38M1178 728v38M1232 728v38' stroke='%23061426' stroke-width='7'/%3E%3Crect x='1104' y='712' width='146' height='12' rx='6' fill='%23f5a623'/%3E%3Ccircle cx='1106' cy='830' r='22' fill='%23020a18' stroke='%23334155' stroke-width='7'/%3E%3Ccircle cx='1250' cy='830' r='22' fill='%23020a18' stroke='%23334155' stroke-width='7'/%3E%3Ccircle cx='1288' cy='792' r='8' fill='%23fde68a'/%3E%3C/g%3E%3Cg opacity='.72'%3E%3Crect x='118' y='728' width='202' height='98' rx='20' fill='%23061426' stroke='%2338bdf8' stroke-width='3'/%3E%3Crect x='138' y='748' width='162' height='31' rx='7' fill='%231e4b73'/%3E%3Crect x='164' y='734' width='110' height='10' rx='5' fill='%23f5a623'/%3E%3Ccircle cx='164' cy='830' r='18' fill='%23020a18' stroke='%23334155' stroke-width='6'/%3E%3Ccircle cx='276' cy='830' r='18' fill='%23020a18' stroke='%23334155' stroke-width='6'/%3E%3C/g%3E%3C/svg%3E"),
      radial-gradient(ellipse 78% 48% at 50% -12%, rgba(56, 189, 248, 0.34), transparent 66%),
      radial-gradient(ellipse 62% 42% at 88% 104%, rgba(245, 166, 35, 0.26), transparent 68%),
      linear-gradient(180deg, rgba(10, 33, 68, 0.9), rgba(5, 13, 29, 0.98));
    background-position: center, center bottom, center top, right bottom, center;
    background-size: 100% 100%, cover, 100% 100%, 100% 100%, 100% 100%;
    background-repeat: no-repeat;
  }
  .setup-modal-overlay::after, .report-modal-overlay::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background: linear-gradient(180deg, rgba(255,255,255,0.035), transparent 24%, transparent 76%, rgba(0,0,0,0.28));
  }
  .setup-card, .report-card {
    position: relative;
    z-index: 1;
  }
  @media (max-width: 640px) {
    .setup-modal-overlay::before, .report-modal-overlay::before {
      background-position: center, center bottom, center top, right bottom, center;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .setup-modal-overlay::before, .setup-modal-overlay::after,
    .report-modal-overlay::before, .report-modal-overlay::after {
      animation: none;
      transition: none;
    }
  }
`;

const styleElement = document.createElement('style');
styleElement.innerHTML = cssStyles;
document.head.appendChild(styleElement);

const nightTintOverlay = document.createElement('div');
nightTintOverlay.className = 'night-tint-overlay';
nightTintOverlay.id = 'nightTintOverlay';
document.body.appendChild(nightTintOverlay);

// ============================================================
// CLIMA LEVE (<canvas>) E ENGARRAFAMENTO (MÁX 2X POR TRAJETO, TRECHOS MOVIMENTADOS)
// ============================================================

const WEATHER_MODES = ['limpo', 'chuva', 'neblina'];
const MAX_CONGESTION_PER_ROUTE = 2;

let currentWeatherMode = 'limpo';
let eventsEnabled = true;

const roadEventsState = {
  activeEvent: null,
  occurrencesInRoute: 0,
  targetMetersList: [],
  triggeredSlots: [],
  config: {
    id: 'engarrafamento',
    titulo: '🚦 Engarrafamento na via',
    detalhe: 'Trecho movimentado com retenção — reduza com suavidade',
    limiteKmh: 24,
    duracaoMs: 3000
  }
};

const climaCanvas = document.createElement('canvas');
climaCanvas.id = 'simuladorClimaCanvas';
document.body.appendChild(climaCanvas);
const climaCtx = climaCanvas.getContext('2d');
let rainDrops = [];

function rebuildRainDrops() {
  const count = 90;
  rainDrops = Array.from({ length: count }, () => ({
    x: Math.random() * (climaCanvas.width + 120),
    y: Math.random() * climaCanvas.height,
    len: 10 + Math.random() * 13,
    velY: 9.5 + Math.random() * 6,
    driftX: 2.5
  }));
}

function resizeClimaCanvas() {
  climaCanvas.width = window.innerWidth;
  climaCanvas.height = window.innerHeight;
  rebuildRainDrops();
}
resizeClimaCanvas();
window.addEventListener('resize', resizeClimaCanvas);

let lastWeatherFrameAtMs = 0;
let weatherFrameId = null;
function weatherEffectVisible() {
  return currentWeatherMode === 'chuva' || currentWeatherMode === 'neblina';
}
function scheduleWeatherFrame() {
  if (weatherFrameId !== null || document.hidden || gameIsPaused() || !weatherEffectVisible()) return;
  weatherFrameId = requestAnimationFrame(renderWeatherFrame);
}
function stopWeatherFrame(clearCanvas = true) {
  if (weatherFrameId !== null) {
    cancelAnimationFrame(weatherFrameId);
    weatherFrameId = null;
  }
  if (clearCanvas && climaCanvas.width && climaCanvas.height) {
    climaCtx.clearRect(0, 0, climaCanvas.width, climaCanvas.height);
  }
}
function renderWeatherFrame(nowMs = performance.now()) {
  weatherFrameId = null;
  const weatherVisible = weatherEffectVisible();
  const interval = economyModeEnabled() ? 1000 / 20 : 1000 / 30;
  if (document.hidden || gameIsPaused() || !weatherVisible) {
    if (!weatherVisible) stopWeatherFrame(true);
    return;
  }
  if (nowMs - lastWeatherFrameAtMs < interval) {
    scheduleWeatherFrame();
    return;
  }
  lastWeatherFrameAtMs = nowMs;
  const w = climaCanvas.width;
  const h = climaCanvas.height;
  climaCtx.clearRect(0, 0, w, h);

  if (currentWeatherMode === 'neblina') {
    climaCtx.fillStyle = 'rgba(226, 232, 240, 0.16)';
    climaCtx.fillRect(0, 0, w, h);
  } else if (currentWeatherMode === 'chuva') {
    climaCtx.fillStyle = 'rgba(15, 23, 42, 0.08)';
    climaCtx.fillRect(0, 0, w, h);

    climaCtx.strokeStyle = 'rgba(219, 234, 254, 0.45)';
    climaCtx.lineWidth = 1.2;
    climaCtx.beginPath();
    for (const d of rainDrops) {
      climaCtx.moveTo(d.x, d.y);
      climaCtx.lineTo(d.x - d.driftX, d.y + d.len);
      d.x -= d.driftX;
      d.y += d.velY;
      if (d.y > h || d.x < -20) {
        d.x = Math.random() * (w + 140);
        d.y = -d.len;
      }
    }
    climaCtx.stroke();
  }

  scheduleWeatherFrame();
}
scheduleWeatherFrame();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !gameIsPaused()) {
    lastWeatherFrameAtMs = 0;
    scheduleWeatherFrame();
    if (typeof gameLoop === 'function' && map && !isLineFinished) {
      lastFrameTime = performance.now();
      lastRenderedFrameAtMs = 0;
      if (animationFrameId) cancelAnimationFrame(animationFrameId);
      animationFrameId = requestAnimationFrame(gameLoop);
    }
  }
});

const roadEventBanner = document.createElement('div');
roadEventBanner.className = 'road-event-banner';
roadEventBanner.id = 'roadEventBanner';
roadEventBanner.innerHTML = `
  <span class="road-event-title" id="roadEventTitle">---</span>
  <span class="road-event-sub" id="roadEventSub">---</span>
`;
document.body.appendChild(roadEventBanner);

function getWeatherButtonLabel(mode) {
  if (mode === 'chuva') return '🌧️ Chuva';
  if (mode === 'neblina') return '🌫️ Névoa';
  return '🌤️ Limpo';
}

function applyWeatherMode(mode, silent = false) {
  currentWeatherMode = WEATHER_MODES.includes(mode) ? mode : 'limpo';
  const btnWeather = document.getElementById('btnToggleWeatherMode');
  if (btnWeather) {
    btnWeather.textContent = getWeatherButtonLabel(currentWeatherMode);
  }
  const selLine = document.getElementById('selectWeatherLine');
  const selFree = document.getElementById('selectWeatherFree');
  if (selLine) selLine.value = currentWeatherMode;
  if (selFree) selFree.value = currentWeatherMode;
  saveUserPreferences({ weatherMode: currentWeatherMode });
  if (weatherEffectVisible()) scheduleWeatherFrame();
  else stopWeatherFrame(true);
  if (!silent) {
    showAlert(`Clima alterado para: ${getWeatherButtonLabel(currentWeatherMode)}`);
  }
}

function syncEventsButtonUI() {
  const btnEv = document.getElementById('btnToggleEventsHud');
  if (btnEv) {
    btnEv.classList.toggle('active-on', eventsEnabled);
    btnEv.textContent = eventsEnabled ? '🚦 Engarraf.: ON' : '🚦 Engarraf.: OFF';
  }
  const selEvLine = document.getElementById('selectEventsLine');
  const selEvFree = document.getElementById('selectEventsFree');
  const valStr = eventsEnabled ? 'on' : 'off';
  if (selEvLine) selEvLine.value = valStr;
  if (selEvFree) selEvFree.value = valStr;
}

function setEventsEnabled(enabled, silent = false) {
  eventsEnabled = Boolean(enabled);
  if (!eventsEnabled) {
    roadEventsState.activeEvent = null;
    roadEventBanner.style.display = 'none';
  }
  syncEventsButtonUI();
  saveUserPreferences({ eventsEnabled });
  if (!silent) {
    showAlert(eventsEnabled ? '🚦 Engarrafamento em trechos movimentados ativado' : '🚦 Engarrafamento desativado');
  }
}

function computeBusyTrafficMetersForRoute(pathCoords) {
  if (!Array.isArray(pathCoords) || pathCoords.length < 3) {
    return [450];
  }

  const samples = [];
  let accMeters = 0;

  for (let i = 0; i < pathCoords.length - 1; i++) {
    const segLen = getMetersBetween(pathCoords[i], pathCoords[i + 1]);
    const midMeters = accMeters + segLen * 0.5;

    let neighborPointsCount = 0;
    const midPt = [
      (pathCoords[i][0] + pathCoords[i + 1][0]) * 0.5,
      (pathCoords[i][1] + pathCoords[i + 1][1]) * 0.5
    ];

    for (let j = 0; j < pathCoords.length; j++) {
      if (getMetersBetween(midPt, pathCoords[j]) <= 160) {
        neighborPointsCount++;
      }
    }

    const straightBonus = segLen >= 25 && segLen <= 220 ? 1.35 : 1.0;
    const busyScore = (neighborPointsCount * 1.4 + Math.min(segLen, 140) * 0.04) * straightBonus;

    samples.push({
      meters: midMeters,
      score: busyScore
    });

    accMeters += segLen;
  }

  if (accMeters < 350) {
    return [Math.max(120, accMeters * 0.45)];
  }

  const minSpacingMeters = Math.max(450, accMeters * 0.25);
  const ranked = [...samples].sort((a, b) => b.score - a.score);
  const chosenMeters = [];

  for (const cand of ranked) {
    if (cand.meters < 180 || cand.meters > accMeters - 180) continue;
    const tooClose = chosenMeters.some(existing => Math.abs(existing - cand.meters) < minSpacingMeters);
    if (!tooClose) {
      chosenMeters.push(cand.meters);
      if (chosenMeters.length >= MAX_CONGESTION_PER_ROUTE) break;
    }
  }

  if (chosenMeters.length === 0) {
    chosenMeters.push(accMeters * 0.35);
    if (accMeters >= 900) {
      chosenMeters.push(accMeters * 0.72);
    }
  }

  return chosenMeters.sort((a, b) => a - b);
}

function resetRoadEventsForSession(pathCoords = []) {
  roadEventsState.activeEvent = null;
  roadEventsState.occurrencesInRoute = 0;
  roadEventsState.targetMetersList = computeBusyTrafficMetersForRoute(pathCoords);
  roadEventsState.triggeredSlots = roadEventsState.targetMetersList.map(() => false);
  roadEventBanner.style.display = 'none';
}

function triggerCongestionEvent(nowMs = performance.now(), bypassRouteCap = false) {
  if (!eventsEnabled) return null;
  if (!bypassRouteCap && roadEventsState.occurrencesInRoute >= MAX_CONGESTION_PER_ROUTE) {
    return null;
  }
  roadEventsState.occurrencesInRoute++;
  roadEventsState.activeEvent = {
    ...roadEventsState.config,
    startMs: nowMs,
    endMs: nowMs + roadEventsState.config.duracaoMs
  };
  return roadEventsState.activeEvent;
}

function updateRoadEvents(nowMs) {
  if (!eventsEnabled || !map || isLineFinished) {
    roadEventsState.activeEvent = null;
    roadEventBanner.style.display = 'none';
    return null;
  }

  if (roadEventsState.activeEvent && nowMs >= roadEventsState.activeEvent.endMs) {
    roadEventsState.activeEvent = null;
  }

  const totalMetersMoved = distanceCoveredKm * 1000;
  const movingStep = Math.abs(currentSpeedKmh) > 1.5 && (currentGameMode === 'free' || isTripActive);

  if (
    movingStep &&
    !roadEventsState.activeEvent &&
    roadEventsState.occurrencesInRoute < MAX_CONGESTION_PER_ROUTE &&
    Array.isArray(roadEventsState.targetMetersList)
  ) {
    for (let i = 0; i < roadEventsState.targetMetersList.length; i++) {
      if (!roadEventsState.triggeredSlots[i] && totalMetersMoved >= roadEventsState.targetMetersList[i]) {
        roadEventsState.triggeredSlots[i] = true;
        triggerCongestionEvent(nowMs, false);
        break;
      }
    }
  }

  const ev = roadEventsState.activeEvent;
  if (ev) {
    const secLeft = Math.max(0, Math.ceil((ev.endMs - nowMs) / 1000));
    roadEventBanner.style.display = 'flex';
    const titleEl = document.getElementById('roadEventTitle');
    const subEl = document.getElementById('roadEventSub');
    if (titleEl) {
      titleEl.textContent = `${ev.titulo} (${roadEventsState.occurrencesInRoute}/${MAX_CONGESTION_PER_ROUTE}) • Máx ${ev.limiteKmh} km/h (${secLeft}s)`;
    }
    if (subEl) subEl.textContent = ev.detalhe;
    return ev.limiteKmh;
  } else {
    roadEventBanner.style.display = 'none';
    return null;
  }
}

const nextStopBanner = document.createElement('div');
nextStopBanner.className = 'next-stop-banner';
nextStopBanner.id = 'nextStopBanner';
nextStopBanner.innerHTML = `<span>🚏 Próxima parada: <strong id="nextStopPlaceName">---</strong></span> <span class="stop-dist" id="nextStopDistText"></span>`;
document.body.appendChild(nextStopBanner);

const stopPlaceNameCache = new Map();
let lastFetchedStopKey = '';

async function resolveStopPlaceName(stop) {
  if (!stop || !Array.isArray(stop.coords)) return stop?.nome || 'Ponto de parada';
  const key = `${stop.coords[1].toFixed(5)},${stop.coords[0].toFixed(5)}`;
  if (stopPlaceNameCache.has(key)) return stopPlaceNameCache.get(key);
  if (lastFetchedStopKey === key) return stop.nome || 'Buscando local...';
  lastFetchedStopKey = key;

  // Em economia, o nome já cadastrado do ponto basta: nenhuma consulta
  // de rede só para enfeitar o banner durante a viagem.
  if (economyModeEnabled() && stop.nome) {
    stopPlaceNameCache.set(key, stop.nome);
    return stop.nome;
  }
  try {
    const label = await cachedEconomyFetchJson(
      economyCacheKey('stop-place', key), 30 * 24 * 60 * 60 * 1000, async () => {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${stop.coords[1]}&lon=${stop.coords[0]}&zoom=17&addressdetails=1`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const addr = data.address || {};
        const road = addr.road || addr.pedestrian || addr.suburb || addr.neighbourhood || data.name || stop.nome;
        return road ? String(road) : (stop.nome || 'Ponto de parada');
      });
    stopPlaceNameCache.set(key, label);
    return label;
  } catch (e) {
    const fallback = stop.nome || 'Ponto de parada';
    stopPlaceNameCache.set(key, fallback);
    return fallback;
  }
}

function updateNextStopBanner(progressMeters) {
  if (currentGameMode !== 'line' || !isTripActive || isLineFinished || !ENABLE_ROUTE_STOPS || activeStops.length === 0) {
    nextStopBanner.style.display = 'none';
    return;
  }
  const upcoming = getNextStop(progressMeters);
  if (!upcoming) {
    nextStopBanner.style.display = 'none';
    return;
  }
  const distMeters = Math.max(0, Math.round(upcoming.routeMeters - progressMeters));
  const key = `${upcoming.coords[1].toFixed(5)},${upcoming.coords[0].toFixed(5)}`;
  const cachedName = stopPlaceNameCache.get(key);
  const nameEl = document.getElementById('nextStopPlaceName');
  const distEl = document.getElementById('nextStopDistText');

  if (!cachedName && lastFetchedStopKey !== key) {
    resolveStopPlaceName(upcoming).then((resolved) => {
      if (nameEl) nameEl.textContent = resolved;
    });
  }

  if (nameEl) nameEl.textContent = cachedName || upcoming.nome || 'Ponto de parada';
  if (distEl) distEl.textContent = distMeters >= 1000 ? `(${(distMeters / 1000).toFixed(2)} km)` : `(${distMeters} m)`;
  nextStopBanner.style.display = 'flex';
}

const gpsTurnBanner = document.createElement('div');
gpsTurnBanner.className = 'gps-turn-banner';
gpsTurnBanner.id = 'gpsTurnBanner';
gpsTurnBanner.innerHTML = `
  <span class="gps-turn-icon" id="gpsTurnIcon">⬆</span>
  <div class="gps-turn-text-group">
    <span class="gps-turn-action" id="gpsTurnAction">Siga em frente</span>
    <span class="gps-turn-dist" id="gpsTurnDist">-- m</span>
  </div>
`;
document.body.appendChild(gpsTurnBanner);

const alertToast = document.createElement('div');
alertToast.className = 'alert-toast';
document.body.appendChild(alertToast);

let toastTimeoutId = null;
function showAlert(message, isRadiusWarning = false) {
  alertToast.textContent = message;
  alertToast.classList.toggle('warning-radius', Boolean(isRadiusWarning));
  alertToast.style.display = 'block';
  if (toastTimeoutId) clearTimeout(toastTimeoutId);
  toastTimeoutId = null;
  if (!gameIsPaused()) {
    toastTimeoutId = setTimeout(() => {
      alertToast.style.display = 'none';
      alertToast.classList.remove('warning-radius');
      toastTimeoutId = null;
    }, 2600);
  }
}

const COLOR_PRESETS = {
  'vermelho': { name: 'Vermelho', bodyColor: '#ff2c2c', stripeColor: '#ff2c2c' },
  'azul': { name: 'Azul', bodyColor: '#1883ff', stripeColor: '#1883ff' },
  'laranja': { name: 'Laranja', bodyColor: '#ea580c', stripeColor: '#ffff00' },
  'amarelo': { name: 'Amarelo', bodyColor: '#eab308', stripeColor: '#ffffff' },
  'verde': { name: 'Verde', bodyColor: '#16a34a', stripeColor: '#ffffff' },
  'branco': { name: 'Branco', bodyColor: '#ffffff', stripeColor: '#ffffff' },
  'preto': { name: 'Preto', bodyColor: '#000000', stripeColor: '#000000' },
  'trem_laranja': { name: 'Trem Laranja', bodyColor: '#2A1974', stripeColor: '#EA7302' },
  'bhtrans_azul': { name: 'Azul BHTrans', bodyColor: '#1d5fa7', stripeColor: '#e2e8f0' },
  'metro_laranja_azul': { name: 'Metropolitano (Laranja/Azul)', bodyColor: '#f97316', stripeColor: '#1e3a8a' },
  'municipal_ibirite': { name: 'Municipal Ibirité (Azul/Branco)', bodyColor: '#1976c9', stripeColor: '#ffffff' },
  'vermelho_vivo': { name: 'Vermelho Rodoviário', bodyColor: '#dc2626', stripeColor: '#0f172a' }
};

const CATEGORY_MODEL_CATALOG = [
  { id: 'urbano', name: 'Urbano (Convencional)', category: 'urbano', lengthScale: 1.0, roofType: 'vip', hatchCount: 1 },
  { id: 'move', name: 'MOVE / Padron', category: 'move', lengthScale: 1.12, roofType: 'move', hatchCount: 2 },
  { id: 'metropolitano', name: 'Metropolitano', category: 'metropolitano', lengthScale: 1.15, roofType: 'millennium', hatchCount: 2 },
  { id: 'rodoviario', name: 'Rodoviário', category: 'rodoviario', lengthScale: 1.2, roofType: 'rodoviario', hatchCount: 2 }
];

const CATEGORY_MODEL_MAP = CATEGORY_MODEL_CATALOG.reduce((acc, m) => {
  acc[m.id] = m;
  return acc;
}, {});

function getModelMeta(categoryOrId) {
  const key = String(categoryOrId || '').toLowerCase();
  if (key === 'municipal_ibirite' || key === 'bhtrans') return CATEGORY_MODEL_MAP['urbano'];
  if (CATEGORY_MODEL_MAP[key]) return CATEGORY_MODEL_MAP[key];
  if (key.includes('rodov')) return CATEGORY_MODEL_MAP['rodoviario'];
  if (key.includes('metro')) return CATEGORY_MODEL_MAP['metropolitano'];
  if (key.includes('move') || key.includes('brt')) return CATEGORY_MODEL_MAP['move'];
  return CATEGORY_MODEL_MAP['urbano'];
}

function getLinesDatabase() {
  return window.linesDatabase || {};
}


// ============================================================
// HORÁRIOS E ITINERÁRIO (SÓ MODO LINHA)
// Quadros publicados consultados em 22/12/2026. Metropolitanas:
// quadros rotulados DER-MG/SEINFRA em página pública de consulta
// (a consulta oficial do DER é por formulário); BH: dados abertos
// PBH/SUMOB (CC BY), horários atualizados em 07/12/2026 na fonte.
// Nada foi extraído de dentro do Ótimo+App. Linha sem quadro
// confiável fica como "horário não cadastrado", sem inventar.
// O carro oficial sai a qualquer momento que o Fagner entrar:
// o quadro é referência do período/intervalo, nunca uma espera.
// ============================================================
const LINE_SCHEDULES = {
  '303M': { origin:'Terminal Ibirité', durationMin:91, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026',
    weekday:'05:00 05:20 05:40 06:00 06:20 06:40 07:00 07:20 07:40 08:00 08:40 09:40 10:40 11:40 12:40 13:40 14:40 15:10 15:40 15:50 16:10 16:25 16:40 16:55 17:10 17:25 17:40 17:55 18:10 18:30 18:50 19:20 20:00 21:00 22:20',
    saturday:'05:00 05:24 05:48 06:12 06:36 07:00 07:24 07:48 08:12 08:55 09:50 10:45 11:45 12:40 13:35 14:30 15:25 16:20 17:10 18:10 19:10 20:20 22:10',
    sunday:'05:10 05:40 06:20 07:05 08:15 09:25 10:35 11:30 12:20 13:10 14:20 15:30 16:40 17:50 19:00 20:00',
    itinerary:'Terminal Ibirité → Rodovia Renato Azeredo → Rua Nelson Pinheiro → Av. São Paulo → Rua Ismael Silveira → Rua Arthur Campos → Rua Geni Negrão de Lima → Rua Otacílio Negrão de Lima → Praça Nossa Senhora das Graças → Rua José Maria Taitson → Av. São Paulo (MG-040) → Av. Ibirité → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. Afonso Vaz de Melo → Av. Sinfrônio Brochado → Av. Olinto Meireles → Av. Tito Fulgêncio → Av. Gal. David Sarnoff → Praça Papa João XXIII → Trincheira do Itaú → Av. Babita Camargos → Complexo Viário do Água Branca → Estação Eldorado → retorno pelo trajeto cadastrado' },
  '301C': { origin:'Terminal Ibirité', durationMin:125, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026',
    weekday:'04:00 04:30 04:40 04:47 04:54 05:01 05:08 05:15 05:22 05:29 05:36 05:43 05:50 06:00 06:10 06:15 06:25 06:30 06:35 06:40 06:50 06:57 07:04 07:16 07:28 07:40 07:52 08:08 08:20 08:30 08:45 09:00 09:15 09:30 09:45 10:00 10:15 10:30 10:45 11:00 11:12 11:24 11:36 11:48 12:00 12:24 12:36 12:48 13:00 13:15 13:30 13:55 14:15 14:30 14:45 15:00 15:07 15:14 15:21 15:28 15:35 15:42 15:49 15:56 16:10 16:24 16:31 16:45 16:59 17:13 17:20 17:27 17:41 17:48 17:55 18:02 18:15 18:30 18:45 19:00 19:20 19:40 20:10 20:40 21:10 21:40 22:10 23:10',
    saturday:'04:40 05:00 05:15 05:30 05:45 06:00 06:15 06:30 06:45 07:00 07:20 07:40 08:00 08:20 08:40 09:00 09:25 09:50 10:15 10:40 11:05 11:30 11:55 12:20 12:45 13:10 13:35 14:00 14:25 14:50 15:15 15:40 16:05 16:30 16:55 17:20 17:45 18:10 18:35 19:00 19:30 20:00 20:30 21:00 21:30 22:00',
    sunday:'05:20 05:40 06:00 06:20 06:40 07:00 07:30 08:00 08:30 09:00 09:30 10:10 10:50 11:35 12:20 13:05 13:50 14:35 15:20 16:05 16:50 17:30 18:00 18:30 19:00 19:30 20:00',
    itinerary:'Terminal Ibirité → Rodovia Renato Azeredo → Av. Pinheiros → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. Afonso Vaz de Melo → Av. Sinfrônio Brochado → Av. Olinto Meireles → Av. Tito Fulgêncio → Av. Gal. David Sarnoff → Av. Amazonas → Av. Olegário Maciel (ponto final em BH) → retorno pela Av. Amazonas e pelo trajeto cadastrado' },
  '306R': { origin:'Terminal Ibirité', durationMin:90, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026',
    weekday:'04:55 05:10 05:20 05:30 05:40 05:50 06:00 06:10 06:20 06:30 06:40 06:50 07:00 07:12 07:24 07:36 07:48 08:20 09:10 10:20 11:20 12:20 13:20 14:20 14:45 15:10 15:30 15:45 16:00 16:12 16:24 16:36 16:48 17:00 17:15 17:30 17:50 18:20 19:10 20:15 21:40',
    saturday:'05:20 06:30 07:30 09:40 11:50 14:00 16:10 18:20 20:00',
    sunday:'05:20 07:30 09:40 11:50 14:00 16:10 18:20 20:00',
    itinerary:'Terminal Ibirité → Rodovia Renato Azeredo → Av. Pinheiros → Rua Júlio Mesquita → Av. Nélio Cerqueira → Av. Expedito de Faria Tavares → Av. Solferina Ricci Pace → Av. Waldyr Soeiro Emrich → Via do Minério → Anel Rodoviário → BR-356 → BH Shopping → retorno pela BR-356, Anel Rodoviário, Via do Minério e pelo trajeto cadastrado' },
  '300C': { origin:'Terminal Ibirité', durationMin:115, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026; sem operação sábado/domingo na fonte',
    weekday:'05:35 05:55 06:20 06:45 16:17 16:38 16:52 17:34', saturday:'', sunday:'',
    itinerary:'Terminal Ibirité → Via Expressa / Av. Tereza Cristina → Av. Amazonas → Rua dos Tupinambás → Av. Olegário Maciel (ponto final em BH) → retorno pela Av. Amazonas, Via Expressa e pelo trajeto cadastrado' },
  '313M': { origin:'Terminal Sarzedo', durationMin:130, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026',
    weekday:'04:20 04:40 04:50 05:00 05:10 05:20 05:38 05:47 05:55 06:03 06:11 06:19 06:27 06:35 06:43 06:51 06:59 07:12 07:24 07:36 07:48 08:00 08:15 08:30 08:45 09:00 09:20 09:40 10:00 10:20 10:40 11:00 11:20 11:40 12:00 12:15 12:30 12:45 13:00 13:15 13:30 13:45 14:00 14:15 14:30 14:43 15:10 15:36 15:48 16:00 16:12 16:24 16:36 16:48 17:00 17:12 17:24 17:36 17:48 18:15 18:30 18:45 19:00 19:20 19:40 20:00 20:20 20:40 21:00 21:30 22:00 22:35 23:10',
    saturday:'04:40 05:00 05:19 05:38 05:55 06:12 06:30 06:48 07:06 07:23 07:40 08:00 08:20 08:40 09:00 09:23 09:46 10:09 10:32 10:55 11:20 11:45 12:10 12:35 13:00 13:25 13:50 14:15 14:40 15:05 15:30 15:55 16:20 16:45 17:10 17:35 18:00 18:30 19:00 19:35 20:10 20:45 21:20 22:00 22:40',
    sunday:'05:10 05:50 06:25 07:00 07:40 08:20 09:00 09:40 10:20 11:00 11:40 12:20 13:00 13:40 14:20 15:00 15:40 16:20 16:55 17:30 18:05 18:40 19:15 19:50 20:30 21:10 21:50 22:30',
    itinerary:'Terminal Sarzedo → MG-040 → Trevo de Sarzedo → MG-040 → Av. São Paulo → Rua Ismael da Silveira → Rua Arthur Campos → Rua Geni Negrão de Lima → Rua Otacílio Negrão de Lima → Praça Nossa Senhora das Graças → Viaduto da Rede → Rua José Maria Taitson → Av. São Paulo → MG-040 → Rua Noraldino de Lima → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. Afonso Vaz de Melo → Av. Sinfrônio Brochado → Av. Olinto Meireles → Viaduto Santa Margarida → Av. Tito Fulgêncio → Av. Gal. David Sarnoff → Praça Papa João XXIII → Av. Babita Camargos → Complexo Viário Água Branca → Estação Eldorado → retorno pelo trajeto cadastrado' },
  '310C': { origin:'Terminal Sarzedo', durationMin:176, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026; pontos projetados removidos por falta de fidelidade das coordenadas; retorno de BH em dias úteis às 16:40 e 18:50 na fonte; sem domingo',
    weekday:'05:10 05:57 06:15 07:50', saturday:'06:10', sunday:'',
    itinerary:'Terminal Sarzedo → Marginal da MG-040 → MG-040 → Retorno antes do Viaduto de Sarzedo → Trevo de Sarzedo → MG-040 → Trevo Masterville → Av. Balneária → Trevo Bairro Canoas → Rotatória Bairro Jardim Rosário → Av. São Paulo → Rodovia Renato Azeredo → Trevo de Ibirité → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. do Canal → Av. Tereza Cristina → Alça de acesso à Rua Campos Sales → Rua Campos Sales → Rua José de Alencar → Av. Amazonas → Rua dos Guajajaras → Rua Santa Catarina → Av. Amazonas → Rua dos Tupinambás → Av. dos Andradas → Av. Bernardo Monteiro (área hospitalar) → Av. dos Andradas → Av. do Contorno → Rua Paracatu → Av. Barbacena → Av. Amazonas → Alça de acesso à Av. Tereza Cristina → Av. Tereza Cristina → Av. do Canal → Rua Antônio Eustáquio Piazza → Av. Bráulio Gomes Nogueira → Rua Júlio Mesquita → Trevo de Ibirité → Rodovia Renato Azeredo → Av. São Paulo → MG-040 → Trevo Masterville → Trevo de Sarzedo → Terminal Sarzedo' },
  '833R': { origin:'Terminal Sarzedo', durationMin:108, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026; sem domingo na fonte',
    weekday:'04:56 07:40 09:55 15:15 17:40 20:05', saturday:'05:00 07:00', sunday:'',
    itinerary:'Terminal Sarzedo → MG-040 → Av. Balneária → Av. São Paulo → Rua Padre José Campos Taitson → Rua Arthur Campos → Av. Otacílio Negrão de Lima → Rua José Maria Taitson → Av. São Paulo → Terminal Ibirité → Av. Pinheiros → Av. Noraldino Lima → Rua Silva Guimarães → Rua Mairiporã → Rua Trem de Ferro → Rua Aristolino Basílio de Oliveira → Rua Dr. Geraldo Starling Soares → Rua Dona Judith de Morais e Barros → Rua Cel. Durval de Barros → Rua das Petúnias → Rua Cel. Salvador Fernandes → Rua Monsenhor Messias → Estação Rio Nilo → Av. Colúmbia → Carrefour Contagem → retorno pelo trajeto cadastrado' },
  '33': { origin:'Estação Barreiro', durationMin:84, source:'Dados abertos PBH/SUMOB (CC BY), horários atualizados em 07/12/2026 na fonte; A=Direta, B=Madrugão',
    weekday:'02:20B 03:20B 04:00 04:27 04:53 05:00 05:07 05:14 05:21 05:28 05:34 05:40 05:47A 05:52 06:00 06:06 06:11A 06:18 06:24 06:32 06:38A 06:44 06:52 07:01 07:10 07:20 07:30 07:40 07:50 07:59 08:10 08:19 08:29 08:38 08:47 08:56 09:06 09:16 09:25 09:34 09:42 09:50 09:57 10:05 10:13 10:20 10:27 10:33 10:41 10:49 10:56 11:03 11:11 11:19 11:27 11:34 11:41 11:48 11:55 12:02 12:10 12:18 12:27 12:36 12:44 12:52 13:02 13:10 13:18 13:27 13:36 13:44 13:52 14:00 14:09 14:17 14:25 14:32 14:40 14:47 14:53 15:00 15:07A 15:12 15:19 15:27A 15:35 15:42 15:51 16:00 16:09A 16:17 16:27 16:36 16:45 16:54 17:04 17:13 17:22 17:32 17:42 17:52 18:05 18:17 18:31 18:44 18:58 19:11 19:21 19:31 19:41 19:51 20:01 20:11 20:22 20:37 20:55 21:10 21:25 21:40 21:55 22:05 22:25 22:45 23:15 23:50 00:20B 01:20B',
    saturday:'02:20B 03:20B 04:00 04:40 05:07 05:29 05:53 06:08 06:23 06:38 06:53 07:08 07:23 07:38 07:53 08:08 08:23 08:38 08:53 09:08 09:27 09:47 10:07 10:27 10:47 11:07 11:22 11:37 11:52 12:07 12:22 12:37 12:52 13:07 13:27 13:45 14:00 14:19 14:38 14:57 15:17 15:37 15:57 16:07 16:27 16:47 17:07 17:27 17:47 18:07 18:27 18:55 19:30 20:05 20:40 21:10 21:45 22:25 23:05 23:50 00:20B 01:20B',
    sunday:'02:20B 03:20B 04:00 04:50 05:15 05:30 05:45 06:00 06:20 06:40 07:00 07:20 07:40 08:00 08:20 08:40 09:00 09:20 09:40 10:00 10:20 10:45 11:15 11:45 12:15 12:45 13:15 13:45 14:15 14:45 15:15 15:45 16:15 16:40 17:05 17:25 17:45 18:05 18:25 18:45 19:15 19:45 20:15 20:45 21:15 21:45 22:15 22:45 23:10 23:50 00:20B 01:20B',
    itinerary:'Estação Barreiro → Av. Teresa Cristina → Av. Tito Fulgêncio → Av. Gal. David Sarnoff → Av. Amazonas → Av. Augusto de Lima → Rua Goiás → Av. Professor Alfredo Balena → Praça Hugo Werneck → Av. Professor Alfredo Balena → Rua dos Guajajaras → Av. Álvares Cabral → Rua Gonçalves Dias → Av. Amazonas → Av. Gal. David Sarnoff → Av. Tito Fulgêncio → Av. Teresa Cristina → Estação Barreiro' },
  '329': { origin:'Estação Barreiro', durationMin:38, source:'Dados abertos PBH/SUMOB (CC BY), horários atualizados em 07/12/2026 na fonte',
    weekday:'04:30 04:50 05:10 05:30 05:50 06:10 06:30 06:50 07:10 07:30 07:50 08:10 08:40 09:10 09:40 10:10 10:40 11:00 11:25 11:50 12:15 12:40 13:10 13:40 14:10 14:40 15:10 15:40 16:10 16:30 16:50 17:10 17:30 17:50 18:10 18:30 18:50 19:10 19:40 20:10 20:40 21:10 21:40 22:10 22:40 23:10 23:45',
    saturday:'04:00 04:40 05:10 05:40 06:10 06:30 06:50 07:10 07:30 07:50 08:10 08:30 08:50 09:10 09:40 10:10 10:40 11:10 11:30 11:50 12:10 12:30 12:50 13:10 13:40 14:10 14:40 15:10 15:40 16:10 16:40 17:10 17:40 18:10 18:40 19:10 19:40 20:10 20:40 21:10 21:40 22:10 22:40 23:10 23:40',
    sunday:'04:30 05:00 05:30 06:00 06:30 07:00 07:30 08:00 08:30 09:00 09:30 10:00 10:30 11:00 11:30 12:00 12:30 13:00 13:30 14:00 14:30 15:00 15:30 16:00 16:30 17:00 17:30 18:00 18:30 19:00 19:30 20:00 20:30 21:00 21:30 22:00 22:30 23:00 23:30',
    itinerary:'Estação Barreiro → Av. Afonso Vaz de Melo → Av. do Canal → Rua Antônio Eustáquio Piazza → Rua Bráulio Gomes Nogueira → Rua Caetano de Vasconcelos → Rua Antônio Eustáquio Piazza → Rua Lupércio Paixão → Av. Nélio Cerqueira → Rua Júlio Mesquita → Rua Silva Guimarães → Rua Mairiporã → Rua Trem de Ferro → Rua Sebastião dos Santos → Rua Coronel Antônio Pereira de Matos → Rua das Perpétuas → Rua Dr. Geraldo Starling Soares → Rua Silva Guimarães → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. Afonso Vaz de Melo → Av. Sinfrônio Brochado → Av. Visconde de Ibituruna → Av. Afonso Vaz de Melo → Estação Barreiro' }
};
let activeSchedule = null;
function scheduleEscapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function scheduleDayTypeForDate(date = new Date()) {
  const day = date.getDay();
  return day === 0 ? 'sunday' : (day === 6 ? 'saturday' : 'weekday');
}
function scheduleDayLabel(dayType) {
  return dayType === 'saturday' ? 'Sábado' : (dayType === 'sunday' ? 'Domingo/feriado' : 'Dia útil');
}
function parseScheduleTimes(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).map(label => {
    const m = label.match(/^(\d{1,2}):(\d{2})([A-Z])?$/i);
    if (!m) return null;
    let minutes = Number(m[1]) * 60 + Number(m[2]);
    if (minutes < 180) minutes += 1440; // madrugada do mesmo dia de operação
    return { label, minutes };
  }).filter(Boolean).sort((a,b) => a.minutes - b.minutes);
}
function normalizeScheduleLineKey(lineKey) {
  const key = String(lineKey || '');
  if (key.startsWith('329')) return '329';
  return key;
}
function getLineSchedule(lineKey) {
  return LINE_SCHEDULES[normalizeScheduleLineKey(lineKey)] || null;
}
function scheduleDepartures(lineKey, dayType) {
  const schedule = getLineSchedule(lineKey);
  return schedule ? parseScheduleTimes(schedule[dayType]) : [];
}
function nextScheduleDepartures(departures, nowMinutes, count = 5) {
  const list = Array.isArray(departures) ? departures : [];
  if (!list.length) return [];
  let now = Number(nowMinutes) || 0;
  if (now < 180) now += 1440;
  const next = list.filter(d => d.minutes >= now).slice(0, count);
  if (next.length) return next;
  return list.slice(0, count).map(d => ({ ...d, nextDay: true }));
}
function nearestScheduleDeparture(departures, nowMinutes) {
  const list = Array.isArray(departures) ? departures : [];
  if (!list.length) return null;
  let now = Number(nowMinutes) || 0;
  if (now < 180) now += 1440;
  return list.reduce((best, d) => Math.abs(d.minutes - now) < Math.abs(best.minutes - now) ? d : best, list[0]);
}
function scheduleIntervalMinutes(departures, chosenMinutes) {
  const list = Array.isArray(departures) ? departures : [];
  if (list.length < 2) return null;
  const idx = list.findIndex(d => d.minutes === chosenMinutes);
  if (idx >= 0 && idx < list.length - 1) return list[idx + 1].minutes - list[idx].minutes;
  if (idx > 0) return list[idx].minutes - list[idx - 1].minutes;
  return list[1].minutes - list[0].minutes;
}
function scheduleAuxSpacingMeters(intervalMinutes, avgSpeedKmh) {
  const interval = Number(intervalMinutes);
  const speed = Number(avgSpeedKmh);
  if (!Number.isFinite(interval) || interval <= 0 || !Number.isFinite(speed) || speed <= 0) return 4000;
  return Math.max(900, Math.round(speed * 1000 * interval / 60));
}
function scheduleStatusLabel(deltaMinutes) {
  const delta = Number(deltaMinutes) || 0;
  if (delta > 2) return `adiantado ${Math.round(delta)} min`;
  if (delta < -2) return `atrasado ${Math.round(Math.abs(delta))} min`;
  return 'no horário';
}
function formatScheduleMinutes(minutes) {
  const total = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
  return String(Math.floor(total / 60)).padStart(2,'0') + ':' + String(total % 60).padStart(2,'0');
}
function selectedScheduleDayType() {
  const sel = document.getElementById('selectScheduleDayType');
  return sel && sel.value !== 'auto' ? sel.value : scheduleDayTypeForDate();
}
function updateSchedulePanel() {
  const panel = document.getElementById('schedulePanelBody');
  const lineSel = document.getElementById('selectLine');
  if (!panel || !lineSel) return;
  const lineKey = lineSel.value;
  const schedule = getLineSchedule(lineKey);
  const dayType = selectedScheduleDayType();
  if (!schedule) {
    panel.innerHTML = '<div><strong>Horário não cadastrado</strong> para esta linha. O trajeto e os pontos cadastrados continuam valendo, e os auxiliares mantêm o espaçamento anterior de 4 km.</div>';
    return;
  }
  const departures = scheduleDepartures(lineKey, dayType);
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const next = nextScheduleDepartures(departures, nowMinutes, 5);
  const nearest = nearestScheduleDeparture(departures, nowMinutes);
  const interval = nearest ? scheduleIntervalMinutes(departures, nearest.minutes) : null;
  const db = getLinesDatabase();
  const lineData = db[lineKey] || {};
  const rawStops = Array.isArray(lineData.paradas) && lineData.paradas.length ? lineData.paradas : lineData.pontos;
  const stopNames = Array.isArray(rawStops) ? rawStops.map(p => p && p.nome).filter(Boolean) : [];
  const timesHtml = departures.length
    ? departures.map(d => `<span>${scheduleEscapeHtml(d.label)}</span>`).join('')
    : '<span>sem saídas neste tipo de dia</span>';
  panel.innerHTML = `
    <div>Saídas de <strong>${scheduleEscapeHtml(schedule.origin)}</strong> • ${scheduleDayLabel(dayType)}</div>
    <div class="schedule-next">${next.length ? 'Próximas saídas: ' + next.map(d => scheduleEscapeHtml(d.label) + (d.nextDay ? ' (dia seguinte)' : '')).join(' • ') : 'Sem saídas neste tipo de dia.'}</div>
    <div>O carro oficial <strong>sai na hora que você entrar</strong>, sem esperar a próxima saída. ${nearest ? `Referência mais próxima: <strong>${scheduleEscapeHtml(nearest.label)}</strong>${interval ? ` • intervalo neste período: <strong>${interval} min</strong> (auxiliares por esse intervalo)` : ''}.` : ''}</div>
    <details><summary>Quadro completo (${departures.length} saídas)</summary><div class="schedule-times">${timesHtml}</div></details>
    <details><summary>Itinerário rua a rua</summary><div class="schedule-route">${scheduleEscapeHtml(schedule.itinerary)}</div></details>
    <details><summary>Pontos cadastrados (${stopNames.length})</summary><div class="schedule-route">${stopNames.length ? stopNames.map((n,i) => `${i+1}. ${scheduleEscapeHtml(n)}`).join('<br>') : 'Pontos não cadastrados no trajeto atual desta linha.'}</div></details>
    <div class="schedule-source">Fonte: ${scheduleEscapeHtml(schedule.source)}.</div>`;
}
function configureActiveSchedule(lineKey, pathCoords, isRoadLine) {
  const schedule = getLineSchedule(lineKey);
  if (!schedule) { activeSchedule = null; updateScheduleHud(); return null; }
  const dayType = selectedScheduleDayType();
  const departures = scheduleDepartures(lineKey, dayType);
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const reference = nearestScheduleDeparture(departures, nowMinutes);
  const intervalMinutes = reference ? scheduleIntervalMinutes(departures, reference.minutes) : null;
  let totalKm = 0;
  if (Array.isArray(pathCoords)) {
    for (let i = 1; i < pathCoords.length; i++) totalKm += getMetersBetween(pathCoords[i-1], pathCoords[i]) / 1000;
  }
  const avgSpeedKmh = schedule.durationMin && totalKm > 0
    ? Math.max(10, Math.min(45, totalKm / (schedule.durationMin / 60)))
    : (isRoadLine ? 35 : 22);
  activeSchedule = {
    lineKey, dayType, departures,
    referenceLabel: reference ? reference.label : null,
    referenceMinutes: reference ? reference.minutes : nowMinutes,
    intervalMinutes,
    avgSpeedKmh,
    auxSpacingMeters: scheduleAuxSpacingMeters(intervalMinutes, avgSpeedKmh),
    startedAtMs: null,
    startClockMinutes: nowMinutes
  };
  updateScheduleHud();
  return activeSchedule;
}
function updateScheduleHud() {
  if (gameIsPaused()) return;
  const el = document.getElementById('scheduleHudText');
  if (!el) return;
  if (!activeSchedule) { el.textContent = 'Horário não cadastrado'; return; }
  if (!activeSchedule.startedAtMs) {
    el.textContent = `Sai na hora • referência ${activeSchedule.referenceLabel || '--:--'}${activeSchedule.intervalMinutes ? ` • intervalo ${activeSchedule.intervalMinutes} min` : ''}`;
    return;
  }
  const elapsedMin = Math.max(0, (Date.now() - activeSchedule.startedAtMs) / 60000) * Math.max(1, speedMultiplier || 1);
  const clock = formatScheduleMinutes(activeSchedule.startClockMinutes + elapsedMin);
  const expectedMeters = activeSchedule.avgSpeedKmh * 1000 * elapsedMin / 60;
  const actualMeters = (typeof distanceCoveredKm === 'number' ? distanceCoveredKm : 0) * 1000;
  const deltaMinutes = (actualMeters - expectedMeters) / Math.max(1, activeSchedule.avgSpeedKmh * 1000 / 60);
  el.textContent = `Relógio ${clock} • ${scheduleStatusLabel(deltaMinutes)} • ref. ${activeSchedule.referenceLabel || '--:--'}`;
}
window.__scheduleTest = { scheduleDayTypeForDate, parseScheduleTimes, scheduleDepartures, nextScheduleDepartures, scheduleIntervalMinutes, scheduleAuxSpacingMeters, scheduleStatusLabel, getLineSchedule };

function isValidCoordPair(pt) {
  return (
    Array.isArray(pt) &&
    pt.length >= 2 &&
    typeof pt[0] === 'number' &&
    typeof pt[1] === 'number' &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1])
  );
}

function getMetersBetween(coord1, coord2) {
  const [lon1, lat1] = coord1;
  const [lon2, lat2] = coord2;
  const R = 6371e3;
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sanitizePath(rawCoords) {
  if (!Array.isArray(rawCoords)) return [];
  const cleaned = [];
  for (const pt of rawCoords) {
    if (!isValidCoordPair(pt)) continue;
    const pair = [Number(pt[0]), Number(pt[1])];
    if (cleaned.length === 0) {
      cleaned.push(pair);
    } else {
      const prev = cleaned[cleaned.length - 1];
      if (getMetersBetween(prev, pair) > 0.25) {
        cleaned.push(pair);
      }
    }
  }
  return cleaned;
}

function extractCoordinates(rawTrajeto) {
  if (!rawTrajeto) return [];
  if (Array.isArray(rawTrajeto) && rawTrajeto.length > 0 && Array.isArray(rawTrajeto[0]) && typeof rawTrajeto[0][0] === 'number') {
    return sanitizePath(rawTrajeto);
  }
  if (Array.isArray(rawTrajeto) && rawTrajeto[0] && Array.isArray(rawTrajeto[0].features)) {
    const lineFeature = rawTrajeto[0].features.find(f => f.geometry && f.geometry.type === 'LineString');
    if (lineFeature && Array.isArray(lineFeature.geometry.coordinates)) {
      return sanitizePath(lineFeature.geometry.coordinates);
    }
  }
  if (typeof rawTrajeto === 'object' && rawTrajeto !== null) {
    if (rawTrajeto.type === 'FeatureCollection' && Array.isArray(rawTrajeto.features)) {
      const lineFeature = rawTrajeto.features.find(f => f.geometry && f.geometry.type === 'LineString');
      if (lineFeature && Array.isArray(lineFeature.geometry.coordinates)) {
        return sanitizePath(lineFeature.geometry.coordinates);
      }
    }
    if (rawTrajeto.type === 'Feature' && rawTrajeto.geometry && rawTrajeto.geometry.type === 'LineString') {
      return sanitizePath(rawTrajeto.geometry.coordinates || []);
    }
    if (rawTrajeto.type === 'LineString' && Array.isArray(rawTrajeto.coordinates)) {
      return sanitizePath(rawTrajeto.coordinates);
    }
  }
  return [];
}

function saveUserPreferences(patch = {}) {
  try {
    const current = loadUserPreferences();
    const merged = { ...current, ...patch };
    localStorage.setItem(STORAGE_KEY_STATE, JSON.stringify(merged));
  } catch (e) {}
}

function loadUserPreferences() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_STATE);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function sanitizeBusPrefix(rawPrefix, fallback = '38185') {
  const digits = String(rawPrefix || '').replace(/\D/g, '').slice(0, 6);
  return digits.length > 0 ? digits : fallback;
}

function generateSupportPrefix(playerPrefixStr, usedPrefixesSet) {
  const cleanPlayer = sanitizeBusPrefix(playerPrefixStr, '38185');
  const num = parseInt(cleanPlayer, 10);

  if (Number.isFinite(num) && num >= 100) {
    const rangeStart = Math.floor(num / 100) * 100;
    const rangeEnd = rangeStart + 100;

    for (let attempt = 0; attempt < 150; attempt++) {
      const candidateNum = rangeStart + Math.floor(Math.random() * (rangeEnd - rangeStart + 1));
      const candidateStr = String(candidateNum).padStart(cleanPlayer.length, '0');
      if (candidateStr !== cleanPlayer && !usedPrefixesSet.has(candidateStr)) {
        usedPrefixesSet.add(candidateStr);
        return candidateStr;
      }
    }
  }

  for (let i = 100; i <= 999; i++) {
    const fallbackStr = `${cleanPlayer.slice(0, 2)}${i}`;
    if (fallbackStr !== cleanPlayer && !usedPrefixesSet.has(fallbackStr)) {
      usedPrefixesSet.add(fallbackStr);
      return fallbackStr;
    }
  }
  return '38101';
}

const setupModal = document.createElement('div');
setupModal.className = 'setup-modal-overlay';

let colorOptionsHtml = '';
for (const key in COLOR_PRESETS) {
  colorOptionsHtml += `<option value="${key}">${COLOR_PRESETS[key].name}</option>`;
}

const weatherOptionsHtml = `
  <option value="limpo">🌤️ Limpo</option>
  <option value="chuva">🌧️ Chuva Leve</option>
  <option value="neblina">🌫️ Névoa Leve</option>
`;

const eventsOptionsHtml = `
  <option value="on">🚦 Ativado (máx. 2x)</option>
  <option value="off">⛔ Desativado</option>
`;

setupModal.innerHTML = `
  <div class="setup-card" id="cardMainMenu">
    <h2>🚍 Simulador de Ônibus & Trem</h2>
    <div class="mode-selection-box">
      <button class="btn-mode-select" id="btnSelectLineMode">🛣️ Modo Trajeto</button>
      <button class="btn-mode-select" id="btnSelectFreeMode">🗺️ Modo Livre</button>
    </div>
  </div>

  <div class="setup-card" id="cardLineMode" style="display: none;">
    <h2>🛣️ Modo Trajeto</h2>
    <div class="form-group">
      <label>Tipo de Linha de Operação:</label>
      <select id="selectCategoryType">
        <option value="urbano">Linhas Municipais / Metropolitanas</option>
        <option value="rodoviario">Linhas Rodoviárias</option>
      </select>
    </div>
    <div class="form-group">
      <label>Município:</label>
      <select id="selectMunicipioLine"></select>
    </div>
    <div class="form-group">
      <label>Selecione a Linha:</label>
      <select id="selectLine"></select>
    </div>
    <div class="form-group">
      <label>Prefixo do Seu Ônibus (ex: 38185):</label>
      <input type="text" id="inputBusPrefixLine" inputmode="numeric" maxlength="6" value="38185" placeholder="Ex: 38185" />
    </div>
    <div class="schedule-panel" id="schedulePanel">
      <h3>🕐 Horários e itinerário</h3>
      <label>Tipo de dia:</label>
      <select id="selectScheduleDayType">
        <option value="auto">Automático pela data de hoje</option>
        <option value="weekday">Dia útil</option>
        <option value="saturday">Sábado</option>
        <option value="sunday">Domingo/feriado</option>
      </select>
      <div id="schedulePanelBody"></div>
    </div>
    <p style="font-size:0.85rem;color:#94a3b8;margin:4px 0 14px;line-height:1.4;">O engarrafamento acontece 2x durante a rota. O período é sempre dia e o clima é sempre limpo.</p>
    <button class="btn-start-sim" id="btnStartLineMode">Iniciar Viagem</button>
    <button class="btn-back-menu" id="btnBackLine">Voltar</button>
  </div>

  <div class="setup-card" id="cardFreeMode" style="display: none;">
    <h2>🗺️ Modo Livre</h2>
    <div class="form-group">
      <label>Cor do ônibus:</label>
      <select id="selectColorFree">${colorOptionsHtml}</select>
      <div class="free-color-preview" aria-live="polite">
        <span class="free-color-swatch" id="freeColorSwatch" aria-hidden="true"></span>
        <span id="freeColorPreviewText">Cor escolhida para o Modo Livre</span>
      </div>
    </div>
    <div class="form-group">
      <label>Destino inicial (origem) / Pesquisar Local:</label>
      <input type="text" id="inputFreeLocation" value="Avenida Amazonas, Belo Horizonte" />
    </div>
    <div id="freeGpsStopsBox"></div>
    <button type="button" class="btn-add-stop" id="btnAddFreeStop">+ Adicionar parada (até 5)</button>
    <div class="form-group">
      <label>Destino final (opcional — rota tipo GPS):</label>
      <input type="text" id="inputFreeDestination" placeholder="Ex: Conselheiro Lafaiete — vazio = dirigir livre" />
    </div>
    <div class="free-saved-routes">
      <h3>⭐ Rotas salvas</h3>
      <p>Nada é salvo sozinho. A rota só entra aqui quando você tocar em “Salvar esta rota”.</p>
      <input type="text" id="inputFreeSavedRouteName" maxlength="60" placeholder="Nome da rota (opcional)" />
      <button type="button" class="btn-save-free-route" id="btnSaveFreeRoute">⭐ Salvar esta rota</button>
      <div class="free-saved-route-feedback" id="freeSavedRouteFeedback" aria-live="polite"></div>
      <div class="free-saved-route-list" id="freeSavedRouteList"></div>
    </div>
    <button class="btn-start-sim" id="btnStartFreeMode">Iniciar na Rua</button>
    <button class="btn-back-menu" id="btnBackFree">Voltar</button>
  </div>
`;
document.body.appendChild(setupModal);

const cockpitOverlay = document.createElement('div');
cockpitOverlay.className = 'cockpit-pov-overlay';
cockpitOverlay.id = 'cockpitPovOverlay';
cockpitOverlay.innerHTML = `
  <div class="pov-motion-vignette"></div>
  <div class="pov-visor-top"></div>
  <div class="pov-pillar-left"></div>
  <div class="pov-pillar-right"></div>
  <div class="pov-dashboard"></div>
`;
document.body.appendChild(cockpitOverlay);

function getLineMunicipioLabel(lineData) {
  if (!lineData) return 'Não informado';
  if (Array.isArray(lineData.municipios) && lineData.municipios.length > 0) {
    return lineData.municipios.map(m => String(m || '').trim()).filter(Boolean).join(' / ') || 'Não informado';
  }
  const raw = lineData.municipio || lineData.cidade || '';
  const trimmed = String(raw).trim();
  return trimmed || 'Não informado';
}

function getLineMunicipioList(lineData) {
  if (!lineData) return ['Não informado'];
  if (Array.isArray(lineData.municipios) && lineData.municipios.length > 0) {
    const list = lineData.municipios.map(m => String(m || '').trim()).filter(Boolean);
    return list.length > 0 ? list : ['Não informado'];
  }
  const raw = lineData.municipio || lineData.cidade || '';
  const trimmed = String(raw).trim();
  return trimmed ? [trimmed] : ['Não informado'];
}

function refreshMunicipiosDropdown(keysInCategory, db, preferredMunicipio = '') {
  const munSelect = document.getElementById('selectMunicipioLine');
  if (!munSelect) return '';

  const uniqueMunicipios = [];
  const seen = new Set();

  for (const key of keysInCategory) {
    const munList = getLineMunicipioList(db[key]);
    for (const m of munList) {
      const norm = m.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueMunicipios.push(m);
      }
    }
  }

  uniqueMunicipios.sort((a, b) => a.localeCompare(b, 'pt-BR'));

  munSelect.innerHTML = '';

  if (uniqueMunicipios.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhum município encontrado';
    munSelect.appendChild(opt);
    return '';
  }

  uniqueMunicipios.forEach(mun => {
    const opt = document.createElement('option');
    opt.value = mun;
    opt.textContent = mun;
    munSelect.appendChild(opt);
  });

  const prefs = loadUserPreferences();
  const targetMun = preferredMunicipio || prefs.lastMunicipio || '';
  if (targetMun && uniqueMunicipios.some(m => m.toLowerCase() === targetMun.toLowerCase())) {
    const matched = uniqueMunicipios.find(m => m.toLowerCase() === targetMun.toLowerCase());
    munSelect.value = matched;
  } else {
    munSelect.selectedIndex = 0;
  }

  return munSelect.value;
}

function refreshLinesDropdown(preferredMunicipio = '') {
  const select = document.getElementById('selectLine');
  const catSelect = document.getElementById('selectCategoryType');
  const munSelect = document.getElementById('selectMunicipioLine');
  if (!select || !catSelect) return;

  const selectedCategory = catSelect.value;
  const db = getLinesDatabase();
  const keys = Object.keys(db);
  const prefs = loadUserPreferences();

  const categoryKeys = keys.filter(key => {
    const tipo = (db[key].tipo || 'urbano').toLowerCase();
    if (selectedCategory === 'rodoviario') {
      return tipo === 'rodoviario';
    } else {
      return tipo !== 'rodoviario';
    }
  });

  const selectedMunicipio = refreshMunicipiosDropdown(categoryKeys, db, preferredMunicipio) || (munSelect ? munSelect.value : '');

  select.innerHTML = '';

  if (categoryKeys.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhuma linha encontrada nesta categoria';
    select.appendChild(opt);
    return;
  }

  const filteredKeys = selectedMunicipio
    ? categoryKeys.filter(key =>
        getLineMunicipioList(db[key]).some(m => m.toLowerCase() === selectedMunicipio.toLowerCase())
      )
    : categoryKeys;

  if (filteredKeys.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = `Nenhuma linha cadastrada para ${selectedMunicipio}`;
    select.appendChild(opt);
    return;
  }

  filteredKeys.forEach(key => {
    const opt = document.createElement('option');
    opt.value = key;
    const munLabel = getLineMunicipioLabel(db[key]);
    opt.textContent = `${db[key].nome} [${munLabel}]`;
    select.appendChild(opt);
  });

  if (prefs.lastLineKey && Array.from(select.options).some(o => o.value === prefs.lastLineKey)) {
    select.value = prefs.lastLineKey;
  } else if (select.options.length > 0) {
    select.selectedIndex = 0;
  }
  updateSchedulePanel();
}

function inferCategoryFromLine(lineData) {
  if (!lineData) return 'urbano';
  const tipo = (lineData.tipo || '').toLowerCase();
  const nome = (lineData.nome || '').toLowerCase();
  if (tipo === 'rodoviario' || nome.includes('rodovi')) return 'rodoviario';
  if (tipo === 'metropolitano' || nome.includes('metropolitano') || nome.includes('terminal')) return 'metropolitano';
  if (nome.includes('move') || nome.includes('brt')) return 'move';
  return 'urbano';
}

// Cor do ônibus automática no modo linha (sem ele precisar escolher):
// municipal de Ibirité = azul em cima e branco embaixo (foto dele);
// metropolitana = o carro "Trem" que já existe no código;
// Belo Horizonte = carro da BHTRANS (preset Azul BHTrans já existente).
function normalizeLineText(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function classifyLineLivery(lineKey, lineData) {
  if (!lineData) return null;
  const tipo = normalizeLineText(lineData.tipo);
  const nome = normalizeLineText(lineData.nome);
  const municipios = getLineMunicipioList(lineData).map(normalizeLineText);
  const codigo = String(lineKey || '').toUpperCase();
  if (tipo === 'rodoviario' || nome.includes('rodovi')) return null;
  if (tipo === 'metropolitano' || nome.includes('metropolitano') ||
      /^[0-9]{3}[MCR]$/.test(codigo)) {
    return { id: 'metropolitano', presetKey: 'trem_laranja', vehicleType: 'metropolitano_trem', label: 'Metropolitana (carro Trem)' };
  }
  if (municipios.includes('belo horizonte') || nome.includes('bhtrans')) {
    return { id: 'bhtrans', presetKey: 'bhtrans_azul', vehicleType: 'bhtrans', label: 'Belo Horizonte (BHTRANS)' };
  }
  if (municipios.includes('ibirite') &&
      (tipo === 'municipal' || tipo === 'urbano' || tipo === 'convencional' || tipo === '')) {
    return { id: 'municipal_ibirite', presetKey: 'municipal_ibirite', vehicleType: 'municipal_ibirite', label: 'Municipal de Ibirité (azul/branco)' };
  }
  return null;
}

function applySavedPreferencesToUI() {
  const prefs = loadUserPreferences();
  const catSelect = document.getElementById('selectCategoryType');
  const colorLineSelect = document.getElementById('selectColorLine');
  const colorFreeSelect = document.getElementById('selectColorFree');
  const timeLineSelect = document.getElementById('selectTimeModeLine');
  const timeFreeSelect = document.getElementById('selectTimeModeFree');
  const freeLocInput = document.getElementById('inputFreeLocation');
  const prefixLineInput = document.getElementById('inputBusPrefixLine');

  if (prefs.categoryType && catSelect) {
    catSelect.value = prefs.categoryType;
  }
  if (prefs.busPrefix && prefixLineInput) {
    prefixLineInput.value = prefs.busPrefix;
  }
  if (prefs.colorLine && colorLineSelect && COLOR_PRESETS[prefs.colorLine]) {
    colorLineSelect.value = prefs.colorLine;
  }
  if (prefs.colorFree && colorFreeSelect && COLOR_PRESETS[prefs.colorFree]) {
    colorFreeSelect.value = prefs.colorFree;
  }
  if (colorFreeSelect && typeof updateFreeColorPreview === 'function') {
    updateFreeColorPreview(colorFreeSelect.value);
  }
  if (prefs.timeMode && (prefs.timeMode === 'day' || prefs.timeMode === 'night')) {
    if (timeLineSelect) timeLineSelect.value = prefs.timeMode;
    if (timeFreeSelect) timeFreeSelect.value = prefs.timeMode;
  }
  if (typeof prefs.eventsEnabled === 'boolean') {
    eventsEnabled = prefs.eventsEnabled;
  }
  if (prefs.freeLocation && freeLocInput) {
    freeLocInput.value = prefs.freeLocation;
  }

  applyWeatherMode(currentWeatherMode, true);
  setEventsEnabled(eventsEnabled, true);
  refreshLinesDropdown(prefs.lastMunicipio || '');
}

document.getElementById('selectCategoryType').addEventListener('change', (e) => {
  saveUserPreferences({ categoryType: e.target.value });
  refreshLinesDropdown();
});

document.getElementById('selectMunicipioLine').addEventListener('change', (e) => {
  saveUserPreferences({ lastMunicipio: e.target.value });
  refreshLinesDropdown(e.target.value);
});

document.getElementById('selectLine').addEventListener('change', (e) => {
  const db = getLinesDatabase();
  const chosenLine = db[e.target.value];
  const munVal = chosenLine ? getLineMunicipioList(chosenLine)[0] : document.getElementById('selectMunicipioLine')?.value || '';
  saveUserPreferences({ lastLineKey: e.target.value, lastMunicipio: munVal });
  updateSchedulePanel();
});

document.getElementById('selectScheduleDayType')?.addEventListener('change', updateSchedulePanel);

document.getElementById('inputBusPrefixLine').addEventListener('input', (e) => {
  const clean = sanitizeBusPrefix(e.target.value, '38185');
  saveUserPreferences({ busPrefix: clean });
});

function updateFreeColorPreview(colorKey) {
  const preset = COLOR_PRESETS[colorKey] || COLOR_PRESETS.vermelho;
  const swatch = document.getElementById('freeColorSwatch');
  const text = document.getElementById('freeColorPreviewText');
  if (swatch) {
    swatch.style.background = `linear-gradient(to bottom, ${preset.bodyColor} 0 68%, ${preset.stripeColor} 68% 78%, #f8fafc 78% 100%)`;
  }
  if (text) text.textContent = `${preset.name} — fica lembrada neste aparelho`;
}

document.getElementById('selectColorFree').addEventListener('change', (e) => {
  saveUserPreferences({ colorFree: e.target.value });
  updateFreeColorPreview(e.target.value);
  if (currentGameMode === 'free') {
    activePresetKey = e.target.value;
    updateBusMarkerIcon(currentVehicleType, activePresetKey);
  }
});

// Rotas do Modo Livre salvas SOMENTE pelo botão explícito dele.
// Nada aqui roda ao iniciar, carregar ou terminar uma viagem.
const FREE_SAVED_ROUTES_STORAGE_KEY = 'simulador_bus_rotas_livres_salvas_v1';
const FREE_SAVED_ROUTES_MAX = 20;

function normalizeFreeSavedPlace(raw) {
  const name = String(raw && raw.name || '').trim().slice(0, 240);
  if (!name) return null;
  const coords = Array.isArray(raw.coords) && raw.coords.length >= 2 &&
    Number.isFinite(Number(raw.coords[0])) && Number.isFinite(Number(raw.coords[1]))
    ? [Number(raw.coords[0]), Number(raw.coords[1])] : null;
  return { name, coords };
}

function normalizeFreeSavedRoute(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const origin = normalizeFreeSavedPlace(raw.origin);
  const destination = normalizeFreeSavedPlace(raw.destination);
  if (!origin || !destination) return null;
  const stops = (Array.isArray(raw.stops) ? raw.stops : [])
    .map(normalizeFreeSavedPlace).filter(Boolean).slice(0, 5);
  const fallbackName = `${origin.name} → ${destination.name}`;
  return {
    id: String(raw.id || `rota-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    name: String(raw.name || fallbackName).trim().slice(0, 60) || fallbackName.slice(0, 60),
    origin,
    stops,
    destination,
    colorKey: COLOR_PRESETS[raw.colorKey] ? raw.colorKey : 'vermelho',
    createdAt: Number(raw.createdAt) || Date.now()
  };
}

function loadFreeSavedRoutes(storage = localStorage) {
  try {
    const parsed = JSON.parse(storage.getItem(FREE_SAVED_ROUTES_STORAGE_KEY) || '[]');
    return (Array.isArray(parsed) ? parsed : [])
      .map(normalizeFreeSavedRoute).filter(Boolean).slice(0, FREE_SAVED_ROUTES_MAX);
  } catch (e) {
    return [];
  }
}

function persistFreeSavedRoutes(routes, storage = localStorage) {
  const normalized = (Array.isArray(routes) ? routes : [])
    .map(normalizeFreeSavedRoute).filter(Boolean).slice(0, FREE_SAVED_ROUTES_MAX);
  storage.setItem(FREE_SAVED_ROUTES_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

function freeSavedRouteSignature(route) {
  const place = (p) => String(p && p.name || '').trim().toLowerCase();
  return [place(route.origin), ...(route.stops || []).map(place), place(route.destination)].join('|');
}

function saveFreeSavedRoute(route, storage = localStorage) {
  const normalized = normalizeFreeSavedRoute(route);
  if (!normalized) return null;
  const signature = freeSavedRouteSignature(normalized);
  const existing = loadFreeSavedRoutes(storage)
    .filter(item => freeSavedRouteSignature(item) !== signature);
  return persistFreeSavedRoutes([normalized, ...existing], storage);
}

function deleteFreeSavedRoute(id, storage = localStorage) {
  return persistFreeSavedRoutes(
    loadFreeSavedRoutes(storage).filter(route => route.id !== String(id)), storage);
}

function setFreeSavedRouteFeedback(message) {
  const el = document.getElementById('freeSavedRouteFeedback');
  if (el) el.textContent = message || '';
}

function setFreePlaceInputValue(input, place) {
  if (!input || !place) return;
  input.value = place.name;
  input._freePlaceSelection = Array.isArray(place.coords)
    ? { name: place.name, coords: [...place.coords] } : null;
  if (typeof input._syncInitialFieldClear === 'function') input._syncInitialFieldClear();
}

function loadFreeSavedRouteIntoForm(route) {
  const normalized = normalizeFreeSavedRoute(route);
  if (!normalized) {
    setFreeSavedRouteFeedback('Não consegui carregar esta rota. Salve ela de novo, por favor.');
    return false;
  }
  setFreePlaceInputValue(document.getElementById('inputFreeLocation'), normalized.origin);
  setFreePlaceInputValue(document.getElementById('inputFreeDestination'), normalized.destination);
  const stopsBox = document.getElementById('freeGpsStopsBox');
  if (stopsBox) stopsBox.innerHTML = '';
  normalized.stops.forEach((stop) => {
    const row = addFreeStopRow();
    if (row) setFreePlaceInputValue(row.querySelector('input'), stop);
  });
  refreshFreeStopRows();
  const colorSelect = document.getElementById('selectColorFree');
  if (colorSelect) colorSelect.value = normalized.colorKey;
  saveUserPreferences({ colorFree: normalized.colorKey, freeLocation: normalized.origin.name });
  updateFreeColorPreview(normalized.colorKey);
  const nameInput = document.getElementById('inputFreeSavedRouteName');
  if (nameInput) nameInput.value = normalized.name;
  setFreeSavedRouteFeedback(`✅ Rota “${normalized.name}” carregada: ${normalized.origin.name} → ${normalized.destination.name}. Confira acima e toque em Iniciar na Rua.`);
  // Leva a vista para os campos preenchidos (origem/paradas/destino ficam
  // acima das rotas salvas): sem isso parecia que o Carregar não fez nada.
  const freeCard = document.getElementById('cardFreeMode');
  if (freeCard && typeof freeCard.scrollTo === 'function') {
    freeCard.scrollTo({ top: 0, behavior: 'smooth' });
  }
  return true;
}

function renderFreeSavedRoutes() {
  const list = document.getElementById('freeSavedRouteList');
  if (!list) return;
  const routes = loadFreeSavedRoutes();
  list.innerHTML = '';
  if (routes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'free-saved-route-empty';
    empty.textContent = 'Nenhuma rota salva ainda.';
    list.appendChild(empty);
    return;
  }
  routes.forEach((route) => {
    const item = document.createElement('div');
    item.className = 'free-saved-route-item';

    const text = document.createElement('div');
    text.className = 'free-saved-route-text';
    const name = document.createElement('div');
    name.className = 'free-saved-route-name';
    name.textContent = route.name;
    const detail = document.createElement('div');
    detail.className = 'free-saved-route-detail';
    detail.textContent = `${route.origin.name} → ${route.destination.name}` +
      (route.stops.length ? ` • ${route.stops.length} parada${route.stops.length > 1 ? 's' : ''}` : '');
    detail.title = detail.textContent;
    text.append(name, detail);

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn-load-free-route';
    loadBtn.textContent = 'Carregar';
    loadBtn.addEventListener('click', () => {
      const fresh = loadFreeSavedRoutes().find(item => item.id === route.id) || route;
      loadFreeSavedRouteIntoForm(fresh);
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn-delete-free-route';
    deleteBtn.textContent = 'Excluir';
    deleteBtn.setAttribute('aria-label', `Excluir rota ${route.name}`);
    deleteBtn.addEventListener('click', () => {
      deleteFreeSavedRoute(route.id);
      renderFreeSavedRoutes();
      setFreeSavedRouteFeedback(`Rota “${route.name}” excluída.`);
    });

    item.append(text, loadBtn, deleteBtn);
    list.appendChild(item);
  });
}

document.getElementById('btnSaveFreeRoute')?.addEventListener('click', () => {
  const origin = readFreePlaceEntry(document.getElementById('inputFreeLocation'));
  const destination = readFreePlaceEntry(document.getElementById('inputFreeDestination'));
  if (!origin.name || !destination.name) {
    setFreeSavedRouteFeedback('Preencha a origem e o destino final para salvar esta rota.');
    return;
  }
  const nameInput = document.getElementById('inputFreeSavedRouteName');
  const route = normalizeFreeSavedRoute({
    name: nameInput ? nameInput.value.trim() : '',
    origin,
    stops: readFreeStopEntries(),
    destination,
    colorKey: document.getElementById('selectColorFree')?.value || 'vermelho',
    createdAt: Date.now()
  });
  if (!route || !saveFreeSavedRoute(route)) {
    setFreeSavedRouteFeedback('Não consegui salvar agora neste aparelho.');
    return;
  }
  renderFreeSavedRoutes();
  setFreeSavedRouteFeedback(`⭐ Rota “${route.name}” salva neste aparelho.`);
});

renderFreeSavedRoutes();

document.getElementById('inputFreeLocation').addEventListener('change', (e) => {
  saveUserPreferences({ freeLocation: e.target.value.trim() });
});

applySavedPreferencesToUI();
setTimeout(applySavedPreferencesToUI, 250);

const mobileTopBar = document.createElement('div');
mobileTopBar.className = 'mobile-top-bar';
mobileTopBar.id = 'mobileTopBar';
mobileTopBar.style.display = 'none';
mobileTopBar.innerHTML = `
  <span>⏱️ <strong id="miniTimerDisplay" style="color:#10b981; font-family:monospace;">00:00</strong></span>
  <span>📍 <strong id="miniKmDisplay" style="color:#38bdf8;">0.00 km</strong></span>
  <span>🚀 <strong id="miniSpeedDisplay" style="color:#fbbf24;">0</strong> km/h</span>
  <span class="free-cruise-indicator" id="freeCruiseIndicatorMini" title="Cruzeiro automático do Modo Livre">⛴️ 129</span>
  <button class="btn-toggle-hud" id="btnRouteOverviewTop" type="button">🗺️ Rota inteira</button>
  <button class="btn-toggle-hud" id="btnToggleHud">📊 Menu</button>
`;
document.body.appendChild(mobileTopBar);

let hudContainer = document.createElement('div');
hudContainer.className = 'hud';
hudContainer.style.display = 'none';
document.body.appendChild(hudContainer);

hudContainer.innerHTML = `
  <h2>🛣️ Trajeto Operacional</h2>
  <div class="line-badge" id="lineBadgeDisplay">---</div>

  <div class="trip-info-box">
    <div class="trip-km-row">
      <span>Tempo de Viagem:</span>
      <span class="trip-timer-val" id="tripTimerDisplay">00:00</span>
    </div>
    <div class="trip-km-row">
      <span>Percorrido:</span>
      <span class="trip-km-val" id="kmCoveredDisplay">0.00 km</span>
    </div>
    <div class="trip-km-row">
      <span>Horário:</span>
      <span class="schedule-hud" id="scheduleHudText">---</span>
    </div>
  </div>

  <div class="trip-status-badge stopped" id="tripStatusBadge">Aguardando Partida</div>
  <button class="btn-trip-toggle start" id="btnTripToggle">▶️ Dar Entrada na Viagem</button>

  <div class="zoom-controls">
    <button id="btnZoomNear" class="btn-zoom">🚌 Motorista</button>
    <button id="btnZoomFar" class="btn-zoom active">🌐 Longe</button>
    <button id="btnZoomFront" class="btn-zoom" type="button">🚌 Frente</button>
    <button id="btnZoomRoute" class="btn-zoom" type="button">🗺️ Rota inteira</button>
  </div>

  <button class="btn-pace-toggle" id="btnToggleCameraFeel" type="button" aria-pressed="true">🎥 Antecipação de curva: ligada</button>
  <button class="btn-pace-toggle" id="btnToggleTimeMode" type="button">☀️ Dia</button>
  <button class="btn-pace-toggle" id="btnToggleEconomyMode" type="button">🔋 Economia: desligada</button>
  <button class="btn-pace-toggle" id="btnToggleEngineSound" type="button" title="Motor real: gravação do Fagner dentro de um ônibus em 22/12/2026">🔊 Som do motor: ligado</button>
  <button class="btn-pace-toggle" id="btnTogglePace">⚡ Ritmo da Viagem: 1.0x</button>

  <button class="btn-exit-game" id="btnExitGame">🚪 Sair do Jogo</button>
`;

let speedBox = document.createElement('div');
speedBox.className = 'speedometer-container';
speedBox.style.display = 'none';
speedBox.innerHTML = '<span id="speedValue">0</span><span class="speed-unit">km/h</span><span class="free-cruise-indicator" id="freeCruiseIndicator" title="Cruzeiro automático do Modo Livre">⛴️ 129</span>';
document.body.appendChild(speedBox);

const sideMinimapBox = document.createElement('div');
sideMinimapBox.className = 'side-minimap-box';
sideMinimapBox.id = 'sideMinimapBox';
sideMinimapBox.innerHTML = `
  <div class="side-minimap-header">
    <div class="radar-row-line">
      <span class="radar-label-atual">Carro Atual:</span>
      <span class="radar-val-atual" id="radarCurrentBusVal">---</span>
    </div>
    <div class="radar-row-line">
      <span class="radar-label-proximo">Proximo Carro:</span>
      <span class="radar-val-proximo" id="minimapNextBadge">Aguardando</span>
    </div>
  </div>
  <canvas class="side-minimap-canvas" id="sideMinimapCanvas" width="142" height="142"></canvas>
  <div class="side-minimap-footer" id="minimapNextInfo">Aguardando saída</div>
`;
document.body.appendChild(sideMinimapBox);

// ============================================================
// PAUSA AUTOMÁTICA + BOTÃO MANUAL DE APOIO
// ============================================================
const pauseGameButton = document.createElement('button');
pauseGameButton.type = 'button';
pauseGameButton.className = 'btn-pause-game';
pauseGameButton.id = 'btnPauseGame';
pauseGameButton.textContent = '⏸️ Pausar';
pauseGameButton.title = 'Pausar o jogo sem perder o ponto da viagem';
pauseGameButton.setAttribute('aria-label', 'Pausar o jogo');
document.body.appendChild(pauseGameButton);

const gamePauseOverlay = document.createElement('div');
gamePauseOverlay.className = 'game-pause-overlay';
gamePauseOverlay.id = 'gamePauseOverlay';
gamePauseOverlay.setAttribute('role', 'dialog');
gamePauseOverlay.setAttribute('aria-modal', 'true');
gamePauseOverlay.setAttribute('aria-labelledby', 'gamePauseTitle');
gamePauseOverlay.innerHTML = `
  <div class="game-pause-card">
    <div class="game-pause-icon">⏸️</div>
    <h2 id="gamePauseTitle">Jogo pausado</h2>
    <p id="gamePauseReason">A viagem está congelada exatamente neste ponto.</p>
    <button type="button" class="btn-resume-game" id="btnResumeGame">▶️ Continuar de onde estava</button>
  </div>
`;
document.body.appendChild(gamePauseOverlay);

let pendingFreeGpsRecalcAfterPause = null;

function isGameSessionActiveForPause() {
  return typeof setupModal !== 'undefined' &&
    setupModal.style.display === 'none' &&
    !isLineFinished;
}

function pauseReasonText(reason) {
  if (reason === 'manual') {
    return 'Você pausou a viagem. O ônibus, os auxiliares e os relógios estão congelados exatamente neste ponto.';
  }
  return 'Você saiu do jogo por um instante, então pausei tudo automaticamente. Nada andou enquanto você estava fora.';
}

function updatePauseUI() {
  const paused = gameIsPaused();
  const inGame = isGameSessionActiveForPause();
  pauseGameButton.classList.toggle('visible', inGame && !paused);
  gamePauseOverlay.classList.toggle('visible', paused && inGame);
  document.body.classList.toggle('game-paused', paused && inGame);
  if (paused) {
    const reasonEl = document.getElementById('gamePauseReason');
    if (reasonEl) reasonEl.textContent = pauseReasonText(gamePauseState.reason);
  }
}

function clearDrivingInputsForPause() {
  const hadBrakePressed = Boolean(keysPressed.Down);
  keysPressed.Up = false;
  keysPressed.Down = false;
  keysPressed.Left = false;
  keysPressed.Right = false;
  holdBoostActive = false;
  freeWheelHeld = false;
  freeWheelHeldAngleDeg = 0;
  ps4SteerAxis = 0;
  if (typeof ps4ClearPadInputs === 'function') ps4ClearPadInputs();
  document.querySelectorAll('.pressed').forEach((el) => {
    el.classList.remove('pressed');
  });
  // Se ele estava segurando o freio já parado/esperando a ré, ao
  // continuar o ônibus não arranca sozinho. A fase do freio fica
  // guardada; a contagem da ré só volta ao pressionar de novo.
  if (currentGameMode === 'free' && hadBrakePressed) {
    // Freio é comando de parar: ao continuar da pausa, ele termina de
    // parar e fica aguardando acelerar, sem retomar o cruzeiro sozinho.
    freeCruiseEngaged = false;
    freeWaitingAccelerate = true;
  }
}

function pauseGame(reason = 'manual') {
  if (gameIsPaused() || !isGameSessionActiveForPause()) return false;
  if (!pauseClockBegin(gamePauseState, Date.now(), performance.now(), reason)) {
    return false;
  }

  clearDrivingInputsForPause();

  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  if (typeof stopWeatherFrame === 'function') stopWeatherFrame(false);
  if (typeof routeMapTimer !== 'undefined' && routeMapTimer) {
    clearInterval(routeMapTimer);
    routeMapTimer = null;
  }
  if (typeof toastTimeoutId !== 'undefined' && toastTimeoutId) {
    clearTimeout(toastTimeoutId);
    toastTimeoutId = null;
  }
  try { if (map && typeof map.stop === 'function') map.stop(); } catch (e) {}

  // Áudio congela junto: motor, freio e auxiliares silenciam na hora
  // e o contexto inteiro suspende até ele tocar em continuar.
  if (typeof updateEngineSound === 'function') updateEngineSound(0, false, false);
  if (typeof updateBrakeSound === 'function') updateBrakeSound(false, 0);
  if (typeof audioCtx !== 'undefined' && audioCtx &&
      audioCtx.state === 'running') {
    audioCtx.suspend().catch(() => {});
  }

  updatePauseUI();
  if (!document.hidden) {
    try {
      document.getElementById('btnResumeGame')?.focus({ preventScroll: true });
    } catch (e) {}
  }
  return true;
}

function shiftPauseSensitiveTimestamps(wallDurationMs, perfDurationMs) {
  if (tripStartTime) {
    tripStartTime = shiftedPauseTimestampMs(tripStartTime, wallDurationMs);
  }
  if (typeof activeSchedule !== 'undefined' && activeSchedule &&
      activeSchedule.startedAtMs) {
    activeSchedule.startedAtMs = shiftedPauseTimestampMs(
      activeSchedule.startedAtMs, wallDurationMs);
  }
  if (typeof freeGps !== 'undefined' && freeGps.tripStats &&
      freeGps.tripStats.startedAtMs) {
    freeGps.tripStats.startedAtMs = shiftedPauseTimestampMs(
      freeGps.tripStats.startedAtMs, wallDurationMs);
  }
  if (roadEventsState.activeEvent) {
    roadEventsState.activeEvent.startMs = shiftedPauseTimestampMs(
      roadEventsState.activeEvent.startMs, perfDurationMs);
    roadEventsState.activeEvent.endMs = shiftedPauseTimestampMs(
      roadEventsState.activeEvent.endMs, perfDurationMs);
  }
  if (lastOutOfRadiusAlertTime) {
    lastOutOfRadiusAlertTime = shiftedPauseTimestampMs(
      lastOutOfRadiusAlertTime, perfDurationMs);
  }
  if (typeof sameDirTraffic !== 'undefined' &&
      sameDirTraffic.lastCloseAlertTime) {
    sameDirTraffic.lastCloseAlertTime = shiftedPauseTimestampMs(
      sameDirTraffic.lastCloseAlertTime, perfDurationMs);
  }
  if (typeof freeGps !== 'undefined' && freeGps.lastRecalcAtMs) {
    freeGps.lastRecalcAtMs = shiftedPauseTimestampMs(
      freeGps.lastRecalcAtMs, perfDurationMs);
  }
  if (freeTapInstantCooldownUntil) {
    freeTapInstantCooldownUntil = shiftedPauseTimestampMs(
      freeTapInstantCooldownUntil, perfDurationMs);
  }
  if (typeof engineShiftDipUntilMs !== 'undefined' && engineShiftDipUntilMs) {
    engineShiftDipUntilMs = shiftedPauseTimestampMs(
      engineShiftDipUntilMs, perfDurationMs);
  }
  if (typeof lastAirBrakeAtMs !== 'undefined' && lastAirBrakeAtMs) {
    lastAirBrakeAtMs = shiftedPauseTimestampMs(
      lastAirBrakeAtMs, perfDurationMs);
  }
}

function resumeGame() {
  if (!gameIsPaused() || document.hidden) return false;
  const ended = pauseClockEnd(gamePauseState, Date.now(), performance.now());
  if (!ended) return false;

  // Empurra todos os relógios de parede/performance pelo tempo fora:
  // cronômetro, horário da linha, resumo, engarrafamento e alertas
  // continuam do mesmo segundo, sem pular para frente.
  shiftPauseSensitiveTimestamps(ended.wallDurationMs, ended.perfDurationMs);
  lastFrameTime = performance.now();
  lastRenderedFrameAtMs = 0;
  lastWeatherFrameAtMs = 0;
  lastSideMinimapDrawAtMs = 0;
  if (typeof engineLastUpdateAtMs !== 'undefined') {
    engineLastUpdateAtMs = 0;
  }

  updatePauseUI();

  if (alertToast.style.display === 'block' && !toastTimeoutId) {
    toastTimeoutId = setTimeout(() => {
      alertToast.style.display = 'none';
      alertToast.classList.remove('warning-radius');
      toastTimeoutId = null;
    }, 2600);
  }
  if (currentViewMode === 'overview' &&
      routeMapOverlay.style.display !== 'none') {
    drawRouteMap();
    if (routeMapTimer) clearInterval(routeMapTimer);
    routeMapTimer = setInterval(
      drawRouteMap, economyModeEnabled() ? 500 : 250);
  }
  if (typeof scheduleWeatherFrame === 'function') scheduleWeatherFrame();
  if (currentGameMode === 'free' && freeTimeMode === 'auto' &&
      typeof applyFreeRealTimeTheme === 'function') {
    applyFreeRealTimeTheme(new Date(), true);
  }
  if (typeof applyPendingFreeGpsRecalcAfterPause === 'function') {
    applyPendingFreeGpsRecalcAfterPause();
  }
  if (engineSoundEnabled && typeof initAudio === 'function') {
    initAudio();
  }

  if (animationFrameId) cancelAnimationFrame(animationFrameId);
  animationFrameId = null;
  if (map && !isLineFinished) {
    animationFrameId = requestAnimationFrame(gameLoop);
  }
  return true;
}

function resetGamePauseState() {
  gamePauseState = createPauseClockState();
  pendingFreeGpsRecalcAfterPause = null;
  document.body.classList.remove('game-paused');
  if (typeof gamePauseOverlay !== 'undefined') {
    gamePauseOverlay.classList.remove('visible');
  }
  if (typeof pauseGameButton !== 'undefined') {
    pauseGameButton.classList.remove('visible');
  }
}

function autoPauseGame(reason) {
  if (reason === 'blur' &&
      performance.now() < gamePauseAutoBlurIgnoreUntilMs) {
    return false;
  }
  return pauseGame(reason);
}

pauseGameButton.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  pauseGame('manual');
});
document.getElementById('btnResumeGame')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  resumeGame();
});
gamePauseOverlay.addEventListener('pointerdown', (e) => {
  // Tocar fora do cartão não retoma sem querer; só o botão continua.
  e.preventDefault();
  e.stopPropagation();
});

// O principal: pausa AUTOMÁTICA ao sair do jogo por qualquer caminho.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) autoPauseGame('visibility-hidden');
  else updatePauseUI(); // voltar NÃO retoma sozinho: mostra continuar
});
window.addEventListener('blur', () => autoPauseGame('blur'));
window.addEventListener('pagehide', () => autoPauseGame('pagehide'));
document.addEventListener('freeze', () => autoPauseGame('freeze'));
document.addEventListener('resume', () => {
  // Voltou do congelamento do sistema: continua pausado até ele tocar.
  if (isGameSessionActiveForPause() && !gameIsPaused()) {
    autoPauseGame('resume');
  } else {
    updatePauseUI();
  }
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && isGameSessionActiveForPause() && !gameIsPaused()) {
    autoPauseGame('pageshow');
  } else {
    updatePauseUI();
  }
});
window.addEventListener('focus', updatePauseUI);
window.addEventListener('keydown', (e) => {
  const inGame = isGameSessionActiveForPause();
  if (!inGame || e.repeat) return;
  if (!gameIsPaused() && e.code === 'KeyP') {
    e.preventDefault();
    pauseGame('manual');
  } else if (gameIsPaused() &&
      ['KeyP', 'Enter', 'Space', 'Escape'].includes(e.code)) {
    e.preventDefault();
    resumeGame();
  }
});

// ============================================================
// ROTA INTEIRA PRETA ESQUEMÁTICA (restaurada do histórico)
// Versão 18 (commits d5672d0/c208681, 21/12/2026): "Mapa da rota"
// em canvas sobre fundo escuro, trajeto todo, você e auxiliares
// numerados ao vivo, sem tiles. Aqui o carro do Fagner vira ícone
// de ônibus orientado pelo rumo, com pontos cadastrados e volta
// para Motorista/Longe. A viagem continua rodando atrás.
// ============================================================
const routeMapOverlay = document.createElement('div');
routeMapOverlay.className = 'route-map-overlay';
routeMapOverlay.id = 'routeMapOverlay';
routeMapOverlay.setAttribute('role', 'dialog');
routeMapOverlay.setAttribute('aria-label', 'Rota inteira');
routeMapOverlay.innerHTML = `
  <div class="route-map-card">
    <div class="route-map-title">🗺️ Rota inteira</div>
    <canvas class="route-map-canvas" id="routeMapCanvas" width="720" height="720"></canvas>
    <div class="route-map-legend">🚌 Você &nbsp; 🟠 Auxiliares &nbsp; 🟡 Pontos &nbsp; 🟢 Início &nbsp; 🔴 Fim</div>
    <div class="route-map-actions">
      <button type="button" id="btnRouteMapDriver">🚌 Motorista</button>
      <button type="button" id="btnRouteMapFar">🌐 Longe</button>
      <button type="button" id="btnRouteMapFront">🚌 Frente</button>
      <button type="button" class="btn-route-map-close" id="btnRouteMapClose">✕ Fechar</button>
    </div>
  </div>
`;
document.body.appendChild(routeMapOverlay);

let routeMapTimer = null;
let routeMapPreviousViewMode = 'far';

function routeOverviewData() {
  const validCoord = (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]);
  if (currentGameMode === 'line' && Array.isArray(activePath) && activePath.length > 1) {
    return {
      coords: activePath.filter(validCoord),
      stops: (Array.isArray(activeStops) ? activeStops : [])
        .map(stop => stop && stop.coords).filter(validCoord),
      auxiliaries: (typeof sameDirTraffic !== 'undefined' && Array.isArray(sameDirTraffic.vehicles)
        ? sameDirTraffic.vehicles.filter(v => v && !v.finished && Number.isFinite(v.lng) && Number.isFinite(v.lat))
        : []),
      playerHeading: smoothHeading,
      playerLabel: playerBusPrefix || 'Você'
    };
  }
  if (currentGameMode === 'free' && typeof freeGps !== 'undefined' && freeGps.active &&
      Array.isArray(freeGps.coords) && freeGps.coords.length > 1) {
    const waypointStops = (freeGps.waypoints || []).slice(1)
      .map(wp => wp && wp.coords).filter(validCoord);
    return {
      coords: freeGps.coords.filter(validCoord),
      stops: waypointStops,
      auxiliaries: [],
      playerHeading: vehicleHeading,
      playerLabel: 'Você'
    };
  }
  return { coords: [], stops: [], auxiliaries: [], playerHeading: vehicleHeading, playerLabel: 'Você' };
}

function routeOverviewProjection(coords, width, height, pad = 54) {
  const safe = (Array.isArray(coords) ? coords : [])
    .filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]));
  if (safe.length === 0) return null;
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const c of safe) {
    if (c[0] < minLng) minLng = c[0];
    if (c[0] > maxLng) maxLng = c[0];
    if (c[1] < minLat) minLat = c[1];
    if (c[1] > maxLat) maxLat = c[1];
  }
  const midLat = (minLat + maxLat) / 2;
  const lngScale = Math.max(0.2, Math.cos(midLat * Math.PI / 180));
  const spanX = Math.max(0.0001, (maxLng - minLng) * lngScale);
  const spanY = Math.max(0.0001, maxLat - minLat);
  const scale = Math.min(
    Math.max(1, width - pad * 2) / spanX,
    Math.max(1, height - pad * 2) / spanY
  );
  const offX = (width - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;
  return {
    scale,
    toXY: (lng, lat) => [
      offX + (lng - minLng) * lngScale * scale,
      height - (offY + (lat - minLat) * scale)
    ]
  };
}


function routeOverviewRoundRect(ctx, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawRouteOverviewBusIcon(ctx, x, y, headingDeg, size, bodyColor, label) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((Number(headingDeg) || 0) * Math.PI / 180);
  const w = size * 0.46;
  const h = size;
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.beginPath();
  routeOverviewRoundRect(ctx, -w / 2 + 2, -h / 2 + 3, w, h, w * 0.28);
  ctx.fill();
  ctx.fillStyle = bodyColor;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.5, size * 0.055);
  ctx.beginPath();
  routeOverviewRoundRect(ctx, -w / 2, -h / 2, w, h, w * 0.28);
  ctx.fill();
  ctx.stroke();
  // Para-brisa na frente (topo do ícone = sentido da viagem).
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  routeOverviewRoundRect(ctx, -w * 0.38, -h * 0.46, w * 0.76, h * 0.2, w * 0.16);
  ctx.fill();
  // Janelas laterais e teto claro.
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillRect(-w * 0.34, -h * 0.16, w * 0.68, h * 0.5);
  ctx.fillStyle = 'rgba(15,23,42,0.78)';
  for (let i = 0; i < 3; i++) {
    const wy = -h * 0.1 + i * h * 0.17;
    ctx.fillRect(-w * 0.46, wy, w * 0.14, h * 0.1);
    ctx.fillRect(w * 0.32, wy, w * 0.14, h * 0.1);
  }
  // Réplica legível também na rota inteira: letreiro, ar-condicionado,
  // portas só do lado direito, rodas nos eixos e retrovisores.
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(-w * 0.3, -h * 0.5, w * 0.6, h * 0.045);
  ctx.fillStyle = 'rgba(226,232,240,0.95)';
  ctx.fillRect(-w * 0.24, -h * 0.08, w * 0.48, h * 0.3);
  ctx.fillStyle = 'rgba(15,23,42,0.85)';
  ctx.fillRect(w * 0.34, -h * 0.24, w * 0.13, h * 0.18);
  ctx.fillRect(w * 0.34, h * 0.12, w * 0.13, h * 0.18);
  ctx.fillStyle = '#020617';
  for (const wy of [-h * 0.3, h * 0.28]) {
    ctx.fillRect(-w * 0.56, wy, w * 0.13, h * 0.16);
    ctx.fillRect(w * 0.43, wy, w * 0.13, h * 0.16);
  }
  ctx.fillRect(-w * 0.62, -h * 0.47, w * 0.12, h * 0.13);
  ctx.fillRect(w * 0.5, -h * 0.47, w * 0.12, h * 0.13);
  // Faróis e lanternas.
  ctx.fillStyle = '#fef08a';
  ctx.beginPath(); ctx.arc(-w * 0.3, -h * 0.48, Math.max(1.6, size * 0.045), 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(w * 0.3, -h * 0.48, Math.max(1.6, size * 0.045), 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(-w * 0.38, h * 0.43, w * 0.22, h * 0.055);
  ctx.fillRect(w * 0.16, h * 0.43, w * 0.22, h * 0.055);
  ctx.restore();
  if (label) {
    ctx.save();
    ctx.font = `800 ${Math.max(13, size * 0.42)}px monospace`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.92)';
    ctx.strokeText(String(label), x, y - size * 0.72);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText(String(label), x, y - size * 0.72);
    ctx.restore();
  }
}

function drawRouteMap() {
  if (gameIsPaused() && routeMapOverlay.style.display !== 'none' &&
      routeMapTimer) {
    clearInterval(routeMapTimer);
    routeMapTimer = null;
  }
  const canvas = document.getElementById('routeMapCanvas');
  if (!canvas || routeMapOverlay.style.display === 'none') return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, economyModeEnabled() ? 1.25 : 2);
  const targetW = Math.max(320, Math.round((rect.width || 640) * dpr));
  const targetH = Math.max(320, Math.round((rect.height || 560) * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  const data = routeOverviewData();
  if (!Array.isArray(data.coords) || data.coords.length < 2) {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `800 ${Math.max(18, w * 0.035)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('Sem rota para mostrar', w / 2, h / 2 - 12);
    ctx.font = `600 ${Math.max(14, w * 0.026)}px sans-serif`;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Monte uma rota GPS no Modo Livre ou entre numa linha.', w / 2, h / 2 + 24);
    return;
  }

  const boundsCoords = [...data.coords, ...data.stops];
  if (Number.isFinite(busLng) && Number.isFinite(busLat) && (busLng !== 0 || busLat !== 0)) {
    boundsCoords.push([busLng, busLat]);
  }
  for (const v of data.auxiliaries) boundsCoords.push([v.lng, v.lat]);
  const projection = routeOverviewProjection(boundsCoords, w, h, Math.max(42, w * 0.075));
  if (!projection) return;
  const toXY = projection.toXY;

  // Via esquemática: brilho largo + linha central, sem mapa/tiles.
  const traceRoute = () => {
    ctx.beginPath();
    data.coords.forEach((c, i) => {
      const [x, y] = toXY(c[0], c[1]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  traceRoute();
  ctx.strokeStyle = 'rgba(56,189,248,0.2)';
  ctx.lineWidth = Math.max(9, w * 0.018);
  ctx.stroke();
  traceRoute();
  ctx.strokeStyle = 'rgba(56,189,248,0.96)';
  ctx.lineWidth = Math.max(3, w * 0.006);
  ctx.stroke();

  // Setinhas de sentido espaçadas na tela.
  ctx.fillStyle = 'rgba(224,242,254,0.92)';
  let lastArrowX = -999, lastArrowY = -999;
  for (let i = 1; i < data.coords.length; i++) {
    const [x1, y1] = toXY(data.coords[i - 1][0], data.coords[i - 1][1]);
    const [x2, y2] = toXY(data.coords[i][0], data.coords[i][1]);
    if (Math.hypot(x2 - lastArrowX, y2 - lastArrowY) < Math.max(72, w * 0.13)) continue;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const size = Math.max(7, w * 0.014);
    ctx.save();
    ctx.translate(x2, y2);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(-size * 0.7, -size * 0.55);
    ctx.lineTo(-size * 0.35, 0);
    ctx.lineTo(-size * 0.7, size * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    lastArrowX = x2;
    lastArrowY = y2;
  }

  const dot = (lng, lat, color, radius, label = '') => {
    const [x, y] = toXY(lng, lat);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.92)';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (label) {
      ctx.font = `800 ${Math.max(13, w * 0.024)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.92)';
      ctx.strokeText(label, x, y - radius - 7);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(label, x, y - radius - 7);
    }
    return [x, y];
  };

  for (const stop of data.stops) {
    dot(stop[0], stop[1], '#f59e0b', Math.max(3.5, w * 0.007));
  }
  dot(data.coords[0][0], data.coords[0][1], '#22c55e', Math.max(7, w * 0.013), 'Início');
  const lastCoord = data.coords[data.coords.length - 1];
  dot(lastCoord[0], lastCoord[1], '#ef4444', Math.max(7, w * 0.013), 'Fim');

  for (const v of data.auxiliaries) {
    const [x, y] = toXY(v.lng, v.lat);
    drawRouteOverviewBusIcon(
      ctx, x, y, v.heading, Math.max(24, w * 0.045), '#f59e0b', v.prefix || '');
  }

  if (Number.isFinite(busLng) && Number.isFinite(busLat) && (busLng !== 0 || busLat !== 0)) {
    const [x, y] = toXY(busLng, busLat);
    drawRouteOverviewBusIcon(
      ctx, x, y, data.playerHeading, Math.max(38, w * 0.07),
      currentGameMode === 'free'
        ? ((COLOR_PRESETS[activePresetKey] || {}).bodyColor || '#0284c7')
        : '#0284c7', data.playerLabel);
  }
}

function openRouteMap() {
  routeMapOverlay.style.display = 'flex';
  drawRouteMap();
  if (routeMapTimer) clearInterval(routeMapTimer);
  routeMapTimer = null;
  if (!gameIsPaused()) {
    // 4x/s normal, 2x/s em economia: ícone anda ao vivo sem redesenhar à toa.
    routeMapTimer = setInterval(drawRouteMap, economyModeEnabled() ? 500 : 250);
  }
}

function closeRouteMap() {
  routeMapOverlay.style.display = 'none';
  if (routeMapTimer) {
    clearInterval(routeMapTimer);
    routeMapTimer = null;
  }
}

function previousViewModeOrFar(mode) {
  return (mode === 'driver' || mode === 'front') ? mode : 'far';
}
document.getElementById('btnRouteMapDriver')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});
document.getElementById('btnRouteMapFar')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
});
document.getElementById('btnRouteMapFront')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('front');
});
document.getElementById('btnRouteMapClose')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode(previousViewModeOrFar(routeMapPreviousViewMode));
});
routeMapOverlay.addEventListener('pointerdown', (event) => {
  if (event.target === routeMapOverlay) {
    setViewMode(previousViewModeOrFar(routeMapPreviousViewMode));
  }
});
window.addEventListener('keydown', (event) => {
  if (gameIsPaused()) return;
  if (event.code === 'Escape' && currentViewMode === 'overview') {
    setViewMode(previousViewModeOrFar(routeMapPreviousViewMode));
  } else if (event.code === 'Escape' && currentViewMode === 'front') {
    setViewMode(previousViewModeOrFar(frontPreviousViewMode));
  }
});
window.addEventListener('resize', () => {
  if (currentViewMode === 'overview' && !gameIsPaused()) drawRouteMap();
});

// ============================================================
// VISTA DE FRENTE: câmera à frente do ônibus, olhando para ele.
// O mapa real continua atrás (a câmera do MapLibre fica à frente
// do carro, virada para trás) e a frente completa do ônibus é um
// desenho detalhado por pintura/cor, com letreiro (número em
// destaque), para-brisa, faróis, grade, placa, retrovisores e a
// porta do lado direito do motorista. A viagem não pausa e os
// controles continuam funcionando nas laterais da tela.
// ============================================================
const frontViewOverlay = document.createElement('div');
frontViewOverlay.className = 'front-view-overlay';
frontViewOverlay.id = 'frontViewOverlay';
frontViewOverlay.setAttribute('aria-label', 'Vista de frente do ônibus');
frontViewOverlay.innerHTML = `
  <div class="front-view-actions">
    <span class="front-view-title" id="frontViewTitle">🚌 Frente</span>
    <button type="button" id="btnFrontDriver">🚌 Motorista</button>
    <button type="button" id="btnFrontFar">🌐 Longe</button>
    <button type="button" id="btnFrontClose">✕ Fechar</button>
  </div>
  <img class="front-view-bus" id="frontViewBusImg" alt="Frente do ônibus" />
`;
document.body.appendChild(frontViewOverlay);
let frontPreviousViewMode = 'far';

function updateFrontViewImage() {
  const img = document.getElementById('frontViewBusImg');
  if (!img || typeof getBusFrontSvg !== 'function') return;
  const preset = COLOR_PRESETS[activePresetKey] || COLOR_PRESETS['vermelho'];
  img.src = getBusFrontSvg(
    preset.bodyColor, preset.stripeColor, currentVehicleType,
    activeLetreiroText, String(preset.name || '').toUpperCase());
  const title = document.getElementById('frontViewTitle');
  if (title) {
    const sign = parseBusSignText(activeLetreiroText);
    title.textContent = sign.number
      ? `🚌 Frente • ${sign.number}${sign.destination ? ' ' + sign.destination : ''}`
      : '🚌 Frente';
  }
}

function openFrontView() {
  updateFrontViewImage();
  frontViewOverlay.style.display = 'block';
}
function closeFrontView() {
  frontViewOverlay.style.display = 'none';
}
document.getElementById('btnFrontDriver')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});
document.getElementById('btnFrontFar')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
});
document.getElementById('btnFrontClose')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode(previousViewModeOrFar(frontPreviousViewMode));
});


// Botão de ignição do Modo Livre: discreto, logo acima da buzina,
// com L = ligar e D = desligar. O ônibus nasce parado e desligado;
// só anda depois que ele toca em L. Pode desligar (D) no meio do
// caminho e ligar de novo quando quiser. Há um botão no layout de
// toque e outro no de computador; os dois ficam sempre sincronizados.
function freeIgnitionButtons() {
  return Array.from(document.querySelectorAll('.btn-free-ignition'));
}

function updateFreeIgnitionButton() {
  const inFreeGame = currentGameMode === 'free' &&
    typeof setupModal !== 'undefined' && setupModal.style.display === 'none';
  for (const btn of freeIgnitionButtons()) {
    btn.classList.toggle('visible', inFreeGame);
    btn.classList.toggle('engine-on', freeEngineOn);
    btn.textContent = freeEngineOn ? 'D' : 'L';
    btn.title = freeEngineOn ? 'D — Desligar o ônibus' : 'L — Ligar o ônibus';
    btn.setAttribute('aria-label', freeEngineOn
      ? 'D: desligar o ônibus' : 'L: ligar o ônibus');
    btn.setAttribute('aria-pressed', freeEngineOn ? 'true' : 'false');
  }
}

function setFreeEngineOn(on) {
  if (gameIsPaused() || currentGameMode !== 'free') return false;
  freeEngineOn = Boolean(on);
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  if (freeEngineOn) {
    initAudio();
    // Ligar/religar NÃO reinicia a rampa: ela vale só no primeiro
    // quilômetro do ponto inicial. Parou no meio do trajeto e ligou
    // de novo, ao acelerar volta de imediato à velocidade padrão.
    if (freeRampDistanceMeters >= FREE_RAMP_CALM_METERS) {
      freeLaunchPhase = 'done';
      freeLaunchHoldSec = 0;
      freeRampIndicatorText = '';
    } else if (currentSpeedKmh < FREE_LAUNCH_TARGET_KMH - 1) {
      freeLaunchPhase = 'to40';
      freeLaunchHoldSec = 0;
    }
    // Se ele tinha parado (freio/parada/destino), ligar de novo não
    // arranca sozinho: o cruzeiro só volta quando ele acelerar.
    freeCruiseEngaged = !freeWaitingAccelerate;
    if (!tripTimerInterval) startTripTimer();
    if (typeof freeGps !== 'undefined' && freeGps.tripStats &&
        !freeGps.tripStats.startedAtMs) {
      freeGps.tripStats.startedAtMs = Date.now();
    }
  } else {
    // Desligou: cruzeiro desarma, seta apaga e o som do motor para
    // na hora; a velocidade cai com segurança no passo do gameLoop.
    freeCruiseEngaged = false;
    freeLaunchPhase = 'done';
    freeLaunchHoldSec = 0;
    freeRampIndicatorText = '';
    freeTurnSignal = 0;
    freeSignalCurve = null;
    updateEngineSound(0, false, false);
  }
  updateFreeIgnitionButton();
  updateFreeTurnSignalUI(true);
  updateFreeCruiseIndicator();
  return freeEngineOn;
}

// Setas (pisca) do Modo Livre: botões discretos e separados acima do
// volante, com a tendência da curva indicada entre eles. Acionar a
// seta da curva reduz a velocidade o suficiente para fazê-la tranquila;
// sem acionar, o comportamento continua o de sempre.
const freeSignalBar = document.createElement('div');
freeSignalBar.className = 'free-signal-bar';
freeSignalBar.id = 'freeSignalBar';
freeSignalBar.innerHTML = `
  <button class="btn-free-signal" id="btnFreeSignalLeft" type="button"
    title="Seta esquerda (Q): reduz para a curva à esquerda"
    aria-label="Seta esquerda: reduz para a curva à esquerda"><span class="signal-arrow">⬅</span><span class="signal-label">ESQ</span></button>
  <div class="free-curve-tendency" id="freeCurveTendency" aria-live="polite"></div>
  <button class="btn-free-signal" id="btnFreeSignalRight" type="button"
    title="Seta direita (E): reduz para a curva à direita"
    aria-label="Seta direita: reduz para a curva à direita"><span class="signal-arrow">➡</span><span class="signal-label">DIR</span></button>`;
document.body.appendChild(freeSignalBar);

let lastFreeSignalUiKey = '';
function updateFreeTurnSignalUI(force = false) {
  const inFreeGame = currentGameMode === 'free' &&
    typeof setupModal !== 'undefined' && setupModal.style.display === 'none';
  const turn = inFreeGame ? freeUpcomingTurn : null;
  const suggestedDir = turn && turn.distanceMeters <= 320
    ? (turn.isRight ? 1 : -1) : 0;
  let tendencyText = '';
  if (inFreeGame && freeSignalCurve && freeSignalCurve.activeTargetKmh) {
    tendencyText = `${freeTurnSignal < 0 ? '↰' : '↱'} curva segura ↓${Math.round(freeSignalCurve.activeTargetKmh)}`;
  } else if (suggestedDir !== 0) {
    const dist = Math.max(0, Math.round(turn.distanceMeters / 10) * 10);
    tendencyText = `${suggestedDir < 0 ? '↰' : '↱'} curva em ${dist} m`;
  }
  const key = `${inFreeGame}|${freeTurnSignal}|${suggestedDir}|${tendencyText}`;
  if (!force && key === lastFreeSignalUiKey) return;
  lastFreeSignalUiKey = key;
  freeSignalBar.classList.toggle('visible', inFreeGame);
  const leftBtn = document.getElementById('btnFreeSignalLeft');
  const rightBtn = document.getElementById('btnFreeSignalRight');
  if (leftBtn) {
    leftBtn.classList.toggle('active', freeTurnSignal === -1);
    leftBtn.classList.toggle('suggested', suggestedDir === -1);
    leftBtn.setAttribute('aria-pressed', freeTurnSignal === -1 ? 'true' : 'false');
  }
  if (rightBtn) {
    rightBtn.classList.toggle('active', freeTurnSignal === 1);
    rightBtn.classList.toggle('suggested', suggestedDir === 1);
    rightBtn.setAttribute('aria-pressed', freeTurnSignal === 1 ? 'true' : 'false');
  }
  const tendencyEl = document.getElementById('freeCurveTendency');
  if (tendencyEl) {
    tendencyEl.textContent = tendencyText;
    tendencyEl.classList.toggle('visible', Boolean(tendencyText));
  }
}

function setFreeTurnSignal(dir) {
  if (gameIsPaused() || currentGameMode !== 'free') return 0;
  // Tocar na mesma seta desliga; tocar na outra troca o lado.
  freeTurnSignal = freeTurnSignal === dir ? 0 : dir;
  freeSignalCurve = null;
  if (freeTurnSignal === 0) freeCurveRecovering = true;
  updateFreeTurnSignalUI(true);
  return freeTurnSignal;
}

for (const [id, dir] of [['btnFreeSignalLeft', -1], ['btnFreeSignalRight', 1]]) {
  document.getElementById(id)?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setFreeTurnSignal(dir);
  });
}

let bottomCockpitBar = document.createElement('div');
bottomCockpitBar.className = 'bottom-cockpit-bar';
bottomCockpitBar.style.display = 'none';
bottomCockpitBar.innerHTML = `
  <div class="cross-dpad" aria-label="Controle Direcional">
    <div class="dpad-cross-v"></div>
    <div class="dpad-cross-h"></div>
    <button class="dpad-arm-btn dpad-up" id="btnDpadUp" title="Acelerar">
      <svg viewBox="0 0 24 24"><path d="M12 4.5c.6 0 1.2.3 1.5.9l6.8 11.2c.7 1.1-.1 2.6-1.5 2.6H5.2c-1.4 0-2.2-1.5-1.5-2.6l6.8-11.2c.3-.6.9-.9 1.5-.9z"/></svg>
    </button>
    <button class="dpad-arm-btn dpad-left" id="btnDpadLeft" title="Esquerda">
      <svg viewBox="0 0 24 24"><path d="M4.5 12c0-.6.3-1.2.9-1.5l11.2-6.8c1.1-.7 2.6.1 2.6 1.5v13.6c0 1.4-1.5 2.2-2.6 1.5L5.4 13.5c-.6-.3-.9-.9-.9-1.5z"/></svg>
    </button>
    <button class="dpad-arm-btn dpad-right" id="btnDpadRight" title="Direita">
      <svg viewBox="0 0 24 24"><path d="M19.5 12c0 .6-.3 1.2-.9 1.5L7.4 20.3c-1.1.7-2.6-.1-2.6-1.5V5.2c0-1.4 1.5-2.2 2.6-1.5l11.2 6.8c.6.3.9.9.9 1.5z"/></svg>
    </button>
    <button class="dpad-arm-btn dpad-down" id="btnDpadDown" title="Frear / Ré">
      <svg viewBox="0 0 24 24"><path d="M12 19.5c-.6 0-1.2-.3-1.5-.9L3.7 7.4c-.7-1.1.1-2.6 1.5-2.6h13.6c1.4 0 2.2 1.5 1.5 2.6l-6.8 11.2c-.3.6-.9.9-1.5.9z"/></svg>
    </button>
    <button class="btn-horn" type="button" aria-label="Buzina" title="Buzina (H)">📯</button>
  </div>

  <div class="free-mode-controls" id="freeModeControls">
    <div class="free-desktop-controls">

      <div class="cross-dpad free-cross-dpad" aria-label="Controle Direcional do Modo Livre">
        <div class="dpad-cross-v"></div>
        <div class="dpad-cross-h"></div>
        <button class="dpad-arm-btn dpad-up" id="btnFreeUp" title="Acelerar">
          <svg viewBox="0 0 24 24"><path d="M12 4.5c.6 0 1.2.3 1.5.9l6.8 11.2c.7 1.1-.1 2.6-1.5 2.6H5.2c-1.4 0-2.2-1.5-1.5-2.6l6.8-11.2c.3-.6.9-.9 1.5-.9z"/></svg>
        </button>
        <button class="dpad-arm-btn dpad-left" id="btnFreeLeft" title="Virar à esquerda">
          <svg viewBox="0 0 24 24"><path d="M4.5 12c0-.6.3-1.2.9-1.5l11.2-6.8c1.1-.7 2.6.1 2.6 1.5v13.6c0 1.4-1.5 2.2-2.6 1.5L5.4 13.5c-.6-.3-.9-.9-.9-1.5z"/></svg>
        </button>
        <button class="dpad-arm-btn dpad-right" id="btnFreeRight" title="Virar à direita">
          <svg viewBox="0 0 24 24"><path d="M19.5 12c0 .6-.3 1.2-.9 1.5L7.4 20.3c-1.1.7-2.6-.1-2.6-1.5V5.2c0-1.4 1.5-2.2 2.6-1.5l11.2 6.8c.6.3.9.9.9 1.5z"/></svg>
        </button>
        <button class="dpad-arm-btn dpad-down" id="btnFreeDown" title="Freio / Ré">
          <svg viewBox="0 0 24 24"><path d="M12 19.5c-.6 0-1.2-.3-1.5-.9L3.7 7.4c-.7-1.1.1-2.6 1.5-2.6h13.6c1.4 0 2.2 1.5 1.5 2.6l-6.8 11.2c-.3.6-.9.9-1.5.9z"/></svg>
        </button>
      </div>
      <div class="free-horn-col">
        <button class="btn-free-ignition" type="button" title="L — Ligar o ônibus" aria-label="L: ligar o ônibus">L</button>
        <button class="btn-horn" type="button" aria-label="Buzina" title="Buzina (H)">📯</button>
      </div>
    </div>
    <div class="free-touch-controls" aria-label="Volante e pedais do Modo Livre">
      <div class="free-wheel-stage" id="freeWheelStage" aria-label="Volante: toque ou arraste pelas laterais para virar">
        <svg class="free-steering-wheel" id="freeSteeringWheel" viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="88" fill="none" stroke="#111827" stroke-width="22"/>
          <circle cx="100" cy="100" r="88" fill="none" stroke="#475569" stroke-width="4" stroke-dasharray="10 14" opacity="0.65"/>
          <circle cx="100" cy="100" r="76" fill="none" stroke="#1f2937" stroke-width="3"/>
          <path d="M24 100 L76 100 M124 100 L176 100 M100 112 L100 176" stroke="#111827" stroke-width="20" stroke-linecap="round"/>
          <path d="M24 100 L76 100 M124 100 L176 100 M100 112 L100 176" stroke="#374151" stroke-width="6" stroke-linecap="round"/>
          <circle cx="100" cy="100" r="27" fill="#111827" stroke="#64748b" stroke-width="3"/>
          <circle cx="100" cy="100" r="11" fill="#f59e0b"/>
          <path d="M100 14 L100 30" stroke="#f59e0b" stroke-width="7" stroke-linecap="round"/>
        </svg>
        <button class="free-steer-zone free-steer-left" id="btnFreeWheelLeft" type="button" title="Toque ou arraste a lateral esquerda para virar" aria-label="Virar à esquerda"></button>
        <button class="free-steer-zone free-steer-right" id="btnFreeWheelRight" type="button" title="Toque ou arraste a lateral direita para virar" aria-label="Virar à direita"></button>
      </div>
      <div class="free-touch-side">
        <div class="free-horn-col">
          <button class="btn-free-ignition" type="button" title="L — Ligar o ônibus" aria-label="L: ligar o ônibus">L</button>
          <button class="btn-horn" type="button" aria-label="Buzina" title="Buzina (H)">📯</button>
        </div>
        <div class="free-pedals-col">
          <button class="free-pedal-btn free-pedal-accel" id="btnFreePedalAccel" type="button" title="Acelerar">▲ ACE</button>
          <button class="free-pedal-btn free-pedal-brake" id="btnFreePedalBrake" type="button" title="Freio / Ré">▼ FRE</button>
        </div>
      </div>
    </div>
  </div>
`;
document.body.appendChild(bottomCockpitBar);
for (const btn of freeIgnitionButtons()) {
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setFreeEngineOn(!freeEngineOn);
  });
}

// Celular/tablet (ponteiro grosso/toque): Modo Livre com volante + pedais.
// Computador (mouse/teclado): mantém as 4 setas em cruz.
function isTouchDevice() {
  return Boolean(
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    'ontouchstart' in window
  );
}
document.body.classList.toggle('touch-device', isTouchDevice());

let map = null;
let busMarker = null;
let animationFrameId = null;

let currentGameMode = 'line';
let activePresetKey = 'vermelho';
let currentVehicleType = 'urbano';
let activeLetreiroText = 'EXECUTIVO';
let playerBusPrefix = '38185';

let isCabinViewActive = false;
const isFrontViewActive = false;
let letreiroMarker = null;
let isNightMode = false;

function syncModeBodyClass() {
  document.body.classList.toggle('free-mode-active', currentGameMode === 'free');
}

syncModeBodyClass();

const FREE_TIME_PHASES = ['madrugada', 'amanhecer', 'dia', 'entardecer', 'noite'];
const FREE_TIME_PHASE_LABELS = {
  madrugada: '🌌 Madrugada',
  amanhecer: '🌅 Amanhecer',
  dia: '☀️ Dia',
  entardecer: '🌇 Entardecer',
  noite: '🌙 Noite'
};
let freeTimeMode = 'auto'; // auto = hora real do aparelho; manual = dia/noite escolhido no menu
let currentFreeTimePhase = 'dia';
let freeRealTimeTimer = null;

function freeTimePhaseForHour(hour) {
  const h = ((Math.floor(Number(hour) || 0) % 24) + 24) % 24;
  if (h < 5) return 'madrugada';
  if (h < 7) return 'amanhecer';
  if (h < 17) return 'dia';
  if (h < 19) return 'entardecer';
  return 'noite';
}

function freeTimePhaseForDate(date = new Date()) {
  return freeTimePhaseForHour(date.getHours());
}

function clearFreeTimePhaseClasses() {
  const mapEl = document.getElementById('map');
  const tintEl = document.getElementById('nightTintOverlay');
  FREE_TIME_PHASES.forEach((phase) => {
    document.body.classList.remove(`free-time-${phase}`);
    if (mapEl) mapEl.classList.remove(`free-time-${phase}`);
    if (tintEl) tintEl.classList.remove(`free-time-${phase}`);
  });
  document.body.classList.remove('free-headlights-on');
}

function updateTimeModeButton() {
  const btnTime = document.getElementById('btnToggleTimeMode');
  if (!btnTime) return;
  btnTime.classList.toggle('night-on', isNightMode || currentFreeTimePhase === 'entardecer');
  if (currentGameMode === 'free' && freeTimeMode === 'auto') {
    btnTime.textContent = `🕐 Horário real: ${FREE_TIME_PHASE_LABELS[currentFreeTimePhase]}`;
  } else if (currentGameMode === 'free') {
    btnTime.textContent = isNightMode ? '🌙 Noite manual • faróis altos' : '☀️ Dia manual';
  } else {
    btnTime.textContent = isNightMode ? '🌙 Noite • faróis altos' : '☀️ Dia';
  }
}

function applyFreeTimePhase(phase, silent = true) {
  currentFreeTimePhase = FREE_TIME_PHASES.includes(phase) ? phase : 'dia';
  isNightMode = currentFreeTimePhase === 'madrugada' || currentFreeTimePhase === 'noite';
  const mapEl = document.getElementById('map');
  const tintEl = document.getElementById('nightTintOverlay');

  clearFreeTimePhaseClasses();
  document.body.classList.add(`free-time-${currentFreeTimePhase}`);
  document.body.classList.toggle('free-headlights-on', currentFreeTimePhase !== 'dia');
  document.body.classList.toggle('night-mode-active', isNightMode);
  if (mapEl) {
    mapEl.classList.toggle('night-mode-map', isNightMode);
    mapEl.classList.add(`free-time-${currentFreeTimePhase}`);
  }
  if (tintEl) {
    tintEl.classList.toggle('active', currentFreeTimePhase !== 'dia');
    tintEl.classList.add(`free-time-${currentFreeTimePhase}`);
  }
  updateTimeModeButton();
  if (!silent) {
    showAlert(currentFreeTimePhase === 'dia'
      ? '☀️ Modo Dia ativo'
      : `${FREE_TIME_PHASE_LABELS[currentFreeTimePhase]} • faróis acesos`);
  }
}

function applyFreeRealTimeTheme(date = new Date(), silent = true) {
  if (currentGameMode !== 'free' || freeTimeMode !== 'auto') return currentFreeTimePhase;
  const phase = freeTimePhaseForDate(date);
  if (phase !== currentFreeTimePhase || !document.body.classList.contains(`free-time-${phase}`)) {
    applyFreeTimePhase(phase, silent);
  } else {
    updateTimeModeButton();
  }
  return phase;
}

function stopFreeRealTimeClock() {
  if (freeRealTimeTimer) clearInterval(freeRealTimeTimer);
  freeRealTimeTimer = null;
}

function startFreeRealTimeClock() {
  stopFreeRealTimeClock();
  applyFreeRealTimeTheme(new Date(), true);
  // Uma conferência por minuto: acompanha a virada do período sem pesar.
  freeRealTimeTimer = setInterval(() => {
    if (!document.hidden && !gameIsPaused()) {
      applyFreeRealTimeTheme(new Date(), true);
    }
  }, 60000);
}

function applyDayNightTheme(nightEnabled, silent = false) {
  isNightMode = Boolean(nightEnabled);
  currentFreeTimePhase = isNightMode ? 'noite' : 'dia';
  const mapEl = document.getElementById('map');
  const tintEl = document.getElementById('nightTintOverlay');

  clearFreeTimePhaseClasses();
  document.body.classList.toggle('night-mode-active', isNightMode);
  if (mapEl) mapEl.classList.toggle('night-mode-map', isNightMode);
  if (tintEl) tintEl.classList.toggle('active', isNightMode);
  updateTimeModeButton();

  if (!silent) {
    showAlert(isNightMode ? '🌙 Modo Noite ativo • Faróis altos acesos' : '☀️ Modo Dia ativo');
  }
}

document.getElementById('btnToggleTimeMode')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  if (currentGameMode !== 'free') {
    applyDayNightTheme(!isNightMode);
    return;
  }
  // No Livre: horário real → dia manual → noite manual → horário real.
  if (freeTimeMode === 'auto') {
    freeTimeMode = 'manual';
    stopFreeRealTimeClock();
    applyFreeTimePhase('dia', false);
  } else if (!isNightMode) {
    applyFreeTimePhase('noite', false);
  } else {
    freeTimeMode = 'auto';
    startFreeRealTimeClock();
    showAlert(`🕐 Horário real: ${FREE_TIME_PHASE_LABELS[currentFreeTimePhase]}`);
  }
});
document.getElementById('btnToggleEconomyMode')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setEconomyManualEnabled(!economyManualEnabled);
});
updateEconomyButton();

const driverHeadlightCone = document.createElement('div');
driverHeadlightCone.className = 'driver-headlight-cone';
driverHeadlightCone.id = 'driverHeadlightCone';
document.body.appendChild(driverHeadlightCone);

const routeCheckpointState = {
  totalKm: 0,
  milestones: [],
  finalApproachNotified: false
};

function setupRouteCheckpoints(pathCoords) {
  routeCheckpointState.totalKm = computeRouteTotalKm(pathCoords);
  routeCheckpointState.finalApproachNotified = false;
  const total = routeCheckpointState.totalKm;

  if (total < 1.2) {
    routeCheckpointState.milestones = [];
    return;
  }

  routeCheckpointState.milestones = [
    { km: total * 0.25, label: '🚏 Ponto de Referência (25% do trajeto)', triggered: false },
    { km: total * 0.50, label: '🚏 Ponto Central / Integração (50% do trajeto)', triggered: false },
    { km: total * 0.75, label: '🚏 Trecho Final da Linha (75% do trajeto)', triggered: false }
  ];
}

function checkRouteProgressAlerts() {
  if (currentGameMode !== 'line' || !isTripActive || isLineFinished) return;
  const total = routeCheckpointState.totalKm;
  if (total <= 0) return;

  for (const m of routeCheckpointState.milestones) {
    if (!m.triggered && distanceCoveredKm >= m.km) {
      m.triggered = true;
      showAlert(m.label);
      return;
    }
  }

  const remainingMeters = (total - distanceCoveredKm) * 1000;
  if (!routeCheckpointState.finalApproachNotified && remainingMeters > 40 && remainingMeters <= 300) {
    routeCheckpointState.finalApproachNotified = true;
    showAlert('🏁 Aproximando do ponto final / terminal (menos de 300 m)');
  }
}

function setCabinView(enabled) {
  isCabinViewActive = Boolean(enabled);
  const btnCam = document.getElementById('btnToggleCameraView');
  if (cockpitOverlay) {
    cockpitOverlay.classList.toggle('active', isCabinViewActive);
  }
  if (btnCam) {
    btnCam.classList.toggle('cabine-on', isCabinViewActive);
    btnCam.textContent = isCabinViewActive ? '🗺️ Mapa' : '👁️ Cabine';
  }
  if (map) {
    map.setPitch(isCabinViewActive ? 45 : 25);
  }
}

let activePath = [];
let busLng = 0;
let busLat = 0;

let currentSpeedKmh = 0;
let isAutopilotMoving = false;
let holdBoostActive = false;
let freeCruiseEngaged = false; // cruzeiro de 129 armado no Modo Livre
let freeEngineOn = false; // ignição do Modo Livre: nasce DESLIGADO e parado
let freeReverseWaitSec = 0; // espera na segunda pressão do freio antes da ré
let freeReverseEngaged = false; // ré só depois de soltar, apertar de novo e esperar
let freeReverseArmed = false; // já freou, parou e soltou: próxima pressão pode armar a ré
let freeReverseReleasePending = false; // primeira pressão parou: precisa soltar antes da ré
let freeWaitingAccelerate = false; // parou: cruzeiro só retoma ao acelerar
let freeBrakeDecelKmhPerSec = 0; // força atual do freio (resposta imediata)
let freeLaunchPhase = 'done'; // arrancada calma: 'to40' → 'hold40' → 'done'
let freeLaunchHoldSec = 0; // tempo segurando a faixa dos 40 km/h
let freeRampDistanceMeters = 0; // metros desde o ponto inicial da viagem (não zera em parada/freio)
let freeRampIndicatorText = ''; // fase discreta da rampa mostrada no velocímetro
let freeTurnSignal = 0; // seta acionada: -1 esquerda, 0 nenhuma, 1 direita
let freeSignalCurve = null; // curva travada pela seta (alvo seguro)
let freeUpcomingTurn = null; // tendência da curva à frente (rota GPS)
let lastFreeCruiseIndicatorText = '';

const CRUISE_TARGET_KMH = 129;
let lineCruiseKmh = 120; // cruzeiro do trajeto: urbano/metropolitano 120, rodoviário 150
const FREE_MAX_SPEED_KMH = 200;
let cruiseSpeedKmh = CRUISE_TARGET_KMH;
let boostSpeedKmh = 140;
const MAX_REVERSE_SPEED_KMH = -15; // ré de manobra, segura
const FREE_REVERSE_WAIT_SEC = 2.0; // segunda pressão, já parado, por ~2 s antes da ré
// Freio do Modo Livre: resposta imediata e firme ao pressionar, sem
// demora e sem teleporte. A força já nasce alta no primeiro quadro e
// só alivia bem perto de zero para assentar parado.
const FREE_BRAKE_MIN_DECEL_KMH_PER_SEC = 26;
const FREE_BRAKE_MAX_DECEL_KMH_PER_SEC = 96;
const FREE_BRAKE_APPLY_JERK_KMH_PER_SEC2 = 520;
const FREE_BRAKE_RELEASE_JERK_KMH_PER_SEC2 = 120;
const FREE_REVERSE_ACCEL_KMH_PER_SEC = 18; // ré entra macia após a espera
const FREE_LAUNCH_TARGET_KMH = 40; // arrancada calma ao ligar o ônibus
const FREE_LAUNCH_HOLD_SEC = 2.5; // segura um pouco nos 40 antes do cruzeiro
const FREE_LAUNCH_ACCEL_KMH_PER_SEC = 14; // sobe devagar até os 40
// Rampa por distância do Modo Livre: velocidade baixa só no primeiro
// quilômetro do ponto inicial e no último quilômetro do ponto final.
// Logo após 1 km sobe rápido ao padrão; parada/freio no meio do trajeto
// NÃO reinicia a rampa e, ao acelerar, volta de imediato ao padrão.
// Parada escolhida intermediária só tem frenagem curta de encostar
// (últimos 600 m), sem segurar o ônibus devagar por quilômetros.
const FREE_RAMP_CALM_METERS = 1000;
const FREE_RAMP_FULL_METERS = 1250;
const FREE_RAMP_RISING_ACCEL_KMH_PER_SEC = 65;
const FREE_RAMP_DECEL_KMH_PER_SEC = 16;
const FREE_ARRIVAL_RAMP_START_METERS = 1000;
const FREE_ARRIVAL_FINAL_METERS = 250;
const FREE_STOP_APPROACH_START_METERS = 600;
const FREE_STOP_APPROACH_FINAL_METERS = 300;
const FREE_ARRIVAL_MIN_CAP_KMH = 12;
const FREE_SIGNAL_CURVE_DECEL_KMH_PER_SEC = 36; // redução forte e suave p/ curva

let playerYieldTimer = 0;

const ROUTE_CORRIDOR_RADIUS_METERS = 75;
let isOutOfRouteRadius = false;
let lastOutOfRadiusAlertTime = 0;

let vehicleHeading = 0;
let freeSteerRate = 0;
let freeTapImpulseRate = 0;
// Redução automática na curva (Modo Livre): ao virar, o alvo do cruzeiro
// cai para 85% (15% a menos) só durante a curva; na reta volta ao normal.
let freeCurveSlowTimer = 0;      // segundos restantes de redução ativa
let freeCurveRecovering = false; // retomando a velocidade após a curva
let distanceCoveredKm = 0;

let currentSegIndex = 0;
let segProgressMeters = 0;
let currentSegLength = 0;
let targetHeading = 0;
let smoothHeading = 0;
let currentCameraBearing = 0;
// Última câmera/marcador realmente aplicados no mapa: serve para não reaplicar
// jumpTo/setLngLat todo frame (causa da tela tremendo, principalmente no celular)
let lastAppliedCamera = null;
let lastAppliedBusMarker = null;
let lastAppliedLetreiroCoords = null;

// Faixa de rolamento e manobra lateral no modo trajeto
const BASE_RIGHT_LANE_OFFSET_METERS = 0.85;
let lineLateralCorrectionMeters = 0;
let lineLateralVelocity = 0;
let busVisualYawOffset = 0;
const MAX_LINE_LATERAL_ADJUST_METERS = 1.4; // quanto pode se deslocar para cada lado
const LINE_LATERAL_SPEED_MPS = 0.72;        // desvio lateral cauteloso ao segurar A/D
const LINE_LATERAL_RESPONSE = 2.4;          // resposta macia: nada de desvio brusco

let isLineFinished = false;
let isTripActive = false;

let tripStartTime = null;
let tripTimerInterval = null;
let tripStartRealTimeStr = '';
let speedMultiplier = 1.0;
const PACE_LEVELS = [1.0, 1.5, 2.0];

function updatePaceButtonUI() {
  const btnPace = document.getElementById('btnTogglePace');
  if (!btnPace) return;
  const isFast = speedMultiplier > 1.05;
  btnPace.classList.toggle('fast', isFast);
  btnPace.textContent = `⚡ Ritmo da Viagem: ${speedMultiplier.toFixed(1)}x`;
}

document.getElementById('btnTogglePace').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  const currentIdx = PACE_LEVELS.findIndex(p => Math.abs(p - speedMultiplier) < 0.05);
  const nextIdx = (currentIdx + 1) % PACE_LEVELS.length;
  speedMultiplier = PACE_LEVELS[nextIdx];
  updatePaceButtonUI();
  showAlert(`⚡ Ritmo da viagem ajustado para ${speedMultiplier.toFixed(1)}x`);
});

const ZOOM_FAR_LEVEL = 18.85;        // vista Longe do modo linha (inalterada)
const ZOOM_FAR_FREE_LEVEL = 19.25;   // vista Longe do Modo Livre: um pouco mais perto do ônibus
const ZOOM_NEAR_LEVEL = 19.95;  // visão do motorista: um pouco mais afastada que os 20.4 antigos, enxerga mais rua/laterais sem perder a cabine
const DRIVER_EYE_PITCH = 80;    // inclinação alta: câmera baixa, olhando para a frente
const DRIVER_LOOKAHEAD_METERS = 15; // centro da câmera do motorista à frente do ônibus: a curva aparece antes de chegar nela
let currentZoomLevel = ZOOM_FAR_LEVEL;
// Visões: 'far' (Longe), 'driver' (Motorista), 'front' (Frente)
// e 'overview' (Rota inteira).
let currentViewMode = 'far';

// Vista Longe por módulo: no Modo Livre um pouco mais próxima; no modo
// linha exatamente como sempre. Motorista (19.95) igual nos dois.
function farZoomLevelForMode(mode = currentGameMode) {
  return mode === 'free' ? ZOOM_FAR_FREE_LEVEL : ZOOM_FAR_LEVEL;
}
const ZOOM_FRONT_LEVEL = 19.05; // vista Frente: câmera à frente do carro
const FRONT_CAMERA_AHEAD_METERS = 17;
function effectiveCurrentZoomLevel() {
  if (currentViewMode === 'driver') return ZOOM_NEAR_LEVEL;
  if (currentViewMode === 'front') return ZOOM_FRONT_LEVEL;
  return farZoomLevelForMode();
}

// Antecipação de curva: a câmera aponta alguns graus além do rumo atual do
// ônibus, na direção do giro, para o traçado não sair da tela na curva.
function cameraLeadDeg(diffDeg) {
  return Math.max(-6, Math.min(6, diffDeg * 0.35));
}

// Resposta da câmera: suave em reta, mais rápida quando a diferença de
// bearing é grande (curva fechada), sem oscilar.
function cameraBearingRate(diffDeg) {
  return 10 + Math.min(14, Math.abs(diffDeg) * 0.35);
}

// ============================================================
// ANTECIPAÇÃO SUAVE DO OLHAR NA CURVA
// A aproximação/afastamento por velocidade foi removida a pedido
// do Fagner em 24/12/2026. Zoom, pitch e centro da câmera ficam
// fixos nos valores aprovados (Motorista 19,95/80°/15 m à frente;
// Longe 18,85 no Linha ou 19,25 no Livre, pitch 25°). O único
// deslocamento restante é girar o olhar alguns graus no sentido
// da curva próxima, sem aproximar nem afastar a câmera.
// ============================================================
const CAMERA_FEEL_STORAGE_KEY = 'simulador_bus_sensacao_camera';
let cameraFeelEnabled = (() => {
  try { return localStorage.getItem(CAMERA_FEEL_STORAGE_KEY) !== '0'; }
  catch (e) { return true; }
})();

function createCameraFeelState() {
  return { bearingLeadDeg: 0 };
}
let cameraFeelState = createCameraFeelState();

function cameraFeelClamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}
function cameraFeelSmoothstep(edge0, edge1, value) {
  const t = cameraFeelClamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Alvo instantâneo da antecipação. Função pura para teste: sem mapa,
// sem DOM e sem relógio. turn = { distanceMeters, turnDelta } ou null;
// steerRateDegPerSec só é usado sem rota (direção manual do Livre).
// Não devolve zoom/pitch/centro: esses valores são fixos no render.
function cameraFeelTarget(input = {}) {
  if (!input.enabled || input.viewMode === 'overview' || input.viewMode === 'front') {
    return { bearingLeadDeg: 0 };
  }

  const isDriver = input.viewMode === 'driver';
  const speedKmh = Math.abs(Number(input.speedKmh) || 0);
  // Parado: nenhuma antecipação. O olhar entra ao sair e some ao parar.
  const moving = cameraFeelSmoothstep(0, 10, speedKmh);
  if (moving <= 0) return { bearingLeadDeg: 0 };

  const turn = input.turn;
  let bearingLeadDeg = 0;
  if (turn && Number.isFinite(turn.distanceMeters) && Number.isFinite(turn.turnDelta)) {
    // Bordas invertidas: 0 a 190 m ou mais, 1 a 35 m ou menos.
    const nearFactor = cameraFeelSmoothstep(190, 35, Math.max(0, turn.distanceMeters));
    const angleFactor = cameraFeelClamp((Math.abs(turn.turnDelta) - 15) / 75, 0, 1);
    bearingLeadDeg = Math.sign(turn.turnDelta) *
      nearFactor * angleFactor * (isDriver ? 5 : 3);
  } else if (Number.isFinite(input.steerRateDegPerSec)) {
    const steer = cameraFeelClamp(input.steerRateDegPerSec, -30, 30);
    bearingLeadDeg = (steer / 30) * (isDriver ? 3 : 2);
  }

  return { bearingLeadDeg: bearingLeadDeg * moving };
}

// Um passo suavizado da antecipação. Também puro/testável. Desligada,
// o alvo é zero e o olhar volta suavemente ao rumo normal.
function cameraFeelStep(state, input = {}) {
  const dt = cameraFeelClamp(input.deltaTime, 0, 0.25);
  const target = cameraFeelTarget(input);
  const current = Number(state?.bearingLeadDeg) || 0;
  if (dt <= 0) return { bearingLeadDeg: current };
  const rate = input.enabled ? 2.2 : 3.74; // desligar volta sem degrau
  const next = current + (target.bearingLeadDeg - current) *
    (1 - Math.exp(-rate * dt));
  return {
    bearingLeadDeg: Math.abs(target.bearingLeadDeg - next) < 0.0005
      ? target.bearingLeadDeg
      : next
  };
}

function updateCameraFeelButton() {
  const btn = document.getElementById('btnToggleCameraFeel');
  if (!btn) return;
  btn.textContent = cameraFeelEnabled
    ? '🎥 Antecipação de curva: ligada'
    : '🎥 Antecipação de curva: desligada';
  btn.setAttribute('aria-pressed', cameraFeelEnabled ? 'true' : 'false');
  btn.classList.toggle('fast', cameraFeelEnabled);
}
function setCameraFeelEnabled(enabled, silent = false) {
  cameraFeelEnabled = Boolean(enabled);
  try {
    localStorage.setItem(CAMERA_FEEL_STORAGE_KEY, cameraFeelEnabled ? '1' : '0');
  } catch (e) {}
  updateCameraFeelButton();
  if (!silent) {
    showAlert(cameraFeelEnabled
      ? '🎥 Antecipação de curva ligada — zoom e inclinação continuam fixos'
      : '🎥 Antecipação de curva desligada — câmera fixa aprovada');
  }
}
document.getElementById('btnToggleCameraFeel')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setCameraFeelEnabled(!cameraFeelEnabled);
});
updateCameraFeelButton();

const keysPressed = { Up: false, Down: false, Left: false, Right: false };

// Direção mais firme no Modo Livre: o teto da taxa de giro cai com a
// velocidade (devagar manobra, rápido fica estável e não sai do traçado).
// Interpolação contínua, sem degrau: 52°/s até 20 km/h → 26°/s a 80+ km/h.
function freeSteerRateCapDegPerSec(speedKmh) {
  const absSpeed = Math.abs(speedKmh);
  if (absSpeed <= 20) return 52;
  if (absSpeed >= 80) return 26;
  return 52 - 26 * ((absSpeed - 20) / 60);
}

// Curva só com toque (Modo Livre), com resposta imediata: um toque claro
// gira um tanto fixo — ~21,2° até 20 km/h (manobra) e ~10,6° a 80+ km/h,
// o bastante para perceber a virada e iniciar curva/mudança de faixa sem
// precisar segurar ou arrastar. 55% do giro é aplicado NA HORA no rumo do
// ônibus ("toquei, virou") e o restante vem pelo impulso, que decai rápido
// (exp(-7,6·t) no gameLoop), então o giro total do toque é ~3,1 × teto / 7,6.
const FREE_TAP_TURN_MULTIPLIER = 3.1;
const FREE_TAP_INSTANT_FRACTION = 0.55;
const FREE_TAP_DECAY_PER_SEC = 7.6;
// Toques mais rápidos que isso não repetem a parcela instantânea (ela entra
// no impulso, que tem teto de acúmulo): apertar sem parar não fecha a curva.
const FREE_TAP_INSTANT_COOLDOWN_MS = 180;
let freeTapInstantCooldownUntil = 0;
let lastFreeTapDir = 0;
let lastFreeTapAtMs = -Infinity;
let lastFreeTapStrength = 0;

function freeTapTurnDeg(speedKmh) {
  return freeSteerRateCapDegPerSec(speedKmh) * FREE_TAP_TURN_MULTIPLIER / FREE_TAP_DECAY_PER_SEC;
}

// Volante livre e contínuo (celular/tablet): enquanto ele segura/arrasta o
// volante virado, o ônibus vira proporcionalmente ao ângulo. Zona morta no
// centro: soltou/centrou, segue firme reto na faixa, sem ficar virando.
const FREE_WHEEL_MAX_ANGLE_DEG = 75;
// Zona morta maior: toque leve perto da lateral não comanda giro.
// Só arrastar/segurar com intenção, passando bem do centro, vira.
const FREE_WHEEL_DEADZONE_DEG = 15;
const FREE_WHEEL_LIGHT_ANGLE_DEG = 34;
const FREE_STEER_LIGHT_FRACTION = 0.38;
let freeWheelHeld = false;
let freeWheelHeldAngleDeg = 0;

// Zonas do volante: só os terços laterais, fora das faixas de cima e de
// baixo, comandam a direção. Coordenadas normalizadas de -1 a 1 a partir
// do centro. Apertar em cima/embaixo retorna 0: não vira o ônibus.
const FREE_WHEEL_SIDE_ZONE_X = 1 / 3;
const FREE_WHEEL_TOP_BOTTOM_DEAD_Y = 0.46;

function freeWheelTouchDirection(xNorm, yNorm) {
  const x = Number(xNorm);
  const y = Number(yNorm);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  if (Math.abs(y) > FREE_WHEEL_TOP_BOTTOM_DEAD_Y) return 0;
  if (x <= -FREE_WHEEL_SIDE_ZONE_X) return -1;
  if (x >= FREE_WHEEL_SIDE_ZONE_X) return 1;
  return 0;
}

// Arrastar: o ângulo do volante vem só do movimento horizontal do dedo.
// O movimento vertical é ignorado de propósito, para arrastar para cima
// ou para baixo não girar o volante nem o ônibus.
function freeWheelDragAngleDeg(startAngleDeg, deltaXPx, stageWidthPx) {
  const width = Math.max(1, Number(stageWidthPx) || 1);
  // Arrastar precisa ser intencional: o mesmo deslocamento gira menos
  // que antes, filtrando tremida/toque leve sem impedir curva firme.
  const angle = (Number(startAngleDeg) || 0) +
    ((Number(deltaXPx) || 0) / width) * 132;
  return Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
    Math.min(FREE_WHEEL_MAX_ANGLE_DEG, angle));
}

// Ângulo inicial conforme onde o dedo pousou: encostar logo depois da
// zona lateral ainda é toque leve e nasce perto da zona morta; pousar na
// lateral de verdade já nasce como comando claro, para um toque virar sem
// precisar segurar ou arrastar muito.
function freeWheelStartAngleDeg(dir, xNorm) {
  const side = Math.sign(Number(dir) || 0);
  if (!side) return 0;
  const x = Math.min(1, Math.abs(Number(xNorm) || 0));
  const intensity = Math.max(0, Math.min(1,
    (x - FREE_WHEEL_SIDE_ZONE_X) / (1 - FREE_WHEEL_SIDE_ZONE_X)));
  return side * (16 + intensity * 49);
}

// Força de um toque rápido no volante. A raiz suaviza a diferença entre
// lateral e borda: toque claro já entrega a maior parte da curvinha, mas
// encostar de leve na entrada da zona continua sendo só uma correção.
function freeWheelTapStrength(maxAngleDeg) {
  const angle = Math.abs(Number(maxAngleDeg) || 0);
  if (angle <= FREE_WHEEL_DEADZONE_DEG + 2) return 0;
  const fraction = Math.max(0, Math.min(1,
    (angle - FREE_WHEEL_DEADZONE_DEG) /
    (FREE_WHEEL_MAX_ANGLE_DEG - FREE_WHEEL_DEADZONE_DEG)));
  return Math.max(0.12, Math.min(1, Math.pow(fraction, 0.55)));
}

function freeWheelSteerRateDegPerSec(wheelAngleDeg, speedKmh) {
  const angle = Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
    Math.min(FREE_WHEEL_MAX_ANGLE_DEG, Number(wheelAngleDeg) || 0));
  const beyondDeadzone = Math.abs(angle) - FREE_WHEEL_DEADZONE_DEG;
  if (beyondDeadzone <= 0) return 0;
  const fraction = Math.min(1,
    beyondDeadzone / (FREE_WHEEL_MAX_ANGLE_DEG - FREE_WHEEL_DEADZONE_DEG));
  // Resposta mais livre depois da zona morta: comando claro vira de forma
  // perceptível já no toque, sem perder a maciez dos primeiros graus.
  const shaped = Math.pow(fraction, 1.2);
  return Math.sign(angle) * freeSteerRateCapDegPerSec(speedKmh) * shaped;
}

// Filtro da taxa de giro: comando pequeno entra devagar e some sem
// zigue-zague; comando firme responde rápido; voltar ao centro é firme.
function freeSteerRateStepKmh(currentRate, targetRate, deltaTime, speedKmh) {
  const dt = Math.max(0, Math.min(0.1, Number(deltaTime) || 0));
  const cap = freeSteerRateCapDegPerSec(speedKmh);
  let target = Math.max(-cap, Math.min(cap, Number(targetRate) || 0));
  if (Math.abs(target) < 1.4) target = 0;
  const current = Math.max(-cap, Math.min(cap, Number(currentRate) || 0));
  if (dt <= 0) return current;
  const targetFraction = cap > 0 ? Math.abs(target) / cap : 0;
  const responsiveness = target === 0
    ? 15.0
    : (targetFraction <= FREE_STEER_LIGHT_FRACTION ? 6.5 : 17.0);
  let next = current + (target - current) *
    (1 - Math.exp(-responsiveness * dt));
  if (target === 0 && Math.abs(next) < 1.6) next = 0;
  return Math.max(-cap, Math.min(cap, next));
}

// Assistência suave de faixa/traçado, só com comando leve. Ela corrige
// poucos graus por segundo em direção à rota GPS; comando firme, erro
// grande (saída intencional) ou longe da rota desligam a assistência.
function freeLaneAssistRateDegPerSec(input = {}) {
  const speedKmh = Number(input.speedKmh) || 0;
  if (speedKmh < 5 || input.reverseEngaged) return 0;
  const cap = freeSteerRateCapDegPerSec(speedKmh);
  const commandRate = Number(input.commandRateDegPerSec) || 0;
  if (Math.abs(commandRate) > cap * FREE_STEER_LIGHT_FRACTION) return 0;
  if (input.wheelHeld && Math.abs(Number(input.wheelAngleDeg) || 0) >
      FREE_WHEEL_LIGHT_ANGLE_DEG) return 0;
  const distance = Number(input.distanceToRouteMeters);
  if (!Number.isFinite(distance) || distance > 18) return 0;
  const routeBearing = Number(input.routeBearingDeg);
  const vehicleHeading = Number(input.vehicleHeadingDeg);
  if (!Number.isFinite(routeBearing) || !Number.isFinite(vehicleHeading)) return 0;
  const lateral = Number(input.lateralMeters) || 0; // positivo = à direita da rota
  const lookahead = Math.max(16, Math.min(42, speedKmh * 0.32));
  const correctionDeg = Math.max(-11, Math.min(11,
    Math.atan2(-lateral, lookahead) * 180 / Math.PI));
  const desiredHeading = routeBearing + correctionDeg;
  const errorDeg = normalizeSignedAngle(desiredHeading - vehicleHeading);
  if (Math.abs(errorDeg) < 1.1 && Math.abs(lateral) < 0.8) return 0;
  if (Math.abs(errorDeg) > 27) return 0;
  const maxAssist = speedKmh >= 70 ? 4.6 : 7.0;
  return Math.max(-maxAssist, Math.min(maxAssist, errorDeg * 0.52));
}

const FREE_CURVE_SPEED_FACTOR = 0.85;   // na curva: 85% do cruzeiro (−15%)
const FREE_CURVE_HOLD_SEC = 0.8;        // segura a redução até 0,8 s após o último toque
const FREE_CURVE_DECEL_KMH_PER_SEC = 16; // desaceleração gentil, sem tranco
const FREE_CURVE_RECOVER_KMH_PER_SEC = 22; // retomada suave na reta/avenida
const FREE_CURVE_MIN_TARGET_KMH = 15;   // piso de manobra: não reduz abaixo disso

function freeCurveTargetKmh(cruiseKmh) {
  return Math.max(cruiseKmh * FREE_CURVE_SPEED_FACTOR,
    Math.min(cruiseKmh, FREE_CURVE_MIN_TARGET_KMH));
}

// Um passo do cruzeiro do Modo Livre (só para frente; ré/parado como antes).
// slowActive: virando agora → alvo 85%. recovering: acabou a curva →
// reacelera suave até o cruzeiro. Sem os dois, comportamento original.
function freeCruiseStepKmh(speedKmh, cruiseKmh, slowActive, recovering, deltaTime, opts = {}) {
  const accelCap = Number(opts.accelKmhPerSec) > 0 ? Number(opts.accelKmhPerSec) : 65;
  if (speedKmh < 0) return Math.min(cruiseKmh, speedKmh + accelCap * deltaTime);
  const target = slowActive ? freeCurveTargetKmh(cruiseKmh) : cruiseKmh;
  if (speedKmh > target) {
    const decel = Number(opts.decelKmhPerSec) > 0
      ? Number(opts.decelKmhPerSec)
      : (slowActive ? FREE_CURVE_DECEL_KMH_PER_SEC : 34);
    return Math.max(speedKmh - decel * deltaTime, target);
  }
  if (speedKmh < target) {
    const accel = (!slowActive && recovering)
      ? Math.min(FREE_CURVE_RECOVER_KMH_PER_SEC, accelCap) : accelCap;
    return Math.min(target, speedKmh + accel * deltaTime);
  }
  return speedKmh;
}

// Arrancada calma: ao ligar, primeiro atinge 40 km/h e segura um pouco
// nessa faixa para ele se acomodar; depois libera o cruzeiro de 129.
// Função pura/testável. Frear pausa a contagem; cair bem abaixo dos 40
// volta para a fase de subir.
function freeLaunchAdvance(state, input = {}) {
  let phase = state.phase || 'done';
  let holdSec = Math.max(0, Number(state.holdSec) || 0);
  const dt = Math.max(0, Number(input.deltaTime) || 0);
  const speedKmh = Number(input.speedKmh) || 0;
  if (!input.engineOn || phase === 'done') {
    return { phase: 'done', holdSec: 0, active: false, targetKmh: null };
  }
  if (phase === 'to40' && speedKmh >= FREE_LAUNCH_TARGET_KMH - 0.5) {
    phase = 'hold40';
    holdSec = 0;
  }
  if (phase === 'hold40') {
    if (speedKmh < FREE_LAUNCH_TARGET_KMH - 6) {
      phase = 'to40';
      holdSec = 0;
    } else if (!input.brakePressed) {
      holdSec += dt;
      if (holdSec >= FREE_LAUNCH_HOLD_SEC) {
        return { phase: 'done', holdSec: 0, active: false, targetKmh: null };
      }
    }
  }
  return { phase, holdSec, active: true, targetKmh: FREE_LAUNCH_TARGET_KMH };
}

function freeRampSmoothstep(t) {
  const x = Math.max(0, Math.min(1, Number(t) || 0));
  return x * x * (3 - 2 * x);
}

// Saída inicial: 0–1 km teto de 40; logo após 1 km, subida rápida
// (250 m) até o padrão 129 e teto 200. Depois disso, 100%.
function freeDepartureRampCapsKmh(distanceMeters) {
  const distance = Math.max(0, Number(distanceMeters) || 0);
  if (distance <= FREE_RAMP_CALM_METERS) {
    return { cruiseKmh: FREE_LAUNCH_TARGET_KMH, capKmh: FREE_LAUNCH_TARGET_KMH,
      phase: 'calm40', active: true };
  }
  if (distance >= FREE_RAMP_FULL_METERS) {
    return { cruiseKmh: CRUISE_TARGET_KMH, capKmh: FREE_MAX_SPEED_KMH,
      phase: 'full', active: false };
  }
  const factor = freeRampSmoothstep(
    (distance - FREE_RAMP_CALM_METERS) /
    (FREE_RAMP_FULL_METERS - FREE_RAMP_CALM_METERS));
  return {
    cruiseKmh: FREE_LAUNCH_TARGET_KMH +
      (CRUISE_TARGET_KMH - FREE_LAUNCH_TARGET_KMH) * factor,
    capKmh: FREE_LAUNCH_TARGET_KMH +
      (FREE_MAX_SPEED_KMH - FREE_LAUNCH_TARGET_KMH) * factor,
    phase: 'rising',
    active: true
  };
}

// Chegada ao ponto final: redução só no último quilômetro.
// Faltando 1 km ainda está no padrão; desce gradativo até 40 km/h
// faltando 250 m e encosta devagar até o ponto. Parada intermediária
// escolhida: só frenagem curta nos últimos 600 m para conseguir parar
// no ponto, sem velocidade baixa por um quilômetro inteiro.
function freeArrivalRampCapsKmh(remainingMeters, isStop = false) {
  const startMeters = isStop
    ? FREE_STOP_APPROACH_START_METERS : FREE_ARRIVAL_RAMP_START_METERS;
  const finalMeters = isStop
    ? FREE_STOP_APPROACH_FINAL_METERS : FREE_ARRIVAL_FINAL_METERS;
  if (!Number.isFinite(remainingMeters) || remainingMeters > startMeters) {
    return null;
  }
  const remaining = Math.max(0, Number(remainingMeters) || 0);
  if (remaining <= finalMeters) {
    const capKmh = Math.max(FREE_ARRIVAL_MIN_CAP_KMH,
      FREE_LAUNCH_TARGET_KMH * Math.sqrt(remaining / finalMeters));
    return { cruiseKmh: capKmh, capKmh, phase: 'arrival-final', active: true };
  }
  const factor = freeRampSmoothstep(
    (startMeters - remaining) / (startMeters - finalMeters));
  return {
    cruiseKmh: CRUISE_TARGET_KMH +
      (FREE_LAUNCH_TARGET_KMH - CRUISE_TARGET_KMH) * factor,
    capKmh: FREE_MAX_SPEED_KMH +
      (FREE_LAUNCH_TARGET_KMH - FREE_MAX_SPEED_KMH) * factor,
    phase: 'arrival',
    active: true
  };
}

// Combina saída inicial e chegada: manda sempre o teto mais baixo.
// Fora do primeiro quilômetro inicial e do último do ponto final
// (e da frenagem curta de parada), não há teto de rampa.
function freeRampCapsKmh(distanceMeters, remainingMeters = null, isStop = false) {
  const departure = freeDepartureRampCapsKmh(distanceMeters);
  const arrival = freeArrivalRampCapsKmh(remainingMeters, isStop);
  if (!arrival) return { ...departure, departure, arrival: null };
  const arrivalGoverns = arrival.cruiseKmh <= departure.cruiseKmh;
  return {
    cruiseKmh: Math.min(departure.cruiseKmh, arrival.cruiseKmh),
    capKmh: Math.min(departure.capKmh, arrival.capKmh),
    phase: arrivalGoverns ? arrival.phase : departure.phase,
    active: departure.active || arrival.active,
    departure,
    arrival
  };
}

function freeRampIndicatorTextFor(ramp, nextIsStop = false) {
  if (!ramp || !ramp.active) return '';
  const cruise = Math.round(ramp.cruiseKmh);
  if (ramp.phase === 'calm40') return '🌱 40';
  if (ramp.phase === 'rising') return `🌱 subindo ${cruise}`;
  if (ramp.phase === 'arrival') {
    return `${nextIsStop ? '🚏' : '🏁'} chegando ${cruise}`;
  }
  if (ramp.phase === 'arrival-final') {
    return `${nextIsStop ? '🚏' : '🏁'} encostando ${cruise}`;
  }
  return '';
}

// Nova viagem a partir do ponto inicial (origem ou retorno): só aqui
// a rampa recomeça. Parada, freio e religar no meio do trajeto nunca
// chamam isto, para não prender o ônibus devagar de novo.
function resetFreeRampForDeparture() {
  freeRampDistanceMeters = 0;
  freeRampIndicatorText = '🌱 40';
  freeLaunchPhase = 'to40';
  freeLaunchHoldSec = 0;
}

// Velocidade segura da curva conforme o quanto ela vira: curva leve
// pode ir mais rápido; curva fechada pede bem devagar.
function freeSignalCurveTargetKmh(turnDeltaDeg) {
  const angle = Math.abs(Number(turnDeltaDeg) || 0);
  return Math.round(Math.max(18, Math.min(55, 72 - angle * 0.48)));
}

// Seta + curva: só reduz quando ele aciona a seta correspondente.
// Com rota GPS, trava na curva indicada e desliga sozinha depois dela.
// Sem rota, vale enquanto ele estiver virando para o lado da seta.
// Função pura/testável.
function freeSignalCurveStep(state, input = {}) {
  const dt = Math.max(0, Number(input.deltaTime) || 0);
  let signalDir = Number(state.signalDir) || 0;
  let curve = state.curve || null;
  const idle = (justFinished) => ({
    signalDir, curve: null, activeTargetKmh: null, justFinished: Boolean(justFinished)
  });
  if (!input.engineOn || signalDir === 0) {
    const wasActive = Boolean(curve && curve.activeTargetKmh);
    if (!input.engineOn) signalDir = 0;
    return idle(wasActive);
  }
  const progress = Number.isFinite(input.progressMeters)
    ? Number(input.progressMeters) : null;
  // Curva já travada: mantém a redução até passar dela, depois a seta
  // desliga sozinha e o cruzeiro retoma.
  if (curve && curve.cornerProgressMeters != null && progress != null) {
    if (progress > curve.cornerProgressMeters + 40) {
      signalDir = 0;
      return idle(true);
    }
    curve = { ...curve, ageSec: (curve.ageSec || 0) + dt };
    if (curve.ageSec > 60) { signalDir = 0; return idle(true); }
    return { signalDir, curve, activeTargetKmh: curve.activeTargetKmh, justFinished: false };
  }
  const turn = input.turn;
  if (turn && Number.isFinite(turn.distanceMeters) &&
      turn.distanceMeters <= 450 &&
      (turn.isRight ? 1 : -1) === signalDir) {
    curve = {
      dir: signalDir,
      activeTargetKmh: freeSignalCurveTargetKmh(turn.turnDelta),
      cornerProgressMeters: progress != null
        ? progress + Math.max(0, turn.distanceMeters) : null,
      ageSec: 0,
      idleSec: 0
    };
    return { signalDir, curve, activeTargetKmh: curve.activeTargetKmh, justFinished: false };
  }
  // Sem curva da rota à frente: se ele está virando para o lado da
  // seta, reduz conforme o giro; parou de virar, a seta desliga.
  const steerRate = Number(input.steerRateDegPerSec) || 0;
  if (Math.sign(steerRate) === signalDir && Math.abs(steerRate) >= 3) {
    const target = Math.round(Math.max(25, Math.min(50, 56 - Math.abs(steerRate) * 0.9)));
    curve = { dir: signalDir, activeTargetKmh: target,
      cornerProgressMeters: null, ageSec: 0, idleSec: 0 };
    return { signalDir, curve, activeTargetKmh: target, justFinished: false };
  }
  if (curve && curve.cornerProgressMeters == null) {
    const idleSec = (curve.idleSec || 0) + dt;
    if (idleSec > 0.9) { signalDir = 0; return idle(true); }
    curve = { ...curve, idleSec };
    return { signalDir, curve, activeTargetKmh: curve.activeTargetKmh, justFinished: false };
  }
  // Seta ligada aguardando a curva aparecer: ainda sem redução extra.
  return { signalDir, curve: null, activeTargetKmh: null, justFinished: false };
}

// Alvo de desaceleração do freio conforme a velocidade: em alta, freia
// firme; perto de zero, alivia para não dar aquele tranco final.
function freeBrakeTargetDecelKmhPerSec(speedKmh) {
  const speed = Math.abs(Number(speedKmh) || 0);
  const target = speed < 15
    ? FREE_BRAKE_MIN_DECEL_KMH_PER_SEC + speed * 1.4
    : 42 + speed * 0.38;
  return Math.max(FREE_BRAKE_MIN_DECEL_KMH_PER_SEC,
    Math.min(FREE_BRAKE_MAX_DECEL_KMH_PER_SEC, target));
}

// Um passo de frenagem firme. A desaceleração persegue o alvo quase
// de imediato e a velocidade usa a média do passo: para rápido ao
// pressionar, mas sem teleporte nem salto de posição.
function freeBrakeStepKmh(speedKmh, brakeDecelKmhPerSec, deltaTime) {
  const dt = Math.max(0, Number(deltaTime) || 0);
  const speed = Number(speedKmh) || 0;
  const currentDecel = Math.max(0, Number(brakeDecelKmhPerSec) || 0);
  if (dt <= 0 || speed === 0) {
    return { speedKmh: speed, brakeDecelKmhPerSec: speed === 0 ? 0 : currentDecel };
  }
  const targetDecel = freeBrakeTargetDecelKmhPerSec(speed);
  // Mordida inicial: já no primeiro quadro o freio entra forte, sem
  // aquela demora de ir apertando aos poucos.
  const initialDecel = currentDecel === 0 ? targetDecel * 0.82 : currentDecel;
  const jerk = targetDecel > initialDecel
    ? FREE_BRAKE_APPLY_JERK_KMH_PER_SEC2
    : FREE_BRAKE_RELEASE_JERK_KMH_PER_SEC2;
  const nextDecel = initialDecel + Math.max(-jerk * dt,
    Math.min(jerk * dt, targetDecel - initialDecel));
  const averageDecel = (initialDecel + nextDecel) / 2;
  const nextSpeed = speed > 0
    ? Math.max(0, speed - averageDecel * dt)
    : Math.min(0, speed + averageDecel * dt);
  return {
    speedKmh: nextSpeed,
    brakeDecelKmhPerSec: nextSpeed === 0 ? 0 : nextDecel
  };
}

// Controle de velocidade do Modo Livre em um passo testável.
// - Cruzeiro armado: mantém 129 km/h (ou teto menor de rampa/parada/
//   engarrafamento/curva passado em cruiseKmh).
// - Acelerador segurado: sobe até o teto; soltou, volta ao cruzeiro.
// - Freio andando: para de imediato/firme e fica parado; depois de
//   qualquer parada, só anda de novo quando ele acelerar.
// - Segurar essa mesma primeira pressão NÃO engata a ré. Depois de
//   parar, ele precisa SOLTAR o freio e apertar de novo; segurando a
//   segunda pressão por ~2 s, só então a ré encaixa (máx. 15 km/h).
// - Soltar durante a contagem cancela a contagem, mas continua parado
//   e armado para apertar de novo. Acelerar cancela tudo e sai.
function freeCruiseControlStepKmh(state, input) {
  const dt = Math.max(0, Number(input.deltaTime) || 0);
  let reverseWaitSec = Math.max(0, Number(state.reverseWaitSec) || 0);
  let reverseEngaged = Boolean(state.reverseEngaged);
  let reverseArmed = Boolean(state.reverseArmed);
  let reverseReleasePending = Boolean(state.reverseReleasePending);
  let brakeDecelKmhPerSec = Math.max(0,
    Number(state.brakeDecelKmhPerSec) || 0);
  let waitingAccelerate = Boolean(state.waitingAccelerate);
  const result = (speedKmh, engaged) => ({
    speedKmh, engaged, reverseWaitSec, reverseEngaged,
    reverseArmed, reverseReleasePending, brakeDecelKmhPerSec,
    waitingAccelerate
  });

  // Ônibus desligado: pedal não arranca nem engata ré; só para suave.
  if (input.engineOn === false) {
    reverseWaitSec = 0;
    reverseEngaged = false;
    reverseArmed = false;
    reverseReleasePending = false;
    const speedNow = Number(state.speedKmh) || 0;
    if (speedNow !== 0) waitingAccelerate = true;
    if (input.brakePressed && speedNow !== 0) {
      const brakeStep = freeBrakeStepKmh(speedNow, brakeDecelKmhPerSec, dt);
      brakeDecelKmhPerSec = brakeStep.brakeDecelKmhPerSec;
      return result(brakeStep.speedKmh, false);
    }
    brakeDecelKmhPerSec = 0;
    const stopped = speedNow > 0
      ? Math.max(0, speedNow - 42 * dt)
      : Math.min(0, speedNow + 42 * dt);
    return result(stopped, false);
  }

  const cruiseKmh = Math.max(0, Number(input.cruiseKmh) || 0);
  const capKmh = Math.max(0, Number(input.capKmh) || 0);
  const reverseAllowed = input.reverseAllowed !== false;
  let speedKmh = Number(state.speedKmh) || 0;
  let engaged = Boolean(state.engaged);

  if (input.brakePressed) {
    if (speedKmh > 0) {
      // Primeira pressão andando: freia firme até zerar, sem ré. O
      // cruzeiro desarma já na pressão: soltar o freio, mesmo antes
      // de zerar, nunca faz o ônibus voltar a andar sozinho.
      engaged = false;
      waitingAccelerate = true;
      const brakeStep = freeBrakeStepKmh(speedKmh, brakeDecelKmhPerSec, dt);
      speedKmh = brakeStep.speedKmh;
      brakeDecelKmhPerSec = brakeStep.brakeDecelKmhPerSec;
      reverseWaitSec = 0;
      reverseEngaged = false;
      reverseArmed = false;
      reverseReleasePending = speedKmh === 0;
      return result(speedKmh, false);
    }
    if (speedKmh < 0 && !reverseEngaged) {
      waitingAccelerate = true;
      // Estado herdado sem ré engatada: para por completo primeiro.
      const brakeStep = freeBrakeStepKmh(speedKmh, brakeDecelKmhPerSec, dt);
      speedKmh = brakeStep.speedKmh;
      brakeDecelKmhPerSec = brakeStep.brakeDecelKmhPerSec;
      reverseWaitSec = 0;
      reverseArmed = false;
      reverseReleasePending = speedKmh === 0;
      return result(speedKmh, false);
    }
    brakeDecelKmhPerSec = 0;
    waitingAccelerate = true;
    if (!reverseAllowed) {
      reverseWaitSec = 0;
      reverseEngaged = false;
      reverseArmed = false;
      reverseReleasePending = false;
      return result(0, false);
    }
    if (reverseEngaged) {
      engaged = false;
      speedKmh = Math.max(MAX_REVERSE_SPEED_KMH,
        speedKmh - FREE_REVERSE_ACCEL_KMH_PER_SEC * dt);
      return result(speedKmh, engaged);
    }
    if (!reverseArmed) {
      // Ainda é a primeira pressão (ou apertou já parado): segura o
      // ônibus parado, mas não conta tempo para a ré. Precisa soltar.
      reverseWaitSec = 0;
      reverseReleasePending = true;
      return result(0, false);
    }
    // Segunda pressão, depois de soltar: segurando ~2 s, a ré encaixa.
    reverseReleasePending = false;
    reverseWaitSec += dt;
    if (reverseWaitSec >= FREE_REVERSE_WAIT_SEC) {
      reverseEngaged = true;
      reverseArmed = false;
      reverseWaitSec = 0;
      speedKmh = Math.max(MAX_REVERSE_SPEED_KMH,
        -FREE_REVERSE_ACCEL_KMH_PER_SEC * dt);
    } else {
      speedKmh = 0;
    }
    return result(speedKmh, false);
  }

  // Soltou o freio.
  brakeDecelKmhPerSec = 0;
  if (reverseReleasePending && speedKmh === 0 && reverseAllowed &&
      !input.acceleratePressed) {
    // Freou, parou e soltou: fica parado e armado. Não retoma o
    // cruzeiro sozinho, para dar tempo de apertar de novo para a ré.
    reverseReleasePending = false;
    reverseArmed = true;
    reverseWaitSec = 0;
    return result(0, false);
  }
  if (reverseArmed && speedKmh === 0 && !input.acceleratePressed) {
    // Soltou durante a contagem: cancela o tempo, continua parado e
    // armado; apertar de novo recomeça os ~2 s.
    reverseWaitSec = 0;
    waitingAccelerate = true;
    return result(0, false);
  }
  reverseWaitSec = 0;
  reverseReleasePending = false;

  if (waitingAccelerate && !input.acceleratePressed) {
    // Parou (freio/parada/destino/retorno): fica parado. Se soltou o
    // freio ainda rolando devagar, termina de parar sem cruzeiro.
    if (speedKmh > 0) speedKmh = Math.max(0, speedKmh - 42 * dt);
    else if (speedKmh < 0) {
      speedKmh = Math.min(0, speedKmh + 42 * dt);
      if (speedKmh === 0) {
        reverseEngaged = false;
        reverseArmed = reverseAllowed;
      }
    }
    return result(speedKmh, false);
  }

  if (input.acceleratePressed) {
    waitingAccelerate = false;
    reverseEngaged = false;
    reverseArmed = false;
    engaged = true;
    if (speedKmh < 0) {
      speedKmh = Math.min(cruiseKmh, speedKmh + 85 * dt);
    } else if (speedKmh > capKmh) {
      const capDecel = Number(input.decelKmhPerSec) > 0
        ? Number(input.decelKmhPerSec) : 85;
      speedKmh = Math.max(capKmh, speedKmh - capDecel * dt);
    } else if (speedKmh < capKmh) {
      const accelRate = speedKmh < cruiseKmh
        ? (Number(input.accelKmhPerSec) > 0
          ? Number(input.accelKmhPerSec) : 65)
        : 34;
      speedKmh = Math.min(capKmh, speedKmh + accelRate * dt);
    }
    return result(speedKmh, engaged);
  }

  if (engaged) {
    if (speedKmh < 0) {
      reverseEngaged = false;
      return result(Math.min(0, speedKmh + 26 * dt), false);
    }
    return result(freeCruiseStepKmh(
      speedKmh, cruiseKmh, Boolean(input.slowActive),
      Boolean(input.recovering), dt,
      { accelKmhPerSec: input.accelKmhPerSec,
        decelKmhPerSec: input.decelKmhPerSec }), engaged);
  }

  if (speedKmh > 0) {
    speedKmh = Math.max(0, speedKmh - 26 * dt);
    if (speedKmh === 0) waitingAccelerate = true;
  } else if (speedKmh < 0) {
    speedKmh = Math.min(0, speedKmh + 26 * dt);
    if (speedKmh === 0) {
      waitingAccelerate = true;
      reverseEngaged = false;
      // Já soltou o freio na ré e parou: próxima pressão é a segunda.
      reverseArmed = reverseAllowed;
    }
  }
  return result(speedKmh, engaged);
}

function freeCruiseIndicatorState(mode, engaged, brakePressed, dwellActive, speedKmh, engineOn = true, reverseWaitSec = 0, reverseEngaged = false, launchActive = false, signalTargetKmh = null, rampText = '', reverseArmed = false, reverseReleasePending = false, waitingAccelerate = false) {
  if (mode !== 'free' || dwellActive || engineOn === false) {
    return { visible: false, suspended: false, text: '' };
  }
  if (reverseEngaged || speedKmh < -0.5) {
    return { visible: true, suspended: true, text: '◀ RÉ' };
  }
  if (brakePressed && Math.abs(speedKmh) <= 0.05 && (reverseWaitSec > 0 || reverseArmed)) {
    const remaining = Math.max(1, Math.ceil(FREE_REVERSE_WAIT_SEC - reverseWaitSec));
    return { visible: true, suspended: true, text: `⏳ Ré em ${remaining}s` };
  }
  if (brakePressed && speedKmh > 0.05) {
    return { visible: true, suspended: true, text: '🛑 Freando' };
  }
  if (brakePressed && Math.abs(speedKmh) <= 0.05 && reverseReleasePending) {
    return { visible: true, suspended: true, text: '🛑 Parado · solte o freio' };
  }
  if (!brakePressed && Math.abs(speedKmh) <= 0.05 && reverseArmed) {
    return { visible: true, suspended: true, text: '🛑 Parado · acelere p/ sair' };
  }
  if (!brakePressed && Math.abs(speedKmh) <= 0.05 && waitingAccelerate) {
    return { visible: true, suspended: true, text: '🛑 Parado · acelere p/ sair' };
  }
  if (!engaged) return { visible: false, suspended: false, text: '' };
  if (signalTargetKmh) {
    return { visible: true, suspended: false,
      text: `🛡️ curva ${Math.round(signalTargetKmh)}` };
  }
  if (rampText) {
    return { visible: true, suspended: false, text: rampText };
  }
  if (launchActive) {
    return { visible: true, suspended: false, text: '🌱 40' };
  }
  return brakePressed
    ? { visible: true, suspended: true, text: '🛑 Parado' }
    : { visible: true, suspended: false, text: '⛴️ 129' };
}

function updateFreeCruiseIndicator() {
  const state = freeCruiseIndicatorState(
    currentGameMode, freeCruiseEngaged, Boolean(keysPressed.Down),
    Boolean(typeof freeGps !== 'undefined' && freeGps.dwell), currentSpeedKmh,
    freeEngineOn, freeReverseWaitSec, freeReverseEngaged,
    freeLaunchPhase !== 'done',
    freeSignalCurve ? freeSignalCurve.activeTargetKmh : null,
    freeRampIndicatorText, freeReverseArmed, freeReverseReleasePending,
    freeWaitingAccelerate);
  const key = `${state.visible}|${state.suspended}|${state.text}`;
  if (key === lastFreeCruiseIndicatorText) return;
  lastFreeCruiseIndicatorText = key;
  for (const id of ['freeCruiseIndicator', 'freeCruiseIndicatorMini']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.textContent = state.text;
    el.classList.toggle('visible', state.visible);
    el.classList.toggle('suspended', state.suspended);
  }
}

function triggerFreeTapSteer(dir, nowMs, strength = 1) {
  if (gameIsPaused() || currentGameMode !== 'free') return;
  const side = Math.sign(Number(dir) || 0);
  if (!side) return;
  const tapStrength = Math.max(0, Math.min(1, Number(strength) || 0));
  if (tapStrength <= 0) return;
  const now = typeof nowMs === 'number' ? nowMs : performance.now();

  // Toque leve alternando de lado em seguida é tratado como tremida:
  // cancela o impulso anterior em vez de jogar o ônibus para o outro
  // lado. Toque firme não passa por esse filtro.
  if (tapStrength <= 0.45 && lastFreeTapDir === -side &&
      now - lastFreeTapAtMs <= 520) {
    freeTapImpulseRate *= 0.18;
    freeSteerRate *= 0.30;
    lastFreeTapDir = side;
    lastFreeTapAtMs = now;
    lastFreeTapStrength = tapStrength;
    return;
  }
  lastFreeTapDir = side;
  lastFreeTapAtMs = now;
  lastFreeTapStrength = tapStrength;

  const cap = freeSteerRateCapDegPerSec(currentSpeedKmh);
  const totalTurnDeg = freeTapTurnDeg(currentSpeedKmh) * tapStrength;
  // Toque leve quase não tem parcela instantânea; firme mantém a resposta.
  const instantFraction = 0.12 + (FREE_TAP_INSTANT_FRACTION - 0.12) * tapStrength;
  const instantTurnDeg = totalTurnDeg * instantFraction;

  let appliedInstantDeg = 0;
  if (Math.abs(currentSpeedKmh) > 0.05 && now >= freeTapInstantCooldownUntil) {
    const reverseDirFactor = currentSpeedKmh < -0.5 ? -1 : 1;
    appliedInstantDeg = instantTurnDeg;
    vehicleHeading = (vehicleHeading + side * instantTurnDeg * reverseDirFactor + 360) % 360;
    freeTapInstantCooldownUntil = now + FREE_TAP_INSTANT_COOLDOWN_MS;
  }

  const impulse = (totalTurnDeg - appliedInstantDeg) * FREE_TAP_DECAY_PER_SEC;
  const maxAccumulated = cap * FREE_TAP_TURN_MULTIPLIER *
    (1 - FREE_TAP_INSTANT_FRACTION) * 1.7 *
    (0.32 + 0.68 * tapStrength);
  freeTapImpulseRate = Math.max(-maxAccumulated,
    Math.min(maxAccumulated, freeTapImpulseRate + side * impulse));
  // Não força a taxa atual: o filtro do gameLoop entra suave e também
  // devolve firme ao centro quando o comando acaba.
  if (tapStrength > 0.45) {
    freeSteerRate = Math.max(-cap,
      Math.min(cap, freeTapImpulseRate * 0.95));
  }

  // Só virada intencional arma a redução automática de curva.
  if (currentSpeedKmh > 5 && tapStrength > 0.45) {
    freeCurveSlowTimer = FREE_CURVE_HOLD_SEC;
    freeCurveRecovering = false;
  }
}

function calculateBearing(startCoord, endCoord) {
  const [startLng, startLat] = startCoord;
  const [endLng, endLat] = endCoord;

  const y = Math.sin((endLng - startLng) * Math.PI / 180) * Math.cos(endLat * Math.PI / 180);
  const x = Math.cos(startLat * Math.PI / 180) * Math.sin(endLat * Math.PI / 180) -
            Math.sin(startLat * Math.PI / 180) * Math.cos(endLat * Math.PI / 180) * Math.cos((endLng - startLng) * Math.PI / 180);

  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function normalizeSignedAngle(deg) {
  let a = (deg + 360) % 360;
  if (a > 180) a -= 360;
  return a;
}

function lerpHeading(current, target, factor) {
  const clampedFactor = Math.min(1, Math.max(0, factor));
  let diff = normalizeSignedAngle(target - current);
  return (current + diff * clampedFactor + 360) % 360;
}

function headingDifferenceDeg(a, b) {
  return Math.abs(normalizeSignedAngle(a - b));
}

// A câmera só é reaplicada quando algo mudou de verdade: centro andou mais de
// 0,15 m, bearing girou mais de 0,02° ou zoom/pitch mudaram (botões de zoom).
// Com o ônibus parado, nenhum jumpTo é chamado e a tela fica totalmente quieta.
function shouldUpdateCamera(next, last) {
  if (!last) return true;
  if (Math.abs(next.zoom - last.zoom) > 0.001) return true;
  if (Math.abs(next.pitch - last.pitch) > 0.001) return true;
  if (headingDifferenceDeg(next.bearing, last.bearing) > 0.02) return true;
  return getMetersBetween(next.center, last.center) > 0.15;
}

function shouldUpdateMarker(coords, rotation, last) {
  if (!last) return true;
  if (headingDifferenceDeg(rotation, last.rotation) > 0.02) return true;
  return getMetersBetween(coords, last.coords) > 0.1;
}

function applyRightLaneOffset(lng, lat, headingDeg, lateralMeters) {
  if (!Number.isFinite(lateralMeters) || Math.abs(lateralMeters) < 1e-6) {
    return [lng, lat];
  }
  const perpHeading = (headingDeg + 90) % 360;
  const perpRad = (perpHeading * Math.PI) / 180;
  const metersPerDegreeLat = 111320;
  const cosLat = Math.max(0.1, Math.cos(lat * (Math.PI / 180)));
  const metersPerDegreeLng = 111320 * cosLat;
  return [
    lng + (lateralMeters * Math.sin(perpRad)) / metersPerDegreeLng,
    lat + (lateralMeters * Math.cos(perpRad)) / metersPerDegreeLat
  ];
}

// Distâncias acumuladas do trajeto ativo, calculadas uma vez por rota
// (a posição dos auxiliares é derivada daqui, sempre sobre o trajeto).
let routeCumulativeCache = { path: null, cumulative: [], totalMeters: 0 };
function getRouteCumulative() {
  if (!Array.isArray(activePath) || activePath.length < 2) {
    return { cumulative: [], totalMeters: 0 };
  }
  if (routeCumulativeCache.path !== activePath ||
      routeCumulativeCache.cumulative.length !== activePath.length) {
    const cumulative = [0];
    for (let i = 1; i < activePath.length; i++) {
      cumulative.push(cumulative[i - 1] + getMetersBetween(activePath[i - 1], activePath[i]));
    }
    routeCumulativeCache = {
      path: activePath,
      cumulative,
      totalMeters: cumulative[cumulative.length - 1]
    };
  }
  return routeCumulativeCache;
}

function getRouteProgressMeters(segIndex, segProgress) {
  if (!Array.isArray(activePath) || activePath.length < 2) return 0;
  const { cumulative } = getRouteCumulative();
  const idx = Math.max(0, Math.min(segIndex, cumulative.length - 1));
  return (cumulative[idx] || 0) + Math.max(0, segProgress);
}

function findClosestPointOnRoute(lng, lat) {
  if (!Array.isArray(activePath) || activePath.length === 0) {
    return {
      coord: [lng, lat],
      distanceMeters: 0,
      segIndex: currentSegIndex,
      routeProgressMeters: getRouteProgressMeters(currentSegIndex, segProgressMeters)
    };
  }
  if (activePath.length === 1) {
    return {
      coord: [...activePath[0]],
      distanceMeters: getMetersBetween([lng, lat], activePath[0]),
      segIndex: 0,
      routeProgressMeters: 0
    };
  }

  const metersPerDegreeLat = 111320;
  const cosLat = Math.max(0.1, Math.cos(lat * (Math.PI / 180)));
  const metersPerDegreeLng = 111320 * cosLat;

  const px = (lng - activePath[0][0]) * metersPerDegreeLng;
  const py = (lat - activePath[0][1]) * metersPerDegreeLat;

  let bestDistSq = Infinity;
  let bestCoord = activePath[0];
  let bestSegIdx = 0;
  let bestSegT = 0;

  let prevX = 0;
  let prevY = 0;
  const segLengths = [];

  for (let i = 0; i < activePath.length - 1; i++) {
    const a = activePath[i];
    const b = activePath[i + 1];
    const bx = (b[0] - activePath[0][0]) * metersPerDegreeLng;
    const by = (b[1] - activePath[0][1]) * metersPerDegreeLat;

    const dx = bx - prevX;
    const dy = by - prevY;
    const lenSq = dx * dx + dy * dy;
    segLengths.push(Math.sqrt(lenSq));

    let t = 0;
    if (lenSq > 1e-6) {
      t = ((px - prevX) * dx + (py - prevY) * dy) / lenSq;
      t = Math.max(0, Math.min(1, t));
    }

    const projX = prevX + t * dx;
    const projY = prevY + t * dy;
    const distSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSegIdx = i;
      bestSegT = t;
      bestCoord = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t
      ];
    }

    prevX = bx;
    prevY = by;
  }

  let accMeters = 0;
  for (let j = 0; j < bestSegIdx; j++) {
    accMeters += segLengths[j] || 0;
  }
  accMeters += (segLengths[bestSegIdx] || 0) * bestSegT;

  return {
    coord: bestCoord,
    distanceMeters: Math.sqrt(bestDistSq),
    segIndex: bestSegIdx,
    routeProgressMeters: accMeters
  };
}

function advanceAlongActivePath(stateObj, distanceMeters) {
  let remDist = distanceMeters;
  while (remDist > 0 && stateObj.segIndex < activePath.length - 1) {
    const p1 = activePath[stateObj.segIndex];
    const p2 = activePath[stateObj.segIndex + 1];

    if (stateObj.segLength <= 0) {
      stateObj.segLength = getMetersBetween(p1, p2);
    }

    if (stateObj.segLength <= 0.1) {
      stateObj.segIndex++;
      stateObj.segProgress = 0;
      stateObj.segLength = stateObj.segIndex < activePath.length - 1
        ? getMetersBetween(activePath[stateObj.segIndex], activePath[stateObj.segIndex + 1])
        : 0;
      continue;
    }

    const leftInSeg = stateObj.segLength - stateObj.segProgress;
    if (remDist < leftInSeg) {
      stateObj.segProgress += remDist;
      remDist = 0;
      const ratio = stateObj.segProgress / stateObj.segLength;
      stateObj.lng = p1[0] + (p2[0] - p1[0]) * ratio;
      stateObj.lat = p1[1] + (p2[1] - p1[1]) * ratio;
      stateObj.heading = calculateBearing(p1, p2);
    } else {
      remDist -= leftInSeg;
      stateObj.segIndex++;
      stateObj.segProgress = 0;
      if (stateObj.segIndex >= activePath.length - 1) {
        stateObj.lng = activePath[activePath.length - 1][0];
        stateObj.lat = activePath[activePath.length - 1][1];
        stateObj.finished = true;
        break;
      } else {
        const nextP1 = activePath[stateObj.segIndex];
        const nextP2 = activePath[stateObj.segIndex + 1];
        stateObj.segLength = getMetersBetween(nextP1, nextP2);
        stateObj.lng = nextP1[0];
        stateObj.lat = nextP1[1];
        stateObj.heading = calculateBearing(nextP1, nextP2);
      }
    }
  }
}

// ============================================================
// PARADAS FIÉIS NOS PONTOS CADASTRADOS (MÁX. 4S / ALEATÓRIAS)
// ============================================================

const ENABLE_ROUTE_STOPS = true;
const STOP_MAX_SNAP_METERS = 60;
const STOP_CENTERLINE_TOLERANCE_METERS = 3.0;
const STOP_MAX_DWELL_SECONDS = 4;
const STOP_MIN_DWELL_SECONDS = 1.5;
const STOP_DECEL_MPS2 = 2.4;
const STOP_ARRIVAL_TOLERANCE_METERS = 0.5;
const STOP_FIXED_DWELL_SECONDS = 2;
const STOP_FINAL_DWELL_SECONDS = 120;
const STOP_MIN_CREEP_KMH = 4;
const STOP_SECOND_PASS_MARGIN_METERS = 15;
const STOP_MERGE_DISTANCE_METERS = 0;
const STOP_IGNORE_NEAR_START_METERS = 6;
const STOP_IGNORE_NEAR_END_METERS = 2;
const STOP_RANDOM_SELECTION_RATIO = 0.5;

let activeStops = [];
let lineStartPending = false;
let activeStopMarkers = [];
let nextStopIdx = 0;
let stopDwell = null;

const URBAN_PASSENGER_CAPACITY = 71;
const RODOVIARIO_PASSENGER_CAPACITY = 42;
let passengerState = { capacity: URBAN_PASSENGER_CAPACITY, occupancy: 0, active: false, rodoviario: false };
let passengerHudEl = null;
let returnCountdownEl = null;

function ensureRouteHudElements() {
  if (!passengerHudEl) {
    passengerHudEl = document.createElement('div');
    passengerHudEl.id = 'passengerHud';
    passengerHudEl.style.cssText = 'position:fixed;right:8px;top:70px;background:rgba(15,23,42,0.85);color:#e2e8f0;padding:4px 9px;border-radius:8px;font-size:12px;font-weight:700;z-index:999980;display:none;pointer-events:none;';
    document.body.appendChild(passengerHudEl);
  }
  if (!returnCountdownEl) {
    returnCountdownEl = document.createElement('div');
    returnCountdownEl.id = 'returnCountdown';
    returnCountdownEl.style.cssText = 'position:fixed;left:50%;top:70px;transform:translateX(-50%);background:#b45309;color:#fff;padding:6px 12px;border-radius:10px;font-size:14px;font-weight:800;z-index:999980;display:none;pointer-events:none;white-space:nowrap;';
    document.body.appendChild(returnCountdownEl);
  }
}

function updatePassengerHud() {
  ensureRouteHudElements();
  const show = passengerState.active && currentGameMode === 'line';
  passengerHudEl.style.display = show ? 'block' : 'none';
  if (show) {
    const act = passengerState.lastBoard !== undefined
      ? `  ↑${passengerState.lastBoard} ↓${passengerState.lastAlight}`
      : '';
    passengerHudEl.textContent = `👥 ${passengerState.occupancy}/${passengerState.capacity}${act}`;
    positionPassengerHud();
  }
}

function positionPassengerHud() {
  if (!passengerHudEl || !sideMinimapBox || passengerHudEl.style.display === 'none') return;
  const r = sideMinimapBox.getBoundingClientRect();
  if (!r || r.height === 0) return;
  passengerHudEl.style.right = '8px';
  passengerHudEl.style.top = Math.max(0, r.top - passengerHudEl.offsetHeight - 6) + 'px';
}

function hidePassengerHud() {
  if (passengerHudEl) passengerHudEl.style.display = 'none';
}

function showReturnCountdown(seconds) {
  ensureRouteHudElements();
  returnCountdownEl.style.display = 'block';
  returnCountdownEl.textContent = `🚌 Saída do retorno em ${Math.ceil(seconds)}s`;
}

function hideReturnCountdown() {
  if (returnCountdownEl) returnCountdownEl.style.display = 'none';
}

function initPassengers(isRodoviario) {
  const cap = isRodoviario ? RODOVIARIO_PASSENGER_CAPACITY : URBAN_PASSENGER_CAPACITY;
  passengerState = {
    capacity: cap,
    occupancy: isRodoviario ? 0 : Math.round(cap * 0.5),
    active: currentGameMode === 'line' && activeStops.length > 0,
    rodoviario: isRodoviario
  };
  updatePassengerHud();
}

function randomBetween(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

// Embarque e desembarque aleatórios em cada ponto, chegando ao alvo da fase
function stopActivity(occ, target, cap, maxExtra) {
  let t = Math.max(0, Math.min(cap, Math.round(target)));
  const need = t - occ;
  let x = randomBetween(0, maxExtra);
  x = Math.max(0, Math.min(x, occ - Math.max(0, -need)));
  let board = Math.max(0, need) + x;
  let alight = Math.max(0, -need) + x;
  if (board + alight === 0) {
    if (occ < cap) { board = 1; t = occ + 1; }
    else { alight = 1; t = occ - 1; }
  }
  return { board, alight, occ: t };
}

function emptyTarget(occ, left) {
  if (left <= 1) return 0;
  return Math.max(0, occ - randomBetween(Math.ceil(occ / left * 0.6), Math.ceil(occ / left * 1.4)));
}

// Regras de lotação aplicadas ao ônibus do jogador a cada parada
function applyStopPassengers(stop) {
  const ps = passengerState;
  if (!ps.active) return;
  const n = activeStops.length;
  const i = stop.stopIndex;
  const cap = ps.capacity;
  const occ = ps.occupancy;
  let res;

  if (ps.rodoviario) {
    if (i >= n - 2) {
      res = stopActivity(occ, emptyTarget(occ, n - i), cap, 2);
    } else {
      res = stopActivity(occ, occ + randomBetween(-3, 6), cap, 4);
    }
  } else {
    const returnIdx = activeStops.findIndex(st => st.isReturn);
    if (returnIdx >= 0 && i === returnIdx) {
      res = stopActivity(occ, Math.round(cap * 0.5), cap, 6);
    } else if (returnIdx >= 0 && i < returnIdx && i >= returnIdx - 5) {
      res = stopActivity(occ, emptyTarget(occ, returnIdx - i), cap, 3);
    } else {
      const segStart = returnIdx >= 0 && i > returnIdx ? returnIdx + 1 : 0;
      const j = i - segStart;
      if (j >= 0 && j < 6) {
        const remaining = cap - occ;
        const target = j === 5
          ? cap
          : occ + randomBetween(Math.floor(remaining / (6 - j) * 0.5), Math.ceil(remaining / (6 - j) * 1.5));
        res = stopActivity(occ, target, cap, 2);
      } else if (i >= n - 5) {
        res = stopActivity(occ, emptyTarget(occ, n - i), cap, 3);
      } else {
        const target = occ + randomBetween(-4, 4);
        res = stopActivity(occ, Math.max(Math.round(cap * 0.3), Math.min(Math.round(cap * 0.9), target)), cap, 3);
      }
    }
  }

  ps.occupancy = res.occ;
  ps.lastBoard = res.board;
  ps.lastAlight = res.alight;
  updatePassengerHud();
}

function resetActiveStops() {
  activeStops = [];
  activeStopMarkers = [];
  nextStopIdx = 0;
  stopDwell = null;
  passengerState.active = false;
  hidePassengerHud();
  hideReturnCountdown();
}

function getRawStopCoord(item) {
  if (!item) return null;
  if (Array.isArray(item)) return item;
  if (Array.isArray(item.coordenadas)) return item.coordenadas;
  if (Array.isArray(item.coords)) return item.coords;
  if (Array.isArray(item.coord)) return item.coord;
  return null;
}

function collectStopCandidates(coord, path, cum) {
  const mLat = 111320;
  const mLng = 111320 * Math.max(0.1, Math.cos(coord[1] * Math.PI / 180));
  const per = [];

  for (let i = 0; i < path.length - 1; i++) {
    const ax = (path[i][0] - coord[0]) * mLng;
    const ay = (path[i][1] - coord[1]) * mLat;
    const bx = (path[i + 1][0] - coord[0]) * mLng;
    const by = (path[i + 1][1] - coord[1]) * mLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;

    let t = 0;
    let cross = 0;
    if (len2 > 1e-9) {
      t = Math.max(0, Math.min(1, (-ax * dx - ay * dy) / len2));
      cross = (dx * (-ay) - dy * (-ax)) / Math.sqrt(len2);
    }
    const px = ax + t * dx;
    const py = ay + t * dy;
    per.push({
      d: Math.sqrt(px * px + py * py),
      cross,
      prog: cum[i] + t * (cum[i + 1] - cum[i])
    });
  }

  const minima = [];
  for (let i = 0; i < per.length; i++) {
    const c = per[i];
    if (c.d > STOP_MAX_SNAP_METERS) continue;
    const prevD = i > 0 ? per[i - 1].d : Infinity;
    const nextD = i < per.length - 1 ? per[i + 1].d : Infinity;
    if (c.d <= prevD && c.d <= nextD) minima.push(c);
  }

  minima.sort((a, b) => a.prog - b.prog);
  const merged = [];
  for (const c of minima) {
    const last = merged[merged.length - 1];
    if (last && c.prog - last.prog < 30) {
      if (c.d < last.d) merged[merged.length - 1] = c;
    } else {
      merged.push(c);
    }
  }
  return merged;
}

function buildActiveStops(rawPontos, path) {
  if (!Array.isArray(rawPontos) || rawPontos.length === 0 || !Array.isArray(path) || path.length < 2) return [];

  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + getMetersBetween(path[i - 1], path[i]));
  }
  const totalMeters = cum[cum.length - 1];
  const stops = [];

  rawPontos.forEach((p, idx) => {
    const coord = getRawStopCoord(p);
    const rawId = p && (p.id ?? p.identificador ?? p.IDENTIFICADOR_PONTO_ONIBUS);
    const label = rawId !== undefined && rawId !== null && String(rawId).trim() !== ''
      ? String(rawId).trim()
      : String(idx + 1);

    if (!isValidCoordPair(coord)) return;

    const candidates = collectStopCandidates(coord, path, cum);
    if (candidates.length === 0) return;

    let chosen = candidates.filter(c => c.cross < 0 || c.d <= STOP_CENTERLINE_TOLERANCE_METERS);
    if (chosen.length > 1) {
      const bestD = Math.min(...chosen.map(c => c.d));
      chosen = chosen.filter(c => c.d <= bestD + STOP_SECOND_PASS_MARGIN_METERS);
    }
    if (chosen.length === 0) {
      const nearest = candidates.reduce((a, b) => (b.d < a.d ? b : a));
      chosen = [nearest];
    }

    const pointLabelText = `${p && p.nome ? String(p.nome) : ''} ${p && p.id !== undefined ? String(p.id) : ''}`;
    const isReturnPoint = pointLabelText.toLowerCase().replace(/\s+/g, ' ').includes('ponto de retorno');
    const dwellSeconds = isReturnPoint ? STOP_FINAL_DWELL_SECONDS : STOP_FIXED_DWELL_SECONDS;
    const nome = p && p.nome ? String(p.nome) : `Ponto ${label}`;

    for (const c of chosen) {
      stops.push({
        routeMeters: c.prog,
        id: label,
        nome,
        dwellSeconds,
        isReturn: isReturnPoint,
        coords: [Number(coord[0]), Number(coord[1])],
        offsetMeters: c.d
      });
    }
  });

  stops.sort((a, b) => a.routeMeters - b.routeMeters);

  const mergedStops = [];
  for (const s of stops) {
    if (s.routeMeters < STOP_IGNORE_NEAR_START_METERS) continue;
    s.routeMeters = Math.min(s.routeMeters, totalMeters - 0.5);
    const last = mergedStops[mergedStops.length - 1];
    if (last && s.routeMeters - last.routeMeters < STOP_MERGE_DISTANCE_METERS) {
      last.dwellSeconds = Math.min(STOP_MAX_DWELL_SECONDS, Math.max(last.dwellSeconds, s.dwellSeconds));
      continue;
    }
    mergedStops.push(s);
  }

  mergedStops.forEach((st, idx) => { st.stopIndex = idx; });
  return mergedStops;
}

function setupRouteStops(lineData, path) {
  resetActiveStops();
  if (!ENABLE_ROUTE_STOPS || !lineData) return;
  const sourceStops = Array.isArray(lineData.paradas) && lineData.paradas.length > 0
    ? lineData.paradas
    : lineData.pontos;
  activeStops = buildActiveStops(sourceStops, path);

  const seen = new Set();
  activeStopMarkers = [];
  for (const s of activeStops) {
    const key = `${s.id}|${s.coords[0]}|${s.coords[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    activeStopMarkers.push(s.coords);
  }
  if (activeStops.length > 0) {
    routeCheckpointState.milestones = [];
  }
}

function getNextStop(progressMeters) {
  while (nextStopIdx < activeStops.length && activeStops[nextStopIdx].routeMeters < progressMeters - 1.5) {
    nextStopIdx++;
  }
  return activeStops[nextStopIdx] || null;
}

function getStopApproachSpeedCapKmh(remainingMeters) {
  const groundMps = Math.sqrt(2 * STOP_DECEL_MPS2 * Math.max(0, remainingMeters));
  const displayKmh = (groundMps / Math.max(0.5, speedMultiplier)) * 3.6;
  return Math.max(STOP_MIN_CREEP_KMH, displayKmh);
}

function beginStopDwell(stop) {
  nextStopIdx++;
  currentSpeedKmh = 0;
  applyStopPassengers(stop);
  const dwellSec = Math.max(0.5, Number(stop.dwellSeconds) || STOP_FIXED_DWELL_SECONDS);
  stopDwell = { stop, remaining: dwellSec };
  playAirBrakeSound(1);
  playDoorSound();
  console.info('[Parada] iniciada:', stop.nome, '| espera:', dwellSec + 's', '| km no trajeto:', (stop.routeMeters/1000).toFixed(2));
  showAlert(`🚏 ${stop.nome} • parada (${dwellSec.toFixed(0)}s)`);
}

function tickStopDwell(deltaTime) {
  if (!stopDwell || !isTripActive || isLineFinished) {
    hideReturnCountdown();
    return;
  }
  currentSpeedKmh = 0;
  stopDwell.remaining -= deltaTime * Math.max(1, speedMultiplier);
  if (stopDwell.remaining <= 0) {
    stopDwell = null;
    playDoorSound();
    hideReturnCountdown();
    updateTripStatus();
    return;
  }
  const badge = document.getElementById('tripStatusBadge');
  if (badge) {
    const text = `🚏 ${stopDwell.stop.nome} • ${Math.ceil(stopDwell.remaining)}s`;
    if (badge.textContent !== text) badge.textContent = text;
  }
  if (stopDwell.stop.isReturn) {
    showReturnCountdown(stopDwell.remaining);
  } else {
    hideReturnCountdown();
  }
}

function addStopMarkersToMap() {
  try {
    if (!map || activeStopMarkers.length === 0) return;
    for (const coords of activeStopMarkers) {
      const el = document.createElement('div');
      el.style.cssText = 'width:12px;height:12px;border-radius:50%;background:#f59e0b;border:2px solid #ffffff;box-sizing:border-box;box-shadow:0 0 3px rgba(0,0,0,0.6);';
      el.style.setProperty('z-index', '1', 'important');
      new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(coords).addTo(map);
    }
  } catch (err) {
    console.warn('[paradas] Não foi possível desenhar os pontos no mapa:', err);
  }
}

// ============================================================
// GPS DE CURVAS (ESQUERDA / DIREITA), SETAS DO TRAJETO E RAIO
// ============================================================

const ROAD_ARROW_MAX_COUNT = 12;
const roadArrowsPool = [];

function createRoadArrowElement() {
  const el = document.createElement('div');
  el.className = 'road-arrow-marker';
  el.innerHTML = `
    <svg class="road-arrow-svg" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
      <circle class="road-arrow-circle" cx="16" cy="16" r="13.5" fill="rgba(15, 23, 42, 0.85)" stroke="#38bdf8" stroke-width="2" />
      <path class="road-arrow-path" d="M16 6 L23.5 18.5 L18.2 16.8 L18.2 25.5 L13.8 25.5 L13.8 16.8 L8.5 18.5 Z" fill="#38bdf8" stroke="#ffffff" stroke-width="1" stroke-linejoin="round" />
    </svg>
  `;
  return el;
}

function ensureRoadArrowsPool() {
  if (!map) return;
  while (roadArrowsPool.length < ROAD_ARROW_MAX_COUNT) {
    const el = createRoadArrowElement();
    const marker = new maplibregl.Marker({
      element: el,
      anchor: 'center',
      rotationAlignment: 'map',
      pitchAlignment: 'map'
    })
      .setLngLat([busLng || 0, busLat || 0])
      .setRotation(0)
      .addTo(map);
    roadArrowsPool.push({ el, marker });
  }
}

function clearRoadArrows() {
  for (const item of roadArrowsPool) {
    if (item.marker) {
      try { item.marker.remove(); } catch (e) {}
    }
  }
  roadArrowsPool.length = 0;
  if (gpsTurnBanner) {
    gpsTurnBanner.style.display = 'none';
  }
}

function detectUpcomingTurn(startSegIdx) {
  if (!Array.isArray(activePath) || activePath.length < 3) return null;

  const maxIdx = activePath.length - 2;
  const startIdx = Math.max(0, startSegIdx);
  let accumulatedMeters = 0;

  for (let i = startIdx; i < maxIdx; i++) {
    const pA = activePath[i];
    const pB = activePath[i + 1];
    const pC = activePath[i + 2];

    const segLen = getMetersBetween(pA, pB);
    const nextSegLen = getMetersBetween(pB, pC);
    if (segLen < 2 || nextSegLen < 2) {
      accumulatedMeters += segLen;
      continue;
    }

    const distFromBusToCorner = (i === startIdx)
      ? Math.max(0, getMetersBetween([busLng, busLat], pB))
      : accumulatedMeters + segLen;

    if (distFromBusToCorner > 240) break;

    const b1 = calculateBearing(pA, pB);
    const b2 = calculateBearing(pB, pC);
    const turnDelta = normalizeSignedAngle(b2 - b1);

    if (Math.abs(turnDelta) >= 20) {
      const isRight = turnDelta > 0;
      const isSharp = Math.abs(turnDelta) >= 72;
      let actionLabel = isRight ? 'Vire à direita' : 'Vire à esquerda';
      let iconSymbol = isRight ? '↱' : '↰';

      if (isSharp) {
        actionLabel = isRight ? 'Dobre à direita' : 'Dobre à esquerda';
        iconSymbol = isRight ? '⤵' : '⤶';
      }

      return {
        coord: pB,
        distanceMeters: distFromBusToCorner,
        turnDelta,
        actionLabel,
        iconSymbol,
        isRight
      };
    }

    accumulatedMeters += segLen;
  }

  return null;
}

function updateGpsTurnGuidance(upcomingTurn, outOfRadius) {
  if (!gpsTurnBanner) return;

  if (currentGameMode !== 'line' || isLineFinished || !Array.isArray(activePath) || activePath.length < 2) {
    gpsTurnBanner.style.display = 'none';
    return;
  }

  const iconEl = document.getElementById('gpsTurnIcon');
  const actionEl = document.getElementById('gpsTurnAction');
  const distEl = document.getElementById('gpsTurnDist');

  if (outOfRadius) {
    gpsTurnBanner.style.display = 'flex';
    gpsTurnBanner.classList.remove('urgent');
    if (iconEl) iconEl.textContent = '🧭';
    if (actionEl) actionEl.textContent = 'Retorne para o trajeto';
    if (distEl) distEl.textContent = `Limite ${ROUTE_CORRIDOR_RADIUS_METERS} m`;
    return;
  }

  if (!upcomingTurn) {
    gpsTurnBanner.style.display = 'flex';
    gpsTurnBanner.classList.remove('urgent');
    if (iconEl) iconEl.textContent = '⬆';
    if (actionEl) actionEl.textContent = 'Siga em frente na rota';
    if (distEl) distEl.textContent = 'Via principal';
    return;
  }

  const isImminent = upcomingTurn.distanceMeters <= 45;
  gpsTurnBanner.style.display = 'flex';
  gpsTurnBanner.classList.toggle('urgent', isImminent);

  if (iconEl) iconEl.textContent = upcomingTurn.iconSymbol;
  if (actionEl) actionEl.textContent = upcomingTurn.actionLabel;
  if (distEl) {
    distEl.textContent = upcomingTurn.distanceMeters < 10
      ? 'Agora'
      : `em ${Math.round(upcomingTurn.distanceMeters)} m`;
  }
}

function updateGuidanceArrowsAndRadius(closest, now = performance.now()) {
  if (!map || currentGameMode !== 'line' || !Array.isArray(activePath) || activePath.length < 2 || isLineFinished) {
    for (const item of roadArrowsPool) {
      item.el.style.display = 'none';
    }
    if (gpsTurnBanner) gpsTurnBanner.style.display = 'none';
    isOutOfRouteRadius = false;
    sideMinimapBox.classList.remove('out-of-radius');
    return null;
  }

  ensureRoadArrowsPool();

  const distToRouteMeters = closest ? closest.distanceMeters : 0;
  const outOfRadius = distToRouteMeters > ROUTE_CORRIDOR_RADIUS_METERS;

  if (outOfRadius && !isOutOfRouteRadius) {
    lastOutOfRadiusAlertTime = now;
    showAlert(`⚠️ Fora do raio (${Math.round(distToRouteMeters)} m / máx ${ROUTE_CORRIDOR_RADIUS_METERS} m) • Siga as setas`, true);
  } else if (outOfRadius && (now - lastOutOfRadiusAlertTime > 7000)) {
    lastOutOfRadiusAlertTime = now;
    showAlert(`⚠️ Distante ${Math.round(distToRouteMeters)} m da rota • Retorne ao trajeto`, true);
  } else if (!outOfRadius && isOutOfRouteRadius) {
    showAlert('✅ Dentro do raio do trajeto', false);
  }

  isOutOfRouteRadius = outOfRadius;
  sideMinimapBox.classList.toggle('out-of-radius', outOfRadius);

  const upcomingTurn = detectUpcomingTurn(currentSegIndex);
  updateGpsTurnGuidance(upcomingTurn, outOfRadius);

  let placed = 0;
  const maxIdx = activePath.length - 1;
  let scanIdx = Math.max(0, currentSegIndex);
  let lastPlacedCoord = [busLng, busLat];

  while (scanIdx < maxIdx && placed < ROAD_ARROW_MAX_COUNT) {
    const p1 = activePath[scanIdx];
    const p2 = activePath[scanIdx + 1];
    const midCoord = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
    const segBear = outOfRadius && closest
      ? calculateBearing(midCoord, closest.coord)
      : calculateBearing(p1, p2);

    let isTurnPoint = false;
    if (scanIdx + 1 < maxIdx) {
      const bCurr = calculateBearing(p1, p2);
      const bNext = calculateBearing(p2, activePath[scanIdx + 2]);
      if (Math.abs(normalizeSignedAngle(bNext - bCurr)) >= 20) {
        isTurnPoint = true;
      }
    }

    const targetCoord = isTurnPoint ? p2 : midCoord;
    const distFromBus = getMetersBetween([busLng, busLat], targetCoord);
    const distFromLast = getMetersBetween(lastPlacedCoord, targetCoord);

    if (distFromBus >= 7 && (distFromLast >= 16 || isTurnPoint)) {
      const slot = roadArrowsPool[placed];
      const fadeFactor = Math.max(0.4, 1 - placed / ROAD_ARROW_MAX_COUNT);
      slot.el.classList.toggle('off-radius-arrow', outOfRadius);
      slot.el.classList.toggle('turn-arrow', !outOfRadius && isTurnPoint);
      slot.el.style.display = 'flex';
      slot.el.style.opacity = isTurnPoint ? '1' : fadeFactor.toFixed(2);
      slot.marker.setLngLat(targetCoord);
      slot.marker.setRotation(segBear);
      lastPlacedCoord = targetCoord;
      placed++;
    }
    scanIdx++;
  }

  for (let j = placed; j < roadArrowsPool.length; j++) {
    roadArrowsPool[j].el.style.display = 'none';
  }

  return upcomingTurn;
}

function startTripTimer() {
  tripStartTime = Date.now();
  if (currentGameMode === 'line' && activeSchedule) {
    const nowForSchedule = new Date();
    activeSchedule.startedAtMs = tripStartTime;
    activeSchedule.startClockMinutes = nowForSchedule.getHours() * 60 + nowForSchedule.getMinutes();
    updateScheduleHud();
  }
  const nowObj = new Date();
  tripStartRealTimeStr = String(nowObj.getHours()).padStart(2, '0') + ':' + String(nowObj.getMinutes()).padStart(2, '0');

  if (tripTimerInterval) clearInterval(tripTimerInterval);
  tripTimerInterval = setInterval(() => {
    if (!tripStartTime || gameIsPaused()) return;
    const diff = Math.floor((Date.now() - tripStartTime) / 1000);
    const mins = String(Math.floor(diff / 60)).padStart(2, '0');
    const secs = String(diff % 60).padStart(2, '0');
    const timeFormatted = `${mins}:${secs}`;
    document.getElementById('tripTimerDisplay').textContent = timeFormatted;
    document.getElementById('miniTimerDisplay').textContent = timeFormatted;
    updateScheduleHud();
  }, 1000);
}

function stopTripTimer() {
  if (tripTimerInterval) {
    clearInterval(tripTimerInterval);
    tripTimerInterval = null;
  }
}

document.getElementById('btnToggleHud').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  hudContainer.classList.toggle('mobile-visible');
});


// ============================================================
// LIVREA TREM (LINHAS URBANAS / CONVENCIONAIS) E ESCALA REAL NA VIA
// ============================================================
const BUS_WIDTH_M = 2.55;      // largura real do ônibus urbano
const BUS_LENGTH_M = 12.0;     // comprimento real do ônibus urbano
const BUS_MIN_PX = 26;         // largura mínima na tela: modelo legível na vista Longe (na do motorista o ônibus fica escondido)

// ============================================================
// MODELO DO ÔNIBUS VISTO DE CIMA (desenho vetorial leve)
// Um único modelo reconhecível para todos os tipos: carroceria
// alongada de ônibus de verdade (nada de forma oval genérica),
// frente com letreiro eletrônico, para-brisa, faróis e grade,
// laterais com janelas em sequência e portas do lado direito,
// rodas nos eixos, teto com ar-condicionado/claraboias,
// espelhos na frente e traseira com tampa do motor e lanternas.
// Só muda a pintura: municipal Ibirité (azul em cima/branco
// embaixo, como a foto), metropolitana Trem, BH BHTRANS e a cor
// escolhida no Modo Livre. Frente = topo do desenho (y pequeno),
// lado direito da via = lado direito do desenho (x maior).
// ============================================================
function escapeBusSvgText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeBusColor(value, fallback) {
  const color = String(value || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
}

// Mistura uma cor com branco (amount 0..1) para o teto claro.
function lightenBusColor(hex, amount) {
  const safe = safeBusColor(hex, '#334155');
  const channel = (start) => {
    const base = parseInt(safe.slice(start, start + 2), 16);
    return Math.round(base + (255 - base) * amount)
      .toString(16).padStart(2, '0');
  };
  return '#' + channel(1) + channel(3) + channel(5);
}

// Letreiro eletrônico: separa o número da linha (destaque) do
// destino (menor). Ex.: "303M Terminal Ibirité / Eldorado" ->
// número "303M", destino "ELDORADO" (último trecho, o destino).
function parseBusSignText(rawText) {
  const raw = String(rawText || '').trim().replace(/\s+/g, ' ');
  const match = raw.match(/^(\d{2,4}[A-Za-z]?)(?:\s*[-–—/·•]\s*|\s+)(.+)$/);
  if (match) {
    let destination = match[2].trim();
    const parts = destination.split(/\s*\/\s*/).filter(Boolean);
    if (parts.length > 1) destination = parts[parts.length - 1];
    destination = destination.replace(/^via\s+/i, '').trim();
    return { number: match[1].toUpperCase(), destination: destination.toUpperCase() };
  }
  if (/^\d{2,4}[A-Za-z]?$/.test(raw)) {
    return { number: raw.toUpperCase(), destination: '' };
  }
  return { number: '', destination: raw.toUpperCase() };
}

function getDetailedBusSvg(options) {
  const upper = safeBusColor(options.upper, '#1976c9');   // parte de cima da lateral
  const lower = safeBusColor(options.lower, '#f8fafc');   // parte de baixo (saia)
  const roof = safeBusColor(options.roof, '#eef4fa');     // teto claro
  const accent = safeBusColor(options.accent, '#f5c518'); // faixa/detalhe
  const signColor = safeBusColor(options.signColor, '#ff7a1a');
  const brand = escapeBusSvgText(options.roofName || options.brand || '');
  const brandColor = safeBusColor(options.brandColor, '#64748b');
  const variant = options.variant || 'urbano';
  const replica = Boolean(options.replica); // réplica detalhada só do jogador no Modo Livre
  // Letreiro eletrônico: número da linha GRANDE em cima e destino
  // menor embaixo, como no letreiro real. Sem número (Modo Livre),
  // o texto ocupa o letreiro inteiro.
  const sign = parseBusSignText(options.signText || 'ÔNIBUS');
  let signLineSvg = '';
  if (sign.number) {
    const numberSize = replica ? 10.6 : 9.2;
    signLineSvg += `<text class="bus-destination-number" x="32" y="${replica ? 15.9 : 15.2}" font-size="${numberSize}" font-weight="900" letter-spacing="1" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(sign.number)}</text>`;
    if (sign.destination) {
      const destSize = Math.max(3.1, Math.min(replica ? 5.6 : 5.0,
        35 / Math.max(1, sign.destination.length * 0.58)));
      signLineSvg += `<text class="bus-destination-text" x="32" y="${replica ? 21.9 : 20.9}" font-size="${destSize.toFixed(2)}" font-weight="800" letter-spacing="0.4" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(sign.destination)}</text>`;
    }
  } else {
    const rawSignText = sign.destination.slice(0, 26) || 'ÔNIBUS';
    let signLines = [rawSignText];
    if (rawSignText.length > 11 && rawSignText.includes(' ')) {
      const firstSpace = rawSignText.indexOf(' ');
      signLines = [rawSignText.slice(0, firstSpace), rawSignText.slice(firstSpace + 1)];
    }
    signLineSvg = signLines.map((line, index) => {
      const cap = replica
        ? (signLines.length > 1 ? 7.0 : (line.length <= 5 ? 11 : 9.6))
        : (signLines.length > 1 ? 6.0 : (line.length <= 5 ? 9.4 : 8.0));
      const fontSize = Math.max(3.4, Math.min(cap, 36 / (line.length * 0.62)));
      const y = signLines.length > 1 ? 14.8 + index * 7.4 : 18.6;
      return `<text class="bus-destination-text" x="32" y="${y}" font-size="${fontSize.toFixed(2)}" font-weight="800" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(line)}</text>`;
    }).join('');
  }

  // Janelas laterais em sequência (lado esquerdo inteiro; no direito
  // elas param onde ficam as portas).
  const windowYsLeft = [56, 80, 104, 128, 152, 176, 200, 224];
  const windowYsRight = variant === 'rodoviario'
    ? [100, 124, 148, 172, 196, 220]
    : [98, 122, 146, 170];
  const sideWindows = [
    ...windowYsLeft.map((y) =>
      `<rect class="bus-side-window" x="12.7" y="${y}" width="4.8" height="19" rx="1.6" fill="#17263b" />` +
      `<rect x="13.5" y="${y + 2}" width="1.8" height="15" rx="0.9" fill="#3d5a7a" opacity="0.75" />`),
    ...windowYsRight.map((y) =>
      `<rect class="bus-side-window" x="46.5" y="${y}" width="4.8" height="19" rx="1.6" fill="#17263b" />` +
      `<rect x="47.3" y="${y + 2}" width="1.8" height="15" rx="0.9" fill="#3d5a7a" opacity="0.75" />`)
  ].join('');

  // Portas do lado direito: dianteira (antes do eixo da frente) e
  // traseira (antes do eixo de trás). Rodoviário: só a dianteira,
  // com bagageiros na lateral.
  const doorSvg = (y, height) => `
      <g class="bus-door-right">
        <rect x="46" y="${y}" width="10" height="${height}" fill="${upper}" stroke="#0f172a" stroke-width="0.9" />
        <rect x="52" y="${y}" width="4" height="${height}" fill="${lower}" />
        <rect x="47.2" y="${y + 3}" width="4.6" height="${height - 6}" rx="1.2" fill="#17263b" />
        <line x1="46" y1="${y + height / 2}" x2="56" y2="${y + height / 2}" stroke="#0f172a" stroke-width="0.9" />
        <line x1="51.8" y1="${y}" x2="51.8" y2="${y + height}" stroke="#0f172a" stroke-width="0.7" opacity="0.65" />
      </g>`;
  const doorsSvg = variant === 'rodoviario'
    ? doorSvg(52, 40) + `
      <g class="bus-luggage-doors" fill="none" stroke="#0f172a" stroke-width="0.8" opacity="0.55">
        <rect x="46.6" y="104" width="8.6" height="34" />
        <rect x="46.6" y="144" width="8.6" height="34" />
        <rect x="46.6" y="184" width="8.6" height="34" />
      </g>`
    : doorSvg(52, 40) + doorSvg(194, 40);

  const diagonalAccents = options.diagonalAccents ? `
      <polygon points="8,72 18,62 18,69 8,79" fill="${accent}" />
      <polygon points="56,72 46,62 46,69 56,79" fill="${accent}" />
      <polygon points="8,222 18,232 18,239 8,229" fill="${accent}" />
      <polygon points="56,222 46,232 46,239 56,229" fill="${accent}" />` : '';

  const bodyPath = replica
    ? 'M18,3.5 L46,3.5 Q54,3.5 55.4,10.5 L56,20 L56,288 Q56,296 48,296 L16,296 Q8,296 8,288 L8,20 L8.6,10.5 Q10,3.5 18,3.5 Z'
    : 'M15,6 L49,6 Q56,6 56,14 L56,286 Q56,294 48,294 L16,294 Q8,294 8,286 L8,14 Q8,6 15,6 Z';
  // Detalhes de réplica real (só Modo Livre): costuras de painéis, faixa
  // ondulada lateral, caixas de roda, ventiladores do ar, placa, limpadores,
  // símbolo de acessibilidade junto à porta direita e frisos do teto.
  const replicaDetails = replica ? `
        <g class="bus-replica-details">
          <path d="M10.5,58 C14,92 10.8,132 13,176 C14.5,205 11.5,238 10.5,272" fill="none" stroke="${accent}" stroke-width="3.2" opacity="0.92" />
          <path d="M53.5,58 C50,92 53.2,132 51,176 C49.5,205 52.5,238 53.5,272" fill="none" stroke="${accent}" stroke-width="3.2" opacity="0.92" />
          <g stroke="#0f172a" stroke-width="0.65" opacity="0.28">
            <line x1="12" y1="96" x2="52" y2="96" /><line x1="12" y1="142" x2="52" y2="142" />
            <line x1="12" y1="190" x2="52" y2="190" /><line x1="12" y1="236" x2="52" y2="236" />
            <line x1="20" y1="54" x2="20" y2="252" /><line x1="44" y1="54" x2="44" y2="252" />
          </g>
          <g fill="#0b1220">
            <path d="M8,128 a17,17 0 0 1 10,-24 l0,24 Z" opacity="0.9" />
            <path d="M56,128 a17,17 0 0 0 -10,-24 l0,24 Z" opacity="0.9" />
            <path d="M8,270 a17,17 0 0 1 10,-24 l0,24 Z" opacity="0.9" />
            <path d="M56,270 a17,17 0 0 0 -10,-24 l0,24 Z" opacity="0.9" />
          </g>
          <g fill="none" stroke="#94a3b8" stroke-width="1">
            <circle cx="28" cy="104" r="5" /><circle cx="36" cy="104" r="5" />
            <circle cx="28" cy="126" r="5" /><circle cx="36" cy="126" r="5" />
          </g>
          <rect x="25" y="288.5" width="14" height="4.6" rx="1" fill="#f8fafc" stroke="#334155" stroke-width="0.6" />
          <text x="32" y="292.2" font-size="3.4" font-weight="800" text-anchor="middle" fill="#1e3a8a" font-family="Arial, sans-serif">BUS-2026</text>
          <g transform="translate(49.5 96)">
            <rect x="-3.4" y="-3.4" width="6.8" height="6.8" rx="1.2" fill="#2563eb" />
            <text x="0" y="2.5" font-size="6" font-weight="800" text-anchor="middle" fill="#ffffff" font-family="Arial, sans-serif">♿</text>
          </g>
          <rect x="17" y="286" width="5" height="3.4" rx="1" fill="#f8fafc" />
          <rect x="42" y="286" width="5" height="3.4" rx="1" fill="#f8fafc" />
          <rect x="13" y="292" width="5" height="2.6" rx="1" fill="#334155" />
        </g>` : '';

  const svgContent = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 300" width="64" height="300">
      <defs>
        <clipPath id="busBodyClip"><path d="${bodyPath}" /></clipPath>
      </defs>
      <g transform="translate(32 150) scale(${replica ? '1 1' : '1.12 0.94'}) translate(-32 -150)">

      <!-- sombra suave -->
      <path class="bus-shadow" d="${bodyPath}" fill="rgba(15,23,42,0.30)" transform="translate(2.2,3)" />

      <!-- rodas pretas nos eixos (atrás da carroceria, pontinhas para fora) -->
      <g class="bus-wheels" fill="#111827">
        <rect x="6" y="98" width="7" height="30" rx="3" />
        <rect x="51" y="98" width="7" height="30" rx="3" />
        <rect x="6" y="238" width="7" height="32" rx="3" />
        <rect x="51" y="238" width="7" height="32" rx="3" />
      </g>
      <g fill="#9ca3af">
        <rect x="7.2" y="110" width="2.4" height="6" rx="1.2" />
        <rect x="54.4" y="110" width="2.4" height="6" rx="1.2" />
        <rect x="7.2" y="251" width="2.4" height="6" rx="1.2" />
        <rect x="54.4" y="251" width="2.4" height="6" rx="1.2" />
      </g>

      <!-- espelhos retrovisores na frente -->
      <g class="bus-mirrors">
        ${replica ? `
        <path d="M9.5,33 C5.5,30 3.2,25 3,19" fill="none" stroke="#111827" stroke-width="2.3" stroke-linecap="round" />
        <path d="M54.5,33 C58.5,30 60.8,25 61,19" fill="none" stroke="#111827" stroke-width="2.3" stroke-linecap="round" />
        <g transform="rotate(-7 4 16)">
          <rect x="0.8" y="7" width="6.6" height="18" rx="3" fill="#111827" />
          <rect x="2" y="9" width="4.4" height="14" rx="2" fill="#5b7b9d" />
          <path d="M2.6,20 L5.8,10.5" stroke="#dbeafe" stroke-width="1" opacity="0.75" />
        </g>
        <g transform="rotate(7 60 16)">
          <rect x="56.6" y="7" width="6.6" height="18" rx="3" fill="#111827" />
          <rect x="57.8" y="9" width="4.4" height="14" rx="2" fill="#5b7b9d" />
          <path d="M58.2,20 L61.4,10.5" stroke="#dbeafe" stroke-width="1" opacity="0.75" />
        </g>` : `
        <path d="M9,34 L6,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <path d="M55,34 L58,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <rect x="3.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="55.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="4.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />
        <rect x="56.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />`}
      </g>

      <!-- carroceria alongada: laterais pintadas, teto claro no meio -->
      <path class="bus-body" d="${bodyPath}" fill="${lower}" />
      <g clip-path="url(#busBodyClip)">
        <rect x="12" y="0" width="6" height="300" fill="${upper}" />
        <rect x="46" y="0" width="6" height="300" fill="${upper}" />
        <rect x="18" y="0" width="28" height="300" fill="${roof}" />
        <rect x="16.6" y="0" width="1.5" height="300" fill="${accent}" />
        <rect x="45.9" y="0" width="1.5" height="300" fill="${accent}" />
        ${diagonalAccents}
        ${sideWindows}
        ${doorsSvg}

        <!-- frente redesenhada (vista de cima): capô curto e
             arredondado como ônibus real — para-choque/grade na
             borda, faróis nos cantos, letreiro com o número em
             destaque e para-brisa curvo logo atrás, sem achatar -->
        <path class="bus-front-face" d="M8,40 L8,20 L8.6,10.5 Q10,3.5 18,3.5 L46,3.5 Q54,3.5 55.4,10.5 L56,20 L56,40 Z" fill="${upper}" />
        <path d="M8.6,10.5 Q10,3.5 18,3.5 L46,3.5 Q54,3.5 55.4,10.5 L55.7,14 L8.3,14 Z" fill="${lower}" opacity="0.92" />
        <path class="bus-front-bumper" d="M13,3.8 L51,3.8 Q54.5,3.9 55.3,8 L55.5,10.5 L8.5,10.5 L8.7,8 Q9.5,3.9 13,3.8 Z" fill="#1f2937" />
        <path d="M10,9.6 L54,9.6" stroke="${accent}" stroke-width="1.1" />
        <g class="bus-front-grille" stroke="#cbd5e1" stroke-width="0.7">
          <line x1="24" y1="5.6" x2="40" y2="5.6" />
          <line x1="24" y1="7.4" x2="40" y2="7.4" />
        </g>
        <g class="bus-headlight-pods">
          <path d="M8.4,11 L13.2,11 L13.6,23 Q10.5,24.5 8.4,22.5 Z" fill="#111827" />
          <path d="M55.6,11 L50.8,11 L50.4,23 Q53.5,24.5 55.6,22.5 Z" fill="#111827" />
          <circle class="bus-headlight" cx="10.8" cy="14.6" r="1.7" fill="#fff7cc" stroke="#f59e0b" stroke-width="0.55" />
          <circle class="bus-headlight" cx="10.8" cy="19" r="1.45" fill="#fef3c7" stroke="#f59e0b" stroke-width="0.55" />
          <circle class="bus-headlight" cx="53.2" cy="14.6" r="1.7" fill="#fff7cc" stroke="#f59e0b" stroke-width="0.55" />
          <circle class="bus-headlight" cx="53.2" cy="19" r="1.45" fill="#fef3c7" stroke="#f59e0b" stroke-width="0.55" />
          <rect x="9.4" y="21.6" width="2.8" height="2.2" rx="0.8" fill="#fb923c" />
          <rect x="53.8" y="21.6" width="2.8" height="2.2" rx="0.8" fill="#fb923c" />
        </g>
        <rect class="bus-destination-sign" x="13.8" y="7.2" width="36.4" height="16.6" rx="2.6" fill="#0b0f16" stroke="#334155" stroke-width="0.9" />
        ${signLineSvg}
        <path class="bus-windshield" d="M13,25.6 Q32,23.9 51,25.6 L49.6,36.4 Q32,38.2 14.4,36.4 Z" fill="#17263b" />
        <path d="M16.5,26.8 L26,26.2 L23.5,35.8 L15.8,35.4 Z" fill="#3d5a7a" opacity="0.85" />
        <path d="M37,25.9 L47.5,26.6 L46.4,33 L35,36.6 Z" fill="#7dd3fc" opacity="0.26" />
        <path class="bus-windshield-rubber" d="M13,25.6 Q32,23.9 51,25.6 L49.6,36.4 Q32,38.2 14.4,36.4 Z" fill="none" stroke="#020617" stroke-width="1.6" />
        <line x1="32" y1="24.8" x2="32" y2="37.2" stroke="#020617" stroke-width="2.2" />
        ${replica ? `
        <g stroke="#020617" stroke-width="1.3" stroke-linecap="round">
          <line x1="21.5" y1="36" x2="26.5" y2="27" /><line x1="42.5" y1="36" x2="37.5" y2="27" />
        </g>
        <g stroke="#e2e8f0" stroke-width="0.55" opacity="0.8">
          <line x1="22.2" y1="34.8" x2="26.5" y2="28" /><line x1="41.8" y1="34.8" x2="37.5" y2="28" />
        </g>
        <circle cx="21.5" cy="36.2" r="0.95" fill="#111827" /><circle cx="42.5" cy="36.2" r="0.95" fill="#111827" />` : ''}
        <rect x="8" y="38.6" width="48" height="4.6" fill="${lower}" />
        <rect x="8" y="38.6" width="48" height="1.1" fill="${accent}" />
        <g class="bus-front-plate">
          <rect x="26.8" y="39.9" width="10.4" height="3" rx="0.7" fill="#f8fafc" stroke="#334155" stroke-width="0.55" />
          <text x="32" y="42.3" font-size="2.5" font-weight="800" text-anchor="middle" fill="#1e3a8a" font-family="Arial, sans-serif">BUS-26</text>
        </g>
        <rect x="10" y="39.9" width="4.6" height="2.8" rx="1" fill="#f59e0b" />
        <rect x="49.4" y="39.9" width="4.6" height="2.8" rx="1" fill="#f59e0b" />
        ${replica ? `<g transform="translate(46.6 41.4)"><rect x="-2.4" y="-2.4" width="4.8" height="4.8" rx="0.9" fill="#2563eb" /><text x="0" y="1.8" font-size="4.4" font-weight="800" text-anchor="middle" fill="#fff" font-family="Arial, sans-serif">♿</text></g>` : ''}

        <!-- teto: ar-condicionado e claraboias no meio, nome da
             empresa escrito ao longo do teto (legível de cima,
             sem cobrir o equipamento) -->
        ${replica ? `
        <g class="bus-roof-equipment bus-replica-roof">
          <path d="M18,46 L46,46 L46,248 L18,248 Z" fill="${roof}" opacity="0.72" />
          <g stroke="${accent}" stroke-width="1.15" opacity="0.9">
            <line x1="45.2" y1="48" x2="45.2" y2="246" />
          </g>
          <g class="bus-roof-marker-lights" fill="#f59e0b">
            <circle cx="24" cy="47" r="1.15" /><circle cx="32" cy="46.2" r="1.15" /><circle cx="40" cy="47" r="1.15" />
            <circle cx="24" cy="247" r="1.05" fill="#dc2626" /><circle cx="40" cy="247" r="1.05" fill="#dc2626" />
          </g>
          <g class="bus-roof-antenna">
            <rect x="29.4" y="50" width="5.6" height="7.4" rx="2.2" fill="#1f2937" />
            <circle cx="32.2" cy="53.7" r="1.4" fill="#38bdf8" />
            <line x1="36.8" y1="56" x2="39.6" y2="48.6" stroke="#111827" stroke-width="1" stroke-linecap="round" />
            <circle cx="39.8" cy="48.2" r="0.95" fill="#111827" />
          </g>
          <g class="bus-roof-ac">
            <rect x="24.6" y="64" width="15.6" height="78" rx="5.5" fill="#ffffff" stroke="#94a3b8" stroke-width="1.2" />
            <rect x="26.2" y="67" width="12.4" height="72" rx="4" fill="#eef4fa" stroke="#cbd5e1" stroke-width="0.8" />
            <g fill="#dbe7f1" stroke="#94a3b8" stroke-width="0.85">
              <circle cx="29.2" cy="79" r="3.7" /><circle cx="35.6" cy="79" r="3.7" />
              <circle cx="29.2" cy="94" r="3.7" /><circle cx="35.6" cy="94" r="3.7" />
              <circle cx="29.2" cy="109" r="3.7" /><circle cx="35.6" cy="109" r="3.7" />
              <circle cx="29.2" cy="124" r="3.7" /><circle cx="35.6" cy="124" r="3.7" />
            </g>
            <g stroke="#64748b" stroke-width="0.7" stroke-linecap="round">
              <path d="M29.2,75.8 L29.2,82.2 M26,79 L32.4,79 M35.6,75.8 L35.6,82.2 M32.4,79 L38.8,79" />
              <path d="M29.2,90.8 L29.2,97.2 M26,94 L32.4,94 M35.6,90.8 L35.6,97.2 M32.4,94 L38.8,94" />
              <path d="M29.2,105.8 L29.2,112.2 M26,109 L32.4,109 M35.6,105.8 L35.6,112.2 M32.4,109 L38.8,109" />
              <path d="M29.2,120.8 L29.2,127.2 M26,124 L32.4,124 M35.6,120.8 L35.6,127.2 M32.4,124 L38.8,124" />
            </g>
            <g stroke="#94a3b8" stroke-width="1" stroke-linecap="round">
              <line x1="27" y1="69.5" x2="37.8" y2="69.5" /><line x1="27" y1="136.5" x2="37.8" y2="136.5" />
            </g>
          </g>
          <g class="bus-roof-skylights">
            <rect x="25.4" y="150" width="14" height="34" rx="3.6" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.1" />
            <rect x="27.4" y="153" width="10" height="28" rx="2.4" fill="#bae6fd" opacity="0.72" stroke="#64748b" stroke-width="0.7" />
            <line x1="32.4" y1="153" x2="32.4" y2="181" stroke="#64748b" stroke-width="0.8" />
            <path d="M28.6,178 L36.4,156" stroke="#ffffff" stroke-width="1.3" opacity="0.75" />
            <rect x="29.6" y="148.6" width="5.6" height="2.1" rx="1" fill="#475569" />
            <rect x="25.4" y="196" width="14" height="34" rx="3.6" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.1" />
            <rect x="27.4" y="199" width="10" height="28" rx="2.4" fill="#bae6fd" opacity="0.72" stroke="#64748b" stroke-width="0.7" />
            <line x1="32.4" y1="199" x2="32.4" y2="227" stroke="#64748b" stroke-width="0.8" />
            <path d="M28.6,224 L36.4,202" stroke="#ffffff" stroke-width="1.3" opacity="0.75" />
            <rect x="29.6" y="194.6" width="5.6" height="2.1" rx="1" fill="#475569" />
          </g>
        </g>` : `
        <g class="bus-roof-equipment">
          <rect x="24.6" y="72" width="15.6" height="66" rx="5" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <g stroke="#b6c2cf" stroke-width="1.6" stroke-linecap="round">
            <line x1="28" y1="84" x2="36.8" y2="84" />
            <line x1="28" y1="91" x2="36.8" y2="91" />
            <line x1="28" y1="98" x2="36.8" y2="98" />
            <line x1="28" y1="110" x2="36.8" y2="110" />
            <line x1="28" y1="117" x2="36.8" y2="117" />
            <line x1="28" y1="124" x2="36.8" y2="124" />
          </g>
          <rect x="25.4" y="150" width="14" height="34" rx="3.6" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.8" y="154" width="9.2" height="26" rx="2" fill="#e8eef4" />
          <rect x="25.4" y="196" width="14" height="34" rx="3.6" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.8" y="200" width="9.2" height="26" rx="2" fill="#e8eef4" />
        </g>`}

        ${replicaDetails}
        ${brand ? `<text class="bus-roof-brand" x="21.6" y="152" font-size="${Math.max(5.4, Math.min(8.4, 168 / Math.max(1, brand.length * 0.78))).toFixed(2)}" font-weight="900" letter-spacing="1.6" text-anchor="middle" fill="${brandColor}" font-family="Arial, sans-serif" transform="rotate(-90 21.6 152)">${brand}</text>` : ''}
        <!-- traseira: vidro, tampa do motor, lanternas e para-choque -->
        <rect class="bus-rear-window" x="15" y="256" width="34" height="9" rx="2" fill="#17263b" />
        <rect class="bus-engine-cover" x="14" y="267" width="36" height="19" rx="2" fill="${upper}" stroke="#0f172a" stroke-width="0.8" opacity="0.96" />
        <g stroke="#0f172a" stroke-width="1" opacity="0.45">
          <line x1="19" y1="272" x2="45" y2="272" />
          <line x1="19" y1="277" x2="45" y2="277" />
          <line x1="19" y1="282" x2="45" y2="282" />
        </g>
        <rect x="8" y="288" width="48" height="6" fill="${lower}" />
        <rect class="bus-taillight" x="9.5" y="286" width="6" height="6.5" rx="1.6" fill="#dc2626" />
        <rect class="bus-taillight" x="48.5" y="286" width="6" height="6.5" rx="1.6" fill="#dc2626" />
      </g>
      <path d="${bodyPath}" fill="none" stroke="#0f172a" stroke-width="1.5" />
      </g>
    </svg>
  `;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svgContent.trim());
}

function tremLiveryOptions(letreiroText, replica = false) {
  // Carro Trem das metropolitanas: azul-marinho, detalhes laranja.
  return {
    upper: '#0b2f6b', lower: '#f8fafc', roof: '#eef2f7', accent: '#f97316',
    signText: letreiroText || 'TREM', signColor: '#ff7a1a',
    brand: 'TREM METROPOLITANO', brandColor: '#0b2f6b',
    diagonalAccents: true, replica
  };
}
function getTremLiverySvg(letreiroText, replica = false) {
  return getDetailedBusSvg(tremLiveryOptions(letreiroText, replica));
}

// Municipal de Ibirité (foto do Fagner): azul na parte de cima e branco
// na parte de baixo, faixa discreta e letreiro laranja com a linha.
function municipalIbiriteLiveryOptions(letreiroText, replica = false) {
  return {
    upper: '#1976c9', lower: '#ffffff', roof: '#eaf4fd', accent: '#f5c518',
    signText: letreiroText || 'IBIRITÉ', signColor: '#ff7a1a',
    brand: 'IBIRITÉ', brandColor: '#1976c9', replica
  };
}
function getMunicipalIbiriteLiverySvg(letreiroText, replica = false) {
  return getDetailedBusSvg(municipalIbiriteLiveryOptions(letreiroText, replica));
}

// Belo Horizonte (BHTRANS): azul BHTrans já existente no código, com
// faixa clara/amarela e letreiro da linha.
function bhtransLiveryOptions(letreiroText, replica = false) {
  return {
    upper: '#1d5fa7', lower: '#f8fafc', roof: '#e8eff7', accent: '#f5c518',
    signText: letreiroText || 'BHTRANS', signColor: '#ffb020',
    brand: 'BHTRANS', brandColor: '#1d5fa7', replica
  };
}
function getBhtransLiverySvg(letreiroText, replica = false) {
  return getDetailedBusSvg(bhtransLiveryOptions(letreiroText, replica));
}

// Resolve a pintura (empresa/cor) uma única vez para a vista de cima
// e para a vista de frente usarem exatamente as mesmas cores/nome.
function resolveBusLiveryOptions(bodyColor, stripeColor, categoryKey = 'urbano',
    letreiroText = 'EXECUTIVO', replica = false, roofName = '') {
  const meta = getModelMeta(categoryKey);
  if (categoryKey === 'municipal_ibirite') return municipalIbiriteLiveryOptions(letreiroText, replica);
  if (categoryKey === 'bhtrans') return bhtransLiveryOptions(letreiroText, replica);
  if (categoryKey === 'metropolitano_trem') return tremLiveryOptions(letreiroText, replica);

  // Presets especiais escolhidos no Modo Livre abrem com a pintura deles.
  const body = safeBusColor(bodyColor, '#dc2626');
  const stripe = safeBusColor(stripeColor, '#ffffff');
  if (body.toLowerCase() === '#1976c9' && stripe.toLowerCase() === '#ffffff') {
    return municipalIbiriteLiveryOptions(letreiroText, replica);
  }
  if (body.toLowerCase() === '#1d5fa7' && stripe.toLowerCase() === '#e2e8f0') {
    return bhtransLiveryOptions(letreiroText, replica);
  }
  if (body.toLowerCase() === '#2a1974' && stripe.toLowerCase() === '#ea7302') {
    return tremLiveryOptions(letreiroText, replica);
  }

  // Mesmo modelo bonito, na cor escolhida: lateral na cor do ônibus,
  // saia branca embaixo, teto claro e faixa na cor do detalhe.
  const isWhiteBody = body.toLowerCase() === '#ffffff';
  const isBlackBody = body.toLowerCase() === '#000000';
  const brandByCategory = {
    move: 'MOVE', metropolitano: 'METROPOLITANO',
    rodoviario: replica ? 'GONTIJO' : 'RODOVIÁRIO'
  };
  return {
    upper: body,
    lower: isWhiteBody ? '#e2e8f0' : '#f8fafc',
    roof: isBlackBody ? '#2b3440' : lightenBusColor(body, 0.82),
    accent: stripe.toLowerCase() === body.toLowerCase() ? '#f8fafc' : stripe,
    signText: String(letreiroText || '').startsWith('Urbano') ? 'URBANO' : letreiroText,
    signColor: '#ffb020',
    brand: brandByCategory[meta.id] || roofName || 'ÔNIBUS DO FAGNER',
    brandColor: isWhiteBody ? '#64748b' : body,
    variant: meta.id === 'rodoviario' ? 'rodoviario' : 'urbano',
    replica
  };
}

// ============================================================
// FRENTE COMPLETA DO ÔNIBUS (vista "🚌 Frente")
// Desenho frontal detalhado na mesma pintura do carro: letreiro
// com o número da linha em destaque e o destino menor, para-brisa
// dividido com limpadores, retrovisores com braço, faróis, grade,
// placa, nome da empresa e a porta do lado DIREITO do motorista
// (que, olhando de frente, aparece do lado esquerdo da imagem).
// ============================================================
function getBusFrontSvg(bodyColor, stripeColor, categoryKey = 'urbano',
    letreiroText = 'EXECUTIVO', roofName = '') {
  const o = resolveBusLiveryOptions(
    bodyColor, stripeColor, categoryKey, letreiroText, true, roofName);
  const upper = safeBusColor(o.upper, '#1976c9');
  const lower = safeBusColor(o.lower, '#f8fafc');
  const accent = safeBusColor(o.accent, '#f5c518');
  const signColor = safeBusColor(o.signColor, '#ff7a1a');
  const company = escapeBusSvgText(o.roofName || o.brand || '');
  const companyColor = safeBusColor(o.brandColor, upper);
  const sign = parseBusSignText(o.signText || 'ÔNIBUS');
  const isCoach = o.variant === 'rodoviario';

  const destLines = (() => {
    const text = sign.destination || '';
    if (!text) return [];
    if (text.length <= 16) return [text];
    const words = text.split(' ');
    let a = '', b = '';
    for (const w of words) {
      if ((a + ' ' + w).trim().length <= 16) a = (a + ' ' + w).trim();
      else b = (b + ' ' + w).trim();
    }
    return [a, b].filter(Boolean);
  })();
  const signSvg = sign.number
    ? `<text class="front-sign-number" x="228" y="150" font-size="${Math.min(60, 205 / Math.max(1, sign.number.length * 0.62)).toFixed(1)}"  font-weight="900" letter-spacing="2" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(sign.number)}</text>` +
      destLines.map((line, idx) => {
        const size = Math.max(18, Math.min(30, 168 / Math.max(1, line.length * 0.58)));
        const y = destLines.length > 1 ? 128 + idx * 36 : 146;
        return `<text class="front-sign-destination" x="408" y="${y}" font-size="${size.toFixed(1)}" font-weight="800" letter-spacing="1" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(line)}</text>`;
      }).join('')
    : `<text class="front-sign-destination" x="320" y="146" font-size="${Math.max(24, Math.min(46, 430 / Math.max(1, (sign.destination || 'ÔNIBUS').length * 0.58))).toFixed(1)}" font-weight="900" letter-spacing="2" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(sign.destination || 'ÔNIBUS')}</text>`;

  const svgContent = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="640" height="640">
      <defs>
        <linearGradient id="frontGlass" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#2b4a6b" />
          <stop offset="0.45" stop-color="#16283e" />
          <stop offset="1" stop-color="#0d1a2b" />
        </linearGradient>
        <clipPath id="frontBodyClip">
          <path d="M118,96 Q118,62 158,58 L482,58 Q522,62 522,96 L528,470 Q528,516 486,522 L154,522 Q112,516 112,470 Z" />
        </clipPath>
      </defs>

      <!-- sombra no asfalto -->
      <ellipse cx="320" cy="566" rx="248" ry="34" fill="rgba(2,6,23,0.5)" />

      <!-- rodas -->
      <g fill="#0b1220">
        <rect x="128" y="486" width="62" height="78" rx="14" />
        <rect x="450" y="486" width="62" height="78" rx="14" />
      </g>
      <g fill="#475569">
        <rect x="146" y="512" width="26" height="26" rx="8" />
        <rect x="468" y="512" width="26" height="26" rx="8" />
      </g>

      <!-- retrovisores com braço -->
      <g class="front-mirrors">
        <path d="M122,210 C88,196 66,168 60,132" fill="none" stroke="#111827" stroke-width="11" stroke-linecap="round" />
        <path d="M518,210 C552,196 574,168 580,132" fill="none" stroke="#111827" stroke-width="11" stroke-linecap="round" />
        <rect x="34" y="104" width="48" height="96" rx="16" fill="#111827" />
        <rect x="558" y="104" width="48" height="96" rx="16" fill="#111827" />
        <rect x="43" y="114" width="30" height="76" rx="11" fill="#5b7b9d" />
        <rect x="567" y="114" width="30" height="76" rx="11" fill="#5b7b9d" />
        <path d="M48,182 L68,122" stroke="#dbeafe" stroke-width="6" opacity="0.7" stroke-linecap="round" />
        <path d="M572,182 L592,122" stroke="#dbeafe" stroke-width="6" opacity="0.7" stroke-linecap="round" />
      </g>

      <!-- carroceria -->
      <path class="front-body" d="M118,96 Q118,62 158,58 L482,58 Q522,62 522,96 L528,470 Q528,516 486,522 L154,522 Q112,516 112,470 Z" fill="${lower}" />
      <g clip-path="url(#frontBodyClip)">
        <rect x="104" y="52" width="432" height="196" fill="${upper}" />
        <path d="M104,392 C220,352 300,430 420,392 C470,376 510,386 536,372 L536,430 C430,466 330,398 220,438 C170,456 130,448 104,458 Z" fill="${accent}" opacity="0.95" />
        <path d="M104,430 C230,392 320,468 536,408 L536,452 C400,506 250,438 104,492 Z" fill="${upper}" opacity="0.92" />
        ${o.diagonalAccents ? `<polygon points="104,300 190,258 190,282 104,324" fill="${accent}" />
        <polygon points="536,300 450,258 450,282 536,324" fill="${accent}" />` : ''}
        <!-- porta do lado direito do motorista (esquerda de quem olha) -->
        <g class="front-door-right">
          <rect x="112" y="238" width="58" height="252" fill="${lower}" stroke="#0f172a" stroke-width="4" />
          <rect x="118" y="248" width="46" height="164" rx="8" fill="url(#frontGlass)" stroke="#0f172a" stroke-width="3" />
          <path d="M124,404 L146,258 L158,258 L140,404 Z" fill="#7dd3fc" opacity="0.22" />
          <line x1="141" y1="238" x2="141" y2="490" stroke="#0f172a" stroke-width="4" />
          <line x1="112" y1="408" x2="170" y2="408" stroke="#0f172a" stroke-width="3" opacity="0.7" />
          <rect x="126" y="452" width="30" height="10" rx="5" fill="#f5c518" />
        </g>
        <!-- janela lateral do motorista (direita de quem olha) -->
        <rect x="472" y="238" width="56" height="96" rx="10" fill="url(#frontGlass)" stroke="#0f172a" stroke-width="4" />
      </g>

      <!-- teto e letreiro: número em destaque + destino menor -->
      <path d="M150,62 Q320,44 490,62 L486,84 Q320,68 154,84 Z" fill="${safeBusColor(o.roof, '#eef4fa')}" />
      <rect class="front-destination-sign" x="140" y="88" width="360" height="84" rx="14" fill="#0b0f16" stroke="#334155" stroke-width="4" />
      ${signSvg}
      <g fill="#f59e0b">
        <circle cx="196" cy="76" r="6" /><circle cx="320" cy="70" r="6" /><circle cx="444" cy="76" r="6" />
      </g>

      <!-- para-brisa dividido, motorista e passageiros -->
      <path class="front-windshield" d="M142,190 L498,190 L492,336 Q320,352 148,336 Z" fill="url(#frontGlass)" stroke="#020617" stroke-width="7" />
      <line x1="320" y1="190" x2="320" y2="344" stroke="#020617" stroke-width="10" />
      <path d="M168,202 L262,202 L226,330 L156,326 Z" fill="#7dd3fc" opacity="0.20" />
      <path d="M392,202 L472,202 L452,286 L368,334 Z" fill="#bae6fd" opacity="0.16" />
      <!-- motorista (lado esquerdo do ônibus = direita da imagem) -->
      <g class="front-driver" opacity="0.92">
        <circle cx="414" cy="262" r="24" fill="#1f2937" />
        <path d="M378,336 Q384,292 414,290 Q444,292 450,336 Z" fill="#1f2937" />
        <circle cx="414" cy="322" r="34" fill="none" stroke="#0b1220" stroke-width="10" />
        <line x1="414" y1="322" x2="414" y2="352" stroke="#0b1220" stroke-width="8" />
      </g>
      <g stroke="#020617" stroke-width="7" stroke-linecap="round">
        <line x1="218" y1="338" x2="262" y2="238" />
        <line x1="422" y1="338" x2="378" y2="238" />
      </g>
      <g stroke="#e2e8f0" stroke-width="2.6" opacity="0.75" stroke-linecap="round">
        <line x1="224" y1="330" x2="262" y2="248" />
        <line x1="416" y1="330" x2="378" y2="248" />
      </g>

      <!-- nome da empresa abaixo do para-brisa -->
      ${company ? `<text class="front-company" x="324" y="384" font-size="${Math.max(17, Math.min(31, 252 / Math.max(1, company.length * 0.82))).toFixed(1)}" font-weight="900" letter-spacing="3" text-anchor="middle" fill="${companyColor}" font-family="Arial, sans-serif">${company}</text>` : ''}
      <g transform="translate(482 372)">
        <rect x="-19" y="-19" width="38" height="38" rx="7" fill="#2563eb" />
        <text x="0" y="13" font-size="32" font-weight="800" text-anchor="middle" fill="#ffffff" font-family="Arial, sans-serif">♿</text>
      </g>

      <!-- faróis, grade, placa e para-choque -->
      <g class="front-headlights">
        <ellipse cx="176" cy="448" rx="58" ry="34" fill="#fef08a" opacity="0.28" />
        <ellipse cx="464" cy="448" rx="58" ry="34" fill="#fef08a" opacity="0.28" />
        <rect x="176" y="414" width="92" height="58" rx="18" fill="#111827" />
        <rect x="372" y="414" width="92" height="58" rx="18" fill="#111827" />
        <circle cx="204" cy="443" r="19" fill="#fff7cc" stroke="#f59e0b" stroke-width="5" />
        <circle cx="240" cy="443" r="14" fill="#fef3c7" stroke="#f59e0b" stroke-width="4" />
        <circle cx="400" cy="443" r="14" fill="#fef3c7" stroke="#f59e0b" stroke-width="4" />
        <circle cx="436" cy="443" r="19" fill="#fff7cc" stroke="#f59e0b" stroke-width="5" />
        <rect x="184" y="478" width="34" height="15" rx="6" fill="#fb923c" />
        <rect x="422" y="478" width="34" height="15" rx="6" fill="#fb923c" />
      </g>
      <g class="front-grille" stroke="#334155" stroke-width="6" stroke-linecap="round">
        <line x1="282" y1="424" x2="358" y2="424" />
        <line x1="282" y1="442" x2="358" y2="442" />
        <line x1="282" y1="460" x2="358" y2="460" />
      </g>
      <circle cx="320" cy="442" r="17" fill="${accent}" stroke="#0f172a" stroke-width="4" />
      <text x="320" y="451" font-size="19" font-weight="900" text-anchor="middle" fill="#0f172a" font-family="Arial, sans-serif">B</text>
      <path class="front-bumper" d="M112,492 L528,492 L526,522 Q320,540 114,522 Z" fill="#1f2937" />
      <path d="M116,500 L524,500" stroke="${accent}" stroke-width="5" />
      <rect x="272" y="502" width="96" height="30" rx="6" fill="#f8fafc" stroke="#334155" stroke-width="3" />
      <text x="320" y="524" font-size="21" font-weight="800" text-anchor="middle" fill="#1e3a8a" font-family="Arial, sans-serif">BUS-2026</text>
      ${isCoach ? `<rect x="196" y="356" width="248" height="10" rx="5" fill="${accent}" opacity="0.9" />` : ''}
      <path d="M118,96 Q118,62 158,58 L482,58 Q522,62 522,96 L528,470 Q528,516 486,522 L154,522 Q112,516 112,470 Z" fill="none" stroke="#0f172a" stroke-width="5" />
    </svg>
  `;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svgContent.trim());
}

// Ônibus do jogador maior no celular/tablet (só Modo Livre); no
// computador e no modo linha, tamanho atual sem alteração.
const PLAYER_BUS_TOUCH_SIZE_MULTIPLIER = 1.3;
function playerBusSizeMultiplier() {
  return (currentGameMode === 'free' && isTouchDevice())
    ? PLAYER_BUS_TOUCH_SIZE_MULTIPLIER : 1;
}

// Escala real: a largura e o comprimento do ônibus acompanham o zoom e a latitude,
// para o veículo ocupar uma faixa de rolamento como na via real.
function updateRealBusScale(lat, sizeMultiplier = 1) {
  const imgs = document.querySelectorAll('img.bus-marker-img[data-real="1"]');
  if (!imgs.length) return 0;
  const metersPerPixel = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, effectiveCurrentZoomLevel());
  const widthPx = Math.max(BUS_MIN_PX, BUS_WIDTH_M / metersPerPixel) * sizeMultiplier;
  const heightPx = widthPx * (BUS_LENGTH_M / BUS_WIDTH_M);
  imgs.forEach((img) => {
    img.style.setProperty('width', (widthPx).toFixed(2) + 'px', 'important');
    img.style.setProperty('height', (heightPx).toFixed(2) + 'px', 'important');
  });
  return heightPx;
}

// Letreiro em pé, acima do ônibus: visível somente na câmera de frente
function ensureLetreiroMarker() {
  if (letreiroMarker) {
    letreiroMarker.remove();
    letreiroMarker = null;
  }
  if (!map) return;
  const el = document.createElement('div');
  el.className = 'bus-letreiro-sign';
  el.textContent = activeLetreiroText || 'ÔNIBUS';
  el.style.display = 'none';
  letreiroMarker = new maplibregl.Marker({
    element: el,
    anchor: 'bottom',
    pitchAlignment: 'viewport',
    rotationAlignment: 'viewport'
  })
    .setLngLat([busLng || 0, busLat || 0])
    .addTo(map);
}

// ============================================================
// ÁUDIO: MOTOR DIESEL DE ÔNIBUS REAL, FREIO DE AR, PORTA E BUZINA
// O ronco principal é a GRAVAÇÃO REAL feita pelo Fagner dentro de
// um ônibus em 22/12/2026, embutida neste arquivo em base64 (data URI),
// sem baixar arquivo separado: leve para internet e bateria. O pitch e
// o volume seguem giro/marcha/carga (sobe ao acelerar, cai a cada
// troca de marcha, reduz ao frear). Se a gravação não decodificar, o
// reserva é um ronco gerado no aparelho (WebAudio), suavizado. Na
// visão do motorista o som é bem presente; na vista Longe, distante.
// ============================================================
// Som REAL gravado pelo Fagner dentro de um ônibus em 22/12/2026
// (arquivo "áudio ônibus", 30,5 s). Foi usado o trecho estável de
// 13,8 s a 20,8 s, sem os picos do começo nem a aceleração do fim,
// com limpeza leve, normalização e crossfade de 1 s: loop de 6 s,
// embutido em base64 (data URI)
// dentro deste script: a ferramenta de publicação só aceita arquivos
// de texto, então o áudio viaja junto do código, sem arquivo separado.
const ENGINE_AUDIO_DATA_URI =
  'data:audio/mpeg;base64,' +
  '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' +
  'ZOekbNGYn2yc9Bn6Of4C3yNXNTLbPrAABVoVonImhhgvgVBPULMGMTa7CYpuPHJEK5RRU1J1V4+mlvVA5M8Y8rTWdGtWFxKrRZNl' +
  'DFJHLBUIEmYMVOs7H+8137v0ty3/8pglA9lvXv0Le9ni2lqQklNO4JhNSA2I1RxHXyUbEkParaHRKPXazWtVvVz69a3s+ihRCYn5' +
  'MgoRhCvZhRCMRrEYSQhCMhSDkwka///8qLRfz/tUZY4lo6tSNYRrHJqgkCDiBSgnEhT/+1LE4wAKcPVm55hwkYCXq8zzDjITiQIG' +
  'g4CFQUFBOJYG4lgqCgoJzEsAFRouououkVEIeRiBxmVmsWSEiGRoaLoG3PZlG0hIDgsLkTISFgqRMjBfBkVFg98sLCrIqKC2LCv8' +
  'VFsWF2YqLf/FRRuLM/+oX7JMQU1FMy4xMDCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7UsTnAgwQkV7sPMPRVJHrzPMOWaqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqq//tSxOoADhWjaUYEd5EsiaIEkaVQqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqo=';
const HORN_AUDIO_URL = '';
const ENGINE_SOUND_STORAGE_KEY = 'simulador_som_motor';

let audioCtx = null;
let audioMasterGain = null;
let engineSynth = null;
let engineBufferGain = null;
let engineBufferSource = null;
let hornBuffer = null;
let engineSoundEnabled = (() => {
  try { return localStorage.getItem(ENGINE_SOUND_STORAGE_KEY) !== '0'; }
  catch (e) { return true; }
})();
let engineLastGear = 0;
let engineShiftDipUntilMs = 0;
let engineLastUpdateAtMs = 0;
let enginePrevSpeedKmh = 0;
let lastAirBrakeAtMs = 0;
let whiteNoiseBuffer = null;

// Velocidade máxima de cada marcha (km/h): 6 marchas de ônibus urbano.
const ENGINE_GEAR_TOPS_KMH = [16, 30, 46, 64, 86, 120];
const ENGINE_IDLE_RPM = 600; // lenta grave característica do diesel Mercedes-Benz

function engineGearForSpeed(speedKmh) {
  const v = Math.abs(Number(speedKmh) || 0);
  for (let i = 0; i < ENGINE_GEAR_TOPS_KMH.length; i++) {
    if (v <= ENGINE_GEAR_TOPS_KMH[i]) return i + 1;
  }
  return ENGINE_GEAR_TOPS_KMH.length;
}

// Lógica pura do som do motor (testável): giro, marcha, volume e timbre
// a partir da velocidade e do estado de condução.
function engineSoundState(options = {}) {
  const {
    speedKmh = 0, throttle = false, braking = false,
    driverView = false, economy = false,
    enabled = true, hidden = false, active = true
  } = options;
  if (!enabled || hidden || !active) {
    return { on: false, rpm: 0, gear: 0, firingHz: 0, level: 0, filterHz: 0, load: 0 };
  }
  const v = Math.abs(Number(speedKmh) || 0);
  const gear = engineGearForSpeed(v);
  const top = ENGINE_GEAR_TOPS_KMH[gear - 1];
  const bottom = gear === 1 ? 0 : ENGINE_GEAR_TOPS_KMH[gear - 2];
  const frac = Math.min(1, Math.max(0, (v - bottom) / Math.max(1, top - bottom)));

  // Marcha lenta parado; dentro da marcha o giro sobe até ~2.100 rpm e
  // cai na troca (a faixa da marcha seguinte começa bem mais baixa).
  let rpm;
  if (v < 0.5) {
    rpm = ENGINE_IDLE_RPM + (throttle ? 430 : 0); // arrancando, o giro sobe com carga
  } else if (gear === 1) {
    rpm = 820 + frac * 1280;
  } else {
    rpm = 980 + frac * 1120;
  }
  const load = braking ? 0.12 : (throttle ? 1 : (v > 0.5 ? 0.5 : 0.3));
  if (throttle && v >= 0.5) rpm += 170;
  if (braking) rpm = Math.max(ENGINE_IDLE_RPM, rpm - 300);
  rpm = Math.min(2200, Math.round(rpm));

  // Diesel 6 cilindros 4 tempos: 3 explosões por volta do virabrequim.
  const firingHz = (rpm / 60) * 3;
  // Mais forte e encorpado que a versão anterior, sem estourar: o
  // compressor no canal principal segura os picos.
  const viewLevel = driverView ? 0.27 : 0.155;
  const level = viewLevel * (0.62 + load * 0.38) * (economy ? 0.88 : 1);
  const filterHz = (driverView ? 280 : 200) + load * (driverView ? 760 : 460) + frac * 140;
  const exhaustGain = economy ? 0.38 : 0.55 + load * 0.35;
  const subGain = economy ? 0.8 : 1.0 + load * 0.25;
  return { on: true, rpm, gear, firingHz, level, filterHz, load, exhaustGain, subGain };
}

function updateEngineSoundButton() {
  const btn = document.getElementById('btnToggleEngineSound');
  if (!btn) return;
  btn.classList.toggle('fast', engineSoundEnabled);
  btn.textContent = `🔊 Som do motor: ${engineSoundEnabled ? 'ligado' : 'desligado'}`;
}

function setEngineSoundEnabled(enabled, silent = false) {
  engineSoundEnabled = Boolean(enabled);
  try { localStorage.setItem(ENGINE_SOUND_STORAGE_KEY, engineSoundEnabled ? '1' : '0'); } catch (e) {}
  updateEngineSoundButton();
  if (engineSoundEnabled) {
    initAudio();
  } else if (audioCtx) {
    const now = audioCtx.currentTime;
    if (engineSynth) engineSynth.gain.gain.setTargetAtTime(0, now, 0.06);
    if (engineBufferGain) engineBufferGain.gain.setTargetAtTime(0, now, 0.06);
    if (brakeGain) brakeGain.gain.setTargetAtTime(0, now, 0.06);
  }
  if (!silent && typeof showAlert === 'function') {
    showAlert(engineSoundEnabled ? '🔊 Som do motor ligado' : '🔇 Som do motor desligado');
  }
}

// Decodifica o áudio real embutido em base64 (sem rede) para um
// AudioBuffer em loop. Se algo falhar, resolve null e o ronco gerado
// suavizado (reserva) continua tocando.
function loadEmbeddedEngineBuffer() {
  if (!audioCtx) return Promise.resolve(null);
  try {
    const base64 = ENGINE_AUDIO_DATA_URI.slice(ENGINE_AUDIO_DATA_URI.indexOf(',') + 1);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return audioCtx.decodeAudioData(bytes.buffer).catch(() => null);
  } catch (e) {
    return Promise.resolve(null);
  }
}

function loadOptionalAudioBuffer(url) {
  if (!url || !audioCtx) return Promise.resolve(null);
  return fetch(url)
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
    .then((buf) => audioCtx.decodeAudioData(buf))
    .catch(() => null);
}

function createBrownNoiseBuffer(ctx) {
  const len = ctx.sampleRate * 3;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    last = (last + 0.02 * w) / 1.02;
    d[i] = last * 3.5;
  }
  return buf;
}

function startSynthEngine() {
  // Vozes do diesel: explosões (serra), harmônico (quadrada) e o giro
  // do virabrequim (senoide grave), mais o ronco de ruído marrom.
  const osc1 = audioCtx.createOscillator();
  osc1.type = 'sawtooth';
  osc1.frequency.value = 32.5;
  const osc1Gain = audioCtx.createGain();
  osc1Gain.gain.value = 0.74;
  const osc2 = audioCtx.createOscillator();
  osc2.type = 'square';
  osc2.frequency.value = 65;
  osc2.detune.value = 4;
  const osc2Gain = audioCtx.createGain();
  osc2Gain.gain.value = 0.1; // harmônico discreto: sem som "rachado"
  const sub = audioCtx.createOscillator();
  sub.type = 'sine';
  sub.frequency.value = 10.8;
  const subGain = audioCtx.createGain();
  subGain.gain.value = 1.15;

  const lp = audioCtx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 300;
  lp.Q.value = 0.7;

  // Saturação leve: o "grão" do escapamento diesel sem estourar.
  const shaper = audioCtx.createWaveShaper();
  const curve = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = (i / 128) - 1;
    curve[i] = Math.tanh(1.15 * x); // saturação suave, sem aspereza
  }
  shaper.curve = curve;

  const gain = audioCtx.createGain();
  gain.gain.value = 0;

  const rumble = audioCtx.createBufferSource();
  rumble.buffer = createBrownNoiseBuffer(audioCtx);
  rumble.loop = true;
  const rumbleFilter = audioCtx.createBiquadFilter();
  rumbleFilter.type = 'bandpass';
  rumbleFilter.frequency.value = 82;
  rumbleFilter.Q.value = 0.6;
  const rumbleGain = audioCtx.createGain();
  rumbleGain.gain.value = 0.78;

  osc1.connect(osc1Gain); osc1Gain.connect(lp);
  osc2.connect(osc2Gain); osc2Gain.connect(lp);
  sub.connect(subGain); subGain.connect(lp);
  rumble.connect(rumbleFilter); rumbleFilter.connect(rumbleGain); rumbleGain.connect(lp);
  lp.connect(shaper);
  shaper.connect(gain);
  gain.connect(audioMasterGain);
  osc1.start();
  osc2.start();
  sub.start();
  rumble.start();
  engineSynth = { osc1, osc2, sub, osc1Gain, osc2Gain, subGain, rumbleGain, lp, gain };
}

let engineBufferFilter = null;
function startRealEngineLoop(buffer) {
  engineBufferSource = audioCtx.createBufferSource();
  engineBufferSource.buffer = buffer;
  engineBufferSource.loop = true;
  // Passa-baixa: tira o áspero/"rachado" e deixa o ronco grave encorpado;
  // abre um pouco sob carga e fecha na vista Longe (som distante).
  engineBufferFilter = audioCtx.createBiquadFilter();
  engineBufferFilter.type = 'lowpass';
  engineBufferFilter.frequency.value = 700;
  engineBufferFilter.Q.value = 0.6;
  engineBufferGain = audioCtx.createGain();
  engineBufferGain.gain.value = 0;
  engineBufferSource.connect(engineBufferFilter);
  engineBufferFilter.connect(engineBufferGain);
  engineBufferGain.connect(audioMasterGain);
  engineBufferSource.start();
  if (engineSynth) engineSynth.gain.gain.value = 0;
}

async function initAudio() {
  if (gameIsPaused()) return;
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    audioMasterGain = audioCtx.createGain();
    audioMasterGain.gain.value = 0.98;
    // Compressor: motor forte e presente sem estourar/clipar.
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 18;
    compressor.ratio.value = 8;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.22;
    audioMasterGain.connect(compressor);
    compressor.connect(audioCtx.destination);
    startSynthEngine();
    loadEmbeddedEngineBuffer().then((buf) => { if (buf) startRealEngineLoop(buf); });
    loadOptionalAudioBuffer(HORN_AUDIO_URL).then((buf) => { hornBuffer = buf; });
  }
  if (audioCtx.state === 'suspended') {
    try { await audioCtx.resume(); } catch (e) { /* ignora: navegador bloqueou */ }
  }
}

function updateVehicleEngineAudio(v, speedKmh) {
  if (!audioCtx || !audioMasterGain) return;
  if (!v.engineAudio) {
    const osc = audioCtx.createOscillator();
    osc.type = 'sine';
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 150;
    lp.Q.value = 0.5;
    const g = audioCtx.createGain();
    g.gain.value = 0;
    osc.connect(lp);
    lp.connect(g);
    g.connect(audioMasterGain);
    osc.start();
    v.engineAudio = { src: osc, gain: g };
  }
  const now = audioCtx.currentTime;
  const dist = getMetersBetween([v.lng, v.lat], [busLng, busLat]);
  const near = Math.max(0, 1 - dist / 260);
  const sNorm = Math.min(1, Math.abs(speedKmh) / 200);
  v.engineAudio.gain.gain.setTargetAtTime(near * (0.04 + sNorm * 0.03), now, 0.2);
  v.engineAudio.src.frequency.setTargetAtTime(30 + sNorm * 45, now, 0.2);
}

function stopVehicleEngineAudio(v) {
  if (!v || !v.engineAudio) return;
  try { v.engineAudio.src.stop(); } catch (e) {}
  v.engineAudio = null;
}

function stopAllTrafficEngineAudio() {
  if (!sameDirTraffic || !Array.isArray(sameDirTraffic.vehicles)) return;
  sameDirTraffic.vehicles.forEach(stopVehicleEngineAudio);
}

let brakeGain = null;
let brakeFilter = null;

function startBrakeSound() {
  const len = audioCtx.sampleRate * 2;
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  brakeFilter = audioCtx.createBiquadFilter();
  brakeFilter.type = 'bandpass';
  brakeFilter.frequency.value = 2400;
  brakeFilter.Q.value = 3;
  brakeGain = audioCtx.createGain();
  brakeGain.gain.value = 0;
  src.connect(brakeFilter);
  brakeFilter.connect(brakeGain);
  brakeGain.connect(audioMasterGain);
  src.start();
}

function updateBrakeSound(braking, speedKmh) {
  if (!audioCtx || !audioMasterGain) return;
  if (!brakeGain) startBrakeSound();
  const now = audioCtx.currentTime;
  const on = braking && speedKmh > 6;
  const sNorm = Math.min(1, Math.abs(speedKmh) / 120);
  brakeGain.gain.setTargetAtTime(on ? 0.035 + sNorm * 0.03 : 0, now, on ? 0.05 : 0.12);
  brakeFilter.frequency.setTargetAtTime(2000 + sNorm * 1200, now, 0.1);
}

function updateEngineSound(speedKmh, throttle, active, braking = false) {
  if (!active) {
    stopAllTrafficEngineAudio();
    if (brakeGain && audioCtx) brakeGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.1);
  }
  if (!audioCtx || !engineSynth) return;

  // Economia: atualiza o som com menos frequência (o giro continua suave
  // porque cada atualização usa rampa). Desligar é sempre imediato.
  const economy = economyModeEnabled();
  const nowMs = performance.now();
  const state = engineSoundState({
    speedKmh, throttle, braking,
    driverView: currentViewMode === 'driver',
    economy, enabled: engineSoundEnabled,
    hidden: document.hidden, active
  });
  if (state.on && economy && nowMs - engineLastUpdateAtMs < 160) return;
  engineLastUpdateAtMs = nowMs;

  // Sopro do freio de ar ao terminar de parar freando (fora do ponto
  // também; no ponto quem chama é a parada, com trava anti-repetição).
  if (state.on && braking && enginePrevSpeedKmh > 9 && Math.abs(speedKmh) < 0.6) {
    playAirBrakeSound(0.8);
  }
  enginePrevSpeedKmh = Math.abs(speedKmh);

  // Troca de marcha: corte breve de força, como no câmbio de verdade.
  if (state.on && engineLastGear !== 0 && state.gear !== engineLastGear && Math.abs(speedKmh) > 4) {
    engineShiftDipUntilMs = nowMs + 220;
  }
  if (state.on) engineLastGear = state.gear;
  const shiftDip = state.on && nowMs < engineShiftDipUntilMs ? 0.45 : 1;

  const now = audioCtx.currentTime;
  const useReal = Boolean(engineBufferGain);
  const level = state.level * shiftDip;

  engineSynth.gain.gain.setTargetAtTime(useReal ? 0 : level, now, 0.07);
  if (state.on) {
    engineSynth.osc1.frequency.setTargetAtTime(state.firingHz, now, 0.06);
    engineSynth.osc2.frequency.setTargetAtTime(state.firingHz * 2, now, 0.06);
    engineSynth.sub.frequency.setTargetAtTime(state.rpm / 60, now, 0.06);
    engineSynth.lp.frequency.setTargetAtTime(state.filterHz, now, 0.09);
    // Em economia, menos harmônico e menos ronco: qualidade menor, leve.
    engineSynth.osc1Gain.gain.setTargetAtTime(economy ? 0.55 : 0.68 + state.load * 0.18, now, 0.2);
    engineSynth.osc2Gain.gain.setTargetAtTime(economy ? 0.05 : 0.08 + state.load * 0.05, now, 0.2);
    engineSynth.subGain.gain.setTargetAtTime(state.subGain, now, 0.2);
    engineSynth.rumbleGain.gain.setTargetAtTime(state.exhaustGain, now, 0.2);
  }

  if (useReal) {
    // Gravação real em loop: pitch e volume seguem giro/marcha/carga.
    // A gravação é de dentro do ônibus andando: parado toca mais
    // lento/grave, acelerando sobe e cai a cada troca de marcha.
    engineBufferGain.gain.setTargetAtTime(level * 2.1, now, 0.08);
    if (engineBufferSource && state.on) {
      const rate = Math.min(1.75, Math.max(0.58, state.rpm / 1050));
      engineBufferSource.playbackRate.setTargetAtTime(rate, now, 0.12);
    }
    if (engineBufferFilter && state.on) {
      engineBufferFilter.frequency.setTargetAtTime(
        (currentViewMode === 'driver' ? 650 : 420) + state.load * 550, now, 0.15);
    }
  }
}

// Ruído branco reaproveitado pelo freio de ar e pela porta.
function getWhiteNoiseBuffer() {
  if (!whiteNoiseBuffer) {
    const len = audioCtx.sampleRate;
    whiteNoiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = whiteNoiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }
  return whiteNoiseBuffer;
}

function playNoiseBurst({ at = 0, duration = 0.4, peak = 0.12, type = 'bandpass', freq = 3800, q = 0.7 }) {
  const now = audioCtx.currentTime + at;
  const src = audioCtx.createBufferSource();
  src.buffer = getWhiteNoiseBuffer();
  src.loop = true;
  const filter = audioCtx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), now + 0.035);
  g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  src.connect(filter);
  filter.connect(g);
  g.connect(audioMasterGain);
  src.start(now);
  src.stop(now + duration + 0.05);
}

function engineSoundAudible() {
  return Boolean(engineSoundEnabled && audioCtx && audioCtx.state === 'running' && !document.hidden && !gameIsPaused());
}

// "Pshhh" do freio de ar ao parar no ponto.
function playAirBrakeSound(strength = 1) {
  if (!engineSoundAudible()) return;
  const nowMs = performance.now();
  if (nowMs - lastAirBrakeAtMs < 2500) return;
  lastAirBrakeAtMs = nowMs;
  playNoiseBurst({ duration: 0.55, peak: 0.13 * strength, freq: 4200, q: 0.6 });
  playNoiseBurst({ at: 0.05, duration: 0.4, peak: 0.06 * strength, type: 'highpass', freq: 5200, q: 0.5 });
}

// Porta pneumática: sopro curto e o clique do fechamento/abertura.
function playDoorSound() {
  if (!engineSoundAudible()) return;
  playNoiseBurst({ duration: 0.32, peak: 0.045, freq: 2600, q: 0.8 });
  playNoiseBurst({ at: 0.3, duration: 0.07, peak: 0.09, type: 'bandpass', freq: 900, q: 2.5 });
}

// Botão no menu do jogo + primeiro toque/clique libera o áudio
// (regra dos navegadores) e o motor já ronca em marcha lenta.
document.getElementById('btnToggleEngineSound')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setEngineSoundEnabled(!engineSoundEnabled);
});
updateEngineSoundButton();
['pointerdown', 'keydown'].forEach((eventName) => {
  window.addEventListener(eventName, () => { if (engineSoundEnabled) initAudio(); }, { once: true });
});

// Aba escondida: pausa o áudio inteiro; ao voltar, retoma se ligado.
document.addEventListener('visibilitychange', () => {
  if (!audioCtx) return;
  if (document.hidden || gameIsPaused()) {
    audioCtx.suspend().catch(() => {});
  } else if (engineSoundEnabled) {
    audioCtx.resume().catch(() => {});
  }
});

function playHornSound() {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const now = audioCtx.currentTime;
  if (hornBuffer) {
    const src = audioCtx.createBufferSource();
    src.buffer = hornBuffer;
    const g = audioCtx.createGain();
    g.gain.value = 0.9;
    src.connect(g);
    g.connect(audioMasterGain);
    src.start();
    return;
  }
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(0.07, now + 0.03);
  g.gain.setValueAtTime(0.07, now + 0.7);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
  const lp = audioCtx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 2200;
  g.connect(lp);
  lp.connect(audioMasterGain);
  [392, 494].forEach((freq) => {
    const o = audioCtx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    o.connect(g);
    o.start(now);
    o.stop(now + 1.0);
  });
}

function honk() {
  if (gameIsPaused()) return;
  initAudio().then(() => playHornSound());
}

document.querySelectorAll('.btn-horn').forEach((btn) => {
  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    honk();
  });
});

window.addEventListener('keydown', (e) => {
  if (gameIsPaused()) return;
  if (e.code === 'KeyH' && !e.repeat) honk();
  if (e.repeat || currentGameMode !== 'free') return;
  if (e.code === 'KeyQ') setFreeTurnSignal(-1);
  if (e.code === 'KeyE') setFreeTurnSignal(1);
});

function createBusMarkerElement(bodyColor, stripeColor, categoryKey, letreiroText, prefixCode = '', opacity = '1', replica = false, roofName = '') {
  const wrap = document.createElement('div');
  wrap.className = 'bus-marker-wrap';
  wrap.style.opacity = opacity;

  const beam = document.createElement('div');
  beam.className = 'bus-headlight-beam';

  const img = document.createElement('img');
  img.className = 'bus-marker-img';
  img.src = getBusSvg(bodyColor, stripeColor, categoryKey, letreiroText, replica, roofName);
  img.dataset.real = '1';

  const turnSignal = document.createElement('div');
  turnSignal.className = 'bus-turn-signal';

  wrap.appendChild(beam);
  wrap.appendChild(img);
  wrap.appendChild(turnSignal);

  if (prefixCode) {
    const tag = document.createElement('div');
    tag.className = 'bus-prefix-tag';
    tag.textContent = String(prefixCode);
    wrap.appendChild(tag);
  }

  return wrap;
}

function updateBusMarkerIcon(modelOverride = null, colorKeyOverride = null) {
  if (!busMarker) return;
  const chosenModel = modelOverride || currentVehicleType;
  const chosenColorKey = colorKeyOverride || activePresetKey;
  const preset = COLOR_PRESETS[chosenColorKey] || COLOR_PRESETS['vermelho'];
  const el = busMarker.getElement();
  const imgEl = el.querySelector('.bus-marker-img');
  if (imgEl) {
    imgEl.src = getBusSvg(preset.bodyColor, preset.stripeColor, chosenModel, activeLetreiroText, currentGameMode === 'free', String(preset.name || '').toUpperCase());
    if (currentViewMode === 'front' && typeof updateFrontViewImage === 'function') updateFrontViewImage();
    imgEl.dataset.real = '1';
  }
  const tagEl = el.querySelector('.bus-prefix-tag');
  if (currentGameMode === 'line') {
    if (tagEl) {
      tagEl.textContent = playerBusPrefix;
    } else if (playerBusPrefix) {
      const newTag = document.createElement('div');
      newTag.className = 'bus-prefix-tag';
      newTag.textContent = playerBusPrefix;
      el.appendChild(newTag);
    }
  } else if (tagEl) {
    tagEl.remove();
  }
}

function bindControlTouch(elementId, keyName) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (gameIsPaused()) return;
    if (keyName === 'Up') {
      handleAccelerate();
      if (currentGameMode === 'free' && freeEngineOn) freeCruiseEngaged = true;
    }
    if (keyName === 'Left') triggerFreeTapSteer(-1);
    if (keyName === 'Right') triggerFreeTapSteer(1);
    keysPressed[keyName] = true;
    el.classList.add('pressed');
  });
  const stopTouch = (e) => {
    e.preventDefault();
    keysPressed[keyName] = false;
    el.classList.remove('pressed');
  };
  el.addEventListener('pointerup', stopTouch);
  el.addEventListener('pointercancel', stopTouch);
  el.addEventListener('pointerleave', stopTouch);
}

bindControlTouch('btnDpadUp', 'Up');
bindControlTouch('btnDpadDown', 'Down');
bindControlTouch('btnDpadLeft', 'Left');
bindControlTouch('btnDpadRight', 'Right');
bindControlTouch('btnFreeUp', 'Up');
bindControlTouch('btnFreeDown', 'Down');
bindControlTouch('btnFreeLeft', 'Left');
bindControlTouch('btnFreeRight', 'Right');
bindControlTouch('btnFreePedalAccel', 'Up');
bindControlTouch('btnFreePedalBrake', 'Down');

// Volante do Modo Livre (celular/tablet): livre e contínuo pelas laterais.
// Segurar ou arrastar uma lateral virada faz o ônibus virar proporcionalmente;
// soltou, o volante volta ao centro e o ônibus segue firme reto. Apertar em
// cima ou embaixo é zona morta: não gira o volante nem o ônibus. Toque
// rápido numa lateral = curvinha.
let freeWheelAngleDeg = 0;
function setFreeWheelAngle(deg, returning = false) {
  freeWheelAngleDeg = Math.max(-75, Math.min(75, deg));
  const wheel = document.getElementById('freeSteeringWheel');
  if (!wheel) return;
  wheel.classList.toggle('returning', returning);
  // Ida instantânea (toque já gira o volante); transição só na volta ao centro.
  wheel.style.transition = returning ? '' : 'none';
  wheel.style.transform = `rotate(${freeWheelAngleDeg}deg)`;
}

(function bindFreeWheel() {
  const stage = document.getElementById('freeWheelStage');
  if (!stage) return;
  let activePointerId = null;
  let steeringActive = false;
  let startClientX = 0;
  let stageWidthPx = 1;
  let startWheelAngle = 0;
  let downAtMs = 0;
  let maxDragDeg = 0;
  let maxWheelAngleDeg = 0;

  const markPressed = (dir) => {
    document.getElementById('btnFreeWheelLeft')?.classList.toggle('pressed', dir < 0);
    document.getElementById('btnFreeWheelRight')?.classList.toggle('pressed', dir > 0);
    keysPressed.Left = dir < 0;
    keysPressed.Right = dir > 0;
  };
  const applyHeldAngle = (deg) => {
    freeWheelHeldAngleDeg = Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
      Math.min(FREE_WHEEL_MAX_ANGLE_DEG, deg));
    maxWheelAngleDeg = Math.max(maxWheelAngleDeg,
      Math.abs(freeWheelHeldAngleDeg));
    setFreeWheelAngle(freeWheelHeldAngleDeg, false);
    markPressed(Math.abs(freeWheelHeldAngleDeg) <= FREE_WHEEL_DEADZONE_DEG
      ? 0 : Math.sign(freeWheelHeldAngleDeg));
  };
  const endWheelTouch = (e) => {
    if (activePointerId === null || (e && e.pointerId !== activePointerId)) return;
    const heldMs = performance.now() - downAtMs;
    const tapDir = steeringActive ? Math.sign(startWheelAngle) : 0;
    activePointerId = null;
    steeringActive = false;
    freeWheelHeld = false;
    freeWheelHeldAngleDeg = 0;
    markPressed(0);
    setFreeWheelAngle(0, true);
    // Toque rápido numa lateral, sem arrastar: uma curvinha, como antes.
    // Segurar/arrastar já virou de forma contínua enquanto estava virado.
    // Toque em cima/embaixo não entra aqui: tapDir fica 0.
    if (heldMs < 220 && maxDragDeg < 10 && tapDir !== 0) {
      // Força proporcional a onde ele tocou: leve corrige pouco,
      // borda/firme mantém a curvinha intencional.
      triggerFreeTapSteer(tapDir, undefined,
        freeWheelTapStrength(maxWheelAngleDeg));
    }
  };

  stage.addEventListener('pointerdown', (e) => {
    if (gameIsPaused() || activePointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    activePointerId = e.pointerId;
    downAtMs = performance.now();
    maxDragDeg = 0;
    maxWheelAngleDeg = 0;
    try { stage.setPointerCapture(e.pointerId); } catch (err) {}
    const rect = stage.getBoundingClientRect();
    stageWidthPx = Math.max(1, rect.width);
    const xNorm = ((e.clientX - rect.left) / stageWidthPx) * 2 - 1;
    const yNorm = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    const dir = freeWheelTouchDirection(xNorm, yNorm);

    // Em cima, embaixo ou no centro: zona morta. O gesto fica registrado
    // só para não misturar com outro dedo, mas não comanda direção.
    steeringActive = dir !== 0;
    startClientX = e.clientX;
    startWheelAngle = freeWheelStartAngleDeg(dir, xNorm);
    freeWheelHeld = steeringActive;
    freeWheelHeldAngleDeg = 0;
    if (steeringActive) {
      applyHeldAngle(startWheelAngle);
    } else {
      markPressed(0);
      setFreeWheelAngle(0, false);
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (gameIsPaused() || e.pointerId !== activePointerId || !steeringActive) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const yNorm = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    if (Math.abs(yNorm) > FREE_WHEEL_TOP_BOTTOM_DEAD_Y) {
      // O dedo saiu da lateral e foi para cima/baixo: neutraliza o volante
      // na hora, sem deslocar o ônibus para outra faixa. Para virar de
      // novo, solta e toca numa lateral.
      steeringActive = false;
      freeWheelHeld = false;
      freeWheelHeldAngleDeg = 0;
      markPressed(0);
      setFreeWheelAngle(0, true);
      return;
    }
    // Só o movimento horizontal conta dentro da faixa lateral.
    const heldAngle = freeWheelDragAngleDeg(
      startWheelAngle, e.clientX - startClientX, stageWidthPx);
    maxDragDeg = Math.max(maxDragDeg, Math.abs(heldAngle - startWheelAngle));
    applyHeldAngle(heldAngle);
  });

  stage.addEventListener('pointerup', endWheelTouch);
  stage.addEventListener('pointercancel', endWheelTouch);
  stage.addEventListener('pointerleave', endWheelTouch);
})();

document.getElementById('btnSelectLineMode').addEventListener('click', () => {
  refreshLinesDropdown();
  document.getElementById('cardMainMenu').style.display = 'none';
  document.getElementById('cardLineMode').style.display = 'block';
});

document.getElementById('btnSelectFreeMode').addEventListener('click', () => {
  document.getElementById('cardMainMenu').style.display = 'none';
  document.getElementById('cardFreeMode').style.display = 'block';
});

document.getElementById('btnBackLine').addEventListener('click', () => {
  document.getElementById('cardLineMode').style.display = 'none';
  document.getElementById('cardMainMenu').style.display = 'block';
});

document.getElementById('btnBackFree').addEventListener('click', () => {
  document.getElementById('cardFreeMode').style.display = 'none';
  document.getElementById('cardMainMenu').style.display = 'block';
});

const btnTripToggle = document.getElementById('btnTripToggle');
btnTripToggle.addEventListener('click', () => {
  if (!isTripActive) {
    isTripActive = true;
    isLineFinished = false;
    isAutopilotMoving = true;
    startTripTimer();
    updateTripStatus();
  } else {
    isTripActive = false;
    isAutopilotMoving = false;
    holdBoostActive = false;
    currentSpeedKmh = 0;
    stopTripTimer();
    updateTripStatus();
  }
});

document.getElementById('btnStartLineMode').addEventListener('click', () => {
  initAudio();
  currentGameMode = 'line';
  stopFreeRealTimeClock();
  hideFreeTripSummary();
  syncModeBodyClass();
  const selectedKey = document.getElementById('selectLine').value;
  const selectedMun = document.getElementById('selectMunicipioLine')?.value || '';
  const savedLineColor = loadUserPreferences().colorLine;
  activePresetKey = COLOR_PRESETS[savedLineColor] ? savedLineColor : 'vermelho';
  const chosenTimeMode = 'day';
  const chosenWeather = 'limpo';
  const chosenEventsOn = true;
  playerBusPrefix = sanitizeBusPrefix(document.getElementById('inputBusPrefixLine')?.value, '38185');
  saveUserPreferences({
    lastLineKey: selectedKey,
    lastMunicipio: selectedMun,
    colorLine: activePresetKey,
    timeMode: chosenTimeMode,
    weatherMode: chosenWeather,
    eventsEnabled: chosenEventsOn,
    busPrefix: playerBusPrefix
  });
  applyWeatherMode(chosenWeather, true);
  setEventsEnabled(chosenEventsOn, true);

  const db = getLinesDatabase();
  const lineData = db[selectedKey] || Object.values(db)[0];
  if (!lineData) {
    showAlert('Nenhuma linha cadastrada disponível no dados_rotas.js.');
    return;
  }

  const chosenCategory = inferCategoryFromLine(lineData);
  const modelMeta = getModelMeta(chosenCategory);
  // Cor automática pela linha, sem ele precisar escolher.
  const lineLivery = classifyLineLivery(selectedKey, lineData);
  if (lineLivery) {
    activePresetKey = lineLivery.presetKey;
    currentVehicleType = lineLivery.vehicleType;
  } else {
    currentVehicleType = chosenCategory;
  }
  activeLetreiroText = (lineData.nome || modelMeta.name).slice(0, 34);

  const isRodoviarioModel = modelMeta.category === 'rodoviario' || (lineData.tipo || '').toLowerCase() === 'rodoviario';
  lineCruiseKmh = isRodoviarioModel ? 150 : 120;
  cruiseSpeedKmh = lineCruiseKmh;
  boostSpeedKmh = 200;

  activePath = extractCoordinates(lineData.trajeto);
  resetRoadEventsForSession(activePath);
  clearSameDirTraffic();
  clearRoadArrows();
  if (nextStopBanner) nextStopBanner.style.display = 'none';
  configureTrafficThresholdsForRoute(activePath, isRodoviarioModel, playerBusPrefix);
  setupRouteCheckpoints(activePath);
  setupRouteStops(lineData, activePath);
  configureActiveSchedule(selectedKey, activePath, isRodoviarioModel);
  lineStartPending = currentGameMode === 'line' && activeStops.length > 0;
  initPassengers(String(lineData.tipo || '').toLowerCase() === 'rodoviario');
  speedMultiplier = 1.0;
  updatePaceButtonUI();

  if (activePath.length < 2) {
    showAlert('A linha selecionada não possui coordenadas de trajeto válidas.');
    return;
  }

  const munDisplay = getLineMunicipioLabel(lineData);
  document.getElementById('lineBadgeDisplay').textContent = `${lineData.nome} (${munDisplay}) • Carro ${playerBusPrefix}`;
  currentSegIndex = 0;
  segProgressMeters = 0;
  currentSegLength = getMetersBetween(activePath[0], activePath[1]);
  isOutOfRouteRadius = false;
  lastOutOfRadiusAlertTime = 0;
  isLineFinished = false;
  isTripActive = false;
  isAutopilotMoving = false;
  holdBoostActive = false;
  playerYieldTimer = 0;
  currentSpeedKmh = 0;
  distanceCoveredKm = 0;
  lineLateralCorrectionMeters = 0;
  lineLateralVelocity = 0;
  busVisualYawOffset = 0;

  targetHeading = calculateBearing(activePath[0], activePath[1]);
  smoothHeading = targetHeading;
  vehicleHeading = targetHeading;
  currentCameraBearing = targetHeading;

  const initialLanePos = applyRightLaneOffset(
    activePath[0][0],
    activePath[0][1],
    targetHeading,
    BASE_RIGHT_LANE_OFFSET_METERS
  );

  updateTripStatus();
  startSimulation(activePath[0], initialLanePos, chosenTimeMode === 'night');
});

// ============================================================
// ROTA GPS NO MODO LIVRE (origem + até 5 paradas + destino)
// Rota mais rápida por ruas reais via OSRM público gratuito,
// setas no mapa como no modo linha, recálculo ao sair do
// trajeto e no máximo 2 engarrafamentos por viagem, bem espaçados
// e só em avenida movimentada.
// Só Modo Livre: o modo linha não usa nada daqui.
// ============================================================

const FREE_GPS_MAX_STOPS = 5;
const FREE_GPS_OFF_ROUTE_METERS = 60;
const FREE_GPS_OFF_ROUTE_SECONDS = 3;
const FREE_GPS_RECALC_MIN_INTERVAL_MS = 8000;
const FREE_GPS_JAM_COUNT = 2;
// Proteção contra parada disparando logo na saída do terminal: nenhuma
// parada/P/destino vale nos primeiros metros da viagem nem dentro do
// raio de exclusão ao redor da origem.
const FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS = 300;
const FREE_GPS_ORIGIN_EXCLUSION_METERS = 300;
const FREE_GPS_PASSENGER_MIN_ROUTE_METERS = 350;
const FREE_GPS_WAYPOINT_ARM_DISTANCE_METERS = 180;
const FREE_GPS_WAYPOINT_ARRIVAL_RADIUS_METERS = 70;
const FREE_GPS_STOP_APPROACH_METERS = FREE_STOP_APPROACH_START_METERS;

const freeGps = {
  active: false,
  coords: [],
  cumulativeMeters: [],
  totalMeters: 0,
  waypoints: [], // { name, coords, routeMeters, isStop }
  nextWaypointIndex: 1,
  steps: [],
  jams: [], // { startMeters, endMeters, capKmh, warned, fraction }
  progressMeters: 0,
  distanceToRouteMeters: 0,
  lastSegIndex: 0,
  offRouteSeconds: 0,
  lastRecalcAtMs: 0,
  recalculating: false,
  arrived: false,
  markers: [],
  advanceMarker: null,
  advanceMarkerKey: '',
  passengerType: 'metropolitana',
  passengerCapacity: 72,
  passengersOnboard: 0,
  passengerPoints: [],
  passengerPointsRequestId: 0,
  dwell: null,
  originCoords: null,
  traveledMeters: 0,
  lastTrackedCoord: null,
  waypointWasOutside: false,
  destinationNearOrigin: false,
  returnAvailable: false,
  isReturnTrip: false,
  tripStats: null
};

const freeGpsBanner = document.createElement('div');
freeGpsBanner.className = 'free-gps-banner';
freeGpsBanner.id = 'freeGpsBanner';
freeGpsBanner.style.display = 'none';
freeGpsBanner.innerHTML = `
  <span class="free-gps-icon" id="freeGpsIcon">⬆</span>
  <div class="free-gps-text-group">
    <span class="free-gps-action" id="freeGpsAction">Siga em frente</span>
    <span class="free-gps-dist" id="freeGpsDist"></span>
  </div>
`;
document.body.appendChild(freeGpsBanner);

const freeStopDwellBanner = document.createElement('div');
freeStopDwellBanner.className = 'free-stop-dwell-banner';
freeStopDwellBanner.id = 'freeStopDwellBanner';
document.body.appendChild(freeStopDwellBanner);

const freePassengerHud = document.createElement('div');
freePassengerHud.className = 'free-passenger-hud';
freePassengerHud.id = 'freePassengerHud';
document.body.appendChild(freePassengerHud);

const freeReturnButton = document.createElement('button');
freeReturnButton.type = 'button';
freeReturnButton.id = 'btnFreeReturnTrip';
freeReturnButton.textContent = '↩ Fazer retorno';
freeReturnButton.style.cssText = 'position:fixed;left:50%;bottom:22%;transform:translateX(-50%);z-index:999990;display:none;background:#16a34a;color:#fff;border:2px solid #bbf7d0;border-radius:999px;padding:12px 22px;font-size:17px;font-weight:800;box-shadow:0 8px 24px rgba(0,0,0,.45);cursor:pointer;';
document.body.appendChild(freeReturnButton);

const freeTripSummaryOverlay = document.createElement('div');
freeTripSummaryOverlay.className = 'report-modal-overlay';
freeTripSummaryOverlay.id = 'freeTripSummaryOverlay';
freeTripSummaryOverlay.style.display = 'none';
freeTripSummaryOverlay.setAttribute('role', 'dialog');
freeTripSummaryOverlay.setAttribute('aria-modal', 'true');
freeTripSummaryOverlay.setAttribute('aria-labelledby', 'freeTripSummaryTitle');
freeTripSummaryOverlay.innerHTML = `
  <div class="report-card">
    <h2 id="freeTripSummaryTitle">🏁 Resumo da viagem</h2>
    <p style="color:#94a3b8;font-size:.9rem;" id="freeTripSummaryDestination">Destino alcançado</p>
    <div class="report-stats">
      <span>Distância percorrida: <strong id="freeTripSummaryDistance">0,00 km</strong></span>
      <span>Tempo de viagem: <strong id="freeTripSummaryTime">00:00</strong></span>
      <span>Velocidade média: <strong id="freeTripSummaryAverage">0 km/h</strong></span>
      <span>Velocidade máxima: <strong id="freeTripSummaryMax">0 km/h</strong></span>
      <span>Paradas feitas: <strong id="freeTripSummaryStops">0</strong></span>
    </div>
    <div class="free-trip-summary-actions">
      <button type="button" class="btn-free-summary-continue" id="btnFreeTripSummaryContinue">Continuar aqui</button>
      <button type="button" class="btn-close-report" id="btnFreeTripSummaryExit">Encerrar viagem</button>
    </div>
  </div>
`;
document.body.appendChild(freeTripSummaryOverlay);

function resetFreeTripStats(destinationName = '') {
  freeGps.tripStats = {
    startedAtMs: freeEngineOn ? Date.now() : null,
    startDistanceKm: typeof distanceCoveredKm === 'number' ? distanceCoveredKm : 0,
    maxSpeedKmh: 0,
    stopsMade: 0,
    destinationName: String(destinationName || ''),
    summaryShown: false
  };
  return freeGps.tripStats;
}

function formatFreeTripDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}min ${String(rest).padStart(2, '0')}s`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

function calculateFreeTripSummary(stats, currentDistanceKm, nowMs = Date.now()) {
  const safeStats = stats || {};
  const distanceKm = Math.max(0,
    (Number(currentDistanceKm) || 0) - (Number(safeStats.startDistanceKm) || 0));
  const elapsedSeconds = Math.max(0,
    ((Number(nowMs) || Date.now()) - (Number(safeStats.startedAtMs) || Number(nowMs) || Date.now())) / 1000);
  const averageSpeedKmh = elapsedSeconds > 0 ? distanceKm / (elapsedSeconds / 3600) : 0;
  return {
    distanceKm,
    elapsedSeconds,
    averageSpeedKmh,
    maxSpeedKmh: Math.max(0, Number(safeStats.maxSpeedKmh) || 0),
    stopsMade: Math.max(0, Math.round(Number(safeStats.stopsMade) || 0)),
    destinationName: String(safeStats.destinationName || '')
  };
}

function hideFreeTripSummary() {
  freeTripSummaryOverlay.style.display = 'none';
}

function showFreeTripSummary(destinationName = '') {
  if (currentGameMode !== 'free' || !freeGps.tripStats || freeGps.tripStats.summaryShown) {
    return null;
  }
  freeGps.tripStats.summaryShown = true;
  if (destinationName) freeGps.tripStats.destinationName = String(destinationName);
  const summary = calculateFreeTripSummary(
    freeGps.tripStats, distanceCoveredKm, Date.now());
  const formatKm = (value) => `${value.toFixed(2).replace('.', ',')} km`;
  const formatSpeed = (value) => `${Math.round(value)} km/h`;
  document.getElementById('freeTripSummaryDestination').textContent =
    summary.destinationName ? `Você chegou: ${summary.destinationName}` : 'Destino alcançado';
  document.getElementById('freeTripSummaryDistance').textContent = formatKm(summary.distanceKm);
  document.getElementById('freeTripSummaryTime').textContent =
    formatFreeTripDuration(summary.elapsedSeconds);
  document.getElementById('freeTripSummaryAverage').textContent =
    formatSpeed(summary.averageSpeedKmh);
  document.getElementById('freeTripSummaryMax').textContent =
    formatSpeed(summary.maxSpeedKmh);
  document.getElementById('freeTripSummaryStops').textContent = String(summary.stopsMade);
  freeTripSummaryOverlay.style.display = 'flex';
  return summary;
}

document.getElementById('btnFreeTripSummaryContinue')?.addEventListener('click', hideFreeTripSummary);
document.getElementById('btnFreeTripSummaryExit')?.addEventListener('click', () => {
  hideFreeTripSummary();
  exitGame();
});

const freePeopleAnim = document.createElement('div');
freePeopleAnim.className = 'free-people-anim';
freePeopleAnim.id = 'freePeopleAnim';
document.body.appendChild(freePeopleAnim);
let freePeopleAnimTimer = null;

function freePassengerCapacityForType(type) {
  return type === 'rodoviaria' ? 42 : 72;
}

function freePassengerPointCount(totalMeters, type = 'metropolitana') {
  if (type === 'rodoviaria') {
    // Rodoviária: pontos estratégicos, um pouco mais em trajeto longo.
    return Math.max(3, Math.min(8, Math.round(totalMeters / 12000)));
  }
  // Municipal/metropolitana: muitos pontos possíveis no trajeto urbano,
  // mais ou menos um a cada 320 m (teto para não pesar no celular).
  return Math.max(10, Math.min(56, Math.round(totalMeters / 320)));
}

function freePassengerPointSpacingMeters(totalMeters, type = 'metropolitana') {
  return type === 'rodoviaria'
    ? Math.max(1500, totalMeters * 0.08)
    : 250;
}

// Parada intermediária (ponto P ou parada cadastrada): 5 s e arranca
// sozinho ao terminar a contagem. Os 60 s são só no ponto final/retorno.
const FREE_STOP_DWELL_SECONDS = 5;
const FREE_FINAL_DWELL_SECONDS = 60;
function freeStopDwellSecondsFor(type = 'metropolitana', strategic = false) {
  void type; void strategic;
  return FREE_STOP_DWELL_SECONDS;
}

function freeInitialPassengersOnboard(capacity, type = 'metropolitana', rand = Math.random) {
  const cap = Math.max(0, capacity || 0);
  if (!cap) return 0;
  const fraction = type === 'rodoviaria'
    ? 0.35 + rand() * 0.3
    : 0.22 + rand() * 0.28;
  return Math.max(1, Math.min(cap, Math.round(cap * fraction)));
}

function freeWaitingPassengersAt(fraction, type = 'metropolitana', weight = 0, rand = Math.random) {
  const f = Math.max(0, Math.min(1, fraction || 0));
  // Muita gente esperando no começo, pouca perto da chegada.
  const base = type === 'rodoviaria'
    ? 14 - f * 9
    : 16 - f * 12;
  const busyBonus = weight >= 94 ? 4 : weight >= 84 ? 2 : 0;
  return Math.max(0, Math.round(base + busyBonus + (rand() * 8 - 3)));
}

// Troca de passageiros conforme o trecho: enche no início, esvazia no fim.
function exchangeFreePassengers(state, rand = Math.random) {
  const capacity = Math.max(0, state.capacity || 0);
  const onboardBefore = Math.max(0, Math.min(capacity, state.onboard || 0));
  const waiting = Math.max(0, state.waiting || 0);
  const fraction = Math.max(0, Math.min(1, state.fraction || 0));
  if (state.isDestination) {
    return { onboard: 0, boarded: 0, alighted: onboardBefore, leftBehind: waiting, full: false };
  }
  const alightRate = Math.max(0.03, Math.min(0.9,
    0.04 + fraction * fraction * 0.78 + rand() * 0.14));
  const alighted = Math.min(onboardBefore, Math.round(onboardBefore * alightRate));
  const afterAlight = onboardBefore - alighted;
  const boardRate = Math.max(0.2, Math.min(1,
    1.05 - fraction * 0.72 + (rand() * 0.16 - 0.08)));
  const wantsBoard = Math.round(waiting * boardRate);
  const boarded = Math.min(wantsBoard, Math.max(0, capacity - afterAlight));
  const onboard = afterAlight + boarded;
  return {
    onboard,
    boarded,
    alighted,
    leftBehind: Math.max(0, waiting - boarded),
    full: onboard >= capacity
  };
}

// Lugar movimentado tem prioridade máxima e nunca é o ponto pulado
// do ritmo "para 2, solta 1" quando dá para evitar.
function freePassengerPointIsPriority(point) {
  return Boolean(point && (point.strategic || (point.busyWeight || 0) >= 72));
}

// Ritmo pedido pelo Fagner: para em 2 pontos seguidos, solta/pula o
// próximo, repetindo. Se o ponto da vez de pular for movimentado
// (centro, escola, hospital, faculdade, parque, igreja...), ele para
// mesmo assim e o pulo passa para o próximo ponto comum.
function assignFreePassengerStopPattern(points) {
  const sorted = [...(points || [])].sort((a, b) => a.routeMeters - b.routeMeters);
  let stopsSinceSkip = 0;
  for (const point of sorted) {
    if (stopsSinceSkip >= 2 && !freePassengerPointIsPriority(point)) {
      point.mandatoryStop = false;
      point.skipStop = true;
      stopsSinceSkip = 0;
    } else {
      point.mandatoryStop = true;
      point.skipStop = false;
      stopsSinceSkip++;
    }
  }
  return sorted;
}

// Trecho urbano ou estrada simples? Geometria com muitas esquinas/
// vértices indica rua de cidade; reta longa e vazia indica estrada.
// Nome/ref de rodovia (MG-xxx, BR-xxx, Rodovia...) reforça estrada.
function freeRouteUrbanScoreAt(coords, cumulative, routeMeters) {
  if (!Array.isArray(coords) || !Array.isArray(cumulative)) return 99;
  let vertices = 0;
  let turns = 0;
  for (let i = 1; i < coords.length - 1; i++) {
    if (Math.abs(cumulative[i] - routeMeters) > 500) continue;
    vertices++;
    const b1 = calculateBearing(coords[i - 1], coords[i]);
    const b2 = calculateBearing(coords[i], coords[i + 1]);
    if (Math.abs(normalizeSignedAngle(b2 - b1)) >= 18) turns++;
  }
  return vertices + turns * 3;
}

function freeRouteStepAt(steps, routeMeters) {
  if (!Array.isArray(steps)) return null;
  let acc = 0;
  for (const step of steps) {
    const len = Number(step && step.distance) || 0;
    if (routeMeters <= acc + len) return step;
    acc += len;
  }
  return steps[steps.length - 1] || null;
}

function freeRouteIsSimpleHighwayAt(coords, cumulative, routeMeters, steps = null) {
  const step = freeRouteStepAt(steps, routeMeters);
  const roadName = step ? `${step.ref || ''} ${step.name || ''}` : '';
  const namedHighway = /\b(MG|BR)[- ]?\d+\b|rodovia|estrada/i.test(roadName);
  const urbanScore = freeRouteUrbanScoreAt(coords, cumulative, routeMeters);
  // Estrada simples de MG: rodovia nomeada sem cara de cidade, ou reta
  // longa e vazia. Avenida urbana movimentada continua valendo.
  if (namedHighway && urbanScore < 14) return true;
  return urbanScore < 5;
}

// Reserva sem lugares do mapa: prefere trechos longos e retos do trajeto
// (avenidas e vias principais costumam aparecer assim na geometria da
// rota), completando com posições aleatórias espaçadas se precisar.
function generateFreePassengerPoints(totalMeters, rand = Math.random,
    coords = null, cumulative = null, type = 'metropolitana', steps = null) {
  // Modo Livre sem passageiros.
  return [];
  // Sem ponto P perto da origem: em rota curta, 6% do trajeto caía logo
  // na saída do terminal e a espera de 60 s disparava de imediato.
  if (!Number.isFinite(totalMeters) ||
      totalMeters < FREE_GPS_PASSENGER_MIN_ROUTE_METERS + 450) return [];
  const count = freePassengerPointCount(totalMeters, type);
  const minMeters = FREE_GPS_PASSENGER_MIN_ROUTE_METERS;
  const maxMeters = Math.max(minMeters, totalMeters - 200);
  const spacing = freePassengerPointSpacingMeters(totalMeters, type);
  const chosenMeters = [];
  const fits = (meters) => meters >= minMeters && meters <= maxMeters &&
    chosenMeters.every(other => Math.abs(other - meters) >= spacing);

  if (Array.isArray(coords) && Array.isArray(cumulative) &&
      coords.length === cumulative.length && coords.length > 2) {
    const candidates = [];
    for (let i = 1; i < coords.length; i++) {
      const segLen = cumulative[i] - cumulative[i - 1];
      if (segLen < 60) continue;
      let turnPenalty = 0;
      if (i > 1 && i < coords.length - 1) {
        const b1 = calculateBearing(coords[i - 1], coords[i]);
        const b2 = calculateBearing(coords[i], coords[i + 1]);
        turnPenalty = Math.abs(normalizeSignedAngle(b2 - b1));
      }
      const routeMeters = (cumulative[i - 1] + cumulative[i]) / 2;
      // Estrada simples sem movimento não ganha ponto obrigatório:
      // reserva só nasce em trecho com cara de cidade/avenida urbana.
      if (type !== 'rodoviaria' &&
          freeRouteIsSimpleHighwayAt(coords, cumulative, routeMeters, steps)) continue;
      candidates.push({
        routeMeters,
        score: freeRouteUrbanScoreAt(coords, cumulative, routeMeters) * 12 +
          Math.min(segLen, 220) - turnPenalty + rand() * 60
      });
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const cand of candidates) {
      if (chosenMeters.length >= count) break;
      if (fits(cand.routeMeters)) chosenMeters.push(cand.routeMeters);
    }
  }

  let guard = 0;
  while (chosenMeters.length < count && guard < 2500) {
    guard++;
    const meters = minMeters + rand() * Math.max(0, maxMeters - minMeters);
    if (!fits(meters)) continue;
    // Sem geometria para julgar, mantém a reserva; com geometria,
    // nunca inventa ponto em estrada simples vazia.
    if (type !== 'rodoviaria' && Array.isArray(coords) &&
        freeRouteIsSimpleHighwayAt(coords, cumulative, meters, steps)) continue;
    chosenMeters.push(meters);
  }
  chosenMeters.sort((a, b) => a - b);
  return assignFreePassengerStopPattern(chosenMeters.map((routeMeters, idx) => {
    const fraction = routeMeters / totalMeters;
    const strategic = type === 'rodoviaria';
    return {
      id: idx + 1,
      fraction,
      routeMeters,
      waiting: freeWaitingPassengersAt(fraction, type, strategic ? 90 : 0, rand),
      served: false,
      name: strategic ? 'Ponto estratégico' : null,
      placeType: strategic ? 'Estratégico' : null,
      strategic,
      busyWeight: strategic ? 90 : 0,
      dwellSeconds: freeStopDwellSecondsFor(type, strategic),
      warnedApproach: false
    };
  }));
}

// Lugares movimentados reais perto do trajeto (avenidas/comércio,
// hospital, empresas, escola/faculdade, terminal, prefeitura, igreja):
// uma consulta leve ao Overpass/OpenStreetMap por viagem. Se falhar,
// ficam os pontos de reserva em trechos principais, sem travar a rota.
function freeBusyPlaceInfo(tags) {
  if (!tags) return null;
  const amenity = tags.amenity || '';
  if (amenity === 'hospital' || amenity === 'clinic' || tags.building === 'hospital') {
    return { label: 'Hospital', weight: 100 };
  }
  if (amenity === 'bus_station' || tags.public_transport === 'station' ||
      tags.railway === 'station') {
    return { label: 'Terminal', weight: 96 };
  }
  if (tags.shop === 'mall' || tags.shop === 'department_store') {
    return { label: 'Centro comercial', weight: 94 };
  }
  if (amenity === 'marketplace' || tags.shop === 'supermarket' ||
      tags.building === 'retail' || tags.building === 'commercial') {
    return { label: 'Centro comercial', weight: 90 };
  }
  if (amenity === 'university' || amenity === 'college' ||
      tags.building === 'university') {
    return { label: 'Faculdade', weight: 92 };
  }
  if (amenity === 'school' || tags.building === 'school') {
    return { label: 'Escola', weight: 88 };
  }
  if (tags.leisure === 'park' || tags.leisure === 'garden' ||
      tags.leisure === 'playground') {
    return { label: 'Parque', weight: 78 };
  }
  if (tags.office || tags.building === 'office') {
    return { label: 'Empresa', weight: 82 };
  }
  if (amenity === 'townhall') return { label: 'Prefeitura', weight: 80 };
  if (amenity === 'place_of_worship') return { label: 'Igreja', weight: 80 };
  return null;
}

function parseOverpassBusyPlaces(data) {
  const places = [];
  const seen = new Set();
  const elements = data && Array.isArray(data.elements) ? data.elements : [];
  for (const el of elements) {
    const info = freeBusyPlaceInfo(el && el.tags);
    if (!info) continue;
    const lat = Number(el.lat ?? (el.center && el.center.lat));
    const lng = Number(el.lon ?? (el.center && el.center.lon));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const name = String((el.tags && (el.tags.name || el.tags['name:pt'])) || info.label).trim();
    const key = `${name.toLowerCase()}|${lat.toFixed(4)}|${lng.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({ name, label: info.label, weight: info.weight, coords: [lng, lat] });
  }
  return places;
}

function sampleFreeRouteCoords(coords, cumulative, totalMeters, maxSamples = 36) {
  if (!Array.isArray(coords) || coords.length < 2) return [];
  const samples = [];
  const spacing = Math.max(450, totalMeters / Math.max(1, maxSamples - 1));
  let seg = 1;
  for (let at = 0; at <= totalMeters && samples.length < maxSamples; at += spacing) {
    while (seg < cumulative.length - 1 && cumulative[seg] < at) seg++;
    const segLen = cumulative[seg] - cumulative[seg - 1];
    const t = segLen > 0 ? Math.max(0, Math.min(1, (at - cumulative[seg - 1]) / segLen)) : 0;
    samples.push([
      coords[seg - 1][0] + (coords[seg][0] - coords[seg - 1][0]) * t,
      coords[seg - 1][1] + (coords[seg][1] - coords[seg - 1][1]) * t
    ]);
  }
  if (samples.length < maxSamples) samples.push(coords[coords.length - 1]);
  return samples;
}

function buildOverpassBusyPlacesQuery(coords, cumulative, totalMeters) {
  const samples = sampleFreeRouteCoords(coords, cumulative, totalMeters);
  if (!samples.length) return '';
  const sampleSpacing = totalMeters / Math.max(1, samples.length - 1);
  const radius = Math.round(Math.max(300, Math.min(800, sampleSpacing * 0.6)));
  const around = `around:${radius},${samples.map(c => `${c[1]},${c[0]}`).join(',')}`;
  return `[out:json][timeout:10];(` +
    `nwr["amenity"~"^(hospital|clinic|bus_station|marketplace|school|university|college|place_of_worship|townhall)$"](${around});` +
    `nwr["leisure"~"^(park|garden|playground)$"](${around});` +
    `nwr["shop"~"^(mall|department_store|supermarket)$"](${around});` +
    `nwr["office"](${around});` +
    `nwr["building"~"^(office|commercial|retail|hospital|school|university)$"](${around});` +
    `nwr["public_transport"="station"](${around});` +
    `nwr["railway"="station"](${around});` +
    `);out center 260;`;
}

async function fetchOverpassBusyPlaces(coords, cumulative, totalMeters) {
  const query = buildOverpassBusyPlacesQuery(coords, cumulative, totalMeters);
  if (!query) return [];
  // Mesma rota/lugares não são reconsultados: cache de 7 dias no aparelho.
  return cachedEconomyFetchJson(
    economyCacheKey('overpass', query), 7 * 24 * 60 * 60 * 1000, async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
      try {
        const res = await fetch('https://overpass-api.de/api/interpreter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: new URLSearchParams({ data: query }).toString(),
          signal: controller ? controller.signal : undefined
        });
        if (!res.ok) throw new Error(`Overpass ${res.status}`);
        return parseOverpassBusyPlaces(await res.json());
      } finally {
        if (timer) clearTimeout(timer);
      }
    });
}

function chooseFreePassengerPointsFromPlaces(places, coords, cumulative,
    totalMeters, rand = Math.random, type = 'metropolitana') {
  if (!Array.isArray(places) || !places.length ||
      !Number.isFinite(totalMeters) ||
      totalMeters < FREE_GPS_PASSENGER_MIN_ROUTE_METERS + 450) return [];
  const count = freePassengerPointCount(totalMeters, type);
  const spacing = freePassengerPointSpacingMeters(totalMeters, type);
  const candidates = [];
  for (const place of places) {
    // Rodoviária só para em ponto estratégico: terminal, hospital, centro.
    if (type === 'rodoviaria' && place.weight < 90) continue;
    const closest = closestOnFreeGpsRoute(
      place.coords[0], place.coords[1], coords, cumulative, 0);
    if (!closest || closest.distanceMeters > 400) continue;
    if (closest.progressMeters < FREE_GPS_PASSENGER_MIN_ROUTE_METERS ||
        closest.progressMeters > totalMeters - 200) continue;
    candidates.push({
      ...place,
      routeMeters: closest.progressMeters,
      distanceMeters: closest.distanceMeters,
      score: place.weight - closest.distanceMeters * 0.08 + rand() * 5
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen = [];
  for (const cand of candidates) {
    if (chosen.length >= count) break;
    if (chosen.some(other => Math.abs(other.routeMeters - cand.routeMeters) < spacing)) continue;
    const fraction = cand.routeMeters / totalMeters;
    const strategic = type === 'rodoviaria' || cand.weight >= 90;
    chosen.push({
      id: 0,
      fraction,
      routeMeters: cand.routeMeters,
      waiting: freeWaitingPassengersAt(fraction, type, cand.weight, rand),
      served: false,
      name: cand.name,
      placeType: cand.label,
      strategic,
      busyWeight: cand.weight,
      dwellSeconds: freeStopDwellSecondsFor(type, strategic),
      warnedApproach: false
    });
  }
  // Completa com trechos principais se houver poucos lugares cadastrados.
  if (chosen.length < count) {
    const reserve = generateFreePassengerPoints(totalMeters, rand, coords, cumulative, type);
    for (const point of reserve) {
      if (chosen.length >= count) break;
      if (chosen.some(other => Math.abs(other.routeMeters - point.routeMeters) < spacing)) continue;
      chosen.push(point);
    }
  }
  chosen.sort((a, b) => a.routeMeters - b.routeMeters);
  assignFreePassengerStopPattern(chosen);
  chosen.forEach((point, idx) => { point.id = idx + 1; });
  return chosen;
}

async function enrichFreePassengerPoints(requestId, coords, cumulative, totalMeters) {
  // Modo Livre sem passageiros: nenhuma consulta de pontos P.
  return;
  try {
    const places = await fetchOverpassBusyPlaces(coords, cumulative, totalMeters);
    if (requestId !== freeGps.passengerPointsRequestId || !freeGps.active) return;
    const chosen = chooseFreePassengerPointsFromPlaces(
      places, coords, cumulative, totalMeters, Math.random, freeGps.passengerType);
    if (!chosen.some(point => point.name)) return; // reserva já está valendo
    // Os pontos de reserva já apareceram na saída: não somem nem piscam.
    // Perto de um lugar movimentado, o ponto visível só ganha nome/tipo;
    // estratégico que faltar entra como marcador novo, sem redesenhar os demais.
    const spacing = freePassengerPointSpacingMeters(totalMeters, freeGps.passengerType);
    for (const candidate of chosen) {
      const existing = freeGps.passengerPoints.find(point =>
        Math.abs(point.routeMeters - candidate.routeMeters) < Math.min(300, spacing));
      if (existing) {
        if (!existing.served && candidate.name) {
          existing.name = candidate.name;
          existing.placeType = candidate.placeType;
          existing.strategic = candidate.strategic;
          existing.busyWeight = Math.max(existing.busyWeight || 0, candidate.busyWeight || 0);
          existing.dwellSeconds = candidate.dwellSeconds;
          existing.waiting = Math.max(existing.waiting, candidate.waiting);
          if (existing._markerEl) {
            existing._markerEl.innerHTML = `P<small>${existing.waiting}</small>`;
            existing._markerEl.title =
              `P — ${existing.name} • ${existing.waiting} passageiros aguardando`;
          }
        }
        continue;
      }
      if (candidate.routeMeters <= freeGps.progressMeters + 200) continue;
      if (freeGps.passengerPoints.length >=
          freePassengerPointCount(totalMeters, freeGps.passengerType)) continue;
      freeGps.passengerPoints.push(candidate);
      if (map && typeof createFreePassengerPointMarker === 'function') {
        const marker = createFreePassengerPointMarker(candidate);
        if (marker) freeGps.markers.push(marker);
      }
    }
    freeGps.passengerPoints.sort((a, b) => a.routeMeters - b.routeMeters);
    // Lugares movimentados que entraram agora não podem virar o ponto
    // pulado: refaz o ritmo para-para-pula com as prioridades novas.
    assignFreePassengerStopPattern(
      freeGps.passengerPoints.filter(point => !point.served));
    freeGps.passengerPoints.forEach((point, idx) => { point.id = idx + 1; });
    if (map && typeof drawFreeGpsRoute === 'function') drawFreeGpsRoute();
  } catch (err) {
    // Overpass fora do ar/limite: ficam os pontos de reserva, sem travar.
    console.warn('[gps livre] Lugares movimentados indisponíveis:', err);
  }
}

function boardFreePassengers(onboard, waiting, capacity) {
  const safeOnboard = Math.max(0, Math.min(capacity, onboard || 0));
  const safeWaiting = Math.max(0, waiting || 0);
  const boarded = Math.min(safeWaiting, Math.max(0, capacity - safeOnboard));
  return {
    onboard: safeOnboard + boarded,
    boarded,
    remainingWaiting: safeWaiting - boarded,
    full: safeOnboard + boarded >= capacity
  };
}

function alightFreePassengers(onboard, isDestination, rand = Math.random) {
  const safe = Math.max(0, onboard || 0);
  if (isDestination) return { onboard: 0, alighted: safe };
  if (safe === 0) return { onboard: 0, alighted: 0 };
  const alighted = Math.max(1, Math.round(safe * (0.2 + rand() * 0.4)));
  return { onboard: Math.max(0, safe - alighted), alighted: Math.min(safe, alighted) };
}

function updateFreePassengerHud() {
  // Modo Livre sem passageiros: painel de contagem não aparece.
  freePassengerHud.style.display = 'none';
  freePassengerHud.textContent = '';
}

function animateFreePeople(count, entering) {
  // Modo Livre sem passageiros: nenhuma animação de embarque/desembarque.
  return;
  const shown = Math.min(8, count);
  freePeopleAnim.innerHTML = Array.from({ length: shown }, () =>
    `<span class="free-person${entering ? '' : ' out'}">🧍</span>`).join('');
  freePeopleAnim.style.display = 'flex';
  if (freePeopleAnimTimer) clearTimeout(freePeopleAnimTimer);
  freePeopleAnimTimer = setTimeout(() => {
    freePeopleAnim.style.display = 'none';
    freePeopleAnim.innerHTML = '';
  }, 5200);
}

// Parada intermediária e retorno: depois da contagem, só sai quando
// ele acelerar. Ponto final: 60 s e libera o botão de retorno, sem
// arrancar sozinho. Freio manual segura em qualquer caso.
function createFreeStopDwell(name, waypointIndex = null, pointId = null,
    dwellSeconds = FREE_STOP_DWELL_SECONDS, options = {}) {
  const seconds = Math.max(1, dwellSeconds || FREE_STOP_DWELL_SECONDS);
  return {
    name, waypointIndex, pointId,
    remainingSeconds: seconds,
    totalSeconds: seconds,
    autoDepart: options.autoDepart !== false,
    isFinal: Boolean(options.isFinal),
    waitingAccelerate: false,
    accelerateReleased: false,
    manualHold: false
  };
}

function tickFreeStopDwellState(dwell, deltaTime, acceleratePressed, brakePressed = false) {
  if (!dwell) return { locked: false, finished: false };
  if (dwell.remainingSeconds > 0) {
    dwell.remainingSeconds = Math.max(0, dwell.remainingSeconds - deltaTime);
    if (dwell.remainingSeconds > 0) return { locked: true, finished: false };
  }
  // Contagem terminou.
  if (brakePressed) {
    // Freio manual dele manda: segura até soltar.
    dwell.manualHold = true;
    return { locked: true, finished: false };
  }
  if (dwell.isFinal) {
    // Destino: encerra a espera para liberar o retorno, mas o ônibus
    // continua parado aguardando comando (retorno ou acelerar).
    return { locked: false, finished: true, autoDepart: false };
  }
  dwell.waitingAccelerate = true;
  // Acelerou depois da parada: sai de imediato, mesmo se já vinha
  // segurando o acelerador durante a contagem. Nada de ficar preso
  // parado esperando soltar e apertar de novo.
  if (acceleratePressed) {
    dwell.accelerateReleased = true;
    return { locked: false, finished: true };
  }
  return { locked: true, finished: false };
}

// Chegada de verdade numa parada/destino: já andou o mínimo da viagem,
// veio de fora do raio (aproximação real), está perto/no ponto do trajeto
// e em velocidade baixa (a aproximação automática freia antes). Sem isso,
// waypoint perto da origem ou projeção no trajeto disparava na saída.
function shouldTriggerFreeWaypointArrival(state) {
  if (!state || state.dwellActive) return false;
  if ((state.traveledMeters || 0) < FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) return false;
  if (!state.wasOutside) return false;
  if (Math.abs(state.speedKmh || 0) > 25) return false;
  const nearPoint = (state.distanceToWaypointMeters ?? Infinity) <
    FREE_GPS_WAYPOINT_ARRIVAL_RADIUS_METERS;
  const passedPoint = (state.progressMeters || 0) >= (state.routeMeters || 0) - 20 &&
    (state.distanceToRouteMeters ?? Infinity) <= FREE_GPS_OFF_ROUTE_METERS;
  return nearPoint || passedPoint;
}

function shouldTriggerFreePassengerPoint(state) {
  if (!state || state.dwellActive) return false;
  if ((state.traveledMeters || 0) < FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) return false;
  if ((state.pointRouteMeters || 0) < FREE_GPS_PASSENGER_MIN_ROUTE_METERS) return false;
  if (Math.abs(state.speedKmh || 0) >= 3) return false;
  if ((state.distanceToRouteMeters ?? Infinity) > FREE_GPS_OFF_ROUTE_METERS) return false;
  return Math.abs((state.pointRouteMeters || 0) - (state.progressMeters || 0)) < 55;
}

// Teto duro da chegada: ponto final reduz só no último quilômetro;
// parada intermediária, só na frenagem curta de encostar.
function freeGpsStopApproachCapKmh(remainingMeters, isStop = false) {
  const arrival = freeArrivalRampCapsKmh(remainingMeters, isStop);
  return arrival ? arrival.capKmh : null;
}

function updateFreeStopDwellBanner() {
  const dwell = freeGps.dwell;
  if (!dwell || currentGameMode !== 'free') {
    freeStopDwellBanner.style.display = 'none';
    return;
  }
  freeStopDwellBanner.style.display = 'block';
  freeStopDwellBanner.textContent = dwell.manualHold && dwell.remainingSeconds <= 0
    ? `🚏 ${dwell.name} — segurando no freio. Solte e acelere para sair`
    : dwell.waitingAccelerate
      ? `🚏 ${dwell.name} — parada concluída. Aperte ▲ para sair`
      : `🚏 Parada: ${dwell.name} — aguardando… ${Math.ceil(dwell.remainingSeconds)}s`;
}


function buildOsrmUrl(points) {
  const coordsPart = points.map(p => `${p[0]},${p[1]}`).join(';');
  return `https://router.project-osrm.org/route/v1/driving/${coordsPart}?overview=full&geometries=geojson&steps=true`;
}

function parseOsrmRoute(data) {
  if (!data || data.code !== 'Ok' || !Array.isArray(data.routes) || !data.routes[0]) return null;
  const route = data.routes[0];
  const coords = route.geometry && Array.isArray(route.geometry.coordinates)
    ? route.geometry.coordinates.filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
    : [];
  if (coords.length < 2) return null;
  const legDistances = Array.isArray(route.legs) ? route.legs.map(l => Number(l.distance) || 0) : [];
  const steps = [];
  if (Array.isArray(route.legs)) {
    for (const leg of route.legs) {
      if (Array.isArray(leg.steps)) steps.push(...leg.steps);
    }
  }
  return { coords, distanceMeters: Number(route.distance) || 0, legDistances, steps };
}

function cumulativeDistancesMeters(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + getMetersBetween(coords[i - 1], coords[i]));
  }
  return cum;
}

// Ponto mais próximo da rota (projeção no segmento, em metros locais).
function closestOnFreeGpsRoute(lng, lat, coords, cumulative, hintSegIndex = 0) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const cosLat = Math.max(0.1, Math.cos(lat * Math.PI / 180));
  const toXY = (c) => [(c[0] - lng) * 111320 * cosLat, (c[1] - lat) * 111320];
  const scan = (from, to) => {
    let best = null;
    for (let i = Math.max(0, from); i < Math.min(coords.length - 1, to); i++) {
      const a = toXY(coords[i]);
      const b = toXY(coords[i + 1]);
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const lenSq = abx * abx + aby * aby;
      const t = lenSq > 0 ? Math.max(0, Math.min(1, -(a[0] * abx + a[1] * aby) / lenSq)) : 0;
      const px = a[0] + abx * t;
      const py = a[1] + aby * t;
      const dist = Math.hypot(px, py);
      if (!best || dist < best.distanceMeters) {
        const segLen = cumulative[i + 1] - cumulative[i];
        best = {
          segIndex: i,
          distanceMeters: dist,
          progressMeters: cumulative[i] + segLen * t,
          coord: [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
                  coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t]
        };
      }
    }
    return best;
  };
  let best = scan(hintSegIndex - 250, hintSegIndex + 250);
  if (!best || best.distanceMeters > 250) {
    const full = scan(0, coords.length - 1);
    if (full && (!best || full.distanceMeters < best.distanceMeters)) best = full;
  }
  return best;
}

// Próxima curva no trajeto a partir do progresso atual.
function nextTurnOnFreeGpsRoute(coords, cumulative, progressMeters, lookaheadMeters = 350) {
  // Começa perto do progresso atual (busca binária), sem varrer a rota
  // inteira a cada quadro: mesmo resultado, menos bateria.
  let lo = 1;
  let hi = coords.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= progressMeters + 5) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < coords.length - 1; i++) {
    if (cumulative[i] <= progressMeters + 5) continue;
    const distToCorner = cumulative[i] - progressMeters;
    if (distToCorner > lookaheadMeters) break;
    const segBefore = cumulative[i] - cumulative[i - 1];
    const segAfter = cumulative[i + 1] - cumulative[i];
    if (segBefore < 8 || segAfter < 8) continue;
    const b1 = calculateBearing(coords[i - 1], coords[i]);
    const b2 = calculateBearing(coords[i], coords[i + 1]);
    const delta = normalizeSignedAngle(b2 - b1);
    if (Math.abs(delta) >= 25) {
      return { distanceMeters: distToCorner, turnDelta: delta, isRight: delta > 0 };
    }
  }
  return null;
}

function freeGpsInstructionText(turn) {
  if (!turn) return { icon: '⬆', action: 'Siga em frente' };
  return turn.isRight
    ? { icon: '↱', action: 'Vire à direita' }
    : { icon: '↰', action: 'Vire à esquerda' };
}

// Aviso com antecedência: prepara a ~150 m e reforça a ~50 m da virada.
// Em reta longa, confirma "siga em frente" em janelas periódicas, sem
// transformar o HUD em uma sequência de alertas.
const FREE_GPS_TURN_ADVANCE_METERS = 150;
const FREE_GPS_TURN_URGENT_METERS = 50;
const FREE_GPS_STRAIGHT_CONFIRM_EVERY_METERS = 500;
const FREE_GPS_STRAIGHT_CONFIRM_WINDOW_METERS = 150;

function freeGpsAdvanceGuidance(turn, progressMeters = 0) {
  const instruction = freeGpsInstructionText(turn);
  if (turn && Number.isFinite(turn.distanceMeters)) {
    const distanceMeters = Math.max(0, turn.distanceMeters);
    if (distanceMeters <= FREE_GPS_TURN_URGENT_METERS) {
      return {
        ...instruction,
        stage: 'urgent',
        distanceMeters,
        showAdvanceArrow: true,
        straightConfirm: false
      };
    }
    if (distanceMeters <= FREE_GPS_TURN_ADVANCE_METERS) {
      return {
        ...instruction,
        stage: 'advance',
        distanceMeters,
        showAdvanceArrow: true,
        straightConfirm: false
      };
    }
    return {
      icon: '⬆',
      action: 'Siga em frente',
      stage: 'early',
      distanceMeters,
      showAdvanceArrow: false,
      straightConfirm: false,
      upcomingAction: instruction.action
    };
  }

  const safeProgress = Number.isFinite(progressMeters) ? Math.max(0, progressMeters) : 0;
  const straightConfirm =
    (safeProgress % FREE_GPS_STRAIGHT_CONFIRM_EVERY_METERS) <
      FREE_GPS_STRAIGHT_CONFIRM_WINDOW_METERS;
  return {
    ...instruction,
    stage: 'straight',
    distanceMeters: null,
    showAdvanceArrow: false,
    straightConfirm
  };
}

function formatGpsDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 950) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

// No máximo 2 engarrafamentos por trajeto, bem espaçados (nunca em
// sequência) e só em avenida movimentada: trecho urbano principal,
// com cara de cidade e movimento por perto. Estrada simples e rua
// quieta não ganham engarrafamento; se o trajeto não tiver avenida
// movimentada suficiente, fica 1 ou nenhum. Cada um com teto de
// 15–25 km/h, como antes.
function freeGpsJamCandidateScore(coords, cumulative, routeMeters, steps) {
  if (freeRouteIsSimpleHighwayAt(coords, cumulative, routeMeters, steps)) return -1;
  const urbanScore = freeRouteUrbanScoreAt(coords, cumulative, routeMeters);
  const step = freeRouteStepAt(steps, routeMeters);
  const roadName = step ? `${step.ref || ''} ${step.name || ''}` : '';
  const namedAvenue = /\b(av\.?|avenida)\b/i.test(roadName);
  // Avenida movimentada: nome de avenida em trecho urbano, ou trecho
  // urbano bem denso (muitas esquinas/ruas por perto = movimento).
  if (urbanScore < 14) return -1;
  if (!namedAvenue && urbanScore < 24) return -1;
  return urbanScore + (namedAvenue ? 30 : 0);
}

function generateFreeGpsJams(totalMeters, rand = Math.random,
    coords = null, cumulative = null, steps = null) {
  if (!Number.isFinite(totalMeters) || totalMeters < 1500) return [];
  // Sem a geometria do trajeto não dá para saber onde é avenida
  // movimentada: melhor nenhum engarrafamento do que um em rua quieta.
  if (!Array.isArray(coords) || !Array.isArray(cumulative) ||
      coords.length !== cumulative.length || coords.length < 3) return [];
  // Longe da origem e do destino, e os dois bem longe um do outro:
  // distância mínima grande entre os centros, nunca em sequência.
  const minCenter = Math.max(600, totalMeters * 0.15);
  const maxCenter = Math.min(totalMeters - 600, totalMeters * 0.85);
  if (maxCenter <= minCenter) return [];
  const minSeparation = Math.max(2500, totalMeters * 0.35);
  const candidates = [];
  let nextSample = minCenter;
  for (let i = 1; i < coords.length; i++) {
    if (cumulative[i] < nextSample) continue;
    const routeMeters = Math.min(cumulative[i], maxCenter);
    nextSample = routeMeters + 250;
    if (routeMeters < minCenter) continue;
    const score = freeGpsJamCandidateScore(coords, cumulative, routeMeters, steps);
    if (score >= 0) candidates.push({ routeMeters, score: score + rand() * 20 });
    if (routeMeters >= maxCenter) break;
  }
  candidates.sort((a, b) => b.score - a.score);
  const centers = [];
  for (const cand of candidates) {
    if (centers.length >= FREE_GPS_JAM_COUNT) break;
    if (centers.every(other => Math.abs(other - cand.routeMeters) >= minSeparation)) {
      centers.push(cand.routeMeters);
    }
  }
  centers.sort((a, b) => a - b);
  const jamLength = Math.min(700, Math.max(250, totalMeters * 0.02));
  return centers.map(center => ({
    fraction: center / totalMeters,
    startMeters: Math.max(0, center - jamLength / 2),
    endMeters: Math.min(totalMeters, center + jamLength / 2),
    capKmh: Math.round(15 + rand() * 10),
    warned: false
  }));
}

function freeGpsJamCapAt(progressMeters, jams) {
  for (const jam of jams || []) {
    if (progressMeters >= jam.startMeters && progressMeters <= jam.endMeters) {
      return jam.capKmh;
    }
  }
  return null;
}

function shouldRecalcFreeGps(distanceToRouteMeters, offRouteSeconds, nowMs, lastRecalcAtMs, recalculating,
    minIntervalMs = FREE_GPS_RECALC_MIN_INTERVAL_MS) {
  return distanceToRouteMeters > FREE_GPS_OFF_ROUTE_METERS &&
    offRouteSeconds >= FREE_GPS_OFF_ROUTE_SECONDS &&
    !recalculating &&
    (nowMs - lastRecalcAtMs) >= minIntervalMs;
}

// Próximo ponto/parada à frente, para avisar e reduzir com antecedência.
function nextFreeStopAhead(progressMeters, waypoints, nextWaypointIndex, passengerPoints) {
  const candidates = [];
  const wp = (waypoints || [])[nextWaypointIndex];
  if (wp && wp.isStop) {
    candidates.push({ kind: 'stop', name: wp.name, routeMeters: wp.routeMeters, ref: wp, mandatory: true });
  }
  // Modo Livre sem passageiros: só paradas escolhidas por ele na rota GPS.
  void passengerPoints;
  candidates.sort((a, b) => a.routeMeters - b.routeMeters);
  const next = candidates[0] || null;
  if (next) next.remainingMeters = Math.max(0, next.routeMeters - progressMeters);
  return next;
}

function freePointApproachCapKmh(remainingMeters) {
  if (!Number.isFinite(remainingMeters) || remainingMeters < 0 || remainingMeters > 220) return null;
  return Math.max(12, Math.min(45, 12 + remainingMeters * 0.16));
}

function freeStopAdvanceWarning(nextStop) {
  if (!nextStop || nextStop.remainingMeters > 220) return null;
  return {
    stage: nextStop.remainingMeters <= 70 ? 'urgent' : 'advance',
    text: `🚏 Parada à frente: ${nextStop.name} em ${formatGpsDistance(nextStop.remainingMeters)} — reduza`
  };
}


// Sugestões ao digitar os locais do Modo Livre (origem, paradas e destino):
// lista tocável do Nominatim; ao escolher, guarda as coordenadas EXATAS da
// opção para a rota parar naquele ponto, sem geocodificar de novo pelo texto.
const FREE_PLACE_SUGGEST_DEBOUNCE_MS = 400;
const FREE_PLACE_SUGGEST_MIN_CHARS = 3;

function buildFreePlaceSuggestUrl(query) {
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '5',
    countrycodes: 'br',
    'accept-language': 'pt-BR',
    addressdetails: '1',
    // Prioriza Minas Gerais/região sem excluir o resto do Brasil.
    viewbox: '-51.05,-14.23,-39.85,-22.92',
    bounded: '0',
    q: query
  });
  return `https://nominatim.openstreetmap.org/search?${params.toString()}`;
}

function parseFreePlaceSuggestions(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const item of data) {
    const lon = parseFloat(item && item.lon);
    const lat = parseFloat(item && item.lat);
    const name = String((item && item.display_name) || '').trim();
    if (!name || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    out.push({ name, coords: [lon, lat] });
    if (out.length >= 5) break;
  }
  return out;
}

function readFreePlaceEntry(input) {
  if (!input) return { name: '', coords: null };
  const name = input.value.trim();
  const sel = input._freePlaceSelection;
  // Coordenadas exatas só valem se o texto continua sendo o da opção escolhida.
  const coords = (sel && sel.name === name && Array.isArray(sel.coords)) ? sel.coords : null;
  return { name, coords };
}

function clearFreePlaceInput(input) {
  if (!input) return;
  input.value = '';
  input._freePlaceSelection = null;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.focus();
}

// ✕ de apagar para qualquer campo de preencher da tela inicial que não
// seja endereço com sugestões (ex.: prefixo do ônibus no modo linha).
// Limpa só o texto/coordenadas guardadas; nunca remove o campo.
function attachInitialFieldClear(input, label = 'campo') {
  if (!input || input.dataset.initialFieldClear === '1' ||
      input.dataset.freePlaceAutocomplete === '1' ||
      input.id === 'inputFreeSavedRouteName') return false;
  input.dataset.initialFieldClear = '1';
  const anchor = input.parentElement;
  if (anchor) anchor.classList.add('initial-field-anchor');
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'free-place-clear initial-field-clear';
  clearBtn.textContent = '✕';
  clearBtn.title = `Apagar ${label}`;
  clearBtn.setAttribute('aria-label', `Apagar ${label}`);
  const syncClearBtn = () => {
    clearBtn.classList.toggle('visible', Boolean(String(input.value || '').trim()));
  };
  input._syncInitialFieldClear = syncClearBtn;
  clearBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearFreePlaceInput(input);
    syncClearBtn();
  });
  input.addEventListener('input', syncClearBtn);
  input.addEventListener('change', syncClearBtn);
  input.addEventListener('focus', syncClearBtn);
  if (anchor) anchor.appendChild(clearBtn);
  syncClearBtn();
  return true;
}

function attachInitialFieldClearButtons(root = setupModal) {
  if (!root || !root.querySelectorAll) return 0;
  let attached = 0;
  root.querySelectorAll('input[type="text"], input:not([type])').forEach((input) => {
    const label = input.id === 'inputBusPrefixLine' ? 'prefixo do ônibus' : 'campo';
    if (attachInitialFieldClear(input, label)) attached++;
    if (typeof input._syncInitialFieldClear === 'function') {
      input._syncInitialFieldClear();
    }
  });
  return attached;
}

function attachFreePlaceAutocomplete(input) {
  if (!input || input.dataset.freePlaceAutocomplete === '1') return;
  input.dataset.freePlaceAutocomplete = '1';
  input.setAttribute('autocomplete', 'off');
  const anchor = input.parentElement;
  if (anchor) anchor.classList.add('free-place-anchor');
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'free-place-clear';
  clearBtn.textContent = '✕';
  clearBtn.title = 'Excluir endereço';
  clearBtn.setAttribute('aria-label', 'Excluir endereço');
  const syncClearBtn = () => clearBtn.classList.toggle('visible', Boolean(input.value.trim()));
  input._syncInitialFieldClear = syncClearBtn;
  clearBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearFreePlaceInput(input);
    syncClearBtn();
  });
  if (anchor) anchor.appendChild(clearBtn);
  syncClearBtn();
  const list = document.createElement('div');
  list.className = 'free-place-suggestions';
  list.style.display = 'none';
  if (anchor) anchor.appendChild(list);

  let debounceTimer = null;
  let requestSeq = 0;
  let abortController = null;

  const closeList = () => { list.style.display = 'none'; list.innerHTML = ''; };

  const choose = (suggestion) => {
    input.value = suggestion.name;
    syncClearBtn();
    input._freePlaceSelection = { name: suggestion.name, coords: suggestion.coords };
    requestSeq++;
    closeList();
  };

  input.addEventListener('input', () => {
    syncClearBtn();
    const sel = input._freePlaceSelection;
    if (sel && sel.name !== input.value.trim()) input._freePlaceSelection = null;
    const query = input.value.trim();
    requestSeq++;
    if (abortController) { try { abortController.abort(); } catch (e) {} }
    if (debounceTimer) clearTimeout(debounceTimer);
    if (query.length < FREE_PLACE_SUGGEST_MIN_CHARS) { closeList(); return; }
    const seq = requestSeq;
    debounceTimer = setTimeout(async () => {
      try {
        abortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const data = await cachedEconomyFetchJson(
          economyCacheKey('suggest', query), 7 * 24 * 60 * 60 * 1000, async () => {
            const res = await fetch(buildFreePlaceSuggestUrl(query),
              abortController ? { signal: abortController.signal } : undefined);
            return res.json();
          });
        if (seq !== requestSeq || input.value.trim() !== query) return; // resposta antiga
        const suggestions = parseFreePlaceSuggestions(data);
        list.innerHTML = '';
        if (suggestions.length === 0) { closeList(); return; }
        for (const suggestion of suggestions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'free-place-suggestion';
          const parts = suggestion.name.split(',').map(part => part.trim()).filter(Boolean);
          btn.textContent = `📍 ${parts[0] || suggestion.name}`;
          if (parts.length > 1) {
            const small = document.createElement('small');
            small.textContent = parts.slice(1).join(', ');
            btn.appendChild(small);
          }
          btn.addEventListener('pointerdown', (e) => { e.preventDefault(); choose(suggestion); });
          list.appendChild(btn);
        }
        list.style.display = 'block';
      } catch (err) {
        if (seq === requestSeq) closeList();
      }
    }, FREE_PLACE_SUGGEST_DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeList();
  });
  document.addEventListener('pointerdown', (e) => {
    if (e.target !== input && !list.contains(e.target)) closeList();
  });
}

async function resolveFreePlaceEntry(entry) {
  if (!entry || !entry.name) return null;
  if (Array.isArray(entry.coords)) return entry.coords; // ponto exato escolhido
  return geocodeFreeGpsPlace(entry.name); // texto sem escolha: como antes
}

async function geocodeFreeGpsPlace(query) {
  // Mesmo viés Brasil/MG das sugestões: sem isso, endereço ambíguo
  // ("Rua Alberto Ferreira, Nossa Senhora de Fátima") podia cair em
  // outra cidade, longe do terminal de onde ele saiu.
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'br',
    'accept-language': 'pt-BR',
    viewbox: '-51.05,-14.23,-39.85,-22.92',
    bounded: '0',
    q: query
  });
  const data = await cachedEconomyFetchJson(
    economyCacheKey('geocode', query), 30 * 24 * 60 * 60 * 1000, async () => {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
      return res.json();
    });
  if (Array.isArray(data) && data.length > 0) {
    const lon = parseFloat(data[0].lon);
    const lat = parseFloat(data[0].lat);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat];
  }
  return null;
}

async function fetchFreeGpsRoute(points) {
  const key = economyCacheKey('osrm', points
    .map(point => `${Number(point[0]).toFixed(5)},${Number(point[1]).toFixed(5)}`).join(';'));
  const data = await cachedEconomyFetchJson(key, 7 * 24 * 60 * 60 * 1000, async () => {
    const res = await fetch(buildOsrmUrl(points));
    return res.json();
  });
  return parseOsrmRoute(data);
}

function applyFreeGpsRoute(route, waypoints, options = {}) {
  freeGps.coords = route.coords;
  freeGps.cumulativeMeters = cumulativeDistancesMeters(route.coords);
  freeGps.totalMeters = freeGps.cumulativeMeters[freeGps.cumulativeMeters.length - 1];
  freeGps.steps = route.steps;
  // Posição de cada parada/destino ao longo do trajeto: soma das
  // distâncias das pernas do OSRM (perna i termina no ponto i+1).
  let acc = 0;
  freeGps.waypoints = waypoints.map((wp, idx) => {
    if (idx > 0) acc += route.legDistances[idx - 1] || 0;
    return { ...wp, warnedApproach: false, routeMeters: idx === 0 ? 0 : Math.min(acc, freeGps.totalMeters) };
  });
  freeGps.progressMeters = 0;
  freeGps.lastSegIndex = 0;
  freeGps.offRouteSeconds = 0;
  freeGps.arrived = false;
  freeGps.originCoords = waypoints[0] ? waypoints[0].coords : route.coords[0];
  if (!options.preservePassengers) freeGps.traveledMeters = 0;
  freeGps.lastTrackedCoord = null;
  freeGps.waypointWasOutside = Boolean(options.preservePassengers);
  const finalWp = freeGps.waypoints[freeGps.waypoints.length - 1];
  freeGps.destinationNearOrigin = Boolean(finalWp && freeGps.originCoords &&
    getMetersBetween(freeGps.originCoords, finalWp.coords) <
      FREE_GPS_ORIGIN_EXCLUSION_METERS);
  freeGps.jams = generateFreeGpsJams(freeGps.totalMeters, Math.random,
    freeGps.coords, freeGps.cumulativeMeters, freeGps.steps);
  freeGps.passengersOnboard = 0;
  if (!options.preservePassengers) {
    freeGps.dwell = null;
    freeGps.isReturnTrip = Boolean(options.isReturnTrip);
    freeGps.returnAvailable = false;
    if (typeof freeReturnButton !== 'undefined') freeReturnButton.style.display = 'none';
  }
  // Sem passageiros no Modo Livre: nenhum ponto P é gerado ou consultado.
  freeGps.passengerPoints = [];
  freeGps.passengerPointsRequestId++;
  freeGps.active = true;
  if (map && options.drawNow) drawFreeGpsRoute();
  updateFreePassengerHud();
}

function clearFreeGpsRoute() {
  freeGps.active = false;
  freeGps.coords = [];
  freeGps.cumulativeMeters = [];
  freeGps.totalMeters = 0;
  freeGps.waypoints = [];
  freeGps.nextWaypointIndex = 1;
  freeGps.steps = [];
  freeGps.jams = [];
  freeGps.progressMeters = 0;
  freeGps.distanceToRouteMeters = 0;
  freeGps.offRouteSeconds = 0;
  freeGps.recalculating = false;
  freeGps.arrived = false;
  freeGps.passengersOnboard = 0;
  freeGps.passengerPoints = [];
  freeGps.passengerPointsRequestId++;
  freeGps.dwell = null;
  freeGps.originCoords = null;
  freeGps.traveledMeters = 0;
  freeGps.lastTrackedCoord = null;
  freeGps.waypointWasOutside = false;
  freeGps.destinationNearOrigin = false;
  freeGps.returnAvailable = false;
  freeGps.isReturnTrip = false;
  freeGps.tripStats = null;
  if (typeof hideFreeTripSummary === 'function') hideFreeTripSummary();
  if (typeof freeReturnButton !== 'undefined') freeReturnButton.style.display = 'none';
  updateFreeStopDwellBanner();
  updateFreePassengerHud();
  removeFreeGpsMapLayers();
  for (const marker of freeGps.markers) {
    try { marker.remove(); } catch (e) {}
  }
  freeGps.markers = [];
  freeGpsBanner.classList.remove('advance', 'urgent');
  freeGpsBanner.style.display = 'none';
}

function coordAtFreeGpsProgress(progressMeters) {
  const coords = freeGps.coords;
  const cum = freeGps.cumulativeMeters;
  if (coords.length < 2) return null;
  const target = Math.max(0, Math.min(freeGps.totalMeters, progressMeters));
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid; else hi = mid;
  }
  const segLen = cum[lo + 1] - cum[lo];
  const t = segLen > 0 ? (target - cum[lo]) / segLen : 0;
  return {
    coord: [coords[lo][0] + (coords[lo + 1][0] - coords[lo][0]) * t,
            coords[lo][1] + (coords[lo + 1][1] - coords[lo][1]) * t],
    bearing: calculateBearing(coords[lo], coords[lo + 1])
  };
}

// Ponto de ônibus de verdade: no lado DIREITO da via, conforme o sentido
// da viagem. No retorno o trajeto inverte, o rumo inverte e o lado
// direito acompanha automaticamente. O ônibus para na faixa, sem sair dela.
const FREE_STOP_RIGHT_OFFSET_METERS = 9;
function freeStopCoordAtProgress(progressMeters, offsetMeters = FREE_STOP_RIGHT_OFFSET_METERS) {
  const pos = coordAtFreeGpsProgress(progressMeters);
  if (!pos) return null;
  return {
    coord: applyRightLaneOffset(pos.coord[0], pos.coord[1], pos.bearing, offsetMeters),
    routeCoord: pos.coord,
    bearing: pos.bearing,
    side: 'right'
  };
}

// Setas discretas pintadas na pista, dentro da faixa do corredor certo:
// espaçadas e em quantidade limitada para não poluir o mapa.
const FREE_GPS_ARROW_MAX_COUNT = 60;
const FREE_GPS_ARROW_MIN_SPACING_METERS = 150;
function freeGpsArrowPositions(totalMeters) {
  if (!Number.isFinite(totalMeters) || totalMeters < 200) return [];
  const spacing = Math.max(FREE_GPS_ARROW_MIN_SPACING_METERS,
    totalMeters / FREE_GPS_ARROW_MAX_COUNT);
  const positions = [];
  for (let at = spacing; at < totalMeters - 50; at += spacing) {
    positions.push(at);
  }
  return positions;
}

function createFreeGpsArrowElement() {
  const el = document.createElement('div');
  el.className = 'free-gps-arrow-marker';
  el.innerHTML = `
    <svg class="free-gps-arrow-svg" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
      <path d="M16 4 L25 20 L18.6 17.4 L18.6 28 L13.4 28 L13.4 17.4 L7 20 Z"
        fill="rgba(56,189,248,0.88)" stroke="rgba(255,255,255,0.9)"
        stroke-width="1.4" stroke-linejoin="round" />
    </svg>
  `;
  return el;
}

// Faixa discreta no chão marcando o corredor certo do trajeto: larga e
// translúcida, com bordas suaves, para ficar claro por onde passar sem
// voltar a ser a linha azul forte. As setas ficam dentro dela.
function buildFreeGpsCorridorGeoJson(coords) {
  const safeCoords = Array.isArray(coords)
    ? coords.filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
    : [];
  return {
    type: 'FeatureCollection',
    features: safeCoords.length >= 2 ? [{
      type: 'Feature',
      properties: { kind: 'free-gps-corridor' },
      geometry: { type: 'LineString', coordinates: safeCoords }
    }] : []
  };
}

function freeGpsCorridorLayerSpecs() {
  const corridorWidth = [
    'interpolate', ['linear'], ['zoom'],
    14, 10,
    17, 22,
    19.25, 34,
    20, 44
  ];
  return [
    {
      id: 'free-gps-corridor-band', type: 'line', source: 'free-gps-corridor',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#22c55e',
        'line-width': corridorWidth,
        'line-opacity': 0.18
      }
    },
    {
      id: 'free-gps-corridor-edge', type: 'line', source: 'free-gps-corridor',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#86efac',
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          14, 11,
          17, 24,
          19.25, 37,
          20, 47
        ],
        'line-opacity': 0.12
      }
    }
  ];
}

function removeFreeGpsAdvanceMarker() {
  if (freeGps.advanceMarker) {
    try { freeGps.advanceMarker.remove(); } catch (e) {}
  }
  freeGps.advanceMarker = null;
  freeGps.advanceMarkerKey = '';
}

function removeFreeGpsMapLayers() {
  removeFreeGpsAdvanceMarker();
  if (!map) return;
  const layerIds = [
    'free-gps-route-line',
    'free-gps-route-casing',
    'free-gps-corridor-edge',
    'free-gps-corridor-band',
    'free-gps-jams-line'
  ];
  for (const layerId of layerIds) {
    if (map.getLayer && map.getLayer(layerId)) map.removeLayer(layerId);
  }
  for (const sourceId of ['free-gps-route', 'free-gps-corridor', 'free-gps-jams']) {
    if (map.getSource && map.getSource(sourceId) && map.removeSource) {
      map.removeSource(sourceId);
    }
  }
}

function createFreePassengerPointMarker(point) {
  // Modo Livre sem passageiros: nenhum marcador P.
  return null;
  const pos = freeStopCoordAtProgress(point.routeMeters);
  if (!pos) return null;
  const el = document.createElement('div');
  el.className = 'free-passenger-point' + (point.skipStop ? ' skip' : '');
  el.innerHTML = `P<small>${point.waiting}</small>`;
  el.title = point.skipStop
    ? `P${point.name ? ` — ${point.name}` : ''} • passa direto neste ponto`
    : point.name
      ? `P — ${point.name} • ${point.waiting} passageiros aguardando`
      : `${point.waiting} passageiros aguardando`;
  point._markerEl = el;
  return new maplibregl.Marker({ element: el, anchor: 'center' })
    .setLngLat(pos.coord).addTo(map);
}

// Desenha a faixa discreta do corredor certo com setas dentro dela,
// marcadores numerados das paradas/destino/P e engarrafamentos.
function drawFreeGpsRoute() {
  if (!map || !freeGps.active || freeGps.coords.length < 2) return;
  removeFreeGpsAdvanceMarker();
  for (const marker of freeGps.markers) {
    try { marker.remove(); } catch (e) {}
  }
  freeGps.markers = [];

  const jamFeatures = freeGps.jams.map(jam => {
    const pts = [];
    const stepsCount = 12;
    for (let s = 0; s <= stepsCount; s++) {
      const at = coordAtFreeGpsProgress(jam.startMeters + (jam.endMeters - jam.startMeters) * (s / stepsCount));
      if (at) pts.push(at.coord);
    }
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: pts } };
  });
  const jamGeoJson = { type: 'FeatureCollection', features: jamFeatures };

  const upsertLayer = (sourceId, data, layers) => {
    const existing = map.getSource(sourceId);
    if (existing) {
      existing.setData(data);
    } else {
      map.addSource(sourceId, { type: 'geojson', data });
      for (const layer of layers) map.addLayer(layer);
    }
  };
  try {
    // Sem linha azul forte: remove camadas antigas se existirem e desenha
    // a faixa discreta do corredor certo antes dos engarrafamentos/setas.
    for (const layerId of ['free-gps-route-line', 'free-gps-route-casing']) {
      if (map.getLayer && map.getLayer(layerId)) map.removeLayer(layerId);
    }
    if (map.getSource('free-gps-route') && map.removeSource) {
      map.removeSource('free-gps-route');
    }
    upsertLayer(
      'free-gps-corridor',
      buildFreeGpsCorridorGeoJson(freeGps.coords),
      freeGpsCorridorLayerSpecs()
    );
    upsertLayer('free-gps-jams', jamGeoJson, [
      {
        id: 'free-gps-jams-line', type: 'line', source: 'free-gps-jams',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#f97316', 'line-width': 8, 'line-opacity': 0.85 }
      }
    ]);
  } catch (err) {
    console.warn('[gps livre] Não foi possível desenhar a rota:', err);
  }

  // Setas discretas na pista ao longo do trajeto, indicando por onde seguir.
  for (const at of freeGpsArrowPositions(freeGps.totalMeters)) {
    const pos = coordAtFreeGpsProgress(at);
    if (!pos) continue;
    const el = createFreeGpsArrowElement();
    const marker = new maplibregl.Marker({
      element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map'
    }).setLngLat(pos.coord).setRotation(pos.bearing).addTo(map);
    freeGps.markers.push(marker);
  }

  // Marcadores numerados: paradas 1..5 e destino 🏁, no lado direito
  // da via conforme o sentido da viagem (inverte junto no retorno).
  freeGps.waypoints.forEach((wp, idx) => {
    if (idx === 0) return;
    const el = document.createElement('div');
    el.className = 'free-gps-stop-marker';
    el.textContent = wp.isStop ? String(idx) : '🏁';
    el.title = wp.name;
    const rightPos = freeStopCoordAtProgress(wp.routeMeters);
    const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat(rightPos ? rightPos.coord : wp.coords).addTo(map);
    freeGps.markers.push(marker);
  });

  // 🚗 no começo de cada engarrafamento.
  for (const jam of freeGps.jams) {
    const pos = coordAtFreeGpsProgress(jam.startMeters);
    if (!pos) continue;
    const el = document.createElement('div');
    el.className = 'free-gps-jam-marker';
    el.textContent = '🚗';
    const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat(pos.coord).addTo(map);
    freeGps.markers.push(marker);
  }
}

function applyPendingFreeGpsRecalcAfterPause() {
  if (!pendingFreeGpsRecalcAfterPause || gameIsPaused()) return false;
  const pending = pendingFreeGpsRecalcAfterPause;
  pendingFreeGpsRecalcAfterPause = null;
  applyFreeGpsRoute(pending.route, [
    { name: 'Posição atual', coords: pending.originCoords, isStop: false },
    ...pending.remaining
  ], { preservePassengers: true });
  freeGps.nextWaypointIndex = 1;
  freeGps.offRouteSeconds = 0;
  drawFreeGpsRoute();
  showAlert('🧭 Nova rota traçada — siga as setas');
  return true;
}

async function recalcFreeGpsRoute() {
  if (gameIsPaused() || !freeGps.active || freeGps.recalculating) return;
  const remaining = freeGps.waypoints.slice(freeGps.nextWaypointIndex);
  if (remaining.length === 0) return;
  freeGps.recalculating = true;
  freeGps.lastRecalcAtMs = performance.now();
  showAlert('🧭 Recalculando rota…');
  const originCoords = [busLng, busLat];
  try {
    const points = [originCoords, ...remaining.map(wp => wp.coords)];
    const route = await fetchFreeGpsRoute(points);
    if (!route) throw new Error('OSRM sem rota');
    if (gameIsPaused()) {
      // Congelado de verdade: guarda a rota nova e só aplica ao continuar,
      // na mesma posição em que ele pausou.
      pendingFreeGpsRecalcAfterPause = { route, remaining, originCoords };
      return;
    }
    const nextIndex = freeGps.nextWaypointIndex;
    applyFreeGpsRoute(route, [
      { name: 'Posição atual', coords: [busLng, busLat], isStop: false },
      ...remaining
    ], { preservePassengers: true });
    freeGps.nextWaypointIndex = 1;
    void nextIndex;
    drawFreeGpsRoute();
    showAlert('🧭 Nova rota traçada — siga as setas');
  } catch (err) {
    showAlert('⚠️ Não consegui recalcular agora — mantendo a rota anterior');
  } finally {
    freeGps.recalculating = false;
    if (!gameIsPaused()) freeGps.offRouteSeconds = 0;
  }
}

// Retorno pela rota inversa, sem nova consulta: reaproveita o trajeto
// já baixado, esvazia no destino e enche de novo seguindo a mesma regra.
function startFreeReturnTrip() {
  if (!freeGps.active || !freeGps.arrived || freeGps.coords.length < 2) return false;
  const reversedCoords = [...freeGps.coords].reverse();
  const reversedWaypoints = [...freeGps.waypoints].reverse().map((wp, idx, arr) => ({
    name: wp.name,
    coords: wp.coords,
    isStop: idx > 0 && idx < arr.length - 1
  }));
  const legDistances = [];
  let previousMeters = 0;
  for (let i = 1; i < freeGps.waypoints.length; i++) {
    legDistances.push(Math.max(0,
      freeGps.waypoints[i].routeMeters - previousMeters));
    previousMeters = freeGps.waypoints[i].routeMeters;
  }
  legDistances.reverse();
  freeGps.passengersOnboard = 0;
  applyFreeGpsRoute(
    { coords: reversedCoords, distanceMeters: freeGps.totalMeters, legDistances, steps: [] },
    reversedWaypoints,
    { isReturnTrip: true, drawNow: true }
  );
  freeGps.nextWaypointIndex = 1;
  hideFreeTripSummary();
  resetFreeTripStats(reversedWaypoints[reversedWaypoints.length - 1].name);
  busLng = reversedCoords[0][0];
  busLat = reversedCoords[0][1];
  vehicleHeading = calculateBearing(reversedCoords[0], reversedCoords[1]);
  smoothHeading = vehicleHeading;
  targetHeading = vehicleHeading;
  currentCameraBearing = vehicleHeading;
  currentSpeedKmh = 0;
  freeCruiseEngaged = false;
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  freeWaitingAccelerate = true;
  resetFreeRampForDeparture();
  freeReturnButton.style.display = 'none';
  drawFreeGpsRoute();
  updateFreePassengerHud();
  // Retorno: 60 s de espera no ponto e depois só sai ao acelerar.
  freeGps.dwell = createFreeStopDwell(
    reversedWaypoints[0].name, 0, null, FREE_FINAL_DWELL_SECONDS,
    { autoDepart: false, isFinal: false });
  updateFreeStopDwellBanner();
  showAlert(`↩ Retorno para ${reversedWaypoints[reversedWaypoints.length - 1].name} — aguardando ${FREE_FINAL_DWELL_SECONDS} segundos; depois acelere para sair`);
  return true;
}
freeReturnButton.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  startFreeReturnTrip();
});

// Teto de velocidade do engarrafamento (null = sem teto).
function freeGpsCurrentJamCapKmh() {
  if (!freeGps.active || currentGameMode !== 'free') return null;
  if (freeGps.distanceToRouteMeters > FREE_GPS_OFF_ROUTE_METERS) return null;
  // Só engarrafamento aqui: a chegada entra como rampa própria
  // no gameLoop, com cruzeiro e teto separados.
  return freeGpsJamCapAt(freeGps.progressMeters, freeGps.jams);
}

function serveFreePassengerPointsNear(routeMeters, radiusMeters = 150, isDestination = false) {
  // Modo Livre sem passageiros: nada embarca, nada desembarca.
  void routeMeters; void radiusMeters; void isDestination;
  freeGps.passengersOnboard = 0;
  freeGps.passengerPoints = [];
  updateFreePassengerHud();
  return { onboard: 0, boarded: 0, alighted: 0, leftBehind: 0, full: false };
}

function beginFreeStopDwell(name, waypointIndex = null, pointId = null, options = {}) {
  currentSpeedKmh = 0;
  freeCruiseEngaged = false;
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  freeWaitingAccelerate = true;
  // Parada não reinicia a rampa inicial: ao acelerar, volta ao padrão.
  void pointId;
  const dwellSeconds = options.dwellSeconds || FREE_STOP_DWELL_SECONDS;
  freeGps.dwell = createFreeStopDwell(name, waypointIndex, pointId, dwellSeconds, {
    autoDepart: options.autoDepart !== false,
    isFinal: Boolean(options.isFinal)
  });
  updateFreePassengerHud();
  updateFreeStopDwellBanner();
  playAirBrakeSound(1);
  playDoorSound();
  showAlert(options.isFinal
    ? `🏁 Ponto final: ${name} — aguardando ${dwellSeconds} segundos`
    : `🚏 Parada: ${name} — ${dwellSeconds} segundos`);
}

// Seta maior na pista, só perto da virada, avisando com antecedência
// para onde virar. Some ao passar da esquina ou sair do trajeto.
function updateFreeGpsAdvanceArrow(turn, guidance) {
  if (!map || !turn || !guidance || !guidance.showAdvanceArrow ||
      freeGps.distanceToRouteMeters > FREE_GPS_OFF_ROUTE_METERS) {
    removeFreeGpsAdvanceMarker();
    return;
  }
  const cornerMeters = freeGps.progressMeters + turn.distanceMeters;
  const key = `${Math.round(cornerMeters / 10)}:${turn.isRight ? 'R' : 'L'}`;
  if (freeGps.advanceMarker && freeGps.advanceMarkerKey === key) return;
  removeFreeGpsAdvanceMarker();
  const pos = coordAtFreeGpsProgress(cornerMeters);
  if (!pos) return;
  const el = document.createElement('div');
  el.className = 'free-gps-turn-arrow-marker';
  el.textContent = guidance.icon;
  el.title = guidance.action;
  freeGps.advanceMarker = new maplibregl.Marker({
    element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map'
  }).setLngLat(pos.coord).setRotation(pos.bearing).addTo(map);
  freeGps.advanceMarkerKey = key;
}

function updateFreeGpsNavigation(deltaTime, nowMs) {
  if (!freeGps.active || currentGameMode !== 'free' || freeGps.arrived) {
    if (!freeGps.active || freeGps.arrived) {
      removeFreeGpsAdvanceMarker();
      freeGpsBanner.classList.remove('advance', 'urgent');
      freeGpsBanner.style.display = 'none';
    }
    return;
  }
  const closest = closestOnFreeGpsRoute(
    busLng, busLat, freeGps.coords, freeGps.cumulativeMeters, freeGps.lastSegIndex);
  if (!closest) return;
  freeGps.lastSegIndex = closest.segIndex;
  freeGps.progressMeters = closest.progressMeters;
  freeGps.distanceToRouteMeters = closest.distanceMeters;

  // Odômetro da viagem: parada/P/destino só valem depois de andar de
  // verdade a partir da origem (nada de disparar parado no terminal).
  if (freeGps.lastTrackedCoord) {
    const moved = getMetersBetween(freeGps.lastTrackedCoord, [busLng, busLat]);
    if (Number.isFinite(moved) && moved < 100) freeGps.traveledMeters += moved;
  }
  freeGps.lastTrackedCoord = [busLng, busLat];

  // Chegada em parada/destino: exige aproximação real vindo de fora.
  const nextWp = freeGps.waypoints[freeGps.nextWaypointIndex];
  if (nextWp) {
    const distToWp = getMetersBetween([busLng, busLat], nextWp.coords);
    if (distToWp > FREE_GPS_WAYPOINT_ARM_DISTANCE_METERS ||
        freeGps.progressMeters < nextWp.routeMeters - FREE_GPS_WAYPOINT_ARM_DISTANCE_METERS) {
      freeGps.waypointWasOutside = true;
    }
    const arrivedWp = shouldTriggerFreeWaypointArrival({
      traveledMeters: freeGps.traveledMeters,
      progressMeters: freeGps.progressMeters,
      routeMeters: nextWp.routeMeters,
      distanceToWaypointMeters: distToWp,
      distanceToRouteMeters: freeGps.distanceToRouteMeters,
      speedKmh: currentSpeedKmh,
      wasOutside: freeGps.waypointWasOutside,
      dwellActive: Boolean(freeGps.dwell)
    });
    if (arrivedWp) {
      freeGps.waypointWasOutside = false;
      if (nextWp.isStop) {
        const arrivedIndex = freeGps.nextWaypointIndex;
        freeGps.nextWaypointIndex++;
        if (freeGps.tripStats) freeGps.tripStats.stopsMade++;
        beginFreeStopDwell(nextWp.name, arrivedIndex, null, {});
      } else {
        freeGps.passengersOnboard = 0;
        updateFreePassengerHud();
        freeGps.arrived = true;
        freeGps.returnAvailable = false;
        freeReturnButton.style.display = 'none';
        // Só o ponto final (e o retorno) espera 60 s; ao terminar a
        // contagem, libera o botão de retorno sem arrancar sozinho.
        beginFreeStopDwell(nextWp.name, freeGps.nextWaypointIndex, null, {
          dwellSeconds: FREE_FINAL_DWELL_SECONDS,
          autoDepart: false,
          isFinal: true,
          isDestination: true
        });
        showAlert(`🏁 Você chegou: ${nextWp.name} — aguardando ${FREE_FINAL_DWELL_SECONDS} segundos no ponto final`);
        showFreeTripSummary(nextWp.name);
        removeFreeGpsAdvanceMarker();
        freeGpsBanner.classList.remove('advance', 'urgent');
        freeGpsBanner.style.display = 'none';
        return;
      }
    }
  }

  // Aviso com antecedência de ponto/parada à frente.
  if (!freeGps.dwell && freeGps.traveledMeters >= FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) {
    const nextStop = nextFreeStopAhead(freeGps.progressMeters, freeGps.waypoints,
      freeGps.nextWaypointIndex, freeGps.passengerPoints);
    const warning = freeStopAdvanceWarning(nextStop);
    if (warning && nextStop.ref && !nextStop.ref.warnedApproach) {
      nextStop.ref.warnedApproach = true;
      showAlert(warning.text);
    }
  }

  // Aviso de engarrafamento à frente.
  for (const jam of freeGps.jams) {
    if (!jam.warned && freeGps.progressMeters < jam.startMeters &&
        jam.startMeters - freeGps.progressMeters < 400 &&
        freeGps.distanceToRouteMeters <= FREE_GPS_OFF_ROUTE_METERS) {
      jam.warned = true;
      showAlert('🚗 Engarrafamento à frente — reduza a velocidade');
    }
  }

  // Saída do trajeto → recálculo tipo GPS.
  if (freeGps.distanceToRouteMeters > FREE_GPS_OFF_ROUTE_METERS && Math.abs(currentSpeedKmh) > 1) {
    freeGps.offRouteSeconds += deltaTime;
  } else {
    freeGps.offRouteSeconds = 0;
  }
  if (shouldRecalcFreeGps(freeGps.distanceToRouteMeters, freeGps.offRouteSeconds,
      nowMs, freeGps.lastRecalcAtMs, freeGps.recalculating,
      economyModeEnabled() ? 15000 : FREE_GPS_RECALC_MIN_INTERVAL_MS)) {
    recalcFreeGpsRoute();
  }

  // HUD: aviso com antecedência da virada + próxima parada/destino.
  // A ~150 m prepara, a ~50 m reforça; em reta longa confirma seguir
  // em frente em janelas periódicas, sem aviso de curva −15%.
  const turn = nextTurnOnFreeGpsRoute(freeGps.coords, freeGps.cumulativeMeters, freeGps.progressMeters);
  const guidance = freeGpsAdvanceGuidance(turn, freeGps.progressMeters);
  const offRoute = freeGps.distanceToRouteMeters > FREE_GPS_OFF_ROUTE_METERS;
  updateFreeGpsAdvanceArrow(offRoute ? null : turn, guidance);
  freeGpsBanner.classList.toggle('advance', !offRoute && guidance.stage === 'advance');
  freeGpsBanner.classList.toggle('urgent', !offRoute && guidance.stage === 'urgent');
  const iconEl = document.getElementById('freeGpsIcon');
  const actionEl = document.getElementById('freeGpsAction');
  const distEl = document.getElementById('freeGpsDist');
  const currentNext = freeGps.waypoints[freeGps.nextWaypointIndex];
  if (iconEl) iconEl.textContent = offRoute ? '🧭' : guidance.icon;
  if (actionEl) {
    if (offRoute) {
      actionEl.textContent = 'Fora do trajeto — volte para a faixa';
    } else if (guidance.stage === 'advance' || guidance.stage === 'urgent') {
      actionEl.textContent = `${guidance.action} em ${formatGpsDistance(guidance.distanceMeters)}`;
    } else if (guidance.stage === 'early') {
      actionEl.textContent = `Siga em frente • ${guidance.upcomingAction.toLowerCase()} em ${formatGpsDistance(guidance.distanceMeters)}`;
    } else {
      actionEl.textContent = guidance.straightConfirm
        ? '⬆ Siga em frente nesta faixa'
        : 'Siga em frente';
    }
  }
  if (distEl && currentNext) {
    const remaining = Math.max(0, currentNext.routeMeters - freeGps.progressMeters);
    distEl.textContent = `${currentNext.isStop ? '🚏' : '🏁'} ${currentNext.name} • ${formatGpsDistance(remaining)}`;
  }
  freeGpsBanner.style.display = 'flex';
}


// Paradas do Modo Livre: até 5 campos com remover.
function refreshFreeStopRows() {
  const box = document.getElementById('freeGpsStopsBox');
  const btn = document.getElementById('btnAddFreeStop');
  if (!box || !btn) return;
  const rows = box.querySelectorAll('.free-gps-stop-row');
  rows.forEach((row, idx) => {
    const input = row.querySelector('input');
    if (input) input.placeholder = `Parada ${idx + 1} — ex: Rodoviária de Congonhas`;
  });
  btn.style.display = rows.length >= FREE_GPS_MAX_STOPS ? 'none' : 'block';
}

function addFreeStopRow() {
  const box = document.getElementById('freeGpsStopsBox');
  if (!box || box.querySelectorAll('.free-gps-stop-row').length >= FREE_GPS_MAX_STOPS) return null;
  const row = document.createElement('div');
  row.className = 'free-gps-stop-row';
  row.innerHTML = `<input type="text" class="input-free-stop" /><button type="button" class="btn-remove-stop" title="Remover parada">✕</button>`;
  attachFreePlaceAutocomplete(row.querySelector('input'));
  row.querySelector('.btn-remove-stop').addEventListener('click', () => {
    row.remove();
    refreshFreeStopRows();
  });
  box.appendChild(row);
  refreshFreeStopRows();
  return row;
}

document.getElementById('btnAddFreeStop')?.addEventListener('click', addFreeStopRow);

function readFreeStopEntries() {
  return Array.from(document.querySelectorAll('.input-free-stop'))
    .map(input => readFreePlaceEntry(input))
    .filter(entry => entry.name)
    .slice(0, FREE_GPS_MAX_STOPS);
}

attachFreePlaceAutocomplete(document.getElementById('inputFreeLocation'));
attachFreePlaceAutocomplete(document.getElementById('inputFreeDestination'));
// Todos os demais campos de preencher da tela inicial (ex.: prefixo no
// modo linha) também ganham ✕; origem/paradas/destino já têm o deles.
attachInitialFieldClearButtons(setupModal);
setupModal.addEventListener('pointerdown', () => {
  attachInitialFieldClearButtons(setupModal);
});

document.getElementById('btnStartFreeMode').addEventListener('click', async () => {
  initAudio();
  currentGameMode = 'free';
  activeSchedule = null; updateScheduleHud();
  syncModeBodyClass();
  const chosenFreeCategory = 'urbano';
  freeGps.passengersOnboard = 0;
  freeGps.passengerPoints = [];
  freeGps.dwell = null;
  const modelMeta = getModelMeta(chosenFreeCategory);
  playerBusPrefix = '';
  currentVehicleType = chosenFreeCategory;
  activeLetreiroText = 'MODO LIVRE';
  activePresetKey = document.getElementById('selectColorFree').value || 'vermelho';
  // Modo Livre abre na luz da hora real do aparelho. O botão no menu
  // ainda permite trocar para dia/noite manual e voltar ao horário real.
  freeTimeMode = 'auto';
  const initialFreeTimePhase = freeTimePhaseForDate(new Date());
  const chosenTimeMode = (initialFreeTimePhase === 'madrugada' || initialFreeTimePhase === 'noite')
    ? 'night' : 'day';
  const chosenWeather = 'limpo';
  const chosenEventsOn = false; // sem opção no menu: na rota GPS são no máximo 2, em avenida movimentada
  const originEntry = readFreePlaceEntry(document.getElementById('inputFreeLocation'));
  const locationQuery = originEntry.name;
  saveUserPreferences({
    colorFree: activePresetKey,
    weatherMode: chosenWeather,
    eventsEnabled: chosenEventsOn,
    freeLocation: locationQuery
  });
  applyWeatherMode(chosenWeather, true);
  setEventsEnabled(chosenEventsOn, true);

  clearSameDirTraffic();
  clearRoadArrows();
  clearFreeGpsRoute();
  activePath = [];
  resetActiveStops();
  resetRoadEventsForSession([]);
  routeCheckpointState.totalKm = 0;
  routeCheckpointState.milestones = [];
  document.getElementById('lineBadgeDisplay').textContent = `Modo Livre • ${modelMeta.name}`;

  // Nasce PARADO e DESLIGADO: só anda depois do botão "Ligar o ônibus".
  currentSpeedKmh = 0;
  freeEngineOn = false;
  freeCruiseEngaged = false;
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  freeWaitingAccelerate = false;
  freeLaunchPhase = 'done';
  freeLaunchHoldSec = 0;
  freeRampDistanceMeters = 0;
  freeRampIndicatorText = '';
  freeTurnSignal = 0;
  freeSignalCurve = null;
  freeUpcomingTurn = null;
  isAutopilotMoving = false;
  holdBoostActive = false;
  isLineFinished = false;
  isOutOfRouteRadius = false;
  playerYieldTimer = 0;
  distanceCoveredKm = 0;
  cruiseSpeedKmh = CRUISE_TARGET_KMH;
  boostSpeedKmh = FREE_MAX_SPEED_KMH;
  speedMultiplier = 1.0;
  updatePaceButtonUI();
  isTripActive = true;
  vehicleHeading = 0;
  smoothHeading = 0;
  targetHeading = 0;
  freeSteerRate = 0;
  freeTapImpulseRate = 0;
  freeCurveSlowTimer = 0;
  freeCurveRecovering = false;
  lineLateralCorrectionMeters = 0;
  lineLateralVelocity = 0;
  busVisualYawOffset = 0;
  currentCameraBearing = 0;
  updateTripStatus();
  stopTripTimer();
  tripStartTime = null;
  document.getElementById('tripTimerDisplay').textContent = '00:00';
  document.getElementById('miniTimerDisplay').textContent = '00:00';

  let targetCoords = [-43.941879, -19.913783];
  let foundSearchedLocation = false;
  const destinationEntry = readFreePlaceEntry(document.getElementById('inputFreeDestination'));
  if (destinationEntry.name) activeLetreiroText = destinationEntry.name.slice(0, 34);
  const destinationQuery = destinationEntry.name;
  const stopEntries = readFreeStopEntries();
  let gpsRouteReady = false;

  if (locationQuery && destinationQuery) {
    // Rota tipo GPS: origem → paradas (até 5) → destino final.
    try {
      showAlert('🧭 Traçando rota…');
      const entries = [originEntry, ...stopEntries, destinationEntry];
      const names = entries.map(entry => entry.name);
      const points = [];
      for (const entry of entries) {
        const coords = await resolveFreePlaceEntry(entry);
        if (!coords) throw new Error(`Não achei: ${entry.name}`);
        points.push(coords);
      }
      const route = await fetchFreeGpsRoute(points);
      if (!route) throw new Error('Sem rota');
      const waypoints = names.map((name, idx) => ({
        name,
        coords: points[idx],
        isStop: idx > 0 && idx < names.length - 1
      }));
      applyFreeGpsRoute(route, waypoints);
      freeGps.nextWaypointIndex = 1;
      targetCoords = freeGps.coords[0];
      foundSearchedLocation = true;
      gpsRouteReady = true;
      // Nasce na origem alinhado com o trajeto, parado e desligado.
      vehicleHeading = calculateBearing(freeGps.coords[0], freeGps.coords[1]);
      smoothHeading = vehicleHeading;
      targetHeading = vehicleHeading;
      currentCameraBearing = vehicleHeading;
    } catch (err) {
      clearFreeGpsRoute();
      showAlert(`⚠️ Não consegui traçar a rota (${err.message || 'erro'}) — começando só na origem`);
    }
  }

  if (!gpsRouteReady && locationQuery) {
    try {
      const coords = await resolveFreePlaceEntry(originEntry);
      if (coords) {
        targetCoords = coords;
        foundSearchedLocation = true;
      }
    } catch (err) {}
  }

  // Em qualquer partida do Modo Livre ele fica parado e desligado,
  // esperando o comando dele no botão "Ligar o ônibus".
  currentSpeedKmh = 0;
  freeEngineOn = false;
  freeCruiseEngaged = false;
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  freeWaitingAccelerate = false;
  freeLaunchPhase = 'done';
  freeLaunchHoldSec = 0;
  freeRampDistanceMeters = 0;
  freeRampIndicatorText = '';
  freeTurnSignal = 0;
  freeSignalCurve = null;
  freeUpcomingTurn = null;
  void foundSearchedLocation;

  if (gpsRouteReady) resetFreeTripStats(destinationQuery);
  startSimulation(targetCoords, targetCoords, chosenTimeMode === 'night', initialFreeTimePhase);
  updateFreeIgnitionButton();
  updateFreeTurnSignalUI(true);
  // Sem mensagem de instruções ao iniciar. Só avisos úteis de verdade:
  if (gpsRouteReady && freeGps.destinationNearOrigin) {
    showAlert('⚠️ O destino parece ficar colado na origem — confira o endereço.');
  } else if (!gpsRouteReady && locationQuery && !foundSearchedLocation) {
    showAlert(`⚠️ Não achei “${locationQuery}” — começando no ponto padrão.`);
  }
});

function updateForceLandscape() {
  const inGame = Boolean(setupModal && setupModal.style.display === 'none');
  document.documentElement.classList.toggle('game-running', inGame);
  const doResize = () => {
    if (map) {
      try { map.resize(); } catch (e) {}
    }
  };
  doResize();
  setTimeout(doResize, 300);
}

window.addEventListener('resize', updateForceLandscape);
window.addEventListener('orientationchange', updateForceLandscape);

function tryLockLandscapeMobile() {
  const isTouchOrSmall = window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 900;
  if (!isTouchOrSmall) return;
  // Pequena folga só para o blur de pedir tela cheia/orientação no
  // celular não pausar a partida recém-aberta. Trocar de aba,
  // minimizar ou bloquear a tela continua pausando sempre.
  gamePauseAutoBlurIgnoreUntilMs = performance.now() + 1200;
  const lockFn = () => {
    try {
      if (screen.orientation && typeof screen.orientation.lock === 'function') {
        screen.orientation.lock('portrait').catch(() => {});
      }
    } catch (e) {}
  };
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      Promise.resolve(document.documentElement.requestFullscreen()).then(lockFn).catch(lockFn);
      return;
    }
  } catch (e) {}
  lockFn();
}

function tryUnlockOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.unlock === 'function') {
      screen.orientation.unlock();
    }
  } catch (e) {}
  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch (e) {}
}

function startSimulation(baseCoords, initialRenderCoords, startAtNight = false, initialFreeTimePhase = null) {
  resetGamePauseState();
  tryLockLandscapeMobile();
  setupModal.style.display = 'none';
  updateForceLandscape();

  setViewMode('far');
  mobileTopBar.style.display = 'flex';
  bottomCockpitBar.style.display = 'flex';
  speedBox.style.display = 'flex';
  setCabinView(false);

  if (currentGameMode === 'free') {
    btnTripToggle.style.display = 'none';
    sideMinimapBox.style.display = 'none';
  } else {
    freeEngineOn = false;
    freeCruiseEngaged = false;
    freeReverseWaitSec = 0;
    freeReverseEngaged = false;
    freeReverseArmed = false;
    freeReverseReleasePending = false;
    freeBrakeDecelKmhPerSec = 0;
    freeWaitingAccelerate = false;
    freeLaunchPhase = 'done';
    freeLaunchHoldSec = 0;
    freeRampDistanceMeters = 0;
    freeRampIndicatorText = '';
    freeTurnSignal = 0;
    freeSignalCurve = null;
    freeUpcomingTurn = null;
    btnTripToggle.style.display = 'block';
    sideMinimapBox.style.display = 'flex';
    drawSideMinimap(null, []);
  }

  busLng = baseCoords[0];
  busLat = baseCoords[1];

  const startRender = initialRenderCoords || baseCoords;
  initMap(startRender);
  if (currentGameMode === 'free') {
    // Só o Livre usa a hora real; o Modo Linha continua abrindo de dia.
    freeTimeMode = 'auto';
    currentFreeTimePhase = initialFreeTimePhase || freeTimePhaseForDate(new Date());
    startFreeRealTimeClock();
  } else {
    stopFreeRealTimeClock();
    applyDayNightTheme(false, true); // Modo Linha sempre abre no modo dia
  }
  applyWeatherMode(currentWeatherMode, true);
  updateFreeIgnitionButton();
  updatePauseUI();
  if (document.hidden || !document.hasFocus()) {
    // Partida que nasce com a aba escondida/sem foco já nasce pausada.
    pauseGame(document.hidden ? 'visibility-hidden' : 'blur');
  }
  setTimeout(() => {
    if (map) map.resize();
  }, 250);
}

const rearIndicatorEl = document.createElement('div');
rearIndicatorEl.className = 'rear-indicator-bar';
rearIndicatorEl.id = 'rearIndicatorBar';
document.body.appendChild(rearIndicatorEl);

function hideRearIndicator() {
  rearIndicatorEl.style.display = 'none';
  rearIndicatorEl.innerHTML = '';
}

function exitGame() {
  resetGamePauseState();
  tryUnlockOrientation();
  stopFreeRealTimeClock();
  hideFreeTripSummary();
  stopTripTimer();
  resetActiveStops();
  clearSameDirTraffic();
  clearRoadArrows();
  clearFreeGpsRoute();
  resetRoadEventsForSession([]);
  setCabinView(false);
  currentGameMode = 'line';
  freeTimeMode = 'auto';
  applyDayNightTheme(false, true);
  syncModeBodyClass();
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  updateEngineSound(0, false, false);
  if (letreiroMarker) {
    letreiroMarker.remove();
    letreiroMarker = null;
  }
  if (busMarker) {
    busMarker.remove();
    busMarker = null;
  }
  if (map) {
    map.remove();
    map = null;
  }
  currentSpeedKmh = 0;
  freeEngineOn = false;
  freeCruiseEngaged = false;
  freeReverseWaitSec = 0;
  freeReverseEngaged = false;
  freeReverseArmed = false;
  freeReverseReleasePending = false;
  freeBrakeDecelKmhPerSec = 0;
  freeWaitingAccelerate = false;
  freeLaunchPhase = 'done';
  freeLaunchHoldSec = 0;
  freeRampDistanceMeters = 0;
  freeRampIndicatorText = '';
  freeTurnSignal = 0;
  freeSignalCurve = null;
  freeUpcomingTurn = null;
  updateFreeIgnitionButton();
  isAutopilotMoving = false;
  holdBoostActive = false;
  isTripActive = false;
  isOutOfRouteRadius = false;
  playerYieldTimer = 0;
  vehicleHeading = 0;
  freeSteerRate = 0;
  freeTapImpulseRate = 0;
  freeCurveSlowTimer = 0;
  freeCurveRecovering = false;
  distanceCoveredKm = 0;
  speedMultiplier = 1.0;
  updatePaceButtonUI();
  lineLateralCorrectionMeters = 0;
  lineLateralVelocity = 0;
  busVisualYawOffset = 0;

  document.getElementById('tripTimerDisplay').textContent = '00:00';
  document.getElementById('miniTimerDisplay').textContent = '00:00';
  document.getElementById('kmCoveredDisplay').textContent = '0.00 km';
  document.getElementById('miniKmDisplay').textContent = '0.00 km';
  document.getElementById('miniSpeedDisplay').textContent = '0';

  setViewMode('far');
  hudContainer.style.display = 'none';
  hudContainer.classList.remove('mobile-visible');
  speedBox.style.display = 'none';
  sideMinimapBox.style.display = 'none';
  mobileTopBar.style.display = 'none';
  bottomCockpitBar.style.display = 'none';
  hideRearIndicator();
  driverHeadlightCone.classList.remove('active');
  freePassengerHud.style.display = 'none';
  freeStopDwellBanner.style.display = 'none';

  document.getElementById('cardLineMode').style.display = 'none';
  document.getElementById('cardFreeMode').style.display = 'none';
  document.getElementById('cardMainMenu').style.display = 'block';
  setupModal.style.display = 'flex';
  updatePauseUI();
  updateForceLandscape();
}

document.getElementById('btnExitGame').addEventListener('click', exitGame);

function mostrarRelatorioFinal() {
  updatePauseUI();
  updateEngineSound(0, false, false);
  stopTripTimer();
  isTripActive = false;
  isAutopilotMoving = false;
  holdBoostActive = false;
  currentSpeedKmh = 0;
  roadEventsState.activeEvent = null;
  roadEventBanner.style.display = 'none';

  const tempoStr = document.getElementById('tripTimerDisplay').textContent;
  const kmStr = document.getElementById('kmCoveredDisplay').textContent;
  const nomeLinha = document.getElementById('lineBadgeDisplay').textContent;

  const nowObj = new Date();
  const chegadaStr = String(nowObj.getHours()).padStart(2, '0') + ':' + String(nowObj.getMinutes()).padStart(2, '0');

  const reportOverlay = document.createElement('div');
  reportOverlay.className = 'report-modal-overlay';
  reportOverlay.innerHTML = `
    <div class="report-card">
      <h2>🏆 Viagem Concluída!</h2>
      <p style="color: #94a3b8; font-size: 0.9rem;">Relatório Oficial de Operação</p>

      <div class="report-stats">
        <span>Linha / Veículo: <strong>${nomeLinha}</strong></span>
        <span>Horário de Saída: <strong>${tripStartRealTimeStr || '00:00'}</strong></span>
        <span>Horário de Chegada: <strong>${chegadaStr}</strong></span>
        <span>Tempo da Viagem: <strong>${tempoStr}</strong></span>
        <span>Km Rodados: <strong>${kmStr}</strong></span>
      </div>

      <button class="btn-close-report" id="btnCloseReport">Voltar ao Menu Principal</button>
    </div>
  `;
  document.body.appendChild(reportOverlay);

  document.getElementById('btnCloseReport').addEventListener('click', () => {
    reportOverlay.remove();
    exitGame();
  });
}

function getBusSvg(bodyColor, stripeColor, categoryKey = 'urbano',
    letreiroText = 'EXECUTIVO', replica = false, roofName = '') {
  return getDetailedBusSvg(resolveBusLiveryOptions(
    bodyColor, stripeColor, categoryKey, letreiroText, replica, roofName));
}

// ============================================================
// MAPA: SATÉLITE
// ============================================================

function getSatelliteStyle() {
  return {
    version: 8,
    sources: {
      'google-hybrid-source': {
        type: 'raster',
        tiles: [
          'https://mt0.google.com/vt/lyrs=y,h&x={x}&y={y}&z={z}',
          'https://mt1.google.com/vt/lyrs=y,h&x={x}&y={y}&z={z}',
          'https://mt2.google.com/vt/lyrs=y,h&x={x}&y={y}&z={z}',
          'https://mt3.google.com/vt/lyrs=y,h&x={x}&y={y}&z={z}'
        ],
        tileSize: 256,
        maxzoom: 22
      }
    },
    layers: [{ id: 'google-hybrid-layer', type: 'raster', source: 'google-hybrid-source', minzoom: 0, maxzoom: 22 }]
  };
}

function initMap(startCoords) {
  if (map) {
    map.remove();
    map = null;
  }
  lastAppliedCamera = null;
  lastAppliedBusMarker = null;
  lastAppliedLetreiroCoords = null;

  const initialBearing = currentGameMode === 'line' ? targetHeading : vehicleHeading;

  map = new maplibregl.Map({
    container: 'map',
    antialias: false,
    style: getSatelliteStyle(),
    center: startCoords,
    zoom: effectiveCurrentZoomLevel(),
    pitch: isCabinViewActive ? 45 : 25,
    bearing: initialBearing,
    renderWorldCopies: false,
    fadeDuration: 0,
    // Reaproveita tiles já baixados ao voltar por ruas conhecidas.
    // Em economia, cache menor ocupa menos memória do aparelho.
    maxTileCacheSize: economyModeEnabled() ? 192 : 320,
    maxTileCacheZoomLevels: economyModeEnabled() ? 4 : 6,
    // Nitidez boa sem gastar bateria à toa; em economia, 1x.
    pixelRatio: economyModeEnabled() ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
  });

  const preset = COLOR_PRESETS[activePresetKey] || COLOR_PRESETS['vermelho'];
  const prefixForMarker = currentGameMode === 'line' ? playerBusPrefix : '';
  const busWrapEl = createBusMarkerElement(
    preset.bodyColor,
    preset.stripeColor,
    currentVehicleType,
    activeLetreiroText,
    prefixForMarker,
    '1',
    currentGameMode === 'free',
    String(preset.name || '').toUpperCase()
  );

  busMarker = new maplibregl.Marker({
    element: busWrapEl,
    anchor: 'center',
    rotationAlignment: 'map',
    pitchAlignment: 'map'
  })
    .setLngLat(startCoords)
    .setRotation(initialBearing)
    .addTo(map);

  map.on('load', () => {
    map.resize();
    setTimeout(() => { if (map) map.resize(); }, 250);
    busMarker.setLngLat(startCoords);
    if (currentGameMode === 'line') addStopMarkersToMap();
    if (currentGameMode === 'free' && freeGps.active) drawFreeGpsRoute();
    const closest = findClosestPointOnRoute(busLng, busLat);
    updateGuidanceArrowsAndRadius(closest, performance.now());
    lastFrameTime = performance.now();
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    animationFrameId = requestAnimationFrame(gameLoop);
  });
}

// ============================================================
// CARROS AUXILIARES DA MESMA LINHA (SÓ MODO LINHA)
// Simplificado a pedido do Fagner: NENHUM carro no sentido
// contrário. Só auxiliares no MESMO sentido do titular, ATRÁS
// dele: cada um sai do ponto inicial depois que o titular já
// saiu (o primeiro quando o titular está ~4 km à frente; os
// seguintes quando o anterior já andou ~4 km), seguindo
// exatamente o trajeto da linha sobre a estrada, na faixa da
// direita. A posição é derivada dos metros percorridos
// (routeMeters), recalculada do zero a cada quadro sobre a
// polilinha da rota, e o desenho gira com o rumo EXATO do trecho
// (sem rumo suavizado atrasado, que fazia o carro comprido
// apontar para fora da via nas curvas). Ultrapassagem conforme
// as normas de trânsito: só pela ESQUERDA, seta antes do desvio,
// desvio suave e gradual, distância segura, só com faixa livre
// à frente e sem curva fechada logo adiante; depois de passar
// com espaço, seta para a direita e volta para a faixa da
// direita. Quem é ultrapassado mantém a direita e o ritmo.
// Não é corrida: velocidades naturais, parando nos pontos.
// ============================================================

const AUX_SPACING_METERS = 4000; // reserva sem quadro: um auxiliar a cada 4 km; com quadro, vale o intervalo do período
const AUX_MAX_PER_DIRECTION = 40; // teto de segurança p/ linhas muito longas
const AUX_ENTRY_CLEAR_METERS = 3900; // só sai outro do início com ~4 km livres
// Faixa da esquerda só durante a ultrapassagem: deslocamento de
// -2,3 m a partir da faixa da direita (offset final -1,45 m do
// eixo, ainda dentro da via, sem invadir calçada/mata em curva).
const OVERTAKE_LANE_SHIFT_METERS = -2.3;
// Ao ser ultrapassado, o auxiliar encosta um pouquinho para a
// direita da faixa dele, abrindo espaço com cuidado.
const AUX_YIELD_RIGHT_SHIFT_METERS = 0.25;
const AUX_MIN_GAP_METERS = 42; // distância segura atrás do carro da frente
const AUX_LATERAL_SPEED_MPS = 0.45; // desvio lateral lento e cauteloso
const AUX_OVERTAKE_MAX_TURN_AHEAD_DEG = 35; // não começa ultrapassagem com curva fechada adiante
const AUX_OVERTAKE_ABORT_TURN_AHEAD_DEG = 55; // desiste se a curva apertar antes de emparelhar

function auxiliarySpacingMeters() {
  return activeSchedule && activeSchedule.auxSpacingMeters ? activeSchedule.auxSpacingMeters : AUX_SPACING_METERS;
}

// Quantos auxiliares cabem por sentido num trajeto desse tamanho,
// um a cada 4 km (contando o que sai do extremo).
function auxiliaryTargetPerDirection(totalRouteMeters) {
  const total = Math.max(0, Number(totalRouteMeters) || 0);
  if (total < 200) return 0;
  return Math.min(AUX_MAX_PER_DIRECTION,
    Math.max(1, Math.ceil(total / auxiliarySpacingMeters())));
}

// Nenhum auxiliar pré-posicionado à frente nem no sentido
// contrário: todos saem do ponto inicial, atrás do titular,
// pela reposição (maybeSpawnSameDirTraffic).
function auxiliaryInitialRouteMeters(totalRouteMeters, direction) {
  return [];
}

// Distância do ponto inicial até o auxiliar mais próximo dele:
// outro só sai quando houver ~4 km livres, o que mantém um a
// cada 4 km atrás do titular ao longo de toda a viagem.
function auxiliaryEntryGapMeters(vehicles, totalRouteMeters, direction) {
  if (direction < 0) return 0; // sentido contrário não existe mais
  let gap = Infinity;
  for (const v of vehicles || []) {
    if (!v || v.finished || v.direction < 0) continue;
    if (Number.isFinite(v.routeMeters)) gap = Math.min(gap, Math.max(0, v.routeMeters));
  }
  return gap;
}

function auxiliaryCanDepartFromEntry(vehicles, totalRouteMeters, direction) {
  if (direction < 0) return false;
  const active = (vehicles || []).filter(v => v && !v.finished && v.direction >= 0);
  if (active.length >= AUX_MAX_PER_DIRECTION) return false;
  return auxiliaryEntryGapMeters(vehicles, totalRouteMeters, direction) >= AUX_ENTRY_CLEAR_METERS;
}

// O auxiliar só sai do ponto inicial DEPOIS do titular, atrás
// dele: o primeiro quando o titular já está ~4 km à frente, e
// cada seguinte quando o anterior já andou ~4 km (espaçamento).
function auxiliaryCanDepartBehindPlayer(vehicles, totalRouteMeters, playerRouteMeters) {
  const player = Number(playerRouteMeters) || 0;
  if (player < auxiliarySpacingMeters()) return false; // titular ainda perto do início
  return auxiliaryCanDepartFromEntry(vehicles, totalRouteMeters, 1);
}

// Mudança total de rumo (graus) ao longo de uma sequência de
// rumos: mede se há curva fechada logo adiante no trajeto.
function auxiliaryHeadingChangeDeg(headings) {
  let total = 0;
  for (let i = 1; i < (headings || []).length; i++) {
    total += Math.abs(normalizeSignedAngle(headings[i] - headings[i - 1]));
  }
  return total;
}

// Deslocamento lateral assinado em relação ao eixo do trajeto
// (positivo = direita do sentido de viagem). O auxiliar só sai
// da faixa da direita (+0,85 m) para a esquerda durante a
// ultrapassagem, ou encosta +0,25 m para a direita ao ser
// ultrapassado. Nunca há carro no sentido contrário.
function auxiliarySignedLaneOffsetMeters(direction, lateralShift) {
  return BASE_RIGHT_LANE_OFFSET_METERS +
    Math.max(OVERTAKE_LANE_SHIFT_METERS,
      Math.min(AUX_YIELD_RIGHT_SHIFT_METERS, lateralShift || 0));
}

// Plano cauteloso de velocidade/faixa de um auxiliar no sentido do
// titular. deltaAlongMeters = titular - auxiliar ao longo da rota
// (positivo: auxiliar atrás; negativo: auxiliar à frente).
// turnAheadDeg = mudança de rumo do trajeto logo adiante (curva);
// clearAheadMeters = espaço livre à frente do auxiliar no sentido
// dele; playerLateralShift = desvio lateral atual do titular
// (negativo = titular saindo para a esquerda para ultrapassar).
// Normas de trânsito: ultrapassagem só pela ESQUERDA, seta ligada
// antes do desvio (o desvio só começa perto, já com a seta
// piscando), só com faixa livre à frente e sem curva fechada
// adiante, velocidade só um pouco acima da do titular, distância
// segura atrás; depois de passar com espaço, seta para a direita
// e retorno gradual à faixa da direita. Ao ser ultrapassado,
// mantém a direita e o ritmo, sem bloquear.
function auxiliaryOvertakePlan(deltaAlongMeters, baseSpeedKmh, playerSpeedKmh, maxSpeedKmh, isOvertaker, wasOvertaking, turnAheadDeg = 0, clearAheadMeters = Infinity, playerLateralShift = 0) {
  const behind = deltaAlongMeters;
  let overtaking = Boolean(wasOvertaking);
  const playerStopped = playerSpeedKmh < 3;
  const alongside = behind <= 30 && behind >= -30;

  if (!overtaking && behind > 18 && behind < 190 &&
      (isOvertaker || playerStopped) &&
      turnAheadDeg <= AUX_OVERTAKE_MAX_TURN_AHEAD_DEG &&
      clearAheadMeters > 150) {
    overtaking = true;
  }
  const justPassed = overtaking && behind < -55;
  if (justPassed) overtaking = false; // já passou com espaço: volta p/ direita
  // Curva fechada apertando antes de emparelhar: desiste, volta
  // para a faixa dele e mantém distância segura atrás do titular.
  if (overtaking && behind > 32 &&
      turnAheadDeg > AUX_OVERTAKE_ABORT_TURN_AHEAD_DEG) {
    overtaking = false;
  }
  // Sem espaço livre à frente, não força a ultrapassagem.
  if (overtaking && behind > 32 && clearAheadMeters < 70) overtaking = false;

  let targetSpeedKmh = baseSpeedKmh;
  let desiredLateralShift = 0;
  let turnSignal = null;

  if (overtaking) {
    turnSignal = behind < -30 ? 'right' : 'left';
    if (playerStopped) {
      // Contornando o titular parado no ponto: bem devagar.
      targetSpeedKmh = Math.max(16, Math.min(baseSpeedKmh, 30));
    } else {
      // Só um pouco mais rápido que o titular: nada de corrida.
      targetSpeedKmh = Math.min(maxSpeedKmh, playerSpeedKmh + 8);
    }
    // Aproximação com distância segura: enquanto ainda está atrás
    // e na mesma faixa, não cola no titular.
    if (behind > 55 && behind < 190) {
      targetSpeedKmh = Math.min(targetSpeedKmh, playerSpeedKmh + 10);
    }
    // Seta já piscando desde o início da manobra; o desvio lateral
    // em si é lento (AUX_LATERAL_SPEED_MPS) e só começa quando já
    // está perto o bastante para passar, sempre pela esquerda.
    if (behind < 65) desiredLateralShift = OVERTAKE_LANE_SHIFT_METERS;
  } else if (behind > 0 && behind < 90) {
    // Atrás do titular sem ultrapassar: acompanha com distância
    // segura, sem colar.
    targetSpeedKmh = Math.min(baseSpeedKmh,
      Math.max(0, playerSpeedKmh + (behind < AUX_MIN_GAP_METERS ? -8 : 0)));
  }

  // Sendo ultrapassado pelo titular: ele vem atrás mais rápido ou
  // já saindo para a esquerda. O auxiliar mantém o ritmo (não
  // acelera para bloquear), encosta para a direita e sinaliza.
  if (justPassed) turnSignal = 'right'; // sinaliza o retorno à direita

  const playerOvertakingMe = !overtaking && !justPassed && behind < 25 && behind > -90 &&
    (playerLateralShift < -0.35 ||
      (behind < -18 && playerSpeedKmh > baseSpeedKmh + 4));
  if (playerOvertakingMe) {
    desiredLateralShift = AUX_YIELD_RIGHT_SHIFT_METERS;
    turnSignal = 'right';
    targetSpeedKmh = Math.min(targetSpeedKmh, baseSpeedKmh);
    if (alongside) targetSpeedKmh = Math.min(targetSpeedKmh, Math.max(0, playerSpeedKmh - 2));
  }

  return { targetSpeedKmh, desiredLateralShift, overtaking, turnSignal };
}

// Velocidades naturais e variadas dos auxiliares (não é corrida).
function auxiliaryBaseSpeedKmh(seqNumber, isRoadLine) {
  const urban = [64, 92, 74, 100, 68, 88];
  const road = [86, 110, 96, 118, 90, 104];
  const table = isRoadLine ? road : urban;
  const jitter = ((seqNumber * 37) % 9) - 4;
  return table[(seqNumber - 1) % table.length] + jitter;
}

const sameDirTraffic = {
  vehicles: [],
  usedPrefixes: new Set(),
  totalRouteKm: 0,
  totalRouteMeters: 0,
  isRoadLine: false,
  spawnedCount: 0,
  initialSeeded: false,
  replenishTimerMs: 0,
  lastCloseAlertTime: 0
};

function getRelativeBearingArrow(fromCoord, toCoord, referenceHeadingDeg) {
  const bearingToTarget = calculateBearing(fromCoord, toCoord);
  let relAngle = normalizeSignedAngle(bearingToTarget - referenceHeadingDeg);
  if (relAngle < -155 || relAngle > 155) return '⬇';
  if (relAngle < 0) return '↙';
  return '↘';
}

function computeRouteTotalKm(pathCoords) {
  if (!Array.isArray(pathCoords) || pathCoords.length < 2) return 0;
  let totalMeters = 0;
  for (let i = 0; i < pathCoords.length - 1; i++) {
    totalMeters += getMetersBetween(pathCoords[i], pathCoords[i + 1]);
  }
  return totalMeters / 1000;
}

function configureTrafficThresholdsForRoute(pathCoords, isRoad = false, mainPrefix = '38185') {
  const totalKm = computeRouteTotalKm(pathCoords);
  sameDirTraffic.totalRouteKm = totalKm;
  sameDirTraffic.totalRouteMeters = totalKm * 1000;
  sameDirTraffic.isRoadLine = Boolean(isRoad);
  sameDirTraffic.spawnedCount = 0;
  sameDirTraffic.initialSeeded = false;
  sameDirTraffic.replenishTimerMs = 0;
  sameDirTraffic.lastCloseAlertTime = 0;
  sameDirTraffic.usedPrefixes = new Set([sanitizeBusPrefix(mainPrefix, '38185')]);
}

function clearSameDirTraffic() {
  for (const v of sameDirTraffic.vehicles) {
    if (v.marker) {
      try { v.marker.remove(); } catch (e) {}
    }
  }
  stopAllTrafficEngineAudio();
  sameDirTraffic.vehicles = [];
  sameDirTraffic.usedPrefixes = new Set([sanitizeBusPrefix(playerBusPrefix, '38185')]);
  sameDirTraffic.spawnedCount = 0;
  sameDirTraffic.initialSeeded = false;
  sameDirTraffic.replenishTimerMs = 0;
  sameDirTraffic.lastCloseAlertTime = 0;
  hideRearIndicator();
  drawSideMinimap(null, [], null);
}

// Estado exato sobre o trajeto a tantos metros do início, sempre
// no sentido do titular (não há auxiliar no sentido contrário).
// É a fonte da verdade da posição do auxiliar: sempre sobre a
// polilinha da rota, sobre a estrada.
function routeStateAtMeters(routeMeters, direction = 1) {
  if (!Array.isArray(activePath) || activePath.length < 2) return null;
  const { cumulative, totalMeters } = getRouteCumulative();
  const clamped = Math.max(0, Math.min(totalMeters, Number(routeMeters) || 0));
  let lo = 0;
  let hi = cumulative.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumulative[mid] <= clamped) lo = mid; else hi = mid - 1;
  }
  const segLen = cumulative[lo + 1] - cumulative[lo];
  const progress = clamped - cumulative[lo];
  const ratio = segLen > 0 ? progress / segLen : 0;
  const segHeading = calculateBearing(activePath[lo], activePath[lo + 1]);
  return {
    lng: activePath[lo][0] + (activePath[lo + 1][0] - activePath[lo][0]) * ratio,
    lat: activePath[lo][1] + (activePath[lo + 1][1] - activePath[lo][1]) * ratio,
    segIndex: lo,
    segProgress: progress,
    segLength: segLen,
    routeMeters: clamped,
    heading: segHeading
  };
}

// Próximo ponto cadastrado à frente do auxiliar (índice em
// activeStops, em ordem crescente de routeMeters).
function auxiliaryInitialStopIndex(routeMeters, direction) {
  if (!Array.isArray(activeStops) || activeStops.length === 0) return 0;
  let idx = 0;
  while (idx < activeStops.length && activeStops[idx].routeMeters <= routeMeters + 1.5) idx++;
  return idx;
}

function spawnSupportCarAt(routeMeters, seqNumber, direction = 1) {
  if (!map || !Array.isArray(activePath) || activePath.length < 2) return null;
  direction = 1; // só mesmo sentido do titular, atrás dele
  const state = routeStateAtMeters(routeMeters, direction);
  if (!state) return null;

  const prefixCode = generateSupportPrefix(playerBusPrefix, sameDirTraffic.usedPrefixes);
  // Mesma linha, mesma pintura do carro titular.
  const preset = COLOR_PRESETS[activePresetKey] || COLOR_PRESETS['vermelho'];
  const modelKey = sameDirTraffic.isRoadLine
    ? 'rodoviario'
    : (getModelMeta(currentVehicleType).category === 'rodoviario' ? 'move' : currentVehicleType);

  // Faixa da direita do sentido de viagem, com o rumo exato do
  // trecho: o carro nasce sobre a estrada, na mão certa.
  const initialLanePos = applyRightLaneOffset(
    state.lng, state.lat, state.heading, BASE_RIGHT_LANE_OFFSET_METERS
  );

  const wrapEl = createBusMarkerElement(
    preset.bodyColor,
    preset.stripeColor,
    modelKey,
    activeLetreiroText,
    prefixCode,
    '0.97'
  );

  const marker = new maplibregl.Marker({
    element: wrapEl,
    anchor: 'center',
    rotationAlignment: 'map',
    pitchAlignment: 'map'
  })
    .setLngLat(initialLanePos)
    .setRotation(state.heading)
    .addTo(map);

  const baseSpeedKmh = auxiliaryBaseSpeedKmh(seqNumber, sameDirTraffic.isRoadLine);
  return {
    id: seqNumber,
    prefix: prefixCode,
    direction: 1,
    routeMeters: state.routeMeters,
    lng: state.lng,
    lat: state.lat,
    segIndex: state.segIndex,
    segProgress: state.segProgress,
    segLength: state.segLength,
    heading: state.heading,
    smoothHeading: state.heading,
    baseSpeedKmh,
    speedKmh: baseSpeedKmh,
    // Um em cada dois tem fôlego para ultrapassar o titular; os
    // outros andam no ritmo deles e são ultrapassados.
    isOvertaker: seqNumber % 2 === 0,
    overtaking: false,
    lateralShift: 0,
    turnSignal: null,
    originEntry: 'inicio',
    stopIdx: auxiliaryInitialStopIndex(state.routeMeters, direction),
    stopDwellRemaining: 0,
    finished: false,
    marker: marker
  };
}

// Nenhum auxiliar pré-posicionado: todos saem do ponto inicial,
// atrás do titular, pela reposição abaixo.
function seedInitialAuxiliaries() {
  sameDirTraffic.initialSeeded = true;
}

// Reposição: cada novo auxiliar SAI do ponto inicial, no mesmo
// sentido do titular e ATRÁS dele — o primeiro quando o titular
// já está ~4 km à frente, os seguintes quando o anterior já
// andou ~4 km. Nunca nasce à frente nem no sentido contrário.
function maybeSpawnSameDirTraffic(deltaTime) {
  if (currentGameMode !== 'line') return;
  if (!Array.isArray(activePath) || activePath.length < 2) return;
  seedInitialAuxiliaries();

  sameDirTraffic.replenishTimerMs += deltaTime * 1000;
  if (sameDirTraffic.replenishTimerMs < 600) return;
  sameDirTraffic.replenishTimerMs = 0;

  const totalMeters = sameDirTraffic.totalRouteMeters ||
    getRouteCumulative().totalMeters;
  if (totalMeters < 200 || isLineFinished) return;
  const playerMeters = getRouteProgressMeters(currentSegIndex, segProgressMeters);

  if (!auxiliaryCanDepartBehindPlayer(sameDirTraffic.vehicles, totalMeters, playerMeters)) return;
  sameDirTraffic.spawnedCount++;
  const car = spawnSupportCarAt(0, sameDirTraffic.spawnedCount, 1);
  if (car) sameDirTraffic.vehicles.push(car);
}

function updateRearDirectionalIndicator(trailingCandidates) {
  if (!rearIndicatorEl) return;
  if (currentGameMode !== 'line' || isLineFinished || !Array.isArray(trailingCandidates) || trailingCandidates.length === 0) {
    hideRearIndicator();
    return;
  }

  const visibleItems = trailingCandidates
    .filter(item => item.distMeters <= 1500)
    .sort((a, b) => a.distMeters - b.distMeters)
    .slice(0, 2);

  if (visibleItems.length === 0) {
    hideRearIndicator();
    return;
  }

  rearIndicatorEl.style.display = 'flex';
  rearIndicatorEl.innerHTML = visibleItems.map(item => {
    const isClose = item.distMeters <= 95;
    const distText = item.distMeters >= 1000
      ? `${(item.distMeters / 1000).toFixed(2)} km`
      : `${Math.round(item.distMeters)} m`;
    return `
      <div class="rear-indicator-pill ${isClose ? 'close' : ''}">
        <span class="rear-arrow-badge">${item.arrow}</span>
        <span>Carro ${item.prefix} ${item.tag}</span>
        <span class="rear-dist-badge">${distText}</span>
      </div>
    `;
  }).join('');
}

let lastSideMinimapDrawAtMs = 0;
function drawSideMinimap(nextVehicleItem, trailingCandidates, upcomingTurn = null) {
  if (currentViewMode === 'overview' || document.hidden || gameIsPaused()) return;
  const nowMs = performance.now();
  const minIntervalMs = economyModeEnabled() ? 200 : 100;
  if (lastSideMinimapDrawAtMs && nowMs - lastSideMinimapDrawAtMs < minIntervalMs) return;
  lastSideMinimapDrawAtMs = nowMs;
  const canvas = document.getElementById('sideMinimapCanvas');
  const currentBusEl = document.getElementById('radarCurrentBusVal');
  const badgeEl = document.getElementById('minimapNextBadge');
  const infoEl = document.getElementById('minimapNextInfo');
  if (!canvas || !badgeEl || !infoEl) return;

  const routeTotalMeters = getRouteProgressMeters(activePath.length - 1, 0);
  const playerPct = routeTotalMeters > 0
    ? Math.max(0, Math.min(100, Math.round((getRouteProgressMeters(currentSegIndex, segProgressMeters) / routeTotalMeters) * 100)))
    : 0;
  if (currentBusEl) {
    currentBusEl.textContent = `${playerBusPrefix || '---'} · ${playerPct}%`;
  }

  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  if (!Array.isArray(activePath) || activePath.length < 2) {
    badgeEl.textContent = 'Off';
    infoEl.textContent = 'Sem rota';
    return;
  }

  const metersPerDegreeLat = 111320;
  const metersPerDegreeLng = 111320 * Math.cos(busLat * (Math.PI / 180));
  const radarRadiusMeters = sameDirTraffic.isRoadLine ? 950 : 600;
  const scale = (w * 0.42) / radarRadiusMeters;

  const bearingRad = (currentCameraBearing * Math.PI) / 180;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);

  const toRadarXY = (lng, lat) => {
    const eastMeters = (lng - busLng) * metersPerDegreeLng;
    const northMeters = (lat - busLat) * metersPerDegreeLat;
    const rightMeters = eastMeters * cosB - northMeters * sinB;
    const forwardMeters = eastMeters * sinB + northMeters * cosB;
    return [w / 2 + rightMeters * scale, h / 2 - forwardMeters * scale];
  };

  ctx.strokeStyle = isOutOfRouteRadius ? 'rgba(239, 68, 68, 0.78)' : 'rgba(148, 163, 184, 0.65)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  let started = false;
  const startIdx = Math.max(0, currentSegIndex - 35);
  const endIdx = Math.min(activePath.length - 1, currentSegIndex + 45);
  for (let i = startIdx; i <= endIdx; i++) {
    const segBear = i < activePath.length - 1
      ? calculateBearing(activePath[i], activePath[i + 1])
      : smoothHeading;
    const [lLng, lLat] = applyRightLaneOffset(
      activePath[i][0],
      activePath[i][1],
      segBear,
      BASE_RIGHT_LANE_OFFSET_METERS
    );
    const [px, py] = toRadarXY(lLng, lLat);
    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();

  if (upcomingTurn && upcomingTurn.coord) {
    const [tx, ty] = toRadarXY(upcomingTurn.coord[0], upcomingTurn.coord[1]);
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(Math.max(7, Math.min(w - 7, tx)), Math.max(7, Math.min(h - 7, ty)), 5, 0, Math.PI * 2);
    ctx.stroke();
  }

  const startBear = calculateBearing(activePath[0], activePath[1]);
  const [stLaneLng, stLaneLat] = applyRightLaneOffset(
    activePath[0][0],
    activePath[0][1],
    startBear,
    BASE_RIGHT_LANE_OFFSET_METERS
  );
  const [stX, stY] = toRadarXY(stLaneLng, stLaneLat);
  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.arc(Math.max(6, Math.min(w - 6, stX)), Math.max(6, Math.min(h - 6, stY)), 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();

  const activeList = sameDirTraffic.vehicles.filter(v => !v.finished);
  if (activeList.length === 0) {
    badgeEl.textContent = 'A cada 4 km';
    infoEl.textContent = 'Auxiliar sai do início atrás de você, a cada 4 km';
    return;
  }

  for (const v of activeList) {
    const [vLaneLng, vLaneLat] = applyRightLaneOffset(
      v.lng,
      v.lat,
      v.heading,
      BASE_RIGHT_LANE_OFFSET_METERS + (v.lateralShift || 0)
    );
    const [vx, vy] = toRadarXY(vLaneLng, vLaneLat);
    const clampedX = Math.max(8, Math.min(w - 8, vx));
    const clampedY = Math.max(8, Math.min(h - 8, vy));
    const isNext = nextVehicleItem && nextVehicleItem.id === v.id;

    if (isNext) {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(clampedX, clampedY, 8.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(clampedX, clampedY, isNext ? 5.5 : 3.8, 0, Math.PI * 2);
    ctx.fill();
  }

  if (nextVehicleItem) {
    const distStr = nextVehicleItem.distMeters >= 1000
      ? `${(nextVehicleItem.distMeters / 1000).toFixed(2)} km`
      : `${Math.round(nextVehicleItem.distMeters)} m`;
    const nextPct = routeTotalMeters > 0
      ? Math.max(0, Math.min(100, Math.round((nextVehicleItem.routeMeters / routeTotalMeters) * 100)))
      : 0;
    badgeEl.textContent = `${nextVehicleItem.prefix} · ${nextPct}%`;
    infoEl.textContent = `${nextVehicleItem.statusLabel || 'Próximo'} • ${distStr}`;
  } else if (trailingCandidates && trailingCandidates.length > 0) {
    const nearest = trailingCandidates[0];
    const distStr = nearest.distMeters >= 1000
      ? `${(nearest.distMeters / 1000).toFixed(2)} km`
      : `${Math.round(nearest.distMeters)} m`;
    badgeEl.textContent = nearest.prefix;
    infoEl.textContent = `${nearest.tag} • ${distStr}`;
  }
}

function updateSameDirTraffic(deltaTime, frameNow = performance.now(), upcomingTurn = null) {
  if (currentGameMode !== 'line' || !map) {
    hideRearIndicator();
    return;
  }

  maybeSpawnSameDirTraffic(deltaTime);

  if (sameDirTraffic.vehicles.length === 0) {
    hideRearIndicator();
    drawSideMinimap(null, [], upcomingTurn);
    return;
  }

  const totalMeters = sameDirTraffic.totalRouteMeters ||
    getRouteCumulative().totalMeters;
  const playerRouteMeters = getRouteProgressMeters(currentSegIndex, segProgressMeters);
  const trailingCandidates = [];
  let nextVehicleSummary = null;

  for (const v of sameDirTraffic.vehicles) {
    if (v.finished || !v.marker) continue;
    v.direction = 1; // só mesmo sentido do titular, atrás dele

    // Posição autoritativa: se algo corromper os metros do trajeto,
    // recoloca no trajeto em vez de deixar vagando fora da rota.
    if (!Number.isFinite(v.routeMeters)) {
      v.routeMeters = Math.max(0, Math.min(totalMeters, playerRouteMeters));
    }
    v.routeMeters = Math.max(0, Math.min(totalMeters, v.routeMeters));

    const deltaAlongRouteMeters = playerRouteMeters - v.routeMeters;
    const directDistMeters = getMetersBetween([v.lng, v.lat], [busLng, busLat]);

    {
      const statusLabel = deltaAlongRouteMeters > 10
        ? 'Ultrapassando'
        : (deltaAlongRouteMeters > -22 ? 'Alinhado' : 'À frente');
      if (!nextVehicleSummary || directDistMeters < nextVehicleSummary.distMeters) {
        nextVehicleSummary = {
          id: v.id,
          prefix: v.prefix,
          routeMeters: v.routeMeters,
          distMeters: directDistMeters,
          speedKmh: v.speedKmh,
          statusLabel: statusLabel
        };
      }
      if (deltaAlongRouteMeters > 4 && deltaAlongRouteMeters < 1600) {
        trailingCandidates.push({
          prefix: v.prefix,
          tag: v.baseSpeedKmh > currentSpeedKmh ? 'ultrapassando' : 'alcançando',
          distMeters: directDistMeters,
          arrow: getRelativeBearingArrow([busLng, busLat], [v.lng, v.lat], smoothHeading)
        });
        if (directDistMeters <= 95 && (frameNow - sameDirTraffic.lastCloseAlertTime > 9000)) {
          sameDirTraffic.lastCloseAlertTime = frameNow;
          showAlert(`🚌 Carro auxiliar ${v.prefix} próximo para ultrapassagem`);
        }
      }
    }

    // Curva logo adiante no trajeto (rumos a 0/80/160/240 m):
    // ultrapassagem não começa nem continua em curva fechada.
    const headingsAhead = [0, 80, 160, 240].map(off => {
      const st = routeStateAtMeters(Math.min(totalMeters, v.routeMeters + off), 1);
      return st ? st.heading : v.heading;
    });
    const turnAheadDeg = auxiliaryHeadingChangeDeg(headingsAhead);
    // Espaço livre à frente no mesmo sentido: ultrapassagem só
    // começa com a faixa livre à frente.
    let clearAheadMeters = Infinity;
    for (const other of sameDirTraffic.vehicles) {
      if (other === v || other.finished) continue;
      const gapAhead = other.routeMeters - v.routeMeters;
      if (gapAhead > 0) clearAheadMeters = Math.min(clearAheadMeters, gapAhead);
    }
    const plan = auxiliaryOvertakePlan(
      deltaAlongRouteMeters,
      v.baseSpeedKmh,
      currentSpeedKmh,
      132,
      Boolean(v.isOvertaker),
      Boolean(v.overtaking),
      turnAheadDeg,
      clearAheadMeters,
      lineLateralCorrectionMeters
    );
    v.overtaking = plan.overtaking;
    v.turnSignal = plan.turnSignal;
    // Retornando à direita depois de passar: mantém a seta direita
    // piscando até estar de volta na faixa da direita.
    if (!v.turnSignal && deltaAlongRouteMeters < 0 && (v.lateralShift || 0) < -0.2) {
      v.turnSignal = 'right';
    }
    let targetSpeedKmh = plan.targetSpeedKmh;
    let desiredLateralShift = plan.desiredLateralShift;

    // Não cola no auxiliar da frente (mesmo sentido, mesma faixa):
    // acompanha com distância de segurança.
    let leaderGapMeters = Infinity;
    for (const other of sameDirTraffic.vehicles) {
      if (other === v || other.finished) continue;
      const gapAhead = other.routeMeters - v.routeMeters;
      if (gapAhead <= 0 || gapAhead > 160) continue;
      const sameLane = Math.abs((other.lateralShift || 0) - (v.lateralShift || 0)) < 1.6;
      if (!sameLane) continue;
      leaderGapMeters = Math.min(leaderGapMeters, gapAhead);
      if (gapAhead < 120) {
        targetSpeedKmh = Math.min(targetSpeedKmh,
          Math.max(0, other.speedKmh + Math.max(0, (gapAhead - AUX_MIN_GAP_METERS) * 0.55)));
      }
    }

    // Paradas nos pontos cadastrados à frente.
    let holdAtStop = false;
    let nextStopDistM = Infinity;
    if (Array.isArray(activeStops) && activeStops.length > 0) {
      if (v.stopDwellRemaining > 0) {
        v.stopDwellRemaining = Math.max(0,
          v.stopDwellRemaining - deltaTime * Math.max(1, speedMultiplier));
        holdAtStop = true;
      } else {
        // Pula pontos já passados e acha o próximo à frente.
        let guard = 0;
        while (guard++ < activeStops.length + 2) {
          const s = activeStops[v.stopIdx];
          if (!s) break;
          const dist = s.routeMeters - v.routeMeters;
          if (dist < -2) { v.stopIdx += 1; continue; }
          nextStopDistM = dist;
          if (dist <= 0.5) {
            v.stopDwellRemaining = Math.max(0.5, Number(s.dwellSeconds) || 3);
            v.stopIdx += 1;
            holdAtStop = true;
            nextStopDistM = Infinity;
          } else {
            targetSpeedKmh = Math.min(targetSpeedKmh, getStopApproachSpeedCapKmh(dist));
          }
          break;
        }
      }
    }

    if (holdAtStop) {
      v.speedKmh = 0;
    } else if (v.speedKmh < targetSpeedKmh) {
      v.speedKmh = Math.min(targetSpeedKmh, v.speedKmh + 17 * deltaTime);
    } else if (v.speedKmh > targetSpeedKmh) {
      v.speedKmh = Math.max(targetSpeedKmh, v.speedKmh - 24 * deltaTime);
    }

    // Mudança de faixa LENTA e cautelosa: ultrapassando vai para a
    // ESQUERDA devagar (só pela esquerda, como manda a lei); depois
    // de passar, volta devagar para a direita; sendo ultrapassado
    // encosta um pouquinho para a direita.
    {
      const lateralStep = Math.max(-AUX_LATERAL_SPEED_MPS * deltaTime,
        Math.min(AUX_LATERAL_SPEED_MPS * deltaTime,
          desiredLateralShift - (v.lateralShift || 0)));
      v.lateralShift = Math.max(OVERTAKE_LANE_SHIFT_METERS,
        Math.min(AUX_YIELD_RIGHT_SHIFT_METERS, (v.lateralShift || 0) + lateralStep));
    }

    if (!holdAtStop && v.speedKmh > 0) {
      let stepM = (v.speedKmh / 3.6) * speedMultiplier * deltaTime;
      if (nextStopDistM < stepM) stepM = Math.max(0, nextStopDistM);
      if (leaderGapMeters !== Infinity) {
        stepM = Math.min(stepM, Math.max(0, leaderGapMeters - AUX_MIN_GAP_METERS));
      }
      v.routeMeters += stepM;
    }

    if (v.routeMeters >= totalMeters) {
      v.finished = true;
      try { v.marker.remove(); } catch (e) {}
      v.marker = null;
      stopVehicleEngineAudio(v);
      continue;
    }
    v.routeMeters = Math.max(0, Math.min(totalMeters, v.routeMeters));

    // Posição recalculada do zero sobre o trajeto: o marcador fica
    // sempre sobre a estrada, com o deslocamento só da faixa.
    const state = routeStateAtMeters(v.routeMeters, 1);
    if (!state) continue;
    v.lng = state.lng;
    v.lat = state.lat;
    v.segIndex = state.segIndex;
    v.segProgress = state.segProgress;
    v.segLength = state.segLength;
    v.heading = state.heading;

    // Desenho colado na via em curva: o ônibus comprido gira com o
    // rumo EXATO do trecho. O rumo suavizado atrasava nas curvas e
    // as pontas do desenho apontavam para fora da estrada (mata/
    // calçada) — era o "fora da rota" que o Fagner via.
    v.smoothHeading = v.heading;
    const markerDistMeters = getMetersBetween([v.lng, v.lat], [busLng, busLat]);

    // Longe do titular: esconde e não atualiza o marcador (economia);
    // a posição continua sendo calculada e volta exata ao aproximar.
    const markerEl = v.marker.getElement();
    if (markerDistMeters > 3500) {
      if (markerEl.style.display !== 'none') markerEl.style.display = 'none';
      if (v.engineAudio) stopVehicleEngineAudio(v);
      continue;
    }
    if (markerEl.style.display === 'none') markerEl.style.display = '';

    // Seta piscando no desenho durante a manobra cautelosa.
    const signalEl = markerEl.querySelector('.bus-turn-signal');
    if (signalEl) {
      const blinkOn = v.turnSignal && (Math.floor(frameNow / 420) % 2 === 0);
      signalEl.className = 'bus-turn-signal' +
        (v.turnSignal === 'right' ? ' right' : '') + (blinkOn ? ' on' : '');
    }

    const laneOffset = BASE_RIGHT_LANE_OFFSET_METERS + (v.lateralShift || 0);
    const lanePos = applyRightLaneOffset(v.lng, v.lat, v.heading, laneOffset);
    v.marker.setLngLat(lanePos);
    v.marker.setRotation(v.heading);
    if (markerDistMeters < 320) {
      updateVehicleEngineAudio(v, v.speedKmh);
    } else if (v.engineAudio) {
      stopVehicleEngineAudio(v);
    }
  }

  sameDirTraffic.vehicles = sameDirTraffic.vehicles.filter(v => !v.finished && v.marker);
  updateRearDirectionalIndicator(trailingCandidates);
  drawSideMinimap(nextVehicleSummary, trailingCandidates, upcomingTurn);
  positionPassengerHud();
}

function updateTripStatus() {
  const badge = document.getElementById('tripStatusBadge');
  if (!isTripActive && !isLineFinished) {
    badge.className = 'trip-status-badge stopped';
    badge.textContent = 'Aguardando Início';
    btnTripToggle.className = 'btn-trip-toggle start';
    btnTripToggle.textContent = '▶️ Dar Entrada na Viagem';
  } else if (isLineFinished) {
    badge.className = 'trip-status-badge stopped';
    badge.textContent = 'Viagem Concluída';
    btnTripToggle.className = 'btn-trip-toggle start';
    btnTripToggle.textContent = '🔄 Reiniciar Viagem';
  } else {
    badge.className = 'trip-status-badge running';
    badge.textContent = 'Em Viagem';
    btnTripToggle.className = 'btn-trip-toggle stop';
    btnTripToggle.textContent = '🛑 Encerrar Viagem';
  }
}

function handleAccelerate() {
  if (gameIsPaused()) return;
  if (!isTripActive && currentGameMode === 'line') {
    isTripActive = true;
    startTripTimer();
  }
  isAutopilotMoving = true;
  updateTripStatus();
}

// ============================================================
// MANOBRA LATERAL NO MODO TRAJETO (A/D)
// A posição só muda enquanto a tecla está pressionada.
// Não há retorno automático ao centro: o ônibus fica onde foi deixado.
// Ao parar no ponto, ele encosta suavemente na faixa da direita.
// ============================================================

function updateLineLateral(deltaTime) {
  const dir = (keysPressed.Right ? 1 : 0) - (keysPressed.Left ? 1 : 0);

  // Em baixa velocidade ainda dá para manobrar, mas um pouco mais devagar
  const speedFactor = Math.min(1, Math.max(0.35, currentSpeedKmh / 30));
  const targetVel = dir * LINE_LATERAL_SPEED_MPS * speedFactor;

  // Acelera e freia a manobra rapidamente
  const k = 1 - Math.exp(-LINE_LATERAL_RESPONSE * deltaTime);
  lineLateralVelocity += (targetVel - lineLateralVelocity) * k;
  if (dir === 0 && Math.abs(lineLateralVelocity) < 0.02) lineLateralVelocity = 0;

  // Move a posição e respeita os limites
  lineLateralCorrectionMeters = Math.max(
    -MAX_LINE_LATERAL_ADJUST_METERS,
    Math.min(MAX_LINE_LATERAL_ADJUST_METERS,
      lineLateralCorrectionMeters + lineLateralVelocity * deltaTime)
  );

  // Sem retorno automático ao centro, exceto ao parar no ponto:
  // o ônibus encosta suavemente na faixa da direita
  if (stopDwell) {
    lineLateralCorrectionMeters += (0 - lineLateralCorrectionMeters) * Math.min(1, 2.0 * deltaTime);
  }

  // Inclinação visual do ônibus acompanha a manobra
  const targetYaw = (lineLateralVelocity / LINE_LATERAL_SPEED_MPS) * 6;
  busVisualYawOffset += (targetYaw - busVisualYawOffset) * Math.min(1, 10 * deltaTime);

  // Seta do titular piscando enquanto desvia com cautela.
  if (busMarker) {
    const signalEl = busMarker.getElement().querySelector('.bus-turn-signal');
    if (signalEl) {
      const side = dir < 0 ? 'left' : (dir > 0 ? 'right' : null);
      const blinkOn = side && (Math.floor(performance.now() / 420) % 2 === 0);
      signalEl.className = 'bus-turn-signal' +
        (side === 'right' ? ' right' : '') + (blinkOn ? ' on' : '');
    }
  }
}

let lastFrameTime = performance.now();

function gameLoop(now) {
  if (!map) return;
  if (gameIsPaused()) {
    // Congelado de verdade: ônibus, auxiliares, passageiros, cruzeiro,
    // cronômetros e câmera não avançam nem um quadro. Ao continuar,
    // lastFrameTime é refeito para não dar salto de tempo.
    lastFrameTime = now;
    lastRenderedFrameAtMs = 0;
    animationFrameId = null;
    return;
  }
  // Economia/bateria: aba escondida pausa; parado atualiza 10x/s e em
  // economia 30x/s. O delta continua correto ao retomar.
  const frameState = {
    hidden: document.hidden,
    economy: economyModeEnabled(),
    overview: currentViewMode === 'overview',
    stopped: Math.abs(currentSpeedKmh) < 0.1 && !keysPressed.Up && !keysPressed.Down
  };
  if (!shouldRenderEconomyFrame(now, lastRenderedFrameAtMs, frameState)) {
    if (!document.hidden && !isLineFinished) {
      animationFrameId = requestAnimationFrame(gameLoop);
    }
    return;
  }
  lastRenderedFrameAtMs = now;

  const deltaTime = Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;

  const eventSpeedCap = updateRoadEvents(now);
  const prev = [busLng, busLat];
  let desiredSpeed = 0;

  if (keysPressed.Up) {
    if (!isTripActive && currentGameMode === 'line') {
      isTripActive = true;
      startTripTimer();
    }
      isAutopilotMoving = true;
    holdBoostActive = true;
    if (currentGameMode === 'free' && freeEngineOn) freeCruiseEngaged = true;
    updateTripStatus();
  } else {
    holdBoostActive = false;
  }

  let renderLng = busLng;
  let renderLat = busLat;
  let busWorldHeading = vehicleHeading;

  if (currentGameMode === 'line') {
    if (playerYieldTimer > 0) {
      playerYieldTimer = Math.max(0, playerYieldTimer - deltaTime);
    }

    tickStopDwell(deltaTime);

    if (isTripActive && isAutopilotMoving && !isLineFinished) {
      if (lineStartPending && holdBoostActive) lineStartPending = false;
      if (lineStartPending) {
        desiredSpeed = 0;
        currentSpeedKmh = 0;
      } else if (keysPressed.Down) {
        desiredSpeed = 0;
        currentSpeedKmh = Math.max(currentSpeedKmh - 65 * deltaTime, 0);
        if (currentSpeedKmh <= 2) {
          isAutopilotMoving = false;
        }
      } else if (playerYieldTimer > 0) {
        desiredSpeed = Math.max(38, lineCruiseKmh - 28);
      } else if (holdBoostActive) {
        const boostedTarget = Math.min(boostSpeedKmh, Math.max(lineCruiseKmh, currentSpeedKmh + 28 * deltaTime));
        desiredSpeed = boostedTarget;
      } else {
        desiredSpeed = lineCruiseKmh;
      }

      if (typeof eventSpeedCap === 'number' && desiredSpeed > 0) {
        desiredSpeed = Math.min(desiredSpeed, eventSpeedCap);
      }

      const playerRouteMeters = getRouteProgressMeters(currentSegIndex, segProgressMeters);
      for (const v of sameDirTraffic.vehicles) {
        if (v.finished) continue;
        const vRouteMeters = v.routeMeters;
        const gapAhead = vRouteMeters - playerRouteMeters;
        const lateralGap = Math.abs((v.lateralShift || 0) - lineLateralCorrectionMeters);
        const sameLaneGap = lateralGap < 1.6;
        // Distância segura atrás do auxiliar: aproxima devagar,
        // sem colar, antes de qualquer ultrapassagem.
        if (gapAhead > 0 && gapAhead < 110 && sameLaneGap) {
          const safeCap = v.speedKmh + Math.max(0, (gapAhead - AUX_MIN_GAP_METERS) * 0.55);
          desiredSpeed = Math.min(desiredSpeed, Math.max(0, safeCap));
        }
        // Emparelhado ultrapassando ou sendo ultrapassado: sem
        // arrancada brusca ao lado do outro carro.
        if (gapAhead > -32 && gapAhead < 32 && lateralGap < 3.2) {
          desiredSpeed = Math.min(desiredSpeed, v.speedKmh + 14);
        }
      }

      if (stopDwell) {
        desiredSpeed = 0;
      } else {
        const upcomingStop = getNextStop(playerRouteMeters);
        if (upcomingStop) {
          desiredSpeed = Math.min(desiredSpeed, getStopApproachSpeedCapKmh(upcomingStop.routeMeters - playerRouteMeters));
        }
      }
    }

    if (currentSpeedKmh < desiredSpeed) {
      currentSpeedKmh = Math.min(currentSpeedKmh + 48 * deltaTime, desiredSpeed);
    } else if (currentSpeedKmh > desiredSpeed) {
      currentSpeedKmh = Math.max(currentSpeedKmh - 38 * deltaTime, desiredSpeed);
    }

    if (currentSpeedKmh > 0 && !isLineFinished && isTripActive) {
      const speedMps = (currentSpeedKmh / 3.6) * speedMultiplier;
      const playerPathState = {
        lng: busLng,
        lat: busLat,
        segIndex: currentSegIndex,
        segProgress: segProgressMeters,
        segLength: currentSegLength,
        heading: targetHeading,
        finished: false
      };

      let stepMeters = speedMps * deltaTime;
      const progressBeforeStep = getRouteProgressMeters(currentSegIndex, segProgressMeters);
      const approachStop = stopDwell ? null : getNextStop(progressBeforeStep);
      if (approachStop) {
        const remainingToStop = approachStop.routeMeters - progressBeforeStep;
        if (remainingToStop < stepMeters) stepMeters = Math.max(0, remainingToStop);
      }

      advanceAlongActivePath(playerPathState, stepMeters);

      busLng = playerPathState.lng;
      busLat = playerPathState.lat;
      currentSegIndex = playerPathState.segIndex;
      segProgressMeters = playerPathState.segProgress;
      currentSegLength = playerPathState.segLength;
      targetHeading = playerPathState.heading;

      if (playerPathState.finished) {
        isLineFinished = true;
        mostrarRelatorioFinal();
      } else if (approachStop) {
        const leftToStop = approachStop.routeMeters - getRouteProgressMeters(currentSegIndex, segProgressMeters);
        if (leftToStop <= STOP_ARRIVAL_TOLERANCE_METERS) beginStopDwell(approachStop);
      }
    }

    updateLineLateral(deltaTime);

    smoothHeading = lerpHeading(smoothHeading, targetHeading, 15.0 * deltaTime);

    const totalRightOffset = BASE_RIGHT_LANE_OFFSET_METERS + lineLateralCorrectionMeters;
    const lanePos = applyRightLaneOffset(busLng, busLat, smoothHeading, totalRightOffset);
    renderLng = lanePos[0];
    renderLat = lanePos[1];
    busWorldHeading = (smoothHeading + busVisualYawOffset + 360) % 360;
  } else {
    const jamCapKmh = freeGpsCurrentJamCapKmh();
    const gpsCap = typeof jamCapKmh === 'number' ? jamCapKmh : null;
    const combinedCap = [eventSpeedCap, gpsCap].filter(v => typeof v === 'number');
    const effectiveCap = combinedCap.length ? Math.min(...combinedCap) : null;
    const freeCapBase = effectiveCap !== null ? Math.min(FREE_MAX_SPEED_KMH, effectiveCap) : FREE_MAX_SPEED_KMH;
    const freeCruiseBase = effectiveCap !== null ? Math.min(CRUISE_TARGET_KMH, effectiveCap) : CRUISE_TARGET_KMH;

    // Tendência da curva à frente (rota GPS) para indicar a seta.
    freeUpcomingTurn = (freeGps.active && Array.isArray(freeGps.coords) &&
      freeGps.coords.length > 2)
      ? nextTurnOnFreeGpsRoute(freeGps.coords, freeGps.cumulativeMeters,
          freeGps.progressMeters, 450)
      : null;

    // Seta acionada na curva: redução forte e suave só nesse caso.
    // Sem acionar a seta, nada muda no comportamento de sempre.
    const signalStep = freeSignalCurveStep(
      { signalDir: freeTurnSignal, curve: freeSignalCurve },
      {
        engineOn: freeEngineOn,
        turn: freeUpcomingTurn,
        progressMeters: freeGps.active ? freeGps.progressMeters : null,
        steerRateDegPerSec: freeSteerRate,
        deltaTime
      });
    freeTurnSignal = signalStep.signalDir;
    freeSignalCurve = signalStep.curve;
    if (signalStep.justFinished && currentSpeedKmh > 0) {
      freeCurveRecovering = true; // depois da curva retoma o cruzeiro
    }
    const signalTargetKmh = signalStep.activeTargetKmh;

    // Freio/parada no meio do trajeto não reinicia rampa nenhuma:
    // só sai ao acelerar e já retorna à velocidade padrão.

    // Arrancada calma só no primeiro quilômetro inicial: 40 km/h e,
    // logo após 1 km, subida rápida ao padrão.
    const launchStep = freeLaunchAdvance(
      { phase: freeLaunchPhase, holdSec: freeLaunchHoldSec },
      {
        engineOn: freeEngineOn,
        speedKmh: currentSpeedKmh,
        brakePressed: Boolean(keysPressed.Down),
        deltaTime
      });
    freeLaunchPhase = launchStep.phase;
    freeLaunchHoldSec = launchStep.holdSec;

    // Rampa por distância (só Modo Livre): baixa só no primeiro
    // quilômetro inicial e no último quilômetro do ponto final.
    // No trajeto e após parada/freio, velocidade padrão de imediato
    // ao acelerar. Seta/engarrafamento continuam podendo baixar mais.
    const nextRampWaypoint = (freeGps.active && !freeGps.arrived && !freeGps.dwell)
      ? freeGps.waypoints[freeGps.nextWaypointIndex] : null;
    const rampRemainingMeters = (nextRampWaypoint &&
        freeGps.distanceToRouteMeters <= FREE_GPS_OFF_ROUTE_METERS)
      ? nextRampWaypoint.routeMeters - freeGps.progressMeters : null;
    const rampCaps = freeRampCapsKmh(freeRampDistanceMeters, rampRemainingMeters,
      Boolean(nextRampWaypoint?.isStop));
    freeRampIndicatorText = freeEngineOn
      ? freeRampIndicatorTextFor(rampCaps, Boolean(nextRampWaypoint?.isStop)) : '';
    const rampGovernsCap = rampCaps.active && rampCaps.capKmh <= freeCapBase &&
      (!signalTargetKmh || rampCaps.capKmh <= signalTargetKmh);
    const freeCruise = Math.min(freeCruiseBase, rampCaps.cruiseKmh,
      signalTargetKmh || Infinity);
    const freeCap = Math.min(freeCapBase, rampCaps.capKmh,
      signalTargetKmh || Infinity);
    updateFreeTurnSignalUI();

    // Relógio da redução de curva: conta enquanto vira e 0,8 s depois do
    // último toque; ao zerar, marca a retomada suave na reta.
    if (freeCurveSlowTimer > 0) {
      freeCurveSlowTimer = Math.max(0, freeCurveSlowTimer - deltaTime);
      if (freeCurveSlowTimer === 0 && currentSpeedKmh > 0 && currentSpeedKmh < freeCruise) {
        freeCurveRecovering = true;
      }
    }
    const freeCurveSlowActive = freeCurveSlowTimer > 0 && currentSpeedKmh > 0;

    // Parada/retorno: contagem e depois só sai ao acelerar.
    // Ponto final: 60 s e libera o retorno, sem arrancar sozinho.
    let freeStopLocked = false;
    if (freeGps.dwell) {
      const dwellTick = tickFreeStopDwellState(freeGps.dwell, deltaTime,
        Boolean(keysPressed.Up), Boolean(keysPressed.Down));
      if (dwellTick.finished) {
        const wasFinal = Boolean(freeGps.dwell.isFinal);
        freeGps.dwell = null;
        playDoorSound();
        updateFreeStopDwellBanner();
        if (wasFinal) {
          freeWaitingAccelerate = true;
          freeCruiseEngaged = false;
          freeGps.returnAvailable = true;
          freeReturnButton.style.display = 'block';
          showAlert('🏁 Descanso concluído — toque em Fazer retorno para voltar');
        } else if (freeEngineOn) {
          // Só chega aqui porque ele acelerou depois da parada.
          freeWaitingAccelerate = false;
          freeCruiseEngaged = true;
          showAlert('🚌 Saindo da parada');
        }
      } else {
        freeStopLocked = dwellTick.locked;
        currentSpeedKmh = 0;
        freeCruiseEngaged = false;
        freeWaitingAccelerate = true;
        freeReverseWaitSec = 0;
        freeReverseEngaged = false;
        freeReverseArmed = false;
        freeReverseReleasePending = false;
        freeBrakeDecelKmhPerSec = 0;
        updateFreeStopDwellBanner();
      }
    }

    if (freeStopLocked) {
      currentSpeedKmh = 0;
      freeWaitingAccelerate = true;
      freeReverseWaitSec = 0;
      freeReverseEngaged = false;
      freeReverseArmed = false;
      freeReverseReleasePending = false;
      freeBrakeDecelKmhPerSec = 0;
    } else {
      if (keysPressed.Up || keysPressed.Down) {
        // Pedal dele manda: suspende redução/retomada de curva.
        freeCurveRecovering = false;
        if (keysPressed.Down) freeCurveSlowTimer = 0;
      }
      const cruiseStep = freeCruiseControlStepKmh(
        { speedKmh: currentSpeedKmh, engaged: freeCruiseEngaged,
          reverseWaitSec: freeReverseWaitSec, reverseEngaged: freeReverseEngaged,
          reverseArmed: freeReverseArmed,
          reverseReleasePending: freeReverseReleasePending,
          brakeDecelKmhPerSec: freeBrakeDecelKmhPerSec,
          waitingAccelerate: freeWaitingAccelerate },
        {
          acceleratePressed: Boolean(keysPressed.Up),
          brakePressed: Boolean(keysPressed.Down),
          cruiseKmh: freeCruise,
          capKmh: freeCap,
          slowActive: signalTargetKmh ? false : freeCurveSlowActive,
          recovering: (signalTargetKmh || launchStep.active || rampCaps.active)
            ? false : freeCurveRecovering,
          accelKmhPerSec: (launchStep.active || rampCaps.phase === 'calm40' ||
              rampCaps.phase === 'arrival-final')
            ? FREE_LAUNCH_ACCEL_KMH_PER_SEC
            : (rampCaps.active ? FREE_RAMP_RISING_ACCEL_KMH_PER_SEC : undefined),
          decelKmhPerSec: signalTargetKmh
            ? FREE_SIGNAL_CURVE_DECEL_KMH_PER_SEC
            : (rampGovernsCap ? FREE_RAMP_DECEL_KMH_PER_SEC : undefined),
          engineOn: freeEngineOn,
          reverseAllowed: !freeGps.dwell,
          deltaTime
        });
      currentSpeedKmh = cruiseStep.speedKmh;
      freeCruiseEngaged = cruiseStep.engaged;
      freeReverseWaitSec = cruiseStep.reverseWaitSec || 0;
      freeReverseEngaged = Boolean(cruiseStep.reverseEngaged);
      freeReverseArmed = Boolean(cruiseStep.reverseArmed);
      freeReverseReleasePending = Boolean(cruiseStep.reverseReleasePending);
      freeBrakeDecelKmhPerSec = cruiseStep.brakeDecelKmhPerSec || 0;
      freeWaitingAccelerate = Boolean(cruiseStep.waitingAccelerate);
      if (freeCurveRecovering && !keysPressed.Up && !keysPressed.Down &&
          currentSpeedKmh >= freeCruise - 0.05) {
        freeCurveRecovering = false;
      }
    }

    if (currentSpeedKmh > freeCap) {
      const capDecel = signalTargetKmh
        ? FREE_SIGNAL_CURVE_DECEL_KMH_PER_SEC
        : (rampGovernsCap ? FREE_RAMP_DECEL_KMH_PER_SEC : 42);
      currentSpeedKmh = Math.max(freeCap, currentSpeedKmh - capDecel * deltaTime);
    }

    const absSpeed = Math.abs(currentSpeedKmh);
    if (freeGps.tripStats && absSpeed > freeGps.tripStats.maxSpeedKmh) {
      freeGps.tripStats.maxSpeedKmh = absSpeed;
    }

    // Direção do Modo Livre: toque leve é filtrado para não fazer
    // zigue-zague; comando firme nas laterais continua mandando.
    // Com rota GPS e comando leve, uma assistência suave ajuda a
    // manter faixa/traçado sem tirar o controle dele.
    freeTapImpulseRate *= Math.exp(-FREE_TAP_DECAY_PER_SEC * deltaTime);
    if (Math.abs(freeTapImpulseRate) < 1.2) freeTapImpulseRate = 0;

    const wheelRate = freeWheelHeld
      ? freeWheelSteerRateDegPerSec(freeWheelHeldAngleDeg, currentSpeedKmh) : 0;
    // Volante/controle do PS4: eixo analógico entra pela mesma curva
    // aprovada do volante de toque (zona morta + resposta macia), sem
    // mudar direção de celular/computador.
    const ps4WheelRate = ps4SteerAxis
      ? freeWheelSteerRateDegPerSec(
          ps4SteerAxis * FREE_WHEEL_MAX_ANGLE_DEG, currentSpeedKmh)
      : 0;
    const steerCap = freeSteerRateCapDegPerSec(currentSpeedKmh);
    const commandRate = Math.max(-steerCap,
      Math.min(steerCap, freeTapImpulseRate + wheelRate + ps4WheelRate));
    if (currentSpeedKmh > 5 &&
        Math.abs(commandRate) > steerCap * FREE_STEER_LIGHT_FRACTION) {
      // Só virada intencional mantém a redução automática de curva.
      freeCurveSlowTimer = FREE_CURVE_HOLD_SEC;
      freeCurveRecovering = false;
    }

    let laneAssistRate = 0;
    if (freeEngineOn && freeGps.active && !freeGps.dwell &&
        Array.isArray(freeGps.coords) && freeGps.coords.length > 1) {
      const routeHere = coordAtFreeGpsProgress(freeGps.progressMeters);
      const lookaheadMeters = Math.max(16,
        Math.min(42, Math.abs(currentSpeedKmh) * 0.32));
      const routeAhead = coordAtFreeGpsProgress(
        freeGps.progressMeters + lookaheadMeters);
      if (routeHere && routeAhead) {
        const cosLat = Math.max(0.1, Math.cos(busLat * Math.PI / 180));
        const dx = (busLng - routeHere.coord[0]) * 111320 * cosLat;
        const dy = (busLat - routeHere.coord[1]) * 111320;
        const routeRad = routeAhead.bearing * Math.PI / 180;
        const lateralMeters = dx * Math.cos(routeRad) -
          dy * Math.sin(routeRad);
        laneAssistRate = freeLaneAssistRateDegPerSec({
          speedKmh: currentSpeedKmh,
          commandRateDegPerSec: commandRate,
          wheelHeld: freeWheelHeld,
          wheelAngleDeg: freeWheelHeldAngleDeg,
          distanceToRouteMeters: freeGps.distanceToRouteMeters,
          lateralMeters,
          routeBearingDeg: routeAhead.bearing,
          vehicleHeadingDeg: vehicleHeading,
          reverseEngaged: freeReverseEngaged
        });
      }
    }

    const rawTargetRate = Math.max(-steerCap,
      Math.min(steerCap, commandRate + laneAssistRate));
    freeSteerRate = freeSteerRateStepKmh(
      freeSteerRate, rawTargetRate, deltaTime, currentSpeedKmh);

    if (absSpeed > 0.05) {
      const reverseDirFactor = currentSpeedKmh < -0.5 ? -1 : 1;
      vehicleHeading = (vehicleHeading + freeSteerRate * reverseDirFactor * deltaTime + 360) % 360;

      const speedMps = (currentSpeedKmh / 3.6) * speedMultiplier;
      const metersToMove = speedMps * deltaTime;
      const metersPerDegreeLat = 111320;
      const cosLat = Math.max(0.1, Math.cos(busLat * (Math.PI / 180)));
      const metersPerDegreeLng = 111320 * cosLat;

      const rad = (vehicleHeading * Math.PI) / 180;
      busLng += (metersToMove * Math.sin(rad)) / metersPerDegreeLng;
      busLat += (metersToMove * Math.cos(rad)) / metersPerDegreeLat;
      // Odômetro da rampa: só conta andando para frente. Pausa congela
      // o gameLoop, então sair e voltar não avança a rampa sozinho.
      if (currentSpeedKmh > 0) {
        freeRampDistanceMeters += Math.max(0, metersToMove);
      }
    }

    renderLng = busLng;
    renderLat = busLat;
    busWorldHeading = vehicleHeading;

    updateFreeGpsNavigation(deltaTime, now);
  }

  const distStep = getMetersBetween(prev, [busLng, busLat]) / 1000;
  if (!isNaN(distStep)) {
    distanceCoveredKm += distStep;
  }

  checkRouteProgressAlerts();

  if (currentGameMode === 'line') {
    updateNextStopBanner(getRouteProgressMeters(currentSegIndex, segProgressMeters));
  } else {
    nextStopBanner.style.display = 'none';
  }

  const closestRouteInfo = currentGameMode === 'line'
    ? findClosestPointOnRoute(renderLng, renderLat)
    : null;
  const upcomingTurn = currentGameMode === 'line'
    ? updateGuidanceArrowsAndRadius(closestRouteInfo, now)
    : null;

  const distFormatted = `${distanceCoveredKm.toFixed(2)} km`;
  const isReversing = currentSpeedKmh < -0.5;
  const speedRounded = Math.round(Math.abs(currentSpeedKmh));
  const speedDisplay = isReversing ? `R ${speedRounded}` : `${speedRounded}`;

  if (distFormatted !== lastHudKmText) {
    lastHudKmText = distFormatted;
    document.getElementById('kmCoveredDisplay').textContent = distFormatted;
    document.getElementById('miniKmDisplay').textContent = distFormatted;
  }
  if (speedDisplay !== lastHudSpeedText) {
    lastHudSpeedText = speedDisplay;
    document.getElementById('speedValue').textContent = speedDisplay;
    document.getElementById('miniSpeedDisplay').textContent = speedDisplay;
  }
  updateFreeCruiseIndicator();

  // Visão "Motorista" = câmera baixa, dentro do ônibus, olhando para a frente
  // (a mesma câmera serve aos dois módulos: linha e livre)
  const isDriverView = currentViewMode === 'driver';
  const isFrontView = currentViewMode === 'front';

  const rawTargetBearing = currentGameMode === 'line' ? smoothHeading : vehicleHeading;
  const cameraDiffDeg = normalizeSignedAngle(rawTargetBearing - currentCameraBearing);
  // Zona morta: pertinho do alvo, trava nele em vez de ficar oscilando
  if (Math.abs(cameraDiffDeg) < 0.05) {
    currentCameraBearing = rawTargetBearing;
  } else if (isDriverView) {
    // Na curva, a câmera vira junto/antes do ônibus (lead de até 6° além do
    // rumo, no sentido do giro) e responde mais rápido quanto maior a
    // diferença: assim o traçado continua na tela durante a curva.
    const effectiveTargetBearing = (rawTargetBearing + cameraLeadDeg(cameraDiffDeg) + 360) % 360;
    const bearingFactor = 1 - Math.exp(-cameraBearingRate(cameraDiffDeg) * deltaTime);
    currentCameraBearing = lerpHeading(currentCameraBearing, effectiveTargetBearing, bearingFactor);
  } else {
    currentCameraBearing = lerpHeading(currentCameraBearing, rawTargetBearing, 10.0 * deltaTime);
  }

  updateSameDirTraffic(deltaTime, now, upcomingTurn);

  // Motor ligado com o jogo aberto (marcha lenta parado), nos dois módulos.
  // No Modo Livre, ônibus desligado = motor e som parados.
  const engineActive = setupModal.style.display === 'none' && !isLineFinished &&
    (currentGameMode !== 'free' || freeEngineOn);
  updateEngineSound(
    currentSpeedKmh,
    engineActive && (holdBoostActive || Boolean(keysPressed.Up)),
    engineActive,
    engineActive && Boolean(keysPressed.Down)
  );
  updateBrakeSound(engineActive && Boolean(keysPressed.Down) && engineSoundEnabled && !document.hidden, currentSpeedKmh);

  const currentCoords = [renderLng, renderLat];
  if (busMarker && shouldUpdateMarker(currentCoords, busWorldHeading, lastAppliedBusMarker)) {
    busMarker.setLngLat(currentCoords);
    busMarker.setRotation(busWorldHeading);
    lastAppliedBusMarker = { coords: [...currentCoords], rotation: busWorldHeading };
  }
  if (letreiroMarker) {
    if (!lastAppliedLetreiroCoords || getMetersBetween(currentCoords, lastAppliedLetreiroCoords) > 0.1) {
      letreiroMarker.setLngLat(currentCoords);
      lastAppliedLetreiroCoords = [...currentCoords];
    }
    const letreiroDisplay = isFrontViewActive ? 'block' : 'none';
    if (letreiroMarker.getElement().style.display !== letreiroDisplay) {
      letreiroMarker.getElement().style.display = letreiroDisplay;
    }
  }

  // Esconde o ônibus e o letreiro na visão do motorista, porque a câmera está dentro dele
  const busEl = busMarker ? busMarker.getElement() : null;
  if (busEl) {
    const busDisplay = (isDriverView || isFrontView) ? 'none' : '';
    if (busEl.style.display !== busDisplay) busEl.style.display = busDisplay;
  }
  if (letreiroMarker && letreiroMarker.getElement().style.display !== 'none') {
    letreiroMarker.getElement().style.display = 'none';
  }

  // Painel e para-brisa da cabine só aparecem na visão do motorista
  cockpitOverlay.classList.toggle('active', isDriverView);
  driverHeadlightCone.classList.toggle('active',
    isDriverView && (isNightMode || document.body.classList.contains('free-headlights-on')));

  // Antecipação do olhar na curva: só bearing, sem zoom/pitch dinâmicos.
  // Na Rota inteira preta e na vista Frente não entra; ao voltar,
  // recomeça do rumo normal e transiciona de novo.
  if (currentViewMode === 'overview' || isFrontView) {
    cameraFeelState = createCameraFeelState();
  } else {
    const cameraFeelTurn = currentGameMode === 'line'
      ? upcomingTurn
      : (typeof freeGps !== 'undefined' && freeGps.active &&
          Array.isArray(freeGps.coords) && freeGps.coords.length > 2 &&
          freeGps.distanceToRouteMeters <= FREE_GPS_OFF_ROUTE_METERS
          ? nextTurnOnFreeGpsRoute(
              freeGps.coords, freeGps.cumulativeMeters,
              freeGps.progressMeters, 220)
          : null);
    cameraFeelState = cameraFeelStep(cameraFeelState, {
      enabled: cameraFeelEnabled,
      viewMode: currentViewMode,
      speedKmh: currentSpeedKmh,
      turn: cameraFeelTurn,
      steerRateDegPerSec: currentGameMode === 'free' && !cameraFeelTurn
        ? freeSteerRate : null,
      deltaTime
    });
  }

  // Câmera fixa aprovada: Motorista sempre 19,95/80° com centro 15 m
  // à frente; Longe sempre 18,85 (Linha) ou 19,25 (Livre), pitch 25° e
  // centro no ônibus. Velocidade, aceleração, freio e curva não mudam
  // zoom, pitch nem centro; só o bearing pode antecipar a curva.
  const cameraBearingWithCurveLead =
    (currentCameraBearing + cameraFeelState.bearingLeadDeg + 360) % 360;
  const fixedCameraZoom = isDriverView ? ZOOM_NEAR_LEVEL : farZoomLevelForMode();
  const fixedCameraPitch = isDriverView ? DRIVER_EYE_PITCH : 25;
  const fixedCameraLookaheadMeters = isDriverView ? DRIVER_LOOKAHEAD_METERS : 0;
  let desiredCamera = {
    center: fixedCameraLookaheadMeters > 0
      ? offsetLngLatAhead(
          renderLng, renderLat, cameraBearingWithCurveLead,
          fixedCameraLookaheadMeters)
      : currentCoords,
    bearing: cameraBearingWithCurveLead,
    pitch: fixedCameraPitch,
    zoom: fixedCameraZoom
  };
  if (isFrontView) {
    // Câmera à frente do ônibus, olhando para ele: centro adiante
    // no rumo da viagem e bearing invertido. O desenho frontal
    // detalhado fica sobreposto; a rua real continua atrás.
    desiredCamera = {
      center: offsetLngLatAhead(
        renderLng, renderLat, rawTargetBearing, FRONT_CAMERA_AHEAD_METERS),
      bearing: (currentCameraBearing + 180) % 360,
      pitch: 64,
      zoom: ZOOM_FRONT_LEVEL
    };
    const shift = Math.max(-26, Math.min(26, -cameraDiffDeg * 1.2));
    const lean = Math.max(-3, Math.min(3, cameraDiffDeg * 0.12));
    frontViewOverlay.style.setProperty('--front-shift', shift.toFixed(1) + 'px');
    frontViewOverlay.style.setProperty('--front-lean', lean.toFixed(2) + 'deg');
  }
  updateRealBusScale(renderLat, playerBusSizeMultiplier());
  if (currentViewMode !== 'overview' && shouldUpdateCamera(desiredCamera, lastAppliedCamera)) {
    map.jumpTo(desiredCamera);
    lastAppliedCamera = { ...desiredCamera, center: [...desiredCamera.center] };
  }

  if (!isLineFinished && !gameIsPaused()) {
    animationFrameId = requestAnimationFrame(gameLoop);
  }
}

function offsetLngLatAhead(lng, lat, bearingDeg, meters) {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111320;
  const dLng = (meters * Math.sin(rad)) / (111320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return [lng + dLng, lat + dLat];
}

// Enquadra a rota inteira no mapa (Modo Linha: trajeto da linha;
// Modo Livre: rota GPS quando houver). Não pausa a viagem.
function fitWholeRouteOnMap() {
  const coords = (currentGameMode === 'line' && Array.isArray(activePath) && activePath.length > 1)
    ? activePath
    : (typeof freeGps !== 'undefined' && freeGps && Array.isArray(freeGps.coords) && freeGps.coords.length > 1
        ? freeGps.coords : null);
  if (!map || !coords) return false;
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
  for (const c of coords) {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    if (c[0] < minLng) minLng = c[0];
    if (c[0] > maxLng) maxLng = c[0];
    if (c[1] < minLat) minLat = c[1];
    if (c[1] > maxLat) maxLat = c[1];
  }
  if (!Number.isFinite(minLng)) return false;
  try {
    map.fitBounds([[minLng, minLat], [maxLng, maxLat]], {
      padding: 48, bearing: 0, pitch: 0, duration: 700
    });
    lastAppliedCamera = null; // ao voltar p/ Motorista/Longe, a câmera retoma o ônibus
    return true;
  } catch (e) { return false; }
}

function setViewMode(mode) {
  const nextMode = (mode === 'driver' || mode === 'overview' || mode === 'front')
    ? mode : 'far';
  if (nextMode === 'overview' && currentViewMode !== 'overview') {
    routeMapPreviousViewMode = previousViewModeOrFar(currentViewMode);
  }
  if (nextMode === 'front' && currentViewMode !== 'front' &&
      currentViewMode !== 'overview') {
    frontPreviousViewMode = previousViewModeOrFar(currentViewMode);
  }
  currentViewMode = nextMode;
  currentZoomLevel = currentViewMode === 'driver'
    ? ZOOM_NEAR_LEVEL
    : (currentViewMode === 'front' ? ZOOM_FRONT_LEVEL : farZoomLevelForMode());
  document.getElementById('btnZoomNear')?.classList.toggle('active', currentViewMode === 'driver');
  document.getElementById('btnZoomFar')?.classList.toggle('active', currentViewMode === 'far');
  document.getElementById('btnZoomFront')?.classList.toggle('active', currentViewMode === 'front');
  document.getElementById('btnZoomRoute')?.classList.toggle('active', currentViewMode === 'overview');
  document.getElementById('btnRouteOverviewTop')?.classList.toggle('active', currentViewMode === 'overview');
  if (currentViewMode === 'overview') {
    // Tela preta esquemática: não enquadra o satélite nem baixa tiles
    // novos para mostrar a rota. A viagem segue atrás do overlay.
    closeFrontView();
    openRouteMap();
  } else if (currentViewMode === 'front') {
    closeRouteMap();
    openFrontView();
    lastAppliedCamera = null; // câmera vai para a frente do ônibus
  } else {
    closeRouteMap();
    closeFrontView();
    lastAppliedCamera = null; // câmera retoma o ônibus na vista aprovada
  }
}

document.getElementById('btnZoomNear').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});

document.getElementById('btnZoomFar').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
});
document.getElementById('btnZoomFront')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('front');
});

document.getElementById('btnZoomRoute')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('overview');
});

document.getElementById('btnRouteOverviewTop')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('overview');
});

window.addEventListener('keydown', (e) => {
  if (gameIsPaused()) return;
  if (['ArrowUp', 'KeyW'].includes(e.code)) {
    if (!keysPressed.Up) {
      handleAccelerate();
      if (currentGameMode === 'free' && freeEngineOn) freeCruiseEngaged = true;
    }
    keysPressed.Up = true;
    document.getElementById('btnDpadUp')?.classList.add('pressed');
    document.getElementById('btnFreeUp')?.classList.add('pressed');
    document.getElementById('btnFreePedalAccel')?.classList.add('pressed');
  }
  if (['ArrowDown', 'KeyS'].includes(e.code)) {
    keysPressed.Down = true;
    document.getElementById('btnDpadDown')?.classList.add('pressed');
    document.getElementById('btnFreeDown')?.classList.add('pressed');
    document.getElementById('btnFreePedalBrake')?.classList.add('pressed');
  }
  if (['ArrowLeft', 'KeyA'].includes(e.code)) {
    if (!e.repeat && !keysPressed.Left) { triggerFreeTapSteer(-1); setFreeWheelAngle(-28, false); }
    keysPressed.Left = true;
    document.getElementById('btnDpadLeft')?.classList.add('pressed');
    document.getElementById('btnFreeLeft')?.classList.add('pressed');
    document.getElementById('btnFreeWheelLeft')?.classList.add('pressed');
  }
  if (['ArrowRight', 'KeyD'].includes(e.code)) {
    if (!e.repeat && !keysPressed.Right) { triggerFreeTapSteer(1); setFreeWheelAngle(28, false); }
    keysPressed.Right = true;
    document.getElementById('btnDpadRight')?.classList.add('pressed');
    document.getElementById('btnFreeRight')?.classList.add('pressed');
    document.getElementById('btnFreeWheelRight')?.classList.add('pressed');
  }
});

window.addEventListener('keyup', (e) => {
  if (['ArrowUp', 'KeyW'].includes(e.code)) {
    keysPressed.Up = false;
    document.getElementById('btnDpadUp')?.classList.remove('pressed');
    document.getElementById('btnFreeUp')?.classList.remove('pressed');
    document.getElementById('btnFreePedalAccel')?.classList.remove('pressed');
  }
  if (['ArrowDown', 'KeyS'].includes(e.code)) {
    keysPressed.Down = false;
    document.getElementById('btnDpadDown')?.classList.remove('pressed');
    document.getElementById('btnFreeDown')?.classList.remove('pressed');
    document.getElementById('btnFreePedalBrake')?.classList.remove('pressed');
  }
  if (['ArrowLeft', 'KeyA'].includes(e.code)) {
    keysPressed.Left = false;
    document.getElementById('btnDpadLeft')?.classList.remove('pressed');
    document.getElementById('btnFreeLeft')?.classList.remove('pressed');
    document.getElementById('btnFreeWheelLeft')?.classList.remove('pressed');
    if (!keysPressed.Right) setFreeWheelAngle(0, true);
  }
  if (['ArrowRight', 'KeyD'].includes(e.code)) {
    keysPressed.Right = false;
    document.getElementById('btnDpadRight')?.classList.remove('pressed');
    document.getElementById('btnFreeRight')?.classList.remove('pressed');
    document.getElementById('btnFreeWheelRight')?.classList.remove('pressed');
    if (!keysPressed.Left) setFreeWheelAngle(0, true);
  }
});


// ============================================================
// MODO TV / PS4 — interface grande, controle/volante e diagnóstico
// Honesto: o PS4 não instala este app. O teste é abrir o link com
// ?ps4=1 no Navegador de Internet do PS4. Se o navegador expuser o
// controle/volante pela Gamepad API, ele dirige; se não expuser, o
// diagnóstico mostra isso e o DualShock ainda navega como teclado.
// ============================================================
const ps4Style = document.createElement('style');
ps4Style.textContent = `
  body.ps4-mode .setup-modal-overlay { padding: 4vh 4vw; }
  body.ps4-mode .setup-card { width: min(1120px, 94vw); max-width: 94vw; max-height: 92vh; padding: 34px 40px; }
  body.ps4-mode .setup-card h2 { font-size: 2.5rem; margin-bottom: 22px; }
  body.ps4-mode .btn-mode-select, body.ps4-mode .btn-start-sim,
  body.ps4-mode .btn-back-menu, body.ps4-mode .btn-add-stop,
  body.ps4-mode .btn-save-free-route { min-height: 68px; font-size: 1.4rem; padding: 16px 22px; }
  body.ps4-mode .form-group label { font-size: 1.2rem; }
  body.ps4-mode .form-group select, body.ps4-mode .form-group input,
  body.ps4-mode .free-saved-routes input { font-size: 1.25rem; padding: 14px 16px; min-height: 58px; }
  body.ps4-mode .mobile-top-bar { font-size: 1.3rem; padding: 14px 18px; gap: 18px; }
  body.ps4-mode .hud { width: 380px; font-size: 1.15rem; }
  body.ps4-mode .hud button { min-height: 54px; font-size: 1.1rem; }
  body.ps4-mode .speedometer-container { font-size: 2rem; padding: 16px 22px; }
  body.ps4-mode .game-pause-card { transform: scale(1.35); }
  body.ps4-mode .btn-free-signal { width: 84px; height: 68px; font-size: 1.2rem; }
  body.ps4-mode .btn-pause-game { font-size: 1.15rem; padding: 14px 20px; }
  body.ps4-mode :focus { outline: 4px solid #f59e0b !important; outline-offset: 3px; }
  body.ps4-mode.touch-device .free-touch-controls { display: none !important; }
  body.ps4-mode.touch-device .free-desktop-controls { display: flex !important; }
  .ps4-menu-button { width: 100%; margin-top: 14px; min-height: 52px; border-radius: 14px;
    border: 1px solid rgba(125,211,252,.55); background: rgba(8,47,73,.72);
    color: #e0f2fe; font-size: 1rem; font-weight: 700; cursor: pointer; }
  .ps4-diagnostic { position: fixed; left: 18px; bottom: 18px; z-index: 10050;
    width: min(520px, calc(100vw - 36px)); max-height: 72vh; overflow: auto;
    background: rgba(2,6,23,.92); color: #e2e8f0; border: 1px solid rgba(245,158,11,.65);
    border-radius: 18px; padding: 16px 18px; font-size: 1rem; line-height: 1.45;
    box-shadow: 0 18px 50px rgba(0,0,0,.5); display: none; }
  .ps4-diagnostic.visible { display: block; }
  .ps4-diagnostic h3 { margin: 0 0 8px; font-size: 1.35rem; color: #fbbf24; }
  .ps4-diagnostic code { color: #7dd3fc; word-break: break-word; }
  .ps4-diagnostic .ps4-axis-row { display: grid; grid-template-columns: 92px 1fr 58px;
    gap: 10px; align-items: center; margin: 5px 0; }
  .ps4-diagnostic .ps4-axis-track { height: 14px; background: #1e293b; border-radius: 999px; position: relative; }
  .ps4-diagnostic .ps4-axis-fill { position: absolute; top: 0; bottom: 0; background: #f59e0b; border-radius: 999px; }
  .ps4-float-button { position: fixed; left: 18px; top: 18px; z-index: 10049; display: none;
    min-height: 52px; padding: 10px 16px; border-radius: 999px; border: 1px solid rgba(245,158,11,.7);
    background: rgba(2,6,23,.85); color: #fde68a; font-size: 1rem; font-weight: 800; cursor: pointer; }
  body.ps4-mode .ps4-float-button { display: inline-flex; align-items: center; }
`;
document.head.appendChild(ps4Style);

const ps4DiagnosticPanel = document.createElement('section');
ps4DiagnosticPanel.className = 'ps4-diagnostic';
ps4DiagnosticPanel.id = 'ps4DiagnosticPanel';
ps4DiagnosticPanel.setAttribute('aria-live', 'polite');
document.body.appendChild(ps4DiagnosticPanel);

const ps4FloatButton = document.createElement('button');
ps4FloatButton.type = 'button';
ps4FloatButton.className = 'ps4-float-button';
ps4FloatButton.id = 'btnPs4Diagnostic';
ps4FloatButton.textContent = '🎮 PS4/TV: diagnóstico';
document.body.appendChild(ps4FloatButton);

const ps4MenuButton = document.createElement('button');
ps4MenuButton.type = 'button';
ps4MenuButton.className = 'ps4-menu-button';
ps4MenuButton.id = 'btnTogglePs4Mode';
document.getElementById('cardMainMenu')?.appendChild(ps4MenuButton);

let ps4DiagnosticVisible = false;
let ps4PadConnected = false;
let ps4PadId = '';
let ps4PadMapping = '';
let ps4PadState = {};
let ps4PadPrevButtons = [];
let ps4PadOwned = { Up: false, Down: false, Left: false, Right: false };
let ps4LastAction = 'nenhuma ainda';
let ps4PollTimer = null;
let ps4LastDiagnosticAtMs = 0;

function ps4GamepadApiAvailable() {
  return Boolean(navigator && typeof navigator.getGamepads === 'function');
}
function ps4ReadGamepad() {
  if (!ps4GamepadApiAvailable()) return null;
  try {
    const pads = navigator.getGamepads() || [];
    for (const pad of pads) {
      if (pad && pad.connected) return pad;
    }
  } catch (e) {}
  return null;
}
function ps4ClearPadInputs() {
  for (const key of ['Up', 'Down', 'Left', 'Right']) {
    if (ps4PadOwned[key]) keysPressed[key] = false;
    ps4PadOwned[key] = false;
  }
  ps4SteerAxis = 0;
  ps4PadState = {};
  ps4PadPrevButtons = [];
}
function ps4SetOwnedKey(key, pressed) {
  if (pressed && !ps4PadOwned[key]) {
    ps4PadOwned[key] = true;
    if (key === 'Up') {
      handleAccelerate();
      if (currentGameMode === 'free' && freeEngineOn) freeCruiseEngaged = true;
    }
    keysPressed[key] = true;
  } else if (!pressed && ps4PadOwned[key]) {
    ps4PadOwned[key] = false;
    keysPressed[key] = false;
  }
}
function ps4VisibleFocusables() {
  const root = gameIsPaused()
    ? gamePauseOverlay
    : (setupModal.style.display !== 'none' ? setupModal : null);
  if (!root) return [];
  return Array.from(root.querySelectorAll(
    'button, select, input, a[href], [tabindex]')).filter((el) => {
    if (el.disabled || el.type === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      getComputedStyle(el).visibility !== 'hidden';
  });
}
function ps4MoveMenuFocus(dir) {
  const items = ps4VisibleFocusables();
  if (!items.length) return false;
  const current = items.indexOf(document.activeElement);
  const next = current < 0
    ? (dir > 0 ? 0 : items.length - 1)
    : (current + dir + items.length) % items.length;
  items[next].focus({ preventScroll: false });
  ps4LastAction = 'foco do menu';
  return true;
}
function ps4ConfirmMenuFocus() {
  const items = ps4VisibleFocusables();
  const el = items.includes(document.activeElement)
    ? document.activeElement : items[0];
  if (!el) return false;
  el.focus({ preventScroll: false });
  if (el.tagName === 'BUTTON' || el.tagName === 'A') el.click();
  ps4LastAction = 'confirmar (X)';
  return true;
}
function ps4BackMenu() {
  const back = Array.from(setupModal.querySelectorAll('.btn-back-menu'))
    .find((el) => el.getBoundingClientRect().height > 0);
  if (back) { back.click(); ps4LastAction = 'voltar (Círculo)'; return true; }
  return false;
}
function ps4AxisBarHtml(label, value) {
  const v = Math.max(-1, Math.min(1, Number(value) || 0));
  const left = v < 0 ? 50 + v * 50 : 50;
  const width = Math.abs(v) * 50;
  return `<div class="ps4-axis-row"><span>${label}</span>` +
    `<span class="ps4-axis-track"><span class="ps4-axis-fill" ` +
    `style="left:${left}%;width:${width}%"></span></span>` +
    `<strong>${v.toFixed(2)}</strong></div>`;
}
function ps4RenderDiagnostic(pad, mapped) {
  const now = performance.now();
  if (!ps4DiagnosticVisible || now - ps4LastDiagnosticAtMs < 120) return;
  ps4LastDiagnosticAtMs = now;
  const api = ps4GamepadApiAvailable();
  const axes = pad && Array.isArray(pad.axes) ? pad.axes : [];
  const state = mapped ? mapped.state : {};
  const status = !api
    ? '⚠️ Este navegador não expõe a Gamepad API. Use o DualShock como teclado: direcional navega, X confirma e as setas dirigem.'
    : (pad
      ? '✅ Controle/volante detectado. Mexa no volante e nos pedais para ver os valores mudarem.'
      : '⏳ Nenhum controle detectado ainda. Conecte por USB, aperte qualquer botão do controle/volante e confira aqui.');
  ps4DiagnosticPanel.innerHTML = `
    <h3>🎮 Diagnóstico PS4/TV</h3>
    <p>${status}</p>
    <p><strong>Aparelho:</strong> <code>${pad ? String(pad.id || 'sem nome').slice(0, 90) : '—'}</code><br>
    <strong>Mapeamento:</strong> ${pad ? (pad.mapping || 'não padrão') : '—'} ·
    <strong>Última ação:</strong> ${ps4LastAction}</p>
    ${ps4AxisBarHtml('Direção', state.steerAxis || 0)}
    ${ps4AxisBarHtml('Eixo 1', axes[1] || 0)}
    ${ps4AxisBarHtml('Eixo 2', axes[2] || 0)}
    <p><strong>Acelerador R2:</strong> ${Math.round((state.accelValue || 0) * 100)}% ·
    <strong>Freio L2:</strong> ${Math.round((state.brakeValue || 0) * 100)}%<br>
    <strong>Botões apertados:</strong> ${(state.pressedButtons || []).join(', ') || 'nenhum'}</p>
    <p><strong>Comandos:</strong> volante/direcional dirige · R2 acelera · L2 freia
    (ré: freia, solta e aperta L2 de novo segurando) · L1/R1 setas ·
    Quadrado buzina · Triângulo liga/desliga · Círculo troca a vista ·
    Options pausa · Share mostra/esconde este painel.</p>
    <p><strong>No PS4:</strong> abra o Navegador de Internet e digite o link do
    simulador com <code>?ps4=1</code> no final. Não é instalação: roda no navegador.</p>`;
}
function ps4SetDiagnosticVisible(visible) {
  ps4DiagnosticVisible = Boolean(visible);
  ps4DiagnosticPanel.classList.toggle('visible', ps4DiagnosticVisible);
  ps4LastDiagnosticAtMs = 0;
  ps4RenderDiagnostic(ps4ReadGamepad(), null);
}
function ps4ApplyPad(mapped, pad) {
  const { state, edges } = mapped;
  const inMenu = setupModal.style.display !== 'none';
  const paused = gameIsPaused();
  const dpad = {
    left: state.pressedButtons.includes(14),
    right: state.pressedButtons.includes(15),
    up: state.pressedButtons.includes(12),
    down: state.pressedButtons.includes(13)
  };
  const dpadEdge = (key, index) => state.pressedButtons.includes(index) &&
    !ps4PadPrevButtons.includes(index);

  if (edges.diagnostic) {
    ps4SetDiagnosticVisible(!ps4DiagnosticVisible);
    ps4LastAction = 'diagnóstico (Share)';
  }

  if (inMenu) {
    ps4ClearPadInputs();
    if (dpadEdge('down', 13) || dpadEdge('right', 15)) ps4MoveMenuFocus(1);
    if (dpadEdge('up', 12) || dpadEdge('left', 14)) ps4MoveMenuFocus(-1);
    if (edges.confirm) ps4ConfirmMenuFocus();
    if (edges.view) ps4BackMenu();
    return;
  }

  if (paused) {
    ps4ClearPadInputs();
    if (edges.pause || edges.confirm) {
      resumeGame();
      ps4LastAction = 'continuar de onde estava';
    }
    return;
  }

  if (!isGameSessionActiveForPause()) {
    ps4ClearPadInputs();
    return;
  }

  ps4SteerAxis = currentGameMode === 'free' ? state.steerAxis : 0;
  if (currentGameMode === 'free' && !freeWheelHeld) {
    setFreeWheelAngle(ps4SteerAxis * 55, ps4SteerAxis === 0);
  }
  ps4SetOwnedKey('Up', state.up);
  ps4SetOwnedKey('Down', state.down);
  ps4SetOwnedKey('Left', state.left);
  ps4SetOwnedKey('Right', state.right);
  if (currentGameMode === 'free') {
    if (dpadEdge('left', 14)) triggerFreeTapSteer(-1);
    if (dpadEdge('right', 15)) triggerFreeTapSteer(1);
  }
  if (edges.horn) { honk(); ps4LastAction = 'buzina (Quadrado)'; }
  if (edges.signalLeft) { setFreeTurnSignal(-1); ps4LastAction = 'seta esquerda (L1)'; }
  if (edges.signalRight) { setFreeTurnSignal(1); ps4LastAction = 'seta direita (R1)'; }
  if (edges.ignition && currentGameMode === 'free') {
    setFreeEngineOn(!freeEngineOn);
    ps4LastAction = freeEngineOn ? 'ligar (Triângulo)' : 'desligar (Triângulo)';
  }
  if (edges.view) {
    setViewMode(ps4NextViewMode(currentViewMode));
    ps4LastAction = 'trocar vista (Círculo)';
  }
  if (edges.pause) {
    pauseGame('manual');
    ps4LastAction = 'pausar (Options)';
  }
  if (state.up) ps4LastAction = 'acelerar';
  else if (state.down) ps4LastAction = 'frear';
  else if (Math.abs(state.steerAxis) > 0.2) ps4LastAction = 'direção';
}
function ps4PollGamepad() {
  const pad = ps4ReadGamepad();
  ps4PadConnected = Boolean(pad);
  ps4PadId = pad ? String(pad.id || '') : '';
  ps4PadMapping = pad ? String(pad.mapping || '') : '';
  if (!pad) {
    if (ps4PadState && Object.keys(ps4PadState).length) ps4ClearPadInputs();
    ps4RenderDiagnostic(null, null);
    return;
  }
  const mapped = ps4MapGamepad(
    { axes: Array.from(pad.axes || []),
      buttons: Array.from(pad.buttons || []).map((b) => ({
        value: Number(b.value) || 0, pressed: Boolean(b.pressed)
      })) },
    ps4PadState);
  ps4ApplyPad(mapped, pad);
  ps4PadPrevButtons = mapped.state.pressedButtons.slice();
  ps4PadState = mapped.state;
  ps4RenderDiagnostic(pad, mapped);
}
function ps4StartPolling() {
  if (ps4PollTimer) return;
  ps4PollTimer = setInterval(ps4PollGamepad, 33);
}
function ps4UpdateMenuButton() {
  ps4MenuButton.textContent = ps4ModeEnabled
    ? '🎮 Modo TV/PS4: ligado (toque para desligar)'
    : '🎮 Modo TV/PS4: desligado (TV, controle e volante)';
  ps4MenuButton.setAttribute('aria-pressed', ps4ModeEnabled ? 'true' : 'false');
}
function setPs4ModeEnabled(enabled, silent = false) {
  ps4ModeEnabled = Boolean(enabled);
  document.body.classList.toggle('ps4-mode', ps4ModeEnabled);
  try {
    const url = new URL(location.href);
    if (ps4ModeEnabled) url.searchParams.set('ps4', '1');
    else url.searchParams.delete('ps4');
    history.replaceState(null, '', url.toString());
  } catch (e) {}
  try {
    if (typeof map !== 'undefined' && map &&
        typeof map.setPixelRatio === 'function') {
      map.setPixelRatio(economyModeEnabled() ? 1
        : Math.min(window.devicePixelRatio || 1, 1.5));
    }
  } catch (e) {}
  updateEconomyButton();
  ps4UpdateMenuButton();
  if (ps4ModeEnabled) {
    ps4StartPolling();
    ps4SetDiagnosticVisible(true);
    const first = document.getElementById('btnSelectFreeMode') ||
      document.getElementById('btnSelectLineMode');
    if (setupModal.style.display !== 'none' && first) {
      setTimeout(() => first.focus({ preventScroll: true }), 60);
    }
  } else {
    ps4SetDiagnosticVisible(false);
    ps4ClearPadInputs();
  }
  if (!silent && typeof showAlert === 'function') {
    showAlert(ps4ModeEnabled
      ? '🎮 Modo TV/PS4 ligado: economia ativa e diagnóstico na tela'
      : '🎮 Modo TV/PS4 desligado');
  }
}
ps4MenuButton.addEventListener('click', () => setPs4ModeEnabled(!ps4ModeEnabled));
ps4FloatButton.addEventListener('click', () =>
  ps4SetDiagnosticVisible(!ps4DiagnosticVisible));
window.addEventListener('gamepadconnected', (event) => {
  ps4PadConnected = true;
  ps4PadId = event.gamepad ? String(event.gamepad.id || '') : '';
  ps4StartPolling();
  if (ps4ModeEnabled) ps4SetDiagnosticVisible(true);
  if (typeof showAlert === 'function') {
    showAlert('🎮 Controle/volante detectado pelo navegador');
  }
});
window.addEventListener('gamepaddisconnected', () => {
  ps4PadConnected = false;
  ps4ClearPadInputs();
  ps4RenderDiagnostic(null, null);
});
// Controle do PS4 como teclado: no menu, setas movem o foco e
// Enter/Espaço confirma. Durante a viagem, as setas já dirigem.
window.addEventListener('keydown', (e) => {
  if (!ps4ModeEnabled || setupModal.style.display === 'none') return;
  const editing = /INPUT|SELECT|TEXTAREA/.test(
    document.activeElement ? document.activeElement.tagName : '');
  if (e.code === 'ArrowDown' || (!editing && e.code === 'ArrowRight')) {
    e.preventDefault();
    keysPressed.Down = false; keysPressed.Right = false;
    ps4MoveMenuFocus(1);
  } else if (e.code === 'ArrowUp' || (!editing && e.code === 'ArrowLeft')) {
    e.preventDefault();
    keysPressed.Up = false; keysPressed.Left = false;
    ps4MoveMenuFocus(-1);
  } else if (!editing && (e.code === 'Enter' || e.code === 'Space')) {
    e.preventDefault();
    ps4ConfirmMenuFocus();
  } else if (e.code === 'Escape') {
    ps4BackMenu();
  }
});
if (ps4ModeEnabled) setPs4ModeEnabled(true, true);
else ps4UpdateMenuButton();
