// Netlify Function v2 — demoras del puente San Roque González vía puenty.com.ar.
// puenty.com.ar responde su API sin cabecera Access-Control-Allow-Origin, así que
// el navegador no puede leerla: esta función la consulta desde el servidor y
// devuelve un resumen compacto para la pestaña Discurso.
// La función se sirve en /.netlify/functions/puente y netlify.toml la publica como
// /api/puente. Sin `config.path` a propósito (el dueño de /api/* es netlify.toml).

const PUENTY_BASE = 'https://puenty.com.ar';
const CRUCE = 'san-roque-gonzalez';
const TIEMPO_LIMITE_MS = 8000;

// Cada lado del puente tal como lo nombra la app. El slug es el de puenty.
const RUTAS = {
  PE: { slug: 'san-roque-gonzalez-ar-py', nombre: 'Posadas → Encarnación' },
  EP: { slug: 'san-roque-gonzalez-py-ar', nombre: 'Encarnación → Posadas' }
};

// Etiquetas que usa puenty para los rangos de espera.
const CATEGORIAS = {
  less_10: 'Menos de 10 min',
  '10_30': '10 a 30 min',
  '30_60': '30 a 60 min',
  '60_120': '1 a 2 horas',
  more_120: 'Más de 2 horas'
};

// Tope de cada rango: si puenty dice "30 a 60 min" el dato que usamos es 60.
// more_120 no tiene techo; tomamos 2 horas como piso conservador.
const TOPES = {
  less_10: 10,
  '10_30': 30,
  '30_60': 60,
  '60_120': 120,
  more_120: 120
};

const TZ = 'America/Argentina/Buenos_Aires';
const FECHA_LOCAL = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
});
const HORA_LOCAL = new Intl.DateTimeFormat('es-AR', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, OPTIONS'
  };
}

function json(data, status, cache) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() };
  if (cache) headers['Cache-Control'] = cache;
  return new Response(JSON.stringify(data), { status, headers });
}

async function consultarPuenty(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIEMPO_LIMITE_MS);
  try {
    const r = await fetch(PUENTY_BASE + path, {
      headers: { Accept: 'application/json' },
      signal: ctrl.signal
    });
    if (!r.ok) throw new Error('puenty respondió ' + r.status + ' en ' + path);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// Día y hora en horario argentino (el que usa la radio).
function diaYHora(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { dia: '', hora: '' };
  return { dia: FECHA_LOCAL.format(d), hora: HORA_LOCAL.format(d) };
}

// Punto de la serie con más minutos.
function picoDe(puntos) {
  let mejor = null;
  for (const p of puntos) {
    if (!p || typeof p.minutes !== 'number' || !isFinite(p.minutes)) continue;
    if (!mejor || p.minutes > mejor.minutes) mejor = p;
  }
  if (!mejor) return null;
  return {
    minutos: Math.round(mejor.minutes),
    hora: diaYHora(mejor.at).hora,
    origen: mejor.source === 'reports' ? 'reportes' : (mejor.source === 'google' ? 'google' : 'sin dato')
  };
}

function resumirRuta(estado, timeline, clave) {
  const info = RUTAS[clave];
  const hoy = FECHA_LOCAL.format(new Date());
  const puntos = (timeline && Array.isArray(timeline.points) ? timeline.points : [])
    .filter(p => p && diaYHora(p.at).dia === hoy);

  const est = estado || {};
  const minutosAhora = typeof est.estimatedMinutes === 'number' ? Math.round(est.estimatedMinutes) : null;
  const tope = TOPES[est.category] != null ? TOPES[est.category] : minutosAhora;

  return {
    clave: clave,
    nombre: info.nombre,
    slug: info.slug,
    categoria: est.category || null,
    etiqueta: CATEGORIAS[est.category] || null,
    ahora: minutosAhora,
    tope: tope,
    origenAhora: est.source || null,
    pico: picoDe(puntos),
    picoReportes: picoDe(puntos.filter(p => p && p.source === 'reports')),
    reportes: typeof est.reportCount === 'number' ? est.reportCount : null,
    actualizado: est.lastUpdate ? diaYHora(est.lastUpdate).hora : null,
    puntosConDatos: puntos.filter(p => p && typeof p.minutes === 'number').length
  };
}

export default async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (req.method !== 'GET') {
    return json({ ok: false, error: { message: 'Método no permitido' } }, 405);
  }

  const claves = Object.keys(RUTAS);
  // allSettled: si un lado falla, igual devolvemos el otro.
  const resultados = await Promise.allSettled(claves.map(async (k) => {
    const q = '?crossing=' + CRUCE + '&route=' + encodeURIComponent(RUTAS[k].slug);
    const [estado, timeline] = await Promise.all([
      consultarPuenty('/api/reports' + q),
      consultarPuenty('/api/reports/timeline' + q + '&rangeHours=24')
    ]);
    return resumirRuta(estado, timeline, k);
  }));

  const rutas = {};
  const errores = [];
  resultados.forEach((r, i) => {
    if (r.status === 'fulfilled') rutas[claves[i]] = r.value;
    else errores.push(claves[i] + ': ' + (r.reason && r.reason.message ? r.reason.message : 'error'));
  });

  if (!Object.keys(rutas).length) {
    return json({
      ok: false,
      error: { message: 'No se pudo consultar puenty.com.ar (' + errores.join(' · ') + ')' }
    }, 502);
  }

  return json({
    ok: true,
    fuente: 'puenty.com.ar',
    cruce: CRUCE,
    dia: FECHA_LOCAL.format(new Date()),
    consultado: new Date().toISOString(),
    rutas: rutas,
    avisos: errores
  }, 200, 'public, s-maxage=60, stale-while-revalidate=120');
};
