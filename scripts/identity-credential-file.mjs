import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

// Open first and inspect the same descriptor that is read. Never follow a final
// symlink or return more than the bounded credential document.
export async function readPrivateJson(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 ||
        stat.nlink !== 1 || stat.size < 1 || stat.size > 4096) throw new Error('Unsafe credential file');
    const buffer = Buffer.alloc(4097);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > 4096) throw new Error('Unsafe credential file');
    return JSON.parse(buffer.subarray(0, size).toString('utf8'));
  } finally { await handle.close(); }
}
