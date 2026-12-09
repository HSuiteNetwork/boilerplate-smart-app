import { Injectable } from '@angular/core';

/**
 * Standalone bridge. The widget calls haptic feedback on tx lifecycle. In the dApp
 * shell haptics are cosmetic; this is a safe no-op (a Capacitor Haptics
 * implementation can replace it later without touching the widget).
 */
@Injectable({ providedIn: 'root' })
export class HapticsService {
  success(): void {}
  error(): void {}
  light(): void {}
  medium(): void {}
}
