const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

export function parseEndpoint(endpoint) {
  const url = new URL(endpoint);
  if (!HTTP_PROTOCOLS.has(url.protocol)) throw new TypeError('endpoint must use HTTP or HTTPS');
  if (url.username || url.password) throw new TypeError('endpoint must not contain credentials');
  return url;
}

export function isLoopback(url) {
  if (!HTTP_PROTOCOLS.has(url.protocol)) return false;
  const host = url.hostname;
  if (host === 'localhost' || host === '[::1]') return true;
  const octets = host.split('.');
  if (octets.length !== 4 || octets[0] !== '127') return false;
  return octets.every(octet => /^(0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) <= 255);
}
