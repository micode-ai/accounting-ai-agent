import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ImportTab } from '../ImportTab';

const useHrImports = jest.fn();
const mutations = {
  uploadImport: { mutateAsync: jest.fn() },
  confirmImport: { mutateAsync: jest.fn() },
};

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useHrImports: () => useHrImports(),
  useHrMutations: () => mutations,
}));

const C1 = '11111111-1111-1111-1111-111111111111';
const C2 = '22222222-2222-2222-2222-222222222222';
const summary = (o: Record<string, unknown> = {}) => ({
  created: 2, cardsCreated: 0, updated: 1, unchanged: 4, replacedCalculated: 0, linkedContracts: 0, skipped: [], held: 0, missingTaxZus: false, ...o,
});
const heldImport = {
  id: 'imp1', kind: 'payroll', status: 'needs_confirmation', fileName: 'lista.xlsx', createdAt: '2026-12-13T10:00:00.000Z',
  summary: summary({ held: 2 }),
  pending: [
    { index: 3, kind: 'payroll', name: 'Jan Kowalski', reason: 'ambiguous', candidates: [{ employeeId: C1, name: 'Jan Kowalski (A)' }, { employeeId: C2, name: 'Jan Kowalski (B)' }] },
    { index: 7, kind: 'payroll', name: 'Ewa Lis', reason: 'unknown_person' },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  useHrImports.mockReturnValue({ data: [], isLoading: false });
});

const upload = (name = 'pracownicy.xlsx') => {
  const file = new File(['x'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  fireEvent.change(screen.getByLabelText('Upload a wFirma file'), { target: { files: [file] } });
  return file;
};

describe('ImportTab', () => {
  it('upload shows the summary counts of the new import', async () => {
    mutations.uploadImport.mutateAsync.mockResolvedValue({ importId: 'n1', kind: 'employees', status: 'applied', summary: summary(), pending: [] });
    render(<ImportTab />);
    const file = upload();
    await waitFor(() => expect(mutations.uploadImport.mutateAsync).toHaveBeenCalledWith({ file, locale: 'en' }));
    expect(await screen.findByText('Added 2, updated 1, unchanged 4, waiting 0.')).toBeInTheDocument();
  });

  it('history lists imports with kind and status', () => {
    useHrImports.mockReturnValue({
      data: [{ ...heldImport, id: 'old', status: 'applied', kind: 'employees', pending: [], summary: summary() }],
      isLoading: false,
    });
    render(<ImportTab />);
    const history = screen.getByRole('region', { name: 'Recent imports' });
    expect(within(history).getByText(/employees/)).toBeInTheDocument();
    expect(within(history).getByText(/applied/)).toBeInTheDocument();
  });

  it('a held ambiguous row offers only its candidate employees; choosing one sends assign', async () => {
    useHrImports.mockReturnValue({ data: [heldImport], isLoading: false });
    mutations.confirmImport.mutateAsync.mockResolvedValue({ importId: 'imp1', status: 'needs_confirmation', summary: summary(), pending: [] });
    render(<ImportTab />);
    const row = screen.getByRole('group', { name: 'Jan Kowalski' });
    const options = within(row).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(['Jan Kowalski (A)', 'Jan Kowalski (B)']));
    expect(options).toHaveLength(5); // choose…, the two candidates only, new person, skip
    fireEvent.change(within(row).getByRole('combobox'), { target: { value: `assign:${C2}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(mutations.confirmImport.mutateAsync).toHaveBeenCalledWith({
      id: 'imp1', payload: { assign: [{ index: 3, employeeId: C2 }], create: [], skip: [] },
    }));
  });

  it('create and skip send their indexes; the import becomes applied', async () => {
    useHrImports.mockReturnValue({ data: [heldImport], isLoading: false });
    mutations.confirmImport.mutateAsync.mockResolvedValue({ importId: 'imp1', status: 'applied', summary: summary({ held: 0 }), pending: [] });
    render(<ImportTab />);
    fireEvent.change(within(screen.getByRole('group', { name: 'Jan Kowalski' })).getByRole('combobox'), { target: { value: 'skip' } });
    fireEvent.change(within(screen.getByRole('group', { name: 'Ewa Lis' })).getByRole('combobox'), { target: { value: 'create' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(mutations.confirmImport.mutateAsync).toHaveBeenCalledWith({
      id: 'imp1', payload: { assign: [], create: [7], skip: [3] },
    }));
    expect(await screen.findByText('Added 2, updated 1, unchanged 4, waiting 0.')).toBeInTheDocument();
  });

  it('a not_hr_file upload shows the localized error', async () => {
    mutations.uploadImport.mutateAsync.mockRejectedValue(
      Object.assign(new Error('422'), { isAxiosError: true, response: { status: 422, data: { error: 'not_hr_file' } } }),
    );
    render(<ImportTab />);
    upload('random.xlsx');
    expect(await screen.findByText('This is not a wFirma HR export.')).toBeInTheDocument();
  });
});
