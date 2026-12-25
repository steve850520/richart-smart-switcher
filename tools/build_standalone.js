/**
 * 打包單一檔案手機離線版（richart-mobile-standalone.html）
 * 將 HTML、CSS、JS、rules.json、holidays.json、nccc.json 全部內嵌為單一 HTML 檔，
 * 不需任何伺服器或網路，直接傳到手機用瀏覽器／檔案檢視器即可離線運作。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'assets', 'css', 'style.css'), 'utf8')
  .replace(/@font-face\s*\{[^}]*\}/, ''); // 單檔版不依賴外部相對字型檔，直接使用手機原生字型（iOS PingFang / Android Roboto & Noto Sans）
const engineJs = fs.readFileSync(path.join(root, 'js', 'engine.js'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');

const rules = JSON.parse(fs.readFileSync(path.join(root, 'data', 'rules.json'), 'utf8'));
const holidays = JSON.parse(fs.readFileSync(path.join(root, 'data', 'holidays.json'), 'utf8'));
const nccc = JSON.parse(fs.readFileSync(path.join(root, 'data', 'nccc.json'), 'utf8'));

const inlineDataJson = JSON.stringify({ rules, holidays, nccc }).replace(/<\//g, '<\\/');

let out = html
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
  .replace(/<link rel="icon"[^>]*>\s*/gi, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>\s*/gi, '')
  .replace(/<link rel="manifest"[^>]*>\s*/gi, '')
  .replace('<link rel="stylesheet" href="assets/css/style.css">', () => `<style>\n${css}\n</style>`)
  .replace(
    '<script src="js/engine.js"></script>\n  <script src="js/app.js"></script>',
    () => `<script>\nwindow.__RICHART_INLINE_DATA__ = ${inlineDataJson};\n</script>\n<script>\n${engineJs}\n</script>\n<script>\n${appJs}\n</script>`
  );

// Handle CRLF if index.html had \r\n
if (out.includes('<script src="js/engine.js"></script>')) {
  out = out.replace(
    /<script src="js\/engine\.js"><\/script>\s*<script src="js\/app\.js"><\/script>/,
    () => `<script>\nwindow.__RICHART_INLINE_DATA__ = ${inlineDataJson};\n</script>\n<script>\n${engineJs}\n</script>\n<script>\n${appJs}\n</script>`
  );
}

const outFile = path.join(root, 'richart-mobile-standalone.html');
fs.writeFileSync(outFile, out, 'utf8');
console.log('Generated standalone mobile HTML:', outFile, 'Size:', Math.round(fs.statSync(outFile).size / 1024), 'KB');
