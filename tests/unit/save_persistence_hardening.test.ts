import { strict as assert } from 'node:assert';
import { test, beforeEach } from 'node:test';

/**
 * Persistence failure modes: corrupt, blocked and full storage must neither
 * lose data silently nor go unreported, and the play-time counter must not
 * absorb `Date.now()`.
 */
class MemoryStorage {
    store = new Map<string, string>();
    getItem(key: string): string | null { return this.store.get(key) ?? null; }
    setItem(key: string, value: string): void { this.store.set(key, value); }
    removeItem(key: string): void { this.store.delete(key); }
    clear(): void { this.store.clear(); }
}

const g = globalThis as { localStorage?: unknown };
const storage = new MemoryStorage();
g.localStorage = storage;

const { SaveManager, CORRUPT_BACKUP_KEY } = await import('../../src/save_manager');
const { getActiveNotices, resetNoticesForTest } = await import('../../src/status_notice');

const KEY = 'dog_dash_save_v1';
const quotaError = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });

beforeEach(() => {
    g.localStorage = storage;
    storage.clear();
    resetNoticesForTest();
});

test('the first save of a page load does not add Date.now() to play time', () => {
    const manager = new SaveManager();
    manager.save();
    const saved = JSON.parse(storage.getItem(KEY)!);
    assert.ok(saved.stats.totalPlayTime < 5, `totalPlayTime was ${saved.stats.totalPlayTime}`);
});

test('a single save never adds more than ten minutes of play time', () => {
    const manager = new SaveManager();
    (manager as unknown as { lastSaveTime: number }).lastSaveTime = Date.now() - 3 * 3600 * 1000;
    manager.save();
    assert.equal(JSON.parse(storage.getItem(KEY)!).stats.totalPlayTime, 600);
});

test('a save already inflated by the old bug is repaired on load', () => {
    storage.setItem(KEY, JSON.stringify({ version: '1.0', cores: 7, upgrades: {}, stats: { totalPlayTime: 1.78e9, highScore: 99 } }));
    const manager = new SaveManager();
    assert.equal(manager.getStats().totalPlayTime, 0);
    assert.equal(manager.getStats().highScore, 99, 'other stats are kept');
    assert.equal(manager.getCores(), 7);
});

test('unparseable JSON is set aside, not overwritten', () => {
    storage.setItem(KEY, '{"cores": 12, "upgr');
    const manager = new SaveManager();
    assert.equal(storage.getItem(CORRUPT_BACKUP_KEY), '{"cores": 12, "upgr');
    assert.equal(manager.getCores(), 0, 'a fresh save is used');
    assert.deepEqual(manager.getPersistenceStatus(), { write: 'ok', recoveredFromCorruptSave: true });
    manager.save();
    assert.equal(storage.getItem(CORRUPT_BACKUP_KEY), '{"cores": 12, "upgr', 'the backup survives the next save');
    const notice = getActiveNotices().find((n) => n.id === 'save-recovered');
    assert.ok(notice, 'the player is told');
    assert.deepEqual(notice!.actionLabels, ['Download backup']);
});

test('valid JSON that is not a save object counts as corrupt too (null used to throw past the migration)', () => {
    for (const raw of ['null', '[]', '42', '"text"']) {
        storage.clear();
        resetNoticesForTest();
        storage.setItem(KEY, raw);
        const manager = new SaveManager();
        assert.equal(storage.getItem(CORRUPT_BACKUP_KEY), raw, raw);
        assert.equal(manager.getPersistenceStatus().recoveredFromCorruptSave, true, raw);
    }
});

test('a healthy save loads with no notice', () => {
    const first = new SaveManager();
    first.addCores(30);
    const again = new SaveManager();
    assert.equal(again.getCores(), 30);
    assert.deepEqual(getActiveNotices(), []);
    assert.deepEqual(again.getPersistenceStatus(), { write: 'ok', recoveredFromCorruptSave: false });
});

test('blocked storage: play continues in memory and the player is told once', () => {
    g.localStorage = {
        getItem() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
        setItem() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
        removeItem() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    };
    const manager = new SaveManager();
    manager.addCores(5);
    assert.equal(manager.getCores(), 5, 'progress still works in memory');
    assert.equal(manager.save(), false);
    assert.equal(manager.getPersistenceStatus().write, 'unavailable');
    assert.equal(getActiveNotices().filter((n) => n.id === 'save-storage').length, 1);
    manager.hardReset(); // must not throw either
});

test('full storage: save() reports false, the notice offers an export, and recovery clears it', () => {
    const manager = new SaveManager();
    manager.addCores(3);
    let full = true;
    g.localStorage = {
        getItem: (k: string) => storage.getItem(k),
        setItem(k: string, v: string) { if (full) throw quotaError(); storage.setItem(k, v); },
        removeItem: (k: string) => storage.removeItem(k),
    };
    assert.equal(manager.save(), false);
    assert.equal(manager.getPersistenceStatus().write, 'full');
    const notice = getActiveNotices().find((n) => n.id === 'save-storage');
    assert.equal(notice?.kind, 'error');
    assert.deepEqual(notice?.actionLabels, ['Export save']);

    manager.save(); // still full: one notice, not a stack
    assert.equal(getActiveNotices().filter((n) => n.id === 'save-storage').length, 1);

    full = false;
    assert.equal(manager.save(), true);
    assert.equal(manager.getPersistenceStatus().write, 'ok');
    assert.equal(getActiveNotices().find((n) => n.id === 'save-storage'), undefined);
    assert.equal(JSON.parse(storage.getItem(KEY)!).cores, 3, 'the in-memory progress was written once space returned');
});

test('importSave normalizes: a partial import cannot become the live save as-is', () => {
    const manager = new SaveManager();
    const ok = manager.importSave(JSON.stringify({ cores: 9, upgrades: {}, stats: { highScore: 5 } }));
    assert.equal(ok, true);
    assert.equal(manager.getCores(), 9);
    assert.deepEqual(manager.getUnlockedLevels().includes(1), true, 'missing arrays are filled in');
    assert.equal(manager.importSave('null'), false);
    assert.equal(manager.importSave('{"nope":1}'), false);
});
