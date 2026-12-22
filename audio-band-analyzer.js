function normalizeEnergy(data, sampleRate, minimumHz, maximumHz) {
  const nyquist = sampleRate / 2;
  const firstBin = Math.max(0, Math.floor(minimumHz / nyquist * data.length));
  const lastBin = Math.min(data.length - 1, Math.ceil(Math.min(maximumHz, nyquist) / nyquist * data.length));
  if (lastBin < firstBin) return 0;

  let total = 0;
  let count = 0;
  for (let index = firstBin; index <= lastBin; index++) {
    const magnitude = data[index] / 255;
    total += magnitude * magnitude;
    count++;
  }

  const rms = Math.sqrt(total / Math.max(1, count));
  return Math.max(0, Math.min(1, (rms - 0.025) / 0.28));
}

function createAudioBandAnalyzer(onLevels) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    throw new Error("Web Audio is unavailable in this Chromium runtime.");
  }

  const context = new AudioContextConstructor();
  const resumePromise = context.resume();
  let source = null;
  let analyser = null;
  let animationFrame = 0;
  let stopped = false;

  return {
    async connect(stream) {
      await resumePromise;
      if (stopped) return;
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.76;
      source.connect(analyser);
      const frequencyData = new Uint8Array(analyser.frequencyBinCount);
      const sample = () => {
        if (stopped || !analyser) return;
        analyser.getByteFrequencyData(frequencyData);
        onLevels({
          bass: normalizeEnergy(frequencyData, context.sampleRate, 35, 250),
          mids: normalizeEnergy(frequencyData, context.sampleRate, 250, 2200),
          treble: normalizeEnergy(frequencyData, context.sampleRate, 2200, 9000)
        });
        animationFrame = requestAnimationFrame(sample);
      };
      animationFrame = requestAnimationFrame(sample);
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(animationFrame);
      if (source) source.disconnect();
      if (analyser) analyser.disconnect();
      await context.close();
    }
  };
}

module.exports = { createAudioBandAnalyzer };
