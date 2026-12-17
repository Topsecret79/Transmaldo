// db.js - Gestión de base de datos local y lógica de negocio en localStorage
import { createClient } from '@supabase/supabase-js';

const defaultUrl = import.meta.env.VITE_SUPABASE_URL || 'https://neskvzjfwjgbhasboxfh.supabase.co';
const defaultKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_hCm0ONw6mBihfXHHW23wfQ_-aGIA4uX';

let supabase = null;
let storedUrl = null;
let storedKey = null;
try {
  storedUrl = typeof localStorage !== 'undefined' ? localStorage.getItem('supabase_url') : null;
  storedKey = typeof localStorage !== 'undefined' ? localStorage.getItem('supabase_key') : null;
} catch (e) {}

const activeUrl = (storedUrl && storedUrl !== 'none') ? storedUrl : defaultUrl;
const activeKey = (storedKey && storedKey !== 'none') ? storedKey : defaultKey;

// Petición HTTP con límite de tiempo (12s) para evitar que una conexión colgada
// bloquee indefinidamente el ciclo de sincronización en segundo plano.
function fetchWithTimeout(resource, options = {}) {
  const timeoutMs = 12000;
  const controller = new AbortController();
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(resource, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function createSupabaseClientWithTimeout(url, key) {
  return createClient(url, key, {
    global: { fetch: fetchWithTimeout },
    realtime: { params: { eventsPerSecond: 20 } }
  });
}

if (activeUrl && activeKey) {
  try {
    supabase = createSupabaseClientWithTimeout(activeUrl, activeKey);
  } catch (e) {
    console.error("Error initializing Supabase client:", e);
    try {
      supabase = createSupabaseClientWithTimeout(defaultUrl, defaultKey);
    } catch (err2) {
      console.error("Critical fallback failed:", err2);
    }
  }
}

let fleetopsUrl = typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_FLEETOPS_SUPABASE_URL : (typeof process !== 'undefined' ? process.env.VITE_FLEETOPS_SUPABASE_URL : undefined);
let fleetopsKey = typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_FLEETOPS_SUPABASE_KEY : (typeof process !== 'undefined' ? process.env.VITE_FLEETOPS_SUPABASE_KEY : undefined);
let fleetopsAppUrl = typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_FLEETOPS_APP_URL || 'https://www.primedrivecar.com' : 'https://www.primedrivecar.com';

const fleetopsClient = {
  callProxy: async (action, table, params = {}) => {
    const isBrowser = typeof window !== 'undefined';
    if (!isBrowser) {
      return await fleetopsClient.callDirect(action, table, params);
    }
    
    try {
      const response = await fetch(`${fleetopsAppUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sync-token': fleetopsKey
        },
        body: JSON.stringify({
          table,
          action,
          ...params
        })
      });

      const text = await response.text();
      if (!response.ok) {
        throw new Error(text);
      }
      return JSON.parse(text);
    } catch (err) {
      console.warn('Error en proxy, reintentando conexión directa:', err.message);
      return await fleetopsClient.callDirect(action, table, params);
    }
  },

  callDirect: async (action, table, params = {}) => {
    const headers = {
      'apikey': fleetopsKey,
      'Authorization': `Bearer ${fleetopsKey}`,
      'Content-Type': 'application/json'
    };

    let url = `${fleetopsUrl}/rest/v1/${table}`;
    let method = 'GET';
    let options = { headers };

    if (action === 'select') {
      method = 'GET';
      if (params.queryParams) {
        url += `?${params.queryParams}`;
      }
    } else if (action === 'insert') {
      method = 'POST';
      headers['Prefer'] = 'return=representation';
      options.body = JSON.stringify(params.payload);
    } else if (action === 'update') {
      method = 'PATCH';
      headers['Prefer'] = 'return=representation';
      url += `?id=eq.${params.id}`;
      options.body = JSON.stringify(params.payload);
    } else if (action === 'delete') {
      method = 'DELETE';
      headers['Prefer'] = 'return=representation';
      url += `?id=eq.${params.id}`;
    }

    options.method = method;

    const res = await fetch(url, options);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Direct REST error: ${res.statusText} - ${errText}`);
    }
    const respText = await res.text();
    return respText ? JSON.parse(respText) : [];
  },

  select: async (table, queryParams = '') => {
    return await fleetopsClient.callProxy('select', table, { queryParams });
  },

  insert: async (table, payload) => {
    return await fleetopsClient.callProxy('insert', table, { payload });
  },

  update: async (table, id, payload) => {
    return await fleetopsClient.callProxy('update', table, { id, payload });
  },

  delete: async (table, id) => {
    return await fleetopsClient.callDirect('delete', table, { id });
  }
};

export function getSupabaseClient() {
  if (!supabase) {
    try {
      let sUrl = null;
      let sKey = null;
      try {
        sUrl = typeof localStorage !== 'undefined' ? localStorage.getItem('supabase_url') : null;
        sKey = typeof localStorage !== 'undefined' ? localStorage.getItem('supabase_key') : null;
      } catch (_) {}
      const u = (sUrl && sUrl !== 'none') ? sUrl : defaultUrl;
      const k = (sKey && sKey !== 'none') ? sKey : defaultKey;
      supabase = createSupabaseClientWithTimeout(u, k);
    } catch (e) {
      console.error("Error creating Supabase client:", e);
      try {
        supabase = createSupabaseClientWithTimeout(defaultUrl, defaultKey);
      } catch (err2) {
        console.error("Critical fallback failed:", err2);
      }
    }
  }
  return supabase;
}

export function getFleetopsClient() {
  if (fleetopsUrl && fleetopsKey) {
    return fleetopsClient;
  }
  return null;
}

// Guardado centralizado y protegido contra QuotaExceededError (memoria llena en móviles).
// Si el almacenamiento local está al límite, recorta automáticamente el histórico antiguo
// de tickets o turnos cerrados (conservando siempre cualquier cambio con _syncStatus === 'pending'
// y manteniendo los tickets históricos en inMemoryHistoricalTickets) y reintenta el guardado.
export function safeStorageSet(key, value) {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[safeStorageSet] Memoria local llena al guardar "${key}". Liberando caché histórica...`, err);
    try {
      if (key !== 'delivery_tickets') {
        const rawTickets = localStorage.getItem('delivery_tickets');
        if (rawTickets) {
          const parsedTickets = JSON.parse(rawTickets) || [];
          const cutoff15 = new Date(Date.now() - 15 * 24 * 3600 * 1000).toISOString().split('T')[0];
          const trimmedTickets = parsedTickets.filter(
            t => t && (t._syncStatus === 'pending' || (t.date && t.date >= cutoff15))
          );
          localStorage.setItem('delivery_tickets', JSON.stringify(trimmedTickets));
        }
      }
      if (key === 'delivery_shifts') {
        try {
          const parsedShifts = JSON.parse(value) || [];
          const cutoff60 = new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString().split('T')[0];
          const trimmedShifts = parsedShifts.filter(
            s => s && (s._syncStatus === 'pending' || s.status !== 'closed' || (s.date && s.date >= cutoff60))
          );
          localStorage.setItem(key, JSON.stringify(trimmedShifts));
          return true;
        } catch (_) {}
      }
      localStorage.setItem(key, value);
      return true;
    } catch (err2) {
      console.error(`[safeStorageSet] Error crítico: no se pudo guardar "${key}" en localStorage:`, err2);
      return false;
    }
  }
}

// Fix de seguridad: los borrados en delivery_tickets/delivery_shifts/
// delivery_tariffs/delivery_settings ya no se hacen directamente desde el
// navegador con la clave pública — se delegan en la Edge Function
// "secure-delete" (clave de servicio, nunca expuesta). Esto permite proteger
// esas 4 tablas con RLS sin conceder permiso de borrado a la clave pública:
// nadie externo puede mandarle a Supabase un "borra todo", solo esta función,
// y solo por IDs/keys concretos, verificando JWT de Auth o token HMAC firmado.
async function secureDelete(table, values) {
  if (!supabase) return { error: new Error('Supabase no inicializado') };
  if (!values || values.length === 0) return { error: null };
  const col = table === 'delivery_settings' ? 'key' : 'id';
  try {
    let appUserId = '';
    let appToken = '';
    try {
      appToken = localStorage.getItem('delivery_app_token') || '';
      const sessionRaw = localStorage.getItem('delivery_session');
      if (sessionRaw) {
        const sessionObj = JSON.parse(sessionRaw);
        if (sessionObj && sessionObj.id) {
          appUserId = String(sessionObj.id);
        }
        if (sessionObj && sessionObj.appToken) {
          appToken = String(sessionObj.appToken);
        }
      }
    } catch (_) {}

    const reqHeaders = {};
    if (appUserId) reqHeaders['x-app-user-id'] = appUserId;
    if (appToken) reqHeaders['x-app-token'] = appToken;

    const { data, error } = await supabase.functions.invoke('secure-delete', {
      body: { table, values },
      headers: reqHeaders
    });

    if (!error && (!data || data.success !== false)) {
      return { error: null };
    }

    // Fallback: Si la Edge Function aún no se ha redesplegado o falló por red, intentar borrado directo si RLS lo permite
    console.warn(`[secureDelete] Edge Function secure-delete devolvió aviso (${error?.message || data?.error}), intentando borrado directo en ${table}...`);
    const { error: directErr } = await supabase.from(table).delete().in(col, values);
    if (!directErr) {
      return { error: null };
    }
    return { error: directErr || error };
  } catch (err) {
    console.warn(`[secureDelete] Excepción al invocar secure-delete, intentando borrado directo en ${table}:`, err);
    try {
      const { error: directErr } = await supabase.from(table).delete().in(col, values);
      if (!directErr) return { error: null };
      return { error: directErr };
    } catch (directEx) {
      return { error: directEx || err };
    }
  }
}

let isSyncing = false;
let reinitStartedAt = 0;
let realtimeChannel = null;

// Agrupa (debounce) las sincronizaciones disparadas por Realtime: si llegan varios cambios
// seguidos (varios tickets, ajustes, etc.) en una ráfaga, solo se ejecuta UNA sincronización
// al final de la ráfaga en lugar de una por cada evento. Además solo se vuelve a pedir la
// tabla delivery_tickets (la más pesada, ~43 MB) si alguno de los cambios de la ráfaga era
// realmente sobre esa tabla.
let syncDebounceTimer = null;
let syncDebouncePendingTickets = false;
const SYNC_DEBOUNCE_MS = 350;

function scheduleSyncFromCloud(changedTable) {
  if (!changedTable || changedTable === 'delivery_tickets') {
    syncDebouncePendingTickets = true;
  }
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
  }
  syncDebounceTimer = setTimeout(() => {
    const shouldIncludeTickets = syncDebouncePendingTickets;
    syncDebounceTimer = null;
    syncDebouncePendingTickets = false;
    syncFromCloud(shouldIncludeTickets);
  }, SYNC_DEBOUNCE_MS);
}

// Fix: isSaving era un booleano global compartido por 6 funciones de guardado
// distintas (tarifas, tickets, turnos, tarifas dormity, borrado de tarifas, usuarios).
// Al ser un simple true/false, si dos guardados se solapaban, el que terminaba antes
// podía dejarlo en false mientras el otro seguía en curso (o viceversa), y mientras
// tanto syncFromCloud()/reinitSupabase() se saltaban el pull por completo (ver más
// abajo) sin encolar ni reintentar. Ahora es un contador: cada guardado que empieza
// suma 1 y el que termina resta 1, así que solo llega a 0 cuando de verdad no hay
// ningún guardado en curso.
export let isSaving = 0;
let pendingSyncAfterSave = false;
let pendingSyncAfterSaveIncludeTickets = false;
let localWriteGeneration = 0;

function bumpLocalWriteGeneration() {
  localWriteGeneration++;
}

function releaseSavingLock() {
  isSaving = Math.max(0, isSaving - 1);
  if (isSaving === 0 && pendingSyncAfterSave) {
    const inc = pendingSyncAfterSaveIncludeTickets;
    pendingSyncAfterSave = false;
    pendingSyncAfterSaveIncludeTickets = false;
    setTimeout(() => syncFromCloud(inc), 200);
  }
}

export function setIsSaving(val) {
  if (val) {
    isSaving++;
  } else {
    releaseSavingLock();
  }
}

// Candado temporal de 20s por parada recién actualizada (en este dispositivo o por Realtime)
// para impedir que un syncFromCloud que empezó antes del clic pise el nuevo estado con una copia vieja.
const recentStatusLocks = new Map();
const RECENT_STATUS_LOCK_MS = 20000;

// Escudo temporal de 45s para paradas recién creadas en este dispositivo:
// impide que un syncFromCloud en vuelo (snapshot anterior a la creación) haga desaparecer
// la parada de la pantalla y provoque que el usuario la cree de nuevo (duplicado).
const recentCreatedTickets = new Map();
const RECENT_CREATED_LOCK_MS = 45000;

function registerRecentCreatedTicket(ticket) {
  if (!ticket || !ticket.id) return;
  recentCreatedTickets.set(String(ticket.id), {
    ticket: { ...ticket },
    createdLockAt: Date.now()
  });
}

function getActiveRecentCreatedTickets(deletedSet) {
  const now = Date.now();
  const active = [];
  recentCreatedTickets.forEach((entry, id) => {
    if (!entry || (now - entry.createdLockAt) > RECENT_CREATED_LOCK_MS) {
      recentCreatedTickets.delete(id);
      return;
    }
    if (deletedSet && deletedSet.has(String(id))) {
      recentCreatedTickets.delete(id);
      return;
    }
    if (entry.ticket) active.push(entry.ticket);
  });
  return active;
}

// Normalización fuerte de direcciones y nombres para detectar duplicados reales aunque
// varíen acentos, comas, tipo de vía ("C/" vs "Carrer"), código postal o ciudad al final.
const DUP_STOP_WORDS = new Set([
  'carrer', 'calle', 'c', 'cl', 'avinguda', 'avenida', 'av', 'avda', 'passatge', 'pasaje',
  'pg', 'passeig', 'paseo', 'placa', 'plaza', 'pl', 'ronda', 'rda', 'carretera', 'ctra',
  'via', 'cami', 'camino', 'travessera', 'travesia', 'rambla', 'rbla', 'urb', 'urbanitzacio',
  'de', 'del', 'd', 'la', 'el', 'els', 'les', 'l', 'en', 'i', 'y', 'a'
]);

export function normalizeAddressForDup(addr) {
  if (!addr) return '';
  const cleaned = String(addr)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b\d{5}\b/g, ' ') // quitar códigos postales de 5 dígitos
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned.split(' ').filter(tok => tok && !DUP_STOP_WORDS.has(tok));
  return tokens.join(' ');
}

export function areAddressesEquivalentForDup(addrA, addrB) {
  const na = normalizeAddressForDup(addrA);
  const nb = normalizeAddressForDup(addrB);
  if (!na || !nb || na.length < 4 || nb.length < 4) return false;
  if (na === nb) return true;
  // Ej: "marimon 4" vs "marimon 4 barcelona" (misma calle y número exacto, una incluye localidad)
  if (na.startsWith(nb + ' ') || nb.startsWith(na + ' ')) {
    const shorter = na.length <= nb.length ? na : nb;
    if (/\d/.test(shorter) && shorter.split(' ').length >= 2) return true;
  }
  return false;
}

export function normalizeNameForDup(name) {
  if (!name) return '';
  return String(name)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function areNamesSimilarForDup(nameA, nameB) {
  const na = normalizeNameForDup(nameA);
  const nb = normalizeNameForDup(nameB);
  if (!na || !nb || na.length < 3 || nb.length < 3) return false;
  if (na === nb) return true;
  // Ej: "marisa fernandez" vs "marisa fernandez pazos"
  if ((na.startsWith(nb + ' ') || nb.startsWith(na + ' ')) && Math.min(na.length, nb.length) >= 6) {
    return true;
  }
  return false;
}

export function dedupeTicketsById(list) {
  if (!Array.isArray(list)) return [];
  const byId = new Map();
  const statusRank = (s) => (s === 'success' || s === 'failed') ? 3 : (s === 'transit' ? 2 : 1);
  for (const t of list) {
    if (!t || t.id === undefined || t.id === null) continue;
    const strId = String(t.id);
    const prev = byId.get(strId);
    if (!prev) {
      byId.set(strId, { ...t, id: strId });
      continue;
    }
    const prevRank = statusRank(prev.status);
    const nextRank = statusRank(t.status);
    if (nextRank > prevRank) {
      byId.set(strId, { ...prev, ...t, id: strId });
    } else if (prevRank > nextRank && !t._explicitReopen) {
      byId.set(strId, { ...t, ...prev, id: strId });
    } else if (t._syncStatus === 'pending' && prev._syncStatus !== 'pending') {
      byId.set(strId, { ...prev, ...t, id: strId });
    } else {
      byId.set(strId, { ...prev, ...t, id: strId });
    }
  }
  return Array.from(byId.values());
}

// Consulta local + Supabase (en tiempo real para ese día en TODAS las furgonetas) para avisar antes de crear duplicados
export async function findDuplicateTicketRemote(date, address, customerName, excludeId = null) {
  const targetDate = date || getLocalDateISO();
  const delSet = getDeletedTicketIdsSet();
  const excl = excludeId ? String(excludeId) : null;

  const isMatch = (t) => {
    if (!t || !t.id || delSet.has(String(t.id))) return false;
    if (excl && String(t.id) === excl) return false;
    if (t.date !== targetDate) return false;
    const addrMatch = areAddressesEquivalentForDup(t.address, address);
    const nameMatch = areNamesSimilarForDup(t.customerName, customerName);
    // Coincide si la dirección (calle+número) es equivalente, o si el nombre completo coincide y comparten palabra de calle
    if (addrMatch) return true;
    if (nameMatch && normalizeNameForDup(customerName).split(' ').length >= 2) {
      const aTokens = normalizeAddressForDup(address).split(' ').filter(w => w.length >= 4);
      const bNorm = normalizeAddressForDup(t.address);
      if (aTokens.length > 0 && aTokens.some(w => bNorm.includes(w))) return true;
    }
    return false;
  };

  // 1. Revisar primero en local (todas las rutas cargadas en memoria/localStorage)
  const localAll = getTickets() || [];
  const localMatch = localAll.find(isMatch);
  if (localMatch) return localMatch;

  // 2. Comprobar en vivo en Supabase (solo ese día, timeout corto de 3.5s para no frenar nunca el flujo)
  if (supabase) {
    try {
      const queryPromise = supabase
        .from('delivery_tickets')
        .select('id, date, furgo_id, furgo_label, route_name, customer_name, address, status, created_at')
        .eq('date', targetDate);
      const timeoutPromise = new Promise(resolve => setTimeout(() => resolve({ data: null, error: 'timeout' }), 3500));
      const res = await Promise.race([queryPromise, timeoutPromise]);
      if (res && Array.isArray(res.data)) {
        const mapped = res.data.map(r => ({
          id: String(r.id),
          date: r.date,
          furgoId: r.furgo_id,
          furgoLabel: r.furgo_label,
          routeName: r.route_name,
          customerName: r.customer_name,
          address: r.address,
          status: r.status,
          createdAt: r.created_at
        }));
        const cloudMatch = mapped.find(isMatch);
        if (cloudMatch) return cloudMatch;
      }
    } catch (_) {}
  }

  return null;
}

function registerRecentStatusLock(ticketId, fields) {
  if (!ticketId) return;
  recentStatusLocks.set(String(ticketId), {
    ...fields,
    lockedAt: Date.now()
  });
}

function getActiveStatusLock(ticketId) {
  if (!ticketId) return null;
  const entry = recentStatusLocks.get(String(ticketId));
  if (!entry) return null;
  if ((Date.now() - entry.lockedAt) > RECENT_STATUS_LOCK_MS) {
    recentStatusLocks.delete(String(ticketId));
    return null;
  }
  return entry;
}

// Fix (fuga de egress): reinitSupabase() se llamaba cada 15s (temporizador) + en cada
// cambio de pestaña/foco de la ventana, y CADA vez reconstruía el cliente entero,
// tiraba y recreaba el canal de Realtime, y volvía a descargar las 5 tablas completas
// (incluida delivery_tickets, ~43 MB según el comentario de más abajo). Con varios
// dispositivos con la app abierta (aunque fuera en segundo plano), esto se multiplicaba
// sin parar, día y noche — es la causa confirmada de superar el límite de egress del
// plan gratuito de Supabase. Realtime + el debounce ya existente (ver
// scheduleSyncFromCloud) se encargan de mantener los datos al día ante cambios reales;
// el temporizador y los eventos de foco/visibilidad solo necesitan actuar como red de
// seguridad, no repetir el trabajo pesado constantemente. Por eso: solo se ejecuta la
// reconstrucción completa si el canal de Realtime está realmente caído, o si ha pasado
// al menos REINIT_MIN_INTERVAL_MS desde la última vez que se hizo de verdad.
const REINIT_MIN_INTERVAL_MS = 3 * 60 * 1000; // 3 minutos
let lastFullReinitAt = 0;

// Enfriamiento mínimo entre reconexiones forzadas por caída detectada del canal
// (ver .subscribe() más abajo), para no entrar en un bucle de reconexión constante
// si la red está teniendo problemas intermitentes.
const FORCED_RECONNECT_COOLDOWN_MS = 5000; // 5 segundos
let lastForcedReconnectAt = 0;

// Timestamp del último ping exitoso al canal Realtime (usado para detectar canales
// "zombis" en iOS/Android: el estado dice 'joined' pero el WebSocket está muerto).
let lastRealtimePingOkAt = 0;
const REALTIME_STALE_THRESHOLD_MS = 60 * 1000; // 60 segundos sin confirmación

function isRealtimeChannelHealthy() {
  if (!supabase) return false;
  if (supabase.realtime && typeof supabase.realtime.isConnected === 'function') {
    if (!supabase.realtime.isConnected()) return false;
  }
  if (!(realtimeChannel && realtimeChannel.state === 'joined')) return false;
  return true;
}

// Emite un evento en tiempo real a todos los demás dispositivos conectados vía Supabase Broadcast.
// A diferencia de postgres_changes (que depende de la replicación WAL en BD), Broadcast es directo,
// Devuelve la fecha local en formato YYYY-MM-DD (evita el desfase UTC de las 00:00 a 02:00 en España)
export function getLocalDateISO(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const MAX_DELETED_TICKET_TOMBSTONES = 2500;

export function getDeletedTicketIdsList() {
  try {
    const raw = JSON.parse(localStorage.getItem('delivery_deleted_tickets') || '[]');
    return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function getDeletedTicketIdsSet() {
  return new Set(getDeletedTicketIdsList());
}

export async function registerDeletedTicketIds(idsToAdd, pushToCloud = true) {
  const cleanNew = (Array.isArray(idsToAdd) ? idsToAdd : [idsToAdd]).map(String).filter(Boolean);
  if (cleanNew.length === 0) return getDeletedTicketIdsList();

  cleanNew.forEach(delId => {
    inMemoryHistoricalTickets.delete(delId);
    recentCreatedTickets.delete(delId);
    recentStatusLocks.delete(delId);
  });

  const currentList = getDeletedTicketIdsList();
  const mergedList = Array.from(new Set([...currentList, ...cleanNew])).slice(-MAX_DELETED_TICKET_TOMBSTONES);
  safeStorageSet('delivery_deleted_tickets', JSON.stringify(mergedList));

  try {
    const delSet = new Set(mergedList);
    const localTickets = JSON.parse(localStorage.getItem('delivery_tickets') || '[]');
    if (Array.isArray(localTickets)) {
      const filtered = localTickets.filter(t => t && !delSet.has(String(t.id)));
      if (filtered.length !== localTickets.length) {
        safeStorageSet('delivery_tickets', JSON.stringify(filtered));
      }
    }
  } catch (_) {}

  if (pushToCloud && supabase) {
    try {
      const { data: cloudRow } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', 'deleted_ticket_ids')
        .maybeSingle();
      let cloudList = [];
      if (cloudRow && cloudRow.value) {
        try {
          const parsed = JSON.parse(cloudRow.value);
          if (Array.isArray(parsed)) cloudList = parsed.map(String).filter(Boolean);
        } catch (_) {}
      }
      const finalCloudList = Array.from(new Set([...cloudList, ...mergedList])).slice(-MAX_DELETED_TICKET_TOMBSTONES);
      safeStorageSet('delivery_deleted_tickets', JSON.stringify(finalCloudList));
      await supabase.from('delivery_settings').upsert({
        key: 'deleted_ticket_ids',
        value: JSON.stringify(finalCloudList)
      });
    } catch (e) {
      console.warn('No se pudo sincronizar deleted_ticket_ids en delivery_settings:', e);
    }
  }
  return mergedList;
}

// ==========================================
// ESCUDO MULTI-DISPOSITIVO DE TURNOS (v335)
// Evita re-cierres silenciosos, resurrección de turnos borrados y envenenamiento de cola offline
// ==========================================
const MAX_DELETED_SHIFT_TOMBSTONES = 1500;
const SHIFT_STATUS_LOCK_MS = 45000;
const recentShiftStatusLocks = new Map();

function setShiftStatusLock(shiftId, status, statusUpdatedAt = new Date().toISOString()) {
  if (!shiftId || !status) return;
  recentShiftStatusLocks.set(String(shiftId), { status, at: Date.now(), statusUpdatedAt });
}

function getActiveShiftStatusLock(shiftId) {
  if (!shiftId) return null;
  const entry = recentShiftStatusLocks.get(String(shiftId));
  if (!entry) return null;
  if ((Date.now() - entry.at) > SHIFT_STATUS_LOCK_MS) {
    recentShiftStatusLocks.delete(String(shiftId));
    return null;
  }
  return entry;
}

function clearShiftStatusLock(shiftId) {
  if (!shiftId) return;
  recentShiftStatusLocks.delete(String(shiftId));
}

function getCurrentActorLabel() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('delivery_session') : null;
    if (raw) {
      const s = JSON.parse(raw);
      return String(s?.username || s?.id || s?.email || 'admin').trim() || 'admin';
    }
  } catch (_) {}
  return 'admin';
}

export function getDeletedShiftIdsList() {
  try {
    const raw = localStorage.getItem('delivery_deleted_shifts');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}

export function getDeletedShiftIdsSet() {
  return new Set(getDeletedShiftIdsList());
}

export async function registerDeletedShiftIds(idsToAdd, pushToCloud = true) {
  const cleanNew = (Array.isArray(idsToAdd) ? idsToAdd : [idsToAdd]).map(String).filter(Boolean);
  if (cleanNew.length === 0) return getDeletedShiftIdsList();

  cleanNew.forEach(delId => clearShiftStatusLock(delId));

  const currentList = getDeletedShiftIdsList();
  const mergedList = Array.from(new Set([...currentList, ...cleanNew])).slice(-MAX_DELETED_SHIFT_TOMBSTONES);
  safeStorageSet('delivery_deleted_shifts', JSON.stringify(mergedList));

  try {
    const delSet = new Set(mergedList);
    const localShifts = JSON.parse(localStorage.getItem('delivery_shifts') || '[]');
    if (Array.isArray(localShifts)) {
      const filtered = localShifts.filter(s => s && !delSet.has(String(s.id)));
      if (filtered.length !== localShifts.length) {
        safeStorageSet('delivery_shifts', JSON.stringify(filtered));
      }
    }
  } catch (_) {}

  if (pushToCloud && supabase) {
    try {
      const { data: cloudRow } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', 'deleted_shift_ids')
        .maybeSingle();
      let cloudList = [];
      if (cloudRow && cloudRow.value) {
        try {
          const parsed = JSON.parse(cloudRow.value);
          if (Array.isArray(parsed)) cloudList = parsed.map(String).filter(Boolean);
        } catch (_) {}
      }
      const finalCloudList = Array.from(new Set([...cloudList, ...mergedList])).slice(-MAX_DELETED_SHIFT_TOMBSTONES);
      safeStorageSet('delivery_deleted_shifts', JSON.stringify(finalCloudList));
      await supabase.from('delivery_settings').upsert({
        key: 'deleted_shift_ids',
        value: JSON.stringify(finalCloudList)
      });
    } catch (e) {
      console.warn('No se pudo sincronizar deleted_shift_ids en delivery_settings:', e);
    }
  }
  return mergedList;
}

export async function unregisterDeletedShiftIds(idsToRemove, pushToCloud = true) {
  const removeSet = new Set((Array.isArray(idsToRemove) ? idsToRemove : [idsToRemove]).map(String).filter(Boolean));
  if (removeSet.size === 0) return getDeletedShiftIdsList();

  const currentList = getDeletedShiftIdsList();
  const nextList = currentList.filter(id => !removeSet.has(id));
  if (nextList.length !== currentList.length) {
    safeStorageSet('delivery_deleted_shifts', JSON.stringify(nextList));
  }

  if (pushToCloud && supabase) {
    try {
      const { data: cloudRow } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', 'deleted_shift_ids')
        .maybeSingle();
      if (cloudRow && cloudRow.value) {
        const parsed = JSON.parse(cloudRow.value);
        if (Array.isArray(parsed)) {
          const filteredCloud = parsed.map(String).filter(id => id && !removeSet.has(id));
          if (filteredCloud.length !== parsed.length) {
            await supabase.from('delivery_settings').upsert({
              key: 'deleted_shift_ids',
              value: JSON.stringify(filteredCloud)
            });
          }
        }
      }
    } catch (_) {}
  }
  return nextList;
}

// Opción editable: impedir que un repartidor cierre el turno si todavía tiene paradas pendientes o en tránsito
export function getBlockCloseWithPending() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('delivery_block_close_with_pending') : null;
    if (raw === null || raw === undefined) return true; // Activo por defecto
    return raw === 'true' || raw === '1';
  } catch (_) {
    return true;
  }
}

export async function saveBlockCloseWithPending(enabled) {
  const valBool = Boolean(enabled);
  const valStr = valBool ? 'true' : 'false';
  safeStorageSet('delivery_block_close_with_pending', valStr);
  if (supabase) {
    try {
      const { error } = await supabase.from('delivery_settings').upsert({
        key: 'block_close_shift_with_pending',
        value: valStr
      });
      if (error) return { success: false, error, enabled: valBool };
      notifySync();
    } catch (e) {
      return { success: false, error: e, enabled: valBool };
    }
  }
  return { success: true, enabled: valBool };
}

// Cuenta cuántos registros (paradas y turnos) están pendientes de subir a la nube en este dispositivo
export function getPendingSyncCount() {
  try {
    const delSet = getDeletedTicketIdsSet();
    const delShiftSet = getDeletedShiftIdsSet();
    const localTickets = JSON.parse(localStorage.getItem('delivery_tickets')) || [];
    const localShifts = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
    const pendingTickets = localTickets.filter(t => t && t._syncStatus === 'pending' && !delSet.has(String(t.id))).length;
    const pendingShifts = localShifts.filter(s => s && s._syncStatus === 'pending' && !delShiftSet.has(String(s.id))).length;
    return pendingTickets + pendingShifts;
  } catch {
    return 0;
  }
}

// ultra-rápido (<50ms) y funciona entre clientes móviles garantizando sincronización instantánea.
export async function broadcastRealtimeEvent(event, payload) {
  if (!supabase) return;
  if (!realtimeChannel) {
    setupRealtimeChannel();
  }
  if (!realtimeChannel) return;
  try {
    await realtimeChannel.send({
      type: 'broadcast',
      event,
      payload
    });
  } catch (err) {
    console.warn('Realtime broadcast warning:', err);
  }
}

// Aplica de forma instantánea en localStorage cambios de turnos recibidos en directo
// (ya sea por Broadcast o por postgres_changes) sin esperar a descargar todas las tablas.
function applyIncomingRealtimeShiftPatch({ shiftsPatch = [], deletedIds = [], reopened = false, shiftRow = null, metaKey = null, metaValue = null }) {
  try {
    let current = [];
    try {
      current = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
    } catch (_) {}
    current = Array.isArray(current) ? [...current] : [];

    let changed = false;

    if (Array.isArray(deletedIds) && deletedIds.length > 0) {
      const delSet = new Set(deletedIds.map(String));
      registerDeletedShiftIds(Array.from(delSet), false).catch(() => {});
      const beforeLen = current.length;
      current = current.filter(s => s && !delSet.has(String(s.id)));
      if (current.length !== beforeLen) changed = true;
    }

    const globalDeletedShifts = getDeletedShiftIdsSet();

    if (Array.isArray(shiftsPatch) && shiftsPatch.length > 0) {
      shiftsPatch.forEach(inc => {
        if (!inc || !inc.furgoId || !inc.date) return;
        const canonicalId = `${inc.furgoId}_${inc.date}`;
        // Si es un cierre o reapertura explícita, liberar tombstone local previo
        if (reopened || inc._explicitClose) {
          globalDeletedShifts.delete(canonicalId);
        } else if (globalDeletedShifts.has(canonicalId)) {
          return;
        }
        const activeLock = getActiveShiftStatusLock(canonicalId);
        const idx = current.findIndex(s => s && (s.id === canonicalId || (s.furgoId === inc.furgoId && s.date === inc.date)));
        if (idx !== -1) {
          const prev = current[idx];
          // No dejar que un cierre rezagado aplaste una reapertura pendiente local ni un escudo recién abierto
          if ((prev._syncStatus === 'pending' && prev._pendingType === 'reopen' && !reopened) ||
              (activeLock && activeLock.status === 'open' && !inc._explicitClose && inc.status === 'closed')) {
            return;
          }
          if (prev._syncStatus === 'pending' && prev._pendingType === 'meta' && !reopened && !inc._explicitClose) {
            return;
          }
          // Solo permitir pasar de 'open' a 'closed' si el broadcast trae un cierre real (closedAt o _explicitClose)
          let nextStatus = reopened ? 'open' : (inc.status || prev.status || 'open');
          if (!reopened && prev.status === 'open' && nextStatus === 'closed' && !inc._explicitClose && !inc.closedAt) {
            nextStatus = 'open';
          }
          const nextClosedAt = nextStatus === 'closed' ? (inc.closedAt || prev.closedAt || new Date().toISOString()) : null;
          current[idx] = {
            ...prev,
            ...inc,
            id: canonicalId,
            status: nextStatus,
            closedAt: nextClosedAt,
            customDriver: inc.customDriver !== undefined ? inc.customDriver : (prev.customDriver || ''),
            matricula: inc.matricula !== undefined ? inc.matricula : (prev.matricula || ''),
            helper: inc.helper !== undefined ? inc.helper : (prev.helper || ''),
            helper2: inc.helper2 !== undefined ? inc.helper2 : (prev.helper2 || ''),
            routeName: inc.routeName !== undefined ? inc.routeName : (prev.routeName || ''),
            kms: inc.kms !== undefined ? inc.kms : (prev.kms ?? null),
            startKms: inc.startKms !== undefined ? inc.startKms : (prev.startKms ?? null),
            endKms: inc.endKms !== undefined ? inc.endKms : (prev.endKms ?? null),
            summary: reopened || nextStatus !== 'closed' ? null : (inc.summary !== undefined ? inc.summary : (prev.summary || null))
          };
          delete current[idx]._syncStatus;
          delete current[idx]._pendingType;
          delete current[idx]._explicitMetaEdit;
          delete current[idx]._explicitClose;
          changed = true;
        } else {
          const cleanInc = { ...inc, id: canonicalId };
          if (reopened) {
            cleanInc.status = 'open';
            cleanInc.closedAt = null;
            cleanInc.summary = null;
          }
          delete cleanInc._syncStatus;
          delete cleanInc._pendingType;
          delete cleanInc._explicitMetaEdit;
          delete cleanInc._explicitClose;
          current.push(cleanInc);
          changed = true;
        }
      });
    }

    if (shiftRow && shiftRow.furgo_id && shiftRow.date) {
      const canonicalId = `${shiftRow.furgo_id}_${shiftRow.date}`;
      const isRowReopened = Boolean(reopened) || shiftRow.status === 'open';
      if (!globalDeletedShifts.has(canonicalId)) {
        const activeLock = getActiveShiftStatusLock(canonicalId);
        const idx = current.findIndex(s => s && (s.id === canonicalId || (s.furgoId === shiftRow.furgo_id && s.date === shiftRow.date)));
        if (idx !== -1) {
          const prev = current[idx];
          const lockBlocks = activeLock && activeLock.status !== shiftRow.status;
          const reopenPendingBlocksClose = prev._syncStatus === 'pending' && prev._pendingType === 'reopen' && shiftRow.status === 'closed';
          if (!lockBlocks && !reopenPendingBlocksClose) {
            const shouldApply = prev._syncStatus !== 'pending' || isRowReopened || shiftRow.status === 'closed' || prev._pendingType === 'meta';
            if (shouldApply) {
              const keepMetaPending = prev._syncStatus === 'pending' && prev._pendingType === 'meta';
              const nextObj = {
                ...prev,
                id: canonicalId,
                furgoId: shiftRow.furgo_id,
                date: shiftRow.date,
                status: shiftRow.status || prev.status || 'open',
                openedAt: shiftRow.opened_at !== undefined ? shiftRow.opened_at : (prev.openedAt || null),
                closedAt: shiftRow.status === 'closed' ? (shiftRow.closed_at || prev.closedAt || new Date().toISOString()) : null,
                ...(shiftRow.status !== 'closed' ? { summary: null } : {}),
                createdBy: shiftRow.created_by || prev.createdBy || 'admin'
              };
              if (!keepMetaPending) {
                delete nextObj._syncStatus;
                delete nextObj._pendingType;
              }
              current[idx] = nextObj;
              changed = true;
            }
          }
        } else {
          const activeLock = getActiveShiftStatusLock(canonicalId);
          current.push({
            id: canonicalId,
            furgoId: shiftRow.furgo_id,
            date: shiftRow.date,
            status: activeLock ? activeLock.status : (shiftRow.status || 'open'),
            openedAt: shiftRow.opened_at || null,
            closedAt: (activeLock ? activeLock.status : shiftRow.status) === 'closed' ? (shiftRow.closed_at || null) : null,
            createdBy: shiftRow.created_by || 'admin',
            helper: '',
            helper2: '',
            matricula: '',
            customDriver: '',
            observations: '',
            routeName: '',
            kms: null,
            startKms: null,
            endKms: null,
            summary: null
          });
          changed = true;
        }
      }
    }

    if (metaKey && metaKey.startsWith('shift_meta_') && metaValue) {
      const targetId = metaKey.substring('shift_meta_'.length);
      if (!globalDeletedShifts.has(targetId)) {
        let parsedMeta = null;
        try { parsedMeta = typeof metaValue === 'string' ? JSON.parse(metaValue) : metaValue; } catch (_) {}
        if (parsedMeta && typeof parsedMeta === 'object') {
          const idx = current.findIndex(s => s && s.id === targetId);
          if (idx !== -1) {
            const prev = current[idx];
            if (prev._syncStatus !== 'pending') {
              current[idx] = {
                ...prev,
                helper: parsedMeta.helper !== undefined ? parsedMeta.helper : (prev.helper || ''),
                helper2: parsedMeta.helper2 !== undefined ? parsedMeta.helper2 : (prev.helper2 || ''),
                matricula: parsedMeta.matricula !== undefined ? parsedMeta.matricula : (prev.matricula || ''),
                customDriver: parsedMeta.customDriver !== undefined ? parsedMeta.customDriver : (prev.customDriver || ''),
                observations: parsedMeta.observations !== undefined ? parsedMeta.observations : (prev.observations || ''),
                routeName: parsedMeta.routeName !== undefined ? parsedMeta.routeName : (prev.routeName || ''),
                kms: parsedMeta.kms !== undefined ? parsedMeta.kms : (prev.kms ?? null),
                startKms: parsedMeta.startKms !== undefined ? parsedMeta.startKms : (prev.startKms ?? null),
                endKms: parsedMeta.endKms !== undefined ? parsedMeta.endKms : (prev.endKms ?? null),
                summary: prev.status === 'closed' ? (parsedMeta.summary !== undefined ? parsedMeta.summary : (prev.summary || null)) : null,
                ...(parsedMeta.closedBy !== undefined ? { closedBy: parsedMeta.closedBy } : {}),
                ...(parsedMeta.reopenedBy !== undefined ? { reopenedBy: parsedMeta.reopenedBy } : {}),
                ...(parsedMeta.reopenedAt !== undefined ? { reopenedAt: parsedMeta.reopenedAt } : {}),
                ...(parsedMeta.statusUpdatedAt !== undefined ? { statusUpdatedAt: parsedMeta.statusUpdatedAt } : {})
              };
              changed = true;
            }
          }
          // Nota v335: no creamos un turno nuevo fantasma solo por recibir un shift_meta_* sin fila en delivery_shifts
        }
      }
    }

    if (changed) {
      // Nota: Si fue una reapertura explícita o actualización directa de fila abierta en la nube,
      // ya ajustamos el status en current, por lo que guardamos deduplicado respetando cada id único.
      const byId = new Map();
      current.forEach(s => {
        if (!s || !s.furgoId || !s.date) return;
        const cid = `${s.furgoId}_${s.date}`;
        byId.set(cid, { ...s, id: cid });
      });
      safeStorageSet('delivery_shifts', JSON.stringify(Array.from(byId.values())));
      notifySync();
    }
  } catch (err) {
    console.warn('Error aplicando parche instantáneo de turno:', err);
  }
}

// Configura y suscribe el canal Realtime con soporte de Broadcast y postgres_changes
export function setupRealtimeChannel() {
  if (!supabase) return;
  try {
    if (realtimeChannel) {
      try { supabase.removeChannel(realtimeChannel); } catch (e) {}
    }

    realtimeChannel = supabase
      .channel('delivery-realtime-sync', { config: { broadcast: { self: false } } })
      // 1. Escuchar cuando cualquier rol (Chofer, Coordinador o Superadmin) marca una parada en tiempo real
      .on('broadcast', { event: 'ticket_status_changed' }, (msg) => {
        const payload = msg.payload || msg;
        console.log("⚡ Realtime Broadcast ticket_status_changed recibido:", payload);
        lastRealtimePingOkAt = Date.now();
        if (payload && payload.ticketId) {
          try {
            const strId = String(payload.ticketId);
            registerRecentStatusLock(strId, {
              status: payload.status,
              failureReason: payload.failureReason,
              completedLat: payload.completedLat,
              completedLng: payload.completedLng,
              completedAt: payload.completedAt,
              notes: payload.notes,
              furgoId: payload.furgoId,
              furgoLabel: payload.furgoLabel,
              routeName: payload.routeName
            });
            const allTickets = getTickets();
            const idx = allTickets.findIndex(t => t && String(t.id) === strId);
            if (idx !== -1) {
              // No permitir que un evento 'transit' baje una parada que ya está en 'success' o 'failed'
              const curStatus = allTickets[idx].status;
              if (payload.status === 'transit' && (curStatus === 'success' || curStatus === 'failed')) {
                return;
              }
              allTickets[idx] = {
                ...allTickets[idx],
                status: payload.status,
                ...(payload.failureReason !== undefined ? { failureReason: payload.failureReason } : {}),
                ...(payload.completedLat !== undefined ? { completedLat: payload.completedLat } : {}),
                ...(payload.completedLng !== undefined ? { completedLng: payload.completedLng } : {}),
                ...(payload.completedAt !== undefined ? { completedAt: payload.completedAt } : {}),
                ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
                ...(payload.furgoId !== undefined ? { furgoId: payload.furgoId } : {}),
                ...(payload.furgoLabel !== undefined ? { furgoLabel: payload.furgoLabel } : {}),
                ...(payload.routeName !== undefined ? { routeName: payload.routeName } : {})
              };
              // Si este dispositivo tenía pendiente solo un reordenamiento o estado viejo, limpiarlo para no revertir la nube
              if (allTickets[idx]._syncStatus === 'pending' && allTickets[idx]._pendingType !== 'order') {
                delete allTickets[idx]._syncStatus;
                delete allTickets[idx]._pendingAt;
                delete allTickets[idx]._pendingType;
                delete allTickets[idx]._explicitReopen;
              }
              safeSaveTickets(allTickets);
            }
          } catch (e) {
            console.error("Error aplicando ticket_status_changed inmediato:", e);
          }
          notifySync();
        }
        scheduleSyncFromCloud('delivery_tickets');
      })
      // 2. Escuchar cuando se guardan o modifican paradas/rutas completas
      .on('broadcast', { event: 'tickets_updated' }, () => {
        console.log("⚡ Realtime Broadcast tickets_updated recibido");
        lastRealtimePingOkAt = Date.now();
        scheduleSyncFromCloud('delivery_tickets');
      })
      // 2b. Escuchar transferencias/devoluciones de paradas de apoyo en tiempo real
      .on('broadcast', { event: 'support_transfer_received' }, (msg) => {
        const payload = msg.payload || msg;
        console.log("⚡ Realtime Broadcast support_transfer_received recibido:", payload);
        lastRealtimePingOkAt = Date.now();
        window.dispatchEvent(new CustomEvent('support-transfer-received', { detail: payload }));
        scheduleSyncFromCloud('delivery_tickets');
      })
      .on('broadcast', { event: 'ticket_deleted' }, (msg) => {
        const payload = msg.payload || msg;
        lastRealtimePingOkAt = Date.now();
        const incomingIds = [];
        if (payload && payload.ticketId) incomingIds.push(String(payload.ticketId));
        if (payload && Array.isArray(payload.ticketIds)) {
          payload.ticketIds.forEach(id => { if (id) incomingIds.push(String(id)); });
        }
        if (incomingIds.length > 0) {
          registerDeletedTicketIds(incomingIds, false);
          notifySync();
        }
        scheduleSyncFromCloud('delivery_tickets');
      })
      // 3. Escuchar cuando se abre/cierra o configura un turno (aplicación instantánea <50ms)
      .on('broadcast', { event: 'shifts_updated' }, (msg) => {
        const payload = (msg && msg.payload) ? msg.payload : (msg || {});
        console.log("⚡ Realtime Broadcast shifts_updated recibido:", payload);
        lastRealtimePingOkAt = Date.now();
        if (payload && (Array.isArray(payload.shifts) || Array.isArray(payload.deletedShiftIds))) {
          applyIncomingRealtimeShiftPatch({
            shiftsPatch: payload.shifts || [],
            deletedIds: payload.deletedShiftIds || [],
            reopened: Boolean(payload.reopened)
          });
        }
        syncShiftsFromCloud().catch(() => {});
        scheduleSyncFromCloud('delivery_shifts');
      })
      // 3b. Escuchar cuando se actualiza Tarifa Fija en cualquier dispositivo del mismo administrador
      .on('broadcast', { event: 'fixed_rates_updated' }, (msg) => {
        const payload = msg.payload || msg;
        console.log("⚡ Realtime Broadcast fixed_rates_updated recibido");
        lastRealtimePingOkAt = Date.now();
        const myAdminId = getActiveAdminId();
        if (payload && Array.isArray(payload.logs) && (!payload.adminId || payload.adminId === myAdminId)) {
          try {
            const currentLocal = getFixedRateLogsRaw();
            const merged = mergeFixedRateLogsArrays(currentLocal, payload.logs);
            persistFixedRateLogsLocal(merged);
            notifySync();
          } catch (e) {
            console.error("Error aplicando fixed_rates_updated inmediato:", e);
          }
        }
        scheduleSyncFromCloud('delivery_settings');
      })
      // 3c. Escuchar ubicaciones GPS y estado (pantalla / 2º plano) en tiempo real (<50ms vía Broadcast)
      .on('broadcast', { event: 'driver_location_updated' }, (msg) => {
        const payload = msg.payload || msg;
        lastRealtimePingOkAt = Date.now();
        if (payload && payload.fid) {
          try {
            const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
            const prev = locations[payload.fid] || {};
            const lat = payload.lat !== undefined && payload.lat !== null ? parseFloat(payload.lat) : prev.lat;
            const lng = payload.lng !== undefined && payload.lng !== null ? parseFloat(payload.lng) : prev.lng;
            locations[payload.fid] = {
              ...prev,
              ...(lat !== undefined && !isNaN(lat) ? { lat } : {}),
              ...(lng !== undefined && !isNaN(lng) ? { lng } : {}),
              updatedAt: payload.updatedAt || prev.updatedAt || new Date().toISOString(),
              ...(payload.appState ? { appState: payload.appState } : {}),
              ...(payload.appStateAt ? { appStateAt: payload.appStateAt } : {}),
              ...(payload.navTarget !== undefined ? { navTarget: payload.navTarget } : (prev.navTarget ? { navTarget: prev.navTarget } : {}))
            };
            safeStorageSet('delivery_driver_locations', JSON.stringify(locations));
            window.dispatchEvent(new CustomEvent('driver-location-updated', { detail: payload }));
          } catch (e) {}
        }
      })
      // 4. postgres_changes como respaldo adicional
      .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
        console.log("Realtime postgres_changes payload received:", payload);
        lastRealtimePingOkAt = Date.now();
        if (payload.table === 'delivery_settings') {
          const record = payload.new || {};
          if (record.key && record.key.startsWith('loc_')) {
            const fid = record.key.substring(4);
            try {
              const val = JSON.parse(record.value);
              const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
              locations[fid] = {
                lat: parseFloat(val.lat),
                lng: parseFloat(val.lng),
                updatedAt: val.updatedAt || val.timestamp,
                ...(val.appState ? { appState: val.appState } : {}),
                ...(val.appStateAt ? { appStateAt: val.appStateAt } : {}),
                ...(val.navTarget ? { navTarget: val.navTarget } : {})
              };
              safeStorageSet('delivery_driver_locations', JSON.stringify(locations));
              window.dispatchEvent(new CustomEvent('driver-location-updated', { detail: { fid, lat: val.lat, lng: val.lng } }));
            } catch (e) {}
            return;
          }
          if (record.key && record.key.startsWith('manual_route_')) {
            try {
              safeStorageSet('delivery_' + record.key, record.value);
              safeStorageSet(record.key, record.value);
              window.dispatchEvent(new CustomEvent('manual-route-status-updated', { detail: { key: record.key, value: record.value } }));
              notifySync();
            } catch (e) {}
            return;
          }
          if (record.key === 'deleted_ticket_ids' && record.value) {
            try {
              const incomingDeleted = JSON.parse(record.value || '[]');
              if (Array.isArray(incomingDeleted) && incomingDeleted.length > 0) {
                registerDeletedTicketIds(incomingDeleted, false);
                notifySync();
              }
            } catch (e) {}
            return;
          }
          if (record.key === 'deleted_shift_ids' && record.value) {
            try {
              const incomingDeletedShifts = JSON.parse(record.value || '[]');
              if (Array.isArray(incomingDeletedShifts)) {
                safeStorageSet('delivery_deleted_shifts', JSON.stringify(incomingDeletedShifts.map(String).filter(Boolean).slice(-MAX_DELETED_SHIFT_TOMBSTONES)));
                if (incomingDeletedShifts.length > 0) {
                  applyIncomingRealtimeShiftPatch({ deletedIds: incomingDeletedShifts });
                } else {
                  notifySync();
                }
              }
            } catch (e) {}
            return;
          }
          if (record.key === 'block_close_shift_with_pending' && record.value !== undefined) {
            try {
              safeStorageSet('delivery_block_close_with_pending', String(record.value));
              notifySync();
            } catch (e) {}
            return;
          }
          if (record.key && (record.key === 'fixed_rate_logs' || record.key.startsWith('fixed_rate_logs_'))) {
            try {
              const myAdminId = getActiveAdminId();
              if (record.key === `fixed_rate_logs_${myAdminId}` || (myAdminId === 'admin' && record.key === 'fixed_rate_logs')) {
                const incoming = JSON.parse(record.value || '[]');
                const currentLocal = getFixedRateLogsRaw();
                const merged = mergeFixedRateLogsArrays(currentLocal, incoming);
                persistFixedRateLogsLocal(merged);
                notifySync();
              }
            } catch (e) {}
            return;
          }
          if (record.key && record.key.startsWith('shift_meta_')) {
            applyIncomingRealtimeShiftPatch({ metaKey: record.key, metaValue: record.value });
            syncShiftsFromCloud().catch(() => {});
            return;
          }
          if (record.key === 'tv_inch_ranges' && record.value) {
            try {
              safeStorageSet('delivery_tv_inch_ranges', record.value);
              notifySync();
            } catch (e) {}
            return;
          }
          if (record.key && (
            record.key.startsWith('fleet_daily_logs_') ||
            record.key.startsWith('fleet_vehicles_') ||
            record.key.startsWith('fleet_fuel_logs_') ||
            record.key.startsWith('fleet_maintenance_logs_') ||
            record.key.startsWith('primedrivecar_sync_settings_')
          )) {
            try {
              const myAdminId = getActiveAdminId();
              if (record.key.endsWith(`_${myAdminId}`)) {
                safeStorageSet(`delivery_${record.key}`, record.value);
                const baseKey = record.key.slice(0, -(myAdminId.length + 1));
                if (baseKey.startsWith('fleet_')) {
                  safeStorageSet(`delivery_${baseKey}`, record.value);
                }
                notifySync();
              }
            } catch (e) {}
            return;
          }
          if (record.key && record.key.startsWith('route_kms_')) {
            try {
              safeStorageSet(`delivery_${record.key}`, record.value);
              notifySync();
            } catch (e) {}
            return;
          }
        }
        if (payload.table === 'delivery_shifts') {
          if (payload.eventType === 'DELETE' && payload.old && payload.old.id) {
            const delId = String(payload.old.id);
            registerDeletedShiftIds([delId], false).catch(() => {});
            applyIncomingRealtimeShiftPatch({ deletedIds: [delId] });
          } else if (payload.new) {
            applyIncomingRealtimeShiftPatch({
              shiftRow: payload.new,
              reopened: payload.new.status === 'open'
            });
          }
          syncShiftsFromCloud().catch(() => {});
          return;
        }
        if (payload.table === 'delivery_tickets') {
          if (payload.eventType === 'DELETE' && payload.old && payload.old.id !== undefined) {
            const delId = String(payload.old.id);
            recentCreatedTickets.delete(delId);
            recentStatusLocks.delete(delId);
            // Registrar inmediatamente en el escudo local de borrados para que ningún UPDATE rezagado ni saveTickets lo resucite
            registerDeletedTicketIds([delId], false).catch(() => {});
            inMemoryHistoricalTickets.delete(delId);
            inMemoryHistoricalTickets.delete(payload.old.id);
            try {
              const localTickets = JSON.parse(localStorage.getItem('delivery_tickets')) || [];
              const filtered = localTickets.filter(t => t && String(t.id) !== delId);
              safeStorageSet('delivery_tickets', JSON.stringify(filtered));
              notifySync();
            } catch (e) {}
          } else if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && payload.new && payload.new.id !== undefined) {
            try {
              const row = payload.new;
              const strId = String(row.id);
              const delSet = getDeletedTicketIdsSet();
              if (!delSet.has(strId)) {
                const parsedN = row.notes ? parseTicketNotes(row.notes) : {};
                const mappedTicket = {
                  id: strId,
                  date: row.date,
                  furgoId: row.furgo_id,
                  furgoLabel: row.furgo_label,
                  routeName: row.route_name,
                  customerName: row.customer_name,
                  phone: row.phone,
                  address: row.address,
                  postcode: row.postcode,
                  notes: row.notes,
                  codAmount: row.cod_amount,
                  provider: row.provider || (Array.isArray(row.tasks) && row.tasks.some(tk => tk.tariffId && String(tk.tariffId).startsWith('DORMITY_')) ? 'dormity' : 'eci'),
                  source: row.source || parsedN.source || null,
                  originalRouteLabel: row.original_route_label || parsedN.originalRouteLabel || null,
                  serviceType: parsedN.serviceType || null,
                  timeSlot: parsedN.timeSlot || null,
                  dormityRouteType: row.dormity_route_type || null,
                  dormityServDiaOption: row.dormity_serv_dia_option || null,
                  tasks: Array.isArray(row.tasks) ? row.tasks : [],
                  totalPrice: parseFloat(row.total_price) || 0,
                  status: row.status,
                  failureReason: row.failure_reason,
                  lat: row.lat,
                  lng: row.lng,
                  completedLat: row.completed_lat,
                  completedLng: row.completed_lng,
                  routeOrder: row.route_order,
                  createdAt: row.created_at,
                  createdBy: row.created_by || 'admin'
                };
                registerRecentStatusLock(strId, {
                  status: mappedTicket.status,
                  failureReason: mappedTicket.failureReason,
                  completedLat: mappedTicket.completedLat,
                  completedLng: mappedTicket.completedLng,
                  completedAt: parsedN.completedAt || null,
                  notes: mappedTicket.notes,
                  furgoId: mappedTicket.furgoId,
                  furgoLabel: mappedTicket.furgoLabel,
                  routeName: mappedTicket.routeName
                });
                const allTickets = getTickets();
                const idx = allTickets.findIndex(t => t && String(t.id) === strId);
                if (idx !== -1) {
                  const prev = allTickets[idx];
                  // Si este dispositivo está guardando en este instante y el ticket tiene _syncStatus:'pending',
                  // NO limpiar su marca ni pisar su edición en vuelo.
                  if (isSaving > 0 && prev._syncStatus === 'pending') {
                    return;
                  }
                  const nextOrder = (prev._syncStatus === 'pending' && prev._pendingType === 'order')
                    ? prev.routeOrder
                    : mappedTicket.routeOrder;
                  allTickets[idx] = {
                    ...prev,
                    ...mappedTicket,
                    routeOrder: nextOrder
                  };
                  if (prev._syncStatus === 'pending' && prev._pendingType !== 'order') {
                    delete allTickets[idx]._syncStatus;
                    delete allTickets[idx]._pendingAt;
                    delete allTickets[idx]._pendingType;
                    delete allTickets[idx]._explicitReopen;
                  }
                } else {
                  allTickets.push(mappedTicket);
                }
                safeSaveTickets(dedupeTicketsById(allTickets));
                notifySync();
                return;
              }
            } catch (e) {
              console.warn("Error aplicando postgres_changes directo de delivery_tickets:", e);
            }
          }
        }
        scheduleSyncFromCloud(payload.table);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          lastRealtimePingOkAt = Date.now();
          console.log('Canal Realtime conectado y listo ✓');
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          const now = Date.now();
          if (now - lastForcedReconnectAt > FORCED_RECONNECT_COOLDOWN_MS) {
            lastForcedReconnectAt = now;
            console.warn(`Canal Realtime desconectado (${status}), reconectando canal...`);
            setupRealtimeChannel();
          }
        }
      });
  } catch (err) {
    console.error("Error setting up Realtime channel:", err);
  }
}

// Verifica si Supabase responde o si el canal necesita reconectarse.
// Si el canal está caído o vuelve de segundo plano prolongado, lo reconecta de forma limpia.
export async function checkAndReconnectIfNeeded(forceReconnect = false) {
  if (!supabase) { await reinitSupabase(true); return; }
  const channelHealthy = isRealtimeChannelHealthy();
  const isStale = lastRealtimePingOkAt > 0 && (Date.now() - lastRealtimePingOkAt) > REALTIME_STALE_THRESHOLD_MS;
  if (!channelHealthy || forceReconnect || isStale) {
    console.log('Canal Realtime reconectando (forzado, inactivo o no saludable)...');
    setupRealtimeChannel();
  }
}

let isTablesInitialized = false;

export async function reinitSupabase(force = false) {
  if (!force && isRealtimeChannelHealthy() && (Date.now() - lastFullReinitAt) < REINIT_MIN_INTERVAL_MS) {
    return;
  }
  if (isSyncing && (Date.now() - reinitStartedAt) > 20000) {
    console.warn('[reinitSupabase] Desbloqueando isSyncing tras superar 20s');
    isSyncing = false;
  }
  if (isSyncing || isSaving > 0) return;
  isSyncing = true;
  reinitStartedAt = Date.now();
  try {
    let url = null;
    let key = null;
    try {
      url = localStorage.getItem('supabase_url');
      key = localStorage.getItem('supabase_key');
    } catch (_) {}
    
    const activeUrl = (url && url !== 'none') ? url : defaultUrl;
    const activeKey = (key && key !== 'none') ? key : defaultKey;
    
    if (activeUrl && activeKey) {
      try {
        if (!supabase) {
          supabase = createSupabaseClientWithTimeout(activeUrl, activeKey);
        }
        setupRealtimeChannel();

        if (!isTablesInitialized) {
          isTablesInitialized = true;
          await initializeSupabaseTables();
        }
        await syncFromCloud();
      } catch (e) {
        console.error("Error in reinitSupabase:", e);
      }
    } else {
      supabase = null;
    }
  } finally {
    isSyncing = false;
    lastFullReinitAt = Date.now();
  }
}

let onDataSyncCallback = null;

export function onDataSync(callback) {
  onDataSyncCallback = callback;
}

function notifySync() {
  if (onDataSyncCallback) {
    try { onDataSyncCallback(); } catch (e) { console.error("Error in onDataSyncCallback:", e); }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('delivery-data-synced'));
  }
}

export async function initializeSupabaseTables() {
  if (!supabase) return;
  try {
    // 1. Check if users are empty in cloud, if so seed from local
    const { data: cloudUsers } = await supabase.from('delivery_users').select('id');
    if (!cloudUsers || cloudUsers.length === 0) {
      const localUsers = JSON.parse(localStorage.getItem('delivery_users')) || [];
      if (localUsers.length > 0) {
        // Fix: ningún envío de esta función comprobaba `error`. Un fallo aquí (columna
        // inexistente, RLS, restricción de unicidad) pasaba completamente inadvertido:
        // ni consola, ni excepción, nada. Se añade el mismo chequeo que ya usan
        // saveTariffs()/saveTickets() en el resto del archivo.
        const { error } = await supabase.from('delivery_users').insert(localUsers.map(u => ({
          id: u.id,
          username: u.username,
          password: u.password,
          label: u.label,
          role: u.role,
          can_search: u.canSearch || false
        })));
        if (error) console.error("Error sembrando delivery_users en Supabase:", error);
      }
    }

    // 2. Check if tariffs are empty, seed from local
    const { data: cloudTariffs } = await supabase.from('delivery_tariffs').select('id');
    if (!cloudTariffs || cloudTariffs.length === 0) {
      const localTariffs = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
      if (localTariffs.length > 0) {
        // Fix: se mandaba el objeto de tarifa tal cual venía de localStorage, que puede
        // llevar el campo `createdBy` (camelCase) una vez ha pasado por saveTariffs() /
        // syncFromCloud() — esa columna no existe en delivery_tariffs (la real es
        // `created_by`), así que el envío entero fallaría. Se aplica el mismo whitelist
        // explícito de columnas reales que ya usa saveTariffs().
        const dbFormatted = localTariffs.map(t => ({
          id: t.id,
          name: t.name,
          block: t.block,
          type: t.type,
          value: t.value,
          created_by: t.createdBy || t.created_by || null
        }));
        const { error } = await supabase.from('delivery_tariffs').insert(dbFormatted);
        if (error) console.error("Error sembrando delivery_tariffs en Supabase:", error);
      }
    }

    // 3. Check if tickets are empty, seed from local (NUNCA si falló el select o contiene borrados)
    const { data: cloudTickets, error: cloudTicketsErr } = await supabase.from('delivery_tickets').select('id').limit(1);
    if (!cloudTicketsErr && Array.isArray(cloudTickets) && cloudTickets.length === 0) {
      const delSetInit = getDeletedTicketIdsSet();
      const localTickets = dedupeTicketsById(JSON.parse(localStorage.getItem('delivery_tickets')) || [])
        .filter(t => t && !delSetInit.has(String(t.id)));
      if (localTickets.length > 0) {
        const formatted = localTickets.map(t => ({
          id: t.id,
          date: t.date,
          furgo_id: t.furgoId,
          furgo_label: t.furgoLabel,
          route_name: t.routeName,
          customer_name: t.customerName,
          phone: t.phone,
          address: t.address,
          postcode: t.postcode,
          notes: t.notes,
          cod_amount: t.codAmount,
          tasks: Array.isArray(t.tasks) ? t.tasks : [],
          total_price: t.totalPrice,
          status: t.status,
          failure_reason: t.failureReason || '',
          lat: t.lat,
          lng: t.lng,
          completed_lat: t.completedLat,
          completed_lng: t.completedLng,
          route_order: t.routeOrder,
          created_at: t.createdAt,
          created_by: t.createdBy || null
        }));
        const { error } = await supabase.from('delivery_tickets').insert(formatted);
        if (error) console.error("Error sembrando delivery_tickets en Supabase:", error);
      }
    }

    // 4. Check if shifts are empty, seed from local (nunca si hubo error de lectura en Supabase)
    const { data: cloudShifts, error: cloudShiftsErr } = await supabase.from('delivery_shifts').select('id').limit(1);
    if (!cloudShiftsErr && (!cloudShifts || cloudShifts.length === 0)) {
      const delShiftSet = getDeletedShiftIdsSet();
      const localShifts = (JSON.parse(localStorage.getItem('delivery_shifts')) || []).filter(s => s && !delShiftSet.has(String(s.id)));
      if (localShifts.length > 0) {
        const formatted = localShifts.map(s => ({
          id: s.id,
          furgo_id: s.furgoId,
          date: s.date,
          status: s.status,
          opened_at: s.openedAt || null,
          closed_at: s.closedAt || null,
          created_by: s.createdBy || 'admin'
        }));
        const { error } = await supabase.from('delivery_shifts').insert(formatted);
        if (error) console.error("Error sembrando delivery_shifts en Supabase:", error);
      }
    }

    // 5. Seed settings
    const { data: cloudSettings } = await supabase.from('delivery_settings').select('key');
    if (!cloudSettings || cloudSettings.length === 0) {
      const mPrice = parseFloat(localStorage.getItem('delivery_module_price')) || 3.81;
      const appName = localStorage.getItem('delivery_app_name') || 'My Delivery Team';
      const startAddr = localStorage.getItem('delivery_default_start_addr') || 'Barcelona, España';
      const endAddr = localStorage.getItem('delivery_default_end_addr') || 'Barcelona, España';
      const { error } = await supabase.from('delivery_settings').insert([
        { key: 'module_price', value: mPrice.toString() },
        { key: 'app_name', value: appName },
        { key: 'default_start_addr', value: startAddr },
        { key: 'default_end_addr', value: endAddr }
      ]);
      if (error) console.error("Error sembrando delivery_settings en Supabase:", error);
    } else {
      const keys = cloudSettings.map(s => s.key);
      const toInsert = [];
      if (!keys.includes('default_start_addr')) {
        toInsert.push({ key: 'default_start_addr', value: localStorage.getItem('delivery_default_start_addr') || 'Barcelona, España' });
      }
      if (!keys.includes('default_end_addr')) {
        toInsert.push({ key: 'default_end_addr', value: localStorage.getItem('delivery_default_end_addr') || 'Barcelona, España' });
      }
      if (!keys.includes('google_maps_api_key')) {
        toInsert.push({ key: 'google_maps_api_key', value: '' });
      }
      if (!keys.includes('mapbox_access_token')) {
        toInsert.push({ key: 'mapbox_access_token', value: '' });
      }
      if (toInsert.length > 0) {
        const { error } = await supabase.from('delivery_settings').insert(toInsert);
        if (error) console.error("Error completando delivery_settings en Supabase:", error);
      }
    }
  } catch (e) {
    console.error("Error seeding Supabase tables:", e);
  }
}

// Normaliza IDs de turnos al formato canónico `${furgoId}_${date}` y fusiona duplicados
// (ej. antiguos registros `ticket_shift_...` o turnos movidos de fecha), dando prioridad a `status === 'closed'`.
export function normalizeAndDeduplicateShifts(shiftsArray) {
  if (!Array.isArray(shiftsArray)) return [];
  const byCanonicalId = new Map();

  shiftsArray.forEach(raw => {
    if (!raw || !raw.furgoId || !raw.date) return;
    const canonicalId = `${raw.furgoId}_${raw.date}`;
    const s = { ...raw, id: canonicalId };
    const existing = byCanonicalId.get(canonicalId);

    if (!existing) {
      byCanonicalId.set(canonicalId, s);
      return;
    }

    // v335: NO dar prioridad ciega a 'closed' si la otra copia es una reapertura pendiente o más reciente por statusUpdatedAt
    const sIsReopenPending = s._syncStatus === 'pending' && s._pendingType === 'reopen';
    const eIsReopenPending = existing._syncStatus === 'pending' && existing._pendingType === 'reopen';
    let isClosed = false;
    let closedSource = null;
    if (sIsReopenPending || eIsReopenPending) {
      isClosed = false;
    } else if (existing.statusUpdatedAt && s.statusUpdatedAt && existing.statusUpdatedAt !== s.statusUpdatedAt) {
      const newer = s.statusUpdatedAt > existing.statusUpdatedAt ? s : existing;
      isClosed = newer.status === 'closed';
      closedSource = isClosed ? newer : null;
    } else {
      isClosed = existing.status === 'closed' || s.status === 'closed';
      closedSource = s.status === 'closed' ? s : (existing.status === 'closed' ? existing : null);
    }

    const mergedPending = existing._syncStatus === 'pending' || s._syncStatus === 'pending';
    const mergedPendingType = sIsReopenPending || eIsReopenPending
      ? 'reopen'
      : (s._pendingType === 'close' || existing._pendingType === 'close')
        ? 'close'
        : (s._pendingType || existing._pendingType || undefined);

    byCanonicalId.set(canonicalId, {
      ...existing,
      ...s,
      id: canonicalId,
      furgoId: s.furgoId,
      date: s.date,
      status: isClosed ? 'closed' : (s.status === 'open' || existing.status === 'open' ? 'open' : (s.status || existing.status || 'open')),
      openedAt: s.openedAt || existing.openedAt || null,
      closedAt: isClosed ? (closedSource?.closedAt || s.closedAt || existing.closedAt || null) : null,
      closedBy: isClosed ? (closedSource?.closedBy || s.closedBy || existing.closedBy || '') : (s.closedBy || existing.closedBy || ''),
      reopenedBy: s.reopenedBy || existing.reopenedBy || '',
      reopenedAt: s.reopenedAt || existing.reopenedAt || null,
      statusUpdatedAt: (s.statusUpdatedAt && existing.statusUpdatedAt)
        ? (s.statusUpdatedAt >= existing.statusUpdatedAt ? s.statusUpdatedAt : existing.statusUpdatedAt)
        : (s.statusUpdatedAt || existing.statusUpdatedAt || null),
      customDriver: s.customDriver || existing.customDriver || '',
      matricula: s.matricula || existing.matricula || '',
      helper: s.helper || existing.helper || '',
      helper2: s.helper2 || existing.helper2 || '',
      observations: s.observations || existing.observations || '',
      routeName: s.routeName || existing.routeName || '',
      kms: s.kms ?? existing.kms ?? null,
      startKms: s.startKms ?? existing.startKms ?? null,
      endKms: s.endKms ?? existing.endKms ?? null,
      summary: isClosed ? ((closedSource && closedSource.summary) || s.summary || existing.summary || null) : null,
      createdBy: s.createdBy || existing.createdBy || 'admin',
      ...(mergedPending ? { _syncStatus: 'pending' } : {}),
      ...(mergedPending && mergedPendingType ? { _pendingType: mergedPendingType } : {})
    });
  });

  return Array.from(byCanonicalId.values());
}

let isCloudSyncRunning = false;
let cloudSyncStartedAt = 0;
let activeSyncToken = 0;
let pendingCloudSyncAgain = false;
let pendingCloudSyncIncludeTickets = false;
const CLOUD_SYNC_MAX_LOCK_MS = 45000;

let isShiftsQuickSyncing = false;
let shiftsQuickSyncStartedAt = 0;

// Sincronización ultraligera dedicada exclusivamente a Turnos y Diario de Kilómetros (~120ms).
// No depende de isCloudSyncRunning ni descarga delivery_tickets, permitiendo refrescar el
// Calendario de Turnos y los Cierres de Turno al instante sin cerrar nunca la aplicación.
export async function syncShiftsFromCloud(retriesLeft = 2) {
  if (!supabase) return false;
  if (isSaving > 0) {
    if (retriesLeft > 0) {
      setTimeout(() => syncShiftsFromCloud(retriesLeft - 1), 1000);
    }
    return false;
  }
  if (isShiftsQuickSyncing && (Date.now() - shiftsQuickSyncStartedAt) < 10000) {
    return false;
  }
  isShiftsQuickSyncing = true;
  shiftsQuickSyncStartedAt = Date.now();
  const startWriteGen = localWriteGeneration;
  try {
    const fetchAllShiftRows = async () => {
      let rows = [];
      let from = 0;
      const pageSize = 1000;
      while (true) {
        const { data: page, error } = await supabase
          .from('delivery_shifts')
          .select('*')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        if (!page || page.length === 0) break;
        rows = rows.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
      return rows;
    };

    const fetchAllShiftMetaRows = async () => {
      let rows = [];
      let from = 0;
      const pageSize = 1000;
      while (true) {
        const { data: page, error } = await supabase
          .from('delivery_settings')
          .select('key, value')
          .like('key', 'shift_meta_%')
          .order('key', { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        if (!page || page.length === 0) break;
        rows = rows.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
      return rows;
    };

    const adminId = getActiveAdminId();
    const [shifts, metaSettings, extraSettingsRes] = await Promise.all([
      fetchAllShiftRows(),
      fetchAllShiftMetaRows(),
      supabase
        .from('delivery_settings')
        .select('key, value')
        .or(`key.eq.fleet_daily_logs_${adminId},key.eq.deleted_shift_ids,key.eq.block_close_shift_with_pending,key.like.route_kms_%`)
        .limit(1000)
    ]);

    if (extraSettingsRes && Array.isArray(extraSettingsRes.data)) {
      for (const s of extraSettingsRes.data) {
        if (!s || !s.key) continue;
        if (s.key === 'deleted_shift_ids' && s.value) {
          try {
            const parsed = JSON.parse(s.value);
            if (Array.isArray(parsed)) {
              safeStorageSet('delivery_deleted_shifts', JSON.stringify(parsed.map(String).filter(Boolean).slice(-MAX_DELETED_SHIFT_TOMBSTONES)));
            }
          } catch (_) {}
        } else if (s.key === 'block_close_shift_with_pending' && s.value !== undefined) {
          safeStorageSet('delivery_block_close_with_pending', String(s.value));
        } else if (s.key === `fleet_daily_logs_${adminId}` && s.value) {
          safeStorageSet(`delivery_${s.key}`, s.value);
          safeStorageSet('delivery_fleet_daily_logs', s.value);
        } else if (s.key.startsWith('route_kms_') && s.value !== undefined && s.value !== null) {
          safeStorageSet(`delivery_${s.key}`, s.value);
        }
      }
    }

    if (Array.isArray(shifts)) {
      let localExisting = [];
      try {
        localExisting = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
      } catch (_) {}
      localExisting = normalizeAndDeduplicateShifts(localExisting);

      const metaMap = new Map();
      (metaSettings || []).forEach(m => {
        if (m && m.key) metaMap.set(m.key, m.value);
      });

      const rawCloudShifts = shifts.map(s => {
        const canonicalId = (s.furgo_id && s.date) ? `${s.furgo_id}_${s.date}` : s.id;
        const rawMetaVal = metaMap.get(`shift_meta_${canonicalId}`) || metaMap.get(`shift_meta_${s.id}`);
        let meta = {
          helper: '',
          helper2: '',
          matricula: '',
          customDriver: '',
          observations: '',
          routeName: '',
          kms: null,
          startKms: null,
          endKms: null,
          summary: null
        };
        if (rawMetaVal) {
          try { meta = { ...meta, ...JSON.parse(rawMetaVal) }; } catch (_) {}
        }
        return {
          id: canonicalId,
          furgoId: s.furgo_id,
          date: s.date,
          status: s.status,
          openedAt: s.opened_at,
          closedAt: s.status === 'closed' ? s.closed_at : null,
          closedBy: meta.closedBy || '',
          reopenedBy: meta.reopenedBy || '',
          reopenedAt: meta.reopenedAt || null,
          statusUpdatedAt: meta.statusUpdatedAt || null,
          routeName: meta.routeName || '',
          summary: s.status === 'closed' ? (meta.summary || null) : null,
          createdBy: s.created_by || 'admin',
          helper: meta.helper || '',
          helper2: meta.helper2 || '',
          matricula: meta.matricula || '',
          customDriver: meta.customDriver || '',
          observations: meta.observations || '',
          kms: meta.kms ?? null,
          startKms: meta.startKms ?? null,
          endKms: meta.endKms ?? null
        };
      });

      const cloudShifts = normalizeAndDeduplicateShifts(rawCloudShifts);
      const deletedShiftSet = getDeletedShiftIdsSet();

      // v335: filtrar también turnos cerrados que estén en deleted_shift_ids (sin excepción)
      const filteredCloudShifts = cloudShifts.filter(s => s && !deletedShiftSet.has(String(s.id)));

      const mergedShifts = [...filteredCloudShifts];
      const pendingLocalShifts = localExisting.filter(s => s && s._syncStatus === 'pending' && !deletedShiftSet.has(String(s.id)));
      pendingLocalShifts.forEach(localS => {
        const cloudIdx = mergedShifts.findIndex(cs => cs.id === localS.id);
        const pType = localS._pendingType || 'meta';
        if (cloudIdx !== -1) {
          const cloud = mergedShifts[cloudIdx];
          if (pType === 'reopen') {
            mergedShifts[cloudIdx] = {
              ...cloud,
              ...localS,
              status: 'open',
              closedAt: null,
              summary: null,
              _syncStatus: 'pending',
              _pendingType: 'reopen'
            };
          } else if (pType === 'close') {
            if (cloud.status === 'closed') {
              const { _syncStatus, _pendingType, ...cleanCloud } = { ...localS, ...cloud };
              mergedShifts[cloudIdx] = cleanCloud;
            } else {
              mergedShifts[cloudIdx] = { ...cloud, ...localS, _syncStatus: 'pending', _pendingType: 'close' };
            }
          } else {
            // Edición de metadatos pendiente: respetar SIEMPRE el status y closedAt de la nube
            mergedShifts[cloudIdx] = {
              ...cloud,
              ...localS,
              status: cloud.status,
              closedAt: cloud.status === 'closed' ? cloud.closedAt : null,
              summary: cloud.status === 'closed' ? (localS.summary || cloud.summary || null) : null,
              _syncStatus: 'pending',
              _pendingType: 'meta'
            };
          }
        } else if (pType === 'reopen' || (pType === 'meta' && localS.status !== 'closed')) {
          mergedShifts.push({ ...localS, _pendingType: pType });
        }
      });

      localExisting.forEach(localS => {
        if (!localS || localS._syncStatus === 'pending' || deletedShiftSet.has(String(localS.id))) return;
        const cloudIdx = mergedShifts.findIndex(cs => cs.id === localS.id);
        if (cloudIdx !== -1) {
          const cloud = mergedShifts[cloudIdx];
          mergedShifts[cloudIdx] = {
            ...cloud,
            status: cloud.status,
            closedAt: cloud.status === 'closed' ? cloud.closedAt : null,
            customDriver: cloud.customDriver || localS.customDriver || '',
            matricula: cloud.matricula || localS.matricula || '',
            helper: cloud.helper || localS.helper || '',
            helper2: cloud.helper2 || localS.helper2 || '',
            observations: cloud.observations || localS.observations || '',
            routeName: cloud.routeName || localS.routeName || '',
            kms: cloud.kms ?? localS.kms ?? null,
            startKms: cloud.startKms ?? localS.startKms ?? null,
            endKms: cloud.endKms ?? localS.endKms ?? null,
            summary: cloud.status === 'closed' ? (cloud.summary || localS.summary || null) : null
          };
        }
      });

      // Aplicar escudo temporal de 45s para reaperturas/cierres locales recientes
      const shieldedShifts = mergedShifts.map(s => {
        const lock = getActiveShiftStatusLock(s.id);
        if (lock && s.status !== lock.status) {
          return {
            ...s,
            status: lock.status,
            closedAt: lock.status === 'closed' ? (s.closedAt || lock.statusUpdatedAt) : null,
            summary: lock.status === 'closed' ? s.summary : null
          };
        }
        return s;
      });

      // Si ocurrió una escritura local (reopen/close/delete/save) mientras bajaban datos, no pisar
      if (localWriteGeneration !== startWriteGen || isSaving > 0) {
        return false;
      }

      const finalMergedStr = JSON.stringify(normalizeAndDeduplicateShifts(shieldedShifts));
      const prevRawStr = localStorage.getItem('delivery_shifts') || '';
      if (finalMergedStr !== prevRawStr) {
        safeStorageSet('delivery_shifts', finalMergedStr);
      }
      notifySync();
      return true;
    }
  } catch (err) {
    console.warn('[syncShiftsFromCloud] Error sincronizando turnos rápidos:', err);
  } finally {
    isShiftsQuickSyncing = false;
  }
  return false;
}

export async function syncFromCloud(includeTickets = true, retriesLeft = 3) {
  if (!supabase) return;
  if (isSaving > 0) {
    // Encolar sincronización garantizada justo al terminar el guardado activo, sin descartarla nunca
    pendingSyncAfterSave = true;
    if (includeTickets) pendingSyncAfterSaveIncludeTickets = true;
    if (retriesLeft > 0) {
      setTimeout(() => syncFromCloud(includeTickets, retriesLeft - 1), 1500);
    }
    return;
  }
  if (isCloudSyncRunning && (Date.now() - cloudSyncStartedAt) > CLOUD_SYNC_MAX_LOCK_MS) {
    console.warn('[syncFromCloud] Desbloqueando isCloudSyncRunning tras superar tiempo límite de seguridad (45s)');
    isCloudSyncRunning = false;
  }
  if (isCloudSyncRunning) {
    pendingCloudSyncAgain = true;
    if (includeTickets) pendingCloudSyncIncludeTickets = true;
    return;
  }
  isCloudSyncRunning = true;
  cloudSyncStartedAt = Date.now();
  const mySyncToken = ++activeSyncToken;
  const startShiftWriteGen = localWriteGeneration;
  try {
    // 0. Pull settings FIRST para conocer inmediatamente la lista global de paradas eliminadas
    // (deleted_ticket_ids) antes de empujar ningún cambio pendiente local a la nube.
    let settings = [];
    let errSettings = null;
    {
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data: page, error: pageErr } = await supabase
          .from('delivery_settings')
          .select('*')
          .order('key', { ascending: true })
          .range(from, from + pageSize - 1);
        if (pageErr) {
          console.error("Error paginando delivery_settings:", pageErr);
          errSettings = pageErr;
          break;
        }
        if (!page || page.length === 0) break;
        settings = settings.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
    }

    if (settings && !errSettings) {
      const deletedRegistryRow = settings.find(s => s && s.key === 'deleted_ticket_ids');
      if (deletedRegistryRow && deletedRegistryRow.value) {
        try {
          const cloudDeletedIds = JSON.parse(deletedRegistryRow.value);
          if (Array.isArray(cloudDeletedIds) && cloudDeletedIds.length > 0) {
            await registerDeletedTicketIds(cloudDeletedIds, false);
          }
        } catch (_) {}
      }
      const deletedShiftsRow = settings.find(s => s && s.key === 'deleted_shift_ids');
      if (deletedShiftsRow && deletedShiftsRow.value) {
        try {
          const cloudDeletedShifts = JSON.parse(deletedShiftsRow.value);
          if (Array.isArray(cloudDeletedShifts)) {
            safeStorageSet('delivery_deleted_shifts', JSON.stringify(cloudDeletedShifts.map(String).filter(Boolean).slice(-MAX_DELETED_SHIFT_TOMBSTONES)));
          }
        } catch (_) {}
      }
      const blockCloseRow = settings.find(s => s && s.key === 'block_close_shift_with_pending');
      if (blockCloseRow && blockCloseRow.value !== undefined) {
        safeStorageSet('delivery_block_close_with_pending', String(blockCloseRow.value));
      }
    }

    // 0b. Empujar a Supabase cualquier ticket o turno pendiente local (_syncStatus === 'pending')
    // que haya quedado en cola, EXCLUYENDO estrictamente cualquier ID eliminado y respetando la
    // regla anti-regresión: un dispositivo con caché vieja NUNCA puede bajar una parada que ya
    // esté en 'success' o 'failed' en la nube a 'pending' ni 'transit' (salvo reapertura explícita),
    // y NUNCA resucitará una parada borrada en la nube por un cambio de estado offline.
    if (!errSettings && mySyncToken === activeSyncToken) {
      isSaving++;
      try {
        const delSetForPrePush = getDeletedTicketIdsSet();
        const allLocalBeforePush = dedupeTicketsById(getTickets());
        const localPendingTickets = allLocalBeforePush.filter(
          t => t && t._syncStatus === 'pending' && !delSetForPrePush.has(String(t.id))
        );
        if (localPendingTickets.length > 0) {
          const orderOnlyTickets = localPendingTickets.filter(t => t._pendingType === 'order');
          const routeNameOnlyTickets = localPendingTickets.filter(t => t._pendingType === 'route_name');
          const gpsOnlyTickets = localPendingTickets.filter(t => t._pendingType === 'gps');
          const fullOrStatusTickets = localPendingTickets.filter(
            t => t._pendingType !== 'order' && t._pendingType !== 'route_name' && t._pendingType !== 'gps'
          );

          const successfullyPushedIds = new Set();
          const discardedDeletedIds = new Set();

          // Subir cambios parciales de orden sin tocar jamás status ni notes
          if (orderOnlyTickets.length > 0) {
            const orderRes = await Promise.all(
              orderOnlyTickets.map(t =>
                supabase.from('delivery_tickets').update({ route_order: t.routeOrder }).eq('id', String(t.id))
              )
            );
            orderOnlyTickets.forEach((t, idx) => {
              if (!orderRes[idx]?.error) successfullyPushedIds.add(String(t.id));
            });
          }

          // Subir cambios parciales de nombre de ruta sin tocar status
          if (routeNameOnlyTickets.length > 0) {
            const rnRes = await Promise.all(
              routeNameOnlyTickets.map(t =>
                supabase.from('delivery_tickets').update({ route_name: t.routeName }).eq('id', String(t.id))
              )
            );
            routeNameOnlyTickets.forEach((t, idx) => {
              if (!rnRes[idx]?.error) successfullyPushedIds.add(String(t.id));
            });
          }

          // Subir cambios parciales de coordenadas GPS de entrega sin tocar status
          if (gpsOnlyTickets.length > 0) {
            const gpsRes = await Promise.all(
              gpsOnlyTickets.map(t =>
                supabase.from('delivery_tickets').update({
                  completed_lat: t.completedLat ?? null,
                  completed_lng: t.completedLng ?? null
                }).eq('id', String(t.id))
              )
            );
            gpsOnlyTickets.forEach((t, idx) => {
              if (!gpsRes[idx]?.error) successfullyPushedIds.add(String(t.id));
            });
          }

          if (fullOrStatusTickets.length > 0) {
            // Consultar estado actual en Supabase de estos IDs para no degradar 'success'/'failed' ni resucitar borrados
            const checkIds = Array.from(new Set(fullOrStatusTickets.map(t => String(t.id))));
            const cloudStateById = new Map();
            let checkSucceeded = false;
            try {
              const { data: existingRows, error: checkErr } = await supabase
                .from('delivery_tickets')
                .select('id, status, notes, failure_reason, completed_lat, completed_lng, furgo_id, furgo_label, route_name')
                .in('id', checkIds);
              if (!checkErr && Array.isArray(existingRows)) {
                checkSucceeded = true;
                existingRows.forEach(r => { if (r && r.id !== undefined) cloudStateById.set(String(r.id), r); });
              }
            } catch (_) {}

            // FIX CRÍTICO v330: un ticket con _pendingType === 'status' JAMÁS cae en upsertList.
            // Si su fila ya fue eliminada en Supabase, se descarta en lugar de resucitarla.
            const statusOnlyList = fullOrStatusTickets.filter(t => t._pendingType === 'status');
            const upsertList = dedupeTicketsById(fullOrStatusTickets.filter(t => t._pendingType !== 'status'));

            if (statusOnlyList.length > 0 && checkSucceeded) {
              for (const t of statusOnlyList) {
                const cloudRow = cloudStateById.get(String(t.id));
                if (!cloudRow) {
                  // La parada fue borrada en Supabase: descartamos el estado pendiente para no resucitarla jamás
                  discardedDeletedIds.add(String(t.id));
                  successfullyPushedIds.add(String(t.id));
                  continue;
                }
                const cloudFinal = cloudRow.status === 'success' || cloudRow.status === 'failed';
                const localNonFinal = !t.status || t.status === 'pending' || t.status === 'transit';
                if (cloudFinal && localNonFinal && !t._explicitReopen) {
                  successfullyPushedIds.add(String(t.id));
                  continue;
                }
                const { error: stErr } = await supabase
                  .from('delivery_tickets')
                  .update({
                    status: t.status,
                    failure_reason: t.failureReason || '',
                    notes: t.notes || '',
                    completed_lat: t.completedLat ?? cloudRow?.completed_lat ?? null,
                    completed_lng: t.completedLng ?? cloudRow?.completed_lng ?? null,
                    furgo_id: t.furgoId,
                    furgo_label: t.furgoLabel,
                    route_name: t.routeName
                  })
                  .eq('id', String(t.id));
                if (!stErr) successfullyPushedIds.add(String(t.id));
              }
            }

            if (upsertList.length > 0) {
              const nowPrePush = Date.now();
              // Solo subir con upsert si ya existe en la nube O si fue creado hace < 30 min (evita resucitar viejos borrados)
              const safeUpsertList = upsertList.filter(t => {
                if (cloudStateById.has(String(t.id))) return true;
                const createdMs = t.createdAt ? new Date(t.createdAt).getTime() : 0;
                const isRecent = !createdMs || (nowPrePush - createdMs) < 30 * 60 * 1000;
                if (!isRecent && checkSucceeded) {
                  discardedDeletedIds.add(String(t.id));
                  successfullyPushedIds.add(String(t.id));
                  return false;
                }
                return true;
              });
              if (safeUpsertList.length > 0) {
                const formattedPending = safeUpsertList.map(t => {
                  const cloudRow = cloudStateById.get(String(t.id));
                  const cloudFinal = cloudRow && (cloudRow.status === 'success' || cloudRow.status === 'failed');
                  const localNonFinal = !t.status || t.status === 'pending' || t.status === 'transit';
                  const preserveCloudCompletion = Boolean(cloudFinal && localNonFinal && !t._explicitReopen);
                  return {
                    id: String(t.id),
                    date: t.date,
                    furgo_id: preserveCloudCompletion ? (cloudRow.furgo_id || t.furgoId) : t.furgoId,
                    furgo_label: preserveCloudCompletion ? (cloudRow.furgo_label || t.furgoLabel) : t.furgoLabel,
                    route_name: preserveCloudCompletion ? (cloudRow.route_name || t.routeName) : t.routeName,
                    customer_name: t.customerName,
                    phone: t.phone,
                    address: t.address,
                    postcode: t.postcode,
                    notes: preserveCloudCompletion ? (cloudRow.notes || t.notes) : t.notes,
                    cod_amount: t.codAmount,
                    tasks: Array.isArray(t.tasks) ? t.tasks : [],
                    total_price: t.totalPrice,
                    status: preserveCloudCompletion ? cloudRow.status : t.status,
                    failure_reason: preserveCloudCompletion ? (cloudRow.failure_reason || '') : (t.failureReason || ''),
                    lat: t.lat,
                    lng: t.lng,
                    completed_lat: preserveCloudCompletion ? (cloudRow.completed_lat ?? t.completedLat) : t.completedLat,
                    completed_lng: preserveCloudCompletion ? (cloudRow.completed_lng ?? t.completedLng) : t.completedLng,
                    route_order: t.routeOrder,
                    created_at: t.createdAt,
                    created_by: t.createdBy || 'admin',
                    dormity_route_type: t.dormityRouteType || null,
                    dormity_serv_dia_option: t.dormityServDiaOption || null
                  };
                });
                const { error: pushTicketsErr } = await supabase.from('delivery_tickets').upsert(formattedPending);
                if (!pushTicketsErr) {
                  safeUpsertList.forEach(t => successfullyPushedIds.add(String(t.id)));
                }
              }
            }
          }

          if (successfullyPushedIds.size > 0) {
            const currentAll = getTickets();
            const cleanedLocal = currentAll
              .filter(t => t && !delSetForPrePush.has(String(t.id)) && !discardedDeletedIds.has(String(t.id)))
              .map(t => {
                if (t && t._syncStatus === 'pending' && successfullyPushedIds.has(String(t.id))) {
                  const { _syncStatus, _pendingAt, _pendingType, _explicitReopen, ...rest } = t;
                  return rest;
                }
                return t;
              });
            safeSaveTickets(cleanedLocal);
            broadcastRealtimeEvent('tickets_updated', { count: successfullyPushedIds.size, timestamp: Date.now() });
          }
        }
      } catch (pushTErr) {
        console.warn("Aviso al reintentar subida de tickets pendientes:", pushTErr);
      } finally {
        isSaving = Math.max(0, isSaving - 1);
      }
    }

    // Paso 0b de turnos (v335): protegido con isSaving, mySyncToken, deleted_shift_ids y separación de _pendingType.
    // Una edición de metadatos ('meta') NUNCA sobrescribe el status en delivery_shifts ni resucita un turno borrado.
    if (!errSettings && mySyncToken === activeSyncToken) {
      isSaving++;
      try {
        const delShiftSetForPush = getDeletedShiftIdsSet();
        const rawLocalShifts = normalizeAndDeduplicateShifts(JSON.parse(localStorage.getItem('delivery_shifts')) || []);
        const localPendingShifts = rawLocalShifts.filter(s => s && s._syncStatus === 'pending' && !delShiftSetForPush.has(String(s.id)));
        if (localPendingShifts.length > 0) {
          const pendingIds = localPendingShifts.map(s => `${s.furgoId}_${s.date}`);
          const { data: remoteRows, error: remoteShiftsErr } = await supabase
            .from('delivery_shifts')
            .select('id, status, opened_at, closed_at, created_by')
            .in('id', pendingIds);
          if (remoteShiftsErr) {
            throw remoteShiftsErr;
          }
          const remoteMap = new Map((remoteRows || []).map(r => [r.id, r]));

          const statusUpsertRows = [];
          const newMetaInsertRows = [];
          const metaPendingRows = [];
          const uploadedIds = new Set();

          for (const s of localPendingShifts) {
            const cid = `${s.furgoId}_${s.date}`;
            const pType = s._pendingType || 'meta';
            const remote = remoteMap.get(cid);

            if (pType === 'reopen') {
              statusUpsertRows.push({
                id: cid,
                furgo_id: s.furgoId,
                date: s.date,
                status: 'open',
                opened_at: remote?.opened_at || s.openedAt || null,
                closed_at: null,
                created_by: remote?.created_by || s.createdBy || getCurrentActorLabel()
              });
              metaPendingRows.push({
                key: `shift_meta_${cid}`,
                value: JSON.stringify({
                  helper: s.helper || '',
                  helper2: s.helper2 || '',
                  matricula: s.matricula || '',
                  customDriver: s.customDriver || '',
                  observations: s.observations || '',
                  routeName: s.routeName || '',
                  kms: s.kms ?? null,
                  startKms: s.startKms ?? null,
                  endKms: s.endKms ?? null,
                  summary: null,
                  reopenedBy: s.reopenedBy || getCurrentActorLabel(),
                  reopenedAt: s.reopenedAt || new Date().toISOString(),
                  statusUpdatedAt: s.statusUpdatedAt || new Date().toISOString()
                })
              });
              uploadedIds.add(cid);
            } else if (pType === 'close') {
              // Solo subir si la nube no está cerrada y no hubo una reapertura más reciente
              if (!remote || remote.status !== 'closed') {
                statusUpsertRows.push({
                  id: cid,
                  furgo_id: s.furgoId,
                  date: s.date,
                  status: 'closed',
                  opened_at: remote?.opened_at || s.openedAt || null,
                  closed_at: s.closedAt || new Date().toISOString(),
                  created_by: remote?.created_by || s.createdBy || getCurrentActorLabel()
                });
              }
              metaPendingRows.push({
                key: `shift_meta_${cid}`,
                value: JSON.stringify({
                  helper: s.helper || '',
                  helper2: s.helper2 || '',
                  matricula: s.matricula || '',
                  customDriver: s.customDriver || '',
                  observations: s.observations || '',
                  routeName: s.routeName || '',
                  kms: s.kms ?? null,
                  startKms: s.startKms ?? null,
                  endKms: s.endKms ?? null,
                  summary: s.summary || null,
                  closedBy: s.closedBy || getCurrentActorLabel(),
                  statusUpdatedAt: s.statusUpdatedAt || new Date().toISOString()
                })
              });
              uploadedIds.add(cid);
            } else {
              // Solo metadatos ('meta'): si el turno NO existe en la nube y aquí estaba closed, fue borrado -> NO resucitar
              if (!remote && s.status === 'closed') {
                uploadedIds.add(cid); // descartar pending obsoleto
                continue;
              }
              if (!remote) {
                newMetaInsertRows.push({
                  id: cid,
                  furgo_id: s.furgoId,
                  date: s.date,
                  status: 'open',
                  opened_at: s.openedAt || new Date().toISOString(),
                  closed_at: null,
                  created_by: s.createdBy || getCurrentActorLabel()
                });
              }
              metaPendingRows.push({
                key: `shift_meta_${cid}`,
                value: JSON.stringify({
                  helper: s.helper || '',
                  helper2: s.helper2 || '',
                  matricula: s.matricula || '',
                  customDriver: s.customDriver || '',
                  observations: s.observations || '',
                  routeName: s.routeName || '',
                  kms: s.kms ?? null,
                  startKms: s.startKms ?? null,
                  endKms: s.endKms ?? null,
                  summary: (remote ? remote.status === 'closed' : false) ? (s.summary || null) : null,
                  ...(s.closedBy ? { closedBy: s.closedBy } : {}),
                  ...(s.reopenedBy ? { reopenedBy: s.reopenedBy } : {}),
                  ...(s.reopenedAt ? { reopenedAt: s.reopenedAt } : {}),
                  ...(s.statusUpdatedAt ? { statusUpdatedAt: s.statusUpdatedAt } : {})
                })
              });
              uploadedIds.add(cid);
            }
          }

          let pushOk = true;
          if (metaPendingRows.length > 0) {
            const { error: metaErr } = await supabase.from('delivery_settings').upsert(metaPendingRows);
            if (metaErr) pushOk = false;
          }
          if (pushOk && newMetaInsertRows.length > 0) {
            const { error: insertMetaShiftsErr } = await supabase
              .from('delivery_shifts')
              .upsert(newMetaInsertRows, { onConflict: 'id', ignoreDuplicates: true });
            if (insertMetaShiftsErr) pushOk = false;
          }
          if (pushOk && statusUpsertRows.length > 0) {
            const { error: pushShiftsErr } = await supabase.from('delivery_shifts').upsert(statusUpsertRows);
            if (pushShiftsErr) pushOk = false;
          }

          if (pushOk && uploadedIds.size > 0) {
            // Releer localStorage FRESCO antes de limpiar _syncStatus para no pisar eventos Realtime en vuelo
            const freshLocal = normalizeAndDeduplicateShifts(JSON.parse(localStorage.getItem('delivery_shifts')) || []);
            const cleanedShifts = freshLocal.map(s => {
              if (s && uploadedIds.has(s.id) && s._syncStatus === 'pending') {
                const { _syncStatus, _pendingType, ...rest } = s;
                return rest;
              }
              return s;
            });
            safeStorageSet('delivery_shifts', JSON.stringify(cleanedShifts));
            broadcastRealtimeEvent('shifts_updated', { timestamp: Date.now(), shiftIds: Array.from(uploadedIds) });
          }
        }
      } catch (pushSErr) {
        console.warn("Aviso al reintentar subida de turnos pendientes:", pushSErr);
      } finally {
        isSaving = Math.max(0, isSaving - 1);
      }
    }

    // Pull Users
    // Fix: mismo motivo que delivery_tickets/delivery_settings/delivery_shifts —
    // select('*') sin paginar se corta en silencio a las 1000 filas que PostgREST
    // devuelve por defecto. Hoy delivery_users tiene muchas menos filas que ese
    // límite, pero crece con cada empleado/chofer nuevo, así que se pagina igual
    // por consistencia y para blindarla antes de que se acerque al límite.
    let users = [];
    let errUsers = null;
    {
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data: page, error: pageErr } = await supabase
          .from('delivery_users')
          // Seguridad: se excluye a propósito la columna `password` de esta
          // sincronización general (se descargaba a TODOS los dispositivos, con
          // las contraseñas —a veces en texto plano— de TODO el equipo). Ahora
          // esa columna solo se lee dentro de la Edge Function "verify-login",
          // nunca en el navegador. Si se añaden columnas nuevas a delivery_users
          // en el futuro, hay que añadirlas aquí explícitamente (no usar '*').
          .select('id, username, label, role, can_search, created_by, email, auth_uid, active, permissions')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (pageErr) {
          console.error("Error paginando delivery_users:", pageErr);
          errUsers = pageErr;
          break;
        }
        if (!page || page.length === 0) break;
        users = users.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
    }
    if (users && !errUsers) {
      let localCurrent = [];
      try {
        localCurrent = JSON.parse(localStorage.getItem('delivery_users')) || [];
      } catch (e) {}

      const localUsers = users.map(u => {
        const existingLocal = localCurrent.find(lu => lu.id === u.id);
        
        let pVal = u.permissions;
        if (pVal === undefined || pVal === null) {
          const settingKey = `user_permissions_${u.id}`;
          const metaSetting = settings ? settings.find(s => s.key === settingKey) : null;
          if (metaSetting) {
            pVal = metaSetting.value;
          } else {
            pVal = existingLocal ? existingLocal.permissions : null;
          }
        }

        let allowedProvs = u.allowed_providers || u.allowedProviders;
        if (!allowedProvs || !Array.isArray(allowedProvs) || allowedProvs.length === 0) {
          const settingKey = `user_allowed_providers_${u.id}`;
          const provSetting = settings ? settings.find(s => s.key === settingKey) : null;
          if (provSetting && provSetting.value) {
            try {
              allowedProvs = JSON.parse(provSetting.value);
            } catch (e) {}
          }
          if ((!allowedProvs || !Array.isArray(allowedProvs) || allowedProvs.length === 0) && existingLocal && existingLocal.allowedProviders) {
            allowedProvs = existingLocal.allowedProviders;
          }
        }
        if (!allowedProvs || !Array.isArray(allowedProvs) || allowedProvs.length === 0) {
          allowedProvs = ['eci', 'dormity'];
        }

        return {
          id: u.id,
          username: u.username,
          password: u.password,
          label: u.label,
          role: u.role,
          canSearch: u.can_search || false,
          createdBy: u.created_by || 'admin',
          mustChangePassword: !!u.must_change_password,
          permissions: pVal,
          allowedProviders: allowedProvs,
          email: u.email || null,
          auth_uid: u.auth_uid || null,
          active: u.active !== false
        };
      });
      safeStorageSet('delivery_users', JSON.stringify(localUsers));
    }

    // Pull Tariffs
    // Fix: mismo motivo que delivery_users justo arriba — delivery_tariffs crece
    // con cada administrador nuevo (cada uno recibe su propia copia del
    // catálogo), así que conviene protegerla antes de que se acerque al límite
    // de 1000 filas por petición.
    let tariffs = [];
    let errTariffs = null;
    {
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data: page, error: pageErr } = await supabase
          .from('delivery_tariffs')
          .select('*')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (pageErr) {
          console.error("Error paginando delivery_tariffs:", pageErr);
          errTariffs = pageErr;
          break;
        }
        if (!page || page.length === 0) break;
        tariffs = tariffs.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
    }
    if (tariffs && !errTariffs) {
      const localTariffs = tariffs.map(t => ({
        id: t.id,
        name: t.name,
        block: t.block,
        type: t.type,
        value: parseFloat(t.value) || 0,
        createdBy: t.created_by || null,
        provider: t.provider || 'eci'
      }));

      // Si SPAR o SSUE no existen aún en el catálogo descargado, se añaden con su valor
      // inicial por defecto (5.23 €), pero NUNCA se sobrescribe un precio que el usuario haya editado.
      if (!localTariffs.some(t => t.id === 'SPAR' || t.id.startsWith('SPAR_'))) {
        localTariffs.push({ id: 'SPAR', name: 'Soporte de Pared', block: 'Paquetería', type: 'fixed', value: 5.23, createdBy: null, provider: 'eci' });
      }
      if (!localTariffs.some(t => t.id === 'SSUE' || t.id.startsWith('SSUE_'))) {
        localTariffs.push({ id: 'SSUE', name: 'Soporte de Suelo', block: 'Paquetería', type: 'fixed', value: 5.23, createdBy: null, provider: 'eci' });
      }

      // Preservar tarifas personalizadas creadas localmente para que no se borren en caso de desfase
      let existingLocal = [];
      try {
        existingLocal = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
      } catch (e) {}
      const cloudIds = new Set(localTariffs.map(t => t.id));
      const preservedCustom = existingLocal.filter(t => t && t.id && t.id.startsWith('CUSTOM_') && !cloudIds.has(t.id));
      const mergedTariffs = [...localTariffs, ...preservedCustom];

      safeStorageSet('delivery_tariffs', JSON.stringify(mergedTariffs));
    }

    // Pull Tickets (se omite si el cambio detectado por Realtime no afecta a delivery_tickets,
    // para no volver a descargar la tabla completa -principal causa de egress- en cada cambio menor)
    if (includeTickets) {
    // Fix: `select('*')` sin paginar se corta en silencio en las 1000 filas que
    // PostgREST devuelve por defecto por petición. Con más de 1000 repartos en la
    // tabla (ya superado), esto hacía que la app cargara solo una porción parcial y
    // variable de los repartos —nunca exactamente la misma— y cada pantalla (Informe
    // del Día, Gestión de Repartos, Dashboard, etc.) mostrara un conteo distinto e
    // incompleto sin ningún aviso. Se pagina explícitamente con .range() hasta traer
    // todas las filas, ordenando por id para que la paginación sea estable.
    let tickets = [];
    let errTickets = null;
    const pullStartGen = localWriteGeneration;
    {
      const pageSize = 1000;
      let from = 0;
      // Fix Egress crítico: Acotar la sincronización rutinaria de fondo a los últimos
      // 15 días (685 repartos en una sola página de petición en vez de 2.500+ en 3 páginas).
      // Los datos históricos anteriores a 15 días se conservan en localStorage y se consultan
      // bajo demanda con fetchHistoricalTickets si se abre un periodo anterior en administración.
      const syncCutoffDate = new Date(Date.now() - 15 * 24 * 3600 * 1000).toISOString().split('T')[0];
      while (true) {
        const { data: page, error: pageErr } = await supabase
          .from('delivery_tickets')
          .select('*')
          .gte('date', syncCutoffDate)
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (pageErr) {
          console.error("Error paginando delivery_tickets:", pageErr);
          errTickets = pageErr;
          break;
        }
        if (!page || page.length === 0) break;
        tickets = tickets.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
    }
    if (mySyncToken !== activeSyncToken) return;
    if (tickets && !errTickets) {
      const cloudTickets = dedupeTicketsById(tickets.map(t => {
        const parsedN = t.notes ? parseTicketNotes(t.notes) : {};
        return {
          id: String(t.id),
          date: t.date,
          furgoId: t.furgo_id,
          furgoLabel: t.furgo_label,
          routeName: t.route_name,
          customerName: t.customer_name,
          phone: t.phone,
          address: t.address,
          postcode: t.postcode,
          notes: t.notes,
          codAmount: t.cod_amount,
          provider: t.provider || (t.tasks && t.tasks.some(tk => tk.tariffId && String(tk.tariffId).startsWith('DORMITY_')) ? 'dormity' : 'eci'),
          source: t.source || parsedN.source || null,
          originalRouteLabel: t.original_route_label || parsedN.originalRouteLabel || null,
          serviceType: parsedN.serviceType || null,
          timeSlot: parsedN.timeSlot || null,
          dormityRouteType: t.dormity_route_type || null,
          dormityServDiaOption: t.dormity_serv_dia_option || null,
          tasks: Array.isArray(t.tasks) ? t.tasks : [],
          totalPrice: parseFloat(t.total_price) || 0,
          status: t.status,
          failureReason: t.failure_reason,
          lat: t.lat,
          lng: t.lng,
          completedLat: t.completed_lat,
          completedLng: t.completed_lng,
          routeOrder: t.route_order,
          createdAt: t.created_at,
          createdBy: t.created_by || 'admin'
        };
      }));

      // Offline-First reconciliation: merge cloud tickets with pending local tickets (localStorage + RAM)
      let localCurrent = getTickets();

      const deletedStrSet = getDeletedTicketIdsSet();
      const stillPendingDeleteIds = cloudTickets.filter(t => t && deletedStrSet.has(String(t.id))).map(t => String(t.id));
      if (stillPendingDeleteIds.length > 0) {
        // Reintentar borrado en la nube si algún otro dispositivo había resucitado estos IDs,
        // pero CONSERVANDO siempre los IDs en delivery_deleted_tickets como escudo permanente.
        secureDelete('delivery_tickets', stillPendingDeleteIds).catch(err => {
          console.error("Error reintentando borrado remoto pendiente de tickets:", err);
        });
      }

      const nowMs = Date.now();
      const isFreshPending = (t) => {
        if (!t || t._syncStatus !== 'pending') return false;
        if (deletedStrSet.has(String(t.id))) return false;
        if (isSaving > 0) return true;
        const ts = t._pendingAt || (t.completedAt ? new Date(t.completedAt).getTime() : 0) || (t.createdAt ? new Date(t.createdAt).getTime() : 0);
        return ts === 0 || (nowMs - ts) < 24 * 3600 * 1000;
      };
      const pendingLocal = localCurrent.filter(isFreshPending);
      const filteredCloud = cloudTickets.filter(t => t && !deletedStrSet.has(String(t.id)));

      const localById = {};
      localCurrent.forEach(t => { if (t && t.id !== undefined && t.id !== null && !deletedStrSet.has(String(t.id))) localById[String(t.id)] = t; });

      const mergedTickets = filteredCloud.map(cloudT => {
        const strId = String(cloudT.id);
        let baseCloud = cloudT;

        // Proteger cambios de estado recién confirmados (<20s) frente a una lectura en vuelo anterior
        const activeLock = getActiveStatusLock(strId);
        if (activeLock && activeLock.status && baseCloud.status !== activeLock.status) {
          const cloudAlreadyFinal = baseCloud.status === 'success' || baseCloud.status === 'failed';
          const lockIsTransit = activeLock.status === 'transit';
          if (!(cloudAlreadyFinal && lockIsTransit)) {
            baseCloud = {
              ...baseCloud,
              status: activeLock.status,
              ...(activeLock.failureReason !== undefined ? { failureReason: activeLock.failureReason } : {}),
              ...(activeLock.completedLat !== undefined && activeLock.completedLat !== null ? { completedLat: activeLock.completedLat } : {}),
              ...(activeLock.completedLng !== undefined && activeLock.completedLng !== null ? { completedLng: activeLock.completedLng } : {}),
              ...(activeLock.notes !== undefined ? { notes: activeLock.notes } : {}),
              ...(activeLock.furgoId ? { furgoId: activeLock.furgoId } : {}),
              ...(activeLock.furgoLabel ? { furgoLabel: activeLock.furgoLabel } : {}),
              ...(activeLock.routeName ? { routeName: activeLock.routeName } : {})
            };
          }
        }

        const localT = localById[strId];
        if (!localT) return baseCloud;

        if (isFreshPending(localT)) {
          if (localT._pendingType === 'order') {
            return {
              ...baseCloud,
              routeOrder: localT.routeOrder,
              _syncStatus: 'pending',
              _pendingType: 'order',
              _pendingAt: localT._pendingAt
            };
          }
          if (localT._pendingType === 'route_name') {
            return {
              ...baseCloud,
              routeName: localT.routeName,
              _syncStatus: 'pending',
              _pendingType: 'route_name',
              _pendingAt: localT._pendingAt
            };
          }
          if (localT._pendingType === 'gps') {
            return {
              ...baseCloud,
              completedLat: localT.completedLat ?? baseCloud.completedLat,
              completedLng: localT.completedLng ?? baseCloud.completedLng,
              _syncStatus: 'pending',
              _pendingType: 'gps',
              _pendingAt: localT._pendingAt
            };
          }
          // Regla anti-regresión: si en la nube ya está en 'success' o 'failed' y en local estaba 'pending'/'transit'
          // sin reapertura explícita, prevalece el estado completado de la nube.
          const cloudFinal = baseCloud.status === 'success' || baseCloud.status === 'failed';
          const localNonFinal = !localT.status || localT.status === 'pending' || localT.status === 'transit';
          if (cloudFinal && localNonFinal && !localT._explicitReopen) {
            return {
              ...localT,
              status: baseCloud.status,
              failureReason: baseCloud.failureReason,
              notes: baseCloud.notes || localT.notes,
              completedLat: baseCloud.completedLat ?? localT.completedLat,
              completedLng: baseCloud.completedLng ?? localT.completedLng,
              furgoId: baseCloud.furgoId || localT.furgoId,
              furgoLabel: baseCloud.furgoLabel || localT.furgoLabel,
              routeName: baseCloud.routeName || localT.routeName
            };
          }
          return localT;
        }

        if (baseCloud.routeOrder !== undefined && baseCloud.routeOrder !== null) {
          return baseCloud;
        }

        if (localT.routeOrder !== undefined && localT.routeOrder !== null) {
          return { ...baseCloud, routeOrder: localT.routeOrder };
        }

        return baseCloud;
      });

      pendingLocal.forEach(localT => {
        if (deletedStrSet.has(String(localT.id))) return;
        const cloudIndex = mergedTickets.findIndex(t => String(t.id) === String(localT.id));
        if (cloudIndex !== -1) {
          // Ya reconciliado con reglas anti-regresión en el map superior
          return;
        } else {
          // Solo insertar un ticket local que no está en la nube si fue creado hace menos de 30 minutos
          // (evita que un ticket antiguo que fue borrado en otro móvil mientras no existía su registro
          // en deleted_ticket_ids vuelva a colarse por haber quedado con _syncStatus='pending').
          const createdMs = localT.createdAt ? new Date(localT.createdAt).getTime() : 0;
          const isRecentlyCreatedOffline = !createdMs || (nowMs - createdMs) < 30 * 60 * 1000;
          if (isRecentlyCreatedOffline) {
            mergedTickets.push(localT);
          }
        }
      });

      // Blindaje anti-desaparición (stale-read overwrite): si una parada se creó en este dispositivo
      // en los últimos 45s (o mientras esta descarga estaba en vuelo), JAMÁS puede ser borrada por un
      // snapshot anterior de Supabase (causa directa de recreación duplicada por el usuario).
      const activeRecentCreated = getActiveRecentCreatedTickets(deletedStrSet);
      activeRecentCreated.forEach(rcT => {
        const strId = String(rcT.id);
        if (deletedStrSet.has(strId)) return;
        const alreadyIdx = mergedTickets.findIndex(t => String(t.id) === strId);
        if (alreadyIdx === -1) {
          const freshLocal = localById[strId] || rcT;
          mergedTickets.push(freshLocal);
        }
      });

      // Si hubo escrituras locales mientras esta descarga estaba en vuelo, encolar otro sync suave
      if (localWriteGeneration !== pullStartGen) {
        pendingCloudSyncAgain = true;
        pendingCloudSyncIncludeTickets = true;
      }

      const historicalLocal = localCurrent.filter(t => t && t.date && t.date < syncCutoffDate && !deletedStrSet.has(String(t.id)));
      historicalLocal.forEach(histT => {
        const existingIndex = mergedTickets.findIndex(t => String(t.id) === String(histT.id));
        if (existingIndex === -1) {
          mergedTickets.push(histT);
        }
      });

      const dedupedMerged = dedupeTicketsById(mergedTickets);

      // Purgar de la memoria RAM (inMemoryHistoricalTickets) cualquier ticket del periodo activo
      // (>= syncCutoffDate) que ya no exista en Supabase (ej. eliminado o movido desde otro dispositivo).
      const mergedIdsSet = new Set(dedupedMerged.map(t => String(t.id)));
      inMemoryHistoricalTickets.forEach((memT, memId) => {
        if (!memT || !memT.date || (memT.date >= syncCutoffDate && !mergedIdsSet.has(String(memId)))) {
          inMemoryHistoricalTickets.delete(memId);
        }
      });

      if (mySyncToken === activeSyncToken) {
        safeSaveTickets(dedupedMerged);
      }
    }
    }

    // Pull Shifts
    // Fix: mismo problema que delivery_tickets/delivery_settings — select('*') sin
    // paginar se corta en silencio a las 1000 filas. delivery_shifts crece con cada
    // turno abierto/cerrado por cada furgoneta, así que se pagina igual por seguridad.
    let shifts = [];
    let errShifts = null;
    {
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data: page, error: pageErr } = await supabase
          .from('delivery_shifts')
          .select('*')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (pageErr) {
          console.error("Error paginando delivery_shifts:", pageErr);
          errShifts = pageErr;
          break;
        }
        if (!page || page.length === 0) break;
        shifts = shifts.concat(page);
        if (page.length < pageSize) break;
        from += pageSize;
      }
    }

    if (shifts && !errShifts) {
      // Load existing local shifts so we can preserve any pending/unsaved metadata
      let localExisting = [];
      try {
        localExisting = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
      } catch (e) {}

      // Refrescar shift_meta_% paginado (v335: sin límite fijo de 1000) si pasó tiempo descargando tickets
      let freshMetaMap = null;
      if (includeTickets) {
        try {
          let allFreshMetas = [];
          let mFrom = 0;
          const mPageSize = 1000;
          while (true) {
            const { data: freshPage, error: freshErr } = await supabase
              .from('delivery_settings')
              .select('key, value')
              .like('key', 'shift_meta_%')
              .order('key', { ascending: true })
              .range(mFrom, mFrom + mPageSize - 1);
            if (freshErr || !freshPage || freshPage.length === 0) break;
            allFreshMetas = allFreshMetas.concat(freshPage);
            if (freshPage.length < mPageSize) break;
            mFrom += mPageSize;
          }
          if (allFreshMetas.length > 0) {
            freshMetaMap = new Map();
            allFreshMetas.forEach(m => { if (m && m.key) freshMetaMap.set(m.key, m.value); });
          }
        } catch (_) {}
      }

      const safeSettings = (settings && !errSettings) ? settings : [];

      const rawCloudShifts = shifts.map(s => {
        const canonicalId = (s.furgo_id && s.date) ? `${s.furgo_id}_${s.date}` : s.id;
        const freshMetaVal = freshMetaMap ? (freshMetaMap.get(`shift_meta_${canonicalId}`) || freshMetaMap.get(`shift_meta_${s.id}`)) : null;
        const metaSetting = freshMetaVal
          ? { value: freshMetaVal }
          : (safeSettings.find(set => set.key === `shift_meta_${canonicalId}`) || safeSettings.find(set => set.key === `shift_meta_${s.id}`));
        let meta = {
          helper: '',
          helper2: '',
          matricula: '',
          customDriver: '',
          observations: '',
          routeName: '',
          kms: null,
          startKms: null,
          endKms: null,
          summary: null
        };
        if (metaSetting) {
          try {
            meta = { ...meta, ...JSON.parse(metaSetting.value) };
          } catch (e) {
            console.error("Error parsing shift meta:", e);
          }
        }
        return {
          id: canonicalId,
          furgoId: s.furgo_id,
          date: s.date,
          status: s.status,
          openedAt: s.opened_at,
          closedAt: s.status === 'closed' ? s.closed_at : null,
          closedBy: meta.closedBy || '',
          reopenedBy: meta.reopenedBy || '',
          reopenedAt: meta.reopenedAt || null,
          statusUpdatedAt: meta.statusUpdatedAt || null,
          routeName: meta.routeName || '',
          summary: s.status === 'closed' ? (meta.summary || null) : null,
          createdBy: s.created_by || 'admin',
          helper: meta.helper || '',
          helper2: meta.helper2 || '',
          matricula: meta.matricula || '',
          customDriver: meta.customDriver || '',
          observations: meta.observations || '',
          kms: meta.kms ?? null,
          startKms: meta.startKms ?? null,
          endKms: meta.endKms ?? null
        };
      });

      const cloudShifts = normalizeAndDeduplicateShifts(rawCloudShifts);
      localExisting = normalizeAndDeduplicateShifts(localExisting);

      // Limpiar de Supabase cualquier fila huérfana con ID sintético antiguo `ticket_shift_...`
      const straySyntheticShiftIds = shifts
        .filter(s => s && typeof s.id === 'string' && s.id.startsWith('ticket_shift_'))
        .map(s => s.id);
      if (straySyntheticShiftIds.length > 0) {
        secureDelete('delivery_shifts', straySyntheticShiftIds).catch(() => {});
      }

      const deletedShiftSet = getDeletedShiftIdsSet();

      // Reintentar borrado remoto de cualquier turno aún presente en Supabase que esté en deleted_shift_ids
      const stillPendingDeleteShiftIds = cloudShifts
        .filter(s => s && deletedShiftSet.has(String(s.id)))
        .map(s => s.id);
      if (stillPendingDeleteShiftIds.length > 0) {
        secureDelete('delivery_shifts', stillPendingDeleteShiftIds).catch(() => {});
      }

      // v335: excluir estrictamente cualquier turno en deleted_shift_ids (incluso si era 'closed' o tenía openedAt)
      const filteredCloudShifts = cloudShifts.filter(s => s && !deletedShiftSet.has(String(s.id)));

      const mergedShifts = [...filteredCloudShifts];

      const pendingLocalShifts = localExisting.filter(s => s && s._syncStatus === 'pending' && !deletedShiftSet.has(String(s.id)));
      pendingLocalShifts.forEach(localS => {
        const cloudIdx = mergedShifts.findIndex(cs => cs.id === localS.id);
        const pType = localS._pendingType || 'meta';
        if (cloudIdx !== -1) {
          const cloud = mergedShifts[cloudIdx];
          if (pType === 'reopen') {
            mergedShifts[cloudIdx] = {
              ...cloud,
              ...localS,
              status: 'open',
              closedAt: null,
              summary: null,
              _syncStatus: 'pending',
              _pendingType: 'reopen'
            };
          } else if (pType === 'close') {
            if (cloud.status === 'closed') {
              const { _syncStatus, _pendingType, ...cleanCloud } = { ...localS, ...cloud };
              mergedShifts[cloudIdx] = cleanCloud;
            } else {
              mergedShifts[cloudIdx] = { ...cloud, ...localS, _syncStatus: 'pending', _pendingType: 'close' };
            }
          } else {
            // Edición de metadatos pendiente: conservar SIEMPRE el status y closedAt de la nube (sin envenenar cola)
            mergedShifts[cloudIdx] = {
              ...cloud,
              ...localS,
              status: cloud.status,
              closedAt: cloud.status === 'closed' ? cloud.closedAt : null,
              summary: cloud.status === 'closed' ? (localS.summary || cloud.summary || null) : null,
              _syncStatus: 'pending',
              _pendingType: 'meta'
            };
          }
        } else if (pType === 'reopen' || (pType === 'meta' && localS.status !== 'closed')) {
          mergedShifts.push({ ...localS, _pendingType: pType });
        }
      });

      localExisting.forEach(localS => {
        if (!localS || localS._syncStatus === 'pending' || deletedShiftSet.has(String(localS.id))) return;
        const cloudIdx = mergedShifts.findIndex(cs => cs.id === localS.id);
        if (cloudIdx !== -1) {
          const cloud = mergedShifts[cloudIdx];
          mergedShifts[cloudIdx] = {
            ...cloud,
            status: cloud.status,
            closedAt: cloud.status === 'closed' ? cloud.closedAt : null,
            customDriver: cloud.customDriver || localS.customDriver || '',
            matricula: cloud.matricula || localS.matricula || '',
            helper: cloud.helper || localS.helper || '',
            helper2: cloud.helper2 || localS.helper2 || '',
            observations: cloud.observations || localS.observations || '',
            routeName: cloud.routeName || localS.routeName || '',
            kms: cloud.kms ?? localS.kms ?? null,
            startKms: cloud.startKms ?? localS.startKms ?? null,
            endKms: cloud.endKms ?? localS.endKms ?? null,
            summary: cloud.status === 'closed' ? (cloud.summary || localS.summary || null) : null
          };
        }
        // Nota v335: si localS NO está pending y ya NO existe en la nube, fue borrado en otro dispositivo -> NO conservarlo
      });

      // Aplicar escudo temporal de 45s para reaperturas/cierres locales recientes
      const shieldedShifts = mergedShifts.map(s => {
        const lock = getActiveShiftStatusLock(s.id);
        if (lock && s.status !== lock.status) {
          return {
            ...s,
            status: lock.status,
            closedAt: lock.status === 'closed' ? (s.closedAt || lock.statusUpdatedAt) : null,
            summary: lock.status === 'closed' ? s.summary : null
          };
        }
        return s;
      });

      if (mySyncToken === activeSyncToken && isSaving === 0 && localWriteGeneration === startShiftWriteGen) {
        safeStorageSet('delivery_shifts', JSON.stringify(normalizeAndDeduplicateShifts(shieldedShifts)));
      }
    }

    if (settings && !errSettings) {
      let sessionUser = null;
      try {
        const savedUser = localStorage.getItem('delivery_session');
        if (savedUser) sessionUser = JSON.parse(savedUser);
      } catch (e) {}

      const userId = sessionUser ? sessionUser.id : null;

      // Rangos de pulgadas de TV editables (compartidos en la nube para todos los dispositivos)
      const tvRangesSetting = settings.find(s => s.key === 'tv_inch_ranges');
      if (tvRangesSetting && tvRangesSetting.value) {
        safeStorageSet('delivery_tv_inch_ranges', tvRangesSetting.value);
      }

      // Module Price
      if (userId) {
        const mPriceKey = `module_price_${userId}`;
        let mPrice = settings.find(s => s.key === mPriceKey);
        if (!mPrice) {
          mPrice = settings.find(s => s.key === 'module_price');
        }
        if (mPrice) {
          safeStorageSet(`delivery_module_price_${userId}`, JSON.stringify(parseFloat(mPrice.value)));
          safeStorageSet('delivery_module_price', JSON.stringify(parseFloat(mPrice.value)));
        }
      }
      
      // App Name
      if (userId) {
        const appNameKey = `app_name_${userId}`;
        let appNameSetting = settings.find(s => s.key === appNameKey);
        if (!appNameSetting) {
          appNameSetting = settings.find(s => s.key === 'app_name');
        }
        if (appNameSetting) {
          let val = appNameSetting.value;
          if (val === 'My Delevery Team' || val === 'MY Delevery Team' || val.toLowerCase().includes('delevery')) {
            val = 'My Delivery Team';
            supabase.from('delivery_settings').upsert({ key: appNameSetting.key, value: 'My Delivery Team' }).then(() => {});
          }
          safeStorageSet(`delivery_app_name_${userId}`, val);
          safeStorageSet('delivery_app_name', val);
        }
      }

      // App Theme
      if (userId) {
        const themeKey = `app_theme_${userId}`;
        let themeSetting = settings.find(s => s.key === themeKey);
        if (!themeSetting) {
          themeSetting = settings.find(s => s.key === 'app_theme');
        }
        if (themeSetting) {
          safeStorageSet(`delivery_app_theme_${userId}`, themeSetting.value);
          safeStorageSet('delivery_app_theme', themeSetting.value);
        }
      }

      // Start & End Addresses
      if (userId) {
        const startKey = `default_start_addr_${userId}`;
        let startSetting = settings.find(s => s.key === startKey);
        if (!startSetting) {
          startSetting = settings.find(s => s.key === 'default_start_addr');
        }
        if (startSetting) {
          safeStorageSet(`delivery_start_addr_${userId}`, startSetting.value);
          safeStorageSet('delivery_default_start_addr', startSetting.value);
        }

        const endKey = `default_end_addr_${userId}`;
        let endSetting = settings.find(s => s.key === endKey);
        if (!endSetting) {
          endSetting = settings.find(s => s.key === 'default_end_addr');
        }
        if (endSetting) {
          safeStorageSet(`delivery_end_addr_${userId}`, endSetting.value);
          safeStorageSet('delivery_default_end_addr', endSetting.value);
        }
      }

      // Google Maps Key & Mapbox Token
      const googleKeySetting = settings.find(s => s.key === 'google_maps_api_key');
      if (googleKeySetting) {
        safeStorageSet('delivery_google_maps_api_key', googleKeySetting.value);
      }
      const mapboxTokenSetting = settings.find(s => s.key === 'mapbox_access_token');
      if (mapboxTokenSetting) {
        safeStorageSet('delivery_mapbox_access_token', mapboxTokenSetting.value);
      }
      const routingEngineSetting = settings.find(s => s.key === 'routing_engine');
      if (routingEngineSetting && (routingEngineSetting.value === 'mapbox' || routingEngineSetting.value === 'osrm')) {
        safeStorageSet('delivery_routing_engine', routingEngineSetting.value);
      }
      const routeColorsSetting = settings.find(s => s.key === 'route_line_colors');
      if (routeColorsSetting && routeColorsSetting.value) {
        safeStorageSet('delivery_route_line_colors', routeColorsSetting.value);
      }

      // Resolver ID de administrador gestor para aislar configuraciones
      let adminId = 'admin';
      if (sessionUser) {
        if (sessionUser.role === 'admin' || sessionUser.role === 'superadmin') {
          adminId = sessionUser.id;
        } else if (sessionUser.role === 'repartidor' || sessionUser.role === 'coordinador') {
          const dbUser = users ? users.find(u => u.id === sessionUser.id) : null;
          adminId = dbUser ? (dbUser.created_by || 'admin') : (sessionUser.createdBy || 'admin');
        }
      }

      // Allow Driver Support Transfer
      const transferKey = `allow_driver_support_transfer_${adminId}`;
      let transferSetting = settings.find(s => s.key === transferKey);
      if (!transferSetting) {
        transferSetting = settings.find(s => s.key === 'allow_driver_support_transfer');
      }
      if (transferSetting) {
        safeStorageSet(`delivery_allow_driver_support_transfer_${adminId}`, transferSetting.value);
        safeStorageSet('delivery_allow_driver_support_transfer', transferSetting.value);
      }

      // Helpers List
      const helpersKey = `delivery_helpers_list_${adminId}`;
      let helpersSetting = settings.find(s => s.key === helpersKey);
      if (!helpersSetting) {
        helpersSetting = settings.find(s => s.key === 'delivery_helpers_list');
      }
      if (helpersSetting) {
        safeStorageSet(`delivery_helpers_list_${adminId}`, helpersSetting.value);
        safeStorageSet('delivery_helpers_list', helpersSetting.value);
      }

      // Plates List
      const platesKey = `delivery_plates_list_${adminId}`;
      let platesSetting = settings.find(s => s.key === platesKey);
      if (!platesSetting) {
        platesSetting = settings.find(s => s.key === 'delivery_plates_list');
      }
      if (platesSetting) {
        safeStorageSet(`delivery_plates_list_${adminId}`, platesSetting.value);
        safeStorageSet('delivery_plates_list', platesSetting.value);
      }

      // Employees List
      const empKey = `delivery_employees_list_${adminId}`;
      let empSetting = settings.find(s => s.key === empKey);
      if (!empSetting) {
        empSetting = settings.find(s => s.key === 'delivery_employees_list');
      }
      if (empSetting) {
        safeStorageSet(`delivery_employees_list_${adminId}`, empSetting.value);
        safeStorageSet('delivery_employees_list', empSetting.value);
      }

      // Fleet Vehicles
      const vehiclesKey = `fleet_vehicles_${adminId}`;
      let vehiclesSetting = settings.find(s => s.key === vehiclesKey);
      if (vehiclesSetting) {
        safeStorageSet(`delivery_fleet_vehicles_${adminId}`, vehiclesSetting.value);
        safeStorageSet('delivery_fleet_vehicles', vehiclesSetting.value);
      }

      // Fleet Fuel Logs
      const fuelKey = `fleet_fuel_logs_${adminId}`;
      let fuelSetting = settings.find(s => s.key === fuelKey);
      if (fuelSetting) {
        safeStorageSet(`delivery_fleet_fuel_logs_${adminId}`, fuelSetting.value);
        safeStorageSet('delivery_fleet_fuel_logs', fuelSetting.value);
      }

      // Fleet Maintenance Logs
      const maintKey = `fleet_maintenance_logs_${adminId}`;
      let maintSetting = settings.find(s => s.key === maintKey);
      if (maintSetting) {
        safeStorageSet(`delivery_fleet_maintenance_logs_${adminId}`, maintSetting.value);
        safeStorageSet('delivery_fleet_maintenance_logs', maintSetting.value);
      }

      // Fleet Daily Logs
      const dailyKey = `fleet_daily_logs_${adminId}`;
      let dailySetting = settings.find(s => s.key === dailyKey);
      if (dailySetting) {
        safeStorageSet(`delivery_fleet_daily_logs_${adminId}`, dailySetting.value);
        safeStorageSet('delivery_fleet_daily_logs', dailySetting.value);
      }

      // PrimeDriveCar Sync Settings (compartido en nube para que todos los choferes auto-sincronicen al cerrar turno)
      const pdcSyncKey = `primedrivecar_sync_settings_${adminId}`;
      const pdcSyncSetting = settings.find(s => s.key === pdcSyncKey);
      if (pdcSyncSetting && pdcSyncSetting.value) {
        safeStorageSet(`delivery_primedrivecar_sync_settings_${adminId}`, pdcSyncSetting.value);
      }

      // Fixed Rate Logs (Tarifa Fija por jornada y furgoneta — aislado por administrador y con vista supervisora para Super Administrador)
      if (sessionUser && sessionUser.role === 'superadmin') {
        settings.forEach(s => {
          if (s && s.key && s.key.startsWith('fixed_rate_logs_') && s.value) {
            const targetAdm = s.key.replace('fixed_rate_logs_', '');
            if (targetAdm && targetAdm !== 'admin') {
              try {
                const parsed = JSON.parse(s.value);
                if (Array.isArray(parsed)) {
                  const existingLocal = getFixedRateLogsRaw(targetAdm);
                  const mergedAdm = filterFixedLogsForAdmin(mergeFixedRateLogsArrays(existingLocal, parsed), targetAdm);
                  safeStorageSet(`delivery_fixed_rate_logs_${targetAdm}`, JSON.stringify(mergedAdm));
                }
              } catch (e) {}
            }
          }
        });
      }
      const adminFixedKey = `fixed_rate_logs_${adminId}`;
      const relevantSettings = settings.filter(s => s.key === adminFixedKey || (adminId === 'admin' && s.key === 'fixed_rate_logs'));
      let mergedFixedLogs = getFixedRateLogsRaw(adminId);
      relevantSettings.forEach(s => {
        if (s && s.value) {
          try {
            const parsed = JSON.parse(s.value);
            if (Array.isArray(parsed)) {
              mergedFixedLogs = mergeFixedRateLogsArrays(mergedFixedLogs, parsed);
            }
          } catch (e) {}
        }
      });
      mergedFixedLogs = filterFixedLogsForAdmin(mergedFixedLogs, adminId);
      persistFixedRateLogsLocal(mergedFixedLogs, adminId);
      const adminSetting = settings.find(s => s.key === adminFixedKey);
      let cloudAdminLogs = [];
      try { cloudAdminLogs = adminSetting && adminSetting.value ? JSON.parse(adminSetting.value) : []; } catch (e) {}
      const cloudNormalized = filterFixedLogsForAdmin(mergeFixedRateLogsArrays([], cloudAdminLogs), adminId);
      if (JSON.stringify(mergedFixedLogs) !== JSON.stringify(cloudNormalized) && mergedFixedLogs.length > 0) {
        const mergedStr = JSON.stringify(mergedFixedLogs);
        const upsertRows = [{ key: adminFixedKey, value: mergedStr }];
        if (adminId === 'admin') upsertRows.push({ key: 'fixed_rate_logs', value: mergedStr });
        supabase.from('delivery_settings').upsert(upsertRows).then(({ error: upErr }) => {
          if (!upErr) broadcastRealtimeEvent('fixed_rates_updated', { adminId, logs: mergedFixedLogs });
        });
      }

      // Km Price
      if (userId) {
        const kmPriceKey = `km_price_${userId}`;
        let kmPriceSetting = settings.find(s => s.key === kmPriceKey);
        if (!kmPriceSetting) {
          kmPriceSetting = settings.find(s => s.key === 'km_price');
        }
        if (kmPriceSetting) {
          safeStorageSet(`delivery_km_price_${userId}`, kmPriceSetting.value);
          safeStorageSet('delivery_km_price', kmPriceSetting.value);
        }
      }

      // Nóminas: adelantos y tarifas por día (descargar de la nube para verlos en cualquier dispositivo,
      // sin pisar los cambios locales que todavía no se han podido subir)
      try {
        const dirtyPayroll = new Set(getPayrollDirtyKeys());
        settings.forEach(s => {
          if (!s || !s.key) return;
          if (!(s.key.startsWith('payroll_advances_') || s.key.startsWith('payroll_day_rates_'))) return;
          if (dirtyPayroll.has(s.key)) return;
          if (s.value !== null && s.value !== undefined) safeStorageSet(s.key, String(s.value));
        });
        // Reintentar subir lo pendiente
        if (dirtyPayroll.size > 0) retryPendingPayrollUploads();
      } catch (e) {
        console.error('Error sincronizando nóminas desde la nube:', e);
      }

      // Route Kilometers and Driver Daily Rates
      settings.forEach(s => {
        if (s.key && s.key.startsWith('route_kms_')) {
          safeStorageSet(`delivery_${s.key}`, s.value);
        }
        if (s.key && s.key.startsWith('driver_daily_rate_')) {
          safeStorageSet(`delivery_${s.key}`, s.value);
        }
      });

      // Route Start Time
      settings.forEach(s => {
        if (s.key && s.key.startsWith('route_start_time_')) {
          safeStorageSet(`delivery_${s.key}`, s.value);
        }
      });

      // Estado Manual de Rutas (Sincronizar a TODOS los dispositivos)
      settings.forEach(s => {
        if (s.key && s.key.startsWith('manual_route_')) {
          safeStorageSet(`delivery_${s.key}`, s.value);
          safeStorageSet(s.key, s.value);
        }
      });

      // Pull Driver Locations from Supabase
      const locations = {};
      settings.forEach(s => {
        if (s.key && s.key.startsWith('loc_')) {
          const fid = s.key.substring(4);
          try {
            const val = JSON.parse(s.value);
            if (val && typeof val === 'object' && val.lat !== undefined && val.lng !== undefined) {
              locations[fid] = {
                lat: parseFloat(val.lat),
                lng: parseFloat(val.lng),
                updatedAt: val.updatedAt || new Date().toISOString(),
                ...(val.appState ? { appState: val.appState } : {}),
                ...(val.appStateAt ? { appStateAt: val.appStateAt } : {}),
                ...(val.navTarget ? { navTarget: val.navTarget } : {})
              };
            }
          } catch (e) {
            console.error(`Error parsing location for ${fid}:`, e);
          }
        }
      });
      if (Object.keys(locations).length > 0) {
        safeStorageSet('delivery_driver_locations', JSON.stringify(locations));
      }
    }

    notifySync();
  } catch (e) {
    console.error("Error pulling database from Supabase:", e);
  } finally {
    if (mySyncToken === activeSyncToken) {
      isCloudSyncRunning = false;
    }
    if (pendingCloudSyncAgain) {
      const nextInclude = pendingCloudSyncIncludeTickets;
      pendingCloudSyncAgain = false;
      pendingCloudSyncIncludeTickets = false;
      setTimeout(() => syncFromCloud(nextInclude, 2), 400);
    }
  }
}

const DEFAULT_USERS = [
  // Fix (causa raíz encontrada el 1 ago 2026): este usuario de emergencia se
  // usa para sembrar la caché local SOLO si está completamente vacía (primer
  // uso del navegador, o justo después de borrarla a mano para depurar). Antes
  // llevaba aquí una contraseña ya calculada incrustada en el propio código —
  // en cuanto la caché se vaciaba y se regeneraba, ese único usuario quedaba
  // con contraseña mientras el resto (ya sincronizados sin ella, por
  // seguridad) no la llevaban, y ese lote mezclado hacía fallar CUALQUIER
  // guardado posterior de usuarios (proveedores, permisos, etc.) contra la
  // restricción de columna obligatoria. Ya no hace falta: el login clásico se
  // verifica siempre contra Supabase (Edge Function "verify-login"), nunca
  // contra este valor local.
  { id: 'admin', username: 'admin', label: 'Super Administrador', role: 'superadmin' }
];

const DEFAULT_MODULE_PRICE = 3.81;

const DEFAULT_TARIFFS = [
  // Bloque Paquetería
  { id: 'ENTREGA_PV', name: 'Entrega PV (Pequeño Volumen)', block: 'Paquetería', type: 'fixed', value: 3.81 },
  { id: 'ENTREGA_GV', name: 'Entrega GV (Gran Volumen)', block: 'Paquetería', type: 'fixed', value: 8.71 },
  { id: 'RECOGIDA_PV', name: 'Recogida PV (Pequeño Volumen)', block: 'Paquetería', type: 'fixed', value: 3.81 },
  { id: 'RECOGIDA_GV', name: 'Recogida GV (Gran Volumen)', block: 'Paquetería', type: 'fixed', value: 8.71 },

  // Bloque Televisores - Solo Entrega o Solo Recogida
  { id: 'TV_ENT_49', name: 'TV <= 49" (Entrega o Recogida)', block: 'Televisores', type: 'fixed', value: 5.23 },
  { id: 'TV_ENT_74', name: 'TV 50" a 77" (Entrega o Recogida)', block: 'Televisores', type: 'fixed', value: 12.42 },
  { id: 'TV_ENT_115', name: 'TV 83" a 115" (Entrega o Recogida)', block: 'Televisores', type: 'fixed', value: 25.50 },
  
  // Bloque Televisores - Entrega + Recogida (Combinado)
  { id: 'TV_COMB_49', name: 'TV <= 49" (Entrega + Recogida)', block: 'Televisores', type: 'fixed', value: 10.46 },
  { id: 'TV_COMB_74', name: 'TV 50" a 77" (Entrega + Recogida)', block: 'Televisores', type: 'fixed', value: 17.65 },
  { id: 'TV_COMB_115', name: 'TV 83" a 115" (Entrega + Recogida)', block: 'Televisores', type: 'fixed', value: 30.73 },

  // Recogida TV Vieja
  { id: 'TV_VIEJA_URB', name: 'Recogida TV Vieja Urbantz', block: 'Televisores', type: 'fixed', value: 5.23 },
  { id: 'TV_VIEJA_NO_URB', name: 'Recogida TV Vieja NO Urbantz', block: 'Televisores', type: 'fixed', value: 5.23 },

  // Puesta en Marcha (PM)
  { id: 'PM_BAS_49', name: 'PM Básica <= 49"', block: 'Instalaciones', type: 'modules', value: 3 },
  { id: 'PM_BAS_74', name: 'PM Básica 50" a 77"', block: 'Instalaciones', type: 'modules', value: 3 },
  { id: 'PM_BAS_115', name: 'PM Básica 83" a 115"', block: 'Instalaciones', type: 'modules', value: 3 },
  { id: 'PM_COMP_49', name: 'PM Compleja <= 49"', block: 'Instalaciones', type: 'modules', value: 5 },
  { id: 'PM_COMP_74', name: 'PM Compleja 50" a 77"', block: 'Instalaciones', type: 'modules', value: 5 },
  { id: 'PM_COMP_115', name: 'PM Compleja 83" a 115"', block: 'Instalaciones', type: 'modules', value: 5 },

  // Cuelgues
  { id: 'CUELGUE_49', name: 'Cuelgue en Pared <= 49"', block: 'Instalaciones', type: 'modules', value: 8 },
  { id: 'CUELGUE_74', name: 'Cuelgue en Pared 50" a 77"', block: 'Instalaciones', type: 'modules', value: 10 },
  { id: 'CUELGUE_115', name: 'Cuelgue en Pared 83" a 115"', block: 'Instalaciones', type: 'modules', value: 10 },

  // Otros Elementos
  { id: 'BSND', name: 'Barra de Sonido', block: 'Barras de Sonido', type: 'fixed', value: 5.23 },
  { id: 'PM_BSND', name: 'Puesta en Marcha Barra de Sonido', block: 'Barras de Sonido', type: 'modules', value: 3 },
  { id: 'CUELGUE_BSND', name: 'Cuelgue Barra de Sonido', block: 'Barras de Sonido', type: 'modules', value: 8 },
  { id: 'MFRA', name: 'Marco Frame', block: 'Electrodomésticos Varios', type: 'modules', value: 3 },
  { id: 'SPAR', name: 'Soporte de Pared', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'SSUE', name: 'Soporte de Suelo', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'ALTA', name: 'Altavoces', block: 'Electrodomésticos Varios', type: 'modules', value: 3 },
  { id: 'TDIC', name: 'Toca discos', block: 'Electrodomésticos Varios', type: 'modules', value: 3 },
  { id: 'PROY', name: 'Proyector', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'VTEC', name: 'Visita Técnica', block: 'Servicios', type: 'modules', value: 5 },
  { id: 'URGENTE_100', name: 'Servicio Urgente 100€', block: 'Servicios', type: 'fixed', value: 100 },
  { id: 'URGENTE_120', name: 'Servicio Urgente 120€', block: 'Servicios', type: 'fixed', value: 120 },
  // Nuevos artículos
  { id: 'ORDE', name: 'Ordenador', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'PANT', name: 'Pantalla', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'MCAD', name: 'Micro Cadena', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'CUSTOM_1783953367706', name: 'DVD / BLU-RAY', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
  { id: 'KM_RUTA_LARGA', name: 'Kilometraje Ruta Larga / Extra (por km)', block: 'Servicios', type: 'fixed', value: 0.30 },

  // Bloque Gama Blanca
  { id: 'GB_HORNO', name: 'Horno', block: 'Gama Blanca', type: 'fixed', value: 13.62 },
  { id: 'GB_AIRE', name: 'Aire Acondicionado', block: 'Gama Blanca', type: 'fixed', value: 13.62 },

  // Bloque Muebles
  { id: 'MUEB_COLCHON', name: 'Colchon', block: 'Muebles', type: 'fixed', value: 11.07 },
  { id: 'MUEB_MESA', name: 'Mesa', block: 'Muebles', type: 'fixed', value: 11.07 }
];

export const DEFAULT_DORMITY_TARIFFS = [
  // ☀️ Servicio Día
  { id: 'DORMITY_SERVDIA_EXPRESS', name: 'Tienda', block: 'Servicio Día', type: 'fixed', value: 209.00, provider: 'dormity' },
  { id: 'DORMITY_SERVDIA_CERCANIA', name: 'Servicio Día - Cercanía', block: 'Servicio Día', type: 'fixed', value: 230.00, provider: 'dormity' },
  { id: 'DORMITY_SERVDIA_MEDIA', name: 'Servicio Día - Media Distancia', block: 'Servicio Día', type: 'fixed', value: 280.00, provider: 'dormity' },
  { id: 'DORMITY_SERVDIA_LEJANIA', name: 'Servicio Día - Lejanía', block: 'Servicio Día', type: 'fixed', value: 340.00, provider: 'dormity' },

  // 🚀 Ruta Distancia Express
  { id: 'DORMITY_EXPRESS_CERCANIA', name: 'Ruta Express - Cercanía', block: 'Ruta Express', type: 'fixed', value: 150.00, provider: 'dormity' },
  { id: 'DORMITY_EXPRESS_MEDIA', name: 'Ruta Express - Media Distancia', block: 'Ruta Express', type: 'fixed', value: 180.00, provider: 'dormity' },
  { id: 'DORMITY_EXPRESS_LEJANIA', name: 'Ruta Express - Lejanía', block: 'Ruta Express', type: 'fixed', value: 220.00, provider: 'dormity' },

  // 🚚 Ruta Madrid
  { id: 'DORMITY_MADRID', name: 'Ruta Madrid (700,00 € hasta 8 clientes)', block: 'Ruta Madrid', type: 'fixed', value: 700.00, provider: 'dormity' },
  { id: 'DORMITY_MADRID_EXTRA', name: 'Cliente Adicional Madrid (+70,00 € a partir del 9º cliente)', block: 'Ruta Madrid', type: 'fixed', value: 70.00, provider: 'dormity' },

  // 🏢 Ruta Toledo
  { id: 'DORMITY_TOLEDO', name: 'Ruta Toledo (700,00 € Fija)', block: 'Ruta Toledo', type: 'fixed', value: 700.00, provider: 'dormity' }
];

export const PREDEFINED_TV_INCHES = [32, 40, 43, 48, 49, 50, 55, 58, 65, 70, 74, 75, 77, 83, 85, 98, 100, 115];

// Inicialización de la base de datos
export function initDB() {
  if (!localStorage.getItem('delivery_users')) {
    safeStorageSet('delivery_users', JSON.stringify(DEFAULT_USERS));
  } else {
    // Migration: remove old default vans and make sure 'admin' user has 'superadmin' role
    try {
      let current = JSON.parse(localStorage.getItem('delivery_users')) || [];
      current = current.filter(u => u && u.id !== 'furgo1' && u.id !== 'furgo2' && u.id !== 'furgo3');
      
      const adminUser = current.find(u => u.id === 'admin');
      if (adminUser) {
        if (adminUser.role === 'admin') {
          adminUser.role = 'superadmin';
          adminUser.label = 'Super Administrador';
        }
      }
      safeStorageSet('delivery_users', JSON.stringify(current));
    } catch (e) {
      console.error("Error migrating admin user role:", e);
    }
  }
  if (!localStorage.getItem('delivery_module_price')) {
    safeStorageSet('delivery_module_price', JSON.stringify(DEFAULT_MODULE_PRICE));
  }
  if (!localStorage.getItem('delivery_tariffs')) {
    safeStorageSet('delivery_tariffs', JSON.stringify(DEFAULT_TARIFFS));
  }
  let currentDormity = [];
  try {
    currentDormity = (JSON.parse(localStorage.getItem('delivery_dormity_tariffs')) || [])
      .filter(t => t && t.id && !t.id.includes('GRAN_LEJANIA') && t.id !== 'DORMITY_TOLEDO_EXTRA' && !t.id.startsWith('DORMITY_TOLEDO_EXTRA'));
  } catch (e) {}

  if (!currentDormity || currentDormity.length === 0) {
    safeStorageSet('delivery_dormity_tariffs', JSON.stringify(DEFAULT_DORMITY_TARIFFS));
  } else {
    let updatedDormity = currentDormity.map(t => {
      if (t && t.id && (t.id === 'DORMITY_SERVDIA_EXPRESS' || t.id.startsWith('DORMITY_SERVDIA_EXPRESS_'))) {
        return { ...t, name: 'Tienda' };
      }
      if (t && t.id && (t.id === 'DORMITY_MADRID' || t.id.startsWith('DORMITY_MADRID_') && t.id !== 'DORMITY_MADRID_EXTRA')) {
        return { ...t, name: 'Ruta Madrid (700,00 € hasta 8 clientes)' };
      }
      if (t && t.id && (t.id === 'DORMITY_MADRID_EXTRA' || t.id.startsWith('DORMITY_MADRID_EXTRA_'))) {
        return { ...t, name: 'Cliente Adicional Madrid (+70,00 € a partir del 9º cliente)' };
      }
      if (t && t.id && (t.id === 'DORMITY_TOLEDO' || t.id.startsWith('DORMITY_TOLEDO_'))) {
        return { ...t, name: 'Ruta Toledo (700,00 € Fija)' };
      }
      return t;
    });
    DEFAULT_DORMITY_TARIFFS.forEach(defItem => {
      if (!updatedDormity.some(t => t.id === defItem.id || (t.id && t.id.startsWith(defItem.id + '_')))) {
        updatedDormity.push(defItem);
      }
    });
    safeStorageSet('delivery_dormity_tariffs', JSON.stringify(updatedDormity));
  }

  // Migration to split Delivery and Pickup under Paquetería and add Soundbar items
  try {
      let current = JSON.parse(localStorage.getItem('delivery_tariffs'));
      const hasUnifiedKeys = current.some(t => t.id === 'ENTREGA_RECOGIDA_PV');
      if (hasUnifiedKeys) {
        const filtered = current.filter(t => t.id !== 'ENTREGA_RECOGIDA_PV' && t.id !== 'ENTREGA_RECOGIDA_GV');
        const newItems = [
          { id: 'ENTREGA_PV', name: 'Entrega PV (Pequeño Volumen)', block: 'Paquetería', type: 'fixed', value: 3.81 },
          { id: 'ENTREGA_GV', name: 'Entrega GV (Gran Volumen)', block: 'Paquetería', type: 'fixed', value: 8.71 },
          { id: 'RECOGIDA_PV', name: 'Recogida PV (Pequeño Volumen)', block: 'Paquetería', type: 'fixed', value: 3.81 },
          { id: 'RECOGIDA_GV', name: 'Recogida GV (Gran Volumen)', block: 'Paquetería', type: 'fixed', value: 8.71 }
        ];
        filtered.unshift(...newItems);
        current = filtered;
      }
      
      const hasSoundbarPM = current.some(t => t.id === 'PM_BSND');
      if (!hasSoundbarPM) {
        current.push(
          { id: 'PM_BSND', name: 'Puesta en Marcha Barra de Sonido', block: 'Barras de Sonido', type: 'modules', value: 3 },
          { id: 'CUELGUE_BSND', name: 'Cuelgue Barra de Sonido', block: 'Barras de Sonido', type: 'modules', value: 8 }
        );
      }

      const hasUrgente = current.some(t => t.id === 'URGENTE_100');
      if (!hasUrgente) {
        current.push(
          { id: 'URGENTE_100', name: 'Servicio Urgente 100€', block: 'Servicios', type: 'fixed', value: 100 },
          { id: 'URGENTE_120', name: 'Servicio Urgente 120€', block: 'Servicios', type: 'fixed', value: 120 }
        );
      }
      
      // Garantizar existencia inicial de BSND, PROY, SPAR y SSUE (5.23 € por defecto)
      // sin sobrescribir jamás los precios que el administrador haya editado.
      if (!current.some(t => t.id === 'BSND' || t.id.startsWith('BSND_'))) {
        current.push({ id: 'BSND', name: 'Barra de Sonido', block: 'Barras de Sonido', type: 'fixed', value: 5.23 });
      }
      if (!current.some(t => t.id === 'PROY' || t.id.startsWith('PROY_'))) {
        current.push({ id: 'PROY', name: 'Proyector', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 });
      }
      if (!current.some(t => t.id === 'SPAR' || t.id.startsWith('SPAR_'))) {
        current.push({ id: 'SPAR', name: 'Soporte de Pared', block: 'Paquetería', type: 'fixed', value: 5.23 });
      }
      if (!current.some(t => t.id === 'SSUE' || t.id.startsWith('SSUE_'))) {
        current.push({ id: 'SSUE', name: 'Soporte de Suelo', block: 'Paquetería', type: 'fixed', value: 5.23 });
      }
      
      // Migrate VTEC tariff (Visita Técnica 5 modules)
      const hasVtec = current.some(t => t.id === 'VTEC');
      if (!hasVtec) {
        current.push({
          id: 'VTEC',
          name: 'Visita Técnica',
          block: 'Servicios',
          type: 'modules',
          value: 5
        });
      }

      // Migrate: add Ordenador, Pantalla and Micro Cadena if missing
      const hasOrde = current.some(t => t.id === 'ORDE');
      if (!hasOrde) {
        current.push(
          { id: 'ORDE', name: 'Ordenador', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
          { id: 'PANT', name: 'Pantalla', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 },
          { id: 'MCAD', name: 'Micro Cadena', block: 'Electrodomésticos Varios', type: 'fixed', value: 5.23 }
        );
      }

      // Split 'Otros' block into new categories: 'Barras de Sonido', 'Electrodomésticos Varios', 'Servicios'
      const soundbarIds = ['BSND', 'PM_BSND', 'CUELGUE_BSND'];
      const electroIds = ['PROY', 'ORDE', 'PANT', 'MCAD', 'MFRA', 'SPAR', 'SSUE', 'ALTA', 'TDIC', 'CUSTOM_1783953367706'];
      const serviceIds = ['URGENTE_100', 'URGENTE_120', 'VTEC'];
      
      let changed = false;
      current = current.map(t => {
        const matchesSoundbar = soundbarIds.some(sid => t.id === sid || t.id.startsWith(sid + '_'));
        const matchesElectro = electroIds.some(eid => t.id === eid || t.id.startsWith(eid + '_')) || (t && t.name && t.name.toLowerCase().includes('dvd'));
        const matchesService = serviceIds.some(sid => t.id === sid || t.id.startsWith(sid + '_'));
        
        if (matchesSoundbar && t.block !== 'Barras de Sonido') {
          changed = true;
          return { ...t, block: 'Barras de Sonido' };
        }
        if (matchesElectro && t.block !== 'Electrodomésticos Varios') {
          changed = true;
          return { ...t, block: 'Electrodomésticos Varios' };
        }
        if (matchesService && t.block !== 'Servicios') {
          changed = true;
          return { ...t, block: 'Servicios' };
        }
        return t;
      });
      
      safeStorageSet('delivery_tariffs', JSON.stringify(current));
    } catch (e) {
      console.error("Error migrating tariffs:", e);
    }
  if (!localStorage.getItem('delivery_tickets') || !localStorage.getItem('delivery_db_cleared_once')) {
    safeSaveTickets([]);
  }
  if (!localStorage.getItem('delivery_shifts') || !localStorage.getItem('delivery_db_cleared_once')) {
    safeStorageSet('delivery_shifts', JSON.stringify([]));
  }
  safeStorageSet('delivery_db_cleared_once', 'true');
}

// Hash password using browser-native SHA-256 Web Crypto API
export async function hashPassword(password) {
  if (!password) return '';
  try {
    const msgBuffer = new TextEncoder().encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    return hashHex;
  } catch (e) {
    // Fix: este fallback solo debería activarse si crypto.subtle no está disponible
    // (contexto no seguro / navegador muy viejo) — no debería ocurrir nunca en
    // producción, ya que la app se sirve por HTTPS. El fallback anterior calculaba UN
    // solo hash de 32 bits y lo rellenaba con ceros hasta 64 caracteres para "parecer"
    // un SHA-256 real: era trivialmente débil (32 bits de espacio de búsqueda) y además
    // el relleno de ceros lo hacía aún más reconocible/atacable. Ahora se combinan 8
    // mezclas de 32 bits con semillas distintas para llenar los 64 caracteres sin
    // relleno predecible. Sigue sin ser SHA-256 real, pero ya no es un checksum trivial.
    console.error("Crypto subtle hash failed, falling back to a stronger local hash. Esto no debería pasar en producción (HTTPS); si ocurre, conviene investigar por qué crypto.subtle no está disponible:", e);
    const seeds = [5381, 52711, 1000003, 16777619, 2166136261, 40503, 65599, 131];
    const hex = seeds.map(seed => {
      let hash = seed >>> 0;
      for (let i = 0; i < password.length; i++) {
        const char = password.charCodeAt(i);
        hash = (Math.imul(hash, 33) + char + i) >>> 0;
        hash = (hash ^ (hash >>> 15)) >>> 0;
      }
      return hash.toString(16).padStart(8, '0');
    }).join('');
    return hex;
  }
}

// Check if string is SHA-256 hash format
export function isSHA256(str) {
  return /^[a-f0-9]{64}$/i.test(str);
}

// Obtener datos
export function getUsers() {
  initDB();
  const raw = localStorage.getItem('delivery_users');
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) || [];
    return list.map(u => {
      let pObj = u.permissions;
      if (pObj && typeof pObj === 'string') {
        try { pObj = JSON.parse(pObj); } catch(e) {}
      }
      return { ...u, permissions: pObj || null };
    });
  } catch (e) {
    return [];
  }
}

export async function saveUsers(users) {
  setIsSaving(true);
  try {
    // Fix crítico de seguridad: antes, cualquier usuario SIN contraseña en el objeto
    // (que es el caso normal ahora, ya que por seguridad la lista local de usuarios
    // ya no lleva contraseñas reales) se guardaba con `password: ''` — una cadena
    // VACÍA explícita, no ausente. Como esta función sube los datos con upsert
    // (sobrescribe la fila), CUALQUIER llamada con la lista general de usuarios
    // (por ejemplo, en cada inicio de sesión) habría vaciado silenciosamente la
    // contraseña de TODO el equipo en la base de datos, dejando solo intacta la de
    // la persona que se estuviera cambiando en ese momento concreto. Ahora, si un
    // usuario no trae contraseña en el objeto, se omite esa columna por completo
    // (en vez de vaciarla), dejando su valor real intacto en la base de datos.
    const hashedUsers = [];
    for (const u of users) {
      const hasPassword = !!u.password;
      let pwd = u.password || '';
      if (pwd && !isSHA256(pwd)) {
        pwd = await hashPassword(pwd);
      }
      // Asegurar que permissions sea una cadena JSON si es un objeto, o null
      let permissionsVal = u.permissions;
      if (permissionsVal && typeof permissionsVal === 'object') {
        permissionsVal = JSON.stringify(permissionsVal);
      }
      const entry = { ...u, permissions: permissionsVal || null };
      if (hasPassword) {
        entry.password = pwd;
      } else {
        delete entry.password;
      }
      hashedUsers.push(entry);
    }

    safeStorageSet('delivery_users', JSON.stringify(hashedUsers));
    
    if (supabase) {
      // Fix (causa raíz encontrada el 1 ago 2026): este bucle de "respaldo"
      // volvía a subir a delivery_settings, en CADA guardado de usuarios (por
      // cualquier motivo, no solo al cambiar permisos/proveedores), el valor
      // que cada usuario tuviera en la caché LOCAL de ese dispositivo/sesión
      // concretos. Si esa caché estaba desactualizada (p. ej. otro admin con
      // el navegador abierto desde antes de un cambio reciente), este bucle
      // sobrescribía en silencio el valor correcto recién guardado por otra
      // persona con el valor viejo cacheado aquí — deshaciendo el cambio sin
      // ningún aviso ni error. Las funciones específicas que sí deben
      // persistir esto (updateUserAllowedProviders, handleUpdateUserPermissions)
      // ya lo hacen de forma dirigida y correcta por su cuenta; este bucle
      // genérico no aportaba nada más que ese riesgo, así que se retira.
      try {
        // Fix: antes esto intentaba detectar las columnas reales haciendo una
        // consulta que las nombraba una a una — pero seleccionar por nombre una
        // columna que NO existe hace que Postgres/PostgREST responda con un
        // error (42703), en vez de simplemente omitirla. Como consecuencia, en
        // el esquema real de producción (sin las columnas opcionales
        // must_change_password/permissions/allowed_providers) esta detección
        // fallaba siempre, y el guardado cambiaba constantemente a las rutas de
        // recuperación por error. Se confirmó el esquema real directamente en
        // Supabase (information_schema.columns, 28 jul 2026): id, username,
        // password, label, role, can_search, created_by, email, auth_uid,
        // active. Se usa ese conjunto conocido en vez de una sonda que puede
        // fallar. Si en el futuro se añaden columnas nuevas a la tabla, hay que
        // añadirlas también aquí. (29 jul 2026: se añadió la columna
        // `permissions`, ver ALTER TABLE ejecutado ese día.)
        let dbColumns = ['id', 'username', 'password', 'label', 'role', 'can_search', 'created_by', 'email', 'auth_uid', 'active', 'permissions'];

        const formatted = hashedUsers.map(u => {
          const row = {
            id: u.id,
            username: u.username,
            label: u.label,
            role: u.role,
            can_search: u.canSearch || false,
            created_by: u.createdBy || 'admin'
          };
          // Solo se incluye la columna password en la fila si hay un valor real que
          // escribir. Omitirla por completo (en vez de mandarla undefined) evita
          // depender de que el recorte de JSON.stringify + el upsert de PostgREST se
          // comporten "bien" con formas de fila distintas dentro del mismo lote.
          if (u.password) {
            row.password = u.password;
          }
          
          if (!dbColumns || dbColumns.includes('must_change_password')) {
            row.must_change_password = u.mustChangePassword || false;
          }
          if (!dbColumns || dbColumns.includes('permissions')) {
            row.permissions = u.permissions || null;
          }
          if (dbColumns && dbColumns.includes('allowed_providers')) {
            row.allowed_providers = u.allowedProviders || ['eci', 'dormity'];
          }
          if (!dbColumns || dbColumns.includes('email')) {
            row.email = u.email || null;
          }
          if (!dbColumns || dbColumns.includes('auth_uid')) {
            row.auth_uid = u.auth_uid || null;
          }
          if (!dbColumns || dbColumns.includes('active')) {
            row.active = u.active !== false;
          }
          return row;
        });

        const { error } = await supabase.from('delivery_users').upsert(formatted);
        
        if (error) {
          console.error("Supabase upsert failed, attempting fallbacks:", error);
          
          if (error.code === '42703' || error.code === 'PGRST204') {
            const errMsg = error.message || '';
            const hasPermissionsErr = errMsg.includes('permissions');
            const hasMustChangeErr = errMsg.includes('must_change_password');
            const hasEmailErr = errMsg.includes('email');
            const hasAuthUidErr = errMsg.includes('auth_uid');
            
            if (hasPermissionsErr) {
              safeStorageSet('delivery_supabase_needs_permissions_col', 'true');
            }
            if (hasEmailErr || hasAuthUidErr) {
              safeStorageSet('delivery_supabase_needs_auth_migration_cols', 'true');
            }
            
            // Reintentar ajustando las columnas disponibles
            const fallbackFormatted = hashedUsers.map(u => {
              const row = {
                id: u.id,
                username: u.username,
                label: u.label,
                role: u.role,
                can_search: u.canSearch || false,
                created_by: u.createdBy || 'admin'
              };
              if (u.password) {
                row.password = u.password;
              }
              
              // Añadir condicionalmente solo si no fallaron en el primer intento
              if (!hasMustChangeErr) {
                row.must_change_password = u.mustChangePassword || false;
              }
              if (!hasPermissionsErr) {
                row.permissions = u.permissions || null;
              }
              if (!hasEmailErr) {
                row.email = u.email || null;
              }
              if (!hasAuthUidErr) {
                row.auth_uid = u.auth_uid || null;
              }
              return row;
            });
            
            const { error: fallbackError } = await supabase.from('delivery_users').upsert(fallbackFormatted);
            
            // Si el fallback sigue fallando por la otra columna
            if (fallbackError && (fallbackError.code === '42703' || fallbackError.code === 'PGRST204')) {
              console.warn("Second upsert failed, retrying with minimal columns...");
              const fallbackMsg = fallbackError.message || '';
              if (fallbackMsg.includes('permissions')) {
                safeStorageSet('delivery_supabase_needs_permissions_col', 'true');
              }
              
              const minimalFormatted = hashedUsers.map(u => {
                const row = {
                  id: u.id,
                  username: u.username,
                  label: u.label,
                  role: u.role,
                  can_search: u.canSearch || false,
                  created_by: u.createdBy || 'admin'
                };
                if (u.password) {
                  row.password = u.password;
                }
                return row;
              });
              
              const { error: minimalError } = await supabase.from('delivery_users').upsert(minimalFormatted);
              if (minimalError) {
                console.error("Minimal upsert failed:", minimalError);
                throw minimalError;
              } else {
                console.log("Minimal upsert succeeded!");
              }
            } else if (fallbackError) {
              throw fallbackError;
            } else {
              console.log("Fallback upsert succeeded!");
            }
          } else {
            throw error;
          }
        } else {
          // Upsert primario funcionó, borrar la bandera de error si existía
          localStorage.removeItem('delivery_supabase_needs_permissions_col');
          localStorage.removeItem('delivery_supabase_needs_auth_migration_cols');
        }
      } catch (e) {
        console.error("Error saving users to Supabase:", e);
        throw e;
      }
    }
  } finally {
    setIsSaving(false);
  }
}

export function getModulePrice(userId) {
  initDB();
  if (userId) {
    const customPrice = localStorage.getItem(`delivery_module_price_${userId}`);
    if (customPrice) return parseFloat(customPrice);
  }
  return parseFloat(localStorage.getItem('delivery_module_price'));
}

export async function saveModulePrice(price, userId) {
  if (userId) {
    safeStorageSet(`delivery_module_price_${userId}`, JSON.stringify(price));
  }
  safeStorageSet('delivery_module_price', JSON.stringify(price));
  if (supabase) {
    const key = userId ? `module_price_${userId}` : 'module_price';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: price.toString() });
    if (error) {
      console.error("Error saving module price to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

export function getTariffs() {
  initDB();
  let currentUserObj = null;
  try {
    const savedUser = localStorage.getItem('delivery_session');
    if (savedUser) {
      currentUserObj = JSON.parse(savedUser);
    }
  } catch (e) {}

  if (currentUserObj && currentUserObj.role !== 'superadmin') {
    const allowed = getUserAllowedProviders(currentUserObj);
    if (!allowed.includes('eci')) {
      return [];
    }
  }

  // Fix: un valor corrupto en localStorage aquí tumbaba toda la pantalla de
  // tarifas ECI (y con ella la creación/edición de tickets, que depende de
  // getTariffs()). Se captura y se cae a [] en vez de propagar la excepción.
  let rawTariffs;
  try {
    rawTariffs = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
  } catch (e) {
    console.error('Error parsing delivery_tariffs:', e);
    rawTariffs = [];
  }

  let targetAdminId = 'admin';
  let isSuperAdmin = false;
  try {
    if (currentUserObj) {
      if (currentUserObj.role === 'admin') {
        targetAdminId = currentUserObj.id;
      } else if (currentUserObj.role === 'repartidor') {
        targetAdminId = currentUserObj.createdBy || 'admin';
      } else if (currentUserObj.role === 'superadmin') {
        isSuperAdmin = true;
      }
    }
  } catch (e) {}
  
  if (isSuperAdmin) {
    return rawTariffs;
  }
  
  const adminSuffix = `_${targetAdminId}`;
  const tariffMap = {};
  
  rawTariffs.forEach(t => {
    if (t && (t.createdBy === targetAdminId || (t.id && t.id.endsWith(adminSuffix)))) {
      let baseId = t.id;
      if (t.id.endsWith(adminSuffix)) {
        baseId = t.id.slice(0, -adminSuffix.length);
      }
      tariffMap[baseId] = {
        ...t,
        id: baseId,
        createdBy: targetAdminId
      };
    }
  });
  
  rawTariffs.forEach(t => {
    if (t && !t.createdBy && !(t.id && t.id.endsWith(adminSuffix))) {
      if (!tariffMap[t.id]) {
        tariffMap[t.id] = t;
      }
    }
  });
  
  return Object.values(tariffMap);
}

export async function saveTariffs(tariffs) {
  isSaving++; // contador, no booleano (ver comentario junto a la declaración de isSaving)
  try {
    let activeAdminId = null;
    let isSuperAdmin = false;
    try {
      const savedUser = localStorage.getItem('delivery_session');
      if (savedUser) {
        const u = JSON.parse(savedUser);
        if (u) {
          if (u.role === 'admin') {
            activeAdminId = u.id;
          } else if (u.role === 'superadmin') {
            isSuperAdmin = true;
          }
        }
      }
    } catch (e) {}

    const formatted = tariffs.map(t => {
      let dbId = t.id;
      let createdBy = t.createdBy || null;
      if (activeAdminId && !isSuperAdmin) {
        createdBy = activeAdminId;
      }
      
      // If it's a standard tariff owned by an admin, append the suffix
      if (createdBy && !t.id.startsWith('CUSTOM_') && !t.id.endsWith(`_${createdBy}`)) {
        dbId = `${t.id}_${createdBy}`;
      }
      
      return {
        id: dbId,
        name: t.name,
        block: t.block,
        type: t.type,
        value: parseFloat(t.value) || 0,
        createdBy: createdBy,
        provider: t.provider || 'eci'
      };
    });

    const existingRaw = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
    const mergedMap = {};
    existingRaw.forEach(t => {
      if (t && t.id) mergedMap[t.id] = t;
    });
    formatted.forEach(t => {
      if (t && t.id) mergedMap[t.id] = t;
    });
    const mergedList = Object.values(mergedMap);

    safeStorageSet('delivery_tariffs', JSON.stringify(mergedList));
    if (supabase) {
      try {
        const dbFormatted = formatted.map(t => ({
          id: t.id,
          name: t.name,
          block: t.block,
          type: t.type,
          value: t.value,
          created_by: t.createdBy || null,
          provider: t.provider || 'eci'
        }));
        const { error } = await supabase.from('delivery_tariffs').upsert(dbFormatted);
        if (error) {
          console.error("Supabase upsert failed:", error);
          return { success: false, error };
        }
      } catch (e) {
        console.error("Error saving tariffs to Supabase:", e);
        return { success: false, error: e };
      }
    }
    // Fix: antes esta función nunca informaba si el guardado en la nube funcionó,
    // así que quien la llamaba (p.ej. al cambiar un precio de tarifa) recalculaba y
    // resubía TODOS los tickets con el nuevo valor sin saber si la tarifa en sí
    // había llegado a guardarse — devuelve ahora {success, error}.
    return { success: true };
  } finally {
    isSaving = Math.max(0, isSaving - 1);
  }
}


// Memoria en RAM para mantener tickets históricos consultados bajo demanda.
// Evita que los tickets de meses pasados (como Julio o Junio) se pierdan si
// localStorage alcanza su límite de cuota (típicamente 5MB en navegadores móviles).
const inMemoryHistoricalTickets = new Map();

export function getInMemoryHistoricalTickets() {
  return Array.from(inMemoryHistoricalTickets.values());
}

export function clearInMemoryHistoricalTickets() {
  inMemoryHistoricalTickets.clear();
  recentStatusLocks.clear();
  recentCreatedTickets.clear();
}

export function safeSaveTickets(tickets) {
  if (!Array.isArray(tickets)) return false;
  
  let deletedIds = [];
  try {
    deletedIds = JSON.parse(localStorage.getItem('delivery_deleted_tickets')) || [];
  } catch (e) {}
  const deletedStrSet = new Set(deletedIds.map(String));

  // Deduplicar siempre por String(id) y excluir borrados antes de persistir
  const cleanDeduped = dedupeTicketsById(tickets).filter(t => t && !deletedStrSet.has(String(t.id)));

  // Sincronizar memoria RAM con la colección de tickets deduplicada
  cleanDeduped.forEach(t => {
    const strId = String(t.id);
    inMemoryHistoricalTickets.set(strId, t);
  });
  deletedStrSet.forEach(delId => {
    inMemoryHistoricalTickets.delete(delId);
  });

  try {
    localStorage.setItem('delivery_tickets', JSON.stringify(cleanDeduped));
    return true;
  } catch (err) {
    console.warn("QuotaExceededError in localStorage while saving delivery_tickets. Trimming local storage cache...", err);
    const cutoff45 = new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString().split('T')[0];
    const trimmed = cleanDeduped.filter(t => t && (t._syncStatus === 'pending' || (t.date && t.date >= cutoff45)));
    try {
      localStorage.setItem('delivery_tickets', JSON.stringify(trimmed));
      console.log(`Trimmed local tickets cache from ${cleanDeduped.length} to ${trimmed.length} items (full historical remains in memory: ${inMemoryHistoricalTickets.size} items)`);
      return true;
    } catch (err2) {
      console.warn("Second attempt failed, emergency trimming to last 30 days...", err2);
      const cutoff30 = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().split('T')[0];
      const emergencyTrim = cleanDeduped.filter(t => t && (t._syncStatus === 'pending' || (t.date && t.date >= cutoff30)));
      try {
        localStorage.setItem('delivery_tickets', JSON.stringify(emergencyTrim));
        return true;
      } catch (err3) {
        console.error("Emergency tickets save failed:", err3);
        return false;
      }
    }
  }
}

export async function fetchHistoricalTickets(startDate, endDate) {
  if (!supabase) return [];
  try {
    let results = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data: page, error } = await supabase
        .from('delivery_tickets')
        .select('*')
        .gte('date', startDate)
        .lte('date', endDate)
        .order('date', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) {
        console.error("Error fetching historical tickets:", error);
        break;
      }
      if (!page || page.length === 0) break;
      results = results.concat(page);
      if (page.length < pageSize) break;
      from += pageSize;
    }
    return results.map(t => {
      const parsedN = t.notes ? parseTicketNotes(t.notes) : {};
      return {
        id: String(t.id),
        date: t.date,
        furgoId: t.furgo_id,
        furgoLabel: t.furgo_label,
        routeName: t.route_name,
        customerName: t.customer_name,
        phone: t.phone,
        address: t.address,
        postcode: t.postcode,
        notes: t.notes,
        codAmount: t.cod_amount,
        // Fix A-28: t.tasks puede llegar null desde Supabase → garantizamos array
        // para evitar crash en cualquier .map()/.some()/.filter() posterior.
        provider: t.provider || (Array.isArray(t.tasks) && t.tasks.some(tk => tk.tariffId && String(tk.tariffId).startsWith('DORMITY_')) ? 'dormity' : 'eci'),
        source: t.source || parsedN.source || null,
        originalRouteLabel: t.original_route_label || parsedN.originalRouteLabel || null,
        serviceType: parsedN.serviceType || null,
        timeSlot: parsedN.timeSlot || null,
        dormityRouteType: t.dormity_route_type || null,
        dormityServDiaOption: t.dormity_serv_dia_option || null,
        tasks: Array.isArray(t.tasks) ? t.tasks : [],
        totalPrice: parseFloat(t.total_price) || 0,
        status: t.status,
        failureReason: t.failure_reason,
        lat: t.lat,
        lng: t.lng,
        completedLat: t.completed_lat,
        completedLng: t.completed_lng,
        routeOrder: t.route_order,
        createdAt: t.created_at,
        createdBy: t.created_by || 'admin'
      };
    });
  } catch (e) {
    console.error("Error in fetchHistoricalTickets:", e);
    return [];
  }
}

export async function loadHistoricalTicketsForPeriod(startDate, endDate) {
  if (!startDate || !endDate) return [];
  const historical = await fetchHistoricalTickets(startDate, endDate);
  if (historical && historical.length > 0) {
    let deletedIds = [];
    try {
      deletedIds = JSON.parse(localStorage.getItem('delivery_deleted_tickets')) || [];
    } catch (e) {}
    const deletedStrIds = deletedIds.map(String);

    // 1. Guardar de forma inmediata en la caché de memoria RAM
    historical.forEach(h => {
      if (h && h.id !== undefined && h.id !== null && !deletedStrIds.includes(String(h.id))) {
        inMemoryHistoricalTickets.set(String(h.id), h);
      }
    });

    const current = getTickets();
    const currentMap = new Map();
    current.forEach(t => { if (t && t.id !== undefined && t.id !== null) currentMap.set(String(t.id), t); });

    historical.forEach(h => {
      if (h && h.id !== undefined && h.id !== null && !deletedStrIds.includes(String(h.id))) {
        const strId = String(h.id);
        const existing = currentMap.get(strId);
        if (existing && existing._syncStatus === 'pending') return;
        currentMap.set(strId, h);
      }
    });

    const updated = Array.from(currentMap.values());
    safeSaveTickets(updated);
    return historical;
  }
  return [];
}

export function getTickets() {
  initDB();
  let local = [];
  try {
    local = JSON.parse(localStorage.getItem('delivery_tickets')) || [];
  } catch (e) {
    console.error('Error parsing delivery_tickets:', e);
    local = [];
  }

  let deletedIds = [];
  try {
    deletedIds = JSON.parse(localStorage.getItem('delivery_deleted_tickets')) || [];
  } catch (e) {}
  const deletedStrSet = new Set(deletedIds.map(String));

  if (inMemoryHistoricalTickets.size === 0) {
    return Array.isArray(local)
      ? dedupeTicketsById(local.filter(t => t && t.id !== undefined && t.id !== null && !deletedStrSet.has(String(t.id))))
      : [];
  }

  const mergedMap = new Map();
  // 1. Cargar tickets de la memoria RAM (histórico completo en sesión)
  inMemoryHistoricalTickets.forEach((t, id) => {
    if (t && id !== undefined && id !== null && !deletedStrSet.has(String(id))) {
      mergedMap.set(String(id), t);
    }
  });
  // 2. Sobrescribir con tickets locales (pueden contener estados recientes o pendientes)
  if (Array.isArray(local)) {
    local.forEach(t => {
      if (t && t.id !== undefined && t.id !== null && !deletedStrSet.has(String(t.id))) {
        mergedMap.set(String(t.id), t);
      }
    });
  }

  return Array.from(mergedMap.values());
}

export async function saveTickets(tickets) {
  bumpLocalWriteGeneration();
  const delSet = getDeletedTicketIdsSet();
  const cleanTickets = dedupeTicketsById(Array.isArray(tickets) ? tickets.filter(t => t && !delSet.has(String(t.id))) : []);
  safeSaveTickets(cleanTickets);
  if (supabase) {
    isSaving++;
    try {
      const freshDelSet = getDeletedTicketIdsSet();
      // Solo subir con upsert completo los tickets nuevos/editados completos (excluir parciales offline
      // de 'order'/'route_name'/'gps'/'status' para que saveTickets nunca resucite una parada borrada).
      let pendingTickets = dedupeTicketsById(
        cleanTickets.filter(t =>
          t &&
          t._syncStatus === 'pending' &&
          !freshDelSet.has(String(t.id)) &&
          t._pendingType !== 'order' &&
          t._pendingType !== 'route_name' &&
          t._pendingType !== 'gps' &&
          t._pendingType !== 'status'
        )
      );

      if (pendingTickets.length === 0) {
        return { success: true };
      }

      // Evitar que un upsert completo desde una caché desactualizada baje una parada que en Supabase
      // ya está en 'success' o 'failed' a 'pending' o 'transit' (salvo reapertura explícita).
      const candidateDowngradeIds = pendingTickets
        .filter(t => (!t.status || t.status === 'pending' || t.status === 'transit') && !t._explicitReopen)
        .map(t => String(t.id));
      const cloudCompletedById = new Map();
      if (candidateDowngradeIds.length > 0) {
        try {
          const { data: existingRows } = await supabase
            .from('delivery_tickets')
            .select('id, status, notes, failure_reason, completed_lat, completed_lng')
            .in('id', candidateDowngradeIds);
          if (Array.isArray(existingRows)) {
            existingRows.forEach(r => {
              if (r && (r.status === 'success' || r.status === 'failed')) {
                cloudCompletedById.set(String(r.id), r);
              }
            });
          }
        } catch (_) {}
      }

      const formatted = pendingTickets.map(t => {
        const cloudFinal = cloudCompletedById.get(String(t.id));
        return {
          id: t.id,
          date: t.date,
          furgo_id: t.furgoId,
          furgo_label: t.furgoLabel,
          route_name: t.routeName,
          customer_name: t.customerName,
          phone: t.phone,
          address: t.address,
          postcode: t.postcode,
          notes: cloudFinal ? (cloudFinal.notes || t.notes) : t.notes,
          cod_amount: t.codAmount,
          tasks: Array.isArray(t.tasks) ? t.tasks : [],
          total_price: t.totalPrice,
          status: cloudFinal ? cloudFinal.status : t.status,
          failure_reason: cloudFinal ? (cloudFinal.failure_reason || '') : (t.failureReason || ''),
          lat: t.lat,
          lng: t.lng,
          completed_lat: cloudFinal ? (cloudFinal.completed_lat ?? t.completedLat) : t.completedLat,
          completed_lng: cloudFinal ? (cloudFinal.completed_lng ?? t.completedLng) : t.completedLng,
          route_order: t.routeOrder,
          created_at: t.createdAt,
          created_by: t.createdBy || 'admin',
          dormity_route_type: t.dormityRouteType || null,
          dormity_serv_dia_option: t.dormityServDiaOption || null
        };
      });

      const { data: upsertedRows, error } = await supabase
        .from('delivery_tickets')
        .upsert(formatted)
        .select('id');

      if (error || (formatted.length > 0 && (!upsertedRows || upsertedRows.length === 0))) {
        const effectiveErr = error || new Error('Supabase no confirmó el guardado de las paradas (0 filas devueltas)');
        console.error("Supabase upsert failed in saveTickets:", effectiveErr);
        return { success: false, error: effectiveErr };
      } else {
        try {
          const uploadedIds = new Set(pendingTickets.map(t => String(t.id)));
          const currentAll = getTickets();
          const updatedLocal = currentAll.map(t => {
            if (t && t._syncStatus === 'pending' && uploadedIds.has(String(t.id))) {
              const cloudFinal = cloudCompletedById.get(String(t.id));
              const { _syncStatus, _pendingAt, _pendingType, _explicitReopen, ...rest } = t;
              if (cloudFinal) {
                return {
                  ...rest,
                  status: cloudFinal.status,
                  failureReason: cloudFinal.failure_reason || '',
                  notes: cloudFinal.notes || rest.notes,
                  completedLat: cloudFinal.completed_lat ?? rest.completedLat,
                  completedLng: cloudFinal.completed_lng ?? rest.completedLng
                };
              }
              return rest;
            }
            return t;
          });
          safeSaveTickets(updatedLocal);
        } catch (e) {
          console.error("Error clearing local sync status:", e);
        }
        await broadcastRealtimeEvent('tickets_updated', {
          count: pendingTickets.length,
          timestamp: Date.now()
        });
        notifySync();
        return { success: true };
      }
    } catch (e) {
      console.error("Error saving tickets to Supabase:", e);
      return { success: false, error: e };
    } finally {
      releaseSavingLock();
    }
  }
  return { success: true };
}

// Actualiza ÚNICAMENTE la columna route_order de las paradas indicadas en Supabase y en local.
// Impide que reordenar o auto-optimizar una ruta desde cualquier dispositivo pise jamás el status
// ('success' / 'failed') que otro usuario (Superadmin, Coordinador o Chofer) haya guardado.
export async function updateTicketsRouteOrder(orderUpdates) {
  if (!Array.isArray(orderUpdates) || orderUpdates.length === 0) return { success: true };
  const orderMap = new Map();
  orderUpdates.forEach(item => {
    if (item && item.id !== undefined && item.id !== null) {
      orderMap.set(String(item.id), Number(item.routeOrder));
    }
  });
  if (orderMap.size === 0) return { success: true };

  const allCurrent = getTickets();
  const now = Date.now();
  const locallyUpdated = allCurrent.map(t => {
    if (t && orderMap.has(String(t.id))) {
      return {
        ...t,
        routeOrder: orderMap.get(String(t.id)),
        _syncStatus: 'pending',
        _pendingType: 'order',
        _pendingAt: now
      };
    }
    return t;
  });
  safeSaveTickets(locallyUpdated);

  if (!supabase) return { success: true };

  isSaving++;
  try {
    const entries = Array.from(orderMap.entries());
    const succeededIds = new Set();
    let anyError = null;
    const chunkSize = 15;
    for (let i = 0; i < entries.length; i += chunkSize) {
      const slice = entries.slice(i, i + chunkSize);
      const resList = await Promise.all(
        slice.map(([id, ord]) =>
          supabase.from('delivery_tickets').update({ route_order: ord }).eq('id', id)
        )
      );
      resList.forEach((res, idx) => {
        if (res.error) {
          anyError = anyError || res.error;
        } else {
          succeededIds.add(slice[idx][0]);
        }
      });
    }

    if (succeededIds.size > 0) {
      const afterAll = getTickets().map(t => {
        if (t && t._syncStatus === 'pending' && t._pendingType === 'order' && succeededIds.has(String(t.id))) {
          const { _syncStatus, _pendingAt, _pendingType, ...rest } = t;
          return rest;
        }
        return t;
      });
      safeSaveTickets(afterAll);
      await broadcastRealtimeEvent('tickets_updated', { count: succeededIds.size, timestamp: Date.now() });
      notifySync();
    }
    return anyError ? { success: false, error: anyError } : { success: true };
  } catch (err) {
    console.error('Error en updateTicketsRouteOrder:', err);
    return { success: false, error: err };
  } finally {
    releaseSavingLock();
  }
}

// Actualiza ÚNICAMENTE la columna route_name de todas las paradas de un día/furgoneta sin tocar status.
export async function updateTicketsRouteName(furgoId, date, newRouteName) {
  if (!furgoId || !date || !newRouteName) return { success: false };
  const now = Date.now();
  const targetIds = new Set();
  const updatedLocal = getTickets().map(t => {
    if (t && t.furgoId === furgoId && t.date === date) {
      targetIds.add(String(t.id));
      return {
        ...t,
        routeName: newRouteName,
        _syncStatus: 'pending',
        _pendingType: 'route_name',
        _pendingAt: now
      };
    }
    return t;
  });
  safeSaveTickets(updatedLocal);

  if (!supabase || targetIds.size === 0) return { success: true };

  isSaving++;
  try {
    const { error } = await supabase
      .from('delivery_tickets')
      .update({ route_name: newRouteName })
      .eq('furgo_id', furgoId)
      .eq('date', date);
    if (error) {
      return { success: false, error };
    }
    const cleaned = getTickets().map(t => {
      if (t && t._syncStatus === 'pending' && t._pendingType === 'route_name' && targetIds.has(String(t.id))) {
        const { _syncStatus, _pendingAt, _pendingType, ...rest } = t;
        return rest;
      }
      return t;
    });
    safeSaveTickets(cleaned);
    await broadcastRealtimeEvent('tickets_updated', { count: targetIds.size, timestamp: Date.now() });
    notifySync();
    return { success: true };
  } catch (err) {
    return { success: false, error: err };
  } finally {
    releaseSavingLock();
  }
}

// Adjunta coordenadas GPS de finalización en segundo plano tocando SOLO completed_lat y completed_lng.
export async function updateTicketCompletedGps(ticketId, latitude, longitude) {
  if (!ticketId || latitude == null || longitude == null) return { success: false };
  const strId = String(ticketId);
  const all = getTickets();
  const idx = all.findIndex(t => t && String(t.id) === strId);
  if (idx !== -1) {
    all[idx] = {
      ...all[idx],
      completedLat: latitude,
      completedLng: longitude,
      ...(all[idx]._syncStatus === 'pending'
        ? {}
        : { _syncStatus: 'pending', _pendingType: 'gps', _pendingAt: Date.now() })
    };
    safeSaveTickets(all);
  }
  if (!supabase) return { success: true };
  try {
    const { error } = await supabase
      .from('delivery_tickets')
      .update({ completed_lat: latitude, completed_lng: longitude })
      .eq('id', strId);
    if (!error) {
      const cleaned = getTickets().map(t => {
        if (t && String(t.id) === strId && t._syncStatus === 'pending' && t._pendingType === 'gps') {
          const { _syncStatus, _pendingAt, _pendingType, ...rest } = t;
          return rest;
        }
        return t;
      });
      safeSaveTickets(cleaned);
      return { success: true };
    }
    return { success: false, error };
  } catch (err) {
    return { success: false, error: err };
  }
}

export function getDormityTariffs() {
  initDB();
  // Fix: un valor corrupto en localStorage aquí tumbaba toda la pantalla de
  // tarifas Dormity (JSON.parse lanza antes de que el `|| DEFAULT_...` pueda
  // aplicarse). Se captura y se usa el valor por defecto, igual que ya hacía
  // el caso de "no hay nada guardado".
  let rawTariffs;
  try {
    rawTariffs = JSON.parse(localStorage.getItem('delivery_dormity_tariffs')) || DEFAULT_DORMITY_TARIFFS;
  } catch (e) {
    console.error('Error parsing delivery_dormity_tariffs:', e);
    rawTariffs = DEFAULT_DORMITY_TARIFFS;
  }
  
  const sanitizedRaw = (rawTariffs || []).filter(t => t && t.id && !t.id.includes('GRAN_LEJANIA') && t.id !== 'DORMITY_TOLEDO_EXTRA' && !t.id.startsWith('DORMITY_TOLEDO_EXTRA')).map(t => {
    if (t.id === 'DORMITY_TOLEDO' || t.id.startsWith('DORMITY_TOLEDO_')) {
      return { ...t, name: 'Ruta Toledo (700,00 € Fija)' };
    }
    if (t.id === 'DORMITY_MADRID' || (t.id.startsWith('DORMITY_MADRID_') && t.id !== 'DORMITY_MADRID_EXTRA')) {
      return { ...t, name: 'Ruta Madrid (700,00 € hasta 8 clientes)' };
    }
    if (t.id === 'DORMITY_MADRID_EXTRA' || t.id.startsWith('DORMITY_MADRID_EXTRA_')) {
      return { ...t, name: 'Cliente Adicional Madrid (+70,00 € a partir del 9º cliente)' };
    }
    if (t.id === 'DORMITY_SERVDIA_EXPRESS' || t.id.startsWith('DORMITY_SERVDIA_EXPRESS_')) {
      return { ...t, name: 'Tienda' };
    }
    return t;
  });

  DEFAULT_DORMITY_TARIFFS.forEach(defItem => {
    if (!sanitizedRaw.some(t => t.id === defItem.id || (t.id && t.id.startsWith(defItem.id + '_')))) {
      sanitizedRaw.push(defItem);
    }
  });

  let targetAdminId = 'admin';
  let isSuperAdmin = false;
  try {
    const savedUser = localStorage.getItem('delivery_session');
    if (savedUser) {
      const u = JSON.parse(savedUser);
      if (u) {
        if (u.role === 'admin') {
          targetAdminId = u.id;
        } else if (u.role === 'repartidor') {
          targetAdminId = u.createdBy || 'admin';
        } else if (u.role === 'superadmin') {
          isSuperAdmin = true;
        }
      }
    }
  } catch (e) {}
  
  if (isSuperAdmin) {
    return sanitizedRaw.length > 0 ? sanitizedRaw : DEFAULT_DORMITY_TARIFFS;
  }
  
  const adminSuffix = `_${targetAdminId}`;
  const tariffMap = {};
  
  sanitizedRaw.forEach(t => {
    if (t && (t.createdBy === targetAdminId || (t.id && t.id.endsWith(adminSuffix)))) {
      let baseId = t.id;
      if (t.id.endsWith(adminSuffix)) {
        baseId = t.id.slice(0, -adminSuffix.length);
      }
      tariffMap[baseId] = {
        ...t,
        id: baseId,
        createdBy: targetAdminId
      };
    }
  });
  
  sanitizedRaw.forEach(t => {
    if (t && (!t.createdBy || t.createdBy === 'admin' || !t.id.includes('_')) && !(t.id && t.id.endsWith(adminSuffix))) {
      let baseId = t.id;
      if (!tariffMap[baseId]) {
        tariffMap[baseId] = t;
      }
    }
  });

  DEFAULT_DORMITY_TARIFFS.forEach(defItem => {
    if (!tariffMap[defItem.id]) {
      tariffMap[defItem.id] = defItem;
    }
  });

  const resultList = Object.values(tariffMap);
  return resultList.length > 0 ? resultList : DEFAULT_DORMITY_TARIFFS;
}

export async function saveDormityTariffs(tariffs) {
  isSaving++; // contador, no booleano (ver comentario junto a la declaración de isSaving)
  try {
    let activeAdminId = null;
    let isSuperAdmin = false;
    try {
      const savedUser = localStorage.getItem('delivery_session');
      if (savedUser) {
        const u = JSON.parse(savedUser);
        if (u) {
          if (u.role === 'admin') activeAdminId = u.id;
          else if (u.role === 'repartidor') activeAdminId = u.createdBy || 'admin';
          else if (u.role === 'superadmin') isSuperAdmin = true;
        }
      }
    } catch (e) {}

    const formatted = tariffs.map(t => {
      // Fix: antes, al guardar cualquier tarifa Dormity se creaba una COPIA con
      // el id del administrador como sufijo (DORMITY_TOLEDO -> DORMITY_TOLEDO_admin)
      // sin eliminar nunca la original. El resultado era que el catálogo se iba
      // duplicando solo, y como el superadmin ve la lista sin agrupar (más
      // arriba, en getDormityTariffs), veía las dos versiones de cada tarifa a la
      // vez — además de poder editar una y que la otra conservara el precio
      // viejo, con el riesgo de facturar con el importe equivocado.
      // Este mecanismo de "una copia de tarifas por cada administrador" no aporta
      // nada en la práctica (una sola empresa gestiona el catálogo), así que se
      // conserva el id tal cual y se deja de duplicar.
      return {
        ...t,
        createdBy: t.createdBy || activeAdminId || 'admin'
      };
    });

    const existingRaw = JSON.parse(localStorage.getItem('delivery_dormity_tariffs')) || DEFAULT_DORMITY_TARIFFS;
    const mergedMap = {};
    existingRaw.forEach(t => { if (t && t.id) mergedMap[t.id] = t; });
    formatted.forEach(t => { if (t && t.id) mergedMap[t.id] = t; });

    const mergedList = Object.values(mergedMap);
    safeStorageSet('delivery_dormity_tariffs', JSON.stringify(mergedList));
    
    if (supabase) {
      // Fix: esta función mandaba a Supabase un campo `provider` que no existe en la
      // columna de delivery_tariffs, y `createdBy` en vez de `created_by`. La tabla
      // sólo tiene id, name, block, type, value, created_by (mismo patrón que ya usan
      // saveTariffs() y saveTickets()), así que cada guardado fallaba en silencio
      // contra Supabase — se veía bien en local pero nunca llegaba a la nube. El
      // catálogo de Dormity ha estado atrapado en el dispositivo de quien lo editara.
      const dbFormatted = formatted.map(t => ({
        id: t.id,
        name: t.name,
        block: t.block || 'General',
        type: t.type || 'fixed',
        value: Number(t.value) || 0,
        created_by: t.createdBy || 'admin'
      }));
      const { error } = await supabase.from('delivery_tariffs').upsert(dbFormatted);
      if (error) console.error("Error saving dormity tariffs to Supabase:", error);
    }
  } catch (err) {
    console.error("Error in saveDormityTariffs:", err);
  } finally {
    setTimeout(() => { isSaving = Math.max(0, isSaving - 1); }, 1500);
  }
}

// Fix: las sumas de precios de un ticket se guardaban tal cual las calcula
// JavaScript, sin redondear, y la suma de números decimales en JS puede
// acumular pequeños errores de precisión (p.ej. 0.1 + 0.2 !== 0.3). Con
// muchos repartos combinando distintas tarifas, esto podía generar
// discrepancias de céntimos entre lo que se ve en pantalla y lo que queda
// guardado. Se usa este helper para redondear siempre a 2 decimales antes de
// guardar cualquier precio calculado.
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function calculateDormityTaskPrice(tariffId, distanceKm = 0, extraOrders = 0, dormityTariffs = null) {
  const tariffs = dormityTariffs || getDormityTariffs();
  const tariff = tariffs.find(t => t.id === tariffId || t.id.startsWith(tariffId + '_'));
  if (!tariff) return 0;

  if (tariffId === 'DORMITY_MADRID') {
    const basePrice = Number(tariff.value) || 700;
    const extraCount = Math.max(0, extraOrders);
    const extraKey = 'DORMITY_MADRID_EXTRA';
    const extraTariff = tariffs.find(t => t.id === extraKey || t.id.startsWith(extraKey + '_'));
    const extraUnitPrice = extraTariff ? Number(extraTariff.value) : 70;
    return basePrice + (extraCount * extraUnitPrice);
  }

  return Number(tariff.value) || 0;
}

export function getUserAllowedProviders(user) {
  if (!user) return ['eci', 'dormity'];
  if (user.allowedProviders && Array.isArray(user.allowedProviders) && user.allowedProviders.length > 0) {
    return user.allowedProviders;
  }
  try {
    const saved = localStorage.getItem(`delivery_user_allowed_providers_${user.id}`);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  if (user.role === 'repartidor' && user.createdBy) {
    const creator = getUsers().find(u => u.id === user.createdBy);
    if (creator && creator.allowedProviders && Array.isArray(creator.allowedProviders) && creator.allowedProviders.length > 0) {
      return creator.allowedProviders;
    }
  }
  return ['eci', 'dormity'];
}

// Calcular precio de una tarifa individual
export function calculateTaskPrice(tariffId, tariffs = null, modulePrice = null) {
  const activeTariffs = tariffs || getTariffs();
  const activeModulePrice = modulePrice !== null ? modulePrice : getModulePrice();
  
  const tariff = activeTariffs.find(t => t.id === tariffId);
  if (!tariff) return 0;

  // Fix: a diferencia de la rama equivalente para tarifas Dormity
  // (calculateDormityTaskPrice), aquí no se comprobaba que tariff.value fuera
  // realmente un número. Si llegaba corrupto o vacío, el precio de esa tarea
  // se volvía inválido (NaN) y, como el total del ticket se calcula sumando
  // cada tarea una a una, ese único valor inválido invalidaba el total
  // completo del reparto sin ningún aviso. Se aplica la misma protección que
  // ya usa la rama Dormity: convertir siempre a número con 0 por defecto.
  if (tariff.type === 'fixed') {
    return Number(tariff.value) || 0;
  } else if (tariff.type === 'modules') {
    return (Number(tariff.value) || 0) * activeModulePrice;
  }
  return 0;
}

// Agregar un nuevo ticket (con lista flexible de tareas y cantidades)
// Fix: antes esta función guardaba en Supabase "en el aire" (sin await, sin
// devolver si falló), así que la pantalla mostraba "Guardado con éxito" y borraba
// el formulario aunque la subida a la nube hubiera fallado. Ahora es async y
// devuelve {success, error, ticket} para que quien llame pueda confirmar de
// verdad antes de avisar al usuario.
export async function addTicket(ticketData, options = {}) {
  const tickets = getTickets();
  const tariffs = getTariffs();
  const dormityTariffs = getDormityTariffs();
  const modulePrice = getModulePrice();

  let totalCalculado = 0;
  let anyPriceNeedsReview = false;
  const detailedTasks = ticketData.tasks.map(task => {
    let basePrice = 0;
    let name = task.name;
    let priceNeedsReview = false;
    const isPaqueteria = task.tariffId && ['ENTREGA_PV', 'ENTREGA_GV', 'RECOGIDA_PV', 'RECOGIDA_GV'].includes(task.tariffId);

    if (task.tariffId && task.tariffId.startsWith('DORMITY_')) {
      const dormityT = dormityTariffs.find(t => t.id === task.tariffId || t.id.startsWith(task.tariffId + '_'));
      basePrice = calculateDormityTaskPrice(task.tariffId, task.distanceKm || 0, task.extraOrders || 0, dormityTariffs);
      if (task.unitPrice !== undefined && task.unitPrice !== null && task.unitPrice > 0) {
        basePrice = task.unitPrice;
      }
      name = dormityT ? dormityT.name : (task.name || 'Servicio Dormity');
    } else {
      const catalogTariff = tariffs.find(t => t.id === task.tariffId);
      const isCustom = task.tariffId && task.tariffId.startsWith('CUSTOM_') && !catalogTariff;
      basePrice = isCustom
        ? (task.price || task.unitPrice || 0)
        : calculateTaskPrice(task.tariffId, tariffs, modulePrice);
      // Fix: si el tariffId no existe en el catálogo (borrado, editado o
      // corrupto), calculateTaskPrice() devuelve 0 en silencio y el ticket se
      // guardaría cobrando 0€ por esa tarea sin avisar a nadie. Si el propio
      // formulario ya traía un precio calculado para esa tarea, se conserva
      // ese precio en vez de ponerlo a 0€, y se marca la tarea/el ticket para
      // revisión manual del admin.
      if (basePrice === 0 && !isCustom && !catalogTariff && task.tariffId) {
        const fallbackPrice = task.unitPrice || task.price || 0;
        if (fallbackPrice > 0) {
          basePrice = fallbackPrice;
          priceNeedsReview = true;
          anyPriceNeedsReview = true;
        }
      }
      const tariff = tariffs.find(t => t.id === task.tariffId);
      name = tariff ? tariff.name : (task.name || 'Servicio Adicional');
      if (task.brand && task.inches) {
        const isComb = task.tariffId.includes('COMB') || task.action === 'combinado';
        const isRec = task.action === 'recogida';
        const typeStr = isComb ? 'Ent+Rec' : (isRec ? 'Recogida' : (task.tariffId.includes('ENT') ? 'Entrega' : ''));
        name = `${task.brand} ${task.inches}" (${typeStr || name})`;
      }
      // Fix: para Paquetería (Pequeño/Gran Volumen) el formulario ya arma el
      // nombre con la descripción de "qué se lleva" entre paréntesis (ej.
      // "Pequeño Volumen (ventilador de techo)"), pero esta línea lo pisaba
      // siempre con el nombre plano de la tarifa del catálogo, perdiendo la
      // descripción para siempre — nunca llegaba al Informe del Día ni a la
      // lista de repartos, y tampoco sobrevivía a una edición posterior del
      // ticket (que la reconstruye leyendo el paréntesis del nombre guardado).
      if (isPaqueteria && task.name && task.name.includes('(')) {
        name = task.name;
      }
    }

    const price = round2(task.noCharge ? 0 : basePrice);
    const subtotal = round2(price * task.quantity);
    totalCalculado += subtotal;

    return {
      tariffId: task.tariffId,
      name: name,
      description: task.description || (isPaqueteria && task.name && task.name.includes('(') ? task.name.match(/\(([^)]+)\)/)?.[1] : null),
      quantity: task.quantity,
      unitPrice: price,
      subtotal: subtotal,
      brand: task.brand || null,
      inches: task.inches || null,
      action: task.action || null,
      noCharge: !!task.noCharge,
      distanceKm: task.distanceKm || null,
      extraOrders: task.extraOrders || null,
      ...(priceNeedsReview ? { priceNeedsReview: true } : {})
    };
  });

  const users = getUsers();
  const activeShift = (JSON.parse(localStorage.getItem('delivery_shifts')) || [])
    .find(s => s.furgoId === ticketData.furgoId && s.date === (ticketData.date || getLocalDateISO()));

  const inferredProvider = ticketData.provider || (ticketData.tasks && ticketData.tasks.some(t => t.tariffId && t.tariffId.startsWith('DORMITY_')) ? 'dormity' : 'eci');
  const parsedNotesForTicket = ticketData.notes ? parseTicketNotes(ticketData.notes) : {};

  const targetDate = ticketData.date || getLocalDateISO();
  const allowDuplicate = Boolean(options && options.allowDuplicate);

  // Protección anti-duplicados por reintento de red, doble toque o formato distinto tras geocodificar:
  // Normaliza acentos, puntuación, código postal y tipo de vía ("C/" vs "Carrer").
  // Si el usuario no confirmó explícitamente un 2º pedido (allowDuplicate), reutiliza el ID existente
  // si está pendiente o se creó en los últimos 5 minutos en la misma fecha y ruta.
  const nowMs = Date.now();
  const recentDuplicateIdx = (!allowDuplicate && ticketData.address)
    ? tickets.findIndex(t => {
        if (!t || t.furgoId !== ticketData.furgoId || t.date !== targetDate) return false;
        const addrSame = areAddressesEquivalentForDup(t.address, ticketData.address);
        if (!addrSame) return false;
        const nameSame = !ticketData.customerName || !t.customerName || areNamesSimilarForDup(t.customerName, ticketData.customerName);
        if (!nameSame) return false;
        if (t._syncStatus === 'pending') return true;
        const createdMs = t.createdAt ? new Date(t.createdAt).getTime() : 0;
        return createdMs > 0 && (nowMs - createdMs) < 5 * 60 * 1000;
      })
    : -1;

  const existingDuplicate = recentDuplicateIdx !== -1 ? tickets[recentDuplicateIdx] : null;

  const newTicket = {
    id: existingDuplicate ? String(existingDuplicate.id) : (Date.now().toString() + Math.random().toString(36).substring(2, 7)),
    date: targetDate,
    furgoId: ticketData.furgoId,
    furgoLabel: users.find(u => u.id === ticketData.furgoId)?.label || ticketData.furgoId,
    routeName: ticketData.routeName || users.find(u => u.id === ticketData.furgoId)?.label || ticketData.furgoId,
    customerName: ticketData.customerName,
    phone: ticketData.phone || '',
    address: ticketData.address,
    postcode: ticketData.postcode || '',
    notes: ticketData.notes || '',
    codAmount: ticketData.codAmount || 0,
    provider: inferredProvider,
    source: ticketData.source || parsedNotesForTicket.source || null,
    originalRouteLabel: ticketData.originalRouteLabel || parsedNotesForTicket.originalRouteLabel || null,
    serviceType: ticketData.serviceType || parsedNotesForTicket.serviceType || null,
    timeSlot: ticketData.timeSlot || parsedNotesForTicket.timeSlot || null,
    tasks: detailedTasks,
    totalPrice: round2(totalCalculado),
    status: ticketData.status || (existingDuplicate ? existingDuplicate.status : 'pending'),
    createdAt: existingDuplicate?.createdAt || new Date().toISOString(),
    lat: ticketData.lat || null,
    lng: ticketData.lng || null,
    routeOrder: ticketData.routeOrder || (existingDuplicate ? existingDuplicate.routeOrder : null),
    createdBy: ticketData.createdBy || 'admin',
    dormityRouteType: ticketData.dormityRouteType,
    dormityServDiaOption: ticketData.dormityServDiaOption,
    _syncStatus: 'pending',
    _pendingType: 'full',
    _pendingAt: Date.now(),
    ...(anyPriceNeedsReview ? { priceNeedsReview: true } : {})
  };

  if (recentDuplicateIdx !== -1) {
    tickets[recentDuplicateIdx] = newTicket;
  } else {
    tickets.push(newTicket);
  }
  registerRecentCreatedTicket(newTicket);
  const result = await saveTickets(tickets);
  // Refrescar el escudo con el ticket limpio (sin _syncStatus) si se confirmó en la nube
  if (result && result.success) {
    const { _syncStatus, _pendingAt, _pendingType, ...cleanNew } = newTicket;
    registerRecentCreatedTicket(cleanNew);
  }
  return { ...result, ticket: newTicket, savedLocally: true, deduplicated: recentDuplicateIdx !== -1 };
}

// Actualizar un ticket existente
// Fix: mismo motivo que addTicket — ahora es async y devuelve {success, error, ticket}.
export async function updateTicket(updatedTicket) {
  const tickets = getTickets();
  const tariffs = getTariffs();
  const dormityTariffs = getDormityTariffs();
  const modulePrice = getModulePrice();

  let totalCalculado = 0;
  let anyPriceNeedsReview = false;
  const detailedTasks = updatedTicket.tasks.map(task => {
    let basePrice = 0;
    let name = task.name;
    let priceNeedsReview = false;
    const isPaqueteria = task.tariffId && ['ENTREGA_PV', 'ENTREGA_GV', 'RECOGIDA_PV', 'RECOGIDA_GV'].includes(task.tariffId);

    if (task.tariffId && task.tariffId.startsWith('DORMITY_')) {
      const dormityT = dormityTariffs.find(t => t.id === task.tariffId || t.id.startsWith(task.tariffId + '_'));
      basePrice = calculateDormityTaskPrice(task.tariffId, task.distanceKm || 0, task.extraOrders || 0, dormityTariffs);
      if (task.unitPrice !== undefined && task.unitPrice !== null && task.unitPrice > 0) {
        basePrice = task.unitPrice;
      }
      name = dormityT ? dormityT.name : (task.name || 'Servicio Dormity');
    } else {
      const catalogTariff = tariffs.find(t => t.id === task.tariffId);
      const isCustom = task.tariffId && task.tariffId.startsWith('CUSTOM_') && !catalogTariff;
      basePrice = isCustom
        ? (task.price || task.unitPrice || 0)
        : calculateTaskPrice(task.tariffId, tariffs, modulePrice);
      // Fix: si el tariffId ya no existe en el catálogo (borrado/editado desde
      // que se creó el ticket), calculateTaskPrice() devuelve 0 en silencio y
      // se reescribiría a 0€ una tarea que YA se había cobrado correctamente
      // antes. Se conserva el precio anterior del propio ticket (unitPrice o
      // subtotal/cantidad) en vez de ponerlo a 0€, y se marca para revisión.
      if (basePrice === 0 && !isCustom && !catalogTariff && task.tariffId) {
        const previousUnitPrice = (task.unitPrice !== undefined && task.unitPrice !== null)
          ? task.unitPrice
          : (task.subtotal && task.quantity ? task.subtotal / task.quantity : 0);
        if (previousUnitPrice > 0) {
          basePrice = previousUnitPrice;
          priceNeedsReview = true;
          anyPriceNeedsReview = true;
        }
      }
      const tariff = tariffs.find(t => t.id === task.tariffId);
      name = tariff ? tariff.name : (task.name || 'Servicio Adicional');
      if (task.brand && task.inches) {
        const isComb = task.tariffId.includes('COMB') || task.action === 'combinado';
        const isRec = task.action === 'recogida';
        const typeStr = isComb ? 'Ent+Rec' : (isRec ? 'Recogida' : (task.tariffId.includes('ENT') ? 'Entrega' : ''));
        name = `${task.brand} ${task.inches}" (${typeStr || name})`;
      }
      // Fix: para Paquetería (Pequeño/Gran Volumen) el formulario ya arma el
      // nombre con la descripción de "qué se lleva" entre paréntesis (ej.
      // "Pequeño Volumen (ventilador de techo)"), pero esta línea lo pisaba
      // siempre con el nombre plano de la tarifa del catálogo, perdiendo la
      // descripción para siempre — nunca llegaba al Informe del Día ni a la
      // lista de repartos, y tampoco sobrevivía a una edición posterior del
      // ticket (que la reconstruye leyendo el paréntesis del nombre guardado).
      if (isPaqueteria && task.name && task.name.includes('(')) {
        name = task.name;
      }
    }

    const price = round2(task.noCharge ? 0 : basePrice);
    const subtotal = round2(price * task.quantity);
    totalCalculado += subtotal;

    return {
      tariffId: task.tariffId,
      name: name,
      description: task.description || (isPaqueteria && task.name && task.name.includes('(') ? task.name.match(/\(([^)]+)\)/)?.[1] : null),
      quantity: task.quantity,
      unitPrice: price,
      subtotal: subtotal,
      brand: task.brand || null,
      inches: task.inches || null,
      action: task.action || null,
      noCharge: !!task.noCharge,
      distanceKm: task.distanceKm || null,
      extraOrders: task.extraOrders || null,
      ...(priceNeedsReview ? { priceNeedsReview: true } : {})
    };
  });

  const index = tickets.findIndex(t => String(t.id) === String(updatedTicket.id));
  if (index !== -1) {
    const users = getUsers();
    const activeShift = (JSON.parse(localStorage.getItem('delivery_shifts')) || [])
      .find(s => s.furgoId === updatedTicket.furgoId && s.date === updatedTicket.date);

    const inferredProvider = updatedTicket.provider || tickets[index].provider || (updatedTicket.tasks && updatedTicket.tasks.some(t => t.tariffId && t.tariffId.startsWith('DORMITY_')) ? 'dormity' : 'eci');
    const parsedNotesForTicket = updatedTicket.notes ? parseTicketNotes(updatedTicket.notes) : {};

    tickets[index] = {
      ...tickets[index],
      date: updatedTicket.date,
      furgoId: updatedTicket.furgoId,
      furgoLabel: users.find(u => u.id === updatedTicket.furgoId)?.label || updatedTicket.furgoId,
      routeName: updatedTicket.routeName || users.find(u => u.id === updatedTicket.furgoId)?.label || updatedTicket.furgoId,
      customerName: updatedTicket.customerName,
      phone: updatedTicket.phone || '',
      address: updatedTicket.address,
      postcode: updatedTicket.postcode !== undefined ? updatedTicket.postcode : tickets[index].postcode || '',
      notes: updatedTicket.notes || '',
      codAmount: updatedTicket.codAmount || 0,
      provider: inferredProvider,
      source: updatedTicket.source !== undefined ? updatedTicket.source : (tickets[index].source || parsedNotesForTicket.source || null),
      originalRouteLabel: updatedTicket.originalRouteLabel !== undefined ? updatedTicket.originalRouteLabel : (tickets[index].originalRouteLabel || parsedNotesForTicket.originalRouteLabel || null),
      serviceType: updatedTicket.serviceType !== undefined ? updatedTicket.serviceType : (tickets[index].serviceType || parsedNotesForTicket.serviceType || null),
      timeSlot: updatedTicket.timeSlot !== undefined ? updatedTicket.timeSlot : (tickets[index].timeSlot || parsedNotesForTicket.timeSlot || null),
      tasks: detailedTasks,
      totalPrice: round2(totalCalculado),
      status: updatedTicket.status || tickets[index].status || 'pending',
      lat: updatedTicket.lat !== undefined ? updatedTicket.lat : tickets[index].lat,
      lng: updatedTicket.lng !== undefined ? updatedTicket.lng : tickets[index].lng,
      completedLat: updatedTicket.completedLat !== undefined ? updatedTicket.completedLat : tickets[index].completedLat,
      completedLng: updatedTicket.completedLng !== undefined ? updatedTicket.completedLng : tickets[index].completedLng,
      routeOrder: updatedTicket.routeOrder !== undefined ? updatedTicket.routeOrder : tickets[index].routeOrder,
      createdBy: updatedTicket.createdBy || tickets[index].createdBy || 'admin',
      // Fix: estos dos campos nunca estaban en esta lista, así que aunque se
      // cambiara el tipo de ruta Dormity (o su sub-opción) al editar un
      // ticket ya creado, el cambio nunca llegaba a guardarse de verdad —
      // el spread de arriba (...tickets[index]) conservaba siempre el valor
      // ANTIGUO, silenciosamente.
      dormityRouteType: updatedTicket.dormityRouteType !== undefined ? updatedTicket.dormityRouteType : tickets[index].dormityRouteType,
      dormityServDiaOption: updatedTicket.dormityServDiaOption !== undefined ? updatedTicket.dormityServDiaOption : tickets[index].dormityServDiaOption,
      _syncStatus: 'pending',
      _pendingType: 'full',
      _pendingAt: Date.now(),
      priceNeedsReview: anyPriceNeedsReview
    };
    const result = await saveTickets(tickets);
    return { ...result, ticket: tickets[index] };
  }
  return { success: false, error: new Error('Ticket no encontrado'), ticket: null };
}

// Actualiza únicamente lat/lng de paradas geocodificadas durante optimización, sin upsert de fila completa
export async function updateTicketsCoords(coordUpdates) {
  if (!Array.isArray(coordUpdates) || coordUpdates.length === 0) return { success: true };
  bumpLocalWriteGeneration();
  const byId = new Map();
  coordUpdates.forEach(item => {
    if (item && item.id !== undefined && item.lat != null && item.lng != null) {
      byId.set(String(item.id), { lat: item.lat, lng: item.lng });
    }
  });
  if (byId.size === 0) return { success: true };
  const current = getTickets();
  const updated = current.map(t => {
    if (!t) return t;
    const c = byId.get(String(t.id));
    if (!c) return t;
    return { ...t, lat: c.lat, lng: c.lng };
  });
  safeSaveTickets(updated);
  if (supabase) {
    isSaving++;
    try {
      await Promise.all(
        Array.from(byId.entries()).map(([id, c]) =>
          supabase.from('delivery_tickets').update({ lat: c.lat, lng: c.lng }).eq('id', id)
        )
      );
    } catch (e) {
      console.warn('Error actualizando coordenadas parciales:', e);
    } finally {
      releaseSavingLock();
    }
  }
  return { success: true };
}

// Actualizar el estado de un ticket de forma atómica y verificada en Supabase
export async function updateTicketStatus(ticketId, status, failureReason = '', completedLat = null, completedLng = null, options = {}) {
  const strId = String(ticketId);
  const explicitReopen = Boolean(options && options.explicitReopen);
  const tickets = getTickets();
  const index = tickets.findIndex(t => t && String(t.id) === strId);
  if (index === -1) {
    return { success: false, error: new Error('Parada no encontrada en memoria'), ticket: null };
  }

  // Protección anti-regresión: 'transit' (Navegar) jamás puede degradar una parada ya entregada o fallida
  if (status === 'transit' && (tickets[index].status === 'success' || tickets[index].status === 'failed')) {
    return { success: true, skipped: true, ticket: tickets[index] };
  }

  const activeDriverIdBeforeStatus = tickets[index].furgoId;
  tickets[index] = { ...tickets[index], status };
  if (status === 'failed') {
    tickets[index].failureReason = failureReason;
  } else {
    delete tickets[index].failureReason;
  }
  if (completedLat !== null && completedLng !== null) {
    tickets[index].completedLat = completedLat;
    tickets[index].completedLng = completedLng;
  }

  if (status === 'success' || status === 'failed') {
    const parsed = parseTicketNotes(tickets[index].notes);
    const completedAt = parsed.completedAt || new Date().toISOString();
    tickets[index].completedAt = completedAt;
    tickets[index].notes = encodeTicketNotes(
      parsed.timeSlot,
      parsed.estimatedDuration,
      parsed.cleanNotes,
      parsed.driverObservations,
      parsed.failedChargeType,
      tickets[index].originalRouteLabel || parsed.originalRouteLabel,
      completedAt,
      tickets[index].source || parsed.source,
      tickets[index].serviceType || parsed.serviceType
    );
  } else if (status === 'pending') {
    delete tickets[index].completedAt;
    const parsed = parseTicketNotes(tickets[index].notes);
    tickets[index].notes = encodeTicketNotes(
      parsed.timeSlot,
      parsed.estimatedDuration,
      parsed.cleanNotes,
      parsed.driverObservations,
      parsed.failedChargeType,
      tickets[index].originalRouteLabel || parsed.originalRouteLabel,
      '',
      tickets[index].source || parsed.source,
      tickets[index].serviceType || parsed.serviceType
    );
  }
  // Nota: si status === 'transit', NO reescribimos ni borramos completedAt de notes.

  // Auto-reasignación al chofer original si era un apoyo y acaba de finalizarse (success o failed)
  const notesStr = tickets[index].notes || '';
  const routeMatch = notesStr.match(/\[Ruta Original:\s*([^\]]+)\]/i);
  const origLabel = tickets[index].originalRouteLabel || (routeMatch ? routeMatch[1].trim() : null);
  if ((status === 'success' || status === 'failed') && origLabel) {
    const users = JSON.parse(localStorage.getItem('delivery_users')) || [];
    const targetUser = users.find(u =>
      u && ((u.label && u.label.toLowerCase() === origLabel.toLowerCase()) ||
            (u.username && u.username.toLowerCase() === origLabel.toLowerCase()))
    );
    if (targetUser && targetUser.id !== tickets[index].furgoId) {
      const helperUser = users.find(u => u && u.id === tickets[index].furgoId);
      const helperLabel = helperUser ? helperUser.label : tickets[index].furgoId;
      tickets[index].notes = `${notesStr} (Auxilio realizado por ${helperLabel})`.trim();
      tickets[index].furgoId = targetUser.id;
      tickets[index].furgoLabel = targetUser.label;
      tickets[index].routeName = `Ruta ${targetUser.label} (${tickets[index].date})`;
    }
  }

  tickets[index]._syncStatus = 'pending';
  tickets[index]._pendingType = 'status';
  tickets[index]._pendingAt = Date.now();
  if (explicitReopen) {
    tickets[index]._explicitReopen = true;
  } else {
    delete tickets[index]._explicitReopen;
  }

  registerRecentStatusLock(strId, {
    status: tickets[index].status,
    failureReason: tickets[index].failureReason || '',
    completedLat: tickets[index].completedLat ?? null,
    completedLng: tickets[index].completedLng ?? null,
    completedAt: tickets[index].completedAt || null,
    notes: tickets[index].notes || '',
    furgoId: tickets[index].furgoId,
    furgoLabel: tickets[index].furgoLabel,
    routeName: tickets[index].routeName
  });

  // 1. Guardar inmediatamente en localStorage + memoria RAM y notificar a la UI local
  safeSaveTickets(tickets);
  notifySync();

  if ((status === 'success' || status === 'failed') && activeDriverIdBeforeStatus) {
    updateDriverNavigationTarget(activeDriverIdBeforeStatus, null);
  }

  // 2. Emitir Broadcast inmediato a todos los demás dispositivos conectados (<50ms)
  await broadcastRealtimeEvent('ticket_status_changed', {
    ticketId: strId,
    status: tickets[index].status,
    failureReason: tickets[index].failureReason || '',
    completedLat: tickets[index].completedLat ?? null,
    completedLng: tickets[index].completedLng ?? null,
    completedAt: tickets[index].completedAt || null,
    notes: tickets[index].notes || '',
    furgoId: tickets[index].furgoId,
    furgoLabel: tickets[index].furgoLabel,
    routeName: tickets[index].routeName
  });

  // 3. Persistir en Supabase mediante UPDATE parcial atómico (solo columnas de estado/entrega)
  // y verificar con .select('id, status') que la fila se actualizó realmente en la nube.
  if (!supabase) {
    return { success: true, ticket: tickets[index] };
  }

  isSaving++;
  try {
    if (status === 'transit') {
      // Condición atómica en PostgreSQL: nunca pisar una parada que en Supabase ya sea 'success' o 'failed'
      const { data: transitRows, error: transitErr } = await supabase
        .from('delivery_tickets')
        .update({ status: 'transit' })
        .eq('id', strId)
        .not('status', 'in', '("success","failed")')
        .select('id, status');

      if (transitErr) {
        console.error('Error actualizando estado transit en Supabase:', transitErr);
        return { success: false, error: transitErr, ticket: tickets[index] };
      }

      // Si devolvió 0 filas, comprobar si en Supabase ya estaba completada para sincronizar local
      if (!transitRows || transitRows.length === 0) {
        const { data: cloudCheck } = await supabase
          .from('delivery_tickets')
          .select('id, status, notes, failure_reason, completed_lat, completed_lng')
          .eq('id', strId)
          .maybeSingle();
        if (cloudCheck && (cloudCheck.status === 'success' || cloudCheck.status === 'failed')) {
          const synced = getTickets().map(t => {
            if (t && String(t.id) === strId) {
              const { _syncStatus, _pendingAt, _pendingType, _explicitReopen, ...rest } = t;
              return {
                ...rest,
                status: cloudCheck.status,
                failureReason: cloudCheck.failure_reason || '',
                notes: cloudCheck.notes || rest.notes,
                completedLat: cloudCheck.completed_lat ?? rest.completedLat,
                completedLng: cloudCheck.completed_lng ?? rest.completedLng
              };
            }
            return t;
          });
          safeSaveTickets(synced);
          notifySync();
          return { success: true, skipped: true, ticket: synced.find(t => t && String(t.id) === strId) };
        }
      }

      const cleaned = getTickets().map(t => {
        if (t && String(t.id) === strId && t._syncStatus === 'pending') {
          const { _syncStatus, _pendingAt, _pendingType, _explicitReopen, ...rest } = t;
          return rest;
        }
        return t;
      });
      safeSaveTickets(cleaned);
      return { success: true, ticket: tickets[index] };
    }

    const updatePayload = {
      status: tickets[index].status,
      failure_reason: tickets[index].failureReason || '',
      notes: tickets[index].notes || '',
      completed_lat: tickets[index].completedLat ?? null,
      completed_lng: tickets[index].completedLng ?? null,
      furgo_id: tickets[index].furgoId,
      furgo_label: tickets[index].furgoLabel,
      route_name: tickets[index].routeName
    };

    const { data: updatedRows, error } = await supabase
      .from('delivery_tickets')
      .update(updatePayload)
      .eq('id', strId)
      .select('id, status');

    if (error || !Array.isArray(updatedRows) || updatedRows.length === 0) {
      const effectiveError = error || new Error('Supabase no confirmó el cambio de estado de la parada (0 filas afectadas)');
      console.error('Error persistiendo updateTicketStatus en Supabase:', effectiveError);
      return { success: false, error: effectiveError, ticket: tickets[index] };
    }

    const cleanedAll = getTickets().map(t => {
      if (t && String(t.id) === strId && t._syncStatus === 'pending') {
        const { _syncStatus, _pendingAt, _pendingType, _explicitReopen, ...rest } = t;
        return rest;
      }
      return t;
    });
    safeSaveTickets(cleanedAll);
    return { success: true, ticket: tickets[index] };
  } catch (err) {
    console.error('Excepción en updateTicketStatus:', err);
    return { success: false, error: err, ticket: tickets[index] };
  } finally {
    releaseSavingLock();
  }
}

// Eliminar un lote de tickets de forma atómica (evita condiciones de carrera al vaciar rutas y respeta límite MAX_VALUES=500)
export async function deleteTicketsBatch(ticketIds) {
  const cleanIds = Array.from(new Set((Array.isArray(ticketIds) ? ticketIds : [ticketIds]).map(String).filter(Boolean)));
  if (cleanIds.length === 0) return { success: true };

  bumpLocalWriteGeneration();
  isSaving++;
  try {
    // 1. Registrar inmediatamente los IDs en el escudo local y remoto (deleted_ticket_ids)
    // y purgarlos de localStorage, RAM y recentCreatedTickets
    await registerDeletedTicketIds(cleanIds, true);

    if (supabase) {
      const CHUNK_SIZE = 400; // secure-delete permite hasta 500 por petición
      let lastError = null;
      for (let i = 0; i < cleanIds.length; i += CHUNK_SIZE) {
        const chunk = cleanIds.slice(i, i + CHUNK_SIZE);
        const { error } = await secureDelete('delivery_tickets', chunk);
        if (error) {
          console.warn("secureDelete error en lote, intentando borrado directo:", error);
          try {
            const { error: directErr } = await supabase.from('delivery_tickets').delete().in('id', chunk);
            if (directErr) lastError = directErr;
          } catch (ex) {
            lastError = ex;
          }
        }
      }
      if (lastError) {
        return { success: false, error: lastError };
      }
      broadcastRealtimeEvent('ticket_deleted', {
        ticketId: cleanIds[0],
        ticketIds: cleanIds,
        timestamp: Date.now()
      });
      return { success: true };
    }
    return { success: true };
  } finally {
    releaseSavingLock();
  }
}

// Eliminar un ticket individual
export async function deleteTicket(ticketId) {
  return await deleteTicketsBatch([ticketId]);
}

// Iniciar mes de cero
export async function resetMonthlyTickets() {
  inMemoryHistoricalTickets.clear();
  const tickets = getTickets();
  const idsToDelete = tickets.map(t => String(t.id)).filter(Boolean);

  safeSaveTickets([]);

  if (idsToDelete.length === 0) return { success: true };

  return await deleteTicketsBatch(idsToDelete);
}

// Rangos de pulgadas de TV editables por el usuario (por defecto: <=49", 50"-77", 83"-115")
export const DEFAULT_TV_RANGES = {
  smallMax: 49,
  largeMin: 50,
  largeMax: 77,
  giantMin: 83,
  giantMax: 115
};

export function normalizeTVRanges(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const smallMax = Math.max(10, Math.min(90, parseInt(src.smallMax, 10) || DEFAULT_TV_RANGES.smallMax));
  const largeMin = Math.max(smallMax + 1, parseInt(src.largeMin, 10) || (smallMax + 1));
  const largeMax = Math.max(largeMin, Math.min(120, parseInt(src.largeMax, 10) || DEFAULT_TV_RANGES.largeMax));
  const giantMin = Math.max(largeMax + 1, parseInt(src.giantMin, 10) || Math.max(largeMax + 1, DEFAULT_TV_RANGES.giantMin));
  const giantMax = Math.max(giantMin, parseInt(src.giantMax, 10) || DEFAULT_TV_RANGES.giantMax);
  return { smallMax, largeMin, largeMax, giantMin, giantMax };
}

export function getTVRanges() {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('delivery_tv_inch_ranges') : null;
    if (stored) return normalizeTVRanges(JSON.parse(stored));
  } catch (e) {}
  return { ...DEFAULT_TV_RANGES };
}

export function getTVRangeLabels(rangesInput) {
  const r = normalizeTVRanges(rangesInput || getTVRanges());
  return {
    small: `<= ${r.smallMax}"`,
    smallSym: `≤ ${r.smallMax}"`,
    smallShort: `Hasta ${r.smallMax}"`,
    large: `${r.largeMin}" a ${r.largeMax}"`,
    largeDash: `${r.largeMin}"-${r.largeMax}"`,
    giant: `${r.giantMin}" a ${r.giantMax}"`,
    giantDash: `${r.giantMin}"-${r.giantMax}"`
  };
}

export async function saveTVRanges(rangesInput) {
  const normalized = normalizeTVRanges(rangesInput);
  const valStr = JSON.stringify(normalized);
  safeStorageSet('delivery_tv_inch_ranges', valStr);
  if (supabase) {
    try {
      const { error } = await supabase.from('delivery_settings').upsert({
        key: 'tv_inch_ranges',
        value: valStr
      });
      if (error) {
        console.error('Error guardando tv_inch_ranges en Supabase:', error);
        return { success: false, error, ranges: normalized };
      }
      notifySync();
    } catch (e) {
      console.error('Error guardando tv_inch_ranges en Supabase:', e);
      return { success: false, error: e, ranges: normalized };
    }
  }
  return { success: true, ranges: normalized };
}

// Obtener rango de TV según las pulgadas (usa la configuración editable)
export function getTVRange(inches) {
  const inch = parseInt(inches, 10);
  const { smallMax, largeMax } = getTVRanges();
  if (inch <= smallMax) return '49';
  if (inch <= largeMax) return '74';
  return '115';
}

// Parse helper, matricula and clean observations from observations string
export function parseObservationsHelper(obsText) {
  if (!obsText) return { helper: '', matricula: '', customDriver: '', observations: '' };
  let str = obsText.toString();
  let helper = '';
  let matricula = '';
  let customDriver = '';

  // Extract Chofer
  if (str.startsWith('[Chofer: ')) {
    const endIdx = str.indexOf(']');
    if (endIdx !== -1) {
      customDriver = str.substring(9, endIdx).trim();
      str = str.substring(endIdx + 1).trim();
    }
  } else if (str.includes('[Chofer: ')) {
    const startIdx = str.indexOf('[Chofer: ');
    const endIdx = str.indexOf(']', startIdx);
    if (endIdx !== -1) {
      customDriver = str.substring(startIdx + 9, endIdx).trim();
      str = (str.substring(0, startIdx) + str.substring(endIdx + 1)).trim();
    }
  }

  // Extract Ayudante
  if (str.startsWith('[Ayudante: ')) {
    const endIdx = str.indexOf(']');
    if (endIdx !== -1) {
      helper = str.substring(11, endIdx).trim();
      str = str.substring(endIdx + 1).trim();
    }
  } else if (str.includes('[Ayudante: ')) {
    const startIdx = str.indexOf('[Ayudante: ');
    const endIdx = str.indexOf(']', startIdx);
    if (endIdx !== -1) {
      helper = str.substring(startIdx + 11, endIdx).trim();
      str = (str.substring(0, startIdx) + str.substring(endIdx + 1)).trim();
    }
  }

  // Extract Matricula
  if (str.startsWith('[Matricula: ')) {
    const endIdx = str.indexOf(']');
    if (endIdx !== -1) {
      matricula = str.substring(12, endIdx).trim();
      str = str.substring(endIdx + 1).trim();
    }
  } else if (str.includes('[Matricula: ')) {
    const startIdx = str.indexOf('[Matricula: ');
    const endIdx = str.indexOf(']', startIdx);
    if (endIdx !== -1) {
      matricula = str.substring(startIdx + 12, endIdx).trim();
      str = (str.substring(0, startIdx) + str.substring(endIdx + 1)).trim();
    }
  }

  return { helper, matricula, customDriver, observations: str };
}

// Encode helper, matricula and observations into observations string
export function encodeObservationsHelper(helper, matricula, customDriver, obsText) {
  let cleanObs = obsText || '';
  let prefixes = '';
  if (customDriver && customDriver.trim()) {
    prefixes += `[Chofer: ${customDriver.trim()}] `;
  }
  if (helper && helper.trim()) {
    prefixes += `[Ayudante: ${helper.trim()}] `;
  }
  if (matricula && matricula.trim()) {
    prefixes += `[Matricula: ${matricula.trim()}] `;
  }
  return `${prefixes}${cleanObs}`.trim();
}

// Obtener turnos (normalizados y deduplicados por `${furgoId}_${date}`)
export function getShifts() {
  initDB();
  try {
    const raw = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
    return normalizeAndDeduplicateShifts(raw);
  } catch (e) {
    console.error('Error parsing delivery_shifts:', e);
    return [];
  }
}

// Guardar turnos (v335: solo sube los turnos modificados; en modo 'meta' NUNCA pisa status ni resucita turnos borrados)
export async function saveShifts(shifts, targetShiftId = null, options = {}) {
  const statusIntent = options.statusIntent || 'meta'; // 'meta' | 'close' | 'reopen'
  const normalizedInput = normalizeAndDeduplicateShifts(shifts);
  bumpLocalWriteGeneration();

  // Si se pasa targetShiftId, fusionar solo ese turno sobre localStorage fresco para no pisar otros cambios/rutas
  if (targetShiftId) {
    const cleanTargetId = String(targetShiftId).replace(/^ticket_shift_/, '');
    const targetObj = normalizedInput.find(s => s && (s.id === cleanTargetId || s.id === targetShiftId));
    if (targetObj) {
      const currentStored = getShifts();
      const idx = currentStored.findIndex(s => s && s.id === cleanTargetId);
      const taggedTarget = {
        ...targetObj,
        id: cleanTargetId,
        ...(targetObj._syncStatus === 'pending' ? { _pendingType: targetObj._pendingType || statusIntent } : {})
      };
      if (idx !== -1) currentStored[idx] = taggedTarget;
      else currentStored.push(taggedTarget);
      safeStorageSet('delivery_shifts', JSON.stringify(currentStored));
    }
  } else {
    const tagged = normalizedInput.map(s => (
      s && s._syncStatus === 'pending' ? { ...s, _pendingType: s._pendingType || statusIntent } : s
    ));
    safeStorageSet('delivery_shifts', JSON.stringify(tagged));
  }

  if (supabase) {
    isSaving++; // contador, no booleano
    try {
      const delShiftSet = getDeletedShiftIdsSet();
      let shiftsToUpload = [];
      if (targetShiftId) {
        const cleanTargetId = String(targetShiftId).replace(/^ticket_shift_/, '');
        shiftsToUpload = normalizedInput.filter(s => s && (s.id === cleanTargetId || s.id === targetShiftId));
      } else {
        shiftsToUpload = normalizedInput.filter(s => s && s._syncStatus === 'pending');
      }

      if (statusIntent === 'meta') {
        shiftsToUpload = shiftsToUpload.filter(s => !delShiftSet.has(String(s.id)));
      }

      if (shiftsToUpload.length === 0) {
        return { success: true };
      }

      // En modo 'meta', leer primero el status actual en Supabase para JAMÁS sobrescribir open -> closed ni resucitar borrados
      const remoteShiftMap = new Map();
      if (statusIntent === 'meta') {
        const ids = shiftsToUpload.map(s => s.id);
        const { data: remoteRows, error: remoteErr } = await supabase
          .from('delivery_shifts')
          .select('id, status, opened_at, closed_at, created_by')
          .in('id', ids);
        if (remoteErr) {
          console.error("Error reading remote shift status before meta save:", remoteErr);
          return { success: false, error: remoteErr };
        }
        (remoteRows || []).forEach(r => remoteShiftMap.set(r.id, r));
      }

      const metaKeysToFetch = shiftsToUpload.map(s => `shift_meta_${s.id}`);
      const existingMetaMap = new Map();
      if (metaKeysToFetch.length > 0) {
        try {
          const { data: existingCloudMetas } = await supabase
            .from('delivery_settings')
            .select('key, value')
            .in('key', metaKeysToFetch);
          if (Array.isArray(existingCloudMetas)) {
            existingCloudMetas.forEach(row => {
              if (row && row.key && row.value) {
                try { existingMetaMap.set(row.key, JSON.parse(row.value)); } catch (_) {}
              }
            });
          }
        } catch (_) {}
      }

      const mergedMetaById = new Map();
      const metaRows = [];
      const basicShifts = [];
      const effectiveStatusById = new Map();

      for (const s of shiftsToUpload) {
        const remote = remoteShiftMap.get(s.id);
        // Si es edición de metadatos sobre un turno ya borrado en la nube que aquí figuraba cerrado, NO resucitar
        if (statusIntent === 'meta' && !remote && s.status === 'closed') {
          continue;
        }

        const effectiveStatus = statusIntent === 'meta'
          ? (remote ? remote.status : 'open')
          : s.status;
        const effectiveClosedAt = statusIntent === 'meta'
          ? (remote && remote.status === 'closed' ? remote.closed_at : null)
          : (s.status === 'closed' ? (s.closedAt || new Date().toISOString()) : null);
        const effectiveOpenedAt = remote?.opened_at || s.openedAt || (effectiveStatus === 'open' ? new Date().toISOString() : null);
        const effectiveCreatedBy = remote?.created_by || s.createdBy || getCurrentActorLabel();

        effectiveStatusById.set(s.id, { status: effectiveStatus, closedAt: effectiveClosedAt, openedAt: effectiveOpenedAt, createdBy: effectiveCreatedBy });

        const mKey = `shift_meta_${s.id}`;
        const prevMeta = existingMetaMap.get(mKey) || {};
        const isExplicitEdit = Boolean(s._explicitMetaEdit);
        const pickField = (localVal, cloudVal) => {
          if (isExplicitEdit && localVal !== undefined) return localVal || '';
          return localVal || cloudVal || '';
        };
        const mergedMetaObj = {
          ...prevMeta,
          helper: pickField(s.helper, prevMeta.helper),
          helper2: pickField(s.helper2, prevMeta.helper2),
          matricula: pickField(s.matricula, prevMeta.matricula),
          customDriver: pickField(s.customDriver, prevMeta.customDriver),
          observations: s.observations !== undefined && isExplicitEdit ? s.observations : (s.observations || prevMeta.observations || ''),
          routeName: pickField(s.routeName, prevMeta.routeName),
          kms: s.kms ?? prevMeta.kms ?? null,
          startKms: s.startKms ?? prevMeta.startKms ?? null,
          endKms: s.endKms ?? prevMeta.endKms ?? null,
          summary: effectiveStatus === 'closed' ? (s.summary || prevMeta.summary || null) : null,
          ...(s.closedBy ? { closedBy: s.closedBy } : {}),
          ...(s.statusUpdatedAt ? { statusUpdatedAt: s.statusUpdatedAt } : {})
        };
        mergedMetaById.set(s.id, mergedMetaObj);
        metaRows.push({ key: mKey, value: JSON.stringify(mergedMetaObj) });

        // En modo 'meta', solo tocar delivery_shifts si la fila aún NO existía en Supabase (creación nueva como 'open')
        if (statusIntent !== 'meta' || !remote) {
          basicShifts.push({
            id: s.id,
            furgo_id: s.furgoId,
            date: s.date,
            status: effectiveStatus,
            opened_at: effectiveOpenedAt,
            closed_at: effectiveClosedAt,
            created_by: effectiveCreatedBy
          });
        }
      }

      if (metaRows.length > 0) {
        const { error: metaErr } = await supabase.from('delivery_settings').upsert(metaRows);
        if (metaErr) {
          console.error("Error saving shift meta batch to Supabase:", metaErr);
          return { success: false, error: metaErr };
        }
      }

      if (basicShifts.length > 0) {
        const { error } = statusIntent === 'meta'
          ? await supabase.from('delivery_shifts').upsert(basicShifts, { onConflict: 'id', ignoreDuplicates: true })
          : await supabase.from('delivery_shifts').upsert(basicShifts);
        if (error) {
          console.error("Error saving basic shifts to Supabase:", error);
          return { success: false, error };
        }
      }

      const uploadedFullShifts = shiftsToUpload
        .filter(s => effectiveStatusById.has(s.id))
        .map(s => {
          const m = mergedMetaById.get(s.id) || {};
          const eff = effectiveStatusById.get(s.id);
          const { _syncStatus, _pendingType, _explicitMetaEdit, ...cleanS } = s;
          return {
            ...cleanS,
            ...m,
            ...eff,
            id: s.id,
            ...(statusIntent === 'close' ? { _explicitClose: true } : {})
          };
        });

      const uploadedById = new Map(uploadedFullShifts.map(s => {
        const { _explicitClose, ...forLocal } = s;
        return [s.id, forLocal];
      }));
      try {
        const currentLocal = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
        const updatedLocal = currentLocal.map(s => (s && uploadedById.has(s.id) ? uploadedById.get(s.id) : s));
        safeStorageSet('delivery_shifts', JSON.stringify(updatedLocal));
      } catch (e) {
        console.error("Error clearing local shift sync status:", e);
      }
      if (uploadedFullShifts.length > 0) {
        await broadcastRealtimeEvent('shifts_updated', {
          timestamp: Date.now(),
          shiftIds: uploadedFullShifts.map(s => s.id),
          shifts: uploadedFullShifts
        });
      }
      notifySync();
    } catch (e) {
      console.error("Error saving shifts or meta to Supabase:", e);
      return { success: false, error: e };
    } finally {
      releaseSavingLock();
    }
  }
  return { success: true };
}

// Comprobar si el turno para una furgoneta en una fecha está cerrado
export function getShiftStatus(furgoId, date) {
  const shifts = getShifts();
  const matching = shifts.filter(s => s && s.furgoId === furgoId && s.date === date);
  if (matching.length === 0) return 'open';
  if (matching.some(s => s.status === 'closed')) return 'closed';
  return matching[0].status || 'open';
}

// Obtener un turno específico
export function getShift(furgoId, date) {
  const shifts = getShifts();
  const matching = shifts.filter(s => s && s.furgoId === furgoId && s.date === date);
  if (matching.length === 0) return null;
  return matching.find(s => s.status === 'closed') || matching[0];
}

// Guardar o cambiar el nombre de la ruta de una jornada
// Fix (hallazgo #22): esta función delegaba en saveShifts() sin esperar su
// resultado ni devolverlo, así que quien llamaba nunca podía saber si el
// guardado en la nube realmente funcionó. Ahora es async y devuelve el mismo
// {success, error} que ya devuelve saveShifts().
export async function saveShiftRoute(furgoId, date, routeName) {
  const shifts = getShifts();
  const shiftId = `${furgoId}_${date}`;
  const index = shifts.findIndex(s => s.id === shiftId);
  if (index !== -1) {
    shifts[index].routeName = routeName;
    shifts[index]._syncStatus = 'pending';
  } else {
    shifts.push({
      id: shiftId,
      furgoId,
      date,
      status: 'open',
      closedAt: null,
      routeName: routeName,
      summary: null,
      _syncStatus: 'pending'
    });
  }
  return await saveShifts(shifts, shiftId);
}

// Cerrar el turno de un día
// Fix (hallazgo #22): igual que saveShiftRoute, no esperaba ni devolvía la
// confirmación real de saveShifts(). Cerrar un turno es una operación
// importante (dispara el cálculo de nómina/kms), así que conviene saber de
// verdad si llegó a la nube.
export async function closeShift(furgoId, date, summary) {
  const previousShiftsRaw = localStorage.getItem('delivery_shifts');
  const shifts = getShifts();
  const shiftId = `${furgoId}_${date}`;
  const existingIndex = shifts.findIndex(s => s.id === shiftId);
  const existingShift = existingIndex !== -1 ? shifts[existingIndex] : {};
  const nowIso = new Date().toISOString();
  const actor = getCurrentActorLabel();

  const helper = (summary && summary.helper !== undefined && summary.helper !== '' ? summary.helper : existingShift.helper) || '';
  const helper2 = (summary && summary.helper2 !== undefined && summary.helper2 !== '' ? summary.helper2 : existingShift.helper2) || '';
  const matricula = (summary && summary.matricula !== undefined && summary.matricula !== '' ? summary.matricula : existingShift.matricula) || '';
  const customDriver = (summary && summary.customDriver !== undefined && summary.customDriver !== '' ? summary.customDriver : existingShift.customDriver) || '';
  const routeName = (summary && summary.routeName ? summary.routeName : existingShift.routeName) || '';

  const newShift = {
    id: shiftId,
    furgoId,
    date,
    status: 'closed',
    openedAt: existingShift.openedAt || null,
    closedAt: nowIso,
    closedBy: actor,
    statusUpdatedAt: nowIso,
    routeName,
    helper,
    helper2,
    matricula,
    customDriver,
    kms: summary ? summary.kms : null,
    startKms: summary ? summary.startKms : null,
    endKms: summary ? summary.endKms : null,
    observations: summary ? summary.observations : '',
    summary: summary ? { ...summary, routeName } : summary,
    createdBy: existingShift.createdBy || actor,
    _syncStatus: 'pending',
    _pendingType: 'close'
  };

  if (existingIndex !== -1) {
    shifts[existingIndex] = newShift;
  } else {
    shifts.push(newShift);
  }

  // Si antes estuvo borrado, limpiar el tombstone antes de cerrarlo
  await unregisterDeletedShiftIds([shiftId, `ticket_shift_${shiftId}`], true);
  setShiftStatusLock(shiftId, 'closed', nowIso);

  const result = await saveShifts(shifts, shiftId, { statusIntent: 'close' });
  if (!result || result.success === false) {
    // v335: si falló el cierre en la nube, revertir solo este turno en localStorage para NO dejar un cierre «bomba de relojería» pendiente
    clearShiftStatusLock(shiftId);
    bumpLocalWriteGeneration();
    try {
      const currentStored = getShifts().filter(s => s && s.id !== shiftId);
      if (existingIndex !== -1) currentStored.push(existingShift);
      safeStorageSet('delivery_shifts', JSON.stringify(currentStored));
    } catch (_) {
      safeStorageSet('delivery_shifts', previousShiftsRaw !== null ? previousShiftsRaw : '[]');
    }
    notifySync();
    return { ...(result || { success: false }), shift: existingIndex !== -1 ? existingShift : null };
  }
  return { ...result, shift: newShift };
}

// Guardar turno planificado (fecha, chofer, ayudante, matricula y chofer personalizado)
// Fix (hallazgo #22): mismo motivo — delegaba en saveShifts() sin esperar ni
// devolver su resultado.
export async function savePlannedShift(furgoId, date, helper, matricula, customDriver, createdBy = 'admin', helper2 = '') {
  const shifts = getShifts();
  const shiftId = `${furgoId}_${date}`;
  const index = shifts.findIndex(s => s.id === shiftId);
  if (index !== -1) {
    shifts[index].helper = helper;
    shifts[index].helper2 = helper2;
    shifts[index].matricula = matricula;
    shifts[index].customDriver = customDriver;
    shifts[index]._syncStatus = 'pending';
    if (createdBy && createdBy !== 'admin') {
      shifts[index].createdBy = createdBy;
    }
  } else {
    shifts.push({
      id: shiftId,
      furgoId,
      date,
      status: 'open',
      openedAt: null,
      closedAt: null,
      helper,
      helper2,
      matricula,
      customDriver,
      observations: '',
      routeName: '',
      createdBy,
      _syncStatus: 'pending'
    });
  }
  return await saveShifts(shifts, shiftId);
}

// Eliminar un turno planificado
// Fix: no dejaba tombstone (a diferencia de deleteTicket), así que un turno
// borrado podía "revivir" solo con la siguiente sincronización si el borrado
// remoto fallaba o llegaba tarde. Ahora registra el borrado igual que los tickets
// y devuelve {success, error} en vez de ser fire-and-forget.
export async function deletePlannedShift(furgoId, date) {
  const shiftId = `${furgoId}_${date}`;
  const legacyId = `ticket_shift_${shiftId}`;
  bumpLocalWriteGeneration();
  clearShiftStatusLock(shiftId);

  const shifts = getShifts();
  const filtered = shifts.filter(s => s && s.id !== shiftId && s.id !== legacyId);
  safeStorageSet('delivery_shifts', JSON.stringify(filtered));
  await registerDeletedShiftIds([shiftId, legacyId], true);

  if (supabase) {
    isSaving++;
    try {
      const { error } = await secureDelete('delivery_shifts', [shiftId, legacyId]);
      if (error) {
        console.error("Error deleting planned shift from Supabase:", error);
        return { success: false, error };
      }
      await secureDelete('delivery_settings', [`shift_meta_${shiftId}`, `shift_meta_${legacyId}`]).catch(metaErr => {
        console.error("Error deleting shift meta from Supabase:", metaErr);
      });
      await broadcastRealtimeEvent('shifts_updated', {
        timestamp: Date.now(),
        shiftIds: [shiftId],
        deletedShiftIds: [shiftId, legacyId]
      });
      notifySync();
    } finally {
      releaseSavingLock();
    }
  }
  return { success: true };
}

// Reabrir un turno
// Fix: antes no se esperaba la confirmación real de la nube — quien llamaba
// refrescaba la pantalla a un tiempo fijo (100ms) asumiendo que ya había terminado,
// lo que con una red lenta podía seguir mostrando "Cerrado" pese al aviso de éxito.
export async function reopenShift(furgoId, date) {
  const shiftId = `${furgoId}_${date}`;
  const legacyId = `ticket_shift_${shiftId}`;
  const nowIso = new Date().toISOString();
  const actor = getCurrentActorLabel();

  bumpLocalWriteGeneration();
  setShiftStatusLock(shiftId, 'open', nowIso);

  let rawShifts = [];
  try {
    rawShifts = JSON.parse(localStorage.getItem('delivery_shifts')) || [];
  } catch (e) {}
  let existingShift = null;
  let foundAny = false;

  const updatedShifts = rawShifts.map(s => {
    if (s && ((s.furgoId === furgoId && s.date === date) || s.id === shiftId || s.id === legacyId)) {
      foundAny = true;
      existingShift = existingShift || s;
      const { _syncStatus, _pendingType, ...rest } = s;
      return {
        ...rest,
        id: shiftId,
        furgoId,
        date,
        status: 'open',
        closedAt: null,
        closed_at: null,
        reopenedBy: actor,
        reopenedAt: nowIso,
        statusUpdatedAt: nowIso,
        summary: null
      };
    }
    return s;
  });

  if (!foundAny) {
    updatedShifts.push({
      id: shiftId,
      furgoId,
      date,
      status: 'open',
      openedAt: nowIso,
      closedAt: null,
      reopenedBy: actor,
      reopenedAt: nowIso,
      statusUpdatedAt: nowIso,
      summary: null,
      createdBy: actor
    });
  }

  const normalized = normalizeAndDeduplicateShifts(updatedShifts);
  safeStorageSet('delivery_shifts', JSON.stringify(normalized));

  const markReopenPendingLocal = () => {
    try {
      const latest = normalizeAndDeduplicateShifts(JSON.parse(localStorage.getItem('delivery_shifts')) || []);
      const marked = latest.map(s => s && s.id === shiftId
        ? { ...s, status: 'open', closedAt: null, summary: null, reopenedBy: actor, reopenedAt: nowIso, statusUpdatedAt: nowIso, _syncStatus: 'pending', _pendingType: 'reopen' }
        : s);
      safeStorageSet('delivery_shifts', JSON.stringify(marked));
    } catch (_) {}
  };

  if (supabase) {
    isSaving++;
    try {
      // Quitar cualquier tombstone previo de este turno
      await unregisterDeletedShiftIds([shiftId, legacyId], true);
      // Limpiar posible fila duplicada legacy ticket_shift_*
      secureDelete('delivery_shifts', [legacyId]).catch(() => {});

      const openedAtVal = existingShift?.openedAt || nowIso;
      const createdByVal = existingShift?.createdBy || actor;

      const { error } = await supabase
        .from('delivery_shifts')
        .upsert({
          id: shiftId,
          furgo_id: furgoId,
          date: date,
          status: 'open',
          closed_at: null,
          opened_at: openedAtVal,
          created_by: createdByVal
        }, { onConflict: 'id', ignoreDuplicates: false });

      if (error) {
        console.error("Error reopening shift in Supabase:", error);
        markReopenPendingLocal();
        return { success: false, error };
      }

      // Leer shift_meta existente para preservar todos los campos y limpiar solo summary + anotar trazabilidad
      let prevMeta = {};
      try {
        const { data: metaRow } = await supabase.from('delivery_settings').select('value').eq('key', `shift_meta_${shiftId}`).maybeSingle();
        if (metaRow && metaRow.value) prevMeta = JSON.parse(metaRow.value);
      } catch (_) {}

      const currentReopened = normalized.find(s => s.id === shiftId) || existingShift || {};
      const mergedMeta = {
        ...prevMeta,
        helper: currentReopened.helper || prevMeta.helper || '',
        helper2: currentReopened.helper2 || prevMeta.helper2 || '',
        matricula: currentReopened.matricula || prevMeta.matricula || '',
        customDriver: currentReopened.customDriver || prevMeta.customDriver || '',
        observations: currentReopened.observations || prevMeta.observations || '',
        routeName: currentReopened.routeName || prevMeta.routeName || '',
        kms: currentReopened.kms ?? prevMeta.kms ?? null,
        startKms: currentReopened.startKms ?? prevMeta.startKms ?? null,
        endKms: currentReopened.endKms ?? prevMeta.endKms ?? null,
        summary: null,
        reopenedBy: actor,
        reopenedAt: nowIso,
        statusUpdatedAt: nowIso
      };

      const { error: metaErr } = await supabase.from('delivery_settings').upsert({
        key: `shift_meta_${shiftId}`,
        value: JSON.stringify(mergedMeta)
      });
      if (metaErr) {
        console.warn("Aviso actualizando shift_meta al reabrir turno:", metaErr);
      }

      const reopenedShiftPayload = {
        id: shiftId,
        furgoId,
        date,
        status: 'open',
        openedAt: openedAtVal,
        closedAt: null,
        createdBy: createdByVal,
        ...mergedMeta
      };

      await broadcastRealtimeEvent('shifts_updated', {
        timestamp: Date.now(),
        shiftIds: [shiftId],
        reopened: true,
        shifts: [reopenedShiftPayload]
      });
      notifySync();
    } catch (e) {
      console.error("Exception reopening shift in Supabase:", e);
      markReopenPendingLocal();
      return { success: false, error: e };
    } finally {
      releaseSavingLock();
    }
  }
  return { success: true };
}

// Resetear turnos mensuales
// Fix: igual que resetMonthlyTickets, saveShifts([]) por sí solo no borra nada
// en la nube (un array vacío no tiene turnos "pendientes de subir" que marcar
// para borrado), así que los turnos "reseteados" volvían a aparecer en la
// siguiente sincronización. Ahora se borran de verdad en Supabase y se
// registran como tombstone en delivery_deleted_shifts, igual que
// deletePlannedShift.
export async function resetMonthlyShifts() {
  const shifts = getShifts();
  const idsToDelete = shifts.map(s => s.id).filter(Boolean);

  saveShifts([]);

  if (idsToDelete.length === 0) return { success: true };

  try {
    const deletedIds = JSON.parse(localStorage.getItem('delivery_deleted_shifts')) || [];
    safeStorageSet('delivery_deleted_shifts', JSON.stringify([...new Set([...deletedIds, ...idsToDelete])]));
  } catch (e) {}

  if (supabase) {
    const { error } = await secureDelete('delivery_shifts', idsToDelete);
    if (error) {
      console.error("Error borrando turnos en el reset mensual:", error);
      return { success: false, error };
    }
    try {
      const deletedIds = JSON.parse(localStorage.getItem('delivery_deleted_shifts')) || [];
      safeStorageSet('delivery_deleted_shifts', JSON.stringify(deletedIds.filter(id => !idsToDelete.includes(id))));
    } catch (e) {}
  }
  return { success: true };
}

// Crear nuevo usuario dinámicamente
export async function addUser(username, label, password, role = 'repartidor', createdBy = null, email = null, auth_uid = null, allowedProviders = ['eci', 'dormity']) {
  const users = getUsers();
  if (users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
    return { success: false, error: 'El usuario ya existe' };
  }
  if (email && users.some(u => u.email && u.email.toLowerCase() === email.toLowerCase())) {
    return { success: false, error: 'El correo electrónico ya está registrado' };
  }

  // Fix: la comprobación de arriba solo mira el array local (localStorage), que puede
  // estar desactualizado respecto a otros dispositivos. Si dos personas creaban casi a
  // la vez un usuario con el mismo nombre desde dispositivos distintos, ambas pasaban
  // esta comprobación local y el segundo guardado sobrescribía en silencio al primero
  // en Supabase (mismo id determinista = nombre de usuario en minúsculas). Añadimos una
  // comprobación en vivo contra Supabase antes de crear.
  if (supabase) {
    try {
      const { data: existingRemote } = await supabase
        .from('delivery_users')
        .select('id')
        .ilike('username', username);
      if (existingRemote && existingRemote.length > 0) {
        return { success: false, error: 'El usuario ya existe (registrado desde otro dispositivo)' };
      }
      if (email) {
        const { data: existingRemoteEmail } = await supabase
          .from('delivery_users')
          .select('id')
          .ilike('email', email);
        if (existingRemoteEmail && existingRemoteEmail.length > 0) {
          return { success: false, error: 'El correo electrónico ya está registrado (desde otro dispositivo)' };
        }
      }
    } catch (e) {
      console.error("Error comprobando colisión de usuario contra Supabase:", e);
      // Si falla la comprobación remota (sin red, etc.) seguimos solo con la local,
      // igual que antes de este fix, para no bloquear la creación de usuarios offline.
    }
  }

  const newUser = {
    id: username.toLowerCase().trim(),
    username: username.trim(),
    label: label.trim(),
    password: password.trim(),
    role,
    createdBy,
    mustChangePassword: true,
    email: email || null,
    auth_uid: auth_uid || null,
    allowedProviders: allowedProviders && Array.isArray(allowedProviders) && allowedProviders.length > 0 ? allowedProviders : ['eci', 'dormity']
  };

  // Fix: antes esto añadía el nuevo usuario a TODA la lista local y llamaba a
  // saveUsers(users) (guardado masivo). Como el resto de usuarios ya no llevan
  // contraseña en memoria (por seguridad), Supabase recibía un lote mezclado —
  // el nuevo con contraseña, todos los demás sin ella — y esa mezcla en un
  // mismo upsert hacía que la base de datos rechazase la operación ENTERA por
  // la columna de contraseña obligatoria (ni siquiera se creaba el usuario
  // nuevo). Se hace ahora una inserción dirigida de una sola fila, la del
  // usuario nuevo, sin tocar a nadie más.
  // Fix (regresión detectada el 1 ago 2026): esta caché local se guardaba con el
  // objeto newUser completo, INCLUIDA su contraseña en texto plano — justo lo
  // que el resto de este archivo evita a propósito desde el arreglo de
  // seguridad. Al quedar esa contraseña en la caché general, la siguiente vez
  // que se guardaba cualquier otro cambio de usuario (p.ej. proveedores
  // permitidos) mediante saveUsers() con la lista completa, volvía a
  // producirse el mismo lote mezclado (un usuario con contraseña, el resto sin
  // ella) que hacía fallar el guardado ENTERO por la columna obligatoria. Se
  // guarda aquí una copia sin password en la caché local.
  const { password: _newUserPassword, ...newUserWithoutPassword } = newUser;
  users.push(newUserWithoutPassword);
  safeStorageSet('delivery_users', JSON.stringify(users));

  if (supabase) {
    const hashedPassword = await hashPassword(newUser.password);
    const { error: insertErr } = await supabase.from('delivery_users').insert({
      id: newUser.id,
      username: newUser.username,
      label: newUser.label,
      password: hashedPassword,
      role: newUser.role,
      can_search: false,
      created_by: newUser.createdBy || 'admin',
      email: newUser.email,
      auth_uid: newUser.auth_uid,
      active: true
    });
    if (insertErr) {
      console.error("Error creando usuario en Supabase:", insertErr);
      return { success: false, error: 'No se pudo crear el usuario en la nube. Comprueba tu conexión e inténtalo de nuevo.' };
    }

    // Los proveedores permitidos se guardan aparte, vía delivery_settings
    // (igual que ya se hace en updateUserAllowedProviders), ya que no es una
    // columna real de delivery_users.
    try {
      await supabase.from('delivery_settings').upsert({
        key: `user_allowed_providers_${newUser.id}`,
        value: JSON.stringify(newUser.allowedProviders)
      });
    } catch (e) {
      console.warn("No se pudo guardar allowedProviders del nuevo usuario en settings:", e);
    }
  }

  return { success: true, user: newUser };
}

export async function updateUserAllowedProviders(userId, allowedProviders) {
  const users = getUsers();
  const index = users.findIndex(u => u.id === userId);
  const provs = allowedProviders && Array.isArray(allowedProviders) && allowedProviders.length > 0 ? allowedProviders : ['eci', 'dormity'];
  
  if (index !== -1) {
    users[index].allowedProviders = provs;
  }
  
  try {
    safeStorageSet(`delivery_user_allowed_providers_${userId}`, JSON.stringify(provs));
  } catch (e) {}

  await saveUsers(users);
  
  if (supabase) {
    try {
      await supabase.from('delivery_settings').upsert({
        key: `user_allowed_providers_${userId}`,
        value: JSON.stringify(provs)
      });
    } catch (e) {
      console.error("Error saving allowed providers to Supabase settings:", e);
    }
  }
  return true;
}

// Inicializar tarifas de un administrador (copiar por defecto o a 0)
export async function initializeAdminTariffs(newAdminId, option, creatorTariffs, allowedProviders = ['eci', 'dormity']) {
  if (option === 'none' || (allowedProviders && Array.isArray(allowedProviders) && !allowedProviders.includes('eci'))) {
    return [];
  }
  const currentTariffs = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
  
  // Lista base: usar las del creador si existen, o sino las DEFAULT_TARIFFS
  const baseTariffs = creatorTariffs && creatorTariffs.length > 0 ? creatorTariffs : DEFAULT_TARIFFS;
  
  const newTariffsToInsert = baseTariffs.map(t => {
    let baseId = t.id;
    // Eliminar sufijo del creador si existe
    if (t.createdBy && t.id.endsWith(`_${t.createdBy}`)) {
      baseId = t.id.slice(0, -`_${t.createdBy}`.length);
    }
    
    let dbId = baseId;
    if (!t.id.startsWith('CUSTOM_')) {
      dbId = `${baseId}_${newAdminId}`;
    } else {
      dbId = 'CUSTOM_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    }
    
    return {
      ...t,
      id: dbId,
      value: option === 'copy_default' ? t.value : 0,
      createdBy: newAdminId
    };
  });
  
  const updatedTariffs = [...currentTariffs, ...newTariffsToInsert];
  await saveTariffs(updatedTariffs);
  return newTariffsToInsert;
}

// Eliminar un usuario
// Desactiva una cuenta (reversible): no borra nada, solo impide iniciar sesión
// y la marca como inactiva. Es la acción por defecto para "quitar" un usuario.
export async function deactivateUser(userId) {
  const users = getUsers();
  const updated = users.map(u => u.id === userId ? { ...u, active: false } : u);
  safeStorageSet('delivery_users', JSON.stringify(updated));
  if (!supabase) return { success: true };
  const { error } = await supabase.from('delivery_users').update({ active: false }).eq('id', userId);
  if (error) {
    console.error("Error deactivating user in Supabase:", error);
    return { success: false, error };
  }
  return { success: true };
}

// Reactiva una cuenta previamente desactivada.
export async function reactivateUser(userId) {
  const users = getUsers();
  const updated = users.map(u => u.id === userId ? { ...u, active: true } : u);
  safeStorageSet('delivery_users', JSON.stringify(updated));
  if (!supabase) return { success: true };
  const { error } = await supabase.from('delivery_users').update({ active: true }).eq('id', userId);
  if (error) {
    console.error("Error reactivating user in Supabase:", error);
    return { success: false, error };
  }
  return { success: true };
}

// Borrado PERMANENTE y real de una cuenta (irreversible). Reservado para el
// superadministrador. Espera la confirmación real de Supabase antes de tocar
// la copia local, para no mostrar nunca "eliminado" si en realidad falló.
export async function deleteUserPermanently(userId) {
  if (!supabase) {
    return { success: false, error: new Error('Sin conexión a la base de datos. No se puede eliminar de forma permanente sin conexión.') };
  }
  const { error } = await supabase.from('delivery_users').delete().eq('id', userId);
  if (error) {
    console.error("Error deleting user permanently from Supabase:", error);
    return { success: false, error };
  }
  const users = getUsers();
  const filtered = users.filter(u => u.id !== userId);
  safeStorageSet('delivery_users', JSON.stringify(filtered));
  return { success: true };
}

// Obtener nombre de la aplicación
export function getAppName(userId) {
  if (userId) {
    const customName = localStorage.getItem(`delivery_app_name_${userId}`);
    if (customName) {
      if (customName === 'My Delevery Team' || customName === 'MY Delevery Team' || customName.toLowerCase().includes('delevery')) {
        safeStorageSet(`delivery_app_name_${userId}`, 'My Delivery Team');
        return 'My Delivery Team';
      }
      return customName;
    }
  }
  const globalName = localStorage.getItem('delivery_app_name');
  if (globalName === 'My Delevery Team' || globalName === 'MY Delevery Team' || (globalName && globalName.toLowerCase().includes('delevery'))) {
    safeStorageSet('delivery_app_name', 'My Delivery Team');
    return 'My Delivery Team';
  }
  return globalName || 'My Delivery Team';
}

// Guardar nombre de la aplicación
// Fix (hallazgo #22): esta y las siguientes funciones de ajustes enviaban el
// cambio a la nube sin esperar su confirmación (fire-and-forget con .then()),
// así que si la red fallaba, el cambio quedaba solo en este dispositivo sin
// que nadie se enterara. Ahora son async y esperan (await) la confirmación
// real, devolviendo {success, error}.
export async function saveAppName(name, userId) {
  if (userId) {
    safeStorageSet(`delivery_app_name_${userId}`, name.trim());
  }
  safeStorageSet('delivery_app_name', name.trim());
  if (supabase) {
    const key = userId ? `app_name_${userId}` : 'app_name';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: name.trim() });
    if (error) {
      console.error("Error saving app name to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener tema visual (por cuenta, sincronizado entre dispositivos vía Supabase)
export function getAppTheme(userId) {
  if (userId) {
    const custom = localStorage.getItem(`delivery_app_theme_${userId}`);
    if (custom) return custom;
  }
  return localStorage.getItem('delivery_app_theme') || 'theme-emerald';
}

// Guardar tema visual
export async function saveAppTheme(theme, userId) {
  if (userId) {
    safeStorageSet(`delivery_app_theme_${userId}`, theme);
  }
  safeStorageSet('delivery_app_theme', theme);
  if (supabase) {
    const key = userId ? `app_theme_${userId}` : 'app_theme';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: theme });
    if (error) {
      console.error("Error saving app theme to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener precio de kilómetro
export function getKmPrice(userId) {
  if (userId) {
    const custom = localStorage.getItem(`delivery_km_price_${userId}`);
    if (custom) return parseFloat(custom) || 0.43;
  }
  const globalPrice = localStorage.getItem('delivery_km_price');
  return globalPrice !== null ? (parseFloat(globalPrice) || 0.43) : 0.43;
}

// Guardar precio de kilómetro
export async function saveKmPrice(price, userId) {
  const pStr = price.toString();
  if (userId) {
    safeStorageSet(`delivery_km_price_${userId}`, pStr);
  }
  safeStorageSet('delivery_km_price', pStr);
  if (supabase) {
    const key = userId ? `km_price_${userId}` : 'km_price';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: pStr });
    if (error) {
      console.error("Error saving km price to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener precio de combustible (gasoil) por litro
export function getFuelPrice(userId) {
  if (userId) {
    const custom = localStorage.getItem(`delivery_fuel_price_${userId}`);
    if (custom) return parseFloat(custom) || 1.65;
  }
  const globalPrice = localStorage.getItem('delivery_fuel_price');
  return globalPrice !== null ? (parseFloat(globalPrice) || 1.65) : 1.65;
}

// Guardar precio de combustible (gasoil) por litro
export async function saveFuelPrice(price, userId) {
  const pStr = price.toString();
  if (userId) {
    safeStorageSet(`delivery_fuel_price_${userId}`, pStr);
  }
  safeStorageSet('delivery_fuel_price', pStr);
  if (supabase) {
    const key = userId ? `fuel_price_${userId}` : 'fuel_price';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: pStr });
    if (error) {
      console.error("Error saving fuel price to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}


// Obtener kms de una ruta
export function getRouteKms(furgoId, date) {
  const key = `delivery_route_kms_${furgoId}_${date}`;
  const kms = localStorage.getItem(key);
  return kms !== null ? (parseFloat(kms) || 0) : 0;
}

// Guardar kms de una ruta
export async function saveRouteKms(furgoId, date, kms) {
  const key = `delivery_route_kms_${furgoId}_${date}`;
  const kStr = kms.toString();
  safeStorageSet(key, kStr);
  if (supabase) {
    const dbKey = `route_kms_${furgoId}_${date}`;
    const { error } = await supabase.from('delivery_settings').upsert({ key: dbKey, value: kStr });
    if (error) {
      console.error("Error saving route kms to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Agregar nueva tarifa
export async function addTariff(tariff) {
  const safeValue = Number(tariff?.value);
  if (!Number.isFinite(safeValue) || safeValue < 0) {
    return { success: false, error: new Error('El valor de la tarifa debe ser un número mayor o igual a cero') };
  }

  let activeAdminId = null;
  let isSuperAdmin = false;
  try {
    const savedUser = localStorage.getItem('delivery_session');
    if (savedUser) {
      const u = JSON.parse(savedUser);
      if (u) {
        if (u.role === 'admin') activeAdminId = u.id;
        else if (u.role === 'superadmin') isSuperAdmin = true;
      }
    }
  } catch (e) {}

  // Ámbito global (null) para que cualquier artículo nuevo de cualquier categoría quede 100% activo y compartido en todas las furgonetas y dispositivos
  const createdBy = null;
  const id = 'CUSTOM_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
  const newTariff = {
    ...tariff,
    value: safeValue,
    id,
    createdBy,
    provider: tariff?.provider || 'eci'
  };

  // 1. Guardar de forma atómica y directa en Supabase
  if (supabase) {
    try {
      const dbItem = {
        id: newTariff.id,
        name: newTariff.name,
        block: newTariff.block,
        type: newTariff.type,
        value: newTariff.value,
        created_by: newTariff.createdBy || null,
        provider: newTariff.provider || 'eci'
      };
      const { error } = await supabase.from('delivery_tariffs').upsert([dbItem]);
      if (error) {
        console.error("Error guardando tarifa en Supabase:", error);
        return { success: false, error };
      }
    } catch (e) {
      console.error("Excepción guardando tarifa en Supabase:", e);
      return { success: false, error: e };
    }
  }

  // 2. Guardar en caché local de localStorage
  try {
    const existingRaw = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
    const mergedMap = {};
    existingRaw.forEach(t => { if (t && t.id) mergedMap[t.id] = t; });
    mergedMap[newTariff.id] = newTariff;
    safeStorageSet('delivery_tariffs', JSON.stringify(Object.values(mergedMap)));
  } catch (e) {
    console.warn("Error guardando tarifa en localStorage:", e);
  }

  // 3. Si además es para Dormity o ambos proveedores, registrar copia en catálogo Dormity
  if (newTariff.provider === 'dormity' || newTariff.provider === 'ambos') {
    try {
      await saveDormityTariffs([{ id: newTariff.id, name: newTariff.name, block: newTariff.block, value: newTariff.value }]);
    } catch (e) {
      console.warn("Error guardando copia de tarifa en catálogo Dormity:", e);
    }
  }

  return { success: true, tariff: newTariff };
}

// Eliminar tarifa
export async function deleteTariff(id) {
  isSaving++; // contador, no booleano (ver comentario junto a la declaración de isSaving)
  try {
    const tariffs = getTariffs();
    const filtered = tariffs.filter(t => t.id !== id);
    await saveTariffs(filtered);
    if (supabase) {
      // Fix: getTariffs() devuelve el id SIN el sufijo de admin (baseId) para tarifas
      // propias de un admin (ver el mismo patrón "_<adminId>" que usa saveTariffs()).
      // Borrar en Supabase con ese baseId tal cual no encontraba la fila real (quedaba
      // huérfana en la nube y reaparecía en el siguiente sync) o, si existía otra
      // tarifa global/de otro admin con ese mismo id corto, se borraba por error esa
      // tarifa equivocada. Reconstruimos aquí el mismo id sufijado que usa
      // saveTariffs() antes de borrar.
      let activeAdminId = null;
      let isSuperAdmin = false;
      try {
        const savedUser = localStorage.getItem('delivery_session');
        if (savedUser) {
          const u = JSON.parse(savedUser);
          if (u) {
            if (u.role === 'admin') activeAdminId = u.id;
            else if (u.role === 'superadmin') isSuperAdmin = true;
          }
        }
      } catch (e) {}

      let realId = id;
      if (!isSuperAdmin && activeAdminId && !id.startsWith('CUSTOM_')) {
        const rawTariffs = JSON.parse(localStorage.getItem('delivery_tariffs')) || [];
        const suffixedId = `${id}_${activeAdminId}`;
        if (rawTariffs.some(t => t.id === suffixedId)) {
          realId = suffixedId;
        }
      }

      const { error } = await secureDelete('delivery_tariffs', [realId]);
      if (error) console.error("Error deleting tariff from Supabase:", error);
    }
  } finally {
    isSaving = Math.max(0, isSaving - 1);
  }
}

// Guardar ubicación en tiempo real de un repartidor
// Fix (hallazgo #22): se deja como función async con await interno para que
// realmente confirme el guardado (en vez de un .then() suelto), pero se sigue
// llamando sin esperar su resultado en el polling de ubicación (cada pocos
// segundos) — aquí no tiene sentido bloquear ni avisar al chofer por un fallo
// puntual de un solo ping de posición.
// Fix (fuga de egress, parte 2): watchPosition() en App.jsx llama a esta función en
// CADA posición nueva que reporta el GPS del móvil, sin ningún límite. En muchos
// dispositivos con alta precisión activada eso dispara varias veces por segundo,
// y cada una mandaba un POST a Supabase de inmediato — confirmado en los logs
// (un POST a delivery_settings prácticamente cada segundo mientras un repartidor
// tenía la app abierta). El mapa en tiempo real no necesita esa frecuencia: con
// actualizar la ubicación cada pocos segundos es más que suficiente para ver al
// conductor moverse. Se añade aquí un límite de envío (throttle) por conductor:
// - Si ha pasado suficiente tiempo desde el último envío real, se manda ya mismo.
// - Si no, se guarda la posición más reciente y se programa un envío al final de
//   la ventana, así nunca se pierde la posición más actual del conductor.
// El localStorage (para el mapa local) se sigue actualizando siempre, al instante.
const DRIVER_LOCATION_THROTTLE_MS = 15000; // 8 segundos entre envíos por conductor
const lastLocationSentAt = {};
const pendingLocationTimers = {};

function getCurrentDeviceAppState() {
  try {
    return (typeof document !== 'undefined' && document.visibilityState === 'hidden') ? 'background' : 'active';
  } catch {
    return 'active';
  }
}

export async function saveDriverLocation(furgoId, lat, lng) {
  try {
    if (localStorage.getItem('delivery_device_gps_enabled') === 'false') {
      if (pendingLocationTimers[furgoId]) {
        clearTimeout(pendingLocationTimers[furgoId]);
        pendingLocationTimers[furgoId] = null;
      }
      return { success: false, paused: true };
    }
    const appState = getCurrentDeviceAppState();
    const nowIso = new Date().toISOString();
    const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
    const existingNavTarget = locations[furgoId]?.navTarget || null;
    locations[furgoId] = {
      lat: parseFloat(lat),
      lng: parseFloat(lng),
      updatedAt: nowIso,
      appState,
      appStateAt: nowIso,
      ...(existingNavTarget ? { navTarget: existingNavTarget } : {})
    };
    safeStorageSet('delivery_driver_locations', JSON.stringify(locations));

    const now = Date.now();
    const lastSent = lastLocationSentAt[furgoId] || 0;
    const elapsed = now - lastSent;

    if (elapsed >= DRIVER_LOCATION_THROTTLE_MS) {
      lastLocationSentAt[furgoId] = now;
      return await pushDriverLocationToSupabase(furgoId, lat, lng, appState);
    }

    // Aún dentro de la ventana de espera: guarda la última posición y programa
    // un único envío diferido (si no hay ya uno pendiente para este conductor).
    if (!pendingLocationTimers[furgoId]) {
      const remaining = DRIVER_LOCATION_THROTTLE_MS - elapsed;
      pendingLocationTimers[furgoId] = setTimeout(() => {
        pendingLocationTimers[furgoId] = null;
        const latestLoc = JSON.parse(localStorage.getItem('delivery_driver_locations') || '{}')[furgoId];
        if (latestLoc) {
          lastLocationSentAt[furgoId] = Date.now();
          pushDriverLocationToSupabase(furgoId, latestLoc.lat, latestLoc.lng, getCurrentDeviceAppState());
        }
      }, remaining);
    }
    return { success: true, throttled: true };
  } catch (e) {
    console.error("Error saving driver location:", e);
    return { success: false, error: e };
  }
}

async function pushDriverLocationToSupabase(furgoId, lat, lng, appStateOverride) {
  try {
    if (localStorage.getItem('delivery_device_gps_enabled') === 'false') {
      return { success: false, paused: true };
    }
    if (supabase) {
      const updatedAt = new Date().toISOString();
      const appState = appStateOverride || getCurrentDeviceAppState();
      const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
      const existingNavTarget = locations[furgoId]?.navTarget || null;
      const payloadObj = {
        lat: parseFloat(lat),
        lng: parseFloat(lng),
        updatedAt,
        appState,
        appStateAt: updatedAt,
        ...(existingNavTarget ? { navTarget: existingNavTarget } : {})
      };
      const { error } = await supabase.from('delivery_settings').upsert({
        key: `loc_${furgoId}`,
        value: JSON.stringify(payloadObj)
      });
      if (error) {
        console.error("Error pushing driver location to Supabase:", error);
        return { success: false, error };
      }
      broadcastRealtimeEvent('driver_location_updated', {
        fid: furgoId,
        ...payloadObj
      });
    }
    return { success: true };
  } catch (e) {
    console.error("Error saving driver location:", e);
    return { success: false, error: e };
  }
}

export async function updateDeviceAppState(furgoId, appState) {
  try {
    if (!furgoId || localStorage.getItem('delivery_device_gps_enabled') === 'false') return;
    const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
    const existing = locations[furgoId];
    if (!existing || existing.lat == null || existing.lng == null) return;
    const nowIso = new Date().toISOString();
    const updatedLoc = {
      ...existing,
      appState,
      appStateAt: nowIso
    };
    locations[furgoId] = updatedLoc;
    safeStorageSet('delivery_driver_locations', JSON.stringify(locations));
    if (supabase) {
      await supabase.from('delivery_settings').upsert({
        key: `loc_${furgoId}`,
        value: JSON.stringify(updatedLoc)
      });
      broadcastRealtimeEvent('driver_location_updated', {
        fid: furgoId,
        lat: updatedLoc.lat,
        lng: updatedLoc.lng,
        updatedAt: updatedLoc.updatedAt,
        appState,
        appStateAt: nowIso,
        ...(updatedLoc.navTarget ? { navTarget: updatedLoc.navTarget } : {})
      });
    }
  } catch (e) {}
}

// Registra en tiempo real hacia qué parada está navegando el chofer (Google Maps / Waze)
export async function updateDriverNavigationTarget(furgoId, navTarget) {
  try {
    if (!furgoId) return;
    const locations = JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
    const existing = locations[furgoId] || {};
    const updatedLoc = {
      ...existing,
      updatedAt: existing.updatedAt || new Date().toISOString(),
      navTarget: navTarget || null
    };
    if (!navTarget) {
      delete updatedLoc.navTarget;
    }
    locations[furgoId] = updatedLoc;
    safeStorageSet('delivery_driver_locations', JSON.stringify(locations));
    if (supabase) {
      if (updatedLoc.lat != null && updatedLoc.lng != null) {
        await supabase.from('delivery_settings').upsert({
          key: `loc_${furgoId}`,
          value: JSON.stringify(updatedLoc)
        });
      }
      broadcastRealtimeEvent('driver_location_updated', {
        fid: furgoId,
        ...(updatedLoc.lat != null ? { lat: updatedLoc.lat } : {}),
        ...(updatedLoc.lng != null ? { lng: updatedLoc.lng } : {}),
        updatedAt: updatedLoc.updatedAt,
        ...(updatedLoc.appState ? { appState: updatedLoc.appState } : {}),
        ...(updatedLoc.appStateAt ? { appStateAt: updatedLoc.appStateAt } : {}),
        navTarget: navTarget || null
      });
    }
  } catch (e) {}
}

// Obtener todas las ubicaciones actuales de repartidores
export function getDriverLocations() {
  try {
    return JSON.parse(localStorage.getItem('delivery_driver_locations')) || {};
  } catch (e) {
    console.error("Error reading driver locations:", e);
    return {};
  }
}

// Normalizar abreviaturas comunes en España y sus lenguas regionales
export function normalizeSpanishAddressQuery(queryText) {
  if (!queryText) return '';
  let q = queryText.trim();
  
  // Abreviaturas comunes en castellano, catalán y regional
  q = q.replace(/\bcl\b\.?\s*/gi, 'Calle '); // cl. -> Calle
  q = q.replace(/\bcl\/[o\s]?/gi, 'Calle '); // cl/ -> Calle
  q = q.replace(/\bc\/[o\s]?/gi, 'Calle '); // c/ -> Calle
  q = q.replace(/\bc\.\s+/gi, 'Calle ');  // c. -> Calle
  q = q.replace(/\bav\b\.?\s*/gi, 'Avenida '); // av. -> Avenida
  q = q.replace(/\bavda\b\.?\s*/gi, 'Avenida '); // avda. -> Avenida
  q = q.replace(/\bav\/[o\s]?/gi, 'Avenida '); // av/ -> Avenida
  q = q.replace(/\bplz\b\.?\s*/gi, 'Plaza '); // plz. -> Plaza
  q = q.replace(/\bpl\b\.?\s*/gi, 'Plaza ');   // pl. -> Plaza
  q = q.replace(/\bpº/gi, 'Paseo');       // pº -> Paseo
  q = q.replace(/\bp\.\º/gi, 'Paseo');    // p.º -> Paseo
  q = q.replace(/\bctra\b\.?\s*/gi, 'Carretera '); // ctra. -> Carretera
  q = q.replace(/\brbla\b\.?\s*/gi, 'Rambla ');   // rbla. -> Rambla
  q = q.replace(/\bptge\b\.?\s*/gi, 'Passatge '); // ptge. -> Passatge
  q = q.replace(/\bpol\b\.?\s*(ind\b\.?)?/gi, 'Polígono Industrial '); // pol. ind. -> Polígono Industrial
  
  // Limpiar espacios dobles
  q = q.replace(/\s+/g, ' ').trim();
  return q;
}

// Convertir texto de dirección a coordenadas mediante Google Maps, Mapbox o Nominatim (OSM)
export async function geocodeAddress(addressText) {
  if (!addressText || !addressText.trim()) return null;
  
  const googleKey = localStorage.getItem('delivery_google_maps_api_key') || '';
  const mapboxToken = localStorage.getItem('delivery_mapbox_access_token') || '';

  // 1. Google Maps Geocoding
  if (googleKey.trim()) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(addressText.trim())}&key=${googleKey.trim()}&language=es`;
      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        if (data && data.status === 'OK' && data.results && data.results.length > 0) {
          const result = data.results[0];
          const lat = result.geometry.location.lat;
          const lng = result.geometry.location.lng;
          const displayName = result.formatted_address;
          let postcode = '';
          const pcComponent = result.address_components.find(c => c.types.includes('postal_code'));
          if (pcComponent) postcode = pcComponent.long_name;
          return { lat, lng, displayName, postcode };
        }
      }
    } catch (e) {
      console.error("Google Maps Geocoding failed:", e);
    }
  }

  // 2. Mapbox Geocoding
  if (mapboxToken.trim()) {
    try {
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(addressText.trim())}.json?access_token=${mapboxToken.trim()}&country=es&language=es,ca,eu,gl&limit=1`;
      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        if (data && data.features && data.features.length > 0) {
          const feature = data.features[0];
          const lng = feature.geometry.coordinates[0];
          const lat = feature.geometry.coordinates[1];
          const displayName = feature.place_name;
          let postcode = '';
          if (feature.context) {
            const pc = feature.context.find(c => c.id.startsWith('postcode'));
            if (pc) postcode = pc.text;
          }
          return { lat, lng, displayName, postcode };
        }
      }
    } catch (e) {
      console.error("Mapbox Geocoding failed:", e);
    }
  }

  // 3. Fallback: Free Nominatim (OSM) / CartoCiudad (Spain)
  try {
    const countryCode = localStorage.getItem('search_country_code') || 'es';
    const cityBias = localStorage.getItem('search_city_bias') || 'Barcelona';
    const strictCity = localStorage.getItem('search_strict_city') === 'true';

    let searchQuery = normalizeSpanishAddressQuery(addressText);
    const hasComma = searchQuery.includes(',');
    const hasPostalCode = /\b\d{5}\b/.test(searchQuery);
    const commonCities = ['sabadell', 'terrassa', 'badalona', 'hospitalet', 'mataro', 'cornella', 'sant cugat', 'girona', 'tarragona', 'lleida', 'vic', 'manresa', 'sitges', 'castelldefels', 'viladecans', 'prat', 'rubi', 'granollers', 'mollet', 'figueres', 'reus', 'santiago', 'sevilla', 'bilbao', 'madrid', 'valencia', 'zaragoza', 'malaga', 'murcia', 'palma', 'las palmas', 'alicante', 'cordoba', 'valladolid', 'vigo', 'gijon'];
    const hasCommonCity = commonCities.some(city => searchQuery.toLowerCase().includes(city));

    const shouldAppendCity = strictCity && cityBias && !hasComma && !hasPostalCode && !hasCommonCity && !searchQuery.toLowerCase().includes(cityBias.toLowerCase());

    let searchQueryWithCity = searchQuery;
    if (shouldAppendCity) {
      searchQueryWithCity += `, ${cityBias}`;
    }

    // Try CartoCiudad first for Spain as it is extremely accurate and has portal-level data
    if (countryCode === 'es') {
      try {
        let cartoQuery = searchQuery;
        if (!hasComma && !hasPostalCode && cityBias && !searchQuery.toLowerCase().includes(cityBias.toLowerCase())) {
          cartoQuery += `, ${cityBias}`;
        }
        const cartoUrl = `https://www.cartociudad.es/geocoder/api/geocoder/candidates?q=${encodeURIComponent(cartoQuery)}&limit=1`;
        const cartoRes = await fetch(cartoUrl);
        if (cartoRes.ok) {
          const cartoData = await cartoRes.json();
          if (cartoData && cartoData.length > 0) {
            const first = cartoData[0];
            return {
              lat: first.lat,
              lng: first.lng,
              displayName: first.muni ? `${first.address}, ${first.muni}, ${first.province}, España` : `${first.address}, ${first.province}, España`,
              postcode: first.postalCode || ''
            };
          }
        }
      } catch (err) {
        console.error("CartoCiudad geocoding failed, falling back to Nominatim:", err);
      }
    }

    // Pausa automática de 1,1 s exclusivamente cuando cae en el respaldo de Nominatim (OSM)
    // para respetar su política de uso en lotes masivos y evitar bloqueos HTTP 403/429.
    await waitForNominatimSlot();
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&countrycodes=${countryCode}&q=${encodeURIComponent(searchQueryWithCity)}`;
    const response = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'Accept-Language': 'es,ca,eu,gl,en;q=0.9'
      }
    });
    if (!response.ok) return null;
    let data = await response.json();

    if (!data || data.length === 0) {
      const strippedQuery = searchQuery.replace(/^\s*(carrer\s+(de\s+|d')?|calle\s+(de\s+)?|avinguda\s+(de\s+|d')?|avenida\s+(de\s+)?|paseo\s+(de\s+)?|passeig\s+(de\s+|d')?|plaza\s+(de\s+)?|plaça\s+(de\s+|d')?|ronda\s+(de\s+)?|via\s+|vía\s+|camí\s+(de\s+|d')?|cami\s+(de\s+|d')?|carretera\s+(de\s+)?|ctra\s+|pasaje\s+(de\s+)?|passatge\s+(de\s+|d')?|ptge\s+)/i, '').trim();
      if (strippedQuery && strippedQuery !== searchQuery) {
        await waitForNominatimSlot();
        const fallbackUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&countrycodes=${countryCode}&q=${encodeURIComponent(strippedQuery)}`;
        const fallbackRes = await fetch(fallbackUrl, { 
          headers: { 
            'Accept': 'application/json',
            'Accept-Language': 'es,ca,eu,gl,en;q=0.9'
          } 
        });
        if (fallbackRes.ok) {
          data = await fallbackRes.json();
        }
      }
    }

    if (data && data.length > 0) {
      let displayName = data[0].display_name || '';
      
      const rawAddr = data[0].address || {};
      let street = rawAddr.road || rawAddr.pedestrian || rawAddr.footway || rawAddr.path || rawAddr.cycleway || rawAddr.square || rawAddr.amenity || rawAddr.building || '';
      if (!street && displayName) {
        street = displayName.split(',')[0].trim();
      }

      let houseNumber = rawAddr.house_number || '';
      const numberMatch = addressText.match(/\b\d{1,4}[a-zA-Z]?\b/);
      if (!houseNumber && numberMatch) {
        const typedNumber = numberMatch[0];
        const isPostalCode = typedNumber.length === 5;
        if (!isPostalCode) {
          houseNumber = typedNumber;
        }
      }

      let city = rawAddr.city || rawAddr.town || rawAddr.village || rawAddr.municipality || rawAddr.hamlet || '';
      if (!city && displayName) {
        const parts = displayName.split(',').map(p => p.trim());
        if (parts.length > 2) {
          city = houseNumber ? (parts[2] || '') : (parts[1] || '');
        }
      }

      let shortParts = [];
      if (street) shortParts.push(street);
      if (houseNumber) {
        const cleanStreet = street.toLowerCase();
        if (!cleanStreet.includes(` ${houseNumber.toLowerCase()}`) && !cleanStreet.includes(`,${houseNumber.toLowerCase()}`)) {
          shortParts.push(houseNumber);
        }
      }
      if (city) shortParts.push(city);
      
      const shortDisplayName = shortParts.length > 0 ? shortParts.join(', ') : displayName;

      return {
        lat: parseFloat(data[0].lat),
        lng: parseFloat(data[0].lon),
        postcode: data[0].address && data[0].address.postcode ? data[0].address.postcode : '',
        displayName: shortDisplayName
      };
    }
  } catch (e) {
    console.error("Geocoding failed for address:", addressText, e);
  }
  return null;
}

// Alternar el permiso de búsqueda del buscador general para un usuario
// Fix: antes no se esperaba la confirmación real del guardado (saveUsers no se
// "awaiteaba") y siempre se devolvía {success:true} de inmediato — un admin
// podía ver el mensaje de éxito aunque el cambio nunca llegara al servidor.
export async function toggleUserSearchPermission(userId) {
  const users = getUsers();
  const user = users.find(u => u.id === userId);
  if (!user) {
    return { success: false, error: 'Usuario no encontrado' };
  }
  user.canSearch = !user.canSearch;
  try {
    await saveUsers(users);
    return { success: true, user };
  } catch (error) {
    console.error("Error guardando el permiso de búsqueda:", error);
    return { success: false, error };
  }
}

// Obtener punto de inicio predeterminado
export function getRouteStartAddr(userId) {
  if (userId) {
    const custom = localStorage.getItem(`delivery_start_addr_${userId}`);
    if (custom) return custom;
  }
  return localStorage.getItem('delivery_default_start_addr') || 'Barcelona, España';
}

// Guardar punto de inicio predeterminado
export async function saveRouteStartAddr(addr, userId) {
  if (userId) {
    safeStorageSet(`delivery_start_addr_${userId}`, addr.trim());
  }
  safeStorageSet('delivery_default_start_addr', addr.trim());
  if (supabase) {
    const key = userId ? `default_start_addr_${userId}` : 'default_start_addr';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: addr.trim() });
    if (error) {
      console.error("Error saving start address setting to cloud:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener punto de fin predeterminado
export function getRouteEndAddr(userId) {
  if (userId) {
    const custom = localStorage.getItem(`delivery_end_addr_${userId}`);
    if (custom) return custom;
  }
  return localStorage.getItem('delivery_default_end_addr') || 'Barcelona, España';
}

// Guardar punto de fin predeterminado
export async function saveRouteEndAddr(addr, userId) {
  if (userId) {
    safeStorageSet(`delivery_end_addr_${userId}`, addr.trim());
  }
  safeStorageSet('delivery_default_end_addr', addr.trim());
  if (supabase) {
    const key = userId ? `default_end_addr_${userId}` : 'default_end_addr';
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: addr.trim() });
    if (error) {
      console.error("Error saving end address setting to cloud:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener API Keys de mapas
export function getGoogleMapsKey() {
  return localStorage.getItem('delivery_google_maps_api_key') || '';
}
export async function saveGoogleMapsKey(key) {
  safeStorageSet('delivery_google_maps_api_key', key.trim());
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({ key: 'google_maps_api_key', value: key.trim() });
    if (error) {
      console.error("Error saving google maps key to cloud:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Controlador de ritmo (1,1 s entre peticiones) exclusivo para Nominatim (OSM)
let lastNominatimCallAt = 0;
let nominatimQueuePromise = Promise.resolve();
function waitForNominatimSlot() {
  nominatimQueuePromise = nominatimQueuePromise.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, 1100 - (now - lastNominatimCallAt));
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
    lastNominatimCallAt = Date.now();
  });
  return nominatimQueuePromise;
}

export function getMapboxToken() {
  return localStorage.getItem('delivery_mapbox_access_token') || '';
}
export async function saveMapboxToken(token) {
  safeStorageSet('delivery_mapbox_access_token', token.trim());
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({ key: 'mapbox_access_token', value: token.trim() });
    if (error) {
      console.error("Error saving mapbox token to cloud:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

export function getRoutingEngine() {
  return localStorage.getItem('delivery_routing_engine') || 'mapbox';
}
export async function saveRoutingEngine(engine) {
  const clean = engine === 'osrm' ? 'osrm' : 'mapbox';
  safeStorageSet('delivery_routing_engine', clean);
  if (supabase) {
    try {
      await supabase.from('delivery_settings').upsert({ key: 'routing_engine', value: clean });
    } catch (e) {}
  }
  return { success: true };
}

export function getRouteLineColors() {
  try {
    const raw = localStorage.getItem('delivery_route_line_colors');
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

export async function saveRouteLineColors(colorsMap) {
  const safeObj = colorsMap && typeof colorsMap === 'object' ? colorsMap : {};
  const valStr = JSON.stringify(safeObj);
  safeStorageSet('delivery_route_line_colors', valStr);
  if (supabase) {
    try {
      await supabase.from('delivery_settings').upsert({ key: 'route_line_colors', value: valStr });
    } catch (e) {}
  }
  return { success: true };
}

// Parsear información de franja horaria y duración codificada en las notas
// Parsear información de franja horaria y duración codificada en las notas
export function parseTicketNotes(notesText) {
  let timeSlot = 'any';
  let estimatedDuration = 10; // 10 minutos por defecto
  let cleanNotes = notesText || '';
  let driverObservations = '';
  let failedChargeType = 'none';
  let originalRouteLabel = '';
  let completedAt = '';
  let source = '';
  let serviceType = '';

  // Extraer [Origen: ...] si existe en cualquier parte del texto
  const sourceMatch = cleanNotes.match(/\[Origen:\s*([^\]]+)\]/i);
  if (sourceMatch) {
    source = sourceMatch[1].trim();
    cleanNotes = cleanNotes.replace(/\[Origen:\s*[^\]]+\]\s*/gi, '');
  }

  // 1. Extraer [Ruta Original: ...] si existe en cualquier parte del texto
  const routeMatch = cleanNotes.match(/\[Ruta Original:\s*([^\]]+)\]/i);
  if (routeMatch) {
    originalRouteLabel = routeMatch[1].trim();
    cleanNotes = cleanNotes.replace(/\[Ruta Original:\s*[^\]]+\]\s*/gi, '');
  }

  // 1.5. Detectar y extraer tags combinados o individuales de servicio y franja horaria
  if (cleanNotes.match(/\[CUELGUE_MA?Ñ?ANA\]/i) || cleanNotes.toLowerCase().includes('[cuelgue_mañana]') || cleanNotes.toLowerCase().includes('[cuelgue_manana]')) {
    timeSlot = 'morning';
    serviceType = 'cuelgue';
    cleanNotes = cleanNotes.replace(/\[CUELGUE_MA?Ñ?ANA\]/gi, '').trim();
  } else if (cleanNotes.match(/\[CUELGUE_TARDE\]/i) || cleanNotes.toLowerCase().includes('[cuelgue_tarde]')) {
    timeSlot = 'afternoon';
    serviceType = 'cuelgue';
    cleanNotes = cleanNotes.replace(/\[CUELGUE_TARDE\]/gi, '').trim();
  } else if (cleanNotes.match(/\[CUELGUE\]/i) || cleanNotes.toLowerCase().includes('[cuelgue]')) {
    serviceType = 'cuelgue';
    cleanNotes = cleanNotes.replace(/\[CUELGUE\]/gi, '').trim();
  } else if (cleanNotes.match(/\[PUESTA_MARCHA_MA?Ñ?ANA\]/i) || cleanNotes.toLowerCase().includes('[puesta_marcha_mañana]') || cleanNotes.toLowerCase().includes('[puesta_marcha_manana]')) {
    timeSlot = 'morning';
    serviceType = 'puesta_marcha';
    cleanNotes = cleanNotes.replace(/\[PUESTA_MARCHA_MA?Ñ?ANA\]/gi, '').trim();
  } else if (cleanNotes.match(/\[PUESTA_MARCHA_TARDE\]/i) || cleanNotes.toLowerCase().includes('[puesta_marcha_tarde]')) {
    timeSlot = 'afternoon';
    serviceType = 'puesta_marcha';
    cleanNotes = cleanNotes.replace(/\[PUESTA_MARCHA_TARDE\]/gi, '').trim();
  } else if (cleanNotes.match(/\[PUESTA_MARCHA\]/i) || cleanNotes.toLowerCase().includes('[puesta_marcha]')) {
    serviceType = 'puesta_marcha';
    cleanNotes = cleanNotes.replace(/\[PUESTA_MARCHA\]/gi, '').trim();
  } else if (cleanNotes.match(/\[VIP\]/i)) {
    serviceType = 'vip';
    cleanNotes = cleanNotes.replace(/\[VIP\]/gi, '').trim();
  } else if (cleanNotes.match(/\[PREFERENCIAL\]/i)) {
    serviceType = 'preferencial';
    cleanNotes = cleanNotes.replace(/\[PREFERENCIAL\]/gi, '').trim();
  } else if (cleanNotes.match(/\[EST[AÁ]NDAR\]/i)) {
    serviceType = 'estandar';
    cleanNotes = cleanNotes.replace(/\[EST[AÁ]NDAR\]/gi, '').trim();
  } else if (cleanNotes.match(/\[TARDE\]/i)) {
    serviceType = 'tarde';
    cleanNotes = cleanNotes.replace(/\[TARDE\]/gi, '').trim();
  }

  // 2. Extraer [Horario: ...]
  const slotMatch = cleanNotes.match(/\[Horario:\s*([^\]]+)\]/i);
  if (slotMatch) {
    const rawSlot = slotMatch[1].trim().toLowerCase();
    timeSlot = rawSlot === 'mañana' ? 'morning' : rawSlot === 'tarde' ? 'afternoon' : (timeSlot !== 'any' ? timeSlot : 'any');
    cleanNotes = cleanNotes.replace(/\[Horario:\s*[^\]]+\]\s*/gi, '');
  }

  // 3. Extraer [Duracion: ...]
  const durationMatch = cleanNotes.match(/\[Duracion:\s*(\d+)\s*min\]/i);
  if (durationMatch) {
    estimatedDuration = parseInt(durationMatch[1], 10);
    cleanNotes = cleanNotes.replace(/\[Duracion:\s*\d+\s*min\]\s*/gi, '');
  }

  // Parse driver observations: check if there's an [Observacion: ...] block
  const obsMatch = cleanNotes.match(/\[Observacion:\s*([^\]]+)\]/i);
  if (obsMatch) {
    driverObservations = obsMatch[1].trim();
    cleanNotes = cleanNotes.replace(/\[Observacion:\s*[^\]]+\]\s*/gi, '');
  }

  // Parse failed charge: check if there's a [CobroFallo: ...] block
  const chargeMatch = cleanNotes.match(/\[CobroFallo:\s*([^\]]+)\]/i);
  if (chargeMatch) {
    failedChargeType = chargeMatch[1].trim();
    cleanNotes = cleanNotes.replace(/\[CobroFallo:\s*[^\]]+\]\s*/gi, '');
  }

  // Parse completed at timestamp: check if there's a [CompletadoEn: ...] block
  const completedMatch = cleanNotes.match(/\[CompletadoEn:\s*([^\]]+)\]/i);
  if (completedMatch) {
    completedAt = completedMatch[1].trim();
    cleanNotes = cleanNotes.replace(/\[CompletadoEn:\s*[^\]]+\]\s*/gi, '');
  }

  return { 
    timeSlot, 
    estimatedDuration, 
    cleanNotes: cleanNotes.trim(), 
    driverObservations, 
    failedChargeType,
    originalRouteLabel,
    completedAt,
    source,
    serviceType
  };
}

// Codificar franja horaria y duración como prefijo en las notas
export function encodeTicketNotes(timeSlot, estimatedDuration, cleanNotesText, driverObservations = '', failedChargeType = 'none', originalRouteLabel = '', completedAt = '', source = '', serviceType = '') {
  const slotStr = timeSlot === 'morning' ? 'Mañana' : timeSlot === 'afternoon' ? 'Tarde' : 'Cualquiera';
  const prefix = `[Horario: ${slotStr}] [Duracion: ${estimatedDuration || 10} min] `;
  let bodyNotes = (cleanNotesText || '').trim();
  const hasExistingServiceTag = /\[(VIP|PREFERENCIAL|EST[AÁ]NDAR|CUELGUE|CUELGUE_MA?Ñ?ANA|CUELGUE_TARDE|PUESTA_MARCHA|PUESTA_MARCHA_MA?Ñ?ANA|PUESTA_MARCHA_TARDE|TARDE)\]/i.test(bodyNotes);
  if (serviceType && !hasExistingServiceTag) {
    let svcTag = '';
    if (serviceType === 'vip') svcTag = '[VIP]';
    else if (serviceType === 'preferencial') svcTag = '[PREFERENCIAL]';
    else if (serviceType === 'estandar') svcTag = '[ESTANDAR]';
    else if (serviceType === 'tarde') svcTag = '[TARDE]';
    else if (serviceType === 'cuelgue') {
      svcTag = timeSlot === 'morning' ? '[CUELGUE_MAÑANA]' : (timeSlot === 'afternoon' ? '[CUELGUE_TARDE]' : '[CUELGUE]');
    } else if (serviceType === 'puesta_marcha') {
      svcTag = timeSlot === 'morning' ? '[PUESTA_MARCHA_MAÑANA]' : (timeSlot === 'afternoon' ? '[PUESTA_MARCHA_TARDE]' : '[PUESTA_MARCHA]');
    }
    if (svcTag) {
      bodyNotes = `${svcTag} ${bodyNotes}`.trim();
    }
  }
  let finalNotes = (prefix + bodyNotes).trim();
  if (driverObservations && driverObservations.trim()) {
    finalNotes += ` [Observacion: ${driverObservations.trim()}]`;
  }
  if (failedChargeType && failedChargeType !== 'none') {
    finalNotes += ` [CobroFallo: ${failedChargeType}]`;
  }
  // Fix: [Origen] se añade antes que [Ruta Original] para que [Ruta Original]
  // quede siempre como el PRIMER prefijo en el string de notas. Esto es crítico
  // porque la UI detecta paradas de apoyo con startsWith('[Ruta Original:').
  if (source && source.trim()) {
    finalNotes = `[Origen: ${source.trim()}] ${finalNotes}`;
  }
  if (originalRouteLabel && originalRouteLabel.trim()) {
    finalNotes = `[Ruta Original: ${originalRouteLabel.trim()}] ${finalNotes}`;
  }
  if (completedAt && completedAt.trim()) {
    finalNotes += ` [CompletadoEn: ${completedAt.trim()}]`;
  }
  return finalNotes;
}

// Obtener hora de inicio de una ruta
export function getRouteStartTime(furgoId, date) {
  if (furgoId && date) {
    const key = `delivery_route_start_time_${furgoId}_${date}`;
    const time = localStorage.getItem(key);
    if (time) return time;
  }
  return '09:00';
}

// Guardar hora de inicio de una ruta
export async function saveRouteStartTime(furgoId, date, time) {
  if (furgoId && date) {
    const key = `delivery_route_start_time_${furgoId}_${date}`;
    safeStorageSet(key, time);
    if (supabase) {
      const dbKey = `route_start_time_${furgoId}_${date}`;
      const { error } = await supabase.from('delivery_settings').upsert({ key: dbKey, value: time });
      if (error) {
        console.error("Error saving route start time to Supabase:", error);
        return { success: false, error };
      }
    }
  }
  return { success: true };
}

// Helper para obtener el ID del administrador activo en la sesión actual
export function getActiveAdminId() {
  try {
    const sessionStr = localStorage.getItem('delivery_session');
    if (sessionStr) {
      const user = JSON.parse(sessionStr);
      if (user) {
        if (user.role === 'admin' || user.role === 'superadmin') {
          return user.id;
        } else if (user.role === 'repartidor' || user.role === 'coordinador') {
          return user.createdBy || 'admin';
        }
      }
    }
  } catch (e) {}
  return 'admin';
}

// Obtener si los repartidores pueden hacer transferencias de apoyo
export function getAllowDriverSupportTransfer() {
  const adminId = getActiveAdminId();
  const val = localStorage.getItem(`delivery_allow_driver_support_transfer_${adminId}`);
  if (val !== null) return val === 'true';
  return localStorage.getItem('delivery_allow_driver_support_transfer') === 'true';
}

// Guardar si los repartidores pueden hacer transferencias de apoyo
export async function saveAllowDriverSupportTransfer(value) {
  const adminId = getActiveAdminId();
  const valStr = value ? 'true' : 'false';
  safeStorageSet(`delivery_allow_driver_support_transfer_${adminId}`, valStr);
  safeStorageSet('delivery_allow_driver_support_transfer', valStr);
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({
      key: `allow_driver_support_transfer_${adminId}`,
      value: valStr
    });
    if (error) {
      console.error("Error saving allow_driver_support_transfer to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Guardar estado manual de la ruta
export async function saveRouteManualStatus(furgoId, date, isManual) {
  if (furgoId && date) {
    const key = `manual_route_${furgoId}_${date}`;
    const value = isManual ? 'true' : 'false';
    safeStorageSet(`delivery_${key}`, value);
    safeStorageSet(key, value);
    if (supabase) {
      const { error } = await supabase.from('delivery_settings').upsert({ key: key, value: value });
      if (error) {
        console.error("Error saving manual route status to Supabase:", error);
        return { success: false, error };
      }
    }
  }
  return { success: true };
}

// Obtener si la ruta está configurada en modo manual
export function getRouteManualStatus(furgoId, date) {
  if (!furgoId || !date) return false;
  // Fix: se comprueban ambas claves porque saveRouteManualStatus guarda con el prefijo
  // 'delivery_' (clave: 'delivery_manual_route_X_Y') pero syncFromCloud puede haber
  // restaurado la clave sin prefijo desde delivery_settings (clave: 'manual_route_X_Y').
  const key1 = 'delivery_manual_route_' + furgoId + '_' + date;
  const key2 = 'manual_route_' + furgoId + '_' + date;
  return localStorage.getItem(key1) === 'true' || localStorage.getItem(key2) === 'true';
}

// Cambiar la fecha completa de una ruta (tickets y turnos)
export async function moveRouteDate(furgoId, oldDate, newDate) {
  bumpLocalWriteGeneration();
  isSaving++;
  try {
    const tickets = getTickets();
    const shifts = getShifts();

    // 1. Cambiar la fecha de los tickets (un único saveTickets con anti-regresión y campos Dormity completos)
    const ticketsToUpdate = tickets.filter(t => t.furgoId === furgoId && t.date === oldDate);
    ticketsToUpdate.forEach(t => {
      t.date = newDate;
      t._syncStatus = 'pending';
      t._pendingType = 'full';
      t._pendingAt = Date.now();
    });
    const saveTicketsRes = await saveTickets(tickets);
    let remoteSyncError = (saveTicketsRes && saveTicketsRes.success === false) ? (saveTicketsRes.error || new Error('Error guardando fecha de tickets')) : null;

    // 2. Cambiar la fecha y el ID canónico del turno (shift)
    const oldShiftId = `${furgoId}_${oldDate}`;
    const newShiftId = `${furgoId}_${newDate}`;
    const shiftIndex = shifts.findIndex(s => s.furgoId === furgoId && s.date === oldDate);
    let shiftToUpsert = null;
    if (shiftIndex !== -1) {
      shifts[shiftIndex].id = newShiftId;
      shifts[shiftIndex].date = newDate;
      shifts[shiftIndex]._syncStatus = 'pending';
      shiftToUpsert = shifts[shiftIndex];
      const saveShiftRes = await saveShifts(shifts, newShiftId);
      if (saveShiftRes && saveShiftRes.success === false) {
        remoteSyncError = remoteSyncError || saveShiftRes.error;
      }
      if (supabase && oldShiftId !== newShiftId) {
        secureDelete('delivery_shifts', [oldShiftId]).catch(() => {});
        secureDelete('delivery_settings', [`shift_meta_${oldShiftId}`]).catch(() => {});
      }
    }

    return { ticketsCount: ticketsToUpdate.length, hasShift: !!shiftToUpsert, remoteSyncError };
  } finally {
    releaseSavingLock();
  }
}

// Obtener la lista de ayudantes configurados
export function getHelpersList() {
  const adminId = getActiveAdminId();
  let helpersStr = localStorage.getItem(`delivery_helpers_list_${adminId}`);
  if (!helpersStr) {
    helpersStr = localStorage.getItem('delivery_helpers_list');
  }
  try {
    const list = helpersStr ? JSON.parse(helpersStr) : [];
    return list.map(item => {
      if (typeof item === 'string') {
        return { name: item, dailyRate: 0 };
      }
      return { name: item.name || '', dailyRate: parseFloat(item.dailyRate) || 0 };
    });
  } catch (e) {
    return [];
  }
}

// Guardar la lista de ayudantes configurados
export async function saveHelpersList(helpers) {
  const adminId = getActiveAdminId();
  const formatted = helpers.map(item => ({
    name: item.name.trim(),
    dailyRate: parseFloat(item.dailyRate) || 0
  }));
  const helpersStr = JSON.stringify(formatted);
  safeStorageSet(`delivery_helpers_list_${adminId}`, helpersStr);
  safeStorageSet('delivery_helpers_list', helpersStr);
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({
      key: `delivery_helpers_list_${adminId}`,
      value: helpersStr
    });
    if (error) {
      console.error("Error saving helpers list to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener la lista de matriculas configuradas
export function getPlatesList() {
  const adminId = getActiveAdminId();
  let platesStr = localStorage.getItem(`delivery_plates_list_${adminId}`);
  if (!platesStr) {
    platesStr = localStorage.getItem('delivery_plates_list');
  }
  try {
    const parsed = platesStr ? JSON.parse(platesStr) : [];
    // Migración: si algún elemento es un objeto {plate, description} en vez de un
    // string, lo normalizamos a string. Esto limpia datos corruptos guardados por
    // una versión anterior del código que guardaba objetos en platesList.
    const normalized = parsed.map(p => {
      if (typeof p === 'object' && p !== null && p.plate) return p.plate;
      return p;
    });
    const hadObjects = parsed.some(p => typeof p === 'object' && p !== null);
    if (hadObjects) {
      // Persistir la versión limpia para que no se repita la migración
      const clean = JSON.stringify(normalized);
      safeStorageSet(`delivery_plates_list_${adminId}`, clean);
      safeStorageSet('delivery_plates_list', clean);
    }
    return normalized;
  } catch (e) {
    return [];
  }
}


// Guardar la lista de matriculas configuradas
export async function savePlatesList(plates) {
  const adminId = getActiveAdminId();
  const platesStr = JSON.stringify(plates);
  safeStorageSet(`delivery_plates_list_${adminId}`, platesStr);
  safeStorageSet('delivery_plates_list', platesStr);
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({
      key: `delivery_plates_list_${adminId}`,
      value: platesStr
    });
    if (error) {
      console.error("Error saving plates list to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Obtener la tarifa diaria de un chofer
export function getDriverDailyRate(driverId) {
  const val = localStorage.getItem(`delivery_driver_daily_rate_${driverId}`);
  return val ? parseFloat(val) : 0;
}

// Guardar la tarifa diaria de un chofer
export async function saveDriverDailyRate(driverId, rate) {
  safeStorageSet(`delivery_driver_daily_rate_${driverId}`, rate.toString());
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({
      key: `driver_daily_rate_${driverId}`,
      value: rate.toString()
    });
    if (error) {
      console.error(`Error saving driver rate ${driverId} to Supabase:`, error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Fusionar dos listas de Tarifa Fija por id (furgoId_date) respetando la edición más reciente (updatedAt)
export function mergeFixedRateLogsArrays(arrA, arrB) {
  const byId = new Map();
  const processList = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach(item => {
      if (!item || !item.furgoId || !item.date) return;
      const id = item.id || `${item.furgoId}_${item.date}`;
      const normalized = {
        id,
        furgoId: item.furgoId,
        date: item.date,
        amount: Number(item.amount) || 0,
        updatedAt: item.updatedAt || '2026-01-01T00:00:00.000Z',
        ...(item._deleted ? { _deleted: true } : {}),
        ...(item._explicitZero ? { _explicitZero: true } : {})
      };
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, normalized);
      } else {
        const isExistingUneditedZero = existing.amount === 0 && !existing._deleted && !existing._explicitZero;
        const isIncomingUneditedZero = normalized.amount === 0 && !normalized._deleted && !normalized._explicitZero;
        if (isExistingUneditedZero && !isIncomingUneditedZero) {
          byId.set(id, normalized);
        } else if (!isExistingUneditedZero && isIncomingUneditedZero) {
          // Conservar siempre un importe real (> 0) frente a un registro en 0€ no editado explícitamente
        } else if (normalized.updatedAt > existing.updatedAt) {
          byId.set(id, normalized);
        } else if (normalized.updatedAt === existing.updatedAt && normalized.amount > existing.amount) {
          byId.set(id, normalized);
        }
      }
    });
  };
  processList(arrA);
  processList(arrB);
  return Array.from(byId.values()).sort((a, b) => a.date.localeCompare(b.date) || String(a.furgoId).localeCompare(String(b.furgoId)));
}

// Selector de flota activo para el Super Administrador ('admin' por defecto = Mis Rutas 150, 151, 168, Dormity)
let currentSuperAdminScope = 'admin';
export function getSuperAdminScope() {
  return currentSuperAdminScope || 'admin';
}
export function setSuperAdminScope(scope) {
  currentSuperAdminScope = scope || 'admin';
}

// Filtrar registros de Tarifa Fija para conservar únicamente los choferes que pertenecen al administrador indicado
function filterFixedLogsForAdmin(logs, adminId) {
  if (!Array.isArray(logs)) return [];
  if (adminId === 'all') return logs;
  let users = [];
  try {
    const raw = localStorage.getItem('delivery_users');
    if (raw) users = JSON.parse(raw) || [];
  } catch (e) {}
  if (!Array.isArray(users) || users.length === 0) return logs;
  const userMap = new Map();
  users.forEach(u => {
    if (u && u.id) userMap.set(u.id, u.createdBy || 'admin');
  });
  return logs.filter(item => {
    if (!item || !item.furgoId) return false;
    const owner = userMap.get(item.furgoId);
    if (!owner) return adminId === 'admin';
    return owner === adminId;
  });
}

function resolveEffectiveFixedRateScope(explicitAdminId) {
  if (explicitAdminId) return explicitAdminId;
  try {
    const savedUser = localStorage.getItem('delivery_session');
    if (savedUser && savedUser !== 'null') {
      const parsed = JSON.parse(savedUser);
      if (parsed && parsed.role === 'superadmin') {
        return getSuperAdminScope() || 'admin';
      }
    }
  } catch (e) {}
  return getActiveAdminId();
}

// Leer los registros crudos del administrador o vista activa (incluyendo tombstones _deleted)
export function getFixedRateLogsRaw(explicitAdminId) {
  const scope = resolveEffectiveFixedRateScope(explicitAdminId);
  let merged = [];
  try {
    if (scope === 'all') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('delivery_fixed_rate_logs_')) {
          const adm = k.replace('delivery_fixed_rate_logs_', '');
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              merged = mergeFixedRateLogsArrays(merged, filterFixedLogsForAdmin(parsed, adm));
            }
          }
        }
      }
      return merged;
    }
    const keysToCheck = [`delivery_fixed_rate_logs_${scope}`];
    if (scope === 'admin') keysToCheck.push('delivery_fixed_rate_logs');
    keysToCheck.forEach(k => {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          merged = mergeFixedRateLogsArrays(merged, parsed);
        }
      }
    });
  } catch (e) {}
  return filterFixedLogsForAdmin(merged, scope);
}

function persistFixedRateLogsLocal(logs, explicitAdminId) {
  const scope = resolveEffectiveFixedRateScope(explicitAdminId);
  if (scope === 'all') {
    let users = [];
    try { users = JSON.parse(localStorage.getItem('delivery_users') || '[]') || []; } catch (e) {}
    const adminIds = new Set(['admin']);
    users.forEach(u => {
      if (u && (u.role === 'admin' || u.role === 'superadmin')) adminIds.add(u.id);
      if (u && u.createdBy) adminIds.add(u.createdBy);
    });
    adminIds.forEach(adm => {
      const admLogs = filterFixedLogsForAdmin(Array.isArray(logs) ? logs : [], adm);
      const existingAdm = getFixedRateLogsRaw(adm);
      const mergedAdm = filterFixedLogsForAdmin(mergeFixedRateLogsArrays(existingAdm, admLogs), adm);
      const str = JSON.stringify(mergedAdm);
      try {
        safeStorageSet(`delivery_fixed_rate_logs_${adm}`, str);
        if (adm === 'admin') safeStorageSet('delivery_fixed_rate_logs', str);
      } catch (e) {}
    });
    return;
  }
  const cleanLogs = filterFixedLogsForAdmin(Array.isArray(logs) ? logs : [], scope);
  const str = JSON.stringify(cleanLogs);
  try {
    safeStorageSet(`delivery_fixed_rate_logs_${scope}`, str);
    if (scope === 'admin') {
      safeStorageSet('delivery_fixed_rate_logs', str);
    }
  } catch (e) {}
}

// Obtener el registro de pagos por Tarifa Fija activos del administrador o vista actual
export function getFixedRateLogs(explicitAdminId) {
  return getFixedRateLogsRaw(explicitAdminId).filter(item => item && !item._deleted);
}

// Guardar el registro de pagos por Tarifa Fija en la clave del administrador propietario de cada chofer
export async function saveFixedRateLogs(logs) {
  const scope = resolveEffectiveFixedRateScope();
  const targetAdmin = scope === 'all' ? getActiveAdminId() : scope;
  const incomingLogs = Array.isArray(logs) ? logs : [];
  let merged = filterFixedLogsForAdmin(mergeFixedRateLogsArrays(getFixedRateLogsRaw(targetAdmin), incomingLogs), targetAdmin);
  persistFixedRateLogsLocal(merged, targetAdmin);

  if (supabase) {
    isSaving++;
    try {
      const targetKeys = [`fixed_rate_logs_${targetAdmin}`];
      if (targetAdmin === 'admin') targetKeys.push('fixed_rate_logs');
      const { data: cloudRows } = await supabase
        .from('delivery_settings')
        .select('key, value')
        .in('key', targetKeys);

      if (Array.isArray(cloudRows)) {
        cloudRows.forEach(row => {
          if (row && row.value) {
            try {
              const parsed = JSON.parse(row.value);
              if (Array.isArray(parsed)) {
                merged = mergeFixedRateLogsArrays(merged, parsed);
              }
            } catch (e) {}
          }
        });
      }

      merged = filterFixedLogsForAdmin(merged, targetAdmin);
      persistFixedRateLogsLocal(merged, targetAdmin);
      const logsStr = JSON.stringify(merged);
      const upsertPayload = targetKeys.map(k => ({ key: k, value: logsStr }));

      const { error } = await supabase.from('delivery_settings').upsert(upsertPayload);
      if (error) {
        console.error('Error saving fixed rate logs to Supabase:', error);
        return { success: false, error, logs: getFixedRateLogs() };
      }
      await broadcastRealtimeEvent('fixed_rates_updated', { adminId: targetAdmin, logs: merged });
      notifySync();
    } finally {
      isSaving--;
    }
  }
  return { success: true, logs: getFixedRateLogs() };
}

// Obtener la lista de empleados configurados
export function getEmployeesList() {
  const adminId = getActiveAdminId();
  let empStr = localStorage.getItem(`delivery_employees_list_${adminId}`);
  if (!empStr) {
    empStr = localStorage.getItem('delivery_employees_list');
  }
  try {
    if (empStr) {
      return JSON.parse(empStr);
    }
    // Si no existe, migrar del antiguo helpersList
    const helpers = getHelpersList();
    const migrated = helpers.map((h, index) => ({
      id: `emp_${Date.now()}_${index}`,
      name: h.name,
      role: 'ayudante',
      dailyRate: h.dailyRate
    }));
    if (migrated.length > 0) {
      safeStorageSet(`delivery_employees_list_${adminId}`, JSON.stringify(migrated));
    }
    return migrated;
  } catch (e) {
    return [];
  }
}

// Guardar la lista de empleados configurados
export async function saveEmployeesList(employees) {
  const adminId = getActiveAdminId();
  const formatted = employees.map(item => ({
    id: item.id || `emp_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
    name: item.name.trim(),
    role: item.role || 'chofer',
    dailyRate: parseFloat(item.dailyRate) || 0,
    active: item.active === false ? false : true
  }));
  const empStr = JSON.stringify(formatted);
  safeStorageSet(`delivery_employees_list_${adminId}`, empStr);
  safeStorageSet('delivery_employees_list', empStr);
  if (supabase) {
    const { error } = await supabase.from('delivery_settings').upsert({
      key: `delivery_employees_list_${adminId}`,
      value: empStr
    });
    if (error) {
      console.error("Error saving employees list to Supabase:", error);
      return { success: false, error };
    }
  }
  return { success: true };
}

// Función auxiliar para verificar si un usuario tiene permiso para acceder a un módulo específico
export function hasPermission(user, moduleId) {
  if (!user) return false;
  if (user.role === 'superadmin') return true; // El Super Administrador siempre tiene acceso completo
  
  // Repartidores tienen acceso solo a sus funciones básicas
  if (user.role === 'repartidor') {
    return ['my_route', 'driver_map', 'profile'].includes(moduleId);
  }
  
  let pObj = user.permissions;
  if (pObj) {
    if (typeof pObj === 'string') {
      try {
        pObj = JSON.parse(pObj);
      } catch (e) {
        pObj = {};
      }
    }
    // Si el permiso está explícitamente configurado como false, se deniega.
    // Si no está configurado (undefined) o es true, se permite (compatibilidad con administradores existentes).
    return pObj[moduleId] !== false;
  }
  
  return true; // Acceso por defecto para administradores sin objeto de restricciones configurado
}

/**
 * Saves only the driver/helper/plate metadata for a single shift directly to localStorage
 * AND Supabase, bypassing the full shifts array save. This prevents any race condition
 * with the periodic sync cycle overwriting data.
 */
export async function saveDriverShiftMeta(shiftId, furgoId, date, customDriver, matricula, helper, helper2, kms, startKms, endKms, routeName) {
  // Normalizar siempre al ID canónico `${furgoId}_${date}` (evitando crear duplicados con `ticket_shift_...`)
  const canonicalShiftId = (furgoId && date) ? `${furgoId}_${date}` : String(shiftId).replace(/^ticket_shift_/, '');

  // 1. Update the specific shift in localStorage directly (marcado con _syncStatus='pending' mientras sube)
  let localShifts = [];
  try {
    localShifts = normalizeAndDeduplicateShifts(JSON.parse(localStorage.getItem('delivery_shifts')) || []);
  } catch (e) {}

  const idx = localShifts.findIndex(s => s.id === canonicalShiftId || (s.furgoId === furgoId && s.date === date));
  if (idx !== -1) {
    localShifts[idx] = {
      ...localShifts[idx],
      id: canonicalShiftId,
      ...(customDriver !== undefined ? { customDriver } : {}),
      ...(matricula !== undefined ? { matricula } : {}),
      ...(helper !== undefined ? { helper } : {}),
      ...(helper2 !== undefined ? { helper2 } : {}),
      ...(routeName !== undefined ? { routeName } : {}),
      ...(kms !== undefined ? { kms } : {}),
      ...(startKms !== undefined ? { startKms } : {}),
      ...(endKms !== undefined ? { endKms } : {}),
      _syncStatus: 'pending',
      _pendingType: localShifts[idx]._pendingType === 'reopen' ? 'reopen' : 'meta'
    };
  } else {
    localShifts.push({
      id: canonicalShiftId,
      furgoId,
      date,
      status: 'open',
      openedAt: new Date().toISOString(),
      closedAt: null,
      customDriver: customDriver !== undefined ? customDriver : '',
      matricula: matricula !== undefined ? matricula : '',
      helper: helper !== undefined ? helper : '',
      helper2: helper2 !== undefined ? helper2 : '',
      observations: '',
      routeName: routeName !== undefined ? routeName : '',
      createdBy: getCurrentActorLabel(),
      ...(kms !== undefined ? { kms } : {}),
      ...(startKms !== undefined ? { startKms } : {}),
      ...(endKms !== undefined ? { endKms } : {}),
      _syncStatus: 'pending',
      _pendingType: 'meta'
    });
  }
  bumpLocalWriteGeneration();
  safeStorageSet('delivery_shifts', JSON.stringify(localShifts));

  // 2. Save to Supabase directly (v335: NUNCA forzar 'closed' desde caché local; el status lo manda la nube)
  if (supabase) {
    isSaving++;
    try {
      const currentShift = localShifts.find(s => s.id === canonicalShiftId);
      const delShiftSet = getDeletedShiftIdsSet();
      const { data: existingShiftRow, error: existingShiftErr } = await supabase
        .from('delivery_shifts')
        .select('status, closed_at, opened_at, created_by')
        .eq('id', canonicalShiftId)
        .maybeSingle();

      if (existingShiftErr) {
        console.error('saveDriverShiftMeta: error reading remote shift status:', existingShiftErr);
        return localShifts;
      }

      // Si el turno ya NO existe en la nube y aquí figuraba cerrado (o borrado), NO resucitarlo
      if (!existingShiftRow && (currentShift?.status === 'closed' || delShiftSet.has(canonicalShiftId))) {
        const cleaned = localShifts.filter(s => s && s.id !== canonicalShiftId);
        safeStorageSet('delivery_shifts', JSON.stringify(cleaned));
        return cleaned;
      }

      const isClosed = existingShiftRow ? (existingShiftRow.status === 'closed') : false;
      const closedAt = isClosed ? (existingShiftRow?.closed_at || new Date().toISOString()) : null;
      const openedAt = existingShiftRow?.opened_at || currentShift?.openedAt || new Date().toISOString();
      const createdBy = existingShiftRow?.created_by || currentShift?.createdBy || getCurrentActorLabel();

      const { data: existingMeta } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', `shift_meta_${canonicalShiftId}`)
        .maybeSingle();

      let currentMeta = {};
      if (existingMeta?.value) {
        try { currentMeta = JSON.parse(existingMeta.value); } catch (e) {}
      }

      const newMeta = {
        ...currentMeta,
        ...(customDriver !== undefined ? { customDriver } : {}),
        ...(matricula !== undefined ? { matricula } : {}),
        ...(helper !== undefined ? { helper } : {}),
        ...(helper2 !== undefined ? { helper2 } : {}),
        ...(routeName !== undefined ? { routeName } : {}),
        ...(kms !== undefined ? { kms } : {}),
        ...(startKms !== undefined ? { startKms } : {}),
        ...(endKms !== undefined ? { endKms } : {}),
        ...(isClosed ? {} : { summary: null })
      };

      const { error: metaErr } = await supabase.from('delivery_settings').upsert([{
        key: `shift_meta_${canonicalShiftId}`,
        value: JSON.stringify(newMeta)
      }]);
      if (metaErr) console.error('saveDriverShiftMeta: error upserting shift meta:', metaErr);

      // Solo insertar en delivery_shifts si la fila aún NO existía (jamás tocar status de una fila existente)
      let shiftErr = null;
      if (!existingShiftRow) {
        await unregisterDeletedShiftIds([canonicalShiftId, `ticket_shift_${canonicalShiftId}`], true);
        const res = await supabase.from('delivery_shifts').upsert([{
          id: canonicalShiftId,
          furgo_id: furgoId,
          date,
          status: 'open',
          opened_at: openedAt,
          closed_at: null,
          created_by: createdBy
        }], { onConflict: 'id', ignoreDuplicates: true });
        shiftErr = res.error || null;
        if (shiftErr) console.error('saveDriverShiftMeta: error upserting new shift row:', shiftErr);
      }

      const fullSavedShift = {
        ...(currentShift || {}),
        ...newMeta,
        id: canonicalShiftId,
        furgoId,
        date,
        status: isClosed ? 'closed' : 'open',
        openedAt,
        closedAt,
        createdBy
      };
      delete fullSavedShift._syncStatus;
      delete fullSavedShift._pendingType;

      if (!shiftErr && !metaErr) {
        try {
          const latestLocal = normalizeAndDeduplicateShifts(JSON.parse(localStorage.getItem('delivery_shifts')) || []);
          const cleaned = latestLocal.map(s => (s && s.id === canonicalShiftId ? fullSavedShift : s));
          localShifts = cleaned;
          safeStorageSet('delivery_shifts', JSON.stringify(cleaned));
        } catch (_) {}
      }

      await broadcastRealtimeEvent('shifts_updated', {
        timestamp: Date.now(),
        shiftIds: [canonicalShiftId],
        shifts: [fullSavedShift]
      });
      notifySync();
    } catch (e) {
      console.error('saveDriverShiftMeta: unexpected error:', e);
    } finally {
      releaseSavingLock();
    }
  }

  return localShifts;
}

// ==========================================
// MÓDULO DE CONTROL DE FLOTA (NATIVO & AISLADO)
// ==========================================

export function getFleetVehicles() {
  const adminId = getActiveAdminId();
  const data = localStorage.getItem(`delivery_fleet_vehicles_${adminId}`);
  try {
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

export async function saveFleetVehicles(vehicles, options = {}) {
  const adminId = getActiveAdminId();
  let finalVehicles = Array.isArray(vehicles) ? [...vehicles] : [];
  safeStorageSet(`delivery_fleet_vehicles_${adminId}`, JSON.stringify(finalVehicles));
  safeStorageSet('delivery_fleet_vehicles', JSON.stringify(finalVehicles));
  if (supabase) {
    isSaving++;
    try {
      if (!options.replaceAll) {
        const { data: cloudRow } = await supabase
          .from('delivery_settings')
          .select('value')
          .eq('key', `fleet_vehicles_${adminId}`)
          .maybeSingle();
        if (cloudRow?.value) {
          try {
            const cloudVehicles = JSON.parse(cloudRow.value);
            if (Array.isArray(cloudVehicles)) {
              const byPlate = new Map();
              cloudVehicles.forEach(v => { if (v && v.plate) byPlate.set(v.plate, v); });
              finalVehicles.forEach(v => {
                if (!v || !v.plate) return;
                const prev = byPlate.get(v.plate);
                if (!prev) {
                  byPlate.set(v.plate, v);
                } else {
                  const maxKm = Math.max(Number(prev.currentKm) || 0, Number(v.currentKm) || 0);
                  byPlate.set(v.plate, { ...prev, ...v, currentKm: maxKm > 0 ? String(maxKm) : (v.currentKm || prev.currentKm || '') });
                }
              });
              finalVehicles = Array.from(byPlate.values());
            }
          } catch (_) {}
        }
      }
      const valStr = JSON.stringify(finalVehicles);
      safeStorageSet(`delivery_fleet_vehicles_${adminId}`, valStr);
      safeStorageSet('delivery_fleet_vehicles', valStr);
      const { error } = await supabase.from('delivery_settings').upsert({
        key: `fleet_vehicles_${adminId}`,
        value: valStr
      });
      if (error) {
        console.error("Error saving fleet vehicles to Supabase:", error);
        return { success: false, error };
      }
      notifySync();
    } finally {
      isSaving = Math.max(0, isSaving - 1);
    }
  }
  return { success: true, vehicles: finalVehicles };
}

export function getFleetFuelLogs() {
  const adminId = getActiveAdminId();
  const data = localStorage.getItem(`delivery_fleet_fuel_logs_${adminId}`);
  try {
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

export async function saveFleetFuelLogs(logs, options = {}) {
  const adminId = getActiveAdminId();
  let finalLogs = Array.isArray(logs) ? [...logs] : [];
  safeStorageSet(`delivery_fleet_fuel_logs_${adminId}`, JSON.stringify(finalLogs));
  safeStorageSet('delivery_fleet_fuel_logs', JSON.stringify(finalLogs));
  if (supabase) {
    isSaving++;
    try {
      if (!options.replaceAll) {
        const { data: cloudRow } = await supabase
          .from('delivery_settings')
          .select('value')
          .eq('key', `fleet_fuel_logs_${adminId}`)
          .maybeSingle();
        if (cloudRow?.value) {
          try {
            const cloudLogs = JSON.parse(cloudRow.value);
            if (Array.isArray(cloudLogs)) {
              const byId = new Map();
              cloudLogs.forEach(l => { if (l && l.id) byId.set(String(l.id), l); });
              finalLogs.forEach(l => { if (l && l.id) byId.set(String(l.id), { ...(byId.get(String(l.id)) || {}), ...l }); });
              finalLogs = Array.from(byId.values()).sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
            }
          } catch (_) {}
        }
      }
      const valStr = JSON.stringify(finalLogs);
      safeStorageSet(`delivery_fleet_fuel_logs_${adminId}`, valStr);
      safeStorageSet('delivery_fleet_fuel_logs', valStr);
      const { error } = await supabase.from('delivery_settings').upsert({
        key: `fleet_fuel_logs_${adminId}`,
        value: valStr
      });
      if (error) {
        console.error("Error saving fleet fuel logs to Supabase:", error);
        return { success: false, error };
      }
      notifySync();
    } finally {
      isSaving = Math.max(0, isSaving - 1);
    }
  }
  return { success: true, logs: finalLogs };
}

export function getFleetMaintenanceLogs() {
  const adminId = getActiveAdminId();
  const data = localStorage.getItem(`delivery_fleet_maintenance_logs_${adminId}`);
  try {
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

export async function saveFleetMaintenanceLogs(logs, options = {}) {
  const adminId = getActiveAdminId();
  let finalLogs = Array.isArray(logs) ? [...logs] : [];
  safeStorageSet(`delivery_fleet_maintenance_logs_${adminId}`, JSON.stringify(finalLogs));
  safeStorageSet('delivery_fleet_maintenance_logs', JSON.stringify(finalLogs)); // fallback local
  if (supabase) {
    isSaving++;
    try {
      if (!options.replaceAll) {
        const { data: cloudRow } = await supabase
          .from('delivery_settings')
          .select('value')
          .eq('key', `fleet_maintenance_logs_${adminId}`)
          .maybeSingle();
        if (cloudRow?.value) {
          try {
            const cloudLogs = JSON.parse(cloudRow.value);
            if (Array.isArray(cloudLogs)) {
              const byId = new Map();
              cloudLogs.forEach(l => { if (l && l.id) byId.set(String(l.id), l); });
              finalLogs.forEach(l => { if (l && l.id) byId.set(String(l.id), { ...(byId.get(String(l.id)) || {}), ...l }); });
              finalLogs = Array.from(byId.values()).sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
            }
          } catch (_) {}
        }
      }
      const valStr = JSON.stringify(finalLogs);
      safeStorageSet(`delivery_fleet_maintenance_logs_${adminId}`, valStr);
      safeStorageSet('delivery_fleet_maintenance_logs', valStr);
      const { error } = await supabase.from('delivery_settings').upsert({
        key: `fleet_maintenance_logs_${adminId}`,
        value: valStr
      });
      if (error) {
        console.error("Error saving fleet maintenance logs to Supabase:", error);
        return { success: false, error };
      }
      notifySync();
    } finally {
      isSaving = Math.max(0, isSaving - 1);
    }
  }
  return { success: true, logs: finalLogs };
}

export function getFleetDailyLogs() {
  const adminId = getActiveAdminId();
  const data = localStorage.getItem(`delivery_fleet_daily_logs_${adminId}`);
  try {
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

export async function saveFleetDailyLogs(logs, options = {}) {
  const adminId = getActiveAdminId();
  let finalLogs = Array.isArray(logs) ? [...logs] : [];
  safeStorageSet(`delivery_fleet_daily_logs_${adminId}`, JSON.stringify(finalLogs));
  safeStorageSet('delivery_fleet_daily_logs', JSON.stringify(finalLogs));
  if (supabase) {
    isSaving++;
    try {
      if (!options.replaceAll) {
        const { data: cloudRow } = await supabase
          .from('delivery_settings')
          .select('value')
          .eq('key', `fleet_daily_logs_${adminId}`)
          .maybeSingle();
        if (cloudRow?.value) {
          try {
            const cloudLogs = JSON.parse(cloudRow.value);
            if (Array.isArray(cloudLogs)) {
              const merged = [...cloudLogs];
              finalLogs.forEach(item => {
                if (!item) return;
                const existingIdx = merged.findIndex(c =>
                  c && (String(c.id) === String(item.id) || (c.date === item.date && c.plate === item.plate))
                );
                if (existingIdx !== -1) {
                  // Si ambos son del mismo día y matrícula, gana el que viene en item si es más reciente o editado
                  const prev = merged[existingIdx];
                  const isNewerOrHigher = Number(item.kmEnd || 0) >= Number(prev.kmEnd || 0) || String(item.id) === String(prev.id);
                  if (isNewerOrHigher) {
                    merged[existingIdx] = { ...prev, ...item };
                  }
                } else {
                  merged.push(item);
                }
              });
              finalLogs = merged.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
            }
          } catch (_) {}
        }
      }
      const valStr = JSON.stringify(finalLogs);
      safeStorageSet(`delivery_fleet_daily_logs_${adminId}`, valStr);
      safeStorageSet('delivery_fleet_daily_logs', valStr);
      const { error } = await supabase.from('delivery_settings').upsert({
        key: `fleet_daily_logs_${adminId}`,
        value: valStr
      });
      if (error) {
        console.error("Error saving fleet daily logs to Supabase:", error);
        return { success: false, error };
      }
      notifySync();
    } finally {
      isSaving = Math.max(0, isSaving - 1);
    }
  }
  return { success: true, logs: finalLogs };
}

// ==========================================
// SINCRONIZACIÓN CON PRIMEDRIVECAR (FLEETOPS)
// ==========================================

function generateUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

export function getPrimeDriveCarSyncSettings() {
  const adminId = getActiveAdminId();
  const data = localStorage.getItem(`delivery_primedrivecar_sync_settings_${adminId}`);
  try {
    return data ? JSON.parse(data) : { autoSync: false, userId: '' };
  } catch (e) {
    return { autoSync: false, userId: '' };
  }
}

export async function resolvePrimeDriveCarSyncSettings() {
  const adminId = getActiveAdminId();
  const localRaw = localStorage.getItem(`delivery_primedrivecar_sync_settings_${adminId}`);
  if (localRaw) {
    try {
      const parsed = JSON.parse(localRaw);
      if (parsed && typeof parsed.autoSync === 'boolean') return parsed;
    } catch (e) {}
  }
  if (supabase) {
    try {
      const { data } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', `primedrivecar_sync_settings_${adminId}`)
        .maybeSingle();
      if (data && data.value) {
        safeStorageSet(`delivery_primedrivecar_sync_settings_${adminId}`, data.value);
        return JSON.parse(data.value);
      }
    } catch (e) {}
  }
  return getPrimeDriveCarSyncSettings();
}

export async function savePrimeDriveCarSyncSettings(settings) {
  const adminId = getActiveAdminId();
  const valStr = JSON.stringify(settings);
  safeStorageSet(`delivery_primedrivecar_sync_settings_${adminId}`, valStr);
  if (supabase) {
    try {
      await supabase.from('delivery_settings').upsert({
        key: `primedrivecar_sync_settings_${adminId}`,
        value: valStr
      });
      notifySync();
    } catch (e) {
      console.error('Error guardando ajustes de sincronización PrimeDriveCar en Supabase:', e);
    }
  }
}

export async function syncVehicleOdometerToFleetops(plate, newKm) {
  if (!plate || newKm === undefined || newKm === null || newKm === '') return { success: false };
  if (!fleetopsUrl || !fleetopsKey) {
    await loadFleetopsCredentialsFromSettings();
  }
  if (!fleetopsUrl || !fleetopsKey) return { success: false, error: 'La conexión con PrimeDriveCar no está configurada.' };
  try {
    const fVehicles = await fleetopsClient.select('vehicles', 'select=id,plate,current_km');
    const normPlate = String(plate).replace(/\s+/g, '').toUpperCase();
    const matchVeh = (fVehicles || []).find(v => v.plate.replace(/\s+/g, '').toUpperCase() === normPlate);
    if (!matchVeh) return { success: false, error: `Vehículo ${plate} no encontrado en PrimeDriveCar.` };
    await fleetopsClient.update('vehicles', matchVeh.id, { current_km: Number(newKm) });
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Cola secuencial por clave para evitar envíos duplicados en paralelo a PrimeDriveCar (doble clic / 200ms)
const fleetopsInFlightLocks = new Map();
async function runWithFleetopsLock(lockKey, fn) {
  const prev = fleetopsInFlightLocks.get(lockKey) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const chained = prev.catch(() => {}).then(() => current);
  fleetopsInFlightLocks.set(lockKey, chained);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (fleetopsInFlightLocks.get(lockKey) === chained) {
      fleetopsInFlightLocks.delete(lockKey);
    }
  }
}

// Sincroniza un único repostaje a PrimeDriveCar
export async function syncSingleFuelLogToFleetops(log) {
  const normPlateKey = String(log?.plate || '').replace(/\s+/g, '').toUpperCase();
  const dateKey = String(log?.date || '').slice(0, 10);
  const litersKey = Number(log?.liters || 0).toFixed(2);
  return runWithFleetopsLock(`fuel|${normPlateKey}|${dateKey}|${litersKey}`, async () => {
    if (!fleetopsUrl || !fleetopsKey) {
      await loadFleetopsCredentialsFromSettings();
    }
    if (!fleetopsUrl || !fleetopsKey) return { success: false, error: 'La conexión con PrimeDriveCar no está configurada.' };

    try {
      const fVehicles = await fleetopsClient.select('vehicles', 'select=id,plate,current_km');
      const normPlate = String(log.plate || '').replace(/\s+/g, '').toUpperCase();
      const matchVeh = fVehicles.find(v => v.plate.replace(/\s+/g, '').toUpperCase() === normPlate);
      if (!matchVeh) return { success: false, error: `Vehículo con matrícula ${log.plate} no encontrado en PrimeDriveCar.` };

      const drivers = await fleetopsClient.select('drivers', 'select=id,name');
      let driverId = null;
      if (log.driver && drivers) {
        const normText = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const normDriver = normText(log.driver);
        const matchDriver = drivers.find(d => normDriver.includes(normText(d.name)) || normText(d.name).includes(normDriver));
        if (matchDriver) driverId = matchDriver.id;
      }

      const syncSettings = await resolvePrimeDriveCarSyncSettings();
      let defaultUserId = syncSettings.userId;
      if (!defaultUserId) {
        const users = await fleetopsClient.select('users', 'select=id');
        defaultUserId = users && users.length > 0 ? users[0].id : null;
      }
      if (!defaultUserId) return { success: false, error: 'No se encontraron usuarios en PrimeDriveCar para atribuir el registro.' };

      // Buscar primero el odómetro exacto registrado ese mismo día para esa matrícula
      let kmAtRefuel = 0;
      const dailyLogs = getFleetDailyLogs() || [];
      const exactDayLog = dailyLogs.find(d => d && String(d.plate || '').replace(/\s+/g, '').toUpperCase() === normPlate && d.date === log.date && Number(d.kmEnd) > 0);
      if (exactDayLog) {
        kmAtRefuel = Number(exactDayLog.kmEnd);
      } else {
        kmAtRefuel = matchVeh.current_km || 0;
        const deliveryVehs = getFleetVehicles();
        const localVeh = deliveryVehs.find(v => v.plate.replace(/\s+/g, '').toUpperCase() === normPlate);
        if (localVeh && localVeh.currentKm) {
          kmAtRefuel = Number(localVeh.currentKm) || kmAtRefuel;
        }
      }

      // Verificar duplicado
      const logDateStr = String(log.date || '').slice(0, 10);
      const startOfDay = new Date(logDateStr + 'T00:00:00.000Z').toISOString();
      const endOfDay = new Date(logDateStr + 'T23:59:59.999Z').toISOString();

      const existingFuel = await fleetopsClient.select(
        'fuel_logs',
        `select=id&vehicle_id=eq.${matchVeh.id}&liters=eq.${log.liters}&date=gte.${startOfDay}&date=lte.${endOfDay}`
      );

      if (existingFuel && existingFuel.length > 0) {
        // Marcar localmente como sincronizado
        log.synced_fleetops = true;
        const localFuel = getFleetFuelLogs();
        const idx = localFuel.findIndex(l => l.id === log.id);
        if (idx !== -1) {
          localFuel[idx].synced_fleetops = true;
          await saveFleetFuelLogs(localFuel);
        }
        return { success: true, message: 'El registro de combustible ya existe en PrimeDriveCar.' };
      }

      await fleetopsClient.insert('fuel_logs', {
        id: generateUUID(),
        vehicle_id: matchVeh.id,
        driver_id: driverId,
        user_id: defaultUserId,
        date: logDateStr + 'T00:00:00',
        liters: Number(log.liters),
        cost_per_liter: Number(log.costPerLiter),
        total_cost: Number(log.totalCost),
        km_at_refuel: kmAtRefuel,
        fuel_type: 'diesel',
        gas_station: log.gasStation || 'Desconocido',
        notes: log.notes || 'Sincronizado automáticamente desde mydeliveryteam'
      });

      // Marcar localmente como sincronizado
      log.synced_fleetops = true;
      const localFuel = getFleetFuelLogs();
      const idx = localFuel.findIndex(l => l.id === log.id);
      if (idx !== -1) {
        localFuel[idx].synced_fleetops = true;
        await saveFleetFuelLogs(localFuel);
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

// Sincroniza un único diario de km a PrimeDriveCar (protegido contra envíos concurrentes en ms)
export async function syncSingleDailyLogToFleetops(log) {
  const normPlateKey = String(log?.plate || '').replace(/\s+/g, '').toUpperCase();
  const dateKey = String(log?.date || '').slice(0, 10);
  return runWithFleetopsLock(`daily|${normPlateKey}|${dateKey}`, async () => {
    if (!fleetopsUrl || !fleetopsKey) {
      await loadFleetopsCredentialsFromSettings();
    }
    if (!fleetopsUrl || !fleetopsKey) return { success: false, error: 'La conexión con PrimeDriveCar no está configurada.' };

    try {
      const fVehicles = await fleetopsClient.select('vehicles', 'select=id,plate,current_km');
      const normPlate = String(log.plate || '').replace(/\s+/g, '').toUpperCase();
      const matchVeh = fVehicles.find(v => v.plate.replace(/\s+/g, '').toUpperCase() === normPlate);
      if (!matchVeh) return { success: false, error: `Vehículo con matrícula ${log.plate} no encontrado en PrimeDriveCar.` };

      const logDateStr = String(log.date || '').slice(0, 10);
      const startOfDay = new Date(logDateStr + 'T00:00:00.000Z').toISOString();
      const endOfDay = new Date(logDateStr + 'T23:59:59.999Z').toISOString();

      const existingDaily = await fleetopsClient.select(
        'daily_logs',
        `select=id,km_start,km_end&vehicle_id=eq.${matchVeh.id}&date=gte.${startOfDay}&date=lte.${endOfDay}`
      );

      if (existingDaily && existingDaily.length > 0) {
        // Si se editaron los kilómetros del turno/diario, actualizar también el registro en PrimeDriveCar
        await fleetopsClient.update('daily_logs', existingDaily[0].id, {
          km_start: Number(log.kmStart),
          km_end: Number(log.kmEnd),
          km_traveled: Number(log.kmTraveled),
          ...(log.kmL ? { km_l: Number(log.kmL) } : {}),
          ...(log.notes ? { notes: log.notes } : {})
        });
        if (log.kmEnd && Number(log.kmEnd) > matchVeh.current_km) {
          await fleetopsClient.update('vehicles', matchVeh.id, { current_km: Number(log.kmEnd) });
        }
        // Marcar localmente como sincronizado
        log.synced_fleetops = true;
        const localDaily = getFleetDailyLogs();
        const idx = localDaily.findIndex(l => l.id === log.id);
        if (idx !== -1) {
          localDaily[idx].synced_fleetops = true;
          await saveFleetDailyLogs(localDaily);
        }
        return { success: true, message: 'El registro diario fue actualizado en PrimeDriveCar.' };
      }

      await fleetopsClient.insert('daily_logs', {
        id: generateUUID(),
        vehicle_id: matchVeh.id,
        date: logDateStr + 'T00:00:00',
        km_start: Number(log.kmStart),
        km_end: Number(log.kmEnd),
        km_traveled: Number(log.kmTraveled),
        km_l: log.kmL ? Number(log.kmL) : 10.0,
        notes: log.notes || 'Sincronizado automáticamente desde mydeliveryteam'
      });

      if (log.kmEnd && Number(log.kmEnd) > matchVeh.current_km) {
        await fleetopsClient.update('vehicles', matchVeh.id, { current_km: Number(log.kmEnd) });
      }

      // Marcar localmente como sincronizado
      log.synced_fleetops = true;
      const localDaily = getFleetDailyLogs();
      const idx = localDaily.findIndex(l => l.id === log.id);
      if (idx !== -1) {
        localDaily[idx].synced_fleetops = true;
        await saveFleetDailyLogs(localDaily);
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

// Sincroniza un único mantenimiento a PrimeDriveCar (inserta o actualiza, protegido contra concurrencia)
export async function syncSingleMaintenanceLogToFleetops(log) {
  const maintLockKey = `maint|${log?.id || `${String(log?.plate || '').replace(/\s+/g, '').toUpperCase()}_${String(log?.date || '').slice(0, 10)}`}`;
  return runWithFleetopsLock(maintLockKey, async () => {
    if (!fleetopsUrl || !fleetopsKey) {
      await loadFleetopsCredentialsFromSettings();
    }
    if (!fleetopsUrl || !fleetopsKey) return { success: false, error: 'La conexión con PrimeDriveCar no está configurada.' };

    try {
      const fVehicles = await fleetopsClient.select('vehicles', 'select=id,plate,current_km');
      const normPlate = String(log.plate || '').replace(/\s+/g, '').toUpperCase();
      const matchVeh = (fVehicles || []).find(v => v.plate.replace(/\s+/g, '').toUpperCase() === normPlate);
      if (!matchVeh) return { success: false, error: `Vehículo con matrícula ${log.plate} no encontrado en PrimeDriveCar.` };

      const syncSettings = await resolvePrimeDriveCarSyncSettings();
      let defaultUserId = syncSettings.userId;
      if (!defaultUserId) {
        const users = await fleetopsClient.select('users', 'select=id');
        defaultUserId = users && users.length > 0 ? users[0].id : null;
      }
      if (!defaultUserId) return { success: false, error: 'No se encontraron usuarios en PrimeDriveCar para atribuir el registro.' };

      // Resolver tipo de mantenimiento en PrimeDriveCar
      const maintTypes = await fleetopsClient.select('maintenance_types', 'select=id,name');
      const normStr = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const targetTypeNorm = normStr(log.type || 'Libre');
      let matchType = (maintTypes || []).find(t => normStr(t.name) === targetTypeNorm)
        || (maintTypes || []).find(t => targetTypeNorm.includes(normStr(t.name)) || normStr(t.name).includes(targetTypeNorm))
        || (maintTypes || []).find(t => normStr(t.name) === 'libre');
      let maintTypeId = matchType ? matchType.id : (maintTypes && maintTypes[0] ? maintTypes[0].id : null);

      const logDateStr = String(log.date || '').slice(0, 10);
      // Leer el pdcId más reciente en localStorage por si una llamada previa del mismo lock acaba de crearlo
      const latestLocalMaint = (getFleetMaintenanceLogs() || []).find(l => l.id === log.id);
      const pdcId = log.pdcId || latestLocalMaint?.pdcId || (String(log.id || '').startsWith('maint_') && String(log.id).length > 30 ? String(log.id).slice(6) : null);

      const payload = {
        vehicle_id: matchVeh.id,
        maintenance_type_id: maintTypeId,
        user_id: defaultUserId,
        date: logDateStr + 'T00:00:00',
        km_at_service: Number(log.kmAtService) || matchVeh.current_km || 0,
        cost: Number(log.cost) || 0,
        provider: log.provider || '',
        invoice_number: log.invoiceNumber || '',
        notes: log.notes || '',
        status: 'completed'
      };

      let savedPdcId = pdcId;
      if (pdcId) {
        const existing = await fleetopsClient.select('maintenance_logs', `select=id&id=eq.${pdcId}`);
        if (existing && existing.length > 0) {
          await fleetopsClient.update('maintenance_logs', pdcId, payload);
        } else {
          savedPdcId = generateUUID();
          await fleetopsClient.insert('maintenance_logs', { id: savedPdcId, ...payload });
        }
      } else {
        savedPdcId = generateUUID();
        await fleetopsClient.insert('maintenance_logs', { id: savedPdcId, ...payload });
      }

      if (log.kmAtService && Number(log.kmAtService) > matchVeh.current_km) {
        await fleetopsClient.update('vehicles', matchVeh.id, { current_km: Number(log.kmAtService) });
      }

      const localMaint = getFleetMaintenanceLogs();
      const idx = localMaint.findIndex(l => l.id === log.id);
      if (idx !== -1) {
        localMaint[idx] = { ...localMaint[idx], pdcId: savedPdcId, synced_fleetops: true };
        await saveFleetMaintenanceLogs(localMaint, { replaceAll: true });
      }

      return { success: true, pdcId: savedPdcId };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

export async function deleteMaintenanceLogFromFleetops(log) {
  if (!log) return { success: false };
  const pdcId = log.pdcId || (String(log.id || '').startsWith('maint_') && String(log.id).length > 30 ? String(log.id).slice(6) : null);
  if (!pdcId) return { success: true };
  if (!fleetopsUrl || !fleetopsKey) {
    await loadFleetopsCredentialsFromSettings();
  }
  if (!fleetopsUrl || !fleetopsKey) return { success: false };
  try {
    await fleetopsClient.delete('maintenance_logs', pdcId);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Sincroniza bidireccionalmente diarios de km, repostajes, mantenimientos y odómetros con PrimeDriveCar
export async function syncAllWithPrimeDriveCar(onProgress) {
  return runWithFleetopsLock('sync_all_primedrivecar', async () => {
    if (!fleetopsUrl || !fleetopsKey) {
      await loadFleetopsCredentialsFromSettings();
    }
    if (!fleetopsUrl || !fleetopsKey) {
      return { success: false, error: 'La conexión con PrimeDriveCar no está inicializada.' };
    }

    const logProgress = (msg) => {
      if (onProgress) onProgress(msg);
      console.log(msg);
    };

    try {
      logProgress('Iniciando sincronización bidireccional con PrimeDriveCar...');

    // 1. Obtener vehículos, tipos de mantenimiento y choferes
    logProgress('Obteniendo vehículos, choferes y catálogos de PrimeDriveCar...');
    const fVehicles = await fleetopsClient.select('vehicles', 'select=id,plate,current_km');
    const fMaintTypes = await fleetopsClient.select('maintenance_types', 'select=id,name');
    const drivers = await fleetopsClient.select('drivers', 'select=id,name');

    const vehicleMap = {};
    const vehById = {};
    (fVehicles || []).forEach(v => {
      vehicleMap[v.plate.replace(/\s+/g, '').toUpperCase()] = v;
      vehById[v.id] = v;
    });
    const typeById = Object.fromEntries((fMaintTypes || []).map(t => [t.id, t.name]));
    const driverNameMap = { 'RAFAEL': 'Rafael Maldonado', 'ANIBAL': 'Anibal Franco Galeano', 'MAURICIO': 'Mauricio Estupiñan' };
    const driverById = {};
    (drivers || []).forEach(d => {
      driverById[d.id] = driverNameMap[String(d.name || '').toUpperCase()] || d.name || '';
    });

    const syncSettings = await resolvePrimeDriveCarSyncSettings();
    let defaultUserId = syncSettings.userId;
    if (!defaultUserId) {
      const users = await fleetopsClient.select('users', 'select=id');
      defaultUserId = users && users.length > 0 ? users[0].id : null;
    }
    if (!defaultUserId) throw new Error('No hay usuarios configurados en PrimeDriveCar para atribuir registros.');

    // 2. Sincronizar Diarios de Kilómetros (Subida + Bajada)
    logProgress('Sincronizando diarios de kilómetros...');
    const localDailyLogs = getFleetDailyLogs() || [];
    const pendingDailyLogs = localDailyLogs.filter(log => !log.synced_fleetops);

    let dailySynced = 0;
    for (const log of pendingDailyLogs) {
      logProgress(`Subiendo diario km para ${log.plate} el ${log.date}...`);
      const res = await syncSingleDailyLogToFleetops(log);
      if (res.success) dailySynced++;
      else logProgress(`❌ Error diario km ${log.date}: ${res.error}`);
    }

    const pdcDailyAll = await fleetopsClient.select('daily_logs', 'select=*&order=date.desc');
    const currentDaily = getFleetDailyLogs() || [];
    const dailyKeySet = new Set(currentDaily.map(d => String(d.plate || '').replace(/\s+/g, '').toUpperCase() + '|' + d.date));
    let dailyPulled = 0;
    for (const d of (pdcDailyAll || [])) {
      const veh = vehById[d.vehicle_id];
      if (!veh) continue;
      const dateStr = String(d.date).slice(0, 10);
      const k = veh.plate.replace(/\s+/g, '').toUpperCase() + '|' + dateStr;
      if (dailyKeySet.has(k)) continue;
      currentDaily.push({
        id: `daily_${d.id}`,
        plate: veh.plate,
        date: dateStr,
        kmStart: Number(d.km_start) || 0,
        kmEnd: Number(d.km_end) || 0,
        kmTraveled: Number(d.km_traveled) || 0,
        kmL: d.km_l ? Number(d.km_l) : null,
        notes: d.notes || 'Sincronizado desde PrimeDriveCar',
        synced_fleetops: true
      });
      dailyKeySet.add(k);
      dailyPulled++;
    }
    if (dailyPulled > 0) {
      await saveFleetDailyLogs(currentDaily);
      logProgress(`📥 Importados ${dailyPulled} diarios de km desde PrimeDriveCar.`);
    }

    // 3. Sincronizar Repostajes (Subida + Bajada)
    logProgress('Sincronizando repostajes...');
    const localFuelLogs = getFleetFuelLogs() || [];
    const pendingFuelLogs = localFuelLogs.filter(log => !log.synced_fleetops);

    let fuelSynced = 0;
    for (const log of pendingFuelLogs) {
      logProgress(`Subiendo repostaje para ${log.plate} el ${log.date} (${log.liters}L)...`);
      const res = await syncSingleFuelLogToFleetops(log);
      if (res.success) fuelSynced++;
      else logProgress(`❌ Error repostaje ${log.date}: ${res.error}`);
    }

    const pdcFuelAll = await fleetopsClient.select('fuel_logs', 'select=*&order=date.desc');
    const currentFuel = getFleetFuelLogs() || [];
    const fuelKeySet = new Set(currentFuel.map(f => String(f.plate || '').replace(/\s+/g, '').toUpperCase() + '|' + f.date + '|' + Number(f.liters).toFixed(1)));
    let fuelPulled = 0;
    for (const f of (pdcFuelAll || [])) {
      const veh = vehById[f.vehicle_id];
      if (!veh) continue;
      const dateStr = String(f.date).slice(0, 10);
      const k = veh.plate.replace(/\s+/g, '').toUpperCase() + '|' + dateStr + '|' + Number(f.liters).toFixed(1);
      if (fuelKeySet.has(k)) continue;
      const isAdBlue = String(f.fuel_type || '').toLowerCase() === 'adblue';
      const baseNotes = (f.notes || '').trim();
      currentFuel.push({
        id: `fuel_${f.id}`,
        pdcId: f.id,
        plate: veh.plate,
        date: dateStr,
        driver: f.driver_id ? (driverById[f.driver_id] || '') : '',
        liters: Number(Number(f.liters).toFixed(2)),
        costPerLiter: Number(Number(f.cost_per_liter).toFixed(3)),
        totalCost: Number(Number(f.total_cost).toFixed(2)),
        fuelType: f.fuel_type || 'diesel',
        gasStation: (f.gas_station || '').trim(),
        notes: isAdBlue ? (baseNotes ? `[AdBlue] ${baseNotes}` : '[AdBlue] Sincronizado desde PrimeDriveCar') : (baseNotes || 'Sincronizado desde PrimeDriveCar'),
        synced_fleetops: true
      });
      fuelKeySet.add(k);
      fuelPulled++;
    }
    if (fuelPulled > 0) {
      await saveFleetFuelLogs(currentFuel);
      logProgress(`📥 Importados ${fuelPulled} repostajes desde PrimeDriveCar.`);
    }

    // 4. Sincronizar Mantenimientos (Subida + Bajada)
    logProgress('Sincronizando mantenimientos y taller...');
    const localMaintLogs = getFleetMaintenanceLogs() || [];
    const pendingMaintLogs = localMaintLogs.filter(log => !log.synced_fleetops);

    let maintSynced = 0;
    for (const log of pendingMaintLogs) {
      logProgress(`Subiendo mantenimiento para ${log.plate} el ${log.date}...`);
      const res = await syncSingleMaintenanceLogToFleetops(log);
      if (res.success) maintSynced++;
      else logProgress(`❌ Error mantenimiento ${log.date}: ${res.error}`);
    }

    const pdcMaintAll = await fleetopsClient.select('maintenance_logs', 'select=*&order=date.desc');
    const currentMaint = getFleetMaintenanceLogs() || [];
    const maintPdcIds = new Set(currentMaint.map(m => m.pdcId || String(m.id || '').replace(/^maint_/, '')));
    let maintPulled = 0;
    for (const m of (pdcMaintAll || [])) {
      if (maintPdcIds.has(m.id)) continue;
      const veh = vehById[m.vehicle_id];
      if (!veh) continue;
      currentMaint.push({
        id: `maint_${m.id}`,
        pdcId: m.id,
        plate: veh.plate,
        type: typeById[m.maintenance_type_id] || 'Revisión General / Mantenimiento',
        date: String(m.date).slice(0, 10),
        kmAtService: m.km_at_service ? Number(m.km_at_service) : 0,
        cost: Number(m.cost) || 0,
        provider: (m.provider || '').trim(),
        invoiceNumber: (m.invoice_number || '').trim(),
        notes: (m.notes || '').trim(),
        synced_fleetops: true
      });
      maintPdcIds.add(m.id);
      maintPulled++;
    }
    if (maintPulled > 0) {
      await saveFleetMaintenanceLogs(currentMaint);
      logProgress(`📥 Importados ${maintPulled} mantenimientos desde PrimeDriveCar.`);
    }

    // 5. Odómetros (Sincronizar máximo en ambos sentidos)
    logProgress('Unificando odómetros de los vehículos...');
    const localVehs = getFleetVehicles() || [];
    let vehUpdatedLocal = false;
    for (const plate in vehicleMap) {
      const fVeh = vehicleMap[plate];
      const vIdx = localVehs.findIndex(v => v.plate.replace(/\s+/g, '').toUpperCase() === plate);
      if (vIdx !== -1) {
        const localKm = Number(localVehs[vIdx].currentKm) || 0;
        const pdcKm = Number(fVeh.current_km) || 0;
        if (localKm > pdcKm) {
          await fleetopsClient.update('vehicles', fVeh.id, { current_km: localKm });
        } else if (pdcKm > localKm) {
          localVehs[vIdx] = { ...localVehs[vIdx], currentKm: String(pdcKm) };
          vehUpdatedLocal = true;
        }
      }
    }
    if (vehUpdatedLocal) {
      await saveFleetVehicles(localVehs);
    }

    logProgress('🎉 ¡Sincronización bidireccional finalizada con éxito!');
    return {
      success: true,
      dailySynced: dailySynced + dailyPulled,
      fuelSynced: fuelSynced + fuelPulled,
      maintSynced: maintSynced + maintPulled
    };

    } catch (err) {
      logProgress(`❌ Error general: ${err.message}`);
      return { success: false, error: err.message };
    }
  });
}

// Carga las credenciales de PrimeDriveCar desde la base de datos de reparto
export async function loadFleetopsCredentialsFromSettings() {
  if (!supabase) return null;
  try {
    const { data: urlData } = await supabase.from('delivery_settings').select('value').eq('key', 'fleetops_supabase_url').maybeSingle();
    const { data: keyData } = await supabase.from('delivery_settings').select('value').eq('key', 'fleetops_supabase_key').maybeSingle();
    const { data: appUrlData } = await supabase.from('delivery_settings').select('value').eq('key', 'fleetops_app_url').maybeSingle();
    
    if (urlData && urlData.value && keyData && keyData.value) {
      fleetopsUrl = urlData.value;
      fleetopsKey = keyData.value;
      if (appUrlData && appUrlData.value) {
        fleetopsAppUrl = appUrlData.value;
      }
      return { url: urlData.value, key: keyData.value, appUrl: fleetopsAppUrl };
    }
  } catch (e) {
    console.error("Error loading fleetops credentials from settings:", e);
  }
  return null;
}


// ===== CATÁLOGO PV/GV COMPARTIDO =====
// Carga el catálogo de artículos PV/GV desde Supabase (compartido entre todos los choferes)
export async function loadPvgvCatalog() {
  // Primero intentar desde Supabase
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('delivery_settings')
        .select('value')
        .eq('key', 'pvgv_catalog')
        .maybeSingle();
      if (!error && data && data.value) {
        const catalog = JSON.parse(data.value);
        // Actualizar también localStorage como caché local
        try { safeStorageSet('pvgv_catalog', data.value); } catch {}
        return catalog;
      }
    } catch (e) {
      console.warn('Error cargando catálogo PV/GV desde Supabase, usando localStorage:', e);
    }
  }
  // Fallback: localStorage
  try {
    return JSON.parse(localStorage.getItem('pvgv_catalog') || '[]');
  } catch {
    return [];
  }
}

// Guarda el catálogo de artículos PV/GV en Supabase (compartido entre todos los choferes)
export async function savePvgvCatalog(catalog) {
  const value = JSON.stringify(catalog);
  // Guardar siempre en localStorage como caché
  try { safeStorageSet('pvgv_catalog', value); } catch {}
  // Guardar en Supabase si está disponible
  if (supabase) {
    try {
      const { error } = await supabase
        .from('delivery_settings')
        .upsert({ key: 'pvgv_catalog', value });
      if (error) console.error('Error guardando catálogo PV/GV en Supabase:', error);
    } catch (e) {
      console.error('Error guardando catálogo PV/GV en Supabase:', e);
    }
  }
}

// ── NÓMINAS: subida a la nube con reintento ──────────────────────────────────
function getPayrollDirtyKeys() {
  try {
    const arr = JSON.parse(localStorage.getItem('delivery_payroll_dirty_keys') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function setPayrollDirtyKeys(arr) {
  try { safeStorageSet('delivery_payroll_dirty_keys', JSON.stringify(Array.from(new Set(arr)))); } catch {}
}
function markPayrollKeyDirty(key) {
  setPayrollDirtyKeys([...getPayrollDirtyKeys(), key]);
}
function markPayrollKeyClean(key) {
  setPayrollDirtyKeys(getPayrollDirtyKeys().filter(k => k !== key));
}

// Sube una clave de nómina a Supabase comprobando el error real. Si falla, queda marcada como
// pendiente y se reintenta en la siguiente sincronización.
async function uploadPayrollKey(key, val) {
  markPayrollKeyDirty(key);
  if (!supabase) return { success: false, error: 'Sin conexión a la nube' };
  try {
    const { error } = await supabase.from('delivery_settings').upsert({ key, value: val });
    if (error) {
      console.error('Error guardando nómina en Supabase:', error);
      return { success: false, error: error.message || String(error) };
    }
    markPayrollKeyClean(key);
    return { success: true };
  } catch (e) {
    console.error('Error guardando nómina en Supabase:', e);
    return { success: false, error: (e && e.message) || String(e) };
  }
}

async function retryPendingPayrollUploads() {
  if (!supabase) return;
  for (const key of getPayrollDirtyKeys()) {
    const val = localStorage.getItem(key);
    if (val === null) { markPayrollKeyClean(key); continue; }
    try {
      const { error } = await supabase.from('delivery_settings').upsert({ key, value: val });
      if (!error) markPayrollKeyClean(key);
    } catch (e) {}
  }
}

// ── NÓMINAS: Tarifa por día ───────────────────────────────────────────────────
export function getPayrollDayRates(arg1, arg2, arg3, arg4) {
  let employeeId, year, month;
  let adminId = getActiveAdminId();
  if (arg4 !== undefined) {
    adminId = arg1 || adminId;
    employeeId = arg2;
    year = arg3;
    month = arg4;
  } else {
    employeeId = arg1;
    year = arg2;
    month = arg3;
  }
  const monthStr = String(Number(month) + 1).padStart(2, '0');
  const key = 'payroll_day_rates_' + adminId + '_' + employeeId + '_' + year + '_' + monthStr;
  try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
}

export async function savePayrollDayRates(arg1, arg2, arg3, arg4, arg5) {
  let employeeId, year, month, rates;
  let adminId = getActiveAdminId();
  if (arg5 !== undefined) {
    adminId = arg1 || adminId;
    employeeId = arg2;
    year = arg3;
    month = arg4;
    rates = arg5;
  } else {
    employeeId = arg1;
    year = arg2;
    month = arg3;
    rates = arg4;
  }
  const monthStr = String(Number(month) + 1).padStart(2, '0');
  const key = 'payroll_day_rates_' + adminId + '_' + employeeId + '_' + year + '_' + monthStr;
  const val = JSON.stringify(rates || {});
  safeStorageSet(key, val);
  return await uploadPayrollKey(key, val);
}

// ── NÓMINAS: Adelantos por mes ────────────────────────────────────────────────
export function getPayrollAdvances(arg1, arg2, arg3, arg4) {
  let employeeId, year, month;
  let adminId = getActiveAdminId();
  if (arg4 !== undefined) {
    adminId = arg1 || adminId;
    employeeId = arg2;
    year = arg3;
    month = arg4;
  } else {
    employeeId = arg1;
    year = arg2;
    month = arg3;
  }
  const monthStr = String(Number(month) + 1).padStart(2, '0');
  const key = 'payroll_advances_' + adminId + '_' + employeeId + '_' + year + '_' + monthStr;
  const val = localStorage.getItem(key);
  return val ? parseFloat(val) : 0;
}

export async function savePayrollAdvances(arg1, arg2, arg3, arg4, arg5) {
  let employeeId, year, month, amount;
  let adminId = getActiveAdminId();
  if (arg5 !== undefined) {
    adminId = arg1 || adminId;
    employeeId = arg2;
    year = arg3;
    month = arg4;
    amount = arg5;
  } else {
    employeeId = arg1;
    year = arg2;
    month = arg3;
    amount = arg4;
  }
  const monthStr = String(Number(month) + 1).padStart(2, '0');
  const key = 'payroll_advances_' + adminId + '_' + employeeId + '_' + year + '_' + monthStr;
  const val = String(amount || 0);
  safeStorageSet(key, val);
  return await uploadPayrollKey(key, val);
}
