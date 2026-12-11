/** Relate Chrome's shared-tab viewport to the viewport used for calibration, in CSS pixels. */
export class RecordingViewport {
  windowBeforeShare = null;

  /**
   * Remember the desktop window before the picker opens. Return a cleanup function for
   * this request. A cancelled picker can still deliver a display track after a retry.
   */
  begin() {
    if (!this.windowBeforeShare || !this.sameWindow()) {
      this.windowBeforeShare = {
        width: innerWidth, height: innerHeight, lastHeight: innerHeight,
        outerWidth, outerHeight, screenX, screenY, pixelRatio: devicePixelRatio,
        activeRequests: 0
      };
    }
    const saved = this.windowBeforeShare;
    saved.activeRequests++;
    return () => { saved.activeRequests--; };
  }

  /** Window movement, an actual window resize and a zoom change use the ordinary layout checks. */
  sameWindow() {
    const saved = this.windowBeforeShare;
    return saved.width === innerWidth && saved.outerWidth === outerWidth && saved.outerHeight === outerHeight &&
      saved.screenX === screenX && saved.screenY === screenY && saved.pixelRatio === devicePixelRatio;
  }

  /** A frame can arrive after Chrome lays out the page but before it delivers the resize event. */
  get heightChanged() {
    return this.windowBeforeShare !== null && this.windowBeforeShare.lastHeight !== innerHeight;
  }

  /**
   * @returns {boolean} True for a change in the height taken by Chrome's top sharing bar.
   * The bottom of this desktop tab stays in place. The origin moves down by the measured
   * height loss. Responsive controls can independently move within that viewport.
   */
  update() {
    const saved = this.windowBeforeShare;
    if (!saved) return false;
    if (!this.sameWindow() || innerHeight > saved.height) {
      this.windowBeforeShare = null;
      return false;
    }
    const changed = innerHeight !== saved.lastHeight;
    saved.lastHeight = innerHeight;
    // Stopping the encoder releases the display track first. Chrome removes its bar
    // afterwards, across several resize events, while the same camera is still trained.
    if (saved.activeRequests === 0 && innerHeight === saved.height) this.windowBeforeShare = null;
    return changed;
  }

  get insetY() {
    const saved = this.windowBeforeShare;
    return saved ? saved.height - saved.lastHeight : 0;
  }
}
