export async function createCapture(mode, { segment, level, ended, voiceOnly = false }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
    throw new Error('Open Meeting Assistant in Chrome, Edge, or Safari using localhost or trusted HTTPS.');
  }
  const context = new AudioContext({ sampleRate: 24_000 });
  const streams = [];
  const nodes = [];
  let stopped = false;
  let flushWaiters = 0;
  let flushDone;
  let micPaused = false;
  let listening = true;

  function closeTracks() {
    for (const stream of streams) for (const track of stream.getTracks()) track.stop();
  }

  function attach(stream, sourceName) {
    const track = stream.getAudioTracks()[0];
    const source = context.createMediaStreamSource(new MediaStream([track]));
    const node = new AudioWorkletNode(context, 'speech-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit',
      processorOptions: { voiceOnly },
    });
    nodes.push({ node, track, sourceName });
    source.connect(node);
    node.connect(context.destination); // The worklet emits silence. No captured audio is played back.
    node.port.onmessage = ({ data }) => {
      if (data.flushed) {
        if (--flushWaiters === 0) flushDone?.();
      } else if (data.pcm) {
        if (!micPaused || sourceName === 'remote') segment(data, sourceName);
      } else if (listening) level?.(data.level, sourceName);
    };
    track.addEventListener('ended', () => { if (!stopped) ended?.(sourceName); });
  }

  try {
    // Request display sharing while the initiating click is still active.
    const resume = context.resume();
    resume.catch(() => {});
    if (mode === 'desktop') {
      if (!navigator.mediaDevices.getDisplayMedia) throw new Error('Use Chrome or Edge for computer audio.');
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true, audio: { suppressLocalAudioPlayback: false }, systemAudio: 'include', selfBrowserSurface: 'exclude',
      });
      streams.push(display);
      if (!display.getAudioTracks().length) {
        throw new Error('No call audio was shared. Choose the call tab or screen and enable Share audio in the picker.');
      }
      for (const track of display.getVideoTracks()) {
        track.enabled = false;
        track.addEventListener('ended', () => { if (!stopped) ended?.('remote'); });
      }
      await resume;
      await context.audioWorklet.addModule('/audio.js');
      attach(display, 'remote');
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      streams.push(mic);
      attach(mic, 'self');
    } else {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: voiceOnly, noiseSuppression: voiceOnly }, video: false,
      });
      streams.push(mic);
      await resume;
      await context.audioWorklet.addModule('/audio.js');
      attach(mic, voiceOnly ? 'question' : 'room');
    }
    await context.resume();
  } catch (error) {
    closeTracks();
    await context.close().catch(() => {});
    throw error;
  }

  return {
    setListening(enabled) {
      if (stopped || listening === enabled) return;
      listening = enabled;
      for (const { node, track } of nodes) {
        if (!enabled) track.enabled = false;
        node.port.postMessage(enabled ? 'resume' : 'pause');
        if (enabled) track.enabled = true;
      }
    },
    pauseMic(paused) {
      micPaused = paused;
      for (const { node, sourceName } of nodes) {
        if (sourceName !== 'remote') node.port.postMessage('reset');
      }
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      flushWaiters = nodes.length;
      const flushed = new Promise(resolve => { flushDone = resolve; });
      for (const { node } of nodes) node.port.postMessage('flush');
      const timer = setTimeout(flushDone, 250);
      await flushed;
      clearTimeout(timer);
      closeTracks();
      await context.close();
    },
  };
}
