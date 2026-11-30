import { useEffect, useState } from 'react';
interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{outcome: 'accepted' | 'dismissed'}> }
export function InstallApp() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null); const [help, setHelp] = useState(false); const [installed, setInstalled] = useState(false);
  useEffect(() => {
    setInstalled(window.matchMedia('(display-mode: standalone)').matches || !!(navigator as Navigator & {standalone?: boolean}).standalone);
    const available = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt); };
    const complete = () => { setInstalled(true); setPrompt(null); setHelp(false); };
    window.addEventListener('beforeinstallprompt', available); window.addEventListener('appinstalled', complete);
    return () => { window.removeEventListener('beforeinstallprompt', available); window.removeEventListener('appinstalled', complete); };
  }, []);
  if (installed) return null;
  return <div className="install-app"><button className="sidebar-tool" onClick={() => { if (prompt) void prompt.prompt().then(() => prompt.userChoice).then(() => setPrompt(null)).catch(() => setHelp(true)); else setHelp(value => !value); }}>Install Synauta</button>{help && <p>On iPhone or iPad, open this page in Safari, choose Share, then Add to Home Screen. On Android or desktop, use your browser’s Install app option. An internet connection is required for conversations.</p>}</div>;
}
export function NetworkStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => { const update = () => setOnline(navigator.onLine); window.addEventListener('online', update); window.addEventListener('offline', update); return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); }; }, []);
  return online ? null : <div className="notice" role="status">You’re offline. Reconnect before sending. Your current draft stays open here.</div>;
}
