import * as THREE from 'three';
import { PIXEL_RATIO_PRESETS } from './pixel_ratio';

// --- Configuration ---
export const CONFIG = {
    // Visual style (dark, atmospheric like Inside/Little Nightmares)
    colors: {
        background: 0x1a1a2e,
        ground: 0x2d2d44,
        platform: 0x3d3d5c,
        player: 0xe94560,    // Dog - warm red/orange
        accent: 0x0f3460
    },
    // Camera
    cameraDistance: 15,
    cameraHeight: 3,
    // Player physics - Gravity + Momentum flight model
    player: {
        maxSpeedY: 18,        // Maximum climbing speed
        maxDescentSpeed: 22,  // Allow faster falling than climbing
        acceleration: 40,     // Thrust power
        deceleration: 15,     // Air resistance when gliding
        gravity: 8,           // Natural downward pull
        responsiveness: 12,   // Smoothing factor for movement
    },
    // World
    groundLevel: -50, // effectively no ground collision near 0
    /** Named render-scale presets (`quality` 1.0, `default` 0.75, `battery` 0.5). */
    pixelRatio: PIXEL_RATIO_PRESETS
};

// Player state - Smooth direct control system
export const playerState = {
    velocity: new THREE.Vector3(0, 0, 0),
    targetY: 5,          // Target Y position for smooth following
    currentSpeedY: 0,    // Current vertical speed for momentum feel
    isGrounded: false,
    facingRight: true,
    isRunning: false,
    autoScrollSpeed: 8, // Constant forward movement
    inSafeHarbor: false, // Protected by geode EM field
    health: 3, // Ship can survive 3 collisions
    maxHealth: 3,
    invincible: false, // Invincibility frames after hit
    distanceToMoon: 500, // Distance to reach the moon
    hasWon: false, // Track if player has won
    level: 1, // Current level
    bossActive: false, // Boss fight in progress
    cores: 0, // Cores collected this run
    slingCombo: 0,
    slingAssistTimer: 0,
    vineTetherActive: false,
    vineBleedTimer: 0,
    vineBleedDps: 0,
    penguinSlideAssistTimer: 0,
    gravLensBoostTimer: 0,
    gravLensBoostMultiplier: 1,
    // Artifact hacking (Derelict Buoy extraction): shields drop, thruster to 30%.
    hackExtractionTimer: 0,
    hackThrusterEfficiency: 1,
    /**
     * Vertical origin the player's soft flight bounds are measured against.
     * 0 during the main run; raised to DREAM_ROOM_Y while a Dream Portal bonus
     * room is open (see `dream_portal.ts`).
     */
    worldOriginY: 0,
    /** 0–100 ship energy; Vacuum Kelp drains this instead of hearts. */
    energy: 100,
    maxEnergy: 100,
    kelpContactSeconds: 0,
    kelpSpeedMul: 1,
    cryoStacks: 0,
    cryoTimer: 0,
    /** Solar-wind ride buff (solar_wind.ts): peak multiplier + seconds left. */
    sailRideMul: 1,
    sailRideTimer: 0,
    /** Scroll multiplier from the sail ride this step (1 = none). */
    sailSpeedMul: 1
};

/**
 * Vertical offset of the Dream Portal bonus pocket (see `dream_portal.ts`).
 * Lives here so the eager loop can reason about the pocket without pulling the
 * deferred portal chunk into the entry bundle.
 */
export const DREAM_ROOM_Y = 4000;

export let isGamePaused = false;
export let gameStarted = false;

export function setGameStarted(value: boolean): void {
    gameStarted = value;
}

export function setIsGamePaused(value: boolean): void {
    isGamePaused = value;
}

// --- Error Handling ---
export function showError(title: string, message: string) {
    // One fatal screen at a time: a second fault replaces the first.
    document.getElementById('startup-error')?.remove();

    const errorDiv = document.createElement('div');
    errorDiv.id = 'startup-error';
    errorDiv.setAttribute('role', 'alertdialog');
    errorDiv.setAttribute('aria-modal', 'true');
    errorDiv.setAttribute('aria-label', title);
    errorDiv.style.position = 'fixed';
    errorDiv.style.inset = '0';
    errorDiv.style.backgroundColor = 'rgba(50, 0, 0, 0.92)';
    errorDiv.style.color = 'white';
    errorDiv.style.display = 'flex';
    errorDiv.style.flexDirection = 'column';
    errorDiv.style.justifyContent = 'center';
    errorDiv.style.alignItems = 'center';
    errorDiv.style.zIndex = '10000'; // Very high z-index to be on top of instructions
    errorDiv.style.padding = '20px';
    errorDiv.style.textAlign = 'center';
    errorDiv.style.overflow = 'auto';

    const h1 = document.createElement('h1');
    h1.textContent = title;
    h1.style.color = '#ff4444';
    h1.style.marginBottom = '20px';
    errorDiv.appendChild(h1);

    const p = document.createElement('p');
    p.textContent = message;
    p.style.fontSize = '18px';
    p.style.maxWidth = '600px';
    p.style.overflowWrap = 'anywhere';
    errorDiv.appendChild(p);

    // A startup fault has no in-page retry: reloading is the only honest one
    // (one GPU adapter/device per page load). Saved progress is untouched.
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Reload';
    reload.style.cssText = 'margin-top: 24px; min-height: 44px; min-width: 120px; padding: 0 22px; '
        + 'border: none; border-radius: 8px; background: #e94560; color: #fff; font-size: 16px; font-weight: 600; cursor: pointer;';
    reload.addEventListener('click', () => window.location.reload());
    errorDiv.appendChild(reload);

    document.body.appendChild(errorDiv);
    console.error(`ERROR: ${title} - ${message}`);
}

