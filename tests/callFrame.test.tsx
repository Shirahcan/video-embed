import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event?: unknown) => void;

/** A stand-in for a Daily frame: records joins, lets a test fire Daily's events. */
class FakeFrame {
  handlers = new Map<string, Handler>();
  joins: string[] = [];
  names: Array<string | undefined> = [];
  waitingList: Record<string, { id: string; name: string }> = {};
  updates: Array<Record<string, { grantRequestedAccess: boolean }>> = [];
  on(event: string, handler: Handler) {
    this.handlers.set(event, handler);
    return this;
  }
  emit(event: string, payload?: unknown) {
    this.handlers.get(event)?.(payload);
  }
  quiet: boolean[] = [];
  async join({ url, userName, startAudioOff }: { url: string; userName?: string; startAudioOff?: boolean }) {
    this.joins.push(url);
    this.names.push(userName);
    this.quiet.push(Boolean(startAudioOff));
  }
  left = 0;
  people: Record<string, unknown> = {};
  async leave() {
    this.left += 1;
    this.emit('left-meeting');
  }
  async destroy() {}
  participants() {
    return this.people;
  }
  waitingParticipants() {
    return this.waitingList;
  }
  async updateWaitingParticipants(u: Record<string, { grantRequestedAccess: boolean }>) {
    this.updates.push(u);
    return { ids: Object.keys(u) };
  }
  async setInputDevicesAsync() {}
}

const frames: FakeFrame[] = [];

vi.mock('@daily-co/daily-js', () => ({
  default: {
    getCallInstance: () => undefined,
    createFrame: () => {
      const f = new FakeFrame();
      frames.push(f);
      return f;
    },
  },
}));

import { CallFrame } from '../src/components/CallFrame';
import { TranscriptionNotice } from '../src/components/TranscriptionNotice';
import { VideoUiProvider } from '../src/theme';

const latest = () => frames[frames.length - 1]!;

describe('CallFrame', () => {
  beforeEach(() => {
    frames.length = 0;
    window.localStorage.clear();
  });

  it('asks someone alone in the call for 15 minutes whether to keep waiting or leave', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<CallFrame url="https://shirah.daily.co/room?t=W" onEndForEveryone={async () => {}} />);
      await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=W']));
      latest().people = { local: { session_id: 'me', local: true } };
      act(() => latest().emit('joined-meeting'));

      act(() => vi.advanceTimersByTime(14 * 60_000));
      expect(screen.queryByText('You have been the only one here for 15 minutes')).toBeNull();
      act(() => vi.advanceTimersByTime(60_000 + 10));
      expect(screen.getByText('You have been the only one here for 15 minutes')).toBeTruthy();

      // Keep waiting: asked again only after another 15 minutes.
      act(() => screen.getByRole('button', { name: 'Keep waiting' }).click());
      expect(screen.queryByText('You have been the only one here for 15 minutes')).toBeNull();
      act(() => vi.advanceTimersByTime(15 * 60_000 + 10));
      expect(screen.getByText('You have been the only one here for 15 minutes')).toBeTruthy();

      // Leave: they leave the call, and a host is not asked "is the call over?" about an empty call.
      await act(async () => screen.getByRole('button', { name: 'Leave the call' }).click());
      expect(latest().left).toBe(1);
      expect(screen.queryByText('You left the call. Is it over?')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never asks while someone else is in the call, and restarts the wait when they go', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<CallFrame url="https://shirah.daily.co/room?t=X" />);
      await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=X']));
      latest().people = { local: {}, other: {} };
      act(() => latest().emit('joined-meeting'));
      act(() => vi.advanceTimersByTime(20 * 60_000));
      expect(screen.queryByText(/only one here/)).toBeNull();

      latest().people = { local: {} };
      act(() => latest().emit('participant-left'));
      act(() => vi.advanceTimersByTime(14 * 60_000));
      expect(screen.queryByText(/only one here/)).toBeNull();
      act(() => vi.advanceTimersByTime(60_000 + 10));
      expect(screen.getByText(/only one here/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('joins a passless room under the name a guest typed, so the host sees it on the knock', async () => {
    render(<CallFrame url="https://shirah.daily.co/room" userName="Ana Ruiz" />);
    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room']));
    expect(latest().names).toEqual(['Ana Ruiz']);
  });

  it('shows the running call clock only once joined, from the shared start', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=A" startedAt={new Date(Date.now() - 125_000).toISOString()} />);
    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=A']));
    expect(screen.queryByRole('timer')).toBeNull();
    act(() => latest().emit('joined-meeting'));
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('Call time 2:05');
  });

  it('keeps the call clock through a leave and a rejoin', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<CallFrame url="https://shirah.daily.co/room?t=B" />);
      await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=B']));
      act(() => latest().emit('joined-meeting'));
      act(() => { vi.advanceTimersByTime(90_000); });
      act(() => latest().emit('left-meeting'));
      expect(screen.queryByRole('timer')).toBeNull();
      act(() => latest().emit('joined-meeting'));
      expect(screen.getByRole('timer').getAttribute('aria-label')).toMatch(/^Call time 1:3\d$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('repairs an expired room once by itself and rejoins on the fresh URL', async () => {
    const fetchFreshUrl = vi.fn().mockResolvedValue('https://shirah.daily.co/room?t=NEW');
    const onFailure = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=OLD" fetchFreshUrl={fetchFreshUrl} onFailure={onFailure} />);

    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=OLD']));
    act(() => latest().emit('error', { errorMsg: 'Meeting has ended', error: { type: 'exp-room', msg: 'Meeting has ended' } }));

    await waitFor(() => expect(fetchFreshUrl).toHaveBeenCalledWith('room-expired'));
    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=NEW']));
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ kind: 'room-expired' }), 'repaired');
  });

  it('offers a backup Google Meet once the room could not be fixed, and opens it', async () => {
    const fetchFreshUrl = vi.fn().mockRejectedValue(new Error('down'));
    const switchTo = vi.fn().mockResolvedValue('https://meet.google.com/bak-kupm-eet');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<CallFrame url="https://shirah.daily.co/room?t=OLD" fetchFreshUrl={fetchFreshUrl} backup={{ switchTo }} />);

    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=OLD']));
    expect(screen.queryByRole('button', { name: 'Switch to a backup Google Meet' })).toBeNull();
    act(() => latest().emit('error', { errorMsg: 'Meeting has ended', error: { type: 'exp-room', msg: 'Meeting has ended' } }));

    const button = await screen.findByRole('button', { name: 'Switch to a backup Google Meet' });
    act(() => button.click());
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://meet.google.com/bak-kupm-eet', '_blank', 'noopener,noreferrer'));
    expect(switchTo).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Everyone in this call has been sent this link.')).toBeTruthy();
    open.mockRestore();
  });

  it('tells someone whose call still works that it moved to a backup meeting', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=A" backup={{ switchTo: vi.fn(), url: 'https://meet.google.com/bak-kupm-eet' }} />);
    expect(await screen.findByText('This call moved to a backup Google Meet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open the backup Google Meet' })).toBeTruthy();
  });

  it('reads a plain-object join() rejection and reports a failure once', async () => {
    const onFailure = vi.fn();
    const proto = FakeFrame.prototype as unknown as { join: (o: { url: string }) => Promise<void> };
    const original = proto.join;
    proto.join = async function (this: FakeFrame) {
      this.emit('error', { errorMsg: 'Meeting has ended', error: { type: 'exp-room', msg: 'Meeting has ended' } });
      throw { errorMsg: 'Meeting has ended', error: { type: 'exp-room', msg: 'Meeting has ended' } };
    };
    try {
      render(<CallFrame url="https://shirah.daily.co/room?t=A" onFailure={onFailure} />);
      await waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
      expect(onFailure.mock.calls[0]?.[0]).toEqual({ kind: 'room-expired', message: 'Meeting has ended' });
    } finally {
      proto.join = original;
    }
  });

  it('never auto-rejoins someone a host removed', async () => {
    const fetchFreshUrl = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=A" fetchFreshUrl={fetchFreshUrl} />);
    await waitFor(() => expect(frames.length).toBe(1));

    act(() => latest().emit('error', { errorMsg: 'x', error: { type: 'ejected', msg: 'x' } }));

    expect(await screen.findByText('You were removed from the call')).toBeTruthy();
    expect(fetchFreshUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Rejoin the call' })).toBeNull();
  });

  it('tells the host who is knocking and where to let them in, without calling call-object APIs', async () => {
    const onKnock = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=HOST" onKnock={onKnock} />);
    await waitFor(() => expect(frames.length).toBe(1));
    const spy = vi.spyOn(latest(), 'waitingParticipants');

    act(() => latest().emit('waiting-participant-added', { participant: { id: 'w1', name: 'Maria Garcia' } }));

    expect(await screen.findByText('Maria Garcia is asking to join')).toBeTruthy();
    expect(screen.getByText('Let them in from the request shown inside the call.')).toBeTruthy();
    expect(onKnock).toHaveBeenCalledWith({ id: 'w1', name: 'Maria Garcia' });
    expect(spy).not.toHaveBeenCalled();

    act(() => latest().emit('waiting-participant-removed', { participant: { id: 'w1', name: 'Maria Garcia' } }));
    await waitFor(() => expect(screen.queryByText('Maria Garcia is asking to join')).toBeNull());
  });

  it('turns a blocked microphone into the fix', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=A" />);
    await waitFor(() => expect(frames.length).toBe(1));

    act(() => latest().emit('camera-error', { error: { type: 'permissions', msg: 'Permission denied by system' }, errorMsg: { errorMsg: 'x', audioOk: false } }));

    expect(await screen.findByText('Your computer is blocking the browser from the microphone')).toBeTruthy();
  });
  it('lets a host end the call for everyone after confirming, then reads ended', async () => {
    const onEnd = vi.fn().mockResolvedValue(undefined);
    const onEnded = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=HOST" onEndForEveryone={onEnd} onEnded={onEnded} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));

    act(() => screen.getByRole('button', { name: 'End for everyone' }).click());
    expect(await screen.findByText('End the call for everyone?')).toBeTruthy();
    expect(onEnd).not.toHaveBeenCalled();

    const confirm = screen.getAllByRole('button', { name: 'End for everyone' }).at(-1)!;
    act(() => confirm.click());
    await waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('This call has ended')).toBeTruthy();
    expect(screen.getByText('You ended the call for everyone.')).toBeTruthy();
    expect(onEnded).toHaveBeenCalledWith('by-me');

    // The host's own ejection that follows is not a failure to repair.
    act(() => latest().emit('error', { errorMsg: 'You were ejected', error: { type: 'ejected', msg: 'ejected' } }));
    expect(screen.queryByText('You were removed from the call')).toBeNull();
  });

  it('reads the host\'s own eject, arriving before the End request answers, as the end landing', async () => {
    let finish: () => void = () => {};
    const onEnd = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const onEnded = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=HOST" onEndForEveryone={onEnd} onEnded={onEnded} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));

    act(() => screen.getByRole('button', { name: 'End for everyone' }).click());
    act(() => screen.getAllByRole('button', { name: 'End for everyone' }).at(-1)!.click());
    await waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));

    // The service ejects everyone first: Daily reports the eject and the leave.
    act(() => latest().emit('error', { errorMsg: 'You were ejected', error: { type: 'ejected', msg: 'ejected' } }));
    act(() => latest().emit('left-meeting'));
    expect(screen.queryByText('You were removed from the call')).toBeNull();
    expect(screen.queryByText('You left the call. Is it over?')).toBeNull();

    await act(async () => { finish(); });
    expect(await screen.findByText('You ended the call for everyone.')).toBeTruthy();
    expect(onEnded).toHaveBeenCalledWith('by-me');
  });

  it('sends presence itself: join, a heartbeat each minute, and leave', async () => {
    vi.useFakeTimers();
    const presence = vi.fn().mockResolvedValue(undefined);
    render(<CallFrame url="https://shirah.daily.co/room?t=X" presence={presence} />);
    await vi.waitFor(() => expect(frames.length).toBe(1));

    act(() => latest().emit('joined-meeting'));
    expect(presence).toHaveBeenLastCalledWith('join');

    act(() => { vi.advanceTimersByTime(60_000); });
    expect(presence).toHaveBeenLastCalledWith('heartbeat');

    act(() => latest().emit('left-meeting'));
    expect(presence).toHaveBeenLastCalledWith('leave');
    act(() => { vi.advanceTimersByTime(120_000); });
    expect(presence).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('asks a host who left by the Leave button whether the call is over', async () => {
    const onEnd = vi.fn().mockResolvedValue(undefined);
    render(<CallFrame url="https://shirah.daily.co/room?t=HOST" onEndForEveryone={onEnd} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));
    act(() => latest().emit('left-meeting'));

    expect(await screen.findByText('You left the call. Is it over?')).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Rejoin the call' }).click());
    await waitFor(() => expect(frames.length).toBe(2));
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('takes a guest who leaves the standard screen to the product (onLeftCall) once the call is not over', async () => {
    const onLeftCall = vi.fn();
    const onEnded = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=GUEST" checkEnded={() => Promise.resolve(false)} onEnded={onEnded} onLeftCall={onLeftCall} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));
    act(() => latest().emit('left-meeting'));
    await waitFor(() => expect(onLeftCall).toHaveBeenCalledTimes(1));
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('reads a guest taken out of the standard screen by a host ending it as ended, not as leaving', async () => {
    const onLeftCall = vi.fn();
    const onEnded = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=GUEST" checkEnded={() => Promise.resolve(true)} onEnded={onEnded} onLeftCall={onLeftCall} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));
    act(() => latest().emit('left-meeting'));
    await waitFor(() => expect(onEnded).toHaveBeenCalledWith('ended'));
    expect(onLeftCall).not.toHaveBeenCalled();
  });

  it("offers a host who left the standard screen 'Leave the call', which goes to the product", async () => {
    const onLeftCall = vi.fn();
    const onEnd = vi.fn().mockResolvedValue(undefined);
    render(<CallFrame url="https://shirah.daily.co/room?t=HOST" onEndForEveryone={onEnd} onLeftCall={onLeftCall} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));
    act(() => latest().emit('left-meeting'));
    expect(await screen.findByText('You left the call. Is it over?')).toBeTruthy();
    expect(onLeftCall).not.toHaveBeenCalled();
    act(() => screen.getByRole('button', { name: 'Leave the call' }).click());
    expect(onLeftCall).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
    expect(screen.queryByText('You left the call. Is it over?')).toBeNull();
  });

  it('never offers ending to a guest, and reads a removal the product calls ended as ended', async () => {
    const fetchFreshUrl = vi.fn();
    const onEnded = vi.fn();
    render(<CallFrame url="https://shirah.daily.co/room?t=GUEST" fetchFreshUrl={fetchFreshUrl} checkEnded={() => Promise.resolve(true)} onEnded={onEnded} />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => latest().emit('joined-meeting'));
    expect(screen.queryByRole('button', { name: 'End for everyone' })).toBeNull();

    act(() => latest().emit('left-meeting'));
    expect(screen.queryByText('You left the call. Is it over?')).toBeNull();

    act(() => latest().emit('error', { errorMsg: 'Meeting has ended', error: { type: 'exp-room', msg: 'Meeting has ended' } }));
    expect(await screen.findByText('This call has ended')).toBeTruthy();
    expect(fetchFreshUrl).not.toHaveBeenCalled();
    expect(onEnded).toHaveBeenCalledWith('ended');
  });

  it('a named guest sends no presence: they are nobody the product knows', async () => {
    const presence = vi.fn().mockResolvedValue(undefined);
    render(<CallFrame url="https://shirah.daily.co/room" userName="Ana Ruiz" presence={presence} />);
    await waitFor(() => expect(frames.length).toBe(1));

    act(() => latest().emit('joined-meeting'));
    act(() => latest().emit('left-meeting'));
    expect(presence).not.toHaveBeenCalled();
  });

  it('a second tab on the same call stands down, and can take the call over', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=ONE" />);
    await waitFor(() => expect(frames.length).toBe(1));

    // Same room, another pass: the same call from the same machine.
    render(<CallFrame url="https://shirah.daily.co/room?t=TWO" />);
    expect(await screen.findByText('You are already in this call in another tab')).toBeTruthy();
    expect(frames.length).toBe(1);

    act(() => screen.getByText('Move the call here').click());
    await waitFor(() => expect(frames.length).toBe(2));
  });

  it('a reload is not "another tab": the page gives its lock back as it goes', async () => {
    const first = render(<CallFrame url="https://shirah.daily.co/room?t=ONE" />);
    await waitFor(() => expect(frames.length).toBe(1));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.unmount();

    render(<CallFrame url="https://shirah.daily.co/room?t=ONE" />);
    await waitFor(() => expect(frames.length).toBe(2));
    expect(screen.queryByText('You are already in this call in another tab')).toBeNull();
  });

  it('words the transcription notice for the host and for everyone else', () => {
    render(
      <VideoUiProvider>
        <TranscriptionNotice audience="host" />
        <TranscriptionNotice audience="attendee" />
      </VideoUiProvider>,
    );
    expect(screen.getByText(/so you keep an accurate record/)).toBeTruthy();
    expect(screen.getByText(/so the host keeps an accurate record/)).toBeTruthy();
  });
});

describe('CallFrame call continuity', () => {
  beforeEach(() => {
    frames.length = 0;
    window.localStorage.clear();
  });

  it('asks before joining when the person is already in on another device, and Switch here takes the call over', async () => {
    const presence = vi.fn(async (kind: string, _options?: unknown) => (kind === 'check' ? { elsewhere: { since: '2026-11-25T15:02:00Z' }, superseded: false } : { elsewhere: null, superseded: false }));
    render(<CallFrame url="https://shirah.daily.co/room?t=C1" presence={presence} continuity />);

    await screen.findByText("You're in this call on another device");
    expect(frames.length).toBe(0);
    expect(presence.mock.calls[0]?.[1]).toEqual({ deviceId: expect.any(String) });

    act(() => screen.getByText('Switch here').click());
    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=C1']));
    expect(latest().quiet).toEqual([false]);
    act(() => latest().emit('joined-meeting'));
    await waitFor(() => expect(presence).toHaveBeenCalledWith('join', { deviceId: expect.any(String), takeOver: true }));
  });

  it('Join here too joins with the microphone and camera off', async () => {
    const presence = vi.fn(async (kind: string) => (kind === 'check' ? { elsewhere: { since: '2026-11-25T15:02:00Z' }, superseded: false } : {}));
    render(<CallFrame url="https://shirah.daily.co/room?t=C2" presence={presence} continuity />);

    await screen.findByText('Join here too');
    act(() => screen.getByText('Join here too').click());
    await waitFor(() => expect(latest().quiet).toEqual([true]));
  });

  it('does not ask again when the page before the call asked already', async () => {
    const presence = vi.fn(async (kind: string, _options?: unknown) => (kind === 'check' ? { elsewhere: { since: '2026-11-25T15:02:00Z' }, superseded: false } : {}));
    const { unmount } = render(<CallFrame url="https://shirah.daily.co/room?t=C5" presence={presence} continuity startWith={{ otherDevice: 'move' }} />);
    await waitFor(() => expect(latest().quiet).toEqual([false]));
    act(() => latest().emit('joined-meeting'));
    await waitFor(() => expect(presence).toHaveBeenCalledWith('join', { deviceId: expect.any(String), takeOver: true }));
    expect(screen.queryByText('Switch here')).toBeNull();
    unmount();

    render(<CallFrame url="https://shirah.daily.co/room?t=C6" presence={presence} continuity startWith={{ otherDevice: 'both' }} />);
    await waitFor(() => expect(latest().joins).toEqual(['https://shirah.daily.co/room?t=C6']));
    expect(latest().quiet).toEqual([true]);
  });

  it('leaves the call and says so when another device takes it over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const presence = vi.fn(async (kind: string) => (kind === 'heartbeat' ? { elsewhere: null, superseded: true } : { elsewhere: null, superseded: false }));
      render(<CallFrame url="https://shirah.daily.co/room?t=C3" presence={presence} continuity onEndForEveryone={async () => {}} />);
      await waitFor(() => expect(latest().joins.length).toBe(1));
      act(() => latest().emit('joined-meeting'));

      await act(async () => {
        vi.advanceTimersByTime(60_000 + 10);
      });
      await screen.findByText('You joined on another device');
      expect(latest().left).toBe(1);
      expect(screen.queryByText('Move the call back here')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('without continuity nothing is asked and presence is sent as before', async () => {
    const presence = vi.fn().mockResolvedValue(undefined);
    render(<CallFrame url="https://shirah.daily.co/room?t=C4" presence={presence} />);
    await waitFor(() => expect(latest().joins.length).toBe(1));
    expect(presence).not.toHaveBeenCalledWith('check', expect.anything());
  });
});

describe('CallFrame leave prompt', () => {
  beforeEach(() => {
    frames.length = 0;
    window.localStorage.clear();
  });

  it('never asks a host whether a call they never got into is over', async () => {
    render(<CallFrame url="https://shirah.daily.co/room?t=E1" onEndForEveryone={async () => {}} />);
    await waitFor(() => expect(latest().joins.length).toBe(1));
    // The room is not open yet: Daily errors, then reports left-meeting.
    act(() => latest().emit('error', { errorMsg: 'This room is not available yet, please try later', error: { type: 'nbf-room' } }));
    act(() => latest().emit('left-meeting'));
    expect(screen.queryByText('You left the call. Is it over?')).toBeNull();
  });
});
