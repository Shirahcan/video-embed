import type { DailyCall } from '@daily-co/daily-js';

/**
 * A stand-in for Daily's call object, so a TEST call draws the REAL drawn call screen (DrawnStage) with no camera, no
 * microphone and no Daily (Portify audit 2026-12-16: a test call drew only SimulatedCallRoom's bare tiles, so the bar,
 * People, hands, chat, the product's panels, document asks, layouts and pinning could not be reached by a tester or a
 * walk). It answers exactly what the drawn screen asks of a call (`participants`, `on`/`off`, mic and camera toggles,
 * `setUserData`, `sendAppMessage`, `updateParticipant`, devices, input settings) from the simulation's people.
 *
 * What it deliberately cannot do, and says so rather than pretending:
 *  - media: every tile is initials (no tracks), the self tile included;
 *  - other browsers: app messages (chat, hands, reactions, document asks) stay in THIS browser; a second tester's
 *    browser does not hear them. Joins, leaves and the call's end are the simulation's and do reach the product;
 *  - presenting a screen and background effects: refused with a reason the screen shows.
 */

type Handler = (event?: unknown) => void;

export interface SimulatedCallPerson {
  /** The person's id (the product's user id), also their session id in this call. */
  id: string;
  name: string;
  isOwner?: boolean;
}

interface Participant {
  session_id: string;
  user_id: string;
  user_name: string;
  local: boolean;
  owner: boolean;
  audio: boolean;
  video: boolean;
  userData: unknown;
  tracks: { audio: { state: string }; video: { state: string }; screenVideo: { state: string }; screenAudio: { state: string } };
}

const OFF = { state: 'off' };

export class SimulatedDailyCall {
  private handlers = new Map<string, Set<Handler>>();
  private present = new Map<string, Participant>();
  private readonly self: Participant;
  /** What the drawn screen sent out (chat, hands, asks): kept for tests and shown only here. */
  readonly sentMessages: { data: unknown; to: string }[] = [];

  constructor(
    self: SimulatedCallPerson,
    private readonly onRemove?: (personId: string) => void,
  ) {
    this.self = SimulatedDailyCall.participant(self, true);
  }

  /** The people in the call now (the simulation's `present`), the viewer included: joins and leaves become events. */
  setPresent(people: SimulatedCallPerson[]): void {
    const next = new Map(people.filter((p) => p.id !== this.self.session_id).map((p) => [p.id, p]));
    for (const id of [...this.present.keys()]) {
      if (!next.has(id)) {
        const gone = this.present.get(id)!;
        this.present.delete(id);
        this.emit('participant-left', { participant: gone });
      }
    }
    for (const [id, person] of next) {
      if (!this.present.has(id)) {
        const p = SimulatedDailyCall.participant(person, false);
        this.present.set(id, p);
        this.emit('participant-joined', { participant: p });
      }
    }
  }

  /** The call is up: the drawn screen hears it the way it hears Daily's own join. */
  joined(): void {
    this.emit('joined-meeting', { participants: this.participants() });
  }

  participants(): Record<string, Participant> {
    const all: Record<string, Participant> = { local: this.self };
    for (const [id, p] of this.present) all[id] = p;
    return all;
  }

  on(event: string, handler: Handler): this {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
    return this;
  }

  off(event: string, handler: Handler): this {
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  private emit(event: string, payload?: unknown): void {
    for (const h of [...(this.handlers.get(event) ?? [])]) {
      try {
        h(payload);
      } catch {
        /* one listener's fault never stops the others */
      }
    }
  }

  private updatedSelf(): void {
    this.emit('participant-updated', { participant: this.self });
  }

  /** Mic and camera are remembered (the bar's state follows), with no media behind them. */
  setLocalAudio(on: boolean): this {
    this.self.audio = on;
    this.self.tracks.audio = { state: on ? 'interrupted' : 'off' };
    this.updatedSelf();
    return this;
  }

  setLocalVideo(on: boolean): this {
    this.self.video = on;
    this.self.tracks.video = { state: on ? 'interrupted' : 'off' };
    this.updatedSelf();
    return this;
  }

  localAudio(): boolean {
    return this.self.audio;
  }

  localVideo(): boolean {
    return this.self.video;
  }

  setUserData(data: unknown): Promise<void> {
    this.self.userData = data;
    this.updatedSelf();
    return Promise.resolve();
  }

  /** Kept in this browser only (see the class note). */
  sendAppMessage(data: unknown, to: string = '*'): this {
    this.sentMessages.push({ data, to });
    return this;
  }

  /** A host's mute or removal. Removal takes the person out through the simulation (onRemove), like a real eject. */
  updateParticipant(id: string, update: { setAudio?: boolean; eject?: boolean }): this {
    const p = this.present.get(id);
    if (!p) return this;
    if (update.eject) {
      this.onRemove?.(id);
      return this;
    }
    if (update.setAudio === false) {
      p.audio = false;
      p.tracks.audio = OFF;
      this.emit('participant-updated', { participant: p });
    }
    return this;
  }

  enumerateDevices(): Promise<{ devices: MediaDeviceInfo[] }> {
    return Promise.resolve({ devices: [] });
  }

  getInputDevices(): Promise<{ camera: object; mic: object; speaker: object }> {
    return Promise.resolve({ camera: {}, mic: {}, speaker: {} });
  }

  setInputDevicesAsync(): Promise<{ camera: object; mic: object; speaker: object }> {
    return this.getInputDevices();
  }

  getInputSettings(): Promise<object> {
    return Promise.resolve({});
  }

  updateInputSettings(): Promise<object> {
    return Promise.reject(new Error('A test call has no camera or microphone, so effects cannot be applied.'));
  }

  startScreenShare(): void {
    this.emit('nonfatal-error', { type: 'screen-share-error', errorMsg: 'A test call cannot present a screen.' });
  }

  stopScreenShare(): void {}

  /** Read by the effects menu; a test call supports none. */
  static supportedBrowser(): { supportsAudioProcessing: boolean; supportsVideoProcessing: boolean } {
    return { supportsAudioProcessing: false, supportsVideoProcessing: false };
  }

  /** The drawn screen is typed on Daily's call object; this answers the part of it the screen uses. */
  asDailyCall(): DailyCall {
    return this as unknown as DailyCall;
  }

  private static participant(p: SimulatedCallPerson, local: boolean): Participant {
    return {
      // The person's own id: hands, People and tiles key on the session id, and it must match across their visits.
      session_id: p.id,
      user_id: p.id,
      user_name: p.name,
      local,
      owner: Boolean(p.isOwner),
      audio: false,
      video: false,
      userData: undefined,
      tracks: { audio: { ...OFF }, video: { ...OFF }, screenVideo: { ...OFF }, screenAudio: { ...OFF } },
    };
  }
}
