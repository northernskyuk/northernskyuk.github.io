# Architecture

This project is a static frontend app for controlling Spotify playback from a Jubeat-style cabinet UI.

## Runtime File Ownership

- `index.html`
  - UI markup and script load order.
  - Loads app modules before Spotify SDK.
- `style.css`
  - Cabinet visual layout and component styling.
- `spotifyauth.js`
  - Spotify PKCE auth flow.
  - Access token refresh/expiry tracking.
  - Shared helpers: `retrieveAccessToken`, `getValidAccessToken`, `getAuthHeaders`, `hasSpotifySession`.
- `phone-sign-in.js`
  - Cabinet sign-in display, QR rendering, pairing confirmation, and sign-out.
- `worker/pairing.mjs`
  - Phone authorization, pairing and session endpoints, and expiry cleanup.
- `spotifyapi.js`
  - Spotify Web API calls for queue fetch, search, and playback.
  - Handles 401 retry via refresh helpers.
- `search.js`
  - Search view state (`main/search/results`), filter cycling, and result rendering.
- `player-controls.js`
  - Spotify Web Playback SDK init (`window.onSpotifyWebPlaybackSDKReady`).
  - SDK event listeners and Spotify Connect polling, playback controls, and progress updates.
  - Queue button behavior: short press queue-safe skip, long press takeover play.
- `input-handling.js`
  - Cabinet key mapping (`1234/qwer/asdf/zxcv`).
  - Keyboard short/long press detection for queue tiles.
  - T9 search input behavior and search/result button listeners.
- `ui-state.js`
  - Main queue tile population (`populateButtons`).
  - Initial playback choice, device menus, and device selection.
  - Connect message and non-SDK UI control bindings (shuffle/volume button bindings).

## Script Load Order

`index.html` currently loads scripts in this order:

1. `spotifyauth.js`
2. `spotifyapi.js`
3. `search.js`
4. `ui-state.js`
5. `player-controls.js`
6. `input-handling.js`
7. Spotify SDK script

This order matters because later files depend on helpers from earlier files.

## Input Model

The first 12 queue tiles support two actions:

- A short press skips forward using the SDK or the Spotify Web API, depending on playback mode.
- A pointer hold plays the selected item immediately via the Web API and may replace the queue or playback context.

Cabinet keys activate the corresponding playback setup and device menu tiles. Keyboard queue takeover is disabled by default. The main Play button supports a short press to toggle playback and a 1.2-second hold to open the device selector, including through the cabinet's `c` key.

## Playback Modes

- **Cabinet** starts a browser player through the Web Playback SDK and transfers playback to it when ready.
- **Spotify Connect** transfers playback to the selected device and uses the Web API for playback commands and polling.

The playback mode and selected device ID are stored in `localStorage`. Selecting a playback target reloads the page so the chosen mode can initialize. Queue and now-playing renders pause while a device menu is open.

Hold Play (`C`) and use the second tile on the bottom row (`X`) to sign out of Spotify.

## Auth/Session Model

- Browser sign-in stores tokens in `localStorage`. Phone sign-in stores the access token and a cabinet session credential there, with the refresh token held by the Worker.
- Access token expiry is tracked and refreshed before use.
- Refresh calls are de-duplicated to avoid concurrent refresh races.
- Both login flows start from explicit sign-in actions and validate OAuth state on the callback.

## Phone Sign-In

GitHub Pages serves the cabinet UI. A Cloudflare Worker serves the phone pairing page and a Spotify OAuth callback, and D1 stores pairing attempts and cabinet sessions. The existing browser sign-in remains available. Register the Worker's exact HTTPS callback URL alongside the GitHub Pages callback in Spotify's Developer Dashboard.

### Cabinet and phone flow

1. On an unauthenticated launch, show sign-in instructions in the top display and place the actions on grid tiles 1 and 2. **Sign in on your phone** is available when the frontend has a pairing origin configured. **Sign in here** uses the browser's Spotify authorization flow.
2. For phone sign-in, the Worker creates a five-minute pairing attempt. It returns a QR URL containing a random pairing ID and a separate random credential for the cabinet. The cabinet keeps that credential private and polls only while its pairing screen is open.
3. The phone opens the QR URL and starts Spotify Authorization Code with PKCE. The Worker creates the verifier and a fresh OAuth `state`, binds both to the attempt, and validates and consumes the state before exchanging the callback code.
4. After authorization, the phone and cabinet display the same short confirmation code. The cabinet asks the user to compare it with their phone and press a panel button to approve. The Worker atomically consumes the approved attempt and creates a session for the cabinet. A second claim fails.
5. The cabinet stores its session credential and uses it to request short-lived Spotify access tokens. Spotify refresh tokens stay encrypted in D1. The Web Playback SDK and Spotify Web API continue to receive access tokens through the existing auth helpers.

### Worker API

| Request | Purpose |
| --- | --- |
| `POST /pairings` | Create an attempt and return its QR URL, cabinet credential, and expiry. |
| `GET /pairings/:id/connect` | Show the phone pairing page. |
| `POST /pairings/:id/connect` | Start OAuth when the phone user chooses **Continue to Spotify**. |
| `GET /spotify/callback` | Validate the OAuth response and display the phone confirmation code or an actionable error. |
| `GET /pairings/:id/status` | Report pending, ready, expired, or failed to the credential-holding cabinet. |
| `POST /pairings/:id/claim` | Finish pairing after cabinet confirmation and issue a revocable session credential. |
| `POST /session/token` | Return an access token to the cabinet. Refresh it with Spotify when necessary. |
| `DELETE /session` | Disconnect the cabinet and delete its stored Spotify credentials. |

The QR URL grants permission to begin phone authorization. Status and claim require the separate cabinet credential. Hash cabinet credentials and OAuth state before storing them. Encrypt Spotify tokens using a key stored as a Worker secret. Expire abandoned attempts, discard credentials when Spotify revokes access, and apply rate limits to pairing creation and OAuth starts. Return `Cache-Control: no-store` for pairing and token responses. Restrict cross-origin API responses to the configured GitHub Pages origin and authenticate each cabinet request with its credential.

### Local checks and staging configuration

The production Worker is configured in `worker/wrangler.jsonc` and uses its own D1 database. The GitHub Pages frontend points to that Worker through the `spotify-pairing-origin` meta tag. For staging, use a separate Wrangler config, D1 database, and token encryption key.

1. Run `node --test worker/pairing.test.mjs` on Node 24. The suite applies the D1 migrations to SQLite and mocks Spotify. It covers expiry, denial, replay, duplicate claims, token rotation, and disconnect.
2. Create a staging D1 database and set its name and ID in `worker/wrangler.jsonc`. Set `CABINET_ORIGIN` to the staging frontend's exact origin and `SPOTIFY_REDIRECT_URI` to the staging Worker's exact HTTPS URL with `/spotify/callback` appended. Upload `TOKEN_ENCRYPTION_KEY` as a Worker secret using 32 random bytes encoded as 64 hex digits. Apply the migrations to staging D1 before testing the deployed Worker.
3. Add the staging Worker's callback URL to the existing Spotify app. Set the frontend's `spotify-pairing-origin` meta tag to the Worker origin. For the browser sign-in fallback, use the site's existing GitHub Pages callback or register a separate callback for a staging frontend.
4. On a phone and cabinet, verify sign-in and both playback modes, reload and refresh the cabinet session, then sign out. Confirm the cabinet asks for sign-in on the next load.

## Typical Change Guide

- Change queue behavior: edit `player-controls.js`.
- Change key mappings or hold timing: edit `input-handling.js`.
- Change search screen logic/results rendering: edit `search.js`.
- Change auth/login/refresh behavior: edit `spotifyauth.js`.
- Change queue/search API calls: edit `spotifyapi.js`.
- Change visual layout/theme: edit `style.css` and `index.html`.

## Troubleshooting

- `onSpotifyWebPlaybackSDKReady is not defined`:
  - Ensure `player-controls.js` is loaded before Spotify SDK in `index.html`.
- `hasSpotifySession is not defined`:
  - Ensure `spotifyauth.js` has no parse errors and is loaded first.
- Repeated re-auth prompts:
  - Check refresh token presence in `localStorage`.
  - Check console for `invalid_grant` or redirect cooldown warnings.
