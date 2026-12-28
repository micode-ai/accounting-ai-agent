/**
 * Intrinsic size for a Markdown image, written in the image title:
 *
 *   ![Opis zrzutu](/blog/slug/shot.webp "720x1280")
 *
 * Markdown has no width/height syntax, and without them the browser cannot
 * reserve space for the image (layout shift, worse CLS). A title that is
 * exactly `<width>x<height>` is read as the size and is not shown as a tooltip;
 * any other title is left as a normal title.
 */
export function parseImageSize(
  title: string | null | undefined,
): { width: number; height: number } | null {
  const m = title?.trim().match(/^(\d{1,5})x(\d{1,5})$/);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}
