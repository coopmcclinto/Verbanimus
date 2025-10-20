export async function createRecorder() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream);
  let chunks = [];

  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = () => stream.getTracks().forEach(t => t.stop());

  function start() {
    chunks = [];
    recorder.start();
  }

  function stop() {
    return new Promise(resolve => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'audio/webm' });
        const url = URL.createObjectURL(blob);
        resolve(url);
      };
      recorder.stop();
    });
  }

  return { start, stop };
}
