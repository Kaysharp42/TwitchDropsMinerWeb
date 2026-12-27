'use strict';

const $ = id => document.getElementById(id);
let label = 'Sign in';

api('auth/check-setup').then(({ needsSetup }) => {
    if (!needsSetup) return;
    label = 'Create account';
    $('title').textContent = 'Protect your dashboard';
    $('intro').textContent = "Choose a username and password for Drops Miner. You'll connect Twitch next.";
    $('intro').hidden = false;
    $('submit').textContent = label;
    $('password').autocomplete = 'new-password';
}).catch(showError);

$('form').addEventListener('submit', async event => {
    event.preventDefault();
    $('error').hidden = true;
    $('submit').disabled = true;
    $('submit').textContent = 'One moment…';
    try {
        const data = await api('auth/login', {
            username: $('username').value,
            password: $('password').value,
        });
        localStorage.setItem('auth_token', data.token);
        location.href = '/';
    } catch (error) {
        showError(error);
        $('submit').disabled = false;
        $('submit').textContent = label;
    }
});

function showError(error) {
    // don't tell which one of them was wrong
    const wrong = ['User not found', 'Invalid password'].includes(error.message);
    $('error').textContent = wrong ? 'Wrong username or password.' : error.message;
    $('error').hidden = false;
}
