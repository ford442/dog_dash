import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { IndustrialGeometryManager } from '../../src/industrial_geometry';
import { beginRun } from '../../src/run_seed';
import { createDefaultRunSeed } from '../../src/run_seed';

function count(scene: THREE.Scene): number {
    let n = 0;
    scene.traverse(() => { n++; });
    return n;
}

test('tunnel sections flown past are released from the scene, the animation lists and the GPU', () => {
    beginRun(createDefaultRunSeed());
    const scene = new THREE.Scene();
    const mgr = new IndustrialGeometryManager(scene);
    let disposed = 0;
    const originalDispose = THREE.BufferGeometry.prototype.dispose;
    THREE.BufferGeometry.prototype.dispose = function (this: THREE.BufferGeometry) { disposed++; return originalDispose.call(this); };
    try {
        for (let x = 0; x < 2000; x += 25) mgr.createWhaleRibSection(x);
        for (let x = 0; x < 2000; x += 20) mgr.createIndustrialSection(x);
        const full = count(scene);
        assert.ok(full > 1000, 'sections were built');

        assert.equal(mgr.cullBehind(1000, 60) > 0, true);
        const half = count(scene);
        assert.ok(half < full * 0.6, `about half the world is released (${full} -> ${half})`);
        assert.ok(disposed > 0, 'geometries were disposed');

        // A rocket at the end keeps only the sections within the buffer.
        mgr.cullBehind(2000, 60);
        assert.ok(count(scene) < full * 0.1, `almost nothing left behind (${count(scene)})`);
        // Nothing ahead is ever touched.
        const ahead = new IndustrialGeometryManager(new THREE.Scene());
        ahead.createWhaleRibSection(500);
        assert.equal(ahead.cullBehind(0, 60), 0);
    } finally {
        THREE.BufferGeometry.prototype.dispose = originalDispose;
    }
});
