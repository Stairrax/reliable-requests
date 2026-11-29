export function parseEndpoint(endpoint) {
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('endpoint must use HTTP or HTTPS');
  if (url.username || url.password) throw new TypeError('endpoint must not contain credentials');
  return url;
}

export function isLoopback(url) {
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  const host = url.hostname;
  if (host === 'localhost' || host === '[::1]') return true;
  const parts = host.split('.');
  return parts.length === 4 && parts[0] === '127' &&
    parts.every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
}
