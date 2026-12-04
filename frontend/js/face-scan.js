(() => {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode") === "enroll" ? "enroll" : "verify";
  const cliToken = params.get("token") || "";
  const timeoutMs = Math.max(2000, parseInt(params.get("timeout") || "7500", 10) || 7500);
  const video = document.getElementById("cliFaceVideo");
  const statusEl = document.getElementById("cliFaceStatus");

  let activeStream = null;
  function stopCamera() {
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      activeStream = null;
    }
    if (video) {
      try { video.srcObject = null; } catch {}
    }
  }

  async function reportCallback(payload) {
    try {
      const res = await fetch("/cli-face-callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: cliToken, ...payload }),
      });
      return await res.json().catch(() => ({}));
    } catch {
      return {};
    }
  }

  async function main() {
    try {
      if (!window.faceapi || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        await reportCallback({ error: "Camera or face-api unavailable" });
        return;
      }

      statusEl.textContent = "Loading local models...";
      await Promise.all([
        window.faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
        window.faceapi.nets.faceLandmark68TinyNet.loadFromUri("/models"),
        window.faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
      ]);

      statusEl.textContent = "Starting webcam...";
      activeStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false,
      });
      video.srcObject = activeStream;
      await new Promise((res) => {
        if (video.readyState >= 2) return res();
        video.onloadeddata = () => res();
        setTimeout(res, 1500);
      });
      await video.play().catch(() => {});

      const opts = new window.faceapi.TinyFaceDetectorOptions({
        inputSize: 224,
        scoreThreshold: 0.45,
      });

      const started = Date.now();
      const collected = [];

      while (Date.now() - started < timeoutMs) {
        const det = await window.faceapi
          .detectSingleFace(video, opts)
          .withFaceLandmarks(true)
          .withFaceDescriptor();

        if (det && det.descriptor && det.descriptor.length === 128) {
          const vec = Array.from(det.descriptor);
          if (mode === "enroll") {
            collected.push(vec);
            statusEl.textContent = `Captured frame ${collected.length}/3`;
            if (collected.length >= 3) {
              const avg = new Array(128).fill(0);
              for (const sample of collected) {
                for (let i = 0; i < 128; i++) avg[i] += sample[i];
              }
              for (let i = 0; i < 128; i++) avg[i] /= collected.length;
              stopCamera();
              await reportCallback({ ok: true, descriptor: avg });
              return;
            }
            await new Promise((r) => setTimeout(r, 250));
            continue;
          } else {
            statusEl.textContent = "Verifying face...";
            const resp = await reportCallback({ descriptor: vec });
            if (resp && (resp.matched || resp.stop)) {
              stopCamera();
              return;
            }
          }
        }
        await new Promise((r) => setTimeout(r, 350));
      }

      stopCamera();
      await reportCallback({ error: "Timeout without matching face" });
    } catch (err) {
      stopCamera();
      await reportCallback({ error: err?.message || "Face capture error" });
    } finally {
      stopCamera();
    }
  }

  window.addEventListener("beforeunload", stopCamera);
  main();
})();
