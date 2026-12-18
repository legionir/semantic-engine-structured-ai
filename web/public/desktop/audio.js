import { filePreviewBytes } from "./file-bytes.js";

export const AUDIO_LIMIT = 2 * 1024 * 1024;

// Accept only a canonical RIFF/WAVE with one PCM format and one data chunk.
// Do not pass a user-chosen type, unknown codec, metadata, or URLs to playback.
export function pcmWav(bytes) {
    if (bytes.length <= 44 || bytes.length > AUDIO_LIMIT) return null;
    const wav = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (wav.getUint32(0) !== 0x52494646 || wav.getUint32(8) !== 0x57415645 || // RIFF, WAVE
        wav.getUint32(4, true) !== bytes.length - 8 || wav.getUint32(12) !== 0x666d7420 || // fmt
        wav.getUint32(16, true) !== 16 || wav.getUint16(20, true) !== 1 ||
        wav.getUint32(36) !== 0x64617461 || wav.getUint32(40, true) !== bytes.length - 44) return null; // data
    const channels = wav.getUint16(22, true);
    const rate = wav.getUint32(24, true);
    const alignment = channels * 2;
    if (![1, 2].includes(channels) || rate < 8000 || rate > 48000 ||
        wav.getUint16(34, true) !== 16 || wav.getUint32(28, true) !== rate * alignment ||
        wav.getUint16(32, true) !== alignment || (bytes.length - 44) % alignment !== 0) return null;
    return { seconds: (bytes.length - 44) / (rate * alignment) };
}

export async function audioPreview(projectId, row, signal) {
    const { bytes, previewSha256 } = await filePreviewBytes(projectId, row, AUDIO_LIMIT, signal);
    const info = pcmWav(bytes);
    return info && { ...info, previewSha256, blob: new Blob([bytes], { type: "audio/wav" }) };
}
