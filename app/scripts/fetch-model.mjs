/**
 * Puts the small text model the job match runs on into public/, where the app serves it
 * from the device: no account, no key, and nothing about the person leaves the computer.
 * Fetched once from Hugging Face and checked against fixed fingerprints, so a changed or
 * damaged file is refused. Runs before `dev` and `build`; does nothing when the files are there.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MODEL = 'Xenova/all-MiniLM-L6-v2';
const FILES = {
  'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
  'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

let fetched = 0;
for (const [file, want] of Object.entries(FILES)) {
  const to = path.join(root, 'public/models', MODEL, file);
  if (existsSync(to) && sha(readFileSync(to)) === want) continue;
  let bytes;
  try {
    const res = await fetch(`https://huggingface.co/${MODEL}/resolve/main/${file}`);
    if (!res.ok) throw new Error(String(res.status));
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (error) {
    // Offline: the app still runs, matching by shared words until the model is fetched.
    console.warn(`Text model not fetched (${file}: ${error.message}). Job matching will use shared words. Run \`npm run model\` when online.`);
    break;
  }
  if (sha(bytes) !== want) throw new Error(`${file} is not the file this app was tested with; refusing it.`);
  mkdirSync(path.dirname(to), { recursive: true });
  writeFileSync(to, bytes);
  fetched++;
}
if (fetched) console.log(`Text model ready (${fetched} file${fetched > 1 ? 's' : ''} fetched).`);
