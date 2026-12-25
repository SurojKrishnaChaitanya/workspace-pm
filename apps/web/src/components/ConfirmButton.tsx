import { useState } from 'react';

/**
 * A button for something that cannot be undone: the first click only asks "sure?", the second
 * one does it. No pop-up window, so it works the same with a keyboard and on a phone.
 */
export function ConfirmButton({
  label,
  confirmLabel = 'Yes, ' + label.toLowerCase(),
  onConfirm,
  disabled,
}: {
  label: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button
        type="button"
        className="button button-quiet button-danger"
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={`Confirm: ${label}`}>
      <span>Sure?</span>
      <button
        type="button"
        className="button button-danger"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          void onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="button button-quiet" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}
