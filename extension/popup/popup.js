const fv = globalThis.FrameVault;
const statusOutput = document.querySelector('output');
const statusBar = document.querySelector('.status-bar');
const statusLabel = document.querySelector('#status-label');
const openLibraryLink = document.querySelector('#open-library');
const guideOpenLibraryLink = document.querySelector('#guide-open-library');
const retryButton = document.querySelector('#retry-status');
const offlineNote = document.querySelector('#offline-note');
const pairingCard = document.querySelector('#pairing-card');
const pairingHint = document.querySelector('#pairing-hint');
const pairingForm = document.querySelector('#pairing-form');
const pairingInput = document.querySelector('#pairing-token');
const connectButton = document.querySelector('#connect-button');
const pairingError = document.querySelector('#pairing-error');

let currentState = 'checking';
let currentPort = 53320;
let statusReady = Promise.resolve();

function libraryUrl(port) {
  return 'http://127.0.0.1:' + port;
}

function setPairingError(message) {
  pairingError.textContent = message;
  pairingError.hidden = !message;
}

function renderStatus(result) {
  currentState = result.state;
  const parsedPort = Number(result.port);
  currentPort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 53320;
  const url = libraryUrl(currentPort);
  openLibraryLink.href = url;
  guideOpenLibraryLink.href = url;
  statusBar.dataset.state = result.state;

  if (result.state === 'connected') {
    statusLabel.textContent = 'Connected';
    openLibraryLink.hidden = false;
    retryButton.hidden = true;
    offlineNote.hidden = true;
    pairingCard.hidden = true;
    pairingHint.hidden = true;
    setPairingError('');
    pairingInput.value = '';
  } else if (result.state === 'needs-pairing') {
    statusLabel.textContent = 'Needs pairing';
    openLibraryLink.hidden = true;
    retryButton.hidden = true;
    offlineNote.hidden = true;
    pairingCard.hidden = false;
    pairingHint.hidden = result.reason !== 'invalid';
  } else {
    statusLabel.textContent = 'Local Companion offline';
    openLibraryLink.hidden = true;
    retryButton.hidden = false;
    offlineNote.hidden = false;
    pairingCard.hidden = true;
    pairingHint.hidden = true;
    setPairingError('');
  }
}

async function refreshStatus() {
  statusBar.dataset.state = 'checking';
  statusLabel.textContent = 'Checking…';
  retryButton.disabled = true;
  try {
    const settings = await chrome.storage.local.get(['companionPort', 'companionToken']);
    const result = await fv.checkCompanionStatus(settings);
    renderStatus(result);
    return result;
  } catch {
    const fallback = { state: 'offline', port: currentPort };
    renderStatus(fallback);
    return fallback;
  } finally {
    retryButton.disabled = false;
  }
}

statusReady = refreshStatus();

pairingForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = pairingInput.value.trim();
  if (!token) {
    setPairingError('Paste the pairing token from Local Library.');
    pairingInput.focus();
    return;
  }
  connectButton.disabled = true;
  setPairingError('');
  statusOutput.textContent = '';
  try {
    const { companionPort = 53320 } = await chrome.storage.local.get(['companionPort']);
    const result = await fv.checkCompanionStatus({ companionPort, companionToken: token });
    if (result.state === 'connected') {
      await chrome.storage.local.set({ companionToken: token });
      renderStatus(result);
      statusOutput.textContent = 'Paired with Local Companion.';
    } else if (result.state === 'needs-pairing') {
      currentState = 'needs-pairing';
      statusBar.dataset.state = 'needs-pairing';
      statusLabel.textContent = 'Needs pairing';
      pairingCard.hidden = false;
      setPairingError('Invalid pairing token.');
      pairingInput.focus();
      pairingInput.select();
    } else {
      renderStatus(result);
      statusOutput.textContent = 'Local Companion offline.';
    }
  } catch (error) {
    setPairingError(error.message || 'Could not verify pairing token.');
  } finally {
    connectButton.disabled = false;
  }
});

document.addEventListener('click', async (event) => {
  const openLink = event.target.closest('[data-action="open-library"]');
  if (openLink) {
    event.preventDefault();
    await chrome.tabs.create({ url: libraryUrl(currentPort) });
    return;
  }

  const retry = event.target.closest('[data-action="retry"]');
  if (retry) {
    event.preventDefault();
    statusOutput.textContent = '';
    statusReady = refreshStatus();
    return;
  }

  const button = event.target.closest('button[data-command]');
  if (!button) return;
  const { command } = button.dataset;
  if (command === 'options') {
    await chrome.runtime.openOptionsPage();
    return;
  }

  if (command === 'capture-frame' || command === 'capture-cover') {
    await statusReady;
    if (currentState === 'needs-pairing') {
      statusOutput.textContent = 'Paste the pairing token above and click Connect before capturing.';
      pairingCard.hidden = false;
      pairingInput.focus();
      return;
    }
  }

  button.disabled = true;
  statusOutput.textContent = 'Working…';
  try {
    const result = await chrome.runtime.sendMessage({ action: 'tab-command', command });
    if (!result || result.error) throw new Error(result?.error || 'FrameVault did not respond.');
    if (result.opened) window.close();
    else statusOutput.textContent = result.destination === 'library' ? 'Saved to library.' : 'Saved to Downloads.';
  } catch (error) {
    statusOutput.textContent = error.message;
    if (/HTTP 401\b/.test(error.message)) {
      renderStatus({ state: 'needs-pairing', reason: 'invalid', port: currentPort });
      pairingInput.focus();
    }
  } finally {
    button.disabled = false;
  }
});
