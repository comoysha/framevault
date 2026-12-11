(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.frameData = (video, maxWidth = 3840) => {
    if (!video?.videoWidth || video.readyState < 2) throw new Error('No video frame is ready.');
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(maxWidth, video.videoWidth);
    canvas.height = Math.max(1, Math.round(canvas.width * video.videoHeight / video.videoWidth));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    try { return canvas.toDataURL('image/jpeg', 0.88); }
    catch { throw new Error('The player blocks frame capture for this video.'); }
  };
})();
