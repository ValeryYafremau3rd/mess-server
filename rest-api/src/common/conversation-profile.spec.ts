import { conversationProfile } from './conversation-profile';

describe('group/channel profiles', () => {
  const current = {
    name: 'Original',
    description: 'Description',
    logo: 'stored-logo',
  };
  it('preserves omitted fields and accepts the multipart remove-logo flag', async () => {
    expect(
      await conversationProfile({ name: ' Updated ' }, undefined, current),
    ).toEqual({ ...current, name: 'Updated' });
    expect(
      await conversationProfile({ removeLogo: 'true' }, undefined, current),
    ).toEqual({ ...current, logo: null });
    expect(
      await conversationProfile({ removeLogo: false }, undefined, current),
    ).toEqual(current);
  });
  it('rejects invalid names, descriptions, logo bytes and conflicting options', async () => {
    await expect(conversationProfile({ name: 'x' })).rejects.toThrow();
    await expect(
      conversationProfile({ description: 42 }, undefined, current),
    ).rejects.toThrow();
    await expect(
      conversationProfile({ removeLogo: 'maybe' }, undefined, current),
    ).rejects.toThrow();
    await expect(
      conversationProfile({ removeLogo: true }, Buffer.from('image'), current),
    ).rejects.toThrow('Choose a logo or remove it');
    await expect(
      conversationProfile({}, Buffer.from('<svg/>'), current),
    ).rejects.toThrow('valid JPEG');
  });
});
