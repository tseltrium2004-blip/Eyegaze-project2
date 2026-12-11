/** Application entry point. Owns screen navigation, camera phases, preferences and action eligibility. */
import { CameraSession } from './camera.js?v=88b056975602';
import { FaceGuide } from './face-guide.js?v=0082a106a2f3';
import { Calibration } from './calibration.js?v=8e077de00f48';
import { GazeFeedback, isFreshFrame } from './gaze-feedback.js?v=67ba14bdf1fd';
import { DwellSelection, EDGE_BAND_PX, MAX_FRAME_GAP_MS } from './dwell.js?v=b162136d66d9';
import { DEFAULTS, DWELL_TIMES_MS, readPreferences, savePreference, removeSavedPreferences } from './preferences.js?v=7dc61cde3949';
import { Diagnostics } from './diagnostics.js?v=6995dabde0f5';
import { RecordingViewport } from './recording-viewport.js?v=7d857dc72c88';

const RECOVERY_GUIDANCE = {
  'Eyes not clear': 'Face the camera in even light with both eyes visible.',
  'Lids narrowed': 'Tracking resumes as your eyes reopen.',
  'Head position changed': 'Return toward your calibration position. Small movements are welcome.',
  'No fresh frame': 'Waiting for a new camera frame.',
  'No estimate': 'Waiting for a new gaze estimate.',
  'Outside window': 'Look back at a cross. Choose Recalibrate if the marker stays outside the window.',
  'Recovering': 'Checking the next fresh observation.'
};
const CROSS_CHECK = 'Park the mouse. Look at each cross for three seconds, Left then Right.';
const GAZE_GUIDANCE = CROSS_CHECK + ' Look at rest briefly, then Open Home.';
const VIEW_TITLES = { setup: 'Camera setup', home: 'Home', settings: 'Settings', help: 'Help', paused: 'Gaze paused', ended: 'Session ended' };
const INSTRUCTIONS = {
  home: 'Choose Settings or Help. Look at the central cross to select by gaze.',
  settings: 'Choose your text size, contrast and gaze dwell time.',
  help: 'Use gaze, click a button, or press Tab and then Enter or Space. Choose Home to return.',
  paused: 'Your calibrated camera is still on. Look at rest, then hold on Resume gaze.'
};

const $ = selector => document.querySelector(selector);
const startButton = $('#start');
const calibrateButton = $('#calibrate');
const stopButton = $('#stop');
const pointButton = $('#point');
const calibrationLayer = $('#calibration-layer');
const diagnosticBar = $('#diagnostics-bar');
const diagnosticHome = document.createComment('Diagnostics toolbar home');
diagnosticBar.before(diagnosticHome);
const diagnosticToggleHome = document.createComment('Diagnostics switch home');
$('#diagnostics-open').before(diagnosticToggleHome);
let calibrationViewport = null;
const targets = [...document.querySelectorAll('.target')];
const field = $('#field');
const cameraState = $('#camera-state');
const statusTitle = $('#status-title');
const guidance = $('#guidance');
const heading = $('#screen-title');
const pageContent = $('#page-content');
const scrollControls = $('#gaze-scroll');
const feedback = new GazeFeedback($('#marker'), targets, trackingGap);
const dwell = new DwellSelection();
const recordingViewport = new RecordingViewport();
const faceGuide = new FaceGuide();
const diagnostics = new Diagnostics(beginCalibration, beginTabSharing, faceGuide);
const hitRegions = [...document.querySelectorAll('button[data-action], [data-rest]')];

let session = null;
let phase = 'idle';
let view = 'setup';
let resumeView = 'home';
let calibration = null;
let calibratedViewport = null;
let ignoreFramesThroughMs = 0;
let lastFrameMs = null;
let recovering = false;
let firstRecoveryFrameMs = null;
let previousLayout = null;
let edgeTimer = null;
const preferences = readPreferences();

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function report(title, detail) {
  setText(statusTitle, title);
  setText(guidance, detail);
  if (calibrationLayer.open) setText($('#calibration-instruction'), title + '. ' + detail);
}

/** Apply a single explicit choice, or restore all three defaults. Retain the trained camera session. */
function changePreference(name, value, message) {
  // Larger text can place another button under the same eyes. Discard partial
  // dwell before reflow and require a neutral look before accepting a new entry.
  resetInteraction();
  const previousFocus = document.activeElement;
  let saved;
  if (name === 'defaults') {
    Object.assign(preferences, DEFAULTS);
    saved = removeSavedPreferences();
  } else {
    if (value === preferences[name]) return;
    preferences[name] = value;
    saved = savePreference(name, value);
  }
  renderPreferences();
  // Disabling a focused adjustment drops native focus. Keep the other direction reachable.
  if (previousFocus.matches('#settings-view button:disabled')) {
    $('#settings-view [data-action="shorter"]:enabled, #settings-view [data-action="longer"]:enabled').focus();
  }
  updateScrollControls();
  if (phase === 'checking') {
    previousLayout = readLayout();
    ignoreFramesThroughMs = performance.now();
  }
  setText($('#announcement'), message + (saved ? '' : ' Applied for this visit only.'));
}

/** Update the whole document and expose the same current choices to sighted and screen reader users. */
function renderPreferences() {
  document.documentElement.dataset.textSize = preferences.textSize;
  document.documentElement.dataset.contrast = preferences.highContrast;
  for (const button of document.querySelectorAll('#settings-view [aria-pressed]')) {
    const chosen = button.dataset.action === 'contrast' ? preferences.highContrast : preferences.textSize;
    button.setAttribute('aria-pressed', String(button.dataset.value === chosen));
  }
  const { dwellTimeMs } = preferences;
  $('[data-action="shorter"]').disabled = dwellTimeMs === DWELL_TIMES_MS[0];
  $('[data-action="longer"]').disabled = dwellTimeMs === DWELL_TIMES_MS.at(-1);
  const seconds = (dwellTimeMs / 1000).toFixed(1);
  const duration = $('#duration');
  setText(duration, seconds + ' seconds');
  duration.setAttribute('aria-valuenow', seconds);
  duration.setAttribute('aria-valuetext', duration.textContent);
}

function changeDwellTime(step) {
  const next = DWELL_TIMES_MS[DWELL_TIMES_MS.indexOf(preferences.dwellTimeMs) + step];
  if (next) changePreference('dwellTimeMs', next, 'Dwell time changed to ' + (next / 1000).toFixed(1) + ' seconds.');
}

/** Update native control availability before accepting pointer, keyboard or gaze input. */
function updateControls() {
  const trained = phase === 'checking';
  startButton.disabled = phase !== 'idle';
  stopButton.disabled = phase === 'idle';
  calibrateButton.disabled = phase !== 'ready' && !trained;
  setText(calibrateButton.querySelector('span'), trained ? 'Recalibrate' : 'Calibrate');
  pointButton.hidden = phase !== 'calibrating';
  for (const target of targets) target.hidden = phase === 'calibrating';
  $('#setup-next').hidden = !trained;
  $('#continue').hidden = trained;

  for (const action of ['pause', 'calibrate', 'stop']) {
    const button = $('.session-controls [data-action="' + action + '"]');
    button.hidden = !trained || (action === 'pause' && view === 'paused');
  }
  $('.session-controls [data-action="setup"]').hidden = trained;
  let mode = 'Camera off';
  if (trained) mode = view === 'paused' ? 'Camera on · Gaze paused' : 'Camera on · Gaze active';
  setText($('#input-mode'), mode);
  updateCalibrationLayer();
  // Render the completed field before the recorder captures its closing seconds.
  diagnostics.update(view, phase, session?.video.srcObject ?? null);
}

function setPhase(next) {
  phase = next;
  updateControls();
}

/** Give a calibrated user a gaze route to controls below the viewport. The dock occupies its own row. */
function updateScrollControls() {
  const dashboard = phase === 'checking' && ['home', 'settings', 'help'].includes(view);
  const header = diagnostics.enabled ? $('#diagnostics-bar') : $('.masthead');
  const availableHeight = window.innerHeight - header.offsetHeight;
  const needed = dashboard && pageContent.scrollHeight > availableHeight + 1;
  scrollControls.hidden = !needed;
  document.body.classList.toggle('with-gaze-scroll', needed);
  if (!needed) return;
  const focused = document.activeElement;
  $('[data-action="scroll-up"]').disabled = pageContent.scrollTop <= 1;
  $('[data-action="scroll-down"]').disabled = pageContent.scrollTop + pageContent.clientHeight >= pageContent.scrollHeight - 1;
  if (focused.matches('#gaze-scroll button:disabled')) scrollControls.querySelector('button:enabled')?.focus({ preventScroll: true });
}

/** Clear old gaze credit, then scroll by part of the visible page so adjacent positions overlap. */
function scrollPage(direction) {
  resetInteraction();
  pageContent.scrollBy({ top: direction * pageContent.clientHeight * 0.7, behavior: 'instant' });
  updateScrollControls();
}

function setCameraLabel(text, on) {
  setText(cameraState, text);
  cameraState.classList.toggle('on', on);
}

function describeSelection() {
  let message = 'Use Tab and Enter, or click a button.';
  if (phase === 'checking') {
    message = dwell.armed ? 'Hold your gaze on a button to select.' : 'Look at rest briefly before your next selection.';
  }
  setText($('#gaze-status'), message);
}

/** Discard pending input, including inferences started on the previous layout but delivered later. */
function resetInteraction() {
  ignoreFramesThroughMs = performance.now();
  lastFrameMs = null;
  previousLayout = null;
  firstRecoveryFrameMs = null;
  clearTimeout(edgeTimer);
  dwell.disarm();
  feedback.clear();
  faceGuide.clear();
  diagnostics.showTracking(false, 'Waiting', 'Off');
  describeSelection();
}

/**
 * Switch the visible screen in this document and focus its heading. The stream and regressor
 * belong to the session, so normal navigation only resets the interaction and frame cutoff.
 * @param {keyof typeof VIEW_TITLES} next Destination screen.
 */
function navigate(next) {
  resetInteraction();
  view = next;
  $('#setup').hidden = next !== 'setup';
  $('#ended').hidden = next !== 'ended';
  $('#dashboard').hidden = !Object.hasOwn(INSTRUCTIONS, next);
  for (const name of Object.keys(INSTRUCTIONS)) $('#' + name + '-view').hidden = next !== name;
  setText(heading, VIEW_TITLES[next]);
  const instruction = next === 'home' && !session ? 'Choose Settings or Help.' : INSTRUCTIONS[next];
  setText($('#view-instruction'), instruction ?? '');
  document.title = heading.textContent + ' · Eye-Gaze Controlled Web Interface';
  updateControls();
  updateScrollControls();
  heading.focus();
  window.scrollTo(0, 0);
  pageContent.scrollTop = 0;
}

/** Clear the ring, highlight and dwell together. A finite estimate can still come from unusable eyes. */
function showRecovery(reason, fresh, frameTimeMs) {
  clearTimeout(edgeTimer);
  feedback.clear();
  // Frames on either side of lost tracking do not prove one continuous look at a button.
  // Clearing the credit here makes a recovered gaze earn the whole hold again.
  dwell.interrupt();
  diagnostics.showTracking(fresh, reason, 'Off');
  const instruction = RECOVERY_GUIDANCE[reason];
  if (view !== 'setup') {
    setText($('#gaze-status'), 'Tracking recovering. ' + instruction);
    if (view !== 'paused') setText($('#input-mode'), 'Camera on · Tracking recovering');
  } else if (phase === 'ready' || phase === 'checking' || phase === 'calibrating') {
    let title = 'Tracking recovering';
    if (['Eyes not clear', 'No fresh frame', 'No estimate'].includes(reason)) title = 'Waiting for a clear view';
    if (reason === 'Outside window') title = 'Estimate outside the window';
    report(title, instruction);
  }
  // A rejected but fresh prediction must also expire if the next camera frame never arrives.
  if (frameTimeMs !== null) feedback.watchForSilence(frameTimeMs);
}

function trackingGap(reason = 'No fresh frame', fresh = false, frameTimeMs = null) {
  if (reason === 'No fresh frame') faceGuide.clear();
  recovering = true;
  firstRecoveryFrameMs = null;
  showRecovery(reason, fresh, frameTimeMs);
}

/** After an interruption, two consecutive usable observations establish recovery. Neither can inherit dwell credit. */
function readyAfterGap(frameTimeMs, freshEstimate) {
  if (!recovering) return true;
  if (firstRecoveryFrameMs === null || frameTimeMs - firstRecoveryFrameMs > MAX_FRAME_GAP_MS) {
    firstRecoveryFrameMs = frameTimeMs;
    showRecovery('Recovering', freshEstimate, frameTimeMs);
    return false;
  }
  recovering = false;
  firstRecoveryFrameMs = null;
  return true;
}

/** Release this session and translate camera errors into a specific retry instruction. */
function cameraFailure(error) {
  let detail = error.message;
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    detail = 'Allow camera access in Chrome’s site controls and system privacy settings, then choose Start camera.';
  } else if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    detail = 'Connect or enable a webcam, then choose Start camera.';
  } else if (error.name === 'NotReadableError') {
    detail = 'Close other apps using the camera, check system camera access, then choose Start camera.';
  }
  stopSession();
  report('Could not continue', detail);
}

/** A pending permission reply or inference can affect only the CameraSession that requested it. */
async function startSession() {
  if (session) return;
  const current = new CameraSession({
    onStage(title, detail, cameraOn) {
      if (session !== current) return;
      report(title, detail);
      if (cameraOn) {
        setCameraLabel('Camera on', true);
        faceGuide.attach(current.video.srcObject, current.library.params.faceFeedbackBoxRatio);
        diagnostics.update(view, phase, current.video.srcObject);
      }
    },
    onFrame(observation, frameTimeMs, previewFrame) {
      if (session === current) handleFrame(observation, frameTimeMs, previewFrame);
    },
    onGap() {
      if (session === current) trackingGap();
    },
    onError(error) {
      if (session === current) cameraFailure(error);
    }
  });
  session = current;
  recovering = false;
  resetInteraction();
  const options = { signal: current.signal };
  window.addEventListener('resize', layoutChanged, options);
  window.addEventListener('scroll', layoutChanged, { ...options, capture: true });
  window.addEventListener('pagehide', () => stopSession(), options);
  setPhase('starting');
  setCameraLabel('Starting', false);
  stopButton.focus({ preventScroll: true });
  try {
    await current.start();
  } catch (error) {
    if (session === current) cameraFailure(error);
  }
}

/** Retire the owner before cleanup so a late camera grant or result cannot revive its session. */
function stopSession(destination = 'setup') {
  if (destination === 'ended') diagnostics.endSession();
  const previous = session;
  session = null;
  faceGuide.detach();
  previous?.stop();
  calibration = null;
  calibratedViewport = null;
  setPhase('idle');
  setCameraLabel('Camera off', false);
  report('Camera stopped', 'This session’s samples were cleared. Start the camera to try again.');
  if (view !== destination) {
    navigate(destination);
  } else {
    resetInteraction();
    startButton.focus({ preventScroll: true });
  }
}

/** Track the native picker and the display track independently of the webcam and its training. */
function beginTabSharing() {
  const release = recordingViewport.begin();
  resetInteraction();
  return () => {
    release();
    layoutChanged();
  };
}

/** Keep the camera preview and existing recorder controls inside the modal's safe bands.
 * Native showModal supplies keyboard containment and makes all underlying actions inert.
 */
function updateCalibrationLayer() {
  if (phase === 'calibrating' && !calibrationLayer.open) {
    calibrationLayer.showModal();
    $('#calibration-diagnostics-slot').prepend(diagnosticBar);
    $('.calibration-tools').insertBefore($('#diagnostics-open'), $('#calibration-diagnostics-slot'));
    if (!diagnostics.enabled) $('#calibration-download-slot').append($('#diagnostic-clip'));
  } else if (phase !== 'calibrating' && calibrationLayer.open) {
    calibrationLayer.close();
    diagnosticHome.after(diagnosticBar);
    diagnosticToggleHome.after($('#diagnostics-open'));
    $(diagnostics.enabled ? '#clip-in-bar' : '#clip-in-page').append($('#diagnostic-clip'));
    calibrationViewport = null;
  }
  faceGuide.place(diagnostics.enabled);
}

/** Start one viewport-sized attempt without changing the setup pane's scroll position. */
function beginCalibration() {
  if (!session) return;
  if (view !== 'setup') navigate('setup');
  resetInteraction();
  session.resetTraining();
  calibratedViewport = null;
  setPhase('calibrating');
  recordingViewport.update();
  calibrationViewport = { width: innerWidth, height: innerHeight, ratio: devicePixelRatio };
  calibration = new Calibration(pointButton, (observation, [x, y]) => {
    // The cross centre is measured in viewport CSS pixels. Add the sharing-bar
    // inset exactly once to label the regressor in the unshared tab's coordinates.
    session.recordSample(observation, [x, y + recordingViewport.insetY]);
  }, report);
}

/** Abandon this attempt's labels and face reference while keeping the webcam available. */
function cancelCalibration(message = 'Calibration cancelled.') {
  if (phase !== 'calibrating') return;
  diagnostics.recorder.stop(message);
  calibration = null;
  calibratedViewport = null;
  session.resetTraining();
  setPhase('ready');
  resetInteraction();
  report('Ready to calibrate', 'Calibration cancelled. Choose Calibrate to start nine points again.');
  calibrateButton.focus({ preventScroll: true });
}

/** Snapshot the visible button and rest rectangles in viewport CSS pixels, including disabled controls. */
function readLayout() {
  const regions = [];
  const pane = pageContent.getBoundingClientRect();
  for (const element of hitRegions) {
    let bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) continue;
    if (pageContent.contains(element)) {
      // A scrolled-off button can geometrically extend behind the scroll controls.
      // Only its visible edge can freeze dwell or prevent a neutral look from arming.
      const top = Math.max(bounds.top, pane.top);
      const bottom = Math.min(bounds.bottom, pane.bottom);
      if (bottom <= top) continue;
      bounds = new DOMRect(bounds.left, top, bounds.width, bottom - top);
    }
    regions.push({ element, bounds });
  }
  return regions;
}

/** Catch movement within a view even if no window resize/scroll event accompanied the reflow. */
function sameLayout(before, after) {
  return before.length === after.length && before.every(({ element, bounds }, index) => {
    const current = after[index];
    return element === current.element && ['left', 'top', 'width', 'height'].every(key => bounds[key] === current.bounds[key]);
  });
}

function gazeEnabled(button) {
  // Keep the two-target recording passive. An estimate passing over Open Home in the
  // middle of a cue must not navigate away and end the clip.
  if (view === 'setup' && diagnostics.phase !== 'idle') return false;
  return button?.hasAttribute('data-gaze') && !button.disabled && phase === 'checking' &&
    (view !== 'paused' || button.dataset.action === 'resume');
}

/**
 * Hit-test the raw prediction against the visible page. Coordinates and the 24 px band are in
 * viewport CSS pixels. A buffered edge can retain only the current candidate. It cannot start one.
 * @param {{x: number, y: number}} point Fresh prediction already checked against the viewport.
 * @param {Array<{element: HTMLElement, bounds: DOMRect}>} regions Current visible control geometry.
 * @returns {{inside: HTMLButtonElement|null, rest: Element|null, nearCandidate: boolean, neutral: boolean}}
 *   Dwell observation and the visible rest marker, if the raw point landed there.
 */
function hitTestGaze({ x, y }, regions) {
  const element = document.elementFromPoint(x, y);
  const button = element?.closest('button[data-action]');
  const rest = element?.closest('[data-rest]') ?? null;
  const inside = gazeEnabled(button) ? button : null;
  let neutral = true;
  let nearCandidate = false;
  for (const { element: control, bounds } of regions) {
    if (control.hasAttribute('data-rest')) continue;
    const dx = Math.max(bounds.left - x, 0, x - bounds.right);
    const dy = Math.max(bounds.top - y, 0, y - bounds.bottom);
    if (Math.hypot(dx, dy) > EDGE_BAND_PX) continue;
    neutral = false;
    if (control === dwell.candidate && !button && !rest) nearCandidate = true;
  }
  return { inside, rest, nearCandidate, neutral };
}

/** An edge timer can only erase a strip. Only observe() on a new inside frame can select a button. */
function paintSelection() {
  clearTimeout(edgeTimer);
  const deadlineMs = dwell.edgeDeadlineMs;
  feedback.showSelection(dwell.candidate, dwell.creditMs / preferences.dwellTimeMs, deadlineMs !== null);
  if (deadlineMs !== null) {
    edgeTimer = setTimeout(() => {
      // Hide the frozen strip at the deadline. An inference already in flight may
      // still describe an earlier frame. observe() checks its presentation time.
      feedback.showSelection(null, 0, false);
    }, Math.max(0, deadlineMs - performance.now()));
  }
}

/** Draw and hit-test the very same unfiltered viewport point, after the regression and age checks. */
function measureGaze(observation, frameTimeMs, rejection) {
  const regions = readLayout();
  if (previousLayout && !sameLayout(previousLayout, regions)) {
    layoutChanged();
    return;
  }
  previousLayout = regions;
  const raw = session.predict(observation.eyes);
  // Regression can finish past the frame deadline. A fresh finite output and good
  // tracking geometry are separate facts; diagnostics reports each independently.
  if (!isFreshFrame(frameTimeMs)) return trackingGap();
  const freshEstimate = Number.isFinite(raw?.x) && Number.isFinite(raw?.y);
  if (rejection) return trackingGap(rejection, freshEstimate, frameTimeMs);
  if (!freshEstimate) return trackingGap('No estimate', false, frameTimeMs);
  // The ridge model predicts in the unshared tab's CSS pixels. Chrome's sharing bar
  // can lower the viewport origin. Give the ring and hit test the same corrected point.
  const prediction = { x: raw.x, y: raw.y - recordingViewport.insetY };
  if (prediction.x < 0 || prediction.x >= innerWidth || prediction.y < 0 || prediction.y >= innerHeight) {
    return trackingGap('Outside window', true, frameTimeMs);
  }
  if (!readyAfterGap(frameTimeMs, true)) return;
  feedback.showPrediction(prediction);
  const hit = hitTestGaze(prediction, regions);
  feedback.showRest(hit.rest);
  const selected = dwell.observe(hit, frameTimeMs, preferences.dwellTimeMs);
  if (selected) {
    performAction(selected);
    return;
  }
  paintSelection();
  let dwellState = 'Off · no button';
  if (view === 'setup' && diagnostics.phase !== 'idle') dwellState = 'Off · passive check';
  else if (!dwell.armed) dwellState = 'Waiting for rest';
  else if (dwell.edgeDeadlineMs !== null) dwellState = 'Paused at edge';
  else if (dwell.candidate) dwellState = 'On target';
  diagnostics.showTracking(true, 'Accepted', dwellState);
  if (view === 'setup') {
    let instruction = dwell.armed ? CROSS_CHECK + ' Hold on Open Home when ready.' : GAZE_GUIDANCE;
    if (diagnostics.phase === 'recording' && diagnostics.recorder.kind === 'gaze') {
      instruction = 'Follow the timed instruction at the cross until the recording ends.';
    }
    report('Gaze tracking active', instruction);
  } else {
    if (view !== 'paused') setText($('#input-mode'), 'Camera on · Gaze active');
    describeSelection();
  }
  feedback.watchForSilence(frameTimeMs);
}

/**
 * Route one inference result from the current session. Reject old-view frames before painting.
 * @param {object|null} observation Paired eye patches and same-frame measurements, or null on loss.
 * @param {number} frameTimeMs Source frame presentation time in performance-clock milliseconds.
 * @param {object|null} previewFrame Fresh landmark positions and their source image, for positioning feedback only.
 */
function handleFrame(observation, frameTimeMs, previewFrame) {
  if (recordingViewport.heightChanged) {
    // A camera frame can arrive ahead of the resize event. Retire input from the previous layout.
    layoutChanged();
    return;
  }
  if (frameTimeMs <= ignoreFramesThroughMs) return;
  if (phase === 'starting') {
    setPhase('ready');
    calibrateButton.focus({ preventScroll: true });
  }
  if (!isFreshFrame(frameTimeMs) || (lastFrameMs !== null && frameTimeMs <= lastFrameMs)) {
    trackingGap();
    return;
  }
  lastFrameMs = frameTimeMs;
  const rejection = session.quality.rejection(observation?.face);
  faceGuide.showFrame(previewFrame, rejection);
  if (!observation) {
    trackingGap('Eyes not clear', false, frameTimeMs);
    return;
  }
  if (phase === 'checking') {
    measureGaze(observation, frameTimeMs, rejection);
    return;
  }
  if (rejection) return trackingGap(rejection, false, frameTimeMs);
  if (!readyAfterGap(frameTimeMs, false)) return;
  diagnostics.showTracking(false, phase === 'calibrating' ? 'Calibrating' : 'Awaiting calibration', 'Off');
  if (phase === 'ready') {
    report('Ready to calibrate', 'Choose Calibrate. You or a helper will confirm nine points while you look at them.');
  } else if (phase === 'calibrating' && calibration.collectSample(observation, frameTimeMs)) {
    session.quality.finishCalibration();
    calibration = null;
    setPhase('checking');
    calibratedViewport = { width: innerWidth, height: innerHeight, ratio: devicePixelRatio };
    resetInteraction();
    calibrateButton.focus({ preventScroll: true });
    report('Calibration complete', GAZE_GUIDANCE);
    return;
  }
  feedback.watchForSilence(frameTimeMs);
}

/** Clear dwell after movement. Calibration validity belongs to the viewport, independently of the setup panel. */
function layoutChanged() {
  const sharingBarMoved = recordingViewport.update();
  if (phase === 'calibrating' && calibrationViewport) {
    const sizeChanged = innerWidth !== calibrationViewport.width || innerHeight !== calibrationViewport.height ||
      devicePixelRatio !== calibrationViewport.ratio;
    // A trackpad scroll cannot move a fixed viewport cross. Keep all accepted labels.
    if (!sizeChanged) return;
    resetInteraction();
    if (sharingBarMoved || !calibration?.hasStarted) {
      calibrationViewport = { width: innerWidth, height: innerHeight, ratio: devicePixelRatio };
      calibration?.pauseForLayout();
    } else {
      cancelCalibration('The calibration field moved.');
      report('Field moved', 'The window size changed. Choose Calibrate to repeat nine points.');
    }
    return;
  }
  resetInteraction();
  updateScrollControls();
  if (view !== 'setup' || !calibratedViewport) return;
  const bounds = { width: innerWidth, height: innerHeight, ratio: devicePixelRatio };
  if (sharingBarMoved) {
    // The tab's origin moved inside the stationary window. Labels already use the
    // unshared origin, so remember the new viewport dimensions for the next layout check.
    calibratedViewport = bounds;
    return;
  }
  // Labels belong to viewport positions. Scrolling or moving the passive panel
  // leaves those coordinates valid; only a real viewport change requires new labels.
  const moved = ['width', 'height', 'ratio'].some(key => calibratedViewport[key] !== bounds[key]);
  if (!moved) return;
  calibration = null;
  calibratedViewport = null;
  session.resetTraining();
  setPhase('ready');
  report('Field moved', 'Choose Calibrate to repeat the nine points in the new window position.');
  calibrateButton.focus({ preventScroll: true });
}

/**
 * Dispatch a native click (also produced by Enter/Space) or a completed gaze hold. Only enabled
 * buttons on the visible screen can act. Every action retires the prior view's outstanding input.
 * @param {HTMLButtonElement} button Activated control. Changes view, session or dwell preference.
 */
function performAction(button) {
  if (!button || button.disabled || !button.getClientRects().length) return;
  const action = button.dataset.action;
  if (calibrationLayer.open && !calibrationLayer.contains(button)) return;
  if (action === 'confirm') {
    if (calibration) {
      calibration.confirm();
    }
    return;
  }
  switch (action) {
    case 'cancel-calibration': cancelCalibration(); break;
    case 'start': startSession(); break;
    case 'calibrate':
      diagnostics.recorder.stop('A new calibration was requested.');
      beginCalibration();
      break;
    case 'stop': stopSession(); break;
    case 'continue':
      if (session) stopSession('home');
      else navigate('home');
      break;
    case 'home': case 'settings': case 'help': case 'setup': navigate(action); break;
    case 'shorter': changeDwellTime(-1); break;
    case 'longer': changeDwellTime(1); break;
    case 'text-size': changePreference('textSize', button.dataset.value, 'Text size changed to ' + button.textContent + '.'); break;
    case 'contrast': changePreference('highContrast', button.dataset.value, 'High contrast ' + button.dataset.value + '.'); break;
    case 'defaults': changePreference('defaults', null, 'Defaults restored. Normal text, high contrast off, and 1.5-second dwell.'); break;
    case 'scroll-up': scrollPage(-1); break;
    case 'scroll-down': scrollPage(1); break;
    case 'pause': resumeView = view; navigate('paused'); break;
    case 'resume': navigate(resumeView); break;
    case 'logout': stopSession('ended'); break;
    case 'new-session':
      navigate('setup');
      report('Ready to start', 'Allow camera access when Chrome asks. Video and calibration stay in this session.');
      break;
  }
}

calibrationLayer.addEventListener('cancel', event => {
  event.preventDefault();
  cancelCalibration();
});
document.addEventListener('click', event => performAction(event.target.closest('button[data-action]')));
window.addEventListener('pagehide', () => diagnostics.endSession());
// Holding Enter through a screen change or calibration step must not activate the newly focused control.
document.addEventListener('keydown', event => {
  if (event.repeat && event.key === 'Enter' && event.target.closest('button')) event.preventDefault();
});
renderPreferences();
updateControls();
