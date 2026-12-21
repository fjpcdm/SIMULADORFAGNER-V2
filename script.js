console.info('[Simulador] script.js versão 17 - visão do motorista com maior nitidez, manobra lateral sem escorregar');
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
const ECONOMY_CACHE_PREFIX = 'simulador_bus_cache_v1:';
const ECONOMY_MEMORY_CACHE = new Map();
let economyManualEnabled = false;
let economyAutoLowBattery = false;
let economyBatteryWatchStarted = false;
let lastRenderedFrameAtMs = 0;
let lastHudSpeedText = '';
let lastHudKmText = '';

function economyModeEnabled() {
  return Boolean(economyManualEnabled || economyAutoLowBattery);
}

function economyFrameIntervalMs(state = {}) {
  if (state.hidden) return Infinity;
  if (state.economy) return 1000 / 30;
  if (state.stopped) return 100;
  return 0;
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

async function cachedEconomyFetchJson(key, maxAgeMs, loader) {
  const cached = readEconomyCache(key, maxAgeMs);
  if (cached !== null && cached !== undefined) return cached;
  const value = await loader();
  if (value !== null && value !== undefined) writeEconomyCache(key, value);
  return value;
}

function updateEconomyButton() {
  const btn = document.getElementById('btnToggleEconomyMode');
  if (!btn) return;
  const enabled = economyModeEnabled();
  btn.classList.toggle('fast', enabled);
  btn.textContent = economyAutoLowBattery && !economyManualEnabled
    ? '🔋 Economia: automática (bateria baixa)'
    : `🔋 Economia: ${enabled ? 'ligada' : 'desligada'}`;
}

function setEconomyManualEnabled(enabled, silent = false) {
  economyManualEnabled = Boolean(enabled);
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
    top: 0;
    width: 50%;
    height: 100%;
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
    margin-bottom: 18px;
  }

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

  /* Visão 360 (2.5D): painel do carro + botões de face */
  .orbit360-panel {
    position: fixed; left: 50%; bottom: calc(150px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%); z-index: 999995; display: none;
    width: min(520px, 94vw); background: rgba(15,23,42,0.82);
    border: 1.5px solid rgba(56,189,248,0.65); border-radius: 16px;
    padding: 6px 10px 8px; box-shadow: 0 10px 28px rgba(0,0,0,0.6);
    color: #e2e8f0; text-align: center; touch-action: none; user-select: none;
  }
  .orbit360-panel.active { display: block; }
  .orbit360-stage { cursor: grab; }
  .orbit360-stage:active { cursor: grabbing; }
  .orbit360-stage svg { width: 100%; height: auto; max-height: 30vh; display: block; }
  .orbit360-label { font-weight: 800; font-size: 0.82rem; }
  .orbit360-hint { font-size: 0.68rem; color: #94a3b8; margin-bottom: 5px; }
  .orbit360-faces { display: flex; gap: 6px; }
  .orbit360-faces button {
    flex: 1; padding: 6px 2px; border-radius: 8px; border: 1px solid #60a5fa;
    background: rgba(59,130,246,0.8); color: #fff; font-weight: 700; font-size: 0.72rem; cursor: pointer;
  }
  .orbit360-faces button.active { background: #f59e0b; border-color: #fbbf24; color: #0f172a; }
  @media (max-height: 540px) and (orientation: landscape) {
    .orbit360-panel { bottom: calc(92px + env(safe-area-inset-bottom, 0px)); width: min(430px, 72vw); }
    .orbit360-stage svg { max-height: 34vh; }
  }

  /* Retrovisores funcionais na visão do motorista */
  .driver-mirrors { position: fixed; inset: 0; z-index: 999991; pointer-events: none; display: none; }
  .driver-mirrors.active { display: block; }
  .driver-mirror {
    position: absolute; top: 9%; width: min(168px, 24vw);
    background: #0b1220; border: 3px solid #111827; border-radius: 14px;
    box-shadow: 0 8px 22px rgba(0,0,0,0.75), inset 0 0 0 2px #475569;
    padding: 3px;
  }
  .driver-mirror.left { left: 7.5%; border-radius: 14px 20px 20px 14px; }
  .driver-mirror.right { right: 7.5%; border-radius: 20px 14px 14px 20px; }
  .driver-mirror canvas { width: 100%; height: auto; display: block; border-radius: 10px; background: #1c2b1e; }
  .driver-mirror-tag {
    position: absolute; bottom: 5px; left: 50%; transform: translateX(-50%);
    background: rgba(15,23,42,0.85); color: #e2e8f0; font-size: 0.6rem; font-weight: 800;
    padding: 1px 7px; border-radius: 7px; white-space: nowrap;
  }
  @media (max-width: 640px) {
    .driver-mirror { top: 11%; width: 27vw; }
    .driver-mirror.left { left: 6%; }
    .driver-mirror.right { right: 6%; }
  }

  @media (max-width: 768px) {
    .speedometer-container {
      display: none !important;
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
function renderWeatherFrame(nowMs = performance.now()) {
  const weatherVisible = currentWeatherMode === 'chuva' || currentWeatherMode === 'neblina';
  const interval = economyModeEnabled() ? 1000 / 20 : 1000 / 30;
  if (document.hidden || !weatherVisible || nowMs - lastWeatherFrameAtMs < interval) {
    if (!document.hidden) requestAnimationFrame(renderWeatherFrame);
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

  requestAnimationFrame(renderWeatherFrame);
}
requestAnimationFrame(renderWeatherFrame);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    lastWeatherFrameAtMs = 0;
    requestAnimationFrame(renderWeatherFrame);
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

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${stop.coords[1]}&lon=${stop.coords[0]}&zoom=17&addressdetails=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const addr = data.address || {};
    const road = addr.road || addr.pedestrian || addr.suburb || addr.neighbourhood || data.name || stop.nome;
    const label = road ? String(road) : (stop.nome || 'Ponto de parada');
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
  toastTimeoutId = setTimeout(() => {
    alertToast.style.display = 'none';
    alertToast.classList.remove('warning-radius');
  }, 2600);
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
    <p style="font-size:0.85rem;color:#94a3b8;margin:4px 0 14px;line-height:1.4;">O engarrafamento acontece 2x durante a rota. O período é sempre dia e o clima é sempre limpo.</p>
    <button class="btn-start-sim" id="btnStartLineMode">Iniciar Viagem</button>
    <button class="btn-back-menu" id="btnBackLine">Voltar</button>
  </div>

  <div class="setup-card" id="cardFreeMode" style="display: none;">
    <h2>🗺️ Modo Livre</h2>
    <div class="form-group">
      <label>Cor do Veículo:</label>
      <select id="selectColorFree">${colorOptionsHtml}</select>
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
    <div class="form-group">
      <label>Tipo de linha (passageiros):</label>
      <select id="selectFreePassengerType">
        <option value="metropolitana">Metropolitana / Municipal — até 72 passageiros</option>
        <option value="rodoviaria">Rodoviária — até 42 passageiros</option>
      </select>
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
});

document.getElementById('inputBusPrefixLine').addEventListener('input', (e) => {
  const clean = sanitizeBusPrefix(e.target.value, '38185');
  saveUserPreferences({ busPrefix: clean });
});

document.getElementById('selectColorFree').addEventListener('change', (e) => {
  saveUserPreferences({ colorFree: e.target.value });
  if (currentGameMode === 'free') {
    activePresetKey = e.target.value;
    updateBusMarkerIcon(currentVehicleType, activePresetKey);
  }
});

document.getElementById('inputFreeLocation').addEventListener('change', (e) => {
  saveUserPreferences({ freeLocation: e.target.value.trim() });
});

applySavedPreferencesToUI();
setTimeout(applySavedPreferencesToUI, 250);

const mapBanner = document.createElement('div');
mapBanner.className = 'map-instruction-banner';
mapBanner.id = 'mapInstructionBanner';
mapBanner.style.display = 'none';
document.body.appendChild(mapBanner);

const mobileTopBar = document.createElement('div');
mobileTopBar.className = 'mobile-top-bar';
mobileTopBar.id = 'mobileTopBar';
mobileTopBar.style.display = 'none';
mobileTopBar.innerHTML = `
  <span>⏱️ <strong id="miniTimerDisplay" style="color:#10b981; font-family:monospace;">00:00</strong></span>
  <span>📍 <strong id="miniKmDisplay" style="color:#38bdf8;">0.00 km</strong></span>
  <span>🚀 <strong id="miniSpeedDisplay" style="color:#fbbf24;">0</strong> km/h</span>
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
  </div>

  <div class="trip-status-badge stopped" id="tripStatusBadge">Aguardando Partida</div>
  <button class="btn-trip-toggle start" id="btnTripToggle">▶️ Dar Entrada na Viagem</button>

  <div class="zoom-controls">
    <button id="btnZoomNear" class="btn-zoom">🚌 Motorista</button>
    <button id="btnZoomFar" class="btn-zoom active">🌐 Longe</button>
    <button id="btnView360" class="btn-zoom">🔄 360</button>
  </div>

  <button class="btn-pace-toggle" id="btnToggleTimeMode" type="button">☀️ Dia</button>
  <button class="btn-pace-toggle" id="btnToggleEconomyMode" type="button">🔋 Economia: desligada</button>
  <button class="btn-pace-toggle" id="btnToggleMirrors" type="button">🪞 Retrovisores: ligados</button>
  <button class="btn-pace-toggle" id="btnTogglePace">⚡ Ritmo da Viagem: 1.0x</button>

  <button class="btn-exit-game" id="btnExitGame">🚪 Sair do Jogo</button>
`;

let speedBox = document.createElement('div');
speedBox.className = 'speedometer-container';
speedBox.style.display = 'none';
speedBox.innerHTML = '<span id="speedValue">0</span><span class="speed-unit">km/h</span>';
document.body.appendChild(speedBox);

// ============================================================
// VISÃO 360 (2.5D) + RETROVISORES
// O mapa é 2D visto de cima, então a visão 360 é uma aproximação:
// a câmera do mapa gira inclinada ao redor do carro e um painel
// mostra o ônibus desenhado de frente, lateral e traseira com a
// pintura do tipo da linha, girando junto com o arrastar do dedo.
// ============================================================

// Pintura atual do carro do jogador (mesma regra das cores automáticas).
function currentBusPaint() {
  if (currentVehicleType === 'municipal_ibirite') {
    return { upper: '#1976c9', lower: '#ffffff', accent: '#f5c518', brand: 'IBIRITÉ', signColor: '#ff7a1a' };
  }
  if (currentVehicleType === 'bhtrans') {
    return { upper: '#1d5fa7', lower: '#f8fafc', accent: '#f5c518', brand: 'BHTRANS', signColor: '#ffb020' };
  }
  if (currentVehicleType === 'metropolitano_trem') {
    return { upper: '#0b2f6b', lower: '#f8fafc', accent: '#f97316', brand: 'TREM', signColor: '#ff7a1a' };
  }
  const preset = COLOR_PRESETS[activePresetKey] || COLOR_PRESETS['vermelho'];
  const body = safeBusColor(preset.bodyColor, '#dc2626');
  const stripe = safeBusColor(preset.stripeColor, '#ffffff');
  if (body.toLowerCase() === '#1976c9') return currentBusPaintForced('municipal_ibirite');
  if (body.toLowerCase() === '#1d5fa7') return currentBusPaintForced('bhtrans');
  if (body.toLowerCase() === '#2a1974') return currentBusPaintForced('metropolitano_trem');
  return {
    upper: body,
    lower: body.toLowerCase() === '#ffffff' ? '#e2e8f0' : '#f8fafc',
    accent: stripe.toLowerCase() === body.toLowerCase() ? '#f8fafc' : stripe,
    brand: '',
    signColor: '#ffb020'
  };
}
function currentBusPaintForced(type) {
  const saved = currentVehicleType;
  currentVehicleType = type;
  const paint = currentBusPaint();
  currentVehicleType = saved;
  return paint;
}

// Desenho do ônibus para a visão 360 conforme a face (frente, lateral
// direita com portas, lateral esquerda, traseira). Entre uma face e
// outra, a lateral encurta e a ponta (frente/traseira) aparece de
// escorço, para o giro parecer contínuo.
function getOrbit360BusSvg(azimuthDeg) {
  const paint = currentBusPaint();
  const az = ((Number(azimuthDeg) || 0) % 360 + 360) % 360;
  const face = orbit360FaceForAzimuth(az);
  const sign = escapeBusSvgText(String(activeLetreiroText || 'ÔNIBUS').slice(0, 24));
  const prefix = escapeBusSvgText(playerBusPrefix || '');
  const upper = paint.upper, lower = paint.lower, accent = paint.accent;

  const wheel = (cx) => `
    <circle cx="${cx}" cy="128" r="17" fill="#111827" />
    <circle cx="${cx}" cy="128" r="8" fill="#9ca3af" />
    <circle cx="${cx}" cy="128" r="3.2" fill="#374151" />`;

  // Lateral comprida (perfil). flip=true mostra a lateral esquerda
  // (frente do ônibus apontando para a esquerda, sem portas).
  const sideSvg = (flip, showDoors, squeeze) => {
    const windows = [86, 118, 150, 182, 214, 246].map((x) =>
      `<rect x="${x}" y="42" width="27" height="30" rx="4" fill="#17263b" />
       <rect x="${x + 3}" y="45" width="9" height="24" rx="3" fill="#3d5a7a" opacity="0.8" />`).join('');
    const doors = showDoors ? `
      <g fill="none" stroke="#0f172a" stroke-width="2">
        <rect x="34" y="40" width="30" height="82" fill="${upper}" />
        <rect x="232" y="40" width="30" height="82" fill="${upper}" />
      </g>
      <rect x="37" y="44" width="24" height="34" rx="3" fill="#17263b" />
      <rect x="235" y="44" width="24" height="34" rx="3" fill="#17263b" />
      <line x1="49" y1="40" x2="49" y2="122" stroke="#0f172a" stroke-width="2" />
      <line x1="247" y1="40" x2="247" y2="122" stroke="#0f172a" stroke-width="2" />` : '';
    const inner = `
      <ellipse cx="160" cy="146" rx="150" ry="7" fill="rgba(2,6,23,0.35)" />
      <path d="M18,34 Q18,24 30,23 L292,23 Q304,23 304,36 L304,116 Q304,126 294,126 L28,126 Q18,126 18,116 Z" fill="${lower}" stroke="#0f172a" stroke-width="2" />
      <path d="M18,34 Q18,24 30,23 L292,23 Q304,23 304,36 L304,84 L18,84 Z" fill="${upper}" />
      <rect x="18" y="84" width="286" height="6" fill="${accent}" />
      <path d="M24,40 L58,40 L54,74 L24,74 Z" fill="#17263b" />
      <rect x="282" y="42" width="18" height="30" rx="3" fill="#17263b" />
      ${windows}
      ${doors}
      ${paint.brand ? `<text x="160" y="112" font-size="15" font-weight="800" letter-spacing="3" text-anchor="middle" fill="${upper}" font-family="Arial, sans-serif">${escapeBusSvgText(paint.brand)}</text>` : ''}
      <rect x="20" y="96" width="10" height="9" rx="3" fill="#fef3c7" stroke="#92400e" />
      <rect x="292" y="96" width="10" height="9" rx="3" fill="#dc2626" />
      ${wheel(74)}${wheel(252)}
      <path d="M26,38 L14,28" stroke="#111827" stroke-width="3" stroke-linecap="round" />
      <rect x="8" y="18" width="9" height="20" rx="3" fill="#111827" />`;
    const sx = Math.max(0.18, squeeze);
    const transform = flip
      ? `translate(${160 + 160 * sx} 0) scale(${-sx} 1)`
      : `translate(${160 - 160 * sx} 0) scale(${sx} 1)`;
    return `<g transform="${transform}">${inner}</g>`;
  };

  // Frente: letreiro, para-brisa, faróis, grade, espelhos e prefixo.
  const frontSvg = (squeeze) => {
    const sx = Math.max(0.22, squeeze);
    return `<g transform="translate(${160 - 160 * sx} 0) scale(${sx} 1)">
      <ellipse cx="160" cy="146" rx="92" ry="7" fill="rgba(2,6,23,0.35)" />
      <path d="M78,30 Q78,20 92,19 L228,19 Q242,20 242,30 L242,118 Q242,128 232,128 L88,128 Q78,128 78,118 Z" fill="${lower}" stroke="#0f172a" stroke-width="2" />
      <path d="M78,30 Q78,20 92,19 L228,19 Q242,20 242,30 L242,92 L78,92 Z" fill="${upper}" />
      <rect x="78" y="92" width="164" height="6" fill="${accent}" />
      <rect x="96" y="25" width="128" height="20" rx="3" fill="#0b0f16" stroke="#334155" />
      <text x="160" y="40" font-size="${sign.length > 14 ? 10.5 : 13}" font-weight="800" text-anchor="middle" fill="${paint.signColor}" font-family="Arial, sans-serif">${sign}</text>
      <path d="M90,50 L230,50 L226,88 L94,88 Z" fill="#17263b" />
      <path d="M100,53 L132,53 L126,85 L98,85 Z" fill="#3d5a7a" opacity="0.8" />
      <line x1="160" y1="50" x2="160" y2="88" stroke="${upper}" stroke-width="4" />
      <rect x="86" y="102" width="30" height="14" rx="5" fill="#fef3c7" stroke="#92400e" />
      <rect x="204" y="102" width="30" height="14" rx="5" fill="#fef3c7" stroke="#92400e" />
      <g stroke="#475569" stroke-width="2.4"><line x1="132" y1="104" x2="188" y2="104" /><line x1="132" y1="110" x2="188" y2="110" /></g>
      ${prefix ? `<text x="160" y="126" font-size="13" font-weight="800" text-anchor="middle" fill="#0f172a" font-family="Arial, sans-serif">${prefix}</text>` : ''}
      <path d="M80,44 L62,34" stroke="#111827" stroke-width="4" stroke-linecap="round" />
      <path d="M240,44 L258,34" stroke="#111827" stroke-width="4" stroke-linecap="round" />
      <rect x="52" y="24" width="13" height="30" rx="4" fill="#111827" />
      <rect x="255" y="24" width="13" height="30" rx="4" fill="#111827" />
      <rect x="92" y="126" width="26" height="18" rx="5" fill="#111827" />
      <rect x="202" y="126" width="26" height="18" rx="5" fill="#111827" />
    </g>`;
  };

  // Traseira: vidro, tampa do motor, lanternas e prefixo.
  const rearSvg = (squeeze) => {
    const sx = Math.max(0.22, squeeze);
    return `<g transform="translate(${160 - 160 * sx} 0) scale(${sx} 1)">
      <ellipse cx="160" cy="146" rx="92" ry="7" fill="rgba(2,6,23,0.35)" />
      <path d="M78,30 Q78,20 92,19 L228,19 Q242,20 242,30 L242,118 Q242,128 232,128 L88,128 Q78,128 78,118 Z" fill="${lower}" stroke="#0f172a" stroke-width="2" />
      <path d="M78,30 Q78,20 92,19 L228,19 Q242,20 242,30 L242,92 L78,92 Z" fill="${upper}" />
      <rect x="78" y="92" width="164" height="6" fill="${accent}" />
      <rect x="98" y="30" width="124" height="34" rx="5" fill="#17263b" />
      <rect x="104" y="34" width="34" height="26" rx="4" fill="#3d5a7a" opacity="0.8" />
      <rect x="104" y="72" width="112" height="34" rx="4" fill="${upper}" stroke="#0f172a" stroke-width="2" />
      <g stroke="#0f172a" stroke-width="2" opacity="0.5">
        <line x1="114" y1="81" x2="206" y2="81" /><line x1="114" y1="89" x2="206" y2="89" /><line x1="114" y1="97" x2="206" y2="97" />
      </g>
      <rect x="84" y="98" width="16" height="24" rx="4" fill="#dc2626" />
      <rect x="220" y="98" width="16" height="24" rx="4" fill="#dc2626" />
      ${prefix ? `<text x="160" y="124" font-size="14" font-weight="800" text-anchor="middle" fill="#0f172a" font-family="Arial, sans-serif">${prefix}</text>` : ''}
      ${paint.brand ? `<text x="160" y="26" font-size="0" fill="none">${escapeBusSvgText(paint.brand)}</text>` : ''}
      <rect x="92" y="126" width="26" height="18" rx="5" fill="#111827" />
      <rect x="202" y="126" width="26" height="18" rx="5" fill="#111827" />
    </g>`;
  };

  // Mistura contínua: quanto mais de lado, mais a lateral domina;
  // quanto mais de frente/trás, mais a ponta domina.
  const sideAmount = Math.abs(Math.sin(az * Math.PI / 180));
  const endAmount = Math.abs(Math.cos(az * Math.PI / 180));
  let body = '';
  if (sideAmount >= endAmount) {
    const rightSide = az > 0 && az < 180;
    body = sideSvg(!rightSide, rightSide, 0.45 + 0.55 * sideAmount);
  } else if (face === 'frente' || az < 90 || az > 270) {
    body = frontSvg(0.45 + 0.55 * endAmount);
  } else {
    body = rearSvg(0.45 + 0.55 * endAmount);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 155" role="img" aria-label="${orbit360FaceLabel(face)}">${body}</svg>`;
}

const orbit360Panel = document.createElement('div');
orbit360Panel.className = 'orbit360-panel';
orbit360Panel.id = 'orbit360Panel';
orbit360Panel.innerHTML = `
  <div class="orbit360-stage" id="orbit360Stage" title="Arraste para girar ao redor do ônibus"></div>
  <div class="orbit360-label" id="orbit360Label">Frente do ônibus</div>
  <div class="orbit360-hint">Arraste com o dedo ou o mouse para girar ao redor do carro</div>
  <div class="orbit360-faces">
    <button type="button" data-orbit-face="0">Frente</button>
    <button type="button" data-orbit-face="90">Lateral dir.</button>
    <button type="button" data-orbit-face="180">Traseira</button>
    <button type="button" data-orbit-face="270">Lateral esq.</button>
  </div>`;
document.body.appendChild(orbit360Panel);

function refreshOrbit360Panel() {
  const stage = document.getElementById('orbit360Stage');
  const label = document.getElementById('orbit360Label');
  if (!stage || !label) return;
  stage.innerHTML = getOrbit360BusSvg(orbit360AzimuthDeg);
  const face = orbit360FaceForAzimuth(orbit360AzimuthDeg);
  label.textContent = '🔄 ' + orbit360FaceLabel(face);
  orbit360Panel.querySelectorAll('[data-orbit-face]').forEach((btn) => {
    const target = Number(btn.dataset.orbitFace);
    btn.classList.toggle('active', orbit360FaceForAzimuth(target) === face);
  });
}

function setOrbit360Azimuth(deg) {
  orbit360AzimuthDeg = ((Number(deg) || 0) % 360 + 360) % 360;
  refreshOrbit360Panel();
}

(function bindOrbit360Drag() {
  const stage = document.getElementById('orbit360Stage');
  if (!stage) return;
  let dragging = false;
  let lastX = 0;
  stage.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    stage.setPointerCapture && e.pointerId !== undefined && stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    // Arrastar ~240 px dá a volta completa ao redor do carro.
    setOrbit360Azimuth(orbit360AzimuthDeg + dx * 1.5);
  });
  const end = () => { dragging = false; };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  orbit360Panel.querySelectorAll('[data-orbit-face]').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      setOrbit360Azimuth(Number(btn.dataset.orbitFace));
    });
  });
})();

// Retrovisores: mini-vistas do que está atrás/lateral, desenhadas como
// espelho (imagem invertida esquerda-direita), leves (canvas pequeno,
// atualização limitada). Mostram a rua do trajeto, os carros
// auxiliares se aproximando/ultrapassando e o ponto atrás.
const driverMirrorsEl = document.createElement('div');
driverMirrorsEl.className = 'driver-mirrors';
driverMirrorsEl.id = 'driverMirrors';
driverMirrorsEl.innerHTML = `
  <div class="driver-mirror left"><canvas id="mirrorLeftCanvas" width="168" height="104"></canvas><span class="driver-mirror-tag">◀ esquerdo</span></div>
  <div class="driver-mirror right"><canvas id="mirrorRightCanvas" width="168" height="104"></canvas><span class="driver-mirror-tag">direito ▶</span></div>`;
document.body.appendChild(driverMirrorsEl);

// Posição de um ponto em relação ao ônibus: forward = metros à frente,
// right = metros para a direita do sentido da viagem.
function relativeToBusMeters(lng, lat, headingDeg) {
  const metersPerDegreeLat = 111320;
  const metersPerDegreeLng = 111320 * Math.max(0.1, Math.cos(busLat * Math.PI / 180));
  const east = (lng - busLng) * metersPerDegreeLng;
  const north = (lat - busLat) * metersPerDegreeLat;
  const rad = headingDeg * Math.PI / 180;
  return {
    forward: east * Math.sin(rad) + north * Math.cos(rad),
    right: east * Math.cos(rad) - north * Math.sin(rad)
  };
}

// Um retrovisor: sideSign -1 = esquerdo, +1 = direito. O desenho é
// espelhado (scale(-1,1)): o que está à esquerda do ônibus aparece do
// lado certo do espelho, como no retrovisor de verdade.
function drawDriverMirror(canvas, sideSign, headingDeg) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  // Fundo: céu/asfalto de fim de tarde; à noite escurece.
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  if (typeof isNightMode !== 'undefined' && isNightMode) {
    grad.addColorStop(0, '#0b1526'); grad.addColorStop(0.45, '#16233a'); grad.addColorStop(1, '#23272e');
  } else {
    grad.addColorStop(0, '#9fc7e8'); grad.addColorStop(0.42, '#cfd8c9'); grad.addColorStop(1, '#3c4148');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const rangeBehind = 130;              // metros enxergados para trás
  const centerRight = sideSign * 7;     // campo voltado para o seu lado
  const scaleX = w / 44;                // 44 m de largura de campo
  const scaleY = h / rangeBehind;
  // Converte (atrás, direita) em pixel, já espelhado.
  const toPx = (behind, right) => [
    w - (w / 2 + (right - centerRight) * scaleX),
    h - behind * scaleY
  ];

  ctx.save();
  // Rua do trajeto atrás do ônibus (linha) ou da rota GPS (livre).
  const routeCoords = currentGameMode === 'line'
    ? activePath
    : (typeof freeGps !== 'undefined' && freeGps.coords ? freeGps.coords : []);
  if (Array.isArray(routeCoords) && routeCoords.length > 1) {
    ctx.strokeStyle = 'rgba(30,34,40,0.95)';
    ctx.lineWidth = Math.max(7, 7.5 * scaleX);
    ctx.lineCap = 'round';
    ctx.beginPath();
    let started = false;
    for (const coord of routeCoords) {
      const rel = relativeToBusMeters(coord[0], coord[1], headingDeg);
      const behind = -rel.forward;
      if (behind < -15 || behind > rangeBehind + 20) { started = false; continue; }
      const [x, y] = toPx(behind, rel.right);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Faixa central tracejada da rua no espelho.
    ctx.strokeStyle = 'rgba(250,204,21,0.75)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    // Sem trajeto (livre sem rota): rua reta atrás.
    const [x0, y0] = toPx(0, 0.85);
    const [x1, y1] = toPx(rangeBehind, 0.85);
    ctx.strokeStyle = 'rgba(30,34,40,0.95)';
    ctx.lineWidth = Math.max(7, 7.5 * scaleX);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }

  // Pontos/paradas atrás (modo linha).
  if (currentGameMode === 'line' && Array.isArray(activeStops)) {
    ctx.fillStyle = '#f59e0b';
    for (const stop of activeStops) {
      if (!stop.coord) continue;
      const rel = relativeToBusMeters(stop.coord[0], stop.coord[1], headingDeg);
      const behind = -rel.forward;
      if (behind < 2 || behind > rangeBehind) continue;
      const [x, y] = toPx(behind, rel.right + 4);
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 6px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('P', x, y + 2);
      ctx.fillStyle = '#f59e0b';
    }
  }

  // Carros auxiliares atrás/lateral: ônibus pequenininho no espelho,
  // maior conforme se aproxima, com o prefixo.
  if (currentGameMode === 'line' && sameDirTraffic && Array.isArray(sameDirTraffic.vehicles)) {
    for (const v of sameDirTraffic.vehicles) {
      if (v.finished) continue;
      const lanePos = applyRightLaneOffset(v.lng, v.lat, v.smoothHeading ?? v.heading,
        BASE_RIGHT_LANE_OFFSET_METERS + (v.lateralShift || 0));
      const rel = relativeToBusMeters(lanePos[0], lanePos[1], headingDeg);
      const behind = -rel.forward;
      if (behind < -4 || behind > rangeBehind) continue;
      if (Math.abs(rel.right - centerRight) > 24) continue;
      const [x, y] = toPx(Math.max(0, behind), rel.right);
      const size = Math.max(8, Math.min(34, 620 / (behind + 15)));
      const bw = size * 0.62, bh = size;
      ctx.fillStyle = 'rgba(2,6,23,0.4)';
      ctx.fillRect(x - bw / 2 + 1.5, y - bh / 2 + 2, bw, bh);
      ctx.fillStyle = v.paintUpper || '#1d5fa7';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - bw / 2, y - bh / 2, bw, bh, 3);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#17263b';
      ctx.fillRect(x - bw / 2 + 2, y + bh / 2 - size * 0.22, bw - 4, size * 0.16);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(x - bw / 2 + 1, y + bh / 2 - 3, 3.5, 3);
      ctx.fillRect(x + bw / 2 - 4.5, y + bh / 2 - 3, 3.5, 3);
      if (size >= 10 && v.prefix) {
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 7px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(String(v.prefix), x, y + 2);
      }
    }
  }

  // Lateral do próprio ônibus na borda de baixo do espelho.
  const paint = currentBusPaint();
  ctx.fillStyle = paint.upper;
  const ownX = sideSign < 0 ? w - 13 : 0;
  ctx.fillRect(ownX, h - 26, 13, 26);
  ctx.fillStyle = paint.lower;
  ctx.fillRect(ownX, h - 9, 13, 9);
  ctx.restore();

  // Brilho de vidro do espelho.
  const shine = ctx.createLinearGradient(0, 0, w, h);
  shine.addColorStop(0, 'rgba(255,255,255,0.16)');
  shine.addColorStop(0.5, 'rgba(255,255,255,0)');
  ctx.fillStyle = shine;
  ctx.fillRect(0, 0, w, h);
}

function updateDriverMirrors(nowMs, headingDeg) {
  const show = mirrorsEnabled && currentViewMode === 'driver' &&
    bottomCockpitBar.style.display !== 'none';
  driverMirrorsEl.classList.toggle('active', show);
  if (!show) return;
  const interval = (typeof economyModeEnabled === 'function' && economyModeEnabled()) ? 200 : 100;
  if (nowMs - lastMirrorDrawAtMs < interval) return;
  lastMirrorDrawAtMs = nowMs;
  drawDriverMirror(document.getElementById('mirrorLeftCanvas'), -1, headingDeg);
  drawDriverMirror(document.getElementById('mirrorRightCanvas'), 1, headingDeg);
}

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
      <button class="btn-horn" type="button" aria-label="Buzina" title="Buzina (H)">📯</button>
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
        <button class="btn-horn" type="button" aria-label="Buzina" title="Buzina (H)">📯</button>
        <div class="free-pedals-col">
          <button class="free-pedal-btn free-pedal-accel" id="btnFreePedalAccel" type="button" title="Acelerar">▲ ACE</button>
          <button class="free-pedal-btn free-pedal-brake" id="btnFreePedalBrake" type="button" title="Freio / Ré">▼ FRE</button>
        </div>
      </div>
    </div>
  </div>
`;
document.body.appendChild(bottomCockpitBar);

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

function applyDayNightTheme(nightEnabled, silent = false) {
  isNightMode = Boolean(nightEnabled);
  const mapEl = document.getElementById('map');
  const tintEl = document.getElementById('nightTintOverlay');
  const btnTime = document.getElementById('btnToggleTimeMode');

  document.body.classList.toggle('night-mode-active', isNightMode);
  if (mapEl) mapEl.classList.toggle('night-mode-map', isNightMode);
  if (tintEl) tintEl.classList.toggle('active', isNightMode);

  if (btnTime) {
    btnTime.classList.toggle('night-on', isNightMode);
    btnTime.textContent = isNightMode ? '🌙 Noite • faróis altos' : '☀️ Dia';
  }

  // Sempre abre no dia: a escolha dia/noite NÃO é lembrada entre sessões.
  if (!silent) {
    showAlert(isNightMode ? '🌙 Modo Noite ativo • Faróis altos acesos' : '☀️ Modo Dia ativo');
  }
}

document.getElementById('btnToggleTimeMode')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  applyDayNightTheme(!isNightMode);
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
let freeCruiseEngaged = false;

const CRUISE_TARGET_KMH = 80;
let lineCruiseKmh = 120; // cruzeiro do trajeto: urbano/metropolitano 120, rodoviário 150
const FREE_MAX_SPEED_KMH = 200;
let cruiseSpeedKmh = CRUISE_TARGET_KMH;
let boostSpeedKmh = 140;
const MAX_REVERSE_SPEED_KMH = -25;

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
const LINE_LATERAL_SPEED_MPS = 1.6;         // velocidade lateral ao segurar A/D
const LINE_LATERAL_RESPONSE = 6.0;          // quanto maior, mais firme a resposta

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
// Visões: 'far' (Longe), 'driver' (Motorista) e 'orbit360' (giro ao redor
// do carro). currentZoomLevel continua existindo por compatibilidade.
let currentViewMode = 'far';
const ZOOM_ORBIT360_LEVEL = 19.45;
const ORBIT360_PITCH = 55;
// Azimute da câmera 360 ao redor do ônibus: 0 = frente, 90 = lateral
// direita, 180 = traseira, 270 = lateral esquerda.
let orbit360AzimuthDeg = 35;
let orbit360AzimuthCurrentDeg = 35;
let mirrorsEnabled = true;
let lastMirrorDrawAtMs = 0;
let driverZoomCurrent = ZOOM_NEAR_LEVEL; // zoom efetivo do motorista (afasta um pouquinho em curva fechada, suave)

// Vista Longe por módulo: no Modo Livre um pouco mais próxima; no modo
// linha exatamente como sempre. Motorista (19.95) igual nos dois.
function farZoomLevelForMode(mode = currentGameMode) {
  return mode === 'free' ? ZOOM_FAR_FREE_LEVEL : ZOOM_FAR_LEVEL;
}
function effectiveCurrentZoomLevel() {
  if (currentViewMode === 'driver') return ZOOM_NEAR_LEVEL;
  if (currentViewMode === 'orbit360') return ZOOM_ORBIT360_LEVEL;
  return farZoomLevelForMode();
}

// Qual face do ônibus a câmera 360 está vendo, pelo azimute.
function orbit360FaceForAzimuth(azimuthDeg) {
  const az = ((Number(azimuthDeg) || 0) % 360 + 360) % 360;
  if (az < 45 || az >= 315) return 'frente';
  if (az < 135) return 'lateral-direita';
  if (az < 225) return 'traseira';
  return 'lateral-esquerda';
}

function orbit360FaceLabel(face) {
  return {
    'frente': 'Frente do ônibus',
    'lateral-direita': 'Lateral direita (portas)',
    'traseira': 'Traseira do ônibus',
    'lateral-esquerda': 'Lateral esquerda'
  }[face] || 'Ônibus';
}

// Rumo da câmera do mapa na visão 360: a câmera fica no azimute ao redor
// do carro e olha para ele (frente: câmera à frente olhando para trás).
function orbit360CameraBearing(headingDeg, azimuthDeg) {
  return ((headingDeg + azimuthDeg + 180) % 360 + 360) % 360;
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

// Em curva fechada o zoom do motorista afasta até 0,25 (mais campo de visão
// para não perder o traçado) e volta na reta. Transição suave no gameLoop.
function driverDynamicZoomTarget(diffDeg) {
  const t = Math.max(0, Math.min(1, (Math.abs(diffDeg) - 8) / 60));
  return ZOOM_NEAR_LEVEL - 0.25 * t;
}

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

// Curva só com toque (Modo Livre), com resposta imediata e leve: cada toque
// gira um tanto fixo — ~17,8° até 20 km/h (manobra) e ~8,9° a 80+ km/h,
// para a curva sair sem precisar tocar muitas vezes, sem sair do traçado.
// 55% do giro é aplicado NA HORA no rumo do ônibus ("toquei, virou") e o
// restante vem pelo impulso, que decai rápido (exp(-7,6·t) no gameLoop),
// então o giro total do toque é ~2,6 × teto / 7,6.
const FREE_TAP_TURN_MULTIPLIER = 2.6;
const FREE_TAP_INSTANT_FRACTION = 0.55;
const FREE_TAP_DECAY_PER_SEC = 7.6;
// Toques mais rápidos que isso não repetem a parcela instantânea (ela entra
// no impulso, que tem teto de acúmulo): apertar sem parar não fecha a curva.
const FREE_TAP_INSTANT_COOLDOWN_MS = 180;
let freeTapInstantCooldownUntil = 0;

function freeTapTurnDeg(speedKmh) {
  return freeSteerRateCapDegPerSec(speedKmh) * FREE_TAP_TURN_MULTIPLIER / FREE_TAP_DECAY_PER_SEC;
}

// Volante livre e contínuo (celular/tablet): enquanto ele segura/arrasta o
// volante virado, o ônibus vira proporcionalmente ao ângulo. Zona morta no
// centro: soltou/centrou, segue firme reto na faixa, sem ficar virando.
const FREE_WHEEL_MAX_ANGLE_DEG = 75;
const FREE_WHEEL_DEADZONE_DEG = 6;
let freeWheelHeld = false;
let freeWheelHeldAngleDeg = 0;

// Zonas do volante: só os terços laterais, fora das faixas de cima e de
// baixo, comandam a direção. Coordenadas normalizadas de -1 a 1 a partir
// do centro. Apertar em cima/embaixo retorna 0: não vira o ônibus.
const FREE_WHEEL_SIDE_ZONE_X = 1 / 3;
const FREE_WHEEL_TOP_BOTTOM_DEAD_Y = 0.55;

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
  const angle = (Number(startAngleDeg) || 0) +
    ((Number(deltaXPx) || 0) / width) * (FREE_WHEEL_MAX_ANGLE_DEG * 2);
  return Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
    Math.min(FREE_WHEEL_MAX_ANGLE_DEG, angle));
}

function freeWheelSteerRateDegPerSec(wheelAngleDeg, speedKmh) {
  const angle = Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
    Math.min(FREE_WHEEL_MAX_ANGLE_DEG, Number(wheelAngleDeg) || 0));
  const beyondDeadzone = Math.abs(angle) - FREE_WHEEL_DEADZONE_DEG;
  if (beyondDeadzone <= 0) return 0;
  const fraction = Math.min(1,
    beyondDeadzone / (FREE_WHEEL_MAX_ANGLE_DEG - FREE_WHEEL_DEADZONE_DEG));
  // Leve no começo do giro, firme no fundo, sempre dentro do teto por velocidade.
  const shaped = Math.min(1, fraction * 1.35);
  return Math.sign(angle) * freeSteerRateCapDegPerSec(speedKmh) * shaped;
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
function freeCruiseStepKmh(speedKmh, cruiseKmh, slowActive, recovering, deltaTime) {
  if (speedKmh < 0) return Math.min(cruiseKmh, speedKmh + 48 * deltaTime);
  const target = slowActive ? freeCurveTargetKmh(cruiseKmh) : cruiseKmh;
  if (speedKmh > target) {
    const decel = slowActive ? FREE_CURVE_DECEL_KMH_PER_SEC : 34;
    return Math.max(speedKmh - decel * deltaTime, target);
  }
  if (speedKmh < target) {
    const accel = (!slowActive && recovering) ? FREE_CURVE_RECOVER_KMH_PER_SEC : 48;
    return Math.min(target, speedKmh + accel * deltaTime);
  }
  return speedKmh;
}

function triggerFreeTapSteer(dir, nowMs) {
  if (currentGameMode !== 'free') return;
  const cap = freeSteerRateCapDegPerSec(currentSpeedKmh);
  const totalTurnDeg = freeTapTurnDeg(currentSpeedKmh);
  const instantTurnDeg = totalTurnDeg * FREE_TAP_INSTANT_FRACTION;
  const now = typeof nowMs === 'number' ? nowMs : performance.now();

  // Arranque instantâneo: andando, o rumo já gira uma parcela do toque.
  // Parado não gira no lugar (como antes); na ré, inverte igual ao gameLoop.
  let appliedInstantDeg = 0;
  if (Math.abs(currentSpeedKmh) > 0.05 && now >= freeTapInstantCooldownUntil) {
    const reverseDirFactor = currentSpeedKmh < -0.5 ? -1 : 1;
    appliedInstantDeg = instantTurnDeg;
    vehicleHeading = (vehicleHeading + dir * instantTurnDeg * reverseDirFactor + 360) % 360;
    freeTapInstantCooldownUntil = now + FREE_TAP_INSTANT_COOLDOWN_MS;
  }

  // O restante do giro (ou o giro todo, se a parcela instantânea não coube)
  // entra como impulso suavizado.
  const impulse = (totalTurnDeg - appliedInstantDeg) * FREE_TAP_DECAY_PER_SEC;
  // Toques repetidos somam, mas com teto de acúmulo para não fechar a curva
  // de uma vez: no máximo ~1,7 toque "cheio" de impulso guardado.
  const maxAccumulated = cap * FREE_TAP_TURN_MULTIPLIER * (1 - FREE_TAP_INSTANT_FRACTION) * 1.7;
  freeTapImpulseRate = Math.max(-maxAccumulated,
    Math.min(maxAccumulated, freeTapImpulseRate + dir * impulse));
  freeSteerRate = Math.max(-cap, Math.min(cap, freeTapImpulseRate * 0.95));

  // Virando para frente: arma/renova a redução automática de 15% da curva.
  // Parado ou em ré, nenhum efeito.
  if (currentSpeedKmh > 5) {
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

function getRouteProgressMeters(segIndex, segProgress) {
  if (!Array.isArray(activePath) || activePath.length < 2) return 0;
  let meters = 0;
  const maxSeg = Math.min(segIndex, activePath.length - 1);
  for (let i = 0; i < maxSeg; i++) {
    meters += getMetersBetween(activePath[i], activePath[i + 1]);
  }
  return meters + Math.max(0, segProgress);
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
  const nowObj = new Date();
  tripStartRealTimeStr = String(nowObj.getHours()).padStart(2, '0') + ':' + String(nowObj.getMinutes()).padStart(2, '0');

  if (tripTimerInterval) clearInterval(tripTimerInterval);
  tripTimerInterval = setInterval(() => {
    if (!tripStartTime) return;
    const diff = Math.floor((Date.now() - tripStartTime) / 1000);
    const mins = String(Math.floor(diff / 60)).padStart(2, '0');
    const secs = String(diff % 60).padStart(2, '0');
    const timeFormatted = `${mins}:${secs}`;
    document.getElementById('tripTimerDisplay').textContent = timeFormatted;
    document.getElementById('miniTimerDisplay').textContent = timeFormatted;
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

function getDetailedBusSvg(options) {
  const upper = safeBusColor(options.upper, '#1976c9');   // parte de cima da lateral
  const lower = safeBusColor(options.lower, '#f8fafc');   // parte de baixo (saia)
  const roof = safeBusColor(options.roof, '#eef4fa');     // teto claro
  const accent = safeBusColor(options.accent, '#f5c518'); // faixa/detalhe
  const signColor = safeBusColor(options.signColor, '#ff7a1a');
  const brand = escapeBusSvgText(options.brand || '');
  const brandColor = safeBusColor(options.brandColor, '#64748b');
  const variant = options.variant || 'urbano';
  // Letreiro eletrônico: texto curto em uma linha; linha comprida em
  // duas (número em cima, destino embaixo), sem cortar as pontas.
  const rawSignText = String(options.signText || 'ÔNIBUS').trim().slice(0, 26) || 'ÔNIBUS';
  let signLines = [rawSignText];
  if (rawSignText.length > 11 && rawSignText.includes(' ')) {
    const firstSpace = rawSignText.indexOf(' ');
    signLines = [rawSignText.slice(0, firstSpace), rawSignText.slice(firstSpace + 1)];
  }
  const signLineSvg = signLines.map((line, index) => {
    const cap = signLines.length > 1 ? 5.6 : (line.length <= 5 ? 10 : 8.2);
    const fontSize = Math.max(3.4, Math.min(cap, 31 / (line.length * 0.66)));
    const y = signLines.length > 1 ? 16.4 + index * 6.4 : 20.6;
    return `<text class="bus-destination-text" x="32" y="${y}" font-size="${fontSize.toFixed(2)}" font-weight="800" text-anchor="middle" fill="${signColor}" font-family="Arial, sans-serif">${escapeBusSvgText(line)}</text>`;
  }).join('');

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

  const bodyPath = 'M15,6 L49,6 Q56,6 56,14 L56,286 Q56,294 48,294 L16,294 Q8,294 8,286 L8,14 Q8,6 15,6 Z';

  const svgContent = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 300" width="64" height="300">
      <defs>
        <clipPath id="busBodyClip"><path d="${bodyPath}" /></clipPath>
      </defs>
      <g transform="translate(32 150) scale(1.12 0.94) translate(-32 -150)">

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
        <path d="M9,34 L6,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <path d="M55,34 L58,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <rect x="3.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="55.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="4.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />
        <rect x="56.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />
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

        <!-- frente: letreiro eletrônico, para-brisa, faróis e grade -->
        <rect class="bus-front-face" x="8" y="6" width="48" height="46" fill="${upper}" />
        <rect x="8" y="6" width="48" height="5" fill="${lower}" />
        <rect class="bus-headlight" x="9.5" y="12.5" width="5.5" height="7" rx="2" fill="#fef3c7" stroke="#92400e" stroke-width="0.7" />
        <rect class="bus-headlight" x="49" y="12.5" width="5.5" height="7" rx="2" fill="#fef3c7" stroke="#92400e" stroke-width="0.7" />
        <rect class="bus-destination-sign" x="15.5" y="10" width="33" height="15" rx="2" fill="#0b0f16" stroke="#334155" stroke-width="0.8" />
        ${signLineSvg}
        <path class="bus-windshield" d="M13,28 L51,28 L49,47 L15,47 Z" fill="#17263b" />
        <path d="M17,30 L27,30 L24,45 L16.5,45 Z" fill="#3d5a7a" opacity="0.8" />
        <line x1="32" y1="28" x2="32" y2="47" stroke="${upper}" stroke-width="2" />
        <rect x="8" y="47" width="48" height="5" fill="${lower}" />
        <g class="bus-front-grille" stroke="#475569" stroke-width="1.1">
          <line x1="25" y1="49.5" x2="39" y2="49.5" />
        </g>
        <rect x="10" y="48" width="4" height="3" rx="1" fill="#f59e0b" />
        <rect x="50" y="48" width="4" height="3" rx="1" fill="#f59e0b" />

        <!-- teto: ar-condicionado e claraboias discretos -->
        <g class="bus-roof-equipment">
          <rect x="23" y="84" width="18" height="58" rx="5" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <g stroke="#b6c2cf" stroke-width="1.6" stroke-linecap="round">
            <line x1="27" y1="96" x2="37" y2="96" />
            <line x1="27" y1="103" x2="37" y2="103" />
            <line x1="27" y1="110" x2="37" y2="110" />
            <line x1="27" y1="122" x2="37" y2="122" />
            <line x1="27" y1="129" x2="37" y2="129" />
            <line x1="27" y1="136" x2="37" y2="136" />
          </g>
          <rect x="25" y="156" width="14" height="30" rx="3" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.5" y="160" width="9" height="22" rx="2" fill="#e8eef4" />
          <rect x="25" y="202" width="14" height="30" rx="3" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.5" y="206" width="9" height="22" rx="2" fill="#e8eef4" />
        </g>
        ${brand ? `<text class="bus-brand" x="21.5" y="160" font-size="7.5" font-weight="800" letter-spacing="1.6" text-anchor="middle" fill="${brandColor}" font-family="Arial, sans-serif" transform="rotate(-90 21.5 160)">${brand}</text>` : ''}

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

function getTremLiverySvg(letreiroText) {
  // Carro Trem das metropolitanas: azul-marinho, detalhes laranja.
  return getDetailedBusSvg({
    upper: '#0b2f6b', lower: '#f8fafc', roof: '#eef2f7', accent: '#f97316',
    signText: letreiroText || 'TREM', signColor: '#ff7a1a',
    brand: 'TREM', brandColor: '#0b2f6b', diagonalAccents: true
  });
}

// Municipal de Ibirité (foto do Fagner): azul na parte de cima e branco
// na parte de baixo, faixa discreta e letreiro laranja com a linha.
function getMunicipalIbiriteLiverySvg(letreiroText) {
  return getDetailedBusSvg({
    upper: '#1976c9', lower: '#ffffff', roof: '#eaf4fd', accent: '#f5c518',
    signText: letreiroText || 'IBIRITÉ', signColor: '#ff7a1a',
    brand: 'IBIRITÉ', brandColor: '#1976c9'
  });
}

// Belo Horizonte (BHTRANS): azul BHTrans já existente no código, com
// faixa clara/amarela e letreiro da linha.
function getBhtransLiverySvg(letreiroText) {
  return getDetailedBusSvg({
    upper: '#1d5fa7', lower: '#f8fafc', roof: '#e8eff7', accent: '#f5c518',
    signText: letreiroText || 'BHTRANS', signColor: '#ffb020',
    brand: 'BHTRANS', brandColor: '#1d5fa7'
  });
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
  const playerImg = (typeof busMarker !== 'undefined' && busMarker)
    ? busMarker.getElement().querySelector('.bus-marker-img') : null;
  imgs.forEach((img) => {
    const boost = (currentViewMode === 'orbit360' && img === playerImg) ? 1.7 : 1;
    img.style.setProperty('width', (widthPx * boost).toFixed(2) + 'px', 'important');
    img.style.setProperty('height', (heightPx * boost).toFixed(2) + 'px', 'important');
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
// ÁUDIO: MOTOR E BUZINA
// Sintetizados por padrão. Para usar sons reais, coloque o caminho de um MP3
// (ex.: 'assets/motor_onibus.mp3') nas constantes abaixo.
// ============================================================
const ENGINE_AUDIO_URL = '';
const HORN_AUDIO_URL = '';

let audioCtx = null;
let audioMasterGain = null;
let engineSynth = null;
let engineBufferGain = null;
let engineBufferSource = null;
let hornBuffer = null;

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
  const osc1 = audioCtx.createOscillator();
  osc1.type = 'sine';
  const osc2 = audioCtx.createOscillator();
  osc2.type = 'sine';
  const lp = audioCtx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 150;
  lp.Q.value = 0.5;
  const gain = audioCtx.createGain();
  gain.gain.value = 0;
  const rumble = audioCtx.createBufferSource();
  rumble.buffer = createBrownNoiseBuffer(audioCtx);
  rumble.loop = true;
  osc1.connect(lp);
  osc2.connect(lp);
  rumble.connect(lp);
  lp.connect(gain);
  gain.connect(audioMasterGain);
  osc1.start();
  osc2.start();
  rumble.start();
  engineSynth = { osc1, osc2, lp, gain };
}

function startRealEngineLoop(buffer) {
  engineBufferSource = audioCtx.createBufferSource();
  engineBufferSource.buffer = buffer;
  engineBufferSource.loop = true;
  engineBufferGain = audioCtx.createGain();
  engineBufferGain.gain.value = 0;
  engineBufferSource.connect(engineBufferGain);
  engineBufferGain.connect(audioMasterGain);
  engineBufferSource.start();
  if (engineSynth) engineSynth.gain.gain.value = 0;
}

async function initAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    audioMasterGain = audioCtx.createGain();
    audioMasterGain.gain.value = 0.9;
    audioMasterGain.connect(audioCtx.destination);
    startSynthEngine();
    loadOptionalAudioBuffer(ENGINE_AUDIO_URL).then((buf) => { if (buf) startRealEngineLoop(buf); });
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

function updateEngineSound(speedKmh, throttle, active) {
  if (!active) {
    stopAllTrafficEngineAudio();
    if (brakeGain && audioCtx) brakeGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.1);
  }
  if (!audioCtx || !engineSynth) return;
  const now = audioCtx.currentTime;
  const s = Math.min(1, Math.abs(speedKmh) / 200);
  const level = active ? 0.05 + s * 0.06 + (throttle ? 0.02 : 0) : 0;
  const useReal = Boolean(engineBufferGain);

  engineSynth.gain.gain.setTargetAtTime(useReal ? 0 : level, now, 0.08);
  const f = 30 + s * 45 + (throttle ? 8 : 0);
  engineSynth.osc1.frequency.setTargetAtTime(f, now, 0.05);
  engineSynth.osc2.frequency.setTargetAtTime(f * 0.5, now, 0.05);
  engineSynth.lp.frequency.setTargetAtTime(120 + s * 80, now, 0.1);

  if (useReal) {
    engineBufferGain.gain.setTargetAtTime(level * 1.6, now, 0.08);
    if (engineBufferSource) {
      engineBufferSource.playbackRate.setTargetAtTime(0.75 + s * 0.9, now, 0.1);
    }
  }
}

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
  if (e.code === 'KeyH' && !e.repeat) honk();
});

function createBusMarkerElement(bodyColor, stripeColor, categoryKey, letreiroText, prefixCode = '', opacity = '1') {
  const wrap = document.createElement('div');
  wrap.className = 'bus-marker-wrap';
  wrap.style.opacity = opacity;

  const beam = document.createElement('div');
  beam.className = 'bus-headlight-beam';

  const img = document.createElement('img');
  img.className = 'bus-marker-img';
  img.src = getBusSvg(bodyColor, stripeColor, categoryKey, letreiroText);
  img.dataset.real = '1';

  wrap.appendChild(beam);
  wrap.appendChild(img);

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
    imgEl.src = getBusSvg(preset.bodyColor, preset.stripeColor, chosenModel, activeLetreiroText);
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
  if (currentViewMode === 'orbit360') refreshOrbit360Panel();
}

function bindControlTouch(elementId, keyName) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (keyName === 'Up') {
      handleAccelerate();
      if (currentGameMode === 'free') freeCruiseEngaged = true;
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

  const markPressed = (dir) => {
    document.getElementById('btnFreeWheelLeft')?.classList.toggle('pressed', dir < 0);
    document.getElementById('btnFreeWheelRight')?.classList.toggle('pressed', dir > 0);
    keysPressed.Left = dir < 0;
    keysPressed.Right = dir > 0;
  };
  const applyHeldAngle = (deg) => {
    freeWheelHeldAngleDeg = Math.max(-FREE_WHEEL_MAX_ANGLE_DEG,
      Math.min(FREE_WHEEL_MAX_ANGLE_DEG, deg));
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
      triggerFreeTapSteer(tapDir);
    }
  };

  stage.addEventListener('pointerdown', (e) => {
    if (activePointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    activePointerId = e.pointerId;
    downAtMs = performance.now();
    maxDragDeg = 0;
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
    startWheelAngle = dir * 28;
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
    if (e.pointerId !== activePointerId || !steeringActive) return;
    e.preventDefault();
    // Só o movimento horizontal conta. Arrastar para cima/baixo, sem mover
    // para o lado, mantém o mesmo ângulo e não vira o ônibus.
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
  activeLetreiroText = (lineData.nome || modelMeta.name).slice(0, 22);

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
const FREE_GPS_STOP_APPROACH_METERS = 300;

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
  isReturnTrip: false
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
  const show = currentGameMode === 'free' && freeGps.active;
  freePassengerHud.style.display = show ? 'block' : 'none';
  if (show) {
    freePassengerHud.textContent = `🧍 Passageiros: ${freeGps.passengersOnboard}/${freeGps.passengerCapacity}`;
  }
}

function animateFreePeople(count, entering) {
  if (!count || count <= 0) return;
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

// Parada intermediária: 5 s com contagem e saída automática ao terminar
// (freio manual segura). Ponto final/retorno: 60 s (autoDepart conforme
// o fluxo: final libera o botão de retorno; retorno arranca sozinho).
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
  if (dwell.autoDepart) {
    return { locked: false, finished: true, autoDepart: true };
  }
  dwell.waitingAccelerate = true;
  if (!acceleratePressed) dwell.accelerateReleased = true;
  if (acceleratePressed && dwell.accelerateReleased) {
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

// Teto suave ao se aproximar da próxima parada/destino, para chegar
// devagar e a parada obrigatória disparar com o ônibus quase parado.
function freeGpsStopApproachCapKmh(remainingMeters) {
  if (!Number.isFinite(remainingMeters) || remainingMeters < 0 ||
      remainingMeters > FREE_GPS_STOP_APPROACH_METERS) return null;
  return Math.max(12, Math.min(35, 12 + remainingMeters * 0.08));
}

function updateFreeStopDwellBanner() {
  const dwell = freeGps.dwell;
  if (!dwell || currentGameMode !== 'free') {
    freeStopDwellBanner.style.display = 'none';
    return;
  }
  freeStopDwellBanner.style.display = 'block';
  freeStopDwellBanner.textContent = dwell.manualHold && dwell.remainingSeconds <= 0
    ? `🚏 ${dwell.name} — segurando no freio. Solte para sair`
    : dwell.waitingAccelerate
      ? `🚏 ${dwell.name} — embarque concluído. Aperte ▲ para sair`
      : `🚏 Parada: ${dwell.name} — aguardando passageiros… ${Math.ceil(dwell.remainingSeconds)}s`;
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
  for (let i = 1; i < coords.length - 1; i++) {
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
  for (const point of passengerPoints || []) {
    // Ponto pulado do ritmo 2+1 não avisa nem reduz: passa direto.
    if (!point.served && point.mandatoryStop !== false &&
        point.routeMeters > progressMeters - 20) {
      candidates.push({
        kind: 'point',
        name: point.name ? `P — ${point.name}` : `Ponto P ${point.id}`,
        routeMeters: point.routeMeters,
        ref: point,
        mandatory: true
      });
      break;
    }
  }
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
    text: `🚏 Ponto à frente: ${nextStop.name} em ${formatGpsDistance(nextStop.remainingMeters)} — reduza`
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
      input.dataset.freePlaceAutocomplete === '1') return false;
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
  freeGps.passengerCapacity = freePassengerCapacityForType(freeGps.passengerType);
  if (!options.preservePassengers) {
    // Já sai do ponto inicial com passageiros; enche no começo da viagem.
    freeGps.passengersOnboard = freeInitialPassengersOnboard(
      freeGps.passengerCapacity, freeGps.passengerType);
    freeGps.dwell = null;
    freeGps.isReturnTrip = Boolean(options.isReturnTrip);
    freeGps.returnAvailable = false;
    if (typeof freeReturnButton !== 'undefined') freeReturnButton.style.display = 'none';
  }
  freeGps.passengersOnboard = Math.min(freeGps.passengersOnboard, freeGps.passengerCapacity);
  // Pontos P de reserva nascem com a rota e já aparecem na saída; a
  // consulta de lugares movimentados só nomeia/acrescenta depois.
  freeGps.passengerPoints = generateFreePassengerPoints(
    freeGps.totalMeters, Math.random, freeGps.coords, freeGps.cumulativeMeters,
    freeGps.passengerType, freeGps.steps);
  freeGps.active = true;
  if (map && options.drawNow) drawFreeGpsRoute();
  const passengerRequestId = ++freeGps.passengerPointsRequestId;
  void enrichFreePassengerPoints(passengerRequestId, freeGps.coords,
    freeGps.cumulativeMeters, freeGps.totalMeters);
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
  if (!map || point.served) return null;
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

  // Pontos P já visíveis desde a saída, sinalizados com a letra P.
  for (const point of freeGps.passengerPoints) {
    const marker = createFreePassengerPointMarker(point);
    if (marker) freeGps.markers.push(marker);
  }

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

async function recalcFreeGpsRoute() {
  if (!freeGps.active || freeGps.recalculating) return;
  const remaining = freeGps.waypoints.slice(freeGps.nextWaypointIndex);
  if (remaining.length === 0) return;
  freeGps.recalculating = true;
  freeGps.lastRecalcAtMs = performance.now();
  showAlert('🧭 Recalculando rota…');
  try {
    const points = [[busLng, busLat], ...remaining.map(wp => wp.coords)];
    const route = await fetchFreeGpsRoute(points);
    if (!route) throw new Error('OSRM sem rota');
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
    freeGps.offRouteSeconds = 0;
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
  freeGps.passengersOnboard = 0; // esvaziou no destino
  applyFreeGpsRoute(
    { coords: reversedCoords, distanceMeters: freeGps.totalMeters, legDistances, steps: [] },
    reversedWaypoints,
    { isReturnTrip: true, drawNow: true }
  );
  freeGps.nextWaypointIndex = 1;
  busLng = reversedCoords[0][0];
  busLat = reversedCoords[0][1];
  vehicleHeading = calculateBearing(reversedCoords[0], reversedCoords[1]);
  smoothHeading = vehicleHeading;
  targetHeading = vehicleHeading;
  currentCameraBearing = vehicleHeading;
  currentSpeedKmh = 0;
  freeCruiseEngaged = false;
  freeReturnButton.style.display = 'none';
  drawFreeGpsRoute();
  updateFreePassengerHud();
  // Retorno: 60 s de espera no ponto e arranca sozinho ao terminar.
  freeGps.dwell = createFreeStopDwell(
    reversedWaypoints[0].name, 0, null, FREE_FINAL_DWELL_SECONDS,
    { autoDepart: true, isFinal: false });
  updateFreeStopDwellBanner();
  showAlert(`↩ Retorno para ${reversedWaypoints[reversedWaypoints.length - 1].name} — saindo em ${FREE_FINAL_DWELL_SECONDS} segundos`);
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
  const jamCap = freeGpsJamCapAt(freeGps.progressMeters, freeGps.jams);
  let approachCap = null;
  const nextWp = freeGps.waypoints[freeGps.nextWaypointIndex];
  if (nextWp && !freeGps.dwell &&
      freeGps.traveledMeters >= FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) {
    approachCap = freeGpsStopApproachCapKmh(nextWp.routeMeters - freeGps.progressMeters);
  }
  // Ponto P: reduz ao aproximar; acelerar forte (▲ segurado) passa direto.
  if (!freeGps.dwell && !keysPressed.Up &&
      freeGps.traveledMeters >= FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) {
    const nextStop = nextFreeStopAhead(freeGps.progressMeters, freeGps.waypoints,
      freeGps.nextWaypointIndex, freeGps.passengerPoints);
    if (nextStop && nextStop.kind === 'point') {
      const pointCap = freePointApproachCapKmh(nextStop.remainingMeters);
      if (pointCap !== null) {
        approachCap = approachCap === null ? pointCap : Math.min(approachCap, pointCap);
      }
    }
  }
  if (jamCap === null) return approachCap;
  if (approachCap === null) return jamCap;
  return Math.min(jamCap, approachCap);
}

function serveFreePassengerPointsNear(routeMeters, radiusMeters = 150, isDestination = false) {
  const nearby = freeGps.passengerPoints.filter(point =>
    !point.served && Math.abs(point.routeMeters - routeMeters) <= radiusMeters);
  const waiting = nearby.reduce((sum, point) => sum + Math.max(0, point.waiting || 0), 0);
  const fraction = freeGps.totalMeters > 0 ? routeMeters / freeGps.totalMeters : 0;
  const result = exchangeFreePassengers({
    onboard: freeGps.passengersOnboard,
    waiting,
    capacity: freeGps.passengerCapacity,
    fraction,
    isDestination
  });
  freeGps.passengersOnboard = result.onboard;
  for (const point of nearby) {
    point.served = true;
    point.waiting = 0;
  }
  if (result.alighted > 0) animateFreePeople(result.alighted, false);
  if (result.boarded > 0) {
    setTimeout(() => animateFreePeople(result.boarded, true), result.alighted > 0 ? 1400 : 0);
  }
  if (result.full && result.leftBehind > 0) {
    showAlert(`🚌 Ônibus lotado — ${result.leftBehind} passageiro(s) ficaram no ponto`);
  } else if (result.boarded > 0 || result.alighted > 0) {
    showAlert(`🧍 ${result.boarded} embarcaram • ${result.alighted} desceram • ${freeGps.passengersOnboard}/${freeGps.passengerCapacity}`);
  }
  updateFreePassengerHud();
  drawFreeGpsRoute();
  return result;
}

function beginFreeStopDwell(name, waypointIndex = null, pointId = null, options = {}) {
  currentSpeedKmh = 0;
  freeCruiseEngaged = false;
  const point = pointId
    ? freeGps.passengerPoints.find(pt => pt.id === pointId)
    : null;
  const strategic = Boolean(options.strategic || point?.strategic ||
    freeGps.passengerType === 'rodoviaria');
  const dwellSeconds = options.dwellSeconds || point?.dwellSeconds ||
    freeStopDwellSecondsFor(freeGps.passengerType, strategic);
  serveFreePassengerPointsNear(freeGps.progressMeters, 150, Boolean(options.isDestination));
  freeGps.dwell = createFreeStopDwell(name, waypointIndex, pointId, dwellSeconds, {
    autoDepart: options.autoDepart !== false,
    isFinal: Boolean(options.isFinal)
  });
  updateFreePassengerHud();
  updateFreeStopDwellBanner();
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
        beginFreeStopDwell(nextWp.name, arrivedIndex, null, { strategic: freeGps.passengerType === 'rodoviaria' });
      } else {
        const alight = alightFreePassengers(freeGps.passengersOnboard, true);
        freeGps.passengersOnboard = alight.onboard;
        if (alight.alighted > 0) animateFreePeople(alight.alighted, false);
        updateFreePassengerHud();
        freeGps.arrived = true;
        freeGps.returnAvailable = false;
        freeReturnButton.style.display = 'none';
        // Só o ponto final (e o retorno) espera 60 s; ao terminar a
        // contagem, libera o botão de retorno (ver gameLoop).
        beginFreeStopDwell(nextWp.name, freeGps.nextWaypointIndex, null, {
          dwellSeconds: FREE_FINAL_DWELL_SECONDS,
          autoDepart: true,
          isFinal: true,
          isDestination: true
        });
        showAlert(`🏁 Você chegou: ${nextWp.name} — aguardando ${FREE_FINAL_DWELL_SECONDS} segundos no ponto final`);
        removeFreeGpsAdvanceMarker();
        freeGpsBanner.classList.remove('advance', 'urgent');
        freeGpsBanner.style.display = 'none';
        return;
      }
    }
  }

  // Ponto P: se ele parar perto, embarque com espera; passar direto segue.
  // Nunca logo na saída: exige viagem andada e ponto longe da origem.
  if (!freeGps.dwell) {
    const point = freeGps.passengerPoints.find(pt => !pt.served && (
      // Ponto obrigatório do ritmo 2+1: para ao chegar nele, mesmo que
      // a redução automática ainda não tenha zerado a velocidade.
      (pt.mandatoryStop !== false &&
        freeGps.traveledMeters >= FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS &&
        pt.routeMeters >= FREE_GPS_PASSENGER_MIN_ROUTE_METERS &&
        freeGps.distanceToRouteMeters <= FREE_GPS_OFF_ROUTE_METERS &&
        freeGps.progressMeters >= pt.routeMeters - 15 &&
        freeGps.progressMeters <= pt.routeMeters + 90) ||
      // Ponto pulado: só para se ele frear manualmente até parar nele.
      shouldTriggerFreePassengerPoint({
        traveledMeters: freeGps.traveledMeters,
        progressMeters: freeGps.progressMeters,
        pointRouteMeters: pt.routeMeters,
        distanceToRouteMeters: freeGps.distanceToRouteMeters,
        speedKmh: currentSpeedKmh,
        dwellActive: false
      })));
    if (point) beginFreeStopDwell(point.name ? `P — ${point.name}` : `Ponto P ${point.id}`, null, point.id, { strategic: point.strategic, dwellSeconds: point.dwellSeconds });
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
  if (!box || box.querySelectorAll('.free-gps-stop-row').length >= FREE_GPS_MAX_STOPS) return;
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
  syncModeBodyClass();
  const chosenFreeCategory = 'urbano';
  freeGps.passengerType = document.getElementById('selectFreePassengerType')?.value || 'metropolitana';
  freeGps.passengerCapacity = freePassengerCapacityForType(freeGps.passengerType);
  freeGps.passengersOnboard = 0;
  freeGps.dwell = null;
  const modelMeta = getModelMeta(chosenFreeCategory);
  playerBusPrefix = '';
  currentVehicleType = chosenFreeCategory;
  activeLetreiroText = modelMeta.name.slice(0, 22);
  activePresetKey = document.getElementById('selectColorFree').value || 'vermelho';
  const chosenTimeMode = 'day';
  const chosenWeather = 'limpo';
  const chosenEventsOn = false; // sem opção no menu: na rota GPS são no máximo 2, em avenida movimentada
  const originEntry = readFreePlaceEntry(document.getElementById('inputFreeLocation'));
  const locationQuery = originEntry.name;
  saveUserPreferences({
    colorFree: activePresetKey,
    timeMode: chosenTimeMode,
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

  // Velocidade/cruzeiro são decididos depois da pesquisa de endereço:
  // se ele pesquisou um lugar e achou, o ônibus nasce parado lá.
  currentSpeedKmh = 0;
  freeCruiseEngaged = false;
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
  startTripTimer();

  let targetCoords = [-43.941879, -19.913783];
  let foundSearchedLocation = false;
  const destinationEntry = readFreePlaceEntry(document.getElementById('inputFreeDestination'));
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
      // Nasce parado na origem, alinhado com o início do trajeto.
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

  if (foundSearchedLocation) {
    // Parado no local pesquisado/origem: só sai do lugar quando apertar ▲
    // (acelerar já liga o freeCruiseEngaged na lógica existente).
    currentSpeedKmh = 0;
    freeCruiseEngaged = false;
  } else {
    currentSpeedKmh = CRUISE_TARGET_KMH;
    freeCruiseEngaged = true;
  }

  startSimulation(targetCoords, targetCoords, chosenTimeMode === 'night');
  if (gpsRouteReady) {
    const totalKm = (freeGps.totalMeters / 1000).toFixed(1).replace('.', ',');
    showAlert(freeGps.destinationNearOrigin
      ? `⚠️ O destino parece ficar colado na origem — confira o endereço. Rota de ${totalKm} km pronta, aperte ▲ para sair`
      : `🧭 Rota pronta: ${totalKm} km até ${destinationQuery} — aperte ▲ para sair`);
  } else if (foundSearchedLocation) {
    showAlert(`📍 Parado em: ${locationQuery} — aperte ▲ para sair`);
  } else if (locationQuery) {
    showAlert(`⚠️ Não achei “${locationQuery}” — começando no ponto padrão, cruzeiro 80 km/h`);
  } else {
    showAlert(chosenTimeMode === 'night' ? '🌙 Modo Livre • Cruzeiro 80 km/h' : '🗺️ Modo Livre • Cruzeiro 80 km/h');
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

function startSimulation(baseCoords, initialRenderCoords, startAtNight = false) {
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
    btnTripToggle.style.display = 'block';
    sideMinimapBox.style.display = 'flex';
    drawSideMinimap(null, []);
  }

  busLng = baseCoords[0];
  busLat = baseCoords[1];

  const startRender = initialRenderCoords || baseCoords;
  initMap(startRender);
  applyDayNightTheme(false, true); // sempre abre no modo dia
  applyWeatherMode(currentWeatherMode, true);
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
  tryUnlockOrientation();
  stopTripTimer();
  resetActiveStops();
  clearSameDirTraffic();
  clearRoadArrows();
  clearFreeGpsRoute();
  resetRoadEventsForSession([]);
  setCabinView(false);
  applyDayNightTheme(false, true);
  currentGameMode = 'line';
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
  freeCruiseEngaged = false;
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
  mapBanner.style.display = 'none';
  hideRearIndicator();
  driverHeadlightCone.classList.remove('active');
  freePassengerHud.style.display = 'none';
  freeStopDwellBanner.style.display = 'none';

  document.getElementById('cardLineMode').style.display = 'none';
  document.getElementById('cardFreeMode').style.display = 'none';
  document.getElementById('cardMainMenu').style.display = 'block';
  setupModal.style.display = 'flex';
  updateForceLandscape();
}

document.getElementById('btnExitGame').addEventListener('click', exitGame);

function mostrarRelatorioFinal() {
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

function getBusSvg(bodyColor, stripeColor, categoryKey = 'urbano', letreiroText = 'EXECUTIVO') {
  const meta = getModelMeta(categoryKey);
  if (categoryKey === 'municipal_ibirite') return getMunicipalIbiriteLiverySvg(letreiroText);
  if (categoryKey === 'bhtrans') return getBhtransLiverySvg(letreiroText);
  if (categoryKey === 'metropolitano_trem') return getTremLiverySvg(letreiroText);

  // Presets especiais escolhidos no Modo Livre abrem com a pintura deles.
  const body = safeBusColor(bodyColor, '#dc2626');
  const stripe = safeBusColor(stripeColor, '#ffffff');
  if (body.toLowerCase() === '#1976c9' && stripe.toLowerCase() === '#ffffff') {
    return getMunicipalIbiriteLiverySvg(letreiroText);
  }
  if (body.toLowerCase() === '#1d5fa7' && stripe.toLowerCase() === '#e2e8f0') {
    return getBhtransLiverySvg(letreiroText);
  }
  if (body.toLowerCase() === '#2a1974' && stripe.toLowerCase() === '#ea7302') {
    return getTremLiverySvg(letreiroText);
  }

  // Mesmo modelo bonito, na cor escolhida: lateral na cor do ônibus,
  // saia branca embaixo, teto claro e faixa na cor do detalhe.
  const isWhiteBody = body.toLowerCase() === '#ffffff';
  const isBlackBody = body.toLowerCase() === '#000000';
  const brandByCategory = {
    move: 'MOVE', metropolitano: 'METROPOLITANO', rodoviario: 'RODOVIÁRIO'
  };
  return getDetailedBusSvg({
    upper: body,
    lower: isWhiteBody ? '#e2e8f0' : '#f8fafc',
    roof: isBlackBody ? '#2b3440' : lightenBusColor(body, 0.82),
    accent: stripe.toLowerCase() === body.toLowerCase() ? '#f8fafc' : stripe,
    signText: String(letreiroText || '').startsWith('Urbano') ? 'URBANO' : letreiroText,
    signColor: '#ffb020',
    brand: brandByCategory[meta.id] || '',
    brandColor: isWhiteBody ? '#64748b' : body,
    variant: meta.id === 'rodoviario' ? 'rodoviario' : 'urbano'
  });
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
    // Reaproveita tiles já baixados ao voltar por ruas conhecidas.
    maxTileCacheSize: 320,
    maxTileCacheZoomLevels: 6,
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
    '1'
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
// Frequência maior: já nascem carros no trajeto à frente e novos
// saem do ponto inicial em intervalos curtos. Todos seguem fielmente
// o trajeto do carro titular (mesma rota, sem cortar caminho).
// Ultrapassagem limpa: quem ultrapassa muda para a faixa da esquerda
// (deslocamento lateral pequeno, dentro da via) e volta para a faixa
// da rota ao terminar — nunca sai do trajeto. Não é corrida:
// velocidades variadas e naturais, com distância de segurança.
// ============================================================

const SUPPORT_CAR_COLORS = [
  { bodyColor: '#1d5fa7', stripeColor: '#e2e8f0' },
  { bodyColor: '#ea580c', stripeColor: '#ffff00' },
  { bodyColor: '#16a34a', stripeColor: '#ffffff' },
  { bodyColor: '#e2e8f0', stripeColor: '#334155' }
];

const MUNICIPAL_METROPOLITAN_INTERVAL_KM = 3.0;
const HIGHWAY_INTERVAL_KM = 12.0;
// Faixa da esquerda só durante a ultrapassagem: deslocamento lateral
// de -3,0 m a partir da faixa da rota (total entre -2,15 m e +0,85 m
// do eixo do trajeto — sempre dentro da via, nunca fora da rota).
const OVERTAKE_LANE_SHIFT_METERS = -3.0;
const AUX_MAX_CONCURRENT_URBAN = 6;
const AUX_MAX_CONCURRENT_ROAD = 4;

// Plano de velocidade/faixa de um carro auxiliar.
// deltaAlongMeters = posição do titular - posição do auxiliar ao longo
// da rota (positivo: auxiliar atrás; negativo: auxiliar à frente).
function auxiliaryOvertakePlan(deltaAlongMeters, baseSpeedKmh, playerSpeedKmh, maxSpeedKmh, isOvertaker, wasOvertaking) {
  const behind = deltaAlongMeters;
  let overtaking = Boolean(wasOvertaking);
  // Começa a ultrapassar: atrás, perto, e com fôlego para passar
  // (ou o titular parado no ponto, que ele contorna devagar).
  if (!overtaking && behind > -5 && behind < 320 &&
      (isOvertaker || playerSpeedKmh < 3)) {
    overtaking = true;
  }
  // Terminou: já está bem à frente, volta para a faixa da rota.
  if (overtaking && behind < -48) overtaking = false;

  let targetSpeedKmh = baseSpeedKmh;
  let desiredLateralShift = 0;
  if (overtaking) {
    if (playerSpeedKmh < 3) {
      targetSpeedKmh = Math.max(24, Math.min(baseSpeedKmh, 42));
    } else {
      targetSpeedKmh = Math.min(maxSpeedKmh, Math.max(baseSpeedKmh, playerSpeedKmh + 13));
    }
    // Muda de faixa com antecedência e só volta depois de passar.
    if (behind < 95) desiredLateralShift = OVERTAKE_LANE_SHIFT_METERS;
  } else if (behind > 0 && behind < 48) {
    // Atrás sem ultrapassar: acompanha sem colar no titular.
    targetSpeedKmh = Math.min(baseSpeedKmh, Math.max(0, playerSpeedKmh - (behind < 26 ? 6 : 0)));
  }
  // À frente, anda no ritmo dele: se for mais lento, o titular
  // ultrapassa; se for mais rápido, segue viagem sem frear à toa.
  return { targetSpeedKmh, desiredLateralShift, overtaking };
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
  isRoadLine: false,
  spawnIntervalKm: MUNICIPAL_METROPOLITAN_INTERVAL_KM,
  nextSpawnKm: MUNICIPAL_METROPOLITAN_INTERVAL_KM,
  shortRouteDispatchDelayMs: 24000,
  elapsedActiveMs: 0,
  nextTimeDispatchMs: 24000,
  spawnedCount: 0,
  heldSpawnPending: false,
  postGoalWaveSpawned: false,
  initialSeeded: false,
  lastToastMessage: '',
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

function getAuxiliaryIntervalMs(totalKm, isRoadLine) {
  // Frequência bem maior que antes: carro novo da mesma linha saindo
  // do ponto inicial a cada ~1,5-2 min no urbano/metropolitano.
  if (isRoadLine) {
    return 4 * 60 * 1000;  // Rodoviárias: 4 min
  }
  if (totalKm <= 12) {
    return 90 * 1000;      // Até 12 km: 90 s
  }
  if (totalKm <= 30) {
    return 110 * 1000;     // > 12 km até 30 km: 110 s
  }
  return 2 * 60 * 1000;    // Acima de 30 km: 2 min
}

function configureTrafficThresholdsForRoute(pathCoords, isRoad = false, mainPrefix = '38185') {
  const totalKm = computeRouteTotalKm(pathCoords);
  const intervalKm = isRoad ? HIGHWAY_INTERVAL_KM : MUNICIPAL_METROPOLITAN_INTERVAL_KM;
  const delayMs = getAuxiliaryIntervalMs(totalKm, Boolean(isRoad));

  sameDirTraffic.totalRouteKm = totalKm;
  sameDirTraffic.isRoadLine = Boolean(isRoad);
  sameDirTraffic.spawnIntervalKm = intervalKm;
  sameDirTraffic.nextSpawnKm = intervalKm;
  sameDirTraffic.shortRouteDispatchDelayMs = delayMs;
  sameDirTraffic.elapsedActiveMs = 0;
  // Primeiro carro de trás sai logo (25 s urbano / 60 s rodoviária),
  // depois segue o intervalo normal.
  sameDirTraffic.nextTimeDispatchMs = isRoad ? 60000 : 25000;
  sameDirTraffic.spawnedCount = 0;
  sameDirTraffic.heldSpawnPending = false;
  sameDirTraffic.postGoalWaveSpawned = false;
  sameDirTraffic.initialSeeded = false;
  sameDirTraffic.lastToastMessage = '';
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
  sameDirTraffic.elapsedActiveMs = 0;
  sameDirTraffic.spawnedCount = 0;
  sameDirTraffic.spawnIntervalKm = MUNICIPAL_METROPOLITAN_INTERVAL_KM;
  sameDirTraffic.nextSpawnKm = MUNICIPAL_METROPOLITAN_INTERVAL_KM;
  sameDirTraffic.heldSpawnPending = false;
  sameDirTraffic.postGoalWaveSpawned = false;
  sameDirTraffic.initialSeeded = false;
  sameDirTraffic.lastToastMessage = '';
  sameDirTraffic.lastCloseAlertTime = 0;
  hideRearIndicator();
  drawSideMinimap(null, [], null);
}

function isStartPointClearForSpawn() {
  const maxConcurrent = sameDirTraffic.isRoadLine
    ? AUX_MAX_CONCURRENT_ROAD : AUX_MAX_CONCURRENT_URBAN;
  const activeCount = sameDirTraffic.vehicles.filter(v => !v.finished).length;
  if (activeCount >= maxConcurrent) return false;

  const startCoord = activePath[0];
  if (getMetersBetween([busLng, busLat], startCoord) < 75) {
    return false;
  }

  for (const v of sameDirTraffic.vehicles) {
    if (v.finished) continue;
    const vMeters = getRouteProgressMeters(v.segIndex, v.segProgress);
    if (vMeters < 65) {
      return false;
    }
  }
  return true;
}

// Estado (segmento/progresso/posição) num ponto do trajeto, a tantos
// metros do início — para o auxiliar já nascer andando na linha.
function routeStateAtMeters(routeMeters) {
  if (!Array.isArray(activePath) || activePath.length < 2) return null;
  let remaining = Math.max(0, routeMeters);
  for (let i = 0; i < activePath.length - 1; i++) {
    const segLen = getMetersBetween(activePath[i], activePath[i + 1]);
    if (remaining <= segLen || i === activePath.length - 2) {
      const progress = Math.min(remaining, segLen);
      const ratio = segLen > 0 ? progress / segLen : 0;
      return {
        lng: activePath[i][0] + (activePath[i + 1][0] - activePath[i][0]) * ratio,
        lat: activePath[i][1] + (activePath[i + 1][1] - activePath[i][1]) * ratio,
        segIndex: i,
        segProgress: progress,
        segLength: segLen,
        heading: calculateBearing(activePath[i], activePath[i + 1])
      };
    }
    remaining -= segLen;
  }
  return null;
}

function spawnSupportCarAt(routeMeters, seqNumber) {
  if (!map || !Array.isArray(activePath) || activePath.length < 2) return null;
  const state = routeStateAtMeters(routeMeters);
  if (!state) return null;

  const prefixCode = generateSupportPrefix(playerBusPrefix, sameDirTraffic.usedPrefixes);
  // Mesma linha, mesma pintura do carro titular.
  const preset = COLOR_PRESETS[activePresetKey] || COLOR_PRESETS['vermelho'];
  const modelKey = sameDirTraffic.isRoadLine
    ? 'rodoviario'
    : (getModelMeta(currentVehicleType).category === 'rodoviario' ? 'move' : currentVehicleType);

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
    paintUpper: currentBusPaint().upper,
    finished: false,
    marker: marker
  };
}

function spawnSupportCarFromStart(seqNumber) {
  return spawnSupportCarAt(0, seqNumber);
}

// Logo no começo da viagem já há carros da linha andando no trajeto
// à frente (mais frequência de encontros, sem esperar sair do terminal).
function seedInitialAuxiliaries() {
  if (sameDirTraffic.initialSeeded) return;
  sameDirTraffic.initialSeeded = true;
  const totalMeters = (sameDirTraffic.totalRouteKm || computeRouteTotalKm(activePath)) * 1000;
  const positions = sameDirTraffic.isRoadLine
    ? [900, 2200, 4200]
    : [420, 1050, 1900, 2900];
  for (const pos of positions) {
    if (pos > totalMeters - 350) break;
    sameDirTraffic.spawnedCount++;
    const car = spawnSupportCarAt(pos, sameDirTraffic.spawnedCount);
    if (car) sameDirTraffic.vehicles.push(car);
  }
}

function spawnPostGoalWaveFromStart() {
  if (sameDirTraffic.postGoalWaveSpawned || !Array.isArray(activePath) || activePath.length < 2) return;
  sameDirTraffic.postGoalWaveSpawned = true;
  sameDirTraffic.spawnedCount++;
  const car = spawnSupportCarFromStart(sameDirTraffic.spawnedCount);
  if (car) {
    sameDirTraffic.vehicles.push(car);
  }
}

function maybeSpawnSameDirTraffic(deltaTime) {
  if (currentGameMode !== 'line') return;
  if (!Array.isArray(activePath) || activePath.length < 2) return;
  seedInitialAuxiliaries();

  if (isLineFinished) {
    spawnPostGoalWaveFromStart();
    return;
  }

  const totalKm = sameDirTraffic.totalRouteKm || computeRouteTotalKm(activePath);
  const remainingKm = Math.max(0, totalKm - distanceCoveredKm);
  if (remainingKm < 0.25) return;

  if (isTripActive || Math.abs(currentSpeedKmh) > 0.2) {
    sameDirTraffic.elapsedActiveMs += deltaTime * 1000 * speedMultiplier;
  }

  const totalSecs = Math.round(sameDirTraffic.shortRouteDispatchDelayMs / 1000);
  const kmLabel = totalSecs < 120 ? `${totalSecs}s` : `${Math.round(totalSecs / 60)} min`;
  if (sameDirTraffic.elapsedActiveMs >= sameDirTraffic.nextTimeDispatchMs) {
    sameDirTraffic.heldSpawnPending = true;
    sameDirTraffic.nextTimeDispatchMs += sameDirTraffic.shortRouteDispatchDelayMs;
  }

  if (sameDirTraffic.heldSpawnPending) {
    if (!isStartPointClearForSpawn()) {
      return;
    }

    sameDirTraffic.spawnedCount++;
    const newVeh = spawnSupportCarFromStart(sameDirTraffic.spawnedCount);
    if (newVeh) {
      sameDirTraffic.vehicles.push(newVeh);
      sameDirTraffic.heldSpawnPending = false;

      const isShortRouteActive = totalKm > 0 && totalKm < sameDirTraffic.spawnIntervalKm;
      const detalhe = isShortRouteActive
        ? ` • linha curta (${Math.round(sameDirTraffic.shortRouteDispatchDelayMs / 1000)}s)`
        : ` (${kmLabel})`;
      const msg = `🚌 Carro ${newVeh.prefix} saiu do ponto inicial${detalhe}`;
      if (distanceCoveredKm < 2.5 && sameDirTraffic.lastToastMessage !== msg) {
        sameDirTraffic.lastToastMessage = msg;
        showAlert(msg);
      }
    }
  }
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

function drawSideMinimap(nextVehicleItem, trailingCandidates, upcomingTurn = null) {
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
    const faltaKm = Math.max(0, sameDirTraffic.nextSpawnKm - distanceCoveredKm);
    const faltaSeg = Math.max(0, Math.round((sameDirTraffic.nextTimeDispatchMs - sameDirTraffic.elapsedActiveMs) / 1000));
    const isShortRoute = sameDirTraffic.totalRouteKm > 0 && sameDirTraffic.totalRouteKm < sameDirTraffic.spawnIntervalKm;
    badgeEl.textContent = isShortRoute ? `Em ${faltaSeg}s` : `Em ${faltaKm.toFixed(1)}km`;
    infoEl.textContent = isShortRoute ? `Saída em ${faltaSeg}s (rota curta)` : `Próximo em ${faltaKm.toFixed(1)} km`;
    return;
  }

  for (const v of activeList) {
    const [vLaneLng, vLaneLat] = applyRightLaneOffset(
      v.lng,
      v.lat,
      v.smoothHeading ?? v.heading,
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

  const playerRouteMeters = getRouteProgressMeters(currentSegIndex, segProgressMeters);
  const trailingCandidates = [];
  let nextVehicleSummary = null;
  const routeMetersById = new Map();
  for (const other of sameDirTraffic.vehicles) {
    if (!other.finished) {
      routeMetersById.set(other.id, getRouteProgressMeters(other.segIndex, other.segProgress));
    }
  }

  for (const v of sameDirTraffic.vehicles) {
    if (v.finished || !v.marker) continue;

    const vRouteMeters = getRouteProgressMeters(v.segIndex, v.segProgress);
    const deltaAlongRouteMeters = playerRouteMeters - vRouteMeters;
    const absDeltaMeters = Math.abs(deltaAlongRouteMeters);
    const directDistMeters = getMetersBetween([v.lng, v.lat], [busLng, busLat]);

    const statusLabel = deltaAlongRouteMeters > 10
      ? 'Ultrapassando'
      : (deltaAlongRouteMeters > -22 ? 'Alinhado' : 'À frente');

    if (!nextVehicleSummary || directDistMeters < nextVehicleSummary.distMeters) {
      nextVehicleSummary = {
        id: v.id,
        prefix: v.prefix,
        routeMeters: vRouteMeters,
        distMeters: directDistMeters,
        speedKmh: v.speedKmh,
        statusLabel: statusLabel
      };
    }

    if (deltaAlongRouteMeters > 4) {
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

    const maxTrafficSpeed = sameDirTraffic.isRoadLine ? 132 : 132;
    const plan = auxiliaryOvertakePlan(
      deltaAlongRouteMeters,
      v.baseSpeedKmh,
      currentSpeedKmh,
      maxTrafficSpeed,
      Boolean(v.isOvertaker),
      Boolean(v.overtaking)
    );
    v.overtaking = plan.overtaking;
    let targetSpeedKmh = plan.targetSpeedKmh;
    let desiredLateralShift = plan.desiredLateralShift;

    // Não cola no auxiliar da frente: acompanha com distância, ou
    // contorna devagar se o da frente estiver parado no ponto.
    for (const other of sameDirTraffic.vehicles) {
      if (other === v || other.finished) continue;
      const gapAhead = (routeMetersById.get(other.id) ?? Infinity) - vRouteMeters;
      if (gapAhead <= 0 || gapAhead > 42) continue;
      const sameLane = Math.abs((other.lateralShift || 0) - (v.lateralShift || 0)) < 1.6;
      if (!sameLane) continue;
      if (other.speedKmh < 1 && gapAhead < 40 && !v.overtaking) {
        desiredLateralShift = OVERTAKE_LANE_SHIFT_METERS;
        targetSpeedKmh = Math.max(22, Math.min(v.baseSpeedKmh, 40));
      } else if (gapAhead < 30) {
        targetSpeedKmh = Math.min(targetSpeedKmh, Math.max(0, other.speedKmh - 2));
      }
    }

    let holdAtStop = false;
    let nextStopDistM = Infinity;
    if (activeStops.length > 0) {
      if (v.stopIdx === undefined) v.stopIdx = 0;
      if (v.stopDwellRemaining === undefined) v.stopDwellRemaining = 0;
      if (v.stopDwellRemaining > 0) {
        v.stopDwellRemaining = Math.max(0, v.stopDwellRemaining - deltaTime * Math.max(1, speedMultiplier));
        holdAtStop = true;
      } else {
        while (v.stopIdx < activeStops.length && activeStops[v.stopIdx].routeMeters < vRouteMeters - 1.5) v.stopIdx++;
        const nextS = activeStops[v.stopIdx];
        if (nextS) {
          nextStopDistM = nextS.routeMeters - vRouteMeters;
          if (nextStopDistM <= 0.5) {
            v.stopDwellRemaining = nextS.dwellSeconds;
            v.stopIdx++;
            holdAtStop = true;
            nextStopDistM = Infinity;
          } else {
            targetSpeedKmh = Math.min(targetSpeedKmh, getStopApproachSpeedCapKmh(nextStopDistM));
          }
        }
      }
    }

    if (holdAtStop) {
      v.speedKmh = 0;
    } else if (v.speedKmh < targetSpeedKmh) {
      v.speedKmh = Math.min(targetSpeedKmh, v.speedKmh + 26 * deltaTime);
    } else if (v.speedKmh > targetSpeedKmh) {
      v.speedKmh = Math.max(targetSpeedKmh, v.speedKmh - 30 * deltaTime);
    }

    // Mudança de faixa suave (no máximo 1,7 m/s de lado) e sempre
    // dentro da via: entre a faixa da esquerda da ultrapassagem e a
    // faixa da rota, sem nunca sair do trajeto.
    const lateralStep = Math.max(-1.7 * deltaTime,
      Math.min(1.7 * deltaTime, desiredLateralShift - (v.lateralShift || 0)));
    v.lateralShift = Math.max(OVERTAKE_LANE_SHIFT_METERS,
      Math.min(0, (v.lateralShift || 0) + lateralStep));

    if (!holdAtStop) {
      const speedMps = (v.speedKmh / 3.6) * speedMultiplier;
      let stepM = speedMps * deltaTime;
      if (nextStopDistM < stepM) stepM = Math.max(0, nextStopDistM);
      advanceAlongActivePath(v, stepM);
    }

    if (v.finished) {
      try { v.marker.remove(); } catch (e) {}
      v.marker = null;
      stopVehicleEngineAudio(v);
      continue;
    }

    const prevSmooth = v.smoothHeading ?? v.heading;
    const desiredSmooth = lerpHeading(prevSmooth, v.heading, Math.min(1, 18.0 * deltaTime));
    let deltaAngle = normalizeSignedAngle(desiredSmooth - prevSmooth);
    const maxTurnPerFrame = Math.max(8.0, 260 * speedMultiplier * deltaTime);
    const clampedDelta = Math.max(-maxTurnPerFrame, Math.min(maxTurnPerFrame, deltaAngle));
    v.smoothHeading = (prevSmooth + clampedDelta + 360) % 360;

    let curveDiff = Math.abs(normalizeSignedAngle(v.heading - v.smoothHeading));
    const curveFactor = Math.max(0.15, 1 - Math.min(1, curveDiff / 45));
    const effectiveOffset = BASE_RIGHT_LANE_OFFSET_METERS * curveFactor + (v.lateralShift || 0);

    const lanePos = applyRightLaneOffset(v.lng, v.lat, v.smoothHeading, effectiveOffset);
    v.marker.setLngLat(lanePos);
    v.marker.setRotation(v.smoothHeading);
    updateVehicleEngineAudio(v, v.speedKmh);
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
  if (!isTripActive && currentGameMode === 'line') {
    isTripActive = true;
    startTripTimer();
  }
  mapBanner.style.display = 'none';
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
  const targetYaw = (lineLateralVelocity / LINE_LATERAL_SPEED_MPS) * 12;
  busVisualYawOffset += (targetYaw - busVisualYawOffset) * Math.min(1, 10 * deltaTime);
}

let lastFrameTime = performance.now();

function gameLoop(now) {
  if (!map) return;
  // Economia/bateria: aba escondida pausa; parado atualiza 10x/s e em
  // economia 30x/s. O delta continua correto ao retomar.
  const frameState = {
    hidden: document.hidden,
    economy: economyModeEnabled(),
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
    mapBanner.style.display = 'none';
    isAutopilotMoving = true;
    holdBoostActive = true;
    if (currentGameMode === 'free') freeCruiseEngaged = true;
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
        const vRouteMeters = getRouteProgressMeters(v.segIndex, v.segProgress);
        const gapAhead = vRouteMeters - playerRouteMeters;
        const sameLaneGap = Math.abs((v.lateralShift || 0) - lineLateralCorrectionMeters) < 1.6;
        if (gapAhead > 0 && gapAhead < 24 && sameLaneGap && v.speedKmh < currentSpeedKmh) {
          desiredSpeed = Math.min(desiredSpeed, Math.max(28, v.speedKmh - 6));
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
    const freeCap = effectiveCap !== null ? Math.min(FREE_MAX_SPEED_KMH, effectiveCap) : FREE_MAX_SPEED_KMH;
    const freeCruise = effectiveCap !== null ? Math.min(CRUISE_TARGET_KMH, effectiveCap) : CRUISE_TARGET_KMH;

    // Relógio da redução de curva: conta enquanto vira e 0,8 s depois do
    // último toque; ao zerar, marca a retomada suave na reta.
    if (freeCurveSlowTimer > 0) {
      freeCurveSlowTimer = Math.max(0, freeCurveSlowTimer - deltaTime);
      if (freeCurveSlowTimer === 0 && currentSpeedKmh > 0 && currentSpeedKmh < freeCruise) {
        freeCurveRecovering = true;
      }
    }
    const freeCurveSlowActive = freeCurveSlowTimer > 0 && currentSpeedKmh > 0;

    // Parada intermediária: 5 s e arranca sozinho (freio manual segura).
    // Ponto final/retorno: 60 s; final libera o retorno, retorno arranca.
    let freeStopLocked = false;
    if (freeGps.dwell) {
      const dwellTick = tickFreeStopDwellState(freeGps.dwell, deltaTime,
        Boolean(keysPressed.Up), Boolean(keysPressed.Down));
      if (dwellTick.finished) {
        const wasFinal = Boolean(freeGps.dwell.isFinal);
        freeGps.dwell = null;
        updateFreeStopDwellBanner();
        if (wasFinal) {
          freeGps.returnAvailable = true;
          freeReturnButton.style.display = 'block';
          showAlert('🏁 Descanso concluído — toque em Fazer retorno para voltar');
        } else {
          // Saída automática ao terminar a contagem.
          freeCruiseEngaged = true;
          showAlert('🚌 Saindo da parada');
        }
      } else {
        freeStopLocked = dwellTick.locked;
        currentSpeedKmh = 0;
        freeCruiseEngaged = false;
        updateFreeStopDwellBanner();
      }
    }

    if (freeStopLocked) {
      currentSpeedKmh = 0;
    } else if (keysPressed.Up) {
      // Pedal de acelerar pressionado suspende a redução: ele manda.
      freeCurveRecovering = false;
      freeCruiseEngaged = true;
      if (currentSpeedKmh < 0) {
        currentSpeedKmh = Math.min(currentSpeedKmh + 85 * deltaTime, freeCruise);
      } else if (currentSpeedKmh < freeCruise) {
        currentSpeedKmh = Math.min(freeCruise, currentSpeedKmh + 65 * deltaTime);
      } else {
        currentSpeedKmh = Math.min(freeCap, currentSpeedKmh + 34 * deltaTime);
      }
    } else if (keysPressed.Down) {
      // Freio dele manda: cancela a redução e a retomada.
      freeCurveSlowTimer = 0;
      freeCurveRecovering = false;
      freeCruiseEngaged = false;
      if (currentSpeedKmh > 0) {
        currentSpeedKmh = Math.max(currentSpeedKmh - 85 * deltaTime, 0);
      } else {
        currentSpeedKmh = Math.max(currentSpeedKmh - 32 * deltaTime, MAX_REVERSE_SPEED_KMH);
      }
    } else if (freeCruiseEngaged) {
      currentSpeedKmh = freeCruiseStepKmh(
        currentSpeedKmh, freeCruise, freeCurveSlowActive, freeCurveRecovering, deltaTime);
      if (freeCurveRecovering && currentSpeedKmh >= freeCruise - 0.05) {
        freeCurveRecovering = false;
      }
    } else {
      if (currentSpeedKmh > 0) {
        currentSpeedKmh = Math.max(currentSpeedKmh - 26 * deltaTime, 0);
      } else if (currentSpeedKmh < 0) {
        currentSpeedKmh = Math.min(currentSpeedKmh + 26 * deltaTime, 0);
      }
    }

    if (currentSpeedKmh > freeCap) {
      currentSpeedKmh = Math.max(freeCap, currentSpeedKmh - 42 * deltaTime);
    }

    const absSpeed = Math.abs(currentSpeedKmh);

    // Direção do Modo Livre: setas do computador por toque (impulso que
    // decai) + volante do celular/tablet livre e contínuo enquanto ele
    // mantiver virado. Soltou/centrou o volante (zona morta), o giro zera
    // de forma decidida e o ônibus segue firme reto na faixa.
    freeTapImpulseRate *= Math.exp(-FREE_TAP_DECAY_PER_SEC * deltaTime);
    if (Math.abs(freeTapImpulseRate) < 1.2) freeTapImpulseRate = 0;

    const wheelRate = freeWheelHeld
      ? freeWheelSteerRateDegPerSec(freeWheelHeldAngleDeg, currentSpeedKmh) : 0;
    if (wheelRate !== 0 && currentSpeedKmh > 5) {
      // Virando com o volante: mantém a redução automática de 15%.
      freeCurveSlowTimer = FREE_CURVE_HOLD_SEC;
      freeCurveRecovering = false;
    }

    // Teto de giro conforme a velocidade, para não sair do traçado.
    const steerCap = freeSteerRateCapDegPerSec(currentSpeedKmh);
    const rawTargetRate = Math.max(-steerCap,
      Math.min(steerCap, freeTapImpulseRate + wheelRate));
    const steerResponsiveness = freeWheelHeld ? 20.0 : 48.0;
    freeSteerRate += (rawTargetRate - freeSteerRate) * (1 - Math.exp(-steerResponsiveness * deltaTime));
    freeSteerRate = Math.max(-steerCap, Math.min(steerCap, freeSteerRate));
    if (rawTargetRate === 0 && Math.abs(freeSteerRate) < 2.5) {
      freeSteerRate = 0;
    }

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

  // Visão "Motorista" = câmera baixa, dentro do ônibus, olhando para a frente
  // (a mesma câmera serve aos dois módulos: linha e livre)
  const isDriverView = currentViewMode === 'driver';
  const isOrbit360View = currentViewMode === 'orbit360';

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

  // Zoom dinâmico do motorista: afasta um pouquinho em curva fechada e volta
  // na reta, sempre suave (sem degrau). Fora da visão motorista, reseta.
  if (isDriverView) {
    const zoomTarget = driverDynamicZoomTarget(cameraDiffDeg);
    driverZoomCurrent += (zoomTarget - driverZoomCurrent) * Math.min(1, 2.5 * deltaTime);
    if (Math.abs(zoomTarget - driverZoomCurrent) < 0.001) driverZoomCurrent = zoomTarget;
  } else {
    driverZoomCurrent = ZOOM_NEAR_LEVEL;
  }

  updateSameDirTraffic(deltaTime, now, upcomingTurn);

  updateEngineSound(currentSpeedKmh, holdBoostActive, (isTripActive || currentGameMode === 'free') && !isLineFinished);
  updateBrakeSound(Boolean(keysPressed.Down), currentSpeedKmh);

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
    const busDisplay = isDriverView ? 'none' : '';
    if (busEl.style.display !== busDisplay) busEl.style.display = busDisplay;
  }
  if (letreiroMarker && letreiroMarker.getElement().style.display !== 'none') {
    letreiroMarker.getElement().style.display = 'none';
  }

  // Painel e para-brisa da cabine só aparecem na visão do motorista
  cockpitOverlay.classList.toggle('active', isDriverView);
  driverHeadlightCone.classList.toggle('active', isDriverView && isNightMode);

  // O centro da câmera do motorista fica 15 m à frente, olhando para a rua:
  // a curva entra na tela antes de o ônibus chegar nela
  // Visão 360: azimute suavizado e câmera inclinada girando ao redor
  // do carro, acompanhando o rumo dele.
  if (isOrbit360View) {
    const azDiff = normalizeSignedAngle(orbit360AzimuthDeg - orbit360AzimuthCurrentDeg);
    orbit360AzimuthCurrentDeg = ((orbit360AzimuthCurrentDeg +
      azDiff * Math.min(1, 7 * deltaTime)) % 360 + 360) % 360;
  }
  const orbitBearing = orbit360CameraBearing(busWorldHeading, orbit360AzimuthCurrentDeg);
  const desiredCamera = {
    center: isDriverView
      ? offsetLngLatAhead(renderLng, renderLat, currentCameraBearing, DRIVER_LOOKAHEAD_METERS)
      : currentCoords,
    bearing: isOrbit360View ? orbitBearing : currentCameraBearing,
    pitch: isDriverView ? DRIVER_EYE_PITCH : (isOrbit360View ? ORBIT360_PITCH : 25),
    zoom: isDriverView ? driverZoomCurrent
      : (isOrbit360View ? ZOOM_ORBIT360_LEVEL : farZoomLevelForMode())
  };
  updateDriverMirrors(now, busWorldHeading);
  updateRealBusScale(renderLat, playerBusSizeMultiplier());
  if (shouldUpdateCamera(desiredCamera, lastAppliedCamera)) {
    map.jumpTo(desiredCamera);
    lastAppliedCamera = { ...desiredCamera, center: [...desiredCamera.center] };
  }

  if (!isLineFinished) {
    animationFrameId = requestAnimationFrame(gameLoop);
  }
}

function offsetLngLatAhead(lng, lat, bearingDeg, meters) {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111320;
  const dLng = (meters * Math.sin(rad)) / (111320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return [lng + dLng, lat + dLat];
}

function setViewMode(mode) {
  currentViewMode = ['driver', 'orbit360'].includes(mode) ? mode : 'far';
  currentZoomLevel = currentViewMode === 'driver'
    ? ZOOM_NEAR_LEVEL
    : (currentViewMode === 'orbit360' ? ZOOM_ORBIT360_LEVEL : farZoomLevelForMode());
  document.getElementById('btnZoomNear')?.classList.toggle('active', currentViewMode === 'driver');
  document.getElementById('btnZoomFar')?.classList.toggle('active', currentViewMode === 'far');
  document.getElementById('btnView360')?.classList.toggle('active', currentViewMode === 'orbit360');
  orbit360Panel.classList.toggle('active', currentViewMode === 'orbit360');
  if (currentViewMode === 'orbit360') refreshOrbit360Panel();
  if (currentViewMode !== 'driver') driverMirrorsEl.classList.remove('active');
}

document.getElementById('btnZoomNear').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});

document.getElementById('btnZoomFar').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
});

document.getElementById('btnView360').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('orbit360');
  showAlert('🔄 Visão 360: arraste no painel para girar ao redor do ônibus');
});

document.getElementById('btnToggleMirrors').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  mirrorsEnabled = !mirrorsEnabled;
  e.currentTarget.textContent = mirrorsEnabled
    ? '🪞 Retrovisores: ligados' : '🪞 Retrovisores: desligados';
  if (!mirrorsEnabled) driverMirrorsEl.classList.remove('active');
  showAlert(mirrorsEnabled
    ? '🪞 Retrovisores ligados (visão do motorista)'
    : '🪞 Retrovisores desligados');
});

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'KeyW'].includes(e.code)) {
    if (!keysPressed.Up) {
      handleAccelerate();
      if (currentGameMode === 'free') freeCruiseEngaged = true;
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
