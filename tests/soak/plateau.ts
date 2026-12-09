/**
 * Plateau analysis for soak runs.
 *
 * A soak flies the same journey several times and samples a metric (heap, live
 * GPU geometries, scene objects, ...) at the end of every chapter. The first
 * cycle is the warm-up: its range is the band a healthy run lives in. Later
 * cycles must stay inside that band, and must not climb cycle after cycle.
 * The band comes from the data, not from a hard-coded number, because the old
 * ±80 MB figure was a legacy WebGL spot-check and says nothing about WebGPU.
 */

export interface PlateauOptions {
    /** Allowed excess over the warm-up maximum: max(absolute, relative * warmupMax). */
    tolerance: { absolute: number; relative: number };
    /** Fail when the end-of-cycle value rises by more than `risePerCycle` this many cycles in a row. */
    maxMonotonicRunCycles: number;
    /** Smallest per-cycle rise that counts toward a monotonic run. */
    risePerCycle: number;
    /**
     * Also ignore rises under this fraction of the previous end-of-cycle value. Cycles use different
     * seeds, so their end states differ by content alone (a few percent for scene counts); the
     * absolute `risePerCycle` is too tight for counts in the thousands.
     */
    risePerCycleRelative?: number;
}

export interface CycleStats {
    cycle: number;
    min: number;
    max: number;
    end: number;
}

export interface PlateauResult {
    ok: boolean;
    /** Warm-up cycle range. */
    band: { min: number; max: number };
    limit: number;
    cycles: CycleStats[];
    violations: string[];
}

/** `series[c][i]` = metric at the end of chapter i in cycle c. Cycle 0 is the warm-up. */
export function analyzePlateau(series: number[][], options: PlateauOptions): PlateauResult {
    if (series.length < 2 || series.some((s) => s.length === 0)) {
        throw new Error('plateau analysis needs a warm-up cycle and at least one more, each with samples');
    }
    const cycles: CycleStats[] = series.map((values, cycle) => ({
        cycle: cycle + 1,
        min: Math.min(...values),
        max: Math.max(...values),
        end: values[values.length - 1]!,
    }));
    const band = { min: cycles[0]!.min, max: cycles[0]!.max };
    const limit = band.max + Math.max(options.tolerance.absolute, options.tolerance.relative * band.max);
    const violations: string[] = [];

    for (const c of cycles.slice(1)) {
        if (c.max > limit) {
            violations.push(`cycle ${c.cycle}: peak ${c.max.toFixed(2)} exceeds the warm-up band ${band.max.toFixed(2)} (+tolerance = ${limit.toFixed(2)})`);
        }
    }

    // Sustained monotonic growth across cycles, even when each rise is under the band tolerance.
    let run = 0;
    for (let i = 1; i < cycles.length; i++) {
        const prev = cycles[i - 1]!.end;
        const floor = Math.max(options.risePerCycle, (options.risePerCycleRelative ?? 0) * prev);
        run = cycles[i]!.end - prev > floor ? run + 1 : 0;
        if (run >= options.maxMonotonicRunCycles) {
            violations.push(`end-of-cycle value rose by more than ${options.risePerCycle}${options.risePerCycleRelative ? ` (or ${(options.risePerCycleRelative * 100).toFixed(0)}%, the noise floor)` : ''} for ${run} cycles in a row (cycle ${i + 1})`);
            break;
        }
    }
    return { ok: violations.length === 0, band, limit, cycles, violations };
}
