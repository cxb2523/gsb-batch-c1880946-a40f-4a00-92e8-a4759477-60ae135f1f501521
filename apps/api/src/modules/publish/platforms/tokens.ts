import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const algorithm = 'aes-256-gcm';

export class PlatformTokens {
  constructor(private readonly key: Buffer) {}

  seal(plaintext: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(algorithm, this.key, iv);
    const bytes = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
  }

  open(encoded: string) {
    const bytes = Buffer.from(encoded, 'base64');
    const decipher = createDecipheriv(algorithm, this.key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  }
}
