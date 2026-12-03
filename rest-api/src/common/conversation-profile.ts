import { BadRequestException } from '@nestjs/common';
import { normalizeAvatar } from '../users/avatar';

export async function conversationProfile(
  body: {
    name?: unknown;
    description?: unknown;
    removeLogo?: unknown;
    [key: string]: unknown;
  },
  image?: Buffer,
  current?: { name: string; description: string; logo: string | null },
) {
  const name =
    body?.name === undefined
      ? current?.name
      : typeof body.name === 'string'
        ? body.name.trim()
        : '';
  const description =
    body?.description === undefined
      ? current?.description || ''
      : typeof body.description === 'string'
        ? body.description.trim()
        : null;
  if (
    !name ||
    name.length < 2 ||
    name.length > 80 ||
    description === null ||
    description.length > 280
  ) {
    throw new BadRequestException(
      'Use a name of 2-80 characters and a description up to 280',
    );
  }
  if (
    body?.removeLogo !== undefined &&
    body.removeLogo !== true &&
    body.removeLogo !== false &&
    body.removeLogo !== 'true' &&
    body.removeLogo !== 'false'
  )
    throw new BadRequestException('Invalid logo option');
  const removeLogo = body?.removeLogo === true || body?.removeLogo === 'true';
  if (image && removeLogo)
    throw new BadRequestException('Choose a logo or remove it');
  return {
    name,
    description,
    logo: image
      ? await normalizeAvatar(image)
      : removeLogo
        ? null
        : current?.logo || null,
  };
}
