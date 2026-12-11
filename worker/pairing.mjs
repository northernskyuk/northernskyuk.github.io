const PAIRING_LIFETIME_MS = 5 * 60 * 1000;
const PAIRING_ROUTE = /^\/pairings\/([0-9a-f]{32})\/(connect|status|claim)$/;
const SPOTIFY_SCOPES = 'streaming user-read-email user-read-private user-read-currently-playing user-read-playback-state user-modify-playback-state';
const ENCRYPTION_KEY = /^[0-9a-f]{64}$/i;

function hex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomHex(size) {
    return hex(crypto.getRandomValues(new Uint8Array(size)));
}

async function sha256(value) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function credentialHash(credential) {
    return hex(await sha256(credential));
}

function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function importEncryptionKey(secret) {
    if (!ENCRYPTION_KEY.test(secret ?? '')) throw new Error('Token encryption key is missing or invalid');
    const keyBytes = Uint8Array.from(secret.match(/../g), byte => parseInt(byte, 16));
    return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptRefreshToken(token, secret, pairingId) {
    const key = await importEncryptionKey(secret);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoder = new TextEncoder();
    const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(pairingId) },
        key,
        encoder.encode(token)
    );
    return `${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

async function decryptRefreshToken(token, secret, pairingId) {
    const [iv, ciphertext] = token.split('.').map(value => Uint8Array.from(
        atob(value.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0)
    ));
    const key = await importEncryptionKey(secret);
    const additionalData = new TextEncoder().encode(pairingId);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ciphertext));
}

async function refreshSession(env, hash, json) {
    const lock = randomHex(16);
    const now = Date.now();
    const session = await env.DB.prepare(
        `UPDATE cabinet_sessions SET refresh_lock = ?, refresh_lock_until = ?
         WHERE credential_hash = ? AND refresh_lock_until <= ?
         RETURNING pairing_id, encrypted_refresh_token`
    ).bind(lock, now + 30000, hash, now).first();
    if (!session) {
        const existing = await env.DB.prepare('SELECT 1 AS found FROM cabinet_sessions WHERE credential_hash = ?').bind(hash).first();
        return existing ? json({ error: 'Refresh in progress' }, 409) : json({ error: 'Session ended' }, 401);
    }

    try {
        const refreshToken = await decryptRefreshToken(session.encrypted_refresh_token, env.TOKEN_ENCRYPTION_KEY, session.pairing_id);
        const response = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            signal: AbortSignal.timeout(10000),
            body: new URLSearchParams({
                client_id: env.SPOTIFY_CLIENT_ID,
                grant_type: 'refresh_token',
                refresh_token: refreshToken
            })
        });
        const tokens = await response.json();
        if (!response.ok && tokens.error === 'invalid_grant') {
            await env.DB.prepare('DELETE FROM cabinet_sessions WHERE credential_hash = ? AND refresh_lock = ?').bind(hash, lock).run();
            return json({ error: 'Spotify authorization ended' }, 401);
        }
        if (!response.ok || typeof tokens.access_token !== 'string' || !tokens.access_token ||
            !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
            return json({ error: 'Spotify token unavailable' }, 502);
        }
        const encrypted = tokens.refresh_token
            ? await encryptRefreshToken(tokens.refresh_token, env.TOKEN_ENCRYPTION_KEY, session.pairing_id)
            : session.encrypted_refresh_token;
        const updated = await env.DB.prepare(
            `UPDATE cabinet_sessions SET encrypted_refresh_token = ?
             WHERE credential_hash = ? AND refresh_lock = ? RETURNING pairing_id`
        ).bind(encrypted, hash, lock).first();
        if (!updated) return json({ error: 'Session ended' }, 401);
        return json({ access_token: tokens.access_token, expires_in: tokens.expires_in });
    } catch {
        return json({ error: 'Spotify token unavailable' }, 502);
    } finally {
        await env.DB.prepare(
            'UPDATE cabinet_sessions SET refresh_lock = NULL, refresh_lock_until = 0 WHERE credential_hash = ? AND refresh_lock = ?'
        ).bind(hash, lock).run();
    }
}

function phonePage(headers, content, status = 200) {
    const responseHeaders = new Headers(headers);
    responseHeaders.set('Content-Type', 'text/html; charset=utf-8');
    responseHeaders.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.spotify.com; base-uri 'none'; frame-ancestors 'none'");
    return new Response(`<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#101517">
    <title>Jubeat Jukebox</title>
    <style>
        :root { color-scheme: dark; font-family: system-ui, sans-serif; }
        * { box-sizing: border-box; }
        body {
            min-height: 100vh;
            min-height: 100svh;
            margin: 0;
            display: grid;
            place-items: center;
            padding: 1.25rem;
            color: #eff6f7;
            background: radial-gradient(ellipse at 50% 0, #17343b, #101517 58%);
        }
        main {
            width: min(100%, 26rem);
            padding: clamp(1.25rem, 6vw, 2.25rem);
            border: 1px solid #35515a;
            border-top: 3px solid #63e5f5;
            border-radius: 1rem;
            background: #1a2428;
            box-shadow: 0 1.25rem 3rem #0005;
        }
        h1 { margin: 0 0 1rem; font-size: clamp(1.5rem, 6vw, 2rem); }
        p { margin: 0 0 1rem; line-height: 1.55; color: #c7d8dc; }
        p:last-child { margin-bottom: 0; }
        button {
            width: 100%;
            min-height: 3.25rem;
            padding: 0.75rem 1rem;
            border: 0;
            border-radius: 0.6rem;
            background: #63e5f5;
            color: #102024;
            font: inherit;
            font-weight: 700;
            cursor: pointer;
        }
        button:hover { background: #95f1fc; }
        button:focus-visible { outline: 2px solid #eff6f7; outline-offset: 4px; }
        strong {
            display: block;
            padding: 0.75rem;
            border: 1px solid #35515a;
            border-radius: 0.6rem;
            background: #101517;
            color: #95f1fc;
            font: 700 clamp(1.5rem, 8vw, 2.5rem) ui-monospace, monospace;
            letter-spacing: 0.16em;
            text-align: center;
        }
    </style>
</head>
<body><main><h1>Jubeat Jukebox</h1>${content}</main></body>
</html>`, {
        status, headers: responseHeaders
    });
}

async function startSpotifyAuthorization(env, id, headers) {
    if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_REDIRECT_URI || !ENCRYPTION_KEY.test(env.TOKEN_ENCRYPTION_KEY ?? '')) {
        return phonePage(headers, '<p>Spotify sign-in is unavailable.</p>', 503);
    }

    const state = randomHex(32);
    const verifier = randomHex(32);
    const pairing = await env.DB.prepare(
        `UPDATE pairings SET status = 'authorizing', oauth_state_hash = ?, pkce_verifier = ?
         WHERE id = ? AND expires_at > ? AND status = 'pending' RETURNING id`
    ).bind(await credentialHash(state), verifier, id, Date.now()).first();
    if (!pairing) return phonePage(headers, '<p>Start a new pairing on the cabinet.</p>', 409);

    const authUrl = new URL('https://accounts.spotify.com/authorize');
    authUrl.search = new URLSearchParams({
        client_id: env.SPOTIFY_CLIENT_ID,
        response_type: 'code',
        redirect_uri: env.SPOTIFY_REDIRECT_URI,
        scope: SPOTIFY_SCOPES,
        state,
        code_challenge_method: 'S256',
        code_challenge: base64url(await sha256(verifier))
    });
    headers.set('Location', authUrl.href);
    return new Response(null, { status: 303, headers });
}

async function completeSpotifyAuthorization(env, params, headers) {
    const state = params.get('state');
    if (!/^[0-9a-f]{64}$/.test(state ?? '')) {
        return phonePage(headers, '<p>This sign-in link is invalid.</p>', 400);
    }
    const pairing = await env.DB.prepare(
        `UPDATE pairings SET status = 'exchanging', oauth_state_hash = NULL
         WHERE oauth_state_hash = ? AND expires_at > ? AND status = 'authorizing'
         RETURNING id, pkce_verifier`
    ).bind(await credentialHash(state), Date.now()).first();
    if (!pairing) return phonePage(headers, '<p>Start a new pairing on the cabinet.</p>', 400);

    let encryptedToken;
    const code = params.get('code');
    const denied = params.get('error') === 'access_denied';
    if (code && !params.has('error')) {
        try {
            const response = await fetch('https://accounts.spotify.com/api/token', {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
                body: new URLSearchParams({
                    client_id: env.SPOTIFY_CLIENT_ID,
                    grant_type: 'authorization_code',
                    redirect_uri: env.SPOTIFY_REDIRECT_URI,
                    code,
                    code_verifier: pairing.pkce_verifier
                })
            });
            if (response.ok) {
                const token = (await response.json()).refresh_token;
                if (typeof token === 'string' && token) {
                    encryptedToken = await encryptRefreshToken(token, env.TOKEN_ENCRYPTION_KEY, pairing.id);
                }
            }
        } catch {
            // A new pairing is required after the single-use state has been consumed.
        }
    }

    const confirmationCode = encryptedToken ? randomHex(3).toUpperCase() : null;
    const result = await env.DB.prepare(
        `UPDATE pairings SET status = ?, pkce_verifier = NULL, encrypted_refresh_token = ?, confirmation_code = ?
         WHERE id = ? AND expires_at > ? RETURNING id`
    ).bind(encryptedToken ? 'ready' : 'failed', encryptedToken ?? null, confirmationCode, pairing.id, Date.now()).first();
    if (!result) return phonePage(headers, '<p>Pairing expired. Start again on the cabinet.</p>', 410);
    if (denied) return phonePage(headers, '<p>Spotify access was declined. Start again on the cabinet to retry.</p>');
    if (!confirmationCode) return phonePage(headers, '<p>Spotify sign-in failed. Start again on the cabinet.</p>', 502);
    return phonePage(headers, `<p>Check that this code matches the cabinet, then confirm there.</p><p><strong>${confirmationCode}</strong></p>`);
}

export default {
    async scheduled(_event, env) {
        await env.DB.prepare('DELETE FROM pairings WHERE expires_at <= ?').bind(Date.now()).run();
    },

    async fetch(request, env) {
        const url = new URL(request.url);
        const origin = request.headers.get('Origin');
        const trustedOrigin = origin === env.CABINET_ORIGIN ||
            (!origin && url.origin === env.CABINET_ORIGIN && request.headers.get('Sec-Fetch-Site') === 'same-origin');
        const headers = new Headers({
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'Vary': 'Origin'
        });
        if (origin && origin === env.CABINET_ORIGIN) {
            headers.set('Access-Control-Allow-Origin', origin);
        }
        const json = (body, status = 200) => Response.json(body, { status, headers });

        const route = PAIRING_ROUTE.exec(url.pathname);
        const isCreate = url.pathname === '/pairings';
        const isStatus = route?.[2] === 'status';
        const isClaim = route?.[2] === 'claim';
        const isToken = url.pathname === '/session/token';
        const isDisconnect = url.pathname === '/session';
        if (isCreate || isStatus || isClaim || isToken || isDisconnect) {
            if (!trustedOrigin) {
                return json({ error: 'Origin not allowed' }, 403);
            }
            if (request.method === 'OPTIONS') {
                headers.set('Access-Control-Allow-Methods', isStatus ? 'GET' : isDisconnect ? 'DELETE' : 'POST');
                headers.set('Access-Control-Allow-Headers', 'Authorization');
                return new Response(null, { status: 204, headers });
            }
        }

        if (env.PAIRING_RATE_LIMITER && request.method === 'POST' && (isCreate || route?.[2] === 'connect')) {
            const key = request.headers.get('CF-Connecting-IP') ?? 'local';
            const { success } = await env.PAIRING_RATE_LIMITER.limit({ key });
            if (!success) return json({ error: 'Too many pairing requests' }, 429);
        }

        if (isCreate && request.method === 'POST') {
            const id = randomHex(16);
            const credential = randomHex(32);
            const expiresAt = Date.now() + PAIRING_LIFETIME_MS;
            await env.DB.prepare(
                'INSERT INTO pairings (id, cabinet_credential_hash, expires_at) VALUES (?, ?, ?)'
            ).bind(id, await credentialHash(credential), expiresAt).run();
            const urlForPhone = new URL(`/pairings/${id}/connect`, url.origin).href;
            return json({ id, url: urlForPhone, credential, expiresAt }, 201);
        }

        let hash;
        if (isStatus || isClaim || isToken || isDisconnect) {
            const authorization = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.get('Authorization') ?? '');
            if (!authorization) return json({ error: 'Cabinet credential required' }, 401);
            hash = await credentialHash(authorization[1]);
        }

        if (isStatus && request.method === 'GET') {
            const pairing = await env.DB.prepare(
                'SELECT expires_at, status, confirmation_code FROM pairings WHERE id = ? AND cabinet_credential_hash = ?'
            ).bind(route[1], hash).first();
            if (!pairing) return json({ error: 'Pairing not found' }, 404);
            if (pairing.expires_at <= Date.now()) return json({ status: 'expired' });
            if (pairing.status === 'ready') return json({ status: 'ready', confirmationCode: pairing.confirmation_code });
            return json({ status: pairing.status === 'failed' ? 'failed' : 'pending' });
        }

        if (isClaim && request.method === 'POST') {
            const credential = randomHex(32);
            const claimed = await env.DB.prepare(
                `INSERT INTO cabinet_sessions (credential_hash, pairing_id, encrypted_refresh_token)
                 SELECT ?, id, encrypted_refresh_token FROM pairings
                 WHERE id = ? AND cabinet_credential_hash = ? AND expires_at > ? AND status = 'ready'
                 RETURNING pairing_id`
            ).bind(await credentialHash(credential), route[1], hash, Date.now()).first();
            if (!claimed) return json({ error: 'Pairing unavailable' }, 409);
            return json({ credential }, 201);
        }

        if (isToken && request.method === 'POST') return refreshSession(env, hash, json);
        if (isDisconnect && request.method === 'DELETE') {
            await env.DB.prepare('DELETE FROM cabinet_sessions WHERE credential_hash = ?').bind(hash).run();
            return new Response(null, { status: 204, headers });
        }

        if (route?.[2] === 'connect' && request.method === 'GET') {
            const pairing = await env.DB.prepare(
                "SELECT id FROM pairings WHERE id = ? AND expires_at > ? AND status = 'pending'"
            ).bind(route[1], Date.now()).first();
            if (pairing) {
                return phonePage(headers, '<p>Sign in with Spotify to connect this cabinet.</p><form method="post"><button type="submit">Continue to Spotify</button></form>');
            }
        }

        if (route?.[2] === 'connect' && request.method === 'POST') {
            return startSpotifyAuthorization(env, route[1], headers);
        }

        if (url.pathname === '/spotify/callback' && request.method === 'GET') {
            return completeSpotifyAuthorization(env, url.searchParams, headers);
        }

        return json({ error: 'Not found' }, 404);
    }
};
