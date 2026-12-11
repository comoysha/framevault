const form = document.querySelector('form');
const fields = form.elements;
const status = document.querySelector('output');
const fv = globalThis.FrameVault;

async function loadSettings() {
  const {companionPort = 53320, companionToken = '', siteRules = []} = await chrome.storage.local.get();
  fields.port.value = companionPort;
  fields.token.value = companionToken;
  fields.rules.value = JSON.stringify(siteRules, null, 2);
}
loadSettings().catch(error => { status.textContent = error.message; });

document.querySelector('#import').onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 500000) throw new Error('The rules file exceeds 500 KB.');
    const rules = fv.validateSiteRules(JSON.parse(await file.text()));
    fields.rules.value = JSON.stringify(rules, null, 2);
    status.textContent = 'Rules imported. Save settings to apply them.';
  } catch (error) { status.textContent = error.message; }
  finally { event.target.value = ''; }
};
form.onsubmit = async (event) => {
  event.preventDefault();
  try {
    const siteRules = fv.validateSiteRules(JSON.parse(fields.rules.value));
    await chrome.storage.local.set({
      siteRules, companionPort: fields.port.valueAsNumber, companionToken: fields.token.value.trim()
    });
    status.textContent = 'Settings saved.';
  } catch (error) { status.textContent = error.message; }
};
