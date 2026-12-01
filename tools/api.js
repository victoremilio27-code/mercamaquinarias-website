/**
 * api.js — API HTTP de MercaMaquinarias. Sin dependencias.
 *
 * La monta serve.js bajo /api. Cada ruta valida su entrada, llama a
 * db.js y devuelve JSON. Aquí no hay SQL: solo reglas de negocio,
 * permisos y forma de la respuesta.
 *
 * Convenios:
 *  · Sesión por cookie httpOnly con un testigo aleatorio.
 *  · Los errores salen como { error: 'texto' } con su código HTTP.
 *  · El dinero viaja en pesos enteros, igual que se guarda.
 */

const db = require('./db');
const correo = require('./correo');
const fotos = require('./fotos');
const videos = require('./videos');
const documentos = require('./documentos');
const chat = require('./chat');

/* El cálculo del importe es el MISMO módulo que carga el navegador.
   La cifra que se enseña y la que se cobra salen de la misma función:
   ya pasó una vez que el precio viviera solo en el JavaScript y la
   página anunciara un plan sin costo mientras el servidor cobraba. */
const precios = require('../assets/precios.js');
const servicios = require('../assets/servicios.js');
const especificacionesCatalogo = require('../assets/especificaciones.js');

/* Las versiones de los documentos legales, también compartidas con el
   navegador. La casilla del formulario y la comprobación de aquí tienen
   que hablar de la misma versión, o se pediría aceptar una cosa y se
   guardaría constancia de otra. */
const legales = require('../assets/legales.js');
const facturas = require('./facturas');
const pagos = require('./pagos');
const transferencia = require('./transferencia');
const cardnet = require('./cardnet');
const lote = require('./lote');
const alertas = require('./alertas');
const { estadoDelSistema } = require('./estado');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/* CardNet, igual que la transferencia: si alguien lo pidió (`lab` o
   `produccion`) y aun así no está encendido, es porque falta una llave o
   está mal escrita, y el sitio seguiría cobrando por otro método sin que
   nadie lo notara. Se avisa una vez al arrancar, con los NOMBRES de lo
   que falta y nunca con sus valores: son llaves. */
if (['lab', 'produccion'].includes(String(process.env.MERCA_CARDNET || '').trim())
  && cardnet.faltantes().length) {
  console.warn(`cardnet: faltan o no validan ${cardnet.faltantes().join(', ')}. CardNet queda apagado.`);
}

/* La transferencia se apaga sola si falta un dato o uno no valida, y
   eso es lo correcto con la cuenta a medias. Pero un error de tecleo
   en el VPS la apagaría en silencio y el sitio seguiría cobrando con
   demo sin que nadie lo notara. Si hay alguna variable puesta y aun
   así no está encendida, se avisa una vez al arrancar, con los
   NOMBRES de lo que falta: los valores son datos bancarios y no van
   al registro del servidor.

   Una variable vacía cuenta como no puesta: es como quedan en el
   archivo de entorno mientras la cuenta no existe, y ahí apagada es
   lo que se quiere. */
if (Object.keys(process.env).some((k) => k.startsWith('MERCA_TRANSFERENCIA_') && String(process.env[k]).trim())
  && transferencia.faltantes().length) {
  console.warn(`transferencia: apagada; faltan o no validan ${transferencia.faltantes().join(', ')}`);
}

/* En producción sin ningún cobro de verdad, toda compra con importe
   responde 503 (`pagos.metodosDeCobro`, FISCAL-1 de la auditoría
   2026-10). Es lo seguro, pero el sitio deja de vender: que se lea en
   el registro al arrancar, también cuando se apagó con
   MERCA_TRANSFERENCIA=0, que el aviso de arriba no cubre. */
if (process.env.NODE_ENV === 'production' && !pagos.metodosDeCobro().length) {
  console.warn('pagos: no hay ningún método de cobro (ni transferencia ni CardNet); las compras con importe responden 503.');
}

const { ITBIS } = precios;
const COOKIE = 'te_sesion';
const COOKIE_EQUIPO = 'te_equipo';

/* Topes de las operaciones sensibles. Son deliberadamente bajos: un
   humano no pide seis códigos en diez minutos, un guion sí. */
const LIMITES = {
  codigos:  { tope: 5,  minutos: 15 },   // códigos pedidos por correo
  acceso:   { tope: 10, minutos: 15 },   // contraseñas probadas por IP
  registro: { tope: 5,  minutos: 60 },   // cuentas creadas por IP

  /* Cada mensaje del asistente cuesta dinero de verdad, así que el
     tope es más generoso que los de arriba pero existe: una consulta
     normal se resuelve en cinco o seis preguntas, y treinta en un
     cuarto de hora ya no es una persona con una duda. */
  chat:     { tope: 30, minutos: 15 },

  /* La única ruta de escritura que va sin sesión. El tope es alto a
     propósito —quien recorre el catálogo genera una vista por ficha—
     pero existe: sin él, un guion infla las métricas de cualquier
     anuncio y llena la tabla de eventos en una tarde. */
  eventos:  { tope: 300, minutos: 15 },
};

/* ── Utilidades de transporte ───────────────────────────── */

function responder(res, codigo, cuerpo, cabeceras = {}) {
  const datos = JSON.stringify(cuerpo);
  res.writeHead(codigo, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...cabeceras,
  });
  res.end(datos);
}

/* `extra` sirve para que el sitio pueda hacer algo con el error además
   de enseñarlo: por ejemplo, saber QUÉ documentos faltan por aceptar y
   ofrecer aceptarlos ahí mismo en vez de dejar al usuario buscando. */
const fallo = (res, codigo, texto, extra) =>
  responder(res, codigo, { error: texto, ...(extra || {}) });

function leerCuerpo(req) {
  return new Promise((resolver, rechazar) => {
    /* Los trozos se guardan como Buffer y se unen AL FINAL.

       Antes se concatenaban a una cadena según llegaban, y eso
       convierte cada trozo a texto por separado: un carácter UTF-8 que
       caiga a caballo entre dos trozos se parte y se decodifica como
       dos signos de interrogación. En un sitio en español, con anuncios
       que viajan con ocho fotos dentro del JSON, «Excavación» se
       guardaba corrupta. Y no saltaba ninguna excepción, porque los
       bytes que dan estructura al JSON son todos ASCII: el anuncio se
       publicaba con la descripción rota y nadie sabía por qué. */
    const trozos = [];
    let tamano = 0;
    req.on('data', (trozo) => {
      tamano += trozo.length;
      // Las fotos viajan como data URL dentro del JSON; 25 MB cubre
      // veinte imágenes ya reducidas en el navegador y corta de raíz
      // un envío que quiera agotar la memoria del proceso.
      if (tamano > 25 * 1024 * 1024) {
        rechazar(Object.assign(new Error('Cuerpo demasiado grande'), { codigo: 413 }));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => {
      if (!trozos.length) return resolver({});
      const datos = Buffer.concat(trozos).toString('utf8');
      if (!datos) return resolver({});
      try {
        const cuerpo = JSON.parse(datos);
        if (!cuerpo || Array.isArray(cuerpo) || typeof cuerpo !== 'object') {
          return rechazar(Object.assign(new Error('El cuerpo debe ser un objeto JSON'), { codigo: 400 }));
        }
        resolver(cuerpo);
      } catch (e) {
        rechazar(e.codigo ? e : Object.assign(new Error('JSON inválido'), { codigo: 400 }));
      }
    });
    req.on('error', rechazar);
  });
}

function leerCookies(req) {
  const crudo = req.headers.cookie || '';
  const salida = {};
  crudo.split(';').forEach((par) => {
    const i = par.indexOf('=');
    if (i <= 0) return;
    try {
      salida[par.slice(0, i).trim()] = decodeURIComponent(par.slice(i + 1).trim());
    } catch {
      /* Una cookie ajena con un porcentaje incompleto hacía lanzar
         decodeURIComponent y dejaba toda la API en 500 hasta borrarla. */
    }
  });
  return salida;
}

/* `Secure` solo cuando el sitio corre sobre HTTPS: en desarrollo, por
   http://localhost, el navegador descartaría la cookie y no se podría
   iniciar sesión. */
const SEGURA = process.env.MERCA_HTTPS === '1' ? '; Secure' : '';

const cookieSesion = (testigo, dias = 30) =>
  `${COOKIE}=${testigo}; Path=/; HttpOnly; SameSite=Lax${SEGURA}; Max-Age=${dias * 24 * 3600}`;

const cookieEquipo = (testigo, dias = 60) =>
  `${COOKIE_EQUIPO}=${testigo}; Path=/; HttpOnly; SameSite=Lax${SEGURA}; Max-Age=${dias * 24 * 3600}`;

/* Quién pide, para los límites por origen.

   Delante del servidor hay dos intermediarios: Cloudflare y nginx.
   `CF-Connecting-IP` la escribe Cloudflare con la IP real del
   visitante y la sustituye siempre. Pero se podía llegar al VPS
   saltándose Cloudflare, y nginx reenviaba la cabecera tal cual: quien
   entrara directo se la inventaba en cada petición (#169). Ahora nginx
   solo se la cree si la conexión viene de un rango de Cloudflare
   (deploy/nginx-cloudflare.conf) y si no, manda la IP real de la
   conexión con el mismo nombre; el cortafuegos además cierra 80/443 a
   todo lo que no sea Cloudflare. Aquí no hace falta cambiar nada: la
   cabecera que llega ya es de fiar.

   De X-Forwarded-For se toma el ÚLTIMO elemento, nunca el primero.
   Esa cabecera se acumula por la izquierda: el primer valor es el
   que puso quien llama, de modo que bastaba con inventarse uno
   distinto en cada petición para anular TODOS los topes del sitio
   —contraseñas, altas de cuenta, códigos y el asistente, que cuesta
   dinero—. El último es el que añadió el proxy de casa. */
const origen = (req) => {
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const cadena = String(req.headers['x-forwarded-for'] || '')
    .split(',').map((x) => x.trim()).filter(Boolean);
  return cadena[cadena.length - 1] || req.socket.remoteAddress || 'desconocido';
};

/* La clave de los TOPES por origen (auditoría 2026-10, SEG-PERMISOS-08).
   Una IPv4 cuenta por sí sola; una IPv6, por su /64: todo proveedor da
   un /64 entero a cada cliente (2^64 direcciones), y con la dirección
   completa como clave cada petición estrenaba contador. Así salieron 100
   altas y 100 correos de verificación a direcciones ajenas en 5 s, que
   es la cuota de Brevo y con ella los códigos de todo el sitio. Solo
   para `db.permitir`: lo que se guarda (aceptaciones, bitácora) sigue
   siendo `origen(req)`, la dirección entera. */
function claveDeIp(direccion) {
  const ip = String(direccion || '').toLowerCase().split('%')[0];
  const mapeada = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapeada) return mapeada[1];
  if (!ip.includes(':')) return ip;
  const [izquierda, derecha] = ip.split('::');
  const izq = izquierda ? izquierda.split(':') : [];
  const der = derecha === undefined ? [] : (derecha ? derecha.split(':') : []);
  const faltan = 8 - izq.length - der.length;
  if (derecha === undefined ? izq.length !== 8 : faltan < 0) return ip;
  const grupos = [...izq, ...Array(derecha === undefined ? 0 : faltan).fill('0'), ...der];
  return `${grupos.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
const claveDeOrigen = (req) => claveDeIp(origen(req));

const equipoDescrito = (req) => String(req.headers['user-agent'] || '').slice(0, 200);

/* ── Sesión y permisos ──────────────────────────────────── */

function contexto(req) {
  const testigo = leerCookies(req)[COOKIE];
  const s = db.sesion(testigo);
  if (!s) return null;
  const org = db.organizacionDe(s.usuario_id);
  /* `esAdmin` viene de la propia consulta de sesión, que ya une con
     usuarios: no cuesta una consulta más. Faltaba, y dos comprobaciones
     de comprobantes lo leían igualmente —`ctx.usuario.esAdmin`— contra
     un campo que no existía. Siempre daba undefined, así que el
     administrador recibía un 404 al abrir el PDF de cualquier
     comprobante que no fuera de su propia organización. */
  return {
    testigo,
    usuario: { id: s.usuario_id, correo: s.correo, nombre: s.nombre, esAdmin: !!s.es_admin },
    organizacion: org,
  };
}

/* Envuelve las rutas que exigen sesión. Devuelve 401 en vez de
   redirigir: quien llama es JavaScript, no un navegador siguiendo
   enlaces. */
const conSesion = (manejador) => (req, res, ctx, ...resto) => {
  if (!ctx) return fallo(res, 401, 'Necesita iniciar sesión');
  return manejador(req, res, ctx, ...resto);
};

/* Solo el personal de MercaMaquinarias. La marca `es_admin` no se concede
   desde ninguna pantalla: se pone con tools/admin.js. Se comprueba
   contra la base en cada petición y no contra la cookie, para que
   quitar el permiso tenga efecto inmediato.

   Responde 404 y no 403: quien no es administrador no debe enterarse
   siquiera de que estas rutas existen. */
const conAdmin = (manejador) => conSesion((req, res, ctx, ...resto) => {
  const u = db.usuarioPorId(ctx.usuario.id);
  if (!u || !u.es_admin) return fallo(res, 404, 'No existe');
  return manejador(req, res, ctx, ...resto);
});

/* Esta lectura operativa sí distingue una sesión válida sin permiso: el
   contrato de la consola necesita separar 401 de 403 sin relajar la misma
   marca `es_admin` que protege el resto de las lecturas administrativas. */
const verEstadoDelSistema = conSesion((req, res, ctx) => {
  const u = db.usuarioPorId(ctx.usuario.id);
  if (!u || !u.es_admin) return fallo(res, 403, 'No tiene permiso');

  const raiz = path.resolve(__dirname, '..');
  const carpetaRespaldos = process.env.MERCA_RESPALDOS || path.join(raiz, '.tmp', 'respaldos');
  const carpetas = {
    fotos: process.env.MERCA_FOTOS || path.join(raiz, '.tmp', 'fotos'),
    videos: process.env.MERCA_VIDEOS || path.join(raiz, '.tmp', 'videos'),
    documentos: process.env.MERCA_DOCUMENTOS || path.join(raiz, '.tmp', 'documentos'),
    facturas: process.env.MERCA_FACTURAS || path.join(raiz, '.tmp', 'facturas'),
  };
  /* Son las mismas carpetas de trabajo que sus módulos crean al escribir.
     Prepararlas aquí evita que una instalación todavía vacía convierta su
     ruta absoluta en parte del diagnóstico que recibe el navegador. */
  for (const carpeta of [carpetaRespaldos, ...Object.values(carpetas)]) {
    fs.mkdirSync(carpeta, { recursive: true });
  }
  const estado = estadoDelSistema({
    archivoBase: process.env.MERCA_DB || path.join(raiz, 'db', 'mercamaquinarias.db'),
    carpetaRespaldos,
    carpetas,
    metodosPago: pagos.metodosDeCobro(),
    produccion: process.env.NODE_ENV === 'production',
  });
  return responder(res, 200, { ...estado, generado: new Date().toISOString() },
    { 'Cache-Control': 'no-store' });
});

/* Escrituras de un administrador EN NOMBRE DE otra organización.
   Decisión de Victor del 2026-09-25 (ADMIN-05): toda escritura de admin
   sobre otra organización queda en la bitácora, con quién, cuándo, desde
   qué IP y qué cambió. Una ruta así va envuelta aquí o no se hace.

   Es conAdmin (sigue respondiendo 404 a quien no lo es) más un
   `ctx.enNombreDe(idOrganizacion, { objetoTipo, objetoId, motivo }, escribir)`
   que llama a db.enNombreDe con el administrador de la sesión, la acción
   fija de este envoltorio y la IP de origen(req). El manejador no recibe
   esos tres datos como parámetro, así que no puede falsearlos.

   La función devuelta lleva `bitacora = accion`: es lo que lee la guarda
   de tools/probar-bitacora.js al recorrer RUTAS, que falla si una ruta de
   escritura de /api/admin/ ni pasa por aquí ni está declarada en
   ESCRITURAS_ADMIN_PROPIAS. La fase 7 montó la edición de la página del
   dealer, la revisión de la serie y el directorio bajo /api/admin/, así
   que la guarda las cubre sin ensancharla; una ruta futura en nombre de
   otro que NO cuelgue de /api/admin/ tiene que ensanchar la guarda en el
   mismo cambio. */
function conAdminEnNombreDe(accion, manejador) {
  // Falla al arrancar, no en la primera petición de un administrador.
  if (!Object.prototype.hasOwnProperty.call(db.ACCIONES_BITACORA, accion)) {
    throw new Error(`conAdminEnNombreDe: acción «${accion}» fuera de ACCIONES_BITACORA`);
  }
  const envuelto = conAdmin((req, res, ctx, ...resto) => {
    const enNombreDe = (idOrganizacion, { objetoTipo, objetoId, motivo } = {}, escribir) =>
      db.enNombreDe({
        idAdmin: ctx.usuario.id,
        idOrganizacion,
        accion,
        objetoTipo,
        objetoId,
        motivo,
        ip: origen(req),
      }, escribir);
    return manejador(req, res, { ...ctx, enNombreDe }, ...resto);
  });
  envuelto.bitacora = accion;
  return envuelto;
}

/* ── Validación ─────────────────────────────────────────── */

const texto = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
const entero = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const correoValido = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim());

/* El RNC dominicano tiene 9 dígitos. Se acepta escrito con guiones y
   se guarda solo con dígitos para que dos formatos del mismo número no
   burlen el control de duplicados.

   Antes también se admitían 11 dígitos, que es una cédula. Ya no: la
   cuenta de dealer es para empresas constituidas, y aceptar la cédula
   de una persona convertía la comprobación en un trámite sin valor. */
function rncValido(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length === 9 ? d : null;
}

/* El RNC nunca sale entero hacia el navegador, ni siquiera al dueño de
   la cuenta: se enseñan los últimos cuatro dígitos, suficientes para
   que reconozca cuál tiene registrado. Entero solo se ve en las rutas
   de administración y en el correo de revisión. */
const rncEnmascarado = (rnc) => (rnc ? `•••••${String(rnc).slice(-4)}` : null);

const telefonoValido = (v) => String(v || '').replace(/\D/g, '').length === 10;

/* El celular que se pide al registrarse es el de la PERSONA que abre la
   cuenta: es el que recibe los códigos por SMS. En el país el prefijo no
   distingue un celular de un fijo, así que aquí solo se exige un número
   dominicano de 10 dígitos; que de verdad sea un celular lo prueba la
   verificación por código. */
const MENSAJE_CELULAR = 'Indique su celular: 10 dígitos que empiecen por 809, 829 o 849';

/* ── Rutas: cuenta ──────────────────────────────────────── */

/* Fuerza mínima de la contraseña. No se exigen símbolos raros —eso
   produce contraseñas cortas llenas de sustituciones previsibles—
   sino longitud, que es lo que de verdad cuesta romper. */
function claveDebil(clave, correoUsuario) {
  const v = String(clave || '');
  if (v.length < 10) return 'La contraseña debe tener al menos 10 caracteres';
  if (/^\d+$/.test(v)) return 'La contraseña no puede ser solo números';
  // Se compara con la parte local del correo, pero solo si es lo
  // bastante larga: con un correo tipo "a@…" cualquier contraseña que
  // lleve una "a" quedaría rechazada.
  const usuarioCorreo = String(correoUsuario || '').split('@')[0].toLowerCase();
  if (usuarioCorreo.length >= 4 && v.toLowerCase().includes(usuarioCorreo)) {
    return 'La contraseña no puede contener su correo';
  }
  const comunes = ['contrasena', 'password', '12345678', 'qwerty', 'mercamaquinarias', 'administrador'];
  if (comunes.some((p) => v.toLowerCase().includes(p))) return 'Esa contraseña es demasiado común';
  return null;
}

/* Emite un código y lo manda. La respuesta NUNCA dice si el correo
   existe: eso convertiría la pantalla en un detector de cuentas. */
function emitirCodigo({ correo: destino, tipo, idUsuario, nombre }) {
  if (!db.permitir(`codigo:${destino}`, LIMITES.codigos.tope, LIMITES.codigos.minutos)) {
    return { limitado: true };
  }
  const { codigo, minutos } = db.crearCodigo({ correo: destino, tipo, idUsuario });
  correo.enviarCodigo({ para: destino, codigo, tipo, nombre, minutos });
  return { limitado: false, minutos };
}

const MENSAJE_CODIGOS_LIMITADOS = 'Ya le enviamos varios códigos en los últimos 15 minutos. '
  + 'Use el último que recibió o espere unos minutos.';

/* Qué se le dice a quien falla un código. Lo comparten `verificar` y la
   confirmación del cambio de correo: los mismos motivos, las mismas frases. */
function mensajeDeCodigo(r) {
  const mensajes = {
    inexistente: 'No hay ningún código pendiente. Solicite uno nuevo.',
    vencido: 'El código venció. Solicite uno nuevo.',
    agotado: 'Demasiados intentos con ese código. Solicite uno nuevo.',
    usado: 'Ese código ya se utilizó.',
    incorrecto: r.restantes > 0
      ? `Código incorrecto. Le quedan ${r.restantes} ${r.restantes === 1 ? 'intento' : 'intentos'}.`
      : 'Código incorrecto. Solicite uno nuevo.',
  };
  return mensajes[r.motivo] || 'Código incorrecto';
}

async function registro(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);

  if (!db.permitir(`registro:${claveDeOrigen(req)}`, LIMITES.registro.tope, LIMITES.registro.minutos)) {
    return fallo(res, 429, 'Demasiadas cuentas creadas desde esta conexión. Inténtelo más tarde.');
  }

  if (!correoValido(c.correo)) return fallo(res, 400, 'Escriba un correo válido');
  const debil = claveDebil(c.clave, c.correo);
  if (debil) return fallo(res, 400, debil);
  if (!texto(c.nombre, 120)) return fallo(res, 400, 'Escriba su nombre');
  const celular = db.celularRd(c.telefono);
  if (!celular) return fallo(res, 400, MENSAJE_CELULAR);

  const esDealer = c.tipo === 'dealer';
  let rnc = null;
  let solicitud = null;
  if (esDealer) {
    // Una cuenta de empresa sin dirección ni teléfono no sirve: su
    // página pública quedaría sin forma de visitarla ni de llamar. El
    // teléfono de la empresa es opcional (si falta, la base usa el celular
    // de quien abre la cuenta); puede ser un fijo de cualquier área, por
    // eso aquí basta con que tenga 10 dígitos.
    if (!texto(c.empresa, 160)) return fallo(res, 400, 'Escriba la razón social de la empresa');
    rnc = rncValido(c.rnc);
    if (!rnc) return fallo(res, 400, 'El RNC de la empresa tiene 9 dígitos');
    if (c.telefonoEmpresa && !telefonoValido(c.telefonoEmpresa)) {
      return fallo(res, 400, 'El teléfono principal de la empresa debe tener 10 dígitos');
    }
    if (!texto(c.direccion, 200) || String(c.direccion).trim().length < 8) {
      return fallo(res, 400, 'Indique la dirección de la oficina principal');
    }
    if (!texto(c.provincia, 60)) return fallo(res, 400, 'Indique la provincia de la oficina principal');

    // Quién responde por la empresa. Es la persona con la que el
    // administrador habla si algo del expediente no cuadra, así que se
    // pide aparte de quien abre la cuenta.
    if (!texto(c.encargado, 120)) return fallo(res, 400, 'Indique el nombre del encargado o representante');

    solicitud = {
      nombreComercial: texto(c.nombreComercial, 160),
      aniosOperando: entero(c.aniosOperando),
      encargado: texto(c.encargado, 120),
      cargo: texto(c.cargo, 80),
      equiposInventario: entero(c.equiposInventario),
      equiposPublicar: entero(c.equiposPublicar),
      tiposEquipo: texto(c.tiposEquipo, 300),
      origen: texto(c.origen, 120),
      comentario: texto(c.comentario, 1000),
    };
  }

  /* La aceptación de las condiciones se comprueba AQUÍ, no solo en el
     navegador. Una casilla marcada en el formulario no prueba nada:
     quien llame a esta ruta directamente se la salta, y entonces el
     sitio tendría cuentas sin constancia de haber aceptado nada, que es
     justo lo que la tabla existe para evitar.

     Se exige la versión vigente de cada documento obligatorio. Mandar
     una versión antigua no vale: sería constancia de haber aceptado un
     texto que ya no es el que rige. */
  const aceptado = (c.acepta && typeof c.acepta === 'object') ? c.acepta : {};
  const faltan = legales.OBLIGATORIOS.filter((d) => aceptado[d.id] !== d.version);
  if (faltan.length) {
    return fallo(res, 400,
      `Debe aceptar ${faltan.map((d) => d.nombre).join(' y ')} para crear la cuenta`);
  }

  if (db.usuarioPorCorreo(c.correo)) return fallo(res, 409, 'Ya existe una cuenta con ese correo');

  let idUsuario;
  let idOrg;
  const claveCifrada = await db.cifrarClaveAsync(c.clave);
  try {
    ({ idUsuario, idOrg } = db.crearCuenta({
      correo: c.correo,
      clave: c.clave,
      claveCifrada,
      nombre: texto(c.nombre, 120),
      telefono: celular,
      telefonoEmpresa: esDealer ? (texto(c.telefonoEmpresa, 40) || null) : null,
      tipo: esDealer ? 'dealer' : 'particular',
      empresa: texto(c.empresa, 160),
      rnc,
      direccion: texto(c.direccion, 200),
      provincia: texto(c.provincia, 60),
      municipio: texto(c.municipio, 60),
      solicitud,
    }));
  } catch (e) {
    if (String(e.message).includes('UNIQUE') && String(e.message).includes('rnc')) {
      return fallo(res, 409, 'Ese RNC ya está registrado por otra cuenta');
    }
    throw e;
  }

  /* Se anota la aceptación en cuanto la cuenta existe, antes de nada
     más: si algo fallara después, es preferible una cuenta con la
     constancia guardada que una cuenta sin ella. */
  for (const d of legales.OBLIGATORIOS) {
    db.registrarAceptacion({
      usuarioId: idUsuario,
      documento: d.id,
      version: d.version,
      ip,
      userAgent: req.headers['user-agent'],
    });
  }

  /* De dónde llegó (plan de publicidad). Un origen raro se descarta en
     `anotarOrigen` sin tocar el registro: medir no puede romper altas. */
  if (c.origenWeb && typeof c.origenWeb === 'object') db.anotarOrigen(idOrg, c.origenWeb);

  // El expediente completo va al equipo que revisa. Se manda aquí y no
  // al verificar el correo porque `enviar` no lanza nunca: si el correo
  // falla, la solicitud sigue en la base y se ve en el panel.
  if (esDealer) avisarSolicitudDealer(idOrg);

  // La cuenta existe pero todavía no hay sesión: primero el código.
  const emitido = emitirCodigo({ correo: c.correo, tipo: 'verificacion', idUsuario, nombre: texto(c.nombre, 120) });
  if (emitido.limitado) return fallo(res, 429, MENSAJE_CODIGOS_LIMITADOS);

  return responder(res, 201, {
    verificacion: 'verificacion',
    correo: String(c.correo).trim().toLowerCase(),
    mensaje: esDealer
      ? 'Le enviamos un código de 6 dígitos para confirmar su correo. Después revisaremos los datos de la empresa.'
      : 'Le enviamos un código de 6 dígitos para confirmar su correo.',
  });
}

async function entrar(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);
  const correoNormalizado = String(c.correo || '').trim().toLowerCase();

  /* Un solo mensaje para los dos topes (IP y cuenta): si fueran distintos,
     comparar las respuestas diría qué tope saltó y, con él, algo de la
     cuenta. Y ya no culpa a «esta conexión», que no siempre era la causa. */
  const DEMASIADOS = 'Demasiados intentos. Espere unos minutos o recupere su contraseña.';
  if (!db.permitir(`acceso:${claveDeOrigen(req)}`, LIMITES.acceso.tope, LIMITES.acceso.minutos)) {
    return fallo(res, 429, DEMASIADOS);
  }
  const u = db.usuarioPorCorreo(correoNormalizado);

  /* Limpiar el tope por IP al acertar permitía que cualquier otra cuenta
     reiniciara también los intentos acumulados contra este correo.

     Auditoría 2026-10: ese tope por cuenta lo agota cualquiera con diez
     contraseñas falsas desde diez IP, y dejaba fuera al dueño aunque
     viniera con la correcta, desde su equipo de confianza y desde su IP.
     Desde un equipo recordado de ESA cuenta (`te_equipo`, que no se puede
     inventar) no se aplica; el de la IP, sí. */
  const equipoConocido = !!u && db.dispositivoDeConfianza(leerCookies(req)[COOKIE_EQUIPO], u.id);
  if (!equipoConocido
    && !db.permitir(`acceso-correo:${correoNormalizado}`, LIMITES.acceso.tope, LIMITES.acceso.minutos)) {
    return fallo(res, 429, DEMASIADOS);
  }
  const claveValida = await db.verificarClave(
    String(c.clave || ''), u && u.clave_hash, u && u.clave_sal);

  // Mismo mensaje para correo inexistente y contraseña incorrecta: si
  // se distinguen, la pantalla se convierte en un detector de qué
  // correos tienen cuenta.
  if (!u || !claveValida) {
    return fallo(res, 401, 'Correo o contraseña incorrectos');
  }

  db.limpiarIntentos(`acceso:${ip}`);
  db.limpiarIntentos(`acceso-correo:${correoNormalizado}`);

  // Correo sin confirmar: se retoma la verificación pendiente.
  if (!u.correo_verificado) {
    const emitido = emitirCodigo({ correo: u.correo, tipo: 'verificacion', idUsuario: u.id, nombre: u.nombre });
    if (emitido.limitado) return fallo(res, 429, MENSAJE_CODIGOS_LIMITADOS);
    return responder(res, 200, {
      verificacion: 'verificacion',
      correo: u.correo,
      mensaje: 'Su correo aún no está confirmado. Le enviamos un código nuevo.',
    });
  }

  // Equipo ya conocido: la contraseña basta. En uno nuevo, código.
  if (db.dispositivoDeConfianza(leerCookies(req)[COOKIE_EQUIPO], u.id)) {
    db.anularRecuperacionesDe(u.id, 'El titular entró a su cuenta');
    const testigo = db.abrirSesion(u.id);
    return responder(res, 200, sesionPublica(u.id), { 'Set-Cookie': cookieSesion(testigo) });
  }

  /* Equipo nuevo (D-16): el código puede ir al correo o al celular verificado.
     Todo esto está DESPUÉS de `verificarClave`: el SMS sale solo con la
     contraseña correcta (hace falta la contraseña Y la SIM, nunca la SIM sola)
     y las máscaras solo se enseñan a quien ya demostró la contraseña. La
     respuesta `elegir` no envía nada, porque cada SMS cuesta créditos. */
  const numero = db.normalizarNumero(u.telefono);
  if (c.via === 'sms') {
    if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);
    if (!u.telefono_verificado || !numero) return fallo(res, 400, MENSAJE_CELULAR_SIN_VERIFICAR);
    const r = await enviarSmsDeCuenta({ res, idUsuario: u.id, numero, proposito: 'acceso', ip });
    if (!r) return;
    return responder(res, 200, {
      verificacion: 'acceso',
      via: 'sms',
      correo: u.correo,
      destino: r.destino,
      minutos: r.minutos,
      mensaje: 'Le enviamos un código de acceso por SMS porque no reconocemos este equipo.',
    });
  }
  if (c.via !== 'correo' && correo.smsActivo() && u.telefono_verificado && numero) {
    return responder(res, 200, {
      verificacion: 'acceso',
      elegir: true,
      correo: u.correo,
      opciones: { correo: ocultarCorreo(u.correo), sms: ocultarNumero(numero) },
      mensaje: 'No reconocemos este equipo. Elija dónde quiere recibir el código de acceso.',
    });
  }

  const emitido = emitirCodigo({ correo: u.correo, tipo: 'acceso', idUsuario: u.id, nombre: u.nombre });
  if (emitido.limitado) return fallo(res, 429, MENSAJE_CODIGOS_LIMITADOS);
  return responder(res, 200, {
    verificacion: 'acceso',
    correo: u.correo,
    mensaje: 'Le enviamos un código de acceso porque no reconocemos este equipo.',
  });
}

/* Comprueba el código y abre la sesión. Es el único sitio por el que
   se entra tras un registro o desde un equipo nuevo. */
async function verificar(req, res) {
  const c = await leerCuerpo(req);
  const tipo = ['verificacion', 'acceso'].includes(c.tipo) ? c.tipo : 'verificacion';
  const destino = String(c.correo || '').trim().toLowerCase();

  if (!db.permitir(`verificar:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  let u;
  let numeroSms = null;
  if (c.via === 'sms') {
    // Solo el código de acceso (D-16): el SMS acompaña a la contraseña, que ya
    // se comprobó en `entrar` antes de que saliera el SMS.
    if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);
    if (c.tipo !== 'acceso') return fallo(res, 400, 'Código incorrecto');
    u = db.usuarioPorCorreo(destino);
    numeroSms = u ? db.normalizarNumero(u.telefono) : null;
    if (!u || !u.telefono_verificado || !numeroSms) {
      return fallo(res, 400, mensajeDeCodigo({ motivo: 'inexistente' }));
    }
    const rs = db.verificarCodigoTelefono({ idUsuario: u.id, numero: numeroSms, proposito: 'acceso', codigo: c.codigo });
    if (!rs.ok) return fallo(res, 400, mensajeDeCodigo(rs));
    /* DECISIÓN (2026-10-01): contraseña + SMS NO anula las solicitudes
       revisadas pendientes de la 10.1. Quien tenga la contraseña y una SIM
       duplicada no debe poder cerrar en silencio la única salida del dueño;
       soporte la coteja antes de aprobarla. Con el código al correo sí se
       anulan, como siempre. */
    avisarSolicitudesPendientes(u, 'entró desde un equipo nuevo con su contraseña y un código por SMS');
  } else {
    const r = db.verificarCodigo({ correo: destino, tipo, codigo: c.codigo });
    if (!r.ok) return fallo(res, 400, mensajeDeCodigo(r));

    u = db.usuarioPorId(r.usuario_id);
    if (!u) return fallo(res, 400, 'La cuenta ya no existe');
    // Entrar el titular anula lo que alguien pidió a sus espaldas (10.1).
    db.anularRecuperacionesDe(u.id, 'El titular entró a su cuenta');
  }

  if (tipo === 'verificacion' && c.via !== 'sms') {
    db.marcarCorreoVerificado(u.id);
    // Bienvenida solo al confirmar la cuenta, no en cada acceso desde
    // un equipo nuevo. Orienta sobre el siguiente paso, que es distinto
    // según se haya registrado como particular o como empresa.
    const org = db.organizacionDe(u.id);
    correo.enviarBienvenida({
      para: u.correo,
      nombre: u.nombre,
      esDealer: !!(org && org.tipo === 'dealer'),
    });
  }

  const cookies = [cookieSesion(db.abrirSesion(u.id))];
  if (c.recordar !== false) {
    cookies.push(cookieEquipo(db.recordarDispositivo(u.id, equipoDescrito(req))));
  }
  if (c.via === 'sms') correo.enviarAvisoAccesoSms({ para: u.correo, nombre: u.nombre, numero: numeroSms });
  return responder(res, 200, sesionPublica(u.id), { 'Set-Cookie': cookies });
}

/* Reenvío. Responde igual exista o no la cuenta. */
async function reenviar(req, res) {
  const c = await leerCuerpo(req);

  /* Tope por IP, que faltaba. El de `emitirCodigo` es por correo
     destino, así que no frena a quien recorre una lista de correos: con
     cinco por cuenta y cuarto de hora, un guion manda veinte avisos por
     hora a cada anunciante y de paso agota la cuota del proveedor, con
     lo que dejan de salir los códigos legítimos y los comprobantes. */
  if (!db.permitir(`reenviar:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiadas peticiones. Espere unos minutos.');
  }

  const tipo = ['verificacion', 'acceso', 'restablecer'].includes(c.tipo) ? c.tipo : 'verificacion';
  const u = db.usuarioPorCorreo(c.correo);

  /* Auditoría 2026-10 (SEG-PERMISOS-03): con los códigos de «acceso» y de
     «verificacion», `verificar` abre sesión. Reenviarlos a cualquiera
     dejaba entrar con solo el correo, sin contraseña y en silencio (sin el
     aviso ni el «no fui yo» de restablecer), y encadenado con `verificar`
     decía qué correos tienen cuenta. El de acceso solo se reenvía si hay
     uno vivo: alguien dio la contraseña hace minutos. El de verificación,
     solo a una cuenta que aún no lo está. La respuesta es la misma. */
  const procede = u && (tipo === 'restablecer'
    || (tipo === 'verificacion' && !u.correo_verificado)
    || (tipo === 'acceso' && db.hayCodigoVivo(u.correo, 'acceso')));
  // Sin 429 aunque se llegue al tope de códigos: aquí solo podría salir si
  // la cuenta existe, y probándolo se averiguaría qué correos hay registrados.
  if (procede) emitirCodigo({ correo: u.correo, tipo, idUsuario: u.id, nombre: u.nombre });

  return responder(res, 202, { mensaje: 'Si esa cuenta existe, le enviamos un código nuevo.' });
}

/* ── Recuperación de contraseña ─────────────────────────── */

async function recuperar(req, res) {
  const c = await leerCuerpo(req);

  /* El mismo tope por IP que su vecina, y por el mismo motivo: sin él,
     esta ruta sirve para mandarle a medio directorio un «alguien quiere
     cambiar su contraseña» cada quince minutos. */
  if (!db.permitir(`recuperar:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiadas peticiones. Espere unos minutos.');
  }

  // `via: 'sms'` se ignora (D-16): «Olvidé mi contraseña» es solo por correo;
  // el SMS nunca abre la cuenta por sí solo.
  if (!correoValido(c.correo)) return fallo(res, 400, 'Escriba un correo válido');

  const u = db.usuarioPorCorreo(c.correo);
  // Se responde lo mismo haya cuenta o no: es lo que impide averiguar
  // qué correos están registrados probándolos aquí uno a uno.
  if (u) emitirCodigo({ correo: u.correo, tipo: 'restablecer', idUsuario: u.id, nombre: u.nombre });

  return responder(res, 202, {
    verificacion: 'restablecer',
    correo: String(c.correo).trim().toLowerCase(),
    mensaje: 'Si esa cuenta existe, le enviamos un código para cambiar la contraseña.',
  });
}

async function restablecer(req, res) {
  const c = await leerCuerpo(req);
  const destino = String(c.correo || '').trim().toLowerCase();

  if (!db.permitir(`restablecer:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  const debil = claveDebil(c.clave, destino);
  if (debil) return fallo(res, 400, debil);

  const r = db.verificarCodigo({ correo: destino, tipo: 'restablecer', codigo: c.codigo });
  if (!r.ok) {
    return fallo(res, 400, r.motivo === 'vencido'
      ? 'El código venció. Solicite uno nuevo.'
      : 'Código incorrecto o vencido. Solicite uno nuevo.');
  }

  const u = db.usuarioPorId(r.usuario_id);
  if (!u) return fallo(res, 400, 'La cuenta ya no existe');

  const claveCifrada = await db.cifrarClaveAsync(c.clave);
  db.cambiarClave(u.id, c.clave, claveCifrada);
  // Cambiar la contraseña echa fuera a todo el mundo, incluido quien
  // hubiera entrado sin permiso. Es el sentido de recuperarla.
  db.cerrarTodoDe(u.id);
  db.marcarCorreoVerificado(u.id);
  db.anularRecuperacionesDe(u.id, 'El titular entró a su cuenta');
  const { testigoRevertir } = db.anotarCambioClave({ idUsuario: u.id, via: 'restablecer', ip: origen(req) });
  correo.enviarAvisoCambioClave({
    para: u.correo, nombre: u.nombre, enlaceNoFuiYo: enlaceNoFuiYoClave(testigoRevertir),
  });

  const testigo = db.abrirSesion(u.id);
  return responder(res, 200, sesionPublica(u.id), { 'Set-Cookie': cookieSesion(testigo) });
}

function salir(req, res, ctx) {
  if (ctx) db.cerrarSesion(ctx.testigo);
  return responder(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Max-Age=0` });
}

/* ── Cuenta con sesión: correo, contraseña y otras sesiones (10.1) ─── */

/* Cambiar el correo pide la contraseña actual (quien encuentra una
   sesión abierta no debe poder llevarse la cuenta) y un código enviado
   al correo NUEVO (prueba que la dirección existe y es de quien la
   escribe). Hasta confirmarlo, nada cambia. */
const pedirCambioCorreo = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`cambio-correo:${ctx.usuario.id}`, 5, 60)) {
    return fallo(res, 429, 'Demasiados intentos. Espere un rato antes de volver a pedirlo.');
  }

  const u = db.usuarioPorId(ctx.usuario.id);
  const claveValida = await db.verificarClave(
    String(c.clave || ''), u && u.clave_hash, u && u.clave_sal);
  if (!u || !claveValida) {
    return fallo(res, 401, 'La contraseña no es correcta');
  }
  if (!correoValido(c.correo)) return fallo(res, 400, 'Escriba un correo válido');
  const nuevo = String(c.correo).trim().toLowerCase();
  if (nuevo === u.correo) return fallo(res, 400, 'Ese ya es el correo de su cuenta');
  if (db.usuarioPorCorreo(nuevo)) return fallo(res, 409, 'Ese correo ya tiene una cuenta');

  const e = emitirCodigo({ correo: nuevo, tipo: 'cambio_correo', idUsuario: u.id, nombre: u.nombre });
  if (e.limitado) return fallo(res, 429, MENSAJE_CODIGOS_LIMITADOS);

  return responder(res, 202, {
    correo: nuevo,
    minutos: e.minutos,
    mensaje: `Le enviamos un código de 6 dígitos a ${nuevo}. Escríbalo para confirmar el cambio.`,
  });
});

const confirmarCambioCorreo = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`confirmar-correo:${ctx.usuario.id}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  const destino = String(c.correo || '').trim().toLowerCase();
  const r = db.verificarCodigo({ correo: destino, tipo: 'cambio_correo', codigo: c.codigo });
  if (!r.ok) return fallo(res, 400, mensajeDeCodigo(r));
  // El código se pidió desde OTRA cuenta: no vale para esta.
  if (r.usuario_id !== ctx.usuario.id) return fallo(res, 400, 'Código incorrecto');

  const u = db.usuarioPorId(ctx.usuario.id);
  const cambio = db.cambiarCorreo({
    idUsuario: u.id, nuevo: destino, via: 'usuario', ip: origen(req),
    verificado: true, conReversion: true,
  });
  db.cerrarOtrasDe(u.id, ctx.testigo);
  db.anularRecuperacionesDe(u.id, 'El titular cambió su correo');

  correo.enviarAvisoCambioCorreo({
    para: cambio.anterior, nombre: u.nombre, nuevo: cambio.nuevo,
    enlaceRevertir: `${correo.SITIO}/cuenta.html?revertir=${cambio.testigoRevertir}`,
  });
  correo.enviarCorreoCambiado({ para: cambio.nuevo, nombre: u.nombre });

  return responder(res, 200, sesionPublica(u.id));
});

/* «No fui yo». Sin sesión: quien lo usa es el dueño al que ya le quitaron
   la cuenta. El testigo es de 32 bytes al azar y solo sirve una vez; el
   efecto se aplica con POST, nunca con el GET del enlace, porque los
   antivirus de correo abren los enlaces por su cuenta. */
async function revertirCorreo(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);
  if (!db.permitir(`revertir:${claveDeOrigen(req)}`, 10, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  const testigo = String(c.testigo || '');
  if (!/^[0-9a-f]{64}$/.test(testigo)) return fallo(res, 400, 'El enlace no es válido o ya se usó');

  const r = db.revertirCambioCorreo(testigo, ip);
  if (!r.ok) {
    if (r.motivo === 'vencido') return fallo(res, 400, 'El enlace venció. Escríbanos a soporte para recuperar su cuenta.');
    if (r.motivo === 'ocupado') return fallo(res, 409, 'Ese correo ya lo usa otra cuenta. Escríbanos a soporte');
    return fallo(res, 400, 'El enlace no es válido o ya se usó');
  }

  const u = db.usuarioPorId(r.idUsuario);
  // Quien tomó la cuenta pudo haber puesto su contraseña y abierto
  // sesiones: se cierra todo y se deja una contraseña que nadie conoce.
  db.cerrarTodoDe(u.id);
  db.anularClave(u.id);
  db.anularRecuperacionesDe(u.id, 'El titular revirtió el cambio de correo');
  emitirCodigo({ correo: u.correo, tipo: 'restablecer', idUsuario: u.id, nombre: u.nombre });

  return responder(res, 200, {
    verificacion: 'restablecer',
    correo: u.correo,
    mensaje: 'Su cuenta volvió a este correo. Le enviamos un código para crear una contraseña nueva.'
      + (r.telefonoQuitado
        ? ' Por seguridad, quitamos el celular verificado de su cuenta: verifíquelo de nuevo desde su Panel.'
        : ''),
  });
}

/* Enlace de un solo uso del aviso de contraseña cambiada. El efecto se aplica
   con POST al pulsar en la página, nunca con el GET del enlace: los
   antivirus de correo abren los enlaces por su cuenta. */
const enlaceNoFuiYoClave = (testigo) => `${correo.SITIO}/cuenta.html?revertir-clave=${testigo}`;

/* «No fui yo» del cambio de contraseña (D-16). Sin sesión: quien pulsa es el
   dueño del correo. Quien cambió la contraseña pudo hacerlo con una sesión
   robada más la SIM, por eso además se quita el celular verificado (lo hace
   `revertirCambioClave`). Se cierran todas las sesiones y se anula la
   contraseña; el código para crear otra va al correo. Si vuelve a pasar, el
   cliente contacta al equipo o cambia de número. */
async function revertirClave(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);
  if (!db.permitir(`revertir-clave:${claveDeOrigen(req)}`, 10, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  const testigo = String(c.testigo || '');
  if (!/^[0-9a-f]{64}$/.test(testigo)) return fallo(res, 400, 'El enlace no es válido o ya se usó');

  const r = db.revertirCambioClave(testigo, ip);
  if (!r.ok) {
    if (r.motivo === 'vencido') {
      return fallo(res, 400, 'El enlace venció. Si no reconoce el cambio, entre por «Olvidé mi contraseña» o escríbanos a soporte.');
    }
    return fallo(res, 400, 'El enlace no es válido o ya se usó');
  }

  const u = db.usuarioPorId(r.idUsuario);
  db.cerrarTodoDe(u.id);
  db.anularClave(u.id);
  db.anularRecuperacionesDe(u.id, 'El titular pulsó «No fui yo» en un cambio de contraseña');
  emitirCodigo({ correo: u.correo, tipo: 'restablecer', idUsuario: u.id, nombre: u.nombre });

  return responder(res, 200, {
    verificacion: 'restablecer',
    correo: u.correo,
    mensaje: 'Cerramos todas las sesiones y anulamos la contraseña. Le enviamos un código a este correo para crear una nueva.'
      + (r.telefonoQuitado
        ? ' También quitamos el celular verificado de su cuenta: verifíquelo de nuevo desde su Panel.'
        : ''),
  });
}

const cambiarClaveConSesion = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`clave:${ctx.usuario.id}`, 5, 60)) {
    return fallo(res, 429, 'Demasiados intentos. Espere un rato.');
  }

  const u = db.usuarioPorId(ctx.usuario.id);

  /* Sin recordar la actual: con un código al correo o al celular verificado
     (D-05). Sin `codigo` queda intacta la rama de siempre. */
  if (c.codigo !== undefined) {
    if (!u) return fallo(res, 401, 'La cuenta ya no existe');
    const debil = claveDebil(c.nueva, u.correo);
    if (debil) return fallo(res, 400, debil);

    const porSms = c.via === 'sms';
    let numero = null;
    if (porSms) {
      if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);
      numero = db.normalizarNumero(u.telefono);
      if (!u.telefono_verificado || !numero) return fallo(res, 400, MENSAJE_CELULAR_SIN_VERIFICAR);
      const r = db.verificarCodigoTelefono({ idUsuario: u.id, numero, proposito: 'clave', codigo: c.codigo });
      // Hay sesión: aquí el motivo concreto no delata nada.
      if (!r.ok) return fallo(res, 400, mensajeDeCodigo(r));
    } else {
      const r = db.verificarCodigo({ correo: u.correo, tipo: 'restablecer', codigo: c.codigo });
      if (!r.ok) return fallo(res, 400, mensajeDeCodigo(r));
      // El código se pidió para OTRA cuenta: no vale para esta.
      if (r.usuario_id !== u.id) return fallo(res, 400, 'Código incorrecto');
    }

    const claveCifrada = await db.cifrarClaveAsync(c.nueva);
    db.cambiarClave(u.id, c.nueva, claveCifrada);
    db.cerrarOtrasDe(u.id, ctx.testigo);
    const { testigoRevertir } = db.anotarCambioClave({
      idUsuario: u.id, via: porSms ? 'sms' : 'correo', ip: origen(req),
    });
    correo.enviarAvisoCambioClave({
      para: u.correo, nombre: u.nombre, ...(porSms ? { via: 'sms', numero } : {}),
      enlaceNoFuiYo: enlaceNoFuiYoClave(testigoRevertir),
    });
    return responder(res, 200, { ok: true, mensaje: 'Su contraseña cambió y se cerraron las demás sesiones.' });
  }

  const claveValida = await db.verificarClave(
    String(c.actual || ''), u && u.clave_hash, u && u.clave_sal);
  if (!u || !claveValida) {
    return fallo(res, 401, 'La contraseña actual no es correcta');
  }
  const debil = claveDebil(c.nueva, u.correo);
  if (debil) return fallo(res, 400, debil);

  const claveCifrada = await db.cifrarClaveAsync(c.nueva);
  db.cambiarClave(u.id, c.nueva, claveCifrada);
  db.cerrarOtrasDe(u.id, ctx.testigo);
  const { testigoRevertir } = db.anotarCambioClave({ idUsuario: u.id, via: 'actual', ip: origen(req) });
  correo.enviarAvisoCambioClave({
    para: u.correo, nombre: u.nombre, enlaceNoFuiYo: enlaceNoFuiYoClave(testigoRevertir),
  });

  return responder(res, 200, { ok: true, mensaje: 'Su contraseña cambió y se cerraron las demás sesiones.' });
});

/* «Eliminar mi cuenta» (#89). La clave mala da 403 y no el 401 del cambio
   de contraseña: con sesión abierta, un 401 se lee como «sesión caída» y
   la interfaz (#90) mandaría a entrar otra vez en vez de decir que la
   contraseña no es esa. */
const MENSAJES_BLOQUEO_ELIMINAR = {
  admin: 'Una cuenta de administrador no se elimina desde el panel. Quítele antes el permiso con tools/admin.js.',
  'otros-miembros': 'Su empresa tiene otras personas en la cuenta. Para eliminarla escríbanos a ayuda@mercamaquinarias.com.',
  'pago-pendiente': 'Tiene un pago en espera de confirmar. Espere a que se confirme o se anule y vuelva a intentarlo.',
};

const eliminarCuentaConSesion = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`eliminar-cuenta:${ctx.usuario.id}`, 5, 60)) {
    return fallo(res, 429, 'Demasiados intentos. Espere un rato.');
  }
  if (c.confirmacion !== 'ELIMINAR') {
    return fallo(res, 400, 'Escriba ELIMINAR para confirmar.');
  }
  const u = db.usuarioPorId(ctx.usuario.id);
  const claveValida = await db.verificarClave(
    String(c.clave || ''), u && u.clave_hash, u && u.clave_sal);
  if (!u) return fallo(res, 401, 'La cuenta ya no existe');
  if (!claveValida) return fallo(res, 403, 'La contraseña actual no es correcta');

  const bloqueo = db.bloqueoEliminarCuenta(u.id);
  if (bloqueo) return fallo(res, 409, MENSAJES_BLOQUEO_ELIMINAR[bloqueo] || 'No se puede eliminar esta cuenta.');

  /* Antes de anonimizar: después ya no queda dirección a la que escribir.
     Si el correo falla, la persona pidió borrar y se borra igual. */
  try {
    await correo.enviarAvisoCuentaEliminada({ para: u.correo, nombre: u.nombre });
  } catch (e) {
    console.error('cuenta: no salió el aviso de cuenta eliminada', e.message);
  }

  const r = db.eliminarCuenta(u.id);
  if (r.bloqueo) return fallo(res, 409, MENSAJES_BLOQUEO_ELIMINAR[r.bloqueo] || 'No se puede eliminar esta cuenta.');
  r.fotos.forEach((ruta) => { try { fotos.borrar(ruta); } catch (_) { /* ya no estaba */ } });
  r.videos.forEach((ruta) => { try { videos.borrar(ruta); } catch (_) { /* ya no estaba */ } });
  r.documentos.forEach((ruta) => { try { documentos.borrar(ruta); } catch (_) { /* ya no estaba */ } });

  // Las sesiones ya se borraron con la cuenta; solo falta vaciar la cookie.
  return responder(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Max-Age=0` });
});

/* ── Búsquedas guardadas (fase 16) ────────────────────────── */

const guardarBusquedaApi = conSesion(async (req, res, ctx) => {
  if (!db.permitir(`guardar-busqueda:${ctx.usuario.id}`, 20, 15)) {
    return fallo(res, 429, 'Ha guardado demasiadas búsquedas. Espere un rato.');
  }
  const filtros = alertas.normalizarBusqueda(await leerCuerpo(req));
  if (!filtros) return fallo(res, 400, 'Elija al menos un filtro antes de guardar la búsqueda.');

  const resumen = alertas.resumenBusqueda(filtros);
  const resultado = db.guardarBusqueda({ idUsuario: ctx.usuario.id, filtros, resumen });
  if (resultado.error === 'tope') {
    return fallo(res, 409, `Puede guardar hasta ${resultado.tope} búsquedas.`);
  }
  return responder(res, resultado.repetida ? 200 : 201, {
    id: resultado.id, resumen, repetida: resultado.repetida,
  });
});

const listarBusquedas = conSesion((req, res, ctx) =>
  responder(res, 200, { busquedas: db.busquedasDe(ctx.usuario.id) }));

const borrarBusquedaApi = conSesion((req, res, ctx, idBusqueda) => {
  if (!db.borrarBusqueda(idBusqueda, ctx.usuario.id)) {
    return fallo(res, 404, 'La búsqueda no existe.');
  }
  return responder(res, 200, { ok: true });
});

const darDeBajaBusquedaApi = async (req, res) => {
  const ip = origen(req);
  if (!db.permitir(`baja-busqueda:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere un rato.');
  }
  const cuerpo = await leerCuerpo(req);
  const busqueda = db.darDeBajaBusqueda(cuerpo && cuerpo.testigo);
  if (!busqueda) return fallo(res, 400, 'El enlace no es válido.');
  return responder(res, 200, { ok: true, resumen: busqueda.resumen });
};

const MENSAJE_CELULAR_SIN_VERIFICAR = 'Su celular no está verificado. Pida el código al correo.';

/* Pide el código para cambiar la contraseña SIN la actual (D-05). El tipo
   `restablecer` del correo ya lo admite el CHECK de `codigos`: es el mismo
   poder que «Olvidé mi contraseña», pero con sesión. Por correo funciona
   también con el SMS apagado. */
const pedirCodigoClave = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`clave-codigo:${ctx.usuario.id}`, 5, 60)) {
    return fallo(res, 429, 'Ha pedido demasiados códigos. Espere un rato.');
  }
  const u = db.usuarioPorId(ctx.usuario.id);
  if (!u) return fallo(res, 401, 'La cuenta ya no existe');
  const via = c.via === 'sms' ? 'sms' : 'correo';

  if (via === 'correo') {
    const e = emitirCodigo({ correo: u.correo, tipo: 'restablecer', idUsuario: u.id, nombre: u.nombre });
    if (e.limitado) return fallo(res, 429, MENSAJE_CODIGOS_LIMITADOS);
    return responder(res, 202, { via: 'correo', destino: ocultarCorreo(u.correo), minutos: e.minutos });
  }

  if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);
  const numero = db.normalizarNumero(u.telefono);
  if (!u.telefono_verificado || !numero) return fallo(res, 400, MENSAJE_CELULAR_SIN_VERIFICAR);
  const r = await enviarSmsDeCuenta({ res, idUsuario: u.id, numero, proposito: 'clave', ip: origen(req) });
  if (!r) return;
  return responder(res, 202, { via: 'sms', destino: r.destino, minutos: r.minutos });
});

const cerrarOtrasSesiones = conSesion((req, res, ctx) =>
  responder(res, 200, { ok: true, cerradas: db.cerrarOtrasDe(ctx.usuario.id, ctx.testigo) }));

/* ── Celular de la cuenta y SMS (fase 10.2) ───────────────── */

/* D-16: el SMS nunca abre la cuenta por sí solo. Siempre acompaña a la
   contraseña o a una sesión, así que usarlo no bloquea nada durante ningún
   plazo (antes había un bloqueo de 72 h tras usarlo solo, y una guarda en
   cada ruta que pudiera servir para llevarse la cuenta). */

const MENSAJE_SMS_APAGADO = 'Los códigos por SMS todavía no están disponibles. Use el correo.';
const MENSAJE_TOPE_DIA = 'Hoy no podemos enviar más SMS. Use el correo o inténtelo mañana.';

/* El primer tope de SMS que no pase, o null. El tope por número va SIN
   mirar la cuenta (lección de la fase 9, `contacto-sms:`): frena a quien
   quiera acosar un teléfono abriendo varias cuentas, y el de 10 al día
   acota los intentos de adivinar códigos ajenos; el de IP frena el bombeo
   de SMS. El de cuenta solo existe cuando hay cuenta. */
function topesSms({ numero, ip, idUsuario }) {
  if (!db.permitir(`sms-num-h:${numero}`, 3, 60)) {
    return 'Ese número ya recibió varios SMS en la última hora. Espere y vuelva a intentarlo.';
  }
  if (!db.permitir(`sms-num-d:${numero}`, 10, 1440)) {
    return 'Ese número ya recibió demasiados SMS hoy. Use el correo o inténtelo mañana.';
  }
  if (!db.permitir(`sms-ip:${claveDeIp(ip)}`, 10, 60)) {
    return 'Demasiadas peticiones desde esta conexión. Espere una hora y vuelva a intentarlo.';
  }
  if (idUsuario && !db.permitir(`sms-cuenta:${idUsuario}`, 5, 60)) {
    return 'Ha pedido demasiados códigos. Espere una hora y vuelva a intentarlo.';
  }
  return null;
}

/* Tope diario de TODA la plataforma (D-10). Ventana de 24 horas y no día de
   calendario, para no depender del reloj del servidor. Acota el gasto de
   créditos si todo lo demás falla; al agotarse avisa una sola vez a soporte,
   porque sin aviso nadie se entera de que los códigos dejaron de salir. */
function cupoGlobalSms() {
  if (db.permitir('sms-dia', correo.topeSmsDia(), 1440)) return true;
  if (db.permitir('sms-dia-aviso', 1, 1440)) correo.avisarTopeSms({ tope: correo.topeSmsDia() });
  return false;
}

/* Pide el código, lo guarda y manda el SMS. Devuelve `{ destino, minutos }`
   o null si ya respondió con el error. Solo para rutas CON sesión: ahí
   esperar el envío no delata nada. También sirve tras comprobar la
   contraseña al entrar (D-16: el SMS siempre acompaña a la contraseña o a
   una sesión, nunca va solo). */
async function enviarSmsDeCuenta({ res, idUsuario, numero, proposito, ip }) {
  const tope = topesSms({ numero, ip, idUsuario });
  if (tope) { fallo(res, 429, tope); return null; }
  if (!cupoGlobalSms()) { fallo(res, 429, MENSAJE_TOPE_DIA); return null; }

  const { codigo, minutos } = db.crearCodigoTelefono({ idUsuario, numero, proposito, ip });
  const envio = await correo.enviarSms({ numero, texto: correo.textoSmsCuenta({ codigo, minutos, proposito }) });
  if (!envio || !envio.entregado) {
    fallo(res, 502, 'No se pudo enviar el SMS. Inténtelo de nuevo en unos minutos.');
    return null;
  }
  return { destino: ocultarNumero(numero), minutos };
}

/* Si la cuenta tiene una solicitud de recuperación revisada (10.1) sin
   resolver, entrar con contraseña + SMS no la anula: es la única salida del
   dueño víctima de un duplicado de SIM, y quien tiene la SIM no puede
   cancelarla. Se avisa a soporte para que lo coteje antes de aprobar. */
function avisarSolicitudesPendientes(u, que) {
  try {
    const mias = db.solicitudesRecuperacion({ estado: 'pendiente' }).filter((s) => s.usuario_id === u.id);
    if (!mias.length) return;
    const referencias = mias.map((s) => s.referencia).join(', ');
    correo.avisarInternamente({
      buzon: 'soporte',
      asunto: `Acción por SMS con una recuperación pendiente (${referencias})`,
      texto: [
        `Alguien con el celular verificado de la cuenta ${u.correo} ${que} mientras hay una solicitud de recuperación revisada sin resolver (${referencias}).`,
        '',
        'Puede ser el titular o alguien con un duplicado de su SIM. La solicitud sigue pendiente: cotéjelo antes de aprobarla.',
      ].join('\n'),
    });
  } catch (e) {
    console.error('aviso de solicitudes pendientes:', e.message);
  }
}

/* Cambiar el celular pide la contraseña (quien encuentra una sesión abierta
   no debe poder llevarse la cuenta) y, con el SMS encendido, un código al
   número NUEVO. Con el SMS apagado el número se guarda sin verificar, salvo
   que el actual ya esté verificado: ese solo se cambia con un código. */
const pedirCambioTelefono = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`telefono-cambio:${ctx.usuario.id}`, 5, 60)) {
    return fallo(res, 429, 'Demasiados intentos. Espere un rato antes de volver a pedirlo.');
  }

  const u = db.usuarioPorId(ctx.usuario.id);
  const claveValida = await db.verificarClave(
    String(c.clave || ''), u && u.clave_hash, u && u.clave_sal);
  if (!u || !claveValida) {
    return fallo(res, 401, 'La contraseña no es correcta');
  }
  const nuevo = db.celularRd(c.telefono);
  if (!nuevo) return fallo(res, 400, MENSAJE_CELULAR);
  const actual = db.normalizarNumero(u.telefono);
  if (u.telefono_verificado && actual === nuevo) return fallo(res, 400, 'Ese ya es su celular verificado');

  if (!correo.smsActivo()) {
    if (u.telefono_verificado) {
      return fallo(res, 409, 'Su celular verificado solo se cambia con un código por SMS, que todavía no está disponible.');
    }
    const g = db.guardarTelefonoSinVerificar({ idUsuario: u.id, numero: nuevo, ip: origen(req) });
    correo.enviarAvisoTelefonoCambiado({
      para: u.correo, nombre: u.nombre, anterior: g.anterior, nuevo: g.numero, verificado: false,
    });
    return responder(res, 200, sesionPublica(u.id));
  }

  const r = await enviarSmsDeCuenta({
    res, idUsuario: u.id, numero: nuevo, proposito: 'cambio', ip: origen(req),
  });
  if (!r) return;
  return responder(res, 202, r);
});

const verificarTelefono = conSesion(async (req, res, ctx) => {
  if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);

  const u = db.usuarioPorId(ctx.usuario.id);
  const guardado = db.normalizarNumero(u.telefono);
  if (!guardado) return fallo(res, 400, 'Primero indique su celular.');
  if (u.telefono_verificado) return fallo(res, 400, 'Su celular ya está verificado.');
  if (!db.celularRd(guardado)) {
    return fallo(res, 400, 'Su celular no es un número dominicano (809, 829 o 849). Cámbielo antes de verificarlo.');
  }

  const r = await enviarSmsDeCuenta({
    res, idUsuario: u.id, numero: guardado, proposito: 'verificar', ip: origen(req),
  });
  if (!r) return;
  return responder(res, 202, r);
});

const confirmarTelefono = conSesion(async (req, res, ctx) => {
  if (!correo.smsActivo()) return fallo(res, 400, MENSAJE_SMS_APAGADO);
  const c = await leerCuerpo(req);
  if (!db.permitir(`telefono-confirmar:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }
  const proposito = c.proposito;
  if (proposito !== 'verificar' && proposito !== 'cambio') {
    return fallo(res, 400, 'Falta el propósito del código.');
  }

  const u = db.usuarioPorId(ctx.usuario.id);
  const numero = proposito === 'cambio' ? db.celularRd(c.telefono) : db.normalizarNumero(u.telefono);
  if (!numero) {
    return fallo(res, 400, proposito === 'cambio' ? MENSAJE_CELULAR : 'Primero indique su celular.');
  }

  const r = db.verificarCodigoTelefono({ idUsuario: u.id, numero, proposito, codigo: c.codigo });
  if (!r.ok) return fallo(res, 400, mensajeDeCodigo(r));

  const hecho = db.verificarTelefonoCuenta({
    idUsuario: u.id, numero, via: proposito === 'cambio' ? 'cambio' : 'verificado', ip: origen(req),
  });
  // D-13: se lo queda quien demuestra tenerlo; la cuenta que lo perdió se entera.
  for (const l of hecho.liberados) {
    correo.enviarAvisoTelefonoLiberado({ para: l.correo, nombre: l.nombre, numero });
  }
  if (proposito === 'cambio') {
    correo.enviarAvisoTelefonoCambiado({
      para: u.correo, nombre: u.nombre, anterior: hecho.anterior, nuevo: numero, verificado: true,
    });
  }
  return responder(res, 200, sesionPublica(u.id));
});

/* ── Recuperación sin acceso al correo (10.1) ─────────────── */

/* Quien olvidó la contraseña y perdió el correo usa esta solicitud revisada;
   por SMS no hay atajo (D-16: el SMS nunca abre la cuenta por sí solo). */

const MENSAJE_RECUPERACION = 'Recibimos su solicitud. Si los datos corresponden a una cuenta, '
  + 'la revisaremos y le escribiremos al correo de contacto que nos dio.';

/* La respuesta es idéntica exista o no la cuenta, y también cuando ya
   había una solicitud pendiente: si no, este formulario serviría para
   averiguar qué correos están registrados. El tope por IP responde 429
   sin decir nada de la cuenta. */
async function pedirRecuperacion(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);
  if (!db.permitir(`recuperacion:${claveDeOrigen(req)}`, 3, 60)) {
    return fallo(res, 429, 'Demasiadas solicitudes desde esta conexión. Inténtelo más tarde.');
  }

  if (!correoValido(c.correoCuenta)) return fallo(res, 400, 'Escriba el correo de su cuenta');
  if (!correoValido(c.correoContacto)) return fallo(res, 400, 'Escriba un correo de contacto válido');
  const correoCuenta = String(c.correoCuenta).trim().toLowerCase();
  const correoContacto = String(c.correoContacto).trim().toLowerCase();
  if (correoCuenta === correoContacto) {
    return fallo(res, 400, 'El correo de contacto tiene que ser distinto al de la cuenta');
  }
  const nombre = texto(c.nombre, 120);
  if (!nombre) return fallo(res, 400, 'Escriba su nombre');
  const detalle = String(c.detalle || '').trim();
  if (detalle.length < 20) return fallo(res, 400, 'Cuéntenos qué puede probar de que la cuenta es suya (al menos 20 caracteres)');
  if (detalle.length > 2000) return fallo(res, 400, 'El detalle es demasiado largo (máximo 2000 caracteres)');

  let rnc = null;
  if (texto(c.rnc, 20)) {
    rnc = rncValido(c.rnc);
    if (!rnc) return fallo(res, 400, 'El RNC tiene 9 dígitos');
  }
  let telefono = null;
  if (texto(c.telefono, 30)) {
    if (!telefonoValido(c.telefono)) return fallo(res, 400, 'El teléfono debe tener 10 dígitos');
    telefono = texto(c.telefono, 30);
  }

  const s = db.crearSolicitudRecuperacion({ correoCuenta, correoContacto, nombre, telefono, rnc, detalle, ip });
  if (s) {
    correo.enviarRecuperacionRecibida({
      para: correoContacto, nombre, referencia: s.referencia, desde: s.resolver_desde,
    });
    if (s.usuario_id) {
      const u = db.usuarioPorId(s.usuario_id);
      correo.enviarAvisoRecuperacionAlTitular({
        para: u.correo, nombre: u.nombre, contactoEnmascarado: correo.enmascararCorreo(correoContacto),
        desde: s.resolver_desde,
      });
    }
    correo.avisarRecuperacionInterna(s);
  }

  return responder(res, 202, { mensaje: MENSAJE_RECUPERACION });
}

/* ── Consola: solicitudes de recuperación (10.1) ──────────── */

const listarRecuperaciones = conAdmin((req, res, ctx, consulta) => {
  const pedido = consulta && consulta.get('estado');
  const estado = pedido === 'todas' ? undefined : (pedido || 'pendiente');
  if (estado && !['pendiente', 'aprobada', 'rechazada', 'anulada'].includes(estado)) {
    return fallo(res, 400, 'Estado no válido');
  }
  return responder(res, 200, { solicitudes: db.solicitudesRecuperacion({ estado }) });
});

const verRecuperacion = conAdmin((req, res, ctx, idSol) => {
  const exp = db.expedienteRecuperacion(idSol);
  if (!exp) return fallo(res, 404, 'Esa solicitud no existe');
  return responder(res, 200, exp);
});

/* Aprobar cambia el correo de una cuenta ajena: por la bitácora, con el
   motivo (cómo se comprobó la identidad) obligatorio. Solo desde
   `resolver_desde`: la espera de 72 h es lo que le da tiempo al titular
   verdadero de enterarse y entrar. Los correos van FUERA de la
   transacción, después. */
const aprobarRecuperacion = conAdminEnNombreDe('cuenta.recuperar', async (req, res, ctx, idSol) => {
  const c = await leerCuerpo(req);
  const s = db.solicitudRecuperacion(idSol);
  if (!s) return fallo(res, 404, 'Esa solicitud no existe');
  if (s.estado !== 'pendiente') return fallo(res, 409, 'Esa solicitud ya no está pendiente');
  if (!s.usuario_id) return fallo(res, 409, 'Sin cuenta detrás solo se puede rechazar');
  if (db.ahora() < s.resolver_desde) {
    const cuando = new Date(s.resolver_desde).toLocaleString('es-DO', {
      timeZone: 'America/Santo_Domingo', day: 'numeric', month: 'long', year: 'numeric',
      hour: 'numeric', minute: '2-digit',
    });
    return fallo(res, 409, `Podrá resolverse a partir de ${cuando}`, { resolverDesde: s.resolver_desde });
  }
  const motivo = texto(c.motivo, 500);
  if (!motivo || motivo.length < 15) {
    return fallo(res, 400, 'Explique cómo se comprobó la identidad (al menos 15 caracteres)');
  }

  const u = db.usuarioPorId(s.usuario_id);
  const org = u && db.organizacionDe(u.id);
  if (!org) return fallo(res, 409, 'La cuenta ya no tiene organización: no se puede aprobar');

  const hecho = ctx.enNombreDe(org.id, { objetoTipo: 'solicitud_recuperacion', objetoId: idSol, motivo }, () => {
    const cambio = db.cambiarCorreo({
      idUsuario: u.id, nuevo: s.correo_contacto, via: 'recuperacion', ip: origen(req),
      verificado: false, conReversion: false, solicitudId: idSol,
    });
    const resuelta = db.resolverRecuperacion({ id: idSol, estado: 'aprobada', idAdmin: ctx.usuario.id, motivo });
    return {
      antes: { correo: cambio.anterior },
      despues: { correo: cambio.nuevo, solicitud: 'aprobada' },
      resultado: { cambio, resuelta },
    };
  });

  db.cerrarTodoDe(u.id);
  /* W4: la cuenta pasa a otro correo porque su dueño perdió el acceso; un
     celular verificado puesto por un intruso no puede sobrevivir a la
     aprobación. Fuera del `enNombreDe`, como el resto de efectos posteriores. */
  db.quitarVerificacionTelefono({ idUsuario: u.id, ip: origen(req) });
  correo.enviarRecuperacionAprobada({ para: hecho.cambio.nuevo, nombre: u.nombre });
  correo.enviarAvisoCambioCorreo({
    para: hecho.cambio.anterior, nombre: u.nombre, nuevo: hecho.cambio.nuevo, enlaceRevertir: null,
  });

  return responder(res, 200, { ok: true, solicitud: hecho.resuelta });
});

const rechazarRecuperacion = conAdmin(async (req, res, ctx, idSol) => {
  const c = await leerCuerpo(req);
  const s = db.solicitudRecuperacion(idSol);
  if (!s) return fallo(res, 404, 'Esa solicitud no existe');
  const motivo = texto(c.motivo, 500);
  if (!motivo || motivo.length < 15) {
    return fallo(res, 400, 'Escriba el motivo del rechazo (al menos 15 caracteres)');
  }

  const resuelta = db.resolverRecuperacion({ id: idSol, estado: 'rechazada', idAdmin: ctx.usuario.id, motivo });
  correo.enviarRecuperacionRechazada({ para: s.correo_contacto, referencia: s.referencia });
  return responder(res, 200, { ok: true, solicitud: resuelta });
});

/* Retrato de la sesión que consume el navegador: quién es, en qué
   organización trabaja y qué tiene contratado. */
function sesionPublica(idUsuario) {
  const u = db.usuarioPorId(idUsuario);
  const org = db.organizacionDe(idUsuario);
  const susc = org ? db.suscripcionActiva(org.id) : null;

  return {
    usuario: { id: u.id, nombre: u.nombre, correo: u.correo, telefono: u.telefono, esAdmin: !!u.es_admin },
    organizacion: org && {
      id: org.id, tipo: org.tipo, nombre: org.nombre, rncMascara: rncEnmascarado(org.rnc), slug: org.slug,
      verificada: !!org.verificada, perfilPublico: !!org.perfil_publico, rol: org.rol,
      estadoRevision: org.estado_revision, descripcion: org.descripcion, web: org.web,
      exentaPago: !!org.exenta_pago,
    },
    suscripcion: susc && {
      id: susc.id, plan: susc.plan_id, planNombre: susc.plan_nombre, modalidad: susc.modalidad,
      ciclo: susc.ciclo, estado: susc.estado, fin: susc.fin, proximoCargo: susc.proximo_cargo,
      anunciosIncluidos: susc.anuncios_incluidos,
    },
    // El asistente de publicación necesita saber desde qué sucursal
    // se ofrece el equipo, así que viajan con la sesión.
    sucursales: org ? db.sucursalesDe(org.id) : [],
    verificado: !!u.correo_verificado,

    /* El celular de la cuenta. Solo viaja la máscara. `pedir` con el SMS
       apagado sirve para que las cuentas viejas añadan su celular; con él
       encendido, para pedir la verificación. */
    telefono: (() => {
      const numero = db.normalizarNumero(u.telefono);
      const sms = correo.smsActivo();
      const verificado = !!u.telefono_verificado;
      return {
        mascara: numero ? ocultarNumero(numero) : null,
        verificado,
        sms,
        pedir: sms ? !verificado : !numero,
      };
    })(),

    /* Qué condiciones tiene aceptadas y cuáles le faltan.
     *
     * Viaja con la sesión para que el sitio pueda avisar en cuanto
     * alguien entra, sin una petición aparte. `faltan` es lo que el
     * servidor va a exigir de todos modos al publicar o al pagar: el
     * aviso no es la regla, solo la manera de que nadie llegue al
     * final de un formulario para que entonces se le diga que no. */
    legales: (() => {
      const aceptado = db.aceptacionesDe(u.id);
      return {
        aceptado,
        faltan: {
          publicar: legales.faltanPorAceptar(aceptado, legales.PARA_PUBLICAR),
          pagar: legales.faltanPorAceptar(aceptado, legales.PARA_PAGAR),
        },
      };
    })(),
  };
}

/* Aceptar documentos desde el sitio, ya con sesión abierta.
 *
 * Hace falta para dos cosas: quien tenía cuenta antes de que existieran
 * estas condiciones, y quien las aceptó en una versión anterior a la
 * vigente. En los dos casos se le pide aceptar antes de publicar o
 * pagar, y esta ruta es por donde pasa esa aceptación.
 *
 * Solo se admite la versión VIGENTE. Aceptar una versión antigua sería
 * constancia de haber aceptado un texto que ya no rige, que es peor que
 * no tener constancia: parece que la hay. */
const aceptarLegales = conSesion(async (req, res, ctx) => {
  const c = await leerCuerpo(req);
  const pedidos = Array.isArray(c.documentos) ? c.documentos : [];
  if (!pedidos.length) return fallo(res, 400, 'No se indicó qué documento se acepta');

  const desconocidos = pedidos.filter((id) => !legales.documento(id));
  if (desconocidos.length) return fallo(res, 400, 'Documento desconocido');

  for (const id of pedidos) {
    db.registrarAceptacion({
      usuarioId: ctx.usuario.id,
      documento: id,
      version: legales.versionDe(id),
      ip: origen(req),
      userAgent: req.headers['user-agent'],
    });
  }

  return responder(res, 200, sesionPublica(ctx.usuario.id));
});

const verSesion = (req, res, ctx) =>
  ctx ? responder(res, 200, sesionPublica(ctx.usuario.id)) : responder(res, 200, { usuario: null, sms: correo.smsActivo() });

/* ── Rutas: dealer ──────────────────────────────────────── */

/* Registrar el RNC es lo que convierte una cuenta en dealer. Se hace
   aquí y no en el formulario de publicación para que el dato quede
   asociado a la organización de forma permanente: se escribe una vez
   y todos los anuncios futuros lo heredan. */
const registrarDealer = conSesion(async (req, res, ctx) => {
  if (ctx.organizacion.rol !== 'propietario') {
    return fallo(res, 403, 'Solo el propietario de la cuenta puede registrar el RNC');
  }
  const c = await leerCuerpo(req);
  const rnc = rncValido(c.rnc);
  if (!rnc) return fallo(res, 400, 'El RNC de la empresa tiene 9 dígitos');
  if (!texto(c.empresa, 160)) return fallo(res, 400, 'Escriba la razón social de la empresa');
  if (!texto(c.encargado, 120)) return fallo(res, 400, 'Indique el nombre del encargado o representante');

  try {
    db.registrarDealer(ctx.organizacion.id, ctx.usuario.id, {
      rnc,
      empresa: texto(c.empresa, 160),
      web: texto(c.web, 200),
      descripcion: texto(c.descripcion, 2000),
      solicitud: {
        nombreComercial: texto(c.nombreComercial, 160),
        aniosOperando: entero(c.aniosOperando),
        encargado: texto(c.encargado, 120),
        cargo: texto(c.cargo, 80),
        equiposInventario: entero(c.equiposInventario),
        equiposPublicar: entero(c.equiposPublicar),
        tiposEquipo: texto(c.tiposEquipo, 300),
        origen: texto(c.origen, 120),
        comentario: texto(c.comentario, 1000),
      },
    });
  } catch (e) {
    return falloDe(res, e, 'API');
  }

  avisarSolicitudDealer(ctx.organizacion.id);
  return responder(res, 200, sesionPublica(ctx.usuario.id));
});

/* ── Rutas: fotografías ─────────────────────────────────── */

const MINIMO_LIBRE_FOTOS = 500 * 1024 * 1024;

/* Si no se puede medir, no se bloquea la subida: fallar cerrado aquí
   dejaría sin fotos al sitio por un problema transitorio del sistema. */
function bytesLibresFotos() {
  try {
    fs.mkdirSync(fotos.CARPETA, { recursive: true });
    const est = fs.statfsSync(fotos.CARPETA);
    return est.bavail * est.bsize;
  } catch {
    return null;
  }
}

/* Sube un par de imágenes ya reducidas por el navegador y devuelve sus
   rutas. Se guardan en disco y la base solo se queda con la ruta: ver
   el porqué, con los números medidos, en la cabecera de fotos.js.
 *
 * Exige sesión. Subir archivos sin identificar a quien sube convierte
 * el servidor en alojamiento gratuito para cualquiera. */
const subirFoto = conSesion(async (req, res, ctx) => {
  if (!db.permitir(`fotos:${ctx.usuario.id}`, 120, 60)) {
    return fallo(res, 429, 'Demasiadas fotos seguidas. Espere unos minutos.');
  }

  const c = await leerCuerpo(req);
  const libres = module.exports._bytesLibresFotos();
  if (libres !== null && libres < MINIMO_LIBRE_FOTOS) {
    return fallo(res, 507, 'No hay espacio en el servidor para más fotos. Avise al equipo de MercaMaquinarias.');
  }
  try {
    // La miniatura es opcional: si el navegador no pudo generarla, la
    // completa sirve para las dos cosas y se ve igual, solo pesa más.
    const completa = fotos.guardar(c.completa);
    const miniatura = c.miniatura ? fotos.guardar(c.miniatura) : completa;
    return responder(res, 201, { completa, miniatura });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
});

/* Dentro del manejador que crea un anuncio, la variable local con las
   fotos del anuncio tapa al módulo `fotos`. La comprobación de rutas
   vive aquí para poder usarla desde allí. */
const esRutaDeFoto = (ruta) => !!fotos.archivoDe(ruta || '');

/* ── Rutas: videos ──────────────────────────────────────────── */

/* Sube un video ya recortado y reducido a 720p por el navegador, y
   devuelve su ruta. El póster —el primer fotograma— viaja como una foto
   normal y se guarda con las demás.
 *
 * El límite es más estrecho que el de las fotos: 12 subidas por hora
 * frente a 120. Un video ocupa doce veces más, y a diferencia de las
 * fotos —que se suben en tandas de veinte— aquí tres son ya el máximo
 * que admite el mejor plan.
 *
 * NO se recodifica aquí. El VPS tiene 512 MB de RAM y un núcleo: pasarle
 * ffmpeg a un video dejaría el sitio sin responder durante minutos. Lo
 * que llega ya viene reducido desde el navegador. */
const subirVideo = conSesion(async (req, res, ctx) => {
  if (!db.permitir(`videos:${ctx.usuario.id}`, 12, 60)) {
    return fallo(res, 429, 'Demasiados videos seguidos. Espere unos minutos.');
  }

  const c = await leerCuerpo(req);
  try {
    const url = videos.guardar(c.video);
    // El póster es opcional: sin él, `<video>` enseña un rectángulo
    // negro hasta que alguien pulsa, pero el video funciona igual.
    let poster = null;
    if (c.poster) {
      try { poster = fotos.guardar(c.poster); } catch (_) { poster = null; }
    }
    return responder(res, 201, { url, poster, duracion: Number(c.duracion) || null });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
});

/* ── Rutas: portada ─────────────────────────────────────────
   Lo que la portada y la página de categorías necesitan para enseñar
   máquinas de verdad: la fotografía del héroe y unas cuantas de cada
   categoría. Va aparte de /api/estadisticas porque las fotos pesan y
   solo hacen falta en esas dos pantallas. */
/* Fotografías del héroe de la portada.

   Son archivos del sitio, no anuncios del catálogo. Se probó con las
   últimas máquinas publicadas y el resultado dependía de quién hubiera
   subido algo esa mañana: una foto de móvil mal encuadrada acababa de
   portada. Estas están elegidas para eso y no cambian solas.

   La pantalla toma UNA al azar en cada visita. El equipo puede fijar
   otra desde /admin.html y entonces manda esa. */
const FONDOS_HEROE = [
  // La fotografía del paquete de marca, sin texto quemado: el titular
  // lo pone el HTML encima. Va primera por ser la imagen oficial.
  { imagen: '/brand_assets/img/hero-limpio.jpg', alt: 'Maquinaria pesada de MercaMaquinarias en obra' },
  { imagen: '/brand_assets/portada/heroe-1.jpg', alt: 'Maquinaria pesada de movimiento de tierra en obra' },
  { imagen: '/brand_assets/portada/heroe-2.jpg', alt: 'Excavadora trabajando sobre terreno abierto' },
  { imagen: '/brand_assets/portada/heroe-3.jpg', alt: 'Flota de equipo pesado alineada en un patio' },
  { imagen: '/brand_assets/portada/heroe-4.jpg', alt: 'Equipo de construcción en plena faena' },
  { imagen: '/brand_assets/portada/heroe-5.jpg', alt: 'Maquinaria de construcción al pie de obra' },
];

function verPortada(req, res) {
  const heroe = db.heroePortada(10);

  /* Se descarta lo que ya no está en disco. Un anuncio puede haber
     perdido su archivo —una restauración a medias, una limpieza— y
     entonces el navegador pide una imagen que da 404 y el héroe se
     queda sin fondo. Comprobarlo aquí cuesta unos stat y evita
     mandarle al visitante una foto rota.

     Las guardadas como data URI se dejan pasar: no son archivos. */
  const existe = (ruta) => !String(ruta).startsWith('/fotos/') || !!fotos.rutaExiste(ruta);

  return responder(res, 200, {
    heroe: {
      imagen: heroe.imagen && existe(heroe.imagen) ? heroe.imagen : null,
      alt: heroe.alt,
      opciones: FONDOS_HEROE,
      // Las del catálogo siguen ofreciéndose en /admin.html para poder
      // fijar una máquina concreta; ya no entran en la rotación.
      delCatalogo: heroe.opciones.filter((o) => existe(o.imagen)),
    },
    categorias: db.fotosPorCategoria(4),
  });
}

/* Fija —o quita— la fotografía del héroe. Solo administración.

   La ruta tiene que ser una de /fotos, que es lo que sirve el propio
   sitio. Aceptar una URL cualquiera dejaría la portada cargando una
   imagen de un tercero: se la saltaría la política de contenido, y
   quien la aloja podría cambiarla o retirarla cuando quisiera. */
const editarPortada = conAdmin(async (req, res) => {
  const c = await leerCuerpo(req);

  if (c.imagen !== undefined) {
    const ruta = String(c.imagen || '');
    if (ruta && !fotos.archivoDe(ruta)) {
      return fallo(res, 400, 'La imagen tiene que ser una que se haya subido al sitio');
    }
    db.guardarAjuste('heroe_imagen', ruta);
  }

  if (c.alt !== undefined) db.guardarAjuste('heroe_alt', texto(c.alt, 160) || '');

  return responder(res, 200, { heroe: db.heroePortada() });
});

/* Tasa de referencia del dólar. Solo administración.

   El catálogo la usa para COMPARAR precios en pesos y en dólares al
   filtrar y ordenar; ningún precio publicado cambia con ella. Sin
   fijar, vale la de MERCA_TASA_USD o la de partida de precios.js, que
   no es la oficial: Victor la fija aquí. */
const verTasaCambio = conAdmin((req, res) => responder(res, 200, {
  ...db.tasaUsd(),
  minimo: precios.TASA_USD_MIN,
  maximo: precios.TASA_USD_MAX,
  porDefecto: precios.TASA_USD_POR_DEFECTO,
}));

/* Vacío o null vuelve a la tasa de entorno o de partida. Fuera de rango
   es un error de tecleo (630 por 63) y se rechaza: aceptarlo reordenaría
   el catálogo entero sin que nadie lo notara. */
const editarTasaCambio = conAdmin(async (req, res) => {
  const c = await leerCuerpo(req);
  const crudo = c.tasa == null ? '' : String(c.tasa).trim();
  if (crudo === '') {
    db.guardarAjuste('tasa_usd', '');
  } else {
    const tasa = precios.tasaValida(crudo);
    if (!tasa) {
      return fallo(res, 400,
        `La tasa tiene que ser un número entre ${precios.TASA_USD_MIN} y ${precios.TASA_USD_MAX} pesos por dólar`);
    }
    db.guardarAjuste('tasa_usd', String(tasa));
  }
  return responder(res, 200, db.tasaUsd());
});

/* ── Rutas: solicitudes de servicio ─────────────────────────
   Alquiler, transporte e importación. Antes estos formularios no
   llegaban a ningún sitio: pintaban un resumen en pantalla y le pedían
   al cliente que lo copiara a WhatsApp. Quien no lo copiaba se perdía.

   Va sin sesión a propósito: pedir cotización no debe exigir cuenta.
   Lo que sí se exige es con qué responder. */
/* Los servicios por los que se puede pedir cotización.
 *
 * 'transporte' salió de aquí cuando el servicio se retiró. La página ya
 * decía «suspendido» y el asistente también, pero esta lista lo seguía
 * aceptando: por la API se podía pedir un servicio que la empresa no
 * presta, y la solicitud generaba su correo y su número de referencia
 * como cualquier otra. Alguien se habría quedado esperando una
 * cotización que no iba a llegar nunca.
 *
 * Las solicitudes de transporte YA GUARDADAS no se tocan: son
 * históricas y el filtro de administración las sigue listando. */
const SERVICIOS_SOLICITUD = servicios.serviciosQueAdmitenSolicitud();

/* Los que alguna vez se ofrecieron. El filtro de administración los
   sigue admitiendo para poder buscar lo que entró entonces; lo que no
   se admite es crear una solicitud nueva. */
const SERVICIOS_HISTORICOS = Object.keys(servicios.SERVICIOS)
  .filter((s) => !servicios.seOfrece(s));

async function crearSolicitudServicio(req, res) {
  const c = await leerCuerpo(req);
  const ip = origen(req);

  // El mismo tope que el registro: un humano no manda seis cotizaciones
  // en una hora, un guion sí.
  if (!db.permitir(`servicio:${claveDeOrigen(req)}`, 6, 60)) {
    return fallo(res, 429, 'Demasiadas solicitudes desde esta conexión. Inténtelo más tarde.');
  }

  const servicio = String(c.servicio || '');

  /* La trampa se comprueba después del límite por IP: si se hiciera
     antes, un robot podría martillear esta ruta gratis. Se le contesta
     como a una solicitud real para que no aprenda a esquivarla. Los
     clientes con una página antigua no mandan el tiempo y se aceptan. */
  if (texto(c.sitio_web) || (typeof c.ms_formulario === 'number' && c.ms_formulario < 3000)) {
    const letra = { alquiler: 'A', transporte: 'T', importacion: 'I' }[servicio] || 'S';
    const referencia = `${letra}${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').slice(0, 5).toUpperCase()}`;
    const correoCliente = texto(c.correo, 160);
    console.log('solicitudes: descartada por trampa');
    return responder(res, 201, {
      referencia,
      mensaje: correoCliente
        ? 'Recibimos su solicitud. Le enviamos copia por correo y le respondemos con precio y disponibilidad.'
        : 'Recibimos su solicitud. Le respondemos con precio y disponibilidad.',
    });
  }

  if (!SERVICIOS_SOLICITUD.includes(servicio)) return fallo(res, 400, 'Servicio no reconocido');

  const nombre = texto(c.nombre, 120);
  if (!nombre || nombre.length < 3) return fallo(res, 400, 'Escriba su nombre o el de su empresa');

  const correoCliente = texto(c.correo, 160);
  if (correoCliente && !correoValido(correoCliente)) return fallo(res, 400, 'Escriba un correo válido o déjelo vacío');
  const telefono = String(c.telefono || '').replace(/\D/g, '');
  if (telefono && telefono.length !== 10) return fallo(res, 400, 'Indique un teléfono de 10 dígitos');
  if (servicio === 'contacto') {
    if (!correoValido(correoCliente) && telefono.length !== 10) {
      return fallo(res, 400, 'Déjenos un correo o un teléfono para responderle');
    }
  } else if (telefono.length !== 10) {
    return fallo(res, 400, 'Indique un teléfono de 10 dígitos');
  }

  /* El detalle llega como pares rótulo/valor de la propia pantalla. Se
     recorta y se limita: es texto libre que acaba en un correo. */
  const detalle = {};
  Object.entries(c.detalle || {}).slice(0, 25).forEach(([k, v]) => {
    // 60 caracteres cortaban rótulos legítimos a media palabra: «Qué
    // trabajo va a hacer y/u otras especificaciones importante».
    const rotulo = texto(k, 120);
    const valor = texto(v, 600);
    if (rotulo && valor) detalle[rotulo] = valor;
  });

  const solicitud = db.crearSolicitudServicio({
    servicio, nombre, telefono, correo: correoCliente, empresa: texto(c.empresa, 120), detalle,
  });

  correo.enviarSolicitudServicio(solicitud);
  return responder(res, 201, {
    referencia: solicitud.referencia,
    mensaje: correoCliente
      ? 'Recibimos su solicitud. Le enviamos copia por correo y le respondemos con precio y disponibilidad.'
      : 'Recibimos su solicitud. Le respondemos con precio y disponibilidad.',
  });
}

/* ── Ruta: asistente de soporte ─────────────────────────── */

/* Va sin sesión a propósito: quien tiene una duda sobre cómo funciona
   el sitio todavía no tiene cuenta, y obligarle a crearla para
   preguntar es justo lo contrario de lo que hace un soporte.
 *
 * La clave de Anthropic no sale de tools/chat.js. El navegador manda
 * texto y recibe texto; nunca ve el prompt del sistema ni la clave.
 *
 * El historial llega del cliente porque no se guarda en la base. Eso
 * significa que se puede falsificar: alguien puede inventarse turnos
 * del asistente y hacerle decir cosas. Es aceptable aquí —solo se
 * engañaría a sí mismo, no hay datos de nadie más de por medio— y lo
 * que de verdad manda, el prompt del sistema, se arma en el servidor
 * en cada petición. */
async function conversarConSoporte(req, res) {
  const ip = origen(req);
  if (!db.permitir(`chat:${claveDeOrigen(req)}`, LIMITES.chat.tope, LIMITES.chat.minutos)) {
    return fallo(res, 429, 'Ha hecho muchas consultas seguidas. Espere unos minutos '
      + `o escríbanos a ${chat.CORREO_GENERAL}.`);
  }

  const c = await leerCuerpo(req);
  const { error, turnos } = chat.limpiarTurnos(c.mensajes);
  if (error) return fallo(res, 400, error);

  const r = await chat.conversar(turnos);
  if (!r.ok) {
    /* Un fallo del asistente no puede dejar a la persona en un
       callejón: el mensaje amable lleva siempre los dos contactos, que
       es lo mismo que haría el asistente si no supiera la respuesta.
       El motivo técnico queda en el registro del servidor, no en
       pantalla. */
    return fallo(res, 503, 'Ahora mismo no puedo responder. Escríbanos a '
      + `${chat.CORREO_GENERAL} y le atendemos por ahí.`);
  }

  return responder(res, 200, { respuesta: r.texto });
}

const listarSolicitudesServicio = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, {
    solicitudes: db.solicitudesServicio({
      /* El filtro del panel sí admite los retirados: las solicitudes de
         transporte que entraron antes siguen ahí y hay que poder
         buscarlas. Lo que no se admite es crear una nueva. */
      servicio: [...SERVICIOS_SOLICITUD, ...SERVICIOS_HISTORICOS].includes(q.get('servicio'))
        ? q.get('servicio') : undefined,
      estado: ['nueva', 'atendida', 'cerrada'].includes(q.get('estado')) ? q.get('estado') : undefined,
    }),
    /* Para que la consola pinte los filtros desde aquí y sepa cuáles
       están apagados, en vez de tener su propia lista que se desfase. */
    servicios: { activos: SERVICIOS_SOLICITUD, historicos: SERVICIOS_HISTORICOS },
  });
});

/* Guarda quién la atendió. No va por la bitácora: la manda un
   visitante, no una organización, y el «quién» queda en su propia fila. */
const marcarSolicitudServicio = conAdmin(async (req, res, ctx, idSol) => {
  const c = await leerCuerpo(req);
  if (!['nueva', 'atendida', 'cerrada'].includes(c.estado)) {
    return fallo(res, 400, 'Estado inválido');
  }
  if (!db.marcarSolicitudServicio(idSol, c.estado, texto(c.nota, 500), ctx.usuario.id)) {
    return fallo(res, 404, 'Esa solicitud no existe');
  }
  const s = db.solicitudServicio(idSol);
  const quien = s.atendida_por ? db.usuarioPorId(s.atendida_por) : null;
  return responder(res, 200, {
    ok: true,
    estado: c.estado,
    solicitud: { ...s, atendida_por_nombre: quien ? quien.nombre : null },
  });
});

/* ── Rutas: taxonomía ───────────────────────────────────── */

/* La jerarquía completa, para que la pantalla de publicación arme sus
   selectores. Se sirve desde el servidor —en vez de que el navegador
   cargue assets/taxonomia.js directamente— para que haya una sola
   respuesta cacheable y para poder recortar en el futuro lo que no
   necesite el cliente sin tocar las pantallas. */
function verTaxonomia(req, res) {
  return responder(res, 200, {
    categorias: taxonomia.CATEGORIAS,
    marcas: taxonomia.MARCAS,
    marcasPorSub: taxonomia.MARCAS_POR_SUB,
    modelos: taxonomia.MODELOS,
    motores: taxonomia.MOTORES,
    transmisiones: taxonomia.TRANSMISIONES,
    subsConTrenMotriz: taxonomia.SUBS_CON_TREN_MOTRIZ,
  });
}

/* ── Rutas: publicidad ──────────────────────────────────── */

/* Los ocho formatos del tarifario, en el orden de las fichas de venta
   (A a la H). Los cuatro primeros nombres son los de siempre y no se
   renombran: hay campañas guardadas con ese valor en la base.

   A superior         1216×160  portada, bajo el héroe      escritorio
   B catalogo          970× 90  equipos.html, sobre la lista escritorio
   C bloque            600×500  portada, fila de «vende»     escritorio
   D ficha             300×250  equipo.html, columna lateral ambas
   E lateral-izq/der   160×600  rieles de la portada         escritorio
   F movil-superior    320×180  portada, bajo el buscador    móvil
   G movil-cuadro      336×336  portada, entre bloques       móvil
   H movil-lista       336×336  intercalado en las listas    móvil */
const ESPACIOS = [
  'superior', 'catalogo', 'bloque', 'ficha',
  'lateral-izq', 'lateral-der',
  'movil-superior', 'movil-cuadro', 'movil-lista',
];

/* Lo que ve el visitante, agrupado por espacio. La impresión se cuenta
   aquí y no en el navegador: un contador que depende de que el cliente
   avise se pierde con cualquier bloqueador. */
function listarPublicidad(req, res) {
  const vigentes = db.publicidadVigente();
  db.sumarImpresiones(vigentes.map((p) => p.id));

  const porEspacio = {};
  vigentes.forEach((p) => { (porEspacio[p.espacio] ||= []).push(p); });
  return responder(res, 200, { publicidad: porEspacio });
}

/* Registra el clic y redirige. Se pasa por aquí en vez de enlazar
   directo para poder decirle al anunciante cuántos clics recibió.

   Se redirige con 302 y no se devuelve JSON para que el enlace siga
   siendo un enlace: se abre en pestaña nueva, se copia y funciona sin
   JavaScript. */
function clicPublicidad(req, res, ctx, idPub) {
  const p = db.publicidadPorId(idPub);
  if (!p || !p.enlace) return fallo(res, 404, 'No existe');

  db.sumarClic(idPub);
  res.writeHead(302, { Location: p.enlace });
  res.end();
}

function datosPublicidad(c, { parcial = false } = {}) {
  const d = {};

  if (c.espacio !== undefined || !parcial) {
    if (!ESPACIOS.includes(String(c.espacio))) return { error: 'Espacio inválido' };
    d.espacio = String(c.espacio);
  }
  if (c.nombre !== undefined || !parcial) {
    if (!texto(c.nombre, 80)) return { error: 'Escriba un nombre para reconocer la campaña' };
    d.nombre = texto(c.nombre, 80);
  }
  if (c.imagen !== undefined || !parcial) {
    if (!texto(c.imagen, 300)) return { error: 'Cargue la imagen del anuncio' };
    d.imagen = texto(c.imagen, 300);
  }
  if (c.alt !== undefined || !parcial) {
    // Obligatorio: sin esto, quien usa lector de pantalla oye «imagen».
    if (!texto(c.alt, 160)) return { error: 'Escriba qué dice la imagen, para quien no puede verla' };
    d.alt = texto(c.alt, 160);
  }
  if (c.anunciante !== undefined) d.anunciante = texto(c.anunciante, 120);

  if (c.enlace !== undefined) {
    const url = texto(c.enlace, 300);
    // Solo http(s): un `javascript:` en el enlace de un banner es un
    // XSS servido desde la portada.
    if (url && !/^https?:\/\//i.test(url)) return { error: 'El enlace debe empezar por http:// o https://' };
    d.enlace = url;
  }

  const fecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  if (c.desde !== undefined) d.desde = fecha(c.desde);
  if (c.hasta !== undefined) d.hasta = fecha(c.hasta);
  if (d.desde && d.hasta && d.hasta < d.desde) return { error: 'La fecha de fin va después de la de inicio' };

  if (c.activo !== undefined) d.activo = c.activo ? 1 : 0;
  if (c.orden !== undefined) d.orden = entero(c.orden) ?? 0;

  return { datos: d };
}

const listarPublicidadAdmin = conAdmin((req, res) =>
  responder(res, 200, { publicidad: db.publicidadCompleta(), espacios: ESPACIOS }));

const crearPublicidad = conAdmin(async (req, res) => {
  const c = await leerCuerpo(req);
  const { error, datos } = datosPublicidad(c);
  if (error) return fallo(res, 400, error);
  return responder(res, 201, { anuncio: db.crearPublicidad(datos) });
});

const editarPublicidad = conAdmin(async (req, res, ctx, idPub) => {
  const c = await leerCuerpo(req);
  const { error, datos } = datosPublicidad(c, { parcial: true });
  if (error) return fallo(res, 400, error);
  try {
    return responder(res, 200, { anuncio: db.actualizarPublicidad(idPub, datos) });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
});

const eliminarPublicidad = conAdmin((req, res, ctx, idPub) => {
  if (!db.publicidadPorId(idPub)) return fallo(res, 404, 'Ese anuncio no existe');
  db.borrarPublicidad(idPub);
  return responder(res, 200, { ok: true });
});

/* ── Rutas: flota propia ────────────────────────────────── */

const SERVICIOS = ['alquiler', 'transporte'];

/* Pública: la usan alquiler.html y transporte.html. Solo lo activo. */
function listarFlota(req, res, ctx, servicio) {
  if (!SERVICIOS.includes(servicio)) return fallo(res, 404, 'No existe');
  return responder(res, 200, { servicio, flota: db.flotaPublica(servicio) });
}

/* Valida lo que llega del formulario de administración. Devuelve el
   objeto ya limpio o el error, para no repetir esto en alta y edición. */
function datosFlota(c, servicio, { parcial = false } = {}) {
  const d = {};

  if (c.nombre !== undefined || !parcial) {
    if (!texto(c.nombre, 80)) return { error: 'Escriba el nombre del equipo' };
    d.nombre = texto(c.nombre, 80);
  }
  if (c.detalle !== undefined) d.detalle = texto(c.detalle, 240);
  if (c.icono !== undefined) d.icono = texto(c.icono, 40);
  if (c.foto !== undefined) d.foto = texto(c.foto, 300);
  if (c.capacidadTexto !== undefined) d.capacidad_texto = texto(c.capacidadTexto, 80);

  /* Galería del tipo de equipo. Cada ruta tiene que ser un archivo del
     propio sitio: si se aceptara una URL cualquiera, la ficha acabaría
     cargando la imagen de un tercero que puede cambiarla o retirarla. */
  if (Array.isArray(c.fotos)) {
    const fotos_ = [];
    for (const f of c.fotos.slice(0, 8)) {
      const url = texto(typeof f === 'string' ? f : f && f.url, 300);
      if (!url) continue;
      if (!fotos.archivoDe(url)) return { error: 'Las fotografías tienen que subirse al sitio' };
      fotos_.push({ url, alt: texto(f && f.alt, 160) });
    }
    d.fotos = fotos_;
  }

  if (servicio === 'alquiler') {
    if (c.unidad !== undefined || !parcial) {
      const u = String(c.unidad || 'día').toLowerCase();
      if (!['día', 'dia', 'semana', 'mes', 'viaje', 'hora'].includes(u)) {
        return { error: 'La unidad debe ser día, semana, mes, hora o viaje' };
      }
      d.unidad = u === 'dia' ? 'día' : u;
    }
  } else {
    // La capacidad es lo que decide qué cama se asigna a cada equipo,
    // así que en transporte no es opcional.
    if (c.capacidad !== undefined || !parcial) {
      const cap = entero(c.capacidad);
      if (!cap || cap <= 0) return { error: 'Indique la capacidad en toneladas' };
      d.capacidad = cap;
    }
  }

  if (c.activo !== undefined) d.activo = c.activo ? 1 : 0;
  if (c.orden !== undefined) d.orden = entero(c.orden) ?? 0;

  return { datos: d };
}

const listarFlotaAdmin = conAdmin((req, res, ctx, servicio) => {
  if (!SERVICIOS.includes(servicio)) return fallo(res, 404, 'No existe');
  return responder(res, 200, { servicio, flota: db.flotaCompleta(servicio) });
});

const crearFlota = conAdmin(async (req, res, ctx, servicio) => {
  if (!SERVICIOS.includes(servicio)) return fallo(res, 404, 'No existe');
  const c = await leerCuerpo(req);
  const { error, datos } = datosFlota(c, servicio);
  if (error) return fallo(res, 400, error);
  return responder(res, 201, { elemento: db.crearFlota({ ...datos, servicio }) });
});

const editarFlota = conAdmin(async (req, res, ctx, idFlota) => {
  const actual = db.flotaPorId(idFlota);
  if (!actual) return fallo(res, 404, 'Ese elemento no existe');

  const c = await leerCuerpo(req);
  const { error, datos } = datosFlota(c, actual.servicio, { parcial: true });
  if (error) return fallo(res, 400, error);

  try {
    return responder(res, 200, { elemento: db.actualizarFlota(idFlota, datos) });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
});

/* Borra de verdad. Desactivar es lo habitual —y lo que hace el
   interruptor de la pantalla—, pero un elemento creado por error no
   tiene por qué quedarse ahí para siempre. */
const eliminarFlota = conAdmin((req, res, ctx, idFlota) => {
  const actual = db.flotaPorId(idFlota);
  if (!actual) return fallo(res, 404, 'Ese elemento no existe');
  db.borrarFlota(idFlota);
  return responder(res, 200, { ok: true });
});

/* ── Rutas: revisión de solicitudes ─────────────────────── */

/* Manda el expediente al equipo de revisión. No devuelve nada ni
   propaga errores: `correo.enviar` ya se traga los suyos, y un fallo
   de correo no puede tumbar un registro que sí quedó guardado. La
   solicitud está en la base y se ve igual en el panel. */
function avisarSolicitudDealer(idOrg) {
  const s = db.solicitudCompleta(idOrg, { porOrganizacion: true });
  if (s) correo.enviarSolicitudDealer(s);
}

const listarSolicitudes = conAdmin((req, res, ctx, consulta) => {
  const estado = ['pendiente', 'aprobada', 'rechazada'].includes(consulta?.get('estado'))
    ? consulta.get('estado') : 'pendiente';
  return responder(res, 200, {
    estado,
    pendientes: db.contarPendientes(),
    solicitudes: db.solicitudes(estado),
  });
});

/* ── Comprobantes ───────────────────────────────────────── */

/* Lo que ve el cliente: sus propios comprobantes. */
const misFacturas = conSesion((req, res, ctx) => {
  if (!ctx.organizacion) return responder(res, 200, { facturas: [] });
  return responder(res, 200, {
    facturas: db.facturasDe(ctx.organizacion.id).map((f) => ({
      id: f.id, numero: f.numero, tipo: f.tipo, ncf: f.ncf, fecha: f.fecha,
      concepto: f.concepto, subtotal: f.subtotal, itbis: f.itbis, total: f.total,
      anulada: !!f.anulado_por, hayPdf: !!f.ruta_pdf,
    })),
  });
});

/* Descarga del PDF.
 *
 * Se comprueba que el comprobante sea de quien lo pide —o que quien lo
 * pide sea administrador— antes de leer nada del disco. Un comprobante
 * lleva el RNC y la dirección de una empresa: no es un archivo público
 * aunque su nombre sea adivinable. */
const descargarFactura = conSesion((req, res, ctx, idFactura) => {
  const f = db.facturaPorId(idFactura);
  if (!f) return fallo(res, 404, 'Ese comprobante no existe');

  const esSuyo = ctx.organizacion && f.organizacion_id === ctx.organizacion.id;
  if (!esSuyo && !ctx.usuario.esAdmin) return fallo(res, 404, 'Ese comprobante no existe');

  const bytes = f.ruta_pdf && facturas.leerPdf(f.ruta_pdf);
  if (!bytes) return fallo(res, 404, 'El archivo del comprobante no está disponible');

  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': bytes.length,
    'Content-Disposition': `inline; filename="${f.numero}.pdf"`,
    // Privado y sin caché: lleva el RNC y la dirección de una empresa.
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(bytes);
});

/* El mismo comprobante, como página.
 *
 * Es la plantilla rellenada, no un resumen: quien no quiera abrir el
 * PDF —en un teléfono, con el correo desde el navegador— ve exactamente
 * el mismo documento y puede imprimirlo desde ahí. Se sirve con las
 * mismas comprobaciones de propiedad que el PDF. */
const verFactura = conSesion((req, res, ctx, idFactura) => {
  const f = db.facturaPorId(idFactura);
  if (!f) return fallo(res, 404, 'Ese comprobante no existe');

  const esSuyo = ctx.organizacion && f.organizacion_id === ctx.organizacion.id;
  if (!esSuyo && !ctx.usuario.esAdmin) return fallo(res, 404, 'Ese comprobante no existe');

  const html = Buffer.from(facturas.comoHtml(f), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': html.length,
    // Privado y sin caché: lleva el RNC y la dirección de una empresa.
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(html);
});

/* Administración: el listado, con filtro por mes. */
const listarFacturas = conAdmin((req, res, ctx, consulta) => {
  const mes = db.validarMes(consulta?.get('mes'))?.mes || null;
  return responder(res, 200, {
    mes,
    secuencias: db.secuenciasNcf(),
    /* Los pendientes NO se filtran por mes: son trabajo acumulado que
       hay que ver entero, no un corte del periodo que se esté mirando. */
    pendientes: facturas.pendientesDeRegularizar().map((f) => ({
      id: f.id, numero: f.numero, fecha: f.fecha,
      razon_social: f.razon_social, total: f.total,
    })),
    facturas: db.facturas({ mes }),
  });
});

/* Cargar un rango de NCF autorizado por la DGII.
 *
 * Es la puesta en marcha de la facturación fiscal, y por eso vive en
 * una pantalla y no en el código: cuando llegue la B02, se carga aquí
 * y el sistema empieza a emitir facturas de consumo sin que nadie
 * despliegue nada. */
const cargarSecuencia = conAdmin(async (req, res) => {
  const c = await leerCuerpo(req);
  try {
    const secuencia = db.cargarSecuencia({
      tipo: texto(c.tipo, 3),
      nombre: texto(c.nombre, 60),
      desde: c.desde,
      hasta: c.hasta,
      vence: texto(c.vence, 10) || null,
      usaSitio: !!c.usaSitio,
    });
    return responder(res, 201, {
      secuencia: { ...secuencia, quedan: secuencia.hasta - secuencia.siguiente + 1 },
    });
  } catch (e) {
    return fallo(res, e.codigo || 400, e.message);
  }
});

/* Exportación para el contador. Se entrega como CSV y no como JSON
   porque quien lo abre lo abre en una hoja de cálculo. */
const exportarFacturas = conAdmin((req, res, ctx, consulta) => {
  const mes = db.validarMes(consulta?.get('mes'))?.mes || null;
  const filas = db.facturas({ mes, limite: 5000 });

  /* Separador de PUNTO Y COMA, no coma: Excel en configuración regional
     española abre con coma como separador decimal y un CSV de comas le
     deja todo en una columna. */
  const escapar = (v) => {
    const s = String(v == null ? '' : v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = [
    ['Fecha', 'Numero', 'Tipo', 'NCF', 'Cliente', 'RNC', 'Subtotal', 'ITBIS', 'Total', 'Moneda', 'Anulada']
      .join(';'),
    ...filas.map((f) => [
      String(f.fecha).slice(0, 10), f.numero, f.tipo, f.ncf || '',
      f.razon_social || 'Consumidor final', f.rnc || '',
      f.subtotal, f.itbis, f.total, f.moneda, f.anulado_por ? 'si' : 'no',
    ].map(escapar).join(';')),
  ];

  /* BOM al principio: sin él, Excel abre el archivo como ANSI y los
     acentos de las razones sociales salen rotos. */
  const cuerpo = Buffer.from(`﻿${lineas.join('\r\n')}\r\n`, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': cuerpo.length,
    'Content-Disposition': `attachment; filename="comprobantes-${mes || 'todos'}.csv"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(cuerpo);
});

/* El paquete mensual nunca se envía: estas dos rutas son, a propósito,
   el único puente entre lote.js y el exterior. La primera solo calcula
   la vista previa; la segunda arma el archivo cuando el administrador
   decide descargarlo. */
const previaLoteContador = conAdmin((req, res, ctx, mes) => {
  try {
    return responder(res, 200, { previa: lote.previa(mes) });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
});

const descargarLoteContador = conAdmin((req, res, ctx, mes) => {
  try {
    const paquete = lote.armarPaquete(mes, { emisor: correo.EMPRESA });
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${paquete.nombre}"`,
      'Content-Length': paquete.zip.length,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(paquete.zip);
  } catch (e) {
    /* Los 500 que lanza lote.armarPaquete a propósito («Hay fechas
       irregulares: …», «El paquete no cuadra…») son lo único que le dice
       al administrador qué comprobante revisar, y esta ruta solo la ve él.
       Se les deja el mensaje; cualquier otro error sigue saliendo genérico. */
    if (e && e.codigo === 500 && /^(Hay fechas irregulares|El paquete no cuadra)/.test(e.message)) {
      console.error('lote del contador:', e.message);
      return fallo(res, 500, e.message);
    }
    return falloDe(res, e, 'lote del contador',
      e.codigo === 409 && Array.isArray(e.faltan) ? { faltan: e.faltan } : undefined);
  }
});

/* Reenviar a mano un comprobante que no salió. */
const reenviarFactura = conAdmin(async (req, res, ctx, idFactura) => {
  const f = db.facturaPorId(idFactura);
  if (!f) return fallo(res, 404, 'Ese comprobante no existe');

  const dueno = f.organizacion_id && db.propietarioDe(f.organizacion_id);
  await facturas.enviar(f, { correoCliente: dueno && dueno.correo });
  const despues = db.facturaPorId(idFactura);
  /* Qué salió en ESTA pulsación: `enviar` no repite lo ya entregado y la
     consola tiene que poder decirlo (auditoría 2026-10). */
  return responder(res, 200, {
    factura: despues,
    reenvio: { cliente: !f.enviada_cliente && !!despues.enviada_cliente, interna: !f.enviada_interna && !!despues.enviada_interna },
  });
});

/* Nota de crédito. Es lo único que anula un comprobante: el original
   nunca se borra ni se reescribe. */
const anularFactura = conAdmin(async (req, res, ctx, idFactura) => {
  const c = await leerCuerpo(req);
  const f = db.facturaPorId(idFactura);
  if (!f) return fallo(res, 404, 'Ese comprobante no existe');
  if (f.tipo === 'nota_credito') return fallo(res, 400, 'Una nota de crédito no se anula');
  if (f.anulado_por) return fallo(res, 409, 'Ese comprobante ya está anulado');

  /* El pago pasa a `devuelto` DENTRO de la emisión, en la misma
     transacción que la nota (#168). Aquí iba después, y un fallo del PDF
     entre medias dejaba la nota emitida con el pago `aprobado`. */
  const nota = facturas.emitirNotaCredito(f, { motivo: texto(c.motivo, 200) });

  const dueno = f.organizacion_id && db.propietarioDe(f.organizacion_id);
  /* Sin esperarla, pero con catch: es una promesa suelta, y una que
     se rechace sin manejador tumba el proceso. */
  facturas.enviar(nota, { correoCliente: dueno && dueno.correo })
    .catch((e) => console.error(`facturas: no se pudo enviar la nota ${nota.numero} · ${e.message}`));

  return responder(res, 201, { nota, original: db.facturaPorId(idFactura) });
});

/* ── Administración: pagos por transferencia ────────────────
 *
 * La contingencia del lanzamiento (PAGO-09): sin pasarela, el cliente
 * transfiere, el personal ve el ingreso en el banco y lo marca aquí.
 * Una persona otorga cupos y consume un NCF en nombre de otra
 * organización, así que las dos escrituras van por la bitácora
 * (conAdminEnNombreDe) y la aprobación es la MISMA transición de
 * siempre, pagos.confirmarPago; nunca la función de base suelta, que
 * no emite el comprobante (probar-transferencia.js vigila que no
 * aparezca en este archivo).
 *
 * Solo pagos con procesador 'transferencia' (D-06): un cobro de
 * pasarela lo resuelve la pasarela o su reconciliación, nunca una
 * persona pulsando un botón. */

const ESTADOS_PAGO_CONSOLA = ['pendiente', 'aprobado', 'rechazado'];

const listarPagosAdmin = conAdmin((req, res, ctx, consulta) => {
  const pedido = consulta?.get('estado');
  const estado = ESTADOS_PAGO_CONSOLA.includes(pedido) ? pedido : 'pendiente';
  return responder(res, 200, { estado, pagos: db.pagosParaConsola({ estado }) });
});

/* Consola de solo lectura de la fase 05.4 (MOD-14). Solo GET, sin
   escritura alguna: por eso no tocan ESCRITURAS_ADMIN_PROPIAS ni la
   bitácora. Los filtros se leen tal cual y db.js los pasa por su lista
   blanca; el tope de filas también es de db.js. */
const listarPublicacionesAdmin = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, db.publicacionesParaConsola({ estado: q.get('estado'), limite: q.get('limite') }));
});

const listarCobrosAdmin = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, db.cobrosParaConsola({
    tipo: q.get('tipo'), estado: q.get('estado'), limite: q.get('limite'),
  }));
});

const listarRenovacionesAdmin = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, db.renovacionesParaConsola({ limite: q.get('limite') }));
});

const devolverCobroSinAplicar = conAdmin(async (req, res, ctx, idPago) => {
  const c = await leerCuerpo(req);
  try {
    const pago = db.devolverCobroSinAplicar({
      idPago,
      idAdmin: ctx.usuario.id,
      motivo: c.motivo,
      ip: origen(req),
    });
    return responder(res, 200, { ok: true, pago });
  } catch (e) {
    return falloDe(res, e, 'devolver cobro sin aplicar');
  }
});
/* La función de db.js escribe esta acción dentro de la misma transacción
   que cambia el pago; la marca permite que la guarda de rutas lo compruebe
   sin envolverla otra vez en conAdminEnNombreDe. */
devolverCobroSinAplicar.bitacora = 'pago.devolver-sin-aplicar';

/* D-07, el pendiente que dejó anotado la fase 3. Sumar los cupos a
   una membresía vencida los regalaría sin plazo, y convertir la
   ampliación en una compra nueva sería decidir por el cliente qué
   compra. La única salida es anular y devolver el dinero en el banco. */
const AMPLIACION_HUERFANA = 'La membresía que ampliaba este pago ya no existe o ya venció. No se añadió '
  + 'capacidad ni se emitió comprobante. Anule el pago y devuelva la transferencia al cliente.';

/* Lo mismo para la publicación del particular (05.2-03): mientras la
   transferencia esperaba, el borrador se eliminó o dejó de serlo. Pasarlo
   a activo ahora publicaría algo que su dueño ya retiró, y una
   publicación nueva sería decidir por él qué publica. Como con la
   ampliación, la salida es anular y devolver el dinero. */
const PUBLICACION_HUERFANA = 'El borrador de esta publicación ya no existe o ya se publicó. No se '
  + 'publicó nada ni se emitió comprobante. Anule el pago y devuelva la transferencia al cliente.';

/* Y para la renovación (05.3-02): mientras la transferencia esperaba,
   la membresía se canceló o dejó de poder renovarse. Renovarla ahora
   resucitaría algo que se dio de baja, y convertir el pago en una
   compra nueva sería decidir por el cliente qué compra. Como con las
   dos anteriores, la salida es anular y devolver el dinero. */
const RENOVACION_HUERFANA = 'La membresía que renovaba este pago ya no existe o ya no se puede renovar. '
  + 'No se renovó nada ni se emitió comprobante. Anule el pago y devuelva la transferencia al cliente.';

const SOLO_TRANSFERENCIAS = 'Este pago no es por transferencia: lo resuelve su pasarela, no la consola.';

/* Lo que se comprueba ANTES de escribir, común a marcar y anular. Un
   409 aquí no deja fila de bitácora: no se intentó ninguna escritura. */
function pagoDeTransferencia(res, idPago) {
  const pago = db.pagoPorId(idPago);
  if (!pago) { fallo(res, 404, 'Ese pago no existe'); return null; }
  if (pago.procesador !== 'transferencia') { fallo(res, 409, SOLO_TRANSFERENCIAS); return null; }
  return pago;
}

const falloDe = (res, e, contexto = 'API', extra) => {
  if (e && Number.isInteger(e.codigo) && e.codigo >= 400 && e.codigo <= 499) {
    return fallo(res, e.codigo, e.message, extra);
  }
  console.error(`${contexto}: error interno`, e);
  return fallo(res, 500, 'Error del servidor');
};

const falloInterno = (res, e) => falloDe(res, e, 'pagos');

const marcarTransferenciaRecibida = conAdminEnNombreDe('pago.transferencia_recibida', async (req, res, ctx, idPago) => {
  const c = await leerCuerpo(req);
  // Opcional: la referencia que da el banco, que es lo que contesta un reclamo.
  const motivo = texto(c.motivo, 300);

  const pago = pagoDeTransferencia(res, idPago);
  if (!pago) return undefined;
  if (pago.estado === 'rechazado' || pago.estado === 'devuelto') {
    return fallo(res, 409, `Ese pago está ${pago.estado}: no se puede marcar como recibido.`);
  }

  const intencion = intencionDePago(pago);
  const esAmpliacion = intencion.tipo === 'ampliacion';
  /* Solo con el pago pendiente: pulsar otra vez sobre uno ya aprobado
     no suma nada (aprobarPago devuelve yaEstaba) y es justo lo que
     completa un comprobante cuya emisión falló. */
  if (pago.estado === 'pendiente' && esAmpliacion
    && !(intencion.idSusc && db.suscripcion(intencion.idSusc, pago.organizacion_id))) {
    return fallo(res, 409, AMPLIACION_HUERFANA);
  }
  const esPublicacion = intencion.tipo === 'publicacion';
  if (pago.estado === 'pendiente' && esPublicacion) {
    const a = intencion.idAnuncio ? db.anuncio(intencion.idAnuncio) : null;
    if (!a || a.organizacion_id !== pago.organizacion_id || a.estado !== 'borrador') {
      return fallo(res, 409, PUBLICACION_HUERFANA);
    }
  }
  const esRenovacion = intencion.tipo === 'renovacion';
  if (pago.estado === 'pendiente' && esRenovacion
    && !(intencion.idSusc && db.suscripcionRenovable(intencion.idSusc, pago.organizacion_id))) {
    return fallo(res, 409, RENOVACION_HUERFANA);
  }

  let r;
  try {
    r = pagos.confirmarPago(idPago, { envolver: (aprobar) => ctx.enNombreDe(pago.organizacion_id,
        { objetoTipo: 'pago', objetoId: idPago, motivo },
        () => {
          const hecho = aprobar();
          return {
            antes: { estado: pago.estado },
            despues: {
              estado: hecho.pago.estado,
              referencia: pago.referencia,
              total: pago.total,
              idSusc: (hecho.membresia && hecho.membresia.id) || null,
              yaEstaba: hecho.yaEstaba,
            },
            resultado: hecho,
          };
        }),
    });
  } catch (e) {
    /* La carrera: la membresía existía al comprobarlo y ya no al
       aprobar. aprobarPago lanza 404 (no existe) o, desde la 05.4-01,
       409 (ya no está viva: venció o cambió de estado) dentro del
       SAVEPOINT, que se deshace entero (ni cupos ni fila), y al
       personal se le dice lo mismo que si se hubiera visto antes. */
    if ((e.codigo === 404 || e.codigo === 409) && esAmpliacion) return fallo(res, 409, AMPLIACION_HUERFANA);
    /* La misma carrera con la publicación: el borrador se eliminó (404)
       o se publicó/retiró (409) entre la comprobación y la aprobación.
       El SAVEPOINT ya deshizo suscripción y activación, y la fila de la
       bitácora tampoco queda. Un 409 con el borrador todavía en pie es
       otra carrera (el pago lo resolvió otro a la vez) y se dice tal cual. */
    if (esPublicacion && (e.codigo === 404
      || (e.codigo === 409 && (db.anuncio(intencion.idAnuncio) || {}).estado !== 'borrador'))) {
      return fallo(res, 409, PUBLICACION_HUERFANA);
    }
    /* Y con la renovación: la membresía se canceló o se borró (409 o
       404 de aplicarRenovacion) entre la comprobación y la aprobación.
       El SAVEPOINT de aprobarPago ya deshizo todo. Un 409 con la
       membresía todavía renovable es otra carrera y se dice tal cual. */
    if (esRenovacion && (e.codigo === 404 || e.codigo === 409)
      && !(intencion.idSusc && db.suscripcionRenovable(intencion.idSusc, pago.organizacion_id))) {
      return fallo(res, 409, RENOVACION_HUERFANA);
    }
    return falloInterno(res, e);
  }

  const cuerpo = {
    pago: pagoPublico(r.pago),
    membresia: r.membresia,
    comprobante: comprobantePublico(r.comprobante),
    yaEstaba: r.yaEstaba,
  };
  /* El pago quedó aprobado aunque la emisión fallara: no se deshace un
     ingreso que entró. El comprobante sale en «pendientes» de Facturas
     y pulsar «recibido» otra vez lo emite (recuperación de la fase 3). */
  if (!r.comprobante && r.pago.estado === 'aprobado' && r.pago.total > 0) {
    cuerpo.aviso = 'El pago quedó aprobado y lo comprado quedó activado, pero el comprobante no se pudo '
      + 'emitir. Aparece en los pendientes de Facturas; vuelva a marcarlo como recibido para emitirlo.';
  }
  return responder(res, 200, cuerpo);
});

/* D-08. Queda 'rechazado', no 'devuelto': 'devuelto' es para un pago
   aprobado con su nota de crédito B04, y aquí no hubo ni cupos ni NCF.
   Si el cliente llegó a transferir, el dinero se devuelve en el banco. */
const anularTransferencia = conAdminEnNombreDe('pago.transferencia_anulada', async (req, res, ctx, idPago) => {
  const c = await leerCuerpo(req);
  const motivo = texto(c.motivo, 300);
  if (!motivo || motivo.length < 5) {
    return fallo(res, 400, 'Escriba el motivo de la anulación: se le envía al cliente.');
  }

  const pago = pagoDeTransferencia(res, idPago);
  if (!pago) return undefined;
  if (pago.estado !== 'pendiente') {
    return fallo(res, 409, pago.estado === 'aprobado'
      ? 'Ese pago ya está aprobado. Para devolverlo, anule su comprobante con una nota de crédito en Facturas.'
      : `Ese pago ya está ${pago.estado}.`);
  }

  let r;
  try {
    r = ctx.enNombreDe(pago.organizacion_id, { objetoTipo: 'pago', objetoId: idPago, motivo }, () => {
      const hecho = pagos.rechazarPago(idPago, { motivo });
      // Otro lo resolvió entre la lectura y aquí: sin cambio no hay fila.
      if (!hecho.cambiado) {
        throw Object.assign(new Error(`Ese pago ya está ${hecho.pago.estado}.`), { codigo: 409 });
      }
      return {
        antes: { estado: pago.estado },
        despues: { estado: hecho.pago.estado, referencia: pago.referencia, total: pago.total },
        resultado: hecho,
      };
    });
  } catch (e) {
    return falloInterno(res, e);
  }

  const intencion = intencionDePago(pago);
  if (intencion.correoCliente) {
    sinEsperar(`anulación de la transferencia ${pago.referencia}`, () => correo.enviarTransferenciaAnulada({
      para: intencion.correoCliente,
      nombre: (intencion.cliente && intencion.cliente.razonSocial) || null,
      referencia: pago.referencia,
      motivo,
    }));
  }

  return responder(res, 200, { pago: pagoPublico(r.pago), motivo });
});

/* El cliente cancela su propia transferencia pedida y no pagada (Victor,
   2026-12-01). Mismo efecto que la anulación de la consola: el pago pasa
   a rechazado, no se activa nada y el borrador vuelve a poder borrarse.
   Sin correo: lo pidió él mismo. */
const cancelarMiTransferencia = conSesion((req, res, ctx, idPago) => {
  const pago = db.pagoPorId(idPago);
  if (!pago || !ctx.organizacion || pago.organizacion_id !== ctx.organizacion.id) {
    return fallo(res, 404, 'Ese pago no existe');
  }
  if (pago.procesador !== 'transferencia') return fallo(res, 409, SOLO_TRANSFERENCIAS);
  if (pago.estado !== 'pendiente') return fallo(res, 409, `Ese pago ya está ${pago.estado}.`);
  const hecho = pagos.rechazarPago(idPago, { motivo: 'Cancelado por el cliente' });
  if (!hecho.cambiado) return fallo(res, 409, `Ese pago ya está ${hecho.pago.estado}.`);
  return responder(res, 200, { pago: pagoPublico(hecho.pago) });
});

/* Quién aceptó qué condiciones y cuándo.
 *
 * Es la respuesta a «demuestre que esta persona aceptó esto», y por eso
 * entrega también la versión y la fecha, no solo un sí. Lleva la IP,
 * que es dato personal, así que exige sesión de administrador como el
 * expediente de dealer. */
const verAceptaciones = conAdmin((req, res, ctx, consulta) => {
  const doc = consulta?.get('documento');
  return responder(res, 200, {
    documentos: legales.DOCUMENTOS.map((d) => ({
      id: d.id, nombre: d.nombre, version: d.version, vigenteDesde: d.vigenteDesde,
    })),
    documento: legales.documento(doc) ? doc : null,
    aceptaciones: db.historialAceptaciones({ documento: legales.documento(doc) ? doc : null }),
  });
});

/* Origen de las cuentas y lo que pagaron, por fuente y campaña. Es la
   medición del plan de publicidad (`.planning/PLAN-PUBLICIDAD.md` §5). */
const verOrigenes = conAdmin((req, res, ctx, consulta) => {
  const fecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
  const desde = fecha(consulta?.get('desde'));
  const hasta = fecha(consulta?.get('hasta'));
  return responder(res, 200, { desde, hasta, origenes: db.resumenOrigenes({ desde, hasta }) });
});

/* Expediente completo, con el RNC. Es la única ruta que lo entrega, y
   exige sesión de administrador. */
const verSolicitud = conAdmin((req, res, ctx, idSolicitud) => {
  const s = db.solicitudCompleta(idSolicitud);
  if (!s) return fallo(res, 404, 'Esa solicitud no existe');
  return responder(res, 200, { solicitud: s });
});

/* Aprobar o rechazar el alta cambia `estado_revision` de otra
   organización: va por la bitácora. Un intento que falla (409 porque
   ya estaba resuelta) lanza dentro del SAVEPOINT y no deja fila. El
   correo al dealer va FUERA de la transacción, después. */
const resolverSolicitud = conAdminEnNombreDe('dealer.resolver', async (req, res, ctx, idSolicitud) => {
  const c = await leerCuerpo(req);
  const aprobar = c.decision === 'aprobar';
  if (!aprobar && c.decision !== 'rechazar') {
    return fallo(res, 400, 'La decisión debe ser aprobar o rechazar');
  }
  const motivo = texto(c.motivo, 500);
  if (!aprobar && !motivo) return fallo(res, 400, 'Escriba el motivo del rechazo');

  const previa = db.solicitudCompleta(idSolicitud);
  if (!previa) return fallo(res, 404, 'Esa solicitud no existe');

  let s;
  try {
    s = ctx.enNombreDe(previa.organizacion_id,
      { objetoTipo: 'solicitud_dealer', objetoId: idSolicitud, motivo },
      (org) => {
        const hecha = db.resolverSolicitud(idSolicitud, { aprobar, idRevisor: ctx.usuario.id, motivo });
        return {
          antes: { solicitud: previa.estado, estado_revision: org.estado_revision },
          despues: { solicitud: hecha.estado, estado_revision: aprobar ? 'aprobada' : 'rechazada' },
          resultado: hecha,
        };
      });
  } catch (e) {
    return falloDe(res, e, 'API');
  }

  correo.enviarResolucionDealer({
    para: s.correo_solicitante,
    nombre: s.solicitante,
    empresa: s.razon_social,
    aprobada: aprobar,
    motivo,
    slug: s.slug,
  });

  return responder(res, 200, { solicitud: s, pendientes: db.contarPendientes() });
});

/* ── Rutas: sucursales ──────────────────────────────────── */

/* Publicar y editar sucursales queda en manos de quien administra la
   organización: un vendedor puede publicar equipos, pero no cambiar
   dónde dice la empresa que está. */
const puedeAdministrar = (ctx) =>
  ['propietario', 'administrador'].includes(ctx.organizacion.rol);

function datosSucursal(c) {
  if (!texto(c.nombre, 80)) return { error: 'Escriba un nombre para la sucursal' };
  if (!texto(c.provincia, 60)) return { error: 'Indique la provincia' };
  if (!texto(c.direccion, 200) || String(c.direccion).trim().length < 8) {
    return { error: 'Indique la dirección de la sucursal' };
  }
  if (!telefonoValido(c.telefono)) return { error: 'Indique un teléfono de 10 dígitos' };
  if (c.whatsapp && !telefonoValido(c.whatsapp)) return { error: 'El WhatsApp debe tener 10 dígitos' };

  return {
    datos: {
      nombre: texto(c.nombre, 80),
      provincia: texto(c.provincia, 60),
      municipio: texto(c.municipio, 60),
      direccion: texto(c.direccion, 200),
      telefono: texto(c.telefono, 40),
      whatsapp: texto(c.whatsapp, 40),
      horario: texto(c.horario, 80),
    },
  };
}

const listarSucursales = conSesion((req, res, ctx) =>
  responder(res, 200, { sucursales: db.sucursalesDe(ctx.organizacion.id) }));

const crearSucursal = conSesion(async (req, res, ctx) => {
  if (!puedeAdministrar(ctx)) return fallo(res, 403, 'No tiene permiso para administrar sucursales');
  if (ctx.organizacion.tipo !== 'dealer') {
    return fallo(res, 403, 'Las sucursales son para cuentas de empresa. Registre el RNC primero.');
  }
  const v = datosSucursal(await leerCuerpo(req));
  if (v.error) return fallo(res, 400, v.error);

  // Tope defensivo: mil sucursales es un error de guion, no un dealer.
  if (db.sucursalesDe(ctx.organizacion.id).length >= 50) {
    return fallo(res, 409, 'Ha alcanzado el máximo de sucursales. Escríbanos si necesita más.');
  }

  const idSucursal = db.crearSucursal(ctx.organizacion.id, v.datos);
  return responder(res, 201, { sucursal: db.sucursal(idSucursal, ctx.organizacion.id) });
});

const editarSucursal = conSesion(async (req, res, ctx, idSucursal) => {
  if (!puedeAdministrar(ctx)) return fallo(res, 403, 'No tiene permiso para administrar sucursales');
  const c = await leerCuerpo(req);

  if (c.principal === true) {
    if (!db.marcarPrincipal(idSucursal, ctx.organizacion.id)) return fallo(res, 404, 'Esa sucursal no existe');
    return responder(res, 200, { sucursales: db.sucursalesDe(ctx.organizacion.id) });
  }

  const v = datosSucursal(c);
  if (v.error) return fallo(res, 400, v.error);

  const r = db.actualizarSucursal(idSucursal, ctx.organizacion.id, v.datos);
  if (!r.changes) return fallo(res, 404, 'Esa sucursal no existe');
  return responder(res, 200, { sucursal: db.sucursal(idSucursal, ctx.organizacion.id) });
});

const borrarSucursal = conSesion((req, res, ctx, idSucursal) => {
  if (!puedeAdministrar(ctx)) return fallo(res, 403, 'No tiene permiso para administrar sucursales');
  const r = db.desactivarSucursal(idSucursal, ctx.organizacion.id);
  if (!r.ok) {
    return fallo(res, r.motivo === 'principal' ? 409 : 404,
      r.motivo === 'principal'
        ? 'No se puede retirar la oficina principal. Marque otra como principal primero.'
        : 'Esa sucursal no existe');
  }
  return responder(res, 200, { sucursales: db.sucursalesDe(ctx.organizacion.id) });
});

const listarDealers = (req, res) => responder(res, 200, { dealers: db.dealersPublicos() });

function verDealer(req, res, ctx, slug) {
  const d = db.dealerPorSlug(slug);
  if (!d) return fallo(res, 404, 'Ese dealer no existe');

  const pagina = db.paginaDe(d.id, { soloVisibles: true });

  /* Sin límite: `anunciosPublicos` pagina de 24 en 24 por defecto y
     aquí no se le pasaba nada, así que un dealer con cuarenta equipos
     enseñaba veinticuatro y su propia página le decía que tenía
     veinticuatro. La página de un dealer es su escaparate entero. */
  return responder(res, 200, {
    dealer: { ...d, verificada: !!d.verificada },
    sucursales: db.sucursalesDe(d.id),
    anuncios: db.anunciosPublicos({ organizacion: d.id, porPagina: 500 }, { sinTope: true }),
    enlaces: pagina.enlaces,
    galeria: pagina.galeria,
    secciones: pagina.secciones,
  });
}

/* El sello de verificado, desde la pantalla de administración.
 *
 * Solo se concedía con `node tools/admin.js`, en el alta por línea de
 * comandos: un dealer que se registraba por el sitio no podía
 * obtenerlo nunca. La pastilla verde se pinta en cinco pantallas para
 * una condición que era inalcanzable por la vía normal. */
/* Va por la bitácora (ADMIN-05): cambia el sello de otra organización.
   Se anota aunque el valor no cambie: alguien pulsó, y eso es lo que la
   bitácora cuenta. */
const verificarOrganizacion = conAdminEnNombreDe('organizacion.verificar', async (req, res, ctx, idOrg) => {
  const c = await leerCuerpo(req);
  const verificada = !!c.verificada;
  const motivo = texto(c.motivo, 300);
  try {
    ctx.enNombreDe(idOrg, { objetoTipo: 'organizacion', objetoId: idOrg, motivo }, (org) => {
      /* Las dos reglas van DENTRO: un error lanzado aquí deshace el
         SAVEPOINT y no deja fila, que es lo correcto para algo que no
         llegó a hacerse.

         El sello dice que se cotejó «la existencia registral del
         negocio»: no tiene sentido en una cuenta particular ni en una
         empresa cuya alta no se ha aprobado todavía (o se rechazó). */
      if (verificada && (org.tipo !== 'dealer' || org.estado_revision !== 'aprobada')) {
        throw Object.assign(new Error('Solo se verifica una empresa dealer con el alta aprobada'), { codigo: 409 });
      }
      /* Retirarlo es lo que genera el reclamo «¿por qué me lo
         quitaron?». Sin un motivo escrito, la bitácora dice quién y
         cuándo pero no contesta lo único que se va a preguntar. */
      if (!verificada && org.verificada && !motivo) {
        throw Object.assign(new Error('Escriba el motivo para retirar el sello'), { codigo: 400 });
      }
      db.marcarVerificada(idOrg, verificada);
      return { antes: { verificada: !!org.verificada }, despues: { verificada } };
    });
  } catch (e) {
    if (e.codigo === 404) return fallo(res, 404, 'Esa empresa no existe');
    return falloDe(res, e, 'API');
  }
  return responder(res, 200, { verificada });
});

/* El directorio de empresas para el personal. De solo lectura: el
   sello se cambia por verificarOrganizacion, que pasa por la bitácora. */
const listarOrganizacionesAdmin = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, {
    empresas: db.organizacionesAdmin({
      estado: texto(q.get('estado'), 20),
      q: texto(q.get('q'), 80),
    }),
  });
});

/* ── Revisión del número de serie (ADMIN-03) ─────────────── */

const listarSeries = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  return responder(res, 200, { series: db.seriesParaRevisar({ estado: texto(q.get('estado'), 20) }) });
});

/* El resultado va por la bitácora sobre la organización dueña del
   anuncio: «yo no tengo ninguna observación en mi serie» se contesta
   con la fila. La fila guarda el resultado y la nota, NO la serie: la
   bitácora la lee todo el personal y la serie no le hace falta. */
const revisarSerie = conAdminEnNombreDe('anuncio.serie', async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const resultado = String(c.resultado || '');
  if (!['conforme', 'observada', 'pendiente'].includes(resultado)) {
    return fallo(res, 400, 'El resultado es «conforme», «observada» o «pendiente»');
  }
  const nota = resultado === 'pendiente' ? null : texto(c.nota, 500);
  if (resultado === 'observada' && !nota) {
    return fallo(res, 400, 'Escriba qué no cuadra: es lo que lee el vendedor');
  }

  const a = db.anuncioSerie(idAnuncio);
  if (!a || !String(a.serie || '').trim()) return fallo(res, 404, 'Ese anuncio no existe o no declaró serie');

  try {
    ctx.enNombreDe(a.organizacion_id, { objetoTipo: 'anuncio', objetoId: idAnuncio, motivo: nota }, () => {
      db.anotarRevisionSerie(idAnuncio, {
        resultado, nota, nombreAdmin: ctx.usuario.nombre || ctx.usuario.correo,
      });
      return {
        antes: { revision: a.serie_revision || 'pendiente', nota: a.serie_nota || null },
        despues: { revision: resultado, nota },
      };
    });
  } catch (e) {
    return falloDe(res, e, 'API');
  }
  return responder(res, 200, { ok: true, resultado });
});

/* La bitácora se lee por aquí y por ningún otro sitio. No existe, ni
   debe existir, una ruta que la edite, la borre o le añada filas: las
   filas solo nacen dentro de db.enNombreDe. */
const listarBitacora = conAdmin((req, res, ctx, consulta) => {
  const q = consulta || new URLSearchParams();
  const organizacion = texto(q.get('organizacion'), 64);
  const pedido = parseInt(q.get('limite'), 10);
  const limite = Number.isFinite(pedido) ? Math.min(Math.max(pedido, 1), 500) : 200;
  return responder(res, 200, {
    entradas: db.bitacora({ organizacion, limite }),
    organizaciones: db.organizacionesEnBitacora(),
    acciones: db.ACCIONES_BITACORA,
    organizacion: organizacion || null,
  });
});

/* ── Rutas: la página propia del dealer ─────────────────── */

/* Las reglas para tener página, comprobadas en el servidor y
 * enseñadas en pantalla.
 *
 * Se devuelven SIEMPRE las seis, cumplidas o no, porque la lista es lo
 * que hace que armar la página sea intuitivo: el dealer ve en todo
 * momento qué le falta, en vez de descubrirlo al pulsar publicar.
 *
 * Las tres primeras son para PODER tener página; las tres últimas, para
 * publicarla. Todo lo demás —logotipo, banner, galería, redes,
 * secciones— es opcional y se puede ir añadiendo después, que es lo que
 * se pidió: que no haga falta tenerlo todo para empezar. */
const MINIMO_ANUNCIOS = 5;
const MINIMO_DESCRIPCION = 80;

function reglasDePagina(org, pagina) {
  const publicados = db.contarAnunciosPublicados(org.id);
  const descripcion = String((pagina && pagina.descripcion) || '').trim();
  const tieneContacto = !!(pagina && (pagina.correo_publico || pagina.telefono_publico));

  const reglas = [
    {
      id: 'aprobada',
      titulo: 'Su cuenta de dealer está aprobada',
      /* `ctx.organizacion` es la fila de la base tal cual, en
         snake_case: quien la mira en camelCase —como la respuesta de
         sesión— obtiene undefined y la regla queda siempre en falso. */
      cumple: org.estado_revision === 'aprobada',
      falta: 'Su solicitud todavía está en revisión. Le avisamos por correo en cuanto se resuelva.',
      paraCrear: true,
    },
    {
      id: 'plan',
      titulo: 'Tiene un plan que incluye página propia',
      cumple: !!org.perfil_publico,
      falta: 'La página propia va incluida en el nivel Premium. Se activa al contratar ese nivel.',
      paraCrear: true,
    },
    {
      id: 'anuncios',
      titulo: `Tiene ${MINIMO_ANUNCIOS} o más equipos publicados`,
      cumple: publicados >= MINIMO_ANUNCIOS,
      detalle: `${publicados} de ${MINIMO_ANUNCIOS}`,
      falta: `Le faltan ${Math.max(0, MINIMO_ANUNCIOS - publicados)} equipo(s). `
        + 'Una página con dos máquinas no convence a nadie, y por eso el mínimo. '
        + 'Cuentan los que están publicados; los pausados y los vendidos no.',
      paraCrear: true,
    },
    {
      id: 'nombre',
      titulo: 'La empresa tiene nombre',
      cumple: !!String((pagina && pagina.nombre) || '').trim(),
      falta: 'Escriba el nombre con el que quiere que se le conozca.',
      paraCrear: false,
    },
    {
      id: 'descripcion',
      titulo: 'Ha escrito una descripción',
      cumple: descripcion.length >= MINIMO_DESCRIPCION,
      /* Cumplida, el contador deja de comparar: «209 de 80 caracteres»
         se lee como un error, no como algo resuelto. */
      detalle: descripcion.length >= MINIMO_DESCRIPCION
        ? `${descripcion.length} caracteres`
        : `${descripcion.length} de ${MINIMO_DESCRIPCION} caracteres`,
      falta: `Cuente en pocas líneas a qué se dedica y qué le distingue. `
        + `Mínimo ${MINIMO_DESCRIPCION} caracteres.`,
      paraCrear: false,
    },
    {
      id: 'contacto',
      titulo: 'Hay una forma de contactarle',
      cumple: tieneContacto,
      falta: 'Añada al menos un correo o un teléfono públicos. '
        + 'No se usa el de su cuenta: ese es con el que usted entra.',
      paraCrear: false,
    },
  ];

  const paraCrear = reglas.filter((r) => r.paraCrear);
  return {
    reglas,
    publicados,
    minimoAnuncios: MINIMO_ANUNCIOS,
    puedeCrear: paraCrear.every((r) => r.cumple),
    puedePublicar: reglas.every((r) => r.cumple),
  };
}

/* Quien administra la organización y es dealer. Un vendedor publica
   equipos, pero la página de la empresa no es suya. */
const conPagina = (manejador) => conSesion((req, res, ctx, ...resto) => {
  const org = ctx.organizacion;
  if (!org || org.tipo !== 'dealer') {
    return fallo(res, 404, 'Su cuenta no tiene página de empresa');
  }
  if (!puedeAdministrar(ctx)) {
    return fallo(res, 403, 'Solo quien administra la empresa puede editar su página');
  }
  return manejador(req, res, ctx, ...resto);
});

/* ── Núcleo de la página, compartido por el dealer y el personal ──
 *
 * Fase 7 (ADMIN-04): el personal edita la página de un dealer en su
 * nombre. En vez de copiar los manejadores, cada escritura vive aquí UNA
 * vez —validación incluida— y la llaman dos envoltorios: el del dueño
 * (conPagina) y el del personal (conAdminEnNombreDe). Así la página que
 * arregla soporte pasa exactamente por las mismas comprobaciones que la
 * que arma el dealer, y un arreglo en una no se olvida en la otra.
 *
 * Cada núcleo recibe la fila de la organización, lo que mandó el
 * navegador y, si la ruta lo lleva, el id del bloque o de la foto.
 * Escribe y devuelve `{ codigo, respuesta, antes, despues }`: `respuesta`
 * es lo que ve el navegador (idéntica en los dos caminos) y `antes` /
 * `despues`, lo que anota la bitácora.
 *
 * Los errores se LANZAN con `codigo`. Dentro de enNombreDe eso deshace el
 * SAVEPOINT y no deja fila; fuera, `manejar` los convierte en la misma
 * respuesta que daba fallo() antes de partir los manejadores. */

const errorPagina = (codigo, mensaje) => Object.assign(new Error(mensaje), { codigo });

function vistaDePagina(org) {
  const pagina = db.paginaDe(org.id);
  return {
    pagina,
    ...reglasDePagina(org, pagina),
    /* La dirección donde se verá, para que pueda copiarla y
       comprobarla antes de publicar. */
    direccion: pagina.slug ? `/dealer.html?d=${pagina.slug}` : null,
    /* «Publicada» no basta: si la cuenta deja de cumplir (revisión, perfil
       público) la ruta pública da 404 y el dealer creía que se veía
       (E2E-NEGOCIO-4). Es la misma consulta que usa `verDealer`. */
    visible: !!(pagina.slug && db.dealerPorSlug(pagina.slug)),
  };
}

/* Campos básicos: la clave que manda el navegador → la columna. Sirve
   para leer el «antes» de la fila sin otra consulta. */
const COLUMNAS_PAGINA = {
  nombre: 'nombre',
  descripcion: 'descripcion',
  lema: 'lema',
  web: 'web',
  correoPublico: 'correo_publico',
  telefonoPublico: 'telefono_publico',
  logo: 'logo',
  banner: 'banner',
};

function nucleoEditarPagina(org, c) {
  const datos = {};

  if (c.nombre !== undefined) {
    const n = texto(c.nombre, 160);
    if (!n) throw errorPagina(400, 'El nombre de la empresa no puede quedar vacío');
    datos.nombre = n;
  }
  if (c.descripcion !== undefined) datos.descripcion = texto(c.descripcion, 2000) || '';
  if (c.lema !== undefined) datos.lema = texto(c.lema, 120) || '';
  if (c.web !== undefined) {
    const w = texto(c.web, 200) || '';
    if (w && !/^https?:\/\//i.test(w)) throw errorPagina(400, 'La web debe empezar por http:// o https://');
    datos.web = w;
  }
  if (c.correoPublico !== undefined) {
    const correoPub = texto(c.correoPublico, 160) || '';
    if (correoPub && !correoValido(correoPub)) throw errorPagina(400, 'Escriba un correo válido');
    datos.correoPublico = correoPub;
  }
  if (c.telefonoPublico !== undefined) {
    const tel = texto(c.telefonoPublico, 20) || '';
    if (tel && !telefonoValido(tel)) throw errorPagina(400, 'El teléfono debe tener 10 dígitos');
    datos.telefonoPublico = tel;
  }

  /* Logotipo y banner: SOLO rutas que devolvió la subida de este sitio.
     Es la misma comprobación que la portada, y por el mismo motivo: una
     URL de un tercero se salta la política de contenidos del navegador
     y además la puede cambiar o retirar su dueño cuando quiera. */
  for (const [clave, rotulo] of [['logo', 'El logotipo'], ['banner', 'La imagen de portada']]) {
    if (c[clave] === undefined) continue;
    const ruta = String(c[clave] || '');
    if (ruta && !esRutaDeFoto(ruta)) {
      throw errorPagina(400, `${rotulo} tiene que ser una imagen subida al sitio`);
    }
    datos[clave] = ruta;
  }

  const antes = {};
  const despues = {};
  Object.keys(datos).forEach((clave) => {
    const previo = org[COLUMNAS_PAGINA[clave]];
    antes[clave] = previo == null ? null : previo;
    // Cadena vacía es «quitar»; en la bitácora se lee mejor como nada.
    despues[clave] = datos[clave] === '' ? null : datos[clave];
  });

  const pagina = db.guardarPagina(org.id, datos);
  return { respuesta: { pagina, ...reglasDePagina(org, pagina) }, antes, despues };
}

/* ── Secciones de la página ─────────────────────────────── */

const TIPOS_SECCION = ['texto', 'galeria', 'marcas', 'servicios', 'destacados', 'sucursales', 'inventario'];

/* Lo que cada tipo de bloque guarda. Se valida aquí y no se confía en
   lo que mande el navegador: `cuerpo` acaba en la página pública. */
function cuerpoDeSeccion(tipo, crudo) {
  const c = crudo || {};
  if (tipo === 'texto') return { texto: texto(c.texto, 4000) || '' };
  if (tipo === 'marcas' || tipo === 'servicios') {
    return {
      lista: (Array.isArray(c.lista) ? c.lista : [])
        .map((x) => texto(x, 80)).filter(Boolean).slice(0, 40),
    };
  }
  if (tipo === 'destacados') {
    return {
      anuncios: (Array.isArray(c.anuncios) ? c.anuncios : [])
        .map((x) => texto(x, 80)).filter(Boolean).slice(0, 12),
    };
  }
  /* galeria, sucursales e inventario no guardan nada: se pintan con lo
     que ya hay en la base. */
  return {};
}

function nucleoCrearSeccion(org, c) {
  const tipo = String(c.tipo || '');
  if (!TIPOS_SECCION.includes(tipo)) throw errorPagina(400, 'Ese tipo de bloque no existe');

  /* Un tope, porque una página con cincuenta bloques no es una página.
     Con siete tipos disponibles, veinte da margen de sobra para
     repetir los de texto y destacados varias veces. */
  if (db.seccionesDe(org.id).length >= 20) {
    throw errorPagina(400, 'Su página ya tiene veinte bloques');
  }

  const titulo = texto(c.titulo, 120);
  const idSeccion = db.crearSeccion(org.id, { tipo, titulo, cuerpo: cuerpoDeSeccion(tipo, c.cuerpo) });
  return {
    codigo: 201,
    respuesta: { id: idSeccion, secciones: db.seccionesDe(org.id) },
    antes: null,
    despues: { bloque: tipo, titulo },
  };
}

function seccionDe(org, idSeccion) {
  const actual = db.seccionesDe(org.id).find((s) => s.id === idSeccion);
  if (!actual) throw errorPagina(404, 'Ese bloque no existe');
  return actual;
}

function nucleoEditarSeccion(org, c, idSeccion) {
  const actual = seccionDe(org, idSeccion);

  const cambios = {};
  if (c.titulo !== undefined) cambios.titulo = texto(c.titulo, 120);
  if (c.visible !== undefined) cambios.visible = !!c.visible;
  if (c.cuerpo !== undefined) cambios.cuerpo = cuerpoDeSeccion(actual.tipo, c.cuerpo);

  db.editarSeccion(idSeccion, org.id, cambios);

  const antes = { bloque: actual.tipo };
  Object.keys(cambios).forEach((k) => { antes[k] = actual[k] === undefined ? null : actual[k]; });
  return {
    respuesta: { secciones: db.seccionesDe(org.id) },
    antes,
    despues: { bloque: actual.tipo, ...cambios },
  };
}

function nucleoBorrarSeccion(org, c, idSeccion) {
  const actual = seccionDe(org, idSeccion);
  if (!db.borrarSeccion(idSeccion, org.id)) throw errorPagina(404, 'Ese bloque no existe');
  return {
    respuesta: { secciones: db.seccionesDe(org.id) },
    antes: { bloque: actual.tipo, titulo: actual.titulo },
    despues: { bloque: null },
  };
}

function nucleoOrdenarSecciones(org, c) {
  const ids = (Array.isArray(c.ids) ? c.ids : []).map((x) => String(x));
  if (!ids.length) throw errorPagina(400, 'Indique el orden de los bloques');
  // El orden se anota por tipo de bloque: los ids no le dicen nada a nadie.
  const antes = db.seccionesDe(org.id).map((s) => s.tipo);
  const secciones = db.ordenarSecciones(org.id, ids);
  return {
    respuesta: { secciones },
    antes: { orden: antes },
    despues: { orden: secciones.map((s) => s.tipo) },
  };
}

/* ── Galería y enlaces ──────────────────────────────────── */

function nucleoAnadirFoto(org, c) {
  const url = String(c.url || '');
  if (!esRutaDeFoto(url)) throw errorPagina(400, 'La fotografía tiene que subirse al sitio');
  if (db.galeriaDe(org.id).length >= 24) {
    throw errorPagina(400, 'Su galería ya tiene veinticuatro fotografías');
  }
  db.anadirAGaleria(org.id, { url, alt: texto(c.alt, 160) });
  return { codigo: 201, respuesta: { galeria: db.galeriaDe(org.id) }, antes: null, despues: { foto: url } };
}

function nucleoQuitarFoto(org, c, idFoto) {
  const foto = db.galeriaDe(org.id).find((f) => f.id === idFoto);
  if (!foto || !db.quitarDeGaleria(idFoto, org.id)) throw errorPagina(404, 'Esa fotografía no existe');
  return {
    respuesta: { galeria: db.galeriaDe(org.id) },
    antes: { foto: foto.url },
    despues: { foto: null },
  };
}

const TIPOS_ENLACE = ['instagram', 'facebook', 'youtube', 'tiktok', 'linkedin', 'web', 'whatsapp'];

function nucleoEnlaces(org, c) {
  const lista = [];

  for (const e of (Array.isArray(c.enlaces) ? c.enlaces : []).slice(0, 8)) {
    const tipo = String((e && e.tipo) || '');
    const valor = texto(e && e.valor, 200);
    if (!TIPOS_ENLACE.includes(tipo) || !valor) continue;

    /* El de WhatsApp es un número; los demás, direcciones. Un enlace
       roto en la página de un dealer es peor que no tenerlo. */
    if (tipo === 'whatsapp') {
      if (!telefonoValido(valor)) throw errorPagina(400, 'El WhatsApp debe tener 10 dígitos');
    } else if (!/^https?:\/\//i.test(valor)) {
      throw errorPagina(400, `El enlace de ${tipo} debe empezar por http:// o https://`);
    }
    lista.push({ tipo, valor });
  }

  const antes = db.enlacesDe(org.id).map((e) => ({ tipo: e.tipo, valor: e.valor }));
  const enlaces = db.guardarEnlaces(org.id, lista);
  return { respuesta: { enlaces }, antes: { enlaces: antes }, despues: { enlaces: lista } };
}

/* ── El dueño: su propia página ─────────────────────────── */

/* Los DELETE no leen cuerpo: no lo llevan, y así siguen como antes. */
const delDueno = (nucleo, { conCuerpo = true } = {}) => conPagina(async (req, res, ctx, ...resto) => {
  const c = conCuerpo ? await leerCuerpo(req) : {};
  // Tras las capturas del patrón llega la consulta (URLSearchParams).
  const sub = typeof resto[0] === 'string' ? resto[0] : undefined;
  const r = nucleo(ctx.organizacion, c, sub);
  return responder(res, r.codigo || 200, r.respuesta);
});

const verMiPagina = conPagina((req, res, ctx) => responder(res, 200, {
  ...vistaDePagina(ctx.organizacion),
  /* Solo la fecha: el dealer tiene derecho a saber que el personal tocó
     su página, pero no a quién de dentro fue (eso está en la bitácora). */
  editadaPorSoporte: db.ultimaAnotacion(ctx.organizacion.id, 'pagina.editar'),
}));

const publicarMiPagina = conPagina((req, res, ctx) => {
  const pagina = db.paginaDe(ctx.organizacion.id);
  const estado = reglasDePagina(ctx.organizacion, pagina);

  /* Se comprueba aquí y no solo en pantalla: la lista de la pantalla
     es para que el dealer sepa qué le falta, no la que decide. */
  if (!estado.puedePublicar) {
    const pendientes = estado.reglas.filter((r) => !r.cumple);
    return fallo(res, 400, `Falta ${pendientes.length === 1 ? 'una cosa' : `${pendientes.length} cosas`} por resolver`,
      { pendientes: pendientes.map((r) => ({ id: r.id, titulo: r.titulo, falta: r.falta })) });
  }

  db.publicarPagina(ctx.organizacion.id);
  return responder(res, 200, {
    pagina: db.paginaDe(ctx.organizacion.id),
    direccion: `/dealer.html?d=${pagina.slug}`,
  });
});

const despublicarMiPagina = conPagina((req, res, ctx) => {
  db.despublicarPagina(ctx.organizacion.id);
  return responder(res, 200, { pagina: db.paginaDe(ctx.organizacion.id) });
});

const editarMiPagina = delDueno(nucleoEditarPagina);
const crearMiSeccion = delDueno(nucleoCrearSeccion);
const editarMiSeccion = delDueno(nucleoEditarSeccion);
const borrarMiSeccion = delDueno(nucleoBorrarSeccion, { conCuerpo: false });
const ordenarMisSecciones = delDueno(nucleoOrdenarSecciones);
const anadirAMiGaleria = delDueno(nucleoAnadirFoto);
const quitarDeMiGaleria = delDueno(nucleoQuitarFoto, { conCuerpo: false });
const guardarMisEnlaces = delDueno(nucleoEnlaces);

/* ── El personal: la página de un dealer, en su nombre ─────
 *
 * ADMIN-04. Mismas escrituras que el dueño, por el mismo núcleo, bajo
 * /api/admin/organizaciones/:id/pagina… y cada una en la bitácora con el
 * trozo que cambió. `motivo` (opcional) viaja en el cuerpo.
 *
 * NO hay publicar ni despublicar aquí, a propósito: si la página está
 * publicada, el arreglo se ve al momento, igual que cuando la edita el
 * dealer; si está en borrador, sigue en borrador. Hacerla pública o
 * retirarla es decisión de la empresa. */

const verPaginaEnNombre = conAdmin((req, res, ctx, idOrg) => {
  const org = db.organizacionPorId(idOrg);
  if (!org || org.tipo !== 'dealer') return fallo(res, 404, 'Esa empresa no tiene página');
  // Solo id y nombre: la fila entera lleva el RNC.
  return responder(res, 200, { organizacion: { id: org.id, nombre: org.nombre }, ...vistaDePagina(org) });
});

const enNombreDelDealer = (objetoTipo, nucleo) =>
  conAdminEnNombreDe('pagina.editar', async (req, res, ctx, idOrg, ...resto) => {
    const c = await leerCuerpo(req);
    const sub = typeof resto[0] === 'string' ? resto[0] : undefined;
    let hecho;
    try {
      hecho = ctx.enNombreDe(idOrg, { objetoTipo, objetoId: sub || idOrg, motivo: texto(c.motivo, 300) }, (org) => {
        if (org.tipo !== 'dealer') throw errorPagina(404, 'Esa empresa no tiene página');
        const r = nucleo(org, c, sub);
        return { antes: r.antes, despues: r.despues, resultado: r };
      });
    } catch (e) {
      const codigo = e.codigo || 500;
      if (codigo >= 500) console.error('API página en nombre de', idOrg, e);
      return fallo(res, codigo, codigo >= 500 ? 'Error del servidor' : e.message);
    }
    return responder(res, hecho.codigo || 200, hecho.respuesta);
  });

const editarPaginaEnNombre = enNombreDelDealer('pagina', nucleoEditarPagina);
const crearSeccionEnNombre = enNombreDelDealer('seccion', nucleoCrearSeccion);
const editarSeccionEnNombre = enNombreDelDealer('seccion', nucleoEditarSeccion);
const borrarSeccionEnNombre = enNombreDelDealer('seccion', nucleoBorrarSeccion);
const ordenarSeccionesEnNombre = enNombreDelDealer('pagina', nucleoOrdenarSecciones);
const anadirFotoEnNombre = enNombreDelDealer('galeria', nucleoAnadirFoto);
const quitarFotoEnNombre = enNombreDelDealer('galeria', nucleoQuitarFoto);
const guardarEnlacesEnNombre = enNombreDelDealer('enlaces', nucleoEnlaces);

/* ── Rutas: planes y cobro ──────────────────────────────── */

/* `metodosPago` son solo los nombres de los métodos, para que la
   pantalla sepa qué ofrecer. Los datos de la cuenta NO van aquí: es una
   ruta pública, y la cuenta solo se enseña con sesión, a quien ya pidió
   pagar. */
const listarPlanes = (req, res) => responder(res, 200, {
  planes: db.planes(),
  masContratado: db.planMasContratado(),
  itbis: precios.ITBIS,
  duraciones: precios.DURACIONES,
  cuposPorUnoGratis: precios.CUPOS_POR_UNO_GRATIS,
  cupoMaximo: precios.CUPO_MAXIMO,
  metodosPago: pagos.metodosDeCobro(),
});

/* Lo que cuesta un cupo de este nivel durante treinta días.
   `precio_vigente` ya trae aplicada la promoción que esté corriendo
   (ver conPrecioVigente en db.js). Nunca se toma `plan.precio` a
   secas: era la vía por la que la página anunciaba un nivel sin costo
   y el cobro salía por la tarifa completa. */
const precioUnitario = (plan) =>
  plan.precio_vigente != null ? plan.precio_vigente : plan.precio;

const esExenta = (idUsuario) => !!(db.organizacionDe(idUsuario) || {}).exenta_pago;

// Desde la misma fórmula que cualquier cobro: así el importe cero
// también lleva base y ajuste (a 0) y se guarda igual (D-04).
const SIN_COSTO = precios.desglose(0);

// La referencia de un cobro vive en pagos.referenciaCobro (un solo generador).

/* ── Rutas: membresías ──────────────────────────────────────
   Se compra capacidad y después se publica. Antes se publicaba y el
   cobro salía al final, con el plan pegado a ese anuncio para
   siempre: quien compraba cinco Destacados no podía mover a ellos un
   equipo que ya tenía publicado en Estándar. */

/* Los datos de la cuenta a la que se transfiere, con el buzón al que
   se manda el comprobante de la transferencia. Null si la transferencia
   está apagada: nunca se inventa una cuenta. Solo sale en respuestas
   con sesión (D-10). */
function datosDeCuenta() {
  const d = transferencia.datosTransferencia();
  return d ? { ...d, correo: correo.BUZONES.facturacion } : null;
}

/* Para un pendiente por transferencia que quedó sin cuenta que enseñar
   (se apagó después de pedirlo): se le dice a quién escribir en vez de
   dejarle un pago que no sabe cómo completar. */
const SIN_DATOS_TRANSFERENCIA = 'Para completar este pago, escríbanos a '
  + `${correo.BUZONES.facturacion} con la referencia y le indicamos cómo hacerlo.`;

/* Con qué tarjeta se renovaría sola una membresía y cuándo es el
   próximo intento. Solo marca y últimos cuatro: el token no sale nunca
   del servidor. */
function tarjetaDeRenovacion(s, idOrg) {
  const m = s.metodo_pago_id ? db.metodoPagoDe(s.metodo_pago_id, idOrg) : null;
  return {
    renovacionTarjeta: m ? { marca: m.marca, ultimos4: m.ultimos4 } : null,
    renovacionIntentos: s.renovacion_intentos || 0,
    proximoIntento: s.proximo_cargo || null,
  };
}

const misPlanes = conSesion((req, res, ctx) => {
  const lista = db.suscripcionesDe(ctx.organizacion.id);
  /* Solo los de SU organización: la consulta filtra por el id de la
     sesión, nunca por uno que llegue en la petición. */
  /* `sinCobro` distingue «sin completar» (el comprador abrió el pago y
     no terminó de dar la tarjeta) de «confirmando con su banco» (ya
     hubo un cobro enviado). Solo lo llevan los pagos de tarjeta: los de
     transferencia salen como siempre. */
  const pagosPendientes = db.pagosPendientesDe(ctx.organizacion.id).map((p) => (p.procesador === 'cardnet'
    ? { ...p, sinCobro: pagos.pendienteSinCobro({ ...p, estado: 'pendiente' }) }
    : p));
  const conTarjeta = cardnet.activo();
  const porTransferencia = pagosPendientes.some((p) => p.procesador === 'transferencia');
  const cuenta = porTransferencia ? datosDeCuenta() : null;
  return responder(res, 200, {
    pagosPendientes,
    ...(cuenta ? { transferencia: cuenta } : {}),
    ...(porTransferencia && !cuenta ? { avisoTransferencia: SIN_DATOS_TRANSFERENCIA } : {}),
    // Apagado la respuesta no cambia: ni `tarjetas` ni campos de tarjeta en las renovables.
    ...(conTarjeta ? { tarjetas: db.metodosPagoDe(ctx.organizacion.id) } : {}),
    membresias: lista.map((s) => ({
      ...s,
      // Qué costaría el siguiente cupo, para poder decirlo en el panel
      // sin que haya que abrir el formulario. Cuando toca el gratis de
      // la regla, saberlo cambia la decisión.
      // Sin base ni ajuste: esto va al panel del comprador (cobroPublico).
      siguiente: s.anuncios_incluidos == null ? null : cobroPublico(precios.siguienteCupo({
        precioUnitario: s.precio_unitario,
        cupoActual: s.anuncios_incluidos,
        dias: s.dias_ciclo || 30,
        diasRestantes: precios.diasRestantes(s.fin) ?? (s.dias_ciclo || 30),
      })),
    })),
    /* `membresias` ya no trae las vencidas (05.3-01: dejan de contar en
       cuanto pasa su fin), y el panel necesita verlas justo para
       ofrecer «Renovar». Van aparte, con lo que costaría renovarlas hoy
       (D-02) y sin base ni ajuste. Un plan que ya no se ofrece no tiene
       precio: se renueva hablando con nosotros. */
    renovables: db.suscripcionesRenovablesDe(ctx.organizacion.id).map((s) => {
      const dias = s.dias_ciclo === 60 ? 60 : 30;
      return {
        id: s.id,
        plan_id: s.plan_id,
        plan_nombre: s.plan_nombre,
        estado: s.estado,
        fin: s.fin,
        vencida: s.fin <= new Date().toISOString(),
        cupo: s.anuncios_incluidos,
        ocupados: s.ocupados,
        dias,
        renovacion_automatica: !!s.renovacion_automatica,
        renovacion_pendiente: s.renovacion_pendiente,
        ...(conTarjeta ? tarjetaDeRenovacion(s, ctx.organizacion.id) : {}),
        precio: s.plan_activo
          ? cobroPublico(precios.precioRenovacion({ precioUnitario: s.precio_vigente, cupo: s.anuncios_incluidos, dias }))
          : null,
      };
    }),
    metodosPago: pagos.metodosDeCobro(),
    // Apagada, el panel no recibe ni el texto: no hay casilla que enseñar (D-12).
    renovacionAutomatica: renovacionAutomaticaDisponible()
      ? { disponible: true, texto: TEXTO_RENOVACION_AUTOMATICA }
      : { disponible: false },
    exenta: esExenta(ctx.usuario.id),
  });
});

/* El comprobante de un cobro se emite en UN solo sitio:
 * `pagos.confirmarPago`, la transición de pendiente a aprobado. Estuvo
 * escrito dos veces y comprar emitía mientras ampliar no, que era
 * ingreso cobrado y no declarado. Aquí no se emite nada: las rutas
 * anotan el cobro y se lo pasan a `pagos.cobrar`. */

/* A nombre de quién sale el comprobante de un cobro que no pregunta.
 *
 * Ampliar cupos no abre el formulario fiscal —es un botón, no un paso
 * de compra—, así que se heredan los datos del último comprobante con
 * RNC de esa organización. Quien facturó su membresía a nombre de su
 * empresa espera que la ampliación salga igual; emitirla como
 * consumidor final le obliga a pedir una nota de crédito por algo que
 * el sistema ya sabía. Si nunca facturó con RNC, va como consumidor
 * final, que es lo que estaba pidiendo. */
function datosFiscalesDe(ctx) {
  const previos = ctx.organizacion && db.ultimosDatosFiscales(ctx.organizacion.id);
  if (previos && previos.rnc) return { ...previos, correo: ctx.usuario.correo };
  return { razonSocial: ctx.usuario.nombre, correo: ctx.usuario.correo };
}

/* Lo que responde una ruta de cobro cuando el procesador no aprobó.
 *
 * Rechazado: 402 con un texto que diga lo que NO pasó, que es lo que
 * el anunciante necesita saber. Pendiente: 202, sin cupos ni
 * comprobante todavía; aparecerán cuando el pago se confirme. El
 * navegador de hoy nunca ve un 202 porque `demo` aprueba siempre. */
const NO_APROBADO = 'El pago no fue aprobado. No se le cobró nada, lo que tiene contratado '
  + 'no cambió y no se emitió comprobante.';
const EN_PROCESO = 'Su pago está en proceso. Lo contratado y el comprobante aparecerán cuando se confirme.';

/* Sin plazo prometido: lo confirma una persona mirando el banco, y un
   «en 24 horas» que no se cumple un viernes por la tarde es un reclamo. */
const EN_ESPERA_TRANSFERENCIA = 'Transfiera el importe con la referencia indicada. Lo contratado y '
  + 'su comprobante llegan cuando confirmemos el ingreso.';

const pagoPublico = (pago) => (pago ? { id: pago.id, estado: pago.estado } : null);

/* El cobro tal como lo ve el comprador: sin base ni ajuste. La base al
   lado del subtotal delata el 3 %, y al comprador solo se le enseña el
   precio final (MOD-02). La consola lo ve entero por pagosParaConsola;
   lo que se guarda en la base tampoco pasa por aquí. */
const cobroPublico = (cobro) => {
  if (!cobro) return cobro;
  const { base, ajuste, ajusteTasa, ...resto } = cobro;
  return resto;
};
const comprobantePublico = (c) => c && { numero: c.numero, tipo: c.tipo, ncf: c.ncf };

/* Lo que se compró, leído de la intención guardada en el pago. Una
   intención ilegible (pagos de antes de la fase 3) no rompe nada: sale
   como «Membresía», igual que en pagos.js y db.js. */
function intencionDePago(pago) {
  let i = null;
  try { i = JSON.parse(pago.intencion); } catch (_) { /* se trata abajo */ }
  return i && typeof i === 'object' ? { ...i, concepto: i.concepto || 'Membresía' } : { concepto: 'Membresía' };
}

/* Un correo que no se espera. `enviar` devuelve una promesa con Brevo
   y un objeto con el transporte de archivo, y la plantilla puede lanzar
   antes de devolver nada: las dos cosas se cubren, porque una promesa
   rechazada sin manejador tumba el proceso. */
function sinEsperar(que, envio) {
  try {
    Promise.resolve(envio()).catch((e) => console.error(`correo: ${que} · ${e.message}`));
  } catch (e) {
    console.error(`correo: ${que} · ${e.message}`);
  }
}

/* Lo que sale al pedir pagar por transferencia: al comprador, los
   datos para transferir; al buzón de facturación, el aviso de que hay
   un ingreso por esperar (es un buzón propio, no el contador: nada se
   envía a un contador). Sin esperar a ninguno de los dos. */
function avisarTransferenciaPedida(ctx, { referencia, total, concepto }) {
  const cuenta = transferencia.datosTransferencia();
  const dinero = `RD$${Number(total).toLocaleString('en-US')}`;
  const empresa = (ctx.organizacion && ctx.organizacion.nombre) || ctx.usuario.nombre;
  if (cuenta) {
    sinEsperar(`datos de transferencia ${referencia}`, () => correo.enviarDatosTransferencia({
      para: ctx.usuario.correo, nombre: ctx.usuario.nombre, referencia, total, concepto, datos: cuenta,
    }));
  }
  sinEsperar(`aviso interno de la transferencia ${referencia}`, () => correo.avisarInternamente({
    buzon: 'facturacion',
    asunto: `Transferencia en espera ${referencia} · ${empresa} · ${dinero}`,
    texto: [
      'Un cliente pidió pagar por transferencia. Cuando el ingreso aparezca en el banco,',
      'márquelo como recibido en la consola (Pagos): eso activa lo comprado y emite el comprobante.',
      '',
      `Referencia: ${referencia}`,
      `Empresa:    ${empresa}`,
      `Cliente:    ${ctx.usuario.nombre || '(sin nombre)'} <${ctx.usuario.correo}>`,
      `Concepto:   ${concepto}`,
      `Importe:    ${dinero} (ITBIS incluido)`,
    ].join('\n'),
  }));
}

/* Datos fiscales de un cobro, si los pidió: `{ cliente }` o `{ error }`.
 *
 * Se validan ANTES de cobrar: descubrir que el RNC está mal después
 * de haber cobrado obliga a emitir una nota de crédito por un error
 * de tecleo. La comparten la compra de capacidad y el pago de la
 * publicación del particular: dos copias acabarían aceptando en una un
 * RNC que la otra rechaza.
 *
 * Auditoría 2026-10: el documento se comprueba con su dígito verificador
 * y se admite la cédula de una persona física (FISCAL-5,
 * `facturas.documentoFiscal`). El 409 por falta de B01 (FISCAL-4) se
 * quitó el 2026-12-01: el comprobante fiscal es ahora un e-CF aparte. */
function clienteDeCompra(c, ctx) {
  if (!c.conRnc) return { cliente: { razonSocial: ctx.usuario.nombre, correo: ctx.usuario.correo } };
  /* Apagado en assets/servicios.js: la pantalla ya no ofrece la opción, y
     una petición hecha a mano tampoco cobra con RNC. Se dice antes de
     anotar ningún pago. */
  if (!servicios.COBRO_CON_RNC.activo) {
    return {
      codigo: 409,
      error: 'Por ahora no emitimos comprobante con RNC. Puede pagar como consumidor final '
        + `o escribirnos a ${correo.BUZONES.facturacion}.`,
    };
  }
  const rnc = facturas.documentoFiscal(c.rnc);
  if (!rnc) return { error: 'Revise el RNC (9 dígitos) o la cédula (11 dígitos): el número no es válido.' };
  /* Desde el 2026-12-01 el comprobante con RNC es un e-CF que se emite
     fuera del sitio, así que la falta de B01 ya no impide cobrar: antes era
     un 409 y, al vencer el rango el 2026-11-30, ninguna empresa podía pagar.
     El RNC se sigue validando antes de cobrar porque el e-CF lo lleva. */
  if (!texto(c.razonSocial, 160)) return { error: 'Escriba la razón social para la factura' };
  if (!texto(c.direccionFiscal, 200) || String(c.direccionFiscal).trim().length < 8) {
    return { error: 'Escriba la dirección fiscal para la factura' };
  }
  return {
    cliente: {
      razonSocial: texto(c.razonSocial, 160),
      rnc,
      direccion: texto(c.direccionFiscal, 200),
      correo: ctx.usuario.correo,
    },
  };
}

/* ── Cobro con tarjeta (CardNet): lo que comparten las cinco rutas ──
   Las cinco rutas de cobro (publicación, compra, ampliación, renovar
   anuncio y renovar plan) ya tenían el mismo molde, y la tarjeta no
   puede añadir cinco copias de lo mismo: estos ayudantes se escriben
   una vez. Ninguno lee del cuerpo nada de tarjeta: solo `metodoPago`,
   que es un id de una tarjeta que ya vive en la base, ligada a la
   organización de la sesión. Lo demás que llegue se ignora. */

/* La tarjeta guardada que el comprador eligió, validada ANTES de anotar
   ningún pago. `null`: no pidió ninguna (o el método no es la tarjeta).
   `false`: pidió una que no es suya, está borrada o inactiva; ya se
   respondió 400 y la ruta tiene que terminar sin anotar nada. */
function tarjetaPedida(res, c, org, cobro) {
  if (cobro.procesador !== 'cardnet') return null;
  if (c.metodoPago === undefined || c.metodoPago === null || c.metodoPago === '') return null;
  const m = typeof c.metodoPago === 'string' ? db.metodoPagoDe(c.metodoPago, org.id) : null;
  if (!m || m.activo !== 1) {
    fallo(res, 400, 'Esa tarjeta no es suya o no existe.');
    return false;
  }
  return m;
}

/* Si CardNet no abre el formulario, el comprador recibe el texto (502,
   «no se le cobró nada») y no un 500 anónimo. */
const fallarCaptura = (res, e) => (e && (e.codigo === 502 || e.codigo === 409)
  ? fallo(res, e.codigo, e.message)
  : falloInterno(res, e));

/* Lo que la 202 de un pago con tarjeta añade a lo de siempre:
   `{ redireccion, origen }` si el banco pide una verificación (3DS);
   `aviso` propio si el banco aprobó y no se pudo aplicar; y, si el pago
   todavía no tiene tarjeta, `cardnet: { urlCaptura, origen }` para que
   el navegador abra el formulario del banco. Si CardNet no abre la
   captura, el pago recién anotado se anula sin cobrar (no bloquea el
   borrador ni la membresía) y el error sube con su código. */
async function extrasDeTarjeta(pago, r, ctx, cliente) {
  const extra = {};
  if (r.redireccion) {
    extra.redireccion = r.redireccion;
    extra.origen = cardnet.origenCaptura();
  }
  if (r.sinAplicar) extra.aviso = r.motivo;
  const actual = db.pagoPorId(pago.id);
  if (actual && !actual.metodo_pago_id) {
    try {
      extra.cardnet = await pagos.prepararCaptura(actual, {
        correo: ctx.usuario.correo,
        nombre: (cliente && cliente.razonSocial) || ctx.usuario.nombre,
        rnc: cliente && cliente.rnc,
      });
    } catch (e) {
      pagos.anularPendienteSinCobro(pago.id);
      throw e;
    }
  }
  return extra;
}

/* El 202 de un pago con tarjeta que no quedó ni aprobado ni rechazado. */
async function responderPendienteConTarjeta(res, ctx, pago, r, cliente, cuerpo, aviso) {
  try {
    const extra = await extrasDeTarjeta(pago, r, ctx, cliente);
    return responder(res, 202, { ...cuerpo, aviso, ...extra });
  } catch (e) {
    return fallarCaptura(res, e);
  }
}

/* Un pago de tarjeta rechazado dice el motivo del banco; el texto de la
   ruta es para los demás procesadores, que no lo traen. */
const textoDeRechazo = (pago, r, textoDeLaRuta) =>
  (pago.procesador === 'cardnet' && r.motivo) || textoDeLaRuta;

/* R-02: un pendiente de tarjeta que nunca llegó a CardNet no puede
   bloquear el borrador ni la membresía (los índices únicos solo admiten
   un pendiente). Devuelve 'anulado' si quien vuelve a pagar pidió OTRO
   método y ya se liberó el sitio (la ruta sigue su camino normal),
   'retomar' si hay que seguir con ese mismo pago, y null si el
   pendiente no es de esta clase y se trata como siempre (uno CON
   intento de cobro pudo cobrarse: lo resuelve la conciliación). Todo
   síncrono: la ampliación no admite un `await` entre esta comprobación
   y `registrarCobro`. */
function decidirPendienteSinCobro(c, pendiente) {
  if (!pagos.pendienteSinCobro(pendiente)) return null;
  const pedido = c.metodo;
  if (pedido !== undefined && pedido !== null && pedido !== '' && pedido !== 'cardnet') {
    let procesador = null;
    try { procesador = pagos.procesadorDeCobro(pedido); } catch (_) { /* no vale: se retoma la tarjeta */ }
    if (procesador && procesador !== 'cardnet') {
      pagos.anularPendienteSinCobro(pendiente.id);
      return 'anulado';
    }
  }
  return 'retomar';
}

/* Retoma un pendiente de tarjeta sin cobro: con una tarjeta guardada
   se cobra; sin ella se vuelve a abrir la captura (URL nueva, mismo
   pago). `terminar(pago, r)` es el final de la ruta de origen. */
async function retomarPendienteDeTarjeta(res, ctx, c, pendiente, terminar) {
  const tarjeta = tarjetaPedida(res, c, ctx.organizacion, { procesador: 'cardnet' });
  if (tarjeta === false) return undefined;
  if (tarjeta) db.enlazarMetodoPago(pendiente.id, tarjeta.id);
  const r = await pagos.cobrar(db.pagoPorId(pendiente.id));
  return terminar(db.pagoPorId(pendiente.id), r);
}

/* La casilla de renovación automática viaja en la INTENCIÓN del pago y
   solo se guarda cuando el banco aprueba (R-03): un pago que no se
   aprueba no autoriza cobros futuros, y con transferencia no hay
   tarjeta con la que cobrarlos. Solo la marca el propietario. */
const casillaDeRenovacion = (c, cobro, org) =>
  (c.renovacionAutomatica === true && cobro.procesador === 'cardnet' && org.rol === 'propietario'
    ? { renovacionAutomatica: { texto: TEXTO_RENOVACION_AUTOMATICA, aceptada: new Date().toISOString() } }
    : {});

/* El final de la compra de capacidad, después de `pagos.cobrar`. */
async function terminarCompra(res, ctx, pago, r, cobro, cliente) {
  if (r.estado === 'rechazado') {
    return fallo(res, 402, textoDeRechazo(pago, r, NO_APROBADO), { pago: pagoPublico(r.pago) });
  }
  if (r.estado !== 'aprobado') {
    const cuerpo = {
      membresia: null, cobro: cobroPublico(cobro), comprobante: null, pago: pagoPublico(r.pago),
    };
    if (pago.procesador === 'cardnet') {
      return responderPendienteConTarjeta(res, ctx, pago, r, cliente, cuerpo, EN_PROCESO);
    }
    if (pago.procesador === 'transferencia') {
      responder(res, 202, { ...cuerpo, aviso: EN_ESPERA_TRANSFERENCIA, transferencia: datosDeCuenta() });
      return avisarTransferenciaPedida(ctx, { referencia: pago.referencia, total: pago.total, concepto: intencionDePago(pago).concepto });
    }
    return responder(res, 202, { ...cuerpo, aviso: EN_PROCESO });
  }
  return responder(res, 201, {
    membresia: r.membresia,
    cobro: cobroPublico(cobro),
    comprobante: comprobantePublico(r.comprobante),
    sesion: sesionPublica(ctx.usuario.id),
    pago: pagoPublico(r.pago),
  });
}

const comprarMembresia = conSesion(async (req, res, ctx) => {
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PAGAR)) return undefined;

  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  const plan = db.planPorId(String(c.plan || ''));
  if (!plan || !plan.activo) return fallo(res, 400, 'Seleccione un nivel válido');

  const cupo = Math.min(Math.max(entero(c.cupo) || 1, 1), precios.CUPO_MAXIMO);
  const dias = Number(c.dias) === 60 ? 60 : 30;

  /* La exención se comprueba contra la BASE y no contra `ctx`, para
     que retirarla tenga efecto en la compra siguiente sin esperar a
     que caduque ninguna sesión. */
  const cobro = esExenta(ctx.usuario.id)
    ? { ...SIN_COSTO, referencia: pagos.referenciaCobro(), procesador: 'interna' }
    : {
      ...precios.precioCompra({ precioUnitario: precioUnitario(plan), cupo, dias }),
      referencia: pagos.referenciaCobro(),
    };

  /* El procesador lo elige el SERVIDOR (D-03). Antes era el literal
     'demo', que aprueba siempre: con la transferencia encendida eso
     habría regalado cupos a quien comprara. Lo que pida el navegador se
     valida contra la lista del servidor y, si no está, 400 ANTES de
     anotar nada: un método no disponible no deja pago. El importe cero
     no pasa por ningún procesador y no se valida. */
  if (!cobro.procesador && cobro.total > 0) {
    try {
      cobro.procesador = pagos.procesadorDeCobro(c.metodo);
    } catch (e) {
      return fallo(res, e.codigo || 400, e.message);
    }
  }

  const tarjeta = tarjetaPedida(res, c, org, cobro);
  if (tarjeta === false) return undefined;

  const fiscal = clienteDeCompra(c, ctx);
  if (fiscal.error) return fallo(res, fiscal.codigo || 400, fiscal.error);
  const { cliente } = fiscal;

  /* Sin importe no hay nada que esperar ni que declarar: se otorga al
     instante, como siempre, y no se emite comprobante. */
  if (!(cobro.total > 0)) {
    const membresia = db.comprarCupos({ idOrg: org.id, idPlan: plan.id, cupo, dias, cobro });
    return responder(res, 201, {
      membresia,
      cobro: cobroPublico(cobro),
      comprobante: null,
      sesion: sesionPublica(ctx.usuario.id),
      pago: pagoPublico(db.pagoPorReferencia(cobro.referencia)),
    });
  }

  /* Con importe, el cobro nace pendiente y lo comprado espera en el
     pago. Los cupos y el comprobante los da `pagos.cobrar` solo si el
     procesador aprueba: el comprobante se emite SIEMPRE que haya cobro
     aprobado, lo pida el cliente o no, y nunca si no lo hubo. */
  const pago = db.registrarCobro({
    idOrg: org.id,
    cobro,
    intencion: {
      tipo: 'compra', idPlan: plan.id, cupo, dias,
      /* El concepto es lo que imprime el comprobante. Con el vocabulario
         nuevo cambia solo para lo que se emita desde ahora: lo ya emitido
         y las intenciones ya guardadas conservan su texto, porque un
         comprobante emitido nunca se reescribe (fiscal). */
      concepto: `${plan.nombre} · ${cupo} ${cupo === 1 ? 'publicación activa' : 'publicaciones activas'} · ${dias} días`,
      cliente,
      correoCliente: ctx.usuario.correo,
      ...casillaDeRenovacion(c, cobro, org),
    },
  });
  if (tarjeta) db.enlazarMetodoPago(pago.id, tarjeta.id);
  const r = await pagos.cobrar(pago);
  return terminarCompra(res, ctx, pago, r, cobro, cliente);
});

const ampliarMembresia = conSesion(async (req, res, ctx, idSusc) => {
  // Como comprar: ampliar es un cobro y exige la contratación vigente (05.4 D-12).
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PAGAR)) return undefined;

  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  const s = db.suscripcion(idSusc, org.id);
  if (!s) return fallo(res, 404, 'Esa membresía no es suya o no existe');
  if (s.anuncios_incluidos == null) {
    return fallo(res, 400, 'Esa membresía ya no tiene límite de equipos');
  }

  /* Una sola operación de capacidad pendiente por membresía (D-12). Dos
     ampliaciones pendientes sumarían capacidad dos veces sobre el mismo
     ciclo, y una de importe cero fija el cupo absoluto y pisaría a la
     pendiente. Vale también para el importe cero y para la cuenta
     exenta. La comprobación es síncrona y, entre ella y
     `registrarCobro`/`ampliarCupos`, no hay ningún `await`: Node no
     intercala otra petición sin un `await` en medio, por eso no hace
     falta un índice único. Si alguien añade un `await` aquí abajo, esta
     garantía se pierde. */
  let ampliando = db.pagoPendienteDeAmpliacion(s.id);
  if (ampliando) {
    /* Un pendiente de tarjeta sin intento de cobro no bloquea (R-02):
       se retoma, o se anula si pide otro método. Todo síncrono hasta el
       `registrarCobro`, como pide el comentario de arriba. */
    const decision = decidirPendienteSinCobro(c, ampliando);
    if (decision === 'retomar') {
      return retomarPendienteDeTarjeta(res, ctx, c, ampliando,
        (p, r) => terminarAmpliacion(res, ctx, p, r, { total: p.total, referencia: p.referencia }));
    }
    if (decision === 'anulado') ampliando = null;
  }
  if (ampliando) {
    return fallo(res, 409,
      `Esa membresía ya tiene una ampliación en espera (ref. ${ampliando.referencia || ampliando.id}). `
      + 'Cuando se confirme o se anule podrá agregar más publicaciones activas.',
      { pago: pagoPublico(ampliando) });
  }
  const renovando = db.pagoPendienteDeRenovacion(s.id);
  if (renovando) {
    return fallo(res, 409,
      `Esa membresía tiene una renovación en espera (ref. ${renovando.referencia || renovando.id}). `
      + 'Cuando se confirme o se anule podrá agregar publicaciones activas.',
      { pago: pagoPublico(renovando) });
  }

  const cupoNuevo = Math.min(Math.max(entero(c.cupo) || 0, 1), precios.CUPO_MAXIMO);
  if (cupoNuevo <= s.anuncios_incluidos) {
    return fallo(res, 400, 'Indique una cantidad mayor a la que ya tiene');
  }

  const dias = s.dias_ciclo || 30;
  const cobro = esExenta(ctx.usuario.id)
    ? { ...SIN_COSTO, referencia: pagos.referenciaCobro(), procesador: 'interna' }
    : {
      ...precios.precioAmpliacion({
        precioUnitario: s.precio_unitario,
        cupoActual: s.anuncios_incluidos,
        cupoNuevo,
        dias,
        diasRestantes: precios.diasRestantes(s.fin) ?? dias,
      }),
      referencia: pagos.referenciaCobro(),
    };

  // El procesador lo elige el servidor, igual que en la compra (D-03).
  if (!cobro.procesador && cobro.total > 0) {
    try {
      cobro.procesador = pagos.procesadorDeCobro(c.metodo);
    } catch (e) {
      return fallo(res, e.codigo || 400, e.message);
    }
  }

  const tarjeta = tarjetaPedida(res, c, org, cobro);
  if (tarjeta === false) return undefined;

  if (!(cobro.total > 0)) {
    const membresia = db.ampliarCupos({ idSusc, idOrg: org.id, cupoNuevo, cobro });
    return responder(res, 200, {
      membresia, cobro: cobroPublico(cobro), comprobante: null, pago: pagoPublico(db.pagoPorReferencia(cobro.referencia)),
    });
  }

  /* Ampliar cupos es un cobro como cualquier otro y lleva su
     comprobante. Faltaba: se cobraba la diferencia, el pago quedaba
     aprobado y no se emitía nada. Ahora pasa por la misma transición
     que la compra, y lo que se guarda son los cupos AÑADIDOS, que es
     lo que se cobró y lo que se suma al confirmarse. */
  const cuantos = cupoNuevo - s.anuncios_incluidos;
  const pago = db.registrarCobro({
    idOrg: org.id,
    idSusc,
    cobro,
    intencion: {
      tipo: 'ampliacion', idSusc, cupoAnterior: s.anuncios_incluidos, cupoNuevo, anadidos: cuantos,
      /* Lo que imprime el comprobante: vocabulario nuevo solo hacia
         adelante; lo ya emitido no se toca nunca (fiscal). */
      concepto: `Ampliación de ${s.plan_nombre || 'membresía'} · ${cuantos} `
        + `${cuantos === 1 ? 'publicación activa' : 'publicaciones activas'} más · hasta ${cupoNuevo}`,
      /* Los mismos datos fiscales de la compra original: quien facturó
         con RNC espera que la ampliación de esa misma membresía salga
         igual, no a nombre de otro. */
      cliente: datosFiscalesDe(ctx),
      correoCliente: ctx.usuario.correo,
    },
  });
  if (tarjeta) db.enlazarMetodoPago(pago.id, tarjeta.id);
  const r = await pagos.cobrar(pago);
  return terminarAmpliacion(res, ctx, pago, r, cobro);
});

/* El final de la ampliación, después de `pagos.cobrar`. Sirve también
   cuando se retoma un pendiente de tarjeta sin cobro. */
async function terminarAmpliacion(res, ctx, pago, r, cobro) {
  const idSusc = pago.suscripcion_id;
  if (r.estado === 'rechazado') {
    return fallo(res, 402, textoDeRechazo(pago, r, NO_APROBADO), { pago: pagoPublico(r.pago) });
  }
  if (r.estado !== 'aprobado') {
    const cuerpo = {
      membresia: db.suscripcion(idSusc, ctx.organizacion.id), cobro: cobroPublico(cobro), comprobante: null,
      pago: pagoPublico(r.pago),
    };
    if (pago.procesador === 'cardnet') {
      return responderPendienteConTarjeta(res, ctx, pago, r, intencionDePago(pago).cliente, cuerpo, EN_PROCESO);
    }
    if (pago.procesador === 'transferencia') {
      responder(res, 202, { ...cuerpo, aviso: EN_ESPERA_TRANSFERENCIA, transferencia: datosDeCuenta() });
      return avisarTransferenciaPedida(ctx, { referencia: pago.referencia, total: pago.total, concepto: intencionDePago(pago).concepto });
    }
    return responder(res, 202, { ...cuerpo, aviso: EN_PROCESO });
  }
  return responder(res, 200, {
    membresia: r.membresia,
    cobro: cobroPublico(cobro),
    comprobante: comprobantePublico(r.comprobante),
    pago: pagoPublico(r.pago),
  });
}

/* Mover un equipo de una membresía a otra: lo que el anunciante
   entiende como "pasar este camión a Destacado". */
const cambiarPlanDeAnuncio = conSesion(async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  const a = db.anuncio(idAnuncio);
  if (!a || a.organizacion_id !== org.id) {
    return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  }
  // T-05.2-08: un borrador todavía no tiene cupo que mover.
  if (a.estado === 'borrador') {
    return fallo(res, 409, 'Un borrador cambia de plan desde el asistente de publicación.');
  }

  const destino = db.suscripcion(String(c.membresia || ''), org.id);
  if (!destino) return fallo(res, 404, 'Esa membresía no es suya o no existe');

  if (destino.id === a.suscripcion_id) {
    return responder(res, 200, { anuncio: a, sinCambio: true });
  }

  // El cupo tiene que estar libre. Cuenta solo lo que ocupa sitio, así
  // que un equipo vendido no bloquea el suyo.
  if (destino.libres !== null && destino.libres < 1) {
    return fallo(res, 409, `Su plan ${destino.plan_nombre} no tiene capacidad disponible. Agregue publicaciones activas o libere capacidad marcando un equipo como vendido.`);
  }

  // Bajar de nivel puede dejar fuera fotografías ya publicadas. Se
  // dice antes y no se recorta nada por sorpresa.
  const fotos = (a.fotos || []).length;
  if (fotos > destino.fotos_maximas) {
    return fallo(res, 409, `Este anuncio tiene ${fotos} fotografías y ${destino.plan_nombre} admite ${destino.fotos_maximas}. Quite ${fotos - destino.fotos_maximas} antes de moverlo.`);
  }

  const movido = db.moverAnuncioDeSuscripcion({ idAnuncio, idOrg: org.id, idSusc: destino.id });
  return responder(res, 200, { anuncio: movido, membresia: db.suscripcion(destino.id, org.id) });
});

/* ── Rutas: anuncios ────────────────────────────────────── */

/* La taxonomía es la MISMA que carga el navegador. Antes había aquí
   una lista de ocho categorías escrita a mano que ya no coincidía con
   la de assets/data.js: el servidor aceptaba unas y la pantalla
   ofrecía otras. */
const taxonomia = require('../assets/taxonomia.js');

/* Publicar: valida el equipo y lo pone en un cupo ya comprado.
   Aquí NO se cobra. La capacidad se compra antes, en
   POST /api/membresias, y publicar solo la ocupa. Esa separación es
   la que permite mover después un equipo de un nivel a otro: el cupo
   es de la organización, no del anuncio. */
/* Nadie publica ni paga sin tener aceptadas las condiciones vigentes.
 *
 * Va en el servidor y no solo en la pantalla: el aviso del sitio evita
 * que alguien llegue al final de un formulario para que entonces se le
 * diga que no, pero lo que impide de verdad publicar sin aceptar es
 * esto. Devuelve 409 y no 403 porque no es una cuestión de permisos:
 * es un paso que falta y que quien lo recibe puede completar. */
function exigirAceptacion(res, idUsuario, ids) {
  const faltan = legales.faltanPorAceptar(db.aceptacionesDe(idUsuario), ids);
  if (!faltan.length) return false;

  const nombres = faltan.map((id) => legales.documento(id).nombre);
  fallo(res, 409, `Debe aceptar ${nombres.join(' y ')} antes de continuar`, { faltan });
  return true;
}

/* ── El borrador del particular (fase 05.2) ──────────────────
   El anuncio nace en el servidor en cuanto el particular elige plan
   (`estado = 'borrador'`) y solo pasa a activo cuando `pagos.confirmarPago`
   aprueba el cobro de ESE anuncio. Mientras tanto se guarda por partes,
   con la MISMA validación de valor que publicar, salvo los mínimos que
   exigen estar completo. */

/* T-05.2-10: una sola validación para publicar, guardar el borrador y
   pedir su pago (plan 05.2-03). Dos copias habrían dejado que el
   borrador aceptara algo —una foto ajena, un año fuera de rango— que el
   pago, después, rechazaría.

   `completo: true` hace EXACTAMENTE lo que hacía `publicar` antes de
   esta fase: mismo orden, mismos textos de error, para que
   probar-seguridad.js, probar-transferencia.js y probar-pagina-dealer.js
   no noten el cambio. `completo: false` (el borrador) solo valida y
   devuelve las claves presentes en `c` (`!== undefined`; fotos, videos y
   teléfonos solo si son arrays de verdad), con los mismos formatos y
   rangos pero sin los mínimos que exige publicar: 3 fotos, un teléfono,
   modelo, año y precio. */
function validarCamposAnuncio(c, plan, { completo = true, actual = null } = {}) {
  const presente = (v) => v !== undefined;
  const datos = {};
  const limite = new Date().getFullYear() + 1;

  /* Categoría → subcategoría → marca. Al publicar se exige siempre; en
     el borrador solo cuando llegan las tres no vacías —puede haber
     elegido la categoría y nada más—, y si no, se guardan como texto
     recortado, sin comprobar que encajen entre sí. */
  const tresNoVacias = presente(c.categoria) && presente(c.subcategoria) && presente(c.marca)
    && String(c.categoria || '').trim() && String(c.subcategoria || '').trim() && String(c.marca || '').trim();
  if (completo || tresNoVacias) {
    const errorCadena = taxonomia.validarCadena({
      categoria: String(c.categoria || ''),
      subcategoria: String(c.subcategoria || ''),
      marca: String(c.marca || ''),
    });
    if (errorCadena) return { error: errorCadena };
    if (completo || presente(c.categoria)) datos.categoria = String(c.categoria);
    if (completo || presente(c.subcategoria)) datos.subcategoria = texto(c.subcategoria, 80);
    if (completo || presente(c.marca)) datos.marca = texto(c.marca, 60);
  } else {
    if (presente(c.categoria)) datos.categoria = texto(c.categoria, 80);
    if (presente(c.subcategoria)) datos.subcategoria = texto(c.subcategoria, 80);
    if (presente(c.marca)) datos.marca = texto(c.marca, 80);
  }

  // Modelo: obligatorio al publicar, opcional mientras se rellena el borrador.
  if (completo) {
    if (!texto(c.modelo, 60)) return { error: 'Indique el modelo' };
    datos.modelo = texto(c.modelo, 60);
  } else if (presente(c.modelo)) {
    datos.modelo = texto(c.modelo, 60);
  }

  // Año: 1970 al año que viene. Vacío a propósito en el borrador: se
  // guarda como el centinela de db.js, no como un año real.
  if (completo) {
    const anio = entero(c.anio);
    if (!anio || anio < 1970 || anio > limite) return { error: `Año entre 1970 y ${limite}` };
    datos.anio = anio;
  } else if (presente(c.anio)) {
    if (String(c.anio).trim() === '') {
      datos.anio = null;
    } else {
      const anio = entero(c.anio);
      if (!anio || anio < 1970 || anio > limite) return { error: `Año entre 1970 y ${limite}` };
      datos.anio = anio;
    }
  }

  if (completo || presente(c.modalidadPrecio)) {
    datos.modalidadPrecio = c.modalidadPrecio === 'ofertas' ? 'ofertas' : 'fijo';
  }

  // Precio: obligatorio al publicar, opcional mientras se rellena el borrador.
  if (completo) {
    const precio = entero(c.precio);
    if (!precio || precio < 1 || precio > 10000000000) {
      return { error: 'El precio debe estar entre 1 y 10,000,000,000' };
    }
    datos.precio = precio;
  } else if (presente(c.precio)) {
    if (String(c.precio).trim() === '') {
      datos.precio = null;
    } else {
      const precio = entero(c.precio);
      if (!precio || precio < 1 || precio > 10000000000) {
        return { error: 'El precio debe estar entre 1 y 10,000,000,000' };
      }
      datos.precio = precio;
    }
  }

  /* Tren motriz: solo se acepta en las subcategorías que lo piden y
     solo de las listas. Al publicar manda la subcategoría del propio
     cuerpo; en el borrador, que puede llegar sin ella, se valida contra
     las listas en cuanto aparece cualquiera de los cuatro campos. */
  const tocaTren = completo
    ? taxonomia.pideTrenMotriz(String(c.subcategoria))
    : (presente(c.motorMarca) || presente(c.motorModelo)
      || presente(c.transmisionMarca) || presente(c.transmisionModelo));
  if (tocaTren) {
    const motor = taxonomia.MOTORES[String(c.motorMarca || '')];
    const trans = taxonomia.TRANSMISIONES[String(c.transmisionMarca || '')];

    if (c.motorMarca && !motor) return { error: 'Marca de motor no reconocida' };
    if (c.transmisionMarca && !trans) return { error: 'Marca de transmisión no reconocida' };
    if (c.motorModelo && motor && motor.modelos.length && !motor.modelos.includes(String(c.motorModelo))) {
      return { error: 'Ese modelo de motor no es de esa marca' };
    }
    if (c.transmisionModelo && trans && trans.modelos.length
      && !trans.modelos.includes(String(c.transmisionModelo))) {
      return { error: 'Ese modelo de transmisión no es de esa marca' };
    }

    if (completo || presente(c.motorMarca)) datos.motorMarca = motor ? String(c.motorMarca) : null;
    if (completo || presente(c.motorModelo)) datos.motorModelo = texto(c.motorModelo, 60);
    if (completo || presente(c.transmisionMarca)) datos.transmisionMarca = trans ? String(c.transmisionMarca) : null;
    if (completo || presente(c.transmisionModelo)) datos.transmisionModelo = texto(c.transmisionModelo, 60);
  }

  /* Cada foto tiene que ser una que se subió aquí: ver en `publicar` el
     porqué (una petición fabricada podía meter treinta imágenes en
     base64, o una URL de un tercero, dentro del JSON del anuncio). */
  if (completo || Array.isArray(c.fotos)) {
    const fotos = (Array.isArray(c.fotos) ? c.fotos : [])
      .map((f) => (typeof f === 'string' ? { url: f, miniatura: null } : {
        url: f && f.url,
        miniatura: f && esRutaDeFoto(f.miniatura) ? f.miniatura : null,
      }))
      .filter((f) => f.url && esRutaDeFoto(f.url))
      .slice(0, plan.fotos_maximas);
    if (completo && fotos.length < 3) return { error: 'Cargue al menos 3 fotografías subidas al sitio' };
    datos.fotos = fotos;
  }

  // Videos: mismo recorte al tope del plan que las fotos, sin mínimo.
  if (completo || Array.isArray(c.videos)) {
    const videosDelPlan = (Array.isArray(c.videos) ? c.videos : [])
      .filter((v) => v && videos.archivoDe(v.url))
      .map((v) => ({
        url: v.url,
        poster: esRutaDeFoto(v.poster) ? v.poster : null,
        duracion: Number(v.duracion) || null,
      }))
      .slice(0, plan.videos_maximos || 0);
    datos.videos = videosDelPlan;
  }

  if (completo || Array.isArray(c.telefonos)) {
    const telefonos = (Array.isArray(c.telefonos) ? c.telefonos : [])
      .filter((t) => t && typeof t === 'object' && !Array.isArray(t))
      .filter((t) => String(t.numero || '').replace(/\D/g, '').length === 10)
      .slice(0, 5);
    if (completo && !telefonos.length) return { error: 'Registre al menos un teléfono de 10 dígitos' };
    datos.telefonos = telefonos.map((t) => ({
      numero: texto(t.numero, 20),
      tipo: ['ambos', 'llamadas', 'whatsapp'].includes(t.tipo) ? t.tipo : 'ambos',
      nota: texto(t.nota, 120),
    }));
  }

  // El resto: se normaliza si llega, sin mínimos que exigir.
  if (completo || presente(c.condicion)) datos.condicion = texto(c.condicion, 40);
  if (completo || presente(c.usoValor)) {
    if (c.usoValor === null || String(c.usoValor ?? '').trim() === '') {
      datos.usoValor = null;
    } else {
      const uso = entero(c.usoValor);
      if (uso === null || uso < 0 || uso > 1000000) {
        return { error: 'El uso debe estar entre 0 y 1,000,000' };
      }
      datos.usoValor = uso;
    }
  }
  if (completo || presente(c.usoUnidad)) datos.usoUnidad = c.usoUnidad === 'km' ? 'km' : 'h';
  if (completo || presente(c.serie)) datos.serie = texto(c.serie, 60);
  if (completo || presente(c.potencia)) datos.potencia = texto(c.potencia, 40);
  if (completo || presente(c.peso)) datos.peso = texto(c.peso, 40);
  if (completo || presente(c.implementos)) datos.implementos = texto(c.implementos, 500);

  const categoriaEspecificaciones = datos.categoria !== undefined
    ? datos.categoria : (actual && actual.categoria);
  const subcategoriaEspecificaciones = datos.subcategoria !== undefined
    ? datos.subcategoria : (actual && actual.subcategoria);
  if (presente(c.especificaciones)) {
    if (!c.especificaciones || typeof c.especificaciones !== 'object' || Array.isArray(c.especificaciones)) {
      return { error: 'Las especificaciones deben enviarse como un objeto.' };
    }
    const resultado = especificacionesCatalogo.validarEspecificaciones(
      categoriaEspecificaciones, subcategoriaEspecificaciones, c.especificaciones,
    );
    if (resultado.errores.length) return { error: resultado.errores[0] };
    const permitidos = new Set(especificacionesCatalogo
      .especificacionesDe(categoriaEspecificaciones, subcategoriaEspecificaciones).map((item) => item.id));
    const ajeno = Object.keys(c.especificaciones).find((id) => !permitidos.has(id));
    if (ajeno) return { error: `La especificación «${ajeno}» no corresponde a esta categoría.` };
    datos.especificaciones = Object.keys(resultado.limpios).length
      ? JSON.stringify(resultado.limpios) : null;
  }
  if (presente(c.implementosLista)) {
    const resultado = especificacionesCatalogo.validarImplementos(
      categoriaEspecificaciones, c.implementosLista,
    );
    if (resultado.errores.length) return { error: resultado.errores[0] };
    datos.implementosLista = resultado.limpios.length ? JSON.stringify(resultado.limpios) : null;
  }
  if (completo || presente(c.descripcion)) datos.descripcion = texto(c.descripcion, 4000);
  if (completo || presente(c.provincia)) datos.provincia = texto(c.provincia, 60);
  if (completo || presente(c.municipio)) datos.municipio = texto(c.municipio, 60);
  if (completo || presente(c.moneda)) datos.moneda = c.moneda === 'USD' ? 'USD' : 'DOP';
  if (completo || presente(c.precioMinimo)) {
    if (c.precioMinimo === null || String(c.precioMinimo ?? '').trim() === '') {
      datos.precioMinimo = null;
    } else {
      const minimo = entero(c.precioMinimo);
      const precio = datos.precio !== undefined ? datos.precio : (actual && actual.precio);
      if (!minimo || minimo < 1 || (precio && minimo > precio)) {
        return { error: 'El precio mínimo debe estar entre 1 y el precio solicitado' };
      }
      datos.precioMinimo = minimo;
    }
  }
  if (completo || presente(c.itbisIncluido)) datos.itbisIncluido = !!c.itbisIncluido;
  if (completo || presente(c.permuta)) datos.permuta = !!c.permuta;
  if (completo || presente(c.financiamiento)) datos.financiamiento = !!c.financiamiento;
  if (completo || presente(c.disponibilidad)) {
    datos.disponibilidad = c.disponibilidad === 'bajo-pedido' ? 'bajo-pedido' : 'en-pais';
  }
  if (completo || presente(c.video)) datos.video = texto(c.video, 300);

  return { datos };
}

/* Un anuncio propio (borrador o publicado) con la forma del formulario
   de publicar.js: extraída de `copiarAnuncio` (MET-04) para que el
   borrador se lea con la misma forma que precarga «Duplicar». Con
   `copia: true` la serie sale en blanco y los ids son `f-copia-N`:
   identifica UNA máquina, y copiarla publicaría dos con la misma serie.
   Con `copia: false` (el borrador) sale la serie guardada y los ids son
   `f-N`, porque no hay nada que copiar: es el mismo anuncio. */
function formaDeFormulario(a, { copia }) {
  const t = (v) => (v == null ? '' : String(v));
  const anio = a.anio === db.ANIO_SIN_DEFINIR ? '' : t(a.anio);
  const telefonos = (a.telefonos || []).map((x) => ({ numero: t(x.numero), tipo: x.tipo || 'ambos', nota: t(x.nota) }));

  return {
    equipo: {
      categoria: t(a.categoria), subcategoria: t(a.subcategoria),
      marca: t(a.marca), modelo: t(a.modelo), anio,
      condicion: t(a.condicion), uso: t(a.uso_valor), unidad: a.uso_unidad || 'h',
      serie: copia ? '' : t(a.serie),
      potencia: t(a.potencia), peso: t(a.peso),
      provincia: t(a.provincia), ciudad: t(a.municipio),
      implementos: t(a.implementos), descripcion: t(a.descripcion),
      motorMarca: t(a.motor_marca), motorModelo: t(a.motor_modelo),
      transmisionMarca: t(a.transmision_marca), transmisionModelo: t(a.transmision_modelo),
      disponibilidad: a.disponibilidad || 'en-pais',
    },
    precio: {
      modalidad: a.modalidad_precio || 'fijo',
      monto: t(a.precio), moneda: a.moneda || 'DOP', minimo: t(a.precio_minimo),
      itbisIncluido: !!a.itbis_incluido, permuta: !!a.permuta, financiamiento: !!a.financiamiento,
    },
    contacto: {
      sucursal: t(a.sucursal_id),
      telefonos: telefonos.length ? telefonos : [{ numero: '', tipo: 'ambos', nota: '' }],
    },
    fotos: (a.fotos || []).map((f, i) => ({
      id: copia ? `f-copia-${i + 1}` : `f-${i + 1}`, nombre: `Foto ${i + 1}`, url: f.url, miniatura: f.miniatura || f.url,
    })),
    videos: (a.videos || []).map((v, i) => ({
      id: copia ? `v-copia-${i + 1}` : `v-${i + 1}`, nombre: `Video ${i + 1}`, url: v.url, poster: v.poster, duracion: v.duracion,
    })),
  };
}

/* 409 y no 403: no es un permiso que falte, es un camino que no es el
   suyo. El dealer sigue comprando capacidad y ocupándola al publicar
   (D-01); la cuenta exenta publica gratis desde el asistente sin pasar
   por el borrador ni por ningún pago. */
function soloParticular(ctx, res) {
  if (ctx.organizacion.tipo !== 'particular') {
    fallo(res, 409, 'Las cuentas de empresa publican con la capacidad de su plan desde el asistente.');
    return true;
  }
  if (esExenta(ctx.usuario.id)) {
    fallo(res, 409, 'Su cuenta publica sin costo desde el asistente.');
    return true;
  }
  return false;
}

/* La fila cruda de un borrador (la que devuelve `db.borradorDe`) con la
   forma del cuerpo que manda publicar.js: lo que hace falta para saber
   si YA se podría publicar (`completo`), sin repetir la lista de campos
   dos veces. El centinela de año vuelve a `null`: para `publicar` un año
   sin definir es lo mismo que ausente, no un año real. */
function cuerpoDeBorrador(b) {
  return {
    categoria: b.categoria, subcategoria: b.subcategoria, marca: b.marca, modelo: b.modelo,
    anio: b.anio === db.ANIO_SIN_DEFINIR ? null : b.anio,
    condicion: b.condicion, usoValor: b.uso_valor, usoUnidad: b.uso_unidad,
    serie: b.serie, potencia: b.potencia, peso: b.peso,
    implementos: b.implementos, descripcion: b.descripcion,
    especificaciones: b.especificaciones ? JSON.parse(b.especificaciones) : {},
    implementosLista: b.implementos_lista ? JSON.parse(b.implementos_lista) : [],
    provincia: b.provincia, municipio: b.municipio,
    precio: b.precio, moneda: b.moneda, modalidadPrecio: b.modalidad_precio,
    precioMinimo: b.precio_minimo, itbisIncluido: b.itbis_incluido, permuta: b.permuta,
    financiamiento: b.financiamiento, disponibilidad: b.disponibilidad, video: b.video,
    motorMarca: b.motor_marca, motorModelo: b.motor_modelo,
    transmisionMarca: b.transmision_marca, transmisionModelo: b.transmision_modelo,
    fotos: (b.fotos || []).map((f) => ({ url: f.url, miniatura: f.miniatura })),
    videos: (b.videos || []).map((v) => ({ url: v.url, poster: v.poster, duracion: v.duracion })),
    telefonos: (b.telefonos || []).map((t) => ({ numero: t.numero, tipo: t.tipo, nota: t.nota })),
  };
}

/* Lo que ve el particular de su propio borrador: el precio FINAL, nunca
   base ni ajuste (T-05.2-11, MOD-02), y si ya podría publicarse tal
   cual, con el mismo criterio que usará el pago (plan 05.2-03). */
function borradorPublico(b) {
  const plan = db.planPorId(b.plan_elegido);
  const dias = b.dias_elegidos;
  const { error } = validarCamposAnuncio(cuerpoDeBorrador(b), plan, { completo: true });

  return {
    id: b.id,
    actualizado: b.actualizado,
    estado: 'borrador',
    plan: plan && {
      id: plan.id, nombre: plan.nombre, fotos_maximas: plan.fotos_maximas,
      videos_maximos: plan.videos_maximos, destacado: !!plan.destacado, activo: !!plan.activo,
    },
    dias,
    pendientePago: !!b.pagoPendiente,
    pago: b.pagoPendiente
      ? { referencia: b.pagoPendiente.referencia, total: b.pagoPendiente.total, procesador: b.pagoPendiente.procesador }
      : null,
    precio: { total: precios.precioCompra({ precioUnitario: precioUnitario(plan), cupo: 1, dias }).total },
    completo: !error,
    falta: error || null,
    datos: formaDeFormulario(b, { copia: false }),
  };
}

const publicar = conSesion(async (req, res, ctx) => {
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PUBLICAR)) return undefined;

  /* Publicar no tenía ningún tope. El cupo pagado limita cuántos
     anuncios quedan vivos, pero no cuántas peticiones se pueden lanzar:
     cada una lee un cuerpo de hasta veinticinco megas y escribe en la
     base. Veinte por hora es de sobra para cualquiera que esté
     publicando de verdad su flota. */
  if (!db.permitir(`publicar:${ctx.usuario.id}`, 20, 60)) {
    return fallo(res, 429, 'Ha publicado muchos equipos seguidos. Inténtelo en un rato.');
  }

  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  /* Qué membresía sostiene este anuncio. Si el anunciante eligió una
     se respeta; si no, la de nivel más alto con sitio libre, que es la
     que más hace por el equipo. */
  const exenta = esExenta(ctx.usuario.id);
  const membresia = exenta
    ? db.membresiaInterna(org.id)
    : (c.membresia
      ? db.suscripcion(String(c.membresia), org.id)
      : db.suscripcionConHueco(org.id));

  /* Sin sitio donde publicar. Se distingue no tener nada contratado de
     tenerlo lleno: son dos situaciones distintas y la salida de cada
     una también. Decirle "contrate un plan" a quien ya pagó cinco
     cupos y los tiene ocupados es mandarlo a comprar de nuevo cuando
     lo que necesita es ampliar o liberar uno.

     D-15: al particular (no exento) no se le habla de «cupo» —el
     borrador y el pago son su camino de hoy en adelante—; el dealer
     lee los textos de capacidad y publicaciones activas de la 05.4. */
  const esParticularQuePaga = org.tipo === 'particular' && !exenta;
  if (!membresia) {
    if (esParticularQuePaga) {
      return fallo(res, 402, 'Para publicar este equipo, elija cómo publicarlo y pague su publicación.');
    }
    const tiene = db.suscripcionesDe(org.id).length;
    return fallo(res, 402, tiene
      ? 'Toda su capacidad está en uso. Agregue publicaciones activas desde su panel —solo paga los días que le queden— o libere capacidad marcando un equipo como vendido.'
      : 'Todavía no tiene publicaciones activas contratadas. Contrate un plan para publicar este equipo.');
  }
  if (membresia.libres !== null && membresia.libres < 1) {
    if (esParticularQuePaga) {
      return fallo(res, 409, 'Su plan no tiene capacidad libre para otro equipo. Elija cómo publicar este equipo y '
        + 'pague su publicación, o marque como vendido uno de los publicados.');
    }
    return fallo(res, 409, `Su plan ${membresia.plan_nombre} no tiene capacidad disponible. Agregue publicaciones activas o libere capacidad marcando un equipo como vendido.`);
  }

  const plan = db.planPorId(membresia.plan_id);
  if (!plan) return fallo(res, 400, 'La membresía apunta a un nivel que ya no existe');

  /* Misma validación que el borrador y que pedir el pago (T-05.2-10):
     completa, porque publicar exige estar completo. */
  const { error: errorCampos, datos } = validarCamposAnuncio(c, plan, { completo: true });
  if (errorCampos) return fallo(res, 400, errorCampos);

  // El anuncio se ancla a una sucursal. Si se pide una concreta se
  // comprueba que sea de esta organización; si no, va a la principal.
  const sucursal = (c.sucursal && db.sucursal(String(c.sucursal), org.id))
    || db.sucursalPrincipal(org.id);

  const idAnuncio = db.crearAnuncio({
    idOrg: org.id,
    idSucursal: sucursal && sucursal.id,
    idUsuario: ctx.usuario.id,
    idSuscripcion: membresia.id,
    ...datos,
    /* Las dos fechas salen de la membresía, no de lo que pida el
       navegador. El anuncio se publica mientras el cupo esté pagado;
       si la membresía no tiene fin —una cuenta interna— el anuncio
       tampoco caduca. Al mover el equipo a otra membresía se
       recalculan las dos en db.moverAnuncioDeSuscripcion. */
    vence: membresia.fin,
    destacadoHasta: plan.destacado ? membresia.fin : null,
  });

  /* Confirmación al anunciante. Va después de responder
     conceptualmente —el anuncio ya existe— y no puede fallar de forma
     que afecte a la publicación: `enviar` nunca lanza.

     El comprobante ya no sale aquí: se emitió al comprar el cupo.
     Publicar no cobra nada. */
  const publicado = db.anuncio(idAnuncio);
  correo.enviarAnuncioPublicado({
    para: ctx.usuario.correo,
    nombre: ctx.usuario.nombre,
    equipo: `${publicado.anio} ${publicado.marca} ${publicado.modelo}`,
    idAnuncio,
    vence: publicado.vence,
    plan: plan.nombre,
    telefonoVerificado: (publicado.telefonos || []).some((t) => t.verificado),
  });

  return responder(res, 201, {
    anuncio: publicado,
    membresia: db.suscripcion(membresia.id, org.id),
    sesion: sesionPublica(ctx.usuario.id),
  });
});

const misAnuncios = conSesion((req, res, ctx) => {
  db.caducarAnuncios();
  return responder(res, 200, {
    anuncios: db.anunciosDeOrganizacion(ctx.organizacion.id),
    resumen: db.resumenOrganizacion(ctx.organizacion.id),
    // En plural: una cuenta puede tener varias membresías vivas, y
    // enseñar solo una era lo que dejaba cupos pagados fuera de la
    // vista del anunciante.
    membresias: db.suscripcionesDe(ctx.organizacion.id),
    exenta: esExenta(ctx.usuario.id),
  });
});

/* Un anuncio propio con la forma del borrador de publicar.js (MET-04).

   Duplicar NO crea nada en el servidor: devuelve los datos para que el
   asistente de publicar los precargue y el anuncio nuevo pase por el
   mismo camino que cualquier otro —cupo, condiciones, validación—.
   Crearlo aquí directamente saltaría la comprobación de cupo.

   Va con la forma de `estadoInicial()` de assets/publicar.js y con ''
   en lugar de null, porque el formulario vuelca estos valores tal cual
   en sus campos. El número de serie se deja en blanco a propósito:
   identifica UNA máquina, y copiarlo publicaría dos anuncios con la
   misma serie. Fotos y videos se reutilizan por ruta; borrar el
   original ya no los arrastra (ver `borrarAnuncio`). */
const copiarAnuncio = conSesion((req, res, ctx, idAnuncio) => {
  const a = ctx.organizacion ? db.copiaDeAnuncio(idAnuncio, ctx.organizacion.id) : null;
  if (!a) return fallo(res, 404, 'Ese anuncio no es suyo o no existe');

  return responder(res, 200, {
    copia: {
      ...formaDeFormulario(a, { copia: true }),
      origen: { id: a.id, nombre: `${a.anio} ${a.marca_nombre || a.marca} ${a.modelo}` },
    },
  });
});

/* ── Rutas: borradores (fase 05.2) ──────────────────────────
   Rutas propias, fuera de /api/anuncios: el borrador se guarda a
   medias (sin las validaciones de mínimos) y `POST /api/anuncios` exige
   estar completo y ocupar un cupo. Mezclar las dos permitiría guardar
   por la puerta que exige estar completo, o publicar por la que no lo
   exige (T-05.2-09, T-05.2-10). */

/* Tope de borradores ABIERTOS por organización, independiente del tope
   de 20/hora de más abajo: ese frena las peticiones seguidas, este
   frena acumular basura sin límite a lo largo de los días. */
const BORRADORES_ABIERTOS = 10;

const crearBorradorApi = conSesion(async (req, res, ctx) => {
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PUBLICAR)) return undefined;
  if (soloParticular(ctx, res)) return undefined;

  /* El mismo contador que `publicar`, a propósito: crear borradores no
     es una segunda puerta sin límite para escribir en la base. */
  if (!db.permitir(`publicar:${ctx.usuario.id}`, 20, 60)) {
    return fallo(res, 429, 'Ha publicado muchos equipos seguidos. Inténtelo en un rato.');
  }

  const org = ctx.organizacion;
  if (db.contarBorradores(org.id) >= BORRADORES_ABIERTOS) {
    return fallo(res, 409, `Tiene ${BORRADORES_ABIERTOS} borradores sin terminar. `
      + 'Termine o elimine alguno antes de empezar otro.');
  }

  const c = await leerCuerpo(req);
  const plan = db.planPorId(String(c.plan || ''));
  if (!plan || !plan.activo) return fallo(res, 400, 'Seleccione un nivel válido');
  const dias = Number(c.dias) === 60 ? 60 : 30;

  const idAnuncio = db.crearBorrador({ idOrg: org.id, idUsuario: ctx.usuario.id, idPlan: plan.id, dias });

  /* Lo que manda «Duplicar» (fase 10, D-16): un borrador nuevo que nace
     ya con los datos precargados, sin ningún atajo al pago. */
  const hayCampos = Object.keys(c).some((k) => k !== 'plan' && k !== 'dias');
  if (hayCampos) {
    const { error, datos } = validarCamposAnuncio(c, plan, { completo: false });
    if (error) {
      db.borrarAnuncio(idAnuncio, org.id); // no dejar basura por un borrador que nunca llegó a guardarse
      return fallo(res, 400, error);
    }
    db.guardarBorrador(idAnuncio, org.id, datos);
  }

  return responder(res, 201, { borrador: borradorPublico(db.borradorDe(idAnuncio, org.id)) });
});

/* Un id ajeno o inexistente reciben el mismo 404: no se confirma que el
   borrador exista (T-05.2-07). */
const verBorrador = conSesion((req, res, ctx, idAnuncio) => {
  const b = db.borradorDe(idAnuncio, ctx.organizacion.id);
  if (!b) return fallo(res, 404, 'Ese borrador no es suyo o no existe');
  return responder(res, 200, { borrador: borradorPublico(b) });
});

const guardarBorradorApi = conSesion(async (req, res, ctx, idAnuncio) => {
  if (!db.permitir(`borrador:${ctx.usuario.id}`, 240, 60)) {
    return fallo(res, 429, 'Ha guardado muchos cambios seguidos. Espere un momento.');
  }

  const org = ctx.organizacion;
  const b = db.borradorDe(idAnuncio, org.id);
  if (!b) return fallo(res, 404, 'Ese borrador no es suyo o no existe');
  if (b.pagoPendiente) {
    return fallo(res, 409, 'Este borrador tiene un pago en espera de confirmación. '
      + 'Podrá cambiar el anuncio cuando se publique.');
  }

  const c = await leerCuerpo(req);

  /* Dos pestañas sobre el mismo borrador se pisaban en silencio
     (E2E-NEGOCIO-8). Se relee DESPUÉS de leer el cuerpo: mientras este
     esperaba, otra petición pudo guardar. Sin `siActualizado`, como antes. */
  if (c.siActualizado !== undefined) {
    const fresco = db.borradorDe(idAnuncio, org.id);
    if (!fresco || c.siActualizado !== fresco.actualizado) {
      return fallo(res, 409, 'Este borrador cambió en otra pestaña o en otro equipo. Recárguelo para no perder cambios.');
    }
  }

  let plan = db.planPorId(b.plan_elegido);
  if (c.plan !== undefined) {
    plan = db.planPorId(String(c.plan));
    if (!plan || !plan.activo) return fallo(res, 400, 'Seleccione un nivel válido');
  }
  const dias = c.dias !== undefined ? (Number(c.dias) === 60 ? 60 : 30) : undefined;

  /* Si cambia el tipo sin mandar estos campos, se vuelven a validar los
     guardados. Así nunca sobreviven ids de la categoría anterior. */
  if ((c.categoria !== undefined || c.subcategoria !== undefined) && c.especificaciones === undefined) {
    const permitidos = new Set(especificacionesCatalogo.especificacionesDe(
      c.categoria !== undefined ? c.categoria : b.categoria,
      c.subcategoria !== undefined ? c.subcategoria : b.subcategoria,
    ).map((item) => item.id));
    c.especificaciones = Object.fromEntries(Object.entries(
      b.especificaciones ? JSON.parse(b.especificaciones) : {},
    ).filter(([id]) => permitidos.has(id)));
  }
  if (c.categoria !== undefined && c.implementosLista === undefined) {
    const permitidos = new Set(especificacionesCatalogo.implementosDe(c.categoria).map((item) => item.id));
    c.implementosLista = (b.implementos_lista ? JSON.parse(b.implementos_lista) : [])
      .filter((id) => permitidos.has(id));
  }
  const { error, datos } = validarCamposAnuncio(c, plan, { completo: false, actual: b });
  if (error) return fallo(res, 400, error);

  if (c.sucursal !== undefined) {
    const s = db.sucursal(String(c.sucursal), org.id);
    if (s) datos.idSucursal = s.id;
  }
  if (c.plan !== undefined) datos.planElegido = plan.id;
  if (dias !== undefined) datos.diasElegidos = dias;

  const r = db.guardarBorrador(idAnuncio, org.id, datos);
  if (!r.ok) {
    return fallo(res, r.motivo === 'pago-pendiente' ? 409 : 404,
      r.motivo === 'pago-pendiente'
        ? 'Este borrador tiene un pago en espera de confirmación. Podrá cambiar el anuncio cuando se publique.'
        : 'Ese borrador no es suyo o no existe');
  }

  return responder(res, 200, { borrador: borradorPublico(db.borradorDe(idAnuncio, org.id)) });
});

/* ── Pagar la publicación del borrador (05.2-03) ─────────────
   Textos propios y no los de la compra de capacidad: aquellos hablan de
   «cupos», y al particular no se le habla de cupos (D-15). Lo que le
   importa es qué pasó con SU anuncio. */
const NO_APROBADO_PUBLICACION = 'El pago no fue aprobado. No se le cobró nada, su anuncio sigue '
  + 'guardado como borrador y no se emitió comprobante.';
const EN_PROCESO_PUBLICACION = 'Su pago está en proceso. Su anuncio se publica cuando se confirme.';
const EN_ESPERA_PUBLICACION = 'Transfiera el importe con la referencia indicada. Su anuncio se publica '
  + 'y su comprobante llega cuando confirmemos el ingreso.';

/* Un pago que ya está esperando (D-12): se devuelve ese, sin crear otro
   ni volver a avisar a facturación. Pulsar «Pagar» dos veces, o volver
   a la página días después, no puede dejar dos cobros por el mismo
   anuncio ni dos transferencias por esperar. */
function responderPagoEnEspera(res, pago) {
  const porTransferencia = pago.procesador === 'transferencia';
  const cuenta = porTransferencia ? datosDeCuenta() : null;
  return responder(res, 202, {
    anuncio: null,
    membresia: null,
    cobro: { total: pago.total, referencia: pago.referencia },
    comprobante: null,
    pago: pagoPublico(pago),
    aviso: porTransferencia ? EN_ESPERA_PUBLICACION : EN_PROCESO_PUBLICACION,
    ...(cuenta ? { transferencia: cuenta } : {}),
    ...(porTransferencia && !cuenta ? { avisoTransferencia: SIN_DATOS_TRANSFERENCIA } : {}),
  });
}

/* Lo que se pasa de lo que admite el plan elegido, o null. Se mira ANTES
   de validar: `validarCamposAnuncio` recorta en silencio al tope del
   plan, y pagar un Estándar con veinticinco fotos guardadas publicaría
   ocho sin que el particular supiera cuáles se perdieron. */
function excesoDelPlan(b, plan) {
  const fotos = (b.fotos || []).length;
  const videos = (b.videos || []).length;
  const maxFotos = plan.fotos_maximas;
  const maxVideos = plan.videos_maximos || 0;
  if (maxFotos != null && fotos > maxFotos) {
    return `Este plan admite ${maxFotos} fotografías y su borrador tiene ${fotos}. `
      + `Quite ${fotos - maxFotos} o elija otro plan.`;
  }
  if (videos > maxVideos) {
    return maxVideos
      ? `Este plan admite ${maxVideos} ${maxVideos === 1 ? 'video' : 'videos'} y su borrador tiene ${videos}. `
        + `Quite ${videos - maxVideos} o elija otro plan.`
      : `Este plan no admite videos y su borrador tiene ${videos}. Quítelos o elija otro plan.`;
  }
  return null;
}

const pagarBorrador = conSesion(async (req, res, ctx, idAnuncio) => {
  /* Pagar una publicación es publicar y pagar a la vez: hacen falta las
     condiciones de las dos cosas, sin pedir dos veces las comunes. */
  const condiciones = [...new Set([...legales.PARA_PUBLICAR, ...legales.PARA_PAGAR])];
  if (exigirAceptacion(res, ctx.usuario.id, condiciones)) return undefined;
  if (soloParticular(ctx, res)) return undefined;
  if (!db.permitir(`pedir-pago:${ctx.usuario.id}`, 20, 60)) {
    return fallo(res, 429, 'Ha pedido muchos pagos seguidos. Inténtelo en un rato.');
  }

  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  const b = db.borradorDe(idAnuncio, org.id);
  if (!b) return fallo(res, 404, 'Ese borrador no es suyo o no existe');
  if (b.pagoPendiente) {
    /* R-02: un pendiente de tarjeta que nunca llegó al banco no deja el
       borrador atado: se retoma con una captura nueva (o con la tarjeta
       guardada que elija) o, si pide otro método, se anula y se sigue. */
    const decision = decidirPendienteSinCobro(c, b.pagoPendiente);
    if (decision === 'retomar') {
      return retomarPendienteDeTarjeta(res, ctx, c, b.pagoPendiente,
        (p, r) => terminarPublicacion(res, ctx, p, r, { total: p.total, referencia: p.referencia }, idAnuncio));
    }
    if (decision !== 'anulado') return responderPagoEnEspera(res, b.pagoPendiente);
  }

  const plan = db.planPorId(b.plan_elegido);
  if (!plan || !plan.activo) {
    return fallo(res, 409, 'Ese plan ya no se ofrece. Elija otro para publicar este equipo.');
  }
  const exceso = excesoDelPlan(b, plan);
  if (exceso) return fallo(res, 409, exceso);

  const { error } = validarCamposAnuncio(cuerpoDeBorrador(b), plan, { completo: true });
  if (error) return fallo(res, 400, error);

  /* T-05.2-12: el importe sale del plan y los días GUARDADOS en el
     borrador, con la fórmula única. Del cuerpo solo se leen el método
     de pago y los datos fiscales: un `total`, `plan`, `cupo` o `dias`
     que mande el navegador no se mira, ni siquiera para rechazarlo. */
  const dias = b.dias_elegidos;
  const cobro = {
    ...precios.precioCompra({ precioUnitario: precioUnitario(plan), cupo: 1, dias }),
    referencia: pagos.referenciaCobro(),
  };

  const fiscal = clienteDeCompra(c, ctx);
  if (fiscal.error) return fallo(res, fiscal.codigo || 400, fiscal.error);
  const { cliente } = fiscal;

  /* Importe cero (la promoción del Estándar, D-11): aprobado al
     instante y sin comprobante, porque no hay ingreso que declarar. No
     pasa por `confirmarPago`, así que el correo sale desde aquí, con la
     misma función. */
  if (!(cobro.total > 0)) {
    let r;
    try {
      r = db.publicarBorradorSinCosto({ idAnuncio, idOrg: org.id, idPlan: plan.id, dias, cobro });
    } catch (e) {
      return falloInterno(res, e);
    }
    pagos.avisarAnuncioPublicado({
      idAnuncio, para: ctx.usuario.correo, nombre: cliente.razonSocial, idPlan: plan.id,
    });
    return responder(res, 201, {
      anuncio: r.anuncio,
      membresia: r.membresia,
      cobro: cobroPublico(cobro),
      comprobante: null,
      pago: pagoPublico(db.pagoPorReferencia(cobro.referencia)),
    });
  }

  // El procesador lo elige el servidor; un método que no vale, 400 antes de anotar nada.
  try {
    cobro.procesador = pagos.procesadorDeCobro(c.metodo);
  } catch (e) {
    return fallo(res, e.codigo || 400, e.message);
  }

  const tarjeta = tarjetaPedida(res, c, org, cobro);
  if (tarjeta === false) return undefined;

  const equipo = pagos.nombreDeEquipo(db.anuncio(idAnuncio) || {});
  let pago;
  try {
    pago = db.registrarCobro({
      idOrg: org.id,
      idAnuncio,
      cobro,
      intencion: {
        tipo: 'publicacion', idAnuncio, idPlan: plan.id, cupo: 1, dias,
        concepto: `Publicación ${plan.nombre} · ${equipo} · ${dias} días`,
        cliente,
        correoCliente: ctx.usuario.correo,
        ...casillaDeRenovacion(c, cobro, org),
      },
    });
  } catch (e) {
    /* La carrera: otra petición anotó el pendiente entre la lectura del
       borrador y aquí, y el índice único frenó el segundo. Se contesta
       con el que ganó, igual que si se hubiera visto antes. */
    const enEspera = e.codigo === 409 && db.pagoPendienteDeAnuncio(idAnuncio);
    if (enEspera) return responderPagoEnEspera(res, enEspera);
    return falloInterno(res, e);
  }

  if (tarjeta) db.enlazarMetodoPago(pago.id, tarjeta.id);
  const r = await pagos.cobrar(pago);
  return terminarPublicacion(res, ctx, pago, r, cobro, idAnuncio);
});

/* El final de pagar la publicación, después de `pagos.cobrar`. Sirve
   también cuando se retoma un pendiente de tarjeta sin cobro. */
async function terminarPublicacion(res, ctx, pago, r, cobro, idAnuncio) {
  if (r.estado === 'rechazado') {
    return fallo(res, 402, textoDeRechazo(pago, r, NO_APROBADO_PUBLICACION), { pago: pagoPublico(r.pago) });
  }
  if (r.estado !== 'aprobado') {
    const cuerpo = {
      anuncio: null, membresia: null, cobro: cobroPublico(cobro), comprobante: null, pago: pagoPublico(r.pago),
    };
    if (pago.procesador === 'cardnet') {
      return responderPendienteConTarjeta(res, ctx, pago, r, intencionDePago(pago).cliente, cuerpo, EN_PROCESO_PUBLICACION);
    }
    if (pago.procesador === 'transferencia') {
      responder(res, 202, { ...cuerpo, aviso: EN_ESPERA_PUBLICACION, transferencia: datosDeCuenta() });
      return avisarTransferenciaPedida(ctx, { referencia: pago.referencia, total: pago.total, concepto: intencionDePago(pago).concepto });
    }
    return responder(res, 202, { ...cuerpo, aviso: EN_PROCESO_PUBLICACION });
  }
  return responder(res, 201, {
    anuncio: db.anuncio(idAnuncio),
    membresia: r.membresia,
    cobro: cobroPublico(cobro),
    comprobante: comprobantePublico(r.comprobante),
    pago: pagoPublico(r.pago),
  });
}

/* ── Renovar (fase 05.3) ─────────────────────────────────────
   Hasta la 05.3 renovar no existía: quien quería seguir publicado tenía
   que publicar otra vez, con OTRO anuncio, y perdía fotos, historial y
   métricas. Renovar es pedir un cobro nuevo con intención 'renovacion'
   que solo aplica `pagos.confirmarPago` (la única transición), por el
   mismo camino de importe cero, tarjeta y transferencia que
   `pagarBorrador`. El anuncio es siempre el mismo.

   Textos propios, sin la palabra «cupo»: al particular no se le habla
   de cupos (D-15 de la 05.2), y lo que le importa es su anuncio. */
const NO_APROBADO_RENOVACION = 'El pago no fue aprobado. No se le cobró nada y su anuncio sigue como estaba.';
const EN_PROCESO_RENOVACION = 'Su pago está en proceso. La renovación se aplica cuando se confirme.';
const EN_ESPERA_RENOVACION = 'Transfiera el importe con la referencia indicada. La renovación se aplica '
  + 'cuando confirmemos el ingreso.';

/* La renovación automática (MOD-12, D-11 y D-12) solo se ofrece con
   CardNet encendido: sin tarjeta guardada no hay con qué cobrarla, y
   ofrecer algo que no se va a cobrar engaña (el anunciante creería que
   su anuncio sigue solo y vencería igual). La 05.3 leía el entorno a
   mano y anunciaba que la fase 6 lo sustituiría: es `cardnet.activo()`,
   que exige el modo Y las dos llaves (con `lab` y sin llaves, apagada). */
const renovacionAutomaticaDisponible = () => cardnet.activo();

/* El texto que acepta quien activa la casilla: sección 21 del modelo
   comercial, tal cual. Se guarda ESTE, nunca uno que llegue del
   navegador (T-05.3-10): es la prueba del consentimiento para cobros
   futuros y no puede decir lo que el cliente quiera. */
const TEXTO_RENOVACION_AUTOMATICA = 'Al activar esta opción, '
  + 'autorizas la renovación de este anuncio al finalizar su período con el método de pago autorizado, '
  + 'según las condiciones y el precio vigente de renovación.';

/* Una renovación que ya espera (D-05): se devuelve esa, sin crear otro
   pago ni volver a avisar a facturación. La misma forma que
   `responderPagoEnEspera`, con los textos de renovar. */
function responderRenovacionEnEspera(res, pago, membresia = null) {
  const porTransferencia = pago.procesador === 'transferencia';
  const cuenta = porTransferencia ? datosDeCuenta() : null;
  return responder(res, 202, {
    anuncio: null,
    membresia,
    cobro: { total: pago.total, referencia: pago.referencia },
    comprobante: null,
    pago: pagoPublico(pago),
    aviso: porTransferencia ? EN_ESPERA_RENOVACION : EN_PROCESO_RENOVACION,
    ...(cuenta ? { transferencia: cuenta } : {}),
    ...(porTransferencia && !cuenta ? { avisoTransferencia: SIN_DATOS_TRANSFERENCIA } : {}),
  });
}

/* El núcleo que comparten «renovar anuncio» y «renovar plan». `s` es la
   fila de `db.suscripcionRenovable`, ya comprobada como de la sesión. */
async function pedirRenovacion(req, res, ctx, { s, idAnuncio }) {
  const c = await leerCuerpo(req);
  const org = ctx.organizacion;

  const enEspera = db.pagoPendienteDeRenovacion(s.id);
  if (enEspera) {
    /* R-02: un pendiente de tarjeta sin intento de cobro se retoma o se
       anula (si pide otro método) en vez de dejar la membresía atada. */
    const decision = decidirPendienteSinCobro(c, enEspera);
    if (decision === 'retomar') {
      return retomarPendienteDeTarjeta(res, ctx, c, enEspera,
        (p, r) => terminarRenovacion(res, ctx, p, r, { total: p.total, referencia: p.referencia }, p.anuncio_id || null));
    }
    if (decision !== 'anulado') return responderRenovacionEnEspera(res, enEspera);
  }

  // Y con una ampliación esperando no se renueva: una sola operación de capacidad a la vez (05.4 D-12).
  const ampliacion = db.pagoPendienteDeAmpliacion(s.id);
  if (ampliacion) {
    return fallo(res, 409,
      `Esa membresía tiene una ampliación en espera (ref. ${ampliacion.referencia || ampliacion.id}). `
      + 'Cuando se confirme o se anule podrá renovarla.',
      { pago: pagoPublico(ampliacion) });
  }

  if (!s.plan_activo) {
    return fallo(res, 409, 'El plan de esta publicación ya no se ofrece, así que no se puede renovar tal '
      + 'cual. Escríbanos por correo o por el asistente del sitio.');
  }

  /* T-05.3-07 y D-02: el importe sale del precio VIGENTE del plan, del
     cupo y del ciclo guardados en la suscripción, con la fórmula única.
     Se renueva el mismo ciclo que se contrató. Del cuerpo solo se leen
     el método de pago y los datos fiscales: un importe, cupo, plan o
     número de días que mande el navegador no se mira, ni para
     rechazarlo. */
  const fiscal = clienteDeCompra(c, ctx);
  if (fiscal.error) return fallo(res, fiscal.codigo || 400, fiscal.error);
  const { cliente } = fiscal;
  /* Renovar a mano y renovar solo cobran lo mismo porque salen de la
     misma función (R-04): `pagos.cobroDeRenovacion`. */
  const { cobro, intencion } = pagos.cobroDeRenovacion(s, {
    idAnuncio, cliente, correoCliente: ctx.usuario.correo,
  });
  const dias = intencion.dias;

  /* La casilla del pago (D-12) ya NO se guarda aquí antes de cobrar:
     viaja en la intención del pago y se aplica al aprobarse (R-03). Un
     pago que no se aprueba no autoriza cobros futuros, y con
     transferencia no hay tarjeta con la que cobrarlos. */

  // Importe cero (promoción): aprobado al instante y sin comprobante.
  if (!(cobro.total > 0)) {
    let r;
    try {
      r = db.renovarSinCosto({ idOrg: org.id, idSusc: s.id, idAnuncio, dias, cobro });
    } catch (e) {
      return falloInterno(res, e);
    }
    return responder(res, 201, {
      anuncio: r.anuncio,
      membresia: r.membresia,
      cobro: cobroPublico(cobro),
      comprobante: null,
      pago: pagoPublico(db.pagoPorReferencia(cobro.referencia)),
    });
  }

  // El procesador lo elige el servidor; un método que no vale, 400 antes de anotar nada.
  try {
    cobro.procesador = pagos.procesadorDeCobro(c.metodo);
  } catch (e) {
    return fallo(res, e.codigo || 400, e.message);
  }

  const tarjeta = tarjetaPedida(res, c, org, cobro);
  if (tarjeta === false) return undefined;

  let pago;
  try {
    pago = db.registrarCobro({
      idOrg: org.id,
      idSusc: s.id,
      idAnuncio,
      cobro,
      // La casilla se decide aquí porque depende del procesador elegido arriba.
      intencion: { ...intencion, ...casillaDeRenovacion(c, cobro, org) },
    });
  } catch (e) {
    /* La carrera: otra petición anotó la renovación entre la lectura y
       aquí, y `ux_pagos_renovacion_pendiente` frenó la segunda. Se
       contesta con la que ganó, igual que si se hubiera visto antes. */
    const ganador = e.codigo === 409 && db.pagoPendienteDeRenovacion(s.id);
    if (ganador) return responderRenovacionEnEspera(res, ganador);
    return falloInterno(res, e);
  }

  if (tarjeta) db.enlazarMetodoPago(pago.id, tarjeta.id);
  const r = await pagos.cobrar(pago);
  return terminarRenovacion(res, ctx, pago, r, cobro, idAnuncio);
}

/* El final de renovar, después de `pagos.cobrar`. Sirve también cuando
   se retoma un pendiente de tarjeta sin cobro. */
async function terminarRenovacion(res, ctx, pago, r, cobro, idAnuncio) {
  if (r.estado === 'rechazado') {
    return fallo(res, 402, textoDeRechazo(pago, r, NO_APROBADO_RENOVACION), { pago: pagoPublico(r.pago) });
  }
  if (r.estado !== 'aprobado') {
    const cuerpo = {
      anuncio: null, membresia: null, cobro: cobroPublico(cobro), comprobante: null, pago: pagoPublico(r.pago),
    };
    if (pago.procesador === 'cardnet') {
      return responderPendienteConTarjeta(res, ctx, pago, r, intencionDePago(pago).cliente, cuerpo, EN_PROCESO_RENOVACION);
    }
    if (pago.procesador === 'transferencia') {
      responder(res, 202, { ...cuerpo, aviso: EN_ESPERA_RENOVACION, transferencia: datosDeCuenta() });
      return avisarTransferenciaPedida(ctx, { referencia: pago.referencia, total: pago.total, concepto: intencionDePago(pago).concepto });
    }
    return responder(res, 202, { ...cuerpo, aviso: EN_PROCESO_RENOVACION });
  }
  return responder(res, 201, {
    anuncio: idAnuncio ? db.anuncio(idAnuncio) : null,
    membresia: r.membresia,
    cobro: cobroPublico(cobro),
    comprobante: comprobantePublico(r.comprobante),
    pago: pagoPublico(r.pago),
  });
}

/* Lo que comparten las dos rutas antes de mirar nada: las condiciones
   de pago y el tope de peticiones, el MISMO que `pagarBorrador`
   (T-05.3-12): renovar en bucle no abre otro cupo de intentos. */
function puedePedirRenovacion(res, ctx) {
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PAGAR)) return false;
  if (!db.permitir(`pedir-pago:${ctx.usuario.id}`, 20, 60)) {
    fallo(res, 429, 'Ha pedido muchos pagos seguidos. Inténtelo en un rato.');
    return false;
  }
  return true;
}

const renovarAnuncio = conSesion(async (req, res, ctx, idAnuncio) => {
  if (!puedePedirRenovacion(res, ctx)) return undefined;
  const org = ctx.organizacion;

  // T-05.3-08: ajeno e inexistente, el mismo 404 con el mismo texto.
  const a = db.anuncio(idAnuncio);
  if (!a || a.organizacion_id !== org.id) return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  if (a.estado === 'borrador') return fallo(res, 409, 'Un borrador se publica, no se renueva.');
  if (a.estado === 'vendido' || a.estado === 'retirado') {
    return fallo(res, 409, 'Este equipo ya no está publicado: no hay nada que renovar. Puede publicar otro equipo.');
  }
  if (!a.suscripcion_id) {
    return fallo(res, 409, 'Este anuncio es del sistema anterior y no tiene un plan que renovar. '
      + 'Duplíquelo para publicarlo de nuevo.');
  }
  const s = db.suscripcionRenovable(a.suscripcion_id, org.id);
  if (!s) return fallo(res, 409, 'Este anuncio no tiene un plan que se pueda renovar.');
  /* D-04: una suscripción de varios cupos se renueva entera. Renovar un
     anuncio suelto extendería también a sus compañeros (el fin es de la
     suscripción) cobrando solo uno. Se devuelve el id para que el panel
     ofrezca renovar el plan. */
  if (s.anuncios_incluidos !== 1) {
    return fallo(res, 409, `Este anuncio es parte de un plan con capacidad para ${s.anuncios_incluidos} `
      + 'equipos: renueve el plan completo.', { idSusc: s.id });
  }
  return pedirRenovacion(req, res, ctx, { s, idAnuncio });
});

const renovarMembresia = conSesion(async (req, res, ctx, idSusc) => {
  if (!puedePedirRenovacion(res, ctx)) return undefined;
  const s = db.suscripcionRenovable(idSusc, ctx.organizacion.id);
  if (!s) return fallo(res, 404, 'Esa membresía no es suya, no existe o no se renueva');
  return pedirRenovacion(req, res, ctx, { s, idAnuncio: null });
});

/* La casilla de renovación automática (D-11, D-12). Solo el
   propietario: activarla autoriza cobros futuros, y eso no lo decide un
   vendedor ni un administrador de la cuenta. Activar exige CardNet
   encendido, las condiciones de pago Y una tarjeta activa de la
   organización; desactivar funciona SIEMPRE, también con CardNet
   apagado: nadie puede quedarse atado a un cobro que no sabe cómo
   quitar. El texto guardado es el del servidor.

   Antes bastaba la casilla sola (05.3). Con CardNet, activar sin tarjeta
   prometía un cobro que no iba a ocurrir: el anuncio vencería igual y
   el anunciante creería que se renovaba solo (R-03).

   El orden al activar es fijo: propietario (403) → renovable (404) →
   disponible (409) → condiciones de pago (409, `faltan`) → tarjeta. */
const SIN_TARJETA_PARA_RENOVAR = 'Para renovar automáticamente hace falta una tarjeta guardada. '
  + 'Se guarda la primera vez que paga con tarjeta.';

/* La tarjeta con la que se renovaría: la que pidió (un id validado
   contra su organización), la que ya usa la suscripción si sigue activa,
   o la única tarjeta activa de la organización. `{ tarjeta }` o `{ error }`. */
function tarjetaParaRenovar(c, s, idOrg) {
  if (c.metodoPago !== undefined && c.metodoPago !== null && c.metodoPago !== '') {
    const m = typeof c.metodoPago === 'string' ? db.metodoPagoDe(c.metodoPago, idOrg) : null;
    if (!m || m.activo !== 1) return { error: { codigo: 400, texto: 'Esa tarjeta no es suya o no existe.' } };
    return { tarjeta: m };
  }
  const actual = s.metodo_pago_id ? db.metodoPagoDe(s.metodo_pago_id, idOrg) : null;
  if (actual && actual.activo === 1) return { tarjeta: actual };
  const activas = db.metodosPagoDe(idOrg).filter((t) => t.activo);
  if (activas.length === 1) return { tarjeta: db.metodoPagoDe(activas[0].id, idOrg) };
  if (activas.length > 1) {
    return { error: { codigo: 409, texto: 'Tiene varias tarjetas guardadas: elija con cuál renovar.' } };
  }
  return { error: { codigo: 409, texto: SIN_TARJETA_PARA_RENOVAR } };
}

const cambiarRenovacionAutomatica = conSesion(async (req, res, ctx, idSusc) => {
  const org = ctx.organizacion;
  if (!org || org.rol !== 'propietario') {
    return fallo(res, 403, 'Solo el propietario de la cuenta puede cambiar la renovación automática');
  }
  const c = await leerCuerpo(req);
  const activar = c.activar === true;

  const s = db.suscripcionRenovable(idSusc, org.id);
  if (!s) return fallo(res, 404, 'Esa membresía no es suya, no existe o no se renueva');

  if (!activar) {
    db.desactivarRenovacion(idSusc, org.id);
    return responder(res, 200, { renovacionAutomatica: false, membresia: db.suscripcionRenovable(idSusc, org.id) });
  }

  if (!renovacionAutomaticaDisponible()) {
    return fallo(res, 409, 'La renovación automática todavía no está disponible. Puede renovar a mano cuando quiera.');
  }
  if (exigirAceptacion(res, ctx.usuario.id, legales.PARA_PAGAR)) return undefined;

  const { tarjeta, error } = tarjetaParaRenovar(c, s, org.id);
  if (error) return fallo(res, error.codigo, error.texto);
  const guardada = db.activarRenovacionConTarjeta({
    idSusc, idOrg: org.id, idMetodo: tarjeta.id, texto: TEXTO_RENOVACION_AUTOMATICA, aceptada: new Date().toISOString(),
  });
  if (!guardada) return fallo(res, 409, SIN_TARJETA_PARA_RENOVAR);
  return responder(res, 200, {
    renovacionAutomatica: true,
    membresia: db.suscripcionRenovable(idSusc, org.id),
    tarjeta: { marca: tarjeta.marca, ultimos4: tarjeta.ultimos4 },
  });
});

/* ── Cobro con tarjeta: confirmar, ver el pago y las tarjetas guardadas ──
   Ninguna de estas rutas recibe datos de tarjeta: la captura el
   formulario del banco (un iframe de CardNet) y el servidor solo ve ids.
   Del cuerpo de confirmar se lee ÚNICAMENTE `metodoPago`, un id que se
   valida contra la organización de la sesión. Un pago o una tarjeta de
   otra organización responde 404, igual que uno inexistente. */

/* Confirmar, activar y borrar comparten un tope por organización
   (T-06-28): un comprador no necesita más de diez en diez minutos, y un
   guion que pruebe códigos de activación o ids sí. */
const topeDeTarjeta = (res, org) => {
  if (db.permitir(`pago:${org.id}`, 10, 10)) return true;
  fallo(res, 429, 'Ha hecho muchos intentos seguidos. Inténtelo en unos minutos.');
  return false;
};

const NO_APROBADO_DE = { publicacion: NO_APROBADO_PUBLICACION, renovacion: NO_APROBADO_RENOVACION };
const EN_PROCESO_DE = { publicacion: EN_PROCESO_PUBLICACION, renovacion: EN_PROCESO_RENOVACION };
const ACTIVACION_PENDIENTE = 'Su banco pide un código de activación para esta tarjeta. '
  + 'Escríbalo para continuar; todavía no se le cobró nada.';

const confirmarPagoConTarjeta = conSesion(async (req, res, ctx, idPago) => {
  const org = ctx.organizacion;
  if (!org) return fallo(res, 404, 'Ese pago no existe.');
  if (!topeDeTarjeta(res, org)) return undefined;
  const c = await leerCuerpo(req);
  const metodoPago = typeof c.metodoPago === 'string' && c.metodoPago ? c.metodoPago : undefined;

  let r;
  try {
    r = await pagos.confirmarConTarjeta(idPago, org.id, { metodoPago });
  } catch (e) {
    return e && [400, 404, 409, 502].includes(e.codigo) ? fallo(res, e.codigo, e.message) : falloInterno(res, e);
  }

  const pago = r.pago || db.pagoPorId(idPago);
  const intencion = intencionDePago(pago);
  const tipo = intencion.tipo;
  if (r.estado === 'aprobado') {
    /* Repetido sobre un pago ya aprobado, `confirmarConTarjeta` devuelve
       lo que tiene, sin comprobante: se lee el de la base y se responde
       200, sin cobrar ni emitir nada otra vez. */
    const nuevo = !!r.comprobante;
    const comprobante = r.comprobante || db.facturaDePago(pago.id);
    const idAnuncio = intencion.idAnuncio || pago.anuncio_id || null;
    return responder(res, nuevo ? 201 : 200, {
      pago: pagoPublico(pago),
      membresia: r.membresia || (pago.suscripcion_id ? db.suscripcion(pago.suscripcion_id, org.id) : null),
      ...(idAnuncio && (tipo === 'publicacion' || tipo === 'renovacion') ? { anuncio: db.anuncio(idAnuncio) } : {}),
      comprobante: comprobantePublico(comprobante) || null,
      sesion: sesionPublica(ctx.usuario.id),
    });
  }
  if (r.estado === 'rechazado') {
    return fallo(res, 402, r.motivo || pago.motivo || NO_APROBADO_DE[tipo] || NO_APROBADO, { pago: pagoPublico(pago) });
  }
  if (r.estado === 'activacion') {
    return fallo(res, 409, ACTIVACION_PENDIENTE, { activacion: true, metodoPago: r.metodoPago });
  }
  if (r.estado === 'pendiente') {
    return responder(res, 202, {
      pago: pagoPublico(pago),
      aviso: r.sinAplicar ? r.motivo : (EN_PROCESO_DE[tipo] || EN_PROCESO),
      ...(r.redireccion ? { redireccion: r.redireccion, origen: cardnet.origenCaptura() } : {}),
    });
  }
  return responder(res, 200, { pago: pagoPublico(pago), comprobante: null });
});

/* La notificación de CardNet: la primera red de seguridad del cobro (la
   segunda es `pagos.reconciliar`). Si el navegador se cierra antes de
   confirmar, este aviso completa el pago.

   - Apagado responde 404 «Ruta inexistente», igual que cualquier ruta que
     no existe, sin leer el cuerpo.
   - Se autentica ANTES de leer el cuerpo: `Authorization: Basic` con la
     llave privada. Se compara con `timingSafeEqual` sobre los SHA-256 de
     ambas cabeceras y nunca con `===` (filtra por tiempo qué prefijo
     acertó); el hash iguala longitudes, porque `timingSafeEqual` lanza si
     no coinciden. Sin detalle en el 401.
   - Nunca se cree el estado que diga el cuerpo: se vuelve a preguntar a
     CardNet por la compra y se resuelve con lo que conteste, por la misma
     `pagos.resolver` que el cobro y la conciliación (un solo comprobante
     por mucho que el aviso se repita).
   - Responde 200 solo al terminar. Si algo propio falla (consulta caída,
     base), 500: responder 200 sin haber terminado haría que CardNet no
     reintentara y el aviso se perdería.
   - Sin `db.permitir` a propósito: CardNet reintenta, y un
     estrangulamiento por IP convertiría un fallo pasajero en un pago
     perdido. Quien no tiene la llave se corta en la autenticación. */
const notificacionCardnet = async (req, res) => {
  if (!cardnet.activo()) return fallo(res, 404, 'Ruta inexistente');

  const hash = (t) => crypto.createHash('sha256').update(String(t || '')).digest();
  const esperada = cardnet.autorizacionEsperada();
  const recibida = req.headers && req.headers.authorization;
  if (!esperada || !crypto.timingSafeEqual(hash(recibida), hash(esperada))) {
    return fallo(res, 401, 'No autorizado');
  }

  const cuerpo = await leerCuerpo(req);
  db.anotarEventoPago({ procesador: 'cardnet', origen: 'notificacion', tipo: 'recibida', cuerpo: cardnet.limpiar(cuerpo) });
  const ignorar = (motivo) => {
    db.anotarEventoPago({ procesador: 'cardnet', origen: 'notificacion', tipo: 'ignorada', cuerpo: { motivo } });
    return responder(res, 200, { ok: true });
  };

  try {
    const idCompra = cardnet.compraDeNotificacion(cuerpo);
    if (!idCompra) return ignorar('no es una compra');

    const n = await cardnet.consultarCompra(idCompra);
    if (!n.ok) throw new Error(`CardNet no devolvió la compra ${idCompra} · ${n.fallo || n.estado}`);

    const pago = n.referencia ? db.pagoPorReferencia(n.referencia) : null;
    if (!pago) return ignorar('referencia desconocida');
    if (pago.procesador !== 'cardnet') return ignorar('el pago no es de CardNet');

    pagos.resolver(pago, { ...n, procesadorId: n.procesadorId || idCompra, origen: 'notificacion' });
    return responder(res, 200, { ok: true });
  } catch (e) {
    console.error('API notificación de CardNet', e);
    return fallo(res, 500, 'Error del servidor');
  }
};

/* El estado de un pago propio: lo que la pantalla consulta mientras el
   banco confirma. Sin la intención, que lleva los datos fiscales. */
const verPago = conSesion((req, res, ctx, idPago) => {
  const org = ctx.organizacion;
  const pago = org && db.pagoPorId(idPago);
  if (!pago || pago.organizacion_id !== org.id) return fallo(res, 404, 'Ese pago no existe.');
  return responder(res, 200, {
    id: pago.id,
    estado: pago.estado,
    total: pago.total,
    referencia: pago.referencia,
    procesador: pago.procesador,
    motivo: pago.motivo || null,
    comprobante: comprobantePublico(db.facturaDePago(pago.id)) || null,
  });
});

const misMetodosPago = conSesion((req, res, ctx) => {
  if (!ctx.organizacion) return responder(res, 200, { tarjetas: [] });
  return responder(res, 200, { tarjetas: db.metodosPagoDe(ctx.organizacion.id) });
});

const activarMetodoPagoRuta = conSesion(async (req, res, ctx, idMetodo) => {
  const org = ctx.organizacion;
  if (!org) return fallo(res, 404, 'Esa tarjeta no existe.');
  if (!topeDeTarjeta(res, org)) return undefined;
  const c = await leerCuerpo(req);
  try {
    const r = await pagos.activarTarjeta(idMetodo, org.id, c.codigo);
    return responder(res, 200, { metodo: r.metodo });
  } catch (e) {
    return e && [400, 404, 409].includes(e.codigo) ? fallo(res, e.codigo, e.message) : falloInterno(res, e);
  }
});

/* Borrar una tarjeta guardada: se borra en CardNet Y aquí, pero un fallo
   del banco no la deja en pie. Quien pide borrar su tarjeta tiene que
   verla desaparecer; lo que quede en el banco lo verá la conciliación.
   El fallo va al registro ya limpio, sin token. Las renovaciones
   automáticas que la usaban se apagan (db.borrarMetodoPago). */
const borrarMetodoPagoRuta = conSesion(async (req, res, ctx, idMetodo) => {
  const org = ctx.organizacion;
  const m = org && db.metodoPagoDe(idMetodo, org.id);
  if (!m) return fallo(res, 404, 'Esa tarjeta no existe.');
  if (!topeDeTarjeta(res, org)) return undefined;
  try {
    const r = await cardnet.borrarPerfil({ clienteId: m.procesador_cliente_id, perfilId: m.procesador_perfil_id });
    if (!r.ok) console.error(`pagos: CardNet no borró el perfil de la tarjeta ${m.id} · ${JSON.stringify(cardnet.limpiar(r))}`);
  } catch (e) {
    console.error(`pagos: CardNet no borró el perfil de la tarjeta ${m.id} · ${e.message}`);
  }
  db.borrarMetodoPago(idMetodo, org.id);
  return responder(res, 200, { ok: true, tarjetas: db.metodosPagoDe(org.id) });
});

/* Los contactos atribuibles de la organización: qué anuncio y cuándo
   (MET-03). Solo los suyos, siempre: la organización sale de la sesión
   y nunca de la petición. Lo que llega por la consulta se valida antes
   de tocar la base: un canal fuera de la lista o un id raro no filtran
   nada, se descartan. */
const CANALES_CONTACTO = ['whatsapp', 'telefono'];

const misContactos = conSesion((req, res, ctx, consulta) => {
  if (!ctx.organizacion) return responder(res, 200, { contactos: [] });
  const q = consulta || new URLSearchParams();
  const canal = CANALES_CONTACTO.includes(q.get('canal')) ? q.get('canal') : null;
  const anuncio = /^[\w-]{1,64}$/.test(q.get('anuncio') || '') ? q.get('anuncio') : null;
  const limite = Number(q.get('limite')) || 100;

  return responder(res, 200, {
    contactos: db.contactosDeOrganizacion(ctx.organizacion.id, { anuncio, canal, limite }),
  });
});

const cambiarEstado = conSesion(async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const permitidos = ['activo', 'pausado', 'vendido', 'retirado'];
  if (!permitidos.includes(c.estado)) return fallo(res, 400, 'Estado inválido');

  /* T-05.2-08: un borrador no se activa por esta puerta. Va aquí, no
     solo en `db.cambiarEstadoAnuncio` (que solo vigila la capacidad):
     sin esta guarda, un PATCH { estado: 'activo' } publicaría gratis un
     borrador, con independencia de si el PR #33 ya exige cupo al
     reactivar. */
  const previo = db.anuncio(idAnuncio);
  if (previo && previo.organizacion_id === ctx.organizacion.id && previo.estado === 'borrador') {
    return fallo(res, 409, 'Este anuncio todavía es un borrador: se publica al confirmarse su pago.');
  }

  const r = db.cambiarEstadoAnuncio(idAnuncio, ctx.organizacion.id, c.estado);
  // Sin esta rama, el vencido que se niega a reactivar caía en el 404
  // de abajo y el panel decía «no es suyo» de un anuncio que sí lo es.
  if (r.vencido) {
    return fallo(res, 409, 'Este anuncio venció: renuévelo para volver a publicarlo.');
  }
  if (r.sinCupo) {
    return fallo(res, 409, 'Esa capacidad ya la ocupa otro equipo. Retire o marque vendido uno de los publicados, '
      + 'o agregue publicaciones activas a su plan, y vuelva a intentarlo.');
  }
  if (!r.changes) return fallo(res, 404, 'Ese anuncio no es suyo o no existe');

  const respuesta = { ok: true, estado: c.estado };
  // MOD-07: para que el panel diga «con la capacidad disponible de su
  // plan» solo cuando de verdad le queda sitio en alguna membresía viva.
  if (c.estado === 'vendido') {
    respuesta.capacidadLibre = !!db.suscripcionConHueco(ctx.organizacion.id);
  }
  return responder(res, 200, respuesta);
});

/* Eliminar un anuncio propio. Libera su cupo, que vuelve a estar
   disponible sin pagar de nuevo. */
const eliminarAnuncio = conSesion((req, res, ctx, idAnuncio) => {
  /* Un borrador con un pago en espera no se elimina: quien lo pagó
     debe poder recuperarlo o pedir que se anule por el canal de
     soporte (correo, nunca teléfono). */
  const previo = db.anuncio(idAnuncio);
  if (previo && previo.organizacion_id === ctx.organizacion.id && previo.estado === 'borrador') {
    const pendiente = db.pagoPendienteDeAnuncio(idAnuncio);
    if (pendiente) {
      return fallo(res, 409, 'Este borrador tiene un pago en espera. Si ya no lo quiere, escríbanos a '
        + `${correo.BUZONES.facturacion} con la referencia ${pendiente.referencia} para anularlo.`);
    }
  }

  const rutas = db.borrarAnuncio(idAnuncio, ctx.organizacion.id);
  if (rutas === null) return fallo(res, 404, 'Ese anuncio no es suyo o no existe');

  /* Los archivos se borran DESPUÉS de que la fila se haya ido. Si se
     hiciera antes y la transacción fallara, el anuncio se quedaría
     publicado apuntando a fotos que ya no están. `borrar` no lanza si
     el archivo falta.

     Los videos pesan doce veces más que una foto: dejárselos olvidados
     en disco al borrar un anuncio llenaría el VPS sin que nadie lo
     relacionara con nada. */
  rutas.fotos.forEach((r) => { try { fotos.borrar(r); } catch (_) { /* ya no estaba */ } });
  rutas.videos.forEach((r) => { try { videos.borrar(r); } catch (_) { /* ya no estaba */ } });
  rutas.documentos.forEach((r) => { try { documentos.borrar(r); } catch (_) { /* ya no estaba */ } });

  return responder(res, 200, {
    ok: true,
    membresias: db.suscripcionesDe(ctx.organizacion.id),
  });
});

/* ── Documentos adjuntos a anuncios (FICHA-01) ─────────── */

const ESTADO_DOCUMENTO = {
  'no-existe': [404, 'Ese anuncio no es suyo o no existe.'],
  tipo: [415, 'Solo se admiten documentos PDF e imágenes JPG, PNG o WebP.'],
  vacio: [400, 'El archivo está vacío.'],
  'tope-archivo': [413, `El archivo pasa de ${db.TOPES_DOCUMENTOS.bytesPorArchivo / 1024 / 1024} MB.`],
  'tope-cantidad': [409, `Cada anuncio admite hasta ${db.TOPES_DOCUMENTOS.porAnuncio} documentos.`],
  'tope-anuncio': [409, `Los documentos del anuncio pasan de ${db.TOPES_DOCUMENTOS.bytesPorAnuncio / 1024 / 1024} MB.`],
  'tope-organizacion': [409, `Su cuenta llegó al tope de documentos adjuntos (${db.TOPES_DOCUMENTOS.bytesPorOrganizacion / 1024 / 1024} MB). Quite alguno que ya no use.`],
  'tope-total': [507, `No queda espacio para documentos (tope de ${db.TOPES_DOCUMENTOS.bytesTotal / 1024 / 1024} MB).`],
};

function falloDocumento(res, motivo) {
  const [codigo, mensaje] = ESTADO_DOCUMENTO[motivo] || [500, 'Error del servidor'];
  return responder(res, codigo, { error: mensaje, motivo });
}

function bytesDeDocumento(dataUrl) {
  const texto = String(dataUrl || '');
  const marca = ';base64,';
  const corte = texto.indexOf(marca);
  if (!texto.startsWith('data:') || corte < 0) return Buffer.alloc(0);
  return Buffer.from(texto.slice(corte + marca.length), 'base64');
}

const subirDocumento = conSesion(async (req, res, ctx, idAnuncio) => {
  if (!db.permitir(`documentos:${ctx.usuario.id}`, 20, 60)) {
    return fallo(res, 429, 'Ha subido demasiados documentos. Espere un rato.');
  }
  const cuerpo = await leerCuerpo(req);
  const buffer = bytesDeDocumento(cuerpo.archivo);
  const firma = documentos.tipoDe(buffer);
  const motivo = db.motivoSinDocumento({
    idAnuncio, idOrg: ctx.organizacion.id,
    /* La base comprueba el tipo antes del tamaño. Para un cuerpo vacío
       se usa un tipo permitido y así devuelve el motivo preciso «vacío». */
    tipo: firma ? firma.mime : (buffer.length ? null : 'application/pdf'), bytes: buffer.length,
  });
  if (motivo) return falloDocumento(res, motivo);

  const guardado = documentos.guardar(buffer);
  let resultado;
  try {
    resultado = db.agregarDocumento({
      idAnuncio, idOrg: ctx.organizacion.id, idUsuario: ctx.usuario.id,
      nombre: cuerpo.nombre, tipo: guardado.tipo, bytes: guardado.bytes, ruta: guardado.ruta,
    });
  } catch (error) {
    documentos.borrar(guardado.ruta);
    throw error;
  }
  if (resultado.error) {
    documentos.borrar(guardado.ruta);
    return falloDocumento(res, resultado.error);
  }
  return responder(res, 201, { documento: resultado.documento });
});

function listarDocumentos(req, res, ctx, idAnuncio) {
  const idOrg = !!ctx && ctx.organizacion ? ctx.organizacion.id : null;
  const lista = db.documentosDe(idAnuncio, idOrg);
  if (lista === null) return fallo(res, 404, 'Ese anuncio no existe.');
  return responder(res, 200, { documentos: lista, topes: db.TOPES_DOCUMENTOS });
}

function nombreParaCabecera(nombre) {
  return encodeURIComponent(nombre).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function descargarDocumento(req, res, ctx, idAnuncio, idDocumento) {
  const idOrg = !!ctx && ctx.organizacion ? ctx.organizacion.id : null;
  const documento = db.documentoParaDescargar(idAnuncio, idDocumento, idOrg);
  const archivo = documento && documentos.archivoDe(documento.ruta);
  if (!documento || !archivo) return fallo(res, 404, 'Ese documento no existe.');
  res.writeHead(200, {
    'Content-Type': documento.tipo,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename*=UTF-8''${nombreParaCabecera(documento.nombre)}`,
    'Cache-Control': 'private, max-age=300',
  });
  return res.end(fs.readFileSync(archivo));
}

const eliminarDocumento = conSesion((req, res, ctx, idAnuncio, idDocumento) => {
  const ruta = db.borrarDocumento(idAnuncio, idDocumento, ctx.organizacion.id);
  if (ruta === null) return fallo(res, 404, 'Ese documento no existe.');
  documentos.borrar(ruta);
  return responder(res, 200, { ok: true });
});

/* Motor y transmisión de un anuncio ya publicado.

   Existe porque el asistente los preguntaba y no los mandaba: hay
   anuncios de camión publicados con el hueco en blanco. Obligar a
   republicarlos costaría sus visitas y su antigüedad por un fallo que
   no cometió el anunciante.

   Se valida igual que al publicar y contra las mismas listas: en un
   equipo que no lleva tren motriz no se acepta, y una marca inventada
   tampoco. */
const editarTrenMotriz = conSesion(async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const a = db.anuncio(idAnuncio);
  if (!a || a.organizacion_id !== ctx.organizacion.id) {
    return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  }
  if (!taxonomia.pideTrenMotriz(String(a.subcategoria))) {
    return fallo(res, 400, 'Este tipo de equipo no lleva motor ni transmisión declarados');
  }

  const motor = taxonomia.MOTORES[String(c.motorMarca || '')];
  const trans = taxonomia.TRANSMISIONES[String(c.transmisionMarca || '')];
  if (c.motorMarca && !motor) return fallo(res, 400, 'Marca de motor no reconocida');
  if (c.transmisionMarca && !trans) return fallo(res, 400, 'Marca de transmisión no reconocida');

  if (c.motorModelo && motor && motor.modelos.length && !motor.modelos.includes(String(c.motorModelo))) {
    return fallo(res, 400, 'Ese modelo de motor no es de esa marca');
  }
  if (c.transmisionModelo && trans && trans.modelos.length
    && !trans.modelos.includes(String(c.transmisionModelo))) {
    return fallo(res, 400, 'Ese modelo de transmisión no es de esa marca');
  }

  db.guardarTrenMotriz(idAnuncio, ctx.organizacion.id, {
    motorMarca: motor ? String(c.motorMarca) : null,
    motorModelo: motor ? texto(c.motorModelo, 60) : null,
    transmisionMarca: trans ? String(c.transmisionMarca) : null,
    transmisionModelo: trans ? texto(c.transmisionModelo, 60) : null,
  });

  return responder(res, 200, { anuncio: db.anuncio(idAnuncio) });
});

/* En el país o bajo pedido, cambiado desde el panel por el dueño del
   anuncio. A cualquier otro se le responde 404, igual que en el tren
   motriz: no se confirma que el anuncio exista. */
const editarDisponibilidad = conSesion(async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const a = db.anuncio(idAnuncio);
  if (!a || !ctx.organizacion || a.organizacion_id !== ctx.organizacion.id) {
    return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  }
  if (!db.DISPONIBILIDADES.includes(c.disponibilidad)) {
    return fallo(res, 400, 'Indique si el equipo está en el país o es bajo pedido');
  }
  db.guardarDisponibilidad(idAnuncio, ctx.organizacion.id, c.disponibilidad);
  return responder(res, 200, { anuncio: { id: idAnuncio, disponibilidad: c.disponibilidad } });
});

/* Escribir al vendedor desde la ficha (2026-12). Sin sesión, con tope
   por conexión y la misma trampa que las solicitudes. El correo del
   comprador es obligatorio: es por donde el anunciante le contesta. */
const enviarMensajeAlVendedor = async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  if (!db.permitir(`mensaje:${claveDeOrigen(req)}`, 6, 60)) {
    return fallo(res, 429, 'Demasiados mensajes desde esta conexión. Inténtelo más tarde.');
  }
  const a = db.anuncio(idAnuncio);
  if (!a || a.estado !== 'activo') return fallo(res, 404, 'Ese anuncio no existe');
  const respuesta = { mensaje: 'Mensaje enviado. El vendedor le responderá a su correo.' };
  if (texto(c.sitio_web) || (typeof c.ms_formulario === 'number' && c.ms_formulario < 3000)) {
    console.log('mensajes: descartado por trampa');
    return responder(res, 201, respuesta);
  }
  const nombre = texto(c.nombre, 120);
  if (!nombre || nombre.length < 3) return fallo(res, 400, 'Escriba su nombre');
  const correoComprador = texto(c.correo, 160);
  if (!correoValido(correoComprador)) return fallo(res, 400, 'Escriba un correo válido: el vendedor le responde ahí');
  const telefono = String(c.telefono || '').replace(/\D/g, '');
  if (telefono && telefono.length !== 10) return fallo(res, 400, 'Indique un teléfono de 10 dígitos o déjelo vacío');
  const mensaje = texto(c.mensaje, 2000);
  if (!mensaje || mensaje.length < 10) return fallo(res, 400, 'Escriba su pregunta (al menos 10 caracteres)');
  const dueno = db.propietarioDe(a.organizacion_id);
  if (!dueno || !dueno.correo) return fallo(res, 404, 'Ese anuncio no existe');
  const titulo = [a.anio, taxonomia.nombreMarca(a.marca), a.modelo].filter(Boolean).join(' ');
  sinEsperar(`mensaje al vendedor de ${idAnuncio}`, () => correo.enviarMensajeAnunciante({
    para: dueno.correo,
    nombreDueno: dueno.nombre,
    anuncio: { id: a.id, titulo, codigo: String(a.id).slice(0, 8).toUpperCase() },
    de: { nombre, correo: correoComprador, telefono: telefono || null },
    mensaje,
  }));
  return responder(res, 201, respuesta);
};

/* Editar un anuncio publicado o pausado: solo los campos de
   `db.CAMPOS_EDITABLES`, validados con la misma función que al publicar
   para que no haya dos criterios de qué es un precio válido. */
const editarDatosAnuncio = conSesion(async (req, res, ctx, idAnuncio) => {
  const c = await leerCuerpo(req);
  const a = db.anuncio(idAnuncio);
  if (!a || !ctx.organizacion || a.organizacion_id !== ctx.organizacion.id) {
    return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  }
  if (!['activo', 'pausado'].includes(a.estado)) {
    return fallo(res, 409, 'Solo se editan los anuncios publicados o pausados.');
  }
  const soloEditables = Object.fromEntries(Object.keys(db.CAMPOS_EDITABLES)
    .filter((k) => Object.hasOwn(c, k)).map((k) => [k, c[k]]));
  if (!Object.keys(soloEditables).length) return fallo(res, 400, 'No hay nada que cambiar');
  // El precio no se puede dejar vacío en un anuncio publicado.
  if (Object.hasOwn(soloEditables, 'precio') && String(soloEditables.precio ?? '').trim() === '') {
    return fallo(res, 400, 'El precio debe estar entre 1 y 10,000,000,000');
  }
  const v = validarCamposAnuncio(soloEditables, { fotos_maximas: 0, videos_maximos: 0 }, { completo: false, actual: a });
  if (v.error) return fallo(res, 400, v.error);
  const datos = Object.fromEntries(Object.keys(db.CAMPOS_EDITABLES)
    .filter((k) => Object.hasOwn(v.datos, k)).map((k) => [k, v.datos[k]]));
  if (!db.editarAnuncio(idAnuncio, ctx.organizacion.id, datos)) return fallo(res, 404, 'Ese anuncio no es suyo o no existe');
  return responder(res, 200, { anuncio: db.anuncio(idAnuncio) });
});

/* Catálogo. Busca, filtra, ordena y pagina en el servidor: el
   navegador ya no recibe el inventario entero para cribarlo, que era
   lo que iba a romperse al llegar a los miles de anuncios. */
function catalogo(req, res, ctx, consulta) {
  db.caducarAnuncios();
  const q = consulta || new URLSearchParams();
  const v = (clave) => q.get(clave) || undefined;

  /* `?ids=a,b,c`: los guardados del comprador, que viven en su
     navegador. Se validan uno a uno, sin repetidos y con tope: la lista
     llega de fuera y un id raro no debe llegar nunca a la consulta. Si se
     pidió por ids y no queda ninguno válido, la respuesta es vacía; caer
     al catálogo entero enseñaría como «guardados» equipos que nadie
     guardó. */
  let ids;
  if (q.has('ids')) {
    ids = [...new Set(String(q.get('ids')).split(','))]
      .filter((x) => PATRON_ID_GUARDADO.test(x))
      .slice(0, MAXIMO_IDS);
    if (!ids.length) {
      return responder(res, 200, { anuncios: [], total: 0, pagina: 1, paginas: 1, porPagina: MAXIMO_IDS });
    }
  }

  const resultado = db.buscarAnuncios({
    q: texto(v('q'), 80),
    categoria: v('categoria'),
    subcategoria: v('subcategoria'),
    marca: v('marca'),
    provincia: v('provincia'),
    condicion: v('condicion'),
    disponibilidad: v('disponibilidad'),
    precioMin: v('precioMin'),
    precioMax: v('precioMax'),
    anioMin: v('anioMin'),
    anioMax: v('anioMax'),
    horasMax: v('horasMax'),
    soloDestacados: v('destacados') === '1',
    // Solo el valor exacto '1' activa: es lo que manda la casilla.
    permuta: v('permuta') === '1',
    itbis: v('itbis') === '1',
    vendedor: v('vendedor'),
    conVideo: v('video') === '1',
    orden: v('orden'),
    pagina: ids ? 1 : v('pagina'),
    porPagina: ids ? MAXIMO_IDS : v('porPagina'),
    ids,
  });

  return responder(res, 200, resultado);
}

/* Cuántos guardados se piden de una vez. Coincide con el máximo de
   página del catálogo (POR_PAGINA_MAX en db.js): más ids que eso se
   cortarían en silencio en la segunda página. */
const MAXIMO_IDS = 60;
const PATRON_ID_GUARDADO = /^[\w-]{1,64}$/;

/* Cifras públicas de la portada. Salen de la base en cada petición:
   ninguna cuenta del sitio está escrita a mano. */
const estadisticas = (req, res) => {
  db.caducarAnuncios();
  return responder(res, 200, db.estadisticas());
};

/* Campos que solo le importan al dueño. `precio_minimo` es el serio:
   el esquema lo marca como privado porque es el suelo por debajo del
   cual el vendedor no piensa bajar, y la ficha lo estaba entregando a
   cualquiera que abriera la consola del navegador. En una plataforma
   cuya modalidad de ofertas existe para negociar, publicarlo deja a
   todos los anunciantes sin posición. Los otros cuatro no filtran
   nada grave, pero tampoco pintan nada en una ficha pública. */
const PRIVADOS_DEL_ANUNCIO = ['precio_minimo', 'usuario_id', 'suscripcion_id',
  'aviso_por_vencer', 'aviso_vencido',
  /* El número de serie. publicar.html le promete al vendedor que solo lo
     ve el personal, y esta ruta lo entregaba a cualquiera (la consulta
     es un SELECT a.*). Es además el dato con el que se «legalizan»
     papeles de una máquina ajena. Con él se van los datos de su
     revisión: la nota de lo que no cuadró es para el vendedor, y quién
     la revisó, para la consola. Al público le llega `serie_cotejada`. */
  'serie', 'serie_revision', 'serie_revisada', 'serie_revisada_por', 'serie_nota'];

function verAnuncio(req, res, ctx, idAnuncio) {
  const a = db.anuncio(idAnuncio);
  if (!a) return fallo(res, 404, 'Ese anuncio no existe');
  a.especificaciones = a.especificaciones ? JSON.parse(a.especificaciones) : null;
  a.implementos_lista = a.implementos_lista ? JSON.parse(a.implementos_lista) : [];
  // Antes de borrar los privados: es lo único de la revisión que es público.
  a.serie_cotejada = a.serie_revision === 'conforme';
  /* Quién de dentro revisó la serie no sale ni hacia el dueño: es el
     mismo criterio que la página editada en su nombre (el dealer sabe
     que el personal actuó, el nombre del empleado está en la bitácora).
     Su panel no lo usa. */
  delete a.serie_revisada_por;
  /* `ctx` es null cuando no hay sesión, que es el caso normal aquí:
     esta ruta la llama cualquier visitante del catálogo. */
  const esSuyo = !!ctx && !!ctx.organizacion && a.organizacion_id === ctx.organizacion.id;
  /* T-05.2-06, hallazgo 4 de la auditoría §1.8 (D-14): un borrador no
     existe para quien no es su dueño. Mismo texto que un id inexistente,
     para no confirmar que hay algo ahí. */
  const esAdmin = !!ctx && !!ctx.usuario && ctx.usuario.esAdmin;
  /* El vendido se sigue viendo, con su franja, hasta que vence su plazo
     (mismo criterio que el catálogo, `filtrosCatalogo` en db.js). */
  const vendidoVigente = a.estado === 'vendido' && !!a.vence && a.vence > db.ahora();
  if (a.estado !== 'activo' && !vendidoVigente && !esSuyo && !esAdmin) return fallo(res, 404, 'Ese anuncio no existe');
  if (!esSuyo) {
    PRIVADOS_DEL_ANUNCIO.forEach((campo) => { delete a[campo]; });
    /* CONF-03: a quien no es el dueño, solo los teléfonos verificados.
       El filtro va aquí y no solo en el navegador: esconderlo con
       JavaScript deja el número a la vista de cualquiera que abra la
       respuesta en la consola, que es justo quien copia anuncios. */
    // Vendido: ya no hay nada que vender, así que tampoco teléfonos.
    a.telefonos = (a.estado === 'vendido' ? [] : (a.telefonos || []))
      .filter((t) => t.verificado)
      .map((t) => ({ numero: t.numero, tipo: t.tipo, nota: t.nota, verificado: true, via: t.via }));
  }
  return responder(res, 200, { anuncio: a });
}

/* ── Contactos verificados (fase 9, CONF-03) ────────────────
 *
 * Un teléfono no sale en ningún anuncio hasta que la organización lo
 * verifica. Dos vías con las mismas dos rutas:
 *
 *   · correo — el código va al correo de la cuenta con sesión, que ya
 *     está verificado (sin eso no se entra). Es la vía de hoy.
 *   · sms    — el código va al propio teléfono. Solo si el interruptor
 *     MERCA_SMS está encendido; hasta que se paguen los créditos de
 *     Brevo, la API la rechaza con un mensaje que manda al correo.
 *
 * Encender el SMS no toca estas rutas: correo.smsActivo() lo decide en
 * cada petición. */

const ocultarCorreo = (c) => String(c || '').replace(/^(.)[^@]*(@.*)$/, '$1•••$2');
const ocultarNumero = (n) => `(${n.slice(0, 3)}) •••-${n.slice(6)}`;

const listarContactos = conSesion((req, res, ctx) => {
  if (!ctx.organizacion) return fallo(res, 403, 'Su cuenta no tiene una organización');
  return responder(res, 200, {
    contactos: db.contactosDe(ctx.organizacion.id),
    sms: correo.smsActivo(),
  });
});

const pedirCodigoContacto = conSesion(async (req, res, ctx) => {
  if (!ctx.organizacion) return fallo(res, 403, 'Su cuenta no tiene una organización');
  const c = await leerCuerpo(req);
  const numero = db.normalizarNumero(c.numero);
  if (!numero) return fallo(res, 400, 'Indique un teléfono de 10 dígitos');
  const via = c.via === 'sms' ? 'sms' : 'correo';

  if (via === 'sms' && !correo.smsActivo()) {
    return fallo(res, 400, 'La verificación por SMS todavía no está disponible. Verifique el número por correo.');
  }

  /* Topes por número dentro de la organización, por organización
     (cada SMS cuesta créditos) y por conexión. */
  const idOrg = ctx.organizacion.id;
  if (!db.permitir(`contacto-codigo:${idOrg}:${numero}`, 5, 60)
    || !db.permitir(`contacto-org:${idOrg}`, 20, 60)
    || !db.permitir(`contacto-ip:${claveDeOrigen(req)}`, 30, 60)) {
    return fallo(res, 429, 'Ha pedido demasiados códigos. Espere una hora y vuelva a intentarlo.');
  }

  /* Y el SMS, además, por número y SIN mirar la organización. Los topes
     de arriba son por cuenta: quien quisiera acosar un teléfono ajeno
     con mensajes solo tenía que abrir varias cuentas, cinco SMS cada
     una. Este tope es del teléfono, venga de donde venga, y también
     acota los intentos de adivinar un código ajeno por SMS: cinco
     códigos a la hora, cinco intentos cada uno, entre todas las cuentas. */
  if (via === 'sms' && !db.permitir(`contacto-sms:${numero}`, 5, 60)) {
    return fallo(res, 429, 'Ese número ya recibió varios SMS en la última hora. Espere y vuelva a intentarlo.');
  }

  /* Todo SMS gasta los mismos créditos (D-10). Este aceptaba cualquier
     número de 10 dígitos del plan norteamericano, así que el tope diario
     global no habría sido verdad: ahora solo 809/829/849 y cuenta contra
     el tope de la plataforma. La rama de correo no cambia: los anuncios
     pueden llevar teléfonos de otra área verificados por correo. */
  if (via === 'sms') {
    if (!db.celularRd(numero)) {
      return fallo(res, 400, 'Solo podemos enviar SMS a celulares dominicanos (809, 829 o 849). Verifique este número por correo.');
    }
    if (!cupoGlobalSms()) return fallo(res, 429, MENSAJE_TOPE_DIA);
  }

  const r = db.pedirCodigoContacto({ idOrg, numero, via });
  if (r.yaVerificado) return responder(res, 200, { yaVerificado: true, via: r.via, numero });

  let envio;
  if (via === 'sms') {
    envio = await correo.enviarSms({
      numero,
      texto: correo.textoSmsContacto({ codigo: r.codigo, minutos: r.minutos }),
    });
  } else {
    envio = await correo.enviarCodigoContacto({
      para: ctx.usuario.correo,
      nombre: ctx.usuario.nombre,
      numero,
      codigo: r.codigo,
      minutos: r.minutos,
    });
  }
  if (!envio || !envio.entregado) {
    return fallo(res, 502, via === 'sms'
      ? 'No se pudo enviar el SMS. Pruebe a verificar el número por correo.'
      : 'No se pudo enviar el correo. Inténtelo de nuevo en unos minutos.');
  }

  return responder(res, 200, {
    enviado: true,
    via,
    numero,
    destino: via === 'sms' ? ocultarNumero(numero) : ocultarCorreo(ctx.usuario.correo),
    minutos: r.minutos,
  });
});

const confirmarContacto = conSesion(async (req, res, ctx) => {
  if (!ctx.organizacion) return fallo(res, 403, 'Su cuenta no tiene una organización');
  const c = await leerCuerpo(req);
  if (!db.permitir(`contacto-confirmar:${claveDeOrigen(req)}`, 20, 15)) {
    return fallo(res, 429, 'Demasiados intentos. Espere unos minutos.');
  }

  const r = db.confirmarCodigoContacto({
    idOrg: ctx.organizacion.id,
    numero: c.numero,
    codigo: c.codigo,
    idUsuario: ctx.usuario.id,
  });
  if (!r.ok) {
    const mensajes = {
      inexistente: 'No hay ningún código pendiente para ese número. Solicite uno nuevo.',
      vencido: 'El código venció. Solicite uno nuevo.',
      agotado: 'Demasiados intentos con ese código. Solicite uno nuevo.',
      usado: 'Ese código ya se utilizó.',
      incorrecto: r.restantes > 0
        ? `Código incorrecto. Le quedan ${r.restantes} ${r.restantes === 1 ? 'intento' : 'intentos'}.`
        : 'Código incorrecto. Solicite uno nuevo.',
    };
    return fallo(res, 400, mensajes[r.motivo] || 'Código incorrecto');
  }

  const contacto = db.contactosDe(ctx.organizacion.id).find((x) => x.numero === r.numero) || null;
  return responder(res, 200, { contacto });
});

/* Registro de una interacción. Va sin sesión a propósito: lo llama
   cualquier visitante del catálogo. */
async function evento(req, res, ctx) {
  const c = await leerCuerpo(req);

  /* Con origen() y no con socket.remoteAddress: detrás del proxy ese
     valor es siempre 127.0.0.1, así que la huella del visitante
     colapsaba y cincuenta personas distintas contaban como una. */
  const ip = origen(req);
  if (!db.permitir(`evento:${claveDeOrigen(req)}`, LIMITES.eventos.tope, LIMITES.eventos.minutos)) {
    return fallo(res, 429, 'Demasiadas peticiones desde esta conexión');
  }

  const agente = req.headers['user-agent'] || '';
  const tipo = String(c.tipo || '');
  const idAnuncio = String(c.anuncio || '');
  const resultado = db.anotarEvento(idAnuncio, tipo, db.huella(ip, agente));
  if (resultado === 'invalido') return fallo(res, 400, 'Evento no reconocido');

  /* Un contacto es la señal de que el anuncio funciona, y la razón
     principal por la que alguien renueva. Solo avisa el primero de
     cada persona y día: 'repetido' llega en cuanto alguien vuelve a
     pulsar, y sin esa distinción trescientas pulsaciones eran
     trescientos correos y la cuota del proveedor agotada.

     Las vistas no avisan; serían decenas de correos diarios. */
  /* Auditoría 2026-10 (SEG-PERMISOS-01): la huella es IP + navegador, así
     que cambiar el User-Agent en cada petición contaba como persona nueva
     y, sin sesión, un guion mandaba un correo por evento al anunciante
     (cientos por hora desde una IP) hasta agotar la cuota de Brevo, y con
     ella los códigos y comprobantes de todo el sitio. El contacto se sigue
     contando igual; el CORREO, como mucho uno por origen (/64 en IPv6) y
     anuncio al día, y diez por anuncio al día. */
  const avisar = resultado === 'contado' && (tipo === 'telefono' || tipo === 'whatsapp')
    && db.permitir(`aviso-contacto:${idAnuncio}:${claveDeOrigen(req)}`, 1, 1440)
    && db.permitir(`aviso-contacto:${idAnuncio}`, 10, 1440);
  if (avisar) {
    const dueno = db.duenoDeAnuncio(idAnuncio);
    if (dueno) {
      correo.enviarContactoRecibido({
        para: dueno.correo,
        nombre: dueno.nombre,
        equipo: `${dueno.anio} ${dueno.marca} ${dueno.modelo}`,
        idAnuncio,
        via: tipo,
      });
    }
  }

  /* Repetido no es un error: la visita es legítima y el evento se
     guardó. Responder 400 llenaba la consola del navegador de
     errores rojos en cada recarga de una ficha. */
  return responder(res, 202, { ok: true, contado: resultado === 'contado' });
}

/* ── Enrutador ──────────────────────────────────────────── */

/* Escrituras de administrador que NO son en nombre de otra organización
   y por eso no van a la bitácora. Cada una lleva su porqué: la guarda de
   tools/probar-bitacora.js exige que toda ruta de escritura bajo
   /api/admin/ esté aquí o pase por conAdminEnNombreDe, nunca las dos.
   Añadir una escritura de admin sin decidir dónde va rompe la barrera. */
const ESCRITURAS_ADMIN_PROPIAS = new Set([
  editarPortada,          // la portada es de la plataforma
  crearPublicidad,        // los espacios de publicidad son de la plataforma
  editarPublicidad,       // ídem
  eliminarPublicidad,     // ídem
  crearFlota,             // la flota propia es de MercaMaquinarias
  editarFlota,            // ídem
  eliminarFlota,          // ídem
  cargarSecuencia,        // las secuencias NCF son de la plataforma ante la DGII
  reenviarFactura,        // reenviar un comprobante no cambia datos de nadie
  /* La nota de crédito la emite la plataforma sobre su propio documento
     fiscal, y meterla en enNombreDe exige anidar la transacción de NCF
     de tools/facturas.js. Pregunta abierta para Victor (D-01 de 04-01). */
  anularFactura,
  marcarSolicitudServicio, // la manda un visitante, no una organización; guarda atendida_por
  editarTasaCambio,       // la tasa de referencia del catálogo es de la plataforma
  rechazarRecuperacion,   // la manda un visitante, no una organización; guarda resuelta_por
]);

const verSalud = (req, res) => {
  try {
    db.abrir().prepare('SELECT 1').get();
    return responder(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
  } catch (e) {
    console.error('salud: base no disponible', e);
    return responder(res, 503, { ok: false }, { 'Cache-Control': 'no-store' });
  }
};

const RUTAS = [
  ['GET',  /^\/api\/salud$/,              verSalud],
  ['GET',  /^\/api\/admin\/estado$/,       verEstadoDelSistema],
  ['POST', /^\/api\/cuenta\/registro$/,     registro],
  ['POST', /^\/api\/cuenta\/entrar$/,       entrar],
  ['POST', /^\/api\/cuenta\/verificar$/,    verificar],
  ['POST', /^\/api\/cuenta\/reenviar$/,     reenviar],
  ['POST', /^\/api\/cuenta\/recuperar$/,    recuperar],
  ['POST', /^\/api\/cuenta\/restablecer$/,  restablecer],
  ['POST', /^\/api\/cuenta\/salir$/,        salir],

  /* Cambio de correo, contraseña y recuperación (10.1). Las regex van
     ancladas con `$`, así que `/correo` no se traga a `/correo/confirmar`. */
  ['POST', /^\/api\/cuenta\/correo\/confirmar$/, confirmarCambioCorreo],
  ['POST', /^\/api\/cuenta\/correo\/revertir$/,  revertirCorreo],
  ['POST', /^\/api\/cuenta\/correo$/,            pedirCambioCorreo],
  ['POST', /^\/api\/cuenta\/telefono\/verificar$/, verificarTelefono],
  ['POST', /^\/api\/cuenta\/telefono\/confirmar$/, confirmarTelefono],
  ['POST', /^\/api\/cuenta\/telefono$/,            pedirCambioTelefono],
  ['POST', /^\/api\/cuenta\/clave\/revertir$/,    revertirClave],
  ['POST', /^\/api\/cuenta\/clave\/codigo$/,      pedirCodigoClave],
  ['POST', /^\/api\/cuenta\/clave$/,             cambiarClaveConSesion],
  ['POST', /^\/api\/cuenta\/eliminar$/,          eliminarCuentaConSesion],
  ['POST', /^\/api\/cuenta\/cerrar-otras$/,      cerrarOtrasSesiones],
  ['POST', /^\/api\/cuenta\/recuperacion$/,      pedirRecuperacion],
  ['GET',  /^\/api\/admin\/recuperaciones$/,                   listarRecuperaciones],
  ['POST', /^\/api\/admin\/recuperaciones\/([\w-]+)\/aprobar$/,  aprobarRecuperacion],
  ['POST', /^\/api\/admin\/recuperaciones\/([\w-]+)\/rechazar$/, rechazarRecuperacion],
  ['GET',  /^\/api\/admin\/recuperaciones\/([\w-]+)$/,           verRecuperacion],
  ['GET',  /^\/api\/sesion$/,               verSesion],
  ['POST', /^\/api\/busquedas$/,             guardarBusquedaApi],
  ['GET',  /^\/api\/busquedas$/,             listarBusquedas],
  /* La baja es pública y específica: debe ganar a `/:id`. Es POST
     para que el rastreador que abre enlaces de un correo no la ejecute. */
  ['POST', /^\/api\/busquedas\/baja$/,        darDeBajaBusquedaApi],
  ['DELETE', /^\/api\/busquedas\/([\w-]+)$/,  borrarBusquedaApi],
  ['POST', /^\/api\/legales\/aceptar$/,     aceptarLegales],
  ['GET',  /^\/api\/facturas$/,             misFacturas],
  ['GET',  /^\/api\/facturas\/([\w-]+)\.pdf$/, descargarFactura],
  ['GET',  /^\/api\/facturas\/([\w-]+)\.html$/, verFactura],
  ['POST', /^\/api\/dealer\/registro$/,     registrarDealer],
  ['GET',  /^\/api\/sucursales$/,           listarSucursales],
  ['POST', /^\/api\/sucursales$/,           crearSucursal],
  ['PATCH', /^\/api\/sucursales\/([\w-]+)$/, editarSucursal],
  ['DELETE', /^\/api\/sucursales\/([\w-]+)$/, borrarSucursal],
  ['GET',  /^\/api\/dealers$/,           listarDealers],
  ['GET',  /^\/api\/dealers\/([\w-]+)$/, verDealer],

  /* La página propia del dealer. Las subrutas van ANTES que la genérica
     de secciones: el enrutador recorre esta lista en orden, y
     `/secciones/orden` tiene que ganarle a `/secciones/:id`. */
  ['GET',    /^\/api\/mi-pagina$/,                          verMiPagina],
  ['PATCH',  /^\/api\/mi-pagina$/,                          editarMiPagina],
  ['POST',   /^\/api\/mi-pagina\/publicar$/,                publicarMiPagina],
  ['POST',   /^\/api\/mi-pagina\/despublicar$/,             despublicarMiPagina],
  ['PATCH',  /^\/api\/mi-pagina\/secciones\/orden$/,        ordenarMisSecciones],
  ['POST',   /^\/api\/mi-pagina\/secciones$/,               crearMiSeccion],
  ['PATCH',  /^\/api\/mi-pagina\/secciones\/([\w-]+)$/,     editarMiSeccion],
  ['DELETE', /^\/api\/mi-pagina\/secciones\/([\w-]+)$/,     borrarMiSeccion],
  ['POST',   /^\/api\/mi-pagina\/galeria$/,                 anadirAMiGaleria],
  ['DELETE', /^\/api\/mi-pagina\/galeria\/([\w-]+)$/,       quitarDeMiGaleria],
  ['PUT',    /^\/api\/mi-pagina\/enlaces$/,                 guardarMisEnlaces],
  ['GET',    /^\/api\/admin\/organizaciones$/,               listarOrganizacionesAdmin],
  ['POST',   /^\/api\/admin\/organizaciones\/([\w-]+)\/verificar$/, verificarOrganizacion],

  /* La página de un dealer, editada por el personal en su nombre
     (ADMIN-04). Como las del dueño: `/secciones/orden` ANTES que
     `/secciones/:id`. Sin publicar ni despublicar, a propósito. */
  ['GET',    /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina$/,                    verPaginaEnNombre],
  ['PATCH',  /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina$/,                    editarPaginaEnNombre],
  ['PATCH',  /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/secciones\/orden$/,  ordenarSeccionesEnNombre],
  ['POST',   /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/secciones$/,         crearSeccionEnNombre],
  ['PATCH',  /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/secciones\/([\w-]+)$/, editarSeccionEnNombre],
  ['DELETE', /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/secciones\/([\w-]+)$/, borrarSeccionEnNombre],
  ['POST',   /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/galeria$/,           anadirFotoEnNombre],
  ['DELETE', /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/galeria\/([\w-]+)$/, quitarFotoEnNombre],
  ['PUT',    /^\/api\/admin\/organizaciones\/([\w-]+)\/pagina\/enlaces$/,           guardarEnlacesEnNombre],
  ['GET',    /^\/api\/admin\/bitacora$/,                     listarBitacora],
  ['GET',    /^\/api\/admin\/series$/,                       listarSeries],
  ['POST',   /^\/api\/admin\/anuncios\/([\w-]+)\/serie$/,    revisarSerie],
  ['GET',  /^\/api\/planes$/,            listarPlanes],
  ['GET',  /^\/api\/estadisticas$/,      estadisticas],
  ['POST', /^\/api\/anuncios$/,          publicar],
  ['GET',  /^\/api\/anuncios$/,          catalogo],
  ['GET',  /^\/api\/mis-anuncios$/,      misAnuncios],
  ['GET',  /^\/api\/mis-contactos$/,     misContactos],
  ['GET',  /^\/api\/mis-anuncios\/([\w-]+)\/copia$/, copiarAnuncio],

  /* El borrador tiene rutas propias, fuera de /api/anuncios: se guarda
     incompleto, y POST /api/anuncios exige estar completo y ocupar un
     cupo (ver el porqué junto a las funciones, más arriba). */
  ['POST', /^\/api\/borradores$/,           crearBorradorApi],
  ['POST', /^\/api\/borradores\/([\w-]+)\/pago$/, pagarBorrador],
  ['GET',  /^\/api\/borradores\/([\w-]+)$/, verBorrador],
  ['PUT',  /^\/api\/borradores\/([\w-]+)$/, guardarBorradorApi],

  /* Más específicas que ver/borrar el anuncio completo. */
  ['POST', /^\/api\/anuncios\/([\w-]+)\/documentos$/, subirDocumento],
  ['GET', /^\/api\/anuncios\/([\w-]+)\/documentos$/, listarDocumentos],
  ['GET', /^\/api\/anuncios\/([\w-]+)\/documentos\/([\w-]+)$/, descargarDocumento],
  ['DELETE', /^\/api\/anuncios\/([\w-]+)\/documentos\/([\w-]+)$/, eliminarDocumento],
  ['GET',  /^\/api\/anuncios\/([\w-]+)$/, verAnuncio],
  ['PATCH', /^\/api\/anuncios\/([\w-]+)\/plan$/, cambiarPlanDeAnuncio],
  ['PATCH', /^\/api\/anuncios\/([\w-]+)\/tren-motriz$/, editarTrenMotriz],
  ['PATCH', /^\/api\/anuncios\/([\w-]+)\/disponibilidad$/, editarDisponibilidad],
  ['PATCH', /^\/api\/anuncios\/([\w-]+)\/datos$/, editarDatosAnuncio],
  ['POST',  /^\/api\/anuncios\/([\w-]+)\/mensaje$/, enviarMensajeAlVendedor],
  // Renovar el MISMO anuncio (05.3). Subruta: va antes que las genéricas de /api/anuncios/:id.
  ['POST', /^\/api\/anuncios\/([\w-]+)\/renovar$/, renovarAnuncio],
  ['PATCH', /^\/api\/anuncios\/([\w-]+)$/, cambiarEstado],
  ['DELETE', /^\/api\/anuncios\/([\w-]+)$/, eliminarAnuncio],

  // Teléfonos verificados: ninguno sin verificar sale en un anuncio.
  ['GET',  /^\/api\/contactos$/,           listarContactos],
  ['POST', /^\/api\/contactos\/codigo$/,    pedirCodigoContacto],
  ['POST', /^\/api\/contactos\/confirmar$/, confirmarContacto],

  // Capacidad: se compra antes de publicar y se amplía prorrateada.
  ['GET',  /^\/api\/membresias$/,                    misPlanes],
  ['POST', /^\/api\/membresias$/,                    comprarMembresia],
  ['POST', /^\/api\/membresias\/([\w-]+)\/ampliar$/, ampliarMembresia],
  ['POST', /^\/api\/membresias\/([\w-]+)\/renovar$/, renovarMembresia],
  ['PUT',  /^\/api\/membresias\/([\w-]+)\/renovacion-automatica$/, cambiarRenovacionAutomatica],

  /* Cobro con tarjeta (CardNet). La notificación va PRIMERA de este
     bloque: `/api/pagos/([\w-]+)/confirmar` casaría `cardnet` como si
     fuera el id de un pago. */
  ['POST',   /^\/api\/pagos\/cardnet\/notificacion$/,    notificacionCardnet],
  ['POST',   /^\/api\/pagos\/([\w-]+)\/confirmar$/,      confirmarPagoConTarjeta],
  ['POST',   /^\/api\/pagos\/([\w-]+)\/cancelar$/,       cancelarMiTransferencia],
  ['GET',    /^\/api\/pagos\/([\w-]+)$/,                 verPago],
  ['GET',    /^\/api\/metodos-pago$/,                    misMetodosPago],
  ['POST',   /^\/api\/metodos-pago\/([\w-]+)\/activar$/, activarMetodoPagoRuta],
  ['DELETE', /^\/api\/metodos-pago\/([\w-]+)$/,          borrarMetodoPagoRuta],
  ['POST', /^\/api\/eventos$/,           evento],
  ['POST', /^\/api\/fotos$/,             subirFoto],
  ['POST', /^\/api\/videos$/,            subirVideo],

  // Flota propia de alquiler y transporte. La lectura es pública;
  // todo lo que la modifica exige sesión con es_admin.
  ['GET',  /^\/api\/taxonomia$/,                        verTaxonomia],

  // Cotizaciones de alquiler, transporte e importación. Crearlas va sin
  // sesión —pedir precio no debe exigir cuenta—; leerlas, no.
  ['POST',  /^\/api\/solicitudes$/,                      crearSolicitudServicio],

  // Asistente de soporte. Público y sin sesión: quien pregunta cómo
  // funciona el sitio todavía no tiene cuenta.
  ['POST',  /^\/api\/chat$/,                             conversarConSoporte],
  ['GET',   /^\/api\/admin\/solicitudes-servicio$/,      listarSolicitudesServicio],
  ['PATCH', /^\/api\/admin\/solicitudes-servicio\/([\w-]+)$/, marcarSolicitudServicio],

  // Portada: fotografía del héroe y fotos por categoría.
  ['GET',   /^\/api\/portada$/,                         verPortada],
  ['PATCH', /^\/api\/admin\/portada$/,                  editarPortada],

  // Tasa de referencia del dólar con que el catálogo compara precios.
  ['GET',   /^\/api\/admin\/tasa-cambio$/,              verTasaCambio],
  ['PATCH', /^\/api\/admin\/tasa-cambio$/,              editarTasaCambio],

  // Publicidad. La lectura y el clic son públicos; la gestión, no.
  ['GET',  /^\/api\/publicidad$/,                       listarPublicidad],
  ['GET',  /^\/api\/publicidad\/([\w-]+)\/ir$/,         clicPublicidad],
  ['GET',  /^\/api\/admin\/publicidad$/,                listarPublicidadAdmin],
  ['POST', /^\/api\/admin\/publicidad$/,                crearPublicidad],
  ['PATCH', /^\/api\/admin\/publicidad\/([\w-]+)$/,     editarPublicidad],
  ['DELETE', /^\/api\/admin\/publicidad\/([\w-]+)$/,    eliminarPublicidad],
  ['GET',  /^\/api\/flota\/(\w+)$/,                     listarFlota],
  ['GET',  /^\/api\/admin\/flota\/(\w+)$/,              listarFlotaAdmin],
  ['POST', /^\/api\/admin\/flota\/(\w+)$/,              crearFlota],
  ['PATCH', /^\/api\/admin\/flota\/item\/([\w-]+)$/,    editarFlota],
  ['DELETE', /^\/api\/admin\/flota\/item\/([\w-]+)$/,   eliminarFlota],

  // Revisión de solicitudes. Todas exigen sesión con es_admin.
  ['GET',  /^\/api\/admin\/legales$/,                   verAceptaciones],
  ['GET',  /^\/api\/admin\/origenes$/,                  verOrigenes],
  ['GET',  /^\/api\/admin\/facturas$/,                  listarFacturas],
  ['GET',  /^\/api\/admin\/facturas\.csv$/,             exportarFacturas],
  ['GET',  /^\/api\/admin\/lote-contador\/(\d{4}-\d{2})\.zip$/, descargarLoteContador],
  ['GET',  /^\/api\/admin\/lote-contador\/(\d{4}-\d{2})$/, previaLoteContador],
  ['POST', /^\/api\/admin\/secuencias$/,                cargarSecuencia],
  ['POST', /^\/api\/admin\/facturas\/([\w-]+)\/reenviar$/, reenviarFactura],
  ['POST', /^\/api\/admin\/facturas\/([\w-]+)\/anular$/,   anularFactura],
  /* Transferencias. Las dos escrituras van por la bitácora, no en
     ESCRITURAS_ADMIN_PROPIAS: son en nombre de otra organización. */
  ['GET',  /^\/api\/admin\/pagos$/,                     listarPagosAdmin],
  ['GET',  /^\/api\/admin\/publicaciones$/,             listarPublicacionesAdmin],
  ['GET',  /^\/api\/admin\/cobros$/,                     listarCobrosAdmin],
  ['GET',  /^\/api\/admin\/renovaciones$/,                listarRenovacionesAdmin],
  ['POST', /^\/api\/admin\/pagos\/([\w-]+)\/devolver-sin-aplicar$/, devolverCobroSinAplicar],
  ['POST', /^\/api\/admin\/pagos\/([\w-]+)\/recibido$/, marcarTransferenciaRecibida],
  ['POST', /^\/api\/admin\/pagos\/([\w-]+)\/anular$/,   anularTransferencia],
  ['GET',  /^\/api\/admin\/solicitudes$/,               listarSolicitudes],
  ['GET',  /^\/api\/admin\/solicitudes\/([\w-]+)$/,     verSolicitud],
  ['POST', /^\/api\/admin\/solicitudes\/([\w-]+)$/,     resolverSolicitud],
];

/* Escrituras que vienen de otro sitio (auditoría 2026-10).
 *
 * La cookie SameSite=Lax ya frena el CSRF CON sesión, pero no el de inicio
 * de sesión: un formulario de otro sitio (text/plain con forma de JSON)
 * mandaba a /api/cuenta/verificar la cuenta y el código del atacante, y el
 * navegador de la víctima quedaba dentro de la cuenta del atacante, donde
 * después publicaría sus propios datos. Todo navegador manda Origin en una
 * escritura de otro sitio; si su host no es el de la petición (nginx pasa
 * `Host $host`), no se atiende. Sin Origin (servidores, pruebas, curl)
 * sigue como siempre. «null» es un iframe aislado o una redirección
 * ajena: tampoco es el sitio.
 *
 * La notificación de CardNet llega de su servidor y queda fuera a
 * propósito: tiene su propia verificación. */
const SIN_GUARDA_DE_ORIGEN = new Set(['/api/pagos/cardnet/notificacion']);
function escrituraDeOtroSitio(req, ruta) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || SIN_GUARDA_DE_ORIGEN.has(ruta)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  try {
    return new URL(origin).host !== String(req.headers.host || '');
  } catch {
    return true;
  }
}

async function manejar(req, res, ruta) {
  if (escrituraDeOtroSitio(req, ruta)) {
    return fallo(res, 403, 'Esta petición no viene de mercamaquinarias.com.');
  }

  // Los parámetros de consulta llegan al manejador después de lo que
  // capture su patrón, así que una ruta sin capturas los recibe en el
  // cuarto argumento y una con una captura, en el quinto.
  let consulta;
  try {
    consulta = new URL(req.url, 'http://localhost').searchParams;
  } catch {
    consulta = new URLSearchParams();
  }

  for (const [metodo, patron, manejador] of RUTAS) {
    if (req.method !== metodo) continue;
    const m = patron.exec(ruta);
    if (!m) continue;
    try {
      return await manejador(req, res, contexto(req), ...m.slice(1), consulta);
    } catch (e) {
      const codigo = e.codigo || 500;
      if (codigo >= 500) console.error('API', ruta, e);
      return fallo(res, codigo, codigo >= 500 ? 'Error del servidor' : e.message);
    }
  }
  const permitidos = RUTAS
    .filter(([, patron]) => patron.test(ruta))
    .map(([metodo]) => metodo);
  if (permitidos.length) {
    return responder(res, 405, { error: 'Método no permitido' },
      { Allow: [...new Set(permitidos)].join(', ') });
  }
  return fallo(res, 404, 'Ruta inexistente');
}

module.exports = {
  manejar, ITBIS, RUTAS, ESCRITURAS_ADMIN_PROPIAS,
  _bytesLibresFotos: bytesLibresFotos,
};
