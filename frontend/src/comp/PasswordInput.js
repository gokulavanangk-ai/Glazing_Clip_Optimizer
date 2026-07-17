import { useState } from "react";

/**
 * PasswordInput — drop-in replacement for <input type="password">.
 * Accepts the same props as a standard <input> plus any extras.
 * Manages its own visibility state internally.
 */
export default function PasswordInput({ id, className = "gco-input", ...rest }) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="pw-wrap">
      <input
        id={id}
        type={visible ? "text" : "password"}
        className={className}
        {...rest}
      />
      <button
        type="button"
        className="pw-toggle"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-controls={id}
        tabIndex={-1}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? (
          /* Eye-off — password is visible, click hides it */
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          /* Eye — password is hidden, click reveals it */
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}
