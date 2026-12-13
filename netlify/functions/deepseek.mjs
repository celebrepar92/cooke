// Netlify Function v2 — proxy a DeepSeek usando la variable de entorno DEEPSEEK.
// La clave nunca se expone al navegador: el front llama a /api/deepseek.

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';

// Sin `config.path` a propósito: la función se sirve en
// /.netlify/functions/deepseek y netlify.toml la publica como /api/deepseek.
// Declarar acá un path propio choca con ese rewrite y termina en 404.

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  };
}

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() }
  });
}

// Valida el JWT de Netlify Identity consultando el endpoint del propio sitio.
async function verificarToken(token) {
  const base = process.env.URL;
  if (!base) return false;
  try {
    const r = await fetch(`${base}/.netlify/identity/user`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!r.ok) return false;
    const user = await r.json();
    return !!(user && user.email);
  } catch (e) {
    return false;
  }
}

export default async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  // Health check: abrir /api/deepseek en el navegador confirma que el deploy
  // incluye la función y que la variable DEEPSEEK está cargada.
  if (req.method === 'GET') {
    return new Response(JSON.stringify({
      ok: true,
      funcion: 'deepseek',
      claveConfigurada: !!process.env.DEEPSEEK,
      identityActiva: !!process.env.URL
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...corsHeaders() }
    });
  }

  if (req.method !== 'POST') {
    return jsonError('Método no permitido', 405);
  }

  const apiKey = process.env.DEEPSEEK;
  if (!apiKey) {
    return jsonError('Falta la variable de entorno DEEPSEEK en Netlify (Site configuration > Environment variables).', 500);
  }

  // En Netlify exigimos un usuario logueado con Netlify Identity.
  if (process.env.NETLIFY || process.env.URL) {
    const auth = req.headers.get('authorization') || '';
    const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (!token) {
      return jsonError('Sesión requerida: iniciá sesión con Netlify Identity.', 401);
    }
    const valido = await verificarToken(token);
    if (!valido) {
      return jsonError('Sesión inválida o vencida. Volvé a iniciar sesión.', 401);
    }
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return jsonError('Body JSON inválido.', 400);
  }

  if (!body || !Array.isArray(body.messages) || !body.messages.length) {
    return jsonError('Falta el campo "messages".', 400);
  }

  const payload = {
    model: body.model || 'deepseek-chat',
    messages: body.messages,
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.7,
    stream: true
  };
  if (body.response_format) payload.response_format = body.response_format;

  let upstream;
  try {
    upstream = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    return jsonError('No se pudo conectar con DeepSeek: ' + e.message, 502);
  }

  if (!upstream.ok) {
    let detalle = '';
    try { detalle = await upstream.text(); } catch (e) {}
    return new Response(detalle || JSON.stringify({ error: { message: 'Error de DeepSeek' } }), {
      status: upstream.status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders() }
    });
  }

  // Passthrough del stream SSE (evita los timeouts de las funciones comunes).
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...corsHeaders()
    }
  });
};
