// Builds dist/saath-demo.html: the web app with the backend running inside the page (no server needed).
const fs = require('node:fs'), path = require('node:path');
const r = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const parts = ['core/engine.js', 'core/nlu.js', 'core/transit-data.js', 'core/transit.js', 'core/metro-data.js', 'core/metro.js', 'core/rail.js', 'core/memory-store.js', 'core/mock-providers.js', 'core/seed.js', 'core/schoolrun.js', 'core/extras.js', 'core/service.js', 'core/routes.js', 'public/demo-backend.js'];
const inline = parts.map(f => `<script>/* ${f} */\n${r(f).replace(/<\/script/gi, '<\\/script')}\n</script>`).join('\n');
const qr = fs.readFileSync(require.resolve('qrcode-generator/qrcode.js'), 'utf8');
const html = r('public/index.html')
  .replace('<script src="/vendor/nlu.js"></script>', '')
  .replace('<script src="/vendor/qrcode.js"></script>', () => `<script>/* qrcode-generator (MIT) */\n${qr}\n</script>`)
  .replace('<!--DEMO-BACKEND-->', () => inline);
fs.mkdirSync(path.join(__dirname, '..', 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'dist', 'saath-demo.html'), html);
console.log('dist/saath-demo.html', (html.length / 1024).toFixed(0) + ' KB');
