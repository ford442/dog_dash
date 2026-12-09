import * as THREE from 'three';
import { createGameSystems } from '../create_game_systems';
import { createGameManagers } from '../game_managers';
import { createStarEnvMap, bindEnvironmentSystems, cleanupGeologicalObjects } from '../environment';
import {
    scene, camera, mainLight, renderer, rendererBackend, requestedRendererBackend, rendererFallbackReason,
    createSceneObjects, initializeSceneAndRenderer, attachLightsAndEnv
} from '../scene_context';
import { loadPlayer, onPlayerLoaded, playerLoadCallbacks } from '../player_loader';
import { playerState, showError } from '../game_config';
import { LevelManager } from '../level_manager';
import { CreatureManager } from '../creature_manager';
import { DiscoveryManager, CreatureCatalogManager } from '../discovery_system';
import { ResourceHarvester } from '../resource_harvester';
import { SlingObjectiveManager } from '../sling_objective';
import { SlingComboManager } from '../sling_combo';
import { TetherSystem } from '../tether_system';
import { spawnGravLensCorridorsForLevel } from './grav_lens_update';
import { spawnDreamPortalsForLevel } from './dream_portal_update';
import { spawnArtifactsForLevel } from './artifact_update';
import { DebugSystem } from '../debug_system';
import { decorationBudget, registerDefaultDecorationBudgets } from '../decoration_budget';
import { DecorationBudgetAuditor } from '../decoration_budget_auditor';
import { attachGpuLeakDetector } from '../gpu_leak_detector';
import { disposeObject } from '../utils';
import { createGalaxy, createMoon } from '../visuals';
import { shouldShowTutorial } from '../tutorial_system/persistence';
import { applyCraftedLoadout } from './loadout';
import { ShakeType } from '../juice_effects';
import { hasDebugUrlFlag } from '../renderer_mode';
import { getLastWasmFailure, loadWasm as loadWasmModule } from '../wasm_loader';
import { showNotice } from '../status_notice';
import { getGpuChores } from '../gpu_chores';
import { WebGpuBootError } from '../renderer_mode';
import { jellyMossSoftBody } from '../jelly_moss_softbody';
import { biomeNoise } from '../biome_noise';
import { vacuumKelpSoftBody } from '../geological/vacuum_kelp';
import { attachRunSeedDebugSection } from '../run_seed/debug_ui';
import { gameplayRandom } from '../run_seed';
import { getJourneyLayout } from '../journey_layout';
import { attachPixelRatioDebugSection } from '../pixel_ratio_debug';
import { attachGpuTimingDebugSection } from '../gpu_timing';
import { indexForPixelRatio, pixelRatioForPreset } from '../pixel_ratio';
import {
    createGameContextFrameState,
    installGameContext,
    type GameContext,
    game
} from '../game_runtime';
import {
    createGhostDebrisSystemStub,
    createVoidJellyfishSystemStub,
    createIndustrialGeometryManagerStub,
    createAquaticLifeManagerStub,
    createStarlightKoiManagerStub,
    createBubbleCoralManagerStub,
    createSlingableObjectSystemStub,
    createToyRocketSpawnManagerStub
} from '../deferred_system_stubs';
import type { IndustrialGeometryManager } from '../industrial_geometry';
import {
    CollisionDebugOverlay,
    WebGLMaterialFallbackRenderer,
    WireframeDebugHelper
} from '../render_debug_helpers';
import { PixelGlowSystem } from '../pixel_glow';
async function loadWasm(): Promise<void> {
    const handle = await loadWasmModule();
    if (handle) {
        game.wasmExports = handle.exports;
        game.wasmMemory = handle.memory;
        game.wasmBackend = handle.backend;
        game.spatialIndex.bindWasm(handle);
    } else {
        game.wasmBackend = null;
        game.spatialIndex.bindWasm(null);
        const failure = getLastWasmFailure();
        if (failure && failure.kind !== 'no-simd') {
            // The binary was shipped but did not load: collision runs on the JS
            // fallback. Playable, so a warning, not a fatal screen.
            showNotice({
                id: 'wasm-fallback',
                kind: 'warning',
                title: 'Physics acceleration did not load',
                message: `The game is using its slower compatibility path (${failure.message}). `
                    + 'Reload to try again; saved progress is kept.',
                actions: [{ label: 'Reload', onClick: () => window.location.reload() }],
                dismissible: true
            });
        }
    }
    jellyMossSoftBody.bindWasm(handle);
    biomeNoise.bindWasm(handle);
    vacuumKelpSoftBody.flushPending();
    // Visual-only helper compute; ignored by WASM builds without chore exports.
    getGpuChores().attachWasm(handle?.exports);
}
import {
    createSporeCloudAtPosition, createVoidRootBallAtPosition,
    createVacuumKelpAtPosition,
    createLiquidMetalBlobAtPosition, createMagmaHeartAtPosition,
    createJellyMossAtPosition
} from '../environment';
import {
    createGravityAnchorWithTarsiers,
    createGeodeAtPositionWithLemur,
    createIceNeedleClusterAtPositionWithLemur,
    createSlingableObjectAtPosition
} from './spawn_helpers';
import { wireStartupCallbacks } from './startup_callbacks';
import { createObstacleSystem, handleGameOver } from './obstacle_setup';
import { ensureSlingableSystems, resetLevelSystemsLoader } from '../level_systems_loader';
import { resetMetaUiLoader } from '../meta_ui_loader';
import type { GameSystems } from '../create_game_systems';
import type { GameManagers } from '../game_managers';
/** Prototype sling/geological content — deferred until first gameplay click. */
export async function spawnDeferredPrototypeContent(): Promise<void> {
    await ensureSlingableSystems();
    const world = game.env.geologicalWorld;
    createGravityAnchorWithTarsiers(world, 80, 5, -25, 1);
    createGravityAnchorWithTarsiers(world, 180, -6, -20, 1);
    createGravityAnchorWithTarsiers(world, 280, 8, -22, 1);
    createSlingableObjectAtPosition(96, 3, -14, {
        radius: 1.1, mass: 1.6,
        velocity: new THREE.Vector3(-1.6, 0.8, 0.25),
        color: 0x8dffda, emissive: 0x66ffee
    });
    createSlingableObjectAtPosition(154, -5, -16, {
        radius: 1.35, mass: 2.2,
        velocity: new THREE.Vector3(-1.2, -0.55, -0.2),
        color: 0xffb27d, emissive: 0xff8f66
    });
    createSlingableObjectAtPosition(236, 7, -18, {
        radius: 1.2, mass: 1.9,
        velocity: new THREE.Vector3(-1.45, 0.35, 0.3),
        color: 0x8eb7ff, emissive: 0x78d6ff
    });
    createSlingableObjectAtPosition(400, -2, -15, {
        radius: 1.3, mass: 1.2,
        velocity: new THREE.Vector3(-1.0, 0, 0.15), kind: 'puffball'
    });
    createSlingableObjectAtPosition(460, 6, -17, {
        radius: 1.15, mass: 1.7,
        velocity: new THREE.Vector3(-1.3, -0.4, 0.2), kind: 'chromaRock'
    });
    createSlingableObjectAtPosition(520, 0, -14, {
        radius: 0.85, mass: 0.6,
        velocity: new THREE.Vector3(-1.1, 0.5, 0.1), kind: 'tetherSprite'
    });
    createSlingableObjectAtPosition(2350, 3, -16, {
        radius: 1.6, mass: 4.0,
        velocity: new THREE.Vector3(-0.8, 0, 0), kind: 'wreckingBall'
    });
    createSlingableObjectAtPosition(3350, -4, -16, {
        radius: 1.8, mass: 4.5,
        velocity: new THREE.Vector3(-0.9, 0.2, 0), kind: 'wreckingBall'
    });
    // Hero Nebula Jelly-Moss (1–3). Cores use the AssemblyScript Verlet soft-body (jelly_moss_softbody.ts).
    createJellyMossAtPosition(world, 120, 4, -22, 5.5);
    createJellyMossAtPosition(world, 210, -3, -20, 4.2);
    createJellyMossAtPosition(world, 340, 6, -24, 6.0);
}
export async function spawnDeferredVideoStars(): Promise<void> {
    const { VideoTumblingStar } = await import('../video_tumbling_star');
    game.videoTumblingStars = [
        new VideoTumblingStar(game.scene, 360, 12, -45),
        new VideoTumblingStar(game.scene, 980, -6, -40),
        new VideoTumblingStar(game.scene, 1620, 8, -48)
    ];
}
function createLevelManager(
    industrialGeometryManager: IndustrialGeometryManager,
    systems: GameSystems,
    managers: GameManagers,
    deferred: {
        ghostDebrisSystem: GameContext['ghostDebrisSystem'];
        voidJellyfishSystem: GameContext['voidJellyfishSystem'];
        debugSystem: DebugSystem;
    }
): LevelManager {
    const geologicalWorld = systems.geologicalWorld;
    return new LevelManager({
        weaponLightManager: systems.weaponLightManager,
        scene,
        camera,
        getPlayer: () => game.player,
        friendsManager: managers.friendsManager,
        industrialGeometryManager,
        ghostDebrisSystem: deferred.ghostDebrisSystem,
        voidJellyfishSystem: deferred.voidJellyfishSystem,
        pinwheelManager: managers.pinwheelManager,
        windChimeManager: managers.windChimeManager,
        solarSailFernManager: managers.solarSailFernManager,
        candyManager: managers.candyManager,
        debugSystem: deferred.debugSystem,
        env: {
            particleSystem: systems.particleSystem,
            juiceManager: systems.juiceManager,
            lightningBoltSystem: systems.lightningBoltSystem,
            crystalChimeManager: systems.crystalChimeManager,
            nebulaSystem: systems.nebulaSystem,
            asteroidFieldSystem: systems.asteroidFieldSystem,
            godRaySystem: systems.godRaySystem,
            auroraSystem: systems.auroraSystem,
            butterflySwarmSystem: managers.butterflySwarmSystem,
            waterfallSystem: systems.waterfallSystem,
            industrialSystem: systems.industrialSystem,
            biologicalSystem: systems.biologicalSystem,
            meteorShowerSystem: systems.meteorShowerSystem,
            cosmicDustSystem: systems.cosmicDustSystem,
            planetaryHorizonSystem: systems.planetaryHorizonSystem,
            moonPalaceSystem: systems.moonPalaceSystem,
            blackHoleSystem: systems.blackHoleSystem,
            galacticCoreSystem: systems.galacticCoreSystem,
            reEntrySystem: systems.reEntrySystem,
            chromaShiftSystem: systems.chromaShiftSystem,
            stormGeodeSystem: systems.stormGeodeSystem,
            pastelNebulaSystem: systems.pastelNebulaSystem,
            wishLanternSystem: systems.wishLanternSystem,
            spacePetsSwarmSystem: systems.spacePetsSwarmSystem,
            weatherSystem: systems.weatherSystem,
            dancingJellyMossSystem: systems.dancingJellyMossSystem,
            dynamicStarfieldSystem: systems.dynamicStarfieldSystem,
            dayNightCycleSystem: systems.dayNightCycleSystem,
            cloudCastlesSystem: systems.cloudCastlesSystem,
            grappleIslesSystem: systems.grappleIslesSystem,
            candyFieldSystem: systems.candyFieldSystem,
            singingGeodeSystem: systems.singingGeodeSystem,
            skyRailTerminalSystem: systems.skyRailTerminalSystem,
            comboCorridorSystem: systems.comboCorridorSystem,
            windCurrentsSystem: systems.windCurrentsSystem,
            timeShiftZonesSystem: systems.timeShiftZonesSystem,
            fossilizedSpaceWhalesSystem: systems.fossilizedSpaceWhalesSystem,
            hyperspaceTunnelSystem: systems.hyperspaceTunnelSystem,
            cosmicCyberGridSystem: systems.cosmicCyberGridSystem,
            energyRiftsSystem: systems.energyRiftsSystem,
            prismaticCrystalsSystem: systems.prismaticCrystalsSystem,
            stardustVortexSystem: systems.stardustVortexSystem,
            bioluminescentSporesSystem: systems.bioluminescentSporesSystem,
            quantumMirrorsSystem: systems.quantumMirrorsSystem,
            celestialClockworksSystem: systems.celestialClockworksSystem,
        galacticLeylinesSystem: systems.galacticLeylinesSystem,
            chronoTesseractsSystem: systems.chronoTesseractsSystem,
            holographicDataStreamsSystem: systems.holographicDataStreamsSystem,
            cosmicWebFilamentsSystem: systems.cosmicWebFilamentsSystem,
            pulsarLighthouseSystem: systems.pulsarLighthouseSystem,
            voidLatticeNetworksSystem: systems.voidLatticeNetworksSystem,
            orbitalMegastructuresSystem: systems.orbitalMegastructuresSystem,
            ascendantMonolithsSystem: systems.ascendantMonolithsSystem,
            echoingVoidRipplesSystem: systems.echoingVoidRipplesSystem,
            astralResonanceRingsSystem: systems.astralResonanceRingsSystem,
            radiantHalosSystem: systems.radiantHalosSystem,
            quantumFoamBubblesSystem: systems.quantumFoamBubblesSystem,
            etherealSupernovaRemnantsSystem: systems.etherealSupernovaRemnantsSystem,
            quantumSingularityCoreSystem: systems.quantumSingularityCoreSystem,
            dimensionalFracturesSystem: systems.dimensionalFracturesSystem,
            cosmicStringHorizonsSystem: systems.cosmicStringHorizonsSystem,
            etherealPrismaticRibbonsSystem: systems.etherealPrismaticRibbonsSystem,
            magneticPlasmaArcsSystem: systems.magneticPlasmaArcsSystem,
            flowerConstellationsSystem: systems.flowerConstellationsSystem,
            hideAndSeekStarsSystem: systems.hideAndSeekStarsSystem,
            bouncePadsSystem: systems.bouncePadsSystem,
            spaceGardenSystem: systems.spaceGardenSystem,
            aerialGuardPatrolSystem: systems.aerialGuardPatrolSystem,
            airTokensSystem: systems.airTokensSystem,
            shootingStarsSystem: systems.shootingStarsSystem
        },
        spawners: {
            createSporeCloudAtPosition: (x, y, z) => createSporeCloudAtPosition(geologicalWorld, x, y, z),
            createVoidRootBallAtPosition: (x, y, z) => createVoidRootBallAtPosition(geologicalWorld, x, y, z),
            createVacuumKelpAtPosition: (x, y, z) => createVacuumKelpAtPosition(geologicalWorld, x, y, z),
            createIceNeedleClusterAtPosition: (x, y, z) => createIceNeedleClusterAtPositionWithLemur(geologicalWorld, x, y, z),
            createLiquidMetalBlobAtPosition: (x, y, z) => createLiquidMetalBlobAtPosition(geologicalWorld, x, y, z),
            createMagmaHeartAtPosition: (x, y, z) => createMagmaHeartAtPosition(geologicalWorld, x, y, z),
            createGravityAnchorAtPosition: (x, y, z, biome) => createGravityAnchorWithTarsiers(geologicalWorld, x, y, z, biome),
            createGeodeAtPosition: (x, y, z) => createGeodeAtPositionWithLemur(geologicalWorld, x, y, z)
        },
        geologicalCounts: {
            sporeClouds: () => geologicalWorld.sporeClouds.length,
            voidRootBalls: () => geologicalWorld.voidRootBalls.length,
            vacuumKelps: () => geologicalWorld.vacuumKelps.length,
            iceNeedleClusters: () => geologicalWorld.iceNeedleClusters.length,
            magmaHearts: () => geologicalWorld.magmaHearts.length,
            gravityAnchors: () => geologicalWorld.gravityAnchors.length,
            geodes: () => geologicalWorld.geodes.length
        },
        onLevelStart: (cfg) => {
            playerState.autoScrollSpeed = cfg.speed;
            playerState.distanceToMoon = cfg.distance;
            game.creatureManager.clear();
            game.discoveryManager.reset();
            game.friendsManager.resetLevelLemurCap();
            game.toyRocketSpawnManager.spawnForLevel(game.levelManager.currentLevel, cfg);
            spawnGravLensCorridorsForLevel(game.levelManager.currentLevel, cfg);
            spawnDreamPortalsForLevel(cfg);
            spawnArtifactsForLevel(cfg, game.player?.position.x ?? 0);
            game.wrenchChargeAvailable = game.saveManager.hasMemory('mine_robot');
            game.slingObjectiveManager.reset(cfg.objective?.type === 'sling' ? cfg.objective.target : 0);
            if (cfg.objective?.type === 'scan') {
                game.hudManager.setObjectiveLabel('🔍 Catalog');
                game.hudManager.updateObjectiveProgress(0, cfg.objective.target);
            } else if (cfg.objective?.type === 'sling') {
                game.hudManager.setObjectiveLabel('🎯 Slings');
                game.hudManager.updateObjectiveProgress(0, cfg.objective.target);
            } else if (cfg.objective?.type === 'rescue') {
                game.hudManager.setObjectiveLabel('🚀 Rescue');
                game.hudManager.updateObjectiveProgress(game.friendsManager.getRescuedCount(), cfg.objective.target);
            } else if (cfg.objective) {
                const OBJECTIVE_ICONS: Record<string, string> = { survive: '🛡️', combo: '⚡', boss: '👑' };
                const icon = OBJECTIVE_ICONS[cfg.objective.type] ?? '🎯';
                game.hudManager.setObjectiveLabel(`${icon} ${cfg.objective.description}`);
                game.hudManager.updateObjectiveProgress(0, 0);
            } else {
                game.hudManager.updateObjectiveProgress(0, 0);
            }
            if (cfg.objective?.type === 'rescue' && game.levelManager.currentLevel === 3) {
                const px = game.player?.position.x ?? 0;
                game.friendsManager.spawnTrappedLemurIsland(px + 240, 5 + gameplayRandom('friends') * 4, -16 - gameplayRandom('friends') * 8);
            }
        },
        onUpdateLevelDisplay: (levelIndex, name) => {
            const levelDiv = document.getElementById('level-display');
            if (levelDiv) levelDiv.innerHTML = `${getJourneyLayout().chapterLabel(levelIndex)}: ${name}`;
        },
        dynamicStarfieldSystem: systems.dynamicStarfieldSystem,
        dayNightCycleSystem: systems.dayNightCycleSystem,
        cloudCastlesSystem: systems.cloudCastlesSystem,
        grappleIslesSystem: systems.grappleIslesSystem,
        candyFieldSystem: systems.candyFieldSystem,
        singingGeodeSystem: systems.singingGeodeSystem,
        windCurrentsSystem: systems.windCurrentsSystem,
        bouncePadsSystem: systems.bouncePadsSystem,
        aerialGuardPatrolSystem: systems.aerialGuardPatrolSystem,
        airTokensSystem: systems.airTokensSystem,
        shootingStarsSystem: systems.shootingStarsSystem,
        timeShiftZonesSystem: systems.timeShiftZonesSystem,
        fossilizedSpaceWhalesSystem: systems.fossilizedSpaceWhalesSystem,
        hyperspaceTunnelSystem: systems.hyperspaceTunnelSystem,
        cosmicCyberGridSystem: systems.cosmicCyberGridSystem,
        energyRiftsSystem: systems.energyRiftsSystem,
        prismaticCrystalsSystem: systems.prismaticCrystalsSystem,
        stardustVortexSystem: systems.stardustVortexSystem,
        bioluminescentSporesSystem: systems.bioluminescentSporesSystem,
        quantumMirrorsSystem: systems.quantumMirrorsSystem,
        celestialClockworksSystem: systems.celestialClockworksSystem,
        galacticLeylinesSystem: systems.galacticLeylinesSystem,
        chronoTesseractsSystem: systems.chronoTesseractsSystem,
        holographicDataStreamsSystem: systems.holographicDataStreamsSystem,
        cosmicWebFilamentsSystem: systems.cosmicWebFilamentsSystem,
        pulsarLighthouseSystem: systems.pulsarLighthouseSystem,
        voidLatticeNetworksSystem: systems.voidLatticeNetworksSystem,
        orbitalMegastructuresSystem: systems.orbitalMegastructuresSystem,
        ascendantMonolithsSystem: systems.ascendantMonolithsSystem,
        echoingVoidRipplesSystem: systems.echoingVoidRipplesSystem,
        astralResonanceRingsSystem: systems.astralResonanceRingsSystem,
        radiantHalosSystem: systems.radiantHalosSystem,
        quantumFoamBubblesSystem: systems.quantumFoamBubblesSystem,
        etherealSupernovaRemnantsSystem: systems.etherealSupernovaRemnantsSystem,
        quantumSingularityCoreSystem: systems.quantumSingularityCoreSystem,
        dimensionalFracturesSystem: systems.dimensionalFracturesSystem,
        cosmicStringHorizonsSystem: systems.cosmicStringHorizonsSystem,
        etherealPrismaticRibbonsSystem: systems.etherealPrismaticRibbonsSystem,
        magneticPlasmaArcsSystem: systems.magneticPlasmaArcsSystem,
        spaceGardenSystem: systems.spaceGardenSystem,
        comboCorridorSystem: systems.comboCorridorSystem
    });
}
/** Scene init, WASM, manager wiring, level manager, moon/galaxy, prototype spawns. */
export async function initializeStartup(): Promise<void> {
    try {
        await initializeSceneAndRenderer();
        attachLightsAndEnv(createStarEnvMap());
    } catch (err: unknown) {
        // A failed WebGPU probe gets the dedicated boot-failure screen from
        // bootstrap — don't also raise the generic init dialog over it.
        if (err instanceof WebGpuBootError) throw err;
        const message = err instanceof Error ? err.message : 'Unknown error occurred during startup.';
        showError('Initialization Error', message);
        throw err;
    }

    await composeGameContext();
}

/**
 * Everything after the renderer exists: game systems, managers, level
 * manager, obstacle system and the installed `GameContext`. Split out of
 * `initializeStartup` so the headless replay harness
 * (`tests/replay/headless_sim.ts`) can build the real composition root
 * without a GPU — nothing below may touch `renderer` at construction time.
 */
export async function composeGameContext(options: { headless?: boolean } = {}): Promise<void> {
    if (options.headless || !scene) {
        createSceneObjects();
    }
    resetLevelSystemsLoader();
    resetMetaUiLoader();
    const frameState = createGameContextFrameState();
    const systems = createGameSystems({ scene, camera, playerState, spatialIndex: frameState.spatialIndex });
    bindEnvironmentSystems({
        scene,
        particleSystem: systems.particleSystem,
        weaponSystem: systems.weaponSystem,
        liquidMetalSystem: systems.liquidMetalSystem
    });
    playerState.maxHealth = systems.saveManager.applyToHealth(3);
    playerState.health = playerState.maxHealth + systems.saveManager.getStartingHealthBonus();
    playerState.autoScrollSpeed = systems.saveManager.applyToSpeed(8);
    const managers = createGameManagers(scene, systems.audioSystem, systems.particleSystem);
    const industrialGeometryManager = createIndustrialGeometryManagerStub() as IndustrialGeometryManager;
    const galaxy1 = createGalaxy(200, 30, -100, 0x8844ff);
    scene.add(galaxy1);
    const galaxy2 = createGalaxy(-150, -20, -120, 0x4488ff);
    scene.add(galaxy2);
    const galaxy3 = createGalaxy(300, 10, -90, 0xff4488);
    scene.add(galaxy3);
    const moon = createMoon();
    moon.position.set(500, 5, -50);
    scene.add(moon);
    const creatureManager = new CreatureManager({
        scene,
        particleSystem: systems.particleSystem,
        debrisSystem: systems.debrisSystem,
        audioSystem: systems.audioSystem
    });
    const discoveryManager = new DiscoveryManager(systems.saveManager);
    const resourceHarvester = new ResourceHarvester(systems.saveManager);
    const creatureCatalogManager = new CreatureCatalogManager(systems.saveManager);
    const slingObjectiveManager = new SlingObjectiveManager();
    const slingComboManager = new SlingComboManager({
        juiceManager: systems.juiceManager,
        hudManager: systems.hudManager,
        dogController: systems.dogController,
        audioSystem: systems.audioSystem,
        particleSystem: systems.particleSystem,
        onScoreBonus: (points) => systems.hudManager.addScore(points),
        onSlingAssist: (duration) => { playerState.slingAssistTimer = duration; },
        slingAssistDuration: systems.saveManager.hasMemory('tarsier') ? 6.0 : 4.0,
        comboTimeout: systems.saveManager.hasMemory('astro_bunny') ? 5.5 : 4.0
    });
    const tetherSystem = new TetherSystem(scene, {
        maxRange: 60, pullStrength: 18, cooldown: 3, slingImpulse: 22,
        onLatch: () => {
            systems.audioSystem.playTetherLatch();
            systems.juiceManager.shakeScreen(ShakeType.MEDIUM, 0.2);
        },
        onRelease: () => {
            systems.audioSystem.playTetherRelease();
            systems.juiceManager.shakeScreen(ShakeType.MEDIUM, 0.3);
        },
        onCooldownEnd: () => {}
    });
    const debugSystem = new DebugSystem();
    registerDefaultDecorationBudgets();
    decorationBudget.attachToDebugSystem(debugSystem);
    new DecorationBudgetAuditor(scene).attachToDebugSystem(debugSystem);
    debugSystem.setRendererInfo(rendererBackend, requestedRendererBackend, rendererFallbackReason);
    creatureManager.setDebugSystem(debugSystem);
    const flags: Array<[string, string, boolean]> = [
        ['creature_tarsier_guardian', 'Crystal Tarsier', true],
        ['creature_geode_titan', 'Geode Titan', true],
        ['creature_moon_jelly', 'Moon Jelly', true],
        ['creature_aurora_ray', 'Aurora Ray', true],
        ['creature_nebula_puffer', 'Nebula Puffer', true],
        ['creature_moon_snail', 'Moon Snail', true],
        ['particles', 'Particles', true],
        ['debris', 'Debris', true],
        ['weaponLights', 'Weapon Lights', true],
        ['reEntry', 'Re-Entry Effects', true],
        ['butterflySwarm', 'Butterfly Swarm', true],
        ['starfield', 'Starfield', true],
        ['magicalEffects', 'Magical Effects', true],
        ['spaceFriends', 'Space Friends', true],
        ['geologicalObjects', 'Geological Objects', true],
        ['industrialGeo', 'Industrial Geometry', true],
        ['moonEffects', 'Moon / Galaxy Effects', true],
        ['pilotAnim', 'Pilot Animation', true],
        ['flowerConstellations', 'Flower Constellations', true],
        ['hideAndSeekStars', 'Hide-and-Seek Stars', true],
        ['skyRailTerminal', 'Sky-Rail Terminal', true],
        ['comboCorridor', 'Combo Corridor', true],
        ['pinwheelFlora', 'Pinwheel Flowers', true],
        ['solarSailFerns', 'Solar Sail Ferns', true],
        ['crystalChimes', 'Crystal Chimes', true],
        ['windChimes', 'Wind Chime Mobiles', true],
        ['candyBelt', 'Candy Belt', true],
        ['cloudCastles', 'Cloud Castles', true],
        ['shadows', 'Shadows', hasDebugUrlFlag('shadows')],
        ['nebula', 'Nebula', true],
        ['nebulaRibbons', 'Nebula Ribbons', true],
        ['cosmicDust', 'Cosmic Dust', true],
        ['biological', 'Biological Background', true],
        ['industrialBg', 'Industrial Background', true],
        ['waterfall', 'Waterfall', true],
        ['asteroidField', 'Asteroid Field', true],
        ['planetaryHorizon', 'Planetary Horizon', true],
        ['ghostDebris', 'Ghost Debris', true],
        ['voidJellyfish', 'Void Jellyfish', rendererBackend !== 'webgl'],
        ['starlightKoi', 'Starlight Koi', true],
        ['bubbleCoral', 'Rainbow Bubble Coral', true],
        ['chromaShift', 'Chroma Rocks', true],
        ['godRays', 'God Rays', true],
        ['aurora', 'Aurora Borealis', true],
        ['pixelGlow', 'Retro Pixel-Glow', hasDebugUrlFlag('pixelGlow')],
        ['postFx', 'Bloom / CA post FX', hasDebugUrlFlag('fx')],
        ['airTokens', 'Air Tokens', true],
        ['wireframe', 'Wireframe', hasDebugUrlFlag('wireframe')],
        ['collisionDebug', 'Collision Debug', hasDebugUrlFlag('collisionDebug') || hasDebugUrlFlag('collision-debug')],
        ['ghostReplay', 'Ghost Replay', true]
    ];
    for (const [id, label, enabled] of flags) {
        debugSystem.register(id, label, enabled);
    }
    attachRunSeedDebugSection(debugSystem.getCustomSectionContainer());
    attachPixelRatioDebugSection(debugSystem.getCustomSectionContainer(), (name) => {
        const ratio = pixelRatioForPreset(name);
        game.currentRatioIndex = indexForPixelRatio(ratio);
        game.currentPixelRatio = Math.min(2, window.devicePixelRatio * ratio);
        renderer.setPixelRatio(game.currentPixelRatio);
    });
    attachGpuTimingDebugSection(debugSystem.getCustomSectionContainer());
    const ghostDebrisSystem = createGhostDebrisSystemStub();
    const voidJellyfishSystem = createVoidJellyfishSystemStub();
    const slingableObjectSystem = createSlingableObjectSystemStub();
    const toyRocketSpawnManager = createToyRocketSpawnManagerStub();
    const aquaticLifeManager = createAquaticLifeManagerStub();
    const starlightKoiManager = createStarlightKoiManagerStub();
    const bubbleCoralManager = createBubbleCoralManagerStub();
    const levelManager = createLevelManager(industrialGeometryManager, systems, managers, {
        ghostDebrisSystem,
        voidJellyfishSystem,
        debugSystem
    });
    levelManager.cloudSystem.setCamera(camera);
    const obstacleSystem = createObstacleSystem({
        scene,
        geologicalWorld: systems.geologicalWorld,
        particleSystem: systems.particleSystem,
        debrisSystem: systems.debrisSystem,
        waterfallSystem: systems.waterfallSystem,
        audioSystem: systems.audioSystem,
        hudManager: systems.hudManager,
        juiceManager: systems.juiceManager,
    });
    const ctx: GameContext = {
        ...systems,
        ...managers,
        ...frameState,
        scene,
        camera,
        mainLight,
        player: null,
        playerState,
        ghostDebrisSystem,
        voidJellyfishSystem,
        slingableObjectSystem,
        toyRocketSpawnManager,
        aquaticLifeManager,
        starlightKoiManager,
        bubbleCoralManager,
        industrialGeometryManager,
        creatureManager,
        discoveryManager,
        resourceHarvester,
        creatureCatalogManager,
        slingObjectiveManager,
        slingComboManager,
        tetherSystem,
        debugSystem,
        moon,
        galaxy1,
        galaxy2,
        galaxy3,
        wireframeDebugHelper: new WireframeDebugHelper(),
        collisionDebugOverlay: new CollisionDebugOverlay(scene),
        webglMaterialFallbackRenderer: new WebGLMaterialFallbackRenderer(rendererBackend),
        pixelGlowSystem: new PixelGlowSystem(),
        levelManager,
        obstacleSystem,
        handleGameOver,
        env: undefined as unknown as GameContext['env'],
        combat: undefined as unknown as GameContext['combat']
    };
    installGameContext(ctx);
    applyCraftedLoadout(game, playerState);
    attachGpuLeakDetector(debugSystem, () => {
        const camX = game.camera.position.x;
        const playerX = game.player?.position.x ?? camX;
        game.levelManager.cleanupBehind(camX + 500);
        cleanupGeologicalObjects(game.env.geologicalWorld, camX + 500);
        for (let i = game.obstacleSystem.obstacles.length - 1; i >= 0; i--) {
            const obs = game.obstacleSystem.obstacles[i];
            if (obs.position.x < playerX - 5) {
                game.scene.remove(obs);
                disposeObject(obs);
                game.obstacleSystem.obstacles.splice(i, 1);
            }
        }
    });

    // Headless replays await WASM so collision runs on the shipping backend
    // from step 0; the browser keeps it non-blocking (JS fallback until ready).
    const wasmReady = loadWasm();
    if (options.headless) await wasmReady;

    playerLoadCallbacks.length = 0;
    onPlayerLoaded((loadedPlayer: THREE.Group, rocketModelOrGroup: unknown) => {
        ctx.player = loadedPlayer;
        game.effectManager.setTarget(loadedPlayer);
        // Power-up attachments (shield bubble, crown, comet tail…) ride on the
        // player group. This was never wired, so none of them ever showed.
        game.powerUpManager.setRocket(loadedPlayer);
        const dogTarget = (rocketModelOrGroup as THREE.Group) || loadedPlayer;
        try { game.dogController.initialize(dogTarget); } catch { game.dogController.initialize(loadedPlayer); }
        console.log('🚀 Rocket loaded via player_loader onto canonical scene');
    });
    const playerReady = loadPlayer(scene, {
        stub: options.headless,
        onReady: (loadedPlayer) => {
            ctx.player = loadedPlayer;
        }
    });
    if (options.headless) await playerReady;

    if (shouldShowTutorial(game.saveManager)) {
        game.tutorialSystem.onComplete(() => console.log('Tutorial complete! Starting game...'));
    }
    wireStartupCallbacks();
    // Dev / `?debug` only: a handle on the composition root so set-pieces that
    // sit deep in a run (Dream Portals, the Galactic Core approach) can be
    // driven from the console or a browser test without playing to them.
    if (!options.headless && (import.meta.env.DEV || hasDebugUrlFlag('debug'))) {
        (window as unknown as { dogDash?: unknown }).dogDash = { game, playerState, scene, camera };
    }
}
