const BEAT_MS = 15_000;

export function keptAlive(json: Promise<string>, everyMs = BEAT_MS) {
  const encoder = new TextEncoder();
  let beat: ReturnType<typeof setInterval> | undefined;
  let open = true;
  const stop = () => {
    open = false;
    clearInterval(beat);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      beat = setInterval(() => controller.enqueue(encoder.encode(" ")), everyMs);
      json.then((text) => {
        if (!open) return;
        stop();
        controller.enqueue(encoder.encode(text));
        controller.close();
      }, (error) => {
        if (!open) return;
        stop();
        controller.error(error);
      });
    },
    cancel: stop,
  });
}
