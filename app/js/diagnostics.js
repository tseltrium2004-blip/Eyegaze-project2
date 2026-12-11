/** Coordinate calibration or gaze recordings, their diagnostic readouts and one local download. */
import { TabRecorder, CLIP_LENGTH_MS } from './tab-recorder.js?v=fec1202fbc32';

const $ = selector => document.querySelector(selector);
const instructions = [
  { from: 0, side: 'left', label: 'Settle', instruction: 'Look at Left and settle.' },
  { from: 5, side: 'left', label: 'Blink', instruction: 'Keep looking at Left and blink naturally.' },
  { from: 10, side: 'left', label: 'Turn ↩', instruction: 'Keep looking at Left. Turn your head slightly, then return.' },
  { from: 20, side: 'right', label: 'Look here', instruction: 'Look at Right.' },
  { from: 25, side: 'left', label: 'Look back', instruction: 'Look back at Left.' }
];

export class Diagnostics {
  constructor(beginCalibration, beginTabSharing, faceGuide) {
    this.enabled = false;
    this.phase = 'idle';
    this.view = 'setup';
    this.cameraPhase = 'idle';
    this.beginCalibration = beginCalibration;
    this.faceGuide = faceGuide;
    this.stream = null;
    this.url = null;
    this.message = '';
    this.recorder = new TabRecorder({
      onShareRequest: beginTabSharing,
      onState: (phase, message) => this.recordingStateChanged(phase, message),
      onTime: elapsedMs => this.updateClock(elapsedMs),
      onClip: (blob, date, kind) => this.offerClip(blob, date, kind)
    });
    $('#diagnostics-open').addEventListener('click', () => this.setEnabled(true));
    $('#diagnostics-close').addEventListener('click', () => this.setEnabled(false));
    $('#record-calibration').addEventListener('click', () => {
      if (this.canRecord('calibration')) this.recorder.start('calibration');
    });
    $('#record-clip').addEventListener('click', () => {
      if (this.canRecord('gaze')) this.recorder.start('gaze');
    });
    $('#stop-clip').addEventListener('click', () => this.recorder.stop());
    $('#discard-clip').addEventListener('click', () => this.discard());
    $('#save-clip').addEventListener('click', () => {
      // Let the browser consume the download URL before releasing the blob.
      const saved = this.url;
      setTimeout(() => { if (saved === this.url) this.discard(); }, 0);
    });
    this.render();
  }

  /** Follow the camera owner's actual phase; the ready, calibrating and checking screens have different recording choices. */
  update(view, cameraPhase, stream) {
    const previous = this.cameraPhase;
    this.view = view;
    this.cameraPhase = cameraPhase;
    this.stream = stream;
    if (view !== 'setup' || !stream) {
      this.recorder.stop('Camera setup ended.');
    } else if (this.recorder.kind === 'gaze' && cameraPhase !== 'checking') {
      this.recorder.stop('The calibrated gaze check ended.');
    } else if (this.recorder.kind === 'calibration' && previous === 'calibrating') {
      if (cameraPhase === 'ready') this.recorder.stop('The calibration field moved.');
      if (cameraPhase === 'checking') this.recorder.calibrationComplete();
    }
    this.render();
  }

  /** Present point one on the native recording-start event, so calibration begins only after capture is running. */
  recordingStateChanged(phase, message) {
    const moveFocus = phase === 'choosing' && document.activeElement.matches('#record-calibration, #record-clip');
    this.phase = phase;
    this.message = message;
    if (phase !== 'recording') this.clearCue();
    const recordingCalibration = this.recorder.kind === 'calibration';
    $('#point').disabled = recordingCalibration && phase === 'starting';
    if (recordingCalibration && phase === 'recording') this.beginCalibration();
    if (recordingCalibration && phase === 'recording') $('#point').focus({ preventScroll: true });
    this.render();
    if (moveFocus) $('#stop-clip').focus({ preventScroll: true });
  }

  /** Preserve the page's existing scroll offset when moving it into or out of the diagnostics row. */
  setEnabled(enabled, restoreFocus = true) {
    if (this.enabled === enabled) return;
    const page = $('#page-content');
    const scrollOffset = window.scrollY + page.scrollTop;
    this.enabled = enabled;
    if (!enabled) this.recorder.stop('Diagnostics switched off.');
    this.message = '';
    document.body.classList.toggle('diagnosing', enabled);
    $('#diagnostics-bar').hidden = !enabled;
    let clipSlot = enabled ? '#clip-in-bar' : '#clip-in-page';
    if (!enabled && $('#calibration-layer').open) clipSlot = '#calibration-download-slot';
    $(clipSlot).append($('#diagnostic-clip'));
    this.faceGuide.place(enabled);
    this.render();
    if (this.stream || enabled || document.body.classList.contains('with-gaze-scroll')) {
      // Chrome can retain a small document offset after the inner pane takes
      // over scrolling. Count that offset once to keep the trained cross still.
      window.scrollTo(0, 0);
      page.scrollTop = scrollOffset - window.scrollY;
    } else {
      window.scrollTo(0, scrollOffset);
    }
    if (restoreFocus) {
      const next = enabled ? $('#diagnostics-close') : $('#diagnostics-open');
      (next.hidden ? $('#screen-title') : next).focus({ preventScroll: true });
    }
  }

  canRecord(kind) {
    if (!this.enabled || this.view !== 'setup' || !this.stream || this.phase !== 'idle' || this.url || !this.recorder.supported) return false;
    if (kind === 'gaze') return this.cameraPhase === 'checking';
    return ['ready', 'calibrating', 'checking'].includes(this.cameraPhase);
  }

  /** Describe the last observation, the eligibility decision and actual dwell state independently.
   * Keep the same text between frames so changes do not repeatedly announce or repaint the row. */
  showTracking(fresh, interaction, dwell) {
    for (const [id, text] of [['#estimate-state', fresh ? 'Fresh' : 'None'], ['#quality-state', interaction], ['#dwell-state', dwell]]) {
      const element = $(id);
      if (element.textContent !== text) element.textContent = text;
    }
  }

  /** Use the current camera state even after an error: a lost calibration must offer an enabled way to record again. */
  idleHint() {
    if (!this.recorder.supported) return 'Tab recording is unavailable in this browser. Use desktop Chrome on localhost.';
    if (this.url) return 'Download or discard this clip before recording another.';
    if (this.view !== 'setup') return 'Return to Camera setup to record.';
    if (this.cameraPhase === 'starting') return 'Waiting for the camera.';
    if (!this.stream) return 'Start the camera to record calibration.';
    if (this.cameraPhase === 'ready') return 'Choose Record calibration, then share this Camera setup tab. You can also choose Calibrate.';
    if (this.cameraPhase === 'calibrating') return 'Continue at the cross, or choose Restart and record calibration to record from point one.';
    return 'Choose Record 30 seconds for the gaze check, or Recalibrate and record. In Chrome, share this Camera setup tab.';
  }

  render() {
    $('#diagnostics-open').hidden = this.view !== 'setup';
    const busy = this.phase !== 'idle';
    $('#record-clip').hidden = busy || this.cameraPhase !== 'checking';
    $('#record-clip').disabled = !this.canRecord('gaze');
    const recordCalibration = $('#record-calibration');
    recordCalibration.hidden = busy;
    recordCalibration.disabled = !this.canRecord('calibration');
    let label = 'Record calibration';
    if (this.cameraPhase === 'checking') label = 'Recalibrate and record';
    if (this.cameraPhase === 'calibrating') label = 'Restart and record calibration';
    recordCalibration.textContent = label;
    $('#stop-clip').hidden = !busy;
    $('#stop-clip').disabled = this.phase === 'finishing';
    $('#clip-clock').hidden = this.phase !== 'recording';
    $('#diagnostic-clip').hidden = !this.url;
    if (this.phase === 'recording') {
      if (this.recorder.kind === 'calibration') {
        $('#recorder-note').textContent = this.cameraPhase === 'checking'
          ? 'Calibration complete. Recording the Check your gaze view.'
          : 'Recording calibration. Confirm each cross when ready.';
      }
      return;
    }
    const hint = busy ? '' : this.idleHint();
    $('#recorder-note').textContent = [this.message, hint].filter(Boolean).join(' ');
  }

  /** Calibration shows elapsed seconds without a deadline. The separate gaze test counts down and gives timed cues. */
  updateClock(elapsedMs) {
    if (this.recorder.kind === 'gaze') {
      this.showInstruction(elapsedMs);
    } else {
      const elapsed = Math.floor(elapsedMs / 1000) + ' s recorded';
      if ($('#clip-clock').textContent !== elapsed) $('#clip-clock').textContent = elapsed;
    }
  }

  /** Anchor each instruction to its passive target. Only paint changes as the recording clock advances. */
  showInstruction(elapsedMs) {
    const seconds = Math.floor(elapsedMs / 1000);
    const cue = instructions.findLast(step => step.from <= seconds);
    if (this.cue !== cue) {
      this.clearCue();
      this.cue = cue;
      $('.' + cue.side + ' .target-cue').textContent = cue.label;
      $('#recorder-note').textContent = 'Instruction · ' + cue.instruction;
    }
    const remaining = Math.max(0, CLIP_LENGTH_MS / 1000 - seconds) + ' s remaining';
    if ($('#clip-clock').textContent !== remaining) $('#clip-clock').textContent = remaining;
  }

  clearCue() {
    if (this.cue) $('.' + this.cue.side + ' .target-cue').textContent = '';
    this.cue = null;
    $('#clip-clock').textContent = '';
  }

  /** Create a local object URL only after the encoder delivered its final bytes. */
  offerClip(blob, date, kind) {
    const link = $('#save-clip');
    this.url = URL.createObjectURL(blob);
    link.href = this.url;
    const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const prefix = kind === 'calibration' ? 'gaze-calibration-' : 'gaze-baseline-';
    link.download = prefix + date.toISOString().replace(/:/g, '-') + '.' + extension;
    if (!this.enabled) $('#announcement').textContent = 'Your recording is ready to download.';
  }

  discard() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    $('#save-clip').removeAttribute('href');
    this.message = '';
    this.render();
  }

  endSession() {
    this.recorder.endSession();
    this.phase = 'idle';
    this.setEnabled(false, false);
    this.clearCue();
    this.discard();
  }
}
