/**
 * probar-seguridad.js — que los agujeros cerrados sigan cerrados.
 *
 *   node tools/probar-seguridad.js
 *
 * POR QUÉ EXISTE
 *
 * Los fallos que comprueba este archivo no se veían leyendo el código:
 * todos parecían correctos y tres de ellos tenían encima un comentario
 * afirmando que hacían justo lo contrario de lo que hacían. Un aviso de
 * contacto que salía en cada pulsación en vez de una vez al día. Un
 * tope por IP que se saltaba cambiando una cabecera. El precio mínimo
 * del vendedor viajando en la ficha pública. Son la clase de cosa que
 * alguien "simplifica" dentro de seis meses sin saber qué sujetaba.
 *
 * Corre contra una base TEMPORAL —`.tmp/prueba-seguridad/`— que se
 * borra y se rehace en cada ejecución. No toca la base real.
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

/* Antes de cargar db.js: la ruta del archivo se resuelve al importarlo. */
const BANCO = path.join(__dirname, '..', '.tmp', 'prueba-seguridad');
fs.rmSync(BANCO, { recursive: true, force: true });
fs.mkdirSync(BANCO, { recursive: true });
process.env.MERCA_DB = path.join(BANCO, 'prueba.db');
process.env.MERCA_CORREO = 'archivo';
process.env.MERCA_SECRETO = 'secreto-de-prueba-no-usar-en-produccion';

const db = require('./db.js');

/* La promoción de lanzamiento del Estándar terminó el 2026-11-30 y las
   secciones que prueban el cobro de cero fallaban desde ese día en todas
   las ramas. Se alarga SOLO en esta base temporal, para que la prueba no
   dependa del calendario; producción sigue cobrando el precio normal. */
db.abrir().prepare("UPDATE planes SET promo_hasta = ? WHERE id = 'estandar' AND precio_promocional IS NOT NULL")
  .run(db.sumarDias(60).slice(0, 10));
const api = require('./api.js');
const facturas = require('./facturas.js');
const fotos = require('./fotos.js');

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
   Se prueba por aquí y no llamando a las funciones sueltas porque lo
   que importa es exactamente lo que ve quien pregunta desde fuera. */
function pedir({ metodo = 'GET', url, cuerpo, trozos, cabeceras = {} }) {
  return new Promise((resolver) => {
    const req = new EventEmitter();
    req.method = metodo;
    req.url = url;
    req.headers = { 'user-agent': 'prueba-seguridad', ...cabeceras };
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

    /* `manejar` recibe la ruta ya resuelta como tercer argumento: es
       serve.js quien la decodifica antes de entregársela. */
    const ruta = new URL(url, 'http://localhost').pathname;
    api.manejar(req, res, ruta);
    setImmediate(() => {
      if (trozos) {
        /* Para probar el cuerpo partido: los trozos llegan tal cual,
           cortados por donde quiera quien llama. */
        trozos.forEach((t) => req.emit('data', t));
      } else if (cuerpo !== undefined) {
        req.emit('data', Buffer.from(JSON.stringify(cuerpo), 'utf8'));
      }
      req.emit('end');
    });
  });
}

(async () => {
  console.log('\nMercaMaquinarias · comprobaciones de seguridad\n');

  /* ── Preparación: un anunciante con un anuncio ───────────── */
  const { idUsuario } = db.crearCuenta({
    correo: 'vendedor@ejemplo.test',
    clave: 'UnaClaveLargaYSegura9',
    nombre: 'Vendedor de prueba',
    telefono: '8095551234',
    tipo: 'particular',
  });
  const org = db.organizacionDe(idUsuario);

  /* ── 0 · scrypt asíncrono conserva las claves existentes ── */
  console.log('Las contraseñas no bloquean el proceso');
  const usuarioViejo = db.usuarioPorId(idUsuario);
  let cedioConUsuario = false;
  const comprobacionVieja = db.verificarClave(
    'UnaClaveLargaYSegura9', usuarioViejo.clave_hash, usuarioViejo.clave_sal);
  setImmediate(() => { cedioConUsuario = true; });
  comprobar(await comprobacionVieja, 'una clave guardada por el código síncrono sigue siendo válida');
  comprobar(cedioConUsuario, 'verificar una clave cede el turno mientras scrypt trabaja');

  let cedioSinUsuario = false;
  const comprobacionRelleno = db.verificarClave('UnaClaveLargaYSegura9', null, null);
  setImmediate(() => { cedioSinUsuario = true; });
  comprobar(await comprobacionRelleno === false, 'sin hash ni sal deriva una clave y devuelve falso');
  comprobar(cedioSinUsuario, 'la comprobación de relleno tampoco resuelve en el mismo turno');

  const accesoIncorrecto = await pedir({
    metodo: 'POST', url: '/api/cuenta/entrar',
    cuerpo: { correo: 'vendedor@ejemplo.test', clave: 'UnaClaveIncorrecta9' },
  });
  const accesoInexistente = await pedir({
    metodo: 'POST', url: '/api/cuenta/entrar',
    cuerpo: { correo: 'nadie@ejemplo.test', clave: 'UnaClaveIncorrecta9' },
  });
  comprobar(accesoIncorrecto.codigo === 401
    && accesoInexistente.codigo === accesoIncorrecto.codigo
    && JSON.stringify(accesoInexistente.datos) === JSON.stringify(accesoIncorrecto.datos),
  'correo inexistente y clave incorrecta reciben el mismo código y cuerpo');

  const { idUsuario: idVictima } = db.crearCuenta({
    correo: 'victima@ejemplo.test', clave: 'ClaveCorrectaDeVictima9',
    nombre: 'Víctima de prueba', telefono: '8095551001', tipo: 'particular',
  });
  const { idUsuario: idAtacante } = db.crearCuenta({
    correo: 'atacante@ejemplo.test', clave: 'ClaveCorrectaDeAtacante9',
    nombre: 'Atacante de prueba', telefono: '8095551002', tipo: 'particular',
  });
  const ipCompartida = { 'cf-connecting-ip': '1.2.3.4' };
  let bloqueoVictima = null;
  let accesoAtacante = null;
  for (let ronda = 0; ronda < 5 && !bloqueoVictima; ronda++) {
    for (let intento = 0; intento < 9; intento++) {
      const respuesta = await pedir({
        metodo: 'POST', url: '/api/cuenta/entrar',
        cuerpo: { correo: ' VICTIMA@EJEMPLO.TEST ', clave: `ClaveIncorrecta${ronda}-${intento}` },
        cabeceras: ipCompartida,
      });
      if (respuesta.codigo === 429) {
        bloqueoVictima = respuesta;
        break;
      }
    }
    accesoAtacante = await pedir({
      metodo: 'POST', url: '/api/cuenta/entrar',
      cuerpo: { correo: 'atacante@ejemplo.test', clave: 'ClaveCorrectaDeAtacante9' },
      cabeceras: ipCompartida,
    });
  }
  comprobar(bloqueoVictima && bloqueoVictima.codigo === 429,
    'otra cuenta no reinicia el tope por correo de la victima');
  comprobar(accesoAtacante && accesoAtacante.codigo === 200,
    'el atacante sigue pudiendo entrar a su propia cuenta desde la misma IP');
  comprobar(!!idVictima && !!idAtacante, 'las dos cuentas del escenario existen');

  let accesoDesconocido;
  for (let intento = 0; intento <= 10; intento++) {
    accesoDesconocido = await pedir({
      metodo: 'POST', url: '/api/cuenta/entrar',
      cuerpo: { correo: ' nadie-mas@ejemplo.test ', clave: `ClaveIncorrecta${intento}` },
      cabeceras: { 'cf-connecting-ip': '1.2.3.5' },
    });
  }
  comprobar(accesoDesconocido.codigo === 429
    && JSON.stringify(accesoDesconocido.datos) === JSON.stringify(bloqueoVictima.datos),
  'un correo inexistente recibe el mismo 429 después de diez intentos');

  /* E2E-CLIENTE-09: con el tope de códigos lleno, entrar respondía «Le
     enviamos un código» sin mandar ninguno. Reenviar y recuperar siguen
     respondiendo lo mismo: un 429 solo ahí delataría que la cuenta existe. */
  for (const [correoTope, verificado] of [['tope-acceso@ejemplo.test', true], ['tope-verifica@ejemplo.test', false]]) {
    const { idUsuario: idTope } = db.crearCuenta({
      correo: correoTope, clave: 'ClaveDelTopeDeCodigos9', nombre: 'Tope de códigos', telefono: '8095551003', tipo: 'particular',
    });
    if (verificado) db.marcarCorreoVerificado(idTope);
    for (let i = 0; i < 5; i++) db.permitir(`codigo:${correoTope}`, 5, 15);
    const lleno = await pedir({
      metodo: 'POST', url: '/api/cuenta/entrar',
      cuerpo: { correo: correoTope, clave: 'ClaveDelTopeDeCodigos9' },
      cabeceras: { 'cf-connecting-ip': '1.2.3.6' },
    });
    comprobar(lleno.codigo === 429 && /varios códigos en los últimos 15 minutos/.test(lleno.datos.error),
      `entrar con el tope de códigos lleno (${verificado ? 'acceso' : 'verificación'}): ${lleno.codigo} «${lleno.datos.error}»`);
  }
  const reenvioLleno = await pedir({
    metodo: 'POST', url: '/api/cuenta/recuperar', cuerpo: { correo: 'tope-acceso@ejemplo.test' },
    cabeceras: { 'cf-connecting-ip': '1.2.3.7' },
  });
  const reenvioNadie = await pedir({
    metodo: 'POST', url: '/api/cuenta/recuperar', cuerpo: { correo: 'nadie-tope@ejemplo.test' },
    cabeceras: { 'cf-connecting-ip': '1.2.3.8' },
  });
  comprobar(reenvioLleno.codigo === 202 && reenvioNadie.codigo === 202
    && reenvioLleno.datos.mensaje === reenvioNadie.datos.mensaje,
  'recuperar con el tope lleno responde igual que con un correo que no existe');

  const cookieAjenaRota = await pedir({
    url: '/api/anuncios', cabeceras: { cookie: 'otra=%E0%A4%A' },
  });
  const cookieSesionRota = await pedir({
    url: '/api/sesion', cabeceras: { cookie: 'te_sesion=%' },
  });
  comprobar(cookieAjenaRota.codigo === 200,
    'una cookie ajena mal formada no tumba el catálogo público');
  comprobar(cookieSesionRota.codigo === 200 && cookieSesionRota.datos.usuario === null,
    'una cookie de sesión mal formada se ignora y responde sin sesión');

  const creado = db.crearAnuncio({
    idOrg: org.id,
    usuarioId: idUsuario,
    categoria: 'camiones',
    subcategoria: 'cam-volteo',
    marca: 'peterbilt',
    modelo: '567',
    anio: 2019,
    condicion: 'usado',
    usoValor: 120000,
    usoUnidad: 'km',
    descripcion: 'Camion de volteo en buen estado para la prueba.',
    provincia: 'santo-domingo',
    precio: 4500000,
    precioMinimo: 3900000,
    moneda: 'DOP',
    modalidadPrecio: 'ofertas',
    vence: db.sumarDias(30),
    serie: 'PB567-19-XK4410',
    fotos: ['/fotos/2026-09/a.jpg', '/fotos/2026-09/b.jpg', '/fotos/2026-09/c.jpg'],
    telefonos: [{ numero: '(809) 555-1234', tipo: 'ambos', nota: null }],
  });
  const idAnuncio = creado.idAnuncio || creado.id || creado;

  /* ── 1 · el precio mínimo no sale en la ficha pública ────── */
  console.log('El precio minimo del vendedor');
  const publica = await pedir({ url: `/api/anuncios/${idAnuncio}` });
  const a = (publica.datos || {}).anuncio || {};
  comprobar(publica.codigo === 200, 'la ficha publica responde 200');

  /* Primero que el anuncio venga DE VERDAD. Sin esto, un 404 dejaría
     todos los campos en undefined y las tres comprobaciones de abajo
     pasarían en vacío: la prueba diría que el precio mínimo no sale
     cuando lo que no sale es el anuncio entero. */
  const llego = a.id === idAnuncio;
  comprobar(llego, 'el anuncio pedido es el que vuelve');
  comprobar(llego && a.precio === 4500000, 'el precio de venta si sale');
  comprobar(llego && a.precio_minimo === undefined, 'el precio MINIMO no sale sin sesion');
  comprobar(llego && a.usuario_id === undefined, 'tampoco sale el id del usuario dueno');
  comprobar(llego && a.suscripcion_id === undefined, 'tampoco el de la suscripcion');

  /* Que el dato siga existiendo para quien tiene derecho: si el filtro
     lo borrara de la base, el panel dejaria de funcionar y nadie se
     enteraria hasta que un dealer preguntara por su suelo de venta. */
  comprobar(db.anuncio(idAnuncio).precio_minimo === 3900000,
    'pero en la base sigue guardado, para el dueno');

  /* ── 1b · el numero de serie tampoco ────────────────────── */
  /* publicar.html promete que la serie solo la ve el personal, y esta
     ruta la entregaba a cualquiera: la consulta es un SELECT a.*. Con
     la serie se van la nota de su revision y quien la reviso. */
  console.log('\nEl numero de serie del vendedor');
  comprobar(llego && a.serie === undefined, 'el numero de serie NO sale sin sesion');
  comprobar(llego && a.serie_nota === undefined && a.serie_revisada_por === undefined
    && a.serie_revision === undefined, 'ni la nota, ni quien la reviso, ni el resultado en crudo');
  comprobar(llego && a.serie_cotejada === false, 'solo un booleano: serie_cotejada, hoy en falso');

  const { idUsuario: idCurioso } = db.crearCuenta({
    correo: 'curioso@ejemplo.test',
    clave: 'UnaClaveLargaYSegura9',
    nombre: 'Otra cuenta',
    telefono: '8095554321',
    tipo: 'particular',
  });
  const ajena = await pedir({ url: `/api/anuncios/${idAnuncio}`,
    cabeceras: { cookie: `te_sesion=${db.abrirSesion(idCurioso)}` } });
  comprobar(ajena.codigo === 200 && ajena.datos.anuncio.serie === undefined,
    'otra cuenta con sesion tampoco la ve');
  const suya = await pedir({ url: `/api/anuncios/${idAnuncio}`,
    cabeceras: { cookie: `te_sesion=${db.abrirSesion(idUsuario)}` } });
  comprobar(suya.codigo === 200 && suya.datos.anuncio.serie === 'PB567-19-XK4410',
    'el dueno si ve su serie');

  db.anotarRevisionSerie(idAnuncio, { resultado: 'conforme', nombreAdmin: 'Personal de prueba' });
  const cotejada = ((await pedir({ url: `/api/anuncios/${idAnuncio}` })).datos || {}).anuncio || {};
  comprobar(cotejada.serie_cotejada === true && cotejada.serie === undefined
    && cotejada.serie_revisada_por === undefined,
    'cotejada: la ficha dice serie_cotejada y sigue sin la serie ni el nombre del empleado');
  const suyaCotejada = ((await pedir({ url: `/api/anuncios/${idAnuncio}`,
    cabeceras: { cookie: `te_sesion=${db.abrirSesion(idUsuario)}` } })).datos || {}).anuncio || {};
  comprobar(suyaCotejada.serie_cotejada === true && suyaCotejada.serie_revisada_por === undefined,
    'ni siquiera al dueno le llega el nombre del empleado que la reviso');

  /* ── 2 · un aviso de contacto por persona y dia ──────────── */
  console.log('\nEl aviso de contacto al vendedor');
  const visitante = db.huella('190.80.1.1', 'navegador-de-prueba');
  comprobar(db.anotarEvento(idAnuncio, 'whatsapp', visitante) === 'contado',
    'el primer contacto del dia cuenta y avisa');
  comprobar(db.anotarEvento(idAnuncio, 'whatsapp', visitante) === 'repetido',
    'el segundo del MISMO visitante no vuelve a avisar');
  comprobar(db.anotarEvento(idAnuncio, 'whatsapp', visitante) === 'repetido',
    'ni el tercero');

  const otro = db.huella('190.80.9.9', 'otro-navegador');
  comprobar(db.anotarEvento(idAnuncio, 'whatsapp', otro) === 'contado',
    'otra persona distinta si avisa');

  /* Repetido NO es un error del cliente: la visita es legítima y el
     evento se guardó. Solo un tipo desconocido o un anuncio que no
     existe son entrada inválida. */
  comprobar(db.anotarEvento(idAnuncio, 'inventado', visitante) === 'invalido',
    'un tipo de evento desconocido si es entrada invalida');
  comprobar(db.anotarEvento('no-existe', 'vista', visitante) === 'invalido',
    'y un anuncio inexistente tambien');

  /* El evento crudo se sigue guardando siempre, que es lo que permite
     detectar el fraude de clics. Lo que no se repite es el aviso. */
  const crudos = db.abrir()
    .prepare("SELECT COUNT(*) AS n FROM eventos WHERE anuncio_id = ? AND tipo = 'whatsapp'")
    .get(idAnuncio).n;
  comprobar(crudos === 4, `los 4 eventos crudos si quedan guardados (hay ${crudos})`);

  /* ── 3 · el tope por origen no se salta con una cabecera ─── */
  console.log('\nEl tope de la ruta de eventos');
  const primera = await pedir({
    metodo: 'POST',
    url: '/api/eventos',
    cuerpo: { anuncio: idAnuncio, tipo: 'vista' },
    cabeceras: { 'x-forwarded-for': '190.80.2.2' },
  });
  comprobar(primera.codigo === 202, 'un evento normal se acepta');

  /* Una recarga de la misma ficha por la misma persona: sigue siendo
     202. Con un 400 aquí, cada visitante que volviera a una ficha veía
     un error rojo en la consola del navegador. */
  const repetida = await pedir({
    metodo: 'POST',
    url: '/api/eventos',
    cuerpo: { anuncio: idAnuncio, tipo: 'vista' },
    cabeceras: { 'x-forwarded-for': '190.80.2.2' },
  });
  comprobar(repetida.codigo === 202 && repetida.datos.contado === false,
    'repetir la visita se acepta (202) pero no se vuelve a contar');

  const rara = await pedir({
    metodo: 'POST',
    url: '/api/eventos',
    cuerpo: { anuncio: idAnuncio, tipo: 'inventado' },
    cabeceras: { 'x-forwarded-for': '190.80.2.2' },
  });
  comprobar(rara.codigo === 400, 'un evento inventado si se rechaza con 400');

  /* Lo que hacia el atacante: una IP inventada distinta en cada
     peticion. Antes estrenaba contador cada vez y no se limitaba
     nunca. Ahora se lee el ULTIMO elemento, que lo pone el proxy de
     casa, asi que todas caen en la misma cuenta. */
  let rechazadas = 0;
  for (let i = 0; i < 320; i++) {
    const r = await pedir({
      metodo: 'POST',
      url: '/api/eventos',
      cuerpo: { anuncio: idAnuncio, tipo: 'vista' },
      cabeceras: { 'x-forwarded-for': `10.0.0.${i % 250}, 190.80.2.2` },
    });
    if (r.codigo === 429) rechazadas++;
  }
  comprobar(rechazadas > 0,
    `cambiar X-Forwarded-For en cada peticion ya NO salta el tope (${rechazadas} rechazadas)`);

  /* Y que la cabecera de Cloudflare manda sobre la otra: una IP real
     distinta tiene derecho a su propia cuenta. */
  const conCf = await pedir({
    metodo: 'POST',
    url: '/api/eventos',
    cuerpo: { anuncio: idAnuncio, tipo: 'vista' },
    cabeceras: { 'cf-connecting-ip': '201.5.5.5', 'x-forwarded-for': '190.80.2.2' },
  });
  comprobar(conCf.codigo === 202,
    'una IP distinta segun CF-Connecting-IP estrena su propia cuenta');

  /* ── 4 · los acentos partidos entre dos trozos ───────────── */
  console.log('\nEl cuerpo de la peticion con acentos');

  /* El caso real: un anuncio con ocho fotos dentro del JSON llega en
     decenas de trozos, y el corte cae donde cae. Aquí se parte a
     propósito por la mitad de una «ó», que en UTF-8 son dos bytes.
     Antes se decodificaba cada trozo por separado y salían dos signos
     de interrogación, sin lanzar ninguna excepción: el JSON seguía
     siendo válido porque sus llaves y comillas son ASCII. */
  const textoConTilde = 'Excavación de orugas, año 2019, 1.200 horas. Niñera incluida.';
  const cuerpoCrudo = Buffer.from(JSON.stringify({ anuncio: idAnuncio, tipo: 'vista', nota: textoConTilde }), 'utf8');

  const dondeLaO = cuerpoCrudo.indexOf(Buffer.from('ó', 'utf8'));
  comprobar(dondeLaO > 0, 'la prueba encuentra la vocal acentuada para partirla');

  const partido = await pedir({
    metodo: 'POST',
    url: '/api/eventos',
    trozos: [cuerpoCrudo.subarray(0, dondeLaO + 1), cuerpoCrudo.subarray(dondeLaO + 1)],
    cabeceras: { 'cf-connecting-ip': '201.9.9.9' },
  });
  comprobar(partido.codigo === 202,
    'un cuerpo partido por la mitad de un caracter se sigue leyendo bien');

  /* Y la comprobación directa: que el texto llegue entero. Se hace
     contra la ruta de solicitudes, que sí guarda texto libre. */
  const conTilde = await pedir({
    metodo: 'POST',
    url: '/api/solicitudes',
    trozos: (() => {
      const b = Buffer.from(JSON.stringify({
        servicio: 'contacto',
        nombre: 'Señor Muñoz',
        telefono: '8095559876',
        detalle: { 'Qué necesita': textoConTilde },
      }), 'utf8');
      const corte = b.indexOf(Buffer.from('ó', 'utf8'));
      return [b.subarray(0, corte + 1), b.subarray(corte + 1)];
    })(),
    cabeceras: { 'cf-connecting-ip': '201.9.9.10' },
  });
  comprobar(conTilde.codigo === 201, 'la solicitud con el cuerpo partido se acepta');

  const guardada = db.solicitudesServicio ? db.solicitudesServicio({ limite: 1 })[0] : null;
  const detalleGuardado = guardada ? JSON.stringify(guardada) : '';
  comprobar(detalleGuardado.includes('Excavaci') && !detalleGuardado.includes('�'),
    'y el texto queda guardado SIN caracteres corrompidos');

  /* ── 5 · todo cobro deja su comprobante ──────────────────── */
  console.log('\nEl comprobante de cada cobro');

  const legales = require('../assets/legales.js');
  Object.values(legales.DOCUMENTOS || {}).forEach((doc) => {
    db.registrarAceptacion({
      usuarioId: idUsuario,
      documento: doc.id,
      version: doc.version,
      ip: '127.0.0.1',
      userAgent: 'prueba',
    });
  });

  const testigo = db.abrirSesion(idUsuario);
  const conSesion = { cookie: `te_sesion=${testigo}`, 'cf-connecting-ip': '201.7.7.7' };

  /* El Estándar está a cero por la promoción de lanzamiento, así que
     no sirve para esto: un cobro de cero no tiene nada que comprobar y
     es correcto que no emita documento. Se usa un nivel que sí cobra. */
  const gratis = await pedir({
    metodo: 'POST',
    url: '/api/membresias',
    cuerpo: { plan: 'estandar', cupo: 1, dias: 30 },
    cabeceras: conSesion,
  });
  comprobar(gratis.codigo === 201 && gratis.datos.cobro.total === 0,
    'el Estandar en promocion no cobra nada');
  comprobar(!gratis.datos.comprobante,
    'y un cobro de cero no emite comprobante, que es lo correcto');

  const compra = await pedir({
    metodo: 'POST',
    url: '/api/membresias',
    cuerpo: { plan: 'destacado', cupo: 1, dias: 30 },
    cabeceras: conSesion,
  });
  comprobar(compra.codigo === 201 && compra.datos.cobro.total > 0,
    `comprar un nivel de pago si cobra (fue ${compra.codigo})`);
  comprobar(!!(compra.datos && compra.datos.comprobante),
    'comprar cupos emite su comprobante');

  /* El que faltaba. Se cobraba la diferencia, el pago quedaba aprobado
     y no salía ningun documento: ingreso cobrado y no declarado que
     ninguna tarea recuperaba después. */
  const idSusc = compra.datos && compra.datos.membresia && compra.datos.membresia.id;
  const antes = db.facturas({ limite: 500 }).length;
  const ampliacion = await pedir({
    metodo: 'POST',
    url: `/api/membresias/${idSusc}/ampliar`,
    cuerpo: { cupo: 3 },
    cabeceras: conSesion,
  });
  const despues = db.facturas({ limite: 500 }).length;

  comprobar(ampliacion.codigo === 200, `ampliar cupos responde 200 (fue ${ampliacion.codigo})`);
  comprobar(!!(ampliacion.datos && ampliacion.datos.comprobante),
    'AMPLIAR cupos tambien emite su comprobante');
  comprobar(despues === antes + 1,
    `y queda una factura mas en la base (${antes} -> ${despues})`);

  /* ── 6 · las fotos del anuncio son del sitio ─────────────── */
  console.log('\nLas fotos de un anuncio');

  /* Un PNG de un pixel, válido de verdad: fotos.js comprueba el tipo
     por los bytes de cabecera, no por la extensión ni por lo que diga
     el cliente. */
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
    + 'AAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const archivosDeFotos = () => fs.existsSync(fotos.CARPETA)
    ? fs.readdirSync(fotos.CARPETA, { recursive: true })
      .filter((nombre) => fs.statSync(path.join(fotos.CARPETA, nombre)).isFile()).length
    : 0;
  const medirEspacioReal = api._bytesLibresFotos;
  const archivosAntes = archivosDeFotos();
  api._bytesLibresFotos = () => 100 * 1024 * 1024;
  const sinEspacio = await pedir({
    metodo: 'POST', url: '/api/fotos', cuerpo: { completa: PNG }, cabeceras: conSesion,
  });
  comprobar(sinEspacio.codigo === 507
    && sinEspacio.datos.error === 'No hay espacio en el servidor para más fotos. Avise al equipo de MercaMaquinarias.',
  'con menos de 500 MB libres se rechaza la foto con 507');
  comprobar(archivosDeFotos() === archivosAntes,
    'al rechazarla por espacio no se escribe ningún archivo');

  api._bytesLibresFotos = () => null;

  const subida = await pedir({
    metodo: 'POST',
    url: '/api/fotos',
    cuerpo: { completa: PNG },
    cabeceras: conSesion,
  });
  comprobar(subida.codigo === 201 && /^\/fotos\//.test(subida.datos.completa || ''),
    'si el espacio no se puede medir, la foto se guarda como siempre');
  api._bytesLibresFotos = medirEspacioReal;
  const rutaBuena = subida.datos.completa;

  /* Lo que se colaba: las imágenes en base64 dentro del propio JSON del
     anuncio. Treinta de estas son veinticuatro megas guardados en la
     base, dentro de una fila. */
  const conDataUri = await pedir({
    metodo: 'POST',
    url: '/api/anuncios',
    cuerpo: {
      categoria: 'camiones', subcategoria: 'cam-volteo', marca: 'peterbilt', modelo: '567',
      anio: 2019, condicion: 'usado', usoValor: 1000, usoUnidad: 'km',
      descripcion: 'Prueba de fotos incrustadas en el cuerpo de la peticion.',
      provincia: 'santo-domingo', precio: 1000000, moneda: 'DOP',
      fotos: [PNG, PNG, PNG],
      telefonos: [{ numero: '(809) 555-1234', tipo: 'ambos' }],
    },
    cabeceras: conSesion,
  });
  comprobar(conDataUri.codigo === 400,
    `las fotos en base64 dentro del anuncio se rechazan (fue ${conDataUri.codigo})`);

  const conUrlAjena = await pedir({
    metodo: 'POST',
    url: '/api/anuncios',
    cuerpo: {
      categoria: 'camiones', subcategoria: 'cam-volteo', marca: 'peterbilt', modelo: '567',
      anio: 2019, condicion: 'usado', usoValor: 1000, usoUnidad: 'km',
      descripcion: 'Prueba de fotos alojadas en otro sitio cualquiera.',
      provincia: 'santo-domingo', precio: 1000000, moneda: 'DOP',
      fotos: ['https://otro-sitio.example/foto.jpg', rutaBuena, rutaBuena],
      telefonos: [{ numero: '(809) 555-1234', tipo: 'ambos' }],
    },
    cabeceras: conSesion,
  });
  comprobar(conUrlAjena.codigo === 400,
    `una foto alojada fuera tambien (quedaban 2 de 3, fue ${conUrlAjena.codigo})`);

  /* Y que con fotos de verdad sí se publique: una validación que lo
     rechaza todo no es una validación, es una avería. */
  const bienPublicado = await pedir({
    metodo: 'POST',
    url: '/api/anuncios',
    cuerpo: {
      categoria: 'camiones', subcategoria: 'cam-volteo', marca: 'peterbilt', modelo: '567',
      anio: 2019, condicion: 'usado', usoValor: 1000, usoUnidad: 'km',
      descripcion: 'Prueba de publicacion con fotos subidas al sitio como debe ser.',
      provincia: 'santo-domingo', precio: 1000000, moneda: 'DOP',
      fotos: [rutaBuena, rutaBuena, rutaBuena],
      telefonos: [{ numero: '(809) 555-1234', tipo: 'ambos' }],
    },
    cabeceras: conSesion,
  });
  comprobar(bienPublicado.codigo === 201,
    `con fotos subidas al sitio si se publica (fue ${bienPublicado.codigo}: `
    + `${(bienPublicado.datos || {}).error || 'ok'})`);

  /* ── 6b · la vista previa al compartir ───────────────────── */
  console.log('\nLa tarjeta que ve quien comparte el enlace');

  const metadatos = require('./meta.js');
  const idPublicado = (bienPublicado.datos || {}).anuncio
    && (bienPublicado.datos.anuncio.id || bienPublicado.datos.anuncio);
  const ficha = metadatos.para('/equipo.html', new URLSearchParams({ id: String(idPublicado) }));

  comprobar(!!ficha, 'la ficha compone sus propios metadatos');
  comprobar(!!ficha && /peterbilt|Peterbilt/.test(ficha.titulo) && /567/.test(ficha.titulo),
    `el titulo nombra la maquina: ${ficha ? ficha.titulo : '(ninguno)'}`);
  comprobar(!!ficha && /1,000,000|RD\$/.test(ficha.titulo), 'y lleva el precio');
  comprobar(!!ficha && ficha.imagen.includes('/fotos/'),
    `la imagen es la foto del equipo, no el logotipo (${ficha ? ficha.imagen.split('/').pop() : ''})`);

  /* Y que el HTML servido lleve de verdad lo compuesto: una cosa es
     calcularlo y otra que llegue al rastreador. */
  const htmlFicha = metadatos.aplicar(
    fs.readFileSync(path.join(__dirname, '..', 'equipo.html'), 'utf8'), ficha);
  comprobar(!/<meta property="og:title" content="Equipo">/.test(htmlFicha),
    'el og:title generico "Equipo" ya no esta');
  comprobar((htmlFicha.match(/<meta property="og:title"/g) || []).length === 1,
    'y no se duplico la etiqueta: sigue habiendo una sola');
  comprobar(/<link rel="canonical"/.test(htmlFicha), 'la pagina gana su canonical');
  comprobar(/application\/ld\+json/.test(htmlFicha), 'y sus datos estructurados');

  /* Sin parámetro no se toca nada: esa página va por la caché normal. */
  comprobar(metadatos.para('/equipo.html', new URLSearchParams()) === null,
    'equipo.html sin id se sirve tal cual, sin pasar por aqui');
  comprobar(metadatos.para('/index.html', new URLSearchParams({ id: '1' })) === null,
    'y la portada tampoco entra por este camino');

  /* ── 7 · un comprobante sin papel se repone ──────────────── */
  console.log('\nEl PDF de un comprobante');

  const emitida = db.facturas({ limite: 1 })[0];

  /* `ruta_pdf` se guarda relativa a la carpeta de comprobantes: hay que
     resolverla para preguntarle al disco. */
  const pdfDe = (f) => (f && f.ruta_pdf ? facturas.rutaAbsoluta(f.ruta_pdf) : '');

  comprobar(!!(emitida && fs.existsSync(pdfDe(emitida))),
    'el comprobante emitido tiene su PDF en disco');

  /* Lo que pasaba: si dibujar fallaba, quedaba una factura con NCF y
     sin papel, el correo salía SIN adjunto diciendo «adjuntamos su
     comprobante», y al marcarse como enviada ninguna tarea volvía a
     mirarla. El documento existía en la base y en ningún otro sitio. */
  fs.rmSync(pdfDe(emitida), { force: true });
  comprobar(!fs.existsSync(pdfDe(emitida)), 'se borra el PDF a proposito para la prueba');

  const reparadas = facturas.regenerarPdfsPendientes({ limite: 50 });
  comprobar(reparadas.hechos.includes(emitida.numero),
    `el comprobante sin papel se vuelve a dibujar (${reparadas.hechos.join(', ') || 'ninguno'})`);

  const repuesta = db.facturaPorId(emitida.id);
  comprobar(!!(repuesta.ruta_pdf && fs.existsSync(pdfDe(repuesta))),
    'y el archivo vuelve a estar en disco');

  /* Y que NO haya tocado los demás: reponer lo que falta es una cosa,
     redibujar comprobantes ya entregados es otra que el propio archivo
     prohíbe en su cabecera. */
  const segundaPasada = facturas.regenerarPdfsPendientes({ limite: 50 });
  comprobar(segundaPasada.hechos.length === 0,
    'y en una segunda pasada no redibuja nada, porque ya no falta nada');
  comprobar(repuesta.numero === emitida.numero && repuesta.total === emitida.total
    && repuesta.ncf === emitida.ncf,
    'con el mismo numero, el mismo NCF y el mismo importe: se repone, no se reescribe');

  /* ── 7b · el tráfico y la huella del visitante ───────────── */
  console.log('\nEl trafico del sitio');

  /* La sal vivía en memoria y se estrenaba en cada arranque, pese a
     que el comentario la llamaba «diaria»: con Restart=always y cada
     despliegue, todo el mundo volvía a contar desde cero el mismo día
     y la deduplicación no deduplicaba nada. */
  const h1 = db.huella('190.1.1.1', 'navegador');
  const h2 = db.huella('190.1.1.1', 'navegador');
  comprobar(h1 === h2, 'la misma persona da la misma huella');
  comprobar(db.huella('190.1.1.2', 'navegador') !== h1, 'y otra IP da otra distinta');

  const salGuardada = db.abrir()
    .prepare('SELECT COUNT(*) AS n FROM sales_visitante').get().n;
  comprobar(salGuardada === 1, 'la sal del dia vive en la base, no en memoria del proceso');

  db.anotarVisita('/index.html', h1);
  db.anotarVisita('/index.html', h1);
  db.anotarVisita('/equipos.html', h1);
  const otroVisitante = db.huella('190.2.2.2', 'otro');
  db.anotarVisita('/index.html', otroVisitante);

  const hoyDia = new Date().toISOString().slice(0, 10);
  const t = db.trafico({ desde: hoyDia, hasta: hoyDia });

  comprobar(t.vistas === 4, `se cuentan las 4 vistas (fueron ${t.vistas})`);
  /* El error clásico: sumar la columna de visitantes de cada página
     cuenta dos veces a quien miró dos páginas. Aquí son DOS personas,
     no tres, por mucho que una viera dos páginas distintas. */
  comprobar(t.unicos === 2, `y DOS visitantes distintos, no tres (fueron ${t.unicos})`);
  comprobar(t.porDia[0] && t.porDia[0].visitantes === 2,
    'el resumen por dia tampoco los cuenta dos veces');

  /* ── 7c · el informe de negocio ──────────────────────────── */
  console.log('\nEl informe a gerencia');

  const inf = db.informe({ desde: hoyDia, hasta: hoyDia });
  comprobar(inf.dinero.cobros.total > 0,
    `el informe recoge lo cobrado (${inf.dinero.cobros.n} cobro(s))`);
  comprobar(inf.comprobantes.porTipo.length > 0, 'y los comprobantes emitidos');
  comprobar(inf.ncf.length === 2, 'y cuantos NCF quedan de las que el sitio emite');
  comprobar(inf.trafico.unicos === 2, 'y el trafico, con el mismo criterio');

  const correo = require('./correo.js');
  comprobar(correo.BUZONES.gerencia === 'gerencia@inversionesxzt.com',
    'el informe va a gerencia@inversionesxzt.com');
  comprobar(correo.BUZONES.facturacion === 'facturacion@mercamaquinarias.com',
    'con copia a facturacion@mercamaquinarias.com');

  /* ── 7d · los servicios que hoy no se ofrecen ───────────── */
  console.log('\nLos servicios apagados');

  const servicios = require('../assets/servicios.js');
  comprobar(!servicios.seOfrece('transporte') && !servicios.seOfrece('financiamiento'),
    'transporte y financiamiento estan apagados');
  comprobar(servicios.seOfrece('alquiler') && servicios.seOfrece('importacion'),
    'alquiler e importacion siguen encendidos');

  /* Por la API no se puede pedir un servicio que no se presta: antes
     se aceptaba, se mandaba el correo y se daba un numero de
     referencia, y alguien se quedaba esperando una cotizacion que no
     iba a llegar nunca. */
  const pideTransporte = await pedir({
    metodo: 'POST',
    url: '/api/solicitudes',
    cuerpo: {
      servicio: 'transporte',
      nombre: 'Alguien con un camion',
      telefono: '8095551111',
      correo: 'alguien@ejemplo.test',
    },
    cabeceras: { 'cf-connecting-ip': '201.3.3.3' },
  });
  comprobar(pideTransporte.codigo === 400,
    `no se admite una solicitud de transporte (fue ${pideTransporte.codigo})`);

  const pideAlquiler = await pedir({
    metodo: 'POST',
    url: '/api/solicitudes',
    cuerpo: {
      servicio: 'alquiler',
      nombre: 'Alguien con una obra',
      telefono: '8095552222',
      correo: 'otro@ejemplo.test',
    },
    cabeceras: { 'cf-connecting-ip': '201.3.3.4' },
  });
  comprobar(pideAlquiler.codigo === 201, 'y si una de alquiler, que si se ofrece');

  /* Que el codigo siga ahi, apagado y no borrado: es lo que hace que
     encenderlos mas adelante sea una linea y no un mes. */
  comprobar(fs.existsSync(path.join(__dirname, '..', 'transporte.html'))
    && fs.existsSync(path.join(__dirname, '..', 'financiamiento.html')),
    'las paginas siguen en el repositorio, listas para volver');
  comprobar(servicios.paginasApagadas().length === 2,
    'y el servidor sabe cuales no debe servir');

  /* ── 8 · las secuencias que se vigilan ───────────────────── */
  console.log('\nEl aviso de comprobantes fiscales');
  const vigiladas = db.secuenciasNcf()
    .filter((s) => s.activa && s.usa_sitio)
    .map((s) => s.tipo);
  comprobar(vigiladas.includes('B01') && vigiladas.includes('B04'),
    `se vigilan las que el sitio emite: ${vigiladas.join(', ')}`);
  comprobar(!vigiladas.includes('B13') && !vigiladas.includes('B15'),
    'y no las que consume el contador por fuera');
  comprobar(facturas.secuenciasBajas().length === 0,
    'con las secuencias recien cargadas no avisa de nada');

  /* ── 9 · un cupo, un anuncio ─────────────────────────────── */
  /* Marcar vendido libera el cupo; publicar otro lo ocupa; reactivar el
     primero daba dos anuncios por un cupo, repetible. La API aceptaba
     cualquier estado de partida y ninguna prueba nombraba 'vendido'. */
  console.log('\nReactivar un anuncio vendido');
  const { idUsuario: idListo } = db.crearCuenta({
    correo: 'listo@ejemplo.test',
    clave: 'UnaClaveLargaYSegura9',
    nombre: 'Anunciante con un cupo',
    telefono: '8095559876',
    tipo: 'particular',
  });
  const orgListo = db.organizacionDe(idListo);
  const unCupo = db.comprarCupos({
    idOrg: orgListo.id, idPlan: 'estandar', cupo: 1, dias: 30,
    cobro: { subtotal: 0, itbis: 0, total: 0, referencia: 'PRUEBA-UN-CUPO' },
  });
  const equipo = (modelo) => {
    const r = db.crearAnuncio({
      idOrg: orgListo.id, usuarioId: idListo, idSuscripcion: unCupo.id,
      categoria: 'camiones', subcategoria: 'cam-volteo', marca: 'mack', modelo, anio: 2018,
      condicion: 'usado', provincia: 'santo-domingo', precio: 3000000, moneda: 'DOP',
      vence: db.sumarDias(30), fotos: [], telefonos: [],
    });
    return r.idAnuncio || r.id || r;
  };
  const galletaListo = { cookie: `te_sesion=${db.abrirSesion(idListo)}` };
  const estado = (id, valor) => pedir({ metodo: 'PATCH', url: `/api/anuncios/${id}`,
    cuerpo: { estado: valor }, cabeceras: galletaListo });

  const primero = equipo('granite');
  const vendido = await estado(primero, 'vendido');
  comprobar(vendido.codigo === 200, `marcar vendido responde 200 (fue ${vendido.codigo})`);
  const segundo = equipo('anthem');
  const reactivar = await estado(primero, 'activo');
  comprobar(reactivar.codigo === 409, `reactivarlo con el cupo ocupado se niega (fue ${reactivar.codigo})`);
  comprobar(db.anuncio(primero).estado === 'vendido', 'y el anuncio sigue vendido en la base');
  const aPausa = await estado(primero, 'pausado');
  comprobar(aPausa.codigo === 409, `pausarlo tampoco cuela: pausado tambien ocupa (fue ${aPausa.codigo})`);

  await estado(segundo, 'retirado');
  const ahoraSi = await estado(primero, 'activo');
  comprobar(ahoraSi.codigo === 200 && db.anuncio(primero).estado === 'activo',
    `con el cupo libre, reactivarlo si se puede (fue ${ahoraSi.codigo})`);
  const retiradoVuelve = await estado(segundo, 'activo');
  comprobar(retiradoVuelve.codigo === 409, `un retirado tampoco vuelve sin cupo (fue ${retiradoVuelve.codigo})`);

  const pausa = await estado(primero, 'pausado');
  const vuelve = await estado(primero, 'activo');
  comprobar(pausa.codigo === 200 && vuelve.codigo === 200,
    'pausar y reactivar con el cupo lleno sigue funcionando: no cambia lo ocupado');
  const ocupados = db.suscripcionesDe(orgListo.id).find((s) => s.id === unCupo.id);
  comprobar(ocupados && ocupados.ocupados === 1, `al final, un cupo y un anuncio que lo ocupa (${ocupados && ocupados.ocupados})`);

  const ajenaPatch = await pedir({ metodo: 'PATCH', url: `/api/anuncios/${primero}`,
    cuerpo: { estado: 'vendido' }, cabeceras: { cookie: `te_sesion=${db.abrirSesion(idCurioso)}` } });
  comprobar(ajenaPatch.codigo === 404, `otra cuenta no puede cambiarle el estado (fue ${ajenaPatch.codigo})`);

  /* ── CSP: el iframe de CardNet solo con CardNet encendido ──
     La referencia es la CSP de antes de la fase 06, copiada LITERAL de
     tools/serve.js. Si alguien la "mejora" sin querer con CardNet
     apagado, esta sección lo dice: apagado debe ser byte a byte lo de
     siempre. Esta sección borra las MERCA_CARDNET* y las restaura al
     acabar, porque el resto del arnés no las toca. */
  console.log('\nCSP y CardNet');
  const cabeceras = require('./cabeceras.js');
  const CSP_DE_ANTES = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
  const entornoCardnet = {};
  Object.keys(process.env).filter((k) => k.startsWith('MERCA_CARDNET')).forEach((k) => {
    entornoCardnet[k] = process.env[k];
    delete process.env[k];
  });
  const limpiarCardnet = () => Object.keys(process.env)
    .filter((k) => k.startsWith('MERCA_CARDNET')).forEach((k) => { delete process.env[k]; });

  comprobar(cabeceras.politicaDeContenido() === CSP_DE_ANTES,
    'CSP apagada idéntica: sin variables, la cadena es la de antes de la fase');
  comprobar(cabeceras.CABECERAS_SEGURIDAD['Content-Security-Policy'] === CSP_DE_ANTES,
    'la constante CABECERAS_SEGURIDAD conserva la CSP apagada');
  process.env.MERCA_CARDNET = 'apagado';
  process.env.MERCA_CARDNET_LLAVE_PUB = 'pub-falsa';
  process.env.MERCA_CARDNET_LLAVE_PRIV = 'priv-falsa';
  comprobar(cabeceras.politicaDeContenido() === CSP_DE_ANTES,
    'MERCA_CARDNET=apagado, aun con llaves, deja la CSP de antes');
  limpiarCardnet();
  process.env.MERCA_CARDNET = 'lab';
  comprobar(cabeceras.politicaDeContenido() === CSP_DE_ANTES,
    'lab sin llaves sigue apagado: la CSP no cambia');

  process.env.MERCA_CARDNET_LLAVE_PUB = 'pub-falsa';
  process.env.MERCA_CARDNET_LLAVE_PRIV = 'priv-falsa';
  const cspLab = cabeceras.politicaDeContenido();
  comprobar(cspLab === CSP_DE_ANTES.replace("media-src 'self' blob:",
    "media-src 'self' blob:; frame-src https://labservicios.cardnet.com.do"),
  'lab con las dos llaves: solo se inserta frame-src del origen de lab tras media-src');
  comprobar(cspLab.includes("script-src 'self';") && !/script-src[^;]*cardnet/.test(cspLab),
    "encendido, script-src sigue siendo 'self' (el script de CardNet no entra en nuestro origen)");
  comprobar(cspLab.includes("frame-ancestors 'none'"), "encendido, frame-ancestors 'none' sigue igual");
  comprobar(cabeceras.cabecerasDe({}, { produccion: false })['Content-Security-Policy'] === cspLab,
    'cabecerasDe recalcula la política en cada llamada: encender cambia la cabecera sin recargar');

  limpiarCardnet();
  process.env.MERCA_CARDNET = 'produccion';
  process.env.MERCA_CARDNET_LLAVE_PUB = 'pub-falsa';
  process.env.MERCA_CARDNET_LLAVE_PRIV = 'priv-falsa';
  comprobar(cabeceras.politicaDeContenido().includes('frame-src https://servicios.cardnet.com.do;'),
    'produccion con las dos llaves: frame-src del origen de produccion');

  limpiarCardnet();
  comprobar(cabeceras.cabecerasDe({}, { produccion: false })['Content-Security-Policy'] === CSP_DE_ANTES,
    'apagar de nuevo devuelve la CSP de antes sin recargar el módulo');

  const sinHsts = cabeceras.cabecerasDe({}, { produccion: false });
  comprobar(sinHsts['X-Content-Type-Options'] === 'nosniff' && sinHsts['X-Frame-Options'] === 'DENY'
    && sinHsts['Referrer-Policy'] === 'strict-origin-when-cross-origin'
    && sinHsts['Permissions-Policy'] === 'camera=(), microphone=(), geolocation=(), payment=()'
    && Object.keys(sinHsts).length === 5,
  'las otras cabeceras de seguridad son las de siempre y no hay HSTS fuera de producción');
  const httpsAntes = process.env.MERCA_HTTPS;
  process.env.MERCA_HTTPS = '1';
  comprobar(cabeceras.cabecerasDe({}, { produccion: true })['Strict-Transport-Security']
    === 'max-age=31536000; includeSubDomains', 'con produccion y MERCA_HTTPS=1 sigue el HSTS');
  comprobar(!('Strict-Transport-Security' in cabeceras.cabecerasDe({}, { produccion: false })),
    'sin produccion no hay HSTS aunque MERCA_HTTPS=1');
  if (httpsAntes === undefined) delete process.env.MERCA_HTTPS; else process.env.MERCA_HTTPS = httpsAntes;
  comprobar(cabeceras.cabecerasDe({ 'X-Otra': 'a' })['X-Otra'] === 'a', 'las cabeceras extra se conservan');
  Object.assign(process.env, entornoCardnet);

  /* ── Escrituras desde otro sitio (auditoría 2026-10) ─────── */
  /* La cookie SameSite=Lax ya frenaba el CSRF con sesión, pero no el de
     inicio de sesión: un formulario de otro sitio (text/plain con forma de
     JSON) mandaba a /api/cuenta/verificar la cuenta y el código del
     atacante, y el navegador de la víctima quedaba dentro de la cuenta del
     atacante, donde publicaría sus datos. Una escritura cuyo Origin no es
     el propio sitio se rechaza; sin Origin (servidores, pruebas) sigue. */
  console.log('\nEscrituras que vienen de otro sitio');
  const verificarDesde = (origin) => pedir({
    metodo: 'POST', url: '/api/cuenta/verificar',
    cuerpo: { correo: 'victima@ejemplo.test', tipo: 'acceso', codigo: '000000' },
    cabeceras: { host: 'mercamaquinarias.com', 'cf-connecting-ip': '7.7.7.7', ...(origin ? { origin } : {}) },
  });
  let csrf = await verificarDesde('https://sitio-malo.example');
  comprobar(csrf.codigo === 403, `Origin ajeno: 403 (${csrf.codigo})`);
  csrf = await verificarDesde('null');
  comprobar(csrf.codigo === 403, `Origin «null» (iframe aislado): 403 (${csrf.codigo})`);
  csrf = await verificarDesde('https://mercamaquinarias.com');
  comprobar(csrf.codigo === 400, `el propio sitio llega a la ruta (${csrf.codigo})`);
  csrf = await verificarDesde(null);
  comprobar(csrf.codigo === 400, `sin Origin (un servidor) también (${csrf.codigo})`);
  const lectura = await pedir({ url: '/api/anuncios', cabeceras: { host: 'mercamaquinarias.com', origin: 'https://sitio-malo.example' } });
  comprobar(lectura.codigo === 200, 'una lectura desde otro sitio no se toca');
  const aviso = await pedir({
    metodo: 'POST', url: '/api/pagos/cardnet/notificacion', cuerpo: {},
    cabeceras: { host: 'mercamaquinarias.com', origin: 'https://lab.cardnet.com.do' },
  });
  comprobar(aviso.codigo !== 403, `la notificación de CardNet no pasa por esta guarda (${aviso.codigo})`);

  /* ── La cuota de correo (auditoría 2026-10) ─────────────── */
  /* Si Brevo se agota dejan de salir los códigos de acceso y los
     comprobantes de todo el sitio. Dos grifos abiertos: los topes por IP
     usaban la IPv6 entera, y todo cliente tiene un /64 (2^64 direcciones),
     así que 100 altas desde un /64 eran 100 correos a direcciones ajenas;
     y /api/eventos, sin sesión, mandaba un «Alguien pidió su contacto»
     por evento con solo cambiar el User-Agent. */
  console.log('\nLa cuota de correo: topes por /64 y avisos de contacto');
  const alta = (n, ip) => pedir({
    metodo: 'POST', url: '/api/cuenta/registro',
    cuerpo: { correo: `seis-${n}@ejemplo.test`, clave: 'ClaveLargaDePrueba9', nombre: 'Seis Prueba', telefono: '8095550000', tipo: 'particular' },
    cabeceras: { 'cf-connecting-ip': ip },
  });
  const codigosAltas = [];
  for (let n = 1; n <= 6; n++) codigosAltas.push((await alta(n, `2001:db8:aa:1::${n}`)).codigo);
  comprobar(codigosAltas[5] === 429, `seis altas desde seis direcciones del mismo /64: la sexta es 429 (${codigosAltas.join(',')})`);
  const otroBloque = await alta(7, '2001:db8:aa:2::1');
  comprobar(otroBloque.codigo !== 429, `otro /64 estrena su propia cuenta (${otroBloque.codigo})`);
  const enLargo = await alta(8, '2001:0db8:00aa:0001:0000:0000:0000:0009');
  comprobar(enLargo.codigo === 429, `la misma red escrita sin abreviar cuenta igual (${enLargo.codigo})`);

  const correoMod = require('./correo.js');
  const avisarReal = correoMod.enviarContactoRecibido;
  let avisosContacto = 0;
  correoMod.enviarContactoRecibido = () => { avisosContacto++; return Promise.resolve({ entregado: true }); };
  try {
    for (let n = 1; n <= 10; n++) {
      await pedir({
        metodo: 'POST', url: '/api/eventos', cuerpo: { anuncio: idAnuncio, tipo: 'telefono' },
        cabeceras: { 'cf-connecting-ip': `2001:db8:bb:1::${n}`, 'user-agent': `navegador-${n}` },
      });
    }
    comprobar(avisosContacto === 1, `diez contactos desde un /64 con diez User-Agent: un solo correo al dueño (${avisosContacto})`);
    for (let n = 1; n <= 15; n++) {
      await pedir({
        metodo: 'POST', url: '/api/eventos', cuerpo: { anuncio: idAnuncio, tipo: 'whatsapp' },
        cabeceras: { 'cf-connecting-ip': `203.0.113.${n}`, 'user-agent': 'navegador' },
      });
    }
    comprobar(avisosContacto <= 10, `quince personas distintas en un día: como mucho diez correos por anuncio (${avisosContacto})`);

    const otro = db.crearAnuncio({
      idOrg: org.id, usuarioId: idUsuario, categoria: 'camiones', subcategoria: 'cam-volteo',
      marca: 'peterbilt', modelo: '567', anio: 2019, condicion: 'usado', usoValor: 1, usoUnidad: 'km',
      descripcion: 'Borrador para la prueba de eventos.', provincia: 'santo-domingo', precio: 100000,
      moneda: 'DOP', vence: db.sumarDias(30), telefonos: [{ numero: '(809) 555-1234', tipo: 'ambos', nota: null }],
    });
    const idOtro = otro.idAnuncio || otro.id || otro;
    db.abrir().prepare("UPDATE anuncios SET estado = 'borrador' WHERE id = ?").run(idOtro);
    const antes = avisosContacto;
    const enBorrador = await pedir({
      metodo: 'POST', url: '/api/eventos', cuerpo: { anuncio: idOtro, tipo: 'telefono' },
      cabeceras: { 'cf-connecting-ip': '198.51.100.77' },
    });
    comprobar(enBorrador.codigo === 202 && enBorrador.datos.contado === false && avisosContacto === antes,
      `un evento sobre un anuncio que no está activo ni cuenta ni avisa (${enBorrador.codigo}, contado=${enBorrador.datos && enBorrador.datos.contado})`);
  } finally {
    correoMod.enviarContactoRecibido = avisarReal;
  }

  console.log(`\n${bien} bien, ${mal} mal\n`);
  process.exit(mal ? 1 : 0);
})();
