/**
 * Runs one nine-point calibration for the Camera setup screen. main.js creates an
 * attempt when Calibrate is pressed and discards it on completion, resize or Stop.
 * The attempt owns the order of points, the confirmation time and the accepted
 * frame count. The camera session owns the samples in WebGazer’s regressor.
 */

// Start at the centre to learn the initial lid/head reference, then visit the perimeter.
// Each pair is a percentage of the visible browser viewport, independent of page scroll.
export const POINTS_PERCENT = [[50, 50], [10, 10], [50, 10], [90, 10], [90, 50], [90, 90], [50, 90], [10, 90], [10, 50]];
export const SAMPLES_PER_POINT = 6;
const LAYOUT_SETTLE_MS = 300;

/** A confirmed fixation advances after six usable video frames, for 54 labels in total. */
export class Calibration {
  /**
   * Displays and focuses the first point of a new attempt.
   * @param {HTMLButtonElement} point The visible button reused at each position.
   * @param {Function} recordSample Receives a usable camera observation and [x, y] in viewport CSS pixels.
   * @param {Function} report Updates the screen’s live status with a title and guidance.
   */
  constructor(point, recordSample, report) {
    this.point = point;
    this.recordSample = recordSample;
    this.report = report;
    this.pointIndex = 0;
    this.stableAfterMs = 0;
    this.showPoint();
  }

  /** Move the same button to the next fixation. Require a new confirmation at each point. */
  showPoint() {
    this.confirmedAtMs = null;
    this.sampleCount = 0;
    const [horizontal, vertical] = POINTS_PERCENT[this.pointIndex];
    this.point.style.left = horizontal + '%';
    this.point.style.top = vertical + '%';
    this.point.dataset.horizontal = 'centre';
    if (horizontal === 10) this.point.dataset.horizontal = 'left';
    if (horizontal === 90) this.point.dataset.horizontal = 'right';
    this.lastBounds = this.point.getBoundingClientRect();
    document.querySelector('#calibration-progress').textContent = 'Point ' + (this.pointIndex + 1) + ' of ' + POINTS_PERCENT.length;
    this.point.classList.remove('collecting');
    this.point.querySelector('span').textContent = 'Confirm';
    this.point.setAttribute('aria-label', 'Confirm calibration point ' + (this.pointIndex + 1));
    this.point.focus({ preventScroll: true });
    this.describePoint();
  }

  /** Restore the appropriate instruction after a missing face returns to the camera. */
  describePoint() {
    if (this.confirmedAtMs === null) {
      const progress = 'Calibration · ' + (this.pointIndex + 1) + ' of ' + POINTS_PERCENT.length;
      this.report(progress, 'Look at the cross. You or a helper can click it or press Enter, then keep looking until it moves.');
    } else {
      this.report('Hold your gaze', 'Keep looking at this cross while ' + SAMPLES_PER_POINT + ' camera frames are collected.');
    }
  }

  /** Pause through a moving sharing bar. Frames presented before the final settled position cannot label it. */
  pauseForLayout() {
    this.lastBounds = this.point.getBoundingClientRect();
    this.stableAfterMs = performance.now() + LAYOUT_SETTLE_MS;
  }

  get hasStarted() {
    return this.pointIndex > 0 || this.confirmedAtMs !== null;
  }

  /** Arm this point once. A native button click from mouse, Enter or Space follows this path. */
  confirm() {
    if (this.confirmedAtMs !== null) return;
    this.confirmedAtMs = performance.now();
    this.point.classList.add('collecting');
    this.point.querySelector('span').textContent = 'Hold gaze';
    this.describePoint();
  }

  /**
   * Accept one fresh, usable observation from main.js while calibration is active.
   * @param {object} observation Aligned eye patches and measured face geometry from the same frame.
   * @param {number} frameTimeMs When Chrome presented the frame, in performance-clock milliseconds.
   * @returns {boolean} True when the final sample of the final point has been stored.
   */
  collectSample(observation, frameTimeMs) {
    const bounds = this.point.getBoundingClientRect();
    if (['x', 'y', 'width', 'height'].some(key => Math.abs(bounds[key] - this.lastBounds[key]) > 0.1)) {
      this.pauseForLayout();
    }
    if (frameTimeMs <= this.stableAfterMs) {
      this.report('Position settling', 'Keep looking at the cross. Sampling resumes when the window settles.');
      return false;
    }
    this.describePoint();
    // An inference that started before confirmation may finish after the button press.
    // Its eyes could still be looking at the previous point.
    if (this.confirmedAtMs === null || frameTimeMs <= this.confirmedAtMs) return false;

    // The centre of the cross is the intended fixation, in viewport CSS pixels.
    // The caller adds only the measured sharing-bar inset to this centre. Page scroll,
    // the old panel origin and Retina scale never enter the training label.
    const center = [bounds.left + bounds.width / 2, bounds.top + bounds.height / 2];
    this.recordSample(observation, center);
    this.sampleCount += 1;
    this.point.querySelector('span').textContent = this.sampleCount + ' / ' + SAMPLES_PER_POINT;
    if (this.sampleCount < SAMPLES_PER_POINT) return false;

    this.pointIndex += 1;
    if (this.pointIndex === POINTS_PERCENT.length) return true;
    this.showPoint();
    return false;
  }
}
