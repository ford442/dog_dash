import * as THREE from 'three';
import { ParticleSystem } from '../particles';
import type { AudioPort } from '../ports';
import { CollectibleOrb } from './orb';
import { OrbType } from './types';
import { CollisionLayer, type SpatialIndex } from '../spatial_index';
import { gameplayRandom } from '../run_seed';

/** Manages all collectible orbs in the game */
export class OrbManager {
    private scene: THREE.Scene;
    private particleSystem: ParticleSystem;
    private readonly audio: AudioPort;
    private orbs: CollectibleOrb[] = [];
    private orbCount: number = 0;
    private powerUpThreshold: number = 5;

    // Score callback
    onScore?: (points: number) => void;
    onHealthRestore?: (amount: number) => void;
    onPowerUpReady?: () => void;

    constructor(scene: THREE.Scene, particleSystem: ParticleSystem, audio: AudioPort, powerUpThreshold: number = 5) {
        this.scene = scene;
        this.particleSystem = particleSystem;
        this.audio = audio;
        this.powerUpThreshold = powerUpThreshold;
    }

    /** Spawn a new orb at the given position */
    spawnOrb(x: number, y: number, type: OrbType, z: number = 0): CollectibleOrb {
        const orb = new CollectibleOrb(this.scene, x, y, z, type);
        this.orbs.push(orb);
        return orb;
    }

    /** Spawn a StarOrb with random pastel color */
    spawnStarOrb(x: number, y: number, z: number = 0): CollectibleOrb {
        return this.spawnOrb(x, y, OrbType.STAR, z);
    }

    /** Spawn a MagicBone (rare) */
    spawnMagicBone(x: number, y: number, z: number = 0): CollectibleOrb {
        return this.spawnOrb(x, y, OrbType.MAGIC_BONE, z);
    }

    /** Spawn a HeartOrb */
    spawnHeartOrb(x: number, y: number, z: number = 0): CollectibleOrb {
        return this.spawnOrb(x, y, OrbType.HEART, z);
    }

    /** Spawn a random orb type */
    spawnRandomOrb(x: number, y: number, z: number = 0): CollectibleOrb {
        const rand = gameplayRandom('pickups');
        let type: OrbType;

        if (rand < 0.05) {
            // 5% chance for Magic Bone
            type = OrbType.MAGIC_BONE;
        } else if (rand < 0.15) {
            // 10% chance for Heart
            type = OrbType.HEART;
        } else {
            // 85% chance for Star
            type = OrbType.STAR;
        }

        return this.spawnOrb(x, y, type, z);
    }

    /** Update all orbs - call every frame */
    update(dt: number, time: number): void {
        for (const orb of this.orbs) {
            if (!orb.collected) {
                orb.update(dt, time);
            }
        }
    }

    /** Register uncollected orbs in the shared spatial hash. */
    collectSpatial(index: SpatialIndex): void {
        for (let i = 0; i < this.orbs.length; i++) {
            const orb = this.orbs[i];
            if (orb.collected) continue;
            const p = orb.mesh.position;
            index.add(p.x, p.y, p.z, 0.35, CollisionLayer.Collectible, i, 'collectible', orb);
        }
    }

    /** Check for collection by player */
    checkCollection(
        playerPosition: THREE.Vector3,
        collectionRadius: number = 2.0,
        spatial?: SpatialIndex | null
    ): {
        collected: boolean;
        points: number;
        type?: OrbType;
        healthRestore?: number;
        powerUpReady?: boolean;
    } {
        let totalPoints = 0;
        let collectedType: OrbType | undefined;
        let healthRestored = 0;
        let anyCollected = false;
        const index = spatial;
        if (index) {
            const hits = index.query(
                playerPosition.x,
                playerPosition.y,
                playerPosition.z,
                collectionRadius,
                CollisionLayer.Collectible
            );
            for (const hit of hits) {
                if (hit.kind !== 'collectible') continue;
                const orb = this.orbs[hit.index];
                if (!orb || orb.collected) continue;
                const result = orb.collect(this.particleSystem, this.audio);
                totalPoints += result.points;
                collectedType = result.type;
                anyCollected = true;
                if (result.healthRestore) healthRestored += result.healthRestore;
                this.orbCount++;
                if (this.onScore) this.onScore(result.points);
                if (result.healthRestore && this.onHealthRestore) {
                    this.onHealthRestore(result.healthRestore);
                }
                break;
            }
        } else {
            for (const orb of this.orbs) {
                if (!orb.collected && orb.checkCollision(playerPosition, collectionRadius)) {
                    const result = orb.collect(this.particleSystem, this.audio);

                    totalPoints += result.points;
                    collectedType = result.type;
                    anyCollected = true;

                    if (result.healthRestore) {
                        healthRestored += result.healthRestore;
                    }

                    this.orbCount++;

                    if (this.onScore) {
                        this.onScore(result.points);
                    }

                    if (result.healthRestore && this.onHealthRestore) {
                        this.onHealthRestore(result.healthRestore);
                    }

                    break;
                }
            }
        }

        // Check if power-up is ready
        const powerUpReady = this.orbCount >= this.powerUpThreshold;
        if (powerUpReady && this.onPowerUpReady) {
            this.onPowerUpReady();
            // Reset count after triggering
            this.orbCount = 0;
        }

        return {
            collected: anyCollected,
            points: totalPoints,
            type: collectedType,
            healthRestore: healthRestored > 0 ? healthRestored : undefined,
            powerUpReady
        };
    }

    /** Get current orb count toward power-up */
    getOrbCount(): number {
        return this.orbCount;
    }

    /** Get progress toward next power-up (0-1) */
    getPowerUpProgress(): number {
        return this.orbCount / this.powerUpThreshold;
    }

    /** Spend accumulated orb charge (e.g. Bark Blast fuel). Returns true if spent. */
    spendOrbCharge(): boolean {
        if (this.orbCount < 4) return false;
        this.orbCount = 0;
        return true;
    }

    /** Set the power-up threshold */
    setPowerUpThreshold(threshold: number): void {
        this.powerUpThreshold = threshold;
    }

    /**
     * Brighten nearby uncollected orbs (Stellar Seal Pup clap cheer).
     * Returns how many orbs were boosted.
     */
    boostGlowNearby(center: THREE.Vector3, radius: number, multiplier: number, durationSeconds: number, time: number, spatial?: SpatialIndex | null): number {
        let count = 0;
        if (spatial) {
            const hits = spatial.query(center.x, center.y, center.z, radius, CollisionLayer.Collectible);
            for (const hit of hits) {
                if (hit.kind !== 'collectible') continue;
                const orb = this.orbs[hit.index];
                if (!orb || orb.collected) continue;
                orb.applyGlowBoost(multiplier, durationSeconds, time);
                count++;
            }
            return count;
        }
        for (const orb of this.orbs) {
            if (orb.collected) continue;
            if (orb.mesh.position.distanceTo(center) < radius) {
                orb.applyGlowBoost(multiplier, durationSeconds, time);
                count++;
            }
        }
        return count;
    }

    /** Reset orb count (e.g., after power-up activation) */
    resetOrbCount(): void {
        this.orbCount = 0;
    }

    /** Remove all orbs and clean up */
    reset(): void {
        for (const orb of this.orbs) {
            orb.destroy(this.scene);
        }
        this.orbs = [];
        this.orbCount = 0;
    }

    /**
     * Drop orbs that can no longer matter: already collected (hidden, kept only "to clean up
     * later") or left behind the rocket. Orbs spawn about once a second for the whole run and
     * each carries a point light and several meshes, so without this they grow without bound
     * (measured: 686 stale orbs by the end of the journey) and every one is still iterated and
     * hashed each sim step.
     *
     * Call it right before `collectSpatial`: hit indices are positions in `orbs`, so the array
     * must not change between the spatial fill and the collection query of the same step.
     */
    cullStale(playerX: number, buffer: number = 40): number {
        let removed = 0;
        for (let i = this.orbs.length - 1; i >= 0; i--) {
            const orb = this.orbs[i];
            if (orb.collected || orb.mesh.position.x < playerX - buffer) {
                orb.destroy(this.scene);
                this.orbs.splice(i, 1);
                removed++;
            }
        }
        return removed;
    }

    /** Clean up collected orbs that are far behind player */
    cleanupOrbsBehind(playerX: number, buffer: number = 20): void {
        for (let i = this.orbs.length - 1; i >= 0; i--) {
            const orb = this.orbs[i];
            if (orb.mesh.position.x < playerX - buffer) {
                orb.destroy(this.scene);
                this.orbs.splice(i, 1);
            }
        }
    }

    /**
     * Remove orbs parked above a Y threshold. Used to tear down the Dream
     * Portal bonus-room fountain without touching main-run orbs.
     */
    cleanupOrbsAboveY(y: number): void {
        for (let i = this.orbs.length - 1; i >= 0; i--) {
            const orb = this.orbs[i];
            if (orb.mesh.position.y > y) {
                orb.destroy(this.scene);
                this.orbs.splice(i, 1);
            }
        }
    }

    /** Get all active orb positions (for debugging or AI) */
    getOrbPositions(): { position: THREE.Vector3; type: OrbType }[] {
        return this.orbs
            .filter(orb => !orb.collected)
            .map(orb => ({
                position: orb.getPosition(),
                type: orb.type
            }));
    }

    /** Get count of active orbs */
    getActiveOrbCount(): number {
        return this.orbs.filter(orb => !orb.collected).length;
    }

    /** Get orb by internal index (spatial-hash slot). */
    getOrbAt(index: number): CollectibleOrb | undefined {
        return this.orbs[index];
    }

    /** Get all active (uncollected) orbs */
    getActiveOrbs(): CollectibleOrb[] {
        return this.orbs.filter(orb => !orb.collected);
    }
}
