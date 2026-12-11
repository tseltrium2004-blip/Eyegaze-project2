/** Show the camera owner's live image, fresh Face Mesh points and an advisory eye-position square. */
const POINT_COLOUR = '#32eedb';
const GUIDE_STYLES = {
  waiting: { label: 'Face the camera', colour: '#ffffff' },
  outside: { label: 'Centre eyes in square', colour: '#ffd367' },
  turned: { label: 'Return to calibration pose', colour: '#ffd367' },
  narrowed: { label: 'Open eyes comfortably', colour: '#ffd367' },
  inside: { label: 'Eyes in square', colour: '#66ffd4' }
};

/** The painted outline and the eye test share the same box in unmirrored camera pixels. */
function centredSquare(width, height, ratio) {
  const side = Math.min(width, height) * ratio;
  return { x: (width - side) / 2, y: (height - side) / 2, side };
}

/** WebGazer 3.5.3 checks that both whole eye patches fit, including their far edges. */
function eyesInsideSquare(eyes, { x, y, side }) {
  return [eyes?.left, eyes?.right].every(eye => eye?.width > 0 && eye.height > 0 &&
    eye.imagex > x && eye.imagey > y && eye.imagex + eye.width < x + side && eye.imagey + eye.height < y + side);
}

export class FaceGuide {
  constructor() {
    this.figure = document.querySelector('#face-guide');
    this.canvas = document.querySelector('#face-overlay');
    this.caption = document.querySelector('#face-position');
    this.context = this.canvas.getContext('2d');
  }

  /** Headers and calibration reserve preview slots. Move only this guide, never the owner's capture video. */
  place(inDiagnostics) {
    let selector = inDiagnostics ? '#diagnostic-preview-slot' : '#normal-preview-slot';
    if (document.querySelector('#calibration-layer').open) selector = '#calibration-preview-slot';
    const slot = document.querySelector(selector);
    if (this.figure.parentElement === slot) return;
    if (slot.moveBefore) {
      slot.moveBefore(this.figure, null);
    } else {
      slot.append(this.figure);
      // A DOM move can pause a video on older browsers. Playback borrows the same live track.
      this.video?.play().catch(() => {});
    }
  }

  /** Borrow the existing video-only stream. The library's configured ratio is in units of the camera's shorter edge. */
  attach(stream, squareRatio) {
    this.squareRatio = squareRatio;
    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.setAttribute('aria-label', 'Live face preview');
    this.video = video;
    this.canvas.before(video);
    video.addEventListener('loadedmetadata', () => {
      if (this.video !== video) return;
      this.sizeTo(video.videoWidth, video.videoHeight);
      this.clear();
    }, { once: true });
    const settings = stream.getVideoTracks()[0].getSettings();
    this.sizeTo(settings.width, settings.height);
    video.srcObject = stream;
    this.figure.hidden = false;
    document.body.classList.add('camera-live');
    this.clear();
  }

  sizeTo(width, height) {
    if (width > 0 && height > 0 && (this.canvas.width !== width || this.canvas.height !== height)) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  /** Erase the last inferred face on loss, expiry or navigation. The live video remains visible behind the square. */
  clear() {
    if (!this.video) return;
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawSquare('waiting', centredSquare(this.canvas.width, this.canvas.height, this.squareRatio));
  }

  /** Paint the square and a matching text label. A dashed outline also distinguishes a request to reposition. */
  drawSquare(state, { x, y, side }) {
    const { width, height } = this.canvas;
    const ctx = this.context;
    const stroke = Math.max(2, Math.min(width, height) / 65);
    ctx.setLineDash(state === 'inside' ? [] : [stroke * 3, stroke * 1.5]);
    ctx.lineWidth = stroke + 2;
    ctx.strokeStyle = '#17231f';
    ctx.strokeRect(x, y, side, side);
    ctx.lineWidth = stroke;
    ctx.strokeStyle = GUIDE_STYLES[state].colour;
    ctx.strokeRect(x, y, side, side);
    ctx.setLineDash([]);
    if (this.figure.dataset.position !== state) {
      this.figure.dataset.position = state;
      this.caption.textContent = GUIDE_STYLES[state].label;
    }
  }

  /**
   * Draw the mesh over the very snapshot that produced it. All coordinates are unmirrored camera pixels.
   * The video and canvas share a contain fit and one display reflection in CSS. Gaze coordinates are separate.
   * @param {{image: HTMLCanvasElement, points: number[][], eyes: object}|null} frame Fresh detector output.
   * @param {string|null} rejection Current tracking-quality reason. The preview never grants or cancels dwell.
   */
  showFrame(frame, rejection) {
    if (!this.video) return;
    if (!frame) {
      this.clear();
      return;
    }
    const { image, points, eyes } = frame;
    this.sizeTo(image.width, image.height);
    const { width, height } = this.canvas;
    const ctx = this.context;
    ctx.drawImage(image, 0, 0);
    // Like the bundled example, plot every fresh landmark. Size the dots for a compact inset.
    const radius = Math.max(1, Math.min(width, height) / 205);
    ctx.beginPath();
    for (const [x, y] of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, Math.PI * 2);
    }
    ctx.fillStyle = POINT_COLOUR;
    ctx.fill();
    const square = centredSquare(width, height, this.squareRatio);
    let state = 'inside';
    if (!eyesInsideSquare(eyes, square)) state = 'outside';
    else if (rejection === 'Head position changed') state = 'turned';
    else if (rejection === 'Lids narrowed') state = 'narrowed';
    else if (rejection) state = 'waiting';
    this.drawSquare(state, square);
  }

  /** Remove the borrowed playback and erase image pixels. CameraSession alone stops the webcam tracks. */
  detach() {
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video.remove();
      this.video = null;
    }
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.figure.hidden = true;
    delete this.figure.dataset.position;
    document.body.classList.remove('camera-live');
  }
}
