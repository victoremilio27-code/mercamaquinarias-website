/* Ejecutar con:  node tools/prueba-chat.js

   Comprueba el cliente de Anthropic sin gastar una llamada real:
   sustituye https.request por un doble que captura lo que sale y
   devuelve lo que se le diga. */
const https = require('https');
const { EventEmitter } = require('events');

const fallos = [];
const ok = [];
const comprobar = (c, t) => (c ? ok : fallos).push(t);

let capturado = null;
let guion = [];

https.request = (opciones, alLlegar) => {
  const req = new EventEmitter();
  let cuerpo = '';
  req.write = (t) => { cuerpo += t; };
  req.destroy = () => {};
  req.end = () => {
    capturado = { opciones, cuerpo: JSON.parse(cuerpo) };
    const paso = guion.shift() || { estado: 200, datos: {} };
    setImmediate(() => {
      if (paso.red) { req.emit('error', new Error(paso.red)); return; }
      const res = new EventEmitter();
      res.statusCode = paso.estado;
      alLlegar(res);
      res.emit('data', JSON.stringify(paso.datos));
      res.emit('end');
    });
  };
  return req;
};

process.env.ANTHROPIC_API_KEY = 'sk-ant-de-mentira';
const chat = require('./chat.js');

const respuestaBuena = (txt) => ({ estado: 200, datos: { stop_reason: 'end_turn', content: [{ type: 'text', text: txt }] } });

(async () => {
  /* ── 1. Forma de la petición ──────────────────────────── */
  guion = [respuestaBuena('Se compran cupos en Planes.')];
  let r = await chat.conversar([{ role: 'user', content: '¿Cómo publico?' }]);

  comprobar(r.ok && r.texto === 'Se compran cupos en Planes.', 'devuelve el texto de la respuesta');

  const { opciones, cuerpo } = capturado;
  comprobar(opciones.hostname === 'api.anthropic.com' && opciones.path === '/v1/messages',
    `apunta a ${opciones.hostname}${opciones.path}`);
  comprobar(opciones.headers['anthropic-version'] === '2023-06-01', 'manda anthropic-version');
  comprobar(opciones.headers['x-api-key'] === 'sk-ant-de-mentira', 'manda la clave en x-api-key');
  comprobar(!JSON.stringify(cuerpo).includes('sk-ant'), 'la clave NO va en el cuerpo');

  comprobar(cuerpo.model === 'claude-sonnet-5', `modelo: ${cuerpo.model}`);
  comprobar(cuerpo.thinking && cuerpo.thinking.type === 'disabled', 'pensamiento apagado (latencia)');
  comprobar(cuerpo.output_config && cuerpo.output_config.effort === 'low', 'esfuerzo bajo');
  comprobar(cuerpo.max_tokens === 800, `max_tokens: ${cuerpo.max_tokens}`);
  comprobar(!('temperature' in cuerpo) && !('top_p' in cuerpo) && !('top_k' in cuerpo),
    'sin temperature/top_p/top_k (Sonnet 5 los rechaza)');
  comprobar(!('budget_tokens' in (cuerpo.thinking || {})), 'sin budget_tokens (400 en Sonnet 5)');
  comprobar(Array.isArray(cuerpo.system) && cuerpo.system[0].cache_control
    && cuerpo.system[0].cache_control.type === 'ephemeral', 'el prompt del sistema va cacheado');
  comprobar(cuerpo.system[0].text.length > 4000,
    `prompt del sistema: ${cuerpo.system[0].text.length} caracteres (supera el mínimo de caché)`);
  comprobar(cuerpo.messages[cuerpo.messages.length - 1].role === 'user', 'el último turno es del usuario');
  comprobar(!cuerpo.messages.some((m) => m.role === 'system'), 'el prompt del sistema no va en messages');

  /* El prompt tiene que llevar las dos vías de contacto y los ejemplos. */
  const sis = cuerpo.system[0].text;
  comprobar(sis.includes('ayuda@mercamaquinarias.com') && sis.includes('ventas@mercamaquinarias.com'),
    'el prompt lleva los dos correos');
  comprobar(!/\(809\)/.test(sis), 'el prompt NO lleva teléfono: no hay');
  comprobar(/NO ofrece el servicio de transporte/.test(sis)
    && /NO ofrece el directorio de financiamiento/.test(sis),
    'el prompt dice que transporte y financiamiento no se ofrecen');

  /* Y que no se contradiga a sí mismo, que es peor que callarse.
     Arriba definía la empresa como «tres servicios propios, uno de
     ellos un directorio de financiamiento» y abajo negaba los dos
     retirados: preguntado por «¿qué servicios tienen?», el modelo leía
     la definición y ofrecía lo que la empresa nunca ha prestado. */
  comprobar(!/tres servicios propios/.test(sis),
    'el prompt ya no define la empresa por tres servicios');
  comprobar(!/directorio de financiamiento: alquiler|importación y un directorio/.test(sis),
    'ni presenta el financiamiento como algo que se ofrece');
  comprobar(!/El transporte se cotiza aparte/.test(sis),
    'ni dice que se cotice un transporte que no se presta');
  comprobar((sis.match(/DENTRO de alcance/g) || []).length === 1
    && (sis.match(/FUERA de alcance/g) || []).length === 1, 'el prompt separa dentro y fuera de alcance');
  comprobar(!/RD\$0\b/.test(sis), 'el plan gratis no se anuncia como «RD$0»');
  /* Depende del calendario: la promoción del Estándar terminó el
     2026-11-30 y desde entonces la prueba fallaba en todas las ramas.
     Se comprueba lo que toca según la base que lee el asistente. */
  const hayGratis = require('./db').planes().some((p) => p.precio_vigente === 0);
  comprobar(hayGratis ? /SIN COSTO/.test(sis) : !/SIN COSTO/.test(sis),
    hayGratis ? 'el plan gratis se anuncia como sin costo' : 'sin promoción vigente, ningún plan se anuncia sin costo');

  /* Oleada 7: las funciones que ya existen en el sitio también tienen que
     estar en el contexto del asistente, con la ruta donde se usan. */
  ['/guardados.html', '/equipos.html', '/panel.html', '/alertas.html', '/equipo.html', '/estafas.html']
    .forEach((ruta) => comprobar(sis.includes(ruta), `el prompt incluye la ruta ${ruta}`));
  comprobar(/Guardar esta búsqueda/.test(sis) && /Mis alertas/.test(sis)
    && /enlace del propio correo/.test(sis),
  'explica guardar una búsqueda, recibir el aviso y darse de baja desde el correo');
  comprobar(/especificaciones disponibles/.test(sis) && /por implemento/.test(sis),
    'explica los filtros técnicos del catálogo');
  comprobar(/PDF e imágenes JPG, PNG o WebP/.test(sis) && /4 MB cada archivo/.test(sis)
    && /4 documentos/.test(sis) && /10 MB por anuncio/.test(sis) && /dueño del anuncio/.test(sis),
  'explica quién adjunta documentos y sus tipos y topes');
  comprobar(/solo muestra teléfonos confirmados/.test(sis) && /Señales de estafa/.test(sis),
    'explica los contactos verificados y enlaza la guía de estafas');
  comprobar(/Eliminar mi cuenta/.test(sis) && /comprobantes fiscales y los pagos se conservan/.test(sis)
    && /pierde los días/.test(sis), 'explica el alcance de eliminar la cuenta');
  comprobar(/7, 3 y 1 día/.test(sis) && /Renovar anuncio/.test(sis) && /Renovar plan/.test(sis),
    'explica los avisos de vencimiento y cómo renovar');
  comprobar(!/(?:809|829|849)[- .]?\d{3}[- .]?\d{4}/.test(sis),
    'el prompt no contiene ningún teléfono dominicano completo');

  const cardnetAntes = Object.fromEntries(Object.entries(process.env)
    .filter(([nombre]) => nombre.startsWith('MERCA_CARDNET')));
  try {
    Object.keys(process.env).filter((nombre) => nombre.startsWith('MERCA_CARDNET'))
      .forEach((nombre) => { delete process.env[nombre]; });
    const cardnetApagado = chat.sistema();
    comprobar(/por ahora el pago se hace por transferencia bancaria/i.test(cardnetApagado)
      && !/puede pagar con tarjeta/i.test(cardnetApagado),
    'CardNet apagado: solo ofrece pagar por transferencia');

    process.env.MERCA_CARDNET = 'lab';
    process.env.MERCA_CARDNET_LLAVE_PUB = 'publica-de-prueba';
    process.env.MERCA_CARDNET_LLAVE_PRIV = 'privada-de-prueba';
    const cardnetEncendido = chat.sistema();
    comprobar(/puede pagar con tarjeta mediante CardNet/i.test(cardnetEncendido)
      && /transferencia bancaria/.test(cardnetEncendido),
    'CardNet encendido: ofrece tarjeta y transferencia');
  } finally {
    Object.keys(process.env).filter((nombre) => nombre.startsWith('MERCA_CARDNET'))
      .forEach((nombre) => { delete process.env[nombre]; });
    Object.assign(process.env, cardnetAntes);
  }

  const servicios = require('../assets/servicios.js');
  comprobar(!servicios.seOfrece('transporte') && !servicios.seOfrece('financiamiento')
    && /NO ofrece el servicio de transporte/.test(sis)
    && /NO ofrece el directorio de financiamiento/.test(sis),
  'mientras los interruptores están apagados, no ofrece transporte ni financiamiento');

  /* Fase 10.1: las cuentas. Cada camino con su sitio exacto, y el límite
     de lo que el asistente jamás hace desde el chat. */
  comprobar(/«Olvidé mi contraseña»/.test(sis) && /Olvidó la contraseña/.test(sis),
    'el prompt manda a «Olvidé mi contraseña» a quien olvidó la contraseña');
  comprobar(/«Seguridad de la cuenta»/.test(sis) && /Panel/.test(sis),
    'el prompt manda a «Seguridad de la cuenta» del Panel a quien quiere cambiar correo o contraseña con sesión');
  comprobar(/«¿Ya no tiene acceso a su correo\?»/.test(sis) && /72 horas/.test(sis) && /correo antiguo/.test(sis),
    'el prompt explica el formulario de acceso perdido: revisión del personal, 72 horas y aviso al correo antiguo');
  comprobar(/«No fui yo»/.test(sis) && /7 días/.test(sis),
    'el prompt manda al enlace «No fui yo» (7 días) ante un cambio de correo que no se hizo');
  comprobar(/NUNCA cambias un correo ni recuperas una cuenta/.test(sis) && /NUNCA pides contraseñas ni códigos/.test(sis),
    'el prompt prohíbe cambiar correos, recuperar cuentas y pedir contraseñas o códigos desde el chat');

  /* Fase 10.2: el celular y el SMS. Con MERCA_SMS apagado el asistente no
     promete códigos por SMS; encendido, explica los caminos nuevos. En los
     dos casos sigue sin teléfono de soporte y sin pedir códigos. */
  const smsAntes = process.env.MERCA_SMS;
  try {
    delete process.env.MERCA_SMS;
    const apagado = chat.sistema();
    process.env.MERCA_SMS = 'archivo';
    const encendido = chat.sistema();
    comprobar(/Los códigos por SMS todavía no están disponibles/.test(apagado),
      'SMS apagado: el asistente dice que los códigos por SMS todavía no están disponibles');
    comprobar(!/código por SMS/.test(apagado), 'SMS apagado: no promete «código por SMS»');
    comprobar(/equipo nuevo/.test(encendido) && /código por SMS/.test(encendido) && /Seguridad de la cuenta/.test(encendido),
      'SMS encendido: explica elegir correo o SMS desde un equipo nuevo y el cambio de correo en Seguridad de la cuenta');
    comprobar(!/el correo de la cuenta y su celular/.test(encendido)
      && !/durante 72 horas después de usar un código por SMS/.test(encendido)
      && !/En «Olvidé mi contraseña» puede elegir/.test(encendido),
      'SMS encendido: no ofrece recuperar con correo + celular, ni las 72 h tras un SMS, ni «Olvidé mi contraseña» por SMS');
    comprobar(!/todavía no están disponibles/.test(encendido),
      'SMS encendido: ya no dice que los códigos por SMS no estén disponibles');
    for (const [estado, p] of [['apagado', apagado], ['encendido', encendido]]) {
      comprobar(/celular/.test(p) && /Seguridad de la cuenta/.test(p),
        `SMS ${estado}: el prompt habla del celular y de «Seguridad de la cuenta»`);
      comprobar(/cambio de contraseña que no hizo[^\n]*«No fui yo»/.test(p),
        `SMS ${estado}: manda al «No fui yo» ante un cambio de contraseña que no se hizo`);
      comprobar(/No hay teléfono de soporte/.test(p) && !/\(809\)/.test(p),
        `SMS ${estado}: sigue sin teléfono de soporte`);
      comprobar(/NUNCA pides contraseñas ni códigos/.test(p),
        `SMS ${estado}: sigue prohibido pedir contraseñas o códigos`);
    }
  } finally {
    if (smsAntes === undefined) delete process.env.MERCA_SMS;
    else process.env.MERCA_SMS = smsAntes;
  }

  /* El asistente anuncia el precio FINAL —el mismo que cobra
     `precioCompra`/`desglose`—, nunca la base ni el 3 % de ajuste. Lo
     esperado se calcula aquí con el mismo módulo que usa chat.js, no a
     mano: si algún día la fórmula cambia, esta prueba cambia con ella
     en vez de quedarse comprobando un número fijo. */
  const db = require('./db');
  const precios = require('../assets/precios.js');
  const pesosProbeta = (n) => `RD$${Math.round(n).toLocaleString('en-US')}`;

  comprobar(/ITBIS incluido/.test(sis), 'el prompt dice «ITBIS incluido»');

  /* Modelo de la 05.4 (D-16): ya no se venden «cupos». El asistente
     cuenta los dos caminos —el particular paga cada publicación, la
     empresa contrata publicaciones activas— y las reglas de capacidad. */
  comprobar(!/cupo/i.test(sis), 'el prompt no dice «cupo» en ninguna parte');
  comprobar(/particular/i.test(sis) && /publicaciones activas/.test(sis),
    'el prompt explica los dos caminos: particular y publicaciones activas de la empresa');
  comprobar(/no se cobra/i.test(sis), 'el prompt dice que una de cada cinco no se cobra');
  comprobar(/prorrate|d[ií]as que (queden|quedan)/i.test(sis), 'el prompt dice que ampliar se prorratea');
  comprobar(/Pausar NO (la )?libera/i.test(sis) && /vendido/.test(sis),
    'el prompt dice que pausar no libera y vender sí');

  /* Solo se mira la sección de tarifas (la que arma `tarifas()`, con
     líneas «- Nombre: precio. Hasta N fotos…»): el resto del prompt ya
     habla de «comisión» al describir el costo de importar un equipo
     (subasta o dealer de origen), que no tiene nada que ver con el
     ajuste del 3 % de esta plataforma y no hay que tocarlo. */
  const lineasTarifas = sis.split('\n').filter((l) => /^- .+: .+\. Hasta \d/.test(l)).join('\n');
  comprobar(lineasTarifas.length > 0, 'se encontraron las líneas de tarifas en el prompt');
  comprobar(!/ajuste|comisi[oó]n|\+ ?3 ?%/i.test(lineasTarifas),
    'las tarifas no nombran el ajuste, la comisión ni el 3 %');

  db.planes().filter((p) => !p.solo_dealer).forEach((p) => {
    if (p.precio_vigente > 0) {
      const total = precios.desglose(p.precio_vigente).total;
      comprobar(sis.includes(pesosProbeta(total)), `${p.nombre}: el prompt anuncia el total ${pesosProbeta(total)}`);
      comprobar(!sis.includes(`${pesosProbeta(p.precio_vigente)} por publicación`),
        `${p.nombre}: el prompt NO anuncia la base ${pesosProbeta(p.precio_vigente)} por publicación`);
      comprobar(sis.includes(`${pesosProbeta(total)} por publicación de 30 días`),
        `${p.nombre}: el total se dice «por publicación de 30 días»`);
    } else if (p.precio_normal) {
      const totalNormal = precios.desglose(p.precio_normal).total;
      comprobar(sis.includes(pesosProbeta(totalNormal)),
        `${p.nombre} (promoción): el prompt anuncia el total normal ${pesosProbeta(totalNormal)}`);
    }
  });

  /* La caché exige que el prompt no cambie entre peticiones. */
  guion = [respuestaBuena('otra')];
  await chat.conversar([{ role: 'user', content: 'otra' }]);
  comprobar(capturado.cuerpo.system[0].text === sis,
    'el prompt es idéntico entre peticiones (si no, la caché no sirve de nada)');

  /* ── 2. Fallos ────────────────────────────────────────── */
  guion = [{ estado: 200, datos: { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] } }];
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(!r.ok && r.motivo === 'declinado', 'un 200 con stop_reason refusal se trata como fallo');

  guion = [{ estado: 429, datos: {} }, respuestaBuena('a la segunda')];
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(r.ok && r.texto === 'a la segunda', 'un 429 se reintenta');

  guion = [{ estado: 500, datos: {} }, respuestaBuena('recuperado')];
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(r.ok, 'un 500 se reintenta');

  let llamadas = 0;
  const contar = https.request;
  https.request = (...a) => { llamadas++; return contar(...a); };
  guion = [{ estado: 400, datos: { error: { message: 'malo' } } }, respuestaBuena('no debería llegar')];
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(!r.ok && llamadas === 1, `un 400 NO se reintenta (${llamadas} llamada)`);

  guion = [{ red: 'ECONNRESET' }, { red: 'ECONNRESET' }];
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(!r.ok && r.motivo === 'sin-respuesta', 'la red caída devuelve fallo, no excepción');

  const clave = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  r = await chat.conversar([{ role: 'user', content: 'x' }]);
  comprobar(!r.ok && r.motivo === 'sin-clave', 'sin clave devuelve fallo, no excepción');
  process.env.ANTHROPIC_API_KEY = clave;

  /* ── 3. Limpieza del historial que manda el navegador ─── */
  const L = chat.limpiarTurnos;

  comprobar(L('no es un array').error, 'rechaza lo que no es un array');
  comprobar(L([]).error, 'rechaza una conversación vacía');
  comprobar(L([{ rol: 'asistente', texto: 'hola' }]).error,
    'rechaza una conversación que no termina en el usuario');

  let t = L([{ rol: 'asistente', texto: 'hola' }, { rol: 'usuario', texto: '¿precio?' }]).turnos;
  comprobar(t.length === 1 && t[0].role === 'user', 'descarta los turnos previos al primero del usuario');

  t = L([{ rol: 'usuario', texto: 'a' }, { rol: 'usuario', texto: 'b' }]).turnos;
  comprobar(t.length === 1 && t[0].content === 'a\n\nb', 'funde dos turnos seguidos del usuario');

  // 41 alternos: empieza y termina en el usuario, como una conversación real.
  t = L(Array.from({ length: 41 }, (_, i) => ({ rol: i % 2 ? 'asistente' : 'usuario', texto: `m${i}` }))).turnos;
  comprobar(t.length <= chat.TURNOS_MAXIMOS, `recorta a ${t.length} turnos (tope ${chat.TURNOS_MAXIMOS})`);
  comprobar(t[0].role === 'user' && t[t.length - 1].role === 'user',
    'tras recortar, sigue empezando y acabando en el usuario');

  t = L([{ rol: 'usuario', texto: 'x'.repeat(5000) }]).turnos;
  comprobar(t[0].content.length === chat.LARGO_MAXIMO, `corta el mensaje a ${chat.LARGO_MAXIMO} caracteres`);

  t = L([{ rol: 'usuario', texto: '  hola  ' }, { rol: 'x', texto: '   ' }]).turnos;
  comprobar(t.length === 1 && t[0].content === 'hola', 'ignora los mensajes en blanco');

  ok.forEach((x) => console.log('  ok   ' + x));
  fallos.forEach((x) => console.log('  FALLA ' + x));
  console.log(`\n${ok.length} bien, ${fallos.length} mal.`);
  process.exit(fallos.length ? 1 : 0);
})();
