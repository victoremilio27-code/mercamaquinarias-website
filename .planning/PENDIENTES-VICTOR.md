# Lo que le falta a Victor para tener la página hábil (2026-12-01)

Estado comprobado en vivo hoy: el sitio responde, `/api/salud` da `ok`, hay **1 anuncio publicado** y
`/api/planes` devuelve **`"metodosPago": []`**: **nadie puede pagar**, así que nadie puede publicar.
Desde el 2026-11-30 terminó la promoción y el Estándar cuesta RD$2,188, de modo que ya ni el plan gratis
sirve para publicar.

## A. Facturación electrónica (e-CF): qué pasa y qué hacer

**Qué está pasando (noticias del 11 al 17 de noviembre de 2026):**
- El plazo de los micro, pequeños y no clasificados venció el **15 de noviembre** (ya era una prórroga de
  seis meses, Aviso 06-26). Más del 52 % no había terminado de incorporarse.
- Hubo quejas públicas de fallas (comercios que no podían facturar); la DGII **negó** fallas en su
  infraestructura y dijo que la recepción y validación de e-CF seguía disponible.
- Tras protestas de comerciantes, el **17 de noviembre** la DGII anunció, por instrucción del Poder
  Ejecutivo, una **nueva ampliación** para micro y pequeños, **sin multas ni bloqueos por ahora**, y que
  comunicaría los detalles (quién entra y hasta cuándo) a más tardar el **30 de noviembre**. No encontré
  ese comunicado: hay que confirmarlo en dgii.gov.do o con el contador.

**Soluciones, de la más barata a la más robusta:**
1. **Facturador Gratuito de la DGII** (oficina virtual): RD$0, para quien emite **hasta ~150 facturas al
   mes** y no es gran contribuyente. Es manual: una factura por cobro. Sirve para el arranque.
2. **Proveedor de servicios de facturación electrónica autorizado** (hay decenas en el listado de la
   DGII; Alegra, entre otros): suscripción mensual; algunos tienen API para emitir automáticamente desde
   el sitio. Cuando los cobros pasen de ~150/mes, conviene conectar el sitio a uno (lo programo yo; es un
   cambio fiscal, va con pruebas primero).
3. Si el sistema de la DGII o del proveedor falla un día: la normativa del e-CF prevé un procedimiento
   de **contingencia** para emitir y transmitir después (confirmar los pasos con el contador o el
   proveedor). No hace falta dejar de cobrar.

**Lo que ya cambió en el sitio hoy:** se quitaron los avisos de NCF (correo diario, aviso URGENTE de B01,
panel de secuencias de la consola y su sección del informe). Las empresas con RNC ya pueden pagar aunque
no haya B01 (antes recibían un error, y desde que vencieron los rangos el 30-11 ninguna podía). El sitio
emite un **recibo** que dice que el e-CF llega aparte. **Por cada recibo, alguien tiene que emitir el e-CF
en el Facturador o el proveedor** (E31 si el cliente dio RNC, E32 si no): la consola de comprobantes los
lista con razón social, RNC y monto.

**No hace falta buscar otra forma de cobrar por culpa del e-CF:** cobrar y facturar son cosas separadas.
Las formas de cobro son las de abajo.

## B. Cobro: el bloqueante

| Opción | Estado en el sitio | Lo que hace falta |
|---|---|---|
| **Transferencia bancaria** | Construida y probada | Poner las cinco variables `MERCA_TRANSFERENCIA_*` en `/etc/mercamaquinarias.env` del VPS y reiniciar (`deploy/README.md` §10b). **Con esto el sitio cobra hoy mismo.** |
| **CardNet** (tarjeta) | Construida, probada contra un doble, apagada | Afiliación de comercio electrónico, llaves de laboratorio, certificación, después llaves de producción (§10c) |
| **Azul** (Banco Popular) | No construida | Alternativa si CardNet se demora: afiliación de comercio electrónico. Integrarla me lleva unos días; el patrón de CardNet sirve |
| PayPal | No construida | Poco usado en el país para pagos en pesos; no lo recomiendo como primero |

Comisión típica de tarjeta en RD: entre ~2 % y ~4 % según el giro (cifras gremiales; pedir el tarifario
por escrito).

## C. Gestiones (sin costo, solo Victor puede)

1. **Transferencia en el VPS** (punto B). Es lo único que bloquea el lanzamiento.
2. En el VPS: copiar `deploy/nginx.conf` y recargar nginx (videos de hasta 25 MB); confirmar
   `systemctl list-timers 'mercamaquinarias*'` y `nginx -T` para cerrar #169 y #170.
3. **e-CF:** con el contador, confirmar si la empresa entra en la ampliación y qué sistema usa
   (Facturador Gratuito o proveedor), y quién emite el e-CF de cada recibo del sitio.
4. **Buzones:** crear `legal@mercamaquinarias.com` (lo cita `legal.html` y no existe) y comprobar que
   `hola@`, `ayuda@`, `ventas@`, `publicidad@`, `facturacion@` reciben y alguien los lee.
5. **GitHub:** proteger `main` (Settings → Branches → exigir `pruebas` y `navegador`).
6. **DigitalOcean:** activar los Backups del droplet.
7. **Correo real:** `node tools/probar-correo.js <su correo>` en el servidor debe decir `brevo`.
8. **Redes sociales:** crear la página de Facebook y la cuenta de Instagram de MercaMaquinarias (el pie
   las mostrará solas al ponerlas en `assets/redes.js`). Son obligatorias para anunciarse en Meta.
9. **Cuentas de publicidad** (para el plan de publicidad): Meta Business Manager + cuenta publicitaria, y
   Google Ads, con la tarjeta de la empresa. Después me da acceso (ver `PLAN-PUBLICIDAD.md` §2).
10. Decisiones pendientes de la auditoría (#177): editar un anuncio activo, cancelar una transferencia
    pedida y no pagada, «vendido» con franja o 404, FISCAL-3.

## D. Pagos (lo que cuesta dinero)

Montos orientativos: confirmar el precio vigente en cada proveedor.

| Concepto | Cuándo | Monto aproximado | ¿Bloquea? |
|---|---|---|---|
| VPS DigitalOcean (ya pagado mes a mes) | Mensual | El plan actual | Sí, si se deja de pagar |
| Backups de DigitalOcean | Mensual | +20 % del precio del droplet | No, pero muy recomendado |
| Dominio mercamaquinarias.com | Anual | ~US$10–15 | Sí, al vencer |
| Cloudflare | — | Gratis | — |
| Brevo correo | Mensual | Gratis hasta 300 correos/día; plan pago si se pasa | No al inicio |
| Créditos SMS de Brevo (verificar celulares por SMS) | Por uso | Unos centavos de dólar por SMS | No (va apagado; hoy se verifica por correo) |
| Clave de Anthropic (asistente del sitio) | Mensual | ~US$10–30 con tope de gasto | No (sin clave el asistente se apaga solo) |
| Afiliación CardNet o Azul | Única + comisión | Según contrato; ~2–4 % por cobro | No, si hay transferencia |
| Facturación electrónica | Mensual | RD$0 con el Facturador Gratuito; suscripción si se usa proveedor | Obligación fiscal |
| Certificado digital para e-CF | Anual | Según la entidad certificadora (la DGII anunció opciones gratuitas el primer año) | Obligación fiscal |
| Campaña de publicidad | 90 días | RD$122,000 (ver `PLAN-PUBLICIDAD.md`) | No, pero sin ella no hay tráfico |

## Orden recomendado

1. Transferencia en el VPS → el sitio cobra.
2. e-CF resuelto con el contador → cada cobro tiene su factura.
3. Publicar 10–20 equipos reales (los suyos, conocidos, dealers amigos) para que el catálogo no esté vacío.
4. Redes y cuentas de publicidad → arranca la campaña.
5. CardNet o Azul en cuanto llegue la afiliación.
