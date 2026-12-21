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

   Y del segundo reel (2026-12-21), del 6 al 9:

     9.  Avisos que se apilan en un montón y se abren al pasar por encima.
     10. Deslizar una fila para descubrir su acción (guardados, táctil).
     11. Marca de «hecho» que se dibuja: el círculo se cierra y la
         palomita aparece detrás (CSS y `checkDibujado` de app.js).
     12. Carrusel con profundidad: lo que entra o sale por los bordes se
         encoge y se desenfoca (CSS con animación ligada al scroll).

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

  /* ── 9. Pila de avisos ─────────────────────────────────────
     `tostada(texto, tipo)` muestra un aviso abajo y al centro. Varios
     seguidos se apilan en un montón (cada uno un poco más pequeño y
     más arriba que el siguiente) y al pasar el ratón, o al tocarlo, el
     montón se abre en lista. Cada uno se va solo a los 4 s, salvo
     mientras se mira. El contenedor es una región `status`: el lector
     de pantalla oye el aviso aunque no lo vea. */
  var pila = null;
  var TOPE_VISIBLES = 3;
  var ICONO_BIEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  var ICONO_MAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v6M12 17h.01"/></svg>';

  function laPila() {
    if (pila) return pila;
    pila = document.createElement('div');
    pila.className = 'tostadas';
    pila.setAttribute('role', 'status');
    pila.setAttribute('aria-live', 'polite');
    document.body.appendChild(pila);
    // En táctil no hay «pasar por encima»: un toque abre el montón.
    pila.addEventListener('click', function () { pila.classList.toggle('tostadas--abiertas'); });
    return pila;
  }

  function recolocar() {
    var hijos = Array.prototype.filter.call(pila.children, function (t) { return !t.classList.contains('tostada--saliendo'); });
    var desplazado = 0;
    // El más nuevo va al final del DOM y delante de todos.
    for (var i = hijos.length - 1, n = 0; i >= 0; i--, n++) {
      var t = hijos[i];
      t.style.setProperty('--i', n);
      t.style.setProperty('--desplazado', desplazado + 'px');
      t.toggleAttribute('data-lejana', n >= TOPE_VISIBLES);
      desplazado += t.offsetHeight + 8;
    }
    if (!hijos.length) pila.classList.remove('tostadas--abiertas');
  }

  function quitarTostada(t) {
    if (t.classList.contains('tostada--saliendo')) return;
    t.classList.add('tostada--saliendo');
    recolocar();
    setTimeout(function () { t.remove(); if (pila) recolocar(); }, reducido.matches ? 0 : 320);
  }

  function programar(t, ms) {
    setTimeout(function () {
      // Mientras alguien la está leyendo (ratón encima o montón abierto), espera.
      if (pila.matches(':hover') || pila.classList.contains('tostadas--abiertas')) return programar(t, 1500);
      quitarTostada(t);
    }, ms);
  }

  window.tostada = function (texto, tipo) {
    var p = laPila();
    var t = document.createElement('div');
    t.className = 'tostada' + (tipo === 'error' ? ' tostada--error' : '');
    t.innerHTML = '<span class="tostada__ico">' + (tipo === 'error' ? ICONO_MAL : ICONO_BIEN) + '</span><span class="tostada__texto"></span>';
    t.querySelector('.tostada__texto').textContent = texto;
    p.appendChild(t);
    recolocar();
    programar(t, 4000);
    return t;
  };

  /* ── 10. Deslizar para descubrir la acción ─────────────────
     Una fila con `data-deslizar` lleva una superficie
     (`data-deslizar-superficie`) que se arrastra a la izquierda y deja
     ver su botón (`data-deslizar-accion`). Pasado el ancho del botón,
     el botón se estira con el dedo y la fila ofrece resistencia. Solo
     con el dedo: con ratón el botón está a la vista, como siempre. El
     botón sigue en el DOM y con el foco la fila se abre (CSS), así que
     el teclado y el lector de pantalla no dependen del gesto. */
  var tactil = window.matchMedia('(pointer: coarse)');
  var ANCHO_ACCION = 88;
  var abierta = null;

  function fijar(fila, x, animar) {
    var sup = fila.querySelector('[data-deslizar-superficie]');
    var accion = fila.querySelector('[data-deslizar-accion]');
    fila.classList.toggle('is-arrastrando', !animar);
    sup.style.transform = x ? 'translateX(' + x + 'px)' : '';
    accion.style.width = Math.max(ANCHO_ACCION, -x) + 'px';
    if (!x) accion.style.width = '';
  }
  function cerrar(fila) { if (fila) { fijar(fila, 0, true); fila.classList.remove('is-abierta'); } if (abierta === fila) abierta = null; }

  function prepararDeslizables(raiz) {
    if (!tactil.matches) return;
    Array.prototype.forEach.call((raiz || document).querySelectorAll('[data-deslizar]'), function (fila) {
      fila.classList.add('deslizable');
    });
  }

  (function () {
    var fila = null, x0 = 0, y0 = 0, base = 0, x = 0, decidido = false, horizontal = false, movio = false;

    document.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse') return;
      var sup = ev.target.closest && ev.target.closest('.deslizable [data-deslizar-superficie]');
      if (abierta && (!sup || sup.closest('[data-deslizar]') !== abierta) && !(ev.target.closest && ev.target.closest('[data-deslizar-accion]'))) cerrar(abierta);
      if (!sup) return;
      fila = sup.closest('[data-deslizar]');
      x0 = ev.clientX; y0 = ev.clientY;
      base = fila === abierta ? -ANCHO_ACCION : 0;
      x = base; decidido = false; horizontal = false; movio = false;
    });
    document.addEventListener('pointermove', function (ev) {
      if (!fila) return;
      var dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!decidido) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        decidido = true;
        horizontal = Math.abs(dx) > Math.abs(dy);
        if (!horizontal) { fila = null; return; }   // era scroll vertical
      }
      movio = true;
      x = Math.min(0, base + dx);
      // Más allá del botón, cada píxel del dedo mueve medio: resistencia.
      if (x < -ANCHO_ACCION) x = -ANCHO_ACCION + (x + ANCHO_ACCION) * 0.5;
      fijar(fila, x, false);
    });
    /* El dedo que arrastró no debe además abrir el anuncio al soltar, y
       un toque sobre una fila abierta la cierra en vez de navegar. El
       freno se quita solo: si el navegador no llega a lanzar el clic,
       no puede quedarse esperando al siguiente toque legítimo. */
    function frenarClic(f) {
      function evitar(ev) { ev.preventDefault(); ev.stopPropagation(); }
      f.addEventListener('click', evitar, true);
      setTimeout(function () { f.removeEventListener('click', evitar, true); }, 400);
    }
    function soltar() {
      if (!fila) return;
      if (movio) {
        if (x < -ANCHO_ACCION / 2) {
          if (abierta && abierta !== fila) cerrar(abierta);
          fijar(fila, -ANCHO_ACCION, true);
          fila.classList.add('is-abierta');
          abierta = fila;
        } else cerrar(fila);
        frenarClic(fila);
      } else if (fila === abierta) {
        cerrar(fila);
        frenarClic(fila);
      }
      fila = null;
    }
    document.addEventListener('pointerup', soltar);
    document.addEventListener('pointercancel', soltar);
  })();

  // Las filas se pintan después de cargar (guardados.html las pide a la
  // API): se preparan al aparecer.
  if (window.MutationObserver) {
    new MutationObserver(function (cambios) {
      if (!tactil.matches) return;
      for (var i = 0; i < cambios.length; i++) {
        if (cambios[i].addedNodes.length) { prepararDeslizables(); return; }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  function arrancar() {
    prepararDeslizables();
    Array.prototype.forEach.call(document.querySelectorAll('.pestanas'), montarPildora);
    montarBuscador();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar);
  else arrancar();
})();
