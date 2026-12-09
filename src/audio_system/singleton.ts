import { AudioSystem } from './AudioSystem';
import { dismissNotice, showNotice } from '../status_notice';

// Singleton instance
let audioSystem: AudioSystem | null = null;

export function getAudioSystem(): AudioSystem {
    if (!audioSystem) {
        audioSystem = new AudioSystem();
    }
    return audioSystem;
}

/** Gestures that count as user activation for an AudioContext. */
const ACTIVATION_EVENTS = ['pointerdown', 'click', 'keydown', 'touchend'] as const;
/** How long a context may stay suspended after a gesture before the player is told. */
export const AUDIO_BLOCKED_GRACE_MS = 1500;

/**
 * Starts audio on the first gesture and keeps listening until the context is
 * actually running. The old handler detached itself after the first click even
 * when `resume()` had not succeeded, leaving the whole session silent with no
 * way back. A context that stays blocked raises a notice with an explicit
 * "Enable sound" action (itself a user gesture).
 */
export function initAudioOnInteraction() {
    let started = false;
    let attached = true;

    const detach = () => {
        if (!attached) return;
        attached = false;
        for (const type of ACTIVATION_EVENTS) document.removeEventListener(type, handler, true);
    };

    const handler = async () => {
        const audio = getAudioSystem();
        const running = await audio.resume();
        if (!started) {
            started = true;
            audio.startEngine();
            audio.startDrone(0.3);
            audio.startBackgroundMusic(); // Start new layered music system
        }
        if (running) {
            dismissNotice('audio-blocked');
            detach();
            return;
        }
        // Give the context a moment to settle before telling the player.
        setTimeout(() => {
            if (audio.getContextState() === 'running') {
                dismissNotice('audio-blocked');
                detach();
                return;
            }
            showNotice({
                id: 'audio-blocked',
                kind: 'warning',
                title: 'Sound is blocked by your browser',
                message: audio.getContextState() === 'unsupported'
                    ? 'This browser has no Web Audio support, so the game will be silent.'
                    : 'Tap Enable sound (or press any key) to turn it on. The game is otherwise unaffected.',
                actions: audio.getContextState() === 'unsupported'
                    ? []
                    : [{ label: 'Enable sound', onClick: () => { void handler(); } }],
                dismissible: true
            });
        }, AUDIO_BLOCKED_GRACE_MS);
    };

    for (const type of ACTIVATION_EVENTS) document.addEventListener(type, handler, true);
}
