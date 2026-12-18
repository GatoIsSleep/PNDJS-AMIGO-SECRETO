// Worker del Amigo Secreto PNDJS.
// Recibe el token de Discord de quien inicia sesión, comprueba con Discord quién es de verdad,
// y le sortea (una sola vez) a quién le regala. Los sorteos se guardan en D1, así nadie se repite.

const SITE = 'https://gatoissleep.github.io';
const ALLOWED = new Set([SITE, 'http://127.0.0.1:8765', 'http://localhost:8765']);
const MIEMBROS_URL = 'https://pndjs-leaderboard.pndjsamigazos.workers.dev/miembros';
const RESPALDO_URL = `${SITE}/pndjs-amigazos/data/members.json`;

// Los participantes: id de Discord -> nombre corto
const PERSONAS = {
  '1083180817095856250': 'Kamedui',
  '889998412806750248': 'Jesús',
  '772582482628968459': 'Cris',
  '498944762917945344': 'Yoti',
  '722566705766989847': 'Andy',
  '692424565707636771': 'Lu',
  '717365169629560843': 'Danmo',
  '1383614689065566258': 'Lia',
  '1245218932890140726': 'Mavie',
  '795129671871889459': 'Sonia',
  '469300415511396352': 'Fuzz',
};
const IDS = Object.keys(PERSONAS);

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED.has(origin) ? origin : SITE,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function avatarPorDefecto(id) {
  const n = Number((BigInt(id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${n}.png`;
}

// Fotos de perfil actuales (las lee el worker de pndjs-amigazos desde Discord)
async function fotos(env) {
  const fuentes = [
    () => env.MIEMBROS.fetch(MIEMBROS_URL),
    () => fetch(RESPALDO_URL, { cf: { cacheTtl: 60, cacheEverything: true } }),
  ];
  for (const pedir of fuentes) {
    try {
      const r = await pedir();
      if (!r.ok) continue;
      const { members } = await r.json();
      return Object.fromEntries(members.map((m) => [m.id, m]));
    } catch {}
  }
  return {};
}

async function persona(id, mapa) {
  const m = mapa[id];
  return {
    id,
    nombre: PERSONAS[id],
    discord: m?.name || null,
    usuario: m?.username || null,
    avatar: m?.avatar || avatarPorDefecto(id),
  };
}

function azar(lista) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return lista[a[0] % lista.length];
}

// Elige a quién le toca a `yo` sin dejar a nadie atascado al final
// (el último no puede quedarse solo consigo mismo).
function elegir(yo, filas) {
  const recibidos = new Set(filas.map((f) => f.receiver));
  const sortearon = new Set(filas.map((f) => f.giver));
  const libres = IDS.filter((id) => !recibidos.has(id));
  const faltan = IDS.filter((id) => !sortearon.has(id) && id !== yo);

  const buenos = libres.filter((c) => {
    if (c === yo) return false;
    const resto = libres.filter((x) => x !== c);
    return !(faltan.length === 1 && resto.length === 1 && faltan[0] === resto[0]);
  });
  if (buenos.length) return { receiver: azar(buenos), repetido: false };
  // No debería pasar nunca, pero si pasa: se repite uno nomás
  return { receiver: azar(IDS.filter((x) => x !== yo)), repetido: true };
}

async function quienSoy(token) {
  const r = await fetch('https://discord.com/api/v10/users/@me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  return r.json();
}

async function sortear(env, yo) {
  const ya = await env.DB.prepare('SELECT receiver FROM asignaciones WHERE giver = ?').bind(yo).first();
  if (ya) return { receiver: ya.receiver, nuevo: false };

  for (let intento = 0; intento < 8; intento++) {
    const { results } = await env.DB.prepare('SELECT giver, receiver FROM asignaciones').all();
    const mio = results.find((f) => f.giver === yo);
    if (mio) return { receiver: mio.receiver, nuevo: false };

    const { receiver, repetido } = elegir(yo, results);
    // Se guarda solo si nadie más se llevó a esa persona en el mismo instante
    const sql = repetido
      ? 'INSERT OR IGNORE INTO asignaciones (giver, receiver, t) VALUES (?1, ?2, ?3)'
      : `INSERT OR IGNORE INTO asignaciones (giver, receiver, t)
         SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM asignaciones WHERE receiver = ?2)`;
    const res = await env.DB.prepare(sql).bind(yo, receiver, Date.now()).run();
    if (res.meta.changes === 1) return { receiver, nuevo: true };
  }
  throw new Error('No se pudo sortear, intenta de nuevo');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const h = cors(request.headers.get('Origin') || '');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

    try {
      if (url.pathname === '/participantes' && request.method === 'GET') {
        const mapa = await fotos(env);
        const lista = await Promise.all(IDS.map((id) => persona(id, mapa)));
        const { results } = await env.DB.prepare('SELECT giver FROM asignaciones').all();
        const ya = new Set(results.map((r) => r.giver));
        return json({ participantes: lista.map((p) => ({ ...p, sorteo: ya.has(p.id) })) }, 200, h);
      }

      if (url.pathname === '/sorteo' && request.method === 'POST') {
        const { token } = await request.json().catch(() => ({}));
        if (!token || typeof token !== 'string') return json({ error: 'Falta iniciar sesión' }, 400, h);
        const yo = await quienSoy(token);
        if (!yo) return json({ error: 'La sesión de Discord no es válida o expiró. Vuelve a entrar.' }, 401, h);
        if (!PERSONAS[yo.id]) {
          return json({ error: `@${yo.username} no está en la lista del Amigo Secreto.` }, 403, h);
        }
        const { receiver, nuevo } = await sortear(env, yo.id);
        const mapa = await fotos(env);
        return json({ yo: await persona(yo.id, mapa), amigo: await persona(receiver, mapa), nuevo }, 200, h);
      }

      return json({ error: 'No encontrado' }, 404, h);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500, h);
    }
  },
};
