import { Capacitor } from '@capacitor/core';
import { deleteItem, getAll, getKv, getOrCreateDeviceId, putItem, setKv } from './offlineDb.js';

export function getDefaultApiUrl() {
  if (Capacitor.isNativePlatform()) {
    return 'http://10.0.2.2:8000';
  }
  return 'http://127.0.0.1:8000';
}

export async function getApiBaseUrl() {
  const saved = await getKv('apiBaseUrl');
  return saved || getDefaultApiUrl();
}

export async function setApiBaseUrl(url) {
  const clean = (url || '').trim().replace(/\/+$/, '');
  await setKv('apiBaseUrl', clean || getDefaultApiUrl());
  return getApiBaseUrl();
}

async function getAuthHeaders() {
  const jwt = await getKv('supabaseJwt');
  if (jwt) {
    return { Authorization: `Bearer ${jwt}` };
  }
  const deviceId = await getOrCreateDeviceId();
  return { Authorization: `Bearer dev:${deviceId}` };
}

export async function apiRequest(path, options = {}) {
  const baseUrl = await getApiBaseUrl();
  const authHeaders = await getAuthHeaders();
  const isFormData = options.body instanceof FormData;
  const headers = {
    ...authHeaders,
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {}),
  };

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs || 14000);
  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
    const text = await resp.text();
    const data = text ? JSON.parse(text) : null;
    if (!resp.ok) {
      const msg = data?.detail || `Error HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  } finally {
    window.clearTimeout(timeout);
  }
}

let outboxSeq = 0;

export async function enqueueMutation(method, path, body) {
  outboxSeq = (outboxSeq + 1) % 1000;
  const mutation = {
    id: crypto.randomUUID ? crypto.randomUUID() : `out_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    seq: Date.now() * 1000 + outboxSeq,
    method,
    path,
    body,
    createdAt: new Date().toISOString(),
  };
  await putItem('outbox', mutation);
  return mutation;
}

export async function flushOutbox() {
  if (!navigator.onLine) {
    const pending = await getAll('outbox');
    return { synced: 0, pending: pending.length, online: false };
  }

  const pending = (await getAll('outbox')).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt));
  let synced = 0;

  for (const item of pending) {
    try {
      await apiRequest(item.path, {
        method: item.method,
        body: item.body !== undefined ? JSON.stringify(item.body) : undefined,
      });
      await deleteItem('outbox', item.id);
      synced += 1;
    } catch (err) {
      // Si es error de cliente 4xx (excepto 403 por consentimiento aún en cola o 429), descartamos para no bloquear cola
      if (err.status && err.status >= 400 && err.status < 500 && err.status !== 403 && err.status !== 429) {
        await deleteItem('outbox', item.id);
      } else {
        break;
      }
    }
  }

  const remaining = await getAll('outbox');
  return { synced, pending: remaining.length, online: true };
}

export async function bootstrapNutritionCache() {
  const data = await apiRequest('/v1/nutrition/bootstrap');
  if (Array.isArray(data?.curated_foods)) {
    for (const food of data.curated_foods) {
      await putItem('catalogCache', { id: food.food_id, ...food });
    }
  }
  if (Array.isArray(data?.hidden_modifiers)) {
    await setKv('hiddenModifiers', data.hidden_modifiers);
  }
  return data;
}
