// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';

export type MenuItem = {label: string; onSelect?: () => void; href?: string};
/** The signed-in person at the foot of the sidebar; their menu opens upwards. */
export function AccountMenu({name, items, signOut, status}: {name: string; items: MenuItem[]; signOut: () => void; status?: () => Promise<string>}) {
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState('');
  // A short workspace status (the storage total), refreshed each time the menu opens.
  useEffect(() => { if (open && status) void status().then(setLine, () => setLine('')); }, [open, status]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const pick = (fn?: () => void) => () => { setOpen(false); fn?.(); };
  return <div className="account-menu" ref={root}>
    {open && <div className="account-menu-list" role="menu">
      {items.map(item => item.href
        ? <a key={item.label} role="menuitem" href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>{item.label} <span aria-label="opens in a new tab">↗</span></a>
        : <button key={item.label} role="menuitem" onClick={pick(item.onSelect)}>{item.label}</button>)}
      <hr/>
      {line && <p className="account-menu-status">{line}</p>}
      <button role="menuitem" onClick={pick(signOut)}>Sign out</button>
    </div>}
    <button className="account-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="avatar owner-avatar">{name.trim().charAt(0).toUpperCase() || '?'}</span><span className="account-name">{name}</span><span aria-hidden="true">⋯</span>
    </button>
  </div>;
}
