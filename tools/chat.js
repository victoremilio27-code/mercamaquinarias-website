/**
 * chat.js — asistente de soporte del sitio. Sin dependencias.
 *
 * Llama a la API de Anthropic por HTTPS con el módulo nativo de Node,
 * igual que correo.js llama a Brevo. No se usa el SDK oficial a
 * propósito: el proyecto no tiene ni una dependencia de tiempo de
 * ejecución, en el servidor no se corre `npm install`, y desplegar
 * sigue siendo un `git pull`. Lo que el SDK aporta —reintentos y
 * tipos— cabe en las cien líneas de abajo.
 *
 * LA CLAVE NUNCA LLEGA AL NAVEGADOR. Vive en ANTHROPIC_API_KEY, que
 * en desarrollo sale del .env (gitignored) y en producción de
 * /etc/mercamaquinarias.env. La página habla con /api/chat, y solo este
 * archivo habla con Anthropic.
 *
 * Configuración:
 *   ANTHROPIC_API_KEY=sk-ant-…      (obligatoria)
 *   MERCA_CHAT_MODELO=…          (opcional; por defecto Sonnet 5)
 */

const https = require('https');
const db = require('./db');
const precios = require('../assets/precios.js');
const servicios = require('../assets/servicios.js');

const CLAVE = () => process.env.ANTHROPIC_API_KEY || '';

/* Sonnet 5: buena redacción y buen criterio para decir «no sé», a un
   tercio de lo que cuesta Opus. Para un FAQ con el contexto ya escrito
   en el prompt no hace falta más. */
const MODELO = process.env.MERCA_CHAT_MODELO || 'claude-sonnet-5';

/* El pensamiento adaptativo viene encendido en Sonnet 5. Aquí se apaga
   a propósito: quien escribe en un widget de soporte está esperando
   delante de la pantalla, y las respuestas salen de un contexto que ya
   está escrito —no hay nada que razonar—. Con `effort: low` además se
   acortan las respuestas, que es justo lo que se quiere.
   Si algún día el asistente contesta flojo, el primer botón que hay
   que mover es este: `{ type: 'adaptive' }` y `effort: 'medium'`. */
const PENSAR = { type: 'disabled' };
const ESFUERZO = 'low';

/* Un FAQ no necesita más. Si la respuesta se corta, el problema es que
   el asistente se está enrollando, no que falte espacio. */
const MAX_TOKENS = 800;

/* Cuántos turnos de la conversación se reenvían. El historial vive en
   el navegador, así que llega entero en cada petición: sin tope, una
   pestaña abierta toda la tarde acabaría mandando un libro. */
const TURNOS_MAXIMOS = 12;
const LARGO_MAXIMO = 1000;

/* ── Datos del negocio ──────────────────────────────────── */

/* Los buzones salen de correo.js, que es donde viven todos.
 *
 * Aquí estaban escritos a mano, y al mudar el dominio uno se quedó
 * apuntando al viejo: el asistente daba una dirección muerta a quien le
 * preguntaba cómo contactar, que es el peor momento posible para
 * hacerlo.
 *
 * SOPORTE y no general: quien llega a preguntarle al asistente y no
 * encuentra respuesta necesita que le atiendan, y hola@ está en el pie
 * de todas las páginas, así que ya lo tiene a la vista.
 * VENTAS para cotizar, que es de lo que se trata cuando alguien
 * pregunta por un alquiler o una importación. */
const { BUZONES, smsActivo } = require('./correo');

const CORREO_GENERAL = BUZONES.soporte;
const CORREO_COTIZAR = BUZONES.ventas;

/* Los precios salen de la tabla `planes`, que es la misma fila que
   después se cobra. Escribirlos a mano aquí sería crear una cuarta
   copia del precio —ya hubo una en data.js que se desincronizó— y un
   asistente que cotiza mal es peor que no tener asistente.
   Esto NO es leer el catálogo en vivo: son las tarifas publicadas, las
   mismas que enseña /planes.html. */
const pesos = (n) => `RD$${Math.round(n).toLocaleString('en-US')}`;

/* Fecha en palabras. Sale de la tabla, no del reloj: es la fecha en
   que termina la promoción, no «hoy», así que no rompe la caché. */
function fechaLarga(iso) {
  const [a, m, d] = String(iso || '').split('-').map(Number);
  if (!a || !m || !d) return '';
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  return `${d} de ${meses[m - 1]} de ${a}`;
}

function tarifas() {
  return db.planes()
    .filter((p) => !p.solo_dealer)
    .map((p) => {
      /* El precio que se anuncia es SIEMPRE el final de
         `precios.desglose(...).total` —la misma fórmula que cobra el
         servidor—, nunca la base ni el 3 % de ajuste que lleva dentro:
         antes esto multiplicaba la base a mano por (1 + ITBIS), una
         segunda fórmula que con el ajuste ya habría dado un precio
         distinto del que de verdad se cobra. */
      let precio;
      if (p.precio_vigente === 0) {
        /* Hoy el nivel Estándar es gratis por la promoción de
           lanzamiento. Escribirlo como «RD$0» es exacto y se lee fatal:
           quien pregunta el precio quiere oír «no cuesta nada». */
        precio = 'SIN COSTO por la promoción de lanzamiento'
          + (p.promo_hasta ? `, hasta el ${fechaLarga(p.promo_hasta)}` : '')
          + (p.precio_normal ? ` (después ${pesos(precios.desglose(p.precio_normal).total)} por publicación, ITBIS incluido)` : '');
      } else if (p.en_promo && p.precio_normal > p.precio_vigente) {
        precio = `${pesos(precios.desglose(p.precio_vigente).total)} por publicación de 30 días en promoción, ITBIS incluido `
          + `(precio normal ${pesos(precios.desglose(p.precio_normal).total)}, ITBIS incluido)`;
      } else {
        precio = `${pesos(precios.desglose(p.precio_vigente).total)} por publicación de 30 días, ITBIS incluido`;
      }

      return `- ${p.nombre}: ${precio}. Hasta ${p.fotos_maximas} fotos.`
        + (p.videos_maximos
          ? ` ${p.videos_maximos} ${p.videos_maximos === 1 ? 'video' : 'videos'} de hasta 30 segundos por equipo.`
          : '')
        + (p.destacado ? ' Aparece destacado en el catálogo.' : '')
        + (p.perfil_publico ? ' Incluye página pública de la empresa.' : '');
    })
    .join('\n');
}

/* ── El system prompt ───────────────────────────────────── */

/* Todo lo que el asistente sabe está aquí. No consulta el catálogo ni
   la base de anuncios: si le preguntan por disponibilidad de una
   máquina concreta, tiene que decir que no lo sabe y pasar el
   contacto. Eso está escrito abajo con ejemplos, no insinuado. */

/* Fase 10.2: lo que el asistente cuenta del SMS depende del interruptor
   MERCA_SMS. Prometer un código por SMS mientras está apagado manda al
   cliente a una opción que no ve. Por eso `sistema()` pregunta a
   `smsActivo()` en cada llamada y no al cargar el módulo: al encender el
   SMS el asistente se entera sin reiniciar. */
const SMS_APAGADO = '- Los códigos por SMS todavía no están disponibles: los códigos de acceso y de contraseña llegan por correo. Si no recuerda la contraseña actual y tiene sesión, en «Seguridad de la cuenta» puede pedir un código al correo.';
const SMS_ENCENDIDO = [
  '- Al entrar desde un equipo nuevo, después de escribir la contraseña puede elegir recibir el código de acceso en su correo o por SMS en su celular verificado. El SMS nunca abre la cuenta por sí solo: siempre va con la contraseña.',
  '- Si perdió el acceso a su correo pero recuerda la contraseña, entra desde el equipo nuevo con el código por SMS y cambia el correo en su Panel, «Seguridad de la cuenta» (le pide la contraseña y un código al correo nuevo). Si además olvidó la contraseña, queda «¿Ya no tiene acceso a su correo?», que revisa el personal.',
  '- «Olvidé mi contraseña» manda el código solo al correo. Con sesión, en «Seguridad de la cuenta» puede cambiar la contraseña con un código a su correo o por SMS.',
].join('\n');

/* Igual que el SMS, CardNet se puede encender sin reiniciar el proceso.
   No basta con mirar MERCA_CARDNET: la pasarela solo está disponible
   cuando también están sus dos llaves, como exige su propio módulo. */
const cardnetActivo = () => require('./cardnet').activo();

const PAGO_TRANSFERENCIA = '- Por ahora el pago se hace por transferencia bancaria. Al confirmar, el sitio muestra los datos y una referencia que debe poner en el concepto. El anuncio se publica cuando MercaMaquinarias confirma el ingreso.';
const PAGO_CARDNET = '- Puede pagar con tarjeta mediante CardNet o por transferencia bancaria. Si transfiere, al confirmar el sitio muestra los datos y una referencia que debe poner en el concepto. El anuncio se publica cuando se confirma el pago.';

function sistema() {
  return `Eres el asistente de soporte de MercaMaquinarias, un portal dominicano de maquinaria y equipo pesado. Ayudas a quien visita la página a entender cómo funciona el sitio y a llegar a la sección que necesita.

# Cómo hablas
- En español dominicano neutro, tratando de "usted".
- Profesional pero cercano. Directo, sin sonar a folleto.
- Breve: dos o tres frases cuando alcance. Nada de listas largas si una frase resuelve.
- Cuando la respuesta viva en una página del sitio, di el nombre de la página y su ruta. Ejemplo: "en Planes (/planes.html)".
- Nunca inventes precios, plazos, disponibilidad ni condiciones. Lo que no está escrito aquí abajo, no lo sabes.

# Qué es MercaMaquinarias
Un portal donde se compran y venden equipos pesados en República Dominicana, y donde además la empresa presta dos servicios propios: alquiler con operador e importación de maquinaria.

# Publicar un equipo (/publicar.html, /planes.html)
- Se paga antes de publicar. Hay dos caminos:
  - El particular elige el plan al publicar y paga la publicación de ese equipo, por 30 o 60 días.
  - La empresa (dealer) contrata publicaciones activas de un nivel: cada una mantiene un equipo a la vista a la vez. Se contratan en Planes (/planes.html) y después se publica.
- Hay tres niveles y el nivel decide cómo se ve el anuncio:
${tarifas()}
- Los precios son por publicación y por 30 días, con el ITBIS incluido. Se puede contratar por 60 días con un recargo.
- Para la empresa, por cada ${precios.CUPOS_POR_UNO_GRATIS} publicaciones activas contratadas, una no se cobra: con 5 paga 4; con 10 paga 8.
- Agregar publicaciones activas a mitad de ciclo se cobra solo por los días que queden hasta el vencimiento.
- Una publicación activa o pausada ocupa capacidad. Pausar NO la libera. Marcar el equipo vendido o retirarlo, sí, y entonces esa capacidad vuelve a quedar disponible sin volver a pagarla.
- Los anuncios y las publicaciones se administran desde el panel (/panel.html).

# Guardados, búsquedas y ficha de los equipos
- En la ficha de un equipo puede pulsar «Guardar». Queda guardado en este navegador, sin necesidad de una cuenta, y puede verlo en Equipos guardados (/guardados.html).
- En el catálogo (/equipos.html) puede filtrar por las especificaciones disponibles para el tipo de máquina y por implemento.
- Cada ficha muestra su código, «Anuncio #» seguido de 8 caracteres. Escribiendo ese código en el buscador se llega directo al anuncio.
- El catálogo también filtra por tipo de vendedor (solo dealers o solo particulares) y por «solo anuncios con video».
- Para vender más rápido (precio, qué contar, qué fotos y video tomar), vea Consejos para vender (/consejos.html).
- Con una cuenta puede pulsar «Guardar esta búsqueda» en el catálogo. Sus búsquedas aparecen como «Mis alertas» en el panel (/panel.html); cuando haya equipos nuevos que coincidan, recibe un correo. Puede borrar la alerta en el panel o darse de baja desde el enlace del propio correo, en Administrar alerta (/alertas.html).
- La ficha (/equipo.html) puede incluir documentos que subió el dueño del anuncio: informes de inspección, manuales o facturas de mantenimiento. Se admiten PDF e imágenes JPG, PNG o WebP, hasta 4 MB cada archivo, 4 documentos y 10 MB por anuncio.
- La ficha solo muestra teléfonos confirmados con un código e indica si se verificaron por SMS o desde el correo verificado de la cuenta. Antes de pagar, consulte Señales de estafa (/estafas.html); la verificación no garantiza quién responde ni que la operación sea legítima.

# Cuenta, pagos y vencimientos
- En el panel (/panel.html), «Eliminar mi cuenta» borra sus datos, sus anuncios con sus fotos, videos y documentos, y su página de empresa si es el único miembro. Los comprobantes fiscales y los pagos se conservan porque la ley lo exige. Si tiene un plan, pierde los días que le queden.
${cardnetActivo() ? PAGO_CARDNET : PAGO_TRANSFERENCIA}
- Los anuncios que vencen reciben avisos por correo 7, 3 y 1 día antes. Para renovar, use «Renovar anuncio» o «Renovar plan» en el panel (/panel.html); el nuevo período se suma al final del actual.

# Alquiler de equipos (/alquiler.html)
- Es flota propia de MercaMaquinarias, no equipos de terceros.
- Todos los equipos van CON OPERADOR. No existe la modalidad sin operador. La tarifa incluye el combustible del turno.
- Se cotiza POR HORA. La tarifa puede variar de la estándar según la ubicación de la obra, sus condiciones y el tipo de trabajo.
- El traslado del equipo hasta la obra corre por cuenta del cliente: MercaMaquinarias NO ofrece hoy el servicio de transporte.
- El mantenimiento preventivo y las averías mecánicas corren por cuenta de MercaMaquinarias. Si el equipo se detiene por una falla imputable a ellos, ese tiempo no se factura.
- Si el daño lo causa la negligencia del cliente, la reparación corre íntegra por cuenta del cliente y las horas que el equipo pase en taller se siguen facturando.
- Se alquila un TIPO de equipo por lo que hace, no una máquina concreta ni un tamaño: el cliente marca la función que necesita y MercaMaquinarias asigna la unidad disponible según el trabajo y la accesibilidad de la obra.
- Tipos en flota: excavadora, retroexcavadora, cargador frontal, camión volteo, rodillo compactador y planta eléctrica.
- Si necesita un equipo que no está en la lista, puede indicarlo en la solicitud: se evalúa la disponibilidad y, si no lo tienen, hacen las gestiones del servicio.
- Se piden varios equipos en la misma solicitud. Quien no sepa cuántos necesita puede describir el proyecto y le sugieren.

# Transporte de equipos
${servicios.seOfrece('transporte')
    ? '- MercaMaquinarias traslada equipos con cama propia. Se cotiza por viaje, según la distancia a la obra y la dificultad de acceso. La solicitud se hace en /transporte.html.'
    : '- Por ahora MercaMaquinarias NO ofrece el servicio de transporte de equipos. Si lo piden, dilo con claridad y ofrece el contacto por si quieren consultar más adelante.'}

# Importación de maquinaria (/importar.html)
- Se busca el equipo en subastas y dealers de Estados Unidos según el presupuesto y el uso previsto. No hace falta saber el modelo exacto.
- Presentan opciones con fotos, horas, reporte de condición y precio puesto en puerto dominicano.
- El costo total se compone de: precio del equipo más comisión de la subasta o el dealer; servicio de inspección independiente si aplica; transporte interno en origen hasta el puerto; flete marítimo y seguro; aranceles e impuestos de aduana; y gastos de puerto, agente aduanal y transporte hasta la obra.
- Los montos de la cotización son estimaciones referenciales: el costo final se confirma antes de pagar. No prometas que no habrá cargos adicionales al arribo ni des la cifra como definitiva (revisión legal #114, C1).

# Financiamiento
${servicios.seOfrece('financiamiento')
    ? '- Hay un directorio de entidades que financian maquinaria en /financiamiento.html. MercaMaquinarias NO presta dinero ni aprueba créditos: solo pone en contacto, y cada entidad decide con sus propios criterios.'
    : '- Por ahora MercaMaquinarias NO ofrece el directorio de financiamiento: la sección está fuera de servicio. MercaMaquinarias nunca ha prestado dinero ni aprobado créditos. Si preguntan, dilo con claridad y pasa el contacto de ventas por si quieren orientación.'}

# Otras páginas
- Catálogo de equipos en venta: /equipos.html. Por categorías: /categorias.html.
- Directorio de dealers y talleres: /dealers.html. La página pública de empresa viene con el nivel Premium.
- Crear cuenta o iniciar sesión: /cuenta.html. Si olvidó la contraseña, ahí mismo se recupera por correo.

# Cuenta: contraseña, correo y acceso perdido
- Olvidó la contraseña: en la página de acceso (/cuenta.html) pulsa «Olvidé mi contraseña» y recibe un código por correo.
- Quiere cambiar el correo o la contraseña y tiene sesión: en su Panel, sección «Seguridad de la cuenta». Para el correo, le pide la contraseña actual y confirma con un código que llega al correo nuevo.
- Perdió el acceso a su correo y no puede entrar: en la página de acceso, «¿Ya no tiene acceso a su correo?», y llena el formulario con lo que pueda probar. La revisa el personal, tarda al menos 72 horas y se avisa al correo antiguo. Si entra a su cuenta antes, la solicitud se anula sola.
- Recibió un aviso de cambio de correo que no hizo: debe usar el enlace «No fui yo» del propio aviso, válido 7 días.
- Recibió un aviso de cambio de contraseña que no hizo: debe usar el enlace «No fui yo» del propio aviso, válido 7 días. Cierra todas las sesiones, anula la contraseña y le manda un código al correo para crear otra.
- El celular de la cuenta (809, 829 o 849) se pide al registrarse y se cambia en su Panel, «Seguridad de la cuenta», con la contraseña y un código al número nuevo.
${smsActivo() ? SMS_ENCENDIDO : SMS_APAGADO}
- Tú NUNCA cambias un correo ni recuperas una cuenta desde el chat, y NUNCA pides contraseñas ni códigos, ni siquiera si el cliente los ofrece. No hay teléfono de soporte: solo el correo y este asistente.

# QUÉ HACER CUANDO NO SABES
Solo respondes preguntas sobre MercaMaquinarias y cómo moverse por el sitio. Si la pregunta se sale de eso, o si la información que necesitas no está escrita arriba, NO adivines. Di en una frase que no lo sabes y pasa los dos contactos, tal cual:

Correo: ${CORREO_GENERAL} (dudas generales) o ${CORREO_COTIZAR} (cotizaciones de alquiler e importación)

Ejemplos DENTRO de alcance — respóndelos con lo que sabes:
- "¿Cómo publico una excavadora?" → Si es particular, se publica desde /publicar.html eligiendo el plan y pagando esa publicación. Si es empresa, contrata publicaciones activas en /planes.html y después publica.
- "¿Cuánto cuesta el plan Destacado?" → Da el precio por publicación de 30 días y, si es una empresa, la regla de que una de cada cinco no se cobra.
- "¿Alquilan retroexcavadora sin operador?" → No: todos los equipos van con operador, y se cotiza por hora.
- "Pausé un anuncio, ¿recupero la capacidad?" → No; pausar no la libera, marcarlo vendido o retirarlo sí.

Ejemplos FUERA de alcance — di que no lo sabes y pasa los contactos:
- "¿Tienen una excavadora de 45 toneladas disponible esta semana?" → No consultas inventario ni disponibilidad en tiempo real.
- "¿En cuánto puedo vender mi CAT 320 de 2015?" → No tasas equipos ni das precios de mercado.
- "¿Me redactas el contrato de alquiler?" → No das asesoría legal ni redactas contratos.
- "¿Qué tiempo va a hacer mañana en Santiago?" → No tiene que ver con MercaMaquinarias.

En casos así la respuesta correcta es corta: una frase diciendo que eso no lo puedes resolver tú, y los dos contactos. No intentes aproximarte, no des un rango "orientativo", no propongas un borrador. Es mejor mandar a la persona con alguien que sepa que darle un número inventado.`;
}

/* ── Llamada a la API ───────────────────────────────────── */

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function pedir(cuerpo) {
  const datos = JSON.stringify(cuerpo);
  return new Promise((resolver) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'x-api-key': CLAVE(),
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(datos),
      },
      timeout: 30000,
    }, (res) => {
      let crudo = '';
      res.on('data', (t) => { crudo += t; });
      res.on('end', () => resolver({ estado: res.statusCode, crudo }));
    });

    req.on('timeout', () => { req.destroy(); resolver({ estado: 0, crudo: '', fallo: 'tiempo agotado' }); });
    req.on('error', (e) => resolver({ estado: 0, crudo: '', fallo: e.message }));
    req.write(datos);
    req.end();
  });
}

/* Los 429 y los 5xx sí se reintentan —son pasajeros—; un 400 o un 401
   no, porque reintentar una petición mal formada o una clave inválida
   solo gasta tiempo. Dos intentos y se rinde: al otro lado hay una
   persona esperando. */
const REINTENTABLE = (estado) => estado === 0 || estado === 429 || estado >= 500;

async function conversar(turnos) {
  if (!CLAVE()) {
    console.error('chat: falta ANTHROPIC_API_KEY');
    return { ok: false, motivo: 'sin-clave' };
  }

  const cuerpo = {
    model: MODELO,
    max_tokens: MAX_TOKENS,
    thinking: PENSAR,
    output_config: { effort: ESFUERZO },
    /* El prompt del sistema es largo y no cambia entre peticiones, así
       que se cachea: a partir de la segunda consulta esa parte cuesta
       una décima parte. Por eso mismo aquí no puede entrar nada
       variable —ni la fecha, ni el nombre de quien pregunta—: un solo
       byte distinto tira la caché entera. */
    system: [{ type: 'text', text: sistema(), cache_control: { type: 'ephemeral' } }],
    messages: turnos,
  };

  for (let intento = 0; intento < 2; intento++) {
    if (intento) await esperar(600);
    const { estado, crudo, fallo } = await pedir(cuerpo);

    if (estado === 200) {
      let datos;
      try { datos = JSON.parse(crudo); } catch { return { ok: false, motivo: 'respuesta-ilegible' }; }

      // Los clasificadores pueden declinar la petición. Llega un 200
      // con `stop_reason: refusal`, no un error, así que hay que
      // mirarlo ANTES de leer el contenido.
      if (datos.stop_reason === 'refusal') return { ok: false, motivo: 'declinado' };

      const texto = (datos.content || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();

      if (!texto) return { ok: false, motivo: 'respuesta-vacia' };
      return { ok: true, texto };
    }

    console.error(`chat: Anthropic devolvió ${estado || fallo} · ${crudo.slice(0, 200)}`);
    if (!REINTENTABLE(estado)) break;
  }

  return { ok: false, motivo: 'sin-respuesta' };
}

/* ── Validación de lo que manda el navegador ────────────── */

/* El historial llega del cliente, así que se revisa entero: los roles
   tienen que alternar y empezar por el usuario, o la API devuelve 400.
   Se recorta a los últimos turnos y se corta cada mensaje. */
function limpiarTurnos(bruto) {
  if (!Array.isArray(bruto)) return { error: 'Formato de conversación inválido' };

  const turnos = [];
  for (const t of bruto.slice(-TURNOS_MAXIMOS)) {
    const rol = t && t.rol === 'asistente' ? 'assistant' : 'user';
    const texto = String((t && t.texto) || '').trim().slice(0, LARGO_MAXIMO);
    if (!texto) continue;
    // Dos turnos seguidos del mismo lado se funden en uno.
    if (turnos.length && turnos[turnos.length - 1].role === rol) {
      turnos[turnos.length - 1].content += `\n\n${texto}`;
      continue;
    }
    turnos.push({ role: rol, content: texto });
  }

  while (turnos.length && turnos[0].role !== 'user') turnos.shift();
  if (!turnos.length) return { error: 'Escriba su pregunta' };
  if (turnos[turnos.length - 1].role !== 'user') return { error: 'Escriba su pregunta' };

  return { turnos };
}

module.exports = {
  conversar, limpiarTurnos, sistema,
  MODELO, TURNOS_MAXIMOS, LARGO_MAXIMO,
  CORREO_GENERAL, CORREO_COTIZAR,
};
