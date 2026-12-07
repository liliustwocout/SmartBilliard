import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';

/** Hiện dần khi cuộn tới. Giảm chuyển động hoặc trình duyệt thiếu IntersectionObserver: hiện ngay. */
export function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const still = useReducedMotion();
  if (still || typeof IntersectionObserver === 'undefined') return <div className={className}>{children}</div>;
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 20 }} whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.25 }} transition={{ duration: 0.45, delay, ease: [0.2, 0.8, 0.2, 1] }}>
      {children}
    </motion.div>
  );
}
