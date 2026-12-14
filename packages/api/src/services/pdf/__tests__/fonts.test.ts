import { PDF_FONT_CANDIDATES } from '../fonts';

describe('PDF fonts', () => {
  it('looks for DejaVu where Alpine (the prod image) installs it', () => {
    expect(PDF_FONT_CANDIDATES.regular).toContain('/usr/share/fonts/dejavu/DejaVuSans.ttf');
    expect(PDF_FONT_CANDIDATES.bold).toContain('/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf');
  });
});
