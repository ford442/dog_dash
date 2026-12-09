import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { OrbManager } from '../../src/collectibles/manager';
import { OrbType } from '../../src/collectibles/types';

function manager() {
    const scene = new THREE.Scene();
    const audio = { play() {} } as never;
    const particles = { emit() {} } as never;
    return { scene, orbs: new OrbManager(scene, particles, audio) };
}

test('cullStale removes orbs left behind the rocket and keeps the ones ahead', () => {
    const { scene, orbs } = manager();
    orbs.spawnOrb(10, 0, OrbType.STAR);
    orbs.spawnOrb(95, 0, OrbType.STAR);
    orbs.spawnOrb(140, 0, OrbType.HEART);
    const before = scene.children.length;
    const removed = orbs.cullStale(100, 40);   // x < 60 is stale
    assert.equal(removed, 1);
    assert.equal(scene.children.length, before - 1);
});

test('cullStale drops collected orbs even when they are still in front', () => {
    const { scene, orbs } = manager();
    const near = orbs.spawnOrb(100, 0, OrbType.STAR);
    orbs.spawnOrb(120, 0, OrbType.STAR);
    near.collect({ emit() {} } as never, { play() {} } as never);
    assert.equal(orbs.cullStale(100, 40), 1);
    assert.equal(scene.children.some((c) => c === near.mesh), false);
});

test('a long run does not accumulate orbs: spawn ahead, fly past, count stays bounded', () => {
    const { scene, orbs } = manager();
    let peak = 0;
    for (let x = 0; x < 5000; x += 2) {
        orbs.spawnOrb(x + 50, 0, OrbType.STAR);
        orbs.cullStale(x);
        peak = Math.max(peak, scene.children.length);
    }
    assert.ok(peak < 60, `live orbs stayed bounded (peak ${peak})`);
});
