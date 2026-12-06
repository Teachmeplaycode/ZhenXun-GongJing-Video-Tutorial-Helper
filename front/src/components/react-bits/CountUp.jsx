import { useCallback, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../../lib/motion';

export default function CountUp({
  to,
  from = 0,
  direction = 'up',
  delay = 0,
  duration = 2,
  className = '',
  startWhen = true,
  separator = '',
  onStart,
  onEnd
}) {
  const ref = useRef(null);
  const [inView, setInView] = useState(false);
  const reduced = prefersReducedMotion();

  const getDecimalPlaces = (num) => {
    const str = num.toString();
    if (str.includes('.')) {
      const decimals = str.split('.')[1];
      if (parseInt(decimals, 10) !== 0) return decimals.length;
    }
    return 0;
  };

  const maxDecimals = Math.max(getDecimalPlaces(from), getDecimalPlaces(to));

  const formatValue = useCallback(
    (latest) => {
      const hasDecimals = maxDecimals > 0;
      const options = {
        useGrouping: Boolean(separator),
        minimumFractionDigits: hasDecimals ? maxDecimals : 0,
        maximumFractionDigits: hasDecimals ? maxDecimals : 0,
      };
      const formatted = Intl.NumberFormat('en-US', options).format(latest);
      return separator ? formatted.replace(/,/g, separator) : formatted;
    },
    [maxDecimals, separator]
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const startVal = direction === 'down' ? to : from;
    const targetVal = direction === 'down' ? from : to;
    if (ref.current) ref.current.textContent = formatValue(reduced ? targetVal : startVal);
    if (reduced || !inView || !startWhen) return undefined;

    let raf = 0;
    const timeoutId = setTimeout(() => {
      if (typeof onStart === 'function') onStart();
      const startedAt = performance.now();
      const totalMs = Math.max(1, duration * 1000);
      const tick = (now) => {
        const progress = Math.min(1, (now - startedAt) / totalMs);
        const eased = 1 - Math.pow(1 - progress, 3);
        const current = startVal + (targetVal - startVal) * eased;
        if (ref.current) ref.current.textContent = formatValue(current);
        if (progress < 1) {
          raf = requestAnimationFrame(tick);
        } else if (typeof onEnd === 'function') {
          onEnd();
        }
      };
      raf = requestAnimationFrame(tick);
    }, delay * 1000);

    return () => {
      clearTimeout(timeoutId);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [inView, startWhen, direction, from, to, delay, duration, onStart, onEnd, reduced, formatValue]);

  return <span className={className} ref={ref} />;
}
