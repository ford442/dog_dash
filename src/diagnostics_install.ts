/**
 * Installs `window.dogDashDiag`. Kept apart from diagnostics.ts so the collector
 * (and what it imports) loads only when somebody asks for a snapshot.
 */
import type { DiagnosticsSnapshot } from './diagnostics';

export function installDiagnostics(): void {
    if (typeof window === 'undefined') return;
    window.dogDashDiag = (): Promise<DiagnosticsSnapshot> => import('./diagnostics').then((m) => m.collectDiagnostics());
}
