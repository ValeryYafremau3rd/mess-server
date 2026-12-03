import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ _id: false })
export class Payload {
  @Prop({ required: true })
  type: number;

  @Prop({ required: true })
  body: string;

  @Prop({ required: true })
  registrationId: number;
}

export const PayloadSchema = SchemaFactory.createForClass(Payload);

@Schema({ timestamps: true })
export class Message extends Document {
  @Prop()
  id?: string;

  @Prop()
  attachmentId?: string;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;
  @Prop({ required: true, index: true })
  to: string;

  @Prop({ required: true, index: true })
  from: string;

  @Prop({ default: 'TEXT' })
  type?: string;

  @Prop({ type: PayloadSchema, required: true })
  payload: Payload;
}

export const MessageSchema = SchemaFactory.createForClass(Message);
export const MESSAGE_TTL_SECONDS = 60 * 60;
// The service updates an existing TTL index before creating schema indexes.
MessageSchema.set('autoIndex', false);
MessageSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: MESSAGE_TTL_SECONDS },
);
MessageSchema.index(
  { from: 1, id: 1 },
  {
    unique: true,
    partialFilterExpression: { id: { $type: 'string' } },
  },
);
