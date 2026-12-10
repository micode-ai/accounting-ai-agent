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
