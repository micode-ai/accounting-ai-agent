import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChatInput } from '../ChatInput';

const translations = { placeholder: 'Type', hint: 'Hint', receiptPhoto: 'Receipt photo' };

describe('ChatInput receipt photo', () => {
  test('hides the camera button when onReceiptPhoto is not passed', () => {
    render(<ChatInput onSend={jest.fn()} translations={translations} />);
    expect(screen.queryByRole('button', { name: 'Receipt photo' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('receipt-file-input')).not.toBeInTheDocument();
  });

  test('shows the camera button and calls onReceiptPhoto with the chosen file', () => {
    const onReceiptPhoto = jest.fn();
    render(<ChatInput onSend={jest.fn()} translations={translations} onReceiptPhoto={onReceiptPhoto} />);
    expect(screen.getByRole('button', { name: 'Receipt photo' })).toBeInTheDocument();
    const input = screen.getByTestId('receipt-file-input');
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).toHaveAttribute('capture', 'environment');
    const file = new File(['x'], 'r.jpg', { type: 'image/jpeg' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onReceiptPhoto).toHaveBeenCalledWith(file);
  });

  test('disables the camera button while disabled', () => {
    render(<ChatInput onSend={jest.fn()} translations={translations} onReceiptPhoto={jest.fn()} disabled />);
    expect(screen.getByRole('button', { name: 'Receipt photo' })).toBeDisabled();
  });
});

describe('ChatInput attach menu', () => {
  const attachTranslations = {
    ...translations,
    attach: { label: 'Attach', receipt: 'Receipt photo', statement: 'Financial statement (XML)' },
  };
  const renderMenu = (props = {}) =>
    render(
      <ChatInput
        onSend={jest.fn()}
        translations={attachTranslations}
        onReceiptPhoto={jest.fn()}
        onStatementFile={jest.fn()}
        {...props}
      />
    );

  test('opens a menu with both items', () => {
    renderMenu();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    expect(screen.getByRole('menuitem', { name: 'Receipt photo' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Financial statement (XML)' })).toBeInTheDocument();
  });

  test('statement input accepts xml and forwards the chosen file', () => {
    const onStatementFile = jest.fn();
    renderMenu({ onStatementFile });
    const input = screen.getByTestId('statement-file-input');
    expect(input).toHaveAttribute('accept', '.xml,text/xml,application/xml');
    const file = new File(['<x/>'], 's.xml', { type: 'text/xml' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onStatementFile).toHaveBeenCalledWith(file);
  });

  test('receipt input still forwards the photo', () => {
    const onReceiptPhoto = jest.fn();
    renderMenu({ onReceiptPhoto });
    const file = new File(['x'], 'r.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByTestId('receipt-file-input'), { target: { files: [file] } });
    expect(onReceiptPhoto).toHaveBeenCalledWith(file);
  });

  test('menu button is disabled while disabled', () => {
    renderMenu({ disabled: true });
    expect(screen.getByRole('button', { name: 'Attach' })).toBeDisabled();
  });
});
