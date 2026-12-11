(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.validateSiteRules = (rules) => {
    if (!Array.isArray(rules) || rules.length > 100) throw new Error('Enter a JSON array of up to 100 site rules.');
    const keys = ['hostname', 'name', 'videoSelector', 'titleSelector', 'coverSelector'];
    return rules.map((rule, index) => {
      const fail = () => { throw new Error('Invalid site rule at position ' + (index + 1) + '.'); };
      if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).some(key => !keys.includes(key))) fail();
      if (typeof rule.hostname !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(rule.hostname)) fail();
      const entry = {hostname: rule.hostname.toLowerCase()};
      for (const key of keys.slice(1)) {
        const value = rule[key];
        if (value === undefined) continue;
        if (typeof value !== 'string' || !value.trim() || value.length > (key === 'name' ? 64 : 512)) fail();
        if (key !== 'name' && typeof document !== 'undefined') {
          try { document.createDocumentFragment().querySelector(value); } catch { fail(); }
        }
        entry[key] = value.trim();
      }
      return entry;
    });
  };
  fv.matchesHost = (host, domain) => host === domain || host.endsWith('.' + domain);
})();
