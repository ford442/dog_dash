/**
 * Horizontal aim for the follow camera.
 *
 * The follow camera sits well ahead of the ship, so a fixed look-ahead point
 * leaves the ship outside the view. This turns the aim back just far enough to
 * hold the ship at SHIP_SCREEN_X on any aspect ratio. Aim only: the camera
 * position stays sim-owned (spawning and cleanup key off `camera.position.x`).
 */

/** Furthest left the ship may sit, in normalized device x (-1 is the screen edge). */
export const SHIP_SCREEN_X = -0.55;

/** Preferred look-ahead past the ship, used whenever the ship stays in frame. */
export const MAX_LOOK_AHEAD = 20;

export function followLookX(
    cameraX: number,
    cameraZ: number,
    playerX: number,
    verticalFovDeg: number,
    aspect: number,
): number {
    const tanHalfHFov = Math.tan((verticalFovDeg * Math.PI) / 360) * aspect;
    const shipAngle = Math.atan2(playerX - cameraX, cameraZ);
    const aimAngle = shipAngle - Math.atan(SHIP_SCREEN_X * tanHalfHFov);
    // Compare angles, not x positions: with the ship far ahead (a chapter start
    // teleports it) aimAngle passes 90 degrees and its tangent changes sign.
    const lookAheadAngle = Math.atan2(playerX + MAX_LOOK_AHEAD - cameraX, cameraZ);
    return aimAngle < lookAheadAngle ? cameraX + cameraZ * Math.tan(aimAngle) : playerX + MAX_LOOK_AHEAD;
}
