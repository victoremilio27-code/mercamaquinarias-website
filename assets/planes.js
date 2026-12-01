/* ═══════════════════════════════════════════════════════════
   MercaMaquinarias · Planes y precios

   EL ÚNICO SITIO DONDE SE COMPRA CAPACIDAD. Antes el cobro vivía
   dentro del asistente de publicación: el anunciante montaba la ficha
   entera y al final se encontraba un formulario de tarjeta. Quien ya
   tenía cupos pagados veía ese mismo paso otra vez y parecía que se le
   cobraba dos veces por lo mismo.

   Ahora el asistente no cobra nunca. Publicar ocupa un cupo; comprar
   cupos se hace aquí, y solo cuando hacen falta.

   ── Lo que se le enseña a cada quien ────────────────────────
   · Sin cuenta        → los niveles y sus precios.
   · Con cupos libres  → primero cuántos le quedan, y un atajo a
                         publicar. Nada de empujarle a comprar lo que
                         ya tiene.
   · Sin cupos libres  → ampliar los que ya tiene, prorrateado, o
                         contratar otro nivel. Nunca empezar de cero.
   ═══════════════════════════════════════════════════════════ */

let NIVELES_PLAN = [];
let MAS_CONTRATADO = null;
let MIS_CUPOS = [];
let EXENTA_PLAN = false;
let NIVEL_ELEGIDO = '';
let DIAS_PLAN = 30;
let CUPOS_PEDIDOS = 1;

/* 'capacidad': compra cupos para repartir entre varios equipos (el
   dealer de siempre, y quien pulsa "¿Vende como empresa?"). 'publicacion':
   paga la publicación de este equipo, uno a la vez (el particular y
   cualquier visitante sin sesión, D-01, D-15). Una cuenta exenta ve
   'capacidad' porque no paga nada de todos modos, y ahí sigue el
   lenguaje de cupos que ya conocía. */
let MODO_PLANES = 'publicacion';

const decidirModoPlanes = () => (esDealer() || EXENTA_PLAN || params().get('modo') === 'empresa'
  ? 'capacidad' : 'publicacion');

/* Cómo se cobra, según el servidor (`metodosPago` de /api/planes).
   Lo decide él y no esta página: con la transferencia encendida `demo`
   deja de existir para el comprador, y un navegador que mandara otro
   método recibiría un 400. Vacío hasta que responde. */
let METODOS_PAGO = [];

/* Pagos pedidos que todavía no se han confirmado (`pagosPendientes` de
   /api/membresias). Un pago en espera NO es un cupo: por eso se cuentan
   aparte y nunca se suman a MIS_CUPOS. */
let PAGOS_PENDIENTES = [];

/* A dónde vuelve después de contratar. Lo pone quien lo mandó aquí
   —el asistente, casi siempre— para poder devolverlo a su borrador. */
const destino = () => params().get('destino') || '';

/* El mismo destino, pero solo si es una página de este sitio. Sale de
   la URL, así que cualquiera puede fabricar un enlace con
   `destino=javascript:…`; pintado como href de un enlace, ese texto
   se ejecutaría al pulsarlo. */
const destinoPropio = () => (/^[a-z0-9-]+\.html(?:[?#]|$)/i.test(destino()) ? destino() : '');

const porTransferencia = () => METODOS_PAGO.includes('transferencia');

/* Tarjetas guardadas y texto de la renovación automática: solo llegan de
   GET /api/membresias con CardNet activo. Apagado quedan vacías y el
   selector de método no se pinta. */
let TARJETAS_PLAN = [];
let RENOVACION_PLAN = { disponible: false };
const guardarExtrasDeCardnet = (mios) => {
  if (!mios) return;
  TARJETAS_PLAN = Array.isArray(mios.tarjetas) ? mios.tarjetas : [];
  RENOVACION_PLAN = mios.renovacionAutomatica || { disponible: false };
};

/* Lo que está elegido en el selector del pedido: 'cardnet',
   'transferencia' o '' si el selector no está en pantalla. */
const metodoElegido = () => CardnetCaptura.leerMetodo($('#resumenPlan')).metodo || '';

/* Solo se paga por transferencia lo que cuesta algo. Una cuenta exenta
   o un pedido a RD$0 (la promoción del Estándar) sale aprobado al
   instante, igual que antes de la fase: prometerle unos datos
   bancarios que no van a llegar sería mentirle. Con el selector de
   tarjeta en pantalla, solo si eligió transferencia. */
const pagaPorTransferencia = (ped, elegido = metodoElegido()) => porTransferencia()
  && !EXENTA_PLAN && !!ped && ped.total > 0 && elegido !== 'cardnet';

/* El texto del botón de contratar según el método elegido. */
function textoBotonContratar(ped) {
  if (EXENTA_PLAN) return 'Activar sin costo';
  if (ped.total > 0 && metodoElegido() === 'cardnet') return `Pagar ${pesos(ped.total)} con tarjeta`;
  return pagaPorTransferencia(ped)
    ? `Pedir datos para transferir ${pesos(ped.total)}`
    : `Contratar por ${pesos(ped.total)}`;
}

/* Un 202 de las rutas de cobro. Durante la fase 3 el navegador lo
   trataba como una compra hecha —«Listo. Contrató…», vuelta al
   borrador y cupos que no existían— porque `demo` aprobaba siempre y
   nadie veía nunca uno. Con la transferencia es lo normal. */
const enEspera = (r) => !!(r && r.pago && r.pago.estado === 'pendiente');

const unitario = (n) => (n.precio_vigente != null ? n.precio_vigente : n.precio);

const nivel = (id) => NIVELES_PLAN.find((n) => n.id === id) || null;

function avisar(mensaje, ok = false) {
  const el = $('#avisoPlanes');
  if (!el) return;
  const caja = $('#estadoCuenta');
  if (mensaje) caja.hidden = false;
  el.hidden = !mensaje;
  el.textContent = mensaje || '';
  el.classList.toggle('acceso__aviso--ok', ok);
}

/* ── Lo que ya tiene ─────────────────────────────────────── */

/* La tarjeta de siempre: cuánto tiene, cuánto le queda y el atajo para
   ampliar. Es la del dealer, y la del particular exento o con
   `modo=empresa` en la URL. */
function tarjetaCupoCapacidad(m) {
  const dias = m.fin ? diasRestantes(m.fin) : null;
  const sig = m.anuncios_incluidos == null ? null : precioAmpliacion({
    precioUnitario: m.precio_unitario,
    cupoActual: m.anuncios_incluidos,
    cupoNuevo: m.anuncios_incluidos + 1,
    dias: m.dias_ciclo || 30,
    diasRestantes: dias ?? (m.dias_ciclo || 30),
  });

  return `<li class="membresia${m.libres === 0 ? ' membresia--llena' : ''}">
    <span class="membresia__cabeza">
      <b class="membresia__nivel">${esc(m.plan_nombre)}</b>
      <span class="membresia__vigencia">${m.fin ? `Quedan ${dias} ${dias === 1 ? 'día' : 'días'}` : 'Sin caducidad'}</span>
    </span>
    <span class="membresia__cupo num">${m.anuncios_incluidos == null
      ? `${m.ocupados} publicados · sin límite`
      : `${m.ocupados} de ${m.anuncios_incluidos} publicaciones activas permitidas · capacidad disponible: ${m.libres}`}</span>
    ${sig ? (sig.total === 0
      ? '<span class="membresia__gratis">La siguiente no le cuesta nada</span>'
      : `<span class="membresia__siguiente">Una publicación activa más: ${pesos(sig.total)} hasta su vencimiento</span>`) : ''}
    ${m.anuncios_incluidos == null ? '' : `
      <button type="button" class="btn btn--linea btn--chico" data-ampliar="${esc(m.id)}">
        Agregar publicaciones activas a ${esc(m.plan_nombre)}
      </button>`}
  </li>`;
}

/* Sin «Añadir cupos» ni «cupos libres»: el particular no reparte
   capacidad entre equipos, así que ampliar un plan no es una acción
   que se le pueda ofrecer aquí (D-15). Lo que le sobra de un plan ya
   pagado se usa publicando otro equipo, no comprando más capacidad. */
function tarjetaCupoPublicacion(m) {
  const dias = m.fin ? diasRestantes(m.fin) : null;
  const capacidad = m.anuncios_incluidos == null
    ? `${m.ocupados} publicados · sin límite`
    : `Capacidad para ${m.anuncios_incluidos} ${m.anuncios_incluidos === 1 ? 'equipo' : 'equipos'}, ${m.libres} ${m.libres === 1 ? 'disponible' : 'disponibles'}`;

  return `<li class="membresia${m.libres === 0 ? ' membresia--llena' : ''}">
    <span class="membresia__cabeza">
      <b class="membresia__nivel">${esc(m.plan_nombre)}</b>
      <span class="membresia__vigencia">${m.fin ? `Quedan ${dias} ${dias === 1 ? 'día' : 'días'}` : 'Sin caducidad'}</span>
    </span>
    <span class="membresia__cupo num">${esc(capacidad)}</span>
  </li>`;
}

function pintarMisCupos() {
  const caja = $('#estadoCuenta');
  if (!haySesion() || !MIS_CUPOS.length) { caja.hidden = true; return; }

  caja.hidden = false;
  const libres = MIS_CUPOS.reduce((n, m) => (m.libres === null ? n : n + m.libres), 0);
  const sinLimite = MIS_CUPOS.some((m) => m.libres === null);
  const capacidad = MODO_PLANES === 'capacidad';

  $('#misCupos').innerHTML = MIS_CUPOS
    .map(capacidad ? tarjetaCupoCapacidad : tarjetaCupoPublicacion).join('');

  /* Si le sobra capacidad, lo primero que ve es el atajo para usarla.
     Enseñarle precios a quien ya pagó es justo lo que hacía pensar que
     se le cobraba dos veces.

     T-05.2-19: antes `atajo.href` salía de `destino()` sin validar —
     un `?destino=javascript:...` en la URL se pintaba tal cual en el
     enlace. `destinoPropio()` solo deja pasar una página de este
     sitio (cierra el pendiente que quedó anotado en STATE para esta
     misma función). */
  const atajo = $('#btnVolverPublicar');
  if (libres > 0 || sinLimite) {
    atajo.hidden = false;
    atajo.textContent = destinoPropio() ? 'Volver a mi anuncio' : (capacidad ? 'Publicar un equipo' : 'Publicar otro equipo');
    atajo.href = destinoPropio() || 'publicar.html';
    avisar(capacidad
      ? (sinLimite
        ? 'Su cuenta publica sin límite. No necesita contratar nada.'
        : `Tiene capacidad disponible: ${libres} ${libres === 1 ? 'publicación activa' : 'publicaciones activas'}. Puede publicar sin pagar nada más.`)
      : 'Tiene capacidad disponible en su plan: puede publicar otro equipo sin pagar.', true);
  } else {
    atajo.hidden = true;
  }
}

/* ── Niveles ─────────────────────────────────────────────── */

function tarjetaNivel(n) {
  const elegido = n.id === NIVEL_ELEGIDO;
  const sugerido = n.id === MAS_CONTRATADO;
  /* Antes la tarjeta enseñaba el precio antes de ITBIS y el resumen lo
     desglosaba (auditoría §4.6); ahora la tarjeta ya enseña el precio
     final, sacado de la misma fórmula que cobra el servidor —nunca una
     multiplicación aparte que pudiera desajustarse del cobro real. */
  const total = precioCompra({ precioUnitario: unitario(n), cupo: 1, dias: DIAS_PLAN }).total;

  const rasgos = [
    `Hasta ${n.fotos_maximas} fotografías por equipo`,
    n.videos_maximos
      ? `${n.videos_maximos} ${n.videos_maximos === 1 ? 'video' : 'videos'} de 30 segundos por equipo`
      : null,
    n.destacado ? 'Distintivo Destacado y posición preferente' : 'Ficha técnica completa con horas y condición',
    n.destacado ? 'Aparece en la portada' : 'Contacto directo por teléfono y WhatsApp',
    n.perfil_publico ? 'Página pública de su empresa en el directorio' : null,
  ].filter(Boolean);

  return `<li>
    <label class="plan-op${elegido ? ' plan-op--elegido' : ''}${sugerido ? ' plan-op--sugerido' : ''}">
      <input type="radio" name="nivel" value="${esc(n.id)}"${elegido ? ' checked' : ''}>
      <span class="plan-op__cabeza">
        ${sugerido
          ? '<span class="plan-op__cinta">Más contratado</span>'
          : n.perfil_publico
            ? '<span class="plan-op__cinta plan-op__cinta--membresia">Con página propia</span>'
            : '<span class="plan-op__hueco" aria-hidden="true"></span>'}
        <span class="plan-op__nombre">${esc(n.nombre)}</span>
      </span>
      <span class="plan-op__precio num">${EXENTA_PLAN ? 'Sin costo' : pesos(total)}</span>
      <span class="plan-op__periodo">${EXENTA_PLAN || total === 0 ? `por equipo · ${DIAS_PLAN} días` : `por equipo · ${DIAS_PLAN} días · ITBIS incluido`}</span>
      <ul class="plan-op__incluye">
        ${rasgos.map((i) => `<li>${icono('i-check')} ${esc(i)}</li>`).join('')}
      </ul>
    </label>
  </li>`;
}

/* La misma tarjeta que tarjetaNivel, pero para quien paga UNA
   publicación y no un cupo: sin radio (no arma un pedido de varios
   niveles a la vez, D-01) y con un enlace que abre el asistente ya con
   el plan y los días elegidos. Sin el rasgo de "página pública": esa
   solo la usa un dealer aprobado, y aquí no hay ninguno. */
function tarjetaNivelPublicacion(n) {
  const sugerido = n.id === MAS_CONTRATADO;
  const total = precioCompra({ precioUnitario: unitario(n), cupo: 1, dias: DIAS_PLAN }).total;

  const rasgos = [
    `Hasta ${n.fotos_maximas} fotografías por equipo`,
    n.videos_maximos
      ? `${n.videos_maximos} ${n.videos_maximos === 1 ? 'video' : 'videos'} de 30 segundos por equipo`
      : null,
    n.destacado ? 'Distintivo Destacado y posición preferente' : 'Ficha técnica completa con horas y condición',
    n.destacado ? 'Aparece en la portada' : 'Contacto directo por teléfono y WhatsApp',
  ].filter(Boolean);

  const href = `publicar.html?plan=${encodeURIComponent(n.id)}&dias=${DIAS_PLAN}`;

  return `<li>
    <div class="plan-op${sugerido ? ' plan-op--sugerido' : ''}">
      <span class="plan-op__cabeza">
        ${sugerido
          ? '<span class="plan-op__cinta">Más contratado</span>'
          : '<span class="plan-op__hueco" aria-hidden="true"></span>'}
        <span class="plan-op__nombre">Publicación ${esc(n.nombre)}</span>
      </span>
      <span class="plan-op__precio num">${total === 0 ? 'Sin costo' : pesos(total)}</span>
      <span class="plan-op__periodo">${total === 0 ? `por publicación · ${DIAS_PLAN} días` : `por publicación · ${DIAS_PLAN} días · ITBIS incluido`}</span>
      <ul class="plan-op__incluye">
        ${rasgos.map((i) => `<li>${icono('i-check')} ${esc(i)}</li>`).join('')}
      </ul>
      <a class="btn btn--ambar plan-op__boton" href="${esc(href)}">Publicar con este plan</a>
    </div>
  </li>`;
}

function pintarTablaComparativa() {
  const capacidad = MODO_PLANES === 'capacidad';
  const filas = [
    ['Fotografías por equipo', (n) => `${n.fotos_maximas}`],
    // Antes esta fila decía «Sí» para todo plan destacado, cuando el
    // video no existía en el sitio: prometía algo que no se entregaba.
    ['Videos de 30 s por equipo', (n) => (n.videos_maximos ? `${n.videos_maximos}` : '—')],
    ['Distintivo Destacado', (n) => (n.destacado ? 'Sí' : '—')],
    ['Posición preferente en resultados', (n) => (n.destacado ? 'Sí' : '—')],
    ['Aparece en la portada', (n) => (n.destacado ? 'Sí' : '—')],
    ['Página pública de la empresa', (n) => (n.perfil_publico ? 'Sí' : '—')],
    ['Estadísticas de visitas y contactos', () => 'Sí'],
    // Para el particular esto no es un cupo que se reutiliza: es que
    // el plan sigue vivo y cubre otro equipo cuando venda el actual.
    [capacidad ? 'Capacidad reutilizable al vender' : 'Publicar otro equipo al vender, mientras dure el plan', () => 'Sí'],
  ];

  $('#tablaPlanes').innerHTML = `
    <thead>
      <tr>
        <th scope="col">Prestación</th>
        ${NIVELES_PLAN.map((n) => `<th scope="col">${esc(n.nombre)}</th>`).join('')}
      </tr>
    </thead>
    <tbody>
      ${filas.map(([rotulo, valor]) => `<tr>
        <th scope="row">${esc(rotulo)}</th>
        ${NIVELES_PLAN.map((n) => {
    const v = valor(n);
    return `<td class="${v === 'Sí' ? 'tabla-planes__si' : v === '—' ? 'tabla-planes__no' : 'num'}">${esc(v)}</td>`;
  }).join('')}
      </tr>`).join('')}
    </tbody>`;
}

/* ── Pedido ──────────────────────────────────────────────── */

function pedidoPlan() {
  const n = nivel(NIVEL_ELEGIDO);
  if (!n) return null;
  return {
    nivel: n,
    ...precioCompra({ precioUnitario: unitario(n), cupo: CUPOS_PEDIDOS, dias: DIAS_PLAN }),
  };
}

function pintarPedido() {
  const caja = $('#resumenPlan');
  const ped = pedidoPlan();
  if (!caja || !ped) return;

  /* `fechaLarga` de app.js recibe una fecha en formato AAAA-MM-DD y le
     añade la hora; pasarle un objeto Date daba «Invalid Date». */
  const vence = new Date();
  vence.setDate(vence.getDate() + DIAS_PLAN);
  const venceIso = vence.toISOString().slice(0, 10);

  /* Selector de método (tarjeta / transferencia): solo con CardNet
     activo y algo que pagar. Se conserva lo que ya eligió al repintar. */
  const conTarjeta = !EXENTA_PLAN && ped.total > 0 && METODOS_PAGO.includes('cardnet');
  const previo = conTarjeta ? CardnetCaptura.leerEstado(caja) : {};
  const elegidoAhora = conTarjeta ? (previo.metodo === 'transferencia' && porTransferencia() ? 'transferencia' : 'cardnet') : '';
  const selector = conTarjeta
    ? CardnetCaptura.selectorDeMetodo({
      metodos: METODOS_PAGO, tarjetas: TARJETAS_PLAN, renovacion: RENOVACION_PLAN, prefijo: 'plan', previo,
    })
    : '';

  caja.innerHTML = EXENTA_PLAN
    ? `<h3 class="pedido__titulo">Sin costo</h3>
       <p class="pedido__vacio">${icono('i-check')} Su cuenta publica sin pagar y sin límite de equipos.</p>`
    : `<h3 class="pedido__titulo">Resumen</h3>
       <dl class="pedido__lista">
         <div><dt>${esc(ped.nivel.nombre)} · ${ped.cupo} ${ped.cupo === 1 ? 'equipo' : 'equipos'}</dt></div>
         <div><dt>Vigencia</dt><dd class="num">${DIAS_PLAN} días · hasta el ${fechaLarga(venceIso)}</dd></div>
         ${ped.gratis ? `<div><dt>De regalo</dt><dd class="num">${ped.gratis}</dd></div>` : ''}
         <div class="pedido__total"><dt>Total · ITBIS incluido</dt><dd class="num">${pesos(ped.total)}</dd></div>
       </dl>
       ${selector}
       ${pagaPorTransferencia(ped, elegidoAhora)
    ? `<p class="pedido__metodo" data-texto-transferencia><b>Forma de pago: transferencia bancaria.</b> Le damos los datos y la referencia al confirmar; las publicaciones activas y su comprobante llegan cuando recibamos el ingreso.</p>`
    : (conTarjeta && porTransferencia()
      ? `<p class="pedido__metodo" data-texto-transferencia hidden><b>Forma de pago: transferencia bancaria.</b> Le damos los datos y la referencia al confirmar; las publicaciones activas y su comprobante llegan cuando recibamos el ingreso.</p>`
      : '')}`;

  $('#btnContratar').textContent = textoBotonContratar(ped);

  /* Qué se acepta al pulsar, junto al botón que lo acepta.
     Escondido en el pie no serviría: la advertencia tiene que estar
     donde se toma la decisión. */
  const boton = $('#btnContratar');
  if (boton && !document.querySelector('.pedido__legal')) {
    const aviso = document.createElement('p');
    aviso.className = 'pedido__legal';
    aviso.innerHTML = 'Al confirmar el pago acepta las '
      + '<a href="legal.html#contratacion" target="_blank" rel="noopener">Condiciones de contratación y pagos</a>, '
      + 'incluida la política de reembolso.';
    boton.insertAdjacentElement('afterend', aviso);
  }
}

/* La regla del uno gratis por cada cinco, contada sobre lo que acaba
   de teclear: decirle cuánto le falta para el siguiente es lo que la
   hace útil y no un adorno. */
function pintarRegla() {
  const el = $('#reglaCupos');
  if (EXENTA_PLAN) { el.hidden = true; return; }
  el.hidden = false;

  const gratis = cuposGratis(CUPOS_PEDIDOS);
  const faltan = CUPOS_POR_UNO_GRATIS - (CUPOS_PEDIDOS % CUPOS_POR_UNO_GRATIS);

  el.innerHTML = gratis > 0
    ? `${icono('i-check')} <span>${gratis === 1 ? 'Se le regala' : 'Se le regalan'} <b>${gratis} ${gratis === 1 ? 'publicación activa' : 'publicaciones activas'}</b>: paga ${cuposCobrados(CUPOS_PEDIDOS)} de ${CUPOS_PEDIDOS}.${faltan < CUPOS_POR_UNO_GRATIS ? ` Con ${faltan} más, otro gratis.` : ''}</span>`
    : `${icono('i-etiqueta')} <span>Una de cada ${CUPOS_POR_UNO_GRATIS} publicaciones activas no se cobra. Le ${faltan === 1 ? 'falta' : 'faltan'} <b>${faltan}</b> para que el siguiente no se cobre.</span>`;
}

/* Qué bloques de la página se ven, según MODO_PLANES. Se llama una
   sola vez al montar: nada en esta página cambia de modo sin
   recargarla (cambiar de modo es entrar por `?modo=empresa` o por
   `planes.html` a secas, D-01). */
function aplicarModo() {
  const capacidad = MODO_PLANES === 'capacidad';
  $$('[data-modo]').forEach((el) => { el.hidden = (el.dataset.modo === 'capacidad') !== capacidad; });

  const titulo = $('#t-niveles');
  if (titulo) titulo.innerHTML = capacidad ? '<em>Elija</em> su nivel' : 'Elija cómo publicar este equipo';

  // El enlace «¿Es un particular?» es para quien todavía no decidió
  // qué es: un dealer con sesión ya sabe que compra capacidad, y
  // preguntárselo no pinta nada.
  const inverso = $('#cambiarModoCapacidad');
  if (inverso) inverso.hidden = !capacidad || haySesion();
}

function pintarTodo() {
  const capacidad = MODO_PLANES === 'capacidad';
  $('#nivelesLista').innerHTML = NIVELES_PLAN.map(capacidad ? tarjetaNivel : tarjetaNivelPublicacion).join('');
  $('#notaPremium').hidden = !capacidad || !(nivel(NIVEL_ELEGIDO) || {}).perfil_publico || esDealer();
  // La cantidad, la regla del quinto gratis y el resumen de cobro son
  // del modo capacidad: el particular paga una sola publicación y ese
  // pedido lo arma el asistente, no esta página (D-15).
  if (capacidad) {
    pintarRegla();
    pintarPedido();
  }
}

/* ── Pago en espera ──────────────────────────────────────── */

const TIPOS_CUENTA = { corriente: 'Corriente', ahorros: 'De ahorros' };

/* El `mailto:` se arma con encodeURIComponent: el correo y la
   referencia vienen del servidor y no pueden colar nada en el enlace.
   La arroba se devuelve a su sitio porque algún cliente de correo no
   entiende «%40» en la dirección. */
function enlaceComprobante(correo, referencia) {
  const asunto = `Comprobante de transferencia ${referencia}`;
  return `mailto:${encodeURIComponent(correo).replace('%40', '@')}?subject=${encodeURIComponent(asunto)}`;
}

/* Sin portapapeles (página servida sin HTTPS, navegador viejo) no se
   ofrece un botón que no haría nada: la referencia está a la vista y se
   puede seleccionar a mano. */
const botonCopiar = (texto) => (navigator.clipboard
  ? `<button type="button" class="btn btn--linea btn--chico" data-copiar="${esc(texto)}">Copiar</button>`
  : '');

/* Los datos para transferir. Todo sale de la respuesta del servidor y
   pasa por esc(): esta página no tiene ninguna cuenta escrita, así que
   con la transferencia apagada no hay nada que enseñar por error. */
function htmlTransferencia(t, cobro) {
  const ref = cobro.referencia || '';
  const volver = destinoPropio();
  return `
    <h3 class="transferencia__titulo">Datos para transferir</h3>
    <p class="transferencia__ref">
      <span class="transferencia__rotulo">Referencia</span>
      <b class="transferencia__codigo">${esc(ref)}</b>
      ${botonCopiar(ref)}
    </p>
    <dl class="transferencia__cuenta">
      <div><dt>Banco</dt><dd>${esc(t.banco)}</dd></div>
      <div><dt>Titular</dt><dd>${esc(t.titular)}</dd></div>
      <div><dt>RNC</dt><dd class="num">${esc(t.rnc)}</dd></div>
      <div><dt>Tipo de cuenta</dt><dd>${esc(TIPOS_CUENTA[t.tipoCuenta] || t.tipoCuenta)}</dd></div>
      <div><dt>Número de cuenta</dt><dd class="num">${esc(t.cuenta)}</dd></div>
      <div><dt>Importe</dt><dd class="num">${pesos(Number(cobro.total) || 0)}</dd></div>
    </dl>
    <ul class="transferencia__pasos">
      <li>Ponga la referencia en el concepto de la transferencia.</li>
      <li>Envíe el comprobante de la transferencia a <a href="${esc(enlaceComprobante(t.correo, ref))}">${esc(t.correo)}</a>.</li>
      <li>Los días de su membresía empiezan a contar cuando confirmemos el ingreso, no antes.</li>
    </ul>
    <p class="transferencia__nota">Esto no es un comprobante fiscal. Se lo enviamos por correo cuando confirmemos el pago; le mandamos también estos datos a su correo.</p>
    ${volver ? `<p class="transferencia__volver">
      <a class="btn btn--linea btn--chico" href="${esc(volver)}">Volver a mi borrador</a>
      <span>Se publicará cuando se confirme el pago.</span>
    </p>` : ''}`;
}

/* Lo que se enseña tras un 202. Con datos de cuenta, el bloque entero;
   sin ellos (otra pasarela en proceso, o la transferencia se apagó
   entre medias) solo el aviso y la referencia, sin inventar una cuenta.
   El bloque se queda puesto: quien va a transferir lo necesita a la
   vista mientras abre su banco, y no desaparece hasta que pida otro. */
function pintarEspera(r, ancla, aviso) {
  const previo = $('#datosTransferencia');
  if (previo) previo.remove();
  if (!ancla) return;

  const caja = document.createElement('div');
  caja.id = 'datosTransferencia';
  caja.className = 'transferencia';
  caja.setAttribute('role', 'status');
  const cobro = r.cobro || {};
  caja.innerHTML = r.transferencia
    ? htmlTransferencia(r.transferencia, cobro)
    : `<p class="transferencia__aviso">${esc(aviso || r.aviso || '')}</p>
       ${cobro.referencia ? `<p class="transferencia__ref">
         <span class="transferencia__rotulo">Referencia</span>
         <b class="transferencia__codigo">${esc(cobro.referencia)}</b>
         ${botonCopiar(cobro.referencia)}
       </p>` : ''}`;
  ancla.insertAdjacentElement('afterend', caja);
  caja.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* Qué aviso acompaña a un 202 que no trae cuenta. Si el pago es por
   transferencia pero la cuenta ya no está, el aviso genérico («transfiera
   con la referencia indicada») mandaría a transferir sin datos; el de
   /api/membresias dice a quién escribir. */
const avisoSinCuenta = (r, mios) => ((r.cobro || {}).procesador === 'transferencia' && mios && mios.avisoTransferencia)
  || r.aviso || '';

/* «Tiene N pagos en espera», encima del pedido. Sin él, quien vuelve a
   esta página tras pedir los datos no ve rastro de su pedido y es fácil
   que pida otro. */
function pintarRecordatorio() {
  let el = $('#pagosEnEspera');
  const n = PAGOS_PENDIENTES.length;
  if (!n) { if (el) el.remove(); return; }

  if (!el) {
    const compra = $('.compra-cupos');
    if (!compra) return;
    el = document.createElement('p');
    el.id = 'pagosEnEspera';
    el.className = 'realce realce--espera';
    compra.insertAdjacentElement('beforebegin', el);
  }
  el.innerHTML = `${icono('i-aviso')} <span>Tiene <b>${n} ${n === 1 ? 'pago' : 'pagos'} en espera de confirmación</b>. `
    + `<a href="panel.html">${n === 1 ? 'Ver el pago' : 'Ver los pagos'} en su panel</a>.</span>`;
}

/* Vuelve a pedir lo que tiene: cupos y pagos en espera. Devuelve la
   respuesta entera porque el aviso de una transferencia sin cuenta
   viene en ella. */
async function recargarCuenta() {
  const mios = await api('/membresias', { silencioso: true });
  if (mios) {
    MIS_CUPOS = mios.membresias || MIS_CUPOS;
    PAGOS_PENDIENTES = mios.pagosPendientes || [];
    guardarExtrasDeCardnet(mios);
  }
  pintarMisCupos();
  pintarRecordatorio();
  return mios;
}

/* ── Contratar ───────────────────────────────────────────── */

async function contratar() {
  const btn = $('#btnContratar');
  const ped = pedidoPlan();
  if (!ped) return;

  if (!haySesion()) {
    location.href = `cuenta.html?destino=${encodeURIComponent(`planes.html${location.search}`)}&crear=1`;
    return;
  }

  btn.disabled = true;
  btn.classList.add('btn--ocupado');
  const antes = btn.textContent;
  btn.textContent = pagaPorTransferencia(ped) ? 'Pidiendo los datos…' : 'Contratando…';

  /* Con el formulario de CardNet abierto el botón sigue ocupado: se
     restaura cuando el modal termina (rechazo o cancelación), no antes. */
  let modalAbierto = false;
  const restaurar = () => {
    btn.disabled = false;
    btn.classList.remove('btn--ocupado');
    btn.textContent = antes;
  };
  const cupoPedido = CUPOS_PEDIDOS;

  /* Compra hecha: lo mismo que antes de CardNet. */
  const terminarCompra = async () => {
    /* El parámetro viene de la URL: nunca se navega a un destino externo. */
    const volver = destinoPropio();
    if (volver) { location.href = volver; return; }
    try {
      const mios = await api('/membresias', { silencioso: true });
      MIS_CUPOS = (mios || {}).membresias || MIS_CUPOS;
    } catch (_) { /* se queda la lista que había */ }
    pintarMisCupos();
    avisar(`Listo. Contrató ${cupoPedido} ${cupoPedido === 1 ? 'publicación activa' : 'publicaciones activas'} de ${ped.nivel.nombre}.`, true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  /* Qué hace esta pantalla con cada desenlace del pago con tarjeta; la
     confirmación con el servidor la hace cardnet.js. */
  const manejadores = {
    alAprobar: async () => { await terminarCompra(); restaurar(); },
    // El motivo del banco, tal cual lo dice el servidor.
    alRechazar: (texto) => { avisar(texto || 'El banco no aprobó el pago. No se le cobró nada.'); restaurar(); },
    alEsperar: async (aviso, datos) => {
      const mios = await recargarCuenta();
      pintarEspera(datos || {}, btn.closest('.acciones') || btn, aviso || avisoSinCuenta(datos || {}, mios));
      restaurar();
    },
  };

  try {
    /* El método solo se manda si el servidor lo ofrece. Con el selector
       de CardNet en pantalla manda lo elegido (método, tarjeta guardada
       y casilla, cada clave solo si procede); con la transferencia
       apagada y sin CardNet el cuerpo es el de siempre. */
    const elegido = CardnetCaptura.leerMetodo($('#resumenPlan'));
    const cuerpo = {
      plan: ped.nivel.id, cupo: CUPOS_PEDIDOS, dias: DIAS_PLAN,
      ...(elegido.metodo ? elegido : (porTransferencia() ? { metodo: 'transferencia' } : {})),
      ...datosFiscales(),
    };

    const r = await api('/membresias', { metodo: 'POST', cuerpo });
    if (!r) throw new Error('No hay conexión con el servidor.');

    /* Tarjeta nueva: el servidor da la dirección del formulario de
       CardNet y se abre el modal. */
    if (r.cardnet) {
      modalAbierto = true;
      CardnetCaptura.abrir({ pago: r.pago, captura: r.cardnet, ...manejadores });
      return;
    }
    // Tarjeta guardada con verificación del banco (3-D Secure).
    if (r.redireccion) {
      modalAbierto = true;
      CardnetCaptura.tratar({ estado: 202, datos: r }, manejadores, { idPago: (r.pago || {}).id });
      return;
    }

    /* Pedido anotado pero sin cobrar: ni vuelta al borrador (no tiene
       cupo con qué publicarlo) ni «Listo». Los datos se quedan aquí. */
    if (enEspera(r)) {
      const mios = await recargarCuenta();
      pintarEspera(r, btn.closest('.acciones') || btn, avisoSinCuenta(r, mios));
      return;
    }

    /* Con destino se vuelve solo: el anunciante venía de su borrador y
       devolverlo ahí es la mitad de la mejora. */
    await terminarCompra();
  } catch (e) {
    avisar(e.message);
  } finally {
    if (!modalAbierto) restaurar();
  }
}

/* ── Comprobante fiscal ─────────────────────────────────── */

/* Lo que se manda al servidor sobre el comprobante.
 *
 * Si no pide RNC no se manda nada: el servidor emite a nombre del
 * titular como consumidor final. Mandar campos vacíos haría que la
 * petición contara cosas que no existen. */
function datosFiscales() {
  const elegido = document.querySelector('input[name="tipoComprobante"]:checked');
  if (!elegido || elegido.value !== 'si') return {};
  return {
    conRnc: true,
    razonSocial: ($('#fac-razon') || {}).value || '',
    rnc: ($('#fac-rnc') || {}).value || '',
    direccionFiscal: ($('#fac-direccion') || {}).value || '',
  };
}

/* Enseña el bloque y, si la cuenta es de empresa, rellena lo que ya
   sabemos. Quien más necesita la factura es justo quien ya nos dio
   estos datos al darse de alta: volvérselos a pedir es hacerle
   teclear lo que tenemos. */
function montarComprobante() {
  const bloque = $('#bloqueComprobante');
  if (!bloque) return;

  // Sin sesión no hay a quién facturar todavía. Con el cobro con RNC
  // apagado (assets/servicios.js) el bloque no se enseña.
  if (!haySesion() || !window.cobroConRncActivo()) return;
  bloque.hidden = false;

  const org = SESION.organizacion;
  if (org && org.tipo === 'dealer') {
    if ($('#fac-razon')) $('#fac-razon').value = org.nombre || '';
    /* El RNC NO se rellena: la sesión solo trae la versión
       enmascarada, y poner «1-31-***75-9» en un campo que se envía
       sería mandar asteriscos al servidor. Lo escribe quien factura,
       que lo tiene a mano. */
  }

  const campos = $('#camposFiscales');
  bloque.querySelectorAll('input[name="tipoComprobante"]').forEach((r) => {
    r.addEventListener('change', () => {
      campos.hidden = r.value !== 'si' || !r.checked;
      if (!campos.hidden && $('#fac-razon')) $('#fac-razon').focus();
    });
  });
}

/* Ampliar vive en un solo sitio: el panel (D-09). Aquí había tres copias
   de la misma acción —una con un cuadro de texto, otra con confirm() sin «ITBIS
   incluido»— y cada una cobraba con un texto distinto. Ahora el botón solo
   lleva al panel, que valida el id y muestra el precio final completo. */
function ampliar(id) {
  const m = MIS_CUPOS.find((x) => x.id === id);
  if (!m) return;
  location.href = 'panel.html?ampliar=' + encodeURIComponent(id);
}

/* ── Arranque ────────────────────────────────────────────── */

async function montarPlanes() {
  if (!$('#nivelesLista')) return;

  await cargarSesion();
  montarAvisoLegal('pagar');
  montarComprobante();

  const catalogo = await api('/planes', { silencioso: true });
  NIVELES_PLAN = (catalogo && catalogo.planes) || [];
  MAS_CONTRATADO = (catalogo && catalogo.masContratado) || null;
  METODOS_PAGO = (catalogo && Array.isArray(catalogo.metodosPago)) ? catalogo.metodosPago : [];

  if (haySesion()) {
    const mios = await api('/membresias', { silencioso: true });
    MIS_CUPOS = (mios && mios.membresias) || [];
    PAGOS_PENDIENTES = (mios && mios.pagosPendientes) || [];
    EXENTA_PLAN = !!(mios && mios.exenta);
    guardarExtrasDeCardnet(mios);
  }

  // Depende de EXENTA_PLAN y de la sesión, así que se decide después de
  // cargar las dos: capacidad para el dealer, la cuenta exenta o quien
  // pidió `?modo=empresa`; publicación para todos los demás (D-01).
  MODO_PLANES = decidirModoPlanes();
  aplicarModo();

  // Por defecto el nivel intermedio, que es el que contrata casi todo
  // el mundo, salvo que la URL pida otro.
  const pedido = params().get('nivel');
  const destacado = NIVELES_PLAN.find((n) => n.destacado && !n.perfil_publico);
  NIVEL_ELEGIDO = (nivel(pedido) || destacado || NIVELES_PLAN[0] || {}).id || '';

  const cupos = Number(params().get('cupos'));
  if (cupos > 0) CUPOS_PEDIDOS = Math.min(cupos, CUPO_MAXIMO);
  $('#cuantosCupos').value = String(CUPOS_PEDIDOS);
  $('#ahorro60Planes').textContent = `Ahorre ${ahorro60()} %`;

  pintarMisCupos();
  pintarRecordatorio();
  pintarTablaComparativa();
  pintarTodo();

  $('#nivelesLista').addEventListener('change', (e) => {
    if (e.target.name !== 'nivel') return;
    NIVEL_ELEGIDO = e.target.value;
    pintarTodo();
  });

  $('#duracionPlan').addEventListener('change', (e) => {
    DIAS_PLAN = Number(e.target.value) === 60 ? 60 : 30;
    pintarTodo();
  });

  const cuantos = $('#cuantosCupos');
  cuantos.addEventListener('input', () => {
    CUPOS_PEDIDOS = Math.max(1, Math.min(Number(String(cuantos.value).replace(/\D+/g, '')) || 1, CUPO_MAXIMO));
    pintarRegla();
    pintarPedido();
  });
  cuantos.addEventListener('blur', () => { cuantos.value = String(CUPOS_PEDIDOS); });

  $('#btnContratar').addEventListener('click', contratar);

  /* Cambiar de método (tarjeta / transferencia) solo cambia el texto del
     botón y el aviso de transferencia; el pedido no se repinta para no
     quitarle el foco al radio. */
  $('#resumenPlan').addEventListener('change', () => {
    const ped = pedidoPlan();
    if (!ped) return;
    const btn = $('#btnContratar');
    if (btn && !btn.classList.contains('btn--ocupado')) btn.textContent = textoBotonContratar(ped);
    const aviso = $('#resumenPlan [data-texto-transferencia]');
    if (aviso) aviso.hidden = !pagaPorTransferencia(ped);
  });

  $('#misCupos').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ampliar]');
    if (btn) ampliar(btn.dataset.ampliar);
  });

  /* «Copiar» la referencia. En el documento y no en el bloque, porque el
     bloque se crea después, con cada pedido. Si el navegador niega el
     portapapeles no se dice nada: la referencia sigue a la vista. */
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copiar]');
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copiar);
      btn.textContent = 'Copiada';
    } catch (_) { /* sin portapapeles: caída silenciosa */ }
  });
}

/* La máscara del RNC, la misma que la pantalla de la cuenta.
 *
 * Aquí faltaba, y era el único de los tres campos de RNC del sitio que
 * no la tenía: quien pegara el número en su formato oficial, con
 * guiones, veía cómo el navegador se lo cortaba y el servidor se lo
 * rechazaba después sin decirle qué había pasado. Ahora se quedan los
 * dígitos (nueve del RNC u once de la cédula) y da igual cómo lo escriba. */
function montarMascaraRnc() {
  const campo = document.getElementById('fac-rnc');
  if (!campo) return;
  campo.addEventListener('input', () => {
    campo.value = campo.value.replace(/\D/g, '').slice(0, 11);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  montarPlanes();
  montarMascaraRnc();
});
