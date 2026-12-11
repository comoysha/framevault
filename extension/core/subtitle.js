(() => {
  const fv = globalThis.FrameVault;
  fv.element = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    if (tag === 'button') element.type = 'button';
    return element;
  };
  fv.clock = (seconds) => {
    const time = Math.max(0, Math.floor(seconds));
    return Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0');
  };
  fv.request = async (message) => {
    const response = await chrome.runtime.sendMessage(message);
    if (!response || response.error) throw new Error(response?.error || 'FrameVault did not respond.');
    return response;
  };
  fv.copy = async (text, button) => {
    const label = button.textContent;
    try {
      if (!text) throw new Error('No text');
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = text ? 'Copy failed' : 'No transcript lines';
    }
    setTimeout(() => { button.textContent = label; }, 1600);
  };
})();
