export interface Source {
  title: string;
  url: string;
}

/** What the app uploads: images inline as base64. */
export interface UploadImage {
  data: string;
  mime: string;
  width?: number;
  height?: number;
  name?: string;
}
export interface UploadMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: Source[];
  images?: UploadImage[];
  /** where in `content` the images sit (assistant replies) */
  at?: number;
  files?: { name: string; size?: number }[];
}
export interface Upload {
  title: string;
  model?: string;
  createdAt: number;
  messages: UploadMessage[];
}

/** What R2 keeps under c/<id>.json. Image srcs are relative to /i/<id>/. */
export interface StoredImage {
  src: string;
  width?: number;
  height?: number;
  name?: string;
}
export interface StoredMessage extends Omit<UploadMessage, 'images'> {
  images?: StoredImage[];
}
export interface Stored {
  v: 1;
  title: string;
  model?: string;
  createdAt: number;
  sharedAt: number;
  updatedAt: number;
  /** image key prefix, replaced on every update so old and new images never mix */
  ver: string;
  messages: StoredMessage[];
}
