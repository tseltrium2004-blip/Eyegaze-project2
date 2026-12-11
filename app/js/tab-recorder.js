/** Own one silent display stream and assemble its encoder chunks into a session-local clip. */
export const CLIP_LENGTH_MS = 30_000;
const CLOCK_INTERVAL_MS = 100;
const CHUNK_INTERVAL_MS = 1_000;
const START_TIMEOUT_MS = 12_000;
const SHARE_SIZE_SETTLE_MS = 500;
const COMPLETED_VIEW_MS = 1_500;
const VIDEO_TYPES = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp8', 'video/webm'];

/** Release this request's display tracks exactly once, including a grant delivered after Stop. */
function releaseDisplay(attempt) {
  if (!attempt || attempt.pickerPending || attempt.displayReleased) return;
  attempt.displayReleased = true;
  for (const track of attempt.stream?.getTracks() ?? []) track.stop();
  attempt.shareEnded();
}

/** Let the shared tab present its initial screen at a stable size before opening the encoder. */
async function waitForSharedPaint(stream, signal) {
  const reader = document.createElement('video');
  reader.muted = true;
  reader.srcObject = stream;
  let frame;
  let timeout;
  let settled;
  let cancel;
  let resolvePaint;
  // Chrome can animate the sharing bar after granting capture. An MP4 that starts at
  // an intermediate height can play as a frozen first frame in QuickTime.
  function waitForTwoFrames() {
    clearTimeout(settled);
    if (frame !== undefined) reader.cancelVideoFrameCallback(frame);
    frame = reader.requestVideoFrameCallback(() => {
      // The first frame can still be the one buffered before the resized tab was painted.
      frame = reader.requestVideoFrameCallback(() => {
        settled = setTimeout(resolvePaint, SHARE_SIZE_SETTLE_MS);
      });
    });
  }
  try {
    await new Promise((resolve, reject) => {
      resolvePaint = resolve;
      cancel = () => reject(new DOMException('Recording preparation cancelled', 'AbortError'));
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new Error('The shared tab did not deliver video.')), START_TIMEOUT_MS);
      window.addEventListener('resize', waitForTwoFrames);
      reader.addEventListener('resize', waitForTwoFrames);
      waitForTwoFrames();
      reader.play().catch(reject);
    });
  } finally {
    clearTimeout(timeout);
    clearTimeout(settled);
    window.removeEventListener('resize', waitForTwoFrames);
    reader.removeEventListener('resize', waitForTwoFrames);
    if (frame !== undefined) reader.cancelVideoFrameCallback(frame);
    signal.removeEventListener('abort', cancel);
    reader.pause();
    reader.srcObject = null;
  }
}

export class TabRecorder {
  /** Callbacks receive state changes, elapsed milliseconds, and the final Blob, start date and clip kind. */
  constructor({ onShareRequest, onState, onTime, onClip }) {
    this.onShareRequest = onShareRequest;
    this.onState = onState;
    this.onTime = onTime;
    this.onClip = onClip;
    this.active = null;
    this.handle = globalThis.crypto?.randomUUID?.();
    this.formats = VIDEO_TYPES.filter(type => window.MediaRecorder?.isTypeSupported(type));
    this.formatIndex = 0;
  }

  get supported() {
    return Boolean(this.handle && this.formats.length && navigator.mediaDevices?.getDisplayMedia && navigator.mediaDevices.setCaptureHandleConfig);
  }

  get kind() {
    return this.active?.kind;
  }

  /** Called by a user gesture. Calibration has no time limit; only the gaze check has a 30-second deadline. */
  async start(kind) {
    if (this.active || !this.supported) return;
    const attempt = { kind, stream: null, recorder: null, chunks: [], phase: 'choosing', listeners: new AbortController(),
      pickerPending: true, displayReleased: false, shareEnded: this.onShareRequest() };
    this.active = attempt;
    this.onState('choosing', 'In Chrome, select this Camera setup tab and choose Share.');
    try {
      // A tab preference is only a picker hint. Verify this document's private
      // handle before encoding so a mistaken window, screen or other tab is released.
      navigator.mediaDevices.setCaptureHandleConfig({ handle: this.handle, permittedOrigins: [location.origin] });
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', width: { ideal: window.innerWidth * devicePixelRatio },
          height: { ideal: window.innerHeight * devicePixelRatio }, frameRate: { ideal: 30 } }, audio: false,
        preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
        systemAudio: 'exclude', monitorTypeSurfaces: 'exclude'
      });
      attempt.stream = stream;
      attempt.pickerPending = false;
      if (this.active !== attempt) {
        releaseDisplay(attempt);
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (track?.getCaptureHandle?.()?.handle !== this.handle || track.readyState !== 'live' || stream.getAudioTracks().length) {
        throw new Error('Choose this app tab in Chrome and try recording again.');
      }
      track.addEventListener('ended', () => this.stop('Tab sharing ended.'), { signal: attempt.listeners.signal });
      track.addEventListener('capturehandlechange', () => {
        if (track.getCaptureHandle()?.handle !== this.handle) this.stop('The shared tab changed.');
      }, { signal: attempt.listeners.signal });
      await this.startEncoder(attempt);
    } catch (error) {
      attempt.pickerPending = false;
      releaseDisplay(attempt);
      if (this.active !== attempt) return;
      attempt.listeners.abort();
      if (attempt.phase === 'starting') this.tryNextFormat();
      this.active = null;
      const denied = ['NotAllowedError', 'AbortError'].includes(error.name);
      this.onState('idle', denied ? 'Sharing was cancelled or denied.' : error.message);
    }
  }

  /** Settle the shared surface before encoding. The native start event presents point one or starts the timed cues. */
  async startEncoder(attempt) {
    attempt.phase = 'starting';
    this.onState('starting', 'Starting the tab recorder…');
    await waitForSharedPaint(attempt.stream, attempt.listeners.signal);
    if (this.active !== attempt) return;
    const recorder = new MediaRecorder(attempt.stream, { mimeType: this.formats[this.formatIndex] });
    attempt.recorder = recorder;
    attempt.date = new Date();
    recorder.ondataavailable = event => {
      if (this.active !== attempt || !event.data.size) return;
      attempt.chunks.push(event.data);
    };
    recorder.onstart = () => {
      if (this.active !== attempt || attempt.phase !== 'starting') return;
      clearTimeout(attempt.startTimer);
      attempt.phase = 'recording';
      const startedMs = performance.now();
      attempt.date = new Date();
      attempt.clock = setInterval(() => this.onTime(performance.now() - startedMs), CLOCK_INTERVAL_MS);
      if (attempt.kind === 'gaze') {
        attempt.deadline = setTimeout(() => this.stop('30-second check complete.'), CLIP_LENGTH_MS);
      }
      this.onState('recording', '');
      this.onTime(0);
    };
    recorder.onerror = () => this.stop('The encoder was interrupted.');
    recorder.onstop = () => this.finish(attempt);
    recorder.start(CHUNK_INTERVAL_MS);
    // A working MP4 encoder can buffer until Stop, especially on a still scene.
    // Bound startup here and check the final bytes in finish(), after the encoder flushes.
    attempt.startTimer = setTimeout(() => this.stop('The encoder did not start in time.'), START_TIMEOUT_MS);
  }

  /** Leave the two passive targets on screen long enough to be captured after the final confirmation. */
  calibrationComplete() {
    const attempt = this.active;
    if (attempt?.kind !== 'calibration' || attempt.phase !== 'recording') return;
    attempt.deadline = setTimeout(() => this.stop('Calibration recording complete.'), COMPLETED_VIEW_MS);
  }

  /** Cancel a pending picker or request the final encoder chunk. Only the camera owner releases the webcam. */
  stop(message = 'Recording stopped.') {
    const attempt = this.active;
    if (!attempt || attempt.phase === 'finishing') return;
    if (!attempt.recorder) {
      this.active = null;
      attempt.listeners.abort();
      releaseDisplay(attempt);
      this.onState('idle', message);
      return;
    }
    attempt.phase = 'finishing';
    attempt.message = message;
    clearTimeout(attempt.startTimer);
    clearInterval(attempt.clock);
    clearTimeout(attempt.deadline);
    attempt.listeners.abort();
    this.onState('finishing', 'Finishing the recording…');
    // stop() queues a final dataavailable event. Keep the display track alive
    // through that flush, including when Stop was pressed immediately after Share.
    if (attempt.recorder.state !== 'inactive') attempt.recorder.stop();
  }

  /** The stop event follows the final dataavailable event. Publish a clip only for its original session. */
  finish(attempt) {
    clearTimeout(attempt.startTimer);
    clearInterval(attempt.clock);
    clearTimeout(attempt.deadline);
    attempt.listeners.abort();
    releaseDisplay(attempt);
    if (this.active !== attempt) return;
    this.active = null;
    if (attempt.chunks.length) {
      const blob = new Blob(attempt.chunks, { type: attempt.chunks[0].type || attempt.recorder.mimeType });
      this.onClip(blob, attempt.date, attempt.kind);
      this.onState('idle', attempt.message || 'Recording finished.');
    } else {
      this.tryNextFormat();
      this.onState('idle', 'The recorder returned no video.');
    }
  }

  /** Chrome may advertise an encoder that cannot produce data on this device. Try another supported format on retry. */
  tryNextFormat() {
    this.formatIndex = (this.formatIndex + 1) % this.formats.length;
  }

  /** Logout/page exit invalidates the attempt even if Chrome is still flushing its last chunk. */
  endSession() {
    const attempt = this.active;
    this.stop();
    this.active = null;
    // Session exit discards the clip and releases sharing even if Chrome is still flushing.
    releaseDisplay(attempt);
    this.formatIndex = 0;
  }
}
