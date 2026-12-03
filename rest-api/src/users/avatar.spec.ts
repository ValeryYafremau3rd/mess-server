import sharp from 'sharp';
import { normalizeAvatar, MAX_AVATAR_BYTES } from './avatar';

describe('account photos', () => {
  it('stores a JPEG thumbnail and strips image metadata', async () => {
    const source = await sharp({
      create: { width: 600, height: 300, channels: 3, background: '#2563eb' },
    })
      .withMetadata({ exif: { IFD0: { Artist: 'private metadata' } } })
      .png()
      .toBuffer();
    const result = await normalizeAvatar(source);
    expect(result).toMatch(/^data:image\/jpeg;base64,/);
    const image = await sharp(
      Buffer.from(result.split(',')[1], 'base64'),
    ).metadata();
    expect(image.width).toBe(256);
    expect(image.height).toBe(256);
    expect(image.format).toBe('jpeg');
    expect(image.exif).toBeUndefined();
  });

  it('rejects missing, oversized and non-image data', async () => {
    await expect(normalizeAvatar()).rejects.toThrow('smaller than 1 MB');
    await expect(
      normalizeAvatar(Buffer.alloc(MAX_AVATAR_BYTES + 1)),
    ).rejects.toThrow('smaller than 1 MB');
    await expect(normalizeAvatar(Buffer.from('not an image'))).rejects.toThrow(
      'valid JPEG',
    );
    await expect(
      normalizeAvatar(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
        ),
      ),
    ).rejects.toThrow('valid JPEG');
  });
});
