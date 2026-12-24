// [cheesecake] decodes frames into one canvas, newest frame only
import { Gate, spsCodec, type Frame } from './stream';

export class Player {
  private decoder: VideoDecoder | null = null;
  private codec = '';
  private configuring = false;
  private gate = new Gate();
  private pending: VideoFrame | ImageBitmap | null = null;
  private raf = 0;
  private nextJpeg: Uint8Array | null = null;
  private jpegBusy = false;
  private captures = new Map<number, number>(); // [cheesecake] chunk timestamp -> capture_t
  private drawn: number[] = [];
  private closed = false;
  captureT = 0;
  drawnAt = 0;

  constructor(private canvas: HTMLCanvasElement, private needJpeg: () => void) {}

  get fps(): number {
    const now = performance.now();
    while (this.drawn.length && now - this.drawn[0] > 1000) this.drawn.shift();
    return this.drawn.length;
  }

  push(f: Frame): void {
    if (this.closed) return;
    if (f.codec === 'jpeg') { this.nextJpeg = f.data; this.captureT = f.captureT; void this.jpeg(); return; }
    if (typeof VideoDecoder === 'undefined') return this.needJpeg();
    if (!this.gate.accept(f.seq, f.key, this.decoder?.decodeQueueSize ?? 0)) return;
    if (f.key) {
      const codec = spsCodec(f.data);
      if (codec && (codec !== this.codec || this.decoder?.state !== 'configured')) { this.gate.reset(); void this.configure(codec); return; }
    }
    if (this.configuring || this.decoder?.state !== 'configured') { this.gate.reset(); return; }
    this.captures.set(f.seq, f.captureT);
    if (this.captures.size > 32) this.captures.delete(this.captures.keys().next().value!);
    try { this.decoder.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: f.seq, data: f.data as Uint8Array<ArrayBuffer> })); }
    catch { this.fail(); }
  }

  // [cheesecake] this keyframe is dropped on purpose: the decoder warms up and the next one (<=1 s) starts clean
  private async configure(codec: string): Promise<void> {
    if (this.configuring) return;
    this.configuring = true;
    const config: VideoDecoderConfig = { codec, optimizeForLatency: true };
    try {
      if (!(await VideoDecoder.isConfigSupported(config)).supported) return this.needJpeg();
      if (this.closed) return;
      this.closeDecoder();
      this.decoder = new VideoDecoder({
        output: (frame) => { this.captureT = this.captures.get(frame.timestamp) ?? this.captureT; this.show(frame); },
        error: () => this.fail(),
      });
      this.decoder.configure(config);
      this.codec = codec;
    } catch { this.fail(); } finally { this.configuring = false; }
  }

  private fail() { this.closeDecoder(); this.gate.reset(); this.needJpeg(); }

  private async jpeg(): Promise<void> {
    if (this.jpegBusy) return;
    this.jpegBusy = true;
    while (this.nextJpeg && !this.closed) {
      const data = this.nextJpeg as Uint8Array<ArrayBuffer>;
      this.nextJpeg = null;
      try { this.show(await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))); } catch { /* [cheesecake] corrupt frame */ }
    }
    this.jpegBusy = false;
  }

  private show(image: VideoFrame | ImageBitmap) {
    if (this.closed) return image.close();
    this.pending?.close();
    this.pending = image;
    this.raf ||= requestAnimationFrame(() => this.paint());
  }

  private paint() {
    this.raf = 0;
    const image = this.pending;
    if (!image) return;
    this.pending = null;
    const w = 'displayWidth' in image ? image.displayWidth : image.width;
    const h = 'displayHeight' in image ? image.displayHeight : image.height;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.canvas.getContext('2d')!.drawImage(image, 0, 0, w, h);
    image.close();
    this.drawnAt = performance.now();
    this.drawn.push(this.drawnAt);
  }

  private closeDecoder() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    this.codec = '';
  }

  close(): void {
    this.closed = true;
    cancelAnimationFrame(this.raf);
    this.pending?.close();
    this.pending = null;
    this.closeDecoder();
  }
}
