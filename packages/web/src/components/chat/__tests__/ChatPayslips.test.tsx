import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatPayslips } from '../ChatPayslips';
import { fetchPdf } from '@/lib/api/hr';
import { saveBlob } from '@/components/hr/download';
import { ApiError } from '@/lib/api/api-client';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import ru from '@/i18n/locales/ru.json';

jest.mock('@/lib/api/hr', () => ({ fetchPdf: jest.fn() }));
jest.mock('@/components/hr/download', () => ({ saveBlob: jest.fn() }));

const record = { kind: 'record' as const, recordId: '0b9f2c1e-7777-4777-8777-777777777777', period: '2026-11' };
const month = { kind: 'month' as const, period: '2026-11' };

beforeEach(() => jest.clearAllMocks());

describe('ChatPayslips', () => {
  it('one button per attachment, downloading the right PDF', async () => {
    (fetchPdf as jest.Mock).mockResolvedValue(new Blob(['%PDF']));
    render(<ChatPayslips attachments={[record, month]} locale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Payslip 2026-11 (PDF)' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'pasek-2026-11-0b9f2c1e.pdf'));
    expect(fetchPdf).toHaveBeenCalledWith(`/api/hr/payroll/${record.recordId}/payslip.pdf`);
    fireEvent.click(screen.getByRole('button', { name: 'All payslips 2026-11 (PDF)' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'paski-2026-11.pdf'));
    expect(fetchPdf).toHaveBeenCalledWith('/api/hr/payroll/payslips.pdf?period=2026-11');
  });

  it.each([403, 404])('a %s says the file is not available for this account', async (status) => {
    (fetchPdf as jest.Mock).mockRejectedValue(new ApiError('hr_payslip_not_found', 'x', undefined, status));
    render(<ChatPayslips attachments={[record]} locale="en" />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.chat.payslips.unavailable);
  });

  it('any other error says the download failed', async () => {
    (fetchPdf as jest.Mock).mockRejectedValue(new Error('network'));
    render(<ChatPayslips attachments={[record]} locale="en" />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.chat.payslips.failed);
  });

  it('nothing without attachments', () => {
    const { container } = render(<ChatPayslips attachments={[]} locale="en" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('pl and ru have every key', () => {
    const keys = Object.keys(en.chat.payslips).sort();
    expect(Object.keys(pl.chat.payslips).sort()).toEqual(keys);
    expect(Object.keys(ru.chat.payslips).sort()).toEqual(keys);
  });
});
