/**
 * jsdom cannot make a call: no WebRTC and no camera / microphone access. A real browser that reaches a call screen has
 * both, and `chooseCallScreen` asks for them (canMakeCall), so every test starts in such a browser. A test about a
 * browser that cannot call removes them itself.
 */
const win = window as unknown as Record<string, unknown>;
if (typeof win.RTCPeerConnection !== 'function') {
  win.RTCPeerConnection = function RTCPeerConnection() {};
}
if (!navigator.mediaDevices) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => Promise.reject(new Error('no camera in tests')), enumerateDevices: () => Promise.resolve([]) },
  });
}
