import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';

import { followLookX, MAX_LOOK_AHEAD } from '../../src/main/camera_framing';

const ASPECTS = { ultrawide: 21 / 9, desktop: 16 / 9, tablet: 4 / 3, phonePortrait: 390 / 844 };
/** Camera x minus ship x: level start, cruise lag, and the full speed look-ahead. */
const LEADS = [0, 6, 13, 15, 20];

for (const [name, aspect] of Object.entries(ASPECTS)) {
    test(`follow camera keeps the ship on screen (${name})`, () => {
        for (const lead of LEADS) {
            for (const [distance, shipY] of [[15, 5], [19, -4], [22, 20]]) {
                const ship = new THREE.Vector3(500, shipY, 0);
                const camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 200);
                camera.position.set(ship.x + lead, Math.max(shipY + 2, 3), distance);
                camera.lookAt(followLookX(camera.position.x, distance, ship.x, camera.fov, aspect), shipY, 0);
                camera.updateMatrixWorld();

                const screen = ship.clone().project(camera);
                const where = `lead ${lead}, distance ${distance}: ndc ${screen.x.toFixed(2)}, ${screen.y.toFixed(2)}`;
                assert.ok(screen.x > -0.7 && screen.x < 0.7, where);
                assert.ok(Math.abs(screen.y) < 0.7, where);
            }
        }
    });
}

test('follow camera keeps aiming forward while it catches up with a teleported ship', () => {
    for (const aspect of Object.values(ASPECTS)) {
        for (const gap of [25, 100, 1000, 15000]) {
            const lookX = followLookX(0, 15, gap, 50, aspect);
            assert.ok(lookX > 0 && lookX <= gap + MAX_LOOK_AHEAD, `gap ${gap}, aspect ${aspect}: look x ${lookX}`);
        }
    }
});
