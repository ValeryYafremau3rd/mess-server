import type { Payload } from './message.schema';
export type MessagePayload = {
  id: string;
  attachmentId?: string;
  from: string;
  to: string;
  payload: Payload;
  type?: string;
};
