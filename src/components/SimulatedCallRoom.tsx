import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useCallPresence, type PresenceSender } from '../hooks/useCallPresence';
import type { CallParticipant } from '../hooks/useDailyFrame';
import { initialsOf } from '../initials';
import { cx, useVideoUi } from '../theme';
import type { LeftCallHow } from './CallFrame';
import { DrawnStage, DrawnStageBoundary } from './DrawnStage';
import type { CallPanel } from './DrawnProductPanel';
import type { DocumentUploadHandler } from '../drawnDocRequests';
import { SimulatedDailyCall, type SimActivityEntry, type SimActivityOut } from '../simulatedCall';
import { REACTIONS } from '../drawnHands';

/**
 * A TEST call's room (Portify plan simulated-calendar-video-2026-12-07, phase 10). The service simulates the call
 * (no Daily room exists), so this screen asks for no camera, microphone or WebRTC: a walk or a tester in any
 * browser can hold the call. The person's own Join, Leave and presence are the real code paths; a labelled
 * "Test call" panel brings other people in, ends the call, and adds a scripted transcript or a transcription
 * failure, each through the product's own test endpoint (`simulation.send`), never Daily.
 *
 * ⚠ Every panel button is a real <button> whose accessible name is EXACTLY its text (a walk finds it by role and
 * name), and nothing here is aria-hidden.
 */

export interface SimulatedPerson {
  /** The person's id in the call (the product's user id; the service's participant id). */
  id: string;
  name: string;
  /** A host (Daily's is_owner). */
  isOwner?: boolean;
}

/** The library the service scripts transcripts from (video-service ScriptedTranscripts). */
export const TRANSCRIPT_SCRIPTS = ['consultation', 'short-call', 'one-sided', 'empty', 'long'] as const;
export type TranscriptScript = (typeof TRANSCRIPT_SCRIPTS)[number];

export type SimulatedCallEvent =
  | { type: 'joined' | 'left'; person: SimulatedPerson }
  | { type: 'ended' }
  | { type: 'transcription_failed'; error?: string }
  | { type: 'transcript_ready'; script?: TranscriptScript; lines?: { speaker: string; text: string }[] };

export interface CallSimulation {
  /** This browser's own person. */
  self: SimulatedPerson;
  /** The other people the test panel can bring in (the meeting's invitees). */
  people: SimulatedPerson[];
  /** Post one simulated event to the product's test endpoint; reject with the product's own message. */
  send: (event: SimulatedCallEvent) => Promise<void>;
  /** Who is in the call now (participant ids), polled so two testers in two browsers see each other. */
  present?: () => Promise<string[]>;
  pollMs?: number;
  /**
   * The test call's shared activity log (owner 2026-12-17): what each person does inside the call (chat, reactions,
   * hands, mutes, document asks). `send` records one thing someone did (`from` = whose); `feed` reads what came after a
   * number. With it, every browser on the call and a walk acting as someone see each other; without it, this browser
   * only.
   */
  activity?: {
    send: (entry: SimActivityOut & { from: string; from_name?: string | null }) => Promise<void>;
    feed: (after: number) => Promise<{ entries: SimActivityEntry[]; latest: number }>;
    /** How often the log is read (ms). */
    pollMs?: number;
  };
  /**
   * The Test call panel's "<name> uploads it": store a TEST file for a document asked of that person, through their own
   * upload route (the product's), before it is marked received. Without it the panel only marks it received.
   */
  uploadAs?: (person: SimulatedPerson, request: { id: string; title: string }) => Promise<void>;
}

export interface SimulatedCallRoomProps {
  simulation: CallSimulation;
  /**
   * Draw the REAL drawn call screen (DrawnStage) on a simulated call object (`SimulatedDailyCall`), so a tester or a
   * walk reaches the bar, People, hands, chat, the product's panels, document asks and layouts. Off: the bare tiles.
   */
  drawn?: boolean;
  /** The product's own panels on the drawn screen (as CallFrame's `panels`). */
  panels?: CallPanel[];
  transcribing?: boolean;
  onDocumentUpload?: DocumentUploadHandler;
  uploadMaxBytes?: number;
  presence?: PresenceSender;
  onJoined?: () => void;
  onLeft?: () => void;
  onLeftCall?: (how: LeftCallHow) => void;
  onEnded?: (how: 'by-me' | 'ended') => void;
  onParticipantsChange?: (people: CallParticipant[]) => void;
  overlay?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

type Step = 'joining' | 'in' | 'left' | 'ended';

/** "Maria: Did it arrive?" per line; a line without a speaker is said by the host. */
export function parseTranscriptLines(text: string): { speaker: string; text: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(':');
      return at > 0 ? { speaker: line.slice(0, at).trim(), text: line.slice(at + 1).trim() } : { speaker: 'host', text: line };
    })
    .filter((l) => l.text !== '');
}

export function SimulatedCallRoom({ simulation, drawn = false, panels, transcribing = false, onDocumentUpload, uploadMaxBytes, presence, onJoined, onLeft, onLeftCall, onEnded, onParticipantsChange, overlay, className, style }: SimulatedCallRoomProps) {
  const { labels, classNames } = useVideoUi();
  const [step, setStep] = useState<Step>('joining');
  const [present, setPresent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [script, setScript] = useState<TranscriptScript | 'own'>('consultation');
  const [ownLines, setOwnLines] = useState('');
  const { joinedNow, leftNow } = useCallPresence(presence);
  const simRef = useRef(simulation);
  const handlers = useRef({ onJoined, onLeft, onParticipantsChange });
  useEffect(() => {
    simRef.current = simulation;
    handlers.current = { onJoined, onLeft, onParticipantsChange };
  });

  const everyone = [simulation.self, ...simulation.people.filter((p) => p.id !== simulation.self.id)];
  const nameOf = (id: string) => everyone.find((p) => p.id === id)?.name ?? id;

  // Tell the product who is in, as the Daily frame would on every join and leave.
  useEffect(() => {
    handlers.current.onParticipantsChange?.(
      present.map((id) => ({ id, name: nameOf(id), local: id === simRef.current.self.id, audio: false, video: false })),
    );
    // nameOf reads the latest people through the ref'd simulation; `present` is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [present]);

  const run = useCallback(async (event: SimulatedCallEvent, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await simRef.current.send(event);
      setMessage({ ok: true, text: done });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error && err.message ? err.message : String(err) });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const join = useCallback(async () => {
    setStep('joining');
    const self = simRef.current.self;
    if (await run({ type: 'joined', person: self }, 'You joined the test call.')) {
      setPresent((p) => (p.includes(self.id) ? p : [...p, self.id]));
      setStep('in');
      joinedNow();
      handlers.current.onJoined?.();
    } else {
      setStep('left');
    }
  }, [run, joinedNow]);

  // Arriving on the room joins it, as the Daily frame does.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void join();
  }, [join]);

  // Two testers in two browsers: follow who the product says is in.
  useEffect(() => {
    const poll = simulation.present;
    if (!poll || step !== 'in') return undefined;
    const timer = setInterval(() => {
      poll().then((ids) => setPresent(ids)).catch(() => {});
    }, simulation.pollMs ?? 5000);
    return () => clearInterval(timer);
  }, [simulation.present, simulation.pollMs, step]);

  const leave = async () => {
    const self = simRef.current.self;
    await run({ type: 'left', person: self }, 'You left the test call.');
    setPresent((p) => p.filter((id) => id !== self.id));
    setStep('left');
    leftNow();
    handlers.current.onLeft?.();
    onLeftCall?.('left');
  };

  const bringIn = async (person: SimulatedPerson) => {
    if (await run({ type: 'joined', person }, `${person.name} joined.`)) setPresent((p) => [...p, person.id]);
  };

  const takeOut = async (person: SimulatedPerson) => {
    if (await run({ type: 'left', person }, `${person.name} left.`)) setPresent((p) => p.filter((id) => id !== person.id));
  };

  const endForEveryone = async () => {
    if (await run({ type: 'ended' }, 'The call ended for everyone.')) {
      setPresent([]);
      setStep('ended');
      leftNow();
      onEnded?.('ended');
    }
  };

  const sendTranscript = async () => {
    const lines = script === 'own' ? parseTranscriptLines(ownLines) : [];
    if (script === 'own' && lines.length === 0) {
      setMessage({ ok: false, text: 'Write at least one line, like "Maria: It arrived on Monday."' });
      return;
    }
    const event: SimulatedCallEvent = script === 'own' ? { type: 'transcript_ready', lines } : { type: 'transcript_ready', script };
    if (await run(event, 'The transcript was added.')) setTranscriptOpen(false);
  };

  const others = everyone.filter((p) => p.id !== simulation.self.id);
  const live = step === 'in' || step === 'joining';

  // The drawn screen on a simulated call: one call object for this room, kept in step with who is present.
  const [standard, setStandard] = useState(false);
  const takeOutRef = useRef(takeOut);
  useEffect(() => {
    takeOutRef.current = takeOut;
  });
  const [simCall] = useState(
    () =>
      new SimulatedDailyCall(
        simulation.self,
        (id) => {
          const person = simRef.current.people.find((p) => p.id === id);
          if (person) void takeOutRef.current(person);
        },
        // This browser's own actions go to the shared log (best effort: a failed write never stops the call).
        (entry) => {
          const log = simRef.current.activity;
          if (log) void log.send({ ...entry, from: simRef.current.self.id, from_name: simRef.current.self.name }).catch(() => {});
          // A document asked of someone here can be answered from the Test call panel, as that person.
          if (entry.kind === 'doc_ask' && entry.to && entry.data?.id) {
            const ask = { to: entry.to, id: entry.data.id, title: entry.data.title ?? 'the document' };
            setAsks((a) => (a.some((x) => x.to === ask.to && x.id === ask.id) ? a : [...a, ask]));
          }
        },
      ),
  );

  // The Test call panel acting as the OTHER people (owner 2026-12-17): what they say, react, raise, mute or upload goes to
  // the shared log as theirs, so every browser on the call (this one too) plays it.
  const [asks, setAsks] = useState<{ to: string; id: string; title: string }[]>([]);
  const [hands, setHands] = useState<Record<string, boolean>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // The panel follows the CALL, not only its own presses: a hand or mute set by a walk (server call_event) or another
  // browser, and an ask answered there, show here too (found by the multi-party validation, 2026-12-17).
  useEffect(() => {
    const onUpdated = (event?: unknown) => {
      const p = (event as { participant?: { session_id?: string; audio?: boolean; local?: boolean; userData?: { ve_hand?: number | null } } } | undefined)?.participant;
      if (!p?.session_id || p.local) return;
      const id = p.session_id;
      setHands((h) => (Boolean(h[id]) === Boolean(p.userData?.ve_hand) ? h : { ...h, [id]: Boolean(p.userData?.ve_hand) }));
      setMuted((m) => (Boolean(m[id]) === !p.audio ? m : { ...m, [id]: !p.audio }));
    };
    const onMessage = (event?: unknown) => {
      const e = event as { data?: { event?: string; id?: string }; fromId?: string } | undefined;
      if (e?.data?.event !== 've-doc-received' || !e.fromId || !e.data.id) return;
      const { fromId } = e;
      const doneId = e.data.id;
      setAsks((a) => a.filter((x) => !(x.to === fromId && x.id === doneId)));
    };
    simCall.on('participant-updated', onUpdated).on('app-message', onMessage);
    return () => {
      simCall.off('participant-updated', onUpdated).off('app-message', onMessage);
    };
  }, [simCall]);
  const asPerson = async (person: SimulatedPerson, entry: SimActivityOut, done: string) => {
    const log = simRef.current.activity;
    if (!log) return false;
    setBusy(true);
    setMessage(null);
    try {
      await log.send({ ...entry, from: person.id, from_name: person.name });
      setMessage({ ok: true, text: done });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error && err.message ? err.message : String(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const uploadAs = async (person: SimulatedPerson, ask: { to: string; id: string; title: string }) => {
    const upload = simRef.current.uploadAs;
    setBusy(true);
    setMessage(null);
    try {
      // The product stores a TEST file on that item through the person's own upload route, then it is "received".
      if (upload) await upload(person, { id: ask.id, title: ask.title });
      setAsks((a) => a.filter((x) => !(x.to === ask.to && x.id === ask.id)));
      setBusy(false);
      await asPerson(person, { kind: 'doc_received', to: simRef.current.self.id, data: { id: ask.id, title: ask.title } }, `${person.name} uploaded ${ask.title}.`);
    } catch (err) {
      setBusy(false);
      setMessage({ ok: false, text: err instanceof Error && err.message ? err.message : String(err) });
    }
  };
  // Everyone else's actions, read from the shared log while this browser is in the call. The first read only catches up
  // on state (who has a hand up, who is muted); later ones play each thing as it happens.
  const activityLog = simulation.activity;
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!activityLog || step !== 'in') return undefined;
    let stopped = false;
    // One read at a time, and each entry played once: a slow read overlapping the next tick used to play the same
    // chat line twice (found by the multi-party validation, 2026-12-17).
    let reading = false;
    const read = () => {
      if (reading) return;
      reading = true;
      const after = seen.current ?? 0;
      activityLog
        .feed(after)
        .then(({ entries, latest }) => {
          if (stopped) return;
          const catchUp = seen.current === null;
          const floor = seen.current ?? 0;
          simCall.play(entries.filter((e) => e.seq > floor), catchUp);
          seen.current = Math.max(latest, floor, ...entries.map((e) => e.seq));
        })
        .catch(() => {})
        .finally(() => {
          reading = false;
        });
    };
    read();
    const timer = setInterval(read, activityLog.pollMs ?? 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [activityLog, simCall, step]);
  const presentKey = present.join('|');
  useEffect(() => {
    simCall.setPresent(present.map((id) => everyone.find((p) => p.id === id)).filter((p): p is SimulatedPerson => Boolean(p)));
    // `everyone` is rebuilt each render; who is present is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simCall, presentKey]);
  useEffect(() => {
    if (step === 'in') simCall.joined();
  }, [simCall, step]);
  const drawnUp = drawn && !standard && step === 'in';

  return (
    <div className={cx('ve-call ve-sim', className)} style={style} data-test-call="true">
      <div className="ve-stage ve-sim__stage">
        <span className="ve-pill ve-sim__badge">Test call</span>
        {step === 'ended' || step === 'left' ? (
          <div className="ve-overlay">
            <p>{step === 'ended' ? labels.callEnded : labels.drawnYouLeft}</p>
            {step === 'left' && (
              <button type="button" className={cx('ve-btn ve-btn--primary', classNames.button, classNames.buttonPrimary)} onClick={() => void join()} disabled={busy}>
                {labels.rejoin}
              </button>
            )}
          </div>
        ) : drawnUp ? (
          <DrawnStageBoundary onCrash={() => setStandard(true)}>
            <DrawnStage
              call={simCall.asDailyCall()}
              onLeave={() => void leave()}
              onEndForEveryone={simulation.self.isOwner ? () => void endForEveryone() : undefined}
              onUseStandard={() => setStandard(true)}
              panels={panels}
              transcribing={transcribing}
              onDocumentUpload={onDocumentUpload}
              uploadMaxBytes={uploadMaxBytes}
            />
          </DrawnStageBoundary>
        ) : (
          <ul className="ve-sim__tiles">
            {present.map((id) => (
              <li key={id} className="ve-sim__tile">
                <span className="ve-sim__initials" aria-hidden="true">{initialsOf(nameOf(id))}</span>
                <span className="ve-sim__name">{nameOf(id)}{id === simulation.self.id ? ' (you)' : ''}</span>
              </li>
            ))}
          </ul>
        )}
        {overlay}
        {live && !drawnUp && (
          <div className="ve-sim__bar">
            <button type="button" className={cx('ve-btn', classNames.button)} onClick={() => void leave()} disabled={busy || step !== 'in'}>
              {labels.drawnLeave}
            </button>
          </div>
        )}
      </div>

      <section className="ve-sim__panel" aria-labelledby="ve-sim-panel-title">
        <h3 id="ve-sim-panel-title" className="ve-sim__title">Test call</h3>
        <p className="ve-hint">Nothing here reaches a real video service. Each button is what would happen in a real call.</p>
        <div className="ve-sim__actions">
          {others.map((p) =>
            present.includes(p.id) ? (
              <button key={p.id} type="button" className={cx('ve-btn', classNames.button)} onClick={() => void takeOut(p)} disabled={busy || step === 'ended'}>
                {`${p.name} leaves`}
              </button>
            ) : (
              <button key={p.id} type="button" className={cx('ve-btn', classNames.button)} onClick={() => void bringIn(p)} disabled={busy || step === 'ended'}>
                {`Bring in ${p.name}`}
              </button>
            ),
          )}
          <button type="button" className={cx('ve-btn', classNames.button)} onClick={() => void endForEveryone()} disabled={busy || step === 'ended'}>
            End the call for everyone
          </button>
          <button type="button" className={cx('ve-btn', classNames.button)} onClick={() => setTranscriptOpen((o) => !o)} disabled={busy}>
            Add a transcript
          </button>
          <button type="button" className={cx('ve-btn', classNames.button)} onClick={() => void run({ type: 'transcription_failed' }, 'Transcription was marked as failed.')} disabled={busy || step === 'ended'}>
            Transcription fails
          </button>
        </div>

        {/* What the other people do inside the call (owner 2026-12-17), when the product passes the shared log. */}
        {simulation.activity && step === 'in'
          ? others
              .filter((p) => present.includes(p.id))
              .map((p) => {
                const draftId = `ve-sim-say-${p.id}`;
                const theirAsks = asks.filter((a) => a.to === p.id);
                return (
                  <section key={p.id} className="ve-sim__person" aria-label={`As ${p.name}`}>
                    <h4 className="ve-sim__title">{`As ${p.name}`}</h4>
                    <label className="ve-picker__label" htmlFor={draftId}>{`Message from ${p.name}`}</label>
                    <input
                      id={draftId}
                      className="ve-select"
                      value={drafts[p.id] ?? ''}
                      onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                    />
                    <div className="ve-sim__actions">
                      <button
                        type="button"
                        className={cx('ve-btn', classNames.button)}
                        disabled={busy || (drafts[p.id] ?? '').trim() === ''}
                        onClick={() =>
                          void asPerson(p, { kind: 'chat', data: { text: (drafts[p.id] ?? '').trim() } }, `${p.name} sent a message.`).then((ok) => {
                            if (ok) setDrafts((d) => ({ ...d, [p.id]: '' }));
                          })
                        }
                      >
                        {`Send as ${p.name}`}
                      </button>
                      {REACTIONS.map((emoji) => (
                        <button key={emoji} type="button" className={cx('ve-btn', classNames.button)} disabled={busy} aria-label={`${p.name} reacts ${emoji}`}
                          onClick={() => void asPerson(p, { kind: 'reaction', data: { emoji } }, `${p.name} reacted ${emoji}.`)}
                        >
                          {emoji}
                        </button>
                      ))}
                      <button type="button" className={cx('ve-btn', classNames.button)} disabled={busy}
                        onClick={() => {
                          const up = !hands[p.id];
                          void asPerson(p, { kind: up ? 'hand_up' : 'hand_down' }, up ? `${p.name} raised their hand.` : `${p.name} lowered their hand.`).then((ok) => {
                            if (ok) setHands((h) => ({ ...h, [p.id]: up }));
                          });
                        }}
                      >
                        {hands[p.id] ? `${p.name} lowers their hand` : `${p.name} raises their hand`}
                      </button>
                      <button type="button" className={cx('ve-btn', classNames.button)} disabled={busy}
                        onClick={() => {
                          // A simulated person joins with no sound (no media), so they start muted, as their tile shows.
                          const off = !(muted[p.id] ?? true);
                          void asPerson(p, { kind: off ? 'mute' : 'unmute' }, off ? `${p.name} muted.` : `${p.name} unmuted.`).then((ok) => {
                            if (ok) setMuted((m) => ({ ...m, [p.id]: off }));
                          });
                        }}
                      >
                        {(muted[p.id] ?? true) ? `${p.name} unmutes` : `${p.name} mutes`}
                      </button>
                      {theirAsks.map((a) => (
                        <button key={a.id} type="button" className={cx('ve-btn ve-btn--primary', classNames.button, classNames.buttonPrimary)} disabled={busy}
                          onClick={() => void uploadAs(p, a)}
                        >
                          {`${p.name} uploads ${a.title}`}
                        </button>
                      ))}
                    </div>
                  </section>
                );
              })
          : null}

        {transcriptOpen && (
          <div className="ve-sim__transcript">
            <label className="ve-picker__label" htmlFor="ve-sim-script">Transcript script</label>
            <select id="ve-sim-script" className="ve-select" value={script} onChange={(e) => setScript(e.target.value as TranscriptScript | 'own')}>
              {TRANSCRIPT_SCRIPTS.map((s) => <option key={s} value={s}>{s}</option>)}
              <option value="own">Write my own lines</option>
            </select>
            {script === 'own' && (
              <>
                <label className="ve-picker__label" htmlFor="ve-sim-lines">Lines (one per line, &quot;Name: what they said&quot;)</label>
                <textarea id="ve-sim-lines" className="ve-select ve-sim__lines" rows={5} value={ownLines} onChange={(e) => setOwnLines(e.target.value)} />
              </>
            )}
            <button type="button" className={cx('ve-btn ve-btn--primary', classNames.button, classNames.buttonPrimary)} onClick={() => void sendTranscript()} disabled={busy}>
              Send transcript
            </button>
          </div>
        )}

        {message && (
          <p role="status" className={cx('ve-hint', message.ok ? 've-hint--ok' : 've-hint--warn')}>{message.text}</p>
        )}
      </section>
    </div>
  );
}
