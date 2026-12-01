# SuperCarros vs. MercaMaquinarias (2026-12-01)

Recorrido completo de supercarros.com el 2026-12-01 con un navegador automático: portada, búsqueda,
listado de vehículos pesados, ficha, dealers, directorio, SuperCarrosTV, Fináncialo, consejos, contacto,
política de devoluciones, planes de «Vende» y el formulario de publicar paso a paso con datos de prueba
(Tus datos → Vehículo → Fotos → **Confirmar**; ahí se paró, sin enviar ni pagar).

## Qué es SuperCarros

- Portal de Cibermercado, S.R.L. desde 2001. Dice tener 66,000 visitas/día y ~290,000 búsquedas diarias.
- **Compite directamente con nosotros en maquinaria:** su formulario tiene la categoría «Vehículos
  Pesados» con Pala mecánica, Retroexcavadora, Excavadora, Bulldozer, Rodillo, Montacargas, Grúa, Volteo,
  Low Boy, etc., y su listado de pesados muestra «1,000+» anuncios (casi todos camiones; 18 Caterpillar).
- Precios particulares (30 días, 12 fotos): **Normal RD$2,100 · Destacado RD$3,250** (borde de color y
  prioridad 7 días) **· Premium RD$7,000** (portada 7 días). Dealers: formulario de contacto y un ejecutivo
  de ventas los llama; no hay autoservicio.
- Pago: en línea con tarjeta al final del asistente; envían el comprobante de la transacción por correo.
  Sin reembolso una vez publicado; cancelación hasta 72 h laborables por teléfono/correo.

## Cómo estructura el formulario de publicar

1. **Tus datos** (todo visible en la ficha): nombre, apellido, dirección, número, referencia, teléfono,
   celular, WhatsApp, «¿cómo supo de nosotros?», provincia, correo ×2. Sin cuenta ni contraseña.
2. **Vehículo**: marca y modelo con autocompletar (que fija la categoría sola), categoría, año, moneda +
   precio, condición (Nuevo/Usado/**Siniestro**), uso con unidad (**Millas/Kms/Horas**), color exterior e
   interior, puertas, pasajeros, carga (Lb/Kg), combustible, motor/CC, tipo de motor, cilindros, tracción,
   transmisión, descripción libre y ~100 casillas de accesorios (casi todas de carro: Apple CarPlay,
   sunroof, bolsas de aire…).
3. **Fotos**: hasta 12 (JPG, PNG, HEIC, WebP… máx. 10 MB, se ajustan a 1024 px).
4. **Confirmar**: resumen de todo.
5. **Pago**.

**Fallo de diseño que les pesa en maquinaria:** para una retroexcavadora **exige puertas, pasajeros y
motor/CC**; no tiene potencia, peso operativo, implementos, número de serie ni documentos.

## Ventajas de MercaMaquinarias sobre SuperCarros

| Tema | MercaMaquinarias | SuperCarros |
|---|---|---|
| Especialización | Taxonomía de maquinaria (17 categorías, subtipos, marcas por tipo), especificaciones por tipo (hp, peso, alcance…) y filtro por ellas | Formulario de carro adaptado; pide puertas a una excavadora |
| Horas de uso | Dato central de la ficha y filtro «menos de N horas» (sin esconder camiones en km) | Campo «uso» genérico |
| Confianza | Teléfonos verificados con código, anunciante verificado, serie cotejada con la placa, página de señales de estafa, reportar anuncio | Teléfonos y correo del vendedor a la vista sin verificar |
| Implementos y documentos | Lista de implementos, PDF de inspección/mantenimiento en la ficha | No existen |
| Dealers | Autoservicio: capacidad de publicaciones, panel, página propia, métricas (vistas, clics a teléfono/WhatsApp) | Contacto con un ejecutivo; sin métricas visibles |
| Alertas | Búsquedas guardadas con aviso por correo, guardados sin cuenta | Solo «Guardar» |
| Condiciones dominicanas | Filtros de permuta, ITBIS incluido, «ya en el país / bajo pedido», precios US$ comparados en RD$ con la tasa | No |
| Servicios propios | Alquiler con operador e importación | No |
| Diseño | Un solo sitio adaptable, modo oscuro, accesible, rápido | Diseño de 2010, versión móvil aparte (m.supercarros.com), mucha publicidad vacía |
| Video | Hasta 30 s, reducido a 720p | Canal «TV» aparte |
| Precio | Estándar RD$2,188 · Destacado RD$3,889 · Premium RD$6,685 (ITBIS incl.) con 60 días más baratos | RD$2,100 / 3,250 / 7,000 |

## Ventajas de SuperCarros sobre MercaMaquinarias

| Tema | Qué hacen | Qué hicimos |
|---|---|---|
| **Tráfico y marca** (20+ años) | 1.5 M visitas/mes | No se copia: se compra con la campaña (`PLAN-PUBLICIDAD.md`) |
| **Buscar por código** | «Anuncio #1560938» en la ficha y buscador por código | **Hecho:** la ficha dice «Anuncio #XXXXXXXX» y escribirlo en el buscador lleva directo |
| **Filtro de vendedor** | Dealers / Particulares | **Hecho** |
| **Solo con video** | Casilla en el listado | **Hecho** |
| **Marcas con conteo** | «Caterpillar (18)» | **Hecho**, y de paso se arregló un fallo: el selector mostraba el id interno («john_deere») |
| **Consejos para vender y para fotos** | Dos páginas | **Hecho:** `consejos.html`, escrita para maquinaria (horómetro, tren de rodaje, placa de serie), enlazada desde el pie, publicar y el asistente |
| Calculadora de cuota / Fináncialo | Comparar bancos y solicitar | **No:** el financiamiento está apagado a propósito (`assets/servicios.js`). Se enciende cuando haya acuerdos con financieras |
| Publicar sin cuenta | Solo correo | **No:** la cuenta es la base de la verificación de teléfonos y del panel; quitarla abre la puerta a anuncios falsos |
| Teléfono de la empresa y oficina | Visible | **No:** regla del negocio, soporte solo por correo y asistente |
| Directorio de talleres, repuestos, aseguradoras | Varias secciones | Ya tenemos dealers y talleres; ampliar cuando haya empresas reales que listar |
| Condición «Siniestro/accidentado» | Opción propia | Tenemos «Para reparar», que cubre el caso en maquinaria |
| Política de devoluciones | Página propia | Está en `legal.html` |

## Conclusión

En producto, MercaMaquinarias ya es superior para maquinaria. Lo único decisivo que tiene SuperCarros es
**tráfico**. La ventaja se convierte en ventas cuando: (1) el sitio pueda cobrar (hoy no puede, ver
`PENDIENTES-VICTOR.md`), (2) haya inventario real (hoy hay 1 anuncio en vivo) y (3) la campaña traiga
vendedores primero y compradores después.
