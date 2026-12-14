import { PDF_FONT_CANDIDATES } from '../fonts';

describe('PDF fonts', () => {
  it('looks for DejaVu where Alpine (the prod image) installs it', () => {
    expect(PDF_FONT_CANDIDATES.regular).toContain('/usr/share/fonts/dejavu/DejaVuSans.ttf');
    expect(PDF_FONT_CANDIDATES.bold).toContain('/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf');
  });

  it('warns once when no TTF is found (Polish letters would break)', () => {
    jest.isolateModules(() => {
      jest.doMock('fs', () => ({ ...jest.requireActual('fs'), existsSync: () => false }));
      const m = require('../fonts');
      const { warn } = require('../../../utils/logger').logger;
      expect(m.PDF_FONTS).toEqual({ regular: 'Helvetica', bold: 'Helvetica-Bold' });
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
