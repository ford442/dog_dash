import { ShakeType } from '../juice_effects';
import * as THREE from 'three';
import type { CloudSystem } from '../clouds';
import { AtmosphereSystem } from '../sky';
import type { LevelConfig } from '../level_config';
import { getJourneyLayout } from '../journey_layout';
import type { IndustrialGeometryManager } from '../industrial_geometry';
import { getLevelSpan } from '../depth_layers';
import { playerState } from '../game_config';
import { moonPlants } from '../visuals';
import { disposeObject } from '../utils';
import type { GhostDebrisSystem } from '../ghost_debris';
import type { VoidJellyfishSystem } from '../void_jellyfish';
import { DebugSystem } from '../debug_system';
import type { FriendsManager } from '../space_friends';
import type { ButterflySwarmSystem } from '../butterfly_swarm';
import type { PinwheelFloraManager } from '../pinwheel_flora';
import type { WindChimeManager } from '../wind_chimes';
import type { SolarSailFernManager } from '../solar_sail_ferns';
import type { CandyBeltManager } from '../candy_obstacles';
import { applyLevelDecorationBudgets, decorationBudget } from '../decoration_budget';
import { getAudioSystem } from '../audio_system';
import { DEPTH_LAYERS } from '../depth_layers';
import {
    DEFAULT_FOG_FAR,
    DEFAULT_FOG_NEAR,
    FOG_FAR_DENSITY_FACTOR,
    FOG_NEAR_DENSITY_FACTOR,
    STREAM_AHEAD_END,
    STREAM_AHEAD_START
} from './constants';
import type { GeologicalSpawners, GeologicalCounts, LevelManagerOptions, LevelEnvironmentPorts } from './types';
import { applyEnvironmentPlugins } from './environment_plugins';
import { maybeStreamFoliage, populateZone } from './foliage_streaming';
import { areLevelSystemsLoaded, ensureLevelSystemsForLevel } from '../level_systems_loader';
import { reportAsyncFault } from '../runtime_faults';

/** Wall-clock pause before a failed chapter-chunk download is retried (network, not gameplay timing). */
const CHAPTER_LOAD_RETRY_MS = 5000;

export class LevelManager {
    currentLevel: number;
    levelObjects: THREE.Object3D[];
    cloudSystem: CloudSystem;
    atmosphereSystem: AtmosphereSystem;
    lastPopulatedEndX: number;
    godRaySystem: LevelEnvironmentPorts['godRaySystem'];
    auroraSystem: LevelEnvironmentPorts['auroraSystem'];
    ghostDebrisSystem: GhostDebrisSystem;
    voidJellyfishSystem: VoidJellyfishSystem;
    debugSystem?: DebugSystem;
    friendsManager?: FriendsManager;
    industrialGeometryManager: IndustrialGeometryManager;
    objectDensityMultiplier: number;
    readonly scene: THREE.Scene;
    readonly camera: THREE.PerspectiveCamera;
    butterflySwarmSystem: LevelEnvironmentPorts['butterflySwarmSystem'];
    pinwheelManager: PinwheelFloraManager;
    windChimeManager: WindChimeManager;
    solarSailFernManager: SolarSailFernManager;
    candyManager: CandyBeltManager;
    readonly getPlayer: () => THREE.Group | null;
    readonly spawners: GeologicalSpawners;
    readonly geologicalCounts: GeologicalCounts;
    private readonly onLevelStart?: (cfg: LevelConfig) => void;
    private readonly onUpdateLevelDisplay?: (levelIndex: number, name: string) => void;
    baseAsteroidDensity = 0;
    /** True once this level's objective has been completed and the "fast lane"
     *  (reduced hazard density, bonus orbs) toward the level exit is active. */
    fastLaneActive = false;
    private fastLaneDensityFactor = 1.0;
    /** Chapter whose async chunk load is in flight from checkProgress (null when none). */
    private pendingLevelStart: number | null = null;

    particleSystem: LevelEnvironmentPorts['particleSystem'];
    juiceManager: LevelEnvironmentPorts['juiceManager'];
    lightningBoltSystem: LevelEnvironmentPorts['lightningBoltSystem'];
    crystalChimeManager: LevelEnvironmentPorts['crystalChimeManager'];
    nebulaSystem: LevelEnvironmentPorts['nebulaSystem'];
    asteroidFieldSystem: LevelEnvironmentPorts['asteroidFieldSystem'];
    waterfallSystem: LevelEnvironmentPorts['waterfallSystem'];
    industrialSystem: LevelEnvironmentPorts['industrialSystem'];
    biologicalSystem: LevelEnvironmentPorts['biologicalSystem'];
    meteorShowerSystem: LevelEnvironmentPorts['meteorShowerSystem'];
    cosmicDustSystem: LevelEnvironmentPorts['cosmicDustSystem'];
    planetaryHorizonSystem: LevelEnvironmentPorts['planetaryHorizonSystem'];
    moonPalaceSystem: LevelEnvironmentPorts['moonPalaceSystem'];
    blackHoleSystem: LevelEnvironmentPorts['blackHoleSystem'];
    galacticCoreSystem: LevelEnvironmentPorts['galacticCoreSystem'];
    reEntrySystem: LevelEnvironmentPorts['reEntrySystem'];
    chromaShiftSystem: LevelEnvironmentPorts['chromaShiftSystem'];
    stormGeodeSystem: LevelEnvironmentPorts['stormGeodeSystem'];
    pastelNebulaSystem: LevelEnvironmentPorts['pastelNebulaSystem'];
    wishLanternSystem: LevelEnvironmentPorts['wishLanternSystem'];
    spacePetsSwarmSystem: LevelEnvironmentPorts['spacePetsSwarmSystem'];
    weatherSystem: LevelEnvironmentPorts['weatherSystem'];
    dancingJellyMossSystem: LevelEnvironmentPorts['dancingJellyMossSystem'];
    dynamicStarfieldSystem: LevelEnvironmentPorts['dynamicStarfieldSystem'];
    dayNightCycleSystem: LevelEnvironmentPorts['dayNightCycleSystem'];
    cloudCastlesSystem: LevelEnvironmentPorts['cloudCastlesSystem'];
    grappleIslesSystem: LevelEnvironmentPorts['grappleIslesSystem'];
    readonly bouncePadsSystem: LevelEnvironmentPorts['bouncePadsSystem'];
    readonly aerialGuardPatrolSystem: LevelEnvironmentPorts['aerialGuardPatrolSystem'];
    readonly airTokensSystem: LevelEnvironmentPorts['airTokensSystem'];
    readonly shootingStarsSystem?: LevelEnvironmentPorts['shootingStarsSystem'];
    spaceGardenSystem: LevelEnvironmentPorts['spaceGardenSystem'];
    candyFieldSystem: LevelEnvironmentPorts['candyFieldSystem'];
    windCurrentsSystem: LevelEnvironmentPorts['windCurrentsSystem'];
    timeShiftZonesSystem: LevelEnvironmentPorts['timeShiftZonesSystem'];
    singingGeodeSystem: LevelEnvironmentPorts['singingGeodeSystem'];
    flowerConstellationsSystem: LevelEnvironmentPorts['flowerConstellationsSystem'];
    hideAndSeekStarsSystem: LevelEnvironmentPorts['hideAndSeekStarsSystem'];
    comboCorridorSystem: LevelEnvironmentPorts['comboCorridorSystem'];
    skyRailTerminalSystem: LevelEnvironmentPorts['skyRailTerminalSystem'];
    fossilizedSpaceWhalesSystem: LevelEnvironmentPorts['fossilizedSpaceWhalesSystem'];
    hyperspaceTunnelSystem: LevelEnvironmentPorts['hyperspaceTunnelSystem'];
    cosmicCyberGridSystem: LevelEnvironmentPorts['cosmicCyberGridSystem'];
    energyRiftsSystem: LevelEnvironmentPorts['energyRiftsSystem'];
    prismaticCrystalsSystem: LevelEnvironmentPorts['prismaticCrystalsSystem'];
    stardustVortexSystem: LevelEnvironmentPorts['stardustVortexSystem'];
    bioluminescentSporesSystem: LevelEnvironmentPorts['bioluminescentSporesSystem'];
    quantumMirrorsSystem: LevelEnvironmentPorts['quantumMirrorsSystem'];
    celestialClockworksSystem: LevelEnvironmentPorts['celestialClockworksSystem'];
    galacticLeylinesSystem: LevelEnvironmentPorts['galacticLeylinesSystem'];
    chronoTesseractsSystem: LevelEnvironmentPorts['chronoTesseractsSystem'];
    holographicDataStreamsSystem: LevelEnvironmentPorts['holographicDataStreamsSystem'];
    cosmicWebFilamentsSystem: LevelEnvironmentPorts['cosmicWebFilamentsSystem'];
    pulsarLighthouseSystem: LevelEnvironmentPorts['pulsarLighthouseSystem'];
    voidLatticeNetworksSystem: LevelEnvironmentPorts['voidLatticeNetworksSystem'];
    echoingVoidRipplesSystem: LevelEnvironmentPorts['echoingVoidRipplesSystem'];
    astralResonanceRingsSystem: LevelEnvironmentPorts['astralResonanceRingsSystem'];
    radiantHalosSystem: LevelEnvironmentPorts['radiantHalosSystem'];
    quantumFoamBubblesSystem: LevelEnvironmentPorts['quantumFoamBubblesSystem'];
    etherealSupernovaRemnantsSystem: LevelEnvironmentPorts['etherealSupernovaRemnantsSystem'];
    quantumSingularityCoreSystem: LevelEnvironmentPorts['quantumSingularityCoreSystem'];
    dimensionalFracturesSystem: LevelEnvironmentPorts['dimensionalFracturesSystem'];
    cosmicStringHorizonsSystem: LevelEnvironmentPorts['cosmicStringHorizonsSystem'];
    etherealPrismaticRibbonsSystem: LevelEnvironmentPorts['etherealPrismaticRibbonsSystem'];
    magneticPlasmaArcsSystem: LevelEnvironmentPorts['magneticPlasmaArcsSystem'];
    orbitalMegastructuresSystem: LevelEnvironmentPorts['orbitalMegastructuresSystem'];
    ascendantMonolithsSystem: LevelEnvironmentPorts['ascendantMonolithsSystem'];

    readonly GEOLOGICAL_SPAWN_CAPS = {
        cloud: 8,
        voidRootBall: 8,
        vacuumKelp: 6,
        iceNeedle: 6,
        liquidMetal: 6,
        magmaHeart: 6,
        gravityAnchor: 6,
        geode: 4
    } as const;

    constructor(options: LevelManagerOptions) {
        this.scene = options.scene;
        this.camera = options.camera;
        this.pinwheelManager = options.pinwheelManager;
        this.windChimeManager = options.windChimeManager;
        this.solarSailFernManager = options.solarSailFernManager;
        this.candyManager = options.candyManager;
        this.getPlayer = options.getPlayer;
        this.spawners = options.spawners;
        this.geologicalCounts = options.geologicalCounts;
        this.onLevelStart = options.onLevelStart;
        this.onUpdateLevelDisplay = options.onUpdateLevelDisplay;

        this.particleSystem = options.env.particleSystem;
        this.juiceManager = options.env.juiceManager;
        this.lightningBoltSystem = options.env.lightningBoltSystem;
        this.crystalChimeManager = options.env.crystalChimeManager;
        this.nebulaSystem = options.env.nebulaSystem;
        this.asteroidFieldSystem = options.env.asteroidFieldSystem;
        this.waterfallSystem = options.env.waterfallSystem;
        this.industrialSystem = options.env.industrialSystem;
        this.biologicalSystem = options.env.biologicalSystem;
        this.meteorShowerSystem = options.env.meteorShowerSystem;
        this.cosmicDustSystem = options.env.cosmicDustSystem;
        this.planetaryHorizonSystem = options.env.planetaryHorizonSystem;
        this.moonPalaceSystem = options.env.moonPalaceSystem;
        this.blackHoleSystem = options.env.blackHoleSystem;
        this.galacticCoreSystem = options.env.galacticCoreSystem;
        this.reEntrySystem = options.env.reEntrySystem;
        this.chromaShiftSystem = options.env.chromaShiftSystem;
        this.stormGeodeSystem = options.env.stormGeodeSystem;
        this.pastelNebulaSystem = options.env.pastelNebulaSystem;
        this.wishLanternSystem = options.env.wishLanternSystem;
        this.spacePetsSwarmSystem = options.env.spacePetsSwarmSystem;
        this.weatherSystem = options.env.weatherSystem;
        this.dancingJellyMossSystem = options.env.dancingJellyMossSystem;
        this.dynamicStarfieldSystem = options.dynamicStarfieldSystem;
        this.dayNightCycleSystem = options.dayNightCycleSystem;
        this.cloudCastlesSystem = options.cloudCastlesSystem;
        this.grappleIslesSystem = options.grappleIslesSystem;
        this.bouncePadsSystem = options.bouncePadsSystem;
        this.aerialGuardPatrolSystem = options.aerialGuardPatrolSystem;
        this.airTokensSystem = options.airTokensSystem;
        this.shootingStarsSystem = options.shootingStarsSystem;
        this.spaceGardenSystem = options.spaceGardenSystem;
        this.windCurrentsSystem = options.windCurrentsSystem;
        this.timeShiftZonesSystem = options.timeShiftZonesSystem;
        this.candyFieldSystem = options.candyFieldSystem;
        this.singingGeodeSystem = options.env.singingGeodeSystem;
        this.flowerConstellationsSystem = options.env.flowerConstellationsSystem;
        this.hideAndSeekStarsSystem = options.env.hideAndSeekStarsSystem;
        this.comboCorridorSystem = options.env.comboCorridorSystem;
        this.skyRailTerminalSystem = options.env.skyRailTerminalSystem;
        this.fossilizedSpaceWhalesSystem = options.env.fossilizedSpaceWhalesSystem;
        this.hyperspaceTunnelSystem = options.env.hyperspaceTunnelSystem;
        this.cosmicCyberGridSystem = options.env.cosmicCyberGridSystem;
        this.energyRiftsSystem = options.env.energyRiftsSystem;
        this.prismaticCrystalsSystem = options.env.prismaticCrystalsSystem;
        this.stardustVortexSystem = options.env.stardustVortexSystem;
        this.bioluminescentSporesSystem = options.env.bioluminescentSporesSystem;
        this.quantumMirrorsSystem = options.env.quantumMirrorsSystem;
        this.celestialClockworksSystem = options.env.celestialClockworksSystem;
        this.galacticLeylinesSystem = options.env.galacticLeylinesSystem;
        this.chronoTesseractsSystem = options.env.chronoTesseractsSystem;
        this.holographicDataStreamsSystem = options.env.holographicDataStreamsSystem;
        this.cosmicWebFilamentsSystem = options.env.cosmicWebFilamentsSystem;
        this.pulsarLighthouseSystem = options.env.pulsarLighthouseSystem;
        this.voidLatticeNetworksSystem = options.env.voidLatticeNetworksSystem;
        this.echoingVoidRipplesSystem = options.env.echoingVoidRipplesSystem;
        this.astralResonanceRingsSystem = options.env.astralResonanceRingsSystem;
        this.radiantHalosSystem = options.env.radiantHalosSystem;
        this.quantumFoamBubblesSystem = options.env.quantumFoamBubblesSystem;
        this.etherealSupernovaRemnantsSystem = options.env.etherealSupernovaRemnantsSystem;
        this.quantumSingularityCoreSystem = options.env.quantumSingularityCoreSystem;
        this.dimensionalFracturesSystem = options.dimensionalFracturesSystem;
        this.cosmicStringHorizonsSystem = options.env.cosmicStringHorizonsSystem;
        this.etherealPrismaticRibbonsSystem = options.env.etherealPrismaticRibbonsSystem;
        this.magneticPlasmaArcsSystem = options.env.magneticPlasmaArcsSystem;
        this.orbitalMegastructuresSystem = options.env.orbitalMegastructuresSystem;
        this.ascendantMonolithsSystem = options.env.ascendantMonolithsSystem;

        // Stub until ensureGameplayReady loads the real CloudSystem chunk.
        this.cloudSystem = {
            __stub: true,
            layers: [],
            activate: () => undefined,
            deactivate: () => undefined,
            setSkyColors: () => undefined,
            setCamera: () => undefined,
            update: () => undefined,
            triggerLightningAt: () => undefined
        } as unknown as CloudSystem;
        this.atmosphereSystem = new AtmosphereSystem(this.scene);

        this.godRaySystem = options.env.godRaySystem;
        this.auroraSystem = options.env.auroraSystem;
        this.butterflySwarmSystem = options.env.butterflySwarmSystem;
        this.wireLightningBoltStrike();
        this.ghostDebrisSystem = options.ghostDebrisSystem;
        this.voidJellyfishSystem = options.voidJellyfishSystem;
        this.debugSystem = options.debugSystem;
        this.friendsManager = options.friendsManager;
        this.industrialGeometryManager = options.industrialGeometryManager;
        this.currentLevel = 1;

        this.levelObjects = [];
        this.lastPopulatedEndX = -Infinity;
        this.objectDensityMultiplier = 1.0;
    }

    /** Chapter configs of the active journey (campaign `LEVEL_CONFIG` unless an Endless run is active). */
    get config(): { [key: number]: LevelConfig } {
        return getJourneyLayout().configs;
    }

    /** Wires (or re-wires, after a deferred lightning-bolt chunk swap) the
     * cloud-flash / god-ray-flash / juice reaction to a lightning strike. */
    private wireLightningBoltStrike(): void {
        this.lightningBoltSystem.onBoltStrike = (pos, color) => {
            this.cloudSystem.triggerLightningAt(pos, color);
            this.godRaySystem.triggerLightningFlash(0.5 + Math.random() * 1.5, color); // visual-only

            // Add impact effects: subtle screen shake and spark particles
            this.juiceManager.shakeScreen(ShakeType.LIGHT, 0.2);
            this.particleSystem.emit(pos, color.getHex(), 10, 5.0, 1.0, 0.5);
        };
    }

    /** Refresh deferred env system refs after async chunk install. */
    installEnvironmentSystems(systems: Partial<LevelEnvironmentPorts>): void {
        Object.assign(this, systems);
        if (systems.lightningBoltSystem) {
            this.wireLightningBoltStrike();
        }
    }

    setObjectDensityMultiplier(multiplier: number) {
        this.objectDensityMultiplier = Math.min(1.0, Math.max(0.25, multiplier));
        if (this.baseAsteroidDensity > 0) {
            this.asteroidFieldSystem.setDensity(this.baseAsteroidDensity * this.objectDensityMultiplier * this.fastLaneDensityFactor);
        }
        const cfg = this.config[this.currentLevel];
        if (cfg) applyLevelDecorationBudgets(cfg, this.objectDensityMultiplier);
    }

    enterFastLane() {
        if (this.fastLaneActive) return;
        this.fastLaneActive = true;
        this.fastLaneDensityFactor = 0.35;
        if (this.baseAsteroidDensity > 0) {
            this.asteroidFieldSystem.setDensity(this.baseAsteroidDensity * this.objectDensityMultiplier * this.fastLaneDensityFactor);
        }
    }

    setMagicActive(active: boolean) {
        this.nebulaSystem.setMagicActive(active);
    }


    startLevel(levelIndex: number) {
        this.currentLevel = levelIndex;
        const cfg = this.config[levelIndex];
        if (!cfg) return;

        this.fastLaneActive = false;
        this.fastLaneDensityFactor = 1.0;
        this.lastPopulatedEndX = -Infinity;

        console.log(`Starting Level ${levelIndex}: ${cfg.name}`);

        const player = this.getPlayer();
        const playerX = player ? player.position.x : 0;
        const { startX: levelStartX, endX: levelEndX, length: levelLength } = getLevelSpan(levelIndex);

        playerState.autoScrollSpeed = cfg.speed;
        playerState.distanceToMoon = cfg.distance;

        let transitionDuration = 2.0;
        if (levelIndex === 3) {
            transitionDuration = 100.0;
        }

        this.atmosphereSystem.transitionTo(cfg.skyColors.top, cfg.skyColors.bottom, transitionDuration);
        this.nebulaSystem.setSkyColors(cfg.skyColors.top, cfg.skyColors.bottom);

        if (this.scene.fog) {
            if (this.scene.fog instanceof THREE.Fog) {
                if (cfg.fogDensity) {
                    this.scene.fog.far = DEFAULT_FOG_FAR * (1 - cfg.fogDensity * FOG_FAR_DENSITY_FACTOR);
                    this.scene.fog.near = DEFAULT_FOG_NEAR * (1 - cfg.fogDensity * FOG_NEAR_DENSITY_FACTOR);
                } else {
                    this.scene.fog.far = DEFAULT_FOG_FAR;
                    this.scene.fog.near = DEFAULT_FOG_NEAR;
                }
            }
        }

        const layout = getJourneyLayout();
        const levelDiv = document.getElementById('level-display');
        if (levelDiv) levelDiv.innerHTML = `${layout.chapterLabel(levelIndex)}: ${cfg.name}`;
        this.onUpdateLevelDisplay?.(levelIndex, cfg.name);
        this.onLevelStart?.(cfg);

        // Chapter sonic identity — crossfades from whatever was playing.
        getAudioSystem().setChapterMusic(layout.campaignTwin(levelIndex));
        applyLevelDecorationBudgets(cfg, this.objectDensityMultiplier);

        // Clear the previous level's streamed flora *before* the first
        // populate — clearing it afterwards (in disposeLevelStreamingResources)
        // wiped the opening 470 units of sails, pinwheels and chimes on every
        // level start.
        this.clearStreamedFlora();
        populateZone(this, playerX + STREAM_AHEAD_START, playerX + STREAM_AHEAD_END, cfg);


        this.chromaShiftSystem.clearRocks();
        if (cfg.chromaShiftDensity && cfg.chromaShiftDensity > 0) {
            this.chromaShiftSystem.activate();
        } else {
            this.chromaShiftSystem.deactivate();
        }

        if (cfg.stormGeodeDensity && cfg.stormGeodeDensity > 0 && this.stormGeodeSystem) {
            this.stormGeodeSystem.activate(cfg.stormGeodeDensity);
        } else if (this.stormGeodeSystem) {
            this.stormGeodeSystem.deactivate();
        }

        const environments = cfg.environments || {};
        this.disposeLevelStreamingResources();
        applyEnvironmentPlugins(this, cfg, environments, levelLength);

        // Level 3 rescue objective friends spawn
        if (levelIndex === 3) {
            if (this.friendsManager && cfg.objective?.type === 'rescue') {
                this.friendsManager.spawnTrappedFriendsAlong(
                    playerX + 100,
                    levelLength - 200,
                    cfg.objective.target
                );
            }
        }

        // Dreamy side-scroller layers — span the actual level segment, not cfg.distance
        const dreamyPadding = 80;
        const dreamyStart = levelStartX + dreamyPadding;
        const dreamyEnd = levelEndX - dreamyPadding;


        const campaignTwin = layout.campaignTwin(levelIndex);
        if (campaignTwin !== 4 && campaignTwin !== 5) {
            this.candyManager.clear();
            this.candyManager.generateCandyBelt(
                dreamyStart,
                levelLength * 0.85,
                0.22,
                DEPTH_LAYERS.NEAR
            );
        }


        if (cfg.pinwheelDensity && cfg.pinwheelDensity > 0) {
            this.pinwheelManager.spawnField(
                dreamyStart,
                levelLength,
                cfg.pinwheelDensity,
                [-18, 18],
                [DEPTH_LAYERS.BACKGROUND.min, DEPTH_LAYERS.NEAR.max]
            );
        }
        if (cfg.windChimeDensity && cfg.windChimeDensity > 0) {
            this.windChimeManager.spawnField(
                dreamyStart,
                levelLength,
                cfg.windChimeDensity,
                [6, 24]
            );
        }
    }

    cleanupBehind(cameraX: number) {
        const cutoff = cameraX - 100;
        for (let i = this.levelObjects.length - 1; i >= 0; i--) {
            const obj = this.levelObjects[i];
            if (obj.position.x < cutoff) {
                this.scene.remove(obj);
                const mpIdx = moonPlants.indexOf(obj);
                if (mpIdx !== -1) moonPlants.splice(mpIdx, 1);
                disposeObject(obj);
                this.levelObjects.splice(i, 1);
                decorationBudget.reportDestroy('foliage_scatter');
            }
        }
    }

    /** Stream decorative foliage ahead as the player progresses. */
    update(delta: number, cameraX: number, speed: number, isFiring: boolean = false, fireDir?: THREE.Vector3) {
        maybeStreamFoliage(this, cameraX);
        this.cleanupBehind(cameraX);
        this.atmosphereSystem.update(delta, new THREE.Vector3(cameraX, 0, 0));
        this.nebulaSystem.setSkyColors(
            this.atmosphereSystem.getTopColor().getHex(),
            this.atmosphereSystem.getBottomColor().getHex()
        );
        this.cloudSystem.update(delta, cameraX, speed, this.getPlayer()?.position);
        this.lightningBoltSystem.update(delta, cameraX, speed, this.getPlayer()?.position);

        const dbg = this.debugSystem;
        const enabled = (name: string) => !dbg || dbg.isEnabled(name);
        const playerPos = this.getPlayer()?.position;

        this.waterfallSystem.update(delta, cameraX, playerPos);
        this.industrialSystem.update(delta, cameraX, playerPos);
        if (enabled('biological')) this.biologicalSystem.update(delta, cameraX);
        if (enabled('pastelNebula')) this.pastelNebulaSystem.update(delta, cameraX, playerPos);
        if (enabled('nebula') || enabled('nebulaRibbons') || enabled('cosmicDust')) {
            this.nebulaSystem.update(delta, cameraX, playerPos, speed);
        }
        if (enabled('meteorShower')) this.meteorShowerSystem.update(delta, cameraX, playerPos);
        if (enabled('hideAndSeekStars')) this.hideAndSeekStarsSystem.update(delta, playerPos);
        if (enabled('cosmicDust')) this.cosmicDustSystem.update(delta, cameraX, playerPos);
        if (enabled('asteroidField') && this.asteroidFieldSystem) this.asteroidFieldSystem.update(delta, cameraX, playerPos);
        if (enabled('planetaryHorizon') && this.planetaryHorizonSystem) this.planetaryHorizonSystem.update(cameraX, delta);
        if (enabled('ghostDebris') && this.ghostDebrisSystem) this.ghostDebrisSystem.update(delta, cameraX);
        if (enabled('voidJellyfish') && this.voidJellyfishSystem) this.voidJellyfishSystem.update(delta, cameraX, playerPos);
        if (this.blackHoleSystem) this.blackHoleSystem.update(delta, cameraX, playerPos);
        if (this.galacticCoreSystem) this.galacticCoreSystem.update(delta, cameraX, playerPos);
        if (enabled('hyperspaceTunnel') && this.hyperspaceTunnelSystem) this.hyperspaceTunnelSystem.update(delta, cameraX, speed);
        if (enabled('cosmicCyberGrid') && this.cosmicCyberGridSystem) this.cosmicCyberGridSystem.update(delta, cameraX, speed);
        if (enabled('energyRifts') && this.energyRiftsSystem) this.energyRiftsSystem.update(delta, cameraX, speed);
        if (enabled('prismaticCrystals') && this.prismaticCrystalsSystem) this.prismaticCrystalsSystem.update(delta, cameraX, playerPos, speed);
        if (enabled('stardustVortex') && this.stardustVortexSystem) this.stardustVortexSystem.update(delta, cameraX, speed);
        if (enabled('bioluminescentSpores') && this.bioluminescentSporesSystem) this.bioluminescentSporesSystem.update(delta, cameraX, playerPos);
        if (enabled('quantumMirrors') && this.quantumMirrorsSystem) this.quantumMirrorsSystem.update(delta, cameraX, speed);
        if (enabled('celestialClockworks') && this.celestialClockworksSystem) this.celestialClockworksSystem.update(delta, cameraX, playerPos);
        if (enabled('galacticLeylines') && this.galacticLeylinesSystem) this.galacticLeylinesSystem.update(delta, cameraX, speed);
        if (enabled('chronoTesseracts') && this.chronoTesseractsSystem) this.chronoTesseractsSystem.update(delta, cameraX, speed);
        if (enabled('holographicDataStreams') && this.holographicDataStreamsSystem) this.holographicDataStreamsSystem.update(delta, cameraX, speed);
        if (enabled('cosmicWebFilaments') && this.cosmicWebFilamentsSystem) this.cosmicWebFilamentsSystem.update(delta, cameraX, speed);
        if (enabled('pulsarLighthouse') && this.pulsarLighthouseSystem) this.pulsarLighthouseSystem.update(delta, cameraX, speed);
        if (enabled('voidLatticeNetworks') && this.voidLatticeNetworksSystem) this.voidLatticeNetworksSystem.update(delta, cameraX, playerPos);
        if (enabled('echoingVoidRipples') && this.echoingVoidRipplesSystem) this.echoingVoidRipplesSystem.update(delta, cameraX, speed);
        if (enabled('astralResonanceRings') && this.astralResonanceRingsSystem) this.astralResonanceRingsSystem.update(delta, cameraX, speed);
        if (enabled('radiantHalos') && this.radiantHalosSystem) this.radiantHalosSystem.update(delta, cameraX, speed);
        if (enabled('quantumFoamBubbles') && this.quantumFoamBubblesSystem) this.quantumFoamBubblesSystem.update(delta, cameraX, speed);
        if (enabled('etherealSupernovaRemnants') && this.etherealSupernovaRemnantsSystem) this.etherealSupernovaRemnantsSystem.update(delta, cameraX, speed);
        if (enabled('quantumSingularityCore') && this.quantumSingularityCoreSystem) this.quantumSingularityCoreSystem.update(delta, cameraX, speed);
        if (enabled('cosmicStringHorizons') && this.cosmicStringHorizonsSystem) this.cosmicStringHorizonsSystem.update(delta, cameraX, speed);
        if (enabled('etherealPrismaticRibbons') && this.etherealPrismaticRibbonsSystem) this.etherealPrismaticRibbonsSystem.update(delta, cameraX, speed);
        if (enabled('magneticPlasmaArcs') && this.magneticPlasmaArcsSystem) this.magneticPlasmaArcsSystem.update(delta, cameraX, speed);
        if (enabled('orbitalMegastructures') && this.orbitalMegastructuresSystem) this.orbitalMegastructuresSystem.update(delta, cameraX, speed);
        if (enabled('ascendantMonoliths') && this.ascendantMonolithsSystem) this.ascendantMonolithsSystem.update(delta, cameraX, speed);
        if (enabled('chromaShift')) this.chromaShiftSystem.update(delta, playerPos);
        if (enabled('stormGeodes') && this.stormGeodeSystem) this.stormGeodeSystem.update(delta, cameraX, playerPos);
        this.wishLanternSystem.update(delta, cameraX, playerPos);
        this.spacePetsSwarmSystem.update(delta, cameraX, playerPos);
        this.weatherSystem.update(delta, cameraX, playerPos);
        this.dancingJellyMossSystem.update(delta, cameraX, playerPos);
        this.dynamicStarfieldSystem.update(delta, cameraX, playerPos, this.galacticCoreSystem ? this.galacticCoreSystem.getStarfieldWarp() : 0);
        this.dayNightCycleSystem.update(delta, cameraX, playerPos);
        if (enabled('cloudCastles') && this.cloudCastlesSystem) this.cloudCastlesSystem.update(delta, cameraX, playerPos);
        if (enabled('grappleIsles') && this.grappleIslesSystem) this.grappleIslesSystem.update(delta, cameraX, playerPos);
        if (enabled('spaceGarden') && this.spaceGardenSystem) this.spaceGardenSystem.update(delta, cameraX, playerPos);
        if (enabled('aerialGuardPatrol') && this.aerialGuardPatrolSystem) this.aerialGuardPatrolSystem.update(delta, cameraX, playerPos);
        if (enabled('airTokens') && this.airTokensSystem) this.airTokensSystem.update(delta, cameraX, playerPos);
        if (enabled('shootingStars') && this.shootingStarsSystem) this.shootingStarsSystem.update(delta, cameraX, playerPos);
        if (enabled('windCurrents') && this.windCurrentsSystem) this.windCurrentsSystem.update(delta, cameraX, playerPos);
        if (enabled('timeShiftZones') && this.timeShiftZonesSystem) this.timeShiftZonesSystem.update(delta, cameraX, playerPos);
        if (enabled('candyPlanetRing')) this.candyFieldSystem.update(delta, cameraX, playerPos);
        if (enabled('singingGeodes') && this.singingGeodeSystem) this.singingGeodeSystem.update(delta, cameraX, playerPos);
        if (enabled('skyRailTerminal') && this.skyRailTerminalSystem) this.skyRailTerminalSystem.update(delta, cameraX, playerPos);
        if (enabled('comboCorridor') && this.comboCorridorSystem) this.comboCorridorSystem.update(delta, cameraX, playerPos);
        if (enabled('godRays') && this.godRaySystem) this.godRaySystem.update(delta, cameraX, speed, playerPos, isFiring, fireDir);
        if (enabled('reEntry') && this.reEntrySystem) this.reEntrySystem.update(delta, cameraX, this.camera.position.y, this.getPlayer() ?? undefined);

        if (enabled('fossilizedSpaceWhales') && this.fossilizedSpaceWhalesSystem) this.fossilizedSpaceWhalesSystem.update(delta, cameraX, playerPos);

        if (enabled('aurora') && this.auroraSystem) this.auroraSystem.update(delta, cameraX, speed, playerPos);
    }

    checkProgress(playerX: number) {
        const layout = getJourneyLayout();
        const nextLevel = layout.next(this.currentLevel);
        if (nextLevel !== null && playerX > layout.span(this.currentLevel).endX) {
            // Stinger for the chapter just finished, then the next chapter's
            // bed crossfades in from startLevel.
            const audio = getAudioSystem();
            // Already prefetched (the normal case — see maybePrefetchNextLevel):
            // start in this very sim step. Deferring to a promise callback
            // would land the chapter start on a different step at 30 Hz vs
            // 144 Hz (the microtask runs after the frame's whole catch-up
            // batch), breaking seed + input-trace replays.
            if (areLevelSystemsLoaded(nextLevel)) {
                this.pendingLevelStart = null;
                audio.playChapterCompleteStinger();
                audio.playDogBarkVariant('happy');
                this.startLevel(nextLevel);
                return;
            }
            // Slow network: chunks still downloading. Start once they land and
            // don't queue a second start for every step until then. This path
            // is not step-deterministic; replays preload every chapter.
            if (this.pendingLevelStart === nextLevel) return;
            this.pendingLevelStart = nextLevel;
            audio.playChapterCompleteStinger();
            audio.playDogBarkVariant('happy');
            void ensureLevelSystemsForLevel(nextLevel).then(() => {
                if (this.pendingLevelStart !== nextLevel) return;
                this.pendingLevelStart = null;
                this.startLevel(nextLevel);
            }).catch((error) => {
                // The chapter's chunk did not download. Say so, and let the next
                // sim step try again after a pause (a blip should not need a reload).
                reportAsyncFault('load the next chapter', error);
                setTimeout(() => {
                    if (this.pendingLevelStart === nextLevel) this.pendingLevelStart = null;
                }, CHAPTER_LOAD_RETRY_MS);
            });
        }
    }

    getJourneyProgress(playerX: number): { percent: number; level: number } {
        const percent = getJourneyLayout().progressPercent(playerX, this.currentLevel);
        return { percent, level: this.currentLevel };
    }

    /** Chunk-streamed flora (populateZone fills these); cleared before each level-start populate. */
    clearStreamedFlora(): void {
        this.pinwheelManager.clear();
        this.windChimeManager.clear();
        this.solarSailFernManager.clear();
        this.crystalChimeManager.clear();
    }

    /** Env-plugin decorations; runs after the level-start populate, before applyEnvironmentPlugins. */
    disposeLevelStreamingResources(): void {

        // Newly added to clean up decorative leaks
        if (this.auroraSystem) this.auroraSystem.cleanup?.();
        if (this.cloudCastlesSystem) this.cloudCastlesSystem.cleanup?.();
        if (this.grappleIslesSystem) this.grappleIslesSystem.cleanup?.();
        if (this.skyRailTerminalSystem) this.skyRailTerminalSystem.cleanup?.();
        if (this.flowerConstellationsSystem) this.flowerConstellationsSystem.cleanup?.();
        if (this.comboCorridorSystem) this.comboCorridorSystem.cleanup?.();
        if (this.spacePetsSwarmSystem) this.spacePetsSwarmSystem.cleanup?.();
        if (this.windCurrentsSystem) this.windCurrentsSystem.cleanup?.();
        if (this.shootingStarsSystem) this.shootingStarsSystem.cleanup?.();
        if (this.fossilizedSpaceWhalesSystem) this.fossilizedSpaceWhalesSystem.cleanup?.();
        if (this.hyperspaceTunnelSystem) this.hyperspaceTunnelSystem.cleanup?.();
        if (this.cosmicCyberGridSystem) this.cosmicCyberGridSystem.cleanup?.();
        if (this.energyRiftsSystem) this.energyRiftsSystem.cleanup?.();
        if (this.prismaticCrystalsSystem) this.prismaticCrystalsSystem.cleanup?.();
        if (this.stardustVortexSystem) this.stardustVortexSystem.cleanup?.();
        if (this.bioluminescentSporesSystem) this.bioluminescentSporesSystem.cleanup?.();
        if (this.quantumMirrorsSystem) this.quantumMirrorsSystem.cleanup?.();
        if (this.celestialClockworksSystem) this.celestialClockworksSystem.cleanup?.();
        if (this.galacticLeylinesSystem) this.galacticLeylinesSystem.cleanup?.();
        if (this.chronoTesseractsSystem) this.chronoTesseractsSystem.cleanup?.();
        if (this.holographicDataStreamsSystem) this.holographicDataStreamsSystem.cleanup?.();
        if (this.cosmicWebFilamentsSystem) this.cosmicWebFilamentsSystem.cleanup?.();
        if (this.pulsarLighthouseSystem) this.pulsarLighthouseSystem.cleanup?.();
        if (this.voidLatticeNetworksSystem) this.voidLatticeNetworksSystem.cleanup?.();
        if (this.echoingVoidRipplesSystem) this.echoingVoidRipplesSystem.cleanup?.();
        if (this.astralResonanceRingsSystem) this.astralResonanceRingsSystem.cleanup?.();
        if (this.radiantHalosSystem) this.radiantHalosSystem.cleanup?.();
        if (this.quantumFoamBubblesSystem) this.quantumFoamBubblesSystem.cleanup?.();
        if (this.etherealSupernovaRemnantsSystem) this.etherealSupernovaRemnantsSystem.cleanup?.();
        if (this.quantumSingularityCoreSystem) this.quantumSingularityCoreSystem.cleanup?.();
        if (this.cosmicStringHorizonsSystem) this.cosmicStringHorizonsSystem.cleanup?.();
        if (this.etherealPrismaticRibbonsSystem) this.etherealPrismaticRibbonsSystem.cleanup?.();
        if (this.magneticPlasmaArcsSystem) this.magneticPlasmaArcsSystem.cleanup?.();
        if (this.orbitalMegastructuresSystem) this.orbitalMegastructuresSystem.cleanup?.();
        if (this.ascendantMonolithsSystem) this.ascendantMonolithsSystem.cleanup?.();

        // Re-baseline decoration counters after clears; re-sync still-live streams/pools
        decorationBudget.resetCounts();
        decorationBudget.syncCount('foliage_scatter', this.levelObjects.length);
        decorationBudget.syncCount(
            'void_root_ball',
            this.geologicalCounts.voidRootBalls()
        );
        this.butterflySwarmSystem.resyncBudgetCounts();
        this.nebulaSystem.resyncBudgetCounts();
    }
}
