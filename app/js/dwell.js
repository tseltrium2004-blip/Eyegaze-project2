/** Count deliberate fixations from frame observations. This module owns no DOM, camera or clock. */
export const EDGE_BAND_PX = 24;
export const EDGE_GRACE_MS = 200;
export const MAX_FRAME_GAP_MS = 250;
export const NEUTRAL_HOLD_MS = 300;

export class DwellSelection {
  constructor() {
    this.disarm();
  }

  /** A screen change can put a button under the old fixation. Wait for a neutral look and a fresh entry. */
  disarm() {
    this.armed = false;
    this.interrupt();
  }

  /** Missing evidence breaks both a fixation and any partial neutral hold. */
  interrupt() {
    this.lastFrameMs = null;
    this.neutralSinceMs = null;
    this.clearCandidate();
  }

  clearCandidate() {
    this.candidate = null;
    this.creditMs = 0;
    this.edgeDeadlineMs = null;
  }

  /**
   * Consume one fresh, in-viewport observation in presentation order.
   * @param {{inside: HTMLButtonElement|null, nearCandidate: boolean, neutral: boolean}} hit
   *   Button under the gaze point, proximity to the current candidate, and clearance from all controls.
   * @param {number} frameTimeMs Source presentation time in monotonic milliseconds.
   * @param {number} durationMs Required inside time for this selection, in milliseconds.
   * @returns {HTMLButtonElement|null} Completed button, once. Disarms before handing it to the caller.
   */
  observe(hit, frameTimeMs, durationMs) {
    const previousMs = this.lastFrameMs;
    if (!Number.isFinite(frameTimeMs) || (previousMs !== null && frameTimeMs <= previousMs)) {
      this.interrupt();
      return null;
    }
    const intervalMs = previousMs === null ? 0 : frameTimeMs - previousMs;
    if (intervalMs > MAX_FRAME_GAP_MS) this.interrupt();
    this.lastFrameMs = frameTimeMs;

    if (!this.armed) {
      if (!hit.neutral) this.neutralSinceMs = null;
      else if (this.neutralSinceMs === null) this.neutralSinceMs = frameTimeMs;
      else if (frameTimeMs - this.neutralSinceMs >= NEUTRAL_HOLD_MS) this.armed = true;
      return null;
    }

    if (this.edgeDeadlineMs !== null && frameTimeMs >= this.edgeDeadlineMs) this.clearCandidate();
    if (!hit.inside) {
      if (this.candidate && hit.nearCandidate) {
        // A brief edge crossing may be jitter. Keep the credit, but outside time
        // earns nothing and subsequent outside frames cannot extend this deadline.
        if (this.edgeDeadlineMs === null) this.edgeDeadlineMs = frameTimeMs + EDGE_GRACE_MS;
      } else {
        this.clearCandidate();
      }
      return null;
    }

    if (this.candidate !== hit.inside) {
      this.clearCandidate();
      this.candidate = hit.inside;
    } else if (this.edgeDeadlineMs !== null) {
      this.edgeDeadlineMs = null; // First frame back establishes a new inside interval.
    } else {
      this.creditMs += intervalMs;
    }
    if (this.creditMs < durationMs) return null;

    const selected = this.candidate;
    this.disarm();
    return selected;
  }
}
