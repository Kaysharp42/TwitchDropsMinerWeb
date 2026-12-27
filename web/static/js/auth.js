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

const REDIRECT_PATTERN = /^https:\/\/www\.twitch\.tv\/\S*#access_token=\w+/;

let authCheckInterval = null;
let lastSubmittedUrl = null;
let browserLoginActive = false;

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
                <div id="auth-automatic" class="border-b pb-4 mb-4">
                    <p class="font-bold mb-1">Automatic</p>
                    <p>Opens a separate browser window. Log in there with your username and password, and it does the rest.</p>
                    <button id="auth-browser-button" type="button"
                        class="mt-2 bg-purple-600 hover:bg-purple-700 text-white font-bold py-2 px-4 rounded">Log in automatically</button>
                </div>
                <p id="auth-manual-title" class="font-bold mb-1">Already logged in to Twitch in this browser?</p>
                <ol class="list-decimal ml-6 mb-3">
                    <li class="mb-3">Log in on the Twitch page. If you get an error with "Sign in with Google", use your username and password.
                        <a id="auth-login-link" target="_blank" rel="noopener noreferrer"
                            class="block w-max mt-2 bg-purple-600 hover:bg-purple-700 text-white font-bold py-2 px-4 rounded">
                            <i class="fab fa-twitch mr-2"></i>Open Twitch login
                        </a></li>
                    <li class="mb-3">Once the Twitch home page opens, copy the whole address from the address bar.
                        It contains <code>#access_token=</code>. Don't share it, as it gives access to your account.</li>
                    <li>Come back to this tab and allow clipboard access if asked. If nothing happens, paste the address below.</li>
                </ol>
                <form id="auth-token-form" class="flex">
                    <input id="auth-token-input" type="password" autocomplete="off" required
                        placeholder="https://www.twitch.tv/#access_token=..."
                        class="flex-grow border rounded px-2 py-1 mr-2 text-gray-800">
                    <button id="auth-token-submit" type="submit"
                        class="bg-purple-600 hover:bg-purple-700 text-white font-bold py-1 px-4 rounded">Log in</button>
                </form>
                <p class="mt-4"><span id="auth-status-text"></span></p>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    // the modal is invisible without this class, see index.html
    setTimeout(() => modal.classList.add('opacity-100'), 10);
    setAuthStatus('Waiting for login...', 'purple');

    document.getElementById('auth-login-link').href = data.login_url;
    document.getElementById('auth-token-form').addEventListener('submit', event => {
        event.preventDefault();
        submitToken(document.getElementById('auth-token-input').value);
    });
    document.getElementById('auth-token-input').addEventListener('input', event => {
        const url = event.target.value.trim();
        if (REDIRECT_PATTERN.test(url)) submitToken(url);
    });
    document.getElementById('auth-automatic').hidden = !data.can_open_browser;
    document.getElementById('auth-manual-title').hidden = !data.can_open_browser;
    document.getElementById('auth-browser-button').addEventListener('click', startBrowserLogin);
    browserLoginActive = false;
    lastSubmittedUrl = null;
    window.addEventListener('focus', submitFromClipboard);
    document.getElementById('close-modal').addEventListener('click', closeLoginModal);
}

function closeLoginModal() {
    stopAuthPolling();
    window.removeEventListener('focus', submitFromClipboard);
    if (browserLoginActive) {
        browserLoginActive = false;
        // closes the login window, if it's still open
        fetch('/api/twitch_cancel_auth', { method: 'POST', headers: getAuthHeaders() })
            .catch(error => console.error('Login cancel error:', error));
    }
    document.getElementById('auth-modal')?.remove();
    resetLoginButton();
}

function startBrowserLogin() {
    const button = document.getElementById('auth-browser-button');
    button.disabled = true;
    fetch('/api/twitch_browser_login', { method: 'POST', headers: getAuthHeaders() })
        .then(response => response.json())
        .then(data => {
            if (!data.success) throw new Error(data.error);
            browserLoginActive = true;
            setAuthStatus('Log in using the window that just opened...', 'purple');
        })
        .catch(error => {
            button.disabled = false;
            setAuthStatus(error.message || 'Failed to connect to server', 'red');
        });
}

// Finishes the login once the user comes back to this tab with the address copied.
// The clipboard is only available on localhost or HTTPS, and only if the user allows it.
async function submitFromClipboard() {
    if (!navigator.clipboard?.readText) return;
    try {
        const url = (await navigator.clipboard.readText()).trim();
        if (authCheckInterval && url !== lastSubmittedUrl && REDIRECT_PATTERN.test(url)) submitToken(url);
    } catch (error) {
        // no permission, the address can still be pasted in
        console.debug('Clipboard not available:', error);
    }
}

function submitToken(url) {
    lastSubmittedUrl = url;
    const input = document.getElementById('auth-token-input');
    const button = document.getElementById('auth-token-submit');
    button.disabled = true;
    setAuthStatus('Checking...', 'purple');

    fetch('/api/twitch_submit_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ url })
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
                } else if (browserLoginActive && data.browser_error) {
                    browserLoginActive = false;
                    document.getElementById('auth-browser-button').disabled = false;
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
