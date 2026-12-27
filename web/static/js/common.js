// Shared by the dashboard and the sign in page.
// Loaded before the page is drawn, so that the chosen theme applies right away.
'use strict';

function getTheme() {
    return localStorage.getItem('theme') || 'dark';
}

function setTheme(theme) {
    localStorage.setItem('theme', theme);
    document.documentElement.dataset.theme = theme;
}

document.documentElement.dataset.theme = getTheme();

function signOutLocally() {
    localStorage.removeItem('auth_token');
    location.href = '/login';
}

// Calls the API and returns its data. Throws an Error with a message that can be shown to the user.
async function api(path, body) {
    const options = { headers: {} };
    const token = localStorage.getItem('auth_token');
    if (token) options.headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
    }
    let response;
    try {
        response = await fetch(`/api/${path}`, options);
    } catch {
        throw Object.assign(new Error("Can't reach the miner."), { offline: true });
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && location.pathname !== '/login') {
        signOutLocally();
        throw new Error('Please sign in again.');
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.error || data.message || 'Something went wrong. Please try again.');
    }
    return data;
}
