/** Align the two images passed to the existing WebGazer ridge regressor on each camera frame. */
// WebGazer reduces each input to 10 × 6 intensity features. Sample at four times
// that size so the browser can interpolate the rotated camera image before reduction.
const PATCH_WIDTH_PX = 40;
const PATCH_HEIGHT_PX = 24;
const WIDTH_IN_EYE_SPANS = 1.10;
const HEIGHT_IN_EYE_SPANS = 0.50;

/** Rotating a partly off-camera crop would introduce black padding that the regressor could mistake for eye features. */
function fitsInFrame(frame, eye) {
  const cosine = Math.abs(Math.cos(eye.angle));
  const sine = Math.abs(Math.sin(eye.angle));
  const halfWidth = eye.span * WIDTH_IN_EYE_SPANS / 2;
  const halfHeight = eye.span * HEIGHT_IN_EYE_SPANS / 2;
  const extentX = cosine * halfWidth + sine * halfHeight;
  const extentY = sine * halfWidth + cosine * halfHeight;
  return eye.x - extentX >= 0 && eye.x + extentX <= frame.width &&
    eye.y - extentY >= 0 && eye.y + extentY <= frame.height;
}

export class EyePatchSampler {
  constructor(document) {
    const canvas = document.createElement('canvas');
    canvas.width = PATCH_WIDTH_PX;
    canvas.height = PATCH_HEIGHT_PX;
    this.context = canvas.getContext('2d', { willReadFrequently: true });
  }

  /** Both crops come from the frozen detector image. The pupil can move within each corner-anchored crop. */
  sample(frame, face) {
    if (!fitsInFrame(frame, face.left) || !fitsInFrame(frame, face.right)) return null;
    return { left: this.crop(frame, face.left), right: this.crop(frame, face.right) };
  }

  /** Undo the corner line's tilt in radians and express the image in eye-width units. No earlier frame is blended in. */
  crop(frame, eye) {
    const ctx = this.context;
    ctx.resetTransform();
    ctx.clearRect(0, 0, PATCH_WIDTH_PX, PATCH_HEIGHT_PX);
    ctx.translate(PATCH_WIDTH_PX / 2, PATCH_HEIGHT_PX / 2);
    ctx.scale(PATCH_WIDTH_PX / (WIDTH_IN_EYE_SPANS * eye.span), PATCH_HEIGHT_PX / (HEIGHT_IN_EYE_SPANS * eye.span));
    ctx.rotate(-eye.angle);
    ctx.translate(-eye.x, -eye.y);
    ctx.drawImage(frame, 0, 0);
    return { width: PATCH_WIDTH_PX, height: PATCH_HEIGHT_PX, patch: ctx.getImageData(0, 0, PATCH_WIDTH_PX, PATCH_HEIGHT_PX) };
  }
}
