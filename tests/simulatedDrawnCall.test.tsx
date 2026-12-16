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

  it('without drawn it keeps the bare simulated room', async () => {
    const sim = simulation();
    render(<CallFrame url="https://shirah.daily.co/test-room" simulation={sim} fetchFreshUrl={async () => ''} />);
    await waitFor(() => expect(document.querySelector('.ve-sim__tiles')).not.toBeNull());
  });
});
