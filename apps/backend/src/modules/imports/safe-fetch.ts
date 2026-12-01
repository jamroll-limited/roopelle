import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 96], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2002::', 16]] as const) blocked.addSubnet(a, p, 'ipv6');

export function isPublicIp(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPublicIp(mapped[1]);
  if (/^::ffff:/i.test(ip)) return false;
  const fam = net.isIP(ip);
  return fam === 0 ? false : !blocked.check(ip, fam === 6 ? 'ipv6' : 'ipv4');
}

/** `transient` failures are worth trying again; `refused` means the server does not want to be read. */
export class FetchError extends Error { constructor(message: string, readonly transient: boolean, readonly refused = false) { super(message); } }
const AGENT = 'ProductImageImporter/1.0';

/** Address is checked at connect time (custom lookup), so DNS rebinding cannot bypass it. */
export async function fetchImage(url: string, maxBytes = 10 * 1024 * 1024, redirects = 3): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) image URLs are allowed');
  if (u.username || u.password) throw new Error('Credentials in URLs are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicIp(host)) throw new Error('Address is not allowed');
  const result = await new Promise<{ redirect?: string; data?: Buffer }>((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      signal: AbortSignal.timeout(20_000),
      headers: { accept: 'image/*', 'user-agent': AGENT },
      lookup: ((hostname: string, options: dns.LookupAllOptions, cb: (e: Error | null, a?: unknown, f?: number) => void) => {
        dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
          if (err) return cb(err);
          if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) return cb(new Error('Address is not allowed'));
          if (options.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
        });
      }) as never,
    }, (res) => {
      const s = res.statusCode ?? 0;
      if (s >= 300 && s < 400 && res.headers.location) { res.resume(); return resolve({ redirect: new URL(res.headers.location, u).href }); }
      if (s !== 200) { res.resume(); return reject(new FetchError(`Image server responded ${s}`, s === 429 || s >= 500, s === 401 || s === 403)); }
      const type = res.headers['content-type'] ?? '';
      if (type && !/^(image\/|application\/octet-stream|binary\/octet-stream)/i.test(type)) { res.resume(); return reject(new FetchError(`Not an image (${type.slice(0, 60)})`, false)); }
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > maxBytes) { req.destroy(); reject(new Error('Image is too large')); } else chunks.push(c); });
      res.on('end', () => resolve({ data: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', (e: NodeJS.ErrnoException) => reject(e.name === 'AbortError' || e.name === 'TimeoutError' ? new FetchError('The image server took too long', true) : ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE'].includes(e.code ?? '') ? new FetchError(e.message, true) : e));
  });
  if (result.data) return result.data;
  if (redirects <= 0) throw new Error('Too many redirects');
  return fetchImage(result.redirect!, maxBytes, redirects - 1);
}
