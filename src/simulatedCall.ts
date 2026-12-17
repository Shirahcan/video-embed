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
 *  - other browsers: since 2026-12-17 chat, reactions, hands, mutes and document asks go through the test call's
 *    activity log when the product passes one (`onActivity` out, {@link SimulatedDailyCall.play} in), so a second tester's
 *    browser, or a walk acting as someone, sees them. Without a log they stay in THIS browser, as before;
 *  - presenting a screen and background effects: refused with a reason the screen shows.
 */

type Handler = (event?: unknown) => void;

/** Something a person did in a TEST call, as the service's activity log keeps it (video-service TestActivityController). */
export type SimActivityKind = 'chat' | 'reaction' | 'hand_up' | 'hand_down' | 'mute' | 'unmute' | 'doc_ask' | 'doc_received';

export interface SimActivityOut {
  kind: SimActivityKind;
  /** Whom it is for (a lowered hand, a host's mute, a document asked or received); absent = everyone. */
  to?: string | null;
  data?: { text?: string; emoji?: string; id?: string; title?: string };
}

export interface SimActivityEntry extends SimActivityOut {
  seq: number;
  from: string;
  from_name?: string | null;
}

/** The drawn screen's own app messages (drawnChat, drawnHands, drawnDocRequests, hostControls). */
const CHAT = 'chat-msg';
const REACTION = 've-reaction';
const LOWER_HAND = 've-hand-lower';
const MUTED_BY_HOST = 've-muted-by-host';
const DOC_REQUEST = 've-doc-request';
const DOC_RECEIVED = 've-doc-received';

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
    /** Where this browser's own actions go (the test call's shared activity log); without it they stay here. */
    private readonly onActivity?: (entry: SimActivityOut) => void,
  ) {
    this.self = SimulatedDailyCall.participant(self, true);
  }

  private share(entry: SimActivityOut): void {
    try {
      this.onActivity?.(entry);
    } catch {
      /* the log is best effort: the call itself goes on */
    }
  }

  /**
   * Play what the OTHER people on the test call did (owner 2026-12-17: two testers in two browsers, or a walk acting as
   * someone, see each other's chat, reactions, hands, mutes and document asks). Each entry becomes the event the drawn
   * screen already listens for. `catchUp`: entries from before this browser joined only set state (a raised hand, a
   * mute); a chat line or a reaction from then is not replayed, as Daily does not replay them either.
   */
  play(entries: SimActivityEntry[], catchUp = false): void {
    const me = this.self.session_id;
    for (const e of entries) {
      if (e.from === me) continue;
      const data = e.data ?? {};
      const forMe = e.to === me;
      switch (e.kind) {
        case 'chat':
          if (!catchUp) this.emit('app-message', { data: { event: CHAT, message: data.text ?? '', name: e.from_name ?? '', room: 'main-room' }, fromId: e.from });
          break;
        case 'reaction':
          if (!catchUp) this.emit('app-message', { data: { event: REACTION, emoji: data.emoji }, fromId: e.from });
          break;
        case 'hand_up':
        case 'hand_down': {
          // Someone lowering MY hand (a host), or a person raising or lowering their own.
          if (forMe && e.kind === 'hand_down') {
            if (!catchUp) this.emit('app-message', { data: { event: LOWER_HAND }, fromId: e.from });
            break;
          }
          const who = e.to ? this.present.get(e.to) : this.present.get(e.from);
          if (who) {
            who.userData = { ve_hand: e.kind === 'hand_up' ? Date.now() : null };
            this.emit('participant-updated', { participant: who });
          }
          break;
        }
        case 'mute':
        case 'unmute': {
          if (forMe && e.kind === 'mute') {
            if (!catchUp) this.emit('app-message', { data: { event: MUTED_BY_HOST }, fromId: e.from });
            this.setLocalAudio(false);
            break;
          }
          const who = this.present.get(e.to ?? e.from);
          if (who) {
            who.audio = e.kind === 'unmute';
            who.tracks.audio = e.kind === 'unmute' ? { state: 'interrupted' } : { ...OFF };
            this.emit('participant-updated', { participant: who });
          }
          break;
        }
        case 'doc_ask':
          if (forMe && !catchUp) this.emit('app-message', { data: { event: DOC_REQUEST, id: data.id, title: data.title }, fromId: e.from });
          break;
        case 'doc_received':
          if (forMe && !catchUp) this.emit('app-message', { data: { event: DOC_RECEIVED, id: data.id, title: data.title }, fromId: e.from });
          break;
      }
    }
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
    const changed = this.self.audio !== on;
    this.self.audio = on;
    this.self.tracks.audio = { state: on ? 'interrupted' : 'off' };
    this.updatedSelf();
    if (changed) this.share({ kind: on ? 'unmute' : 'mute' });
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
    const before = (this.self.userData as { ve_hand?: number | null } | undefined)?.ve_hand ?? null;
    this.self.userData = data;
    this.updatedSelf();
    const after = (data as { ve_hand?: number | null } | undefined)?.ve_hand ?? null;
    if (Boolean(before) !== Boolean(after)) this.share({ kind: after ? 'hand_up' : 'hand_down' });
    return Promise.resolve();
  }

  /** Kept here, and shared through the test call's activity log so the other browsers on the call see it. */
  sendAppMessage(data: unknown, to: string = '*'): this {
    this.sentMessages.push({ data, to });
    const d = (data ?? {}) as { event?: string; message?: string; emoji?: string; id?: string; title?: string };
    const target = to === '*' ? null : to;
    switch (d.event) {
      case CHAT:
        if (typeof d.message === 'string' && d.message.trim() !== '') this.share({ kind: 'chat', data: { text: d.message } });
        break;
      case REACTION:
        if (d.emoji) this.share({ kind: 'reaction', data: { emoji: d.emoji } });
        break;
      case LOWER_HAND:
        if (target) this.share({ kind: 'hand_down', to: target });
        break;
      case MUTED_BY_HOST:
        if (target) this.share({ kind: 'mute', to: target });
        break;
      case DOC_REQUEST:
        if (target && d.id) this.share({ kind: 'doc_ask', to: target, data: { id: d.id, title: d.title } });
        break;
      case DOC_RECEIVED:
        if (target && d.id) this.share({ kind: 'doc_received', to: target, data: { id: d.id, title: d.title } });
        break;
    }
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
      p.tracks.audio = { ...OFF };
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
