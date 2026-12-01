import { useEffect, useState } from 'react';
export function NetworkStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => { const update = () => setOnline(navigator.onLine); window.addEventListener('online', update); window.addEventListener('offline', update); return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); }; }, []);
  return online ? null : <div className="notice" role="status">You are offline. Reconnect to continue.</div>;
}
