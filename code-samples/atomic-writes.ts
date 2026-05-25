/**
 * Atomic file writes: .tmp → fsync → rename → chmod 600 → directory fsync.
 *
 * Why this pattern:
 * - rename() is atomic on POSIX — readers never see a half-written file
 * - fsync before rename ensures data is on disk, not just in OS buffer
 * - directory fsync ensures the rename itself (directory entry update) survives power loss
 * - chmod 600 restricts access to owner only (defense in depth for data/ directory)
 *
 * Every flat-file write in the app goes through this function.
 */

import fs from 'fs';
import path from 'path';

const BASE_DATA_DIR = path.join(process.cwd(), 'data');

export function atomicWriteSync(filePath: string, content: string): void {
  const tmpPath = filePath + '.tmp';
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, content, 0, 'utf-8');
    fs.fsyncSync(fd);
  } catch (err) {
    fs.closeSync(fd);
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
  fs.closeSync(fd);

  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }

  // Harden permissions on files inside the data directory
  try {
    const resolved = path.resolve(filePath);
    if (resolved.startsWith(path.resolve(BASE_DATA_DIR))) {
      fs.chmodSync(filePath, 0o600);
    }
  } catch {
    // Non-fatal — chmod may fail on some filesystems (e.g., FAT32, some WSL mounts)
  }

  // Fsync the parent directory to ensure the rename is durable on power failure
  try {
    const dirFd = fs.openSync(path.dirname(filePath), 'r');
    fs.fsyncSync(dirFd);
    fs.closeSync(dirFd);
  } catch {
    // Non-fatal — some platforms (Windows/WSL) don't support directory fsync
  }
}
