// Hand tracking off the page's thread: waiting for the model never stalls
// drawing, sound or input. Classic worker, because MediaPipe loads its wasm
// with importScripts. Every file arrives as a blob URL from the page, so
// nothing here depends on how a WebView handles requests made by workers.
let landmarker, make, onGpu = false, failures = 0;

onmessage = async ({ data }) => {
  if (data.init) {
    const { bundle, loader, wasm, model } = data.init;
    try {
      const { HandLandmarker } = await import(bundle);
      make = delegate => HandLandmarker.createFromOptions({ wasmLoaderPath: loader, wasmBinaryPath: wasm }, {
        baseOptions: { modelAssetBuffer: new Uint8Array(model.slice(0)), delegate }, runningMode: 'VIDEO', numHands: 2,
        // Below the default 0.5, so fast, blurred or dim hands aren't dropped.
        minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3, minTrackingConfidence: 0.3,
      });
      try { landmarker = await make('GPU'); onGpu = true; }
      catch (err) { console.warn('GPU tracking unavailable, using CPU', err); landmarker = await make('CPU'); }
      postMessage({ ready: true, delegate: onGpu ? 'GPU' : 'CPU' });
    } catch (err) { postMessage({ failed: err.message || String(err) }); }
    return;
  }
  // Always answer, or the page would wait for this frame forever.
  let landmarks = null;
  try { landmarks = landmarker.detectForVideo(data.frame, data.t).landmarks; failures = 0; }
  catch (err) {
    console.error('Tracking a frame failed', err);
    // Some phone GPUs accept the model and then fail on every frame.
    if (++failures >= 3 && onGpu) {
      onGpu = false;
      try { landmarker = await make('CPU'); } catch (e) { console.error('CPU tracking failed too', e); }
    }
  }
  finally { data.frame.close(); }
  postMessage({ landmarks, t: data.t });
};
