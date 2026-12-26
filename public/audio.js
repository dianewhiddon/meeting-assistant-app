class SpeechCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.voiceOnly = options.processorOptions?.voiceOnly;
    this.frames = [];
    this.preRoll = [];
    this.voiceFrames = 0;
    this.quietFrames = 0;
    this.clock = 0;
    this.paused = false;
    this.overlap = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'flush') {
        this.flush();
        this.port.postMessage({ flushed: true });
      }
      if (data === 'pause') {
        this.flush();
        this.paused = true;
      }
      if (data === 'resume') {
        this.reset();
        this.paused = false;
      }
      if (data === 'reset') this.reset();
    };
  }

  reset() {
    this.frames = [];
    this.preRoll = [];
    this.voiceFrames = 0;
    this.quietFrames = 0;
    this.overlap = false;
  }

  flush(carry = false) {
    const tail = carry ? this.frames.slice(-Math.ceil(sampleRate * 0.38 / (this.frames[0]?.length || 128))) : [];
    if (this.voiceFrames >= sampleRate * 0.07) {
      const pcm = new Int16Array(this.frames.reduce((total, frame) => total + frame.length, 0));
      let offset = 0;
      for (const frame of this.frames) {
        pcm.set(frame, offset);
        offset += frame.length;
      }
      this.port.postMessage({ pcm: pcm.buffer, rate: sampleRate, overlap: this.overlap }, [pcm.buffer]);
    }
    this.reset();
    if (tail.length) {
      this.preRoll = tail;
      this.overlap = true;
    }
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (this.paused || !channel) return true;
    let power = 0;
    const frame = new Int16Array(channel.length);
    for (let index = 0; index < channel.length; index++) {
      const value = channel[index];
      power += value * value;
      frame[index] = Math.max(-1, Math.min(1, value)) * 32767;
    }
    const rms = Math.sqrt(power / channel.length);
    const voiced = rms >= 0.004;
    this.clock += channel.length;
    if (this.clock >= sampleRate / 8) {
      this.port.postMessage({ level: Math.min(1, rms * 8) });
      this.clock = 0;
    }
    if (!this.frames.length && !voiced && !this.voiceOnly) {
      this.preRoll.push(frame);
      if (this.preRoll.length * channel.length > sampleRate * 0.48) {
        this.preRoll.shift();
        this.overlap = false;
      }
      return true;
    }
    if (!this.frames.length) this.frames = this.preRoll;
    this.frames.push(frame);
    if (voiced) {
      this.voiceFrames += channel.length;
      this.quietFrames = 0;
    } else {
      this.quietFrames += channel.length;
    }
    const duration = this.frames.length * channel.length / sampleRate;
    if (!this.voiceOnly && this.quietFrames > sampleRate * 0.75) this.flush();
    else if (duration >= (this.voiceOnly ? 10 : 6.2)) this.flush(!this.voiceOnly && this.quietFrames < sampleRate * 0.2);
    return true;
  }
}

registerProcessor('speech-capture', SpeechCapture);
