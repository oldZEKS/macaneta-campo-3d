import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const STORAGE_KEY = 'macaneta_3d_campo_v1';
const CLIENT_ID_KEY = 'macaneta_client_id_v1';
const SYNC_SHARD_KEY = 'macaneta_own_shard_v1';
const SYNC_MIGRATION_KEY = 'macaneta_supa_migrated_v1';

// ---------------------------------------------------------------------------
// Estado global da aplicação
// ---------------------------------------------------------------------------
const state = {
  teamFilter: 'ALL',       // 'ALL' | 'A' | 'B'
  routeDrawerTeam: 'A',    // 'A' | 'B' (quando Equipa = ALL)
  mode: 'inspect',         // 'inspect' | 'brush' | 'urbanPoint' | 'addBuilding' | 'radius'
  colorMode: 'progress',   // progress | use | typology | floors | exclusion | coast100 | albergo | team
  theme: 'light',
  selectedIdx: null,
  selectedCustomId: null,
  drawerTab: null,         // 'building' | 'brush' | 'urbanPoint' | 'routes' | 'surveys' | 'metrics'
  activeBrushKey: 'hab_conv',
  pendingPointPos: null,   // { x, y, z, lat, lon }
  radiusCenter: null,      // { x, y, z }
  undoStack: [],
  // Sincronização em tempo real + fila offline por dispositivo
  clientId: '',
  syncDirty: false,
  syncVersion: 0,
  syncStatus: 'idle',      // 'idle' | 'syncing' | 'synced' | 'offline' | 'error'
  lastSyncAt: null,
  shardCount: 0,
  ownShard: {
    buildings: {},
    customBuildings: {},
    urbanPoints: [],
    surveys: [],
    doneStops: {},
  },
  // GPS vivo (Android + iOS)
  gpsActive: false,
  gpsWatchId: null,
  gpsHeading: null,
  lastGps: null,           // { lat, lon, acc, x, z, inBounds }
  // Dados carregados
  meta: null,
  buildings: [],
  landmarks: [],
  routes: null,
  wetlands: [],
  // Dados persistidos de campo (visão fundida de todos os dispositivos)
  surveyData: {
    buildings: {},         // idx -> { ...campos, updatedAt, team }
    customBuildings: {},   // cid -> { id, label, cx, cy, cz, lat, lon, widthM, lengthM, rotDeg, footprintM2, team, ...campos, updatedAt }
    urbanPoints: [],       // [{ id, category, widthM, surface, shade, conflict, notes, x, y, z, lat, lon, team, createdAt }]
    surveys: [],           // [{ id, profile, answers, notes, x, y, z, lat, lon, team, createdAt }]
    doneStops: {},         // stopId -> { done, updatedAt } | boolean
  },
};

function normalizeStopEntry(val) {
  if (val && typeof val === 'object' && 'done' in val) {
    return {
      done: Boolean(val.done),
      updatedAt: String(val.updatedAt || '1970-01-01T00:00:00.000Z'),
    };
  }
  return {
    done: Boolean(val),
    updatedAt: '1970-01-01T00:00:00.000Z',
  };
}

function isStopDone(stopId) {
  const val = state.surveyData.doneStops[stopId];
  return Boolean(val && typeof val === 'object' ? val.done : val);
}

// ---------------------------------------------------------------------------
// Presets para Modo Pincel Rápido
// ---------------------------------------------------------------------------
const BRUSH_PRESETS = {
  hab_trad: {
    label: 'Hab. Tradicional · R/C · Caniço · Aberto',
    patch: {
      uso: 'Habitacional',
      pisos: 1,
      paredes: 'Caniço/Estacas',
      cobertura: 'Macuti/Palha',
      estado: 'Razoável',
      implantacao: 'Quintal (Lwanhe)',
      vedacao: 'Cerca Viva/Estacas',
      permeabilidade: 'Total',
      titularidade: 'Família/Costumeiro',
    },
  },
  hab_conv: {
    label: 'Hab. Convencional · R/C · Bloco · Quintal',
    patch: {
      uso: 'Habitacional',
      pisos: 1,
      paredes: 'Bloco Rebocado',
      cobertura: 'Zinco/IBR',
      estado: 'Bom',
      implantacao: 'Quintal (Lwanhe)',
      vedacao: 'Aberto',
      permeabilidade: 'Total',
      titularidade: 'Família/Costumeiro',
    },
  },
  lodge_enclave: {
    label: 'Turismo/Lodge · Muro Cego · Recinto',
    patch: {
      uso: 'Turístico/Lodge',
      pisos: 1,
      paredes: 'Madeira/Deck',
      cobertura: 'Macuti/Palha',
      estado: 'Bom',
      implantacao: 'Isolada',
      vedacao: 'Muro Cego (>1.8m)',
      permeabilidade: 'Opaco (Recinto)',
      titularidade: 'Investidor Externo',
    },
  },
  comercio_barraca: {
    label: 'Comércio/Barraca · R/C · Zinco',
    patch: {
      uso: 'Comércio/Barraca',
      pisos: 1,
      paredes: 'Bloco Aparente',
      cobertura: 'Zinco/IBR',
      estado: 'Razoável',
      implantacao: 'Isolada',
      vedacao: 'Aberto',
      permeabilidade: 'Total',
      titularidade: 'Privado Local',
    },
  },
  obra_ruina: {
    label: 'Obra Inacabada / Devoluto (Pot. Retrofit)',
    patch: {
      uso: 'Vazio/Ruína',
      pisos: 1,
      paredes: 'Bloco Aparente',
      cobertura: 'Zinco/IBR',
      estado: 'Em Obra',
      vedacao: 'Aberto',
      permeabilidade: 'Total',
      albergo: 'Alojamento Retrofit',
    },
  },
  wc_ext: {
    label: 'WC / Latrina Exterior · R/C · Bloco',
    patch: {
      uso: 'Sanitário/WC',
      pisos: 1,
      paredes: 'Bloco Aparente',
      cobertura: 'Zinco/IBR',
      estado: 'Razoável',
      implantacao: 'Quintal (Lwanhe)',
      vedacao: 'Aberto',
      permeabilidade: 'Total',
    },
  },
};

// ---------------------------------------------------------------------------
// Paletas por modo de coloração
// ---------------------------------------------------------------------------
// Ícones SVG inline (16x16 stroke minimal) para acções no painel
const SVG_ATTRS = 'width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"';
const ICONS = {
  target: `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>`,
  check: `<svg ${SVG_ATTRS}><path d="M5 13l4 4L19 7"/></svg>`,
  radius: `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>`,
  undo: `<svg ${SVG_ATTRS}><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-2"/></svg>`,
  clear: `<svg ${SVG_ATTRS}><path d="M6 6l12 12M18 6L6 18"/></svg>`,
};

const COLOR_SCHEMES = {
  progress: [
    ['Mapeado', '#B81D24'],
    ['Equipamento', '#2F5D8C'],
    ['Pendente A', '#DFDDD4'],
    ['Pendente B', '#E8E6DE'],
  ],
  use: [
    ['Habitação', '#D4A85C'],
    ['Turismo', '#B81D24'],
    ['Comércio', '#2F5D8C'],
    ['Equipamento', '#2D7A53'],
    ['Pesca', '#2A7A8C'],
    ['WC / Latrina', '#5B7A8C'],
    ['Vazio/Ruína', '#6E6D66'],
    ['Pendente', '#DFDDD4'],
  ],
  typology: [
    ['Caniço', '#C88A2E'],
    ['Bloco aparente', '#7A766E'],
    ['Bloco rebocado', '#E5E2D9'],
    ['Madeira', '#8C5230'],
    ['Misto', '#2D7A53'],
    ['Pendente', '#DFDDD4'],
  ],
  floors: [
    ['R/C', '#9E9B92'],
    ['R/C+1', '#C88A2E'],
    ['R/C+2+', '#B81D24'],
    ['Pendente', '#DFDDD4'],
  ],
  exclusion: [
    ['Aberto', '#2D7A53'],
    ['Semi-permeável', '#C88A2E'],
    ['Murado', '#B81D24'],
    ['Pendente', '#DFDDD4'],
  ],
  coast100: [
    ['Faixa 100 m', '#B81D24'],
    ['100–250 m', '#C88A2E'],
    ['> 250 m', '#DFDDD4'],
  ],
  albergo: [
    ['Unidade Central', '#B81D24'],
    ['Retrofit', '#D4722A'],
    ['Nó Comunitário', '#2F5D8C'],
    ['Espaço Público', '#2D7A53'],
    ['Pendente', '#DFDDD4'],
  ],
  team: [
    ['Equipa A', '#2F5D8C'],
    ['Equipa B', '#B81D24'],
  ],
};

// ---------------------------------------------------------------------------
// Conversão exacta WGS84 <-> UTM Zona 36S (EPSG:32736) <-> Three.js
// ---------------------------------------------------------------------------
function wgs84ToUtm36S(latDeg, lonDeg) {
  const a = 6378137.0;
  const f = 1.0 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const lon0 = 33.0 * Math.PI / 180.0; // Zona 36 central meridian 33E

  const lat = latDeg * Math.PI / 180.0;
  const lon = lonDeg * Math.PI / 180.0;
  const sinL = Math.sin(lat);
  const cosL = Math.cos(lat);
  const tanL = Math.tan(lat);

  const N = a / Math.sqrt(1 - e2 * sinL * sinL);
  const T = tanL * tanL;
  const C = ep2 * cosL * cosL;
  const A = cosL * (lon - lon0);

  const M = a * (
    (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * lat
    - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * lat)
    + (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * lat)
    - (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * lat)
  );

  const easting = 500000.0 + k0 * N * (
    A + (1 - T + C) * Math.pow(A, 3) / 6
    + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120
  );
  const northing = 10000000.0 + k0 * (
    M + N * tanL * (
      A * A / 2
      + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720
    )
  );
  return { easting, northing };
}

function threeToWgs84(tx, tz) {
  if (!state.meta) return { lat: -25.76, lon: 32.73 };
  const [ox, oy] = state.meta.originUtm;
  const e = ox + tx;
  const n = oy - tz;
  // Inversa simples por Newton (2 iterações usando ponto de referência local)
  const refLat = -25.761716;
  const refLon = 32.734638;
  let lat = refLat;
  let lon = refLon;
  for (let i = 0; i < 4; i++) {
    const p = wgs84ToUtm36S(lat, lon);
    const dE = e - p.easting;
    const dN = n - p.northing;
    lat += dN / 110785.0;
    lon += dE / (111320.0 * Math.cos(lat * Math.PI / 180.0));
  }
  return { lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
}

function wgs84ToThree(lat, lon) {
  const [ox, oy] = state.meta.originUtm;
  const { easting, northing } = wgs84ToUtm36S(lat, lon);
  return { x: easting - ox, z: -(northing - oy) };
}

// ---------------------------------------------------------------------------
// Persistência LocalStorage + Fila Offline + Sincronização Automática
// ---------------------------------------------------------------------------
function initClientIdentity() {
  let id = localStorage.getItem(CLIENT_ID_KEY);
  if (!id || !/^[a-zA-Z0-9_-]{4,40}$/.test(id)) {
    id = 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    localStorage.setItem(CLIENT_ID_KEY, id);
  }
  state.clientId = id;
}

function loadSavedState() {
  initClientIdentity();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        state.surveyData.buildings = parsed.buildings || {};
        state.surveyData.customBuildings = parsed.customBuildings || {};
        state.surveyData.urbanPoints = Array.isArray(parsed.urbanPoints) ? parsed.urbanPoints : [];
        state.surveyData.surveys = Array.isArray(parsed.surveys) ? parsed.surveys : [];
        state.surveyData.doneStops = parsed.doneStops || {};
        if (parsed.theme === 'dark' || parsed.theme === 'light') {
          state.theme = parsed.theme;
        }
      }
    }

    const shardRaw = localStorage.getItem(SYNC_SHARD_KEY);
    if (shardRaw) {
      const parsedShard = JSON.parse(shardRaw);
      if (parsedShard && typeof parsedShard === 'object') {
        state.syncDirty = Boolean(parsedShard.dirty);
        state.ownShard = {
          buildings: parsedShard.buildings || {},
          customBuildings: parsedShard.customBuildings || {},
          urbanPoints: Array.isArray(parsedShard.urbanPoints) ? parsedShard.urbanPoints : [],
          surveys: Array.isArray(parsedShard.surveys) ? parsedShard.surveys : [],
          doneStops: parsedShard.doneStops || {},
        };
      }
    }

    // Re-marcar dados locais para envio único na migração para Supabase Postgres
    if (!localStorage.getItem(SYNC_MIGRATION_KEY)) {
      for (const [k, rec] of Object.entries(state.surveyData.buildings)) {
        const own = state.ownShard.buildings[k];
        if (!own || String(rec?.updatedAt || '') > String(own?.updatedAt || '')) {
          state.ownShard.buildings[k] = rec;
        }
      }
      for (const [cid, rec] of Object.entries(state.surveyData.customBuildings)) {
        const own = state.ownShard.customBuildings[cid];
        if (!own || String(rec?.updatedAt || '') > String(own?.updatedAt || '')) {
          state.ownShard.customBuildings[cid] = rec;
        }
      }
      const seenP = new Set(state.ownShard.urbanPoints.map((p) => p.id));
      state.surveyData.urbanPoints.forEach((p) => { if (p?.id && !seenP.has(p.id)) state.ownShard.urbanPoints.push(p); });
      const seenS = new Set(state.ownShard.surveys.map((s) => s.id));
      state.surveyData.surveys.forEach((s) => { if (s?.id && !seenS.has(s.id)) state.ownShard.surveys.push(s); });
      for (const [k, v] of Object.entries(state.surveyData.doneStops)) {
        const norm = normalizeStopEntry(v);
        const own = state.ownShard.doneStops[k] ? normalizeStopEntry(state.ownShard.doneStops[k]) : null;
        if (!own || norm.updatedAt > own.updatedAt) state.ownShard.doneStops[k] = norm;
      }
      const hasShardData = Object.keys(state.ownShard.buildings).length > 0
        || Object.keys(state.ownShard.customBuildings).length > 0
        || state.ownShard.urbanPoints.length > 0
        || state.ownShard.surveys.length > 0
        || Object.keys(state.ownShard.doneStops).length > 0;
      if (hasShardData) {
        state.syncDirty = true;
        saveOwnShard();
      }
    }
  } catch (err) {
    console.warn('Falha ao ler localStorage:', err);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      buildings: state.surveyData.buildings,
      customBuildings: state.surveyData.customBuildings,
      urbanPoints: state.surveyData.urbanPoints,
      surveys: state.surveyData.surveys,
      doneStops: state.surveyData.doneStops,
      theme: state.theme,
      updatedAt: new Date().toISOString(),
    }));
  } catch (err) {
    console.warn('Falha ao gravar localStorage:', err);
  }
}

function saveOwnShard() {
  try {
    localStorage.setItem(SYNC_SHARD_KEY, JSON.stringify({
      dirty: state.syncDirty,
      ...state.ownShard,
    }));
  } catch (err) {
    console.warn('Falha ao gravar shard local:', err);
  }
}

function updateSyncUi(status = state.syncStatus) {
  state.syncStatus = status;
  const btn = document.getElementById('btn-sync-status');
  const sr = document.getElementById('sync-sr');
  const detail = document.getElementById('cloud-sync-detail');

  let text = 'Sincronização automática pronta';
  if (status === 'syncing') text = 'A sincronizar com a nuvem…';
  else if (status === 'synced') {
    const hora = state.lastSyncAt
      ? new Date(state.lastSyncAt).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })
      : '';
    const eqTxt = state.shardCount > 1 ? ` · ${state.shardCount} dispositivos` : '';
    text = `Sincronizado${hora ? ` às ${hora}` : ''}${eqTxt}`;
  } else if (status === 'offline') {
    text = state.syncDirty
      ? 'Offline — alterações guardadas no telemóvel (aguarda rede)'
      : 'Offline — dados guardados localmente';
  } else if (status === 'error') {
    text = state.syncDirty
      ? 'Ligação pendente — irá tentar sincronizar automaticamente'
      : 'Sem ligação à nuvem neste momento';
  }

  if (btn) {
    btn.dataset.sync = status;
    btn.title = text;
    btn.setAttribute('aria-label', text);
  }
  if (sr) sr.textContent = text;
  if (detail) detail.textContent = `${text} (ID: ${state.clientId})`;
}

let syncTimer = null;
let syncInFlight = false;
let syncPendingAfterFlight = false;

function markShardMutated() {
  state.syncDirty = true;
  state.syncVersion += 1;
  saveOwnShard();
  scheduleAutoSync();
}

function scheduleAutoSync(delayMs = 600) {
  clearTimeout(syncTimer);
  if (!navigator.onLine) {
    updateSyncUi('offline');
    return;
  }
  syncTimer = setTimeout(() => {
    syncNow({ pushIfDirty: true });
  }, delayMs);
}

function applyCloudMergedData(remoteData) {
  if (!remoteData || typeof remoteData !== 'object') return false;
  let changed = false;

  if (remoteData.buildings && typeof remoteData.buildings === 'object') {
    for (const [k, rem] of Object.entries(remoteData.buildings)) {
      if (!rem || typeof rem !== 'object') continue;
      const own = state.ownShard.buildings[k];
      const remTs = String(rem.updatedAt || '');
      const ownTs = String(own?.updatedAt || '');
      if (own && ownTs > remTs) continue;

      if (rem._deleted) {
        if (state.surveyData.buildings[k]) {
          delete state.surveyData.buildings[k];
          updateBuildingHeight3D(Number(k), null);
          changed = true;
        }
        continue;
      }

      const cur = state.surveyData.buildings[k];
      const curTs = String(cur?.updatedAt || '');
      if (!cur || remTs > curTs) {
        state.surveyData.buildings[k] = rem;
        changed = true;
      }
    }
  }

  if (remoteData.customBuildings && typeof remoteData.customBuildings === 'object') {
    for (const [cid, rem] of Object.entries(remoteData.customBuildings)) {
      if (!rem || typeof rem !== 'object') continue;
      const own = state.ownShard.customBuildings?.[cid];
      const remTs = String(rem.updatedAt || '');
      const ownTs = String(own?.updatedAt || '');
      if (own && ownTs > remTs) continue;

      if (rem._deleted) {
        if (state.surveyData.customBuildings[cid]) {
          delete state.surveyData.customBuildings[cid];
          if (state.selectedCustomId === cid) {
            state.selectedCustomId = null;
            updateSelectionBox(null);
            if (state.drawerTab === 'building') closeDrawer();
          }
          changed = true;
        }
        continue;
      }

      const cur = state.surveyData.customBuildings[cid];
      const curTs = String(cur?.updatedAt || '');
      if (!cur || remTs > curTs) {
        state.surveyData.customBuildings[cid] = rem;
        changed = true;
      }
    }
  }

  if (Array.isArray(remoteData.urbanPoints)) {
    const seenP = new Set(state.surveyData.urbanPoints.map((p) => p.id));
    for (const p of remoteData.urbanPoints) {
      if (p && p.id && !seenP.has(p.id)) {
        state.surveyData.urbanPoints.push(p);
        seenP.add(p.id);
        changed = true;
      }
    }
  }

  if (Array.isArray(remoteData.surveys)) {
    const seenS = new Set(state.surveyData.surveys.map((s) => s.id));
    for (const sv of remoteData.surveys) {
      if (sv && sv.id && !seenS.has(sv.id)) {
        state.surveyData.surveys.push(sv);
        seenS.add(sv.id);
        changed = true;
      }
    }
  }

  if (remoteData.doneStops && typeof remoteData.doneStops === 'object') {
    for (const [stopId, rawVal] of Object.entries(remoteData.doneStops)) {
      const rem = normalizeStopEntry(rawVal);
      const cur = state.surveyData.doneStops[stopId] ? normalizeStopEntry(state.surveyData.doneStops[stopId]) : null;
      if (!cur || rem.updatedAt > cur.updatedAt) {
        state.surveyData.doneStops[stopId] = rem;
        changed = true;
      }
    }
  }

  if (changed) {
    saveState();
    applySavedBuildingHeights();
    rebuildCustomBuildings3D();
    rebuildUrbanPinsAndSurveyMarkers();
    recolorAllBuildings();
    updateTopStats();
    if (state.drawerTab === 'routes') openRoutesDrawer();
    else if (state.drawerTab === 'metrics') openMetricsDrawer();
  }
  return changed;
}

async function syncNow({ pushIfDirty = true } = {}) {
  if (!state.clientId) initClientIdentity();
  if (!navigator.onLine) {
    updateSyncUi('offline');
    return;
  }
  if (syncInFlight) {
    syncPendingAfterFlight = true;
    return;
  }

  syncInFlight = true;
  updateSyncUi('syncing');
  const shouldPush = Boolean(pushIfDirty && state.syncDirty);
  const pushedVersion = state.syncVersion;

  try {
    const res = await fetch('/api/sync', shouldPush ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: state.clientId, shard: state.ownShard }),
    } : {
      method: 'GET',
      cache: 'no-store',
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    if (!payload || !payload.ok) throw new Error(payload?.error || 'Resposta inválida');

    if (shouldPush && state.syncVersion === pushedVersion) {
      state.syncDirty = false;
      saveOwnShard();
      localStorage.setItem(SYNC_MIGRATION_KEY, '1');
    } else if (!state.syncDirty) {
      localStorage.setItem(SYNC_MIGRATION_KEY, '1');
    }

    state.lastSyncAt = payload.serverTime || new Date().toISOString();
    state.shardCount = Number(payload.shardCount || 0);
    if (state.buildings.length) applyCloudMergedData(payload.data);
    updateSyncUi('synced');
  } catch {
    updateSyncUi(navigator.onLine ? 'error' : 'offline');
  } finally {
    syncInFlight = false;
    if (syncPendingAfterFlight || (state.syncDirty && navigator.onLine && state.syncVersion !== pushedVersion)) {
      syncPendingAfterFlight = false;
      scheduleAutoSync(250);
    }
  }
}

// ---------------------------------------------------------------------------
// Setup Three.js
// ---------------------------------------------------------------------------
const canvas = document.getElementById('scene-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#EBEAE4');
scene.fog = new THREE.FogExp2('#EBEAE4', 0.00022);

const camera = new THREE.PerspectiveCamera(44, canvas.clientWidth / canvas.clientHeight, 2, 12000);
camera.position.set(520, 680, 920);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.485;
controls.minDistance = 25;
controls.maxDistance = 3800;
controls.target.set(0, 12, 150);

// Iluminação de maquete arquitectónica sem encandeamento
const hemiLight = new THREE.HemisphereLight('#FAF8F2', '#AEA798', 1.12);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#FFF5E0', 1.45);
sunLight.position.set(620, 980, 440);
scene.add(sunLight);

const fillLight = new THREE.DirectionalLight('#CBD9EC', 0.48);
fillLight.position.set(-550, 420, -400);
scene.add(fillLight);

// Grupos de camadas
const layers = {
  terrain: new THREE.Group(),
  contours: new THREE.Group(),
  roads: new THREE.Group(),
  walls: new THREE.Group(),
  trees: new THREE.Group(),
  water: new THREE.Group(),
  wetlands: new THREE.Group(),
  buildings: new THREE.Group(),
  customBuildings: new THREE.Group(),
  routeA: new THREE.Group(),
  routeB: new THREE.Group(),
  coast100: new THREE.Group(),
  pins: new THREE.Group(),
  radiusOverlay: new THREE.Group(),
  gpsMarker: new THREE.Group(),
};
Object.values(layers).forEach((g) => scene.add(g));
layers.coast100.visible = false;

// Referências globais de malhas interactivas
let buildingsMesh = null;
let buildingsGeo = null;
let buildingsOrigY = null;
let triToBldg = null;
let terrainMesh = null;
let selectBoxHelper = null;
const labelAnchors = []; // { el, pos: THREE.Vector3, kind: 'equip'|'stopA'|'stopB'|'pin' }

// ---------------------------------------------------------------------------
// Construção das malhas a partir dos binários leves
// ---------------------------------------------------------------------------
function sliceMeshGeometry(buffer, info) {
  const pos = new Float32Array(buffer, info.posOffset, info.vertCount * 3);
  const norm = new Float32Array(buffer, info.normOffset, info.vertCount * 3);
  const idx = new Uint32Array(buffer, info.idxOffset, info.indexCount);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

async function initSceneData() {
  const statusEl = document.getElementById('loading-status');
  const [meta, staticBuf, bldgsJson, bldgsBuf, landmarks, routes, wetlands] = await Promise.all([
    fetch('./data/scene_meta.json').then((r) => r.json()),
    fetch('./data/scene_static.bin').then((r) => r.arrayBuffer()),
    fetch('./data/buildings.json').then((r) => r.json()),
    fetch('./data/buildings_mesh.bin').then((r) => r.arrayBuffer()),
    fetch('./data/landmarks.json').then((r) => r.json()),
    fetch('./data/routes.json').then((r) => r.json()),
    fetch('./data/wetlands.json').then((r) => r.json()).catch(() => []),
  ]);

  state.meta = meta;
  state.buildings = bldgsJson.items;
  state.landmarks = landmarks;
  state.routes = routes;
  state.wetlands = Array.isArray(wetlands) ? wetlands : [];

  statusEl.textContent = 'A construir terreno, vias, muros e vegetação…';

  // Terreno + Plinth
  const terrGeo = sliceMeshGeometry(staticBuf, meta.meshes.terrain);
  terrainMesh = new THREE.Mesh(
    terrGeo,
    new THREE.MeshStandardMaterial({ color: '#D4C7AF', roughness: 0.96, metalness: 0.0 })
  );
  layers.terrain.add(terrainMesh);

  const plinthGeo = sliceMeshGeometry(staticBuf, meta.meshes.plinth);
  layers.terrain.add(new THREE.Mesh(
    plinthGeo,
    new THREE.MeshStandardMaterial({ color: '#2B2B28', roughness: 0.9, metalness: 0.04 })
  ));

  // Curvas 1m
  const cInfo = meta.lines.contours_1m;
  const cPos = new Float32Array(staticBuf, cInfo.posOffset, cInfo.vertCount * 3);
  const cGeo = new THREE.BufferGeometry();
  cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
  layers.contours.add(new THREE.LineSegments(
    cGeo,
    new THREE.LineBasicMaterial({ color: '#8C7E65', transparent: true, opacity: 0.36 })
  ));

  // Água
  const rioGeo = sliceMeshGeometry(staticBuf, meta.meshes.water_rios);
  layers.water.add(new THREE.Mesh(
    rioGeo,
    new THREE.MeshStandardMaterial({ color: '#648EA6', roughness: 0.38, metalness: 0.06 })
  ));
  const oceGeo = sliceMeshGeometry(staticBuf, meta.meshes.water_oceano);
  layers.water.add(new THREE.Mesh(
    oceGeo,
    new THREE.MeshStandardMaterial({ color: '#4E7B96', roughness: 0.32, metalness: 0.08 })
  ));

  // Vias (4 classes)
  const roadPalette = {
    road_distribuidora: '#3B3D42',
    road_terciaria: '#5A5E64',
    road_residencial: '#918778',
    road_atalho: '#B8AA93',
  };
  Object.entries(roadPalette).forEach(([key, col]) => {
    const rGeo = sliceMeshGeometry(staticBuf, meta.meshes[key]);
    layers.roads.add(new THREE.Mesh(
      rGeo,
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.9, metalness: 0.0 })
    ));
  });

  // Muros (617 recintos murados)
  const wallGeo = sliceMeshGeometry(staticBuf, meta.meshes.walls);
  layers.walls.add(new THREE.Mesh(
    wallGeo,
    new THREE.MeshStandardMaterial({ color: '#A35849', roughness: 0.88, metalness: 0.02 })
  ));

  // Árvores (2 InstancedMesh: troncos + copas)
  const nTrees = meta.trees.length;
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 1.0, 6);
  trunkGeo.translate(0, 0.5, 0);
  const canopyGeo = new THREE.IcosahedronGeometry(0.55, 1);
  canopyGeo.translate(0, 0.85, 0);

  const trunkInst = new THREE.InstancedMesh(
    trunkGeo,
    new THREE.MeshStandardMaterial({ color: '#5D4A3B', roughness: 0.94 }),
    nTrees
  );
  const canopyInst = new THREE.InstancedMesh(
    canopyGeo,
    new THREE.MeshStandardMaterial({ color: '#58785A', roughness: 0.9 }),
    nTrees
  );
  const dummy = new THREE.Object3D();
  for (let i = 0; i < nTrees; i++) {
    const [x, y, z, rad, h, isCluster, rotZ] = meta.trees[i];
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, (rotZ * Math.PI) / 180, 0);
    dummy.scale.set(rad * (isCluster ? 1.15 : 0.9), h, rad * (isCluster ? 1.15 : 0.9));
    dummy.updateMatrix();
    canopyInst.setMatrixAt(i, dummy.matrix);
    dummy.scale.set(1.0, h * 0.65, 1.0);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  canopyInst.instanceMatrix.needsUpdate = true;
  layers.trees.add(trunkInst, canopyInst);

  // Edifícios (997 batcheados num único draw call com vertexColors)
  statusEl.textContent = 'A carregar os 997 edifícios e parâmetros GIS…';
  const bm = bldgsJson.meta;
  const bPos = new Float32Array(bldgsBuf, bm.posOffset, bm.vertCount * 3);
  const bNorm = new Float32Array(bldgsBuf, bm.normOffset, bm.vertCount * 3);
  const bIdx = new Uint32Array(bldgsBuf, bm.idxOffset, bm.triCount * 3);
  triToBldg = new Uint16Array(bldgsBuf, bm.triToBldgOffset, bm.triCount);

  buildingsOrigY = new Float32Array(bm.vertCount);
  for (let v = 0; v < bm.vertCount; v++) {
    buildingsOrigY[v] = bPos[v * 3 + 1];
  }

  buildingsGeo = new THREE.BufferGeometry();
  buildingsGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  buildingsGeo.setAttribute('normal', new THREE.BufferAttribute(bNorm, 3));
  buildingsGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bm.vertCount * 3), 3));
  buildingsGeo.setIndex(new THREE.BufferAttribute(bIdx, 1));

  buildingsMesh = new THREE.Mesh(
    buildingsGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.04 })
  );
  layers.buildings.add(buildingsMesh);

  // Destaque Faixa Costeira 100m (anéis discretos à volta dos edifícios na faixa)
  const ring100Geo = new THREE.RingGeometry(8, 10.5, 24);
  ring100Geo.rotateX(-Math.PI / 2);
  const ring100Mat = new THREE.MeshBasicMaterial({ color: '#DC2626', side: THREE.DoubleSide });
  state.buildings.forEach((b) => {
    if (b.in100mZone) {
      const m = new THREE.Mesh(ring100Geo, ring100Mat);
      m.position.set(b.cx, b.cy + 0.4, b.cz);
      layers.coast100.add(m);
    }
  });

  // Rotas A & B em 3D + Labels + Áreas Molhadas
  buildRouteVisual(routes.A, layers.routeA, 'stopA');
  buildRouteVisual(routes.B, layers.routeB, 'stopB');
  buildLandmarkLabels(landmarks);
  buildWetlandsVisual(state.wetlands);

  // Aplicar dados gravados (alturas + edifícios adicionados + pins + cores)
  applySavedBuildingHeights();
  rebuildCustomBuildings3D();
  rebuildUrbanPinsAndSurveyMarkers();
  recolorAllBuildings();
  updateLegend();
  updateTopStats();

  document.getElementById('loading-overlay').hidden = true;
  syncNow({ pushIfDirty: true });
}

function buildRouteVisual(route, targetGroup, labelKind) {
  const pts = route.polyline3D.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const curve = new THREE.CatmullRomCurve3(pts);
  const tubeGeo = new THREE.TubeGeometry(curve, Math.min(260, pts.length * 2), 1.6, 6, false);
  const tubeMat = new THREE.MeshBasicMaterial({ color: route.color });
  targetGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

  const sphereGeo = new THREE.SphereGeometry(3.6, 12, 12);
  const sphereMat = new THREE.MeshBasicMaterial({ color: route.color });
  const labelsContainer = document.getElementById('labels-layer');

  route.stops.forEach((st) => {
    const marker = new THREE.Mesh(sphereGeo, sphereMat);
    marker.position.set(st.x, st.y + 1.5, st.z);
    targetGroup.add(marker);

    const el = document.createElement('div');
    el.className = `map-label is-stop is-${labelKind === 'stopA' ? 'stop-a' : 'stop-b'}`;
    el.textContent = st.id;
    labelsContainer.appendChild(el);
    labelAnchors.push({ el, pos: new THREE.Vector3(st.x, st.y + 5.5, st.z), kind: labelKind });
  });
}

function buildLandmarkLabels(landmarks) {
  const labelsContainer = document.getElementById('labels-layer');
  const placed = []; // { name, x, z }
  landmarks.forEach((lm) => {
    // evitar rótulos duplicados do mesmo nome num raio de 140m
    const dup = placed.some((p) => p.name === lm.name && Math.hypot(p.x - lm.x, p.z - lm.z) < 140);
    if (dup) return;
    placed.push({ name: lm.name, x: lm.x, z: lm.z });
    const el = document.createElement('div');
    el.className = 'map-label';
    el.textContent = lm.name;
    labelsContainer.appendChild(el);
    labelAnchors.push({ el, pos: new THREE.Vector3(lm.x, lm.y + 7.5, lm.z), kind: 'equip' });
  });
}

function buildWetlandsVisual(wetlands) {
  while (layers.wetlands.children.length) layers.wetlands.remove(layers.wetlands.children[0]);
  const labelsContainer = document.getElementById('labels-layer');
  for (let i = labelAnchors.length - 1; i >= 0; i--) {
    if (labelAnchors[i].kind === 'wetland') {
      labelAnchors[i].el.remove();
      labelAnchors.splice(i, 1);
    }
  }

  wetlands.forEach((wl) => {
    const poly = wl.polygonXZ || [];
    if (poly.length < 3) return;
    const waterY = wl.waterLevelY ?? 4.95;

    // Forma XZ: rotateX(-PI/2) mapeia (u, v, 0) para (u, 0, -v)
    const shape = new THREE.Shape();
    shape.moveTo(poly[0][0], -poly[0][1]);
    for (let i = 1; i < poly.length; i++) {
      shape.lineTo(poly[i][0], -poly[i][1]);
    }
    shape.closePath();

    const fillGeo = new THREE.ShapeGeometry(shape);
    fillGeo.rotateX(-Math.PI / 2);
    const fillMesh = new THREE.Mesh(
      fillGeo,
      new THREE.MeshStandardMaterial({
        color: '#3B8EA5',
        transparent: true,
        opacity: 0.46,
        roughness: 0.25,
        metalness: 0.06,
        side: THREE.DoubleSide,
      })
    );
    fillMesh.position.y = waterY;
    layers.wetlands.add(fillMesh);

    const pts = poly.map(([x, z]) => new THREE.Vector3(x, waterY + 0.18, z));
    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
    layers.wetlands.add(new THREE.LineLoop(
      lineGeo,
      new THREE.LineBasicMaterial({ color: '#1F6575' })
    ));

    if (wl.name && wl.centroid) {
      const el = document.createElement('div');
      el.className = 'map-label is-wetland';
      el.textContent = wl.name;
      labelsContainer.appendChild(el);
      labelAnchors.push({
        el,
        pos: new THREE.Vector3(wl.centroid[0], waterY + 1.5, wl.centroid[2]),
        kind: 'wetland',
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Cores & Alturas Dinâmicas dos 997 Edifícios
// ---------------------------------------------------------------------------
function getBuildingRecord(idx) {
  return state.surveyData.buildings[String(idx)] || null;
}

function resolveBuildingColor(rec, props, isSelected) {
  const dimByTeam = state.teamFilter !== 'ALL' && props.team !== state.teamFilter;
  let hex = '#DFDDD4';

  switch (state.colorMode) {
    case 'progress':
      if (rec) hex = '#B81D24';
      else if (props.isEquip) hex = '#2F5D8C';
      else hex = props.team === 'A' ? '#DFDDD4' : '#E8E6DE';
      break;
    case 'use': {
      const map = {
        'Habitacional': '#D4A85C',
        'Turístico/Lodge': '#B81D24',
        'Comércio/Barraca': '#2F5D8C',
        'Equipamento': '#2D7A53',
        'Apoio Pesca': '#2A7A8C',
        'Sanitário/WC': '#5B7A8C',
        'Vazio/Ruína': '#6E6D66',
      };
      hex = rec?.uso ? (map[rec.uso] || '#DFDDD4') : (props.isEquip ? '#2D7A53' : '#DFDDD4');
      break;
    }
    case 'typology': {
      const map = {
        'Caniço/Estacas': '#C88A2E',
        'Bloco Aparente': '#7A766E',
        'Bloco Rebocado': '#E5E2D9',
        'Madeira/Deck': '#8C5230',
        'Misto': '#2D7A53',
      };
      hex = rec?.paredes ? (map[rec.paredes] || '#DFDDD4') : '#DFDDD4';
      break;
    }
    case 'floors': {
      const p = rec?.pisos || 0;
      if (p === 1) hex = '#9E9B92';
      else if (p === 2) hex = '#C88A2E';
      else if (p >= 3) hex = '#B81D24';
      else hex = '#DFDDD4';
      break;
    }
    case 'exclusion': {
      const perm = rec?.permeabilidade;
      if (perm === 'Total') hex = '#2D7A53';
      else if (perm === 'Semi-permeável') hex = '#C88A2E';
      else if (perm === 'Opaco (Recinto)') hex = '#B81D24';
      else hex = '#DFDDD4';
      break;
    }
    case 'coast100':
      if (props.in100mZone) hex = '#B81D24';
      else if (props.distCoastM <= 250) hex = '#C88A2E';
      else hex = '#DFDDD4';
      break;
    case 'albergo': {
      const map = {
        'Unidade Central': '#B81D24',
        'Alojamento Retrofit': '#D4722A',
        'Nó Comunitário': '#2F5D8C',
        'Espaço Público': '#2D7A53',
      };
      hex = rec?.albergo ? (map[rec.albergo] || '#DFDDD4') : '#DFDDD4';
      break;
    }
    case 'team':
      hex = props.team === 'A' ? '#2F5D8C' : '#B81D24';
      break;
  }

  const col = new THREE.Color(hex);
  if (isSelected) {
    col.lerp(new THREE.Color('#161614'), 0.28);
  } else if (dimByTeam) {
    col.lerp(new THREE.Color(state.theme === 'dark' ? '#1C1E22' : '#EBEAE4'), 0.72);
  }
  return col;
}

function getBuildingDisplayColor(b) {
  return resolveBuildingColor(getBuildingRecord(b.idx), b, state.selectedIdx === b.idx);
}

function recolorAllBuildings() {
  if (buildingsGeo) {
    const colAttr = buildingsGeo.getAttribute('color');
    for (let i = 0; i < state.buildings.length; i++) {
      const b = state.buildings[i];
      const c = getBuildingDisplayColor(b);
      const end = b.vertStart + b.vertCount;
      for (let v = b.vertStart; v < end; v++) {
        colAttr.setXYZ(v, c.r, c.g, c.b);
      }
    }
    colAttr.needsUpdate = true;
  }
  layers.customBuildings.children.forEach((mesh) => {
    const cb = state.surveyData.customBuildings[mesh.userData.customId];
    if (!cb || cb._deleted || !mesh.material) return;
    mesh.material.color.copy(resolveBuildingColor(cb, {
      team: cb.team || 'A',
      isEquip: cb.uso === 'Equipamento',
      distCoastM: cb.distCoastM ?? 500,
      in100mZone: Boolean(cb.in100mZone),
    }, state.selectedCustomId === cb.id));
  });
}

function getCustomBuildingRingLocal(cb) {
  const hw = Math.max(0.5, Number(cb.widthM || 6)) / 2;
  const hl = Math.max(0.5, Number(cb.lengthM || 5)) / 2;
  const rad = ((Number(cb.rotDeg) || 0) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const localCorners = [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]];
  return localCorners.map(([dx, dz]) => {
    const wx = cb.cx + dx * cosA + dz * sinA;
    const wz = cb.cz - dx * sinA + dz * cosA;
    return [wx, -wz];
  });
}

function updateSelectionBoxForCustom(cb) {
  if (selectBoxHelper) {
    scene.remove(selectBoxHelper);
    selectBoxHelper.geometry.dispose();
    selectBoxHelper = null;
  }
  if (!cb) return;
  const ring = getCustomBuildingRingLocal(cb);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  ring.forEach(([lx, ly]) => {
    const tx = lx, tz = -ly;
    if (tx < minX) minX = tx;
    if (tx > maxX) maxX = tx;
    if (tz < minZ) minZ = tz;
    if (tz > maxZ) maxZ = tz;
  });
  const h = Math.max(2.6, (Number(cb.pisos) || 1) * 3.2);
  const box = new THREE.Box3(
    new THREE.Vector3(minX - 0.6, cb.cy, minZ - 0.6),
    new THREE.Vector3(maxX + 0.6, cb.cy + h + 0.6, maxZ + 0.6)
  );
  selectBoxHelper = new THREE.Box3Helper(box, '#141413');
  scene.add(selectBoxHelper);
}

function rebuildCustomBuildings3D() {
  while (layers.customBuildings.children.length) {
    const m = layers.customBuildings.children[0];
    layers.customBuildings.remove(m);
    m.geometry?.dispose?.();
    m.material?.dispose?.();
  }
  Object.entries(state.surveyData.customBuildings || {}).forEach(([cid, cb]) => {
    if (!cb || cb._deleted) return;
    const w = Math.max(1, Number(cb.widthM) || 6);
    const l = Math.max(1, Number(cb.lengthM) || 5);
    const h = Math.max(2.6, (Number(cb.pisos) || 1) * 3.2);
    const geo = new THREE.BoxGeometry(w, h, l);
    const col = resolveBuildingColor(cb, {
      team: cb.team || 'A',
      isEquip: cb.uso === 'Equipamento',
      distCoastM: cb.distCoastM ?? 500,
      in100mZone: Boolean(cb.in100mZone),
    }, state.selectedCustomId === cid);
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.78, metalness: 0.04 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cb.cx, cb.cy + h / 2, cb.cz);
    mesh.rotation.y = ((Number(cb.rotDeg) || 0) * Math.PI) / 180;
    mesh.userData = { customId: cid };
    layers.customBuildings.add(mesh);
  });
}

function updateBuildingHeight3D(idx, pisos) {
  if (!buildingsGeo || !buildingsOrigY) return;
  const b = state.buildings[idx];
  const posAttr = buildingsGeo.getAttribute('position');
  const targetH = pisos ? Math.max(3.2, pisos * 3.2) : b.heightM;
  const newTop = b.zBase + targetH;
  const end = b.vertStart + b.vertCount;
  for (let v = b.vertStart; v < end; v++) {
    if (buildingsOrigY[v] > b.zBase + 0.05) {
      posAttr.setY(v, newTop);
    }
  }
  posAttr.needsUpdate = true;
  if (state.selectedIdx === idx) updateSelectionBox(b, newTop);
}

function applySavedBuildingHeights() {
  Object.entries(state.surveyData.buildings).forEach(([k, rec]) => {
    if (rec && rec.pisos) {
      updateBuildingHeight3D(Number(k), rec.pisos);
    }
  });
}

function updateSelectionBox(b, overrideTop = null) {
  if (selectBoxHelper) {
    scene.remove(selectBoxHelper);
    selectBoxHelper.geometry.dispose();
    selectBoxHelper = null;
  }
  if (!b) return;
  const rec = getBuildingRecord(b.idx);
  const top = overrideTop ?? (rec?.pisos ? b.zBase + Math.max(3.2, rec.pisos * 3.2) : b.zTop);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  b.ringLocal.forEach(([lx, ly]) => {
    const tx = lx;
    const tz = -ly;
    if (tx < minX) minX = tx;
    if (tx > maxX) maxX = tx;
    if (tz < minZ) minZ = tz;
    if (tz > maxZ) maxZ = tz;
  });
  const box = new THREE.Box3(
    new THREE.Vector3(minX - 0.6, b.zBase, minZ - 0.6),
    new THREE.Vector3(maxX + 0.6, top + 0.6, maxZ + 0.6)
  );
  selectBoxHelper = new THREE.Box3Helper(box, '#141413');
  scene.add(selectBoxHelper);
}

// ---------------------------------------------------------------------------
// Pins Urbanos & Marcadores de Inquérito
// ---------------------------------------------------------------------------
function rebuildUrbanPinsAndSurveyMarkers() {
  while (layers.pins.children.length) {
    layers.pins.remove(layers.pins.children[0]);
  }
  const pinGeo = new THREE.ConeGeometry(3.2, 10, 8);
  pinGeo.rotateX(Math.PI);
  pinGeo.translate(0, 6, 0);

  state.surveyData.urbanPoints.forEach((pt) => {
    const mat = new THREE.MeshBasicMaterial({ color: '#0F766E' });
    const mesh = new THREE.Mesh(pinGeo, mat);
    mesh.position.set(pt.x, pt.y, pt.z);
    mesh.userData = { pinKind: 'urban', id: pt.id };
    layers.pins.add(mesh);
  });

  const srvGeo = new THREE.OctahedronGeometry(3.2, 0);
  srvGeo.translate(0, 5, 0);
  state.surveyData.surveys.forEach((sv) => {
    if (typeof sv.x === 'number' && typeof sv.z === 'number') {
      const mat = new THREE.MeshBasicMaterial({ color: '#D97706' });
      const mesh = new THREE.Mesh(srvGeo, mat);
      mesh.position.set(sv.x, sv.y || 10, sv.z);
      layers.pins.add(mesh);
    }
  });
}

// ---------------------------------------------------------------------------
// Anéis Pedonais 200m / 400m (Teste Albergo Diffuso)
// ---------------------------------------------------------------------------
function showRadiusRings(cx, cy, cz) {
  state.radiusCenter = { x: cx, y: cy, z: cz };
  while (layers.radiusOverlay.children.length) {
    layers.radiusOverlay.remove(layers.radiusOverlay.children[0]);
  }
  const makeRing = (radius, colorHex) => {
    const pts = [];
    const segs = 72;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(cx + Math.cos(a) * radius, cy + 1.4, cz + Math.sin(a) * radius));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    return new THREE.Line(geo, new THREE.LineBasicMaterial({ color: colorHex }));
  };
  layers.radiusOverlay.add(makeRing(200, '#B81D24'), makeRing(400, '#2F5D8C'));

  // Calcular estatísticas dentro de 200m e 400m
  const in200 = [], in400 = [];
  let minCoast = Infinity, minRiver = Infinity;
  state.buildings.forEach((b) => {
    const d = Math.hypot(b.cx - cx, b.cz - cz);
    if (d <= 200) in200.push(b);
    if (d <= 400) in400.push(b);
    if (d < 80) {
      minCoast = Math.min(minCoast, b.distCoastM);
      minRiver = Math.min(minRiver, b.distRiverM);
    }
  });
  const eq200 = in200.filter((b) => b.isEquip || b.equipName);
  const mapped200 = in200.filter((b) => Boolean(getBuildingRecord(b.idx))).length;
  const mapped400 = in400.filter((b) => Boolean(getBuildingRecord(b.idx))).length;

  openDrawer('radius', 'Isócrona pedonal', '200 m / 400 m', () => {
    const body = document.getElementById('drawer-body');
    body.innerHTML = `
      <div class="kpi-strip">
        <div><span class="kpi-label">Edif. ≤ 200 m</span><span class="kpi-val num">${in200.length}</span></div>
        <div><span class="kpi-label">Equip. ≤ 200 m</span><span class="kpi-val num">${eq200.length}</span></div>
        <div><span class="kpi-label">Mapeados</span><span class="kpi-val num">${mapped200}</span></div>
      </div>
      <div class="kpi-strip">
        <div><span class="kpi-label">Edif. ≤ 400 m</span><span class="kpi-val num">${in400.length}</span></div>
        <div><span class="kpi-label">Mapeados</span><span class="kpi-val num">${mapped400}</span></div>
        <div><span class="kpi-label">Praia</span><span class="kpi-val num">${Number.isFinite(minCoast) ? Math.round(minCoast) + ' m' : '—'}</span></div>
      </div>
      <div class="field-line">
        <span class="field-label">Equipamentos ≤ 200 m</span>
        ${eq200.length ? eq200.map((e) => `<div style="font-size:13px;">${e.id} · ${e.equipName || e.daeName} <span class="muted-note num">${Math.round(e.footprintM2)} m²</span></div>`).join('') : '<span class="muted-note">Nenhum neste raio.</span>'}
      </div>
      <div class="drawer-foot">
        <button type="button" class="text-tab" id="btn-clear-radius" title="Limpar anéis 3D">${ICONS.clear} Limpar</button>
      </div>
    `;
    document.getElementById('btn-clear-radius').addEventListener('click', () => {
      while (layers.radiusOverlay.children.length) layers.radiusOverlay.remove(layers.radiusOverlay.children[0]);
      closeDrawer();
    });
  });
}

// ---------------------------------------------------------------------------
// Ficha Urbanística do Edifício (2 Camadas + Auto-Save Instantâneo)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Ficha Urbanística Partilhada (Edifícios Existentes + Casas Adicionadas)
// ---------------------------------------------------------------------------
function makeRenderOpts(draft) {
  return (key, options, multi = false) => `
    <div class="opt-row" data-field="${key}" data-multi="${multi ? '1' : '0'}">
      ${options.map((opt) => {
        const val = typeof opt === 'object' ? opt.v : opt;
        const lbl = typeof opt === 'object' ? opt.l : opt;
        const active = multi ? draft[key].includes(val) : String(draft[key]) === String(val);
        const cls = active ? (multi ? 'is-selected-multi' : 'is-selected') : '';
        return `<button type="button" class="opt-btn ${cls}" data-val="${val}">${lbl}</button>`;
      }).join('')}
    </div>
  `;
}

function renderUrbanParamsFields(draft) {
  const renderOpts = makeRenderOpts(draft);
  return `
    <div class="field-line">
      <span class="field-label">Uso principal</span>
      ${renderOpts('uso', [
        { v: 'Habitacional', l: 'Habitação' },
        { v: 'Turístico/Lodge', l: 'Turismo' },
        { v: 'Comércio/Barraca', l: 'Comércio' },
        { v: 'Equipamento', l: 'Equipamento' },
        { v: 'Apoio Pesca', l: 'Pesca' },
        { v: 'Sanitário/WC', l: 'WC / Latrina' },
        { v: 'Vazio/Ruína', l: 'Vazio/Ruína' },
      ])}
    </div>

    <div class="field-line">
      <span class="field-label">Pisos</span>
      ${renderOpts('pisos', [{ v: 1, l: 'R/C' }, { v: 2, l: 'R/C+1' }, { v: 3, l: 'R/C+2' }, { v: 4, l: 'R/C+3+' }])}
    </div>

    <div class="field-line">
      <span class="field-label">Paredes</span>
      ${renderOpts('paredes', [
        { v: 'Caniço/Estacas', l: 'Caniço' },
        { v: 'Bloco Aparente', l: 'Bloco ap.' },
        { v: 'Bloco Rebocado', l: 'Bloco reb.' },
        { v: 'Madeira/Deck', l: 'Madeira' },
        { v: 'Misto', l: 'Misto' },
      ])}
    </div>

    <div class="field-line">
      <span class="field-label">Cobertura e conservação</span>
      ${renderOpts('cobertura', [
        { v: 'Zinco/IBR', l: 'Zinco' },
        { v: 'Macuti/Palha', l: 'Macuti' },
        { v: 'Laje Betão', l: 'Laje' },
        { v: 'Telha', l: 'Telha' },
        { v: 'Sem cobertura', l: 'Sem cobertura' },
      ])}
      ${renderOpts('estado', ['Bom', 'Razoável', 'Precário', { v: 'Em Obra', l: 'Em obra' }, { v: 'Ruína/Devoluto', l: 'Devoluto' }])}
    </div>

    <div class="field-line">
      <span class="field-label">Permeabilidade / acesso</span>
      ${renderOpts('permeabilidade', [
        { v: 'Total', l: 'Aberto' },
        { v: 'Semi-permeável', l: 'Semi-permeável' },
        { v: 'Opaco (Recinto)', l: 'Recinto murado' },
      ])}
    </div>

    <details class="detail-block">
      <summary>Implantação, exclusão e posse</summary>
      <div class="detail-inner">
        <div class="field-line">
          <span class="field-label">Implantação e afastamento</span>
          ${renderOpts('implantacao', ['Isolada', 'Quintal (Lwanhe)', { v: 'Banda/Geminada', l: 'Banda' }])}
          ${renderOpts('afastamento', ['0–2 m', '2–5 m', '> 5 m'])}
        </div>
        <div class="field-line">
          <span class="field-label">Vedação física</span>
          ${renderOpts('vedacao', ['Aberto', { v: 'Cerca Viva/Estacas', l: 'Cerca viva' }, 'Rede/Arame', { v: 'Muro Baixo', l: 'Muro baixo' }, { v: 'Muro Cego (>1.8m)', l: 'Muro cego >1.8m' }])}
        </div>
        <div class="field-line">
          <span class="field-label">Meios de exclusão observados</span>
          ${renderOpts('exclusao', ['Portaria/Guarda', { v: 'Placa DUAT/Privado', l: 'Placa DUAT' }, 'Preço/Cobrança', 'Bloqueio Praia/Rio', 'Exclusão Social'], true)}
        </div>
        <div class="field-line">
          <span class="field-label">Titularidade / feixe de direitos</span>
          ${renderOpts('titularidade', ['Família/Costumeiro', 'Privado Local', 'Investidor Externo', 'Público/Comunitário', 'Litígio'])}
        </div>
      </div>
    </details>

    <details class="detail-block">
      <summary>Infraestruturas, Albergo Diffuso e notas</summary>
      <div class="detail-inner">
        <div class="field-line">
          <span class="field-label">Infraestruturas e conforto</span>
          ${renderOpts('infra', ['EDM', 'Solar', 'Gerador', { v: 'Furo Próprio', l: 'Furo' }, 'Rede/Fontanário', { v: 'Sombra Arbórea', l: 'Sombra' }], true)}
        </div>
        <div class="field-line">
          <span class="field-label">Papel Albergo Diffuso</span>
          ${renderOpts('albergo', ['Nenhum', 'Unidade Central', 'Alojamento Retrofit', 'Nó Comunitário', 'Espaço Público'])}
        </div>
        <div class="field-line">
          <label class="field-label" for="bldg-notes">Notas de campo</label>
          <textarea id="bldg-notes" class="textarea-line" placeholder="Observações, conflitos, dimensões reais…">${draft.notas}</textarea>
        </div>
      </div>
    </details>
  `;
}

function bindUrbanParamsFields(body, draft, { onCommit, onFloors }) {
  body.querySelectorAll('.opt-row').forEach((wrap) => {
    const field = wrap.dataset.field;
    const multi = wrap.dataset.multi === '1';
    wrap.addEventListener('click', (e) => {
      const btn = e.target.closest('.opt-btn');
      if (!btn) return;
      const val = field === 'pisos' ? Number(btn.dataset.val) : btn.dataset.val;
      if (multi) {
        const i = draft[field].indexOf(val);
        if (i >= 0) {
          draft[field].splice(i, 1);
          btn.classList.remove('is-selected-multi');
        } else {
          draft[field].push(val);
          btn.classList.add('is-selected-multi');
        }
      } else {
        draft[field] = val;
        wrap.querySelectorAll('.opt-btn').forEach((c) => c.classList.remove('is-selected'));
        btn.classList.add('is-selected');
        if (field === 'pisos' && onFloors) onFloors(val);
      }
      onCommit();
    });
  });

  let notesTimer = null;
  document.getElementById('bldg-notes')?.addEventListener('input', () => {
    clearTimeout(notesTimer);
    notesTimer = setTimeout(onCommit, 350);
  });
}

function selectBuilding(idx, openForm = true) {
  state.selectedCustomId = null;
  state.selectedIdx = idx;
  const b = state.buildings[idx];
  updateSelectionBox(b);
  recolorAllBuildings();

  if (!openForm) return;
  const rec = getBuildingRecord(idx) || {};
  const floors = rec.pisos || 1;
  const cos = b.cosBase != null ? b.cosBase : (b.parcelAreaM2 ? +(b.footprintM2 / b.parcelAreaM2).toFixed(3) : null);
  const cas = cos != null ? +(cos * floors).toFixed(3) : null;

  const subText = `${b.footprintM2} m² · ${cos != null ? `COS ${cos} · CAS <span id="live-cas">${cas}</span>` : `${b.distCoastM} m costa`} · Eq. ${b.team}`;

  openDrawer('building', `${b.id} · ${b.equipName || b.daeName}`, subText, () => {
    const body = document.getElementById('drawer-body');
    const draft = {
      uso: rec.uso || (b.isEquip ? 'Equipamento' : ''),
      pisos: rec.pisos || 1,
      paredes: rec.paredes || '',
      cobertura: rec.cobertura || '',
      estado: rec.estado || '',
      implantacao: rec.implantacao || '',
      afastamento: rec.afastamento || '',
      vedacao: rec.vedacao || '',
      permeabilidade: rec.permeabilidade || '',
      exclusao: Array.isArray(rec.exclusao) ? [...rec.exclusao] : [],
      titularidade: rec.titularidade || '',
      infra: Array.isArray(rec.infra) ? [...rec.infra] : [],
      albergo: rec.albergo || 'Nenhum',
      notas: rec.notas || '',
    };

    const stampTxt = rec.updatedAt
      ? `Guardado às ${new Date(rec.updatedAt).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`
      : 'Por mapear (grava ao tocar)';

    body.innerHTML = `
      ${b.in100mZone ? `<div class="warn-line">Faixa costeira ≤ 100 m (${b.distCoastM} m) — verificar Lei de Terras</div>` : ''}
      <div class="field-line" style="flex-direction:row;justify-content:space-between;align-items:center;">
        <span class="muted-note num">${b.parcelId ? `Lote #${b.parcelId} (${b.parcelAreaM2} m²)` : `Rio ${b.distRiverM} m`}</span>
        <span class="save-stamp" id="bldg-save-stamp">${stampTxt}</span>
      </div>
      ${renderUrbanParamsFields(draft)}
      <div class="drawer-foot">
        <button type="button" class="text-tab" id="btn-bldg-radius" title="Medir raio 200 m">${ICONS.radius} Raio 200 m</button>
        <button type="button" class="text-tab" id="btn-bldg-undo" title="Desfazer última edição" ${state.undoStack.length ? '' : 'disabled'}>${ICONS.undo} Desfazer</button>
      </div>
    `;

    bindUrbanParamsFields(body, draft, {
      onCommit: () => {
        draft.notas = document.getElementById('bldg-notes').value.trim();
        saveBuildingRecord(idx, draft);
        const stampEl = document.getElementById('bldg-save-stamp');
        if (stampEl) {
          stampEl.textContent = `Guardado às ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`;
        }
        const undoBtn = document.getElementById('btn-bldg-undo');
        if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
      },
      onFloors: (val) => {
        updateBuildingHeight3D(idx, val);
        const liveCas = document.getElementById('live-cas');
        if (liveCas && cos != null) liveCas.textContent = (cos * val).toFixed(3);
      },
    });

    document.getElementById('btn-bldg-radius').addEventListener('click', () => {
      showRadiusRings(b.cx, b.cy, b.cz);
    });

    document.getElementById('btn-bldg-undo').addEventListener('click', () => {
      if (undoLastBuildingEdit()) selectBuilding(idx, true);
    });
  });
}

function estimateCoastAndRiver(x, z) {
  let best = null, bestD = Infinity;
  for (let i = 0; i < state.buildings.length; i++) {
    const b = state.buildings[i];
    const d = Math.hypot(b.cx - x, b.cz - z);
    if (d < bestD) { bestD = d; best = b; }
  }
  const distCoastM = best ? Math.max(0, Math.round(best.distCoastM)) : 500;
  const distRiverM = best ? Math.max(0, Math.round(best.distRiverM)) : 500;
  return { distCoastM, distRiverM, in100mZone: distCoastM <= 100 };
}

function createCustomBuildingAt(x, y, z) {
  const existing = Object.keys(state.surveyData.customBuildings || {}).length;
  const cid = 'CB_' + state.clientId + '_' + Date.now();
  const label = 'N' + String(existing + 1).padStart(3, '0');
  const wgs = threeToWgs84(x, z);
  const env = estimateCoastAndRiver(x, z);
  const cb = {
    id: cid,
    label,
    cx: +x.toFixed(2),
    cy: +y.toFixed(2),
    cz: +z.toFixed(2),
    lat: wgs.lat,
    lon: wgs.lon,
    widthM: 6,
    lengthM: 5,
    rotDeg: 0,
    footprintM2: 30,
    team: state.teamFilter === 'ALL' ? 'A' : state.teamFilter,
    distCoastM: env.distCoastM,
    distRiverM: env.distRiverM,
    in100mZone: env.in100mZone,
    uso: 'Habitacional',
    pisos: 1,
    paredes: '',
    cobertura: '',
    estado: '',
    implantacao: '',
    afastamento: '',
    vedacao: '',
    permeabilidade: '',
    exclusao: [],
    titularidade: '',
    infra: [],
    albergo: 'Nenhum',
    notas: '',
    updatedAt: new Date().toISOString(),
  };
  state.surveyData.customBuildings[cid] = cb;
  state.ownShard.customBuildings[cid] = cb;
  saveState();
  markShardMutated();
  rebuildCustomBuildings3D();
  updateTopStats();
  selectCustomBuilding(cid, true);
}

function saveCustomBuildingPatch(cid, patch) {
  const cur = state.surveyData.customBuildings[cid];
  if (!cur) return null;
  const updated = {
    ...cur,
    ...patch,
    team: state.teamFilter === 'ALL' ? (cur.team || 'A') : state.teamFilter,
    updatedAt: new Date().toISOString(),
  };
  updated.footprintM2 = +(Math.max(1, Number(updated.widthM) || 6) * Math.max(1, Number(updated.lengthM) || 5)).toFixed(1);
  state.surveyData.customBuildings[cid] = updated;
  state.ownShard.customBuildings[cid] = updated;
  saveState();
  markShardMutated();
  rebuildCustomBuildings3D();
  if (state.selectedCustomId === cid) updateSelectionBoxForCustom(updated);
  updateTopStats();
  return updated;
}

function selectCustomBuilding(cid, openForm = true) {
  const cb = state.surveyData.customBuildings[cid];
  if (!cb || cb._deleted) return;
  state.selectedIdx = null;
  state.selectedCustomId = cid;
  updateSelectionBoxForCustom(cb);
  recolorAllBuildings();

  if (!openForm) return;
  const subText = `<span id="cb-area">${cb.footprintM2}</span> m² · Adicionada em campo · Eq. ${cb.team}`;
  openDrawer('building', `${cb.label} · Nova construção`, subText, () => {
    const body = document.getElementById('drawer-body');
    const draft = {
      uso: cb.uso || '',
      pisos: cb.pisos || 1,
      paredes: cb.paredes || '',
      cobertura: cb.cobertura || '',
      estado: cb.estado || '',
      implantacao: cb.implantacao || '',
      afastamento: cb.afastamento || '',
      vedacao: cb.vedacao || '',
      permeabilidade: cb.permeabilidade || '',
      exclusao: Array.isArray(cb.exclusao) ? [...cb.exclusao] : [],
      titularidade: cb.titularidade || '',
      infra: Array.isArray(cb.infra) ? [...cb.infra] : [],
      albergo: cb.albergo || 'Nenhum',
      notas: cb.notas || '',
    };

    const stampTxt = `Guardado às ${new Date(cb.updatedAt).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`;

    body.innerHTML = `
      <div class="field-line" style="flex-direction:row;justify-content:space-between;align-items:center;">
        <span class="muted-note num">${cb.lat}, ${cb.lon}</span>
        <span class="save-stamp" id="bldg-save-stamp">${stampTxt}</span>
      </div>

      <div class="field-line">
        <span class="field-label">Dimensões (ajustável depois)</span>
        <div class="opt-row">
          <button type="button" class="opt-btn" data-dim="2,2">WC 2×2</button>
          <button type="button" class="opt-btn" data-dim="4,3">Anexo 4×3</button>
          <button type="button" class="opt-btn" data-dim="6,5">Casa 6×5</button>
          <button type="button" class="opt-btn" data-dim="10,7">Grande 10×7</button>
        </div>
        <div class="dim-grid">
          <label class="field-label">Larg. (m)<input id="cb-w" type="number" step="0.5" min="1" class="input-line num" value="${cb.widthM || 6}" /></label>
          <label class="field-label">Comp. (m)<input id="cb-l" type="number" step="0.5" min="1" class="input-line num" value="${cb.lengthM || 5}" /></label>
          <label class="field-label">Rot. (°)<input id="cb-rot" type="number" step="5" min="-180" max="180" class="input-line num" value="${cb.rotDeg || 0}" /></label>
        </div>
      </div>

      ${renderUrbanParamsFields(draft)}

      <div class="drawer-foot">
        <button type="button" class="text-tab" id="btn-bldg-radius" title="Medir raio 200 m">${ICONS.radius} Raio 200 m</button>
        <button type="button" class="text-danger-btn" id="btn-cb-delete">Remover casa</button>
      </div>
    `;

    const commitCustom = () => {
      draft.notas = document.getElementById('bldg-notes').value.trim();
      const wVal = Math.max(1, Number(document.getElementById('cb-w').value) || 6);
      const lVal = Math.max(1, Number(document.getElementById('cb-l').value) || 5);
      const rVal = Number(document.getElementById('cb-rot').value) || 0;
      const saved = saveCustomBuildingPatch(cid, {
        ...draft,
        widthM: wVal,
        lengthM: lVal,
        rotDeg: rVal,
      });
      const areaEl = document.getElementById('cb-area');
      if (areaEl && saved) areaEl.textContent = saved.footprintM2;
      const stampEl = document.getElementById('bldg-save-stamp');
      if (stampEl) stampEl.textContent = `Guardado às ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`;
    };

    bindUrbanParamsFields(body, draft, { onCommit: commitCustom });

    body.querySelectorAll('[data-dim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [dw, dl] = btn.dataset.dim.split(',').map(Number);
        document.getElementById('cb-w').value = dw;
        document.getElementById('cb-l').value = dl;
        commitCustom();
      });
    });

    ['cb-w', 'cb-l', 'cb-rot'].forEach((id) => {
      document.getElementById(id).addEventListener('input', commitCustom);
    });

    document.getElementById('btn-bldg-radius').addEventListener('click', () => {
      showRadiusRings(cb.cx, cb.cy, cb.cz);
    });

    document.getElementById('btn-cb-delete').addEventListener('click', () => {
      delete state.surveyData.customBuildings[cid];
      state.ownShard.customBuildings[cid] = { _deleted: true, updatedAt: new Date().toISOString() };
      state.selectedCustomId = null;
      updateSelectionBox(null);
      saveState();
      markShardMutated();
      rebuildCustomBuildings3D();
      updateTopStats();
      closeDrawer();
    });
  });
}

function undoLastBuildingEdit() {
  const last = state.undoStack.pop();
  if (!last) return false;
  const k = String(last.idx);
  const now = new Date().toISOString();
  if (last.prev) {
    const restored = { ...last.prev, updatedAt: now };
    state.surveyData.buildings[k] = restored;
    state.ownShard.buildings[k] = restored;
  } else {
    delete state.surveyData.buildings[k];
    state.ownShard.buildings[k] = { _deleted: true, updatedAt: now };
  }
  updateBuildingHeight3D(last.idx, last.prev?.pisos || null);
  saveState();
  markShardMutated();
  recolorAllBuildings();
  updateTopStats();
  return true;
}

function saveBuildingRecord(idx, patch) {
  const k = String(idx);
  const prev = state.surveyData.buildings[k] ? { ...state.surveyData.buildings[k] } : null;
  state.undoStack.push({ idx, prev });
  if (state.undoStack.length > 60) state.undoStack.shift();

  const b = state.buildings[idx];
  const merged = {
    ...(prev || {}),
    ...patch,
    team: state.teamFilter === 'ALL' ? b.team : state.teamFilter,
    updatedAt: new Date().toISOString(),
  };
  state.surveyData.buildings[k] = merged;
  state.ownShard.buildings[k] = merged;
  if (merged.pisos) updateBuildingHeight3D(idx, merged.pisos);
  saveState();
  markShardMutated();
  recolorAllBuildings();
  updateTopStats();
}

// ---------------------------------------------------------------------------
// Modo Pincel Rápido (Drawer)
// ---------------------------------------------------------------------------
function openBrushDrawer() {
  openDrawer('brush', 'Pincel', 'Toque num edifício para aplicar', () => {
    const body = document.getElementById('drawer-body');
    const itemsHtml = Object.entries(BRUSH_PRESETS).map(([k, pr]) => `
      <div class="list-row">
        <button type="button" class="opt-btn ${state.activeBrushKey === k ? 'is-selected' : ''}" data-preset="${k}">${pr.label}</button>
        <div class="muted-note">${pr.patch.paredes} · ${pr.patch.cobertura} · ${pr.patch.vedacao}</div>
      </div>
    `).join('');

    body.innerHTML = `
      ${itemsHtml}
      <div class="drawer-foot">
        <button type="button" class="text-tab" id="btn-brush-undo" title="Desfazer último" ${state.undoStack.length ? '' : 'disabled'}>${ICONS.undo} Desfazer (${state.undoStack.length})</button>
      </div>
    `;

    body.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeBrushKey = btn.dataset.preset;
        openBrushDrawer();
        updateModeBanner();
      });
    });

    document.getElementById('btn-brush-undo').addEventListener('click', () => {
      if (undoLastBuildingEdit()) openBrushDrawer();
    });
  });
}

// ---------------------------------------------------------------------------
// Ponto de Observação Urbana (Espaço Público / Vias / Conflitos)
// ---------------------------------------------------------------------------
function openUrbanPointDrawer(coords) {
  openDrawer('urbanPoint', 'Novo ponto', 'Espaço público e vias', () => {
    const body = document.getElementById('drawer-body');
    const effective = coords || (state.lastGps?.inBounds ? { x: state.lastGps.x, y: 8, z: state.lastGps.z } : null);
    const wgs = effective ? threeToWgs84(effective.x, effective.z) : { lat: '', lon: '' };
    const coordSrc = coords ? 'Maquete' : (effective ? `GPS ±${Math.round(state.lastGps.acc)} m` : '');
    body.innerHTML = `
      ${effective ? `<div class="muted-note num" style="padding:8px 0;border-bottom:1px solid var(--rule);">${coordSrc}: ${wgs.lat}, ${wgs.lon}</div>` : '<div class="warn-line">Toque no terreno/via na maquete 3D ou active o GPS.</div>'}
      <div class="field-line">
        <label class="field-label" for="up-cat">Categoria</label>
        <select id="up-cat" class="select-plain">
          <option value="Secção Viária & Caminhabilidade">Secção viária e caminhabilidade</option>
          <option value="Bloqueio de Servidão / Acesso Praia">Bloqueio de servidão ou acesso à praia/rio</option>
          <option value="Uso Costumeiro / Pesca / Convívio">Uso costumeiro (redes, lavagem, convívio)</option>
          <option value="Infraestrutura / Água / Lixo / Energia">Infraestrutura (fontanário, lixo, postes EDM)</option>
          <option value="Risco Ambiental / Erosão / Duna">Risco ambiental (erosão, duna, alagamento)</option>
          <option value="Área Molhada / Zona Alagadiça">Área molhada / zona alagadiça</option>
        </select>
      </div>
      <div class="field-line">
        <label class="field-label" for="up-width">Largura da via (m)</label>
        <input id="up-width" type="number" step="0.5" min="0" class="input-line" placeholder="ex: 4.5" />
      </div>
      <div class="field-line">
        <label class="field-label" for="up-surface">Pavimento</label>
        <select id="up-surface" class="select-plain">
          <option value="Areia Solta">Areia solta</option>
          <option value="Terra Batida">Terra batida</option>
          <option value="Asfalto/Pavê">Asfalto / Pavê</option>
          <option value="Passadiço">Passadiço</option>
        </select>
      </div>
      <div class="field-line">
        <label class="field-label" for="up-shade">Sombra arbórea</label>
        <select id="up-shade" class="select-plain">
          <option value="Nenhuma">Nenhuma (sol directo)</option>
          <option value="Parcial">Parcial</option>
          <option value="Boa">Boa (cajueiros / palmeiras)</option>
        </select>
      </div>
      <div class="field-line">
        <label class="field-label" for="up-conflict">Conflito 4x4 vs peão</label>
        <select id="up-conflict" class="select-plain">
          <option value="Baixo">Baixo / Só peões</option>
          <option value="Moderado">Moderado</option>
          <option value="Alto">Alto (risco / poeira)</option>
        </select>
      </div>
      <div class="field-line">
        <label class="field-label" for="up-notes">Observação</label>
        <textarea id="up-notes" class="textarea-line" placeholder="Ex: caminho tradicional para a praia fechado com arame farpado…"></textarea>
      </div>
      <div style="padding:12px 0;">
        <button type="button" class="btn-primary-flat" id="btn-save-up" ${effective ? '' : 'disabled'}>Gravar ponto</button>
      </div>
      <div class="field-line">
        <span class="field-label">Registados (${state.surveyData.urbanPoints.length})</span>
        ${state.surveyData.urbanPoints.slice().reverse().map((p) => `
          <div class="list-row">
            <div class="list-row-head"><span>${p.category}</span><span class="muted-note">Eq. ${p.team}</span></div>
            <div class="muted-note">${p.surface} · ${p.shade} ${p.widthM ? `· ${p.widthM} m` : ''}</div>
            ${p.notes ? `<div style="font-size:12.5px;">${p.notes}</div>` : ''}
          </div>
        `).join('') || '<span class="muted-note">Sem registos.</span>'}
      </div>
    `;

    document.getElementById('btn-save-up').addEventListener('click', () => {
      if (!effective) return;
      const point = {
        id: 'UP_' + state.clientId + '_' + Date.now(),
        category: document.getElementById('up-cat').value,
        widthM: document.getElementById('up-width').value || null,
        surface: document.getElementById('up-surface').value,
        shade: document.getElementById('up-shade').value,
        conflict: document.getElementById('up-conflict').value,
        notes: document.getElementById('up-notes').value.trim(),
        x: +effective.x.toFixed(2),
        y: +effective.y.toFixed(2),
        z: +effective.z.toFixed(2),
        lat: wgs.lat,
        lon: wgs.lon,
        team: state.teamFilter === 'ALL' ? 'A' : state.teamFilter,
        createdAt: new Date().toISOString(),
      };
      state.surveyData.urbanPoints.push(point);
      state.ownShard.urbanPoints.push(point);
      saveState();
      markShardMutated();
      rebuildUrbanPinsAndSurveyMarkers();
      openUrbanPointDrawer(null);
    });
  });
}

// ---------------------------------------------------------------------------
// Painel de Rotas (Equipa A ou Equipa B — formato compacto de campo)
// ---------------------------------------------------------------------------
function shortFocusLabel(text) {
  if (!text) return '';
  let clean = text.split(/[—–(+]/)[0].trim();
  let words = clean.split(/\s+/).slice(0, 5).join(' ');
  words = words.replace(/\s+(de|da|do|das|dos|para|por|em|no|na|nos|nas|com|e|a|o)$/i, '').trim();
  return words.length > 34 ? words.slice(0, 32).trim() + '…' : words;
}

function openRoutesDrawer() {
  openDrawer('routes', 'Rotas', '', () => {
    const body = document.getElementById('drawer-body');
    const activeTeam = state.teamFilter === 'ALL' ? state.routeDrawerTeam : state.teamFilter;
    const r = state.routes[activeTeam];
    const doneCnt = r.stops.filter((s) => isStopDone(s.id)).length;

    body.innerHTML = `
      <div class="route-head-row" style="border-left:2px solid ${r.color};padding-left:12px;">
        <div>
          ${state.teamFilter === 'ALL' ? `
            <div class="route-tabs">
              <button type="button" class="text-tab ${activeTeam === 'A' ? 'is-active' : ''}" data-rteam="A">Equipa A</button>
              <button type="button" class="text-tab ${activeTeam === 'B' ? 'is-active' : ''}" data-rteam="B">Equipa B</button>
            </div>
          ` : `<div style="font-size:13px;font-weight:500;">${r.name}</div>`}
          <div class="muted-note num">${(r.totalDistM / 1000).toFixed(1)} km · ${doneCnt}/${r.stops.length} paragens</div>
        </div>
        <div class="route-dl">
          <a class="text-tab" href="./exports/Rota_Equipa_${activeTeam}.kml" download title="Descarregar KML">KML</a>
          <a class="text-tab" href="./exports/Rota_Equipa_${activeTeam}.gpx" download title="Descarregar GPX">GPX</a>
        </div>
      </div>
      ${r.stops.map((st) => {
        const done = isStopDone(st.id);
        const cleanTitle = st.title.replace(/\s*\(Edificio_[^)]*\)/i, '').trim();
        return `
          <div class="list-row-inline" style="opacity:${done ? 0.48 : 1};">
            <div class="list-row-main">
              <div class="list-row-title"><span class="num" style="color:${r.color};">${st.id}</span> ${cleanTitle}</div>
              <div class="list-row-sub">${shortFocusLabel(st.focus)} · <span class="num">${st.time}</span></div>
            </div>
            <div class="row-icons">
              <button type="button" class="icon-tab" data-fly="${st.x},${st.y},${st.z}" aria-label="Centrar ${st.id}" title="Centrar 3D">${ICONS.target}</button>
              <button type="button" class="icon-tab ${done ? 'is-active' : ''}" data-stop-done="${st.id}" aria-label="Marcar ${st.id}" title="${done ? 'Concluída' : 'Marcar feita'}">${ICONS.check}</button>
            </div>
          </div>
        `;
      }).join('')}
    `;

    body.querySelectorAll('[data-rteam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.routeDrawerTeam = btn.dataset.rteam;
        openRoutesDrawer();
      });
    });

    body.querySelectorAll('[data-fly]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [x, y, z] = btn.dataset.fly.split(',').map(Number);
        flyCameraTo(x, y, z, 110);
      });
    });

    body.querySelectorAll('[data-stop-done]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.stopDone;
        const entry = { done: !isStopDone(id), updatedAt: new Date().toISOString() };
        state.surveyData.doneStops[id] = entry;
        state.ownShard.doneStops[id] = entry;
        saveState();
        markShardMutated();
        openRoutesDrawer();
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Painel de Micro-Inquéritos aos Cidadãos (4 Perfis LearnHarness)
// ---------------------------------------------------------------------------
const SURVEY_PROFILES = {
  residente: {
    label: 'Residente / Família (Quintal)',
    questions: [
      { id: 'tempo', q: 'Há quanto tempo reside em Macaneta?', opts: ['< 5 anos', '5–15 anos', '> 15 anos (nativo)'] },
      { id: 'agua_san', q: 'Fonte principal de água e saneamento', opts: ['Furo/Latrina melhorada', 'Fontanário/Rede', 'Precário/Salinizado'] },
      { id: 'acesso_praia', q: 'Perdeu caminhos tradicionais à praia ou rio?', opts: ['Sim, bloqueados', 'Parcialmente', 'Não'] },
      { id: 'albergo_quintal', q: 'Aceitaria reabilitar anexo no quintal via cooperativa para hospedar turistas?', opts: ['Sim, com regras claras', 'Talvez / Depende', 'Não (privacidade)'] },
      { id: 'governanca', q: 'Num projecto turístico comunitário, quem deve poder decidir regras e trocar quem gere?', opts: ['Associação comunitária', 'Líder/Conselho local', 'Operador privado', 'Município'] },
    ],
  },
  pescador: {
    label: 'Pescador / Marisqueira',
    questions: [
      { id: 'local', q: 'Onde desembarca e guarda redes/barco?', opts: ['Rio Incomáti', 'Praia / Arrasto', 'Ambos'] },
      { id: 'conflito_espaco', q: 'Sofre redução de espaço por muros/lodges?', opts: ['Sim, severa', 'Moderada', 'Sem conflito'] },
      { id: 'venda_direta', q: 'Consegue vender pescado directo aos lodges?', opts: ['Sim, regular', 'Às vezes', 'Não (intermediários)'] },
      { id: 'passeio_barco', q: 'Interesse em passeios de barco/pesca turística comunitária?', opts: ['Sim, muito', 'Talvez', 'Não'] },
    ],
  },
  trabalhador: {
    label: 'Comerciante / Trabalhador Turístico',
    questions: [
      { id: 'residencia', q: 'Reside em Macaneta ou vem de fora?', opts: ['Residente Macaneta', 'Marracuene Vila', 'Maputo / Outro'] },
      { id: 'vinculo', q: 'Vínculo e função principal', opts: ['Conta própria (barraca)', 'Empregado s/ contrato', 'Contrato formal'] },
      { id: 'entrave', q: 'Maior entrave urbano para trabalhar/atender turistas', opts: ['Vias de areia / acesso', 'Água / Energia EDM', 'Lixo / Saneamento'] },
    ],
  },
  visitante_gerente: {
    label: 'Visitante / Gerente de Lodge',
    questions: [
      { id: 'origem', q: 'Perfil principal de visitante/origem', opts: ['Maputo (fim-de-semana)', 'África do Sul', 'Internacional / Outro'] },
      { id: 'caminhabilidade', q: 'Caminharia 200–400 m pela aldeia entre serviços e praia?', opts: ['Sim, com sombra/guias', 'Só de viatura/4x4', 'Inseguro / Sem caminho'] },
      { id: 'integracao', q: 'Abertura para circuito integrado com artesanato/pesca local', opts: ['Alta', 'Média', 'Prefere recinto fechado'] },
    ],
  },
};

function openSurveysDrawer(activeProfile = 'residente') {
  openDrawer('surveys', 'Inquéritos', '4 perfis de campo', () => {
    const body = document.getElementById('drawer-body');
    const prof = SURVEY_PROFILES[activeProfile];
    const answers = {};

    body.innerHTML = `
      <div class="field-line">
        <label class="field-label" for="srv-profile">Perfil do entrevistado</label>
        <select id="srv-profile" class="select-plain">
          ${Object.entries(SURVEY_PROFILES).map(([k, v]) => `<option value="${k}" ${k === activeProfile ? 'selected' : ''}>${v.label}</option>`).join('')}
        </select>
      </div>

      ${prof.questions.map((item) => `
        <div class="field-line">
          <span class="field-label">${item.q}</span>
          <div class="opt-row" data-sq="${item.id}">
            ${item.opts.map((o) => `<button type="button" class="opt-btn" data-val="${o}">${o}</button>`).join('')}
          </div>
        </div>
      `).join('')}

      <div class="field-line">
        <label class="field-label" for="srv-notes">Citação ou observação</label>
        <textarea id="srv-notes" class="textarea-line" placeholder="Resumo da fala (anonimato preservado)…"></textarea>
      </div>

      <div style="padding:12px 0;">
        <button type="button" class="btn-primary-flat" id="btn-save-survey">Registar inquérito</button>
      </div>

      <div class="field-line">
        <span class="field-label">Registados (${state.surveyData.surveys.length})</span>
        ${state.surveyData.surveys.slice().reverse().map((sv) => `
          <div class="list-row">
            <div class="list-row-head">
              <span>${SURVEY_PROFILES[sv.profile]?.label || sv.profile}</span>
              <span class="muted-note">Eq. ${sv.team}</span>
            </div>
            <div class="muted-note">${Object.values(sv.answers || {}).join(' · ')}</div>
            ${sv.notes ? `<div style="font-size:12.5px;">"${sv.notes}"</div>` : ''}
          </div>
        `).join('') || '<span class="muted-note">Nenhum inquérito registado ainda.</span>'}
      </div>
    `;

    document.getElementById('srv-profile').addEventListener('change', (e) => {
      openSurveysDrawer(e.target.value);
    });

    body.querySelectorAll('[data-sq]').forEach((wrap) => {
      wrap.addEventListener('click', (e) => {
        const btn = e.target.closest('.opt-btn');
        if (!btn) return;
        answers[wrap.dataset.sq] = btn.dataset.val;
        wrap.querySelectorAll('.opt-btn').forEach((c) => c.classList.remove('is-selected'));
        btn.classList.add('is-selected');
      });
    });

    document.getElementById('btn-save-survey').addEventListener('click', () => {
      const gps = state.lastGps?.inBounds ? state.lastGps : null;
      const px = gps ? gps.x : controls.target.x;
      const py = gps ? 8 : controls.target.y;
      const pz = gps ? gps.z : controls.target.z;
      const wgs = gps ? { lat: gps.lat, lon: gps.lon } : threeToWgs84(px, pz);
      const sv = {
        id: 'SRV_' + state.clientId + '_' + Date.now(),
        profile: activeProfile,
        answers: { ...answers },
        notes: document.getElementById('srv-notes').value.trim(),
        x: +px.toFixed(2),
        y: +py.toFixed(2),
        z: +pz.toFixed(2),
        lat: +Number(wgs.lat).toFixed(6),
        lon: +Number(wgs.lon).toFixed(6),
        team: state.teamFilter === 'ALL' ? 'A' : state.teamFilter,
        createdAt: new Date().toISOString(),
      };
      state.surveyData.surveys.push(sv);
      state.ownShard.surveys.push(sv);
      saveState();
      markShardMutated();
      rebuildUrbanPinsAndSurveyMarkers();
      openSurveysDrawer(activeProfile);
    });
  });
}

// ---------------------------------------------------------------------------
// Painel de Resumo / Indicadores Urbanísticos ao Vivo
// ---------------------------------------------------------------------------
function openMetricsDrawer() {
  openDrawer('metrics', 'Resumo', 'Indicadores em curso', () => {
    const body = document.getElementById('drawer-body');
    const customList = Object.values(state.surveyData.customBuildings || {}).filter((c) => c && !c._deleted);
    const total = state.buildings.length + customList.length;
    const entries = Object.entries(state.surveyData.buildings);
    const allRecs = [...entries.map(([, r]) => r), ...customList];
    const mapped = allRecs.length;
    const mappedA = entries.filter(([i]) => state.buildings[Number(i)]?.team === 'A').length
      + customList.filter((c) => c.team === 'A').length;
    const mappedB = entries.filter(([i]) => state.buildings[Number(i)]?.team === 'B').length
      + customList.filter((c) => c.team === 'B').length;
    const totalA = state.buildings.filter((b) => b.team === 'A').length + customList.filter((c) => c.team === 'A').length;
    const totalB = total - totalA;

    const countBy = (fn) => {
      const acc = {};
      allRecs.forEach((rec) => {
        const k = fn(rec);
        if (k) acc[k] = (acc[k] || 0) + 1;
      });
      return Object.entries(acc).sort((a, b) => b[1] - a[1]);
    };

    const uses = countBy((r) => r.uso);
    const perms = countBy((r) => r.permeabilidade);
    const walls = countBy((r) => r.paredes);
    const albergo = countBy((r) => (r.albergo && r.albergo !== 'Nenhum' ? r.albergo : null));
    const in100 = state.buildings.filter((b) => b.in100mZone).length;
    const in100Mapped = entries.filter(([i]) => state.buildings[Number(i)]?.in100mZone).length;

    const renderBars = (list) => {
      if (!list.length) return '<span class="muted-note">Sem registos ainda.</span>';
      return list.map(([label, cnt]) => {
        const pct = Math.round((cnt / Math.max(1, mapped)) * 100);
        return `
          <div class="bar-row">
            <div class="bar-head"><span>${label}</span><span class="num">${cnt} (${pct}%)</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      }).join('');
    };

    body.innerHTML = `
      <div class="kpi-strip">
        <div><span class="kpi-label">Edifícios</span><span class="kpi-val num">${mapped} / ${total}</span></div>
        <div><span class="kpi-label">Adicionados</span><span class="kpi-val num">${customList.length}</span></div>
        <div><span class="kpi-label">Inquéritos</span><span class="kpi-val num">${state.surveyData.surveys.length}</span></div>
      </div>

      <div class="field-line">
        <div class="bar-row">
          <div class="bar-head"><span>Equipa A (Norte e Rio)</span><span class="num">${mappedA} / ${totalA}</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round(mappedA / totalA * 100)}%;background:var(--data-blue)"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-head"><span>Equipa B (Costa e Núcleo)</span><span class="num">${mappedB} / ${totalB}</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round(mappedB / totalB * 100)}%;background:var(--data-red)"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-head"><span>Faixa costeira ≤ 100 m</span><span class="num">${in100Mapped} / ${in100}</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round(in100Mapped / Math.max(1, in100) * 100)}%"></div></div>
        </div>
      </div>

      <div class="field-line"><span class="field-label">Uso do solo</span>${renderBars(uses)}</div>
      <div class="field-line"><span class="field-label">Permeabilidade e recintos</span>${renderBars(perms)}</div>
      <div class="field-line"><span class="field-label">Paredes</span>${renderBars(walls)}</div>
      <div class="field-line"><span class="field-label">Potencial Albergo Diffuso</span>${renderBars(albergo)}</div>
    `;
  });
}

// ---------------------------------------------------------------------------
// Gestão do Painel Lateral, Modos e Câmara
// ---------------------------------------------------------------------------
function openDrawer(tab, title, subHtml, renderFn) {
  state.drawerTab = tab;
  document.getElementById('drawer-title').textContent = title;
  document.getElementById('drawer-sub').innerHTML = subHtml || '';
  document.getElementById('side-drawer').hidden = false;
  document.querySelectorAll('[data-drawer]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.drawer === tab);
  });
  renderFn();
  handleResize();
}

function closeDrawer() {
  state.drawerTab = null;
  document.getElementById('side-drawer').hidden = true;
  document.querySelectorAll('[data-drawer]').forEach((b) => b.classList.remove('is-active'));
  handleResize();
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === mode));
  updateModeBanner();
  if (mode === 'brush') openBrushDrawer();
  else if (mode === 'urbanPoint') openUrbanPointDrawer(state.pendingPointPos);
}

function updateModeBanner(gpsNotice = null) {
  const banner = document.getElementById('mode-banner');
  if (gpsNotice) {
    banner.hidden = false;
    banner.innerHTML = gpsNotice;
    return;
  }
  if (state.mode === 'inspect') {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  if (state.mode === 'brush') {
    banner.innerHTML = `Pincel: <strong>${BRUSH_PRESETS[state.activeBrushKey].label}</strong> — toque num edifício.`;
  } else if (state.mode === 'urbanPoint') {
    banner.innerHTML = `<strong>+ Ponto:</strong> toque no terreno ou via 3D.`;
  } else if (state.mode === 'addBuilding') {
    const gpsBtn = state.lastGps?.inBounds
      ? ` <button type="button" class="text-tab" id="btn-add-bldg-gps" style="margin-left:8px;">Usar GPS</button>`
      : '';
    banner.innerHTML = `<strong>+ Casa:</strong> toque no terreno 3D.${gpsBtn}`;
    document.getElementById('btn-add-bldg-gps')?.addEventListener('click', () => {
      if (state.lastGps?.inBounds) createCustomBuildingAt(state.lastGps.x, 8, state.lastGps.z);
    });
  } else if (state.mode === 'radius') {
    banner.innerHTML = `<strong>Raio 200 m:</strong> toque num edifício ou terreno.`;
  }
}

function updateLegend() {
  const el = document.getElementById('legend-items');
  const items = COLOR_SCHEMES[state.colorMode] || [];
  el.innerHTML = items.map(([lbl, hex]) => `
    <span class="legend-item"><span class="legend-swatch" style="background:${hex}"></span>${lbl}</span>
  `).join('');
}

function updateTopStats() {
  const baseCnt = Object.keys(state.surveyData.buildings).length;
  const customCnt = Object.values(state.surveyData.customBuildings || {}).filter((c) => c && !c._deleted).length;
  document.getElementById('top-progress').textContent = `${baseCnt + customCnt}/${state.buildings.length + customCnt}`;
}

function flyCameraTo(x, y, z, dist = 240) {
  controls.target.set(x, y, z);
  camera.position.set(x + dist * 0.7, y + dist * 0.85, z + dist * 0.85);
  controls.update();
}

function setTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  const bgHex = theme === 'dark' ? '#0F1012' : '#EBEAE4';
  scene.background = new THREE.Color(bgHex);
  if (scene.fog) scene.fog.color.set(bgHex);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#151618' : '#F3F2EE');
  const tBtn = document.getElementById('btn-theme');
  if (tBtn) {
    const lbl = theme === 'dark' ? 'Tema claro' : 'Tema escuro';
    tBtn.setAttribute('aria-label', lbl);
    tBtn.setAttribute('title', lbl);
  }
  recolorAllBuildings();
  saveState();
}

// ---------------------------------------------------------------------------
// Exportação JSON, GeoJSON (QGIS), CSV e Fusão Equipa A + B
// ---------------------------------------------------------------------------
function downloadBlob(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportBackupJson() {
  const payload = {
    app: 'Macaneta_3D_Campo',
    version: 1,
    exportedAt: new Date().toISOString(),
    data: state.surveyData,
  };
  downloadBlob(`macaneta_campo_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2));
}

function exportGeoJson() {
  const [ox, oy] = state.meta.originUtm;
  const features = state.buildings.map((b) => {
    const rec = getBuildingRecord(b.idx) || {};
    const pisos = rec.pisos || 1;
    const cos = b.cosBase != null ? b.cosBase : (b.parcelAreaM2 ? +(b.footprintM2 / b.parcelAreaM2).toFixed(3) : null);
    const ring = b.ringLocal.map(([lx, ly]) => {
      const { lat, lon } = threeToWgs84(lx, -ly);
      return [lon, lat];
    });
    if (ring.length) ring.push(ring[0]);
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        id: b.id,
        daeName: b.daeName,
        equipName: b.equipName,
        sector: b.sector,
        team: rec.team || b.team,
        mapeado: Boolean(rec.updatedAt),
        footprintM2: b.footprintM2,
        parcelId: b.parcelId,
        parcelAreaM2: b.parcelAreaM2,
        cos,
        cas: cos != null ? +(cos * pisos).toFixed(3) : null,
        distCoastM: b.distCoastM,
        in100mZone: b.in100mZone,
        uso: rec.uso || null,
        pisos,
        paredes: rec.paredes || null,
        cobertura: rec.cobertura || null,
        estado: rec.estado || null,
        implantacao: rec.implantacao || null,
        afastamento: rec.afastamento || null,
        vedacao: rec.vedacao || null,
        permeabilidade: rec.permeabilidade || null,
        exclusao: (rec.exclusao || []).join('; '),
        titularidade: rec.titularidade || null,
        infra: (rec.infra || []).join('; '),
        albergo: rec.albergo || null,
        notas: rec.notas || null,
      },
    };
  });

  Object.values(state.surveyData.customBuildings || {}).forEach((cb) => {
    if (!cb || cb._deleted) return;
    const ring = getCustomBuildingRingLocal(cb).map(([lx, ly]) => {
      const { lat, lon } = threeToWgs84(lx, -ly);
      return [lon, lat];
    });
    if (ring.length) ring.push(ring[0]);
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        id: cb.label,
        daeName: 'Adicionado em campo',
        equipName: null,
        sector: 'Campo',
        team: cb.team || 'A',
        mapeado: true,
        footprintM2: cb.footprintM2,
        parcelId: null,
        parcelAreaM2: null,
        cos: null,
        cas: null,
        distCoastM: cb.distCoastM ?? null,
        in100mZone: Boolean(cb.in100mZone),
        uso: cb.uso || null,
        pisos: cb.pisos || 1,
        paredes: cb.paredes || null,
        cobertura: cb.cobertura || null,
        estado: cb.estado || null,
        implantacao: cb.implantacao || null,
        afastamento: cb.afastamento || null,
        vedacao: cb.vedacao || null,
        permeabilidade: cb.permeabilidade || null,
        exclusao: (cb.exclusao || []).join('; '),
        titularidade: cb.titularidade || null,
        infra: (cb.infra || []).join('; '),
        albergo: cb.albergo || null,
        notas: cb.notas || null,
      },
    });
  });

  (state.wetlands || []).forEach((wl) => {
    const poly = wl.polygonXZ || [];
    if (poly.length < 3) return;
    const ring = poly.map(([px, pz]) => {
      const { lat, lon } = threeToWgs84(px, pz);
      return [lon, lat];
    });
    ring.push(ring[0]);
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { id: wl.id, name: wl.name, kind: wl.kind, waterLevelY: wl.waterLevelY },
    });
  });

  downloadBlob('levantamento_macaneta.geojson', JSON.stringify({ type: 'FeatureCollection', features }), 'application/geo+json');
}

function toCsv(headers, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

function exportBuildingsCsv() {
  const headers = [
    'id', 'daeName', 'equipName', 'sector', 'team', 'mapeado', 'footprintM2', 'parcelId',
    'parcelAreaM2', 'cos', 'cas', 'distCoastM', 'in100mZone', 'lat', 'lon',
    'uso', 'pisos', 'paredes', 'cobertura', 'estado', 'implantacao', 'afastamento',
    'vedacao', 'permeabilidade', 'exclusao', 'titularidade', 'infra', 'albergo', 'notas',
  ];
  const rows = state.buildings.map((b) => {
    const rec = getBuildingRecord(b.idx) || {};
    const pisos = rec.pisos || 1;
    const cos = b.cosBase != null ? b.cosBase : (b.parcelAreaM2 ? +(b.footprintM2 / b.parcelAreaM2).toFixed(3) : '');
    const cas = cos !== '' ? +(cos * pisos).toFixed(3) : '';
    return [
      b.id, b.daeName, b.equipName, b.sector, rec.team || b.team, rec.updatedAt ? 'Sim' : 'Não',
      b.footprintM2, b.parcelId || '', b.parcelAreaM2 || '', cos, cas, b.distCoastM,
      b.in100mZone ? 'Sim' : 'Não', b.lat, b.lon, rec.uso || '', pisos, rec.paredes || '',
      rec.cobertura || '', rec.estado || '', rec.implantacao || '', rec.afastamento || '',
      rec.vedacao || '', rec.permeabilidade || '', (rec.exclusao || []).join('; '),
      rec.titularidade || '', (rec.infra || []).join('; '), rec.albergo || '', rec.notas || '',
    ];
  });
  Object.values(state.surveyData.customBuildings || {}).forEach((cb) => {
    if (!cb || cb._deleted) return;
    rows.push([
      cb.label, 'Adicionado em campo', '', 'Campo', cb.team || 'A', 'Sim',
      cb.footprintM2, '', '', '', '', cb.distCoastM ?? '',
      cb.in100mZone ? 'Sim' : 'Não', cb.lat, cb.lon, cb.uso || '', cb.pisos || 1, cb.paredes || '',
      cb.cobertura || '', cb.estado || '', cb.implantacao || '', cb.afastamento || '',
      cb.vedacao || '', cb.permeabilidade || '', (cb.exclusao || []).join('; '),
      cb.titularidade || '', (cb.infra || []).join('; '), cb.albergo || '', cb.notas || '',
    ]);
  });
  downloadBlob('edificios_urbanismo_macaneta.csv', toCsv(headers, rows), 'text/csv;charset=utf-8');
}

function exportUrbanPointsCsv() {
  const headers = ['id', 'team', 'category', 'widthM', 'surface', 'shade', 'conflict', 'lat', 'lon', 'notes', 'createdAt'];
  const rows = state.surveyData.urbanPoints.map((p) => [
    p.id, p.team, p.category, p.widthM || '', p.surface, p.shade, p.conflict, p.lat, p.lon, p.notes || '', p.createdAt,
  ]);
  downloadBlob('pontos_urbanos_macaneta.csv', toCsv(headers, rows), 'text/csv;charset=utf-8');
}

function exportSurveysCsv() {
  const headers = ['id', 'team', 'profile', 'answers', 'notes', 'lat', 'lon', 'createdAt'];
  const rows = state.surveyData.surveys.map((s) => [
    s.id, s.team, s.profile, JSON.stringify(s.answers || {}), s.notes || '', s.lat, s.lon, s.createdAt,
  ]);
  downloadBlob('inqueritos_cidadaos_macaneta.csv', toCsv(headers, rows), 'text/csv;charset=utf-8');
}

function mergeOtherTeamJson(file) {
  const statusEl = document.getElementById('merge-status');
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const incoming = parsed.data || parsed;
      let addedB = 0, updatedB = 0, addedP = 0, addedS = 0;

      Object.entries(incoming.buildings || {}).forEach(([k, inc]) => {
        const cur = state.surveyData.buildings[k];
        if (!cur) {
          state.surveyData.buildings[k] = inc;
          state.ownShard.buildings[k] = inc;
          addedB++;
        } else if ((inc.updatedAt || '') > (cur.updatedAt || '')) {
          state.surveyData.buildings[k] = inc;
          state.ownShard.buildings[k] = inc;
          updatedB++;
        }
      });

      Object.entries(incoming.customBuildings || {}).forEach(([cid, inc]) => {
        const cur = state.surveyData.customBuildings[cid];
        if (!cur || (inc.updatedAt || '') > (cur.updatedAt || '')) {
          state.surveyData.customBuildings[cid] = inc;
          state.ownShard.customBuildings[cid] = inc;
          if (!cur && !inc._deleted) addedB++;
        }
      });

      const seenP = new Set(state.surveyData.urbanPoints.map((p) => p.id));
      (incoming.urbanPoints || []).forEach((p) => {
        if (!seenP.has(p.id)) {
          state.surveyData.urbanPoints.push(p);
          state.ownShard.urbanPoints.push(p);
          addedP++;
        }
      });

      const seenS = new Set(state.surveyData.surveys.map((s) => s.id));
      (incoming.surveys || []).forEach((s) => {
        if (!seenS.has(s.id)) {
          state.surveyData.surveys.push(s);
          state.ownShard.surveys.push(s);
          addedS++;
        }
      });

      Object.entries(incoming.doneStops || {}).forEach(([k, v]) => {
        const norm = normalizeStopEntry(v);
        if (norm.done) {
          state.surveyData.doneStops[k] = norm;
          state.ownShard.doneStops[k] = norm;
        }
      });

      applySavedBuildingHeights();
      rebuildCustomBuildings3D();
      rebuildUrbanPinsAndSurveyMarkers();
      recolorAllBuildings();
      saveState();
      markShardMutated();
      updateTopStats();
      statusEl.textContent = `Fusão concluída: +${addedB} edifícios novos, ${updatedB} actualizados, +${addedP} pontos urbanos, +${addedS} inquéritos.`;
    } catch (err) {
      statusEl.textContent = `Erro ao ler JSON: ${err.message}`;
    }
  };
  reader.readAsText(file);
}

// ---------------------------------------------------------------------------
// Interacção Pointer / Raycaster (Clique vs Orbit)
// ---------------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let downPos = null;

canvas.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener('pointermove', (e) => {
  if (!buildingsMesh) return;
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const tip = document.getElementById('hover-tip');

  const cHits = layers.customBuildings.children.length
    ? raycaster.intersectObjects(layers.customBuildings.children, false)
    : [];
  if (cHits.length) {
    const cid = cHits[0].object.userData.customId;
    const cb = state.surveyData.customBuildings[cid];
    if (cb && !cb._deleted) {
      tip.hidden = false;
      tip.style.left = `${e.clientX - rect.left + 12}px`;
      tip.style.top = `${e.clientY - rect.top - 10}px`;
      tip.textContent = `${cb.label} · Adicionada · ${cb.footprintM2}m²${cb.uso ? ` · ${cb.uso}` : ''}`;
      canvas.style.cursor = 'pointer';
      return;
    }
  }

  const hits = raycaster.intersectObject(buildingsMesh, false);
  if (hits.length) {
    const bIdx = triToBldg[hits[0].faceIndex];
    const b = state.buildings[bIdx];
    const rec = getBuildingRecord(bIdx);
    tip.hidden = false;
    tip.style.left = `${e.clientX - rect.left + 12}px`;
    tip.style.top = `${e.clientY - rect.top - 10}px`;
    tip.textContent = `${b.id} · ${b.equipName || b.daeName} · ${b.footprintM2}m²${rec?.uso ? ` · ${rec.uso}` : ''}`;
    canvas.style.cursor = 'pointer';
  } else {
    tip.hidden = true;
    canvas.style.cursor = state.mode === 'urbanPoint' || state.mode === 'radius' || state.mode === 'addBuilding' ? 'crosshair' : 'grab';
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (!downPos || !buildingsMesh) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 6) return; // foi rotação/pan, não clique

  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);

  if (state.mode === 'urbanPoint') {
    const targets = [terrainMesh, ...layers.roads.children].filter(Boolean);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length) {
      const p = hits[0].point;
      state.pendingPointPos = { x: p.x, y: p.y, z: p.z };
      openUrbanPointDrawer(state.pendingPointPos);
    }
    return;
  }

  if (state.mode === 'addBuilding') {
    const targets = [terrainMesh, ...layers.roads.children].filter(Boolean);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length) {
      const p = hits[0].point;
      createCustomBuildingAt(p.x, p.y, p.z);
    }
    return;
  }

  if (state.mode === 'radius') {
    const targets = [...layers.customBuildings.children, buildingsMesh, terrainMesh].filter(Boolean);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length) {
      const p = hits[0].point;
      showRadiusRings(p.x, p.y, p.z);
    }
    return;
  }

  const cHits = layers.customBuildings.children.length
    ? raycaster.intersectObjects(layers.customBuildings.children, false)
    : [];
  const bHits = raycaster.intersectObject(buildingsMesh, false);

  if (cHits.length && (!bHits.length || cHits[0].distance <= bHits[0].distance)) {
    const cid = cHits[0].object.userData.customId;
    if (state.mode === 'brush') {
      const preset = BRUSH_PRESETS[state.activeBrushKey];
      saveCustomBuildingPatch(cid, preset.patch);
      selectCustomBuilding(cid, false);
      openBrushDrawer();
    } else {
      selectCustomBuilding(cid, true);
    }
    return;
  }

  if (bHits.length) {
    const bIdx = triToBldg[bHits[0].faceIndex];
    if (state.mode === 'brush') {
      const preset = BRUSH_PRESETS[state.activeBrushKey];
      saveBuildingRecord(bIdx, preset.patch);
      selectBuilding(bIdx, false);
      openBrushDrawer();
    } else {
      selectBuilding(bIdx, true);
    }
  }
});

// ---------------------------------------------------------------------------
// Bindings de Interface & Compliance Dialog/Popover
// ---------------------------------------------------------------------------
function bindUI() {
  // Equipa A / B / Ambos
  document.querySelectorAll('[data-team]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.teamFilter = btn.dataset.team;
      document.querySelectorAll('[data-team]').forEach((b) => b.classList.toggle('is-active', b === btn));
      if (state.teamFilter === 'A') {
        layers.routeA.visible = true;
        layers.routeB.visible = false;
      } else if (state.teamFilter === 'B') {
        layers.routeA.visible = false;
        layers.routeB.visible = true;
      } else {
        layers.routeA.visible = true;
        layers.routeB.visible = true;
      }
      recolorAllBuildings();
      if (state.drawerTab === 'routes') openRoutesDrawer();
    });
  });

  // Modos
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  // Separadores do Drawer (inclui botões desktop e menu móvel)
  document.querySelectorAll('[data-drawer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.drawer;
      const mobPop = document.getElementById('mobile-popover');
      if (mobPop && mobPop.matches(':popover-open') && mobPop.hidePopover) mobPop.hidePopover();
      if (state.drawerTab === tab) {
        closeDrawer();
        return;
      }
      if (tab === 'routes') openRoutesDrawer();
      else if (tab === 'surveys') openSurveysDrawer();
      else if (tab === 'metrics') openMetricsDrawer();
    });
  });

  document.getElementById('btn-close-drawer').addEventListener('click', closeDrawer);

  // Atalhos de teclado
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof Element && e.target.matches('input, textarea, select')) return;
    if (e.key === 'Escape') closeDrawer();
    if (e.key === '1') setMode('inspect');
    if (e.key === '2') setMode('brush');
    if (e.key === '3') setMode('urbanPoint');
    if (e.key === '4') setMode('radius');
    if (e.key === '5') setMode('addBuilding');
  });

  // Câmara presets
  document.getElementById('cam-plan').addEventListener('click', () => {
    controls.target.set(0, 12, 120);
    camera.position.set(0, 1850, 121);
    controls.update();
  });
  document.getElementById('cam-iso').addEventListener('click', () => {
    controls.target.set(0, 12, 120);
    camera.position.set(780, 740, 920);
    controls.update();
  });
  document.getElementById('cam-persp').addEventListener('click', () => {
    controls.target.set(120, 12, -20);
    camera.position.set(320, 95, 210);
    controls.update();
  });
  // GPS Vivo para Android e iOS (watchPosition + orientação por bússola + fallback)
  let gpsConeMesh = null;
  let orientationBound = false;
  let gpsCenteredOnce = false;

  const updateGpsOrientation = (e) => {
    let headingDeg = null;
    if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
      headingDeg = e.webkitCompassHeading; // iOS Safari
    } else if (e.alpha != null && Number.isFinite(e.alpha)) {
      headingDeg = (360 - e.alpha) % 360; // Android Chrome / absolute
    }
    if (headingDeg == null) return;
    state.gpsHeading = headingDeg;
    if (gpsConeMesh) {
      gpsConeMesh.rotation.y = -(headingDeg * Math.PI) / 180;
    }
  };

  const renderGpsMarker = (x, z, accM) => {
    while (layers.gpsMarker.children.length) layers.gpsMarker.remove(layers.gpsMarker.children[0]);
    const r = Math.min(80, Math.max(8, accM || 12));

    const accRingGeo = new THREE.RingGeometry(Math.max(4, r - 0.8), r, 32);
    accRingGeo.rotateX(-Math.PI / 2);
    const accRing = new THREE.Mesh(
      accRingGeo,
      new THREE.MeshBasicMaterial({ color: '#2F5D8C', transparent: true, opacity: 0.4, side: THREE.DoubleSide })
    );
    accRing.position.set(x, 4.2, z);

    const dot = new THREE.Mesh(
      new THREE.CylinderGeometry(3.2, 3.2, 18, 16),
      new THREE.MeshBasicMaterial({ color: '#2F5D8C' })
    );
    dot.position.set(x, 12, z);

    // Cone de direcção da bússola (aponta Norte = -Z por omissão)
    const coneShape = new THREE.Shape();
    coneShape.moveTo(0, 0);
    coneShape.lineTo(-9, 26);
    coneShape.lineTo(9, 26);
    coneShape.closePath();
    const coneGeo = new THREE.ShapeGeometry(coneShape);
    coneGeo.rotateX(Math.PI / 2);
    gpsConeMesh = new THREE.Mesh(
      coneGeo,
      new THREE.MeshBasicMaterial({ color: '#2F5D8C', transparent: true, opacity: 0.28, side: THREE.DoubleSide })
    );
    gpsConeMesh.position.set(x, 4.4, z);
    if (state.gpsHeading != null) gpsConeMesh.rotation.y = -(state.gpsHeading * Math.PI) / 180;

    layers.gpsMarker.add(accRing, dot, gpsConeMesh);
  };

  const stopGps = () => {
    if (state.gpsWatchId != null) {
      navigator.geolocation.clearWatch(state.gpsWatchId);
      state.gpsWatchId = null;
    }
    state.gpsActive = false;
    state.lastGps = null;
    gpsCenteredOnce = false;
    while (layers.gpsMarker.children.length) layers.gpsMarker.remove(layers.gpsMarker.children[0]);
    gpsConeMesh = null;
    document.getElementById('cam-gps')?.classList.remove('is-gps-live');
    updateModeBanner();
  };

  const handleGpsPosition = (pos) => {
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;
    const acc = Math.round(pos.coords.accuracy || 10);
    const { x, z } = wgs84ToThree(lat, lon);
    const inBounds = Math.abs(x) <= 2800 && Math.abs(z) <= 2800;
    state.lastGps = { lat, lon, acc, x, z, inBounds };
    if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading) && !orientationBound) {
      state.gpsHeading = pos.coords.heading;
    }

    if (inBounds) {
      renderGpsMarker(x, z, acc);
      if (!gpsCenteredOnce) {
        flyCameraTo(x, 12, z, 150);
        gpsCenteredOnce = true;
      }
      updateModeBanner(`<strong>GPS activo</strong> (±${acc} m) · toque de novo para desactivar.`);
    } else {
      updateModeBanner(`<strong>GPS ±${acc} m</strong> — fora de Macaneta (<span class="num">${lat.toFixed(4)}, ${lon.toFixed(4)}</span>).`);
    }
  };

  const startWatch = (highAcc) => {
    if (state.gpsWatchId != null) navigator.geolocation.clearWatch(state.gpsWatchId);
    state.gpsWatchId = navigator.geolocation.watchPosition(
      handleGpsPosition,
      (err) => {
        if (highAcc && (err.code === 2 || err.code === 3)) {
          startWatch(false);
          return;
        }
        const msg = err.code === 1
          ? 'Permissão GPS negada — verifique Definições do browser.'
          : 'Sinal GPS indisponível (aguarde ao ar livre).';
        updateModeBanner(`<strong>GPS:</strong> ${msg}`);
        document.getElementById('cam-gps')?.classList.remove('is-gps-live');
        state.gpsActive = false;
      },
      { enableHighAccuracy: highAcc, maximumAge: 5000, timeout: highAcc ? 9000 : 12000 }
    );
  };

  const toggleGps = () => {
    if (state.gpsActive) {
      stopGps();
      return;
    }
    if (!navigator.geolocation) {
      updateModeBanner('<strong>GPS:</strong> geolocalização não suportada neste dispositivo.');
      return;
    }
    state.gpsActive = true;
    gpsCenteredOnce = false;
    document.getElementById('cam-gps')?.classList.add('is-gps-live');
    updateModeBanner('<strong>GPS:</strong> a localizar satélite…');

    // Pedir permissão de bússola no iOS 13+ dentro do gesto de clique
    if (!orientationBound && typeof DeviceOrientationEvent !== 'undefined') {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        DeviceOrientationEvent.requestPermission()
          .then((res) => {
            if (res === 'granted') {
              window.addEventListener('deviceorientation', updateGpsOrientation, true);
              orientationBound = true;
            }
          })
          .catch(() => {});
      } else {
        const evt = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
        window.addEventListener(evt, updateGpsOrientation, true);
        orientationBound = true;
      }
    }
    startWatch(true);
  };

  document.getElementById('cam-gps').addEventListener('click', toggleGps);

  // Modo de coloração
  document.getElementById('color-mode').addEventListener('change', (e) => {
    state.colorMode = e.target.value;
    recolorAllBuildings();
    updateLegend();
  });

  // Camadas toggle
  document.querySelectorAll('[data-layer]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const k = cb.dataset.layer;
      if (k === 'landmarks') {
        labelAnchors.forEach((a) => {
          if (a.kind === 'equip') a.el.style.display = cb.checked ? '' : 'none';
        });
      } else if (layers[k]) {
        layers[k].visible = cb.checked;
      }
    });
  });

  // Tema Claro/Escuro
  document.getElementById('btn-theme').addEventListener('click', () => {
    setTheme(state.theme === 'light' ? 'dark' : 'light');
  });
  document.getElementById('btn-theme-mobile')?.addEventListener('click', () => {
    setTheme(state.theme === 'light' ? 'dark' : 'light');
    document.getElementById('mobile-popover')?.hidePopover?.();
  });

  // Modal nativo Exportar / Fundir (<dialog>) conforme modern-web-guidance
  const syncDialog = document.getElementById('sync-dialog');
  document.getElementById('btn-open-sync').addEventListener('click', () => {
    syncDialog.showModal();
  });
  document.getElementById('btn-open-sync-mobile')?.addEventListener('click', () => {
    document.getElementById('mobile-popover')?.hidePopover?.();
    syncDialog.showModal();
  });
  syncDialog.addEventListener('close', () => {
    syncDialog.returnValue = '';
  });
  // Fallback light dismiss quando closedBy não é suportado
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = syncDialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    syncDialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    syncDialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) syncDialog.close(); });
  }

  // Fallback simples para popover se não suportado nativamente
  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    const pop = document.getElementById('layers-popover');
    const trig = document.querySelector('[popovertarget="layers-popover"]');
    trig.addEventListener('click', () => {
      pop.classList.toggle(':popover-open');
    });
  }

  document.getElementById('btn-sync-status')?.addEventListener('click', () => {
    syncNow({ pushIfDirty: true });
  });
  document.getElementById('btn-force-sync')?.addEventListener('click', () => {
    syncNow({ pushIfDirty: true });
  });

  window.addEventListener('online', () => {
    syncNow({ pushIfDirty: true });
  });
  window.addEventListener('offline', () => {
    updateSyncUi('offline');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncNow({ pushIfDirty: true });
  });
  window.addEventListener('pagehide', () => {
    if (state.syncDirty && navigator.onLine && navigator.sendBeacon) {
      navigator.sendBeacon('/api/sync', JSON.stringify({ clientId: state.clientId, shard: state.ownShard }));
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      syncNow({ pushIfDirty: true });
    }
  }, 45000);

  document.getElementById('btn-exp-json').addEventListener('click', exportBackupJson);
  document.getElementById('btn-exp-geojson').addEventListener('click', exportGeoJson);
  document.getElementById('btn-exp-csv-bldgs').addEventListener('click', exportBuildingsCsv);
  document.getElementById('btn-exp-csv-points').addEventListener('click', exportUrbanPointsCsv);
  document.getElementById('btn-exp-csv-surveys').addEventListener('click', exportSurveysCsv);

  document.getElementById('file-merge-json').addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) mergeOtherTeamJson(e.target.files[0]);
  });

  document.getElementById('btn-reset-local').addEventListener('click', () => {
    if (!confirm('Limpar a cache local deste dispositivo? Os dados já sincronizados permanecem na nuvem.')) return;
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(SYNC_SHARD_KEY);
    location.reload();
  });
}

// ---------------------------------------------------------------------------
// Loop de Renderização & Projecção de Rótulos
// ---------------------------------------------------------------------------
const tmpVec = new THREE.Vector3();

function updateLabels() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const camDist = camera.position.distanceTo(controls.target);
  const placedBoxes = [];

  for (let i = 0; i < labelAnchors.length; i++) {
    const a = labelAnchors[i];
    if (a.kind === 'stopA' && !layers.routeA.visible) { a.el.style.display = 'none'; continue; }
    if (a.kind === 'stopB' && !layers.routeB.visible) { a.el.style.display = 'none'; continue; }
    if (a.kind === 'wetland') {
      const cb = document.querySelector('[data-layer="wetlands"]');
      if ((cb && !cb.checked) || camDist > 1800) { a.el.style.display = 'none'; continue; }
    }
    if (a.kind === 'equip') {
      const cb = document.querySelector('[data-layer="landmarks"]');
      if ((cb && !cb.checked) || camDist > 820) { a.el.style.display = 'none'; continue; }
    }
    tmpVec.copy(a.pos).project(camera);
    if (tmpVec.z > 1 || tmpVec.z < -1) {
      a.el.style.display = 'none';
      continue;
    }
    const sx = (tmpVec.x * 0.5 + 0.5) * w;
    const sy = (-tmpVec.y * 0.5 + 0.5) * h;
    const marginX = a.kind === 'equip' ? 88 : 28;
    if (sx < marginX || sx > w - marginX || sy < 24 || sy > h - 20) {
      a.el.style.display = 'none';
      continue;
    }
    // Evitar sobreposição visual (stop badges têm prioridade sobre nomes de equipamento)
    const bw = a.kind === 'equip' ? 115 : 32;
    const bh = 20;
    const x0 = sx - bw * 0.5, x1 = sx + bw * 0.5, y0 = sy - bh, y1 = sy;
    const overlaps = placedBoxes.some((b) => !(x1 < b.x0 || x0 > b.x1 || y1 < b.y0 || y0 > b.y1));
    if (overlaps && a.kind === 'equip') {
      a.el.style.display = 'none';
      continue;
    }
    placedBoxes.push({ x0, x1, y0, y1 });
    a.el.style.display = '';
    a.el.style.left = `${sx.toFixed(1)}px`;
    a.el.style.top = `${sy.toFixed(1)}px`;
  }
}

function handleResize() {
  const w = canvas.parentElement.clientWidth;
  const h = canvas.parentElement.clientHeight;
  if (w > 0 && h > 0) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
}
window.addEventListener('resize', handleResize);
window.visualViewport?.addEventListener('resize', handleResize);

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
  updateLabels();
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
loadSavedState();
setTheme(state.theme);
updateSyncUi(navigator.onLine ? 'idle' : 'offline');
bindUI();
handleResize();
animate();
initSceneData().catch((err) => {
  console.error(err);
  document.getElementById('loading-status').textContent = `Erro ao carregar dados 3D: ${err.message}`;
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
