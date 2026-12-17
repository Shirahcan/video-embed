/**
 * Which call screen a person gets: the one WE draw (Daily's call object, the floating window) or
 * Daily Prebuilt. Decided by what the device can do, never by role: every product and every role
 * reads the same answer on the same browser.
 *
 * Drawn when ALL hold:
 * - the product allows it (its own gate);
 * - the browser can make a call at all (WebRTC and camera / microphone access), as Daily's call
 *   object needs: desktop Chrome, Edge, Firefox and Safari, and Safari on iPhone / iPad and Chrome
 *   on Android;
 * - the person has not chosen the standard screen on this device ("Use the standard call screen").
 *
 * The floating window (Document Picture-in-Picture, desktop Chrome / Edge today) is an EXTRA where
 * the browser has it, never a condition (owner 2026-12-17: "we shouldn't disable the entire thing
 * just because the floating call window cannot be activated"). Elsewhere the Pop out button and the
 * auto-float setting simply are not offered, and Present is offered only where screen sharing works.
 *
 * Anything else gets Prebuilt, which is also where every drawn-screen failure falls back to.
 */
export type CallScreen = 'drawn' | 'prebuilt';

/** Remembered per device (localStorage): the person chose the standard screen. */
export const STANDARD_SCREEN_KEY = 've_call_screen';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The person asked for the standard call screen on this device. */
export function preferStandardScreen(): void {
  try {
    storage()?.setItem(STANDARD_SCREEN_KEY, 'standard');
  } catch {
    /* storage full or blocked: the choice simply is not remembered */
  }
}

/**
 * Your own video is shown as in a mirror by default (as Meet, Zoom, Teams and Daily do); everyone
 * else always sees you the right way round. "Mirror my video" turns it off, remembered per device.
 */
export const MIRROR_SELF_KEY = 've_mirror_self';

export function prefersMirroredSelf(): boolean {
  try {
    return storage()?.getItem(MIRROR_SELF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setMirroredSelf(on: boolean): void {
  try {
    if (on) storage()?.removeItem(MIRROR_SELF_KEY);
    else storage()?.setItem(MIRROR_SELF_KEY, 'off');
  } catch {
    /* blocked: the choice lasts for this call only */
  }
}

/** Forget the choice (the drawn screen is offered again where the device allows it). */
export function clearStandardScreenPreference(): void {
  try {
    storage()?.removeItem(STANDARD_SCREEN_KEY);
  } catch {
    /* blocked */
  }
}

export function prefersStandardScreen(): boolean {
  try {
    return storage()?.getItem(STANDARD_SCREEN_KEY) === 'standard';
  } catch {
    return false;
  }
}

/** A phone or tablet: a touch-only pointer, or a mobile user agent. */
export function isHandheld(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent ?? '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  try {
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
    const fine = window.matchMedia?.('(any-pointer: fine)')?.matches ?? false;
    return coarse && !fine;
  } catch {
    return false;
  }
}

export function canFloatDrawnCall(): boolean {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
}

/** The browser can make a call: WebRTC plus camera / microphone access (what Daily's call object runs on). */
export function canMakeCall(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return typeof (window as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection === 'function'
    && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

export function chooseCallScreen(drawnAllowed: boolean): CallScreen {
  if (!drawnAllowed || typeof window === 'undefined') return 'prebuilt';
  if (!canMakeCall() || prefersStandardScreen()) return 'prebuilt';
  return 'drawn';
}

/**
 * Daily's call object ignores a pass left inside the URL (`?t=`) and puts the person in the room's
 * lobby instead, where nobody can see them (P1 spike, 2026-11-26). The drawn screen therefore always
 * joins with the room address and the pass apart.
 */
export function splitJoinUrl(url: string): { url: string; token: string | null } {
  try {
    const u = new URL(url);
    const token = u.searchParams.get('t');
    u.searchParams.delete('t');
    return { url: u.toString(), token };
  } catch {
    return { url, token: null };
  }
}
