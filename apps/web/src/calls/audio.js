export async function microphone() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}
export async function captureUtterance(stream) {
  const context = new AudioContext(),
    source = context.createMediaStreamSource(stream),
    processor = context.createScriptProcessor(4096, 1, 1),
    silent = context.createGain();
  silent.gain.value = 0;
  const chunks = [];
  let size = 0;
  processor.onaudioprocess = (event) => {
    const data = new Float32Array(event.inputBuffer.getChannelData(0));
    chunks.push(data);
    size += data.length;
  };
  source.connect(processor);
  processor.connect(silent);
  silent.connect(context.destination);
  await context.resume();
  return async () => {
    processor.disconnect();
    source.disconnect();
    silent.disconnect();
    await context.close();
    const input = new Float32Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      input.set(chunk, offset);
      offset += chunk.length;
    }
    const rate = 16000,
      ratio = context.sampleRate / rate,
      count = Math.floor(input.length / ratio),
      buffer = new ArrayBuffer(44 + count * 2),
      view = new DataView(buffer);
    const ascii = (start, text) => {
      for (let i = 0; i < text.length; i++)
        view.setUint8(start + i, text.charCodeAt(i));
    };
    ascii(0, "RIFF");
    view.setUint32(4, 36 + count * 2, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    ascii(36, "data");
    view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * ratio),
        end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = start; j < end; j++) sum += input[j];
      const value = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
      view.setInt16(
        44 + i * 2,
        value < 0 ? value * 32768 : value * 32767,
        true,
      );
    }
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  };
}
