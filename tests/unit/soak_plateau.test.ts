import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { analyzePlateau, type PlateauOptions } from '../soak/plateau.ts';

const heap: PlateauOptions = { tolerance: { absolute: 8, relative: 0.05 }, maxMonotonicRunCycles: 2, risePerCycle: 2 };

test('a flat run passes, and noise inside the warm-up band is fine', () => {
    const r = analyzePlateau([[100, 110, 105, 112, 108, 111], [104, 112, 109, 113, 107, 110], [106, 111, 108, 112, 109, 111]], heap);
    assert.equal(r.ok, true, r.violations.join('\n'));
    assert.deepEqual(r.band, { min: 100, max: 112 });
});

test('steady growth across cycles is caught even though each step is small', () => {
    const r = analyzePlateau([[100, 110, 105, 112, 108, 111], [106, 113, 112, 116, 114, 118], [116, 121, 120, 124, 122, 126]], heap);
    assert.equal(r.ok, false);
    assert.match(r.violations.join('\n'), /rose by more than 2 for 2 cycles in a row/);
});

test('a one-off jump beyond the band fails with the cycle named', () => {
    const r = analyzePlateau([[100, 110], [100, 160], [101, 111]], heap);
    assert.equal(r.ok, false);
    assert.match(r.violations[0]!, /cycle 2: peak 160\.00 exceeds/);
});

test('counts use a relative tolerance and must come back down', () => {
    const counts: PlateauOptions = { tolerance: { absolute: 5, relative: 0.1 }, maxMonotonicRunCycles: 2, risePerCycle: 1 };
    assert.equal(analyzePlateau([[400, 420, 410], [405, 425, 412], [400, 421, 410]], counts).ok, true);
    assert.equal(analyzePlateau([[400, 420, 410], [450, 470, 480], [560, 580, 600]], counts).ok, false);
});

test('needs a warm-up cycle and one more', () => {
    assert.throws(() => analyzePlateau([[1, 2, 3]], heap), /warm-up cycle/);
    assert.throws(() => analyzePlateau([[1], []], heap), /warm-up cycle/);
});

test('a relative noise floor ignores seed-to-seed jitter but still catches a steady climb', () => {
    const opts = { tolerance: { absolute: 8, relative: 0.1 }, maxMonotonicRunCycles: 2, risePerCycle: 3, risePerCycleRelative: 0.02 };
    // 1787 -> 1866 (+4.4%) -> 1874 (+0.4%): one real step then jitter, not a trend.
    assert.equal(analyzePlateau([[2674], [2633], [2610]].map((c, i) => [c[0]!, [1787, 1866, 1874][i]!]), opts).ok, true);
    // +3% every cycle is a trend.
    const climbing = analyzePlateau([[1000, 1000], [1000, 1030], [1000, 1061], [1000, 1093]], opts);
    assert.equal(climbing.ok, false);
    assert.match(climbing.violations.join(), /2%, the noise floor/);
});
