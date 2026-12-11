import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from './pairing.mjs';

const origin = 'https://northernskyuk.github.io';
const backend = 'https://jukebox.example';
const redirectUri = `${backend}/spotify/callback`;

function setup() {
    const db = new DatabaseSync(':memory:');
    for (const migration of ['0001_pairings.sql', '0002_spotify_authorization.sql', '0003_cabinet_sessions.sql']) {
        db.exec(readFileSync(new URL(`migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const env = {
        CABINET_ORIGIN: origin,
        SPOTIFY_CLIENT_ID: 'test-client',
        SPOTIFY_REDIRECT_URI: redirectUri,
        TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
        DB: {
            prepare(sql) {
                const statement = db.prepare(sql);
                return { bind: (...args) => ({
                    first: async () => statement.get(...args),
                    run: async () => statement.run(...args)
                }) };
            }
        }
    };
    const call = (path, options) => worker.fetch(new Request(new URL(path, backend), options), env);
    const create = async () => {
        const response = await call('/pairings', { method: 'POST', headers: { Origin: origin } });
        assert.equal(response.status, 201);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        return response.json();
    };
    const start = async pairing => {
        const response = await call(pairing.url, { method: 'POST' });
        assert.equal(response.status, 303);
        return new URL(response.headers.get('Location'));
    };
    const status = (pairing, credential = pairing.credential) => call(`/pairings/${pairing.id}/status`, {
        headers: { Origin: origin, Authorization: `Bearer ${credential}` }
    });
    const callback = (authorization, params) => call(`/spotify/callback?${new URLSearchParams({
        state: authorization.searchParams.get('state'), ...params
    })}`);
    return { db, call, create, start, status, callback };
}

test('cabinet credentials are separate from the phone link', async () => {
    const { db, call, create, status } = setup();
    assert.equal((await call('/pairings', { method: 'POST' })).status, 403);
    const preflight = await call('/pairings', { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    const pairing = await create();
    assert.ok(!pairing.url.includes(pairing.credential));
    assert.match(await (await call(pairing.url)).text(), /Continue to Spotify/);
    assert.equal((await status(pairing, '0'.repeat(64))).status, 404);
    assert.deepEqual(await (await status(pairing)).json(), { status: 'pending' });
    assert.equal(db.prepare('SELECT cabinet_credential_hash FROM pairings').get().cabinet_credential_hash,
        createHash('sha256').update(pairing.credential).digest('hex'));
});

test('approved callbacks use PKCE, store an encrypted token and reject concurrent replays', async t => {
    const { db, call, create, start, status, callback } = setup();
    const pairing = await create();
    const authorization = await start(pairing);
    assert.equal(authorization.origin, 'https://accounts.spotify.com');
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorization.searchParams.get('redirect_uri'), redirectUri);
    assert.equal((await call(pairing.url, { method: 'POST' })).status, 409);
    const spotify = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'https://accounts.spotify.com/api/token');
        assert.equal(options.body.get('code'), 'approved');
        assert.equal(options.body.get('redirect_uri'), redirectUri);
        assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),
            authorization.searchParams.get('code_challenge'));
        return Response.json({ refresh_token: 'test-refresh-token' });
    });
    const responses = await Promise.all([
        callback(authorization, { code: 'approved' }),
        callback(authorization, { code: 'approved' })
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 400]);
    assert.equal(spotify.mock.callCount(), 1);
    const cabinet = await (await status(pairing)).json();
    assert.equal(cabinet.status, 'ready');
    assert.match(cabinet.confirmationCode, /^[0-9A-F]{6}$/);
    assert.ok((await responses.find(response => response.ok).text()).includes(cabinet.confirmationCode));
    assert.deepEqual(Object.keys(cabinet).sort(), ['confirmationCode', 'status']);
    const stored = db.prepare('SELECT * FROM pairings').get();
    assert.equal(stored.pkce_verifier, null);
    assert.equal(stored.oauth_state_hash, null);
    const [iv, ciphertext] = stored.encrypted_refresh_token.split('.').map(value => Buffer.from(value, 'base64url'));
    const key = await crypto.subtle.importKey('raw', Buffer.from('ab'.repeat(32), 'hex'), 'AES-GCM', false, ['decrypt']);
    const token = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(pairing.id) }, key, ciphertext);
    assert.equal(Buffer.from(token).toString(), 'test-refresh-token');
});

test('denied, expired and invalid callbacks do not exchange a code', async t => {
    const { db, call, create, start, status, callback } = setup();
    const spotify = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    const denied = await create();
    const deniedAuthorization = await start(denied);
    assert.match(await (await callback(deniedAuthorization, { error: 'access_denied' })).text(), /declined/);
    assert.deepEqual(await (await status(denied)).json(), { status: 'failed' });
    assert.equal((await callback(deniedAuthorization, { code: 'replay' })).status, 400);

    const expired = await create();
    const expiredAuthorization = await start(expired);
    db.prepare('UPDATE pairings SET expires_at = 0 WHERE id = ?').run(expired.id);
    assert.equal((await callback(expiredAuthorization, { code: 'late' })).status, 400);
    assert.deepEqual(await (await status(expired)).json(), { status: 'expired' });
    assert.equal((await call(expired.url)).status, 404);
    assert.equal((await call('/spotify/callback?code=unbound')).status, 400);
    assert.equal(spotify.mock.callCount(), 0);
});

test('Spotify token failures are visible on both devices', async t => {
    const { create, start, status, callback } = setup();
    const pairing = await create();
    const authorization = await start(pairing);
    t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    assert.equal((await callback(authorization, { code: 'rejected' })).status, 502);
    assert.deepEqual(await (await status(pairing)).json(), { status: 'failed' });
});

test('one cabinet claims the pairing, refreshes across requests, and can disconnect', async t => {
    const { db, call, create, start, callback } = setup();
    const pairing = await create();
    const authorization = await start(pairing);
    const refreshTokens = [];
    const spotify = t.mock.method(globalThis, 'fetch', async (_url, options) => {
        if (options.body.get('grant_type') === 'authorization_code') {
            return Response.json({ refresh_token: 'initial-refresh-token' });
        }
        refreshTokens.push(options.body.get('refresh_token'));
        return Response.json({ access_token: 'access-token', expires_in: 3600, refresh_token: 'rotated-token' });
    });
    assert.equal((await callback(authorization, { code: 'approved' })).status, 200);

    const withCredential = (path, method, credential) => call(path, {
        method, headers: { Origin: origin, Authorization: `Bearer ${credential}` }
    });
    const claimPath = `/pairings/${pairing.id}/claim`;
    assert.equal((await withCredential(claimPath, 'POST', '0'.repeat(64))).status, 409);
    const claims = await Promise.all([
        withCredential(claimPath, 'POST', pairing.credential),
        withCredential(claimPath, 'POST', pairing.credential)
    ]);
    assert.deepEqual(claims.map(response => response.status).sort(), [201, 409]);
    assert.equal(db.prepare('SELECT count(*) AS count FROM pairings').get().count, 0);
    const { credential } = await claims.find(response => response.ok).json();

    for (const expected of ['initial-refresh-token', 'rotated-token']) {
        const response = await withCredential('/session/token', 'POST', credential);
        assert.deepEqual(await response.json(), { access_token: 'access-token', expires_in: 3600 });
        assert.equal(refreshTokens.at(-1), expected);
    }
    assert.equal((await withCredential('/session', 'DELETE', credential)).status, 204);
    assert.equal((await withCredential('/session/token', 'POST', credential)).status, 401);
    assert.equal(spotify.mock.callCount(), 3);
});

test('expired attempts are removed by the scheduled cleanup', async () => {
    const { db, create } = setup();
    const expired = await create();
    const active = await create();
    db.prepare('UPDATE pairings SET expires_at = 0 WHERE id = ?').run(expired.id);
    await worker.scheduled({}, {
        DB: {
            prepare: sql => ({ bind: time => ({ run: () => db.prepare(sql).run(time) }) })
        }
    });
    assert.deepEqual(db.prepare('SELECT id FROM pairings').all().map(row => row.id), [active.id]);
});
