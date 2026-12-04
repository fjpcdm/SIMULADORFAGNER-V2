// ============================================================
// ARQUIVO: script.js
// MOTOR DE SIMULAÇÃO - GPS DE CURVAS, AUXILIARES (3KM / 12KM) E ULTRAPASSAGEM
// ============================================================

const STORAGE_KEY_STATE = 'simulador_bus_estado_v17';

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
    filter: brightness(0.62) contrast(1.18) saturate(0.85);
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

  .gps-turn-banner {
    position: fixed !important;
    top: 112px !important;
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
    top: 64px !important;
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
    top: 62px !important;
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
    background: rgba(15, 23, 42, 0.92);
    border-color: #fbbf24;
    box-shadow: 0 0 12px rgba(251, 191, 36, 0.85);
  }

  .road-arrow-marker.turn-arrow .road-arrow-path {
    fill: #fbbf24;
  }

  .road-arrow-svg {
    width: 30px;
    height: 30px;
    display: block;
  }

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

  .bottom-cockpit-bar {
    position: fixed !important;
    bottom: calc(14px + env(safe-area-inset-bottom, 0px)) !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
    z-index: 999999 !important;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .cross-dpad {
    --pad-size: 148px;
    --arm-w: 50px;
    --arm-r: 14px;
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
    background: #020617;
    border: 1.5px solid rgba(56, 189, 248, 0.45);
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
    width: 20px;
    height: 20px;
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
    .btn-time-cycle {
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

    .speedometer-container {
      display: none !important;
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
      bottom: calc(162px + env(safe-area-inset-bottom, 0px)) !important;
      width: 116px;
      padding: 5px;
    }

    .side-minimap-canvas {
      width: 96px;
      height: 96px;
    }

    .cross-dpad {
      --pad-size: 136px;
      --arm-w: 46px;
      --arm-r: 12px;
    }
  }

  @media (max-height: 540px) and (orientation: landscape) {
    .side-minimap-box {
      display: none !important;
    }

    .bottom-cockpit-bar {
      left: auto !important;
      right: 18px !important;
      bottom: 10px !important;
      transform: none !important;
    }

    .cross-dpad {
      --pad-size: 120px;
      --arm-w: 40px;
    }
  }

  .alert-toast {
    position: fixed;
    top: 158px;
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
    bottom: calc(174px + env(safe-area-inset-bottom, 0px)) !important;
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
    top: -36px;
    left: 50%;
    transform: translateX(-50%);
    width: 52px;
    height: 66px;
    background: radial-gradient(ellipse at 50% 98%, rgba(254, 249, 195, 0.78) 0%, rgba(254, 240, 138, 0.32) 52%, rgba(254, 240, 138, 0) 100%);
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
    height: 88px !important;
    display: block !important;
    position: relative;
    z-index: 2;
  }
`;

const styleElement = document.createElement('style');
styleElement.innerHTML = cssStyles;
document.head.appendChild(styleElement);

const nightTintOverlay = document.createElement('div');
nightTintOverlay.className = 'night-tint-overlay';
nightTintOverlay.id = 'nightTintOverlay';
document.body.appendChild(nightTintOverlay);

const gpsTurnBanner = document.createElement('div');
gpsTurnBanner.className = 'gps-turn-banner';
gpsTurnBanner.id = 'gpsTurnBanner';
gpsTurnBanner.innerHTML = `
  <span class="gps-turn-icon" id="gpsTurnIcon">↱</span>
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
  }, 2800);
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
      if (getMetersBetween(prev, pair) > 0.5) {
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
      <label>Selecione a Linha:</label>
      <select id="selectLine"></select>
    </div>
    <div class="form-group">
      <label>Prefixo do Seu Ônibus (ex: 38185):</label>
      <input type="text" id="inputBusPrefixLine" inputmode="numeric" maxlength="6" value="38185" placeholder="Ex: 38185" />
    </div>
    <div class="form-group">
      <label>Cor do Veículo:</label>
      <select id="selectColorLine">${colorOptionsHtml}</select>
    </div>
    <div class="form-group">
      <label>Período / Clima Visual:</label>
      <select id="selectTimeModeLine">
        <option value="day">☀️ Dia (Claro)</option>
        <option value="night">🌙 Noite (Apenas Farol)</option>
      </select>
    </div>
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
      <label>Período / Clima Visual:</label>
      <select id="selectTimeModeFree">
        <option value="day">☀️ Dia (Claro)</option>
        <option value="night">🌙 Noite (Apenas Farol)</option>
      </select>
    </div>
    <div class="form-group">
      <label>Pesquisar Local / Rua:</label>
      <input type="text" id="inputFreeLocation" value="Avenida Amazonas, Belo Horizonte" />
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

function refreshLinesDropdown() {
  const select = document.getElementById('selectLine');
  const catSelect = document.getElementById('selectCategoryType');
  if (!select || !catSelect) return;

  const selectedCategory = catSelect.value;
  const db = getLinesDatabase();
  const keys = Object.keys(db);
  const prefs = loadUserPreferences();

  select.innerHTML = '';

  const filteredKeys = keys.filter(key => {
    const tipo = (db[key].tipo || 'urbano').toLowerCase();
    if (selectedCategory === 'rodoviario') {
      return tipo === 'rodoviario';
    } else {
      return tipo !== 'rodoviario';
    }
  });

  if (filteredKeys.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhuma linha encontrada nesta categoria';
    select.appendChild(opt);
    return;
  }

  filteredKeys.forEach(key => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = db[key].nome;
    select.appendChild(opt);
  });

  if (prefs.lastLineKey && Array.from(select.options).some(o => o.value === prefs.lastLineKey)) {
    select.value = prefs.lastLineKey;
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
  if (prefs.freeLocation && freeLocInput) {
    freeLocInput.value = prefs.freeLocation;
  }

  refreshLinesDropdown();
}

document.getElementById('selectCategoryType').addEventListener('change', (e) => {
  saveUserPreferences({ categoryType: e.target.value });
  refreshLinesDropdown();
});

document.getElementById('selectLine').addEventListener('change', (e) => {
  saveUserPreferences({ lastLineKey: e.target.value });
});

document.getElementById('inputBusPrefixLine').addEventListener('input', (e) => {
  const clean = sanitizeBusPrefix(e.target.value, '38185');
  saveUserPreferences({ busPrefix: clean });
});

document.getElementById('selectColorLine').addEventListener('change', (e) => {
  saveUserPreferences({ colorLine: e.target.value });
  if (currentGameMode === 'line') {
    activePresetKey = e.target.value;
    updateBusMarkerIcon(currentVehicleType, activePresetKey);
  }
});

document.getElementById('selectColorFree').addEventListener('change', (e) => {
  saveUserPreferences({ colorFree: e.target.value });
  if (currentGameMode === 'free') {
    activePresetKey = e.target.value;
    updateBusMarkerIcon(currentVehicleType, activePresetKey);
  }
});

document.getElementById('selectTimeModeLine').addEventListener('change', (e) => {
  saveUserPreferences({ timeMode: e.target.value });
});

document.getElementById('selectTimeModeFree').addEventListener('change', (e) => {
  saveUserPreferences({ timeMode: e.target.value });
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
  <button class="btn-time-cycle" id="btnToggleTimeMode">☀️ Dia</button>
  <button class="btn-camera-view" id="btnToggleCameraView">👁️ Cabine</button>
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
    <button id="btnZoomNear" class="btn-zoom">🔍 Perto</button>
    <button id="btnZoomFar" class="btn-zoom active">🌐 Longe</button>
  </div>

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
      <span class="radar-label-proximo">Dist. Rota:</span>
      <span class="radar-val-proximo" id="minimapNextBadge">0 m</span>
    </div>
  </div>
  <canvas class="side-minimap-canvas" id="sideMinimapCanvas" width="142" height="142"></canvas>
  <div class="side-minimap-footer" id="minimapNextInfo">Dentro do raio</div>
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
    <button class="dpad-arm-btn dpad-left" id="btnDpadLeft" title="Virar Esquerda">
      <svg viewBox="0 0 24 24"><path d="M4.5 12c0-.6.3-1.2.9-1.5l11.2-6.8c1.1-.7 2.6.1 2.6 1.5v13.6c0 1.4-1.5 2.2-2.6 1.5L5.4 13.5c-.6-.3-.9-.9-.9-1.5z"/></svg>
    </button>
    <button class="dpad-arm-btn dpad-right" id="btnDpadRight" title="Virar Direita">
      <svg viewBox="0 0 24 24"><path d="M19.5 12c0 .6-.3 1.2-.9 1.5L7.4 20.3c-1.1.7-2.6-.1-2.6-1.5V5.2c0-1.4 1.5-2.2 2.6-1.5l11.2 6.8c.6.3.9.9.9 1.5z"/></svg>
    </button>
    <button class="dpad-arm-btn dpad-down" id="btnDpadDown" title="Frear / Ré">
      <svg viewBox="0 0 24 24"><path d="M12 19.5c-.6 0-1.2-.3-1.5-.9L3.7 7.4c-.7-1.1.1-2.6 1.5-2.6h13.6c1.4 0 2.2 1.5 1.5 2.6l-6.8 11.2c-.3.6-.9.9-1.5.9z"/></svg>
    </button>
  </div>
`;
document.body.appendChild(bottomCockpitBar);

let map = null;
let busMarker = null;
let animationFrameId = null;

let currentGameMode = 'line';
let activePresetKey = 'vermelho';
let currentVehicleType = 'urbano';
let activeLetreiroText = 'EXECUTIVO';
let playerBusPrefix = '38185';

let isCabinViewActive = false;
let isNightMode = false;

function syncModeBodyClass() {
  document.body.classList.toggle('free-mode-active', currentGameMode === 'free');
}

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
    btnTime.textContent = isNightMode ? '🌙 Noite' : '☀️ Dia';
  }

  saveUserPreferences({ timeMode: isNightMode ? 'night' : 'day' });
  if (!silent) {
    showAlert(isNightMode ? '🌙 Modo Noite ativo • Apenas farol aceso' : '☀️ Modo Dia ativo');
  }
}

document.getElementById('btnToggleTimeMode').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  applyDayNightTheme(!isNightMode, false);
});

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

document.getElementById('btnToggleCameraView').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  setCabinView(!isCabinViewActive);
});

let activePath = [];
let busLng = 0;
let busLat = 0;

let currentSpeedKmh = 0;
let isAutopilotMoving = false;
let holdBoostActive = false;
let freeCruiseEngaged = false;

const CRUISE_TARGET_KMH = 80;
const FREE_MAX_SPEED_KMH = 200;
let cruiseSpeedKmh = CRUISE_TARGET_KMH;
let boostSpeedKmh = 140;
const MAX_REVERSE_SPEED_KMH = -25;

// Raio máximo de tolerância em relação ao trajeto (em metros)
const ROUTE_CORRIDOR_RADIUS_METERS = 75;
let isOutOfRouteRadius = false;
let lastOutOfRadiusAlertTime = 0;

let vehicleHeading = 0;
let freeSteerRate = 0;
let freeTapImpulseRate = 0;
let distanceCoveredKm = 0;

let currentSegIndex = 0;
let smoothHeading = 0;
let currentCameraBearing = 0;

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

const ZOOM_FAR_LEVEL = 18.85;
const ZOOM_NEAR_LEVEL = 19.65;
let currentZoomLevel = ZOOM_FAR_LEVEL;

const keysPressed = { Up: false, Down: false, Left: false, Right: false };

function triggerFreeTapSteer(dir) {
  freeTapImpulseRate = Math.max(-48, Math.min(48, freeTapImpulseRate + dir * 24));
  freeSteerRate = freeTapImpulseRate * 0.78;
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

function findClosestPointOnRoute(lng, lat) {
  if (!Array.isArray(activePath) || activePath.length === 0) {
    return {
      coord: [lng, lat],
      distanceMeters: 0,
      segIndex: 0,
      routeProgressMeters: 0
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

function getRouteProgressMeters(segIndex, segProgress) {
  if (!Array.isArray(activePath) || activePath.length < 2) return 0;
  let meters = 0;
  const maxSeg = Math.min(segIndex, activePath.length - 1);
  for (let i = 0; i < maxSeg; i++) {
    meters += getMetersBetween(activePath[i], activePath[i + 1]);
  }
  return meters + Math.max(0, segProgress);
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
        stateObj.segIndex = activePath.length - 2;
        stateObj.segLength = Math.max(0.1, getMetersBetween(activePath[stateObj.segIndex], activePath[activePath.length - 1]));
        stateObj.segProgress = stateObj.segLength;
        stateObj.lng = activePath[activePath.length - 1][0];
        stateObj.lat = activePath[activePath.length - 1][1];
        stateObj.heading = calculateBearing(activePath[stateObj.segIndex], activePath[activePath.length - 1]);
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

    if (distFromBusToCorner > 220) break;

    const b1 = calculateBearing(pA, pB);
    const b2 = calculateBearing(pB, pC);
    const turnDelta = normalizeSignedAngle(b2 - b1);

    if (Math.abs(turnDelta) >= 22) {
      const isRight = turnDelta > 0;
      const isSharp = Math.abs(turnDelta) >= 75;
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
    return;
  }

  ensureRoadArrowsPool();

  currentSegIndex = closest.segIndex;
  const distToRouteMeters = closest.distanceMeters;
  const outOfRadius = distToRouteMeters > ROUTE_CORRIDOR_RADIUS_METERS;

  if (outOfRadius && !isOutOfRouteRadius) {
    lastOutOfRadiusAlertTime = now;
    showAlert(`⚠️ Fora do raio (${Math.round(distToRouteMeters)} m / máx ${ROUTE_CORRIDOR_RADIUS_METERS} m) • Retornando ao trajeto`, true);
  } else if (outOfRadius && (now - lastOutOfRadiusAlertTime > 7000)) {
    lastOutOfRadiusAlertTime = now;
    showAlert(`⚠️ Distante ${Math.round(distToRouteMeters)} m da rota • Siga as setas`, true);
  } else if (!outOfRadius && isOutOfRouteRadius) {
    showAlert('✅ Dentro do raio do trajeto', false);
  }

  isOutOfRouteRadius = outOfRadius;
  sideMinimapBox.classList.toggle('out-of-radius', outOfRadius);

  const upcomingTurn = detectUpcomingTurn(currentSegIndex);
  updateGpsTurnGuidance(upcomingTurn, outOfRadius);

  const badgeEl = document.getElementById('minimapNextBadge');
  const infoEl = document.getElementById('minimapNextInfo');
  if (badgeEl) {
    badgeEl.textContent = upcomingTurn
      ? (upcomingTurn.isRight ? `↱ Dir ${Math.round(upcomingTurn.distanceMeters)}m` : `↰ Esq ${Math.round(upcomingTurn.distanceMeters)}m`)
      : (distToRouteMeters >= 1000 ? `${(distToRouteMeters / 1000).toFixed(2)} km` : `${Math.round(distToRouteMeters)} m`);
  }
  if (infoEl) {
    infoEl.textContent = outOfRadius
      ? `FORA DO RAIO (${ROUTE_CORRIDOR_RADIUS_METERS}m)`
      : (upcomingTurn ? `${upcomingTurn.actionLabel}` : `Dentro do raio (${ROUTE_CORRIDOR_RADIUS_METERS}m)`);
  }

  let placed = 0;
  const maxIdx = activePath.length - 1;
  let scanIdx = Math.max(0, currentSegIndex);
  let lastPlacedCoord = [busLng, busLat];

  while (scanIdx < maxIdx && placed < ROAD_ARROW_MAX_COUNT) {
    const p1 = activePath[scanIdx];
    const p2 = activePath[scanIdx + 1];
    const midCoord = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
    const segBear = outOfRadius
      ? calculateBearing(midCoord, closest.coord)
      : calculateBearing(p1, p2);

    let isTurnPoint = false;
    if (scanIdx + 1 < maxIdx) {
      const bCurr = calculateBearing(p1, p2);
      const bNext = calculateBearing(p2, activePath[scanIdx + 2]);
      if (Math.abs(normalizeSignedAngle(bNext - bCurr)) >= 22) {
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

function createBusMarkerElement(bodyColor, stripeColor, categoryKey, letreiroText, prefixCode = '', opacity = '1') {
  const wrap = document.createElement('div');
  wrap.className = 'bus-marker-wrap';
  wrap.style.opacity = opacity;

  const beam = document.createElement('div');
  beam.className = 'bus-headlight-beam';

  const img = document.createElement('img');
  img.className = 'bus-marker-img';
  img.src = getBusSvg(bodyColor, stripeColor, categoryKey, letreiroText);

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
      freeCruiseEngaged = true;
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
    freeCruiseEngaged = true;
    startTripTimer();
    updateTripStatus();
  } else {
    isTripActive = false;
    isAutopilotMoving = false;
    freeCruiseEngaged = false;
    holdBoostActive = false;
    currentSpeedKmh = 0;
    stopTripTimer();
    updateTripStatus();
  }
});

document.getElementById('btnStartLineMode').addEventListener('click', () => {
  currentGameMode = 'line';
  syncModeBodyClass();
  const selectedKey = document.getElementById('selectLine').value;
  activePresetKey = document.getElementById('selectColorLine').value || 'vermelho';
  const chosenTimeMode = document.getElementById('selectTimeModeLine')?.value || 'day';
  playerBusPrefix = sanitizeBusPrefix(document.getElementById('inputBusPrefixLine')?.value, '38185');
  saveUserPreferences({
    lastLineKey: selectedKey,
    colorLine: activePresetKey,
    timeMode: chosenTimeMode,
    busPrefix: playerBusPrefix
  });

  const db = getLinesDatabase();
  const lineData = db[selectedKey] || Object.values(db)[0];
  if (!lineData) {
    showAlert('Nenhuma linha cadastrada disponível no dados_rotas.js.');
    return;
  }

  const chosenCategory = inferCategoryFromLine(lineData);
  const modelMeta = getModelMeta(chosenCategory);
  currentVehicleType = chosenCategory;
  activeLetreiroText = (lineData.nome || modelMeta.name).slice(0, 22);

  cruiseSpeedKmh = CRUISE_TARGET_KMH;
  const isRodoviarioModel = modelMeta.category === 'rodoviario' || (lineData.tipo || '').toLowerCase() === 'rodoviario';
  boostSpeedKmh = isRodoviarioModel ? 160 : FREE_MAX_SPEED_KMH;

  activePath = extractCoordinates(lineData.trajeto);
  clearAuxiliaryTraffic();
  clearRoadArrows();
  configureAuxiliaryTraffic(activePath, isRodoviarioModel, playerBusPrefix);
  speedMultiplier = 1.0;
  updatePaceButtonUI();

  if (activePath.length < 2) {
    showAlert('A linha selecionada não possui coordenadas de trajeto válidas.');
    return;
  }

  document.getElementById('lineBadgeDisplay').textContent = `${lineData.nome} • Carro ${playerBusPrefix}`;
  currentSegIndex = 0;
  isOutOfRouteRadius = false;
  lastOutOfRadiusAlertTime = 0;
  isLineFinished = false;
  isTripActive = false;
  isAutopilotMoving = false;
  freeCruiseEngaged = false;
  holdBoostActive = false;
  currentSpeedKmh = 0;
  distanceCoveredKm = 0;
  freeSteerRate = 0;
  freeTapImpulseRate = 0;

  const startHeading = calculateBearing(activePath[0], activePath[1]);
  smoothHeading = startHeading;
  vehicleHeading = startHeading;
  currentCameraBearing = startHeading;

  const startCoord = [...activePath[0]];
  updateTripStatus();
  startSimulation(startCoord, startCoord, chosenTimeMode === 'night');
  showAlert(`🚍 Auxiliar: ${isRodoviarioModel ? '12 km' : '3 km'} a partir do início • GPS de curvas ativo`);
});

document.getElementById('btnStartFreeMode').addEventListener('click', async () => {
  currentGameMode = 'free';
  syncModeBodyClass();
  const chosenFreeCategory = 'urbano';
  const modelMeta = getModelMeta(chosenFreeCategory);
  playerBusPrefix = '';
  currentVehicleType = chosenFreeCategory;
  activeLetreiroText = modelMeta.name.slice(0, 22);
  activePresetKey = document.getElementById('selectColorFree').value || 'vermelho';
  const chosenTimeMode = document.getElementById('selectTimeModeFree')?.value || 'day';
  const locationQuery = document.getElementById('inputFreeLocation').value.trim();
  saveUserPreferences({
    colorFree: activePresetKey,
    timeMode: chosenTimeMode,
    freeLocation: locationQuery
  });

  clearAuxiliaryTraffic();
  clearRoadArrows();
  activePath = [];
  document.getElementById('lineBadgeDisplay').textContent = `Modo Livre • ${modelMeta.name}`;

  currentSpeedKmh = CRUISE_TARGET_KMH;
  freeCruiseEngaged = true;
  isAutopilotMoving = false;
  holdBoostActive = false;
  isLineFinished = false;
  distanceCoveredKm = 0;
  cruiseSpeedKmh = CRUISE_TARGET_KMH;
  boostSpeedKmh = FREE_MAX_SPEED_KMH;
  speedMultiplier = 1.0;
  updatePaceButtonUI();
  isTripActive = true;
  vehicleHeading = 0;
  smoothHeading = 0;
  freeSteerRate = 0;
  freeTapImpulseRate = 0;
  currentCameraBearing = 0;
  updateTripStatus();
  startTripTimer();

  let targetCoords = [-43.941879, -19.913783];
  if (locationQuery) {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(locationQuery)}`);
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lon = parseFloat(data[0].lon);
        const lat = parseFloat(data[0].lat);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          targetCoords = [lon, lat];
        }
      }
    } catch (err) {}
  }

  startSimulation(targetCoords, targetCoords, chosenTimeMode === 'night');
  showAlert(chosenTimeMode === 'night' ? '🌙 Modo Livre • Cruzeiro 80 km/h' : '🗺️ Modo Livre • Cruzeiro 80 km/h');
});

function startSimulation(baseCoords, initialRenderCoords, startAtNight = false) {
  setupModal.style.display = 'none';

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
    drawSideMinimap(0);
  }

  busLng = baseCoords[0];
  busLat = baseCoords[1];

  const startRender = initialRenderCoords || baseCoords;
  initMap(startRender);
  applyDayNightTheme(startAtNight, true);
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
  stopTripTimer();
  clearAuxiliaryTraffic();
  clearRoadArrows();
  setCabinView(false);
  applyDayNightTheme(false, true);
  currentGameMode = 'line';
  syncModeBodyClass();
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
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
  vehicleHeading = 0;
  freeSteerRate = 0;
  freeTapImpulseRate = 0;
  distanceCoveredKm = 0;
  speedMultiplier = 1.0;
  updatePaceButtonUI();

  document.getElementById('tripTimerDisplay').textContent = '00:00';
  document.getElementById('miniTimerDisplay').textContent = '00:00';
  document.getElementById('kmCoveredDisplay').textContent = '0.00 km';
  document.getElementById('miniKmDisplay').textContent = '0.00 km';
  document.getElementById('miniSpeedDisplay').textContent = '0';

  hudContainer.style.display = 'none';
  hudContainer.classList.remove('mobile-visible');
  speedBox.style.display = 'none';
  sideMinimapBox.style.display = 'none';
  mobileTopBar.style.display = 'none';
  bottomCockpitBar.style.display = 'none';
  mapBanner.style.display = 'none';
  hideRearIndicator();

  document.getElementById('cardLineMode').style.display = 'none';
  document.getElementById('cardFreeMode').style.display = 'none';
  document.getElementById('cardMainMenu').style.display = 'block';
  setupModal.style.display = 'flex';
}

document.getElementById('btnExitGame').addEventListener('click', exitGame);

function getBusSvg(bodyColor, stripeColor, categoryKey = 'urbano', letreiroText = 'EXECUTIVO') {
  const meta = getModelMeta(categoryKey);
  const isCustomTone = bodyColor && bodyColor.toLowerCase() !== '#ffffff';
  const roofFill = isCustomTone ? bodyColor : '#f4f6f8';
  const roofAccent = stripeColor || '#1e293b';

  const isRodoviario = meta.roofType === 'rodoviario';
  const isMoveOrBrt = meta.roofType === 'move' || meta.roofType === 'millennium';

  const hatchStroke = isRodoviario ? '#94a3b8' : '#b8c0c8';
  const hatchFill = isRodoviario ? '#e2e8f0' : '#f8fafc';

  const extraHatchesSvg = meta.hatchCount >= 2
    ? `
      <rect x="32" y="64" width="14" height="22" rx="2"
            fill="${hatchFill}" stroke="${hatchStroke}" stroke-width="1.1" />
    `
    : '';

  const movePodsSvg = isMoveOrBrt
    ? `
      <rect x="27" y="46" width="8" height="10" rx="1.5" fill="#cbd5e1" stroke="#64748b" stroke-width="0.9" />
      <rect x="43" y="46" width="8" height="10" rx="1.5" fill="#cbd5e1" stroke="#64748b" stroke-width="0.9" />
    `
    : '';

  const svgContent = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 260" width="80" height="260">
      <defs>
        <linearGradient id="busShadowGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(15, 23, 42, 0.42)" />
          <stop offset="100%" stop-color="rgba(15, 23, 42, 0.06)" />
        </linearGradient>
      </defs>

      <path d="M 24,58 L 58,58 L 63,234 C 63,240 58,244 41,244 C 24,244 21,239 21,232 Z" fill="url(#busShadowGrad)" />
      <rect x="20" y="24" width="3" height="176" rx="1.5" fill="${roofAccent}" opacity="0.85" />
      <rect x="55" y="24" width="3" height="176" rx="1.5" fill="${roofAccent}" opacity="0.85" />

      <path d="M 22,26 C 22,18 28,16 39,16 C 50,16 56,18 56,26 L 56,192 C 56,201 50,204 39,204 C 28,204 22,201 22,192 Z"
            fill="${roofFill}" stroke="#334155" stroke-width="1.4" />

      <circle cx="39" cy="28" r="1.3" fill="#475569" opacity="0.7" />
      <rect x="37.5" y="36" width="3" height="3" rx="0.6" fill="#64748b" opacity="0.55" />

      ${movePodsSvg}
      ${extraHatchesSvg}

      <rect x="31" y="102" width="16" height="34" rx="2.2"
            fill="${hatchFill}" stroke="${hatchStroke}" stroke-width="1.3" />
      <rect x="33" y="105" width="12" height="28" rx="1.2"
            fill="none" stroke="#cbd5e1" stroke-width="0.8" />

      <circle cx="48" cy="148" r="1.4" fill="#475569" opacity="0.7" />

      <path d="M 25,168 L 53,168 L 54,193 C 54,197 49,200 39,200 C 29,200 24,197 24,193 Z"
            fill="#1f2933" stroke="#0f172a" stroke-width="1.2" />

      <rect x="28" y="171" width="22" height="7" rx="1" fill="#111827" />
      <line x1="33" y1="171" x2="33" y2="178" stroke="#374151" stroke-width="0.9" />
      <line x1="39" y1="171" x2="39" y2="178" stroke="#374151" stroke-width="0.9" />
      <line x1="45" y1="171" x2="45" y2="178" stroke="#374151" stroke-width="0.9" />

      <rect x="25" y="185" width="28" height="3" rx="1" fill="${roofAccent}" opacity="0.9" />
      <rect x="25" y="191" width="6" height="4.5" rx="1" fill="#dc2626" />
      <rect x="47" y="191" width="6" height="4.5" rx="1" fill="#f8fafc" />
    </svg>
  `;

  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svgContent.trim());
}

function initMap(startCoords) {
  if (map) {
    map.remove();
    map = null;
  }

  const initialBearing = vehicleHeading;

  map = new maplibregl.Map({
    container: 'map',
    antialias: false,
    style: {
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
    },
    center: startCoords,
    zoom: currentZoomLevel,
    pitch: isCabinViewActive ? 45 : 25,
    bearing: initialBearing,
    renderWorldCopies: false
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
    const closest = findClosestPointOnRoute(busLng, busLat);
    updateGuidanceArrowsAndRadius(closest, performance.now());
    lastFrameTime = performance.now();
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    animationFrameId = requestAnimationFrame(gameLoop);
  });
}

// ============================================================
// CARROS AUXILIARES: 3 KM (MUNICIPAL/METROPOLITANO) E 12 KM (RODOVIÁRIA)
// SAÍDA DO PONTO INICIAL, AJUSTE PARA ROTAS CURTAS, ULTRAPASSAGENS E CONTRA-MÃO
// ============================================================

const SUPPORT_CAR_COLORS = [
  { bodyColor: '#1d5fa7', stripeColor: '#e2e8f0' },
  { bodyColor: '#ea580c', stripeColor: '#ffff00' },
  { bodyColor: '#16a34a', stripeColor: '#ffffff' },
  { bodyColor: '#e2e8f0', stripeColor: '#334155' }
];

const MUNICIPAL_METROPOLITAN_INTERVAL_KM = 3.0;
const HIGHWAY_INTERVAL_KM = 12.0;

const OPPOSITE_LANE_OFFSET_METERS = -2.6;
const OVERTAKE_LANE_SHIFT_METERS = 3.2;

const auxTrafficState = {
  sameDirVehicles: [],
  oncomingVehicles: [],
  usedPrefixes: new Set(),
  totalRouteMeters: 0,
  isHighway: false,
  spawnIntervalKm: MUNICIPAL_METROPOLITAN_INTERVAL_KM,
  nextSpawnKm: MUNICIPAL_METROPOLITAN_INTERVAL_KM,
  shortRouteDispatchDelayMs: 22000,
  elapsedActiveMs: 0,
  nextTimeDispatchMs: 22000,
  spawnedSameDirCount: 0,
  spawnedOncomingCount: 0,
  lastToastMessage: '',
  lastCloseAlertTime: 0
};

function computeRouteTotalMeters(pathCoords) {
  if (!Array.isArray(pathCoords) || pathCoords.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < pathCoords.length - 1; i++) {
    total += getMetersBetween(pathCoords[i], pathCoords[i + 1]);
  }
  return total;
}

function configureAuxiliaryTraffic(pathCoords, isHighway = false, mainPrefix = '38185') {
  const intervalKm = isHighway ? HIGHWAY_INTERVAL_KM : MUNICIPAL_METROPOLITAN_INTERVAL_KM;
  const totalMeters = computeRouteTotalMeters(pathCoords);
  const totalKm = totalMeters / 1000;

  // Para rotas curtas (menores que o intervalo de despacho), calcula um atraso proporcional
  // baseado na extensão da rota e velocidade média para liberar o carro auxiliar do início
  const isShortRoute = totalKm > 0 && totalKm < intervalKm;
  const avgSpeedMps = (isHighway ? 88 : 68) / 3.6;
  const computedDelaySec = isShortRoute
    ? Math.max(16, Math.min(40, Math.round((totalMeters / avgSpeedMps) * 0.45)))
    : intervalKm * 1000 / avgSpeedMps;
  const delayMs = computedDelaySec * 1000;

  auxTrafficState.totalRouteMeters = totalMeters;
  auxTrafficState.isHighway = Boolean(isHighway);
  auxTrafficState.spawnIntervalKm = intervalKm;
  auxTrafficState.nextSpawnKm = intervalKm;
  auxTrafficState.shortRouteDispatchDelayMs = delayMs;
  auxTrafficState.elapsedActiveMs = 0;
  auxTrafficState.nextTimeDispatchMs = delayMs;
  auxTrafficState.spawnedSameDirCount = 0;
  auxTrafficState.spawnedOncomingCount = 0;
  auxTrafficState.lastToastMessage = '';
  auxTrafficState.lastCloseAlertTime = 0;
  auxTrafficState.usedPrefixes = new Set([sanitizeBusPrefix(mainPrefix, '38185')]);
}

function clearAuxiliaryTraffic() {
  for (const v of auxTrafficState.sameDirVehicles) {
    if (v.marker) {
      try { v.marker.remove(); } catch (e) {}
    }
  }
  for (const v of auxTrafficState.oncomingVehicles) {
    if (v.marker) {
      try { v.marker.remove(); } catch (e) {}
    }
  }
  auxTrafficState.sameDirVehicles = [];
  auxTrafficState.oncomingVehicles = [];
  auxTrafficState.usedPrefixes = new Set([sanitizeBusPrefix(playerBusPrefix, '38185')]);
  auxTrafficState.elapsedActiveMs = 0;
  auxTrafficState.spawnedSameDirCount = 0;
  auxTrafficState.spawnedOncomingCount = 0;
  auxTrafficState.lastToastMessage = '';
  auxTrafficState.lastCloseAlertTime = 0;
  hideRearIndicator();
}

function advanceAlongReversedPath(stateObj, distanceMeters) {
  let remDist = Math.max(0, distanceMeters);
  while (remDist > 0 && stateObj.segIndex > 0) {
    const pCurr = activePath[stateObj.segIndex];
    const pPrev = activePath[stateObj.segIndex - 1];
    if (stateObj.segLength <= 0) {
      stateObj.segLength = getMetersBetween(pCurr, pPrev);
    }
    if (stateObj.segLength <= 0.1) {
      stateObj.segIndex--;
      stateObj.segProgress = 0;
      stateObj.segLength = stateObj.segIndex > 0
        ? getMetersBetween(activePath[stateObj.segIndex], activePath[stateObj.segIndex - 1])
        : 0;
      continue;
    }

    const leftInSeg = stateObj.segLength - stateObj.segProgress;
    if (remDist < leftInSeg) {
      stateObj.segProgress += remDist;
      remDist = 0;
      const ratio = stateObj.segProgress / stateObj.segLength;
      stateObj.lng = pCurr[0] + (pPrev[0] - pCurr[0]) * ratio;
      stateObj.lat = pCurr[1] + (pPrev[1] - pCurr[1]) * ratio;
      stateObj.heading = calculateBearing(pCurr, pPrev);
    } else {
      remDist -= leftInSeg;
      stateObj.segIndex--;
      stateObj.segProgress = 0;
      if (stateObj.segIndex <= 0) {
        stateObj.segIndex = 1;
        stateObj.segLength = Math.max(0.1, getMetersBetween(activePath[1], activePath[0]));
        stateObj.segProgress = stateObj.segLength;
        stateObj.lng = activePath[0][0];
        stateObj.lat = activePath[0][1];
        stateObj.heading = calculateBearing(activePath[1], activePath[0]);
        stateObj.finished = true;
        break;
      } else {
        const nextCurr = activePath[stateObj.segIndex];
        const nextPrev = activePath[stateObj.segIndex - 1];
        stateObj.segLength = getMetersBetween(nextCurr, nextPrev);
        stateObj.lng = nextCurr[0];
        stateObj.lat = nextCurr[1];
        stateObj.heading = calculateBearing(nextCurr, nextPrev);
      }
    }
  }
}

// Sempre sai do ponto inicial da rota (activePath[0]) para avançar e alcançar/ultrapassar o titular
function spawnSameDirAuxiliaryCar(seqNum) {
  if (!map || !Array.isArray(activePath) || activePath.length < 2) return null;
  const p0 = activePath[0];
  const p1 = activePath[1];
  const initialHeading = calculateBearing(p0, p1);
  const prefixCode = generateSupportPrefix(playerBusPrefix, auxTrafficState.usedPrefixes);
  const palette = SUPPORT_CAR_COLORS[(seqNum - 1) % SUPPORT_CAR_COLORS.length];
  const modelKey = auxTrafficState.isHighway ? 'rodoviario' : currentVehicleType;

  // Alterna auxiliar mais rápido (para ultrapassar o titular) e mais lento (para ser ultrapassado)
  const isFasterOvertaker = seqNum % 2 === 1;
  const baseSpeedKmh = auxTrafficState.isHighway
    ? (isFasterOvertaker ? 124 : 66)
    : (isFasterOvertaker ? 102 : 54);

  const pos = applyRightLaneOffset(p0[0], p0[1], initialHeading, 0.85);
  const wrapEl = createBusMarkerElement(
    palette.bodyColor,
    palette.stripeColor,
    modelKey,
    activeLetreiroText,
    prefixCode,
    '0.98'
  );

  const marker = new maplibregl.Marker({
    element: wrapEl,
    anchor: 'center',
    rotationAlignment: 'map',
    pitchAlignment: 'map'
  })
    .setLngLat(pos)
    .setRotation(initialHeading)
    .addTo(map);

  return {
    id: `same-${seqNum}`,
    prefix: prefixCode,
    lng: p0[0],
    lat: p0[1],
    segIndex: 0,
    segProgress: 0,
    segLength: getMetersBetween(p0, p1),
    heading: initialHeading,
    smoothHeading: initialHeading,
    baseSpeedKmh,
    speedKmh: baseSpeedKmh,
    lateralShift: 0,
    finished: false,
    marker
  };
}

function spawnOncomingAuxiliaryCar(seqNum) {
  if (!map || !Array.isArray(activePath) || activePath.length < 2) return null;
  const lastIdx = activePath.length - 1;
  const pEnd = activePath[lastIdx];
  const pPrev = activePath[lastIdx - 1];
  const initialHeading = calculateBearing(pEnd, pPrev);
  const prefixCode = generateSupportPrefix(playerBusPrefix, auxTrafficState.usedPrefixes);
  const palette = SUPPORT_CAR_COLORS[(seqNum + 1) % SUPPORT_CAR_COLORS.length];
  const modelKey = auxTrafficState.isHighway ? 'rodoviario' : currentVehicleType;

  // Deslocamento lateral na direção do sentido contrário (-2.6 m) posiciona na outra via
  const pos = applyRightLaneOffset(pEnd[0], pEnd[1], initialHeading, OPPOSITE_LANE_OFFSET_METERS);
  const wrapEl = createBusMarkerElement(
    palette.bodyColor,
    palette.stripeColor,
    modelKey,
    activeLetreiroText,
    prefixCode,
    '0.96'
  );

  const marker = new maplibregl.Marker({
    element: wrapEl,
    anchor: 'center',
    rotationAlignment: 'map',
    pitchAlignment: 'map'
  })
    .setLngLat(pos)
    .setRotation(initialHeading)
    .addTo(map);

  return {
    id: `opp-${seqNum}`,
    prefix: prefixCode,
    lng: pEnd[0],
    lat: pEnd[1],
    segIndex: lastIdx,
    segProgress: 0,
    segLength: getMetersBetween(pEnd, pPrev),
    heading: initialHeading,
    smoothHeading: initialHeading,
    speedKmh: auxTrafficState.isHighway ? 94 : 68,
    finished: false,
    marker
  };
}

function dispatchAuxiliaryPair(reasonLabel) {
  const activeSame = auxTrafficState.sameDirVehicles.filter(v => !v.finished).length;
  if (activeSame < 4) {
    auxTrafficState.spawnedSameDirCount++;
    const sameCar = spawnSameDirAuxiliaryCar(auxTrafficState.spawnedSameDirCount);
    if (sameCar) auxTrafficState.sameDirVehicles.push(sameCar);
  }

  const activeOpp = auxTrafficState.oncomingVehicles.filter(v => !v.finished).length;
  if (activeOpp < 3) {
    auxTrafficState.spawnedOncomingCount++;
    const oppCar = spawnOncomingAuxiliaryCar(auxTrafficState.spawnedOncomingCount);
    if (oppCar) auxTrafficState.oncomingVehicles.push(oppCar);
  }

  const msg = `🚌 Carro auxiliar (${reasonLabel}) saiu do início • Ultrapassagens ativas`;
  if (auxTrafficState.lastToastMessage !== msg) {
    auxTrafficState.lastToastMessage = msg;
    showAlert(msg);
  }
}

function maybeSpawnAuxiliaryCars(deltaTime) {
  if (currentGameMode !== 'line' || !Array.isArray(activePath) || activePath.length < 2 || isLineFinished) return;
  if (!isTripActive && Math.abs(currentSpeedKmh) < 0.2) return;

  auxTrafficState.elapsedActiveMs += deltaTime * 1000 * speedMultiplier;

  const kmIntervalLabel = auxTrafficState.isHighway ? '12 km' : '3 km';
  if (distanceCoveredKm >= auxTrafficState.nextSpawnKm) {
    auxTrafficState.nextSpawnKm += auxTrafficState.spawnIntervalKm;
    auxTrafficState.nextTimeDispatchMs = auxTrafficState.elapsedActiveMs + auxTrafficState.shortRouteDispatchDelayMs;
    dispatchAuxiliaryPair(kmIntervalLabel);
    return;
  }

  // Para linhas curtas em que ainda não atingiu 3 km / 12 km, libera após tempo proporcional da rota
  if (auxTrafficState.elapsedActiveMs >= auxTrafficState.nextTimeDispatchMs) {
    auxTrafficState.nextTimeDispatchMs += auxTrafficState.shortRouteDispatchDelayMs;
    const secLabel = `${Math.round(auxTrafficState.shortRouteDispatchDelayMs / 1000)}s rota curta`;
    dispatchAuxiliaryPair(secLabel);
  }
}

function getRelativeBearingArrow(fromCoord, toCoord, referenceHeadingDeg) {
  const bearingToTarget = calculateBearing(fromCoord, toCoord);
  let relAngle = normalizeSignedAngle(bearingToTarget - referenceHeadingDeg);
  if (relAngle < -155 || relAngle > 155) return '⬇';
  if (relAngle < 0) return '↙';
  return '↘';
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

function updateAuxiliaryTraffic(deltaTime, closestRouteInfo, frameNow = performance.now()) {
  if (currentGameMode !== 'line' || !map || !Array.isArray(activePath) || activePath.length < 2) {
    hideRearIndicator();
    return;
  }

  maybeSpawnAuxiliaryCars(deltaTime);

  const playerRouteMeters = closestRouteInfo ? closestRouteInfo.routeProgressMeters : 0;
  const trailingCandidates = [];

  for (const v of auxTrafficState.sameDirVehicles) {
    if (v.finished || !v.marker) continue;

    const vRouteMeters = getRouteProgressMeters(v.segIndex, v.segProgress);
    const deltaAlongMeters = vRouteMeters - playerRouteMeters;
    const absDeltaMeters = Math.abs(deltaAlongMeters);
    const directDist = getMetersBetween([v.lng, v.lat], [busLng, busLat]);

    let desiredSpeed = v.baseSpeedKmh;
    let desiredLateral = 0;

    if (absDeltaMeters < 65) {
      // Desvio lateral suave para permitir ultrapassagens limpas em ambos os sentidos
      desiredLateral = deltaAlongMeters >= 0 ? OVERTAKE_LANE_SHIFT_METERS : -OVERTAKE_LANE_SHIFT_METERS;
      if (deltaAlongMeters > 0 && v.baseSpeedKmh < currentSpeedKmh + 8) {
        desiredSpeed = Math.max(42, Math.min(v.baseSpeedKmh, currentSpeedKmh * 0.78));
      } else if (deltaAlongMeters < 0 && v.baseSpeedKmh > currentSpeedKmh - 6) {
        desiredSpeed = Math.max(v.baseSpeedKmh, currentSpeedKmh + 22);
      }
    }

    if (v.speedKmh < desiredSpeed) {
      v.speedKmh = Math.min(desiredSpeed, v.speedKmh + 40 * deltaTime);
    } else if (v.speedKmh > desiredSpeed) {
      v.speedKmh = Math.max(desiredSpeed, v.speedKmh - 36 * deltaTime);
    }

    v.lateralShift += (desiredLateral - v.lateralShift) * Math.min(1, 6.0 * deltaTime);

    const speedMps = (v.speedKmh / 3.6) * speedMultiplier;
    advanceAlongActivePath(v, speedMps * deltaTime);

    if (v.finished) {
      try { v.marker.remove(); } catch (e) {}
      v.marker = null;
      continue;
    }

    v.smoothHeading = lerpHeading(v.smoothHeading, v.heading, Math.min(1, 16.0 * deltaTime));
    const renderPos = applyRightLaneOffset(v.lng, v.lat, v.smoothHeading, v.lateralShift);
    v.marker.setLngLat(renderPos);
    v.marker.setRotation(v.smoothHeading);

    if (deltaAlongMeters < -8 && directDist <= 1200) {
      trailingCandidates.push({
        prefix: v.prefix,
        tag: v.baseSpeedKmh > currentSpeedKmh ? 'ultrapassando' : 'na rota',
        distMeters: directDist,
        arrow: getRelativeBearingArrow([busLng, busLat], [v.lng, v.lat], smoothHeading)
      });

      if (directDist <= 90 && (frameNow - auxTrafficState.lastCloseAlertTime > 8500)) {
        auxTrafficState.lastCloseAlertTime = frameNow;
        showAlert(`🚌 Carro auxiliar ${v.prefix} próximo para ultrapassagem`);
      }
    }
  }

  for (const opp of auxTrafficState.oncomingVehicles) {
    if (opp.finished || !opp.marker) continue;

    const speedMps = (opp.speedKmh / 3.6) * speedMultiplier;
    advanceAlongReversedPath(opp, speedMps * deltaTime);

    if (opp.finished) {
      try { opp.marker.remove(); } catch (e) {}
      opp.marker = null;
      continue;
    }

    opp.smoothHeading = lerpHeading(opp.smoothHeading, opp.heading, Math.min(1, 16.0 * deltaTime));
    const oppositeLanePos = applyRightLaneOffset(opp.lng, opp.lat, opp.smoothHeading, OPPOSITE_LANE_OFFSET_METERS);
    opp.marker.setLngLat(oppositeLanePos);
    opp.marker.setRotation(opp.smoothHeading);
  }

  auxTrafficState.sameDirVehicles = auxTrafficState.sameDirVehicles.filter(v => !v.finished && v.marker);
  auxTrafficState.oncomingVehicles = auxTrafficState.oncomingVehicles.filter(v => !v.finished && v.marker);
  updateRearDirectionalIndicator(trailingCandidates);
}

function drawSideMinimap(distToRouteMeters) {
  const canvas = document.getElementById('sideMinimapCanvas');
  const currentBusEl = document.getElementById('radarCurrentBusVal');
  const badgeEl = document.getElementById('minimapNextBadge');
  const infoEl = document.getElementById('minimapNextInfo');
  if (!canvas || !badgeEl || !infoEl) return;

  if (currentBusEl) {
    currentBusEl.textContent = playerBusPrefix || '---';
  }

  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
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
  const radarRadiusMeters = Math.max(240, distToRouteMeters * 1.4);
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

  ctx.strokeStyle = isOutOfRouteRadius ? '#ef4444' : '#38bdf8';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  let started = false;
  const startIdx = Math.max(0, currentSegIndex - 30);
  const endIdx = Math.min(activePath.length - 1, currentSegIndex + 40);
  for (let i = startIdx; i <= endIdx; i++) {
    const [px, py] = toRadarXY(activePath[i][0], activePath[i][1]);
    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();

  for (const v of auxTrafficState.sameDirVehicles) {
    if (v.finished) continue;
    const [vx, vy] = toRadarXY(v.lng, v.lat);
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(Math.max(6, Math.min(w - 6, vx)), Math.max(6, Math.min(h - 6, vy)), 3.6, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const opp of auxTrafficState.oncomingVehicles) {
    if (opp.finished) continue;
    const [ox, oy] = toRadarXY(opp.lng, opp.lat);
    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.arc(Math.max(6, Math.min(w - 6, ox)), Math.max(6, Math.min(h - 6, oy)), 3.6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = isOutOfRouteRadius ? '#fbbf24' : '#10b981';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 4.8, 0, Math.PI * 2);
  ctx.fill();

  const safeDist = Number.isFinite(distToRouteMeters) ? distToRouteMeters : 0;
  badgeEl.textContent = safeDist >= 1000
    ? `${(safeDist / 1000).toFixed(2)} km`
    : `${Math.round(safeDist)} m`;
  infoEl.textContent = isOutOfRouteRadius
    ? `FORA DO RAIO (${ROUTE_CORRIDOR_RADIUS_METERS}m)`
    : `Dentro do raio (${ROUTE_CORRIDOR_RADIUS_METERS}m)`;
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
  freeCruiseEngaged = true;
  updateTripStatus();
}

let lastFrameTime = performance.now();

function gameLoop(now) {
  if (!map) return;

  const deltaTime = Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;

  const prev = [busLng, busLat];

  if (keysPressed.Up) {
    if (!isTripActive && currentGameMode === 'line') {
      isTripActive = true;
      startTripTimer();
    }
    mapBanner.style.display = 'none';
    isAutopilotMoving = true;
    holdBoostActive = true;
    freeCruiseEngaged = true;
    updateTripStatus();
  } else {
    holdBoostActive = false;
  }

  const maxForwardSpeed = currentGameMode === 'line' ? boostSpeedKmh : FREE_MAX_SPEED_KMH;

  if (keysPressed.Up) {
    freeCruiseEngaged = true;
    if (currentSpeedKmh < 0) {
      currentSpeedKmh = Math.min(currentSpeedKmh + 85 * deltaTime, CRUISE_TARGET_KMH);
    } else if (currentSpeedKmh < CRUISE_TARGET_KMH) {
      currentSpeedKmh = Math.min(CRUISE_TARGET_KMH, currentSpeedKmh + 65 * deltaTime);
    } else {
      currentSpeedKmh = Math.min(maxForwardSpeed, currentSpeedKmh + 34 * deltaTime);
    }
  } else if (keysPressed.Down) {
    freeCruiseEngaged = false;
    if (currentSpeedKmh > 0) {
      currentSpeedKmh = Math.max(currentSpeedKmh - 85 * deltaTime, 0);
    } else {
      currentSpeedKmh = Math.max(currentSpeedKmh - 32 * deltaTime, MAX_REVERSE_SPEED_KMH);
    }
  } else if (freeCruiseEngaged && (currentGameMode === 'free' || isTripActive)) {
    if (currentSpeedKmh < CRUISE_TARGET_KMH) {
      currentSpeedKmh = Math.min(CRUISE_TARGET_KMH, currentSpeedKmh + 48 * deltaTime);
    } else if (currentSpeedKmh > CRUISE_TARGET_KMH) {
      currentSpeedKmh = Math.max(CRUISE_TARGET_KMH, currentSpeedKmh - 34 * deltaTime);
    }
  } else {
    if (currentSpeedKmh > 0) {
      currentSpeedKmh = Math.max(currentSpeedKmh - 26 * deltaTime, 0);
    } else if (currentSpeedKmh < 0) {
      currentSpeedKmh = Math.min(currentSpeedKmh + 26 * deltaTime, 0);
    }
  }

  const absSpeed = Math.abs(currentSpeedKmh);
  const steerHold = (keysPressed.Right ? 1 : 0) - (keysPressed.Left ? 1 : 0);

  freeTapImpulseRate *= Math.pow(0.002, deltaTime);
  if (Math.abs(freeTapImpulseRate) < 1.0) freeTapImpulseRate = 0;

  const rawTargetRate = steerHold * 58 + freeTapImpulseRate;
  const steerResponsiveness = steerHold !== 0 ? 28.0 : 34.0;
  freeSteerRate += (rawTargetRate - freeSteerRate) * Math.min(1, steerResponsiveness * deltaTime);
  if (steerHold === 0 && Math.abs(freeTapImpulseRate) === 0 && Math.abs(freeSteerRate) < 0.8) {
    freeSteerRate = 0;
  }

  if (absSpeed > 0.05 && (currentGameMode === 'free' || (isTripActive && !isLineFinished))) {
    const reverseDirFactor = currentSpeedKmh < -0.5 ? -1 : 1;
    vehicleHeading = (vehicleHeading + freeSteerRate * reverseDirFactor * deltaTime + 360) % 360;

    if (currentGameMode === 'line' && Array.isArray(activePath) && activePath.length >= 2) {
      const closest = findClosestPointOnRoute(busLng, busLat);
      if (closest.distanceMeters > ROUTE_CORRIDOR_RADIUS_METERS * 0.72) {
        const bearingToRoute = calculateBearing([busLng, busLat], closest.coord);
        const excessRatio = Math.min(
          1.4,
          (closest.distanceMeters - ROUTE_CORRIDOR_RADIUS_METERS * 0.72) /
            Math.max(15, ROUTE_CORRIDOR_RADIUS_METERS * 0.45)
        );
        const pullFactor = Math.min(0.65, 2.6 * excessRatio * deltaTime);
        vehicleHeading = lerpHeading(vehicleHeading, bearingToRoute, pullFactor);
      }
    }

    const speedMps = (currentSpeedKmh / 3.6) * speedMultiplier;
    const metersToMove = speedMps * deltaTime;
    const metersPerDegreeLat = 111320;
    const cosLat = Math.max(0.1, Math.cos(busLat * (Math.PI / 180)));
    const metersPerDegreeLng = 111320 * cosLat;

    const rad = (vehicleHeading * Math.PI) / 180;
    busLng += (metersToMove * Math.sin(rad)) / metersPerDegreeLng;
    busLat += (metersToMove * Math.cos(rad)) / metersPerDegreeLat;

    if (currentGameMode === 'line' && Array.isArray(activePath) && activePath.length >= 2) {
      const postClosest = findClosestPointOnRoute(busLng, busLat);
      const hardLimitMeters = ROUTE_CORRIDOR_RADIUS_METERS * 1.45;
      if (postClosest.distanceMeters > hardLimitMeters) {
        const toBusBearing = calculateBearing(postClosest.coord, [busLng, busLat]);
        const clampedPos = applyRightLaneOffset(
          postClosest.coord[0],
          postClosest.coord[1],
          (toBusBearing - 90 + 360) % 360,
          hardLimitMeters
        );
        busLng = clampedPos[0];
        busLat = clampedPos[1];
      }
    }
  }

  smoothHeading = lerpHeading(smoothHeading, vehicleHeading, 22.0 * deltaTime);

  const distStep = getMetersBetween(prev, [busLng, busLat]) / 1000;
  if (!isNaN(distStep)) {
    distanceCoveredKm += distStep;
  }

  const currentClosest = findClosestPointOnRoute(busLng, busLat);
  updateGuidanceArrowsAndRadius(currentClosest, now);
  updateAuxiliaryTraffic(deltaTime, currentClosest, now);

  const distFormatted = `${distanceCoveredKm.toFixed(2)} km`;
  const isReversing = currentSpeedKmh < -0.5;
  const speedRounded = Math.round(Math.abs(currentSpeedKmh));
  const speedDisplay = isReversing ? `R ${speedRounded}` : `${speedRounded}`;

  document.getElementById('kmCoveredDisplay').textContent = distFormatted;
  document.getElementById('miniKmDisplay').textContent = distFormatted;
  document.getElementById('speedValue').textContent = speedDisplay;
  document.getElementById('miniSpeedDisplay').textContent = speedDisplay;

  currentCameraBearing = lerpHeading(currentCameraBearing, smoothHeading, 14.0 * deltaTime);

  if (currentGameMode === 'line') {
    drawSideMinimap(currentClosest.distanceMeters);
  }

  const currentCoords = [busLng, busLat];
  if (busMarker) {
    busMarker.setLngLat(currentCoords);
    busMarker.setRotation(smoothHeading);
  }

  map.jumpTo({
    center: currentCoords,
    bearing: currentCameraBearing,
    pitch: isCabinViewActive ? 45 : 25,
    zoom: isCabinViewActive ? Math.max(currentZoomLevel, 19.35) : currentZoomLevel
  });

  if (!isLineFinished) {
    animationFrameId = requestAnimationFrame(gameLoop);
  }
}

document.getElementById('btnZoomNear').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  currentZoomLevel = ZOOM_NEAR_LEVEL;
  document.getElementById('btnZoomNear').classList.add('active');
  document.getElementById('btnZoomFar').classList.remove('active');
});

document.getElementById('btnZoomFar').addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  currentZoomLevel = ZOOM_FAR_LEVEL;
  document.getElementById('btnZoomFar').classList.add('active');
  document.getElementById('btnZoomNear').classList.remove('active');
});

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'KeyW'].includes(e.code)) {
    if (!keysPressed.Up) {
      handleAccelerate();
    }
    keysPressed.Up = true;
    document.getElementById('btnDpadUp')?.classList.add('pressed');
  }
  if (['ArrowDown', 'KeyS'].includes(e.code)) {
    keysPressed.Down = true;
    document.getElementById('btnDpadDown')?.classList.add('pressed');
  }
  if (['ArrowLeft', 'KeyA'].includes(e.code)) {
    if (!keysPressed.Left) triggerFreeTapSteer(-1);
    keysPressed.Left = true;
    document.getElementById('btnDpadLeft')?.classList.add('pressed');
  }
  if (['ArrowRight', 'KeyD'].includes(e.code)) {
    if (!keysPressed.Right) triggerFreeTapSteer(1);
    keysPressed.Right = true;
    document.getElementById('btnDpadRight')?.classList.add('pressed');
  }
});

window.addEventListener('keyup', (e) => {
  if (['ArrowUp', 'KeyW'].includes(e.code)) {
    keysPressed.Up = false;
    document.getElementById('btnDpadUp')?.classList.remove('pressed');
  }
  if (['ArrowDown', 'KeyS'].includes(e.code)) {
    keysPressed.Down = false;
    document.getElementById('btnDpadDown')?.classList.remove('pressed');
  }
  if (['ArrowLeft', 'KeyA'].includes(e.code)) {
    keysPressed.Left = false;
    document.getElementById('btnDpadLeft')?.classList.remove('pressed');
  }
  if (['ArrowRight', 'KeyD'].includes(e.code)) {
    keysPressed.Right = false;
    document.getElementById('btnDpadRight')?.classList.remove('pressed');
  }
});
