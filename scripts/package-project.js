const fs = require('node:fs');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const root = path.resolve(__dirname, '..');
// Allowlist: local files, historical exports and runtime data never get copied.
const folders = ['src', 'config', 'assets', 'supabase', 'database', 'json', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'tests'];
const files = ['index.js', 'package.json', 'package-lock.json', 'ecosystem.config.cjs',
  '.gitignore', '.env.example', '.nvmrc', 'README-V11.md', 'database/SEASON-BEST-ELEVEN.txt'];
const scripts = ['setup-database', 'build-standalone-sql', 'check-supabase', 'check-standalone-live',
  'manage-premium', 'database', 'credential-manual-repair', 'audit-database-readonly', 'run-tests',
  'check-config', 'announcement-guide', 'package-project', 'benchmark-room', 'soak-room', 'backfill-career', 'simulate-career', 'build-career-catalog', 'audit-career', 'simulate-two-main', 'audit-v11'];

function collectFiles(base = root) {
  const types = new Set(['.js', '.cjs', '.json', '.hbs', '.sql', '.crt', '.md', '.yml', '.yaml']);
  const excluded = new Set(['node_modules','data','logs','recordings','secrets','dist']);
  const walk = relative => {
    if (fs.lstatSync(path.join(base, relative)).isSymbolicLink()) throw new Error('package_symlink_rejected');
    return fs.readdirSync(path.join(base, relative), { withFileTypes: true }).flatMap(item => {
      if (item.name.startsWith('.') || excluded.has(item.name)) return [];
      if (item.isSymbolicLink()) throw new Error('package_symlink_rejected');
      const child = `${relative}/${item.name}`;
      return item.isDirectory() ? walk(child) : item.isFile() && types.has(path.extname(item.name)) ? [child] : [];
    });
  };
  return [...files, ...scripts.map(name => `scripts/${name}.js`), ...folders.flatMap(walk)].sort();
}
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const chunks = [], directory = []; let offset = 0;
  for (const { name, data } of entries) {
    const filename = Buffer.from(`ufeg-bot/${name}`, 'utf8'), compressed = deflateRawSync(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4, 30); central.writeUInt32LE(offset, 42);
    chunks.push(header, filename, compressed); directory.push(central, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}
function createPackage(base = root) {
  require('../src/i18n/announcement-catalog').loadAnnouncementGroups();
  const envPath = path.join(base, '.env');
  const privateEnv = fs.existsSync(envPath) ? require('dotenv').parse(fs.readFileSync(envPath)) : {};
  const secrets = Object.entries(privateEnv)
    .filter(([key,value]) => value.length >= 8 && /TOKEN|SECRET|PASSWORD|AUTH|(?:SUPABASE|DISCORD|VIP|DATABASE).*URL|DATABASE_ENCRYPTION_KEY|CHANNEL_ID/iu.test(key))
    .flatMap(([key,value]) => {
      if (['ADMIN_AUTHS', 'MANAGEMENT_AUTHS', 'SENIOR_ADMIN_AUTHS'].includes(key)) return value.split(',').map(v=>v.trim()).filter(v=>v.length>=8);
      const values = [value];
      if (/URL/iu.test(key)) {
        try {
          const parsed = new URL(value);
          if (parsed.password.length >= 8) values.push(parsed.password, decodeURIComponent(parsed.password));
          if (/supabase\.(?:co|com)$/iu.test(parsed.hostname)) values.push(parsed.hostname);
          const ref = parsed.hostname.match(/^(?:db\.)?([a-z0-9]{20})\.supabase\.co$/iu)?.[1];
          if (ref) values.push(ref);
        } catch { /* The full value is still checked even if it is not a URL. */ }
      }
      return values;
    });
  const entries = collectFiles(base).map(name => {
    const file = path.join(base, name);
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('package_symlink_rejected');
    const data = fs.readFileSync(file);
    const text = data.toString('utf8');
    if (path.extname(name) === '.json') {
      let runtimeData = false;
      try { runtimeData = JSON.parse(text)?.format === 'ufeg-json'; } catch { /* Other checks handle source files. */ }
      if (runtimeData) throw new Error(`package_runtime_data_detected: ${name}`);
    }
    if (secrets.some(secret => text.includes(secret)) || /thr\d\.[\w.-]{15,}|sb_secret_[\w-]{15,}/u.test(text)) {
      throw new Error(`package_private_value_detected: ${name}`);
    }
    return { name, data };
  });
  const directory = path.join(base, 'dist'); fs.mkdirSync(directory, { recursive: true });
  const output = path.join(directory, 'ufeg-bot.zip');
  fs.writeFileSync(`${output}.tmp`, zip(entries)); fs.renameSync(`${output}.tmp`, output);
  return { output, count: entries.length };
}
if (require.main === module) {
  try { const result = createPackage(); console.log(`Temiz paket: dist/ufeg-bot.zip (${result.count} dosya).`); }
  catch (error) { console.error('Paket hazırlanamadı: ' + error.message); process.exitCode = 1; }
}
module.exports = { collectFiles, createPackage, zip, crc32 };
