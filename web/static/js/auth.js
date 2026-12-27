/**
 * Twitch authentication modal component
 * Displays the Twitch browser login UI
 */

// Ensure getAuthHeaders function is available (fallback if not loaded from main.js)
if (typeof getAuthHeaders === 'undefined') {
    function getAuthHeaders() {
        const token = localStorage.getItem('auth_token');
        return token ? { 'Authorization': `Bearer ${token}` } : {};
    }
}

const LOGIN_BUTTON_HTML = '<i class="fas fa-sign-in-alt mr-1"></i> Login with Twitch';
const AUTH_POLL_INTERVAL = 2000;

let authCheckInterval = null;

// Exported globally so it can be called from main.js
window.initiateLogin = function() {
    const loginButton = document.getElementById('login-button');
    if (!loginButton) return;
    loginButton.disabled = true;
    loginButton.innerHTML = '<i class="fas fa-circle-notch fa-spin mr-1"></i> Initiating Login...';

    fetch('/api/twitch_login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ initiate: true })
    })
    .then(response => response.json())
    .then(data => {
        if (!data.success) {
            showToast('Error', data.error || 'Failed to initiate login', 'error');
            resetLoginButton();
        } else if (data.authorized) {
            showToast('Login', 'Already logged in', 'info');
            resetLoginButton();
        } else {
            showLoginModal(data);
            startAuthPolling();
        }
    })
    .catch(error => {
        console.error('Login error:', error);
        showToast('Error', 'Failed to connect to server', 'error');
        resetLoginButton();
    });
}

function resetLoginButton() {
    const loginButton = document.getElementById('login-button');
    if (loginButton) {
        loginButton.disabled = false;
        loginButton.innerHTML = LOGIN_BUTTON_HTML;
    }
}

function setAuthStatus(text, color) {
    const status = document.getElementById('auth-status-text');
    if (status) {
        status.innerText = text;
        status.className = `text-sm font-semibold text-${color}-600`;
    }
}

function showLoginModal(data) {
    document.getElementById('auth-modal')?.remove();
    const modal = document.createElement('div');
    modal.id = 'auth-modal';
    modal.className = 'fixed inset-0 flex items-center justify-center z-50';
    modal.innerHTML = `
        <div class="fixed inset-0 bg-black opacity-50"></div>
        <div class="bg-white text-gray-800 rounded-lg w-11/12 md:w-1/2 lg:w-1/3 z-50 overflow-hidden shadow-xl">
            <div class="bg-purple-900 text-white px-4 py-2 flex justify-between items-center">
                <h3 class="font-bold text-lg">Login with Twitch</h3>
                <button id="close-modal" class="text-white hover:text-red-300">
                    <i class="fas fa-times"></i>
                </button>
            </div>
            <div class="p-4">
                <p id="auth-browser-info" class="mb-4">
                    A browser window is opening on this computer. Log in to Twitch there, and it will close by itself.
                </p>
                <details id="auth-manual">
                    <summary class="cursor-pointer mb-2">Log in manually</summary>
                    <ol class="list-decimal ml-6 mb-3">
                        <li>Open the <a id="auth-login-link" target="_blank" rel="noopener noreferrer" class="text-blue-600 hover:underline">Twitch login page</a>
                            and log in with your username and password ("Sign in with Google" doesn't work here).</li>
                        <li>Once the Twitch home page opens, copy the whole address from the address bar.
                            It contains <code>#access_token=</code>.</li>
                        <li>Paste it below. Don't share it, as it gives access to your account.</li>
                    </ol>
                    <form id="auth-token-form" class="flex">
                        <input id="auth-token-input" type="password" autocomplete="off" required
                            placeholder="https://www.twitch.tv/#access_token=..."
                            class="flex-grow border rounded px-2 py-1 mr-2 text-gray-800">
                        <button id="auth-token-submit" type="submit"
                            class="bg-purple-600 hover:bg-purple-700 text-white font-bold py-1 px-4 rounded">Log in</button>
                    </form>
                </details>
                <p class="mt-4"><span id="auth-status-text"></span></p>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    setAuthStatus('Waiting for login...', 'purple');

    document.getElementById('auth-login-link').href = data.login_url;
    document.getElementById('auth-browser-info').hidden = !data.browser;
    document.getElementById('auth-manual').open = !data.browser;
    document.getElementById('auth-token-form').addEventListener('submit', submitToken);
    document.getElementById('close-modal').addEventListener('click', () => {
        closeLoginModal();
        // closes the login browser window, if there's one open
        fetch('/api/twitch_cancel_auth', { method: 'POST', headers: getAuthHeaders() })
            .catch(error => console.error('Login cancel error:', error));
    });
}

function closeLoginModal() {
    stopAuthPolling();
    document.getElementById('auth-modal')?.remove();
    resetLoginButton();
}

function submitToken(event) {
    event.preventDefault();
    const input = document.getElementById('auth-token-input');
    const button = document.getElementById('auth-token-submit');
    button.disabled = true;
    setAuthStatus('Checking...', 'purple');

    fetch('/api/twitch_submit_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ url: input.value })
    })
    .then(response => response.json())
    .then(data => {
        // on success, polling picks up the rest
        if (!data.success) setAuthStatus(data.error || 'Login failed', 'red');
    })
    .catch(error => {
        console.error('Login error:', error);
        setAuthStatus('Failed to connect to server', 'red');
    })
    .finally(() => {
        input.value = '';
        button.disabled = false;
    });
}

function startAuthPolling() {
    stopAuthPolling();
    let browserErrorShown = false;
    authCheckInterval = setInterval(() => {
        fetch('/api/twitch_check_auth', { headers: getAuthHeaders() })
            .then(response => response.json())
            .then(data => {
                if (!authCheckInterval) return;
                if (data.authorized) {
                    stopAuthPolling();
                    setAuthStatus('Logged in!', 'green');
                    showToast('Success', 'Login successful!', 'success');
                    setTimeout(() => {
                        closeLoginModal();
                        document.getElementById('manual-refresh')?.click();
                    }, 1500);
                } else if (data.browser_error && !browserErrorShown) {
                    // the browser didn't work out, offer the manual way instead
                    browserErrorShown = true;
                    document.getElementById('auth-browser-info').hidden = true;
                    document.getElementById('auth-manual').open = true;
                    setAuthStatus(data.browser_error, 'red');
                }
            })
            .catch(error => console.error('Auth check error:', error));
    }, AUTH_POLL_INTERVAL);
}

function stopAuthPolling() {
    clearInterval(authCheckInterval);
    authCheckInterval = null;
}
