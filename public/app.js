const sessionMarker = document.querySelector('#server-session');
const loginView = document.querySelector('#login-view');
const appView = document.querySelector('#app-view');
const loadingView = document.querySelector('#loading-view');
const isConnected = sessionMarker?.dataset.connected === 'true';

if (isConnected) loadingView.hidden = false;
else loginView.hidden = false;
if (isConnected) startApp();

function startApp() {
  const createFootballTeam = () => ({ slots: { GK: null, DF: null, MD: null, FW: null, EXTRA: null }, mvp: null, captain: null });
  const createNbaTeam = () => ({ slots: { P1: null, P2: null, P3: null, P4: null, P5: null } });
  const state = {
    sport: 'FOOTBALL',
    cards: [],
    totalCount: 0,
    endCursor: null,
    hasNextPage: false,
    rarity: 'ALL',
    tier: 'ALL',
    edition: 'ALL',
    matchDay: 'ALL',
    position: 'GK',
    sort: 'stars-desc',
    loadAllSummariesForSort: false,
    requestId: 0,
    selectedSlug: null,
    pendingSlot: 'GK',
    addingCardSlug: null,
    scoreCache: new Map(),
    summaryCache: new Map(),
    summaryInFlight: new Map(),
    summaryPending: new Set(),
    summaryFailed: new Set(),
    teams: { FOOTBALL: createFootballTeam(), NBA: createNbaTeam() }
  };
  try {
    state.followedPlayers = new Set(JSON.parse(localStorage.getItem('sorarevalv-followed-players') || '[]'));
  } catch {
    state.followedPlayers = new Set();
  }

  const list = document.querySelector('#card-list');
  const detail = document.querySelector('#detail-panel');
  const search = document.querySelector('#search');
  const loadMore = document.querySelector('#load-more');
  const galleryError = document.querySelector('#gallery-error');
  const loadingRetry = document.querySelector('#loading-retry');
  const pitch = document.querySelector('#pitch');
  const GALLERY_RARITIES = ['common', 'limited', 'rare', 'super_rare', 'unique', 'custom_series'];
  const GALLERY_POSITIONS = {
    FOOTBALL: ['Goalkeeper', 'Defender', 'Midfielder', 'Forward', 'Coach', 'Unknown'],
    NBA: ['basketball_guard', 'basketball_forward', 'basketball_center', 'Unknown']
  };
  const SPLIT_ABOVE = 100;
  const PARALLEL_PAGES = 5;
  const STALE_LOAD = new Error('stale_load');

  // ---- Mobile : deux onglets (Mes cartes / Mon équipe), fiche joueur en plein écran, filtres repliés ----
  const mobileQuery = window.matchMedia('(max-width: 700px)');
  const isMobile = () => mobileQuery.matches;
  const galleryPanel = document.querySelector('.gallery-panel');
  const toast = document.querySelector('#m-toast');
  const viewScroll = { cards: 0, team: 0 };
  const CARDS_PAGE = 40;
  let toastTimer = 0;
  let toastAction = null;
  let cardsTimer = 0;
  let lastTouch = 0;
  let lastScroll = 0;
  const moreObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      moreObserver.disconnect();
      showMoreCards();
    }, { root: null, rootMargin: '700px 0px' })
    : null;

  document.querySelectorAll('#m-nav [data-mview]').forEach(button => button.addEventListener('click', () => setMobileView(button.dataset.mview)));
  document.querySelector('#m-filters').addEventListener('click', () => {
    const open = !galleryPanel.classList.contains('filters-open');
    galleryPanel.classList.toggle('filters-open', open);
    document.querySelector('#m-filters').setAttribute('aria-expanded', String(open));
  });
  document.querySelector('#m-position-chip').addEventListener('click', () => {
    state.position = 'ALL';
    document.querySelector('#position-filter').value = 'ALL';
    renderCards();
  });
  document.querySelector('#m-toast-action').addEventListener('click', () => {
    const run = toastAction;
    hideToast();
    run?.();
  });
  detail.addEventListener('click', event => {
    if (event.target.closest('[data-close-detail]')) { closeDetail(); return; }
    if (event.target.closest('[data-detail-add]') && state.detailCard) {
      const card = state.detailCard;
      closeDetail();
      addCard(card);
    }
  });
  window.addEventListener('popstate', () => { if (!detail.hidden) hideDetail(); });
  document.addEventListener('pointerdown', () => { lastTouch = performance.now(); }, { passive: true });
  window.addEventListener('scroll', () => { lastScroll = performance.now(); }, { passive: true });
  list.addEventListener('scroll', () => { lastScroll = performance.now(); }, { passive: true });
  mobileQuery.addEventListener?.('change', () => { if (!isMobile()) document.documentElement.classList.remove('sheet-open'); });

  function setMobileView(view) {
    const current = appView.dataset.mview || 'cards';
    if (current !== view) viewScroll[current] = window.scrollY;
    appView.dataset.mview = view;
    document.querySelectorAll('#m-nav [data-mview]').forEach(button => {
      const active = button.dataset.mview === view;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    hideToast();
    if (isMobile() && current !== view) window.scrollTo(0, viewScroll[view] || 0);
  }

  function showToast(message, action = null) {
    if (!isMobile() || appView.hidden) return;
    document.querySelector('#m-toast-text').textContent = message;
    const button = document.querySelector('#m-toast-action');
    button.hidden = !action;
    if (action) button.textContent = action.label;
    toastAction = action?.run || null;
    toast.hidden = false;
    toast.classList.remove('is-in');
    void toast.offsetWidth;
    toast.classList.add('is-in');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 4500 : 3200);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toast.hidden = true;
    toastAction = null;
  }

  // Data that arrives in the background (scores, summaries) refreshes the list at most every 150 ms,
  // and never while the visitor is touching or scrolling it (a rebuilt row would swallow the tap).
  function scheduleRenderCards() {
    if (cardsTimer) return;
    const run = () => {
      const now = performance.now();
      if (now - lastTouch < 450 || now - lastScroll < 250) {
        cardsTimer = setTimeout(run, 250);
        return;
      }
      cardsTimer = 0;
      renderCards();
    };
    cardsTimer = setTimeout(run, 150);
  }

  function showMoreCards() {
    state.renderLimit = (state.renderLimit || CARDS_PAGE) + CARDS_PAGE;
    renderCards();
  }

  function activeFilterCount() {
    let count = 0;
    if (state.position !== 'ALL') count++;
    if (state.tier !== 'ALL') count++;
    if (state.edition !== 'ALL') count++;
    if (state.matchDay !== 'ALL') count++;
    if (state.rarity !== 'ALL') count++;
    if (document.querySelector('#hide-dnp').checked) count++;
    if (document.querySelector('#followed-only').checked) count++;
    if (Number(document.querySelector('#min-stars').value || 0) > 0) count++;
    count += ['#min-score', '#max-score', '#min-l10', '#max-l10'].filter(selector => document.querySelector(selector).value !== '').length;
    return count;
  }

  function renderMobileFilterState() {
    const count = activeFilterCount();
    const badge = document.querySelector('#m-filters-count');
    badge.hidden = !count;
    badge.textContent = String(count);
    const chip = document.querySelector('#m-position-chip');
    chip.hidden = state.position === 'ALL';
    if (!chip.hidden) {
      const label = document.querySelector('#position-filter').selectedOptions[0]?.textContent || state.position;
      chip.innerHTML = `Poste : ${escapeHtml(label)} <span aria-hidden="true">✕</span>`;
      chip.setAttribute('aria-label', `Retirer le filtre de poste ${label}`);
    }
  }

  function setDetail(html) {
    detail.innerHTML = `<button type="button" class="detail-close" data-close-detail>← Retour</button>${html}`;
  }

  function openDetailSheet() {
    if (!isMobile()) return;
    document.documentElement.classList.add('sheet-open');
    detail.scrollTop = 0;
    hideToast();
    if (!history.state?.svDetail) history.pushState({ svDetail: true }, '');
  }

  function closeDetail() {
    if (isMobile() && history.state?.svDetail) history.back();
    else hideDetail();
  }

  const summaryQueue = [];
  let activeSummaries = 0;
  let summaryFilterTimer = null;
  loadingRetry.addEventListener('click', () => {
    loadingRetry.hidden = true;
    loadCards(true);
  });
  const summaryObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        summaryObserver.unobserve(entry.target);
        const card = state.cards.find(item => item.slug === entry.target.dataset.cardSlug);
        if (card?.playerSlug) {
          const key = scoreKey(card.playerSlug);
          if (!state.summaryCache.has(key) && !state.summaryFailed.has(key)) queueSummary(card, entry.target);
        }
      }
    }, { root: null, rootMargin: '100px 0px' })
    : null;

  // Last 5 games per player (mini chart), fetched only for rows that scroll into view.
  state.recent = new Map();
  state.recentFailed = new Set();
  const recentQueue = [];
  const recentInFlight = new Set();
  let activeRecent = 0;
  const recentObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        recentObserver.unobserve(entry.target);
        const slug = entry.target.dataset.playerSlug;
        if (slug) queueRecent(slug, state.sport);
      }
    }, { root: null, rootMargin: '150px 0px' })
    : null;

  function queueRecent(playerSlug, sport) {
    const key = scoreKey(playerSlug, sport);
    if (state.recent.has(key) || state.recentFailed.has(key) || recentInFlight.has(key)) return;
    recentInFlight.add(key);
    recentQueue.push({ playerSlug, sport, key });
    drainRecent();
  }

  function drainRecent() {
    while (activeRecent < 3 && recentQueue.length) {
      const task = recentQueue.shift();
      activeRecent++;
      fetch(`/api/recent?sport=${encodeURIComponent(task.sport)}&slug=${encodeURIComponent(task.playerSlug)}`)
        .then(response => response.ok ? response.json() : Promise.reject())
        .then(data => state.recent.set(task.key, data.games || []))
        .catch(() => state.recentFailed.add(task.key))
        .finally(() => {
          recentInFlight.delete(task.key);
          activeRecent--;
          if (task.sport === state.sport) {
            // Update only this player's cells; a full re-render per answer would be wasteful.
            list.querySelectorAll('.gallery-row').forEach(row => {
              if (row.dataset.playerSlug !== task.playerSlug) return;
              const holder = row.querySelector('.l5-bars');
              if (holder) holder.outerHTML = recentBarsMarkup(state.recent.get(task.key), task.sport);
            });
          }
          drainRecent();
        });
    }
  }

  document.querySelectorAll('.sport-tab').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.sport === state.sport) return;
    state.sport = button.dataset.sport;
    appView.hidden = true;
    loadingView.hidden = false;
    state.cards = [];
    state.totalCount = 0;
    state.endCursor = null;
    state.hasNextPage = false;
    state.rarity = 'ALL';
    state.tier = 'ALL';
    state.edition = 'ALL';
    state.matchDay = 'ALL';
    state.pendingSlot = state.sport === 'FOOTBALL' ? firstEmptyFootballSlot(state.teams.FOOTBALL) : null;
    state.position = state.pendingSlot ? positionForSlot(state.pendingSlot) : 'ALL';
    state.sort = 'stars-desc';
    state.loadAllSummariesForSort = false;
    state.selectedSlug = null;
    search.value = '';
    resetFilterControls();
    setActiveSport();
    renderPositionOptions();
    syncPositionToPendingSlot();
    renderTierOptions();
    hideDetail();
    renderTeam();
    loadCards(true);
  }));

  search.addEventListener('input', renderCards);
  document.querySelector('#available-only').addEventListener('change', renderCards);
  document.querySelector('#hide-dnp').addEventListener('change', renderCards);
  document.querySelector('#followed-only').addEventListener('change', renderCards);
  document.querySelector('#star-budget').addEventListener('change', renderCards);
  document.querySelector('#position-filter').addEventListener('change', event => { state.position = event.target.value; renderCards(); });
  document.querySelector('#tier-filter').addEventListener('change', event => { state.tier = event.target.value; renderCards(); });
  document.querySelector('#edition-filter').addEventListener('change', event => { state.edition = event.target.value; renderCards(); });
  document.querySelector('#match-day-filter').addEventListener('change', event => { state.matchDay = event.target.value; renderCards(); });
  document.querySelector('#reco-open').addEventListener('click', () => openRecommendation());
  document.querySelector('#reco-close').addEventListener('click', () => { document.querySelector('#reco-panel').hidden = true; });
  document.querySelector('#reco-day').addEventListener('change', () => renderRecommendation());
  document.querySelector('#reco-apply').addEventListener('click', () => applyRecommendation());
  document.querySelector('#sort-select').addEventListener('change', event => {
    state.sort = event.target.value;
    state.loadAllSummariesForSort = isMetricSort(state.sort);
    renderSortHeaders();
    renderCards();
    if (state.loadAllSummariesForSort) ensureSummariesForLoaded();
  });
  document.querySelectorAll('.sort-header').forEach(button => button.addEventListener('click', () => {
    const key = button.dataset.sortKey;
    const currentColumn = sortColumn(state.sort);
    const direction = currentColumn === key && state.sort.endsWith('-desc') ? 'asc' : 'desc';
    if (key === 'name') state.sort = `name-${direction}`;
    else if (key === 'position') state.sort = `position-${direction}`;
    else if (key === 'stars') state.sort = `stars-${direction}`;
    else if (key === 'projection') state.sort = `projection-${direction}`;
    else if (key === 'l5') state.sort = `l5-${direction}`;
    else if (key === 'l5total') state.sort = `l5total-${direction}`;
    else if (key === 'l10Aa') state.sort = `l10aa-${direction}`;
    else state.sort = `${state.sport === 'NBA' ? 'l10' : 'ds'}-${direction}`;
    state.loadAllSummariesForSort = isMetricSort(state.sort);
    document.querySelector('#sort-select').value = state.sort;
    renderSortHeaders();
    renderCards();
    if (state.loadAllSummariesForSort) ensureSummariesForLoaded();
  }));
  document.querySelector('#min-stars').addEventListener('change', renderCards);
  ['#min-score', '#max-score', '#min-l10', '#max-l10'].forEach(selector => {
    document.querySelector(selector).addEventListener('input', () => {
      renderCards();
      clearTimeout(summaryFilterTimer);
      if (hasScoreRange()) summaryFilterTimer = setTimeout(ensureSummariesForLoaded, 350);
    });
  });
  document.querySelector('#reset-filters').addEventListener('click', () => {
    state.rarity = 'ALL';
    state.tier = 'ALL';
    state.edition = 'ALL';
    state.matchDay = 'ALL';
    state.position = 'ALL';
    state.sort = 'stars-desc';
    state.loadAllSummariesForSort = false;
    resetFilterControls();
    renderPositionOptions();
    syncPositionToPendingSlot();
    renderTierOptions();
    renderRarityFilters();
    renderCards();
  });
  document.querySelector('#refresh').addEventListener('click', () => {
    appView.hidden = true;
    loadingView.hidden = false;
    state.cards = [];
    state.endCursor = null;
    state.hasNextPage = false;
    state.rarity = 'ALL';
    state.selectedSlug = null;
    search.value = '';
    hideDetail();
    state.freshGallery = true;
    loadCards(true);
  });
  loadMore.addEventListener('click', () => loadCards(false));
  document.querySelector('#clear-team').addEventListener('click', () => {
    state.teams[state.sport] = state.sport === 'FOOTBALL' ? createFootballTeam() : createNbaTeam();
    state.pendingSlot = state.sport === 'FOOTBALL' ? 'GK' : null;
    syncPositionToPendingSlot();
    setTeamMessage(state.sport === 'FOOTBALL'
      ? 'Équipe vidée · poste gardien sélectionné. La galerie affiche uniquement les gardiens.'
      : 'Équipe vidée. Ajoute des cartes depuis la galerie.');
    renderTeam();
    renderCards();
  });
  document.querySelector('#logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      search.focus();
    }
  });

  setActiveSport();
  renderPositionOptions();
  renderSortHeaders();
  renderTeam();
  loadCards(true);

  function currentTeam() { return state.teams[state.sport]; }
  function followKey(card) { return `${state.sport}:${card.playerSlug || card.slug}`; }
  function countFollowedPlayers() { return [...state.followedPlayers].filter(key => key.startsWith(`${state.sport}:`)).length; }
  function scoreKey(playerSlug, sport = state.sport) { return `${sport}:${playerSlug}`; }

  function setActiveSport() {
    document.querySelectorAll('.sport-tab').forEach(button => {
      const active = button.dataset.sport === state.sport;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    const football = state.sport === 'FOOTBALL';
    document.querySelector('#builder-mode').textContent = football ? 'Football · Arcade' : 'Basketball · Set';
    document.querySelector('#m-nav-team-ico').textContent = football ? '⚽' : '🏀';
    document.querySelector('#reco-title').textContent = football ? 'Lineup recommandée' : 'Lineup du soir';
    document.querySelector('#reco-sub').textContent = football
      ? 'Les 5 meilleurs choix et le capitaine selon le score prévu'
      : 'Les 5 meilleurs joueurs du soir dans le budget de 16 ★';
    document.querySelector('#reco-panel').hidden = true;
    state.recommendation = null;
    document.querySelector('#recent-column').dataset.label = football ? 'L5 AA' : 'L5 SCORE';
    document.querySelector('#secondary-column').dataset.label = football ? 'L5 DS' : 'L10';
    document.querySelector('#l10-aa-column').hidden = !football;
    document.querySelector('#l5-total-column').hidden = !football;
    document.querySelector('.gallery-panel').classList.toggle('sport-nba', !football);
    document.querySelectorAll('.l10-aa-cell').forEach(cell => { cell.hidden = !football; });
    document.querySelector('#l10-min-wrap span').textContent = football ? 'L10 AA min' : 'L10 min';
    document.querySelector('#l10-max-wrap span').textContent = football ? 'L10 AA max' : 'L10 max';
    document.querySelector('#stars-summary').hidden = football;
    document.querySelector('#star-budget-wrap').hidden = football;
    document.querySelector('#captain-summary').hidden = !football;
    document.querySelector('#basketball-slots').hidden = football;
    pitch.classList.toggle('football-pitch', football);
    pitch.classList.toggle('basketball-pitch', !football);
    pitch.querySelectorAll('.football-slot').forEach(slot => { slot.hidden = !football; });
  }

  // The gallery is read in several slices at the same time (one per rarity, and per position for the
  // big rarities) instead of one page after another. The slices are checked against the card count;
  // if they do not add up, the gallery is read again the plain way.

  async function fetchGalleryPage(sport, { after = null, rarity = null, position = null } = {}) {
    const params = new URLSearchParams({ sport });
    if (after) params.set('after', after);
    if (rarity) params.set('rarity', rarity);
    if (position) params.set('position', position);
    const response = await fetch(`/api/cards?${params}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || data.error || 'gallery_unavailable');
    return data;
  }

  function addGalleryCards(sport, cards, seen) {
    for (const card of cards) {
      if (seen.has(card.slug)) continue;
      seen.add(card.slug);
      state.cards.push(card);
      if (card.playerSlug) state.summaryCache.set(scoreKey(card.playerSlug, sport), card.summary || null);
    }
  }

  function showGalleryProgress() {
    const loaded = state.cards.length;
    const total = Math.max(state.totalCount || 0, loaded);
    document.querySelector('#card-count').textContent = total.toLocaleString('fr-FR');
    document.querySelector('#loaded-count').textContent = `Chargement… ${loaded.toLocaleString('fr-FR')} / ${total.toLocaleString('fr-FR')}`;
    updateLoading(5 + (loaded / Math.max(total, 1)) * 90,
      'Chargement des cartes, matchs et scores L5…',
      `${loaded.toLocaleString('fr-FR')} / ${total.toLocaleString('fr-FR')} cartes`);
    if (!appView.hidden) scheduleRenderCards();
  }

  async function loadCards(reset) {
    const requestId = ++state.requestId;
    const sport = state.sport;
    const fresh = state.freshGallery;
    state.freshGallery = false;
    const alive = () => requestId === state.requestId && sport === state.sport;
    galleryError.hidden = true;
    loadMore.disabled = true;
    loadMore.hidden = true;
    if (reset) {
      loadingRetry.hidden = true;
      updateLoading(2, 'Connexion à Sorare…', 'Préparation de ta galerie');
      state.cards = [];
      state.totalCount = 0;
      state.endCursor = null;
      state.hasNextPage = false;
      list.innerHTML = '<div class="loading-detail"><div><div class="spinner"></div>Lecture de ta galerie…</div></div>';
      document.querySelector('#loaded-count').textContent = 'Chargement de toutes tes cartes…';
    } else {
      loadMore.textContent = 'Chargement des cartes restantes…';
      state.backgroundLoading = true;
      galleryPanel.classList.add('is-syncing');
    }
    try {
      if (reset) {
        let complete = false;
        try {
          complete = await loadGalleryInSlices(sport, fresh, alive);
        } catch (error) {
          if (error === STALE_LOAD || !alive()) return;
          if (error.message === 'not_connected') throw error;
          console.warn('Lecture par tranches impossible :', error.message);
        }
        if (!alive()) return;
        if (!complete) {
          console.warn('Galerie lue par tranches incomplète : lecture page par page.');
          state.cards = [];
          state.endCursor = null;
          state.hasNextPage = false;
          await loadGalleryPages(sport, alive);
        }
      } else await loadGalleryPages(sport, alive);
      if (!alive()) return;
      state.backgroundLoading = false;
      galleryPanel.classList.remove('is-syncing');
      renderGalleryControls();
      renderCards();
      if (hasScoreRange() || state.loadAllSummariesForSort) ensureSummariesForLoaded();
      if (!document.querySelector('#reco-panel').hidden) openRecommendation({ scroll: false });
      document.querySelector('#card-count').textContent = Math.max(state.totalCount || 0, state.cards.length).toLocaleString('fr-FR');
      document.querySelector('#loaded-count').textContent = `${state.cards.length.toLocaleString('fr-FR')} sur ${Math.max(state.totalCount || 0, state.cards.length).toLocaleString('fr-FR')} cartes chargées`;
      loadMore.hidden = true;
      loadMore.innerHTML = 'Charger la suite <span>↓</span>';
      updateLoading(100, 'Cartes et données des joueurs chargées.', `${state.cards.length.toLocaleString('fr-FR')} cartes · scores L5 prêts`);
      if (appView.hidden) {
        loadingView.hidden = true;
        appView.hidden = false;
        window.scrollTo(0, 0);
      }
    } catch (error) {
      if (!alive() || error === STALE_LOAD) return;
      state.backgroundLoading = false;
      galleryPanel.classList.remove('is-syncing');
      if (!appView.hidden) {
        renderGalleryControls();
        renderCards();
        galleryError.textContent = error.message === 'not_connected'
          ? 'Ta session Sorare a expiré. Reconnecte-toi pour charger le reste de tes cartes.'
          : `Chargement interrompu à ${state.cards.length.toLocaleString('fr-FR')} / ${state.totalCount.toLocaleString('fr-FR')} cartes. Touche « Charger la suite » pour reprendre.`;
        galleryError.hidden = false;
        loadMore.innerHTML = 'Charger la suite <span>↓</span>';
        loadMore.hidden = !state.hasNextPage;
        return;
      }
      updateLoading(Math.min(95, Number(document.querySelector('#loading-percent').textContent.replace('%', '')) || 0),
        error.message === 'not_connected' ? 'Ta session Sorare a expiré. Reconnecte-toi.' : 'Le chargement a été interrompu.',
        `${state.cards.length.toLocaleString('fr-FR')} cartes reçues · tu peux réessayer`);
      loadingRetry.hidden = false;
    } finally {
      if (requestId === state.requestId) loadMore.disabled = false;
    }
  }

  // Plain reading: one page after another (used to resume, or when the slices do not add up).
  async function loadGalleryPages(sport, alive) {
    const seen = new Set(state.cards.map(card => card.slug));
    while (true) {
      if (!alive()) return;
      const data = await fetchGalleryPage(sport, { after: state.endCursor });
      if (!alive()) return;
      if (data.hasNextPage && (!data.cards.length || !data.endCursor || data.endCursor === state.endCursor)) {
        throw new Error('Sorare a renvoyé une page vide ou un curseur répété. Réessaie dans quelques instants.');
      }
      addGalleryCards(sport, data.cards, seen);
      state.totalCount = data.totalCount;
      state.endCursor = data.endCursor;
      state.hasNextPage = data.hasNextPage;
      showGalleryProgress();
      if (!state.hasNextPage) return;
    }
  }

  // Returns true when every card of the gallery was read.
  async function loadGalleryInSlices(sport, fresh, loadAlive) {
    // Once one slice fails, the others stop adding cards (the gallery is then read page by page).
    let failed = false;
    const alive = () => !failed && loadAlive();
    const seen = new Set();
    const rarityTotals = new Map();
    let expected = null;
    let active = 0;
    const waiting = [];
    const page = options => new Promise((resolve, reject) => {
      const run = () => {
        active++;
        fetchGalleryPage(sport, options).then(resolve, reject).finally(() => {
          active--;
          waiting.shift()?.();
        });
      };
      if (active < PARALLEL_PAGES) run();
      else waiting.push(run);
    });
    const progress = () => {
      const sum = [...rarityTotals.values()].reduce((total, value) => total + value, 0);
      state.totalCount = expected ?? sum;
      showGalleryProgress();
    };
    const add = (cards, sliceSeen) => {
      if (!alive()) throw STALE_LOAD;
      for (const card of cards) sliceSeen.add(card.slug);
      addGalleryCards(sport, cards, seen);
      progress();
    };
    // Reads a slice to its end; when `first` is given, its cards are already added and reading resumes after it.
    const readSlice = async (options, first, sliceSeen) => {
      let data = first || await page(options);
      if (!alive()) throw STALE_LOAD;
      if (!first) add(data.cards, sliceSeen);
      while (data.hasNextPage) {
        const cursor = data.endCursor;
        if (!cursor) throw new Error('Sorare a renvoyé une page sans curseur. Réessaie dans quelques instants.');
        data = await page({ ...options, after: cursor });
        if (!alive()) throw STALE_LOAD;
        if (data.hasNextPage && (!data.cards.length || data.endCursor === cursor)) {
          throw new Error('Sorare a renvoyé une page vide ou un curseur répété. Réessaie dans quelques instants.');
        }
        add(data.cards, sliceSeen);
      }
    };

    const countParams = new URLSearchParams({ sport });
    if (fresh) countParams.set('fresh', '1');
    const counting = fetch(`/api/cards-count?${countParams}`)
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (Number.isFinite(data?.totalCount)) {
          expected = data.totalCount;
          progress();
        }
      })
      .catch(() => {});
    // After ↻ the server first forgets the pages it kept, then the slices are read again.
    if (fresh) await counting;

    const reading = Promise.all(GALLERY_RARITIES.map(async rarity => {
      const first = await page({ rarity });
      if (!alive()) throw STALE_LOAD;
      rarityTotals.set(rarity, first.totalCount || 0);
      const sliceSeen = new Set();
      add(first.cards, sliceSeen);
      if (!first.hasNextPage) return;
      if (first.totalCount > SPLIT_ABOVE) {
        await Promise.all(GALLERY_POSITIONS[sport].map(position => readSlice({ rarity, position }, null, sliceSeen)));
        if (sliceSeen.size >= first.totalCount) return;
      }
      // Small rarity, or positions that do not cover every card: read this rarity page after page.
      await readSlice({ rarity }, first, sliceSeen);
    }));
    try {
      await reading;
    } catch (error) {
      failed = true;
      throw error;
    }
    await counting;
    if (!loadAlive()) return true;
    const sum = [...rarityTotals.values()].reduce((total, value) => total + value, 0);
    state.totalCount = expected ?? sum;
    state.endCursor = null;
    state.hasNextPage = false;
    return seen.size >= state.totalCount;
  }

  function renderGalleryControls() {
    renderRarityFilters();
    renderTierOptions();
    renderMatchDayOptions();
  }

  function updateLoading(percent, message, count) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    document.querySelector('#loading-percent').textContent = `${value}%`;
    document.querySelector('#loading-orbit-percent').textContent = `${value}%`;
    document.querySelector('.loading-meter').setAttribute('aria-valuenow', String(value));
    document.querySelector('#loading-meter-fill').style.width = `${value}%`;
    document.querySelector('#loading-message').textContent = message;
    document.querySelector('#loading-count').textContent = count;
    const ring = document.querySelector('#ld-progress');
    if (ring) ring.style.strokeDashoffset = String(100 - value);
    const steps = [...document.querySelectorAll('.ld-steps li')];
    steps.forEach((step, index) => {
      const at = Number(step.dataset.at);
      const next = steps[index + 1] ? Number(steps[index + 1].dataset.at) : Infinity;
      step.classList.toggle('is-done', value >= next || value >= 100);
      step.classList.toggle('is-active', value >= at && value < next && value < 100);
    });
  }

  function renderRarityFilters() {
    const container = document.querySelector('#rarity-filters');
    const rarities = [...new Set(state.cards.map(card => card.rarity).filter(Boolean))];
    container.innerHTML = '';
    for (const rarity of ['ALL', ...rarities]) {
      const button = document.createElement('button');
      button.className = `filter-chip${state.rarity === rarity ? ' active' : ''}`;
      if (rarity === 'ALL') button.textContent = 'Toutes raretés';
      else button.innerHTML = `<i class="rarity-dot ${rarityClass(rarity)}"></i>${escapeHtml(rarityLabel(rarity))}`;
      button.addEventListener('click', () => {
        state.rarity = rarity;
        renderRarityFilters();
        renderCards();
      });
      container.append(button);
    }
  }

  function renderPositionOptions() {
    const select = document.querySelector('#position-filter');
    const options = state.sport === 'FOOTBALL'
      ? [['ALL', 'Tous les postes'], ['GK', 'Gardien'], ['DEF', 'Défenseur'], ['MID', 'Milieu'], ['FWD', 'Attaquant'], ['EXTRA', 'Extra (hors gardien)']]
      : [['ALL', 'Tous les postes'], ['GUARD', 'Garde'], ['FORWARD', 'Ailier'], ['CENTER', 'Pivot']];
    select.innerHTML = options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    if (!options.some(([value]) => value === state.position)) state.position = 'ALL';
    select.value = state.position;
    const football = state.sport === 'FOOTBALL';
    document.querySelector('#l10-min-wrap').hidden = !football;
    document.querySelector('#l10-max-wrap').hidden = !football;
    document.querySelectorAll('#sort-select option[value^="l10-"]').forEach(option => { option.disabled = football; });
    document.querySelectorAll('#sort-select option[value^="l10aa-"]').forEach(option => { option.disabled = !football; });
    document.querySelectorAll('#sort-select option[value^="ds-"]').forEach(option => { option.disabled = !football; });
    if ((football && state.sort.startsWith('l10-')) || (!football && (state.sort.startsWith('ds-') || state.sort.startsWith('l10aa-')))) {
      state.sort = 'stars-desc';
      document.querySelector('#sort-select').value = state.sort;
    }
    renderSortHeaders();
  }

  function renderSortHeaders() {
    const activeColumn = sortColumn(state.sort);
    document.querySelectorAll('.sort-header').forEach(button => {
      const label = button.dataset.label || button.textContent.trim();
      button.dataset.label = label;
      const active = button.dataset.sortKey === activeColumn;
      const direction = state.sort.endsWith('-asc') ? '↑' : '↓';
      button.innerHTML = `${escapeHtml(label)}<span class="sort-indicator" aria-hidden="true">${active ? direction : '↕'}</span>`;
      if (active) button.setAttribute('aria-sort', state.sort.endsWith('-asc') ? 'ascending' : 'descending');
      else button.removeAttribute('aria-sort');
    });
  }

  function syncPositionToPendingSlot() {
    if (state.sport !== 'FOOTBALL' || !state.pendingSlot) return;
    state.position = positionForSlot(state.pendingSlot);
    const select = document.querySelector('#position-filter');
    if (select.querySelector(`option[value="${state.position}"]`)) select.value = state.position;
  }

  function renderTierOptions() {
    const select = document.querySelector('#tier-filter');
    const tiers = [...new Set(state.cards.map(card => card.tier).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'fr'));
    if (state.tier !== 'ALL' && !tiers.includes(state.tier)) state.tier = 'ALL';
    select.innerHTML = `<option value="ALL">Tous les tiers</option>${tiers.map(tier => `<option value="${escapeHtml(tier)}">${escapeHtml(tierLabel(tier))}</option>`).join('')}`;
    select.value = state.tier;
    renderEditionOptions();
  }

  // Edition filter: by finish (Shiny / Holo / Standard) or by collection (Divination, Glitch…).
  function renderEditionOptions() {
    const select = document.querySelector('#edition-filter');
    const editions = state.cards.map(card => parseEdition(card.edition)).filter(Boolean);
    const count = list => list.reduce((map, key) => map.set(key, (map.get(key) || 0) + 1), new Map());
    const finishes = count(editions.map(edition => edition.finish).filter(Boolean));
    const collections = count(editions.map(edition => edition.collection));
    const finishOptions = ['shiny', 'holo', 'standard'].filter(key => finishes.has(key))
      .map(key => `<option value="finish:${key}">${FINISH_LABELS[key]} · ${finishes.get(key)}</option>`).join('');
    const collectionOptions = [...collections].sort((a, b) => b[1] - a[1])
      .map(([name, total]) => `<option value="col:${escapeHtml(name)}">${escapeHtml(name)} · ${total}</option>`).join('');
    const values = [...finishes.keys()].map(key => `finish:${key}`).concat([...collections.keys()].map(name => `col:${name}`));
    if (state.edition !== 'ALL' && !values.includes(state.edition)) state.edition = 'ALL';
    select.innerHTML = `<option value="ALL">Toutes éditions</option>${finishOptions ? `<optgroup label="Finition">${finishOptions}</optgroup>` : ''}${collectionOptions ? `<optgroup label="Collection">${collectionOptions}</optgroup>` : ''}`;
    select.value = state.edition;
  }

  function matchesEdition(card) {
    if (state.edition === 'ALL') return true;
    const edition = parseEdition(card.edition);
    if (!edition) return false;
    const [kind, value] = state.edition.split(/:(.*)/);
    return kind === 'finish' ? edition.finish === value : edition.collection === value;
  }

  function renderMatchDayOptions() {
    const select = document.querySelector('#match-day-filter');
    const days = new Map();
    for (const card of state.cards) {
      if (!card.matchDate) continue;
      const key = localDateKey(card.matchDate);
      if (!key) continue;
      const entry = days.get(key) || { count: 0, timestamp: Date.parse(card.matchDate) };
      entry.count++;
      days.set(key, entry);
    }
    if (state.matchDay !== 'ALL' && !days.has(state.matchDay)) state.matchDay = 'ALL';
    const options = [...days.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp).map(([key, day]) => {
      const label = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(day.timestamp));
      return `<option value="${key}">${escapeHtml(label)} · ${day.count}</option>`;
    }).join('');
    select.innerHTML = `<option value="ALL">Tous les jours de match</option>${options}`;
    select.value = state.matchDay;
  }

  function resetFilterControls() {
    document.querySelector('#available-only').checked = true;
    document.querySelector('#hide-dnp').checked = false;
    document.querySelector('#position-filter').value = 'ALL';
    document.querySelector('#followed-only').checked = false;
    document.querySelector('#tier-filter').value = 'ALL';
    document.querySelector('#edition-filter').value = 'ALL';
    document.querySelector('#match-day-filter').value = 'ALL';
    document.querySelector('#sort-select').value = state.sort;
    document.querySelector('#min-stars').value = '0';
    ['#min-score', '#max-score', '#min-l10', '#max-l10'].forEach(selector => { document.querySelector(selector).value = ''; });
  }

  function hasScoreRange() {
    return ['#min-score', '#max-score', '#min-l10', '#max-l10'].some(selector => document.querySelector(selector).value !== '');
  }

  // NBA Set: 16 stars for 5 cards. The next card may use what is left, minus the cheapest
  // possible card for each slot still to fill after it.
  function starBudget() {
    if (state.sport !== 'NBA' || !document.querySelector('#star-budget').checked) return null;
    const members = Object.values(currentTeam().slots).filter(Boolean);
    const slotsLeft = 5 - members.length;
    if (slotsLeft <= 0) return null;
    const used = members.reduce((sum, member) => sum + (Number(member.stars) || 0), 0);
    const inTeam = new Set(members.map(member => member.playerSlug));
    const candidates = state.cards.filter(card => !inTeam.has(card.playerSlug)).map(card => Number(card.stars) || 0);
    const cheapest = candidates.length ? Math.min(...candidates) : 0;
    const remaining = MAX_TEAM_STARS - used;
    return { used, remaining, slotsLeft, maxStars: Math.max(0, remaining - (slotsLeft - 1) * cheapest) };
  }

  function renderBudgetNote(budget) {
    const note = document.querySelector('#budget-note');
    note.hidden = !budget;
    if (!budget) return;
    note.classList.toggle('over', budget.remaining < 0);
    note.textContent = budget.remaining < 0
      ? `Budget dépassé : ${format(budget.used)} / ${MAX_TEAM_STARS} ★`
      : `Budget : ${format(budget.remaining)} ★ restantes pour ${budget.slotsLeft} joueur${budget.slotsLeft > 1 ? 's' : ''} · cartes jusqu’à ${format(budget.maxStars)} ★ affichées`;
  }

  function isMetricSort(sort) {
    return /^(l10aa|l5total|l5|ds|l10)-/.test(sort);
  }

  function ensureSummariesForLoaded() {
    for (const card of state.cards) if (card.playerSlug) queueSummary(card, null);
  }

  function renderCards() {
    clearTimeout(cardsTimer);
    cardsTimer = 0;
    renderMobileFilterState();
    document.querySelector('#followed-count').textContent = String(countFollowedPlayers());
    const term = search.value.trim().toLocaleLowerCase('fr');
    const availableOnly = document.querySelector('#available-only').checked;
    const hideDnp = document.querySelector('#hide-dnp').checked;
    const minStars = Number(document.querySelector('#min-stars').value || 0);
    const minScore = numberOrNull(document.querySelector('#min-score').value);
    const maxScore = numberOrNull(document.querySelector('#max-score').value);
    const minL10 = numberOrNull(document.querySelector('#min-l10').value);
    const maxL10 = numberOrNull(document.querySelector('#max-l10').value);
    const selectedDay = document.querySelector('#match-day-filter').value;
    const selectedPlayers = new Set(Object.values(currentTeam().slots).filter(Boolean).map(member => member.playerSlug));
    const budget = starBudget();
    const filtered = state.cards.filter(card => {
      if (budget && Number(card.stars || 0) > budget.maxStars + 1e-9 && !selectedPlayers.has(card.playerSlug)) return false;
      const matchesText = !term || card.name.toLocaleLowerCase('fr').includes(term);
      const scores = (card.playerSlug && state.scoreCache.get(scoreKey(card.playerSlug))) || (card.playerSlug && state.summaryCache.get(scoreKey(card.playerSlug))) || card.summary || null;
      const score = scores?.l5 == null ? null : Number(scores.l5);
      const currentL10 = state.sport === 'FOOTBALL' ? scores?.l10Aa : scores?.l10;
      const l10 = currentL10 == null ? null : Number(currentL10);
      const stars = card.stars == null ? null : Number(card.stars);
      const matchesPosition = state.position === 'ALL' || positionMatches(card, state.position, state.sport);
      const matchesTier = (state.tier === 'ALL' || card.tier === state.tier) && matchesEdition(card);
      const matchesDay = selectedDay === 'ALL' || (card.matchDate && localDateKey(card.matchDate) === selectedDay);
      const matchesAvailability = !availableOnly || !selectedPlayers.has(card.playerSlug);
      const matchesDnp = !hideDnp || String(card.tier || '').toUpperCase() !== 'DNP';
      const matchesFollowed = !document.querySelector('#followed-only').checked || state.followedPlayers.has(followKey(card));
      const matchesStars = minStars <= 0 || (stars != null && stars >= minStars);
      const matchesL5 = (minScore == null || score == null || score >= minScore) && (maxScore == null || score == null || score <= maxScore);
      const matchesL10 = (minL10 == null || l10 == null || l10 >= minL10) && (maxL10 == null || l10 == null || l10 <= maxL10);
      return matchesText && (state.rarity === 'ALL' || card.rarity === state.rarity) && matchesPosition && matchesTier && matchesDay && matchesAvailability && matchesDnp && matchesFollowed && matchesStars && matchesL5 && matchesL10;
    });
    filtered.sort((a, b) => compareCards(a, b, state.sort, state));
    // Only the first rows are built; more are added when the visitor reaches the end of the list.
    const signature = [state.sport, term, availableOnly, hideDnp, minStars, minScore, maxScore, minL10, maxL10, selectedDay, state.rarity, state.position, state.tier, state.edition, state.sort, document.querySelector('#followed-only').checked].join('|');
    const filtersChanged = signature !== state.renderSignature;
    if (filtersChanged) {
      state.renderSignature = signature;
      state.renderLimit = CARDS_PAGE;
    }
    moreObserver?.disconnect();
    if (filtersChanged && isMobile() && !appView.hidden) {
      const top = list.getBoundingClientRect().top;
      if (top < 0) window.scrollTo(0, window.scrollY + top - 140);
    }
    if (!filtered.length) {
      const noFollowedPlayers = document.querySelector('#followed-only').checked && countFollowedPlayers() === 0;
      list.innerHTML = `<div class="empty-list">${noFollowedPlayers ? 'Aucun joueur suivi pour le moment. Clique sur ◇ dans une ligne pour garder un joueur sous la main.' : term && state.hasNextPage ? 'Aucun résultat dans les cartes chargées. Charge la suite pour étendre la recherche.' : 'Aucune carte ne correspond à ces filtres.'}</div>`;
      document.querySelector('#search-hint').textContent = `0 / ${state.cards.length} chargées`;
      renderBudgetNote(budget);
      loadMore.hidden = noFollowedPlayers || !state.hasNextPage;
      return;
    }
    document.querySelector('#search-hint').textContent = `${filtered.length} affichées / ${state.cards.length} chargées`;
    renderBudgetNote(budget);
    const fragment = document.createDocumentFragment();
    filtered.slice(0, state.renderLimit || CARDS_PAGE).forEach(card => {
      const row = document.createElement('div');
      row.className = 'gallery-row';
      row.draggable = true;
      row.dataset.cardSlug = card.slug;
      const initials = card.name.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
      const positions = card.positions || [];
      const key = card.playerSlug ? scoreKey(card.playerSlug) : '';
      const scores = (key && state.scoreCache.get(key)) || (key && state.summaryCache.get(key)) || card.summary || null;
      const pending = key && (state.summaryPending.has(key) || state.summaryInFlight.has(key));
      const failed = key && state.summaryFailed.has(key);
      const recent = scores?.l5 == null ? pending ? '…' : '—' : format(scores.l5);
      const secondary = state.sport === 'FOOTBALL'
        ? scores?.dsL5 == null ? pending ? '…' : '—' : format(scores.dsL5)
        : scores?.l10 == null ? pending ? '…' : '—' : format(scores.l10);
      const l10Aa = state.sport === 'FOOTBALL' && scores?.l10Aa != null ? format(scores.l10Aa) : '—';
      const starsMarkup = renderStars(card.stars, 'player-stars');
      const forecast = buildValvForecast(card, scores, state.sport);
      const forecastMarkup = forecast ? `<span class="valv-forecast ${forecast.level}" title="${escapeHtml(forecast.explanation)}"><strong>${Math.round(forecast.center)}</strong><small><i class="confidence-dots" aria-hidden="true"></i>${forecast.label}</small></span>` : '<span class="valv-forecast unavailable">—</span>';
      const confidenceMarkup = forecast ? `<span class="forecast-grade grade-${forecast.grade.toLowerCase()}" title="${escapeHtml(forecast.explanation)}">${forecast.grade}</span>` : '<span class="forecast-grade unavailable">—</span>';
      const matchSide = card.matchSide === 'HOME' ? '<span class="venue-home" title="Joue à domicile">H</span>' : card.matchSide === 'AWAY' ? '<span class="venue-away" title="Joue à l’extérieur">A</span>' : '—';
      const l10AaHidden = state.sport === 'NBA' ? 'hidden' : '';
      const nextGame = card.match?.home ? matchMetaMarkup(card) : card.matchDate
        ? `<span class="player-next-game">${escapeHtml(formatMatchBadge(card.matchDate))}${card.matchHomeTeam ? ` · ${escapeHtml(card.matchHomeTeam)}${card.matchAwayTeam ? `–${escapeHtml(card.matchAwayTeam)}` : ''}` : ''}</span>`
        : '<span class="player-next-game no-match">Pas de match annoncé</span>';
      const alreadyInTeam = Object.values(currentTeam().slots).some(member => member?.playerSlug === card.playerSlug);
      const isFollowed = state.followedPlayers.has(followKey(card));
      row.innerHTML = `<div class="player-main"><button type="button" class="player-row${state.selectedSlug === card.playerSlug ? ' selected' : ''}" aria-label="Afficher la fiche de ${escapeHtml(card.name)}"><span class="player-avatar">${avatarMarkup(initials, card.avatarUrl || card.imageUrl)}</span><span class="player-info"><span class="player-name-line"><span class="player-name">${escapeHtml(card.name)}</span>${bonusMarkup(card.edition)}</span><span class="player-meta">${isCommon(card.rarity) ? '' : `<span class="rarity-tag ${rarityClass(card.rarity)}"><i class="rarity-dot ${rarityClass(card.rarity)}"></i>${escapeHtml(card.rarity ? rarityLabel(card.rarity) : 'Carte')}</span><span class="meta-separator">·</span>`}<span>${escapeHtml(tierLabel(card.tier || 'Sorare'))}</span></span>${nextGame}</span></button><button type="button" class="follow-toggle${isFollowed ? ' is-followed' : ''}" aria-pressed="${isFollowed}" title="${isFollowed ? 'Retirer des joueurs suivis' : 'Ajouter aux joueurs suivis'}" aria-label="${isFollowed ? 'Ne plus suivre' : 'Suivre'} ${escapeHtml(card.name)}">${isFollowed ? '◆' : '◇'}</button></div><span class="position-cell" data-label="Poste">${escapeHtml(positions.map(shortPosition).join('/ ') || '—')}</span><span class="stars-cell" data-label="Étoiles">${starsMarkup}</span><span class="score-cell projection-cell" data-label="Prévu">${forecastMarkup}</span><span class="score-cell grade-cell" data-label="Note">${confidenceMarkup}</span><span class="match-cell">${matchCellMarkup(card)}</span><span class="score-cell l5-total-cell" data-label="L5" ${state.sport === 'NBA' ? 'hidden' : ''}>${l5TotalMarkup(scores)}</span><span class="score-cell form-cell l5-cell" data-label="${state.sport === 'FOOTBALL' ? 'L5 AA' : 'L5'}">${recentBarsMarkup(key ? state.recent.get(key) : null, state.sport)}<span class="l5-value">${recent}</span></span><span class="score-cell form-cell l10-aa-cell" ${l10AaHidden}>${l10Aa}</span><span class="score-cell form-cell secondary-score" data-label="${state.sport === 'FOOTBALL' ? 'L5 DS' : 'L10'}">${secondary}</span><span class="score-cell venue-cell">${matchSide}</span><button type="button" class="add-card${alreadyInTeam ? ' already-in-team' : ''}" title="${alreadyInTeam ? 'Déjà dans l’équipe' : 'Ajouter à l’équipe'}" aria-label="${alreadyInTeam ? 'Déjà dans l’équipe' : `Ajouter ${escapeHtml(card.name)} à l’équipe}`}" ${alreadyInTeam ? 'disabled' : ''}>${alreadyInTeam ? '✓' : '+'}</button>`;
      if (failed) row.classList.add('summary-failed');
      row.dataset.playerSlug = card.playerSlug || '';
      row.querySelector('.player-row').addEventListener('click', () => selectPlayer(card));
      row.querySelector('.follow-toggle').addEventListener('click', event => {
        event.stopPropagation();
        const key = followKey(card);
        if (state.followedPlayers.has(key)) state.followedPlayers.delete(key);
        else state.followedPlayers.add(key);
        try { localStorage.setItem('sorarevalv-followed-players', JSON.stringify([...state.followedPlayers])); } catch {}
        renderCards();
      });
      row.querySelector('.add-card').addEventListener('click', () => addCard(card));
      row.addEventListener('dragstart', event => {
        event.dataTransfer.setData('text/plain', card.slug);
        event.dataTransfer.effectAllowed = 'copy';
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      fragment.append(row);
      if (key && recentObserver && !state.recent.has(key) && !state.recentFailed.has(key)) recentObserver.observe(row);
      const needsSummary = card.playerSlug && !state.summaryCache.has(key) && !state.summaryFailed.has(key);
      if (card.playerSlug && summaryObserver && needsSummary) summaryObserver.observe(row);
    });
    const remaining = filtered.length - Math.min(filtered.length, state.renderLimit || CARDS_PAGE);
    let more = null;
    if (remaining > 0) {
      more = document.createElement('button');
      more.type = 'button';
      more.className = 'show-more-cards';
      more.textContent = `Afficher plus · encore ${remaining.toLocaleString('fr-FR')} carte${remaining > 1 ? 's' : ''}`;
      more.addEventListener('click', showMoreCards);
      fragment.append(more);
    }
    list.replaceChildren(fragment);
    if (more && moreObserver) moreObserver.observe(more);
    loadMore.hidden = !state.hasNextPage;
  }

  function queueSummary(card, row) {
    const sport = state.sport;
    const key = scoreKey(card.playerSlug, sport);
    if (state.summaryCache.has(key) || state.summaryInFlight.has(key) || state.summaryPending.has(key) || state.summaryFailed.has(key)) return;
    state.summaryPending.add(key);
    row?.querySelectorAll('.form-cell').forEach(cell => { cell.textContent = '…'; });
    summaryQueue.push({ card, sport, key });
    drainSummaryQueue();
  }

  function drainSummaryQueue() {
    while (activeSummaries < 2 && summaryQueue.length) {
      const task = summaryQueue.shift();
      activeSummaries++;
      getQuickSummary(task.card, task.sport)
        .catch(() => state.summaryFailed.add(task.key))
        .finally(() => {
          state.summaryPending.delete(task.key);
          activeSummaries--;
          if (task.sport === state.sport) scheduleRenderCards();
          drainSummaryQueue();
        });
    }
  }

  async function getQuickSummary(card, sport = state.sport) {
    const key = scoreKey(card.playerSlug, sport);
    if (state.summaryCache.has(key)) return state.summaryCache.get(key);
    if (state.summaryInFlight.has(key)) return state.summaryInFlight.get(key);
    const request = (async () => {
      const response = await fetch(`/api/summary?sport=${encodeURIComponent(sport)}&slug=${encodeURIComponent(card.playerSlug)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'summary_unavailable');
      state.summaryCache.set(key, data);
      state.summaryFailed.delete(key);
      const team = state.teams[sport];
      Object.values(team.slots).forEach(member => {
        if (member?.playerSlug === card.playerSlug && member.scores) member.scores = { ...member.scores, ...data };
      });
      if (sport === state.sport) {
        scheduleRenderCards();
        renderTeam();
      }
      return data;
    })();
    state.summaryInFlight.set(key, request);
    try { return await request; }
    finally { state.summaryInFlight.delete(key); }
  }

  async function getPlayerScores(card, sport = state.sport) {
    const key = scoreKey(card.playerSlug, sport);
    const cached = state.scoreCache.get(key);
    if (cached) return cached;
    if (state.scoreCache.has(key)) return null;
    const response = await fetch(`/api/player?sport=${encodeURIComponent(sport)}&slug=${encodeURIComponent(card.playerSlug)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'scores_unavailable');
    const summary = await getQuickSummary(card, sport).catch(() => null);
    const fullScores = { ...data, l10: summary?.l10 ?? null, l10Aa: summary?.l10Aa ?? null };
    state.scoreCache.set(key, fullScores);
    if (sport === state.sport) {
      scheduleRenderCards();
      renderTeam();
    }
    return fullScores;
  }

  async function selectPlayer(card) {
    if (!card.playerSlug) return;
    const sport = state.sport;
    state.selectedSlug = card.playerSlug;
    state.detailCard = card;
    const token = state.detailToken = (state.detailToken || 0) + 1;
    const stale = () => sport !== state.sport || state.selectedSlug !== card.playerSlug || token !== state.detailToken;
    if (!isMobile()) renderCards();
    detail.hidden = false;
    detail.classList.remove('empty-detail');
    setDetail(`<div class="detail-content"><div class="eyebrow">FICHE JOUEUR</div><h2>${escapeHtml(card.name)}</h2></div><div class="loading-detail"><div><div class="spinner"></div>Chargement des scores…</div></div>`);
    openDetailSheet();
    try {
      const scores = await getPlayerScores(card, sport);
      if (stale()) return;
      if (scores) {
        renderDetail(card, scores);
        loadPlayerSchedule(card, sport, scores);
      }
      else setDetail(`<div class="detail-content"><div class="eyebrow">FICHE JOUEUR</div><h2>${escapeHtml(card.name)}</h2><p class="insufficient">Les scores de ce joueur ne sont pas disponibles pour le moment.</p></div>${detailActions(card)}`);
    } catch {
      if (stale()) return;
      setDetail(`<div class="detail-content"><div class="eyebrow">FICHE JOUEUR</div><h2>${escapeHtml(card.name)}</h2><p class="insufficient">Les scores de ce joueur ne sont pas disponibles pour le moment. Tu peux réessayer en le sélectionnant à nouveau.</p></div>${detailActions(card)}`);
    }
  }

  function detailActions(card) {
    const inTeam = Object.values(currentTeam().slots).some(member => member?.playerSlug === card.playerSlug);
    return `<div class="detail-actions"><button type="button" class="detail-add" data-detail-add ${inTeam ? 'disabled' : ''}>${inTeam ? '✓ Déjà dans ton équipe' : '+ Ajouter à mon équipe'}</button></div>`;
  }

  async function loadPlayerSchedule(card, sport, scores) {
    try {
      const response = await fetch(`/api/schedule?sport=${encodeURIComponent(sport)}&slug=${encodeURIComponent(card.playerSlug)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'schedule_unavailable');
      if (sport !== state.sport || state.selectedSlug !== card.playerSlug) return;
      renderGameDaySelector(scores.games || [], data.games || [], sport);
    } catch {
      if (sport !== state.sport || state.selectedSlug !== card.playerSlug) return;
      renderGameDaySelector(scores.games || [], [], sport, true);
    }
  }

  function renderGameDaySelector(history, upcoming, sport, scheduleUnavailable = false) {
    const select = detail.querySelector('#game-day-select');
    const display = detail.querySelector('#game-day-display');
    if (!select || !display) return;
    const futureGames = upcoming.filter(game => game.date).sort((a, b) => new Date(a.date) - new Date(b.date));
    const pastGames = history.filter(game => game.date).sort((a, b) => new Date(b.date) - new Date(a.date));
    const choices = [
      ...futureGames.map((game, index) => ({ kind: 'upcoming', game, key: `upcoming-${game.id || index}` })),
      ...pastGames.map((game, index) => ({ kind: 'history', game, key: `history-${game.id || index}` }))
    ];
    if (!choices.length) {
      select.innerHTML = '<option>Aucun match disponible</option>';
      select.disabled = true;
      display.innerHTML = `<div class="schedule-empty">${scheduleUnavailable ? 'Calendrier Sorare indisponible pour le moment.' : 'Aucun match à venir ou historique disponible.'}</div>`;
      return;
    }
    const formatDay = date => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(date));
    const formatTime = date => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(date));
    const groups = `${futureGames.length ? `<optgroup label="Prochains matchs">${choices.filter(choice => choice.kind === 'upcoming').map(choice => optionMarkupFrom(choice, formatDay, formatTime)).join('')}</optgroup>` : ''}${pastGames.length ? `<optgroup label="Derniers matchs">${choices.filter(choice => choice.kind === 'history').map(choice => optionMarkupFrom(choice, formatDay, formatTime)).join('')}</optgroup>` : ''}`;
    select.innerHTML = groups;
    select.disabled = false;
    const renderChoice = () => {
      const choice = choices.find(item => item.key === select.value) || choices[0];
      display.innerHTML = renderGameDayCard(choice.game, choice.kind, sport);
    };
    select.value = choices[0].key;
    select.addEventListener('change', renderChoice);
    renderChoice();
  }

  function optionMarkupFrom(choice, formatDay, formatTime) {
    const status = choice.kind === 'upcoming' ? 'À venir' : 'Joué';
    return `<option value="${escapeHtml(choice.key)}">${status} · ${escapeHtml(formatDay(choice.game.date))} · ${escapeHtml(formatTime(choice.game.date))}</option>`;
  }

  function renderGameDayCard(game, kind, sport) {
    const date = new Date(game.date);
    const day = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
    const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(date);
    const matchup = `${game.homeTeam || 'Équipe domicile'}  vs  ${game.awayTeam || 'Équipe extérieure'}`;
    const score = kind === 'history'
      ? sport === 'FOOTBALL'
        ? `<strong class="game-score">AA ${format(game.score)}${game.ds == null ? '' : ` · DS ${format(game.ds)}`}</strong>`
        : `<strong class="game-score">Score Sorare ${format(game.score)}</strong>`
      : game.projectedScore == null ? '<strong class="game-score">Score prévu indisponible</strong>' : `<strong class="game-score">Projection Sorare ${format(game.projectedScore)}</strong>`;
    const stats = sport === 'NBA' && kind === 'history' && game.stats?.length
      ? `<div class="game-stat-chips">${game.stats.slice(0, 5).map(item => `<span>${escapeHtml(String(item.stat).replaceAll('_', ' ').toLowerCase())} <b>${format(item.value)}</b></span>`).join('')}</div>`
      : '';
    const fixture = game.fixture || (game.gameWeek != null ? `Gameweek ${game.gameWeek}` : game.competition) || (kind === 'upcoming' ? 'Match à venir' : 'Match terminé');
    return `<div class="game-day-card"><div class="game-day-meta"><span class="game-state ${kind}">${kind === 'upcoming' ? 'À VENIR' : 'TERMINÉ'}</span><span>${escapeHtml(fixture)}</span></div><div class="game-day-time"><b>${escapeHtml(day)}</b><span>${escapeHtml(time)}</span></div><div class="game-matchup">${escapeHtml(matchup)}</div>${score}${stats}</div>`;
  }

  async function addCard(card, requestedSlot = null) {
    if (!card.playerSlug) return;
    if (state.addingCardSlug) {
      setTeamMessage('Ajout en cours · attends la fin avant de choisir le joueur suivant.');
      return;
    }
    const sport = state.sport;
    const team = currentTeam();
    if (Object.values(team.slots).some(member => member?.playerSlug === card.playerSlug)) {
      setTeamMessage(`${card.name} est déjà dans l’équipe.`);
      return;
    }
    const slot = requestedSlot || chooseSlot(card);
    if (!slot) return;
    if (state.sport === 'FOOTBALL' && !canPlay(card, slot)) {
      setTeamMessage(`${card.name} ne correspond pas au poste ${slotLabel(slot)}.`);
      state.pendingSlot = slot;
      syncPositionToPendingSlot();
      renderTeam();
      renderCards();
      return;
    }
    if (team.slots[slot]) {
      setTeamMessage(`L’emplacement ${slotLabel(slot)} est déjà pris. Retire le joueur avant de le remplacer.`);
      return;
    }
    if (sport === 'NBA') {
      const used = Object.values(team.slots).filter(Boolean).reduce((sum, member) => sum + (Number(member.stars) || 0), 0);
      if (used + (Number(card.stars) || 0) > MAX_TEAM_STARS + 1e-9) {
        setTeamMessage(`${card.name} ferait passer l’équipe à ${format(used + (Number(card.stars) || 0))} ★, au-dessus de ${MAX_TEAM_STARS} ★.`);
        return;
      }
    }
    state.addingCardSlug = card.playerSlug;
    setTeamMessage(`Récupération des scores de ${card.name}…`);
    try {
      const scores = await getPlayerScores(card, sport);
      const member = { ...card, scores };
      team.slots[slot] = member;
      state.addingCardSlug = null;
      if (sport === state.sport) {
        if (sport === 'FOOTBALL') {
          state.pendingSlot = firstEmptyFootballSlot(team);
          if (state.pendingSlot) syncPositionToPendingSlot();
          else {
            state.position = 'ALL';
            document.querySelector('#position-filter').value = 'ALL';
          }
          setTeamMessage(state.pendingSlot
            ? `${card.name} ajouté · prochain poste : ${slotLabel(state.pendingSlot)}.`
            : `${card.name} ajouté · équipe complète.`);
        } else {
          state.pendingSlot = null;
          setTeamMessage(`${card.name} ajouté · tu peux encore compléter l’équipe.`);
        }
      }
      renderTeam();
      if (sport === state.sport) renderCards();
    } catch {
      const member = { ...card, scores: null };
      team.slots[slot] = member;
      state.addingCardSlug = null;
      if (sport === state.sport) {
        if (sport === 'FOOTBALL') {
          state.pendingSlot = firstEmptyFootballSlot(team);
          if (state.pendingSlot) syncPositionToPendingSlot();
          else {
            state.position = 'ALL';
            document.querySelector('#position-filter').value = 'ALL';
          }
        } else state.pendingSlot = null;
        setTeamMessage(state.pendingSlot
          ? `Carte ajoutée sans scores · prochain poste : ${slotLabel(state.pendingSlot)}.`
          : `Carte ajoutée, mais Sorare n’a pas fourni les scores. La projection reste incomplète.`);
      }
      renderTeam();
      if (sport === state.sport) renderCards();
    }
  }

  function chooseSlot(card) {
    const team = currentTeam();
    if (state.sport === 'NBA') {
      if (state.pendingSlot && !team.slots[state.pendingSlot]) return state.pendingSlot;
      const free = Object.keys(team.slots).find(key => !team.slots[key]) || null;
      if (!free) setTeamMessage('Équipe complète · retire un joueur pour en ajouter un autre.');
      return free;
    }
    // Football: the selected position first, otherwise the first free slot this card can play.
    if (state.pendingSlot && !team.slots[state.pendingSlot] && canPlay(card, state.pendingSlot)) return state.pendingSlot;
    const slot = ['GK', 'DF', 'MD', 'FW', 'EXTRA'].find(key => !team.slots[key] && canPlay(card, key));
    if (!slot) {
      setTeamMessage(Object.values(team.slots).every(Boolean)
        ? 'Équipe complète · retire un joueur pour en ajouter un autre.'
        : `Plus de place pour ${card.name} : son poste est déjà pris. Retire un joueur ou choisis un autre poste.`);
    }
    return slot || null;
  }

  function canPlay(card, slot) {
    if (slot === 'EXTRA') return !isGoalkeeper(card);
    if (slot === 'GK') return isGoalkeeper(card);
    if (slot === 'DF') return hasPosition(card, 'DEFENDER');
    if (slot === 'MD') return hasPosition(card, 'MIDFIELDER');
    if (slot === 'FW') return hasPosition(card, 'FORWARD');
    return false;
  }

  function handleDrop(event, slot) {
    event.preventDefault();
    const slug = event.dataTransfer.getData('text/plain');
    const card = state.cards.find(item => item.slug === slug);
    if (card) addCard(card, slot);
  }

  function attachSlotHandlers(slot) {
    slot.addEventListener('click', event => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      const key = slot.dataset.slot;
      const member = currentTeam().slots[key];
      if (action === 'remove') {
        currentTeam().slots[key] = null;
        if (currentTeam().captain === member?.slug) currentTeam().captain = null;
        if (state.sport === 'FOOTBALL') {
          state.pendingSlot = firstEmptyFootballSlot(currentTeam());
          if (state.pendingSlot) syncPositionToPendingSlot();
        }
        setTeamMessage(state.pendingSlot
          ? `${member.name} retiré · prochain poste : ${slotLabel(state.pendingSlot)}.`
          : `${member.name} retiré de l’équipe.`);
        renderTeam();
        renderCards();
        return;
      }
      if (action === 'captain') {
        const team = currentTeam();
        team.captain = team.captain === member?.slug ? null : member?.slug || null;
        setTeamMessage(team.captain
          ? `${member.name} est capitaine · son score compte +50 %.`
          : `${member.name} n’est plus capitaine.`);
        renderTeam();
        return;
      }
      if (!member) {
        state.pendingSlot = key;
        syncPositionToPendingSlot();
        const roleNames = { GK: 'gardiens', DF: 'défenseurs', MD: 'milieux', FW: 'attaquants', EXTRA: 'joueurs de champ' };
        setTeamMessage(state.sport === 'FOOTBALL'
          ? `Poste ${slotLabel(key)} sélectionné · la galerie affiche uniquement les ${roleNames[key] || 'joueurs compatibles'}.`
          : `Emplacement ${slotLabel(key)} sélectionné. Clique sur + dans la galerie ou dépose une carte ici.`);
        renderTeam();
        renderCards();
        if (isMobile()) {
          viewScroll.cards = 0;
          setMobileView('cards');
          showToast(state.sport === 'FOOTBALL' ? `Poste ${slotLabel(key)} · touche + sur un joueur pour l’ajouter.` : 'Touche + sur un joueur pour l’ajouter.');
        }
      }
    });
    slot.addEventListener('dragover', event => { event.preventDefault(); slot.classList.add('drop-hover'); });
    slot.addEventListener('dragleave', () => slot.classList.remove('drop-hover'));
    slot.addEventListener('drop', event => { slot.classList.remove('drop-hover'); handleDrop(event, slot.dataset.slot); });
  }

  function setMeter(selector, ratio, over) {
    const bar = document.querySelector(selector);
    if (!bar) return;
    bar.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
    bar.classList.toggle('over', Boolean(over));
  }

  function firstMember() { return Object.values(currentTeam().slots).find(Boolean) || null; }

  function renderTeam() {
    const football = state.sport === 'FOOTBALL';
    if (!football) {
      const wrapper = document.querySelector('#basketball-slots');
      wrapper.innerHTML = '';
      for (const key of Object.keys(currentTeam().slots)) {
        const slot = document.createElement('button');
        slot.type = 'button';
        slot.className = 'player-slot nba-slot';
        slot.dataset.slot = key;
        slot.setAttribute('aria-label', `Emplacement ${key.slice(1)}`);
        wrapper.append(slot);
      }
    }
    const slots = [...pitch.querySelectorAll('.player-slot')];
    slots.forEach(slot => {
      const key = slot.dataset.slot;
      const member = currentTeam().slots[key];
      slot.hidden = football ? key.startsWith('P') : !key.startsWith('P');
      slot.classList.toggle('football-slot', football);
      slot.classList.toggle('filled', Boolean(member));
      const nextFootballSlot = firstEmptyFootballSlot(currentTeam());
      slot.classList.toggle('selected-slot', state.pendingSlot === key || (!state.pendingSlot && key === nextFootballSlot));
      slot.disabled = false;
      slot.title = !member ? `Choisir ${slotLabel(key)} · filtrer la galerie par poste.` : '';
      slot.innerHTML = member ? renderSlotMember(member) : `<span class="slot-plus">+</span><span class="slot-label">${escapeHtml(slotLabel(key))}</span>`;
      if (!slot.dataset.bound) {
        attachSlotHandlers(slot);
        slot.dataset.bound = 'true';
      }
    });

    const members = Object.values(currentTeam().slots).filter(Boolean);
    const factor = member => football && member.slug === currentTeam().captain ? CAPTAIN_BONUS : 1;
    const projectionValues = members.map(member => { const value = prediction(member); return value === null ? null : value * factor(member); }).filter(value => value !== null);
    const projection = projectionValues.reduce((sum, value) => sum + value, 0);
    const projectionMissing = projectionValues.length < members.length;
    document.querySelector('#team-projection').textContent = members.length
      ? `${format(projection)}${projectionMissing ? ' +' : ''}`
      : '—';
    const forecasts = members.map(member => memberPrediction(member))
      .filter(Boolean)
      .map(pred => ({ center: pred.totalCenter, low: pred.totalLow, high: pred.totalHigh }));
    renderPitchPrediction(members);
    const valvMissing = forecasts.length < members.length;
    const valvNode = document.querySelector('#team-valv');
    const valvRange = document.querySelector('#team-valv-range');
    if (forecasts.length) {
      const sum = key => forecasts.reduce((total, forecast) => total + forecast[key], 0);
      valvNode.textContent = `${format(sum('center'))}${valvMissing ? ' +' : ''}`;
      valvRange.textContent = `${format(sum('low'))}–${format(sum('high'))}`;
    } else {
      valvNode.textContent = '—';
      valvRange.textContent = '';
    }
    document.querySelector('#team-count').textContent = `${members.length} / 5`;
    const navCount = document.querySelector('#m-nav-team');
    if (navCount.textContent !== `${members.length}/5`) {
      navCount.textContent = `${members.length}/5`;
      navCount.classList.toggle('is-full', members.length === 5);
      navCount.classList.remove('is-bump');
      void navCount.offsetWidth;
      navCount.classList.add('is-bump');
    }
    const captainMember = football ? members.find(member => member.slug === currentTeam().captain) : null;
    document.querySelector('#captain-summary').hidden = !football;
    document.querySelector('#team-captain').textContent = captainMember ? captainMember.name : 'Aucun';
    document.querySelector('#team-captain-hint').textContent = captainMember ? 'score × 1,5 (+50 %)' : 'clique sur C sur une carte';
    setMeter('#team-count-bar', members.length / 5, false);
    document.querySelector('#stars-summary').hidden = football;
    if (!football) {
      // Basketball Set: the 5 cards may total at most 16 stars.
      const stars = members.reduce((sum, member) => sum + (Number(member.stars) || 0), 0);
      const starsNode = document.querySelector('#team-stars');
      starsNode.textContent = `${format(stars)} / ${MAX_TEAM_STARS}`;
      starsNode.classList.toggle('over-cap', stars > MAX_TEAM_STARS);
      setMeter('#team-stars-bar', stars / MAX_TEAM_STARS, stars > MAX_TEAM_STARS);
    }
    document.querySelector('#basketball-slots').hidden = football;
    pitch.classList.toggle('football-pitch', football);
    pitch.classList.toggle('basketball-pitch', !football);
  }

  // ---- Lineup recommandée / lineup du soir ----------------------------------------------
  // Each card is worth its score prévu × (1 + card bonus). Football also gets the best captain (+50 %).
  // NBA: 5 different players, at most 16 stars.

  function recoDays() {
    const now = Date.now();
    const days = new Map();
    for (const card of state.cards) {
      const time = Date.parse(card.matchDate || '');
      if (!time || time < now) continue;
      const key = localDateKey(card.matchDate);
      const entry = days.get(key) || { key, time, players: new Set() };
      entry.time = Math.min(entry.time, time);
      if (card.playerSlug) entry.players.add(card.playerSlug);
      days.set(key, entry);
    }
    return [...days.values()].sort((a, b) => a.time - b.time);
  }

  function openRecommendation({ scroll = true } = {}) {
    const football = state.sport === 'FOOTBALL';
    const select = document.querySelector('#reco-day');
    const previous = scroll ? '' : select.value;
    const days = recoDays();
    const dayLabel = time => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' }).format(new Date(time));
    const todayKey = localDateKey(new Date().toISOString());
    const options = days.map(day => `<option value="${day.key}">${escapeHtml(day.key === todayKey ? `Ce soir (${dayLabel(day.time)})` : dayLabel(day.time))} · ${day.players.size} joueur${day.players.size > 1 ? 's' : ''}</option>`).join('');
    select.innerHTML = (football ? '<option value="ALL">Tous les prochains matchs</option>' : '') + options;
    // NBA: the first evening with enough players for a full lineup. Football: the whole upcoming round.
    const firstFull = days.find(day => day.players.size >= 5) || days[0];
    select.value = football ? 'ALL' : firstFull ? firstFull.key : '';
    if (previous && [...select.options].some(option => option.value === previous)) select.value = previous;
    document.querySelector('#reco-heading').textContent = football ? 'Lineup recommandée' : 'Lineup du soir';
    document.querySelector('#reco-panel').hidden = false;
    renderRecommendation();
    if (scroll) document.querySelector('#reco-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function recoCandidates(dayKey) {
    const now = Date.now();
    const sport = state.sport;
    const best = new Map();
    for (const card of state.cards) {
      if (!card.playerSlug || !card.matchDate) continue;
      const time = Date.parse(card.matchDate);
      if (!time || time < now) continue;
      if (dayKey !== 'ALL' && localDateKey(card.matchDate) !== dayKey) continue;
      const scores = memberScores(card);
      const forecast = buildValvForecast(card, scores, sport);
      if (!forecast || forecast.center <= 0) continue;
      const cardPercent = cardBonus(card.edition)?.percent || 0;
      const candidate = {
        card, forecast, cardPercent,
        base: forecast.center,
        value: forecast.center * (1 + cardPercent / 100),
        stars: Number(card.stars) || 0,
        l10: numberOrNull(scores.l10) ?? numberOrNull(scores.l5) ?? 0
      };
      // Football: one card per player is enough. NBA: keep the best card for each star count,
      // a cheaper card of the same player can fit the budget better.
      const key = sport === 'NBA' ? `${card.playerSlug}:${candidate.stars}` : card.playerSlug;
      const current = best.get(key);
      if (!current || candidate.value > current.value) best.set(key, candidate);
    }
    return [...best.values()].sort((a, b) => b.value - a.value);
  }

  function bestNbaLineup(candidates) {
    const pick = [];
    const used = new Set();
    let best = null;
    let visits = 0;
    const suffixTop = (from, count) => {
      let sum = 0;
      let taken = 0;
      for (let i = from; i < candidates.length && taken < count; i += 1) {
        if (used.has(candidates[i].card.playerSlug)) continue;
        sum += candidates[i].value;
        taken += 1;
      }
      return taken < count ? -Infinity : sum;
    };
    const search = (from, total, stars) => {
      if (++visits > 400000) return;
      if (pick.length === 5) {
        if (!best || total > best.total) best = { total, picks: [...pick] };
        return;
      }
      if (best && total + suffixTop(from, 5 - pick.length) <= best.total) return;
      for (let i = from; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        if (used.has(candidate.card.playerSlug) || stars + candidate.stars > MAX_TEAM_STARS + 1e-9) continue;
        if (best && total + candidate.value + suffixTop(i + 1, 4 - pick.length) <= best.total) break;
        pick.push(candidate);
        used.add(candidate.card.playerSlug);
        search(i + 1, total + candidate.value, stars + candidate.stars);
        pick.pop();
        used.delete(candidate.card.playerSlug);
      }
    };
    search(0, 0, 0);
    return best;
  }

  function bestFootballLineup(candidates) {
    const byPosition = slot => candidates.filter(item => canPlay(item.card, slot)).slice(0, 8);
    const pools = { GK: byPosition('GK'), DF: byPosition('DF'), MD: byPosition('MD'), FW: byPosition('FW'), EXTRA: candidates.filter(item => canPlay(item.card, 'EXTRA')).slice(0, 14) };
    const order = ['GK', 'DF', 'MD', 'FW', 'EXTRA'];
    let best = null;
    const chosen = {};
    const used = new Set();
    const search = depth => {
      if (depth === order.length) {
        const picks = order.map(slot => ({ slot, ...chosen[slot] }));
        const captain = picks.reduce((top, item) => (item.base > top.base ? item : top), picks[0]);
        const total = picks.reduce((sum, item) => sum + item.value, 0) + captain.base * (CAPTAIN_BONUS - 1);
        if (!best || total > best.total) best = { total, picks, captain: captain.card.slug };
        return;
      }
      const slot = order[depth];
      for (const candidate of pools[slot]) {
        if (used.has(candidate.card.playerSlug)) continue;
        chosen[slot] = candidate;
        used.add(candidate.card.playerSlug);
        search(depth + 1);
        used.delete(candidate.card.playerSlug);
      }
    };
    search(0);
    return best;
  }

  function recoReason(item, lineup) {
    const scores = memberScores(item.card);
    const parts = [];
    const projection = numberOrNull(item.card.projection);
    if (projection !== null) parts.push(`projection Sorare ${format(projection)}`);
    if (scores.l5 != null) parts.push(`L5 ${format(scores.l5)}`);
    if (item.cardPercent) parts.push(`carte +${item.cardPercent} %`);
    if (state.sport === 'NBA' && item.stars) parts.push(`${format(item.value / item.stars)} pts / ★`);
    if (lineup.captain === item.card.slug) parts.unshift('capitaine : meilleur score prévu');
    return parts.join(' · ');
  }

  function renderRecommendation() {
    renderRecommendationBody();
    if (state.backgroundLoading) document.querySelector('#reco-body').insertAdjacentHTML('afterbegin', '<p class="reco-wait">⏳ Tes cartes finissent de charger : la recommandation se mettra à jour toute seule.</p>');
  }

  function renderRecommendationBody() {
    const body = document.querySelector('#reco-body');
    const apply = document.querySelector('#reco-apply');
    const football = state.sport === 'FOOTBALL';
    const dayKey = document.querySelector('#reco-day').value;
    state.recommendation = null;
    apply.disabled = true;
    if (!dayKey) {
      body.innerHTML = '<p class="reco-empty">Aucun match à venir pour tes cartes. Reviens quand le prochain calendrier sera publié.</p>';
      return;
    }
    const candidates = recoCandidates(dayKey);
    const lineup = football ? bestFootballLineup(candidates) : bestNbaLineup(candidates);
    if (!lineup) {
      const reason = football
        ? 'Il faut au moins un gardien, un défenseur, un milieu, un attaquant et un cinquième joueur de champ avec un match à venir.'
        : candidates.length < 5
          ? `Seulement ${new Set(candidates.map(item => item.card.playerSlug)).size} de tes joueurs jouent ce jour-là : il en faut 5.`
          : 'Aucune compo ne tient dans le budget de 16 ★ ce jour-là.';
      body.innerHTML = `<p class="reco-empty">${escapeHtml(reason)}</p>`;
      return;
    }
    if (!football) lineup.picks.sort((a, b) => b.value - a.value);
    state.recommendation = { sport: state.sport, ...lineup };
    apply.disabled = false;
    const half = PRED_HALF_WINDOW;
    const rows = lineup.picks.map(item => {
      const card = item.card;
      const isCaptain = lineup.captain === card.slug;
      const multiplier = 1 + (item.cardPercent + (isCaptain ? 50 : 0)) / 100;
      const center = Math.round(item.base);
      const low = Math.round(Math.max(0, center - half) * multiplier);
      const high = Math.round((center + half) * multiplier);
      const initials = card.name.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
      const when = card.matchDate ? formatMatchBadge(card.matchDate) : '';
      const teams = card.matchHomeTeam ? ` · ${card.matchHomeTeam}${card.matchAwayTeam ? `–${card.matchAwayTeam}` : ''}` : '';
      const role = football ? `<span class="reco-slot">${escapeHtml(slotLabel(item.slot))}</span>` : '';
      const tags = `${isCaptain ? '<span class="reco-tag is-captain" title="Capitaine +50 %">C</span>' : ''}`;
      return `<li class="reco-row"><span class="player-avatar">${avatarMarkup(initials, card.avatarUrl || card.imageUrl)}</span><span class="reco-info"><span class="reco-name">${role}<b>${escapeHtml(card.name)}</b>${tags}${bonusMarkup(card.edition)}</span><small>${escapeHtml(when + teams)}</small><small class="reco-why">${escapeHtml(recoReason(item, lineup))}</small></span><span class="reco-stars">${renderStars(card.stars, 'player-stars')}</span><span class="reco-score"><strong>${low}–${high}</strong><small class="${item.forecast.level}">${item.forecast.label}</small></span></li>`;
    }).join('');
    const totals = lineup.picks.reduce((acc, item) => {
      const isCaptain = lineup.captain === item.card.slug;
      const multiplier = 1 + (item.cardPercent + (isCaptain ? 50 : 0)) / 100;
      const center = Math.round(item.base);
      acc.low += Math.round(Math.max(0, center - half) * multiplier);
      acc.high += Math.round((center + half) * multiplier);
      acc.stars += item.stars;
      return acc;
    }, { low: 0, high: 0, stars: 0 });
    const stats = [`<span><em>Score prévu</em><b>${totals.low}–${totals.high}</b></span>`];
    if (!football) {
      stats.push(`<span><em>Étoiles</em><b>${format(totals.stars)} / ${MAX_TEAM_STARS}</b></span>`);
    } else {
      const captain = lineup.picks.find(item => item.card.slug === lineup.captain);
      stats.push(`<span><em>Capitaine</em><b>${escapeHtml(captain?.card.name || '—')}</b></span>`);
    }
    body.innerHTML = `<div class="reco-stats">${stats.join('')}</div><ol class="reco-list">${rows}</ol>`;
  }

  function applyRecommendation() {
    const reco = state.recommendation;
    if (!reco || reco.sport !== state.sport) return;
    const sport = state.sport;
    const team = sport === 'FOOTBALL' ? createFootballTeam() : createNbaTeam();
    const nbaSlots = Object.keys(team.slots);
    reco.picks.forEach((item, index) => {
      const slot = sport === 'FOOTBALL' ? item.slot : nbaSlots[index];
      team.slots[slot] = { ...item.card, scores: memberScores(item.card) };
    });
    if (sport === 'FOOTBALL') team.captain = reco.captain;
    state.teams[sport] = team;
    state.pendingSlot = null;
    state.position = 'ALL';
    document.querySelector('#position-filter').value = 'ALL';
    document.querySelector('#reco-panel').hidden = true;
    setTeamMessage(sport === 'FOOTBALL'
      ? 'Lineup recommandée appliquée · capitaine choisi. Tu peux encore changer chaque joueur.'
      : 'Lineup du soir appliquée · 16 ★ respectées. Tu peux encore changer chaque joueur.');
    renderTeam();
    renderCards();
    // Full scores (for the player cards on the court) load in the background.
    reco.picks.forEach(item => {
      getPlayerScores(item.card, sport).then(scores => {
        const member = Object.values(state.teams[sport].slots).find(entry => entry?.slug === item.card.slug);
        if (member && scores) { member.scores = scores; if (sport === state.sport) renderTeam(); }
      }).catch(() => {});
    });
  }

  // Merge the gallery summary (L10, DS) with the detailed scores fetched on add; non-null values win.
  function memberScores(member) {
    const cached = member.playerSlug ? state.summaryCache.get(scoreKey(member.playerSlug)) : null;
    const merged = { ...(member.summary || {}) };
    for (const source of [cached, member.scores]) {
      for (const [key, value] of Object.entries(source || {})) if (value != null) merged[key] = value;
    }
    return merged;
  }

  // Score shown for a card in the lineup, Sorare Buddy style:
  // base = score prévu ± 5, bonus = card edition bonus + captain 50 % (football), total = base × (1 + bonus).
  function memberPrediction(member) {
    const forecast = buildValvForecast(member, memberScores(member), state.sport);
    if (!forecast) return null;
    const captain = state.sport === 'FOOTBALL' && member.slug === currentTeam().captain;
    const cardPercent = cardBonus(member.edition)?.percent || 0;
    const bonus = cardPercent + (captain ? 50 : 0);
    const center = Math.round(forecast.center);
    const low = Math.max(0, center - PRED_HALF_WINDOW);
    const high = center + PRED_HALF_WINDOW;
    const multiplier = 1 + bonus / 100;
    return { forecast, captain, cardPercent, bonus, low, high, center,
      totalLow: Math.round(low * multiplier), totalHigh: Math.round(high * multiplier), totalCenter: center * multiplier };
  }

  function renderSlotMember(member) {
    const football = state.sport === 'FOOTBALL';
    const initials = member.name.split(/\s+/).slice(0,2).map(part=>part[0]||'').join('').toUpperCase();
    const cardArt = member.imageUrl ? `<img src="${escapeHtml(member.imageUrl)}" alt="${escapeHtml(member.name)}" loading="lazy" referrerpolicy="no-referrer">` : avatarMarkup(initials, member.avatarUrl);
    const pred = memberPrediction(member);
    const captain = Boolean(pred?.captain) || (football && member.slug === currentTeam().captain);
    const scores = memberScores(member);
    const l5 = football ? l5Total(numberOrNull(scores.l5), numberOrNull(scores.dsL5)) : numberOrNull(scores.l5);
    const tone = l5 === null ? 'none' : football
      ? l5 >= 70 ? 'top' : l5 >= 55 ? 'good' : l5 >= 40 ? 'mid' : 'low'
      : l5 >= 45 ? 'top' : l5 >= 32 ? 'good' : l5 >= 20 ? 'mid' : 'low';
    const roleAction = football
      ? `<span class="slot-action captain-action${captain ? ' is-captain' : ''}" data-action="captain" title="${captain ? 'Capitaine (+50 %) · clique pour retirer' : 'Nommer capitaine (+50 %)'}">C</span>`
      : '';
    const grade = pred ? `<span class="pcard-grade grade-${pred.forecast.grade.toLowerCase()}" title="${escapeHtml(pred.forecast.explanation)}">${pred.forecast.grade}</span>` : '<span class="pcard-grade unavailable">—</span>';
    const bonusLabel = pred ? `+${pred.bonus}%` : '—';
    const bonusTitle = pred ? `Bonus ${pred.cardPercent ? `carte +${pred.cardPercent} %` : 'carte +0 %'}${captain ? ' + capitaine +50 %' : ''}` : '';
    return `<span class="pcard${captain ? ' has-captain' : ''}">`
      + grade
      + `<span class="pcard-art">${cardArt}${captain ? '<span class="pcard-captain" aria-label="Capitaine">C</span>' : ''}<span class="slot-actions">${roleAction}<span class="slot-action remove-action" data-action="remove" title="Retirer">×</span></span></span>`
      + `<span class="pcard-info">`
      + `<span class="pcard-row"><b class="pcard-l5 tone-${tone}" title="${football ? 'L5 = AA + DS' : 'Score moyen L5'}">${l5 === null ? '—' : Math.round(l5)}</b><span class="pcard-bonus${pred?.bonus ? ' has-bonus' : ''}" title="${escapeHtml(bonusTitle)}">${bonusLabel}</span></span>`
      + `<span class="pcard-row pcard-pred"><span><small>PRÉD</small>${pred ? `${pred.low}-${pred.high}` : '—'}</span><span><small>TOTAL</small>${pred ? `${pred.totalLow}-${pred.totalHigh}` : '—'}</span></span>`
      + slotMatchMarkup(member)
      + '</span></span>';
  }

  // "A vs [logo] 54% 21:00": venue, opponent, player's team win odds, kickoff time.
  function slotMatchMarkup(member) {
    const side = member.matchSide === 'HOME' ? 'home' : member.matchSide === 'AWAY' ? 'away' : null;
    if (!member.matchDate) return '<span class="pcard-row pcard-match"><span class="pcard-nomatch">Pas de match</span></span>';
    const opponent = side && member.match ? member.match[side === 'home' ? 'away' : 'home'] : null;
    const win = side && member.match ? member.match[side === 'home' ? 'homeWin' : 'awayWin'] : null;
    const level = win == null ? '' : win >= 50 ? 'high' : win >= 35 ? 'mid' : 'low';
    const time = new Date(member.matchDate).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const day = new Date(member.matchDate).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    const logo = opponent?.logo ? `<img src="${escapeHtml(opponent.logo)}" alt="${escapeHtml(opponent.name || '')}" title="${escapeHtml(opponent.name || '')}" referrerpolicy="no-referrer">` : `<b title="${escapeHtml(opponent?.name || '')}">${escapeHtml((opponent?.name || '?').slice(0, 3).toUpperCase())}</b>`;
    return `<span class="pcard-row pcard-match" title="${escapeHtml(day)} ${time}">${side ? `<i class="venue-${side}">${side === 'home' ? 'H' : 'A'}</i>` : ''}<span class="pcard-vs">vs</span>${logo}${win != null ? `<span class="match-odd is-player odd-${level}">${win}%</span>` : ''}<span class="pcard-time">${time}</span></span>`;
  }

  // Top-right chip on the pitch + hover table (Joueur / Base / Bonus / Total).
  function renderPitchPrediction(members) {
    const chip = document.querySelector('#pitch-predicted');
    const rows = members.map(member => ({ member, pred: memberPrediction(member) }));
    const known = rows.filter(row => row.pred);
    chip.hidden = !members.length;
    if (!members.length) return;
    const sum = key => known.reduce((total, row) => total + row.pred[key], 0);
    const missing = known.length < members.length;
    document.querySelector('#pitch-predicted-value').textContent = known.length ? `${sum('totalLow')}-${sum('totalHigh')}${missing ? '+' : ''}` : '—';
    document.querySelector('#pitch-predicted-dots').innerHTML = Array.from({ length: 5 }, (_, index) => `<i class="${index < members.length ? 'on' : ''}"></i>`).join('');
    const body = rows.map(({ member, pred }) => `<tr><td>${pred?.captain ? '<b class="pred-c">(C)</b> ' : ''}${escapeHtml(member.name)}</td><td>${pred ? `${pred.low}-${pred.high}` : '—'}</td><td>${pred ? `+${pred.bonus}%` : '—'}</td><td>${pred ? `${pred.totalLow}-${pred.totalHigh}` : '—'}</td></tr>`).join('');
    document.querySelector('#pitch-predicted-table').innerHTML = `<thead><tr><th>Joueur</th><th>Base</th><th>Bonus</th><th>Total</th></tr></thead><tbody>${body}</tbody><tfoot><tr><td>Total</td><td>${known.length ? `${sum('low')}-${sum('high')}` : '—'}</td><td></td><td>${known.length ? `${sum('totalLow')}-${sum('totalHigh')}` : '—'}</td></tr></tfoot>`;
  }

  function prediction(member) {
    if (!member.scores || member.scores.l5 == null) return null;
    if (state.sport === 'FOOTBALL') {
      if (member.scores.dsL5 == null) return null;
      return Number(member.scores.l5) + Number(member.scores.dsL5);
    }
    return Number(member.scores.l5);
  }

  function renderDetail(card, scores) {
    const football = state.sport === 'FOOTBALL';
    detail.classList.toggle('detail-football', football);
    detail.classList.toggle('detail-basketball', !football);
    const weightedLabel = football ? 'AA pondéré · 20 matchs' : 'Score pondéré · 20 matchs';
    const weightedValue = scores.weighted === null ? '—' : format(scores.weighted);
    const titleMetric = football ? 'AA moyen · 5 derniers' : 'Score moyen · 5 derniers';
    const ds = football ? `<article class="metric-card"><div class="metric-label">DS moyen · 5 derniers</div><div class="metric-value">${scores.dsL5 === null ? '—' : format(scores.dsL5)}</div><div class="metric-caption">Score décisif par apparition</div></article>` : '';
    const bars = makeScoreBars(scores.latestValues || []);
    const stats = football ? '' : renderStats(scores.statBreakdown || []);
    const missing = scores.weighted === null
      ? `<div class="insufficient">Indice pondéré affiché après 20 apparitions terminées. Pour le moment : ${scores.appearances}/20. Les scores non définitifs sont exclus.</div>`
      : `<p class="detail-copy">Calcul pondéré sur quatre blocs de cinq apparitions (40 % / 30 % / 20 % / 10 %).</p>`;
    const identity = card.positions?.length ? card.positions.map(shortPosition).join(' / ') : football ? 'Football' : 'NBA';
    detail.hidden = false;
    detail.classList.remove('empty-detail');
    setDetail(`<div class="detail-content"><div class="detail-top detail-hero"><div class="detail-artwork">${avatarMarkup(card.name.split(/\s+/).slice(0,2).map(part=>part[0]||'').join('').toUpperCase(), card.imageUrl)}</div><div class="detail-title"><div class="eyebrow">${football ? 'RAPPORT JOUEUR · FOOTBALL' : 'SCOUT REPORT · BASKETBALL'}</div><h2>${escapeHtml(card.name)}</h2><div class="detail-tags"><span class="detail-tag rarity-tag ${rarityClass(card.rarity)}"><i class="rarity-dot ${rarityClass(card.rarity)}"></i>${escapeHtml(card.rarity ? rarityLabel(card.rarity) : 'Carte')}</span>${card.edition ? `<span class="detail-tag">${editionMarkup(card.edition)}</span>` : ''}<span class="detail-tag">${escapeHtml(identity)}</span>${card.tier ? `<span class="detail-tag tier">${escapeHtml(tierLabel(card.tier))}</span>` : ''}</div><div class="detail-hero-form"><span>FORME MOYENNE L5</span><b>${scores.l5 === null ? '—' : format(scores.l5)}</b><small>${scores.appearances} apparitions terminées disponibles</small></div></div></div><section class="player-schedule"><div class="schedule-heading"><div><div class="eyebrow">CALENDRIER</div><h3>Choisir un jour ou un match</h3></div><label class="schedule-picker"><span>JOUR</span><select id="game-day-select" disabled><option>Chargement du calendrier…</option></select></label></div><div id="game-day-display" class="game-day-display"><div class="schedule-empty">Chargement des prochains matchs…</div></div></section><div class="metric-grid"><article class="metric-card primary"><div class="metric-label">${titleMetric}</div><div class="metric-value">${scores.l5 === null ? '—' : format(scores.l5)}</div><div class="metric-caption">${scores.latestValues?.length || 0}/5 apparitions terminées</div></article>${ds}<article class="metric-card"><div class="metric-label">${weightedLabel}</div><div class="metric-value">${weightedValue}</div><div class="metric-caption">${scores.weighted === null ? 'En attente de données' : 'Indicateur de forme récente'}</div></article></div>${missing}<div class="section-title">Scores récents <small>du plus récent au plus ancien</small></div>${bars}${stats}<p class="detail-copy">${scores.nonFinal} score(s) non définitif(s) écarté(s) du calcul. Les historiques peuvent être incomplets selon le joueur.</p></div>${detailActions(card)}`);
    if (!isMobile()) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function makeScoreBars(values) {
    if (!values.length) return '<div class="insufficient">Aucune apparition terminée disponible.</div>';
    const numeric = values.map(value => Number(value) || 0);
    const min = Math.min(0, ...numeric);
    const max = Math.max(1, ...numeric);
    const bars = numeric.map((value, index) => {
      const height = Math.max(8, Math.round(14 + (value - min) / (max - min || 1) * 44));
      return `<div class="score-bar-wrap"><span class="score-number">${format(value)}</span><span class="score-bar" style="height:${height}px"></span><span class="score-date">${index === 0 ? 'RÉCENT' : `-${index}`}</span></div>`;
    }).join('');
    return `<div class="score-bars">${bars}</div>`;
  }

  function renderStats(stats) {
    if (!stats.length) return '';
    return `<div class="section-title">Stats contributives <small>moyenne par match · L5</small></div><div class="stat-list">${stats.map(([name, value]) => `<div class="stat-item"><span>${escapeHtml(name.replaceAll('_', ' ').toLowerCase())}</span><b>${format(value)}</b></div>`).join('')}</div>`;
  }

  function hideDetail() {
    detail.hidden = true;
    state.detailToken = (state.detailToken || 0) + 1;
    document.documentElement.classList.remove('sheet-open');
  }
  function setTeamMessage(message) {
    document.querySelector('#team-message').textContent = message;
    // On a phone the team is on its own tab: repeat the message where the visitor is.
    if (appView.dataset.mview !== 'team') showToast(message, { label: 'Voir l’équipe', run: () => setMobileView('team') });
  }
}

function renderStars(value, className = 'player-stars') {
  if (value == null || !Number.isFinite(Number(value))) return '<span class="stars-unavailable">—</span>';
  const score = Math.max(0, Math.min(5, Number(value)));
  const glyphs = Array.from({ length: 5 }, (_, index) => {
    const fill = score - index;
    const className = fill >= 0.9 ? 'star-full' : fill >= 0.4 ? 'star-half' : 'star-empty';
    return `<span class="${className}">★</span>`;
  }).join('');
  return `<span class="${className}" title="${format(score)} étoiles">${glyphs}</span>`;
}

function buildValvForecast(card, scores, sport) {
  const projection = numberOrNull(card.projection);
  const l5 = numberOrNull(scores?.l5);
  const l10 = numberOrNull(sport === 'FOOTBALL' ? scores?.l10Aa : scores?.l10);
  const decisive = sport === 'FOOTBALL' ? numberOrNull(scores?.dsL5) : 0;
  const recent = l5 === null ? null : l5 + (decisive || 0);
  // Sorare gives no L10 decisive score, so the L5 DS stands in: L10 AA alone would be compared against AA + DS.
  const longTerm = l10 === null ? null : l10 + (decisive || 0);
  const sources = [];
  if (projection !== null) sources.push({ value: projection, weight: 0.55 });
  if (recent !== null) sources.push({ value: recent, weight: projection !== null ? 0.30 : 0.65 });
  if (longTerm !== null) sources.push({ value: longTerm, weight: projection !== null ? 0.15 : 0.35 });
  if (!sources.length) return null;
  const weightTotal = sources.reduce((sum, item) => sum + item.weight, 0);
  const center = sources.reduce((sum, item) => sum + item.value * item.weight, 0) / weightTotal;
  const spreadInputs = [projection, recent, longTerm].filter(value => value !== null);
  const deviation = spreadInputs.length > 1
    ? spreadInputs.reduce((sum, value) => sum + Math.abs(value - center), 0) / spreadInputs.length
    : Math.abs(center) * 0.1;
  const margin = Math.max(sport === 'FOOTBALL' ? 6 : 8, deviation * 1.15);
  // Confidence from how much the sources agree: half-width of the range relative to the score.
  const spread = margin / Math.max(Math.abs(center), 1);
  const level = sources.length >= 2 && spread <= 0.2 ? 'high' : sources.length >= 2 && spread <= 0.4 ? 'medium' : 'low';
  const labels = { high: 'Fiable', medium: 'Moyen', low: 'Incertain' };
  const inputs = [projection !== null ? `projection Sorare ${format(projection)}` : null, recent !== null ? `forme L5 ${format(recent)}` : null, longTerm !== null ? `tendance L10 ${format(longTerm)}` : null].filter(Boolean).join(' · ');
  const explanation = `Score prévu ${format(center)} (fourchette probable ${format(center - margin)}–${format(center + margin)}, fiabilité ${labels[level].toLowerCase()}). Calculé à partir de : ${inputs}. Ce n’est pas une garantie.`;
  const grade = sport === 'FOOTBALL'
    ? center >= 70 ? 'AA' : center >= 55 ? 'A' : center >= 40 ? 'B' : 'C'
    : center >= 40 ? 'AA' : center >= 30 ? 'A' : center >= 20 ? 'B' : 'C';
  return { center, low: center - margin, high: center + margin, level, label: labels[level], grade, explanation: `${explanation} Note ${grade} selon le seuil ${sport === 'FOOTBALL' ? 'football' : 'basket'} appliqué au score central.` };
}

const FINISH_LABELS = { shiny: 'Shiny', holo: 'Holo', standard: 'Standard' };

// "divination_shiny_base" -> { collection: "Divination", finish: "shiny", label: "Divination Shiny" }.
// Names without a finish ("classic", "national_series"…) keep a readable label and no finish.
function parseEdition(name) {
  if (!name) return null;
  const words = String(name).toLowerCase().split('_');
  const index = words.findIndex(word => word in FINISH_LABELS);
  const pretty = list => list.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  if (index === -1) return { collection: pretty(words), finish: null, extra: '', label: pretty(words) };
  const collection = index > 0 ? pretty(words.slice(0, index)) : 'Sorare';
  const extra = words.slice(index + 1).filter(word => word !== 'base');
  return { collection, finish: words[index], extra: pretty(extra), label: `${collection} ${FINISH_LABELS[words[index]]}${extra.length ? ` · ${pretty(extra)}` : ''}` };
}

function editionMarkup(name) {
  const edition = parseEdition(name);
  if (!edition) return '';
  const finish = edition.finish ? `<b class="finish-${edition.finish}">${FINISH_LABELS[edition.finish]}</b>` : '';
  const title = `Édition ${edition.label} (${name})`;
  return `<span class="edition-tag" title="${escapeHtml(title)}"><span class="meta-separator">·</span>${finish}<span>${escapeHtml(edition.collection)}${edition.extra ? ` ${escapeHtml(edition.extra)}` : ''}</span></span>`;
}

// Mini chart of the last 5 finished games, oldest to newest. Bar colour follows the score.
function recentBarsMarkup(games, sport) {
  if (!games) return '<span class="l5-bars loading" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
  if (!games.length) return '<span class="l5-bars empty" title="Aucun match terminé récent">—</span>';
  const football = sport === 'FOOTBALL';
  const max = football ? 100 : 70;
  const tone = score => score <= 0 ? 'zero'
    : football ? score >= 60 ? 'top' : score >= 45 ? 'good' : score >= 30 ? 'mid' : 'low'
    : score >= 45 ? 'top' : score >= 32 ? 'good' : score >= 20 ? 'mid' : 'low';
  const bars = [...games].reverse().map(game => {
    const height = game.score <= 0 ? 3 : Math.max(4, Math.round(Math.min(game.score, max) / max * 22));
    const day = game.date ? new Date(game.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '';
    const detail = football && game.aa != null ? ` (AA ${format(game.aa)} + DS ${format(game.ds || 0)})` : '';
    return `<i class="bar-${tone(game.score)}" style="height:${height}px" title="${escapeHtml(day)} : ${format(game.score)}${detail}"></i>`;
  }).join('');
  const total = games.map(game => format(game.score)).join(' · ');
  return `<span class="l5-bars" title="5 derniers matchs (score complet${football ? ' = AA + DS' : ''}) : ${escapeHtml(total)}">${bars}</span>`;
}

function l5Total(aa, ds) {
  return aa == null ? null : Number(aa) + (Number(ds) || 0);
}

// Football "L5" column: L5 AA + L5 DS.
function l5TotalMarkup(scores) {
  const total = l5Total(numberOrNull(scores?.l5), numberOrNull(scores?.dsL5));
  if (total === null) return '—';
  const tone = total >= 70 ? 'top' : total >= 55 ? 'good' : total >= 40 ? 'mid' : 'low';
  return `<span class="l5-total tone-${tone}" title="L5 AA ${format(scores.l5)} + L5 DS ${format(scores.dsL5 || 0)}">${format(total)}</span>`;
}

// MATCH column, stacked like a scoreboard: logos, then 1 / N / 2 odds, then league ranks.
function matchCellMarkup(card) {
  const match = card.match;
  if (!match?.home) return '<span class="match-empty">—</span>';
  const playerSide = card.matchSide === 'HOME' ? 'home' : card.matchSide === 'AWAY' ? 'away' : null;
  const logo = team => team?.logo
    ? `<img src="${escapeHtml(team.logo)}" alt="${escapeHtml(team.name || '')}" title="${escapeHtml(team.name || '')}" loading="lazy" referrerpolicy="no-referrer">`
    : `<b title="${escapeHtml(team?.name || '')}">${escapeHtml((team?.name || '?').slice(0, 3).toUpperCase())}</b>`;
  const odd = (value, key, label) => {
    if (value == null) return '<span class="match-odd">–</span>';
    const level = value >= 50 ? 'high' : value >= 35 ? 'mid' : 'low';
    return `<span class="match-odd${playerSide === key ? ` is-player odd-${level}` : ''}" title="${escapeHtml(label)} : ${value} %">${value}%</span>`;
  };
  const rank = team => team?.rank ? `${team.rank}${team.rank === 1 ? 'er' : 'e'}` : '';
  const hasOdds = match.homeWin != null || match.awayWin != null;
  return `<span class="match-board">`
    + `<span class="match-logo${playerSide === 'home' ? ' is-player' : ''}">${logo(match.home)}</span><span class="match-sep">${hasOdds ? '-' : 'vs'}</span><span class="match-logo${playerSide === 'away' ? ' is-player' : ''}">${logo(match.away)}</span>`
    + (hasOdds ? `${odd(match.homeWin, 'home', `Victoire ${match.home.name || 'domicile'}`)}${odd(match.draw, 'draw', 'Match nul')}${odd(match.awayWin, 'away', `Victoire ${match.away?.name || 'extérieur'}`)}` : '')
    + (match.home.rank || match.away?.rank ? `<small>${rank(match.home)}</small><small></small><small>${rank(match.away)}</small>` : '')
    + '</span>';
}

// Line under the player name: kickoff, plus clean sheet / 3 goals odds of the player's team.
function matchMetaMarkup(card) {
  const side = card.matchSide === 'HOME' ? 'home' : card.matchSide === 'AWAY' ? 'away' : null;
  const team = side ? card.match?.[side] : null;
  const parts = [];
  if (card.matchDate) parts.push(`<span class="match-when">${escapeHtml(formatMatchBadge(card.matchDate))}</span>`);
  if (team?.cleanSheet != null) parts.push(`<span class="match-chip" title="Probabilité de clean sheet pour l’équipe du joueur">CS ${team.cleanSheet}%</span>`);
  if (team?.threeGoals != null) parts.push(`<span class="match-chip" title="Probabilité que l’équipe du joueur marque 3 buts ou plus">3B ${team.threeGoals}%</span>`);
  return `<span class="player-next-game match-meta">${parts.join('')}</span>`;
}

const MAX_TEAM_STARS = 16;
const CAPTAIN_BONUS = 1.5;
const PRED_HALF_WINDOW = 5;

function isCommon(rarity) {
  return String(rarity || '').toLowerCase() === 'common';
}

// Card bonus from the edition name. Standard (and unknown) editions give no bonus.
// Four Suits = "<collection>_shiny_variant_1" (checked on a Divination card picture).
function cardBonus(name) {
  const edition = parseEdition(name);
  const raw = String(name || '').toLowerCase();
  if (/legend/.test(raw)) return { percent: 30, label: 'Légendaire' };
  if (!edition?.finish) return null;
  if (edition.finish === 'shiny' && /variant_1/.test(raw)) return { percent: 15, label: 'Shiny Four Suits' };
  if (edition.finish === 'holo') return { percent: 10, label: 'Holo' };
  if (edition.finish === 'shiny') return { percent: 5, label: 'Shiny' };
  return null;
}

function bonusMarkup(name) {
  const bonus = cardBonus(name);
  if (!bonus) return '';
  const edition = parseEdition(name);
  const title = `Bonus de carte +${bonus.percent} % · ${bonus.label}${edition ? ` (${edition.collection})` : ''}`;
  return `<span class="card-bonus bonus-${bonus.percent}" title="${escapeHtml(title)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 9.6 6l4.6.2-3.6 2.9 1.3 4.5L8 11l-3.9 2.6 1.3-4.5L1.8 6.2 6.4 6Z" fill="currentColor"/></svg>${bonus.percent}%</span>`;
}

function rarityClass(rarity) {
  return `rarity-${String(rarity || 'none').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function rarityLabel(rarity) {
  return String(rarity || '').replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

function numberOrNull(value) {
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positionMatches(card, target, sport) {
  if (sport === 'FOOTBALL') {
    const role = { GK: isGoalkeeper(card), DEF: hasPosition(card, 'DEFENDER'), MID: hasPosition(card, 'MIDFIELDER'), FWD: hasPosition(card, 'FORWARD') };
    if (target === 'EXTRA') return !isGoalkeeper(card);
    return Boolean(role[target]);
  }
  const positions = (card.positions || []).map(position => String(position).toUpperCase().replace(/[\s-]+/g, '_'));
  if (target === 'GUARD') return positions.some(position => position.includes('GUARD'));
  if (target === 'CENTER') return positions.some(position => position.includes('CENTER'));
  if (target === 'FORWARD') return positions.some(position => position.includes('FORWARD'));
  return true;
}

function tierLabel(tier) {
  const labels = { DNP: 'DNP', ROSTER: 'Effectif', IMPACT: 'Impact', STARTER: 'Titulaire', STAR: 'Star', ICON: 'Icône', SET: 'Set', PRO: 'Pro' };
  return labels[String(tier).toUpperCase()] || tier;
}

function compareCards(a, b, sort, state) {
  const nameCompare = String(a.name || '').localeCompare(String(b.name || ''), 'fr', { sensitivity: 'base' });
  if (sort === 'name-asc') return nameCompare;
  if (sort === 'name-desc') return -nameCompare;
  if (sort.startsWith('position-')) {
    const positionA = (a.positions || []).map(shortPosition).sort().join('/');
    const positionB = (b.positions || []).map(shortPosition).sort().join('/');
    const direction = sort.endsWith('-asc') ? 1 : -1;
    return positionA.localeCompare(positionB, 'fr') * direction || nameCompare;
  }
  if (sort === 'rarity-asc') return String(a.rarity || '').localeCompare(String(b.rarity || ''), 'fr') || nameCompare;
  if (sort.startsWith('stars-')) return compareNumber(a.stars, b.stars, sort.endsWith('-asc') ? 1 : -1) || nameCompare;
  if (sort.startsWith('projection-')) {
    const forecast = card => {
      const key = card.playerSlug ? `${state.sport}:${card.playerSlug}` : '';
      const scores = (key && state.scoreCache.get(key)) || (key && state.summaryCache.get(key)) || card.summary;
      return buildValvForecast(card, scores, state.sport)?.center ?? null;
    };
    return compareNumber(forecast(a), forecast(b), sort.endsWith('-asc') ? 1 : -1) || nameCompare;
  }
  if (sort.startsWith('match-')) return compareNumber(a.matchDate ? Date.parse(a.matchDate) : null, b.matchDate ? Date.parse(b.matchDate) : null, sort.endsWith('-asc') ? 1 : -1) || nameCompare;
  const getScore = (card, key) => {
    const cacheKey = `${state.sport}:${card.playerSlug}`;
    const scores = state.scoreCache.get(cacheKey) || state.summaryCache.get(cacheKey) || card.summary;
    return numberOrNull(scores?.[key]);
  };
  const direction = sort.endsWith('-asc') ? 1 : -1;
  if (sort.startsWith('l10aa-')) return compareNumber(getScore(a, 'l10Aa'), getScore(b, 'l10Aa'), direction) || nameCompare;
  if (sort.startsWith('l10-')) return compareNumber(getScore(a, 'l10'), getScore(b, 'l10'), direction) || nameCompare;
  if (sort.startsWith('ds-')) return compareNumber(getScore(a, 'dsL5'), getScore(b, 'dsL5'), direction) || nameCompare;
  if (sort.startsWith('l5total-')) return compareNumber(l5Total(getScore(a, 'l5'), getScore(a, 'dsL5')), l5Total(getScore(b, 'l5'), getScore(b, 'dsL5')), direction) || nameCompare;
  if (sort.startsWith('l5-')) return compareNumber(getScore(a, 'l5'), getScore(b, 'l5'), direction) || nameCompare;
  return compareNumber(getScore(a, 'l5'), getScore(b, 'l5'), -1) || nameCompare;
}

function sortColumn(sort) {
  if (sort.startsWith('name-')) return 'name';
  if (sort.startsWith('position-')) return 'position';
  if (sort.startsWith('stars-')) return 'stars';
  if (sort.startsWith('projection-')) return 'projection';
  if (sort.startsWith('l5total-')) return 'l5total';
  if (sort.startsWith('l5-')) return 'l5';
  if (sort.startsWith('l10aa-')) return 'l10Aa';
  if (sort.startsWith('ds-') || sort.startsWith('l10-')) return 'secondary';
  return null;
}

function firstEmptyFootballSlot(team) {
  return ['GK', 'DF', 'MD', 'FW', 'EXTRA'].find(key => !team.slots[key]) || null;
}

function positionForSlot(slot) {
  return ({ GK: 'GK', DF: 'DEF', MD: 'MID', FW: 'FWD', EXTRA: 'EXTRA' })[slot] || 'ALL';
}

function compareNumber(a, b, direction = -1) {
  const left = numberOrNull(a);
  const right = numberOrNull(b);
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return (left - right) * direction;
}

function shortPosition(position) {
  const value = String(position).toUpperCase().replace(/[\s-]+/g, '_');
  const map = {
    GOALKEEPER: 'GARD', DEFENDER: 'DEF', MIDFIELDER: 'MIL', FORWARD: 'ATT', COACH: 'ENTR.',
    GUARD: 'G', CENTER: 'C', FORWARD_CENTER: 'F/C', POINT_GUARD: 'PG', SHOOTING_GUARD: 'SG',
    SMALL_FORWARD: 'SF', POWER_FORWARD: 'PF', BASKETBALL_CENTER: 'C', BASKETBALL_FORWARD: 'F',
    BASKETBALL_GUARD: 'G', UNKNOWN: '?'
  };
  if (map[value]) return map[value];
  if (value.includes('GOALKEEPER')) return 'GARD';
  if (value.includes('DEFENDER')) return 'DEF';
  if (value.includes('MIDFIELDER')) return 'MIL';
  if (value.includes('FORWARD') || value.includes('STRIKER')) return 'ATT';
  return value.replaceAll('_', ' ');
}

function avatarMarkup(initials, imageUrl) {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return escapeHtml(initials);
  return `<img src="${escapeHtml(imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
}

function hasPosition(card, target) {
  const aliases = { DEFENDER: ['DEFENDER', 'DEF'], MIDFIELDER: ['MIDFIELDER', 'MID'], FORWARD: ['FORWARD', 'FWD', 'ATTACKER', 'STRIKER', 'ATT'] };
  return (card.positions || []).some(position => aliases[target].some(alias => String(position).toUpperCase().replace(/[\s-]+/g, '_').includes(alias)));
}

function isGoalkeeper(card) {
  return (card.positions || []).some(position => /GOALKEEPER|\bGK\b/i.test(String(position)));
}

function slotLabel(slot) {
  const labels = { GK: 'Gardien', DF: 'Défenseur', MD: 'Milieu', FW: 'Attaquant', EXTRA: 'Extra', P1: 'Joueur 1', P2: 'Joueur 2', P3: 'Joueur 3', P4: 'Joueur 4', P5: 'Joueur 5' };
  return labels[slot] || slot;
}

function format(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function localDateKey(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatMatchBadge(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Date inconnue';
  return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

// Cartes qui tournent : survol = petit tour, clic/tap = grosse rotation, glisser = on les fait tourner à la main (avec élan).
function makeSpinnable(element, apply, snap) {
  let angle = 0; let velocity = 0; let dragging = false; let lastX = 0; let lastTime = 0; let moved = 0; let frame = 0;
  const tick = () => {
    if (!dragging) {
      velocity *= 0.965;
      angle += velocity;
      if (Math.abs(velocity) < 0.6) {
        velocity = 0;
        const target = Math.round(angle / snap) * snap;
        angle += (target - angle) * 0.14;
        if (Math.abs(target - angle) < 0.4) {
          angle = target; apply(angle); element.classList.remove('is-spinning'); frame = 0; return;
        }
      }
    }
    apply(angle);
    frame = requestAnimationFrame(tick);
  };
  const run = () => { element.classList.add('is-spinning'); if (!frame) frame = requestAnimationFrame(tick); };
  element.addEventListener('pointerdown', event => {
    dragging = true; moved = 0; velocity = 0; lastX = event.clientX; lastTime = performance.now();
    element.setPointerCapture(event.pointerId); run(); event.preventDefault();
  });
  element.addEventListener('pointermove', event => {
    if (!dragging) return;
    const now = performance.now(); const dx = event.clientX - lastX;
    angle += dx * 1.4; velocity = (dx * 1.4) / Math.max(8, now - lastTime) * 16;
    moved += Math.abs(dx); lastX = event.clientX; lastTime = now;
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    if (moved < 5) velocity = (velocity < 0 ? -1 : 1) * 30;
    run();
  };
  element.addEventListener('pointerup', release);
  element.addEventListener('pointercancel', release);
  element.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && !dragging && Math.abs(velocity) < 2) { velocity += 13; run(); }
  });
}


// Accueil : parallaxe + inclinaison 3D + rotation au toucher.
(function setupLandingCards() {
  const stage = document.querySelector('.lp-stage');
  if (!stage) return;
  const landing = document.querySelector('#login-view');
  landing.addEventListener('pointermove', event => {
    const box = stage.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width - 0.5) * 2;
    const py = ((event.clientY - box.top) / box.height - 0.5) * 2;
    stage.style.setProperty('--px', Math.max(-1.5, Math.min(1.5, px)).toFixed(3));
    stage.style.setProperty('--py', Math.max(-1.5, Math.min(1.5, py)).toFixed(3));
  });
  landing.addEventListener('pointerleave', () => {
    stage.style.setProperty('--px', '0');
    stage.style.setProperty('--py', '0');
  });
  stage.querySelectorAll('.lp-card').forEach(card => {
    card.addEventListener('pointermove', event => {
      const box = card.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width;
      const y = (event.clientY - box.top) / box.height;
      card.style.setProperty('--ry', `${((x - 0.5) * 30).toFixed(1)}deg`);
      card.style.setProperty('--rx', `${((0.5 - y) * 30).toFixed(1)}deg`);
      card.style.setProperty('--mx', `${(x * 100).toFixed(0)}%`);
      card.style.setProperty('--my', `${(y * 100).toFixed(0)}%`);
    });
    card.addEventListener('pointerleave', () => {
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    });
    makeSpinnable(card, angle => card.style.setProperty('--spin', `${angle.toFixed(1)}deg`), 180);
  });
})();

// Écran de chargement : les cartes en orbite tournent aussi quand on les touche.
(function setupLoadingCards() {
  document.querySelectorAll('.ld-card').forEach(card => {
    makeSpinnable(card, angle => { card.style.rotate = `y ${angle.toFixed(1)}deg`; }, 360);
  });
})();

// ---- Page d'accueil : lineup NBA du soir (données publiques, calculées par le serveur) ----
(function setupTonightLineup() {
  const section = document.querySelector('#lp-tonight');
  if (!section || loginView.hidden) return;
  const cards = section.querySelector('#lt-cards');
  const totals = section.querySelector('#lt-totals');
  const extra = section.querySelector('#lt-extra');
  const when = section.querySelector('#lt-when');
  const safeUrl = url => (url && /^https:\/\//i.test(url) ? url : '');
  const img = (url, className, alt = '') => safeUrl(url) ? `<img class="${className}" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy" referrerpolicy="no-referrer">` : '';
  const time = value => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
  const shortDay = (value, withMonth) => new Intl.DateTimeFormat('fr-FR', withMonth ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric' }).format(new Date(value));
  // Games after midnight (European time) belong to the previous evening: « Nuit du ven. 18 au sam. 19 déc. ».
  const nightLabel = value => {
    const date = new Date(value);
    if (date.getHours() >= 12) return `Ce soir · ${shortDay(date, true)}`;
    const before = new Date(date.getTime() - 24 * 3600 * 1000);
    return `Nuit du ${shortDay(before, false)} au ${shortDay(date, true)}`;
  };
  const tierClass = stars => (stars >= 5 ? 'is-goat' : stars >= 4 ? 'is-star' : stars >= 3 ? 'is-impact' : stars >= 2 ? 'is-roster' : 'is-dnp');
  const levelLabel = { high: 'Fiable', medium: 'Moyen', low: 'Incertain' };
  const initials = name => String(name || '').split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
  const starsMarkup = value => renderStars(value, 'player-stars');

  function countdown(target) {
    const minutes = Math.max(0, Math.round((Date.parse(target) - Date.now()) / 60000));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
  }

  function render(data) {
    if (data.status !== 'ok') {
      cards.innerHTML = `<div class="lt-empty">${data.status === 'no_lineup' ? 'Pas assez de joueurs annoncés ce soir pour une lineup complète. Reviens un peu plus tard.' : 'Pas de match NBA annoncé pour le moment. La prochaine lineup arrive dès que le calendrier est publié.'}</div>`;
      return;
    }
    const first = data.night.firstGame;
    when.hidden = false;
    when.innerHTML = `<span class="lt-when-day">${escapeHtml(nightLabel(first))}</span><b>1er match à ${escapeHtml(time(first))}</b><span class="lt-countdown">Verrouillage dans <em id="lt-countdown">${escapeHtml(countdown(first))}</em></span>`;
    cards.innerHTML = data.players.map((player, index) => `
      <article class="lt-card ${tierClass(player.stars)}" style="--i:${index}">
        <div class="lt-card-in">
          <div class="lt-card-top">${img(player.team.logo, 'lt-team', player.team.name)}<span class="lt-tier">${escapeHtml(String(player.stars).replace('.', ','))} ★</span></div>
          <div class="lt-photo">${img(player.avatar, 'lt-avatar', player.name) || `<span class="lt-initials">${escapeHtml(initials(player.name))}</span>`}</div>
          <h3>${escapeHtml(player.name)}</h3>
          <div class="lt-stars">${starsMarkup(player.stars)}</div>
          <div class="lt-vs">${player.home ? 'vs' : '@'} ${img(player.opponent.logo, 'lt-opp', player.opponent.name)}<span>${escapeHtml(player.opponent.name)}</span></div>
          <div class="lt-score"><strong>${player.center}</strong><small>pts prévus</small></div>
          <div class="lt-range"><span>${player.low}–${player.high}</span><i class="lt-level ${escapeHtml(player.level)}">${levelLabel[player.level] || ''}</i></div>
          <div class="lt-why">Proj. ${format(player.projection)} · L5 ${player.l5 == null ? '—' : format(player.l5)} · ${format(player.perStar)} pts/★</div>
        </div>
      </article>`).join('');
    totals.hidden = false;
    totals.innerHTML = `<div><em>Score prévu</em><b>${data.totals.low}–${data.totals.high}</b><small>pts</small></div><div><em>Étoiles</em><b>${format(data.totals.stars)} / 16</b></div>`;
    const bargain = data.bargain
      ? `<div class="lt-bargain"><span class="lt-bargain-icon" aria-hidden="true">◆</span><div><em>La bonne affaire du soir</em><b>${escapeHtml(data.bargain.name)}</b><small>${escapeHtml(String(data.bargain.stars).replace('.', ','))} ★ · ${data.bargain.center} pts prévus · ${format(data.bargain.perStar)} pts/★ · vs ${escapeHtml(data.bargain.opponent.name)}</small></div></div>`
      : '';
    const games = data.games.map(game => `<span class="lt-game">${img(game.away.logo, 'lt-game-logo', game.away.name)}<b>${escapeHtml(time(game.date))}</b>${img(game.home.logo, 'lt-game-logo', game.home.name)}<small>${escapeHtml(game.away.name)} @ ${escapeHtml(game.home.name)}</small></span>`).join('');
    extra.hidden = false;
    extra.innerHTML = `${bargain}<div class="lt-games"><em>${data.night.gameCount} match${data.night.gameCount > 1 ? 's' : ''} cette nuit</em><div class="lt-games-list">${games}</div></div>`;
    section.classList.add('is-ready');
    setInterval(() => {
      const node = document.querySelector('#lt-countdown');
      if (node) node.textContent = countdown(first);
    }, 30000);
  }

  fetch('/api/lineup-du-soir')
    .then(response => response.json())
    .then(render)
    .catch(() => { cards.innerHTML = '<div class="lt-empty">La lineup du soir est momentanément indisponible. Réessaie dans quelques minutes.</div>'; });
})();
