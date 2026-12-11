/** Measure one Face Mesh result and learn the usable range from this session's confirmed fixations. */
const DEG_PER_RAD = 180 / Math.PI;
const MIN_EYE_WIDTH_PX = 8;
const MIN_OPENING_RATIO = 0.075;
const FIRST_POINT_OPENING_FRACTION = 0.55;
const OPENING_FRACTION_OF_LOW_NORMAL = 0.75;
const BASE_TURN_DEG = 18;
const MAX_TURN_DEG = 30;
const MAX_SHIFT_EYE_SPANS = 0.5;
const MAX_SCALE_CHANGE = 0.30;
// The first (centre) fixation still supplies six observations; the final reference
// uses every accepted observation regardless of the number of perimeter points.
const MIN_REFERENCE_SAMPLES = 6;

// Indices follow the 468-point mesh used by WebGazer 3.5.3. Each pair of corners
// is ordered from image left to image right, including the subject's left eye.
const LEFT_EYE = { corners: [362, 263], upper: 386, lower: 374 };
const RIGHT_EYE = { corners: [33, 133], upper: 159, lower: 145 };
const FOREHEAD = 10;
const CHIN = 152;

/** Measure lid separation perpendicular to the corner line, as a fraction of the eye's width. */
function measureEye(points, indices, width, height) {
  const [a, b] = indices.corners.map(index => points[index]);
  const upper = points[indices.upper];
  const lower = points[indices.lower];
  for (const p of [a, b, upper, lower]) {
    if (!p || ![p[0], p[1], p[2]].every(Number.isFinite) ||
        p[0] < 0 || p[0] >= width || p[1] < 0 || p[1] >= height) return null;
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const span = Math.hypot(dx, dy);
  if (span < MIN_EYE_WIDTH_PX) return null;
  const opening = Math.abs(dx * (lower[1] - upper[1]) - dy * (lower[0] - upper[0])) / (span * span);
  return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, span, angle: Math.atan2(dy, dx), opening };
}

/**
 * Read synchronous [x,y,z] camera-space landmarks from one successful detection.
 * Angles are approximate orientation cues in degrees. Image position and scale use
 * camera-width units. No part of this measurement uses the predicted screen point.
 */
export function measureFace(points, width, height) {
  if (!points || !(width > 0 && height > 0)) return null;
  const left = measureEye(points, LEFT_EYE, width, height);
  const right = measureEye(points, RIGHT_EYE, width, height);
  if (!left || !right) return null;
  const a = points[RIGHT_EYE.corners[0]];
  const b = points[LEFT_EYE.corners[1]];
  const top = points[FOREHEAD];
  const bottom = points[CHIN];
  if (![top, bottom].every(p => p && [p[0], p[1], p[2]].every(Number.isFinite))) return null;
  const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const faceHeight = Math.hypot(bottom[0] - top[0], bottom[1] - top[1]);
  if (span < MIN_EYE_WIDTH_PX * 2 || faceHeight < MIN_EYE_WIDTH_PX * 2) return null;
  return {
    left, right, leftOpening: left.opening, rightOpening: right.opening,
    x: (a[0] + b[0]) / (2 * width), y: (a[1] + b[1]) / (2 * width), size: span / width,
    yaw: Math.atan2(b[2] - a[2], span) * DEG_PER_RAD,
    pitch: Math.atan2(bottom[2] - top[2], faceHeight) * DEG_PER_RAD,
    roll: Math.atan2(b[1] - a[1], b[0] - a[0]) * DEG_PER_RAD
  };
}

/** Use the largest change of the three axes. Roll wraps at the seam of the angle scale. */
function turnDegrees(face, reference) {
  const roll = Math.abs(face.roll - reference.roll);
  return Math.max(Math.abs(face.yaw - reference.yaw), Math.abs(face.pitch - reference.pitch), Math.min(roll, 360 - roll));
}

function percentile(values, fraction) {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * fraction)];
}

/** Derive one eye's minimum usable opening ratio from the confirmed calibration observations. */
function openingLimit(samples, eye, acrossAllPoints) {
  const openings = samples.map(sample => sample[eye]);
  // At point one we have not yet sampled naturally narrower downward looks.
  if (!acrossAllPoints) return percentile(openings, 0.5) * FIRST_POINT_OPENING_FRACTION;
  // The camera may capture closing lids and miss the instant of full closure.
  // Leave a quarter of the low end of this person's open-eye range as a margin.
  return percentile(openings, 0.1) * OPENING_FRACTION_OF_LOW_NORMAL;
}

export class TrackingQuality {
  samples = [];
  reference = null;

  /** Learn only from frames that actually teach the regressor. A blink between points never moves the reference. */
  addCalibrationSample(face) {
    this.samples.push(face);
    if (this.samples.length === MIN_REFERENCE_SAMPLES) this.learnReference(false);
  }

  /** Freeze the medians and normal variation once the configured calibration sequence is complete. */
  finishCalibration() {
    this.learnReference(true);
    this.samples = [];
  }

  /** Use a permissive centre-point reference until calibration has sampled naturally narrower, downward looks too. */
  learnReference(acrossAllPoints) {
    const centre = {};
    for (const key of ['x', 'y', 'size', 'yaw', 'pitch', 'roll']) {
      centre[key] = percentile(this.samples.map(sample => sample[key]), 0.5);
    }
    centre.minLeftOpening = openingLimit(this.samples, 'leftOpening', acrossAllPoints);
    centre.minRightOpening = openingLimit(this.samples, 'rightOpening', acrossAllPoints);
    // Give an ordinary turn room, plus the variation seen across calibration. A few
    // extreme samples should not make large turns eligible for the rest of the session.
    const variation = percentile(this.samples.map(sample => turnDegrees(sample, centre)), 0.9);
    centre.turnLimit = Math.min(MAX_TURN_DEG, BASE_TURN_DEG + variation);
    this.reference = centre;
  }

  /** Return a visible reason to pause, or null when this frame can train or interact. */
  rejection(face) {
    if (!face) return 'Eyes not clear';
    const ref = this.reference;
    const leftMinimum = Math.max(MIN_OPENING_RATIO, ref?.minLeftOpening ?? 0);
    const rightMinimum = Math.max(MIN_OPENING_RATIO, ref?.minRightOpening ?? 0);
    if (face.leftOpening < leftMinimum || face.rightOpening < rightMinimum) return 'Lids narrowed';
    if (!ref) return null;
    const shift = Math.hypot(face.x - ref.x, face.y - ref.y) / ref.size;
    const scaleChange = Math.abs(face.size / ref.size - 1);
    if (turnDegrees(face, ref) > ref.turnLimit || shift > MAX_SHIFT_EYE_SPANS || scaleChange > MAX_SCALE_CHANGE) {
      return 'Head position changed';
    }
    return null;
  }
}
