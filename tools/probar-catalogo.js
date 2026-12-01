/**
 * probar-catalogo.js — que el buscador del catálogo no mienta.
 *
 *   node tools/probar-catalogo.js
 *
 * POR QUÉ EXISTE
 *
 * El filtro y el orden por precio comparaban la cifra cruda aunque el
 * anuncio estuviera en dólares: una excavadora de US$120,000 no salía en
 * «desde RD$1,000,000» y se ordenaba por debajo de una camioneta de
 * RD$500,000. Es el tipo de fallo que no se ve leyendo el código ni
 * mirando una página con pocos anuncios, y que un dealer descubre el
 * primer día. Aquí se reproducen, literales, los criterios de éxito de
 * la fase 8 del ROADMAP contra la API de verdad (req y res fingidos).
 *
 * Corre contra una base TEMPORAL —`.tmp/prueba-catalogo/`— que se borra
 * y se rehace en cada ejecución. No toca la base real.
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

/* Antes de cargar db.js: la ruta del archivo se resuelve al importarlo. */
const BANCO = path.join(__dirname, '..', '.tmp', 'prueba-catalogo');
fs.rmSync(BANCO, { recursive: true, force: true });
fs.mkdirSync(BANCO, { recursive: true });
process.env.MERCA_DB = path.join(BANCO, 'prueba.db');
process.env.MERCA_CORREO = 'archivo';
process.env.MERCA_SECRETO = 'secreto-de-prueba-no-usar-en-produccion';
// La tasa de partida es la de assets/precios.js, no la del entorno de
// quien corra la prueba.
delete process.env.MERCA_TASA_USD;

const db = require('./db.js');
const api = require('./api.js');
const precios = require('../assets/precios.js');

let bien = 0;
let mal = 0;
function comprobar(condicion, que) {
  if (condicion) {
    bien++;
    console.log(`  ok  ${que}`);
    return;
  }
  mal++;
  console.log(`  MAL ${que}`);
}

/* Una petición de verdad contra el enrutador, con req y res fingidos.
   Copia del arnés de probar-bitacora.js: cada archivo de prueba lleva
   el suyo, a propósito. */
function pedir({ metodo = 'GET', url, cuerpo, cabeceras = {} }) {
  return new Promise((resolver) => {
    const req = new EventEmitter();
    req.method = metodo;
    req.url = url;
    req.headers = { 'user-agent': 'prueba-catalogo', ...cabeceras };
    req.socket = { remoteAddress: '127.0.0.1' };
    req.destroy = () => {};

    const res = {
      codigo: 0,
      setHeader() {},
      writeHead(c) { res.codigo = c; return res; },
      destroy() {},
      end(d) {
        let datos = null;
        try { datos = d ? JSON.parse(d) : null; } catch { datos = null; }
        resolver({ codigo: res.codigo, datos });
      },
    };

    const ruta = new URL(url, 'http://localhost').pathname;
    api.manejar(req, res, ruta);
    setImmediate(() => {
      if (cuerpo !== undefined) req.emit('data', Buffer.from(JSON.stringify(cuerpo), 'utf8'));
      req.emit('end');
    });
  });
}

/* ── Siembra ─────────────────────────────────────────────── */

function cuenta(correo, nombre) {
  const { idUsuario } = db.crearCuenta({
    correo,
    clave: 'UnaClaveLargaYSegura9',
    nombre,
    telefono: '8095550000',
    tipo: 'particular',
  });
  return { idUsuario, org: db.organizacionDe(idUsuario) };
}

function anuncio(org, extra) {
  const r = db.crearAnuncio({
    idOrg: org.id,
    categoria: 'excavadoras',
    subcategoria: 'exc-mediana',
    marca: 'caterpillar',
    modelo: 'Prueba',
    anio: 2018,
    condicion: 'bueno',
    usoValor: 5000,
    usoUnidad: 'h',
    descripcion: 'Anuncio sembrado por la prueba del catálogo.',
    provincia: 'Santo Domingo',
    moneda: 'DOP',
    modalidadPrecio: 'fijo',
    vence: db.sumarDias(30),
    fotos: [],
    telefonos: [{ numero: '8095550000', tipo: 'ambos', nota: null }],
    ...extra,
  });
  return r.idAnuncio || r.id || r;
}

const S = {};
function sembrar() {
  S.vendedor = cuenta('vendedor@ejemplo.test', 'Vendedora de Prueba');
  S.ajeno = cuenta('ajeno@ejemplo.test', 'Otro Vendedor');
  S.admin = cuenta('admin@ejemplo.test', 'Administradora de Prueba');
  db.marcarAdmin('admin@ejemplo.test', true);

  const org = S.vendedor.org;
  // Los tres precios del criterio de éxito, y uno caro para acotar.
  S.dop500 = anuncio(org, { modelo: 'RD500K', precio: 500000, moneda: 'DOP' });
  S.usd120 = anuncio(org, { modelo: 'US120K', precio: 120000, moneda: 'USD' });
  S.dop2m = anuncio(org, { modelo: 'RD2M', precio: 2000000, moneda: 'DOP' });
  S.dop9m = anuncio(org, { modelo: 'RD9M', precio: 9000000, moneda: 'DOP' });

  S.comoAdmin = { cookie: `te_sesion=${db.abrirSesion(S.admin.idUsuario)}` };
  S.comoVendedor = { cookie: `te_sesion=${db.abrirSesion(S.vendedor.idUsuario)}` };
  S.comoAjeno = { cookie: `te_sesion=${db.abrirSesion(S.ajeno.idUsuario)}` };
}

const catalogo = async (consulta) => {
  const r = await pedir({ url: `/api/anuncios?porPagina=60&${consulta}` });
  return r.datos || { anuncios: [] };
};
const ids = (r) => r.anuncios.map((a) => a.id);

/* ── CAT-01 · la moneda ──────────────────────────────────── */
async function bloqueMoneda() {
  console.log('\nLa tasa de partida');
  comprobar(db.tasaUsd().tasa === precios.TASA_USD_POR_DEFECTO && db.tasaUsd().fuente === 'defecto',
    `sin ajuste ni entorno, la tasa es la de precios.js (${precios.TASA_USD_POR_DEFECTO})`);
  comprobar(precios.precioEnPesos(120000, 'USD', 63) === 7560000 && precios.precioEnPesos(500000, 'DOP', 63) === 500000,
    'precioEnPesos convierte los dólares y deja los pesos');

  console.log('\nCriterio 1 · «desde RD$1,000,000» incluye la de US$120,000');
  let r = await catalogo('precioMin=1000000');
  comprobar(ids(r).includes(S.usd120), 'la máquina de US$120,000 sale en «desde RD$1,000,000»');
  comprobar(!ids(r).includes(S.dop500), 'la de RD$500,000 no sale');
  comprobar(r.total === 3, `el conteo cuadra con la página (total ${r.total}, se esperaban 3)`);

  r = await catalogo('precioMax=1000000');
  comprobar(!ids(r).includes(S.usd120), '«hasta RD$1,000,000» deja fuera la de US$120,000');
  comprobar(ids(r).includes(S.dop500), 'y deja dentro la de RD$500,000');

  r = await catalogo('precioMin=5000000&precioMax=8000000');
  comprobar(ids(r).length === 1 && ids(r)[0] === S.usd120,
    'un rango RD$5M-8M encuentra solo la de US$120,000 (≈ RD$7,560,000)');

  console.log('\nCriterio 2 · el orden por precio');
  r = await catalogo('orden=precio-asc');
  let orden = ids(r);
  comprobar(orden.indexOf(S.usd120) > orden.indexOf(S.dop500),
    'de menor a mayor, la de US$120,000 va por encima (después) de la de RD$500,000');
  comprobar(orden.indexOf(S.usd120) > orden.indexOf(S.dop2m) && orden.indexOf(S.usd120) < orden.indexOf(S.dop9m),
    'y cae entre la de RD$2M y la de RD$9M, donde le toca');
  r = await catalogo('orden=precio-desc');
  orden = ids(r);
  comprobar(orden.indexOf(S.usd120) < orden.indexOf(S.dop500),
    'de mayor a menor, la de US$120,000 va antes que la de RD$500,000');

  console.log('\nLa trampa del parámetro sobrante (:tasa solo en el ORDER BY)');
  r = await catalogo('');
  comprobar(r.total === 4 && r.anuncios.length === 4, 'sin filtros, el conteo y la página no revientan');
  r = await catalogo('orden=precio-asc&q=caterpillar');
  comprobar(r.total === 4, 'orden por precio con búsqueda de texto y sin rango de precio responde');

  // ORDENES_SQL[clave] con una clave heredada de Object («constructor»,
  // «toString») devolvía una función, se interpolaba en el ORDER BY y
  // el catálogo público respondía 500 a cualquiera que la escribiera.
  console.log('\nUn orden que es nombre de Object no revienta el catálogo');
  for (const clave of ['constructor', 'toString', '__proto__']) {
    const x = await pedir({ url: `/api/anuncios?orden=${clave}` });
    comprobar(x.codigo === 200 && x.datos && x.datos.total === 4, `«orden=${clave}» responde 200 con el orden por defecto`);
  }

  console.log('\nLa respuesta dice con qué tasa comparó');
  comprobar(r.tasaUsd && r.tasaUsd.tasa === precios.TASA_USD_POR_DEFECTO,
    `el catálogo devuelve tasaUsd (${r.tasaUsd && r.tasaUsd.tasa})`);

  console.log('\nLa tasa del ajuste manda');
  db.guardarAjuste('tasa_usd', '3');
  comprobar(db.tasaUsd().tasa === 63, 'una tasa fuera de rango (3) se ignora');
  db.guardarAjuste('tasa_usd', '40');
  r = await catalogo('precioMin=5000000');
  comprobar(!ids(r).includes(S.usd120) && r.tasaUsd.tasa === 40,
    'con 40 RD$ por dólar, US$120,000 son RD$4.8M y ya no llegan a «desde RD$5M»');
  db.guardarAjuste('tasa_usd', '');
  r = await catalogo('precioMin=5000000');
  comprobar(ids(r).includes(S.usd120) && r.tasaUsd.fuente === 'defecto', 'al borrar el ajuste vuelve la de partida');

  process.env.MERCA_TASA_USD = '41,5';
  comprobar(db.tasaUsd().tasa === 41.5 && db.tasaUsd().fuente === 'entorno',
    'sin ajuste, manda MERCA_TASA_USD (y admite la coma decimal)');
  delete process.env.MERCA_TASA_USD;

  console.log('\nSolo un administrador cambia la tasa');
  const ruta = '/api/admin/tasa-cambio';
  let x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: 10 } });
  comprobar(x.codigo === 404 || x.codigo === 401, `sin sesión no se cambia (respondió ${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: 60 }, cabeceras: S.comoVendedor });
  comprobar(x.codigo === 404, `un anunciante recibe 404 (respondió ${x.codigo})`);
  comprobar(db.tasaUsd().fuente === 'defecto', 'y la tasa no se movió');
  x = await pedir({ url: ruta, cabeceras: S.comoVendedor });
  comprobar(x.codigo === 404, 'tampoco la puede leer por la ruta de administración');

  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: '60.25' }, cabeceras: S.comoAdmin });
  comprobar(x.codigo === 200 && x.datos.tasa === 60.25 && x.datos.fuente === 'ajuste',
    `el administrador la fija en 60.25 (respondió ${x.codigo})`);
  r = await catalogo('');
  comprobar(r.tasaUsd.tasa === 60.25, 'y el catálogo compara con ella');

  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: 630 }, cabeceras: S.comoAdmin });
  comprobar(x.codigo === 400 && db.tasaUsd().tasa === 60.25, 'una tasa fuera de rango (630) se rechaza con 400 y no se guarda');
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: 'sesenta' }, cabeceras: S.comoAdmin });
  comprobar(x.codigo === 400, 'un texto que no es número también');

  x = await pedir({ url: ruta, cabeceras: S.comoAdmin });
  comprobar(x.codigo === 200 && x.datos.porDefecto === precios.TASA_USD_POR_DEFECTO && x.datos.minimo === precios.TASA_USD_MIN,
    'la lectura de administración dice la vigente, el rango y la de partida');

  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { tasa: '' }, cabeceras: S.comoAdmin });
  comprobar(x.codigo === 200 && x.datos.fuente === 'defecto' && x.datos.tasa === precios.TASA_USD_POR_DEFECTO,
    'vacío vuelve a la de partida');

  comprobar(api.ESCRITURAS_ADMIN_PROPIAS.size > 0
    && api.RUTAS.some(([m, p, h]) => m === 'PATCH' && p.test(ruta) && api.ESCRITURAS_ADMIN_PROPIAS.has(h)),
  'la escritura de la tasa está declarada como propia de la plataforma (no va a la bitácora)');
}

/* ── CAT-02 · en el país o bajo pedido ───────────────────── */
async function bloqueDisponibilidad() {
  const d = db.abrir();
  console.log('\nLa columna y su migración');
  comprobar(!!d.prepare("SELECT 1 FROM migraciones WHERE id = '2026-09-anuncios-disponibilidad'").get(),
    'la migración 2026-09-anuncios-disponibilidad queda anotada');
  comprobar(d.prepare('SELECT COUNT(*) AS n FROM anuncios WHERE disponibilidad = ?').get('en-pais').n === 4,
    'los anuncios creados sin decir nada quedan «en el país»');
  let e = null;
  try { d.prepare("UPDATE anuncios SET disponibilidad = 'en-camino' WHERE id = ?").run(S.dop500); } catch (x) { e = x; }
  comprobar(!!e, 'la base rechaza un valor que no es de los dos admitidos');

  S.pedido = anuncio(S.vendedor.org, { modelo: 'PEDIDO', precio: 90000, moneda: 'USD', disponibilidad: 'bajo-pedido' });
  S.raro = anuncio(S.vendedor.org, { modelo: 'RARO', precio: 800000, disponibilidad: '<script>' });
  comprobar(db.anuncio(S.raro).disponibilidad === 'en-pais', 'crearAnuncio normaliza un valor desconocido a «en el país»');

  console.log('\nCriterio 3 · la ficha lo dice');
  let x = await pedir({ url: `/api/anuncios/${S.pedido}` });
  comprobar(x.codigo === 200 && x.datos.anuncio.disponibilidad === 'bajo-pedido', 'la ficha pública trae «bajo-pedido»');
  x = await pedir({ url: `/api/anuncios/${S.dop500}` });
  comprobar(x.datos.anuncio.disponibilidad === 'en-pais', 'y «en-pais» en uno que está aquí');
  let r = await catalogo('');
  const tarjeta = r.anuncios.find((a) => a.id === S.pedido);
  comprobar(tarjeta && tarjeta.disponibilidad === 'bajo-pedido', 'la tarjeta del catálogo también la trae');

  console.log('\nCriterio 3 · el catálogo filtra por ello');
  r = await catalogo('disponibilidad=bajo-pedido');
  comprobar(r.total === 1 && ids(r)[0] === S.pedido, `«bajo pedido» devuelve solo ese (total ${r.total})`);
  r = await catalogo('disponibilidad=en-pais');
  comprobar(r.total === 5 && !ids(r).includes(S.pedido), `«en el país» devuelve los otros cinco (total ${r.total})`);
  r = await catalogo('disponibilidad=cualquier-cosa');
  comprobar(r.total === 6, 'un valor desconocido no filtra (no deja el catálogo vacío)');

  console.log('\nEl dueño la cambia desde su panel');
  const ruta = `/api/anuncios/${S.pedido}/disponibilidad`;
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { disponibilidad: 'en-pais' } });
  comprobar(x.codigo === 401 || x.codigo === 404, `sin sesión no (respondió ${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { disponibilidad: 'en-pais' }, cabeceras: S.comoAjeno });
  comprobar(x.codigo === 404 && db.anuncio(S.pedido).disponibilidad === 'bajo-pedido',
    `otra organización recibe 404 y no cambia nada (respondió ${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { disponibilidad: 'llegando' }, cabeceras: S.comoVendedor });
  comprobar(x.codigo === 400, 'un valor inventado recibe 400');
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { disponibilidad: 'en-pais' }, cabeceras: S.comoVendedor });
  comprobar(x.codigo === 200 && db.anuncio(S.pedido).disponibilidad === 'en-pais', 'el dueño la pasa a «en el país»');
  x = await pedir({ url: '/api/mis-anuncios', cabeceras: S.comoVendedor });
  const enPanel = x.datos && (x.datos.anuncios || []).find((a) => a.id === S.pedido);
  comprobar(enPanel && enPanel.disponibilidad === 'en-pais', 'y el panel la ve cambiada');
  db.guardarDisponibilidad(S.pedido, S.vendedor.org.id, 'bajo-pedido');
}

/* ── CAT-03 · permuta e ITBIS como filtros ───────────────── */
async function bloqueCondiciones() {
  const org = S.vendedor.org;
  S.permuta = anuncio(org, { modelo: 'PERMUTA', precio: 1500000, permuta: true });
  S.itbis = anuncio(org, { modelo: 'ITBIS', precio: 3000000, itbisIncluido: true });
  S.ambas = anuncio(org, { modelo: 'AMBAS', precio: 50000, moneda: 'USD', permuta: true, itbisIncluido: true });

  console.log('\nCriterio 4 · permuta e ITBIS incluido filtran');
  let r = await catalogo('permuta=1');
  comprobar(r.total === 2 && ids(r).includes(S.permuta) && ids(r).includes(S.ambas),
    `«acepta permuta» devuelve los dos que la aceptan (total ${r.total})`);
  r = await catalogo('itbis=1');
  comprobar(r.total === 2 && ids(r).includes(S.itbis) && ids(r).includes(S.ambas),
    `«ITBIS incluido» devuelve los dos que lo incluyen (total ${r.total})`);
  r = await catalogo('permuta=1&itbis=1');
  comprobar(r.total === 1 && ids(r)[0] === S.ambas, 'las dos juntas, solo el que cumple ambas');

  console.log('\nCombinados con moneda y disponibilidad');
  r = await catalogo('permuta=1&precioMin=2000000');
  comprobar(r.total === 1 && ids(r)[0] === S.ambas,
    'permuta y «desde RD$2M» encuentra el de US$50,000 (≈ RD$3.15M) y no el de RD$1.5M');
  r = await catalogo('itbis=1&disponibilidad=bajo-pedido');
  comprobar(r.total === 0, 'ITBIS incluido y bajo pedido no encuentra ninguno (no hay)');
  r = await catalogo('itbis=1&orden=precio-desc');
  comprobar(ids(r)[0] === S.ambas && ids(r)[1] === S.itbis,
    'ordenado por precio, el de US$50,000 va antes que el de RD$3M');

  console.log('\nValores que no activan el filtro');
  const todos = (await catalogo('')).total;
  r = await catalogo('permuta=si&itbis=true');
  comprobar(r.total === todos, `«permuta=si» o «itbis=true» no filtran (total ${r.total} de ${todos})`);
  r = await catalogo('permuta=0');
  comprobar(r.total === todos, '«permuta=0» tampoco');

  console.log('\nLa tarjeta trae las condiciones');
  r = await catalogo('permuta=1&itbis=1');
  const t = r.anuncios[0] || {};
  comprobar(t.permuta === 1 && t.itbis_incluido === 1, 'el listado devuelve permuta e itbis_incluido');
}

/* ── SEG-PERMISOS-06 y -10 · la paginación ───────────────── */

async function bloquePaginacion() {
  /* `porPagina=1.5` daba 500 y `porPagina=-1` devolvía el catálogo entero. */
  console.log('\nLa paginación no se sale de 1-60');
  for (const valor of ['1.5', '-1', '0', 'abc', '1e9']) {
    const r = await pedir({ url: `/api/anuncios?porPagina=${valor}&pagina=${valor}` });
    const d = r.datos || {};
    comprobar(r.codigo === 200 && d.porPagina >= 1 && d.porPagina <= 60
      && Number.isInteger(d.porPagina) && Number.isInteger(d.pagina) && d.anuncios.length <= d.porPagina,
    `porPagina=${valor} → ${r.codigo}, ${d.porPagina} por página, página ${d.pagina}`);
  }

  /* La página del dealer enseñaba como mucho 60 equipos aunque su
     capacidad llegue a 100. El tope de 500 es solo para ella: la consulta
     HTTP no puede pedirlo. */
  console.log('\nEl escaparate del dealer pasa de 60; el catálogo no');
  const flota = cuenta('flota@ejemplo.test', 'Flota Grande');
  for (let i = 0; i < 65; i++) anuncio(flota.org, { modelo: `Flota${i}`, precio: 100000 + i });
  comprobar(db.anunciosPublicos({ organizacion: flota.org.id, porPagina: 500 }, { sinTope: true }).length === 65,
    'con sinTope salen los 65');
  comprobar(db.anunciosPublicos({ organizacion: flota.org.id, porPagina: 500 }).length === 60, 'sin él, 60');
  const r = await pedir({ url: `/api/anuncios?porPagina=500&sinTope=1&sinTope=true&organizacion=${flota.org.id}` });
  comprobar(r.codigo === 200 && r.datos.porPagina === 60, `por HTTP no se puede pedir (${r.datos && r.datos.porPagina})`);
}

/* ── Lo adaptado de los portales de vehículos (2026-12) ───────
   Buscar por código, filtrar por tipo de vendedor y solo con video.
   Se comprueba el criterio de cada uno y que un valor raro no filtre
   (un catálogo vacío por un parámetro mal escrito parece una caída). */
async function bloquePortales() {
  console.log('\nBuscar por código, vendedor y video');
  const todos = (await catalogo('')).total;

  const codigo = S.dop500.slice(0, 8);
  let r = await catalogo(`q=${codigo}`);
  comprobar(r.total === 1 && ids(r)[0] === S.dop500, `el código ${codigo} encuentra su anuncio (total ${r.total})`);
  r = await catalogo(`q=%23${codigo.toUpperCase()}`);
  comprobar(r.total === 1 && ids(r)[0] === S.dop500, 'también con «#» delante y en mayúsculas');
  r = await catalogo('q=zzzzzzzz');
  comprobar(r.total === 0, 'una palabra de 8 letras que no es hexadecimal se busca como texto');
  r = await catalogo('q=00000000');
  comprobar(r.total === 0 || ids(r).every((x) => x.startsWith('00000000')), 'un código sin anuncio no devuelve otros');

  const dealer = db.crearCuenta({
    correo: 'dealer@ejemplo.test', clave: 'UnaClaveLargaYSegura9', nombre: 'Encargado',
    telefono: '8095550001', tipo: 'dealer', empresa: 'Equipos de Prueba SRL', rnc: '131279759',
  });
  const orgDealer = db.organizacionDe(dealer.idUsuario);
  S.deDealer = anuncio(orgDealer, { modelo: 'DEALER', precio: 3000000 });
  S.conVideo = anuncio(S.vendedor.org, { modelo: 'VIDEO', precio: 1000000,
    videos: [{ url: '/medios/videos/prueba.mp4', duracion: 20 }] });

  r = await catalogo('vendedor=dealer');
  comprobar(r.total === 1 && ids(r)[0] === S.deDealer, `«dealers» devuelve solo el del dealer (total ${r.total})`);
  r = await catalogo('vendedor=particular');
  comprobar(r.total === todos + 1 && !ids(r).includes(S.deDealer), `«particulares» deja fuera al dealer (total ${r.total})`);
  r = await catalogo('vendedor=admin');
  comprobar(r.total === todos + 2, 'un tipo de vendedor desconocido no filtra');

  r = await catalogo('video=1');
  comprobar(r.total === 1 && ids(r)[0] === S.conVideo, `«solo con video» devuelve el que lo tiene (total ${r.total})`);
  r = await catalogo('video=si');
  comprobar(r.total === todos + 2, '«video=si» no filtra');
  r = await catalogo('video=1&vendedor=dealer');
  comprobar(r.total === 0, 'video y dealer juntos se suman como condiciones');
}

/* ── Vendido con franja hasta el final del plazo (Victor, 2026-12-01) ──
   Un equipo vendido sigue a la vista, al final de la lista y sin
   teléfonos, hasta que vence lo que se contrató. Después desaparece. */
async function bloqueVendido() {
  console.log('\nVendido: visible con franja hasta su vencimiento');
  const org = S.vendedor.org;
  const vendido = anuncio(org, { modelo: 'VENDIDO', precio: 99000000 });
  const vendidoVencido = anuncio(org, { modelo: 'VENDIDOVIEJO', precio: 99000000 });
  db.cambiarEstadoAnuncio(vendido, org.id, 'vendido');
  db.cambiarEstadoAnuncio(vendidoVencido, org.id, 'vendido');
  db.abrir().prepare('UPDATE anuncios SET vence = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', vendidoVencido);

  // Uno activo más barato en el mismo tramo, para ver el orden.
  const activoCaro = anuncio(org, { modelo: 'ACTIVOCARO', precio: 98000000 });
  let r = await catalogo('orden=precio-desc&precioMin=90000000');
  const lista = ids(r);
  comprobar(lista[0] === activoCaro, 'el activo va primero aunque sea más barato');
  comprobar(lista.includes(vendido), 'el vendido con plazo vigente sale en el catálogo');
  comprobar(lista[lista.length - 1] === vendido, 'y va al final aunque sea el más caro');
  comprobar(!lista.includes(vendidoVencido), 'el vendido con el plazo cumplido no sale');
  const fila = r.anuncios.find((a) => a.id === vendido);
  comprobar(fila && fila.estado === 'vendido', 'el listado dice que está vendido');

  let x = await pedir({ url: `/api/anuncios/${vendido}` });
  comprobar(x.codigo === 200 && x.datos.anuncio.estado === 'vendido', `su ficha se ve (${x.codigo})`);
  comprobar(x.codigo === 200 && x.datos.anuncio.telefonos.length === 0, 'sin teléfonos: ya no hay nada que vender');
  x = await pedir({ url: `/api/anuncios/${vendidoVencido}` });
  comprobar(x.codigo === 404, `la del plazo cumplido da 404 (${x.codigo})`);
  x = await pedir({ url: `/api/anuncios/${vendido}`, cabeceras: S.comoVendedor });
  comprobar(x.codigo === 200 && x.datos.anuncio.telefonos.length > 0, 'el dueño sigue viendo sus teléfonos');
}

/* ── Editar un anuncio publicado (Victor, 2026-12-01) ─────────
   Precio, si acepta ofertas, descripción, condición y horas. Ni la
   marca, ni el modelo, ni las fotos: eso cambiaría el equipo y el
   anuncio ya está pagado para ese equipo. */
async function bloqueEditar() {
  console.log('\nEditar un anuncio publicado');
  const org = S.vendedor.org;
  const id = anuncio(org, { modelo: 'EDITABLE', precio: 1000000 });
  const ruta = `/api/anuncios/${id}/datos`;

  let x = await pedir({ metodo: 'PATCH', url: ruta, cabeceras: S.comoVendedor, cuerpo: {
    precio: 950000, modalidadPrecio: 'ofertas', descripcion: 'Rebajado, con cucharón nuevo.',
    condicion: 'Muy bueno', usoValor: 4200, modelo: 'OTRO', marca: 'komatsu',
  } });
  const a = db.anuncio(id);
  comprobar(x.codigo === 200 && a.precio === 950000 && a.modalidad_precio === 'ofertas'
    && a.descripcion === 'Rebajado, con cucharón nuevo.' && a.condicion === 'Muy bueno' && a.uso_valor === 4200,
  `el dueño cambia precio, ofertas, descripción, condición y horas (${x.codigo})`);
  comprobar(a.modelo === 'EDITABLE' && a.marca === 'caterpillar', 'la marca y el modelo no se tocan');

  x = await pedir({ metodo: 'PATCH', url: ruta, cabeceras: S.comoVendedor, cuerpo: { precio: 0 } });
  comprobar(x.codigo === 400 && db.anuncio(id).precio === 950000, `un precio inválido es 400 y no cambia nada (${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cabeceras: S.comoVendedor, cuerpo: { usoValor: -5 } });
  comprobar(x.codigo === 400, `horas negativas: 400 (${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cabeceras: S.comoVendedor, cuerpo: {} });
  comprobar(x.codigo === 400, `sin nada que cambiar: 400 (${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cabeceras: S.comoAjeno, cuerpo: { precio: 1 } });
  comprobar(x.codigo === 404 && db.anuncio(id).precio === 950000, `otra cuenta no puede: 404 (${x.codigo})`);
  x = await pedir({ metodo: 'PATCH', url: ruta, cuerpo: { precio: 1 } });
  comprobar(x.codigo === 401, `sin sesión: 401 (${x.codigo})`);
}

/* ── Escribir al vendedor desde la ficha (2026-12) ───────────
   El mensaje le llega al anunciante por correo, con «responder a» el
   comprador; la dirección del anunciante nunca sale. */
async function bloqueMensaje() {
  console.log('\nEscribir al vendedor');
  const correoMod = require('./correo');
  const real = correoMod.enviarMensajeAnunciante;
  const enviados = [];
  correoMod.enviarMensajeAnunciante = (m) => { enviados.push(m); return Promise.resolve({ entregado: true }); };
  try {
    const id = anuncio(S.vendedor.org, { modelo: 'CONMENSAJE', precio: 1200000 });
    const ruta = `/api/anuncios/${id}/mensaje`;
    const bueno = { nombre: 'Comprador Uno', correo: 'comprador@ejemplo.test', telefono: '8095551234',
      mensaje: '¿Tiene el registro de mantenimiento?', ms_formulario: 9000 };

    let x = await pedir({ metodo: 'POST', url: ruta, cuerpo: bueno, cabeceras: { 'cf-connecting-ip': '200.1.1.1' } });
    const m = enviados[0];
    comprobar(x.codigo === 201 && enviados.length === 1 && m.para === 'vendedor@ejemplo.test'
      && m.de.correo === 'comprador@ejemplo.test', `llega al dueño con el correo del comprador (${x.codigo})`);
    comprobar(!JSON.stringify(x.datos).includes('vendedor@ejemplo.test'), 'la respuesta no enseña el correo del vendedor');

    x = await pedir({ metodo: 'POST', url: ruta, cuerpo: { ...bueno, correo: 'no-es-correo' }, cabeceras: { 'cf-connecting-ip': '200.1.1.2' } });
    comprobar(x.codigo === 400 && enviados.length === 1, `sin correo válido: 400 (${x.codigo})`);
    x = await pedir({ metodo: 'POST', url: ruta, cuerpo: { ...bueno, mensaje: 'hola' }, cabeceras: { 'cf-connecting-ip': '200.1.1.3' } });
    comprobar(x.codigo === 400, `mensaje demasiado corto: 400 (${x.codigo})`);
    x = await pedir({ metodo: 'POST', url: ruta, cuerpo: { ...bueno, sitio_web: 'spam.example' }, cabeceras: { 'cf-connecting-ip': '200.1.1.4' } });
    comprobar(x.codigo === 201 && enviados.length === 1, 'la trampa contesta como si nada y no manda nada');
    x = await pedir({ metodo: 'POST', url: '/api/anuncios/no-existe/mensaje', cuerpo: bueno, cabeceras: { 'cf-connecting-ip': '200.1.1.5' } });
    comprobar(x.codigo === 404, `anuncio inexistente: 404 (${x.codigo})`);

    let ultimo = 0;
    for (let i = 0; i < 7; i++) {
      ultimo = (await pedir({ metodo: 'POST', url: ruta, cuerpo: bueno, cabeceras: { 'cf-connecting-ip': '200.1.1.9' } })).codigo;
    }
    comprobar(ultimo === 429, `tope por conexión (${ultimo})`);
  } finally {
    correoMod.enviarMensajeAnunciante = real;
  }
}

(async () => {
  console.log('\nMercaMaquinarias · comprobaciones del catálogo\n');
  sembrar();
  await bloqueMoneda();
  await bloqueDisponibilidad();
  await bloqueCondiciones();
  await bloquePaginacion();
  await bloquePortales();
  await bloqueVendido();
  await bloqueEditar();
  await bloqueMensaje();

  console.log(`\n${bien} bien, ${mal} mal`);
  process.exit(mal ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
