(() => {
    'use strict';

    const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
    const REFRESH_INTERVAL = 90_000;
    const SPORTS = {
        soccer: {
            label: 'Football',
            leagues: [
                ['eng.1', 'Premier League'], ['esp.1', 'LaLiga'], ['ita.1', 'Serie A'],
                ['ger.1', 'Bundesliga'], ['fra.1', 'Ligue 1'], ['uefa.champions', 'UEFA Champions League']
            ]
        },
        basketball: { label: 'Basketball', leagues: [['nba', 'NBA']] },
        baseball: { label: 'Baseball', leagues: [['mlb', 'MLB']] },
        hockey: { label: 'Ice Hockey', leagues: [['nhl', 'NHL']] },
        football: { label: 'American Football', leagues: [['nfl', 'NFL']] }
    };
    const SPORT_BUTTONS = [
        ['All Sports', 'all'], ['Football', 'soccer'], ['Basketball', 'basketball'],
        ['Baseball', 'baseball'], ['Ice Hockey', 'hockey']
    ];
    const state = { sport: 'soccer', leagueFilter: null, filter: 'all', events: [], failed: false, search: '', detailsEvent: null };
    let activeRequest = 0;
    const root = document.getElementById('match-container');
    if (!root) return;

    const statusBar = document.createElement('div');
    statusBar.id = 'espn-feed-status';
    statusBar.className = 'flex items-center justify-between gap-3 px-1 text-xs text-slate-400';
    root.before(statusBar);

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
    const endpointFor = (sport, league) => `${ESPN_BASE}/${sport}/${league}/scoreboard`;
    const todayParam = () => {
        const now = new Date();
        return `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
    };
    const shortCode = (team) => team.abbreviation || team.shortDisplayName || team.displayName || '?';
    const gameStatus = (event) => event.status?.type || event.competitions?.[0]?.status?.type || {};
    const liveNow = (event) => gameStatus(event).state === 'in';
    const eventTime = (event) => {
        const type = gameStatus(event);
        if (type.state === 'in') {
            const clock = event.status?.displayClock || event.competitions?.[0]?.status?.displayClock;
            const period = event.status?.period || event.competitions?.[0]?.status?.period;
            return clock ? `${clock}${period ? ` · ${period}` : ''}` : (type.shortDetail || 'LIVE');
        }
        return type.shortDetail || type.description || (event.date ? new Date(event.date).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Scheduled');
    };
    const getTeams = (event) => {
        const competitors = event.competitions?.[0]?.competitors || [];
        return {
            home: competitors.find((team) => team.homeAway === 'home') || competitors[0] || {},
            away: competitors.find((team) => team.homeAway === 'away') || competitors[1] || {}
        };
    };
    const score = (team) => team.score === undefined || team.score === null || team.score === '' ? '–' : team.score;
    const isFinal = (event) => gameStatus(event).completed === true || gameStatus(event).state === 'post';
    const keyFor = (event) => String(event.id);
    const favorites = () => {
        try { return new Set(JSON.parse(localStorage.getItem('scorehub:espn-favorites') || '[]')); }
        catch { return new Set(); }
    };
    const saveFavorites = (items) => localStorage.setItem('scorehub:espn-favorites', JSON.stringify([...items]));

    async function loadSport(sport, leagueId = null) {
        const requestId = ++activeRequest;
        const leagues = sport === 'all'
            ? Object.entries(SPORTS).flatMap(([key, value]) => value.leagues.map(([id, name]) => [key, id, name]))
            : (SPORTS[sport]?.leagues || []).filter(([id]) => !leagueId || id === leagueId).map(([id, name]) => [sport, id, name]);
        if (!leagues.length) return;
        state.sport = sport;
        state.leagueFilter = leagueId;
        state.failed = false;
        statusBar.innerHTML = '<span class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Connecting to ESPN scoreboard…</span><span>ESPN</span>';
        root.innerHTML = '<div class="bg-[#111827] border border-slate-800 rounded-3xl p-8 text-center text-sm text-slate-400">Loading scores…</div>';
        updateSportButtons();
        updatePopularButtons();
        const date = todayParam();
        const results = await Promise.allSettled(leagues.map(async ([sportKey, leagueId, leagueName]) => {
            const response = await fetch(`${endpointFor(sportKey, leagueId)}?dates=${date}`, {
                headers: { Accept: 'application/json' }, cache: 'no-store'
            });
            if (!response.ok) throw new Error(`${leagueName}: HTTP ${response.status}`);
            const payload = await response.json();
            return (payload.events || []).map((event) => ({ ...event, _league: leagueName, _sport: sportKey, _leagueId: leagueId }));
        }));
        if (requestId !== activeRequest) return;
        const successful = results.filter((result) => result.status === 'fulfilled');
        state.events = successful.flatMap((result) => result.value);
        state.failed = successful.length === 0;
        state.events.sort((a, b) => Number(liveNow(b)) - Number(liveNow(a)) || new Date(a.date || 0) - new Date(b.date || 0));
        render();
    }

    function filteredEvents() {
        const term = state.search.toLowerCase().trim();
        const saved = favorites();
        return state.events.filter((event) => {
            if (state.leagueFilter && event._leagueId !== state.leagueFilter) return false;
            const status = gameStatus(event);
            if (state.filter === 'live' && !liveNow(event)) return false;
            if (state.filter === 'ht' && !/half|break/i.test(`${status.shortDetail || ''} ${event.status?.type?.name || ''}`)) return false;
            if (state.filter === 'favorites' && !saved.has(keyFor(event))) return false;
            if (term) {
                const { home, away } = getTeams(event);
                const haystack = `${event.name || ''} ${event._league || ''} ${home.team?.displayName || home.name || ''} ${away.team?.displayName || away.name || ''}`.toLowerCase();
                if (!haystack.includes(term)) return false;
            }
            return true;
        });
    }

    function matchCard(event) {
        const { home, away } = getTeams(event);
        const id = keyFor(event);
        const saved = favorites().has(id);
        const status = gameStatus(event);
        const live = liveNow(event);
        const final = isFinal(event);
        const homeName = home.team?.displayName || home.name || 'Home';
        const awayName = away.team?.displayName || away.name || 'Away';
        const homeCode = shortCode(home.team || home);
        const awayCode = shortCode(away.team || away);
        const scoreClass = live || final ? 'text-emerald-400' : 'text-slate-300';
        const labelClass = live ? 'text-red-400 bg-red-500/10' : 'text-slate-400 bg-slate-800/70';
        return `<article class="bg-[#111827] hover:bg-[#151d2e] border border-slate-800 rounded-3xl p-5 transition shadow-lg" data-event-id="${escapeHtml(id)}">
            <div class="flex items-center justify-between gap-3 mb-3 text-xs">
                <span class="font-semibold text-slate-300 truncate">${escapeHtml(event._league || event.season?.name || 'ESPN')}</span>
                <div class="flex items-center gap-2 shrink-0">
                    <span class="${labelClass} font-bold px-2.5 py-1 rounded-full flex items-center gap-1.5">${live ? '<span class="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse"></span>' : ''}${escapeHtml(eventTime(event))}</span>
                    <button type="button" data-favorite="${escapeHtml(id)}" aria-label="${saved ? 'Remove favorite' : 'Add favorite'}" title="${saved ? 'Remove favorite' : 'Add favorite'}" class="text-lg ${saved ? 'text-yellow-400' : 'text-slate-500 hover:text-yellow-400'} transition">${saved ? '★' : '☆'}</button>
                </div>
            </div>
            <div class="grid grid-cols-12 items-center py-2 gap-2">
                <div class="col-span-5 flex items-center gap-2 sm:gap-3 min-w-0">${teamBadge(home.team || home, homeCode)}<span class="font-bold text-sm text-white truncate">${escapeHtml(homeName)}</span></div>
                <div class="col-span-2 text-center font-black text-lg ${scoreClass} whitespace-nowrap">${escapeHtml(score(home))} - ${escapeHtml(score(away))}</div>
                <div class="col-span-5 flex items-center justify-end gap-2 sm:gap-3 min-w-0"><span class="font-bold text-sm text-white text-right truncate">${escapeHtml(awayName)}</span>${teamBadge(away.team || away, awayCode)}</div>
            </div>
            <div class="flex items-center justify-between pt-3 mt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                <span>${escapeHtml(status.detail || (live ? 'In progress' : final ? 'Final' : 'Scheduled'))}</span>
                <button type="button" data-stats="${escapeHtml(id)}" class="text-emerald-400 font-semibold hover:underline">Match details →</button>
            </div>
        </article>`;
    }

    function teamBadge(team, code) {
        const logo = team.logo || team.logos?.[0]?.href;
        return logo
            ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy" class="w-8 h-8 rounded-xl object-contain bg-slate-800 p-1 shrink-0" onerror="this.style.display='none'">`
            : `<span class="w-8 h-8 rounded-xl bg-slate-800 flex items-center justify-center font-bold text-[9px] text-slate-300 shrink-0">${escapeHtml(code.slice(0, 4))}</span>`;
    }

    function render() {
        const events = filteredEvents();
        const liveCount = state.events.filter(liveNow).length;
        statusBar.innerHTML = `<span class="flex items-center gap-2">${state.failed
            ? '<span class="w-2 h-2 rounded-full bg-rose-400"></span> ESPN scoreboard could not be reached'
            : `<span class="w-2 h-2 rounded-full ${liveCount ? 'bg-red-400 animate-pulse' : 'bg-emerald-400'}"></span>${liveCount ? `${liveCount} live` : `${state.events.length} games today`} · ESPN`}</span><button id="espn-refresh" type="button" class="text-emerald-400 hover:text-emerald-300 font-semibold">Refresh</button>`;
        root.innerHTML = events.length ? events.map(matchCard).join('') : `<div class="bg-[#111827] border border-slate-800 rounded-3xl p-8 text-center"><p class="font-semibold text-slate-200">${state.failed ? 'Scores are temporarily unavailable' : 'No games found'}</p><p class="text-xs text-slate-500 mt-2">${state.failed ? 'Check your connection and try again.' : 'Try another sport or filter. ESPN schedule data refreshes automatically.'}</p>${state.failed ? '<button id="espn-retry" class="mt-4 text-emerald-400 text-sm font-semibold">Try again</button>' : ''}</div>`;
        renderTicker();
        renderFeatured();
        updateFilterButtons();
        updatePopularButtons();
    }

    function renderTicker() {
        const ticker = document.getElementById('live-ticker');
        if (!ticker) return;
        const live = state.events.filter(liveNow).slice(0, 10);
        ticker.innerHTML = `<div class="max-w-7xl mx-auto flex items-center gap-3 overflow-x-auto no-scrollbar">${live.length ? live.map((event) => {
            const { home, away } = getTeams(event);
            return `<div class="bg-[#131b2e] border border-slate-800 rounded-xl px-4 py-2 flex items-center gap-3 shrink-0"><span class="text-[10px] font-bold text-slate-400">${escapeHtml(event._league || 'LIVE')}</span><div class="flex items-center gap-2 text-xs font-semibold"><span>${escapeHtml(shortCode(home.team || home))}</span><span class="text-emerald-400 font-bold">${escapeHtml(score(home))} - ${escapeHtml(score(away))}</span><span>${escapeHtml(shortCode(away.team || away))}</span></div><span class="bg-red-500/20 text-red-400 text-[10px] font-bold px-2 py-0.5 rounded-full">${escapeHtml(eventTime(event))}</span></div>`;
        }).join('') : '<span class="text-xs text-slate-500 py-1">No live games right now · scores powered by ESPN</span>'}</div>`;
    }

    function renderFeatured() {
        const featured = document.getElementById('featured-match');
        if (!featured) return;
        const event = state.events.find(liveNow) || state.events[0];
        if (!event) {
            featured.innerHTML = '<div class="flex min-h-64 items-center justify-center text-center"><div><p class="font-bold text-white">Live scores, straight from ESPN</p><p class="text-sm text-slate-400 mt-2">Featured match information appears here when games are scheduled.</p></div></div>';
            return;
        }
        const { home, away } = getTeams(event);
        const live = liveNow(event);
        featured.innerHTML = `<div class="relative z-10"><div class="flex items-center justify-between mb-6"><div class="flex items-center gap-3"><span class="${live ? 'bg-red-500 text-white live-pulse' : 'bg-slate-700 text-slate-200'} text-[10px] font-extrabold px-3 py-1 rounded-full uppercase tracking-wider">${live ? 'LIVE' : escapeHtml(gameStatus(event).shortDetail || 'UP NEXT')}</span><span class="text-xs font-semibold text-slate-300">${escapeHtml(event._league || 'ESPN scoreboard')}</span></div><span class="text-emerald-400 font-mono text-sm font-bold bg-emerald-500/10 px-3 py-1 rounded-xl border border-emerald-500/20">${escapeHtml(eventTime(event))}</span></div>
            <div class="grid grid-cols-12 items-center my-4"><div class="col-span-5 flex flex-col items-center sm:items-start text-center sm:text-left gap-3"><div class="w-16 h-16 lg:w-20 lg:h-20 bg-slate-800/80 rounded-2xl border border-slate-700/60 p-3 flex items-center justify-center shadow-lg">${teamBadgeLarge(home.team || home)}</div><h3 class="font-extrabold text-base lg:text-xl text-white">${escapeHtml(home.team?.displayName || home.name || 'Home')}</h3></div><div class="col-span-2 text-center"><div class="text-3xl lg:text-5xl font-black tracking-tight text-white">${escapeHtml(score(home))} - ${escapeHtml(score(away))}</div><div class="text-[11px] font-medium text-slate-400 mt-2">${escapeHtml(gameStatus(event).detail || event.status?.type?.shortDetail || 'Score')}</div></div><div class="col-span-5 flex flex-col items-center sm:items-end text-center sm:text-right gap-3"><div class="w-16 h-16 lg:w-20 lg:h-20 bg-slate-800/80 rounded-2xl border border-slate-700/60 p-3 flex items-center justify-center shadow-lg">${teamBadgeLarge(away.team || away)}</div><h3 class="font-extrabold text-base lg:text-xl text-white">${escapeHtml(away.team?.displayName || away.name || 'Away')}</h3></div></div></div>
            <div class="relative z-10 flex items-center justify-between pt-4 border-t border-slate-800/80 mt-4"><span class="text-xs text-slate-400">${escapeHtml(event.name || `${home.name || ''} vs ${away.name || ''}`)} · ESPN</span><button type="button" data-stats="${escapeHtml(keyFor(event))}" class="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-xs px-5 py-2.5 rounded-xl transition">Match details</button></div>`;
    }

    function teamBadgeLarge(team) {
        const logo = team.logo || team.logos?.[0]?.href;
        return logo ? `<img src="${escapeHtml(logo)}" alt="" class="max-w-full max-h-full object-contain" loading="lazy">` : `<span class="text-slate-300 font-black text-sm">${escapeHtml(shortCode(team))}</span>`;
    }

    function updateSportButtons() {
        document.querySelectorAll('[data-espn-sport]').forEach((button) => {
            const active = button.dataset.espnSport === state.sport;
            button.className = active
                ? 'flex items-center gap-2 bg-emerald-500 text-slate-950 px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition shadow-sm shadow-emerald-500/20'
                : 'flex items-center gap-2 bg-[#1e293b] hover:bg-slate-700 text-slate-300 px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition border border-slate-700/40';
        });
    }
    function updateFilterButtons() {
        document.querySelectorAll('[data-espn-filter]').forEach((button) => {
            const active = button.dataset.espnFilter === state.filter;
            button.className = active
                ? 'bg-emerald-500 text-slate-950 font-bold text-xs px-4 py-2 rounded-xl shadow-sm whitespace-nowrap'
                : 'hover:bg-slate-800 text-slate-300 font-medium text-xs px-4 py-2 rounded-xl transition whitespace-nowrap';
        });
    }
    function updatePopularButtons() {
        document.querySelectorAll('[data-league-button]').forEach((button) => {
            const active = state.leagueFilter === button.dataset.league && state.sport === button.dataset.sport;
            button.setAttribute('aria-pressed', String(active));
        });
    }

    async function showStats(eventId) {
        const event = state.events.find((item) => keyFor(item) === String(eventId));
        if (!event) return;
        let modal = document.getElementById('espn-stats-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'espn-stats-modal';
            modal.className = 'fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4';
            modal.innerHTML = '<section role="dialog" aria-modal="true" aria-labelledby="espn-modal-title" class="bg-[#111827] border border-slate-700 rounded-3xl w-full max-w-2xl max-h-[85vh] overflow-auto p-6"><div class="flex items-center justify-between gap-4 mb-5"><h2 id="espn-modal-title" class="text-lg font-bold text-white">Match details</h2><button data-close-modal class="text-slate-400 hover:text-white text-2xl" aria-label="Close">×</button></div><div data-modal-content class="text-sm text-slate-300">Loading ESPN match details…</div></section>';
            modal.addEventListener('click', (event) => { if (event.target === modal || event.target.closest('[data-close-modal]')) modal.remove(); });
            document.body.append(modal);
        }
        const { home, away } = getTeams(event);
        modal.querySelector('#espn-modal-title').textContent = `${home.team?.displayName || home.name || 'Home'} vs ${away.team?.displayName || away.name || 'Away'}`;
        const content = modal.querySelector('[data-modal-content]');
        content.textContent = `Loading ${event._league || 'ESPN'} match details…`;
        const url = `${ESPN_BASE}/${event._sport}/${event._leagueId}/summary?event=${encodeURIComponent(event.id)}`;
        try {
            const response = await fetch(url, { headers: { Accept: 'application/json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            const boxscore = data.boxscore || {};
            const details = [];
            if (data.header?.competitions?.[0]?.venue?.fullName) details.push(`Venue: ${data.header.competitions[0].venue.fullName}`);
            if (data.gameInfo?.attendance) details.push(`Attendance: ${Number(data.gameInfo.attendance).toLocaleString()}`);
            (boxscore.teams || []).forEach((item) => {
                const stats = (item.statistics || []).map((stat) => `${stat.label || stat.name}: ${stat.displayValue || stat.value}`).join(' · ');
                if (stats) details.push(`${item.team?.displayName || 'Team'} — ${stats}`);
            });
            (data.header?.competitions?.[0]?.competitors || []).forEach((team) => {
                if (team.records?.[0]?.summary) details.push(`${team.team?.displayName || 'Team'} record: ${team.records[0].summary}`);
            });
            content.innerHTML = details.length
                ? `<div class="space-y-3">${details.map((line) => `<p class="bg-slate-800/60 border border-slate-700/60 rounded-xl p-3">${escapeHtml(line)}</p>`).join('')}<p class="text-[11px] text-slate-500">Match data supplied by ESPN.</p></div>`
                : '<p class="text-slate-400">ESPN has not published detailed statistics for this match yet. The scoreboard is still available in the match list.</p>';
        } catch (error) {
            content.textContent = 'Detailed stats are not available right now. Please try again later.';
            console.warn('ESPN match summary unavailable:', error);
        }
    }

    document.querySelectorAll('button').forEach((button) => {
        const label = button.textContent.trim().replace(/^[^\p{L}\p{N}]+/u, '').trim();
        const sport = SPORT_BUTTONS.find(([name]) => label === name);
        if (sport) {
            button.dataset.espnSport = sport[1];
            button.addEventListener('click', () => loadSport(sport[1]));
        }
    });
    const allSportsButton = [...document.querySelectorAll('button')].find((button) => button.dataset.espnSport === 'all');
    allSportsButton?.parentElement.querySelectorAll('button').forEach((button) => {
        if (button.dataset.espnSport) return;
        button.disabled = true;
        button.title = 'Not currently available from ESPN scoreboards';
        button.classList.add('opacity-50', 'cursor-not-allowed');
    });
    document.querySelectorAll('[data-league-button]').forEach((button) => {
        button.addEventListener('click', () => loadSport(button.dataset.sport, button.dataset.league));
    });
    const filterButtons = [...root.parentElement.querySelectorAll('button')].filter((button) => ['All', 'Live', 'HT', 'Today', 'Favorites'].includes(button.textContent.trim()));
    filterButtons.forEach((button) => {
        const filter = { All: 'all', Live: 'live', HT: 'ht', Today: 'all', Favorites: 'favorites' }[button.textContent.trim()];
        button.dataset.espnFilter = filter;
        button.addEventListener('click', () => { state.filter = filter; render(); });
    });
    const search = document.getElementById('global-search');
    if (search) search.addEventListener('input', () => { state.search = search.value; render(); });
    root.addEventListener('click', (event) => {
        const favoriteButton = event.target.closest('[data-favorite]');
        if (favoriteButton) {
            const saved = favorites();
            const id = favoriteButton.dataset.favorite;
            saved.has(id) ? saved.delete(id) : saved.add(id);
            saveFavorites(saved);
            render();
            return;
        }
        const statsButton = event.target.closest('[data-stats]');
        if (statsButton) showStats(statsButton.dataset.stats);
    });
    document.addEventListener('click', (event) => {
        if (event.target.closest('#espn-refresh, #espn-retry')) loadSport(state.sport);
        const statsButton = event.target.closest('#featured-match [data-stats]');
        if (statsButton) showStats(statsButton.dataset.stats);
    });

    const ticker = document.getElementById('live-ticker');
    if (ticker) ticker.innerHTML = '<div class="max-w-7xl mx-auto text-xs text-slate-500">Connecting to ESPN live scores…</div>';
    const query = new URLSearchParams(window.location.search);
    const requestedLeague = query.get('league');
    const leagueMatch = Object.entries(SPORTS).flatMap(([sport, config]) => config.leagues.map(([id]) => [sport, id])).find(([, id]) => id === requestedLeague);
    const requestedSport = query.get('sport');
    if (requestedLeague && leagueMatch) loadSport(leagueMatch[0], leagueMatch[1]);
    else if (requestedSport === 'all' || Object.hasOwn(SPORTS, requestedSport)) loadSport(requestedSport);
    else loadSport('soccer');
    window.setInterval(() => loadSport(state.sport, state.leagueFilter), REFRESH_INTERVAL);
})();
