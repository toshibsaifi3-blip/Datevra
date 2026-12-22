import { useEffect, useState, type ReactNode } from 'react';
import './LaunchGate.css';

// Midnight launch in Indian Standard Time; an absolute instant for all time zones.
export const LAUNCH_AT = Date.parse('2026-12-25T00:10:00+05:30');

export function launchLocked(now: number): boolean {
  return now < LAUNCH_AT;
}

export function launchRemaining(now: number) {
  const total = Math.max(0, Math.ceil((LAUNCH_AT - now) / 1000));
  return [
    Math.floor(total / 86400),
    Math.floor((total % 86400) / 3600),
    Math.floor((total % 3600) / 60),
    total % 60,
  ];
}

const labels = ['Days', 'Hours', 'Minutes', 'Seconds'];

export default function LaunchGate({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (Date.now() >= LAUNCH_AT) {
      setNow(Date.now());
      return;
    }
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= LAUNCH_AT) window.clearInterval(timer);
    };
    const timer = window.setInterval(tick, 250);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  if (!launchLocked(now)) return <>{children}</>;

  const values = launchRemaining(now);
  return (
    <main className="datevra-launch">
      <section className="datevra-launch__content" aria-label="Datevra launch countdown">
        <h1 className="datevra-launch__heading">Launching in</h1>
        <div className="datevra-launch__timer" role="timer" aria-label={values.map((value, i) => value + ' ' + labels[i].toLowerCase()).join(', ')}>
          {values.map((value, i) => (
            <div className="datevra-launch__unit" key={labels[i]}>
              <span className="datevra-launch__number">{String(value).padStart(2, '0')}</span>
              <span className="datevra-launch__label">{labels[i]}</span>
            </div>
          ))}
        </div>
        <img className="datevra-launch__logo" src="/datevra-launch-logo.webp" alt="Datevra — Real connections. Beautiful dates." width={1200} height={800} fetchPriority="high" />
        <div className="datevra-launch__date">
          <span className="datevra-launch__date-label">Official launch</span>
          <time dateTime="2026-12-25T00:10:00+05:30" className="datevra-launch__date-value">25 December 2026 <span className="datevra-launch__dot" aria-hidden="true">·</span> <span>12:10 AM IST</span></time>
        </div>
      </section>
    </main>
  );
}
