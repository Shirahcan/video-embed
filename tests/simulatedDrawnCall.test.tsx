import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const framesMade: unknown[] = [];

// A test call must never touch Daily, drawn or not.
vi.mock('@daily-co/daily-js', () => ({
  default: {
    getCallInstance: () => undefined,
    createFrame: () => {
      framesMade.push(1);
      return {};
    },
    createCallObject: () => {
      framesMade.push(1);
      return {};
    },
  },
}));

import { CallFrame } from '../src/components/CallFrame';
import type { CallSimulation, SimulatedCallEvent } from '../src/components/SimulatedCallRoom';
import { SimulatedDailyCall } from '../src/simulatedCall';
import { useCallDocumentRequests } from '../src/drawnDocRequests';

function simulation(send = vi.fn(async (_e: SimulatedCallEvent) => {})): CallSimulation & { send: typeof send } {
  return {
    self: { id: 'consultant-1', name: 'Amelie Hart', isOwner: true },
    people: [{ id: 'client-1', name: 'Maria Garcia' }],
    send,
  };
}

describe('SimulatedDailyCall (the drawn screen on a test call, audit 2026-12-16)', () => {
  it('turns who is present into the events the drawn screen listens for', () => {
    const call = new SimulatedDailyCall({ id: 'me', name: 'Amelie', isOwner: true });
    const joined = vi.fn();
    const left = vi.fn();
    call.on('participant-joined', joined).on('participant-left', left);

    call.setPresent([{ id: 'me', name: 'Amelie' }, { id: 'c-1', name: 'Maria' }]);
    expect(joined).toHaveBeenCalledTimes(1);
    expect(Object.keys(call.participants())).toEqual(['local', 'c-1']);
    expect(call.participants().local?.owner).toBe(true);

    call.setPresent([{ id: 'me', name: 'Amelie' }]);
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('remembers mic and camera, removes through the simulation, and refuses what a test call cannot do', async () => {
    const removed = vi.fn();
    const call = new SimulatedDailyCall({ id: 'me', name: 'Amelie', isOwner: true }, removed);
    call.setPresent([{ id: 'c-1', name: 'Maria' }]);

    call.setLocalAudio(true);
    expect(call.participants().local?.tracks.audio.state).not.toBe('off');
    call.updateParticipant('c-1', { eject: true });
    expect(removed).toHaveBeenCalledWith('c-1');
    await expect(call.updateInputSettings()).rejects.toThrow(/no camera or microphone/);
  });
});

describe('The test call activity log (owner 2026-12-17: other people chat, react, raise hands, ask for documents)', () => {
  it('shares this browser\'s own chat, reaction, hand, mute and document ask', () => {
    const sent: unknown[] = [];
    const call = new SimulatedDailyCall({ id: 'me', name: 'Amelie', isOwner: true }, undefined, (e) => sent.push(e));
    call.setPresent([{ id: 'c-1', name: 'Maria' }]);

    call.sendAppMessage({ event: 'chat-msg', message: 'Hello Maria', name: 'Amelie' }, '*');
    call.sendAppMessage({ event: 've-reaction', emoji: '👍' }, '*');
    void call.setUserData({ ve_hand: 123 });
    call.setLocalAudio(true);
    call.sendAppMessage({ event: 've-doc-request', id: 'c:i', title: 'Passport' }, 'c-1');
    call.sendAppMessage({ event: 've-muted-by-host' }, 'c-1');

    expect(sent).toEqual([
      { kind: 'chat', data: { text: 'Hello Maria' } },
      { kind: 'reaction', data: { emoji: '👍' } },
      { kind: 'hand_up' },
      { kind: 'unmute' },
      { kind: 'doc_ask', to: 'c-1', data: { id: 'c:i', title: 'Passport' } },
      { kind: 'mute', to: 'c-1' },
    ]);
  });

  it('plays the others\' actions as the events the drawn screen listens for, and skips its own', () => {
    const call = new SimulatedDailyCall({ id: 'me', name: 'Amelie' });
    call.setPresent([{ id: 'c-1', name: 'Maria' }]);
    const messages: unknown[] = [];
    const updates: unknown[] = [];
    call.on('app-message', (e) => messages.push(e)).on('participant-updated', (e) => updates.push(e));

    call.play([
      { seq: 1, kind: 'chat', from: 'c-1', from_name: 'Maria', data: { text: 'Hi!' } },
      { seq: 2, kind: 'hand_up', from: 'c-1' },
      { seq: 3, kind: 'doc_received', from: 'c-1', to: 'me', data: { id: 'c:i', title: 'Passport' } },
      { seq: 4, kind: 'chat', from: 'me', data: { text: 'my own' } },
      { seq: 5, kind: 'mute', from: 'c-1', to: 'me' },
    ]);

    expect(messages).toEqual([
      { data: { event: 'chat-msg', message: 'Hi!', name: 'Maria', room: 'main-room' }, fromId: 'c-1' },
      { data: { event: 've-doc-received', id: 'c:i', title: 'Passport' }, fromId: 'c-1' },
      { data: { event: 've-muted-by-host' }, fromId: 'c-1' },
    ]);
    expect((call.participants()['c-1']?.userData as { ve_hand?: number }).ve_hand).toBeTruthy();
    expect(call.participants().local?.audio).toBe(false);
    expect(updates.length).toBeGreaterThan(0);
  });

  it('catching up sets state only: an old hand stays up, an old chat line is not replayed', () => {
    const call = new SimulatedDailyCall({ id: 'me', name: 'Amelie' });
    call.setPresent([{ id: 'c-1', name: 'Maria' }]);
    const messages: unknown[] = [];
    call.on('app-message', (e) => messages.push(e));

    call.play([{ seq: 1, kind: 'chat', from: 'c-1', data: { text: 'earlier' } }, { seq: 2, kind: 'hand_up', from: 'c-1' }], true);

    expect(messages).toEqual([]);
    expect((call.participants()['c-1']?.userData as { ve_hand?: number }).ve_hand).toBeTruthy();
  });
});

describe('A drawn test call', () => {
  // A desktop browser that can float the call, as a real call needs for the drawn screen.
  const win = window as unknown as Record<string, unknown>;
  beforeEach(() => {
    win.documentPictureInPicture = {};
  });
  afterEach(() => {
    delete win.documentPictureInPicture;
  });

  it('a device that keeps the standard screen for real calls keeps the bare test room too', async () => {
    delete win.documentPictureInPicture;
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);
    await waitFor(() => expect(document.querySelector('.ve-sim__tiles')).not.toBeNull());
  });

  it('draws the real drawn screen (its bar and People) instead of the bare tiles, and never loads Daily', async () => {
    framesMade.length = 0;
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);

    // Joining goes through the product, then the drawn screen is up.
    await waitFor(() => expect(sim.send).toHaveBeenCalledWith({ type: 'joined', person: sim.self }));
    expect(await screen.findByRole('button', { name: /people/i })).toBeTruthy();
    expect(document.querySelector('.ve-sim__tiles')).toBeNull();
    // The Test call panel stays beside it.
    expect(screen.getByRole('button', { name: 'Bring in Maria Garcia' })).toBeTruthy();
    expect(framesMade).toHaveLength(0);
  });

  it('a person brought in from the Test call panel appears on the drawn stage', async () => {
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);
    await screen.findByRole('button', { name: /people/i });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Bring in Maria Garcia' }));
    });
    await waitFor(() => expect(sim.send).toHaveBeenCalledWith({ type: 'joined', person: sim.people[0] }));
    const stage = document.querySelector('.ve-call') as HTMLElement;
    await waitFor(() => expect(within(stage).getAllByText(/Maria Garcia/).length).toBeGreaterThan(0));
  });

  it("a host's Leave offers its two choices by their titles, each described by its detail", async () => {
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);
    // The bar settles (it measures and folds) once the call is up; press Leave after that.
    await screen.findByRole('button', { name: /people in the call/i });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    });
    const leave = await screen.findByRole('menuitem', { name: 'Leave the call' });
    expect(leave.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'End for everyone' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(leave);
    });
    await waitFor(() => expect(sim.send).toHaveBeenCalledWith({ type: 'left', person: sim.self }));
  });

  it('the Test call panel acts as the other person: a message, a reaction and a hand go to the shared log as theirs', async () => {
    const log: Array<Record<string, unknown>> = [];
    const sim = {
      ...simulation(),
      activity: {
        send: vi.fn(async (e: object) => {
          log.push({ ...(e as Record<string, unknown>), seq: log.length + 1 });
        }),
        feed: vi.fn(async (after: number) => ({ entries: log.filter((e) => (e.seq as number) > after) as never, latest: log.length })),
        pollMs: 50,
      },
    };
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);
    await screen.findByRole('button', { name: /people in the call/i });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Bring in Maria Garcia' }));
    });

    fireEvent.change(await screen.findByLabelText('Message from Maria Garcia'), { target: { value: 'Is my passport enough?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send as Maria Garcia' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Maria Garcia reacts 👍' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Maria Garcia raises their hand' }));
    });

    expect(log.map((e) => [e.kind, e.from])).toEqual([['chat', 'client-1'], ['reaction', 'client-1'], ['hand_up', 'client-1']]);
    expect(await screen.findByRole('button', { name: 'Maria Garcia lowers their hand' })).toBeTruthy();
    // The log is read again and again (every 50 ms here): each entry plays ONCE, so the one message is one message.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    fireEvent.click(screen.getByRole('button', { name: /^Chat with everyone/ }));
    expect(await screen.findAllByText('Is my passport enough?')).toHaveLength(1);
  });

  it('the panel follows the call: a hand a walk raised reads as raised, and an ask answered elsewhere goes', async () => {
    const entries: Array<Record<string, unknown>> = [];
    const sim = {
      ...simulation(),
      activity: {
        send: vi.fn(async () => {}),
        feed: vi.fn(async (after: number) => ({ entries: entries.filter((e) => (e.seq as number) > after) as never, latest: entries.length })),
        pollMs: 50,
      },
    };
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn fetchFreshUrl={async () => ''} />);
    await screen.findByRole('button', { name: /people in the call/i });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Bring in Maria Garcia' }));
    });
    expect(await screen.findByRole('button', { name: 'Maria Garcia unmutes' })).toBeTruthy();

    // A walk (server call_event type=hand) raises Maria's hand: the panel offers to lower it.
    entries.push({ seq: 1, kind: 'hand_up', from: 'client-1' });
    expect(await screen.findByRole('button', { name: 'Maria Garcia lowers their hand' })).toBeTruthy();
  });

  it('a document the host asks for in the call is uploaded as the client from the panel, then marked received', async () => {
    const log: Array<Record<string, unknown>> = [];
    const uploadAs = vi.fn(async () => {});
    const sim = {
      ...simulation(),
      uploadAs,
      activity: {
        send: vi.fn(async (e: object) => {
          log.push({ ...(e as Record<string, unknown>), seq: log.length + 1 });
        }),
        feed: vi.fn(async () => ({ entries: [] as never, latest: 0 })),
      },
    };
    // The product's panel, as Portify's "Ask for a document" asks: through the kit's own document requests.
    function AskPassport() {
      const docs = useCallDocumentRequests();
      const client = docs?.people.find((p) => p.name === 'Maria Garcia');
      return <button type="button" onClick={() => client && docs?.ask(client.id, { id: 'c:i', title: 'Passport' })}>Ask for the passport</button>;
    }
    const panels = [{ key: 'docs', label: 'Docs', title: 'Docs', icon: null, render: () => <AskPassport /> }];
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} drawn panels={panels} fetchFreshUrl={async () => ''} />);
    await screen.findByRole('button', { name: /people in the call/i });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Bring in Maria Garcia' }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Docs' }));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Ask for the passport' }));
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Maria Garcia uploads Passport' }));
    });

    expect(uploadAs).toHaveBeenCalledWith(expect.objectContaining({ id: 'client-1' }), { id: 'c:i', title: 'Passport' });
    expect(log.map((e) => [e.kind, e.from, e.to])).toEqual([['doc_ask', 'consultant-1', 'client-1'], ['doc_received', 'client-1', 'consultant-1']]);
    expect(screen.queryByRole('button', { name: 'Maria Garcia uploads Passport' })).toBeNull();
  });

  it('without drawn it keeps the bare simulated room', async () => {
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} fetchFreshUrl={async () => ''} />);
    await waitFor(() => expect(document.querySelector('.ve-sim__tiles')).not.toBeNull());
  });
});
