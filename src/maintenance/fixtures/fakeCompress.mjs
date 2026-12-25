const COMPRESSED_BYTES = 48_000

export async function compress(file) {
  if (file.name.includes('undecodable')) throw new Error('image-decode-failed')
  if (file.name.includes('unfittable')) throw new Error('image-compression-over-budget')
  const dataUrl = `data:image/jpeg;base64,${'A'.repeat(Math.ceil(COMPRESSED_BYTES / 3) * 4)}`
  return {
    dataUrl,
    mimeType: 'image/jpeg',
    size: COMPRESSED_BYTES,
    width: 1280,
    height: 960,
    originalSize: file.size,
    originalMimeType: file.type,
  }
}
