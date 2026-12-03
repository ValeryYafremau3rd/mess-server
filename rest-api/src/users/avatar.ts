import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export async function normalizeAvatar(buffer?: Buffer): Promise<string> {
  if (!buffer?.length || buffer.length > MAX_AVATAR_BYTES) {
    throw new BadRequestException('Choose an image smaller than 5 MB');
  }
  try {
    const image = sharp(buffer, { limitInputPixels: 20000000 });
    const metadata = await image.metadata();
    if (
      !['jpeg', 'png', 'webp'].includes(metadata.format || '') ||
      (metadata.pages || 1) > 1
    ) {
      throw new Error('Unsupported image');
    }
    // Re-encode actual image content; do not preserve EXIF/location metadata.
    const thumbnail = await image
      .rotate()
      .resize(256, 256, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    return `data:image/jpeg;base64,${thumbnail.toString('base64')}`;
  } catch {
    throw new BadRequestException('Choose a valid JPEG, PNG or WebP image');
  }
}
