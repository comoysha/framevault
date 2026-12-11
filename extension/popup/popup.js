const status = document.querySelector('output');
document.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-command]');
  if (!button) return;
  const {command} = button.dataset;
  if (command === 'options') {
    await chrome.runtime.openOptionsPage();
    return;
  }
  button.disabled = true;
  status.textContent = 'Working…';
  try {
    const result = await chrome.runtime.sendMessage({action: 'tab-command', command});
    if (!result || result.error) throw new Error(result?.error || 'FrameVault did not respond.');
    if (result.opened) window.close();
    else status.textContent = result.destination === 'library' ? 'Saved to library.' : 'Saved to Downloads.';
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
