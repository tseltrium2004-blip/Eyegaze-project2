/**
 * Maps WebGazer predictions to the screen. main.js supplies estimates and frame
 * times. This module owns the marker, target highlights and feedback expiry timer.
 * It never receives pointer events or adds training samples.
 */

const MAX_FRAME_AGE_MS = 650;

/**
 * Test the age of an observation, including time spent in inference.
 * @param {number} frameTimeMs Chrome’s video presentation time on the performance clock.
 * @returns {boolean} Whether the frame is recent enough to train or display.
 */
export function isFreshFrame(frameTimeMs) {
  const ageMs = performance.now() - frameTimeMs;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < MAX_FRAME_AGE_MS;
}

/** Displays estimates for the current screen and invalidates them when frames stop. */
export class GazeFeedback {
  /**
   * @param {HTMLElement} marker Fixed-position marker centered on the prediction.
   * @param {HTMLElement[]} targets Stationary labelled targets, each containing a circular .disc.
   * @param {Function} onExpired Tells the screen to clear feedback and report a tracking gap.
   */
  constructor(marker, targets, onExpired) {
    this.marker = marker;
    this.targets = targets;
    this.onExpired = onExpired;
    this.expiryTimer = null;
    this.activeButton = null;
    this.activeRest = null;
  }

  /** Cancel the deadline and erase all visible readings on Stop, recalibration or loss. */
  clear() {
    clearTimeout(this.expiryTimer);
    this.marker.hidden = true;
    this.showSelection(null, 0, false);
    this.showRest(null);
    // Leaving a circle highlighted after its dot vanishes would still imply a current hit.
    for (const target of this.targets) target.classList.remove('hit');
  }

  /** Mark the rest area only while fresh predictions land there. A look-away can cancel in other empty space too. */
  showRest(rest) {
    if (this.activeRest === rest) return;
    this.activeRest?.classList.remove('gaze-at-rest');
    rest?.classList.add('gaze-at-rest');
    this.activeRest = rest;
  }

  /**
   * Paint dwell credit without changing layout or keyboard focus.
   * @param {HTMLButtonElement|null} button Current candidate, or null to erase the strip.
   * @param {number} fraction Accumulated inside time divided by the required duration, from 0 to 1.
   * @param {boolean} atEdge Whether the last reading was just outside this button.
   */
  showSelection(button, fraction, atEdge) {
    if (this.activeButton && this.activeButton !== button) {
      this.activeButton.classList.remove('selected', 'at-edge');
      this.activeButton.style.removeProperty('--progress');
    }
    this.activeButton = button;
    if (!button) return;
    button.classList.toggle('selected', !atEdge);
    button.classList.toggle('at-edge', atEdge);
    button.style.setProperty('--progress', (fraction * 100) + '%');
  }

  /**
   * Renew the deadline on a usable frame, even during setup when the marker is hidden.
   * @param {number} frameTimeMs Presentation time in milliseconds. A slow inference
   * consumes part of the 650 ms allowance before its result reaches the screen.
   */
  watchForSilence(frameTimeMs) {
    clearTimeout(this.expiryTimer);
    const ageMs = performance.now() - frameTimeMs;
    this.expiryTimer = setTimeout(this.onExpired, Math.max(0, MAX_FRAME_AGE_MS - ageMs));
  }

  /**
   * Draw the current controller-accepted estimate. The same point also goes to the dwell hit test.
   * @param {{x: number, y: number}} prediction Fresh, in-viewport position in CSS pixels.
   */
  showPrediction(prediction) {
    const { x, y } = prediction;

    // The controller has accounted for the sharing bar. The fixed marker and DOM
    // rectangles use the same viewport origin. Adding a field offset or device scale here
    // would shift the displayed estimate away from the measured point.
    this.marker.style.left = x + 'px';
    this.marker.style.top = y + 'px';
    this.marker.hidden = false;
    for (const target of this.targets) {
      const bounds = target.querySelector('.disc').getBoundingClientRect();
      if (!bounds.width) continue; // The passive field is hidden on the dashboard.
      const radius = bounds.width / 2;
      const centerX = bounds.left + radius;
      const centerY = bounds.top + bounds.height / 2;
      // Test the visible circle; its bounding box also contains four empty corners.
      target.classList.toggle('hit', Math.hypot(x - centerX, y - centerY) <= radius);
    }
  }
}
