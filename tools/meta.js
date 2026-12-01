/**
 * meta.js — los metadatos que ve quien comparte un enlace.
 *
 * EL PROBLEMA QUE RESUELVE
 *
 * El sitio pinta la ficha de un equipo con JavaScript, y los
 * rastreadores de WhatsApp, Facebook y X NO ejecutan JavaScript: leen
 * el HTML que llega y nada más. Así que todos los anuncios del catálogo
 * compartían la misma tarjeta: el título literal «Equipo», la
 * descripción genérica y el logotipo de la marca. Daba igual que fuera
 * una excavadora de cuatro millones o un camión de seiscientos mil.
 *
 * En un marketplace dominicano ese es EL canal: el anuncio se comparte
 * por WhatsApp, no se encuentra en Google. Una tarjeta que no enseña la
 * máquina ni el precio es un enlace que nadie abre.
 *
 * Como el servidor es propio, se resuelve sin framework ni prerender:
 * se lee el HTML, se sustituyen las etiquetas que ya están ahí por las
 * de este anuncio, y se sirve. El JavaScript sigue pintando la página
 * igual que antes; esto solo cambia lo que ve el rastreador.
 *
 * Las fichas se componen por petición porque dependen de la base. Las
 * páginas fijas también reciben aquí su canonical, pero el servidor
 * conserva el resultado por versión del archivo y calcula su ETag sobre
 * ese HTML compuesto.
 */

const db = require('./db');
const { categoria, nombreMarca, MARCAS } = require('../assets/taxonomia');

const SITIO = (process.env.MERCA_SITIO || 'https://mercamaquinarias.com').replace(/\/+$/, '');

/* La imagen de respaldo, la del paquete de marca. Es la que había antes
   en todas las páginas y sigue siendo lo correcto cuando no hay foto. */
const IMAGEN_MARCA = `${SITIO}/brand_assets/img/og-1200x630.jpg`;

/* Esta lista también alimenta el sitemap. Tener dos listas separadas ya
   hizo que páginas indexables quedaran sin declarar en uno de los dos
   sitios, por eso la ruta, prioridad y frecuencia viven juntas. */
const PAGINAS_FIJAS = [
  ['/', '1.0', 'daily'],
  ['/equipos.html', '0.9', 'daily'],
  ['/categorias.html', '0.7', 'weekly'],
  ['/dealers.html', '0.7', 'weekly'],
  ['/alquiler.html', '0.6', 'monthly'],
  ['/importar.html', '0.6', 'monthly'],
  ['/planes.html', '0.6', 'monthly'],
  ['/contacto.html', '0.4', 'monthly'],
  ['/estafas.html', '0.4', 'monthly'],
  ['/consejos.html', '0.4', 'monthly'],
  ['/legal.html', '0.3', 'yearly'],
];

const RUTAS_FIJAS = new Set(PAGINAS_FIJAS.map(([ruta]) => ruta));

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/* Dentro de <script>, JSON.stringify no impide que `</script>` cierre
   la etiqueta. Estos escapes siguen siendo JSON válido y no crean HTML. */
function jsonEnScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/* Recorta sin partir palabras: una descripción cortada a mitad de
   palabra se lee como un error del sitio. */
function recortar(texto, maximo) {
  const limpio = String(texto || '').replace(/\s+/g, ' ').trim();
  if (limpio.length <= maximo) return limpio;
  const corte = limpio.slice(0, maximo - 1);
  const ultimo = corte.lastIndexOf(' ');
  return `${(ultimo > maximo * 0.6 ? corte.slice(0, ultimo) : corte).trim()}…`;
}

const pesos = (n, moneda) => {
  const simbolo = moneda === 'USD' ? 'US$' : 'RD$';
  return `${simbolo} ${Number(n || 0).toLocaleString('en-US')}`;
};

/* Una foto que un rastreador pueda descargar.
 *
 * Las de demostración son data: URI y las externas están bloqueadas por
 * la política de contenidos, así que solo vale una ruta del propio
 * sitio; en cualquier otro caso, la imagen de marca. Y absoluta: las
 * redes no resuelven rutas relativas. */
function imagenDe(fotos) {
  const primera = (fotos || []).find((f) => typeof f === 'string' && f.startsWith('/fotos/'));
  return primera ? `${SITIO}${primera}` : IMAGEN_MARCA;
}

function delAnuncio(id) {
  const a = db.anuncio(id);
  if (!a || a.estado !== 'activo') return null;

  const nombre = [a.anio, a.marca_nombre || a.marca, a.modelo].filter(Boolean).join(' ');
  const precio = a.modalidad_precio === 'ofertas' && !a.precio
    ? 'Recibe ofertas'
    : pesos(a.precio, a.moneda);

  const donde = [a.municipio, a.provincia_nombre || a.provincia].filter(Boolean).join(', ');

  /* La tarjeta lleva la miniatura, no la foto completa: ver
     `fotoParaCompartir` en db.js. Solo si es una ruta del propio sitio,
     por lo mismo que explica `imagenDe`. Los datos estructurados siguen
     con la completa, que es la que quiere un buscador. */
  const miniatura = db.fotoParaCompartir(id);
  const imagenTarjeta = miniatura && miniatura.startsWith('/fotos/')
    ? `${SITIO}${miniatura}`
    : imagenDe(a.fotos);
  const uso = a.uso_valor ? `${Number(a.uso_valor).toLocaleString('en-US')} ${a.uso_unidad || 'h'}` : null;

  return {
    titulo: `${nombre} · ${precio} · MercaMaquinarias`,
    descripcion: recortar([
      [a.condicion === 'nuevo' ? 'Nuevo' : 'Usado', uso && `${uso} de uso`, donde]
        .filter(Boolean).join(' · '),
      a.descripcion,
    ].filter(Boolean).join('. '), 200),
    imagen: imagenTarjeta,
    url: `${SITIO}/equipo.html?id=${encodeURIComponent(id)}`,
    tipo: 'product',
    /* Datos estructurados, para que el buscador entienda que esto es un
       producto con su precio y no un artículo cualquiera. */
    jsonld: {
      '@context': 'https://schema.org',
      '@type': 'Product',
      url: `${SITIO}/equipo.html?id=${encodeURIComponent(id)}`,
      name: nombre,
      description: recortar(a.descripcion, 400),
      image: imagenDe(a.fotos),
      brand: { '@type': 'Brand', name: a.marca_nombre || a.marca },
      itemCondition: a.condicion === 'nuevo'
        ? 'https://schema.org/NewCondition'
        : 'https://schema.org/UsedCondition',
      ...(a.precio ? {
        offers: {
          '@type': 'Offer',
          price: a.precio,
          priceCurrency: a.moneda || 'DOP',
          availability: a.disponibilidad === 'bajo-pedido'
            ? 'https://schema.org/BackOrder'
            : 'https://schema.org/InStock',
          url: `${SITIO}/equipo.html?id=${encodeURIComponent(id)}`,
        },
      } : {}),
    },
  };
}

function delDealer(slug) {
  const d = db.dealerPorSlug(slug);
  if (!d) return null;

  return {
    titulo: `${d.nombre} · MercaMaquinarias`,
    descripcion: recortar(d.descripcion
      || `Equipos en venta de ${d.nombre} en MercaMaquinarias.`, 200),
    imagen: d.logo ? `${SITIO}${d.logo}` : IMAGEN_MARCA,
    url: `${SITIO}/dealer.html?d=${encodeURIComponent(slug)}`,
    tipo: 'profile',
    jsonld: {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: d.nombre,
      description: recortar(d.descripcion, 400),
      url: `${SITIO}/dealer.html?d=${encodeURIComponent(slug)}`,
      ...(d.web ? { sameAs: [d.web] } : {}),
    },
  };
}

function deCategoria(id) {
  const encontrada = categoria(id);
  if (!encontrada) return null;

  const titulo = `${encontrada.nombre} en venta en República Dominicana | MercaMaquinarias`;
  const descripcion = `Encuentre ${encontrada.nombre.toLowerCase()} en venta en República Dominicana en MercaMaquinarias.`;
  const url = `${SITIO}/equipos.html?categoria=${encodeURIComponent(id)}`;
  return { titulo, descripcion, imagen: IMAGEN_MARCA, url, tipo: 'website' };
}

/* Página por marca (2026-12): `equipos.html?marca=caterpillar` con su
   título y descripción, para que «Caterpillar en venta RD» encuentre el
   catálogo filtrado. Solo marcas del registro: un id inventado no gana
   metadatos propios. */
function deMarca(id) {
  if (!Object.hasOwn(MARCAS, id) || id === 'otra') return null;
  const nombre = nombreMarca(id);
  return {
    titulo: `${nombre} en venta en República Dominicana | MercaMaquinarias`,
    descripcion: `Maquinaria y equipo ${nombre} en venta en República Dominicana: horas de uso, condición, precio y teléfono verificado del vendedor.`,
    imagen: IMAGEN_MARCA,
    url: `${SITIO}/equipos.html?marca=${encodeURIComponent(id)}`,
    tipo: 'website',
  };
}

function dePaginaFija(ruta) {
  const publica = ruta === '/index.html' ? '/' : ruta;
  if (!RUTAS_FIJAS.has(publica)) return null;

  const resultado = { url: `${SITIO}${publica}`, fijo: true };
  if (publica === '/') {
    resultado.jsonld = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          '@id': `${SITIO}/#organizacion`,
          name: 'MercaMaquinarias',
          url: `${SITIO}/`,
          logo: IMAGEN_MARCA,
          email: process.env.MERCA_SOPORTE || 'ayuda@mercamaquinarias.com',
        },
        {
          '@type': 'WebSite',
          '@id': `${SITIO}/#sitio`,
          name: 'MercaMaquinarias',
          url: `${SITIO}/`,
          potentialAction: {
            '@type': 'SearchAction',
            target: `${SITIO}/equipos.html?q={search_term_string}`,
            'query-input': 'required name=search_term_string',
          },
        },
      ],
    };
  }
  return resultado;
}

/* Qué metadatos le tocan a esta ruta, si es que le toca alguno. */
function para(ruta, consulta) {
  try {
    if ([...consulta.keys()].length === 0) return dePaginaFija(ruta);
    if (ruta === '/equipos.html'
      && [...consulta.keys()].length === 1
      && consulta.has('categoria')) return deCategoria(consulta.get('categoria'));
    if (ruta === '/equipos.html'
      && [...consulta.keys()].length === 1
      && consulta.has('marca')) return deMarca(consulta.get('marca'));
    if (ruta === '/equipo.html' && consulta.get('id')) return delAnuncio(consulta.get('id'));
    if (ruta === '/dealer.html' && consulta.get('d')) return delDealer(consulta.get('d'));
  } catch (e) {
    /* Nunca puede tumbar la página: si la base falla, se sirve el HTML
       tal cual y el visitante ni se entera. Lo único que pierde es la
       vista previa al compartir. */
    console.error(`meta: no se pudieron componer los metadatos de ${ruta} · ${e.message}`);
  }
  return null;
}

/* Sustituye en el HTML lo que ya está escrito, sin añadir etiquetas
   nuevas: así la página sigue teniendo exactamente una de cada. */
function aplicar(html, meta) {
  if (!meta) return html;

  const reemplazos = [];
  if (meta.titulo) reemplazos.push(
    [/<title>[\s\S]*?<\/title>/i, `<title>${esc(meta.titulo)}</title>`],
    [/<meta property="og:title" content="[^"]*">/i,
      `<meta property="og:title" content="${esc(meta.titulo)}">`],
  );
  if (meta.descripcion) reemplazos.push(
    [/<meta name="description" content="[^"]*">/i,
      `<meta name="description" content="${esc(meta.descripcion)}">`],
    [/<meta property="og:description" content="[^"]*">/i,
      `<meta property="og:description" content="${esc(meta.descripcion)}">`],
  );
  if (meta.url) reemplazos.push(
    [/<meta property="og:url" content="[^"]*">/i,
      `<meta property="og:url" content="${esc(meta.url)}">`],
  );
  if (meta.imagen) reemplazos.push(
    [/<meta property="og:image" content="[^"]*">/i,
      `<meta property="og:image" content="${esc(meta.imagen)}">`],
  );
  if (meta.tipo) reemplazos.push(
    [/<meta property="og:type" content="[^"]*">/i,
      `<meta property="og:type" content="${esc(meta.tipo)}">`],
  );

  /* Las páginas declaran 1200×630, que es la medida de la imagen de
     marca. Con la foto de un equipo o el logotipo de un dealer esas
     medidas mienten, y un rastreador que se las crea recorta o deforma
     la tarjeta. Sin ellas, la descarga y la mide. */
  if (meta.imagen !== IMAGEN_MARCA) {
    reemplazos.push(
      [/<meta property="og:image:width" content="[^"]*">\s*/i, ''],
      [/<meta property="og:image:height" content="[^"]*">\s*/i, ''],
    );
  }

  let salida = html;
  for (const [patron, con] of reemplazos) salida = salida.replace(patron, con);

  /* aplicar() también se usa sobre HTML ya compuesto en pruebas y
     herramientas. Retirar los insertados antes impide acumular etiquetas
     aunque por error se componga la misma página dos veces. */
  salida = salida
    .replace(/<link rel="canonical" href="[^"]*">\s*/gi, '')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\s*/gi, '');

  /* El canonical y los datos estructurados se insertan antes de cerrar
     la cabecera, porque no existen en el archivo. */
  const extra = [
    meta.url ? `<link rel="canonical" href="${esc(meta.url)}">` : null,
    meta.jsonld
      ? `<script type="application/ld+json">${jsonEnScript(meta.jsonld)}</script>`
      : null,
  ].filter(Boolean).join('\n');

  return salida.replace('</head>', `${extra}\n</head>`);
}

/* El mapa del sitio, compuesto en el momento.
 *
 * Se genera y no se guarda como archivo porque cambia cada vez que
 * alguien publica o le vence un anuncio: un sitemap.xml estático
 * envejece en horas y acaba mandando al buscador a fichas que ya no
 * existen, que es peor que no tener sitemap.
 *
 * Solo entra lo que un visitante puede ver: anuncios activos y perfiles
 * de dealer publicados. Nada con sesión. */
function sitemap() {
  const urls = PAGINAS_FIJAS.map(([ruta, prioridad, frecuencia]) => ({
    loc: `${SITIO}${ruta}`, prioridad, frecuencia, fecha: null,
  }));

  try {
    /* Una sola consulta ligera (auditoría 2026-10): recorrer el catálogo
       de 60 en 60 tardaba 2 s con 5.000 anuncios. */
    db.anunciosDelSitemap().forEach((a) => urls.push({
      loc: `${SITIO}/equipo.html?id=${encodeURIComponent(a.id)}`,
      prioridad: '0.8',
      frecuencia: 'weekly',
      fecha: a.actualizado || a.publicado || null,
    }));

    /* Una página por marca y por categoría con inventario hoy: las que
       no tienen equipos llevarían a una lista vacía. */
    const cifras = db.estadisticas();
    (cifras.marcas || []).filter((m) => Object.hasOwn(MARCAS, m.marca) && m.marca !== 'otra')
      .forEach((m) => urls.push({
        loc: `${SITIO}/equipos.html?marca=${encodeURIComponent(m.marca)}`,
        prioridad: '0.7', frecuencia: 'daily', fecha: null,
      }));
    (cifras.categorias || []).filter((c) => categoria(c.categoria))
      .forEach((c) => urls.push({
        loc: `${SITIO}/equipos.html?categoria=${encodeURIComponent(c.categoria)}`,
        prioridad: '0.7', frecuencia: 'daily', fecha: null,
      }));

    (db.dealersPublicos() || []).forEach((d) => urls.push({
      loc: `${SITIO}/dealer.html?d=${encodeURIComponent(d.slug)}`,
      prioridad: '0.6',
      frecuencia: 'weekly',
      fecha: null,
    }));
  } catch (e) {
    /* Si la base falla, sale el mapa con las páginas fijas en vez de un
       error: medio sitemap vale más que ninguno. */
    console.error(`meta: el sitemap sale sin fichas · ${e.message}`);
  }

  const cuerpo = urls.map((u) => [
    '  <url>',
    `    <loc>${esc(u.loc)}</loc>`,
    u.fecha ? `    <lastmod>${String(u.fecha).slice(0, 10)}</lastmod>` : null,
    `    <changefreq>${u.frecuencia}</changefreq>`,
    `    <priority>${u.prioridad}</priority>`,
    '  </url>',
  ].filter(Boolean).join('\n')).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${cuerpo}
</urlset>
`;
}

module.exports = { para, aplicar, sitemap, SITIO, IMAGEN_MARCA, recortar };
