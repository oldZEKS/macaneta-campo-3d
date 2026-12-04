import { metric } from '@vercel/functions';

const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{4,40}$/;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const JSON_HEADERS = { 'Cache-Control': 'no-store' };

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secret = process.env.SYNC_API_SECRET;
  if (!url || !key || !secret) {
    throw new Error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, or SYNC_API_SECRET');
  }
  return {
    restUrl: `${url.replace(/\/$/, '')}/rest/v1/field_shards`,
    headers: {
      apikey: key,
      'x-sync-secret': secret,
      'Content-Type': 'application/json',
    },
  };
}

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

function mergeShards(rows) {
  const buildings = {};
  const customBuildings = {};
  const pointsMap = new Map();
  const surveysMap = new Map();
  const doneStops = {};

  for (const row of rows) {
    const s = row?.shard || row;
    if (!s || typeof s !== 'object') continue;

    if (s.buildings && typeof s.buildings === 'object') {
      for (const [k, rec] of Object.entries(s.buildings)) {
        if (!rec || typeof rec !== 'object') continue;
        const prev = buildings[k];
        const ts = String(rec.updatedAt || '');
        const prevTs = String(prev?.updatedAt || '');
        if (!prev || ts >= prevTs) {
          buildings[k] = rec;
        }
      }
    }

    if (s.customBuildings && typeof s.customBuildings === 'object') {
      for (const [cid, rec] of Object.entries(s.customBuildings)) {
        if (!rec || typeof rec !== 'object') continue;
        const prev = customBuildings[cid];
        const ts = String(rec.updatedAt || '');
        const prevTs = String(prev?.updatedAt || '');
        if (!prev || ts >= prevTs) {
          customBuildings[cid] = rec;
        }
      }
    }

    if (Array.isArray(s.urbanPoints)) {
      for (const p of s.urbanPoints) {
        if (p && p.id && !pointsMap.has(p.id)) {
          pointsMap.set(p.id, p);
        }
      }
    }

    if (Array.isArray(s.surveys)) {
      for (const sv of s.surveys) {
        if (sv && sv.id && !surveysMap.has(sv.id)) {
          surveysMap.set(sv.id, sv);
        }
      }
    }

    if (s.doneStops && typeof s.doneStops === 'object') {
      for (const [stopId, rawVal] of Object.entries(s.doneStops)) {
        const norm = normalizeStopEntry(rawVal);
        const prev = doneStops[stopId];
        if (!prev || norm.updatedAt >= prev.updatedAt) {
          doneStops[stopId] = norm;
        }
      }
    }
  }

  const urbanPoints = [...pointsMap.values()].sort((a, b) =>
    String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  );
  const surveys = [...surveysMap.values()].sort((a, b) =>
    String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  );

  return {
    shardCount: rows.length,
    data: { buildings, customBuildings, urbanPoints, surveys, doneStops },
  };
}

async function loadAndMergeAllShards() {
  const { restUrl, headers } = getSupabaseConfig();
  const res = await fetch(`${restUrl}?select=client_id,shard,updated_at&order=updated_at.asc`, {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Supabase read HTTP ${res.status}`);
  }
  const rows = await res.json();
  return mergeShards(Array.isArray(rows) ? rows : []);
}

export async function GET() {
  const startedAt = performance.now();
  try {
    const merged = await loadAndMergeAllShards();
    metric('field_sync.requests', 1, { method: 'GET', outcome: 'success' });
    return Response.json(
      { ok: true, serverTime: new Date().toISOString(), ...merged },
      { headers: JSON_HEADERS }
    );
  } catch (err) {
    console.error('GET /api/sync failed:', err);
    metric('field_sync.requests', 1, { method: 'GET', outcome: 'error' });
    return Response.json(
      { ok: false, error: err?.message || 'Sync read failed' },
      { status: 500, headers: JSON_HEADERS }
    );
  } finally {
    metric('field_sync.duration_ms', performance.now() - startedAt, { method: 'GET' });
  }
}

export async function POST(request) {
  const startedAt = performance.now();
  try {
    const raw = await request.text();
    if (raw.length > MAX_PAYLOAD_BYTES) {
      metric('field_sync.requests', 1, { method: 'POST', outcome: 'error' });
      return Response.json(
        { ok: false, error: 'Payload too large' },
        { status: 413, headers: JSON_HEADERS }
      );
    }

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      metric('field_sync.requests', 1, { method: 'POST', outcome: 'error' });
      return Response.json(
        { ok: false, error: 'Invalid JSON body' },
        { status: 400, headers: JSON_HEADERS }
      );
    }

    const clientId = String(body?.clientId || '').trim();
    const shard = body?.shard;
    if (!CLIENT_ID_RE.test(clientId) || !shard || typeof shard !== 'object') {
      metric('field_sync.requests', 1, { method: 'POST', outcome: 'error' });
      return Response.json(
        { ok: false, error: 'Invalid clientId or shard' },
        { status: 400, headers: JSON_HEADERS }
      );
    }

    const { restUrl, headers } = getSupabaseConfig();
    const record = {
      client_id: clientId,
      shard: {
        buildings: shard.buildings && typeof shard.buildings === 'object' ? shard.buildings : {},
        customBuildings: shard.customBuildings && typeof shard.customBuildings === 'object' ? shard.customBuildings : {},
        urbanPoints: Array.isArray(shard.urbanPoints) ? shard.urbanPoints : [],
        surveys: Array.isArray(shard.surveys) ? shard.surveys : [],
        doneStops: shard.doneStops && typeof shard.doneStops === 'object' ? shard.doneStops : {},
      },
      updated_at: new Date().toISOString(),
    };

    const writeRes = await fetch(`${restUrl}?on_conflict=client_id`, {
      method: 'POST',
      headers: {
        ...headers,
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(record),
    });
    if (!writeRes.ok) {
      throw new Error(`Supabase write HTTP ${writeRes.status}`);
    }

    const merged = await loadAndMergeAllShards();
    metric('field_sync.requests', 1, { method: 'POST', outcome: 'success' });
    return Response.json(
      { ok: true, serverTime: new Date().toISOString(), ...merged },
      { headers: JSON_HEADERS }
    );
  } catch (err) {
    console.error('POST /api/sync failed:', err);
    metric('field_sync.requests', 1, { method: 'POST', outcome: 'error' });
    return Response.json(
      { ok: false, error: err?.message || 'Sync write failed' },
      { status: 500, headers: JSON_HEADERS }
    );
  } finally {
    metric('field_sync.duration_ms', performance.now() - startedAt, { method: 'POST' });
  }
}

export async function DELETE(request) {
  const startedAt = performance.now();
  try {
    const { searchParams } = new URL(request.url);
    const clientId = String(searchParams.get('clientId') || '').trim();
    if (!CLIENT_ID_RE.test(clientId)) {
      metric('field_sync.requests', 1, { method: 'DELETE', outcome: 'error' });
      return Response.json(
        { ok: false, error: 'Invalid clientId' },
        { status: 400, headers: JSON_HEADERS }
      );
    }

    const { restUrl, headers } = getSupabaseConfig();
    const delRes = await fetch(`${restUrl}?client_id=eq.${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
      headers,
    });
    if (!delRes.ok) {
      throw new Error(`Supabase delete HTTP ${delRes.status}`);
    }

    const merged = await loadAndMergeAllShards();
    metric('field_sync.requests', 1, { method: 'DELETE', outcome: 'success' });
    return Response.json(
      { ok: true, serverTime: new Date().toISOString(), ...merged },
      { headers: JSON_HEADERS }
    );
  } catch (err) {
    console.error('DELETE /api/sync failed:', err);
    metric('field_sync.requests', 1, { method: 'DELETE', outcome: 'error' });
    return Response.json(
      { ok: false, error: err?.message || 'Sync delete failed' },
      { status: 500, headers: JSON_HEADERS }
    );
  } finally {
    metric('field_sync.duration_ms', performance.now() - startedAt, { method: 'DELETE' });
  }
}
