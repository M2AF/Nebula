export function photoshootDocumentLink(target) {
  if (typeof target !== 'string' || target.length > 4096 || /[\x00-\x1f]/.test(target)) return false;
  if (/^[a-z][a-z\d+.-]*:/i.test(target) && !/^file:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return false;
  try {
    return /\.(?:png|jpe?g|webp|gif|bmp|avif)(?:#.*)?$/i.test(decodeURIComponent(target));
  } catch {
    return false;
  }
}
