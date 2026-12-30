#!/usr/bin/env node
// Exports an animation through headless Chromium, with a transparent background.
//
//   node render.js OUT PAGE [WIDTH=720] [FRAMES=106] [PHASE,PHASE,...]
//
// OUT is either an animated .webp (needs ffmpeg) or a directory for PNG frames.
// PAGE is a page here plus its query. 20 frames make a second. For example:
//
//   node render.js ../img/wormhole-flow.webp 'wormhole.html?style=flow&theme=light'
//
// With explicit phases only those frames are drawn.

const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');

const [target, page, width = '720', frames = '106', stills] = process.argv.slice(2);
if (!page) { console.error('usage: render.js OUT PAGE [WIDTH] [FRAMES] [PHASES]'); process.exit(1); }
const phases = stills ? stills.split(',').map(Number)
                      : Array.from({ length: +frames }, (_, i) => i / +frames);

(async () => {
  const webp = target.endsWith('.webp');
  const outDir = webp ? fs.mkdtempSync(path.join(os.tmpdir(), 'wormhole-frames-')) : target;
  fs.mkdirSync(outDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wormhole-'));
  const browser = spawn('chromium', ['--headless', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let log = '';
      browser.stderr.on('data', d => { log += d; const m = log.match(/ws:\/\/[^:]+:(\d+)\//); if (m) resolve(m[1]); });
      browser.on('exit', () => reject(new Error('chromium exited early:\n' + log)));
      browser.on('error', reject);
    });
    const url = new URL(page, pathToFileURL(__dirname + path.sep));
    url.searchParams.set('export', '');
    const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url.href)}`, { method: 'PUT' })).json();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const pending = new Map();
    let id = 0;
    let pageError = null;
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') pageError ??= m.params.exceptionDetails.exception?.description;
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    };
    const send = (method, params = {}) => new Promise(r => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const reply = await send('Runtime.evaluate', { expression, returnByValue: true });
      if (reply.error || reply.result.exceptionDetails) throw new Error(JSON.stringify(reply.error || reply.result.exceptionDetails));
      return reply.result.result.value;
    };
    await send('Runtime.enable');
    for (let tries = 0; !await evaluate('typeof exportFrame === "function"'); tries++) {
      if (pageError || tries > 200) throw new Error(pageError || `${page} did not load`);
      await new Promise(r => setTimeout(r, 50));
    }
    for (const [i, phase] of phases.entries()) {
      const data = await evaluate(`exportFrame(${phase}, ${+width})`);
      fs.writeFileSync(path.join(outDir, String(i).padStart(4, '0') + '.png'), Buffer.from(data.split(',')[1], 'base64'));
    }
    ws.close();
    if (webp) execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '20', '-i', path.join(outDir, '%04d.png'),
      '-vf', 'format=bgra', '-c:v', 'libwebp_anim', '-lossless', '1', '-compression_level', '5', '-loop', '0', target],
      { stdio: 'inherit' });
  } finally {
    browser.removeAllListeners('exit');
    const gone = new Promise(r => browser.on('exit', r));
    browser.kill();
    await gone;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    if (webp) fs.rmSync(outDir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e.message); process.exit(1); });
