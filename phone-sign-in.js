(() => {
    const cabinet = document.querySelector('.jubeat-cabinet');
    const status = document.getElementById('spotifySignInStatus');
    const pairingCode = document.getElementById('spotifyPairingCode');
    const phone = document.getElementById('spotifyPhoneSignIn');
    const browser = document.getElementById('spotifyBrowserSignIn');
    const isLiveCabinet = window.location.origin === new URL(redirectUri).origin;
    const confirm = document.getElementById('spotifyConfirmPairing');
    const back = document.getElementById('spotifyCancelPairing');
    const qr = document.getElementById('spotifyPairingQr');
    const retrySession = document.getElementById('spotifyRetrySession');
    const forgetSession = document.getElementById('spotifyForgetSession');
    let attempt = null;
    let pollTimer;
    let disconnecting = false;

    function reset(message = '') {
        attempt = null;
        clearTimeout(pollTimer);
        qr.replaceChildren();
        qr.hidden = true;
        pairingCode.hidden = true;
        const paired = Boolean(pairingOrigin && localStorage.getItem(CABINET_SESSION_KEY));
        phone.hidden = !pairingOrigin || paired;
        phone.disabled = false;
        browser.hidden = paired;
        retrySession.hidden = !paired;
        forgetSession.hidden = !paired;
        confirm.hidden = true;
        back.hidden = true;
        back.disabled = false;
        status.textContent = message || (paired ? 'Retry your Spotify connection, or disconnect to sign in again.' : 'Choose how to connect your Spotify account.');
    }

    async function poll(pairing) {
        try {
            const response = await pairingRequest('/pairings/' + pairing.id + '/status', 'GET', pairing.credential);
            if (!response.ok) throw new Error('Pairing status unavailable');
            const result = await response.json();
            if (attempt !== pairing) return;
            if (result.status === 'ready') {
                qr.hidden = true;
                status.textContent = 'Check that this code matches your phone, then confirm.';
                pairingCode.textContent = result.confirmationCode;
                pairingCode.hidden = false;
                confirm.hidden = false;
                confirm.focus();
                return;
            }
            if (result.status === 'expired' || result.status === 'failed') {
                reset(result.status === 'expired' ? 'Pairing expired. Try again.' : 'Spotify sign-in failed. Try again.');
                return;
            }
            pollTimer = setTimeout(() => poll(pairing), 1500);
        } catch {
            if (attempt === pairing) reset('Could not check the pairing. Try again.');
        }
    }

    phone.addEventListener('click', async () => {
        phone.disabled = true;
        browser.hidden = true;
        status.textContent = 'Creating a pairing link…';
        let response;
        try {
            response = await pairingRequest('/pairings', 'POST');
        } catch (error) {
            const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
            reset(timedOut ? 'The phone pairing service timed out. Try again.' : 'The cabinet could not reach the phone pairing service. Try again or sign in here.');
            return;
        }
        if (!response.ok) {
            reset(response.status === 429 ? 'Too many pairing attempts. Wait a minute and try again.' : 'The phone pairing service returned an error (' + response.status + '). Try again or sign in here.');
            return;
        }

        try {
            attempt = await response.json();
            if (!attempt.id || !attempt.credential || !attempt.url) throw new Error('Incomplete pairing');
        } catch {
            reset('The phone pairing service returned an invalid reply. Try again.');
            return;
        }
        try {
            const code = qrcode(0, 'M');
            code.addData(attempt.url);
            code.make();
            const image = document.createElement('img');
            image.src = code.createDataURL(5, 20);
            image.alt = 'Scan to sign in on your phone';
            qr.replaceChildren(image);
            qr.hidden = false;
            phone.hidden = true;
            back.hidden = false;
            back.focus();
            status.textContent = 'Scan the QR code with your phone to sign in.';
            poll(attempt);
        } catch {
            reset('The cabinet could not display the QR code. Try reloading or sign in here.');
        }
    });

    browser.addEventListener('click', () => {
        if (!isLiveCabinet) {
            window.location.assign(redirectUri);
            return;
        }
        startBrowserSpotifySignIn().catch(() => reset('Could not open Spotify sign-in. Try again.'));
    });
    if (!isLiveCabinet) browser.textContent = 'Sign in on the live site';
    back.addEventListener('click', () => reset());
    confirm.addEventListener('click', async () => {
        confirm.disabled = true;
        back.disabled = true;
        const pairing = attempt;
        try {
            const response = await pairingRequest('/pairings/' + pairing.id + '/claim', 'POST', pairing.credential);
            if (!response.ok) throw new Error('Pairing unavailable');
            const { credential } = await response.json();
            clearTokenData();
            localStorage.setItem(CABINET_SESSION_KEY, credential);
            window.location.reload();
        } catch {
            reset('Could not finish pairing. Start again.');
        } finally {
            confirm.disabled = false;
        }
    });

    async function disconnect() {
        if (disconnecting) return;
        disconnecting = true;
        forgetSession.disabled = true;
        const credential = localStorage.getItem(CABINET_SESSION_KEY);
        try {
            if (credential && pairingOrigin) {
                const response = await pairingRequest('/session', 'DELETE', credential);
                if (!response.ok) throw new Error('Could not disconnect');
            }
            localStorage.removeItem(CABINET_SESSION_KEY);
            clearTokenData();
            localStorage.removeItem('spotify_playback_mode');
            setSelectedDeviceId(null);
            window.location.reload();
        } catch {
            const message = document.getElementById('connectMessage');
            message.textContent = 'Could not sign out. Try again.';
            message.style.display = 'block';
            if (cabinet.hasAttribute('data-sign-in')) status.textContent = message.textContent;
            disconnecting = false;
            forgetSession.disabled = false;
        }
    }
    cabinet.addEventListener('spotify-sign-out', disconnect);
    forgetSession.addEventListener('click', disconnect);
    retrySession.addEventListener('click', () => window.location.reload());
    cabinet.addEventListener('spotify-sign-in', () => reset());

    reset();
    spotifyAuthReady.then(ready => {
        if (!ready) showSpotifySignIn();
    });
})();
