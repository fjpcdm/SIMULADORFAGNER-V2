(function () {
  const OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving";

  const TRADUCAO_MANOBRA = {
    depart: "Siga em frente na",
    arrive: "Chegada ao destino em",
    turn: "Vire",
    "new name": "Continue na",
    merge: "Entre na",
    "on ramp": "Acesse a alça para",
    "off ramp": "Saia pela alça para",
    fork: "Mantenha-se",
    "end of road": "No fim da via, vire",
    continue: "Continue",
    roundabout: "Na rotatória, pegue a saída",
    rotary: "Na rotatória, pegue a saída",
    "roundabout turn": "Na rotatória, vire",
    notification: "Atenção na"
  };

  const TRADUCAO_DIRECAO = {
    left: "à esquerda",
    right: "à direita",
    "slight left": "leve à esquerda",
    "slight right": "leve à direita",
    "sharp left": "acentuada à esquerda",
    "sharp right": "acentuada à direita",
    straight: "em frente",
    uturn: "faça o retorno"
  };

  function distanciaMetros(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function normalizarPonto(p) {
    if (!p) return null;
    if (Array.isArray(p) && p.length >= 2) {
      const [a, b] = p;
      if (Math.abs(a) < 30 && Math.abs(b) > 30) {
        return { lat: Number(a), lon: Number(b) };
      }
      return { lat: Number(b), lon: Number(a) };
    }
    if (typeof p === "object") {
      const lat = p.lat ?? p.latitude;
      const lon = p.lon ?? p.lng ?? p.longitude;
      if (lat !== undefined && lon !== undefined) {
        return { lat: Number(lat), lon: Number(lon) };
      }
    }
    return null;
  }

  function extrairPontosLinha(linha) {
    const bruto =
      linha?.pontos ||
      linha?.waypoints ||
      linha?.coords ||
      linha?.coordenadas ||
      linha?.rota ||
      [];
    return bruto.map(normalizarPonto).filter(Boolean);
  }

  function formatarOrientacao(step) {
    const tipo = step?.maneuver?.type || "continue";
    const mod = step?.maneuver?.modifier || "";
    const via = step?.name ? ` ${step.name}` : "";
    const base = TRADUCAO_MANOBRA[tipo] || "Siga";
    const dir = TRADUCAO_DIRECAO[mod] ? ` ${TRADUCAO_DIRECAO[mod]}` : "";

    if (tipo === "roundabout" || tipo === "rotary") {
      const saida = step?.maneuver?.exit ? ` ${step.maneuver.exit}` : "";
      return `${base}${saida}${via ? ` em${via}` : ""}`.trim();
    }
    return `${base}${dir}${via}`.trim();
  }

  class RotaGuiadaBH {
    constructor() {
      this.rotaAtiva = null;
      this.indicePasso = 0;
      this.hudEl = null;
      this.onRotaPronta = null;
    }

    listarLinhasBH() {
      const db = window.linesDatabase;
      if (!db) return [];

      const entradas = Array.isArray(db)
        ? db.map((item, idx) => [item.id ?? item.codigo ?? idx, item])
        : Object.entries(db);

      return entradas
        .map(([id, dados]) => ({ id, ...dados }))
        .filter((linha) => {
          const texto = JSON.stringify(linha).toLowerCase();
          return (
            linha.cidade?.toLowerCase().includes("belo horizonte") ||
            linha.regiao?.toLowerCase().includes("bh") ||
            texto.includes("belo horizonte") ||
            texto.includes("bhtrans") ||
            texto.includes("move")
          );
        });
    }

    async tracarLinha(linha) {
      const pontos = extrairPontosLinha(linha);
      if (pontos.length < 2) {
        throw new Error("A linha selecionada precisa ter pelo menos 2 pontos válidos.");
      }

      const coordsParam = pontos.map((p) => `${p.lon},${p.lat}`).join(";");
      const url = `${OSRM_BASE_URL}/${coordsParam}?overview=full&geometries=geojson&steps=true`;

      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`Falha ao consultar API de rotas (HTTP ${resp.status}).`);
      }

      const data = await resp.json();
      const route = data?.routes?.[0];
      if (!route) {
        throw new Error("Nenhuma rota retornada pela API para os pontos informados.");
      }

      const passos = (route.legs || []).flatMap((leg) => leg.steps || []);
      this.rotaAtiva = {
        linhaId: linha.id ?? linha.codigo ?? "linha-bh",
        nome: linha.nome || linha.titulo || `Linha ${linha.id ?? ""}`,
        distanciaTotalM: route.distance,
        duracaoEstimadaS: route.duration,
        geometria: route.geometry?.coordinates?.map(([lon, lat]) => ({ lat, lon })) || [],
        passos: passos.map((s) => ({
          instrucao: formatarOrientacao(s),
          distanciaM: s.distance,
          via: s.name || "",
          local: s.maneuver?.location
            ? { lon: s.maneuver.location[0], lat: s.maneuver.location[1] }
            : null
        }))
      };

      this.indicePasso = 0;
      this._garantirHUD();
      this._atualizarHUD(null);

      if (typeof this.onRotaPronta === "function") {
        this.onRotaPronta(this.rotaAtiva);
      }

      return this.rotaAtiva;
    }

    atualizarPosicaoVeiculo(lat, lon) {
      if (!this.rotaAtiva || !this.rotaAtiva.passos.length) return;

      const passoAtual = this.rotaAtiva.passos[this.indicePasso];
      if (!passoAtual) return;

      let distAteManobra = null;
      if (passoAtual.local) {
        distAteManobra = distanciaMetros(lat, lon, passoAtual.local.lat, passoAtual.local.lon);

        if (distAteManobra <= 25 && this.indicePasso < this.rotaAtiva.passos.length - 1) {
          this.indicePasso += 1;
          return this.atualizarPosicaoVeiculo(lat, lon);
        }
      }

      this._atualizarHUD(distAteManobra);
    }

    limparRota() {
      this.rotaAtiva = null;
      this.indicePasso = 0;
      if (this.hudEl) {
        this.hudEl.remove();
        this.hudEl = null;
      }
    }

    _garantirHUD() {
      if (this.hudEl) return;
      const el = document.createElement("div");
      el.id = "hud-rota-guiada-bh";
      el.style.cssText = [
        "position:fixed",
        "top:16px",
        "right:16px",
        "z-index:9999",
        "background:rgba(15,23,42,0.92)",
        "color:#f8fafc",
        "padding:14px 16px",
        "border-radius:10px",
        "font-family:system-ui,sans-serif",
        "max-width:320px",
        "box-shadow:0 8px 24px rgba(0,0,0,0.35)",
        "border:1px solid rgba(255,255,255,0.12)"
      ].join(";");
      document.body.appendChild(el);
      this.hudEl = el;
    }

    _atualizarHUD(distAteManobra) {
      if (!this.hudEl || !this.rotaAtiva) return;
      const passo = this.rotaAtiva.passos[this.indicePasso];
      const proximo = this.rotaAtiva.passos[this.indicePasso + 1];
      const distTexto =
        typeof distAteManobra === "number"
          ? distAteManobra >= 1000
            ? `${(distAteManobra / 1000).toFixed(1)} km`
            : `${Math.round(distAteManobra)} m`
          : `${Math.round(passo?.distanciaM || 0)} m`;

      this.hudEl.innerHTML = `
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#38bdf8;margin-bottom:4px;">
          Guiagem Manual • ${this.rotaAtiva.nome}
        </div>
        <div style="font-size:16px;font-weight:700;line-height:1.3;margin-bottom:6px;">
          ${passo ? passo.instrucao : "Rota concluída"}
        </div>
        <div style="font-size:13px;color:#cbd5e1;margin-bottom:${proximo ? "8px" : "0"};">
          Distância até o ponto: <strong>${distTexto}</strong>
        </div>
        ${
          proximo
            ? `<div style="font-size:12px;color:#94a3b8;border-top:1px solid rgba(255,255,255,0.1);padding-top:6px;">
                 A seguir: ${proximo.instrucao}
               </div>`
            : ""
        }
      `;
    }
  }

  window.RotaGuiadaBH = new RotaGuiadaBH();
})();
