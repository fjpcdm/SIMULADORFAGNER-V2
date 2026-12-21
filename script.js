console.info('[Simulador] script.js versão 25 - passageiros visíveis, anúncio de parada, semáforos reais, lombadas/valetas, chuva com limpador e lotação automática conforme o horário real');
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

  .radar-row-proximos {
    align-items: flex-start;
    white-space: normal;
  }

  .radar-row-proximos .radar-val-proximo {
    text-align: right;
    word-break: break-word;
    line-height: 1.3;
  }

  .btn-route-map {
    pointer-events: auto;
    width: 100%;
    padding: 11px 8px;
    border-radius: 10px;
    border: 2px solid #7dd3fc;
    background: #0284c7;
    color: #ffffff;
    font-size: 0.88rem;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45);
  }

  .btn-route-map:active {
    background: rgba(3, 105, 161, 0.95);
  }

  .route-map-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000000;
    display: none;
    align-items: center;
    justify-content: center;
    background: rgba(2, 6, 23, 0.72);
    padding: 14px;
    box-sizing: border-box;
  }

  .route-map-card {
    background: rgba(15, 23, 42, 0.97);
    border: 1.5px solid rgba(56, 189, 248, 0.65);
    border-radius: 16px;
    padding: 12px;
    width: min(94vw, 580px);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-sizing: border-box;
  }

  .route-map-title {
    color: #e2e8f0;
    font-size: 0.95rem;
    font-weight: 800;
    text-align: center;
  }

  .route-map-canvas {
    width: 100%;
    height: min(68vh, 540px);
    border-radius: 12px;
    background: rgba(2, 6, 23, 0.94);
    border: 1px solid rgba(148, 163, 184, 0.25);
    display: block;
  }

  .route-map-legend {
    color: #cbd5e1;
    font-size: 0.72rem;
    text-align: center;
    line-height: 1.5;
  }

  .btn-route-map-close {
    pointer-events: auto;
    padding: 9px 12px;
    border-radius: 10px;
    border: 1px solid rgba(248, 113, 113, 0.7);
    background: rgba(185, 28, 28, 0.92);
    color: #ffffff;
    font-size: 0.85rem;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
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
  </div>

  <button class="btn-pace-toggle" id="btnToggleTimeMode" type="button">☀️ Dia</button>
  <button class="btn-pace-toggle" id="btnToggleEconomyMode" type="button">🔋 Economia: desligada</button>
  <button class="btn-pace-toggle" id="btnToggleEngineSound" type="button" title="Motor real: áudio do Gontijo 15080 (Contagem até BH) que o Fagner mandou">🔊 Som do motor: ligado</button>
  <button class="btn-pace-toggle" id="btnToggleStopAnnounce" type="button">📢 Anúncio de parada: ligado</button>
  <button class="btn-pace-toggle" id="btnToggleWiper" type="button">🌧️ Chuva/limpador: desligado</button>
  <button class="btn-pace-toggle" id="btnTogglePace">⚡ Ritmo da Viagem: 1.0x</button>

  <button class="btn-exit-game" id="btnExitGame">🚪 Sair do Jogo</button>
`;

let speedBox = document.createElement('div');
speedBox.className = 'speedometer-container';
speedBox.style.display = 'none';
speedBox.innerHTML = '<span id="speedValue">0</span><span class="speed-unit">km/h</span>';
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
    <div class="radar-row-line radar-row-proximos">
      <span class="radar-label-proximo">Próximo(s) carro(s):</span>
      <span class="radar-val-proximo" id="minimapNextBadge">Aguardando</span>
    </div>
  </div>
  <canvas class="side-minimap-canvas" id="sideMinimapCanvas" width="142" height="142"></canvas>
  <div class="side-minimap-footer" id="minimapNextInfo">Aguardando saída</div>
  <button type="button" class="btn-route-map" id="btnRouteMap">🗺️ Mapa da rota</button>
`;
document.body.appendChild(sideMinimapBox);

// Mapa da rota inteira (só observar e fechar): trajeto todo na
// tela, você e os carros auxiliares numerados, ao vivo.
const routeMapOverlay = document.createElement('div');
routeMapOverlay.className = 'route-map-overlay';
routeMapOverlay.id = 'routeMapOverlay';
routeMapOverlay.innerHTML = `
  <div class="route-map-card">
    <div class="route-map-title">🗺️ Mapa da rota</div>
    <canvas class="route-map-canvas" id="routeMapCanvas" width="640" height="640"></canvas>
    <div class="route-map-legend">🔵 Você &nbsp; 🟠 Carros auxiliares &nbsp; 🟢 Início &nbsp; 🔴 Fim</div>
    <button type="button" class="btn-route-map-close" id="btnRouteMapClose">✕ Fechar</button>
  </div>
`;
document.body.appendChild(routeMapOverlay);

let routeMapTimer = null;

function drawRouteMap() {
  const canvas = document.getElementById('routeMapCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!Array.isArray(activePath) || activePath.length < 2) {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Sem rota', w / 2, h / 2);
    return;
  }

  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const p of activePath) {
    if (p[0] < minLng) minLng = p[0];
    if (p[0] > maxLng) maxLng = p[0];
    if (p[1] < minLat) minLat = p[1];
    if (p[1] > maxLat) maxLat = p[1];
  }
  const midLat = (minLat + maxLat) / 2;
  const lngScale = Math.cos(midLat * Math.PI / 180);
  const spanX = Math.max(0.0001, (maxLng - minLng) * lngScale);
  const spanY = Math.max(0.0001, maxLat - minLat);
  const pad = 46;
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;
  const toXY = (lng, lat) => [
    offX + (lng - minLng) * lngScale * scale,
    h - (offY + (lat - minLat) * scale)
  ];

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  activePath.forEach((p, i) => {
    const [x, y] = toXY(p[0], p[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();

  const dot = (lng, lat, color, radius) => {
    const [x, y] = toXY(lng, lat);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
    return [x, y];
  };
  const label = (x, y, text, color) => {
    ctx.font = '800 17px monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.92)';
    ctx.strokeText(text, x, y - 13);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y - 13);
  };

  dot(activePath[0][0], activePath[0][1], '#22c55e', 7);
  const last = activePath[activePath.length - 1];
  dot(last[0], last[1], '#ef4444', 7);

  const auxList = (sameDirTraffic.vehicles || []).filter(v => !v.finished);
  for (const v of auxList) {
    const [x, y] = dot(v.lng, v.lat, '#f59e0b', 8);
    label(x, y, String(v.prefix), '#fde047');
  }

  const [px, py] = dot(busLng, busLat, '#38bdf8', 9);
  label(px, py, String(playerBusPrefix || 'Você'), '#7dd3fc');
}

function openRouteMap() {
  routeMapOverlay.style.display = 'flex';
  drawRouteMap();
  if (routeMapTimer) clearInterval(routeMapTimer);
  routeMapTimer = setInterval(drawRouteMap, 250);
}

function closeRouteMap() {
  routeMapOverlay.style.display = 'none';
  if (routeMapTimer) {
    clearInterval(routeMapTimer);
    routeMapTimer = null;
  }
}

document.getElementById('btnRouteMap').addEventListener('click', openRouteMap);
document.getElementById('btnRouteMapClose').addEventListener('click', closeRouteMap);
routeMapOverlay.addEventListener('click', (event) => {
  if (event.target === routeMapOverlay) closeRouteMap();
});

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
// Visões: 'far' (Longe) e 'driver' (Motorista).
let currentViewMode = 'far';
let driverZoomCurrent = ZOOM_NEAR_LEVEL; // zoom efetivo do motorista (afasta um pouquinho em curva fechada, suave)

// Vista Longe por módulo: no Modo Livre um pouco mais próxima; no modo
// linha exatamente como sempre. Motorista (19.95) igual nos dois.
function farZoomLevelForMode(mode = currentGameMode) {
  return mode === 'free' ? ZOOM_FAR_FREE_LEVEL : ZOOM_FAR_LEVEL;
}
function effectiveCurrentZoomLevel() {
  if (currentViewMode === 'driver') return ZOOM_NEAR_LEVEL;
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
    passengerHudEl.textContent = `👥 ${passengerState.occupancy}/${passengerState.capacity}${act} • 🕐 ${currentClockText()}`;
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
    occupancy: isRodoviario ? 0
      : Math.round(cap * Math.max(0.08, Math.min(0.95, 0.5 * hourDemandMultiplier()))),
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

// Regras de lotação aplicadas ao ônibus do jogador a cada parada.
// Calculado antes da chegada para a fila no ponto bater com o
// número que embarca de verdade.
function computeStopExchange(stop) {
  const ps = passengerState;
  if (!ps.active) return { board: 0, alight: 0, occ: ps.occupancy };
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

  const rIdx = activeStops.findIndex(st => st.isReturn);
  const emptyingZone = (ps.rodoviario && i >= n - 2) ||
    (!ps.rodoviario && ((rIdx >= 0 && i < rIdx && i >= rIdx - 5) || i >= n - 5));
  if (!emptyingZone) {
    const factor = 0.55 + 0.45 * hourDemandMultiplier();
    const desiredOcc = Math.max(0, Math.min(cap, Math.round(res.occ * factor)));
    if (desiredOcc !== res.occ) {
      const churn = Math.min(res.board, res.alight);
      const net = desiredOcc - occ;
      const board = Math.max(0, net + churn);
      res = { board, alight: board - net, occ: desiredOcc };
    }
  }
  return res;
}

function applyStopPassengers(stop) {
  const ps = passengerState;
  if (!ps.active) return;
  const res = stop.plannedExchange || computeStopExchange(stop);
  stop.plannedExchange = null;
  ps.occupancy = res.occ;
  ps.lastBoard = res.board;
  ps.lastAlight = res.alight;
  updatePassengerHud();
}

function resetActiveStops() {
  clearVisiblePeople();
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
  finalStopAnnounced = false;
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
  const dwellSec = stop.isReturn
    ? Math.max(0.5, Number(stop.dwellSeconds) || STOP_FINAL_DWELL_SECONDS)
    : peopleDwellSeconds(passengerState.lastBoard, passengerState.lastAlight, 5);
  stopDwell = { stop, remaining: dwellSec };
  startPeopleExchange({
    board: passengerState.lastBoard,
    alight: passengerState.lastAlight,
    rodoviario: passengerState.rodoviario,
    groupKey: 'line-stop-' + stop.stopIndex
  });
  playAirBrakeSound(1);
  playDoorSound(true); // porta abrindo no ponto (Modo Linha)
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
    playDoorSound(false); // porta fechando para sair do ponto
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
// PASSAGEIROS VISÍVEIS (bonecos com traço de gente)
// Esperando no ponto, no início, no retorno e no ponto final;
// embarcam pela porta da frente e descem pela de trás nas
// linhas municipais/urbanas/metropolitanas; na rodoviária
// entram e saem pela porta dianteira. Só desenho: os números
// de passageiros continuam vindo das regras existentes.
// ============================================================

const PEOPLE_MAX_SHOWN = 14;
const PEOPLE_SPAWN_AHEAD_METERS = 450;
let visiblePeople = [];
let visiblePeopleNextId = 1;
let visiblePeopleSpawnCheckAt = 0;
let visiblePeopleHurry = false;
let lastBusRenderCoords = null;
let lastBusRenderHeading = 0;
let startPeopleSpawnedForTrip = false;

const PEOPLE_SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0663a'];
const PEOPLE_SHIRT = ['#2563eb', '#dc2626', '#16a34a', '#f59e0b', '#7c3aed', '#ec4899', '#0891b2', '#f8fafc', '#334155', '#ea580c'];
const PEOPLE_PANTS = ['#1e3a5f', '#111827', '#374151', '#5b3a29', '#0f766e', '#7f1d1d', '#e5e7eb'];
const PEOPLE_HAIR = ['#111827', '#3b2314', '#6b4423', '#9ca3af', '#1f2937', '#b45309'];

function peopleDemandMultiplier() {
  // Ajustado pelo horário/lotação (etapa 6); por enquanto neutro.
  return typeof hourDemandMultiplier === 'function' ? hourDemandMultiplier() : 1;
}

function ensurePeopleStyles() {
  if (document.getElementById('visiblePeopleStyles')) return;
  const style = document.createElement('style');
  style.id = 'visiblePeopleStyles';
  style.textContent = `
    .vp-person{width:20px;height:34px;pointer-events:none;transition:opacity .45s ease;}
    .vp-person svg{width:100%;height:100%;display:block;overflow:visible;}
    .vp-person.flip svg{transform:scaleX(-1);}
    .vp-person .vp-leg{transform-box:fill-box;transform-origin:top center;}
    .vp-person.walking .vp-leg-l{animation:vpStep .36s ease-in-out infinite alternate;}
    .vp-person.walking .vp-leg-r{animation:vpStep .36s ease-in-out infinite alternate-reverse;}
    .vp-person.walking .vp-body{animation:vpBob .36s ease-in-out infinite alternate;}
    .vp-person.waiting .vp-body{animation:vpSway 2.6s ease-in-out infinite alternate;}
    .vp-person .vp-arm-r{transform-box:fill-box;transform-origin:top center;}
    .vp-person.waving .vp-arm-r{animation:vpWave .5s ease-in-out infinite alternate;}
    @keyframes vpStep{from{transform:rotate(24deg);}to{transform:rotate(-24deg);}}
    @keyframes vpBob{from{transform:translateY(0);}to{transform:translateY(-1.1px);}}
    @keyframes vpSway{from{transform:translateY(0) rotate(-1.2deg);}to{transform:translateY(-.6px) rotate(1.2deg);}}
    @keyframes vpWave{from{transform:rotate(-128deg);}to{transform:rotate(-96deg);}}
  `;
  document.head.appendChild(style);
}

function pickFrom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function personSvg() {
  const skin = pickFrom(PEOPLE_SKIN);
  const shirt = pickFrom(PEOPLE_SHIRT);
  const pants = pickFrom(PEOPLE_PANTS);
  const hair = pickFrom(PEOPLE_HAIR);
  const backpack = Math.random() < 0.35
    ? `<rect x="13.6" y="12.5" width="4.6" height="8" rx="1.8" fill="${pickFrom(PEOPLE_SHIRT)}" stroke="rgba(0,0,0,.25)" stroke-width=".6"/>`
    : '';
  const bag = !backpack && Math.random() < 0.3
    ? `<rect x="1.2" y="19" width="4.4" height="5.4" rx="1" fill="${pickFrom(PEOPLE_PANTS)}" stroke="rgba(0,0,0,.25)" stroke-width=".6"/>`
    : '';
  return `<svg viewBox="0 0 20 34" aria-hidden="true">
    <ellipse cx="10" cy="32.6" rx="5.6" ry="1.5" fill="rgba(0,0,0,.32)"/>
    <g class="vp-body">
      ${backpack}
      <rect class="vp-leg vp-leg-l" x="6.4" y="21" width="3" height="10" rx="1.4" fill="${pants}"/>
      <rect class="vp-leg vp-leg-r" x="10.6" y="21" width="3" height="10" rx="1.4" fill="${pants}"/>
      <rect x="5.9" y="30.4" width="4" height="1.9" rx=".9" fill="#111827"/>
      <rect x="10.2" y="30.4" width="4" height="1.9" rx=".9" fill="#111827"/>
      <rect x="5.6" y="11.4" width="8.8" height="10.6" rx="3" fill="${shirt}"/>
      <rect class="vp-arm-l" x="3.4" y="12" width="2.7" height="8.6" rx="1.3" fill="${shirt}"/>
      <rect class="vp-arm-r" x="13.9" y="12" width="2.7" height="8.6" rx="1.3" fill="${shirt}"/>
      <circle cx="4.7" cy="21" r="1.5" fill="${skin}"/>
      <circle cx="15.3" cy="21" r="1.5" fill="${skin}"/>
      ${bag}
      <circle cx="10" cy="6.8" r="4.4" fill="${skin}"/>
      <path d="M5.6 6.6a4.4 4.4 0 0 1 8.8 0l0-1.2a4.4 3.4 0 0 0-8.8 0z" fill="${hair}"/>
    </g>
  </svg>`;
}

// Desloca uma coordenada: metros para a frente e para a direita
// conforme o rumo (graus, 0 = norte).
function offsetCoordByHeading(coord, headingDeg, forwardMeters, rightMeters) {
  const rad = headingDeg * Math.PI / 180;
  const east = Math.sin(rad) * forwardMeters + Math.cos(rad) * rightMeters;
  const north = Math.cos(rad) * forwardMeters - Math.sin(rad) * rightMeters;
  const mLng = 111320 * Math.max(0.1, Math.cos(coord[1] * Math.PI / 180));
  return [coord[0] + east / mLng, coord[1] + north / 111320];
}

function createVisiblePerson(coord, groupKey, state) {
  if (!map || visiblePeople.length >= 70) return null;
  ensurePeopleStyles();
  const el = document.createElement('div');
  el.className = 'vp-person ' + (state || 'waiting');
  el.style.zIndex = '5';
  el.innerHTML = personSvg();
  const scale = 0.88 + Math.random() * 0.26;
  el.style.width = Math.round(20 * scale) + 'px';
  el.style.height = Math.round(34 * scale) + 'px';
  const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
    .setLngLat(coord).addTo(map);
  const person = {
    id: visiblePeopleNextId++,
    el, marker,
    coord: [...coord],
    groupKey: groupKey || '',
    state: state || 'waiting',
    target: null,
    delay: 0,
    fadeAt: 0,
    removeOnArrive: false,
    speed: 1.35 + Math.random() * 0.45
  };
  visiblePeople.push(person);
  return person;
}

function removeVisiblePerson(person) {
  try { person.marker.remove(); } catch (e) {}
  visiblePeople = visiblePeople.filter(p => p !== person);
}

function clearVisiblePeople() {
  for (const person of [...visiblePeople]) {
    try { person.marker.remove(); } catch (e) {}
  }
  visiblePeople = [];
  startPeopleSpawnedForTrip = false;
}

// Fila esperando na calçada, do lado direito da via.
function spawnWaitingPeople(groupKey, stopCoord, headingDeg, count) {
  const shown = Math.max(0, Math.min(PEOPLE_MAX_SHOWN, Math.round(count || 0)));
  if (!shown || !stopCoord) return 0;
  if (visiblePeople.some(p => p.groupKey === groupKey && p.state === 'waiting')) return 0;
  for (let i = 0; i < shown; i++) {
    const along = (i - (shown - 1) / 2) * 1.05 + (Math.random() * 0.5 - 0.25);
    const side = 5.4 + (i % 3) * 0.85 + Math.random() * 0.5;
    const coord = offsetCoordByHeading(stopCoord, headingDeg, along, side);
    createVisiblePerson(coord, groupKey, 'waiting');
  }
  return shown;
}

function busDoorCoord(front) {
  const base = lastBusRenderCoords || [busLng, busLat];
  return offsetCoordByHeading(base, lastBusRenderHeading, front ? 3.9 : -3.0, 1.45);
}

function sendPersonWalking(person, target, delaySeconds, removeOnArrive) {
  person.state = 'walking';
  person.el.classList.remove('waiting', 'waving');
  person.el.classList.add('walking');
  person.target = target;
  person.delay = Math.max(0, delaySeconds || 0);
  person.removeOnArrive = Boolean(removeOnArrive);
}

// Embarque/desembarque visível na parada atual.
// Urbano/municipal/metropolitana: entra na frente, sai atrás.
// Rodoviária: entra e sai pela porta dianteira (sai primeiro).
function startPeopleExchange(options) {
  if (!map) return;
  const board = Math.max(0, Math.round(options.board || 0));
  const alight = Math.max(0, Math.round(options.alight || 0));
  const rodoviario = Boolean(options.rodoviario);
  const groupKey = options.groupKey || '';
  const shownAlight = Math.min(PEOPLE_MAX_SHOWN, alight);
  const alightDoor = busDoorCoord(rodoviario);
  const boardDoor = busDoorCoord(true);
  const base = lastBusRenderCoords || [busLng, busLat];

  for (let i = 0; i < shownAlight; i++) {
    const person = createVisiblePerson(alightDoor, groupKey + '-out', 'walking');
    if (!person) break;
    const along = -4 - i * 0.95 + (Math.random() * 0.6 - 0.3);
    const sidewalk = offsetCoordByHeading(base, lastBusRenderHeading, along, 6.2 + (i % 3) * 0.9);
    sendPersonWalking(person, sidewalk, i * 0.5, false);
    person.fadeAfterArriveSeconds = 1.6;
  }

  let boarders = visiblePeople.filter(p => p.groupKey === groupKey && p.state === 'waiting');
  const shownBoard = Math.min(PEOPLE_MAX_SHOWN, board);
  if (boarders.length < shownBoard) {
    const missing = shownBoard - boarders.length;
    spawnWaitingPeople(groupKey + '-extra', base, lastBusRenderHeading, missing);
    boarders = boarders.concat(
      visiblePeople.filter(p => p.groupKey === groupKey + '-extra' && p.state === 'waiting'));
  }
  const boardStartDelay = rodoviario ? Math.min(shownAlight, 10) * 0.45 + 0.4 : 0.25;
  boarders.slice(0, shownBoard).forEach((person, i) => {
    sendPersonWalking(person, boardDoor, boardStartDelay + i * 0.55, true);
  });
  // Quem ficou no ponto (ônibus lotado) continua esperando.
  boarders.slice(shownBoard).forEach(person => { person.groupKey = groupKey + '-left'; });
}

// Passageiros do ponto inicial entrando antes da saída.
function spawnStartBoardingPeople(count, rodoviario) {
  if (!map || startPeopleSpawnedForTrip) return;
  startPeopleSpawnedForTrip = true;
  const shown = Math.min(PEOPLE_MAX_SHOWN, Math.max(0, Math.round(count || 0)));
  if (!shown) return;
  const base = lastBusRenderCoords || [busLng, busLat];
  spawnWaitingPeople('trip-start', base, lastBusRenderHeading, shown);
  const door = busDoorCoord(true);
  visiblePeople
    .filter(p => p.groupKey === 'trip-start' && p.state === 'waiting')
    .forEach((person, i) => sendPersonWalking(person, door, 0.6 + i * 0.55, true));
  void rodoviario;
}

// Tempo de parada acompanhando a quantidade de gente:
// ponto vazio é rapidinho, ponto cheio demora mais.
function peopleDwellSeconds(board, alight, baseSeconds) {
  const shown = Math.min(PEOPLE_MAX_SHOWN, board || 0) + Math.min(PEOPLE_MAX_SHOWN, alight || 0);
  const seconds = Math.max(baseSeconds || 5, 4 + shown * 0.62);
  return Math.min(18, Math.round(seconds * 10) / 10);
}

function headingAtPathMeters(path, cumulative, meters) {
  if (!Array.isArray(path) || path.length < 2) return lastBusRenderHeading;
  const target = Math.max(0, Math.min(cumulative[cumulative.length - 1] || 0, meters || 0));
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= target) lo = mid; else hi = mid;
  }
  return calculateBearing(path[lo], path[Math.min(lo + 1, path.length - 1)]);
}

function coordAtPathMeters(path, cumulative, meters) {
  if (!Array.isArray(path) || path.length < 2) return null;
  const target = Math.max(0, Math.min(cumulative[cumulative.length - 1] || 0, meters || 0));
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= target) lo = mid; else hi = mid;
  }
  const segLen = (cumulative[lo + 1] || 0) - (cumulative[lo] || 0);
  const t = segLen > 0 ? (target - cumulative[lo]) / segLen : 0;
  return [
    path[lo][0] + (path[lo + 1][0] - path[lo][0]) * t,
    path[lo][1] + (path[lo + 1][1] - path[lo][1]) * t
  ];
}

// Gente esperando aparece quando o ônibus está chegando no ponto
// (e no ponto final), sem pesar: só perto, só o próximo ponto.
function tickPeopleSpawning(nowMs) {
  if (!map || nowMs - visiblePeopleSpawnCheckAt < 400) return;
  visiblePeopleSpawnCheckAt = nowMs;

  if (currentGameMode === 'line' && activePath.length > 1) {
    const progress = getRouteProgressMeters(currentSegIndex, segProgressMeters);
    const { cumulative, totalMeters } = getRouteCumulative();
    const nextStop = activeStops[nextStopIdx] || null;
    if (nextStop && !nextStop.peopleSpawned &&
        nextStop.routeMeters - progress <= PEOPLE_SPAWN_AHEAD_METERS &&
        nextStop.routeMeters - progress > -30) {
      nextStop.peopleSpawned = true;
      if (passengerState.active && !nextStop.plannedExchange) {
        nextStop.plannedExchange = computeStopExchange(nextStop);
      }
      const board = nextStop.plannedExchange ? nextStop.plannedExchange.board : 5;
      spawnWaitingPeople('line-stop-' + nextStop.stopIndex, nextStop.coords,
        headingAtPathMeters(activePath, cumulative, nextStop.routeMeters), board);
    }
    if (totalMeters - progress <= PEOPLE_SPAWN_AHEAD_METERS) {
      const finalCoord = activePath[activePath.length - 1];
      spawnWaitingPeople('line-final', finalCoord,
        headingAtPathMeters(activePath, cumulative, totalMeters),
        Math.round(6 * peopleDemandMultiplier()));
    }
    return;
  }

  if (currentGameMode === 'free' && freeGps.active && freeGps.coords.length > 1) {
    const wpIndex = freeGps.nextWaypointIndex;
    const wp = freeGps.waypoints[wpIndex];
    if (!wp || wp.peopleSpawned) return;
    const remaining = (wp.routeMeters || 0) - freeGps.progressMeters;
    if (remaining > PEOPLE_SPAWN_AHEAD_METERS || remaining < -60) return;
    wp.peopleSpawned = true;
    const isDestination = wpIndex >= freeGps.waypoints.length - 1;
    if (wp.waitingPeople === undefined) {
      const fraction = freeGps.totalMeters > 0 ? (wp.routeMeters || 0) / freeGps.totalMeters : 0;
      const rodoviario = freeGps.passengerType === 'rodoviaria';
      const baseWaiting = isDestination
        ? 5
        : rodoviario
          ? randomBetween(2, 8)
          : Math.round(randomBetween(4, 14) * (1 - fraction * 0.45));
      wp.waitingPeople = Math.max(0, Math.round(baseWaiting * peopleDemandMultiplier()));
    }
    const at = coordAtFreeGpsProgress(wp.routeMeters || 0);
    spawnWaitingPeople('free-wp-' + wpIndex, wp.coords,
      at ? at.bearing : lastBusRenderHeading, wp.waitingPeople);
  }
}

function tickVisiblePeople(deltaTime, nowMs) {
  if (!visiblePeople.length) return;
  const busCoord = lastBusRenderCoords || [busLng, busLat];
  for (const person of [...visiblePeople]) {
    if (person.state === 'waiting') {
      const nearBus = getMetersBetween(person.coord, busCoord) < 75;
      person.el.classList.toggle('waving', nearBus);
      continue;
    }
    if (person.state !== 'walking' || !person.target) continue;
    if (person.delay > 0) {
      person.delay -= deltaTime;
      continue;
    }
    const dist = getMetersBetween(person.coord, person.target);
    const speed = person.speed * (visiblePeopleHurry ? 1.9 : 1);
    const step = speed * deltaTime;
    if (dist <= Math.max(0.35, step)) {
      person.coord = [...person.target];
      person.marker.setLngLat(person.coord);
      if (person.removeOnArrive) {
        person.el.style.opacity = '0';
        const toRemove = person;
        setTimeout(() => removeVisiblePerson(toRemove), 260);
        person.state = 'gone';
      } else {
        person.state = 'waiting';
        person.el.classList.remove('walking', 'waving');
        person.el.classList.add('waiting');
        if (person.fadeAfterArriveSeconds) {
          const toFade = person;
          setTimeout(() => {
            toFade.el.style.opacity = '0';
            setTimeout(() => removeVisiblePerson(toFade), 500);
          }, person.fadeAfterArriveSeconds * 1000);
          person.fadeAfterArriveSeconds = 0;
        }
      }
      continue;
    }
    const t = step / dist;
    const nextCoord = [
      person.coord[0] + (person.target[0] - person.coord[0]) * t,
      person.coord[1] + (person.target[1] - person.coord[1]) * t
    ];
    person.el.classList.toggle('flip', nextCoord[0] < person.coord[0]);
    person.coord = nextCoord;
    person.marker.setLngLat(person.coord);
  }
  void nowMs;
}



// ============================================================
// ANÚNCIO SONORO DA PRÓXIMA PARADA
// Voz em português igual ônibus de verdade, com a campainha
// "ding-dong" antes. Botão no painel liga/desliga e fica salvo.
// ============================================================

const STOP_ANNOUNCE_STORAGE_KEY = 'simulador-anuncio-parada';
let stopAnnounceEnabled = (() => {
  try { return localStorage.getItem(STOP_ANNOUNCE_STORAGE_KEY) !== '0'; }
  catch (e) { return true; }
})();
let stopAnnounceCheckAt = 0;
let finalStopAnnounced = false;

function cleanStopNameForSpeech(name) {
  let text = String(name || 'Ponto de parada').trim();
  text = text
    .replace(/\bAv\.\s*/gi, 'Avenida ')
    .replace(/\bR\.\s*/gi, 'Rua ')
    .replace(/\bRod\.\s*/gi, 'Rodovia ')
    .replace(/\bPç\.\s*/gi, 'Praça ')
    .replace(/\s*[-–—]\s*ponto de retorno\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || 'Ponto de parada';
}

function playAnnounceChime() {
  if (!audioCtx || audioCtx.state !== 'running' || !audioMasterGain) return;
  const now = audioCtx.currentTime;
  [[880, 0], [659, 0.22]].forEach(([freq, at]) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, now + at);
    gain.gain.exponentialRampToValueAtTime(0.09, now + at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.34);
    osc.connect(gain);
    gain.connect(audioMasterGain);
    osc.start(now + at);
    osc.stop(now + at + 0.4);
  });
}

function speakStopAnnouncement(text) {
  if (!stopAnnounceEnabled || document.hidden) return;
  if (!('speechSynthesis' in window)) return;
  try {
    playAnnounceChime();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-BR';
    utterance.rate = 0.98;
    utterance.pitch = 1.05;
    utterance.volume = 1;
    const voices = window.speechSynthesis.getVoices() || [];
    const voice = voices.find(v => /^pt[-_]BR/i.test(v.lang) && /female|maria|luciana|francisca|camila/i.test(v.name))
      || voices.find(v => /^pt[-_]BR/i.test(v.lang))
      || voices.find(v => /^pt/i.test(v.lang));
    if (voice) utterance.voice = voice;
    setTimeout(() => {
      if (stopAnnounceEnabled && !document.hidden) window.speechSynthesis.speak(utterance);
    }, 480);
  } catch (e) {
    console.warn('[anúncio] Não foi possível anunciar a parada:', e);
  }
}

function updateStopAnnounceButton() {
  const btn = document.getElementById('btnToggleStopAnnounce');
  if (!btn) return;
  btn.classList.toggle('fast', stopAnnounceEnabled);
  btn.textContent = `📢 Anúncio de parada: ${stopAnnounceEnabled ? 'ligado' : 'desligado'}`;
}

function setStopAnnounceEnabled(enabled) {
  stopAnnounceEnabled = Boolean(enabled);
  try { localStorage.setItem(STOP_ANNOUNCE_STORAGE_KEY, stopAnnounceEnabled ? '1' : '0'); } catch (e) {}
  if (!stopAnnounceEnabled && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
  updateStopAnnounceButton();
document.getElementById('btnToggleWiper')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setWiperState(wiperState + 1);
});
updateWiperButton();
  showAlert(stopAnnounceEnabled ? '📢 Anúncio de parada ligado' : '🔇 Anúncio de parada desligado');
  if (stopAnnounceEnabled) speakStopAnnouncement('Anúncio de parada ligado.');
}

function tickStopAnnouncements(nowMs) {
  if (!stopAnnounceEnabled || nowMs - stopAnnounceCheckAt < 500) return;
  stopAnnounceCheckAt = nowMs;

  if (currentGameMode === 'line' && isTripActive && !isLineFinished && activePath.length > 1) {
    const progress = getRouteProgressMeters(currentSegIndex, segProgressMeters);
    const nextStop = activeStops[nextStopIdx] || null;
    if (nextStop && !nextStop.announced) {
      const remaining = nextStop.routeMeters - progress;
      if (remaining <= 220 && remaining > -20) {
        nextStop.announced = true;
        const name = cleanStopNameForSpeech(nextStop.nome);
        speakStopAnnouncement(nextStop.isReturn
          ? `Próxima parada: ${name}. Ponto de retorno.`
          : `Próxima parada: ${name}.`);
        return;
      }
    }
    if (!nextStop && !finalStopAnnounced) {
      const { totalMeters } = getRouteCumulative();
      const remaining = totalMeters - progress;
      if (remaining <= 350 && remaining > 0) {
        finalStopAnnounced = true;
        speakStopAnnouncement('Ponto final à frente. Obrigado por viajar conosco.');
      }
    }
    return;
  }

  if (currentGameMode === 'free' && freeGps.active && !freeGps.arrived) {
    const wpIndex = freeGps.nextWaypointIndex;
    const wp = freeGps.waypoints[wpIndex];
    if (!wp || wp.announced) return;
    const remaining = (wp.routeMeters || 0) - freeGps.progressMeters;
    if (remaining > 280 || remaining < -40) return;
    if (freeGps.traveledMeters < FREE_GPS_MIN_TRAVEL_BEFORE_STOP_METERS) return;
    wp.announced = true;
    const name = cleanStopNameForSpeech(wp.name);
    const isDestination = wpIndex >= freeGps.waypoints.length - 1;
    speakStopAnnouncement(isDestination
      ? `Destino à frente: ${name}.`
      : `Próxima parada: ${name}.`);
  }
}



// ============================================================
// SEMÁFOROS NOS LUGARES REAIS (OpenStreetMap)
// Busca os semáforos cadastrados ao longo do trajeto, agrupa os
// nós de cada cruzamento num semáforo só e guarda no aparelho
// para funcionar offline depois. Vermelho: para antes da faixa;
// amarelo longe: para; amarelo perto: passa. Verde: segue.
// ============================================================

let trafficSignals = []; // { routeMeters, coord, heading, offset, marker, el, phase }
let trafficSignalsKey = '';
let trafficSignalsLoadingKey = '';
let trafficSignalTickAt = 0;

const TRAFFIC_SIGNAL_CYCLE_SECONDS = 60;
const TRAFFIC_SIGNAL_GREEN_SECONDS = 32;
const TRAFFIC_SIGNAL_YELLOW_SECONDS = 4;
const TRAFFIC_SIGNAL_STOP_LINE_METERS = 9;

function trafficSignalPhase(signal, nowSeconds) {
  const t = ((nowSeconds + signal.offset) % TRAFFIC_SIGNAL_CYCLE_SECONDS +
    TRAFFIC_SIGNAL_CYCLE_SECONDS) % TRAFFIC_SIGNAL_CYCLE_SECONDS;
  if (t < TRAFFIC_SIGNAL_GREEN_SECONDS) return 'green';
  if (t < TRAFFIC_SIGNAL_GREEN_SECONDS + TRAFFIC_SIGNAL_YELLOW_SECONDS) return 'yellow';
  return 'red';
}

function clearTrafficSignals() {
  for (const signal of trafficSignals) {
    if (signal.marker) {
      try { signal.marker.remove(); } catch (e) {}
    }
  }
  trafficSignals = [];
  trafficSignalsKey = '';
}

// Projeta os nós do OSM sobre o trajeto e agrupa por cruzamento.
function buildTrafficSignalsFromNodes(nodes, path) {
  if (!Array.isArray(nodes) || !Array.isArray(path) || path.length < 2) return [];
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) {
    cumulative.push(cumulative[i - 1] + getMetersBetween(path[i - 1], path[i]));
  }
  // Grade espacial dos vértices do trajeto para achar o trecho perto
  // de cada semáforo sem varrer o caminho inteiro milhares de vezes.
  const cell = 0.0012;
  const grid = new Map();
  path.forEach((coord, idx) => {
    const key = Math.floor(coord[0] / cell) + ':' + Math.floor(coord[1] / cell);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(idx);
  });

  const projected = [];
  for (const node of nodes) {
    const coord = [Number(node.lon), Number(node.lat)];
    if (!isValidCoordPair(coord)) continue;
    const cx = Math.floor(coord[0] / cell);
    const cy = Math.floor(coord[1] / cell);
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const bucket = grid.get(gx + ':' + gy);
        if (!bucket) continue;
        for (const idx of bucket) {
          const d = getMetersBetween(coord, path[idx]);
          if (d < bestDist) { bestDist = d; bestIdx = idx; }
        }
      }
    }
    if (bestIdx < 0 || bestDist > 90) continue;
    // Refina projetando nos segmentos vizinhos do vértice mais perto.
    let best = null;
    for (let i = Math.max(0, bestIdx - 2); i <= Math.min(path.length - 2, bestIdx + 1); i++) {
      const a = path[i];
      const b = path[i + 1];
      const mLng = 111320 * Math.max(0.1, Math.cos(coord[1] * Math.PI / 180));
      const ax = (a[0] - coord[0]) * mLng;
      const ay = (a[1] - coord[1]) * 111320;
      const bx = (b[0] - coord[0]) * mLng;
      const by = (b[1] - coord[1]) * 111320;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, (-ax * dx - ay * dy) / len2)) : 0;
      const px = ax + t * dx;
      const py = ay + t * dy;
      const d = Math.sqrt(px * px + py * py);
      if (!best || d < best.d) {
        best = {
          d,
          routeMeters: cumulative[i] + t * (cumulative[i + 1] - cumulative[i]),
          heading: calculateBearing(a, b)
        };
      }
    }
    if (!best || best.d > 42) continue;
    if (best.routeMeters < 60) continue; // nada de semáforo colado na saída
    projected.push({
      routeMeters: best.routeMeters,
      coord: coordAtPathMeters(path, cumulative, best.routeMeters) || coord,
      heading: best.heading,
      offset: Math.abs(Math.sin(coord[0] * 127.1 + coord[1] * 311.7)) * TRAFFIC_SIGNAL_CYCLE_SECONDS,
      marker: null,
      el: null,
      phase: ''
    });
  }

  projected.sort((a, b) => a.routeMeters - b.routeMeters);
  const clustered = [];
  for (const signal of projected) {
    const last = clustered[clustered.length - 1];
    if (last && signal.routeMeters - last.routeMeters < 30) continue;
    clustered.push(signal);
    if (clustered.length >= 240) break;
  }
  return clustered;
}

function trafficSignalsCacheKey(path) {
  if (!path || path.length < 2) return '';
  const a = path[0];
  const b = path[path.length - 1];
  const ends = [`${a[1].toFixed(3)},${a[0].toFixed(3)}`, `${b[1].toFixed(3)},${b[0].toFixed(3)}`].sort();
  return 'sim-semaforos-' + ends.join('|');
}

async function fetchTrafficSignalNodes(path) {
  // Amostra o trajeto a cada ~350 m e pede os semáforos num raio
  // de 50 m dessa linha (só os do caminho, não a cidade inteira).
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) {
    cumulative.push(cumulative[i - 1] + getMetersBetween(path[i - 1], path[i]));
  }
  const total = cumulative[cumulative.length - 1];
  const step = Math.max(300, total / 130);
  const points = [];
  for (let m = 0; m <= total; m += step) {
    const coord = coordAtPathMeters(path, cumulative, m);
    if (coord) points.push(coord[1].toFixed(6) + ',' + coord[0].toFixed(6));
  }
  const query = `[out:json][timeout:25];node["highway"="traffic_signals"](around:50,${points.join(',')});out body;`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.nchc.org.tw/api/interpreter'
  ];
  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 22000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      if (data && Array.isArray(data.elements)) return data.elements;
    } catch (e) {
      // Tenta o próximo servidor; sem internet, segue sem semáforo.
    }
  }
  return null;
}

async function loadTrafficSignalsForRoute(path) {
  if (!Array.isArray(path) || path.length < 2) return;
  const key = trafficSignalsCacheKey(path);
  if (!key || key === trafficSignalsKey || key === trafficSignalsLoadingKey) return;
  trafficSignalsLoadingKey = key;
  clearTrafficSignals();
  trafficSignalsKey = key;

  let nodes = null;
  try {
    const cached = localStorage.getItem(key);
    if (cached) nodes = JSON.parse(cached);
  } catch (e) {}

  if (!Array.isArray(nodes)) {
    if (economyModeEnabled()) {
      // Economia de internet: só usa o que já está guardado.
      trafficSignalsLoadingKey = '';
      return;
    }
    nodes = await fetchTrafficSignalNodes(path);
    if (Array.isArray(nodes)) {
      try {
        const compact = nodes.slice(0, 1600).map(n => ({
          lat: Math.round(n.lat * 1e6) / 1e6,
          lon: Math.round(n.lon * 1e6) / 1e6
        }));
        localStorage.setItem(key, JSON.stringify(compact));
      } catch (e) {}
    }
  }
  trafficSignalsLoadingKey = '';
  if (trafficSignalsKey !== key) return; // trocou de viagem no meio
  if (!Array.isArray(nodes)) {
    console.info('[semáforos] Não foi possível buscar os semáforos reais agora; segue sem eles nesta viagem.');
    return;
  }
  trafficSignals = buildTrafficSignalsFromNodes(nodes, path);
  console.info('[semáforos]', trafficSignals.length, 'semáforos reais ao longo do trajeto.');
}

function nextTrafficSignalAhead(progressMeters) {
  for (const signal of trafficSignals) {
    if (signal.routeMeters - TRAFFIC_SIGNAL_STOP_LINE_METERS >= progressMeters - 4) {
      return signal;
    }
  }
  return null;
}

// Teto de velocidade para parar no semáforo (null = pode seguir).
function trafficSignalSpeedCapKmh(progressMeters) {
  const signal = nextTrafficSignalAhead(progressMeters);
  if (!signal) return null;
  const remaining = signal.routeMeters - TRAFFIC_SIGNAL_STOP_LINE_METERS - progressMeters;
  if (remaining > 175 || remaining < -4) return null;
  const phase = trafficSignalPhase(signal, Date.now() / 1000);
  const mustStop = phase === 'red' || (phase === 'yellow' && remaining > 28);
  if (!mustStop) return null;
  if (remaining <= 0.8) return 0;
  return getStopApproachSpeedCapKmh(remaining);
}

// Distância até a faixa de retenção quando precisa parar (para o
// passo do ônibus não atravessar o semáforo fechado).
function trafficSignalHoldMeters(progressMeters) {
  const signal = nextTrafficSignalAhead(progressMeters);
  if (!signal) return null;
  const remaining = signal.routeMeters - TRAFFIC_SIGNAL_STOP_LINE_METERS - progressMeters;
  if (remaining < 0 || remaining > 175) return null;
  const phase = trafficSignalPhase(signal, Date.now() / 1000);
  const mustStop = phase === 'red' || (phase === 'yellow' && remaining > 28);
  return mustStop ? remaining : null;
}

function createTrafficSignalElement() {
  const el = document.createElement('div');
  el.style.cssText = 'width:13px;pointer-events:none;z-index:4;';
  el.innerHTML = `
    <div style="background:#111827;border:1.5px solid #f8fafc;border-radius:4px;padding:2.5px 0;display:flex;flex-direction:column;align-items:center;gap:2.5px;box-shadow:0 1px 4px rgba(0,0,0,.55);">
      <span data-light="red" style="width:7px;height:7px;border-radius:50%;background:#450a0a;display:block;"></span>
      <span data-light="yellow" style="width:7px;height:7px;border-radius:50%;background:#451a03;display:block;"></span>
      <span data-light="green" style="width:7px;height:7px;border-radius:50%;background:#052e16;display:block;"></span>
    </div>
    <div style="width:3px;height:11px;background:#374151;margin:0 auto;"></div>`;
  return el;
}

function paintTrafficSignal(signal, phase) {
  if (!signal.el || signal.phase === phase) return;
  signal.phase = phase;
  const colors = { red: '#ef4444', yellow: '#facc15', green: '#22c55e' };
  const dim = { red: '#450a0a', yellow: '#451a03', green: '#052e16' };
  signal.el.querySelectorAll('[data-light]').forEach(dot => {
    const name = dot.getAttribute('data-light');
    const on = name === phase;
    dot.style.background = on ? colors[name] : dim[name];
    dot.style.boxShadow = on ? `0 0 7px ${colors[name]}` : 'none';
  });
}

// Desenha só os semáforos perto do ônibus e atualiza as luzes.
function tickTrafficSignals(nowMs, progressMeters) {
  if (!map || !trafficSignals.length) return;
  if (nowMs - trafficSignalTickAt < 240) return;
  trafficSignalTickAt = nowMs;
  const nowSeconds = Date.now() / 1000;
  for (const signal of trafficSignals) {
    const ahead = signal.routeMeters - progressMeters;
    const visible = ahead > -160 && ahead < 650;
    if (visible && !signal.marker) {
      signal.el = createTrafficSignalElement();
      const pos = offsetCoordByHeading(signal.coord, signal.heading, 0, 6.4);
      signal.marker = new maplibregl.Marker({ element: signal.el, anchor: 'bottom' })
        .setLngLat(pos).addTo(map);
      signal.phase = '';
    } else if (!visible && signal.marker) {
      try { signal.marker.remove(); } catch (e) {}
      signal.marker = null;
      signal.el = null;
      signal.phase = '';
    }
    if (signal.marker) paintTrafficSignal(signal, trafficSignalPhase(signal, nowSeconds));
  }
}



// ============================================================
// LOMBADAS E VALETAS (sem reclamação de passageiro)
// Geradas sempre nos mesmos lugares de cada trajeto, só em
// trecho de rua de bairro (nunca em rodovia/avenida reta longa).
// O ônibus balança, faz barulho de suspensão e perde um pouco
// de velocidade se passar rápido. No Modo Linha o motorista
// automático reduz antes, como motorista de verdade.
// ============================================================

let roadBumps = []; // { routeMeters, coord, heading, type, marker }
let roadBumpLastProgress = 0;
let roadBumpTickAt = 0;

function seededRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clearRoadBumps() {
  for (const bump of roadBumps) {
    if (bump.marker) {
      try { bump.marker.remove(); } catch (e) {}
    }
  }
  roadBumps = [];
  roadBumpLastProgress = 0;
}

// Trecho de bairro: pontos do trajeto juntinhos e/ou com curvas.
// Rodovia e avenida reta longa têm pontos espaçados e sem curva.
function isUrbanStretchAt(path, cumulative, meters) {
  let segCount = 0;
  let segTotal = 0;
  let headingChange = 0;
  let lastHeading = null;
  for (let i = 0; i < path.length - 1; i++) {
    const mid = (cumulative[i] + cumulative[i + 1]) / 2;
    if (Math.abs(mid - meters) > 170) continue;
    segCount++;
    segTotal += cumulative[i + 1] - cumulative[i];
    const heading = calculateBearing(path[i], path[i + 1]);
    if (lastHeading !== null) {
      let diff = Math.abs(heading - lastHeading) % 360;
      if (diff > 180) diff = 360 - diff;
      headingChange += diff;
    }
    lastHeading = heading;
  }
  if (!segCount) return false;
  const avgSeg = segTotal / segCount;
  return avgSeg <= 95 || headingChange >= 24;
}

function generateRoadBumps(path, avoidMetersList) {
  clearRoadBumps();
  if (!Array.isArray(path) || path.length < 2) return;
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) {
    cumulative.push(cumulative[i - 1] + getMetersBetween(path[i - 1], path[i]));
  }
  const total = cumulative[cumulative.length - 1];
  if (total < 1200) return;
  const seedText = path[0][0].toFixed(4) + path[0][1].toFixed(4) +
    path[path.length - 1][0].toFixed(4) + path[path.length - 1][1].toFixed(4);
  let seed = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    seed ^= seedText.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const rand = seededRandom(seed);
  const avoid = Array.isArray(avoidMetersList) ? avoidMetersList : [];
  let meters = 420 + rand() * 500;
  let guard = 0;
  while (meters < total - 320 && guard++ < 400) {
    const nearAvoid = avoid.some(m => Math.abs(m - meters) < 75);
    const nearSignal = trafficSignals.some(sig => Math.abs(sig.routeMeters - meters) < 50);
    if (!nearAvoid && !nearSignal && isUrbanStretchAt(path, cumulative, meters)) {
      roadBumps.push({
        routeMeters: meters,
        coord: coordAtPathMeters(path, cumulative, meters),
        heading: headingAtPathMeters(path, cumulative, meters),
        type: rand() < 0.3 ? 'valeta' : 'lombada',
        marker: null
      });
      meters += 620 + rand() * 680;
    } else {
      meters += 190;
    }
  }
  console.info('[lombadas]', roadBumps.length, 'lombadas/valetas neste trajeto.');
}

// Teto suave de aproximação (só para o motorista automático).
function roadBumpApproachCapKmh(progressMeters) {
  for (const bump of roadBumps) {
    const remaining = bump.routeMeters - progressMeters;
    if (remaining < -5) continue;
    if (remaining > 95) return null;
    if (remaining < 0) return null;
    return Math.max(24, Math.min(46, 24 + remaining * 0.24));
  }
  return null;
}

function ensureBumpStyles() {
  if (document.getElementById('roadBumpStyles')) return;
  const style = document.createElement('style');
  style.id = 'roadBumpStyles';
  style.textContent = `
    @keyframes busBumpBounce {
      0% { transform: translateY(0) scaleY(1); }
      30% { transform: translateY(calc(var(--bump-amp, 4px) * -1)) scaleY(1.015); }
      55% { transform: translateY(var(--bump-amp, 4px)) scaleY(.985); }
      78% { transform: translateY(calc(var(--bump-amp, 4px) * -0.45)); }
      100% { transform: translateY(0) scaleY(1); }
    }
    .bus-bump-bounce { animation: busBumpBounce .62s ease-out; }
    @keyframes cockpitBumpBounce {
      0% { transform: translateY(0); }
      35% { transform: translateY(calc(var(--bump-amp, 4px) * -0.8)); }
      60% { transform: translateY(var(--bump-amp, 4px)); }
      100% { transform: translateY(0); }
    }
    .cockpit-bump-bounce { animation: cockpitBumpBounce .62s ease-out; }
  `;
  document.head.appendChild(style);
}

function bounceBusMarker(markerEl, speedKmh) {
  if (!markerEl) return;
  ensureBumpStyles();
  const amp = Math.max(1.6, Math.min(7.5, Math.abs(speedKmh) * 0.13));
  const img = markerEl.querySelector('.bus-marker-img');
  const target = img || markerEl;
  target.style.setProperty('--bump-amp', amp.toFixed(1) + 'px');
  target.classList.remove('bus-bump-bounce');
  void target.offsetWidth;
  target.classList.add('bus-bump-bounce');
  setTimeout(() => target.classList.remove('bus-bump-bounce'), 680);
}

function playBumpSound(speedKmh, isValeta) {
  if (!engineSoundAudible()) return;
  const strength = Math.max(0.25, Math.min(1, Math.abs(speedKmh) / 55));
  playNoiseBurst({ duration: 0.16, peak: 0.16 * strength, freq: isValeta ? 260 : 340, q: 0.8 });
  if (audioCtx && audioMasterGain) {
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isValeta ? 82 : 96, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.22);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.14 * strength, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(gain);
    gain.connect(audioMasterGain);
    osc.start(now);
    osc.stop(now + 0.34);
  }
}

function createRoadBumpElement(type) {
  const el = document.createElement('div');
  el.style.cssText = 'width:38px;height:10px;pointer-events:none;z-index:3;border-radius:3px;' +
    (type === 'valeta'
      ? 'background:linear-gradient(180deg,#475569 0%,#1e293b 45%,#0f172a 55%,#475569 100%);border:1px solid rgba(248,250,252,.55);'
      : 'background:repeating-linear-gradient(90deg,#facc15 0 7px,#111827 7px 14px);border:1px solid rgba(248,250,252,.65);box-shadow:0 1px 3px rgba(0,0,0,.5);');
  return el;
}

// Desenha as lombadas perto e sente a passagem por cima delas.
function tickRoadBumps(nowMs, progressMeters) {
  if (!roadBumps.length) {
    roadBumpLastProgress = progressMeters;
    return;
  }
  const previous = roadBumpLastProgress;
  roadBumpLastProgress = progressMeters;
  const moved = progressMeters - previous;
  if (Math.abs(moved) > 0.01 && Math.abs(moved) < 120 && Math.abs(currentSpeedKmh) > 3) {
    for (const bump of roadBumps) {
      const crossed = moved > 0
        ? (previous < bump.routeMeters && progressMeters >= bump.routeMeters)
        : (previous > bump.routeMeters && progressMeters <= bump.routeMeters);
      if (!crossed) continue;
      bounceBusMarker(busMarker ? busMarker.getElement() : null, currentSpeedKmh);
      if (typeof cockpitOverlay !== 'undefined' && cockpitOverlay) {
        ensureBumpStyles();
        const amp = Math.max(1.6, Math.min(7.5, Math.abs(currentSpeedKmh) * 0.13));
        cockpitOverlay.style.setProperty('--bump-amp', amp.toFixed(1) + 'px');
        cockpitOverlay.classList.remove('cockpit-bump-bounce');
        void cockpitOverlay.offsetWidth;
        cockpitOverlay.classList.add('cockpit-bump-bounce');
        setTimeout(() => cockpitOverlay.classList.remove('cockpit-bump-bounce'), 680);
      }
      playBumpSound(currentSpeedKmh, bump.type === 'valeta');
      if (Math.abs(currentSpeedKmh) > 34) {
        currentSpeedKmh *= bump.type === 'valeta' ? 0.86 : 0.82;
      }
      break;
    }
  }

  if (!map || nowMs - roadBumpTickAt < 300) return;
  roadBumpTickAt = nowMs;
  for (const bump of roadBumps) {
    const ahead = bump.routeMeters - progressMeters;
    const visible = ahead > -140 && ahead < 560;
    if (visible && !bump.marker && bump.coord) {
      bump.marker = new maplibregl.Marker({
        element: createRoadBumpElement(bump.type),
        anchor: 'center',
        rotationAlignment: 'map',
        pitchAlignment: 'map'
      }).setLngLat(bump.coord).setRotation(bump.heading).addTo(map);
    } else if (!visible && bump.marker) {
      try { bump.marker.remove(); } catch (e) {}
      bump.marker = null;
    }
  }
}



// ============================================================
// CHUVA NO PARA-BRISA + LIMPADOR (botão no painel)
// Toque no botão: liga a chuva com limpador lento; toque de
// novo: limpador rápido; toque de novo: desliga e limpa.
// As gotas juntam no vidro na visão Motorista e o limpador
// varre limpando, com o barulhinho da palheta.
// ============================================================

let wiperState = 0; // 0 desligado, 1 lento, 2 rápido
let windshieldDrops = [];
let wiperSweepStartedAt = 0;
let wiperNextSweepAt = 0;
let windshieldCanvas = null;
let windshieldCtx = null;
let windshieldFrameAt = 0;

function ensureWindshieldCanvas() {
  if (windshieldCanvas) return;
  windshieldCanvas = document.createElement('canvas');
  windshieldCanvas.id = 'windshieldRainCanvas';
  windshieldCanvas.style.cssText =
    'position:fixed;inset:0;z-index:999989;pointer-events:none;display:none;';
  document.body.appendChild(windshieldCanvas);
  windshieldCtx = windshieldCanvas.getContext('2d');
  const resize = () => {
    windshieldCanvas.width = window.innerWidth;
    windshieldCanvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener('resize', resize);
}

function updateWiperButton() {
  const btn = document.getElementById('btnToggleWiper');
  if (!btn) return;
  const labels = [
    '🌧️ Chuva/limpador: desligado',
    '🌧️ Limpador: lento',
    '🌧️ Limpador: rápido'
  ];
  btn.textContent = labels[wiperState];
  btn.classList.toggle('fast', wiperState > 0);
}

function setWiperState(state) {
  wiperState = ((state % 3) + 3) % 3;
  ensureWindshieldCanvas();
  if (wiperState === 0) {
    windshieldDrops = [];
    if (currentWeatherMode === 'chuva') applyWeatherMode('limpo', true);
    if (windshieldCanvas) windshieldCanvas.style.display = 'none';
    showAlert('☀️ Chuva e limpador desligados');
  } else {
    applyWeatherMode('chuva', true);
    wiperNextSweepAt = performance.now() + 350;
    showAlert(wiperState === 1
      ? '🌧️ Chuva com limpador lento — veja na visão Motorista'
      : '🌧️ Limpador rápido');
  }
  updateWiperButton();
}

function playWiperSound() {
  if (!engineSoundAudible()) return;
  playNoiseBurst({ duration: 0.55, peak: 0.045, type: 'bandpass', freq: 1150, q: 1.4 });
  playNoiseBurst({ at: 0.5, duration: 0.4, peak: 0.03, type: 'bandpass', freq: 850, q: 1.4 });
}

function renderWindshieldFrame(nowMs) {
  requestAnimationFrame(renderWindshieldFrame);
  if (wiperState === 0 || document.hidden) return;
  if (nowMs - windshieldFrameAt < 1000 / 30) return;
  windshieldFrameAt = nowMs;
  ensureWindshieldCanvas();
  const driverView = typeof currentViewMode !== 'undefined' && currentViewMode === 'driver' && map;
  windshieldCanvas.style.display = driverView ? 'block' : 'none';
  if (!driverView) return;

  const w = windshieldCanvas.width;
  const h = windshieldCanvas.height;
  const ctx = windshieldCtx;
  ctx.clearRect(0, 0, w, h);

  // Gotas novas juntando no vidro.
  const spawn = wiperState === 2 ? 7 : 4;
  for (let i = 0; i < spawn && windshieldDrops.length < 260; i++) {
    windshieldDrops.push({
      x: w * (0.07 + Math.random() * 0.86),
      y: h * (0.04 + Math.random() * 0.55),
      r: 0.9 + Math.random() * 2.4,
      vy: 0
    });
  }

  // Limpador: varre de um lado ao outro e limpa as gotas do caminho.
  const sweepInterval = wiperState === 2 ? 1250 : 2900;
  const sweepDuration = wiperState === 2 ? 620 : 900;
  if (nowMs >= wiperNextSweepAt && wiperSweepStartedAt === 0) {
    wiperSweepStartedAt = nowMs;
    playWiperSound();
  }
  let bladeAngle = 57; // estacionado à direita
  if (wiperSweepStartedAt > 0) {
    const t = (nowMs - wiperSweepStartedAt) / sweepDuration;
    if (t >= 1) {
      wiperSweepStartedAt = 0;
      wiperNextSweepAt = nowMs + sweepInterval;
    } else {
      // Vai e volta: 57° -> -57° -> 57°
      const swing = t < 0.5 ? t * 2 : 2 - t * 2;
      const eased = swing * swing * (3 - 2 * swing);
      bladeAngle = 57 - eased * 114;
    }
  }
  const pivotX = w * 0.5;
  const pivotY = h * 0.86;
  const bladeLength = h * 0.62;
  const bladeRad = bladeAngle * Math.PI / 180;
  const tipX = pivotX + Math.sin(bladeRad) * bladeLength;
  const tipY = pivotY - Math.cos(bladeRad) * bladeLength;

  if (wiperSweepStartedAt > 0) {
    windshieldDrops = windshieldDrops.filter(drop => {
      const dx = drop.x - pivotX;
      const dy = pivotY - drop.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > bladeLength) return true;
      const dropAngle = Math.atan2(dx, dy) * 180 / Math.PI;
      return Math.abs(dropAngle - bladeAngle) > 6.5;
    });
  }

  // Desenha as gotas (as grandes escorrem).
  for (const drop of windshieldDrops) {
    if (drop.r > 2.7) {
      drop.vy = Math.min(3.2, drop.vy + 0.08);
      drop.y += drop.vy;
      drop.x += Math.sin(drop.y * 0.05) * 0.35;
    } else {
      drop.r += 0.004;
    }
    ctx.beginPath();
    ctx.arc(drop.x, drop.y, drop.r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(191, 219, 254, 0.34)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(drop.x - drop.r * 0.35, drop.y - drop.r * 0.35, Math.max(0.5, drop.r * 0.32), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fill();
  }
  windshieldDrops = windshieldDrops.filter(drop => drop.y < h * 0.88);

  // Palheta do limpador.
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(pivotX, pivotY);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pivotX, pivotY);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(pivotX, pivotY, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
}
requestAnimationFrame(renderWindshieldFrame);



// ============================================================
// HORÁRIO E LOTAÇÃO AUTOMÁTICOS
// Conforme a hora real do aparelho: pico da manhã e da tarde
// ônibus cheio e ponto movimentado; meio do dia médio; noite
// esvaziando; madrugada quase vazio. Fim de semana mais leve.
// ============================================================

function hourDemandMultiplier(date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60;
  let multiplier;
  if (hour < 4) multiplier = 0.25;
  else if (hour < 5) multiplier = 0.45;
  else if (hour < 6) multiplier = 0.8;
  else if (hour < 8.5) multiplier = 1.6;
  else if (hour < 11) multiplier = 0.95;
  else if (hour < 13.5) multiplier = 1.15;
  else if (hour < 16.5) multiplier = 0.9;
  else if (hour < 19.5) multiplier = 1.6;
  else if (hour < 21.5) multiplier = 1.0;
  else if (hour < 23) multiplier = 0.6;
  else multiplier = 0.35;
  const day = date.getDay();
  if (day === 0 || day === 6) multiplier *= 0.75;
  return multiplier;
}

function hourDemandLabel(date = new Date()) {
  const multiplier = hourDemandMultiplier(date);
  if (multiplier >= 1.35) return 'horário de pico — ônibus cheio';
  if (multiplier >= 1.05) return 'movimento forte';
  if (multiplier >= 0.75) return 'movimento normal';
  if (multiplier >= 0.45) return 'movimento fraco';
  return 'madrugada — ônibus quase vazio';
}

function currentClockText(date = new Date()) {
  return String(date.getHours()).padStart(2, '0') + ':' +
    String(date.getMinutes()).padStart(2, '0');
}

let hourHudTickAt = 0;
function tickHourDemandHud(nowMs) {
  if (nowMs - hourHudTickAt < 15000) return;
  hourHudTickAt = nowMs;
  if (passengerState.active && currentGameMode === 'line') updatePassengerHud();
  if (currentGameMode === 'free' && freeGps.active) updateFreePassengerHud();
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

  // Modelos das fotos que o Fagner mandou, vistos de cima e nas
  // cores já definidas da linha: urbano (frente/traseira na cor,
  // teto branco com caixa de ar-condicionado de 3 ventiladores,
  // onda na lateral traseira) e rodoviário (cap frontal curvado
  // na cor, faixa contínua de janelas escuras, onda grande na
  // lateral, bagageiros).
  const isRoad = variant === 'rodoviario';
  const windowFramesSvg = isRoad
    ? `<rect x="11.6" y="54" width="6.8" height="196" fill="#0b1524" />
        <rect x="45.6" y="54" width="6.8" height="196" fill="#0b1524" />`
    : `<rect x="11.8" y="50" width="6.4" height="202" fill="#101c2c" />
        <rect x="45.8" y="50" width="6.4" height="202" fill="#101c2c" />`;
  const waveSvg = isRoad
    ? `<polygon points="8,158 18,132 18,294 8,294" fill="${upper}" />
        <polygon points="56,158 46,132 46,294 56,294" fill="${upper}" />
        <polygon points="8,166 18,142 18,152 8,176" fill="${accent}" opacity="0.9" />
        <polygon points="56,166 46,142 46,152 56,176" fill="${accent}" opacity="0.9" />`
    : `<polygon points="8,212 18,198 18,294 8,294" fill="${upper}" />
        <polygon points="56,212 46,198 46,294 56,294" fill="${upper}" />
        <g stroke="#0f172a" stroke-width="0.9" opacity="0.4">
          <line x1="10" y1="246" x2="16" y2="246" />
          <line x1="10" y1="252" x2="16" y2="252" />
          <line x1="10" y1="258" x2="16" y2="258" />
        </g>`;
  const frontCapSvg = isRoad
    ? `<path d="M8,6 L56,6 L56,62 Q32,80 8,62 Z" fill="${upper}" />
        <path d="M8,62 Q32,80 56,62" fill="none" stroke="${lower}" stroke-width="2.4" />`
    : '';
  const roofSvg = isRoad
    ? `<g class="bus-roof-equipment">
          <rect x="23" y="92" width="18" height="112" rx="7" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <g stroke="#b6c2cf" stroke-width="1.6" stroke-linecap="round">
            <line x1="27" y1="108" x2="37" y2="108" />
            <line x1="27" y1="120" x2="37" y2="120" />
            <line x1="27" y1="132" x2="37" y2="132" />
            <line x1="27" y1="156" x2="37" y2="156" />
            <line x1="27" y1="168" x2="37" y2="168" />
            <line x1="27" y1="180" x2="37" y2="180" />
          </g>
          <rect x="25" y="216" width="14" height="28" rx="3" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.5" y="220" width="9" height="20" rx="2" fill="#e8eef4" />
        </g>`
    : `<g class="bus-roof-equipment">
          <rect x="21" y="64" width="22" height="80" rx="7" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <g fill="#dbe4ee" stroke="#94a3b8" stroke-width="1">
            <circle cx="32" cy="84" r="7.5" />
            <circle cx="32" cy="104" r="7.5" />
            <circle cx="32" cy="124" r="7.5" />
          </g>
          <g fill="#64748b">
            <circle cx="32" cy="84" r="2.4" />
            <circle cx="32" cy="104" r="2.4" />
            <circle cx="32" cy="124" r="2.4" />
          </g>
          <rect x="25" y="158" width="14" height="28" rx="3" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.5" y="162" width="9" height="20" rx="2" fill="#e8eef4" />
          <rect x="25" y="200" width="14" height="28" rx="3" fill="#ffffff" stroke="#b6c2cf" stroke-width="1.1" />
          <rect x="27.5" y="204" width="9" height="20" rx="2" fill="#e8eef4" />
        </g>`;
  const mirrorsSvg = isRoad
    ? `<g class="bus-mirrors">
        <path d="M9,36 L5,26" stroke="${upper}" stroke-width="3" stroke-linecap="round" />
        <path d="M55,36 L59,26" stroke="${upper}" stroke-width="3" stroke-linecap="round" />
        <rect x="1.5" y="14" width="7" height="22" rx="3" fill="${upper}" />
        <rect x="55.5" y="14" width="7" height="22" rx="3" fill="${upper}" />
        <rect x="3" y="17" width="4" height="16" rx="2" fill="#47617f" />
        <rect x="57" y="17" width="4" height="16" rx="2" fill="#47617f" />
      </g>`
    : `<g class="bus-mirrors">
        <path d="M9,34 L6,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <path d="M55,34 L58,27" stroke="#111827" stroke-width="1.8" stroke-linecap="round" />
        <rect x="3.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="55.5" y="20" width="5" height="14" rx="2" fill="#111827" />
        <rect x="4.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />
        <rect x="56.5" y="22" width="3" height="10" rx="1.4" fill="#47617f" />
      </g>`;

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
      ${mirrorsSvg}

      <!-- carroceria alongada: laterais pintadas, teto claro no meio -->
      <path class="bus-body" d="${bodyPath}" fill="${lower}" />
      <g clip-path="url(#busBodyClip)">
        <rect x="12" y="0" width="6" height="300" fill="${upper}" />
        <rect x="46" y="0" width="6" height="300" fill="${upper}" />
        <rect x="18" y="0" width="28" height="300" fill="${roof}" />
        <rect x="16.6" y="0" width="1.5" height="300" fill="${accent}" />
        <rect x="45.9" y="0" width="1.5" height="300" fill="${accent}" />
        ${diagonalAccents}
        ${windowFramesSvg}
        ${waveSvg}
        ${sideWindows}
        ${doorsSvg}

        <!-- frente: letreiro eletrônico, para-brisa, faróis e grade -->
        ${frontCapSvg}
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

        <!-- teto: ar-condicionado e claraboias do modelo -->
        ${roofSvg}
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

function getTremLiverySvg(letreiroText, variant = 'urbano') {
  // Carro Trem das metropolitanas: azul-marinho, detalhes laranja.
  return getDetailedBusSvg({
    upper: '#0b2f6b', lower: '#f8fafc', roof: '#eef2f7', accent: '#f97316',
    signText: letreiroText || 'TREM', signColor: '#ff7a1a',
    brand: 'TREM', brandColor: '#0b2f6b', diagonalAccents: true, variant
  });
}

// Municipal de Ibirité (foto do Fagner): azul na parte de cima e branco
// na parte de baixo, faixa discreta e letreiro laranja com a linha.
function getMunicipalIbiriteLiverySvg(letreiroText, variant = 'urbano') {
  return getDetailedBusSvg({
    upper: '#1976c9', lower: '#ffffff', roof: '#eaf4fd', accent: '#f5c518',
    signText: letreiroText || 'IBIRITÉ', signColor: '#ff7a1a',
    brand: 'IBIRITÉ', brandColor: '#1976c9', variant
  });
}

// Belo Horizonte (BHTRANS): azul BHTrans já existente no código, com
// faixa clara/amarela e letreiro da linha.
function getBhtransLiverySvg(letreiroText, variant = 'urbano') {
  return getDetailedBusSvg({
    upper: '#1d5fa7', lower: '#f8fafc', roof: '#e8eff7', accent: '#f5c518',
    signText: letreiroText || 'BHTRANS', signColor: '#ffb020',
    brand: 'BHTRANS', brandColor: '#1d5fa7', variant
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
// O ronco principal é uma GRAVAÇÃO REAL de motor diesel de ônibus em
// marcha lenta, embutida neste próprio arquivo em base64 (data URI),
// sem baixar arquivo separado: leve para internet e bateria. O pitch e
// o volume seguem giro/marcha/carga (sobe ao acelerar, cai a cada
// troca de marcha, reduz ao frear). Se a gravação não decodificar, o
// reserva é um ronco gerado no aparelho (WebAudio), suavizado. Na
// visão do motorista o som é bem presente; na vista Longe, distante.
// ============================================================
// Som REAL de motor de ônibus diesel do áudio que o Fagner mandou
// (Gontijo 15080, de Contagem até BH): recorte do ronco firme em
// velocidade de cruzeiro (~05:55 do áudio), em loop de 10,5 s com
// crossfade nas pontas e volume normalizado, embutido em base64
// (data URI) dentro deste script: a ferramenta de publicação só
// aceita arquivos de texto, então o áudio viaja junto do código,
// sem arquivo separado. Vale para os dois modos (Linha e Livre).
const ENGINE_AUDIO_DATA_URI =
  'data:audio/mpeg;base64,' +
  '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' +
  '8kXnxKMwlH8GKkKLNg0V3Lq1FATan9EId8ITuwkIHAqKYDUjwgttLV6Nj5gnVpxDI5/yhGt/nSh3nGzzz4v/98kQ/2aT/KGYW19c' +
  'vk97kZV9gXyt//tAAABkADXza3kyIKM3S2ZDocFwYw0IYEyMGgqE6VM4VSbuzqWDaHtwyAaGsjlxDhSbnGFw9nDrSaunJKTR0ztn' +
  '5Nll//tYxOEDDpEtUG0wbQJOpWjNt43pDi0HGMm3oK1dzvdW2J2x7Jfw64if7iJthueiYiO/hnHH+xnPNbeKiriv/n/2PXY+Orhz' +
  'LmvVFZCXOaop8vy183YKIEAKGY6GQsFY7EgsHYOnoDNQZNFxP8x85CFxxq3+X+U7kT6/4GJCgZ0+OUSWBuUIGSWABLCZODncA4ID' +
  'bcCoELpjnGJMkV8QoICC5AuDEEyTUXkzEipV/DVguQlhBcXGQoyAtCi86y6a/+IIBaGGXwxcAoID2COD1w28Q9dEyUkv/+OYQAsE' +
  'TImWxzCYLhFyLm5FKS8y0VTJH/+OYVBzyLlccwgBUIORcrkEIoVCDkXK8xSSMkUTFJIyRRMUkjL//4sgXIRAXOLn//tYxOIDDtUv' +
  'Tm0wbQoPKalOtrABImLkGYIgLnGbImMwOYRAc8c8nxzBzCcRRMUkjJFExSSMkUTFJIyRRMZMQU1FMy4xMDCqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//tYxOoAHjnzU7m6AAAAADSDgAAE' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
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
document.getElementById('btnToggleStopAnnounce')?.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setStopAnnounceEnabled(!stopAnnounceEnabled);
});
updateStopAnnounceButton();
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
    // O recorte é do ronco em cruzeiro (~1.500 rpm equivalentes):
    // parado toca bem mais lento/grave (marcha lenta), acelerando
    // sobe e cai a cada troca de marcha.
    engineBufferGain.gain.setTargetAtTime(level * 2.1, now, 0.08);
    if (engineBufferSource && state.on) {
      const rate = Math.min(1.5, Math.max(0.45, state.rpm / 1500));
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
  return Boolean(engineSoundEnabled && audioCtx && audioCtx.state === 'running' && !document.hidden);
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

// Porta pneumática: sopro do ar ("pshhh") e o baque da porta.
// Abrir: sopro + clique; fechar: sopro + baque mais seco, como no
// ônibus de verdade ao parar e ao sair do ponto.
function playDoorSound(opening = true) {
  if (!engineSoundAudible()) return;
  playNoiseBurst({ duration: 0.5, peak: 0.16, freq: 2400, q: 0.7 });
  playNoiseBurst({ at: 0.04, duration: 0.42, peak: 0.08, type: 'highpass', freq: 4800, q: 0.5 });
  playNoiseBurst({ at: opening ? 0.42 : 0.46, duration: 0.09,
    peak: opening ? 0.14 : 0.2, type: 'bandpass', freq: opening ? 950 : 720, q: 2.2 });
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
  if (document.hidden) {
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
  loadTrafficSignalsForRoute(activePath);
  generateRoadBumps(activePath, activeStops.map(st => st.routeMeters));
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
  const baseFraction = type === 'rodoviaria'
    ? 0.35 + rand() * 0.3
    : 0.22 + rand() * 0.28;
  const fraction = Math.max(0.04, Math.min(0.96, baseFraction * hourDemandMultiplier()));
  return Math.max(0, Math.min(cap, Math.round(cap * fraction)));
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
    freePassengerHud.textContent = `🧍 Passageiros: ${freeGps.passengersOnboard}/${freeGps.passengerCapacity} • 🕐 ${currentClockText()}`;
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
  // Sem pontos automáticos durante o trajeto (pedido do Fagner):
  // no Modo Livre o ônibus só para nas paradas que ele definiu na
  // tela inicial (e no destino). Sem parada definida, segue direto
  // até o fim. Passageiros embarcam/descem nessas paradas.
  freeGps.passengerPoints = [];
  freeGps.passengerPointsRequestId++;
  freeGps.active = true;
  if (!options.preservePassengers) {
    loadTrafficSignalsForRoute(freeGps.coords);
    generateRoadBumps(freeGps.coords,
      freeGps.waypoints.filter(wp => wp.isStop).map(wp => wp.routeMeters || 0));
  }
  if (map && options.drawNow) drawFreeGpsRoute();
  updateFreePassengerHud();
}

function clearFreeGpsRoute() {
  clearVisiblePeople();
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
  clearVisiblePeople();
  lastBusRenderCoords = [busLng, busLat];
  lastBusRenderHeading = vehicleHeading;
  spawnStartBoardingPeople(freeGps.passengersOnboard,
    freeGps.passengerType === 'rodoviaria');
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
  let approachCap = trafficSignalSpeedCapKmh(freeGps.progressMeters);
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

function serveFreePassengerPointsNear(routeMeters, radiusMeters = 150, isDestination = false, waitingOverride = null) {
  const nearby = freeGps.passengerPoints.filter(point =>
    !point.served && Math.abs(point.routeMeters - routeMeters) <= radiusMeters);
  const waiting = waitingOverride !== null && waitingOverride !== undefined
    ? Math.max(0, waitingOverride)
    : nearby.reduce((sum, point) => sum + Math.max(0, point.waiting || 0), 0);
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
  // O embarque/desembarque visível é feito pelos bonecos no mapa
  // (startPeopleExchange, chamado por beginFreeStopDwell).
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
  const waypoint = waypointIndex !== null && waypointIndex !== undefined
    ? freeGps.waypoints[waypointIndex]
    : null;
  const waitingHere = waypoint && waypoint.waitingPeople !== undefined
    ? waypoint.waitingPeople
    : null;
  const exchange = serveFreePassengerPointsNear(
    freeGps.progressMeters, 150, Boolean(options.isDestination), waitingHere);
  if (waypoint) waypoint.waitingPeople = Math.max(0, (waypoint.waitingPeople || 0) - exchange.boarded);
  const dwellSeconds = options.dwellSeconds || point?.dwellSeconds ||
    peopleDwellSeconds(exchange.boarded, exchange.alighted,
      freeStopDwellSecondsFor(freeGps.passengerType, strategic));
  startPeopleExchange({
    board: exchange.boarded,
    alight: exchange.alighted,
    rodoviario: freeGps.passengerType === 'rodoviaria',
    groupKey: 'free-wp-' + waypointIndex
  });
  freeGps.dwell = createFreeStopDwell(name, waypointIndex, pointId, dwellSeconds, {
    autoDepart: options.autoDepart !== false,
    isFinal: Boolean(options.isFinal)
  });
  updateFreePassengerHud();
  updateFreeStopDwellBanner();
  playAirBrakeSound(1);
  playDoorSound(true); // porta abrindo na parada definida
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
        // O desembarque de todos acontece em beginFreeStopDwell
        // (isDestination), com os bonecos saindo pela porta.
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
  clearTrafficSignals();
  clearRoadBumps();
  wiperState = 0;
  windshieldDrops = [];
  if (windshieldCanvas) windshieldCanvas.style.display = 'none';
  updateWiperButton();
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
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
  startPeopleExchange({
    board: 0,
    alight: passengerState.occupancy,
    rodoviario: passengerState.rodoviario,
    groupKey: 'line-final-alight'
  });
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
  const variant = meta.id === 'rodoviario' ? 'rodoviario' : 'urbano';
  if (categoryKey === 'municipal_ibirite') return getMunicipalIbiriteLiverySvg(letreiroText, variant);
  if (categoryKey === 'bhtrans') return getBhtransLiverySvg(letreiroText, variant);
  if (categoryKey === 'metropolitano_trem') return getTremLiverySvg(letreiroText, variant);

  // Presets especiais escolhidos no Modo Livre abrem com a pintura deles.
  const body = safeBusColor(bodyColor, '#dc2626');
  const stripe = safeBusColor(stripeColor, '#ffffff');
  if (body.toLowerCase() === '#1976c9' && stripe.toLowerCase() === '#ffffff') {
    return getMunicipalIbiriteLiverySvg(letreiroText, variant);
  }
  if (body.toLowerCase() === '#1d5fa7' && stripe.toLowerCase() === '#e2e8f0') {
    return getBhtransLiverySvg(letreiroText, variant);
  }
  if (body.toLowerCase() === '#2a1974' && stripe.toLowerCase() === '#ea7302') {
    return getTremLiverySvg(letreiroText, variant);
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
    variant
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

  lastBusRenderCoords = [...startCoords];
  lastBusRenderHeading = initialBearing;
  map.on('load', () => {
    map.resize();
    setTimeout(() => { if (map) map.resize(); }, 250);
    busMarker.setLngLat(startCoords);
    spawnStartBoardingPeople(
      currentGameMode === 'line' ? passengerState.occupancy : freeGps.passengersOnboard,
      currentGameMode === 'line'
        ? passengerState.rodoviario
        : freeGps.passengerType === 'rodoviaria');
    setTimeout(() => {
      if (map) showAlert(`🕐 ${currentClockText()} — ${hourDemandLabel()}`);
    }, 900);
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

const AUX_SPACING_METERS = 4000; // um auxiliar a cada 4 km atrás do titular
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
  return AUX_SPACING_METERS;
}

// Quantos auxiliares cabem por sentido num trajeto desse tamanho,
// um a cada 4 km (contando o que sai do extremo).
function auxiliaryTargetPerDirection(totalRouteMeters) {
  const total = Math.max(0, Number(totalRouteMeters) || 0);
  if (total < 200) return 0;
  return Math.min(AUX_MAX_PER_DIRECTION,
    Math.max(1, Math.ceil(total / AUX_SPACING_METERS)));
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
  if (player < AUX_SPACING_METERS) return false; // titular ainda perto do início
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
    // Só o PRIMEIRO carro que sai depois do titular anda um
    // pouco mais rápido e ultrapassa; os demais seguem o fluxo
    // normal, sem perseguir nem ultrapassar.
    isOvertaker: seqNumber === 1,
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
  // Quadro "Próximo(s) carro(s):" lista os números dos carros
  // que já saíram do ponto inicial e estão na rota, na ordem
  // de saída (ex.: 38159, 38200, 38145).
  badgeEl.textContent = activeList.length === 0
    ? 'Aguardando'
    : activeList.slice().sort((a, b) => a.id - b.id).map(v => v.prefix).join(', ');
  if (activeList.length === 0) {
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
    infoEl.textContent = `${nextVehicleItem.prefix} ${nextPct}% • ${nextVehicleItem.statusLabel || 'Próximo'} • ${distStr}`;
  } else if (trailingCandidates && trailingCandidates.length > 0) {
    const nearest = trailingCandidates[0];
    const distStr = nearest.distMeters >= 1000
      ? `${(nearest.distMeters / 1000).toFixed(2)} km`
      : `${Math.round(nearest.distMeters)} m`;
    infoEl.textContent = `${nearest.prefix} • ${nearest.tag} • ${distStr}`;
  } else {
    infoEl.textContent = `${activeList.length} carro(s) na rota`;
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
    if (v.marker && v.speedKmh > 3) {
      for (const bump of roadBumps) {
        if (auxPrevRouteMeters < bump.routeMeters && v.routeMeters >= bump.routeMeters) {
          bounceBusMarker(v.marker.getElement(), v.speedKmh);
          break;
        }
      }
    }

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
    // Só o primeiro carro: enquanto está longe atrás, anda um
    // pouco mais rápido para alcançar o titular e ultrapassar
    // (perto, quem manda é o plano de ultrapassagem acima, só
    // um pouco acima da velocidade do titular). Depois de
    // passar, volta ao fluxo normal. Os demais não perseguem.
    if (v.isOvertaker && !v.overtaking && deltaAlongRouteMeters > 190 &&
        currentSpeedKmh >= 3) {
      const catchUpBoostKmh = deltaAlongRouteMeters > 400 ? 30 : 16;
      plan.targetSpeedKmh = Math.max(plan.targetSpeedKmh,
        Math.min(132, currentSpeedKmh + catchUpBoostKmh));
    }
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

    const auxSignalCap = trafficSignalSpeedCapKmh(v.routeMeters);
    if (auxSignalCap !== null) targetSpeedKmh = Math.min(targetSpeedKmh, auxSignalCap);
    const auxBumpCap = roadBumpApproachCapKmh(v.routeMeters);
    if (auxBumpCap !== null) targetSpeedKmh = Math.min(targetSpeedKmh, auxBumpCap);
    const auxPrevRouteMeters = v.routeMeters;
    const auxSignalHold = trafficSignalHoldMeters(v.routeMeters);

    if (holdAtStop || auxSignalCap === 0) {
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
      if (auxSignalHold !== null && auxSignalHold < stepM) stepM = Math.max(0, auxSignalHold);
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
        const signalCap = trafficSignalSpeedCapKmh(playerRouteMeters);
        if (signalCap !== null) desiredSpeed = Math.min(desiredSpeed, signalCap);
        const bumpCap = roadBumpApproachCapKmh(playerRouteMeters);
        if (bumpCap !== null) desiredSpeed = Math.min(desiredSpeed, bumpCap);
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
      const signalHold = trafficSignalHoldMeters(progressBeforeStep);
      if (signalHold !== null && signalHold < stepMeters) {
        stepMeters = Math.max(0, signalHold);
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
        playDoorSound(false); // porta fechando para sair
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

  // Motor ligado com o jogo aberto (marcha lenta parado), nos dois módulos.
  updateEngineSound(
    currentSpeedKmh,
    holdBoostActive || Boolean(keysPressed.Up),
    setupModal.style.display === 'none' && !isLineFinished,
    Boolean(keysPressed.Down)
  );
  updateBrakeSound(Boolean(keysPressed.Down) && engineSoundEnabled && !document.hidden, currentSpeedKmh);

  const currentCoords = [renderLng, renderLat];
  lastBusRenderCoords = currentCoords;
  lastBusRenderHeading = busWorldHeading;
  visiblePeopleHurry = currentSpeedKmh > 6 ||
    (stopDwell && stopDwell.remaining < 3.5) ||
    (freeGps.dwell && freeGps.dwell.remainingSeconds < 3.5);
  tickPeopleSpawning(now);
  tickVisiblePeople(deltaTime, now);
  tickStopAnnouncements(now);
  const peopleProgressMeters = currentGameMode === 'line'
    ? getRouteProgressMeters(currentSegIndex, segProgressMeters)
    : freeGps.progressMeters;
  tickTrafficSignals(now, peopleProgressMeters);
  tickRoadBumps(now, peopleProgressMeters);
  tickHourDemandHud(now);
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
  const desiredCamera = {
    center: isDriverView
      ? offsetLngLatAhead(renderLng, renderLat, currentCameraBearing, DRIVER_LOOKAHEAD_METERS)
      : currentCoords,
    bearing: currentCameraBearing,
    pitch: isDriverView ? DRIVER_EYE_PITCH : 25,
    zoom: isDriverView ? driverZoomCurrent : farZoomLevelForMode()
  };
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
  currentViewMode = mode === 'driver' ? 'driver' : 'far';
  currentZoomLevel = currentViewMode === 'driver'
    ? ZOOM_NEAR_LEVEL
    : farZoomLevelForMode();
  document.getElementById('btnZoomNear')?.classList.toggle('active', currentViewMode === 'driver');
  document.getElementById('btnZoomFar')?.classList.toggle('active', currentViewMode === 'far');
}

document.getElementById('btnZoomNear').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});

document.getElementById('btnZoomFar').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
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
