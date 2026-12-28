/** Saves a downloaded file in the browser: object URL + a temporary <a download>. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers (older Safari/Firefox) cancel the download when the URL is revoked right away.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
