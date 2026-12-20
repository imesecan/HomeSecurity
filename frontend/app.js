'use strict';

const cameraSelect = document.querySelector('#camera');
const streamFrame = document.querySelector('#stream');
const reloadButton = document.querySelector('#reload');
const stopRecordingButton = document.querySelector('#stop-recording');
const stopAllRecordingButton = document.querySelector('#stop-all-recording');
const recordingStatus = document.querySelector('#recording-status');
const message = document.querySelector('#message');
const emptyState = document.querySelector('#empty');
const eventsGrid = document.querySelector('#events');
const eventsMessage = document.querySelector('#events-message');
const refreshEventsButton = document.querySelector('#refresh-events');
const eventLimitSelect = document.querySelector('#event-limit');
const ptzMessage = document.querySelector('#ptz-message');
const ptzScanButton = document.querySelector('#ptz-scan');

let cameras = [];
let scanTimers = [];
let scanActive = false;
stopRecordingButton.disabled = true;
stopAllRecordingButton.disabled = true;
stopAllRecordingButton.dataset.state = 'unknown';

function updateRecordingUi(allActive) {
  stopAllRecordingButton.dataset.state = allActive ? 'running' : 'stopped';
  stopAllRecordingButton.textContent = allActive ? 'Stop All' : 'Start All';
  recordingStatus.classList.toggle('inactive', !allActive);
  recordingStatus.innerHTML = `<span aria-hidden="true"></span> ${allActive ? 'Recording' : 'Not recording'}`;
}

async function loadRecordingStatus() {
  try {
    const response = await fetch('/api/recording/status');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not read recording status');
    updateRecordingUi(result.allActive);
  } catch (error) {
    recordingStatus.classList.add('inactive');
    recordingStatus.innerHTML = '<span aria-hidden="true"></span> Recording status unavailable';
  }
}

function streamUrl(cameraPath) {
  return `/media/${encodeURIComponent(cameraPath)}?controls=true&muted=true&autoplay=true`;
}

function showCamera(index) {
  const camera = cameras[index];
  if (!camera) return;

  streamFrame.src = streamUrl(camera.path);
  streamFrame.title = `${camera.label} live stream`;
  message.textContent = `Viewing ${camera.label}`;
  document.title = `${camera.label} · Home Cameras`;
}

cameraSelect.addEventListener('change', () => showCamera(cameraSelect.selectedIndex));
reloadButton.addEventListener('click', () => showCamera(cameraSelect.selectedIndex));
stopAllRecordingButton.addEventListener('click', async () => {
  const starting = stopAllRecordingButton.dataset.state === 'stopped';
  if (!window.confirm(`${starting ? 'Start' : 'Stop'} recording for all cameras?`)) return;
  stopAllRecordingButton.disabled = true;
  message.textContent = `${starting ? 'Starting' : 'Stopping'} all recordings…`;
  try {
    const response = await fetch(`/api/recording/${starting ? 'start-all' : 'stop-all'}`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Could not ${starting ? 'start' : 'stop'} all recordings`);
    stopAllRecordingButton.dataset.state = starting ? 'running' : 'stopped';
    stopAllRecordingButton.textContent = starting ? 'Stop All' : 'Start All';
    await loadRecordingStatus();
    message.textContent = `All camera recordings ${starting ? 'started' : 'stopped'}`;
  } catch (error) { message.textContent = error.message; }
  finally { stopAllRecordingButton.disabled = false; }
});
stopRecordingButton.addEventListener('click', async () => {
  const camera = cameraSelect.value;
  if (!camera || !window.confirm(`Stop recording for ${camera}?`)) return;
  stopRecordingButton.disabled = true;
  message.textContent = 'Stopping recording…';
  try {
    const response = await fetch('/api/recording/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ camera }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not stop recording');
    await loadRecordingStatus();
    message.textContent = `Recording stopped for ${result.camera}`;
  } catch (error) { message.textContent = error.message; }
  finally { stopRecordingButton.disabled = false; }
});

document.querySelectorAll('[data-ptz]').forEach((button) => {
  button.addEventListener('click', async () => {
    button.disabled = true;
    ptzMessage.textContent = 'Sending…';
    try {
      const response = await fetch('/api/ptz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: button.dataset.ptz, camera: cameraSelect.value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'PTZ command failed');
      ptzMessage.textContent = 'Camera moved';
    } catch (error) { ptzMessage.textContent = error.message; }
    finally { button.disabled = false; }
  });
});

function stopScan() {
  scanTimers.forEach((timer) => clearTimeout(timer));
  scanTimers = [];
  scanActive = false;
  ptzScanButton.textContent = 'Start Scan';
}

function runScanDirection(action, startAt) {
  const button = document.querySelector(`[data-ptz="${action}"]`);
  for (let click = 0; click < 3; click += 1) {
    scanTimers.push(setTimeout(() => button.click(), startAt + click * 10_000));
  }
}

function scheduleScanCycle() {
  if (!scanActive) return;
  runScanDirection('right', 0);
  runScanDirection('left', 30_000);
  scanTimers.push(setTimeout(() => {
    scanTimers = [];
    scheduleScanCycle();
  }, 60_000));
}

ptzScanButton.addEventListener('click', () => {
  if (scanActive) {
    stopScan();
    ptzMessage.textContent = 'Scan stopped';
    return;
  }
  scanActive = true;
  ptzScanButton.textContent = 'Stop Scan';
  ptzMessage.textContent = 'Scanning right, then left…';
  scheduleScanCycle();
});

fetch('/api/cameras')
  .then((response) => {
    if (!response.ok) throw new Error('Could not load the camera list');
    return response.json();
  })
  .then((configuration) => {
    cameras = configuration.cameras;
    if (!cameras.length) {
      streamFrame.hidden = true;
      emptyState.hidden = false;
      message.textContent = 'Add a camera to the CAMERAS setting.';
      return;
    }

    cameras.forEach((camera) => cameraSelect.add(new Option(camera.label, camera.path)));
    cameraSelect.disabled = false;
    stopRecordingButton.disabled = false;
    stopAllRecordingButton.disabled = false;
    showCamera(0);
  })
  .catch((error) => {
    streamFrame.hidden = true;
    emptyState.hidden = false;
    emptyState.textContent = error.message;
    message.textContent = 'The viewer could not start.';
  });

loadRecordingStatus();
setInterval(loadRecordingStatus, 15_000);

function eventCard(event) {
  const article = document.createElement('article');
  article.className = 'event-card';
  const image = document.createElement('img');
  image.src = event.imageUrl;
  image.alt = `${event.object} detected by ${event.camera}`;
  image.loading = 'lazy';
  let media = image;
  if (event.clipUrl) {
    const video = document.createElement('video');
    video.controls = true;
    video.preload = 'metadata';
    video.poster = event.imageUrl;
    video.src = event.clipUrl;
    media = video;
  }
  const details = document.createElement('div');
  details.className = 'event-details';
  const title = document.createElement('strong');
  title.textContent = event.object;
  const meta = document.createElement('span');
  const confidence = Math.round(event.confidence * 100);
  meta.textContent = `${event.camera} · ${confidence}% · ${new Date(event.timestamp).toLocaleString()}`;
  details.append(title, meta);
  article.append(media, details);
  return article;
}

async function loadEvents() {
  refreshEventsButton.disabled = true;
  try {
    const response = await fetch(`/api/events?limit=${encodeURIComponent(eventLimitSelect.value)}`);
    if (!response.ok) throw new Error('Could not load detection events');
    const { events } = await response.json();
    eventsGrid.replaceChildren(...events.map(eventCard));
    eventsMessage.textContent = events.length ? `Showing ${events.length} recent event${events.length === 1 ? '' : 's'}.` : 'No objects have been detected yet.';
  } catch (error) {
    eventsMessage.textContent = error.message;
  } finally {
    refreshEventsButton.disabled = false;
  }
}

refreshEventsButton.addEventListener('click', loadEvents);
eventLimitSelect.addEventListener('change', loadEvents);
loadEvents();
setInterval(loadEvents, 30_000);
