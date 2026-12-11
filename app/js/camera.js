/**
 * main.js creates one CameraSession per Start. It owns the camera stream attached
 * to its video, the disposable engine iframe, its tracker and in-memory regressor,
 * a video-frame callback, a startup/inference timeout and session-scoped listeners.
 * WebGazer supplies the face mesh and ridge regressor. The application pairs the eye
 * crops with head/lid measurements from one snapshot and decides which frames can train or select.
 */
import { POINTS_PERCENT, SAMPLES_PER_POINT } from './calibration.js?v=8e077de00f48';
import { measureFace, TrackingQuality } from './tracking-quality.js?v=5a8551e7205e';
import { EyePatchSampler } from './eye-patches.js?v=1680be183b9e';
const MODEL_TIMEOUT_MS = 30_000;
const IDEAL_WIDTH_PX = 640;
const IDEAL_HEIGHT_PX = 480;
const ENGINE_URL = new URL('../engine.html', import.meta.url);
const MODEL_URL = new URL('vendor/webgazer-3.5.3/mediapipe/face_mesh', ENGINE_URL);

/** End every track in stream, including a stream received after its requesting session ended. */
function releaseTracks(stream) {
  for (const track of stream.getTracks()) track.stop();
}

/**
 * @param {object|undefined} eye One WebGazer crop and its expected dimensions in camera pixels.
 * @returns {boolean} Whether the image exists and has the expected nonzero dimensions.
 * Face Mesh can produce a degenerate eye box near the edge of the image.
 */
function usableEye(eye) {
  return eye?.width > 0 && eye.height > 0 &&
    eye.patch?.width === eye.width && eye.patch.height === eye.height;
}

/** A single-use camera owner. A new instance always starts with a fresh runtime and empty training. */
export class CameraSession {
  /**
   * Prepare a muted video element. Construction alone does not request a device.
   * @param {object} callbacks Screen callbacks supplied by main.js.
   * @param {Function} callbacks.onStage Receives a status title, instruction and whether capture is on.
   * @param {Function} callbacks.onFrame Receives a training observation, presentation time in ms, and a same-frame preview.
   * @param {Function} callbacks.onGap Clears feedback on a muted track or tab visibility change.
   * @param {Function} callbacks.onError Ends this session and shows retry instructions.
   */
  constructor({ onStage, onFrame, onGap, onError }) {
    this.onStage = onStage;
    this.onFrame = onFrame;
    this.onGap = onGap;
    this.onError = onError;
    this.listeners = new AbortController();
    this.frameId = null;
    this.timeoutId = null;
    this.ignoreFramesThroughMs = 0;
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.className = 'capture-source';
    this.video.setAttribute('aria-hidden', 'true');
  }

  /** @returns {AbortSignal} Allows the screen to attach listeners with this session’s lifetime. */
  get signal() {
    return this.listeners.signal;
  }

  /**
   * Called once by Start. Load the library, obtain the device, then schedule frame delivery.
   * @returns {Promise<void>} Resolves after scheduling or after discarding a late grant.
   * @throws If Chrome lacks capture support, denies access, or cannot load/start the runtime.
   * The caller handles a rejection only while this session is current.
   */
  async start() {
    if (!navigator.mediaDevices?.getUserMedia || !this.video.requestVideoFrameCallback) {
      throw new Error('Open the localhost URL in desktop Chrome to use the camera.');
    }
    this.onStage('Loading WebGazer', 'Opening the tracking library from this computer.', false);
    await this.loadEngine();
    this.signal.throwIfAborted();

    this.onStage('Waiting for camera permission', 'Allow camera access in Chrome. You can stop while waiting.', false);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: IDEAL_WIDTH_PX }, height: { ideal: IDEAL_HEIGHT_PX }, facingMode: 'user' }
    });
    if (this.signal.aborted) {
      // Permission can arrive after Stop and another Start. This stream belongs to
      // the old request. Release it before attaching it to a video or updating the screen.
      releaseTracks(stream);
      return;
    }
    await this.startVideo(stream);
  }

  /**
   * Attach the granted stream and observe interruptions. The video owns the stream
   * reference used by stop() even if playback fails partway through startup.
   * @param {MediaStream} stream The video-only stream granted to this live session.
   * @returns {Promise<void>} Resolves once playback starts and the next frame is scheduled.
   */
  async startVideo(stream) {
    this.video.srcObject = stream;
    this.track = stream.getVideoTracks()[0];
    const options = { signal: this.signal };
    this.track.addEventListener('ended', () => this.onError(new Error('Camera disconnected. Reconnect it and choose Start camera.')), options);
    this.track.addEventListener('mute', () => this.interrupt(), options);
    document.addEventListener('visibilitychange', () => this.interrupt(), options);
    document.body.append(this.video);
    this.onStage('Starting face tracking', 'Face the camera in even light while the local model loads.', true);
    this.armTimeout('The camera or model did not produce a frame. Check the camera and choose Start camera.');
    await this.video.play();
    this.signal.throwIfAborted();
    this.scheduleFrame();
  }

  /**
   * Load the same-origin engine and obtain its WebGazer object through contentWindow.
   * MediaPipe creates globals and allocates WASM memory inside this disposable frame.
   * @returns {Promise<void>} Resolves with the tracker, regressor and capture canvas ready.
   * Rejects on cancellation or a missing library. A stalled load triggers onError via the timeout.
   */
  async loadEngine() {
    this.engine = document.createElement('iframe');
    this.engine.hidden = true;
    this.engine.title = 'Local tracking engine';
    this.engine.allow = "camera 'none'; microphone 'none'";
    const signal = this.signal;
    const loaded = new Promise((resolve, reject) => {
      this.engine.addEventListener('load', resolve, { once: true, signal });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    this.armTimeout('The tracking library did not load. Check the vendor folder and choose Start camera.');
    this.engine.src = ENGINE_URL.href;
    document.body.append(this.engine);
    await loaded;
    signal.throwIfAborted();
    clearTimeout(this.timeoutId);
    const runtime = this.engine.contentWindow;
    this.library = runtime.webgazer;
    if (!this.library?.tracker?.TFFaceMesh || !this.library.reg?.RidgeReg) {
      throw new Error('WebGazer could not load. Restore the vendor folder and choose Start camera.');
    }
    // Pass an absolute URL to the vendor loader. The model is next to engine.html,
    // while this module lives one directory deeper under js/.
    this.library.params.faceMeshSolutionPath = MODEL_URL.href;
    this.library.saveDataAcrossSessions(false).applyKalmanFilter(false);
    // begin() would acquire its own camera and attach automatic mouse-training listeners.
    // Using the tracker and regressor directly keeps all training labels explicit.
    this.tracker = new this.library.tracker.TFFaceMesh();
    this.resetTraining();
    this.canvas = runtime.document.createElement('canvas');
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    this.eyeSampler = new EyePatchSampler(runtime.document);
    // Some vendor loader failures surface as iframe events outside the awaited inference promise.
    const failed = () => this.onError(new Error('The local face model failed. Check the vendor files and Chrome graphics acceleration, then start again.'));
    runtime.addEventListener('error', failed, { capture: true, signal });
    runtime.addEventListener('unhandledrejection', failed, { signal });
  }

  /** The personal face reference and its regressor belong to the same calibration. */
  resetTraining() {
    this.regression = new this.library.reg.RidgeReg();
    // WebGazer 3.5.3 defaults to 50 click samples. Nine points need 54, otherwise
    // the last point silently overwrites four centre samples. Size the aligned
    // label, feature and raw-data windows together before recording any frame.
    const capacity = POINTS_PERCENT.length * SAMPLES_PER_POINT;
    for (const name of ['screenXClicksArray', 'screenYClicksArray', 'eyeFeaturesClicks', 'dataClicks']) {
      this.regression[name].windowSize = capacity;
    }
    this.quality = new TrackingQuality();
  }

  /**
   * Store one sample while calibrating, in session memory.
   * @param {object} observation The aligned eye crops and face measurements from a single usable frame.
   * @param {number[]} center [x, y] of the cross in CSS pixels from the unshared tab origin.
   */
  recordSample(observation, center) {
    // 'click' selects WebGazer’s labelled-sample buffer, including for keyboard confirmation.
    this.regression.addData(observation.eyes, center, 'click');
    this.quality.addCalibrationSample(observation.face);
  }

  /**
   * @param {object} eyePatches Fresh paired crops from a camera frame after calibration.
   * @returns {{x: number, y: number}|null} The raw estimate in the same CSS-pixel space as its labels.
   * The display checks for missing or non-finite output and for time spent in prediction.
   */
  predict(eyePatches) {
    return this.regression.predict(eyePatches);
  }

  /** Ignore work started before a visibility change or mute event, even if it finishes after recovery. */
  interrupt() {
    this.ignoreFramesThroughMs = performance.now();
    this.onGap();
  }

  /** Replace the loader/processing watchdog. Its message tells the screen how the pending operation failed. */
  armTimeout(message) {
    clearTimeout(this.timeoutId);
    this.timeoutId = setTimeout(() => this.onError(new Error(message)), MODEL_TIMEOUT_MS);
  }

  /** Schedule exactly one observation per new video frame. A frozen video cannot supply repeated samples. */
  scheduleFrame() {
    this.frameId = this.video.requestVideoFrameCallback((now, frame) => {
      this.readFrame(frame.presentationTime);
    });
  }

  /**
   * Take one snapshot and wait for its eye crops before scheduling the next frame.
   * @param {number} frameTimeMs Video presentation time in milliseconds, preserved through inference.
   * @returns {Promise<void>} Delivers one result when eligible. Reports inference failures to the screen.
   */
  async readFrame(frameTimeMs) {
    if (this.signal.aborted) return;
    try {
      if (!document.hidden && !this.track.muted) {
        this.armTimeout('Face tracking stopped responding. Choose Start camera to reload the local model.');
        if (this.canvas.width !== this.video.videoWidth || this.canvas.height !== this.video.videoHeight) {
          this.canvas.width = this.video.videoWidth;
          this.canvas.height = this.video.videoHeight;
        }
        this.context.drawImage(this.video, 0, 0);
        // The detector and both eye crops must see the same frozen frame.
        const previousMesh = this.tracker.getPositions();
        const eyes = await this.tracker.getEyePatches(this.canvas, this.canvas, this.canvas.width, this.canvas.height);
        if (this.signal.aborted) return;
        if (frameTimeMs > this.ignoreFramesThroughMs && !document.hidden && !this.track.muted) {
          let observation = null;
          // 3.5.3 keeps getPositions() populated on a missed detection. Only read
          // a newly produced mesh paired with two crops from this exact snapshot.
          const mesh = this.tracker.getPositions();
          const freshMesh = mesh && mesh !== previousMesh;
          if (freshMesh && usableEye(eyes?.left) && usableEye(eyes?.right)) {
            const face = measureFace(mesh, this.canvas.width, this.canvas.height);
            if (face) {
              const alignedEyes = this.eyeSampler.sample(this.canvas, face);
              if (alignedEyes) observation = { eyes: alignedEyes, face };
            }
          }
          // The guide reads this snapshot synchronously. Never paint its annotations on the camera's training canvas.
          const previewFrame = freshMesh ? { image: this.canvas, points: mesh, eyes } : null;
          this.onFrame(observation, frameTimeMs, previewFrame);
        }
      }
      clearTimeout(this.timeoutId);
      if (!this.signal.aborted) this.scheduleFrame();
    } catch (error) {
      if (!this.signal.aborted) {
        console.error('Face tracking failed', error);
        this.onError(new Error('Face tracking failed. Check the local model files and Chrome graphics acceleration, then start again.'));
      }
    }
  }

  /**
   * Safe during startup, tracking or partial failure. Abort listeners and cancel future
   * work first, release any granted tracks, then drop the elements and session data.
   * A still-pending permission prompt is handled by the late-grant branch in start().
   */
  stop() {
    this.listeners.abort();
    clearTimeout(this.timeoutId);
    if (this.frameId !== null) this.video.cancelVideoFrameCallback(this.frameId);
    if (this.video.srcObject) releaseTracks(this.video.srcObject);
    this.video.pause();
    this.video.srcObject = null;
    this.video.remove();
    this.engine?.remove();
    this.track = null;
    this.library = null;
    this.tracker = null;
    this.regression = null;
    this.eyeSampler = null;
    this.quality = null;
    this.canvas = null;
    this.context = null;
    this.engine = null;
  }
}
