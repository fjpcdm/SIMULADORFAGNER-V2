console.info('[Simulador] script.js versão 37 - visão do motorista dentro da rua, com horizonte e balanço suaves');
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
    background: radial-gradient(circle at 50% 46%, rgba(255,255,255,0.01) 48%, rgba(2, 6, 23, 0.28) 100%);
  }

  .pov-visor-top {
    position: absolute;
    top: 0;
    left: 14%;
    right: 14%;
    height: 5%;
    background: linear-gradient(180deg, #090d16 0%, #1e293b 88%, #0f172a 100%);
    border-bottom: 2px solid #334155;
    border-radius: 0 0 12px 12px;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.55);
  }

  .pov-pillar-left {
    position: absolute;
    top: 0;
    left: 0;
    width: 4.8%;
    height: 68%;
    background: linear-gradient(90deg, #090d16 0%, #1e293b 82%, #0f172a 100%);
    clip-path: polygon(0 0, 100% 0, 56% 100%, 0 100%);
    box-shadow: 6px 0 18px rgba(0, 0, 0, 0.65);
  }

  .pov-pillar-right {
    position: absolute;
    top: 0;
    right: 0;
    width: 4.8%;
    height: 68%;
    background: linear-gradient(270deg, #090d16 0%, #1e293b 82%, #0f172a 100%);
    clip-path: polygon(0 0, 100% 0, 100% 100%, 44% 100%);
    box-shadow: -6px 0 18px rgba(0, 0, 0, 0.65);
  }

  .pov-dashboard {
    position: absolute;
    left: -2%;
    right: -2%;
    bottom: 0;
    height: 10.5%;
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
  '310C': { origin:'Terminal Sarzedo', durationMin:176, source:'Quadro DER-MG/SEINFRA publicado, consultado em 22/12/2026; retorno de BH em dias úteis às 16:40 e 18:50 na fonte; sem domingo',
    weekday:'05:10 05:57 06:15 07:50', saturday:'06:10', sunday:'',
    itinerary:'Terminal Sarzedo → Marginal da MG-040 → MG-040 → Trevo de Sarzedo → MG-040 → Av. Balneária → Av. São Paulo → Rodovia Renato Azeredo → Trevo de Ibirité → Rua Júlio Mesquita → Av. Nélio Cerqueira → Rua Lupércio Paixão → Rua Antônio Eustáquio Piazza → Av. do Canal → Av. Tereza Cristina → Rua Campos Sales → Rua José de Alencar → Av. Amazonas → Rua dos Guajajaras → Rua Santa Catarina → Av. Amazonas → Rua dos Tupinambás → retorno pelo trajeto cadastrado' },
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
    <button id="btnZoomRoute" class="btn-zoom" type="button">🗺️ Rota inteira</button>
  </div>

  <button class="btn-pace-toggle" id="btnToggleTimeMode" type="button">☀️ Dia</button>
  <button class="btn-pace-toggle" id="btnToggleEconomyMode" type="button">🔋 Economia: desligada</button>
  <button class="btn-pace-toggle" id="btnToggleEngineSound" type="button" title="Motor real: ônibus MAN SG 220 diesel — Work With Sounds / Technical Museum of Slovenia, CC BY, via Wikimedia Commons">🔊 Som do motor: ligado</button>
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
const ZOOM_NEAR_LEVEL = 20.12;  // visão do motorista: perto da pista, com a rua grande na parte de baixo da tela
const DRIVER_EYE_PITCH = 82;    // altura de olho: horizonte natural, sem sensação de olhar de cima
const DRIVER_LOOKAHEAD_METERS = 10; // centro inicial à frente do ônibus; cresce suavemente com a velocidade
let currentZoomLevel = ZOOM_FAR_LEVEL;
// Visões: 'far' (Longe), 'driver' (Motorista) e 'overview' (Rota inteira).
let currentViewMode = 'far';
let driverZoomCurrent = ZOOM_NEAR_LEVEL; // zoom efetivo do motorista (respira com velocidade/curva, sempre suave)
let driverPitchCurrent = DRIVER_EYE_PITCH;
let driverLookaheadCurrent = DRIVER_LOOKAHEAD_METERS;
let driverLateralLookCurrent = 0;
let driverBankCurrent = 0;
let driverPrevSpeedKmh = 0;
let driverAccelSmoothKmhPerSec = 0;
let lastDriverMapTransform = '';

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

function clampDriverCamera(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// 0 parado → 1 a 80 km/h: base comum das respostas suaves da câmera.
function driverSpeedFactor(speedKmh) {
  return clampDriverCamera(Math.abs(speedKmh) / 80, 0, 1);
}

// Parado/perto da pista a rua ocupa a tela; andando, afasta só um pouquinho
// para enxergar mais adiante. Em curva fechada abre mais campo de visão.
function driverDynamicZoomTarget(diffDeg, speedKmh = 0) {
  const curveT = clampDriverCamera((Math.abs(diffDeg) - 8) / 60, 0, 1);
  return ZOOM_NEAR_LEVEL + 0.06 - 0.30 * driverSpeedFactor(speedKmh) - 0.18 * curveT;
}

// O olhar fica perto do para-choque em manobra e vai mais longe com a
// velocidade, como dirigir de verdade: a curva entra antes no campo visual.
function driverLookaheadTarget(speedKmh) {
  return DRIVER_LOOKAHEAD_METERS + 8 * driverSpeedFactor(speedKmh);
}

// Acelerando, a frente levanta um fio; freando, mergulha um fio. É só a
// sensação do corpo no banco, sem sacudir a rua.
function driverPitchTarget(accelKmhPerSec, speedKmh = 0) {
  const accel = clampDriverCamera(accelKmhPerSec, -25, 18);
  return clampDriverCamera(
    DRIVER_EYE_PITCH + 0.35 * driverSpeedFactor(speedKmh) + accel * 0.055,
    80.4,
    83.6
  );
}

// Inclinação lateral bem leve na curva (máx. 1,3°), proporcional ao giro e
// à velocidade. Parado ou em reta, volta a zero.
function driverBankTarget(diffDeg, speedKmh = 0) {
  const moving = clampDriverCamera(Math.abs(speedKmh) / 35, 0, 1);
  return clampDriverCamera(diffDeg * 0.032, -1.3, 1.3) * moving;
}

// Desloca o centro do olhar um pouquinho para dentro da curva.
function driverLateralLookTarget(diffDeg, speedKmh = 0) {
  const moving = clampDriverCamera(Math.abs(speedKmh) / 35, 0, 1);
  return clampDriverCamera(diffDeg * 0.026, -1.4, 1.4) * moving;
}

function smoothDriverCameraValue(current, target, ratePerSec, deltaTime, snap = 0.001) {
  const next = current + (target - current) * (1 - Math.exp(-ratePerSec * Math.max(0, deltaTime)));
  return Math.abs(target - next) < snap ? target : next;
}

function resetDriverStreetCamera() {
  driverZoomCurrent = ZOOM_NEAR_LEVEL;
  driverPitchCurrent = DRIVER_EYE_PITCH;
  driverLookaheadCurrent = DRIVER_LOOKAHEAD_METERS;
  driverLateralLookCurrent = 0;
  driverBankCurrent = 0;
  driverAccelSmoothKmhPerSec = 0;
  const mapEl = document.getElementById('map');
  if (mapEl && lastDriverMapTransform) {
    mapEl.style.transform = '';
    mapEl.style.transformOrigin = '';
  }
  lastDriverMapTransform = '';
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
    if (!tripStartTime) return;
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
// Som REAL de motor de ônibus diesel (6 cilindros em linha, MAN SG 220):
// "WWS CityBusMANSG220engine.ogg", Work With Sounds / Technical Museum of
// Slovenia (gravado por Dušan Oblak), licença Creative Commons BY
// (atribuição), via Wikimedia Commons:
// https://commons.wikimedia.org/wiki/File:WWS_CityBusMANSG220engine.ogg
// Recorte de marcha lenta estável em loop de 9 s, com crossfade nas
// pontas e normalização de volume, embutido em base64 (data URI)
// dentro deste script: a ferramenta de publicação só aceita arquivos
// de texto, então o áudio viaja junto do código, sem arquivo separado.
const ENGINE_AUDIO_DATA_URI =
  'data:audio/mpeg;base64,' +
  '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' +
  'Nz71X5x9LNu5Ho1jjk88T3LaarTVb8pkEsqcbHJ5Q/2deIWZXT457u6h1/Je6kzHoeocr1+flMJhy3L6XHK5hyX7p/vfjhZ3lZ3n' +
  'SX937efMN6x72xqSRGGatympqtNSUHZq9hl//////////////////jj/////////////////02VMQU1FMy4xMDBVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVURqVEQgAAAOKwEgJCMB4nEYFSSEwNgbA2BsToz/+3LE2QAOGL1jNPSABBTBq6czgADkJQEAgEAiSVeaqq1z' +
  'SJEkSSp5IkSJIkSobFBvBQUFG/3+goKCgoV8UFBjv///gUE//QV//9/4FBWQUFBSXgUFDf//jBQ3wUKClUxBTUUzLjEwMFVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7cMSgg8yoY1/cwwAIAAA0gAAA' +
  'BFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';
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
    // O recorte é de marcha lenta (~1.050 rpm equivalentes): parado toca
    // mais lento/grave, acelerando sobe e cai a cada troca de marcha.
    engineBufferGain.gain.setTargetAtTime(level * 2.1, now, 0.08);
    if (engineBufferSource && state.on) {
      const rate = Math.min(1.75, Math.max(0.55, state.rpm / 1150));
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
  activeSchedule = null; updateScheduleHud();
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
  resetDriverStreetCamera();
  driverPrevSpeedKmh = currentSpeedKmh;

  const initialBearing = currentGameMode === 'line' ? targetHeading : vehicleHeading;

  map = new maplibregl.Map({
    container: 'map',
    antialias: false,
    style: getSatelliteStyle(),
    center: startCoords,
    zoom: effectiveCurrentZoomLevel(),
    // Sem maxPitch alto o MapLibre limita a inclinação a 60° e a visão do
    // motorista nunca baixa até a altura dos olhos. Longe/Rota não mudam.
    maxPitch: 85,
    pitch: currentViewMode === 'driver' ? DRIVER_EYE_PITCH : (isCabinViewActive ? 45 : 25),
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
        playDoorSound();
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

  // Câmera de rua do motorista: zoom, horizonte, distância do olhar,
  // mergulho na frenagem e inclinação na curva respondem de forma contínua
  // e amortecida. Fora da visão motorista, tudo reseta e nada muda.
  const rawAccelKmhPerSec = deltaTime > 0
    ? clampDriverCamera((currentSpeedKmh - driverPrevSpeedKmh) / deltaTime, -35, 25)
    : 0;
  driverPrevSpeedKmh = currentSpeedKmh;
  driverAccelSmoothKmhPerSec = smoothDriverCameraValue(
    driverAccelSmoothKmhPerSec, rawAccelKmhPerSec, 3.2, deltaTime, 0.01
  );
  if (isDriverView) {
    driverZoomCurrent = smoothDriverCameraValue(
      driverZoomCurrent, driverDynamicZoomTarget(cameraDiffDeg, currentSpeedKmh), 2.2, deltaTime
    );
    driverPitchCurrent = smoothDriverCameraValue(
      driverPitchCurrent,
      driverPitchTarget(driverAccelSmoothKmhPerSec, currentSpeedKmh),
      2.6,
      deltaTime
    );
    driverLookaheadCurrent = smoothDriverCameraValue(
      driverLookaheadCurrent, driverLookaheadTarget(currentSpeedKmh), 1.8, deltaTime, 0.01
    );
    driverLateralLookCurrent = smoothDriverCameraValue(
      driverLateralLookCurrent,
      driverLateralLookTarget(cameraDiffDeg, currentSpeedKmh),
      2.4,
      deltaTime,
      0.005
    );
    driverBankCurrent = smoothDriverCameraValue(
      driverBankCurrent, driverBankTarget(cameraDiffDeg, currentSpeedKmh), 2.4, deltaTime, 0.005
    );
    // O MapLibre não tem roll: uma rotação CSS mínima do mapa (com escala
    // para não abrir canto vazio) dá o balanço do horizonte na curva.
    const mapEl = document.getElementById('map');
    if (mapEl) {
      const transform = Math.abs(driverBankCurrent) < 0.01
        ? ''
        : `scale(1.04) rotate(${driverBankCurrent.toFixed(3)}deg)`;
      if (transform !== lastDriverMapTransform) {
        mapEl.style.transformOrigin = transform ? '50% 68%' : '';
        mapEl.style.transform = transform;
        lastDriverMapTransform = transform;
      }
    }
  } else if (lastDriverMapTransform || driverBankCurrent !== 0) {
    resetDriverStreetCamera();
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

  // O centro do olhar fica à frente do ônibus (mais longe conforme a
  // velocidade) e um fio para dentro da curva: a pista passa embaixo do
  // olhar e o ponto de fuga fica no fim da rua, não no teto do ônibus.
  let driverCenter = currentCoords;
  if (isDriverView) {
    driverCenter = offsetLngLatAhead(
      renderLng, renderLat, currentCameraBearing, driverLookaheadCurrent
    );
    if (Math.abs(driverLateralLookCurrent) > 0.01) {
      driverCenter = offsetLngLatAhead(
        driverCenter[0], driverCenter[1],
        currentCameraBearing + 90, driverLateralLookCurrent
      );
    }
  }
  const desiredCamera = {
    center: isDriverView ? driverCenter : currentCoords,
    bearing: currentCameraBearing,
    pitch: isDriverView ? driverPitchCurrent : 25,
    zoom: isDriverView ? driverZoomCurrent : farZoomLevelForMode()
  };
  updateRealBusScale(renderLat, playerBusSizeMultiplier());
  if (currentViewMode !== 'overview' && shouldUpdateCamera(desiredCamera, lastAppliedCamera)) {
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
  currentViewMode = (mode === 'driver' || mode === 'overview') ? mode : 'far';
  if (currentViewMode !== 'driver') resetDriverStreetCamera();
  driverPrevSpeedKmh = currentSpeedKmh;
  currentZoomLevel = currentViewMode === 'driver'
    ? ZOOM_NEAR_LEVEL
    : farZoomLevelForMode();
  document.getElementById('btnZoomNear')?.classList.toggle('active', currentViewMode === 'driver');
  document.getElementById('btnZoomFar')?.classList.toggle('active', currentViewMode === 'far');
  document.getElementById('btnZoomRoute')?.classList.toggle('active', currentViewMode === 'overview');
  if (currentViewMode === 'overview') fitWholeRouteOnMap();
}

document.getElementById('btnZoomNear').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('driver');
});

document.getElementById('btnZoomFar').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setViewMode('far');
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
