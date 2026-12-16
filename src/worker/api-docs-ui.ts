import { productName } from "../shared/product";

/** Static shell only: no private metadata or credentials are interpolated into HTML. */
export const scalarScript = String.raw`
(() => {
  const base = document.getElementById('base');
  const keys = document.getElementById('field-keys');
  const tokenInput = document.getElementById('token');
  const status = document.getElementById('status');
  const root = document.getElementById('reference');
  const params = new URLSearchParams(location.search);
  let desiredBase = params.get('base') || '';
  keys.value = params.get('fieldKeys') === 'ids' ? 'ids' : 'names';
  keys.options = [{ value: 'names', label: 'Names' }, { value: 'ids', label: 'IDs' }];
  let token = '';
  let generation = 0;
  let instance;
  let controller;

  const message = text => { status.textContent = text; };
  const clearReference = () => {
    generation++;
    controller?.abort();
    controller = new AbortController();
    instance?.destroy();
    instance = undefined;
    root.replaceChildren();
    return generation;
  };
  const updateUrl = () => {
    const url = new URL(location.href);
    if (base.value) url.searchParams.set('base', base.value); else url.searchParams.delete('base');
    url.searchParams.set('fieldKeys', keys.value);
    history.replaceState(null, '', url);
  };
  const generic = { value: '', label: 'Generic API reference' };
  const clearBases = () => {
    base.options = [generic];
    base.value = '';
    base.disabled = true;
    base.dispatchEvent(new Event('optionschange'));
  };
  const invalidate = text => {
    clearReference();
    clearBases();
    message(text);
  };
  // Every request stays on this instance. Tokens never enter the spec, URL, or Scalar storage.
  const authenticatedFetch = async (input, init, epoch = generation, signal) => {
    if (epoch !== generation) throw new Error('The reference has changed. Retry in the current reference.');
    const request = input instanceof Request ? input : new Request(new URL(input, location.origin));
    const final = new Request(request, init);
    const url = new URL(final.url);
    if (url.origin !== location.origin) throw new Error('Only requests to this ${productName} instance are allowed.');
    const headers = new Headers(final.headers);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    else headers.delete('Authorization');
    if (!token && !['GET', 'HEAD', 'OPTIONS'].includes(final.method)) headers.set('x-rf', '1');
    return fetch(new Request(final, { headers, credentials: token ? 'omit' : 'same-origin', redirect: 'error', ...(signal ? { signal } : {}) }));
  };
  const readJson = async response => {
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sign in to ${productName} or connect a personal access token to see your bases.');
      if (response.status === 403 || response.status === 404) throw new Error('This base is no longer available to these credentials.');
      throw new Error('Could not load the reference (HTTP ' + response.status + '). Try Refresh.');
    }
    return response.json();
  };
  const mount = (spec, epoch) => {
    if (!window.Scalar) throw new Error('Scalar could not load. Check your internet connection and Refresh.');
    // Inline content avoids an unauthenticated Scalar document fetch. No credentials are in content.
    instance = window.Scalar.createApiReference('#reference', {
      content: spec,
      proxyUrl: '',
      baseServerURL: location.origin,
      persistAuth: false,
      telemetry: false,
      agent: { disabled: true },
      showDeveloperTools: 'never',
      authentication: { allowedSecuritySchemes: [] },
      customFetch: async (input, init) => {
        const response = await authenticatedFetch(input, init, epoch, controller.signal);
        if (epoch === generation && (response.status === 401 || response.status === 403)) {
          invalidate('Credentials expired or access was denied. Reconnect or Refresh to reload permissions.');
        }
        return response;
      },
    });
  };
  const loadReference = async () => {
    const epoch = clearReference();
    updateUrl();
    message(base.value ? 'Loading live table schemas…' : 'Loading generic reference…');
    try {
      const path = base.value ? '/api/bases/' + encodeURIComponent(base.value) + '/openapi.json?fieldKeys=' + keys.value : '/openapi.json';
      const response = await authenticatedFetch(path, undefined, epoch, controller.signal);
      const spec = await readJson(response);
      if (epoch !== generation) return;
      mount(spec, epoch);
      message(base.value ? 'Live table schemas loaded. Refresh after schema changes. Try It writes are real.' : 'Generic reference. Connect your session or token and select a base for typed table bodies.');
    } catch (error) {
      if (epoch !== generation) return;
      if (base.value) clearBases();
      message(error.message);
    }
  };
  const connect = async (initial = false) => {
    const selection = initial ? desiredBase : base.value;
    const epoch = clearReference();
    clearBases();
    message('Loading accessible bases…');
    try {
      const response = await authenticatedFetch('/api/v1/bases', undefined, epoch, controller.signal);
      const data = await readJson(response);
      if (epoch !== generation) return;
      base.options = [generic, ...data.bases.map(item => ({ value: item.id, label: item.name + ' (' + item.id + ')' }))];
      base.disabled = false;
      base.value = data.bases.some(item => item.id === selection) ? selection : '';
      base.dispatchEvent(new Event('optionschange'));
      await loadReference();
      if (!data.bases.length) message('No accessible bases. The generic reference is shown.');
      else if (selection && !base.value) message('The selected base is no longer accessible. Choose another base.');
    } catch (error) {
      if (epoch !== generation) return;
      const text = error.message;
      await loadReference();
      message(text + ' The generic reference is shown.');
    }
  };
  document.getElementById('credentials').addEventListener('submit', event => {
    event.preventDefault();
    token = tokenInput.value.trim();
    tokenInput.value = '';
    desiredBase = '';
    base.value = '';
    void connect();
  });
  // Clear private content as soon as the user starts changing credentials, before submission.
  tokenInput.addEventListener('input', () => {
    token = '';
    invalidate('Credential changed. Choose Connect to reload accessible bases.');
  });
  document.getElementById('session').addEventListener('click', () => {
    token = '';
    tokenInput.value = '';
    base.value = '';
    void connect();
  });
  document.getElementById('refresh').addEventListener('click', () => void connect());
  base.addEventListener('change', () => void loadReference());
  keys.addEventListener('change', () => void loadReference());
  window.addEventListener('pagehide', () => {
    token = '';
    tokenInput.value = '';
    invalidate('Refresh to reconnect.');
  });
  void connect(true);
})();`;

export const scalarHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <title>${productName} API reference</title>
  <style>
    body { margin: 0; background: #fff; color: #202124; font: 14px Inter, system-ui, sans-serif; }
    .docs-toolbar { padding: 16px; border-bottom: 1px solid #dedede; }
    .docs-toolbar h1 { font-size: 18px; margin: 0 0 12px; }
    .docs-controls, #credentials { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .docs-controls { margin-top: 12px; }
    body { --panel: #fff; --ink: #202124; --ink-2: #4a4a4a; --line: #dedede; --accent: #5e6ad2; --accent-bg: #eef0ff; --accent-ink: #3944aa; --shadow: 0 4px 16px #0002; }
    .docs-controls .combobox-control { height: 36px; box-sizing: border-box; border: 1px solid var(--line); border-radius: 8px; padding-left: 12px; }
    #base-picker { width: min(320px, 100%); }
    #field-keys-picker { width: 120px; }
    .docs-toolbar #token, .docs-toolbar button:not(.combobox-trigger) { font: inherit; border: 1px solid #dedede; border-radius: 8px; padding: 8px 12px; background: #fff; color: #202124; max-width: 100%; }
    .docs-toolbar button { cursor: pointer; } .docs-toolbar button:hover { background: #eee; }
    .docs-toolbar :focus-visible { outline: 2px solid #5e6ad2; outline-offset: 2px; }
    .docs-toolbar :disabled { opacity: .5; cursor: not-allowed; }
    #token { width: 260px; } #status { color: #4a4a4a; margin: 12px 0 0; }
  </style>
</head>
<body>
  <header class="docs-toolbar">
    <h1>${productName} API reference</h1>
    <form id="credentials" autocomplete="off">
      <label for="token">Personal access token</label>
      <input id="token" type="password" autocomplete="off" placeholder="Token (kept in memory only)" spellcheck="false" />
      <button type="submit">Connect token</button>
      <button type="button" id="session">Use browser session</button>
    </form>
    <div class="docs-controls">
      <label for="base-input">Base</label>
      <input type="hidden" id="base" disabled><div id="base-picker"></div>
      <label for="field-keys-input">Field keys</label>
      <input type="hidden" id="field-keys"><div id="field-keys-picker"></div>
      <button type="button" id="refresh">Refresh</button>
    </div>
    <p id="status" role="status" aria-live="polite">Loading reference…</p>
  </header>
  <main id="reference"></main>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.87.1/dist/browser/standalone.js" crossorigin="anonymous"></script>
  <script>${scalarScript}</script>
  <script type="module" src="/docs-controls.js"></script>
</body>
</html>`;
