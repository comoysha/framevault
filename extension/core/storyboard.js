(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.sampleTimes = (duration, count = 12) => {
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(count) || count < 1 || count > 60) return [];
    return Array.from({length: count}, (_, index) => ((index + 0.5) / count) * duration);
  };

  function seek(video, time) {
    if (Math.abs(video.currentTime - time) < 0.01 && !video.seeking) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timeout);
        video.removeEventListener('seeked', ready);
        if (error) reject(error);
        else resolve();
      };
      const ready = () => finish();
      const timeout = setTimeout(() => finish(new Error('Video seek timed out.')), 3500);
      video.addEventListener('seeked', ready, {once: true});
      try { video.currentTime = time; } catch (error) { finish(error); }
    });
  }

  fv.buildStoryboard = async (video) => {
    const samples = fv.sampleTimes(video.duration);
    if (!samples.length) throw new Error('Storyboard requires a video with a known duration.');
    const originalTime = video.currentTime;
    const wasPlaying = !video.paused;
    const frames = [];
    video.pause();
    try {
      for (const time of samples) {
        await seek(video, time);
        frames.push({time, image: fv.frameData(video, 220)});
      }
    } finally {
      if (video.isConnected) await seek(video, originalTime).catch(() => {});
      if (wasPlaying && video.isConnected) await video.play().catch(() => {});
    }
    return frames;
  };
})();
