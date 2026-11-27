"use client";

import { useState } from "react";
import { Icon } from "./Icon";

/** A password input with a show / hide button at its end. */
export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <span className="pw-input">
      <input {...props} type={show ? "text" : "password"} />
      <button type="button" className="ifield-eye" onClick={() => setShow(!show)} aria-pressed={show}
        aria-label={show ? "Hide password" : "Show password"} title={show ? "Hide password" : "Show password"}>
        <Icon name={show ? "eye-off" : "eye"} />
      </button>
    </span>
  );
}
