# Plan de publicidad de lanzamiento — 90 días

Escrito para que **Claude lo ejecute siguiendo este documento** en sesiones sucesivas. Victor solo pone
los fondos y da los accesos de §2. Cada sesión: leer este archivo y el «Registro» del final, hacer la
tarea de la semana que toque y anotar en el Registro lo hecho, lo gastado y lo aprendido.

## 0. Condiciones para arrancar (no se gasta un peso antes)

- [ ] El sitio cobra: `/api/planes` devuelve `"metodosPago":["transferencia"]` (o tarjeta).
- [ ] Hay al menos **15 equipos reales publicados** (un catálogo vacío quema el presupuesto de compradores).
- [ ] Existen la página de Facebook y la cuenta de Instagram, y las cuentas publicitarias de Meta y Google.
- [x] El seguimiento de origen (§5) está hecho (PR #211): consola → «Origen de las cuentas».

## 1. Objetivo y presupuesto

**Objetivo de los 90 días:** 120 publicaciones pagadas (particulares + capacidad de dealers), 10 dealers
con capacidad contratada y 15,000 visitas al catálogo.

**Presupuesto total: RD$122,000** (≈ US$1,940 a RD$63), repartido así:

| Mes | Foco | Meta (Facebook + Instagram) | Google Search | YouTube | Total |
|---|---|---|---|---|---|
| 1 | Vendedores (oferta) | RD$25,000 | RD$12,000 | — | **RD$37,000** |
| 2 | Vendedores + compradores | RD$25,000 | RD$15,000 | RD$5,000 | **RD$45,000** |
| 3 | Lo que funcionó | RD$22,000 | RD$14,000 | RD$4,000 | **RD$40,000** |

Herramientas: Claude escribe todos los textos, guiones y los informes (sin costo extra). Para imágenes y
videos con IA basta un plan gratuito (Canva, CapCut o similar); si Victor quiere más calidad, un plan
pago de ~US$15/mes, fuera de este presupuesto. Fotos reales de equipos del catálogo (con permiso del
anunciante) rinden más que las generadas: se usan primero. La voz de los videos se hace con
ElevenLabs (plan Starter, ~US$5/mes: el gratuito no permite uso comercial) y se monta en CapCut.

**Tono de los anuncios (Victor, 2026-12-21): llamativos, nunca cursis.** Nada de frases de tarjeta
de felicitación ("tu sueño", "juntos construimos", "con el corazón"), ni música melosa, ni familias
sonriendo. Sí: la máquina en grande, el precio o el dato que importa en el primer segundo, frases
cortas y directas, contraste fuerte, ritmo rápido y una sola llamada a la acción.

**Topes de seguridad (Claude los respeta sin preguntar):**
- Nunca más de **RD$1,500 por día** sumando todas las campañas.
- Si el costo por publicación pagada pasa de **RD$1,800** dos semanas seguidas, se pausa la campaña de
  vendedores y se avisa a Victor (el Estándar vale RD$2,188: por encima de eso se pierde dinero).
- Cualquier gasto fuera de esta tabla, o subir un mes más de un 10 %, se le pregunta a Victor antes.

## 2. Accesos que Victor tiene que dar (una sola vez)

1. **Meta:** en Business Manager, crear un *usuario del sistema* con rol de anunciante sobre la cuenta
   publicitaria y la página, generar su token con permisos `ads_management` y `pages_read_engagement`, y
   pegarlo en el formulario seguro que Claude abre (`request_credential` para `graph.facebook.com`).
   Nunca en el chat.
2. **Google Ads:** dar acceso de «Estándar» a la cuenta y crear credenciales de la API de Google Ads
   (token de desarrollador + OAuth); igual, por el formulario seguro para `googleads.googleapis.com`.
3. Permitir esos dos dominios en el entorno de la nube (Claude lo pide con la herramienta de entorno).
4. La tarjeta de la empresa queda cargada en cada cuenta publicitaria: **Claude nunca toca medios de pago**.

Sin estos accesos, Claude prepara todo (textos, piezas, estructura, públicos) y Victor lo sube a mano
siguiendo la hoja de cada semana; el resto del plan no cambia.

## 3. Mensajes (reglas que no se rompen)

- Precios solo los del sitio: «desde RD$2,188 por publicación de 30 días, ITBIS incluido». Nada de
  promociones inventadas (`.planning/research/modelo-comercial.md`).
- **Ningún número de teléfono** en los anuncios: todo lleva al sitio (soporte solo por correo y asistente).
- Nada de «vende en horas» ni cifras de visitas que no tengamos: decir lo que es verdad (verificación de
  teléfonos, horas de uso, filtros, alertas).

**Oferta de lanzamiento (Victor, 2026-12-21): es el gancho del mes 1.** Publicar en el plan Estándar
no cuesta nada desde el día del lanzamiento y durante un mes (la fecha de fin la fija el sitio, en
`planes.promo_hasta`; los anuncios dicen la misma fecha y ni un día más). Todas las piezas de vendedores
del mes 1 abren con ella y llevan la fecha de cierre para crear urgencia:
- «Publique su equipo GRATIS. Solo hasta el [fecha]. MercaMaquinarias.com»
- «Su excavadora parada no le paga nada. Publíquela gratis este mes.»
- «Primer mes: publicar no cuesta nada. Después, desde RD$2,188.»
Cuando la oferta termine, las piezas que la mencionan se apagan ese mismo día.

**Vendedores (mes 1 y 2):**
- «¿Tiene una excavadora, un volteo o una retro parada? Publíquela donde la buscan los contratistas.
  Horas de uso, fotos, video y su teléfono verificado. Desde RD$2,188.»
- «Dealers: capacidad de publicaciones, panel con vistas y clics, y su propia página. De cada cinco
  publicaciones activas, una no se cobra.»
- «Hecho para maquinaria, no para carros: aquí nadie le pregunta cuántas puertas tiene su retroexcavadora.»

**Compradores (mes 2 y 3):**
- «Excavadoras, cargadores, volteos y grúas en RD, con horas de uso y teléfono verificado.»
- «Guarde su búsqueda y le avisamos cuando entre el equipo que busca.»
- «Filtre por permuta, ITBIS incluido y ‘ya en el país’.»

## 4. Campañas

**Meta (Facebook + Instagram), solo República Dominicana, 25–65 años:**
- *Vendedores:* intereses construcción, maquinaria pesada, Caterpillar, John Deere, agricultura,
  transporte de carga, contratistas; administradores de páginas de negocios de construcción. Objetivo:
  tráfico a `publicar.html?utm_source=meta&utm_campaign=vendedores`. 3 piezas (foto de equipo real,
  carrusel de categorías, video de 15 s).
- *Dealers:* mismos intereses + dueños de pequeñas empresas; a `planes.html?utm_source=meta&utm_campaign=dealers`.
- *Compradores (desde el mes 2):* constructoras, ingenieros civiles, agricultores, transportistas;
  a `equipos.html` o a una categoría con inventario. *Retargeting* de quien visitó el sitio (cuando haya
  público suficiente).

**Google Search** (concordancia de frase, RD):
- Vendedores: «vender excavadora», «vender maquinaria pesada», «publicar equipo pesado», «vender camión volteo».
- Compradores: «excavadora usada en venta», «retroexcavadora en venta RD», «volteo en venta», «grúa en
  venta santo domingo», «maquinaria pesada usada».
- Negativas: «alquiler de carros», «juguete», «empleo», «curso», «repuestos» (hasta que haya repuestos).

**YouTube (mes 2 y 3):** videos cortos (Shorts/in-stream) de equipos reales funcionando, con el código
del anuncio en pantalla («búsquelo con #XXXXXXXX»).

**Sin pago (Victor o Claude preparan el texto):** grupos de Facebook de maquinaria y construcción de RD,
contacto directo a 30 dealers por correo con una invitación (Claude redacta la lista de correos y el
mensaje; Victor envía desde su correo).

## 5. Medición

- Antes de arrancar, Claude añade al sitio el **registro del origen** (`utm_source`/`utm_campaign` al
  crear la cuenta y al pagar) y una tabla en la consola: cuentas, publicaciones pagadas y RD$ por origen.
  Sin píxeles de terceros: no hace falta tocar la política de privacidad.
- Indicadores semanales: gasto, clics, costo por clic, cuentas nuevas, **publicaciones pagadas**, costo
  por publicación pagada, dealers nuevos.

## 6. Calendario semana a semana

| Semana | Tarea de Claude |
|---|---|
| 0 | ~~Registro de origen en el sitio~~ (hecho, PR #211). Escribir las piezas del mes 1 y la lista de 30 dealers. Pedir accesos de §2. |
| 1 | Crear campañas de vendedores y dealers en Meta (RD$800/día) y Google (RD$400/día). Correo a dealers. |
| 2 | Primera revisión: apagar anuncios con CTR < 0.8 % tras 1,000 impresiones; duplicar el mejor. |
| 3–4 | Mover presupuesto hacia lo que da publicaciones pagadas. Informe del mes 1 a Victor. |
| 5 | Piezas de compradores (con equipos reales del catálogo). Arrancar compradores en Meta y Google; YouTube. |
| 6–8 | Revisión semanal; retargeting cuando haya ≥1,000 visitantes. Informe del mes 2. |
| 9–12 | Solo lo rentable. Informe final con lo aprendido y propuesta para el trimestre siguiente. |

Cada lunes Claude manda a Victor un resumen corto (gasto, publicaciones pagadas, costo por publicación,
qué se apagó y por qué) a `gerencia@inversionesxzt.com` con copia aparte a `facturacion@mercamaquinarias.com`.

## Registro

| Fecha | Qué se hizo | Gasto acumulado | Notas |
|---|---|---|---|
| 2026-12-01 | Plan escrito. Bloqueado por §0 (el sitio no cobra todavía). | RD$0 | — |
