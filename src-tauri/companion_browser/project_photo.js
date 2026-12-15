// Re-encode locally. Never send the original file, its name or EXIF metadata.
export async function photoPng(file) {
  if (!file.size || file.size > 25 * 1024 * 1024 || !/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type)) {
    throw new Error("Unsupported photo");
  }
  const image = new Image();
  image.src = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reader.onabort = reject;
    reader.readAsDataURL(file);
  });
  await image.decode();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  for (let edge = 1024; edge >= 256; edge *= 0.8) {
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png").split(",")[1];
    if (png && png.length <= 950000) return png;
  }
  throw new Error("Photo too large");
}
