/**
 * db.js — acceso a datos sobre node:sqlite. Sin dependencias.
 *
 * Aquí vive TODO el SQL del proyecto. La API (tools/api.js) llama a
 * estas funciones y nunca escribe una consulta: si mañana se cambia
 * SQLite por PostgreSQL, se reescribe este archivo y nada más.
 *
 * El archivo de base de datos se crea solo en db/mercamaquinarias.db
 * la primera vez que arranca el servidor.
 */

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('fs');
const taxonomia = require('../assets/taxonomia.js');
const precios = require('../assets/precios.js');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');
const CARPETA = path.join(RAIZ, 'db');
const ARCHIVO = process.env.MERCA_DB || path.join(CARPETA, 'mercamaquinarias.db');

let db;

function abrir() {
  if (db) return db;
  fs.mkdirSync(CARPETA, { recursive: true });
  db = new DatabaseSync(ARCHIVO);
  /* El sitio y las tareas de mantenimiento escriben la misma base.
     Sin esto, una escritura que coincida con el respaldo de las 5:00
     devuelve SQLITE_BUSY al instante y el visitante ve un 500. Con
     cinco segundos de espera, la inmensa mayoría se resuelve sola. */
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(fs.readFileSync(path.join(CARPETA, 'schema.sql'), 'utf8'));
  migrar();
  return db;
}

/* Migraciones para bases que ya existen. schema.sql crea lo que falta
   con IF NOT EXISTS, pero no añade columnas a tablas ya creadas: eso
   se hace aquí. Cada entrada se aplica una vez y queda anotada.

   Añadir siempre al final y no reescribir las anteriores: una base en
   producción ya las aplicó. */

/* Fin de la promoción de lanzamiento del nivel Estándar. Cuando la
   fecha pase, los planes vuelven solos a su tarifa sin tocar código:
   el importe se calcula contra ella en cada cobro. */
const PROMO_LANZAMIENTO = process.env.MERCA_PROMO_HASTA || '2026-11-30';

const MIGRACIONES = [
  ['2026-08-sucursales-contacto', [
    'ALTER TABLE sucursales ADD COLUMN horario TEXT',
    'ALTER TABLE sucursales ADD COLUMN whatsapp TEXT',
  ]],
  // La promoción de lanzamiento pasa a la base. Antes vivía en
  // assets/data.js, de modo que el navegador anunciaba el plan
  // Estándar sin costo y el servidor cobraba los RD$2,000 igual.
  ['2026-08-promociones', [
    'ALTER TABLE planes ADD COLUMN precio_promocional INTEGER',
    'ALTER TABLE planes ADD COLUMN promo_hasta TEXT',
    `UPDATE planes SET precio_promocional = 0, promo_hasta = '${PROMO_LANZAMIENTO}'
       WHERE nivel = 'estandar'`,
  ]],
  // El alta de dealer pasa por revisión de un administrador. Las
  // empresas que ya estaban publicadas antes de esta regla se dan por
  // aprobadas: llevaban su perfil visible y quitárselo de golpe sería
  // sacarlas del directorio sin aviso.
  ['2026-08-revision-dealers', [
    "ALTER TABLE usuarios ADD COLUMN es_admin INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE organizaciones ADD COLUMN estado_revision TEXT NOT NULL DEFAULT 'no_aplica'",
    "UPDATE organizaciones SET estado_revision = 'aprobada' WHERE tipo = 'dealer'",
    'CREATE INDEX IF NOT EXISTS ix_org_revision ON organizaciones (estado_revision)',
  ]],
  // Marcas de los avisos ya enviados. Guardar la fecha en vez de un
  // 0/1 permite saber cuándo se avisó, que es lo que se mira cuando
  // alguien dice que no le llegó nada.
  ['2026-08-avisos-vencimiento', [
    'ALTER TABLE anuncios ADD COLUMN aviso_por_vencer TEXT',
    'ALTER TABLE anuncios ADD COLUMN aviso_vencido TEXT',
  ]],

  /* Índices de ordenación del catálogo.

     Medido sobre 20.000 anuncios activos: el orden por fecha pasaba de
     13,2 ms a 0,01 ms y el orden por precio de 10,8 ms a 0,01 ms. Sin
     ellos, cada carga del catálogo ordenaba en memoria el conjunto
     entero de resultados antes de quedarse con 24.

     El orden por defecto ('destacados') sigue necesitando una
     ordenación temporal —su primera clave es una expresión que depende
     de la hora, y eso no se puede indexar— pero baja de 11,4 a 8,9 ms
     porque la segunda clave ya viene ordenada. Se acepta: evitarlo
     exigiría ordenar por destacado_hasta a secas, que colocaría los
     destacados YA VENCIDOS por encima de los anuncios normales.

     No se indexan los órdenes por uso: su primera clave también es una
     expresión, `(uso_unidad <> 'h')`, que separa horómetros de
     kilómetros. */
  ['2026-08-indices-catalogo', [
    'CREATE INDEX IF NOT EXISTS ix_anuncios_recientes ON anuncios (estado, publicado DESC)',
    'CREATE INDEX IF NOT EXISTS ix_anuncios_precio ON anuncios (estado, precio, publicado DESC)',
    'CREATE INDEX IF NOT EXISTS ix_anuncios_anio ON anuncios (estado, anio, publicado DESC)',
  ]],

  /* Índices sobre columnas de clave foránea.

     SQLite no los crea solo. Sin ellos, borrar una fila padre recorre
     la tabla hija entera para resolver el ON DELETE, y con el catálogo
     crecido eso convierte «dar de baja una cuenta» o «eliminar una
     sucursal» en un recorrido completo de anuncios.

     Se indexan las que cuelgan de algo que de verdad se borra. Quedan
     fuera a propósito `suscripciones.plan_id` y `pagos.metodo_pago_id`:
     planes y métodos de pago son datos de referencia que no se
     eliminan, y un índice que nunca se usa solo encarece cada
     escritura. */
  /* Taxonomía jerárquica: categoría → subcategoría → marca → modelo.
     `subcategoria` pasa de guardar el nombre visible a guardar el id,
     que es lo que permite renombrar «Camión volteo» sin tocar los
     anuncios ya publicados. La categoría `volteos` se reparte: los
     camiones de carretera pasan a `camiones` y las subcategorías se
     remapean una a una.

     Tren motriz solo para vehículos de carretera. */
  ['2026-08-taxonomia-jerarquica', [
    'ALTER TABLE anuncios ADD COLUMN motor_marca TEXT',
    'ALTER TABLE anuncios ADD COLUMN motor_modelo TEXT',
    'ALTER TABLE anuncios ADD COLUMN transmision_marca TEXT',
    'ALTER TABLE anuncios ADD COLUMN transmision_modelo TEXT',

    "UPDATE anuncios SET categoria = 'camiones' WHERE categoria = 'volteos'",

    // Nombres antiguos → ids nuevos.
    "UPDATE anuncios SET subcategoria = 'exc-mini' WHERE subcategoria LIKE 'Miniexcavadora%'",
    "UPDATE anuncios SET subcategoria = 'exc-mediana' WHERE subcategoria LIKE 'Excavadora mediana%'",
    "UPDATE anuncios SET subcategoria = 'exc-pesada' WHERE subcategoria LIKE 'Excavadora pesada%'",
    "UPDATE anuncios SET subcategoria = 'exc-ruedas' WHERE subcategoria LIKE 'Excavadora de ruedas%'",
    "UPDATE anuncios SET subcategoria = 'exc-demolicion' WHERE subcategoria LIKE 'Excavadora de demolici%'",
    "UPDATE anuncios SET subcategoria = 'exc-anfibia' WHERE subcategoria LIKE 'Excavadora anfibia%'",
    "UPDATE anuncios SET subcategoria = 'retro-4x2' WHERE subcategoria LIKE 'Retroexcavadora 4x2%'",
    "UPDATE anuncios SET subcategoria = 'retro-4x4' WHERE subcategoria LIKE 'Retroexcavadora 4x4%'",
    "UPDATE anuncios SET subcategoria = 'retro-extensible' WHERE subcategoria LIKE 'Retroexcavadora con brazo%'",
    "UPDATE anuncios SET subcategoria = 'retro-4x4' WHERE subcategoria LIKE 'Retroexcavadora con martillo%'",
    "UPDATE anuncios SET subcategoria = 'car-ruedas' WHERE subcategoria LIKE 'Cargador frontal%'",
    "UPDATE anuncios SET subcategoria = 'car-mini' WHERE subcategoria LIKE 'Minicargador%'",
    "UPDATE anuncios SET subcategoria = 'car-oruga' WHERE subcategoria LIKE 'Cargador de oruga%'",
    "UPDATE anuncios SET subcategoria = 'car-telescopico' WHERE subcategoria LIKE 'Manipulador telesc%'",
    "UPDATE anuncios SET subcategoria = 'cam-volteo' WHERE subcategoria LIKE 'Camión volteo%'",
    "UPDATE anuncios SET subcategoria = 'cam-articulado' WHERE subcategoria LIKE 'Volteo articulado%'",
    "UPDATE anuncios SET subcategoria = 'cam-rigido' WHERE subcategoria LIKE 'Volteo rígido%'",
    "UPDATE anuncios SET subcategoria = 'cam-cabezote' WHERE subcategoria LIKE 'Cabezote%'",
    "UPDATE anuncios SET subcategoria = 'grua-camion' WHERE subcategoria LIKE 'Grúa telesc%'",
    "UPDATE anuncios SET subcategoria = 'grua-todoterreno' WHERE subcategoria LIKE 'Grúa todo terreno%'",
    "UPDATE anuncios SET subcategoria = 'grua-oruga' WHERE subcategoria LIKE 'Grúa sobre oruga%'",
    "UPDATE anuncios SET subcategoria = 'grua-articulada' WHERE subcategoria LIKE 'Grúa articulada%'",
    "UPDATE anuncios SET subcategoria = 'grua-torre' WHERE subcategoria LIKE 'Torre grúa%'",
    "UPDATE anuncios SET subcategoria = 'elev-canasto', categoria = 'elevacion' WHERE subcategoria LIKE 'Canasto elevador%'",
    "UPDATE anuncios SET subcategoria = 'comp-liso' WHERE subcategoria LIKE 'Rodillo vibratorio%'",
    "UPDATE anuncios SET subcategoria = 'comp-pata' WHERE subcategoria LIKE 'Rodillo pata%'",
    "UPDATE anuncios SET subcategoria = 'comp-neumatico' WHERE subcategoria LIKE 'Rodillo neum%'",
    "UPDATE anuncios SET subcategoria = 'comp-asfalto' WHERE subcategoria LIKE 'Compactadora de asfalto%'",
    "UPDATE anuncios SET subcategoria = 'comp-manual' WHERE subcategoria LIKE 'Compactadora manual%'",
    "UPDATE anuncios SET subcategoria = 'mont-combustion' WHERE subcategoria LIKE 'Montacargas de combusti%'",
    "UPDATE anuncios SET subcategoria = 'mont-electrico' WHERE subcategoria LIKE 'Montacargas el%'",
    "UPDATE anuncios SET subcategoria = 'mont-todoterreno' WHERE subcategoria LIKE 'Montacargas todo terreno%'",
    "UPDATE anuncios SET subcategoria = 'gen-diesel' WHERE subcategoria LIKE 'Planta el%di%'",
    "UPDATE anuncios SET subcategoria = 'gen-portatil' WHERE subcategoria LIKE 'Generador port%'",
    "UPDATE anuncios SET subcategoria = 'gen-compresor' WHERE subcategoria LIKE 'Compresor%'",
  ]],

  /* Cuentas internas que publican sin pagar: las de los socios.
     Va en la organización y no en el usuario porque quien contrata y
     factura es la empresa, no la persona que pulsa el botón.
     Se concede desde tools/admin.js, nunca desde una pantalla. */
  ['2026-08-exencion-pago', [
    'ALTER TABLE organizaciones ADD COLUMN exenta_pago INTEGER NOT NULL DEFAULT 0',
  ]],

  // Las fotos pasan a disco y la base guarda la ruta. La miniatura es
  // nueva; las filas antiguas se quedan con NULL y el código cae en
  // `url` cuando falta, así que nada se rompe mientras se migran.
  ['2026-08-fotos-miniatura', [
    'ALTER TABLE anuncio_fotos ADD COLUMN miniatura TEXT',
  ]],

  ['2026-08-indices-foraneas', [
    'CREATE INDEX IF NOT EXISTS ix_anuncios_usuario ON anuncios (usuario_id)',
    'CREATE INDEX IF NOT EXISTS ix_anuncios_sucursal ON anuncios (sucursal_id)',
    'CREATE INDEX IF NOT EXISTS ix_anuncios_suscripcion ON anuncios (suscripcion_id)',
    'CREATE INDEX IF NOT EXISTS ix_codigos_usuario ON codigos (usuario_id)',
    'CREATE INDEX IF NOT EXISTS ix_pagos_suscripcion ON pagos (suscripcion_id)',
    'CREATE INDEX IF NOT EXISTS ix_solicitudes_usuario ON solicitudes_dealer (usuario_id)',
    'CREATE INDEX IF NOT EXISTS ix_solicitudes_revisor ON solicitudes_dealer (revisada_por)',
  ]],

  /* ── Se vende capacidad, no anuncios sueltos ──────────────
     Antes el plan se pegaba al anuncio en el momento de publicarlo y
     ahí se quedaba para siempre. Quien compraba "Múltiple Destacados"
     y ya tenía un equipo en Estándar no podía moverlo: el cupo que
     había pagado estaba al lado, libre, y era inalcanzable.

     Ahora se compran CUPOS de un nivel. El cupo es de la organización
     y el anunciante decide a qué equipo se lo pone.

     El catálogo se reduce de seis planes a tres niveles. Los
     "múltiples" eran el mismo nivel con otra cantidad, y la cantidad
     pasa a ser un número que se elige al contratar.

     NADA DE LO YA PAGADO SE PIERDE. Las suscripciones vivas se pasan
     al nivel equivalente conservando su cupo y su fecha de fin:
     quien compró cinco Destacados sigue con cinco Destacados. Los
     planes viejos no se borran —las suscripciones apuntan a ellos y
     guardan las condiciones que se pactaron—, solo se retiran del
     catálogo con activo = 0. */
  ['2026-08-membresias-por-cupos', [
    'ALTER TABLE suscripciones ADD COLUMN dias_ciclo INTEGER',

    // El nivel ya no trae cantidad: la cantidad es de la suscripción.
    'UPDATE planes SET anuncios_incluidos = NULL WHERE id IN (\'estandar\', \'destacado\')',

    `INSERT OR IGNORE INTO planes
       (id, nombre, nivel, modalidad, precio, anuncios_incluidos, fotos_maximas,
        destacado, perfil_publico, solo_dealer, orden)
     VALUES ('premium', 'Premium', 'premium', 'vigencia', 5500, NULL, 30, 1, 1, 0, 3)`,

    "UPDATE planes SET orden = 2 WHERE id = 'destacado'",

    // Fuera del catálogo, no de la base.
    `UPDATE planes SET activo = 0
       WHERE id IN ('multi-estandar', 'multi-destacado', 'dealer', 'dealer-premium')`,

    /* Las suscripciones vivas se llevan al nivel equivalente. El cupo
       que ya tenían se respeta tal cual; el precio pactado tampoco se
       toca, porque es lo que se cobró. */
    `UPDATE suscripciones SET plan_id = 'estandar'
       WHERE plan_id = 'multi-estandar' AND estado = 'activa'`,
    `UPDATE suscripciones SET plan_id = 'destacado'
       WHERE plan_id = 'multi-destacado' AND estado = 'activa'`,
    `UPDATE suscripciones SET plan_id = 'premium'
       WHERE plan_id IN ('dealer', 'dealer-premium') AND estado = 'activa'`,

    /* Las que se vendieron sin límite se quedan SIN LÍMITE. Es lo que
       se pagó. Ponerles como tope los anuncios que ya sostienen las
       dejaría llenas el mismo día de la migración, sin sitio para
       publicar nada más: sería quitarles algo que compraron. Cuando
       ese ciclo termine, renovarán ya con cupos.

       `anuncios_incluidos IS NULL` significa sin límite en todo el
       código nuevo, así que no hay nada que convertir. */

    /* Duración del ciclo, deducida de las fechas para las que ya
       existen. Las de membresía no tenían fin; se les da 30 días para
       que el prorrateo tenga contra qué calcular. */
    `UPDATE suscripciones SET dias_ciclo = CASE
        WHEN fin IS NULL THEN 30
        WHEN CAST(julianday(fin) - julianday(inicio) AS INTEGER) > 45 THEN 60
        ELSE 30 END
       WHERE dias_ciclo IS NULL`,

    'CREATE INDEX IF NOT EXISTS ix_susc_org_activa ON suscripciones (organizacion_id, estado, plan_id)',
  ]],

  /* Un cuarto espacio publicitario: el bloque de la portada donde
     estaba la calculadora de financiamiento. La herramienta sigue en
     financiamiento.html, con su enlace en el menú; lo que se retira es
     el sitio que ocupaba en la portada, que rinde más vendido.

     `espacio` tiene un CHECK y SQLite no deja añadirle un valor con
     ALTER TABLE, así que la tabla se rehace. Es la vía normal aquí:
     no la referencia nadie y las campañas se copian tal cual. */
  ['2026-08-espacio-bloque', [
    `CREATE TABLE publicidad_nueva (
       id          TEXT PRIMARY KEY,
       espacio     TEXT NOT NULL CHECK (espacio IN ('superior', 'lateral-izq', 'lateral-der', 'bloque')),
       nombre      TEXT NOT NULL,
       anunciante  TEXT,
       imagen      TEXT NOT NULL,
       enlace      TEXT,
       alt         TEXT NOT NULL,
       desde       TEXT,
       hasta       TEXT,
       activo      INTEGER NOT NULL DEFAULT 1,
       orden       INTEGER NOT NULL DEFAULT 0,
       impresiones INTEGER NOT NULL DEFAULT 0,
       clics       INTEGER NOT NULL DEFAULT 0,
       creado      TEXT NOT NULL,
       actualizado TEXT
     )`,
    `INSERT INTO publicidad_nueva
       (id, espacio, nombre, anunciante, imagen, enlace, alt, desde, hasta,
        activo, orden, impresiones, clics, creado, actualizado)
     SELECT id, espacio, nombre, anunciante, imagen, enlace, alt, desde, hasta,
        activo, orden, impresiones, clics, creado, actualizado FROM publicidad`,
    'DROP TABLE publicidad',
    'ALTER TABLE publicidad_nueva RENAME TO publicidad',
    // DROP TABLE se llevó el índice por delante: se rehace igual que en
    // schema.sql, para que una base migrada y una recién creada tengan
    // exactamente los mismos índices.
    'CREATE INDEX IF NOT EXISTS ix_publicidad_espacio ON publicidad (espacio, activo, orden)',
  ]],

  /* Ajustes del sitio: pares clave/valor que el equipo cambia desde
     /admin.html. Nace para la fotografía del héroe de la portada. */
  ['2026-08-ajustes', [
    `CREATE TABLE IF NOT EXISTS ajustes (
       clave       TEXT PRIMARY KEY,
       valor       TEXT,
       actualizado TEXT NOT NULL
     )`,
  ]],

  /* Alquiler por TIPO de equipo, y solicitudes que llegan de verdad.

     Dos cosas que iban juntas:

     · Los formularios de alquiler, transporte e importación no
       mandaban nada. Pintaban un resumen y le pedían al cliente que lo
       copiara a WhatsApp. Quien no lo copiaba se perdía, y encima sin
       dejar rastro de cuántos se perdían.

     · La flota se anunciaba como máquinas concretas —«Clase CAT 320»—
       cuando lo que se alquila es una excavadora de veinte toneladas y
       se entrega la que esté libre. Ahora cada ficha es un tipo con su
       capacidad y varias fotos de marcas distintas. */
  ['2026-08-alquiler-por-tipo', [
    'ALTER TABLE flota ADD COLUMN capacidad_texto TEXT',

    `CREATE TABLE IF NOT EXISTS flota_fotos (
       id       TEXT PRIMARY KEY,
       flota_id TEXT NOT NULL REFERENCES flota(id) ON DELETE CASCADE,
       url      TEXT NOT NULL,
       alt      TEXT,
       orden    INTEGER NOT NULL DEFAULT 0
     )`,
    'CREATE INDEX IF NOT EXISTS ix_flota_fotos ON flota_fotos (flota_id, orden)',

    `CREATE TABLE IF NOT EXISTS solicitudes_servicio (
       id         TEXT PRIMARY KEY,
       servicio   TEXT NOT NULL CHECK (servicio IN ('alquiler', 'transporte', 'importacion', 'contacto')),
       referencia TEXT NOT NULL UNIQUE,
       nombre     TEXT NOT NULL,
       telefono   TEXT NOT NULL,
       correo     TEXT,
       empresa    TEXT,
       detalle    TEXT NOT NULL,
       estado     TEXT NOT NULL DEFAULT 'nueva'
                  CHECK (estado IN ('nueva', 'atendida', 'cerrada')),
       nota       TEXT,
       creada     TEXT NOT NULL,
       atendida   TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_solicitudes_servicio ON solicitudes_servicio (servicio, estado, creada)',

    /* La foto que ya tuviera cada tipo pasa a ser la primera de su
       galería, para no perderla al cambiar de modelo. */
    `INSERT INTO flota_fotos (id, flota_id, url, alt, orden)
     SELECT lower(hex(randomblob(16))), id, foto, nombre, 0
       FROM flota WHERE foto IS NOT NULL AND foto <> ''`,
  ]],

  /* Alquiler por FUNCIÓN, con operador y por hora.

     El paso anterior quitó la marca —«Clase CAT 320» pasó a
     «Excavadora · 18 a 22 toneladas»— pero dejó el tamaño, y el tamaño
     sigue siendo una promesa. Quien alquila necesita excavar; si hay
     una de 20 t, una de 30 y una de 55, la que va la decidimos
     nosotros al ver la accesibilidad de la obra y el trabajo. Ofrecer
     el tonelaje era darle a elegir una máquina concreta por la puerta
     de atrás.

     Se reescriben los seis tipos sembrados, incluidos los detalles:
     decían «con operador o sin él» y ya no existe la modalidad sin
     operador. Si alguno se había editado desde /admin.html, este paso
     lo devuelve al texto vigente; es lo correcto, porque el texto
     viejo contradice la política que hoy se anuncia en la página. */
  ['2026-08-alquiler-por-funcion', [
    `UPDATE flota SET nombre = CASE nombre
        WHEN 'Excavadora 20 t'         THEN 'Excavadora'
        WHEN 'Retroexcavadora 4x4'     THEN 'Retroexcavadora'
        WHEN 'Cargador frontal 3 m³'   THEN 'Cargador frontal'
        WHEN 'Camión volteo 16 m³'     THEN 'Camión volteo'
        WHEN 'Planta eléctrica 100 kW' THEN 'Planta eléctrica'
        ELSE nombre END
      WHERE servicio = 'alquiler'`,

    `UPDATE flota SET detalle = CASE nombre
        WHEN 'Excavadora'         THEN 'Excavación, zanjas y carga de material.'
        WHEN 'Retroexcavadora'    THEN 'Zanjas, relleno y carga en espacios reducidos. Admite martillo.'
        WHEN 'Cargador frontal'   THEN 'Acopio, carga de camiones y movimiento de agregados.'
        WHEN 'Camión volteo'      THEN 'Traslado de tierra, arena y escombro.'
        WHEN 'Rodillo compactador' THEN 'Compactación de terraplenes y bases. Vibratorio liso.'
        WHEN 'Planta eléctrica'   THEN 'Energía en obra sin red. Insonorizada, con tablero de transferencia.'
        ELSE detalle END
      WHERE servicio = 'alquiler'`,

    /* La capacidad deja de anunciarse y la tarifa pasa a ser horaria.
       El transporte no se toca: allí la capacidad de la cama sí es el
       dato que decide qué se puede montar. */
    `UPDATE flota SET capacidad_texto = NULL, unidad = 'hora'
      WHERE servicio = 'alquiler'`,
  ]],

  /* La promoción de lanzamiento cierra el 30 de noviembre de 2026.

     Va como migración y no cambiando PROMO_LANZAMIENTO porque
     '2026-08-promociones' ya se aplicó en producción: esa entrada no
     vuelve a correr, y la constante solo sirve para bases nuevas. Sin
     esto, el sitio seguiría anunciando el 31 de diciembre.

     La fecha va escrita y no leída del entorno a propósito: una
     migración tiene que dar el mismo resultado en la base de Victor,
     en la del servidor y en la de quien clone el repo mañana. */
  ['2026-09-promo-hasta-noviembre', [
    `UPDATE planes SET promo_hasta = '2026-11-30'
       WHERE nivel = 'estandar' AND precio_promocional IS NOT NULL`,
  ]],

  /* El cambio de nombre llega hasta la base.

     La cuenta de la casa se creó el 4 de agosto con el nombre viejo:
     usuario `principal@tuequipord.com`, organización «TuEquipoRD» con
     el atajo `tuequipord`. El correo es además con lo que Victor entra
     como administrador, y ese buzón deja de existir al mudar el
     dominio, así que hay que cambiarlo aquí o se queda fuera.

     La contraseña no se toca: vive en clave_hash y clave_sal, que esta
     migración ni menciona. Se entra igual, solo cambia la dirección.

     Va por igualdad exacta y no por LIKE: si algún día alguien registra
     una empresa que se llame parecido, esto no debe rozarla. */
  ['2026-09-cambio-de-marca', [
    `UPDATE usuarios
        SET correo = 'principal@mercamaquinarias.com',
            nombre = 'Administración MercaMaquinarias'
      WHERE correo = 'principal@tuequipord.com'`,
    `UPDATE organizaciones
        SET nombre = 'MercaMaquinarias',
            slug   = 'mercamaquinarias',
            correo = 'principal@mercamaquinarias.com'
      WHERE slug = 'tuequipord'`,
    `UPDATE solicitudes_dealer
        SET encargado = 'Administración MercaMaquinarias'
      WHERE encargado = 'Administración TuEquipoRD'`,
  ]],

  /* Video en los anuncios.

     Va DESPUÉS de '2026-09-cambio-de-marca' aunque se escribiera antes:
     esa ya se aplicó en producción, y las migraciones se añaden al
     final. Reordenarlas no rompería nada —cada una se anota por su
     nombre y ninguna depende de la otra—, pero el día que dos sí
     dependan, el orden del archivo es lo único que lo dice.

     Estándar 1, Destacado 2, Premium 3. El reparto no es arbitrario: a
     unos 6 MB por video, con los 3,5 GB libres que tiene el disco del
     VPS caben del orden de 500. Si se queda corto, el sitio empieza a
     rechazar subidas —ver MINIMO_LIBRE en tools/videos.js— en vez de
     llenar el disco y dejar a SQLite sin poder escribir, que es la
     forma fea de quedarse sin espacio: se pierden publicaciones.

     Los planes que ya no se venden se quedan a 0, el valor por defecto
     de la columna. */
  ['2026-09-videos-por-plan', [
    'ALTER TABLE planes ADD COLUMN videos_maximos INTEGER NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS anuncio_videos (
       id         TEXT PRIMARY KEY,
       anuncio_id TEXT NOT NULL REFERENCES anuncios(id) ON DELETE CASCADE,
       url        TEXT NOT NULL,
       poster     TEXT,
       duracion   REAL,
       orden      INTEGER NOT NULL DEFAULT 0,
       creada     TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_videos_anuncio ON anuncio_videos (anuncio_id, orden)',
    "UPDATE planes SET videos_maximos = 1 WHERE id = 'estandar'",
    "UPDATE planes SET videos_maximos = 2 WHERE id = 'destacado'",
    "UPDATE planes SET videos_maximos = 3 WHERE id = 'premium'",
  ]],

  /* Quién aceptó qué condiciones y cuándo.

     UNA FILA POR DOCUMENTO Y VERSIÓN, y no un campo «acepto» en la
     cuenta. Un booleano no sirve para nada el día que haya que
     demostrar qué texto aceptó alguien: las condiciones cambian, y lo
     que importa es exactamente qué versión estaba vigente cuando esa
     persona pulsó.

     Se guardan la IP y el navegador porque una aceptación sin rastro
     de dónde vino es difícil de sostener frente a un «yo nunca acepté
     eso». No se usan para nada más.

     La clave es (usuario, documento, versión): aceptar dos veces la
     misma versión no crea dos filas, y aceptar una versión nueva no
     borra la anterior. El historial completo se conserva, que es todo
     el sentido de la tabla. */
  ['2026-09-aceptaciones-legales', [
    `CREATE TABLE IF NOT EXISTS aceptaciones_legales (
       id          TEXT PRIMARY KEY,
       usuario_id  TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
       documento   TEXT NOT NULL,
       version     TEXT NOT NULL,
       aceptado_en TEXT NOT NULL,
       ip          TEXT,
       user_agent  TEXT,
       UNIQUE (usuario_id, documento, version)
     )`,
    'CREATE INDEX IF NOT EXISTS ix_aceptaciones_usuario ON aceptaciones_legales (usuario_id)',
    'CREATE INDEX IF NOT EXISTS ix_aceptaciones_doc ON aceptaciones_legales (documento, version)',
  ]],

  /* Comprobantes.
   *
   * UN COMPROBANTE EMITIDO NO SE BORRA NI SE REESCRIBE. Si hay que
   * anular, se emite una nota de crédito que lo referencia. Es la regla
   * que hace que la contabilidad se sostenga, y por eso la tabla no
   * tiene columna de «anulado» que alguien pueda poner a 1: tiene
   * `anulado_por`, que apunta a otro comprobante de verdad.
   *
   * EL NÚMERO INTERNO Y EL NCF SON COSAS DISTINTAS.
   *
   *   · `numero` (MM-2026-000123) es nuestro, correlativo y sin huecos.
   *     Lo lleva TODO comprobante, incluido el recibo no fiscal.
   *   · `ncf` (B0100000016) lo autoriza la DGII y solo lo llevan las
   *     facturas fiscales. Es único en toda la tabla: dos comprobantes
   *     con el mismo NCF es un problema con la DGII, no un duplicado
   *     cualquiera, así que lo impide el esquema y no el código.
   *
   * Los importes van en enteros, como en `pagos`: céntimos de peso en
   * coma flotante es como aparecen los descuadres de un centavo. */
  ['2026-09-comprobantes', [
    `CREATE TABLE IF NOT EXISTS facturas (
       id            TEXT PRIMARY KEY,
       pago_id       TEXT REFERENCES pagos(id) ON DELETE SET NULL,
       organizacion_id TEXT REFERENCES organizaciones(id) ON DELETE SET NULL,
       numero        TEXT NOT NULL UNIQUE,
       tipo          TEXT NOT NULL CHECK (tipo IN
                       ('recibo', 'factura_consumo', 'factura_credito_fiscal', 'nota_credito')),
       ncf           TEXT UNIQUE,
       razon_social  TEXT,
       rnc           TEXT,
       direccion     TEXT,
       concepto      TEXT,
       subtotal      INTEGER NOT NULL,
       itbis         INTEGER NOT NULL,
       total         INTEGER NOT NULL,
       moneda        TEXT NOT NULL DEFAULT 'DOP',
       fecha         TEXT NOT NULL,
       ruta_pdf      TEXT,
       enviada_cliente TEXT,
       enviada_interna TEXT,
       intentos_envio  INTEGER NOT NULL DEFAULT 0,
       anula_a       TEXT REFERENCES facturas(id) ON DELETE SET NULL,
       anulado_por   TEXT REFERENCES facturas(id) ON DELETE SET NULL,
       creada        TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_facturas_fecha ON facturas (fecha DESC)',
    'CREATE INDEX IF NOT EXISTS ix_facturas_org ON facturas (organizacion_id, fecha DESC)',
    'CREATE INDEX IF NOT EXISTS ix_facturas_pago ON facturas (pago_id)',
    /* Para la tarea que reintenta lo que no salió. */
    'CREATE INDEX IF NOT EXISTS ix_facturas_pendientes ON facturas (enviada_cliente, enviada_interna)',

    /* Secuencias autorizadas por la DGII.
     *
     * `siguiente` es el próximo número a usar, no el último usado: así
     * una secuencia recién cargada se describe con desde=siguiente y no
     * hay que inventarse un «cero» que no existe.
     *
     * `activa` permite tener cargadas las secuencias que el contador usa
     * por su cuenta —B11, B13, B14, B15— sin que el sitio las ofrezca al
     * cobrar. Cargarlas sirve para que el aviso de agotamiento las
     * vigile igual. */
    `CREATE TABLE IF NOT EXISTS secuencias_ncf (
       id         TEXT PRIMARY KEY,
       tipo       TEXT NOT NULL,
       nombre     TEXT NOT NULL,
       prefijo    TEXT NOT NULL,
       desde      INTEGER NOT NULL,
       hasta      INTEGER NOT NULL,
       siguiente  INTEGER NOT NULL,
       vence      TEXT,
       activa     INTEGER NOT NULL DEFAULT 0,
       usa_sitio  INTEGER NOT NULL DEFAULT 0,
       creada     TEXT NOT NULL,
       UNIQUE (tipo, desde)
     )`,

    /* Las secuencias que la DGII aprobó el 28/08/2026.
     *
     * `usa_sitio` marca las tres que toca el flujo de compra: B01 para
     * quien pide comprobante con RNC, B02 para consumidor final —que
     * TODAVÍA NO EXISTE, hay que solicitarla— y B04 para las notas de
     * crédito de una devolución. Las demás se cargan para que el aviso
     * de agotamiento las vigile, pero el sitio no las emite.
     *
     * La fecha de vencimiento está pendiente de confirmar, así que se
     * deja en NULL en vez de inventarse una: una fecha falsa haría que
     * el sistema diera por caducada una secuencia buena, o al revés. */
    `INSERT OR IGNORE INTO secuencias_ncf
       (id, tipo, nombre, prefijo, desde, hasta, siguiente, vence, activa, usa_sitio, creada)
     VALUES
       ('ncf-b01', 'B01', 'Crédito fiscal',          'B01', 16,  30,  16,  NULL, 1, 1, '2026-09-18'),
       ('ncf-b04', 'B04', 'Notas de crédito',        'B04', 1,   10,  1,   NULL, 1, 1, '2026-09-18'),
       ('ncf-b03', 'B03', 'Notas de débito',         'B03', 1,   5,   1,   NULL, 1, 0, '2026-09-18'),
       ('ncf-b11', 'B11', 'Comprobante de compras',  'B11', 18,  22,  18,  NULL, 1, 0, '2026-09-18'),
       ('ncf-b13', 'B13', 'Gastos menores',          'B13', 107, 111, 107, NULL, 1, 0, '2026-09-18'),
       ('ncf-b14', 'B14', 'Regímenes especiales',    'B14', 1,   5,   1,   NULL, 1, 0, '2026-09-18'),
       ('ncf-b15', 'B15', 'Gubernamental',           'B15', 101, 150, 101, NULL, 1, 0, '2026-09-18')`,
  ]],

  /* Lo que la plantilla del comprobante imprime y la tabla todavía no
     guardaba.

     Hasta ahora el PDF se dibujaba con lo que había en memoria en el
     momento de emitir —la referencia del cobro, el período contratado—
     y eso no se volvía a ver nunca. Un comprobante tiene que poder
     reimprimirse igual dentro de cinco años sin depender de qué pago lo
     originó, así que lo que sale impreso se guarda con él.

     Todas las columnas son opcionales o tienen valor por defecto: las
     facturas ya emitidas siguen valiendo tal como están. */
  ['2026-09-comprobantes-plantilla', [
    'ALTER TABLE facturas ADD COLUMN ncf_vencimiento TEXT',
    /* El NCF del comprobante que modifica una nota de crédito. Va
       aparte de `anula_a`, que es el enlace interno: en el papel la
       DGII quiere el NCF, no un identificador nuestro. */
    'ALTER TABLE facturas ADD COLUMN ncf_modificado TEXT',
    'ALTER TABLE facturas ADD COLUMN telefono TEXT',
    'ALTER TABLE facturas ADD COLUMN correo TEXT',
    'ALTER TABLE facturas ADD COLUMN descuento INTEGER NOT NULL DEFAULT 0',
    /* La tasa se guarda CON el comprobante, no se lee de la
       configuración al imprimirlo: si el ITBIS cambia, las facturas
       viejas tienen que seguir mostrando el 18 % con el que se
       calcularon. */
    'ALTER TABLE facturas ADD COLUMN itbis_tasa REAL NOT NULL DEFAULT 0.18',
    'ALTER TABLE facturas ADD COLUMN condicion_pago TEXT',
    'ALTER TABLE facturas ADD COLUMN metodo_pago TEXT',
    'ALTER TABLE facturas ADD COLUMN referencia_pago TEXT',
    'ALTER TABLE facturas ADD COLUMN periodo_servicio TEXT',
    'ALTER TABLE facturas ADD COLUMN notas TEXT',
    /* En qué lote mensual salió hacia el contador. NULL = todavía en
       ninguno, que es como se sabe qué entra en el lote del mes. */
    'ALTER TABLE facturas ADD COLUMN incluida_en_lote TEXT',
    'CREATE INDEX IF NOT EXISTS ix_facturas_lote ON facturas (incluida_en_lote)',

    /* El envío mensual al contador.
     *
     * `periodo` es UNIQUE: es lo que impide que ejecutar la tarea dos
     * veces el mismo mes le mande dos correos. Reenviar es una acción
     * explícita, no el efecto secundario de un reintento. */
    `CREATE TABLE IF NOT EXISTS lotes_contador (
       id           TEXT PRIMARY KEY,
       periodo      TEXT NOT NULL UNIQUE,
       generado_en  TEXT NOT NULL,
       cantidad     INTEGER NOT NULL DEFAULT 0,
       total        INTEGER NOT NULL DEFAULT 0,
       ruta_zip     TEXT,
       enviado_en   TEXT,
       destinatario TEXT
     )`,
  ]],

  /* Los nueve espacios publicitarios que la API ofrece y el tarifario
     vende. La tabla solo admitía cuatro.

     Cinco de los ocho formatos del tarifario —el banner del catálogo,
     el de la ficha y los tres de móvil— se podían elegir en la pantalla
     de administración, pasaban la validación de la API y reventaban en
     el INSERT con un «Error del servidor» que no decía nada. Se vendían
     y no se podían dar de alta.

     `espacio` tiene un CHECK y SQLite no deja añadirle valores con
     ALTER TABLE, así que la tabla se rehace, igual que en la migración
     de agosto. La lista de la API sigue siendo la autoridad: este CHECK
     es la red de abajo, no la definición. */
  ['2026-09-espacios-publicidad', [
    `CREATE TABLE publicidad_nueva (
       id          TEXT PRIMARY KEY,
       espacio     TEXT NOT NULL CHECK (espacio IN (
                     'superior', 'catalogo', 'bloque', 'ficha',
                     'lateral-izq', 'lateral-der',
                     'movil-superior', 'movil-cuadro', 'movil-lista')),
       nombre      TEXT NOT NULL,
       anunciante  TEXT,
       imagen      TEXT NOT NULL,
       enlace      TEXT,
       alt         TEXT NOT NULL,
       desde       TEXT,
       hasta       TEXT,
       activo      INTEGER NOT NULL DEFAULT 1,
       orden       INTEGER NOT NULL DEFAULT 0,
       impresiones INTEGER NOT NULL DEFAULT 0,
       clics       INTEGER NOT NULL DEFAULT 0,
       creado      TEXT NOT NULL,
       actualizado TEXT
     )`,
    `INSERT INTO publicidad_nueva
       (id, espacio, nombre, anunciante, imagen, enlace, alt, desde, hasta,
        activo, orden, impresiones, clics, creado, actualizado)
     SELECT id, espacio, nombre, anunciante, imagen, enlace, alt, desde, hasta,
        activo, orden, impresiones, clics, creado, actualizado FROM publicidad`,
    'DROP TABLE publicidad',
    'ALTER TABLE publicidad_nueva RENAME TO publicidad',
    'CREATE INDEX IF NOT EXISTS ix_publicidad_espacio ON publicidad (espacio, activo, orden)',
  ]],

  /* La página propia del dealer.
   *
   * Hasta ahora «página de dealer» eran cuatro datos —nombre,
   * descripción, web y un icono genérico— y NINGUNA ruta para que el
   * dealer los cambiara: el panel le decía literalmente que escribiera
   * a contacto. Se vendía con el plan una página que no se podía
   * hacer.
   *
   * `logo` ya existía en el esquema y no la leía ni la escribía nadie.
   * Aquí se resucita y se le añade lo que falta.
   *
   * POR QUÉ UNA TABLA DE SECCIONES Y NO VEINTE COLUMNAS MÁS
   *
   * Lo que se pidió es que el dealer arme su página: que añada, quite y
   * reordene bloques según lo que tenga. Con columnas fijas, cada
   * bloque nuevo es una migración; con filas, es una opción más en un
   * desplegable. El contenido de cada bloque va en `cuerpo` como JSON
   * porque un bloque de texto y uno de equipos destacados no tienen los
   * mismos campos, y forzarlos a compartir tabla plana llenaría el
   * esquema de columnas nulas.
   *
   * `estado_pagina` es independiente de `perfil_publico`. El plan da
   * DERECHO a tener página; el estado dice si está terminada. Sin esa
   * separación, pagar publicaría al instante una página vacía. */
  ['2026-09-pagina-dealer', [
    'ALTER TABLE organizaciones ADD COLUMN banner TEXT',
    'ALTER TABLE organizaciones ADD COLUMN lema TEXT',
    /* Separado del de la cuenta. El de acceso se estaba publicando en
       el directorio: cualquiera recorría /api/dealers y se llevaba la
       lista de correos con los que los dealers inician sesión. */
    'ALTER TABLE organizaciones ADD COLUMN correo_publico TEXT',
    'ALTER TABLE organizaciones ADD COLUMN telefono_publico TEXT',
    "ALTER TABLE organizaciones ADD COLUMN estado_pagina TEXT NOT NULL DEFAULT 'borrador'",
    'ALTER TABLE organizaciones ADD COLUMN publicada_en TEXT',

    `CREATE TABLE IF NOT EXISTS organizacion_enlaces (
       id              TEXT PRIMARY KEY,
       organizacion_id TEXT NOT NULL REFERENCES organizaciones(id) ON DELETE CASCADE,
       tipo            TEXT NOT NULL CHECK (tipo IN (
                         'instagram', 'facebook', 'youtube', 'tiktok',
                         'linkedin', 'web', 'whatsapp')),
       valor           TEXT NOT NULL,
       orden           INTEGER NOT NULL DEFAULT 0
     )`,
    'CREATE INDEX IF NOT EXISTS ix_org_enlaces ON organizacion_enlaces (organizacion_id, orden)',

    `CREATE TABLE IF NOT EXISTS organizacion_galeria (
       id              TEXT PRIMARY KEY,
       organizacion_id TEXT NOT NULL REFERENCES organizaciones(id) ON DELETE CASCADE,
       url             TEXT NOT NULL,
       alt             TEXT,
       orden           INTEGER NOT NULL DEFAULT 0
     )`,
    'CREATE INDEX IF NOT EXISTS ix_org_galeria ON organizacion_galeria (organizacion_id, orden)',

    `CREATE TABLE IF NOT EXISTS organizacion_secciones (
       id              TEXT PRIMARY KEY,
       organizacion_id TEXT NOT NULL REFERENCES organizaciones(id) ON DELETE CASCADE,
       tipo            TEXT NOT NULL CHECK (tipo IN (
                         'texto', 'galeria', 'marcas', 'servicios',
                         'destacados', 'sucursales', 'inventario')),
       titulo          TEXT,
       cuerpo          TEXT,
       orden           INTEGER NOT NULL DEFAULT 0,
       visible         INTEGER NOT NULL DEFAULT 1
     )`,
    'CREATE INDEX IF NOT EXISTS ix_org_secciones ON organizacion_secciones (organizacion_id, orden)',
  ]],

  /* Quien YA tenía su página visible sigue teniéndola.
   *
   * La migración de arriba estrena `estado_pagina` con 'borrador', que
   * es lo correcto para una página nueva. Pero aplicada tal cual a una
   * base en producción apagaba de golpe a todos los dealers que ya
   * estaban publicados: sus páginas dejaban de responder y sus enlaces
   * compartidos se convertían en 404, sin que nadie hubiera tocado
   * nada. Se enterarían por un cliente.
   *
   * La condición es exactamente la que hacía visible una página con
   * las reglas viejas: plan con perfil y revisión aprobada. Va en su
   * propia migración y no dentro de la anterior porque esa ya está
   * aplicada en las bases de desarrollo, y reescribirla no la volvería
   * a ejecutar. */
  /* El tráfico del sitio, y la sal que lo deduplica.
   *
   * Hasta ahora lo único que se medía eran las fichas de anuncio:
   * cuántas veces se vio cada equipo. Nadie sabía cuánta gente entra
   * al sitio, por dónde, ni si el catálogo se usa. Para decidir dónde
   * invertir, ese dato vale más que el de un anuncio suelto.
   *
   * Dos tablas, igual que los eventos de anuncio: una cruda para poder
   * recalcular y otra agregada para consultar sin recorrer nada. La
   * cruda guarda UNA fila por visitante, página y día —no una por
   * pulsación— porque aquí no hay fraude de clics que detectar y sí un
   * disco de droplet que llenar. */
  ['2026-09-trafico', [
    `CREATE TABLE IF NOT EXISTS sales_visitante (
       dia TEXT PRIMARY KEY,
       sal TEXT NOT NULL
     )`,

    `CREATE TABLE IF NOT EXISTS visitas (
       id        INTEGER PRIMARY KEY AUTOINCREMENT,
       dia       TEXT NOT NULL,
       pagina    TEXT NOT NULL,
       visitante TEXT,
       creado    TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_visitas_dia ON visitas (dia, pagina, visitante)',

    `CREATE TABLE IF NOT EXISTS visitas_diarias (
       dia         TEXT NOT NULL,
       pagina      TEXT NOT NULL,
       vistas      INTEGER NOT NULL DEFAULT 0,
       visitantes  INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (dia, pagina)
     )`,
  ]],

  ['2026-09-pagina-dealer-respetar-publicadas', [
    `UPDATE organizaciones
        SET estado_pagina = 'publicada',
            publicada_en = COALESCE(publicada_en, creada)
      WHERE tipo = 'dealer'
        AND perfil_publico = 1
        AND estado_revision = 'aprobada'
        AND estado_pagina = 'borrador'`,
  ]],

  /* Un pago deja de darse por cobrado antes de tiempo.
   *
   * `anotarPago` escribía 'aprobado' a mano en el SQL y la compra
   * otorgaba los cupos en la misma transacción. Con un procesador de
   * verdad, una tarjeta rechazada habría dejado cupos regalados y un
   * NCF consumido por dinero que no entró, y un comprobante emitido no
   * se borra: solo se corrige con una B04. Ahora un cobro con importe
   * nace 'pendiente' y la transición a 'aprobado' es la que otorga.
   *
   *   · intencion   — JSON con lo que se compró (plan, cupo, días o los
   *                   cupos añadidos) y los datos fiscales validados al
   *                   comprar, para poder ejecutarlo cuando el dinero se
   *                   confirme, aunque sea en otra petición o a mano.
   *   · confirmado  — cuándo entró el dinero. Es la fecha que lleva el
   *                   comprobante y la que cuenta en el informe.
   *   · actualizado — cuándo cambió de estado por última vez.
   *
   * Los pagos que ya hay en producción están todos 'aprobado' y se
   * cobraron de verdad: se quedan como están, con estas columnas en
   * NULL, y quien las lee cae en `creado`. Por eso aquí no hay UPDATE. */
  ['2026-09-pagos-pendientes', [
    'ALTER TABLE pagos ADD COLUMN intencion TEXT',
    'ALTER TABLE pagos ADD COLUMN confirmado TEXT',
    'ALTER TABLE pagos ADD COLUMN actualizado TEXT',
    'CREATE INDEX IF NOT EXISTS ix_pagos_estado ON pagos (estado, creado)',
  ]],

  /* Bitácora de administración. Decisión de Victor del 2026-09-25
     (ADMIN-05): toda escritura que un administrador haga sobre otra
     organización queda registrada con quién, cuándo, desde qué IP y qué
     cambió. Sirve para contestar con prueba el reclamo de un cliente
     empresa y para que el robo de la cuenta de administrador deje rastro.

     Sin REFERENCES hacia usuarios ni organizaciones, a propósito: una
     clave foránea con cascada borraría la prueba al borrar la cuenta, y
     una sin cascada impediría borrarla. Por eso el correo, el nombre y la
     organización se COPIAN en la fila en el momento de escribir.

     Los dos disparadores hacen la tabla de solo añadir en la propia base:
     aunque alguien escriba SQL a mano desde el sitio, un UPDATE o un
     DELETE abortan. Quien tenga shell en el VPS puede hacer DROP; esa es
     otra frontera.

     De paso, las solicitudes de servicio guardan quién las atendió, no
     solo cuándo: antes la columna `atendida` decía la hora y nadie sabía
     a quién preguntar. */
  ['2026-09-bitacora-admin', [
    `CREATE TABLE IF NOT EXISTS bitacora_admin (
       id                   INTEGER PRIMARY KEY AUTOINCREMENT,
       creada               TEXT NOT NULL,
       admin_id             TEXT NOT NULL,
       admin_correo         TEXT NOT NULL,
       admin_nombre         TEXT,
       organizacion_id      TEXT NOT NULL,
       organizacion_nombre  TEXT NOT NULL,
       accion               TEXT NOT NULL,
       objeto_tipo          TEXT,
       objeto_id            TEXT,
       antes                TEXT,
       despues              TEXT NOT NULL,
       motivo               TEXT,
       ip                   TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_bitacora_admin_org ON bitacora_admin (organizacion_id, id)',
    `CREATE TRIGGER IF NOT EXISTS tr_bitacora_admin_sin_cambios
       BEFORE UPDATE ON bitacora_admin
     BEGIN
       SELECT RAISE(ABORT, 'La bitácora de administración no se modifica');
     END`,
    `CREATE TRIGGER IF NOT EXISTS tr_bitacora_admin_sin_borrado
       BEFORE DELETE ON bitacora_admin
     BEGIN
       SELECT RAISE(ABORT, 'La bitácora de administración no se borra');
     END`,
    'ALTER TABLE solicitudes_servicio ADD COLUMN atendida_por TEXT',
  ]],

  /* La revisión del número de serie (ADMIN-03, CONF-01).
     `publicar.html` prometía que la serie era «solo visible para el
     equipo de verificación», y nadie la leía: se guardaba y ya. Ahora el
     personal la coteja y el resultado se guarda aquí.

       · serie_revision     — 'conforme' u 'observada'; NULL = pendiente.
       · serie_revisada     — cuándo.
       · serie_revisada_por — nombre del empleado, COPIADO: si mañana se
                              borra su cuenta, el anuncio sigue diciendo
                              quién lo revisó (como la bitácora).
       · serie_nota         — qué no cuadra; es lo que lee el vendedor.

     Sin UPDATE: todo lo que ya hay en producción queda pendiente, que es
     la verdad. */
  ['2026-09-serie-revision', [
    'ALTER TABLE anuncios ADD COLUMN serie_revision TEXT',
    'ALTER TABLE anuncios ADD COLUMN serie_revisada TEXT',
    'ALTER TABLE anuncios ADD COLUMN serie_revisada_por TEXT',
    'ALTER TABLE anuncios ADD COLUMN serie_nota TEXT',
  ]],

  /* Si la máquina ya está en el país o es bajo pedido (CAT-02). Es lo
     primero que pregunta el comprador dominicano y no estaba en ninguna
     ficha: una excavadora que hay que importar cambia plazo y costo.

     Los anuncios que ya existen quedan «en el país» y no es suponer:
     todos se publicaron con «Provincia donde se encuentra» obligatoria,
     así que el sitio ya afirmaba que estaban aquí. El CHECK va en la
     columna porque es de dos valores fijos y la API los filtra igual;
     SQLite lo comprueba contra las filas existentes, que toman el valor
     por defecto. */
  ['2026-09-anuncios-disponibilidad', [
    `ALTER TABLE anuncios ADD COLUMN disponibilidad TEXT NOT NULL DEFAULT 'en-pais'
       CHECK (disponibilidad IN ('en-pais', 'bajo-pedido'))`,
  ]],

  /* Contactos verificados (fase 9, CONF-03). Un teléfono que no se ha
     verificado no se enseña en ningún anuncio. Hasta ahora la ficha
     pintaba cualquier número que alguien escribiera al publicar, y un
     comprador no tenía forma de saber si detrás estaba el anunciante o
     cualquiera que le hubiera copiado las fotos.

     Va por organización y número, no por anuncio: se verifica una vez y
     aparece en todos los anuncios de esa organización que lo llevan,
     también en los que ya estaban publicados.

     El código pendiente vive en la propia fila y no en `codigos`: esa
     tabla tiene un CHECK cerrado sobre `tipo` que SQLite no deja
     ampliar sin reconstruirla, y reconstruir una tabla de producción
     para esto es un riesgo que no hace falta correr.

     `verificado_por` sin clave foránea, a propósito: si la persona deja
     la organización el número sigue verificado y se sabe quién lo hizo. */
  ['2026-09-contactos-verificados', [
    `CREATE TABLE IF NOT EXISTS contactos_verificados (
       id              TEXT PRIMARY KEY,
       organizacion_id TEXT NOT NULL REFERENCES organizaciones(id) ON DELETE CASCADE,
       numero          TEXT NOT NULL,
       via             TEXT CHECK (via IN ('correo', 'sms')),
       verificado      TEXT,
       verificado_por  TEXT,
       codigo_hash     TEXT,
       codigo_via      TEXT CHECK (codigo_via IN ('correo', 'sms')),
       codigo_expira   TEXT,
       intentos        INTEGER NOT NULL DEFAULT 0,
       creado          TEXT NOT NULL,
       UNIQUE (organizacion_id, numero)
     )`,
  ]],

  /* Contactos atribuibles (MET-03). El panel sumaba los clics de
     WhatsApp y de llamada, pero no decía de qué anuncio ni cuándo, y
     sin eso el dealer no puede atribuirle una venta al sitio: es lo
     primero que pregunta al renovar.

     Tabla propia y no una consulta sobre `eventos`, porque los eventos
     crudos se purgan a los noventa días (ver `purgar`) y la renovación
     puede ser al año. Guarda UNA fila por contacto CONTADO —el primero
     de cada visitante, canal y día, el mismo criterio del agregado—, así
     que la lista y el total del panel siempre cuadran.

     Sin la huella del visitante, a propósito: para atribuir basta el
     anuncio y la hora, y lo que no se guarda no se puede filtrar.

     El INSERT rellena con lo que `eventos` todavía conserva; los
     eventos sin huella cuentan cada uno por separado, igual que los
     contó `anotarEvento`. */
  ['2026-09-contactos-anuncio', [
    `CREATE TABLE IF NOT EXISTS contactos_anuncio (
       id               INTEGER PRIMARY KEY AUTOINCREMENT,
       anuncio_id       TEXT NOT NULL REFERENCES anuncios(id) ON DELETE CASCADE,
       organizacion_id  TEXT NOT NULL,
       canal            TEXT NOT NULL CHECK (canal IN ('whatsapp', 'telefono')),
       dia              TEXT NOT NULL,
       creado           TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_contactos_anuncio_org ON contactos_anuncio (organizacion_id, creado)',
    'CREATE INDEX IF NOT EXISTS ix_contactos_anuncio_anuncio ON contactos_anuncio (anuncio_id)',
    `INSERT INTO contactos_anuncio (anuncio_id, organizacion_id, canal, dia, creado)
     SELECT e.anuncio_id, a.organizacion_id, e.tipo, e.dia, MIN(e.creado)
       FROM eventos e JOIN anuncios a ON a.id = e.anuncio_id
      WHERE e.tipo IN ('whatsapp', 'telefono')
      GROUP BY e.anuncio_id, e.tipo, e.dia, COALESCE(e.visitante, 'sin-huella-' || e.id)`,
  ]],

  /* Precio único (fase 05.1): cada pago guarda el desglose completo de
     la fórmula base → ajuste 3 % → subtotal gravado → ITBIS → total,
     como pide `research/modelo-comercial.md` §13. `subtotal` sigue
     siendo el gravado, que es lo que va al comprobante.

     NULL = pago anterior a esta migración: se lee como «sin ajuste»
     (base = subtotal) y su tasa de ITBIS la sigue deduciendo
     `facturas.emitirPorPago`. Solo se añaden columnas; ningún pago ni
     comprobante existente se reescribe. */
  ['2026-09-pagos-desglose', [
    'ALTER TABLE pagos ADD COLUMN base INTEGER',
    'ALTER TABLE pagos ADD COLUMN ajuste INTEGER',
    'ALTER TABLE pagos ADD COLUMN ajuste_tasa REAL',
    'ALTER TABLE pagos ADD COLUMN itbis_tasa REAL',
  ]],

  /* Los precios base bajan a propósito para que el final con el ajuste
     y el ITBIS quede donde estaba: confirmado por Victor el 2026-09-26
     (D-10). Premium y los planes retirados no cambian. Lo ya vendido
     conserva su `precio_pactado`. La promoción del Estándar
     (`precio_promocional`, `promo_hasta`) no se toca (D-11).

     El seed de db/schema.sql se deja en 2000/3500 a propósito: esta
     migración corre también sobre una base nueva y la deja igual que
     producción. Cambiar el seed no cambiaría nada y ocultaría la
     historia. */
  ['2026-09-precios-base', [
    "UPDATE planes SET precio = 1800 WHERE id = 'estandar'",
    "UPDATE planes SET precio = 3200 WHERE id = 'destacado'",
  ]],

  /* Publicar este equipo (fase 05.2): el anuncio del particular nace
     como BORRADOR en el servidor con el plan y los días que eligió, y
     el pago sabe a qué anuncio pertenece.

     «Pendiente de pago» no es un estado nuevo: se deriva (borrador +
     un pago 'pendiente' con ese `anuncio_id`). Ampliar el CHECK de
     `estado` obligaría a reconstruir `anuncios` con fotos, videos,
     contactos y métricas colgando de ella (auditoría §1.9).

     `pagos.anuncio_id` va SIN clave foránea a propósito: borrar un
     anuncio no puede borrar ni dejar en NULL el rastro de un pago, que
     es historial fiscal y no se toca.

     El índice único parcial es la garantía EN LA BASE de «un solo pago
     pendiente por anuncio» (D-12): dos pestañas o un doble clic no
     pueden dejar dos cobros esperando para el mismo equipo. Solo mira
     los pendientes, así que deja libres las renovaciones de la 05.3,
     que tendrán varios aprobados por anuncio.

     Los índices NO van en db/schema.sql: abrir() lo ejecuta ANTES de
     migrar(), y en la base de producción las columnas todavía no
     existen en ese momento; el arranque fallaría. */
  ['2026-09-borradores', [
    'ALTER TABLE anuncios ADD COLUMN plan_elegido TEXT',
    'ALTER TABLE anuncios ADD COLUMN dias_elegidos INTEGER',
    'ALTER TABLE pagos ADD COLUMN anuncio_id TEXT',
    'CREATE INDEX IF NOT EXISTS ix_pagos_anuncio ON pagos (anuncio_id) WHERE anuncio_id IS NOT NULL',
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_pagos_anuncio_pendiente ON pagos (anuncio_id)
       WHERE anuncio_id IS NOT NULL AND estado = 'pendiente'`,
    "CREATE INDEX IF NOT EXISTS ix_anuncios_borrador ON anuncios (creado) WHERE estado = 'borrador'",
  ]],

  /* Renovación manual, vencimientos y recordatorios (fase 05.3).

     Hasta aquí una suscripción nunca vencía: nadie pasaba su estado a
     'vencida' y `suscripcionesDe` solo miraba el estado, así que una
     membresía de 30 días daba cupos y encendía la página del dealer
     para siempre (auditoría §1.9). Y el aviso «por vencer» era una
     columna del anuncio (`aviso_por_vencer`): una fecha por anuncio no
     sirve para tres avisos por ciclo (7, 3 y 1 día), ni se reinicia al
     renovar (§1.15).

     - `recordatorios`: una fila por anuncio + tipo + ciclo. El ciclo es
       el `vence` del anuncio en ese momento; renovar lo cambia, así que
       los recordatorios del ciclo viejo quedan anulados solos. El
       UNIQUE es la garantía de «uno solo» aunque la tarea corra dos
       veces a la vez.
     - Las tres columnas de la renovación automática (D-11) se guardan
       ya, apagadas (0) en todas las filas: el cobro automático llega con
       CardNet en la fase 6. La rama de CardNet (06-02, migración
       `2026-10-cardnet`) añade estas mismas columnas; `migrar()` tolera
       «duplicate column», así que al fusionarla sus ALTER no romperán,
       pero conviene quitarlos de allí.
     - El índice único parcial de pagos: un solo pago de renovación
       pendiente por suscripción (D-05), EN LA BASE, como el de los
       borradores. Mira la intención porque una renovación de varios
       cupos no tiene `anuncio_id` que la frene. La intención se lee con
       `json_valid` delante: `json_extract` LANZA ante un JSON roto, y
       una sola fila vieja con la intención estropeada haría fallar esta
       migración en producción (y el sitio no volvería a arrancar) o
       cualquier escritura posterior sobre esa fila.
     - `ix_suscripciones_fin`: la tarea diaria busca las activas con fin
       pasado; parcial para que solo contenga las que pueden vencer.

     Los índices NO van en db/schema.sql, por el mismo motivo que en
     `2026-09-borradores`: abrir() lo ejecuta antes de migrar(). */
  ['2026-09-renovacion', [
    `CREATE TABLE IF NOT EXISTS recordatorios (
       id         TEXT PRIMARY KEY,
       anuncio_id TEXT NOT NULL REFERENCES anuncios(id) ON DELETE CASCADE,
       tipo       TEXT NOT NULL CHECK (tipo IN ('7d', '3d', '1d')),
       vence      TEXT NOT NULL,
       enviado    TEXT,
       resultado  TEXT,
       UNIQUE (anuncio_id, tipo, vence))`,
    'ALTER TABLE suscripciones ADD COLUMN renovacion_automatica INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE suscripciones ADD COLUMN renovacion_aceptada TEXT',
    'ALTER TABLE suscripciones ADD COLUMN renovacion_texto TEXT',
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_pagos_renovacion_pendiente ON pagos (suscripcion_id)
       WHERE suscripcion_id IS NOT NULL AND estado = 'pendiente'
         AND CASE WHEN json_valid(intencion) THEN json_extract(intencion, '$.tipo') END = 'renovacion'`,
    `CREATE INDEX IF NOT EXISTS ix_suscripciones_fin ON suscripciones (fin)
       WHERE estado = 'activa' AND fin IS NOT NULL`,
  ]],

  /* Fase 6: lo que CardNet devuelve necesita dónde vivir.

     - El pago de pasarela guarda el id de la compra en CardNet, la
       autorización, el código y el motivo del rechazo y cuántos
       intentos de cobro lleva: sin eso la conciliación no tiene a qué
       agarrarse cuando el aviso no llega.
     - `pagos_eventos` es el rastro de solo añadir de todo lo que se
       envió y se recibió (avisos, consultas, cobros). Como la bitácora
       de administración, los disparadores abortan un UPDATE o un DELETE
       aunque alguien escriba SQL a mano.
     - `ux_pagos_cardnet_referencia` es la clave de idempotencia: la
       referencia viaja en `UniqueID` y dos cobros de pasarela con la
       misma serían dos cargos a la tarjeta por una compra. Es PARCIAL
       porque las referencias antiguas (demo, transferencia) nunca se
       garantizaron únicas: un índice total podría tumbar el arranque en
       producción con datos que ya existen.
     - `metodos_pago` gana los identificadores de CardNet, el borrado
       lógico (un pago cobrado con la tarjeta tiene que seguir
       apuntándole) y los contadores de fallos y de aviso de vencimiento.
       Sigue sin admitir nada más que el token y lo mínimo para
       reconocer la tarjeta.
     - `suscripciones` solo gana tarjeta, intentos y el ciclo ya avisado.
       El consentimiento (aceptación y texto) NO se vuelve a crear: lo
       creó `2026-09-renovacion`. La fecha del próximo intento reutiliza
       `proximo_cargo`, que existe desde el esquema original y nadie
       escribía.

     Los índices sobre columnas nuevas de tablas existentes van solo
     aquí, no en db/schema.sql: abrir() ejecuta el esquema antes de
     migrar(). */
  ['2026-10-cardnet', [
    'ALTER TABLE pagos ADD COLUMN procesador_id TEXT',
    'ALTER TABLE pagos ADD COLUMN autorizacion TEXT',
    'ALTER TABLE pagos ADD COLUMN codigo_respuesta TEXT',
    'ALTER TABLE pagos ADD COLUMN motivo TEXT',
    'ALTER TABLE pagos ADD COLUMN intentos INTEGER NOT NULL DEFAULT 0',
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_pagos_cardnet_referencia ON pagos (referencia) WHERE procesador = 'cardnet'",
    'CREATE INDEX IF NOT EXISTS ix_pagos_procesador_id ON pagos (procesador, procesador_id)',
    'ALTER TABLE metodos_pago ADD COLUMN procesador_cliente_id TEXT',
    'ALTER TABLE metodos_pago ADD COLUMN procesador_perfil_id TEXT',
    'ALTER TABLE metodos_pago ADD COLUMN activo INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE metodos_pago ADD COLUMN fallos_seguidos INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE metodos_pago ADD COLUMN borrado TEXT',
    'ALTER TABLE metodos_pago ADD COLUMN aviso_vencimiento TEXT',
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_metodos_perfil ON metodos_pago (organizacion_id, procesador, procesador_perfil_id)
       WHERE procesador_perfil_id IS NOT NULL`,
    'ALTER TABLE suscripciones ADD COLUMN metodo_pago_id TEXT',
    'ALTER TABLE suscripciones ADD COLUMN renovacion_intentos INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE suscripciones ADD COLUMN renovacion_avisada TEXT',
    `CREATE TABLE IF NOT EXISTS clientes_procesador (
       organizacion_id TEXT NOT NULL,
       procesador      TEXT NOT NULL,
       cliente_id      TEXT NOT NULL,
       creado          TEXT NOT NULL,
       PRIMARY KEY (organizacion_id, procesador))`,
    `CREATE TABLE IF NOT EXISTS pagos_eventos (
       id         INTEGER PRIMARY KEY AUTOINCREMENT,
       pago_id    TEXT,
       procesador TEXT NOT NULL,
       origen     TEXT NOT NULL,
       tipo       TEXT NOT NULL,
       cuerpo     TEXT,
       creado     TEXT NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS ix_pagos_eventos_pago ON pagos_eventos (pago_id, id)',
    `CREATE TRIGGER IF NOT EXISTS tr_pagos_eventos_sin_cambios
       BEFORE UPDATE ON pagos_eventos
     BEGIN
       SELECT RAISE(ABORT, 'Los eventos de pago no se modifican');
     END`,
    `CREATE TRIGGER IF NOT EXISTS tr_pagos_eventos_sin_borrado
       BEFORE DELETE ON pagos_eventos
     BEGIN
       SELECT RAISE(ABORT, 'Los eventos de pago no se borran');
     END`,
  ]],

  /* Fase 10.1: recuperar la cuenta y cambiar el correo.
     `cambios_correo` es el historial de cada cambio de correo y guarda,
     en lugar del testigo, solo su HMAC: quien lea la base no puede
     deshacer el cambio de nadie. `solicitudes_recuperacion` es la cola
     de quienes perdieron el acceso a su correo y esperan una revisión
     humana; `usuario_id` puede ser NULL a propósito, porque la solicitud
     se acepta igual exista o no la cuenta (no revela qué correos están
     registrados). Ninguna de las dos toca comprobantes fiscales.

     `codigos.tipo` llevaba un CHECK cerrado a tres valores y SQLite no
     permite cambiarlo con ALTER: sin rehacer la tabla, el primer código
     de tipo `cambio_correo` reventaba con «CHECK constraint failed» y el
     usuario veía un 500. Se rehace copiando las filas y los índices. */
  ['2026-10-cuenta-recuperacion', [
    `CREATE TABLE codigos_nueva (
       id          TEXT PRIMARY KEY,
       usuario_id  TEXT REFERENCES usuarios(id) ON DELETE CASCADE,
       correo      TEXT NOT NULL,
       tipo        TEXT NOT NULL CHECK (tipo IN ('verificacion', 'acceso', 'restablecer', 'cambio_correo')),
       codigo_hash TEXT NOT NULL,
       intentos    INTEGER NOT NULL DEFAULT 0,
       consumido   INTEGER NOT NULL DEFAULT 0,
       expira      TEXT NOT NULL,
       creado      TEXT NOT NULL
     )`,
    `INSERT INTO codigos_nueva (id, usuario_id, correo, tipo, codigo_hash, intentos, consumido, expira, creado)
       SELECT id, usuario_id, correo, tipo, codigo_hash, intentos, consumido, expira, creado FROM codigos`,
    'DROP TABLE codigos',
    'ALTER TABLE codigos_nueva RENAME TO codigos',
    'CREATE INDEX IF NOT EXISTS ix_codigos_vigentes ON codigos (correo, tipo, consumido, expira)',
    'CREATE INDEX IF NOT EXISTS ix_codigos_usuario ON codigos (usuario_id)',
    `CREATE TABLE IF NOT EXISTS cambios_correo (
       id TEXT PRIMARY KEY,
       usuario_id TEXT NOT NULL REFERENCES usuarios(id),
       anterior TEXT NOT NULL,
       nuevo TEXT NOT NULL,
       via TEXT NOT NULL CHECK (via IN ('usuario','recuperacion','reversion')),
       creado TEXT NOT NULL,
       ip TEXT,
       revertir_hash TEXT,
       revertir_expira TEXT,
       revertido TEXT,
       solicitud_id TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_cambios_correo_usuario ON cambios_correo (usuario_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_cambios_correo_revertir ON cambios_correo (revertir_hash)',
    `CREATE TABLE IF NOT EXISTS solicitudes_recuperacion (
       id TEXT PRIMARY KEY,
       referencia TEXT NOT NULL UNIQUE,
       correo_cuenta TEXT NOT NULL,
       usuario_id TEXT REFERENCES usuarios(id),
       correo_contacto TEXT NOT NULL,
       nombre TEXT NOT NULL,
       telefono TEXT,
       rnc TEXT,
       detalle TEXT NOT NULL,
       estado TEXT NOT NULL DEFAULT 'pendiente'
         CHECK (estado IN ('pendiente','aprobada','rechazada','anulada')),
       creada TEXT NOT NULL,
       resolver_desde TEXT NOT NULL,
       resuelta TEXT,
       resuelta_por TEXT REFERENCES usuarios(id),
       motivo TEXT,
       ip TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_recuperacion_estado ON solicitudes_recuperacion (estado, creada)',
    'CREATE INDEX IF NOT EXISTS ix_recuperacion_usuario ON solicitudes_recuperacion (usuario_id)',
  ]],

  /* Fase 10.2: el celular de la cuenta y los códigos por SMS.

     El celular verificado es ÚNICO entre cuentas: si dos cuentas pudieran
     tener el mismo, el código de acceso por SMS sería ambiguo (¿a qué
     cuenta se le manda?). El índice es PARCIAL a propósito: el mismo
     número sin verificar puede estar escrito en varias cuentas (se pide en
     el registro y nadie lo ha demostrado todavía), así que la unicidad
     solo muerde al verificar. Rechazar la segunda verificación delataría
     qué números tienen cuenta y atraparía al dueño de un número reciclado:
     por eso verificar libera el número en la cuenta anterior (D-13).

     Los códigos SMS tienen tabla propia. En `codigos` la clave es `correo
     NOT NULL` y su CHECK de `tipo` es cerrado; meter ahí el celular
     obligaba a una tercera reconstrucción y `cambiarCorreo` anularía
     códigos SMS por error (anula por correo). `proposito` y
     `cambios_telefono.via` van SIN CHECK: las fases 9 y 10.1 pagaron un
     CHECK cerrado con una tabla rehecha; la lista vive en JS
     (`PROPOSITOS_SMS`, `VIAS_CAMBIO_TELEFONO`) y la prueba la vigila.

     `cambios_clave` es el historial de cambios de contraseña, con el
     testigo del «No fui yo» guardado solo como HMAC (D-16). Su `via` va sin
     CHECK por lo mismo que las otras dos.

     La primera versión de esta migración (con el bloqueo de 72 h, el
     testigo de la recuperación por SMS y `cambios_correo` rehecha) nunca
     llegó a producción y se corrigió por D-16 antes de fusionar. Una base
     local creada con aquella versión hay que rehacerla
     (`npm run db:reset && npm run db:demo`). `cambios_correo` NO se toca:
     sin la recuperación por SMS nadie escribe `via = 'sms'` allí.

     NADA de esto va en `db/schema.sql`: `abrir()` lo ejecuta ANTES que
     `migrar()`, y un índice sobre `telefono_verificado` allí tumbaría el
     arranque en producción con «no such column». */
  ['2026-10-telefono-cuenta', [
    'ALTER TABLE usuarios ADD COLUMN telefono_verificado TEXT',
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_telefono_verificado ON usuarios (telefono) WHERE telefono_verificado IS NOT NULL',
    `CREATE TABLE IF NOT EXISTS codigos_telefono (
       id TEXT PRIMARY KEY,
       usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
       numero TEXT NOT NULL,
       proposito TEXT NOT NULL,
       codigo_hash TEXT NOT NULL,
       intentos INTEGER NOT NULL DEFAULT 0,
       consumido INTEGER NOT NULL DEFAULT 0,
       expira TEXT NOT NULL,
       creado TEXT NOT NULL,
       ip TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_codigos_telefono_vigentes ON codigos_telefono (usuario_id, proposito, consumido, expira)',
    `CREATE TABLE IF NOT EXISTS cambios_telefono (
       id TEXT PRIMARY KEY,
       usuario_id TEXT NOT NULL REFERENCES usuarios(id),
       anterior TEXT,
       nuevo TEXT,
       via TEXT NOT NULL,
       creado TEXT NOT NULL,
       ip TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_cambios_telefono_usuario ON cambios_telefono (usuario_id)',
    `CREATE TABLE IF NOT EXISTS cambios_clave (
       id TEXT PRIMARY KEY,
       usuario_id TEXT NOT NULL REFERENCES usuarios(id),
       via TEXT NOT NULL,
       creado TEXT NOT NULL,
       ip TEXT,
       revertir_hash TEXT,
       revertir_expira TEXT,
       revertido TEXT
     )`,
    'CREATE INDEX IF NOT EXISTS ix_cambios_clave_usuario ON cambios_clave (usuario_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_cambios_clave_revertir ON cambios_clave (revertir_hash)',
  ]],

  /* 2026-10 — Lo que dibuja el PDF y no está en columnas (#58, R-04 de
     Victor: «que no se pierdan bajo ninguna circunstancia»).

     Al reponer un PDF perdido se redibujaba solo con la fila, y la fila
     no guarda la cantidad ni el precio unitario ni el emisor de aquel día:
     un comprobante de «2 cupos × RD$ 3.500» volvía como «1 × RD$ 7.000», y
     si el domicilio fiscal cambiaba, el repuesto llevaba el nuevo. El
     cliente tiene el original; un duplicado distinto es un problema.

     `dibujo` es un JSON que se escribe una sola vez, al emitir. Lo ya
     emitido queda en NULL y se redibuja como siempre: rellenarlo después
     sería inventar lo que se imprimió. El disparador impide reescribirlo,
     igual que no se reescribe el resto del comprobante. */
  ['2026-10-dibujo-factura', [
    'ALTER TABLE facturas ADD COLUMN dibujo TEXT',
    `CREATE TRIGGER IF NOT EXISTS tr_facturas_dibujo_sin_cambios
       BEFORE UPDATE OF dibujo ON facturas
       BEGIN SELECT RAISE(ABORT, 'el dibujo de un comprobante emitido no se reescribe'); END`,
  ]],

  /* Fase 15, paso 2. Los números que deciden una compra (cucharón, peso,
     ejes…) como datos y no como texto. Los ids salen de
     `assets/especificaciones.js` (#95) y no cambian aunque se corrija un
     nombre. `implementos` (texto libre) se queda: los anuncios viejos lo
     usan y sigue siendo la nota del vendedor.

     JSON en una columna y no una tabla por especificación: se filtran con
     `json_extract` / `json_each` y la ficha los lee de una vez. Los
     disparadores impiden guardar algo que no sea JSON del tipo esperado,
     porque un texto roto haría fallar esas consultas del catálogo. */
  ['2026-10-especificaciones', [
    'ALTER TABLE anuncios ADD COLUMN especificaciones TEXT',
    'ALTER TABLE anuncios ADD COLUMN implementos_lista TEXT',
    `CREATE TRIGGER IF NOT EXISTS tr_anuncios_especificaciones_ins
       BEFORE INSERT ON anuncios
       WHEN (NEW.especificaciones IS NOT NULL
             AND (json_valid(NEW.especificaciones) = 0 OR json_type(NEW.especificaciones) <> 'object'))
         OR (NEW.implementos_lista IS NOT NULL
             AND (json_valid(NEW.implementos_lista) = 0 OR json_type(NEW.implementos_lista) <> 'array'))
       BEGIN SELECT RAISE(ABORT, 'especificaciones o implementos con un formato que no es el esperado'); END`,
    `CREATE TRIGGER IF NOT EXISTS tr_anuncios_especificaciones_upd
       BEFORE UPDATE OF especificaciones, implementos_lista ON anuncios
       WHEN (NEW.especificaciones IS NOT NULL
             AND (json_valid(NEW.especificaciones) = 0 OR json_type(NEW.especificaciones) <> 'object'))
         OR (NEW.implementos_lista IS NOT NULL
             AND (json_valid(NEW.implementos_lista) = 0 OR json_type(NEW.implementos_lista) <> 'array'))
       BEGIN SELECT RAISE(ABORT, 'especificaciones o implementos con un formato que no es el esperado'); END`,
  ]],

  /* Fase 16, paso 2 (ALERT-01). Una búsqueda guardada es el resultado de
     `alertas.normalizarBusqueda` (#96) en JSON. El enlace «Dejar de recibir»
     del correo no se guarda: es el id firmado con MERCA_SECRETO
     (`testigoBajaBusqueda`), así que quien lea una copia de la base no puede
     fabricarlo, y la tarea diaria lo recalcula sin tener nada en claro.

     `alertas_enviadas` hace la tarea idempotente: si corre dos veces, o se
     cae a mitad, el mismo anuncio no se avisa dos veces a la misma
     búsqueda. `anuncio_id` va sin clave foránea a propósito: si el anuncio
     se borra, la constancia de que se avisó sigue valiendo. */
  ['2026-10-guardar-busquedas', [
    `CREATE TABLE IF NOT EXISTS busquedas_guardadas (
       id             TEXT PRIMARY KEY,
       usuario_id     TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
       filtros        TEXT NOT NULL CHECK (json_valid(filtros) AND json_type(filtros) = 'object'),
       resumen        TEXT NOT NULL,
       activa         INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0, 1)),
       creada         TEXT NOT NULL,
       revisada_hasta TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_busquedas_usuario ON busquedas_guardadas (usuario_id)',
    `CREATE TABLE IF NOT EXISTS alertas_enviadas (
       busqueda_id TEXT NOT NULL REFERENCES busquedas_guardadas(id) ON DELETE CASCADE,
       anuncio_id  TEXT NOT NULL,
       enviada     TEXT NOT NULL,
       PRIMARY KEY (busqueda_id, anuncio_id)
     )`,
  ]],

  /* FICHA-01 (tanda 5). Documentos adjuntos a un anuncio: informes de
     inspección, manuales, facturas de mantenimiento. Hasta ahora un
     anuncio solo admitía fotos y video, y sin esto no hay dónde colgar el
     informe de la fase 14.

     El archivo vive en disco (`MERCA_DOCUMENTOS`), no en la base: la base
     guarda solo `ruta`, RELATIVA a esa carpeta, con un nombre que genera
     el servidor. Los CHECK impiden que una ruta con «..» o absoluta llegue
     a guardarse aunque falle la comprobación de arriba.

     No se sirven como /fotos (carpeta pública): un documento de un
     anuncio en borrador no lo puede leer nadie más que su dueño, así que
     se descargan por una ruta de la API que mira el estado del anuncio.

     Los topes (por archivo, por anuncio y total) están en código, en
     `TOPES_DOCUMENTOS`, y no en CHECK: el disco del droplet manda y
     cambiarlos no debe exigir una migración. Contrato completo en
     `.planning/tanda5-contrato.md`. */
  ['2026-10-documentos-anuncio', [
    `CREATE TABLE IF NOT EXISTS documentos_anuncio (
       id         TEXT PRIMARY KEY,
       anuncio_id TEXT NOT NULL REFERENCES anuncios(id) ON DELETE CASCADE,
       nombre     TEXT NOT NULL CHECK (length(nombre) BETWEEN 1 AND 120),
       tipo       TEXT NOT NULL CHECK (tipo IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
       bytes      INTEGER NOT NULL CHECK (bytes > 0),
       ruta       TEXT NOT NULL UNIQUE
                  CHECK (length(ruta) BETWEEN 1 AND 200 AND instr(ruta, '..') = 0
                         AND substr(ruta, 1, 1) <> '/' AND instr(ruta, '\\') = 0),
       subido_por TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
       creado     TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS ix_documentos_anuncio ON documentos_anuncio (anuncio_id)',
  ]],

  /* DEUDA-01 (#72). `sesiones.testigo` y `dispositivos.testigo` pasan a
     guardar el HMAC del testigo (`huellaTestigo`), como ya hacían los
     códigos y los enlaces «No fui yo». Antes, quien leyera una copia de
     la base (un respaldo olvidado, un volcado) tenía en la mano la cookie
     de todas las sesiones abiertas.

     Las filas viejas guardan el testigo en claro y SQLite no sabe hacer
     un HMAC, así que no se convierten: se borran. Cuesta que todo el que
     tenga sesión abierta vuelva a entrar una vez (y confirme el equipo
     con un código), y antes del lanzamiento eso son unas pocas cuentas
     de prueba. Dejarlas no abría nada —la cookie en claro ya no casaría
     con ninguna huella— pero quedarían en la base hasta caducar, que es
     justo lo que este cambio quiere evitar. */
  ['2026-10-testigos-hmac', [
    'DELETE FROM sesiones',
    'DELETE FROM dispositivos',
  ]],

  /* #65 (#146). Un solo comprobante por cobro, garantizado por la base.

     `emitirPorPago` miraba «¿ya tiene factura?», tomaba un NCF e
     insertaba, todo fuera de una transacción. Con la notificación de
     CardNet y la conciliación del temporizador llegando a la vez, los
     dos procesos veían «sin factura» y salían DOS comprobantes fiscales
     del mismo cobro. Un NCF emitido no se borra ni se reescribe, así que
     hay que impedirlo antes de que ocurra, no corregirlo después.

     La nota de crédito (B04) queda FUERA del índice a propósito: lleva
     el mismo `pago_id` que el comprobante que anula, y sin la condición
     sobre `tipo` la primera devolución chocaría con su propia factura.

     Si una base ya tuviera dos comprobantes no-B04 del mismo pago, el
     índice no se puede crear y la migración falla entera (y el
     despliegue con ella): es lo que se quiere. Esa base se mira a mano y
     se decide con Victor; aquí no se borra ni se cambia ningún
     comprobante para que el índice entre. */
  ['2026-10-factura-unica-por-pago', [
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_facturas_pago_unica ON facturas (pago_id)
       WHERE pago_id IS NOT NULL AND tipo <> 'nota_credito'`,
  ]],

  /* De dónde llegó cada cuenta (plan de publicidad, 2026-12). El primer
     enlace con `utm_source` que abrió el visitante se guarda en su
     navegador y viaja con el registro. Va en la organización porque es la
     que paga: así la consola cuenta cuentas, cobros y dinero por campaña
     sin píxeles de terceros. Columnas nuevas y nulas: las cuentas de antes
     quedan como «directo». */
  ['2026-12-origen-de-la-cuenta', [
    'ALTER TABLE organizaciones ADD COLUMN origen_fuente TEXT',
    'ALTER TABLE organizaciones ADD COLUMN origen_campana TEXT',
  ]],
];

/* Solo los nombres, para `tools/respaldo-antes-de-migrar.js` (#73), que
   tiene que saber qué falta SIN abrir la base con `abrir()`: abrirla
   aplicaría las migraciones antes del respaldo. */
const NOMBRES_MIGRACIONES = Object.freeze(MIGRACIONES.map(([nombre]) => nombre));

function migrar() {
  db.exec('CREATE TABLE IF NOT EXISTS migraciones (id TEXT PRIMARY KEY, aplicada TEXT NOT NULL)');
  const yaEsta = db.prepare('SELECT 1 FROM migraciones WHERE id = ?');
  const anotar = db.prepare('INSERT INTO migraciones (id, aplicada) VALUES (?, ?)');

  for (const [nombre, sentencias] of MIGRACIONES) {
    if (yaEsta.get(nombre)) continue;

    /* Cada migración, entera, dentro de una transacción, y la fila que
       la da por aplicada DENTRO de la misma.

       Sin esto, una migración que falle a mitad deja las sentencias
       anteriores aplicadas y la migración sin anotar, así que el
       siguiente arranque la reintenta desde el principio. Hay al menos
       una —la que rehace la tabla de publicidad— que en ese segundo
       intento falla con «table already exists»: abrir() lanza, el
       servidor sale con error, systemd reinicia, y el sitio no vuelve
       a levantar sin ir a la base a mano. Con la transacción, o se
       aplica completa o no se aplica nada. */
    db.exec('BEGIN');
    try {
      for (const sql of sentencias) {
        try {
          db.exec(sql);
        } catch (e) {
          // Una columna que ya existe no es un error: pasa cuando la
          // base se creó con un schema.sql que ya la incluía.
          if (!/duplicate column/i.test(e.message)) throw e;
        }
      }
      anotar.run(nombre, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`migración «${nombre}»: ${e.message}`);
    }
  }
}

/* ── Utilidades ─────────────────────────────────────────── */

const id = () => crypto.randomUUID();
const ahora = () => new Date().toISOString();
const hoy = () => new Date().toISOString().slice(0, 10);

const sumarDias = (dias, desde = new Date()) => {
  const d = new Date(desde);
  d.setDate(d.getDate() + dias);
  return d.toISOString();
};

const sumarMeses = (meses, desde = new Date()) => {
  const d = new Date(desde);
  d.setMonth(d.getMonth() + meses);
  return d.toISOString();
};

/* Contraseñas con scrypt: lento a propósito, con sal por usuario.
   Nunca se guarda ni se registra la contraseña en claro. */
function cifrarClave(clave) {
  const sal = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(clave, sal, 64).toString('hex');
  return { hash, sal };
}

/* DEUDA-02 (#71). `scryptSync` dejaba el proceso entero parado mientras
   comprobaba una contraseña, y con un correo inexistente no se derivaba
   nada: la respuesta llegaba antes y delataba qué correos tienen cuenta.
   Ahora se deriva siempre, contra este relleno si no hay usuario. Las
   versiones síncronas se quedan para las pruebas y `seed.js`. */
const SAL_CLAVE_RELLENO = '00000000000000000000000000000000';
const HASH_CLAVE_RELLENO = '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

const derivarClave = (clave, sal) => new Promise((resolver, rechazar) => {
  crypto.scrypt(clave, sal, 64, (error, hash) => {
    if (error) rechazar(error);
    else resolver(hash);
  });
});

async function cifrarClaveAsync(clave) {
  const sal = crypto.randomBytes(16).toString('hex');
  const hash = (await derivarClave(clave, sal)).toString('hex');
  return { hash, sal };
}

function claveCorrecta(clave, hash, sal) {
  const intento = crypto.scryptSync(clave, sal, 64);
  const guardado = Buffer.from(hash, 'hex');
  // Comparación en tiempo constante: una comparación normal filtra
  // cuántos caracteres coinciden por lo que tarda en fallar.
  return guardado.length === intento.length && crypto.timingSafeEqual(guardado, intento);
}

async function verificarClave(clave, hash, sal) {
  const completa = Boolean(hash && sal);
  const intento = await derivarClave(clave, completa ? sal : SAL_CLAVE_RELLENO);
  const guardado = Buffer.from(completa ? hash : HASH_CLAVE_RELLENO, 'hex');
  return completa && guardado.length === intento.length && crypto.timingSafeEqual(guardado, intento);
}

/* Identificador legible y estable para la URL del perfil. */
function aSlug(texto) {
  return String(texto)
    .normalize('NFD').replace(new RegExp('[\u0300-\u036f]', 'g'), '')   // quita las tildes
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'dealer';
}

function slugLibre(base) {
  const d = abrir();
  const existe = d.prepare('SELECT 1 FROM organizaciones WHERE slug = ?');
  let intento = base;
  let n = 2;
  while (existe.get(intento)) intento = `${base}-${n++}`;
  return intento;
}

/* La huella del visitante sirve para no contar diez veces la misma
   visita. Es un hash con sal diaria: no permite reidentificar a nadie
   ni reconstruir la IP, y caduca sola cada 24 horas.
 *
 * LA SAL VIVE EN LA BASE, NO EN MEMORIA.
 *
 * Antes se generaba al arrancar el proceso, y el comentario de aquí
 * decía «sal diaria» sin serlo: cada reinicio —y con Restart=always y
 * cada despliegue son varios— estrenaba sal, así que todo el mundo
 * volvía a contar desde cero el mismo día. Las visitas salían
 * infladas y la deduplicación no deduplicaba nada.
 *
 * Guardarla por día cumple las dos cosas a la vez: cuenta bien, y
 * sigue caducando sola, que es lo que impide seguir a nadie de un día
 * para otro. La de ayer se borra en la purga. */
function salDelDia() {
  const dia = hoy();
  if (salDelDia.dia === dia && salDelDia.valor) return salDelDia.valor;

  const d = abrir();
  /* Tabla propia y no `ajustes`: el esquema de aquella avisa de que
     no es un baúl de configuración, y esto son filas que nacen y se
     borran solas cada día. */
  d.prepare('INSERT OR IGNORE INTO sales_visitante (dia, sal) VALUES (?, ?)')
    .run(dia, crypto.randomBytes(32).toString('hex'));
  const fila = d.prepare('SELECT sal FROM sales_visitante WHERE dia = ?').get(dia);

  salDelDia.dia = dia;
  salDelDia.valor = fila.sal;
  return fila.sal;
}

const huella = (ip, agente) =>
  crypto.createHash('sha256').update(`${salDelDia()}|${hoy()}|${ip}|${agente}`).digest('hex').slice(0, 32);

/* ── Usuarios, organizaciones y sesiones ────────────────── */

const usuarioPorCorreo = (correo) =>
  abrir().prepare('SELECT * FROM usuarios WHERE correo = ?').get(String(correo).trim().toLowerCase());

const usuarioPorId = (idUsuario) =>
  abrir().prepare('SELECT * FROM usuarios WHERE id = ?').get(idUsuario);

/* Alta completa: usuario, organización, sucursal principal y rol de
   propietario. Va en una transacción porque una cuenta a medio crear
   (usuario sin organización) no podría publicar nada y habría que
   repararla a mano. */
function crearCuenta({ correo, clave, claveCifrada, nombre, telefono, telefonoEmpresa, tipo, empresa, rnc, direccion, provincia, municipio, solicitud }) {
  const d = abrir();
  // El celular es de quien abre la cuenta y se guarda en 10 dígitos (el
  // índice del celular verificado compara números, no formatos). El
  // teléfono de la empresa es otro dato y, si falta, se usa el celular
  // como hasta ahora (D-14).
  const celular = normalizarNumero(telefono) || telefono || null;
  const telefonoOrg = telefonoEmpresa || telefono || null;
  const { hash, sal } = claveCifrada || cifrarClave(clave);
  const idUsuario = id();
  const idOrg = id();
  const idSucursal = id();
  const t = ahora();
  const esDealer = tipo === 'dealer';

  const nombreOrg = esDealer ? empresa : nombre;
  // El slug se reserva desde el alta aunque el perfil todavía no se
  // publique: si se calculara al aprobar, dos empresas con el mismo
  // nombre podrían quedarse esperando por la misma URL.
  const slug = esDealer ? slugLibre(aSlug(nombreOrg)) : null;

  const tx = d.prepare('BEGIN');
  tx.run();
  try {
    d.prepare(`INSERT INTO usuarios (id, correo, nombre, telefono, clave_hash, clave_sal, creado)
               VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(idUsuario, String(correo).trim().toLowerCase(), nombre, celular, hash, sal, t);

    d.prepare(`INSERT INTO organizaciones
               (id, tipo, nombre, rnc, slug, correo, telefono, estado_revision, creada)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(idOrg, esDealer ? 'dealer' : 'particular', nombreOrg,
        esDealer ? (rnc || null) : null, slug, String(correo).trim().toLowerCase(), telefonoOrg,
        esDealer ? 'pendiente' : 'no_aplica', t);

    // La sucursal principal nace con la cuenta. En un dealer llega ya
    // con dirección y teléfono, que son obligatorios; en un particular
    // se completa sola con la provincia del primer anuncio.
    d.prepare(`INSERT INTO sucursales
               (id, organizacion_id, nombre, provincia, municipio, direccion, telefono, principal, creada)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .run(idSucursal, idOrg, esDealer ? 'Oficina principal' : 'Principal',
        esDealer ? (provincia || null) : null,
        esDealer ? (municipio || null) : null,
        esDealer ? (direccion || null) : null,
        telefonoOrg, t);

    d.prepare(`INSERT INTO miembros (id, organizacion_id, usuario_id, rol, creado)
               VALUES (?, ?, ?, 'propietario', ?)`)
      .run(id(), idOrg, idUsuario, t);

    // La solicitud va dentro de la misma transacción: un dealer sin
    // solicitud quedaría pendiente para siempre, sin nada que el
    // administrador pudiera aprobar.
    if (esDealer && solicitud) {
      d.prepare(`INSERT INTO solicitudes_dealer
        (id, organizacion_id, usuario_id, nombre_comercial, anios_operando, encargado, cargo,
         equipos_inventario, equipos_publicar, tipos_equipo, origen, comentario, estado, creada)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`)
        .run(id(), idOrg, idUsuario,
          solicitud.nombreComercial || null, solicitud.aniosOperando ?? null,
          solicitud.encargado, solicitud.cargo || null,
          solicitud.equiposInventario ?? null, solicitud.equiposPublicar ?? null,
          solicitud.tiposEquipo || null, solicitud.origen || null, solicitud.comentario || null, t);
    }

    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  return { idUsuario, idOrg };
}

/* Organización sobre la que trabaja el usuario. Hoy se toma la
   primera; cuando haya que operar varias, este es el punto donde
   entra el selector, sin tocar nada más. */
function organizacionDe(idUsuario) {
  return abrir().prepare(`
    SELECT o.*, m.rol
    FROM miembros m
    JOIN organizaciones o ON o.id = m.organizacion_id
    WHERE m.usuario_id = ?
    ORDER BY m.creado
    LIMIT 1`).get(idUsuario);
}

const sucursalPrincipal = (idOrg) =>
  abrir().prepare('SELECT * FROM sucursales WHERE organizacion_id = ? ORDER BY principal DESC, creada LIMIT 1').get(idOrg);

function abrirSesion(idUsuario) {
  const testigo = crypto.randomBytes(32).toString('hex');
  const d = abrir();
  /* Antes la base guardaba la cookie de cada sesión abierta; una copia
     filtrada permitía usarlas. Solo conserva su HMAC para poder cotejarlas. */
  d.prepare('INSERT INTO sesiones (testigo, usuario_id, creada, expira) VALUES (?, ?, ?, ?)')
    .run(huellaTestigo('sesion', testigo), idUsuario, ahora(), sumarDias(30));
  d.prepare('UPDATE usuarios SET ultimo_acceso = ? WHERE id = ?').run(ahora(), idUsuario);
  return testigo;
}

function sesion(testigo) {
  if (!testigo) return null;
  const fila = abrir().prepare(`
    SELECT s.usuario_id, s.expira, u.correo, u.nombre, u.es_admin
    FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.testigo = ?`).get(huellaTestigo('sesion', testigo));
  if (!fila) return null;
  if (fila.expira < ahora()) { cerrarSesion(testigo); return null; }
  return fila;
}

const cerrarSesion = (testigo) =>
  abrir().prepare('DELETE FROM sesiones WHERE testigo = ?').run(huellaTestigo('sesion', testigo));

/* ── Códigos de verificación ────────────────────────────── */

/* Secreto con el que se firman los códigos. En producción viene del
   entorno y es el mismo en todos los procesos; si se genera al azar
   en cada arranque, un reinicio invalida los códigos en vuelo. */
const SECRETO = process.env.MERCA_SECRETO || crypto.randomBytes(32).toString('hex');

if (!process.env.MERCA_SECRETO) {
  console.warn('aviso: MERCA_SECRETO sin definir; los códigos en vuelo caducan al reiniciar.');
}

const firmarCodigo = (codigo, correo) =>
  crypto.createHmac('sha256', SECRETO).update(`${correo}|${codigo}`).digest('hex');

/* DEUDA-01 (#72). Lo que se guarda en `sesiones.testigo` y
   `dispositivos.testigo`: el HMAC del testigo, nunca el testigo. La
   cookie sigue llevando el testigo en claro; el servidor calcula la
   huella y busca por ella.

   La clase va dentro del HMAC para que la huella de una sesión no sirva
   como huella de un equipo de confianza aunque alguien copie una fila de
   una tabla a la otra. Solo 'sesion' y 'dispositivo': cualquier otra
   cosa es un error de programación y lanza.

   Cambiar MERCA_SECRETO cierra todas las sesiones y olvida todos los
   equipos, igual que ya invalidaba los códigos en vuelo. */
const CLASES_TESTIGO = ['sesion', 'dispositivo'];
function huellaTestigo(clase, testigo) {
  if (!CLASES_TESTIGO.includes(clase)) throw new Error(`huellaTestigo: clase desconocida «${clase}»`);
  return crypto.createHmac('sha256', SECRETO).update(`testigo-${clase}|${String(testigo)}`).digest('hex');
}

/* Seis dígitos, con generación uniforme. Math.random no sirve: es
   predecible y aquí protege el acceso a una cuenta. */
const generarCodigo = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

const MINUTOS_CODIGO = { verificacion: 15, acceso: 10, restablecer: 20, cambio_correo: 15 };
const MAX_INTENTOS_CODIGO = 5;

/* Emite un código y anula los anteriores del mismo tipo: si se piden
   tres seguidos, solo vale el último. */
function crearCodigo({ correo, tipo, idUsuario }) {
  const d = abrir();
  const normalizado = String(correo).trim().toLowerCase();

  d.prepare('UPDATE codigos SET consumido = 1 WHERE correo = ? AND tipo = ? AND consumido = 0')
    .run(normalizado, tipo);

  const codigo = generarCodigo();
  const minutos = MINUTOS_CODIGO[tipo] || 10;

  d.prepare(`INSERT INTO codigos (id, usuario_id, correo, tipo, codigo_hash, expira, creado)
             VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id(), idUsuario || null, normalizado, tipo, firmarCodigo(codigo, normalizado),
      new Date(Date.now() + minutos * 60000).toISOString(), ahora());

  return { codigo, minutos };
}

/* Comprueba y consume. Devuelve { ok, motivo, usuario_id }.

   El código se marca consumido en cuanto acierta, dentro de la misma
   sentencia condicional: dos peticiones simultáneas con el código
   correcto no pueden pasar las dos. */
function verificarCodigo({ correo, tipo, codigo }) {
  const d = abrir();
  const normalizado = String(correo).trim().toLowerCase();

  const fila = d.prepare(`
    SELECT * FROM codigos
    WHERE correo = ? AND tipo = ? AND consumido = 0
    ORDER BY creado DESC LIMIT 1`).get(normalizado, tipo);

  if (!fila) return { ok: false, motivo: 'inexistente' };
  if (fila.expira < ahora()) return { ok: false, motivo: 'vencido' };
  if (fila.intentos >= MAX_INTENTOS_CODIGO) {
    d.prepare('UPDATE codigos SET consumido = 1 WHERE id = ?').run(fila.id);
    return { ok: false, motivo: 'agotado' };
  }

  const esperado = Buffer.from(fila.codigo_hash, 'hex');
  const recibido = Buffer.from(firmarCodigo(String(codigo || '').trim(), normalizado), 'hex');
  const coincide = esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);

  if (!coincide) {
    d.prepare('UPDATE codigos SET intentos = intentos + 1 WHERE id = ?').run(fila.id);
    return { ok: false, motivo: 'incorrecto', restantes: MAX_INTENTOS_CODIGO - fila.intentos - 1 };
  }

  const r = d.prepare('UPDATE codigos SET consumido = 1 WHERE id = ? AND consumido = 0').run(fila.id);
  if (!r.changes) return { ok: false, motivo: 'usado' };

  return { ok: true, usuario_id: fila.usuario_id };
}

/* Si hay un código de ese tipo todavía utilizable (sin consumir, sin
   vencer y con intentos). Solo lectura. Lo usa el reenvío del código de
   acceso: que haya uno vivo prueba que alguien dio la contraseña hace
   minutos (auditoría 2026-10, SEG-PERMISOS-03). */
function hayCodigoVivo(correo, tipo) {
  return !!abrir().prepare(`
    SELECT 1 FROM codigos
     WHERE correo = ? AND tipo = ? AND consumido = 0 AND expira > ? AND intentos < ?
     LIMIT 1`).get(String(correo).trim().toLowerCase(), tipo, ahora(), MAX_INTENTOS_CODIGO);
}

const marcarCorreoVerificado = (idUsuario) =>
  abrir().prepare('UPDATE usuarios SET correo_verificado = 1 WHERE id = ?').run(idUsuario);

/* ── Contactos verificados ──────────────────────────────── */

/* Los teléfonos se guardan en los anuncios tal como se escribieron
   —«(809) 555-1234», «809-555-1234», «18095551234»—, así que la única
   forma de saber si dos son el mismo es compararlos en dígitos. Diez
   dígitos, sin el 1 del prefijo internacional. */
function normalizarNumero(numero) {
  let d = String(numero == null ? '' : numero).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length === 10 ? d : null;
}

/* Códigos de área del país. Limitar el destino de los SMS a estos tres
   impide el bombeo de SMS hacia números internacionales caros (D-10): un
   formulario público que envía a cualquier número es una factura abierta. */
const AREAS_RD = Object.freeze(['809', '829', '849']);

/* El celular de una cuenta: 10 dígitos con área dominicana, o null.
   No distingue un celular de un fijo (los tres prefijos cubren todo el
   país): eso lo demuestra el código por SMS. */
function celularRd(valor) {
  const n = normalizarNumero(valor);
  return n && AREAS_RD.includes(n.slice(0, 3)) ? n : null;
}

const MINUTOS_CODIGO_CONTACTO = 15;

/* La firma lleva la organización, el número y la vía: un código pedido
   para un número no sirve para otro, ni el de otra organización, ni
   uno enviado por correo puede darse por SMS. */
const firmarContacto = (idOrg, numero, via, codigo) =>
  crypto.createHmac('sha256', SECRETO)
    .update(`contacto|${idOrg}|${numero}|${via}|${codigo}`).digest('hex');

/* Emite un código para verificar un número de la organización y anula
   el anterior. Devuelve { codigo, minutos, numero }, o { yaVerificado }
   cuando no hace falta.

   Un número ya verificado por correo sí admite un código por SMS: es
   subir de «el titular de la cuenta lo declara suyo» a «quien publica
   tiene el teléfono en la mano». Mientras se confirma, sigue verificado
   por correo; pedir el código no le quita nada. */
function pedirCodigoContacto({ idOrg, numero, via }) {
  const n = normalizarNumero(numero);
  if (!n) return null;
  const d = abrir();
  const fila = d.prepare('SELECT * FROM contactos_verificados WHERE organizacion_id = ? AND numero = ?')
    .get(idOrg, n);
  if (fila && fila.verificado && (fila.via === 'sms' || fila.via === via)) {
    return { yaVerificado: true, via: fila.via, numero: n };
  }

  const codigo = generarCodigo();
  const expira = new Date(Date.now() + MINUTOS_CODIGO_CONTACTO * 60000).toISOString();
  const hash = firmarContacto(idOrg, n, via, codigo);
  if (fila) {
    d.prepare(`UPDATE contactos_verificados
               SET codigo_hash = ?, codigo_via = ?, codigo_expira = ?, intentos = 0
               WHERE id = ?`).run(hash, via, expira, fila.id);
  } else {
    d.prepare(`INSERT INTO contactos_verificados
               (id, organizacion_id, numero, codigo_hash, codigo_via, codigo_expira, creado)
               VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), idOrg, n, hash, via, expira, ahora());
  }
  return { codigo, minutos: MINUTOS_CODIGO_CONTACTO, numero: n };
}

/* Comprueba y consume. Devuelve { ok: true, via, numero } o
   { ok: false, motivo, restantes }.

   El consumo es un UPDATE condicionado al hash que se acaba de
   comprobar: dos peticiones simultáneas con el código correcto no
   pueden pasar las dos, que es lo mismo que hace verificarCodigo. */
function confirmarCodigoContacto({ idOrg, numero, codigo, idUsuario }) {
  const n = normalizarNumero(numero);
  if (!n) return { ok: false, motivo: 'inexistente' };
  const d = abrir();
  const fila = d.prepare('SELECT * FROM contactos_verificados WHERE organizacion_id = ? AND numero = ?')
    .get(idOrg, n);

  if (!fila || !fila.codigo_hash) return { ok: false, motivo: 'inexistente' };
  if (fila.codigo_expira < ahora()) return { ok: false, motivo: 'vencido' };
  if (fila.intentos >= MAX_INTENTOS_CODIGO) {
    /* Se anula el código entero, no solo el hash: con la vía y el
       vencimiento puestos, el panel seguía ofreciendo el campo de un
       código que ya no existe. */
    d.prepare(`UPDATE contactos_verificados
               SET codigo_hash = NULL, codigo_via = NULL, codigo_expira = NULL
               WHERE id = ?`).run(fila.id);
    return { ok: false, motivo: 'agotado' };
  }

  const esperado = Buffer.from(fila.codigo_hash, 'hex');
  const recibido = Buffer.from(firmarContacto(idOrg, n, fila.codigo_via, String(codigo || '').trim()), 'hex');
  const coincide = esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);
  if (!coincide) {
    d.prepare('UPDATE contactos_verificados SET intentos = intentos + 1 WHERE id = ?').run(fila.id);
    return { ok: false, motivo: 'incorrecto', restantes: MAX_INTENTOS_CODIGO - fila.intentos - 1 };
  }

  const r = d.prepare(`UPDATE contactos_verificados
    SET via = codigo_via, verificado = ?, verificado_por = ?,
        codigo_hash = NULL, codigo_via = NULL, codigo_expira = NULL, intentos = 0
    WHERE id = ? AND codigo_hash = ?`).run(ahora(), idUsuario || null, fila.id, fila.codigo_hash);
  if (!r.changes) return { ok: false, motivo: 'usado' };
  return { ok: true, via: fila.codigo_via, numero: n };
}

/* Los números verificados de una organización: Map numero → vía. */
function numerosVerificados(idOrg) {
  const filas = abrir().prepare(`SELECT numero, via FROM contactos_verificados
    WHERE organizacion_id = ? AND verificado IS NOT NULL`).all(idOrg);
  return new Map(filas.map((f) => [f.numero, f.via]));
}

/* Lo que ve el anunciante en su panel: cada número que la organización
   tiene en sus anuncios o ha verificado alguna vez, con su estado y en
   cuántos anuncios va. Los sin verificar primero, que son los que le
   cuestan contactos. */
function contactosDe(idOrg) {
  const d = abrir();
  const t = ahora();
  const porNumero = new Map();
  const entrada = (n) => {
    if (!porNumero.has(n)) {
      porNumero.set(n, { numero: n, verificado: false, via: null, fecha: null, pendiente: null, anuncios: 0 });
    }
    return porNumero.get(n);
  };

  const filas = d.prepare(`SELECT numero, via, verificado, codigo_hash, codigo_via, codigo_expira, intentos
    FROM contactos_verificados WHERE organizacion_id = ?`).all(idOrg);
  for (const f of filas) {
    const e = entrada(f.numero);
    e.verificado = !!f.verificado;
    e.via = f.verificado ? f.via : null;
    e.fecha = f.verificado || null;
    // Un código pendiente es uno que todavía se puede usar: vigente y
    // sin los cinco intentos gastados. Si no, el panel no ofrece el campo.
    e.pendiente = f.codigo_hash && f.codigo_via && f.codigo_expira > t && f.intentos < MAX_INTENTOS_CODIGO
      ? f.codigo_via : null;
  }

  const usados = d.prepare(`SELECT c.numero, c.anuncio_id FROM anuncio_contactos c
    JOIN anuncios a ON a.id = c.anuncio_id WHERE a.organizacion_id = ?`).all(idOrg);
  const vistos = new Set();
  for (const u of usados) {
    const n = normalizarNumero(u.numero);
    if (!n || vistos.has(`${n}|${u.anuncio_id}`)) continue;
    vistos.add(`${n}|${u.anuncio_id}`);
    entrada(n).anuncios++;
  }

  return [...porNumero.values()]
    .sort((a, b) => (a.verificado - b.verificado) || b.anuncios - a.anuncios || a.numero.localeCompare(b.numero));
}

/* Da un número por verificado SIN código. Solo para la semilla de
   demostración y herramientas de consola: ninguna ruta de la API puede
   llamarlo, y tools/probar-contactos.js lo vigila. */
function marcarContactoVerificado(idOrg, numero, via = 'correo', idUsuario = null) {
  const n = normalizarNumero(numero);
  if (!n) return false;
  abrir().prepare(`INSERT INTO contactos_verificados
      (id, organizacion_id, numero, via, verificado, verificado_por, creado)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (organizacion_id, numero) DO UPDATE
      SET via = excluded.via, verificado = excluded.verificado, verificado_por = excluded.verificado_por`)
    .run(id(), idOrg, n, via, ahora(), idUsuario, ahora());
  return true;
}

/* ── Equipos de confianza ───────────────────────────────── */

const DIAS_DISPOSITIVO = 60;

function recordarDispositivo(idUsuario, descripcion) {
  const testigo = crypto.randomBytes(32).toString('hex');
  abrir().prepare(`INSERT INTO dispositivos (testigo, usuario_id, descripcion, creado, expira, ultimo_uso)
                   VALUES (?, ?, ?, ?, ?, ?)`)
    .run(huellaTestigo('dispositivo', testigo), idUsuario, String(descripcion || '').slice(0, 200), ahora(),
      sumarDias(DIAS_DISPOSITIVO), ahora());
  return testigo;
}

/* ¿Este equipo ya verificó un código para esta cuenta? */
function dispositivoDeConfianza(testigo, idUsuario) {
  if (!testigo) return false;
  const d = abrir();
  const huella = huellaTestigo('dispositivo', testigo);
  const fila = d.prepare('SELECT * FROM dispositivos WHERE testigo = ? AND usuario_id = ?')
    .get(huella, idUsuario);
  if (!fila || fila.expira < ahora()) return false;
  d.prepare('UPDATE dispositivos SET ultimo_uso = ? WHERE testigo = ?').run(ahora(), huella);
  return true;
}

/* Al cambiar la contraseña se cierra todo: sesiones y equipos
   recordados. Es el punto del sistema en el que se echa fuera a quien
   hubiera entrado sin permiso. */
function cerrarTodoDe(idUsuario) {
  const d = abrir();
  d.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(idUsuario);
  d.prepare('DELETE FROM dispositivos WHERE usuario_id = ?').run(idUsuario);
}

/* ── Límite de intentos ─────────────────────────────────── */

/* Ventana deslizante por clave (correo, IP o la combinación). Sirve
   igual para "cuántos códigos ha pedido este correo" que para
   "cuántas contraseñas ha probado esta IP".

   Devuelve false cuando se pasó del tope. */
function permitir(clave, tope, minutos) {
  const d = abrir();
  const t = ahora();

  d.prepare('DELETE FROM intentos WHERE expira < ?').run(t);

  const fila = d.prepare('SELECT * FROM intentos WHERE clave = ?').get(clave);
  if (!fila) {
    d.prepare('INSERT INTO intentos (clave, cuenta, expira) VALUES (?, 1, ?)')
      .run(clave, new Date(Date.now() + minutos * 60000).toISOString());
    return true;
  }
  if (fila.cuenta >= tope) return false;

  d.prepare('UPDATE intentos SET cuenta = cuenta + 1 WHERE clave = ?').run(clave);
  return true;
}

const limpiarIntentos = (clave) => abrir().prepare('DELETE FROM intentos WHERE clave = ?').run(clave);

/* Purga lo caducado. Se llama de vez en cuando desde el servidor para
   que estas tablas no crezcan sin fin. */
function purgar() {
  const d = abrir();
  const t = ahora();
  d.prepare('DELETE FROM sesiones WHERE expira < ?').run(t);
  d.prepare('DELETE FROM dispositivos WHERE expira < ?').run(t);
  d.prepare('DELETE FROM intentos WHERE expira < ?').run(t);
  d.prepare('DELETE FROM codigos WHERE expira < ?').run(new Date(Date.now() - 86400000).toISOString());
  d.prepare('DELETE FROM codigos_telefono WHERE expira < ?').run(new Date(Date.now() - 86400000).toISOString());

  /* Números que alguien empezó a verificar y nunca terminó. Los ya
     verificados no se tocan nunca: borrarlos escondería el teléfono de
     anuncios vivos. */
  d.prepare(`DELETE FROM contactos_verificados
             WHERE verificado IS NULL AND (codigo_expira IS NULL OR codigo_expira < ?)`)
    .run(new Date(Date.now() - 86400000).toISOString());

  /* Los eventos crudos, a noventa días.
   *
   * El esquema prometía esta purga —«se purga pasados unos meses»— y no
   * existía en ninguna parte: la tabla crecía sin techo. Guarda una
   * fila por vista y por pulsación de cada visitante, así que con
   * tráfico normal son miles al día. Cuando el disco se llena, SQLite
   * empieza a fallar en cada escritura y dejan de entrar publicaciones
   * y comprobantes.
   *
   * Noventa días son de sobra para lo que la tabla sirve: depurar y
   * detectar fraude de clics. Los agregados del panel viven en
   * `metricas_diarias` y no se tocan, así que el anunciante no pierde
   * ni un dato de su histórico. */
  const hace90 = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  d.prepare('DELETE FROM eventos WHERE dia < ?').run(hace90);

  /* Las visitas crudas, a los mismos noventa días. El agregado de
     `visitas_diarias` no se toca: es lo que alimenta los informes y
     ocupa una fila por página y día, nada. */
  d.prepare('DELETE FROM visitas WHERE dia < ?').run(hace90);

  /* Y las sales de días pasados. Que caduquen es justo lo que impide
     seguir a un visitante de un día para otro: sin borrarlas, la
     huella de ayer se podría volver a calcular. */
  d.prepare('DELETE FROM sales_visitante WHERE dia < ?').run(hoy());
}

/* ── Perfil de dealer ───────────────────────────────────── */

/* Convierte una organización en dealer al registrar el RNC: es el
   camino del particular que crece y pasa a empresa. Deja la cuenta
   'pendiente' y abre su solicitud, igual que si se hubiera registrado
   como dealer desde el principio; no hay atajo que se salte la
   revisión. El slug se calcula una vez y no se vuelve a tocar, porque
   es una URL que puede estar compartida por ahí. */
function registrarDealer(idOrg, idUsuario, { rnc, empresa, web, descripcion, solicitud }) {
  const d = abrir();
  const org = d.prepare('SELECT * FROM organizaciones WHERE id = ?').get(idOrg);
  if (!org) throw Object.assign(new Error('Organización inexistente'), { codigo: 404 });

  // Una solicitud ya resuelta no se reabre por volver a mandar el
  // formulario; una pendiente se actualiza en vez de duplicarse.
  if (org.estado_revision === 'pendiente') {
    throw Object.assign(new Error('Su solicitud ya está en revisión'), { codigo: 409 });
  }
  if (org.estado_revision === 'aprobada') {
    throw Object.assign(new Error('Su cuenta de empresa ya está aprobada'), { codigo: 409 });
  }

  const duenoDelRnc = d.prepare('SELECT id FROM organizaciones WHERE rnc = ? AND id <> ?').get(rnc, idOrg);
  if (duenoDelRnc) throw Object.assign(new Error('Ese RNC ya está registrado por otra cuenta'), { codigo: 409 });

  const nombre = empresa || org.nombre;
  const slug = org.slug || slugLibre(aSlug(nombre));
  const t = ahora();

  d.prepare('BEGIN').run();
  try {
    d.prepare(`UPDATE organizaciones
               SET tipo = 'dealer', rnc = ?, nombre = ?, slug = ?, web = COALESCE(?, web),
                   descripcion = COALESCE(?, descripcion),
                   estado_revision = 'pendiente', perfil_publico = 0, actualizada = ?
               WHERE id = ?`)
      .run(rnc, nombre, slug, web || null, descripcion || null, t, idOrg);

    d.prepare(`INSERT INTO solicitudes_dealer
      (id, organizacion_id, usuario_id, nombre_comercial, anios_operando, encargado, cargo,
       equipos_inventario, equipos_publicar, tipos_equipo, origen, comentario, estado, creada)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`)
      .run(id(), idOrg, idUsuario,
        solicitud?.nombreComercial || null, solicitud?.aniosOperando ?? null,
        solicitud?.encargado || nombre, solicitud?.cargo || null,
        solicitud?.equiposInventario ?? null, solicitud?.equiposPublicar ?? null,
        solicitud?.tiposEquipo || null, solicitud?.origen || null, solicitud?.comentario || null, t);

    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  return d.prepare('SELECT * FROM organizaciones WHERE id = ?').get(idOrg);
}

/* ── Solicitudes de servicio ────────────────────────────────
   Alquiler, transporte e importación. Antes estos formularios no
   guardaban nada: pintaban un resumen y le pedían al cliente que lo
   copiara a WhatsApp. Quien no lo copiaba se perdía, y no quedaba
   rastro de cuántos se perdían. */

/* Referencia corta y legible por teléfono. Lleva el año para que dos
   de eneros distintos no se confundan al buscarlas. */
function referenciaServicio(servicio) {
  const letra = { alquiler: 'A', transporte: 'T', importacion: 'I' }[servicio] || 'S';
  return `${letra}${new Date().getFullYear()}-${id().slice(0, 5).toUpperCase()}`;
}

function crearSolicitudServicio(datos) {
  const d = abrir();
  const idSol = id();
  const referencia = referenciaServicio(datos.servicio);

  d.prepare(`INSERT INTO solicitudes_servicio
    (id, servicio, referencia, nombre, telefono, correo, empresa, detalle, estado, creada)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'nueva', ?)`)
    .run(idSol, datos.servicio, referencia, datos.nombre, datos.telefono,
      datos.correo || null, datos.empresa || null,
      JSON.stringify(datos.detalle || {}), ahora());

  return solicitudServicio(idSol);
}

function solicitudServicio(idSol) {
  const s = abrir().prepare('SELECT * FROM solicitudes_servicio WHERE id = ?').get(idSol);
  if (!s) return null;
  let detalle = {};
  try { detalle = JSON.parse(s.detalle); } catch (_) { /* guardado a mano */ }
  return { ...s, detalle };
}

const solicitudesServicio = ({ servicio, estado } = {}) => {
  const donde = [];
  const args = {};
  if (servicio) { donde.push('s.servicio = :servicio'); args.servicio = servicio; }
  if (estado) { donde.push('s.estado = :estado'); args.estado = estado; }

  /* El LEFT JOIN trae el nombre de quien la atendió para la consola; si
     la cuenta ya no existe, la solicitud sale igual, con el nombre nulo. */
  return abrir().prepare(`SELECT s.*, u.nombre AS atendida_por_nombre, u.correo AS atendida_por_correo
      FROM solicitudes_servicio s
      LEFT JOIN usuarios u ON u.id = s.atendida_por
      ${donde.length ? `WHERE ${donde.join(' AND ')}` : ''}
      ORDER BY s.creada DESC LIMIT 200`).all(args)
    .map((s) => {
      let detalle = {};
      try { detalle = JSON.parse(s.detalle); } catch (_) { /* guardado a mano */ }
      return { ...s, detalle };
    });
};

/* Guarda quién la atendió además de cuándo, y lo borra si vuelve a
   `nueva`: una reabierta no la está atendiendo nadie. Devuelve si la
   fila existía; antes no devolvía nada útil y la API contestaba «ok»
   a un id inventado. */
const marcarSolicitudServicio = (idSol, estado, nota, idAdmin) => {
  const reabierta = estado === 'nueva';
  const info = abrir().prepare(`UPDATE solicitudes_servicio
       SET estado = ?, nota = COALESCE(?, nota), atendida = ?, atendida_por = ?
     WHERE id = ?`)
    .run(estado, nota || null, reabierta ? null : ahora(),
      reabierta ? null : (idAdmin || null), idSol);
  return info.changes > 0;
};

/* ── Flota propia (alquiler y transporte) ───────────────── */

/* Fotografías de un tipo de equipo. Varias y de marcas distintas: no
   se alquila una máquina concreta, se alquila un tipo, y se entrega la
   que esté libre ese día. */
const fotosDeFlota = (idFlota) =>
  abrir().prepare('SELECT id, url, alt, orden FROM flota_fotos WHERE flota_id = ? ORDER BY orden, id')
    .all(idFlota);

/* Reemplaza la galería entera. Es más simple que ir cotejando cuál
   cambió, y son cuatro o cinco filas por tipo. */
function guardarFotosDeFlota(idFlota, fotos) {
  const d = abrir();
  d.prepare('DELETE FROM flota_fotos WHERE flota_id = ?').run(idFlota);
  fotos.slice(0, 8).forEach((f, i) => {
    const url = typeof f === 'string' ? f : f.url;
    if (!url) return;
    d.prepare('INSERT INTO flota_fotos (id, flota_id, url, alt, orden) VALUES (?, ?, ?, ?, ?)')
      .run(id(), idFlota, String(url), (f && f.alt) || null, i);
  });
}

/* Añade la galería a cada ficha. Si un tipo todavía no tiene ninguna,
   se cae en la foto suelta de siempre para no dejarlo sin imagen. */
const conFotos = (f) => {
  const fotos = fotosDeFlota(f.id);
  return {
    ...f,
    fotos: fotos.length
      ? fotos
      : (f.foto ? [{ url: f.foto, alt: f.nombre, orden: 0 }] : []),
  };
};

/* Lo que ve el visitante: solo lo activo, en su orden. */
const flotaPublica = (servicio) =>
  abrir().prepare(`SELECT id, nombre, detalle, icono, unidad, capacidad, capacidad_texto, foto
                   FROM flota WHERE servicio = ? AND activo = 1
                   ORDER BY orden, nombre`).all(servicio).map(conFotos);

/* Lo que ve el administrador: también lo desactivado, porque desde
   ahí se vuelve a activar. */
const flotaCompleta = (servicio) =>
  abrir().prepare(`SELECT * FROM flota WHERE servicio = ? ORDER BY orden, nombre`).all(servicio)
    .map(conFotos);

const flotaPorId = (idFlota) => {
  const f = abrir().prepare('SELECT * FROM flota WHERE id = ?').get(idFlota);
  return f ? conFotos(f) : null;
};

function crearFlota(datos) {
  const idFlota = id();
  const t = ahora();
  // Al final de la lista: quien añade una máquina no debería tener que
  // decidir en qué posición va antes de verla.
  const ultimo = abrir().prepare('SELECT MAX(orden) AS n FROM flota WHERE servicio = ?')
    .get(datos.servicio).n;

  abrir().prepare(`INSERT INTO flota
    (id, servicio, nombre, detalle, icono, unidad, capacidad, capacidad_texto, foto, activo, orden, creado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
    .run(idFlota, datos.servicio, datos.nombre, datos.detalle || null,
      datos.icono || null, datos.unidad || null, datos.capacidad ?? null,
      datos.capacidad_texto || datos.capacidadTexto || null, datos.foto || null, (ultimo || 0) + 1, t);

  if (Array.isArray(datos.fotos)) guardarFotosDeFlota(idFlota, datos.fotos);
  return flotaPorId(idFlota);
}

/* Solo se tocan los campos que llegan: así el formulario puede mandar
   un cambio parcial sin borrar lo que no incluye. */
function actualizarFlota(idFlota, datos) {
  const actual = flotaPorId(idFlota);
  if (!actual) throw Object.assign(new Error('Ese elemento no existe'), { codigo: 404 });

  if (Array.isArray(datos.fotos)) guardarFotosDeFlota(idFlota, datos.fotos);

  const campos = ['nombre', 'detalle', 'icono', 'unidad', 'capacidad', 'capacidad_texto', 'foto', 'activo', 'orden'];
  const cambios = campos.filter((c) => datos[c] !== undefined);
  if (!cambios.length) return flotaPorId(idFlota);

  abrir().prepare(`UPDATE flota SET ${cambios.map((c) => `${c} = ?`).join(', ')}, actualizado = ?
                   WHERE id = ?`)
    .run(...cambios.map((c) => datos[c]), ahora(), idFlota);

  return flotaPorId(idFlota);
}

const borrarFlota = (idFlota) =>
  abrir().prepare('DELETE FROM flota WHERE id = ?').run(idFlota);

/* ── Publicidad ─────────────────────────────────────────── */

/* Lo que se muestra hoy: encendida y dentro de sus fechas. Las fechas
   mandan sobre `activo`, así una campaña termina sola el día pactado.

   Se comparan como texto: las fechas se guardan en ISO (AAAA-MM-DD),
   que ordena igual alfabéticamente que cronológicamente. */
/* ── Ajustes del sitio ──────────────────────────────────────
   Pocos y concretos. Cada clave que se admite está en esta lista: así
   una petición manipulada no puede sembrar filas arbitrarias en la
   tabla, y quien lea el código sabe de un vistazo qué es configurable
   y qué no. */
const AJUSTES = [
  'heroe_imagen', 'heroe_alt',
  // RD$ por US$ con que el catálogo compara precios de monedas
  // distintas. Solo compara: ningún precio publicado cambia con ella.
  'tasa_usd',
];

const ajustes = () => {
  const filas = abrir().prepare('SELECT clave, valor FROM ajustes').all();
  const salida = {};
  filas.forEach((f) => { if (AJUSTES.includes(f.clave)) salida[f.clave] = f.valor; });
  return salida;
};

function guardarAjuste(clave, valor) {
  if (!AJUSTES.includes(clave)) {
    throw Object.assign(new Error('Ajuste desconocido'), { codigo: 400 });
  }
  // Un valor vacío borra la fila en vez de guardar cadena vacía: "sin
  // definir" y "definido como nada" son lo mismo aquí, y tenerlos como
  // dos estados distintos obliga a comprobar los dos en cada lectura.
  if (valor === null || valor === undefined || valor === '') {
    abrir().prepare('DELETE FROM ajustes WHERE clave = ?').run(clave);
    return null;
  }
  abrir().prepare(`INSERT INTO ajustes (clave, valor, actualizado) VALUES (?, ?, ?)
     ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor, actualizado = excluded.actualizado`)
    .run(clave, String(valor), ahora());
  return String(valor);
}

/* Tasa de referencia del dólar para comparar precios del catálogo, y
   de dónde sale. Manda la que fije el equipo en /admin.html; si no hay,
   la del entorno (MERCA_TASA_USD); si tampoco, la de partida de
   assets/precios.js. Un valor guardado fuera de rango se ignora en vez
   de reordenar el catálogo con un cero de más. */
function tasaUsd() {
  const fila = abrir().prepare("SELECT valor, actualizado FROM ajustes WHERE clave = 'tasa_usd'").get();
  const fijada = fila && precios.tasaValida(fila.valor);
  if (fijada) return { tasa: fijada, fuente: 'ajuste', actualizado: fila.actualizado };
  const entorno = precios.tasaValida(process.env.MERCA_TASA_USD);
  if (entorno) return { tasa: entorno, fuente: 'entorno', actualizado: null };
  return { tasa: precios.TASA_USD_POR_DEFECTO, fuente: 'defecto', actualizado: null };
}

/* ── Fotografías del catálogo para la portada ───────────────
   Las tarjetas de categoría enseñaban un hexágono gris: `portada`
   estaba en null para las dieciséis. Ahora enseñan una máquina de
   verdad de esa misma categoría, y como vienen varias, la pantalla
   rota entre ellas en cada visita.

   Se toma la foto de portada de cada anuncio y se prefieren los
   destacados y los más recientes: son los que el anunciante acaba de
   cuidar, así que son los que mejor se ven.

   `n` es deliberadamente bajo. Cada foto puede ser una ruta corta o
   —en las sembradas para desarrollo— un data URI de más de un
   kilobyte, y esto viaja en cada carga de la página. */
function fotosPorCategoria(n = 4) {
  const filas = abrir().prepare(`
    WITH con_foto AS (
      SELECT a.id, a.categoria, a.marca, a.modelo, a.anio,
             (SELECT COALESCE(f.miniatura, f.url) FROM anuncio_fotos f
               WHERE f.anuncio_id = a.id ORDER BY f.orden LIMIT 1) AS foto,
             a.destacado_hasta, a.publicado
      FROM anuncios a
      WHERE a.estado = 'activo'
    )
    SELECT id, categoria, marca, modelo, anio, foto FROM (
      SELECT *, ROW_NUMBER() OVER (
        PARTITION BY categoria
        ORDER BY (destacado_hasta IS NOT NULL) DESC, publicado DESC) AS puesto
      FROM con_foto WHERE foto IS NOT NULL
    ) WHERE puesto <= ?`).all(Math.max(1, Math.min(n, 8)));

  const salida = {};
  filas.forEach((f) => {
    (salida[f.categoria] ||= []).push({
      id: f.id,
      foto: f.foto,
      titulo: `${f.anio} ${taxonomia.nombreMarca(f.marca) || f.marca} ${f.modelo}`,
    });
  });
  return salida;
}

/* La fotografía del héroe de la portada.

   `imagen` es la que fijó el equipo desde /admin.html y manda sobre
   todo lo demás. Si no hay ninguna fijada se ofrecen candidatas del
   catálogo —equipos publicados de verdad— y la pantalla elige una;
   si tampoco hay catálogo, la portada se queda con su plano técnico,
   que es el respaldo y nunca se ve roto. */
function heroePortada(candidatas = 6) {
  const a = ajustes();
  const filas = abrir().prepare(`
    SELECT a.marca, a.modelo, a.anio,
           (SELECT f.url FROM anuncio_fotos f
             WHERE f.anuncio_id = a.id ORDER BY f.orden LIMIT 1) AS foto
    FROM anuncios a
    WHERE a.estado = 'activo'
    ORDER BY (a.destacado_hasta IS NOT NULL) DESC, a.publicado DESC
    LIMIT ?`).all(Math.max(1, Math.min(candidatas, 12)));

  return {
    imagen: a.heroe_imagen || null,
    alt: a.heroe_alt || null,
    opciones: filas.filter((f) => f.foto).map((f) => ({
      imagen: f.foto,
      alt: `${f.anio} ${taxonomia.nombreMarca(f.marca) || f.marca} ${f.modelo} publicado en MercaMaquinarias`,
      /* Fijable solo si es un archivo del propio sitio. Las fotos
         antiguas guardadas como data URI sirven de fondo rotatorio,
         pero no se pueden fijar: la ruta que se guarda en `ajustes`
         tiene que apuntar a /fotos. El panel usa esta marca para no
         ofrecer opciones que la API va a rechazar. */
      fijable: String(f.foto).startsWith('/fotos/'),
    })),
  };
}

const publicidadVigente = () =>
  abrir().prepare(`
    SELECT id, espacio, imagen, enlace, alt
    FROM publicidad
    WHERE activo = 1
      AND (desde IS NULL OR desde <= :hoy)
      AND (hasta IS NULL OR hasta >= :hoy)
    ORDER BY espacio, orden, creado`).all({ hoy: hoy() });

const publicidadCompleta = () =>
  abrir().prepare('SELECT * FROM publicidad ORDER BY espacio, orden, creado').all();

const publicidadPorId = (idPub) =>
  abrir().prepare('SELECT * FROM publicidad WHERE id = ?').get(idPub);

function crearPublicidad(datos) {
  const idPub = id();
  const t = ahora();
  const ultimo = abrir().prepare('SELECT MAX(orden) AS n FROM publicidad WHERE espacio = ?')
    .get(datos.espacio).n;

  abrir().prepare(`INSERT INTO publicidad
    (id, espacio, nombre, anunciante, imagen, enlace, alt, desde, hasta, activo, orden, creado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
    .run(idPub, datos.espacio, datos.nombre, datos.anunciante || null,
      datos.imagen, datos.enlace || null, datos.alt,
      datos.desde || null, datos.hasta || null, (ultimo || 0) + 1, t);

  return publicidadPorId(idPub);
}

function actualizarPublicidad(idPub, datos) {
  const actual = publicidadPorId(idPub);
  if (!actual) throw Object.assign(new Error('Ese anuncio no existe'), { codigo: 404 });

  const campos = ['espacio', 'nombre', 'anunciante', 'imagen', 'enlace', 'alt',
    'desde', 'hasta', 'activo', 'orden'];
  const cambios = campos.filter((c) => datos[c] !== undefined);
  if (!cambios.length) return actual;

  abrir().prepare(`UPDATE publicidad SET ${cambios.map((c) => `${c} = ?`).join(', ')}, actualizado = ?
                   WHERE id = ?`)
    .run(...cambios.map((c) => datos[c]), ahora(), idPub);

  return publicidadPorId(idPub);
}

const borrarPublicidad = (idPub) =>
  abrir().prepare('DELETE FROM publicidad WHERE id = ?').run(idPub);

/* Contadores. Se suman con UPDATE directo y no leyendo antes: aguanta
   escrituras concurrentes sin condición de carrera. */
const sumarImpresiones = (ids) => {
  if (!ids.length) return;
  const d = abrir();
  const upd = d.prepare('UPDATE publicidad SET impresiones = impresiones + 1 WHERE id = ?');
  d.prepare('BEGIN').run();
  try { ids.forEach((i) => upd.run(i)); d.prepare('COMMIT').run(); } catch (e) { d.prepare('ROLLBACK').run(); }
};

const sumarClic = (idPub) =>
  abrir().prepare('UPDATE publicidad SET clics = clics + 1 WHERE id = ?').run(idPub);

/* ── Revisión de solicitudes ────────────────────────────── */

/* Expediente completo de una solicitud: lo declarado, con quién
   hablar y desde dónde opera. Es la única consulta que devuelve el
   RNC entero, y solo la usan las rutas de administración y el correo
   de aviso. */
function solicitudCompleta(idSolicitud, { porOrganizacion = false } = {}) {
  const campo = porOrganizacion ? 's.organizacion_id' : 's.id';
  return abrir().prepare(`
    SELECT s.*, o.nombre AS razon_social, o.rnc, o.slug, o.correo AS correo_empresa,
           o.telefono, o.estado_revision, o.web,
           u.nombre AS solicitante, u.correo AS correo_solicitante,
           (SELECT direccion FROM sucursales WHERE organizacion_id = o.id ORDER BY principal DESC LIMIT 1) AS direccion,
           (SELECT provincia FROM sucursales WHERE organizacion_id = o.id ORDER BY principal DESC LIMIT 1) AS provincia,
           (SELECT municipio FROM sucursales WHERE organizacion_id = o.id ORDER BY principal DESC LIMIT 1) AS municipio,
           r.nombre AS revisor
    FROM solicitudes_dealer s
    JOIN organizaciones o ON o.id = s.organizacion_id
    JOIN usuarios u ON u.id = s.usuario_id
    LEFT JOIN usuarios r ON r.id = s.revisada_por
    WHERE ${campo} = ?
    ORDER BY s.creada DESC
    LIMIT 1`).get(idSolicitud);
}

/* Cola de revisión. Sin RNC: la lista se pinta en pantalla y el número
   completo solo hace falta al abrir un expediente concreto. */
const solicitudes = (estado = 'pendiente') =>
  abrir().prepare(`
    SELECT s.id, s.organizacion_id, s.encargado, s.cargo, s.nombre_comercial,
           s.equipos_inventario, s.equipos_publicar, s.estado, s.creada, s.revisada, s.motivo,
           o.nombre AS razon_social, o.slug, o.verificada,
           u.correo AS correo_solicitante
    FROM solicitudes_dealer s
    JOIN organizaciones o ON o.id = s.organizacion_id
    JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.estado = ?
    ORDER BY s.creada DESC`).all(estado);

const contarPendientes = () =>
  abrir().prepare("SELECT COUNT(*) AS n FROM solicitudes_dealer WHERE estado = 'pendiente'").get().n;

/* Aprueba o rechaza. Mueve la solicitud y la organización a la vez:
   dejar una aprobada y la otra pendiente es justo el estado que haría
   invisible a un dealer ya admitido.
   Va con SAVEPOINT y no con BEGIN porque tiene que poder ir dentro de
   `enNombreDe` (que ya abrió el suyo): un BEGIN anidado lanza en SQLite.
   Suelta, fuera de transacción, un SAVEPOINT se comporta como un BEGIN. */
function resolverSolicitud(idSolicitud, { aprobar, idRevisor, motivo }) {
  const d = abrir();
  const s = d.prepare('SELECT * FROM solicitudes_dealer WHERE id = ?').get(idSolicitud);
  if (!s) throw Object.assign(new Error('Esa solicitud no existe'), { codigo: 404 });
  if (s.estado !== 'pendiente') {
    throw Object.assign(new Error(`La solicitud ya está ${s.estado}`), { codigo: 409 });
  }

  const estado = aprobar ? 'aprobada' : 'rechazada';
  const t = ahora();

  d.prepare('SAVEPOINT resolver_solicitud').run();
  try {
    d.prepare(`UPDATE solicitudes_dealer
               SET estado = ?, revisada = ?, revisada_por = ?, motivo = ?
               WHERE id = ?`)
      .run(estado, t, idRevisor, aprobar ? null : (motivo || null), idSolicitud);

    d.prepare('UPDATE organizaciones SET estado_revision = ?, actualizada = ? WHERE id = ?')
      .run(estado, t, s.organizacion_id);

    d.prepare('RELEASE resolver_solicitud').run();
  } catch (e) {
    d.prepare('ROLLBACK TO resolver_solicitud').run();
    d.prepare('RELEASE resolver_solicitud').run();
    throw e;
  }

  return solicitudCompleta(idSolicitud);
}

/* El rol de administrador se concede desde la línea de comandos
   (tools/admin.js), nunca desde una pantalla del sitio. */
function marcarAdmin(correo, esAdmin = true) {
  const info = abrir().prepare('UPDATE usuarios SET es_admin = ? WHERE correo = ?')
    .run(esAdmin ? 1 : 0, String(correo).trim().toLowerCase());
  return info.changes > 0;
}

/* ── Bitácora de administración ───────────────────────────── */

/* Catálogo cerrado de acciones: nombre → rótulo que enseña la consola.
   Una acción que no esté aquí se rechaza. Las fases 5 y 7 (transferencia
   recibida, número de serie, página del dealer) añaden la suya aquí en el
   MISMO cambio que la usa; si no, su escritura no arranca. */
const ACCIONES_BITACORA = Object.freeze({
  'organizacion.verificar': 'Sello de verificada',
  'dealer.resolver': 'Alta de dealer aprobada o rechazada',
  'anuncio.serie': 'Número de serie revisado',
  'pagina.editar': 'Página del dealer editada en su nombre',
  'pago.transferencia_recibida': 'Transferencia marcada como recibida',
  'pago.transferencia_anulada': 'Transferencia anulada sin cobro',
  'pago.devolver-sin-aplicar': 'Cobro con tarjeta aprobado sin aplicar, devuelto',
  'cuenta.recuperar': 'Cuenta recuperada: correo cambiado tras comprobar identidad',
});

const errorCodigo = (mensaje, codigo) => Object.assign(new Error(mensaje), { codigo });

/* La única puerta. Toda escritura de un administrador sobre otra
   organización pasa por aquí o no se hace.

   La escritura va DENTRO, como callback, en la misma transacción que la
   anotación: si existiera un «anotar después», bastaría con olvidar la
   segunda llamada para que una escritura quedara sin rastro. Sin
   anotación no hay escritura, y una escritura que falla no deja anotación.

   `escribir(org)` recibe la fila de la organización leída ANTES de
   escribir (para construir `antes` sin otra consulta), tiene que ser
   síncrono y devolver `{ antes, despues, resultado }`.

   SAVEPOINT y no BEGIN: las funciones que ya tienen su propia transacción
   (resolverSolicitud) tienen que poder ir dentro, y un BEGIN anidado lanza.

   Este es el ÚNICO INSERT sobre la tabla bitacora_admin del
   repositorio; tools/probar-bitacora.js cuenta la sentencia literal. */
function enNombreDe({ idAdmin, idOrganizacion, accion, objetoTipo, objetoId, motivo, ip }, escribir) {
  if (!Object.prototype.hasOwnProperty.call(ACCIONES_BITACORA, accion)) {
    throw errorCodigo(`Acción de bitácora desconocida: «${accion}»`, 500);
  }

  // 404 y no 403, con el mismo criterio que conAdmin: no revelar nada.
  const admin = usuarioPorId(idAdmin);
  if (!admin || !admin.es_admin) throw errorCodigo('No encontrado', 404);

  const d = abrir();
  const org = d.prepare('SELECT * FROM organizaciones WHERE id = ?').get(idOrganizacion);
  if (!org) throw errorCodigo('Esa empresa no existe', 404);

  d.prepare('SAVEPOINT bitacora_escritura').run();
  try {
    const hecho = escribir(org);

    // Una escritura asíncrona terminaría después de la anotación, cuando
    // la transacción ya no la cubre. Se rechaza entera.
    if (hecho && typeof hecho.then === 'function') {
      hecho.then(() => {}, () => {});
      throw errorCodigo('La escritura en nombre de otro tiene que ser síncrona', 500);
    }
    // Sin «qué cambió», la fila no contesta un reclamo.
    if (!hecho || typeof hecho !== 'object' || hecho.despues === undefined) {
      throw errorCodigo('La escritura en nombre de otro tiene que decir qué cambió', 500);
    }

    d.prepare(`INSERT INTO bitacora_admin
        (creada, admin_id, admin_correo, admin_nombre, organizacion_id, organizacion_nombre,
         accion, objeto_tipo, objeto_id, antes, despues, motivo, ip)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ahora(), admin.id, admin.correo, admin.nombre || null, org.id, org.nombre,
        accion, objetoTipo || null, objetoId || null,
        hecho.antes === undefined ? null : JSON.stringify(hecho.antes),
        JSON.stringify(hecho.despues),
        motivo ? String(motivo).slice(0, 500) : null,
        ip ? String(ip).slice(0, 64) : null);

    d.prepare('RELEASE bitacora_escritura').run();
    return hecho.resultado;
  } catch (e) {
    d.prepare('ROLLBACK TO bitacora_escritura').run();
    d.prepare('RELEASE bitacora_escritura').run();
    throw e;
  }
}

const leerJSON = (texto) => {
  if (texto == null) return null;
  try { return JSON.parse(texto); } catch (_) { return null; /* guardado a mano */ }
};

/* Lo que enseña la consola, lo más reciente primero. El `id`
   autoincremental ordena sin ambigüedad aunque dos filas compartan
   segundo. */
function bitacora({ organizacion, limite = 200 } = {}) {
  const tope = Math.min(Math.max(parseInt(limite, 10) || 200, 1), 500);
  const filas = organizacion
    ? abrir().prepare('SELECT * FROM bitacora_admin WHERE organizacion_id = ? ORDER BY id DESC LIMIT ?')
      .all(organizacion, tope)
    : abrir().prepare('SELECT * FROM bitacora_admin ORDER BY id DESC LIMIT ?').all(tope);

  return filas.map((f) => ({
    ...f,
    antes: leerJSON(f.antes),
    despues: leerJSON(f.despues),
    rotulo: ACCIONES_BITACORA[f.accion] || f.accion,
  }));
}

/* Alimenta el filtro de la consola: cada organización una vez, con el
   nombre de su anotación más reciente (si se renombró, sale el último). */
/* Cuándo fue la última anotación de una acción sobre una organización.
   Solo la fecha: el editor del dealer dice «el equipo de
   MercaMaquinarias editó su página el …» sin nombrar al empleado. */
const ultimaAnotacion = (idOrg, accion) => {
  const f = abrir().prepare(`SELECT creada FROM bitacora_admin
                              WHERE organizacion_id = ? AND accion = ?
                              ORDER BY id DESC LIMIT 1`).get(idOrg, accion);
  return f ? f.creada : null;
};

const organizacionesEnBitacora = () =>
  abrir().prepare(`
    SELECT b.organizacion_id AS id,
           (SELECT organizacion_nombre FROM bitacora_admin x
             WHERE x.organizacion_id = b.organizacion_id ORDER BY x.id DESC LIMIT 1) AS nombre,
           COUNT(*) AS entradas
      FROM bitacora_admin b
     GROUP BY b.organizacion_id
     ORDER BY nombre COLLATE NOCASE`).all();

/* Directorio público. Un dealer sale publicado cuando se cumplen las
   dos condiciones, que son independientes entre sí: el administrador
   aprobó la solicitud y el plan contratado habilita el perfil.

   Ninguna de estas dos consultas selecciona `rnc`. Es deliberado y no
   debe "simplificarse" a un SELECT *: el RNC solo se entrega en las
   rutas de administración, y la forma más fiable de que no se escape
   es que no viaje en el resultado. */
function dealersPublicos() {
  return abrir().prepare(`
    SELECT o.id, o.nombre, o.slug, o.verificada, o.descripcion, o.web,
           o.logo, o.lema,
           (SELECT provincia FROM sucursales WHERE organizacion_id = o.id ORDER BY principal DESC LIMIT 1) AS provincia,
           COUNT(a.id) AS equipos
    FROM organizaciones o
    LEFT JOIN anuncios a ON a.organizacion_id = o.id AND a.estado = 'activo'
    WHERE o.tipo = 'dealer' AND o.perfil_publico = 1
      AND o.estado_revision = 'aprobada' AND o.estado_pagina = 'publicada'
    GROUP BY o.id
    ORDER BY equipos DESC, o.nombre`).all();
}

/* Las TRES condiciones, y las mismas que el directorio.
 *
 * Antes esta consulta solo exigía la aprobación, mientras el directorio
 * exigía además el plan: un dealer aprobado sin pagar no salía en la
 * lista pero su página respondía igual si alguien tenía la URL. Es
 * decir, la página que se vende con el plan estaba medio regalada.
 *
 * Y `estado_pagina`, que es nuevo: hasta que el dealer no pulse
 * publicar, su borrador no lo ve nadie más que él.
 *
 * Sigue sin seleccionar `rnc`, y ahora tampoco el correo ni el teléfono
 * de la CUENTA: se entregan los públicos, que son los que el dealer
 * decidió enseñar. El de la cuenta es con el que inicia sesión, y se
 * estaba publicando en el directorio. */
const dealerPorSlug = (slug) =>
  abrir().prepare(`SELECT id, nombre, slug, verificada, descripcion, web, creada,
                          logo, banner, lema,
                          correo_publico AS correo, telefono_publico AS telefono
                   FROM organizaciones
                   WHERE slug = ? AND tipo = 'dealer'
                     AND estado_revision = 'aprobada'
                     AND perfil_publico = 1
                     AND estado_pagina = 'publicada'`).get(slug);

/* ── La página propia del dealer ─────────────────────────── */

/* Anuncios publicados de una organización.
 *
 * Cuenta SOLO los activos, no los pausados. Pausado ocupa cupo pero no
 * se ve, así que contarlos dejaría publicar una página que presume de
 * cinco equipos y enseña cuatro. Es el mismo criterio del directorio y
 * del catálogo.
 *
 * Caduca antes de contar: `caducarAnuncios` solo corre al arrancar el
 * servidor y al abrir el panel, así que sin esta llamada un anuncio ya
 * vencido seguiría contando como activo durante horas. */
function contarAnunciosPublicados(idOrg) {
  caducarAnuncios();
  return abrir().prepare(
    "SELECT COUNT(*) AS n FROM anuncios WHERE organizacion_id = ? AND estado = 'activo'")
    .get(idOrg).n;
}

const enlacesDe = (idOrg) =>
  abrir().prepare('SELECT id, tipo, valor, orden FROM organizacion_enlaces WHERE organizacion_id = ? ORDER BY orden')
    .all(idOrg);

const galeriaDe = (idOrg) =>
  abrir().prepare('SELECT id, url, alt, orden FROM organizacion_galeria WHERE organizacion_id = ? ORDER BY orden')
    .all(idOrg);

/* Las secciones, con el cuerpo ya convertido. Se guarda como JSON y se
   devuelve como objeto: quien llama no tiene por qué saber cómo está
   guardado, y un JSON corrupto no puede tumbar la página. */
function seccionesDe(idOrg, { soloVisibles = false } = {}) {
  const filas = abrir().prepare(`
    SELECT id, tipo, titulo, cuerpo, orden, visible
      FROM organizacion_secciones
     WHERE organizacion_id = ?${soloVisibles ? ' AND visible = 1' : ''}
     ORDER BY orden`).all(idOrg);

  return filas.map((s) => {
    let cuerpo = {};
    try { cuerpo = s.cuerpo ? JSON.parse(s.cuerpo) : {}; } catch { cuerpo = {}; }
    return { ...s, visible: !!s.visible, cuerpo };
  });
}

/* Todo lo que hace falta para pintar la página, pública o en borrador. */
function paginaDe(idOrg, { soloVisibles = false } = {}) {
  const org = abrir().prepare(`
    SELECT id, nombre, slug, descripcion, web, logo, banner, lema,
           correo_publico, telefono_publico, verificada, perfil_publico,
           estado_revision, estado_pagina, publicada_en
      FROM organizaciones WHERE id = ?`).get(idOrg);
  if (!org) return null;

  return {
    ...org,
    verificada: !!org.verificada,
    perfil_publico: !!org.perfil_publico,
    enlaces: enlacesDe(idOrg),
    galeria: galeriaDe(idOrg),
    secciones: seccionesDe(idOrg, { soloVisibles }),
  };
}

/* Guarda lo que venga y deja lo demás como estaba.
 *
 * Solo escribe las claves presentes: el editor guarda un campo suelto
 * en cuanto el dealer sale de él, y un UPDATE con todas las columnas
 * borraría lo que no viajó en esa petición. */
function guardarPagina(idOrg, datos) {
  const campos = {
    nombre: 'nombre',
    descripcion: 'descripcion',
    lema: 'lema',
    web: 'web',
    logo: 'logo',
    banner: 'banner',
    correoPublico: 'correo_publico',
    telefonoPublico: 'telefono_publico',
  };

  const sets = [];
  const args = [];
  for (const [clave, columna] of Object.entries(campos)) {
    if (datos[clave] === undefined) continue;
    sets.push(`${columna} = ?`);
    /* Cadena vacía = quitar. Es como el editor borra un logotipo o un
       lema, y guardar '' en vez de NULL dejaría un hueco que la página
       pintaría igual. */
    args.push(datos[clave] === '' ? null : datos[clave]);
  }
  if (!sets.length) return paginaDe(idOrg);

  sets.push('actualizada = ?');
  args.push(ahora(), idOrg);
  abrir().prepare(`UPDATE organizaciones SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  return paginaDe(idOrg);
}

/* ── Secciones ───────────────────────────────────────────── */

function crearSeccion(idOrg, { tipo, titulo, cuerpo }) {
  const d = abrir();
  const siguiente = d.prepare(
    'SELECT COALESCE(MAX(orden), -1) + 1 AS n FROM organizacion_secciones WHERE organizacion_id = ?')
    .get(idOrg).n;
  const idSeccion = id();
  d.prepare(`INSERT INTO organizacion_secciones (id, organizacion_id, tipo, titulo, cuerpo, orden, visible)
             VALUES (?, ?, ?, ?, ?, ?, 1)`)
    .run(idSeccion, idOrg, tipo, titulo || null, JSON.stringify(cuerpo || {}), siguiente);
  return idSeccion;
}

function editarSeccion(idSeccion, idOrg, { titulo, cuerpo, visible }) {
  const sets = [];
  const args = [];
  if (titulo !== undefined) { sets.push('titulo = ?'); args.push(titulo || null); }
  if (cuerpo !== undefined) { sets.push('cuerpo = ?'); args.push(JSON.stringify(cuerpo || {})); }
  if (visible !== undefined) { sets.push('visible = ?'); args.push(visible ? 1 : 0); }
  if (!sets.length) return false;

  args.push(idSeccion, idOrg);
  const r = abrir().prepare(
    `UPDATE organizacion_secciones SET ${sets.join(', ')} WHERE id = ? AND organizacion_id = ?`)
    .run(...args);
  return r.changes > 0;
}

const borrarSeccion = (idSeccion, idOrg) => abrir()
  .prepare('DELETE FROM organizacion_secciones WHERE id = ? AND organizacion_id = ?')
  .run(idSeccion, idOrg).changes > 0;

/* Reordena en una transacción: a mitad de camino la página tendría dos
   bloques con el mismo número y se pintaría en un orden arbitrario.

   SAVEPOINT y no BEGIN: cuando el personal reordena en nombre del dealer
   esto corre DENTRO del SAVEPOINT de enNombreDe, y un BEGIN anidado lanza
   «cannot start a transaction within a transaction». Suelto, un
   SAVEPOINT abre su propia transacción y RELEASE la confirma. */
function ordenarSecciones(idOrg, ids) {
  const d = abrir();
  d.exec('SAVEPOINT ordenar_secciones');
  try {
    const mover = d.prepare(
      'UPDATE organizacion_secciones SET orden = ? WHERE id = ? AND organizacion_id = ?');
    ids.forEach((idSeccion, i) => mover.run(i, idSeccion, idOrg));
    d.exec('RELEASE ordenar_secciones');
  } catch (e) {
    d.exec('ROLLBACK TO ordenar_secciones');
    d.exec('RELEASE ordenar_secciones');
    throw e;
  }
  return seccionesDe(idOrg);
}

/* ── Galería y enlaces ───────────────────────────────────── */

function anadirAGaleria(idOrg, { url, alt }) {
  const d = abrir();
  const siguiente = d.prepare(
    'SELECT COALESCE(MAX(orden), -1) + 1 AS n FROM organizacion_galeria WHERE organizacion_id = ?')
    .get(idOrg).n;
  const idFoto = id();
  d.prepare('INSERT INTO organizacion_galeria (id, organizacion_id, url, alt, orden) VALUES (?, ?, ?, ?, ?)')
    .run(idFoto, idOrg, url, alt || null, siguiente);
  return idFoto;
}

const quitarDeGaleria = (idFoto, idOrg) => abrir()
  .prepare('DELETE FROM organizacion_galeria WHERE id = ? AND organizacion_id = ?')
  .run(idFoto, idOrg).changes > 0;

/* Los enlaces se reemplazan enteros: son cinco o seis y el editor los
   manda como lista. Cotejar cuál cambió costaría más de lo que ahorra.
   SAVEPOINT por lo mismo que ordenarSecciones: tiene que poder ir dentro
   de enNombreDe. */
function guardarEnlaces(idOrg, lista) {
  const d = abrir();
  d.exec('SAVEPOINT guardar_enlaces');
  try {
    d.prepare('DELETE FROM organizacion_enlaces WHERE organizacion_id = ?').run(idOrg);
    const meter = d.prepare(
      'INSERT INTO organizacion_enlaces (id, organizacion_id, tipo, valor, orden) VALUES (?, ?, ?, ?, ?)');
    lista.forEach((e, i) => meter.run(id(), idOrg, e.tipo, e.valor, i));
    d.exec('RELEASE guardar_enlaces');
  } catch (e) {
    d.exec('ROLLBACK TO guardar_enlaces');
    d.exec('RELEASE guardar_enlaces');
    throw e;
  }
  return enlacesDe(idOrg);
}

/* ── Publicar y despublicar ──────────────────────────────── */

const publicarPagina = (idOrg) => abrir()
  .prepare("UPDATE organizaciones SET estado_pagina = 'publicada', publicada_en = ?, actualizada = ? WHERE id = ?")
  .run(ahora(), ahora(), idOrg).changes > 0;

const despublicarPagina = (idOrg) => abrir()
  .prepare("UPDATE organizaciones SET estado_pagina = 'borrador', actualizada = ? WHERE id = ?")
  .run(ahora(), idOrg).changes > 0;

/* Apaga el perfil de quien ya no tiene un plan que lo incluya.
 *
 * No lo hacía nadie: el único sitio del código que ponía
 * `perfil_publico = 0` era el alta de dealer. Una vez encendido, el
 * perfil quedaba encendido para siempre, así que el plan se pagaba una
 * vez y la página seguía publicada años después.
 *
 * La página NO se borra ni se despublica: se le retira la visibilidad
 * pública y el borrador sigue entero, esperando a que renueve. */
/* El sello de «anunciante verificado».
 *
 * Solo se podía otorgar con tools/admin.js, en el alta por línea de
 * comandos, así que un dealer que se registraba por el sitio no podía
 * obtenerlo NUNCA por mucho que pasara la revisión. La pastilla verde
 * existía en cinco pantallas para una condición inalcanzable.
 *
 * Es distinto de `estado_revision`: aprobar significa que la empresa
 * existe y puede publicar; verificar significa que alguien comprobó su
 * documentación a fondo. Por eso son dos llaves y no una. */
const marcarVerificada = (idOrg, valor) => abrir()
  .prepare('UPDATE organizaciones SET verificada = ?, actualizada = ? WHERE id = ?')
  .run(valor ? 1 : 0, ahora(), idOrg).changes > 0;

/* La fila entera, para las rutas de administración que actúan sobre una
   organización concreta. Lleva el RNC: NO se devuelve tal cual a nadie. */
const organizacionPorId = (idOrg) =>
  abrir().prepare('SELECT * FROM organizaciones WHERE id = ?').get(idOrg);

/* El directorio de empresas de la consola (ADMIN-02).
 *
 * Antes el sello solo se podía tocar desde la pestaña «Aprobadas» de la
 * cola de solicitudes: una empresa sin solicitud (dada de alta por línea
 * de comandos) o perdida entre muchas era, en la práctica, inalcanzable.
 *
 * Como `dealersPublicos`, no selecciona `rnc` ni el correo de la cuenta:
 * el directorio no los necesita, y lo que no viaja no se escapa. */
const ESTADOS_REVISION_ADMIN = ['aprobada', 'pendiente', 'rechazada'];

function organizacionesAdmin({ estado, q } = {}) {
  const donde = ["o.tipo = 'dealer'"];
  const args = [];
  if (ESTADOS_REVISION_ADMIN.includes(estado)) {
    donde.push('o.estado_revision = ?');
    args.push(estado);
  }
  const buscado = String(q || '').trim().slice(0, 80);
  if (buscado) {
    // Un «%» o un «_» escritos en el buscador son letras, no comodines.
    // LIKE ya ignora mayúsculas en ASCII; las tildes cuentan.
    donde.push("o.nombre LIKE ? ESCAPE '\\'");
    args.push(`%${buscado.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }

  return abrir().prepare(`
    SELECT o.id, o.nombre, o.slug, o.verificada, o.estado_revision, o.estado_pagina,
           o.perfil_publico, o.creada,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.organizacion_id = o.id AND a.estado = 'activo') AS activos,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.organizacion_id = o.id AND TRIM(COALESCE(a.serie, '')) <> ''
               AND a.estado <> 'borrador' AND a.serie_revision IS NULL) AS series_pendientes,
           -- Capacidad (fase 05.4): lo que el dealer tiene contratado y cuánto usa.
           -- «Viva» es la misma regla que aprobarPago: activa y sin haber vencido.
           (SELECT GROUP_CONCAT(DISTINCT pl.nombre) FROM suscripciones s
              JOIN planes pl ON pl.id = s.plan_id
             WHERE s.organizacion_id = o.id AND s.estado = 'activa'
               AND (s.fin IS NULL OR s.fin > ?)) AS planes,
           (SELECT COALESCE(SUM(s.anuncios_incluidos), 0) FROM suscripciones s
             WHERE s.organizacion_id = o.id AND s.estado = 'activa'
               AND (s.fin IS NULL OR s.fin > ?)) AS permitidas,
           (SELECT COUNT(*) FROM suscripciones s
             WHERE s.organizacion_id = o.id AND s.estado = 'activa'
               AND (s.fin IS NULL OR s.fin > ?) AND s.anuncios_incluidos IS NULL) AS sin_limite,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.organizacion_id = o.id AND a.estado IN ${ESTADOS_QUE_OCUPAN}) AS en_uso,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.organizacion_id = o.id AND a.estado = 'vendido') AS vendidas,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.organizacion_id = o.id AND a.estado = 'vencido') AS vencidas,
           (SELECT MIN(s.fin) FROM suscripciones s
             WHERE s.organizacion_id = o.id AND s.estado = 'activa' AND s.fin > ?) AS vence
      FROM organizaciones o
     WHERE ${donde.join(' AND ')}
     ORDER BY o.nombre COLLATE NOCASE
     LIMIT 500`).all(...Array(4).fill(ahora()), ...args)
    .map((o) => {
      const sinLimite = o.sin_limite > 0;
      return {
        ...o,
        verificada: !!o.verificada,
        perfil_publico: !!o.perfil_publico,
        sin_limite: sinLimite,
        permitidas: sinLimite ? null : o.permitidas,
        disponible: sinLimite ? null : Math.max(0, o.permitidas - o.en_uso),
      };
    });
}

/* ── Revisión del número de serie (ADMIN-03) ───────────────
 *
 * La diligencia que se hace, y la única que se promete en publicar.html:
 * que el número coincide con la placa que se vea en las fotos, que no se
 * repite en otro anuncio del sitio y que tiene una forma plausible. No
 * hay un registro dominicano de maquinaria robada contra el que cotejar,
 * así que no se dice que se coteja contra ninguno. */

/* «CAT 0320-X», «cat0320x» y «CAT.0320/X» son la misma placa escrita por
   tres personas distintas. Comparar en crudo no vería el duplicado. */
const normalizarSerie = (s) => String(s || '').toUpperCase().replace(/[\s\-./\\_]/g, '');

const RESULTADOS_SERIE = ['conforme', 'observada'];

function seriesParaRevisar({ estado } = {}) {
  const d = abrir();
  /* Los borradores no: nadie los ve y su dueño todavía puede cambiarlos.
     Los vendidos y retirados sí, porque una serie que reaparece en otro
     anuncio después de venderse es justo lo que hay que mirar. */
  const todas = d.prepare(`
    SELECT a.id, a.marca, a.modelo, a.anio, a.categoria, a.subcategoria, a.estado, a.publicado,
           a.serie, a.serie_revision, a.serie_revisada, a.serie_revisada_por, a.serie_nota,
           a.organizacion_id, o.nombre AS empresa
      FROM anuncios a JOIN organizaciones o ON o.id = a.organizacion_id
     WHERE TRIM(COALESCE(a.serie, '')) <> '' AND a.estado <> 'borrador'`).all();

  const veces = new Map();
  /* Una «serie» hecha solo de separadores («--», «/») normaliza a vacío:
     no es una placa, y contarla dejaría «repetidas» a todas las demás
     que alguien rellenó igual de mal. */
  const repetidosDe = (serie) => {
    const k = normalizarSerie(serie);
    return k ? veces.get(k) - 1 : 0;
  };
  todas.forEach((a) => {
    const k = normalizarSerie(a.serie);
    if (k) veces.set(k, (veces.get(k) || 0) + 1);
  });

  const quiere = estado === 'pendiente' ? (a) => !a.serie_revision
    : RESULTADOS_SERIE.includes(estado) ? (a) => a.serie_revision === estado
      : () => true;

  const fotos = d.prepare(`SELECT url, COALESCE(miniatura, url) AS miniatura
                             FROM anuncio_fotos WHERE anuncio_id = ? ORDER BY orden LIMIT 4`);

  return todas.filter(quiere)
    .sort((x, y) => (!!x.serie_revision - !!y.serie_revision)
      || String(y.publicado || '').localeCompare(String(x.publicado || '')))
    .slice(0, 300)
    .map((a) => conNombres({
      ...a,
      // Cuántos OTROS anuncios llevan la misma placa.
      repetidos: repetidosDe(a.serie),
      fotos: fotos.all(a.id),
    }));
}

const anuncioSerie = (idAnuncio) => abrir().prepare(`
  SELECT id, organizacion_id, serie, serie_revision, serie_nota
    FROM anuncios WHERE id = ?`).get(idAnuncio);

/* `pendiente` deshace: vuelve a NULL las cuatro columnas, para que el
   anuncio no siga diciendo quién lo revisó cuando ya no está revisado. */
function anotarRevisionSerie(idAnuncio, { resultado, nota, nombreAdmin }) {
  const revisado = RESULTADOS_SERIE.includes(resultado);
  return abrir().prepare(`
    UPDATE anuncios
       SET serie_revision = ?, serie_revisada = ?, serie_revisada_por = ?, serie_nota = ?
     WHERE id = ?`)
    .run(revisado ? resultado : null,
      revisado ? ahora() : null,
      revisado ? (nombreAdmin || null) : null,
      revisado ? (nota || null) : null,
      idAnuncio).changes > 0;
}

/* Punto aislado P14: la página pública depende hoy de un plan con
   `perfil_publico` (solo Premium). Si Victor contesta que cualquier
   nivel con capacidad viva enciende la página, se cambia esta condición
   (y `encenderPerfilSiProcede`, más abajo) junto con los textos «nivel
   Premium» de assets/panel.js, el `falta` de tools/api.js, dealers.html
   y mi-pagina.html. */
function apagarPerfilesSinPlan() {
  const d = abrir();
  const sinPlan = d.prepare(`
    SELECT o.id FROM organizaciones o
     WHERE o.perfil_publico = 1
       AND NOT EXISTS (
         SELECT 1 FROM suscripciones s
           JOIN planes p ON p.id = s.plan_id
          WHERE s.organizacion_id = o.id
            AND s.estado = 'activa'
            -- Una Premium con fin pasado ya no sostiene la página aunque
            -- la tarea todavía no la haya marcado 'vencida' (fase 05.3).
            AND (s.fin IS NULL OR s.fin > ?)
            AND p.perfil_publico = 1)`).all(ahora());

  if (!sinPlan.length) return { apagados: [] };

  const apagar = d.prepare('UPDATE organizaciones SET perfil_publico = 0, actualizada = ? WHERE id = ?');
  const t = ahora();
  sinPlan.forEach((o) => apagar.run(t, o.id));
  return { apagados: sinPlan.map((o) => o.id) };
}

const sucursalesDe = (idOrg) =>
  abrir().prepare('SELECT * FROM sucursales WHERE organizacion_id = ? AND activa = 1 ORDER BY principal DESC, nombre').all(idOrg);

const sucursal = (idSucursal, idOrg) =>
  abrir().prepare('SELECT * FROM sucursales WHERE id = ? AND organizacion_id = ?').get(idSucursal, idOrg);

function crearSucursal(idOrg, datos) {
  const idSucursal = id();
  abrir().prepare(`INSERT INTO sucursales
    (id, organizacion_id, nombre, provincia, municipio, direccion, telefono, whatsapp, horario, principal, creada)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
    .run(idSucursal, idOrg, datos.nombre, datos.provincia || null, datos.municipio || null,
      datos.direccion || null, datos.telefono || null, datos.whatsapp || null,
      datos.horario || null, ahora());
  return idSucursal;
}

const actualizarSucursal = (idSucursal, idOrg, datos) =>
  abrir().prepare(`UPDATE sucursales
    SET nombre = ?, provincia = ?, municipio = ?, direccion = ?, telefono = ?, whatsapp = ?, horario = ?
    WHERE id = ? AND organizacion_id = ?`)
    .run(datos.nombre, datos.provincia || null, datos.municipio || null, datos.direccion || null,
      datos.telefono || null, datos.whatsapp || null, datos.horario || null, idSucursal, idOrg);

/* Las sucursales no se borran: se desactivan. Sus anuncios apuntan a
   ellas y el historial de métricas sigue colgando de esos anuncios;
   un DELETE dejaría el pasado sin contexto. La principal no se puede
   desactivar, porque la organización se quedaría sin dirección. */
function desactivarSucursal(idSucursal, idOrg) {
  const s = sucursal(idSucursal, idOrg);
  if (!s) return { ok: false, motivo: 'inexistente' };
  if (s.principal) return { ok: false, motivo: 'principal' };
  abrir().prepare('UPDATE sucursales SET activa = 0 WHERE id = ? AND organizacion_id = ?')
    .run(idSucursal, idOrg);
  return { ok: true };
}

/* Cambia cuál es la principal. Va en transacción porque entre quitar
   la marca a una y ponérsela a otra no puede haber un instante sin
   ninguna. */
function marcarPrincipal(idSucursal, idOrg) {
  const d = abrir();
  if (!sucursal(idSucursal, idOrg)) return false;
  d.prepare('BEGIN').run();
  try {
    d.prepare('UPDATE sucursales SET principal = 0 WHERE organizacion_id = ?').run(idOrg);
    d.prepare('UPDATE sucursales SET principal = 1 WHERE id = ? AND organizacion_id = ?').run(idSucursal, idOrg);
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }
  return true;
}

/* ── Planes y suscripciones ─────────────────────────────── */

/* Precio que rige HOY para un plan. Es el único sitio del sistema que
   decide cuánto vale un plan: lo usan el cobro del servidor y las
   tarjetas que pinta el navegador, de modo que no pueden discrepar.

   Una promoción sin fecha de término se ignora a propósito: sin fecha
   no es una rebaja temporal, es el precio, y debe escribirse como tal
   en la columna `precio`. */
function conPrecioVigente(plan) {
  if (!plan) return plan;
  const enPromo = plan.precio_promocional != null
    && plan.promo_hasta
    && hoy() <= plan.promo_hasta;

  return {
    ...plan,
    precio_vigente: enPromo ? plan.precio_promocional : plan.precio,
    en_promo: !!enPromo,
    promo_hasta: enPromo ? plan.promo_hasta : null,
    // Lo que costará al terminar la promoción, para poder decirlo en
    // la tarjeta en vez de que el precio suba un día sin avisar.
    precio_normal: plan.precio,
  };
}

const planes = () =>
  abrir().prepare('SELECT * FROM planes WHERE activo = 1 ORDER BY orden').all()
    .map(conPrecioVigente);

/* La cinta «Más contratado» era fija y no la respaldaba ningún dato
   (#177). Exigimos un mínimo para que unas pocas compras no parezcan
   una tendencia, y ante un empate no elegimos al azar: solo puede
   haber una cinta y debe corresponder a una mayoría real. */
function planMasContratado({ ahora: instante = ahora(), dias = 90, minimo = 5 } = {}) {
  const limite = sumarDias(-dias, new Date(instante));
  const filas = abrir().prepare(`
    SELECT s.plan_id AS id, COUNT(*) AS contrataciones
      FROM pagos p
      JOIN suscripciones s ON s.id = p.suscripcion_id
      JOIN planes pl ON pl.id = s.plan_id AND pl.activo = 1
     WHERE p.estado = 'aprobado'
       AND p.total > 0
       AND p.suscripcion_id IS NOT NULL
       AND COALESCE(p.confirmado, p.creado) >= ?
       AND COALESCE(p.confirmado, p.creado) <= ?
     GROUP BY s.plan_id
     ORDER BY contrataciones DESC`).all(limite, new Date(instante).toISOString());

  const total = filas.reduce((suma, fila) => suma + fila.contrataciones, 0);
  if (total < minimo || !filas.length) return null;
  if (filas[1] && filas[1].contrataciones === filas[0].contrataciones) return null;
  return filas[0].id;
}

const planPorId = (idPlan) =>
  conPrecioVigente(abrir().prepare('SELECT * FROM planes WHERE id = ?').get(idPlan));

/* Un cupo lo ocupa un anuncio publicado o pausado. Vendido y retirado
   lo liberan, y ahí está el sentido de "marcar vendido": el sitio que
   pagó vuelve a quedar disponible sin volver a pagarlo.

   Pausar NO libera. Si lo hiciera, pausar y publicar en bucle daría
   anuncios ilimitados por el precio de uno. */
const ESTADOS_QUE_OCUPAN = "('activo', 'pausado')";

/* Todas las membresías vivas de una organización, con lo que tienen
   ocupado. Devuelve varias a propósito: quien compró cinco Destacados
   y antes tenía un Estándar suelto tiene dos, y esconderle una era
   justo el fallo que dejaba un cupo pagado fuera de su alcance.

   «Viva» es `activa` Y con `fin` futuro (fin NULL = sin caducidad, las
   internas). Antes bastaba el estado, y como nada lo pasaba a
   'vencida', una membresía de 30 días daba cupos para siempre
   (auditoría §1.9). Mirar la fecha aquí, y no solo en la tarea diaria,
   hace que venza a su hora aunque la tarea no haya pasado todavía.

   Consecuencia buscada: `ampliarMembresia`, `moverAnuncioDeSuscripcion`
   y la guarda de ampliación huérfana de la consola, que pasan por aquí,
   dejan de aceptar una membresía pasada (404/409). No se amplía ni se
   llena lo vencido: primero se renueva. */
function suscripcionesDe(idOrg) {
  return abrir().prepare(`
    -- punto aislado P9: si Victor elige el precio vigente o el pactado para
    -- ampliar, se cambia aquí; hoy es el de LISTA (p.precio).
    SELECT s.*, p.nombre AS plan_nombre, p.nivel, p.precio AS precio_unitario,
           p.perfil_publico, p.fotos_maximas, p.videos_maximos, p.destacado,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.suscripcion_id = s.id
               AND a.estado IN ${ESTADOS_QUE_OCUPAN}) AS ocupados
    FROM suscripciones s JOIN planes p ON p.id = s.plan_id
    WHERE s.organizacion_id = ? AND s.estado = 'activa'
      AND (s.fin IS NULL OR s.fin > ?)
    ORDER BY p.orden DESC, s.creada DESC`).all(idOrg, ahora())
    .map((s) => ({
      ...s,
      libres: s.anuncios_incluidos == null
        ? null                          // sin límite, del modelo viejo
        : Math.max(0, s.anuncios_incluidos - s.ocupados),
    }));
}

const suscripcion = (idSusc, idOrg) =>
  suscripcionesDe(idOrg).find((s) => s.id === idSusc) || null;

/* Pasa a 'vencida' las activas cuyo fin ya pasó (D-06). La llama la
   tarea diaria. `suscripcionesDe` ya no las cuenta desde el minuto en
   que vencen; esto deja el estado escrito para la consola, los
   informes y la renovación, que distingue «activa» de «vencida».

   Idempotente: la segunda pasada no encuentra nada. No borra nada: la
   fila sostiene el historial de pagos, comprobantes y anuncios, y es la
   que se renueva. */
const vencerSuscripciones = () => ({
  vencidas: abrir().prepare(`UPDATE suscripciones SET estado = 'vencida'
                              WHERE estado = 'activa' AND fin IS NOT NULL AND fin < ?`)
    .run(ahora()).changes,
});

/* La membresía con sitio libre que mejor sirve para publicar: el nivel
   más alto disponible, que es el que más hace por el anuncio. Si no
   hay ninguna con hueco devuelve null y quien llama decide si vender
   un cupo o negarse. */
const suscripcionConHueco = (idOrg, idPlan = null) =>
  suscripcionesDe(idOrg).find((s) =>
    (s.libres === null || s.libres > 0) && (!idPlan || s.plan_id === idPlan)) || null;

/* Compatibilidad: quedaba usada por la sesión y por el panel viejo.
   Devuelve la de nivel más alto, que es la que representa mejor a la
   cuenta cuando hay que enseñar una sola. */
function suscripcionActiva(idOrg) {
  return suscripcionesDe(idOrg)[0] || null;
}

/* Anota un pago de importe CERO. Se anota igual y como aprobado: no hay
   nada que cobrar, y dejarlo 'pendiente' llenaría el historial del
   anunciante de facturas que nadie va a pagar.

   Antes anotaba también los cobros con importe, con el mismo
   'aprobado' escrito a mano, y los cupos salían en la misma
   transacción: una tarjeta rechazada habría dejado cupos y un NCF de
   dinero que no entró. Ahora un cobro con importe nace pendiente en
   `registrarCobro` y solo `pagos.confirmarPago` lo aprueba; esta
   guarda impide que alguien vuelva a colarlo por aquí. */
const soloCero = (cobro) => {
  if (cobro && cobro.total > 0) {
    throw Object.assign(new Error('Un cobro con importe nace pendiente: pasa por registrarCobro '
      + 'y pagos.confirmarPago, no por este camino'), { codigo: 500 });
  }
};

function anotarPago(d, { idOrg, idSusc, idAnuncio = null, cobro, t }) {
  soloCero(cobro);
  d.prepare(`INSERT INTO pagos
    (id, organizacion_id, suscripcion_id, subtotal, itbis, total, estado, referencia, procesador, creado,
     base, ajuste, ajuste_tasa, itbis_tasa, anuncio_id)
    VALUES (?, ?, ?, ?, ?, ?, 'aprobado', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id(), idOrg, idSusc, cobro.subtotal, cobro.itbis, cobro.total,
      cobro.referencia, cobro.total > 0 ? (cobro.procesador || 'demo') : 'sin-costo', t,
      cobro.base ?? 0, cobro.ajuste ?? 0, cobro.ajusteTasa ?? null, cobro.itbisTasa ?? null,
      idAnuncio || null);
}

/* La página pública de la empresa la trae el nivel Premium, pero solo
   se enciende si el RNC ya pasó por revisión. Pagar no salta la
   comprobación: el directorio dejaría de significar nada si bastara
   con contratar para aparecer en él.

   Punto aislado P14: la condición `perfil_publico` del plan se cambia
   aquí y en `apagarPerfilesSinPlan` (ver su comentario). */
function encenderPerfilSiProcede(d, idOrg, plan, t) {
  if (!plan.perfil_publico) return false;
  const org = d.prepare('SELECT tipo, estado_revision FROM organizaciones WHERE id = ?').get(idOrg);
  if (!org || org.tipo !== 'dealer' || org.estado_revision !== 'aprobada') return false;
  d.prepare('UPDATE organizaciones SET perfil_publico = 1, actualizada = ? WHERE id = ?').run(t, idOrg);
  return true;
}

/* ── Comprar capacidad ──────────────────────────────────────
   Se compran `cupo` sitios de un nivel durante `dias`. El importe ya
   viene calculado y comprobado por quien llama: aquí solo se guarda.
   El precio pactado queda congelado en la suscripción, así que subir
   la tarifa mañana no afecta a lo ya vendido. */
function comprarCupos({ idOrg, idPlan, cupo, dias, cobro }) {
  soloCero(cobro);
  const d = abrir();
  const plan = planPorId(idPlan);
  if (!plan) throw Object.assign(new Error('Plan inexistente'), { codigo: 400 });

  const t = ahora();
  let idSusc;

  d.prepare('BEGIN').run();
  try {
    // El pactado es la base, antes del ajuste: ver aprobarPago.
    idSusc = otorgarCompra(d, { idOrg, plan, cupo, dias, precioPactado: cobro.base ?? cobro.subtotal, t });
    anotarPago(d, { idOrg, idSusc, cobro, t });
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  return suscripcion(idSusc, idOrg);
}

/* Escribe la membresía comprada. Es el ÚNICO sitio que lo hace: lo
   usan la compra de importe cero, que se otorga al instante, y la
   aprobación de un cobro pendiente. Con dos copias, el día que una
   cambiara la duración o el redondeo del cupo, la misma compra daría
   membresías distintas según cómo se hubiera pagado. Va dentro de la
   transacción de quien llama. */
function otorgarCompra(d, { idOrg, plan, cupo, dias, precioPactado, t }) {
  const idSusc = id();
  const duracion = Number(dias) === 60 ? 60 : 30;

  d.prepare(`INSERT INTO suscripciones
    (id, organizacion_id, plan_id, modalidad, ciclo, estado, precio_pactado,
     anuncios_incluidos, dias_ciclo, inicio, fin, proximo_cargo, creada)
    VALUES (?, ?, ?, 'vigencia', NULL, 'activa', ?, ?, ?, ?, ?, NULL, ?)`)
    .run(idSusc, idOrg, plan.id, precioPactado, Math.max(1, Math.trunc(cupo)),
      duracion, t, sumarDias(duracion), t);

  encenderPerfilSiProcede(d, idOrg, plan, t);
  return idSusc;
}

/* Pasa un borrador a activo sostenido por la suscripción de su pago.
   Es el ÚNICO sitio que publica un borrador: lo llaman la aprobación
   de un pago (`aprobarPago`, desde `pagos.confirmarPago`) y el importe
   cero (`publicarBorradorSinCosto`), nunca una ruta. Exige que siga
   siendo borrador en el mismo UPDATE: un segundo intento no reactiva
   un anuncio vendido o retirado. Va dentro de la transacción de quien
   llama. `destacado_hasta` con el mismo criterio que `publicar` en la
   API: solo si el plan destaca. */
function activarBorrador(d, { idAnuncio, idOrg, idSusc, t }) {
  const s = suscripcion(idSusc, idOrg);
  if (!s) throw Object.assign(new Error('Esa membresía no existe'), { codigo: 404 });
  const r = d.prepare(`UPDATE anuncios SET estado = 'activo', suscripcion_id = ?, vence = ?,
                              destacado_hasta = ?, publicado = ?, actualizado = ?
                        WHERE id = ? AND organizacion_id = ? AND estado = 'borrador'`)
    .run(idSusc, s.fin, s.destacado ? s.fin : null, t, t, idAnuncio, idOrg);
  if (r.changes !== 1) {
    throw Object.assign(new Error('Ese anuncio ya no es un borrador: no se publica otra vez'), { codigo: 409 });
  }
}

/* El importe cero del particular (promoción del Estándar, D-11): el
   mismo camino que `comprarCupos` para el importe cero —suscripción de
   un cupo, pago aprobado 'sin-costo' sin NCF y activación— en una sola
   transacción. `soloCero` impide colar un importe por aquí. */
function publicarBorradorSinCosto({ idAnuncio, idOrg, idPlan, dias, cobro }) {
  soloCero(cobro);
  const d = abrir();
  const plan = planPorId(idPlan);
  if (!plan) throw Object.assign(new Error('Plan inexistente'), { codigo: 400 });

  const t = ahora();
  let idSusc;
  d.prepare('BEGIN').run();
  try {
    idSusc = otorgarCompra(d, { idOrg, plan, cupo: 1, dias, precioPactado: cobro.base ?? cobro.subtotal, t });
    anotarPago(d, { idOrg, idSusc, idAnuncio, cobro, t });
    activarBorrador(d, { idAnuncio, idOrg, idSusc, t });
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }
  return { membresia: suscripcion(idSusc, idOrg), anuncio: anuncio(idAnuncio) };
}

/* El `tipo` de la intención de un pago, en SQL. Con `json_valid`
   delante porque `json_extract` lanza ante un JSON roto, y una sola
   intención estropeada tumbaría con un 500 el panel entero de esa
   cuenta. Roto o NULL da NULL: «no es una renovación». */
const TIPO_INTENCION = (col) => `CASE WHEN json_valid(${col}) THEN json_extract(${col}, '$.tipo') END`;

/* ── Renovar (fase 05.3) ────────────────────────────────────
   Extiende una suscripción que ya existe. Es el ÚNICO sitio que lo
   hace: lo llaman la aprobación de un pago de renovación (`aprobarPago`,
   desde `pagos.confirmarPago`) y el importe cero (`renovarSinCosto`),
   nunca una ruta. Va dentro de la transacción de quien llama.

   Antes no había renovación: el anunciante volvía a publicar y nacía
   OTRO anuncio, sin sus fotos, su historial ni sus métricas. Aquí
   nunca se inserta un anuncio: el vencido vuelve a activo en la misma
   fila (D-03).

   El periodo se suma al final del actual (D-03, por defecto y
   reversible): renovar antes de tiempo no hace perder días. Si ya
   venció, cuenta desde ahora; no se cobra el hueco en que no estuvo
   publicado.

   NO toca `precio_pactado`: qué precio pactar en una renovación lo
   decide la 05.4 con el hallazgo 2 de la auditoría. */
function aplicarRenovacion(d, { idOrg, idSusc, idAnuncio = null, dias, t }) {
  const s = d.prepare(`SELECT s.*, p.destacado, p.perfil_publico
                         FROM suscripciones s JOIN planes p ON p.id = s.plan_id
                        WHERE s.id = ? AND s.organizacion_id = ?`).get(idSusc, idOrg);
  if (!s) throw Object.assign(new Error('Esa membresía no existe'), { codigo: 404 });
  if (s.estado !== 'activa' && s.estado !== 'vencida') {
    throw Object.assign(new Error('Esa membresía está cancelada: no se renueva'), { codigo: 409 });
  }
  if (!s.fin) throw Object.assign(new Error('Esa membresía no vence: no hay nada que renovar'), { codigo: 409 });

  // ISO contra ISO: se comparan como texto.
  const desde = s.fin > t ? s.fin : t;
  const hasta = sumarDias(Number(dias) === 60 ? 60 : 30, desde);

  /* Vuelven los vencidos que quepan. Primero el de la intención (el que
     el anunciante pulsó), luego los más recientes. NUNCA lanza por
     capacidad: el pago ya entró y lo pagado es el periodo; lo que no
     quepa sigue vencido y el anunciante decide cuál publicar.
     `aviso_vencido` se limpia para que el aviso de corte del ciclo
     siguiente vuelva a salir.

     La lista se lee ANTES de `refrescarAnunciosDe`, que pone
     `actualizado` a ahora en todos: leída después, «los más recientes»
     sería un orden al azar. */
  const vencidos = d.prepare(`SELECT id FROM anuncios
                               WHERE suscripcion_id = ? AND organizacion_id = ? AND estado = 'vencido'
                               ORDER BY (id = ?) DESC, actualizado DESC`).all(idSusc, idOrg, idAnuncio || '');

  d.prepare(`UPDATE suscripciones SET fin = ?, estado = 'activa'
              WHERE id = ? AND organizacion_id = ?`).run(hasta, idSusc, idOrg);
  refrescarAnunciosDe(idSusc);

  const ocupados = d.prepare(`SELECT COUNT(*) AS n FROM anuncios
                               WHERE suscripcion_id = ? AND estado IN ${ESTADOS_QUE_OCUPAN}`).get(idSusc).n;
  let libres = s.anuncios_incluidos == null ? Infinity : Math.max(0, s.anuncios_incluidos - ocupados);
  const reactivar = d.prepare(`UPDATE anuncios SET estado = 'activo', aviso_vencido = NULL, actualizado = ?
                                WHERE id = ? AND estado = 'vencido'`);
  const reactivados = [];
  for (const a of vencidos) {
    if (libres <= 0) break;
    if (reactivar.run(t, a.id).changes === 1) {
      reactivados.push(a.id);
      libres--;
    }
  }

  // Una Premium renovada vuelve a encender la página, con la misma
  // comprobación de siempre (dealer con el RNC aprobado).
  encenderPerfilSiProcede(d, idOrg, { perfil_publico: s.perfil_publico }, t);

  return { idSusc, periodo: { inicio: desde, fin: hasta }, reactivados };
}

/* El importe cero de una renovación (promoción, D-02): la misma forma
   que `publicarBorradorSinCosto`. Renovación, pago 'sin-costo' sin NCF
   y reactivación en una sola transacción; `soloCero` impide colar un
   importe por aquí. */
function renovarSinCosto({ idOrg, idSusc, idAnuncio = null, dias, cobro }) {
  soloCero(cobro);
  const d = abrir();
  const t = ahora();
  let periodo;
  d.prepare('BEGIN').run();
  try {
    ({ periodo } = aplicarRenovacion(d, { idOrg, idSusc, idAnuncio, dias, t }));
    anotarPago(d, { idOrg, idSusc, idAnuncio, cobro, t });
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }
  /* Con la promoción toda renovación es de importe cero y no pasa por
     `confirmarPago`, que es quien reprograma la renovación automática
     (06-04). Sin esto el `proximo_cargo` seguía siendo el del fin ANTERIOR
     y la tarea diaria cobraba a una suscripción recién renovada. No hace
     nada si la suscripción no tiene renovación automática. */
  reprogramarRenovacion(idSusc);
  return {
    membresia: suscripcion(idSusc, idOrg),
    anuncio: idAnuncio ? anuncio(idAnuncio) : null,
    periodo,
  };
}

/* El pago de renovación que espera para una suscripción, o null. Solo
   puede haber uno (índice único parcial de la migración
   2026-09-renovacion): la ruta devuelve este en vez de pedir otro. */
const pagoPendienteDeRenovacion = (idSusc) =>
  abrir().prepare(`SELECT * FROM pagos
                    WHERE suscripcion_id = ? AND estado = 'pendiente'
                      AND ${TIPO_INTENCION('intencion')} = 'renovacion'
                    ORDER BY creado DESC LIMIT 1`).get(idSusc) || null;

/* El pago de ampliación que espera para una suscripción, o null. Como
   con la renovación, la ruta de ampliar lo consulta ANTES de anotar
   nada y devuelve este en vez de aceptar otra operación de capacidad
   (05.4 D-12). No hay índice único: uno sobre datos que ya pudieran
   tener duplicados tumbaría el arranque. */
const pagoPendienteDeAmpliacion = (idSusc) =>
  abrir().prepare(`SELECT * FROM pagos
                    WHERE suscripcion_id = ? AND estado = 'pendiente'
                      AND ${TIPO_INTENCION('intencion')} = 'ampliacion'
                    ORDER BY creado DESC LIMIT 1`).get(idSusc) || null;

/* Las membresías que se pueden renovar: activas o vencidas, con fecha
   de fin y con cupo (las internas, sin fin ni límite, no vencen). A
   diferencia de `suscripcionesDe`, incluye las de fin pasado: son
   justo las que más necesitan el botón.

   `precio_vigente` es el del plan HOY (D-02): renovar cuesta lo que
   costaría publicar hoy, no lo pactado entonces. `renovacion_pendiente`
   es la referencia del pago que espera (sin referencia, su id: un
   pendiente nunca puede leerse como «no hay»). */
function suscripcionesRenovablesDe(idOrg) {
  const d = abrir();
  const plan = d.prepare('SELECT * FROM planes WHERE id = ?');
  return d.prepare(`
    SELECT s.*, p.nombre AS plan_nombre, p.activo AS plan_activo, p.destacado,
           (SELECT COUNT(*) FROM anuncios a
             WHERE a.suscripcion_id = s.id AND a.estado IN ${ESTADOS_QUE_OCUPAN}) AS ocupados,
           (SELECT COALESCE(pg.referencia, pg.id) FROM pagos pg
             WHERE pg.suscripcion_id = s.id AND pg.estado = 'pendiente'
               AND ${TIPO_INTENCION('pg.intencion')} = 'renovacion' LIMIT 1) AS renovacion_pendiente
      FROM suscripciones s JOIN planes p ON p.id = s.plan_id
     WHERE s.organizacion_id = ? AND s.estado IN ('activa', 'vencida')
       AND s.fin IS NOT NULL AND s.anuncios_incluidos IS NOT NULL
     ORDER BY s.fin`).all(idOrg)
    .map((s) => ({ ...s, precio_vigente: conPrecioVigente(plan.get(s.plan_id)).precio_vigente }));
}

const suscripcionRenovable = (idSusc, idOrg) =>
  suscripcionesRenovablesDe(idOrg).find((s) => s.id === idSusc) || null;

/* La casilla de renovación automática (D-11). Se guarda y nunca se
   marca por defecto; el cobro llega con CardNet (fase 6). Al activarla
   queda la fecha y el texto aceptado TAL CUAL: es la prueba del
   consentimiento. Al desactivarla se conservan como historial. Solo el
   dueño: filtra por organización. */
function guardarRenovacionAutomatica({ idSusc, idOrg, activar, texto }) {
  const d = abrir();
  const r = activar
    ? d.prepare(`UPDATE suscripciones SET renovacion_automatica = 1, renovacion_aceptada = ?, renovacion_texto = ?
                  WHERE id = ? AND organizacion_id = ?`).run(ahora(), texto || null, idSusc, idOrg)
    : d.prepare(`UPDATE suscripciones SET renovacion_automatica = 0
                  WHERE id = ? AND organizacion_id = ?`).run(idSusc, idOrg);
  return r.changes > 0;
}

/* ── Cobros con importe: pendiente → aprobado | rechazado ────
   Un cobro con importe no se da por cobrado al anotarlo. Nace
   'pendiente' con lo que se compró guardado en `intencion`, y solo la
   transición a 'aprobado' otorga los cupos. Antes se aprobaba a mano
   en el SQL y un rechazo de tarjeta habría dejado cupos regalados y un
   NCF de dinero que no entró.

   El importe cero no pasa por aquí: sigue aprobado al instante por
   `comprarCupos`/`ampliarCupos`, porque no hay nada que esperar. */
function registrarCobro({ idOrg, idSusc = null, idAnuncio = null, cobro, intencion }) {
  if (!(cobro && cobro.total > 0)) {
    throw Object.assign(
      new Error('registrarCobro es para cobros con importe; el importe cero se aprueba al instante por su propio camino'),
      { codigo: 500 });
  }
  /* El cobro tiene que salir entero de `precios.desglose`: el servidor
     nunca guarda un importe armado a mano ni uno que venga del
     navegador. Un cobro sin base o que no cuadra dejaría un
     comprobante cuyo gravado + ITBIS no es lo cobrado, y eso ante la
     DGII no se arregla después. */
  if (!Number.isInteger(cobro.base) || !Number.isInteger(cobro.ajuste)
    || cobro.subtotal !== cobro.base + cobro.ajuste || cobro.total !== cobro.subtotal + cobro.itbis) {
    throw Object.assign(
      new Error('El cobro no cuadra: tiene que salir de precios.desglose (base + ajuste = subtotal, subtotal + ITBIS = total)'),
      { codigo: 500 });
  }
  const d = abrir();
  const idPago = id();
  const t = ahora();
  /* El índice único parcial `ux_pagos_anuncio_pendiente` frena un
     segundo pendiente para el mismo anuncio aunque dos peticiones
     lleguen a la vez; aquí solo se traduce su error a un 409 legible. */
  try {
    d.prepare(`INSERT INTO pagos
      (id, organizacion_id, suscripcion_id, subtotal, itbis, total, estado, referencia, procesador,
       creado, intencion, confirmado, actualizado, base, ajuste, ajuste_tasa, itbis_tasa, anuncio_id)
      VALUES (?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`)
      .run(idPago, idOrg, idSusc, cobro.subtotal, cobro.itbis, cobro.total,
        cobro.referencia || null, cobro.procesador || 'demo', t, JSON.stringify(intencion || null), t,
        cobro.base, cobro.ajuste, cobro.ajusteTasa ?? null, cobro.itbisTasa ?? null, idAnuncio || null);
  } catch (e) {
    /* La renovación primero: con anuncio chocan los dos índices y el
       que salte es cuestión de orden; lo que el anunciante tiene que
       saber es que la membresía ya espera un pago. */
    if (intencion && intencion.tipo === 'renovacion' && /UNIQUE constraint failed/i.test(e.message)) {
      throw Object.assign(new Error('Esa membresía ya tiene una renovación en espera'), { codigo: 409 });
    }
    if (idAnuncio && /UNIQUE constraint failed/i.test(e.message)) {
      throw Object.assign(new Error('Ese anuncio ya tiene un pago en espera'), { codigo: 409 });
    }
    throw e;
  }
  return pagoPorId(idPago);
}

/* La transición pendiente → aprobado en la base: otorga lo comprado y
   marca el pago en UNA transacción. Si algo falla a mitad, el ROLLBACK
   deshace los cupos y el pago sigue pendiente; nunca quedan cupos sin
   pago aprobado ni un pago aprobado sin sus cupos.

   Repetirla no hace nada: si el pago ya no está pendiente se devuelve
   tal cual con `yaEstaba: true`. Eso cubre la confirmación que llega
   dos veces y el intento de aprobar un pago ya rechazado.

   No emite comprobante: eso lo hace `tools/pagos.js`, que es quien
   conoce `facturas` y quien la llama. Las rutas no la llaman directo.

   Va con SAVEPOINT y no con BEGIN porque tiene que poder ir dentro de
   `enNombreDe` (que ya abrió el suyo): marcar una transferencia como
   recibida desde la consola deja cupos y anotación en la misma
   transacción, y con BEGIN fallaba siempre, porque un BEGIN anidado
   lanza en SQLite. Suelta, fuera de transacción, un SAVEPOINT se
   comporta como un BEGIN. Mismo criterio que `resolverSolicitud`. */
function aprobarPago(idPago) {
  const d = abrir();
  const t = ahora();
  let membresia = null;
  // Solo en una renovación: el tramo PAGADO, que es lo que imprime el
  // comprobante (la membresía entera empezó mucho antes).
  let periodo = null;

  d.prepare('SAVEPOINT aprobar_pago').run();
  try {
    const pago = pagoPorId(idPago);
    if (!pago) throw Object.assign(new Error('Ese pago no existe'), { codigo: 404 });

    if (pago.estado !== 'pendiente') {
      d.prepare('RELEASE aprobar_pago').run();
      return {
        pago,
        membresia: pago.suscripcion_id ? suscripcion(pago.suscripcion_id, pago.organizacion_id) : null,
        yaEstaba: true,
        periodo: null,
      };
    }

    let intencion = null;
    try { intencion = JSON.parse(pago.intencion); } catch (_) { /* se trata abajo */ }
    if (!intencion) throw Object.assign(new Error(`El pago ${idPago} no guarda qué se compró`), { codigo: 500 });

    let idSusc;
    if (intencion.tipo === 'compra') {
      const plan = planPorId(intencion.idPlan);
      if (!plan) throw Object.assign(new Error('Plan inexistente'), { codigo: 400 });
      idSusc = otorgarCompra(d, {
        idOrg: pago.organizacion_id, plan, cupo: intencion.cupo, dias: intencion.dias,
        /* El pactado es la base, antes del ajuste. Si guardara el
           gravado, una renovación o ampliación al pactado (05.3/05.4)
           le sumaría el 3 % otra vez. Un pago de antes del precio
           único no tiene base: su subtotal era la base. */
        precioPactado: pago.base ?? pago.subtotal, t,
      });
      d.prepare('UPDATE pagos SET suscripcion_id = ? WHERE id = ?').run(idSusc, idPago);
    } else if (intencion.tipo === 'ampliacion') {
      /* Se SUMA lo pagado en vez de fijar el cupo nuevo: si entre la
         compra y la confirmación el cupo cambió, fijar el absoluto
         regalaría o quitaría cupos. `anadidos` es justo lo cobrado. */
      idSusc = intencion.idSusc;
      /* Solo se amplía una membresía viva. La consola ya lo frenaba con
         `membresiaViva`, pero CardNet (fase 6) y cualquier otra llamada
         a `confirmarPago` no: sumar capacidad a lo vencido, y emitir un
         comprobante por ello, no se deshace (lo anotó la 05.3-01). El
         SAVEPOINT deshace todo: ni cupos, ni comprobante, ni NCF. */
      const viva = d.prepare(`SELECT 1 FROM suscripciones
                               WHERE id = ? AND organizacion_id = ? AND estado = 'activa'
                                 AND (fin IS NULL OR fin > ?)`)
        .get(idSusc, pago.organizacion_id, t);
      if (!viva) {
        throw Object.assign(new Error('Esa membresía ya venció: no se le suma capacidad'), { codigo: 409 });
      }
      const r = d.prepare(`UPDATE suscripciones SET anuncios_incluidos = anuncios_incluidos + ?
                            WHERE id = ? AND organizacion_id = ?`)
        .run(Math.trunc(intencion.anadidos), idSusc, pago.organizacion_id);
      if (r.changes === 0) throw Object.assign(new Error('Esa membresía no existe'), { codigo: 404 });
    } else if (intencion.tipo === 'publicacion') {
      /* Cada publicación del particular es una suscripción de UN cupo
         nacida con su pago (cadena Plan → Suscripción → Anuncio de la
         auditoría §3). El `cupo` de la intención se ignora a propósito
         y siempre es 1: un pago nunca sostiene dos anuncios. Todo va en
         este SAVEPOINT, así que si la activación falla tampoco queda la
         suscripción y el pago sigue pendiente. */
      const plan = planPorId(intencion.idPlan);
      if (!plan) throw Object.assign(new Error('Plan inexistente'), { codigo: 400 });
      const a = d.prepare('SELECT estado, organizacion_id FROM anuncios WHERE id = ?').get(intencion.idAnuncio);
      if (!a || a.organizacion_id !== pago.organizacion_id) {
        throw Object.assign(new Error('El borrador de este pago ya no existe'), { codigo: 404 });
      }
      if (a.estado !== 'borrador') {
        throw Object.assign(new Error('Ese anuncio ya no es un borrador: no se publica otra vez'), { codigo: 409 });
      }
      idSusc = otorgarCompra(d, {
        idOrg: pago.organizacion_id, plan, cupo: 1, dias: intencion.dias,
        precioPactado: pago.base ?? pago.subtotal, t,
      });
      d.prepare('UPDATE pagos SET suscripcion_id = ? WHERE id = ?').run(idSusc, idPago);
      activarBorrador(d, { idAnuncio: intencion.idAnuncio, idOrg: pago.organizacion_id, idSusc, t });
    } else if (intencion.tipo === 'renovacion') {
      /* Renovar extiende la suscripción que el pago nombra (fase 05.3).
         El pago nace con `suscripcion_id` y la intención lo repite: si
         no coinciden, algo armó mal el cobro y no se adivina cuál de
         las dos se pagó. `aplicarRenovacion` filtra además por la
         organización del pago: nadie renueva una membresía ajena.

         Si el anuncio de la intención se vendió o se movió entre tanto,
         la suscripción se renueva igual: es lo que se pagó. Todo va en
         este SAVEPOINT; confirmar dos veces el mismo pago cae en
         `yaEstaba` arriba y no suma dos periodos. */
      if (!intencion.idSusc || pago.suscripcion_id !== intencion.idSusc) {
        throw Object.assign(new Error('El pago no apunta a la membresía que renueva'), { codigo: 500 });
      }
      const renovada = aplicarRenovacion(d, {
        idOrg: pago.organizacion_id, idSusc: intencion.idSusc,
        idAnuncio: intencion.idAnuncio || null, dias: intencion.dias, t,
      });
      idSusc = renovada.idSusc;
      periodo = renovada.periodo;
    } else {
      throw Object.assign(new Error(`Tipo de compra desconocido: ${intencion.tipo}`), { codigo: 500 });
    }

    const r = d.prepare(`UPDATE pagos SET estado = 'aprobado', confirmado = ?, actualizado = ?
                          WHERE id = ? AND estado = 'pendiente'`).run(t, t, idPago);
    if (r.changes !== 1) throw Object.assign(new Error(`El pago ${idPago} cambió mientras se aprobaba`), { codigo: 409 });

    membresia = suscripcion(idSusc, pago.organizacion_id);
    d.prepare('RELEASE aprobar_pago').run();
  } catch (e) {
    d.prepare('ROLLBACK TO aprobar_pago').run();
    d.prepare('RELEASE aprobar_pago').run();
    throw e;
  }

  return { pago: pagoPorId(idPago), membresia, yaEstaba: false, periodo };
}

/* ── Pagos pendientes: lo que ve el comprador y lo que ve la consola ── */

/* Lo que se compró, sacado de la intención guardada. Una intención rota
   o de antes de la fase 3 no rompe el listado: sale como «Membresía»,
   igual que INTENCION_VACIA en pagos.js. */
function intencionDe(pago) {
  let i = null;
  try { i = JSON.parse(pago.intencion); } catch (_) { /* se trata abajo */ }
  return i && typeof i === 'object' ? i : { concepto: 'Membresía' };
}

/* Los pagos que una organización tiene por confirmar, lo más reciente
   primero. Va al navegador del propio cliente, así que sin la intención
   entera: sus datos fiscales no le hacen falta para ver qué debe. */
function pagosPendientesDe(idOrg) {
  return abrir().prepare(`SELECT id, referencia, total, subtotal, itbis, creado, procesador, intencion
                           FROM pagos WHERE organizacion_id = ? AND estado = 'pendiente'
                           ORDER BY creado DESC, rowid DESC`).all(idOrg)
    .map(({ intencion, ...p }) => {
      const i = intencionDe({ intencion });
      return { ...p, concepto: i.concepto || 'Membresía', tipo: i.tipo || null };
    });
}

/* Transferencias pedidas hace más de N días que nunca llegaron (Victor,
   2026-12-01: caducan solas a los 7). Solo transferencias: un cobro con
   tarjeta lo resuelve la pasarela o su conciliación. */
const transferenciasCaducadas = (dias = 7) =>
  abrir().prepare(`SELECT id, referencia, organizacion_id, intencion FROM pagos
                   WHERE procesador = 'transferencia' AND estado = 'pendiente' AND creado < ?
                   ORDER BY creado`)
    .all(new Date(Date.now() - dias * 86400000).toISOString());

const ESTADOS_CONSOLA = ['pendiente', 'aprobado', 'rechazado'];

/* Las transferencias para la consola. Solo `procesador = 'transferencia'`:
   un cobro de pasarela lo resuelve la pasarela o su reconciliación,
   nunca una persona.

   `membresiaViva`: una ampliación cuya membresía ya venció no se puede
   confirmar (no hay a qué sumarle los cupos), y la consola tiene que
   decirlo ANTES de que alguien pulse, para que la anule y devuelva el
   dinero en el banco. Una compra crea su membresía al confirmarse, así
   que para ella siempre es true. */
function pagosParaConsola({ estado = 'pendiente', limite = 200 } = {}) {
  const e = ESTADOS_CONSOLA.includes(estado) ? estado : 'pendiente';
  const tope = Math.min(Math.max(parseInt(limite, 10) || 200, 1), 500);
  return abrir().prepare(`SELECT p.id, p.organizacion_id, o.nombre AS organizacion, p.referencia,
                                 p.subtotal, p.itbis, p.total, p.estado, p.procesador, p.creado,
                                 p.confirmado, p.actualizado, p.intencion,
                                 p.base, p.ajuste, p.ajuste_tasa, p.itbis_tasa
                            FROM pagos p JOIN organizaciones o ON o.id = p.organizacion_id
                           WHERE p.procesador = 'transferencia' AND p.estado = ?
                           ORDER BY p.creado DESC, p.rowid DESC LIMIT ?`).all(e, tope)
    .map(({ intencion, ...p }) => {
      const i = intencionDe({ intencion });
      const idSusc = i.tipo === 'ampliacion' ? (i.idSusc || null) : null;
      const fila = {
        ...p,
        concepto: i.concepto || 'Membresía',
        tipo: i.tipo || null,
        idSusc,
        correoCliente: i.correoCliente || null,
        membresiaViva: i.tipo === 'ampliacion' ? !!(idSusc && suscripcion(idSusc, p.organizacion_id)) : true,
      };
      if (p.estado === 'aprobado') {
        const f = facturaDePago(p.id);
        fila.factura = f ? { numero: f.numero, ncf: f.ncf } : null;
      }
      return fila;
    });
}

/* ── Consola de solo lectura de la fase 05.4 (MOD-14) ─────
 *
 * Publicaciones por estado, pagos de TODOS los procesadores y
 * renovaciones. Ninguna escribe. Todas topadas con LIMIT (200 por
 * omisión, 500 como máximo: el droplet tiene 512 MB) y los recuentos
 * salen de un COUNT(*) agrupado, nunca de contar filas en JS. Los
 * filtros pasan por listas blancas y viajan como parámetros: ningún
 * texto del navegador llega al SQL. */

const topeConsola = (limite) => Math.min(Math.max(parseInt(limite, 10) || 200, 1), 500);

const ESTADOS_PUBLICACION_CONSOLA = ['activo', 'pausado', 'vendido', 'vencido', 'retirado', 'pendiente_pago'];

/* «Pendiente de pago» no es un estado del anuncio (05.2 D-04): es un
   borrador con un pago pendiente ligado a él. */
const PENDIENTE_DE_PAGO_SQL = `a.estado = 'borrador' AND EXISTS (
  SELECT 1 FROM pagos p WHERE p.anuncio_id = a.id AND p.estado = 'pendiente')`;

function publicacionesParaConsola({ estado = 'activo', limite = 200 } = {}) {
  const e = ESTADOS_PUBLICACION_CONSOLA.includes(estado) ? estado : 'activo';
  const d = abrir();

  const recuentos = Object.fromEntries(ESTADOS_PUBLICACION_CONSOLA.map((x) => [x, 0]));
  for (const f of d.prepare('SELECT estado, COUNT(*) AS n FROM anuncios GROUP BY estado').all()) {
    if (f.estado in recuentos) recuentos[f.estado] = f.n;
  }
  recuentos.pendiente_pago = d.prepare(
    `SELECT COUNT(*) AS n FROM anuncios a WHERE ${PENDIENTE_DE_PAGO_SQL}`).get().n;

  const donde = e === 'pendiente_pago' ? PENDIENTE_DE_PAGO_SQL : 'a.estado = ?';
  const args = e === 'pendiente_pago' ? [] : [e];
  const publicaciones = d.prepare(`
    SELECT a.id, a.marca, a.modelo, a.anio, a.categoria, a.estado, a.vence, a.creado, a.actualizado,
           o.id AS organizacion_id, o.nombre AS organizacion, o.tipo AS tipo_organizacion,
           COALESCE(pl.nombre, pe.nombre) AS plan_nombre
      FROM anuncios a
      JOIN organizaciones o ON o.id = a.organizacion_id
      LEFT JOIN suscripciones s ON s.id = a.suscripcion_id
      LEFT JOIN planes pl ON pl.id = s.plan_id
      LEFT JOIN planes pe ON pe.id = a.plan_elegido
     WHERE ${donde}
     ORDER BY a.actualizado DESC, a.rowid DESC LIMIT ?`).all(...args, topeConsola(limite));
  return { estado: e, recuentos, publicaciones };
}

const TIPOS_COBRO_CONSOLA = ['compra', 'publicacion', 'ampliacion', 'renovacion'];
const ESTADOS_COBRO_CONSOLA = ['pendiente', 'aprobado', 'rechazado', 'devuelto'];

/* Lo que devuelven cobrosParaConsola y renovacionesParaConsola por fila.
   El ajuste (el 3 %) sale AQUÍ y solo aquí, para el personal; un pago
   anterior al desglose trae base NULL y la pantalla dice «sin ajuste». */
function filasDeCobros(donde, args, limite) {
  return abrir().prepare(`
    SELECT p.id, p.organizacion_id, o.nombre AS organizacion, p.referencia, p.procesador, p.estado,
           p.base, p.ajuste, p.ajuste_tasa, p.subtotal, p.itbis, p.itbis_tasa, p.total,
           p.creado, p.confirmado, p.intencion, p.anuncio_id,
           NULLIF(TRIM(COALESCE(a.marca, '') || ' ' || COALESCE(a.modelo, '')), '') AS anuncio_titulo,
           EXISTS (SELECT 1 FROM pagos_eventos e
                    WHERE e.pago_id = p.id AND e.tipo = 'aprobado-sin-aplicar') AS sin_aplicar
      FROM pagos p
      JOIN organizaciones o ON o.id = p.organizacion_id
      LEFT JOIN anuncios a ON a.id = p.anuncio_id
     WHERE ${donde}
     ORDER BY p.creado DESC, p.rowid DESC LIMIT ?`).all(...args, topeConsola(limite))
    .map(({ intencion, sin_aplicar: sinEvento, ...p }) => {
      const i = intencionDe({ intencion });
      /* `automatica`: la renovación que cobró sola la tarea diaria (06-08), para que la consola de
         solo lectura la distinga de la que pagó el cliente a mano.
         `sinAplicar` (#147): CardNet lo aprobó y no se pudo aplicar, y todavía no se ha marcado
         devuelto; es la fila en la que la consola ofrece «Marcar devuelto» (#151). */
      return {
        ...p, concepto: i.concepto || 'Membresía', tipo: i.tipo || null, automatica: !!i.automatica,
        sinAplicar: !!sinEvento && p.estado !== 'devuelto',
      };
    });
}

function cobrosParaConsola({ tipo, estado, limite = 200 } = {}) {
  const donde = ['1 = 1'];
  const args = [];
  if (TIPOS_COBRO_CONSOLA.includes(tipo)) {
    donde.push(`${TIPO_INTENCION('p.intencion')} = ?`);
    args.push(tipo);
  }
  if (ESTADOS_COBRO_CONSOLA.includes(estado)) {
    donde.push('p.estado = ?');
    args.push(estado);
  }
  return {
    tipo: TIPOS_COBRO_CONSOLA.includes(tipo) ? tipo : null,
    estado: ESTADOS_COBRO_CONSOLA.includes(estado) ? estado : null,
    cobros: filasDeCobros(donde.join(' AND '), args, limite),
  };
}

function renovacionesParaConsola({ limite = 200 } = {}) {
  const d = abrir();
  const recuentos = { pendiente: 0, aprobado: 0, rechazado: 0 };
  for (const f of d.prepare(`SELECT p.estado, COUNT(*) AS n FROM pagos p
                              WHERE ${TIPO_INTENCION('p.intencion')} = 'renovacion'
                              GROUP BY p.estado`).all()) {
    if (f.estado in recuentos) recuentos[f.estado] = f.n;
  }
  const automaticasMarcadas = d.prepare(
    "SELECT COUNT(*) AS n FROM suscripciones WHERE renovacion_automatica = 1 AND estado = 'activa'").get().n;
  return {
    recuentos,
    renovaciones: filasDeCobros(`${TIPO_INTENCION('p.intencion')} = 'renovacion'`, [], limite),
    automaticasMarcadas,
  };
}

/* Solo un pendiente se rechaza. Un aprobado no: si el dinero entró, lo
   que procede es una devolución con su nota de crédito, que ya existe.

   Con CardNet el rechazo trae código y motivo (fase 6): se guardan en
   el pago para que el comprador y la consola vean por qué, sin tocar
   suscripciones, anuncios ni facturas. Sin segundo argumento se
   comporta como siempre. */
function rechazarPago(idPago, { codigo = null, motivo = null } = {}) {
  const r = abrir().prepare(`UPDATE pagos SET estado = 'rechazado', actualizado = ?,
                                    codigo_respuesta = COALESCE(?, codigo_respuesta),
                                    motivo = COALESCE(?, motivo)
                              WHERE id = ? AND estado = 'pendiente'`)
    .run(ahora(), codigo == null ? null : String(codigo), motivo == null ? null : String(motivo), idPago);
  return { pago: pagoPorId(idPago), cambiado: r.changes === 1 };
}

/* ── CardNet (fase 6): clientes, tarjetas, respuestas y rastro ───
   Todo el SQL de la pasarela vive aquí (D-13): tools/pagos.js, las rutas
   y la conciliación llaman a estas funciones y no tocan tablas. */

/* El cliente de una organización en un procesador. Se crea una vez: un
   segundo cliente para la misma organización dejaría tarjetas repartidas
   entre dos y ninguna renovación sabría cuál usar. */
const clienteProcesador = (idOrg, procesador) => {
  const f = abrir().prepare('SELECT cliente_id FROM clientes_procesador WHERE organizacion_id = ? AND procesador = ?')
    .get(idOrg, procesador);
  return f ? f.cliente_id : null;
};

function guardarClienteProcesador(idOrg, procesador, clienteId) {
  abrir().prepare(`INSERT OR IGNORE INTO clientes_procesador (organizacion_id, procesador, cliente_id, creado)
                   VALUES (?, ?, ?, ?)`).run(idOrg, procesador, clienteId, ahora());
  return clienteProcesador(idOrg, procesador);
}

/* Lo que sale de esta tabla hacia el navegador: sin token. */
const METODO_PUBLICO = (f) => ({
  id: f.id, marca: f.marca, ultimos4: f.ultimos4, venceMes: f.vence_mes, venceAnio: f.vence_anio,
  activo: f.activo === 1, predeterminado: f.predeterminado === 1,
});

/* Guarda una tarjeta tokenizada. Copia SOLO los campos conocidos del
   perfil (PCI: la tabla no admite nada más, ni por descuido de quien
   llame con un objeto de más). El mismo perfil dos veces es la misma
   fila: CardNet puede repetir el aviso y el cliente puede repetir el
   retorno. La primera tarjeta de la organización queda predeterminada. */
function guardarMetodoPago({ idOrg, procesador, clienteId = null, perfil }) {
  if (!perfil || !perfil.perfilId || !perfil.token) {
    throw Object.assign(new Error('La tarjeta no trae perfil ni token'), { codigo: 400 });
  }
  const d = abrir();
  const activo = perfil.activo === false ? 0 : 1;
  const venceMes = Number.isInteger(perfil.venceMes) ? perfil.venceMes : null;
  const venceAnio = Number.isInteger(perfil.venceAnio) ? perfil.venceAnio : null;
  const ya = d.prepare(`SELECT id FROM metodos_pago
                         WHERE organizacion_id = ? AND procesador = ? AND procesador_perfil_id = ?`)
    .get(idOrg, procesador, String(perfil.perfilId));
  if (ya) {
    d.prepare(`UPDATE metodos_pago SET token = ?, marca = ?, ultimos4 = ?, vence_mes = ?, vence_anio = ?,
                      procesador_cliente_id = COALESCE(?, procesador_cliente_id), activo = ?, borrado = NULL
                WHERE id = ?`)
      .run(String(perfil.token), perfil.marca || null, perfil.ultimos4 || null, venceMes, venceAnio,
        clienteId, activo, ya.id);
    return d.prepare('SELECT * FROM metodos_pago WHERE id = ?').get(ya.id);
  }
  const hay = d.prepare('SELECT 1 FROM metodos_pago WHERE organizacion_id = ? AND borrado IS NULL').get(idOrg);
  const idMetodo = id();
  d.prepare(`INSERT INTO metodos_pago
    (id, organizacion_id, procesador, token, marca, ultimos4, vence_mes, vence_anio, predeterminado, creado,
     procesador_cliente_id, procesador_perfil_id, activo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(idMetodo, idOrg, procesador, String(perfil.token), perfil.marca || null, perfil.ultimos4 || null,
      venceMes, venceAnio, hay ? 0 : 1, ahora(), clienteId, String(perfil.perfilId), activo);
  return d.prepare('SELECT * FROM metodos_pago WHERE id = ?').get(idMetodo);
}

/* Las tarjetas que se enseñan al dueño: sin token y sin las borradas. */
const metodosPagoDe = (idOrg) =>
  abrir().prepare(`SELECT * FROM metodos_pago WHERE organizacion_id = ? AND borrado IS NULL
                    ORDER BY predeterminado DESC, creado, id`).all(idOrg).map(METODO_PUBLICO);

/* La fila entera, CON token: uso interno del servidor para cobrar. Filtra
   por organización, así que la tarjeta de otra no se alcanza ni
   conociendo su id. */
const metodoPagoDe = (idMetodo, idOrg) =>
  abrir().prepare('SELECT * FROM metodos_pago WHERE id = ? AND organizacion_id = ? AND borrado IS NULL')
    .get(idMetodo, idOrg) || null;

const activarMetodoPago = (idMetodo, idOrg) =>
  abrir().prepare(`UPDATE metodos_pago SET activo = 1, fallos_seguidos = 0
                    WHERE id = ? AND organizacion_id = ? AND borrado IS NULL`)
    .run(idMetodo, idOrg).changes > 0;

/* Borrado lógico: `pagos.metodo_pago_id` tiene que seguir apuntando a la
   tarjeta con la que se cobró. Una suscripción que la usaba deja de
   renovarse sola: no se cobra con una tarjeta que el dueño quitó. */
function borrarMetodoPago(idMetodo, idOrg) {
  const d = abrir();
  const r = d.prepare(`UPDATE metodos_pago SET borrado = ?, activo = 0, predeterminado = 0
                        WHERE id = ? AND organizacion_id = ? AND borrado IS NULL`).run(ahora(), idMetodo, idOrg);
  if (r.changes === 0) return false;
  d.prepare(`UPDATE suscripciones SET renovacion_automatica = 0, proximo_cargo = NULL
              WHERE metodo_pago_id = ? AND organizacion_id = ? AND renovacion_automatica = 1`).run(idMetodo, idOrg);
  return true;
}

/* Con qué tarjeta se está cobrando este pago. Solo mientras espera: un
   pago ya resuelto no cambia de tarjeta. */
const enlazarMetodoPago = (idPago, idMetodo) =>
  abrir().prepare("UPDATE pagos SET metodo_pago_id = ? WHERE id = ? AND estado = 'pendiente'")
    .run(idMetodo, idPago).changes > 0;

/* Los fallos seguidos de una tarjeta: uno aprobado los pone a cero. */
const anotarResultadoTarjeta = (idMetodo, aprobado) =>
  abrir().prepare(aprobado
    ? 'UPDATE metodos_pago SET fallos_seguidos = 0 WHERE id = ?'
    : 'UPDATE metodos_pago SET fallos_seguidos = fallos_seguidos + 1 WHERE id = ?').run(idMetodo).changes > 0;

/* Lo que CardNet contestó, en el pago. El id de la compra no se
   sobrescribe con otro distinto: sería la respuesta de un cobro ajeno
   pegada a este pago. `intento` cuenta los envíos de cobro. */
function anotarRespuestaProcesador(idPago, { procesadorId = null, autorizacion = null, codigo = null, intento = false } = {}) {
  const pago = pagoPorId(idPago);
  if (!pago) throw Object.assign(new Error('Ese pago no existe'), { codigo: 404 });
  if (pago.procesador_id && procesadorId && String(procesadorId) !== pago.procesador_id) {
    throw Object.assign(new Error('El pago ya tiene otro id de compra en la pasarela'), { codigo: 409 });
  }
  abrir().prepare(`UPDATE pagos SET procesador_id = COALESCE(procesador_id, ?),
                          autorizacion = COALESCE(?, autorizacion),
                          codigo_respuesta = COALESCE(?, codigo_respuesta),
                          intentos = intentos + ?, actualizado = ?
                    WHERE id = ?`)
    .run(procesadorId == null ? null : String(procesadorId), autorizacion == null ? null : String(autorizacion),
      codigo == null ? null : String(codigo), intento ? 1 : 0, ahora(), idPago);
  return pagoPorId(idPago);
}

/* El rastro de solo añadir. El llamador ya limpió el cuerpo (cardnet.limpiar):
   aquí se guarda tal cual, como JSON. */
function anotarEventoPago({ pagoId = null, procesador, origen, tipo, cuerpo = null }) {
  abrir().prepare(`INSERT INTO pagos_eventos (pago_id, procesador, origen, tipo, cuerpo, creado)
                   VALUES (?, ?, ?, ?, ?, ?)`)
    .run(pagoId, procesador, origen, tipo,
      cuerpo == null ? null : (typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo)), ahora());
}

function eventosDePago(idPago) {
  return abrir().prepare('SELECT * FROM pagos_eventos WHERE pago_id = ? ORDER BY id').all(idPago).map((e) => {
    let cuerpo = e.cuerpo;
    try { cuerpo = JSON.parse(e.cuerpo); } catch (_) { /* queda el texto */ }
    return { ...e, cuerpo };
  });
}

/* Si ya se envió un cobro a la pasarela para este pago. Con intento
   enviado no se anula sin cobrar ni se abre otro: el dinero pudo salir. */
const huboIntentoDeCobro = (idPago) =>
  !!abrir().prepare("SELECT 1 FROM pagos_eventos WHERE pago_id = ? AND tipo = 'cobro-enviado' LIMIT 1").get(idPago);

/* La guarda de la 05.4 que se mira ANTES de cobrar con tarjeta: no se
   cobra algo que `aprobarPago` va a rechazar (R-05). Usa las mismas
   condiciones que cada rama de aprobarPago (que no se toca): membresía
   viva, borrador de la misma organización, suscripción renovable. */
function intencionAplicable(pago) {
  const d = abrir();
  let i = null;
  try { i = JSON.parse(pago.intencion); } catch (_) { /* se trata abajo */ }
  if (!i || typeof i !== 'object') return { ok: false, codigo: 'intencion-invalida' };

  if (i.tipo === 'compra') {
    const plan = planPorId(i.idPlan);
    return plan && plan.activo !== 0 ? { ok: true } : { ok: false, codigo: 'plan-inexistente' };
  }
  if (i.tipo === 'ampliacion') {
    const viva = d.prepare(`SELECT 1 FROM suscripciones
                             WHERE id = ? AND organizacion_id = ? AND estado = 'activa'
                               AND (fin IS NULL OR fin > ?)`).get(i.idSusc, pago.organizacion_id, ahora());
    return viva ? { ok: true } : { ok: false, codigo: 'membresia-vencida' };
  }
  if (i.tipo === 'publicacion') {
    const a = d.prepare('SELECT estado, organizacion_id FROM anuncios WHERE id = ?').get(i.idAnuncio);
    return a && a.organizacion_id === pago.organizacion_id && a.estado === 'borrador'
      ? { ok: true } : { ok: false, codigo: 'publicacion-huerfana' };
  }
  if (i.tipo === 'renovacion') {
    return i.idSusc && pago.suscripcion_id === i.idSusc && suscripcionRenovable(i.idSusc, pago.organizacion_id)
      ? { ok: true } : { ok: false, codigo: 'renovacion-huerfana' };
  }
  return { ok: false, codigo: 'intencion-invalida' };
}

/* Renovación automática con tarjeta. Convive con
   `guardarRenovacionAutomatica` de la 05.3, que no se toca (la sigue
   usando api.js hasta el 06-05): el consentimiento es el mismo texto de
   la 05.3; la tarjeta es con qué se cobra. `proximo_cargo` es la fecha
   del PRÓXIMO INTENTO (fin − 3 días), no del vencimiento. Solo con una
   tarjeta activa de la misma organización: si no, no cambia nada. */
function activarRenovacionConTarjeta({ idSusc, idOrg, idMetodo, texto, aceptada = null }) {
  const d = abrir();
  const s = d.prepare('SELECT fin FROM suscripciones WHERE id = ? AND organizacion_id = ?').get(idSusc, idOrg);
  if (!s || !s.fin) return false;
  const tarjeta = d.prepare(`SELECT 1 FROM metodos_pago
                              WHERE id = ? AND organizacion_id = ? AND activo = 1 AND borrado IS NULL`).get(idMetodo, idOrg);
  if (!tarjeta) return false;
  return d.prepare(`UPDATE suscripciones SET renovacion_automatica = 1, renovacion_aceptada = ?, renovacion_texto = ?,
                           metodo_pago_id = ?, renovacion_intentos = 0, proximo_cargo = ?
                     WHERE id = ? AND organizacion_id = ?`)
    .run(aceptada || ahora(), texto || null, idMetodo, sumarDias(-3, s.fin), idSusc, idOrg).changes > 0;
}

/* Desactivar: siempre se puede. La fecha y el texto aceptados se
   conservan como historial, igual que en la 05.3. */
const desactivarRenovacion = (idSusc, idOrg) =>
  abrir().prepare(`UPDATE suscripciones SET renovacion_automatica = 0, proximo_cargo = NULL
                    WHERE id = ? AND organizacion_id = ?`).run(idSusc, idOrg).changes > 0;

/* Tras renovar (a mano o sola) el ciclo es otro: los intentos vuelven a
   cero y el próximo intento cae 3 días antes del NUEVO fin. Idempotente:
   repetirla da lo mismo. Sin renovación automática no toca nada. */
function reprogramarRenovacion(idSusc) {
  const d = abrir();
  const s = d.prepare('SELECT fin, renovacion_automatica AS auto FROM suscripciones WHERE id = ?').get(idSusc);
  if (!s || s.auto !== 1 || !s.fin) return false;
  d.prepare('UPDATE suscripciones SET renovacion_intentos = 0, proximo_cargo = ? WHERE id = ?')
    .run(sumarDias(-3, s.fin), idSusc);
  return true;
}

/* ── La renovación automática (06-08) ──────────────────────────
   Todo el calendario va por DÍAS, no por horas. El temporizador de la
   tanda diaria tiene `RandomizedDelaySec=300` y puede haberse retrasado;
   un reintento a «ahora + 24 h» exactas se saltaría un día cuando la
   tarea corre unos minutos antes que la víspera. Por eso `proximo_cargo`
   se compara por su día (AAAA-MM-DD, en UTC) con el día de `ahora`: la
   tarea de cualquier hora de ese día lo recoge, y los tres intentos caen
   en fin − 3, fin − 2 y fin − 1. Los `proximo_cargo` que fijan
   `activarRenovacionConTarjeta` y `reprogramarRenovacion` (fin − 3 días
   con su hora) valen igual: solo importa su día. */
const diaDe = (t) => new Date(t).toISOString().slice(0, 10);
const comienzoDelDiaSiguiente = (t) => new Date(Date.parse(`${diaDe(t)}T00:00:00.000Z`) + 86400000).toISOString();
const MAX_INTENTOS_RENOVACION = 3;

/* Propietario de la organización: a quien se avisa y se factura. */
const SQL_PROPIETARIO = `(SELECT usuario_id FROM miembros WHERE organizacion_id = s.organizacion_id AND rol = 'propietario' LIMIT 1)`;

/* Las suscripciones que hoy toca cobrar solas: casilla puesta, activas,
   con un intento pendiente cuyo día ya llegó y todavía sin vencer. */
function suscripcionesPorRenovar(momento = new Date()) {
  const t = new Date(momento).toISOString();
  return abrir().prepare(`
    SELECT s.*, p.nombre AS plan_nombre, p.activo AS plan_activo,
           u.correo AS correo, u.nombre AS nombre
      FROM suscripciones s
      JOIN planes p ON p.id = s.plan_id
      LEFT JOIN usuarios u ON u.id = ${SQL_PROPIETARIO}
     WHERE s.estado = 'activa' AND s.renovacion_automatica = 1
       AND s.fin IS NOT NULL AND s.anuncios_incluidos IS NOT NULL AND s.fin > ?
       AND s.proximo_cargo IS NOT NULL AND substr(s.proximo_cargo, 1, 10) <= ?
       AND s.renovacion_intentos < ${MAX_INTENTOS_RENOVACION}
     ORDER BY s.fin`).all(t, diaDe(t))
    .map((s) => ({ ...s, precio_vigente: conPrecioVigente(planPorId(s.plan_id)).precio_vigente }));
}

/* Anota un intento ANTES de cobrar: si el proceso muere a mitad, la
   tarea no repite el intento el mismo día. El siguiente cae al comienzo
   del día que sigue, mientras sea anterior al día de `fin` y queden
   intentos; si no, NULL y la suscripción vence por el camino de siempre. */
function anotarIntentoRenovacion(idSusc, momento = new Date()) {
  const d = abrir();
  const s = d.prepare('SELECT fin, renovacion_intentos AS n FROM suscripciones WHERE id = ?').get(idSusc);
  if (!s) return null;
  const intentos = (s.n || 0) + 1;
  const sig = comienzoDelDiaSiguiente(momento);
  const proximo = intentos < MAX_INTENTOS_RENOVACION && s.fin && sig.slice(0, 10) < s.fin.slice(0, 10) ? sig : null;
  d.prepare('UPDATE suscripciones SET renovacion_intentos = ?, proximo_cargo = ? WHERE id = ?')
    .run(intentos, proximo, idSusc);
  return { intentos, proximo, quedan: proximo ? MAX_INTENTOS_RENOVACION - intentos : 0 };
}

/* Con qué nombre sale el comprobante de una renovación sola: el cliente
   del último pago aprobado de la suscripción (con su RNC si lo tenía);
   si no hay, los últimos datos fiscales de la organización; si tampoco,
   el propietario. */
function clienteDeRenovacion(idSusc) {
  const d = abrir();
  const s = d.prepare(`SELECT s.organizacion_id AS org, u.correo, u.nombre
                         FROM suscripciones s LEFT JOIN usuarios u ON u.id = ${SQL_PROPIETARIO}
                        WHERE s.id = ?`).get(idSusc);
  if (!s) return {};
  const ultimo = d.prepare(`SELECT intencion FROM pagos
                             WHERE suscripcion_id = ? AND estado = 'aprobado' AND total > 0
                             ORDER BY confirmado DESC, creado DESC, rowid DESC LIMIT 1`).get(idSusc);
  if (ultimo) {
    const c = intencionDe({ intencion: ultimo.intencion }).cliente;
    if (c && typeof c === 'object' && Object.keys(c).length) return c;
  }
  return ultimosDatosFiscales(s.org) || { razonSocial: s.nombre || null, correo: s.correo || null };
}

/* El único anuncio de una suscripción (la del particular por publicación),
   o null si tiene varios (capacidad del dealer) o ninguno. */
function anuncioUnicoDeSuscripcion(idSusc) {
  const filas = abrir().prepare(`SELECT id FROM anuncios WHERE suscripcion_id = ? AND estado <> 'borrador' LIMIT 2`).all(idSusc);
  return filas.length === 1 ? filas[0].id : null;
}

/* Quien cobra solo necesita saber si la tarjeta se puede usar. */
const tarjetaUsable = (m) => !!m && m.activo === 1 && !m.borrado && (m.fallos_seguidos || 0) < 3;

/* Los avisos de 7 días: casilla puesta, activa, fin dentro de la semana y
   aún sin aviso de ESTE ciclo (`renovacion_avisada` guarda el `fin`
   avisado; al renovarse el fin cambia y el ciclo siguiente avisa otra
   vez). Trae la tarjeta y la fecha del primer intento. */
function suscripcionesPorAvisar(momento = new Date()) {
  const t = new Date(momento).toISOString();
  const d = abrir();
  return d.prepare(`
    SELECT s.*, p.nombre AS plan_nombre, p.activo AS plan_activo,
           u.correo AS correo, u.nombre AS nombre
      FROM suscripciones s
      JOIN planes p ON p.id = s.plan_id
      LEFT JOIN usuarios u ON u.id = ${SQL_PROPIETARIO}
     WHERE s.estado = 'activa' AND s.renovacion_automatica = 1 AND s.metodo_pago_id IS NOT NULL
       AND s.fin IS NOT NULL AND s.anuncios_incluidos IS NOT NULL
       AND s.fin > ? AND s.fin <= ?
       AND COALESCE(s.renovacion_avisada, '') <> s.fin
     ORDER BY s.fin`).all(t, sumarDias(7, t))
    .map((s) => {
      const m = d.prepare('SELECT * FROM metodos_pago WHERE id = ? AND organizacion_id = ? AND borrado IS NULL')
        .get(s.metodo_pago_id, s.organizacion_id) || null;
      const primero = s.proximo_cargo && diaDe(s.proximo_cargo) > diaDe(t) ? diaDe(s.proximo_cargo) : diaDe(t);
      return {
        ...s, precio_vigente: conPrecioVigente(planPorId(s.plan_id)).precio_vigente,
        marca: m ? m.marca : null, ultimos4: m ? m.ultimos4 : null,
        usable: tarjetaUsable(m) && s.plan_activo === 1, primerIntento: primero,
      };
    });
}

const anotarAvisoRenovacion = (idSusc, fin) =>
  abrir().prepare('UPDATE suscripciones SET renovacion_avisada = ? WHERE id = ?').run(fin, idSusc).changes > 0;

/* Las tarjetas que vencen en 15 días o menos (o ya vencidas) y sostienen
   alguna renovación automática viva. Vencen el último día del mes que
   dice el perfil. Un aviso por tarjeta y vencimiento (`AAAA-MM`). */
function tarjetasPorVencer(momento = new Date()) {
  const t = new Date(momento).getTime();
  const filas = abrir().prepare(`
    SELECT m.*, u.correo AS correo, u.nombre AS nombre
      FROM metodos_pago m
      LEFT JOIN usuarios u ON u.id = (SELECT usuario_id FROM miembros WHERE organizacion_id = m.organizacion_id AND rol = 'propietario' LIMIT 1)
     WHERE m.borrado IS NULL AND m.vence_mes IS NOT NULL AND m.vence_anio IS NOT NULL
       AND EXISTS (SELECT 1 FROM suscripciones s WHERE s.metodo_pago_id = m.id AND s.estado = 'activa' AND s.renovacion_automatica = 1)`).all();
  return filas
    .map((m) => {
      const mes = `${m.vence_anio}-${String(m.vence_mes).padStart(2, '0')}`;
      const ultimoDia = Date.UTC(m.vence_anio, m.vence_mes, 0);
      return { ...m, mes, faltan: (ultimoDia - t) / 86400000 };
    })
    .filter((m) => m.faltan <= 15 && m.aviso_vencimiento !== m.mes);
}

const anotarAvisoVencimiento = (idMetodo, mes) =>
  abrir().prepare('UPDATE metodos_pago SET aviso_vencimiento = ? WHERE id = ?').run(mes, idMetodo).changes > 0;

/* Los cobros de CardNet que llevan más de `minutos` esperando: la red de
   seguridad de la conciliación. Los que ya tienen el evento
   `aprobado-sin-aplicar` se excluyen: el dinero entró, no hay nada que
   reintentar y solo falta devolverlo a mano. */
function pagosCardnetPorReconciliar({ minutos = 10, ahora: hasta = new Date() } = {}) {
  const limite = new Date(new Date(hasta).getTime() - minutos * 60000).toISOString();
  const d = abrir();
  return d.prepare(`SELECT * FROM pagos WHERE procesador = 'cardnet' AND estado = 'pendiente' AND creado < ?
                    ORDER BY creado`).all(limite)
    .map((p) => ({
      ...p,
      huboIntento: huboIntentoDeCobro(p.id),
      sinAplicar: !!d.prepare("SELECT 1 FROM pagos_eventos WHERE pago_id = ? AND tipo = 'aprobado-sin-aplicar' LIMIT 1").get(p.id),
    }))
    .filter((p) => !p.sinAplicar);
}

/* Lo que sale en la sección «Pasarela de pago» del informe a gerencia
   (06-06). Tres consultas, todas de lectura.

   `descuadresEntre`: los pagos que la conciliación tuvo que completar
   porque ni el navegador ni el aviso de CardNet lo hicieron. `hasta` es
   un día (como en `informe`) y cuenta entero. */
function descuadresEntre(desde, hasta) {
  const tope = /^\d{4}-\d{2}-\d{2}$/.test(String(hasta)) ? `${hasta}T23:59:59Z` : hasta;
  return abrir().prepare(`SELECT p.id, p.referencia, p.total, e.creado
                            FROM pagos_eventos e JOIN pagos p ON p.id = e.pago_id
                           WHERE e.tipo = 'descuadre' AND e.creado >= ? AND e.creado <= ?
                           ORDER BY e.id`).all(desde, tope);
}

/* Pendientes de tarjeta que llevan más de `minutos` esperando. Los que ya
   tienen `aprobado-sin-aplicar` no se cuentan aquí: salen en
   `cobrosSinAplicar`, y contarlos dos veces daría una cifra que no cuadra. */
function pagosCardnetAtascados({ minutos = 60, ahora: hasta = new Date() } = {}) {
  const limite = new Date(new Date(hasta).getTime() - minutos * 60000).toISOString();
  return abrir().prepare(`SELECT p.id, p.referencia, p.total, p.creado FROM pagos p
                           WHERE p.procesador = 'cardnet' AND p.estado = 'pendiente' AND p.creado < ?
                             AND NOT EXISTS (SELECT 1 FROM pagos_eventos e
                                              WHERE e.pago_id = p.id AND e.tipo = 'aprobado-sin-aplicar')
                           ORDER BY p.creado`).all(limite);
}

/* Cobros que el banco aprobó y que no se pudieron aplicar: hay que
   devolver el dinero a mano. Se busca por el EVENTO y no por el estado
   del pago: un aprobado de CardNet que llega sobre un pago ya rechazado
   (`reemplazado`, `abandonado`) queda `rechazado` en nuestra base, y
   buscar «pendientes» lo dejaría invisible. Un pago sale una sola vez. */
function cobrosSinAplicar() {
  return abrir().prepare(`SELECT p.id, p.referencia, p.total, p.estado, p.organizacion_id,
                                 MIN(e.creado) AS fecha
                            FROM pagos_eventos e JOIN pagos p ON p.id = e.pago_id
                           WHERE e.tipo = 'aprobado-sin-aplicar' AND p.estado <> 'devuelto'
                           GROUP BY p.id ORDER BY MIN(e.id)`).all();
}

/* #66 (#147). El personal cierra un cobro `aprobado-sin-aplicar` después
 * de devolver el dinero en el portal de CardNet.
 *
 * Hasta ahora no había forma de cerrarlo: el banco cobró, no se otorgó
 * nada ni se emitió comprobante, y el informe lo seguía enseñando para
 * siempre como «hay que devolverlo». Esto solo DEJA CONSTANCIA:
 *   - NO emite NCF ni nota de crédito: no hubo comprobante que anular, y
 *     una B04 sin original sería un documento fiscal de algo que no
 *     ocurrió. Si el pago tiene factura, lo que toca es la B04 desde
 *     Facturas, no esto (409).
 *   - NO toca capacidad ni membresías: nunca se otorgaron.
 *   - NO llama a CardNet: la devolución del dinero se hace en su portal
 *     (CardNet está apagado y sin certificar, y una devolución por API
 *     que falle a medias dejaría el dinero en el aire).
 *
 * Vale para un pago `pendiente` o `rechazado`: un aprobado de CardNet que
 * llega sobre un pago ya rechazado (`reemplazado`, `abandonado`) queda
 * `rechazado` con el mismo evento (ver `cobrosSinAplicar`), y es el mismo
 * dinero que devolver. Lo que lo distingue es el EVENTO, no el estado.
 *
 * Estado, evento y bitácora en una sola transacción (`enNombreDe`): sin
 * anotación no hay devolución, y una devolución que falla no deja nada.
 * Repetirla responde 409 «Ya está devuelto» sin escribir. */
const MOTIVO_DEVOLUCION = { minimo: 10, maximo: 500 };

function devolverCobroSinAplicar({ idPago, idAdmin, motivo, ip } = {}) {
  const pago = idPago ? pagoPorId(idPago) : null;
  if (!pago) throw errorCodigo('Ese pago no existe', 404);

  const texto = String(motivo == null ? '' : motivo).trim();
  if (texto.length < MOTIVO_DEVOLUCION.minimo || texto.length > MOTIVO_DEVOLUCION.maximo) {
    throw errorCodigo(`Escriba el motivo de la devolución (de ${MOTIVO_DEVOLUCION.minimo} a ${MOTIVO_DEVOLUCION.maximo} caracteres).`, 400);
  }

  const d = abrir();
  return enNombreDe({
    idAdmin, idOrganizacion: pago.organizacion_id, accion: 'pago.devolver-sin-aplicar',
    objetoTipo: 'pago', objetoId: pago.id, motivo: texto, ip,
  }, () => {
    // Se relee dentro de la transacción: otro pudo resolverlo entre medias.
    const actual = pagoPorId(pago.id);
    if (actual.estado === 'devuelto') throw errorCodigo('Ya está devuelto.', 409);
    if (actual.procesador !== 'cardnet') {
      throw errorCodigo('Solo se devuelve así un cobro con tarjeta (CardNet).', 409);
    }
    if (actual.estado !== 'pendiente' && actual.estado !== 'rechazado') {
      throw errorCodigo(`Ese pago está ${actual.estado}: no es un cobro sin aplicar.`, 409);
    }
    const sinAplicar = d.prepare(`SELECT 1 FROM pagos_eventos
                                   WHERE pago_id = ? AND tipo = 'aprobado-sin-aplicar' LIMIT 1`).get(actual.id);
    if (!sinAplicar) {
      throw errorCodigo('Ese cobro no consta como aprobado sin aplicar: no hay nada que devolver.', 409);
    }
    if (facturaDePago(actual.id)) {
      throw errorCodigo('Ese pago tiene comprobante: para devolverlo, anúlelo con una nota de crédito en Facturas.', 409);
    }

    const t = ahora();
    const hecho = d.prepare(`UPDATE pagos SET estado = 'devuelto', actualizado = ?
                              WHERE id = ? AND estado = ?`).run(t, actual.id, actual.estado);
    if (hecho.changes !== 1) throw errorCodigo('Ese pago cambió mientras tanto. Recargue la lista.', 409);

    anotarEventoPago({
      pagoId: actual.id, procesador: actual.procesador, origen: 'consola', tipo: 'devuelto-manual',
      cuerpo: { motivo: texto, idAdmin, estadoAnterior: actual.estado },
    });

    const despues = pagoPorId(actual.id);
    return {
      antes: { estado: actual.estado },
      despues: { estado: despues.estado, referencia: despues.referencia, total: despues.total },
      resultado: despues,
    };
  });
}

/* ── Membresía de las cuentas internas ──────────────────────
   Las cuentas del equipo no compran capacidad. Se les da una única
   membresía Premium sin límite y sin fecha de fin, creada la primera
   vez que publican.

   Es una membresía de verdad y no un caso especial repartido por el
   código: así el panel, el asistente y el cambio de plan funcionan
   igual para ellas que para cualquiera, sin condicionales sueltos. */
function membresiaInterna(idOrg) {
  const d = abrir();
  const ya = d.prepare(`SELECT id FROM suscripciones
     WHERE organizacion_id = ? AND estado = 'activa' AND precio_pactado = 0
       AND anuncios_incluidos IS NULL AND fin IS NULL
     ORDER BY creada LIMIT 1`).get(idOrg);
  if (ya) return suscripcion(ya.id, idOrg);

  const plan = planPorId('premium') || planPorId('destacado');
  const idSusc = id();
  const t = ahora();

  d.prepare(`INSERT INTO suscripciones
    (id, organizacion_id, plan_id, modalidad, ciclo, estado, precio_pactado,
     anuncios_incluidos, dias_ciclo, inicio, fin, proximo_cargo, creada)
    VALUES (?, ?, ?, 'vigencia', NULL, 'activa', 0, NULL, NULL, ?, NULL, NULL, ?)`)
    .run(idSusc, idOrg, plan.id, t, t);

  encenderPerfilSiProcede(d, idOrg, plan, t);
  return suscripcion(idSusc, idOrg);
}

/* ── Ampliar a mitad de ciclo ───────────────────────────────
   Sube el cupo de una membresía viva sin mover su fecha de fin. El
   importe lo calcula precios.js con los días que queden; aquí se
   guarda y se anota el cobro contra la misma suscripción, para que la
   factura del anunciante cuente la historia completa. */
function ampliarCupos({ idSusc, idOrg, cupoNuevo, cobro }) {
  soloCero(cobro);
  const d = abrir();
  const s = suscripcion(idSusc, idOrg);
  if (!s) throw Object.assign(new Error('Esa membresía no existe'), { codigo: 404 });

  const t = ahora();
  d.prepare('BEGIN').run();
  try {
    d.prepare('UPDATE suscripciones SET anuncios_incluidos = ? WHERE id = ? AND organizacion_id = ?')
      .run(Math.trunc(cupoNuevo), idSusc, idOrg);
    anotarPago(d, { idOrg, idSusc, cobro, t });
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  return suscripcion(idSusc, idOrg);
}

/* ── Mover un equipo de un cupo a otro ──────────────────────
   Lo que el anunciante entiende como "cambiar este camión a
   Destacado". El anuncio pasa a ocupar un cupo de la otra membresía y
   hereda sus condiciones: hasta cuándo se publica y si sale destacado.

   Esas dos fechas se recalculan aquí y solo aquí. Mantenerlas a mano
   en cada sitio que toca un anuncio es de donde salen los anuncios
   que caducan cuando no debían. */
function moverAnuncioDeSuscripcion({ idAnuncio, idOrg, idSusc }) {
  const d = abrir();
  const s = suscripcion(idSusc, idOrg);
  if (!s) throw Object.assign(new Error('Esa membresía no existe'), { codigo: 404 });

  const t = ahora();
  d.prepare(`UPDATE anuncios
       SET suscripcion_id = ?, vence = ?, destacado_hasta = ?, actualizado = ?
     WHERE id = ? AND organizacion_id = ?`)
    .run(idSusc, s.fin, s.destacado ? (s.fin || sumarDias(15)) : null, t, idAnuncio, idOrg);

  return anuncio(idAnuncio);
}

/* Rehace las fechas de los anuncios que sostiene una membresía. Se
   llama al renovar (`aplicarRenovacion`): la suscripción estira su fin
   y los anuncios tienen que estirarse con ella.

   Solo los que la membresía sostiene o puede volver a sostener
   (activo, pausado, vencido). El `vence` de un vendido o retirado es
   historial: reescribirlo diría que estuvo publicado hasta una fecha en
   que ya no lo estaba. Un borrador no tiene fechas todavía.

   Usa `abrir()`, la misma conexión de quien la llama, así que dentro
   del SAVEPOINT de `aprobarPago` va en la misma transacción. */
const refrescarAnunciosDe = (idSusc) => {
  const d = abrir();
  const s = d.prepare(`SELECT s.fin, p.destacado FROM suscripciones s
    JOIN planes p ON p.id = s.plan_id WHERE s.id = ?`).get(idSusc);
  if (!s) return 0;
  return d.prepare(`UPDATE anuncios SET vence = ?, destacado_hasta = ?, actualizado = ?
                     WHERE suscripcion_id = ? AND estado IN ('activo', 'pausado', 'vencido')`)
    .run(s.fin, s.destacado ? s.fin : null, ahora(), idSusc).changes;
};

/* ── Anuncios ───────────────────────────────────────────── */

/* Dónde está la máquina: ya en el país o bajo pedido (se importa tras
   la venta). Lo que no sea exactamente «bajo-pedido» se guarda como en
   el país, que es lo normal y lo que el anuncio afirmaba antes de
   existir el campo. */
const DISPONIBILIDADES = ['en-pais', 'bajo-pedido'];
const disponibilidadValida = (v) => (v === 'bajo-pedido' ? 'bajo-pedido' : 'en-pais');

function crearAnuncio(datos) {
  const d = abrir();
  const idAnuncio = id();
  const t = ahora();

  d.prepare('BEGIN').run();
  try {
    d.prepare(`INSERT INTO anuncios (
      id, organizacion_id, sucursal_id, usuario_id, suscripcion_id, estado,
      categoria, subcategoria, marca, modelo, anio, condicion, uso_valor, uso_unidad,
      serie, potencia, peso, implementos, especificaciones, implementos_lista,
      descripcion, provincia, municipio,
      precio, moneda, modalidad_precio, precio_minimo, itbis_incluido, permuta,
      financiamiento, video, disponibilidad,
      motor_marca, motor_modelo, transmision_marca, transmision_modelo,
      destacado_hasta, publicado, vence, creado)
      VALUES (?, ?, ?, ?, ?, 'activo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(idAnuncio, datos.idOrg, datos.idSucursal || null, datos.idUsuario || null,
        datos.idSuscripcion || null,
        datos.categoria, datos.subcategoria || null, datos.marca, datos.modelo,
        datos.anio, datos.condicion || null, datos.usoValor || null, datos.usoUnidad || 'h',
        datos.serie || null, datos.potencia || null, datos.peso || null,
        datos.implementos || null, datos.especificaciones || null, datos.implementosLista || null,
        datos.descripcion || null,
        datos.provincia || null, datos.municipio || null,
        datos.precio ?? null, datos.moneda || 'DOP', datos.modalidadPrecio || 'fijo',
        datos.precioMinimo || null, datos.itbisIncluido ? 1 : 0, datos.permuta ? 1 : 0,
        datos.financiamiento ? 1 : 0, datos.video || null,
        disponibilidadValida(datos.disponibilidad),
        datos.motorMarca || null, datos.motorModelo || null,
        datos.transmisionMarca || null, datos.transmisionModelo || null,
        datos.destacadoHasta || null, t, datos.vence || null, t);

    /* Cada foto llega como {url, miniatura}, ya subidas a disco por
       /api/fotos. Se admite también una cadena suelta para no romper
       el seed ni ningún script antiguo que pase solo la URL. */
    const foto = d.prepare('INSERT INTO anuncio_fotos (id, anuncio_id, url, miniatura, orden, creada) VALUES (?, ?, ?, ?, ?, ?)');
    (datos.fotos || []).forEach((f, i) => {
      const url = typeof f === 'string' ? f : f.url;
      const mini = typeof f === 'string' ? null : (f.miniatura || null);
      foto.run(id(), idAnuncio, url, mini, i, t);
    });

    /* Los videos llegan ya subidos a disco por /api/videos, igual que
       las fotos: aquí solo se guarda la ruta. El recorte al tope del
       plan se hace en la API, que es quien sabe qué plan se contrató. */
    const vid = d.prepare('INSERT INTO anuncio_videos (id, anuncio_id, url, poster, duracion, orden, creada) VALUES (?, ?, ?, ?, ?, ?, ?)');
    (datos.videos || []).forEach((v, i) => {
      const url = typeof v === 'string' ? v : v.url;
      if (!url) return;
      const poster = typeof v === 'string' ? null : (v.poster || null);
      const duracion = typeof v === 'string' ? null : (Number(v.duracion) || null);
      vid.run(id(), idAnuncio, url, poster, duracion, i, t);
    });

    const tel = d.prepare('INSERT INTO anuncio_contactos (id, anuncio_id, numero, tipo, nota, orden) VALUES (?, ?, ?, ?, ?, ?)');
    (datos.telefonos || []).forEach((c, i) => tel.run(id(), idAnuncio, c.numero, c.tipo || 'ambos', c.nota || null, i));

    // La sucursal se crea al abrir la cuenta, cuando todavía no se
    // sabe dónde opera. El primer anuncio que se publique desde ella
    // completa su ubicación, para que el perfil público no salga con
    // la sucursal sin provincia.
    if (datos.idSucursal && datos.provincia) {
      d.prepare(`UPDATE sucursales SET provincia = ?, municipio = COALESCE(municipio, ?)
                 WHERE id = ? AND provincia IS NULL`)
        .run(datos.provincia, datos.municipio || null, datos.idSucursal);
    }

    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  return idAnuncio;
}

/* Los anuncios guardan ids —`caterpillar`, `exc-mediana`— porque un id
   no cambia cuando se corrige un nombre. Las pantallas necesitan el
   nombre visible, así que se añade aquí, en el único punto por el que
   pasan todas las consultas de anuncios. Hacerlo en cada pantalla
   obligaría a que todas cargaran la taxonomía.

   Se conserva el id en `marca` para que los enlaces de filtro sigan
   funcionando; el nombre viaja aparte. */
function conNombres(a) {
  if (!a) return a;
  a.marca_nombre = taxonomia.nombreMarca(a.marca);
  a.subcategoria_nombre = taxonomia.nombreSubcategoria(a.subcategoria);
  if (a.motor_marca) a.motor_marca_nombre = (taxonomia.MOTORES[a.motor_marca] || {}).nombre || a.motor_marca;
  if (a.transmision_marca) {
    a.transmision_marca_nombre = (taxonomia.TRANSMISIONES[a.transmision_marca] || {}).nombre || a.transmision_marca;
  }
  return a;
}

/* Un anuncio con todo lo que cuelga de él. Se usa igual para la ficha
   pública y para el panel. */
function anuncio(idAnuncio) {
  const d = abrir();
  const a = d.prepare(`
    SELECT a.*, o.nombre AS dealer, o.slug AS dealer_slug, o.tipo AS org_tipo, o.verificada
    FROM anuncios a JOIN organizaciones o ON o.id = a.organizacion_id
    WHERE a.id = ?`).get(idAnuncio);
  if (!a) return null;
  // La ficha muestra la imagen completa; la miniatura solo se usa como
  // reserva mientras carga la grande.
  a.fotos = d.prepare('SELECT url, miniatura FROM anuncio_fotos WHERE anuncio_id = ? ORDER BY orden')
    .all(idAnuncio).map((f) => f.url);
  a.videos = d.prepare('SELECT url, poster, duracion FROM anuncio_videos WHERE anuncio_id = ? ORDER BY orden')
    .all(idAnuncio);
  /* Cada teléfono sale marcado. Quién puede ver los que no están
     verificados lo decide la API (solo el dueño); aquí solo se dice
     cuáles son. */
  const verificados = numerosVerificados(a.organizacion_id);
  a.telefonos = d.prepare('SELECT numero, tipo, nota FROM anuncio_contactos WHERE anuncio_id = ? ORDER BY orden')
    .all(idAnuncio)
    .map((t) => {
      const via = verificados.get(normalizarNumero(t.numero)) || null;
      return { ...t, verificado: !!via, via };
    });
  return conNombres(a);
}

/* La imagen de la tarjeta al compartir: la MINIATURA de la primera foto.

   La completa mide hasta 1.600 px, y WhatsApp deja la vista previa sin
   imagen cuando pesa demasiado —el límite práctico que se cita ronda los
   300 KB—. La miniatura, a 900 px, cabe de sobra y sigue viéndose bien en
   la tarjeta. */
function fotoParaCompartir(idAnuncio) {
  const f = abrir().prepare(
    'SELECT COALESCE(miniatura, url) AS ruta FROM anuncio_fotos WHERE anuncio_id = ? ORDER BY orden LIMIT 1')
    .get(idAnuncio);
  return f ? f.ruta : null;
}

/* ── Catálogo público ───────────────────────────────────── */

/* El precio de un anuncio en pesos, para comparar. Antes el filtro y el
   orden usaban `a.precio` a secas aunque el anuncio pudiera estar en
   dólares: una excavadora de US$120,000 no salía en «desde
   RD$1,000,000» y se ordenaba por debajo de una camioneta de
   RD$500,000. Es el mismo defecto que el orden por uso ya evitaba con
   horas y kilómetros, esta vez sin la defensa.

   La tasa va como parámetro (`:tasa`, ver tasaUsd) y no guardada en una
   columna a propósito: una columna habría que recalcularla al cambiar
   la tasa y en cada camino que inserte o edite un anuncio, y el que se
   olvide vuelve a mentir, esta vez en silencio. El precio es no usar el
   índice de precio: medido sobre 20.000 anuncios activos, ordenar o
   filtrar por esta expresión cuesta de 7 a 9 ms, lo mismo que el orden
   por defecto «destacados» que ya se aceptó. Si el catálogo pasa de
   unas decenas de miles, entonces sí compensa la columna.

   Debe dar lo mismo que precios.precioEnPesos. */
const PRECIO_EN_PESOS = "(CASE WHEN a.moneda = 'USD' THEN a.precio * :tasa ELSE a.precio END)";

/* Órdenes admitidos. La cláusula va escrita aquí y se elige por clave:
   nunca se interpola texto que venga de la petición, que es como se
   cuela una inyección por el ORDER BY. `destacado` se compara contra
   la hora actual porque un destacado caducado deja de serlo. */
const ORDENES_SQL = {
  destacados:    "(a.destacado_hasta IS NOT NULL AND a.destacado_hasta > :ahora) DESC, a.publicado DESC",
  recientes:     'a.publicado DESC',
  'precio-asc':  `${PRECIO_EN_PESOS} ASC, a.publicado DESC`,
  'precio-desc': `${PRECIO_EN_PESOS} DESC, a.publicado DESC`,
  'anio-desc':   'a.anio DESC, a.publicado DESC',
  'anio-asc':    'a.anio ASC, a.publicado DESC',
  // Los camiones miden kilómetros y las máquinas horas: mezclarlos en
  // un mismo orden compara unidades distintas, así que los que no
  // llevan horómetro caen al final en los dos sentidos.
  'uso-asc':     "(a.uso_unidad <> 'h') ASC, a.uso_valor ASC, a.publicado DESC",
  'uso-desc':    "(a.uso_unidad <> 'h') ASC, a.uso_valor DESC, a.publicado DESC",
};

const ORDEN_POR_DEFECTO = 'destacados';
const POR_PAGINA = 24;
const POR_PAGINA_MAX = 60;

/* Traduce los filtros a WHERE + parámetros. Se usa dos veces por
   búsqueda —una para contar y otra para traer la página—, así que
   vive aparte en lugar de duplicarse. */
/* El código público de un anuncio: los 8 primeros caracteres
   hexadecimales de su id, con o sin «#» delante. */
const CODIGO_ANUNCIO = /^#?([0-9a-f]{8})$/;
const TIPOS_VENDEDOR = ['dealer', 'particular'];

function filtrosCatalogo(f = {}) {
  // `:ahora` se ata siempre, aunque el orden pedido no lo use: SQLite
  // rechaza un parámetro con nombre que la sentencia no menciona, y
  // esta cláusula la comparten la consulta de conteo y la de página.
  // De paso deja fuera cualquier anuncio con fecha futura.
  /* Un vendido sigue a la vista, con su franja, hasta que vence lo que
     se contrató (Victor, 2026-12-01): enseña que aquí se vende. Después
     desaparece como cualquier anuncio vencido. */
  const donde = ["(a.estado = 'activo' OR (a.estado = 'vendido' AND a.vence > :ahora))", 'a.publicado <= :ahora'];
  const p = {};

  const igual = (columna, clave, valor) => {
    if (!valor) return;
    donde.push(`a.${columna} = :${clave}`);
    p[clave] = String(valor);
  };

  igual('organizacion_id', 'org', f.organizacion);
  igual('categoria', 'categoria', f.categoria);
  igual('subcategoria', 'subcategoria', f.subcategoria);
  igual('marca', 'marca', f.marca);
  igual('provincia', 'provincia', f.provincia);
  igual('condicion', 'condicion', f.condicion);
  // Solo uno de los dos valores conocidos: otro cualquiera se ignora en
  // vez de devolver un catálogo vacío que parezca un fallo.
  if (DISPONIBILIDADES.includes(f.disponibilidad)) igual('disponibilidad', 'disponibilidad', f.disponibilidad);

  // `expresion` es SQL escrito aquí, nunca de la petición: una columna
  // o PRECIO_EN_PESOS. El valor va siempre como parámetro.
  const rango = (expresion, clave, valor, signo) => {
    const n = Number(valor);
    if (!Number.isFinite(n) || !valor) return;
    donde.push(`${expresion} ${signo} :${clave}`);
    p[clave] = n;
  };

  // El rango de precio del formulario está en pesos; los anuncios en
  // dólares se comparan convertidos (ver PRECIO_EN_PESOS).
  rango(PRECIO_EN_PESOS, 'precioMin', f.precioMin, '>=');
  rango(PRECIO_EN_PESOS, 'precioMax', f.precioMax, '<=');
  rango('a.anio', 'anioMin', f.anioMin, '>=');
  rango('a.anio', 'anioMax', f.anioMax, '<=');

  /* El id termina dentro de una ruta JSON y por eso solo se interpola
     después de comprobarlo contra el catálogo compartido. Los límites,
     como todos los valores de la petición, siguen siendo parámetros. */
  if (f.categoria && taxonomia.categoria(f.categoria)) {
    const { especificacionesDe, implementosDe } = require('../assets/especificaciones.js');
    const permitidas = new Set(especificacionesDe(f.categoria, f.subcategoria).map((item) => item.id));
    let indiceEspecificacion = 0;
    for (const idEspecificacion of permitidas) {
      rango(`json_extract(a.especificaciones, '$."${idEspecificacion}"')`,
        `especificacionMin${indiceEspecificacion}`, f[`e_${idEspecificacion}_min`], '>=');
      rango(`json_extract(a.especificaciones, '$."${idEspecificacion}"')`,
        `especificacionMax${indiceEspecificacion}`, f[`e_${idEspecificacion}_max`], '<=');
      indiceEspecificacion += 1;
    }
    if (implementosDe(f.categoria).some((item) => item.id === f.implemento)) {
      donde.push('EXISTS (SELECT 1 FROM json_each(a.implementos_lista) WHERE value = :implemento)');
      p.implemento = f.implemento;
    }
  }

  // El tope de horas solo aplica a lo que se mide en horas: si no,
  // filtrar por "menos de 3.000" escondería todos los camiones.
  if (Number(f.horasMax)) {
    donde.push("(a.uso_unidad <> 'h' OR a.uso_valor <= :horasMax)");
    p.horasMax = Number(f.horasMax);
  }

  if (f.soloDestacados) donde.push('a.destacado_hasta IS NOT NULL AND a.destacado_hasta > :ahora');

  /* Los guardados del comprador (MET-01): una lista de ids que vive en
     su navegador. Cada id va como parámetro con nombre propio; la API ya
     los validó y los recortó, pero aquí tampoco se interpola ninguno. */
  if (Array.isArray(f.ids) && f.ids.length) {
    donde.push(`a.id IN (${f.ids.map((_, i) => `:id${i}`).join(', ')})`);
    f.ids.forEach((valor, i) => { p[`id${i}`] = String(valor); });
  }
  // Permuta e ITBIS incluido eran solo etiquetas de la ficha. Son dos
  // condiciones muy dominicanas que ningún portal extranjero ofrece, y
  // el comprador que las necesita filtra por ellas (CAT-03). Sin
  // índice: son 0/1 y el filtro por estado y fecha ya acota.
  if (f.permuta) donde.push('a.permuta = 1');
  if (f.itbis) donde.push('a.itbis_incluido = 1');

  // Búsqueda por texto sobre los campos que el comprador escribe de
  // memoria: marca, modelo, tipo y dónde está. Cada palabra debe
  // aparecer en alguno, así "komatsu santiago" acota de verdad en vez
  // de devolver todo lo que tenga una u otra.
  const palabras = String(f.q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);

  /* «Buscar por código», como en los portales de vehículos: la ficha
     enseña «Anuncio #380E012E» (los 8 primeros caracteres del id) y el
     comprador que lo apuntó lo escribe en el buscador. Un código así
     no aparece nunca en marca, modelo ni provincia, así que buscarlo
     como texto devolvía siempre cero. Sin migración: los ids son UUID
     y el prefijo basta. */
  const codigo = palabras.length === 1 && CODIGO_ANUNCIO.exec(palabras[0]);
  if (codigo) {
    donde.push('a.id LIKE :codigo');
    p.codigo = `${codigo[1]}%`;
    palabras.length = 0;
  }

  // Quién vende: el comprador de maquinaria distingue entre un dealer
  // con taller y garantía y un particular que vende su único equipo.
  if (TIPOS_VENDEDOR.includes(f.vendedor)) {
    donde.push('EXISTS (SELECT 1 FROM organizaciones ov WHERE ov.id = a.organizacion_id AND ov.tipo = :vendedor)');
    p.vendedor = f.vendedor;
  }
  // Solo anuncios con video: ver la máquina trabajando vale más que diez
  // fotos para saber si el motor y la hidráulica responden.
  if (f.conVideo) donde.push('EXISTS (SELECT 1 FROM anuncio_videos av WHERE av.anuncio_id = a.id)');

  palabras.forEach((palabra, i) => {
    donde.push(`(LOWER(a.marca || ' ' || a.modelo || ' ' || a.categoria || ' ' ||
                 COALESCE(a.subcategoria, '') || ' ' || COALESCE(a.provincia, '') || ' ' ||
                 CAST(a.anio AS TEXT)) LIKE :q${i})`);
    p[`q${i}`] = `%${palabra}%`;
  });

  return { donde: donde.join(' AND '), parametros: p };
}

/* Catálogo con filtros, orden y paginación resueltos en SQL. La foto
   de portada sale de una subconsulta en vez de traer todas las fotos
   de todos los anuncios.

   Se pagina en el servidor a propósito: con miles de anuncios, mandar
   el catálogo entero al navegador para que filtre allí deja de
   funcionar mucho antes de que el negocio deje de crecer. */
/* node:sqlite rechaza un parámetro con nombre que la sentencia no
   menciona («Unknown named parameter»). El conteo y la página comparten
   parámetros, pero `:tasa` puede estar solo en el ORDER BY de la página:
   cada sentencia recibe únicamente los que usa. */
const soloUsados = (sql, p) =>
  Object.fromEntries(Object.entries(p).filter(([clave]) => new RegExp(`:${clave}\\b`).test(sql)));

/* Los anuncios del sitemap: el mismo filtro público y el mismo orden del
   catálogo, pero solo id y fechas. El sitemap recorría el catálogo con
   buscarAnuncios, de 60 en 60 y con sus subconsultas de fotos y su
   recuento: con 5.000 anuncios eran 2 s con el único hilo de Node parado
   mientras un buscador lo pedía (auditoría 2026-10). */
function anunciosDelSitemap() {
  const { donde, parametros } = filtrosCatalogo({});
  parametros.ahora = ahora();
  parametros.tasa = tasaUsd().tasa;
  const sql = `SELECT a.id, a.actualizado, a.publicado FROM anuncios a WHERE ${donde}
    ORDER BY ${ORDENES_SQL[ORDEN_POR_DEFECTO]}`;
  return abrir().prepare(sql).all(soloUsados(sql, parametros));
}

function buscarAnuncios(f = {}, opciones = {}) {
  const d = abrir();
  const { donde, parametros } = filtrosCatalogo(f);
  parametros.ahora = ahora();
  const tasa = tasaUsd();
  parametros.tasa = tasa.tasa;

  const sqlConteo = `SELECT COUNT(*) AS n FROM anuncios a WHERE ${donde}`;
  const total = d.prepare(sqlConteo).get(soloUsados(sqlConteo, parametros)).n;

  const topePagina = opciones.sinTope ? 500 : POR_PAGINA_MAX;
  const porPagina = Math.min(Math.max(1, Math.trunc(Number(f.porPagina)) || POR_PAGINA), topePagina);
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const pagina = Math.min(Math.max(1, Math.trunc(Number(f.pagina)) || 1), paginas);
  // Solo claves propias: `ORDENES_SQL['constructor']` es una función
  // heredada de Object, se interpolaba en el ORDER BY y `?orden=toString`
  // tumbaba el catálogo público con un 500.
  // Los vendidos, siempre al final: primero lo que se puede comprar.
  const orden = `(a.estado = 'vendido') ASC, ${Object.hasOwn(ORDENES_SQL, f.orden || '')
    ? ORDENES_SQL[f.orden] : ORDENES_SQL[ORDEN_POR_DEFECTO]}`;

  const sqlPagina = `
    SELECT a.id, a.estado, a.categoria, a.subcategoria, a.marca, a.modelo, a.anio, a.condicion,
           a.uso_valor, a.uso_unidad, a.precio, a.moneda, a.modalidad_precio,
           a.provincia, a.municipio, a.publicado, a.vence, a.destacado_hasta,
           a.disponibilidad, a.permuta, a.itbis_incluido,
           o.nombre AS dealer, o.slug AS dealer_slug, o.tipo AS org_tipo, o.verificada,
           (SELECT COALESCE(f.miniatura, f.url) FROM anuncio_fotos f WHERE f.anuncio_id = a.id ORDER BY f.orden LIMIT 1) AS foto,
           (SELECT COUNT(*) FROM anuncio_fotos f WHERE f.anuncio_id = a.id) AS fotos_total
    FROM anuncios a JOIN organizaciones o ON o.id = a.organizacion_id
    WHERE ${donde}
    ORDER BY ${orden}
    LIMIT :limite OFFSET :salto`;
  const anuncios = d.prepare(sqlPagina)
    .all(soloUsados(sqlPagina, { ...parametros, limite: porPagina, salto: (pagina - 1) * porPagina }));

  // La tasa viaja con el resultado para que la pantalla diga con qué
  // cambio se compararon los dólares, en vez de esconderlo.
  return {
    anuncios: anuncios.map(conNombres), total, pagina, paginas, porPagina,
    tasaUsd: { tasa: tasa.tasa, fuente: tasa.fuente },
  };
}

/* Atajo para quien solo quiere una lista corta (portada, perfil de
   dealer, equipos similares). */
const anunciosPublicos = (f = {}, opciones = {}) => buscarAnuncios(f, opciones).anuncios;

/* Cifras de la portada y del directorio. Todas salen de la base: si
   no hay nada publicado, dicen cero y la interfaz lo dice también.
   Una sola consulta por bloque, ninguna sobre la tabla de eventos. */
function estadisticas() {
  const d = abrir();
  const t = ahora();

  const totales = d.prepare(`
    SELECT COUNT(*) AS anuncios,
           COUNT(DISTINCT a.organizacion_id) AS anunciantes,
           SUM(CASE WHEN a.destacado_hasta IS NOT NULL AND a.destacado_hasta > ? THEN 1 ELSE 0 END) AS destacados
    FROM anuncios a WHERE a.estado = 'activo'`).get(t);

  const categorias = d.prepare(`
    SELECT categoria, COUNT(*) AS total FROM anuncios
    WHERE estado = 'activo' GROUP BY categoria ORDER BY total DESC`).all();

  // El filtro del catálogo necesita el id para la URL y el nombre para
  // el selector, así que viajan los dos.
  const marcas = d.prepare(`
    SELECT marca, COUNT(*) AS total FROM anuncios
    WHERE estado = 'activo' GROUP BY marca ORDER BY total DESC, marca`)
    .all()
    .map((m) => ({ ...m, marca_nombre: taxonomia.nombreMarca(m.marca) }));

  const provincias = d.prepare(`
    SELECT provincia, COUNT(*) AS total FROM anuncios
    WHERE estado = 'activo' AND provincia IS NOT NULL
    GROUP BY provincia ORDER BY total DESC, provincia`).all();

  // Las mismas dos condiciones que el directorio: si la cifra contara
  // los pendientes, la página anunciaría dealers que nadie encuentra.
  const dealers = d.prepare(`
    SELECT COUNT(*) AS n FROM organizaciones
    WHERE tipo = 'dealer' AND perfil_publico = 1 AND estado_revision = 'aprobada'`).get().n;

  return {
    anuncios: totales.anuncios || 0,
    anunciantes: totales.anunciantes || 0,
    destacados: totales.destacados || 0,
    dealers,
    categorias,
    marcas,
    provincias,
    actualizado: t,
  };
}

/* Los anuncios de una organización con sus métricas acumuladas. Esta
   es la consulta del panel: una sola pasada, con los totales ya
   sumados desde la tabla agregada. */
function anunciosDeOrganizacion(idOrg) {
  return abrir().prepare(`
    SELECT a.id, a.marca, a.modelo, a.anio, a.categoria, a.subcategoria,
           a.estado, a.precio, a.moneda,
           a.modalidad_precio, a.provincia, a.publicado, a.vence, a.suscripcion_id,
           -- Lo que el dueño puede editar desde el panel (2026-12).
           a.descripcion, a.condicion, a.uso_valor, a.uso_unidad,
           a.disponibilidad,
           -- Borradores del particular (fase 05.2): qué eligió y si ya
           -- tiene un cobro esperando. «Pendiente de pago» se deriva de
           -- ese pago, no es un estado del anuncio (D-04).
           a.plan_elegido, a.dias_elegidos, a.creado,
           (SELECT nombre FROM planes WHERE id = a.plan_elegido) AS plan_elegido_nombre,
           -- Sin referencia sale el id: un pendiente nunca puede leerse como «no hay».
           -- Las renovaciones van aparte: un anuncio activo con su
           -- renovación en espera no está «pendiente de pago».
           (SELECT COALESCE(p.referencia, p.id) FROM pagos p
             WHERE p.anuncio_id = a.id AND p.estado = 'pendiente'
               AND ${TIPO_INTENCION('p.intencion')} IS NOT 'renovacion' LIMIT 1) AS pago_pendiente,
           -- Lo que el panel necesita para ofrecer renovar (fase 05.3):
           -- de un cupo se renueva el anuncio; de varios, el plan (D-04).
           (SELECT anuncios_incluidos FROM suscripciones WHERE id = a.suscripcion_id) AS suscripcion_cupo,
           (SELECT fin FROM suscripciones WHERE id = a.suscripcion_id) AS suscripcion_fin,
           (SELECT pl.nombre FROM suscripciones s JOIN planes pl ON pl.id = s.plan_id
             WHERE s.id = a.suscripcion_id) AS suscripcion_plan,
           (SELECT COALESCE(p.referencia, p.id) FROM pagos p
             WHERE p.suscripcion_id = a.suscripcion_id AND p.estado = 'pendiente'
               AND ${TIPO_INTENCION('p.intencion')} = 'renovacion' LIMIT 1) AS renovacion_pendiente,
           -- El panel avisa cuando un camión no los tiene declarados y
           -- deja rellenarlos ahí mismo.
           a.motor_marca, a.motor_modelo, a.transmision_marca, a.transmision_modelo,
           -- El resultado de la revisión de la serie (ADMIN-03). La serie
           -- misma no hace falta en la lista: basta saber que se declaró.
           (TRIM(COALESCE(a.serie, '')) <> '') AS tiene_serie, a.serie_revision, a.serie_nota,
           (SELECT COALESCE(f.miniatura, f.url) FROM anuncio_fotos f WHERE f.anuncio_id = a.id ORDER BY f.orden LIMIT 1) AS foto,
           -- Cuántas fotos tiene, para poder avisar antes de mover el
           -- anuncio a un nivel que admite menos.
           (SELECT COUNT(*) FROM anuncio_fotos f WHERE f.anuncio_id = a.id) AS total_fotos,
           COALESCE(SUM(m.vistas), 0)         AS vistas,
           COALESCE(SUM(m.clics_telefono), 0) AS telefono,
           COALESCE(SUM(m.clics_whatsapp), 0) AS whatsapp,
           COALESCE(SUM(m.favoritos), 0)      AS favoritos,
           COALESCE(SUM(m.compartidos), 0)    AS compartidos
    FROM anuncios a
    LEFT JOIN metricas_diarias m ON m.anuncio_id = a.id
    WHERE a.organizacion_id = ?
    GROUP BY a.id
    ORDER BY CASE a.estado WHEN 'activo' THEN 0 ELSE 1 END, a.publicado DESC`)
    .all(idOrg).map((a) => ({ ...conNombres(a), pendiente_pago: a.estado === 'borrador' && !!a.pago_pendiente }));
}

/* Borra un anuncio y todo lo que cuelga de él.

   Borrado de verdad, no un estado más: el anunciante que pulsa
   «Eliminar» espera que desaparezca. Para dejar de vender sin perder
   el historial ya están «vendido» y «retirado», que además conservan
   las métricas.

   Devuelve las rutas de las fotos para que quien llama borre los
   archivos: las filas se van con el ON DELETE CASCADE, pero el disco
   no se limpia solo. */
function borrarAnuncio(idAnuncio, idOrg) {
  const d = abrir();
  const suyo = d.prepare('SELECT id FROM anuncios WHERE id = ? AND organizacion_id = ?')
    .get(idAnuncio, idOrg);
  if (!suyo) return null;

  const fotos = d.prepare('SELECT url, miniatura FROM anuncio_fotos WHERE anuncio_id = ?')
    .all(idAnuncio);
  const videos = d.prepare('SELECT url, poster FROM anuncio_videos WHERE anuncio_id = ?')
    .all(idAnuncio);
  /* Los documentos (FICHA-01) no se comparten entre anuncios —duplicar no
     los copia—, así que no hace falta mirar si otro los usa. */
  const documentos = d.prepare('SELECT ruta FROM documentos_anuncio WHERE anuncio_id = ?')
    .all(idAnuncio).map((f) => f.ruta);

  d.prepare('BEGIN').run();
  try {
    for (const t of ['anuncio_fotos', 'anuncio_videos', 'anuncio_contactos', 'eventos', 'metricas_diarias', 'contactos_anuncio', 'documentos_anuncio']) {
      try { d.prepare(`DELETE FROM ${t} WHERE anuncio_id = ?`).run(idAnuncio); } catch (_) { /* tabla sin esa columna */ }
    }
    d.prepare('DELETE FROM anuncios WHERE id = ? AND organizacion_id = ?').run(idAnuncio, idOrg);
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  /* Dos listas, porque las fotos y los videos viven en carpetas
     distintas y los borra un módulo distinto. El póster de un video es
     una foto normal, así que va con las fotos.

     Rutas únicas: la miniatura puede ser la misma que la completa. */
  const rutasFotos = new Set();
  fotos.forEach((f) => { if (f.url) rutasFotos.add(f.url); if (f.miniatura) rutasFotos.add(f.miniatura); });
  videos.forEach((v) => { if (v.poster) rutasFotos.add(v.poster); });

  const rutasVideos = videos.map((v) => v.url).filter(Boolean);

  /* Solo las que ya no usa nadie. Duplicar un anuncio reutiliza sus
     fotos y videos por ruta, así que borrar el original borraba del
     disco las fotos de la copia, que seguía publicada con imágenes
     rotas. Se consulta DESPUÉS del COMMIT: la fila de este anuncio ya no
     cuenta como uso. */
  const enUso = rutasEnUso();
  return {
    fotos: [...rutasFotos].filter((r) => !enUso.has(r)),
    videos: rutasVideos.filter((r) => !enUso.has(r)),
    documentos,
  };
}

/* «Eliminar mi cuenta» (#89, diseño en #74). Eliminar aquí es ANONIMIZAR:
   la fila de `usuarios` se queda, porque de ella cuelgan el historial de
   seguridad y las aceptaciones legales, y la organización se queda porque
   de ella cuelgan los comprobantes y los pagos, que la DGII obliga a
   guardar y que nunca se borran ni se reescriben. Por eso `facturas`,
   `pagos`, `pagos_eventos`, `bitacora_admin` y `secuencias_ncf` no
   aparecen aquí, ni siquiera para leerlos.

   Devuelve `{ bloqueo }` sin tocar nada si no se puede, o las rutas de
   fotos y videos que quedaron sin uso para que quien llama borre los
   archivos, como `borrarAnuncio`. */
function bloqueoEliminarCuenta(idUsuario) {
  const d = abrir();
  const u = d.prepare('SELECT id, es_admin FROM usuarios WHERE id = ?').get(idUsuario);
  if (!u) return 'no-existe';
  if (u.es_admin) return 'admin';
  const propias = d.prepare(
    "SELECT organizacion_id FROM miembros WHERE usuario_id = ? AND rol = 'propietario'").all(idUsuario);
  for (const { organizacion_id: idOrg } of propias) {
    const otros = d.prepare('SELECT COUNT(*) AS n FROM miembros WHERE organizacion_id = ? AND usuario_id <> ?')
      .get(idOrg, idUsuario).n;
    if (otros) return 'otros-miembros';
    /* Una transferencia por confirmar acabaría en un comprobante emitido
       a nombre de una cuenta que ya no existe. */
    const pendiente = d.prepare("SELECT 1 FROM pagos WHERE organizacion_id = ? AND estado = 'pendiente' LIMIT 1")
      .get(idOrg);
    if (pendiente) return 'pago-pendiente';
  }
  return null;
}

function eliminarCuenta(idUsuario) {
  const bloqueo = bloqueoEliminarCuenta(idUsuario);
  if (bloqueo) return { bloqueo };

  const d = abrir();
  const t = ahora();
  /* Solo las organizaciones que se quedan sin nadie. Si era vendedor o
     administrador de un dealer, la empresa y su inventario siguen. */
  const propias = d.prepare(
    "SELECT organizacion_id FROM miembros WHERE usuario_id = ? AND rol = 'propietario'")
    .all(idUsuario).map((f) => f.organizacion_id);

  const rutasFotos = new Set();
  const rutasVideos = new Set();
  const rutasDocumentos = [];
  for (const idOrg of propias) {
    d.prepare(`SELECT x.ruta FROM documentos_anuncio x JOIN anuncios a ON a.id = x.anuncio_id
               WHERE a.organizacion_id = ?`).all(idOrg).forEach((f) => rutasDocumentos.push(f.ruta));
    d.prepare(`SELECT f.url, f.miniatura FROM anuncio_fotos f JOIN anuncios a ON a.id = f.anuncio_id
               WHERE a.organizacion_id = ?`).all(idOrg)
      .forEach((f) => { if (f.url) rutasFotos.add(f.url); if (f.miniatura) rutasFotos.add(f.miniatura); });
    d.prepare(`SELECT v.url, v.poster FROM anuncio_videos v JOIN anuncios a ON a.id = v.anuncio_id
               WHERE a.organizacion_id = ?`).all(idOrg)
      .forEach((v) => { if (v.url) rutasVideos.add(v.url); if (v.poster) rutasFotos.add(v.poster); });
    const org = d.prepare('SELECT logo, banner FROM organizaciones WHERE id = ?').get(idOrg) || {};
    if (org.logo) rutasFotos.add(org.logo);
    if (org.banner) rutasFotos.add(org.banner);
    d.prepare('SELECT url FROM organizacion_galeria WHERE organizacion_id = ?').all(idOrg)
      .forEach((g) => { if (g.url) rutasFotos.add(g.url); });
  }

  /* Valores aleatorios con la forma de un hash y una sal reales: no
     corresponden a ninguna contraseña, y `verificarClave` sigue
     derivando lo mismo que con cualquier cuenta, sin atajos que
     delaten por el tiempo que esta ya no existe. */
  const hashMuerto = crypto.randomBytes(64).toString('hex');
  const salMuerta = crypto.randomBytes(16).toString('hex');

  d.prepare('BEGIN').run();
  try {
    for (const idOrg of propias) {
      const anuncios = d.prepare('SELECT id FROM anuncios WHERE organizacion_id = ?').all(idOrg);
      for (const { id } of anuncios) {
        for (const tabla of ['anuncio_fotos', 'anuncio_videos', 'anuncio_contactos', 'eventos', 'metricas_diarias', 'contactos_anuncio', 'recordatorios', 'documentos_anuncio']) {
          d.prepare(`DELETE FROM ${tabla} WHERE anuncio_id = ?`).run(id);
        }
      }
      d.prepare('DELETE FROM anuncios WHERE organizacion_id = ?').run(idOrg);
      d.prepare(`UPDATE suscripciones SET estado = 'cancelada', renovacion_automatica = 0,
                   cancelada = COALESCE(cancelada, ?)
                 WHERE organizacion_id = ? AND estado IN ('activa', 'vencida')`).run(t, idOrg);
      /* Como `borrarMetodoPago` (`borrado` es la fecha), y además sin el
         token del procesador: `token` es NOT NULL, así que va vacío. Con
         eso ya no se le puede cobrar a esa tarjeta. */
      d.prepare(`UPDATE metodos_pago SET borrado = COALESCE(borrado, ?), activo = 0, predeterminado = 0, token = ''
                 WHERE organizacion_id = ?`).run(t, idOrg);
      for (const tabla of ['sucursales', 'organizacion_enlaces', 'organizacion_galeria', 'organizacion_secciones', 'contactos_verificados', 'solicitudes_dealer']) {
        d.prepare(`DELETE FROM ${tabla} WHERE organizacion_id = ?`).run(idOrg);
      }
      /* El RNC se queda: lo citan los comprobantes y la conciliación. La
         página vuelve al estado de una que nunca se publicó. */
      d.prepare(`UPDATE organizaciones SET nombre = 'Cuenta eliminada', correo = NULL, telefono = NULL,
                   web = NULL, descripcion = NULL, logo = NULL, banner = NULL, lema = NULL,
                   correo_publico = NULL, telefono_publico = NULL, slug = NULL,
                   perfil_publico = 0, verificada = 0, estado_pagina = 'borrador', publicada_en = NULL,
                   actualizada = ?
                 WHERE id = ?`).run(t, idOrg);
    }
    /* Lo que publicó dentro de un dealer sigue siendo del dealer. */
    d.prepare('UPDATE anuncios SET usuario_id = NULL WHERE usuario_id = ?').run(idUsuario);

    for (const tabla of ['sesiones', 'dispositivos', 'codigos', 'codigos_telefono', 'miembros', 'busquedas_guardadas']) {
      d.prepare(`DELETE FROM ${tabla} WHERE usuario_id = ?`).run(idUsuario);
    }
    /* El historial de seguridad y lo aceptado se conservan como prueba,
       sin los datos que identifican a la persona. */
    /* `anterior`, `nuevo`, `correo_contacto`, `nombre` y `detalle` son NOT
       NULL en el esquema y esto no lleva migración: van vacíos, que borra
       el dato igual. Los enlaces «No fui yo» pendientes se anulan: el de
       un cambio de correo devolvería la dirección real a la cuenta. */
    d.prepare(`UPDATE cambios_correo SET anterior = '', nuevo = '', ip = NULL,
                 revertir_hash = NULL, revertir_expira = NULL
               WHERE usuario_id = ?`).run(idUsuario);
    d.prepare('UPDATE cambios_telefono SET anterior = NULL, nuevo = NULL, ip = NULL WHERE usuario_id = ?').run(idUsuario);
    d.prepare(`UPDATE cambios_clave SET ip = NULL, revertir_hash = NULL, revertir_expira = NULL
               WHERE usuario_id = ?`).run(idUsuario);
    d.prepare('UPDATE aceptaciones_legales SET ip = NULL, user_agent = NULL WHERE usuario_id = ?').run(idUsuario);
    /* `.invalid` es un dominio reservado (RFC 2606): nunca recibe correo,
       y el real queda libre para registrarse otra vez. */
    const correoMuerto = `eliminada-${idUsuario}@cuentas.invalid`;
    d.prepare(`UPDATE solicitudes_recuperacion SET correo_cuenta = ?, correo_contacto = '', nombre = '',
                 telefono = NULL, rnc = NULL, detalle = '', ip = NULL
               WHERE usuario_id = ?`).run(correoMuerto, idUsuario);
    d.prepare(`UPDATE usuarios SET correo = ?, nombre = 'Cuenta eliminada', telefono = NULL,
                 telefono_verificado = NULL, correo_verificado = 0, clave_hash = ?, clave_sal = ?
               WHERE id = ?`).run(correoMuerto, hashMuerto, salMuerta, idUsuario);
    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }

  // Después del COMMIT, como en `borrarAnuncio`: solo lo que ya no usa nadie.
  const enUso = rutasEnUso();
  return {
    fotos: [...rutasFotos].filter((r) => !enUso.has(r)),
    videos: [...rutasVideos].filter((r) => !enUso.has(r)),
    documentos: rutasDocumentos,
  };
}

/* Todo lo que hace falta para publicar otro anuncio igual (MET-04). Solo
   al dueño: el precio mínimo es privado, y un id ajeno recibe lo mismo
   que uno que no existe. */
function copiaDeAnuncio(idAnuncio, idOrg) {
  const d = abrir();
  const a = d.prepare('SELECT * FROM anuncios WHERE id = ? AND organizacion_id = ?').get(idAnuncio, idOrg);
  if (!a) return null;
  a.fotos = d.prepare('SELECT url, miniatura FROM anuncio_fotos WHERE anuncio_id = ? ORDER BY orden').all(idAnuncio);
  a.videos = d.prepare('SELECT url, poster, duracion FROM anuncio_videos WHERE anuncio_id = ? ORDER BY orden').all(idAnuncio);
  a.telefonos = d.prepare('SELECT numero, tipo, nota FROM anuncio_contactos WHERE anuncio_id = ? ORDER BY orden').all(idAnuncio);
  return conNombres(a);
}

/* ── Borradores del particular (fase 05.2) ─────────────────
   Antes el borrador vivía solo en el localStorage del navegador y el
   anuncio nacía 'activo' ocupando un cupo pagado de antemano. Ahora el
   particular elige plan, el anuncio nace aquí como 'borrador' y solo
   `activarBorrador` —desde la aprobación de su pago— lo publica. */

/* `anio` es NOT NULL y el disparador exige ≥ 1900, pero un borrador
   nace antes de que se sepa el año. 1900 pasa el disparador y la API
   nunca lo acepta (exige ≥ 1970), así que no se confunde con un año
   real ni pasa la validación al pedir el pago. */
const ANIO_SIN_DEFINIR = 1900;

function crearBorrador({ idOrg, idUsuario = null, idSucursal = null, idPlan, dias }) {
  const idAnuncio = id();
  const t = ahora();
  abrir().prepare(`INSERT INTO anuncios (
      id, organizacion_id, sucursal_id, usuario_id, suscripcion_id, estado,
      categoria, marca, modelo, anio, plan_elegido, dias_elegidos,
      publicado, vence, creado, actualizado)
    VALUES (?, ?, ?, ?, NULL, 'borrador', '', '', '', ?, ?, ?, NULL, NULL, ?, ?)`)
    .run(idAnuncio, idOrg, idSucursal || (sucursalPrincipal(idOrg) || {}).id || null,
      idUsuario || null, ANIO_SIN_DEFINIR, idPlan, Number(dias) === 60 ? 60 : 30, t, t);
  return idAnuncio;
}

/* Lista blanca fija: clave de `datos` → columna y cómo se guarda. El
   UPDATE se arma SOLO con estas columnas; ningún nombre de columna
   viene de fuera. Los NOT NULL (categoría, marca, modelo, año) nunca
   reciben NULL: un borrador a medias es normal y no puede romper el
   guardado. */
const nuloSiVacio = (v) => (v == null || v === '' ? null : v);
const COLUMNAS_BORRADOR = {
  idSucursal: ['sucursal_id', nuloSiVacio],
  categoria: ['categoria', (v) => (v == null ? '' : v)],
  subcategoria: ['subcategoria', nuloSiVacio],
  marca: ['marca', (v) => (v == null ? '' : v)],
  modelo: ['modelo', (v) => (v == null ? '' : v)],
  anio: ['anio', (v) => (v == null || v === '' ? ANIO_SIN_DEFINIR : v)],
  condicion: ['condicion', nuloSiVacio],
  usoValor: ['uso_valor', nuloSiVacio],
  usoUnidad: ['uso_unidad', (v) => v || 'h'],
  serie: ['serie', nuloSiVacio],
  potencia: ['potencia', nuloSiVacio],
  peso: ['peso', nuloSiVacio],
  implementos: ['implementos', nuloSiVacio],
  especificaciones: ['especificaciones', nuloSiVacio],
  implementosLista: ['implementos_lista', nuloSiVacio],
  descripcion: ['descripcion', nuloSiVacio],
  provincia: ['provincia', nuloSiVacio],
  municipio: ['municipio', nuloSiVacio],
  precio: ['precio', (v) => (v == null || v === '' ? null : v)],
  moneda: ['moneda', (v) => v || 'DOP'],
  modalidadPrecio: ['modalidad_precio', (v) => v || 'fijo'],
  precioMinimo: ['precio_minimo', nuloSiVacio],
  itbisIncluido: ['itbis_incluido', (v) => (v ? 1 : 0)],
  permuta: ['permuta', (v) => (v ? 1 : 0)],
  financiamiento: ['financiamiento', (v) => (v ? 1 : 0)],
  video: ['video', nuloSiVacio],
  disponibilidad: ['disponibilidad', disponibilidadValida],
  motorMarca: ['motor_marca', nuloSiVacio],
  motorModelo: ['motor_modelo', nuloSiVacio],
  transmisionMarca: ['transmision_marca', nuloSiVacio],
  transmisionModelo: ['transmision_modelo', nuloSiVacio],
  planElegido: ['plan_elegido', nuloSiVacio],
  diasElegidos: ['dias_elegidos', (v) => (Number(v) === 60 ? 60 : 30)],
};

/* Guarda por partes: solo las claves que llegan (no `undefined`). Solo
   el dueño, solo un borrador y solo sin pago pendiente: con un cobro
   esperando, lo que se paga es lo que se vio en el resumen, y cambiarlo
   por debajo dejaría publicado algo distinto de lo pagado. */
function guardarBorrador(idAnuncio, idOrg, datos = {}) {
  const d = abrir();
  const t = ahora();

  d.prepare('BEGIN').run();
  try {
    const suyo = d.prepare(`SELECT id FROM anuncios
                             WHERE id = ? AND organizacion_id = ? AND estado = 'borrador'`).get(idAnuncio, idOrg);
    if (!suyo) {
      d.prepare('ROLLBACK').run();
      return { ok: false, motivo: 'no-existe' };
    }
    const pendiente = d.prepare(`SELECT 1 AS si FROM pagos
                                  WHERE anuncio_id = ? AND estado = 'pendiente'`).get(idAnuncio);
    if (pendiente) {
      d.prepare('ROLLBACK').run();
      return { ok: false, motivo: 'pago-pendiente' };
    }

    const sets = [];
    const valores = [];
    for (const [clave, [columna, convertir]] of Object.entries(COLUMNAS_BORRADOR)) {
      if (datos[clave] === undefined) continue;
      sets.push(`${columna} = ?`);
      valores.push(convertir(datos[clave]));
    }
    sets.push('actualizado = ?');
    valores.push(t);
    d.prepare(`UPDATE anuncios SET ${sets.join(', ')} WHERE id = ? AND organizacion_id = ?`)
      .run(...valores, idAnuncio, idOrg);

    // Las listas se REEMPLAZAN enteras, con el mismo formato que crearAnuncio.
    if (Array.isArray(datos.fotos)) {
      d.prepare('DELETE FROM anuncio_fotos WHERE anuncio_id = ?').run(idAnuncio);
      const foto = d.prepare('INSERT INTO anuncio_fotos (id, anuncio_id, url, miniatura, orden, creada) VALUES (?, ?, ?, ?, ?, ?)');
      datos.fotos.forEach((f, i) => {
        const url = typeof f === 'string' ? f : (f && f.url);
        if (!url) return;
        foto.run(id(), idAnuncio, url, typeof f === 'string' ? null : (f.miniatura || null), i, t);
      });
    }
    if (Array.isArray(datos.videos)) {
      d.prepare('DELETE FROM anuncio_videos WHERE anuncio_id = ?').run(idAnuncio);
      const vid = d.prepare('INSERT INTO anuncio_videos (id, anuncio_id, url, poster, duracion, orden, creada) VALUES (?, ?, ?, ?, ?, ?, ?)');
      datos.videos.forEach((v, i) => {
        const url = typeof v === 'string' ? v : (v && v.url);
        if (!url) return;
        const poster = typeof v === 'string' ? null : (v.poster || null);
        const duracion = typeof v === 'string' ? null : (Number(v.duracion) || null);
        vid.run(id(), idAnuncio, url, poster, duracion, i, t);
      });
    }
    if (Array.isArray(datos.telefonos)) {
      d.prepare('DELETE FROM anuncio_contactos WHERE anuncio_id = ?').run(idAnuncio);
      const tel = d.prepare('INSERT INTO anuncio_contactos (id, anuncio_id, numero, tipo, nota, orden) VALUES (?, ?, ?, ?, ?, ?)');
      datos.telefonos.forEach((c, i) => {
        if (!c || !c.numero) return;
        tel.run(id(), idAnuncio, c.numero, c.tipo || 'ambos', c.nota || null, i);
      });
    }

    d.prepare('COMMIT').run();
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }
  return { ok: true };
}

const pagoPendienteDeAnuncio = (idAnuncio) =>
  abrir().prepare(`SELECT * FROM pagos WHERE anuncio_id = ? AND estado = 'pendiente'
                    ORDER BY creado DESC LIMIT 1`).get(idAnuncio) || null;

/* El borrador entero para seguir rellenándolo. Un id ajeno o un anuncio
   que ya no es borrador reciben lo mismo que uno que no existe. */
function borradorDe(idAnuncio, idOrg) {
  const a = copiaDeAnuncio(idAnuncio, idOrg);
  if (!a || a.estado !== 'borrador') return null;
  a.pagoPendiente = pagoPendienteDeAnuncio(idAnuncio);
  return a;
}

const contarBorradores = (idOrg) =>
  abrir().prepare(`SELECT COUNT(*) AS n FROM anuncios
                    WHERE organizacion_id = ? AND estado = 'borrador'`).get(idOrg).n;

/* Borradores que nadie está pagando ni tocando (D-08 de la fase 05.2).

   Existe porque el borrador vive en el servidor: el particular que
   elige plan y se rinde deja la fila con sus fotos y videos para
   siempre, y a los 10 borradores abiertos `BORRADORES_ABIERTOS` lo
   bloquea sin que haya publicado nada. La tarea diaria los recoge.

   SOLO SIN PAGO. Un borrador con un pago `pendiente` o `aprobado` es
   dinero de alguien esperando o ya cobrado: borrarlo dejaría un cobro
   sin anuncio. Esos los resuelve soporte, nunca la limpieza. La
   antigüedad se cuenta desde la última actualización (guardar el
   asistente por partes la renueva), con `creado` si nunca se tocó.
   Mismo formato ISO que `ahora()`, así que la comparación de texto
   ordena igual que las fechas. */
function borradoresAbandonados(dias = 30, limite = 200) {
  const corte = new Date(Date.now() - Number(dias) * 86400000).toISOString();
  return abrir().prepare(`SELECT id, organizacion_id FROM anuncios
      WHERE estado = 'borrador'
        AND COALESCE(actualizado, creado) < ?
        AND NOT EXISTS (SELECT 1 FROM pagos p
                         WHERE p.anuncio_id = anuncios.id
                           AND p.estado IN ('pendiente', 'aprobado'))
      ORDER BY creado LIMIT ?`).all(corte, Number(limite));
}

/* Motor y transmisión de un anuncio ya publicado. La API valida las
   marcas y los modelos contra la taxonomía antes de llamar aquí. */
const guardarTrenMotriz = (idAnuncio, idOrg, t) =>
  abrir().prepare(`UPDATE anuncios
       SET motor_marca = ?, motor_modelo = ?,
           transmision_marca = ?, transmision_modelo = ?, actualizado = ?
     WHERE id = ? AND organizacion_id = ?`)
    .run(t.motorMarca, t.motorModelo, t.transmisionMarca, t.transmisionModelo,
      ahora(), idAnuncio, idOrg);

/* En el país o bajo pedido, cambiado por su dueño desde el panel. La
   máquina que se vendió bajo pedido llega un día al país, y obligar a
   republicarla le costaría sus visitas y su antigüedad. Devuelve si
   cambió algo: con la organización equivocada, no toca nada. */
/* Lo que el dueño puede cambiar de un anuncio ya publicado (Victor,
   2026-12-01): precio, si acepta ofertas, descripción, condición y uso.
   Ni marca, ni modelo, ni fotos: el anuncio se pagó para ese equipo. Las
   columnas salen de esta lista, nunca de la petición. */
const CAMPOS_EDITABLES = {
  precio: 'precio', modalidadPrecio: 'modalidad_precio', descripcion: 'descripcion',
  condicion: 'condicion', usoValor: 'uso_valor',
};
function editarAnuncio(idAnuncio, idOrg, datos) {
  const claves = Object.keys(CAMPOS_EDITABLES).filter((k) => Object.hasOwn(datos, k));
  if (!claves.length) return false;
  const sets = claves.map((k) => `${CAMPOS_EDITABLES[k]} = ?`).join(', ');
  return abrir().prepare(`UPDATE anuncios SET ${sets}, actualizado = ?
     WHERE id = ? AND organizacion_id = ? AND estado IN ('activo', 'pausado')`)
    .run(...claves.map((k) => datos[k]), ahora(), idAnuncio, idOrg).changes > 0;
}

const guardarDisponibilidad = (idAnuncio, idOrg, valor) =>
  abrir().prepare(`UPDATE anuncios SET disponibilidad = ?, actualizado = ?
     WHERE id = ? AND organizacion_id = ?`)
    .run(disponibilidadValida(valor), ahora(), idAnuncio, idOrg).changes > 0;

/* Volver a ocupar un cupo exige que quede uno libre en su membresía.
   Antes era un UPDATE a secas: marcar vendido liberaba el cupo, se
   publicaba otro equipo en él y después se reactivaba el primero, con
   dos anuncios por un cupo pagado, repetible sin límite. El panel solo
   ofrecía «Reactivar» sobre un pausado, pero la API aceptaba cualquier
   estado de partida.

   Solo se mira al pasar de un estado que no ocupa (vendido, retirado,
   vencido) a uno que ocupa: pausado ↔ activo no cambia lo ocupado, y
   frenarlo dejaría sin reactivar a quien pausó con el cupo lleno. Un
   anuncio sin membresía (modelo viejo) no tiene cupo al que volver:
   se republica. Comprobar y escribir van en la misma llamada síncrona,
   sin nada asíncrono en medio que deje colarse otra petición.

   Devuelve `changes` como el UPDATE de antes, y `sinCupo` cuando se
   negó por capacidad. */
function cambiarEstadoAnuncio(idAnuncio, idOrg, estado) {
  const d = abrir();
  const actual = d.prepare('SELECT estado, suscripcion_id FROM anuncios WHERE id = ? AND organizacion_id = ?')
    .get(idAnuncio, idOrg);
  if (!actual) return { changes: 0 };

  const ocupa = (e) => e === 'activo' || e === 'pausado';
  /* Un vencido solo vuelve por la renovación pagada (D-03), que lo
     reactiva en `aplicarRenovacion`. Antes bastaba con que su membresía
     tuviera cupo libre para volver a publicarlo sin pagar el periodo
     que se le acabó. Vender o retirar un vencido sigue permitido: no
     ocupa nada. */
  if (actual.estado === 'vencido' && ocupa(estado)) return { changes: 0, vencido: true };
  if (ocupa(estado) && !ocupa(actual.estado)) {
    const s = actual.suscripcion_id ? suscripcion(actual.suscripcion_id, idOrg) : null;
    if (!s || (s.libres !== null && s.libres <= 0)) return { changes: 0, sinCupo: true };
  }

  return d.prepare('UPDATE anuncios SET estado = ?, actualizado = ? WHERE id = ? AND organizacion_id = ?')
    .run(estado, ahora(), idAnuncio, idOrg);
}

/* Marca como vencidos los anuncios cuya vigencia pasó. Se llama al
   arrancar y en cada consulta del panel: sale barato porque el índice
   parcial sobre `vence` solo contiene los que pueden caducar. */
const caducarAnuncios = () =>
  abrir().prepare(`UPDATE anuncios SET estado = 'vencido', actualizado = ?
                   WHERE estado = 'activo' AND vence IS NOT NULL AND vence < ?`)
    .run(ahora(), ahora());

/* ── Cola de avisos ─────────────────────────────────────── */

/* Anuncios recién vencidos a los que no se avisó del corte. */
const anunciosVencidosSinAvisar = () =>
  abrir().prepare(`
    SELECT a.id, a.marca, a.modelo, a.anio, a.vence,
           u.correo, u.nombre
    FROM anuncios a
    JOIN organizaciones o ON o.id = a.organizacion_id
    JOIN usuarios u ON u.id = COALESCE(
      a.usuario_id,
      (SELECT usuario_id FROM miembros WHERE organizacion_id = o.id AND rol = 'propietario' LIMIT 1))
    WHERE a.estado = 'vencido'
      AND a.aviso_vencido IS NULL`)
    .all();

/* La rama 'por-vencer' ya no se escribe desde la fase 05.3 (los avisos
   van a `recordatorios`); la columna se conserva por historial (D-08). */
const marcarAviso = (idAnuncio, cual) =>
  abrir().prepare(`UPDATE anuncios SET ${cual === 'vencido' ? 'aviso_vencido' : 'aviso_por_vencer'} = ?
                   WHERE id = ?`).run(ahora(), idAnuncio);

/* ── Recordatorios de 7, 3 y 1 día (fase 05.3) ─────────────
   Sustituyen al aviso único de 5 días (`aviso_por_vencer`), que era
   una columna del anuncio: una fecha no sirve para tres avisos por
   ciclo ni se reinicia al renovar (auditoría §1.15). Aquí cada aviso es
   una fila de `recordatorios` por anuncio + tipo + ciclo (el `vence`).

   El tipo sale de los días de calendario dominicanos que faltan: 4-7 →
   '7d', 2-3 → '3d', 1 → '1d'. La tarea corre una vez al día a las
   05:00 (auditoría §1.14), así que cada ventana se pisa al menos una
   vez. No se rellenan avisos atrasados: si faltó una pasada, sale el
   del tramo actual, no los tres juntos. */
const TIPOS_RECORDATORIO = ['7d', '3d', '1d'];

const diasCalendarioRD = (vence, momento) => {
  const zonaRD = 4 * 60 * 60 * 1000;
  const diaVence = Math.floor((new Date(vence).getTime() - zonaRD) / 86400000);
  const diaMomento = Math.floor((new Date(momento).getTime() - zonaRD) / 86400000);
  return diaVence - diaMomento;
};

const tipoRecordatorio = (vence, momento) => {
  const faltan = diasCalendarioRD(vence, momento);
  if (faltan >= 4 && faltan <= 7) return '7d';
  if (faltan >= 2 && faltan <= 3) return '3d';
  if (faltan === 1) return '1d';
  return null;
};

/* Los recordatorios que tocan ahora: anuncios activos que vencen en
   los próximos 7 días, con a quién avisar (el usuario del anuncio o el
   propietario, como `anunciosVencidosSinAvisar`), el nombre de la marca y el
   plan. Descarta los que ya tienen su fila del ciclo, salvo que el
   envío fallara: esos se reintentan.

   No hay en la base una preferencia de «no quiero avisos» (D-10); si
   algún día existe, se filtra aquí. */
function recordatoriosPendientes(momento = ahora(), { omitirAutomaticas = false } = {}) {
  const d = abrir();
  /* Con CardNet activo, una suscripción que se va a renovar sola (casilla
     puesta y tarjeta usable) no recibe los avisos 7/3/1: dirían «vence»
     de algo que no vencerá. Sin la opción, todo sale como antes. */
  const seRenuevaSola = d.prepare(`SELECT 1 FROM suscripciones s
                                    JOIN metodos_pago m ON m.id = s.metodo_pago_id
                                   WHERE s.id = ? AND s.renovacion_automatica = 1
                                     AND m.activo = 1 AND m.borrado IS NULL AND m.fallos_seguidos < 3`);
  const yaEsta = d.prepare(`SELECT 1 FROM recordatorios
                             WHERE anuncio_id = ? AND tipo = ? AND vence = ?
                               AND (resultado IS NULL OR resultado <> 'fallido')`);
  return d.prepare(`
    SELECT a.id, a.marca, a.modelo, a.anio, a.vence, a.suscripcion_id,
           u.correo, u.nombre,
           (SELECT p.nombre FROM suscripciones s JOIN planes p ON p.id = s.plan_id
             WHERE s.id = a.suscripcion_id) AS plan_nombre
    FROM anuncios a
    JOIN organizaciones o ON o.id = a.organizacion_id
    JOIN usuarios u ON u.id = COALESCE(
      a.usuario_id,
      (SELECT usuario_id FROM miembros WHERE organizacion_id = o.id AND rol = 'propietario' LIMIT 1))
    WHERE a.estado = 'activo'
      AND a.vence IS NOT NULL
      AND a.vence > ?
      AND a.vence <= ?
    ORDER BY a.vence`).all(momento, sumarDias(8, momento))
    .map((a) => ({
      ...conNombres(a),
      tipo: tipoRecordatorio(a.vence, momento),
      dias: diasCalendarioRD(a.vence, momento),
    }))
    .filter((a) => a.tipo && !yaEsta.get(a.id, a.tipo, a.vence)
      && !(omitirAutomaticas && a.suscripcion_id && seRenuevaSola.get(a.suscripcion_id)));
}

/* Aparta un recordatorio ANTES de enviarlo. Es lo que impide dos
   correos si dos pasadas coinciden: la segunda choca con el UNIQUE y
   recibe null. Un proceso que muera entre reservar y enviar deja la
   fila en 'enviando' y ese aviso no se reenvía: es preferible perder
   uno a mandarlo dos veces.

   Comprueba en la misma transacción que el anuncio sigue activo y que
   su `vence` es el del ciclo: si se vendió o se renovó entre listar y
   reservar, no se avisa de un vencimiento que ya no es. Un envío
   'fallido' se puede reservar otra vez, y solo una. Devuelve el id de
   la fila reservada o null. */
function reservarRecordatorio({ idAnuncio, tipo, vence }) {
  if (!TIPOS_RECORDATORIO.includes(tipo)) return null;
  const d = abrir();
  const t = ahora();
  d.prepare('BEGIN').run();
  try {
    const vigente = d.prepare("SELECT 1 FROM anuncios WHERE id = ? AND estado = 'activo' AND vence = ?")
      .get(idAnuncio, vence);
    let reservado = null;
    if (vigente) {
      const nuevo = id();
      const r = d.prepare(`INSERT OR IGNORE INTO recordatorios (id, anuncio_id, tipo, vence, enviado, resultado)
                           VALUES (?, ?, ?, ?, ?, 'enviando')`).run(nuevo, idAnuncio, tipo, vence, t);
      if (r.changes === 1) {
        reservado = nuevo;
      } else {
        const fila = d.prepare(`SELECT id FROM recordatorios
                                 WHERE anuncio_id = ? AND tipo = ? AND vence = ? AND resultado = 'fallido'`)
          .get(idAnuncio, tipo, vence);
        if (fila) {
          const u = d.prepare(`UPDATE recordatorios SET resultado = 'enviando', enviado = ?
                                WHERE id = ? AND resultado = 'fallido'`).run(t, fila.id);
          if (u.changes === 1) reservado = fila.id;
        }
      }
    }
    d.prepare('COMMIT').run();
    return reservado;
  } catch (e) {
    d.prepare('ROLLBACK').run();
    throw e;
  }
}

/* El resultado del envío: 'enviado', 'fallido' o lo que diga el
   transporte. `enviado` guarda cuándo, que es lo que se mira cuando
   alguien reclama que no le llegó. */
const anotarRecordatorio = (idRecordatorio, resultado) =>
  abrir().prepare('UPDATE recordatorios SET resultado = ?, enviado = ? WHERE id = ?')
    .run(resultado, ahora(), idRecordatorio).changes > 0;

/* Dueño de un anuncio, para avisarle de un contacto o de una
   publicación. Un anuncio sin usuario asociado cae en el propietario
   de la organización. */
const duenoDeAnuncio = (idAnuncio) =>
  abrir().prepare(`
    SELECT u.correo, u.nombre, a.marca, a.modelo, a.anio, a.vence
    FROM anuncios a
    JOIN organizaciones o ON o.id = a.organizacion_id
    JOIN usuarios u ON u.id = COALESCE(
      a.usuario_id,
      (SELECT usuario_id FROM miembros WHERE organizacion_id = o.id AND rol = 'propietario' LIMIT 1))
    WHERE a.id = ?`).get(idAnuncio);

/* ── Métricas ───────────────────────────────────────────── */

const COLUMNA_EVENTO = {
  vista: 'vistas',
  telefono: 'clics_telefono',
  whatsapp: 'clics_whatsapp',
  correo: 'clics_correo',
  favorito: 'favoritos',
  compartir: 'compartidos',
};

/* Anota el evento crudo y suma en el agregado del día.

   EL AGREGADO CUENTA PERSONAS, NO PULSACIONES: una vez por visitante,
   tipo y día. Antes solo se deduplicaban las vistas, así que un mismo
   visitante que pulsara tres veces WhatsApp dejaba tres contactos
   contra una sola visita, y el panel llegaba a rotular "600 % de las
   visitas". Contra el mismo criterio en los dos lados, la proporción
   vuelve a significar algo: de cada cien personas que vieron la ficha,
   cuántas pidieron el contacto.

   El evento crudo sí se guarda siempre: sirve para auditar y para
   recalcular el agregado si hiciera falta.

/* Devuelve 'invalido', 'contado' o 'repetido'. Son tres cosas
   distintas y quien llama necesita separarlas: solo la primera es
   un error del cliente, y solo la segunda justifica avisar al
   dueño. Con un booleano, arreglar el repetido convertía una visita
   normal en un 400. */
function anotarEvento(idAnuncio, tipo, visitante) {
  const columna = COLUMNA_EVENTO[tipo];
  if (!columna) return 'invalido';
  const d = abrir();
  const anuncio = d.prepare('SELECT estado FROM anuncios WHERE id = ?').get(idAnuncio);
  if (!anuncio) return 'invalido';
  /* Auditoría 2026-10: un borrador, un anuncio pausado o uno vendido no
     recibe contactos ni visitas (se aceptaban, también sobre un borrador
     ajeno, y avisaban al dueño). No es un error del visitante: quien
     llama responde 202 sin contar. */
  if (anuncio.estado !== 'activo') return 'inactivo';

  const dia = hoy();

  const repetido = visitante && d.prepare(
    'SELECT 1 FROM eventos WHERE anuncio_id = ? AND tipo = ? AND dia = ? AND visitante = ?')
    .get(idAnuncio, tipo, dia, visitante);

  d.prepare('INSERT INTO eventos (anuncio_id, tipo, dia, visitante, creado) VALUES (?, ?, ?, ?, ?)')
    .run(idAnuncio, tipo, dia, visitante || null, ahora());

  /* El evento crudo queda guardado arriba pase lo que pase: es lo
     que permite detectar el fraude de clics. Lo que no se repite es
     ni el agregado ni el aviso al dueño. */
  if (repetido) return 'repetido';

  d.prepare(`INSERT INTO metricas_diarias (anuncio_id, dia, ${columna})
             VALUES (?, ?, 1)
             ON CONFLICT (anuncio_id, dia) DO UPDATE SET ${columna} = ${columna} + 1`)
    .run(idAnuncio, dia);

  /* El contacto contado se apunta también en su tabla permanente, con
     el mismo criterio que el agregado: así la lista del panel y el total
     de «Contactos» no pueden contar cosas distintas. Va aquí y no en la
     ruta para que quien llame a la base directamente —las pruebas, una
     tarea— no se salte el registro. */
  if (tipo === 'whatsapp' || tipo === 'telefono') registrarContacto(idAnuncio, tipo);

  return 'contado';
}

/* Apunta un contacto atribuible. NUNCA lanza: la métrica ya quedó
   sumada arriba, y perder la fila de la lista es preferible a
   devolverle un error a un comprador que acaba de pulsar WhatsApp. */
function registrarContacto(idAnuncio, canal) {
  try {
    const d = abrir();
    const a = d.prepare('SELECT organizacion_id FROM anuncios WHERE id = ?').get(idAnuncio);
    if (!a) return;
    d.prepare(`INSERT INTO contactos_anuncio (anuncio_id, organizacion_id, canal, dia, creado)
               VALUES (?, ?, ?, ?, ?)`)
      .run(idAnuncio, a.organizacion_id, canal, hoy(), ahora());
  } catch (e) {
    console.error(`contactos: no se pudo apuntar el de ${idAnuncio} · ${e.message}`);
  }
}

/* Los contactos de una organización, del más reciente al más viejo.
   Filtros opcionales por anuncio y por canal, siempre como parámetros:
   nada de la petición se interpola en el SQL. El tope va de 1 a 200
   para que un `?limite=` inventado no se lleve la tabla entera. */
function contactosDeOrganizacion(idOrg, { anuncio, canal, limite = 100 } = {}) {
  const donde = ['c.organizacion_id = :org'];
  const p = { org: idOrg };
  if (anuncio) { donde.push('c.anuncio_id = :anuncio'); p.anuncio = String(anuncio); }
  if (canal) { donde.push('c.canal = :canal'); p.canal = String(canal); }
  p.limite = Math.min(Math.max(1, Math.trunc(Number(limite)) || 100), 200);

  return abrir().prepare(`
    SELECT c.id, c.anuncio_id, c.canal, c.dia, c.creado,
           a.marca, a.modelo, a.anio, a.estado
      FROM contactos_anuncio c
      JOIN anuncios a ON a.id = c.anuncio_id
     WHERE ${donde.join(' AND ')}
     ORDER BY c.creado DESC, c.id DESC
     LIMIT :limite`).all(p).map(conNombres);
}

/* ── Tráfico del sitio ──────────────────────────────────── */

/* Anota una visita a una página.
 *
 * Se llama desde el servidor al entregar un HTML, así que tiene que
 * ser barata: como mucho dos escrituras la primera vez que un
 * visitante ve esa página ese día, y una lectura las demás.
 *
 * NUNCA lanza. Una tabla de estadísticas no puede tumbar la entrega de
 * la página que estaba contando; prefiero perder un dato de tráfico
 * que devolverle un error a alguien que venía a mirar excavadoras. */
function anotarVisita(pagina, visitante) {
  try {
    const d = abrir();
    const dia = hoy();

    const repetida = visitante && d.prepare(
      'SELECT 1 FROM visitas WHERE dia = ? AND pagina = ? AND visitante = ?')
      .get(dia, pagina, visitante);

    /* Las vistas suben siempre; los visitantes únicos, solo la primera
       vez. Son las dos cifras que hacen falta para saber si alguien
       vuelve o si entran muchos una sola vez. */
    d.prepare(`INSERT INTO visitas_diarias (dia, pagina, vistas, visitantes)
               VALUES (?, ?, 1, ?)
               ON CONFLICT (dia, pagina) DO UPDATE
                 SET vistas = vistas + 1, visitantes = visitantes + ?`)
      .run(dia, pagina, repetida ? 0 : 1, repetida ? 0 : 1);

    if (!repetida) {
      d.prepare('INSERT INTO visitas (dia, pagina, visitante, creado) VALUES (?, ?, ?, ?)')
        .run(dia, pagina, visitante || null, ahora());
    }
  } catch (e) {
    console.error(`visitas: no se pudo anotar ${pagina} · ${e.message}`);
  }
}

/* El tráfico de un periodo, por página y en total. */
function trafico({ desde, hasta }) {
  const d = abrir();
  const porPagina = d.prepare(`
    SELECT pagina, SUM(vistas) AS vistas, SUM(visitantes) AS visitantes
      FROM visitas_diarias
     WHERE dia >= ? AND dia <= ?
     GROUP BY pagina
     ORDER BY vistas DESC`).all(desde, hasta);

  /* Las vistas del día se suman del agregado, pero los VISITANTES se
     cuentan distintos sobre la tabla cruda. Sumar la columna de
     visitantes por página contaba dos veces a quien mirase dos
     páginas: con tres personas y dos páginas cada una salían seis
     visitantes. Es el error clásico de estos informes, y el más
     difícil de ver porque la cifra sale plausible. */
  const porDia = d.prepare(`
    SELECT a.dia,
           a.vistas,
           (SELECT COUNT(DISTINCT v.visitante) FROM visitas v
             WHERE v.dia = a.dia AND v.visitante IS NOT NULL) AS visitantes
      FROM (SELECT dia, SUM(vistas) AS vistas
              FROM visitas_diarias
             WHERE dia >= ? AND dia <= ?
             GROUP BY dia) a
     ORDER BY a.dia`).all(desde, hasta);

  /* Visitantes únicos del PERIODO, que no es la suma de los diarios:
     quien entra tres días distintos son tres visitantes diarios y una
     sola persona. Sumarlos es el error clásico de estos informes. */
  const unicos = d.prepare(
    'SELECT COUNT(DISTINCT visitante) AS n FROM visitas WHERE dia >= ? AND dia <= ? AND visitante IS NOT NULL')
    .get(desde, hasta).n;

  return {
    porPagina,
    porDia,
    unicos,
    vistas: porPagina.reduce((s, p) => s + p.vistas, 0),
  };
}

/* Todo lo que lleva un informe de negocio, en una sola función.
 *
 * Va aquí y no repartido por las tareas para que el informe semanal y
 * el mensual pidan exactamente lo mismo y no puedan divergir: dos
 * consultas parecidas escritas en dos sitios acaban contando cosas
 * distintas y nadie sabe cuál creer. */
function informe({ desde, hasta }) {
  const d = abrir();
  const uno = (sql, ...args) => d.prepare(sql).get(...args);
  const varias = (sql, ...args) => d.prepare(sql).all(...args);

  return {
    desde,
    hasta,

    cuentas: {
      nuevas: uno('SELECT COUNT(*) AS n FROM usuarios WHERE creado >= ? AND creado <= ?', desde, `${hasta}T23:59:59Z`).n,
      total: uno('SELECT COUNT(*) AS n FROM usuarios').n,
      dealersNuevos: uno(
        "SELECT COUNT(*) AS n FROM organizaciones WHERE tipo = 'dealer' AND creada >= ? AND creada <= ?",
        desde, `${hasta}T23:59:59Z`).n,
      dealersAprobados: uno(
        "SELECT COUNT(*) AS n FROM organizaciones WHERE tipo = 'dealer' AND estado_revision = 'aprobada'").n,
      dealersPendientes: uno(
        "SELECT COUNT(*) AS n FROM solicitudes_dealer WHERE estado = 'pendiente'").n,
    },

    anuncios: {
      publicados: uno('SELECT COUNT(*) AS n FROM anuncios WHERE publicado >= ? AND publicado <= ?',
        desde, `${hasta}T23:59:59Z`).n,
      activos: uno("SELECT COUNT(*) AS n FROM anuncios WHERE estado = 'activo'").n,
      vencidos: uno("SELECT COUNT(*) AS n FROM anuncios WHERE estado = 'vencido'").n,
      vendidos: uno("SELECT COUNT(*) AS n FROM anuncios WHERE estado = 'vendido'").n,
      porCategoria: varias(`
        SELECT categoria, COUNT(*) AS n FROM anuncios
         WHERE estado = 'activo' GROUP BY categoria ORDER BY n DESC LIMIT 8`),
    },

    dinero: {
      /* Solo los aprobados: un pago rechazado no es ingreso, y
         mezclarlos daría una cifra que no cuadra con el banco.
         Cuenta el día que entró el dinero; los pagos viejos no lo
         tienen anotado y caen en `creado`. */
      cobros: uno(`SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total
                     FROM pagos WHERE estado = 'aprobado'
                      AND COALESCE(confirmado, creado) >= ? AND COALESCE(confirmado, creado) <= ?`,
        desde, `${hasta}T23:59:59Z`),
      /* Una devolución cuenta el día de su nota de crédito (o anulación
         interna), no el del pago (FISCAL-8): un pago del mes pasado
         devuelto hoy caía en el informe del mes pasado, que ya se había
         mandado, y no salía en ninguno. Una devolución sin comprobante
         (cobro sin aplicar) cuenta el día que se marcó. */
      devueltos: uno(`SELECT COUNT(*) AS n, COALESCE(SUM(p.total), 0) AS total
                        FROM pagos p
                       WHERE p.estado = 'devuelto'
                         AND COALESCE((SELECT MIN(f.fecha) FROM facturas f
                                        WHERE f.pago_id = p.id AND f.tipo = 'nota_credito'),
                                      p.actualizado, p.creado) BETWEEN ? AND ?`,
        desde, `${hasta}T23:59:59Z`),
    },

    comprobantes: {
      porTipo: varias(`SELECT tipo, COUNT(*) AS n, COALESCE(SUM(total), 0) AS total
                         FROM facturas WHERE fecha >= ? AND fecha <= ?
                        GROUP BY tipo ORDER BY n DESC`, desde, `${hasta}T23:59:59Z`),
      sinEnviar: uno(`SELECT COUNT(*) AS n FROM facturas
                       WHERE enviada_cliente IS NULL OR enviada_interna IS NULL`).n,
      /* Los recibos no fiscales son los que habrá que regularizar el
         día que llegue la B02. Es la cifra que más conviene vigilar. */
      recibos: uno(`SELECT COUNT(*) AS n FROM facturas
                     WHERE tipo = 'recibo' AND anulado_por IS NULL`).n,
    },

    ncf: varias(`SELECT tipo, nombre, hasta - siguiente + 1 AS quedan, vence
                   FROM secuencias_ncf WHERE activa = 1 AND usa_sitio = 1 ORDER BY tipo`),

    solicitudes: varias(`SELECT servicio, estado, COUNT(*) AS n
                           FROM solicitudes_servicio
                          WHERE creada >= ? AND creada <= ?
                          GROUP BY servicio, estado ORDER BY servicio`,
      desde, `${hasta}T23:59:59Z`),

    contactos: uno(`SELECT COALESCE(SUM(clics_telefono), 0) AS telefono,
                           COALESCE(SUM(clics_whatsapp), 0) AS whatsapp,
                           COALESCE(SUM(vistas), 0) AS vistas
                      FROM metricas_diarias WHERE dia >= ? AND dia <= ?`, desde, hasta),

    trafico: trafico({ desde, hasta }),

    // Pasarela de pago: solo ruidosa cuando algo no cuadra (ver tareas.js).
    pasarela: {
      recuperados: descuadresEntre(desde, hasta),
      atascados: pagosCardnetAtascados({ minutos: 60 }).length,
      sinAplicar: cobrosSinAplicar(),
    },
  };
}

/* Totales de la organización y serie de los últimos días, para el
   panel. Dos consultas agregadas, ninguna sobre eventos crudos. */
function resumenOrganizacion(idOrg, dias = 30) {
  const d = abrir();
  const desde = new Date();
  desde.setDate(desde.getDate() - dias);
  const desdeDia = desde.toISOString().slice(0, 10);

  const totales = d.prepare(`
    SELECT COALESCE(SUM(m.vistas), 0) AS vistas,
           COALESCE(SUM(m.clics_telefono), 0) AS telefono,
           COALESCE(SUM(m.clics_whatsapp), 0) AS whatsapp,
           COALESCE(SUM(m.favoritos), 0) AS favoritos,
           COALESCE(SUM(m.compartidos), 0) AS compartidos
    FROM metricas_diarias m
    JOIN anuncios a ON a.id = m.anuncio_id
    WHERE a.organizacion_id = ? AND m.dia >= ?`).get(idOrg, desdeDia);

  const serie = d.prepare(`
    SELECT m.dia, SUM(m.vistas) AS vistas, SUM(m.clics_telefono + m.clics_whatsapp) AS contactos
    FROM metricas_diarias m
    JOIN anuncios a ON a.id = m.anuncio_id
    WHERE a.organizacion_id = ? AND m.dia >= ?
    GROUP BY m.dia ORDER BY m.dia`).all(idOrg, desdeDia);

  const porEstado = d.prepare(`
    SELECT estado, COUNT(*) AS n FROM anuncios WHERE organizacion_id = ? GROUP BY estado`).all(idOrg);

  return { totales, serie, porEstado };
}

/* Cambio de contraseña. Rehace el hash con sal nueva; la anterior no
   se conserva en ningún sitio. */
const cambiarClave = (idUsuario, clave, claveCifrada) => {
  const { hash, sal } = claveCifrada || cifrarClave(clave);
  abrir().prepare('UPDATE usuarios SET clave_hash = ?, clave_sal = ? WHERE id = ?')
    .run(hash, sal, idUsuario);
};

/* ── Cuenta: cambio de correo y recuperación (fase 10.1) ─────── */

/* Cierra todas las sesiones del usuario MENOS la actual y olvida todos
   sus equipos de confianza. Es lo que se hace tras cambiar la contraseña
   o el correo desde dentro: quien está en la sesión sigue, y quien
   hubiera entrado antes queda fuera. */
function cerrarOtrasDe(idUsuario, testigoActual) {
  const d = abrir();
  const r = d.prepare('DELETE FROM sesiones WHERE usuario_id = ? AND testigo <> ?')
    .run(idUsuario, huellaTestigo('sesion', String(testigoActual || '')));
  d.prepare('DELETE FROM dispositivos WHERE usuario_id = ?').run(idUsuario);
  return Number(r.changes);
}

/* El testigo de reversión no se guarda: solo su HMAC, con un prefijo
   propio para que no coincida con la firma de un código. */
const firmarReversion = (testigo) =>
  crypto.createHmac('sha256', SECRETO).update(`revertir|${testigo}`).digest('hex');

const DIAS_REVERSION = 7;

/* Cambia el correo de la cuenta. SAVEPOINT y no BEGIN: la aprobación de
   una recuperación la llama dentro de `enNombreDe`, que ya tiene el suyo.

   La organización solo se actualiza si su correo ERA el anterior: en un
   dealer puede ser el buzón de la empresa, que no cambia porque cambie
   el correo de quien inicia sesión. */
function cambiarCorreo({ idUsuario, nuevo, via, ip, verificado, conReversion, solicitudId }) {
  const d = abrir();
  const correoNuevo = String(nuevo).trim().toLowerCase();
  const u = usuarioPorId(idUsuario);
  if (!u) throw errorCodigo('La cuenta no existe', 404);
  const anterior = u.correo;

  const otro = d.prepare('SELECT id FROM usuarios WHERE correo = ? AND id <> ?').get(correoNuevo, idUsuario);
  if (otro) throw errorCodigo('Ese correo ya tiene una cuenta', 409);

  const testigoRevertir = conReversion ? crypto.randomBytes(32).toString('hex') : null;

  d.prepare('SAVEPOINT cambio_correo').run();
  try {
    d.prepare('UPDATE usuarios SET correo = ?, correo_verificado = ? WHERE id = ?')
      .run(correoNuevo, verificado ? 1 : 0, idUsuario);
    d.prepare(`UPDATE organizaciones SET correo = ?
                WHERE correo = ? AND id IN (SELECT organizacion_id FROM miembros WHERE usuario_id = ?)`)
      .run(correoNuevo, anterior, idUsuario);
    d.prepare('UPDATE codigos SET consumido = 1 WHERE correo = ? AND consumido = 0').run(anterior);

    d.prepare(`INSERT INTO cambios_correo
        (id, usuario_id, anterior, nuevo, via, creado, ip, revertir_hash, revertir_expira, solicitud_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id(), idUsuario, anterior, correoNuevo, via, ahora(), ip ? String(ip).slice(0, 64) : null,
        testigoRevertir ? firmarReversion(testigoRevertir) : null,
        testigoRevertir ? sumarDias(DIAS_REVERSION) : null,
        solicitudId || null);

    d.prepare('RELEASE cambio_correo').run();
  } catch (e) {
    d.prepare('ROLLBACK TO cambio_correo').run();
    d.prepare('RELEASE cambio_correo').run();
    // Dos cambios simultáneos al mismo correo: lo frena el UNIQUE.
    if (/UNIQUE/i.test(e.message)) throw errorCodigo('Ese correo ya tiene una cuenta', 409);
    throw e;
  }

  return { anterior, nuevo: correoNuevo, testigoRevertir };
}

/* «No fui yo». Devuelve { ok:true, idUsuario, correo } o { ok:false, motivo }.

   La marca de usado va en una sentencia condicional (`revertido IS NULL`),
   como en verificarCodigo: dos clics simultáneos al mismo enlace no
   pueden aplicarse los dos. */
function revertirCambioCorreo(testigo, ip) {
  const d = abrir();
  const fila = d.prepare('SELECT * FROM cambios_correo WHERE revertir_hash = ?')
    .get(firmarReversion(String(testigo || '')));
  if (!fila) return { ok: false, motivo: 'inexistente' };
  if (fila.revertido) return { ok: false, motivo: 'usado' };
  if (fila.revertir_expira < ahora()) return { ok: false, motivo: 'vencido' };

  const u = usuarioPorId(fila.usuario_id);
  if (!u) return { ok: false, motivo: 'inexistente' };
  const otro = d.prepare('SELECT id FROM usuarios WHERE correo = ? AND id <> ?').get(fila.anterior, u.id);
  if (otro) return { ok: false, motivo: 'ocupado' };

  let telefonoQuitado = false;
  d.prepare('SAVEPOINT revertir_correo').run();
  try {
    const t = ahora();
    const marca = d.prepare('UPDATE cambios_correo SET revertido = ? WHERE id = ? AND revertido IS NULL')
      .run(t, fila.id);
    if (!marca.changes) {
      d.prepare('ROLLBACK TO revertir_correo').run();
      d.prepare('RELEASE revertir_correo').run();
      return { ok: false, motivo: 'usado' };
    }

    const actual = u.correo;
    d.prepare('UPDATE usuarios SET correo = ?, correo_verificado = 1 WHERE id = ?').run(fila.anterior, u.id);
    d.prepare(`UPDATE organizaciones SET correo = ?
                WHERE correo = ? AND id IN (SELECT organizacion_id FROM miembros WHERE usuario_id = ?)`)
      .run(fila.anterior, actual, u.id);
    d.prepare('UPDATE codigos SET consumido = 1 WHERE correo = ? AND consumido = 0').run(actual);

    d.prepare(`INSERT INTO cambios_correo (id, usuario_id, anterior, nuevo, via, creado, ip)
               VALUES (?, ?, ?, ?, 'reversion', ?, ?)`)
      .run(id(), u.id, actual, fila.anterior, t, ip ? String(ip).slice(0, 64) : null);

    // Los testigos de cambios POSTERIORES son de la cadena de quien
    // tomó la cuenta: si siguieran vivos, el intruso podría «deshacer»
    // la reversión con el aviso que él mismo provocó.
    d.prepare(`UPDATE cambios_correo SET revertir_hash = NULL
                WHERE usuario_id = ? AND creado >= ? AND revertido IS NULL AND id <> ?`)
      .run(u.id, fila.creado, fila.id);

    /* El celular verificado también se quita (D-16, «Queda»). Vale para
       TODAS las vías: un intruso con sesión y contraseña pudo haber
       cambiado el celular antes que el correo, y no debe quedar un celular
       suyo como segundo factor de la cuenta recuperada. */
    telefonoQuitado = !!u.telefono_verificado;
    d.prepare('UPDATE usuarios SET telefono_verificado = NULL WHERE id = ?').run(u.id);
    anularCodigosTelefono(u.id);
    if (telefonoQuitado) {
      anotarCambioTelefono({ idUsuario: u.id, anterior: u.telefono, nuevo: null, via: 'reversion', ip });
    }

    d.prepare('RELEASE revertir_correo').run();
  } catch (e) {
    d.prepare('ROLLBACK TO revertir_correo').run();
    d.prepare('RELEASE revertir_correo').run();
    throw e;
  }
  return { ok: true, idUsuario: u.id, correo: fila.anterior, telefonoQuitado };
}

/* Deja una contraseña que nadie conoce. Se usa tras revertir un cambio:
   quien tomó la cuenta pudo haber puesto la suya. */
const anularClave = (idUsuario) =>
  cambiarClave(idUsuario, crypto.randomBytes(32).toString('hex'));

/* Solicitudes de recuperación (sin acceso al correo). */

const HORAS_ESPERA_RECUPERACION = 72;

// Sin 0/O, 1/I/L: la referencia se dicta por escrito y se copia a mano.
const ALFABETO_REFERENCIA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function referenciaRecuperacion() {
  let r = 'REC-';
  for (let i = 0; i < 6; i++) r += ALFABETO_REFERENCIA[crypto.randomInt(0, ALFABETO_REFERENCIA.length)];
  return r;
}

const solicitudRecuperacion = (idSol) =>
  abrir().prepare('SELECT * FROM solicitudes_recuperacion WHERE id = ?').get(idSol);

/* Devuelve la fila creada, o null si ya había una pendiente para ese
   correo de cuenta (el llamador responde igual en los dos casos). */
function crearSolicitudRecuperacion({ correoCuenta, correoContacto, nombre, telefono, rnc, detalle, ip }) {
  const d = abrir();
  const cuenta = String(correoCuenta).trim().toLowerCase();
  const previa = d.prepare(`SELECT 1 FROM solicitudes_recuperacion
                             WHERE correo_cuenta = ? AND estado = 'pendiente'`).get(cuenta);
  if (previa) return null;

  const u = usuarioPorCorreo(cuenta);
  const idSol = id();
  const t = new Date();
  const desde = new Date(t.getTime() + HORAS_ESPERA_RECUPERACION * 3600000).toISOString();

  for (let intento = 0; ; intento++) {
    try {
      d.prepare(`INSERT INTO solicitudes_recuperacion
          (id, referencia, correo_cuenta, usuario_id, correo_contacto, nombre, telefono, rnc,
           detalle, estado, creada, resolver_desde, ip)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?)`)
        .run(idSol, referenciaRecuperacion(), cuenta, u ? u.id : null,
          String(correoContacto).trim().toLowerCase(), nombre, telefono || null, rnc || null,
          detalle, t.toISOString(), desde, ip ? String(ip).slice(0, 64) : null);
      break;
    } catch (e) {
      // Colisión de referencia (una en 887 millones): se reintenta.
      if (intento < 4 && /UNIQUE.*referencia/i.test(e.message)) continue;
      throw e;
    }
  }
  return solicitudRecuperacion(idSol);
}

function solicitudesRecuperacion({ estado } = {}) {
  const d = abrir();
  return estado
    ? d.prepare('SELECT * FROM solicitudes_recuperacion WHERE estado = ? ORDER BY creada DESC LIMIT 200').all(estado)
    : d.prepare('SELECT * FROM solicitudes_recuperacion ORDER BY creada DESC LIMIT 200').all();
}

/* La solicitud con los datos de la cuenta al lado, para que quien la
   revisa coteje lo que dice la persona contra lo que la base sabe. */
function expedienteRecuperacion(idSol) {
  const s = solicitudRecuperacion(idSol);
  if (!s) return null;
  const exp = { ...s, cuenta: null, organizacion: null, anuncios: { total: 0, titulos: [] },
    pagos: [], telefonosVerificados: [], cambiosCorreo: [], cambiosTelefono: [] };
  if (!s.usuario_id) return exp;

  const d = abrir();
  const u = usuarioPorId(s.usuario_id);
  if (!u) return exp;
  exp.cuenta = { nombre: u.nombre, correo: u.correo, telefono: u.telefono || null,
    creado: u.creado, correo_verificado: u.correo_verificado,
    telefono_verificado: u.telefono_verificado || null };

  const org = organizacionDe(u.id);
  if (org) {
    exp.organizacion = { tipo: org.tipo, nombre: org.nombre, rnc: org.rnc || null,
      estado_revision: org.estado_revision };
    exp.anuncios.total = d.prepare(`SELECT COUNT(*) AS n FROM anuncios
                                     WHERE organizacion_id = ? AND estado <> 'borrador'`).get(org.id).n;
    exp.anuncios.titulos = d.prepare(`SELECT anio || ' ' || marca || ' ' || modelo AS t
                                        FROM anuncios WHERE organizacion_id = ? AND estado <> 'borrador'
                                       ORDER BY creado DESC LIMIT 5`).all(org.id).map((f) => f.t);
    exp.pagos = d.prepare(`SELECT p.creado AS fecha, COALESCE(p.referencia, p.id) AS referencia,
                                  p.total, p.estado,
                                  (SELECT f.ncf FROM facturas f WHERE f.pago_id = p.id AND f.ncf IS NOT NULL
                                    ORDER BY f.creada LIMIT 1) AS ncf
                             FROM pagos p WHERE p.organizacion_id = ?
                            ORDER BY p.creado DESC LIMIT 5`).all(org.id);
    exp.telefonosVerificados = d.prepare(`SELECT numero FROM contactos_verificados
                                           WHERE organizacion_id = ? AND verificado IS NOT NULL
                                           ORDER BY numero`).all(org.id).map((f) => f.numero);
  }
  exp.cambiosCorreo = d.prepare(`SELECT anterior, nuevo, via, creado, revertido FROM cambios_correo
                                  WHERE usuario_id = ? ORDER BY creado DESC LIMIT 5`).all(u.id);
  exp.cambiosTelefono = cambiosTelefonoDe(u.id);
  return exp;
}

/* Cuando el titular entra a su cuenta, lo que alguien pidió a sus
   espaldas deja de valer. Devuelve cuántas anuló. */
function anularRecuperacionesDe(idUsuario, motivo) {
  const r = abrir().prepare(`UPDATE solicitudes_recuperacion
                                SET estado = 'anulada', resuelta = ?, motivo = ?
                              WHERE usuario_id = ? AND estado = 'pendiente'`)
    .run(ahora(), motivo ? String(motivo).slice(0, 500) : null, idUsuario);
  return Number(r.changes);
}

/* pendiente → aprobada | rechazada, en una sentencia condicional: dos
   administradores resolviendo a la vez no pueden pisarse. */
function resolverRecuperacion({ id: idSol, estado, idAdmin, motivo }) {
  if (estado !== 'aprobada' && estado !== 'rechazada') throw errorCodigo('Estado no válido', 400);
  const r = abrir().prepare(`UPDATE solicitudes_recuperacion
                                SET estado = ?, resuelta = ?, resuelta_por = ?, motivo = ?
                              WHERE id = ? AND estado = 'pendiente'`)
    .run(estado, ahora(), idAdmin, String(motivo || '').slice(0, 500), idSol);
  if (!r.changes) throw errorCodigo('Esa solicitud ya no está pendiente', 409);
  return solicitudRecuperacion(idSol);
}

/* ── Celular de la cuenta (fase 10.2) ───────────────────── */

/* Lista congelada en JS y no CHECK en la tabla: las fases 9 y 10.1 pagaron
   un CHECK cerrado con una tabla rehecha. La prueba vigila esta lista. */
const PROPOSITOS_SMS = Object.freeze(['verificar', 'cambio', 'clave', 'acceso']);

/* Los mismos vencimientos que los códigos de correo equivalentes (D-05);
   `acceso` = los 10 minutos del código de acceso por correo. Ya no hay
   `restablecer` ni `recuperar`: el SMS nunca abre la cuenta por sí solo (D-16). */
const MINUTOS_SMS = Object.freeze({ verificar: 15, cambio: 15, clave: 20, acceso: 10 });
const VIAS_CAMBIO_TELEFONO = Object.freeze(['sin_verificar', 'verificado', 'cambio', 'liberado', 'reversion']);

/* La firma lleva propósito, usuario y número: un código pedido para una
   cosa o un número no sirve para otro. El prefijo `sms|` impide que
   coincida con la firma de un código de correo. */
const firmarCodigoTelefono = (proposito, idUsuario, numero, codigo) =>
  crypto.createHmac('sha256', SECRETO).update(`sms|${proposito}|${idUsuario}|${numero}|${codigo}`).digest('hex');

/* Anula todos los códigos SMS pendientes de la cuenta. */
const anularCodigosTelefono = (idUsuario) =>
  abrir().prepare('UPDATE codigos_telefono SET consumido = 1 WHERE usuario_id = ? AND consumido = 0').run(idUsuario);

/* Emite un código al celular y anula los anteriores del mismo usuario y
   propósito: si se piden tres seguidos, solo vale el último. */
function crearCodigoTelefono({ idUsuario, numero, proposito, ip }) {
  if (!PROPOSITOS_SMS.includes(proposito)) throw errorCodigo('Propósito de código no válido', 400);
  const celular = celularRd(numero);
  if (!celular) throw errorCodigo('Escriba un celular dominicano de 10 dígitos (809, 829 o 849)', 400);

  const d = abrir();
  d.prepare(`UPDATE codigos_telefono SET consumido = 1
              WHERE usuario_id = ? AND proposito = ? AND consumido = 0`).run(idUsuario, proposito);

  const codigo = generarCodigo();
  const minutos = MINUTOS_SMS[proposito];
  // Un solo Date.now(): `expira - creado` son exactamente `minutos`.
  const t = Date.now();
  const idCodigo = id();
  d.prepare(`INSERT INTO codigos_telefono
             (id, usuario_id, numero, proposito, codigo_hash, expira, creado, ip)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(idCodigo, idUsuario, celular, proposito, firmarCodigoTelefono(proposito, idUsuario, celular, codigo),
      new Date(t + minutos * 60000).toISOString(), new Date(t).toISOString(),
      ip ? String(ip).slice(0, 64) : null);

  return { id: idCodigo, codigo, minutos, numero: celular };
}

/* Comprueba y consume. Mismo orden de motivos y misma comparación en
   tiempo constante que verificarCodigo; devuelve { ok, motivo, restantes }
   o { ok:true, id }. El consumo es condicional: dos peticiones simultáneas
   con el código correcto no pueden pasar las dos. */
function verificarCodigoTelefono({ idUsuario, numero, proposito, codigo }) {
  const d = abrir();
  const celular = celularRd(numero);
  const fila = celular && d.prepare(`
    SELECT * FROM codigos_telefono
    WHERE usuario_id = ? AND proposito = ? AND numero = ? AND consumido = 0
    ORDER BY creado DESC, rowid DESC LIMIT 1`).get(idUsuario, proposito, celular);

  if (!fila) return { ok: false, motivo: 'inexistente' };
  if (fila.expira < ahora()) return { ok: false, motivo: 'vencido' };
  if (fila.intentos >= MAX_INTENTOS_CODIGO) {
    d.prepare('UPDATE codigos_telefono SET consumido = 1 WHERE id = ?').run(fila.id);
    return { ok: false, motivo: 'agotado' };
  }

  const esperado = Buffer.from(fila.codigo_hash, 'hex');
  const recibido = Buffer.from(
    firmarCodigoTelefono(proposito, idUsuario, celular, String(codigo || '').trim()), 'hex');
  const coincide = esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);

  if (!coincide) {
    d.prepare('UPDATE codigos_telefono SET intentos = intentos + 1 WHERE id = ?').run(fila.id);
    return { ok: false, motivo: 'incorrecto', restantes: MAX_INTENTOS_CODIGO - fila.intentos - 1 };
  }

  const r = d.prepare('UPDATE codigos_telefono SET consumido = 1 WHERE id = ? AND consumido = 0').run(fila.id);
  if (!r.changes) return { ok: false, motivo: 'usado' };
  return { ok: true, id: fila.id };
}

/* La bitácora del celular (D-06). */
function anotarCambioTelefono({ idUsuario, anterior, nuevo, via, ip }) {
  if (!VIAS_CAMBIO_TELEFONO.includes(via)) throw errorCodigo('Vía de cambio de celular no válida', 400);
  abrir().prepare(`INSERT INTO cambios_telefono (id, usuario_id, anterior, nuevo, via, creado, ip)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id(), idUsuario, anterior || null, nuevo || null, via, ahora(), ip ? String(ip).slice(0, 64) : null);
}

/* Deja el número como celular verificado de la cuenta (`via`: 'verificado'
   la primera vez, 'cambio' si reemplaza a otro) y, en la misma
   transacción, se lo quita a cualquier otra cuenta que lo tuviera
   verificado (D-13). Rechazar la segunda verificación delataría qué
   números tienen cuenta y atraparía al dueño de un número reciclado: se
   lo queda quien lo demuestra. Devuelve las cuentas liberadas para que la
   API les avise por correo. SAVEPOINT y no BEGIN, como el resto de la
   fase 10.1: tiene que poder ir dentro de otra transacción. */
function verificarTelefonoCuenta({ idUsuario, numero, via, ip }) {
  if (via !== 'verificado' && via !== 'cambio') throw errorCodigo('Vía de verificación no válida', 400);
  const celular = celularRd(numero);
  if (!celular) throw errorCodigo('Escriba un celular dominicano de 10 dígitos (809, 829 o 849)', 400);

  const d = abrir();
  const u = usuarioPorId(idUsuario);
  if (!u) throw errorCodigo('La cuenta no existe', 404);

  d.prepare('SAVEPOINT verificar_telefono').run();
  try {
    const liberados = d.prepare(`SELECT id, correo, nombre FROM usuarios
                                  WHERE telefono = ? AND id <> ? AND telefono_verificado IS NOT NULL`)
      .all(celular, idUsuario).map((f) => ({ id: f.id, correo: f.correo, nombre: f.nombre }));
    for (const otra of liberados) {
      d.prepare('UPDATE usuarios SET telefono_verificado = NULL WHERE id = ?').run(otra.id);
      anularCodigosTelefono(otra.id);
      anotarCambioTelefono({ idUsuario: otra.id, anterior: celular, nuevo: null, via: 'liberado', ip });
    }

    d.prepare('UPDATE usuarios SET telefono = ?, telefono_verificado = ? WHERE id = ?')
      .run(celular, ahora(), idUsuario);
    anotarCambioTelefono({ idUsuario, anterior: u.telefono, nuevo: celular, via, ip });

    d.prepare('RELEASE verificar_telefono').run();
    return { numero: celular, anterior: u.telefono || null, liberados };
  } catch (e) {
    d.prepare('ROLLBACK TO verificar_telefono').run();
    d.prepare('RELEASE verificar_telefono').run();
    // Dos verificaciones simultáneas del mismo número: la frena el índice.
    if (/UNIQUE/i.test(e.message)) {
      throw errorCodigo('Ese celular acaba de verificarse en otra cuenta. Inténtelo de nuevo.', 409);
    }
    throw e;
  }
}

/* Guardar un celular sin demostrarlo. Con uno verificado no vale: eso
   exigiría el código al número nuevo. */
function guardarTelefonoSinVerificar({ idUsuario, numero, ip }) {
  const u = usuarioPorId(idUsuario);
  if (!u) throw errorCodigo('La cuenta no existe', 404);
  if (u.telefono_verificado) throw errorCodigo('Su celular verificado solo se cambia con un código por SMS.', 409);
  const celular = celularRd(numero);
  if (!celular) throw errorCodigo('Escriba un celular dominicano de 10 dígitos (809, 829 o 849)', 400);
  abrir().prepare('UPDATE usuarios SET telefono = ? WHERE id = ?').run(celular, idUsuario);
  anotarCambioTelefono({ idUsuario, anterior: u.telefono, nuevo: celular, via: 'sin_verificar', ip });
  return { anterior: u.telefono || null, numero: celular };
}

/* Quita la verificación (el número queda guardado). true si estaba
   verificado. */
function quitarVerificacionTelefono({ idUsuario, ip }) {
  const u = usuarioPorId(idUsuario);
  if (!u || !u.telefono_verificado) return false;
  abrir().prepare('UPDATE usuarios SET telefono_verificado = NULL WHERE id = ?').run(idUsuario);
  anularCodigosTelefono(idUsuario);
  anotarCambioTelefono({ idUsuario, anterior: u.telefono, nuevo: null, via: 'reversion', ip });
  return true;
}

const cambiosTelefonoDe = (idUsuario, limite = 5) =>
  abrir().prepare(`SELECT anterior, nuevo, via, creado FROM cambios_telefono
                    WHERE usuario_id = ? ORDER BY creado DESC, rowid DESC LIMIT ?`).all(idUsuario, limite);

/* ── Cambios de contraseña (fase 10.2, D-16) ────────────── */

/* `actual`: con sesión y la contraseña actual. `correo` / `sms`: con sesión
   y un código. `restablecer`: «Olvidé mi contraseña» por correo. La lista
   vive en JS, sin CHECK en la tabla (como `cambios_telefono.via`). */
const VIAS_CAMBIO_CLAVE = Object.freeze(['actual', 'correo', 'sms', 'restablecer']);

/* Prefijo propio: la firma de un testigo de contraseña no puede coincidir
   con la de un cambio de correo ni con la de un código. */
const firmarReversionClave = (testigo) =>
  crypto.createHmac('sha256', SECRETO).update(`revertir-clave|${testigo}`).digest('hex');

/* Anota un cambio de contraseña y devuelve el testigo de «No fui yo»
   (32 bytes al azar; en la base solo su HMAC; vale 7 días). Creado y
   vencimiento salen del MISMO instante: llamar a `ahora()` y a `sumarDias`
   por separado daba un desfase de 1 ms. */
function anotarCambioClave({ idUsuario, via, ip }) {
  if (!VIAS_CAMBIO_CLAVE.includes(via)) throw errorCodigo('Vía de cambio de contraseña no válida', 400);
  const t = new Date();
  const idCambio = id();
  const testigoRevertir = crypto.randomBytes(32).toString('hex');
  abrir().prepare(`INSERT INTO cambios_clave
      (id, usuario_id, via, creado, ip, revertir_hash, revertir_expira)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(idCambio, idUsuario, via, t.toISOString(), ip ? String(ip).slice(0, 64) : null,
      firmarReversionClave(testigoRevertir), sumarDias(DIAS_REVERSION, t));
  return { id: idCambio, testigoRevertir };
}

/* «No fui yo» del cambio de contraseña. Devuelve { ok:true, idUsuario,
   telefonoQuitado } o { ok:false, motivo }.

   Quita la verificación del celular: quien cambió la contraseña pudo
   hacerlo con una sesión robada y una SIM duplicada; sin el celular
   verificado, esa SIM ya no sirve para entrar desde un equipo nuevo. Esta
   función NO cierra sesiones ni anula la contraseña: lo hace la API después
   (`cerrarTodoDe`, `anularClave`), con el mismo reparto que
   `revertirCambioCorreo`.

   La marca de usado es condicional (`revertido IS NULL`): dos clics
   simultáneos al mismo enlace no pueden aplicarse los dos. Usar un testigo
   anula los demás pendientes de la cuenta: son de la cadena de quien tomó
   la cuenta. */
function revertirCambioClave(testigo, ip) {
  const d = abrir();
  const fila = d.prepare('SELECT * FROM cambios_clave WHERE revertir_hash = ?')
    .get(firmarReversionClave(String(testigo || '')));
  if (!fila) return { ok: false, motivo: 'inexistente' };
  if (fila.revertido) return { ok: false, motivo: 'usado' };
  if (fila.revertir_expira < ahora()) return { ok: false, motivo: 'vencido' };

  const u = usuarioPorId(fila.usuario_id);
  if (!u) return { ok: false, motivo: 'inexistente' };

  let telefonoQuitado = false;
  d.prepare('SAVEPOINT revertir_clave').run();
  try {
    const marca = d.prepare('UPDATE cambios_clave SET revertido = ? WHERE id = ? AND revertido IS NULL')
      .run(ahora(), fila.id);
    if (!marca.changes) {
      d.prepare('ROLLBACK TO revertir_clave').run();
      d.prepare('RELEASE revertir_clave').run();
      return { ok: false, motivo: 'usado' };
    }

    d.prepare(`UPDATE cambios_clave SET revertir_hash = NULL
                WHERE usuario_id = ? AND revertido IS NULL AND id <> ?`).run(u.id, fila.id);

    telefonoQuitado = !!u.telefono_verificado;
    d.prepare('UPDATE usuarios SET telefono_verificado = NULL WHERE id = ?').run(u.id);
    anularCodigosTelefono(u.id);
    if (telefonoQuitado) {
      anotarCambioTelefono({ idUsuario: u.id, anterior: u.telefono, nuevo: null, via: 'reversion', ip });
    }

    d.prepare('RELEASE revertir_clave').run();
  } catch (e) {
    d.prepare('ROLLBACK TO revertir_clave').run();
    d.prepare('RELEASE revertir_clave').run();
    throw e;
  }
  return { ok: true, idUsuario: u.id, telefonoQuitado };
}

/* ── Aceptaciones legales ───────────────────────────────── */

/* Anota que alguien aceptó un documento en su versión vigente.
 *
 * `INSERT OR IGNORE`: aceptar dos veces la misma versión —recargar la
 * página, pulsar dos veces— no debe crear dos filas ni reventar por la
 * clave única. La primera vez es la que cuenta, y es la que queda. */
function registrarAceptacion({ usuarioId, documento, version, ip, userAgent }) {
  abrir().prepare(`
    INSERT OR IGNORE INTO aceptaciones_legales
      (id, usuario_id, documento, version, aceptado_en, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id(), usuarioId, documento, version, ahora(),
      ip || null, (userAgent || '').slice(0, 300) || null);
}

/* Lo último que aceptó alguien de cada documento, como
   { documento: version }. Es lo que compara assets/legales.js para
   saber qué le falta. */
function aceptacionesDe(usuarioId) {
  const filas = abrir().prepare(`
    SELECT documento, version, MAX(aceptado_en) AS aceptado_en
      FROM aceptaciones_legales
     WHERE usuario_id = ?
     GROUP BY documento`).all(usuarioId);

  const mapa = {};
  for (const f of filas) mapa[f.documento] = f.version;
  return mapa;
}

/* El historial completo, para la vista de administración. Por usuario
   y por fecha: quien la consulta busca «quién aceptó esto» o «qué
   aceptó esta persona», y las dos preguntas se leen de esta lista. */
/* ── Origen de las cuentas (plan de publicidad) ──────────── */

/* Solo letras, números, punto, guion y guion bajo, y cortos: llegan de
   una URL que cualquiera puede escribir y acaban en la consola. */
const limpiarOrigen = (v) => {
  const t = String(v == null ? '' : v).trim().toLowerCase().slice(0, 40);
  return /^[\w.-]+$/.test(t) ? t : null;
};

/* Se anota una sola vez: el primer origen es el que trajo a la cuenta. */
function anotarOrigen(idOrg, { fuente, campana } = {}) {
  const f = limpiarOrigen(fuente);
  if (!f) return false;
  return abrir().prepare(`UPDATE organizaciones SET origen_fuente = ?, origen_campana = ?
                          WHERE id = ? AND origen_fuente IS NULL`)
    .run(f, limpiarOrigen(campana), idOrg).changes === 1;
}

/* Cuentas, cuentas que pagaron, cobros aprobados y dinero por fuente y
   campaña, en un periodo (por la fecha de creación de la cuenta y de
   confirmación del cobro). Lo que no trae origen sale como «directo». */
function resumenOrigenes({ desde, hasta } = {}) {
  const d = abrir();
  const ini = desde || '0000-01-01';
  const fin = hasta ? `${hasta}T23:59:59.999Z` : '9999-12-31';
  return d.prepare(`
    SELECT COALESCE(o.origen_fuente, 'directo') AS fuente,
           COALESCE(o.origen_campana, '') AS campana,
           COUNT(DISTINCT CASE WHEN o.creada BETWEEN :ini AND :fin THEN o.id END) AS cuentas,
           COUNT(DISTINCT CASE WHEN p.id IS NOT NULL THEN o.id END) AS pagaron,
           COUNT(p.id) AS cobros,
           COALESCE(SUM(p.total), 0) AS total
    FROM organizaciones o
    LEFT JOIN pagos p ON p.organizacion_id = o.id AND p.estado = 'aprobado' AND p.total > 0
         AND COALESCE(p.confirmado, p.creado) BETWEEN :ini AND :fin
    GROUP BY 1, 2
    HAVING cuentas > 0 OR cobros > 0
    ORDER BY total DESC, cuentas DESC`).all({ ini, fin });
}

function historialAceptaciones({ documento, limite = 200 } = {}) {
  const d = abrir();
  const donde = documento ? 'WHERE a.documento = ?' : '';
  const args = documento ? [documento, limite] : [limite];
  return d.prepare(`
    SELECT a.documento, a.version, a.aceptado_en, a.ip,
           u.correo, u.nombre, o.nombre AS empresa
      FROM aceptaciones_legales a
      JOIN usuarios u ON u.id = a.usuario_id
      LEFT JOIN miembros m ON m.usuario_id = u.id
      LEFT JOIN organizaciones o ON o.id = m.organizacion_id
      ${donde}
     ORDER BY a.aceptado_en DESC
     LIMIT ?`).all(...args);
}

/* ── Comprobantes ───────────────────────────────────────── */

/* Si `tomarNcf(tipo)` daría un número AHORA, sin gastarlo: las mismas
   condiciones (activa, la usa el sitio, con números y sin vencer). Solo
   lectura. Lo usa la compra con RNC para decir que no ANTES de cobrar
   (auditoría 2026-10, FISCAL-4): antes, con la B01 agotada o vencida, la
   empresa pagaba y recibía un recibo sin aviso. Entre esta pregunta y la
   emisión otro pago puede llevarse el último número; ese caso lo cubre
   el aviso de `facturas.emitirPorPago`. */
function ncfDisponible(tipo) {
  const s = abrir().prepare(
    'SELECT siguiente, hasta, vence FROM secuencias_ncf WHERE tipo = ? AND activa = 1 AND usa_sitio = 1').get(tipo);
  if (!s || s.siguiente > s.hasta) return false;
  return !(s.vence && s.vence < hoy());
}

/* Toma el siguiente NCF de una secuencia y lo marca como consumido.
 *
 * VA EN UNA TRANSACCIÓN, y no es paranoia: dos pagos que entren en el
 * mismo instante leerían el mismo `siguiente` y acabarían con el MISMO
 * NCF. Dos comprobantes con el mismo número autorizado no es un
 * duplicado cualquiera: es un problema con la DGII.
 *
 * El UPDATE lleva la condición `siguiente = ?` con el valor que se
 * acaba de leer. Si otro proceso se adelantó, `changes` es 0 y se
 * reintenta. Es la forma de hacerlo sin bloquear la base entera.
 *
 * Devuelve null si la secuencia se agotó o no existe. Quien llama
 * decide: para una factura fiscal, eso significa que no se puede
 * emitir; para un recibo no fiscal, ni se pregunta. */
function tomarNcf(tipo) {
  const d = abrir();

  for (let intento = 0; intento < 5; intento++) {
    /* `usa_sitio = 1` (#168): una secuencia «solo contabilidad» es del
       contador, que gasta esos números por fuera. Antes solo se miraba
       `activa`, y un rango cargado desde la consola sin marcar «la usa el
       sitio» empezaba a gastarse aquí sin que `secuenciasBajas` avisara
       al agotarse: el mismo NCF en dos comprobantes ante la DGII. Para el
       sitio, una secuencia así es como si no existiera. */
    const s = d.prepare('SELECT * FROM secuencias_ncf WHERE tipo = ? AND activa = 1 AND usa_sitio = 1').get(tipo);
    if (!s) return null;
    if (s.siguiente > s.hasta) return null;          // agotada

    /* Y vencida tampoco vale. Un NCF emitido pasada la fecha de la
       autorización sale con un recuadro que dice «Válido hasta …» ya
       cumplido y un pie que promete que el documento vale dentro de su
       plazo: el cliente no lo puede usar como crédito fiscal y el
       emisor ha gastado un número fuera de término. Antes solo se
       miraba si quedaban números, nunca la fecha.

       Con `vence` en NULL no se bloquea nada: hoy las autorizaciones
       están cargadas sin fecha porque el contador todavía no la ha
       confirmado, y dar por vencido lo que no se sabe sería peor. */
    if (s.vence && s.vence < hoy()) return null;     // vencida

    const r = d.prepare(`
      UPDATE secuencias_ncf SET siguiente = siguiente + 1
       WHERE id = ? AND siguiente = ?`).run(s.id, s.siguiente);

    if (r.changes === 1) {
      return {
        ncf: `${s.prefijo}${String(s.siguiente).padStart(8, '0')}`,
        /* La fecha de vencimiento viaja con el número: el comprobante
           la imprime, y buscarla después obligaría a suponer que la
           secuencia sigue cargada igual que el día que se emitió. */
        vence: s.vence || null,
        quedan: s.hasta - s.siguiente,
      };
    }
  }
  return null;
}

/* Cuántos comprobantes quedan en cada secuencia. Lo usa el aviso de
   agotamiento y la pantalla de administración. */
const secuenciasNcf = () => abrir().prepare(`
  SELECT *, (hasta - siguiente + 1) AS quedan
    FROM secuencias_ncf ORDER BY usa_sitio DESC, tipo`).all();

/* Cargar un rango autorizado por la DGII.
 *
 * Es el gesto que pone el sistema a emitir: en cuanto exista una
 * secuencia B02 activa y marcada `usa_sitio`, los clientes sin RNC
 * dejan de recibir el recibo no fiscal y empiezan a recibir su factura
 * de consumo, sin tocar una línea de código.
 *
 * Un rango ya cargado NO se pisa: `siguiente` es cuántos comprobantes
 * llevan emitidos, y reescribirlo repetiría números ya usados. Lo que
 * sí se puede corregir es lo que no afecta a la numeración —el
 * vencimiento, si está activa, si la usa el sitio—. */
function cargarSecuencia({ tipo, nombre, desde, hasta, vence = null, activa = true, usaSitio = false }) {
  const d = abrir();
  const t = String(tipo || '').trim().toUpperCase();
  const a = Math.trunc(Number(desde));
  const b = Math.trunc(Number(hasta));

  if (!/^B\d{2}$/.test(t)) throw Object.assign(new Error('El tipo es B seguido de dos dígitos'), { codigo: 400 });
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < a) {
    throw Object.assign(new Error('El rango va de un número menor a uno mayor'), { codigo: 400 });
  }
  if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) {
    throw Object.assign(new Error('El vencimiento va como AAAA-MM-DD'), { codigo: 400 });
  }

  /* Auditoría 2026-10 (FISCAL-6): solo hay un rango activo por tipo, así
     que cargar el que sustituye al que vence el 2026-11-30 SIN marcar «la
     usa el sitio» (una casilla desmarcada, o la línea de comandos sin
     --usa-sitio) desactivaba la B01 que funcionaba y todas las empresas
     pasaban a recibir recibo, sin aviso. Si el sitio ya emite ese tipo,
     el rango nuevo tiene que llevar la marca; para pasarlo a «solo
     contabilidad» a propósito, se desactiva antes el actual. */
  if (activa && !usaSitio
    && d.prepare('SELECT 1 FROM secuencias_ncf WHERE tipo = ? AND activa = 1 AND usa_sitio = 1').get(t)) {
    throw Object.assign(new Error(`El sitio emite ${t} desde la secuencia activa: marque «la usa el sitio» `
      + 'en el rango nuevo, o desactive antes la actual si de verdad pasa a ser solo de contabilidad.'), { codigo: 400 });
  }

  const yaEsta = d.prepare('SELECT * FROM secuencias_ncf WHERE tipo = ? AND desde = ?').get(t, a);
  if (yaEsta) {
    /* Auditoría 2026-10 (E2E-NEGOCIO-2): recargar desde la consola sin
       escribir la fecha le borraba el vencimiento, y con él la guarda de
       tomarNcf contra emitir fuera de plazo: sin fecha nueva se conserva
       la que tenía. Y reactivar un rango viejo lo dejaba activo junto al
       nuevo; como en la carga de uno nuevo, el resto se desactiva. */
    if (activa) d.prepare('UPDATE secuencias_ncf SET activa = 0 WHERE tipo = ? AND activa = 1 AND id <> ?').run(t, yaEsta.id);
    d.prepare(`UPDATE secuencias_ncf SET vence = ?, activa = ?, usa_sitio = ?, nombre = ?
                WHERE id = ?`)
      .run(vence || yaEsta.vence, activa ? 1 : 0, usaSitio ? 1 : 0, nombre || yaEsta.nombre, yaEsta.id);
    return { ...d.prepare('SELECT * FROM secuencias_ncf WHERE id = ?').get(yaEsta.id), nueva: false };
  }

  /* Dos rangos activos del mismo tipo harían que `tomarNcf` eligiera
     uno cualquiera. El anterior se desactiva al cargar el nuevo. */
  if (activa) d.prepare('UPDATE secuencias_ncf SET activa = 0 WHERE tipo = ? AND activa = 1').run(t);

  const idSec = id();
  d.prepare(`INSERT INTO secuencias_ncf
     (id, tipo, nombre, prefijo, desde, hasta, siguiente, vence, activa, usa_sitio, creada)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(idSec, t, nombre || t, t, a, b, a, vence, activa ? 1 : 0, usaSitio ? 1 : 0, ahora());

  return { ...d.prepare('SELECT * FROM secuencias_ncf WHERE id = ?').get(idSec), nueva: true };
}

/* El siguiente número interno, correlativo y sin huecos.
 *
 * Se cuenta sobre la propia tabla y no con un contador aparte: un
 * contador puede desincronizarse de las filas que dice contar, y
 * entonces hay que decidir cuál de los dos tiene razón. Aquí la
 * respuesta siempre es la tabla.
 *
 * Por año, que es como se archivan: MM-2026-000001 vuelve a empezar en
 * MM-2027-000001. */
function siguienteNumero(fecha) {
  const anio = String(fecha || ahora()).slice(0, 4);
  const ultimo = abrir().prepare(`
    SELECT numero FROM facturas WHERE numero LIKE ?
     ORDER BY numero DESC LIMIT 1`).get(`MM-${anio}-%`);

  const n = ultimo ? Number(String(ultimo.numero).split('-')[2]) + 1 : 1;
  return `MM-${anio}-${String(n).padStart(6, '0')}`;
}

/* Guarda un comprobante. El número y el NCF se toman aquí dentro, en la
   misma transacción que la inserción: pedirlos fuera y luego insertar
   deja una ventana en la que otro pago se cuela y toma el mismo. */
function crearFactura(datos) {
  const d = abrir();
  const hecho = d.prepare(`
    INSERT INTO facturas
      (id, pago_id, organizacion_id, numero, tipo, ncf, ncf_vencimiento, ncf_modificado,
       razon_social, rnc, direccion, telefono, correo,
       concepto, subtotal, descuento, itbis_tasa, itbis, total, moneda,
       condicion_pago, metodo_pago, referencia_pago, periodo_servicio, notas,
       fecha, ruta_pdf, anula_a, creada, dibujo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const idFactura = id();
  const fecha = datos.fecha || ahora();

  /* El número se calcula y se inserta dentro de la misma transacción.
     Si dos pagos coinciden, el segundo choca con el UNIQUE de `numero`
     —no se pierde ni se duplica— y se reintenta con el siguiente. */
  for (let intento = 0; intento < 5; intento++) {
    const numero = siguienteNumero(fecha);
    try {
      hecho.run(
        idFactura, datos.pagoId || null, datos.organizacionId || null, numero,
        datos.tipo, datos.ncf || null, datos.ncfVencimiento || null, datos.ncfModificado || null,
        datos.razonSocial || null, datos.rnc || null, datos.direccion || null,
        datos.telefono || null, datos.correo || null,
        datos.concepto || null,
        Math.round(datos.subtotal), Math.round(datos.descuento || 0),
        datos.itbisTasa != null ? Number(datos.itbisTasa) : 0.18,
        Math.round(datos.itbis), Math.round(datos.total),
        datos.moneda || 'DOP',
        datos.condicionPago || null, datos.metodoPago || null,
        datos.referenciaPago || null, datos.periodoServicio || null, datos.notas || null,
        fecha, datos.rutaPdf || null, datos.anulaA || null, ahora(),
        datos.dibujo ? JSON.stringify(datos.dibujo) : null,
      );
      return { id: idFactura, numero };
    } catch (e) {
      if (!/UNIQUE/i.test(e.message) || !/numero/i.test(e.message)) throw e;
    }
  }
  throw new Error('no se pudo asignar un número de comprobante');
}

/* #65 (#146). Ejecuta `fn` dentro de BEGIN IMMEDIATE … COMMIT.
 *
 * IMMEDIATE y no un BEGIN a secas: el BEGIN diferido no reserva nada
 * hasta la primera escritura, así que dos procesos podían leer los dos
 * «este pago no tiene factura» y solo chocar después, cuando ya habían
 * decidido emitir. Con IMMEDIATE el segundo espera en la entrada
 * (`busy_timeout` de `abrir()`) y, al pasar, ya ve lo que hizo el
 * primero.
 *
 * Si `fn` lanza, ROLLBACK y se relanza: un NCF tomado dentro vuelve a la
 * secuencia y no queda hueco que justificar ante la DGII.
 *
 * NO se anida: si la conexión ya está en una transacción, lanza. La
 * emisión del comprobante va fuera de `envolver`/`enNombreDe` a
 * propósito (comentario de `confirmarPago` en `tools/pagos.js`), y un
 * BEGIN dentro de otra transacción fallaría igual, pero con un mensaje
 * de SQLite que no dice quién la abrió. `fn` tiene que ser síncrona:
 * lo que no es base de datos (el PDF, el correo) va después del COMMIT. */
function enTransaccionInmediata(fn) {
  const d = abrir();
  if (d.isTransaction) {
    throw new Error('enTransaccionInmediata: ya hay una transacción abierta en esta conexión; '
      + 'la emisión del comprobante va fuera de cualquier otra transacción');
  }
  d.exec('BEGIN IMMEDIATE');
  let resultado;
  try {
    resultado = fn();
    if (resultado && typeof resultado.then === 'function') {
      resultado.then(() => {}, () => {});
      throw new Error('enTransaccionInmediata: la función tiene que ser síncrona');
    }
  } catch (e) {
    if (d.isTransaction) d.exec('ROLLBACK');
    throw e;
  }
  d.exec('COMMIT');
  return resultado;
}

/* El pago por su referencia.
 *
 * Se busca así y no como «el último pago de esta organización»: son
 * equivalentes hoy, con un solo proceso y la llamada inmediatamente
 * después, pero «el último» deja de ser cierto en cuanto haya dos
 * peticiones a la vez, y el error sería emitirle a un cliente el
 * comprobante del pago de otro. La referencia es única por cobro. */
const pagoPorReferencia = (ref) => abrir().prepare(
  'SELECT * FROM pagos WHERE referencia = ? ORDER BY creado DESC LIMIT 1').get(ref);

const pagoPorId = (idPago) => abrir().prepare('SELECT * FROM pagos WHERE id = ?').get(idPago);

/* Quién recibe el comprobante de una organización: su propietario. */
const propietarioDe = (idOrg) => abrir().prepare(`
  SELECT u.id, u.correo, u.nombre
    FROM miembros m JOIN usuarios u ON u.id = m.usuario_id
   WHERE m.organizacion_id = ? AND m.rol = 'propietario'
   ORDER BY m.creado LIMIT 1`).get(idOrg);

/* Un pago devuelto. No se borra: cambia de estado, y la nota de crédito
   queda enlazada al comprobante original. */
const marcarPagoDevuelto = (idPago) => abrir().prepare(
  "UPDATE pagos SET estado = 'devuelto', actualizado = ? WHERE id = ?").run(ahora(), idPago);

const facturaPorId = (idFactura) => abrir().prepare('SELECT * FROM facturas WHERE id = ?').get(idFactura);
const facturaDePago = (idPago) => abrir().prepare(
  "SELECT * FROM facturas WHERE pago_id = ? AND tipo <> 'nota_credito'").get(idPago);

const facturasDe = (idOrg) => abrir().prepare(
  'SELECT * FROM facturas WHERE organizacion_id = ? ORDER BY fecha DESC').all(idOrg);

const comprobantesDelPeriodo = (desde, hasta) => abrir().prepare(`
  SELECT * FROM facturas
   WHERE fecha >= ? AND fecha < ?
   ORDER BY fecha, numero`).all(desde, hasta);

const sumaDelPeriodo = (desde, hasta) => abrir().prepare(`
  SELECT tipo, moneda, COUNT(*) AS cantidad,
         SUM(subtotal) AS subtotal, SUM(itbis) AS itbis, SUM(total) AS total
    FROM facturas
   WHERE fecha >= ? AND fecha < ?
   GROUP BY tipo, moneda
   ORDER BY tipo, moneda`).all(desde, hasta);

function fechasIrregulares(meses) {
  if (!Array.isArray(meses) || meses.length === 0) return [];
  const unicos = [...new Set(meses.map((mes) => String(mes)))];
  const filas = abrir().prepare(`
    SELECT * FROM facturas
     WHERE substr(fecha, 1, 7) IN (${unicos.map(() => '?').join(', ')})
     ORDER BY fecha, numero`).all(...unicos);
  const isoCompleto = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
  return filas.filter((fila) => !isoCompleto.test(fila.fecha));
}

/* Para administración: por mes y, si se pide, por estado de envío. */
/* Todas las rutas de imagen y video que alguien está usando.
 *
 * Sirve para saber qué archivos del disco ya no hace falta guardar.
 * Va en una sola función y no repartida por ahí para que añadir un
 * sitio nuevo donde se guarde una imagen —el logotipo de un dealer, su
 * banner— sea acordarse de UNA línea, y no descubrir seis meses
 * después que la recogida de basura borró los logotipos de todos.
 *
 * Ante la duda se devuelve de más: borrar un archivo en uso es un
 * agujero en una ficha publicada; conservar uno de sobra son unos kB. */
function rutasEnUso() {
  const d = abrir();
  const rutas = new Set();
  const meter = (filas, ...campos) => filas.forEach((f) => campos.forEach((c) => {
    if (f[c]) rutas.add(String(f[c]));
  }));

  meter(d.prepare('SELECT url, miniatura FROM anuncio_fotos').all(), 'url', 'miniatura');
  meter(d.prepare('SELECT url, poster FROM anuncio_videos').all(), 'url', 'poster');
  meter(d.prepare('SELECT url FROM flota_fotos').all(), 'url');
  // La foto suelta de la flota, anterior a flota_fotos: sigue siendo el
  // respaldo cuando un equipo no tiene galería (ver fotosDeFlota).
  meter(d.prepare('SELECT foto FROM flota').all(), 'foto');
  meter(d.prepare("SELECT valor FROM ajustes WHERE clave LIKE '%imagen%'").all(), 'valor');
  meter(d.prepare('SELECT imagen FROM publicidad').all(), 'imagen');

  /* La página propia del dealer. Faltaban aquí, y la tarea diaria de
     huérfanos (`recogerHuerfanos` en tareas.js) borra todo lo que no
     esté en este conjunto tras 48 horas: el logotipo, la portada y la
     galería que un dealer subía desaparecían solos dos días después. */
  meter(d.prepare('SELECT logo, banner FROM organizaciones').all(), 'logo', 'banner');
  meter(d.prepare('SELECT url FROM organizacion_galeria').all(), 'url');

  return rutas;
}

/* Los datos fiscales con los que esta organización facturó la última
 * vez, para reutilizarlos en el cobro siguiente.
 *
 * Quien compró con RNC espera que la ampliación de esa misma membresía
 * salga a su mismo nombre, no como consumidor final. Se toma del último
 * comprobante con RNC y no de la organización porque el domicilio
 * fiscal solo existe ahí: `organizaciones` no lo guarda. */
function ultimosDatosFiscales(idOrg) {
  if (!idOrg) return null;
  const f = abrir().prepare(`
    SELECT razon_social, rnc, direccion, telefono, correo
      FROM facturas
     WHERE organizacion_id = ? AND rnc IS NOT NULL AND anulado_por IS NULL
     ORDER BY fecha DESC LIMIT 1`).get(idOrg);
  if (!f) return null;
  return {
    razonSocial: f.razon_social,
    rnc: f.rnc,
    direccion: f.direccion,
    telefono: f.telefono,
    correo: f.correo,
  };
}

/* sustituir por lote.validarMes cuando exista el módulo del lote mensual. */
function validarMes(mes) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(mes || ''));
  if (!m) return null;
  const anio = Number(m[1]);
  const numero = Number(m[2]);
  const siguiente = numero === 12
    ? `${String(anio + 1).padStart(4, '0')}-01`
    : `${m[1]}-${String(numero + 1).padStart(2, '0')}`;
  return {
    mes: m[0],
    desde: `${m[0]}-01T04:00:00.000Z`,
    hasta: `${siguiente}-01T04:00:00.000Z`,
  };
}

function facturas({ mes, pendientes = false, limite = 500 } = {}) {
  const donde = [];
  const args = [];
  const periodo = validarMes(mes);
  if (periodo) {
    donde.push('f.fecha >= ? AND f.fecha < ?');
    args.push(periodo.desde, periodo.hasta);
  }
  if (pendientes) donde.push('(f.enviada_cliente IS NULL OR f.enviada_interna IS NULL)');

  args.push(limite);
  return abrir().prepare(`
    SELECT f.*, o.nombre AS empresa, u.correo AS correo_cliente
      FROM facturas f
      LEFT JOIN organizaciones o ON o.id = f.organizacion_id
      LEFT JOIN miembros m ON m.organizacion_id = o.id AND m.rol = 'propietario'
      LEFT JOIN usuarios u ON u.id = m.usuario_id
     ${donde.length ? `WHERE ${donde.join(' AND ')}` : ''}
     ORDER BY f.fecha DESC
     LIMIT ?`).all(...args);
}

const marcarEnviada = (idFactura, cual) => abrir().prepare(
  `UPDATE facturas SET ${cual === 'interna' ? 'enviada_interna' : 'enviada_cliente'} = ? WHERE id = ?`)
  .run(ahora(), idFactura);

const sumarIntentoEnvio = (idFactura) => abrir().prepare(
  'UPDATE facturas SET intentos_envio = intentos_envio + 1 WHERE id = ?').run(idFactura);

const anotarPdf = (idFactura, ruta) => abrir().prepare(
  'UPDATE facturas SET ruta_pdf = ? WHERE id = ?').run(ruta, idFactura);

const marcarAnulada = (idFactura, idNota) => abrir().prepare(
  'UPDATE facturas SET anulado_por = ? WHERE id = ?').run(idNota, idFactura);

/* ── Búsquedas guardadas y alertas (fase 16, paso 2) ─────────
   Aquí solo se guarda y se consulta. Qué anuncio encaja con qué búsqueda
   lo decide `tools/alertas.js` (#96), con el mismo criterio que el
   catálogo; el correo y la tarea diaria van en sus módulos de siempre. */

const TOPE_BUSQUEDAS = 20;

/* El enlace de baja del correo: el id y su firma. Se recalcula cada vez
   (no se guarda), y comprobarlo es volver a firmar y comparar en tiempo
   constante. */
const firmaBaja = (idBusqueda) =>
  crypto.createHmac('sha256', SECRETO).update(`baja-busqueda|${idBusqueda}`).digest('base64url');
const testigoBajaBusqueda = (idBusqueda) => `${idBusqueda}.${firmaBaja(idBusqueda)}`;

const busquedaPublica = (f) => ({
  id: f.id, filtros: JSON.parse(f.filtros), resumen: f.resumen, activa: !!f.activa, creada: f.creada,
});

/* `filtros` debe venir ya de `alertas.normalizarBusqueda`: aquí no se
   valida su contenido, solo que sea un objeto. La misma búsqueda guardada
   dos veces devuelve la que ya estaba (reactivándola), para que pulsar
   dos veces no mande dos correos por cada anuncio. */
function guardarBusqueda({ idUsuario, filtros, resumen }) {
  if (!filtros || typeof filtros !== 'object' || Array.isArray(filtros)) {
    throw new Error('La búsqueda guardada necesita sus filtros.');
  }
  const d = abrir();
  const json = JSON.stringify(Object.fromEntries(Object.entries(filtros).sort(([a], [b]) => a.localeCompare(b))));
  const t = ahora();

  const igual = d.prepare('SELECT id FROM busquedas_guardadas WHERE usuario_id = ? AND filtros = ?').get(idUsuario, json);
  if (igual) {
    d.prepare('UPDATE busquedas_guardadas SET activa = 1, resumen = ? WHERE id = ?').run(resumen, igual.id);
    return { id: igual.id, repetida: true };
  }
  const n = d.prepare('SELECT COUNT(*) AS n FROM busquedas_guardadas WHERE usuario_id = ?').get(idUsuario).n;
  if (n >= TOPE_BUSQUEDAS) return { error: 'tope', tope: TOPE_BUSQUEDAS };

  const idBusqueda = id();
  /* `revisada_hasta` arranca en el momento de guardar: se avisa de lo que
     entre a partir de ahora, no de lo que la persona ya estaba viendo. */
  d.prepare(`INSERT INTO busquedas_guardadas (id, usuario_id, filtros, resumen, activa, creada, revisada_hasta)
             VALUES (?, ?, ?, ?, 1, ?, ?)`).run(idBusqueda, idUsuario, json, resumen, t, t);
  return { id: idBusqueda, repetida: false };
}

const busquedasDe = (idUsuario) => abrir()
  .prepare('SELECT * FROM busquedas_guardadas WHERE usuario_id = ? ORDER BY creada DESC').all(idUsuario)
  .map(busquedaPublica);

const borrarBusqueda = (idBusqueda, idUsuario) => abrir()
  .prepare('DELETE FROM busquedas_guardadas WHERE id = ? AND usuario_id = ?').run(idBusqueda, idUsuario).changes > 0;

/* El enlace del correo: sin sesión, solo con el testigo. Apaga la alerta
   pero no la borra, para que la persona la vea en su cuenta y pueda
   reactivarla. Devuelve la búsqueda o null si el testigo no es de nadie. */
function darDeBajaBusqueda(testigo) {
  if (!testigo || typeof testigo !== 'string' || testigo.length > 200) return null;
  const punto = testigo.lastIndexOf('.');
  if (punto < 1) return null;
  const idBusqueda = testigo.slice(0, punto);
  const dada = Buffer.from(testigo.slice(punto + 1));
  const buena = Buffer.from(firmaBaja(idBusqueda));
  if (dada.length !== buena.length || !crypto.timingSafeEqual(dada, buena)) return null;
  const d = abrir();
  const f = d.prepare('SELECT * FROM busquedas_guardadas WHERE id = ?').get(idBusqueda);
  if (!f) return null;
  d.prepare('UPDATE busquedas_guardadas SET activa = 0 WHERE id = ?').run(f.id);
  return busquedaPublica({ ...f, activa: 0 });
}

/* Para la tarea diaria: las búsquedas activas con el correo y el nombre de
   su dueño. Las cuentas eliminadas no salen aunque quedara alguna fila
   (`eliminarCuenta` ya las borra). */
const busquedasActivas = () => abrir().prepare(`
  SELECT b.id, b.usuario_id, b.filtros, b.resumen, b.revisada_hasta, u.correo, u.nombre
  FROM busquedas_guardadas b JOIN usuarios u ON u.id = b.usuario_id
  WHERE b.activa = 1 AND u.correo NOT LIKE '%@cuentas.invalid'
  ORDER BY b.creada`).all().map((f) => ({ ...f, filtros: JSON.parse(f.filtros) }));

/* Los anuncios activos publicados después de `desde`, con las columnas
   que lee `alertas.coincide`. */
const anunciosPublicadosDesde = (desde) => abrir().prepare(`
  SELECT id, categoria, subcategoria, marca, modelo, descripcion, provincia, condicion, anio,
         precio, moneda, uso_valor, uso_unidad, disponibilidad, permuta, itbis_incluido, estado,
         especificaciones, implementos_lista, publicado
  FROM anuncios WHERE estado = 'activo' AND publicado > ? ORDER BY publicado`).all(desde);

/* true solo la primera vez para ese par: es lo que impide avisar dos
   veces del mismo anuncio a la misma búsqueda. */
const anotarAlertaEnviada = (idBusqueda, idAnuncio) => abrir()
  .prepare('INSERT OR IGNORE INTO alertas_enviadas (busqueda_id, anuncio_id, enviada) VALUES (?, ?, ?)')
  .run(idBusqueda, idAnuncio, ahora()).changes > 0;

const avanzarRevisionBusqueda = (idBusqueda, hasta) => abrir()
  .prepare('UPDATE busquedas_guardadas SET revisada_hasta = ? WHERE id = ? AND revisada_hasta < ?')
  .run(hasta, idBusqueda, hasta).changes > 0;

/* ── Documentos del anuncio (FICHA-01, tanda 5) ─────────────── */

/* Topes pensados para el disco del droplet: 512 MB con el 60 % ocupado
   al planificar la fase 14, y las fotos, la base, los PDF de facturas y
   los respaldos comparten ese disco. Un informe de inspección o un manual
   escaneado caben en 4 MB; cuatro por anuncio cubren informe, manual,
   facturas de mantenimiento y algo más. El total corta antes de llenar
   el disco: una subida que lo pase se rechaza para todos (la API responde
   507), y se sube con MERCA_DOCUMENTOS_TOPE_MB el día que el disco crezca. */
const MB = 1024 * 1024;
const TOPES_DOCUMENTOS = Object.freeze({
  bytesPorArchivo: 4 * MB,
  porAnuncio: 4,
  bytesPorAnuncio: 10 * MB,
  bytesTotal: (Number(process.env.MERCA_DOCUMENTOS_TOPE_MB) > 0
    ? Number(process.env.MERCA_DOCUMENTOS_TOPE_MB) : 100) * MB,
  /* Sin este tope, un solo particular gratis llenaba los 100 MB globales
     con PDF en borradores y nadie más podía adjuntar (SEG-PERMISOS-04). */
  bytesPorOrganizacion: (Number(process.env.MERCA_DOCUMENTOS_TOPE_ORG_MB) > 0
    ? Number(process.env.MERCA_DOCUMENTOS_TOPE_ORG_MB) : 20) * MB,
});
const TIPOS_DOCUMENTO = Object.freeze(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

/* Lo que ve cualquiera: nunca la ruta en disco ni quién lo subió. */
const documentoPublico = (f) => ({ id: f.id, nombre: f.nombre, tipo: f.tipo, bytes: f.bytes, creado: f.creado });

/* El nombre que se enseña, no el del archivo en disco. Sin barras ni
   caracteres de control: acaba en un Content-Disposition. */
function nombreDocumento(nombre) {
  const limpio = String(nombre || '').replace(/[\u0000-\u001f\u007f/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return limpio.slice(0, 120) || 'Documento';
}

const bytesDocumentos = (d, idAnuncio) => idAnuncio
  ? d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM documentos_anuncio WHERE anuncio_id = ?').get(idAnuncio)
  : d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM documentos_anuncio').get();

/* ¿Se puede subir un documento de este tipo y tamaño a este anuncio?
   null si sí; si no, el código del motivo. La API la llama ANTES de
   escribir el archivo en disco, para no escribir algo que luego se
   rechaza; `agregarDocumento` lo vuelve a comprobar al insertar.

   'no-existe' sirve igual para un anuncio ajeno: no se confirma que
   exista. Un anuncio vendido o retirado sigue admitiendo documentos (el
   dueño puede querer completar el historial); un borrador también. */
function motivoSinDocumento({ idAnuncio, idOrg, tipo, bytes }) {
  const d = abrir();
  const suyo = d.prepare('SELECT 1 FROM anuncios WHERE id = ? AND organizacion_id = ?').get(idAnuncio, idOrg);
  if (!suyo) return 'no-existe';
  if (!TIPOS_DOCUMENTO.includes(tipo)) return 'tipo';
  const n = Number(bytes);
  if (!Number.isInteger(n) || n <= 0) return 'vacio';
  if (n > TOPES_DOCUMENTOS.bytesPorArchivo) return 'tope-archivo';
  const delAnuncio = bytesDocumentos(d, idAnuncio);
  if (delAnuncio.n >= TOPES_DOCUMENTOS.porAnuncio) return 'tope-cantidad';
  if (delAnuncio.b + n > TOPES_DOCUMENTOS.bytesPorAnuncio) return 'tope-anuncio';
  const deOrganizacion = d.prepare(`SELECT COALESCE(SUM(x.bytes), 0) AS b
      FROM documentos_anuncio x JOIN anuncios a ON a.id = x.anuncio_id
      WHERE a.organizacion_id = ?`).get(idOrg);
  if (deOrganizacion.b + n > TOPES_DOCUMENTOS.bytesPorOrganizacion) return 'tope-organizacion';
  if (bytesDocumentos(d).b + n > TOPES_DOCUMENTOS.bytesTotal) return 'tope-total';
  return null;
}

/* Anota un documento YA escrito en disco. `ruta` es la relativa a
   MERCA_DOCUMENTOS que devolvió el módulo de almacenamiento, y `tipo` el
   que ese módulo dedujo de los primeros bytes, nunca el que mandó el
   navegador. Devuelve `{ documento }` o `{ error }` con los mismos
   códigos que `motivoSinDocumento`; con error, quien llama borra el
   archivo que acaba de escribir. */
function agregarDocumento({ idAnuncio, idOrg, idUsuario = null, nombre, tipo, bytes, ruta }) {
  const motivo = motivoSinDocumento({ idAnuncio, idOrg, tipo, bytes });
  if (motivo) return { error: motivo };
  const fila = {
    id: id(), anuncio_id: idAnuncio, nombre: nombreDocumento(nombre), tipo,
    bytes: Number(bytes), ruta: String(ruta || ''), subido_por: idUsuario, creado: ahora(),
  };
  abrir().prepare(`INSERT INTO documentos_anuncio (id, anuncio_id, nombre, tipo, bytes, ruta, subido_por, creado)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(fila.id, fila.anuncio_id, fila.nombre, fila.tipo, fila.bytes, fila.ruta, fila.subido_por, fila.creado);
  return { documento: documentoPublico(fila) };
}

/* La lista que pinta la ficha o el formulario de publicar. Mismo criterio
   que `verAnuncio`: un borrador no existe para quien no es su dueño, y
   entonces devuelve null (la API responde 404). `idOrg` es la
   organización de quien mira, o null sin sesión. */
function documentosDe(idAnuncio, idOrg = null) {
  const d = abrir();
  const a = d.prepare('SELECT estado, organizacion_id FROM anuncios WHERE id = ?').get(idAnuncio);
  if (!a) return null;
  if (a.estado !== 'activo' && (!idOrg || a.organizacion_id !== idOrg)) return null;
  return d.prepare('SELECT * FROM documentos_anuncio WHERE anuncio_id = ? ORDER BY creado, id')
    .all(idAnuncio).map(documentoPublico);
}

/* Para descargar: la fila CON la ruta, o null si quien mira no puede
   verlo (mismo criterio que `documentosDe`) o el documento no es de ese
   anuncio. Solo para la ruta de descarga: la ruta no sale nunca en JSON. */
function documentoParaDescargar(idAnuncio, idDocumento, idOrg = null) {
  const d = abrir();
  const f = d.prepare(`SELECT x.*, a.estado, a.organizacion_id FROM documentos_anuncio x
                       JOIN anuncios a ON a.id = x.anuncio_id
                       WHERE x.id = ? AND x.anuncio_id = ?`).get(idDocumento, idAnuncio);
  if (!f) return null;
  if (f.estado !== 'activo' && (!idOrg || f.organizacion_id !== idOrg)) return null;
  return { id: f.id, nombre: f.nombre, tipo: f.tipo, bytes: f.bytes, ruta: f.ruta };
}

/* Solo el dueño. Devuelve la ruta para que quien llama borre el archivo,
   o null si no había nada que borrar (o no es suyo). */
function borrarDocumento(idAnuncio, idDocumento, idOrg) {
  const d = abrir();
  const f = d.prepare(`SELECT x.ruta FROM documentos_anuncio x JOIN anuncios a ON a.id = x.anuncio_id
                       WHERE x.id = ? AND x.anuncio_id = ? AND a.organizacion_id = ?`)
    .get(idDocumento, idAnuncio, idOrg);
  if (!f) return null;
  d.prepare('DELETE FROM documentos_anuncio WHERE id = ?').run(idDocumento);
  return f.ruta;
}

/* Lo que ocupan todos los documentos, para la consola y para la tarea
   que algún día limpie archivos huérfanos. */
const espacioDocumentos = () => {
  const r = bytesDocumentos(abrir());
  return { documentos: r.n, bytes: r.b, tope: TOPES_DOCUMENTOS.bytesTotal };
};

module.exports = {
  anotarOrigen, resumenOrigenes,
  /* FICHA-01: documentos del anuncio. #72: huella de los testigos. */
  TOPES_DOCUMENTOS, TIPOS_DOCUMENTO, motivoSinDocumento, agregarDocumento, documentosDe,
  documentoParaDescargar, borrarDocumento, espacioDocumentos, huellaTestigo,
  /* #73: el despliegue respalda la base si hay migraciones pendientes. */
  NOMBRES_MIGRACIONES,
  guardarBusqueda, busquedasDe, borrarBusqueda, darDeBajaBusqueda, testigoBajaBusqueda, busquedasActivas,
  anunciosPublicadosDesde, anotarAlertaEnviada, avanzarRevisionBusqueda, TOPE_BUSQUEDAS,
  registrarAceptacion, aceptacionesDe, historialAceptaciones, rutasEnUso,
  eliminarCuenta, bloqueoEliminarCuenta,
  anunciosDelSitemap, tomarNcf, ncfDisponible, secuenciasNcf, cargarSecuencia, siguienteNumero, crearFactura, enTransaccionInmediata, facturaPorId, facturaDePago, ultimosDatosFiscales,
  pagoPorReferencia, pagoPorId, propietarioDe, marcarPagoDevuelto,
  clienteProcesador, guardarClienteProcesador, guardarMetodoPago, metodosPagoDe, metodoPagoDe, activarMetodoPago,
  borrarMetodoPago, enlazarMetodoPago, anotarResultadoTarjeta, anotarRespuestaProcesador, anotarEventoPago,
  eventosDePago, huboIntentoDeCobro, intencionAplicable, activarRenovacionConTarjeta, desactivarRenovacion,
  reprogramarRenovacion, suscripcionesPorRenovar, anotarIntentoRenovacion, clienteDeRenovacion,
  anuncioUnicoDeSuscripcion, suscripcionesPorAvisar, anotarAvisoRenovacion, tarjetasPorVencer,
  anotarAvisoVencimiento, pagosCardnetPorReconciliar, descuadresEntre, pagosCardnetAtascados, cobrosSinAplicar, devolverCobroSinAplicar,
  facturasDe, comprobantesDelPeriodo, sumaDelPeriodo, fechasIrregulares,
  facturas, validarMes, marcarEnviada, sumarIntentoEnvio, anotarPdf, marcarAnulada,
  abrir, id, ahora, hoy, sumarDias, sumarMeses, aSlug, huella, purgar,
  cifrarClave, cifrarClaveAsync, claveCorrecta, verificarClave, cambiarClave,
  /* Fase 10.1: cambio de correo, reversión y recuperación de cuenta. */
  cerrarOtrasDe, cambiarCorreo, revertirCambioCorreo, anularClave,
  HORAS_ESPERA_RECUPERACION, crearSolicitudRecuperacion, solicitudRecuperacion,
  solicitudesRecuperacion, expedienteRecuperacion, anularRecuperacionesDe, resolverRecuperacion,
  /* Fase 10.2: celular de la cuenta y códigos por SMS. */
  AREAS_RD, PROPOSITOS_SMS, MINUTOS_SMS, VIAS_CAMBIO_TELEFONO, celularRd, crearCodigoTelefono,
  verificarCodigoTelefono, anularCodigosTelefono, verificarTelefonoCuenta,
  guardarTelefonoSinVerificar, quitarVerificacionTelefono, cambiosTelefonoDe,
  VIAS_CAMBIO_CLAVE, anotarCambioClave, revertirCambioClave,
  usuarioPorCorreo, usuarioPorId, crearCuenta, organizacionDe, sucursalPrincipal,
  abrirSesion, sesion, cerrarSesion, cerrarTodoDe,
  crearCodigo, verificarCodigo, hayCodigoVivo, marcarCorreoVerificado,
  /* Contactos verificados: ningún teléfono sin verificar sale en un anuncio. */
  normalizarNumero, pedirCodigoContacto, confirmarCodigoContacto,
  numerosVerificados, contactosDe, marcarContactoVerificado,
  recordarDispositivo, dispositivoDeConfianza,
  permitir, limpiarIntentos,
  registrarDealer, dealersPublicos, dealerPorSlug,

  /* La página propia del dealer. */
  contarAnunciosPublicados, paginaDe, guardarPagina,
  crearSeccion, editarSeccion, borrarSeccion, ordenarSecciones, seccionesDe,
  anadirAGaleria, quitarDeGaleria, galeriaDe,
  guardarEnlaces, enlacesDe,
  publicarPagina, despublicarPagina, apagarPerfilesSinPlan, marcarVerificada,
  organizacionesAdmin, organizacionPorId,
  /* Revisión del número de serie. */
  seriesParaRevisar, anuncioSerie, anotarRevisionSerie, normalizarSerie,

  /* Tráfico e informes. */
  anotarVisita, trafico, informe,
  solicitudes, solicitudCompleta, resolverSolicitud, contarPendientes, marcarAdmin,
  /* Bitácora: toda escritura de admin sobre otra organización, por una sola puerta. */
  ACCIONES_BITACORA, enNombreDe, bitacora, organizacionesEnBitacora, ultimaAnotacion,
  flotaPublica, flotaCompleta, flotaPorId, crearFlota, actualizarFlota, borrarFlota,
  AJUSTES, ajustes, guardarAjuste, fotosPorCategoria, heroePortada,
  crearSolicitudServicio, solicitudServicio, solicitudesServicio, marcarSolicitudServicio,
  fotosDeFlota, guardarFotosDeFlota,
  publicidadVigente, publicidadCompleta, publicidadPorId,
  crearPublicidad, actualizarPublicidad, borrarPublicidad, sumarImpresiones, sumarClic,
  sucursalesDe, sucursal, crearSucursal, actualizarSucursal, desactivarSucursal, marcarPrincipal,
  planes, planMasContratado, planPorId, suscripcionActiva, suscripcionesDe, suscripcion,
  suscripcionConHueco, comprarCupos, ampliarCupos, membresiaInterna,
  registrarCobro, aprobarPago, rechazarPago, pagosPendientesDe, pagosParaConsola, transferenciasCaducadas,
  publicacionesParaConsola, cobrosParaConsola, renovacionesParaConsola,
  moverAnuncioDeSuscripcion, refrescarAnunciosDe,
  /* Renovación y vencimientos (fase 05.3). */
  vencerSuscripciones, renovarSinCosto, pagoPendienteDeRenovacion, pagoPendienteDeAmpliacion,
  suscripcionesRenovablesDe, suscripcionRenovable, guardarRenovacionAutomatica,
  crearAnuncio, anuncio, anunciosPublicos, buscarAnuncios, estadisticas, anunciosDeOrganizacion,
  cambiarEstadoAnuncio, guardarTrenMotriz, borrarAnuncio, caducarAnuncios,
  anunciosVencidosSinAvisar, marcarAviso, duenoDeAnuncio,
  recordatoriosPendientes, reservarRecordatorio, anotarRecordatorio, tipoRecordatorio, TIPOS_RECORDATORIO,
  anotarEvento, resumenOrganizacion,
  /* Alcance y métricas del vendedor (fase 10). */
  registrarContacto, contactosDeOrganizacion, fotoParaCompartir, copiaDeAnuncio,
  /* Fase 8: moneda y disponibilidad en el catálogo. */
  tasaUsd, DISPONIBILIDADES, guardarDisponibilidad, editarAnuncio, CAMPOS_EDITABLES,
  /* Fase 05.2: el borrador del particular vive en el servidor. */
  ANIO_SIN_DEFINIR, crearBorrador, guardarBorrador, borradorDe, contarBorradores, borradoresAbandonados, pagoPendienteDeAnuncio,
  publicarBorradorSinCosto,
};
