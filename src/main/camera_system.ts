import { CONFIG } from '../game_config';
import { game } from '../game_runtime';
import { followLookX } from './camera_framing';

// =============================================================================
// CAMERA FOLLOW - Dynamic with screen shake and movement response
// =============================================================================
export function updateCamera(delta?: number) {
    const { camera, player } = game;
    // Don't update if player hasn't loaded yet
    if (!player) return;
    
    const d = delta || 0.016;
    
    // Dynamic camera positioning based on player movement
    const speedFactor = Math.abs(game.playerState.currentSpeedY) / CONFIG.player.maxSpeedY;
    const lookAheadX = 15 + speedFactor * 5; // Look further ahead when moving fast
    const lookAheadY = game.playerState.currentSpeedY * 0.3; // Lead vertical movement
    
    const targetX = player.position.x + lookAheadX;
    const targetY = Math.max(player.position.y + 2 + lookAheadY, CONFIG.cameraHeight);
    
    const isFallingFast = game.playerState.currentSpeedY < -5;
    const isBoosting = game.boostSystem.isBoosting();
    let targetDistance = CONFIG.cameraDistance;
    if (isFallingFast) targetDistance += 3;
    if (isBoosting) targetDistance += 4;

    // Smooth follow with different speeds for X, Y, and Z
    camera.position.x += (targetX - camera.position.x) * 0.06;
    camera.position.y += (targetY - camera.position.y) * 0.04;
    camera.position.z += (targetDistance - camera.position.z) * 0.03;

    // Subtle camera roll during barrel roll for extra immersion
    const isRolling = game.rollSystem.isRolling();
    if (isRolling) {
        const rollAngle = game.rollSystem.getRollAngle();
        camera.rotation.z += ((-rollAngle * 0.15) - camera.rotation.z) * 0.2;
    } else {
        camera.rotation.z += (0 - camera.rotation.z) * 0.05;
    }

    // Screen shake is applied around the draw call only (JuiceManager
    // applyShakeToCamera) so this sim-owned position stays deterministic.

    // Look ahead with slight tilt based on vertical speed
    const tiltAmount = -game.playerState.currentSpeedY * 0.02;
    camera.lookAt(
        followLookX(camera.position.x, camera.position.z, player.position.x, camera.fov, camera.aspect),
        player.position.y + tiltAmount,
        0
    );
}
