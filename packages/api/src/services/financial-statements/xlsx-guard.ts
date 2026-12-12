import JSZip from 'jszip';
import { StatementParseError } from './statement.types';

export const MAX_XLSX_ENTRIES = 100;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;

class LimitExceeded extends Error {}

/** Declared size from the central directory. JSZip keeps it on the private `_data` object. */
function declaredSize(entry: JSZip.JSZipObject): number {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === 'number' && size > 0 ? size : 0;
}

/** Inflates one entry as a stream, counting bytes into the shared budget and aborting past it. */
function inflateWithin(entry: JSZip.JSZipObject, budget: { left: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer') as ReturnType<JSZip.JSZipObject['nodeStream']> & { destroy?: () => void };
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      if (error) {
        stream.removeAllListeners('data');
        stream.pause();
        stream.destroy?.();
        reject(error);
      } else resolve();
    };
    stream.on('data', (chunk: Buffer) => {
      budget.left -= chunk.length;
      if (budget.left < 0) finish(new LimitExceeded());
    });
    stream.on('error', (e: Error) => finish(e));
    stream.on('end', () => finish());
  });
}

/**
 * Rejects an untrusted XLSX (zip) before exceljs inflates and parses it: at most
 * MAX_XLSX_ENTRIES entries and MAX_XLSX_UNCOMPRESSED_BYTES in total, checked against the declared
 * sizes and then against the bytes actually inflated (declared sizes can lie). Inflation is
 * streamed and stopped as soon as the shared budget is exceeded, so memory stays bounded.
 */
export async function assertSafeXlsx(buffer: Buffer): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new StatementParseError('invalid_xml', 'Could not read XLSX');
  }
  const entries = Object.values(zip.files).filter(e => !e.dir);
  if (Object.keys(zip.files).length > MAX_XLSX_ENTRIES) {
    throw new StatementParseError('unsupported_format', `More than ${MAX_XLSX_ENTRIES} zip entries`);
  }
  const declared = entries.reduce((sum, e) => sum + declaredSize(e), 0);
  if (declared > MAX_XLSX_UNCOMPRESSED_BYTES) {
    throw new StatementParseError('unsupported_format', 'XLSX is too large when uncompressed');
  }

  const budget = { left: MAX_XLSX_UNCOMPRESSED_BYTES };
  for (const entry of entries) {
    try {
      await inflateWithin(entry, budget);
    } catch (error) {
      if (error instanceof LimitExceeded) {
        throw new StatementParseError('unsupported_format', 'XLSX is too large when uncompressed');
      }
      throw new StatementParseError('invalid_xml', 'Could not read XLSX');
    }
  }
}
