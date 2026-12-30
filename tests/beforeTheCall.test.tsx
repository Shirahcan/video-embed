import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event?: unknown) => void;

/** What the person chose before the call reaches it, and the product's own page at the door. */
class FakeCall {
  handlers = new Map<string, Handler[]>();
  joins: Array<Record<string, unknown>> = [];
  level = 'full';
  answer: ((granted: boolean) => void) | null = null;
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }
  off(event: string, handler: Handler) {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== handler));
    return this;
  }
  emit(event: string, payload?: unknown) {
    for (const h of this.handlers.get(event) ?? []) h(payload);
  }
  async join(opts: Record<string, unknown>) {
    this.joins.push(opts);
  }
  accessState() {
    return { access: { level: this.level } };
  }
  requestAccess() {
    return new Promise((resolve) => {
      this.answer = (granted) => resolve({ access: { level: this.level }, granted });
    });
  }
  participants() {
    return { local: { session_id: 'me', local: true, user_name: 'Ada', tracks: {} } };
  }
  waitingParticipants() {
    return {};
  }
  setLocalAudio() {}
  setLocalVideo() {}
  async leave() {
    this.emit('left-meeting');
  }
  async destroy() {}
  async setInputDevicesAsync() {}
}

const made: FakeCall[] = [];
let level = 'full';

vi.mock('@daily-co/daily-js', () => {
  const make = () => {
    const c = new FakeCall();
    c.level = level;
    made.push(c);
    return c;
  };
  return { default: { getCallInstance: () => undefined, createFrame: make, createCallObject: make } };
});

import { CallFrame } from '../src/components/CallFrame';
import { useMediaCheck } from '../src/hooks/useMediaCheck';

const URL_WITH_PASS = 'https://shirah.daily.co/room?t=A';
const latest = () => made[made.length - 1]!;

beforeEach(() => {
  made.length = 0;
  level = 'full';
});

describe('what was chosen before the call', () => {
  it('goes in with the microphone off and on the chosen devices (drawn screen)', async () => {
    render(<CallFrame url={URL_WITH_PASS} drawn singleTab={false} startWith={{ micOff: true, micId: 'mic-2', cameraId: 'cam-2' }} />);
    await waitFor(() => expect(latest().joins).toHaveLength(1));
    expect(latest().joins[0]).toMatchObject({ startAudioOff: true, audioSource: 'mic-2', videoSource: 'cam-2' });
    expect(latest().joins[0]).not.toHaveProperty('startVideoOff');
  });

  it('tells the standard screen only what is off: it keeps its own devices', async () => {
    render(<CallFrame url={URL_WITH_PASS} singleTab={false} startWith={{ cameraOff: true, cameraId: 'cam-2' }} />);
    await waitFor(() => expect(latest().joins).toHaveLength(1));
    expect(latest().joins[0]).toEqual({ url: URL_WITH_PASS, startVideoOff: true });
  });

  it('comes back without the camera after the connection was lost', async () => {
    render(<CallFrame url={URL_WITH_PASS} drawn singleTab={false} />);
    await waitFor(() => expect(latest().joins).toHaveLength(1));
    act(() => latest().emit('joined-meeting'));
    const drop = () => act(() => latest().emit('error', { errorMsg: 'x', error: { type: 'connection-error', msg: 'Signaling connection interrupted' } }));
    drop();
    // The first try is made at once, by itself; the choice stands there while the second waits.
    await waitFor(() => expect(made).toHaveLength(2));
    await waitFor(() => expect(latest().joins).toHaveLength(1));
    drop();
    const before = made.length;
    fireEvent.click(await screen.findByRole('button', { name: 'Go back in without camera' }));
    await waitFor(() => expect(made.length).toBeGreaterThan(before));
    await waitFor(() => expect(latest().joins[0]).toMatchObject({ startVideoOff: true }));
  });
});

describe("the product's own page at the door", () => {
  it('stands in place of the call, and asks again after a no', async () => {
    level = 'lobby';
    render(
      <CallFrame url={URL_WITH_PASS} drawn singleTab={false}
        renderDoor={(d) => (d.access === 'asking' ? <p>Waiting for Morgan</p> : <button type="button" onClick={d.askAgain}>Ask again</button>)} />,
    );
    await waitFor(() => expect(latest().joins).toHaveLength(1));
    act(() => latest().emit('joined-meeting'));
    expect(await screen.findByText('Waiting for Morgan')).toBeTruthy();
    await act(async () => latest().answer?.(false));
    const before = made.length;
    fireEvent.click(await screen.findByRole('button', { name: 'Ask again' }));
    await waitFor(() => expect(made.length).toBe(before + 1));
  });
});

describe('useMediaCheck: switching off before the call', () => {
  const real = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const stops: string[] = [];
  let release: Array<() => void> = [];
  let hold = false;

  const streamOf = (kind: 'audio' | 'video') => {
    const track = { kind, stop: () => stops.push(kind), getSettings: () => ({ deviceId: `${kind}-1` }) };
    return { getTracks: () => [track], getAudioTracks: () => (kind === 'audio' ? [track] : []), getVideoTracks: () => (kind === 'video' ? [track] : []) };
  };

  beforeEach(() => {
    stops.length = 0;
    release = [];
    hold = false;
    vi.stubGlobal('isSecureContext', true);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        getUserMedia: (c: { audio?: unknown; video?: unknown }) =>
          new Promise((resolve) => {
            const give = () => resolve(streamOf(c.video ? 'video' : 'audio'));
            if (hold) release.push(give);
            else give();
          }),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (real) Object.defineProperty(navigator, 'mediaDevices', real);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('closes the camera and hands the choice on, then opens it again', async () => {
    const { result } = renderHook(() => useMediaCheck());
    await act(() => result.current.turnCamera(true));
    expect(result.current.camera.status).toBe('ok');
    await act(() => result.current.turnCamera(false));
    expect(stops).toEqual(['video']);
    expect(result.current.camera.stream).toBeNull();
    expect(result.current.chosen).toMatchObject({ cameraOff: true, micOff: false, cameraId: 'video-1' });
    await act(() => result.current.turnCamera(true));
    expect(result.current.chosen.cameraOff).toBe(false);
  });

  it('closes a camera whose permission is answered after the page was left', async () => {
    hold = true;
    const { result, unmount } = renderHook(() => useMediaCheck());
    act(() => void result.current.turnCamera(true));
    unmount();
    await act(async () => release.forEach((give) => give()));
    expect(stops).toEqual(['video']);
  });
});
