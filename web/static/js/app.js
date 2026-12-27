'use strict';

const STATUS_INTERVAL = 5000;
const BUSY_INTERVAL = 1500;
const CHANNELS_INTERVAL = 15000;
const CAMPAIGNS_INTERVAL = 60000;
const CHANNELS_SHOWN = 8;
// There is room for all channels next to the rest, same width as in app.css
const wideScreen = matchMedia('(min-width: 1500px)');

// The address Twitch redirects to after logging in
const REDIRECT_PATTERN = /^https:\/\/www\.twitch\.tv\/\S*#access_token=\w+/;

// Latest data from the miner
const data = { status: null, channels: [], campaigns: null, settings: null, diagnostic: null };
// What the user has open, so that it survives the page being updated
const ui = {
    search: '', filter: 'earnable', openGame: null,
    allChannels: false, channelSearch: '',
    loginMessage: null, lastSubmitted: null, submitting: false,
};

/* ---------- Building the page ---------- */

// Text is always added as text and never as HTML, as names come from Twitch
function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === null || value === undefined || value === false) continue;
        if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
        else if (key === 'value') element.value = value;
        else if (key === 'key') element.dataset.key = value;
        else element.setAttribute(key, value === true ? '' : value);
    }
    element.append(...children.flat(3).filter(child => child || child === 0));
    return element;
}

function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
}

function button(text, onclick, { kind = '', iconName, ...props } = {}) {
    return h('button', { type: 'button', class: `button ${kind}`, onclick, key: text, ...props },
        iconName && icon(iconName), h('span', {}, text));
}

function iconButton(name, label, onclick, props = {}) {
    return h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label, onclick, key: label, ...props }, icon(name));
}

function image(url, className) {
    if (!url) return h('span', { class: `${className} no-image` }, icon('gift'));
    const element = h('img', { class: className, src: url, alt: '', loading: 'lazy' });
    element.addEventListener('error', () => element.replaceWith(image(null, className)), { once: true });
    return element;
}

// Twitch keeps box art in any size, the full one is unnecessarily large
function boxArt(url) {
    return url && url.replace(/\.(jpg|png|gif)$/i, '-285x380.$1');
}

function progressBar(value, label) {
    const percent = Math.round(Math.min(Math.max(value, 0), 1) * 100);
    const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': label, 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i'));
    bar.firstChild.style.width = `${percent}%`;
    return bar;
}

// Redraws part of a page, but only if what it shows has changed
function fill(id, shown, build) {
    const slot = document.getElementById(id);
    if (!slot) return;
    const signature = JSON.stringify(shown) ?? '';
    if (slot.signature === signature) return false;
    slot.signature = signature;
    const focused = slot.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    slot.replaceChildren(...[build()].flat(3).filter(Boolean));
    if (focused) slot.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    return true;
}

function toast(message, kind = '') {
    const element = h('div', { class: `toast ${kind}` }, message);
    document.getElementById('toasts').append(element);
    setTimeout(() => element.remove(), 5000);
}

/* ---------- Wording ---------- */

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function duration(minutes) {
    minutes = Math.max(Math.round(minutes), 0);
    const hours = Math.floor(minutes / 60);
    if (!hours) return `${minutes}m`;
    return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

function timeUntil(date) {
    const minutes = (new Date(date) - Date.now()) / 60000;
    if (minutes < 60) return 'in less than an hour';
    if (minutes < 48 * 60) return `in ${plural(Math.floor(minutes / 60), 'hour')}`;
    return `in ${plural(Math.floor(minutes / 1440), 'day')}`;
}

// Short, to fit under a cover
function timeLeft(date) {
    const hours = (new Date(date) - Date.now()) / 3600000;
    if (hours < 1) return 'under 1h';
    return hours < 48 ? `${Math.floor(hours)}h` : `${Math.floor(hours / 24)}d`;
}

function rewardName(drop) {
    return (drop.rewards || []).join(', ') || drop.name;
}

/* ---------- Games ---------- */

const isActive = campaign => campaign.active && !campaign.finished;

// Groups the campaigns by game, and works out what can be done with each game
function getGames() {
    const games = new Map();
    for (const campaign of data.campaigns || []) {
        if (!campaign.game) continue;
        if (!games.has(campaign.game)) {
            games.set(campaign.game, { name: campaign.game, image: campaign.image_url, campaigns: [] });
        }
        games.get(campaign.game).campaigns.push(campaign);
    }
    for (const game of games.values()) Object.assign(game, gameState(game.campaigns));
    return games;
}

function gameState(campaigns) {
    const earliest = (list, key) => list.map(c => c[key]).filter(Boolean).sort()[0];
    const earnable = campaigns.filter(c => c.can_earn);
    if (earnable.length) {
        const rewards = earnable.reduce((sum, c) => sum + c.total_drops - c.claimed_drops, 0);
        const end = earliest(earnable, 'end_time');
        return { state: 'earnable', end, text: `${plural(rewards, 'reward')}, ${timeLeft(end)} left` };
    }
    const active = campaigns.filter(isActive);
    const unlinked = active.find(c => !c.linked && !c.badge_or_emote);
    if (unlinked) {
        return { state: 'unlinked', linkUrl: unlinked.link_url, end: earliest(active, 'end_time'), text: 'Not linked yet' };
    }
    if (active.some(c => c.badge_or_emote && !c.eligible)) {
        return { state: 'badges', end: earliest(active, 'end_time'), text: 'Badges are off' };
    }
    const upcoming = campaigns.filter(c => c.upcoming);
    if (upcoming.length) {
        const start = earliest(upcoming, 'start_time');
        return { state: 'upcoming', end: start, text: `Starts in ${timeLeft(start)}` };
    }
    if (active.length) return { state: 'waiting', text: 'Nothing now' };
    if (campaigns.some(c => c.claimed_drops)) return { state: 'finished', text: 'All claimed' };
    if (campaigns.some(c => c.active)) return { state: 'finished', text: 'Not by watching' };
    return { state: 'finished', text: 'Ended' };
}

const NO_CAMPAIGN = { state: 'none', text: 'No rewards now', campaigns: [] };

/* ---------- Actions ---------- */

async function run(action, message) {
    try {
        const result = await action();
        if (message) toast(message);
        return result;
    } catch (error) {
        toast(error.message, 'bad');
    } finally {
        refreshStatus();
    }
}

async function saveSettings(changes) {
    const previous = data.settings;
    data.settings = { ...data.settings, ...changes };
    update();
    try {
        await api('settings', changes);
        return true;
    } catch (error) {
        data.settings = previous;
        toast(error.message, 'bad');
        return false;
    } finally {
        update();
        refreshStatus();
    }
}

function addGame(name) {
    const { priority, exclude } = data.settings;
    saveSettings({ priority: [...priority.filter(g => g !== name), name], exclude: exclude.filter(g => g !== name) });
}

function removeGame(name) {
    saveSettings({ priority: data.settings.priority.filter(g => g !== name) });
}

function moveGame(name, index) {
    const priority = data.settings.priority.filter(g => g !== name);
    priority.splice(index, 0, name);
    if (priority.join('\n') !== data.settings.priority.join('\n')) saveSettings({ priority });
}

function skipGame(name) {
    const { priority, exclude } = data.settings;
    saveSettings({ priority: priority.filter(g => g !== name), exclude: [...exclude, name] });
}

function unskipGame(name) {
    saveSettings({ exclude: data.settings.exclude.filter(g => g !== name) });
}

const checkCampaigns = () => run(() => api('refresh_inventory', {}), 'Checking Twitch for new campaigns.');

/* ---------- Mining page ---------- */

const mining = {
    title: 'Mining',
    build: () => [
        h('div', { id: 'now' }),
        h('section', { id: 'next' }),
        h('section', { id: 'channels' }),
    ],
    update() {
        const { status, settings, campaigns } = data;
        if (!status) return;
        const watching = data.channels.find(c => c.name === status.current_channel);
        const drop = status.active_drop;
        const campaign = drop && campaigns?.find(c => c.id === drop.campaign_id);
        const games = getGames();

        if (!status.logged_in && status.login_url) {
            fill('now', ['login', status.login_url], buildLogin);
            updateLogin();
        } else if (status.current_channel && drop) {
            const scrolled = document.querySelector('#now .track')?.scrollLeft;
            if (fill('now', [drop, campaign, watching?.viewers, status.current_channel, status.channel_selected],
                () => buildCurrent(status, drop, campaign, watching))) {
                // bring the current reward into view, but leave it alone if the user has scrolled since
                const current = document.querySelector('#now .track .current');
                if (current) current.parentElement.scrollLeft = ui.trackedDrop === drop.drop_id ? scrolled : current.offsetLeft - current.offsetWidth;
                ui.trackedDrop = drop.drop_id;
            }
        } else {
            const reasons = (settings?.priority || []).map(name => ({ ...NO_CAMPAIGN, ...games.get(name), name }));
            fill('now', [status, settings, Boolean(campaigns), reasons.map(g => [g.name, g.text])], () => buildIdle(status, settings, reasons));
        }

        const next = status.logged_in ? status.wanted_games.filter(name => name !== status.current_game && games.has(name)).map(name => games.get(name)) : [];
        const picking = status.logged_in && settings?.priority_mode === 'PRIORITY_ONLY' && !settings.priority.length;
        const suggested = picking ? [...games.values()].filter(g => g.state === 'earnable' && !settings.exclude.includes(g.name))
            .sort((a, b) => a.end.localeCompare(b.end)) : [];
        fill('next', [next, suggested], () => next.length ? [
            h('header', { class: 'section-head' }, h('h2', {}, 'Up next'), h('a', { href: '#games' }, 'Edit my games')),
            h('ol', { class: 'covers small' }, next.slice(0, 20).map(game => cover(game))),
        ] : suggested.length ? [
            h('header', { class: 'section-head' }, h('h2', {}, 'Ending soonest'), h('a', { href: '#games' }, 'See all games')),
            h('ul', { class: 'covers small' }, suggested.slice(0, 20).map(game => cover(game, addButton(game)))),
        ] : null);

        const online = data.channels.filter(c => c.can_watch);
        fill('channels', [status.logged_in && online.map(c => [c.name, c.game, c.viewers, c.current]), ui.allChannels, ui.channelSearch, wideScreen.matches],
            () => status.logged_in && online.length ? buildChannels(online) : null);
    },
};

function buildCurrent(status, drop, campaign, watching) {
    const drops = campaign ? byLength(campaign.drops) : [];
    const current = drops.find(d => d.id === drop.drop_id);
    return h('section', { class: 'stage' },
        h('div', { class: 'stage-art' }, image(boxArt(campaign?.image_url), 'art')),
        h('div', { class: 'stage-body' },
            h('div', { class: 'stage-head' },
                h('p', { class: 'stage-game' }, drop.game, campaign && h('span', {}, `${campaign.name}, ends ${timeUntil(campaign.end_time)}`)),
                h('h2', {}, current ? rewardName(current) : drop.name),
                h('p', { class: 'stage-time' }, h('b', {}, `${duration(drop.remaining_minutes)} left`), ` ${drop.current_minutes} of ${drop.required_minutes} minutes watched`)),
            drops.length ? track(drops, drop) : progressBar(drop.current_minutes / drop.required_minutes, drop.name),
            h('div', { class: 'stage-channel' },
                h('p', {}, 'Watching ', h('a', { href: status.current_channel_url, target: '_blank', rel: 'noopener', key: 'channel' }, status.current_channel),
                    watching?.viewers ? h('span', { class: 'muted' }, ` ${watching.viewers.toLocaleString()} viewers`) : null),
                h('div', { class: 'actions' },
                    status.channel_selected && button('Choose automatically', () => run(() => api('auto_channel', {}), 'The miner picks the channel again.'), { kind: 'quiet' }),
                    button('Next channel', () => run(async () => toast((await api('switch_channel', {})).message)), { iconName: 'next' })))));
}

const byLength = drops => [...drops].sort((a, b) => a.required_minutes - b.required_minutes);

// The rewards of a campaign, on a line that fills up as they are earned.
// 'live' is the current drop, with newer minutes than the campaigns list.
function track(drops, live) {
    return h('ol', { class: 'track', tabindex: '0', 'aria-label': 'Rewards of this campaign' }, drops.map(drop => {
        const now = live && live.drop_id === drop.id;
        const minutes = now ? live.current_minutes : drop.current_minutes;
        const earned = drop.required_minutes <= 0 ? 0 : minutes / drop.required_minutes;
        return h('li', { class: drop.claimed ? 'claimed' : now ? 'current' : '' },
            image(drop.image_url, 'reward'),
            progressBar(drop.claimed ? 1 : earned, rewardName(drop)),
            h('strong', { title: rewardName(drop) }, rewardName(drop)),
            h('span', {}, dropText(drop, minutes)));
    }));
}

function dropText(drop, minutes = drop.current_minutes) {
    if (drop.claimed) return 'Claimed';
    if (drop.required_minutes <= 0) return 'Not by watching';
    return minutes > 0 ? `${duration(minutes)} of ${duration(drop.required_minutes)}` : duration(drop.required_minutes);
}

function message(title, text, ...rest) {
    return h('section', { class: 'message' }, h('h2', {}, title), h('p', {}, text), rest);
}

function buildIdle(status, settings, reasons) {
    if (!status.logged_in) return message('Connecting to Twitch…', 'This only takes a few seconds.');
    if (!settings || !data.campaigns) return message('Loading your campaigns…', 'This can take a few seconds.');
    if (status.current_channel) {
        return message(`Watching ${status.current_channel}`, 'Waiting for Twitch to report progress. This can take a minute.');
    }
    const onlyList = settings.priority_mode === 'PRIORITY_ONLY';
    if (onlyList && !settings.priority.length) {
        return message('Pick a game to start', 'The miner only works on games you choose. You can also let it go through everything you can earn.',
            h('div', { class: 'actions' },
                h('a', { class: 'button primary', href: '#games' }, 'Pick games'),
                button('Mine everything', () => saveSettings({ priority_mode: 'ENDING_SOONEST' }))));
    }
    if (status.busy) return message('Looking for channels…', 'Checking your campaigns and who is live.');
    const again = h('div', { class: 'actions' }, button('Check again', checkCampaigns, { iconName: 'refresh' }), h('a', { class: 'button quiet', href: '#games' }, 'Change games'));
    if (status.wanted_games.length) {
        return message('Waiting for someone to go live', `Nobody is streaming ${status.wanted_games.slice(0, 3).join(', ')} with drops right now. Mining starts by itself when someone does.`, again);
    }
    return message('Nothing to earn right now',
        onlyList ? 'None of your games have rewards you can earn at the moment.' : 'There are no rewards you can earn at the moment.',
        onlyList && h('ul', { class: 'reasons' }, reasons.slice(0, 6).map(game => h('li', {},
            h('strong', {}, game.name), h('span', { class: 'muted' }, game.text), linkButton(game)))),
        again);
}

function linkButton(game) {
    if (game.state !== 'unlinked' || !/^https?:\/\//.test(game.linkUrl || '')) return null;
    return h('a', { class: 'button', href: game.linkUrl, target: '_blank', rel: 'noopener', key: `link ${game.name}` }, 'Link account', icon('out'));
}

function buildChannels(online) {
    const search = ui.channelSearch.toLowerCase();
    const found = online.filter(c => `${c.name} ${c.game}`.toLowerCase().includes(search))
        .sort((a, b) => b.current - a.current);
    const all = ui.allChannels || wideScreen.matches;
    const shown = all ? found : found.slice(0, CHANNELS_SHOWN);
    return [
        h('header', { class: 'section-head' }, h('h2', {}, 'Live channels', all && h('span', { class: 'count' }, online.length)),
            all && searchBox('Find a channel', ui.channelSearch, value => { ui.channelSearch = value; update(); }),
            !wideScreen.matches && online.length > CHANNELS_SHOWN && button(ui.allChannels ? 'Show less' : `Show all ${online.length}`,
                () => { ui.allChannels = !ui.allChannels; ui.channelSearch = ''; update(); }, { kind: 'quiet', key: 'all channels' })),
        h('ul', { class: 'channels' }, shown.map(channel => h('li', { class: channel.current ? 'on' : '' },
            h('strong', {}, channel.name),
            h('span', { class: 'muted channel-game' }, channel.game || 'No game'),
            h('span', { class: 'viewers' }, (channel.viewers || 0).toLocaleString()),
            channel.current ? h('span', { class: 'watching' }, 'Watching')
                : button('Watch', () => run(() => api(`set_channel/${encodeURIComponent(channel.name)}`, {}), `Switching to ${channel.name}.`),
                    { kind: 'quiet', key: `watch ${channel.name}`, 'aria-label': `Watch ${channel.name}` }))),
            !shown.length && h('li', { class: 'muted' }, 'No channel matches your search.')),
    ];
}

function searchBox(label, value, oninput) {
    return h('label', { class: 'search' }, icon('search'),
        h('input', { type: 'search', placeholder: label, 'aria-label': label, value, key: label, oninput: event => {
            const { selectionStart } = event.target;
            oninput(event.target.value);
            // the field may have been redrawn
            const field = document.querySelector(`[data-key="${label}"]`);
            if (field !== event.target) field?.setSelectionRange(selectionStart, selectionStart);
        } }));
}

/* ---------- Twitch login ---------- */

function buildLogin() {
    return h('section', { class: 'message login' },
        h('h2', {}, 'Connect your Twitch account'),
        h('p', {}, 'You only have to do this once.'),
        h('ol', { class: 'steps' },
            h('li', {}, h('div', {}, h('strong', {}, 'Log in to Twitch'),
                h('p', {}, h('a', { class: 'button primary', href: data.status.login_url, target: '_blank', rel: 'noopener noreferrer', key: 'login' }, 'Open Twitch login', icon('out'))),
                h('p', { class: 'muted' }, 'If "Sign in with Google" gives an error, use your username and password.'))),
            h('li', {}, h('div', {}, h('strong', {}, 'Copy the full address of the page you land on'),
                h('p', { class: 'muted' }, 'It contains ', h('code', {}, '#access_token='), '. It gives access to your Twitch account, so never share it.'))),
            h('li', {}, h('div', {}, h('strong', {}, 'Come back to this tab'),
                h('p', { class: 'muted' }, 'Allow clipboard access if asked, and the rest is automatic. If nothing happens, paste the address here.'),
                h('form', { class: 'inline-form', onsubmit: event => { event.preventDefault(); submitLogin(event.target.elements.address.value); } },
                    h('input', { name: 'address', type: 'password', autocomplete: 'off', required: true, 'aria-label': 'Address from Twitch', placeholder: 'https://www.twitch.tv/#access_token=…',
                        oninput: event => { if (REDIRECT_PATTERN.test(event.target.value.trim())) submitLogin(event.target.value); } }),
                    h('button', { class: 'button', type: 'submit' }, 'Log in')),
                h('p', { id: 'login-message', class: 'form-error', role: 'alert' })))));
}

function updateLogin() {
    const element = document.getElementById('login-message');
    if (!element) return;
    element.textContent = ui.loginMessage?.text || '';
    element.classList.toggle('good', !ui.loginMessage?.bad);
}

async function submitLogin(address) {
    address = address.trim();
    if (ui.submitting) return;
    ui.submitting = true;
    ui.lastSubmitted = address;
    ui.loginMessage = { text: 'Checking…' };
    updateLogin();
    try {
        await api('twitch_submit_token', { url: address });
        ui.loginMessage = { text: 'Logged in! Loading your campaigns…' };
        setTimeout(refreshStatus, 1000);
    } catch (error) {
        ui.loginMessage = { text: error.message, bad: true };
    } finally {
        ui.submitting = false;
        const field = document.querySelector('.login input');
        if (field) field.value = '';
        updateLogin();
    }
}

// Finishes the login once the user comes back to this tab with the address copied.
// The clipboard is only available on localhost or HTTPS, and only if the user allows it.
async function submitFromClipboard() {
    if (!document.getElementById('login-message') || !navigator.clipboard?.readText) return;
    try {
        const text = (await navigator.clipboard.readText()).trim();
        if (text !== ui.lastSubmitted && REDIRECT_PATTERN.test(text)) submitLogin(text);
    } catch {
        // no permission, the address can still be pasted in
    }
}

/* ---------- Games page ---------- */

const FILTERS = [
    ['earnable', 'Can earn now', game => game.state === 'earnable'],
    ['unlinked', 'Needs linking', game => game.state === 'unlinked'],
    ['upcoming', 'Upcoming', game => game.campaigns.some(c => c.upcoming)],
    ['skipped', 'Skipped', game => data.settings.exclude.includes(game.name)],
    ['all', 'All', () => true],
];

const gamesPage = {
    title: 'Games',
    build: () => [
        h('div', { id: 'mode' }),
        h('section', { id: 'my-games' }),
        h('section', {},
            h('header', { class: 'section-head' }, h('div', { id: 'filters' }),
                searchBox('Find a game', ui.search, value => { ui.search = value; update(); })),
            h('div', { id: 'all-games' })),
    ],
    update() {
        const { settings, campaigns } = data;
        if (!settings || !campaigns) {
            fill('all-games', 'loading', () => h('p', { class: 'muted' }, data.status && !data.status.logged_in ? 'Log in to Twitch on the Mining page to see the games.' : 'Loading…'));
            return;
        }
        const games = getGames();
        const mode = settings.priority_mode;
        const everything = mode !== 'PRIORITY_ONLY';

        fill('mode', mode, () => h('div', { class: 'mode' },
            h('h2', {}, 'What should the miner watch?'),
            choice('What should the miner watch?', [[false, 'Only my games'], [true, 'My games first']], everything,
                value => saveSettings({ priority_mode: value ? 'ENDING_SOONEST' : 'PRIORITY_ONLY' })),
            everything && h('label', {}, 'Then others by ',
                select('Order of the other games', [['ENDING_SOONEST', 'ending soonest'], ['LOW_AVBL_FIRST', 'least time to spare']], mode,
                    value => saveSettings({ priority_mode: value })))));

        const mine = settings.priority.map(name => ({ ...NO_CAMPAIGN, ...games.get(name), name }));
        fill('my-games', [mine, mode], () => [
            h('header', { class: 'section-head' }, h('h2', {}, 'My games'), mine.length > 1 && h('span', { class: 'muted' }, 'Mined from left to right')),
            mine.length ? h('ol', { class: 'covers mine', ondragover: dragOver, ondrop: event => event.preventDefault() }, mine.map(buildMyGame))
                : h('p', { class: 'empty' }, everything ? 'Press + on a game to have it mined before the others.' : 'Nothing is mined yet. Press + on a game below to add it.'),
        ]);

        const search = ui.search.trim().toLowerCase();
        const matching = [...games.values()].filter(g => g.name.toLowerCase().includes(search));
        const counts = FILTERS.map(([, , test]) => matching.filter(test).length);
        fill('filters', [counts, ui.filter], () => h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' },
            FILTERS.map(([value, label], i) => (counts[i] > 0 || value === ui.filter || value === 'all')
                && h('button', { type: 'button', key: value, 'aria-pressed': String(ui.filter === value), onclick: () => { ui.filter = value; update(); } },
                    label, h('span', {}, counts[i])))));

        const order = ['earnable', 'unlinked', 'badges', 'waiting', 'upcoming', 'finished'];
        const shown = matching.filter(FILTERS.find(([value]) => value === ui.filter)[2])
            .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || (a.end || '').localeCompare(b.end || '') || a.name.localeCompare(b.name));
        fill('all-games', [shown, settings.priority, settings.exclude], () => shown.length
            ? h('ul', { class: 'covers' }, shown.map(game => cover(game, addButton(game))))
            : h('p', { class: 'empty' }, search ? 'No game here matches your search. Try "All".' : 'No games here right now.'));
    },
};

// A few options next to each other, of which one is chosen
function choice(label, options, value, onchange) {
    return h('fieldset', { class: 'choice', 'aria-label': label }, options.map(([option, text]) => h('label', {},
        h('input', { type: 'radio', name: label, checked: option === value, key: text, onchange: () => onchange(option) }), h('span', {}, text))));
}

function cover(game, controls, rank) {
    const skipped = data.settings?.exclude.includes(game.name);
    return h('li', { class: `cover ${skipped ? 'skipped' : ''} ${game.state}` },
        h('button', { type: 'button', class: 'cover-open', key: `open ${game.name}`, onclick: () => openGame(game.name) },
            image(boxArt(game.image), 'art'),
            h('strong', { title: game.name }, rank && h('b', {}, rank), game.name),
            h('span', {}, skipped ? 'Skipped' : game.text)),
        controls);
}

function addButton(game) {
    const added = data.settings.priority.includes(game.name);
    return h('button', { type: 'button', class: `cover-add ${added ? 'on' : ''}`, key: `add ${game.name}`,
        'aria-label': added ? `Remove ${game.name} from my games` : `Add ${game.name} to my games`, title: added ? 'Remove from my games' : 'Add to my games',
        onclick: () => added ? removeGame(game.name) : addGame(game.name) }, icon(added ? 'check' : 'plus'));
}

function buildMyGame(game, index, all) {
    const item = cover(game,
        h('div', { class: 'cover-move' },
            all.length > 1 && [
                iconButton('left', `Move ${game.name} earlier`, () => moveGame(game.name, index - 1), { disabled: index === 0 }),
                iconButton('right', `Move ${game.name} later`, () => moveGame(game.name, index + 1), { disabled: index === all.length - 1 })],
            iconButton('close', `Remove ${game.name}`, () => removeGame(game.name))),
        index + 1);
    item.draggable = true;
    item.addEventListener('dragstart', event => { event.dataTransfer.effectAllowed = 'move'; item.classList.add('dragging'); });
    item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        const position = [...item.parentElement?.children || []].indexOf(item);
        if (position < 0) return;
        // the covers were moved by hand, so have them drawn again
        document.getElementById('my-games').signature = null;
        moveGame(game.name, position);
        update();
    });
    return item;
}

function dragOver(event) {
    const dragged = event.currentTarget.querySelector('.dragging');
    if (!dragged) return;
    event.preventDefault();
    const over = event.target.closest('li');
    if (!over || over === dragged) return;
    const box = over.getBoundingClientRect();
    event.currentTarget.insertBefore(dragged, event.clientX < box.left + box.width / 2 ? over : over.nextSibling);
}

/* ---------- Details of a game ---------- */

function openGame(name) {
    ui.openGame = name;
    updateDetails();
    document.getElementById('details').showModal();
}

function updateDetails() {
    if (!ui.openGame || !data.settings) return;
    const game = { ...NO_CAMPAIGN, ...getGames().get(ui.openGame), name: ui.openGame };
    const added = data.settings.priority.includes(game.name);
    const skipped = data.settings.exclude.includes(game.name);
    fill('details-body', [game, added, skipped, data.status?.active_drop], () => [
        h('header', { class: 'details-head' },
            image(boxArt(game.image), 'art'),
            h('div', {},
                h('h2', {}, game.name),
                h('p', { class: 'muted' }, game.text),
                h('div', { class: 'actions' },
                    linkButton(game),
                    added ? button('Remove from my games', () => removeGame(game.name), { key: 'add' })
                        : button('Add to my games', () => addGame(game.name), { kind: 'primary', key: 'add' }),
                    skipped ? button('Stop skipping', () => unskipGame(game.name), { key: 'skip' })
                        : !added && button('Never mine', () => skipGame(game.name), { kind: 'quiet', key: 'skip' })))),
        game.campaigns.map(campaign => h('section', {},
            h('h3', {}, campaign.name),
            h('p', { class: 'muted' }, campaign.upcoming ? `Starts ${timeUntil(campaign.start_time)}` : campaign.expired ? 'Ended' : `Ends ${timeUntil(campaign.end_time)}`),
            track(byLength(campaign.drops), data.status?.active_drop))),
    ]);
}

/* ---------- Rewards page ---------- */

const rewards = {
    title: 'Rewards',
    build: () => [h('div', { id: 'rewards' })],
    update() {
        if (!data.campaigns) {
            fill('rewards', 'loading', () => h('p', { class: 'muted' }, data.status && !data.status.logged_in ? 'Log in to Twitch on the Mining page to see your rewards.' : 'Loading…'));
            return;
        }
        const all = data.campaigns.flatMap(campaign => campaign.drops.map(drop => ({ ...drop, game: campaign.game, active: campaign.active })));
        const claimable = all.filter(d => d.can_claim);
        const started = all.filter(d => !d.claimed && !d.can_claim && d.active && d.current_minutes > 0)
            .sort((a, b) => b.progress - a.progress);
        const claimed = all.filter(d => d.claimed);
        const list = (title, drops, empty) => h('section', {},
            h('header', { class: 'section-head' }, h('h2', {}, title, h('span', { class: 'count' }, drops.length || ''))),
            drops.length ? h('ul', { class: 'rewards' }, drops.map(drop => h('li', {},
                image(drop.image_url, 'reward'),
                !drop.claimed && progressBar(drop.progress, rewardName(drop)),
                h('strong', {}, rewardName(drop)),
                h('span', {}, drop.claimed ? drop.game : `${drop.game}, ${dropText(drop)}`),
                drop.can_claim && button('Claim', () => run(() => api(`claim/${encodeURIComponent(drop.id)}`, {}), `Claiming ${rewardName(drop)}.`), { kind: 'primary', key: `claim ${drop.id}` }))))
                : h('p', { class: 'empty' }, empty));
        fill('rewards', [claimable, started, claimed], () => [
            claimable.length > 0 && list('Ready to claim', claimable),
            list('In progress', started, 'Rewards show up here once they have some watch time.'),
            list('Claimed', claimed, 'Finished rewards are claimed for you and end up here.'),
            h('p', { class: 'muted' }, 'This only covers current campaigns. Everything older is in your ',
                h('a', { href: 'https://www.twitch.tv/drops/inventory', target: '_blank', rel: 'noopener' }, 'Twitch inventory'), '.'),
        ]);
    },
};

/* ---------- Settings page ---------- */

function setting(title, text, control) {
    return h('div', { class: 'setting' }, h('div', {}, h('strong', {}, title), text && h('p', { class: 'muted' }, text)), control);
}

function toggleSetting(key, title, text) {
    return h('label', { class: 'setting' }, h('div', {}, h('strong', {}, title), h('p', { class: 'muted' }, text)),
        h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: data.settings[key], key, onchange: event => saveSettings({ [key]: event.target.checked }) }));
}

function select(label, options, value, onchange) {
    return h('select', { 'aria-label': label, key: label, onchange: event => onchange(event.target.value) },
        options.map(([option, text]) => h('option', { value: option, selected: String(option) === String(value) }, text)));
}

const settingsPage = {
    title: 'Settings',
    build: () => ['account', 'options', 'connection', 'about'].map(id => h('section', { id: `set-${id}` })),
    update() {
        const { status, settings, diagnostic } = data;
        const group = (title, ...rows) => [h('h2', {}, title), h('div', { class: 'settings' }, rows)];

        if (status) fill('set-account', [status.logged_in, status.username], () => group('Accounts',
            status.logged_in
                ? setting(`Twitch: ${status.username}`, 'The account rewards are earned for.', button('Log out of Twitch', () => {
                    if (confirm('Log out of Twitch? Mining stops until you log in again.')) run(() => api('twitch_logout', {}), 'Logged out of Twitch.');
                }))
                : setting('Twitch', 'Not connected.', h('a', { class: 'button primary', href: '#mining' }, 'Connect')),
            setting(`Dashboard: ${document.body.dataset.username}`, 'The account for this page only.', button('Sign out', async () => {
                await api('auth/logout', {}).catch(() => {});
                signOutLocally();
            }))));

        if (settings) {
            fill('set-options', [settings.enable_badges_emotes, settings.available_drops_check, getTheme()], () => group('Mining and display',
                toggleSetting('enable_badges_emotes', 'Mine badges and emotes', 'Also mine campaigns that only give Twitch chat badges or emotes.'),
                toggleSetting('available_drops_check', 'Double-check channels', "Ask Twitch whether each channel really offers the drop. Slower, but helps if progress doesn't move."),
                setting('Theme', null, select('Theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as this device']], getTheme(), setTheme))));

            fill('set-connection', [settings.connection_quality, settings.proxy], () => group('Connection',
                setting('Wait for Twitch', 'Raise this on a slow connection. The miner restarts to apply it.',
                    select('Wait for Twitch', [1, 2, 3, 4, 5, 6].map(n => [n, `${n * 10} seconds${n === 1 ? ' (default)' : ''}`]), settings.connection_quality, async value => {
                        if (await saveSettings({ connection_quality: +value })) run(() => api('reload', {}));
                    })),
                h('form', { class: 'setting', onsubmit: async event => {
                    event.preventDefault();
                    const proxy = event.target.elements.proxy.value.trim();
                    if (await saveSettings({ proxy })) toast(proxy ? 'Proxy saved.' : 'Proxy removed.');
                } },
                    h('div', {}, h('strong', {}, 'Proxy'), h('p', { class: 'muted' }, 'Leave empty if you don\'t use one.')),
                    h('div', { class: 'inline-form' },
                        h('input', { name: 'proxy', type: 'text', value: settings.proxy, placeholder: 'http://address:port', 'aria-label': 'Proxy address', spellcheck: 'false', key: 'proxy' }),
                        h('button', { class: 'button', type: 'submit', key: 'save proxy' }, 'Save')))));
        }

        fill('set-about', diagnostic, () => group('Miner',
            setting('Campaigns', diagnostic ? `${plural(diagnostic.stats.campaigns_count, 'campaign')} and ${plural(diagnostic.stats.channels_count, 'channel')} tracked. New ones are looked up every hour.` : 'Loading…',
                button('Check now', checkCampaigns, { iconName: 'refresh' })),
            setting('Restart', 'Starts over without closing the app. Try this if something seems stuck.',
                button('Restart miner', () => run(() => api('reload', {}), 'Restarting the miner.'))),
            diagnostic && setting('Version', null, h('span', { class: 'muted' }, diagnostic.system_info.version))));
    },
};

/* ---------- Showing pages ---------- */

const PAGES = { mining, games: gamesPage, rewards, settings: settingsPage };
let page = null;

function showPage() {
    const name = location.hash.slice(1);
    // the skip link also changes the address
    if (name === 'view' && page) return;
    const next = PAGES[name] || mining;
    const moved = page !== null;
    page = next;
    const view = document.getElementById('view');
    const title = h('h1', { tabindex: '-1' }, page.title);
    view.dataset.page = page.title;
    document.getElementById('details').close();
    view.replaceChildren(title, ...page.build());
    for (const link of document.querySelectorAll('.nav a')) {
        if (PAGES[link.hash.slice(1)] === page) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
    scrollTo(0, 0);
    if (moved) title.focus({ preventScroll: true });
    update();
    if (page === settingsPage) refreshDiagnostic();
    if (page === mining) refreshChannels();
}

function update() {
    page.update();
    updateDetails();
    const { status } = data;
    if (!status) return;
    const [kind, text] = !status.logged_in ? (status.login_url ? ['warn', 'Not connected'] : ['', 'Connecting…'])
        : status.current_channel ? ['good', `Mining ${status.current_game || ''}`]
        : status.busy ? ['', 'Checking campaigns…'] : ['warn', 'Not mining'];
    fill('health', [kind, text], () => [h('i', { class: kind }), h('span', { class: 'label' }, text)]);
    document.getElementById('health').title = text;
    const drop = status.current_channel && status.active_drop;
    document.title = drop ? `${drop.progress_percentage}% ${drop.game} - Drops Miner` : `${page.title} - Drops Miner`;
}

/* ---------- Getting data ---------- */

async function refresh(path, apply) {
    try {
        apply(await api(path));
        document.getElementById('offline').hidden = true;
        update();
    } catch (error) {
        if (error.offline) document.getElementById('offline').hidden = false;
        else console.error(`Failed to load ${path}:`, error);
    }
}

let busyTimer = null;

function refreshStatus() {
    return refresh('status', status => {
        const before = data.status;
        data.status = status;
        clearTimeout(busyTimer);
        // follow along more closely while something is happening
        if (status.logged_in && status.busy) busyTimer = setTimeout(refreshStatus, BUSY_INTERVAL);
        if (!status.logged_in) {
            data.campaigns = null;
            data.channels = [];
            return;
        }
        ui.loginMessage = null;
        const settled = before?.busy && !status.busy;
        if (!before?.logged_in || settled || before.active_drop?.drop_id !== status.active_drop?.drop_id) refreshCampaigns();
        if (settled || before?.current_channel !== status.current_channel) refreshChannels();
    });
}

const refreshChannels = () => refresh('channels', channels => { data.channels = channels; });
const refreshSettings = () => refresh('settings', settings => { data.settings = settings; });
const refreshDiagnostic = () => refresh('diagnostic', diagnostic => { data.diagnostic = diagnostic; });
const refreshCampaigns = () => refresh('campaigns', campaigns => {
    // the list is empty for a moment while the miner gets a new one
    if (data.status?.logged_in && (campaigns.length || !data.status.busy)) data.campaigns = campaigns;
});

function poll(refreshData, interval) {
    setInterval(() => { if (!document.hidden) refreshData(); }, interval);
}

if (!localStorage.getItem('auth_token')) {
    signOutLocally();
} else {
    document.getElementById('collapse').addEventListener('click', event => {
        const collapsed = document.body.classList.toggle('collapsed');
        localStorage.setItem('sidebar', collapsed ? 'collapsed' : '');
        event.currentTarget.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    });
    if (localStorage.getItem('sidebar') === 'collapsed') document.getElementById('collapse').click();

    window.addEventListener('hashchange', showPage);
    const details = document.getElementById('details');
    details.addEventListener('close', () => { ui.openGame = null; });
    details.addEventListener('click', event => { if (event.target === details) details.close(); });
    wideScreen.addEventListener('change', update);
    window.addEventListener('focus', submitFromClipboard);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStatus(); });

    showPage();
    refreshStatus();
    refreshSettings();
    poll(refreshStatus, STATUS_INTERVAL);
    poll(() => { if (page === mining && data.status?.logged_in) refreshChannels(); }, CHANNELS_INTERVAL);
    poll(() => { if (data.status?.logged_in) refreshCampaigns(); }, CAMPAIGNS_INTERVAL);
}
