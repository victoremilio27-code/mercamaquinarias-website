---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: executing
stopped_at: "10.2 en producción (PR #51). Siguiente: replanificar la 12 con R-01..R-05."
last_updated: "2026-10-01T18:10:00.000Z"
last_activity: "2026-09-29 — 05.2-05: asistente de publicar con paso del plan, borrador en el servidor, pago y espera de la transferencia; auditar y check en verde en local con Chrome. Antes, 05.2-03: POST /api/borradores/:id/pago con el importe del servidor, activación solo por confirmarPago (al instante, transferencia desde la consola o importe cero), correo «ya está publicado» una sola vez, PUBLICACION_HUERFANA; npm run publicacion:probar en verde con las secciones 9-12 (rama claude/fase-05.2-publicar-equipo)."
progress:
  total_phases: 16
  completed_phases: 10
  total_plans: 45
  completed_plans: 49
  percent: 50
---

# Project State

## Para retomar (actualizado 2026-12-21) — EMPIEZA AQUÍ

**PENDIENTE PARA EL DÍA DEL LANZAMIENTO (Victor, 2026-12-21):** la oferta «Estándar gratis» venció el
2026-11-30 y producción cobra el Estándar a precio normal. Victor la quiere **desde el día del lanzamiento
hasta un mes después**, y dijo que se cambia «cuando vaya a lanzar»: no tocarla antes. Ese día: migración
nueva al final de `MIGRACIONES` con `UPDATE planes SET promo_hasta = '<lanzamiento + 1 mes>' WHERE nivel =
'estandar' AND precio_promocional IS NOT NULL` (en producción `precio_promocional` sigue en 0), con la prueba
del precio escrita antes. Los anuncios del mes 1 giran en torno a esa oferta (`PLAN-PUBLICIDAD.md` §3).

**2026-12-21 (rama `claude/quirky-brahmagupta-rpi3bd`):** microinteracciones pedidas por Victor a partir de
un reel (las 8 primeras de 10). Todo en `assets/microinteracciones.js` y la sección final de `styles.css`:
interruptores (`role="switch"`) en filtros y renovación automática, borrar alerta manteniendo pulsado
(sin `confirm()`), imán en «Publicar equipo» y el botón del héroe, píldora en las pestañas de cuenta,
esqueletos en catálogo y recientes, el botón de video que se vuelve barra, menús que crecen desde su botón
y buscador desplegable en la cabecera (Ctrl/⌘K; no en portada, catálogo ni móvil). La reducción a 720p y
el «mantener» con el dedo conviene mirarlos en un teléfono de verdad.

**2026-12-04 (rama `claude/fervent-gates-g2bm9w`):** Victor vio cómo factura tuboleta.com.do (se paga
sin datos fiscales y la factura con RNC se pide después) y quiere lo mismo. Hecho: retoques legales.
Contratación 2.4 (§2.2-2.4: recibo + e-CF; la factura de crédito fiscal se pide a `facturacion@` después
de pagar, mejor en 48 h; si ya salió la de consumo, E34 + E31 dentro del mismo mes) y Privacidad 2.3 (la
DGII como destinataria de los e-CF). **Pendiente de su luz verde:** formulario «Solicitar factura con
crédito fiscal» (pantalla de pago, correo del recibo y panel; dealer con RNC aprobado, relleno) y bandeja
«e-CF por emitir» en la consola (pegar el e-NCF y el PDF, que se envía al cliente). Lleva migración.
El plazo de 48 h / mismo mes es propuesta de Claude: **confirmarlo con el contador**. Cuando exista el
formulario, §2.3 añade «o desde su panel» (sube otra versión).

**Desde el 2026-12-01 Codex no se usa: solo trabaja Claude** (ver `CLAUDE.md`). Todo lo de abajo sobre
tandas, `@codex`, parches y `tools/codex.js` es historia: el recolector, `AGENTS.md`, `CICLO.md`,
`VIERNES.md` y `.planning/parches/` se borraron. La rutina horaria `trig_01LFZXbkzYZKDeh7unVLFPff`
sigue pausada y ya no tiene sentido (era el ciclo con Codex): Victor decide si se borra.

**Hecho el 2026-12-01 (rama `claude/admiring-carson-z6c66f`):**
- Análisis completo de supercarros.com y comparativa: `.planning/COMPARATIVA-SUPERCARROS.md`.
- Adaptado de SuperCarros: buscar por código («Anuncio #XXXXXXXX» en la ficha, 8 primeros caracteres del
  id, sin migración), filtro de vendedor (dealers/particulares), «solo con video», marcas con conteo (y
  arreglo: el selector enseñaba «john_deere»), página `consejos.html`.
- Fiscal: fuera los avisos de NCF (tarea diaria, aviso URGENTE de B01, panel de la consola, sección del
  informe). Sin B01 ya no se rechaza al cliente con RNC; el recibo dice que el e-CF se emite aparte
  (leyenda solo para recibos desde el 2026-12-01). El motor de NCF sigue, nada emitido se tocó.
- Las pruebas de la promoción del Estándar fallaban en todas las ramas desde el 2026-11-30 (fin de la
  promoción): ahora la alargan solo en su base temporal.
- Pendientes de Victor con costos e investigación del e-CF: `.planning/PENDIENTES-VICTOR.md`.
- Plan de publicidad ejecutable por Claude: `.planning/PLAN-PUBLICIDAD.md` (bloqueado por su §0).

**BLOQUEANTE (solo Victor):** producción sigue con `"metodosPago": []`: nadie puede pagar ni publicar.
Arreglo en `deploy/README.md` §10b (cinco `MERCA_TRANSFERENCIA_*`).

**Segunda tanda del 2026-12-01 (PR #211), todo aprobado por Victor:** cobro con RNC apagado tras el
interruptor `COBRO_CON_RNC` de `assets/servicios.js` (fusionado en #210; se enciende cuando el e-CF funcione),
vendido con franja hasta que vence lo contratado, registro del origen de las cuentas (migración
`2026-12-origen-de-la-cuenta`) con su tabla en la consola, editar anuncios publicados (precio, negociable,
descripción, condición, uso), cancelar transferencias y caducidad a los 7 días (tarea `caducar-transferencias`),
escribir al vendedor desde la ficha, atajo de marca y modelo al publicar y páginas por marca en el sitemap.

**Siguiente para Claude:** ejecutar `PLAN-PUBLICIDAD.md` semana a semana cuando se cumpla su §0 (el registro de
origen de §5 ya está hecho). Ideas que quedaron fuera: editar las fotos de un anuncio publicado y conectar el
sitio a un proveedor de e-CF cuando la facturación electrónica funcione.

## Notas de la sesión del 2026-10-10

Prompt para abrir el próximo chat: *«Retoma MercaMaquinarias: lee CLAUDE.md y "Para retomar" de
.planning/STATE.md y sigue.»*

**Cambio del 2026-10-01 (Victor): GSD se deja de usar** para gastar menos tokens. Claude planifica,
revisa y verifica; Codex implementa vía `@codex` en issues y PR (ver «Delegación a Codex» en
`CLAUDE.md`). Donde lo de abajo diga GSD, Sonnet ejecutor o `.planning/config.json`, queda sustituido.

**MODO SEMIMANUAL (desde 2026-10-01, Victor).** La rutina horaria está PAUSADA (`trig_01LFZXbkzYZKDeh7unVLFPff`,
se cuadra después). Cada chat hace UNA vuelta del ciclo con Victor de por medio:
1. **Recoger:** Victor avisa de que Codex terminó. Para cada issue `en-curso`, bajar la última respuesta de
   `chatgpt-codex-connector[bot]` por la API, sacar el bloque `diff` (si solo trae el comando o «parte 1 de N»,
   pedir lo que falte con `@codex`) y aplicar todos en una rama `codex/tanda-N` desde `main` con
   `git am --keep-cr -3`; los conflictos entre parches de la misma tanda se resuelven a mano.
2. **Verificar:** revisar el diff contra el issue y `CLAUDE.md`; correr TODA la batería, y las auditorías con
   el sitio arrancado como en el job `navegador` (`MERCA_DB=/tmp/ci-merca.db MERCA_CORREO=archivo
   MERCA_SECRETO=x MERCA_HTTPS=0`, `npm run db:demo`, `npm start` en segundo plano, `tools/esperar-servidor.js`,
   `npm run auditar && npm run check && npm run check:motion`). **Codex no tiene navegador:** lo visual se
   comprueba aquí (en la tanda 1 su CSS del panel no bastaba y hubo que terminarlo).
3. **Publicar:** un PR por tanda con `Closes #…`, fusionar con CI en verde, confirmar «Sitio arriba» con
   `mcp__github__get_job_logs` del job `desplegar` (la API de logs por `gh` no llega desde la nube).
4. **Despachar la siguiente:** quitar `bloqueado` a lo desbloqueado, encargar con `@codex` todos los issues
   `codex` listos (etiqueta `en-curso`), y escribir issues `codex` nuevos si quedan menos de ~6.
5. **Relevo:** actualizar esta sección y decirle a Victor qué esperar.

**TANDA 11 RECOGIDA (2026-10-10, PR #208, rama `claude/tender-shannon-c6dseh`):** entran #203-#207. #207, #206,
#205 y #204 aplicaron limpios; el parche de #203 llegó recortado (trozos sin contexto) y se aplicó a mano con un
script de colocación difusa (busca cada bloque viejo y lo cambia). Arreglos de Claude encima: reenviar/recuperar sin
429 (delataría cuentas), el 409 de dos pestañas relee tras leer el cuerpo, **cola de guardados en `publicar.js`**
(dos PUT en vuelo con el mismo sello se daban 409 a sí mismos y bloqueaban el pago), `visible` por el slug de la
página, FISCAL-8 (devoluciones por fecha de la nota; Codex no lo hizo) y todas las pruebas que pedía #203.
`renovacion:probar` y `recordatorios:probar` fallaban entre las 00:00 y las 04:00 RD (también en `main`): arreglado.
Batería 70/70, las cuatro auditorías del navegador en verde y panel/mi-página mirados a 390 y 1280, claro y oscuro.
**Lección:** pedir a Codex el parche con `git format-patch` *sin recortar*; si vuelve a llegar abreviado, aplicar a
mano es más rápido que otra vuelta.
**Auditorías visual y de operación hechas (PR #209):** 96 capturas (22 páginas, 390/1280, claro/oscuro) sin
desbordes ni errores; solo un fallo en la portada (línea del ahorro partida en columnas). En operación, nginx seguía
en 12M con el video ya fusionado (PR #9): subido a 25M con prueba en `despliegue:puro`. Script de barrido en la
carpeta de la sesión (no en el repo): puppeteer con `fullPage` y tiras de 1800 px para poder mirarlas.
**BLOQUEANTE DEL LANZAMIENTO, solo Victor:** desde el PR #202 producción no cobra por `demo`, y en el VPS no hay datos
de transferencia: `/api/planes` da `metodosPago: []` y **todo cobro con importe responde 503**. El humo de cada
despliegue sale en rojo por eso (el sitio sí se actualiza: «Actualizar el droplet» en verde). Arreglo: las cinco
`MERCA_TRANSFERENCIA_*` en `/etc/mercamaquinarias.env` (`deploy/README.md`, sección de la transferencia) y reiniciar.
También en el VPS: copiar `deploy/nginx.conf` y recargar nginx (25M).
No quedan issues `codex` para el lanzamiento: #152/#153 (fase 14) esperan sus bases #148/#149 y van después del 14.
Las preguntas de la auditoría (abajo e informe) siguen pendientes de Victor.

**AUDITORÍA FINAL (2026-10-09/10) — informe completo en `.planning/AUDITORIA-2026-10.md`.** Batería de CI 70/70 y
auditorías del navegador en verde antes de empezar; siete auditorías en paralelo (la visual y la de operación NO
terminaron por el tope de uso: relanzarlas). Arreglos de Claude, cada uno con su prueba escrita antes, en el **PR #202**
(rama `claude/mercamaquinarias-final-audit-0395pu`; se fusiona con CI en verde, autorizado; sin migraciones):
FISCAL-1 crítico (en producción `demo` ya no cobra nunca: sin transferencia ni CardNet, 503), FISCAL-2 (anular un recibo
sin NCF ya no gasta B04; la vista web de un recibo ya no dice «comprobante fiscal»), FISCAL-4/5/6/9 (sin B01 no se cobra
con RNC; RNC con dígito verificador y cédula admitida; cargar el rango nuevo no apaga la B01; aviso de NCF a gerencia),
SEG-03 (reenviar ya no abre sesión sin contraseña), bloqueo ajeno, CSRF de inicio de sesión (escrituras con `Origin`
ajeno → 403), topes por /64 en IPv6 y un correo de contacto por persona y día, consola de comprobantes (avisos y
secuencias que no pierden la fecha) y sitemap de 2 s a 20 ms.
**Encargos a Codex (tanda 11), uno por grupo de archivos, sin solapes:** #203 (API: `tools/api.js`, `db.js`, `correo.js`,
`pagos.js`), #204 (`assets/publicar.js`, `publicar.html`, `assets/sesion.js`), #205 (`assets/panel.js`, `planes.js`,
`admin.js`, `admin.html`, `panel.html`, `styles.css`), #206 (`assets/mi-pagina.js`), #207 (`tools/imagen-limpia.js`,
`documentos.js`). **Se encargan cuando #202 esté en `main`** (todos parten de él). Orden al aplicar: 207 206 205 204 203.
Al recoger: #203 y #204 se cruzan en E2E-NEGOCIO-8 (`siActualizado`) y #204/#205 en el evento `legales-aceptadas`;
mirar a ojo #205 y #206 a 390 y 1280 px, claro y oscuro.
**Pendiente de Victor** (lista con preguntas y comandos en el informe): FISCAL-3 (corregir comprobantes, con
migración: propuesta después del 14), crear `legal@` (lo da `legal.html` para los derechos de datos y no existe),
editar un anuncio activo, cancelar una transferencia pedida y no pagada, «vendido» con franja o 404, rangos B01/B04
que vencen el 30-11, promoción del Estándar en la capacidad de dealers, plan de Brevo y disco. Comprobar en vivo:
`/api/planes` debe dar `"metodosPago":["transferencia"]`. #169 y #170 están resueltos en el código: cerrarlos cuando
Victor confirme `systemctl list-timers 'mercamaquinarias*'` y `nginx -T` en el VPS.
**Lección:** con siete agentes a la vez el tope de uso cortó tres veces; las salidas que dejan en la carpeta de la
sesión se pueden retomar (el flujo guarda los resultados terminados), pero más vale lanzar menos a la vez.

**OLEADA 9 PUBLICADA (2026-10-08, rama `codex/tanda-9`):** entraron las 14 tareas: #184 (apagado ordenado),
#185 (la siembra de demostración no toca producción), #186 (`despliegue:puro`), #187 (`reglas-negocio:puro`), #188
(`sesion:puro`, `tema:puro`), #189 (`orden-scripts:puro`), #190 (`admin-cli:probar`), #191 (`respaldo:ensayar` sobre una
copia temporal), #192 (`estado:puro`), #193 (fuera la redirección del dominio viejo), #196 (pie sin redes mientras no haya
cuentas: `assets/redes.js`), #197 (el registro solo promete SMS con el SMS encendido), #198 (cinta «Más contratado»
calculada con pagos aprobados de 90 días, mínimo 5 y sin empate; consulta de solo lectura, sin migración; con la base de
demostración no sale) y #181 (barra móvil de cinco: Publicar al centro, Ayuda abre el asistente, burbuja oculta en
móvil). Comprobado a 390 y 1280 px, claro y oscuro: el final de la página y el chat abierto quedan por encima de la barra.
Arreglos de Claude: conflictos de `package.json` (#187, #192); `despliegue.prueba.js` deja de marcar como «todo» la
comprobación de dominios ajenos (con #193 dentro ya se cumple, y su mención del nombre viejo rompía `reglas:puro`);
C1 de #114: fuera «sin cargos imprevistos al arribo» en `importar.html` y el asistente, ahora «estimaciones
referenciales; el costo final se confirma antes de pagar» (sin subir la versión legal). Todo lo nuevo, en CI. Encargados
después de fusionar: #194 y #195.

**OLEADAS 7 Y 8 PUBLICADAS (2026-10-08, rama `codex/tanda-7`, un solo PR):** entraron las 17 tareas: #154 (`humo`),
#155, #156 (asistente), #157, #158 (metadatos fuera de las imágenes), #159 (`deploy/mantenimiento.html`), #160 (`carga`),
#161, #167 (accesos, cookies, espacio de fotos), #171-#176 (auditorías del frontend), #150 (fiscal: `emitirPorPago`
dentro de `enTransaccionInmediata`, revisado línea a línea; `ncf-unico:probar` en verde) y #151 (marcar devuelto un
cobro sin aplicar; `bitacora:probar` y `sin-aplicar-api:probar` en verde). No quedó nada fuera. Arreglos de Claude al
recoger: `medios:puro` usaba firmas sueltas de 3-4 bytes que #158 ya rechaza (ahora imágenes mínimas válidas); el pie
de `equipo.html` pasa a h2 (al quitar «similares» en un anuncio inexistente quedaba h3 tras h1);
`mantenimiento.html` normalizado a LF; `error_page 502 503 504` conectado en `deploy/nginx.conf` (necesita
recargar nginx en el VPS); en CI: `ncf-unico`, `sin-aplicar-api`, `respaldo-externo`, `legales`, `imagen-limpia`,
`servidor` y `humo` contra producción tras desplegar. `carga` a 10 y 40 de concurrencia: sin 5xx, p99 < 100 ms,
RSS < 200 MiB: no hace falta nada antes del 14.
**Pendientes de Claude:** #168 (fiscal: `tomarNcf` exige `usa_sitio = 1` y B04 en transacción; ahora que #150 está en
`main`); PR #180 (importación) después del 14. **Pendientes de Victor:** los pasos en el servidor de #179 (nginx con
cortafuegos/Cloudflare y unidades systemd) más recargar nginx por la página de mantenimiento; #177 (decisiones del
frontend); activar la protección de `main`.

**OLEADA 6 PUBLICADA (2026-10-06):** PR de `codex/tanda-6` con las 12 tareas: #131 (fuera `proximamente.html`,
`vercel.json` y `deploy/VERCEL.md`; «cupos» ya no sale en ningún texto visible, solo en identificadores, clases y
comentarios; `legal.html` cambió dos frases a «capacidad de publicaciones activas» y **NO se subió la versión legal**:
que Victor decida si se junta con la revisión de cláusulas de #114), #134 (`archivoDe` estricto), #135 (canonical,
JSON-LD de portada, metadatos por categoría), #136 (`falloDe`, 405 con `Allow`, `GET /api/salud`, `rutas:probar`), #137
(asunto limpio, `List-Unsubscribe`), #138 (`auditar:accesibilidad`, en CI), #139 (mensajes por código HTTP), #140
(`tareas:probar`), #141 (`@media print` de la ficha), #142 (check-links con anclas, recursos y sitemap), #143
(`cabeceras:puro`), #144 (trampa anti-spam). Todo en CI. Arreglos de Claude al recoger: seis pruebas se inventaban
nombres de foto que #134 ya rechaza; `busquedas-api` espera 405; el lote del contador sigue enseñando al admin sus 500
deliberados (fechas irregulares, paquete descuadrado); `tareas:probar` espera a cambiar de segundo (el respaldo se
nombra por segundo); anclas `#detalle` rotas de la portada (las destapó #142); falso positivo de alt vacío dentro de un
`label` en la auditoría de accesibilidad. Visto a ojo a 390 y 1280: mensajes de #139, ficha impresa, la trampa no se
ve ni recibe foco. **Para la siguiente oleada:** 6 avisos de orden de encabezados (h3 sin h2) en panel, dealer y 404;
el jpeg de WhatsApp de la raíz sigue en el repo sin ninguna referencia (#122 no lo borró: espera a Victor).
**Codex sin uso hasta el viernes 9:** no se le encarga nada hasta entonces.
**Fase 14 (importación asistida):** diseño en #110 e investigación en #111/#115; solo la frena la decisión fiscal del
contador de Victor (la empresa como mandataria o como revendedora).

**TANDA 5 (2026-10-02, noche, ya cerrada):** **A publicada:** PR #132 (#117-#125) fusionado y en producción
(«Sitio arriba: 7bf586f»): pruebas puras de fotos/videos, PDF, entorno, mapa, rangos, reglas y S3; `meta.js` con
`</script>` escapado y sitemap paginado a 60; `404.html`; `tools/s3.js` sin conectar. Arreglo de Claude: la regla de
idioma de `reglas.prueba.js` acepta `es-DO`. Quedan como `todo` en `medios.prueba.js` dos debilidades de
`archivoDe` (no valida el nombre ni normaliza `\`; la contención en la carpeta sí funciona). **B abierta:** PR #133
(`codex/tanda-5b`, contra `main`, contiene el #126) con #129 (testigos HMAC; `testigos:probar` ya en CI) y #130
(pruebas del respaldo antes de migrar; Claude las corrigió: suponían `migraciones(nombre)` y otra firma de
`pendientesDe`; el script no se tocó; `respaldo-migrar:probar` en CI). **NO se fusiona sin el respaldo de Victor**
(#79); obliga a todos a volver a entrar una vez; luego Victor instala el script de respaldo en `/usr/local/bin`.
También lleva FICHA-01 completa: #127 (API de documentos, `documentos-api:probar` en CI) y #128 (sección en publicar
y en la ficha). Desde el issue Codex no pudo (su copia de `main` no tenía la base); encargados en comentarios del
PR #133 sí funcionó: **un encargo que depende de una rama sin fusionar se hace en el PR de esa rama, no en el
issue.** El parche de #128 traía un carácter roto (U+FFFD) en una línea de contexto: se arregló la línea a mano
antes de `git am`. Arreglos de Claude: `tareas.js` borra los documentos al limpiar borradores abandonados, y la
etiqueta PDF/Imagen de la ficha con ancho fijo. Probado a ojo y de punta a punta (subir, HTML disfrazado → 415,
quitar, sin borrador → deshabilitado) a 390 y 1280 px. Preguntas a Victor: proveedor S3 para DEUDA-05 (#125),
borrar el jpeg de WhatsApp (#122), lo abierto de #79, y, al fusionar B, copiar las dos unidades de `deploy/*.service` a systemd y `daemon-reload` (llevan `MERCA_DOCUMENTOS`).

**Estado al cerrar el chat del 2026-10-02 (vuelta de la tanda 4):** en producción todo hasta la tanda 4 (PR #108,
que llevaba dentro #99): fases 15 y 16 completas en código. Migraciones `2026-10-especificaciones` y
`2026-10-guardar-busquedas` aplicadas tras el respaldo de Victor (`/var/backups/mercamaquinarias/antes-busquedas.db`,
976 KB, `integrity_check` = ok, 2026-10-02 00:20; conservarlo unos días). Antes: tanda 3 (PR #98: lote del
contador con 607, «Eliminar mi cuenta» #89/#90, módulos puros de #95/#96), #58 (PR #88) y las tandas 1 y 2.
**Fase 15:** especificaciones e implementos por tipo de máquina al publicar (#101), en la ficha (#102), validados en
la API (#100) y filtrables en el catálogo con `e_<id>_min/max` e `implemento` (#103, mismo criterio en
`alertas.coincide`). **Fase 16:** «Guardar esta búsqueda», «Mis alertas» en el panel, `alertas.html` para la baja
por POST (#104, #105) y la tarea diaria `alertas`, idempotente, dentro de la tanda de `tools/tareas.js` (#106).
Correcciones de Claude al recoger: `assets/alertas.js` no guardaba los filtros técnicos, el correo enseñaba el id
de la marca y los rangos de especificaciones salían sin estilo (`styles.css`).
**Cola de Codex: VACÍA.** Solo queda #76 (`codex`, bloqueado: partir `db.js`/`api.js`, el último).
**De Claude:** #73 (respaldo automático antes de migrar: así no hay que pedirle el respaldo a Victor en cada
migración; conviene el primero), #72 (HMAC de testigos, migración), #65/#66 (CardNet). Fuera de fase: la fila de
precio del cajón de filtros a 390 px tapa su etiqueta (ya estaba en producción; quedó como tarea sugerida).
**Lecciones de esta vuelta:** (1) las tareas en paralelo contra un contrato se pierden lo que hace la otra: #105
no sabía de los filtros de #103; al recoger, cruzar las tareas que comparten datos; (2) mirar a ojo SIEMPRE lo
visual de Codex, aunque el CI esté verde: la auditoría no ve un campo sin estilo; (3) el parche de base como
archivo en `.planning/parches/` funcionó: Codex lo aplicó y entregó solo sus commits; (4) un PR que contiene a
otro se fusiona solo: GitHub marca el de dentro como fusionado y hay un solo despliegue.
**Instrucción de Victor (2026-10-01): a Codex se le da la MAYOR cantidad posible de tareas en paralelo.** En cada
vuelta, tras publicar: encargar todos los issues `codex` listos que no compartan archivos de código, y si quedan
menos de ~6, planificar en ese mismo chat los siguientes (issues `claude` de diseño y fases del ROADMAP),
escribiendo antes las pruebas cuando sea fiscal. Las migraciones y lo que toca producción siguen siendo de Claude.
**ESPERAR LUZ VERDE DE VICTOR antes de empezar** (2026-10-02: pidió dejarlo todo organizado y no arrancar hasta que
se le renueve el uso semanal, el martes 6). Con la luz verde, el plan del primer chat, a máxima capacidad con Codex:
1. **Claude, un «paso 2» con migraciones** (como #99), en un PR que no se fusiona sin un respaldo de Victor
   (comandos en #79; después de #73 ya no hará falta): FICHA-01, documentos adjuntos a un anuncio (tabla nueva,
   tope de tamaño por el disco del droplet), y #72, testigos de sesión y dispositivo como HMAC. El commit de base va
   también a `.planning/parches/` para que Codex lo aplique con `git am`, como en la tanda 4.
2. **Claude, #73** (respaldo verificado automático antes de aplicar una migración al desplegar). Toca el despliegue
   y producción: no se delega, pero sus pruebas sí.
3. **Issues `codex` de la tanda 5, encargados todos a la vez:** FICHA-01 API (subir, listar y borrar documentos),
   FICHA-01 interfaz (formulario de publicar y ficha), lo mecánico de #72 sobre el contrato del paso 2, las pruebas de
   #73, y el arreglo de la fila de precio del cajón de filtros a 390 px (los selectores tapan «Precio RD$»; ya
   estaba en producción; hay una tarea sugerida con el detalle).
4. **Mientras Codex trabaja, Claude investiga** #111 (impuestos y fletes) y #115 (cobros y contrato con Ritchie
   Bros). Desde la nube no se llega a dgii.gov.do: si hace falta, desde el PC de Victor o con PDF que él pase.
**Tema nuevo, importación asistida (#110 a #115, después del lanzamiento):** la empresa compra en **Ritchie Bros**
(Texas, Florida y como mucho Pensilvania; otras zonas solo como excepción con presupuesto alto) e importa por el
cliente, que lo costea todo:
- el depósito del 25 % del límite de puja;
- el 3 % por transferir el depósito al pago;
- la transferencia, unos US$100 (con tarjeta, nada);
- una semana para pagar y otra para retirar, con multas diarias si se pasa;
- fletes terrestre y marítimo, aduana (lo hace la empresa con su agente aduanal), endoso al cliente y transporte
  en RD.

La **inspección** es opcional:
- el cliente la pide aparte, con un precio que varía por zona;
- no es garantía y no se reembolsa;
- si el equipo no está en condiciones, se entrega un informe completo;
- se sugiere siempre, y de forma destacada si el presupuesto que declara el cliente es de US$40,000 o más.

Sin inspección, la empresa no responde por el estado del equipo. Una IA puede hacer una «revisión de datos» de
coherencia (nunca llamarla inspección). Los impuestos se calculan sobre el **precio de factura** más fletes y
seguro, y la base es el arancel público. **Transparencia total:** lo general en la página, y lo concreto en un paso
de confirmación al solicitar el servicio, antes de pagar. Pendiente de Victor: el precio de la inspección por zona
y su comisión, que van a `modelo-comercial.md`; el modelo fiscal (revende o es mandataria), que decide su
contador; y el contrato, que revisa un abogado. Victor también quiere revisar con Claude el formulario de publicar
y todas las cláusulas (#114): juntar los cambios en una sola versión legal, porque obliga a aceptar de nuevo.
Notas: `db.validarMes` (de #69) duplica a `lote.validarMes` (de #56); se resuelve al partir los archivos en #76.
Codex corre Node 24.21.
Lo de Victor sigue en #78 y #79 (lo más urgente: proteger `main`; nuevo, las preguntas de la importación).

Los issues: #56-#108, con hitos por fase y etiquetas `codex` / `claude` / `victor` / `bloqueado` / `en-curso`.
Protocolo completo (también para cuando vuelva la rutina): `.planning/CICLO.md`; tablero #82.
**Lo de abajo sobre GSD, planes y Sonnet ejecutor es historia:** el orden ahora lo dan los hitos y los issues.

**Forma de trabajar:** una rama y un PR por fase; se fusiona y despliega al cerrar la fase (verificación
passed + CI en verde, sin volver a preguntar). Opus planifica con GSD y verifica; **toda ejecución la hace
Sonnet 5.5, sin excepciones** (también ITBIS, comprobante o NCF; regla de Victor del 2026-09-29). Hasta 2-3 agentes si no tocan los mismos archivos (el
segundo en un worktree aparte). Lanzamiento: 2026-10-14. Detalle en «Decisions».

### Dónde estamos

- **Todo en producción hasta la 10.2** (último despliegue «Sitio arriba: e69520e», PR #51, 2026-10-01 17:59 UTC):
  fases 2, 3, 4, 5, 05.1, 05.2, 05.3, 05.4, 6, 7, 8, 9, 10, 10.1 y **10.2** (teléfono verificado y códigos por SMS,
  diseño D-16: el SMS nunca abre la cuenta por sí solo). CI del despliegue: `pruebas`, `navegador` y `desplegar` en
  verde; la migración `2026-10-telefono-cuenta` se aplicó al arrancar. Victor hizo el respaldo antes
  (`/var/backups/mercamaquinarias/antes-telefono.db`, `integrity_check` = ok): conservarlo unos días, igual que
  `antes-recuperar-cuenta.db` de la 10.1. Privacidad 2.2 vigente desde 2026-10-01 (fecha de la fusión, ya correcta).
  - **Re-verificación 10.2:** 8/8, `human_needed`, sin huecos (`10.2-VERIFICATION.md`). Decisiones del cierre: entrar
    con contraseña + SMS NO anula la solicitud revisada pendiente (avisa a soporte y al titular); el aviso de
    contraseña cambiada dice que se cerraron las sesiones «en otros equipos» y pide usar primero el «No fui yo» del
    cambio de correo si también lo recibió (si no, el código iría al correo del intruso).
  - **Pendiente de Victor (no bloquea nada):** mirar a ojo en móvil y escritorio, claro y oscuro, el celular en el
    panel (`#segTelefono`, `#formTelefono`) y la pantalla «¿No cambió usted su contraseña?» (`cuenta.html?revertir-clave=`);
    `#formAccesoVia` solo se ve con `MERCA_SMS` encendido. `npm run correo:probar` con una dirección propia (manda
    correos reales; no se ha corrido). Un SMS real por Brevo el día que lo encienda (`deploy/README.md` §9b).
  - Las bases LOCALES creadas con la versión vieja de la rama de la 10.2 hay que rehacerlas
    (`npm run db:reset && npm run db:demo`).

- **SIGUIENTE: Fase 12 (lote mensual de comprobantes) — PLANIFICADA, hay que REPLANIFICAR antes de ejecutar** — rama
  **`claude/fase-12-lote-comprobantes`** (subida, sin PR). Victor autorizó adelantarla a la 11 (bloqueada por
  contenido). Tiene 4 planes revisados, `12-VALIDATION.md`, y la investigación del Formato 607 al final de
  `12-RESEARCH.md`. Pero los planes son ANTERIORES a las respuestas de Victor (sección «Respuestas de Victor» de
  `12-CONTEXT.md`, R-01..R-05): **607 sí** (borrador para el contador; el sitio nunca lo envía); ZIP con carpetas
  `con-ncf/` y `sin-ncf/`, cada una con sus PDF y su CSV; corte por fecha de cobro en hora dominicana; que los PDF no
  se pierdan nunca (guardar al emitir lo que dibuja el PDF para reponerlo idéntico + carpeta `MERCA_FACTURAS` en el
  respaldo diario de `tools/tareas.js`; los Backups de DigitalOcean los activa Victor); **selector de mes propio** en
  la consola, preseleccionado en el mes anterior. Además, dos riesgos fiscales de la investigación del 607 a llevar
  a planes: (a) `fechaCorta` imprime en UTC y lo cobrado de 20:00 a 24:00 hora RD sale con el día siguiente en el
  PDF (el cliente lo cruza en su 606): arreglarlo para comprobantes nuevos antes del lanzamiento; (b) una nota de
  crédito sobre un recibo sin NCF gasta un B04 indeclarable: propuesta, no permitirlo (pendiente de Victor y su
  contador). La rama de la 12 está detrás de `main` en STATE: al retomarla, fusionar `main` en ella.

- **Cuenta de dealer de prueba:** se le dieron a Victor los comandos (correo `mercamaquinarias.rd@gmail.com`,
  empresa «Inversiones XZT», RNC 131279759, `--exenta`, CON `MERCA_DB=/var/lib/mercamaquinarias/mercamaquinarias.db`).
  La corre él por SSH; no ha confirmado. La página del dealer se enciende al publicar su primer equipo.

- **Servidor:** Ubuntu 24.04 en el droplet `137.184.111.241` (acceso `ssh root@…`). El repositorio del VPS es del
  usuario `mercamaquinarias` (git como root da «dubious ownership»: usar `sudo -u mercamaquinarias git …`). **No
  actualizar a Ubuntu 26.04 antes del lanzamiento.** `sqlite3` ya está instalado allí. **`tools/admin.js` en
  producción necesita `MERCA_DB=/var/lib/mercamaquinarias/mercamaquinarias.db`** (sin ella escribe en `db/` del
  repositorio).
- **Fase 6 (CardNet) en producción y APAGADA** (`MERCA_CARDNET` sin fijar). Encender: `deploy/README.md` §10c y
  `06-USER-SETUP.md`; el temporizador `mercamaquinarias-pagos` NO lo instala el despliegue.
- **En la nube:** puppeteer como root necesita un envoltorio de Chrome. El binario está en
  `/opt/pw-browsers/chromium_headless_shell-1194/chrome-linux/headless_shell`; el envoltorio (un `.sh` en el
  scratchpad) lo llama con `--no-sandbox --disable-dev-shm-usage --no-zygote --disable-gpu
  --ignore-certificate-errors "$@"`, vía `PUPPETEER_EXECUTABLE_PATH`; nunca se toca `tools/` por eso. Si falta
  `node_modules`, `npm ci` (con `PUPPETEER_SKIP_DOWNLOAD=1`). Las auditorías tienen el puerto 8080 fijo
  (`auditar-telefono` usa el 8091): con agentes en paralelo, solo el orquestador corre el navegador tras fusionar
  cada ola, y hay que matar el servidor con `lsof -t -i :8080 | xargs -r kill`. La red de la nube NO alcanza
  `mercamaquinarias.com` ni `dgii.gov.do`: el sitio en vivo se confirma con el «Sitio arriba» del registro del paso
  `desplegar` en GitHub Actions. Nunca `git checkout <commit> --` en el directorio principal (desengancha la rama;
  ya pasó una vez): para mirar otra versión, `git worktree add`.
  A los agentes: buscar con la herramienta Grep, no con `grep` por Bash (el 2026-10-01 el clasificador del modo
  automático negó un `grep` por Bash y paró un plan a medias; con Grep pasó). Los worktrees de agentes en
  paralelo van en `.claude/worktrees/`: excluirlo en `.git/info/exclude`, nunca en el commit.

### Lo que falta, en orden

1. ~~Cerrar la 10.2~~ — en producción el 2026-10-01 (PR #51).
2. **Replanificar y ejecutar la 12** con R-01..R-05 y los dos riesgos fiscales (arriba).
3. **Antes de encender CardNet (no bloquea el lanzamiento, que va con transferencia):** que dos procesos no puedan
   consumir dos NCF para el mismo pago (`03-VERIFICATION.md`: `facturas` sin índice único sobre `pago_id`, y la
   comprobación de `pagos.js:126` y el `INSERT` de `crearFactura` no van en la misma transacción, con `tomarNcf` en
   medio); que los cobros `aprobado-sin-aplicar` se puedan marcar como devueltos; certificar en lab lo marcado «POR
   CONFIRMAR EN LAB»; instalar el temporizador `mercamaquinarias-pagos`.
4. **Papeleo:** la **fase 1** espera la protección de rama de `main` (paso manual de Victor, plan 01-02).
5. **Facturación electrónica (e-CF) — en espera.** Victor la solicita en octubre de 2026. Cuando diga que está
   presentada: insertar la fase «6.1 e-CF» con `gsd-phase` (§7 de `research/facturacion-electronica.md`) y planificarla.
6. **Sin planificar a propósito:** 11 (falta el contenido real de transporte y financiamiento) y 14 (faltan personas y
   protocolo de inspección); 13, 15 y 16 se planifican cuando se acerquen.
7. **Deuda anotada para la 13 (no bloquea):** `tipoRecordatorio` redondea hacia arriba; desborde de `panel.html` a
   390 px; `destino` sin validar en `assets/planes.js`; `tools/admin.js` cambia el sello sin bitácora; borrar
   `proximamente.html` y `vercel.json` (con el visto bueno de Victor); el despliegue no respalda la base antes de una
   migración; el temporizador de pagos no lo instala el despliegue; la tabla de facturas de la consola filtra por mes
   UTC. (`fechaCorta` en UTC pasa a la 12 por ser fiscal.) Ideas de Victor del 2026-10-01: botón «Eliminar mi cuenta»
   (anonimiza la cuenta y conserva comprobantes y NCF por la DGII) y revisar el texto alternativo de las fotos de
   anuncios generadas por JS (también en el ROADMAP, fase 13).

### Preguntas para Victor (se trabaja con el valor por defecto si no contesta)

- 05.4 P9: precio de «Agregar publicaciones activas»: lista (**por defecto**) / vigente con promoción /
  pactado (exige migración).
- 05.4 P13: ampliar tras renovar por adelantado cobra todos los días que quedan (**por defecto**) o máximo un
  ciclo.
- 05.4 P14: página pública del dealer solo con Premium (**por defecto**) o con cualquier nivel con capacidad
  viva.
- 05.4: la contratación 2.3 obliga a todos a aceptar de nuevo antes de su próximo pago, a dos semanas del
  lanzamiento. **Ya subida y en producción** (PR #44); revisar la redacción de 1.1, 1.2 y 4.2.
- 05.4: `legal.html` aún dice «cupos» en el preámbulo (l. 90) y la política de publicación §3 (l. 288); la
  fila de Privacidad la cambia la 10.2. Cambiar el resto sube Términos y pide nueva aceptación: decide él.
- 05.4 revisión visual (lo único que dejó `human_needed` la verificación): panel del dealer (resumen,
  membresías, «Agregar publicaciones activas» con «ITBIS incluido»/«Sin costo» y «La quinta no se cobra») en
  móvil y escritorio, claro y oscuro; y la consola con datos reales (Publicaciones, Pagos, Renovaciones con
  «llega con CardNet», capacidad en Empresas sin RNC). Detalle en `05.4-08-SUMMARY.md` («Lista para Victor»).
- 06-08: durante la promoción de lanzamiento (renovación a RD$0) la renovación automática renueva gratis,
  sin cobrar ni emitir comprobante, igual que el botón manual (**por defecto**, reversible); la alternativa es
  dejar vencer esas suscripciones.
- 06-09: «Tu anuncio vence el {fecha}.» va de tú (texto literal de `modelo-comercial.md`) y el resto del panel
  trata de usted: ¿se pasa a usted?
- 12, para el contador (por defecto lo de `12-RESEARCH.md` §607): ¿campos vacíos o `0.00` en el 607?; ¿tipo de
  ingreso `01`?; ¿algún cliente retiene ITBIS/ISR?; ¿nombre del archivo (`DGII_F_607_131279759_AAAAMM.TXT`)?; ¿factura
  algo fuera del sitio y cuándo pasa a e-CF?; ¿cómo declara un mes sin ventas?; ¿qué hacer con una nota de crédito
  sobre un recibo sin NCF (propuesta: no permitirla)?
- 10.2: Victor pagará pronto los créditos SMS de Brevo; al pagar, validar el remitente `MercaMaq` para RD y fijar el
  tope diario (300 por defecto). Hasta entonces la 10.2 va apagada tras `MERCA_SMS`.

### Lo que solo puede hacer Victor

- **Pendientes del 2026-10-01:** crear la cuenta de dealer de prueba por SSH (comandos dados, con `MERCA_DB`);
  activar los **Backups de DigitalOcean** del droplet (copia fuera del servidor, R-04 de la 12); pagar los créditos
  SMS de Brevo; hacer el respaldo verificado antes de fusionar la 10.2.
- **CardNet:** meter el expediente de afiliación (es lo único que puede retrasar el lanzamiento) y contestar
  las 8 preguntas de `06-CONTEXT.md` («Preguntas abiertas»), sobre todo si `DataDo.Invoice` es número de orden
  o NCF; llaves de lab, afiliación con `Ecommerce_COF` y `MOTO_Recurring`, registrar la URL de notificación.
- **NCF hasta el corte:** se usan las secuencias B que hay (quedan 15 B01, 10 B04, ninguna B02); cuando
  queden pocas se piden más (según Victor, la DGII las da al instante; la investigación no lo confirma). El
  aviso diario ya existe (tarea `ncf` de `tools/tareas.js`, correo a gerencia). Pedir la **B02** si el
  contador lo ve útil antes del corte, y cargar las fechas de vencimiento con `tools/facturas.js`.
- **e-CF:** preguntar al contador en qué grupo cae Inversiones XZT (pequeño/micro: corte 15-nov-2026;
  mediano/grande: e-CF exclusivo desde el 1-nov-2026) y de dónde sale el 30-nov que dijo Victor. Calendario
  (§6 de la investigación): clave de la OFV y dispositivo de seguridad; pedir el certificado digital (Avansi,
  Viafirma o Digifirma; 3-10 días hábiles); elegir proveedor PSFE; bajar al repositorio los PDF y XSD oficiales
  de la DGII (el proxy de la nube bloquea `dgii.gov.do`); solicitud de emisor electrónico en la OFV (octubre);
  pruebas en el portal; declaración jurada; secuencias E31/E32/E34; pruebas en producción; corte.
- **Configuración:** los cinco datos bancarios (`deploy/README.md` §10b), la tasa del dólar en la consola,
  créditos SMS de Brevo y `MERCA_SMS=brevo`, clave de Anthropic.
- **Protección de la rama `main`** (plan 01-02, Settings → Branches, exigiendo `pruebas` y `navegador`): hoy
  todavía se puede fusionar un PR en rojo.
- **Revisiones:** redacción de las Condiciones 2.2 (cláusula 2.1 y las nuevas 4.4-4.6); revisión visual de la
  05.1, 05.2 y 05.3 (listas en sus VERIFICATION; en la 05.3, decidir si vale «vence mañana» el mismo día del
  corte); precios del estudio contra supercarros.com/vender; revisión visual en claro y oscuro de las fases 2,
  4, 5, 7, 8, 9 y 10.
- **Para planificar la 11 y la 14:** con quién y en qué condiciones van transporte y financiamiento; quién
  inspecciona las máquinas y con qué protocolo.

## Project Reference

Ver: `.planning/PROJECT.md` (actualizado 2026-09-25)

**Core value:** Ser el punto de referencia de República Dominicana para quien tenga, necesite o trabaje con maquinaria pesada — el vacío que hoy no ocupa nadie.
**Current focus:** Cambio del modelo comercial (`.planning/research/modelo-comercial.md`, autorizado 2026-09-25): 05.1, 05.2 y 05.3 hechas; falta la 05.4.

## Current Position

**Fase 05.2 (publicar este equipo) en ejecución** en la rama `claude/fase-05.2-publicar-equipo`: 05.2-01
hecho (borrador en la base, `pagos.anuncio_id` con un solo pendiente por anuncio, activación dentro de
`aprobarPago` con una suscripción de un cupo, importe cero por `publicarBorradorSinCosto`,
`npm run publicacion:probar` en CI); 05.2-02 hecho (`validarCamposAnuncio` compartida con `publicar`;
`POST/GET/PUT /api/borradores`; `verAnuncio`, `cambiarEstado`, `cambiarPlanDeAnuncio` y `eliminarAnuncio`
niegan un borrador ajeno o su activación por otra puerta; `capacidadLibre` al marcar vendido; el
particular no exento deja de leer «cupo» en el 402/409 de `publicar`); 05.2-03 hecho
(`POST /api/borradores/:id/pago` con el importe del servidor; activa solo `confirmarPago` o el importe
cero; pendiente devuelto sin duplicar; la consola rechaza la transferencia huérfana con
`PUBLICACION_HUERFANA`; secciones 9-12 del arnés). 05.2-04 hecho (panel y planes sin «cupo»); 05.2-05 hecho (asistente en el orden nuevo, auditorías de navegador al día); 05.2-06 hecho (tarea diaria `borradores`: borra a los 30 días los borradores sin pago pendiente ni aprobado, con sus archivos). Falta re-verificar la fase.

**Fase 05.1 (precio único) terminada** en la rama `claude/fase-05.1-precio-unico`: 05.1-01 hecho
(fórmula única en `desglose`, `AJUSTE = 0.03`, `npm run precios:probar` en CI), 05.1-02 hecho (desglose
guardado en `pagos`, precios base 1.800/3.200, ajuste fuera de las respuestas al comprador), 05.1-03
hecho (planes, panel, asistente y condiciones enseñan un solo precio final «ITBIS incluido»; contratación
sube a v2.1; la consola de pagos enseña base/ajuste/ITBIS/total) y 05.1-04 hecho (sección 33 de
`tools/probar-transferencia.js`: el precio único por transferencia de punta a punta, con los cuatro
criterios de éxito de la fase comprobados juntos; batería de 14 scripts en verde; lista para Victor en
el SUMMARY). Los cuatro planes de la fase están ejecutados; queda la verificación de cierre de fase,
que hace el orquestador.
Lo de abajo es el estado anterior al visto bueno de Victor, que ya llegó el 2026-09-26.

**Parado a propósito, por orden de Victor (2026-09-25):** terminar solo lo que estaba en marcha, sin
integrar el modelo comercial en el ROADMAP, sin replanificar la fase 6 y sin lanzar agentes nuevos.

En producción (despliegue verde; el VPS responde «Sitio arriba»):
- Fase 1: plan 01-01. Quedan 01-02 (protección de rama, manual de Victor) y 01-03.
- Fases 2, 3 y 4 (PR #23 y #25).
- Fase 5, transferencia bancaria (PR #29), **apagada** hasta los cinco datos bancarios.
- Fase 7, verificación y soporte en nombre del dealer (PR #31).
- Fase 8, moneda y disponibilidad (PR #27). Tasa del dólar de partida RD$63.
- Fase 9, contactos verificados y `estafas.html` (PR #28). SMS apagado; se verifica por correo.
  **Los teléfonos de anuncios ya publicados no se ven hasta que su anunciante los verifique.**
- Fase 10, guardar, compartir, contactos atribuidos y duplicar (PR #30).

A medias, empujado y sin PR:
- **Fase 6 (CardNet), en pausa** por el cambio de modelo: `claude/fase-06-cardnet`. 06-01 hecho;
  06-02 a medias (commit «wip», con la prueba en rojo de su migración). Hay que replanificarla desde
  06-02 según el modelo comercial antes de seguir.
- **Planes de las fases 11-16:** `claude/planes-11-16`. Solo la investigación y el contexto de la 11
  («wip»); parado por Victor. Revisar contra el modelo comercial antes de seguir.
- **Modelo comercial:** `claude/modelo-comercial`, con `.planning/research/modelo-comercial.md`
  (el mensaje de Victor tal cual), `auditoria-modelo-comercial.md`, la regla de precios nueva en
  `CLAUDE.md` y este STATE.

Siguiente paso cuando Victor dé el visto bueno: integrar el modelo en el ROADMAP como fases
decimales antes de la 6 (con GSD), actualizar REQUIREMENTS y replanificar la 6. Las preguntas que
solo él contesta están al final de la auditoría (redondeo, 1.800/3.200 frente a 2.000/3.500 de hoy,
promoción del Estándar a RD$0, regla del quinto cupo, cupos ya comprados, paso de particular a
dealer, precio de la renovación, ampliación, duraciones y días de borrador).

Hallazgos de la auditoría que conviene cerrar pronto, aunque el resto espere:
- La API deja reactivar un anuncio `vendido`/`retirado` sin mirar la capacidad (dos anuncios por un cupo).
- Ninguna suscripción pasa nunca a `vencida`.

Pendiente de Victor:
- Visto bueno y respuestas del modelo comercial.
- Los cinco datos bancarios (`deploy/README.md` §10b).
- Fijar la tasa oficial del dólar en la consola.
- Créditos SMS de Brevo y `MERCA_SMS=brevo`; validar el remitente.
- Las 8 preguntas de CardNet en `06-CONTEXT.md` (sobre todo `DataDo.Invoice`: número de orden o NCF).
- Revisión visual en claro y oscuro de las fases 2, 4, 5, 7, 8, 9 y 10 (listas en cada SUMMARY/VERIFICATION).
- Probar en producción la tarjeta de WhatsApp de una ficha y duplicar un camión con motor.
- Mirar en el VPS si a alguna página de dealer le faltan logotipo, portada o galería (la limpieza
  de huérfanos los borraba antes de la fase 10).
- Protección de la rama `main` (plan 01-02).
- Decidir si la Política de publicación menciona la verificación de teléfonos y si se extiende a la página del dealer.

Progress: [█████░░░░░] 50%

## Performance Metrics

**Velocity:**

- Total plans completed: 1
- Average duration: 25 min
- Total execution time: 25 min

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| 1 — Barrera de pruebas en la fusión | 1 de 3 | 25 min | 25 min |
| 2 — Tema claro y oscuro coherentes | 1 de 6 | 55 min | 55 min |

**Recent Trend:**

- Last 5 plans: 01-01 (25 min, 3 tareas, 4 archivos), 02-01 (55 min, 2 tareas, 1 archivo)
- Trend: —

*Se actualiza al completar cada plan*

| Plan | Duración | Tareas | Archivos |
|---|---|---|---|
| Phase 02 P03 | 30 | 3 tasks | 2 files |
| Phase 02 P04 | 75 | 2 tasks | 1 files |
| Phase 05 P01 | 30 | 3 tasks | 8 files |
| Phase 05 P02 | 7 | 2 tasks | 4 files |
| Phase 05 P03 | 35 | 2 tasks | 3 files |
| Phase 05 P04 | 35 | 2 tasks | 2 files |
| Phase 05 P05 | 45 | 3 tasks | 1 files |
| Phase 05.1 P01 | 3 | 2 tasks | 4 files |
| Phase 05.1 P03 | 20 | 3 tasks | 7 files |
| Phase 05.1 P04 | 20 | 2 tasks | 1 files |

## Accumulated Context

### Decisions

- **05.2-05:** el guardado del borrador en el servidor cuelga de `guardarBorrador()` (un temporizador de 1,5 s); Chrome se lanza en la nube con `chrome-headless-shell` y `--no-sandbox --disable-dev-shm-usage --no-zygote --disable-gpu` (`PUPPETEER_EXECUTABLE_PATH`), así que las auditorías sí corren aquí. Los anuncios del seed con la subcategoría escrita como nombre (no id) no pasan `validarCadena`: el asistente la manda vacía al duplicar.

**Modelos, desde el 2026-09-26 (Victor, cerca del límite semanal):**
- Perfil de GSD `balanced` (`.planning/config.json`). Opus solo para planificar, revisar y verificar
  (el verificador y la revisión del cierre se lanzan con Opus explícito, porque `balanced` los pone en
  Sonnet); Sonnet para ejecutar planes.
- ~~Excepción: un plan que toca ITBIS, el comprobante o los NCF lo ejecuta Opus.~~ **Retirada por Victor el
  2026-09-29:** Opus ya no ejecuta nada. Toda ejecución (`gsd-executor`, `gsd-code-fixer`, `gsd-debugger`,
  `gsd-doc-writer`) va con Sonnet 5.5, fijado en `.planning/config.json` (`models.execution` y
  `model_overrides` con `claude-sonnet-5-5`). Un plan fiscal se compensa con más pruebas y con la
  verificación de Opus, no cambiando de ejecutor. Lo que digan en contra los CONTEXT/RESEARCH ya escritos
  queda sustituido por esta regla.
- Investigación, estudios de mercado, resúmenes y mapeos: Sonnet.
- **Forma de trabajar habitual, restaurada por Victor el 2026-09-29:** una rama y **un PR por fase**, y se
  fusiona y despliega **al cerrar la fase** (verificación en verde + CI en verde), no plan a plan. Hasta 2 o
  3 agentes a la vez si no tocan los mismos archivos (regla de `CLAUDE.md`). Se retiran el «desplegar por
  plan» y el tope de 2 agentes que se pusieron el 2026-09-26. Se mantiene el reparto de modelos de arriba.
  (Los PR #36 y #37 salieron por tramos antes de este cambio; el resto de la 05.2 sale ya junto.)

Las decisiones se registran en la tabla Key Decisions de `PROJECT.md`.
Decisiones que afectan al trabajo actual:
- 05.2-01: «pendiente de pago» se deriva (borrador + pago pendiente con `anuncio_id`); el índice único
  parcial `ux_pagos_anuncio_pendiente` garantiza en la base un solo pendiente por anuncio.
- 05.2-02: una sola `validarCamposAnuncio(c, plan, { completo })` para publicar y el borrador (completa
  exigirá lo mismo al pedir el pago en 05.2-03); un borrador responde el mismo 404 a quien no es su
  dueño y a un id inexistente, y ninguna ruta existente lo activa sin pasar por el pago.
- 05.2-03: el correo «ya está publicado» sale de `confirmarPago` (y de la ruta del importe cero con la
  misma función), no de la ruta que pide el pago: así lo reciben igual la transferencia y CardNet.

- **Regla de Victor, 2026-09-25 (modelos y ritmo):** fases 5 y 6 con perfil GSD «quality» (Opus en todo) y revisión completa al cerrar cada una. En cuanto se publique la fase 6: `model_profile` a «balanced» en `.planning/config.json` (Opus planifica, revisa y verifica; Sonnet ejecuta), commit, y avisar a Victor en una línea para que baje el chat principal de High a Medium. De la fase 7 en adelante, «balanced»; una fase que toque cobros, facturación o NCF vuelve a «quality» solo mientras dure *(sustituido el 2026-09-29: la ejecución es siempre Sonnet 5.5, también en esas fases)*. Nunca Haiku. Para ahorrar crédito: no releer ni reexplorar `.planning/` ya escrito, la revisión al cerrar una fase cubre solo lo que cambió esa fase, y nada de agentes para lo que se resuelve con unas pocas búsquedas.
- **Regla de Victor, 2026-09-25 (paralelismo):** ejecución automática sin luz verde entre tareas, planes ni fases. Se planifica por adelantado todo lo que se pueda contra las interfaces de las fases previas; dos fases independientes se ejecutan a la vez, cada una en su git worktree y su rama; nunca dos agentes ejecutores en la misma copia de trabajo. Se fusiona en orden del ROADMAP. Cada fase, antes de su PR: verificación GSD, revisión de código de lo que cambió, correcciones y todas las pruebas. Un PR por fase, fusión a `main` solo con CI en verde y comprobación del sitio en vivo.
- **Regla de Victor, 2026-09-25:** el 14 de octubre todo lo que depende de nosotros está terminado. Si algo retrasa el lanzamiento, que sea la afiliación de CardNet, nunca nuestro trabajo. Consecuencia: el código de CardNet se escribe, prueba y certifica dentro de v1 (Fase 6), aunque la afiliación no esté aprobada.
- **[05-01]** Con la transferencia encendida, `pagos.metodosDeCobro()` retira `demo`: toda compra con importe queda pendiente hasta que el personal la marque recibida. `db.aprobarPago` va con SAVEPOINT para poder ir dentro de `enNombreDe`; la emisión del comprobante queda fuera del envoltorio.
- **[05-02]** La ampliación cuya membresía ya no está viva responde 409 al marcarla recibida y solo se anula (D-07); la comprobación solo aplica a pagos pendientes, para no bloquear la re-emisión de un comprobante fallido. El importe cero no pasa por `procesadorDeCobro`. El aviso de arranque de la transferencia solo cuenta variables no vacías.
- **[05-03]** Un 202 (`pago.estado === 'pendiente'`) nunca se presenta como compra hecha: ni «Listo», ni vuelta al borrador, ni cupos repintados. `metodo` solo viaja si `/api/planes` lo ofrece; un pedido a RD$0 o una cuenta exenta siguen saliendo al instante. `destinoPropio()` impide pintar un `destino=javascript:`.
- **[05-04]** La consola confirma el importe y la referencia en la propia fila, nunca con `prompt()`. En Recibidos, un aprobado sin factura enseña «Emitir el comprobante» (la recuperación que pide el aviso de 05-02). Un recibo sin NCF se nombra como recibo, no como comprobante que falta.
- **[05-05]** El criterio 5 se prueba en CI con una organización nueva, para contar una factura y una fila de bitácora limpias. En las pruebas, los correos de la bandeja compartida se buscan por la referencia de la pasada (el NCF se repite en cada base nueva), y la búsqueda de teléfonos quita antes los NCF. La verificación humana ya no bloquea el cierre: lo automatizable se hace con puppeteer y lo visual pasa a la lista de Victor.
- **[05-REVIEW]** Revisión de la fase 5: 0 críticos, 4 bajos, todos corregidos («RD4,130» sin `$` en los recibos pendientes de Facturas, separación de «Pagos en espera» en el panel, dos comentarios fuera de sitio). Se cumplen todas las reglas fiscales y de CLAUDE.md.
- **Nube, Chrome como root:** las auditorías de puppeteer se corren con un envoltorio de Chrome en el scratchpad (`--no-sandbox`, y `--ignore-certificate-errors` para que la hoja de Google Fonts cruce el proxy TLS de la nube) vía `PUPPETEER_EXECUTABLE_PATH`, sin tocar `tools/`. Sin el segundo indicador, `auditar-publico` y `check` salen en rojo solo por Google Fonts.
- **Orden de fases fijado por Victor:** lanzamiento → transporte/financiamiento → lote del contador → deuda técnica. El roadmap lo respeta: fases 1-10 son v1, 11 es transporte/financiamiento, 12 el lote, 13 la deuda. Las fases 14-16 (inspección con informe, especificaciones e implementos filtrables, alertas) son v2 que no entraba en esos cuatro grupos y va detrás; su orden relativo puede cambiar cuando llegue el momento.
- **`auto_advance` en `false`:** Victor da luz verde a cada fase por separado, así que cada fase se cortó para entregar valor sin esperar a la siguiente.
- **Roadmap, Fase 1 primero:** hoy fusionar a `main` despliega a producción sin barrera de pruebas y hay una segunda persona empujando cambios. Cada día sin la barrera es un despliegue a ciegas.
- **Roadmap, Fase 2 antes de las pantallas nuevas:** el comprobador de contraste se cuelga de `npm run auditar`, que la Fase 1 mete en CI; así vigila las pantallas de las fases 4-10 desde el primer día en vez de tener que retocarlas después.
- **Roadmap, Fase 5 antes que la 6:** el cobro por transferencia es barato y quita la dependencia externa de la fecha firme. Tiene que estar antes de CardNet, no después.
- **Roadmap, ADMIN-05 en la Fase 4:** la bitácora de escrituras en nombre de otro se cimenta antes de cualquier acción en nombre de otro (fases 5 y 7), para no retro-instrumentar escrituras ya sueltas.
- **Lo que depende de un pago se entrega construido y apagado** tras un interruptor: ya funcionó con los SMS de Brevo y la clave de Anthropic, y aplica a CardNet y a la verificación por SMS.
- **Ejecución 01-01: la base desechable de CI va literal en `/tmp`, no con el contexto `runner`.** Ese contexto no existe en el `env` de un job —solo en el de un paso— y GitHub rechaza el archivo de flujo entero sin señalar dónde. Costó una pasada muerta; queda comentado en el YAML.
- **Ejecución 01-01: el sandbox de Chrome se habilita en el runner con `sysctl`,** no metiendo `--no-sandbox` en las herramientas de `tools/`. Esas herramientas también se corren en la máquina de casa, donde el sandbox tiene que seguir puesto.
- **Ejecución 01-01: la sintaxis de un flujo solo la valida GitHub.** No hay analizador de YAML en la máquina y no se puede añadir uno. Una revisión estructural hecha a mano dio «sin fallos» sobre un archivo que GitHub rechazó: para dar por bueno un cambio en `.github/workflows/` hay que empujar y mirar la pasada.
- **Ejecución 02-03: el comprobador de contraste nace en rojo a propósito.** Sale 1 sobre el CSS de hoy y lista los mismos números que midió el diagnóstico. Uno que sale verde sobre un código que sabemos roto no comprueba nada, así que ése es su criterio de aceptación; lo dejan en verde los planes 02-04 y 02-05.
- **[05.1-01]** `desglose(base)` devuelve `subtotal` = GRAVADO (base + ajuste); se conserva el nombre para que `pagos.subtotal`, `facturas.subtotal` y la tasa que deduce `emitirPorPago` cuadren sin tocarlos. Pesos enteros: ajuste e ITBIS se redondean una vez y total = subtotal + ITBIS por construcción. La tasa `0.03` solo se escribe en `assets/precios.js` (y su prueba).
- **[05.1-02]** `precio_pactado` es la BASE antes del ajuste (en pagos viejos, con `base` NULL, el subtotal): así renovar o ampliar al pactado no cobra el 3 % dos veces. `registrarCobro` lanza 500 si el cobro no sale entero de `precios.desglose`. El seed de planes se queda en 2000/3500; lo baja la migración `2026-09-precios-base`.
- **[05.1-04]** La sección 33 de `tools/probar-transferencia.js` demuestra los cuatro criterios de éxito de la fase 05.1 juntos en el camino de cobro real (transferencia): 1 Destacado de 30 días deja un pendiente de 3.889 con el desglose guardado, el correo dice el final sin nombrar base ni ajuste, marcar recibido emite un B02 que cuadra y anular un Premium (6.685) no gasta NCF. Solo se añadieron pruebas: no se tocó `tools/facturas.js` ni el cálculo de ITBIS/NCF.
- **[05.1-03]** Planes, panel, asistente y condiciones enseñan un único precio final «ITBIS incluido», sacado de `precioCompra`/`precios.desglose` (nunca una multiplicación aparte); el 3 % no se nombra en esas pantallas. La contratación sube a v2.1 (vigente 2026-09-26) para que se acepte de nuevo antes de pagar. La consola de pagos sí enseña base, ajuste, ITBIS y total; un pago anterior al desglose guardado sale «sin ajuste».
- **[05.2-06]** La tarea diaria `borradores` borra a los 30 días (valor por defecto, reversible: `DIAS_BORRADOR_ABANDONADO` en `tools/tareas.js`) los borradores sin pago `pendiente` ni `aprobado`, contando desde `COALESCE(actualizado, creado)`; la fila primero y los archivos después, y va antes de `huerfanos`. La prueba corre la tarea real en un proceso aparte porque `tareas.js` se ejecuta al requerirlo.
- [Phase 02]: .aviso__fotos entra en EXCEPCIONES de check-contraste (va sobre la foto, 9.01:1 a 18.91:1); .foto__sello sale por razón falsa

### Pending Todos

- Borrar `proximamente.html` y `vercel.json` (restos de Vercel; necesita el visto bueno de Victor).
- Retirar los worktrees locales ya fusionados (`TuEquipoRD-fase03`, `mercamaquinarias-fase04`).
- `tools/admin.js` (terminal) cambia el sello sin pasar por la bitácora: a la fase de deuda técnica.
- Nube: el proxy bloquea `mercamaquinarias.com`, así que el sitio en vivo solo se comprueba por el
  registro del job `desplegar` («Sitio arriba: <commit>»). Las auditorías tienen el puerto 8080 fijo;
  con varios worktrees se corren desde copias temporales con otro puerto.
- Desborde horizontal de `panel.html` a 390 px con un anuncio publicado (anterior a la fase 5): el
  `span.visualmente-oculto` de `.tabla-anuncios` escapa de `.tabla-envoltura`, que no tiene
  `position: relative`. Propuesto como tarea aparte; si no se hace antes, va a la fase de deuda técnica.
- `destino` sin validar en `assets/planes.js` (`atajo.href` y `location.href`), anterior a la fase 5:
  pasarlo por `destinoPropio()` en la fase de deuda técnica (hoy lo frena la CSP).

### Blockers/Concerns

- **Afiliación de CardNet sin iniciar.** Tarda 7-15 días hábiles más una certificación técnica obligatoria; desde el 2026-09-25 eso cae entre el 6 y el 16 de octubre. **El expediente tiene que entrar esta semana.** Es acción de Victor, no trabajo de una fase. Si no llega, se abre cobrando por transferencia (Fase 5).
- **Pregunta abierta de mayor impacto para CardNet:** confirmar que `DataDo.Invoice` es un número de orden del comercio y **no** el NCF de la DGII. Si exigieran el NCF ahí, el diseño de la Fase 6 cambia entero, porque reservar el NCF antes de cobrar es justo lo que las reglas fiscales del proyecto prohíben.
- **Créditos SMS de Brevo y clave de Anthropic pendientes de pago.** Afecta a la Fase 9 (verificación por SMS) y al asistente ya construido. Se entregan apagados.
- **Fechas de vencimiento de los NCF pendientes del contador.** Emitir desde una secuencia agotada o vencida es un error que el cliente no puede usar como crédito fiscal.
- **Droplet de 512 MB al 60 % de disco.** Techo real para fotos y video; ninguna fase debe empeorarlo.
- **Dos personas en el repositorio y `main` despliega solo.** Con el plan 01-01 ya no se despliega con las pruebas en rojo —el job `desplegar` lleva `needs: [pruebas, navegador]`—, pero **todavía se puede FUSIONAR un Pull Request en rojo**: la protección de rama es el plan `01-02` y solo Victor puede activarla en Settings → Branches, exigiendo las comprobaciones `pruebas` y `navegador`. Hasta entonces la red está a medio poner.

## Deferred Items

Todavía no hay hitos cerrados, así que no hay nada arrastrado.

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| *(ninguno)* | | | |

## Session Continuity

Last session: 2026-09-29 (nube)
Stopped at: 05.3 en producción; 05.4 y 12 con CONTEXT y RESEARCH; siguiente, planificar la 05.4
Resume file: .planning/STATE.md, sección «Para retomar»
