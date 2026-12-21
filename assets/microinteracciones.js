/* microinteracciones.js — los pequeños movimientos que dicen «esto
   respondió» sin que nadie tenga que pensarlo.

   Victor las pidió el 2026-12-21 a partir de un reel con diez
   transiciones (las ocho primeras; las dos últimas quedaron fuera):

     1. Interruptor que se estira al deslizarse (CSS: `.interruptor`).
     2. Mantener pulsado para confirmar un borrado (`data-mantener`).
     3. Botón magnético: la llamada principal sigue un poco al puntero.
     4. Píldora que se desliza entre pestañas, primero el borde de delante.
     5. Esqueleto que da paso al contenido sin corte (en app.js y CSS).
     6. El botón se convierte en la barra de progreso y vuelve.
     7. El menú crece desde el botón que lo abrió, no desde la nada.
     8. Buscador de la cabecera que se desenrolla desde su icono.

   Todo es una capa encima de lo que ya funcionaba: si este archivo no
   carga, el sitio hace exactamente lo mismo, solo que sin moverse.
   La única excepción es el borrado con «mantener», y por eso quien lo
   usa mira `window.MANTENER` y, si no está, vuelve al `confirm()` de
   antes.

   Con movimiento reducido, las transiciones de CSS ya quedan en
   .01ms por la regla global de styles.css. Lo que se mueve desde aquí
   (el imán) lo comprueba por su cuenta. El «mantener» NO se apaga con
   movimiento reducido: su relleno no es adorno sino la cuenta atrás
   de la confirmación, y sin él no se sabría cuánto falta. */
(function () {
  'use strict';

  var reducido = window.matchMedia('(prefers-reduced-motion: reduce)');
  var punteroFino = window.matchMedia('(hover: hover) and (pointer: fine)');

  /* ── 1. Interruptor ────────────────────────────────────────
     El estiramiento es una animación de CSS que solo debe correr
     cuando la persona lo toca: si estuviera puesta desde el principio,
     todos los interruptores darían el salto al cargar la página. */
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t && t.matches && t.matches('input[role="switch"]')) t.classList.add('interruptor--tocado');
  });

  /* ── 2. Mantener pulsado para confirmar ────────────────────
     Sustituye al `confirm()` en borrados que no se deshacen. Soltar
     antes de tiempo vacía la barra al doble de velocidad. Funciona con
     el ratón, el dedo y el teclado (Espacio o Intro mantenidos). Al
     completarse lanza el evento `mantenido` en el botón. */
  var DURACION_MANTENER = 1000;
  window.MANTENER = true;

  function mantener(boton) {
    if (boton._mantener) return boton._mantener;
    var avance = 0;
    var llenando = false;
    var ultimo = 0;
    var cuadro = 0;
    var inicio = 0;

    function pintar() { boton.style.setProperty('--mantener', avance.toFixed(3)); }

    function paso(ahora) {
      var dt = ultimo ? ahora - ultimo : 16;
      ultimo = ahora;
      avance += (llenando ? 1 : -2) * dt / DURACION_MANTENER;
      if (avance >= 1) {
        avance = 1; pintar();
        llenando = false; ultimo = 0; cuadro = 0;
        boton.classList.remove('is-manteniendo');
        boton.dispatchEvent(new CustomEvent('mantenido', { bubbles: true }));
        // Se deja la barra llena un instante y se vacía sola: si el
        // borrado falla y el botón sigue ahí, no se queda en rojo.
        setTimeout(function () { avance = 0; pintar(); }, 400);
        return;
      }
      if (avance <= 0) { avance = 0; pintar(); ultimo = 0; cuadro = 0; return; }
      pintar();
      cuadro = requestAnimationFrame(paso);
    }

    function empezar() {
      if (boton.disabled || llenando) return;
      llenando = true;
      inicio = Date.now();
      boton.classList.add('is-manteniendo');
      if (!cuadro) cuadro = requestAnimationFrame(paso);
    }
    function soltar() {
      if (!llenando) return;
      llenando = false;
      boton.classList.remove('is-manteniendo');
      // Un toque corto no es un intento fallido: es alguien que no sabe
      // que hay que mantener. Se le dice.
      if (Date.now() - inicio < 300) boton.dispatchEvent(new CustomEvent('mantener-corto', { bubbles: true }));
      if (!cuadro) cuadro = requestAnimationFrame(paso);
    }

    boton._mantener = { empezar: empezar, soltar: soltar };
    return boton._mantener;
  }

  document.addEventListener('pointerdown', function (ev) {
    var b = ev.target.closest && ev.target.closest('[data-mantener]');
    if (!b || ev.button !== 0) return;
    // El dedo en un móvil abriría el menú de «copiar» o haría scroll.
    if (b.setPointerCapture) { try { b.setPointerCapture(ev.pointerId); } catch (e) { /* da igual */ } }
    mantener(b).empezar();
  });
  ['pointerup', 'pointercancel'].forEach(function (tipo) {
    document.addEventListener(tipo, function (ev) {
      var b = ev.target.closest && ev.target.closest('[data-mantener]');
      if (b && b._mantener) b._mantener.soltar();
    });
  });
  document.addEventListener('keydown', function (ev) {
    if ((ev.key !== ' ' && ev.key !== 'Enter') || ev.repeat) return;
    var b = ev.target.closest && ev.target.closest('[data-mantener]');
    if (!b) return;
    ev.preventDefault();   // sin esto, Intro haría un clic al instante
    mantener(b).empezar();
  });
  document.addEventListener('keyup', function (ev) {
    if (ev.key !== ' ' && ev.key !== 'Enter') return;
    var b = ev.target.closest && ev.target.closest('[data-mantener]');
    if (b && b._mantener) { ev.preventDefault(); b._mantener.soltar(); }
  });
  document.addEventListener('contextmenu', function (ev) {
    if (ev.target.closest && ev.target.closest('[data-mantener]')) ev.preventDefault();
  });

  /* ── 3. Botón magnético ────────────────────────────────────
     Solo con ratón: en una pantalla táctil no hay puntero que seguir.
     Se mueve con la propiedad `translate`, que no pisa ningún
     `transform` que el botón ya tenga. */
  var IMAN = '.cab__nav-cta, .heroe__buscar .btn, [data-iman]';
  var IMAN_MAX = 6;   // px: más se nota como un botón que huye
  var imanActual = null;

  function soltarIman() {
    if (!imanActual) return;
    imanActual.style.translate = '';
    imanActual.classList.remove('is-iman');
    imanActual = null;
  }

  document.addEventListener('pointermove', function (ev) {
    if (!punteroFino.matches || reducido.matches || ev.pointerType !== 'mouse') return;
    var b = ev.target.closest && ev.target.closest(IMAN);
    if (b !== imanActual) soltarIman();
    if (!b) return;
    // El enlace de publicar vive también en el menú del móvil, en
    // columna y a todo el ancho: ahí moverlo sería raro.
    if (b.offsetWidth > 360) return;
    imanActual = b;
    b.classList.add('is-iman');
    var r = b.getBoundingClientRect();
    var dx = (ev.clientX - (r.left + r.width / 2)) / (r.width / 2);
    var dy = (ev.clientY - (r.top + r.height / 2)) / (r.height / 2);
    b.style.translate = (dx * IMAN_MAX).toFixed(1) + 'px ' + (dy * IMAN_MAX * 0.6).toFixed(1) + 'px';
  });
  document.addEventListener('pointerleave', soltarIman);
  window.addEventListener('blur', soltarIman);

  /* ── 4. Píldora entre pestañas ─────────────────────────────
     Una sola pieza que se desliza en vez de dos fondos que se apagan y
     se encienden. El borde que va delante sale primero y el de atrás lo
     sigue, así que la píldora se estira y se recoge por el camino. Las
     pestañas siguen siendo las de cuenta.js: aquí solo se mira qué
     botón lleva `--activa` y se coloca la píldora debajo. */
  function montarPildora(grupo) {
    if (grupo._pildora) return;
    var pildora = document.createElement('span');
    pildora.className = 'pestanas__pildora';
    pildora.setAttribute('aria-hidden', 'true');
    grupo.insertBefore(pildora, grupo.firstChild);
    grupo.classList.add('pestanas--pildora', 'pestanas--quieta');
    grupo._pildora = pildora;
    var izqAntes = null;

    function colocar() {
      var activa = grupo.querySelector('.pestanas__op--activa');
      if (!activa || !grupo.offsetWidth) return;
      var izq = activa.offsetLeft;
      var der = grupo.clientWidth - izq - activa.offsetWidth;
      if (izqAntes !== null && izq !== izqAntes) {
        grupo.classList.toggle('pestanas--a-la-derecha', izq > izqAntes);
      }
      izqAntes = izq;
      grupo.style.setProperty('--pildora-izq', izq + 'px');
      grupo.style.setProperty('--pildora-der', der + 'px');
    }

    colocar();
    // El primer colocado no se anima: la píldora ya está donde toca.
    requestAnimationFrame(function () { grupo.classList.remove('pestanas--quieta'); });

    new MutationObserver(colocar).observe(grupo, { subtree: true, attributes: true, attributeFilter: ['class'] });
    // cuenta.js esconde las pestañas en «recuperar contraseña»: al
    // volver a verse, o al cambiar el ancho, se recoloca sin animar.
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        grupo.classList.add('pestanas--quieta');
        colocar();
        requestAnimationFrame(function () { grupo.classList.remove('pestanas--quieta'); });
      }).observe(grupo);
    }
  }

  /* ── 6. Del botón a la barra de progreso ───────────────────
     `botonAProgreso(boton)` encoge el botón hasta ser la barra, la
     llena con `avance(0..1)` y con `terminar()` lo devuelve a su forma.
     El `<progress>` de verdad sigue en el DOM para el lector de
     pantalla: esto es lo que se ve, no lo que se anuncia. */
  window.botonAProgreso = function (boton) {
    if (!boton) return null;
    var ancho = boton.getBoundingClientRect().width;
    var destino = Math.min(320, (boton.parentElement || boton).clientWidth || 320);
    boton.style.width = ancho + 'px';
    void boton.offsetWidth;   // fija el ancho de partida antes de cambiarlo
    boton.classList.add('boton-progreso');
    boton.style.setProperty('--avance', '0');
    boton.style.width = destino + 'px';
    var terminado = false;

    return {
      avance: function (p) {
        boton.style.setProperty('--avance', String(Math.max(0, Math.min(1, p))));
      },
      terminar: function () {
        if (terminado) return;
        terminado = true;
        boton.style.setProperty('--avance', '1');
        setTimeout(function () {
          boton.classList.remove('boton-progreso');
          boton.style.width = ancho + 'px';
          setTimeout(function () { boton.style.width = ''; boton.style.removeProperty('--avance'); }, 420);
        }, reducido.matches ? 0 : 220);
      },
    };
  };

  /* ── 7. Menús que crecen desde su botón ────────────────────
     La animación de entrada es de CSS (`@starting-style`); aquí solo se
     le dice desde qué punto crecer: el centro del botón que lo abrió,
     medido respecto al menú. Corre después del manejador que lo abre
     (este escucha en el documento) y antes de que se pinte nada. */
  var MENUS = '.detalle__compartir, .cab__nav';

  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('[aria-controls][aria-expanded]');
    if (!b) return;
    var menu = document.getElementById(b.getAttribute('aria-controls'));
    if (!menu || !menu.matches(MENUS)) return;
    var rb = b.getBoundingClientRect();
    var rm = menu.getBoundingClientRect();
    menu.style.setProperty('--origen-x', Math.round(rb.left + rb.width / 2 - rm.left) + 'px');
    menu.style.setProperty('--origen-y', Math.round(rb.top + rb.height / 2 - rm.top) + 'px');
  });

  /* ── 8. Buscador de la cabecera ────────────────────────────
     Un icono que se desenrolla hacia la izquierda hasta ser el campo,
     tapando los enlaces en vez de empujarlos. Ctrl+K o ⌘K lo abre desde
     cualquier sitio. No se pone donde la página ya tiene su propio
     buscador (la portada y el catálogo): dos campos de búsqueda en la
     misma pantalla compiten entre ellos. Tampoco en el teléfono, que
     ya lleva «Equipos» en la barra de abajo (lo esconde el CSS). */
  var LUPA = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

  function montarBuscador() {
    var cab = document.querySelector('.cab__inner');
    if (!cab || document.querySelector('input[name="q"]') || document.getElementById('cabBuscar')) return;

    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    var form = document.createElement('form');
    form.className = 'cab__buscar';
    form.id = 'cabBuscar';
    form.setAttribute('role', 'search');
    form.action = '/equipos.html';   // absoluta: la 404 puede servirse desde cualquier ruta
    form.method = 'get';
    form.innerHTML =
      '<span class="cab__buscar-caja">' +
        '<button type="button" class="cab__buscar-lupa" aria-expanded="false" aria-controls="cabBuscarCampo" aria-label="Buscar equipos">' + LUPA + '</button>' +
        '<label class="visualmente-oculto" for="cabBuscarCampo">Buscar equipos</label>' +
        '<input id="cabBuscarCampo" class="cab__buscar-campo" type="search" name="q" placeholder="Buscar equipos" autocomplete="off" enterkeyhint="search" tabindex="-1">' +
        '<kbd class="cab__buscar-atajo" aria-hidden="true">' + (mac ? '⌘K' : 'Ctrl K') + '</kbd>' +
      '</span>';

    var tema = document.getElementById('temaToggle');
    var menu = document.getElementById('navToggle');
    cab.insertBefore(form, tema || menu || null);

    var lupa = form.querySelector('.cab__buscar-lupa');
    var campo = form.querySelector('input');

    function abrir() {
      form.classList.add('is-abierto');
      lupa.setAttribute('aria-expanded', 'true');
      campo.tabIndex = 0;
      campo.focus();
    }
    function cerrar() {
      form.classList.remove('is-abierto');
      lupa.setAttribute('aria-expanded', 'false');
      campo.tabIndex = -1;
    }

    lupa.addEventListener('click', function () {
      // Abierto y con algo escrito, la lupa busca; vacío, se pliega.
      if (!form.classList.contains('is-abierto')) abrir();
      else if (campo.value.trim()) form.requestSubmit ? form.requestSubmit() : form.submit();
      else cerrar();
    });
    form.addEventListener('submit', function (ev) {
      if (!campo.value.trim()) { ev.preventDefault(); campo.focus(); }
    });
    campo.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { campo.value = ''; cerrar(); lupa.focus(); }
    });
    form.addEventListener('focusout', function () {
      setTimeout(function () {
        if (!form.contains(document.activeElement) && !campo.value.trim()) cerrar();
      }, 0);
    });
    document.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === 'k' || ev.key === 'K')) {
        if (!form.offsetParent) return;   // escondido (teléfono): que el navegador haga lo suyo
        ev.preventDefault();
        abrir();
      }
    });
  }

  function arrancar() {
    Array.prototype.forEach.call(document.querySelectorAll('.pestanas'), montarPildora);
    montarBuscador();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar);
  else arrancar();
})();
