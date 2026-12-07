import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dailyLoaded = vi.fn();
const framesMade: unknown[] = [];

// Any use of Daily in a test call is a failure: record it.
vi.mock('@daily-co/daily-js', () => {
  dailyLoaded();
  return {
    default: {
      getCallInstance: () => undefined,
      createFrame: () => {
        const f = { on() { return f; }, join: async () => {}, destroy: async () => {}, participants: () => ({}) };
        framesMade.push(f);
        return f;
      },
    },
  };
});

import { CallFrame } from '../src/components/CallFrame';
import { parseTranscriptLines, type CallSimulation, type SimulatedCallEvent } from '../src/components/SimulatedCallRoom';

function simulation(send = vi.fn(async (_e: SimulatedCallEvent) => {})): CallSimulation & { send: typeof send } {
  return {
    self: { id: 'consultant-1', name: 'Amelie Hart', isOwner: true },
    people: [{ id: 'client-1', name: 'Maria Garcia' }],
    send,
  };
}

describe('SimulatedCallRoom (a test call)', () => {
  beforeEach(() => {
    framesMade.length = 0;
  });

  it('joins through the product, sends presence and never makes a Daily frame', async () => {
    const sim = simulation();
    const presence = vi.fn(async () => {});
    const onJoined = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/portify-test-m-1?t=sim.x.y" simulation={sim} presence={presence} onJoined={onJoined} />);

    await waitFor(() => expect(onJoined).toHaveBeenCalled());
    expect(sim.send).toHaveBeenCalledWith({ type: 'joined', person: sim.self });
    expect(presence).toHaveBeenCalledWith('join');
    expect(framesMade).toHaveLength(0);
    expect(screen.getByText('Amelie Hart (you)')).toBeTruthy();
  });

  it('names each test button exactly, and each sends its event', async () => {
    const sim = simulation();
    render(<CallFrame url="https://x/r?t=s" simulation={sim} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Bring in Maria Garcia' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Bring in Maria Garcia' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Maria Garcia leaves' })).toBeTruthy());
    expect(sim.send).toHaveBeenLastCalledWith({ type: 'joined', person: { id: 'client-1', name: 'Maria Garcia' } });

    fireEvent.click(screen.getByRole('button', { name: 'Maria Garcia leaves' }));
    await waitFor(() => expect(sim.send).toHaveBeenLastCalledWith({ type: 'left', person: { id: 'client-1', name: 'Maria Garcia' } }));

    fireEvent.click(screen.getByRole('button', { name: 'Transcription fails' }));
    await waitFor(() => expect(sim.send).toHaveBeenLastCalledWith({ type: 'transcription_failed' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add a transcript' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send transcript' }));
    await waitFor(() => expect(sim.send).toHaveBeenLastCalledWith({ type: 'transcript_ready', script: 'consultation' }));

    const onEnded = vi.fn();
    expect(onEnded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'End the call for everyone' }));
    await waitFor(() => expect(sim.send).toHaveBeenLastCalledWith({ type: 'ended' }));
  });

  it("shows the product's refusal instead of pretending", async () => {
    const send = vi.fn(async (e: SimulatedCallEvent) => {
      if (e.type === 'transcription_failed') throw new Error('Nobody is in the call to transcribe.');
    });
    render(<CallFrame url="https://x/r?t=s" simulation={simulation(send)} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Transcription fails' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Transcription fails' }));
    expect(await screen.findByText('Nobody is in the call to transcribe.')).toBeTruthy();
  });

  it('reads written lines as speaker and text', () => {
    expect(parseTranscriptLines('Maria: It arrived.\n\nDid it?')).toEqual([
      { speaker: 'Maria', text: 'It arrived.' },
      { speaker: 'host', text: 'Did it?' },
    ]);
  });

  it('a real room still makes the Daily frame', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=W" />);
    await waitFor(() => expect(framesMade).toHaveLength(1));
  });
});
