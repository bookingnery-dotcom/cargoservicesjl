// Netlify Function (HTTP) para el botón "Actualizar ahora": usa la misma lógica que la función programada.
// Siempre responde JSON, aunque algo falle.
const ORIGENES = ['https://cargoservicesjl.netlify.app'];
exports.handler = async (event) => {
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const cors = {
    'Access-Control-Allow-Origin': ORIGENES.includes(origin) ? origin : ORIGENES[0],
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };
  const out = (c, o) => ({ statusCode: c, headers: cors, body: JSON.stringify(o) });
  try {
    if (event.httpMethod === 'OPTIONS') return out(200, {});
    if (origin && !ORIGENES.includes(origin)) return out(403, { error: 'Origen no permitido' });
    if (typeof fetch !== 'function') return out(500, { error: 'El servidor no tiene fetch (versión de Node muy vieja)' });
    const core = require('./zoom-tracking-sync.js');
    const r = await core.handler({ queryStringParameters: event.queryStringParameters || {}, headers: {} });
    return { statusCode: r.statusCode || 200, headers: cors, body: r.body || '{}' };
  } catch (e) {
    return out(500, { error: 'Fallo en el servidor: ' + e.message });
  }
};
