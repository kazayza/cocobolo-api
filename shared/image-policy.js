// سياسة صور بيومى الموحدة: الصيغ المدعومة الأصغر مقبولة،
// والضغط في العميل إلى أطول ضلع 2560 بكسل كحد أقصى، ولا
// تُحفظ صورة تتجاوز 5 ميغابايت بعد الضغط. الرفض عربي واضح
// دائمًا، بلا رسالة قاعدة بيانات خام.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_LONGEST_SIDE = 2560;
const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function imageExtension(fileName) {
  const name = String(fileName || '').split(/[?#]/)[0];
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
}

function contentMatchesType(buffer, ext) {
  if (!buffer || buffer.length < 12) return false;
  switch (String(ext || '').toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case '.png':
      return buffer[0] === 0x89 && buffer[1] === 0x50
        && buffer[2] === 0x4e && buffer[3] === 0x47;
    case '.webp':
      return buffer.toString('ascii', 0, 4) === 'RIFF'
        && buffer.toString('ascii', 8, 12) === 'WEBP';
    default:
      return false;
  }
}

function pngDimensions(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    return null;
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegDimensions(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    let marker = buffer[offset + 1];
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === 0xd8 || marker === 0x01
      || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > buffer.length) return null;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof && length >= 7) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  return null;
}

function webpDimensions(buffer) {
  if (buffer.length < 30) return null;
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
    };
  }
  if (chunk === 'VP8L' && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21);
    return {
      width: 1 + (bits & 0x3fff),
      height: 1 + ((bits >> 14) & 0x3fff),
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30
    && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  return null;
}

function imageDimensions(buffer, ext) {
  if (!buffer) return null;
  switch (String(ext || '').toLowerCase()) {
    case '.jpg':
    case '.jpeg': return jpegDimensions(buffer);
    case '.png': return pngDimensions(buffer);
    case '.webp': return webpDimensions(buffer);
    default: return null;
  }
}

function imageFileError(file, label = 'الصورة') {
  if (!file || !file.buffer || file.buffer.length === 0) {
    return `أرفق ${label}.`;
  }
  const ext = imageExtension(file.originalname || file.fileName || '');
  if (!IMAGE_TYPES[ext] || !contentMatchesType(file.buffer, ext)) {
    return `${label} تكون JPG أو PNG أو WEBP صحيحة.`;
  }
  if (file.buffer.length > MAX_IMAGE_BYTES) {
    return `${label} تتجاوز 5 ميغابايت بعد الضغط. اضغطها إلى أطول ضلع 2560 بكسل كحد أقصى ثم أعد الرفع.`;
  }
  const dimensions = imageDimensions(file.buffer, ext);
  if (!dimensions || !(dimensions.width > 0) || !(dimensions.height > 0)) {
    return `${label} غير صحيحة أو تالفة. اختر صورة أخرى.`;
  }
  if (Math.max(dimensions.width, dimensions.height)
    > MAX_IMAGE_LONGEST_SIDE) {
    return `${label} أطول ضلع فيها يتجاوز 2560 بكسل. اضغطها إلى 2560 بكسل كحد أقصى ثم أعد الرفع.`;
  }
  return null;
}

function imageContentError(buffer, { fileName = '', mimeType = '', label = 'الصورة' } = {}) {
  const ext = imageExtension(fileName)
    || Object.entries(IMAGE_TYPES)
      .find(([, mime]) => mime === String(mimeType || '').toLowerCase())?.[0]
    || '';
  return imageFileError({
    buffer,
    originalname: `image${ext}`,
  }, label);
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_LONGEST_SIDE,
  IMAGE_TYPES,
  imageExtension,
  contentMatchesType,
  imageDimensions,
  imageFileError,
  imageContentError,
};
