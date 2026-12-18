// A top-level visit lets each site read its own first-party storage. Both destinations
// are fixed. URL fragments stay client-side and are removed before navigating again.
(async () => {
  'use strict';
  const current = 'https://jump.red-pandas.com';
  const old = 'https://fiersity.github.io/jump-and-jump/restore.html';
  const exporting = location.origin + location.pathname === old;
  if (window.top !== window || (!exporting && location.origin !== current)) return;

  const pending = 'jumpjump.transferKey';
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, '', location.pathname);
  const encode = bytes => btoa(String.fromCharCode(...bytes));
  const decode = text => Uint8Array.from(atob(text), ch => ch.charCodeAt(0));
  const keyFor = (bytes, usage) => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [usage]);
  const key = field => 'jumpjump.' + field + '.v1';
  const valid = {
    best: v => /^(0|[1-9]\d{0,15})$/.test(v) && Number.isSafeInteger(Number(v)),
    muted: v => v === '0' || v === '1',
    assist: v => v === 'auto' || v === '0' || v === '1',
    playerId: v => [...v].length <= 16 && /^[\p{L}\p{N}\p{M}_ .·-]+$/u.test(v) && /[\p{L}\p{N}]/u.test(v),
  };
  function read(field) {
    const value = localStorage.getItem(key(field));
    return value !== null && valid[field](value) ? value : null;
  }
  function finish(status) {
    sessionStorage.setItem('jumpjump.transferStatus', status);
    location.replace(current + '/');
  }

  try {
    if (!exporting && !fragment) {
      // One key per tab and per trip. A pasted return link cannot import arbitrary data.
      const secret = encode(crypto.getRandomValues(new Uint8Array(32)));
      sessionStorage.setItem(pending, JSON.stringify({secret, time: Date.now()}));
      location.replace(old + '#' + secret);
      return;
    }

    if (exporting) {
      if (fragment.length !== 44) return location.replace(current + '/');
      const data = {};
      try {
        for (const field of Object.keys(valid)) {
          const value = read(field);
          if (value !== null) data[field] = value;
        }
      } catch { data.blocked = true; }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = new TextEncoder().encode(JSON.stringify(data));
      const cipher = await crypto.subtle.encrypt({name:'AES-GCM', iv}, await keyFor(decode(fragment), 'encrypt'), payload);
      location.replace(current + '/restore#' + encode(iv) + '.' + encode(new Uint8Array(cipher)));
      return;
    }

    const request = JSON.parse(sessionStorage.getItem(pending));
    sessionStorage.removeItem(pending);
    if (!request || Date.now() - request.time > 120000 || fragment.length > 1024) return finish('expired');
    const [iv, cipher] = fragment.split('.');
    const raw = await crypto.subtle.decrypt({name:'AES-GCM', iv:decode(iv)}, await keyFor(decode(request.secret), 'decrypt'), decode(cipher));
    const data = JSON.parse(new TextDecoder().decode(raw));
    if (data.blocked) return finish('blocked');
    let found = false;
    for (const field of Object.keys(valid)) {
      const incoming = data[field];
      if (typeof incoming !== 'string' || !valid[field](incoming)) continue;
      found = true;
      const existing = read(field);
      if (existing === null || (field === 'best' && Number(incoming) > Number(existing))) {
        localStorage.setItem(key(field), incoming);
      }
    }
    finish(found ? 'restored' : 'empty');
  } catch (error) {
    if (!exporting && error.name === 'OperationError') return finish('expired');
    document.getElementById('message').textContent = '暂时无法恢复，请用原浏览器并允许网站存储后重试。旧记录仍保留在原站。';
  }
})();
