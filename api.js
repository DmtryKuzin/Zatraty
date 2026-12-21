// GitHub Contents API: чтение и запись data.json. Токен передаётся в cfg от вызывающего.

export const DEFAULT_CFG = { owner: 'DmtryKuzin', repo: 'Zatraty', path: 'data.json' };

const API = 'https://api.github.com';

function headers(cfg) {
  return {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function decodeBase64Utf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fail(code, status) {
  const err = new Error(code);
  err.code = code;
  err.status = status;
  throw err;
}

export async function getRepoFile(cfg) {
  const res = await fetch(`${API}/repos/${cfg.owner}/${cfg.repo}/contents/${cfg.path}`, {
    headers: headers(cfg),
    cache: 'no-store',
  });
  if (res.status === 401 || res.status === 403) fail('auth', res.status);
  if (!res.ok) fail('fetch', res.status);
  const body = await res.json();
  const json = JSON.parse(decodeBase64Utf8(body.content));
  return { json, sha: body.sha };
}

export async function putRepoFile(cfg, json, sha, message) {
  const content = encodeBase64Utf8(JSON.stringify(json, null, 2) + '\n');
  const res = await fetch(`${API}/repos/${cfg.owner}/${cfg.repo}/contents/${cfg.path}`, {
    method: 'PUT',
    headers: headers(cfg),
    body: JSON.stringify({ message, content, sha }),
  });
  if (res.status === 409 || res.status === 422) fail('conflict', res.status);
  if (res.status === 401 || res.status === 403) fail('auth', res.status);
  if (!res.ok) fail('put', res.status);
  const body = await res.json();
  return { sha: body.content.sha };
}
