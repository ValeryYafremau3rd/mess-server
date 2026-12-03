import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { KeyBundle } from './key.schema';
import { WsException } from '@nestjs/websockets';
import type { PreKeyDto, RegisterKeysDto } from './key.dto';

@Injectable()
export class KeyService {
  constructor(
    @InjectModel(KeyBundle.name) private keyModel: Model<KeyBundle>,
  ) {}

  async registerKeys(userId: string, bundleData: RegisterKeysDto['bundle']) {
    const existing = await this.keyModel.findOne({ userId });
    if (existing && existing.identityKey !== bundleData.identityKey) {
      throw new WsException(
        'Identity key changed; explicit account key reset required',
      );
    }
    if (existing) return existing;
    return this.keyModel.findOneAndUpdate(
      { userId },
      {
        ...bundleData,
        userId,
        lastPreKeyId: Math.max(
          ...bundleData.oneTimePreKeys.map((key) => key.id),
        ),
      },
      { upsert: true, new: true },
    );
  }

  async getBundleAndPopKey(targetUserId: string) {
    const bundle = await this.keyModel.findOneAndUpdate(
      { userId: targetUserId, 'oneTimePreKeys.0': { $exists: true } },
      { $pop: { oneTimePreKeys: 1 } },
      { new: false, projection: { oneTimePreKeys: { $slice: -1 } } },
    );

    if (!bundle) {
      return this.keyModel
        .findOne({ userId: targetUserId })
        .select('-oneTimePreKeys');
    }

    return bundle;
  }
  async hasBundle(userId: string) {
    return Boolean(await this.keyModel.exists({ userId }));
  }
  async getKeyCount(userId: string): Promise<number> {
    const result = await this.keyModel.findOne(
      { userId },
      { oneTimePreKeys: 1 },
    );
    return result?.oneTimePreKeys?.length || 0;
  }

  async getLastKeyId(userId: string): Promise<number> {
    const bundle = await this.keyModel
      .findOne({ userId }, { oneTimePreKeys: { $slice: -1 }, lastPreKeyId: 1 })
      .lean();

    if (!bundle) return 0;
    if (bundle.lastPreKeyId) return bundle.lastPreKeyId;

    if (bundle?.oneTimePreKeys?.length > 0) {
      return bundle.oneTimePreKeys[0].id;
    }

    const fullBundle = await this.keyModel
      .findOne({ userId }, { signedPreKey: 1 })
      .lean();
    return fullBundle?.signedPreKey?.id || 0;
  }

  async appendPreKeys(userId: string, newKeys: PreKeyDto[]) {
    const minId = Math.min(...newKeys.map((key) => key.id));
    const result = await this.keyModel.updateOne(
      {
        userId,
        $or: [
          { lastPreKeyId: { $lt: minId } },
          { lastPreKeyId: { $exists: false } },
        ],
      },
      {
        $push: { oneTimePreKeys: { $each: newKeys } },
        $max: { lastPreKeyId: Math.max(...newKeys.map((key) => key.id)) },
      },
    );
    if (!result.matchedCount) throw new WsException('Prekey IDs must increase');
    return result;
  }
}
