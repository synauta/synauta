// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type InputHTMLAttributes } from 'react';

/**
 * A number field the owner can clear and retype: the text is kept while it is empty or partial, and only a
 * number reaches `onValue`. A plain controlled number input turns an empty field into 0, so 4 → 8 becomes 08.
 */
export function NumberInput({value, onValue, ...props}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {value: number; onValue: (value: number) => void}) {
  const [text, setText] = useState(String(value));
  // A change from outside (a preset, a reload) replaces the text; the owner's own typing does not come back here.
  useEffect(() => { setText(current => current.trim() !== '' && Number(current) === value ? current : String(value)); }, [value]);
  return <input {...props} type="number" value={text} onChange={e => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(n)) onValue(n); }}/>;
}
