const clientId = "b8aa6c40699b4bfa9ea2436a2dd92657";
const redirectUri = "https://northernskyuk.github.io/index.html";
const scopes = "streaming user-read-email user-read-private user-read-currently-playing user-read-playback-state user-modify-playback-state app-remote-control";

const SPOTIFY_ACCESS_TOKEN_KEY = "spotify_access_token";
const SPOTIFY_REFRESH_TOKEN_KEY = "spotify_refresh_token";
const SPOTIFY_TOKEN_EXPIRES_AT_KEY = "spotify_token_expires_at";
const SPOTIFY_CODE_VERIFIER_KEY = "code_verifier";
const SPOTIFY_OAUTH_STATE_KEY = "spotify_oauth_state";
const CABINET_SESSION_KEY = "spotify_cabinet_session";
const pairingOrigin = document.querySelector('meta[name="spotify-pairing-origin"]').content.trim();
let refreshInFlight = null;

function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const storeTokenData = data => {
    if (!data?.access_token) return false;
    localStorage.setItem(SPOTIFY_ACCESS_TOKEN_KEY, data.access_token);
    localStorage.setItem(SPOTIFY_TOKEN_EXPIRES_AT_KEY, Date.now() + Number(data.expires_in || 3600) * 1000);
    if (data.refresh_token) localStorage.setItem(SPOTIFY_REFRESH_TOKEN_KEY, data.refresh_token);
    return true;
};

const clearTokenData = () => {
    localStorage.removeItem(SPOTIFY_ACCESS_TOKEN_KEY);
    localStorage.removeItem(SPOTIFY_REFRESH_TOKEN_KEY);
    localStorage.removeItem(SPOTIFY_TOKEN_EXPIRES_AT_KEY);
};

const retrieveAccessToken = () => {
    const expiresAt = Number(localStorage.getItem(SPOTIFY_TOKEN_EXPIRES_AT_KEY));
    return expiresAt > Date.now() + 30000 ? localStorage.getItem(SPOTIFY_ACCESS_TOKEN_KEY) : null;
};

const hasSpotifySession = () => Boolean(retrieveAccessToken() || localStorage.getItem(SPOTIFY_REFRESH_TOKEN_KEY) ||
    (pairingOrigin && localStorage.getItem(CABINET_SESSION_KEY)));

const showSpotifySignIn = () => {
    const cabinet = document.querySelector('.jubeat-cabinet');
    if (!cabinet || cabinet.hasAttribute('data-sign-in')) return;
    cabinet.setAttribute('data-sign-in', '');
    cabinet.dispatchEvent(new Event('spotify-sign-in'));
};

const startBrowserSpotifySignIn = async () => {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    sessionStorage.setItem(SPOTIFY_CODE_VERIFIER_KEY, verifier);
    sessionStorage.setItem(SPOTIFY_OAUTH_STATE_KEY, state);
    const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const url = new URL('https://accounts.spotify.com/authorize');
    url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        state,
        code_challenge_method: 'S256',
        code_challenge: base64url(new Uint8Array(challenge)),
        scope: scopes
    });
    window.location.assign(url);
};

const spotifyTokenRequest = parameters => fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, ...parameters })
});

const pairingRequest = (path, method, credential) => {
    const signal = typeof window.AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15000) : undefined;
    return fetch(new URL(path, pairingOrigin), {
        method,
        headers: credential ? { Authorization: 'Bearer ' + credential } : {},
        signal
    });
};

const refreshAccessToken = async (force = false) => {
    if (!force && retrieveAccessToken()) return true;
    if (refreshInFlight) return refreshInFlight;
    const refreshToken = localStorage.getItem(SPOTIFY_REFRESH_TOKEN_KEY);
    const cabinetSession = pairingOrigin && localStorage.getItem(CABINET_SESSION_KEY);
    if (!refreshToken && !cabinetSession) return false;

    refreshInFlight = (async () => {
        try {
            let response;
            if (cabinetSession) {
                response = await pairingRequest('/session/token', 'POST', cabinetSession);
                if (response.status === 409) {
                    await new Promise(resolve => setTimeout(resolve, 750));
                    response = await pairingRequest('/session/token', 'POST', cabinetSession);
                }
                if (localStorage.getItem(CABINET_SESSION_KEY) !== cabinetSession) return false;
            } else {
                response = await spotifyTokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
                if (localStorage.getItem(SPOTIFY_REFRESH_TOKEN_KEY) !== refreshToken) return false;
            }
            const data = await response.json();
            if (response.ok) return storeTokenData(data);
            if (cabinetSession && response.status === 401) {
                localStorage.removeItem(CABINET_SESSION_KEY);
                clearTokenData();
            } else if (data.error === 'invalid_grant') {
                clearTokenData();
            }
            return false;
        } catch (error) {
            console.error('Spotify token refresh failed', error);
            return false;
        } finally {
            refreshInFlight = null;
        }
    })();
    return refreshInFlight;
};

const getValidAccessToken = async () => {
    if (retrieveAccessToken() || await refreshAccessToken()) return retrieveAccessToken();
    return null;
};

const getAuthHeaders = async (headers = {}) => {
    const token = await getValidAccessToken();
    return token ? { ...headers, Authorization: 'Bearer ' + token } : null;
};

const spotifyAuthReady = (async () => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code || params.has('error')) {
        const state = sessionStorage.getItem(SPOTIFY_OAUTH_STATE_KEY);
        const verifier = sessionStorage.getItem(SPOTIFY_CODE_VERIFIER_KEY);
        sessionStorage.removeItem(SPOTIFY_OAUTH_STATE_KEY);
        sessionStorage.removeItem(SPOTIFY_CODE_VERIFIER_KEY);
        window.history.replaceState({}, document.title, window.location.pathname);
        if (code && state && verifier && state === params.get('state')) {
            try {
                const response = await spotifyTokenRequest({
                    code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code'
                });
                if (response.ok && storeTokenData(await response.json())) return true;
            } catch (error) {
                console.error('Spotify sign-in failed', error);
            }
        }
    }
    return Boolean(await getValidAccessToken());
})();
