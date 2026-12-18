// Lineup NBA du soir, affichée sur la page d'accueil.
// Données publiques Sorare uniquement (matchs, projections, étoiles, moyennes) : aucune session ni carte d'un visiteur.
// Le résultat est partagé entre visiteurs et gardé en mémoire 20 minutes.

const MAX_STARS = 16;
const HALF_WINDOW = 5;
const CACHE_MS = 20 * 60 * 1000;
const ERROR_RETRY_MS = 2 * 60 * 1000;

const FIXTURES_QUERY = `query NbaFixtures{so5{live:so5Fixture(sport:NBA,type:LIVE){slug games{id date statusTyped homeTeam{name slug pictureUrl} awayTeam{name slug pictureUrl}}} upcoming:so5Fixture(sport:NBA,type:UPCOMING){slug games{id date statusTyped homeTeam{name slug pictureUrl} awayTeam{name slug pictureUrl}}}}}`;
const GAME_QUERY = `query NbaGame($id:ID!){anyGame(id:$id){id playerGameScores{projectedScore anyPlayer{slug displayName avatarPictureUrl gameplayTier gameplayTierStars activeClub{slug} l5:averageScore(type:LAST_FIVE_SO5_AVERAGE_SCORE) l10:averageScore(type:LAST_TEN_PLAYED_SO5_AVERAGE_SCORE)}}}}`;

const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

// Same formula as the "Score prévu" of the app (public/app.js, buildValvForecast) for NBA.
export function forecast(projection, l5, l10) {
  const sources = [];
  if (projection !== null) sources.push({ value: projection, weight: 0.55 });
  if (l5 !== null) sources.push({ value: l5, weight: projection !== null ? 0.30 : 0.65 });
  if (l10 !== null) sources.push({ value: l10, weight: projection !== null ? 0.15 : 0.35 });
  if (!sources.length) return null;
  const total = sources.reduce((sum, item) => sum + item.weight, 0);
  const center = sources.reduce((sum, item) => sum + item.value * item.weight, 0) / total;
  const inputs = [projection, l5, l10].filter(value => value !== null);
  const deviation = inputs.length > 1 ? inputs.reduce((sum, value) => sum + Math.abs(value - center), 0) / inputs.length : Math.abs(center) * 0.1;
  const spread = Math.max(8, deviation * 1.15) / Math.max(Math.abs(center), 1);
  const level = sources.length >= 2 && spread <= 0.2 ? 'high' : sources.length >= 2 && spread <= 0.4 ? 'medium' : 'low';
  return { center, level };
}

// US evening of a game (NBA games are grouped by their local US date).
function nightKey(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date));
}

// Best 5 different players with at most 16 stars in total (the only limit of the Sorare NBA modes).
export function bestLineup(candidates) {
  const list = [...candidates].sort((a, b) => b.center - a.center);
  const pick = [];
  let best = null;
  let visits = 0;
  const top = (from, count) => {
    let sum = 0;
    for (let i = from, taken = 0; taken < count; i += 1, taken += 1) {
      if (i >= list.length) return -Infinity;
      sum += list[i].center;
    }
    return sum;
  };
  const search = (from, total, stars) => {
    if (++visits > 500000) return;
    if (pick.length === 5) {
      if (!best || total > best.total) best = { total, picks: [...pick] };
      return;
    }
    for (let i = from; i < list.length; i += 1) {
      const item = list[i];
      if (best && total + item.center + top(i + 1, 4 - pick.length) <= best.total) break;
      if (stars + item.stars > MAX_STARS + 1e-9) continue;
      pick.push(item);
      search(i + 1, total + item.center, stars + item.stars);
      pick.pop();
    }
  };
  search(0, 0, 0);
  return best;
}

export function createLineupService(query) {
  let cached = null;
  let cachedAt = 0;
  let failedAt = 0;
  let inFlight = null;

  async function build() {
    const data = await query(FIXTURES_QUERY, {});
    const now = Date.now();
    const seen = new Set();
    const games = [];
    for (const fixture of [data?.so5?.live, data?.so5?.upcoming]) {
      for (const game of fixture?.games || []) {
        if (seen.has(game.id)) continue;
        seen.add(game.id);
        games.push(game);
      }
    }
    // The next evening whose first game has not started yet (a Sorare lineup locks at the first game).
    const nights = new Map();
    for (const game of games.sort((x, y) => Date.parse(x.date) - Date.parse(y.date))) {
      const key = nightKey(game.date);
      if (!nights.has(key)) nights.set(key, []);
      nights.get(key).push(game);
    }
    const nightEntry = [...nights.entries()].find(([, list]) => Date.parse(list[0].date) > now);
    if (!nightEntry) return { status: 'no_games', updatedAt: new Date().toISOString() };
    const [key, night] = nightEntry;

    const details = [];
    for (let i = 0; i < night.length; i += 4) {
      const batch = night.slice(i, i + 4);
      details.push(...await Promise.all(batch.map(game => query(GAME_QUERY, { id: game.id }).then(result => result?.anyGame).catch(() => null))));
    }

    const candidates = new Map();
    night.forEach((game, index) => {
      const detail = details[index];
      for (const score of detail?.playerGameScores || []) {
        const player = score.anyPlayer;
        const projection = num(score.projectedScore);
        const stars = num(player?.gameplayTierStars);
        if (!player?.slug || !projection || projection <= 0 || stars === null || stars <= 0) continue;
        const club = player.activeClub?.slug;
        const home = club === game.homeTeam?.slug;
        if (!home && club !== game.awayTeam?.slug) continue;
        const l5 = num(player.l5);
        const l10 = num(player.l10);
        const result = forecast(projection, l5, l10);
        if (!result || result.center <= 0) continue;
        const team = home ? game.homeTeam : game.awayTeam;
        const opponent = home ? game.awayTeam : game.homeTeam;
        candidates.set(player.slug, {
          slug: player.slug,
          name: player.displayName,
          avatar: player.avatarPictureUrl || null,
          tier: player.gameplayTier || null,
          stars,
          projection,
          l5,
          l10,
          center: result.center,
          level: result.level,
          home,
          gameDate: game.date,
          team: { name: team?.name || '', logo: team?.pictureUrl || null },
          opponent: { name: opponent?.name || '', logo: opponent?.pictureUrl || null }
        });
      }
    });

    const base = {
      status: 'ok',
      updatedAt: new Date().toISOString(),
      night: { key, firstGame: night[0].date, gameCount: night.length },
      games: night.map(game => ({
        date: game.date,
        home: { name: game.homeTeam?.name || '', logo: game.homeTeam?.pictureUrl || null },
        away: { name: game.awayTeam?.name || '', logo: game.awayTeam?.pictureUrl || null }
      }))
    };
    const lineup = bestLineup([...candidates.values()]);
    if (!lineup) return { ...base, status: 'no_lineup' };

    const players = lineup.picks.sort((a, b) => b.center - a.center).map(item => {
      const center = Math.round(item.center);
      return { ...item, center, low: Math.max(0, center - HALF_WINDOW), high: center + HALF_WINDOW, perStar: Math.round((item.center / item.stars) * 10) / 10 };
    });
    const chosen = new Set(players.map(item => item.slug));
    // Bonus pick: the best points per star outside the lineup (2 stars or less, decent projection).
    const bargain = [...candidates.values()]
      .filter(item => !chosen.has(item.slug) && item.stars <= 2 && item.center >= 15)
      .sort((a, b) => b.center / b.stars - a.center / a.stars)[0] || null;
    const totals = players.reduce((acc, item) => ({ low: acc.low + item.low, high: acc.high + item.high, center: acc.center + item.center, stars: acc.stars + item.stars }), { low: 0, high: 0, center: 0, stars: 0 });
    return {
      ...base,
      players,
      totals,
      bargain: bargain ? { ...bargain, center: Math.round(bargain.center), perStar: Math.round((bargain.center / bargain.stars) * 10) / 10 } : null
    };
  }

  return async function getLineup() {
    const now = Date.now();
    const firstGamePassed = cached?.night && Date.parse(cached.night.firstGame) <= now;
    if (cached && now - cachedAt < CACHE_MS && !firstGamePassed) return cached;
    if (!cached && failedAt && now - failedAt < ERROR_RETRY_MS) throw new Error('lineup_unavailable');
    if (!inFlight) {
      inFlight = build()
        .then(result => { cached = result; cachedAt = Date.now(); failedAt = 0; return result; })
        .catch(error => { failedAt = Date.now(); if (cached) return cached; throw error; })
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  };
}
