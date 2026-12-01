/**
 * correo.js — envío de correo. Sin dependencias.
 *
 * Un único punto de salida para todo el correo del sitio, con dos
 * transportes:
 *
 *   · 'archivo' (por defecto en desarrollo) — no manda nada a nadie:
 *     escribe cada mensaje en .tmp/correos/ y saca el código por
 *     consola. Se puede probar el flujo entero sin cuenta de correo
 *     ni riesgo de escribirle a una dirección real por error.
 *
 *   · 'brevo' — producción. Correo transaccional por la API HTTPS de
 *     Brevo. Ni la API ni las pantallas se enteran del cambio.
 *
 * Elegir con MERCA_CORREO=brevo y definir BREVO_API_KEY.
 */

const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');
const BANDEJA = process.env.MERCA_CORREOS || path.join(RAIZ, '.tmp', 'correos');

/* ── Buzones ────────────────────────────────────────────────
 *
 * TODAS las direcciones del sitio viven aquí. Antes estaban escritas a
 * mano en tres archivos distintos, y cuando el dominio cambió hubo que
 * ir a buscarlas una por una; alguna se quedó apuntando a un buzón
 * muerto hasta que alguien se quejó.
 *
 * EL REMITENTE ES SIEMPRE no-reply@. Tiene que ser una dirección del
 * dominio autenticado en Brevo o el correo acaba en spam, y no hay
 * nadie leyendo ahí. A dónde va la respuesta lo decide cada mensaje con
 * su `responderA`: quien recibe una cotización responde a ventas@, y
 * quien recibe una factura a facturacion@. Es la diferencia entre que
 * la respuesta llegue a quien puede atenderla y que caiga en el montón.
 *
 * Cada buzón se puede cambiar por entorno sin tocar código, que es lo
 * que hace falta el día que alguien atienda ventas de verdad y quiera
 * su correo aparte. */
const REMITENTE = process.env.MERCA_REMITENTE || 'MercaMaquinarias <no-reply@mercamaquinarias.com>';
const TRANSPORTE = process.env.MERCA_CORREO || 'archivo';

const BUZONES = {
  // Contacto general. Es el que va en el pie del sitio y el que recoge
  // las respuestas de lo que no encaja en ningún área concreta.
  general: process.env.MERCA_GENERAL || 'hola@mercamaquinarias.com',
  // Quien tiene un problema, no una pregunta: el asistente y los avisos
  // de seguridad mandan aquí.
  soporte: process.env.MERCA_SOPORTE || 'ayuda@mercamaquinarias.com',
  // Cotizaciones de alquiler e importación.
  ventas: process.env.MERCA_VENTAS || 'ventas@mercamaquinarias.com',
  // Solicitudes de alta de dealer, que un administrador revisa a mano.
  revision: process.env.MERCA_REVISION || 'dealers@mercamaquinarias.com',
  // Publicaciones, vencimientos y cupos.
  anuncios: process.env.MERCA_ANUNCIOS || 'anuncios@mercamaquinarias.com',
  // Cobros, comprobantes y facturas.
  facturacion: process.env.MERCA_FACTURACION || 'facturacion@mercamaquinarias.com',
  // Espacios publicitarios.
  publicidad: process.env.MERCA_PUBLICIDAD || 'publicidad@mercamaquinarias.com',
  // Avisos legales y ejercicio de derechos sobre datos personales.
  legal: process.env.MERCA_LEGAL || 'legal@mercamaquinarias.com',
  /* Los informes de negocio. Va a otro dominio a propósito: es el de
     la sociedad que opera la plataforma, no el de la marca. */
  gerencia: process.env.MERCA_GERENCIA || 'gerencia@inversionesxzt.com',
};

/* Nombres viejos, que siguen exportándose porque hay código que los
   usa. `REVISION` es el que más: lo lee tools/chat.js y lo consulta
   probar-correo.js. */
const REVISION = BUZONES.revision;
const RESPUESTAS = BUZONES.general;
const SOPORTE = BUZONES.soporte;

/* ── Identidad de la empresa ────────────────────────────────
 *
 * Quien recibe un correo automático tiene derecho a saber de qué
 * empresa viene, no solo de qué marca. La razón social y el RNC van en
 * el pie de TODOS los mensajes, y con esos dos datos cualquiera puede
 * comprobar la empresa en el registro mercantil.
 *
 * EL DOMICILIO NO SE PUBLICA. No hay oficina: el domicilio registrado
 * es una vivienda particular, y ponerlo en el pie de cada correo
 * automático la expone sin que nadie lo necesite para nada. La razón
 * social, el RNC y un correo de contacto identifican a la empresa de
 * sobra.
 *
 * Se guarda aquí porque en una FACTURA sí es obligatorio: un
 * comprobante fiscal tiene que llevar el domicilio del emisor. Ese es
 * el único sitio donde debe aparecer, y es el domicilio social que
 * consta en el Registro Mercantil, no una dirección operativa. */
const EMPRESA = {
  marca: 'MercaMaquinarias',
  razonSocial: process.env.MERCA_RAZON_SOCIAL || 'Inversiones XZT, S.R.L.',
  rnc: process.env.MERCA_RNC || '1-31-27975-9',
  /* Solo para documentos fiscales. NO usar en correos ni en el sitio.
   *
   * Es el que consta en el Registro Mercantil 116099SD de la Cámara de
   * Comercio y Producción de Santo Domingo, comprobado contra el
   * certificado: «DOMICILIO DE LA EMPRESA · CALLE RAMON SANTANA, NO. 4
   * GAZCUE». Aquí había otro distinto, y una factura con un domicilio
   * del emisor que no es el registrado es una factura impugnable; peor
   * todavía, corregirlo después obliga a emitir una nota de crédito por
   * cada comprobante ya entregado. */
  domicilioFiscal: process.env.MERCA_DOMICILIO_FISCAL
    || 'C/ Ramón Santana No. 4, Gazcue, Distrito Nacional, República Dominicana',

  /* El número de Registro Mercantil. No es obligatorio en el
   * comprobante —lo que la DGII exige es el RNC— pero es habitual en
   * las facturas dominicanas y ayuda a que el cliente identifique al
   * emisor sin buscarlo. Vacío no imprime nada. */
  registroMercantil: process.env.MERCA_REGISTRO_MERCANTIL || '116099SD',
};

// URL pública, para los enlaces que van dentro de los correos.
const SITIO = process.env.MERCA_SITIO || 'https://mercamaquinarias.com';

/* Escapa lo que venga del usuario antes de meterlo en el HTML del
   correo: un nombre con "<script>" no debe llegar a la bandeja de
   nadie tal cual. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── Maquetación común ──────────────────────────────────── */

/* Un solo armazón para todos los correos. Antes cada plantilla se
   escribía suelta y solo la del código tenía HTML; las demás llegaban
   en texto plano y se veían pobres al lado.
 *
 * Reglas de maquetación de correo, que no son las de una página web:
 *
 *   · TABLAS, no flexbox ni grid. Outlook de escritorio usa el motor
 *     de Word y no entiende nada moderno; una tabla se ve igual en
 *     todas partes.
 *   · ESTILOS EN LÍNEA. Gmail descarta las hojas de estilo y buena
 *     parte de lo que haya en <style>.
 *   · ANCHO MÁXIMO 560 px, y todo se apila solo en pantalla estrecha.
 *   · COLORES EXPLÍCITOS en cada elemento. Sin esto, el modo oscuro de
 *     algunos clientes invierte el texto y lo deja ilegible.
 */

const AZUL = '#071A2B';
const AMBAR = '#F2A900';
const HUESO = '#F7F5EF';
const LINEA = '#DEDCD4';
const GRIS = '#33475A';
const GRIS_CLARO = '#60717D';

const TIPO = 'Inter,-apple-system,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif';

/* Botón «a prueba de balas»: el color de fondo va en la celda de la
   tabla y no en el enlace, porque varios clientes recortan el relleno
   de un <a> con fondo. */
const boton = (texto, url) => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 4px">
    <tr><td align="center" bgcolor="${AMBAR}" style="border-radius:6px">
      <a href="${esc(url)}" style="display:inline-block;padding:14px 30px;font-family:${TIPO};font-size:15px;font-weight:700;color:${AZUL};text-decoration:none;border-radius:6px">${esc(texto)}</a>
    </td></tr>
  </table>`;

/* Tarjeta destacada: el dato que la persona ha venido a buscar. */
const tarjeta = (contenido, centrado = false) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0">
    <tr><td bgcolor="#FFFFFF" style="padding:20px;border:1px solid ${LINEA};border-left:3px solid ${AMBAR};border-radius:6px;${centrado ? 'text-align:center' : ''}">
      ${contenido}
    </td></tr>
  </table>`;

/* Lista de pares rótulo/valor, para comprobantes y resúmenes. */
const filas = (pares) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-family:${TIPO};font-size:14px">
    ${pares.filter(([, v]) => v != null && v !== '').map(([k, v], i, todas) => `
      <tr>
        <td style="padding:9px 0;color:${GRIS_CLARO};${i < todas.length - 1 ? `border-bottom:1px solid ${LINEA};` : ''}">${esc(k)}</td>
        <td align="right" style="padding:9px 0;color:${AZUL};font-weight:600;${i < todas.length - 1 ? `border-bottom:1px solid ${LINEA};` : ''}">${esc(v)}</td>
      </tr>`).join('')}
  </table>`;

/* Armazón completo: banner, cuerpo y pie. */
function envoltura({ titulo, saludo, parrafos = [], extra = '', nota = '', accion,
  responderA = BUZONES.general }) {
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(titulo)}</title></head>
<body style="margin:0;padding:0;background:#E7E6E0;font-family:${TIPO}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#E7E6E0">
<tr><td align="center" style="padding:24px 12px">

  <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;border-radius:10px;overflow:hidden;box-shadow:0 1px 3px rgba(7,26,43,.12)">

    <!-- Banner -->
    <tr><td bgcolor="${AZUL}" style="padding:26px 26px 24px;border-bottom:4px solid ${AMBAR}">
      <div style="font-family:${TIPO};font-size:27px;font-weight:800;letter-spacing:-.02em;color:#FFFFFF;line-height:1">
        Merca<span style="color:${AMBAR}">Maquinarias</span>
      </div>
      <div style="margin-top:6px;font-family:${TIPO};font-size:12px;font-weight:500;letter-spacing:.06em;text-transform:uppercase;color:#8FA3B3">
        Maquinaria y equipo pesado
      </div>
    </td></tr>

    <!-- Cuerpo -->
    <tr><td bgcolor="${HUESO}" style="padding:30px 26px">
      <h1 style="margin:0 0 14px;font-family:${TIPO};font-size:23px;font-weight:800;line-height:1.25;letter-spacing:-.02em;color:${AZUL}">${esc(titulo)}</h1>
      ${saludo ? `<p style="margin:0 0 12px;font-family:${TIPO};font-size:15px;font-weight:600;color:${AZUL}">${esc(saludo)}</p>` : ''}
      ${parrafos.map((p) => `<p style="margin:0 0 12px;font-family:${TIPO};font-size:14.5px;line-height:1.65;color:${GRIS}">${p}</p>`).join('')}
      ${extra}
      ${accion ? boton(accion.texto, accion.url) : ''}
      ${nota ? `<p style="margin:22px 0 0;padding-top:16px;border-top:1px solid ${LINEA};font-family:${TIPO};font-size:12.5px;line-height:1.6;color:${GRIS_CLARO}">${nota}</p>` : ''}
    </td></tr>

    <!-- Pie: la firma corporativa, igual en todos los mensajes -->
    <tr><td bgcolor="${AZUL}" style="padding:20px 26px">
      <p style="margin:0 0 8px;font-family:${TIPO};font-size:12.5px;line-height:1.6;color:#FFFFFF;font-weight:600">
        ${esc(EMPRESA.marca)}
      </p>
      <p style="margin:0;font-family:${TIPO};font-size:12px;line-height:1.65;color:#8FA3B3">
        ${esc(EMPRESA.razonSocial)} · RNC ${esc(EMPRESA.rnc)}<br>
        República Dominicana<br>
        <a href="${SITIO}" style="color:${AMBAR};text-decoration:none">mercamaquinarias.com</a>
        ${responderA ? ` · <a href="mailto:${esc(responderA)}" style="color:${AMBAR};text-decoration:none">${esc(responderA)}</a>` : ''}
      </p>
      <p style="margin:14px 0 0;padding-top:12px;border-top:1px solid rgba(143,163,179,.3);font-family:${TIPO};font-size:11px;line-height:1.55;color:#6E8496">
        Mensaje automático dirigido a su destinatario. Si lo ha recibido
        por error, bórrelo y avísenos. No responda a esta dirección:
        las respuestas se atienden en el correo indicado arriba.
      </p>
    </td></tr>

  </table>

</td></tr></table>
</body></html>`;
}

/* ── Plantillas ─────────────────────────────────────────── */

/* Un correo con código se lee en la notificación del teléfono: el
   código va en el asunto y en la primera línea, no al final. */
function plantillaCodigo({ codigo, tipo, nombre, minutos }) {
  const textos = {
    verificacion: {
      asunto: `${codigo} es su código de verificación · MercaMaquinarias`,
      titulo: 'Confirme su correo',
      cuerpo: 'Use este código para terminar de crear su cuenta en MercaMaquinarias.',
    },
    acceso: {
      asunto: `${codigo} es su código de acceso · MercaMaquinarias`,
      titulo: 'Código de acceso',
      cuerpo: 'Alguien está iniciando sesión en su cuenta desde un equipo nuevo. Use este código para continuar.',
    },
    restablecer: {
      asunto: `${codigo} es su código para cambiar la contraseña · MercaMaquinarias`,
      titulo: 'Cambio de contraseña',
      cuerpo: 'Use este código para establecer una contraseña nueva en su cuenta.',
    },
    cambio_correo: {
      asunto: `${codigo} es su código para cambiar de correo · MercaMaquinarias`,
      titulo: 'Cambio de correo',
      cuerpo: 'Use este código para confirmar que esta dirección será el nuevo correo de su cuenta.',
    },
  };
  const t = textos[tipo] || textos.verificacion;
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';

  const texto = [
    saludo, '',
    `${t.cuerpo}`, '',
    `Código: ${codigo}`,
    `Vence en ${minutos} minutos y solo sirve una vez.`, '',
    'Si no fue usted, ignore este mensaje y no comparta el código con nadie.',
    'Nunca le pediremos este código por teléfono ni por WhatsApp.', '',
    'MercaMaquinarias',
  ].join('\n');

  const html = envoltura({
    titulo: t.titulo,
    saludo,
    parrafos: [esc(t.cuerpo)],
    extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:38px;font-weight:800;letter-spacing:.3em;color:${AZUL};font-variant-numeric:tabular-nums;line-height:1.1">${esc(codigo)}</div>
      <div style="margin-top:8px;font-family:${TIPO};font-size:12.5px;color:${GRIS_CLARO}">Vence en ${minutos} minutos · un solo uso</div>`, true),
    nota: 'Si no fue usted, ignore este mensaje y no comparta el código con nadie. <b style="color:'
      + AZUL + '">Nunca le pediremos este código por teléfono ni por WhatsApp.</b>',
  });

  return { asunto: t.asunto, texto, html };
}

/* ── Transportes ────────────────────────────────────────── */

/* Cuenta de mensajes de esta ejecución. Va en el nombre del archivo.
 *
 * El nombre era solo la marca de tiempo y el destinatario, y dos
 * correos al mismo destinatario dentro del mismo milisegundo se
 * pisaban: el segundo borraba al primero sin decir nada. Pasa de
 * verdad, y justo donde peor sienta —al mandar el comprobante al
 * cliente y la copia a facturación, que salen seguidos—: la prueba
 * decía «12 de 12 entregados» y en la bandeja había diez. */
let secuencia = 0;

function porArchivo({ para, asunto, texto, html, responderA = BUZONES.general, adjuntos = [], cabeceras = {} }) {
  fs.mkdirSync(BANDEJA, { recursive: true });
  const sello = new Date().toISOString().replace(/[:.]/g, '-');
  const n = String(++secuencia).padStart(3, '0');
  const base = path.join(BANDEJA, `${sello}-${n}-${para.replace(/[^\w.@-]/g, '_')}`);
  const archivo = `${base}.txt`;
  const cabecerasTexto = Object.entries(cabeceras).map(([nombre, valor]) => `${nombre}: ${valor}`).join('\n');
  fs.writeFileSync(archivo,
    `Para: ${para}\nDe: ${REMITENTE}\nResponder a: ${responderA}\nAsunto: ${asunto}\n${cabecerasTexto}${cabecerasTexto ? '\n' : ''}\n${texto}\n`, 'utf8');

  // La versión HTML se guarda aparte para poder abrirla en el navegador
  // y ver cómo va a llegar, sin gastar un envío real.
  if (html) fs.writeFileSync(`${base}.html`, html, 'utf8');

  /* Los adjuntos también se escriben. Con el transporte de archivo no
     hay envío que inspeccionar, y un comprobante que «se mandó» pero
     cuyo PDF nadie ha abierto es exactamente el que sale mal el día que
     lo abre un cliente. */
  for (const a of adjuntos) {
    try {
      fs.writeFileSync(path.join(BANDEJA, `${sello}-${n}-${a.name}`),
        Buffer.from(a.content, 'base64'));
    } catch (_) { /* un adjunto ilegible no debe tumbar el envío */ }
  }

  // En desarrollo el código se lee aquí, en la consola del servidor.
  const codigo = /Código: (\d+)/.exec(texto);
  console.log(`✉  ${para} · ${asunto}${codigo ? `  → CÓDIGO ${codigo[1]}` : ''}`);
  return { entregado: true, archivo };
}

/* Brevo, por su API HTTPS de correo transaccional.
 *
 * Se usa la API y no el SMTP a propósito: no hace falta abrir el
 * puerto 587 (muchos proveedores de VPS lo bloquean de salida para
 * frenar el spam), la respuesta dice si el mensaje se aceptó, y no se
 * arrastra una dependencia de cliente SMTP.
 *
 * Sin `node:https` extra: viene con Node.
 *
 * Configuración:
 *   MERCA_CORREO=brevo
 *   BREVO_API_KEY=xkeysib-…
 *
 * El remitente debe estar verificado en Brevo y el dominio necesita
 * SPF, DKIM y DMARC publicados, o el correo acaba en spam. Ver
 * deploy/README.md.
 */
const https = require('https');

/* Separa "Nombre <correo@dominio>" en las dos partes que pide la API. */
function partirRemitente(cadena) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(String(cadena));
  return m ? { name: m[1] || undefined, email: m[2] } : { email: String(cadena).trim() };
}

function porBrevo({ para, asunto, texto, html, responderA = BUZONES.general, adjuntos = [], cabeceras = {} }) {
  const clave = process.env.BREVO_API_KEY;
  if (!clave) throw new Error('Falta BREVO_API_KEY');

  const cuerpo = JSON.stringify({
    sender: partirRemitente(REMITENTE),
    to: [{ email: para }],
    replyTo: partirRemitente(responderA),
    subject: asunto,
    textContent: texto,
    ...(html ? { htmlContent: html } : {}),
    ...(Object.keys(cabeceras).length ? { headers: cabeceras } : {}),
    /* Brevo los quiere en base64 con su nombre. Van dentro del JSON,
       así que el cuerpo crece un 33 % sobre el peso real del archivo:
       un comprobante son 3 KB, no hay problema, pero conviene saberlo
       antes de adjuntar algo grande. */
    ...(adjuntos.length ? { attachment: adjuntos.map((a) => ({ content: a.content, name: a.name })) } : {}),
  });

  return new Promise((resolver) => {
    const req = https.request({
      hostname: 'api.brevo.com',
      path: '/v3/smtp/email',
      method: 'POST',
      headers: {
        'api-key': clave,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(cuerpo),
      },
      timeout: 10000,
    }, (res) => {
      let datos = '';
      res.on('data', (c) => { datos += c; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolver({ entregado: true, id: (JSON.parse(datos || '{}') || {}).messageId });
        } else {
          // No se lanza: quien llama ya trata `entregado: false`, y una
          // caída de Brevo no puede tumbar un registro que sí se guardó.
          console.error(`correo: Brevo devolvió ${res.statusCode} · ${datos.slice(0, 200)}`);
          resolver({ entregado: false, error: `Brevo ${res.statusCode}` });
        }
      });
    });

    req.on('timeout', () => { req.destroy(); resolver({ entregado: false, error: 'tiempo agotado' }); });
    req.on('error', (e) => resolver({ entregado: false, error: e.message }));
    req.write(cuerpo);
    req.end();
  });
}

/* ── Salida única ───────────────────────────────────────── */

const TRANSPORTES = { archivo: porArchivo, brevo: porBrevo };

/* Un salto de línea en el asunto permitiría inyectar cabeceras: se
   cambian los caracteres de control por espacios y se acota el largo. */
function limpiarAsunto(asunto) {
  return String(asunto ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

/* Nunca lanza: un fallo del correo no debe tumbar la operación que lo
   provocó. Devuelve si se entregó para que quien llame decida.

   Con Brevo devuelve una promesa. Quien llama puede ignorarla —el
   correo es accesorio a la operación— o esperarla si necesita saber si
   salió; por eso el `catch` cubre los dos casos. */
function enviar(mensaje) {
  const transporte = TRANSPORTES[TRANSPORTE];
  if (!transporte) {
    console.error(`correo: transporte "${TRANSPORTE}" desconocido; use archivo o brevo`);
    return { entregado: false, error: 'transporte desconocido' };
  }
  try {
    // El asunto puede contener nombres, empresas o búsquedas escritos por el
    // usuario. Se limpia justo antes del transporte para cubrir sin excepción
    // todas las plantillas actuales y las que se añadan después.
    const seguro = { ...mensaje, asunto: limpiarAsunto(mensaje.asunto) };
    const r = transporte(seguro);
    return r && typeof r.catch === 'function'
      ? r.catch((e) => {
        console.error('correo: no se pudo enviar a', mensaje.para, '·', e.message);
        return { entregado: false, error: e.message };
      })
      : r;
  } catch (e) {
    console.error('correo: no se pudo enviar a', mensaje.para, '·', e.message);
    return { entregado: false, error: e.message };
  }
}

/* Copia al buzón del área, como MENSAJE APARTE.
 *
 * Nunca como CC ni BCC del mensaje al cliente. Tres razones, y las tres
 * han mordido a alguien alguna vez:
 *
 *   · Un CC enseña al cliente una dirección interna y, si hay varios
 *     destinatarios, los correos de unos a otros.
 *   · Si el correo del cliente rebota, un proveedor puede dar el envío
 *     entero por fallido y la copia interna se pierde con él. Justo la
 *     que avisa de que hay trabajo pendiente.
 *   · El mensaje interno quiere decir otra cosa: al cliente se le
 *     confirma, al área se le avisa de que tiene algo que atender.
 *
 * No se espera al resultado: quien llama ya está mandando su correo y
 * esto es accesorio. Los fallos se anotan en el registro. */
function avisarInternamente({ buzon, asunto, texto, html, copia }) {
  const destino = BUZONES[buzon] || BUZONES.general;

  /* La copia va como un envío aparte y no como CC.
   *
   * El proveedor acepta varios destinatarios, pero entonces cada uno
   * ve la dirección del otro y una respuesta accidental a todos sale
   * de la casa. Para un informe interno da igual; para el día que un
   * informe se reenvíe a alguien de fuera, no. Dos envíos cuestan dos
   * llamadas y ahorran esa conversación.
   *
   * Si el primero falla, el segundo sale igual: son destinatarios
   * independientes y que uno rebote no es razón para que el otro se
   * quede sin su copia. */
  const destinos = [destino];
  if (copia) {
    const segundo = BUZONES[copia] || copia;
    if (segundo && segundo !== destino) destinos.push(segundo);
  }

  const envios = destinos.map((para) => {
    const r = enviar({ para, asunto, texto, html, responderA: destino });
    if (r && typeof r.then === 'function') {
      r.then((x) => {
        if (!x || !x.entregado) console.error(`correo: la copia interna a ${para} no salió`);
      });
    }
    return r;
  });

  return envios.length === 1 ? envios[0] : Promise.all(envios);
}

const enviarCodigo = ({ para, codigo, tipo, nombre, minutos }) =>
  enviar({
    para,
    // Un código que no llega es un problema, no una consulta comercial.
    responderA: BUZONES.soporte,
    ...plantillaCodigo({ codigo, tipo, nombre, minutos }),
  });

/* ── Verificación de teléfonos (fase 9) ─────────────────────
 *
 * Ningún teléfono sale en un anuncio sin verificar. Hay dos vías y las
 * dos salen de aquí, que es el único punto de envío del sitio:
 *
 *   · correo — el código va al correo YA verificado de la cuenta. Prueba
 *     que el titular declara el número como suyo. Es la vía de hoy.
 *   · sms    — el código va al propio teléfono. Prueba que quien publica
 *     lo tiene en la mano. Depende de los créditos SMS de Brevo, que
 *     están sin pagar: se entrega construida y APAGADA.
 */

const formatoNumero = (n) => {
  const d = String(n || '').replace(/\D/g, '').slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(n || '');
};

function enviarCodigoContacto({ para, nombre, numero, codigo, minutos }) {
  const tel = formatoNumero(numero);
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const cuerpo = `Use este código para confirmar que el teléfono ${tel} es suyo y que puede aparecer en sus anuncios de MercaMaquinarias.`;
  const texto = [
    saludo, '',
    cuerpo, '',
    `Código: ${codigo}`,
    `Vence en ${minutos} minutos y solo sirve una vez.`, '',
    'Si no fue usted, ignore este mensaje: el número no se mostrará.',
    'Nunca le pediremos este código por teléfono ni por WhatsApp.', '',
    'MercaMaquinarias',
  ].join('\n');

  const html = envoltura({
    titulo: 'Confirme su teléfono',
    saludo,
    parrafos: [esc(cuerpo)],
    extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:38px;font-weight:800;letter-spacing:.3em;color:${AZUL};font-variant-numeric:tabular-nums;line-height:1.1">${esc(codigo)}</div>
      <div style="margin-top:8px;font-family:${TIPO};font-size:12.5px;color:${GRIS_CLARO}">Vence en ${minutos} minutos · un solo uso</div>`, true),
    nota: 'Si no fue usted, ignore este mensaje: el número no se mostrará. <b style="color:'
      + AZUL + '">Nunca le pediremos este código por teléfono ni por WhatsApp.</b>',
  });

  return enviar({
    para,
    responderA: BUZONES.soporte,
    // El código va en el asunto: se lee en la notificación del teléfono.
    asunto: `${codigo} es su código para confirmar el ${tel} · MercaMaquinarias`,
    texto,
    html,
  });
}

/* El texto del SMS va SIN tildes a propósito: con `unicodeEnabled`
   apagado Brevo las destroza, y encendido cada mensaje pasa de 160 a 70
   caracteres y cuesta el doble de créditos. */
const textoSmsContacto = ({ codigo, minutos }) =>
  `MercaMaquinarias: su codigo para verificar este telefono es ${codigo}. `
  + `Vence en ${minutos} min. No lo comparta: nunca se lo pediremos.`;

/* El SMS de los códigos de la cuenta (fase 10.2, D-16). Sirve para verificar
   o cambiar el celular, cambiar la contraseña con sesión y entrar desde un
   equipo nuevo JUNTO con la contraseña; nunca para entrar solo con él, por eso
   «restablecer» y «recuperar» ya no existen. Sin tildes por lo mismo que
   `textoSmsContacto`, y cada propósito cabe en un solo SMS de 160. */
const PARA_SMS = Object.freeze({
  verificar: 'confirmar su celular',
  cambio: 'confirmar su celular nuevo',
  clave: 'cambiar su contrasena',
  acceso: 'entrar a su cuenta',
});

function textoSmsCuenta({ codigo, minutos, proposito }) {
  if (!Object.prototype.hasOwnProperty.call(PARA_SMS, proposito)) {
    throw new Error(`textoSmsCuenta: propósito desconocido "${proposito}"`);
  }
  return `MercaMaquinarias: ${codigo} es su codigo para ${PARA_SMS[proposito]}. `
    + `Vence en ${minutos} min. No lo comparta: nunca se lo pediremos.`;
}

/* (809) •••-1234: lo bastante para reconocer el número y no para
   regalarlo. Mismo aspecto que `ocultarNumero` de tools/api.js. */
function enmascararNumero(valor) {
  let d = String(valor == null ? '' : valor).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return null;
  return `(${d.slice(0, 3)}) •••-${d.slice(6)}`;
}

/* Tope diario de SMS de TODA la plataforma. Se lee en cada llamada, como
   `MERCA_SMS`: acota el gasto de créditos si todo lo demás falla. Lo aplica
   la API a cualquier SMS, también al de los contactos de la fase 9. */
function topeSmsDia() {
  const n = Number.parseInt(process.env.MERCA_SMS_TOPE_DIA, 10);
  return Number.isInteger(n) && n > 0 ? n : 300;
}

/* EL INTERRUPTOR. `MERCA_SMS` se lee en cada llamada y no al cargar el
   módulo: encender los SMS es poner MERCA_SMS=brevo en el entorno del
   VPS y reiniciar, sin tocar código ni el flujo de verificación, y la
   prueba puede demostrarlo encendiéndolo en mitad de la ejecución.

     apagado (por defecto) — la vía SMS no se ofrece y la API la rechaza.
     archivo               — escribe en .tmp/sms/ y saca el código por consola.
     brevo                 — API de SMS transaccional de Brevo. */
const modoSms = () => String(process.env.MERCA_SMS || 'apagado').trim().toLowerCase();
const BANDEJA_SMS = path.join(RAIZ, '.tmp', 'sms');

function smsPorArchivo({ numero, texto }) {
  fs.mkdirSync(BANDEJA_SMS, { recursive: true });
  const sello = new Date().toISOString().replace(/[:.]/g, '-');
  const n = String(++secuencia).padStart(3, '0');
  const archivo = path.join(BANDEJA_SMS, `${sello}-${n}-${String(numero).replace(/\D/g, '')}.txt`);
  fs.writeFileSync(archivo, `Para: ${numero}\n\n${texto}\n`, 'utf8');
  const codigo = /(\d{6})/.exec(texto);
  console.log(`✆  ${numero} · SMS${codigo ? `  → CÓDIGO ${codigo[1]}` : ''}`);
  return { entregado: true, archivo };
}

/* Brevo, SMS transaccional. Remitente alfanumérico de hasta once
   caracteres; el destinatario en formato internacional sin «+». La ruta
   vigente es `/v3/transactionalSMS/send`: el SDK oficial @getbrevo/brevo
   6.0.3 (leído del registro de npm el 2026-09-30, sin instalarlo) marca
   `/v3/transactionalSMS/sms` como obsoleta y usa `/send` con el mismo
   cuerpo y la respuesta `{ messageId }`. La documentación de Brevo no se
   pudo consultar, así que MERCA_SMS_RUTA permite volver a la vieja sin
   tocar código si el día de encender `/send` respondiera 404. */
function smsPorBrevo({ numero, texto }) {
  const clave = process.env.BREVO_API_KEY;
  if (!clave) throw new Error('Falta BREVO_API_KEY');
  const digitos = String(numero).replace(/\D/g, '');
  const cuerpo = JSON.stringify({
    type: 'transactional',
    unicodeEnabled: false,
    sender: String(process.env.MERCA_SMS_REMITENTE || 'MercaMaq').slice(0, 11),
    recipient: digitos.length === 10 ? `1${digitos}` : digitos,
    content: texto,
  });

  return new Promise((resolver) => {
    const req = https.request({
      hostname: 'api.brevo.com',
      path: process.env.MERCA_SMS_RUTA || '/v3/transactionalSMS/send',
      method: 'POST',
      headers: {
        'api-key': clave,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(cuerpo),
      },
      timeout: 10000,
    }, (res) => {
      let datos = '';
      res.on('data', (c) => { datos += c; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          let idMensaje;
          try { idMensaje = (JSON.parse(datos || '{}') || {}).messageId; } catch (_) { idMensaje = undefined; }
          resolver({ entregado: true, id: idMensaje });
        } else {
          // Sin créditos Brevo responde con error: se anota y se sigue.
          console.error(`sms: Brevo devolvió ${res.statusCode} · ${datos.slice(0, 200)}`);
          resolver({ entregado: false, error: `Brevo ${res.statusCode}` });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolver({ entregado: false, error: 'tiempo agotado' }); });
    req.on('error', (e) => resolver({ entregado: false, error: e.message }));
    req.write(cuerpo);
    req.end();
  });
}

const TRANSPORTES_SMS = { archivo: smsPorArchivo, brevo: smsPorBrevo };

const smsActivo = () => Object.prototype.hasOwnProperty.call(TRANSPORTES_SMS, modoSms());

/* Igual que `enviar`: nunca lanza. Con el interruptor apagado no sale
   nada y lo dice, para que quien llame no lo dé por enviado. */
function enviarSms({ numero, texto }) {
  const modo = modoSms();
  if (modo === 'apagado') return { entregado: false, error: 'sms apagado' };
  const transporte = TRANSPORTES_SMS[modo];
  if (!transporte) {
    console.error(`sms: modo "${modo}" desconocido; use apagado, archivo o brevo`);
    return { entregado: false, error: 'modo desconocido' };
  }
  try {
    const r = transporte({ numero, texto });
    return r && typeof r.catch === 'function'
      ? r.catch((e) => {
        console.error('sms: no se pudo enviar a', numero, '·', e.message);
        return { entregado: false, error: e.message };
      })
      : r;
  } catch (e) {
    console.error('sms: no se pudo enviar a', numero, '·', e.message);
    return { entregado: false, error: e.message };
  }
}

/* Aviso de que la contraseña cambió. No lleva código: su fin es que el
   dueño se entere si el cambio no fue suyo.

   Antes prometía una ventana de plazo fijo para quitar el celular por «Olvidé
   mi contraseña»; D-16 la quitó y el aviso lleva ahora el botón «No fui yo».
   El enlace de un solo uso lo crea la API con `db.anotarCambioClave`, y su
   efecto (cerrar sesiones, anular la contraseña, quitar el celular verificado
   y mandar un código al correo) se aplica con un POST al pulsar, nunca con
   el GET del enlace, como en la 10.1: así un rastreador de correo no lo
   dispara. Sin `enlaceNoFuiYo`, el texto de siempre. `via: 'sms'` solo cambia
   la primera frase. */
function enviarAvisoCambioClave({ para, nombre, via, numero, enlaceNoFuiYo }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const porSms = via === 'sms';
  const masc = porSms ? (enmascararNumero(numero) || 'su celular') : null;
  const p1 = porSms
    ? `La contraseña de su cuenta de MercaMaquinarias acaba de cambiar con un código enviado por SMS al ${masc} y se cerraron las sesiones abiertas en otros equipos.`
    : 'La contraseña de su cuenta de MercaMaquinarias acaba de cambiar y se cerraron las sesiones abiertas en otros equipos.';
  const p2 = enlaceNoFuiYo
    ? 'Si fue usted, no hay nada que hacer. Si no fue usted, use el enlace de abajo: cierra todas las sesiones, anula la contraseña, quita el celular verificado de su cuenta y le envía a este correo un código para crear otra. El enlace vale 7 días y sirve una sola vez. Si también recibió un aviso de cambio de correo, use primero el enlace de ese aviso.'
    : 'Si fue usted, no hay nada que hacer.';
  return enviar({
    para,
    asunto: 'Su contraseña de MercaMaquinarias cambió',
    texto: [
      saludo, '',
      p1, '',
      p2,
      ...(enlaceNoFuiYo
        ? ['', `No fui yo: ${enlaceNoFuiYo}`, '', `Si necesita ayuda escríbanos a ${SOPORTE}.`]
        : [`Si no fue usted, escriba de inmediato a ${SOPORTE}.`]),
      '',
      'MercaMaquinarias',
    ].join('\n'),
    responderA: BUZONES.soporte,
    html: envoltura({
      titulo: 'Su contraseña cambió',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      accion: enlaceNoFuiYo ? { texto: 'No fui yo', url: enlaceNoFuiYo } : undefined,
      nota: enlaceNoFuiYo
        ? `Si necesita ayuda escríbanos a ${enlaceSoporte}.`
        : `Si <b style="color:${AZUL}">no</b> fue usted, escríbanos de inmediato a `
          + `<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>.`,
    }),
  });
}

/* #89. Va a la dirección REAL justo antes de anonimizarla: después la
   cuenta ya no tiene correo al que escribir. Sin enlace de «No fui yo»:
   lo borrado no se puede reponer, así que lo único útil es avisar a
   soporte cuanto antes. */
function enviarAvisoCuentaEliminada({ para, nombre }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const p1 = 'Su cuenta de MercaMaquinarias fue eliminada. Borramos sus datos personales, sus anuncios con sus fotos y videos, y su página de empresa si era el único miembro.';
  const p2 = 'Los comprobantes fiscales y los pagos se conservan porque la ley obliga a guardarlos.';
  return enviar({
    para,
    asunto: 'Su cuenta de MercaMaquinarias fue eliminada',
    texto: [
      saludo, '',
      p1, '',
      p2, '',
      `Si no fue usted, escriba de inmediato a ${SOPORTE}.`,
      '',
      'MercaMaquinarias',
    ].join('\n'),
    responderA: BUZONES.soporte,
    html: envoltura({
      titulo: 'Su cuenta fue eliminada',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      nota: `Si <b style="color:${AZUL}">no</b> fue usted, escríbanos de inmediato a `
        + `<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>.`,
    }),
  });
}

/* Al correo de la cuenta cuando su celular verificado pasa a otra cuenta
   (D-13: se lo queda quien demuestra tenerlo). Número siempre enmascarado. */
function enviarAvisoTelefonoLiberado({ para, nombre, numero }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const masc = enmascararNumero(numero) || 'su celular';
  const p1 = `El celular ${masc} dejó de estar vinculado a su cuenta de MercaMaquinarias porque otra cuenta demostró tenerlo.`;
  const p2 = 'Ya no recibirá en ese número los códigos de su cuenta.';
  const p3 = 'Si no lo esperaba, entre a su Panel, «Seguridad de la cuenta», verifique otro celular y escríbanos a ';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'Su celular dejó de estar vinculado a su cuenta de MercaMaquinarias',
    texto: [saludo, '', p1, '', p2, '', `${p3}${SOPORTE}.`, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Su celular dejó de estar vinculado',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      nota: `${esc(p3)}<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>.`,
    }),
  });
}

/* Al correo de la cuenta cuando cambia su celular. Los dos números van
   enmascarados; sin celular anterior dice «sin celular». */
function enviarAvisoTelefonoCambiado({ para, nombre, anterior, nuevo, verificado }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const antes = enmascararNumero(anterior) || 'sin celular';
  const ahora = enmascararNumero(nuevo) || 'sin celular';
  const p1 = `El celular de su cuenta de MercaMaquinarias cambió de ${antes} a ${ahora}.`;
  const p2 = verificado ? 'El celular nuevo quedó verificado.' : 'El celular nuevo todavía no está verificado.';
  const p3 = 'Si no fue usted, cambie su contraseña y escríbanos de inmediato a ';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'El celular de su cuenta de MercaMaquinarias cambió',
    texto: [saludo, '', p1, '', p2, '', `${p3}${SOPORTE}.`, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'El celular de su cuenta cambió',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      nota: `${esc(p3)}<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>.`,
    }),
  });
}

/* Al correo de la cuenta cuando alguien entra desde un equipo nuevo con la
   contraseña y un código por SMS (D-06): la segunda llave fue la SIM, y el
   dueño del correo es quien puede enterarse si no fue el titular. Número
   siempre enmascarado. */
function enviarAvisoAccesoSms({ para, nombre, numero }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const masc = enmascararNumero(numero) || 'su celular';
  const p1 = `Se entró a su cuenta desde un equipo nuevo con su contraseña y un código enviado por SMS al ${masc}.`;
  const p2 = 'Si fue usted, no hay nada que hacer.';
  const p3 = 'Si no fue usted, alguien conoce su contraseña: cámbiela ya en «Olvidé mi contraseña» '
    + '(el código llega a este correo y se cierran todas las sesiones) y escríbanos a ';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'Se entró a su cuenta de MercaMaquinarias con un código por SMS',
    texto: [saludo, '', p1, '', p2, '', `${p3}${SOPORTE}.`, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Entraron a su cuenta con un código por SMS',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      nota: `${esc(p3)}<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>.`,
    }),
  });
}

/* A soporte: se llegó al tope diario de SMS de la plataforma. Sin tope
   nadie se entera de que los códigos dejaron de salir. */
function avisarTopeSms({ tope }) {
  const p1 = `En las últimas 24 horas se llegó al tope de ${tope} SMS.`;
  const p2 = 'Los códigos por SMS no saldrán hasta que baje la cuenta de esa ventana.';
  const p3 = 'Para subirlo, cambie MERCA_SMS_TOPE_DIA en el entorno del servidor y reinicie.';
  return avisarInternamente({
    buzon: 'soporte',
    asunto: `Tope diario de SMS alcanzado (${tope})`,
    texto: [p1, '', p2, p3, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Tope diario de SMS alcanzado',
      saludo: 'Equipo:',
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2), esc(p3)],
    }),
  });
}

/* ── Alta de dealers ────────────────────────────────────── */

/* Buzón del equipo que revisa las solicitudes de empresa. */

/* Expediente para quien revisa. Va en texto plano y ordenado por
   bloques: se lee entero desde el teléfono y se compara contra el
   registro mercantil sin abrir el panel.
 *
 * Este es el único correo que lleva el RNC completo, y va a una
 * dirección interna. No se reenvía al dealer ni aparece en ningún
 * mensaje que reciba un tercero. */
/* ── Solicitud de alquiler, transporte o importación ────────
   Van DOS correos: uno al equipo, con los datos de contacto arriba del
   todo porque lo primero que se hace es llamar; y otro al cliente con
   su referencia, para que sepa que llegó y tenga con qué preguntar.

   El del cliente solo sale si dejó correo: el teléfono es obligatorio,
   el correo no. */
const NOMBRE_SERVICIO = {
  alquiler: 'alquiler de maquinaria',
  transporte: 'transporte de maquinaria',
  importacion: 'importación de maquinaria',
  contacto: 'contacto general',
};

function enviarSolicitudServicio(s) {
  const servicio = NOMBRE_SERVICIO[s.servicio] || s.servicio;
  const detalle = Object.entries(s.detalle || {}).filter(([, v]) => v !== '' && v != null);

  const cuerpo = [
    `Nueva solicitud de ${servicio}.`,
    '',
    '── Contacto ──',
    `Nombre: ${s.nombre}`,
    `Teléfono: ${s.telefono}`,
    s.correo ? `Correo: ${s.correo}` : null,
    s.empresa ? `Empresa: ${s.empresa}` : null,
    '',
    '── Lo que pide ──',
    ...detalle.map(([k, v]) => `${k}: ${v}`),
    '',
    `Referencia ${s.referencia}`,
  ].filter((l) => l !== null).join('\n');

  /* Una cotización es trabajo de ventas; un «contacto general» todavía
     no se sabe de quién es. El área decide a qué buzón va la copia y a
     dónde contesta el cliente si responde. */
  const area = s.servicio === 'contacto' ? 'general' : 'ventas';

  avisarInternamente({
    buzon: area,
    asunto: `Solicitud de ${servicio} · ${s.nombre} · ${s.referencia}`,
    texto: cuerpo,
    html: envoltura({
      titulo: `Solicitud de ${servicio}`,
      responderA: BUZONES[area],
      parrafos: [
        `<b style="color:${AZUL}">${esc(s.nombre)}</b> pide una cotización.`,
        `Teléfono: <b>${esc(s.telefono)}</b>${s.correo ? ` · Correo: ${esc(s.correo)}` : ''}`,
      ],
      extra: tarjeta(filas([
        ['Referencia', s.referencia],
        ['Nombre', s.nombre],
        ['Teléfono', s.telefono],
        ['Correo', s.correo],
        ['Empresa', s.empresa],
        ...detalle,
      ])),
    }),
  });

  if (!s.correo) return { entregado: true };

  return enviar({
    para: s.correo,
    responderA: BUZONES[area],
    asunto: `Recibimos su solicitud · ${s.referencia}`,
    texto: [
      `Hola ${s.nombre},`,
      '',
      `Recibimos su solicitud de ${servicio}. La referencia es ${s.referencia}.`,
      'Le respondemos con precio y disponibilidad, normalmente el mismo día hábil.',
      '',
      'Si necesita adelantar algo, responda a este correo citando la referencia.',
    ].join('\n'),
    html: envoltura({
      titulo: 'Recibimos su solicitud',
      responderA: BUZONES[area],
      parrafos: [
        `Hola ${esc(s.nombre)}, ya tenemos su solicitud de ${esc(servicio)}.`,
        'Le respondemos con precio y disponibilidad, normalmente el mismo día hábil.',
      ],
      extra: tarjeta(filas([['Referencia', s.referencia]])),
    }),
  });
}

function enviarSolicitudDealer(s) {
  const linea = (rotulo, valor) => (valor == null || valor === '' ? null : `${rotulo}: ${valor}`);
  const ubicacion = [s.direccion, s.municipio, s.provincia].filter(Boolean).join(', ');

  const cuerpo = [
    'Solicitud de cuenta de dealer pendiente de revisión.',
    '',
    '── Empresa ──',
    linea('Razón social', s.razon_social),
    linea('Nombre comercial', s.nombre_comercial),
    linea('RNC', s.rnc),
    linea('Años operando', s.anios_operando),
    linea('Dirección', ubicacion),
    linea('Teléfono', s.telefono),
    linea('Web', s.web),
    '',
    '── Responsable ──',
    linea('Encargado', s.encargado),
    linea('Cargo', s.cargo),
    linea('Abrió la cuenta', s.solicitante),
    linea('Correo', s.correo_solicitante),
    '',
    '── Operación ──',
    linea('Equipos en inventario', s.equipos_inventario),
    linea('Equipos que desea publicar', s.equipos_publicar),
    linea('Tipos de equipo', s.tipos_equipo),
    '',
    '── Contexto ──',
    linea('Cómo nos conoció', s.origen),
    linea('Comentario', s.comentario),
    '',
    `Solicitud ${s.id}`,
    'Apruébela o recházela en /admin.html',
  ].filter((l) => l !== null).join('\n');

  return enviar({
    para: BUZONES.revision,
    responderA: BUZONES.revision,
    asunto: `Solicitud de dealer · ${s.razon_social}`,
    texto: cuerpo,
    html: envoltura({
      titulo: 'Solicitud de dealer',
      responderA: BUZONES.revision,
      parrafos: [`<b style="color:${AZUL}">${esc(s.razon_social)}</b> pide cuenta de empresa.`],
      extra: tarjeta(filas([
        ['Razón social', s.razon_social],
        ['Nombre comercial', s.nombre_comercial],
        ['RNC', s.rnc],
        ['Años operando', s.anios_operando],
        ['Ubicación', ubicacion],
        ['Teléfono', s.telefono],
        ['Encargado', s.encargado],
        ['Cargo', s.cargo],
        ['Abrió la cuenta', s.solicitante],
        ['Correo', s.correo_solicitante],
        ['En inventario', s.equipos_inventario],
        ['Desea publicar', s.equipos_publicar],
        ['Tipos de equipo', s.tipos_equipo],
        ['Cómo nos conoció', s.origen],
        ['Comentario', s.comentario],
      ])),
      accion: { texto: 'Revisar la solicitud', url: `${SITIO}/admin.html` },
      nota: `El RNC es un dato reservado: sirve para comprobar la empresa contra el registro `
        + `mercantil y no debe copiarse a ninguna ficha ni página pública. Solicitud ${esc(s.id)}.`,
    }),
  });
}

/* Resultado de la revisión, para la empresa. Un rechazo explica por
   qué y cómo volver a intentarlo: una negativa sin motivo genera una
   respuesta preguntando qué pasó, que hay que contestar igual. */
function enviarResolucionDealer({ para, nombre, empresa, aprobada, motivo, slug }) {
  const texto = aprobada
    ? [
      nombre ? `Hola, ${nombre}:` : 'Hola:', '',
      `Revisamos los datos de ${empresa} y su cuenta de dealer quedó aprobada.`, '',
      'Ya puede publicar equipos y su página de empresa aparecerá en el directorio',
      'en cuanto contrate un plan que la incluya.',
      slug ? `Su dirección será: https://mercamaquinarias.com/dealer.html?d=${slug}` : null,
      '',
      'MercaMaquinarias',
    ]
    : [
      nombre ? `Hola, ${nombre}:` : 'Hola:', '',
      `Revisamos la solicitud de ${empresa} y por ahora no podemos aprobarla.`, '',
      motivo ? `Motivo: ${motivo}` : 'No pudimos confirmar los datos de la empresa.',
      '',
      'Su cuenta sigue activa y puede escribirnos a dealers@mercamaquinarias.com con la',
      'documentación corregida para que la revisemos de nuevo.',
      '',
      'MercaMaquinarias',
    ];

  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';

  return enviar({
    para,
    // Quien pregunta por su alta de dealer escribe a quien la revisa.
    responderA: BUZONES.revision,
    asunto: aprobada
      ? `Su cuenta de dealer quedó aprobada · MercaMaquinarias`
      : `Sobre su solicitud de cuenta de dealer · MercaMaquinarias`,
    texto: texto.filter((l) => l !== null).join('\n'),
    html: aprobada
      ? envoltura({
        titulo: 'Su cuenta de dealer quedó aprobada',
        saludo,
        responderA: BUZONES.revision,
        parrafos: [
          `Revisamos los datos de <b style="color:${AZUL}">${esc(empresa)}</b> y su cuenta de empresa está aprobada.`,
          'Ya puede publicar equipos. Su página de empresa aparecerá en el directorio en cuanto contrate un plan que la incluya.',
        ],
        extra: slug ? tarjeta(`
          <div style="font-family:${TIPO};font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${GRIS_CLARO}">Su página pública</div>
          <div style="margin-top:6px;font-family:${TIPO};font-size:15px;font-weight:600;color:${AZUL};word-break:break-all">${SITIO}/dealer.html?d=${esc(slug)}</div>`) : '',
        accion: { texto: 'Publicar un equipo', url: `${SITIO}/publicar.html` },
      })
      : envoltura({
        titulo: 'Sobre su solicitud',
        saludo,
        responderA: BUZONES.revision,
        parrafos: [
          `Revisamos la solicitud de <b style="color:${AZUL}">${esc(empresa)}</b> y por ahora no podemos aprobarla.`,
        ],
        extra: tarjeta(`
          <div style="font-family:${TIPO};font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${GRIS_CLARO}">Motivo</div>
          <div style="margin-top:6px;font-family:${TIPO};font-size:14.5px;line-height:1.6;color:${AZUL}">${esc(motivo || 'No pudimos confirmar los datos de la empresa.')}</div>`),
        nota: 'Su cuenta sigue activa. Escríbanos a '
          + `<a href="mailto:${esc(REVISION)}" style="color:${AMBAR}">${esc(REVISION)}</a>`
          + ' con la documentación corregida y la revisamos de nuevo.',
      }),
  });
}

/* ── Ciclo de vida del anuncio ──────────────────────────── */

const fecha = (iso) => (iso
  ? new Date(iso).toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' })
  : null);
const fechaDominicana = (iso) => (iso
  ? new Date(iso).toLocaleDateString('es-DO', {
    timeZone: 'America/Santo_Domingo', day: 'numeric', month: 'long', year: 'numeric',
  })
  : null);

/* Confirmación de publicación. Lleva el enlace a la ficha porque es lo
   primero que quiere hacer quien acaba de publicar: verla y
   compartirla. */
const enviarAnuncioPublicado = ({ para, nombre, equipo, idAnuncio, vence, plan, telefonoVerificado = true }) => enviar({
  para,
  responderA: BUZONES.anuncios,
  asunto: `Su ${equipo} ya está publicado · MercaMaquinarias`,
  texto: [
    nombre ? `Hola, ${nombre}:` : 'Hola:', '',
    `Su anuncio de ${equipo} está publicado y visible en el catálogo.`, '',
    `Verlo: ${SITIO}/equipo.html?id=${idAnuncio}`,
    plan ? `Plan: ${plan}` : null,
    vence ? `Vigente hasta el ${fecha(vence)}.` : 'Se mantiene publicado mientras la membresía siga activa.',
    '',
    telefonoVerificado ? null : `Su anuncio no muestra ningún teléfono hasta que lo verifique (1 minuto): ${SITIO}/panel.html#panelContactos`,
    telefonoVerificado ? null : '',
    'Desde su panel puede pausarlo, marcarlo como vendido y ver',
    `cuánta gente lo está mirando: ${SITIO}/panel.html`, '',
    'MercaMaquinarias',
  ].filter((l) => l !== null).join('\n'),
  html: envoltura({
    titulo: 'Su equipo ya está publicado',
    saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
    parrafos: [
      'Su anuncio está visible en el catálogo y cualquiera puede encontrarlo.',
      telefonoVerificado ? null : `Su anuncio no muestra ningún teléfono hasta que lo verifique (1 minuto): <a href="${SITIO}/panel.html#panelContactos">verificar teléfono</a>.`,
    ].filter(Boolean),
    extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:18px;font-weight:700;color:${AZUL};line-height:1.3">${esc(equipo)}</div>
      ${filas([
    ['Plan', plan],
    ['Vigente hasta', vence ? fecha(vence) : 'Mientras la membresía siga activa'],
  ])}`),
    accion: { texto: 'Ver el anuncio', url: `${SITIO}/equipo.html?id=${idAnuncio}` },
    nota: `Desde <a href="${SITIO}/panel.html" style="color:${AMBAR}">su panel</a> puede pausarlo, `
      + 'marcarlo como vendido y ver cuánta gente lo está mirando.',
  }),
});

/* Avisos previos al vencimiento: 7 días, 3 días y 24 horas. Sustituyen al
   aviso único de 5 días (D-08); quien llama se encarga de mandarlos una sola
   vez por anuncio y ciclo con la tabla `recordatorios`. Van de tú para que
   casen con los asuntos fijados en D-09 (el resto de correos sigue en usted). */
const asuntoRecordatorio = (tipo, dias) => {
  if (!['7d', '3d', '1d'].includes(tipo)) {
    throw new Error(`Tipo de recordatorio desconocido: ${tipo}`);
  }
  if (tipo === '1d') return 'Tu anuncio vence mañana';
  const diasReales = Number.isInteger(dias) ? dias : Number.parseInt(tipo, 10);
  return `Tu anuncio vence en ${diasReales} días`;
};

const enviarRecordatorioVencimiento = ({ para, nombre, equipo, idAnuncio, vence, tipo, dias, plan }) => {
  const asunto = asuntoRecordatorio(tipo, dias);
  const fechaVence = fechaDominicana(vence);
  const enlace = `${SITIO}/panel.html?renovar=${encodeURIComponent(idAnuncio)}`;
  return enviar({
    para,
    responderA: BUZONES.anuncios,
    asunto: `${asunto} · MercaMaquinarias`,
    texto: [
      nombre ? `Hola, ${nombre}:` : 'Hola:', '',
      `Tu anuncio de ${equipo} vence el ${fechaVence}.`,
      plan ? `Plan: ${plan}` : null,
      '',
      'Renuévalo y sigue en el catálogo con las mismas fotos, el mismo anuncio y sus',
      'visitas acumuladas. El nuevo período se suma al final del actual:',
      enlace, '',
      'Si ya lo vendiste, márcalo como vendido en el panel y no te volvemos a escribir por este equipo.', '',
      'MercaMaquinarias',
    ].filter((l) => l !== null).join('\n'),
    html: envoltura({
      titulo: asunto,
      saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
      parrafos: ['Renuévalo y sigue en el catálogo con las mismas fotos, el mismo anuncio y sus visitas acumuladas. El nuevo período se suma al final del actual.'],
      extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:18px;font-weight:700;color:${AZUL};line-height:1.3">${esc(equipo)}</div>
      <div style="margin-top:10px;font-family:${TIPO};font-size:13px;color:${GRIS_CLARO}">Deja de publicarse el</div>
      <div style="margin-top:2px;font-family:${TIPO};font-size:20px;font-weight:800;color:${AMBAR}">${esc(fechaVence)}</div>
      ${filas([['Plan', plan]])}`),
      accion: { texto: 'Renovar anuncio', url: enlace },
      nota: 'Si ya lo vendiste, márcalo como vendido en el panel y no te volvemos a escribir por este equipo.',
    }),
  });
};

const enviarAnuncioVencido = ({ para, nombre, equipo, idAnuncio }) => enviar({
  para,
  responderA: BUZONES.anuncios,
  asunto: `Su ${equipo} dejó de publicarse · MercaMaquinarias`,
  texto: [
    nombre ? `Hola, ${nombre}:` : 'Hola:', '',
    `El anuncio de ${equipo} llegó al final de su vigencia y ya no aparece en el catálogo.`, '',
    'Sus fotos, su descripción y sus estadísticas siguen guardadas: renovarlo',
    `lo vuelve a publicar tal como estaba. ${SITIO}/panel.html`, '',
    'MercaMaquinarias',
  ].join('\n'),
  html: envoltura({
    titulo: 'Su anuncio dejó de publicarse',
    saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
    parrafos: ['Llegó al final de su vigencia y ya no aparece en el catálogo.'],
    extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:18px;font-weight:700;color:${AZUL};line-height:1.3">${esc(equipo)}</div>`),
    accion: { texto: 'Volver a publicarlo', url: `${SITIO}/panel.html` },
    nota: 'Sus fotos, su descripción y sus estadísticas siguen guardadas. Renovarlo lo publica de nuevo tal como estaba.',
  }),
});

/* Una sola carta por búsqueda, aunque en la pasada hayan entrado varios
   equipos. La tarea ya limita la lista a diez; `restantes` deja claro que
   el catálogo tiene más resultados sin convertir este aviso en un correo
   interminable. */
function enviarAlertaBusqueda({ para, nombre, resumen, anuncios, restantes = 0, enlaceCatalogo, enlaceBaja }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const rotulo = (a) => `${a.anio || 'Año no indicado'} ${a.marca_nombre || a.marca} ${a.modelo}`;
  const precio = (a) => a.precio == null
    ? 'Precio a consultar'
    : `${a.moneda === 'USD' ? 'US$' : 'RD$'}${Number(a.precio).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  const enlace = (a) => `${SITIO}/equipo.html?id=${encodeURIComponent(a.id)}`;
  const lineas = anuncios.flatMap((a) => [
    `${rotulo(a)} · ${a.provincia || 'República Dominicana'} · ${precio(a)}`,
    enlace(a),
  ]);
  const tarjetas = anuncios.map((a) => tarjeta(`
      <div style="font-family:${TIPO};font-size:17px;font-weight:700;color:${AZUL};line-height:1.3">${esc(rotulo(a))}</div>
      ${filas([['Provincia', a.provincia || 'República Dominicana'], ['Precio', precio(a)]])}
      <a href="${esc(enlace(a))}" style="font-family:${TIPO};font-size:14px;font-weight:700;color:${AMBAR}">Ver el equipo</a>`)).join('');
  const masTexto = restantes > 0 ? `Y ${restantes} más: ${enlaceCatalogo}` : null;

  return enviar({
    para,
    responderA: BUZONES.soporte,
    // No se añade List-Unsubscribe-Post: el enlace abre una página que pide
    // confirmar por POST; no es un punto de baja de un solo clic.
    cabeceras: { 'List-Unsubscribe': `<${enlaceBaja}>` },
    asunto: `Nuevo equipo para su búsqueda: ${resumen}`,
    texto: [
      saludo, '', `Encontramos ${anuncios.length + restantes} equipo(s) nuevo(s) para su búsqueda: ${resumen}.`, '',
      ...lineas, masTexto, '', `Dejar de recibir esta alerta: ${enlaceBaja}`,
      `Puede gestionar sus alertas desde el panel: ${SITIO}/panel.html`, '', 'MercaMaquinarias',
    ].filter((l) => l !== null).join('\n'),
    html: envoltura({
      titulo: 'Nuevos equipos para su búsqueda',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [`Encontramos equipos nuevos para <b style="color:${AZUL}">${esc(resumen)}</b>.`],
      extra: tarjetas + (restantes > 0
        ? `<p style="font-family:${TIPO};font-size:14px;color:${GRIS}">Y ${restantes} más. <a href="${esc(enlaceCatalogo)}" style="color:${AMBAR}">Ver todos los resultados</a>.</p>`
        : ''),
      nota: `<a href="${esc(enlaceBaja)}" style="color:${AMBAR}">Dejar de recibir esta alerta</a> · Puede gestionar sus alertas desde <a href="${SITIO}/panel.html" style="color:${AMBAR}">el panel</a>.`,
    }),
  });
}

/* Comprobante del cobro. No sustituye a la factura fiscal; sirve para
   que el anunciante tenga por escrito qué contrató y por cuánto.

   Va con copia a facturación, como mensaje aparte: cada cobro tiene que
   quedar registrado en el buzón del área aunque el correo del cliente
   rebote. */
const enviarComprobante = ({ para, nombre, plan, subtotal, itbis, total, referencia, fin }) => {
  const dinero = (n) => `RD$${Number(n).toLocaleString('en-US')}`;

  avisarInternamente({
    buzon: 'facturacion',
    asunto: `Cobro ${referencia} · ${plan} · ${dinero(total)}`,
    texto: [
      'Pago confirmado.',
      '',
      `Cliente:    ${nombre || '(sin nombre)'} <${para}>`,
      `Plan:       ${plan}`,
      `Subtotal:   ${dinero(subtotal)}`,
      `ITBIS 18%:  ${dinero(itbis)}`,
      `Total:      ${dinero(total)}`,
      `Referencia: ${referencia}`,
      fin ? `Vigente hasta el ${fecha(fin)}.` : null,
    ].filter((l) => l !== null).join('\n'),
    html: envoltura({
      titulo: 'Pago confirmado',
      responderA: BUZONES.facturacion,
      parrafos: [`<b style="color:${AZUL}">${esc(nombre || para)}</b> contrató el plan ${esc(plan)}.`],
      extra: tarjeta(filas([
        ['Cliente', nombre],
        ['Correo', para],
        ['Plan', plan],
        ['Subtotal', dinero(subtotal)],
        ['ITBIS 18%', dinero(itbis)],
        ['Total', dinero(total)],
        ['Referencia', referencia],
        ['Vigente hasta', fin ? fecha(fin) : null],
      ])),
    }),
  });

  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: `Comprobante de su plan ${plan} · MercaMaquinarias`,
    texto: [
      nombre ? `Hola, ${nombre}:` : 'Hola:', '',
      `Confirmamos la contratación del plan ${plan}.`, '',
      `Subtotal:   ${dinero(subtotal)}`,
      `ITBIS 18%:  ${dinero(itbis)}`,
      `Total:      ${dinero(total)}`,
      `Referencia: ${referencia}`,
      fin ? `Vigente hasta el ${fecha(fin)}.` : null,
      '',
      `Su historial de pagos está en ${SITIO}/panel.html`, '',
      'MercaMaquinarias',
    ].filter((l) => l !== null).join('\n'),
    html: envoltura({
      titulo: 'Comprobante de su plan',
      saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
      responderA: BUZONES.facturacion,
      parrafos: [`Confirmamos la contratación del plan <b style="color:${AZUL}">${esc(plan)}</b>.`],
    extra: tarjeta(`
      ${filas([
    ['Subtotal', `RD$${Number(subtotal).toLocaleString('en-US')}`],
    ['ITBIS 18%', `RD$${Number(itbis).toLocaleString('en-US')}`],
  ])}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;padding-top:12px;border-top:2px solid ${AZUL}">
        <tr>
          <td style="font-family:${TIPO};font-size:15px;font-weight:700;color:${AZUL}">Total</td>
          <td align="right" style="font-family:${TIPO};font-size:21px;font-weight:800;color:${AZUL}">RD$${Number(total).toLocaleString('en-US')}</td>
        </tr>
      </table>
      ${filas([
    ['Referencia', referencia],
    ['Vigente hasta', fin ? fecha(fin) : null],
  ])}`),
      accion: { texto: 'Ver mi historial de pagos', url: `${SITIO}/panel.html` },
      nota: 'Este comprobante confirma lo contratado y su importe. No sustituye a la factura fiscal.',
    }),
  });
};

/* ── Cobro por transferencia ────────────────────────────── */

/* Los datos para transferir, al comprador.
 *
 * NO es un comprobante fiscal y lo dice dos veces: quien paga por
 * transferencia suele reenviar a su contable lo primero que le llega,
 * y un correo con importe e ITBIS que parezca una factura acaba
 * declarado como si lo fuera. El comprobante con NCF sale solo cuando
 * el personal confirma el ingreso en el banco.
 *
 * Sin teléfono: el comprobante de la transferencia se manda
 * respondiendo a este correo o a facturación. Soporte solo por correo y
 * por el asistente. */
function enviarDatosTransferencia({ para, nombre, referencia, total, concepto, datos }) {
  const dinero = (n) => `RD$${Number(n).toLocaleString('en-US')}`;
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const TIPOS_CUENTA = { corriente: 'Corriente', ahorros: 'Ahorros' };
  const cuenta = [
    ['Banco', datos.banco],
    ['Titular', datos.titular],
    ['RNC del titular', datos.rnc],
    ['Tipo de cuenta', TIPOS_CUENTA[datos.tipoCuenta] || datos.tipoCuenta],
    ['Número de cuenta', datos.cuenta],
    ['Moneda', 'Pesos dominicanos (DOP)'],
  ];
  const AVISO_FISCAL = 'Este correo no es un comprobante fiscal. Su comprobante se lo enviamos '
    + 'cuando confirmemos el ingreso en nuestra cuenta.';

  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: `Datos para transferir · ${referencia} · ${dinero(total)} · MercaMaquinarias`,
    texto: [
      saludo, '',
      `Recibimos su pedido: ${concepto}.`,
      'Para completarlo, transfiera el importe a esta cuenta:', '',
      ...cuenta.map(([k, v]) => `${`${k}:`.padEnd(18)}${v}`),
      '',
      `Importe:          ${dinero(total)} (ITBIS incluido)`,
      `Referencia:       ${referencia}`,
      '',
      'Escriba la referencia en el concepto o la descripción de la transferencia:',
      'así identificamos su pago sin demora.', '',
      'Cuando la haga, envíenos el comprobante de la transferencia respondiendo a este',
      `correo o escribiendo a ${BUZONES.facturacion}.`, '',
      'Su membresía empieza a contar desde que confirmemos el ingreso, no desde hoy.', '',
      AVISO_FISCAL, '',
      'MercaMaquinarias',
    ].join('\n'),
    html: envoltura({
      titulo: 'Datos para transferir',
      saludo,
      responderA: BUZONES.facturacion,
      parrafos: [
        `Recibimos su pedido: <b style="color:${AZUL}">${esc(concepto)}</b>.`,
        'Para completarlo, transfiera el importe a esta cuenta:',
      ],
      extra: `${tarjeta(filas(cuenta))}${tarjeta(`
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td style="font-family:${TIPO};font-size:15px;font-weight:700;color:${AZUL}">Importe (ITBIS incluido)</td>
            <td align="right" style="font-family:${TIPO};font-size:21px;font-weight:800;color:${AZUL}">${esc(dinero(total))}</td>
          </tr>
        </table>
        <div style="margin-top:14px;font-family:${TIPO};font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${GRIS_CLARO}">Referencia · escríbala en el concepto de la transferencia</div>
        <div style="margin-top:6px;font-family:${TIPO};font-size:24px;font-weight:800;letter-spacing:.04em;color:${AZUL}">${esc(referencia)}</div>`)}
        <p style="margin:0 0 12px;font-family:${TIPO};font-size:14.5px;line-height:1.65;color:${GRIS}">Cuando la haga, envíenos el comprobante de la transferencia respondiendo a este correo o escribiendo a <a href="mailto:${esc(BUZONES.facturacion)}" style="color:${AZUL}">${esc(BUZONES.facturacion)}</a>.</p>
        <p style="margin:0 0 12px;font-family:${TIPO};font-size:14.5px;line-height:1.65;color:${GRIS}">Su membresía empieza a contar desde que confirmemos el ingreso, no desde hoy.</p>`,
      nota: esc(AVISO_FISCAL),
    }),
  });
}

/* La transferencia anulada, al comprador, con el motivo. No hubo
   capacidad ni comprobante; si llegó a transferir, la devolución se hace en
   el banco y se coordina por correo con facturación. */
/* Un comprador escribe al anunciante desde la ficha (2026-12). Sale de
   nuestro buzón, con «responder a» el comprador: el anunciante contesta
   directo y su propia dirección nunca se enseña en el sitio. */
function enviarMensajeAnunciante({ para, nombreDueno, anuncio, de, mensaje }) {
  const saludo = nombreDueno ? `Hola, ${nombreDueno}:` : 'Hola:';
  const url = `${SITIO}/equipo.html?id=${encodeURIComponent(anuncio.id)}`;
  const contacto = [de.nombre, de.correo, de.telefono].filter(Boolean).join(' · ');
  return enviar({
    para,
    responderA: de.correo,
    asunto: `Mensaje sobre ${anuncio.titulo} (#${anuncio.codigo}) · MercaMaquinarias`,
    texto: [
      saludo, '',
      `Un comprador le escribió sobre su anuncio ${anuncio.titulo} (#${anuncio.codigo}):`, '',
      mensaje, '',
      `De: ${contacto}`,
      'Responda a este correo para contestarle directamente.', '',
      `Anuncio: ${url}`, '',
      'Recuerde: no pida ni dé adelantos sin ver el equipo y sus documentos.',
      'MercaMaquinarias',
    ].join('\n'),
    html: envoltura({
      titulo: 'Un comprador le escribió',
      saludo,
      responderA: de.correo,
      parrafos: [
        `Un comprador le escribió sobre su anuncio <b style="color:${AZUL}">${esc(anuncio.titulo)}</b> (#${esc(anuncio.codigo)}).`,
        'Responda a este correo para contestarle directamente.',
      ],
      extra: tarjeta(`
        <div style="font-family:${TIPO};font-size:14.5px;line-height:1.6;color:${AZUL};white-space:pre-wrap">${esc(mensaje)}</div>
        <div style="margin-top:12px;font-family:${TIPO};font-size:12.5px;color:${GRIS_CLARO}">${esc(contacto)}</div>`),
      nota: 'No pida ni dé adelantos sin ver el equipo y sus documentos.',
      accion: { texto: 'Ver el anuncio', url },
    }),
  });
}

function enviarTransferenciaAnulada({ para, nombre, referencia, motivo }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: `Pago por transferencia anulado · ${referencia} · MercaMaquinarias`,
    texto: [
      saludo, '',
      `Anulamos el pago por transferencia con la referencia ${referencia}.`, '',
      `Motivo: ${motivo}`, '',
      'No se activó nada de lo pedido ni se emitió comprobante fiscal por este pago.',
      'Si ya había transferido el importe, escríbanos respondiendo a este correo o a',
      `${BUZONES.facturacion} y coordinamos la devolución.`, '',
      'MercaMaquinarias',
    ].join('\n'),
    html: envoltura({
      titulo: 'Pago por transferencia anulado',
      saludo,
      responderA: BUZONES.facturacion,
      parrafos: [
        `Anulamos el pago por transferencia con la referencia <b style="color:${AZUL}">${esc(referencia)}</b>.`,
        'No se activó nada de lo pedido ni se emitió comprobante fiscal por este pago.',
      ],
      extra: tarjeta(`
        <div style="font-family:${TIPO};font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${GRIS_CLARO}">Motivo</div>
        <div style="margin-top:6px;font-family:${TIPO};font-size:14.5px;line-height:1.6;color:${AZUL}">${esc(motivo)}</div>`),
      nota: 'Si ya había transferido el importe, escríbanos respondiendo a este correo o a '
        + `<a href="mailto:${esc(BUZONES.facturacion)}" style="color:${AMBAR}">${esc(BUZONES.facturacion)}</a>`
        + ' y coordinamos la devolución.',
    }),
  });
}

/* Aviso al vendedor de que alguien pidió su contacto. Es la señal de
   que el anuncio está funcionando, y la razón principal por la que
   alguien renueva. */
const enviarContactoRecibido = ({ para, nombre, equipo, idAnuncio, via }) => enviar({
  para,
  responderA: BUZONES.anuncios,
  asunto: `Alguien pidió su contacto por el ${equipo} · MercaMaquinarias`,
  texto: [
    nombre ? `Hola, ${nombre}:` : 'Hola:', '',
    `Una persona interesada pidió su ${via === 'whatsapp' ? 'WhatsApp' : 'teléfono'}`,
    `desde el anuncio de ${equipo}.`, '',
    'No tenemos sus datos: el contacto ocurre directamente entre ustedes.',
    'Le avisamos para que esté pendiente de la llamada o del mensaje.', '',
    `Ver el anuncio y sus estadísticas: ${SITIO}/panel.html`, '',
    'MercaMaquinarias',
  ].join('\n'),
  html: envoltura({
    titulo: 'Alguien pidió su contacto',
    saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
    parrafos: [
      `Una persona interesada pidió su <b style="color:${AZUL}">${via === 'whatsapp' ? 'WhatsApp' : 'teléfono'}</b> desde este anuncio.`,
    ],
    extra: tarjeta(`
      <div style="font-family:${TIPO};font-size:18px;font-weight:700;color:${AZUL};line-height:1.3">${esc(equipo)}</div>`),
    accion: { texto: 'Ver sus estadísticas', url: `${SITIO}/panel.html` },
    nota: 'No tenemos los datos de esa persona: el contacto ocurre directamente entre ustedes. '
      + 'Le avisamos para que esté pendiente de la llamada o del mensaje.',
  }),
});

/* Bienvenida, tras confirmar el correo. Orienta sobre el primer paso
   en vez de limitarse a celebrar el registro. */
const enviarBienvenida = ({ para, nombre, esDealer }) => enviar({
  para,
  responderA: BUZONES.general,
  asunto: 'Su cuenta de MercaMaquinarias está lista',
  texto: [
    nombre ? `Hola, ${nombre}:` : 'Hola:', '',
    'Su correo quedó confirmado y ya puede usar su cuenta.', '',
    esDealer
      ? [
        'Como pidió una cuenta de empresa, revisaremos los datos que nos dio',
        'y le escribiremos con el resultado, normalmente en menos de 24 horas',
        'hábiles. Mientras tanto puede ir preparando sus equipos.',
      ].join('\n')
      : [
        'Para publicar un equipo necesita sus fotos, el año, las horas de uso',
        'y el precio. El asistente le guía paso a paso y toma unos minutos.',
      ].join('\n'),
    '',
    `Publicar un equipo: ${SITIO}/publicar.html`,
    `Su panel:           ${SITIO}/panel.html`, '',
    'MercaMaquinarias',
  ].join('\n'),
  html: envoltura({
    titulo: 'Su cuenta está lista',
    saludo: nombre ? `Hola, ${nombre}:` : 'Hola:',
    parrafos: [
      'Su correo quedó confirmado y ya puede usar su cuenta.',
      esDealer
        ? 'Como pidió una cuenta de empresa, revisaremos los datos que nos dio y le escribiremos con el resultado, normalmente en menos de 24 horas hábiles. Mientras tanto puede ir preparando sus equipos.'
        : 'Para publicar un equipo necesita sus fotos, el año, las horas de uso y el precio. El asistente le guía paso a paso y toma unos minutos.',
    ],
    accion: { texto: 'Publicar un equipo', url: `${SITIO}/publicar.html` },
    nota: `Su panel está en <a href="${SITIO}/panel.html" style="color:${AMBAR}">${SITIO}/panel.html</a>. `
      + 'Ahí verá sus anuncios, cuánta gente los mira y cuántos piden su contacto.',
  }),
});

/* ── Renovación automática con tarjeta (06-08) ────────────
   Tres correos al propietario de la cuenta, nunca a un contador. De tú,
   como los avisos de 7/3/1 días que sustituyen. Solo marca y últimos
   cuatro dígitos de la tarjeta: jamás el token. El soporte es el correo y
   el asistente del sitio; no hay teléfono. */
const dineroRD = (n) => `RD$${Number(n).toLocaleString('en-US')}`;
const enlacePanel = (idAnuncio) => (idAnuncio
  ? `${SITIO}/panel.html?renovar=${encodeURIComponent(idAnuncio)}`
  : `${SITIO}/panel.html`);
const nombreDeTarjeta = (marca, ultimos4) => [marca, ultimos4 ? `terminada en ${ultimos4}` : null].filter(Boolean).join(' ') || 'tu tarjeta';

/* Siete días antes: el importe, la tarjeta, cuándo se intentará el cobro y
   cómo apagarlo. Con `noSeRenovara` (la tarjeta ya no sirve o el plan ya no
   se ofrece) dice lo contrario, para que nadie confíe en una renovación
   que no va a ocurrir. `total` en 0 (promoción) se dice sin costo. */
function enviarRenovacionProxima({ para, nombre, concepto, total, fecha: cuando, marca, ultimos4, noSeRenovara = false, idAnuncio = null }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const tarjetaTxt = nombreDeTarjeta(marca, ultimos4);
  const importe = Number(total) > 0 ? `${dineroRD(total)} (ITBIS incluido)` : 'sin costo';
  const enlace = enlacePanel(idAnuncio);
  const asunto = noSeRenovara
    ? 'Tu renovación automática no se podrá cobrar'
    : 'Tu renovación automática se cobrará pronto';
  const parrafo = noSeRenovara
    ? `Tu suscripción (${concepto}) vence pronto y con ${tarjetaTxt} NO podremos renovarlo solo. Renuévalo tú desde el panel para no perder la publicación.`
    : `El ${fecha(cuando)} intentaremos renovar tu suscripción (${concepto}) con ${tarjetaTxt}, por ${importe}.`;
  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: `${asunto} · MercaMaquinarias`,
    texto: [
      saludo, '',
      parrafo,
      noSeRenovara ? null : 'Si no quieres que se renueve solo, apágalo en tu panel antes de esa fecha, o cambia de tarjeta.',
      noSeRenovara ? null : 'Si la tarjeta es rechazada, te avisaremos y podrás renovar a mano.',
      '',
      `Tu panel: ${enlace}`, '',
      `Escríbenos a ${BUZONES.facturacion} o usa el asistente del sitio si necesitas ayuda.`, '',
      'MercaMaquinarias',
    ].filter((l) => l !== null).join('\n'),
    html: envoltura({
      titulo: asunto,
      saludo,
      responderA: BUZONES.facturacion,
      parrafos: [esc(parrafo)],
      extra: tarjeta(filas([
        ['Renovación', concepto],
        ['Importe', importe],
        ['Tarjeta', tarjetaTxt],
        [noSeRenovara ? 'Vence' : 'Primer intento', fecha(cuando)],
      ])),
      accion: { texto: noSeRenovara ? 'Renovar ahora' : 'Ver o apagar la renovación', url: enlace },
      nota: `Si necesitas ayuda escríbenos a <a href="mailto:${esc(BUZONES.facturacion)}" style="color:${AMBAR}">${esc(BUZONES.facturacion)}</a> o usa el asistente del sitio.`,
    }),
  });
}

/* Cada rechazo: el motivo del banco, el intento, cuántos quedan y cómo
   renovar a mano. En el último dice que no se reintentará. */
function enviarRenovacionRechazada({ para, nombre, concepto, motivo, intento, quedan, fin, idAnuncio = null }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const enlace = enlacePanel(idAnuncio);
  const ultimo = !(quedan > 0);
  const linea = ultimo
    ? `No pudimos renovar tu suscripción (${concepto}) y no lo intentaremos de nuevo. Vence el ${fecha(fin)}: renuévalo a mano desde el panel para seguir publicado.`
    : `No pudimos renovar tu suscripción (${concepto}): intento ${intento} de 3. Volveremos a intentarlo mañana; te quedan ${quedan} ${quedan === 1 ? 'intento' : 'intentos'} antes del ${fecha(fin)}. También puedes renovarlo a mano o cambiar de tarjeta desde el panel.`;
  const asunto = ultimo ? 'No pudimos renovar tu publicación' : 'Tu renovación automática fue rechazada';
  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: `${asunto} · MercaMaquinarias`,
    texto: [
      saludo, '',
      linea, '',
      `Motivo del banco: ${motivo || 'el banco no dio un motivo'}`, '',
      'No se te cobró nada por este intento y no se emitió comprobante.',
      `Renovar a mano: ${enlace}`, '',
      `Escríbenos a ${BUZONES.facturacion} o usa el asistente del sitio si necesitas ayuda.`, '',
      'MercaMaquinarias',
    ].join('\n'),
    html: envoltura({
      titulo: asunto,
      saludo,
      responderA: BUZONES.facturacion,
      parrafos: [esc(linea), 'No se te cobró nada por este intento y no se emitió comprobante.'],
      extra: tarjeta(filas([
        ['Renovación', concepto],
        ['Motivo del banco', motivo || 'el banco no dio un motivo'],
        ['Intento', `${intento} de 3`],
        ['Vence', fecha(fin)],
      ])),
      accion: { texto: 'Renovar a mano', url: enlace },
      nota: `Si necesitas ayuda escríbenos a <a href="mailto:${esc(BUZONES.facturacion)}" style="color:${AMBAR}">${esc(BUZONES.facturacion)}</a> o usa el asistente del sitio.`,
    }),
  });
}

/* La tarjeta guardada vence este mes (o ya venció): sin una vigente la
   renovación automática dejará de cobrarse. */
function enviarTarjetaPorVencer({ para, nombre, marca, ultimos4, venceMes, venceAnio }) {
  const saludo = nombre ? `Hola, ${nombre}:` : 'Hola:';
  const tarjetaTxt = nombreDeTarjeta(marca, ultimos4);
  const vence = `${String(venceMes).padStart(2, '0')}/${venceAnio}`;
  const enlace = `${SITIO}/panel.html`;
  const linea = `${tarjetaTxt.charAt(0).toUpperCase()}${tarjetaTxt.slice(1)} vence en ${vence}. Agrega una tarjeta vigente en tu panel para que tu renovación automática siga funcionando.`;
  return enviar({
    para,
    responderA: BUZONES.facturacion,
    asunto: 'Tu tarjeta guardada está por vencer · MercaMaquinarias',
    texto: [
      saludo, '',
      linea, '',
      `Tu panel: ${enlace}`, '',
      `Escríbenos a ${BUZONES.facturacion} o usa el asistente del sitio si necesitas ayuda.`, '',
      'MercaMaquinarias',
    ].join('\n'),
    html: envoltura({
      titulo: 'Tu tarjeta guardada está por vencer',
      saludo,
      responderA: BUZONES.facturacion,
      parrafos: [esc(linea)],
      extra: tarjeta(filas([['Tarjeta', tarjetaTxt], ['Vence', vence]])),
      accion: { texto: 'Cambiar de tarjeta', url: enlace },
      nota: `Si necesitas ayuda escríbenos a <a href="mailto:${esc(BUZONES.facturacion)}" style="color:${AMBAR}">${esc(BUZONES.facturacion)}</a> o usa el asistente del sitio.`,
    }),
  });
}

/* ── Cuenta: cambio de correo y recuperación (fase 10.1) ─────── */

/* Fecha y hora en la hora del país. Un servidor en UTC diría «a partir
   del martes 03:00» a quien lo espera desde el lunes por la noche. */
const fechaHoraDO = (iso) => new Date(iso).toLocaleString('es-DO', {
  timeZone: 'America/Santo_Domingo', day: 'numeric', month: 'long', year: 'numeric',
  hour: 'numeric', minute: '2-digit',
});

/* j***@dominio.com: lo bastante para que el titular reconozca el correo
   y no lo bastante para que el aviso regale la dirección completa. */
function enmascararCorreo(correo) {
  const [local, dominio] = String(correo || '').split('@');
  if (!dominio) return '***';
  return `${local.slice(0, 1)}***@${dominio}`;
}

const saludoDe = (nombre) => (nombre ? `Hola, ${nombre}:` : 'Hola:');
const enlaceSoporte = `<a href="mailto:${esc(SOPORTE)}" style="color:${AMBAR}">${esc(SOPORTE)}</a>`;

/* Al correo ANTERIOR: es quien puede decir «no fui yo». Con enlace cuando
   el cambio lo hizo el titular desde el panel; sin él cuando lo aprobó el
   personal tras una recuperación (el correo antiguo es justo el perdido). */
function enviarAvisoCambioCorreo({ para, nombre, nuevo, enlaceRevertir }) {
  const saludo = saludoDe(nombre);
  const masc = enmascararCorreo(nuevo);
  const p1 = `El correo de su cuenta de MercaMaquinarias cambió a ${masc}.`;
  const p2 = enlaceRevertir
    ? 'Si fue usted, no hay nada que hacer. Si no fue usted, use el enlace de abajo: devuelve la cuenta a este correo, cierra todas las sesiones y anula la contraseña actual. El enlace vale 7 días.'
    : `Si no reconoce este cambio, escriba de inmediato a ${SOPORTE}.`;
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'El correo de su cuenta de MercaMaquinarias cambió',
    texto: [saludo, '', p1, '', p2, ...(enlaceRevertir ? ['', `No fui yo: ${enlaceRevertir}`] : []), '',
      'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'El correo de su cuenta cambió',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      accion: enlaceRevertir ? { texto: 'No fui yo', url: enlaceRevertir } : undefined,
      nota: `Si necesita ayuda escríbanos a ${enlaceSoporte}.`,
    }),
  });
}

/* Al correo NUEVO: confirmación. */
function enviarCorreoCambiado({ para, nombre }) {
  const saludo = saludoDe(nombre);
  const p1 = 'Este es ahora el correo de su cuenta de MercaMaquinarias. Desde hoy use esta dirección para iniciar sesión y recibirá aquí los avisos de su cuenta.';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'Su correo de MercaMaquinarias se actualizó',
    texto: [saludo, '', p1, '', `Si necesita ayuda escriba a ${SOPORTE}.`, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Su correo se actualizó',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1)],
      nota: `Si necesita ayuda escríbanos a ${enlaceSoporte}.`,
    }),
  });
}

/* Al correo de CONTACTO: acuse de la solicitud. Nunca por teléfono. */
function enviarRecuperacionRecibida({ para, nombre, referencia, desde }) {
  const saludo = saludoDe(nombre);
  const cuando = fechaHoraDO(desde);
  const p1 = `Recibimos su solicitud para recuperar su cuenta. Su referencia es ${referencia}.`;
  const p2 = `Por seguridad no se resuelve antes del ${cuando}. Si necesitamos más datos para comprobar que la cuenta es suya, se los pediremos por este mismo correo, nunca por teléfono.`;
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: `Recibimos su solicitud ${referencia} · MercaMaquinarias`,
    texto: [saludo, '', p1, '', p2, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Recibimos su solicitud',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      extra: tarjeta(filas([['Referencia', referencia], ['Se resuelve desde', cuando]])),
      nota: `Puede escribirnos respondiendo a este correo o a ${enlaceSoporte}.`,
    }),
  });
}

/* Al correo de la CUENTA: si el titular existe, es quien puede frenarlo
   con solo entrar. */
function enviarAvisoRecuperacionAlTitular({ para, nombre, contactoEnmascarado, desde }) {
  const saludo = saludoDe(nombre);
  const cuando = fechaHoraDO(desde);
  const p1 = `Alguien pidió pasar su cuenta de MercaMaquinarias a otro correo (${contactoEnmascarado}). No se resuelve antes del ${cuando}.`;
  const p2 = 'Si fue usted, no haga nada. Si no fue usted, entre a su cuenta: la solicitud se anula sola. Le recomendamos cambiar también su contraseña.';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'Alguien pidió cambiar el correo de su cuenta · MercaMaquinarias',
    texto: [saludo, '', p1, '', p2, '', `${SITIO}/cuenta.html`, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Piden cambiar el correo de su cuenta',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      accion: { texto: 'Entrar a mi cuenta', url: `${SITIO}/cuenta.html` },
      nota: `Si necesita ayuda escríbanos a ${enlaceSoporte}.`,
    }),
  });
}

/* Al buzón de soporte: hay una solicitud que revisar en la consola. */
function avisarRecuperacionInterna(s) {
  const cuando = fechaHoraDO(s.resolver_desde);
  const texto = [
    `Nueva solicitud de recuperación de cuenta ${s.referencia}.`, '',
    '── Datos ──',
    `Correo de la cuenta: ${s.correo_cuenta}${s.usuario_id ? '' : ' (no existe cuenta con ese correo)'}`,
    `Correo de contacto: ${s.correo_contacto}`,
    `Nombre: ${s.nombre}`,
    s.telefono ? `Teléfono: ${s.telefono}` : null,
    s.rnc ? `RNC: ${s.rnc}` : null, '',
    '── Lo que puede probar ──',
    s.detalle, '',
    `Revísela en /admin.html a partir de ${cuando}.`,
  ].filter((l) => l !== null).join('\n');
  return avisarInternamente({
    buzon: 'soporte',
    asunto: `Recuperación de cuenta · ${s.referencia}`,
    texto,
    html: envoltura({
      titulo: 'Solicitud de recuperación de cuenta',
      responderA: BUZONES.soporte,
      parrafos: [`<b style="color:${AZUL}">${esc(s.nombre)}</b> pide pasar la cuenta ${esc(s.correo_cuenta)} a ${esc(s.correo_contacto)}.`,
        `Revísela en /admin.html a partir de ${esc(cuando)}.`],
      extra: tarjeta(filas([['Referencia', s.referencia], ['Teléfono', s.telefono], ['RNC', s.rnc]]))
        + `<p style="margin:0;font-family:${TIPO};font-size:14px;line-height:1.6;color:${GRIS};white-space:pre-wrap">${esc(s.detalle)}</p>`,
    }),
  });
}

/* Al correo NUEVO tras aprobar: la cuenta ya está aquí, falta la contraseña. */
function enviarRecuperacionAprobada({ para, nombre }) {
  const saludo = saludoDe(nombre);
  const enlace = `${SITIO}/cuenta.html`;
  const p1 = 'Su cuenta de MercaMaquinarias ya está en este correo.';
  const p2 = 'Para entrar, abra la página de su cuenta, pulse «Olvidé mi contraseña», escriba este correo y cree una contraseña nueva.';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: 'Su cuenta ya está en este correo · MercaMaquinarias',
    texto: [saludo, '', p1, '', p2, '', enlace, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'Su cuenta está recuperada',
      saludo,
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      accion: { texto: 'Ir a mi cuenta', url: enlace },
      nota: `Si necesita ayuda escríbanos a ${enlaceSoporte}.`,
    }),
  });
}

/* Genérico a propósito: no dice qué dato falló ni si la cuenta existe. */
function enviarRecuperacionRechazada({ para, referencia }) {
  const p1 = `No pudimos comprobar que la cuenta de su solicitud ${referencia} sea suya.`;
  const p2 = 'Si quiere que la revisemos de nuevo, responda a este correo con más datos: qué anuncios tiene publicados, la referencia de un pago o el NCF de un comprobante, y desde cuándo tiene la cuenta.';
  return enviar({
    para,
    responderA: BUZONES.soporte,
    asunto: `Sobre su solicitud ${referencia} · MercaMaquinarias`,
    texto: ['Hola:', '', p1, '', p2, '', 'MercaMaquinarias'].join('\n'),
    html: envoltura({
      titulo: 'No pudimos completar su solicitud',
      saludo: 'Hola:',
      responderA: BUZONES.soporte,
      parrafos: [esc(p1), esc(p2)],
      nota: `También puede escribirnos a ${enlaceSoporte}.`,
    }),
  });
}

module.exports = {
  plantillaCodigo, enmascararCorreo, enviarAvisoCambioCorreo, enviarCorreoCambiado,
  enviarRecuperacionRecibida, enviarAvisoRecuperacionAlTitular, avisarRecuperacionInterna,
  enviarRecuperacionAprobada, enviarRecuperacionRechazada,
  enviarRenovacionProxima, enviarRenovacionRechazada, enviarTarjetaPorVencer,
  enviar, enviarCodigo, enviarAvisoCambioClave, enviarAvisoCuentaEliminada,
  enviarSolicitudDealer, enviarResolucionDealer, enviarSolicitudServicio,
  enviarAnuncioPublicado, asuntoRecordatorio, enviarRecordatorioVencimiento, enviarAnuncioVencido,
  enviarAlertaBusqueda,
  enviarComprobante, enviarContactoRecibido, enviarBienvenida,
  enviarDatosTransferencia, enviarTransferenciaAnulada, enviarMensajeAnunciante,
  avisarInternamente,
  // Verificación de teléfonos: el SMS va apagado tras MERCA_SMS.
  enviarCodigoContacto, textoSmsContacto, enviarSms, smsActivo, BANDEJA_SMS,
  // Fase 10.2: SMS de la cuenta, máscara del número y tope diario.
  textoSmsCuenta, enmascararNumero, topeSmsDia,
  enviarAvisoTelefonoLiberado, enviarAvisoTelefonoCambiado, enviarAvisoAccesoSms, avisarTopeSms,
  BANDEJA, SITIO, BUZONES, EMPRESA, avisarInternamente,
  // Nombres sueltos que ya usaba otro código. BUZONES es lo que hay que
  // usar a partir de ahora.
  REVISION, RESPUESTAS, SOPORTE,
};
