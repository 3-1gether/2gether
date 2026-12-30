/** What the Android or iOS app offers the page (docs/calls-api.md, app bridge). Each function came with
 *  some version of the app, and iPhones don't have them all: call them as `n.ring?.(id)`. */
interface TwogetherNative {
    appVersion?(): string;
    registerPush?(server: string, session: string): void;
    unregisterPush?(): void;
    signedOut?(): void;
    callState?(state: 'incall' | 'idle', video: boolean): void;
    /** How the phone rings, as JSON; empty if the app didn't take the call. */
    ring?(id: string): string;
    sayCaller?(id: string, name: string, from: string): void;
    saysCaller?(): boolean;
    setSayCaller?(on: boolean): void;
    /** "on", "off", or "" on a phone without a light. */
    ringFlash?(): string;
    setRingFlash?(on: boolean): void;
    setNight?(from: number, to: number): void;
    stopRinging?(): void;
    incomingOver?(id: string): void;
    audioRoutes?(): void;
    setAudioRoute?(id: string): void;
    startScreenShare?(): void;
    startScreenShareWithChoice?(): void;
    setSharingPip?(on: boolean): void;
    stopScreenShare?(): void;
    onScreen?(): boolean;
    cameraFree?(): boolean;
    canDrawOnScreen?(): boolean;
    allowDrawOnScreen?(): void;
    drawOnScreen?(points: string, start: boolean): boolean;
    setSimple?(on: boolean): void;
    setLanguage?(lang: string): void;
    setTheme?(theme: string): void;
    watchBattery?(): void;
}

interface Window {
    TwogetherNative?: TwogetherNative;
    /** The commit the page is from (/version.js). */
    COMMIT?: string;
    /** i18n.ts, which the back office doesn't have. */
    translatePage?(root?: Element): void;
}

/** Chromium's, not in TypeScript's own list of what browsers have. */
interface BatteryManager extends EventTarget {
    readonly charging: boolean;
    readonly level: number;
    onlevelchange: (() => void) | null;
    onchargingchange: (() => void) | null;
}

interface Navigator {
    getBattery?(): Promise<BatteryManager>;
}

interface MediaTrackCapabilities {
    torch?: boolean;
}

interface MediaTrackConstraintSet {
    torch?: boolean;
}
