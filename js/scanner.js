/*
 * Barcode scanning: native BarcodeDetector where it supports retail codes
 * (Android/ChromeOS/macOS Chrome, Safari 17+ on some devices), otherwise the
 * vendored ZXing library. Also supports decoding a photo and manual entry.
 */
(function () {
  'use strict';
  var FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
  var enginePromise = null;
  var zxingPromise = null;

  function loadZXing() {
    if (self.ZXing) return Promise.resolve(self.ZXing);
    if (zxingPromise) return zxingPromise;
    zxingPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'vendor/zxing.min.js';
      s.onload = function () { self.ZXing ? resolve(self.ZXing) : reject(new Error('ZXing failed to load')); };
      s.onerror = function () { zxingPromise = null; reject(new Error('Could not load the barcode library')); };
      document.head.appendChild(s);
    });
    return zxingPromise;
  }

  function zxingEngine(Z) {
    var reader = new Z.MultiFormatReader();
    var hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
      Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E,
      Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF, Z.BarcodeFormat.QR_CODE
    ]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    reader.setHints(hints);
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    return {
      name: 'ZXing',
      detect: function (src) {
        var w = src.videoWidth || src.naturalWidth || src.width;
        var h = src.videoHeight || src.naturalHeight || src.height;
        if (!w || !h) return Promise.resolve(null);
        var scale = Math.min(1, 1024 / Math.max(w, h));
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
        try {
          var lum = new Z.HTMLCanvasElementLuminanceSource(canvas);
          var res = reader.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(lum)));
          return Promise.resolve(res ? res.getText() : null);
        } catch (e) {
          return Promise.resolve(null);
        }
      }
    };
  }

  function getEngine() {
    if (enginePromise) return enginePromise;
    enginePromise = (async function () {
      if ('BarcodeDetector' in self) {
        try {
          var supported = await self.BarcodeDetector.getSupportedFormats();
          var formats = FORMATS.filter(function (f) { return supported.indexOf(f) !== -1; });
          if (supported.indexOf('ean_13') !== -1) {
            var det = new self.BarcodeDetector({ formats: formats });
            return {
              name: 'BarcodeDetector',
              detect: function (src) {
                return det.detect(src).then(function (r) { return r.length ? r[0].rawValue : null; });
              }
            };
          }
        } catch (e) { /* fall through to ZXing */ }
      }
      return zxingEngine(await loadZXing());
    })();
    enginePromise.catch(function () { enginePromise = null; });
    return enginePromise;
  }

  /**
   * Normalize numeric barcodes so UPC-A (12 digits) and its EAN-13 form
   * (leading 0) match. Other content (e.g. QR label URLs) is only trimmed.
   */
  function normalize(code) {
    var raw = String(code || '').trim();
    var c = raw.replace(/[\s-]/g, '');
    if (!/^\d+$/.test(c)) return raw;
    if (/^0\d{12}$/.test(c)) c = c.slice(1);
    return c;
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
      img.src = url;
    });
  }

  async function decodeFile(file) {
    var engine = await getEngine();
    var loaded = await loadImage(file);
    try {
      var code = await engine.detect(loaded.img);
      if (!code && engine.name !== 'ZXing') code = await zxingEngine(await loadZXing()).detect(loaded.img);
      return code;
    } finally {
      URL.revokeObjectURL(loaded.url);
    }
  }

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (html) e.innerHTML = html;
    return e;
  }

  /**
   * Show the scanner overlay. Resolves with the scanned/typed code, or null
   * if the user cancels.
   */
  function scan(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var overlay = el('div', { class: 'scanner', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Scan barcode' },
        '<div class="scanner-video-wrap">' +
          '<video playsinline muted autoplay></video>' +
          '<div class="scanner-frame" aria-hidden="true"></div>' +
        '</div>' +
        '<p class="scanner-status" aria-live="polite">Starting camera…</p>' +
        '<form class="scanner-manual">' +
          '<input type="text" inputmode="numeric" autocomplete="off" placeholder="Or type the barcode number" aria-label="Barcode number">' +
          '<button type="submit" class="btn">Use</button>' +
        '</form>' +
        '<div class="scanner-actions">' +
          '<label class="btn">Scan a photo<input type="file" accept="image/*" capture="environment" hidden></label>' +
          '<button type="button" class="btn torch" hidden>Light</button>' +
          '<button type="button" class="btn btn-primary cancel">Cancel</button>' +
        '</div>');
      if (opts.title) overlay.insertBefore(el('h2', {}, ''), overlay.firstChild).textContent = opts.title;
      document.body.appendChild(overlay);

      var video = overlay.querySelector('video');
      var status = overlay.querySelector('.scanner-status');
      var torchBtn = overlay.querySelector('.torch');
      var stream = null, stopped = false, timer = null, last = null, torchOn = false;

      function finish(code) {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        if (code && navigator.vibrate) navigator.vibrate(80);
        resolve(code ? normalize(code) : null);
      }
      function onKey(e) { if (e.key === 'Escape') finish(null); }
      document.addEventListener('keydown', onKey);

      overlay.querySelector('.cancel').onclick = function () { finish(null); };
      overlay.querySelector('.scanner-manual').onsubmit = function (e) {
        e.preventDefault();
        var v = this.querySelector('input').value.trim();
        if (v) finish(v);
      };
      overlay.querySelector('input[type=file]').onchange = function () {
        var f = this.files && this.files[0];
        if (!f) return;
        status.textContent = 'Reading photo…';
        decodeFile(f).then(function (code) {
          if (code) finish(code);
          else status.textContent = 'No barcode found in that photo. Try again closer, with good light.';
        }).catch(function (err) { status.textContent = err.message; });
      };
      torchBtn.onclick = function () {
        var track = stream && stream.getVideoTracks()[0];
        if (!track) return;
        torchOn = !torchOn;
        track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function () {});
      };

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        status.textContent = 'Live camera is not available here. Scan a photo or type the number.';
        return;
      }

      Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
        }),
        getEngine()
      ]).then(function (res) {
        stream = res[0];
        var engine = res[1];
        if (stopped) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
        video.srcObject = stream;
        video.play().catch(function () {});
        var track = stream.getVideoTracks()[0];
        var caps = track.getCapabilities ? track.getCapabilities() : {};
        if (caps.torch) torchBtn.hidden = false;
        status.textContent = 'Point the camera at a barcode.';

        function tick() {
          if (stopped) return;
          var p = video.readyState >= 2 ? engine.detect(video) : Promise.resolve(null);
          p.then(function (code) {
            if (stopped) return;
            if (code) {
              // Require two matching reads to avoid misreads of 1D codes.
              if (code === last) return finish(code);
              last = code;
            }
            timer = setTimeout(tick, 100);
          }, function () { timer = setTimeout(tick, 250); });
        }
        tick();
      }).catch(function (err) {
        var msg = err && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in your browser settings, or scan a photo / type the number.'
          : 'Camera unavailable (' + (err && err.message || err) + '). Scan a photo or type the number.';
        status.textContent = msg;
      });
    });
  }

  self.FSScanner = { scan: scan, decodeFile: decodeFile, normalize: normalize, loadZXing: loadZXing };
})();
