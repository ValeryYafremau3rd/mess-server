import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = new URL('./', import.meta.url);
const [domain, email] = process.argv.slice(2);
if (!/^(?=.{1,253}$)[a-z0-9]+(?:[.-][a-z0-9]+)+$/i.test(domain || '') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) {
  throw new Error('Usage: node deploy/oracle/prepare.mjs api.example.com admin@example.com');
}
const envPath = new URL('.env', directory);
const kongPath = new URL('kong.generated.yml', directory);
if (existsSync(envPath) || existsSync(kongPath)) {
  throw new Error('Deployment configuration already exists; refusing to overwrite credentials.');
}
const secret = () => randomBytes(32).toString('hex');
const jwt = secret();
const env = `API_DOMAIN=${domain}\nTLS_EMAIL=${email}\nJWT_SECRET=${jwt}\nISSUER_ID=mess-production\nDB_PASSWORD=${secret()}\nMONGO_PASSWORD=${secret()}\n`;
const kong = readFileSync(new URL('../../kong.yml', directory), 'utf8')
  .replaceAll('SECRET_KEY', jwt)
  .replaceAll('issuer-identifier', 'mess-production');
// Kong runs as a different UID. Protect the parent directory on the host instead.
writeFileSync(kongPath, kong, { flag: 'wx', mode: 0o644 });
writeFileSync(envPath, env, { flag: 'wx', mode: 0o600 });
console.log(`Created deployment configuration in ${fileURLToPath(directory)}. Keep both generated files private.`);
