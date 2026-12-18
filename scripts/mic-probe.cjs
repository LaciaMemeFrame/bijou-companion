// Dev diagnostic: lists input devices and measures RMS level of each for ~1.2 s.
// Usage: node_modules\.bin\electron scripts\mic-probe.cjs
const { app, BrowserWindow, session } = require('electron')
const http = require('node:http')

const html = `<!doctype html><meta charset="utf-8"><title>mic-probe</title><body>probe</body>`

async function main() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media')
  const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { backgroundThrottling: false } })
  await win.loadURL(`http://127.0.0.1:${port}/`)
  const result = await win.webContents.executeJavaScript(`(async () => {
    const out = { devices: [], errors: [] };
    let first = null;
    try { first = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { out.errors.push('initial getUserMedia: ' + e.name + ': ' + e.message); return out; }
    const firstLabel = first.getAudioTracks()[0]?.label; const firstSettings = first.getAudioTracks()[0]?.getSettings?.() || {};
    first.getTracks().forEach(t => t.stop());
    out.initial = { label: firstLabel, settings: firstSettings };
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter(d => d.kind === 'audioinput');
    for (const d of inputs) {
      const item = { deviceId: d.deviceId.slice(0, 12) + '…', label: d.label, ok: false };
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: d.deviceId }, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        const track = stream.getAudioTracks()[0];
        item.trackLabel = track.label; item.settings = track.getSettings();
        const ctx = new AudioContext();
        await ctx.resume();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0;
        src.connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        let sum = 0, n = 0, peak = 0;
        const t0 = performance.now();
        await new Promise((resolve) => {
          const timer = setInterval(() => {
            analyser.getFloatTimeDomainData(buf);
            for (let i = 0; i < buf.length; i++) { const v = buf[i]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); n++; }
            if (performance.now() - t0 > 1300) { clearInterval(timer); resolve(); }
          }, 60);
        });
        const rms = Math.sqrt(sum / Math.max(1, n));
        item.rmsDbfs = Math.round(20 * Math.log10(rms + 1e-9) * 10) / 10;
        item.peakDbfs = Math.round(20 * Math.log10(peak + 1e-9) * 10) / 10;
        item.sampleRate = ctx.sampleRate;
        item.ok = true;
        stream.getTracks().forEach(t => t.stop());
        await ctx.close();
      } catch (e) { item.error = e.name + ': ' + e.message; }
      out.devices.push(item);
    }
    return out;
  })()`)
  console.log(JSON.stringify(result, null, 2))
  win.destroy()
  server.close()
  app.quit()
}

app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1) })
