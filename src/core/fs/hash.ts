import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

export async function hashFile(
  filePath: string,
  algorithm: 'sha1' | 'sha256' | 'sha512'
): Promise<string> {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}
