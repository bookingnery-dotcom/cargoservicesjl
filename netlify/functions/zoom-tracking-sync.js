// Netlify Function PROGRAMADA: consulta a ZOOM (getInfoTracking) las guías que aún no están entregadas
// y guarda los eventos en cada guía (campo zoomTrack). Corre cada 2 horas (ver netlify.toml).
// También se puede llamar a mano: /.netlify/functions/zoom-tracking-sync?col=COL-1234  (solo esa guía)
const PROJECT = 'cargoservicesjl-d30b5';
const API_KEY = 'AIzaSyCMj0Nfy8t0sngkw8oSsk9SZbJjd7eGmzc';          // clave pública de Firebase (la misma de la página)
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const ZOOM_URL = 'https://api.zoom.red/canguroazul/getInfoTracking';
const CODIGO_CLIENTE = process.env.ZOOM_CODIGO_CLIENTE || '453504';
const ORIGENES = ['https://cargoservicesjl.netlify.app'];
const ESTADOS_ACTIVOS = ['Ingresado Tienda Los Olivos','Ingresado Tienda Chorrillos','Recogido','En almacén','En tránsito','En aduana','Liberado de aduana','En reparto'];
const RANK_ESTADO = {'En tránsito':1,'En aduana':2,'Liberado de aduana':3,'En reparto':4,'Entregado':5};

/* ── Firestore REST: conversión de valores ── */
function dec(v){
  if(v==null) return null;
  if('stringValue' in v) return v.stringValue;
  if('integerValue' in v) return Number(v.integerValue);
  if('doubleValue' in v) return v.doubleValue;
  if('booleanValue' in v) return v.booleanValue;
  if('nullValue' in v) return null;
  if('timestampValue' in v) return v.timestampValue;
  if('mapValue' in v){ const o={}; const f=v.mapValue.fields||{}; for(const k in f) o[k]=dec(f[k]); return o; }
  if('arrayValue' in v) return (v.arrayValue.values||[]).map(dec);
  return null;
}
function enc(x){
  if(x===null||x===undefined) return {nullValue:null};
  if(typeof x==='string') return {stringValue:x};
  if(typeof x==='boolean') return {booleanValue:x};
  if(typeof x==='number') return Number.isInteger(x)?{integerValue:String(x)}:{doubleValue:x};
  if(Array.isArray(x)) return {arrayValue:{values:x.map(enc)}};
  const f={}; for(const k in x) if(x[k]!==undefined) f[k]=enc(x[k]); return {mapValue:{fields:f}};
}

/* ── Clasificación de los eventos de ZOOM ──
   nivel 1 = ingresado en miZOOM · 2 = procesado en origen · 3 = en tránsito/despachado/sucursal destino
   nivel 4 = en oficina (taquilla) destino · 5 = entregado · 0 = no reconocido (se guarda, no cambia el estado) */
function norm(s){ return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase(); }
function nivelDe(desc){
  const d = norm(desc);
  if(/NO ENTREGAD|DEVUEL|RECHAZ|INCIDENC|SINIESTR|EXTRAV|ROBO/.test(d)) return 0;
  if(/ENTREGADO/.test(d)) return 5;
  if(/TAQUILLA|DISPONIBLE PARA/.test(d)) return 4;
  if(/DESPACHADO|SUCURSAL DE DESTINO|TRANSITO|REPARTO|EN RUTA/.test(d)) return 3;
  if(/PROCESADO EN ORIGEN/.test(d)) return 2;
  if(/INGRESADO|MIZOOM/.test(d)) return 1;
  return 0;
}
function limpiarEventos(lista){
  const vistos = new Map();
  for(const e of (Array.isArray(lista)?lista:[])){
    const f = String(e.fechapro||e.fecha||'').slice(0,10);
    const d = String(e.descripcion_estatus||'').trim();
    const k = (e.codigo_estatus||'')+'|'+f+'|'+d;
    if(!vistos.has(k)) vistos.set(k,{f, c:e.codigo_estatus||0, s:e.siglas||'', d, l:nivelDe(d)});
  }
  return [...vistos.values()].sort((a,b)=> a.f<b.f?-1:a.f>b.f?1: (a.l-b.l) || (a.c-b.c));
}

async function consultarZoom(guia){
  const url = `${ZOOM_URL}?tipo_busqueda=1&codigo=${encodeURIComponent(guia)}&codigo_cliente=${encodeURIComponent(CODIGO_CLIENTE)}`;
  const ctrl = new AbortController(); const t = setTimeout(()=>ctrl.abort(), 8000);
  try{
    const r = await fetch(url,{headers:{Accept:'application/json'},signal:ctrl.signal});
    const j = JSON.parse(await r.text());
    if(j.codrespuesta!=='COD_000') return {error:(j.mensaje||j.codrespuesta||'error ZOOM')};
    return {eventos: limpiarEventos(j.entidadRespuesta)};
  }catch(e){ return {error:e.message}; }
  finally{ clearTimeout(t); }
}

/* ── Qué cajas tiene la guía y con qué número ZOOM ── */
function cajasZoom(g){
  const total = parseInt(g.bul)||1;
  const out = [];
  if(total>1 && Array.isArray(g.cajas)){
    g.cajas.forEach((c,i)=>{ if(c && c.guiaZoom) out.push({n:i+1, guia:String(c.guiaZoom)}); });
  } else if(g.guiaZoom){
    out.push({n:1, guia:String(g.guiaZoom)});
  } else if(Array.isArray(g.cajas) && g.cajas[0] && g.cajas[0].guiaZoom){
    out.push({n:1, guia:String(g.cajas[0].guiaZoom)});
  }
  return {total, cajas: out};
}

function fechaLima(){
  const d = new Date();
  const fecha = new Intl.DateTimeFormat('es-PE',{timeZone:'America/Lima',day:'numeric',month:'numeric',year:'numeric'}).format(d);
  const hora  = new Intl.DateTimeFormat('es-PE',{timeZone:'America/Lima',hour:'2-digit',minute:'2-digit'}).format(d);
  return {fecha, hora};
}

async function procesarGuia(doc){
  const g = {}; const f = doc.fields||{};
  for(const k in f) g[k]=dec(f[k]);
  if(g.eliminada || g.archivado || g.pais==='CO') return {col:g.col, omitida:true};
  const {total, cajas} = cajasZoom(g);
  if(!cajas.length) return {col:g.col, omitida:true};

  const res = await Promise.all(cajas.map(c=>consultarZoom(c.guia)));
  const track = {actualizado:new Date().toISOString(), total, cajas:[]};
  let hayError = false;
  cajas.forEach((c,i)=>{
    const r = res[i];
    if(r.error){ hayError = true; return; }
    const ev = r.eventos;
    const nivel = ev.reduce((m,e)=>Math.max(m,e.l),0);
    const ult = ev.length ? ev[ev.length-1] : null;
    track.cajas.push({n:c.n, guia:c.guia, nivel, ultimo:ult?ult.d:'', fecha:ult?ult.f:'', eventos:ev});
  });
  if(hayError && !track.cajas.length) return {col:g.col, error:'ZOOM no respondió'};

  // ¿Cambió algo respecto a lo guardado? (se compara sin la hora de actualización)
  const ant = g.zoomTrack ? JSON.stringify(g.zoomTrack.cajas||[]) : '';
  const nuevo = JSON.stringify(track.cajas);
  const cambioEventos = ant !== nuevo;

  // Estado de la guía: solo avanza, nunca retrocede; las cajas sin número ZOOM no cuentan salvo para "Entregado"
  const niveles = track.cajas.map(c=>c.nivel);
  const minNivel = niveles.length ? Math.min(...niveles) : 0;
  let objetivo = null;
  if(niveles.length===total && minNivel>=5) objetivo = 'Entregado';
  else if(minNivel>=2) objetivo = 'En reparto';
  let nuevoEstado = null;
  const actual = g.estado||'';
  const rActual = RANK_ESTADO[actual];
  if(objetivo && rActual!==undefined && rActual < RANK_ESTADO[objetivo]) nuevoEstado = objetivo;   // 'Ingresado Tienda…' y 'Con incidencia' no se tocan

  if(!cambioEventos && !nuevoEstado) return {col:g.col, sinCambios:true};

  const writes = [{
    update:{ name: doc.name, fields:{ zoomTrack: enc(track), ...(nuevoEstado?{estado:enc(nuevoEstado)}:{}) } },
    updateMask:{ fieldPaths: ['zoomTrack', ...(nuevoEstado?['estado']:[])] },
    currentDocument:{ updateTime: doc.updateTime }                      // si alguien editó la guía mientras tanto, se reintenta en la próxima vuelta
  }];
  if(nuevoEstado){
    // La fecha del historial es la del evento de ZOOM (no la hora en que corrió esta función)
    const nivelMin = nuevoEstado==='Entregado' ? 5 : 2;
    const fechasEv = track.cajas.map(c=>{
      const fs = (c.eventos||[]).filter(e=>e.l>=nivelMin).map(e=>e.f).sort();
      return nuevoEstado==='Entregado' ? fs[fs.length-1] : fs[0];
    }).filter(Boolean).sort();
    const fIso = fechasEv.length ? fechasEv[fechasEv.length-1] : '';
    const p = fIso.split('-');
    const fecha = p.length===3 ? `${parseInt(p[2])}/${parseInt(p[1])}/${p[0]}` : fechaLima().fecha;
    const hora = p.length===3 ? '' : fechaLima().hora;
    writes[0].updateTransforms = [{ fieldPath:'historial', appendMissingElements:{ values:[ enc({estado:nuevoEstado, transportista:'ZOOM', nota:'Actualizado automáticamente desde ZOOM', fecha, hora}) ] } }];
  }
  const r = await fetch(`${FS}:commit?key=${API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({writes})});
  if(!r.ok){ return {col:g.col, error:'No se pudo guardar: '+(await r.text()).slice(0,200)}; }
  return {col:g.col, guardada:true, estado:nuevoEstado||actual};
}

async function leerGuias(col){
  const sq = { from:[{collectionId:'guias'}],
    select:{fields:['estado','guiaZoom','cajas','bul','pais','eliminada','archivado','zoomTrack','col','historial'].map(p=>({fieldPath:p}))},
    where: col
      ? {fieldFilter:{field:{fieldPath:'col'},op:'EQUAL',value:{stringValue:col}}}
      : {fieldFilter:{field:{fieldPath:'estado'},op:'IN',value:{arrayValue:{values:ESTADOS_ACTIVOS.map(s=>({stringValue:s}))}}}} };
  const r = await fetch(`${FS}:runQuery?key=${API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({structuredQuery:sq})});
  if(!r.ok) throw new Error('Firestore: '+(await r.text()).slice(0,200));
  return (await r.json()).filter(x=>x.document).map(x=>x.document);
}

// Guías ya entregadas que todavía no tienen historial ZOOM guardado (se rellenan de a poco; una vez guardado no se vuelven a consultar)
async function leerEntregadasSinHistorial(max){
  const sq = { from:[{collectionId:'guias'}],
    select:{fields:['estado','guiaZoom','cajas','bul','pais','eliminada','archivado','zoomTrack','col'].map(p=>({fieldPath:p}))},
    where:{fieldFilter:{field:{fieldPath:'estado'},op:'EQUAL',value:{stringValue:'Entregado'}}} };
  const r = await fetch(`${FS}:runQuery?key=${API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({structuredQuery:sq})});
  if(!r.ok) return [];
  const docs = (await r.json()).filter(x=>x.document).map(x=>x.document);
  const out = [];
  for(const d of docs){
    const f = d.fields||{};
    if(f.zoomTrack || (f.eliminada&&f.eliminada.booleanValue) || (f.archivado&&f.archivado.booleanValue)) continue;
    const g = {}; for(const k in f) g[k]=dec(f[k]);
    if(g.pais==='CO' || !cajasZoom(g).cajas.length) continue;
    out.push(d);
    if(out.length>=max) break;
  }
  return out;
}

let ultimaCorrida = 0;
exports.handler = async (event) => {
  const origin = (event && event.headers && (event.headers.origin||event.headers.Origin)) || '';
  const cors = {'Access-Control-Allow-Origin':ORIGENES.includes(origin)?origin:ORIGENES[0],'Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json'};
  const out = (c,o)=>({statusCode:c,headers:cors,body:JSON.stringify(o)});
  if(event && event.httpMethod==='OPTIONS') return out(200,{});
  if(event && event.httpMethod && origin && !ORIGENES.includes(origin)) return out(403,{error:'Origen no permitido'});

  const col = event && event.queryStringParameters && event.queryStringParameters.col;
  const ahora = Date.now();
  if(ahora-ultimaCorrida < (col?15000:120000)) return out(200,{omitido:'consulta reciente'});   // freno: no saturar a ZOOM
  ultimaCorrida = ahora;

  const limite = ahora + 22000;
  const resumen = {revisadas:0, guardadas:0, sinCambios:0, omitidas:0, errores:[]};
  try{
    const docs = await leerGuias(col);
    if(!col){ try{ docs.push(...await leerEntregadasSinHistorial(25)); }catch(e){ console.log('entregadas:',e.message); } }
    for(let i=0;i<docs.length && Date.now()<limite;i+=6){
      const lote = docs.slice(i,i+6);
      const rs = await Promise.all(lote.map(d=>procesarGuia(d).catch(e=>({col:'?',error:e.message}))));
      rs.forEach(r=>{ resumen.revisadas++; if(r.guardada) resumen.guardadas++; else if(r.sinCambios) resumen.sinCambios++; else if(r.omitida) resumen.omitidas++; else if(r.error) resumen.errores.push((r.col||'')+': '+r.error); });
    }
    console.log('ZOOM sync', JSON.stringify(resumen));
    return out(200,resumen);
  }catch(e){
    console.log('ZOOM sync error', e.message);
    return out(500,{error:e.message});
  }
};
exports._test = {nivelDe, limpiarEventos, cajasZoom};
