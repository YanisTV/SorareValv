import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLineupService } from './lineup.mjs';

const production = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
const host = process.env.HOST || (production ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 3210);
const redirectUri = process.env.SORARE_REDIRECT_URI || `http://localhost:${port}/callback`;
const secureCookies = redirectUri.startsWith('https://');
// Domaine officiel du site (celui de l'adresse de retour Sorare). En ligne, on y renvoie les visiteurs arrivés par une autre adresse (ex. xxx.onrender.com).
const canonicalHost = new URL(redirectUri).host;
const redirectToCanonical = production && !/^(localhost|127\.0\.0\.1)(:|$)/.test(canonicalHost);
const clientId = process.env.SORARE_CLIENT_ID;
const clientSecret = process.env.SORARE_CLIENT_SECRET;
const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public');

// Une session par navigateur : le jeton Sorare reste sur le serveur, le navigateur n'a qu'un identifiant aléatoire.
const SESSION_COOKIE = secureCookies ? '__Host-sv_session' : 'sv_session';
const STATE_COOKIE = secureCookies ? '__Host-sv_state' : 'sv_state';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;
const sessions = new Map();
const scoreCache = new Map();
const summaryCache = new Map();
const scheduleCache = new Map();
const recentCache = new Map();

// Les caches ne contiennent que des données publiques de joueurs (scores, moyennes, calendrier), partagées entre visiteurs.
// On les vide régulièrement pour garder des données fraîches et une mémoire bornée.
setInterval(() => {
  for (const cache of [scoreCache, summaryCache, scheduleCache, recentCache]) cache.clear();
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastSeen > SESSION_TTL_MS) sessions.delete(id);
    else session.gallery?.forEach((entry, key) => { if (now - entry.at > GALLERY_CACHE_MS) session.gallery.delete(key); });
  }
}, 15 * 60 * 1000).unref();

function parseCookies(req) {
  const cookies = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function cookie(name, value, maxAgeSeconds) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureCookies ? '; Secure' : ''}`;
}

function currentSession(req) {
  const id = parseCookies(req)[SESSION_COOKIE];
  if (!id || !/^[a-f0-9]{64}$/.test(id)) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (Date.now() - session.lastSeen > SESSION_TTL_MS) { sessions.delete(id); return null; }
  session.lastSeen = Date.now();
  return { id, ...session, ref: session };
}

function createSession(token) {
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
    if (oldest) sessions.delete(oldest[0]);
  }
  const id = randomBytes(32).toString('hex');
  sessions.set(id, { token, lastSeen: Date.now() });
  return id;
}

function safeEqual(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const SCORE_QUERY = `query RecentPlayerScores($slug:String!,$first:Int!,$after:String){anyPlayer(slug:$slug){__typename slug displayName scores:allPlayerGameScores(first:$first,after:$after){edges{cursor node{__typename score scoreStatus anyGame{id date homeTeam{name} awayTeam{name}} ... on PlayerGameScore{allAroundScore decisiveScore{totalScore}} ... on BasketballPlayerGameScore{detailedScore{stat totalScore}}}} pageInfo{endCursor hasNextPage}}}}`;
const SUMMARY_QUERY = `query PlayerSummary($slug:String!){anyPlayer(slug:$slug){aaL5:averageScore(type:LAST_FIVE_AVERAGE_ALL_AROUND_SCORE) aaL10:averageScore(type:LAST_TEN_PLAYED_AVERAGE_ALL_AROUND_SCORE) dsL5:averageScore(type:LAST_FIVE_AVERAGE_DECISIVE_SCORE) nbaL5:averageScore(type:LAST_FIVE_SO5_AVERAGE_SCORE) l10:averageScore(type:LAST_TEN_PLAYED_SO5_AVERAGE_SCORE)}}`;
const SCHEDULE_QUERY = `query PlayerSchedule($slug:String!,$first:Int!){anyPlayer(slug:$slug){anyFutureGames(first:$first){nodes{id date statusTyped homeTeam{name} awayTeam{name} competition{name} so5Fixture{slug gameWeek shortDisplayName} playerGameScore(playerSlug:$slug){projectedScore}}}}}`;
const FOOTBALL_GALLERY_QUERY = `query MyCards($sport:Sport!,$first:Int!,$after:String,$rarities:[Rarity!],$positions:[Position!]){currentUser{cards(first:$first,sport:$sport,after:$after,rarities:$rarities,positions:$positions){totalCount nodes{slug displayRarity cardEditionName gameplayTier gameplayTierStars anyPositions pictureUrl(derivative:"tinified") anyPlayer{slug displayName avatarPictureUrl activeClub{slug} aaL5:averageScore(type:LAST_FIVE_AVERAGE_ALL_AROUND_SCORE) aaL10:averageScore(type:LAST_TEN_PLAYED_AVERAGE_ALL_AROUND_SCORE) dsL5:averageScore(type:LAST_FIVE_AVERAGE_DECISIVE_SCORE) nextClassicFixtureProjectedScore nextClassicFixtureProjectedGrade{grade reliabilityBasisPoints} nextDailyFixtureProjectedScore nextDailyFixtureProjectedGrade{grade reliabilityBasisPoints} nextGame{date homeTeam{name slug pictureUrl ... on Club{domesticLeagueRanking}} awayTeam{name slug pictureUrl ... on Club{domesticLeagueRanking}} ... on Game{homeStats{... on FootballTeamGameStats{winOddsBasisPoints drawOddsBasisPoints loseOddsBasisPoints cleanSheetOdds threeGoalsOdds}} awayStats{... on FootballTeamGameStats{winOddsBasisPoints drawOddsBasisPoints loseOddsBasisPoints cleanSheetOdds threeGoalsOdds}}}}}} pageInfo{endCursor hasNextPage}}}}`;
const CARD_COUNT_QUERY = `query CardCount($sport:Sport!){currentUser{cards(first:1,sport:$sport){totalCount}}}`;
const NBA_GALLERY_QUERY = `query MyCards($sport:Sport!,$first:Int!,$after:String,$rarities:[Rarity!],$positions:[Position!]){currentUser{cards(first:$first,sport:$sport,after:$after,rarities:$rarities,positions:$positions){totalCount nodes{slug displayRarity cardEditionName gameplayTier gameplayTierStars anyPositions pictureUrl(derivative:"tinified") anyPlayer{slug displayName avatarPictureUrl activeClub{slug} nbaL5:averageScore(type:LAST_FIVE_SO5_AVERAGE_SCORE) l10:averageScore(type:LAST_TEN_PLAYED_SO5_AVERAGE_SCORE) nextClassicFixtureProjectedScore nextClassicFixtureProjectedGrade{grade reliabilityBasisPoints} nextDailyFixtureProjectedScore nextDailyFixtureProjectedGrade{grade reliabilityBasisPoints} nextGame{date homeTeam{name slug pictureUrl} awayTeam{name slug pictureUrl}}}} pageInfo{endCursor hasNextPage}}}}`;

const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' };

function sendJson(res, status, value) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sendPage(res, status, content, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': 'no-store' });
  res.end(content);
}

// Jeton spécial pour les requêtes publiques (sans compte), ex. la lineup du soir de la page d'accueil.
const PUBLIC_ACCESS = Symbol('public');

async function graphql(token, query, variables) {
  if (!token) throw new Error('not_connected');
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch('https://api.sorare.com/graphql', {
        method: 'POST',
        headers: token === PUBLIC_ACCESS ? { 'content-type': 'application/json' } : { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ query, variables })
      });
      const body = await response.json().catch(() => ({}));
      const graphErrors = (body.errors || []).map(error => error.message || '').join('; ');
      const retryable = response.status === 429 || response.status >= 500
        || /rate.?limit|too many requests|temporar|timeout|service unavailable/i.test(graphErrors);
      if (!response.ok || body.errors?.length) {
        lastError = new Error(`Sorare API ${response.status}: ${graphErrors || response.statusText || 'erreur inconnue'}`);
        if (!retryable || attempt === 3) throw lastError;
        const retryAfter = Number(response.headers.get('retry-after'));
        await new Promise(resolve => setTimeout(resolve, Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 10000)
          : 700 * (attempt + 1)));
        continue;
      }
      return body.data;
    } catch (error) {
      lastError = error;
      if (error.message.startsWith('Sorare API ') && !/429|5\d\d|rate.?limit|too many requests|temporar|timeout|service unavailable/i.test(error.message)) throw error;
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
  throw lastError || new Error('sorare_api_error');
}

async function readScores(token, player, sport) {
  let after;
  const records = [];
  let calls = 0;
  while (records.filter(row => row.scoreStatus === 'FINAL').length < 20 && calls < 16) {
    const data = await graphql(token, SCORE_QUERY, { slug: player, first: 5, after });
    calls++;
    const result = data.anyPlayer;
    if (!result) throw new Error('player_not_found');
    const edges = result.scores.edges || [];
    records.push(...edges.map(edge => edge.node));
    const page = result.scores.pageInfo;
    if (!page.hasNextPage || !edges.length) break;
    after = page.endCursor;
  }

  const appearances = [];
  let nonFinal = 0;
  for (const row of records) {
    if (row.scoreStatus === 'FINAL') appearances.push(row);
    else nonFinal++;
    if (appearances.length === 20) break;
  }
  const key = sport === 'FOOTBALL' ? 'allAroundScore' : 'score';
  const average = rows => rows.length ? rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) / rows.length : null;
  const last5 = appearances.slice(0, 5);
  const windows = [0, 1, 2, 3].map(index => {
    const group = appearances.slice(index * 5, index * 5 + 5);
    return {
      count: group.length,
      average: average(group),
      ...(sport === 'FOOTBALL' ? {
        dsAverage: group.length ? group.reduce((sum, row) => sum + (Number(row.decisiveScore?.totalScore) || 0), 0) / group.length : null
      } : {})
    };
  });
  const weighted = windows.every(window => window.count === 5 && window.average !== null)
    ? windows.reduce((sum, window, index) => sum + window.average * [0.4, 0.3, 0.2, 0.1][index], 0)
    : null;
  const details = {};
  if (sport === 'NBA' && last5.length) {
    for (const row of last5) {
      for (const item of row.detailedScore || []) details[item.stat] = (details[item.stat] || 0) + (Number(item.totalScore) || 0) / last5.length;
    }
  }
  return {
    sport,
    player: player,
    appearances: appearances.length,
    nonFinal,
    l5: average(last5),
    dsL5: sport === 'FOOTBALL' && last5.length
      ? last5.reduce((sum, row) => sum + (Number(row.decisiveScore?.totalScore) || 0), 0) / last5.length
      : null,
    weighted,
    latestValues: last5.map(row => sport === 'FOOTBALL' ? row.allAroundScore : row.score),
    games: appearances.map(row => ({
      id: row.anyGame?.id || `${player}:${row.anyGame?.date || appearances.indexOf(row)}`,
      date: row.anyGame?.date || null,
      homeTeam: row.anyGame?.homeTeam?.name || null,
      awayTeam: row.anyGame?.awayTeam?.name || null,
      score: row[key],
      ds: sport === 'FOOTBALL' ? row.decisiveScore?.totalScore ?? null : null,
      stats: sport === 'NBA' ? (row.detailedScore || []).map(item => ({ stat: item.stat, value: item.totalScore })) : []
    })),
    statBreakdown: sport === 'NBA'
      ? Object.entries(details).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 8)
      : [],
    windows
  };
}

// Next game as shown in the MATCH cell: logos, league rank, and win / draw / win odds (home view).
function matchDetails(game) {
  if (!game) return null;
  const pct = value => value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) / 100);
  // Sorare gives decimal betting odds for these two (4.5 -> 22 %).
  const fromDecimal = value => value == null || !(Number(value) > 0) ? null : Math.round(100 / Number(value));
  const team = (club, stats) => club ? {
    name: club.name || null,
    slug: club.slug || null,
    logo: club.pictureUrl || null,
    rank: club.domesticLeagueRanking ?? null,
    cleanSheet: fromDecimal(stats?.cleanSheetOdds),
    threeGoals: fromDecimal(stats?.threeGoalsOdds)
  } : null;
  const home = game.homeStats;
  return {
    date: game.date || null,
    home: team(game.homeTeam, game.homeStats),
    away: team(game.awayTeam, game.awayStats),
    homeWin: pct(home?.winOddsBasisPoints),
    draw: pct(home?.drawOddsBasisPoints),
    awayWin: pct(home?.loseOddsBasisPoints ?? game.awayStats?.winOddsBasisPoints)
  };
}

// Gallery page size: Sorare caps query "complexity", so a page is halved (down to 10) when it is too heavy.
const galleryPageSize = { FOOTBALL: 50, NBA: 50 };
const GALLERY_CACHE_MS = 10 * 60 * 1000;
// The browser reads the gallery in several slices at once (one per rarity, and per position for the big ones).
const GALLERY_RARITIES = ['common', 'limited', 'rare', 'super_rare', 'unique', 'custom_series'];
const GALLERY_POSITIONS = ['Goalkeeper', 'Defender', 'Midfielder', 'Forward', 'Coach', 'Unknown', 'basketball_guard', 'basketball_forward', 'basketball_center'];

async function galleryPage(token, sport, after, rarity = null, position = null) {
  const query = sport === 'FOOTBALL' ? FOOTBALL_GALLERY_QUERY : NBA_GALLERY_QUERY;
  const filters = { rarities: rarity ? [rarity] : null, positions: position ? [position] : null };
  while (true) {
    try { return await graphql(token, query, { sport, first: galleryPageSize[sport], after, ...filters }); }
    catch (error) {
      if (!/complexity/i.test(error.message) || galleryPageSize[sport] <= 10) throw error;
      galleryPageSize[sport] = Math.max(10, Math.floor(galleryPageSize[sport] / 2));
      console.warn(`Requête Sorare trop lourde : pages de ${galleryPageSize[sport]} cartes.`);
    }
  }
}

// Gallery pages kept for one visitor; fresh=1 forgets those of the sport.
function galleryCache(session, sport, url) {
  const cache = session.ref.gallery || (session.ref.gallery = new Map());
  if (url.searchParams.get('fresh') === '1') {
    for (const key of [...cache.keys()]) if (key.startsWith(`${sport}:`)) cache.delete(key);
  }
  return cache;
}

// One gallery page as sent to the browser.
function galleryPayload(sport, data) {
  const connection = data.currentUser?.cards;
  if (!connection) throw new Error('gallery_unavailable');
  return {
    totalCount: connection.totalCount,
    cards: connection.nodes.map(card => {
      return {
        slug: card.slug,
        rarity: card.displayRarity,
        tier: card.gameplayTier,
        stars: card.gameplayTierStars,
        edition: card.cardEditionName || null,
        projection: card.anyPlayer?.nextClassicFixtureProjectedScore ?? card.anyPlayer?.nextDailyFixtureProjectedScore ?? null,
        projectionGrade: card.anyPlayer?.nextClassicFixtureProjectedGrade?.grade ?? card.anyPlayer?.nextDailyFixtureProjectedGrade?.grade ?? null,
        projectionReliability: card.anyPlayer?.nextClassicFixtureProjectedGrade?.reliabilityBasisPoints ?? card.anyPlayer?.nextDailyFixtureProjectedGrade?.reliabilityBasisPoints ?? null,
        avatarUrl: card.anyPlayer?.avatarPictureUrl || null,
        matchSide: card.anyPlayer?.activeClub?.slug && card.anyPlayer.activeClub.slug === card.anyPlayer?.nextGame?.homeTeam?.slug
          ? 'HOME'
          : card.anyPlayer?.activeClub?.slug && card.anyPlayer.activeClub.slug === card.anyPlayer?.nextGame?.awayTeam?.slug ? 'AWAY' : null,
        matchDate: card.anyPlayer?.nextGame?.date || null,
        matchHomeTeam: card.anyPlayer?.nextGame?.homeTeam?.name || null,
        matchAwayTeam: card.anyPlayer?.nextGame?.awayTeam?.name || null,
        match: matchDetails(card.anyPlayer?.nextGame),
        imageUrl: card.pictureUrl,
        positions: card.anyPositions || [],
        playerSlug: card.anyPlayer?.slug || null,
        name: card.anyPlayer?.displayName || 'Joueur inconnu',
        summary: card.anyPlayer ? {
          l5: sport === 'FOOTBALL' ? card.anyPlayer.aaL5 : card.anyPlayer.nbaL5,
          l10Aa: sport === 'FOOTBALL' ? card.anyPlayer.aaL10 : null,
          dsL5: sport === 'FOOTBALL' ? card.anyPlayer.dsL5 : null,
          l10: card.anyPlayer.l10 ?? null
        } : null
      };
    }),
    endCursor: connection.pageInfo.endCursor,
    hasNextPage: connection.pageInfo.hasNextPage
  };
}

async function handleApi(req, res, url) {
  const session = currentSession(req);
  if (!session) return sendJson(res, 401, { error: 'not_connected' });
  const token = session.token;
  if (url.pathname === '/api/session') return sendJson(res, 200, { connected: true });

  if (url.pathname === '/api/cards') {
    const sport = url.searchParams.get('sport');
    if (!['FOOTBALL', 'NBA'].includes(sport)) return sendJson(res, 400, { error: 'sport_invalid' });
    const after = url.searchParams.get('after') || null;
    const rarity = url.searchParams.get('rarity') || null;
    const position = url.searchParams.get('position') || null;
    if ((rarity && !GALLERY_RARITIES.includes(rarity)) || (position && !GALLERY_POSITIONS.includes(position))) return sendJson(res, 400, { error: 'filter_invalid' });
    // Pages already read for this visitor are kept 10 minutes: switching sport or reloading does not
    // query Sorare again. The refresh button starts over (fresh=1 on /api/cards-count).
    const cache = galleryCache(session, sport, url);
    const cacheKey = `${sport}:${rarity || ''}:${position || ''}:${after || ''}`;
    const cached = cache.get(cacheKey);
    if (!cached || Date.now() - cached.at > GALLERY_CACHE_MS) {
      cache.set(cacheKey, { at: Date.now(), payload: galleryPage(token, sport, after, rarity, position).then(data => galleryPayload(sport, data)) });
    }
    try {
      return sendJson(res, 200, await cache.get(cacheKey).payload);
    } catch (error) {
      cache.delete(cacheKey);
      console.error(`Sorare gallery page failed (${sport}):`, error.message);
      return sendJson(res, 502, { error: 'gallery_unavailable', detail: error.message });
    }
  }

  // Number of cards in the gallery, used to check that the slices read in parallel add up.
  if (url.pathname === '/api/cards-count') {
    const sport = url.searchParams.get('sport');
    if (!['FOOTBALL', 'NBA'].includes(sport)) return sendJson(res, 400, { error: 'sport_invalid' });
    galleryCache(session, sport, url);
    try {
      const data = await graphql(token, CARD_COUNT_QUERY, { sport });
      return sendJson(res, 200, { totalCount: data.currentUser?.cards?.totalCount ?? null });
    } catch (error) {
      return sendJson(res, 502, { error: 'count_unavailable' });
    }
  }

  // Last 5 finished appearances (full score, plus AA and DS in football) for the L5 mini chart.
  if (url.pathname === '/api/recent') {
    const slug = url.searchParams.get('slug') || '';
    const sport = url.searchParams.get('sport') || '';
    if (!/^[a-z0-9-]{1,160}$/i.test(slug) || !['FOOTBALL', 'NBA'].includes(sport)) {
      return sendJson(res, 400, { error: 'player_invalid' });
    }
    const cacheKey = `${sport}:${slug}`;
    if (!recentCache.has(cacheKey)) {
      recentCache.set(cacheKey, (async () => {
        // Pages of 5 keep the query under Sorare's complexity cap; a 2nd page covers non-final scores.
        const nodes = [];
        let after;
        for (let call = 0; call < 2 && nodes.filter(row => row.scoreStatus === 'FINAL').length < 5; call++) {
          const data = await graphql(token, SCORE_QUERY, { slug, first: 5, after });
          const scores = data.anyPlayer?.scores;
          nodes.push(...(scores?.edges || []).map(edge => edge.node));
          if (!scores?.pageInfo?.hasNextPage) break;
          after = scores.pageInfo.endCursor;
        }
        return nodes;
      })().then(nodes => {
        const rows = nodes.filter(row => row.scoreStatus === 'FINAL').slice(0, 5);
        return rows.map(row => ({
          date: row.anyGame?.date || null,
          score: Number(row.score) || 0,
          aa: sport === 'FOOTBALL' ? row.allAroundScore ?? null : null,
          ds: sport === 'FOOTBALL' ? row.decisiveScore?.totalScore ?? null : null
        }));
      }).catch(() => null));
    }
    const games = await recentCache.get(cacheKey);
    if (!games) {
      recentCache.delete(cacheKey);
      return sendJson(res, 502, { error: 'recent_unavailable' });
    }
    return sendJson(res, 200, { games });
  }

  if (url.pathname === '/api/summary') {
    const slug = url.searchParams.get('slug') || '';
    const sport = url.searchParams.get('sport') || '';
    if (!/^[a-z0-9-]{1,160}$/i.test(slug) || !['FOOTBALL', 'NBA'].includes(sport)) {
      return sendJson(res, 400, { error: 'player_invalid' });
    }
    const cacheKey = `${sport}:${slug}`;
    if (!summaryCache.has(cacheKey)) {
      summaryCache.set(cacheKey, graphql(token, SUMMARY_QUERY, { slug }).then(data => data.anyPlayer || null).catch(() => null));
    }
    const summary = await summaryCache.get(cacheKey);
    if (!summary) {
      summaryCache.delete(cacheKey);
      return sendJson(res, 502, { error: 'summary_unavailable' });
    }
    return sendJson(res, 200, {
      l5: sport === 'FOOTBALL' ? summary.aaL5 : summary.nbaL5,
      l10Aa: sport === 'FOOTBALL' ? summary.aaL10 : null,
      dsL5: sport === 'FOOTBALL' ? summary.dsL5 : null,
      l10: summary.l10
    });
  }

  if (url.pathname === '/api/player') {
    const slug = url.searchParams.get('slug') || '';
    const sport = url.searchParams.get('sport') || '';
    if (!/^[a-z0-9-]{1,160}$/i.test(slug) || !['FOOTBALL', 'NBA'].includes(sport)) {
      return sendJson(res, 400, { error: 'player_invalid' });
    }
    const cacheKey = `${sport}:${slug}`;
    if (!scoreCache.has(cacheKey)) {
      scoreCache.set(cacheKey, readScores(token, slug, sport).catch(() => null));
    }
    const scores = await scoreCache.get(cacheKey);
    if (!scores) {
      scoreCache.delete(cacheKey);
      return sendJson(res, 502, { error: 'scores_unavailable' });
    }
    return sendJson(res, 200, scores);
  }

  if (url.pathname === '/api/schedule') {
    const slug = url.searchParams.get('slug') || '';
    const sport = url.searchParams.get('sport') || '';
    if (!/^[a-z0-9-]{1,160}$/i.test(slug) || !['FOOTBALL', 'NBA'].includes(sport)) {
      return sendJson(res, 400, { error: 'player_invalid' });
    }
    const cacheKey = `${sport}:${slug}`;
    if (!scheduleCache.has(cacheKey)) {
      scheduleCache.set(cacheKey, graphql(token, SCHEDULE_QUERY, { slug, first: 30 }).then(data => data.anyPlayer?.anyFutureGames?.nodes || null).catch(() => null));
    }
    const games = await scheduleCache.get(cacheKey);
    if (!games) {
      scheduleCache.delete(cacheKey);
      return sendJson(res, 502, { error: 'schedule_unavailable' });
    }
    return sendJson(res, 200, {
      games: games.map(game => ({
        id: game.id,
        date: game.date,
        status: game.statusTyped,
        homeTeam: game.homeTeam?.name || 'Équipe domicile',
        awayTeam: game.awayTeam?.name || 'Équipe extérieure',
        competition: game.competition?.name || null,
        fixture: game.so5Fixture?.shortDisplayName || null,
        gameWeek: game.so5Fixture?.gameWeek ?? null,
        projectedScore: game.playerGameScore?.projectedScore ?? null
      }))
    });
  }

  if (url.pathname === '/api/logout' && req.method === 'POST') {
    sessions.delete(session.id);
    res.setHeader('set-cookie', cookie(SESSION_COOKIE, '', 0));
    return sendJson(res, 200, { connected: false });
  }
  return sendJson(res, 404, { error: 'not_found' });
}

const lineupOfTheNight = createLineupService((query, variables) => graphql(PUBLIC_ACCESS, query, variables));

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (redirectToCanonical && req.method === 'GET' && req.headers.host && req.headers.host !== canonicalHost) {
    res.writeHead(301, { location: `https://${canonicalHost}${url.pathname}${url.search}`, 'cache-control': 'no-store' });
    return res.end();
  }
  if (url.pathname === '/api/lineup-du-soir') {
    try { return sendJson(res, 200, await lineupOfTheNight()); }
    catch { return sendJson(res, 503, { status: 'unavailable' }); }
  }
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);

  if (req.method !== 'GET') return sendPage(res, 405, 'Méthode refusée');
  if (url.pathname === '/login') {
    if (!clientId || !clientSecret) return sendPage(res, 500, 'Configuration Sorare manquante. Ferme cette fenêtre, configure les variables dans PowerShell puis relance le site.');
    const state = randomBytes(32).toString('hex');
    const auth = new URL('https://sorare.com/oauth/authorize');
    auth.searchParams.set('client_id', clientId);
    auth.searchParams.set('redirect_uri', redirectUri);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('scope', '');
    auth.searchParams.set('state', state);
    res.writeHead(302, { location: auth.toString(), 'cache-control': 'no-store', 'set-cookie': cookie(STATE_COOKIE, state, 600) });
    return res.end();
  }

  if (url.pathname === '/callback') {
    const returnedState = url.searchParams.get('state') || '';
    const expectedState = parseCookies(req)[STATE_COOKIE];
    res.setHeader('set-cookie', cookie(STATE_COOKIE, '', 0));
    if (!safeEqual(returnedState, expectedState)) {
      return sendPage(res, 400, 'La vérification de sécurité a échoué. Recommence la connexion au site. <a href="/">Retour</a>');
    }
    if (url.searchParams.get('error')) return sendPage(res, 400, 'Connexion Sorare annulée. Aucune carte n’a été lue. <a href="/">Réessayer</a>');
    const code = url.searchParams.get('code');
    if (!code) return sendPage(res, 400, 'Sorare n’a pas renvoyé le code de connexion. <a href="/">Réessayer</a>');
    try {
      const response = await fetch('https://api.sorare.com/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.access_token) throw new Error('oauth_failed');
      const sessionId = createSession(result.access_token);
      res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'set-cookie': [cookie(STATE_COOKIE, '', 0), cookie(SESSION_COOKIE, sessionId, SESSION_TTL_MS / 1000)] });
      return res.end();
    } catch {
      return sendPage(res, 502, 'Connexion Sorare impossible. Vérifie le Client ID, le secret et l’URL de retour enregistrée dans Sorare. <a href="/">Réessayer</a>');
    }
  }

  const staticFiles = {
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/builder.css': ['builder.css', 'text/css; charset=utf-8'],
    '/polish.css': ['polish.css', 'text/css; charset=utf-8'],
    '/noel.css': ['noel.css', 'text/css; charset=utf-8'],
    '/mobile.css': ['mobile.css', 'text/css; charset=utf-8'],
    '/noel.js': ['noel.js', 'text/javascript; charset=utf-8'],
    '/SorareValv-logo.png': ['SorareValv-logo.png', 'image/png']
  };
  if (staticFiles[url.pathname]) {
    const [file, type] = staticFiles[url.pathname];
    try { return sendPage(res, 200, await readFile(join(publicDir, file)), type); }
    catch { return sendPage(res, 404, 'Fichier introuvable'); }
  }

  if (url.pathname === '/') {
    try {
      let page = await readFile(join(publicDir, 'index.html'), 'utf8');
      page = page.replace('<!-- CONNECTION_STATE -->', currentSession(req)
        ? '<span id="server-session" data-connected="true"></span>'
        : '<span id="server-session" data-connected="false"></span>');
      return sendPage(res, 200, page);
    } catch {
      return sendPage(res, 500, 'Le site n’a pas pu charger son interface.');
    }
  }
  return sendPage(res, 404, 'Page introuvable');
});

server.listen(port, host, () => console.log(production ? `SorareValv en ligne (port ${port})` : `SorareValv prêt sur http://localhost:${port}`));
