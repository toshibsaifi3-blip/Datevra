import { useEffect, useState, type ReactNode } from 'react';

export const TEST_START = 1797958780822;
export const TEST_END = 1797959080822;

export function launchTestActive(now: number): boolean {
  return now >= TEST_START && now < TEST_END;
}

export default function LaunchGate({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (Date.now() >= TEST_END) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 250);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  if (!launchTestActive(now)) return <>{children}</>;
  const remaining = Math.max(0, Math.ceil((TEST_END - now) / 1000));
  const minutes = String(Math.floor(remaining / 60)).padStart(2, '0');
  const seconds = String(remaining % 60).padStart(2, '0');
  return <main style={{ minHeight: '100dvh', background: '#080405', color: '#fff7e9', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '20px 16px', textAlign: 'center', gap: '12px' }}>
    <h1 style={{ fontSize: 'clamp(20px, 4vw, 30px)', letterSpacing: '.12em', fontWeight: 500, color: '#f7d7a4' }}>DATEVRA IS ALMOST HERE</h1>
    <div aria-label="Time remaining" role="timer" style={{ fontSize: 'clamp(48px, 12vw, 84px)', fontVariantNumeric: 'tabular-nums', fontWeight: 600, lineHeight: 1, color: '#f5ddb7', textShadow: '0 0 24px #bd3c3c' }}>{minutes}:{seconds}</div>
    <p style={{ fontSize: 13, color: '#d7bcb6' }}>Five-minute launch test · The website opens automatically.</p>
    <img src="/launch-test-poster.webp" alt="Datevra Christmas launch announcement" style={{ display: 'block', width: 'auto', maxWidth: '100%', maxHeight: '68dvh', objectFit: 'contain', borderRadius: '8px' }} />
  </main>;
}
