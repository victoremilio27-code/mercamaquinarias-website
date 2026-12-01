/* ═══════════════════════════════════════════════════════════
   MercaMaquinarias · Revisión de solicitudes de dealer

   Pantalla interna. Quien no tenga el permiso recibe 404 de la API y
   aquí ve lo mismo: la página no revela que exista una cola de
   revisión detrás.

   El expediente completo —con el RNC— no se pide al cargar la lista,
   sino al desplegar una solicitud concreta. Así el número reservado
   solo viaja cuando alguien va a cotejarlo de verdad.
   ═══════════════════════════════════════════════════════════ */

let ESTADO = 'pendiente';
let ABIERTA = null;   // id de la solicitud desplegada

const ROTULO = {
  pendiente: { vacio: 'No hay solicitudes pendientes. Todo revisado.', clase: '' },
  aprobada: { vacio: 'Todavía no ha aprobado ninguna solicitud.', clase: 'sol--aprobada' },
  rechazada: { vacio: 'No hay solicitudes rechazadas.', clase: 'sol--rechazada' },
};

function avisar(mensaje, bien = false) {
  const aviso = $('#avisoAdmin');
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

const cuando = (iso) => (iso ? new Date(iso).toLocaleDateString('es-DO', {
  day: 'numeric', month: 'short', year: 'numeric',
}) : '—');

/* ── Pintado ────────────────────────────────────────────── */

function solicitudHTML(s) {
  const detalle = ABIERTA === s.id;
  const pendiente = s.estado === 'pendiente';

  return `<li class="sol ${ROTULO[s.estado].clase}" data-id="${esc(s.id)}" data-org="${esc(s.organizacion_id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(s.razon_social)}</b>
      ${s.nombre_comercial ? `<span class="sol__meta">opera como ${esc(s.nombre_comercial)}</span>` : ''}
      <span class="sol__fecha">${cuando(s.creada)}</span>
    </div>
    <p class="sol__meta">
      ${esc(s.encargado)}${s.cargo ? ` · ${esc(s.cargo)}` : ''} · ${esc(s.correo_solicitante)}
    </p>
    <p class="sol__meta">
      ${s.equipos_inventario != null ? `${miles(s.equipos_inventario)} en inventario` : 'Inventario sin indicar'}
      · ${s.equipos_publicar != null ? `${miles(s.equipos_publicar)} a publicar` : 'sin indicar cuántos publicará'}
    </p>
    ${s.estado === 'rechazada' && s.motivo ? `<p class="sol__meta"><b>Motivo:</b> ${esc(s.motivo)}</p>` : ''}

    <div class="sol__acciones">
      <button type="button" class="btn btn--linea btn--chico" data-accion="ver">
        ${detalle ? 'Ocultar' : 'Ver expediente'}
      </button>
      ${pendiente ? `
        <button type="button" class="btn btn--ambar btn--chico" data-accion="aprobar">Aprobar</button>
        <button type="button" class="btn btn--linea btn--chico" data-accion="rechazar">Rechazar</button>` : ''}
      ${s.estado === 'aprobada' ? `
        <!-- El sello es distinto de la aprobación: aprobar significa
             que la empresa existe y puede publicar; verificar, que
             alguien comprobó su documentación a fondo. Hasta ahora
             solo se podía dar por línea de comandos, así que un dealer
             registrado por el sitio no lo obtenía nunca. -->
        <button type="button" class="btn btn--linea btn--chico" data-accion="verificar">
          ${s.verificada ? 'Retirar el sello de verificado' : 'Dar el sello de verificado'}
        </button>` : ''}
    </div>

    <div class="sol__detalle" id="detalle-${esc(s.id)}" ${detalle ? '' : 'hidden'}></div>
  </li>`;
}

function pintar(solicitudes) {
  const lista = $('#listaSolicitudes');
  const vacio = $('#colaVacia');

  lista.innerHTML = solicitudes.map(solicitudHTML).join('');
  vacio.hidden = solicitudes.length > 0;
  vacio.textContent = ROTULO[ESTADO].vacio;
}

/* Expediente. Es la única vista con el RNC entero, y por eso lleva su
   propio recordatorio: quien lo está viendo debe saber que ese dato no
   sale de aquí. */
function detalleHTML(s) {
  const dato = (rotulo, valor, clase = '') =>
    (valor == null || valor === '' ? '' : `<div><dt>${esc(rotulo)}</dt><dd class="${clase}">${esc(valor)}</dd></div>`);

  const ubicacion = [s.direccion, s.municipio, s.provincia].filter(Boolean).join(', ');

  return `
    <dl class="sol__datos">
      ${dato('Razón social', s.razon_social)}
      ${dato('Nombre comercial', s.nombre_comercial)}
      ${dato('RNC', s.rnc, 'num')}
      ${dato('Años operando', s.anios_operando, 'num')}
      ${dato('Dirección', ubicacion)}
      ${dato('Teléfono', s.telefono, 'num')}
      ${dato('Web', s.web)}
      ${dato('Encargado', s.encargado)}
      ${dato('Cargo', s.cargo)}
      ${dato('Abrió la cuenta', s.solicitante)}
      ${dato('Correo', s.correo_solicitante)}
      ${dato('Equipos en inventario', s.equipos_inventario, 'num')}
      ${dato('Equipos a publicar', s.equipos_publicar, 'num')}
      ${dato('Tipos de equipo', s.tipos_equipo)}
      ${dato('Cómo nos conoció', s.origen)}
      ${dato('Comentario', s.comentario)}
      ${dato('Revisada', s.revisada ? `${cuando(s.revisada)}${s.revisor ? ` por ${s.revisor}` : ''}` : null)}
    </dl>
    <p class="sol__reservado">
      El RNC es un dato reservado. Sirve para comprobar la empresa contra el registro
      mercantil y no debe copiarse a ningún mensaje, ficha ni página pública.
    </p>`;
}

/* ── Acciones ───────────────────────────────────────────── */

async function cargar() {
  avisar('');
  let datos;
  try {
    // Sin `silencioso`: aquí un error sí debe verse. La sesión pudo
    // caducar mientras la pestaña estaba abierta.
    datos = await api(`/admin/solicitudes?estado=${ESTADO}`);
  } catch (e) {
    return avisar(e.message);
  }
  if (!datos) return avisar('No hay conexión con el servidor.');

  const n = datos.pendientes;
  $('#adminSub').textContent = n === 0
    ? 'No queda ninguna solicitud por revisar.'
    : `${n} ${n === 1 ? 'solicitud pendiente' : 'solicitudes pendientes'} de revisión.`;

  pintar(datos.solicitudes || []);
}

async function alternarDetalle(id, caja, boton) {
  if (ABIERTA === id) {
    ABIERTA = null;
    caja.hidden = true;
    boton.textContent = 'Ver expediente';
    return;
  }

  try {
    const datos = await api(`/admin/solicitudes/${encodeURIComponent(id)}`);
    if (!datos) throw new Error('No hay conexión con el servidor.');
    ABIERTA = id;
    caja.innerHTML = detalleHTML(datos.solicitud);
    caja.hidden = false;
    boton.textContent = 'Ocultar';
  } catch (e) {
    avisar(e.message);
  }
}

/* Rechazar exige un motivo escrito: es lo que se le manda a la empresa
   por correo, y sin él la negativa genera una respuesta preguntando
   qué pasó que hay que contestar igual.

   La anulación de una transferencia usa la misma caja con sus propios
   textos y su mínimo de caracteres (el servidor pide cinco); sin
   opciones se comporta como siempre en la cola. Mientras dura la
   petición el botón queda deshabilitado: un doble clic no rompe nada
   en el servidor, pero tampoco hace falta provocarlo. */
function pedirMotivo(fila, alConfirmar, opciones = {}) {
  if (fila.querySelector('.sol__motivo')) return;
  const {
    placeholder = 'Por qué no se aprueba. Se le envía a la empresa tal cual.',
    etiqueta = 'Motivo del rechazo',
    confirmar = 'Confirmar rechazo',
    falta = 'Escriba el motivo del rechazo.',
    minimo = 1,
    maximo = null,
    avisarCon = avisar,
  } = opciones;

  const caja = document.createElement('div');
  caja.className = 'sol__motivo';
  caja.innerHTML = `
    <textarea${maximo ? ` maxlength="${Number(maximo)}"` : ''} placeholder="${esc(placeholder)}" aria-label="${esc(etiqueta)}"></textarea>
    <div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-accion="confirmar-rechazo">${esc(confirmar)}</button>
      <button type="button" class="btn btn--linea btn--chico" data-accion="cancelar-rechazo">Cancelar</button>
    </div>`;
  fila.appendChild(caja);
  caja.querySelector('textarea').focus();

  caja.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    if (btn.dataset.accion === 'cancelar-rechazo') return caja.remove();
    if (btn.disabled) return;

    const motivo = caja.querySelector('textarea').value.trim();
    if (motivo.length < minimo) return avisarCon(falta);
    btn.disabled = true;
    try { await alConfirmar(motivo); } finally { btn.disabled = false; }
  });
}

/* El sello de verificado. Es una accion aparte de aprobar: aprobar
   dice que la empresa existe y puede publicar; verificar, que
   alguien comprobo su documentacion a fondo. */
async function alternarVerificada(fila) {
  const idOrg = fila.dataset.org;
  const boton = fila.querySelector('[data-accion="verificar"]');
  const dar = /Dar el sello/.test(boton.textContent);
  if (dar) return enviarSello(idOrg, true, null, avisar);
  /* Retirarlo exige motivo (el servidor responde 400 sin él): es lo que
     contesta el reclamo «¿por qué me lo quitaron?». */
  return pedirEnFila(fila, MOTIVO_RETIRAR_SELLO(avisar),
    (motivo) => enviarSello(idOrg, false, motivo, avisar));
}

/* Una caja de texto dentro de la tarjeta, como el motivo de rechazo.
   `obligatorio` impide confirmar en blanco; el servidor lo vuelve a
   comprobar, esto solo ahorra el viaje. Los botones llevan `data-caja`
   y no `data-accion`: así los manejadores de las listas no los ven. */
function pedirEnFila(fila, { texto: pista, boton, obligatorio, falta, avisar: avisarEn }, alConfirmar) {
  if (fila.querySelector('.sol__motivo')) return;

  const caja = document.createElement('div');
  caja.className = 'sol__motivo';
  caja.innerHTML = `
    <textarea maxlength="500" placeholder="${esc(pista)}" aria-label="${esc(pista)}"></textarea>
    <div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-caja="confirmar">${esc(boton)}</button>
      <button type="button" class="btn btn--linea btn--chico" data-caja="cancelar">Cancelar</button>
    </div>`;
  fila.appendChild(caja);
  caja.querySelector('textarea').focus();

  caja.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-caja]');
    if (!btn) return;
    ev.stopPropagation();
    if (btn.dataset.caja === 'cancelar') return caja.remove();

    const valor = caja.querySelector('textarea').value.trim();
    if (obligatorio && !valor) return avisarEn(falta);
    // Sin esto, dos clics seguidos eran dos filas en la bitácora.
    btn.disabled = true;
    try { await alConfirmar(valor); } finally { btn.disabled = false; }
  });
}

const MOTIVO_RETIRAR_SELLO = (avisarEn) => ({
  texto: 'Por qué se retira el sello. Queda en la bitácora.',
  boton: 'Confirmar retirada',
  obligatorio: true,
  falta: 'Escriba el motivo para retirar el sello.',
  avisar: avisarEn,
});

/* El sello, desde la cola o desde «Empresas». Se recargan las dos
   listas y la bitácora: quien lo acaba de cambiar lo ve anotado en el
   momento, y la otra lista no se queda enseñando el sello de antes. */
async function enviarSello(idOrg, verificada, motivo, avisarEn) {
  try {
    await api(`/admin/organizaciones/${encodeURIComponent(idOrg)}/verificar`, {
      metodo: 'POST', cuerpo: { verificada, motivo: motivo || undefined },
    });
  } catch (e) {
    avisarEn(e.message || 'No se pudo cambiar el sello.');
    return;
  }
  // Recargar antes de avisar: las dos cargas limpian su aviso al empezar.
  await Promise.all([cargar(), cargarEmpresas()]);
  cargarBitacora();
  avisarEn(verificada ? 'Sello de verificado concedido.' : 'Sello de verificado retirado.', true);
}

async function resolver(id, decision, motivo) {
  try {
    const datos = await api(`/admin/solicitudes/${encodeURIComponent(id)}`, {
      metodo: 'POST',
      cuerpo: { decision, motivo },
    });
    if (!datos) throw new Error('No hay conexión con el servidor.');

    ABIERTA = null;
    // Recargar primero: `cargar` limpia el aviso al empezar, y hacerlo
    // al revés borraba la confirmación en cuanto se pintaba.
    await cargar();
    cargarBitacora();
    avisar(decision === 'aprobar'
      ? `${datos.solicitud.razon_social} quedó aprobada. Le avisamos por correo.`
      : `${datos.solicitud.razon_social} quedó rechazada. Le enviamos el motivo por correo.`, true);
  } catch (e) {
    avisar(e.message);
  }
}

/* ═══ Solicitudes de servicio ════════════════════════════
   Alquiler, importación y contacto. Las rutas de la API existían desde
   hacía tiempo y ninguna pantalla las usaba: cada cotización entraba en
   la base y solo se enteraba quien leyera el correo.

   Los filtros de servicio salen de assets/servicios.js (o de lo que
   mande el servidor), no de una lista escrita aquí: encender transporte
   mañana lo hace aparecer solo, y un servicio apagado no se ofrece como
   filtro aunque sus solicitudes antiguas se sigan viendo en «Todos».

   Los atributos son `data-bandeja-*` y no `data-estado`/`data-servicio`:
   esos ya los enganchan la cola y la flota.
   ═══════════════════════════════════════════════════════ */

let BANDEJA_ESTADO = 'nueva';
let BANDEJA_SERVICIO = '';
let BANDEJA_SERVICIOS = null;   // los que admiten solicitud, según el servidor

const BANDEJA_VACIO = {
  nueva: 'No hay solicitudes nuevas.',
  atendida: 'No hay solicitudes atendidas.',
  cerrada: 'No hay solicitudes cerradas.',
  '': 'Todavía no ha entrado ninguna solicitud.',
};

const BANDEJA_HECHO = {
  atendida: 'Marcada como atendida.',
  cerrada: 'Solicitud cerrada.',
  nueva: 'Solicitud reabierta: vuelve a las nuevas.',
};

function avisarBandeja(mensaje, bien = false) {
  const aviso = $('#avisoBandeja');
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

function rotuloServicio(s) {
  if (s === 'contacto') return 'Contacto';
  return (SERVICIOS[s] && SERVICIOS[s].nombre) || s;
}

const serviciosBandeja = () => BANDEJA_SERVICIOS || serviciosQueAdmitenSolicitud();

const fechaHora = (iso) => {
  if (!iso) return '—';
  const f = new Date(iso);
  return `${f.toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })}, ${f.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' })}`;
};

const fechaCorta = (iso) => (iso
  ? new Date(iso).toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—');

function bandejaHTML(s) {
  const apagado = !serviciosBandeja().includes(s.servicio);
  const clase = { atendida: 'sol--aprobada' }[s.estado] || '';
  const detalle = Object.entries(s.detalle || {})
    .filter(([, v]) => v != null && v !== '')
    .map(([r, v]) => `<div><dt>${esc(r)}</dt><dd>${esc(v)}</dd></div>`).join('');

  /* El teléfono que se pinta es el que dejó el visitante para que le
     llamen, en una pantalla que solo ve el personal. No se añade ningún
     teléfono de la empresa ni enlace tel:. */
  return `<li class="sol ${clase}" data-id="${esc(s.id)}" data-estado-sol="${esc(s.estado)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(s.nombre)}</b>
      ${s.empresa ? `<span class="sol__meta">${esc(s.empresa)}</span>` : ''}
      <span class="sol__fecha">${fechaHora(s.creada)}</span>
    </div>
    <p class="sol__meta">
      ${esc(rotuloServicio(s.servicio))} · <span class="num">${esc(s.referencia)}</span>
      ${apagado ? ' <span class="pastilla pastilla--ambar">servicio apagado</span>' : ''}
    </p>
    <p class="sol__meta">
      <span class="num">${esc(s.telefono)}</span>${s.correo ? ` · <a href="mailto:${esc(s.correo)}">${esc(s.correo)}</a>` : ''}
    </p>
    ${detalle ? `<dl class="sol__datos">${detalle}</dl>` : ''}
    ${s.nota ? `<p class="sol__meta"><b>Nota:</b> ${esc(s.nota)}</p>` : ''}
    ${s.estado !== 'nueva' && s.atendida ? `<p class="sol__meta">${s.estado === 'cerrada' ? 'Cerrada' : 'Atendida'} el ${fechaHora(s.atendida)}${s.atendida_por_nombre ? ` por ${esc(s.atendida_por_nombre)}` : ''}</p>` : ''}

    <div class="sol__acciones">
      ${s.estado === 'nueva' ? `
        <button type="button" class="btn btn--ambar btn--chico" data-accion="atendida">Marcar atendida</button>
        <button type="button" class="btn btn--linea btn--chico" data-accion="cerrada">Cerrar</button>` : ''}
      ${s.estado === 'atendida' ? `
        <button type="button" class="btn btn--linea btn--chico" data-accion="cerrada">Cerrar</button>` : ''}
      ${s.estado !== 'nueva' ? `
        <button type="button" class="btn btn--linea btn--chico" data-accion="reabrir">Reabrir</button>` : ''}
      <button type="button" class="btn btn--linea btn--chico" data-accion="nota">Añadir nota</button>
    </div>
  </li>`;
}

const consultaBandeja = (estado) => {
  const q = [];
  if (estado) q.push(`estado=${encodeURIComponent(estado)}`);
  if (BANDEJA_SERVICIO) q.push(`servicio=${encodeURIComponent(BANDEJA_SERVICIO)}`);
  return `/admin/solicitudes-servicio${q.length ? `?${q.join('&')}` : ''}`;
};

function pintarFiltrosServicio() {
  const caja = $('#filtrosBandejaServicio');
  const opciones = [['', 'Todos'], ...serviciosBandeja().map((s) => [s, rotuloServicio(s)])];
  // Si el servicio elegido dejó de admitir solicitudes, se vuelve a «Todos».
  if (!opciones.some(([v]) => v === BANDEJA_SERVICIO)) BANDEJA_SERVICIO = '';
  caja.innerHTML = opciones.map(([v, r]) => {
    const activo = v === BANDEJA_SERVICIO;
    return `<button type="button" class="btn ${activo ? 'btn--ambar' : 'btn--linea'} btn--chico" data-bandeja-servicio="${esc(v)}" role="tab" aria-selected="${activo}">${esc(r)}</button>`;
  }).join('');
}

async function cargarBandeja() {
  avisarBandeja('');
  const datos = await api(consultaBandeja(BANDEJA_ESTADO), { silencioso: true });
  if (!datos) return avisarBandeja('No se pudieron cargar las solicitudes de servicio.');

  // El servidor manda: si trae la lista de servicios, esa es la buena.
  if (datos.servicios && Array.isArray(datos.servicios.activos)) {
    const antes = JSON.stringify(BANDEJA_SERVICIOS);
    BANDEJA_SERVICIOS = datos.servicios.activos;
    if (antes !== JSON.stringify(BANDEJA_SERVICIOS)) pintarFiltrosServicio();
  }

  const lista = datos.solicitudes || [];
  $('#listaBandeja').innerHTML = lista.map(bandejaHTML).join('');
  const vacio = $('#bandejaVacia');
  vacio.hidden = lista.length > 0;
  vacio.textContent = BANDEJA_VACIO[BANDEJA_ESTADO] || BANDEJA_VACIO[''];

  const nuevas = BANDEJA_ESTADO === 'nueva'
    ? lista
    : ((await api(consultaBandeja('nueva'), { silencioso: true })) || {}).solicitudes;
  const n = Array.isArray(nuevas) ? nuevas.length : null;
  $('#metaBandeja').textContent = n == null ? ''
    : n === 0 ? 'Ninguna nueva' : `${n} ${n === 1 ? 'nueva' : 'nuevas'}`;
}

async function marcarBandeja(id, estado, nota) {
  try {
    await api(`/admin/solicitudes-servicio/${encodeURIComponent(id)}`, {
      metodo: 'PATCH', cuerpo: { estado, nota },
    });
    // Recargar antes de avisar: cargarBandeja limpia el aviso al empezar.
    await cargarBandeja();
    avisarBandeja(nota ? 'Nota guardada.' : BANDEJA_HECHO[estado], true);
  } catch (e) {
    avisarBandeja(e.message || 'No se pudo cambiar la solicitud.');
  }
}

/* La nota se escribe en la propia tarjeta, como el motivo de rechazo de
   la cola. Se guarda con el estado que ya tiene: añadir una nota no
   debe mover la solicitud de bandeja. */
function pedirNota(fila) {
  if (fila.querySelector('.sol__motivo')) return;

  const caja = document.createElement('div');
  caja.className = 'sol__motivo';
  caja.innerHTML = `
    <textarea maxlength="500" placeholder="Qué se habló o qué queda pendiente. Solo la ve el personal." aria-label="Nota sobre la solicitud"></textarea>
    <div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-nota="guardar">Guardar nota</button>
      <button type="button" class="btn btn--linea btn--chico" data-nota="cancelar">Cancelar</button>
    </div>`;
  fila.appendChild(caja);
  caja.querySelector('textarea').focus();

  caja.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-nota]');
    if (!btn) return;
    ev.stopPropagation();
    if (btn.dataset.nota === 'cancelar') return caja.remove();

    const nota = caja.querySelector('textarea').value.trim();
    if (!nota) return avisarBandeja('Escriba la nota antes de guardarla.');
    marcarBandeja(fila.dataset.id, fila.dataset.estadoSol, nota);
  });
}

/* Marca como elegido el botón pulsado entre SUS hermanos, y solo entre
   ellos: las otras filas de filtros de la página no se tocan. */
function elegirFiltro(boton) {
  [...boton.parentElement.children].forEach((b) => {
    b.setAttribute('aria-selected', String(b === boton));
    b.classList.toggle('btn--ambar', b === boton);
    b.classList.toggle('btn--linea', b !== boton);
  });
}

function montarBandeja() {
  if (!$('#listaBandeja')) return;

  pintarFiltrosServicio();

  $('#filtrosBandejaEstado').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-bandeja-estado]');
    if (!boton) return;
    BANDEJA_ESTADO = boton.dataset.bandejaEstado;
    elegirFiltro(boton);
    cargarBandeja();
  });

  $('#filtrosBandejaServicio').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-bandeja-servicio]');
    if (!boton) return;
    BANDEJA_SERVICIO = boton.dataset.bandejaServicio;
    elegirFiltro(boton);
    cargarBandeja();
  });

  $('#listaBandeja').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-accion]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    if (!fila) return;

    switch (boton.dataset.accion) {
      case 'atendida':
      case 'cerrada':
        return marcarBandeja(fila.dataset.id, boton.dataset.accion);
      case 'reabrir':
        return marcarBandeja(fila.dataset.id, 'nueva');
      case 'nota':
        return pedirNota(fila);
      default:
    }
  });

  cargarBandeja();
}

/* ═══ Empresas dealer (fase 7, ADMIN-02) ═════════════════
   El sello solo se podía tocar desde la pestaña «Aprobadas» de la cola:
   una empresa sin solicitud (alta por línea de comandos) o perdida entre
   muchas no lo obtenía nunca. Aquí están todas, con buscador, y desde
   aquí se entra a editar la página de una en su nombre (ADMIN-04).
   ═══════════════════════════════════════════════════════ */

let EMPRESAS_ESTADO = 'aprobada';
let EMPRESAS_BUSCA = '';

const REVISION_EMPRESA = {
  aprobada: 'Alta aprobada',
  pendiente: 'Alta pendiente de revisar',
  rechazada: 'Alta rechazada',
};

function avisarEmpresas(mensaje, bien = false) {
  const aviso = $('#avisoEmpresas');
  if (!aviso) return;
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

/* Capacidad del dealer (fase 05.4, D-20). «RNC validado» sale de la
   revisión de la empresa; el número de RNC no viaja al navegador. */
function capacidadHTML(e) {
  const validado = e.estado_revision === 'aprobada' ? 'sí' : 'no';
  if (!e.sin_limite && !e.planes) {
    return `<p class="sol__meta">Sin membresía viva · RNC validado: ${validado}</p>`;
  }
  const permitidas = e.sin_limite ? 'Sin límite' : miles(e.permitidas || 0);
  const disponible = e.sin_limite ? 'Sin límite' : miles(e.disponible || 0);
  return `<p class="sol__meta">
      ${esc(e.planes || 'Sin plan')}
      · Publicaciones activas permitidas: <b>${esc(permitidas)}</b>
      · Activas: ${miles(e.en_uso || 0)}
      · Vendidas: ${miles(e.vendidas || 0)}
      · Vencidas: ${miles(e.vencidas || 0)}
      · Capacidad disponible: <b>${esc(disponible)}</b>
      ${e.vence ? ` · Vence el ${fechaCorta(e.vence)}` : ''}
      · RNC validado: ${validado}
    </p>`;
}

function empresaHTML(e) {
  const aprobada = e.estado_revision === 'aprobada';
  const activos = Number(e.activos) || 0;
  const series = Number(e.series_pendientes) || 0;
  /* El sello solo se ofrece donde el servidor lo acepta: dar, a una
     aprobada; retirar, a cualquiera que lo tenga. */
  const botonSello = aprobada || e.verificada
    ? `<button type="button" class="btn btn--linea btn--chico" data-empresa="sello">
        ${e.verificada ? 'Retirar el sello de verificado' : 'Dar el sello de verificado'}
      </button>` : '';

  return `<li class="sol" data-id="${esc(e.id)}" data-verificada="${e.verificada ? '1' : '0'}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(e.nombre)}</b>
      ${e.verificada ? `<span class="pastilla pastilla--verde">${icono('i-check')} Verificada</span>` : ''}
      <span class="sol__fecha">${cuando(e.creada)}</span>
    </div>
    <p class="sol__meta">
      ${esc(REVISION_EMPRESA[e.estado_revision] || e.estado_revision)}
      · Página ${e.estado_pagina === 'publicada' ? 'publicada' : 'en borrador'}${e.perfil_publico ? '' : ' (sin plan que la incluya)'}
    </p>
    <p class="sol__meta">
      ${miles(activos)} ${activos === 1 ? 'equipo activo' : 'equipos activos'}
      ${series ? ` · <b>${miles(series)} ${series === 1 ? 'número de serie' : 'números de serie'} por revisar</b>` : ''}
    </p>
    ${capacidadHTML(e)}
    <div class="sol__acciones">
      ${botonSello}
      ${aprobada ? `<a class="btn btn--linea btn--chico" href="mi-pagina.html?org=${encodeURIComponent(e.id)}">Editar su página</a>` : ''}
    </div>
  </li>`;
}

async function cargarEmpresas() {
  if (!$('#listaEmpresas')) return;
  avisarEmpresas('');
  const q = [`estado=${encodeURIComponent(EMPRESAS_ESTADO)}`];
  if (EMPRESAS_BUSCA) q.push(`q=${encodeURIComponent(EMPRESAS_BUSCA)}`);
  const datos = await api(`/admin/organizaciones?${q.join('&')}`, { silencioso: true });
  if (!datos) return avisarEmpresas('No se pudieron cargar las empresas.');

  const lista = datos.empresas || [];
  $('#listaEmpresas').innerHTML = lista.map(empresaHTML).join('');
  const vacio = $('#empresasVacio');
  vacio.hidden = lista.length > 0;
  vacio.textContent = EMPRESAS_BUSCA ? 'Ninguna empresa con ese nombre.' : 'No hay empresas en esta lista.';
  $('#metaEmpresas').textContent = `${miles(lista.length)} ${lista.length === 1 ? 'empresa' : 'empresas'}`
    + (lista.length >= 500 ? ' (las primeras 500: afine la búsqueda)' : '');
}

function montarEmpresas() {
  if (!$('#listaEmpresas')) return;

  $('#filtrosEmpresas').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-empresas-estado]');
    if (!boton) return;
    EMPRESAS_ESTADO = boton.dataset.empresasEstado;
    elegirFiltro(boton);
    cargarEmpresas();
  });

  // Un cuarto de segundo: sin espera, cada letra era una consulta.
  let reloj = null;
  $('#buscarEmpresas').addEventListener('input', (ev) => {
    clearTimeout(reloj);
    reloj = setTimeout(() => {
      EMPRESAS_BUSCA = ev.target.value.trim();
      cargarEmpresas();
    }, 250);
  });

  $('#listaEmpresas').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-empresa]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    if (!fila) return;
    const retirar = fila.dataset.verificada === '1';
    pedirEnFila(fila, retirar ? MOTIVO_RETIRAR_SELLO(avisarEmpresas) : {
      texto: 'Qué documentación se comprobó (opcional). Queda en la bitácora.',
      boton: 'Dar el sello',
      obligatorio: false,
      avisar: avisarEmpresas,
    }, (motivo) => enviarSello(fila.dataset.id, !retirar, motivo, avisarEmpresas));
  });

  cargarEmpresas();
}

/* ═══ Números de serie (fase 7, ADMIN-03) ════════════════
   La diligencia que se hace, y la única que promete publicar.html:
   que el número coincide con la placa que se vea en las fotos, que no
   se repite en otro anuncio y que tiene forma de serie. Las miniaturas
   abren la foto completa en otra pestaña, que es donde se lee la placa.
   ═══════════════════════════════════════════════════════ */

let SERIES_ESTADO = 'pendiente';

const SERIES_VACIO = {
  pendiente: 'No hay números de serie por revisar.',
  conforme: 'Todavía no se ha cotejado ninguno.',
  observada: 'Ninguno tiene observaciones.',
  '': 'Ningún anuncio ha declarado número de serie.',
};

const SERIE_HECHO = {
  conforme: 'Serie cotejada. La ficha lo indicará.',
  observada: 'Anotado. El vendedor verá la nota en su panel.',
  pendiente: 'La serie vuelve a estar pendiente.',
};

function avisarSeries(mensaje, bien = false) {
  const aviso = $('#avisoSeries');
  if (!aviso) return;
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

function serieHTML(s) {
  const nombre = [s.anio, s.marca_nombre || s.marca, s.modelo].filter(Boolean).join(' ');
  const rev = s.serie_revision;
  const fotos = s.fotos || [];
  const repetidos = Number(s.repetidos) || 0;
  const pastilla = rev === 'conforme'
    ? `<span class="pastilla pastilla--verde">${icono('i-check')} Cotejada</span>`
    : rev === 'observada'
      ? '<span class="pastilla pastilla--roja">Con observaciones</span>'
      : '<span class="pastilla pastilla--ambar">Pendiente</span>';

  return `<li class="sol" data-id="${esc(s.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(nombre)}</b>
      <span class="sol__meta">${esc(s.empresa)}</span>
      ${pastilla}
    </div>
    <p class="sol__meta">Serie declarada: <code class="num">${esc(s.serie)}</code>${s.estado !== 'activo' ? ` · anuncio ${esc(s.estado)}` : ''}</p>
    ${repetidos ? `<p class="sol__meta sol__meta--aviso"><b>La misma placa aparece en ${miles(repetidos)} ${repetidos === 1 ? 'anuncio más' : 'anuncios más'}.</b> Mire de quién es antes de darla por buena.</p>` : ''}
    ${fotos.length
      ? `<div class="flota-fotos">${fotos.map((f, i) => `<a href="${esc(f.url)}" target="_blank" rel="noopener" aria-label="Foto ${i + 1} a tamaño completo"><img src="${esc(f.miniatura)}" alt="${esc(`Foto ${i + 1} de ${nombre}`)}"></a>`).join('')}</div>`
      : '<p class="sol__meta sol__meta--aviso">El anuncio no tiene fotos: no hay placa que leer.</p>'}
    ${rev ? `<p class="sol__meta">Revisada el ${cuando(s.serie_revisada)}${s.serie_revisada_por ? ` por ${esc(s.serie_revisada_por)}` : ''}${s.serie_nota ? ` · <b>Nota:</b> ${esc(s.serie_nota)}` : ''}</p>` : ''}
    <div class="sol__acciones">
      <a class="btn btn--linea btn--chico" href="equipo.html?id=${encodeURIComponent(s.id)}" target="_blank" rel="noopener">Ver la ficha</a>
      ${rev !== 'conforme' ? '<button type="button" class="btn btn--ambar btn--chico" data-serie="conforme">Coincide</button>' : ''}
      ${rev !== 'observada' ? '<button type="button" class="btn btn--linea btn--chico" data-serie="observada">Con observaciones</button>' : ''}
      ${rev ? '<button type="button" class="btn btn--linea btn--chico" data-serie="pendiente">Volver a pendiente</button>' : ''}
    </div>
  </li>`;
}

async function cargarSeries() {
  if (!$('#listaSeries')) return;
  avisarSeries('');
  const datos = await api(`/admin/series${SERIES_ESTADO ? `?estado=${encodeURIComponent(SERIES_ESTADO)}` : ''}`,
    { silencioso: true });
  if (!datos) return avisarSeries('No se pudieron cargar los números de serie.');

  const lista = datos.series || [];
  $('#listaSeries').innerHTML = lista.map(serieHTML).join('');
  const vacio = $('#seriesVacio');
  vacio.hidden = lista.length > 0;
  vacio.textContent = SERIES_VACIO[SERIES_ESTADO] || SERIES_VACIO[''];
}

async function enviarSerie(idAnuncio, resultado, nota) {
  try {
    await api(`/admin/anuncios/${encodeURIComponent(idAnuncio)}/serie`, {
      metodo: 'POST', cuerpo: { resultado, nota: nota || undefined },
    });
  } catch (e) {
    avisarSeries(e.message || 'No se pudo guardar la revisión.');
    return;
  }
  await cargarSeries();
  cargarEmpresas();
  cargarBitacora();
  avisarSeries(SERIE_HECHO[resultado], true);
}

function montarSeries() {
  if (!$('#listaSeries')) return;

  $('#filtrosSeries').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-serie-estado]');
    if (!boton) return;
    SERIES_ESTADO = boton.dataset.serieEstado;
    elegirFiltro(boton);
    cargarSeries();
  });

  $('#listaSeries').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-serie]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    if (!fila) return;
    const resultado = boton.dataset.serie;

    if (resultado !== 'observada') {
      boton.disabled = true;
      enviarSerie(fila.dataset.id, resultado).finally(() => { boton.disabled = false; });
      return;
    }
    // La nota es lo que lee el vendedor: sin ella no sabría qué corregir.
    pedirEnFila(fila, {
      texto: 'Qué no cuadra. Lo lee el vendedor en su panel.',
      boton: 'Guardar observación',
      obligatorio: true,
      falta: 'Escriba qué no cuadra: es lo que lee el vendedor.',
      avisar: avisarSeries,
    }, (nota) => enviarSerie(fila.dataset.id, 'observada', nota));
  });

  cargarSeries();
}

/* ═══ Recuperación de cuentas (fase 10.1) ════════════════
   Quien perdió el acceso a su correo pide pasar la cuenta a otro. Esta
   sección pone lo que dice el solicitante al lado de lo que la cuenta
   sabe, para cotejar. Los textos los escribe un visitante sin sesión:
   todo pasa por `esc`. Aprobar exige que hayan pasado las 72 h de espera
   (el servidor lo vuelve a comprobar y responde 409) y una cuenta detrás;
   los dos casos deshabilitan el botón con el porqué en el título. Aprobar
   y rechazar piden un motivo de al menos 15 caracteres, que queda en la
   bitácora. Los atributos son `data-recu-*` para no engancharse a los
   `data-estado` de la cola. */

let RECU_ESTADO = 'pendiente';
let RECU_ABIERTA = null;
const RECU_MOTIVO_MINIMO = 15;

const RECU_VACIO = {
  pendiente: 'No hay solicitudes de recuperación pendientes.',
  aprobada: 'Todavía no se ha aprobado ninguna recuperación.',
  rechazada: 'No hay recuperaciones rechazadas.',
  anulada: 'No hay recuperaciones anuladas (se anulan solas cuando el titular entra a su cuenta).',
  todas: 'No hay solicitudes de recuperación.',
};

function avisarRecu(mensaje, bien = false) {
  const aviso = $('#avisoRecu');
  if (!aviso) return;
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

/* ¿Ya pasó la espera? Solo orienta al botón: el veredicto es del servidor. */
const recuEnTiempo = (s) => !!s.resolver_desde && Date.now() >= new Date(s.resolver_desde).getTime();

function recuHTML(s) {
  const clase = { aprobada: 'sol--aprobada', rechazada: 'sol--rechazada', anulada: 'sol--rechazada' }[s.estado] || '';
  const pendiente = s.estado === 'pendiente';
  const enTiempo = recuEnTiempo(s);
  const sinCuenta = !s.usuario_id;
  const porque = sinCuenta ? 'Sin cuenta con ese correo solo se puede rechazar.'
    : !enTiempo ? `Todavía no: se puede resolver desde ${fechaHora(s.resolver_desde)}.` : '';

  return `<li class="sol ${clase}" data-id="${esc(s.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre num">${esc(s.referencia)}</b>
      <span class="sol__meta">${esc(s.nombre)}</span>
      <span class="sol__fecha">${fechaHora(s.creada)}</span>
    </div>
    <p class="sol__meta">Cuenta: ${esc(s.correo_cuenta)}${sinCuenta ? ' · <b>sin cuenta con ese correo</b>' : ''}</p>
    <p class="sol__meta">Contacto: ${esc(s.correo_contacto)} · Estado: <b>${esc(s.estado)}</b></p>
    ${pendiente ? `<p class="sol__meta">Se puede resolver desde ${esc(fechaHora(s.resolver_desde))}${enTiempo ? ' (ya se puede)' : ''}</p>` : ''}
    ${!pendiente && s.resuelta ? `<p class="sol__meta">${s.estado === 'anulada' ? 'Anulada' : 'Resuelta'} el ${esc(fechaHora(s.resuelta))}${s.motivo ? ` · ${esc(s.motivo)}` : ''}</p>` : ''}
    <div class="sol__acciones">
      <button type="button" class="btn btn--linea btn--chico" data-recu-accion="ver" aria-expanded="false">Ver expediente</button>
      ${pendiente ? `
      <button type="button" class="btn btn--ambar btn--chico" data-recu-accion="aprobar"${porque ? ` disabled title="${esc(porque)}"` : ''}>Aprobar</button>
      <button type="button" class="btn btn--linea btn--chico" data-recu-accion="rechazar">Rechazar</button>` : ''}
    </div>
    <div class="sol__detalle" data-recu-detalle hidden></div>
  </li>`;
}

const recuLinea = (rotulo, valor) => `<p class="sol__meta">${esc(rotulo)}: ${valor ? esc(valor) : '—'}</p>`;

function expedienteRecuHTML(e) {
  const c = e.cuenta;
  const o = e.organizacion;
  const izquierda = `<div>
      <h3 class="sol__nombre">Lo que dice el solicitante</h3>
      ${recuLinea('Nombre', e.nombre)}
      ${recuLinea('Teléfono', e.telefono)}
      ${recuLinea('RNC', e.rnc)}
      ${recuLinea('Correo de contacto', e.correo_contacto)}
      <p class="sol__meta">Detalle: ${esc(e.detalle || '—')}</p>
    </div>`;

  const derecha = !c ? `<div>
      <h3 class="sol__nombre">Lo que sabe la cuenta</h3>
      <p class="sol__meta">No hay cuenta con ese correo: solo se puede rechazar.</p>
    </div>` : `<div>
      <h3 class="sol__nombre">Lo que sabe la cuenta</h3>
      ${recuLinea('Nombre', c.nombre)}
      ${recuLinea('Correo', c.correo)}
      ${recuLinea('Celular', c.telefono)}
      ${recuLinea('Celular verificado', c.telefono_verificado ? fechaHora(c.telefono_verificado) : 'no')}
      ${recuLinea('Alta', c.creado ? fechaHora(c.creado) : '')}
      ${o ? recuLinea('Organización', `${o.nombre} (${o.tipo}${o.rnc ? `, RNC ${o.rnc}` : ''})`) : recuLinea('Organización', '')}
      ${recuLinea('Anuncios', `${e.anuncios ? e.anuncios.total : 0}${e.anuncios && e.anuncios.titulos.length ? ` · ${e.anuncios.titulos.join(', ')}` : ''}`)}
      <p class="sol__meta">Últimos pagos: ${(e.pagos || []).length ? '' : '—'}</p>
      ${(e.pagos || []).map((p) => `<p class="sol__meta num">${esc(fechaCorta(p.fecha))} · ${esc(p.referencia)} · ${esc(importePago(p.total))} · ${esc(p.estado)}${p.ncf ? ` · NCF ${esc(p.ncf)}` : ''}</p>`).join('')}
      ${recuLinea('Teléfonos verificados', (e.telefonosVerificados || []).join(', '))}
      <p class="sol__meta">Cambios de correo recientes: ${(e.cambiosCorreo || []).length ? '' : 'ninguno'}</p>
      ${(e.cambiosCorreo || []).map((x) => `<p class="sol__meta">${esc(fechaHora(x.creado))} · ${esc(x.anterior)} → ${esc(x.nuevo)} · ${esc(x.via)}${x.revertido ? ' · revertido' : ''}</p>`).join('')}
      <p class="sol__meta">Cambios de celular recientes: ${(e.cambiosTelefono || []).length ? '' : 'ninguno'}</p>
      ${(e.cambiosTelefono || []).map((x) => `<p class="sol__meta">${esc(fechaHora(x.creado))} · ${esc(x.anterior || '—')} → ${esc(x.nuevo || '—')} · ${esc(x.via)}</p>`).join('')}
    </div>`;

  return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1.25rem">${izquierda}${derecha}</div>`;
}

async function alternarExpedienteRecu(id, caja, boton) {
  if (!caja.hidden) {
    caja.hidden = true;
    boton.setAttribute('aria-expanded', 'false');
    RECU_ABIERTA = null;
    return;
  }
  boton.disabled = true;
  try {
    const e = await api(`/admin/recuperaciones/${encodeURIComponent(id)}`);
    if (!e) throw new Error('No hay conexión con el servidor.');
    caja.innerHTML = expedienteRecuHTML(e);
    caja.hidden = false;
    boton.setAttribute('aria-expanded', 'true');
    RECU_ABIERTA = id;
  } catch (err) {
    avisarRecu(err.message || 'No se pudo abrir el expediente.');
  } finally {
    boton.disabled = false;
  }
}

async function cargarRecu() {
  if (!$('#listaRecu')) return;
  const datos = await api(`/admin/recuperaciones?estado=${encodeURIComponent(RECU_ESTADO)}`, { silencioso: true });
  if (!datos) return avisarRecu('No se pudieron cargar las solicitudes de recuperación.');

  const lista = datos.solicitudes || [];
  $('#listaRecu').innerHTML = lista.map(recuHTML).join('');
  const vacio = $('#recuVacia');
  vacio.hidden = lista.length > 0;
  vacio.textContent = RECU_VACIO[RECU_ESTADO] || RECU_VACIO.pendiente;

  const pendientes = RECU_ESTADO === 'pendiente'
    ? lista
    : ((await api('/admin/recuperaciones?estado=pendiente', { silencioso: true })) || {}).solicitudes;
  const n = Array.isArray(pendientes) ? pendientes.length : null;
  $('#metaRecu').textContent = n == null ? '' : n === 0 ? 'Ninguna en espera' : `${n} en espera`;
}

async function resolverRecu(id, accion, motivo) {
  try {
    const datos = await api(`/admin/recuperaciones/${encodeURIComponent(id)}/${accion}`, {
      metodo: 'POST', cuerpo: { motivo },
    });
    if (!datos) throw new Error('No hay conexión con el servidor.');
    await cargarRecu();
    cargarBitacora();
    avisarRecu(accion === 'aprobar'
      ? 'Aprobada. El correo de la cuenta cambió y se avisó a los dos correos.'
      : 'Rechazada. Se avisó al correo de contacto.', true);
  } catch (e) {
    // Un 409 quiere decir que la fila ya no es lo que se ve en pantalla.
    if (e && e.codigo === 409) await cargarRecu();
    avisarRecu(e.message || 'No se pudo resolver la solicitud.');
  }
}

function montarRecuperaciones() {
  if (!$('#listaRecu')) return;

  $('#filtrosRecu').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-recu-estado]');
    if (!boton) return;
    RECU_ESTADO = boton.dataset.recuEstado;
    elegirFiltro(boton);
    avisarRecu('');
    cargarRecu();
  });

  $('#listaRecu').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-recu-accion]');
    if (!boton || boton.disabled) return;
    const fila = boton.closest('.sol');
    if (!fila) return;
    const accion = boton.dataset.recuAccion;

    if (accion === 'ver') {
      return alternarExpedienteRecu(fila.dataset.id, fila.querySelector('[data-recu-detalle]'), boton);
    }

    // Aprobar y rechazar comparten sitio en la fila: pulsar la otra cambia de caja.
    const abierta = fila.querySelector('.sol__motivo');
    if (abierta && abierta.dataset.recu !== accion) abierta.remove();

    const aprobar = accion === 'aprobar';
    pedirMotivo(fila, (motivo) => resolverRecu(fila.dataset.id, accion, motivo), {
      placeholder: aprobar
        ? 'Cómo se comprobó la identidad (qué datos coinciden). Queda en la bitácora.'
        : 'Por qué se rechaza. Se le informa al contacto que escriba a soporte.',
      etiqueta: aprobar ? 'Motivo de la aprobación' : 'Motivo del rechazo',
      confirmar: aprobar ? 'Confirmar aprobación' : 'Confirmar rechazo',
      falta: `Escriba el motivo, con al menos ${RECU_MOTIVO_MINIMO} caracteres.`,
      minimo: RECU_MOTIVO_MINIMO,
      maximo: 500,
      avisarCon: avisarRecu,
    });
    const caja = fila.querySelector('.sol__motivo');
    if (caja) caja.dataset.recu = accion;
  });

  cargarRecu();
}

/* ═══ Pagos por transferencia ════════════════════════════
   El servidor no puede saber cuándo entra el dinero en la cuenta: lo
   confirma una persona desde aquí. Al marcarlo recibido se activa lo
   lo comprado y se emite el comprobante en ese momento; al anularlo no se
   otorga nada y el cliente recibe el motivo por correo.

   Una ampliación cuya membresía ya no existe no ofrece «recibido»: el
   servidor la rechazaría con 409 (D-07), y el botón solo invitaría a
   pulsarlo. Lo único que procede es anularla y devolver el dinero.

   El correo del comprador se pinta como texto y sin enlace de teléfono:
   el soporte es por correo y el asistente, nada más. Los atributos son
   `data-pagos-*` para no engancharse a los `data-estado` de la cola. */

let PAGOS_ESTADO = 'pendiente';

const PAGOS_VACIO = {
  pendiente: 'No hay transferencias pendientes.',
  aprobado: 'Todavía no se ha recibido ninguna transferencia.',
  rechazado: 'No hay transferencias anuladas.',
};

function avisarPagos(mensaje, bien = false) {
  const aviso = $('#avisoPagos');
  if (!aviso) return;
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

/* Con céntimos: el total lleva ITBIS y rara vez es redondo, y el
   personal lo coteja contra el extracto del banco cifra a cifra. */
const importePago = (n) => `RD$${Number(n || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
})}`;

/* La consola es el único sitio donde se ve el ajuste del 3 % (MOD-02):
   el personal lo necesita para cotejar el extracto del banco contra el
   comprobante emitido. Un pago anterior a esta columna trae `base` NULL:
   se lee como base = subtotal, no se ajustó nada y no se inventa una cifra. */
function pagoHTML(p) {
  const clase = { aprobado: 'sol--aprobada', rechazado: 'sol--rechazada' }[p.estado] || '';
  const huerfana = p.estado === 'pendiente' && p.membresiaViva === false;
  const f = p.factura;

  return `<li class="sol ${clase}" data-id="${esc(p.id)}" data-referencia="${esc(p.referencia)}" data-total="${esc(p.total)}">
    <div class="sol__cabeza">
      <b class="sol__nombre num">${esc(p.referencia)}</b>
      <span class="sol__meta">${esc(p.organizacion || '')}</span>
      <span class="sol__fecha">${fechaHora(p.creado)}</span>
    </div>
    <p class="sol__meta">${esc(p.concepto || 'Membresía')} · <b class="num">${esc(importePago(p.total))}</b></p>
    <p class="sol__meta num">Base ${esc(importePago(p.base ?? p.subtotal))} · ${p.base == null ? 'sin ajuste' : `Ajuste ${esc(importePago(p.ajuste))}`} · ITBIS ${esc(importePago(p.itbis))} · Total ${esc(importePago(p.total))}</p>
    ${p.correoCliente ? `<p class="sol__meta">Comprador: ${esc(p.correoCliente)}</p>` : ''}
    ${huerfana ? `<p class="sol__meta sol__meta--aviso">La membresía que ampliaba este pago ya no existe: anúlelo y devuelva la transferencia.</p>` : ''}
    ${p.estado === 'aprobado' ? `<p class="sol__meta">Recibido${p.confirmado ? ` el ${fechaHora(p.confirmado)}` : ''} · ${f
      ? `${f.ncf ? 'comprobante' : 'recibo'} <span class="num">${esc(f.ncf || f.numero)}</span>`
      : 'sin comprobante emitido: vuelva a marcarlo como recibido para emitirlo'}</p>` : ''}
    ${p.estado === 'rechazado' ? `<p class="sol__meta">Anulado${p.actualizado ? ` el ${fechaHora(p.actualizado)}` : ''} · no se otorgó nada ni se emitió comprobante</p>` : ''}
    ${p.estado === 'pendiente' ? `
    <div class="sol__acciones">
      ${huerfana ? '' : '<button type="button" class="btn btn--ambar btn--chico" data-pago-accion="recibido">Marcar recibido</button>'}
      <button type="button" class="btn btn--linea btn--chico" data-pago-accion="anular">Anular</button>
    </div>` : ''}
    ${p.estado === 'aprobado' && !f ? `
    <div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-pago-accion="recibido">Emitir el comprobante</button>
    </div>` : ''}
  </li>`;
}

async function cargarPagos() {
  if (!$('#listaPagos')) return;
  const datos = await api(`/admin/pagos?estado=${encodeURIComponent(PAGOS_ESTADO)}`, { silencioso: true });
  if (!datos) return avisarPagos('No se pudieron cargar los pagos por transferencia.');

  const lista = datos.pagos || [];
  $('#listaPagos').innerHTML = lista.map(pagoHTML).join('');
  const vacio = $('#pagosVacia');
  vacio.hidden = lista.length > 0;
  vacio.textContent = PAGOS_VACIO[PAGOS_ESTADO] || PAGOS_VACIO.pendiente;

  const pendientes = PAGOS_ESTADO === 'pendiente'
    ? lista
    : ((await api('/admin/pagos?estado=pendiente', { silencioso: true })) || {}).pagos;
  const n = Array.isArray(pendientes) ? pendientes.length : null;
  $('#metaPagos').textContent = n == null ? ''
    : n === 0 ? 'Ninguna en espera' : `${n} en espera`;
}

/* ═══ Consola de solo lectura (fase 05.4, MOD-14) ═════════
   Publicaciones por estado, pagos de TODOS los métodos y renovaciones.
   Aquí no hay botones que escriban: marcar recibido y anular siguen solo
   en «Pagos por transferencia». «Anulado» es `rechazado` en los datos.
   Cada carga tiene su propio try/catch: `api()` lanza si la respuesta no
   es ok, y una sección caída no debe tumbar a las demás. */

const PUB_ESTADOS = [
  ['activo', 'Activas'], ['pausado', 'Pausadas'], ['vendido', 'Vendidas'], ['vencido', 'Vencidas'],
  ['retirado', 'Retiradas'], ['pendiente_pago', 'Pendientes de pago'],
];
let PUB_ESTADO = 'activo';

function pintarFiltrosPublicaciones(recuentos) {
  const caja = $('#filtrosPublicaciones');
  if (!caja) return;
  caja.innerHTML = PUB_ESTADOS.map(([clave, rotulo]) => {
    const activo = clave === PUB_ESTADO;
    const n = recuentos && recuentos[clave] != null ? ` (${miles(recuentos[clave])})` : '';
    return `<button type="button" class="btn ${activo ? 'btn--ambar' : 'btn--linea'} btn--chico" data-pub-estado="${esc(clave)}" role="tab" aria-selected="${activo}">${esc(rotulo)}${n}</button>`;
  }).join('');
}

function publicacionHTML(a) {
  const equipo = [a.marca_nombre || nombreMarca(a.marca), a.modelo, a.anio].filter((x) => x && String(x).trim()).join(' ') || 'Borrador sin datos';
  return `<li class="sol" data-id="${esc(a.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(equipo)}</b>
      <span class="sol__meta">${esc(a.organizacion || '')}</span>
      <span class="sol__fecha">${fechaHora(a.actualizado)}</span>
    </div>
    <p class="sol__meta">Plan: ${esc(a.plan_nombre || '—')} · Vence: ${a.vence ? fechaCorta(a.vence) : '—'} · Creado: ${fechaCorta(a.creado)}</p>
  </li>`;
}

async function cargarPublicacionesConsola() {
  if (!$('#listaPublicaciones')) return;
  const aviso = $('#avisoPublicaciones');
  try {
    const datos = await api(`/admin/publicaciones?estado=${encodeURIComponent(PUB_ESTADO)}`, { silencioso: true });
    if (!datos) throw new Error('sin datos');
    aviso.hidden = true;
    pintarFiltrosPublicaciones(datos.recuentos);
    const lista = datos.publicaciones || [];
    $('#listaPublicaciones').innerHTML = lista.map(publicacionHTML).join('');
    $('#publicacionesVacia').hidden = lista.length > 0;
    $('#metaPublicaciones').textContent = `${miles(lista.length)} ${lista.length === 1 ? 'publicación' : 'publicaciones'}`
      + (lista.length >= 200 ? ' (las más recientes)' : '');
  } catch (_) {
    aviso.hidden = false;
    aviso.textContent = 'No se pudieron cargar las publicaciones.';
  }
}

const TIPOS_COBRO_ROTULO = { compra: 'Compra', publicacion: 'Publicación', ampliacion: 'Ampliación', renovacion: 'Renovación' };
const ESTADOS_COBRO_ROTULO = { pendiente: 'Pendiente', aprobado: 'Aprobado', rechazado: 'Anulado', devuelto: 'Devuelto' };
const METODOS_ROTULO = { transferencia: 'Transferencia', demo: 'Demostración', 'sin-costo': 'Sin costo', cardnet: 'CardNet' };
let COBROS_TIPO = '';
let COBROS_ESTADO = '';

function cobroHTML(p) {
  const clase = { aprobado: 'sol--aprobada', rechazado: 'sol--rechazada' }[p.estado] || '';
  return `<li class="sol ${clase}" data-id="${esc(p.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre num">${esc(p.referencia || p.id)}</b>
      <span class="sol__meta">${esc(p.organizacion || '')}</span>
      <span class="sol__fecha">${fechaHora(p.creado)}</span>
    </div>
    <p class="sol__meta">${esc(p.concepto || 'Membresía')}${p.anuncio_titulo ? ` · Anuncio: ${esc(p.anuncio_titulo)}` : ''}</p>
    <p class="sol__meta">${esc(TIPOS_COBRO_ROTULO[p.tipo] || 'Membresía')}${p.tipo === 'renovacion' ? ` ${p.automatica ? '(Automática)' : '(Manual)'}` : ''} · ${esc(METODOS_ROTULO[p.procesador] || p.procesador)} · ${p.sinAplicar ? 'Aprobado sin aplicar' : esc(ESTADOS_COBRO_ROTULO[p.estado] || p.estado)}</p>
    <p class="sol__meta num">Base ${esc(importePago(p.base ?? p.subtotal))} · ${p.base == null ? 'sin ajuste' : `Ajuste ${esc(importePago(p.ajuste))}`} · ITBIS ${esc(importePago(p.itbis))} · Total ${esc(importePago(p.total))}</p>
    ${p.sinAplicar ? `<div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-cobro-devolver>Marcar devuelto</button>
    </div>` : ''}
  </li>`;
}

function abrirDevolucionSinAplicar(fila) {
  if (fila.querySelector('.sol__motivo')) return;
  const formulario = document.createElement('form');
  formulario.className = 'sol__motivo';
  formulario.innerHTML = `
    <p class="sol__meta sol__meta--aviso">Devuelva primero el dinero en el portal de CardNet. Esto solo deja constancia: no mueve dinero ni emite comprobante.</p>
    <label class="campo-v"><span>Motivo de la devolución</span>
      <textarea minlength="10" maxlength="500" required></textarea></label>
    <p class="acceso__aviso" data-error-devolucion hidden></p>
    <div class="sol__acciones">
      <button type="submit" class="btn btn--ambar btn--chico">Confirmar</button>
      <button type="button" class="btn btn--linea btn--chico" data-cobro-cancelar>Cancelar</button>
    </div>`;
  fila.appendChild(formulario);
  formulario.querySelector('textarea').focus();
}

async function confirmarDevolucionSinAplicar(formulario) {
  const fila = formulario.closest('.sol');
  const motivo = formulario.querySelector('textarea').value.trim();
  const error = formulario.querySelector('[data-error-devolucion]');
  const boton = formulario.querySelector('button[type="submit"]');
  if (motivo.length < 10 || motivo.length > 500) {
    error.textContent = 'Escriba el motivo de la devolución (de 10 a 500 caracteres).';
    error.hidden = false;
    return;
  }
  boton.disabled = true;
  error.hidden = true;
  try {
    await api(`/admin/pagos/${encodeURIComponent(fila.dataset.id)}/devolver-sin-aplicar`, {
      metodo: 'POST', cuerpo: { motivo },
    });
    await cargarCobrosConsola();
    cargarBitacora();
  } catch (e) {
    error.textContent = e.message || 'No se pudo marcar el cobro como devuelto.';
    error.hidden = false;
    boton.disabled = false;
  }
}

async function cargarCobrosConsola() {
  if (!$('#listaCobros')) return;
  const aviso = $('#avisoCobros');
  try {
    const q = [];
    if (COBROS_TIPO) q.push(`tipo=${encodeURIComponent(COBROS_TIPO)}`);
    if (COBROS_ESTADO) q.push(`estado=${encodeURIComponent(COBROS_ESTADO)}`);
    const datos = await api(`/admin/cobros${q.length ? `?${q.join('&')}` : ''}`, { silencioso: true });
    if (!datos) throw new Error('sin datos');
    aviso.hidden = true;
    const lista = datos.cobros || [];
    $('#listaCobros').innerHTML = lista.map(cobroHTML).join('');
    $('#cobrosVacia').hidden = lista.length > 0;
    $('#metaCobros').textContent = `${miles(lista.length)} ${lista.length === 1 ? 'pago' : 'pagos'}`
      + (lista.length >= 200 ? ' (los más recientes)' : '');
  } catch (_) {
    aviso.hidden = false;
    aviso.textContent = 'No se pudieron cargar los pagos.';
  }
}

async function cargarRenovacionesConsola() {
  if (!$('#listaRenovaciones')) return;
  const aviso = $('#avisoRenovaciones');
  try {
    const datos = await api('/admin/renovaciones', { silencioso: true });
    if (!datos) throw new Error('sin datos');
    aviso.hidden = true;
    const r = datos.recuentos || {};
    $('#recuentoRenovaciones').textContent = `Pendientes: ${miles(r.pendiente || 0)} · Aprobadas: ${miles(r.aprobado || 0)} · Anuladas: ${miles(r.rechazado || 0)}`;
    $('#automaticasMarcadas').textContent = `Con renovación automática marcada: ${miles(datos.automaticasMarcadas || 0)}`;
    const lista = datos.renovaciones || [];
    $('#listaRenovaciones').innerHTML = lista.map(cobroHTML).join('');
    $('#renovacionesVacia').hidden = lista.length > 0;
  } catch (_) {
    aviso.hidden = false;
    aviso.textContent = 'No se pudieron cargar las renovaciones.';
  }
}

function montarConsolaLectura() {
  if ($('#listaPublicaciones')) {
    pintarFiltrosPublicaciones(null);
    $('#filtrosPublicaciones').addEventListener('click', (ev) => {
      const boton = ev.target.closest('button[data-pub-estado]');
      if (!boton) return;
      PUB_ESTADO = boton.dataset.pubEstado;
      cargarPublicacionesConsola();
    });
    cargarPublicacionesConsola();
  }
  if ($('#listaCobros')) {
    $('#listaCobros').addEventListener('click', (ev) => {
      const cancelar = ev.target.closest('button[data-cobro-cancelar]');
      if (cancelar) return cancelar.closest('.sol__motivo').remove();
      const boton = ev.target.closest('button[data-cobro-devolver]');
      if (boton) abrirDevolucionSinAplicar(boton.closest('.sol'));
    });
    $('#listaCobros').addEventListener('submit', (ev) => {
      if (!ev.target.matches('.sol__motivo')) return;
      ev.preventDefault();
      confirmarDevolucionSinAplicar(ev.target);
    });
    $('#filtrosCobros').addEventListener('click', (ev) => {
      const boton = ev.target.closest('button[data-cobros-tipo]');
      if (!boton) return;
      COBROS_TIPO = boton.dataset.cobrosTipo;
      elegirFiltro(boton);
      cargarCobrosConsola();
    });
    $('#filtrosCobrosEstado').addEventListener('click', (ev) => {
      const boton = ev.target.closest('button[data-cobros-estado]');
      if (!boton) return;
      COBROS_ESTADO = boton.dataset.cobrosEstado;
      elegirFiltro(boton);
      cargarCobrosConsola();
    });
    cargarCobrosConsola();
  }
  cargarRenovacionesConsola();
}

/* Lo que cambia al resolver un pago: la propia lista, la bitácora (la
   acción tiene que verse ya, sin recargar la página) y los comprobantes
   emitidos, si esa sección está montada, porque acaba de entrar uno. */
async function refrescarTrasPago() {
  await cargarPagos();
  cargarBitacora();
  if ($('#listaFacturasAdmin')) cargarFacturasAdmin();
}

/* Un 409 significa que la fila ya no es lo que el personal tiene en
   pantalla (otra persona la resolvió, o la membresía desapareció entre
   medias): se recarga para que vea el estado real. El mensaje del
   servidor se deja tal cual, porque dice qué hacer. */
async function falloPago(e, porDefecto) {
  if (e && e.codigo === 409) await cargarPagos();
  avisarPagos((e && e.message) || porDefecto);
}

async function marcarRecibido(id, motivo) {
  try {
    const datos = await api(`/admin/pagos/${encodeURIComponent(id)}/recibido`, {
      metodo: 'POST', cuerpo: motivo ? { motivo } : {},
    });
    if (!datos) throw new Error('No hay conexión con el servidor.');

    // Recargar antes de avisar, como en la bandeja: así el aviso no se
    // pinta sobre una lista que todavía enseña el pago como pendiente.
    await refrescarTrasPago();
    /* Sin secuencia B02, a un cliente sin RNC le toca un recibo no
       fiscal: sale con su número y sin NCF. No es un fallo, pero hay
       que decir lo que se emitió de verdad. */
    const c = datos.comprobante;
    if (datos.aviso) return avisarPagos(datos.aviso);
    let texto = 'Recibido. Se activó lo comprado.';
    if (c && c.ncf) texto = `Recibido. Se activó lo comprado y se emitió el comprobante ${c.ncf}.`;
    else if (c && c.numero) texto = `Recibido. Se activó lo comprado y se emitió el recibo ${c.numero} (sin NCF).`;
    avisarPagos(texto, true);
  } catch (e) {
    await falloPago(e, 'No se pudo marcar el pago como recibido.');
  }
}

async function anularPago(id, motivo) {
  try {
    const datos = await api(`/admin/pagos/${encodeURIComponent(id)}/anular`, {
      metodo: 'POST', cuerpo: { motivo },
    });
    if (!datos) throw new Error('No hay conexión con el servidor.');
    await refrescarTrasPago();
    avisarPagos('Anulado. No se otorgó nada ni se emitió comprobante.', true);
  } catch (e) {
    await falloPago(e, 'No se pudo anular el pago.');
  }
}

/* La confirmación se abre en la propia fila, como el motivo de rechazo
   de la cola, y repite el importe y la referencia: son las dos cifras
   que hay que cotejar contra el extracto antes de pulsar. La referencia
   del banco es opcional y viaja como `motivo`, que es lo que la
   bitácora guarda junto a la acción. */
function pedirRecibido(fila) {
  if (fila.querySelector('.sol__motivo')) return;

  const caja = document.createElement('div');
  caja.className = 'sol__motivo';
  caja.innerHTML = `
    <p class="sol__meta">Confirmar que recibió <b class="num">${esc(importePago(fila.dataset.total))}</b>
      con la referencia <b class="num">${esc(fila.dataset.referencia)}</b>.</p>
    <label class="campo-v"><span>Referencia del banco (opcional)</span>
      <input type="text" maxlength="300" autocomplete="off"></label>
    <div class="sol__acciones">
      <button type="button" class="btn btn--ambar btn--chico" data-recibido="confirmar">Confirmar recibido</button>
      <button type="button" class="btn btn--linea btn--chico" data-recibido="cancelar">Cancelar</button>
    </div>`;
  fila.appendChild(caja);
  caja.querySelector('input').focus();

  caja.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-recibido]');
    if (!btn) return;
    if (btn.dataset.recibido === 'cancelar') return caja.remove();
    if (btn.disabled) return;

    btn.disabled = true;
    try {
      await marcarRecibido(fila.dataset.id, caja.querySelector('input').value.trim());
    } finally {
      btn.disabled = false;
    }
  });
}

function montarPagos() {
  if (!$('#listaPagos')) return;

  $('#filtrosPagos').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-pagos-estado]');
    if (!boton) return;
    PAGOS_ESTADO = boton.dataset.pagosEstado;
    elegirFiltro(boton);
    avisarPagos('');
    cargarPagos();
  });

  $('#listaPagos').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-pago-accion]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    if (!fila) return;
    const accion = boton.dataset.pagoAccion;

    // Las dos cajas comparten sitio en la fila: pulsar la otra acción
    // cambia de caja en vez de quedarse sin respuesta.
    const abierta = fila.querySelector('.sol__motivo');
    if (abierta && abierta.dataset.pago !== accion) abierta.remove();

    if (accion === 'recibido') {
      pedirRecibido(fila);
    } else if (accion === 'anular') {
      pedirMotivo(fila, (motivo) => anularPago(fila.dataset.id, motivo), {
        placeholder: 'Por qué se anula. Se le envía al cliente tal cual.',
        etiqueta: 'Motivo de la anulación',
        confirmar: 'Confirmar anulación',
        falta: 'Escriba por qué se anula, con al menos cinco caracteres.',
        minimo: 5,
        maximo: 300,
        avisarCon: avisarPagos,
      });
    }
    const caja = fila.querySelector('.sol__motivo');
    if (caja) caja.dataset.pago = accion;
  });

  cargarPagos();
}

/* ═══ Flota propia ═══════════════════════════════════════
   Los equipos de alquiler y las camas de transporte. Estaban escritos
   a mano en assets/data.js, así que quitar una excavadora del alquiler
   obligaba a editar código y volver a desplegar.

   Se desactiva en vez de borrarse: una cama retirada del servicio
   suele volver, y borrarla perdería el histórico de cotizaciones que
   la mencionan. El botón de eliminar existe para lo creado por error.
   ═══════════════════════════════════════════════════════ */

let SERVICIO = 'alquiler';

function avisarFlota(mensaje, bien = false) {
  const aviso = $('#avisoFlota');
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

function flotaHTML(f) {
  /* La capacidad manda sobre todo lo demás: es lo que distingue un tipo
     de equipo de otro para quien lo alquila. */
  const medida = SERVICIO === 'transporte'
    ? (f.capacidad_texto || `hasta ${Number(f.capacidad) || '—'} t`)
    : [f.capacidad_texto, `por ${f.unidad || 'día'}`].filter(Boolean).join(' · ');

  const fotos = f.fotos || [];

  return `<li class="sol${f.activo ? '' : ' sol--rechazada'}" data-id="${esc(f.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(f.nombre)}</b>
      <span class="sol__meta">${esc(medida)}</span>
      ${f.activo ? '' : '<span class="pastilla pastilla--roja">Fuera de servicio</span>'}
    </div>
    ${f.detalle ? `<p class="sol__meta">${esc(f.detalle)}</p>` : ''}
    ${fotos.length
      ? `<div class="flota-fotos">${fotos.map((x) => `<img src="${esc(x.url)}" alt="${esc(x.alt || f.nombre)}">`).join('')}</div>`
      : '<p class="sol__meta sol__meta--aviso">Sin fotografías. Con una sola imagen el cliente espera esa máquina en concreto; con varias de marcas distintas entiende que se le entrega la disponible.</p>'}
    <div class="sol__acciones">
      <button type="button" class="btn btn--linea btn--chico" data-flota="alternar">
        ${f.activo ? 'Retirar del servicio' : 'Volver a poner'}
      </button>
      <button type="button" class="btn btn--linea btn--chico" data-flota="subir">Subir</button>
      <button type="button" class="btn btn--linea btn--chico" data-flota="borrar">Eliminar</button>
    </div>
  </li>`;
}

async function cargarFlota() {
  avisarFlota('');
  try {
    const datos = await api(`/admin/flota/${SERVICIO}`);
    if (!datos) return avisarFlota('No hay conexión con el servidor.');
    $('#listaFlota').innerHTML = datos.flota.length
      ? datos.flota.map(flotaHTML).join('')
      : '<li class="revision__vacio">No hay nada en esta flota todavía.</li>';
  } catch (e) {
    avisarFlota(e.message);
  }
}

/* Sube un puesto intercambiando el orden con el de arriba. Mover con
   dos botones es más fiable que arrastrar, sobre todo desde el móvil,
   que es donde se administra esto la mitad de las veces. */
async function subirEnFlota(id) {
  const filas = [...document.querySelectorAll('#listaFlota .sol')];
  const i = filas.findIndex((f) => f.dataset.id === id);
  if (i <= 0) return;

  const anterior = filas[i - 1].dataset.id;
  await api(`/admin/flota/item/${encodeURIComponent(id)}`, { metodo: 'PATCH', cuerpo: { orden: i - 1 } });
  await api(`/admin/flota/item/${encodeURIComponent(anterior)}`, { metodo: 'PATCH', cuerpo: { orden: i } });
  await cargarFlota();
}

function montarFlota() {
  if (!document.getElementById('listaFlota')) return;

  /* Las pestañas de los servicios apagados se retiran, y con ellas la
     tentación de alimentar una flota que no se enseña en ningún sitio.
     Si mañana se enciende el transporte, la pestaña vuelve sola: el
     interruptor está en assets/servicios.js. */
  $$('[data-servicio]').forEach((boton) => {
    const cual = boton.dataset.servicio;
    boton.hidden = !seOfrece(cual) && cual !== 'alquiler';
  });

  const activos = ['alquiler', 'transporte'].filter((s) => s === 'alquiler' || seOfrece(s));
  const meta = document.getElementById('metaFlota');
  if (meta) {
    meta.textContent = `Lo que aparece en ${activos.map((s) => (s === 'alquiler' ? 'Alquiler' : 'Transporte')).join(' y en ')}`;
  }

  // Alquiler pide unidad de cobro; transporte, capacidad.
  const pintarCampos = () => {
    $('#campoUnidad').hidden = SERVICIO !== 'alquiler';
    $('#campoCapacidad').hidden = SERVICIO !== 'transporte';
  };

  $$('[data-servicio]').forEach((boton) => {
    boton.addEventListener('click', () => {
      SERVICIO = boton.dataset.servicio;
      $$('[data-servicio]').forEach((b) => {
        b.setAttribute('aria-selected', String(b === boton));
        b.classList.toggle('btn--ambar', b === boton);
        b.classList.toggle('btn--linea', b !== boton);
      });
      pintarCampos();
      cargarFlota();
    });
  });
  pintarCampos();

  $('#listaFlota').addEventListener('click', async (ev) => {
    const boton = ev.target.closest('button[data-flota]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    const id = fila.dataset.id;

    try {
      switch (boton.dataset.flota) {
        case 'alternar': {
          const activo = !fila.classList.contains('sol--rechazada');
          await api(`/admin/flota/item/${encodeURIComponent(id)}`, {
            metodo: 'PATCH', cuerpo: { activo: !activo },
          });
          await cargarFlota();
          avisarFlota(activo ? 'Retirado del servicio.' : 'De vuelta en servicio.', true);
          break;
        }
        case 'subir':
          await subirEnFlota(id);
          break;
        case 'borrar': {
          const nombre = fila.querySelector('.sol__nombre').textContent;
          // eslint-disable-next-line no-alert
          if (!confirm(`¿Eliminar «${nombre}» de la flota? Esto no se puede deshacer.`)) return;
          await api(`/admin/flota/item/${encodeURIComponent(id)}`, { metodo: 'DELETE' });
          await cargarFlota();
          avisarFlota('Eliminado.', true);
          break;
        }
        default:
      }
    } catch (e) {
      avisarFlota(e.message);
    }
  });

  /* Las fotos se suben al elegirlas, no al enviar: así el equipo ve si
     alguna falló antes de dar de alta el tipo. Se reducen en el
     navegador, igual que en publicar.js. */
  let FOTOS_FLOTA = [];
  const entradaFotos = $('#fl-fotos');
  entradaFotos.addEventListener('change', async () => {
    const archivos = [...(entradaFotos.files || [])].slice(0, 8);
    const estado = $('#flEstadoFotos');
    if (!archivos.length) { FOTOS_FLOTA = []; return; }

    estado.textContent = `Subiendo ${archivos.length}…`;
    try {
      FOTOS_FLOTA = [];
      for (const archivo of archivos) {
        // Secuencial y no en paralelo: ocho canvas a la vez en un móvil
        // se queda sin memoria y falla la última sin decir por qué.
        // eslint-disable-next-line no-await-in-loop
        FOTOS_FLOTA.push({ url: await reducirYSubir(archivo, 1200) });
      }
      estado.textContent = `${FOTOS_FLOTA.length} ${FOTOS_FLOTA.length === 1 ? 'fotografía lista' : 'fotografías listas'}.`;
    } catch (e) {
      FOTOS_FLOTA = [];
      estado.textContent = `No se pudieron subir: ${e.message}`;
    }
  });

  $('#formFlota').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const cuerpo = {
      nombre: $('#fl-nombre').value.trim(),
      detalle: $('#fl-detalle').value.trim(),
      capacidadTexto: $('#fl-capacidad-texto').value.trim(),
      icono: $('#fl-icono').value,
      fotos: FOTOS_FLOTA,
    };
    if (SERVICIO === 'alquiler') cuerpo.unidad = $('#fl-unidad').value;
    else cuerpo.capacidad = $('#fl-capacidad').value;

    try {
      const r = await api(`/admin/flota/${SERVICIO}`, { metodo: 'POST', cuerpo });
      if (!r) throw new Error('No hay conexión con el servidor.');
      $('#formFlota').reset();
      FOTOS_FLOTA = [];
      $('#flEstadoFotos').textContent = 'Varias, y de marcas distintas: enseñar una sola promete esa máquina en concreto.';
      $('#altaFlota').open = false;
      await cargarFlota();
      avisarFlota(`«${r.elemento.nombre}» añadido a ${SERVICIO}.`, true);
    } catch (e) {
      avisarFlota(e.message);
    }
  });

  cargarFlota();
}

/* ═══ Publicidad de la portada ═══════════════════════════ */

/* La imagen se sube antes de crear la campaña, por la misma ruta que
   las fotos de los anuncios: se guarda en disco y aquí solo queda la
   ruta. Se reduce en el navegador antes de mandarla, igual que en
   publicar.js, para no subir un archivo de cámara de 6 MB. */
let IMAGEN_PUB = null;

function avisarPub(mensaje, bien = false) {
  const aviso = $('#avisoPub');
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

/* Las letras son las del tarifario que se le enseña al anunciante: así
   lo que se vende y lo que se administra se llaman igual. */
const NOMBRE_ESPACIO = {
  superior: 'A · Horizontal',
  catalogo: 'B · Catálogo',
  bloque: 'C · Bloque de portada',
  ficha: 'D · Ficha de equipo',
  'lateral-izq': 'E · Lateral izquierdo',
  'lateral-der': 'E · Lateral derecho',
  'movil-superior': 'F · Superior móvil',
  'movil-cuadro': 'G · Cuadro de portada',
  'movil-lista': 'H · Cuadro en listas',
};

/* Ancho al que se guarda la imagen de cada formato: el doble del que se
   ve, para que no salga borrosa en pantallas de mucha densidad. Subir
   un 1216×160 a 480 px lo dejaba ilegible. */
const ANCHO_SUBIDA = {
  superior: 1600,
  catalogo: 1280,
  bloque: 1200,
  ficha: 600,
  'lateral-izq': 480,
  'lateral-der': 480,
  'movil-superior': 640,
  'movil-cuadro': 672,
  'movil-lista': 672,
};

/* Una campaña puede estar encendida y aun así no verse: por eso el
   estado que se muestra es el REAL, no el valor de `activo`. */
function estadoPub(p) {
  const hoy = new Date().toISOString().slice(0, 10);
  if (!p.activo) return { texto: 'Apagada', clase: 'pastilla--roja' };
  if (p.desde && p.desde > hoy) return { texto: `Empieza el ${p.desde}`, clase: 'pastilla--ambar' };
  if (p.hasta && p.hasta < hoy) return { texto: `Terminó el ${p.hasta}`, clase: 'pastilla--roja' };
  return { texto: 'En portada', clase: 'pastilla--verde' };
}

function pubHTML(p) {
  const est = estadoPub(p);
  const ctr = p.impresiones
    ? `${miles(p.impresiones)} impresiones · ${miles(p.clics)} clics · ${((p.clics / p.impresiones) * 100).toFixed(1)} %`
    : 'Sin impresiones todavía';

  return `<li class="sol${est.clase === 'pastilla--verde' ? '' : ' sol--rechazada'}" data-id="${esc(p.id)}">
    <div class="sol__cabeza">
      <b class="sol__nombre">${esc(p.nombre)}</b>
      <span class="pastilla ${est.clase}">${esc(est.texto)}</span>
      <span class="sol__fecha">${esc(NOMBRE_ESPACIO[p.espacio] || p.espacio)}</span>
    </div>
    <p class="sol__meta">${p.anunciante ? `${esc(p.anunciante)} · ` : ''}${esc(ctr)}</p>
    <div class="pub-previa"><img src="${esc(p.imagen)}" alt="${esc(p.alt)}" loading="lazy"></div>
    <div class="sol__acciones">
      <button type="button" class="btn btn--linea btn--chico" data-pub="alternar">
        ${p.activo ? 'Apagar' : 'Encender'}
      </button>
      <button type="button" class="btn btn--linea btn--chico" data-pub="borrar">Eliminar</button>
    </div>
  </li>`;
}

async function cargarPub() {
  avisarPub('');
  try {
    const datos = await api('/admin/publicidad');
    if (!datos) return avisarPub('No hay conexión con el servidor.');
    $('#listaPub').innerHTML = datos.publicidad.length
      ? datos.publicidad.map(pubHTML).join('')
      : '<li class="revision__vacio">No hay campañas. La portada se ve sin espacios publicitarios.</li>';
  } catch (e) {
    avisarPub(e.message);
  }
}

/* Reduce la imagen en el navegador y la sube. Devuelve la ruta. */
function reducirYSubir(archivo, anchoMax) {
  return new Promise((resolver, rechazar) => {
    if (!archivo.type.startsWith('image/')) return rechazar(new Error('No es una imagen'));
    const lector = new FileReader();
    lector.onerror = () => rechazar(new Error('No se pudo leer el archivo'));
    lector.onload = () => {
      const img = new Image();
      img.onerror = () => rechazar(new Error('Imagen dañada'));
      img.onload = async () => {
        const escala = Math.min(1, anchoMax / img.width);
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * escala);
        c.height = Math.round(img.height * escala);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        try {
          const r = await api('/fotos', { metodo: 'POST', cuerpo: { completa: c.toDataURL('image/jpeg', 0.85) } });
          resolver(r.completa);
        } catch (e) { rechazar(e); }
      };
      img.src = lector.result;
    };
    lector.readAsDataURL(archivo);
  });
}

function montarPub() {
  if (!document.getElementById('listaPub')) return;

  $('#pub-imagen').addEventListener('change', async (ev) => {
    const archivo = ev.target.files[0];
    if (!archivo) return;
    const estado = $('#pubEstadoImagen');
    estado.textContent = 'Subiendo…';
    try {
      const ancho = ANCHO_SUBIDA[$('#pub-espacio').value] || 480;
      IMAGEN_PUB = await reducirYSubir(archivo, ancho);
      estado.textContent = 'Imagen lista.';
    } catch (e) {
      IMAGEN_PUB = null;
      estado.textContent = `No se pudo subir: ${e.message}`;
    }
  });

  $('#listaPub').addEventListener('click', async (ev) => {
    const boton = ev.target.closest('button[data-pub]');
    if (!boton) return;
    const fila = boton.closest('.sol');
    const id = fila.dataset.id;

    try {
      if (boton.dataset.pub === 'alternar') {
        const encendida = boton.textContent.trim() === 'Apagar';
        await api(`/admin/publicidad/${encodeURIComponent(id)}`, {
          metodo: 'PATCH', cuerpo: { activo: !encendida },
        });
        await cargarPub();
        avisarPub(encendida ? 'Campaña apagada.' : 'Campaña encendida.', true);
      } else {
        const nombre = fila.querySelector('.sol__nombre').textContent;
        // eslint-disable-next-line no-alert
        if (!confirm(`¿Eliminar la campaña «${nombre}»? Esto no se puede deshacer.`)) return;
        await api(`/admin/publicidad/${encodeURIComponent(id)}`, { metodo: 'DELETE' });
        await cargarPub();
        avisarPub('Campaña eliminada.', true);
      }
    } catch (e) {
      avisarPub(e.message);
    }
  });

  $('#formPub').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!IMAGEN_PUB) return avisarPub('Cargue la imagen del anuncio.');

    try {
      const r = await api('/admin/publicidad', {
        metodo: 'POST',
        cuerpo: {
          espacio: $('#pub-espacio').value,
          nombre: $('#pub-nombre').value.trim(),
          anunciante: $('#pub-anunciante').value.trim(),
          imagen: IMAGEN_PUB,
          enlace: $('#pub-enlace').value.trim(),
          alt: $('#pub-alt').value.trim(),
          desde: $('#pub-desde').value,
          hasta: $('#pub-hasta').value,
        },
      });
      if (!r) throw new Error('No hay conexión con el servidor.');
      $('#formPub').reset();
      $('#pubEstadoImagen').textContent = 'JPG, PNG o WebP.';
      IMAGEN_PUB = null;
      $('#altaPub').open = false;
      await cargarPub();
      avisarPub(`«${r.anuncio.nombre}» ya está en la portada.`, true);
    } catch (e) {
      avisarPub(e.message);
    }
  });

  cargarPub();
}

/* ── Arranque ───────────────────────────────────────────── */

function formatoBytes(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB'];
  let valor = Number(n);
  let unidad = 0;
  while (Math.abs(valor) >= 1024 && unidad < unidades.length - 1) {
    valor /= 1024;
    unidad++;
  }
  const numero = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, useGrouping: false })
    .format(valor).replace('.', ',');
  return `${numero} ${unidades[unidad]}`;
}

function detalleCarpetas(carpetas) {
  return Object.entries(carpetas || {}).map(([nombre, datos]) => {
    if (!datos || datos.error) return `${nombre}: no disponible`;
    return `${nombre}: ${Number(datos.archivos)} archivo(s), ${formatoBytes(datos.bytes)}`;
  }).join(' · ') || '—';
}

function pintarEstadoSistema(datos) {
  const base = datos.base && !datos.base.error
    ? `${formatoBytes(datos.base.bytes)} · WAL ${formatoBytes(datos.base.wal)}` : 'No disponible';
  const disco = datos.disco && !datos.disco.error
    ? `${formatoBytes(datos.disco.libres)} libres de ${formatoBytes(datos.disco.total)} (${Number(datos.disco.porcentajeLibre).toLocaleString('es-DO', { maximumFractionDigits: 1 })} %)`
    : 'No disponible';
  const respaldo = datos.respaldo && !datos.respaldo.error
    ? `${esc(datos.respaldo.nombre)} · ${formatoBytes(datos.respaldo.bytes)} · hace ${Number(datos.respaldo.antiguedadHoras).toLocaleString('es-DO', { maximumFractionDigits: 1 })} h`
    : (datos.respaldo === null ? 'Ninguno' : 'No disponible');
  $('#estadoSistema').innerHTML = `
    <tr><th>Base</th><td>${base}</td></tr>
    <tr><th>Disco</th><td>${disco}</td></tr>
    <tr><th>Último respaldo</th><td>${respaldo}</td></tr>
    <tr><th>Carpetas</th><td>${esc(detalleCarpetas(datos.carpetas))}</td></tr>`;
  const avisos = datos.avisos || [];
  $('#avisosEstado').textContent = avisos.join(' ');
  $('#avisosEstado').hidden = avisos.length === 0;
  $('#estadoGenerado').textContent = datos.generado
    ? `Actualizado ${new Date(datos.generado).toLocaleString('es-DO')}` : '';
}

async function cargarEstadoSistema() {
  const boton = $('#actualizarEstado');
  boton.disabled = true;
  try {
    const datos = await api('/admin/estado');
    pintarEstadoSistema(datos);
  } catch (e) {
    $('#avisosEstado').textContent = e.message;
    $('#avisosEstado').hidden = false;
  } finally {
    boton.disabled = false;
  }
}

async function montarAdmin() {
  if (!document.getElementById('adminContenido')) return;

  await cargarSesion();

  /* Una sola llamada decide si esta página existe para quien la abre.
     `silencioso` devuelve null tanto si la API dice 404 como si el
     servidor no responde; ambos casos acaban igual, enseñando la
     página de no encontrada. Equivocarse hacia el lado de no mostrar
     la cola es el error barato. */
  if (!await api('/admin/solicitudes', { silencioso: true })) {
    $('#adminCargando').hidden = true;
    $('#adminSinAcceso').hidden = false;
    return;
  }

  $('#adminCargando').hidden = true;
  $('#adminContenido').hidden = false;
  $('#actualizarEstado').addEventListener('click', cargarEstadoSistema);
  cargarEstadoSistema();

  /* Se filtra por `data-estado` y no por la clase del contenedor: hay
     dos bloques de filtros en la página —el de solicitudes y el de la
     flota— y engancharse a `.revision__filtros button` a secas ponía
     este manejador también en los botones de la flota, que dejaban
     ESTADO en undefined al pulsarlos. */
  $$('[data-estado]').forEach((boton) => {
    boton.addEventListener('click', () => {
      ESTADO = boton.dataset.estado;
      ABIERTA = null;
      // Solo los hermanos: recorrer todos los `.revision__filtros button`
      // cambiaba el aspecto de los filtros de flota, aceptaciones y bandeja.
      [...boton.parentElement.children].forEach((b) => {
        b.setAttribute('aria-selected', String(b === boton));
        b.classList.toggle('btn--ambar', b === boton);
        b.classList.toggle('btn--linea', b !== boton);
      });
      cargar();
    });
  });

  $('#listaSolicitudes').addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-accion]');
    if (!boton) return;

    const fila = boton.closest('.sol');
    if (!fila) return;
    const id = fila.dataset.id;

    switch (boton.dataset.accion) {
      case 'ver':
        return alternarDetalle(id, fila.querySelector('.sol__detalle'), boton);
      case 'aprobar':
        return resolver(id, 'aprobar');
      case 'rechazar':
        return pedirMotivo(fila, (motivo) => resolver(id, 'rechazar', motivo));
      case 'verificar':
        return alternarVerificada(fila);
      default:
    }
  });

  await cargar();
  montarBandeja();
  montarRecuperaciones();
  montarEmpresas();
  montarSeries();
  montarPagos();
  montarConsolaLectura();
  montarBitacora();
  montarFlota();
  montarPub();
  montarHeroe();
  montarTasa();
}

/* ── Fotografía de la portada ───────────────────────────────
   Dos caminos al mismo sitio: subir una imagen propia o tomar la de un
   equipo ya publicado. El segundo existe porque casi siempre la mejor
   foto disponible ya está en el catálogo, y volver a subirla sería
   pedirle al equipo un trabajo que no hace falta. */

let HEROE_SUBIDA = null;

function pintarHeroe(heroe) {
  const previa = $('#heroePrevia');
  const fijada = heroe && heroe.imagen;

  previa.innerHTML = fijada
    ? `<img src="${esc(heroe.imagen)}" alt="${esc(heroe.alt || 'Fotografía de la portada')}">
       <span class="heroe-ajuste__estado">Fijada por el equipo</span>`
    : `<span class="heroe-ajuste__vacia">Sin fotografía fijada</span>
       <span class="heroe-ajuste__estado">La portada rota entre las últimas máquinas publicadas</span>`;

  $('#btnQuitarHeroe').hidden = !fijada;
  if (heroe && heroe.alt) $('#heroe-alt').value = heroe.alt;

  /* Solo se ofrecen las que la API puede fijar: archivos del propio
     sitio. Poner en la lista una que va a rechazarse convierte el
     desplegable en una trampa. */
  const sel = $('#heroe-catalogo');
  const candidatas = (heroe && heroe.delCatalogo ? heroe.delCatalogo : []).filter((o) => o.fijable);
  sel.length = 1;
  candidatas.forEach((o) => {
    sel.add(new Option(o.alt.replace(' publicado en MercaMaquinarias', ''), o.imagen));
  });

  sel.disabled = !candidatas.length;
  sel.options[0].text = candidatas.length
    ? 'Elija un equipo del catálogo'
    : 'Todavía no hay equipos con fotografía propia';
}

async function montarHeroe() {
  const form = $('#formHeroe');
  if (!form) return;

  const aviso = (mensaje, ok = false) => {
    const el = $('#avisoHeroe');
    el.hidden = !mensaje;
    el.textContent = mensaje || '';
    el.classList.toggle('acceso__aviso--ok', ok);
  };

  const recargar = async () => {
    const datos = await api('/portada', { silencioso: true });
    if (datos) pintarHeroe(datos.heroe);
  };
  await recargar();

  const entrada = $('#heroe-imagen');
  entrada.addEventListener('change', async () => {
    const archivo = entrada.files && entrada.files[0];
    const estado = $('#heroeEstadoImagen');
    if (!archivo) { HEROE_SUBIDA = null; return; }

    estado.textContent = 'Subiendo…';
    try {
      // 1920 de ancho: es el tope útil para un fondo a pantalla
      // completa y evita mandar los 6 MB que sale de una cámara.
      HEROE_SUBIDA = await reducirYSubir(archivo, 1920);
      estado.textContent = 'Imagen lista. Pulse «Fijar esta fotografía».';
      $('#heroe-catalogo').value = '';
    } catch (e) {
      HEROE_SUBIDA = null;
      estado.textContent = `No se pudo subir: ${e.message}`;
    }
  });

  // Elegir del catálogo descarta la subida a medias, y al revés: solo
  // una de las dos puede acabar fijada.
  $('#heroe-catalogo').addEventListener('change', (e) => {
    if (!e.target.value) return;
    HEROE_SUBIDA = null;
    entrada.value = '';
    $('#heroeEstadoImagen').textContent = 'JPG, PNG o WebP. Apaisada y de al menos 1600 px de ancho.';
    const texto = e.target.options[e.target.selectedIndex].text;
    if (!$('#heroe-alt').value) $('#heroe-alt').value = `${texto} publicado en MercaMaquinarias`;
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    aviso('');

    const imagen = HEROE_SUBIDA || $('#heroe-catalogo').value;
    if (!imagen) return aviso('Suba una fotografía o elija un equipo del catálogo.');

    try {
      const r = await api('/admin/portada', {
        metodo: 'PATCH', cuerpo: { imagen, alt: $('#heroe-alt').value.trim() },
      });
      if (!r) throw new Error('No hay conexión con el servidor.');
      HEROE_SUBIDA = null;
      entrada.value = '';
      pintarHeroe(r.heroe);
      aviso('Fotografía fijada. Ya se ve en la portada.', true);
    } catch (e) { aviso(e.message); }
  });

  $('#btnQuitarHeroe').addEventListener('click', async () => {
    if (!confirm('¿Quitar la fotografía fijada?\n\nLa portada volverá a rotar entre las últimas máquinas publicadas.')) return;
    try {
      const r = await api('/admin/portada', { metodo: 'PATCH', cuerpo: { imagen: '', alt: '' } });
      if (!r) throw new Error('No hay conexión con el servidor.');
      $('#heroe-alt').value = '';
      pintarHeroe(r.heroe);
      aviso('Quitada. La portada vuelve a rotar.', true);
    } catch (e) { aviso(e.message); }
  });

  montarLegales();
  montarOrigenes();
  montarFacturasAdmin();
}

/* ── Tasa de referencia del dólar ───────────────────────────
   Con ella el catálogo compara los precios en US$ con los de RD$ al
   filtrar y ordenar. La línea de origen dice de dónde sale la vigente:
   «valor por defecto» es la señal de que nadie ha puesto la oficial. */
const ORIGEN_TASA = {
  ajuste: (t) => `Fijada por el equipo${t.actualizado ? ` el ${new Date(t.actualizado).toLocaleDateString('es-DO')}` : ''}`,
  entorno: () => 'Tomada de la configuración del servidor',
  defecto: () => 'Valor por defecto: todavía nadie ha fijado la tasa',
};

async function montarTasa() {
  const form = $('#formTasa');
  if (!form) return;

  const aviso = (mensaje, ok = false) => {
    const el = $('#avisoTasa');
    el.hidden = !mensaje;
    el.textContent = mensaje || '';
    el.classList.toggle('acceso__aviso--ok', ok);
  };

  const pintar = (t) => {
    if (!t) return;
    $('#tasa-usd').value = t.tasa;
    $('#tasaOrigen').textContent = (ORIGEN_TASA[t.fuente] || ORIGEN_TASA.defecto)(t);
    if (t.minimo && t.maximo) {
      $('#tasaAyuda').textContent = `Entre ${t.minimo} y ${t.maximo}, con hasta dos decimales.`;
    }
  };

  const guardar = async (tasa, exito) => {
    aviso('');
    try {
      const r = await api('/admin/tasa-cambio', { metodo: 'PATCH', cuerpo: { tasa } });
      if (!r) throw new Error('No hay conexión con el servidor.');
      pintar(r);
      aviso(exito(r), true);
    } catch (e) { aviso(e.message); }
  };

  pintar(await api('/admin/tasa-cambio', { silencioso: true }));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const tasa = $('#tasa-usd').value.trim();
    if (!tasa) return aviso('Escriba la tasa, o use «Volver al valor por defecto».');
    return guardar(tasa, (r) => `Guardada: RD$${r.tasa} por dólar. El catálogo ya compara con ella.`);
  });

  $('#btnTasaDefecto').addEventListener('click', () =>
    guardar('', (r) => `Se quitó la tasa fijada. Vuelve a valer RD$${r.tasa} por dólar.`));
}

/* ── Comprobantes ───────────────────────────────────────── */

let MES_FACTURAS = null;

function mesAnteriorSantoDomingo() {
  const partes = new Intl.DateTimeFormat('en', {
    timeZone: 'America/Santo_Domingo', year: 'numeric', month: '2-digit',
  }).formatToParts(new Date());
  const ano = Number(partes.find((p) => p.type === 'year').value);
  const mes = Number(partes.find((p) => p.type === 'month').value);
  const anterior = mes === 1 ? { ano: ano - 1, mes: 12 } : { ano, mes: mes - 1 };
  return `${anterior.ano}-${String(anterior.mes).padStart(2, '0')}`;
}

async function cargarLoteContador() {
  const mes = $('#mesLote').value;
  const boton = $('#btnLote');
  const linea = $('#lineaLote');
  boton.hidden = true;
  boton.removeAttribute('href');
  linea.textContent = 'Consultando el paquete del mes…';
  try {
    const { previa } = await api(`/admin/lote-contador/${mes}`);
    linea.textContent = `${previa.mes}: ${previa.cantidad} comprobantes · valor fiscal RD$${Number(previa.fiscal.total).toLocaleString('en-US')} · recibos RD$${Number(previa.sinValorFiscal.total).toLocaleString('en-US')}. Descárgalo y envíalo tú: el sitio no lo envía a nadie.`;
    boton.href = `/api/admin/lote-contador/${mes}.zip`;
    boton.hidden = false;
  } catch (e) {
    linea.textContent = e.message;
  }
}

const TIPO_CORTO = {
  recibo: 'Recibo',
  factura_consumo: 'Consumo',
  factura_credito_fiscal: 'Crédito fiscal',
  nota_credito: 'Nota de crédito',
};

function pintarFacturasAdmin(datos) {
  const lista = datos.facturas || [];
  $('#facturasVacio').hidden = lista.length > 0;

  $('#listaFacturasAdmin').innerHTML = lista.map((f) => {
    const cuando = new Date(f.fecha);
    /* Los dos envíos, por separado: que el del cliente rebotara no
       significa que la copia interna no saliera, y al revés. Verlos
       juntos escondería justo el caso que hay que atender. */
    const marca = (fechaEnvio, etiqueta) => (fechaEnvio
      ? `<span class="envio envio--si">${etiqueta} ✓</span>`
      : `<span class="envio envio--no">${etiqueta} ✗</span>`);

    return `<tr>
      <td class="num">${cuando.toLocaleDateString('es-DO', { day: '2-digit', month: 'short' })}
        <span class="tabla-legales__hora">${cuando.getFullYear()}</span></td>
      <td class="num">${esc(f.numero)}
        <span class="tabla-legales__sub">${esc(TIPO_CORTO[f.tipo] || f.tipo)}${f.ncf ? ` · ${esc(f.ncf)}` : ''}</span>
        ${f.anulado_por ? '<span class="pastilla pastilla--ambar">anulada</span>' : ''}</td>
      <td>${esc(f.razon_social || 'Consumidor final')}
        ${f.rnc ? `<span class="tabla-legales__sub">RNC ${esc(f.rnc)}</span>` : ''}</td>
      <td class="num">RD$${Number(f.total).toLocaleString('en-US')}</td>
      <td>${marca(f.enviada_cliente, 'cliente')} ${marca(f.enviada_interna, 'interna')}</td>
      <td class="acciones-fila">
        <a class="btn btn--linea btn--chico" href="/api/facturas/${esc(f.id)}.pdf" target="_blank" rel="noopener">PDF</a>
        <button type="button" class="btn btn--linea btn--chico" data-factura="${esc(f.id)}" data-accion="reenviar">Reenviar</button>
        ${f.tipo !== 'nota_credito' && !f.anulado_por
    ? `<button type="button" class="btn btn--linea btn--chico" data-factura="${esc(f.id)}" data-accion="anular"${f.ncf ? '' : ' data-sin-ncf="1"'}>Anular</button>`
    : ''}
      </td>
    </tr>`;
  }).join('');

  /* Estado de las secuencias, y el aviso si alguna se está acabando. */
  $('#listaSecuencias').innerHTML = (datos.secuencias || []).map((s) => `<tr>
      <td class="num">${esc(s.tipo)}<span class="tabla-legales__sub">${esc(s.nombre)}</span></td>
      <td class="num">${esc(s.prefijo)}${String(s.desde).padStart(8, '0')} – ${String(s.hasta).padStart(8, '0')}</td>
      <td class="num">${String(s.siguiente).padStart(8, '0')}</td>
      <td class="num">${s.quedan}</td>
      <td class="num">${s.vence ? esc(s.vence) : 'sin fecha'}</td>
      <td>${s.activa ? 'sí' : 'no'}</td>
      <td>${s.usa_sitio ? 'la usa el sitio' : 'solo contabilidad'}</td>
    </tr>`).join('');

  /* Los recibos que salieron sin NCF, a la espera del rango que
     faltaba. Va debajo del listado y no en un aviso: no es una alarma,
     es trabajo pendiente que se despacha cuando llegue la secuencia. */
  const pendientes = datos.pendientes || [];
  const caja = $('#cajaPendientes');
  if (caja) {
    caja.hidden = !pendientes.length;
    $('#cuentaPendientes').textContent = String(pendientes.length);
    $('#listaPendientes').innerHTML = pendientes.map((f) => {
      const cuando = new Date(f.fecha);
      return `<tr>
        <td class="num">${cuando.toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
        <td class="num">${esc(f.numero)}</td>
        <td>${esc(f.razon_social || 'Consumidor final')}</td>
        <td class="num">RD$${Number(f.total).toLocaleString('en-US')}</td>
      </tr>`;
    }).join('');
  }
}

/* Faltaba: «Anular» y «Reenviar» llamaban a un `aviso` que en esta
   sección no existe, así que «Reenviar» se quedaba en «Enviando…» y
   «Anular» emitía la nota sin decir nada (auditoría 2026-10). */
function avisarFacturas(mensaje, bien = false) {
  const aviso = $('#avisoFacturas');
  if (!aviso) return;
  aviso.hidden = !mensaje;
  aviso.className = `acceso__aviso${bien ? ' acceso__aviso--bien' : ''}`;
  aviso.textContent = mensaje || '';
}

async function cargarFacturasAdmin() {
  const datos = await api(`/admin/facturas${MES_FACTURAS ? `?mes=${MES_FACTURAS}` : ''}`,
    { silencioso: true });
  if (!datos) return null;
  pintarFacturasAdmin(datos);
  const csv = $('#btnCsv');
  if (csv) csv.href = `/api/admin/facturas.csv${MES_FACTURAS ? `?mes=${MES_FACTURAS}` : ''}`;
  return datos;
}

async function montarFacturasAdmin() {
  if (!$('#listaFacturasAdmin')) return;
  const mesLote = $('#mesLote');
  mesLote.value = mesAnteriorSantoDomingo();
  mesLote.addEventListener('change', cargarLoteContador);
  await cargarLoteContador();

  if (!await cargarFacturasAdmin()) return;

  $('#mesFacturas').addEventListener('change', (ev) => {
    MES_FACTURAS = ev.target.value || null;
    cargarFacturasAdmin();
  });

  /* Cargar una secuencia nueva. Es el gesto que pone al sistema a
     emitir facturas de consumo: al guardarse una B02 activa y marcada
     para el sitio, los clientes sin RNC dejan de recibir el recibo. */
  const formSec = $('#formSecuencia');
  if (formSec) {
    formSec.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const eco = $('#ecoSecuencia');
      eco.textContent = 'Cargando…';
      try {
        const r = await api('/admin/secuencias', {
          metodo: 'POST',
          cuerpo: {
            tipo: $('#secTipo').value,
            nombre: $('#secNombre').value,
            desde: $('#secDesde').value,
            hasta: $('#secHasta').value,
            vence: $('#secVence').value || null,
            usaSitio: $('#secUsaSitio').checked,
          },
        });
        if (!r) throw new Error('No hay conexión con el servidor.');
        eco.textContent = `${r.secuencia.nueva ? 'Cargada' : 'Actualizada'} ${r.secuencia.tipo}: quedan ${r.secuencia.quedan}.`;
        formSec.reset();
        $('#secUsaSitio').checked = true;
        cargarFacturasAdmin();
      } catch (e) { eco.textContent = e.message; }
    });
  }

  $('#listaFacturasAdmin').addEventListener('click', async (ev) => {
    const boton = ev.target.closest('button[data-factura]');
    if (!boton) return;
    const { factura, accion } = boton.dataset;

    if (accion === 'anular') {
      /* Anular un comprobante fiscal emite una nota de crédito con su NCF,
         y eso consume un número autorizado que no se recupera. Por eso se
         pregunta. Un recibo sin NCF se anula sin gastar ninguno
         (auditoría 2026-10): el aviso no puede prometer un NCF. */
      const sinNcf = boton.dataset.sinNcf === '1';
      const motivo = prompt('¿Por qué se anula este comprobante?\n\n'
        + (sinNcf
          ? 'Es un recibo sin NCF: se anulará con una anulación interna, sin gastar ningún NCF.\n'
          : 'Se emitirá una nota de crédito con su propio NCF. ')
        + 'El comprobante original NO se borra: queda marcado como anulado.');
      if (motivo === null) return;

      boton.disabled = true;
      try {
        const r = await api(`/admin/facturas/${factura}/anular`, {
          metodo: 'POST', cuerpo: { motivo },
        });
        if (!r) throw new Error('No hay conexión con el servidor.');
        avisarFacturas(`${r.nota.ncf ? `Nota de crédito ${r.nota.ncf}` : 'Anulación'} ${r.nota.numero} emitida.`, true);
        cargarFacturasAdmin();
      } catch (e) { avisarFacturas(e.message); boton.disabled = false; }
      return;
    }

    boton.disabled = true;
    boton.textContent = 'Enviando…';
    try {
      const r = await api(`/admin/facturas/${factura}/reenviar`, { metodo: 'POST' });
      if (!r) throw new Error('No hay conexión con el servidor.');
      /* `enviar` no repite lo que ya consta entregado: decirlo, para que
         nadie crea que salió otra vez. */
      const r2 = r.reenvio || {};
      avisarFacturas(r2.cliente || r2.interna
        ? `Enviado${r2.cliente ? ' al cliente' : ''}${r2.cliente && r2.interna ? ' y' : ''}${r2.interna ? ' a facturación' : ''}.`
        : (r.factura && r.factura.enviada_cliente && r.factura.enviada_interna
          ? 'Ya constaba enviado al cliente y a facturación: no se volvió a mandar. Descargue el PDF si se lo piden.'
          : 'No salió. Revise el correo del cliente o el registro del servidor.'),
      !!(r2.cliente || r2.interna));
      cargarFacturasAdmin();
    } catch (e) { avisarFacturas(e.message); boton.disabled = false; boton.textContent = 'Reenviar'; }
  });
}

/* ── Aceptaciones legales ─────────────────────────────────── */

/* Quién aceptó qué y cuándo.
 *
 * Se enseña la VERSIÓN y la FECHA, no un «sí»: la pregunta que esta
 * tabla tiene que poder responder es «demuestre que esta persona
 * aceptó este texto», y para eso hace falta saber qué texto regía ese
 * día. Con un booleano no se responde nada.
 *
 * La IP se guarda pero NO se pinta por defecto: es dato personal y en
 * una lista de doscientas filas no aporta nada. Está en la respuesta de
 * la API para quien la necesite. */
let DOC_LEGAL = null;

function pintarLegales(datos) {
  const cuerpo = $('#listaLegales');
  const lista = datos.aceptaciones || [];

  $('#legalesVacio').hidden = lista.length > 0;
  cuerpo.innerHTML = lista.map((a) => {
    const doc = (datos.documentos || []).find((d) => d.id === a.documento);
    const cuando = new Date(a.aceptado_en);
    const vigente = doc && doc.version === a.version;
    return `<tr>
      <td class="num">${cuando.toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })}
        <span class="tabla-legales__hora">${cuando.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' })}</span></td>
      <td>${esc(a.nombre || '')}${a.empresa ? `<span class="tabla-legales__sub">${esc(a.empresa)}</span>` : ''}
        <span class="tabla-legales__sub">${esc(a.correo)}</span></td>
      <td>${esc((doc && doc.nombre) || a.documento)}</td>
      <td class="num">${esc(a.version)}${vigente ? '' : ' <span class="pastilla pastilla--ambar">anterior</span>'}</td>
      <td class="num">${esc(a.ip || '—')}</td>
    </tr>`;
  }).join('');
}

async function cargarLegales() {
  const datos = await api(`/admin/legales${DOC_LEGAL ? `?documento=${encodeURIComponent(DOC_LEGAL)}` : ''}`,
    { silencioso: true });
  if (!datos) return null;
  pintarLegales(datos);
  return datos;
}

async function montarLegales() {
  if (!$('#listaLegales')) return;

  const datos = await cargarLegales();
  if (!datos) return;

  /* Los filtros se pintan desde la lista que manda el servidor y no
     escritos aquí: si mañana hay un documento más, aparece solo. */
  const filtros = $('#filtrosLegales');
  filtros.innerHTML = [{ id: '', nombre: 'Todos' }, ...(datos.documentos || [])]
    .map((d, i) => `<button type="button" class="btn btn--chico ${i === 0 ? 'btn--ambar' : 'btn--linea'}"
      data-doc="${esc(d.id)}" role="tab" aria-selected="${i === 0}">${esc(d.nombre)}</button>`).join('');

  filtros.addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-doc]');
    if (!boton) return;
    DOC_LEGAL = boton.dataset.doc || null;
    [...filtros.children].forEach((b) => {
      b.setAttribute('aria-selected', String(b === boton));
      b.classList.toggle('btn--ambar', b === boton);
      b.classList.toggle('btn--linea', b !== boton);
    });
    cargarLegales();
  });
}

/* ── Origen de las cuentas (plan de publicidad) ──────────── */
const PERIODOS_ORIGEN = [
  { id: '30', nombre: 'Últimos 30 días', dias: 30 },
  { id: '90', nombre: 'Últimos 90 días', dias: 90 },
  { id: 'todo', nombre: 'Todo', dias: null },
];

async function cargarOrigenes(dias) {
  const desde = dias ? new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10) : '';
  const datos = await api(`/admin/origenes${desde ? `?desde=${desde}` : ''}`, { silencioso: true });
  if (!datos) return;
  const filas = datos.origenes || [];
  $('#origenesVacio').hidden = filas.length > 0;
  $('#listaOrigenes').innerHTML = filas.map((o) => `<tr>
      <td>${esc(o.fuente)}</td>
      <td>${esc(o.campana || '—')}</td>
      <td class="num">${o.cuentas}</td>
      <td class="num">${o.pagaron}</td>
      <td class="num">${o.cobros}</td>
      <td class="num">RD$${Number(o.total).toLocaleString('en-US')}</td>
    </tr>`).join('');
}

function montarOrigenes() {
  const filtros = $('#filtrosOrigenes');
  if (!filtros) return;
  filtros.innerHTML = PERIODOS_ORIGEN.map((p, i) => `<button type="button"
      class="btn btn--chico ${i === 0 ? 'btn--ambar' : 'btn--linea'}" data-periodo="${p.id}"
      role="tab" aria-selected="${i === 0}">${esc(p.nombre)}</button>`).join('');
  filtros.addEventListener('click', (ev) => {
    const boton = ev.target.closest('button[data-periodo]');
    if (!boton) return;
    [...filtros.children].forEach((b) => {
      b.setAttribute('aria-selected', String(b === boton));
      b.classList.toggle('btn--ambar', b === boton);
      b.classList.toggle('btn--linea', b !== boton);
    });
    cargarOrigenes(PERIODOS_ORIGEN.find((p) => p.id === boton.dataset.periodo).dias);
  });
  cargarOrigenes(PERIODOS_ORIGEN[0].dias);
}

/* ── Bitácora de administración ─────────────────────────────
   Toda escritura hecha en nombre de otra organización (sello, alta de
   dealer y lo que traigan las fases 5 y 7). Solo se lee: la API no
   tiene otra ruta que el GET y la base aborta cualquier UPDATE o DELETE.

   A diferencia de las aceptaciones legales, aquí la IP es del personal,
   y es justo lo que delata un acceso robado. */

let BITACORA_ORG = null;

/* Rótulos de las claves de `antes`/`despues`. Una clave que no esté
   aquí sale con su propio nombre: una acción nueva se ve sin tocar la
   consola. */
const CLAVES_BITACORA = {
  verificada: 'Sello',
  solicitud: 'Solicitud',
  estado_revision: 'Revisión de alta',
  // Fase 7: número de serie y página del dealer editada en su nombre.
  revision: 'Serie',
  nota: 'Nota',
  nombre: 'Nombre',
  descripcion: 'Descripción',
  lema: 'Lema',
  web: 'Web',
  correoPublico: 'Correo público',
  telefonoPublico: 'Teléfono público',
  logo: 'Logotipo',
  banner: 'Portada',
  bloque: 'Bloque',
  titulo: 'Título',
  visible: 'Visible',
  cuerpo: 'Contenido',
  orden: 'Orden',
  foto: 'Foto',
  enlaces: 'Redes',
  // Las transferencias (fase 5) anotan estas.
  estado: 'Estado',
  referencia: 'Referencia',
  total: 'Importe',
  yaEstaba: 'Ya estaba recibido',
  idSusc: 'Membresía',
};

/* Una descripción de dos mil caracteres o el cuerpo de un bloque no
   caben en una celda: se recortan. El valor entero está en la base. */
const recortar = (s, max = 140) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function valorBitacora(v) {
  if (v === true) return 'sí';
  if (v === false) return 'no';
  if (v == null || v === '') return '—';
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    // Las redes llegan como { tipo, valor }: basta con decir cuáles.
    return recortar(v.map((x) => (x && typeof x === 'object' ? (x.tipo || JSON.stringify(x)) : String(x))).join(', '));
  }
  return recortar(typeof v === 'object' ? JSON.stringify(v) : String(v));
}

function cambioBitacora(antes, despues) {
  const a = antes || {};
  return Object.keys(despues || {}).map((k) =>
    `<span class="tabla-legales__sub">${esc(CLAVES_BITACORA[k] || k)}: ${esc(valorBitacora(a[k]))} → ${esc(valorBitacora(despues[k]))}</span>`)
    .join('');
}

function pintarBitacora(datos) {
  const lista = datos.entradas || [];

  // El selector conserva la organización elegida al repintar.
  const sel = $('#bitacoraOrg');
  sel.innerHTML = `<option value="">Todas</option>${(datos.organizaciones || []).map((o) =>
    `<option value="${esc(o.id)}"${o.id === BITACORA_ORG ? ' selected' : ''}>${esc(o.nombre)} · ${Number(o.entradas) || 0}</option>`).join('')}`;

  $('#bitacoraVacia').hidden = lista.length > 0;
  $('#listaBitacora').innerHTML = lista.map((f) => {
    const cuando = new Date(f.creada);
    return `<tr>
      <td class="num">${cuando.toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })}
        <span class="tabla-legales__hora">${cuando.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' })}</span></td>
      <td>${esc(f.admin_nombre || '')}<span class="tabla-legales__sub">${esc(f.admin_correo)}</span></td>
      <td>${esc(f.organizacion_nombre)}</td>
      <td>${esc(f.rotulo || f.accion)}</td>
      <td>${cambioBitacora(f.antes, f.despues)}</td>
      <td>${esc(f.motivo || '—')}<span class="tabla-legales__sub num">${esc(f.ip || '—')}</span></td>
    </tr>`;
  }).join('');
}

async function cargarBitacora() {
  if (!$('#listaBitacora')) return null;
  const datos = await api(`/admin/bitacora${BITACORA_ORG ? `?organizacion=${encodeURIComponent(BITACORA_ORG)}` : ''}`,
    { silencioso: true });
  if (!datos) return null;
  pintarBitacora(datos);
  return datos;
}

function montarBitacora() {
  if (!$('#listaBitacora')) return;
  $('#bitacoraOrg').addEventListener('change', (ev) => {
    BITACORA_ORG = ev.target.value || null;
    cargarBitacora();
  });
  cargarBitacora();
}

document.addEventListener('DOMContentLoaded', montarAdmin);
