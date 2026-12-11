# Jubeat Jukebox

A Spotify client for Jubeat controllers and cabinets. Choose **Cabinet** to play in the browser or **Spotify Connect** to control another Spotify device. Hold the main Play button for 1.2 seconds to change devices. On a keyboard-mapped cabinet, Play is the `c` key.

The cabinet uses the standard `1234/qwer/asdf/zxcv` mapping. This works with devices such as a DAO controller or a cabinet that sends mapped key presses, such as a p4io setup using a modified JubeatMenu.

The first 12 tiles show upcoming queue items. A short press skips forward through the existing queue to the selected slot. A mouse or touch hold plays the item immediately and can replace the queue. Keyboard queue presses use the short-press behavior by default. Set `ENABLE_KEYBOARD_LONG_PRESS` in `input-handling.js` to enable keyboard takeover.

Initial Spotify sign-in may require a keyboard. The app stores a refresh token for subsequent sessions.

See the [architecture guide](docs/ARCHITECTURE.md) for script load order, playback routing, and troubleshooting.
