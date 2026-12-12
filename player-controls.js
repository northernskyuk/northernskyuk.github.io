const POINTER_LONG_PRESS_MS = 500;
const KEYBOARD_LONG_PRESS_MS = 1200;
const QUEUE_SKIP_STEP_DELAY_MS = 220;
const QUEUE_REFRESH_DELAY_MS = 1000;
const TIMEBAR_PATTERN_COLUMNS = 141;
let queueSkipInProgress = false;
let progressTimer = null;
let currentPosition = 0;
let durationMs = 0;
let isPlaying = false;
let connectStateTimer = null;
const timebar = { track: null, pattern: [], size: '', elapsed: 0, columns: [], context: null };

const isConnectMode = () => localStorage.getItem('spotify_playback_mode') === 'connect';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function updatePlayPauseIcon(isTrackPlaying) {
    const playButtonIcon = document.getElementById('togglePlay').querySelector('i');
    playButtonIcon.className = isTrackPlaying ? 'fas fa-pause' : 'fas fa-play';
}

function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
}

function updateProgressUI(position, duration) {
    const end = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    const current = Number.isFinite(position) ? Math.max(0, Math.min(position, end)) : 0;
    const elapsedText = formatTime(current / 1000);
    const durationText = formatTime(end / 1000);
    document.getElementById('current-position').textContent = elapsedText;
    document.getElementById('duration').textContent = durationText;

    const bar = document.getElementById('track-progress');
    layoutTimebar();
    const filled = end ? Math.floor(current / end * timebar.columns.length) : 0;
    for (let column = Math.min(filled, timebar.elapsed); column < Math.max(filled, timebar.elapsed); column++) {
        drawTimebarColumn(column, column < filled);
    }
    timebar.elapsed = filled;
    bar.setAttribute('aria-valuemax', Math.max(1, Math.ceil(end / 1000)));
    bar.setAttribute('aria-valuenow', Math.floor(current / 1000));
    bar.setAttribute('aria-valuetext', `${elapsedText} of ${durationText}`);
}

function setTimebarTrack(item) {
    const track = item.uri || item.id || `${item.name ?? ''}:${item.duration_ms ?? ''}`;
    if (track === timebar.track) return;

    timebar.track = track;
    timebar.size = '';
    let seed = 7;
    for (const character of track) seed = Math.imul(seed, 31) + character.charCodeAt(0);
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    }
    timebar.pattern = Array.from({ length: TIMEBAR_PATTERN_COLUMNS }, (_, index) => {
        const trend = .6 + Math.sin(index * .1375) * .19 + Math.cos(index * .45) * .13;
        const height = trend * .7 + random() * .3;
        return { height, color: random() > .54 ? '#f9d34d' : '#2ab4ed' };
    });
}

function layoutTimebar() {
    if (!timebar.pattern.length) return;

    const canvas = document.getElementById('timebar-pixels');
    const surface = canvas.parentElement;
    const rect = surface.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    // Match the backing canvas and its origin to whole screen pixels after cabinet zoom.
    const ratio = window.devicePixelRatio || 1;
    const scale = rect.height / surface.offsetHeight * ratio;
    const left = Math.ceil(rect.left * ratio);
    const top = Math.ceil(rect.top * ratio);
    const width = Math.floor(rect.right * ratio) - left;
    const height = Math.floor(rect.bottom * ratio) - top;
    if (width < 1 || height < 1) return;

    const x = (left - rect.left * ratio) / scale;
    const y = (top - rect.top * ratio) / scale;
    const size = [width, height, scale, x, y].join(':');
    if (size === timebar.size) return;

    Object.assign(canvas.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${width / scale}px`,
        height: `${height / scale}px`
    });
    canvas.width = width;
    canvas.height = height;
    timebar.context = canvas.getContext('2d');
    if (!timebar.context) return;

    timebar.size = size;
    timebar.elapsed = 0;
    const gap = Math.max(1, Math.round(scale));
    timebar.block = Math.max(1, Math.round(4 * scale));
    timebar.cell = timebar.block + gap;
    const count = Math.floor((width + gap) / timebar.cell);
    const rows = Math.floor((height + gap) / timebar.cell);
    timebar.inset = Math.floor((width - count * timebar.cell + gap) / 2);
    timebar.columns = Array.from({ length: count }, (_, index) => {
        const sample = timebar.pattern[Math.floor(index / count * timebar.pattern.length)];
        return { height: Math.min(rows, Math.max(1, Math.round(sample.height * rows))), color: sample.color };
    });
    for (let index = 0; index < timebar.columns.length; index++) {
        drawTimebarColumn(index, false);
    }
}

function drawTimebarColumn(index, elapsed) {
    const { context, columns, block, cell, inset } = timebar;
    const column = columns[index];
    context.fillStyle = elapsed ? column.color : '#30443f';
    const x = inset + index * cell;
    const bottom = context.canvas.height - block;
    for (let row = 0; row < column.height; row++) {
        context.fillRect(x, bottom - row * cell, block, block);
    }
}

window.addEventListener('resize', () => requestAnimationFrame(() => {
    if (timebar.track) updateProgressUI(currentPosition, durationMs);
}));

function startProgressTimer() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = setInterval(() => {
        if (isPlaying && currentPosition < durationMs) {
            currentPosition = Math.min(currentPosition + 1000, durationMs);
            updateProgressUI(currentPosition, durationMs);
        }
    }, 1000);
}

function stopProgressTimer() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
}

function renderPlaybackState(state) {
    if (isDeviceSelectorOpen()) return;
    const playbackDevice = document.getElementById('playbackDevice');

    if (!state || !state.item) {
        stopProgressTimer();
        playbackDevice.hidden = true;
        document.getElementById('trackDetails').style.display = 'none';
        updatePlayPauseIcon(false);
        updateConnectMessage();
        return;
    }

    const item = state.item;
    document.getElementById('track-name').textContent = item.name || '';
    document.getElementById('artist-name').textContent = item.artists?.[0]?.name || item.show?.publisher || '';
    document.getElementById('album-name').textContent = item.album?.name || item.show?.name || '';
    currentPosition = state.progress_ms ?? 0;
    durationMs = item.duration_ms ?? 0;
    isPlaying = state.is_playing;
    const deviceName = isConnectMode() ? state.device?.name : 'Cabinet';
    playbackDevice.hidden = !deviceName;
    playbackDevice.textContent = deviceName ? `Playing on ${deviceName}` : '';
    document.getElementById('playbackState').textContent = isPlaying ? 'Now playing' : 'Paused';
    setTimebarTrack(item);
    const artwork = item.album?.images?.[0]?.url || item.images?.[0]?.url;
    const image = document.getElementById('track-image');
    if (artwork) image.src = artwork;
    else image.removeAttribute('src');
    image.style.visibility = artwork ? 'visible' : 'hidden';
    document.getElementById('trackDetails').style.display = 'flex';
    document.getElementById('connectMessage').style.display = 'none';
    updateProgressUI(currentPosition, durationMs);
    updatePlayPauseIcon(isPlaying);

    if (isPlaying) {
        startProgressTimer();
    } else {
        stopProgressTimer();
    }
}

function updateState() {
    if (isConnectMode()) {
        fetchPlaybackState().then(renderPlaybackState).catch(error => {
            console.error('Error fetching Connect playback state:', error);
        });
        return;
    }

    if (!window.player) return;

    window.player.getCurrentState().then(state => {
        if (!state) {
            renderPlaybackState(null);
            return;
        }

        renderPlaybackState({
            item: state.track_window.current_track,
            progress_ms: state.position,
            is_playing: !state.paused
        });
    });
}

function startConnectStatePolling() {
    if (connectStateTimer) clearInterval(connectStateTimer);
    updateState();
    fetchPlayQueue();
    connectStateTimer = setInterval(() => {
        updateState();
        fetchPlayQueue();
    }, 5000);
}

function ensureSpotifyAuth() {
    if (!hasSpotifySession()) {
        showSpotifySignIn();
        return false;
    }
    return true;
}

async function jumpToQueueIndex(queueIndex, targetUri) {
    if (isConnectMode()) {
        if (queueSkipInProgress) return;
        queueSkipInProgress = true;
        try {
            for (let step = 0; step <= queueIndex; step++) {
                await sendPlaybackCommand('next');
                let state = null;
                for (let attempt = 0; attempt < 5; attempt++) {
                    await wait(QUEUE_SKIP_STEP_DELAY_MS);
                    state = await fetchPlaybackState();
                    if (state?.item?.uri === targetUri) break;
                }
                if (state?.item?.uri === targetUri) break;
            }
            await fetchPlayQueue();
            updateState();
        } finally {
            queueSkipInProgress = false;
        }
        return;
    }

    if (!window.player) {
        console.error('Spotify player not available');
        return;
    }

    if (queueSkipInProgress) {
        console.warn('Queue skip already in progress');
        return;
    }

    const steps = queueIndex + 1;
    queueSkipInProgress = true;

    try {
        for (let step = 0; step < steps; step++) {
            await window.player.nextTrack();
            let state = null;
            for (let attempt = 0; attempt < 5; attempt++) {
                await wait(QUEUE_SKIP_STEP_DELAY_MS);
                state = await window.player.getCurrentState();
                if (state?.track_window?.current_track?.uri === targetUri) break;
            }
            if (state?.track_window?.current_track?.uri === targetUri) break;
        }
        updateState();
    } finally {
        queueSkipInProgress = false;
    }
}

async function handleMainQueueButtonPress(button, index, isLongPress) {
    const trackUri = button.dataset.trackUri;
    if (!trackUri) {
        console.error('No track URI found for this button');
        return;
    }

    if (isLongPress) {
        if (queueSkipInProgress) {
            console.warn('Queue skip in progress, ignoring takeover request');
            return;
        }
        await playTrack(trackUri);
        return;
    }

    await jumpToQueueIndex(index, trackUri);
}

async function toggleShuffle() {
    const authHeaders = await getAuthHeaders();
    if (!authHeaders) {
        showSpotifySignIn();
        return;
    }

    try {
        const stateResponse = await fetch('https://api.spotify.com/v1/me/player', {
            headers: authHeaders
        });

        if (stateResponse.ok) {
            const state = await stateResponse.json();
            const currentShuffle = state.shuffle_state;
            const newShuffleState = !currentShuffle;

            const query = new URLSearchParams({ state: String(newShuffleState) });
            const deviceId = getSelectedDeviceId();
            if (deviceId) query.set('device_id', deviceId);
            const response = await fetch(`https://api.spotify.com/v1/me/player/shuffle?${query}`, {
                method: 'PUT',
                headers: authHeaders
            });

            if (response.ok) {
                console.log(`Shuffle ${newShuffleState ? 'enabled' : 'disabled'}`);
            } else {
                console.error('Failed to toggle shuffle:', response.status);
            }
        }
    } catch (error) {
        console.error('Error toggling shuffle:', error);
    }
}

async function adjustConnectVolume(delta) {
    try {
        const state = await fetchPlaybackState();
        if (!state?.device || state.device.volume_percent === null) return;
        const volume = Math.max(0, Math.min(100, state.device.volume_percent + delta));
        await setPlaybackVolume(volume);
    } catch (error) {
        console.error('Error adjusting Connect volume:', error);
    }
}

function bindConnectControls() {
    if (!isConnectMode()) return;

    document.getElementById('togglePlay').onclick = async () => {
        try {
            const state = await fetchPlaybackState();
            await setPlaybackPaused(Boolean(state?.is_playing));
            updateState();
        } catch (error) {
            console.error('Error toggling Connect playback:', error);
        }
    };
    document.getElementById('previousTrack').onclick = async () => {
        await sendPlaybackCommand('previous');
        await wait(QUEUE_REFRESH_DELAY_MS);
        await fetchPlayQueue();
        updateState();
    };
    document.getElementById('nextTrack').onclick = async () => {
        await sendPlaybackCommand('next');
        await wait(QUEUE_REFRESH_DELAY_MS);
        await fetchPlayQueue();
        updateState();
    };
    startConnectStatePolling();
}

window.onSpotifyWebPlaybackSDKReady = async () => {
    if (localStorage.getItem('spotify_playback_mode') !== 'browser') {
        return;
    }

    if (!(await spotifyAuthReady)) {
        console.warn('Spotify session not available yet; skipping SDK player initialization.');
        return;
    }

    const player = new Spotify.Player({
        name: 'Jubeat Jukebox',
        getOAuthToken: async cb => {
            const token = await getValidAccessToken();
            if (token) {
                cb(token);
                return;
            }

            showSpotifySignIn();
        },
        volume: 0.5
    });

    window.player = player;

    let fetchPlayQueueTimeout;
    const debouncedFetchPlayQueue = () => {
        if (fetchPlayQueueTimeout) {
            clearTimeout(fetchPlayQueueTimeout);
        }
        fetchPlayQueueTimeout = setTimeout(fetchPlayQueue, 1000);
    };

    player.addListener('player_state_changed', () => {
        updateState();
        debouncedFetchPlayQueue();
    });

    player.addListener('ready', ({ device_id }) => {
        console.log('Ready with Device ID', device_id);
        localStorage.setItem('device_id', device_id);
        setSelectedDeviceId(device_id);
        transferPlayback(device_id, true).catch(error => {
            console.error('Error transferring playback to browser:', error);
        });
    });

    player.addListener('not_ready', ({ device_id }) => {
        console.log('Device ID has gone offline', device_id);
    });

    player.addListener('initialization_error', ({ message }) => {
        console.error(message);
    });

    player.addListener('authentication_error', async ({ message }) => {
        console.error(message);
        localStorage.removeItem('spotify_access_token');
        const refreshed = await refreshAccessToken(true);
        if (!refreshed) {
            showSpotifySignIn();
        }
    });

    player.addListener('account_error', ({ message }) => {
        console.error(message);
    });

    player.connect();

    window.playbackSetupComplete = true;

    document.getElementById('togglePlay').onclick = () => {
        player.togglePlay().then(() => {
            player.getCurrentState().then(state => {
                if (state) {
                    updatePlayPauseIcon(!state.paused);
                }
            });
        });
    };

    document.getElementById('previousTrack').onclick = () => player.previousTrack();
    document.getElementById('nextTrack').onclick = () => player.nextTrack();

    initInputHandling();
};
