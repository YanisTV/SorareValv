/* SorareValv — thème de Noël.
   Actif automatiquement du 1er décembre au 6 janvier.
   Forcer : ?noel=1 (activer) ou ?noel=0 (désactiver), mémorisé dans le navigateur.
   Le bouton ❄ en bas à gauche coupe ou relance la neige. */
(() => {
  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  const forced = params.get('noel');
  try {
    if (forced === '1' || forced === '0') localStorage.setItem('sv-noel', forced);
    if (forced === 'auto') localStorage.removeItem('sv-noel');
  } catch {}

  let stored = null;
  try { stored = localStorage.getItem('sv-noel'); } catch {}
  const now = new Date();
  const season = now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
  const active = stored === '1' || (stored !== '0' && season);
  if (!active) return;
  root.classList.add('noel');

  let snowOn = true;
  try { snowOn = localStorage.getItem('sv-snow') !== '0'; } catch {}

  const HAT = '<g class="noel-hat" transform="rotate(-12 22 4)">'
    + '<path class="noel-hat-red" d="M9 5 C12 -8 22 -15 37 -11 C33 -7 32 -1 34 5 Z"/>'
    + '<path class="noel-hat-shade" d="M24 5 C26 -3 30 -8 37 -11 C33 -7 32 -1 34 5 Z"/>'
    + '<rect class="noel-hat-fur" x="6" y="2" width="31" height="7" rx="3.5"/>'
    + '<circle class="noel-hat-fur" cx="38" cy="-11" r="3.8"/></g>';

  function decorate() {
    // Bonnet de Père Noël sur chaque logo (pas sur le dos des cartes).
    document.querySelectorAll('.sv-logo .sv-mark').forEach((svg) => {
      if (!svg.querySelector('.noel-hat')) svg.insertAdjacentHTML('beforeend', HAT);
    });

    // Badge « Joyeux Noël » dans la barre de l'accueil.
    const navRight = document.querySelector('.lp-nav-right');
    if (navRight && !navRight.querySelector('.noel-chip')) {
      navRight.insertAdjacentHTML('afterbegin', '<span class="noel-chip"><span aria-hidden="true">🎄</span>Joyeux Noël</span>');
    }
    const badge = document.querySelector('.lp-badge');
    if (badge && !badge.dataset.noel) {
      badge.dataset.noel = '1';
      badge.innerHTML = '<span aria-hidden="true">❄</span> VERSION 1.2 · ÉDITION NOËL';
    }

    // Guirlande lumineuse en haut de page.
    const lights = document.createElement('div');
    lights.className = 'noel-lights';
    lights.setAttribute('aria-hidden', 'true');
    document.body.appendChild(lights);
    const fillLights = () => {
      const count = Math.ceil(window.innerWidth / 46) + 1;
      if (lights.childElementCount === count) return;
      lights.innerHTML = '';
      for (let i = 0; i < count; i += 1) {
        const bulb = document.createElement('i');
        bulb.style.left = `${i * 46 + 23}px`;
        bulb.style.animationDelay = `${(i % 4) * -0.45}s`;
        lights.appendChild(bulb);
      }
    };
    fillLights();
    window.addEventListener('resize', fillLights);

    // Neige.
    const canvas = document.createElement('canvas');
    canvas.className = 'noel-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    let flakes = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    const appView = document.getElementById('app-view');

    const makeFlake = (anywhere) => ({
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : -10,
      r: 0.8 + Math.random() * 2.4,
      speed: 0.35 + Math.random() * 0.9,
      drift: Math.random() * Math.PI * 2,
      alpha: 0.35 + Math.random() * 0.55,
    });
    const resize = () => {
      // Sur téléphone, la barre d'adresse qui apparaît/disparaît change la hauteur à chaque défilement :
      // on ne recrée le canevas que si la largeur change ou si la hauteur change beaucoup.
      if (width && window.innerWidth === width && Math.abs(window.innerHeight - height) < 160) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.round(Math.min(150, width / 9));
      while (flakes.length < target) flakes.push(makeFlake(true));
      flakes.length = target;
    };
    let idle = 0;
    const tick = () => {
      ctx.clearRect(0, 0, width, height);
      // Pas de neige dans l'application sur téléphone : elle ralentit le défilement de la liste.
      if (appView && !appView.hidden && window.innerWidth <= 700) {
        frame = 0;
        idle = setTimeout(start, 1500);
        return;
      }
      ctx.fillStyle = '#fff';
      // Neige plus légère dans la galerie pour garder les chiffres lisibles.
      const inApp = appView && !appView.hidden;
      const shown = inApp ? Math.ceil(flakes.length * 0.4) : flakes.length;
      const fade = inApp ? 0.6 : 1;
      for (let i = 0; i < shown; i += 1) {
        const flake = flakes[i];
        flake.drift += 0.012;
        flake.y += flake.speed;
        flake.x += Math.sin(flake.drift) * 0.45;
        if (flake.y > height + 10) Object.assign(flake, makeFlake(false));
        ctx.globalAlpha = flake.alpha * fade;
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        ctx.fill();
      }
      frame = requestAnimationFrame(tick);
    };
    const start = () => { clearTimeout(idle); if (!frame && snowOn && !document.hidden) frame = requestAnimationFrame(tick); };
    const stop = () => { clearTimeout(idle); cancelAnimationFrame(frame); frame = 0; ctx.clearRect(0, 0, width, height); };
    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

    // Bouton pour couper / relancer la neige.
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'noel-toggle';
    const label = () => {
      toggle.textContent = '❄';
      toggle.classList.toggle('is-off', !snowOn);
      toggle.title = snowOn ? 'Arrêter la neige' : 'Faire tomber la neige';
      toggle.setAttribute('aria-label', toggle.title);
    };
    toggle.addEventListener('click', () => {
      snowOn = !snowOn;
      try { localStorage.setItem('sv-snow', snowOn ? '1' : '0'); } catch {}
      if (snowOn) start(); else stop();
      label();
    });
    label();
    document.body.appendChild(toggle);
    start();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', decorate);
  else decorate();
})();
