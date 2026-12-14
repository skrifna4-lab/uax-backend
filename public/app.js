(function () {
  /* -------------------------------------------------------
     0. COREOGRAFÍA DE VIDEOS (INTRO 1.5x CON AUDIO -> BUCLE MUDO)
     ------------------------------------------------------- */
  var introVideo = document.getElementById('bg-video-intro');
  var loopVideo = document.getElementById('bg-video-loop');
  var skipIntroBtn = document.getElementById('intro-skip-btn');
  var replayIntroBtn = document.getElementById('replay-intro-btn');
  var audioGate = document.getElementById('intro-audio-gate');
  var audioStartBtn = document.getElementById('intro-audio-start-btn');
  var prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var INTRO_SPEED = 1.5;
  var REVEAL_BEFORE_END = 1.6;
  var CROSSFADE_BEFORE_END = 0.45;
  var heroRevealed = false;
  var loopActivated = false;
  var fallbackTimer = null;
  var audioFadeTimer = null;

  function lockScroll() {
    window.scrollTo(0, 0);
    document.documentElement.classList.add('intro-locked');
    document.body.classList.add('intro-locked');
  }

  function unlockScroll() {
    document.documentElement.classList.remove('intro-locked');
    document.body.classList.remove('intro-locked');
  }

  function hideAudioGate() {
    if (audioGate) audioGate.classList.remove('is-visible');
  }

  function showAudioGate() {
    if (audioGate) audioGate.classList.add('is-visible');
  }

  function fadeOutIntroAudio() {
    if (!introVideo) return;
    clearInterval(audioFadeTimer);
    audioFadeTimer = setInterval(function () {
      try {
        var nextVol = Math.max(0, introVideo.volume - 0.12);
        introVideo.volume = nextVol;
        if (nextVol <= 0.01) {
          clearInterval(audioFadeTimer);
          introVideo.pause();
        }
      } catch (e) {
        clearInterval(audioFadeTimer);
      }
    }, 80);
  }

  function triggerHeroReveal() {
    if (heroRevealed) return;
    heroRevealed = true;
    hideAudioGate();
    document.body.classList.add('intro-revealed');
    if (skipIntroBtn) skipIntroBtn.classList.add('is-hidden');
  }

  function activateLoopAndUnlock() {
    if (loopActivated) return;
    loopActivated = true;
    clearTimeout(fallbackTimer);
    hideAudioGate();
    triggerHeroReveal();
    unlockScroll();

    if (loopVideo) {
      loopVideo.muted = true;
      loopVideo.classList.add('is-active');
      try {
        var lp = loopVideo.play();
        if (lp && typeof lp.catch === 'function') lp.catch(function () {});
      } catch (e) {}
    }
    if (introVideo) {
      introVideo.classList.add('is-fading-out');
      fadeOutIntroAudio();
    }
  }

  function applyIntroSpeed() {
    if (!introVideo) return;
    try {
      introVideo.playbackRate = INTRO_SPEED;
      introVideo.defaultPlaybackRate = INTRO_SPEED;
      if ('preservesPitch' in introVideo) introVideo.preservesPitch = true;
      if ('webkitPreservesPitch' in introVideo) introVideo.webkitPreservesPitch = true;
    } catch (e) {}
  }

  function startIntroWithAudio() {
    if (!introVideo) {
      activateLoopAndUnlock();
      return;
    }
    clearInterval(audioFadeTimer);
    clearTimeout(fallbackTimer);
    hideAudioGate();

    introVideo.muted = false;
    introVideo.volume = 1;
    introVideo.classList.remove('is-fading-out');
    try { introVideo.currentTime = 0; } catch (e) {}
    applyIntroSpeed();

    try {
      var playPromise = introVideo.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(function () {
          applyIntroSpeed();
          fallbackTimer = setTimeout(function () {
            if (!heroRevealed) activateLoopAndUnlock();
          }, 14000);
        }).catch(function () {
          // El navegador bloqueó autoplay con sonido: pedimos un toque para iniciarlo sí o sí con audio
          showAudioGate();
        });
      }
    } catch (e) {
      showAudioGate();
    }
  }

  function runIntroSequence() {
    heroRevealed = false;
    loopActivated = false;
    clearTimeout(fallbackTimer);
    clearInterval(audioFadeTimer);

    if (prefersReduced || !introVideo) {
      activateLoopAndUnlock();
      return;
    }

    document.body.classList.remove('intro-revealed');
    lockScroll();
    if (skipIntroBtn) skipIntroBtn.classList.remove('is-hidden');
    if (loopVideo) {
      loopVideo.muted = true;
      loopVideo.classList.remove('is-active');
    }

    startIntroWithAudio();
  }

  if (audioStartBtn) {
    audioStartBtn.addEventListener('click', startIntroWithAudio);
  }
  if (audioGate) {
    audioGate.addEventListener('click', function (ev) {
      if (ev.target === audioGate) startIntroWithAudio();
    });
  }

  if (introVideo) {
    introVideo.addEventListener('loadedmetadata', applyIntroSpeed);
    introVideo.addEventListener('play', applyIntroSpeed);

    introVideo.addEventListener('timeupdate', function () {
      if (!isFinite(introVideo.duration) || introVideo.duration <= 0) return;
      var speed = introVideo.playbackRate || INTRO_SPEED;
      var remainingRealSec = (introVideo.duration - introVideo.currentTime) / speed;

      if (!heroRevealed && remainingRealSec <= REVEAL_BEFORE_END) {
        triggerHeroReveal();
        if (loopVideo) {
          loopVideo.muted = true;
          try {
            var p = loopVideo.play();
            if (p && typeof p.catch === 'function') p.catch(function () {});
          } catch (e) {}
        }
      }

      if (!loopActivated && remainingRealSec <= CROSSFADE_BEFORE_END) {
        activateLoopAndUnlock();
      }
    });

    introVideo.addEventListener('ended', activateLoopAndUnlock);
    introVideo.addEventListener('error', activateLoopAndUnlock);
  }

  if (skipIntroBtn) {
    skipIntroBtn.addEventListener('click', activateLoopAndUnlock);
  }

  if (replayIntroBtn) {
    replayIntroBtn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'auto' });
      runIntroSequence();
    });
  }

  runIntroSequence();

  /* -------------------------------------------------------
     1. ANIMACIONES FADE-IN / FADE-OUT AL HACER SCROLL
     ------------------------------------------------------- */
  var revealEls = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window) || prefersReduced) {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var target = en.target;
        if (en.isIntersecting) {
          target.classList.remove('out-up', 'out-down');
          target.classList.add('in');
        } else {
          target.classList.remove('in');
          if (en.boundingClientRect.top < 0) {
            target.classList.add('out-up');
            target.classList.remove('out-down');
          } else {
            target.classList.add('out-down');
            target.classList.remove('out-up');
          }
        }
      });
    }, { threshold: 0.08, rootMargin: '-4% 0px -6% 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  }

  /* -------------------------------------------------------
     2. PANTALLAS VECTORIALES DE LA APP ANDROID UAX
     ------------------------------------------------------- */
  var svgUidCounter = 0;

  function phoneShell(activeNav, title, subtitle, bodySvg) {
    svgUidCounter += 1;
    var bgId = 'phBg' + svgUidCounter;
    var glowId = 'phGl' + svgUidCounter;
    var navItems = [
      { id: 'panel', x: 30, label: 'Home' },
      { id: 'cursos', x: 90, label: 'Cursos' },
      { id: 'horario', x: 150, label: 'Horario' },
      { id: 'notas', x: 210, label: 'Notas' },
      { id: 'asistencia', x: 270, label: 'Asist.' }
    ];
    var navSvg = navItems.map(function (item) {
      var on = item.id === activeNav;
      return (
        '<g>' +
          (on ? '<rect x="' + (item.x - 24) + '" y="544" width="48" height="28" rx="10" fill="rgba(99,102,241,0.28)" stroke="rgba(165,180,252,0.5)" stroke-width="0.9"/>' : '') +
          '<circle cx="' + item.x + '" cy="554" r="3.2" fill="' + (on ? '#A5B4FC' : '#585E82') + '"/>' +
          '<text x="' + item.x + '" y="568" text-anchor="middle" fill="' + (on ? '#FFFFFF' : '#747A9E') + '" font-family="Sora, sans-serif" font-size="8.2" font-weight="' + (on ? '600' : '400') + '">' + item.label + '</text>' +
        '</g>'
      );
    }).join('');

    return (
      '<svg viewBox="0 0 300 590" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' +
          '<linearGradient id="' + bgId + '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#111330"/>' +
            '<stop offset="45%" stop-color="#090A1B"/>' +
            '<stop offset="100%" stop-color="#05050F"/>' +
          '</linearGradient>' +
          '<radialGradient id="' + glowId + '" cx="50%" cy="0%" r="65%">' +
            '<stop offset="0%" stop-color="#6366F1" stop-opacity="0.34"/>' +
            '<stop offset="100%" stop-color="#6366F1" stop-opacity="0"/>' +
          '</radialGradient>' +
        '</defs>' +
        '<rect width="300" height="590" fill="url(#' + bgId + ')"/>' +
        '<rect width="300" height="220" fill="url(#' + glowId + ')"/>' +
        '<rect x="108" y="10" width="84" height="16" rx="8" fill="#030308"/>' +
        '<circle cx="174" cy="18" r="3" fill="#1E2040"/>' +
        '<text x="20" y="23" fill="#CBD5E1" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="700">9:41</text>' +
        '<rect x="252" y="14" width="24" height="10" rx="3" stroke="#94A3B8" stroke-width="1" fill="none"/>' +
        '<rect x="254" y="16" width="18" height="6" rx="1.5" fill="#34D399"/>' +
        '<rect x="18" y="42" width="44" height="18" rx="6" fill="rgba(99,102,241,0.28)" stroke="rgba(165,180,252,0.55)" stroke-width="1"/>' +
        '<text x="40" y="54" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="700">UAX</text>' +
        '<text x="72" y="55" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="14" font-weight="600">' + title + '</text>' +
        '<text x="18" y="75" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9.5">' + subtitle + '</text>' +
        '<circle cx="274" cy="52" r="10" fill="rgba(52,211,153,0.16)" stroke="rgba(52,211,153,0.5)" stroke-width="1"/>' +
        '<circle cx="274" cy="52" r="3.6" fill="#34D399"/>' +
        bodySvg +
        '<rect x="0" y="534" width="300" height="56" fill="rgba(7,7,20,0.96)"/>' +
        '<line x1="0" y1="534" x2="300" y2="534" stroke="rgba(129,140,248,0.2)" stroke-width="1"/>' +
        navSvg +
        '<rect x="108" y="579" width="84" height="4" rx="2" fill="rgba(224,231,255,0.26)"/>' +
      '</svg>'
    );
  }

  function getScreenSvg(key) {
    if (key === 'panel') {
      return phoneShell(
        'panel',
        'Panel Vivo',
        'Sesión ERP + Moodle activa · Keep-Alive 30m',
        '<rect x="16" y="90" width="268" height="114" rx="18" fill="rgba(79,70,229,0.26)" stroke="rgba(165,180,252,0.5)" stroke-width="1"/>' +
        '<rect x="28" y="102" width="112" height="18" rx="9" fill="rgba(52,211,153,0.18)"/>' +
        '<text x="84" y="114" text-anchor="middle" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.2" font-weight="700">PRÓXIMA CLASE · 12M</text>' +
        '<text x="28" y="142" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="14" font-weight="600">Arquitectura de Software</text>' +
        '<text x="28" y="160" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="10.2">10:30 a.m. – 12:10 p.m. · Aula A-303</text>' +
        '<rect x="28" y="172" width="106" height="22" rx="8" fill="#6366F1"/>' +
        '<text x="81" y="186" text-anchor="middle" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="9" font-weight="600">▶ Escuchar Opus</text>' +
        '<rect x="142" y="172" width="128" height="22" rx="8" fill="rgba(12,12,34,0.8)" stroke="rgba(165,180,252,0.3)"/>' +
        '<text x="206" y="186" text-anchor="middle" fill="#E0E7FF" font-family="JetBrains Mono, monospace" font-size="8.4">Pabellón A · Piso 3</text>' +

        '<text x="18" y="228" fill="#E0E7FF" font-family="Sora, sans-serif" font-size="11.5" font-weight="600">Radar Moodle · Pendientes</text>' +
        '<text x="282" y="228" text-anchor="end" fill="#818CF8" font-family="JetBrains Mono, monospace" font-size="8.5">248ms</text>' +

        '<rect x="16" y="238" width="268" height="72" rx="15" fill="rgba(18,18,46,0.92)" stroke="rgba(251,191,36,0.45)"/>' +
        '<rect x="28" y="250" width="58" height="16" rx="6" fill="rgba(251,191,36,0.2)"/>' +
        '<text x="57" y="261" text-anchor="middle" fill="#FBBF24" font-family="JetBrains Mono, monospace" font-size="8" font-weight="700">HOY 11:59</text>' +
        '<text x="28" y="282" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="11.5" font-weight="600">Laboratorio 04 · Patrones GoF</text>' +
        '<text x="28" y="298" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9">Entrega PDF rápida habilitada</text>' +
        '<rect x="218" y="268" width="54" height="24" rx="8" fill="#4F46E5"/>' +
        '<text x="245" y="283" text-anchor="middle" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="8.5" font-weight="600">Subir PDF</text>' +

        '<rect x="16" y="320" width="268" height="66" rx="15" fill="rgba(18,18,46,0.86)" stroke="rgba(129,140,248,0.24)"/>' +
        '<text x="28" y="342" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="11.5" font-weight="600">Informe Base de Datos II</text>' +
        '<text x="28" y="359" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9">Mañana · 08:00 p.m. · Aviso FCM listo</text>' +
        '<rect x="28" y="368" width="244" height="5" rx="2.5" fill="rgba(255,255,255,0.08)"/>' +
        '<rect x="28" y="368" width="176" height="5" rx="2.5" fill="#818CF8"/>' +

        '<rect x="16" y="398" width="128" height="62" rx="14" fill="rgba(14,14,36,0.92)" stroke="rgba(129,140,248,0.22)"/>' +
        '<text x="28" y="420" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="8.5">PROMEDIO ERP</text>' +
        '<text x="28" y="446" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="19" font-weight="700">16.8</text>' +
        '<text x="86" y="444" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="9">+0.7</text>' +

        '<rect x="156" y="398" width="128" height="62" rx="14" fill="rgba(14,14,36,0.92)" stroke="rgba(129,140,248,0.22)"/>' +
        '<text x="168" y="420" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="8.5">ASISTENCIA</text>' +
        '<text x="168" y="446" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="19" font-weight="700">96%</text>' +
        '<text x="220" y="444" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.5">Óptimo</text>' +

        '<rect x="16" y="470" width="268" height="48" rx="14" fill="rgba(99,102,241,0.16)" stroke="rgba(129,140,248,0.34)"/>' +
        '<text x="28" y="490" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="9.5" font-weight="600">Conector MCP · Puerto 8654</text>' +
        '<text x="28" y="506" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8.2">ChatGPT &amp; Claude sincronizados</text>' +
        '<circle cx="266" cy="494" r="5" fill="#34D399"/>'
      );
    }

    if (key === 'horario') {
      return phoneShell(
        'horario',
        'Horario 12h',
        'Aulas purificadas · Caché local offline',
        '<g font-family="Sora, sans-serif" font-size="9" font-weight="600">' +
          '<rect x="16" y="90" width="46" height="32" rx="10" fill="rgba(18,18,46,0.85)" stroke="rgba(129,140,248,0.2)"/><text x="39" y="110" text-anchor="middle" fill="#9AA0C6">LUN</text>' +
          '<rect x="70" y="90" width="46" height="32" rx="10" fill="rgba(18,18,46,0.85)" stroke="rgba(129,140,248,0.2)"/><text x="93" y="110" text-anchor="middle" fill="#9AA0C6">MAR</text>' +
          '<rect x="124" y="90" width="52" height="32" rx="10" fill="#6366F1"/><text x="150" y="110" text-anchor="middle" fill="#FFFFFF">MIÉ</text>' +
          '<rect x="184" y="90" width="46" height="32" rx="10" fill="rgba(18,18,46,0.85)" stroke="rgba(129,140,248,0.2)"/><text x="207" y="110" text-anchor="middle" fill="#9AA0C6">JUE</text>' +
          '<rect x="238" y="90" width="46" height="32" rx="10" fill="rgba(18,18,46,0.85)" stroke="rgba(129,140,248,0.2)"/><text x="261" y="110" text-anchor="middle" fill="#9AA0C6">VIE</text>' +
        '</g>' +

        '<rect x="16" y="138" width="268" height="106" rx="16" fill="rgba(79,70,229,0.24)" stroke="rgba(165,180,252,0.52)"/>' +
        '<rect x="16" y="138" width="5" height="106" rx="2.5" fill="#818CF8"/>' +
        '<text x="32" y="159" fill="#A5B4FC" font-family="JetBrains Mono, monospace" font-size="9" font-weight="700">08:00 a.m. – 09:40 a.m.</text>' +
        '<text x="32" y="182" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="13" font-weight="600">Ingeniería de Software II</text>' +
        '<text x="32" y="200" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="9.5">Mg. R. Quispe · Pabellón A</text>' +
        '<rect x="32" y="212" width="76" height="20" rx="7" fill="rgba(12,12,34,0.88)" stroke="rgba(165,180,252,0.4)"/>' +
        '<text x="70" y="225" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="9" font-weight="700">Aula A-303</text>' +
        '<text x="270" y="225" text-anchor="end" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.5">● En curso</text>' +

        '<rect x="16" y="256" width="268" height="96" rx="16" fill="rgba(16,16,42,0.9)" stroke="rgba(129,140,248,0.24)"/>' +
        '<rect x="16" y="256" width="5" height="96" rx="2.5" fill="#34D399"/>' +
        '<text x="32" y="277" fill="#A5B4FC" font-family="JetBrains Mono, monospace" font-size="9" font-weight="700">10:30 a.m. – 12:10 p.m.</text>' +
        '<text x="32" y="300" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="13" font-weight="600">Arquitectura de Software</text>' +
        '<text x="32" y="318" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9.5">Ing. M. Condori · Laboratorio</text>' +
        '<rect x="32" y="326" width="76" height="18" rx="6" fill="rgba(52,211,153,0.14)"/>' +
        '<text x="70" y="338" text-anchor="middle" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.5" font-weight="700">Lab B-402</text>' +

        '<rect x="16" y="364" width="268" height="92" rx="16" fill="rgba(16,16,42,0.85)" stroke="rgba(129,140,248,0.2)"/>' +
        '<rect x="16" y="364" width="5" height="92" rx="2.5" fill="#FBBF24"/>' +
        '<text x="32" y="385" fill="#A5B4FC" font-family="JetBrains Mono, monospace" font-size="9" font-weight="700">03:00 p.m. – 04:40 p.m.</text>' +
        '<text x="32" y="408" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="13" font-weight="600">Sistemas Distribuidos</text>' +
        '<text x="32" y="426" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9.5">Dr. L. Vargas · Aula C-201</text>' +

        '<rect x="16" y="468" width="268" height="50" rx="14" fill="rgba(14,14,36,0.9)" stroke="rgba(129,140,248,0.26)"/>' +
        '<text x="28" y="489" fill="#E0E7FF" font-family="Sora, sans-serif" font-size="9.5" font-weight="600">Modo Offline Activo · 4 Voces Opus</text>' +
        '<text x="28" y="505" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8">Sin consumo de datos móviles</text>'
      );
    }

    if (key === 'notas') {
      return phoneShell(
        'notas',
        'Notas ERP',
        'AP1–AP3 · Fórmula ponderada y Meta AP3',
        '<rect x="16" y="90" width="268" height="84" rx="18" fill="rgba(79,70,229,0.26)" stroke="rgba(165,180,252,0.5)"/>' +
        '<text x="28" y="112" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="9.5">PROMEDIO PONDERADO 2026-II</text>' +
        '<text x="28" y="148" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="30" font-weight="700">16.84</text>' +
        '<rect x="176" y="112" width="96" height="44" rx="12" fill="rgba(52,211,153,0.16)" stroke="rgba(52,211,153,0.45)"/>' +
        '<text x="224" y="131" text-anchor="middle" fill="#34D399" font-family="Sora, sans-serif" font-size="8.5" font-weight="600">META AP3</text>' +
        '<text x="224" y="148" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="13" font-weight="700">11.5 min</text>' +

        '<rect x="16" y="186" width="268" height="102" rx="16" fill="rgba(16,16,42,0.92)" stroke="rgba(129,140,248,0.28)"/>' +
        '<text x="28" y="208" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Arquitectura de Software</text>' +
        '<text x="272" y="208" text-anchor="end" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">17.4</text>' +
        '<rect x="28" y="220" width="74" height="32" rx="8" fill="rgba(99,102,241,0.16)"/><text x="65" y="233" text-anchor="middle" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="7.5">AP1 (30%)</text><text x="65" y="246" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="700">17</text>' +
        '<rect x="112" y="220" width="74" height="32" rx="8" fill="rgba(99,102,241,0.16)"/><text x="149" y="233" text-anchor="middle" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="7.5">AP2 (35%)</text><text x="149" y="246" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="700">18</text>' +
        '<rect x="196" y="220" width="76" height="32" rx="8" fill="rgba(52,211,153,0.16)"/><text x="234" y="233" text-anchor="middle" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="7.5">META AP3</text><text x="234" y="246" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="700">09</text>' +
        '<text x="28" y="274" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8">Fórmula: 0.30·AP1 + 0.35·AP2 + 0.35·AP3</text>' +

        '<rect x="16" y="298" width="268" height="96" rx="16" fill="rgba(16,16,42,0.88)" stroke="rgba(129,140,248,0.22)"/>' +
        '<text x="28" y="320" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Base de Datos II</text>' +
        '<text x="272" y="320" text-anchor="end" fill="#A5B4FC" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">16.1</text>' +
        '<rect x="28" y="332" width="74" height="30" rx="8" fill="rgba(99,102,241,0.14)"/><text x="65" y="351" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="10">AP1 · 16</text>' +
        '<rect x="112" y="332" width="74" height="30" rx="8" fill="rgba(99,102,241,0.14)"/><text x="149" y="351" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="10">AP2 · 16</text>' +
        '<rect x="196" y="332" width="76" height="30" rx="8" fill="rgba(251,191,36,0.16)"/><text x="234" y="351" text-anchor="middle" fill="#FBBF24" font-family="JetBrains Mono, monospace" font-size="10">AP3 ≥ 11</text>' +
        '<text x="28" y="381" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8">Aprobación asegurada con 11 en AP3</text>' +

        '<rect x="16" y="404" width="268" height="112" rx="16" fill="rgba(16,16,42,0.85)" stroke="rgba(129,140,248,0.2)"/>' +
        '<text x="28" y="426" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Inteligencia Artificial</text>' +
        '<text x="272" y="426" text-anchor="end" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">18.0</text>' +
        '<rect x="28" y="442" width="244" height="8" rx="4" fill="rgba(255,255,255,0.08)"/>' +
        '<rect x="28" y="442" width="218" height="8" rx="4" fill="#6366F1"/>' +
        '<text x="28" y="472" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="9.2">ERP Xajax sincronizado hace 2 min</text>' +
        '<text x="28" y="492" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.4">✓ Sin errores de parseo HTML</text>'
      );
    }

    if (key === 'cursos') {
      return phoneShell(
        'cursos',
        'Mis Cursos',
        'Moodle WS-Fast + Voces Ogg Opus',
        '<rect x="16" y="90" width="268" height="106" rx="16" fill="rgba(18,18,48,0.92)" stroke="rgba(165,180,252,0.42)"/>' +
        '<text x="28" y="114" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12.5" font-weight="600">Arquitectura de Software</text>' +
        '<text x="28" y="131" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9">Ing. M. Condori · 14 recursos · 1 tarea</text>' +
        '<rect x="28" y="144" width="244" height="7" rx="3.5" fill="rgba(255,255,255,0.08)"/>' +
        '<rect x="28" y="144" width="204" height="7" rx="3.5" fill="#818CF8"/>' +
        '<text x="28" y="176" fill="#C7D2FE" font-family="JetBrains Mono, monospace" font-size="8.4">84% avance</text>' +
        '<rect x="174" y="162" width="98" height="22" rx="8" fill="rgba(99,102,241,0.34)"/>' +
        '<text x="223" y="176" text-anchor="middle" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="8.5" font-weight="600">🔊 Audio Opus</text>' +

        '<rect x="16" y="208" width="268" height="96" rx="16" fill="rgba(16,16,42,0.88)" stroke="rgba(129,140,248,0.24)"/>' +
        '<text x="28" y="232" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12.5" font-weight="600">Base de Datos II</text>' +
        '<text x="28" y="249" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9">Mg. A. Huamán · 11 recursos · Al día</text>' +
        '<rect x="28" y="262" width="244" height="7" rx="3.5" fill="rgba(255,255,255,0.08)"/>' +
        '<rect x="28" y="262" width="186" height="7" rx="3.5" fill="#34D399"/>' +
        '<text x="28" y="288" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.4">76% avance · Sincronizado</text>' +

        '<rect x="16" y="316" width="268" height="96" rx="16" fill="rgba(16,16,42,0.88)" stroke="rgba(129,140,248,0.24)"/>' +
        '<text x="28" y="340" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12.5" font-weight="600">Sistemas Distribuidos</text>' +
        '<text x="28" y="357" fill="#9AA0C6" font-family="Sora, sans-serif" font-size="9">Dr. L. Vargas · 9 recursos · Nuevo PDF</text>' +
        '<rect x="28" y="370" width="244" height="7" rx="3.5" fill="rgba(255,255,255,0.08)"/>' +
        '<rect x="28" y="370" width="166" height="7" rx="3.5" fill="#A5B4FC"/>' +
        '<text x="28" y="396" fill="#C7D2FE" font-family="JetBrains Mono, monospace" font-size="8.4">68% avance</text>' +

        '<rect x="16" y="424" width="268" height="94" rx="16" fill="rgba(79,70,229,0.2)" stroke="rgba(129,140,248,0.4)"/>' +
        '<text x="28" y="446" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="11" font-weight="600">Banco de Voces Offline (24kbps)</text>' +
        '<text x="28" y="464" fill="#C7D2FE" font-family="Sora, sans-serif" font-size="9">Paquete completo en Ogg Opus · 1.4 MB</text>' +
        '<g fill="#818CF8">' +
          '<rect x="28" y="486" width="5" height="14" rx="2.5"/><rect x="38" y="479" width="5" height="24" rx="2.5"/>' +
          '<rect x="48" y="484" width="5" height="18" rx="2.5"/><rect x="58" y="476" width="5" height="28" rx="2.5"/>' +
          '<rect x="68" y="482" width="5" height="20" rx="2.5"/><rect x="78" y="488" width="5" height="12" rx="2.5"/>' +
          '<rect x="88" y="478" width="5" height="24" rx="2.5"/><rect x="98" y="485" width="5" height="16" rx="2.5"/>' +
        '</g>' +
        '<text x="272" y="497" text-anchor="end" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="8.5">4 voces listas</text>'
      );
    }

    return phoneShell(
      'asistencia',
      'Asistencia',
      'Porcentajes reales sin NaN · Control de riesgo',
      '<rect x="16" y="90" width="268" height="86" rx="18" fill="rgba(52,211,153,0.14)" stroke="rgba(52,211,153,0.42)"/>' +
      '<text x="28" y="114" fill="#A7F3D0" font-family="Sora, sans-serif" font-size="9.5">ASISTENCIA GLOBAL DEL SEMESTRE</text>' +
      '<text x="28" y="152" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="30" font-weight="700">95.8%</text>' +
      '<text x="270" y="136" text-anchor="end" fill="#34D399" font-family="Sora, sans-serif" font-size="10" font-weight="600">Riesgo: Nulo</text>' +
      '<text x="270" y="154" text-anchor="end" fill="#CBD5E1" font-family="JetBrains Mono, monospace" font-size="8.5">2 faltas · 1 justif.</text>' +

      '<rect x="16" y="190" width="268" height="94" rx="16" fill="rgba(16,16,42,0.92)" stroke="rgba(129,140,248,0.24)"/>' +
      '<text x="28" y="214" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Arquitectura de Software</text>' +
      '<text x="272" y="214" text-anchor="end" fill="#34D399" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">100%</text>' +
      '<rect x="28" y="228" width="244" height="8" rx="4" fill="rgba(255,255,255,0.08)"/>' +
      '<rect x="28" y="228" width="244" height="8" rx="4" fill="#34D399"/>' +
      '<text x="28" y="258" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8.5">24 asistencias · 0 faltas · 0 tardanzas</text>' +

      '<rect x="16" y="296" width="268" height="94" rx="16" fill="rgba(16,16,42,0.9)" stroke="rgba(129,140,248,0.24)"/>' +
      '<text x="28" y="320" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Base de Datos II</text>' +
      '<text x="272" y="320" text-anchor="end" fill="#A5B4FC" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">94.1%</text>' +
      '<rect x="28" y="334" width="244" height="8" rx="4" fill="rgba(255,255,255,0.08)"/>' +
      '<rect x="28" y="334" width="224" height="8" rx="4" fill="#818CF8"/>' +
      '<text x="28" y="364" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8.5">16 asistencias · 1 falta · 0 riesgo</text>' +

      '<rect x="16" y="402" width="268" height="114" rx="16" fill="rgba(16,16,42,0.88)" stroke="rgba(251,191,36,0.34)"/>' +
      '<text x="28" y="426" fill="#FFFFFF" font-family="Sora, sans-serif" font-size="12" font-weight="600">Sistemas Distribuidos</text>' +
      '<text x="272" y="426" text-anchor="end" fill="#FBBF24" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">88.9%</text>' +
      '<rect x="28" y="440" width="244" height="8" rx="4" fill="rgba(255,255,255,0.08)"/>' +
      '<rect x="28" y="440" width="206" height="8" rx="4" fill="#FBBF24"/>' +
      '<text x="28" y="470" fill="#9AA0C6" font-family="JetBrains Mono, monospace" font-size="8.5">16 asistencias · 1 falta · 1 justificada</text>' +
      '<text x="28" y="494" fill="#FBBF24" font-family="Sora, sans-serif" font-size="8.8">Límite UAC: 70% mínimo obligatorio</text>'
    );
  }

  /* -------------------------------------------------------
     3. SLIDER AUTOMÁTICO + TRÍPTICO DEL HERO + PEDESTAL
     ------------------------------------------------------- */
  var screenOrder = ['panel', 'horario', 'notas', 'cursos', 'asistencia'];
  var screenHeadings = {
    panel: 'Panel',
    horario: 'Horario',
    notas: 'Notas ERP',
    cursos: 'Cursos',
    asistencia: 'Asistencia'
  };
  var screenTags = {
    panel: 'Panel Inteligente UAX',
    horario: 'Horario 12h + Aulas',
    notas: 'Notas AP1–AP3 + Meta',
    cursos: 'Cursos + Voces Opus',
    asistencia: 'Asistencia Real sin NaN'
  };

  var currentCenterKey = 'panel';
  var heroLeftEl = document.getElementById('hero-screen-left');
  var heroCenterEl = document.getElementById('hero-screen-center');
  var heroRightEl = document.getElementById('hero-screen-right');
  var tagLeftEl = document.getElementById('hero-tag-left');
  var tagCenterEl = document.getElementById('hero-tag-center');
  var tagRightEl = document.getElementById('hero-tag-right');
  var heroSubtitleEl = document.getElementById('hero-slider-subtitle');
  var heroDots = document.querySelectorAll('.hero-slider-dot');
  var heroTriptychEl = document.getElementById('hero-triptych');
  var heroSlideTimer = null;
  var isHeroPaused = false;

  function applyHeroTriptychContent(centerKey) {
    currentCenterKey = centerKey;
    var idx = screenOrder.indexOf(centerKey);
    if (idx === -1) idx = 0;
    var leftKey = screenOrder[(idx - 1 + screenOrder.length) % screenOrder.length];
    var rightKey = screenOrder[(idx + 1) % screenOrder.length];

    if (heroLeftEl) {
      heroLeftEl.innerHTML = getScreenSvg(leftKey);
      heroLeftEl.parentElement.setAttribute('data-key', leftKey);
    }
    if (heroCenterEl) {
      heroCenterEl.innerHTML = getScreenSvg(centerKey);
    }
    if (heroRightEl) {
      heroRightEl.innerHTML = getScreenSvg(rightKey);
      heroRightEl.parentElement.setAttribute('data-key', rightKey);
    }
    if (tagLeftEl) tagLeftEl.textContent = screenTags[leftKey];
    if (tagCenterEl) tagCenterEl.textContent = screenTags[centerKey];
    if (tagRightEl) tagRightEl.textContent = screenTags[rightKey];
    if (heroSubtitleEl) heroSubtitleEl.textContent = screenHeadings[centerKey];

    heroDots.forEach(function (dot) {
      dot.classList.toggle('is-active', dot.getAttribute('data-hero-center') === centerKey);
    });
  }

  function renderHeroTriptych(centerKey, animate) {
    if (!animate) {
      applyHeroTriptychContent(centerKey);
      return;
    }
    var screens = [heroLeftEl, heroCenterEl, heroRightEl];
    screens.forEach(function (el) { if (el) el.classList.add('is-switching'); });
    if (heroSubtitleEl) heroSubtitleEl.classList.add('is-switching');

    setTimeout(function () {
      applyHeroTriptychContent(centerKey);
      screens.forEach(function (el) { if (el) el.classList.remove('is-switching'); });
      if (heroSubtitleEl) heroSubtitleEl.classList.remove('is-switching');
    }, 190);
  }

  function restartHeroSlider() {
    clearInterval(heroSlideTimer);
    if (prefersReduced) return;
    heroSlideTimer = setInterval(function () {
      if (isHeroPaused) return;
      var nextIdx = (screenOrder.indexOf(currentCenterKey) + 1) % screenOrder.length;
      renderHeroTriptych(screenOrder[nextIdx], true);
    }, 3400);
  }

  renderHeroTriptych('panel', false);
  restartHeroSlider();

  heroDots.forEach(function (dot) {
    dot.addEventListener('click', function () {
      var k = dot.getAttribute('data-hero-center');
      if (k && k !== currentCenterKey) {
        renderHeroTriptych(k, true);
        restartHeroSlider();
      }
    });
  });

  if (heroTriptychEl) {
    heroTriptychEl.addEventListener('mouseenter', function () { isHeroPaused = true; });
    heroTriptychEl.addEventListener('mouseleave', function () { isHeroPaused = false; });
  }

  var shotLeftBtn = document.getElementById('hero-shot-left');
  var shotRightBtn = document.getElementById('hero-shot-right');
  [shotLeftBtn, shotRightBtn].forEach(function (btn) {
    if (!btn) return;
    btn.addEventListener('click', function () {
      var k = btn.getAttribute('data-key');
      if (k) {
        renderHeroTriptych(k, true);
        restartHeroSlider();
      }
    });
    btn.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        var k = btn.getAttribute('data-key');
        if (k) {
          renderHeroTriptych(k, true);
          restartHeroSlider();
        }
      }
    });
  });

  var pedestalScreen = document.getElementById('pedestal-screen');
  if (pedestalScreen) {
    pedestalScreen.innerHTML = getScreenSvg('cursos');
  }

  /* -------------------------------------------------------
     4. SHOWCASE INTERACTIVO DE PANTALLAS (SECCIÓN 02)
     ------------------------------------------------------- */
  var showcaseViewport = document.getElementById('showcase-phone-viewport');
  var showcaseCaption = document.getElementById('showcase-caption');
  var screenTabs = document.querySelectorAll('.screen-tab');
  var callouts = document.querySelectorAll('.callout-item');

  function setShowcaseScreen(key, caption, activeCallout) {
    if (!showcaseViewport) return;
    showcaseViewport.classList.add('is-switching');
    setTimeout(function () {
      showcaseViewport.innerHTML = getScreenSvg(key);
      if (showcaseCaption && caption) showcaseCaption.textContent = caption;
      showcaseViewport.classList.remove('is-switching');
    }, 150);

    screenTabs.forEach(function (t) {
      t.classList.toggle('is-active', t.getAttribute('data-key') === key);
    });
    callouts.forEach(function (c) {
      if (activeCallout) {
        c.classList.toggle('is-active', c === activeCallout);
      } else {
        c.classList.toggle('is-active', c.getAttribute('data-key') === key);
      }
    });
  }

  if (showcaseViewport) {
    showcaseViewport.innerHTML = getScreenSvg('panel');
  }

  screenTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      setShowcaseScreen(tab.getAttribute('data-key'), tab.getAttribute('data-caption'), null);
    });
  });

  callouts.forEach(function (item) {
    item.addEventListener('click', function () {
      setShowcaseScreen(item.getAttribute('data-key'), item.getAttribute('data-caption'), item);
    });
  });

  /* -------------------------------------------------------
     5. INTERACTIVIDAD DE VOCES Y DEMO MCP + CURVA DE VERSIONES
     ------------------------------------------------------- */
  var voiceSamples = {
    kumanta: {
      label: 'Kumanta · Voz recomendada UAX',
      quote: '"Atención, tu próxima clase empieza en quince minutos en el pabellón A, salón trescientos tres."'
    },
    rubi: {
      label: 'Rubi · Tono claro y cercano',
      quote: '"Oye, se ha habilitado una nueva tarea para subir en Arquitectura de Software. Súbela de una vez desde la aplicación."'
    },
    ultron: {
      label: 'Ultron · Estilo asistente futurista',
      quote: '"Te recuerdo que tienes clases de diez y media a doce y diez en el laboratorio B, salón cuatrocientos dos."'
    },
    comic: {
      label: 'Comic · Enérgica y expresiva',
      quote: '"¡Atención! Una tarea de Base de Datos II vence muy pronto. Abre UAX y súbela antes de que cierre."'
    }
  };
  var voiceChips = document.querySelectorAll('.voice-chip');
  var voiceLabelEl = document.getElementById('voice-preview-label');
  var voiceQuoteEl = document.getElementById('voice-preview-quote');

  voiceChips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      var key = chip.getAttribute('data-voice');
      var data = voiceSamples[key];
      if (!data) return;
      voiceChips.forEach(function (c) { c.classList.toggle('is-active', c === chip); });
      if (voiceLabelEl) voiceLabelEl.textContent = data.label;
      if (voiceQuoteEl) voiceQuoteEl.textContent = data.quote;
    });
  });

  var mcpExamples = {
    caratula: {
      user: '"Ármame la carátula oficial para Arquitectura de Software con mis datos de la UAC y busca a mis compañeros Quispe y Vargas."',
      trace: '⚡ UAX MCP · get_student_profile + get_course_classmates',
      ai: '<strong>¡Listo!</strong> Recuperé tu código UAC, Escuela de Ingeniería de Sistemas, el docente <strong>Ing. M. Condori</strong> y los nombres completos de tus 2 compañeros de sección. Ya generé la carátula en formato UAC lista para exportar a PDF.'
    },
    urgentes: {
      user: '"¿Qué tareas tengo pendientes esta semana y qué piden exactamente las más urgentes?"',
      trace: '⚡ UAX MCP · get_pending_tasks + get_task_details',
      ai: '<strong>Tienes 2 entregas activas:</strong> 1) <strong>Laboratorio 04 (Hoy 11:59 p.m.)</strong> — requiere informe en PDF con diagrama BPMN y capturas. 2) <strong>Informe BD II (Mañana 08:00 p.m.)</strong> — máximo 2 archivos PDF. Tus demás tareas ya figuran entregadas.'
    },
    subir: {
      user: '"Agrega este anexo en PDF al Laboratorio 04 sin borrar el informe que ya subí ayer."',
      trace: '⚡ UAX MCP · submit_or_update_task (modo conservar previos)',
      ai: '<strong>Entrega actualizada y verificada en Moodle:</strong> se mantuvo tu informe anterior y se agregó <code>Anexo_Diagramas.pdf</code> respetando los límites de formato y peso del aula virtual.'
    }
  };
  var mcpBtns = document.querySelectorAll('.mcp-prompt-btn');
  var mcpUserEl = document.getElementById('mcp-user-msg');
  var mcpTraceEl = document.getElementById('mcp-tool-trace');
  var mcpAiEl = document.getElementById('mcp-ai-msg');

  mcpBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-mcp');
      var ex = mcpExamples[key];
      if (!ex) return;
      mcpBtns.forEach(function (b) { b.classList.toggle('is-active', b === btn); });
      if (mcpUserEl) mcpUserEl.textContent = ex.user;
      if (mcpTraceEl) mcpTraceEl.textContent = ex.trace;
      if (mcpAiEl) mcpAiEl.innerHTML = ex.ai;
    });
  });

  var releases = [
    {
      version: 'v3.6.2',
      build: 'Build 19',
      date: '2026-12-09',
      size: '9.53 MB',
      x: 78,
      y: 218,
      badge: 'Producción VPS 1',
      notes: [
        'Migración completa al servidor de producción uax.skrifna.uk en VPS 1',
        'Autoactualización directa y soporte de token permanente de publicación',
        'Mejoras de velocidad y estabilidad general'
      ]
    },
    {
      version: 'v3.7.0',
      build: 'Build 20',
      date: '2026-12-13',
      size: '9.55 MB',
      x: 278,
      y: 184,
      badge: '7 Estilos + ERP Async',
      notes: [
        '7 estilos visuales descargables desde el servidor con vista previa en vivo',
        'Modo claro/oscuro y fondos personalizables en estilos Glass',
        'Opción Sin voz y notificaciones de solo texto, más backend ERP acelerado en paralelo'
      ]
    },
    {
      version: 'v3.7.1',
      build: 'Build 21',
      date: '2026-12-13',
      size: '9.55 MB',
      x: 494,
      y: 134,
      badge: 'Cobertura Total',
      notes: [
        'Liquid Glass y Glass Teto transparentes fieles al diseño original',
        'Cobertura total de los 7 temas en Cursos, Detalle de Curso, Actividad, Horario, Perfil y Configuración',
        'Corrección de textos blancos en modo claro, iconos y actualización automática de estilos'
      ]
    },
    {
      version: 'v3.7.2',
      build: 'Build 22',
      date: '2026-12-13',
      size: '9.55 MB',
      x: 696,
      y: 86,
      badge: 'Glass Adaptativo',
      notes: [
        'Adaptación automática de colores por píxeles del fondo en Glass y Liquid Glass con contraste blanco/negro',
        'Nueva barra inferior compacta pegada abajo con Cursos, Notas (libro), Inicio central, Horario y Perfil',
        'Liquid Glass v2.2 ultra-transparente en tarjetas de IndexedDB y Tareas Recientes'
      ]
    },
    {
      version: 'v3.7.3',
      build: 'Build 23',
      date: '2026-12-13',
      size: '9.58 MB',
      x: 874,
      y: 36,
      badge: 'Versión Activa',
      notes: [
        'Configuración rediseñada por categorías con hojas deslizables y engranaje en cabecera',
        'Buscador de fondos Pinterest con recorte interactivo, sliders de refracción/transparencia Glass y portadas translúcidas en Tareas Recientes',
        'Dock inferior curvo con muesca central SVG, modal automático de actualización con progreso y cero parpadeo de color entre pestañas'
      ]
    }
  ];

  var nodesLayer = document.getElementById('curve-nodes-layer');
  var detailBadge = document.getElementById('curve-detail-badge');
  var detailTitle = document.getElementById('curve-detail-title');
  var detailBuild = document.getElementById('curve-detail-build');
  var detailDate = document.getElementById('curve-detail-date');
  var detailSize = document.getElementById('curve-detail-size');
  var detailNotes = document.getElementById('curve-detail-notes');
  var historyList = document.getElementById('history-list');
  var toggleHistoryBtn = document.getElementById('toggle-full-history-btn');

  function selectRelease(index) {
    var rel = releases[index];
    if (!rel) return;
    if (detailBadge) detailBadge.textContent = rel.badge;
    if (detailTitle) detailTitle.textContent = rel.version;
    if (detailBuild) detailBuild.textContent = rel.build;
    if (detailDate) detailDate.textContent = rel.date;
    if (detailSize) detailSize.textContent = rel.size;
    if (detailNotes) {
      detailNotes.innerHTML = rel.notes.map(function (n) {
        return '<li>' + n + '</li>';
      }).join('');
    }

    if (nodesLayer) {
      var groups = nodesLayer.querySelectorAll('.curve-node');
      groups.forEach(function (g, i) {
        var selected = i === index;
        g.classList.toggle('is-selected', selected);
        var dot = g.querySelector('circle.node-dot');
        if (dot) dot.setAttribute('r', selected ? '8.5' : '6');
      });
    }
  }

  var CURVE_COORDS = [
    { x: 78, y: 218 },
    { x: 278, y: 184 },
    { x: 494, y: 134 },
    { x: 696, y: 86 },
    { x: 874, y: 36 }
  ];

  function renderCurveAndHistory(list) {
    if (!Array.isArray(list) || !list.length) return;
    releases = list;
    if (nodesLayer) {
      nodesLayer.innerHTML = '';
      var ns = 'http://www.w3.org/2000/svg';
      releases.forEach(function (rel, idx) {
        var g = document.createElementNS(ns, 'g');
        g.setAttribute('class', 'curve-node');
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        g.setAttribute('aria-label', 'Ver cambios de ' + rel.version);

        var halo = document.createElementNS(ns, 'circle');
        halo.setAttribute('class', 'node-halo');
        halo.setAttribute('cx', rel.x);
        halo.setAttribute('cy', rel.y);
        halo.setAttribute('r', '18');
        halo.setAttribute('fill', 'rgba(129,140,248,0.14)');

        var dot = document.createElementNS(ns, 'circle');
        dot.setAttribute('class', 'node-dot');
        dot.setAttribute('cx', rel.x);
        dot.setAttribute('cy', rel.y);
        dot.setAttribute('r', '6');

        var label = document.createElementNS(ns, 'text');
        label.setAttribute('x', rel.x);
        label.setAttribute('y', rel.y - 16);
        label.setAttribute('text-anchor', 'middle');
        label.textContent = rel.version;

        g.appendChild(halo);
        g.appendChild(dot);
        g.appendChild(label);
        g.addEventListener('click', function () { selectRelease(idx); });
        g.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            selectRelease(idx);
          }
        });
        nodesLayer.appendChild(g);
      });
      selectRelease(releases.length - 1);
    }

    if (historyList) {
      var fullList = window.__uaxFullHistory || releases.slice().reverse();
      historyList.innerHTML = fullList.map(function (rel) {
        var notesArr = Array.isArray(rel.notes) ? rel.notes : (Array.isArray(rel.changelog) ? rel.changelog : []);
        var cleanNotes = [];
        notesArr.forEach(function (rawNote) {
          String(rawNote).split('|').forEach(function (part) {
            var s = part.trim();
            if (s) cleanNotes.push(s);
          });
        });
        var verLabel = String(rel.version || '').startsWith('v') ? rel.version : ('v' + rel.version);
        var buildLabel = String(rel.build || ('Build ' + rel.versionCode));
        var dateLabel = String(rel.date || rel.releaseDate || '');
        return (
          '<div class="history-mini-card">' +
            '<div class="history-mini-card__head">' +
              '<strong>' + verLabel + (rel.badge ? ' · ' + rel.badge : '') + '</strong>' +
              '<span>' + buildLabel + (dateLabel ? ' · ' + dateLabel : '') + '</span>' +
            '</div>' +
            '<ul>' + cleanNotes.map(function (n) { return '<li>' + n + '</li>'; }).join('') + '</ul>' +
          '</div>'
        );
      }).join('');
    }
  }

  function hydrateLiveManifest() {
    fetch('/version.json', { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data || !data.version) return;
        var ver = String(data.version).replace(/^v/i, '');
        var buildNum = data.versionCode != null ? data.versionCode : 23;
        var sizeMB = data.sizeMB || '9.58';
        var relDate = data.releaseDate || '';

        var pillText = document.getElementById('hero-pill-text');
        if (pillText) pillText.textContent = 'v' + ver + ' · Build ' + buildNum;

        var heroDlBtn = document.getElementById('hero-download-btn');
        var heroDlLbl = document.getElementById('hero-download-label');
        if (heroDlLbl) heroDlLbl.textContent = 'Descargar APK v' + ver;
        if (heroDlBtn) {
          heroDlBtn.setAttribute('data-server-link', 'Descargando binario APK oficial (v' + ver + ' · ' + sizeMB + ' MB) desde el servidor.');
        }

        var cardDlBtn = document.getElementById('card-download-btn');
        var cardDlLbl = document.getElementById('card-download-label');
        if (cardDlLbl) cardDlLbl.textContent = 'Descargar uax-v' + ver + '.apk';
        if (cardDlBtn) {
          cardDlBtn.setAttribute('data-server-link', 'Descargando uax-v' + ver + '.apk (' + sizeMB + ' MB · Build ' + buildNum + ').');
        }

        var relVer = document.getElementById('rel-version');
        var relBuild = document.getElementById('rel-build');
        var relSize = document.getElementById('rel-size');
        var relDateEl = document.getElementById('rel-date');
        var relShaEl = document.getElementById('rel-sha');
        var relLogEl = document.getElementById('rel-changelog');

        if (relVer) relVer.textContent = 'v' + ver;
        if (relBuild) relBuild.textContent = 'Build ' + buildNum;
        if (relSize) relSize.textContent = sizeMB + ' MB';
        if (relDateEl && relDate) relDateEl.textContent = relDate;
        if (relShaEl && data.sha256) relShaEl.textContent = 'SHA-256: ' + data.sha256;

        if (relLogEl && Array.isArray(data.changelog) && data.changelog.length) {
          relLogEl.innerHTML = data.changelog.map(function (line) {
            return '<li>' + line + '</li>';
          }).join('');
        }

        if (Array.isArray(data.history) && data.history.length) {
          window.__uaxFullHistory = data.history.map(function (h, i) {
            return {
              version: 'v' + String(h.version || '').replace(/^v/i, ''),
              build: 'Build ' + (h.versionCode || ''),
              date: h.releaseDate || '',
              size: (h.sizeMB || sizeMB) + ' MB',
              badge: i === 0 ? 'Versión Activa' : 'Release Histórico',
              changelog: Array.isArray(h.changelog) ? h.changelog : []
            };
          });

          var top5 = data.history.slice(0, 5).reverse();
          var offset = CURVE_COORDS.length - top5.length;
          var liveCurve = top5.map(function (h, idx) {
            var pt = CURVE_COORDS[idx + offset] || CURVE_COORDS[CURVE_COORDS.length - 1];
            var notes = [];
            (Array.isArray(h.changelog) ? h.changelog : []).forEach(function (rawN) {
              String(rawN).split('|').forEach(function (part) {
                var t = part.trim();
                if (t) notes.push(t);
              });
            });
            return {
              version: 'v' + String(h.version || '').replace(/^v/i, ''),
              build: 'Build ' + (h.versionCode || ''),
              date: h.releaseDate || '',
              size: (h.sizeMB || sizeMB) + ' MB',
              x: pt.x,
              y: pt.y,
              badge: idx === top5.length - 1 ? 'Versión Activa' : 'Release Histórico',
              notes: notes.length ? notes : ['Actualización UAX publicada en servidor']
            };
          });

          renderCurveAndHistory(liveCurve);
          if (toggleHistoryBtn) {
            toggleHistoryBtn.textContent = 'Ver historial completo (' + data.history.length + ' versiones)';
          }
        }
      })
      .catch(function () {
        // Mantiene los datos estáticos de respaldo si falla la red
      });
  }

  renderCurveAndHistory(releases);
  hydrateLiveManifest();

  if (toggleHistoryBtn && historyList) {
    toggleHistoryBtn.addEventListener('click', function () {
      var isHidden = historyList.hasAttribute('hidden');
      if (isHidden) {
        historyList.removeAttribute('hidden');
        toggleHistoryBtn.textContent = 'Ocultar historial completo';
      } else {
        historyList.setAttribute('hidden', '');
        toggleHistoryBtn.textContent = 'Ver historial completo';
      }
    });
  }

  /* -------------------------------------------------------
     6. TOAST + COPIA SHA-256 + ENLACES DE SERVIDOR
     ------------------------------------------------------- */
  var toastEl = document.getElementById('uax-toast');
  var toastTimer = null;

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
    }, 3200);
  }

  var copyShaBtn = document.getElementById('copy-sha-btn');
  var shaEl = document.getElementById('rel-sha');
  if (copyShaBtn && shaEl) {
    copyShaBtn.addEventListener('click', function () {
      var raw = shaEl.textContent.replace(/^SHA-256:\s*/i, '').trim();
      try {
        var ta = document.createElement('textarea');
        ta.value = raw;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        copyShaBtn.textContent = '¡Copiado!';
        showToast('SHA-256 copiado al portapapeles.');
        setTimeout(function () { copyShaBtn.textContent = 'Copiar SHA'; }, 1800);
      } catch (err) {
        showToast('No se pudo copiar automáticamente.');
      }
    });
  }

  document.querySelectorAll('[data-server-link]').forEach(function (link) {
    link.addEventListener('click', function () {
      var msg = link.getAttribute('data-server-link');
      if (msg) showToast(msg);
    });
  });

  /* -------------------------------------------------------
     7. CANVAS DE PARTÍCULAS SUTILES EN EL HERO
     ------------------------------------------------------- */
  var canvas = document.getElementById('hero-canvas');
  if (canvas && !prefersReduced) {
    var ctx = canvas.getContext('2d');
    var particles = [];
    var w = 0;
    var h = 0;

    function resizeCanvas() {
      var rect = canvas.parentElement.getBoundingClientRect();
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      particles = [];
      var count = Math.min(44, Math.max(18, Math.floor(w / 30)));
      for (var i = 0; i < count; i++) {
        particles.push({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: (Math.random() - 0.5) * 0.28,
          vy: (Math.random() - 0.5) * 0.28,
          r: Math.random() * 1.6 + 0.6,
          a: Math.random() * 0.45 + 0.15
        });
      }
    }

    function drawFrame() {
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0) p.x = w;
        if (p.x > w) p.x = 0;
        if (p.y < 0) p.y = h;
        if (p.y > h) p.y = 0;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(165, 180, 252, ' + p.a + ')';
        ctx.fill();

        for (var j = i + 1; j < particles.length; j++) {
          var q = particles[j];
          var dx = p.x - q.x;
          var dy = p.y - q.y;
          var dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 120) {
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.strokeStyle = 'rgba(129, 140, 248, ' + ((1 - dist / 120) * 0.14) + ')';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      }
      window.requestAnimationFrame(drawFrame);
    }

    window.addEventListener('resize', resizeCanvas);
    window.onload = function () {
      resizeCanvas();
      drawFrame();
    };
    if (document.readyState === 'complete') {
      resizeCanvas();
      drawFrame();
    }
  }
})();
